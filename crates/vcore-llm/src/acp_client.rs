//! Generic Agent Client Protocol (ACP) JSON-RPC stdio client with a persistent
//! session pool, idle auto-reaper, per-turn loopback MCP proxy, live model
//! switching (`session/set_model`), and watermark-based delta prompting.
//!
//! Supports all ACP-capable built-in CLI agents (Antigravity, Copilot CLI,
//! Gemini CLI, OpenCode ACP, Cursor CLI, Kiro CLI, Qwen Code, Cline CLI, and
//! Codex ACP adapter), including an automatic ephemeral stdio-to-HTTP MCP shim
//! when an agent only advertises `stdio` MCP.

use anyhow::{anyhow, ensure, Context, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::net::TcpListener;
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::{mpsc, Mutex, Notify, RwLock};

use crate::cli_agents::EphemeralDir;
use crate::cli_sessions::{
    build_prompt_plan, message_fingerprint, SessionRecord, DEFAULT_MAX_REPLAY_CHARS,
};
use crate::types::{ChatMessage, LlmEvent, LlmRequest, UsageStats};

const IDLE_REAPER_SECS: u64 = 600; // Auto-close idle ACP processes after 10 min
const MAX_POOLED_SESSIONS: usize = 16;

type ConfirmFn = Box<
    dyn Fn(Value) -> std::pin::Pin<Box<dyn std::future::Future<Output = bool> + Send>>
        + Send
        + Sync,
>;

#[derive(Debug, Clone)]
pub struct AcpLaunchSpec {
    pub provider_type: &'static str,
    pub display_name: &'static str,
    pub binary: PathBuf,
    pub args: Vec<String>,
    /// When true, serialize HTTP MCP headers as `{ "Authorization": "..." }`
    /// instead of `[{ "name": "Authorization", "value": "..." }]`.
    pub headers_as_object: bool,
    /// Attempt `session/set_model` when a non-default model is requested.
    pub supports_set_model: bool,
}

fn now_epoch_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

// ============================================================================
// Per-Turn Loopback HTTP MCP Proxy
// ============================================================================

struct TurnProxy {
    url: String,
    auth: String,
    target: Arc<RwLock<Option<(String, String)>>>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for TurnProxy {
    fn drop(&mut self) {
        self.task.abort();
    }
}

struct TurnSlotGuard {
    target: Arc<RwLock<Option<(String, String)>>>,
}

impl Drop for TurnSlotGuard {
    fn drop(&mut self) {
        let target = self.target.clone();
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                *target.write().await = None;
            });
        }
    }
}

impl TurnProxy {
    async fn start() -> Result<Self> {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;
        let seq = PROXY_SEQ.fetch_add(1, Ordering::Relaxed);
        let auth = format!("Bearer vcore-acp-proxy-{}-{seq}-{}", std::process::id(), now_epoch_secs());
        let expected_auth = auth.clone();
        let target: Arc<RwLock<Option<(String, String)>>> = Arc::new(RwLock::new(None));
        let target_bg = target.clone();
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(300))
            .build()?;

        let task = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let expected = expected_auth.clone();
                let target = target_bg.clone();
                let client = client.clone();
                tokio::spawn(async move {
                    let _ = handle_proxy_conn(&mut stream, &expected, &target, &client).await;
                });
            }
        });

        Ok(Self {
            url: format!("http://{addr}/mcp"),
            auth,
            target,
            task,
        })
    }

    async fn bind_turn(&self, url: String, auth: String) -> TurnSlotGuard {
        *self.target.write().await = Some((url, auth));
        TurnSlotGuard {
            target: self.target.clone(),
        }
    }
}

static PROXY_SEQ: AtomicU64 = AtomicU64::new(0);

async fn handle_proxy_conn(
    stream: &mut tokio::net::TcpStream,
    expected_auth: &str,
    target: &Arc<RwLock<Option<(String, String)>>>,
    client: &reqwest::Client,
) -> Result<()> {
    let mut header_buf = Vec::with_capacity(1024);
    let mut byte = [0u8; 1];
    while header_buf.len() < 16_384 {
        let n = stream.read(&mut byte).await?;
        if n == 0 {
            return Ok(());
        }
        header_buf.push(byte[0]);
        if header_buf.ends_with(b"\r\n\r\n") {
            break;
        }
    }
    let header_str = String::from_utf8_lossy(&header_buf);
    let mut content_length = 0usize;
    let mut auth_ok = false;
    let mut has_origin = false;
    for line in header_str.lines().skip(1) {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            if key == "content-length" {
                content_length = val.parse().unwrap_or(0);
            } else if key == "authorization" {
                auth_ok = val == expected_auth;
            } else if key == "origin" {
                has_origin = true;
            }
        }
    }
    if content_length > 16 * 1024 * 1024 {
        write_http_response(stream, 413, b"").await?;
        return Ok(());
    }
    let mut body = vec![0u8; content_length];
    if content_length > 0 {
        stream.read_exact(&mut body).await?;
    }

    if !auth_ok || has_origin {
        write_http_response(stream, 403, b"").await?;
        return Ok(());
    }

    let current = target.read().await.clone();
    let Some((dest_url, dest_auth)) = current else {
        write_http_response(stream, 403, b"").await?;
        return Ok(());
    };

    let resp = client
        .post(&dest_url)
        .header("content-type", "application/json")
        .header("authorization", dest_auth)
        .body(body)
        .send()
        .await?;
    let status = resp.status().as_u16();
    let resp_bytes = resp.bytes().await.unwrap_or_default();
    write_http_response(stream, status, &resp_bytes).await?;
    Ok(())
}

async fn write_http_response(
    stream: &mut tokio::net::TcpStream,
    status: u16,
    body: &[u8],
) -> Result<()> {
    let reason = match status {
        200 => "OK",
        202 => "Accepted",
        403 => "Forbidden",
        413 => "Payload Too Large",
        _ => "Error",
    };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(body).await?;
    stream.flush().await?;
    Ok(())
}

// ============================================================================
// Persistent ACP Session & Pool
// ============================================================================

struct TurnCallbacks {
    tx: mpsc::Sender<LlmEvent>,
    confirm: ConfirmFn,
    counter: Arc<AtomicU64>,
    answered: bool,
    assistant_text: String,
    calls: HashMap<String, Option<u64>>,
}

struct LiveAcpSession {
    display_name: &'static str,
    server: &'static str,
    hybrid: bool,
    remote: bool,
    supports_set_model: bool,
    _child: Child,
    _shim_dir: EphemeralDir,
    proxy: TurnProxy,
    input: ChildStdin,
    output: Lines<BufReader<ChildStdout>>,
    session_id: String,
    next_rpc_id: u64,
    current_model: String,
    synced_msg_count: usize,
    last_msg_fingerprint: String,
    last_used: AtomicU64,
    in_flight: AtomicBool,
}

impl LiveAcpSession {
    async fn send(&mut self, frame: Value) -> Result<()> {
        let mut bytes = serde_json::to_vec(&frame)?;
        bytes.push(b'\n');
        self.input.write_all(&bytes).await?;
        self.input.flush().await?;
        Ok(())
    }

    async fn request(
        &mut self,
        method: &str,
        params: Value,
        mut cb: Option<&mut TurnCallbacks>,
    ) -> Result<Value> {
        let id = self.next_rpc_id;
        self.next_rpc_id += 1;
        self.send(json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        }))
        .await?;

        while let Some(line) = self.output.next_line().await? {
            let Ok(frame) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let params = &frame["params"];
            match frame["method"].as_str() {
                Some("session/update") => {
                    let Some(cb) = cb.as_deref_mut() else {
                        continue;
                    };
                    let update = &params["update"];
                    let kind = update["sessionUpdate"].as_str().unwrap_or_default();
                    if matches!(kind, "tool_call" | "tool_call_update") {
                        if let Some(call_id) = update["toolCallId"].as_str() {
                            if cb.calls.len() < 512 || cb.calls.contains_key(call_id) {
                                let index =
                                    *cb.calls.entry(call_id.to_string()).or_insert_with(|| {
                                        (!is_workspace_tool(
                                            &json!({ "toolCall": update }),
                                            self.server,
                                        ))
                                        .then(|| cb.counter.fetch_add(1, Ordering::Relaxed) + 1)
                                    });
                                if let Some(index) = index {
                                    let status = update["status"].as_str().unwrap_or_default();
                                    let mut step = json!({
                                        "step_index": index,
                                        "step_type": "tool",
                                        "provider": self.display_name,
                                        "tool_name": update["title"],
                                        "state": if matches!(status, "completed" | "failed") { "DONE" } else { "ACTIVE" },
                                        "tool_info": {
                                            "parameters": update["rawInput"],
                                            "output": update["rawOutput"]
                                        }
                                    });
                                    if status == "failed" {
                                        step["tool_info"]["error"] = json!(format!(
                                            "Native {} action failed",
                                            self.display_name
                                        ));
                                    }
                                    cb.tx.send(LlmEvent::HarnessStep { step }).await?;
                                }
                            }
                        }
                    }
                    if kind == "agent_thought_chunk" {
                        if let Some(text) = update.pointer("/content/text").and_then(Value::as_str)
                        {
                            if !text.is_empty() {
                                cb.tx
                                    .send(LlmEvent::ThinkingDelta { delta: text.into() })
                                    .await?;
                            }
                        }
                    }
                    if kind == "agent_message_chunk" {
                        if let Some(text) = update.pointer("/content/text").and_then(Value::as_str)
                        {
                            cb.answered |= !text.trim().is_empty();
                            cb.assistant_text.push_str(text);
                            cb.tx
                                .send(LlmEvent::TextDelta { delta: text.into() })
                                .await?;
                        }
                    }
                }
                Some("session/request_permission") => {
                    let outcome = if is_workspace_tool(params, self.server) {
                        allow_once(params)
                    } else if self.hybrid && native_tool_allowed(params, self.remote) {
                        if let Some(cb) = cb.as_deref_mut() {
                            if (cb.confirm)(params["toolCall"].clone()).await {
                                allow_once(params)
                            } else {
                                json!({ "outcome": "cancelled" })
                            }
                        } else {
                            json!({ "outcome": "cancelled" })
                        }
                    } else {
                        json!({ "outcome": "cancelled" })
                    };
                    self.send(json!({
                        "jsonrpc": "2.0",
                        "id": frame["id"],
                        "result": { "outcome": outcome }
                    }))
                    .await?;
                }
                Some(_) if !frame["id"].is_null() => {
                    self.send(json!({
                        "jsonrpc": "2.0",
                        "id": frame["id"],
                        "error": { "code": -32601, "message": "Client capability unavailable" }
                    }))
                    .await?;
                }
                None if frame["id"] == id => {
                    if let Some(error) = frame.pointer("/error/message").and_then(Value::as_str) {
                        return Err(anyhow!("{} ACP {method}: {error}", self.display_name));
                    }
                    return frame
                        .get("result")
                        .cloned()
                        .with_context(|| format!("Malformed {} ACP response", self.display_name));
                }
                _ => {}
            }
        }
        Err(anyhow!(
            "Local {} ACP disconnected during {method}. Check the CLI version and local sign-in.",
            self.display_name
        ))
    }

    async fn spawn(
        spec: &AcpLaunchSpec,
        root: &Path,
        turn_url: String,
        turn_auth: String,
        ready: Arc<Notify>,
        remote: bool,
        hybrid: bool,
        requested_model: &str,
    ) -> Result<Self> {
        let proxy = TurnProxy::start().await?;
        let _guard = proxy.bind_turn(turn_url, turn_auth).await;

        let mut cmd = Command::new(&spec.binary);
        cmd.args(&spec.args)
            .current_dir(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);

        let mut child = cmd.spawn().with_context(|| {
            format!(
                "Failed to start {} ACP process ({})",
                spec.display_name,
                spec.binary.display()
            )
        })?;

        let server = if remote { "vcore_remote" } else { "vcore_local" };
        let shim_dir = EphemeralDir::new("vcore-acp-shim")?;
        let input = child.stdin.take().unwrap();
        let output = BufReader::new(child.stdout.take().unwrap()).lines();

        let mut session = Self {
            display_name: spec.display_name,
            server,
            hybrid,
            remote,
            supports_set_model: spec.supports_set_model,
            _child: child,
            _shim_dir: shim_dir,
            proxy,
            input,
            output,
            session_id: String::new(),
            next_rpc_id: 1,
            current_model: String::new(),
            synced_msg_count: 0,
            last_msg_fingerprint: String::new(),
            last_used: AtomicU64::new(now_epoch_secs()),
            in_flight: AtomicBool::new(false),
        };

        let init_res = tokio::time::timeout(Duration::from_secs(45), async {
            let capabilities = session
                .request(
                    "initialize",
                    json!({
                        "protocolVersion": 1,
                        "clientCapabilities": {},
                        "clientInfo": {
                            "name": "VCORE Desktop",
                            "version": env!("CARGO_PKG_VERSION")
                        }
                    }),
                    None,
                )
                .await?;

            let supports_http = capabilities
                .pointer("/agentCapabilities/mcpCapabilities/http")
                == Some(&Value::Bool(true));
            let mcp_entry = build_mcp_server_entry(
                server,
                &session.proxy.url,
                &session.proxy.auth,
                supports_http,
                spec.headers_as_object,
                session._shim_dir.path(),
            )?;

            let created = session
                .request(
                    "session/new",
                    json!({
                        "cwd": root,
                        "mcpServers": [mcp_entry]
                    }),
                    None,
                )
                .await?;
            let sid = created["sessionId"]
                .as_str()
                .context("No ACP session ID returned")?
                .to_string();
            session.session_id = sid;
            session.current_model = created
                .pointer("/models/currentModelId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();

            // Wait briefly for tools/list so MCP is confirmed ready before prompting.
            let _ = tokio::time::timeout(Duration::from_secs(15), ready.notified()).await;

            if session.supports_set_model
                && !matches!(requested_model, "" | "auto" | "default")
                && session.current_model != requested_model
            {
                if session
                    .request(
                        "session/set_model",
                        json!({ "sessionId": session.session_id, "modelId": requested_model }),
                        None,
                    )
                    .await
                    .is_ok()
                {
                    session.current_model = requested_model.to_string();
                }
            }
            Ok::<(), anyhow::Error>(())
        })
        .await
        .with_context(|| {
            format!(
                "Local {} could not connect to the workspace MCP tools. Verify local sign-in and CLI version.",
                spec.display_name
            )
        })?;
        init_res?;

        Ok(session)
    }

    fn watermark(&self) -> Option<SessionRecord> {
        if self.synced_msg_count == 0 || self.last_msg_fingerprint.is_empty() {
            return None;
        }
        Some(SessionRecord {
            session_id: self.session_id.clone(),
            synced_msg_count: self.synced_msg_count,
            last_msg_fingerprint: self.last_msg_fingerprint.clone(),
            last_model: self.current_model.clone(),
            updated_at: self.last_used.load(Ordering::Relaxed),
        })
    }

    fn record_turn(&mut self, msg_count: usize, assistant_text: &str) {
        let msg = ChatMessage::assistant(assistant_text.trim(), None, None);
        self.synced_msg_count = msg_count + 1;
        self.last_msg_fingerprint = message_fingerprint(&msg);
        self.last_used.store(now_epoch_secs(), Ordering::Relaxed);
    }
}

type PoolMap = Mutex<HashMap<String, Arc<Mutex<LiveAcpSession>>>>;

fn acp_pool() -> &'static PoolMap {
    static POOL: OnceLock<PoolMap> = OnceLock::new();
    POOL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn ensure_reaper() {
    static STARTED: AtomicBool = AtomicBool::new(false);
    if STARTED
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    tokio::spawn(async {
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            let now = now_epoch_secs();
            let mut pool = acp_pool().lock().await;
            let mut stale = Vec::new();
            for (k, sess) in pool.iter() {
                if let Ok(guard) = sess.try_lock() {
                    let idle = now.saturating_sub(guard.last_used.load(Ordering::Relaxed));
                    if !guard.in_flight.load(Ordering::Relaxed) && idle >= IDLE_REAPER_SECS {
                        stale.push(k.clone());
                    }
                }
            }
            for k in stale {
                pool.remove(&k);
            }
        }
    });
}

fn make_pool_key(
    thread_id: &str,
    provider_type: &str,
    remote: bool,
    hybrid: bool,
    root: &Path,
    writable: bool,
) -> String {
    let mode = match (remote, hybrid) {
        (true, true) => "remote-hybrid",
        (true, false) => "remote-mcp",
        (false, true) => "local-hybrid",
        (false, false) => "local-mcp",
    };
    let scope = if remote {
        "remote"
    } else {
        root.to_str().unwrap_or("local")
    };
    format!(
        "{}|{}|{}|{}|{}",
        thread_id.trim(),
        provider_type.trim(),
        mode,
        scope,
        if writable { "rw" } else { "ro" }
    )
}

async fn evict_pool_key(key: &str) {
    let mut pool = acp_pool().lock().await;
    pool.remove(key);
}

// ============================================================================
// Helper Functions
// ============================================================================

pub(crate) fn is_workspace_tool(params: &Value, server: &str) -> bool {
    let tool = &params["toolCall"];
    let identified = [
        "/rawInput/serverName",
        "/rawInput/server",
        "/_meta/serverName",
    ]
    .iter()
    .any(|p| tool.pointer(p).and_then(Value::as_str) == Some(server))
        || ["/title", "/rawInput/toolName", "/rawInput/name"]
            .iter()
            .filter_map(|p| tool.pointer(p)?.as_str())
            .any(|s| {
                [
                    format!("mcp_{server}_"),
                    format!("mcp__{server}__"),
                    format!("{server}/"),
                    format!("{server}: "),
                ]
                .iter()
                .any(|prefix| s.starts_with(prefix.as_str()))
            });
    identified
        && !matches!(
            tool["kind"].as_str(),
            Some("execute" | "delete" | "move" | "edit" | "read")
        )
}

pub(crate) fn native_tool_allowed(params: &Value, remote: bool) -> bool {
    match params["toolCall"]["kind"].as_str() {
        Some("fetch" | "think") => true,
        Some("read" | "edit" | "search" | "execute" | "move" | "delete") => !remote,
        _ => false,
    }
}

pub(crate) fn allow_once(params: &Value) -> Value {
    if let Some(option) = params["options"]
        .as_array()
        .and_then(|opts| opts.iter().find(|o| o["kind"] == "allow_once"))
    {
        return json!({ "outcome": "selected", "optionId": option["optionId"] });
    }
    json!({ "outcome": "cancelled" })
}

const NODE_STDIO_SHIM: &str = r#"const http=require('http'),rl=require('readline').createInterface({input:process.stdin});
const url=process.env.VCORE_MCP_URL,auth=process.env.VCORE_MCP_AUTH;
rl.on('line',(line)=>{if(!line.trim())return;const req=http.request(url,{method:'POST',headers:{'Content-Type':'application/json','Authorization':auth}},(res)=>{let b='';res.on('data',c=>b+=c);res.on('end',()=>{if(b.trim())process.stdout.write(b.trim()+'\n');});});req.on('error',()=>{});req.end(line);});
"#;

const PYTHON_STDIO_SHIM: &str = r#"import os,sys,urllib.request
url,auth=os.environ['VCORE_MCP_URL'],os.environ['VCORE_MCP_AUTH']
for line in sys.stdin:
    s=line.strip()
    if not s: continue
    req=urllib.request.Request(url,data=s.encode('utf-8'),headers={'Content-Type':'application/json','Authorization':auth},method='POST')
    try:
        with urllib.request.urlopen(req,timeout=300) as r:
            body=r.read().decode('utf-8','replace').strip()
            if body:
                sys.stdout.write(body+'\n'); sys.stdout.flush()
    except Exception:
        pass
"#;

fn find_in_path(names: &[&str]) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

pub(crate) fn build_mcp_server_entry(
    server: &str,
    url: &str,
    auth: &str,
    supports_http: bool,
    headers_as_object: bool,
    scratch_dir: &Path,
) -> Result<Value> {
    if supports_http {
        let headers = if headers_as_object {
            json!({ "Authorization": auth })
        } else {
            json!([{ "name": "Authorization", "value": auth }])
        };
        return Ok(json!({
            "type": "http",
            "name": server,
            "url": url,
            "headers": headers
        }));
    }

    if let Some(node) = find_in_path(if cfg!(windows) {
        &["node.exe", "node"]
    } else {
        &["node"]
    }) {
        let script = scratch_dir.join("vcore-mcp-stdio.cjs");
        std::fs::write(&script, NODE_STDIO_SHIM)?;
        return Ok(json!({
            "name": server,
            "command": node.to_string_lossy(),
            "args": [script.to_string_lossy()],
            "env": [
                { "name": "VCORE_MCP_URL", "value": url },
                { "name": "VCORE_MCP_AUTH", "value": auth }
            ]
        }));
    }

    let py_names: &[&str] = if cfg!(windows) {
        &["python.exe", "python3.exe", "py.exe"]
    } else {
        &["python3", "python"]
    };
    if let Some(py) = find_in_path(py_names) {
        let script = scratch_dir.join("vcore-mcp-stdio.py");
        std::fs::write(&script, PYTHON_STDIO_SHIM)?;
        return Ok(json!({
            "name": server,
            "command": py.to_string_lossy(),
            "args": [script.to_string_lossy()],
            "env": [
                { "name": "VCORE_MCP_URL", "value": url },
                { "name": "VCORE_MCP_AUTH", "value": auth }
            ]
        }));
    }

    Err(anyhow!(
        "This ACP agent requires stdio MCP fallback, which needs Node.js or Python 3 on PATH."
    ))
}

fn extract_acp_usage(reply: &Value) -> Option<UsageStats> {
    let usage = reply.get("usage").or_else(|| reply.pointer("/result/usage"))?;
    let input = usage
        .get("input_tokens")
        .or_else(|| usage.get("inputTokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let output = usage
        .get("output_tokens")
        .or_else(|| usage.get("outputTokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    if input == 0 && output == 0 {
        return None;
    }
    Some(UsageStats {
        input_tokens: input,
        output_tokens: output,
        reasoning_tokens: usage
            .get("reasoning_tokens")
            .or_else(|| usage.get("reasoningTokens"))
            .and_then(Value::as_u64)
            .unwrap_or(0),
        cached_read_tokens: usage
            .get("cached_read_tokens")
            .or_else(|| usage.get("cache_read_input_tokens"))
            .and_then(Value::as_u64)
            .unwrap_or(0),
        cached_write_tokens: usage
            .get("cached_write_tokens")
            .or_else(|| usage.get("cache_creation_input_tokens"))
            .and_then(Value::as_u64)
            .unwrap_or(0),
    })
}

fn cold_instructions(display_name: &str, remote: bool, hybrid: bool) -> String {
    match (remote, hybrid) {
        (true, true) => format!(
            "Use vcore_remote MCP for all project files, Git and commands. Native {display_name} tools may assist with web fetches and planning. Never use local files or shell for remote work."
        ),
        (false, true) => format!(
            "You may use native {display_name} tools and vcore_local MCP together in this local workspace. Prefer MCP for changes and commands. Never bypass a denied action."
        ),
        (true, false) => "Use only vcore_remote MCP tools for project work. Never substitute local tools, shell or files.".into(),
        (false, false) => "Use only vcore_local MCP tools for project work. Your current directory is scratch space. Never substitute native tools, shell or files.".into(),
    }
}

/// Streams a VCORE MCP or Hybrid turn over ACP, reusing a warm pooled ACP
/// process when the thread/provider/mode/workspace/writable key matches.
pub async fn stream_acp_workspace_mcp<Fut: std::future::Future<Output = bool> + Send + 'static>(
    spec: AcpLaunchSpec,
    req: LlmRequest,
    tx: mpsc::Sender<LlmEvent>,
    root: &Path,
    url: String,
    auth: String,
    ready: Arc<Notify>,
    remote: bool,
    hybrid: bool,
    counter: Arc<AtomicU64>,
    confirm: impl Fn(Value) -> Fut + Send + Sync + 'static,
) -> Result<()> {
    let requested_model = if spec.provider_type == "antigravity" {
        crate::antigravity::apply_thinking_level_suffix(
            req.model_id.trim(),
            req.thinking_level.as_deref(),
        )
    } else {
        req.model_id.trim().to_string()
    };

    // Empty messages is a connection check (never cache in the session pool).
    if req.messages.is_empty() {
        let _ = LiveAcpSession::spawn(
            &spec,
            root,
            url,
            auth,
            ready,
            remote,
            hybrid,
            &requested_model,
        )
        .await?;
        return Ok(());
    }

    ensure_reaper();
    let writable = req
        .custom_headers
        .as_ref()
        .and_then(|h| h.get("x-vcore-permission-mode"))
        .map(|m| m != "deny-readonly")
        .unwrap_or(true);
    let thread_id = req.prompt_cache_key.as_deref().unwrap_or("");
    let pool_key = if thread_id.is_empty() {
        None
    } else {
        Some(make_pool_key(
            thread_id,
            spec.provider_type,
            remote,
            hybrid,
            root,
            writable,
        ))
    };

    // Try acquiring an existing warm session from the pool.
    let mut existing: Option<Arc<Mutex<LiveAcpSession>>> = if let Some(ref key) = pool_key {
        acp_pool().lock().await.get(key).cloned()
    } else {
        None
    };

    // If a warm session exists, verify its watermark still matches history; if
    // history diverged (edited/forked), evict and start fresh.
    let mut reused = false;
    let session_arc = if let Some(arc) = existing.take() {
        let usable = {
            let guard = arc.lock().await;
            let wm = guard.watermark();
            build_prompt_plan(&req, wm.as_ref(), false, DEFAULT_MAX_REPLAY_CHARS).is_delta
        };
        if usable {
            reused = true;
            arc
        } else {
            if let Some(ref key) = pool_key {
                evict_pool_key(key).await;
            }
            let fresh = LiveAcpSession::spawn(
                &spec,
                root,
                url.clone(),
                auth.clone(),
                ready.clone(),
                remote,
                hybrid,
                &requested_model,
            )
            .await?;
            Arc::new(Mutex::new(fresh))
        }
    } else {
        let fresh = LiveAcpSession::spawn(
            &spec,
            root,
            url.clone(),
            auth.clone(),
            ready.clone(),
            remote,
            hybrid,
            &requested_model,
        )
        .await?;
        Arc::new(Mutex::new(fresh))
    };

    if !reused {
        if let Some(ref key) = pool_key {
            let mut pool = acp_pool().lock().await;
            if pool.len() >= MAX_POOLED_SESSIONS {
                // Evict the oldest idle entry to bound background processes.
                let mut oldest: Option<(String, u64)> = None;
                for (k, s) in pool.iter() {
                    if let Ok(g) = s.try_lock() {
                        if !g.in_flight.load(Ordering::Relaxed) {
                            let ts = g.last_used.load(Ordering::Relaxed);
                            if oldest.as_ref().is_none_or(|(_, ots)| ts < *ots) {
                                oldest = Some((k.clone(), ts));
                            }
                        }
                    }
                }
                if let Some((evict_k, _)) = oldest {
                    pool.remove(&evict_k);
                }
            }
            pool.insert(key.clone(), session_arc.clone());
        }
    }

    let mut session = session_arc.lock().await;
    session.in_flight.store(true, Ordering::Relaxed);
    let _turn_slot = session.proxy.bind_turn(url, auth).await;

    // Live mid-thread model switching on warm ACP session.
    if reused
        && session.supports_set_model
        && !matches!(requested_model.as_str(), "" | "auto" | "default")
        && session.current_model != requested_model
    {
        let sid = session.session_id.clone();
        if session
            .request(
                "session/set_model",
                json!({ "sessionId": sid, "modelId": requested_model }),
                None,
            )
            .await
            .is_ok()
        {
            session.current_model = requested_model.clone();
        }
    }

    let wm = session.watermark();
    let plan = build_prompt_plan(&req, wm.as_ref(), false, DEFAULT_MAX_REPLAY_CHARS);
    let prompt = if plan.is_delta {
        plan.prompt
    } else {
        let instructions = cold_instructions(spec.display_name, remote, hybrid);
        format!(
            "{instructions} Use relative paths for MCP. Report unavailable or denied tools. Conversation follows.\n\n{}",
            plan.prompt
        )
    };

    let mut callbacks = TurnCallbacks {
        tx: tx.clone(),
        confirm: Box::new(move |v| Box::pin(confirm(v))),
        counter,
        answered: false,
        assistant_text: String::new(),
        calls: HashMap::new(),
    };

    let timeout_ms = req.timeout_ms.filter(|ms| *ms > 0).unwrap_or(1_800_000);
    let sid = session.session_id.clone();
    let reply_res = tokio::time::timeout(
        Duration::from_millis(timeout_ms),
        session.request(
            "session/prompt",
            json!({
                "sessionId": sid,
                "prompt": [{ "type": "text", "text": prompt }]
            }),
            Some(&mut callbacks),
        ),
    )
    .await;

    session.in_flight.store(false, Ordering::Relaxed);
    session.last_used.store(now_epoch_secs(), Ordering::Relaxed);

    let reply = match reply_res {
        Ok(Ok(r)) => r,
        Ok(Err(e)) => {
            drop(session);
            if let Some(ref key) = pool_key {
                evict_pool_key(key).await;
            }
            return Err(e);
        }
        Err(_) => {
            drop(session);
            if let Some(ref key) = pool_key {
                evict_pool_key(key).await;
            }
            return Err(anyhow!("{} VCORE MCP turn timed out", spec.display_name));
        }
    };

    ensure!(
        callbacks.answered,
        "Local {} ended without an answer. Check MCP permissions and local sign-in.",
        spec.display_name
    );

    session.record_turn(req.messages.len(), &callbacks.assistant_text);

    if let Some(usage) = extract_acp_usage(&reply) {
        tx.send(LlmEvent::Usage { usage }).await?;
    }
    tx.send(LlmEvent::Done {
        finish_reason: "stop".into(),
    })
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mcp_entry_formats_http_headers_both_ways() {
        let dir = crate::cli_agents::EphemeralDir::new("vcore-acp-test").unwrap();
        let arr = build_mcp_server_entry(
            "vcore_local",
            "http://127.0.0.1:9000/mcp",
            "Bearer secret",
            true,
            false,
            dir.path(),
        )
        .unwrap();
        assert_eq!(arr["type"], "http");
        assert_eq!(arr["headers"][0]["name"], "Authorization");

        let obj = build_mcp_server_entry(
            "vcore_remote",
            "http://127.0.0.1:9000/mcp",
            "Bearer secret",
            true,
            true,
            dir.path(),
        )
        .unwrap();
        assert_eq!(obj["headers"]["Authorization"], "Bearer secret");
    }

    #[test]
    fn workspace_tool_and_native_gating() {
        let mut params = json!({
            "toolCall": { "kind": "execute", "title": "mcp_vcore_local_run_command" },
            "options": [{ "kind": "allow_always", "optionId": "always" }]
        });
        assert!(!is_workspace_tool(&params, "vcore_local"));
        assert!(!native_tool_allowed(&params, true));
        assert!(native_tool_allowed(&params, false));
        assert_eq!(allow_once(&params)["outcome"], "cancelled");

        params["toolCall"]["kind"] = json!("other");
        assert!(is_workspace_tool(&params, "vcore_local"));
        assert!(!is_workspace_tool(&params, "vcore_remote"));

        params["toolCall"]["kind"] = json!("fetch");
        assert!(native_tool_allowed(&params, true));
    }

    #[test]
    fn pool_key_isolates_thread_provider_mode_workspace_and_writability() {
        let p = Path::new("/repo");
        let a = make_pool_key("t1", "antigravity", false, false, p, true);
        let b = make_pool_key("t1", "antigravity", false, true, p, true);
        let c = make_pool_key("t1", "antigravity", false, false, p, false);
        let d = make_pool_key("t1", "copilot_cli", false, false, p, true);
        assert_ne!(a, b);
        assert_ne!(a, c);
        assert_ne!(a, d);
    }

    #[tokio::test]
    async fn turn_proxy_blocks_between_turns_and_forwards_when_bound() {
        let proxy = TurnProxy::start().await.unwrap();
        let client = reqwest::Client::new();
        // Unbound turn -> 403 Forbidden.
        let r = client
            .post(&proxy.url)
            .header("authorization", &proxy.auth)
            .body("{}")
            .send()
            .await
            .unwrap();
        assert_eq!(r.status().as_u16(), 403);

        // Bind a mock turn backend and verify forwarding.
        let backend = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let b_addr = backend.local_addr().unwrap();
        let b_task = tokio::spawn(async move {
            let (mut s, _) = backend.accept().await.unwrap();
            let mut buf = [0u8; 2048];
            let _ = s.read(&mut buf).await;
            let _ = write_http_response(&mut s, 200, br#"{"ok":true}"#).await;
        });
        let guard = proxy
            .bind_turn(format!("http://{b_addr}/mcp"), "Bearer turn-secret".into())
            .await;
        let r = client
            .post(&proxy.url)
            .header("authorization", &proxy.auth)
            .body(r#"{"method":"ping"}"#)
            .send()
            .await
            .unwrap();
        assert_eq!(r.status().as_u16(), 200);
        assert_eq!(r.text().await.unwrap(), r#"{"ok":true}"#);
        drop(guard);
        b_task.await.unwrap();
    }
}
