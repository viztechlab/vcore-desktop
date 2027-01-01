//! Automation scheduler + action executor (OpenCode Automation parity).
//!
//! One in-process tick (every 10s, concurrency 4) claims due timer slots,
//! enforces expires/timeout, and executes `prompt`, `shell`, `workflow`, or
//! `code` actions. Event automations are triggered by `emit_event`.

use anyhow::{anyhow, bail, Context, Result};
use async_trait::async_trait;
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::sync::{Mutex, Semaphore};
use vcore_llm::{ChatMessage, LlmClient, LlmRequest};
use vcore_workflow::{
    backfill_next_due, claim_due_slot, compute_next_due_in, due_automations, event_automations,
    exec_shell, expire_automations, finish_run, get_automation, run_workflow_with_runtime,
    AutomationDto, AutomationRunDto, EmitEventResult, WorkflowRuntime,
};

use crate::AppState;

fn fmt_time(dt: DateTime<Utc>) -> String {
    dt.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

fn parse_dt(raw: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|d| d.with_timezone(&Utc))
}

fn truncate_text(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max_chars).collect();
    out.push_str("\n...[truncated]");
    out
}

fn default_workspace(state: &AppState) -> PathBuf {
    std::env::current_dir().unwrap_or_else(|_| state.config.try_read().map(|c| c.data_dir.clone()).unwrap_or_else(|_| PathBuf::from(".")))
}

/// Workflow runtime backed by the desktop app: AI backends for `llm` nodes,
/// the real agent runner for `agent` nodes, and the thread workspace.
pub struct ServerWorkflowRuntime {
    state: AppState,
    workspace_root: PathBuf,
    thread_id: Option<String>,
}

impl ServerWorkflowRuntime {
    pub fn new(state: AppState, workspace_root: PathBuf, thread_id: Option<String>) -> Self {
        Self {
            state,
            workspace_root,
            thread_id,
        }
    }

    pub async fn for_workflow(state: &AppState, workflow_id: &str) -> Self {
        let raw: Option<Option<String>> = sqlx::query_scalar(
            "SELECT chat_thread_id FROM cowork_workflows WHERE id = ?",
        )
        .bind(workflow_id)
        .fetch_optional(state.db.pool())
        .await
        .ok();
        let thread_id = raw
            .flatten()
            .filter(|s| !s.trim().is_empty());
        let workspace_root = if let Some(tid) = thread_id.as_deref() {
            crate::resolve_thread_workspace_root(state, tid)
                .await
                .unwrap_or_else(|_| default_workspace(state))
        } else {
            default_workspace(state)
        };
        Self::new(state.clone(), workspace_root, thread_id)
    }
}

#[async_trait]
impl WorkflowRuntime for ServerWorkflowRuntime {
    async fn complete_llm(
        &self,
        prompt: &str,
        system: Option<&str>,
        model: Option<&str>,
    ) -> Result<String> {
        let resolved = crate::ai_backend::resolve_run_backends(&self.state, None)
            .await
            .map_err(|e| anyhow!("{e}"))?;
        let primary = resolved.primary;
        let system_prompt = system
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(
                "You are an automated workflow step. Answer directly and concisely using the provided input.",
            )
            .to_string();
        let model_id = model
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| primary.model_id.clone());
        let request = LlmRequest {
            provider_type: primary.provider_type,
            api_type: primary.api_type,
            base_url: primary.base_url,
            use_full_url: primary.use_full_url,
            api_key: primary.api_key,
            model_id,
            system_prompt,
            messages: vec![ChatMessage::user(prompt.to_string())],
            tools: vec![],
            thinking_level: None,
            thinking_profile: None,
            max_tokens: primary.max_tokens.or(Some(2048)),
            temperature: primary.temperature,
            top_p: primary.top_p,
            seed: primary.seed,
            timeout_ms: primary.timeout_ms,
            custom_headers: primary.custom_headers,
            prompt_cache_key: None,
        };
        let answer = LlmClient::new()
            .complete_text(request)
            .await
            .map_err(|e| anyhow!("LLM completion failed: {e}"))?;
        Ok(answer.trim().to_string())
    }

    async fn run_agent(
        &self,
        prompt: &str,
        thread_id: Option<&str>,
        assistant: Option<&str>,
    ) -> Result<Value> {
        let tid = thread_id
            .map(str::to_string)
            .filter(|s| !s.trim().is_empty())
            .or_else(|| self.thread_id.clone());
        let Some(tid) = tid else {
            // No thread bound: behave as a single-shot agent completion.
            let text = self
                .complete_llm(
                    prompt,
                    Some("You are an autonomous workflow agent step. Produce the best complete answer for the next workflow node."),
                    None,
                )
                .await?;
            return Ok(json!({ "text": text, "threadId": null, "singleShot": true }));
        };
        let text = run_prompt_on_thread(
            &self.state,
            &tid,
            prompt,
            assistant,
            "Workflow Agent",
            None,
            None,
        )
        .await?;
        Ok(json!({ "text": text, "threadId": tid }))
    }

    fn workspace_root(&self) -> PathBuf {
        self.workspace_root.clone()
    }

    fn default_thread_id(&self) -> Option<String> {
        self.thread_id.clone()
    }
}

fn template_regex() -> &'static regex::Regex {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r"\{\{\s*([^}]+?)\s*\}\}").expect("valid template"))
}

fn lookup(root: &Value, path: &str) -> Value {
    let mut cur = root;
    for seg in path.split('.') {
        let seg = seg.trim();
        if seg.is_empty() {
            continue;
        }
        if let Some(arr) = cur.as_array() {
            match seg.parse::<usize>() {
                Ok(i) => cur = match arr.get(i) {
                    Some(v) => v,
                    None => return Value::Null,
                },
                Err(_) => return Value::Null,
            }
            continue;
        }
        cur = match cur.get(seg) {
            Some(v) => v,
            None => return Value::Null,
        };
    }
    cur.clone()
}

fn stringify(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn render_template(text: &str, ctx: &Value) -> String {
    template_regex()
        .replace_all(text, |caps: &regex::Captures| {
            let path = caps.get(1).map(|m| m.as_str().trim()).unwrap_or("");
            if path.is_empty() {
                String::new()
            } else {
                stringify(&lookup(ctx, path))
            }
        })
        .into_owned()
}

fn render_value(ctx: &Value, value: &Value) -> Value {
    match value {
        Value::String(s) => Value::String(render_template(s, ctx)),
        Value::Array(a) => Value::Array(a.iter().map(|v| render_value(ctx, v)).collect()),
        Value::Object(o) => Value::Object(
            o.iter()
                .map(|(k, v)| (k.clone(), render_value(ctx, v)))
                .collect(),
        ),
        other => other.clone(),
    }
}

/// Inserts a user message into a thread, starts a real agent run and waits for
/// it to finish, returning the latest assistant reply.
pub async fn run_prompt_on_thread(
    state: &AppState,
    thread_id: &str,
    prompt: &str,
    assistant_code: Option<&str>,
    sender_name: &str,
    provider_id: Option<&str>,
    workspace_path: Option<&str>,
) -> Result<String> {
    let thread_type: Option<String> =
        sqlx::query_scalar("SELECT type FROM cowork_threads WHERE id = ?")
            .bind(thread_id)
            .fetch_optional(state.db.pool())
            .await?;
    let Some(thread_type) = thread_type else {
        bail!("Thread not found: {thread_id}");
    };
    if thread_type == "direct" || thread_type == "space" {
        bail!("Automation prompt cannot target a {thread_type} conversation");
    }
    // Fail before writing a stray user message when no AI backend is configured.
    crate::ai_backend::resolve_run_backends(state, provider_id)
        .await
        .map_err(|e| anyhow!("{e}"))?;
    let msg_id = vcore_core::new_uuid_v7();
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO cowork_messages (id, thread_id, sender_type, sender_id, sender_name, content, status, created_at)
         VALUES (?, ?, 'user', NULL, ?, ?, 'sent', ?)",
    )
    .bind(&msg_id)
    .bind(thread_id)
    .bind(sender_name)
    .bind(prompt)
    .bind(&now)
    .execute(state.db.pool())
    .await?;
    sqlx::query("UPDATE cowork_threads SET last_message_at = ?, updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&now)
        .bind(thread_id)
        .execute(state.db.pool())
        .await?;
    if let Some(io) = &state.io {
        if let Some(ns) = io.of("/cowork") {
            let dto = json!({
                "id": msg_id,
                "threadId": thread_id,
                "senderType": "user",
                "senderId": null,
                "senderName": sender_name,
                "content": prompt,
                "contentType": "text",
                "status": "sent",
                "metadataJson": null,
                "toolCallsJson": null,
                "usageJson": null,
                "replyToId": null,
                "forwardedFrom": null,
                "editedAt": null,
                "deletedAt": null,
                "createdAt": now,
            });
            let _ = ns.to(format!("thread:{thread_id}")).emit("message:new", &dto);
        }
        if let Some(ns) = io.of("/cowork") {
            let _ = ns.emit(
                "cowork:thread-updated",
                &json!({ "threadId": thread_id, "type": thread_type }),
            );
        }
    }

    let req = crate::AgentRunReq {
        from_guest: false,
        team_assistants: None,
        prompt: Some(prompt.to_string()),
        assistant_code: assistant_code.map(str::to_string),
        provider_id: provider_id.map(str::to_string),
        mode: None,
        permission_mode: None,
        thinking_level: None,
        workspace_path: workspace_path.map(str::to_string),
        reply_to_id: None,
    };
    crate::start_agent_run(state, thread_id, req, false)
        .await
        .map_err(|e| anyhow!("{e}"))?;

    // Wait until the spawned run releases the thread.
    loop {
        tokio::time::sleep(Duration::from_millis(300)).await;
        if !state.active_runs.lock().await.contains_key(thread_id) && !state.background_jobs.is_waiting(thread_id) {
            break;
        }
    }

    let reply: Option<String> = sqlx::query_scalar(
        "SELECT content FROM cowork_transcript
         WHERE thread_id = ? AND sender_type = 'assistant' AND deleted_at IS NULL
           AND trim(coalesce(content, '')) != ''
         ORDER BY created_at DESC, rowid DESC LIMIT 1",
    )
    .bind(thread_id)
    .fetch_optional(state.db.pool())
    .await?
    .flatten();
    Ok(truncate_text(reply.unwrap_or_else(|| "Completed".into()).trim(), 32_000))
}

async fn run_code_js(
    code: &str,
    input: &Value,
    state_value: Option<&Value>,
    cwd: &std::path::Path,
    timeout_secs: u64,
) -> Result<Value> {
    let request = json!({
        "code": code,
        "input": input,
        "state": state_value.cloned().unwrap_or_else(|| json!({})),
        "syncTimeoutMs": 10_000,
    });
    let mut cmd = tokio::process::Command::new("node");
    cmd.args(["-e", include_str!("code_mode_runner.cjs")])
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for (key, _) in std::env::vars_os() {
        let upper = key.to_string_lossy().to_ascii_uppercase();
        if upper.ends_with("_TOKEN")
            || upper.ends_with("_API_KEY")
            || upper.ends_with("_SECRET")
            || upper.ends_with("_PASSWORD")
        {
            cmd.env_remove(key);
        }
    }
    cmd.env_remove("NODE_OPTIONS");
    cmd.env_remove("NODE_PATH");
    #[cfg(windows)]
    cmd.creation_flags(vcore_core::CREATE_NO_WINDOW);
    let mut child = cmd.spawn().map_err(|e| {
        anyhow!("Code action requires Node.js on PATH (failed to start node: {e})")
    })?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(request.to_string().as_bytes())
            .await
            .map_err(|e| anyhow!("failed to send code to node: {e}"))?;
    }
    let limit = Duration::from_secs(timeout_secs.clamp(1, 600));
    let output = tokio::time::timeout(limit, child.wait_with_output())
        .await
        .map_err(|_| anyhow!("Code action timed out after {timeout_secs}s"))??;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let parsed: Value = serde_json::from_str(stdout.trim()).map_err(|_| {
        anyhow!(
            "Code action returned invalid JSON{}",
            if stderr.trim().is_empty() {
                String::new()
            } else {
                format!(": {}", truncate_text(stderr.trim(), 800))
            }
        )
    })?;
    if parsed.get("ok").and_then(Value::as_bool) != Some(true) {
        bail!(
            "{}",
            parsed
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("Code action failed")
        );
    }
    Ok(parsed)
}

struct ActionResult {
    output: Option<String>,
    state: Option<Value>,
}

async fn execute_action(state: &AppState, auto: &AutomationDto, input: &Value) -> Result<ActionResult> {
    let action = &auto.action;
    let kind = action
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let ctx = json!({
        "input": input,
        "state": auto.state.clone().unwrap_or_else(|| json!({})),
        "event": input.get("event").cloned().unwrap_or(Value::Null),
        "payload": input.get("payload").cloned().unwrap_or_else(|| input.clone()),
    });
    match kind.as_str() {
        "prompt" => {
            let thread_id = render_template(
                action.get("threadId").and_then(Value::as_str).unwrap_or(""),
                &ctx,
            );
            let prompt = render_template(
                action.get("prompt").and_then(Value::as_str).unwrap_or(""),
                &ctx,
            );
            if thread_id.trim().is_empty() {
                bail!("Prompt action requires a target thread");
            }
            if prompt.trim().is_empty() {
                bail!("Prompt action requires a prompt");
            }
            let assistant = action
                .get("assistantCode")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let provider_id = action.get("providerId").and_then(Value::as_str);
            let workspace_path = action.get("workspacePath").and_then(Value::as_str);
            let sender: String = action
                .get("senderName")
                .and_then(Value::as_str)
                .map(|s| render_template(s, &ctx))
                .map(|s| s.trim().chars().take(80).collect::<String>())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "User".to_string());
            let reply = run_prompt_on_thread(
                state,
                thread_id.trim(),
                prompt.trim(),
                assistant,
                &sender,
                provider_id,
                workspace_path,
            )
            .await?;
            Ok(ActionResult {
                output: Some(reply),
                state: None,
            })
        }
        "shell" => {
            let command = render_template(
                action.get("command").and_then(Value::as_str).unwrap_or(""),
                &ctx,
            );
            if command.trim().is_empty() {
                bail!("Shell action requires a command");
            }
            if let Some(bound) = action.get("remoteWorkspace") {
                let thread = bound["thread"].as_str().context("Missing remote automation thread")?;
                let target = vcore_remote::workspace::binding(&state.db, thread).await?
                    .context("Remote automation workspace disconnected")?;
                if bound["id"] != target.0 || bound["folder"] != target.1 {
                    bail!("Automation workspace changed. Review the automation before running.");
                }
                let cwd = render_template(action["cwd"].as_str().unwrap_or_default(), &ctx);
                let result = vcore_remote::workspace::execute(&state.db, &state.master_key, &target,
                    "terminal_run", &json!({"command":command,"cwd":cwd})).await?;
                let text = format!("{}{}",result["stdout"].as_str().unwrap_or_default(), result["stderr"].as_str().unwrap_or_default());
                if result["exitCode"].as_i64().or(result["exit"].as_i64()) != Some(0) {
                    bail!("Remote command failed: {}",truncate_text(&text, 4000));
                }
                return Ok(ActionResult { output:Some(truncate_text(&text,32000)), state:None });
            }
            let cwd = action
                .get("cwd")
                .and_then(Value::as_str)
                .map(|s| render_template(s, &ctx))
                .filter(|s| !s.trim().is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| default_workspace(state));
            let timeout_secs = action
                .get("timeoutSecs")
                .and_then(Value::as_i64)
                .or(auto.timeout_secs)
                .unwrap_or(300)
                .clamp(1, 3600) as u64;
            let out = exec_shell(&command, Some(&cwd), timeout_secs).await?;
            if !out.ok {
                bail!(
                    "Shell command failed{}: {}",
                    out.exit_code
                        .map(|c| format!(" (exit {c})"))
                        .unwrap_or_default(),
                    truncate_text(
                        if out.stderr.trim().is_empty() {
                            &out.stdout
                        } else {
                            &out.stderr
                        },
                        2000
                    )
                );
            }
            let text = if !out.stdout.trim().is_empty() {
                out.stdout.trim().to_string()
            } else if !out.stderr.trim().is_empty() {
                out.stderr.trim().to_string()
            } else {
                "(no output)".to_string()
            };
            Ok(ActionResult {
                output: Some(truncate_text(&text, 32_000)),
                state: None,
            })
        }
        "workflow" => {
            let workflow_id = render_template(
                action
                    .get("workflowId")
                    .and_then(Value::as_str)
                    .unwrap_or(""),
                &ctx,
            );
            if workflow_id.trim().is_empty() {
                bail!("Workflow action requires a workflowId");
            }
            let wf_input = match action.get("input") {
                Some(v) if !v.is_null() => render_value(&ctx, v),
                _ => input.clone(),
            };
            let runtime = ServerWorkflowRuntime::for_workflow(state, workflow_id.trim()).await;
            let trigger = format!("automation:{}", auto.id);
            let resp = run_workflow_with_runtime(
                &state.db,
                Some(&runtime),
                workflow_id.trim(),
                wf_input,
                false,
                Some(&trigger),
            )
            .await?;
            if resp.run.status != "completed" {
                bail!(
                    "{}",
                    resp.run
                        .summary
                        .clone()
                        .unwrap_or_else(|| "Workflow run failed".into())
                );
            }
            Ok(ActionResult {
                output: Some(truncate_text(&resp.output.to_string(), 32_000)),
                state: None,
            })
        }
        "code" => {
            let code = action
                .get("code")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if code.trim().is_empty() {
                bail!("Code action requires code");
            }
            let timeout_secs = action
                .get("timeoutSecs")
                .and_then(Value::as_i64)
                .or(auto.timeout_secs)
                .unwrap_or(60)
                .clamp(1, 600) as u64;
            let result = run_code_js(
                &code,
                input,
                auto.state.as_ref(),
                &default_workspace(state),
                timeout_secs,
            )
            .await?;
            let new_state = result
                .get("state")
                .filter(|v| v.is_object())
                .cloned();
            let logs = result
                .get("logs")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str())
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .unwrap_or_default();
            let value = result.get("result").cloned().unwrap_or(Value::Null);
            let output = if !value.is_null() {
                stringify(&value)
            } else if !logs.is_empty() {
                logs
            } else {
                "Completed".to_string()
            };
            Ok(ActionResult {
                output: Some(truncate_text(&output, 32_000)),
                state: new_state,
            })
        }
        other => bail!("Unknown action type: {other}"),
    }
}

async fn execute_with_timeout(
    state: &AppState,
    auto: &AutomationDto,
    input: &Value,
) -> Result<ActionResult> {
    let timeout_secs = auto.timeout_secs.unwrap_or(300).clamp(5, 7200) as u64;
    match tokio::time::timeout(Duration::from_secs(timeout_secs), execute_action(state, auto, input)).await {
        Ok(res) => res,
        Err(_) => Err(anyhow!("Automation timed out after {timeout_secs}s")),
    }
}

#[derive(Clone)]
pub struct AutomationEngine {
    running: Arc<Mutex<HashSet<String>>>,
    permits: Arc<Semaphore>,
}

impl Default for AutomationEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl AutomationEngine {
    pub fn new() -> Self {
        Self {
            running: Arc::new(Mutex::new(HashSet::new())),
            permits: Arc::new(Semaphore::new(4)),
        }
    }

    fn spawn(self, state: AppState) {
        let engine = self.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(10));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            interval.tick().await;
            loop {
                interval.tick().await;
                if let Err(e) = engine.tick(&state).await {
                    tracing::warn!("Automation scheduler tick failed: {e}");
                }
            }
        });
    }

    pub async fn tick(&self, state: &AppState) -> Result<()> {
        let now = Utc::now();
        let _ = expire_automations(&state.db, now).await;
        if let Err(e) = backfill_next_due(&state.db, now).await {
            tracing::warn!("Automation next-due backfill failed: {e}");
        }
        let due = due_automations(&state.db, now).await?;
        for auto in due {
            let Some(due_s) = auto.next_due_at.clone() else {
                continue;
            };
            if self.running.lock().await.contains(&auto.id) {
                continue;
            }
            let Ok(permit) = self.permits.clone().try_acquire_owned() else {
                break;
            };
            let trigger_kind = auto
                .trigger
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or("cron")
                .to_string();
            let due_dt = parse_dt(&due_s).unwrap_or(now);
            let overdue = now - due_dt;
            let repeating = trigger_kind == "cron" || trigger_kind == "every";

            // Missed slots are skipped rather than fired in a burst.
            if repeating && overdue > ChronoDuration::minutes(5) {
                let next_s = compute_next_due_in(&auto.trigger, now, &auto.tz).map(fmt_time);
                if !claim_due_slot(&state.db, &auto.id, &due_s, next_s.as_deref(), "active").await? {
                    continue;
                }
                let run_id = vcore_core::new_uuid_v7();
                let _ = finish_run(
                    &state.db,
                    &auto.id,
                    &run_id,
                    &trigger_kind,
                    &fmt_time(now),
                    "skipped",
                    None,
                    Some("Missed schedule slot was skipped"),
                    next_s.as_deref(),
                    "active",
                    None,
                )
                .await;
                continue;
            }

            // Claim before running so a slow run never fires the same slot twice.
            let (next_due, status_after) = if trigger_kind == "at" {
                (None, "done")
            } else {
                let next_s = compute_next_due_in(&auto.trigger, now, &auto.tz).map(fmt_time);
                (next_s, "active")
            };
            if !claim_due_slot(
                &state.db,
                &auto.id,
                &due_s,
                next_due.as_deref(),
                "active",
            )
            .await?
            {
                continue;
            }
            let late = overdue > ChronoDuration::seconds(60);
            let starts_done = trigger_kind == "at";
            self.running.lock().await.insert(auto.id.clone());
            self.spawn_timer_run(
                state.clone(),
                auto.clone(),
                trigger_kind,
                json!({}),
                next_due,
                status_after,
                late,
                starts_done,
                permit,
            );
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn spawn_timer_run(
        &self,
        state: AppState,
        auto: AutomationDto,
        trigger_kind: String,
        input: Value,
        next_due: Option<String>,
        status_after: &'static str,
        late: bool,
        starts_done: bool,
        permit: tokio::sync::OwnedSemaphorePermit,
    ) {
        let engine = self.clone();
        let run_id = vcore_core::new_uuid_v7();
        let started_at = fmt_time(Utc::now());
        let id = auto.id.clone();
        tokio::spawn(async move {
            let _permit = permit;
            let result = execute_with_timeout(&state, &auto, &input).await;
            let (outcome, output, error, new_state) = match &result {
                Ok(r) => (
                    if starts_done {
                        if late { "late" } else { "fired" }
                    } else if late {
                        "late"
                    } else {
                        "fired"
                    },
                    r.output.as_deref(),
                    None,
                    r.state.clone(),
                ),
                Err(e) => ("failed", None, Some(truncate_text(&e.to_string(), 4000)), None),
            };
            let mut final_status = status_after;
            let mut final_next = next_due.clone();
            if let Some(exp) = auto.expires_at.as_deref().and_then(parse_dt) {
                if final_status == "active" {
                    if let Some(nd) = final_next.as_deref().and_then(parse_dt) {
                        if nd > exp {
                            final_status = "done";
                            final_next = None;
                        }
                    }
                }
            }
            if let Err(e) = finish_run(
                &state.db,
                &id,
                &run_id,
                &trigger_kind,
                &started_at,
                outcome,
                output,
                error.as_deref(),
                final_next.as_deref(),
                final_status,
                new_state.as_ref(),
            )
            .await
            {
                tracing::warn!("Automation run finish failed: {e}");
            }
            engine.running.lock().await.remove(&id);
        });
    }

    fn spawn_manual_run(
        &self,
        state: AppState,
        auto_clone: AutomationDto,
        input: Value,
        run_id: String,
        permit: tokio::sync::OwnedSemaphorePermit,
    ) {
        let engine = self.clone();
        let started_at = fmt_time(Utc::now());
        tokio::spawn(async move {
            let result = execute_with_timeout(&state, &auto_clone, &input).await;
            let (outcome, output, error, new_state) = match &result {
                Ok(r) => ("fired", r.output.as_deref(), None, r.state.clone()),
                Err(e) => ("failed", None, Some(truncate_text(&e.to_string(), 4000)), None),
            };
            let _ = finish_run(
                &state.db,
                &auto_clone.id,
                &run_id,
                "manual",
                &started_at,
                outcome,
                output,
                error.as_deref(),
                auto_clone.next_due_at.as_deref(),
                &auto_clone.status,
                new_state.as_ref(),
            )
            .await;
            engine.running.lock().await.remove(&auto_clone.id);
            drop(permit);
        });
    }

    /// Manual "Run now": executes immediately without moving the schedule.
    pub async fn run_now(&self, state: AppState, id: &str, input: Value) -> Result<String> {
        let Some(auto) = get_automation(&state.db, id).await? else {
            bail!("Automation not found");
        };
        if self.running.lock().await.contains(id) {
            bail!("Automation is already running");
        }
        let permit = self
            .permits
            .clone()
            .try_acquire_owned()
            .map_err(|_| anyhow!("Too many automations are running right now"))?;
        self.running.lock().await.insert(id.to_string());
        let run_id = vcore_core::new_uuid_v7();
        self.spawn_manual_run(state, auto, input, run_id.clone(), permit);
        Ok(run_id)
    }

    fn spawn_event_run(&self, state: AppState, auto_clone: AutomationDto, input: Value, run_id: String) {
        let engine = self.clone();
        let started_at = fmt_time(Utc::now());
        tokio::spawn(async move {
            if let Ok(permit) = engine.permits.clone().acquire_owned().await {
                let result = execute_with_timeout(&state, &auto_clone, &input).await;
                let (outcome, output, error, new_state) = match &result {
                    Ok(r) => ("fired", r.output.as_deref(), None, r.state.clone()),
                    Err(e) => ("failed", None, Some(truncate_text(&e.to_string(), 4000)), None),
                };
                let _ = finish_run(
                    &state.db,
                    &auto_clone.id,
                    &run_id,
                    "event",
                    &started_at,
                    outcome,
                    output,
                    error.as_deref(),
                    auto_clone.next_due_at.as_deref(),
                    &auto_clone.status,
                    new_state.as_ref(),
                )
                .await;
                engine.running.lock().await.remove(&auto_clone.id);
                drop(permit);
            } else {
                engine.running.lock().await.remove(&auto_clone.id);
            }
        });
    }

    /// Emits an event to every active matching event automation.
    pub async fn emit_event(
        &self,
        state: AppState,
        event: &str,
        payload: Value,
    ) -> Result<EmitEventResult> {
        let event = event.trim();
        if event.is_empty() {
            bail!("Event name is required");
        }
        let matches = event_automations(&state.db, event).await?;
        let mut triggered = Vec::new();
        for auto in matches {
            if !self.running.lock().await.contains(&auto.id) {
                self.running.lock().await.insert(auto.id.clone());
                let mut input_map = match &payload {
                    Value::Object(m) => m.clone(),
                    _ => Map::new(),
                };
                input_map.insert("event".into(), json!(event));
                input_map.insert("payload".into(), payload.clone());
                let input = Value::Object(input_map);
                let run_id = vcore_core::new_uuid_v7();
                self.spawn_event_run(state.clone(), auto.clone(), input, run_id);
                triggered.push(auto.id);
            }
        }
        Ok(EmitEventResult {
            matched: triggered.len(),
            triggered,
        })
    }
}

pub async fn list_runs_safe(state: &AppState, id: &str) -> Result<Vec<AutomationRunDto>> {
    vcore_workflow::list_automation_runs(&state.db, id).await
}

pub fn spawn(state: &AppState) {
    state.automations.clone().spawn(state.clone());
}
