use super::*;
use anyhow::{ensure, Context};
use serde_json::json;
use std::time::Duration;
use tokio::io::{AsyncWriteExt, Lines};
use tokio::process::{ChildStdin, ChildStdout};

type Confirm = Box<
    dyn Fn(Value) -> std::pin::Pin<Box<dyn std::future::Future<Output = bool> + Send>>
        + Send
        + Sync,
>;
struct Session {
    confirm: Confirm,
    server: &'static str,
    hybrid: bool,
    remote: bool,
    input: ChildStdin,
    output: Lines<BufReader<ChildStdout>>,
    tx: mpsc::Sender<LlmEvent>,
    answered: bool,
    calls: std::collections::HashMap<String, Option<u64>>,
    counter: std::sync::Arc<std::sync::atomic::AtomicU64>,
}

impl Session {
    async fn send(&mut self, frame: Value) -> Result<()> {
        let mut bytes = serde_json::to_vec(&frame)?;
        bytes.push(b'\n');
        self.input.write_all(&bytes).await?;
        self.input.flush().await?;
        Ok(())
    }

    async fn request(&mut self, id: u64, method: &str, params: Value) -> Result<Value> {
        self.send(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
            .await?;
        while let Some(line) = self.output.next_line().await? {
            let Ok(frame) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let params = &frame["params"];
            match frame["method"].as_str() {
                Some("session/update") => {
                    let update = &params["update"];
                    if matches!(
                        update["sessionUpdate"].as_str(),
                        Some("tool_call" | "tool_call_update")
                    ) {
                        if let Some(id) = update["toolCallId"].as_str() {
                            if self.calls.len() < 512 || self.calls.contains_key(id) {
                                // MCP calls have their own measured timeline entries.
                                let index =
                                    *self.calls.entry(id.to_string()).or_insert_with(|| {
                                        (!is_workspace(&json!({"toolCall":update}), self.server))
                                            .then(|| {
                                                self.counter.fetch_add(
                                                    1,
                                                    std::sync::atomic::Ordering::Relaxed,
                                                ) + 1
                                            })
                                    });
                                if let Some(index) = index {
                                    let status = update["status"].as_str().unwrap_or_default();
                                    let mut step = json!({"step_index":index,"step_type":"tool","tool_name":update["title"],
                                        "state":if matches!(status,"completed"|"failed"){"DONE"}else{"ACTIVE"},
                                        "tool_info":{"parameters":update["rawInput"],"output":update["rawOutput"]}});
                                    if status == "failed" {
                                        step["tool_info"]["error"] =
                                            json!("Native AGY action failed");
                                    }
                                    self.tx.send(LlmEvent::HarnessStep { step }).await?;
                                }
                            }
                        }
                    }
                    if update["sessionUpdate"] == "agent_message_chunk" {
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
                    let outcome = if is_workspace(params, self.server) {
                        allow_once(params)
                    } else if self.hybrid
                        && native_allowed(params, self.remote)
                        && (self.confirm)(params["toolCall"].clone()).await
                    {
                        allow_once(params)
                    } else {
                        json!({"outcome":"cancelled"})
                    };
                    self.send(
                        json!({"jsonrpc":"2.0","id":frame["id"],"result":{"outcome":outcome}}),
                    )
                    .await?;
                }
                Some(_) if !frame["id"].is_null() => {
                    self.send(json!({"jsonrpc":"2.0","id":frame["id"],"error":{"code":-32601,"message":"Client capability unavailable"}})).await?;
                }
                None if frame["id"] == id => {
                    if let Some(error) = frame.pointer("/error/message").and_then(Value::as_str) {
                        return Err(anyhow!("AGY ACP {method}: {error}"));
                    }
                    return frame
                        .get("result")
                        .cloned()
                        .context("Malformed AGY response");
                }
                _ => {}
            }
        }
        Err(anyhow!("Local Antigravity ACP disconnected during {method}. Check the CLI version and local sign-in."))
    }
}

// The bridge evaluates chat permissions separately. Never approve a local
// terminal or filesystem action on behalf of the remote workspace.
fn is_workspace(params: &Value, server: &str) -> bool {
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
fn native_allowed(params: &Value, remote: bool) -> bool {
    match params["toolCall"]["kind"].as_str() {
        Some("fetch" | "think") => true,
        Some("read" | "edit" | "search" | "execute" | "move" | "delete") => !remote,
        _ => false,
    }
}
fn allow_once(params: &Value) -> Value {
    if let Some(option) = params["options"]
        .as_array()
        .and_then(|opts| opts.iter().find(|o| o["kind"] == "allow_once"))
    {
        return json!({"outcome":"selected","optionId":option["optionId"]});
    }
    json!({"outcome":"cancelled"})
}

pub async fn stream_workspace_mcp<Fut: std::future::Future<Output = bool> + Send + 'static>(
    req: LlmRequest,
    tx: mpsc::Sender<LlmEvent>,
    root: &Path,
    url: String,
    auth: String,
    ready: std::sync::Arc<tokio::sync::Notify>,
    remote: bool,
    hybrid: bool,
    counter: std::sync::Arc<std::sync::atomic::AtomicU64>,
    confirm: impl Fn(Value) -> Fut + Send + Sync + 'static,
) -> Result<()> {
    let exe = resolve_agy_cli_path()
        .context("Install Antigravity CLI locally and sign in before using VCORE MCP.")?;
    let mut cmd = Command::new(exe);
    cmd.args(["acp", "--sandbox"])
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd.spawn()?;
    let server = if remote {
        "vcore_remote"
    } else {
        "vcore_local"
    };
    let mut client = Session {
        hybrid,
        remote,
        server,
        confirm: Box::new(move |v| Box::pin(confirm(v))),
        input: child.stdin.take().unwrap(),
        output: BufReader::new(child.stdout.take().unwrap()).lines(),
        tx,
        answered: false,
        calls: Default::default(),
        counter,
    };
    let session=tokio::time::timeout(Duration::from_secs(45),async {
        let capabilities=client.request(1,"initialize",json!({"protocolVersion":1,"clientCapabilities":{},
            "clientInfo":{"name":"VCORE Desktop","version":env!("CARGO_PKG_VERSION")}})).await?;
        ensure!(capabilities.pointer("/agentCapabilities/mcpCapabilities/http")==Some(&Value::Bool(true)),"Update AGY CLI to a version with HTTP MCP support.");
        let session=client.request(2,"session/new",json!({"cwd":root,"mcpServers":[{
            "type":"http","name":server,"url":url,"headers":[{"name":"Authorization","value":auth}]
        }]})).await?;
        let sid=session["sessionId"].as_str().context("No ACP session ID")?.to_string();
        ready.notified().await;
        let model=apply_thinking_level_suffix(req.model_id.trim(),req.thinking_level.as_deref());
        if !matches!(req.model_id.as_str(),""|"auto"|"default") && session.pointer("/models/currentModelId").and_then(Value::as_str)!=Some(&model){
            client.request(3,"session/set_model",json!({"sessionId":sid,"modelId":model})).await?;
        }
        Ok::<String,anyhow::Error>(sid)
    }).await.context("Local AGY could not connect to the workspace MCP tools. Verify local sign-in and HTTP MCP support.")??;
    // Empty input is a connection check. Never send an instruction-only turn.
    if req.messages.is_empty() {
        return Ok(());
    }
    let instructions=match (remote,hybrid){
        (true,true)=>"Use vcore_remote MCP for all project files, Git and commands. Native AGY tools may assist with web fetches and planning. Never use local files or shell for remote work.",
        (false,true)=>"You may use native AGY tools and vcore_local MCP together in this local workspace. Prefer MCP for changes and commands. Never bypass a denied action.",
        (true,false)=>"Use only vcore_workspace MCP tools for project work. Never substitute local tools, shell or files.",
        (false,false)=>"Use only vcore_local MCP tools for project work. Your current directory is scratch space. Never substitute native tools, shell or files.",
    };
    let prompt=format!("{instructions} Use relative paths for MCP. Report unavailable or denied tools. Conversation follows.\n\n{}",format_messages_for_cli(&req,false));
    let reply = tokio::time::timeout(
        Duration::from_millis(req.timeout_ms.filter(|ms| *ms > 0).unwrap_or(1800000)),
        client.request(
            4,
            "session/prompt",
            json!({"sessionId":session,"prompt":[{"type":"text","text":prompt}]}),
        ),
    )
    .await
    .context("VCORE MCP turn timed out")??;
    ensure!(
        client.answered,
        "Local AGY ended without an answer. Check MCP permissions and local sign-in."
    );
    if let Some(usage) = extract_stream_json_usage(&reply) {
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
    fn native_requests_stay_on_target_and_never_grant_permanent_access() {
        let mut params = json!({"toolCall":{"kind":"execute","title":"mcp_vcore_local_run_command"},"options":[{"kind":"allow_always","optionId":"always"}]});
        assert!(!is_workspace(&params, "vcore_local"));
        assert!(!native_allowed(&params, true));
        assert!(native_allowed(&params, false));
        assert_eq!(allow_once(&params)["outcome"], "cancelled");
        params["toolCall"]["kind"] = json!("other");
        assert!(is_workspace(&params, "vcore_local"));
        assert!(!is_workspace(&params, "vcore_remote"));
        params["toolCall"]["kind"] = json!("fetch");
        assert!(native_allowed(&params, true));
    }
}
