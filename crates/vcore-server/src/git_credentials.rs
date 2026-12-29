//! Git credentials for shell commands + per-user GitHub/GitLab account.
//!
//! Port of DPCORE's `git-binding` / `git-credential-helper` / `git-machine-login`
//! concept to the Rust desktop server:
//!
//! * the repository's own `.git/config` stores the choice (`credential.helper`
//!   or `core.sshCommand`); default is the machine's own credential chain;
//! * an HTTPS-token binding serves the token from process memory via a loopback
//!   endpoint that a tiny generated launcher invokes;
//! * "Sign in on this machine" writes git's own `store` credential file.

use axum::{
    extract::{Path as AxumPath, Query, State},
    http::HeaderMap,
    routing::{get, post},
    Json, Router,
};
use chrono::Utc;
use rand::RngCore;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use crate::{AppError, AppState};

const HELPER_MARK: &str = vcore_git::HELPER_MARK;
const ENDPOINT_VERSION: u32 = 1;

// GitHub OAuth App used by VCORE Cowork for the Source Control device flow.
// Client IDs are public for device flow (no client secret is used). Override
// with GITHUB_OAUTH_CLIENT_ID; an explicitly empty value disables OAuth.
const DEFAULT_GITHUB_OAUTH_CLIENT_ID: &str = "Ov23linaxvmPF6LPlQCi";
const DEFAULT_GITHUB_OAUTH_SCOPE: &str = "repo delete_repo";
const GITHUB_DEVICE_CODE_URL: &str = "https://github.com/login/device/code";
const GITHUB_DEVICE_TOKEN_URL: &str = "https://github.com/login/oauth/access_token";
const GITHUB_VERIFICATION_URI: &str = "https://github.com/login/device";

#[derive(Debug, Clone)]
struct HelperRuntime {
    endpoint_path: PathBuf,
    command: String,
    secret: String,
    url: String,
}

#[derive(Debug, Clone)]
struct CredentialGrant {
    host: String,
    path: String,
    username: String,
    password: String,
}

fn helper_slot() -> &'static Mutex<Option<HelperRuntime>> {
    static SLOT: OnceLock<Mutex<Option<HelperRuntime>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

fn grants() -> &'static Mutex<HashMap<PathBuf, CredentialGrant>> {
    static MAP: OnceLock<Mutex<HashMap<PathBuf, CredentialGrant>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn bad(e: impl std::fmt::Display) -> AppError {
    AppError::bad_request(e.to_string())
}

fn github_oauth_client_id() -> Option<String> {
    match std::env::var("GITHUB_OAUTH_CLIENT_ID") {
        Ok(value) => {
            let value = value.trim().to_string();
            if value.is_empty() { None } else { Some(value) }
        }
        Err(_) => Some(DEFAULT_GITHUB_OAUTH_CLIENT_ID.to_string()),
    }
}

fn github_oauth_scope() -> String {
    std::env::var("GITHUB_OAUTH_SCOPE")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| DEFAULT_GITHUB_OAUTH_SCOPE.to_string())
}

fn oauth_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent(format!("vcore-cowork-desktop/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("Could not create HTTP client: {e}"))
}

fn device_flow_error(status: reqwest::StatusCode, body: &str, client_id: &str) -> String {
    if status == reqwest::StatusCode::NOT_FOUND {
        let hint = if client_id.len() == 40
            && client_id.chars().all(|c| c.is_ascii_hexdigit())
        {
            "The configured value looks like a CLIENT SECRET (40 hex characters). This field needs the \"Client ID\" shown above the secrets on the app settings page."
        } else if !client_id.is_empty() && client_id.chars().all(|c| c.is_ascii_digit()) {
            "The configured value looks like an App ID. This field needs the OAuth App \"Client ID\"."
        } else {
            "Check the value is the OAuth App \"Client ID\" (not a secret, not an App ID) and that the app still exists."
        };
        return format!("GitHub does not recognise GITHUB_OAUTH_CLIENT_ID (HTTP 404). {hint}");
    }
    let snippet: String = body.chars().take(200).collect();
    format!("GitHub returned HTTP {status}: {snippet}")
}

fn canonical_root(root: &Path) -> PathBuf {
    std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf())
}

fn set_grant(root: &Path, grant: CredentialGrant) {
    if let Ok(mut map) = grants().lock() {
        map.insert(canonical_root(root), grant);
    }
}

fn clear_grant(root: &Path) {
    if let Ok(mut map) = grants().lock() {
        let key = canonical_root(root);
        map.remove(&key);
        // Also remove any grant nested below this root (defensive).
        let prefix = key.clone();
        map.retain(|k, _| !k.starts_with(&prefix));
    }
}

fn lookup_grant(cwd: &Path) -> Option<CredentialGrant> {
    let canon = std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
    let map = grants().lock().ok()?;
    for ancestor in canon.ancestors() {
        if let Some(grant) = map.get(ancestor) {
            return Some(grant.clone());
        }
    }
    None
}

fn same_repo_path(a: &str, b: &str) -> bool {
    vcore_git::clean_repo_path(a).eq_ignore_ascii_case(&vcore_git::clean_repo_path(b))
}

fn normalize_host(raw: &str) -> String {
    let mut s = raw.trim().to_ascii_lowercase();
    if let Some(rest) = s.strip_prefix("https://").or_else(|| s.strip_prefix("http://")) {
        s = rest.to_string();
    }
    if let Some(rest) = s.strip_prefix("ssh://") {
        s = rest.to_string();
    }
    let s = s.split('/').next().unwrap_or("").trim().to_string();
    let s = s.rsplit_once('@').map(|(_, h)| h).unwrap_or(&s).to_string();
    // Strip :port (but keep bare IPv6-like hosts intact enough for matching).
    if !s.contains('[') {
        if let Some((host, _port)) = s.rsplit_once(':') {
            if !host.is_empty() && _port.chars().all(|c| c.is_ascii_digit()) {
                return host.to_string();
            }
        }
    }
    s
}

fn normalize_provider(raw: &str) -> &'static str {
    let p = raw.trim().to_ascii_lowercase();
    if p == "gitlab" {
        "gitlab"
    } else if p == "bitbucket" {
        "bitbucket"
    } else {
        "github"
    }
}

fn provider_for_host(host: &str) -> &'static str {
    let h = host.to_ascii_lowercase();
    if h.contains("gitlab") {
        "gitlab"
    } else if h.contains("bitbucket") {
        "bitbucket"
    } else {
        "github"
    }
}

fn provider_label(provider: &str) -> &'static str {
    match provider {
        "gitlab" => "GitLab",
        "bitbucket" => "Bitbucket",
        _ => "GitHub",
    }
}

fn default_host(provider: &str) -> &'static str {
    match provider {
        "gitlab" => "gitlab.com",
        "bitbucket" => "bitbucket.org",
        _ => "github.com",
    }
}

fn grant_username(provider: &str) -> &'static str {
    match provider {
        "gitlab" => "oauth2",
        "bitbucket" => "x-token-auth",
        _ => "x-access-token",
    }
}

// ---------------------------------------------------------------------------
// Credential helper installation + CLI
// ---------------------------------------------------------------------------

/// Install/rotate the helper endpoint at server boot so a bound repository
/// fails loudly (instead of falling back to another machine account) after a
/// restart, until Source Control refreshes its in-memory grant.
pub async fn init_helper(state: &AppState) {
    let _ = ensure_helper(state).await;
}

async fn ensure_helper(state: &AppState) -> Result<HelperRuntime, String> {
    if let Some(rt) = helper_slot()
        .lock()
        .ok()
        .and_then(|g| g.clone())
    {
        if !rt.endpoint_path.exists() {
            let _ = write_endpoint_file(&rt.endpoint_path, &rt.url, &rt.secret);
        }
        return Ok(rt);
    }
    let (port, data_dir) = {
        let cfg = state.config.read().await;
        (cfg.port, cfg.data_dir.clone())
    };
    let dir = data_dir.join("git-credential");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create credential helper folder: {e}"))?;
    let helper_path = dir.join("git-credential-vcore");
    let endpoint_path = dir.join("git-credential-endpoint.json");
    let launcher = dir.join(if cfg!(windows) {
        "git-credential-vcore.cmd"
    } else {
        "git-credential-vcore.sh"
    });

    let exe = std::env::current_exe().map_err(|e| format!("Could not locate VCORE executable: {e}"))?;
    let exe_str = exe.to_string_lossy();
    if exe_str.contains('"') {
        return Err("The VCORE executable path contains a quote, which cannot be used in a git credential launcher.".to_string());
    }
    let endpoint_str = endpoint_path.to_string_lossy();
    if endpoint_str.contains('"') {
        return Err("The VCORE data path contains a quote, which cannot be used in a git credential launcher.".to_string());
    }

    let mut secret_bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut secret_bytes);
    let secret = hex::encode(secret_bytes);
    let url = format!("http://127.0.0.1:{port}/api/git/credential");
    write_endpoint_file(&endpoint_path, &url, &secret)
        .map_err(|e| format!("Could not write credential helper endpoint: {e}"))?;

    let launcher_body = if cfg!(windows) {
        format!(
            "@echo off\r\nrem generated by VCORE - answers git credential requests for a bound repository\r\n\"{}\" --git-credential \"{}\" %*\r\n",
            exe_str, endpoint_str
        )
    } else {
        format!(
            "#!/bin/sh\n# generated by VCORE - answers git credential requests for a bound repository\nexec \"{}\" --git-credential \"{}\" \"$@\"\n",
            exe_str, endpoint_str
        )
    };
    std::fs::write(&launcher, launcher_body)
        .map_err(|e| format!("Could not write credential helper launcher: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o700));
    }
    // Keep the launcher path human-readable (the helper runner is this exe).
    let _ = helper_path;

    let command = format!("!\"{}\"", launcher.to_string_lossy());
    let rt = HelperRuntime {
        endpoint_path,
        command,
        secret,
        url,
    };
    if let Ok(mut slot) = helper_slot().lock() {
        *slot = Some(rt.clone());
    }
    Ok(rt)
}

fn write_endpoint_file(path: &Path, url: &str, secret: &str) -> std::io::Result<()> {
    let body = json!({
        "version": ENDPOINT_VERSION,
        "url": url,
        "secret": secret,
    })
    .to_string();
    std::fs::write(path, format!("{body}\n"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// Entry point used by the desktop / server `main` when git invokes our helper.
/// Returns `Some(exit_code)` when argv starts with `--git-credential`.
pub fn run_helper_cli(args: &[String]) -> Option<i32> {
    let flag_pos = args.iter().position(|a| a == "--git-credential")?;
    let endpoint_path = args.get(flag_pos + 1)?.clone();
    let operation = args.get(flag_pos + 2).map(String::as_str).unwrap_or("");
    if operation != "get" {
        return Some(0);
    }
    let mut query = String::new();
    let _ = std::io::stdin().take(128 * 1024).read_to_string(&mut query);
    let body = match helper_get_response(&endpoint_path, &query) {
        Some(answer) => answer,
        None => return Some(delegate_to_system_credentials(&query)),
    };
    let mode = body.get("mode").and_then(Value::as_str).unwrap_or("");
    if mode == "managed" {
        let user = body.get("username").and_then(Value::as_str).unwrap_or("");
        let pass = body.get("password").and_then(Value::as_str).unwrap_or("");
        if !user.is_empty() && !pass.is_empty() {
            print!("username={user}\npassword={pass}\n\n");
            let _ = std::io::stdout().flush();
            return Some(0);
        }
    }
    if mode == "system" {
        return Some(delegate_to_system_credentials(&query));
    }
    if mode == "none" {
        let reason = body
            .get("reason")
            .and_then(Value::as_str)
            .unwrap_or("no credential available for this repository");
        eprintln!("vcore: {reason}");
        return Some(0);
    }
    // Malformed answer: falling back to the machine matches the helper's
    // legacy behaviour and keeps git usable if the app was upgraded mid-run.
    Some(delegate_to_system_credentials(&query))
}

fn helper_get_response(endpoint_path: &str, query: &str) -> Option<Value> {
    let text = std::fs::read_to_string(endpoint_path).ok()?;
    let endpoint: Value = serde_json::from_str(&text).ok()?;
    if endpoint.get("version").and_then(Value::as_u64) != Some(ENDPOINT_VERSION as u64) {
        return None;
    }
    let url = endpoint.get("url").and_then(Value::as_str)?.trim();
    let secret = endpoint.get("secret").and_then(Value::as_str)?.trim();
    if url.is_empty() || secret.is_empty() {
        return None;
    }
    let rest = url.strip_prefix("http://")?;
    let (authority, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) => (h, p.parse::<u16>().ok()?),
        None => (authority, 80u16),
    };
    let addr: SocketAddr = format!("{host}:{port}").parse().ok()?;
    let cwd = std::env::current_dir().ok()?.to_string_lossy().to_string();
    let payload = json!({ "cwd": cwd, "query": query }).to_string();
    let request = format!(
        "POST {path} HTTP/1.1\r\nHost: {authority}\r\nAuthorization: Bearer {secret}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        payload.len(),
        payload
    );
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(10)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
    stream.write_all(request.as_bytes()).ok()?;
    let (status, body) = read_http_response(&mut stream)?;
    if status != 200 {
        return None;
    }
    serde_json::from_str(&body).ok()
}

fn read_http_response(stream: &mut TcpStream) -> Option<(u16, String)> {
    let mut buf: Vec<u8> = Vec::new();
    let mut tmp = [0u8; 4096];
    let header_end;
    loop {
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = pos + 4;
            break;
        }
        if buf.len() > 128 * 1024 {
            return None;
        }
        let n = stream.read(&mut tmp).ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&tmp[..n]);
    }
    let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = head.lines();
    let status_line = lines.next()?;
    let status: u16 = status_line.split_whitespace().nth(1)?.parse().ok()?;
    let mut content_length: Option<usize> = None;
    let mut chunked = false;
    for line in lines {
        let Some((k, v)) = line.split_once(':') else {
            continue;
        };
        match k.trim().to_ascii_lowercase().as_str() {
            "content-length" => content_length = v.trim().parse().ok(),
            "transfer-encoding" if v.to_ascii_lowercase().contains("chunked") => chunked = true,
            _ => {}
        }
    }
    let mut body = buf[header_end..].to_vec();
    if let Some(len) = content_length {
        while body.len() < len {
            let n = stream.read(&mut tmp).ok()?;
            if n == 0 {
                break;
            }
            body.extend_from_slice(&tmp[..n]);
        }
        body.truncate(len);
        return Some((status, String::from_utf8_lossy(&body).to_string()));
    }
    if chunked {
        while !body.windows(5).any(|w| w == b"0\r\n\r\n") {
            let n = stream.read(&mut tmp).ok()?;
            if n == 0 {
                break;
            }
            body.extend_from_slice(&tmp[..n]);
            if body.len() > 1024 * 1024 {
                return None;
            }
        }
        return Some((status, decode_chunked(&body)?));
    }
    let mut extra = Vec::new();
    let _ = stream.read_to_end(&mut extra);
    body.extend_from_slice(&extra);
    Some((status, String::from_utf8_lossy(&body).to_string()))
}

fn decode_chunked(input: &[u8]) -> Option<String> {
    let mut rest = input;
    let mut out: Vec<u8> = Vec::new();
    loop {
        let line_end = rest.windows(2).position(|w| w == b"\r\n")?;
        let size_line = std::str::from_utf8(&rest[..line_end]).ok()?;
        let size_text = size_line.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_text, 16).ok()?;
        rest = &rest[line_end + 2..];
        if size == 0 {
            break;
        }
        if rest.len() < size + 2 {
            return None;
        }
        out.extend_from_slice(&rest[..size]);
        rest = &rest[size + 2..];
    }
    Some(String::from_utf8_lossy(&out).to_string())
}

fn delegate_to_system_credentials(query: &str) -> i32 {
    let mut cmd = std::process::Command::new("git");
    cmd.args(["credential", "fill"])
        .current_dir(std::env::temp_dir())
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::inherit())
        .stderr(std::process::Stdio::null());
    for (key, _) in std::env::vars_os() {
        let name = key.to_string_lossy();
        if name.starts_with("GIT_CONFIG_")
            || name == "GIT_DIR"
            || name == "GIT_WORK_TREE"
            || name == "GIT_ASKPASS"
            || name == "SSH_ASKPASS"
        {
            cmd.env_remove(key);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(vcore_core::CREATE_NO_WINDOW);
    }
    let Ok(mut child) = cmd.spawn() else {
        return 0;
    };
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(query.as_bytes());
    }
    let _ = child.wait();
    0
}

// ---------------------------------------------------------------------------
// Per-user saved git account (GitHub / GitLab)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct CredentialMeta {
    provider: String,
    host: String,
    username: Option<String>,
    default_owner: Option<String>,
    default_repo: Option<String>,
    updated_at: String,
}

async fn load_credential_row(state: &AppState, user_id: &str) -> Result<Option<(CredentialMeta, String)>, AppError> {
    let row: Option<(String, Option<String>, Option<String>, String, String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT provider, host, username, pat_encrypted, updated_at, default_owner, default_repo FROM cowork_git_credentials WHERE user_id = ?",
    )
    .bind(user_id)
    .fetch_optional(state.db.pool())
    .await?;
    let Some((provider, host, username, sealed, updated_at, default_owner, default_repo)) = row else {
        return Ok(None);
    };
    let provider = normalize_provider(&provider).to_string();
    let host = host
        .map(|h| normalize_host(&h))
        .filter(|h| !h.is_empty())
        .unwrap_or_else(|| default_host(&provider).to_string());
    let token_bytes = vcore_core::crypto::open(&state.master_key, &sealed)
        .map_err(|e| AppError::internal(format!("Could not decrypt git credential: {e}")))?;
    let token = String::from_utf8(token_bytes)
        .map_err(|e| AppError::internal(format!("Invalid git credential: {e}")))?;
    Ok(Some((
        CredentialMeta {
            provider,
            host,
            username,
            default_owner,
            default_repo,
            updated_at,
        },
        token,
    )))
}

fn credential_dto(meta: &CredentialMeta) -> Value {
    json!({
        "provider": meta.provider,
        "host": meta.host,
        "username": meta.username,
        "defaultOwner": meta.default_owner,
        "defaultRepo": meta.default_repo,
        "hasToken": true,
        "updatedAt": meta.updated_at,
    })
}

async fn fetch_account_login(provider: &str, host: &str, token: &str) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .user_agent("vcore-cowork-desktop/0.1")
        .build()
        .map_err(|e| format!("Could not create HTTP client: {e}"))?;
    if provider == "gitlab" {
        let url = format!("https://{host}/api/v4/user");
        let res = client
            .get(&url)
            .header("PRIVATE-TOKEN", token)
            .header("Authorization", format!("Bearer {token}"))
            .send()
            .await
            .map_err(|e| format!("Could not reach GitLab at {host}: {e}"))?;
        let status = res.status();
        if !status.is_success() {
            return Err(if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
                "GitLab rejected this token. Check that it is valid and has repository access.".to_string()
            } else {
                format!("GitLab at {host} returned HTTP {}.", status.as_u16())
            });
        }
        let body: Value = res
            .json()
            .await
            .map_err(|e| format!("GitLab returned an invalid response: {e}"))?;
        let login = body
            .get("username")
            .or_else(|| body.get("login"))
            .or_else(|| body.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if login.is_empty() {
            return Err("GitLab did not return an account username for this token.".to_string());
        }
        return Ok(login);
    }
    if provider == "bitbucket" {
        let api_host = if host == "bitbucket.org" || host.ends_with(".bitbucket.org") {
            "api.bitbucket.org".to_string()
        } else {
            host.to_string()
        };
        let url = if api_host == "api.bitbucket.org" {
            "https://api.bitbucket.org/2.0/user".to_string()
        } else {
            format!("https://{api_host}/rest/api/1.0/users?limit=1")
        };
        let res = client
            .get(&url)
            .header("Authorization", format!("Bearer {token}"))
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|e| format!("Could not reach Bitbucket at {host}: {e}"))?;
        let status = res.status();
        if !status.is_success() {
            // Bitbucket repository/workspace access tokens are often scoped so
            // they cannot read /2.0/user. They still authenticate git HTTPS and
            // repository APIs, so keep the token with the git username instead
            // of refusing to save it.
            if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
                return Ok("x-token-auth".to_string());
            }
            return Err(format!("Bitbucket at {host} returned HTTP {}.", status.as_u16()));
        }
        let body: Value = res
            .json()
            .await
            .map_err(|e| format!("Bitbucket returned an invalid response: {e}"))?;
        let login = body
            .get("username")
            .or_else(|| body.get("nickname"))
            .or_else(|| body.get("display_name"))
            .or_else(|| body.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if login.is_empty() {
            return Err("Bitbucket did not return an account username for this token.".to_string());
        }
        return Ok(login);
    }
    let base = if host == "github.com" {
        "https://api.github.com".to_string()
    } else {
        format!("https://{host}/api/v3")
    };
    let url = format!("{base}/user");
    let res = client
        .get(&url)
        .header("Authorization", format!("Bearer {token}"))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub at {host}: {e}"))?;
    let status = res.status();
    if !status.is_success() {
        return Err(if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            "GitHub rejected this token. Check that it is valid and has repository access.".to_string()
        } else {
            format!("GitHub at {host} returned HTTP {}.", status.as_u16())
        });
    }
    let body: Value = res
        .json()
        .await
        .map_err(|e| format!("GitHub returned an invalid response: {e}"))?;
    let login = body
        .get("login")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if login.is_empty() {
        return Err("GitHub did not return an account username for this token.".to_string());
    }
    Ok(login)
}

pub(crate) async fn token_for_url(
    state: &AppState,
    user_id: &str,
    url: &str,
) -> Result<Option<String>, AppError> {
    let Some(remote) = vcore_git::parse_git_remote(url) else {
        return Ok(None);
    };
    if remote.kind != "https" {
        return Ok(None);
    }
    let Some((meta, token)) = load_credential_row(state, user_id).await? else {
        return Ok(None);
    };
    if !meta.host.eq_ignore_ascii_case(&remote.host) {
        return Ok(None);
    }
    Ok(Some(token))
}

/// Per-command Git auth for Source Control operations (push/pull/fetch/clone).
/// The saved workspace account is used only when its host matches the remote;
/// otherwise the machine's own credentials answer as before. The token travels
/// in GIT_CONFIG_* env vars (process lifetime only), never in `.git/config`.
pub(crate) async fn auth_env_for_url(
    state: &AppState,
    user_id: &str,
    url: &str,
) -> Result<Vec<(String, String)>, AppError> {
    let Some(remote) = vcore_git::parse_git_remote(url) else {
        return Ok(Vec::new());
    };
    if remote.kind != "https" {
        return Ok(Vec::new());
    }
    let Some((meta, token)) = load_credential_row(state, user_id).await? else {
        return Ok(Vec::new());
    };
    if !meta.host.eq_ignore_ascii_case(&remote.host) {
        return Ok(Vec::new());
    }
    let user = grant_username(&meta.provider);
    use base64::Engine as _;
    let basic = base64::engine::general_purpose::STANDARD.encode(format!("{user}:{token}"));
    Ok(vec![
        ("GIT_CONFIG_COUNT".into(), "1".into()),
        (
            "GIT_CONFIG_KEY_0".into(),
            format!("http.https://{}/.extraheader", remote.host),
        ),
        (
            "GIT_CONFIG_VALUE_0".into(),
            format!("Authorization: Basic {basic}"),
        ),
    ])
}

async fn current_user_id(state: &AppState, headers: &HeaderMap) -> Result<String, AppError> {
    let user = crate::resolve_request_user(state, headers).await?;
    Ok(user.id)
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/ai-cowork/git-credential",
            get(get_git_credential)
                .put(put_git_credential)
                .delete(delete_git_credential),
        )
        .route("/api/ai-cowork/git-oauth/status", get(git_oauth_status))
        .route("/api/ai-cowork/git-oauth/start", post(git_oauth_start))
        .route("/api/ai-cowork/git-oauth/poll", post(git_oauth_poll))
        .route(
            "/api/ai-cowork/threads/:id/sc/git-binding",
            get(sc_git_binding)
                .post(sc_git_binding_apply)
                .delete(sc_git_binding_remove),
        )
        .route(
            "/api/ai-cowork/threads/:id/sc/git-login",
            get(sc_git_login_state)
                .post(sc_git_login)
                .delete(sc_git_logout),
        )
        .route("/api/git/credential", post(git_credential_hook))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveCredentialReq {
    provider: Option<String>,
    host: Option<String>,
    token: Option<String>,
    default_owner: Option<String>,
    default_repo: Option<String>,
}

async fn get_git_credential(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    let user_id = current_user_id(&state, &headers).await?;
    let row = load_credential_row(&state, &user_id).await?;
    Ok(Json(match row {
        Some((meta, _)) => credential_dto(&meta),
        None => Value::Null,
    }))
}

async fn put_git_credential(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<SaveCredentialReq>,
) -> Result<Json<Value>, AppError> {
    let user_id = current_user_id(&state, &headers).await?;
    let existing = load_credential_row(&state, &user_id).await?;
    let token = req.token.unwrap_or_default().trim().to_string();
    if token.contains(['\r', '\n']) {
        return Err(bad("That token contains a line break, which is not a valid credential."));
    }
    let host = normalize_host(req.host.as_deref().unwrap_or(""));
    let provider = match req.provider.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => normalize_provider(p),
        None => match &existing {
            Some((meta, _)) if host.is_empty() || meta.host == host => normalize_provider(&meta.provider),
            _ => provider_for_host(if host.is_empty() { "github.com" } else { &host }),
        },
    };
    let host = if host.is_empty() {
        default_host(provider).to_string()
    } else {
        host
    };
    let (token, login) = if token.is_empty() {
        let Some((meta, existing_token)) = existing.as_ref() else {
            return Err(bad("Enter a personal access token."));
        };
        if !meta.provider.eq_ignore_ascii_case(provider)
            || !meta.host.eq_ignore_ascii_case(&host)
        {
            return Err(bad(
                "Enter a token for the new provider or server URL (a blank token only keeps the existing account).",
            ));
        }
        let login = meta
            .username
            .clone()
            .unwrap_or_else(|| format!("{} user", provider_label(provider)));
        (existing_token.clone(), login)
    } else {
        let login = fetch_account_login(provider, &host, &token)
            .await
            .map_err(bad)?;
        (token, login)
    };
    let default_owner = match req.default_owner {
        Some(value) => Some(value.trim().to_string()).filter(|v| !v.is_empty()),
        None => existing.as_ref().and_then(|(meta, _)| meta.default_owner.clone()),
    };
    let default_repo = match req.default_repo {
        Some(value) => Some(value.trim().to_string()).filter(|v| !v.is_empty()),
        None => existing.as_ref().and_then(|(meta, _)| meta.default_repo.clone()),
    };
    let meta = save_credential_row(
        &state,
        &user_id,
        &provider,
        &host,
        Some(login),
        &token,
        default_owner,
        default_repo,
    )
    .await?;
    Ok(Json(credential_dto(&meta)))
}

#[allow(clippy::too_many_arguments)]
async fn save_credential_row(
    state: &AppState,
    user_id: &str,
    provider: &str,
    host: &str,
    username: Option<String>,
    token: &str,
    default_owner: Option<String>,
    default_repo: Option<String>,
) -> Result<CredentialMeta, AppError> {
    let now = Utc::now().to_rfc3339();
    let sealed = vcore_core::crypto::seal(&state.master_key, token.as_bytes())
        .map_err(|e| AppError::internal(format!("Could not encrypt git credential: {e}")))?;
    let id = vcore_core::new_uuid_v7();
    sqlx::query(
        "INSERT INTO cowork_git_credentials (id, user_id, provider, username, pat_encrypted, created_at, updated_at, host, default_owner, default_repo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           provider = excluded.provider,
           username = excluded.username,
           pat_encrypted = excluded.pat_encrypted,
           updated_at = excluded.updated_at,
           host = excluded.host,
           default_owner = excluded.default_owner,
           default_repo = excluded.default_repo",
    )
    .bind(&id)
    .bind(user_id)
    .bind(provider)
    .bind(&username)
    .bind(&sealed)
    .bind(&now)
    .bind(&now)
    .bind(host)
    .bind(&default_owner)
    .bind(&default_repo)
    .execute(state.db.pool())
    .await?;
    Ok(CredentialMeta {
        provider: provider.to_string(),
        host: host.to_string(),
        username,
        default_owner,
        default_repo,
        updated_at: now,
    })
}

async fn delete_git_credential(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    let user_id = current_user_id(&state, &headers).await?;
    sqlx::query("DELETE FROM cowork_git_credentials WHERE user_id = ?")
        .bind(&user_id)
        .execute(state.db.pool())
        .await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------------------
// GitHub OAuth (device flow) for Source Control
// ---------------------------------------------------------------------------
//
// The OAuth token is stored in the same encrypted per-user row as a personal
// access token, so push/pull/clone, repository binding and machine login all
// resolve it through the existing credential paths. The server never sees the
// user's GitHub password and the token belongs to the user's GitHub account.

async fn git_oauth_status(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    let user_id = current_user_id(&state, &headers).await?;
    let configured = github_oauth_client_id().is_some();
    let Some((meta, token)) = load_credential_row(&state, &user_id).await? else {
        return Ok(Json(json!({
            "configured": configured,
            "connected": false,
            "login": null,
        })));
    };
    if meta.provider != "github" {
        return Ok(Json(json!({
            "configured": configured,
            "connected": false,
            "login": null,
        })));
    }
    match fetch_account_login("github", &meta.host, &token).await {
        Ok(login) => Ok(Json(json!({
            "configured": configured,
            "connected": true,
            "login": login,
        }))),
        Err(_) => Ok(Json(json!({
            "configured": configured,
            "connected": false,
            "login": null,
            "error": "The saved token was rejected by GitHub (expired, revoked, or missing scopes).",
        }))),
    }
}

async fn git_oauth_start(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    let _ = current_user_id(&state, &headers).await?;
    let Some(client_id) = github_oauth_client_id() else {
        return Ok(Json(json!({ "configured": false })));
    };
    let scope = github_oauth_scope();
    let client = oauth_http_client().map_err(bad)?;
    let response = match client
        .post(GITHUB_DEVICE_CODE_URL)
        .header("Accept", "application/json")
        .form(&[("client_id", client_id.as_str()), ("scope", scope.as_str())])
        .send()
        .await
    {
        Ok(response) => response,
        Err(e) => {
            return Ok(Json(json!({
                "configured": true,
                "error": format!("Cannot reach GitHub: {}", e.without_url()),
            })))
        }
    };
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Ok(Json(json!({
            "configured": true,
            "error": device_flow_error(status, &body, &client_id),
        })));
    }
    let data: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
    if let Some(error) = data["error"].as_str() {
        let message = if error == "device_flow_disabled" {
            "Device flow is disabled for this OAuth App. Tick \"Enable Device Flow\" in the app settings, save, then try again."
        } else {
            data["error_description"].as_str().unwrap_or(error)
        };
        return Ok(Json(json!({ "configured": true, "error": message })));
    }
    let device_code = data["device_code"].as_str().unwrap_or("").to_string();
    let user_code = data["user_code"].as_str().unwrap_or("").to_string();
    if device_code.is_empty() || user_code.is_empty() {
        return Ok(Json(json!({
            "configured": true,
            "error": "GitHub did not return a device code.",
        })));
    }
    let verification_uri = data["verification_uri"]
        .as_str()
        .filter(|value| !value.is_empty())
        .unwrap_or(GITHUB_VERIFICATION_URI);
    Ok(Json(json!({
        "configured": true,
        "deviceCode": device_code,
        "userCode": user_code,
        "verificationUri": verification_uri,
        "expiresIn": data["expires_in"].as_u64().unwrap_or(900),
        "interval": data["interval"].as_u64().unwrap_or(5).max(5),
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OAuthPollReq {
    device_code: Option<String>,
}

async fn git_oauth_poll(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<OAuthPollReq>,
) -> Result<Json<Value>, AppError> {
    let user_id = current_user_id(&state, &headers).await?;
    let Some(client_id) = github_oauth_client_id() else {
        return Ok(Json(json!({
            "status": "error",
            "error": "GitHub OAuth is not configured on this server.",
        })));
    };
    let device_code = req.device_code.unwrap_or_default().trim().to_string();
    if device_code.is_empty() {
        return Ok(Json(json!({
            "status": "error",
            "error": "deviceCode is required.",
        })));
    }
    let client = oauth_http_client().map_err(bad)?;
    let response = match client
        .post(GITHUB_DEVICE_TOKEN_URL)
        .header("Accept", "application/json")
        .form(&[
            ("client_id", client_id.as_str()),
            ("device_code", device_code.as_str()),
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
        ])
        .send()
        .await
    {
        Ok(response) => response,
        Err(e) => {
            return Ok(Json(json!({
                "status": "error",
                "error": format!("Cannot reach GitHub: {}", e.without_url()),
            })))
        }
    };
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Ok(Json(json!({
            "status": "error",
            "error": device_flow_error(status, &body, &client_id),
        })));
    }
    let data: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
    if let Some(error) = data["error"].as_str() {
        let (kind, message) = match error {
            "authorization_pending" => ("pending", None),
            "slow_down" => ("slow_down", None),
            "expired_token" => ("expired", Some("The code expired. Start again.")),
            "access_denied" => ("denied", Some("Authorization was cancelled.")),
            "device_flow_disabled" => (
                "error",
                Some("Device flow is disabled for this OAuth App. Tick \"Enable Device Flow\" in the app settings, save, then try again."),
            ),
            _ => (
                "error",
                Some(
                    data["error_description"]
                        .as_str()
                        .unwrap_or(error),
                ),
            ),
        };
        let mut payload = json!({ "status": kind });
        if let Some(message) = message {
            payload["error"] = json!(message);
        }
        return Ok(Json(payload));
    }
    let token = data["access_token"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string();
    if token.is_empty() {
        return Ok(Json(json!({
            "status": "error",
            "error": "GitHub did not return an access token.",
        })));
    }
    let login = fetch_account_login("github", "github.com", &token)
        .await
        .ok();
    let existing = load_credential_row(&state, &user_id).await?;
    let (default_owner, default_repo) = match existing {
        Some((meta, _))
            if meta.provider == "github" && meta.host.eq_ignore_ascii_case("github.com") =>
        {
            (meta.default_owner, meta.default_repo)
        }
        _ => (None, None),
    };
    save_credential_row(
        &state,
        &user_id,
        "github",
        "github.com",
        login.clone(),
        &token,
        default_owner,
        default_repo,
    )
    .await?;
    Ok(Json(json!({ "status": "done", "login": login })))
}

// ---------------------------------------------------------------------------
// Repository binding endpoints (local workspace)
// ---------------------------------------------------------------------------

async fn local_root(state: &AppState, thread_id: &str) -> Result<PathBuf, AppError> {
    if crate::live::remote_fs(state, thread_id).await? {
        return Err(bad(
            "Git credentials for shell commands are available for workspaces stored on this computer.",
        ));
    }
    crate::resolve_thread_workspace_root(state, thread_id).await
}

async fn build_binding_state(state: &AppState, user_id: &str, root: &Path) -> Result<Value, AppError> {
    let helper = ensure_helper(state).await;
    let snapshot = vcore_git::binding_read(root, HELPER_MARK).await.map_err(bad)?;
    let cred = load_credential_row(state, user_id).await?;
    let mut credential_loaded = false;
    if snapshot.transport == "https-token" {
        let matching = match (&snapshot.remote, &cred) {
            (Some(remote), Some((meta, token))) if remote.kind == "https" && remote.host.eq_ignore_ascii_case(&meta.host) => {
                Some((remote, meta, token))
            }
            _ => None,
        };
        if let Some((remote, meta, token)) = matching {
            set_grant(
                root,
                CredentialGrant {
                    host: remote.host.clone(),
                    path: remote.path.clone(),
                    username: grant_username(&meta.provider).to_string(),
                    password: token.clone(),
                },
            );
            credential_loaded = true;
        } else {
            clear_grant(root);
        }
    } else {
        clear_grant(root);
    }
    let mut val = serde_json::to_value(&snapshot).unwrap_or_else(|_| json!({}));
    if let Some(obj) = val.as_object_mut() {
        obj.insert("remoteWorkspace".into(), json!(false));
        obj.insert("credentialLoaded".into(), json!(credential_loaded));
        obj.insert("credentialExpiresAt".into(), Value::Null);
        obj.insert("helperAvailable".into(), json!(helper.is_ok()));
        obj.insert("helperError".into(), json!(helper.as_ref().err().cloned()));
        let account = match &cred {
            Some((meta, _)) => json!({
                "connected": true,
                "provider": meta.provider,
                "host": meta.host,
                "username": meta.username,
            }),
            None => json!({ "connected": false }),
        };
        obj.insert("account".into(), account);
    }
    Ok(val)
}

async fn sc_git_binding(
    State(state): State<AppState>,
    AxumPath(thread_id): AxumPath<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    let root = local_root(&state, &thread_id).await?;
    let user_id = current_user_id(&state, &headers).await?;
    Ok(Json(build_binding_state(&state, &user_id, &root).await?))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BindingApplyReq {
    transport: Option<String>,
    ssh_key_path: Option<String>,
}

async fn sc_git_binding_apply(
    State(state): State<AppState>,
    AxumPath(thread_id): AxumPath<String>,
    headers: HeaderMap,
    Json(req): Json<BindingApplyReq>,
) -> Result<Json<Value>, AppError> {
    let root = local_root(&state, &thread_id).await?;
    let user_id = current_user_id(&state, &headers).await?;
    let transport = req.transport.unwrap_or_else(|| "system".to_string());
    let transport = transport.trim().to_string();
    if !vcore_git::TRANSPORTS.contains(&transport.as_str()) {
        return Err(bad(format!(
            "transport must be one of: {}",
            vcore_git::TRANSPORTS.join(", ")
        )));
    }
    let before = vcore_git::binding_read(&root, HELPER_MARK).await.map_err(bad)?;
    if !before.initialized {
        return Err(bad("That folder is not a git repository."));
    }
    let helper = ensure_helper(&state).await;
    match transport.as_str() {
        "https-token" => {
            let remote = before
                .remote
                .as_ref()
                .ok_or_else(|| bad("The repository has no remote origin to bind (connect a remote first)."))?;
            if remote.kind != "https" {
                return Err(bad(if remote.kind == "ssh" {
                    "This repository's origin is SSH, so an access token cannot answer for it. Change the remote to https:// first, or bind an SSH key."
                } else {
                    "This repository's origin is not an HTTPS URL, so an access token cannot answer for it. Change the remote to https:// first, or bind an SSH key."
                }));
            }
            let (meta, token) = load_credential_row(&state, &user_id)
                .await?
                .ok_or_else(|| bad("Your VCORE profile has no connected Git account yet. Connect a GitHub or GitLab account below first."))?;
            if !remote.host.eq_ignore_ascii_case(&meta.host) {
                return Err(bad(format!(
                    "Your connected {} account is for {}, but this repository's origin is {}. Connect a {} account for {} first.",
                    provider_label(&meta.provider),
                    meta.host,
                    remote.host,
                    provider_for_host(&remote.host).to_uppercase(),
                    remote.host
                )));
            }
            let helper = helper.map_err(bad)?;
            vcore_git::apply_git_binding(
                &root,
                "https-token",
                None,
                Some(&helper.command),
                HELPER_MARK,
            )
            .await
            .map_err(bad)?;
            set_grant(
                &root,
                CredentialGrant {
                    host: remote.host.clone(),
                    path: remote.path.clone(),
                    username: grant_username(&meta.provider).to_string(),
                    password: token,
                },
            );
        }
        "ssh-key" => {
            let key_raw = req.ssh_key_path.unwrap_or_default();
            let key = vcore_git::expand_home(&key_raw);
            if key.trim().is_empty() {
                return Err(bad(
                    "An SSH key path is required to bind an SSH repository (for example ~/.ssh/id_ed25519).",
                ));
            }
            if !Path::new(&key).is_file() {
                return Err(bad(format!("SSH key file not found: {key}")));
            }
            vcore_git::apply_git_binding(&root, "ssh-key", Some(&key), None, HELPER_MARK)
                .await
                .map_err(bad)?;
            clear_grant(&root);
        }
        _ => {
            vcore_git::apply_git_binding(&root, "system", None, None, HELPER_MARK)
                .await
                .map_err(bad)?;
            clear_grant(&root);
        }
    }
    Ok(Json(build_binding_state(&state, &user_id, &root).await?))
}

async fn sc_git_binding_remove(
    State(state): State<AppState>,
    AxumPath(thread_id): AxumPath<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    let root = local_root(&state, &thread_id).await?;
    let user_id = current_user_id(&state, &headers).await?;
    vcore_git::apply_git_binding(&root, "system", None, None, HELPER_MARK)
        .await
        .map_err(bad)?;
    clear_grant(&root);
    Ok(Json(build_binding_state(&state, &user_id, &root).await?))
}

// ---------------------------------------------------------------------------
// Sign in on this machine (git's own store credential file)
// ---------------------------------------------------------------------------

fn repo_host_or_default(root: &Path, binding: &vcore_git::GitBindingSnapshot, cred: Option<&(CredentialMeta, String)>) -> String {
    if let Some(host) = binding
        .remote
        .as_ref()
        .map(|r| r.host.trim())
        .filter(|h| !h.is_empty())
    {
        return host.to_ascii_lowercase();
    }
    if let Some((meta, _)) = cred {
        if !meta.host.is_empty() {
            return meta.host.clone();
        }
    }
    let _ = root;
    "github.com".to_string()
}

fn machine_state_json(status: vcore_git::MachineLoginStatus) -> Value {
    let mut val = serde_json::to_value(status).unwrap_or_else(|_| json!({}));
    if let Some(obj) = val.as_object_mut() {
        obj.insert("remoteWorkspace".into(), json!(false));
    }
    val
}

async fn sc_git_login_state(
    State(state): State<AppState>,
    AxumPath(thread_id): AxumPath<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    let root = local_root(&state, &thread_id).await?;
    let user_id = current_user_id(&state, &headers).await?;
    let binding = vcore_git::binding_read(&root, HELPER_MARK).await.map_err(bad)?;
    let cred = load_credential_row(&state, &user_id).await?;
    let host = repo_host_or_default(&root, &binding, cred.as_ref());
    let status = vcore_git::machine_login_status(&host).await.map_err(bad)?;
    Ok(Json(machine_state_json(status)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MachineLoginReq {
    from: Option<String>,
    token: Option<String>,
    host: Option<String>,
    username: Option<String>,
}

async fn sc_git_login(
    State(state): State<AppState>,
    AxumPath(thread_id): AxumPath<String>,
    headers: HeaderMap,
    Json(req): Json<MachineLoginReq>,
) -> Result<Json<Value>, AppError> {
    let root = local_root(&state, &thread_id).await?;
    let user_id = current_user_id(&state, &headers).await?;
    let binding = vcore_git::binding_read(&root, HELPER_MARK).await.map_err(bad)?;
    let cred = load_credential_row(&state, &user_id).await?;
    let host = req
        .host
        .map(|h| normalize_host(&h))
        .filter(|h| !h.is_empty())
        .unwrap_or_else(|| repo_host_or_default(&root, &binding, cred.as_ref()));
    let provider = provider_for_host(&host);
    let (token, username) = if req.from.as_deref() == Some("account") {
        let (meta, token) = cred
            .as_ref()
            .ok_or_else(|| bad("This VCORE profile has no connected Git account yet. Connect one below, then press Sign in again - or paste a token."))?;
        if !meta.host.eq_ignore_ascii_case(&host) {
            return Err(bad(format!(
                "The connected {} account is for {}, not {}.",
                provider_label(&meta.provider),
                meta.host,
                host
            )));
        }
        (
            token.clone(),
            req.username
                .filter(|u| !u.trim().is_empty())
                .unwrap_or_else(|| grant_username(&meta.provider).to_string()),
        )
    } else {
        let token = req.token.unwrap_or_default().trim().to_string();
        if token.is_empty() {
            return Err(bad("Paste a token to sign in on this machine."));
        }
        (
            token,
            req.username
                .filter(|u| !u.trim().is_empty())
                .unwrap_or_else(|| grant_username(provider).to_string()),
        )
    };
    let (status, added) = vcore_git::machine_login(&host, &username, &token)
        .await
        .map_err(bad)?;
    let mut val = machine_state_json(status);
    if let Some(obj) = val.as_object_mut() {
        obj.insert("helperAdded".into(), json!(added));
    }
    Ok(Json(val))
}

#[derive(Debug, Deserialize)]
struct LoginQuery {
    host: Option<String>,
}

async fn sc_git_logout(
    State(state): State<AppState>,
    AxumPath(thread_id): AxumPath<String>,
    headers: HeaderMap,
    Query(q): Query<LoginQuery>,
) -> Result<Json<Value>, AppError> {
    let root = local_root(&state, &thread_id).await?;
    let user_id = current_user_id(&state, &headers).await?;
    let binding = vcore_git::binding_read(&root, HELPER_MARK).await.map_err(bad)?;
    let cred = load_credential_row(&state, &user_id).await?;
    let host = q
        .host
        .map(|h| normalize_host(&h))
        .filter(|h| !h.is_empty())
        .unwrap_or_else(|| repo_host_or_default(&root, &binding, cred.as_ref()));
    let status = vcore_git::machine_logout(&host).await.map_err(bad)?;
    Ok(Json(machine_state_json(status)))
}

// ---------------------------------------------------------------------------
// Loopback helper endpoint: called by the generated launcher, not the browser
// ---------------------------------------------------------------------------

#[derive(Debug, Default, Deserialize, serde::Serialize)]
#[serde(default)]
struct CredentialQuery {
    protocol: String,
    host: String,
    path: String,
}

fn parse_credential_query(text: &str) -> CredentialQuery {
    let mut out = CredentialQuery::default();
    for line in text.lines() {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let key = k.trim().to_ascii_lowercase();
        let value = v.trim();
        match key.as_str() {
            "protocol" => out.protocol = value.to_ascii_lowercase(),
            "host" => out.host = value.to_ascii_lowercase(),
            "path" => out.path = vcore_git::clean_repo_path(value),
            "url" => {
                if let Some(parsed) = vcore_git::parse_git_remote(value) {
                    if out.host.is_empty() {
                        out.host = parsed.host;
                    }
                    if out.path.is_empty() {
                        out.path = parsed.path;
                    }
                    if out.protocol.is_empty() {
                        out.protocol = if parsed.kind == "ssh" {
                            "ssh".to_string()
                        } else {
                            "https".to_string()
                        };
                    }
                }
            }
            _ => {}
        }
    }
    out
}

async fn git_credential_hook(
    State(_state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let runtime = helper_slot()
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .ok_or_else(|| AppError::unauthorized("Credential helper is not running"))?;
    let provided = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim)
        .unwrap_or("");
    if provided.is_empty() || provided != runtime.secret {
        return Err(AppError::unauthorized(
            "The credential helper endpoint secret does not match.",
        ));
    }
    let cwd = body.get("cwd").and_then(Value::as_str).unwrap_or("").trim();
    let query = body.get("query").and_then(Value::as_str).unwrap_or("");
    if cwd.is_empty() {
        return Ok(Json(json!({
            "mode": "none",
            "reason": "the credential request carried no working directory"
        })));
    }
    let cwd_path = PathBuf::from(cwd);
    let state = match vcore_git::binding_read(&cwd_path, HELPER_MARK).await {
        Ok(s) => s,
        Err(e) => {
            return Ok(Json(json!({
                "mode": "none",
                "reason": format!("could not read the repository config: {e}")
            })))
        }
    };
    if !state.initialized || state.transport != "https-token" {
        return Ok(Json(json!({ "mode": "system" })));
    }
    let Some(remote) = state.remote.as_ref().filter(|r| r.kind == "https") else {
        return Ok(Json(json!({
            "mode": "none",
            "reason": "this repository is bound to an account, but its origin is not an HTTPS URL"
        })));
    };
    let asked = parse_credential_query(query);
    if !asked.protocol.is_empty() && asked.protocol != "https" {
        return Ok(Json(json!({ "mode": "system" })));
    }
    if !asked.host.is_empty() && !remote.host.eq_ignore_ascii_case(&asked.host) {
        return Ok(Json(json!({
            "mode": "none",
            "reason": format!("this repository is bound to {}, not {}", remote.host, asked.host)
        })));
    }
    let Some(grant) = lookup_grant(&cwd_path) else {
        return Ok(Json(json!({
            "mode": "none",
            "reason": "VCORE has not loaded a credential for this repository yet - open Source Control in VCORE (or press Refresh) and retry"
        })));
    };
    if !grant.host.eq_ignore_ascii_case(&remote.host) {
        return Ok(Json(json!({
            "mode": "none",
            "reason": format!("this repository is bound to {}, not {}", remote.host, grant.host)
        })));
    }
    if !asked.path.is_empty() && !grant.path.is_empty() && !same_repo_path(&asked.path, &grant.path) {
        return Ok(Json(json!({
            "mode": "none",
            "reason": format!("this repository is bound to {}, not {}", grant.path, asked.path)
        })));
    }
    Ok(Json(json!({
        "mode": "managed",
        "username": grant.username,
        "password": grant.password,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_hosts_and_providers() {
        assert_eq!(normalize_host("https://GitLab.com/group/repo.git"), "gitlab.com");
        assert_eq!(normalize_host("github.com"), "github.com");
        assert_eq!(normalize_host("https://bitbucket.org/team/repo.git"), "bitbucket.org");
        assert_eq!(provider_for_host("gitlab.com"), "gitlab");
        assert_eq!(provider_for_host("github.com"), "github");
        assert_eq!(provider_for_host("bitbucket.org"), "bitbucket");
        assert_eq!(grant_username("bitbucket"), "x-token-auth");
        assert_eq!(grant_username("gitlab"), "oauth2");
        assert_eq!(grant_username("github"), "x-access-token");
    }

    #[test]
    fn parses_credential_queries() {
        let q = parse_credential_query("protocol=https\nhost=gitlab.com\npath=group/sub/repo.git\n\n");
        assert_eq!(q.protocol, "https");
        assert_eq!(q.host, "gitlab.com");
        assert_eq!(q.path, "group/sub/repo");
        let q2 = parse_credential_query("url=https://github.com/acme/app\n\n");
        assert_eq!(q2.host, "github.com");
        assert_eq!(q2.path, "acme/app");
    }

    #[test]
    fn device_flow_errors_are_actionable() {
        let secret_like = "a".repeat(40);
        let msg = device_flow_error(reqwest::StatusCode::NOT_FOUND, "", &secret_like);
        assert!(msg.contains("CLIENT SECRET"), "{msg}");
        let msg = device_flow_error(reqwest::StatusCode::NOT_FOUND, "", "123456");
        assert!(msg.contains("App ID"), "{msg}");
        let msg = device_flow_error(reqwest::StatusCode::INTERNAL_SERVER_ERROR, "boom", "abc");
        assert!(msg.contains("HTTP 500"), "{msg}");
    }
}
