//! OAuth sign-in flows for AI backends (OpenChamber auth-mode parity).
//!
//! Supported providers:
//! - `anthropic`      Claude Pro/Max OAuth (PKCE, manual code paste)
//! - `openai_codex`   ChatGPT Plus/Pro (Codex) OAuth (PKCE, localhost:1455 callback or paste)
//! - `github_copilot` GitHub Copilot device-code flow
//!
//! Attempts live in memory until the UI saves the backend with the attempt id;
//! the resulting credential is sealed with the app master key into
//! `ai_backend_configs.oauth_json_encrypted` (or `ai_provider_groups`).

use axum::{
    extract::{Path, State},
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use chrono::{DateTime, Utc};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::{sqlite::SqliteRow, Row};
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Mutex;
use vcore_core::crypto::{open, seal};
use vcore_core::new_uuid_v7;

use crate::{AppError, AppState};

pub const AUTH_MODE_API_KEY: &str = "api_key";
pub const AUTH_MODE_OAUTH: &str = "oauth";

const USER_AGENT: &str = "vcore-cowork-desktop/0.1";

// Anthropic (Claude Pro/Max) - public OAuth client used by Claude Code.
const ANTHROPIC_CLIENT_ID: &str = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const ANTHROPIC_AUTHORIZE_URL: &str = "https://claude.ai/oauth/authorize";
const ANTHROPIC_TOKEN_URL: &str = "https://console.anthropic.com/v1/oauth/token";
const ANTHROPIC_REDIRECT_URI: &str = "https://console.anthropic.com/oauth/code/callback";
const ANTHROPIC_SCOPE: &str = "org:create_api_key user:profile user:inference";

// OpenAI Codex (ChatGPT Plus/Pro) - public OAuth client used by Codex CLI.
const CODEX_CLIENT_ID: &str = "app_EMoamEEZ73f0CkXaXp7hrann";
const CODEX_AUTHORIZE_URL: &str = "https://auth.openai.com/oauth/authorize";
const CODEX_TOKEN_URL: &str = "https://auth.openai.com/oauth/token";
const CODEX_REDIRECT_PORT: u16 = 1455;
const CODEX_SCOPE: &str = "openid profile email offline_access";

// GitHub Copilot - public OAuth client (device flow) used by Copilot clients.
const GITHUB_CLIENT_ID: &str = "Iv1.b507a08c87ecfe98";
const GITHUB_DEVICE_CODE_URL: &str = "https://github.com/login/device/code";
const GITHUB_DEVICE_TOKEN_URL: &str = "https://github.com/login/oauth/access_token";
const COPILOT_TOKEN_URL: &str = "https://api.github.com/copilot_internal/v2/token";

// OpenCode Console - public OAuth client (device flow) used by OpenCode CLI.
const OPENCODE_CLIENT_ID: &str = "opencode-cli";
const OPENCODE_CONSOLE_URL: &str = "https://opencode.ai/console";
const OPENCODE_DEVICE_CODE_URL: &str = "https://opencode.ai/console/auth/device/code";
const OPENCODE_DEVICE_TOKEN_URL: &str = "https://opencode.ai/console/auth/device/token";
const OPENCODE_USER_URL: &str = "https://opencode.ai/console/api/user";

const ATTEMPT_TTL: Duration = Duration::from_secs(900);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthCredential {
    pub provider_type: String,
    pub method: String,
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    /// Unix seconds.
    #[serde(default)]
    pub expires_at: Option<i64>,
    #[serde(default)]
    pub account: Option<String>,
    #[serde(default)]
    pub account_id: Option<String>,
}

impl OAuthCredential {
    pub fn needs_refresh(&self) -> bool {
        match self.expires_at {
            Some(exp) => exp <= Utc::now().timestamp() + 120,
            None => false,
        }
    }
}

#[derive(Debug, Clone)]
struct Attempt {
    provider_type: String,
    /// anthropic | openai_codex | github_copilot | opencode
    target: String,
    /// auto (status polling) | code (manual paste) | poll (device code)
    mode: String,
    /// pending | complete | failed
    status: String,
    message: Option<String>,
    instructions: String,
    url: String,
    user_code: Option<String>,
    interval_ms: u64,
    paste: bool,
    created_at: Instant,
    credential: Option<OAuthCredential>,
    code_verifier: Option<String>,
    oauth_state: Option<String>,
    redirect_uri: Option<String>,
    device_code: Option<String>,
    client_id: Option<String>,
}

fn attempts() -> &'static Mutex<HashMap<String, Attempt>> {
    static ATTEMPTS: OnceLock<Mutex<HashMap<String, Attempt>>> = OnceLock::new();
    ATTEMPTS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent(USER_AGENT)
        .build()
        .unwrap_or_default()
}

fn random_token(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rand::rngs::OsRng.fill_bytes(&mut buf);
    URL_SAFE_NO_PAD.encode(buf)
}

fn pkce_challenge(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

fn build_auth_url(base: &str, params: &[(&str, &str)]) -> String {
    match reqwest::Url::parse(base) {
        Ok(mut url) => {
            {
                let mut pairs = url.query_pairs_mut();
                for (k, v) in params {
                    pairs.append_pair(k, v);
                }
            }
            url.to_string()
        }
        Err(_) => base.to_string(),
    }
}

fn decode_jwt_claims(token: &str) -> Option<Value> {
    let payload = token.split('.').nth(1)?;
    let bytes = URL_SAFE_NO_PAD.decode(payload).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub fn normalize_auth_mode(raw: Option<&str>) -> String {
    match raw.map(str::trim) {
        Some(v) if v.eq_ignore_ascii_case(AUTH_MODE_OAUTH) => AUTH_MODE_OAUTH.to_string(),
        _ => AUTH_MODE_API_KEY.to_string(),
    }
}

pub fn encrypt_credential(master_key: &[u8; 32], cred: &OAuthCredential) -> Result<String, String> {
    let json = serde_json::to_string(cred).map_err(|e| e.to_string())?;
    seal(master_key, json.as_bytes()).map_err(|e| e.to_string())
}

pub fn decrypt_credential(master_key: &[u8; 32], enc: &str) -> Option<OAuthCredential> {
    let bytes = open(master_key, enc).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub fn expiry_iso(cred: &OAuthCredential) -> Option<String> {
    cred.expires_at
        .and_then(|e| DateTime::<Utc>::from_timestamp(e, 0))
        .map(|d| d.to_rfc3339())
}

// ── HTTP routes ─────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthStartReq {
    pub provider_type: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthCodeReq {
    pub attempt_id: String,
    pub code: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthAttemptRef {
    pub attempt_id: String,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/ai-cowork/oauth/start", post(oauth_start))
        .route("/api/ai-cowork/oauth/status/:attempt_id", get(oauth_status))
        .route("/api/ai-cowork/oauth/code", post(oauth_submit_code))
        .route("/api/ai-cowork/oauth/cancel", post(oauth_cancel))
}

async fn purge_old_attempts() {
    let mut map = attempts().lock().await;
    map.retain(|_, a| a.created_at.elapsed() < Duration::from_secs(3600));
}

async fn update_attempt<F: FnOnce(&mut Attempt)>(id: &str, f: F) {
    let mut map = attempts().lock().await;
    if let Some(a) = map.get_mut(id) {
        f(a);
    }
}

fn attempt_json(id: &str, a: &Attempt) -> Value {
    json!({
        "attemptId": id,
        "providerType": a.provider_type,
        "mode": a.mode,
        "url": a.url,
        "instructions": a.instructions,
        "userCode": a.user_code,
        "intervalMs": a.interval_ms,
        "paste": a.paste,
    })
}

fn status_json(id: &str, a: &Attempt) -> Value {
    json!({
        "attemptId": id,
        "providerType": a.provider_type,
        "status": a.status,
        "message": a.message,
        "oauthAccount": a.credential.as_ref().and_then(|c| c.account.clone()),
        "oauthExpiresAt": a.credential.as_ref().and_then(expiry_iso),
        "method": a.credential.as_ref().map(|c| c.method.clone()),
    })
}

async fn oauth_start(
    State(_state): State<AppState>,
    Json(req): Json<OAuthStartReq>,
) -> Result<Json<Value>, AppError> {
    purge_old_attempts().await;
    let provider_type = req.provider_type.trim().to_string();
    let attempt_id = new_uuid_v7();
    let mut pending_listener: Option<(tokio::net::TcpListener, String, String, String)> = None;

    let attempt = match provider_type.as_str() {
        "anthropic" => build_anthropic_attempt(&provider_type),
        "openai_codex" => {
            let (attempt, listener) = build_codex_attempt(&provider_type).await;
            pending_listener = listener;
            attempt
        }
        "github_copilot" => start_copilot_attempt(&provider_type).await?,
        "opencode_zen" | "opencode_go" => start_opencode_attempt(&provider_type).await?,
        other => {
            return Err(AppError::bad_request(format!(
                "OAuth sign-in is not available for provider '{other}'. Use an API key instead."
            )))
        }
    };

    attempts()
        .lock()
        .await
        .insert(attempt_id.clone(), attempt.clone());

    if let Some((listener, state, verifier, redirect)) = pending_listener {
        spawn_codex_callback_listener(attempt_id.clone(), listener, state, verifier, redirect);
    }

    Ok(Json(attempt_json(&attempt_id, &attempt)))
}

async fn oauth_status(
    State(_state): State<AppState>,
    Path(attempt_id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let snapshot = {
        let map = attempts().lock().await;
        map.get(&attempt_id)
            .cloned()
            .ok_or_else(|| AppError::not_found("OAuth sign-in session not found or expired."))?
    };

    if snapshot.status == "pending" {
        if snapshot.created_at.elapsed() > ATTEMPT_TTL {
            update_attempt(&attempt_id, |a| {
                a.status = "failed".into();
                a.message = Some("OAuth sign-in timed out. Start sign-in again.".into());
            })
            .await;
        } else if snapshot.target == "github_copilot" && snapshot.mode == "poll" {
            if let (Some(device_code), Some(client_id)) =
                (snapshot.device_code.clone(), snapshot.client_id.clone())
            {
                let client = http_client();
                match poll_github_device(&client, &device_code, &client_id).await {
                    DevicePoll::Pending | DevicePoll::SlowDown => {}
                    DevicePoll::Failed(msg) => {
                        update_attempt(&attempt_id, |a| {
                            a.status = "failed".into();
                            a.message = Some(msg);
                        })
                        .await;
                    }
                    DevicePoll::Token(github_token) => {
                        match finalize_copilot_credential(&client, &github_token).await {
                            Ok(cred) => {
                                update_attempt(&attempt_id, |a| {
                                    a.status = "complete".into();
                                    a.credential = Some(cred);
                                    a.message = None;
                                })
                                .await;
                            }
                            Err(msg) => {
                                update_attempt(&attempt_id, |a| {
                                    a.status = "failed".into();
                                    a.message = Some(msg);
                                })
                                .await;
                            }
                        }
                    }
                }
            }
        } else if snapshot.target == "opencode" && snapshot.mode == "poll" {
            if let (Some(device_code), Some(client_id)) =
                (snapshot.device_code.clone(), snapshot.client_id.clone())
            {
                let client = http_client();
                match poll_opencode_device(&client, &snapshot.provider_type, &device_code, &client_id).await {
                    OpenCodePoll::Pending | OpenCodePoll::SlowDown => {}
                    OpenCodePoll::Failed(msg) => {
                        update_attempt(&attempt_id, |a| {
                            a.status = "failed".into();
                            a.message = Some(msg);
                        })
                        .await;
                    }
                    OpenCodePoll::Complete(cred) => {
                        update_attempt(&attempt_id, |a| {
                            a.status = "complete".into();
                            a.credential = Some(cred);
                            a.message = None;
                        })
                        .await;
                    }
                }
            }
        }
    }

    let latest = {
        let map = attempts().lock().await;
        map.get(&attempt_id)
            .cloned()
            .ok_or_else(|| AppError::not_found("OAuth sign-in session not found or expired."))?
    };
    Ok(Json(status_json(&attempt_id, &latest)))
}

async fn oauth_submit_code(
    State(_state): State<AppState>,
    Json(req): Json<OAuthCodeReq>,
) -> Result<Json<Value>, AppError> {
    let snapshot = {
        let map = attempts().lock().await;
        map.get(&req.attempt_id)
            .cloned()
            .ok_or_else(|| AppError::not_found("OAuth sign-in session not found or expired."))?
    };
    if snapshot.status == "complete" {
        return Ok(Json(status_json(&req.attempt_id, &snapshot)));
    }
    if snapshot.status == "failed" {
        return Ok(Json(status_json(&req.attempt_id, &snapshot)));
    }

    let raw = req.code.trim().to_string();
    if raw.is_empty() {
        return Err(AppError::bad_request(
            "Paste the authorization code or callback URL first.",
        ));
    }
    let (code, pasted_state) = parse_code_input(&raw);
    if let (Some(s), Some(expected)) = (&pasted_state, &snapshot.oauth_state) {
        if !s.is_empty() && s != expected {
            return Err(AppError::bad_request(
                "OAuth state mismatch. Close this dialog and start sign-in again.",
            ));
        }
    }

    let client = http_client();
    let result = match snapshot.target.as_str() {
        "anthropic" => {
            let state = pasted_state
                .filter(|s| !s.is_empty())
                .or_else(|| snapshot.oauth_state.clone())
                .unwrap_or_default();
            exchange_anthropic(
                &client,
                &code,
                &state,
                snapshot.code_verifier.as_deref().unwrap_or(""),
                snapshot
                    .redirect_uri
                    .as_deref()
                    .unwrap_or(ANTHROPIC_REDIRECT_URI),
            )
            .await
        }
        "openai_codex" => {
            exchange_codex(
                &client,
                &code,
                snapshot.code_verifier.as_deref().unwrap_or(""),
                snapshot
                    .redirect_uri
                    .as_deref()
                    .unwrap_or("http://localhost:1455/auth/callback"),
            )
            .await
        }
        _ => Err("This sign-in method does not accept a code.".to_string()),
    };

    match result {
        Ok(cred) => {
            update_attempt(&req.attempt_id, |a| {
                a.status = "complete".into();
                a.credential = Some(cred);
                a.message = None;
            })
            .await;
        }
        Err(msg) => {
            update_attempt(&req.attempt_id, |a| {
                a.status = "failed".into();
                a.message = Some(msg);
            })
            .await;
        }
    }

    let latest = {
        let map = attempts().lock().await;
        map.get(&req.attempt_id)
            .cloned()
            .ok_or_else(|| AppError::not_found("OAuth sign-in session not found or expired."))?
    };
    Ok(Json(status_json(&req.attempt_id, &latest)))
}

async fn oauth_cancel(
    State(_state): State<AppState>,
    Json(req): Json<OAuthAttemptRef>,
) -> Result<Json<Value>, AppError> {
    attempts().lock().await.remove(&req.attempt_id);
    Ok(Json(json!({ "ok": true })))
}

// ── Attempt builders ────────────────────────────────────────────────────────

fn build_anthropic_attempt(provider_type: &str) -> Attempt {
    let verifier = random_token(48);
    let challenge = pkce_challenge(&verifier);
    let state = random_token(24);
    let url = build_auth_url(
        ANTHROPIC_AUTHORIZE_URL,
        &[
            ("code", "true"),
            ("client_id", ANTHROPIC_CLIENT_ID),
            ("response_type", "code"),
            ("redirect_uri", ANTHROPIC_REDIRECT_URI),
            ("scope", ANTHROPIC_SCOPE),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
            ("state", &state),
        ],
    );
    Attempt {
        provider_type: provider_type.to_string(),
        target: "anthropic".into(),
        mode: "code".into(),
        status: "pending".into(),
        message: None,
        instructions: "Sign in with your Claude Pro/Max account, approve access, then copy the code shown by Anthropic (it looks like abc123#state) and paste it below.".into(),
        url,
        user_code: None,
        interval_ms: 0,
        paste: true,
        created_at: Instant::now(),
        credential: None,
        code_verifier: Some(verifier),
        oauth_state: Some(state),
        redirect_uri: Some(ANTHROPIC_REDIRECT_URI.into()),
        device_code: None,
        client_id: None,
    }
}

async fn build_codex_attempt(
    provider_type: &str,
) -> (Attempt, Option<(tokio::net::TcpListener, String, String, String)>) {
    let verifier = random_token(48);
    let challenge = pkce_challenge(&verifier);
    let state = random_token(24);
    let redirect_uri = format!("http://localhost:{CODEX_REDIRECT_PORT}/auth/callback");
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", CODEX_REDIRECT_PORT))
        .await
        .ok();
    let url = build_auth_url(
        CODEX_AUTHORIZE_URL,
        &[
            ("response_type", "code"),
            ("client_id", CODEX_CLIENT_ID),
            ("redirect_uri", &redirect_uri),
            ("scope", CODEX_SCOPE),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
            ("state", &state),
            ("id_token_add_organizations", "true"),
            ("codex_cli_simplified_flow", "true"),
        ],
    );
    let instructions = if listener.is_some() {
        "Sign in with your ChatGPT Plus/Pro account. The browser redirects back to localhost automatically. If it does not, paste the full redirect URL (or just the code) below."
    } else {
        "Sign in with your ChatGPT Plus/Pro account. Port 1455 is busy, so after approving, copy the full localhost redirect URL from the browser address bar (or just the code) and paste it below."
    };
    let attempt = Attempt {
        provider_type: provider_type.to_string(),
        target: "openai_codex".into(),
        mode: "auto".into(),
        status: "pending".into(),
        message: None,
        instructions: instructions.into(),
        url,
        user_code: None,
        interval_ms: 0,
        paste: true,
        created_at: Instant::now(),
        credential: None,
        code_verifier: Some(verifier.clone()),
        oauth_state: Some(state.clone()),
        redirect_uri: Some(redirect_uri.clone()),
        device_code: None,
        client_id: None,
    };
    let spawn = listener.map(|l| (l, state.clone(), verifier.clone(), redirect_uri.clone()));
    (attempt, spawn)
}

async fn start_copilot_attempt(provider_type: &str) -> Result<Attempt, AppError> {
    let client = http_client();
    let resp = client
        .post(GITHUB_DEVICE_CODE_URL)
        .header("Accept", "application/json")
        .form(&[("client_id", GITHUB_CLIENT_ID), ("scope", "read:user")])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Could not reach GitHub: {e}")))?;
    let status = resp.status();
    let v: Value = resp.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(AppError::bad_request(format!(
            "GitHub device-code request failed (HTTP {status}): {v}"
        )));
    }
    let device_code = v
        .get("device_code")
        .and_then(|x| x.as_str())
        .ok_or_else(|| AppError::bad_request("GitHub did not return a device code."))?
        .to_string();
    let user_code = v
        .get("user_code")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let verification_uri = v
        .get("verification_uri")
        .and_then(|x| x.as_str())
        .unwrap_or("https://github.com/login/device")
        .to_string();
    let interval = v.get("interval").and_then(|x| x.as_u64()).unwrap_or(5).max(5);
    Ok(Attempt {
        provider_type: provider_type.to_string(),
        target: "github_copilot".into(),
        mode: "poll".into(),
        status: "pending".into(),
        message: None,
        instructions: "Open GitHub and enter the device code below to authorize VCORE Cowork.".into(),
        url: verification_uri,
        user_code: Some(user_code),
        interval_ms: interval * 1000,
        paste: false,
        created_at: Instant::now(),
        credential: None,
        code_verifier: None,
        oauth_state: None,
        redirect_uri: None,
        device_code: Some(device_code),
        client_id: Some(GITHUB_CLIENT_ID.into()),
    })
}

async fn start_opencode_attempt(provider_type: &str) -> Result<Attempt, AppError> {
    let client = http_client();
    let resp = client
        .post(OPENCODE_DEVICE_CODE_URL)
        .header("Accept", "application/json")
        .header("User-Agent", format!("opencode/{}", env!("CARGO_PKG_VERSION")))
        .json(&serde_json::json!({
            "client_id": OPENCODE_CLIENT_ID,
            "supports_org_scope": true,
        }))
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Could not reach OpenCode Console: {e}")))?;
    let status = resp.status();
    let v: Value = resp.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(AppError::bad_request(format!(
            "OpenCode device-code request failed (HTTP {status}): {v}"
        )));
    }
    let device_code = v
        .get("device_code")
        .and_then(|x| x.as_str())
        .ok_or_else(|| AppError::bad_request("OpenCode did not return a device code."))?
        .to_string();
    let user_code = v
        .get("user_code")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let verification_uri = v
        .get("verification_uri_complete")
        .or_else(|| v.get("verification_uri"))
        .and_then(|x| x.as_str())
        .map(|raw| {
            if raw.starts_with("http://") || raw.starts_with("https://") {
                raw.to_string()
            } else if raw.starts_with('/') {
                format!("https://opencode.ai{raw}")
            } else {
                format!("{OPENCODE_CONSOLE_URL}/{raw}")
            }
        })
        .unwrap_or_else(|| OPENCODE_CONSOLE_URL.to_string());
    let interval = v.get("interval").and_then(|x| x.as_u64()).unwrap_or(5).max(3);
    Ok(Attempt {
        provider_type: provider_type.to_string(),
        target: "opencode".into(),
        mode: "poll".into(),
        status: "pending".into(),
        message: None,
        instructions: format!("Open OpenCode Console and confirm code: {user_code}"),
        url: verification_uri,
        user_code: Some(user_code),
        interval_ms: interval * 1000,
        paste: false,
        created_at: Instant::now(),
        credential: None,
        code_verifier: None,
        oauth_state: None,
        redirect_uri: None,
        device_code: Some(device_code),
        client_id: Some(OPENCODE_CLIENT_ID.into()),
    })
}

enum OpenCodePoll {
    Pending,
    SlowDown,
    Complete(OAuthCredential),
    Failed(String),
}

async fn poll_opencode_device(
    client: &reqwest::Client,
    provider_type: &str,
    device_code: &str,
    client_id: &str,
) -> OpenCodePoll {
    let resp = match client
        .post(OPENCODE_DEVICE_TOKEN_URL)
        .header("Accept", "application/json")
        .header("User-Agent", format!("opencode/{}", env!("CARGO_PKG_VERSION")))
        .json(&serde_json::json!({
            "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
            "device_code": device_code,
            "client_id": client_id,
        }))
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => return OpenCodePoll::Failed(format!("Could not reach OpenCode Console: {e}")),
    };
    let status = resp.status();
    let v: Value = resp.json().await.unwrap_or(Value::Null);
    if let Some(access_token) = v.get("access_token").and_then(|x| x.as_str()) {
        let refresh_token = v
            .get("refresh_token")
            .and_then(|x| x.as_str())
            .map(str::to_string);
        let expires_in = v.get("expires_in").and_then(|x| x.as_i64()).unwrap_or(3600);
        let org_id = v
            .get("org_id")
            .and_then(|x| x.as_str())
            .map(str::to_string);
        let email = match client
            .get(OPENCODE_USER_URL)
            .bearer_auth(access_token)
            .header("User-Agent", format!("opencode/{}", env!("CARGO_PKG_VERSION")))
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => r
                .json::<Value>()
                .await
                .ok()
                .and_then(|u| u.get("email").and_then(|x| x.as_str()).map(str::to_string)),
            _ => None,
        };
        return OpenCodePoll::Complete(OAuthCredential {
            provider_type: provider_type.to_string(),
            method: "opencode_oauth".into(),
            access_token: access_token.to_string(),
            refresh_token,
            expires_at: Some(Utc::now().timestamp() + expires_in),
            account: email.or_else(|| Some("OpenCode account".into())),
            account_id: org_id,
        });
    }
    match v.get("error").and_then(|x| x.as_str()) {
        Some("authorization_pending") => OpenCodePoll::Pending,
        Some("slow_down") => OpenCodePoll::SlowDown,
        Some(err) => OpenCodePoll::Failed(format!("OpenCode sign-in failed: {err}")),
        None if !status.is_success() => {
            OpenCodePoll::Failed(format!("OpenCode sign-in failed (HTTP {status}): {v}"))
        }
        None => OpenCodePoll::Pending,
    }
}

// ── Codex local callback listener ───────────────────────────────────────────

fn codex_result_page(ok: bool, message: &str) -> String {
    let title = if ok { "Signed in" } else { "Sign-in failed" };
    let color = if ok { "#15803d" } else { "#dc2626" };
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>{title}</title></head>\
         <body style=\"font-family:system-ui,sans-serif;background:#131314;color:#e4e4e7;display:flex;align-items:center;justify-content:center;height:100vh;margin:0\">\
         <div style=\"max-width:26rem;padding:2rem;text-align:center\"><h2 style=\"color:{color};margin:0 0 .75rem\">{title}</h2><p style=\"margin:0;color:#9ca3af\">{message}</p></div></body></html>"
    )
}

async fn write_http_response(
    stream: &mut tokio::net::TcpStream,
    status: u16,
    content_type: &str,
    body: &str,
) {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        _ => "Response",
    };
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.flush().await;
    let _ = stream.shutdown().await;
}

fn spawn_codex_callback_listener(
    attempt_id: String,
    listener: tokio::net::TcpListener,
    expected_state: String,
    verifier: String,
    redirect_uri: String,
) {
    tokio::spawn(async move {
        let client = http_client();
        let deadline = tokio::time::Instant::now() + ATTEMPT_TTL;
        loop {
            let accept = tokio::time::timeout_at(deadline, listener.accept()).await;
            let Ok(Ok((mut stream, _))) = accept else {
                break;
            };
            let mut buf = vec![0u8; 16384];
            let n = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut buf))
                .await
                .ok()
                .and_then(|r| r.ok())
                .unwrap_or(0);
            let request_text = String::from_utf8_lossy(&buf[..n]).to_string();
            let first_line = request_text.lines().next().unwrap_or("").to_string();
            let path = first_line.split_whitespace().nth(1).unwrap_or("").to_string();
            if !path.starts_with("/auth/callback") {
                write_http_response(&mut stream, 404, "text/plain; charset=utf-8", "Not found").await;
                continue;
            }
            let parsed = reqwest::Url::parse(&format!("http://localhost{path}")).ok();
            let query = |name: &str| -> Option<String> {
                parsed.as_ref().and_then(|u| {
                    u.query_pairs()
                        .find(|(k, _)| k == name)
                        .map(|(_, v)| v.into_owned())
                })
            };
            if let Some(err) = query("error") {
                let msg = format!("Sign-in was cancelled or denied ({err}). You can close this tab.");
                write_http_response(
                    &mut stream,
                    200,
                    "text/html; charset=utf-8",
                    &codex_result_page(false, &msg),
                )
                .await;
                update_attempt(&attempt_id, |a| {
                    a.status = "failed".into();
                    a.message = Some(msg);
                })
                .await;
                break;
            }
            let got_state = query("state").unwrap_or_default();
            if !expected_state.is_empty() && got_state != expected_state {
                write_http_response(
                    &mut stream,
                    400,
                    "text/html; charset=utf-8",
                    &codex_result_page(false, "Invalid sign-in state. Close this tab and start sign-in again."),
                )
                .await;
                continue;
            }
            let Some(code) = query("code") else {
                write_http_response(
                    &mut stream,
                    400,
                    "text/html; charset=utf-8",
                    &codex_result_page(false, "Missing authorization code."),
                )
                .await;
                continue;
            };
            match exchange_codex(&client, &code, &verifier, &redirect_uri).await {
                Ok(cred) => {
                    write_http_response(
                        &mut stream,
                        200,
                        "text/html; charset=utf-8",
                        &codex_result_page(true, "Sign-in complete. You can close this tab and return to VCORE."),
                    )
                    .await;
                    update_attempt(&attempt_id, |a| {
                        a.status = "complete".into();
                        a.credential = Some(cred);
                        a.message = None;
                    })
                    .await;
                }
                Err(e) => {
                    let msg = format!("Token exchange failed: {e}");
                    write_http_response(
                        &mut stream,
                        200,
                        "text/html; charset=utf-8",
                        &codex_result_page(false, &msg),
                    )
                    .await;
                    update_attempt(&attempt_id, |a| {
                        a.status = "failed".into();
                        a.message = Some(msg);
                    })
                    .await;
                }
            }
            break;
        }
    });
}

// ── Token exchange flows ────────────────────────────────────────────────────

fn parse_code_input(raw: &str) -> (String, Option<String>) {
    let trimmed = raw.trim();
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        if let Ok(url) = reqwest::Url::parse(trimmed) {
            let mut code = String::new();
            let mut state = None;
            for (k, v) in url.query_pairs() {
                match k.as_ref() {
                    "code" => code = v.into_owned(),
                    "state" => state = Some(v.into_owned()),
                    _ => {}
                }
            }
            if !code.is_empty() {
                return (code, state);
            }
        }
    }
    if let Some((code, state)) = trimmed.split_once('#') {
        return (code.trim().to_string(), Some(state.trim().to_string()));
    }
    (trimmed.to_string(), None)
}

async fn exchange_anthropic(
    client: &reqwest::Client,
    code: &str,
    state: &str,
    verifier: &str,
    redirect_uri: &str,
) -> Result<OAuthCredential, String> {
    let body = json!({
        "grant_type": "authorization_code",
        "code": code,
        "state": state,
        "client_id": ANTHROPIC_CLIENT_ID,
        "redirect_uri": redirect_uri,
        "code_verifier": verifier,
    });
    let resp = client
        .post(ANTHROPIC_TOKEN_URL)
        .header("Accept", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Anthropic token exchange failed: {e}"))?;
    let status = resp.status();
    let v: Value = resp.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let detail = v
            .get("error_description")
            .and_then(|x| x.as_str())
            .or_else(|| v.get("error").and_then(|x| x.as_str()))
            .map(str::to_string)
            .unwrap_or_else(|| v.to_string());
        return Err(format!("Anthropic token exchange HTTP {status}: {detail}"));
    }
    let access = v
        .get("access_token")
        .and_then(|x| x.as_str())
        .ok_or_else(|| "Anthropic token response is missing access_token.".to_string())?
        .to_string();
    let refresh = v
        .get("refresh_token")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let expires_in = v.get("expires_in").and_then(|x| x.as_i64());
    let account = v
        .get("account")
        .and_then(|a| {
            a.get("email_address")
                .or_else(|| a.get("email"))
                .and_then(|x| x.as_str())
                .or_else(|| a.as_str())
        })
        .map(str::to_string);
    Ok(OAuthCredential {
        provider_type: "anthropic".into(),
        method: "anthropic_oauth".into(),
        access_token: access,
        refresh_token: refresh,
        expires_at: expires_in.map(|s| Utc::now().timestamp() + s),
        account,
        account_id: None,
    })
}

async fn exchange_codex(
    client: &reqwest::Client,
    code: &str,
    verifier: &str,
    redirect_uri: &str,
) -> Result<OAuthCredential, String> {
    let resp = client
        .post(CODEX_TOKEN_URL)
        .header("Accept", "application/json")
        .form(&[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", redirect_uri),
            ("client_id", CODEX_CLIENT_ID),
            ("code_verifier", verifier),
        ])
        .send()
        .await
        .map_err(|e| format!("OpenAI token exchange failed: {e}"))?;
    let status = resp.status();
    let v: Value = resp.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let detail = v
            .get("error_description")
            .and_then(|x| x.as_str())
            .or_else(|| v.get("error").and_then(|x| x.as_str()))
            .map(str::to_string)
            .unwrap_or_else(|| v.to_string());
        return Err(format!("OpenAI token exchange HTTP {status}: {detail}"));
    }
    let access = v
        .get("access_token")
        .and_then(|x| x.as_str())
        .ok_or_else(|| "OpenAI token response is missing access_token.".to_string())?
        .to_string();
    let refresh = v
        .get("refresh_token")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let expires_in = v.get("expires_in").and_then(|x| x.as_i64());
    let claims = v
        .get("id_token")
        .and_then(|x| x.as_str())
        .and_then(decode_jwt_claims)
        .unwrap_or(Value::Null);
    let account = claims
        .get("email")
        .and_then(|x| x.as_str())
        .map(str::to_string);
    let account_id = claims
        .get("https://api.openai.com/auth")
        .and_then(|a| a.get("chatgpt_account_id"))
        .and_then(|x| x.as_str())
        .or_else(|| claims.get("chatgpt_account_id").and_then(|x| x.as_str()))
        .map(str::to_string);
    Ok(OAuthCredential {
        provider_type: "openai_codex".into(),
        method: "openai_codex_oauth".into(),
        access_token: access,
        refresh_token: refresh,
        expires_at: expires_in.map(|s| Utc::now().timestamp() + s),
        account,
        account_id,
    })
}

enum DevicePoll {
    Pending,
    SlowDown,
    Token(String),
    Failed(String),
}

async fn poll_github_device(
    client: &reqwest::Client,
    device_code: &str,
    client_id: &str,
) -> DevicePoll {
    let resp = client
        .post(GITHUB_DEVICE_TOKEN_URL)
        .header("Accept", "application/json")
        .form(&[
            ("client_id", client_id),
            ("device_code", device_code),
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
        ])
        .send()
        .await;
    let resp = match resp {
        Ok(r) => r,
        Err(e) => return DevicePoll::Failed(format!("GitHub token request failed: {e}")),
    };
    let status = resp.status();
    let v: Value = resp.json().await.unwrap_or(Value::Null);
    if let Some(err) = v.get("error").and_then(|x| x.as_str()) {
        return match err {
            "authorization_pending" => DevicePoll::Pending,
            "slow_down" => DevicePoll::SlowDown,
            "expired_token" => {
                DevicePoll::Failed("The GitHub device code expired. Start sign-in again.".into())
            }
            "access_denied" => {
                DevicePoll::Failed("GitHub sign-in was cancelled.".into())
            }
            other => DevicePoll::Failed(format!("GitHub sign-in failed: {other}")),
        };
    }
    if let Some(tok) = v.get("access_token").and_then(|x| x.as_str()) {
        if !tok.is_empty() {
            return DevicePoll::Token(tok.to_string());
        }
    }
    if !status.is_success() {
        return DevicePoll::Failed(format!("GitHub token HTTP {status}: {v}"));
    }
    DevicePoll::Pending
}

async fn exchange_copilot_token(
    client: &reqwest::Client,
    github_token: &str,
) -> Result<(String, Option<i64>), String> {
    let resp = client
        .get(COPILOT_TOKEN_URL)
        .header("Authorization", format!("Bearer {github_token}"))
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("GitHub Copilot token request failed: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "GitHub Copilot token HTTP {status}: {}",
            text.chars().take(240).collect::<String>()
        ));
    }
    let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    let token = v
        .get("token")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "GitHub Copilot token response is missing token.".to_string())?
        .to_string();
    let expires_at = v.get("expires_at").and_then(|x| {
        x.as_i64()
            .or_else(|| x.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
    });
    Ok((token, expires_at))
}

async fn fetch_github_login(client: &reqwest::Client, github_token: &str) -> Option<String> {
    let resp = client
        .get("https://api.github.com/user")
        .header("Authorization", format!("Bearer {github_token}"))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let v: Value = resp.json().await.ok()?;
    v.get("login").and_then(|x| x.as_str()).map(str::to_string)
}

async fn finalize_copilot_credential(
    client: &reqwest::Client,
    github_token: &str,
) -> Result<OAuthCredential, String> {
    let (token, expires_at) = exchange_copilot_token(client, github_token).await?;
    let account = fetch_github_login(client, github_token).await;
    Ok(OAuthCredential {
        provider_type: "github_copilot".into(),
        method: "github_copilot_oauth".into(),
        access_token: token,
        refresh_token: Some(github_token.to_string()),
        expires_at,
        account,
        account_id: None,
    })
}

// ── Refresh / resolution ────────────────────────────────────────────────────

pub async fn refresh_credential(cred: &mut OAuthCredential) -> Result<(), String> {
    let client = http_client();
    match cred.method.as_str() {
        "anthropic_oauth" => {
            let rt = cred
                .refresh_token
                .clone()
                .ok_or_else(|| "Anthropic credential has no refresh token.".to_string())?;
            let body = json!({
                "grant_type": "refresh_token",
                "refresh_token": rt,
                "client_id": ANTHROPIC_CLIENT_ID,
            });
            let resp = client
                .post(ANTHROPIC_TOKEN_URL)
                .header("Accept", "application/json")
                .json(&body)
                .send()
                .await
                .map_err(|e| format!("Anthropic refresh failed: {e}"))?;
            let status = resp.status();
            let v: Value = resp.json().await.unwrap_or(Value::Null);
            if !status.is_success() {
                return Err(format!("Anthropic refresh HTTP {status}: {v}"));
            }
            cred.access_token = v
                .get("access_token")
                .and_then(|x| x.as_str())
                .ok_or_else(|| "Anthropic refresh is missing access_token.".to_string())?
                .to_string();
            if let Some(rt) = v
                .get("refresh_token")
                .and_then(|x| x.as_str())
                .filter(|s| !s.is_empty())
            {
                cred.refresh_token = Some(rt.to_string());
            }
            if let Some(exp) = v.get("expires_in").and_then(|x| x.as_i64()) {
                cred.expires_at = Some(Utc::now().timestamp() + exp);
            }
            Ok(())
        }
        "openai_codex_oauth" => {
            let rt = cred
                .refresh_token
                .clone()
                .ok_or_else(|| "Codex credential has no refresh token.".to_string())?;
            let resp = client
                .post(CODEX_TOKEN_URL)
                .header("Accept", "application/json")
                .form(&[
                    ("grant_type", "refresh_token"),
                    ("refresh_token", rt.as_str()),
                    ("client_id", CODEX_CLIENT_ID),
                    ("scope", CODEX_SCOPE),
                ])
                .send()
                .await
                .map_err(|e| format!("Codex refresh failed: {e}"))?;
            let status = resp.status();
            let v: Value = resp.json().await.unwrap_or(Value::Null);
            if !status.is_success() {
                return Err(format!("Codex refresh HTTP {status}: {v}"));
            }
            cred.access_token = v
                .get("access_token")
                .and_then(|x| x.as_str())
                .ok_or_else(|| "Codex refresh is missing access_token.".to_string())?
                .to_string();
            if let Some(rt) = v
                .get("refresh_token")
                .and_then(|x| x.as_str())
                .filter(|s| !s.is_empty())
            {
                cred.refresh_token = Some(rt.to_string());
            }
            if let Some(exp) = v.get("expires_in").and_then(|x| x.as_i64()) {
                cred.expires_at = Some(Utc::now().timestamp() + exp);
            }
            if let Some(claims) = v
                .get("id_token")
                .and_then(|x| x.as_str())
                .and_then(decode_jwt_claims)
            {
                if let Some(email) = claims.get("email").and_then(|x| x.as_str()) {
                    cred.account = Some(email.to_string());
                }
                if let Some(acc) = claims
                    .get("https://api.openai.com/auth")
                    .and_then(|a| a.get("chatgpt_account_id"))
                    .and_then(|x| x.as_str())
                {
                    cred.account_id = Some(acc.to_string());
                }
            }
            Ok(())
        }
        "github_copilot_oauth" => {
            let gh = cred
                .refresh_token
                .clone()
                .ok_or_else(|| "GitHub Copilot credential has no GitHub token.".to_string())?;
            let (token, expires_at) = exchange_copilot_token(&client, &gh).await?;
            cred.access_token = token;
            if expires_at.is_some() {
                cred.expires_at = expires_at;
            }
            Ok(())
        }
        "opencode_oauth" => {
            let rt = cred
                .refresh_token
                .clone()
                .ok_or_else(|| "OpenCode credential has no refresh token.".to_string())?;
            let resp = client
                .post(OPENCODE_DEVICE_TOKEN_URL)
                .header("Accept", "application/json")
                .header("User-Agent", format!("opencode/{}", env!("CARGO_PKG_VERSION")))
                .json(&serde_json::json!({
                    "grant_type": "refresh_token",
                    "refresh_token": rt,
                    "client_id": OPENCODE_CLIENT_ID,
                }))
                .send()
                .await
                .map_err(|e| format!("OpenCode token refresh failed: {e}"))?;
            let status = resp.status();
            let v: Value = resp.json().await.unwrap_or(Value::Null);
            if !status.is_success() {
                return Err(format!("OpenCode token refresh failed (HTTP {status}): {v}"));
            }
            let access = v
                .get("access_token")
                .and_then(|x| x.as_str())
                .ok_or_else(|| "OpenCode token refresh returned no access_token.".to_string())?;
            cred.access_token = access.to_string();
            if let Some(new_rt) = v.get("refresh_token").and_then(|x| x.as_str()) {
                cred.refresh_token = Some(new_rt.to_string());
            }
            if let Some(exp) = v.get("expires_in").and_then(|x| x.as_i64()) {
                cred.expires_at = Some(Utc::now().timestamp() + exp);
            }
            if let Some(org_id) = v.get("org_id").and_then(|x| x.as_str()) {
                cred.account_id = Some(org_id.to_string());
            }
            Ok(())
        }
        other => Err(format!("Token refresh is not supported for method '{other}'.")),
    }
}

enum OAuthTarget {
    Backend(String),
    Group(String),
}

async fn resolve_oauth_from(
    state: &AppState,
    enc: &str,
    target: OAuthTarget,
) -> Option<OAuthCredential> {
    let mut cred = decrypt_credential(&state.master_key, enc)?;
    if cred.needs_refresh() && cred.refresh_token.is_some() {
        if refresh_credential(&mut cred).await.is_ok() {
            if let Ok(new_enc) = encrypt_credential(&state.master_key, &cred) {
                let exp = expiry_iso(&cred);
                let (sql, id) = match &target {
                    OAuthTarget::Backend(id) => (
                        "UPDATE ai_backend_configs SET oauth_json_encrypted = ?, oauth_expires_at = ?, oauth_account = ? WHERE id = ?",
                        id.clone(),
                    ),
                    OAuthTarget::Group(id) => (
                        "UPDATE ai_provider_groups SET oauth_json_encrypted = ?, oauth_expires_at = ?, oauth_account = ? WHERE id = ?",
                        id.clone(),
                    ),
                };
                let _ = sqlx::query(sql)
                    .bind(&new_enc)
                    .bind(&exp)
                    .bind(&cred.account)
                    .bind(&id)
                    .execute(state.db.pool())
                    .await;
            }
        }
    }
    Some(cred)
}

/// Resolves (and refreshes when expired) the stored OAuth credential for a
/// `ai_backend_configs` row. Group children inherit the group credential.
pub async fn resolve_backend_oauth(state: &AppState, row: &SqliteRow) -> Option<OAuthCredential> {
    let row_id: String = row.try_get("id").ok()?;
    let row_enc: Option<String> = row.try_get("oauth_json_encrypted").ok().flatten();
    if let Some(enc) = row_enc.filter(|s| !s.is_empty()) {
        return resolve_oauth_from(state, &enc, OAuthTarget::Backend(row_id)).await;
    }
    let group_id: Option<String> = row.try_get("group_id").ok().flatten();
    if let Some(gid) = group_id.filter(|s| !s.is_empty()) {
        let grow = sqlx::query("SELECT oauth_json_encrypted FROM ai_provider_groups WHERE id = ?")
            .bind(&gid)
            .fetch_optional(state.db.pool())
            .await
            .ok()
            .flatten()?;
        let enc: Option<String> = grow.try_get("oauth_json_encrypted").ok().flatten();
        if let Some(enc) = enc.filter(|s| !s.is_empty()) {
            return resolve_oauth_from(state, &enc, OAuthTarget::Group(gid)).await;
        }
    }
    None
}

/// Resolves a `ai_provider_groups` row credential.
pub async fn resolve_group_oauth(state: &AppState, row: &SqliteRow) -> Option<OAuthCredential> {
    let gid: String = row.try_get("id").ok()?;
    let enc: Option<String> = row.try_get("oauth_json_encrypted").ok().flatten();
    let enc = enc.filter(|s| !s.is_empty())?;
    resolve_oauth_from(state, &enc, OAuthTarget::Group(gid)).await
}

/// Returns the completed credential for a saved upsert attempt (errors when
/// the attempt is unknown, pending or failed).
pub async fn consume_attempt_credential(
    attempt_id: &str,
    expected_provider_type: &str,
) -> Result<OAuthCredential, AppError> {
    let map = attempts().lock().await;
    let Some(a) = map.get(attempt_id) else {
        return Err(AppError::bad_request(
            "OAuth sign-in session not found or expired. Start sign-in again.",
        ));
    };
    match a.status.as_str() {
        "complete" => {
            let cred = a
                .credential
                .clone()
                .ok_or_else(|| AppError::bad_request("OAuth sign-in did not return a credential."))?;
            if cred.provider_type != expected_provider_type {
                return Err(AppError::bad_request(
                    "OAuth sign-in was started for a different provider. Sign in again.",
                ));
            }
            Ok(cred)
        }
        "failed" => Err(AppError::bad_request(
            a.message
                .clone()
                .unwrap_or_else(|| "OAuth sign-in failed.".into()),
        )),
        _ => Err(AppError::bad_request(
            "OAuth sign-in is not complete yet. Finish signing in first.",
        )),
    }
}

/// Best-effort lookup used by draft live-test / model discovery.
pub async fn attempt_credential(
    attempt_id: &str,
    expected_provider_type: Option<&str>,
) -> Option<OAuthCredential> {
    let map = attempts().lock().await;
    let a = map.get(attempt_id)?;
    if a.status != "complete" {
        return None;
    }
    let cred = a.credential.clone()?;
    if let Some(expected) = expected_provider_type {
        if cred.provider_type != expected {
            return None;
        }
    }
    Some(cred)
}

#[cfg(test)]
pub(crate) async fn insert_test_attempt(provider_type: &str, cred: OAuthCredential) -> String {
    let id = new_uuid_v7();
    let attempt = Attempt {
        provider_type: provider_type.to_string(),
        target: provider_type.to_string(),
        mode: "code".into(),
        status: "complete".into(),
        message: None,
        instructions: String::new(),
        url: String::new(),
        user_code: None,
        interval_ms: 0,
        paste: false,
        created_at: Instant::now(),
        credential: Some(cred),
        code_verifier: None,
        oauth_state: None,
        redirect_uri: None,
        device_code: None,
        client_id: None,
    };
    attempts().lock().await.insert(id.clone(), attempt);
    id
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    #[test]
    fn pkce_matches_rfc7636_vector() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        assert_eq!(pkce_challenge(verifier), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }

    #[test]
    fn parses_pasted_code_shapes() {
        assert_eq!(
            parse_code_input("abc123#state456"),
            ("abc123".to_string(), Some("state456".to_string()))
        );
        assert_eq!(
            parse_code_input("http://localhost:1455/auth/callback?code=xyz&state=st"),
            ("xyz".to_string(), Some("st".to_string()))
        );
        assert_eq!(parse_code_input(" raw-code "), ("raw-code".to_string(), None));
    }

    #[test]
    fn normalizes_auth_mode() {
        assert_eq!(normalize_auth_mode(Some("oauth")), "oauth");
        assert_eq!(normalize_auth_mode(Some("OAUTH")), "oauth");
        assert_eq!(normalize_auth_mode(Some("api_key")), "api_key");
        assert_eq!(normalize_auth_mode(None), "api_key");
    }

    async fn app_with_db() -> (Router<()>, vcore_db::DbPool) {
        let db = vcore_db::DbPool::open_in_memory().await.unwrap();
        let mut cfg = vcore_core::AppConfig::from_env();
        let data_dir = std::env::temp_dir().join(format!("vcore-oauth-test-{}", new_uuid_v7()));
        cfg.data_dir = data_dir.clone();
        cfg.db_path = data_dir.join("cowork.db");
        (
            crate::build_router(crate::AppState::new(db.clone(), cfg)),
            db,
        )
    }

    async fn send_json(app: &Router<()>, method: &str, uri: &str, body: Option<Value>) -> (u16, Value) {
        let mut builder = Request::builder().method(method).uri(uri);
        let req = if let Some(b) = body {
            builder = builder.header("content-type", "application/json");
            builder.body(Body::from(b.to_string())).unwrap()
        } else {
            builder.body(Body::empty()).unwrap()
        };
        let res = app.clone().oneshot(req).await.unwrap();
        let status = res.status().as_u16();
        let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        let v: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, v)
    }

    #[tokio::test]
    async fn oauth_backend_save_copy_clear_and_token_injection() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let seen = std::sync::Arc::new(tokio::sync::Mutex::new(String::new()));
        let seen_for_route = seen.clone();
        let mock = Router::new().route(
            "/chat/completions",
            post(move |headers: axum::http::HeaderMap| {
                let seen = seen_for_route.clone();
                async move {
                    let auth = headers
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    *seen.lock().await = auth;
                    (
                        [("content-type", "text/event-stream")],
                        "data: {\"choices\":[{\"delta\":{\"content\":\"OK\"}}]}\n\ndata: [DONE]\n\n",
                    )
                }
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });

        let (app, db) = app_with_db().await;

        // 1) OAuth mode without a completed attempt is rejected.
        let (status, _) = send_json(
            &app,
            "POST",
            "/api/ai-cowork/providers",
            Some(json!({
                "name": "Copilot OAuth", "providerType": "github_copilot", "apiType": "chat-completions",
                "baseUrl": base, "modelId": "gpt-4o", "authMode": "oauth"
            })),
        )
        .await;
        assert_eq!(status, 400);

        // 2) Saving with a completed attempt stores the credential encrypted.
        let cred = OAuthCredential {
            provider_type: "github_copilot".into(),
            method: "github_copilot_oauth".into(),
            access_token: "gho_test_token_123".into(),
            refresh_token: Some("gh_refresh_456".into()),
            expires_at: Some(Utc::now().timestamp() + 3600),
            account: Some("octocat".into()),
            account_id: None,
        };
        let attempt_id = insert_test_attempt("github_copilot", cred).await;
        let (status, created) = send_json(
            &app,
            "POST",
            "/api/ai-cowork/providers",
            Some(json!({
                "name": "Copilot OAuth", "providerType": "github_copilot", "apiType": "chat-completions",
                "baseUrl": base, "modelId": "gpt-4o", "authMode": "oauth", "oauthAttemptId": attempt_id
            })),
        )
        .await;
        assert_eq!(status, 200, "create failed: {created}");
        assert_eq!(created["authMode"], "oauth", "created: {created}");
        assert_eq!(created["hasOAuth"], true, "created: {created}");
        assert_eq!(created["oauthAccount"], "octocat", "created: {created}");
        let id = created["id"].as_str().unwrap().to_string();

        let (raw,): (Option<String>,) =
            sqlx::query_as("SELECT oauth_json_encrypted FROM ai_backend_configs WHERE id = ?")
                .bind(&id)
                .fetch_one(db.pool())
                .await
                .unwrap();
        let raw = raw.unwrap_or_default();
        assert!(!raw.is_empty());
        assert!(!raw.contains("gho_test_token_123"));

        // 3) Testing the backend resolves the OAuth access token as Bearer.
        let (status, test_res) =
            send_json(&app, "POST", &format!("/api/ai-cowork/providers/{id}/test"), None).await;
        assert_eq!(status, 200, "test endpoint failed: {test_res}");
        assert_eq!(test_res["ok"], true, "test result: {test_res}");
        assert_eq!(*seen.lock().await, "Bearer gho_test_token_123");

        // 4) Duplicating copies the sealed OAuth credential.
        let (status, dup) = send_json(
            &app,
            "POST",
            "/api/ai-cowork/providers",
            Some(json!({
                "name": "Copilot Copy", "providerType": "github_copilot", "apiType": "chat-completions",
                "baseUrl": base, "modelId": "gpt-4o", "authMode": "oauth", "copySecretsFrom": id
            })),
        )
        .await;
        assert_eq!(status, 200, "duplicate failed: {dup}");
        assert_eq!(dup["hasOAuth"], true);
        assert_eq!(dup["oauthAccount"], "octocat");

        // 5) Clearing OAuth while staying on oauth mode is rejected; switching to api_key works.
        let (status, _) = send_json(
            &app,
            "PATCH",
            &format!("/api/ai-cowork/providers/{id}"),
            Some(json!({ "authMode": "oauth", "clearOAuth": true })),
        )
        .await;
        assert_eq!(status, 400);
        let (status, updated) = send_json(
            &app,
            "PATCH",
            &format!("/api/ai-cowork/providers/{id}"),
            Some(json!({ "authMode": "api_key", "clearOAuth": true })),
        )
        .await;
        assert_eq!(status, 200, "update failed: {updated}");
        assert_eq!(updated["authMode"], "api_key");
        assert_eq!(updated["hasOAuth"], false);

        // 6) Provider groups can save OAuth too and propagate auth_mode to child models.
        let cred2 = OAuthCredential {
            provider_type: "github_copilot".into(),
            method: "github_copilot_oauth".into(),
            access_token: "gho_group_token".into(),
            refresh_token: None,
            expires_at: Some(Utc::now().timestamp() + 3600),
            account: Some("octocat".into()),
            account_id: None,
        };
        let attempt2 = insert_test_attempt("github_copilot", cred2).await;
        let (status, group) = send_json(
            &app,
            "POST",
            "/api/ai-cowork/provider-groups",
            Some(json!({
                "name": "Copilot Group", "providerType": "github_copilot", "apiType": "chat-completions",
                "baseUrl": base, "authMode": "oauth", "oauthAttemptId": attempt2,
                "models": [{ "id": "gpt-4o" }]
            })),
        )
        .await;
        assert_eq!(status, 200, "group create failed: {group}");
        assert_eq!(group["authMode"], "oauth");
        assert_eq!(group["hasOAuth"], true);
        let (_, providers) = send_json(&app, "GET", "/api/ai-cowork/providers", None).await;
        let child = providers
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["groupId"] == group["id"])
            .cloned()
            .unwrap_or(Value::Null);
        assert_eq!(child["authMode"], "oauth", "child: {child}");

        server.abort();
    }
}
