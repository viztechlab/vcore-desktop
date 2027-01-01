use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    response::IntoResponse,
    routing::{delete, get, post},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message as TungMsg};
use vcore_terminal::{
    discover_tasks, resolve_task_command, ShellProfile, TaskDiscoveryResult, TerminalManager,
    TerminalSessionInfo,
};

use crate::{resolve_thread_workspace_root, AppError, AppState};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSessionReq {
    pub thread_id: Option<String>,
    pub background: Option<bool>,
    pub cwd: Option<String>,
    pub shell: Option<String>,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
    pub command: Option<String>,
    pub task_label: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunTaskReq {
    pub source: Option<String>,
    pub label: String,
    #[serde(default)]
    pub inputs: HashMap<String, String>,
    pub shell: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalWsQuery {
    pub thread_id: Option<String>,
    pub session: Option<String>,
    pub shell: Option<String>,
    pub cwd: Option<String>,
    pub ws: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum ControlFrame {
    Input { data: String },
    Resize { cols: u16, rows: u16 },
    FocusAck,
    Ping,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/ai-cowork/terminal/shells", get(list_shells))
        .route(
            "/api/ai-cowork/terminal/sessions",
            get(list_sessions).post(create_session),
        )
        .route(
            "/api/ai-cowork/terminal/sessions/:session_id",
            delete(kill_session),
        )
        .route(
            "/api/ai-cowork/terminal/sessions/:session_id/focus",
            post(focus_session),
        )
        .route(
            "/api/ai-cowork/terminal/sessions/:session_id/release",
            post(release_session),
        )
        .route(
            "/api/ai-cowork/terminal/sessions/:session_id/background",
            post(background_session),
        )
        .route(
            "/api/ai-cowork/terminal/sessions/:session_id/continue",
            post(continue_session),
        )
        .route(
            "/api/ai-cowork/terminal/sessions/:session_id/output",
            get(session_output),
        )
        .route("/api/ai-cowork/threads/:id/tasks", get(list_tasks))
        .route("/api/ai-cowork/threads/:id/tasks/run", post(run_task))
        .route("/ai-cowork/terminal/ws", get(terminal_ws))
}

async fn list_shells() -> Json<Vec<ShellProfile>> {
    Json(TerminalManager::list_shells())
}

async fn background_session(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<TerminalSessionInfo>, AppError> {
    let session = state
        .terminals
        .get(&id)
        .await
        .ok_or_else(|| AppError::bad_request("Terminal not found"))?;
    let detached = session
        .detach()
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    // The user moved a running AGENT command to the background: register it
    // for the completion report/wake, like a background:true job.
    state.background_jobs.on_ui_background(&id);
    Ok(Json(detached))
}

async fn continue_session(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let session = state
        .terminals
        .get(&session_id)
        .await
        .ok_or_else(|| AppError::bad_request("Terminal not found"))?;
    if session.snapshot().exited {
        return Err(AppError::bad_request("Command already finished"));
    }
    session.release_wait();
    Ok(Json(json!({ "ok": true, "sessionId": session_id })))
}

async fn session_output(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, AppError> {
    let session = state
        .terminals
        .get(&session_id)
        .await
        .ok_or_else(|| AppError::bad_request("Terminal not found"))?;
    let max_chars = q
        .get("maxChars")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(4000)
        .clamp(128, 12000);
    let info = session.snapshot();
    let mut out = session.read_output(Some(0), max_chars, false);
    if let Some(obj) = out.as_object_mut() {
        obj.insert("title".into(), json!(info.title));
        obj.insert("command".into(), json!(info.command));
        obj.insert("cwd".into(), json!(info.cwd));
        obj.insert("shell".into(), json!(info.shell));
        obj.insert("exited".into(), json!(info.exited));
        obj.insert("createdAt".into(), json!(info.created_at));
        obj.insert("taskLabel".into(), json!(info.task_label));
    }
    Ok(Json(out))
}

async fn list_sessions(
    State(state): State<AppState>,
    Query(q): Query<HashMap<String, String>>,
) -> Json<Vec<TerminalSessionInfo>> {
    let mut sessions = state.terminals.list_sessions().await;
    if let Some(id) = q.get("threadId") {
        sessions.retain(|s| s.thread_id.as_ref() == Some(id));
    }
    Json(sessions)
}

async fn create_session(
    State(state): State<AppState>,
    Json(req): Json<CreateSessionReq>,
) -> Result<Json<TerminalSessionInfo>, AppError> {
    let cwd = if let Some(id) = &req.thread_id {
        resolve_thread_workspace_root(&state, id).await?
    } else {
        req.cwd
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
    };

    let sess = state
        .terminals
        .create_session(
            cwd,
            req.shell.as_deref(),
            req.cols.unwrap_or(100),
            req.rows.unwrap_or(28),
            req.command.as_deref(),
            req.task_label,
            req.thread_id,
            req.background.unwrap_or(false),
            // The panel's own jobs/tasks live in the panel; anything the user
            // starts here never appears in the chat background strip.
            "panel",
        )
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(sess.snapshot()))
}

async fn focus_session(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
) -> Result<Json<TerminalSessionInfo>, AppError> {
    let info = state
        .terminals
        .focus_session(&session_id, true)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(info))
}

async fn release_session(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
) -> Result<Json<TerminalSessionInfo>, AppError> {
    let info = state
        .terminals
        .focus_session(&session_id, false)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(info))
}

async fn kill_session(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
) -> Result<Json<Value>, AppError> {
    // Capture the tail before the session is removed so a user-stopped
    // background job still reports what it printed (stopped-by=user).
    if let Some(session) = state.terminals.get(&session_id).await {
        let info = session.snapshot();
        if info.background && !info.exited {
            let tail = session.read_output(Some(0), 6000, false)["output"]
                .as_str()
                .unwrap_or("")
                .to_string();
            state.background_jobs.on_user_stop(&session_id, &info, tail);
        }
    }
    state
        .terminals
        .kill_session(&session_id)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn list_tasks(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
) -> Result<Json<TaskDiscoveryResult>, AppError> {
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let res = discover_tasks(&root).map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(res))
}

async fn run_task(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<RunTaskReq>,
) -> Result<Json<TerminalSessionInfo>, AppError> {
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let discovered = discover_tasks(&root).map_err(|e| AppError::internal(e.to_string()))?;
    let task = discovered
        .tasks
        .into_iter()
        .find(|t| t.label == req.label && req.source.as_ref().map_or(true, |v| v == &t.source))
        .ok_or_else(|| AppError::bad_request(format!("task '{}' not found", req.label)))?;

    let command = resolve_task_command(&task, &root, &req.inputs);
    let cwd = vcore_terminal::tasks::resolve_task_cwd(&task, &root, &req.inputs)
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    if command.trim().is_empty() || command.contains("${input:") {
        return Err(AppError::bad_request("Missing task input or command"));
    }

    let sess = state
        .terminals
        .create_session(
            cwd,
            req.shell.as_deref(),
            120,
            32,
            Some(&command),
            Some(task.label),
            Some(thread_id),
            task.is_background,
            // Panel "Run task..." picker: VS Code `isBackground` only decides
            // non-blocking inside the shared terminal (web parity) - it stays
            // a panel tab, never a chat background row.
            "panel",
        )
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(sess.snapshot()))
}

async fn terminal_ws(
    State(state): State<AppState>,
    Query(q): Query<TerminalWsQuery>,
    ws: WebSocketUpgrade,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_terminal_ws(state, q, socket))
}

async fn handle_terminal_ws(state: AppState, q: TerminalWsQuery, mut socket: WebSocket) {
    if let Some(remote_id) = q.ws.as_deref().filter(|s| !s.trim().is_empty()) {
        if remote_id == "team-host" {
            if let Err(e) = team_terminal(&state, &q, &mut socket).await {
                let _ = socket
                    .send(Message::Text(
                        json!({"type":"error","message":e.to_string()}).to_string(),
                    ))
                    .await;
            }
            return;
        }
        proxy_remote_terminal(&state, remote_id, &q, socket).await;
        return;
    }

    let session = if let Some(sid) = q.session.as_deref().filter(|s| !s.trim().is_empty()) {
        state.terminals.get(sid).await
    } else {
        None
    };

    let session = match session {
        Some(s) => s,
        None if q.session.is_some() => {
            let _ = socket
                .send(Message::Text(
                    json!({"type":"error","message":"Session no longer exists"}).to_string(),
                ))
                .await;
            return;
        }
        None => {
            let cwd = q
                .cwd
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
            match state
                .terminals
                .create_session(cwd, q.shell.as_deref(), 100, 28, None, None, None, false, "panel")
                .await
            {
                Ok(s) => s,
                Err(e) => {
                    let _ = socket
                        .send(Message::Text(
                            json!({ "type": "error", "message": e.to_string() }).to_string(),
                        ))
                        .await;
                    return;
                }
            }
        }
    };

    let snap = session.snapshot();
    let _ = socket
        .send(Message::Text(
            json!({
                "type": "ready",
                "sessionId": snap.id,
                "pid": snap.pid,
                "shell": snap.shell,
                "cwd": snap.cwd,
            })
            .to_string(),
        ))
        .await;

    let (initial_buf, mut rx) = session.subscribe();
    if !initial_buf.is_empty() {
        let _ = socket.send(Message::Binary(initial_buf)).await;
    }

    let (mut ws_tx, mut ws_rx) = socket.split();

    let send_task = tokio::spawn(async move {
        loop {
            let chunk = match rx.recv().await {
                Ok(chunk) => chunk,
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => break,
            };
            if ws_tx.send(Message::Binary(chunk)).await.is_err() {
                break;
            }
        }
    });

    while let Some(Ok(msg)) = ws_rx.next().await {
        match msg {
            Message::Binary(bytes) => {
                let _ = session.write_input(&bytes);
            }
            Message::Text(text) => {
                if let Ok(ctrl) = serde_json::from_str::<ControlFrame>(&text) {
                    match ctrl {
                        ControlFrame::Input { data } => {
                            let _ = session.write_input(data.as_bytes());
                        }
                        ControlFrame::Resize { cols, rows } => {
                            let _ = session.resize(cols, rows);
                        }
                        ControlFrame::FocusAck => session.focus_ack.notify_waiters(),
                        ControlFrame::Ping => {}
                    }
                } else {
                    let _ = session.write_input(text.as_bytes());
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    send_task.abort();
}

async fn ssh_terminal(
    state: &AppState,
    ws: &vcore_remote::RemoteWorkspaceDto,
    folder: Option<&str>,
    socket: &mut WebSocket,
) -> anyhow::Result<()> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut cmd = vcore_remote::workspace::ssh_process(&state.db, &state.master_key, ws, true).await?;
    if let Some(root) = folder {
        cmd.arg(format!(
            "cd '{}' && exec \"$SHELL\" -i",
            root.replace('\'', "'\\''")
        ));
    }
    let mut proc = cmd.spawn()?;
    let mut stdin = proc.stdin.take().unwrap();
    let mut stdout = proc.stdout.take().unwrap();
    let mut stderr = proc.stderr.take().unwrap();
    let mut out = [0u8; 16384];
    let mut err = [0u8; 4096];
    let mut errors_open = true;
    loop {
        tokio::select! {
            data=stdout.read(&mut out)=>{
                let n=data?;
                if n==0{break}
                socket.send(Message::Binary(out[..n].to_vec())).await?;
            }
            data=stderr.read(&mut err),if errors_open=>{
                let n=data?;
                if n==0{errors_open=false;}else{socket.send(Message::Binary(err[..n].to_vec())).await?;}
            }
            incoming=socket.recv()=>match incoming{
                Some(Ok(Message::Text(frame)))=>{
                    let data:Value=serde_json::from_str(&frame)?;
                    if data["type"]=="input"{
                        if let Some(text)=data["data"].as_str(){stdin.write_all(text.as_bytes()).await?;}
                    }
                }
                Some(Ok(Message::Binary(data)))=>stdin.write_all(&data).await?,
                Some(Ok(Message::Ping(_)|Message::Pong(_)))=>{},
                _=>break
            }
        }
    }
    Ok(())
}

async fn terminal_ticket(
    state: &AppState,
    id: &str,
    base: &str,
    query: &TerminalWsQuery,
    folder: Option<&str>,
) -> anyhow::Result<String> {
    let mut url = reqwest::Url::parse(base)?;
    let secure = url.scheme() == "https";
    anyhow::ensure!(
        secure
            || url.scheme() == "http" && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")),
        "Use HTTPS or a local tunnel"
    );
    let token = vcore_remote::resolve_decrypted_token(&state.db, &state.master_key, id)
        .await?
        .unwrap_or_default();
    let ws = vcore_remote::get_workspace(&state.db, id).await?;
    let response = vcore_remote::workspace::http_builder(&ws)?
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(10))
        .build()?
        .post(url.join("/api/ws-ticket")?)
        .bearer_auth(token)
        .json(&json!({"path":"/api/terminal/ws"}))
        .send()
        .await?
        .error_for_status()?
        .json::<Value>()
        .await?;
    let ticket = response["ticket"]
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("Missing terminal ticket"))?;
    url.set_scheme(if secure { "wss" } else { "ws" })
        .map_err(|_| anyhow::anyhow!("Invalid URL"))?;
    url.set_path("/api/terminal/ws");
    let mut params = url.query_pairs_mut();
    params
        .clear()
        .append_pair("ticket", ticket)
        .append_pair("scope", query.thread_id.as_deref().unwrap_or(""));
    if let Some(v) = &query.session {
        params.append_pair("session", v);
    }
    if let Some(v) = folder {
        params.append_pair("folder", v);
    }
    if query.session.is_none() && query.shell.as_deref()==Some("powershell.exe") {
        params.append_pair("shell","powershell.exe");
    }
    drop(params);
    Ok(url.into())
}

async fn proxy_remote_terminal(
    state: &AppState,
    remote_id: &str,
    query: &TerminalWsQuery,
    mut socket: WebSocket,
) {
    let Ok(ws_info) = vcore_remote::get_workspace(&state.db, remote_id).await else {
        let _ = socket
            .send(Message::Text(
                json!({ "type": "error", "message": "Remote workspace not found" }).to_string(),
            ))
            .await;
        return;
    };
    let binding =
        match vcore_remote::workspace::binding(&state.db, query.thread_id.as_deref().unwrap_or("")).await {
            Ok(binding) => binding,
            Err(_) => return,
        };
    let folder = binding
        .as_ref()
        .filter(|(id, _)| id == remote_id)
        .map(|(_, root)| root.as_str());
    if ws_info.transport == "ssh" {
        if let Err(err) = ssh_terminal(state, &ws_info, folder, &mut socket).await {
            let _ = socket
                .send(Message::Text(
                    json!({"type":"error","message":err.to_string()}).to_string(),
                ))
                .await;
        }
        return;
    }
    let full_url = match terminal_ticket(
        state,
        remote_id,
        ws_info.base_url.as_deref().unwrap_or(""),
        query,
        folder,
    )
    .await
    {
        Ok(url) => url,
        Err(e) => {
            let _ = socket
                .send(Message::Text(
                    json!({"type":"error","message":e.to_string()}).to_string(),
                ))
                .await;
            return;
        }
    };
    let Ok(req) = full_url.into_client_request() else {
        return;
    };
    let connector = if let Some(cert) = ws_info
        .ssh_host_key
        .as_deref()
        .and_then(|v| v.strip_prefix("tls:"))
    {
        let Ok(bytes) = hex::decode(cert) else { return };
        let mut roots = rustls::RootCertStore::empty();
        if roots.add(bytes.into()).is_err() {
            return;
        }
        #[allow(deprecated)]
        let tls = rustls::ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth();
        Some(tokio_tungstenite::Connector::Rustls(std::sync::Arc::new(tls)))
    } else {
        None
    };
    let Ok((upstream, _)) =
        tokio_tungstenite::connect_async_tls_with_config(req, None, false, connector).await
    else {
        let _ = socket
            .send(Message::Text(
                json!({ "type": "error", "message": "Failed to reach remote terminal agent" }).to_string(),
            ))
            .await;
        return;
    };

    let (mut up_tx, mut up_rx) = upstream.split();
    let (mut cli_tx, mut cli_rx) = socket.split();

    let to_client = tokio::spawn(async move {
        while let Some(Ok(msg)) = up_rx.next().await {
            let mapped = match msg {
                TungMsg::Binary(b) => Message::Binary(b),
                TungMsg::Text(t) => Message::Text(t),
                TungMsg::Close(_) => break,
                _ => continue,
            };
            if cli_tx.send(mapped).await.is_err() {
                break;
            }
        }
    });

    while let Some(Ok(msg)) = cli_rx.next().await {
        let mapped = match msg {
            Message::Binary(b) => TungMsg::Binary(b),
            Message::Text(t) => TungMsg::Text(t),
            Message::Close(_) => break,
            _ => continue,
        };
        if up_tx.send(mapped).await.is_err() {
            break;
        }
    }

    to_client.abort();
}

async fn team_terminal(state: &AppState, q: &TerminalWsQuery, socket: &mut WebSocket) -> anyhow::Result<()> {
    use anyhow::{ensure, Context};
    use base64::{engine::general_purpose::STANDARD, Engine};
    let thread = q.thread_id.as_deref().context("Missing thread")?;
    ensure!(
        matches!(crate::live::linked(state, thread).await, Ok(true)),
        "No host connection"
    );
    let id = if let Some(id) = &q.session {
        id.clone()
    } else {
        let data = crate::live::call(state, thread, "terminal", json!({"action":"create"})).await?;
        data["id"].as_str().context("No terminal")?.to_owned()
    };
    socket
        .send(Message::Text(json!({"type":"ready","id":id}).to_string()))
        .await?;
    let mut offset = 0;
    let mut delay = 0;
    loop {
        let mut body = json!({"id":id,"since":offset});
        tokio::select! {
        _=tokio::time::sleep(std::time::Duration::from_millis(delay))=>{}
        incoming=socket.recv()=>match incoming{
        Some(Ok(Message::Text(frame)))=>{
        let msg:Value=serde_json::from_str(&frame)?;
        match msg["type"].as_str(){
        Some("input")=>body["input"]=msg["data"].clone(),
        Some("resize")=>{body["cols"]=msg["cols"].clone();body["rows"]=msg["rows"].clone();}
        _=>continue
        }
        }
        Some(Ok(Message::Ping(_)|Message::Pong(_)))=>continue,
        _=>break
        }
        }
        let packet = crate::live::call(state, thread, "pty", body).await?;
        let data = STANDARD.decode(packet["data"].as_str().context("Missing output")?)?;
        offset = packet["offset"].as_u64().context("Invalid offset")?;
        if !data.is_empty() {
            delay = if data.len() == 65536 { 0 } else { 35 };
            socket.send(Message::Binary(data)).await?;
        } else if packet["exit"] == true {
            break;
        } else {
            delay = (delay + 50).min(450)
        }
    }
    Ok(())
}
