//! Host CDP (Chrome DevTools Protocol) Screencast Gateway.
//!
//! When VCORE Cowork is accessed remotely (from a paired phone, tablet,
//! web browser, or future Android/iOS APK), native Tauri WebView2 cannot render
//! inside a remote browser and external websites block `<iframe>` embedding.
//! This module launches a headless Chromium/Edge process on the host PC with
//! `--remote-debugging-port=0` and pipes interactive CDP screencast frames
//! (raw JPEG binary frames) + mouse/touch/keyboard/navigation commands over
//! `/api/browser/cdp/ws`.

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
};
use tokio::sync::Mutex;
use tokio_tungstenite::tungstenite::Message as TungMsg;

use crate::{AppError, AppState};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CdpWsQuery {
    pub tab: Option<String>,
    pub url: Option<String>,
    pub w: Option<u32>,
    pub h: Option<u32>,
    pub mobile: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CdpCloseReq {
    pub tab: String,
}

pub struct CdpTabProc {
    child: tokio::process::Child,
    ws_url: String,
    epoch: u64,
    last_url: String,
}

#[derive(Default)]
pub struct CdpBrowserManager {
    tabs: Mutex<HashMap<String, CdpTabProc>>,
    next_id: AtomicU64,
}

pub type CdpBrowserState = Arc<CdpBrowserManager>;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/browser/cdp/ws", get(cdp_ws_handler))
        .route("/api/browser/cdp/close", post(cdp_close_handler))
        .route("/api/browser/cdp/status", get(cdp_status_handler))
}

fn sanitize_tab_id(raw: &str) -> String {
    let clean: String = raw
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .take(64)
        .collect();
    if clean.is_empty() {
        "tab-1".to_string()
    } else {
        clean
    }
}

fn locate_chromium_bin() -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("VCORE_BROWSER_BIN") {
        let p = PathBuf::from(custom.trim());
        if p.is_file() {
            return Some(p);
        }
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    #[cfg(windows)]
    {
        for env_key in ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"] {
            if let Ok(base) = std::env::var(env_key) {
                let b = PathBuf::from(base);
                candidates.push(b.join(r"Microsoft\Edge\Application\msedge.exe"));
                candidates.push(b.join(r"Google\Chrome\Application\chrome.exe"));
                candidates.push(b.join(r"BraveSoftware\Brave-Browser\Application\brave.exe"));
                candidates.push(b.join(r"Chromium\Application\chrome.exe"));
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        candidates.push(PathBuf::from("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"));
        candidates.push(PathBuf::from("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"));
        candidates.push(PathBuf::from("/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"));
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        for p in [
            "/usr/bin/google-chrome",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/usr/bin/microsoft-edge",
        ] {
            candidates.push(PathBuf::from(p));
        }
    }

    candidates.into_iter().find(|p| p.is_file())
}

async fn cdp_status_handler() -> Json<Value> {
    let bin = locate_chromium_bin();
    Json(json!({
        "available": bin.is_some(),
        "binary": bin.map(|p| p.to_string_lossy().to_string()),
    }))
}

async fn cdp_close_handler(
    State(state): State<AppState>,
    Json(req): Json<CdpCloseReq>,
) -> Result<Json<Value>, AppError> {
    let tab = sanitize_tab_id(&req.tab);
    let mut tabs = state.cdp_browsers.tabs.lock().await;
    if let Some(mut proc) = tabs.remove(&tab) {
        let _ = proc.child.kill().await;
    }
    Ok(Json(json!({ "ok": true })))
}

async fn fetch_page_ws_url(port: u16) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let list_url = format!("http://127.0.0.1:{port}/json/list");
    for _ in 0..20 {
        if let Ok(resp) = client.get(&list_url).send().await {
            if let Ok(items) = resp.json::<Vec<Value>>().await {
                if let Some(ws) = items.iter().find_map(|item| {
                    let kind = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    if kind == "page" {
                        item.get("webSocketDebuggerUrl")
                            .and_then(|v| v.as_str())
                            .map(str::to_string)
                    } else {
                        None
                    }
                }) {
                    return Ok(ws);
                }
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }

    // Fallback: ask CDP to open a blank tab.
    let new_url = format!("http://127.0.0.1:{port}/json/new?about:blank");
    if let Ok(resp) = client.put(&new_url).send().await {
        if let Ok(item) = resp.json::<Value>().await {
            if let Some(ws) = item.get("webSocketDebuggerUrl").and_then(|v| v.as_str()) {
                return Ok(ws.to_string());
            }
        }
    }
    Err("Timed out waiting for headless browser DevTools page target.".into())
}

async fn ensure_tab_session(
    state: &AppState,
    tab_id: &str,
    data_dir: &Path,
    width: u32,
    height: u32,
) -> Result<(String, u64, bool, String), String> {
    let mut tabs = state.cdp_browsers.tabs.lock().await;

    if let Some(proc) = tabs.get_mut(tab_id) {
        let alive = matches!(proc.child.try_wait(), Ok(None));
        if alive {
            // Verify target still responds.
            if tokio_tungstenite::connect_async(&proc.ws_url).await.is_ok() {
                let epoch = state.cdp_browsers.next_id.fetch_add(1, Ordering::Relaxed) + 1;
                proc.epoch = epoch;
                return Ok((proc.ws_url.clone(), epoch, false, proc.last_url.clone()));
            }
        }
        let _ = proc.child.kill().await;
        tabs.remove(tab_id);
    }

    let bin = locate_chromium_bin().ok_or_else(|| {
        "No Chromium/Edge browser found on the host PC. Install Microsoft Edge or Google Chrome, or set VCORE_BROWSER_BIN."
            .to_string()
    })?;

    let profile_dir = data_dir.join("browser-cdp").join(tab_id);
    std::fs::create_dir_all(&profile_dir)
        .map_err(|e| format!("Failed creating browser profile dir: {e}"))?;

    let port_file = profile_dir.join("DevToolsActivePort");
    let _ = std::fs::remove_file(&port_file);
    let _ = std::fs::remove_file(profile_dir.join("SingletonLock"));

    let mut cmd = tokio::process::Command::new(&bin);
    cmd.args([
        "--headless=new",
        "--remote-debugging-port=0",
        &format!("--user-data-dir={}", profile_dir.display()),
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
        "--disable-features=TranslateUI",
        "--mute-audio",
        &format!("--window-size={width},{height}"),
        "about:blank",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed starting host headless browser: {e}"))?;

    // Wait up to 8s for DevToolsActivePort to appear.
    let mut found_port: Option<u16> = None;
    for _ in 0..160 {
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!("Headless browser exited early ({status})."));
        }
        if let Ok(raw) = std::fs::read_to_string(&port_file) {
            if let Some(first_line) = raw.lines().next() {
                if let Ok(p) = first_line.trim().parse::<u16>() {
                    found_port = Some(p);
                    break;
                }
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }

    let Some(port) = found_port else {
        let _ = child.kill().await;
        return Err("Timed out waiting for headless browser DevToolsActivePort.".into());
    };

    let ws_url = match fetch_page_ws_url(port).await {
        Ok(u) => u,
        Err(e) => {
            let _ = child.kill().await;
            return Err(e);
        }
    };

    let epoch = state.cdp_browsers.next_id.fetch_add(1, Ordering::Relaxed) + 1;
    tabs.insert(
        tab_id.to_string(),
        CdpTabProc {
            child,
            ws_url: ws_url.clone(),
            epoch,
            last_url: "about:blank".to_string(),
        },
    );

    Ok((ws_url, epoch, true, "about:blank".to_string()))
}

fn normalize_nav_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "about:blank".to_string();
    }
    if trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
        || trimmed == "about:blank"
    {
        return trimmed.to_string();
    }
    let lower = trimmed.to_lowercase();
    if lower.starts_with("localhost")
        || lower.starts_with("127.0.0.1")
        || lower.starts_with("[::1]")
    {
        return format!("http://{trimmed}");
    }
    if !trimmed.contains(' ') && trimmed.contains('.') {
        return format!("https://{trimmed}");
    }
    format!(
        "https://www.google.com/search?q={}",
        url_encode_component(trimmed)
    )
}

fn url_encode_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char)
            }
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

async fn send_cdp(
    tx: &mut futures_util::stream::SplitSink<
        tokio_tungstenite::WebSocketStream<
            tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
        >,
        TungMsg,
    >,
    id_counter: &mut u64,
    method: &str,
    params: Value,
) -> Result<u64, ()> {
    *id_counter += 1;
    let id = *id_counter;
    let payload = json!({
        "id": id,
        "method": method,
        "params": params,
    });
    tx.send(TungMsg::Text(payload.to_string()))
        .await
        .map_err(|_| ())?;
    Ok(id)
}

async fn cdp_ws_handler(
    State(state): State<AppState>,
    Query(q): Query<CdpWsQuery>,
    ws: WebSocketUpgrade,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_cdp_ws(state, q, socket))
}

async fn handle_cdp_ws(state: AppState, q: CdpWsQuery, mut client_ws: WebSocket) {
    let tab_id = sanitize_tab_id(q.tab.as_deref().unwrap_or("tab-1"));
    let mut width = q.w.unwrap_or(1024).clamp(320, 1920);
    let mut height = q.h.unwrap_or(720).clamp(360, 1440);
    let mut is_mobile_emulation = q.mobile.unwrap_or(false);

    let data_dir = state.config.read().await.data_dir.clone();
    let (cdp_ws_url, my_epoch, is_fresh, last_url) =
        match ensure_tab_session(&state, &tab_id, &data_dir, width, height).await {
            Ok(v) => v,
            Err(err) => {
                let _ = client_ws
                    .send(Message::Text(json!({ "type": "error", "message": err }).to_string()))
                    .await;
                return;
            }
        };

    let Ok((cdp_stream, _)) = tokio_tungstenite::connect_async(&cdp_ws_url).await else {
        let _ = client_ws
            .send(Message::Text(
                json!({ "type": "error", "message": "Could not attach to host browser CDP target." })
                    .to_string(),
            ))
            .await;
        return;
    };

    let (mut cdp_tx, mut cdp_rx) = cdp_stream.split();
    let (mut cli_tx, mut cli_rx) = client_ws.split();

    let mut rpc_id: u64 = 0;
    let mut history_rpc_id: Option<u64> = None;
    let mut info_rpc_id: Option<u64> = None;
    let mut nav_back_pending = false;
    let mut nav_fwd_pending = false;

    let _ = send_cdp(&mut cdp_tx, &mut rpc_id, "Page.enable", json!({})).await;
    let _ = send_cdp(&mut cdp_tx, &mut rpc_id, "Runtime.enable", json!({})).await;
    let _ = send_cdp(
        &mut cdp_tx,
        &mut rpc_id,
        "Emulation.setDeviceMetricsOverride",
        json!({
            "width": width,
            "height": height,
            "deviceScaleFactor": if is_mobile_emulation { 2 } else { 1 },
            "mobile": is_mobile_emulation,
        }),
    )
    .await;
    let _ = send_cdp(
        &mut cdp_tx,
        &mut rpc_id,
        "Page.startScreencast",
        json!({
            "format": "jpeg",
            "quality": 72,
            "maxWidth": width,
            "maxHeight": height,
            "everyNthFrame": 1,
        }),
    )
    .await;

    if let Some(ref initial_url) = q.url {
        let clean = normalize_nav_url(initial_url);
        if (is_fresh || last_url == "about:blank") && clean != "about:blank" {
            let _ = send_cdp(
                &mut cdp_tx,
                &mut rpc_id,
                "Page.navigate",
                json!({ "url": clean }),
            )
            .await;
        }
    }
    if let Ok(id) = send_cdp(&mut cdp_tx, &mut rpc_id, "Page.getNavigationHistory", json!({})).await
    {
        history_rpc_id = Some(id);
    }

    let _ = cli_tx
        .send(Message::Text(
            json!({
                "type": "ready",
                "width": width,
                "height": height,
            })
            .to_string(),
        ))
        .await;

    let mut meta_tick = tokio::time::interval(std::time::Duration::from_millis(1200));
    meta_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        tokio::select! {
            _ = meta_tick.tick() => {
                // Exit cleanly if another viewer replaced this tab connection.
                {
                    let guard = state.cdp_browsers.tabs.lock().await;
                    if let Some(proc) = guard.get(&tab_id) {
                        if proc.epoch != my_epoch {
                            break;
                        }
                    }
                }
                if let Ok(id) = send_cdp(&mut cdp_tx, &mut rpc_id, "Page.getNavigationHistory", json!({})).await {
                    info_rpc_id = Some(id);
                }
            }
            msg = cdp_rx.next() => {
                let Some(Ok(frame)) = msg else { break; };
                let TungMsg::Text(txt) = frame else { continue; };
                let Ok(val) = serde_json::from_str::<Value>(&txt) else { continue; };

                // Handle RPC responses we initiated (navigation history / title / URL).
                if let Some(id) = val.get("id").and_then(|v| v.as_u64()) {
                    if history_rpc_id == Some(id) || info_rpc_id == Some(id) {
                        if history_rpc_id == Some(id) { history_rpc_id = None; }
                        if info_rpc_id == Some(id) { info_rpc_id = None; }
                        if let Some(res) = val.get("result") {
                            let idx = res.get("currentIndex").and_then(|v| v.as_i64()).unwrap_or(0);
                            let entries = res.get("entries").and_then(|v| v.as_array());
                            if let Some(arr) = entries {
                                if nav_back_pending && idx > 0 {
                                    nav_back_pending = false;
                                    if let Some(entry_id) = arr.get((idx - 1) as usize).and_then(|e| e.get("id")).and_then(|v| v.as_i64()) {
                                        let _ = send_cdp(&mut cdp_tx, &mut rpc_id, "Page.navigateToHistoryEntry", json!({ "entryId": entry_id })).await;
                                    }
                                    continue;
                                }
                                if nav_fwd_pending && ((idx + 1) as usize) < arr.len() {
                                    nav_fwd_pending = false;
                                    if let Some(entry_id) = arr.get((idx + 1) as usize).and_then(|e| e.get("id")).and_then(|v| v.as_i64()) {
                                        let _ = send_cdp(&mut cdp_tx, &mut rpc_id, "Page.navigateToHistoryEntry", json!({ "entryId": entry_id })).await;
                                    }
                                    continue;
                                }
                                nav_back_pending = false;
                                nav_fwd_pending = false;
                                if let Some(cur) = arr.get(idx as usize) {
                                    let url = cur.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
                                    let title = cur.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
                                    {
                                        let mut guard = state.cdp_browsers.tabs.lock().await;
                                        if let Some(proc) = guard.get_mut(&tab_id) {
                                            proc.last_url = url.clone();
                                        }
                                    }
                                    let _ = cli_tx.send(Message::Text(json!({
                                        "type": "meta",
                                        "url": url,
                                        "title": title,
                                        "canGoBack": idx > 0,
                                        "canGoForward": ((idx + 1) as usize) < arr.len(),
                                        "width": width,
                                        "height": height,
                                    }).to_string())).await;
                                }
                            }
                        }
                    }
                    continue;
                }

                let method = val.get("method").and_then(|v| v.as_str()).unwrap_or("");
                if method == "Page.screencastFrame" {
                    if let Some(params) = val.get("params") {
                        let session_id = params.get("sessionId").and_then(|v| v.as_i64()).unwrap_or(0);
                        let data_b64 = params.get("data").and_then(|v| v.as_str()).unwrap_or("");
                        if !data_b64.is_empty() {
                            if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data_b64) {
                                // Ack before or right after forwarding so Chromium maintains steady pace.
                                let _ = send_cdp(
                                    &mut cdp_tx,
                                    &mut rpc_id,
                                    "Page.screencastFrameAck",
                                    json!({ "sessionId": session_id }),
                                )
                                .await;
                                if cli_tx.send(Message::Binary(bytes)).await.is_err() {
                                    break;
                                }
                                continue;
                            }
                        }
                        let _ = send_cdp(
                            &mut cdp_tx,
                            &mut rpc_id,
                            "Page.screencastFrameAck",
                            json!({ "sessionId": session_id }),
                        )
                        .await;
                    }
                } else if method == "Page.frameNavigated" || method == "Page.navigatedWithinDocument" {
                    if let Ok(id) = send_cdp(&mut cdp_tx, &mut rpc_id, "Page.getNavigationHistory", json!({})).await {
                        info_rpc_id = Some(id);
                    }
                }
            }
            cli_msg = cli_rx.next() => {
                let Some(Ok(msg)) = cli_msg else { break; };
                match msg {
                    Message::Close(_) => break,
                    Message::Ping(p) => {
                        let _ = cli_tx.send(Message::Pong(p)).await;
                    }
                    Message::Text(txt) => {
                        let Ok(cmd) = serde_json::from_str::<Value>(&txt) else { continue; };
                        let kind = cmd.get("type").and_then(|v| v.as_str()).unwrap_or("");
                        match kind {
                            "ping" => {
                                let _ = cli_tx.send(Message::Text(json!({ "type": "pong" }).to_string())).await;
                            }
                            "goto" => {
                                if let Some(u) = cmd.get("url").and_then(|v| v.as_str()) {
                                    let clean = normalize_nav_url(u);
                                    let _ = send_cdp(&mut cdp_tx, &mut rpc_id, "Page.navigate", json!({ "url": clean })).await;
                                }
                            }
                            "nav" => {
                                let action = cmd.get("action").and_then(|v| v.as_str()).unwrap_or("");
                                match action {
                                    "back" => {
                                        nav_back_pending = true;
                                        nav_fwd_pending = false;
                                        if let Ok(id) = send_cdp(&mut cdp_tx, &mut rpc_id, "Page.getNavigationHistory", json!({})).await {
                                            history_rpc_id = Some(id);
                                        }
                                    }
                                    "forward" => {
                                        nav_fwd_pending = true;
                                        nav_back_pending = false;
                                        if let Ok(id) = send_cdp(&mut cdp_tx, &mut rpc_id, "Page.getNavigationHistory", json!({})).await {
                                            history_rpc_id = Some(id);
                                        }
                                    }
                                    "reload" => {
                                        let _ = send_cdp(&mut cdp_tx, &mut rpc_id, "Page.reload", json!({})).await;
                                    }
                                    "hard-reload" => {
                                        let _ = send_cdp(&mut cdp_tx, &mut rpc_id, "Page.reload", json!({ "ignoreCache": true })).await;
                                    }
                                    "clear-cookies" => {
                                        let _ = send_cdp(&mut cdp_tx, &mut rpc_id, "Network.clearBrowserCookies", json!({})).await;
                                        let _ = send_cdp(&mut cdp_tx, &mut rpc_id, "Page.reload", json!({})).await;
                                    }
                                    "clear-cache" => {
                                        let _ = send_cdp(&mut cdp_tx, &mut rpc_id, "Network.clearBrowserCache", json!({})).await;
                                        let _ = send_cdp(&mut cdp_tx, &mut rpc_id, "Page.reload", json!({ "ignoreCache": true })).await;
                                    }
                                    _ => {}
                                }
                            }
                            "resize" => {
                                let w = cmd.get("width").and_then(|v| v.as_u64()).unwrap_or(width as u64).clamp(320, 1920) as u32;
                                let h = cmd.get("height").and_then(|v| v.as_u64()).unwrap_or(height as u64).clamp(360, 1440) as u32;
                                let mob = cmd.get("mobile").and_then(|v| v.as_bool()).unwrap_or(is_mobile_emulation);
                                if w != width || h != height || mob != is_mobile_emulation {
                                    width = w;
                                    height = h;
                                    is_mobile_emulation = mob;
                                    let _ = send_cdp(
                                        &mut cdp_tx,
                                        &mut rpc_id,
                                        "Emulation.setDeviceMetricsOverride",
                                        json!({
                                            "width": width,
                                            "height": height,
                                            "deviceScaleFactor": if is_mobile_emulation { 2 } else { 1 },
                                            "mobile": is_mobile_emulation,
                                        }),
                                    )
                                    .await;
                                    let _ = send_cdp(
                                        &mut cdp_tx,
                                        &mut rpc_id,
                                        "Page.startScreencast",
                                        json!({
                                            "format": "jpeg",
                                            "quality": 72,
                                            "maxWidth": width,
                                            "maxHeight": height,
                                            "everyNthFrame": 1,
                                        }),
                                    )
                                    .await;
                                }
                            }
                            "mouse" => {
                                let act = cmd.get("action").and_then(|v| v.as_str()).unwrap_or("move");
                                let x = cmd.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0);
                                let y = cmd.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
                                let btn = cmd.get("button").and_then(|v| v.as_str()).unwrap_or("left");
                                let ev_type = match act {
                                    "down" => "mousePressed",
                                    "up" => "mouseReleased",
                                    _ => "mouseMoved",
                                };
                                let click_count = if act == "down" || act == "up" { 1 } else { 0 };
                                let _ = send_cdp(
                                    &mut cdp_tx,
                                    &mut rpc_id,
                                    "Input.dispatchMouseEvent",
                                    json!({
                                        "type": ev_type,
                                        "x": x,
                                        "y": y,
                                        "button": if act == "move" { "none" } else { btn },
                                        "clickCount": click_count,
                                    }),
                                )
                                .await;
                            }
                            "wheel" => {
                                let x = cmd.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0);
                                let y = cmd.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
                                let dx = cmd.get("deltaX").and_then(|v| v.as_f64()).unwrap_or(0.0);
                                let dy = cmd.get("deltaY").and_then(|v| v.as_f64()).unwrap_or(0.0);
                                let _ = send_cdp(
                                    &mut cdp_tx,
                                    &mut rpc_id,
                                    "Input.dispatchMouseEvent",
                                    json!({
                                        "type": "mouseWheel",
                                        "x": x,
                                        "y": y,
                                        "deltaX": dx,
                                        "deltaY": dy,
                                    }),
                                )
                                .await;
                            }
                            "key" => {
                                let key = cmd.get("key").and_then(|v| v.as_str()).unwrap_or("");
                                let code = cmd.get("code").and_then(|v| v.as_str()).unwrap_or(key);
                                let act = cmd.get("action").and_then(|v| v.as_str()).unwrap_or("down");
                                let ev_type = if act == "up" { "keyUp" } else { "rawKeyDown" };
                                let vkey = windows_vk_for_key(key);
                                let mut params = json!({
                                    "type": ev_type,
                                    "key": key,
                                    "code": code,
                                });
                                if let Some(vk) = vkey {
                                    params["windowsVirtualKeyCode"] = json!(vk);
                                }
                                let _ = send_cdp(&mut cdp_tx, &mut rpc_id, "Input.dispatchKeyEvent", params).await;
                            }
                            "text" => {
                                if let Some(t) = cmd.get("text").and_then(|v| v.as_str()) {
                                    if !t.is_empty() {
                                        let _ = send_cdp(
                                            &mut cdp_tx,
                                            &mut rpc_id,
                                            "Input.insertText",
                                            json!({ "text": t }),
                                        )
                                        .await;
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    // Idle shutdown timer (120s): keeps tab state across quick refreshes, prevents orphan browsers.
    let cdp_state = state.cdp_browsers.clone();
    let tid = tab_id.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(120)).await;
        let mut tabs = cdp_state.tabs.lock().await;
        if let Some(proc) = tabs.get(&tid) {
            if proc.epoch == my_epoch {
                if let Some(mut removed) = tabs.remove(&tid) {
                    let _ = removed.child.kill().await;
                }
            }
        }
    });
}

fn windows_vk_for_key(key: &str) -> Option<u32> {
    match key {
        "Backspace" => Some(8),
        "Tab" => Some(9),
        "Enter" => Some(13),
        "Escape" => Some(27),
        " " | "Space" => Some(32),
        "PageUp" => Some(33),
        "PageDown" => Some(34),
        "End" => Some(35),
        "Home" => Some(36),
        "ArrowLeft" => Some(37),
        "ArrowUp" => Some(38),
        "ArrowRight" => Some(39),
        "ArrowDown" => Some(40),
        "Delete" => Some(46),
        _ => None,
    }
}
