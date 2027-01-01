//! Generic Agent Client Protocol (ACP) JSON-RPC stdio client for built-in CLI
//! agents (Copilot CLI, Gemini CLI, OpenCode ACP, Cursor CLI, Kiro CLI, Qwen
//! Code, Cline CLI, and Codex ACP adapter).
//!
//! Supports both native HTTP MCP (`type: "http"`) and an automatic ephemeral
//! stdio-to-HTTP MCP shim when an ACP agent only advertises `stdio` MCP.

use anyhow::{anyhow, ensure, Context, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{ChildStdin, ChildStdout, Command};
use tokio::sync::{mpsc, Notify};

use crate::types::{LlmEvent, LlmRequest, UsageStats};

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

struct AcpSession {
    display_name: &'static str,
    confirm: ConfirmFn,
    server: &'static str,
    hybrid: bool,
    remote: bool,
    input: ChildStdin,
    output: Lines<BufReader<ChildStdout>>,
    tx: mpsc::Sender<LlmEvent>,
    answered: bool,
    calls: HashMap<String, Option<u64>>,
    counter: Arc<AtomicU64>,
}

impl AcpSession {
    async fn send(&mut self, frame: Value) -> Result<()> {
        let mut bytes = serde_json::to_vec(&frame)?;
        bytes.push(b'\n');
        self.input.write_all(&bytes).await?;
        self.input.flush().await?;
        Ok(())
    }

    async fn request(&mut self, id: u64, method: &str, params: Value) -> Result<Value> {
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
                    let update = &params["update"];
                    let kind = update["sessionUpdate"].as_str().unwrap_or_default();
                    if matches!(kind, "tool_call" | "tool_call_update") {
                        if let Some(call_id) = update["toolCallId"].as_str() {
                            if self.calls.len() < 512 || self.calls.contains_key(call_id) {
                                let index =
                                    *self.calls.entry(call_id.to_string()).or_insert_with(|| {
                                        (!is_workspace_tool(
                                            &json!({ "toolCall": update }),
                                            self.server,
                                        ))
                                        .then(|| self.counter.fetch_add(1, Ordering::Relaxed) + 1)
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
                                        step["tool_info"]["error"] =
                                            json!(format!("Native {} action failed", self.display_name));
                                    }
                                    self.tx.send(LlmEvent::HarnessStep { step }).await?;
                                }
                            }
                        }
                    }
                    if kind == "agent_thought_chunk" {
                        if let Some(text) = update.pointer("/content/text").and_then(Value::as_str)
                        {
                            if !text.is_empty() {
                                self.tx
                                    .send(LlmEvent::ThinkingDelta { delta: text.into() })
                                    .await?;
                            }
                        }
                    }
                    if kind == "agent_message_chunk" {
                        if let Some(text) = update.pointer("/content/text").and_then(Value::as_str)
                        {
                            self.answered |= !text.trim().is_empty();
                            self.tx
                                .send(LlmEvent::TextDelta { delta: text.into() })
                                .await?;
                        }
                    }
                }
                Some("session/request_permission") => {
                    let outcome = if is_workspace_tool(params, self.server) {
                        allow_once(params)
                    } else if self.hybrid
                        && native_tool_allowed(params, self.remote)
                        && (self.confirm)(params["toolCall"].clone()).await
                    {
                        allow_once(params)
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
}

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

/// Builds an ACP `mcpServers` entry, choosing native HTTP MCP when the agent
/// advertises `mcpCapabilities.http == true`, or falling back to an ephemeral
/// stdio-to-HTTP shim script in `scratch_dir` when only `stdio` is supported.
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

    if let Some(node) = find_in_path(if cfg!(windows) { &["node.exe", "node"] } else { &["node"] }) {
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

pub async fn stream_acp_workspace_mcp<Fut: std::future::Future<Output = bool> + Send + 'static>(
    spec: AcpLaunchSpec,
    req: LlmRequest,
    prompt_body: String,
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

    let server = if remote {
        "vcore_remote"
    } else {
        "vcore_local"
    };
    let shim_dir = crate::cli_agents::EphemeralDir::new("vcore-acp-shim")?;

    let mut client = AcpSession {
        display_name: spec.display_name,
        hybrid,
        remote,
        server,
        confirm: Box::new(move |v| Box::pin(confirm(v))),
        input: child.stdin.take().unwrap(),
        output: BufReader::new(child.stdout.take().unwrap()).lines(),
        tx,
        answered: false,
        calls: HashMap::new(),
        counter,
    };

    let session_id = tokio::time::timeout(Duration::from_secs(45), async {
        let capabilities = client
            .request(
                1,
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientCapabilities": {},
                    "clientInfo": {
                        "name": "VCORE Desktop",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }),
            )
            .await?;

        let supports_http =
            capabilities.pointer("/agentCapabilities/mcpCapabilities/http") == Some(&Value::Bool(true));
        let mcp_entry = build_mcp_server_entry(
            server,
            &url,
            &auth,
            supports_http,
            spec.headers_as_object,
            shim_dir.path(),
        )?;

        let session = client
            .request(
                2,
                "session/new",
                json!({
                    "cwd": root,
                    "mcpServers": [mcp_entry]
                }),
            )
            .await?;
        let sid = session["sessionId"]
            .as_str()
            .context("No ACP session ID returned")?
            .to_string();

        // Wait briefly for tools/list so MCP is confirmed ready before prompting.
        let _ = tokio::time::timeout(Duration::from_secs(15), ready.notified()).await;

        let model = req.model_id.trim();
        if spec.supports_set_model
            && !matches!(model, "" | "auto" | "default")
            && session
                .pointer("/models/currentModelId")
                .and_then(Value::as_str)
                != Some(model)
        {
            // Best-effort: some ACP agents reject or ignore dynamic model switching.
            let _ = client
                .request(
                    3,
                    "session/set_model",
                    json!({ "sessionId": sid, "modelId": model }),
                )
                .await;
        }
        Ok::<String, anyhow::Error>(sid)
    })
    .await
    .with_context(|| {
        format!(
            "Local {} could not connect to the workspace MCP tools. Verify local sign-in and CLI version.",
            spec.display_name
        )
    })??;

    if req.messages.is_empty() {
        return Ok(());
    }

    let instructions = match (remote, hybrid) {
        (true, true) => format!(
            "Use vcore_remote MCP for all project files, Git and commands. Native {} tools may assist with web fetches and planning. Never use local files or shell for remote work.",
            spec.display_name
        ),
        (false, true) => format!(
            "You may use native {} tools and vcore_local MCP together in this local workspace. Prefer MCP for changes and commands. Never bypass a denied action.",
            spec.display_name
        ),
        (true, false) => "Use only vcore_remote MCP tools for project work. Never substitute local tools, shell or files.".into(),
        (false, false) => "Use only vcore_local MCP tools for project work. Your current directory is scratch space. Never substitute native tools, shell or files.".into(),
    };
    let prompt = format!(
        "{instructions} Use relative paths for MCP. Report unavailable or denied tools. Conversation follows.\n\n{prompt_body}"
    );

    let timeout_ms = req.timeout_ms.filter(|ms| *ms > 0).unwrap_or(1_800_000);
    let reply = tokio::time::timeout(
        Duration::from_millis(timeout_ms),
        client.request(
            4,
            "session/prompt",
            json!({
                "sessionId": session_id,
                "prompt": [{ "type": "text", "text": prompt }]
            }),
        ),
    )
    .await
    .with_context(|| format!("{} VCORE MCP turn timed out", spec.display_name))??;

    ensure!(
        client.answered,
        "Local {} ended without an answer. Check MCP permissions and local sign-in.",
        spec.display_name
    );

    if let Some(usage) = extract_acp_usage(&reply) {
        client.tx.send(LlmEvent::Usage { usage }).await?;
    }
    client
        .tx
        .send(LlmEvent::Done {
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
}
