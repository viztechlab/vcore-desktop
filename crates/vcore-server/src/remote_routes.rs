use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    response::IntoResponse,
    routing::{get, post, put},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::Mutex;
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message as TungMsg};
use vcore_remote::{
    create_workspace, delete_workspace, get_workspace, list_workspaces, probe_remote,
    regenerate_token, resolve_decrypted_token, trust_host_key, update_workspace,
    CreateRemoteWorkspace, FramePacer, LocalAgentStatus, RemoteProbeResult, RemoteWorkspaceDto,
    UpdateRemoteWorkspace, MAX_BROWSER_BUFFERED_BYTES,
};

use crate::{AppError, AppState};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustKeyReq {
    pub host_key: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAgentToggleReq {
    pub enabled: bool,
    pub port: Option<u16>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserControlReq {
    pub url: Option<String>,
    pub action: Option<String>,
    pub lane: Option<String>,
    pub remote_workspace_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserWsQuery {
    pub ws: String,
    pub key: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ThreadBrowserState {
    pub open: bool,
    pub lane: String,
    pub url: String,
    pub remote_workspace_id: Option<String>,
}

pub type BrowserStateMap = Arc<Mutex<HashMap<String, ThreadBrowserState>>>;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/ai-cowork/remote-workspaces",
            get(list_remote).post(create_remote),
        )
        .route(
            "/api/ai-cowork/remote-workspaces/:id",
            put(update_remote).delete(delete_remote),
        )
        .route("/api/ai-cowork/remote-workspaces/:id/test", post(test_remote))
        .route(
            "/api/ai-cowork/remote-workspaces/:id/regenerate-token",
            post(regen_remote_token),
        )
        .route(
            "/api/ai-cowork/remote-workspaces/:id/host-key/trust",
            post(trust_remote_host_key),
        )
        .route(
            "/api/ai-cowork/local-agent",
            get(get_local_agent).post(set_local_agent),
        )
        .route("/api/ai-cowork/threads/:id/browser/state", get(browser_state))
        .route("/api/ai-cowork/threads/:id/browser/open", post(browser_open))
        .route("/api/ai-cowork/threads/:id/browser/close", post(browser_close))
        .route("/api/ai-cowork/threads/:id/browser/goto", post(browser_goto))
        .route("/api/ai-cowork/threads/:id/browser/nav", post(browser_nav))
        .route("/api/ai-cowork/threads/:id/browser/remote", post(browser_action))
        .route("/ai-cowork/browser/ws", get(browser_ws))
}

async fn list_remote(State(state): State<AppState>) -> Result<Json<Vec<RemoteWorkspaceDto>>, AppError> {
    let items = list_workspaces(&state.db)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(items))
}

async fn create_remote(
    State(state): State<AppState>,
    Json(req): Json<CreateRemoteWorkspace>,
) -> Result<Json<Value>, AppError> {
    let (owner_id,): (String,) =
        sqlx::query_as("SELECT id FROM users ORDER BY is_admin DESC, created_at ASC LIMIT 1")
            .fetch_one(state.db.pool())
            .await?;
    let (ws, token) = create_workspace(&state.db, &state.master_key, &owner_id, req)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "workspace": ws, "plainToken": token })))
}

async fn update_remote(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<UpdateRemoteWorkspace>,
) -> Result<Json<RemoteWorkspaceDto>, AppError> {
    let ws = update_workspace(&state.db, &state.master_key, &id, req)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(ws))
}

async fn delete_remote(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    state.remote_tunnels.stop_ssh_tunnel(&id).await;
    delete_workspace(&state.db, &id)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn test_remote(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<RemoteProbeResult>, AppError> {
    let res = probe_remote(&state.db, &state.master_key, &id)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(res))
}

async fn regen_remote_token(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let token = regenerate_token(&state.db, &state.master_key, &id)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true, "plainToken": token })))
}

async fn trust_remote_host_key(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<TrustKeyReq>,
) -> Result<Json<RemoteWorkspaceDto>, AppError> {
    let ws = trust_host_key(&state.db, &id, &req.host_key)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(ws))
}

async fn get_local_agent(State(state): State<AppState>) -> Json<LocalAgentStatus> {
    Json(state.remote_tunnels.local_agent_status().await)
}

async fn set_local_agent(
    State(state): State<AppState>,
    Json(req): Json<LocalAgentToggleReq>,
) -> Json<LocalAgentStatus> {
    Json(state.remote_tunnels.set_local_agent(req.enabled, req.port).await)
}

async fn browser_state(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
) -> Json<ThreadBrowserState> {
    let map = state.browser_states.lock().await;
    let st = map.get(&thread_id).cloned().unwrap_or(ThreadBrowserState {
        open: false,
        lane: "native".into(),
        url: "https://example.com".into(),
        remote_workspace_id: None,
    });
    Json(st)
}

async fn browser_open(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<BrowserControlReq>,
) -> Json<ThreadBrowserState> {
    let mut map = state.browser_states.lock().await;
    let entry = map.entry(thread_id).or_insert_with(|| ThreadBrowserState {
        open: true,
        lane: "native".into(),
        url: "https://example.com".into(),
        remote_workspace_id: None,
    });
    entry.open = true;
    if let Some(u) = req.url.filter(|s| !s.trim().is_empty()) {
        entry.url = u;
    }
    if let Some(l) = req.lane {
        entry.lane = l;
    }
    if req.remote_workspace_id.is_some() {
        entry.remote_workspace_id = req.remote_workspace_id;
    }
    Json(entry.clone())
}

async fn browser_close(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
) -> Json<Value> {
    let mut map = state.browser_states.lock().await;
    if let Some(entry) = map.get_mut(&thread_id) {
        entry.open = false;
    }
    Json(json!({ "ok": true }))
}

async fn browser_goto(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<BrowserControlReq>,
) -> Result<Json<ThreadBrowserState>, AppError> {
    let url = req.url.ok_or_else(|| AppError::bad_request("url required"))?;
    let mut map = state.browser_states.lock().await;
    let entry = map.entry(thread_id).or_insert_with(|| ThreadBrowserState {
        open: true,
        lane: "native".into(),
        url: url.clone(),
        remote_workspace_id: None,
    });
    entry.url = url;
    Ok(Json(entry.clone()))
}

async fn browser_nav(
    State(_state): State<AppState>,
    Path(_thread_id): Path<String>,
    Json(req): Json<BrowserControlReq>,
) -> Json<Value> {
    Json(json!({ "ok": true, "action": req.action.unwrap_or_else(|| "reload".into()) }))
}

async fn browser_ws(
    State(state): State<AppState>,
    Query(q): Query<BrowserWsQuery>,
    ws: WebSocketUpgrade,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_browser_ws(state, q, socket))
}


async fn browser_action(State(state):State<AppState>, Path(thread):Path<String>, Json(mut data):Json<Value>)->Result<Json<Value>,AppError>{
    let target=vcore_remote::workspace::binding(&state.db,&thread).await.map_err(|e|AppError::bad_request(e.to_string()))?
        .ok_or_else(||AppError::bad_request("Select a remote workspace in this thread"))?;
    if data["workspace"]!=target.0 || !matches!(data["action"].as_str(),Some("open"|"goto"|"state"|"tab"|"nav"|"profile"|"quality"|"resize"|"element"|"selection"|"insert"|"delete"|"close"|"downloads"|"screenshot")){
        return Err(AppError::bad_request("Invalid browser action or workspace"));
    }
    let mut args=json!({"key":thread});
    for key in ["action","url","op","profile","index","preset","fps","newProfile","mode","width","height","x","y","text"]{
        if let Some(value)=data.get_mut(key){args[key]=value.take();}
    }
    if let Some(url)=args["url"].as_str(){
        if !(url.starts_with("https://")||url.starts_with("http://")||url=="about:blank"){
            return Err(AppError::bad_request("HTTP(S) URL required"))
        }
    }
    let result=vcore_remote::workspace::execute(&state.db,&state.master_key,&target,"remote_browser",&args).await.map_err(|e|AppError::bad_request(e.to_string()))?;
    Ok(Json(result))
}

async fn connect_remote_browser(state:&AppState,id:&str,key:&str)->anyhow::Result<(tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>,Option<tokio::process::Child>)>{
    use anyhow::{ensure,Context};
    let remote=get_workspace(&state.db,id).await?;
    let mut tunnel=None;
    let (base,token)=if remote.transport=="ssh"{
        let info=vcore_remote::workspace::ssh(&state.db,&state.master_key,&remote,json!({"action":"probe"})).await?;
        let agent=&info["agent"];
        ensure!(agent["healthy"]==true,"Linux browser worker unavailable");
        let port=agent["port"].as_u64().context("Missing agent port")?;
        let token=agent["token"].as_str().context("Missing agent credential")?.to_string();
        // Relay exactly one loopback stream through the configured SSH connection.
        let mut child=vcore_remote::workspace::ssh_process(&state.db,&state.master_key,&remote,false).await?
          .arg(format!("python3 -u -c 'import os,socket,select\ns=socket.create_connection((\"127.0.0.1\",{port}));s.settimeout(None)\nwhile True:\n for f in select.select([0,s],[],[])[0]:\n  b=os.read(0,65536) if f==0 else s.recv(65536)\n  if not b: quit()\n  if f==0:s.sendall(b)\n  else:os.write(1,b)'")).spawn()?;
        let mut stream=tokio::io::join(child.stdout.take().unwrap(),child.stdin.take().unwrap());
        let listener=tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let address=listener.local_addr()?;
        let client=tokio::net::TcpStream::connect(address).await?;
        let (mut server,addr)=listener.accept().await?;
        ensure!(addr==client.local_addr()?,"Unexpected local peer");
        drop(listener);
        tokio::spawn(async move{let _=tokio::io::copy_bidirectional(&mut stream,&mut server).await;});
        let mut url=reqwest::Url::parse("ws://127.0.0.1/api/browser/ws")?;
        url.query_pairs_mut().append_pair("key",key);
        let mut request=url.as_str().into_client_request()?;
        request.headers_mut().insert("Authorization",format!("Bearer {token}").parse()?);
        tunnel=Some(child);
        let (upstream,_)=tokio_tungstenite::client_async(request,tokio_tungstenite::MaybeTlsStream::Plain(client)).await?;
        return Ok((upstream,tunnel));
    }else{
        (remote.base_url.context("Missing workspace URL")?,resolve_decrypted_token(&state.db,&state.master_key,id).await?.context("Missing workspace credential")?)
    };
    let mut url=reqwest::Url::parse(&base)?;
    let secure=url.scheme()=="https";
    ensure!(secure || matches!(url.host_str(),Some("127.0.0.1"|"localhost"|"[::1]")),"HTTPS required");
    url.set_scheme(if secure{"wss"}else{"ws"}).map_err(|_|anyhow::anyhow!("Invalid workspace URL"))?;
    url.set_path("/api/browser/ws");
    url.query_pairs_mut().clear().append_pair("key",key);
    let mut req=url.as_str().into_client_request()?;
    req.headers_mut().insert("Authorization",format!("Bearer {token}").parse()?);
    let connector = remote
        .ssh_host_key
        .as_deref()
        .and_then(|v| v.strip_prefix("tls:"))
        .and_then(|cert| {
            let bytes = hex::decode(cert).ok()?;
            let mut roots = rustls::RootCertStore::empty();
            roots.add(bytes.into()).ok()?;
            #[allow(deprecated)]
            let tls = rustls::ClientConfig::builder()
                .with_root_certificates(roots)
                .with_no_client_auth();
            Some(tokio_tungstenite::Connector::Rustls(std::sync::Arc::new(tls)))
        });
    let (upstream,_)=tokio_tungstenite::connect_async_tls_with_config(req,None,false,connector).await?;
    Ok((upstream,tunnel))
}

async fn handle_browser_ws(state: AppState, q: BrowserWsQuery, mut socket: WebSocket) {
    let Some(key)=q.key else{return};
    if !matches!(vcore_remote::workspace::binding(&state.db,&key).await, Ok(Some((id,_))) if id==q.ws){return;}
    let Ok(Ok((upstream,_tunnel)))=tokio::time::timeout(std::time::Duration::from_secs(20),connect_remote_browser(&state,&q.ws,&key)).await else {
        let _=socket.send(Message::Text(json!({"type":"error","message":"Remote browser connection failed"}).to_string())).await;
        return;
    };
    let (mut up_tx, mut up_rx) = upstream.split();
    let (mut cli_tx, mut cli_rx) = socket.split();

    let pacer = Arc::new(Mutex::new(FramePacer::new(MAX_BROWSER_BUFFERED_BYTES)));
    let pacer_in = pacer.clone();

    // Reads binary JPEG screencast frames through 256 KB FramePacer before sending to client
    let mut to_client = tokio::spawn(async move {
        while let Some(Ok(msg)) = up_rx.next().await {
            match msg {
                TungMsg::Binary(frame) => {
                    let next_frame = {
                        let mut p = pacer_in.lock().await;
                        p.push_frame(frame);
                        p.pop_frame()
                    };
                    if let Some(bytes) = next_frame {
                        if cli_tx.send(Message::Binary(bytes)).await.is_err() {
                            break;
                        }
                    }
                }
                TungMsg::Text(t) => {
                    if cli_tx.send(Message::Text(t)).await.is_err() {
                        break;
                    }
                }
                TungMsg::Close(_) => break,
                _ => {}
            }
        }
    });

    loop {
        let msg=tokio::select!{
            _=&mut to_client=>return,
            msg=cli_rx.next()=>match msg { Some(Ok(msg))=>msg,_=>break }
        };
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
