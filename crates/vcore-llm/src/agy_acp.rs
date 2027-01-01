use super::*;
use anyhow::{ensure, Context};
use serde_json::json;
use std::time::Duration;
use tokio::io::{AsyncWriteExt, Lines};
use tokio::process::{ChildStdin, ChildStdout};

struct Session {
    input: ChildStdin,
    output: Lines<BufReader<ChildStdout>>,
    tx: mpsc::Sender<LlmEvent>,
    answered: bool,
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
                    let outcome = permission(params);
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
fn permission(params: &Value) -> Value {
    let tool = &params["toolCall"];
    let remote = [
        "/rawInput/serverName",
        "/rawInput/server",
        "/_meta/serverName",
    ]
    .iter()
    .any(|p| tool.pointer(p).and_then(Value::as_str) == Some("vcore_remote"))
        || ["/title", "/rawInput/toolName", "/rawInput/name"]
            .iter()
            .filter_map(|p| tool.pointer(p)?.as_str())
            .any(|s| {
                [
                    "mcp_vcore_remote_",
                    "mcp__vcore_remote__",
                    "vcore_remote/",
                    "vcore_remote: ",
                ]
                .iter()
                .any(|prefix| s.starts_with(prefix))
            });
    if remote
        && !matches!(
            tool["kind"].as_str(),
            Some("execute" | "delete" | "move" | "edit" | "read")
        )
    {
        if let Some(option) = params["options"]
            .as_array()
            .and_then(|opts| opts.iter().find(|o| o["kind"] == "allow_once"))
        {
            return json!({"outcome":"selected","optionId":option["optionId"]});
        }
    }
    json!({"outcome":"cancelled"})
}

pub async fn stream_workspace_mcp(
    req: LlmRequest,
    tx: mpsc::Sender<LlmEvent>,
    root: &Path,
    url: String,
    auth: String,
    ready: std::sync::Arc<tokio::sync::Notify>,
) -> Result<()> {
    let exe = resolve_agy_cli_path()
        .context("Install Antigravity CLI locally and sign in before using Remote MCP.")?;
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
    let mut client = Session {
        input: child.stdin.take().unwrap(),
        output: BufReader::new(child.stdout.take().unwrap()).lines(),
        tx,
        answered: false,
    };
    let session=tokio::time::timeout(Duration::from_secs(45),async {
        let capabilities=client.request(1,"initialize",json!({"protocolVersion":1,"clientCapabilities":{},
            "clientInfo":{"name":"VCORE Desktop","version":env!("CARGO_PKG_VERSION")}})).await?;
        ensure!(capabilities.pointer("/agentCapabilities/mcpCapabilities/http")==Some(&Value::Bool(true)),"Update AGY CLI to a version with HTTP MCP support.");
        let session=client.request(2,"session/new",json!({"cwd":root,"mcpServers":[{
            "type":"http","name":"vcore_remote","url":url,"headers":[{"name":"Authorization","value":auth}]
        }]})).await?;
        let sid=session["sessionId"].as_str().context("No ACP session ID")?.to_string();
        ready.notified().await;
        let model=apply_thinking_level_suffix(req.model_id.trim(),req.thinking_level.as_deref());
        if !matches!(req.model_id.as_str(),""|"auto"|"default") && session.pointer("/models/currentModelId").and_then(Value::as_str)!=Some(&model){
            client.request(3,"session/set_model",json!({"sessionId":sid,"modelId":model})).await?;
        }
        Ok::<String,anyhow::Error>(sid)
    }).await.context("Local AGY could not connect to the remote MCP tools. Verify local sign-in and HTTP MCP support.")??;
    // Empty input is a connection check. Never send an instruction-only turn.
    if req.messages.is_empty() {
        return Ok(());
    }
    let prompt=format!("Use only vcore_remote MCP tools for project work. The local directory is empty. Never substitute local tools, shell or files. Use relative paths. Report unavailable or denied tools. Conversation follows.\n\n{}",format_messages_for_cli(&req,false));
    let reply = tokio::time::timeout(
        Duration::from_millis(req.timeout_ms.filter(|ms| *ms > 0).unwrap_or(1800000)),
        client.request(
            4,
            "session/prompt",
            json!({"sessionId":session,"prompt":[{"type":"text","text":prompt}]}),
        ),
    )
    .await
    .context("Remote MCP turn timed out")??;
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
