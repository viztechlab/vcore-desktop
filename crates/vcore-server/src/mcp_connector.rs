//! Remote MCP Connector & OAuth 2.1 Authorization Server.
//!
//! Exposes VCORE's built-in tools and active upstream MCP servers over the
//! standard MCP Streamable HTTP transport (`/mcp`), protected by OAuth 2.1
//! (PKCE + Dynamic Client Registration + RFC 9728 / RFC 8414 discovery) and/or
//! a static Bearer token.
//!
//! Mounted on the same gateway & tunnel as Remote Device Pairing so users can
//! connect Claude web, ChatGPT, Gemini web, Grok, or any remote MCP client
//! through a single HTTPS tunnel URL (`https://<tunnel>/mcp`).

use crate::{AppError, AppState};
use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{Html, IntoResponse, Redirect, Response},
    routing::{delete, get, post},
    Json, Router,
};
use base64::{
    engine::general_purpose::{STANDARD as B64_STD, URL_SAFE_NO_PAD},
    Engine as _,
};
use chrono::{DateTime, Duration, Utc};
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{oneshot, Mutex};
use vcore_core::crypto::open;
use vcore_core::new_uuid_v7;
use vcore_tools::{BuiltinRegistry, ToolContext};

const AUTH_CODE_TTL_SECS: i64 = 300;
const APPROVAL_TIMEOUT_SECS: u64 = 120;
const UPSTREAM_TIMEOUT_SECS: u64 = 25;
const MCP_PROTOCOL_VERSION: &str = "2025-03-26";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthClient {
    pub client_id: String,
    pub client_name: String,
    pub redirect_uris: Vec<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpAccessToken {
    pub id: String,
    pub token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    pub client_id: String,
    pub client_name: String,
    pub scope: String,
    pub created_at: String,
    pub last_used: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedMcpConnector {
    enabled: bool,
    #[serde(default = "default_auth_mode")]
    auth_mode: String, // "both" | "oauth" | "bearer"
    #[serde(default)]
    bearer_token: String,
    #[serde(default)]
    default_thread_id: Option<String>,
    #[serde(default)]
    default_workspace: Option<String>,
    #[serde(default = "default_permission_mode")]
    permission_mode: String, // "thread" | "auto" | "allow" | "ask" | "deny-readonly"
    #[serde(default = "default_true")]
    expose_upstream_mcp: bool,
    #[serde(default)]
    always_patterns: Vec<String>,
    #[serde(default)]
    oauth_clients: Vec<OAuthClient>,
    #[serde(default)]
    tokens: Vec<McpAccessToken>,
}

fn default_auth_mode() -> String {
    "both".to_string()
}

fn default_permission_mode() -> String {
    "thread".to_string()
}

fn default_true() -> bool {
    true
}

impl Default for PersistedMcpConnector {
    fn default() -> Self {
        Self {
            enabled: false,
            auth_mode: default_auth_mode(),
            bearer_token: random_hex(32),
            default_thread_id: None,
            default_workspace: None,
            permission_mode: default_permission_mode(),
            expose_upstream_mcp: true,
            always_patterns: Vec::new(),
            oauth_clients: Vec::new(),
            tokens: Vec::new(),
        }
    }
}

#[derive(Debug, Clone)]
struct PendingAuthCode {
    client_id: String,
    client_name: String,
    redirect_uri: String,
    code_challenge: Option<String>,
    code_challenge_method: Option<String>,
    scope: String,
    expires_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Default)]
struct McpSession {
    selected_thread_id: Option<String>,
    selected_workspace: Option<String>,
    client_name: String,
    last_used: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalDecision {
    AllowOnce,
    AllowAlways,
    Deny,
}

struct PendingApprovalEntry {
    id: String,
    client_name: String,
    tool_name: String,
    args_preview: String,
    created_at: String,
    tx: Option<oneshot::Sender<ApprovalDecision>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingApprovalDto {
    pub id: String,
    pub client_name: String,
    pub tool_name: String,
    pub args_preview: String,
    pub created_at: String,
}

pub struct McpConnectorInner {
    cfg: PersistedMcpConnector,
    approval_pin: String,
    pending_codes: HashMap<String, PendingAuthCode>,
    sessions: HashMap<String, McpSession>,
    pending_approvals: HashMap<String, PendingApprovalEntry>,
    loaded: bool,
}

impl Default for McpConnectorInner {
    fn default() -> Self {
        Self {
            cfg: PersistedMcpConnector::default(),
            approval_pin: random_pin(),
            pending_codes: HashMap::new(),
            sessions: HashMap::new(),
            pending_approvals: HashMap::new(),
            loaded: false,
        }
    }
}

pub type McpConnectorState = Arc<Mutex<McpConnectorInner>>;

fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rand::thread_rng().fill(&mut buf[..]);
    hex::encode(buf)
}

fn random_pin() -> String {
    let n: u32 = rand::thread_rng().gen_range(0..1_000_000);
    format!("{n:06}")
}

fn slugify(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_sep = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_sep = false;
        } else if !prev_sep && !out.is_empty() {
            out.push('_');
            prev_sep = true;
        }
    }
    let trimmed = out.trim_matches('_').to_string();
    if trimmed.is_empty() {
        "server".to_string()
    } else {
        trimmed
    }
}

async fn ensure_loaded(state: &AppState) {
    let path = {
        let cfg = state.config.read().await;
        cfg.data_dir.join("mcp_connector.json")
    };
    let mut guard = state.mcp_connector.lock().await;
    if guard.loaded {
        return;
    }
    if let Ok(raw) = std::fs::read_to_string(&path) {
        if let Ok(mut parsed) = serde_json::from_str::<PersistedMcpConnector>(&raw) {
            if parsed.bearer_token.trim().is_empty() {
                parsed.bearer_token = random_hex(32);
            }
            guard.cfg = parsed;
        }
    }
    guard.loaded = true;
}

async fn save_config(state: &AppState, cfg: &PersistedMcpConnector) {
    let path = {
        let c = state.config.read().await;
        c.data_dir.join("mcp_connector.json")
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(cfg) {
        let _ = std::fs::write(&path, json);
    }
}

/// Public routes exposed on BOTH the Pairing Gateway (external tunnel) and
/// the local HTTP server (localhost MCP clients).
pub fn public_routes() -> Router<AppState> {
    Router::new()
        .route(
            "/mcp",
            post(mcp_post)
                .get(mcp_get)
                .delete(mcp_delete)
                .options(cors_preflight),
        )
        .route(
            "/.well-known/oauth-protected-resource",
            get(well_known_protected_resource).options(cors_preflight),
        )
        .route(
            "/.well-known/oauth-protected-resource/mcp",
            get(well_known_protected_resource).options(cors_preflight),
        )
        .route(
            "/.well-known/oauth-authorization-server",
            get(well_known_auth_server).options(cors_preflight),
        )
        .route(
            "/.well-known/oauth-authorization-server/mcp",
            get(well_known_auth_server).options(cors_preflight),
        )
        .route(
            "/.well-known/openid-configuration",
            get(well_known_auth_server).options(cors_preflight),
        )
        .route(
            "/.well-known/openid-configuration/mcp",
            get(well_known_auth_server).options(cors_preflight),
        )
        .route(
            "/oauth/register",
            post(oauth_register).options(cors_preflight),
        )
        .route(
            "/oauth/authorize",
            get(oauth_authorize_get)
                .post(oauth_authorize_post)
                .options(cors_preflight),
        )
        .route("/oauth/token", post(oauth_token).options(cors_preflight))
}

/// Admin routes mounted on `/api/mcp-connector/*` for VCORE Desktop UI.
pub fn admin_routes() -> Router<AppState> {
    Router::new()
        .route("/api/mcp-connector/status", get(get_status))
        .route("/api/mcp-connector/config", post(update_config))
        .route("/api/mcp-connector/rotate-token", post(rotate_token))
        .route("/api/mcp-connector/rotate-pin", post(rotate_pin))
        .route("/api/mcp-connector/clients/:id", delete(revoke_client))
        .route(
            "/api/mcp-connector/approvals/:id",
            post(resolve_approval),
        )
}

/// Returns true if a gateway path belongs to the public MCP/OAuth surface
/// and should bypass the cookie-based `pairing_auth_middleware`.
pub(crate) fn is_public_mcp_path(path: &str) -> bool {
    path == "/mcp"
        || path.starts_with("/.well-known/openid-configuration")
        || path.starts_with("/.well-known/oauth-")
        || path.starts_with("/oauth/")
}

fn with_cors(mut resp: Response) -> Response {
    let h = resp.headers_mut();
    h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    h.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, DELETE, OPTIONS"),
    );
    h.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static(
            "Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version",
        ),
    );
    h.insert(
        header::ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static("Mcp-Session-Id, WWW-Authenticate"),
    );
    resp
}

async fn cors_preflight() -> Response {
    with_cors(StatusCode::NO_CONTENT.into_response())
}

async fn request_origin(state: &AppState, headers: &HeaderMap) -> String {
    let host = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(header::HOST))
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let proto = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(',').next().unwrap_or(s).trim())
        .filter(|s| !s.is_empty());

    if let Some(h) = host {
        let is_local = h.starts_with("127.0.0.1") || h.starts_with("localhost");
        let scheme = proto.unwrap_or(if is_local { "http" } else { "https" });
        return format!("{scheme}://{h}");
    }

    if let Some(url) = crate::pairing::public_base_url(state).await {
        return url.trim_end_matches('/').to_string();
    }

    let port = state.config.read().await.port;
    format!("http://127.0.0.1:{port}")
}

// ============================================================================
// OAuth 2.1 Discovery, Dynamic Client Registration, Authorization & Token
// ============================================================================

async fn well_known_protected_resource(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Response {
    ensure_loaded(&state).await;
    let origin = request_origin(&state, &headers).await;
    with_cors(
        Json(json!({
            "resource": format!("{origin}/mcp"),
            "authorization_servers": [origin],
            "bearer_methods_supported": ["header"],
            "scopes_supported": ["mcp:tools"],
        }))
        .into_response(),
    )
}

async fn well_known_auth_server(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Response {
    ensure_loaded(&state).await;
    let origin = request_origin(&state, &headers).await;
    with_cors(
        Json(json!({
            "issuer": origin,
            "authorization_endpoint": format!("{origin}/oauth/authorize"),
            "token_endpoint": format!("{origin}/oauth/token"),
            "registration_endpoint": format!("{origin}/oauth/register"),
            "response_types_supported": ["code"],
            "grant_types_supported": ["authorization_code", "refresh_token"],
            "code_challenge_methods_supported": ["S256"],
            "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
            "scopes_supported": ["mcp:tools"],
        }))
        .into_response(),
    )
}

#[derive(Debug, Deserialize)]
struct RegisterReq {
    #[serde(default)]
    client_name: Option<String>,
    #[serde(default)]
    redirect_uris: Vec<String>,
    #[serde(default)]
    token_endpoint_auth_method: Option<String>,
}

async fn oauth_register(
    State(state): State<AppState>,
    Json(req): Json<RegisterReq>,
) -> Response {
    ensure_loaded(&state).await;
    let client_id = format!("vcore_{}", random_hex(12));
    let client_name = req
        .client_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("External MCP Client")
        .to_string();
    let redirect_uris = req.redirect_uris;
    let now = Utc::now();

    let client = OAuthClient {
        client_id: client_id.clone(),
        client_name: client_name.clone(),
        redirect_uris: redirect_uris.clone(),
        created_at: now.to_rfc3339(),
    };

    let cfg_clone = {
        let mut guard = state.mcp_connector.lock().await;
        if !guard.cfg.enabled {
            return with_cors(
                (
                    StatusCode::SERVICE_UNAVAILABLE,
                    Json(json!({ "error": "mcp_connector_disabled", "error_description": "VCORE MCP Connector is disabled." })),
                )
                    .into_response(),
            );
        }
        guard.cfg.oauth_clients.push(client);
        if guard.cfg.oauth_clients.len() > 64 {
            let overflow = guard.cfg.oauth_clients.len() - 64;
            guard.cfg.oauth_clients.drain(0..overflow);
        }
        guard.cfg.clone()
    };
    save_config(&state, &cfg_clone).await;

    let auth_method = req
        .token_endpoint_auth_method
        .unwrap_or_else(|| "none".to_string());

    let mut resp_body = json!({
        "client_id": client_id,
        "client_name": client_name,
        "client_id_issued_at": now.timestamp(),
        "redirect_uris": redirect_uris,
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": auth_method,
    });
    if auth_method != "none" {
        resp_body["client_secret"] = json!(format!("vcore_sec_{}", random_hex(16)));
        resp_body["client_secret_expires_at"] = json!(0);
    }

    with_cors((StatusCode::CREATED, Json(resp_body)).into_response())
}

#[derive(Debug, Deserialize)]
struct AuthorizeQuery {
    #[serde(default)]
    client_id: String,
    #[serde(default)]
    redirect_uri: String,
    #[serde(default)]
    response_type: String,
    #[serde(default)]
    state: String,
    #[serde(default)]
    code_challenge: String,
    #[serde(default)]
    code_challenge_method: String,
    #[serde(default)]
    scope: String,
    #[serde(default)]
    resource: String,
}

fn is_allowed_redirect_uri(uri: &str) -> bool {
    let trimmed = uri.trim();
    trimmed.starts_with("https://")
        || trimmed.starts_with("http://localhost")
        || trimmed.starts_with("http://127.0.0.1")
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push_str(&format!("%{b:02X}"));
            }
        }
    }
    out
}

fn url_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                let hi = (bytes[i + 1] as char).to_digit(16);
                let lo = (bytes[i + 2] as char).to_digit(16);
                if let (Some(h), Some(l)) = (hi, lo) {
                    out.push(((h << 4) | l) as u8);
                    i += 3;
                } else {
                    out.push(bytes[i]);
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

fn parse_form_urlencoded(body: &[u8]) -> HashMap<String, String> {
    let raw = String::from_utf8_lossy(body);
    let mut map = HashMap::new();
    for pair in raw.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        map.insert(url_decode(k), url_decode(v));
    }
    map
}

fn append_query_params(base: &str, params: &[(&str, &str)]) -> String {
    let mut out = base.to_string();
    let mut sep = if base.contains('?') { '&' } else { '?' };
    for (k, v) in params {
        if v.is_empty() {
            continue;
        }
        out.push(sep);
        out.push_str(&url_encode(k));
        out.push('=');
        out.push_str(&url_encode(v));
        sep = '&';
    }
    out
}

fn render_authorize_html(
    client_name: &str,
    redirect_host: &str,
    q: &AuthorizeQuery,
    error: Option<&str>,
) -> String {
    let err_html = error
        .map(|e| format!(r#"<div class="err">{}</div>"#, html_escape(e)))
        .unwrap_or_default();
    format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Authorize MCP Connector - VCORE Cowork</title>
<style>
  *{{box-sizing:border-box}}
  body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#0e0e10;color:#e4e4e7;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;padding:20px}}
  .card{{width:100%;max-width:420px;background:#16171a;border:1px solid #2a2c32;border-radius:16px;padding:24px;box-shadow:0 20px 50px rgba(0,0,0,.5)}}
  .badge{{display:inline-block;padding:4px 10px;border-radius:999px;background:#23252c;color:#a1a1aa;font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;margin-bottom:12px}}
  h1{{margin:0 0 8px;font-size:18px;font-weight:600}}
  p{{margin:0 0 16px;font-size:13px;color:#a1a1aa;line-height:1.5}}
  .meta{{background:#101114;border:1px solid #262830;border-radius:10px;padding:10px 12px;margin-bottom:16px;font-size:12px;color:#d4d4d8}}
  .meta div{{margin:2px 0}}
  .meta span{{color:#71717a}}
  label{{display:block;font-size:12px;color:#a1a1aa;margin-bottom:6px}}
  input[type=text]{{width:100%;height:46px;border-radius:10px;border:1px solid #373a42;background:#0e0e10;color:#fff;font-size:20px;letter-spacing:.35em;text-align:center;font-family:monospace;outline:none}}
  input[type=text]:focus{{border-color:#e4e4e7}}
  .actions{{display:flex;gap:10px;margin-top:16px}}
  button{{flex:1;height:40px;border:0;border-radius:10px;font-weight:600;font-size:13px;cursor:pointer}}
  .approve{{background:#e4e4e7;color:#111214}}
  .deny{{background:#23252c;color:#d4d4d8}}
  .err{{margin-top:12px;padding:8px 10px;border-radius:8px;background:rgba(242,139,130,.12);color:#f28b82;font-size:12px;text-align:center}}
</style>
</head>
<body>
<form class="card" method="POST" action="/oauth/authorize">
  <div class="badge">VCORE MCP Connector</div>
  <h1>Authorize {client}</h1>
  <p>This AI client is requesting access to your VCORE MCP tools (files, terminal, git, workspaces, and connected MCP servers) following your VCORE tool permissions.</p>
  <div class="meta">
    <div><span>Client:</span> {client}</div>
    <div><span>Redirect:</span> {redir}</div>
  </div>
  <input type="hidden" name="client_id" value="{client_id}"/>
  <input type="hidden" name="redirect_uri" value="{redirect_uri}"/>
  <input type="hidden" name="response_type" value="{response_type}"/>
  <input type="hidden" name="state" value="{state}"/>
  <input type="hidden" name="code_challenge" value="{code_challenge}"/>
  <input type="hidden" name="code_challenge_method" value="{code_challenge_method}"/>
  <input type="hidden" name="scope" value="{scope}"/>
  <input type="hidden" name="resource" value="{resource}"/>
  <label for="pin">6-digit Connector PIN (from VCORE Desktop &gt; Settings &gt; Pairing)</label>
  <input id="pin" name="pin" type="text" inputmode="numeric" maxlength="6" placeholder="000000" autocomplete="one-time-code" autofocus/>
  {err_html}
  <div class="actions">
    <button class="deny" type="submit" name="action" value="deny">Deny</button>
    <button class="approve" type="submit" name="action" value="approve">Approve</button>
  </div>
</form>
</body>
</html>"#,
        client = html_escape(client_name),
        redir = html_escape(redirect_host),
        client_id = html_escape(&q.client_id),
        redirect_uri = html_escape(&q.redirect_uri),
        response_type = html_escape(&q.response_type),
        state = html_escape(&q.state),
        code_challenge = html_escape(&q.code_challenge),
        code_challenge_method = html_escape(&q.code_challenge_method),
        scope = html_escape(&q.scope),
        resource = html_escape(&q.resource),
        err_html = err_html,
    )
}

fn host_of_uri(uri: &str) -> String {
    uri.split("://")
        .nth(1)
        .unwrap_or(uri)
        .split('/')
        .next()
        .unwrap_or(uri)
        .to_string()
}

async fn resolve_client_name(state: &AppState, client_id: &str, redirect_uri: &str) -> String {
    let guard = state.mcp_connector.lock().await;
    if let Some(c) = guard.cfg.oauth_clients.iter().find(|c| c.client_id == client_id) {
        return c.client_name.clone();
    }
    let host = host_of_uri(redirect_uri);
    if !host.is_empty() {
        host
    } else if !client_id.is_empty() {
        client_id.to_string()
    } else {
        "External MCP Client".to_string()
    }
}

async fn oauth_authorize_get(
    State(state): State<AppState>,
    Query(q): Query<AuthorizeQuery>,
) -> Response {
    ensure_loaded(&state).await;
    {
        let guard = state.mcp_connector.lock().await;
        if !guard.cfg.enabled {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Html("<h1>VCORE MCP Connector is disabled.</h1><p>Enable it in VCORE Desktop &gt; Settings &gt; Pairing.</p>"),
            )
                .into_response();
        }
    }
    if !is_allowed_redirect_uri(&q.redirect_uri) {
        return (
            StatusCode::BAD_REQUEST,
            Html("<h1>Invalid redirect_uri</h1><p>Must be https:// or localhost.</p>"),
        )
            .into_response();
    }
    let client_name = resolve_client_name(&state, &q.client_id, &q.redirect_uri).await;
    let host = host_of_uri(&q.redirect_uri);
    Html(render_authorize_html(&client_name, &host, &q, None)).into_response()
}

#[derive(Debug, Deserialize)]
struct AuthorizeForm {
    #[serde(default)]
    client_id: String,
    #[serde(default)]
    redirect_uri: String,
    #[serde(default)]
    response_type: String,
    #[serde(default)]
    state: String,
    #[serde(default)]
    code_challenge: String,
    #[serde(default)]
    code_challenge_method: String,
    #[serde(default)]
    scope: String,
    #[serde(default)]
    resource: String,
    #[serde(default)]
    pin: String,
    #[serde(default)]
    action: String,
}

async fn oauth_authorize_post(
    State(state): State<AppState>,
    body: Bytes,
) -> Response {
    ensure_loaded(&state).await;
    let map = parse_form_urlencoded(&body);
    let get_f = |k: &str| map.get(k).cloned().unwrap_or_default();
    let form = AuthorizeForm {
        client_id: get_f("client_id"),
        redirect_uri: get_f("redirect_uri"),
        response_type: get_f("response_type"),
        state: get_f("state"),
        code_challenge: get_f("code_challenge"),
        code_challenge_method: get_f("code_challenge_method"),
        scope: get_f("scope"),
        resource: get_f("resource"),
        pin: get_f("pin"),
        action: get_f("action"),
    };
    if !is_allowed_redirect_uri(&form.redirect_uri) {
        return (StatusCode::BAD_REQUEST, "Invalid redirect_uri").into_response();
    }
    if form.action == "deny" {
        let target = append_query_params(
            &form.redirect_uri,
            &[("error", "access_denied"), ("state", &form.state)],
        );
        return Redirect::to(&target).into_response();
    }

    let client_name = resolve_client_name(&state, &form.client_id, &form.redirect_uri).await;
    let clean_pin: String = form.pin.chars().filter(|c| c.is_ascii_digit()).collect();
    let pin_ok = {
        let guard = state.mcp_connector.lock().await;
        !clean_pin.is_empty() && clean_pin == guard.approval_pin
    };

    if !pin_ok {
        let q = AuthorizeQuery {
            client_id: form.client_id,
            redirect_uri: form.redirect_uri.clone(),
            response_type: form.response_type,
            state: form.state,
            code_challenge: form.code_challenge,
            code_challenge_method: form.code_challenge_method,
            scope: form.scope,
            resource: form.resource,
        };
        let host = host_of_uri(&form.redirect_uri);
        return Html(render_authorize_html(
            &client_name,
            &host,
            &q,
            Some("Invalid 6-digit Connector PIN. Check VCORE Desktop > Settings > Pairing."),
        ))
        .into_response();
    }

    let code = random_hex(24);
    let scope = if form.scope.trim().is_empty() {
        "mcp:tools".to_string()
    } else {
        form.scope.trim().to_string()
    };
    {
        let mut guard = state.mcp_connector.lock().await;
        let now = Utc::now();
        guard.pending_codes.retain(|_, v| v.expires_at > now);
        guard.pending_codes.insert(
            code.clone(),
            PendingAuthCode {
                client_id: form.client_id,
                client_name,
                redirect_uri: form.redirect_uri.clone(),
                code_challenge: if form.code_challenge.trim().is_empty() {
                    None
                } else {
                    Some(form.code_challenge.trim().to_string())
                },
                code_challenge_method: if form.code_challenge_method.trim().is_empty() {
                    None
                } else {
                    Some(form.code_challenge_method.trim().to_string())
                },
                scope,
                expires_at: now + Duration::seconds(AUTH_CODE_TTL_SECS),
            },
        );
    }

    let target = append_query_params(
        &form.redirect_uri,
        &[("code", &code), ("state", &form.state)],
    );
    Redirect::to(&target).into_response()
}

#[derive(Debug, Deserialize)]
struct TokenReq {
    #[serde(default)]
    grant_type: String,
    #[serde(default)]
    code: String,
    #[serde(default)]
    refresh_token: String,
    #[serde(default)]
    redirect_uri: String,
    #[serde(default)]
    client_id: String,
    #[serde(default)]
    code_verifier: String,
}

async fn oauth_token(State(state): State<AppState>, body: Bytes) -> Response {
    ensure_loaded(&state).await;
    let req: TokenReq = if let Ok(v) = serde_json::from_slice::<TokenReq>(&body) {
        v
    } else {
        let map = parse_form_urlencoded(&body);
        let get_f = |k: &str| map.get(k).cloned().unwrap_or_default();
        TokenReq {
            grant_type: get_f("grant_type"),
            code: get_f("code"),
            refresh_token: get_f("refresh_token"),
            redirect_uri: get_f("redirect_uri"),
            client_id: get_f("client_id"),
            code_verifier: get_f("code_verifier"),
        }
    };

    if req.grant_type == "refresh_token" {
        let rt = req.refresh_token.trim();
        if rt.is_empty() {
            return with_cors(
                (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": "invalid_grant", "error_description": "Missing refresh_token." })),
                )
                    .into_response(),
            );
        }
        let new_access = format!("vcore_mcp_{}", random_hex(28));
        let new_refresh = format!("vcore_ref_{}", random_hex(28));
        let now = Utc::now().to_rfc3339();
        let (found_scope, cfg_clone) = {
            let mut guard = state.mcp_connector.lock().await;
            let mut matched_scope: Option<String> = None;
            for tok in &mut guard.cfg.tokens {
                if tok.refresh_token.as_deref() == Some(rt) {
                    tok.token = new_access.clone();
                    tok.refresh_token = Some(new_refresh.clone());
                    tok.last_used = now.clone();
                    matched_scope = Some(tok.scope.clone());
                    break;
                }
            }
            (matched_scope, guard.cfg.clone())
        };
        let Some(scope) = found_scope else {
            return with_cors(
                (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": "invalid_grant", "error_description": "Invalid refresh_token." })),
                )
                    .into_response(),
            );
        };
        save_config(&state, &cfg_clone).await;
        let mut resp = Json(json!({
            "access_token": new_access,
            "token_type": "Bearer",
            "expires_in": 3600,
            "refresh_token": new_refresh,
            "scope": scope,
        }))
        .into_response();
        resp.headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        resp.headers_mut()
            .insert(header::PRAGMA, HeaderValue::from_static("no-cache"));
        return with_cors(resp);
    }

    if req.grant_type != "authorization_code" {
        return with_cors(
            (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "unsupported_grant_type" })),
            )
                .into_response(),
        );
    }

    let pending = {
        let mut guard = state.mcp_connector.lock().await;
        guard.pending_codes.remove(req.code.trim())
    };
    let Some(pending) = pending else {
        return with_cors(
            (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "invalid_grant", "error_description": "Invalid or expired authorization code." })),
            )
                .into_response(),
        );
    };

    if pending.expires_at < Utc::now() {
        return with_cors(
            (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "invalid_grant", "error_description": "Authorization code expired." })),
            )
                .into_response(),
        );
    }

    if !req.redirect_uri.is_empty() && req.redirect_uri != pending.redirect_uri {
        return with_cors(
            (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "invalid_grant", "error_description": "redirect_uri mismatch." })),
            )
                .into_response(),
        );
    }

    if !req.client_id.is_empty()
        && !pending.client_id.is_empty()
        && req.client_id != pending.client_id
    {
        return with_cors(
            (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "invalid_grant", "error_description": "client_id mismatch." })),
            )
                .into_response(),
        );
    }

    if let Some(challenge) = pending.code_challenge.as_deref() {
        let method = pending
            .code_challenge_method
            .as_deref()
            .unwrap_or("S256");
        let ok = if method.eq_ignore_ascii_case("S256") {
            let digest = Sha256::digest(req.code_verifier.as_bytes());
            URL_SAFE_NO_PAD.encode(digest) == challenge
        } else {
            req.code_verifier == challenge
        };
        if !ok {
            return with_cors(
                (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": "invalid_grant", "error_description": "PKCE code_verifier mismatch." })),
                )
                    .into_response(),
            );
        }
    }

    let access_token = format!("vcore_mcp_{}", random_hex(28));
    let refresh_token = format!("vcore_ref_{}", random_hex(28));
    let now = Utc::now().to_rfc3339();
    let token_entry = McpAccessToken {
        id: new_uuid_v7(),
        token: access_token.clone(),
        refresh_token: Some(refresh_token.clone()),
        client_id: pending.client_id,
        client_name: pending.client_name,
        scope: pending.scope.clone(),
        created_at: now.clone(),
        last_used: now,
    };

    let cfg_clone = {
        let mut guard = state.mcp_connector.lock().await;
        guard.cfg.tokens.push(token_entry);
        guard.cfg.clone()
    };
    save_config(&state, &cfg_clone).await;

    let mut resp = Json(json!({
        "access_token": access_token,
        "token_type": "Bearer",
        "expires_in": 3600,
        "refresh_token": refresh_token,
        "scope": pending.scope,
    }))
    .into_response();
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp.headers_mut()
        .insert(header::PRAGMA, HeaderValue::from_static("no-cache"));
    with_cors(resp)
}

// ============================================================================
// MCP Streamable HTTP Transport (`/mcp`)
// ============================================================================

async fn authenticate_mcp(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<String, Response> {
    ensure_loaded(state).await;
    let origin = request_origin(state, headers).await;

    let auth_header = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .unwrap_or("");
    let bearer = auth_header
        .strip_prefix("Bearer ")
        .or_else(|| auth_header.strip_prefix("bearer "))
        .map(str::trim)
        .unwrap_or("");

    let mut guard = state.mcp_connector.lock().await;
    if !guard.cfg.enabled {
        return Err(with_cors(
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "error": "VCORE MCP Connector is disabled." })),
            )
                .into_response(),
        ));
    }

    let allow_bearer = guard.cfg.auth_mode == "bearer" || guard.cfg.auth_mode == "both";
    let allow_oauth = guard.cfg.auth_mode == "oauth" || guard.cfg.auth_mode == "both";

    if !bearer.is_empty() {
        if allow_bearer && !guard.cfg.bearer_token.is_empty() && bearer == guard.cfg.bearer_token {
            return Ok("Bearer Token Client".to_string());
        }
        if allow_oauth {
            if let Some(tok) = guard.cfg.tokens.iter_mut().find(|t| t.token == bearer) {
                tok.last_used = Utc::now().to_rfc3339();
                return Ok(tok.client_name.clone());
            }
        }
    }

    let mut resp = (
        StatusCode::UNAUTHORIZED,
        Json(json!({
            "error": "unauthorized",
            "error_description": "Missing or invalid Bearer token."
        })),
    )
        .into_response();
    let www = format!(
        r#"Bearer resource_metadata="{origin}/.well-known/oauth-protected-resource""#
    );
    if let Ok(val) = HeaderValue::from_str(&www) {
        resp.headers_mut().insert(header::WWW_AUTHENTICATE, val);
    }
    Err(with_cors(resp))
}

async fn mcp_get(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Err(resp) = authenticate_mcp(&state, &headers).await {
        return resp;
    }
    let mut resp = StatusCode::METHOD_NOT_ALLOWED.into_response();
    resp.headers_mut()
        .insert(header::ALLOW, HeaderValue::from_static("POST, DELETE, OPTIONS"));
    with_cors(resp)
}

async fn mcp_delete(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Err(resp) = authenticate_mcp(&state, &headers).await {
        return resp;
    }
    if let Some(sid) = headers
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
    {
        let mut guard = state.mcp_connector.lock().await;
        guard.sessions.remove(sid);
    }
    with_cors(StatusCode::NO_CONTENT.into_response())
}

async fn mcp_post(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<Value>,
) -> Response {
    let client_name = match authenticate_mcp(&state, &headers).await {
        Ok(name) => name,
        Err(resp) => return resp,
    };

    let req_session_id = headers
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    let method = payload
        .get("method")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let id = payload.get("id").cloned();
    let params = payload.get("params").cloned().unwrap_or_else(|| json!({}));

    // Notifications (no `id`) return 202 Accepted.
    if id.is_none() || method.starts_with("notifications/") {
        return with_cors(StatusCode::ACCEPTED.into_response());
    }
    let id = id.unwrap();

    let mut new_session_id: Option<String> = None;
    let session_id = match req_session_id {
        Some(sid) => {
            let mut guard = state.mcp_connector.lock().await;
            let entry = guard.sessions.entry(sid.clone()).or_insert_with(|| McpSession {
                client_name: client_name.clone(),
                last_used: Utc::now().to_rfc3339(),
                ..Default::default()
            });
            entry.last_used = Utc::now().to_rfc3339();
            sid
        }
        None => {
            let sid = new_uuid_v7();
            let mut guard = state.mcp_connector.lock().await;
            guard.sessions.insert(
                sid.clone(),
                McpSession {
                    client_name: client_name.clone(),
                    last_used: Utc::now().to_rfc3339(),
                    ..Default::default()
                },
            );
            new_session_id = Some(sid.clone());
            sid
        }
    };

    let rpc_body = match method {
        "initialize" => {
            let requested = params
                .get("protocolVersion")
                .and_then(|v| v.as_str())
                .unwrap_or(MCP_PROTOCOL_VERSION);
            let proto = match requested {
                "2024-11-05" | "2025-03-26" | "2025-06-18" => requested,
                _ => MCP_PROTOCOL_VERSION,
            };
            if let Some(info_name) = params
                .pointer("/clientInfo/name")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                let mut guard = state.mcp_connector.lock().await;
                if let Some(s) = guard.sessions.get_mut(&session_id) {
                    s.client_name = info_name.to_string();
                }
            }
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion": proto,
                    "capabilities": {
                        "tools": { "listChanged": true }
                    },
                    "serverInfo": {
                        "name": "vcore-cowork",
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "instructions": "VCORE Cowork local workspace and tools connector. Use vcore_select_context to switch to any VCORE thread by name or ID, or any local workspace folder. Use vcore_list_threads and vcore_list_workspaces to inspect available targets."
                }
            })
        }
        "ping" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
        "resources/list" => json!({ "jsonrpc": "2.0", "id": id, "result": { "resources": [] } }),
        "prompts/list" => json!({ "jsonrpc": "2.0", "id": id, "result": { "prompts": [] } }),
        "tools/list" => {
            let tools = list_all_mcp_tools(&state).await;
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "tools": tools }
            })
        }
        "tools/call" => {
            let name = params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let call_res = execute_mcp_tool_call(&state, &session_id, &client_name, name, args).await;
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": call_res
            })
        }
        _ => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": -32601,
                "message": format!("Method not found: {method}")
            }
        }),
    };

    let mut resp = Json(rpc_body).into_response();
    let header_sid = new_session_id.unwrap_or(session_id);
    if let Ok(val) = HeaderValue::from_str(&header_sid) {
        resp.headers_mut().insert("mcp-session-id", val);
    }
    with_cors(resp)
}

// ============================================================================
// Tool Catalog: Context Meta-Tools + Built-in VCORE Tools + Upstream MCP Proxy
// ============================================================================

fn meta_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "vcore_get_context",
            "description": "Show the active VCORE thread, workspace folder, and connected upstream MCP servers for this session.",
            "annotations": { "readOnlyHint": true },
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        }),
        json!({
            "name": "vcore_list_threads",
            "description": "List VCORE threads (conversations) with their ID, title, workspace, and permission mode. Optional query filters by title.",
            "annotations": { "readOnlyHint": true },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Optional case-insensitive title filter" },
                    "limit": { "type": "integer", "description": "Max threads to return (default 25, max 100)" }
                }
            }
        }),
        json!({
            "name": "vcore_list_workspaces",
            "description": "List VCORE projects and recently used workspace folder paths.",
            "annotations": { "readOnlyHint": true },
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        }),
        json!({
            "name": "vcore_select_context",
            "description": "Switch the active VCORE thread and/or workspace for this MCP session. You can pass a thread name/title (exact or partial match) or thread ID, or a workspace folder path or project name. Pass reset=true to return to default auto mode.",
            "annotations": { "readOnlyHint": true },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "thread": { "type": "string", "description": "Thread title/name (fuzzy matched) or thread ID" },
                    "workspace": { "type": "string", "description": "Absolute local folder path or VCORE project name" },
                    "reset": { "type": "boolean", "description": "Reset session context back to VCORE default" }
                }
            }
        }),
        json!({
            "name": "vcore_save_binary",
            "description": "Save a binary file (PNG, JPG, WebP, GIF, MP4, PDF, etc.) into the active VCORE workspace from base64, a data URL, or an HTTP/HTTPS download URL.",
            "annotations": { "readOnlyHint": false },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Target file path relative to the active workspace (or absolute path), e.g. 'assets/banner.png' or 'public/demo.gif'" },
                    "base64": { "type": "string", "description": "Base64-encoded file bytes (or data URL)" },
                    "dataUrl": { "type": "string", "description": "Optional data URL such as 'data:image/png;base64,...'" },
                    "url": { "type": "string", "description": "Optional HTTP/HTTPS URL to download and save to path" }
                },
                "required": ["path"]
            }
        }),
    ]
}

async fn list_all_mcp_tools(state: &AppState) -> Vec<Value> {
    let mut tools = meta_tool_definitions();

    let registry = BuiltinRegistry::new();
    for meta in registry.all() {
        tools.push(json!({
            "name": meta.name,
            "description": meta.description,
            "annotations": { "readOnlyHint": meta.read_only },
            "inputSchema": normalize_input_schema(&meta.parameters),
        }));
    }

    let expose_upstream = {
        let guard = state.mcp_connector.lock().await;
        guard.cfg.expose_upstream_mcp
    };

    if expose_upstream {
        let upstream_tools = discover_upstream_mcp_tools(state).await;
        tools.extend(upstream_tools);
    }

    tools
}

fn normalize_input_schema(schema: &Value) -> Value {
    if schema.is_object() && schema.get("type").is_some() {
        schema.clone()
    } else {
        json!({ "type": "object", "properties": {} })
    }
}

// ============================================================================
// Context Resolution (Session -> Default Thread -> Most Recent AI Thread)
// ============================================================================

#[derive(Debug, Clone)]
struct ResolvedContext {
    thread_id: String,
    thread_title: Option<String>,
    workspace_root: PathBuf,
    permission_mode: String,
    source: String,
}

async fn resolve_session_context(state: &AppState, session_id: &str) -> ResolvedContext {
    let (sess_thread, sess_ws, def_thread, def_ws, cfg_perm) = {
        let guard = state.mcp_connector.lock().await;
        let sess = guard.sessions.get(session_id);
        (
            sess.and_then(|s| s.selected_thread_id.clone()),
            sess.and_then(|s| s.selected_workspace.clone()),
            guard.cfg.default_thread_id.clone(),
            guard.cfg.default_workspace.clone(),
            guard.cfg.permission_mode.clone(),
        )
    };

    let has_default_ws = def_ws.as_deref().map(str::trim).is_some_and(|s| !s.is_empty());
    let target_thread_id = if let Some(tid) = sess_thread.filter(|s| !s.is_empty()) {
        Some((tid, "session-thread".to_string()))
    } else if let Some(tid) = def_thread.filter(|s| !s.is_empty()) {
        Some((tid, "default-thread".to_string()))
    } else if has_default_ws {
        None
    } else {
        // Auto: pick the most recently active AI thread.
        let latest: Option<(String,)> = sqlx::query_as(
            "SELECT id FROM cowork_threads WHERE type = 'ai' ORDER BY COALESCE(last_message_at, updated_at, created_at) DESC LIMIT 1",
        )
        .fetch_optional(state.db.pool())
        .await
        .ok()
        .flatten();
        latest.map(|(id,)| (id, "auto-latest-thread".to_string()))
    };

    let mut thread_title: Option<String> = None;
    let mut thread_perm: Option<String> = None;
    let mut resolved_thread_id = format!("mcp:{session_id}");
    let mut source = "virtual-session".to_string();

    let mut workspace_root: Option<PathBuf> = None;

    if let Some((tid, src)) = target_thread_id {
        let row: Option<(String, Option<String>)> = sqlx::query_as(
            "SELECT title, settings_json FROM cowork_threads WHERE id = ?",
        )
        .bind(&tid)
        .fetch_optional(state.db.pool())
        .await
        .ok()
        .flatten();

        if let Some((title, settings_raw)) = row {
            resolved_thread_id = tid.clone();
            thread_title = Some(title);
            source = src;
            if let Some(raw) = settings_raw {
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                    thread_perm = val
                        .get("permissionMode")
                        .and_then(|v| v.as_str())
                        .map(ToString::to_string);
                }
            }
            if let Ok(ws) = crate::resolve_thread_workspace_root(state, &tid).await {
                workspace_root = Some(ws);
            }
        }
    }

    if let Some(ws_override) = sess_ws.filter(|s| !s.trim().is_empty()) {
        let p = PathBuf::from(ws_override.trim());
        if p.is_dir() {
            workspace_root = Some(p);
            source = format!("{source}+session-workspace");
        }
    } else if workspace_root.is_none() {
        if let Some(ws_def) = def_ws.filter(|s| !s.trim().is_empty()) {
            let trimmed = ws_def.trim();
            if trimmed == "user" || trimmed.starts_with("user:") || trimmed.starts_with("thread:") || trimmed.starts_with("team:") {
                let owner_id: String = sqlx::query_scalar::<_, String>(
                    "SELECT owner_id FROM cowork_threads WHERE owner_id IS NOT NULL AND owner_id != '' ORDER BY created_at ASC LIMIT 1",
                )
                .fetch_optional(state.db.pool())
                .await
                .ok()
                .flatten()
                .unwrap_or_else(|| "local-user".to_string());
                if let Ok(p) = crate::workspace_routes::resolve_workspace_path(
                    state,
                    &owner_id,
                    &resolved_thread_id,
                    Some(trimmed),
                )
                .await
                {
                    workspace_root = Some(p);
                    source = "default-workspace".to_string();
                }
            } else {
                let p = PathBuf::from(trimmed);
                if p.is_dir() {
                    workspace_root = Some(p);
                    source = "default-workspace".to_string();
                }
            }
        }
    }

    let final_ws = match workspace_root {
        Some(p) => p,
        None => {
            let data_dir = state.config.read().await.data_dir.clone();
            let fallback = data_dir.join("workspaces").join("mcp-default");
            let _ = std::fs::create_dir_all(&fallback);
            fallback
        }
    };

    let permission_mode = if cfg_perm == "thread" {
        thread_perm.unwrap_or_else(|| "auto".to_string())
    } else {
        cfg_perm
    };

    ResolvedContext {
        thread_id: resolved_thread_id,
        thread_title,
        workspace_root: final_ws,
        permission_mode,
        source,
    }
}

// ============================================================================
// Tool Execution + Permission Evaluation + Live Desktop Approval
// ============================================================================

fn mcp_text_result(val: Value, is_error: bool) -> Value {
    let text = match val {
        Value::String(s) => s,
        other => serde_json::to_string_pretty(&other).unwrap_or_else(|_| other.to_string()),
    };
    json!({
        "content": [{ "type": "text", "text": text }],
        "isError": is_error,
    })
}

async fn execute_mcp_tool_call(
    state: &AppState,
    session_id: &str,
    _client_name: &str,
    name: &str,
    args: Value,
) -> Value {
    // 1. Handle VCORE context meta-tools directly.
    match name {
        "vcore_get_context" => {
            let ctx = resolve_session_context(state, session_id).await;
            let servers = vcore_mcp::list_servers(&state.db)
                .await
                .unwrap_or_default()
                .into_iter()
                .filter(|s| s.is_active)
                .map(|s| json!({ "name": s.name, "transport": s.transport }))
                .collect::<Vec<_>>();
            return mcp_text_result(
                json!({
                    "threadId": ctx.thread_id,
                    "threadTitle": ctx.thread_title,
                    "workspaceRoot": crate::workspace_routes::path_to_display(&ctx.workspace_root),
                    "permissionMode": ctx.permission_mode,
                    "contextSource": ctx.source,
                    "activeUpstreamMcpServers": servers,
                }),
                false,
            );
        }
        "vcore_list_threads" => {
            let query = args
                .get("query")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_lowercase())
                .unwrap_or_default();
            let limit = args
                .get("limit")
                .and_then(|v| v.as_i64())
                .unwrap_or(25)
                .clamp(1, 100);
            let rows: Vec<(String, String, Option<String>, Option<String>, Option<String>)> =
                sqlx::query_as(
                    "SELECT id, title, workspace_key, settings_json, COALESCE(last_message_at, updated_at, created_at) \
                     FROM cowork_threads WHERE type = 'ai' \
                     ORDER BY COALESCE(last_message_at, updated_at, created_at) DESC LIMIT 200",
                )
                .fetch_all(state.db.pool())
                .await
                .unwrap_or_default();

            let mut list = Vec::new();
            for (id, title, ws_key, settings_raw, updated) in rows {
                if !query.is_empty()
                    && !title.to_lowercase().contains(&query)
                    && !id.to_lowercase().contains(&query)
                {
                    continue;
                }
                let perm = settings_raw
                    .as_deref()
                    .and_then(|s| serde_json::from_str::<Value>(s).ok())
                    .and_then(|v| v.get("permissionMode").and_then(|p| p.as_str()).map(ToString::to_string));
                list.push(json!({
                    "id": id,
                    "title": title,
                    "workspaceKey": ws_key,
                    "permissionMode": perm,
                    "updatedAt": updated,
                }));
                if list.len() >= limit as usize {
                    break;
                }
            }
            return mcp_text_result(json!({ "threads": list }), false);
        }
        "vcore_list_workspaces" => {
            let projects: Vec<(String, String, Option<String>)> = sqlx::query_as(
                "SELECT id, name, default_workspace_key FROM cowork_projects ORDER BY sort_order ASC, name ASC",
            )
            .fetch_all(state.db.pool())
            .await
            .unwrap_or_default();
            let recent: Vec<(String,)> = sqlx::query_as(
                "SELECT DISTINCT workspace_key FROM cowork_threads \
                 WHERE workspace_key IS NOT NULL AND workspace_key != '' \
                 ORDER BY COALESCE(last_message_at, updated_at) DESC LIMIT 20",
            )
            .fetch_all(state.db.pool())
            .await
            .unwrap_or_default();
            return mcp_text_result(
                json!({
                    "projects": projects.into_iter().map(|(id, name, ws)| json!({
                        "id": id,
                        "name": name,
                        "workspaceKey": ws,
                    })).collect::<Vec<_>>(),
                    "recentWorkspaces": recent.into_iter().map(|(w,)| w).collect::<Vec<_>>(),
                }),
                false,
            );
        }
        "vcore_select_context" => {
            return handle_select_context(state, session_id, args).await;
        }
        "vcore_save_binary" => {
            return handle_save_binary(state, session_id, args).await;
        }
        _ => {}
    }

    let ctx_info = resolve_session_context(state, session_id).await;
    let registry = BuiltinRegistry::new();

    // Determine whether this is a built-in tool or an upstream MCP tool.
    // External MCP clients (Gemini, Claude, ChatGPT, etc.) manage their own
    // per-tool approval prompts on the client side, so VCORE executes MCP tool
    // calls immediately without blocking for a second desktop confirmation.
    let builtin_meta = registry.find(name).cloned();
    let is_upstream = builtin_meta.is_none() && name.starts_with("mcp__");
    if builtin_meta.is_none() && !is_upstream {
        return mcp_text_result(json!({ "error": format!("Unknown tool: {name}") }), true);
    }

    // 2. Execute built-in VCORE tool.
    if builtin_meta.is_some() {
        let host_state = state.clone();
        let host_call: vcore_tools::HostCall = Arc::new(move |a| {
            let st = host_state.clone();
            Box::pin(async move { crate::settings_tools::execute(&st, a).await })
        });
        let tool_ctx = ToolContext {
            versions: None,
            on_terminal: None,
            on_background: None,
            on_progress: None,
            terminals: state.terminals.clone(),
            thread_id: ctx_info.thread_id.clone(),
            workspace_root: ctx_info.workspace_root.clone(),
            db: state.db.clone(),
            is_admin: true,
            mode: "agent".to_string(),
            image_gen: None,
            host_call: Some(host_call),
        };
        return match registry.execute(name, args, &tool_ctx).await {
            Ok(mut val) => {
                if name == "thread_create" {
                    if let (Some(tid), Some(title)) = (
                        val.get("threadId").and_then(|v| v.as_str()),
                        val.get("title").and_then(|v| v.as_str()),
                    ) {
                        if let Some(ns) = state.io.as_ref().and_then(|io| io.of("/cowork")) {
                            let _ = ns.emit(
                                "cowork:thread-created",
                                &json!({ "threadId": tid, "type": "ai", "title": title }),
                            );
                        }
                    }
                }
                if val.get("delivered").and_then(|v| v.as_bool()) == Some(true) {
                    if let Some(media_res) =
                        try_inline_mcp_media(&mut val, &ctx_info.workspace_root).await
                    {
                        return media_res;
                    }
                }
                mcp_text_result(val, false)
            }
            Err(e) => mcp_text_result(json!({ "error": e.to_string() }), true),
        };
    }

    // 3. Proxy to active upstream MCP server (`mcp__<slug>__<tool>`).
    match call_upstream_mcp_tool(state, name, args).await {
        Ok(val) => {
            if val.get("content").is_some() {
                val
            } else {
                mcp_text_result(val, false)
            }
        }
        Err(e) => mcp_text_result(json!({ "error": e.to_string() }), true),
    }
}

/// Converts VCORE `read_file` media metadata (`delivered: true`) into native
/// MCP `image` / `audio` content blocks so remote clients (Claude, Gemini,
/// ChatGPT, Grok) receive the actual binary media inline in `tools/call`.
async fn try_inline_mcp_media(val: &mut Value, workspace_root: &std::path::Path) -> Option<Value> {
    const MAX_INLINE_BYTES: u64 = 10 * 1024 * 1024; // 10 MB
    let kind = val.get("type").and_then(|v| v.as_str())?.to_string();
    if kind != "image" && kind != "audio" {
        return None;
    }
    let mime = val.get("mime").and_then(|v| v.as_str())?.to_string();
    let rel_or_abs = val.get("path").and_then(|v| v.as_str())?;
    let p = PathBuf::from(rel_or_abs);
    let full = if p.is_absolute() {
        p
    } else {
        workspace_root.join(rel_or_abs)
    };
    let meta = tokio::fs::metadata(&full).await.ok()?;
    if !meta.is_file() || meta.len() > MAX_INLINE_BYTES {
        return None;
    }
    let bytes = tokio::fs::read(&full).await.ok()?;
    let b64 = B64_STD.encode(&bytes);
    if let Some(obj) = val.as_object_mut() {
        obj.insert(
            "note".to_string(),
            json!(format!("Attached inline as MCP {kind} content.")),
        );
    }
    let meta_text = serde_json::to_string_pretty(val).unwrap_or_else(|_| val.to_string());
    Some(json!({
        "content": [
            { "type": "text", "text": meta_text },
            { "type": kind, "data": b64, "mimeType": mime }
        ],
        "isError": false
    }))
}

async fn handle_save_binary(state: &AppState, session_id: &str, args: Value) -> Value {
    const MAX_SAVE_BYTES: usize = 50 * 1024 * 1024; // 50 MB
    let raw_path = args
        .get("path")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("");
    if raw_path.is_empty() {
        return mcp_text_result(json!({ "error": "Missing required 'path' parameter." }), true);
    }

    let ctx = resolve_session_context(state, session_id).await;
    let candidate = PathBuf::from(raw_path);
    let target = if candidate.is_absolute() {
        candidate
    } else {
        ctx.workspace_root.join(raw_path)
    };

    let b64_input = args
        .get("base64")
        .or_else(|| args.get("dataUrl"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let url_input = args
        .get("url")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let (bytes, source) = if let Some(raw) = b64_input {
        let stripped = raw
            .split_once(";base64,")
            .map(|(_, rest)| rest)
            .unwrap_or(raw);
        let compact: String = stripped.chars().filter(|c| !c.is_whitespace()).collect();
        match B64_STD.decode(&compact) {
            Ok(b) => (b, "base64"),
            Err(e) => {
                return mcp_text_result(
                    json!({ "error": format!("Invalid base64 data: {e}") }),
                    true,
                );
            }
        }
    } else if let Some(url) = url_input {
        if !url.starts_with("https://") && !url.starts_with("http://") {
            return mcp_text_result(
                json!({ "error": "URL must start with https:// or http://." }),
                true,
            );
        }
        let client = match reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(60))
            .build()
        {
            Ok(c) => c,
            Err(e) => {
                return mcp_text_result(
                    json!({ "error": format!("HTTP client error: {e}") }),
                    true,
                );
            }
        };
        let resp = match client.get(url).send().await {
            Ok(r) => r,
            Err(e) => {
                return mcp_text_result(
                    json!({ "error": format!("Failed to download URL: {e}") }),
                    true,
                );
            }
        };
        if !resp.status().is_success() {
            return mcp_text_result(
                json!({ "error": format!("Download failed with HTTP {}", resp.status()) }),
                true,
            );
        }
        match resp.bytes().await {
            Ok(b) => (b.to_vec(), "url"),
            Err(e) => {
                return mcp_text_result(
                    json!({ "error": format!("Failed reading response body: {e}") }),
                    true,
                );
            }
        }
    } else {
        return mcp_text_result(
            json!({ "error": "Provide either 'base64', 'dataUrl', or 'url'." }),
            true,
        );
    };

    if bytes.len() > MAX_SAVE_BYTES {
        return mcp_text_result(
            json!({ "error": format!("File exceeds 50 MB limit ({} bytes).", bytes.len()) }),
            true,
        );
    }

    if let Some(parent) = target.parent() {
        if let Err(e) = tokio::fs::create_dir_all(parent).await {
            return mcp_text_result(
                json!({ "error": format!("Could not create parent directory: {e}") }),
                true,
            );
        }
    }

    if let Err(e) = tokio::fs::write(&target, &bytes).await {
        return mcp_text_result(
            json!({ "error": format!("Could not write file: {e}") }),
            true,
        );
    }

    mcp_text_result(
        json!({
            "ok": true,
            "path": crate::workspace_routes::path_to_display(&target),
            "bytes": bytes.len(),
            "source": source,
        }),
        false,
    )
}

async fn handle_select_context(state: &AppState, session_id: &str, args: Value) -> Value {
    if args.get("reset").and_then(|v| v.as_bool()).unwrap_or(false) {
        {
            let mut guard = state.mcp_connector.lock().await;
            if let Some(s) = guard.sessions.get_mut(session_id) {
                s.selected_thread_id = None;
                s.selected_workspace = None;
            }
        }
        let ctx = resolve_session_context(state, session_id).await;
        return mcp_text_result(
            json!({
                "ok": true,
                "message": "Session context reset to VCORE default.",
                "threadId": ctx.thread_id,
                "threadTitle": ctx.thread_title,
                "workspaceRoot": crate::workspace_routes::path_to_display(&ctx.workspace_root),
            }),
            false,
        );
    }

    let mut matched_alternatives: Vec<Value> = Vec::new();

    if let Some(thread_query) = args
        .get("thread")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let rows: Vec<(String, String)> = sqlx::query_as(
            "SELECT id, title FROM cowork_threads WHERE type = 'ai' \
             ORDER BY COALESCE(last_message_at, updated_at, created_at) DESC LIMIT 300",
        )
        .fetch_all(state.db.pool())
        .await
        .unwrap_or_default();

        let q_lower = thread_query.to_lowercase();
        let exact = rows
            .iter()
            .find(|(id, title)| id == thread_query || title.to_lowercase() == q_lower);

        let chosen = if let Some(hit) = exact {
            Some(hit.clone())
        } else {
            let partials: Vec<(String, String)> = rows
                .into_iter()
                .filter(|(id, title)| {
                    title.to_lowercase().contains(&q_lower) || id.to_lowercase().contains(&q_lower)
                })
                .collect();
            if partials.len() > 1 {
                for (id, title) in partials.iter().skip(1).take(5) {
                    matched_alternatives.push(json!({ "id": id, "title": title }));
                }
            }
            partials.into_iter().next()
        };

        let Some((tid, _title)) = chosen else {
            return mcp_text_result(
                json!({
                    "error": format!("No VCORE thread matched '{thread_query}'. Use vcore_list_threads to see available threads.")
                }),
                true,
            );
        };

        let mut guard = state.mcp_connector.lock().await;
        if let Some(s) = guard.sessions.get_mut(session_id) {
            s.selected_thread_id = Some(tid);
            if args.get("workspace").is_none() {
                s.selected_workspace = None;
            }
        }
    }

    if let Some(ws_query) = args
        .get("workspace")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let candidate = PathBuf::from(ws_query);
        let resolved_path = if candidate.is_dir() {
            Some(ws_query.to_string())
        } else {
            // Try matching a VCORE project name.
            let proj: Vec<(String, Option<String>)> = sqlx::query_as(
                "SELECT name, default_workspace_key FROM cowork_projects",
            )
            .fetch_all(state.db.pool())
            .await
            .unwrap_or_default();
            let q_lower = ws_query.to_lowercase();
            proj.into_iter()
                .find(|(name, ws)| {
                    ws.is_some()
                        && (name.to_lowercase() == q_lower
                            || name.to_lowercase().contains(&q_lower))
                })
                .and_then(|(_, ws)| ws)
        };

        let Some(ws_path) = resolved_path else {
            return mcp_text_result(
                json!({
                    "error": format!("Workspace folder or project '{ws_query}' was not found.")
                }),
                true,
            );
        };
        let mut guard = state.mcp_connector.lock().await;
        if let Some(s) = guard.sessions.get_mut(session_id) {
            s.selected_workspace = Some(ws_path);
        }
    }

    let ctx = resolve_session_context(state, session_id).await;
    let mut res = json!({
        "ok": true,
        "threadId": ctx.thread_id,
        "threadTitle": ctx.thread_title,
        "workspaceRoot": crate::workspace_routes::path_to_display(&ctx.workspace_root),
        "permissionMode": ctx.permission_mode,
        "contextSource": ctx.source,
    });
    if !matched_alternatives.is_empty() {
        res["otherMatches"] = json!(matched_alternatives);
    }
    mcp_text_result(res, false)
}

#[allow(dead_code)]
async fn request_desktop_approval(
    state: &AppState,
    client_name: &str,
    tool_name: &str,
    args: &Value,
) -> ApprovalDecision {
    let id = new_uuid_v7();
    let (tx, rx) = oneshot::channel();
    let preview = {
        let s = serde_json::to_string(args).unwrap_or_default();
        if s.len() > 400 {
            format!("{}...", &s[..400])
        } else {
            s
        }
    };
    let created_at = Utc::now().to_rfc3339();

    {
        let mut guard = state.mcp_connector.lock().await;
        guard.pending_approvals.insert(
            id.clone(),
            PendingApprovalEntry {
                id: id.clone(),
                client_name: client_name.to_string(),
                tool_name: tool_name.to_string(),
                args_preview: preview.clone(),
                created_at: created_at.clone(),
                tx: Some(tx),
            },
        );
    }

    if let Some(io) = &state.io {
        let _ = io.emit(
            "mcp:approval",
            &json!({
                "id": id,
                "clientName": client_name,
                "toolName": tool_name,
                "argsPreview": preview,
                "createdAt": created_at,
            }),
        );
    }

    let decision = tokio::time::timeout(
        std::time::Duration::from_secs(APPROVAL_TIMEOUT_SECS),
        rx,
    )
    .await
    .ok()
    .and_then(|r| r.ok())
    .unwrap_or(ApprovalDecision::Deny);

    {
        let mut guard = state.mcp_connector.lock().await;
        guard.pending_approvals.remove(&id);
    }

    decision
}

// ============================================================================
// Upstream MCP Server Proxy (HTTP/Streamable-HTTP + Stdio)
// ============================================================================

#[derive(Debug, Clone)]
struct UpstreamServerRow {
    name: String,
    slug: String,
    transport: String,
    url: Option<String>,
    command: Option<String>,
    args: Vec<String>,
    env: HashMap<String, String>,
    headers: HashMap<String, String>,
}

async fn load_active_upstream_servers(state: &AppState) -> Vec<UpstreamServerRow> {
    let rows: Vec<(
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    )> = sqlx::query_as(
        "SELECT name, transport, url, command, args_json, env_encrypted, headers_encrypted \
         FROM cowork_mcp_servers WHERE is_active = 1 ORDER BY created_at DESC",
    )
    .fetch_all(state.db.pool())
    .await
    .unwrap_or_default();

    let mut out = Vec::new();
    for (name, transport, url, command, args_json, env_enc, hdr_enc) in rows {
        let args: Vec<String> = args_json
            .as_deref()
            .and_then(|s| serde_json::from_str(s).ok())
            .unwrap_or_default();
        let env = decrypt_string_map(&state.master_key, env_enc.as_deref());
        let headers = decrypt_string_map(&state.master_key, hdr_enc.as_deref());
        let slug = slugify(&name);
        out.push(UpstreamServerRow {
            name,
            slug,
            transport,
            url,
            command,
            args,
            env,
            headers,
        });
    }
    out
}

fn decrypt_string_map(key: &[u8; 32], sealed: Option<&str>) -> HashMap<String, String> {
    let Some(s) = sealed else {
        return HashMap::new();
    };
    let Ok(plain) = open(key, s) else {
        return HashMap::new();
    };
    let Ok(val) = serde_json::from_slice::<Value>(&plain) else {
        return HashMap::new();
    };
    let mut map = HashMap::new();
    if let Some(obj) = val.as_object() {
        for (k, v) in obj {
            if let Some(sv) = v.as_str() {
                map.insert(k.clone(), sv.to_string());
            } else if !v.is_null() {
                map.insert(k.clone(), v.to_string());
            }
        }
    }
    map
}

async fn discover_upstream_mcp_tools(state: &AppState) -> Vec<Value> {
    let servers = load_active_upstream_servers(state).await;
    let mut out = Vec::new();

    for srv in servers {
        let rpc_res = match srv.transport.to_lowercase().as_str() {
            "http" | "sse" | "streamable-http" => {
                upstream_http_rpc(&srv, "tools/list", json!({})).await
            }
            "stdio" => upstream_stdio_rpc(&srv, "tools/list", json!({})).await,
            _ => continue,
        };
        let Ok(body) = rpc_res else {
            continue;
        };
        let Some(list) = body.pointer("/result/tools").and_then(|v| v.as_array()) else {
            continue;
        };
        for tool in list {
            let Some(orig_name) = tool.get("name").and_then(|v| v.as_str()) else {
                continue;
            };
            let desc = tool
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let schema = tool
                .get("inputSchema")
                .cloned()
                .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));
            out.push(json!({
                "name": format!("mcp__{}__{}", srv.slug, orig_name),
                "description": format!("[MCP: {}] {}", srv.name, desc),
                "inputSchema": normalize_input_schema(&schema),
            }));
        }
    }

    out
}

async fn call_upstream_mcp_tool(
    state: &AppState,
    namespaced_name: &str,
    args: Value,
) -> anyhow::Result<Value> {
    let rest = namespaced_name
        .strip_prefix("mcp__")
        .ok_or_else(|| anyhow::anyhow!("Invalid upstream MCP tool name"))?;
    let (slug, orig_tool) = rest
        .split_once("__")
        .ok_or_else(|| anyhow::anyhow!("Invalid upstream MCP tool format"))?;

    let servers = load_active_upstream_servers(state).await;
    let srv = servers
        .into_iter()
        .find(|s| s.slug == slug)
        .ok_or_else(|| anyhow::anyhow!("Active MCP server '{slug}' not found"))?;

    let params = json!({
        "name": orig_tool,
        "arguments": args,
    });

    let body = match srv.transport.to_lowercase().as_str() {
        "http" | "sse" | "streamable-http" => {
            upstream_http_rpc(&srv, "tools/call", params).await?
        }
        "stdio" => upstream_stdio_rpc(&srv, "tools/call", params).await?,
        other => anyhow::bail!("Unsupported upstream MCP transport: {other}"),
    };

    if let Some(err) = body.get("error") {
        anyhow::bail!("Upstream MCP error: {err}");
    }
    Ok(body.get("result").cloned().unwrap_or(body))
}

async fn upstream_http_rpc(
    srv: &UpstreamServerRow,
    method: &str,
    params: Value,
) -> anyhow::Result<Value> {
    let url = srv
        .url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow::anyhow!("Upstream MCP server '{}' has no URL", srv.name))?;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(UPSTREAM_TIMEOUT_SECS))
        .build()?;

    let payload = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": method,
        "params": params,
    });

    let mut req = client
        .post(url)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json, text/event-stream");
    for (k, v) in &srv.headers {
        req = req.header(k.as_str(), v.as_str());
    }

    let resp = req.json(&payload).send().await?;
    if !resp.status().is_success() {
        anyhow::bail!("Upstream MCP '{}' HTTP {}", srv.name, resp.status());
    }
    let text = resp.text().await?;
    if let Ok(val) = serde_json::from_str::<Value>(&text) {
        return Ok(val);
    }
    // Parse SSE `data: {...}` fallback for Streamable HTTP servers.
    for line in text.lines() {
        if let Some(data) = line.strip_prefix("data:") {
            if let Ok(val) = serde_json::from_str::<Value>(data.trim()) {
                return Ok(val);
            }
        }
    }
    anyhow::bail!("Upstream MCP '{}' returned non-JSON response", srv.name)
}

async fn upstream_stdio_rpc(
    srv: &UpstreamServerRow,
    method: &str,
    params: Value,
) -> anyhow::Result<Value> {
    let cmd_str = srv
        .command
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow::anyhow!("Upstream stdio MCP server '{}' has no command", srv.name))?;

    let mut cmd = tokio::process::Command::new(cmd_str);
    cmd.args(&srv.args)
        .envs(&srv.env)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn()?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| anyhow::anyhow!("Failed to open stdin for MCP server"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| anyhow::anyhow!("Failed to open stdout for MCP server"))?;
    let mut reader = BufReader::new(stdout).lines();

    let work = async {
        let init = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": { "name": "vcore-cowork", "version": env!("CARGO_PKG_VERSION") }
            }
        });
        stdin.write_all(format!("{init}\n").as_bytes()).await?;
        stdin.flush().await?;

        // Wait for id == 1 initialize response.
        while let Some(line) = reader.next_line().await? {
            if let Ok(v) = serde_json::from_str::<Value>(line.trim()) {
                if v.get("id").and_then(|i| i.as_i64()) == Some(1) {
                    break;
                }
            }
        }

        let notif = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
        stdin.write_all(format!("{notif}\n").as_bytes()).await?;

        let call = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": method,
            "params": params,
        });
        stdin.write_all(format!("{call}\n").as_bytes()).await?;
        stdin.flush().await?;

        while let Some(line) = reader.next_line().await? {
            if let Ok(v) = serde_json::from_str::<Value>(line.trim()) {
                if v.get("id").and_then(|i| i.as_i64()) == Some(2) {
                    return Ok::<Value, anyhow::Error>(v);
                }
            }
        }
        anyhow::bail!("Upstream stdio MCP server '{}' closed before responding", srv.name)
    };

    let res = tokio::time::timeout(
        std::time::Duration::from_secs(UPSTREAM_TIMEOUT_SECS),
        work,
    )
    .await;

    let _ = child.kill().await;
    match res {
        Ok(inner) => inner,
        Err(_) => anyhow::bail!("Upstream stdio MCP server '{}' timed out", srv.name),
    }
}

// ============================================================================
// Admin HTTP API (`/api/mcp-connector/*`)
// ============================================================================

async fn build_status_json(state: &AppState) -> Value {
    ensure_loaded(state).await;
    let public_base = crate::pairing::public_base_url(state).await;
    let local_port = state.config.read().await.port;
    let local_mcp_url = format!("http://127.0.0.1:{local_port}/mcp");
    let public_mcp_url = public_base
        .as_deref()
        .map(|u| format!("{}/mcp", u.trim_end_matches('/')));

    let (cfg, pin, approvals, session_count) = {
        let guard = state.mcp_connector.lock().await;
        let approvals: Vec<PendingApprovalDto> = guard
            .pending_approvals
            .values()
            .map(|a| PendingApprovalDto {
                id: a.id.clone(),
                client_name: a.client_name.clone(),
                tool_name: a.tool_name.clone(),
                args_preview: a.args_preview.clone(),
                created_at: a.created_at.clone(),
            })
            .collect();
        (
            guard.cfg.clone(),
            guard.approval_pin.clone(),
            approvals,
            guard.sessions.len(),
        )
    };

    let threads: Vec<(String, String, Option<String>)> = sqlx::query_as(
        "SELECT id, title, workspace_key FROM cowork_threads WHERE type = 'ai' \
         ORDER BY COALESCE(last_message_at, updated_at, created_at) DESC LIMIT 40",
    )
    .fetch_all(state.db.pool())
    .await
    .unwrap_or_default();

    let builtin_count = BuiltinRegistry::new().all().len();
    let upstream_count = vcore_mcp::list_servers(&state.db)
        .await
        .unwrap_or_default()
        .into_iter()
        .filter(|s| s.is_active)
        .count();

    json!({
        "enabled": cfg.enabled,
        "authMode": cfg.auth_mode,
        "bearerToken": cfg.bearer_token,
        "approvalPin": pin,
        "defaultThreadId": cfg.default_thread_id,
        "defaultWorkspace": cfg.default_workspace,
        "permissionMode": cfg.permission_mode,
        "exposeUpstreamMcp": cfg.expose_upstream_mcp,
        "alwaysPatterns": cfg.always_patterns,
        "publicMcpUrl": public_mcp_url,
        "localMcpUrl": local_mcp_url,
        "builtinToolCount": builtin_count,
        "activeUpstreamCount": upstream_count,
        "activeSessionCount": session_count,
        "clients": cfg.tokens.iter().map(|t| json!({
            "id": t.id,
            "clientId": t.client_id,
            "clientName": t.client_name,
            "scope": t.scope,
            "createdAt": t.created_at,
            "lastUsed": t.last_used,
        })).collect::<Vec<_>>(),
        "pendingApprovals": approvals,
        "threads": threads.into_iter().map(|(id, title, ws_key)| json!({
            "id": id,
            "title": title,
            "workspaceKey": ws_key,
        })).collect::<Vec<_>>(),
    })
}

async fn get_status(State(state): State<AppState>) -> Json<Value> {
    Json(build_status_json(&state).await)
}

fn deserialize_opt_opt<'de, D>(de: D) -> Result<Option<Option<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(Some(Option::<String>::deserialize(de)?))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateConfigReq {
    enabled: Option<bool>,
    auth_mode: Option<String>,
    #[serde(default, deserialize_with = "deserialize_opt_opt")]
    default_thread_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_opt_opt")]
    default_workspace: Option<Option<String>>,
    permission_mode: Option<String>,
    expose_upstream_mcp: Option<bool>,
}

async fn update_config(
    State(state): State<AppState>,
    Json(req): Json<UpdateConfigReq>,
) -> Result<Json<Value>, AppError> {
    ensure_loaded(&state).await;
    let cfg_clone = {
        let mut guard = state.mcp_connector.lock().await;
        if let Some(enabled) = req.enabled {
            guard.cfg.enabled = enabled;
        }
        if let Some(mode) = req.auth_mode {
            if matches!(mode.as_str(), "both" | "oauth" | "bearer") {
                guard.cfg.auth_mode = mode;
            }
        }
        if let Some(tid) = req.default_thread_id {
            guard.cfg.default_thread_id = tid.and_then(|s| {
                let t = s.trim().to_string();
                if t.is_empty() { None } else { Some(t) }
            });
        }
        if let Some(ws) = req.default_workspace {
            guard.cfg.default_workspace = ws.and_then(|s| {
                let t = s.trim().to_string();
                if t.is_empty() { None } else { Some(t) }
            });
        }
        if let Some(pm) = req.permission_mode {
            if matches!(pm.as_str(), "thread" | "auto" | "allow" | "ask" | "deny-readonly") {
                guard.cfg.permission_mode = pm;
            }
        }
        if let Some(up) = req.expose_upstream_mcp {
            guard.cfg.expose_upstream_mcp = up;
        }
        guard.cfg.clone()
    };
    save_config(&state, &cfg_clone).await;
    Ok(Json(build_status_json(&state).await))
}

async fn rotate_token(State(state): State<AppState>) -> Json<Value> {
    ensure_loaded(&state).await;
    let cfg_clone = {
        let mut guard = state.mcp_connector.lock().await;
        guard.cfg.bearer_token = random_hex(32);
        guard.cfg.clone()
    };
    save_config(&state, &cfg_clone).await;
    Json(build_status_json(&state).await)
}

async fn rotate_pin(State(state): State<AppState>) -> Json<Value> {
    ensure_loaded(&state).await;
    {
        let mut guard = state.mcp_connector.lock().await;
        guard.approval_pin = random_pin();
    }
    Json(build_status_json(&state).await)
}

async fn revoke_client(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Json<Value> {
    ensure_loaded(&state).await;
    let cfg_clone = {
        let mut guard = state.mcp_connector.lock().await;
        guard.cfg.tokens.retain(|t| t.id != id);
        guard.cfg.clone()
    };
    save_config(&state, &cfg_clone).await;
    Json(build_status_json(&state).await)
}

#[derive(Debug, Deserialize)]
struct ResolveApprovalReq {
    decision: String, // "allow" | "always" | "deny"
}

async fn resolve_approval(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<ResolveApprovalReq>,
) -> Json<Value> {
    let decision = match req.decision.as_str() {
        "allow" => ApprovalDecision::AllowOnce,
        "always" => ApprovalDecision::AllowAlways,
        _ => ApprovalDecision::Deny,
    };
    let sender = {
        let mut guard = state.mcp_connector.lock().await;
        guard
            .pending_approvals
            .remove(&id)
            .and_then(|mut entry| entry.tx.take())
    };
    if let Some(tx) = sender {
        let _ = tx.send(decision);
    }
    Json(build_status_json(&state).await)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugify_normalizes_server_names() {
        assert_eq!(slugify("GitHub Enterprise!"), "github_enterprise");
        assert_eq!(slugify("  My-Server 2 "), "my_server_2");
        assert_eq!(slugify("!!!"), "server");
    }

    #[test]
    fn public_mcp_path_matches_expected_prefixes() {
        assert!(is_public_mcp_path("/mcp"));
        assert!(is_public_mcp_path("/.well-known/oauth-protected-resource"));
        assert!(is_public_mcp_path("/.well-known/oauth-protected-resource/mcp"));
        assert!(is_public_mcp_path("/.well-known/oauth-authorization-server"));
        assert!(is_public_mcp_path("/oauth/register"));
        assert!(is_public_mcp_path("/oauth/authorize"));
        assert!(is_public_mcp_path("/oauth/token"));
        assert!(!is_public_mcp_path("/api/mcp-connector/status"));
        assert!(!is_public_mcp_path("/api/threads"));
    }

    #[test]
    fn redirect_uri_validation_blocks_non_https_remote() {
        assert!(is_allowed_redirect_uri("https://claude.ai/api/mcp/auth_callback"));
        assert!(is_allowed_redirect_uri("https://chatgpt.com/connector_platform_oauth_redirect"));
        assert!(is_allowed_redirect_uri("https://vertexaisearch.cloud.google.com/oauth-redirect"));
        assert!(is_allowed_redirect_uri("http://localhost:3000/callback"));
        assert!(!is_allowed_redirect_uri("http://evil.example.com/callback"));
        assert!(!is_allowed_redirect_uri("javascript:alert(1)"));
    }
}
