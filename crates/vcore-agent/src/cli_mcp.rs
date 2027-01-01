use super::*;
use anyhow::{ensure, Context};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use std::sync::Arc;
use vcore_remote::workspace::{execute, relative};

pub(super) struct Bridge {
    pub(super) local: Option<ToolContext>,
    pub(super) hybrid: bool,
    pub(super) provider_type: String,
    pub(super) provider_label: String,
    db: DbPool,
    key: Option<[u8; 32]>,
    thread: String,
    policy: crate::harness::RunPolicy,
    tx: mpsc::Sender<AgentEvent>,
    questions: QuestionRegistry,
    writable: bool,
    final_step: bool,
    cancel: CancellationToken,
    auth: String,
    ready: Arc<tokio::sync::Notify>,
    events: Option<mpsc::WeakSender<LlmEvent>>,
    counter: Arc<std::sync::atomic::AtomicU64>,
    gate: tokio::sync::Mutex<()>,
}
type Binding = Option<(String, String)>;
pub(super) fn mode(settings: &Value) -> &'static str {
    match settings["cliMode"].as_str() {
        Some("hybrid") => "hybrid",
        Some("mcp") => "mcp",
        _ => "native",
    }
}

impl Bridge {
    pub fn new(
        runner: &AgentRunner,
        policy: crate::harness::RunPolicy,
        tx: mpsc::Sender<AgentEvent>,
        cfg: &AgentRunConfig,
        final_step: bool,
        cancel: CancellationToken,
    ) -> Self {
        Self {
            db: runner.db.clone(),
            key: runner.remote_key,
            thread: cfg.thread_id.clone(),
            policy,
            tx,
            questions: runner.questions.clone(),
            writable: cfg.mode == "agent" && cfg.permission_mode != "deny-readonly",
            final_step,
            cancel: cancel.child_token(),
            auth: format!("Bearer {}", uuid::Uuid::new_v4()),
            local: None,
            hybrid: false,
            provider_type: "antigravity".into(),
            provider_label: "Antigravity".into(),
            gate: Default::default(),
            ready: Default::default(),
            events: None,
            counter: Default::default(),
        }
    }

    pub async fn run(
        mut self,
        binding: Binding,
        req: LlmRequest,
        tx: mpsc::Sender<LlmEvent>,
    ) -> Result<()> {
        let remote = binding.is_some();
        ensure!(remote == self.local.is_none(), "Workspace mismatch");
        let hybrid = self.hybrid && self.writable && !self.final_step;
        ensure!(
            !remote || self.key.is_some(),
            "Remote credentials unavailable"
        );
        let _revoke = self.cancel.clone().drop_guard();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;
        let dir = tempfile::Builder::new().prefix("vcore-cli-").tempdir()?;
        let url = format!("http://{addr}/mcp");
        let auth = self.auth.clone();
        let ready = self.ready.clone();
        self.events = Some(tx.downgrade());
        let cwd = if hybrid && !remote {
            self.local.as_ref().unwrap().workspace_root.clone()
        } else {
            dir.path().to_owned()
        };
        let state = Arc::new((self, binding));
        let app = Router::new()
            .route("/mcp", post(handle))
            .with_state(state.clone());
        let serve = async move {
            axum::serve(listener, app).await?;
            Err(anyhow!("Workspace MCP listener stopped"))
        };
        let counter = state.0.counter.clone();
        let provider_label = state.0.provider_label.clone();
        let confirm = move |tool: Value| {
            let state = state.clone();
            let provider_label = provider_label.clone();
            async move {
                let (bridge, binding) = &*state;
                let _guard = bridge.gate.lock().await;
                if !hybrid || bridge.cancel.is_cancelled() || bridge.policy.end(0, false).is_some()
                {
                    return false;
                }
                bridge
                    .confirm(
                        &format!("native {provider_label} tool"),
                        &tool,
                        "this device, outside MCP",
                    )
                    .await
                    .is_ok()
                    && bridge.check_binding(binding).await.is_ok()
                    && !bridge.cancel.is_cancelled()
                    && bridge.policy.end(0, false).is_none()
                    && bridge.policy.reserve(1)
            }
        };
        let session = vcore_llm::stream_cli_agent_mcp(
            req, tx, &cwd, url, auth, ready, remote, hybrid, counter, confirm,
        );
        tokio::select! {
            result=serve=>result,
            result=session=>result,
        }
    }

    async fn confirm(&self, name: &str, args: &Value, scope: &str) -> Result<()> {
        let questions = normalize_questions(
            &json!({"questions":[{"header":format!("{} permission", self.provider_label),
                "question":format!("Allow {name} ({scope})?\n{}",args.to_string().chars().take(4000).collect::<String>()),
                "options":["Allow once","Deny"],"custom":false}]}),
        );
        let (id, answer) = self.questions.register(&self.thread, questions.clone());
        let _ = self
            .tx
            .send(AgentEvent::Question {
                thread_id: self.thread.clone(),
                question_id: id.clone(),
                questions,
            })
            .await;
        let response =
            tokio::select! {result=answer=>result.ok().flatten(),_=self.cancel.cancelled()=>None};
        self.questions.dismiss(&id);
        let _ = self
            .tx
            .send(AgentEvent::QuestionResolved {
                thread_id: self.thread.clone(),
                question_id: id,
            })
            .await;
        ensure!(
            response
                .and_then(|v| v.into_iter().next())
                .and_then(|v| v.into_iter().next())
                .as_deref()
                == Some("Allow once"),
            "Action declined"
        );
        Ok(())
    }
    async fn check_binding(&self, binding: &Binding) -> Result<()> {
        ensure!(
            vcore_remote::workspace::binding(&self.db, &self.thread)
                .await?
                .as_ref()
                == binding.as_ref(),
            "Workspace changed"
        );
        Ok(())
    }
    fn tools(&self) -> Vec<Value> {
        if self.final_step {
            return vec![];
        }
        let mut tools = Vec::new();
        for (name, desc, fields, required, write) in [
            (
                "list_files",
                "List a remote directory",
                vec!["path"],
                vec![],
                false,
            ),
            (
                "read_file",
                "Read remote text, optionally by line range",
                vec!["path", "offset", "limit"],
                vec!["path"],
                false,
            ),
            (
                "git_status",
                "Inspect remote Git status",
                vec![],
                vec![],
                false,
            ),
            (
                "git_diff",
                "Show remote changes",
                vec!["path"],
                vec![],
                false,
            ),
            ("git_log", "Show remote history", vec![], vec![], false),
            (
                "write_file",
                "Write a remote text file",
                vec!["path", "content"],
                vec!["path", "content"],
                true,
            ),
            (
                "edit",
                "Replace one exact string in a remote file",
                vec!["path", "target", "replacement"],
                vec!["path", "target", "replacement"],
                true,
            ),
            (
                "run_command",
                "Run a foreground shell command on the remote machine",
                vec!["command", "cwd"],
                vec!["command"],
                true,
            ),
        ] {
            if (write && !self.writable) || self.policy.forbidden.contains(name) {
                continue;
            }
            let desc = if self.local.is_some() {
                desc.replace("remote", "local")
            } else {
                desc.to_owned()
            };
            let mut properties = json!({});
            for k in fields {
                if self.local.is_some() && name == "git_diff" && k == "path" {
                    continue;
                }
                properties[k] = if matches!(k, "offset" | "limit") {
                    json!({"type":"integer","minimum":1})
                } else {
                    json!({"type":"string"})
                };
            }
            tools.push(json!({"name":name,"description":desc,"inputSchema":{"type":"object",
                "properties":properties,"required":required,"additionalProperties":false},"annotations":{"readOnlyHint":!write}}));
        }
        if self.hybrid && self.provider_type == "claude_code" && self.writable {
            tools.push(json!({
                "name": "vcore_confirm_native",
                "description": "Ask VCORE Desktop to approve a native Claude Code tool call",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "tool_name": { "type": "string" },
                        "input": { "type": "object" },
                        "tool_use_id": { "type": "string" }
                    },
                    "required": ["tool_name"]
                },
                "annotations": { "readOnlyHint": true }
            }));
        }
        tools
    }

    async fn call(&self, binding: &Binding, params: &Value) -> Result<Value> {
        let _guard = self.gate.lock().await;
        ensure!(!self.cancel.is_cancelled(), "Turn has ended");
        let name = params["name"].as_str().context("Missing tool name")?;
        if name == "vcore_confirm_native" && self.hybrid && self.provider_type == "claude_code" {
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let tool_name = args["tool_name"].as_str().unwrap_or("native tool");
            let input = args.get("input").cloned().unwrap_or_else(|| json!({}));
            let approved = self.writable
                && !self.final_step
                && self
                    .confirm(
                        &format!("native Claude Code tool `{tool_name}`"),
                        &input,
                        "this device, outside MCP",
                    )
                    .await
                    .is_ok()
                && self.check_binding(binding).await.is_ok()
                && !self.cancel.is_cancelled()
                && self.policy.end(0, false).is_none()
                && self.policy.reserve(1);
            return Ok(if approved {
                json!({ "behavior": "allow", "updatedInput": input })
            } else {
                json!({ "behavior": "deny", "message": "Denied by VCORE Desktop permission prompt" })
            });
        }
        let schema = self
            .tools()
            .into_iter()
            .find(|t| t["name"] == name)
            .context("Unavailable workspace tool")?;
        let mut args = params
            .get("arguments")
            .cloned()
            .unwrap_or_else(|| json!({}));
        validate(&mut args, &schema["inputSchema"])?;
        let tc = ToolCallRef {
            id: new_uuid_v7(),
            name: name.into(),
            arguments: args.clone(),
        };
        let read = schema["annotations"]["readOnlyHint"] == true;
        let perm = self.policy.restrict(
            &tc,
            evaluate_permission_with_args(name, read, &args, &self.policy.mode, &[]),
        );
        ensure!(
            perm != PermissionDecision::Deny,
            "Blocked by chat permissions"
        );
        ensure!(self.policy.end(0, false).is_none(), "Run limit reached");
        if perm == PermissionDecision::Ask {
            self.confirm(
                name,
                &args,
                if binding.is_some() {
                    "remote workspace"
                } else {
                    "local workspace"
                },
            )
            .await?;
        }
        self.check_binding(binding).await?;
        ensure!(
            !self.cancel.is_cancelled()
                && self.policy.end(0, false).is_none()
                && self.policy.reserve(1),
            "Run stopped or limit reached"
        );
        if let Some(ctx) = &self.local {
            ensure!(binding.is_none(), "Workspace mismatch");
            for field in ["path", "cwd"] {
                if let Some(path) = args[field].as_str() {
                    vcore_core::path_guard::resolve_contained_path(&ctx.workspace_root, path)?;
                }
            }
            let registry = BuiltinRegistry::new();
            return tokio::select! {
            _=self.cancel.cancelled()=>Err(anyhow!("MCP turn cancelled")),
            result=registry.execute(name,args,ctx)=>result,
            };
        }
        let binding = binding.as_ref().context("Missing remote workspace")?;
        let key = self.key.context("Missing workspace key")?;
        tokio::select! {
            _=self.cancel.cancelled()=>Err(anyhow!("MCP turn cancelled")),
            result=execute(&self.db,&key,binding,name,&args)=>result,
        }
    }
}

fn validate(args: &mut Value, schema: &Value) -> Result<()> {
    let obj = args.as_object_mut().context("Expected tool arguments")?;
    for k in schema["required"].as_array().unwrap() {
        ensure!(obj.contains_key(k.as_str().unwrap()), "Missing {k}");
    }
    for (k, v) in obj {
        match schema["properties"][k.as_str()]["type"].as_str() {
            Some("string") => {
                let s = v.as_str().context("Expected text")?;
                if matches!(k.as_str(), "path" | "cwd") {
                    ensure!(!s.contains(['\r', '\n']), "Invalid path");
                    *v = json!(relative(s.trim())?);
                }
            }
            Some("integer") => ensure!(
                v.as_u64().is_some_and(|n| n > 0),
                "Expected a positive number"
            ),
            _ => return Err(anyhow!("Unexpected field {k}")),
        }
    }
    Ok(())
}

async fn handle(
    State(state): State<Arc<(Bridge, Binding)>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let (bridge, binding) = &*state;
    if bridge.cancel.is_cancelled()
        || headers.contains_key("origin")
        || headers.get("authorization").and_then(|h| h.to_str().ok()) != Some(bridge.auth.as_str())
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let id = &body["id"];
    if id.is_null() {
        return StatusCode::ACCEPTED.into_response();
    }
    let result = match body["method"].as_str().unwrap_or("") {
        "initialize" => {
            json!({"protocolVersion":match body.pointer("/params/protocolVersion").and_then(Value::as_str){
            Some("2025-11-25")=>"2025-11-25",Some("2025-03-26")=>"2025-03-26",_=>"2025-06-18"
        },"capabilities":{"tools":{}},"serverInfo":{"name":if binding.is_some(){"vcore_remote"}else{"vcore_local"},"version":env!("CARGO_PKG_VERSION")}})
        }
        "ping" => json!({}),
        "tools/list" => {
            bridge.ready.notify_one();
            json!({"tools":bridge.tools()})
        }
        "tools/call" => {
            let start = std::time::Instant::now();
            let index = bridge
                .counter
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
                + 1;
            let mut step = json!({"step_index":index,"step_type":"tool","provider":bridge.provider_label,"state":"ACTIVE","tool_name":body["params"]["name"],
                "tool_info":{"parameters":body["params"]["arguments"]}});
            if let Some(tx) = bridge.events.as_ref().and_then(|sender| sender.upgrade()) {
                let _ = tx.send(LlmEvent::HarnessStep { step: step.clone() }).await;
            }
            let result = bridge.call(binding, &body["params"]).await;
            let (error, text) = match result {
                Ok(v) => (false, v.to_string()),
                Err(e) => (true, e.to_string()),
            };
            step["tool_info"]["diff"] = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|v| v.get("diff").cloned())
                .unwrap_or_default();
            let preview = if text.len() > 128000 {
                format!(
                    "{}\n[Truncated]",
                    text.chars().take(64000).collect::<String>()
                )
            } else {
                text
            };
            step["state"] = json!("DONE");
            step["duration_seconds"] = json!(start.elapsed().as_secs_f64());
            step["tool_info"][if error { "error" } else { "output" }] = json!(preview);
            if let Some(tx) = bridge.events.as_ref().and_then(|sender| sender.upgrade()) {
                let _ = tx.send(LlmEvent::HarnessStep { step }).await;
            }
            json!({"isError":error,"content":[{"type":"text","text":preview}]})
        }
        _ => {
            return Json(
                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unknown method"}}),
            )
            .into_response()
        }
    };
    Json(json!({"jsonrpc":"2.0","id":id,"result":result})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    async fn fixture() -> Bridge {
        let (tx, _) = mpsc::channel(8);
        Bridge {
            db: DbPool::open_in_memory().await.unwrap(),
            key: Some([7; 32]),
            thread: "chat".into(),
            policy: crate::harness::RunPolicy::new(&json!({}), false),
            tx,
            questions: QuestionRegistry::new(),
            writable: false,
            final_step: false,
            cancel: CancellationToken::new(),
            auth: "Bearer fixture".into(),
            ready: Default::default(),
            events: None,
            counter: Default::default(),
            local: None,
            hybrid: false,
            provider_type: "antigravity".into(),
            provider_label: "Antigravity".into(),
            gate: Default::default(),
        }
    }

    #[tokio::test]
    async fn mcp_checks_token_binding_schema_and_permissions() {
        let mut bridge = fixture().await;
        let binding = Some(("remote".into(), "D:/project".into()));
        let list = json!({"id":1,"method":"tools/list"});
        let response = handle(
            State(Arc::new((fixture().await, binding.clone()))),
            HeaderMap::new(),
            Json(list),
        )
        .await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert!(bridge
            .call(
                &binding,
                &json!({"name":"run_command","arguments":{"command":"echo test"}})
            )
            .await
            .unwrap_err()
            .to_string()
            .contains("Unavailable"));
        for path in ["../file", "D:/other", "/root"] {
            assert!(bridge
                .call(
                    &binding,
                    &json!({"name":"read_file","arguments":{"path":path}})
                )
                .await
                .unwrap_err()
                .to_string()
                .contains("relative"));
        }
        assert!(bridge
            .call(
                &binding,
                &json!({"name":"list_files","arguments":{"background":true}})
            )
            .await
            .unwrap_err()
            .to_string()
            .contains("Unexpected"));
        assert!(bridge
            .call(
                &binding,
                &json!({"name":"read_file","arguments":{"path":"test"}})
            )
            .await
            .unwrap_err()
            .to_string()
            .contains("changed"));
        bridge.final_step = true;
        assert!(bridge.tools().is_empty());
    }

    #[tokio::test]
    async fn remote_write_requires_explicit_approval_and_rechecks_binding() {
        let mut bridge = fixture().await;
        let (tx, mut rx) = mpsc::channel(8);
        bridge.tx = tx;
        bridge.writable = true;
        bridge.policy.mode = "ask".into();
        let binding = Some(("remote".to_owned(), "D:/project".to_owned()));
        let params = json!({"name":"write_file","arguments":{"path":"demo.txt","content":"demo"}});
        for (choice, expected) in [("Deny", "declined"), ("Allow once", "changed")] {
            let answer = async {
                while let Some(event) = rx.recv().await {
                    if let AgentEvent::Question { question_id, .. } = event {
                        bridge
                            .questions
                            .reply(&question_id, vec![vec![choice.to_string()]]);
                        break;
                    }
                }
            };
            let exercise = async { tokio::join!(bridge.call(&binding, &params), answer) };
            let (result, ()) = tokio::time::timeout(std::time::Duration::from_secs(2), exercise)
                .await
                .unwrap();
            assert!(result.unwrap_err().to_string().contains(expected));
        }
    }

    #[tokio::test]
    async fn mcp_read_goes_to_bound_windows_agent() {
        let bridge = fixture().await;
        let db = &bridge.db;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let owner: String = sqlx::query_scalar("SELECT id FROM users LIMIT 1")
            .fetch_one(db.pool())
            .await
            .unwrap();
        let ws=vcore_remote::create_workspace(db,&bridge.key.unwrap(),&owner,serde_json::from_value(json!({
            "name":"fixture","transport":"exe","baseUrl":format!("http://{}",listener.local_addr().unwrap()),"token":"fixture"
        })).unwrap()).await.unwrap().0;
        sqlx::query("INSERT INTO cowork_threads(id,title,owner_id,created_at,updated_at) VALUES ('chat','chat',?,'now','now')").bind(&owner).execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO remote_threads(thread,remote,folder) VALUES('chat',?,'D:/repo')")
            .bind(&ws.id)
            .execute(db.pool())
            .await
            .unwrap();
        let app=Router::new().route("/api/read",axum::routing::get(|axum::extract::Query(q):axum::extract::Query<HashMap<String,String>>|async move {
            assert_eq!(q["path"],"D:/repo/test.txt");
            Json(json!({"content":"from remote"}))
        }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let result = bridge
            .call(
                &Some((ws.id, "D:/repo".into())),
                &json!({"name":"read_file","arguments":{"path":"test.txt"}}),
            )
            .await
            .unwrap();
        assert_eq!(result["content"], "from remote");
        server.abort();
    }

    #[test]
    fn mode_defaults() {
        assert_eq!(mode(&json!({})), "native");
        for choice in ["native", "mcp", "hybrid"] {
            assert_eq!(mode(&json!({"cliMode":choice})), choice);
        }
    }

    async fn local_fixture(root: &std::path::Path) -> Bridge {
        let mut bridge = fixture().await;
        bridge.key = None;
        bridge.writable = true;
        bridge.policy.mode = "allow".into();
        bridge.local = Some(ToolContext {
            versions: Some(Default::default()),
            terminals: Default::default(),
            thread_id: bridge.thread.clone(),
            workspace_root: root.to_owned(),
            db: bridge.db.clone(),
            is_admin: true,
            mode: "agent".into(),
            on_background: None,
            on_progress: None,
            on_terminal: None,
            image_gen: None,
            host_call: None,
        });
        bridge
    }

    #[tokio::test]
    async fn local_mcp_uses_workspace_and_checks_versions() {
        let root = tempfile::tempdir().unwrap();
        let bridge = local_fixture(root.path()).await;
        assert_eq!(bridge.tools().len(), 8);
        let write = json!({"name":"write_file","arguments":{"path":"demo.txt","content":"first"}});
        bridge.call(&None, &write).await.unwrap();
        let read = bridge
            .call(
                &None,
                &json!({"name":"read_file","arguments":{"path":"demo.txt"}}),
            )
            .await
            .unwrap();
        assert!(read["content"].as_str().unwrap().contains("first"));
        let edit = json!({"name":"edit","arguments":{"path":"demo.txt","target":"first","replacement":"second"}});
        let result = bridge.call(&None, &edit).await.unwrap();
        assert!(result["diff"].is_string());
        let path = root.path().join("demo.txt");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "second");
        std::fs::write(&path, "external").unwrap();
        assert!(bridge.call(&None, &write).await.is_err());
        assert!(bridge
            .call(
                &None,
                &json!({"name":"read_file","arguments":{"path":"../other.txt"}})
            )
            .await
            .is_err());
        assert_eq!(std::fs::read_to_string(path).unwrap(), "external");
    }

    #[tokio::test]
    async fn installed_acp_discovers_bridge_without_inference() {
        if std::env::var_os("VCORE_TEST_AGY_ACP").is_none() {
            return;
        }
        let bridge = fixture().await;
        let (tx, _rx) = mpsc::channel(4);
        let req: LlmRequest = serde_json::from_value(
            json!({"providerType":"antigravity","apiType":"chat-completions",
            "modelId":"gemini-helium-low","apiKey":"","messages":[],"systemPrompt":"","tools":[]}),
        )
        .unwrap();
        let root = tempfile::tempdir().unwrap();
        for hybrid in [false, true] {
            let mut local = local_fixture(root.path()).await;
            local.hybrid = hybrid;
            local.run(None, req.clone(), tx.clone()).await.unwrap();
        }
        bridge
            .run(Some(("fixture".into(), "D:/repo".into())), req, tx)
            .await
            .unwrap();
    }
}
