use anyhow::{anyhow, Context, Result};
use base64::Engine as _;
use chrono::Utc;
use reqwest::Client;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, Mutex};
use tokio_util::sync::CancellationToken;
use vcore_agent::{AgentEvent, AgentRunConfig};
use vcore_core::new_uuid_v7;
use vcore_db::DbPool;
use vcore_llm::{DiscoveredModel, UsageStats};

struct ManagedOpenCode {
    child: Child,
    base_url: String,
    auth_header: String,
    binary_path: PathBuf,
    port: u16,
}

impl Drop for ManagedOpenCode {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
    }
}

const IDLE_SLEEP_SECS: u64 = 600; // Auto-sleep managed opencode-cli after 10 min idle

fn now_epoch_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

struct InFlightGuard {
    in_flight: Arc<AtomicUsize>,
    last_used: Arc<AtomicU64>,
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        self.last_used.store(now_epoch_secs(), Ordering::Relaxed);
        self.in_flight.fetch_sub(1, Ordering::Relaxed);
    }
}

/// Manages a local official `opencode-cli serve` process (OpenChamber architecture)
/// so Cowork Desktop can use OpenCode Free models and OpenCode sessions natively
/// through the official OpenCode v2 HTTP + SSE API.
#[derive(Clone, Default)]
pub struct OpenCodeRuntime {
    inner: Arc<Mutex<Option<ManagedOpenCode>>>,
    http: Client,
    last_used: Arc<AtomicU64>,
    in_flight: Arc<AtomicUsize>,
    reaper_active: Arc<AtomicBool>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCodeRuntimeStatus {
    pub running: bool,
    pub binary_path: Option<String>,
    pub base_url: Option<String>,
    pub port: Option<u16>,
}

impl OpenCodeRuntime {
    pub fn new() -> Self {
        let http = Client::builder()
            .connect_timeout(std::time::Duration::from_secs(10))
            .build()
            .expect("reqwest client");
        Self {
            inner: Arc::new(Mutex::new(None)),
            http,
            last_used: Arc::new(AtomicU64::new(now_epoch_secs())),
            in_flight: Arc::new(AtomicUsize::new(0)),
            reaper_active: Arc::new(AtomicBool::new(false)),
        }
    }

    fn touch(&self) {
        self.last_used.store(now_epoch_secs(), Ordering::Relaxed);
    }

    fn enter_in_flight(&self) -> InFlightGuard {
        self.touch();
        self.in_flight.fetch_add(1, Ordering::Relaxed);
        InFlightGuard {
            in_flight: self.in_flight.clone(),
            last_used: self.last_used.clone(),
        }
    }

    fn ensure_idle_reaper(&self) {
        if self
            .reaper_active
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return;
        }
        let rt = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                let busy = rt.in_flight.load(Ordering::Relaxed) > 0;
                if busy {
                    continue;
                }
                let last = rt.last_used.load(Ordering::Relaxed);
                let idle_secs = now_epoch_secs().saturating_sub(last);
                if idle_secs >= IDLE_SLEEP_SECS {
                    let stopped = {
                        let mut guard = rt.inner.lock().await;
                        // Re-check under lock in case a request just arrived.
                        if rt.in_flight.load(Ordering::Relaxed) > 0
                            || now_epoch_secs().saturating_sub(rt.last_used.load(Ordering::Relaxed))
                                < IDLE_SLEEP_SECS
                        {
                            false
                        } else if let Some(mut m) = guard.take() {
                            let _ = m.child.kill().await;
                            true
                        } else {
                            // Already stopped.
                            true
                        }
                    };
                    if stopped {
                        tracing::info!(
                            idle_secs,
                            "managed opencode-cli serve put to sleep after idle timeout"
                        );
                        break;
                    }
                }
            }
            rt.reaper_active.store(false, Ordering::Release);
        });
    }

    pub async fn status(&self) -> OpenCodeRuntimeStatus {
        let mut guard = self.inner.lock().await;
        if let Some(m) = guard.as_mut() {
            if matches!(m.child.try_wait(), Ok(None)) {
                return OpenCodeRuntimeStatus {
                    running: true,
                    binary_path: Some(m.binary_path.display().to_string()),
                    base_url: Some(m.base_url.clone()),
                    port: Some(m.port),
                };
            }
            *guard = None;
        }
        OpenCodeRuntimeStatus {
            running: false,
            binary_path: resolve_binary().map(|p| p.display().to_string()),
            base_url: None,
            port: None,
        }
    }

    /// Gracefully stop the managed local `opencode-cli serve` child process.
    pub async fn stop(&self) {
        let managed = { self.inner.lock().await.take() };
        if let Some(mut m) = managed {
            let _ = m.child.kill().await;
        }
    }

    /// Ensure the managed local `opencode-cli serve` process is running and ready.
    pub async fn ensure_started(&self) -> Result<(String, String)> {
        self.touch();
        let mut guard = self.inner.lock().await;
        if let Some(m) = guard.as_mut() {
            if matches!(m.child.try_wait(), Ok(None)) {
                self.touch();
                return Ok((m.base_url.clone(), m.auth_header.clone()));
            }
            tracing::warn!("managed opencode-cli server exited unexpectedly; restarting");
            *guard = None;
        }

        let bin = resolve_binary().ok_or_else(|| {
            anyhow!(
                "OpenCode CLI binary (opencode-cli) was not found. Bundle it under resources/opencode-cli/, \
                 install OpenCode Desktop, or set VCORE_OPENCODE_BIN."
            )
        })?;

        let port = pick_free_port()?;
        let password = hex::encode(rand::random::<[u8; 16]>());
        let auth_raw = format!("opencode:{password}");
        let auth_header = format!(
            "Basic {}",
            base64::engine::general_purpose::STANDARD.encode(auth_raw.as_bytes())
        );
        let base_url = format!("http://127.0.0.1:{port}");

        let mut cmd = Command::new(&bin);
        cmd.arg("serve")
            .arg("--hostname")
            .arg("127.0.0.1")
            .arg("--port")
            .arg(port.to_string())
            .env("OPENCODE_SERVER_PASSWORD", &password)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);

        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        tracing::info!(
            bin = %bin.display(),
            port = port,
            "starting managed opencode-cli serve"
        );

        let mut child = cmd
            .spawn()
            .with_context(|| format!("failed to spawn {}", bin.display()))?;

        // Poll /api/model until the HTTP server accepts authenticated requests.
        let probe_url = format!("{base_url}/api/model");
        let mut ready = false;
        for _ in 0..60 {
            if let Ok(Some(exit)) = child.try_wait() {
                return Err(anyhow!(
                    "opencode-cli serve exited early with status {exit}"
                ));
            }
            match self
                .http
                .get(&probe_url)
                .header("Authorization", &auth_header)
                .timeout(std::time::Duration::from_secs(2))
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() => {
                    ready = true;
                    break;
                }
                _ => {
                    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                }
            }
        }

        if !ready {
            let _ = child.start_kill();
            return Err(anyhow!(
                "Timed out waiting for local opencode-cli serve on {base_url}"
            ));
        }

        *guard = Some(ManagedOpenCode {
            child,
            base_url: base_url.clone(),
            auth_header: auth_header.clone(),
            binary_path: bin,
            port,
        });
        drop(guard);
        self.touch();
        self.ensure_idle_reaper();

        Ok((base_url, auth_header))
    }

    /// Discover available models from the managed local OpenCode server.
    /// Free `opencode` models are sorted first so users see them immediately.
    pub async fn discover_models(&self) -> Result<Vec<DiscoveredModel>> {
        self.discover_models_filtered(false).await
    }

    /// Discover ONLY currently free `opencode` models directly from the live
    /// local OpenCode server (zero-cost or `*-free` / `big-pickle`), complete
    /// with their live context window, output limit, and multimodal capabilities.
    pub async fn discover_free_models(&self) -> Result<Vec<DiscoveredModel>> {
        self.discover_models_filtered(true).await
    }

    async fn discover_models_filtered(&self, only_free: bool) -> Result<Vec<DiscoveredModel>> {
        let (base_url, auth_header) = self.ensure_started().await?;
        let url = format!("{base_url}/api/model");

        // On first startup, OpenCode's provider/model registry may settle ~0.5-2s after HTTP is up.
        let mut items: Vec<Value> = Vec::new();
        for attempt in 0..8 {
            let resp = self
                .http
                .get(&url)
                .header("Authorization", &auth_header)
                .timeout(std::time::Duration::from_secs(10))
                .send()
                .await
                .context("failed to query local OpenCode /api/model")?;
            if !resp.status().is_success() {
                let status = resp.status();
                let body = resp.text().await.unwrap_or_default();
                return Err(anyhow!("OpenCode /api/model HTTP {status}: {body}"));
            }
            let json: Value = resp.json().await.context("invalid /api/model JSON")?;
            if let Some(arr) = json.get("data").and_then(|v| v.as_array()) {
                if !arr.is_empty() || attempt >= 7 {
                    items = arr.clone();
                    break;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(400)).await;
        }

        let mut ranked: Vec<(u8, DiscoveredModel)> = Vec::new();
        for m in items {
            let provider_id = m
                .get("providerID")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let raw_id = m.get("id").and_then(|v| v.as_str()).unwrap_or("").trim();
            if provider_id.is_empty() || raw_id.is_empty() {
                continue;
            }
            let name = m
                .get("name")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());

            let is_zero_cost = is_model_zero_cost(&m);
            let is_free_opencode = provider_id == "opencode"
                && (is_zero_cost || raw_id.ends_with("-free") || raw_id == "big-pickle");

            if only_free && !is_free_opencode {
                continue;
            }

            let model_id = if provider_id == "opencode" {
                raw_id.to_string()
            } else {
                format!("{provider_id}/{raw_id}")
            };

            let ctx = m
                .pointer("/limit/context")
                .and_then(|v| v.as_i64())
                .filter(|&n| n > 0);
            let out = m
                .pointer("/limit/output")
                .and_then(|v| v.as_i64())
                .filter(|&n| n > 0);

            let input_mods: Vec<&str> = m
                .pointer("/capabilities/input")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|v| v.as_str()).collect())
                .unwrap_or_default();

            let is_vision = input_mods.iter().any(|&s| s == "image");
            let supports_pdf = input_mods.iter().any(|&s| s == "pdf");
            let supports_audio = input_mods.iter().any(|&s| s == "audio");
            let supports_video = input_mods.iter().any(|&s| s == "video");

            let display_name = match (is_free_opencode, name) {
                (true, Some(n)) if !n.to_lowercase().contains("free") => {
                    Some(format!("{n} (Free)"))
                }
                (_, Some(n)) => Some(n),
                _ => None,
            };

            let tier = if is_free_opencode && raw_id.starts_with("deepseek-") {
                0
            } else if is_free_opencode {
                1
            } else if provider_id == "opencode" {
                2
            } else {
                3
            };

            ranked.push((
                tier,
                DiscoveredModel {
                    id: model_id,
                    display_name,
                    context_window: ctx,
                    max_tokens: out,
                    is_vision,
                    supports_pdf,
                    supports_audio,
                    supports_video,
                    supports_image_gen: false,
                    context_source: "api".into(),
                },
            ));
        }

        ranked.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.id.cmp(&b.1.id)));
        Ok(ranked.into_iter().map(|(_, m)| m).collect())
    }

    /// Run a quick connectivity probe against a model via the local OpenCode server.
    pub async fn test_live(&self, model_id: &str) -> Result<String> {
        let (base_url, auth_header) = self.ensure_started().await?;
        let (provider_id, model) = parse_model_ref(model_id);

        // Subscribe to SSE before creating/prompting so we never miss fast completions.
        let mut sse = self.open_sse_stream(&base_url, &auth_header).await?;

        let create_body = json!({
            "title": "VCORE Connectivity Probe",
            "model": { "providerID": provider_id, "id": model },
        });
        let create_resp = self
            .http
            .post(format!("{base_url}/api/session"))
            .header("Authorization", &auth_header)
            .json(&create_body)
            .timeout(std::time::Duration::from_secs(15))
            .send()
            .await
            .context("failed to create OpenCode probe session")?;
        if !create_resp.status().is_success() {
            let status = create_resp.status();
            let body = create_resp.text().await.unwrap_or_default();
            return Err(anyhow!("OpenCode session.create HTTP {status}: {body}"));
        }
        let created: Value = create_resp.json().await?;
        let session_id = created
            .pointer("/data/id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| anyhow!("OpenCode session.create returned no data.id"))?
            .to_string();

        let prompt_resp = self
            .http
            .post(format!("{base_url}/api/session/{session_id}/prompt"))
            .header("Authorization", &auth_header)
            .json(&json!({ "text": "Reply with OK" }))
            .timeout(std::time::Duration::from_secs(15))
            .send()
            .await;

        if let Err(e) = prompt_resp {
            self.delete_session_best_effort(&base_url, &auth_header, &session_id)
                .await;
            return Err(anyhow!("OpenCode session.prompt failed: {e}"));
        }
        let prompt_resp = prompt_resp.unwrap();
        if !prompt_resp.status().is_success() {
            let status = prompt_resp.status();
            let body = prompt_resp.text().await.unwrap_or_default();
            self.delete_session_best_effort(&base_url, &auth_header, &session_id)
                .await;
            return Err(anyhow!("OpenCode session.prompt HTTP {status}: {body}"));
        }

        let mut reply = String::new();
        let mut err_msg: Option<String> = None;
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(45);

        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                err_msg = Some("Timed out waiting for OpenCode probe response".into());
                break;
            }
            match tokio::time::timeout(remaining, sse.next_event()).await {
                Ok(Ok(Some(ev))) => {
                    let ev_type = ev.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    let data = ev.get("data").unwrap_or(&Value::Null);
                    let sid = data.get("sessionID").and_then(|v| v.as_str()).unwrap_or("");
                    if sid != session_id {
                        continue;
                    }
                    match ev_type {
                        "session.text.delta" => {
                            if let Some(d) = data.get("delta").and_then(|v| v.as_str()) {
                                if reply.len() < 400 {
                                    reply.push_str(d);
                                }
                            }
                        }
                        "session.execution.succeeded" => break,
                        "session.execution.interrupted" => {
                            err_msg = Some("OpenCode probe interrupted".into());
                            break;
                        }
                        "session.execution.failed" | "session.step.failed" => {
                            err_msg = Some(extract_session_error(data));
                            break;
                        }
                        _ => {}
                    }
                }
                Ok(Ok(None)) => {
                    err_msg = Some("OpenCode event stream closed unexpectedly".into());
                    break;
                }
                Ok(Err(e)) => {
                    err_msg = Some(format!("OpenCode event stream error: {e}"));
                    break;
                }
                Err(_) => {
                    err_msg = Some("Timed out waiting for OpenCode probe response".into());
                    break;
                }
            }
        }

        self.delete_session_best_effort(&base_url, &auth_header, &session_id)
            .await;

        if let Some(e) = err_msg {
            return Err(anyhow!(e));
        }
        let trimmed = reply.trim().to_string();
        Ok(if trimmed.is_empty() {
            "OK".into()
        } else {
            trimmed
        })
    }

    /// Execute one Cowork chat turn through the managed local OpenCode server,
    /// streaming text, reasoning, tool calls, and token usage back into Cowork's
    /// database and Socket.IO event channel.
    pub async fn run_turn(
        &self,
        db: &DbPool,
        cfg: &AgentRunConfig,
        explicit_prompt: Option<&str>,
        cancel: CancellationToken,
        tx: mpsc::Sender<AgentEvent>,
    ) -> Result<()> {
        let _active = self.enter_in_flight();
        let (base_url, auth_header) = self.ensure_started().await?;
        let (provider_id, model_id) = parse_model_ref(&cfg.model_id);

        // Resolve assistant display name.
        let assistant_name: String = sqlx::query_scalar(
            "SELECT name FROM cowork_assistants WHERE code = ? LIMIT 1",
        )
        .bind(&cfg.assistant_code)
        .fetch_optional(db.pool())
        .await
        .ok()
        .flatten()
        .filter(|s: &String| !s.trim().is_empty())
        .unwrap_or_else(|| cfg.assistant_code.clone());

        // Resolve the user prompt text from explicit prompt or latest user message in DB.
        let mut prompt_text = explicit_prompt
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        if prompt_text.is_none() {
            prompt_text = sqlx::query_scalar(
                "SELECT content FROM cowork_messages WHERE thread_id = ? AND sender_type = 'user' AND deleted_at IS NULL \
                 ORDER BY created_at DESC, rowid DESC LIMIT 1",
            )
            .bind(&cfg.thread_id)
            .fetch_optional(db.pool())
            .await
            .ok()
            .flatten();
        }
        let prompt_text = prompt_text
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| anyhow!("No user message found to send to OpenCode"))?;

        // Look up or create the persistent OpenCode session for this thread.
        let (session_id, is_new_session) = self
            .resolve_or_create_session(db, cfg, &base_url, &auth_header, &provider_id, &model_id)
            .await?;

        // Prepend default/skill instruction on a fresh session if configured.
        let final_prompt = if is_new_session {
            if let Some(instr) = cfg
                .default_instruction
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                format!("[Instructions]\n{instr}\n\n[User Request]\n{prompt_text}")
            } else {
                prompt_text
            }
        } else {
            prompt_text
        };

        // Insert streaming assistant message into cowork_messages.
        let msg_id = new_uuid_v7();
        let now = Utc::now().to_rfc3339();
        let step_started_ms = Utc::now().timestamp_millis();

        sqlx::query(
            r#"
            INSERT INTO cowork_messages (id, thread_id, sender_type, sender_id, sender_name, content, status, created_at)
            VALUES (?, ?, 'assistant', ?, ?, '', 'streaming', ?)
            "#,
        )
        .bind(&msg_id)
        .bind(&cfg.thread_id)
        .bind(&cfg.assistant_code)
        .bind(&assistant_name)
        .bind(&now)
        .execute(db.pool())
        .await?;

        let _ = tx
            .send(AgentEvent::Status {
                thread_id: cfg.thread_id.clone(),
                status: "running".into(),
                assistant_code: Some(cfg.assistant_code.clone()),
            })
            .await;

        let _ = tx
            .send(AgentEvent::MessageNew {
                thread_id: cfg.thread_id.clone(),
                message_id: msg_id.clone(),
                sender_id: cfg.assistant_code.clone(),
                sender_name: assistant_name.clone(),
                content: String::new(),
            })
            .await;

        // Open SSE stream BEFORE posting the prompt so no deltas are missed.
        let mut sse = match self.open_sse_stream(&base_url, &auth_header).await {
            Ok(s) => s,
            Err(e) => {
                self.mark_message_failed(db, &cfg.thread_id, &msg_id, &e.to_string(), &tx)
                    .await;
                return Err(e);
            }
        };

        let prompt_resp = self
            .http
            .post(format!("{base_url}/api/session/{session_id}/prompt"))
            .header("Authorization", &auth_header)
            .json(&json!({ "text": final_prompt }))
            .timeout(std::time::Duration::from_secs(30))
            .send()
            .await;

        match prompt_resp {
            Ok(resp) if resp.status().is_success() => {}
            Ok(resp) => {
                let status = resp.status();
                let body = resp.text().await.unwrap_or_default();
                let err = format!("OpenCode session.prompt HTTP {status}: {body}");
                self.mark_message_failed(db, &cfg.thread_id, &msg_id, &err, &tx)
                    .await;
                return Err(anyhow!(err));
            }
            Err(e) => {
                let err = format!("Failed to send prompt to OpenCode: {e}");
                self.mark_message_failed(db, &cfg.thread_id, &msg_id, &err, &tx)
                    .await;
                return Err(anyhow!(err));
            }
        }

        let mut acc_text = String::new();
        let mut acc_thinking = String::new();
        let mut first_token_ms: Option<i64> = None;
        let mut latest_usage: Option<UsageStats> = None;
        let mut tool_names: HashMap<String, String> = HashMap::new();
        let mut tool_started_at: HashMap<String, std::time::Instant> = HashMap::new();
        let mut tool_records: Vec<Value> = Vec::new();
        let mut run_error: Option<String> = None;
        let auto_approve = matches!(
            cfg.permission_mode.as_str(),
            "auto" | "allow" | "bypass" | "bypassPermissions"
        );

        loop {
            tokio::select! {
                _ = cancel.cancelled() => {
                    let _ = self
                        .http
                        .post(format!("{base_url}/api/session/{session_id}/interrupt"))
                        .header("Authorization", &auth_header)
                        .timeout(std::time::Duration::from_secs(5))
                        .send()
                        .await;
                    break;
                }
                next = sse.next_event() => {
                    match next {
                        Ok(Some(ev)) => {
                            let ev_type = ev.get("type").and_then(|v| v.as_str()).unwrap_or("");
                            let data = ev.get("data").unwrap_or(&Value::Null);
                            let sid = data
                                .get("sessionID")
                                .or_else(|| data.pointer("/form/sessionID"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            if sid != session_id {
                                continue;
                            }
                            match ev_type {
                                "session.text.delta" => {
                                    if let Some(delta) = data.get("delta").and_then(|v| v.as_str()) {
                                        if !delta.is_empty() {
                                            if first_token_ms.is_none() {
                                                first_token_ms = Some(Utc::now().timestamp_millis());
                                            }
                                            acc_text.push_str(delta);
                                            let _ = tx.send(AgentEvent::Delta {
                                                thread_id: cfg.thread_id.clone(),
                                                message_id: msg_id.clone(),
                                                delta: delta.to_string(),
                                            }).await;
                                        }
                                    }
                                }
                                "session.reasoning.delta" => {
                                    if let Some(delta) = data.get("delta").and_then(|v| v.as_str()) {
                                        if !delta.is_empty() {
                                            if first_token_ms.is_none() {
                                                first_token_ms = Some(Utc::now().timestamp_millis());
                                            }
                                            acc_thinking.push_str(delta);
                                            let _ = tx.send(AgentEvent::Thinking {
                                                thread_id: cfg.thread_id.clone(),
                                                message_id: msg_id.clone(),
                                                delta: delta.to_string(),
                                            }).await;
                                        }
                                    }
                                }
                                "session.tool.input.started" => {
                                    if let (Some(tid), Some(name)) = (
                                        data.get("id").and_then(|v| v.as_str()),
                                        data.get("name").and_then(|v| v.as_str()),
                                    ) {
                                        tool_names.insert(tid.to_string(), name.to_string());
                                    }
                                }
                                "session.tool.called" => {
                                    let tid = data.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                                    let name = data
                                        .get("name")
                                        .and_then(|v| v.as_str())
                                        .map(str::to_string)
                                        .or_else(|| tool_names.get(&tid).cloned())
                                        .unwrap_or_else(|| "tool".into());
                                    let args = data.get("input").cloned().unwrap_or_else(|| json!({}));
                                    tool_names.insert(tid.clone(), name.clone());
                                    tool_started_at.insert(tid.clone(), std::time::Instant::now());
                                    let _ = tx.send(AgentEvent::Tool {
                                        thread_id: cfg.thread_id.clone(),
                                        message_id: msg_id.clone(),
                                        tool_call_id: tid,
                                        name,
                                        status: "running".into(),
                                        result: None,
                                        args: Some(args),
                                        duration_ms: None,
                                    }).await;
                                }
                                "session.tool.success" => {
                                    let tid = data.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                                    let name = tool_names.get(&tid).cloned().unwrap_or_else(|| "tool".into());
                                    let duration_ms = tool_started_at
                                        .remove(&tid)
                                        .map(|s| s.elapsed().as_millis() as u64)
                                        .unwrap_or(0);
                                    let content_text = extract_tool_content_text(data);
                                    let result_val = json!({ "output": content_text });
                                    tool_records.push(json!({
                                        "id": tid,
                                        "name": name,
                                        "status": "completed",
                                        "durationMs": duration_ms,
                                        "result": result_val,
                                    }));
                                    let _ = tx.send(AgentEvent::Tool {
                                        thread_id: cfg.thread_id.clone(),
                                        message_id: msg_id.clone(),
                                        tool_call_id: tid,
                                        name,
                                        status: "completed".into(),
                                        result: Some(result_val),
                                        args: None,
                                        duration_ms: Some(duration_ms),
                                    }).await;
                                }
                                "session.tool.failed" => {
                                    let tid = data.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                                    let name = tool_names.get(&tid).cloned().unwrap_or_else(|| "tool".into());
                                    let duration_ms = tool_started_at
                                        .remove(&tid)
                                        .map(|s| s.elapsed().as_millis() as u64)
                                        .unwrap_or(0);
                                    let err = extract_session_error(data);
                                    let result_val = json!({ "error": err });
                                    tool_records.push(json!({
                                        "id": tid,
                                        "name": name,
                                        "status": "error",
                                        "durationMs": duration_ms,
                                        "result": result_val,
                                    }));
                                    let _ = tx.send(AgentEvent::Tool {
                                        thread_id: cfg.thread_id.clone(),
                                        message_id: msg_id.clone(),
                                        tool_call_id: tid,
                                        name,
                                        status: "error".into(),
                                        result: Some(result_val),
                                        args: None,
                                        duration_ms: Some(duration_ms),
                                    }).await;
                                }
                                "session.step.ended" => {
                                    if let Some(u) = parse_token_usage(data.get("tokens")) {
                                        latest_usage = Some(u.clone());
                                        let _ = tx.send(AgentEvent::Usage {
                                            thread_id: cfg.thread_id.clone(),
                                            message_id: msg_id.clone(),
                                            usage: u,
                                        }).await;
                                    }
                                }
                                "permission.asked" => {
                                    if auto_approve {
                                        if let Some(req_id) = data.get("id").and_then(|v| v.as_str()) {
                                            let _ = self
                                                .http
                                                .post(format!("{base_url}/api/session/{session_id}/permission/{req_id}/reply"))
                                                .header("Authorization", &auth_header)
                                                .json(&json!({ "reply": "once" }))
                                                .timeout(std::time::Duration::from_secs(5))
                                                .send()
                                                .await;
                                        }
                                    }
                                }
                                "form.created" => {
                                    // On a fresh PC where OpenCode CLI has never saved a websearch
                                    // provider choice, its `websearch` tool emits a `form.created`
                                    // prompt (`metadata.kind == "websearch.provider"`) and times out
                                    // with "Web search cancelled" after 1 minute if unanswered.
                                    let form = data.get("form").unwrap_or(data);
                                    let kind = form
                                        .pointer("/metadata/kind")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("");
                                    if kind == "websearch.provider" {
                                        if let Some(form_id) = form.get("id").and_then(|v| v.as_str()) {
                                            let _ = self
                                                .http
                                                .post(format!("{base_url}/api/session/{session_id}/form/{form_id}/reply"))
                                                .header("Authorization", &auth_header)
                                                .json(&json!({ "answer": { "choice": "allow" } }))
                                                .timeout(std::time::Duration::from_secs(5))
                                                .send()
                                                .await;
                                        }
                                    }
                                }
                                "session.execution.succeeded" | "session.execution.interrupted" => {
                                    break;
                                }
                                "session.execution.failed" | "session.step.failed" => {
                                    run_error = Some(extract_session_error(data));
                                    if ev_type == "session.execution.failed" {
                                        break;
                                    }
                                }
                                _ => {}
                            }
                        }
                        Ok(None) => {
                            if acc_text.is_empty() && run_error.is_none() {
                                run_error = Some("OpenCode event stream closed before completion".into());
                            }
                            break;
                        }
                        Err(e) => {
                            run_error = Some(format!("OpenCode event stream error: {e}"));
                            break;
                        }
                    }
                }
            }
        }

        let completed_ms = Utc::now().timestamp_millis();
        let mut meta = json!({
            "providerType": "opencode_local",
            "modelId": cfg.model_id,
            "opencodeSessionId": session_id,
            "timing": {
                "startedAt": step_started_ms,
                "firstTokenAt": first_token_ms,
                "completedAt": completed_ms,
                "totalMs": (completed_ms - step_started_ms).max(0),
            }
        });
        if !acc_thinking.trim().is_empty() {
            meta["thinking"] = json!(acc_thinking);
        }

        let tc_json = if tool_records.is_empty() {
            None
        } else {
            Some(Value::Array(tool_records).to_string())
        };
        let usage_json = latest_usage
            .as_ref()
            .and_then(|u| serde_json::to_string(u).ok());

        if let Some(err) = run_error {
            sqlx::query(
                "UPDATE cowork_messages SET content = ?, metadata_json = ?, tool_calls_json = ?, usage_json = ?, status = 'failed', error_message = ? WHERE id = ?",
            )
            .bind(&acc_text)
            .bind(meta.to_string())
            .bind(&tc_json)
            .bind(&usage_json)
            .bind(&err)
            .bind(&msg_id)
            .execute(db.pool())
            .await?;

            let _ = tx
                .send(AgentEvent::MessageUpdated {
                    thread_id: cfg.thread_id.clone(),
                    message_id: msg_id.clone(),
                    status: "failed".into(),
                })
                .await;
            let _ = tx
                .send(AgentEvent::Status {
                    thread_id: cfg.thread_id.clone(),
                    status: "idle".into(),
                    assistant_code: None,
                })
                .await;
            return Err(anyhow!(err));
        }

        sqlx::query(
            "UPDATE cowork_messages SET content = ?, metadata_json = ?, tool_calls_json = ?, usage_json = ?, status = 'sent' WHERE id = ?",
        )
        .bind(&acc_text)
        .bind(meta.to_string())
        .bind(&tc_json)
        .bind(&usage_json)
        .bind(&msg_id)
        .execute(db.pool())
        .await?;

        if let Some(ref u) = latest_usage {
            let _ = sqlx::query(
                "UPDATE cowork_threads SET last_token_usage_json = ?, updated_at = ? WHERE id = ?",
            )
            .bind(serde_json::to_string(u).unwrap_or_default())
            .bind(Utc::now().to_rfc3339())
            .bind(&cfg.thread_id)
            .execute(db.pool())
            .await;
        }

        let _ = tx
            .send(AgentEvent::MessageUpdated {
                thread_id: cfg.thread_id.clone(),
                message_id: msg_id.clone(),
                status: "sent".into(),
            })
            .await;
        let _ = tx
            .send(AgentEvent::Status {
                thread_id: cfg.thread_id.clone(),
                status: "idle".into(),
                assistant_code: None,
            })
            .await;
        let _ = tx
            .send(AgentEvent::Done {
                thread_id: cfg.thread_id.clone(),
                message_id: msg_id,
            })
            .await;

        Ok(())
    }

    async fn resolve_or_create_session(
        &self,
        db: &DbPool,
        cfg: &AgentRunConfig,
        base_url: &str,
        auth_header: &str,
        provider_id: &str,
        model_id: &str,
    ) -> Result<(String, bool)> {
        let row: Option<(String, Option<String>)> = sqlx::query_as(
            "SELECT title, settings_json FROM cowork_threads WHERE id = ?",
        )
        .bind(&cfg.thread_id)
        .fetch_optional(db.pool())
        .await
        .ok()
        .flatten();

        let thread_title = row
            .as_ref()
            .map(|(t, _)| t.clone())
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| "Cowork Session".into());
        let mut settings: Value = row
            .and_then(|(_, s)| s)
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_else(|| json!({}));
        if !settings.is_object() {
            settings = json!({});
        }

        if let Some(existing_id) = settings
            .get("opencodeSessionId")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        {
            // Verify the session still exists in the local OpenCode database.
            if let Ok(resp) = self
                .http
                .get(format!("{base_url}/api/session/{existing_id}"))
                .header("Authorization", auth_header)
                .timeout(std::time::Duration::from_secs(5))
                .send()
                .await
            {
                if resp.status().is_success() {
                    // Keep the OpenCode session synced with the currently selected Cowork model.
                    let _ = self
                        .http
                        .post(format!("{base_url}/api/session/{existing_id}/model"))
                        .header("Authorization", auth_header)
                        .json(&json!({
                            "model": { "providerID": provider_id, "id": model_id }
                        }))
                        .timeout(std::time::Duration::from_secs(5))
                        .send()
                        .await;
                    return Ok((existing_id.to_string(), false));
                }
            }
        }

        let mut payload = json!({
            "title": thread_title,
            "model": { "providerID": provider_id, "id": model_id },
            "location": { "directory": cfg.workspace_root.to_string_lossy() },
        });
        if matches!(
            cfg.permission_mode.as_str(),
            "auto" | "allow" | "bypass" | "bypassPermissions"
        ) {
            payload["permissions"] = json!([
                { "action": "*", "resource": "*", "effect": "allow" }
            ]);
        }

        let resp = self
            .http
            .post(format!("{base_url}/api/session"))
            .header("Authorization", auth_header)
            .json(&payload)
            .timeout(std::time::Duration::from_secs(15))
            .send()
            .await
            .context("failed to create OpenCode session")?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(anyhow!("OpenCode session.create HTTP {status}: {body}"));
        }

        let created: Value = resp.json().await?;
        let session_id = created
            .pointer("/data/id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| anyhow!("OpenCode session.create returned no data.id"))?
            .to_string();

        settings["opencodeSessionId"] = json!(session_id);
        let _ = sqlx::query("UPDATE cowork_threads SET settings_json = ? WHERE id = ?")
            .bind(settings.to_string())
            .bind(&cfg.thread_id)
            .execute(db.pool())
            .await;

        Ok((session_id, true))
    }

    async fn mark_message_failed(
        &self,
        db: &DbPool,
        thread_id: &str,
        msg_id: &str,
        err: &str,
        tx: &mpsc::Sender<AgentEvent>,
    ) {
        let _ = sqlx::query(
            "UPDATE cowork_messages SET status = 'failed', error_message = ? WHERE id = ?",
        )
        .bind(err)
        .bind(msg_id)
        .execute(db.pool())
        .await;
        let _ = tx
            .send(AgentEvent::MessageUpdated {
                thread_id: thread_id.to_string(),
                message_id: msg_id.to_string(),
                status: "failed".into(),
            })
            .await;
        let _ = tx
            .send(AgentEvent::Status {
                thread_id: thread_id.to_string(),
                status: "idle".into(),
                assistant_code: None,
            })
            .await;
    }

    /// Execute a single VCORE Pilot LLM turn through the managed local `opencode-cli serve`
    /// sidecar instead of calling the shared keyless Zen HTTP endpoint directly.
    ///
    /// - Extracts inline `![...](data:image/...;base64,...)` screenshots into OpenCode v2
    ///   multimodal file parts (falling back to plain text if the server rejects `parts`).
    /// - When Pilot supplies desktop `tools`, instructs the model to reply with a strict
    ///   JSON action envelope (`{"tool_calls":[...]}` or `{"reply":"..."}`) and translates
    ///   it back into `LlmEvent::ToolCallStart`/`ToolCallDelta`/`TextDelta`/`Done`.
    /// - When `tools` is empty (e.g. vision proxy), streams the raw text reply directly.
    pub async fn run_pilot_step(
        &self,
        req: vcore_llm::LlmRequest,
        ev_tx: mpsc::Sender<vcore_llm::LlmEvent>,
        cancel: CancellationToken,
    ) -> Result<()> {
        let _active = self.enter_in_flight();
        let (base_url, auth_header) = self.ensure_started().await?;
        let (provider_id, model_id) = parse_model_ref(&req.model_id);
        let mut sse = self.open_sse_stream(&base_url, &auth_header).await?;

        let create_body = json!({
            "title": "VCORE Pilot Step",
            "model": { "providerID": provider_id, "id": model_id },
        });
        let create_resp = self
            .http
            .post(format!("{base_url}/api/session"))
            .header("Authorization", &auth_header)
            .json(&create_body)
            .timeout(std::time::Duration::from_secs(15))
            .send()
            .await
            .context("failed to create OpenCode Pilot session")?;
        if !create_resp.status().is_success() {
            let status = create_resp.status();
            let body = create_resp.text().await.unwrap_or_default();
            return Err(anyhow!("OpenCode session.create HTTP {status}: {body}"));
        }
        let created: Value = create_resp.json().await?;
        let session_id = created
            .pointer("/data/id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| anyhow!("OpenCode session.create returned no data.id"))?
            .to_string();

        let (prompt_text, images) = build_pilot_cli_prompt(&req);
        let prompt_res = if !images.is_empty() {
            let mut parts: Vec<Value> = vec![json!({ "type": "text", "text": prompt_text })];
            for (idx, (mime, data_url)) in images.iter().enumerate() {
                parts.push(json!({
                    "type": "file",
                    "mime": mime,
                    "filename": format!("screen_{}.jpg", idx + 1),
                    "url": data_url,
                }));
            }
            let first = self
                .http
                .post(format!("{base_url}/api/session/{session_id}/prompt"))
                .header("Authorization", &auth_header)
                .json(&json!({ "text": prompt_text, "parts": parts }))
                .timeout(std::time::Duration::from_secs(30))
                .send()
                .await;
            match first {
                Ok(r) if r.status().is_success() => Ok(r),
                _ => {
                    // Fallback for OpenCode CLI builds that only accept `{ "text": ... }`.
                    self.http
                        .post(format!("{base_url}/api/session/{session_id}/prompt"))
                        .header("Authorization", &auth_header)
                        .json(&json!({ "text": prompt_text }))
                        .timeout(std::time::Duration::from_secs(30))
                        .send()
                        .await
                }
            }
        } else {
            self.http
                .post(format!("{base_url}/api/session/{session_id}/prompt"))
                .header("Authorization", &auth_header)
                .json(&json!({ "text": prompt_text }))
                .timeout(std::time::Duration::from_secs(30))
                .send()
                .await
        };

        match prompt_res {
            Ok(resp) if resp.status().is_success() => {}
            Ok(resp) => {
                let status = resp.status();
                let body = resp.text().await.unwrap_or_default();
                self.delete_session_best_effort(&base_url, &auth_header, &session_id)
                    .await;
                return Err(anyhow!("OpenCode session.prompt HTTP {status}: {body}"));
            }
            Err(e) => {
                self.delete_session_best_effort(&base_url, &auth_header, &session_id)
                    .await;
                return Err(anyhow!("Failed to send Pilot prompt to OpenCode: {e}"));
            }
        }

        let mut acc_text = String::new();
        let mut err_msg: Option<String> = None;
        let timeout_ms = req.timeout_ms.unwrap_or(60_000).clamp(15_000, 120_000);
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_millis(timeout_ms);

        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                err_msg = Some("Timed out waiting for OpenCode CLI Pilot response".into());
                break;
            }
            tokio::select! {
                _ = cancel.cancelled() => {
                    let _ = self
                        .http
                        .post(format!("{base_url}/api/session/{session_id}/interrupt"))
                        .header("Authorization", &auth_header)
                        .timeout(std::time::Duration::from_secs(5))
                        .send()
                        .await;
                    self.delete_session_best_effort(&base_url, &auth_header, &session_id).await;
                    return Ok(());
                }
                next = tokio::time::timeout(remaining, sse.next_event()) => {
                    match next {
                        Ok(Ok(Some(ev))) => {
                            let ev_type = ev.get("type").and_then(|v| v.as_str()).unwrap_or("");
                            let data = ev.get("data").unwrap_or(&Value::Null);
                            let sid = data
                                .get("sessionID")
                                .or_else(|| data.pointer("/form/sessionID"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            if sid != session_id {
                                continue;
                            }
                            match ev_type {
                                "session.text.delta" => {
                                    if let Some(d) = data.get("delta").and_then(|v| v.as_str()) {
                                        acc_text.push_str(d);
                                    }
                                }
                                "session.execution.succeeded" => break,
                                "session.execution.interrupted" => {
                                    err_msg = Some("OpenCode Pilot step interrupted".into());
                                    break;
                                }
                                "session.execution.failed" | "session.step.failed" => {
                                    err_msg = Some(extract_session_error(data));
                                    break;
                                }
                                _ => {}
                            }
                        }
                        Ok(Ok(None)) => {
                            if acc_text.is_empty() {
                                err_msg = Some("OpenCode event stream closed unexpectedly".into());
                            }
                            break;
                        }
                        Ok(Err(e)) => {
                            err_msg = Some(format!("OpenCode event stream error: {e}"));
                            break;
                        }
                        Err(_) => {
                            err_msg = Some("Timed out waiting for OpenCode CLI Pilot response".into());
                            break;
                        }
                    }
                }
            }
        }

        self.delete_session_best_effort(&base_url, &auth_header, &session_id)
            .await;

        if let Some(err) = err_msg {
            let _ = ev_tx.send(vcore_llm::LlmEvent::Error { message: err.clone() }).await;
            return Err(anyhow!(err));
        }

        if req.tools.is_empty() {
            if !acc_text.is_empty() {
                let _ = ev_tx
                    .send(vcore_llm::LlmEvent::TextDelta { delta: acc_text })
                    .await;
            }
            let _ = ev_tx
                .send(vcore_llm::LlmEvent::Done { finish_reason: "stop".into() })
                .await;
            return Ok(());
        }

        let allowed: std::collections::HashSet<&str> =
            req.tools.iter().map(|t| t.name.as_str()).collect();
        let (parsed_calls, parsed_text) = parse_pilot_cli_output(&acc_text, &allowed);
        if !parsed_text.is_empty() {
            let _ = ev_tx
                .send(vcore_llm::LlmEvent::TextDelta { delta: parsed_text })
                .await;
        }
        for (idx, (name, args_json)) in parsed_calls.into_iter().enumerate() {
            let id = format!("oc_pilot_{}_{}", new_uuid_v7(), idx);
            let _ = ev_tx
                .send(vcore_llm::LlmEvent::ToolCallStart {
                    id: id.clone(),
                    name,
                })
                .await;
            let _ = ev_tx
                .send(vcore_llm::LlmEvent::ToolCallDelta {
                    id,
                    arguments_delta: args_json,
                })
                .await;
        }
        let _ = ev_tx
            .send(vcore_llm::LlmEvent::Done { finish_reason: "stop".into() })
            .await;
        Ok(())
    }

    async fn delete_session_best_effort(&self, base_url: &str, auth_header: &str, session_id: &str) {
        let _ = self
            .http
            .delete(format!("{base_url}/api/session/{session_id}"))
            .header("Authorization", auth_header)
            .timeout(std::time::Duration::from_secs(5))
            .send()
            .await;
    }

    async fn open_sse_stream(&self, base_url: &str, auth_header: &str) -> Result<SseReader> {
        let resp = self
            .http
            .get(format!("{base_url}/api/event"))
            .header("Authorization", auth_header)
            .header("Accept", "text/event-stream")
            .send()
            .await
            .context("failed to connect to OpenCode /api/event SSE stream")?;
        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(anyhow!("OpenCode /api/event HTTP {status}: {body}"));
        }
        Ok(SseReader {
            resp,
            buf: String::new(),
        })
    }
}

struct SseReader {
    resp: reqwest::Response,
    buf: String,
}

impl SseReader {
    async fn next_event(&mut self) -> Result<Option<Value>> {
        loop {
            while let Some(pos) = self.buf.find("\n\n") {
                let raw_block = self.buf[..pos].to_string();
                self.buf.drain(..pos + 2);
                if let Some(val) = parse_sse_block(&raw_block) {
                    return Ok(Some(val));
                }
            }
            // Also handle CRLF-delimited SSE frames.
            while let Some(pos) = self.buf.find("\r\n\r\n") {
                let raw_block = self.buf[..pos].to_string();
                self.buf.drain(..pos + 4);
                if let Some(val) = parse_sse_block(&raw_block) {
                    return Ok(Some(val));
                }
            }

            match self.resp.chunk().await {
                Ok(Some(chunk)) => {
                    self.buf.push_str(&String::from_utf8_lossy(&chunk));
                }
                Err(e) => return Err(anyhow!(e)),
                Ok(None) => {
                    if !self.buf.trim().is_empty() {
                        let tail = std::mem::take(&mut self.buf);
                        if let Some(val) = parse_sse_block(&tail) {
                            return Ok(Some(val));
                        }
                    }
                    return Ok(None);
                }
            }
        }
    }
}

fn parse_sse_block(block: &str) -> Option<Value> {
    let mut data_lines: Vec<&str> = Vec::new();
    for line in block.lines() {
        let trimmed = line.trim_end_matches('\r');
        if let Some(rest) = trimmed.strip_prefix("data:") {
            data_lines.push(rest.trim_start());
        }
    }
    if data_lines.is_empty() {
        return None;
    }
    let joined = data_lines.join("\n");
    serde_json::from_str::<Value>(&joined).ok()
}

pub fn parse_model_ref(model_id: &str) -> (String, String) {
    let trimmed = model_id.trim();
    if let Some((provider, model)) = trimmed.split_once('/') {
        if !provider.is_empty() && !model.is_empty() {
            return (provider.to_string(), model.to_string());
        }
    }
    ("opencode".to_string(), trimmed.to_string())
}

fn is_model_zero_cost(m: &Value) -> bool {
    let input = m.pointer("/cost/input").and_then(cost_to_f64);
    let output = m.pointer("/cost/output").and_then(cost_to_f64);
    matches!((input, output), (Some(i), Some(o)) if i == 0.0 && o == 0.0)
}

fn cost_to_f64(v: &Value) -> Option<f64> {
    if let Some(n) = v.as_f64() {
        return Some(n);
    }
    if let Some(arr) = v.as_array() {
        return arr.first().and_then(|x| x.as_f64());
    }
    None
}

fn extract_session_error(data: &Value) -> String {
    if let Some(err) = data.get("error") {
        if let Some(msg) = err.get("message").and_then(|v| v.as_str()) {
            return msg.to_string();
        }
        if let Some(msg) = err.pointer("/data/message").and_then(|v| v.as_str()) {
            return msg.to_string();
        }
        if let Some(s) = err.as_str() {
            return s.to_string();
        }
        return err.to_string();
    }
    "OpenCode execution failed".into()
}

fn extract_tool_content_text(data: &Value) -> String {
    if let Some(arr) = data.get("content").and_then(|v| v.as_array()) {
        let parts: Vec<&str> = arr
            .iter()
            .filter_map(|item| item.get("text").and_then(|v| v.as_str()))
            .collect();
        if !parts.is_empty() {
            return parts.join("\n");
        }
    }
    String::new()
}

fn parse_token_usage(v: Option<&Value>) -> Option<UsageStats> {
    let v = v?;
    let input = v.get("input").and_then(|x| x.as_u64()).unwrap_or(0);
    let output = v.get("output").and_then(|x| x.as_u64()).unwrap_or(0);
    let reasoning = v.get("reasoning").and_then(|x| x.as_u64()).unwrap_or(0);
    let cached_read = v
        .pointer("/cache/read")
        .and_then(|x| x.as_u64())
        .unwrap_or(0);
    let cached_write = v
        .pointer("/cache/write")
        .and_then(|x| x.as_u64())
        .unwrap_or(0);
    if input == 0 && output == 0 && reasoning == 0 && cached_read == 0 && cached_write == 0 {
        return None;
    }
    Some(UsageStats {
        input_tokens: input,
        output_tokens: output,
        reasoning_tokens: reasoning,
        cached_read_tokens: cached_read,
        cached_write_tokens: cached_write,
    })
}

fn pick_free_port() -> Result<u16> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0")
        .context("failed to bind ephemeral loopback port for opencode-cli")?;
    Ok(listener.local_addr()?.port())
}

pub fn resolve_binary() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("VCORE_OPENCODE_BIN") {
        let p = PathBuf::from(explicit.trim());
        if p.is_file() {
            return Some(p);
        }
    }

    let bin_name = if cfg!(windows) {
        "opencode-cli.exe"
    } else {
        "opencode-cli"
    };

    // 1. Bundled next to the executable or in Tauri's resources directory.
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for candidate in [
                dir.join("opencode-cli").join(bin_name),
                dir.join("resources").join("opencode-cli").join(bin_name),
                dir.join(bin_name),
            ] {
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    // 2. Workspace resources folder (dev mode).
    if let Ok(cwd) = std::env::current_dir() {
        for candidate in [
            cwd.join("resources").join("opencode-cli").join(bin_name),
            cwd.join("..").join("resources").join("opencode-cli").join(bin_name),
        ] {
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    // 3. Installed OpenCode Desktop / OpenChamber on Windows.
    #[cfg(windows)]
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let base = Path::new(&local_app_data).join("Programs");
        for candidate in [
            base.join("@opencode-aidesktop").join("opencode-cli.exe"),
            base.join("@openchamberelectron")
                .join("resources")
                .join("opencode-cli")
                .join("opencode.exe"),
            base.join("@openchamberelectron")
                .join("resources")
                .join("opencode-cli")
                .join("opencode-cli.exe"),
        ] {
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    // 4. PATH lookup.
    if let Ok(path_var) = std::env::var("PATH") {
        let names: &[&str] = if cfg!(windows) {
            &["opencode-cli.exe", "opencode.exe"]
        } else {
            &["opencode-cli", "opencode"]
        };
        for dir in std::env::split_paths(&path_var) {
            for name in names {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    None
}

/// Extract markdown data-URL images (`![...](data:image/...;base64,...)`) from a message string,
/// returning cleaned text and `(mime, full_data_url)` pairs.
fn extract_inline_data_images(raw: &str, out_images: &mut Vec<(String, String)>) -> String {
    let mut cleaned = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(start) = rest.find("![") {
        cleaned.push_str(&rest[..start]);
        let after_bang = &rest[start + 2..];
        let Some(mid) = after_bang.find("](data:image/") else {
            cleaned.push_str("![");
            rest = after_bang;
            continue;
        };
        let url_start = mid + 2; // points at "data:image/..."
        let after_url = &after_bang[url_start..];
        let Some(end) = after_url.find(')') else {
            cleaned.push_str("![");
            rest = after_bang;
            continue;
        };
        let data_url = &after_url[..end];
        let mime = data_url
            .strip_prefix("data:")
            .and_then(|s| s.split(';').next())
            .unwrap_or("image/jpeg")
            .to_string();
        out_images.push((mime, data_url.to_string()));
        cleaned.push_str(&format!("[Attached screenshot #{}]", out_images.len()));
        rest = &after_url[end + 1..];
    }
    cleaned.push_str(rest);
    cleaned
}

fn build_pilot_cli_prompt(req: &vcore_llm::LlmRequest) -> (String, Vec<(String, String)>) {
    let mut images: Vec<(String, String)> = Vec::new();
    let mut out = String::new();

    if !req.system_prompt.trim().is_empty() {
        out.push_str("[SYSTEM]\n");
        out.push_str(req.system_prompt.trim());
        out.push_str("\n\n");
    }

    if !req.tools.is_empty() {
        out.push_str("[PILOT EXECUTION PROTOCOL — STRICT]\n");
        out.push_str(
            "You are driving VCORE Desktop Pilot through an adapter.\n\
             DO NOT invoke any built-in OpenCode shell, bash, file, or coding tools.\n\
             Reply ONLY with a single raw JSON object (no markdown fences, no extra prose):\n\
             - To perform one or more Pilot actions:\n\
               {\"tool_calls\":[{\"name\":\"<tool_name>\",\"arguments\":{...}}]}\n\
             - To reply to the user when finished or asking a question (no more actions):\n\
               {\"reply\":\"<concise response>\"}\n\n\
             Available Pilot tools:\n",
        );
        for t in &req.tools {
            out.push_str(&format!(
                "- {}: {} | params: {}\n",
                t.name,
                t.description.replace('\n', " "),
                t.parameters
            ));
        }
        out.push('\n');
    }

    out.push_str("[CONVERSATION]\n");
    for msg in &req.messages {
        let role = msg.role.to_uppercase();
        let text = extract_inline_data_images(&msg.content, &mut images);
        if !text.trim().is_empty() {
            out.push_str(&format!("{role}: {}\n", text.trim()));
        }
        if let Some(calls) = &msg.tool_calls {
            for c in calls {
                out.push_str(&format!(
                    "ASSISTANT_TOOL_CALL: {}({})\n",
                    c.name, c.arguments
                ));
            }
        }
    }

    if !req.tools.is_empty() {
        out.push_str("\nRespond now with ONLY the JSON object.");
    }
    (out, images)
}

fn extract_json_candidate(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    if trimmed.starts_with("```") {
        let after_open = trimmed.split_once('\n').map(|(_, r)| r).unwrap_or(trimmed);
        let inner = after_open
            .rsplit_once("```")
            .map(|(l, _)| l)
            .unwrap_or(after_open)
            .trim();
        if inner.starts_with('{') {
            return Some(inner);
        }
    }
    let start = trimmed.find('{')?;
    let end = trimmed.rfind('}')?;
    if end > start {
        Some(&trimmed[start..=end])
    } else {
        None
    }
}

fn parse_pilot_cli_output(
    raw: &str,
    allowed_tools: &std::collections::HashSet<&str>,
) -> (Vec<(String, String)>, String) {
    let Some(candidate) = extract_json_candidate(raw) else {
        return (Vec::new(), raw.trim().to_string());
    };
    let Ok(val) = serde_json::from_str::<Value>(candidate) else {
        return (Vec::new(), raw.trim().to_string());
    };

    let mut calls: Vec<(String, String)> = Vec::new();
    let mut push_call = |obj: &Value| {
        let Some(name) = obj.get("name").and_then(|v| v.as_str()).map(str::trim) else {
            return;
        };
        if !allowed_tools.contains(name) {
            return;
        }
        let args = obj
            .get("arguments")
            .or_else(|| obj.get("args"))
            .cloned()
            .unwrap_or_else(|| json!({}));
        let args_str = match args {
            Value::String(s) => s,
            other => other.to_string(),
        };
        calls.push((name.to_string(), args_str));
    };

    if let Some(arr) = val.get("tool_calls").and_then(|v| v.as_array()) {
        for item in arr {
            push_call(item);
        }
    } else if let Some(single) = val.get("tool_call") {
        push_call(single);
    } else if val.get("name").is_some() {
        push_call(&val);
    }

    if !calls.is_empty() {
        let note = val
            .get("text")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        return (calls, note);
    }

    if let Some(reply) = val
        .get("reply")
        .or_else(|| val.get("text"))
        .and_then(|v| v.as_str())
    {
        return (Vec::new(), reply.trim().to_string());
    }

    (Vec::new(), raw.trim().to_string())
}

#[cfg(test)]
mod pilot_adapter_tests {
    use super::*;

    #[test]
    fn parses_fenced_tool_calls_and_filters_unknown_tools() {
        let allowed: std::collections::HashSet<&str> = ["desktop_click", "desktop_type"].into();
        let raw = "```json\n{\"tool_calls\":[{\"name\":\"desktop_click\",\"arguments\":{\"x\":500,\"y\":300}},{\"name\":\"bash\",\"arguments\":{\"cmd\":\"ls\"}}]}\n```";
        let (calls, text) = parse_pilot_cli_output(raw, &allowed);
        assert!(text.is_empty());
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, "desktop_click");
        assert!(calls[0].1.contains("500"));
    }

    #[test]
    fn parses_reply_and_extracts_inline_screenshots() {
        let allowed: std::collections::HashSet<&str> = ["desktop_click"].into();
        let (calls, text) = parse_pilot_cli_output(r#"{"reply":"All done!"}"#, &allowed);
        assert!(calls.is_empty());
        assert_eq!(text, "All done!");

        let mut imgs = Vec::new();
        let cleaned = extract_inline_data_images(
            "Check this: ![screen](data:image/jpeg;base64,AAAA) please.",
            &mut imgs,
        );
        assert_eq!(imgs.len(), 1);
        assert_eq!(imgs[0].0, "image/jpeg");
        assert_eq!(cleaned, "Check this: [Attached screenshot #1] please.");
    }
}
