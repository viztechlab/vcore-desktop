//! Remote Device Pairing & Tunnel Gateway (OpenCode Pairing parity).
//!
//! Runs a dedicated, cookie-gated HTTP gateway (`0.0.0.0:<port>`, default 8792)
//! that serves the VCORE Cowork UI + full API/Socket.IO to paired phones,
//! tablets, or other PCs over:
//!   - Local LAN (`http://<lan-ip>:<port>`)
//!   - Cloudflare Quick Tunnel (free random `*.trycloudflare.com` URL)
//!   - Cloudflare Named Tunnel (fixed custom domain via Zero Trust token)
//!   - Custom external tunnel / reverse proxy (Tailscale Funnel, ngrok, frp, etc.)
//!
//! Security:
//! - The private localhost listener (`127.0.0.1:8788`) is untouched.
//! - Every request entering through the Pairing Gateway MUST carry a valid
//!   `vcore_pair` HttpOnly cookie minted by redeeming a short-lived (5 min)
//!   one-time 6-digit pairing code (or clicking the one-time pairing URL).
//! - Turning Remote Access OFF aborts the gateway listener, kills any running
//!   `cloudflared` tunnel process, and immediately disconnects remote devices.

use crate::{AppError, AppState};
use axum::{
    extract::{Path, Query, Request, State},
    http::{header, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{Html, IntoResponse, Redirect, Response},
    routing::{delete, get, post},
    Json, Router,
};
use chrono::{DateTime, Duration, Utc};
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::net::UdpSocket;
use std::path::{Component, PathBuf};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use vcore_core::new_uuid_v7;

const CODE_TTL_SECS: i64 = 300; // 5 minutes

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum TunnelMode {
    Lan,
    CloudflareQuick,
    CloudflareToken,
    Custom,
}

impl Default for TunnelMode {
    fn default() -> Self {
        Self::Lan
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedDevice {
    pub id: String,
    pub label: String,
    pub token: String,
    pub paired_at: String,
    pub last_seen: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PendingCode {
    code: String,
    expires_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedPairing {
    enabled: bool,
    port: u16,
    #[serde(default)]
    https_enabled: bool,
    tunnel_mode: TunnelMode,
    custom_url: String,
    cloudflare_domain: String,
    cloudflare_token: String,
    devices: Vec<PairedDevice>,
}

impl Default for PersistedPairing {
    fn default() -> Self {
        Self {
            enabled: false,
            port: vcore_core::AppConfig::default_pairing_port(),
            https_enabled: false,
            tunnel_mode: TunnelMode::Lan,
            custom_url: String::new(),
            cloudflare_domain: String::new(),
            cloudflare_token: String::new(),
            devices: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairingCertMeta {
    sans: Vec<String>,
    fingerprint: String,
    created_at: String,
    not_after: String,
}

pub struct PairingInner {
    cfg: PersistedPairing,
    pending: Option<PendingCode>,
    active_tunnel_url: Option<String>,
    tunnel_status: String,
    tunnel_error: Option<String>,
    gateway_task: Option<JoinHandle<()>>,
    gateway_handle: Option<axum_server::Handle>,
    tunnel_child: Option<tokio::process::Child>,
    loaded: bool,
}

impl Default for PairingInner {
    fn default() -> Self {
        Self {
            cfg: PersistedPairing::default(),
            pending: None,
            active_tunnel_url: None,
            tunnel_status: "stopped".into(),
            tunnel_error: None,
            gateway_task: None,
            gateway_handle: None,
            tunnel_child: None,
            loaded: false,
        }
    }
}

pub type PairingState = Arc<Mutex<PairingInner>>;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/pairing/status", get(get_status))
        .route("/api/pairing/config", post(update_config))
        .route("/api/pairing/code", post(generate_code))
        .route("/api/pairing/cert", get(download_cert))
        .route("/api/pairing/cert/regenerate", post(regenerate_cert))
        .route("/api/pairing/install-cloudflared", post(install_cloudflared))
        .route("/api/pairing/devices/:id", delete(revoke_device))
}

async fn ensure_loaded(state: &AppState) {
    let path = {
        let cfg = state.config.read().await;
        cfg.data_dir.join("pairing.json")
    };
    let mut guard = state.pairing.lock().await;
    if guard.loaded {
        return;
    }
    guard.loaded = true;
    if let Ok(raw) = std::fs::read_to_string(&path) {
        if let Ok(saved) = serde_json::from_str::<PersistedPairing>(&raw) {
            guard.cfg = saved;
        }
    }
}

async fn persist(state: &AppState, cfg: &PersistedPairing) {
    let path = {
        let c = state.config.read().await;
        c.data_dir.join("pairing.json")
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(body) = serde_json::to_string_pretty(cfg) {
        let _ = std::fs::write(path, body);
    }
}

/// Best-effort primary LAN IPv4 address (e.g. `192.168.1.42`).
fn detect_lan_ip() -> Option<String> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;
    let addr = sock.local_addr().ok()?.ip();
    if addr.is_loopback() || addr.is_unspecified() {
        return None;
    }
    Some(addr.to_string())
}

fn pairing_tls_dir(data_dir: &std::path::Path) -> PathBuf {
    data_dir.join("pairing-tls")
}

fn collect_pairing_sans() -> Vec<String> {
    let mut sans: Vec<String> = Vec::new();
    let mut push_unique = |val: String| {
        let trimmed = val.trim();
        if !trimmed.is_empty() && !sans.iter().any(|s| s.eq_ignore_ascii_case(trimmed)) {
            sans.push(trimmed.to_string());
        }
    };
    if let Some(ip) = detect_lan_ip() {
        push_unique(ip);
    }
    for addr in crate::channels::addresses() {
        push_unique(addr);
    }
    push_unique("127.0.0.1".into());
    push_unique("::1".into());
    push_unique("localhost".into());
    if let Ok(host) = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")) {
        let clean = host.trim();
        if !clean.is_empty()
            && clean
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
        {
            push_unique(clean.to_ascii_lowercase());
            if !clean.contains('.') {
                push_unique(format!("{}.local", clean.to_ascii_lowercase()));
            }
        }
    }
    sans
}

fn format_sha256_fingerprint(der: &[u8]) -> String {
    let digest = Sha256::digest(der);
    digest
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect::<Vec<_>>()
        .join(":")
}

fn generate_long_lived_self_signed_cert(
    sans: &[String],
) -> Result<(String, String, PairingCertMeta), String> {
    let mut params = rcgen::CertificateParams::new(sans.to_vec())
        .map_err(|e| format!("Failed to prepare TLS certificate params: {e}"))?;
    // Maximum valid X.509 GeneralizedTime window (until 9999-12-31) with
    // not_before set safely in the past to tolerate client clock skew.
    params.not_before = rcgen::date_time_ymd(2025, 1, 1);
    params.not_after = rcgen::date_time_ymd(9999, 12, 31);
    params
        .distinguished_name
        .push(rcgen::DnType::CommonName, "VCORE Cowork Pairing");
    params
        .distinguished_name
        .push(rcgen::DnType::OrganizationName, "VCORE Cowork Local");
    params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
    params.key_usages = vec![
        rcgen::KeyUsagePurpose::DigitalSignature,
        rcgen::KeyUsagePurpose::KeyEncipherment,
        rcgen::KeyUsagePurpose::KeyCertSign,
    ];
    params.extended_key_usages = vec![rcgen::ExtendedKeyUsagePurpose::ServerAuth];

    let key_pair =
        rcgen::KeyPair::generate().map_err(|e| format!("Failed to generate TLS keypair: {e}"))?;
    let cert = params
        .self_signed(&key_pair)
        .map_err(|e| format!("Failed to self-sign TLS certificate: {e}"))?;

    let cert_pem = cert.pem();
    let key_pem = key_pair.serialize_pem();
    let fingerprint = format_sha256_fingerprint(cert.der().as_ref());
    let meta = PairingCertMeta {
        sans: sans.to_vec(),
        fingerprint,
        created_at: Utc::now().to_rfc3339(),
        not_after: "9999-12-31".into(),
    };
    Ok((cert_pem, key_pem, meta))
}

fn load_pairing_cert_meta(data_dir: &std::path::Path) -> Option<PairingCertMeta> {
    let meta_path = pairing_tls_dir(data_dir).join("meta.json");
    let raw = std::fs::read_to_string(meta_path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn ensure_pairing_tls_identity(
    data_dir: &std::path::Path,
    force_regenerate: bool,
) -> Result<(String, String, PairingCertMeta), String> {
    let dir = pairing_tls_dir(data_dir);
    let cert_path = dir.join("cert.pem");
    let key_path = dir.join("key.pem");
    let meta_path = dir.join("meta.json");
    let current_lan = detect_lan_ip();

    if !force_regenerate && cert_path.is_file() && key_path.is_file() && meta_path.is_file() {
        if let (Ok(cert_pem), Ok(key_pem), Ok(meta_raw)) = (
            std::fs::read_to_string(&cert_path),
            std::fs::read_to_string(&key_path),
            std::fs::read_to_string(&meta_path),
        ) {
            if let Ok(meta) = serde_json::from_str::<PairingCertMeta>(&meta_raw) {
                let covers_lan = current_lan
                    .as_deref()
                    .map(|ip| meta.sans.iter().any(|s| s == ip))
                    .unwrap_or(true);
                if covers_lan {
                    return Ok((cert_pem, key_pem, meta));
                }
            }
        }
    }

    let sans = collect_pairing_sans();
    let (cert_pem, key_pem, meta) = generate_long_lived_self_signed_cert(&sans)?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create pairing TLS directory: {e}"))?;
    std::fs::write(&cert_path, &cert_pem)
        .map_err(|e| format!("Failed to save pairing certificate: {e}"))?;
    std::fs::write(&key_path, &key_pem)
        .map_err(|e| format!("Failed to save pairing private key: {e}"))?;
    if let Ok(meta_json) = serde_json::to_string_pretty(&meta) {
        let _ = std::fs::write(&meta_path, meta_json);
    }
    Ok((cert_pem, key_pem, meta))
}

fn managed_cloudflared_path(data_dir: &std::path::Path) -> PathBuf {
    #[cfg(windows)]
    {
        data_dir.join("bin").join("cloudflared.exe")
    }
    #[cfg(not(windows))]
    {
        data_dir.join("bin").join("cloudflared")
    }
}

fn check_cloudflared_bin(bin: &std::path::Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new(bin)
            .arg("--version")
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new(bin)
            .arg("--version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }
}

fn resolve_cloudflared_bin(data_dir: &std::path::Path) -> Option<PathBuf> {
    let managed = managed_cloudflared_path(data_dir);
    if managed.is_file() {
        return Some(managed);
    }
    let path_bin = PathBuf::from("cloudflared");
    if check_cloudflared_bin(&path_bin) {
        return Some(path_bin);
    }
    None
}

fn locate_ui_dist() -> Option<PathBuf> {
    let mut candidates = vec![
        PathBuf::from("ui/dist"),
        PathBuf::from("../ui/dist"),
    ];
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("ui/dist"));
            candidates.push(dir.join("../ui/dist"));
            candidates.push(dir.join("../../ui/dist"));
            candidates.push(dir.join("../../../ui/dist"));
        }
    }
    candidates.into_iter().find(|p| p.join("index.html").is_file())
}

async fn stop_runtime_locked(inner: &mut PairingInner) {
    if let Some(handle) = inner.gateway_handle.take() {
        handle.shutdown();
    }
    if let Some(handle) = inner.gateway_task.take() {
        handle.abort();
    }
    if let Some(mut child) = inner.tunnel_child.take() {
        let _ = child.kill().await;
    }
    inner.active_tunnel_url = None;
    inner.tunnel_status = "stopped".into();
    inner.tunnel_error = None;
}

async fn start_runtime(state: &AppState) -> Result<(), String> {
    let (port, https_enabled, mode, cf_token, cf_domain, custom_url) = {
        let mut inner = state.pairing.lock().await;
        stop_runtime_locked(&mut inner).await;
        if !inner.cfg.enabled {
            return Ok(());
        }
        (
            inner.cfg.port,
            inner.cfg.https_enabled,
            inner.cfg.tunnel_mode.clone(),
            inner.cfg.cloudflare_token.clone(),
            inner.cfg.cloudflare_domain.clone(),
            inner.cfg.custom_url.clone(),
        )
    };

    // Brief yield so a previous axum_server handle releases the bound socket cleanly.
    tokio::time::sleep(std::time::Duration::from_millis(60)).await;

    let gateway_router = build_pairing_gateway_router(state.clone());
    let (task, gateway_handle) = if https_enabled {
        let data_dir = state.config.read().await.data_dir.clone();
        let (cert_pem, key_pem, _meta) = ensure_pairing_tls_identity(&data_dir, false)?;
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let tls = axum_server::tls_rustls::RustlsConfig::from_pem(
            cert_pem.into_bytes(),
            key_pem.into_bytes(),
        )
        .await
        .map_err(|e| format!("Failed to load pairing TLS certificate: {e}"))?;
        let std_listener = std::net::TcpListener::bind(("0.0.0.0", port))
            .map_err(|e| format!("Could not bind pairing HTTPS port {port}: {e}"))?;
        std_listener
            .set_nonblocking(true)
            .map_err(|e| format!("Could not configure pairing HTTPS socket: {e}"))?;
        let handle = axum_server::Handle::new();
        let server_handle = handle.clone();
        let task = tokio::spawn(async move {
            let _ = axum_server::from_tcp_rustls(std_listener, tls)
                .handle(server_handle)
                .serve(gateway_router.into_make_service())
                .await;
        });
        (task, Some(handle))
    } else {
        // Bind dedicated Pairing Gateway on 0.0.0.0:<port> (plain HTTP).
        let bind_addr = format!("0.0.0.0:{port}");
        let listener = tokio::net::TcpListener::bind(&bind_addr)
            .await
            .map_err(|e| format!("Could not bind pairing port {port}: {e}"))?;
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, gateway_router).await;
        });
        (task, None)
    };

    {
        let mut inner = state.pairing.lock().await;
        inner.gateway_task = Some(task);
        inner.gateway_handle = gateway_handle;
        inner.tunnel_status = "running".into();
        inner.tunnel_error = None;
    }

    match mode {
        TunnelMode::Lan => {
            let mut inner = state.pairing.lock().await;
            inner.active_tunnel_url = None;
            inner.tunnel_status = "lan".into();
        }
        TunnelMode::Custom => {
            let clean = custom_url.trim().trim_end_matches('/').to_string();
            let mut inner = state.pairing.lock().await;
            inner.active_tunnel_url = if clean.is_empty() { None } else { Some(clean) };
            inner.tunnel_status = "custom".into();
        }
        TunnelMode::CloudflareQuick => {
            let data_dir = state.config.read().await.data_dir.clone();
            let Some(cf_bin) = resolve_cloudflared_bin(&data_dir) else {
                let mut inner = state.pairing.lock().await;
                inner.tunnel_status = "error".into();
                inner.tunnel_error = Some(
                    "cloudflared is not installed. Click 'Install cloudflared' above to download it automatically."
                        .into(),
                );
                return Ok(());
            };
            let mut cmd = tokio::process::Command::new(&cf_bin);
            if https_enabled {
                cmd.args([
                    "tunnel",
                    "--no-autoupdate",
                    "--no-tls-verify",
                    "--url",
                    &format!("https://127.0.0.1:{port}"),
                ]);
            } else {
                cmd.args([
                    "tunnel",
                    "--no-autoupdate",
                    "--url",
                    &format!("http://127.0.0.1:{port}"),
                ]);
            }
            cmd.stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped());
            #[cfg(windows)]
            {
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }
            match cmd.spawn() {
                Ok(mut child) => {
                    let stderr = child.stderr.take();
                    {
                        let mut inner = state.pairing.lock().await;
                        inner.tunnel_child = Some(child);
                        inner.tunnel_status = "starting".into();
                    }
                    if let Some(err_stream) = stderr {
                        let pairing_arc = state.pairing.clone();
                        tokio::spawn(async move {
                            let mut lines = BufReader::new(err_stream).lines();
                            let re = regex::Regex::new(r"https://[a-zA-Z0-9-]+\.trycloudflare\.com").ok();
                            while let Ok(Some(line)) = lines.next_line().await {
                                if let Some(ref r) = re {
                                    if let Some(m) = r.find(&line) {
                                        let url = m.as_str().to_string();
                                        let mut guard = pairing_arc.lock().await;
                                        guard.active_tunnel_url = Some(url);
                                        guard.tunnel_status = "connected".into();
                                        guard.tunnel_error = None;
                                    }
                                }
                            }
                        });
                    }
                }
                Err(e) => {
                    let mut inner = state.pairing.lock().await;
                    inner.tunnel_status = "error".into();
                    inner.tunnel_error = Some(format!("Failed to start cloudflared: {e}"));
                }
            }
        }
        TunnelMode::CloudflareToken => {
            let data_dir = state.config.read().await.data_dir.clone();
            let Some(cf_bin) = resolve_cloudflared_bin(&data_dir) else {
                let mut inner = state.pairing.lock().await;
                inner.tunnel_status = "error".into();
                inner.tunnel_error = Some(
                    "cloudflared is not installed. Click 'Install cloudflared' above to download it automatically."
                        .into(),
                );
                return Ok(());
            };
            if cf_token.trim().is_empty() {
                let mut inner = state.pairing.lock().await;
                inner.tunnel_status = "error".into();
                inner.tunnel_error = Some("Enter your Cloudflare Tunnel token first.".into());
                return Ok(());
            }
            let mut cmd = tokio::process::Command::new(&cf_bin);
            cmd.args(["tunnel", "--no-autoupdate", "run", "--token", cf_token.trim()])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
            #[cfg(windows)]
            {
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }
            match cmd.spawn() {
                Ok(child) => {
                    let clean = cf_domain.trim().trim_end_matches('/').to_string();
                    let mut inner = state.pairing.lock().await;
                    inner.tunnel_child = Some(child);
                    inner.active_tunnel_url = if clean.is_empty() { None } else { Some(clean) };
                    inner.tunnel_status = "connected".into();
                    inner.tunnel_error = None;
                }
                Err(e) => {
                    let mut inner = state.pairing.lock().await;
                    inner.tunnel_status = "error".into();
                    inner.tunnel_error = Some(format!("Failed to start named Cloudflare tunnel: {e}"));
                }
            }
        }
    }

    Ok(())
}

/// Auto-resume pairing gateway at server startup if previously enabled.
pub async fn init_on_startup(state: &AppState) {
    ensure_loaded(state).await;
    let enabled = state.pairing.lock().await.cfg.enabled;
    if enabled {
        let _ = start_runtime(state).await;
    }
}

fn build_status_json(inner: &PairingInner, data_dir: &std::path::Path) -> Value {
    let lan_ip = detect_lan_ip();
    let scheme = if inner.cfg.https_enabled { "https" } else { "http" };
    let lan_url = lan_ip
        .as_ref()
        .map(|ip| format!("{scheme}://{ip}:{}", inner.cfg.port));
    let cert_meta = load_pairing_cert_meta(data_dir);
    let pending = inner.pending.as_ref().filter(|p| p.expires_at > Utc::now());
    let public_base = inner
        .active_tunnel_url
        .clone()
        .or_else(|| lan_url.clone());
    let pair_url = match (&public_base, pending) {
        (Some(base), Some(p)) => Some(format!("{base}/pair?code={}", p.code)),
        _ => None,
    };
    let lan_pair_url = match (&lan_url, pending) {
        (Some(base), Some(p)) => Some(format!("{base}/pair?code={}", p.code)),
        _ => None,
    };
    let devices: Vec<Value> = inner
        .cfg
        .devices
        .iter()
        .map(|d| {
            json!({
                "id": d.id,
                "label": d.label,
                "pairedAt": d.paired_at,
                "lastSeen": d.last_seen,
            })
        })
        .collect();
    json!({
        "enabled": inner.cfg.enabled,
        "port": inner.cfg.port,
        "httpsEnabled": inner.cfg.https_enabled,
        "certFingerprint": cert_meta.as_ref().map(|m| m.fingerprint.clone()),
        "certValidUntil": cert_meta.as_ref().map(|m| m.not_after.clone()),
        "certSans": cert_meta.as_ref().map(|m| m.sans.clone()).unwrap_or_default(),
        "tunnelMode": inner.cfg.tunnel_mode,
        "customUrl": inner.cfg.custom_url,
        "cloudflareDomain": inner.cfg.cloudflare_domain,
        "hasCloudflareToken": !inner.cfg.cloudflare_token.trim().is_empty(),
        "cloudflaredInstalled": resolve_cloudflared_bin(data_dir).is_some(),
        "lanIp": lan_ip,
        "lanUrl": lan_url,
        "tunnelUrl": inner.active_tunnel_url,
        "tunnelStatus": inner.tunnel_status,
        "tunnelError": inner.tunnel_error,
        "code": pending.map(|p| p.code.clone()),
        "codeExpiresAt": pending.map(|p| p.expires_at.to_rfc3339()),
        "pairUrl": pair_url,
        "lanPairUrl": lan_pair_url,
        "devices": devices,
    })
}

async fn get_status(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    ensure_loaded(&state).await;
    let data_dir = state.config.read().await.data_dir.clone();
    let guard = state.pairing.lock().await;
    Ok(Json(build_status_json(&guard, &data_dir)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdatePairingReq {
    enabled: Option<bool>,
    port: Option<u16>,
    https_enabled: Option<bool>,
    tunnel_mode: Option<TunnelMode>,
    custom_url: Option<String>,
    cloudflare_domain: Option<String>,
    cloudflare_token: Option<String>,
}

async fn update_config(
    State(state): State<AppState>,
    Json(req): Json<UpdatePairingReq>,
) -> Result<Json<Value>, AppError> {
    ensure_loaded(&state).await;
    let snapshot = {
        let mut guard = state.pairing.lock().await;
        if let Some(en) = req.enabled {
            guard.cfg.enabled = en;
        }
        if let Some(p) = req.port {
            if p < 1024 {
                return Err(AppError::bad_request("Port must be between 1024 and 65535."));
            }
            guard.cfg.port = p;
        }
        if let Some(https) = req.https_enabled {
            guard.cfg.https_enabled = https;
        }
        if let Some(m) = req.tunnel_mode {
            guard.cfg.tunnel_mode = m;
        }
        if let Some(u) = req.custom_url {
            guard.cfg.custom_url = u.trim().to_string();
        }
        if let Some(d) = req.cloudflare_domain {
            guard.cfg.cloudflare_domain = d.trim().to_string();
        }
        if let Some(t) = req.cloudflare_token {
            guard.cfg.cloudflare_token = t.trim().to_string();
        }
        guard.cfg.clone()
    };
    persist(&state, &snapshot).await;
    if snapshot.https_enabled {
        let data_dir = state.config.read().await.data_dir.clone();
        ensure_pairing_tls_identity(&data_dir, false).map_err(AppError::internal)?;
    }
    start_runtime(&state)
        .await
        .map_err(AppError::bad_request)?;
    let data_dir = state.config.read().await.data_dir.clone();
    let guard = state.pairing.lock().await;
    Ok(Json(build_status_json(&guard, &data_dir)))
}

async fn download_cert(State(state): State<AppState>) -> Result<Response, AppError> {
    ensure_loaded(&state).await;
    let data_dir = state.config.read().await.data_dir.clone();
    let (cert_pem, _key_pem, _meta) =
        ensure_pairing_tls_identity(&data_dir, false).map_err(AppError::internal)?;
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/x-x509-ca-cert"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"vcore-pairing.crt\"",
            ),
        ],
        cert_pem,
    )
        .into_response())
}

async fn regenerate_cert(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    ensure_loaded(&state).await;
    let data_dir = state.config.read().await.data_dir.clone();
    ensure_pairing_tls_identity(&data_dir, true).map_err(AppError::internal)?;
    let should_restart = {
        let guard = state.pairing.lock().await;
        guard.cfg.enabled && guard.cfg.https_enabled
    };
    if should_restart {
        start_runtime(&state)
            .await
            .map_err(AppError::bad_request)?;
    }
    let guard = state.pairing.lock().await;
    Ok(Json(build_status_json(&guard, &data_dir)))
}

async fn install_cloudflared(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    ensure_loaded(&state).await;
    let data_dir = state.config.read().await.data_dir.clone();

    if resolve_cloudflared_bin(&data_dir).is_none() {
        let download_url = if cfg!(target_os = "windows") {
            "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
        } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
            "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64"
        } else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
            "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64"
        } else {
            return Err(AppError::bad_request(
                "Automatic cloudflared download is not configured for this OS. Please install cloudflared manually.",
            ));
        };

        let target = managed_cloudflared_path(&data_dir);
        if let Some(parent) = target.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|e| AppError::internal(format!("Failed to create bin folder: {e}")))?;
        }
        let tmp_path = target.with_extension("part");

        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(180))
            .build()
            .map_err(|e| AppError::internal(format!("HTTP client error: {e}")))?;
        let resp = client
            .get(download_url)
            .header(reqwest::header::USER_AGENT, "VCORE-Cowork-Desktop")
            .send()
            .await
            .map_err(|e| AppError::bad_request(format!("Failed to download cloudflared: {e}")))?;
        if !resp.status().is_success() {
            return Err(AppError::bad_request(format!(
                "Cloudflare download failed with HTTP {}",
                resp.status()
            )));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| AppError::bad_request(format!("Failed reading cloudflared download: {e}")))?;

        tokio::fs::write(&tmp_path, &bytes)
            .await
            .map_err(|e| AppError::internal(format!("Failed writing cloudflared binary: {e}")))?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp_path, std::fs::Permissions::from_mode(0o755));
        }

        if target.exists() {
            let _ = tokio::fs::remove_file(&target).await;
        }
        tokio::fs::rename(&tmp_path, &target)
            .await
            .map_err(|e| AppError::internal(format!("Failed finalizing cloudflared binary: {e}")))?;

        if !check_cloudflared_bin(&target) {
            let _ = tokio::fs::remove_file(&target).await;
            return Err(AppError::bad_request(
                "Downloaded cloudflared binary failed verification.",
            ));
        }
    }

    // If Remote access is enabled with a Cloudflare mode, start/restart the tunnel immediately.
    let should_restart = {
        let guard = state.pairing.lock().await;
        guard.cfg.enabled
            && matches!(
                guard.cfg.tunnel_mode,
                TunnelMode::CloudflareQuick | TunnelMode::CloudflareToken
            )
    };
    if should_restart {
        let _ = start_runtime(&state).await;
    }

    let guard = state.pairing.lock().await;
    Ok(Json(build_status_json(&guard, &data_dir)))
}

async fn generate_code(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    ensure_loaded(&state).await;
    let needs_start = {
        let mut guard = state.pairing.lock().await;
        let code = format!("{:06}", rand::thread_rng().gen_range(100_000..1_000_000));
        guard.pending = Some(PendingCode {
            code,
            expires_at: Utc::now() + Duration::seconds(CODE_TTL_SECS),
        });
        if !guard.cfg.enabled {
            guard.cfg.enabled = true;
            true
        } else {
            guard.gateway_task.is_none()
        }
    };
    if needs_start {
        let cfg = state.pairing.lock().await.cfg.clone();
        persist(&state, &cfg).await;
        start_runtime(&state)
            .await
            .map_err(AppError::bad_request)?;
    }
    let data_dir = state.config.read().await.data_dir.clone();
    let guard = state.pairing.lock().await;
    Ok(Json(build_status_json(&guard, &data_dir)))
}

async fn revoke_device(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    ensure_loaded(&state).await;
    let snapshot = {
        let mut guard = state.pairing.lock().await;
        guard.cfg.devices.retain(|d| d.id != id);
        guard.cfg.clone()
    };
    persist(&state, &snapshot).await;
    let data_dir = state.config.read().await.data_dir.clone();
    let guard = state.pairing.lock().await;
    Ok(Json(build_status_json(&guard, &data_dir)))
}

/* ── Pairing Gateway Router (mounted on 0.0.0.0:<pairing_port>) ──────────── */

fn extract_pair_token(headers: &axum::http::HeaderMap, query: Option<&str>) -> Option<String> {
    if let Some(auth) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(tok) = auth.strip_prefix("Bearer ").map(str::trim) {
            if !tok.is_empty() {
                return Some(tok.to_string());
            }
        }
    }
    if let Some(tok) = headers.get("x-vcore-pair-token").and_then(|v| v.to_str().ok()) {
        let tok = tok.trim();
        if !tok.is_empty() {
            return Some(tok.to_string());
        }
    }
    if let Some(q) = query {
        for pair in q.split('&') {
            if let Some(val) = pair.strip_prefix("token=") {
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in raw.split(';') {
        let part = part.trim();
        if let Some(val) = part.strip_prefix("vcore_pair=") {
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
    }
    None
}

fn device_label_from_ua(ua: &str) -> String {
    let lower = ua.to_lowercase();
    let os = if lower.contains("iphone") {
        "iPhone"
    } else if lower.contains("ipad") {
        "iPad"
    } else if lower.contains("android") {
        "Android"
    } else if lower.contains("mac os") || lower.contains("macintosh") {
        "macOS"
    } else if lower.contains("windows") {
        "Windows"
    } else if lower.contains("linux") {
        "Linux"
    } else {
        "Device"
    };
    let browser = if lower.contains("edg/") {
        "Edge"
    } else if lower.contains("chrome/") {
        "Chrome"
    } else if lower.contains("firefox/") {
        "Firefox"
    } else if lower.contains("safari/") {
        "Safari"
    } else {
        "Browser"
    };
    format!("{os} · {browser}")
}

async fn redeem_pairing_code(
    state: &AppState,
    code: &str,
    user_agent: &str,
    custom_label: Option<&str>,
) -> Option<(String, String)> {
    let clean: String = code.chars().filter(|c| c.is_ascii_digit()).collect();
    if clean.len() != 6 {
        return None;
    }
    let snapshot_and_token = {
        let mut guard = state.pairing.lock().await;
        let ok = guard
            .pending
            .as_ref()
            .is_some_and(|p| p.code == clean && p.expires_at > Utc::now());
        if !ok {
            return None;
        }
        guard.pending = None;
        let device_id = new_uuid_v7();
        let token = format!("{}{}", new_uuid_v7().replace('-', ""), new_uuid_v7().replace('-', ""));
        let now = Utc::now().to_rfc3339();
        let label = custom_label
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(60).collect())
            .unwrap_or_else(|| device_label_from_ua(user_agent));
        guard.cfg.devices.push(PairedDevice {
            id: device_id.clone(),
            label,
            token: token.clone(),
            paired_at: now.clone(),
            last_seen: now,
        });
        (guard.cfg.clone(), device_id, token)
    };
    persist(state, &snapshot_and_token.0).await;
    Some((snapshot_and_token.1, snapshot_and_token.2))
}

async fn pair_landing(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if let Some(code) = q.get("code") {
        let ua = headers
            .get(header::USER_AGENT)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if let Some((_device_id, token)) = redeem_pairing_code(&state, code, ua, None).await {
            let mut resp = Redirect::to("/").into_response();
            let cookie = format!(
                "vcore_pair={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000"
            );
            if let Ok(val) = HeaderValue::from_str(&cookie) {
                resp.headers_mut().insert(header::SET_COOKIE, val);
            }
            return resp;
        }
    }
    Html(PAIR_GATE_HTML).into_response()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RedeemBody {
    code: String,
    device_name: Option<String>,
}

async fn pair_redeem_post(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(body): Json<RedeemBody>,
) -> Response {
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if let Some((device_id, token)) =
        redeem_pairing_code(&state, &body.code, ua, body.device_name.as_deref()).await
    {
        // Returns both HttpOnly cookie (for browsers) and bearer token (for native Android/iOS apps).
        let mut resp = Json(json!({
            "ok": true,
            "deviceId": device_id,
            "token": token,
            "tokenType": "Bearer",
        }))
        .into_response();
        let cookie = format!(
            "vcore_pair={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000"
        );
        if let Ok(val) = HeaderValue::from_str(&cookie) {
            resp.headers_mut().insert(header::SET_COOKIE, val);
        }
        return resp;
    }
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({ "error": "Invalid or expired pairing code." })),
    )
        .into_response()
}

async fn pairing_auth_middleware(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Response {
    let path = request.uri().path();
    if path == "/pair"
        || path == "/api/pairing/redeem"
        || crate::artifacts::is_ticketed_preview_path(path)
    {
        return next.run(request).await;
    }
    let valid = if let Some(tok) = extract_pair_token(request.headers(), request.uri().query()) {
        let mut guard = state.pairing.lock().await;
        if let Some(dev) = guard.cfg.devices.iter_mut().find(|d| d.token == tok) {
            dev.last_seen = Utc::now().to_rfc3339();
            true
        } else {
            false
        }
    } else {
        false
    };
    if !valid {
        if path.starts_with("/api/") || path.starts_with("/socket.io") {
            return (
                StatusCode::UNAUTHORIZED,
                Json(json!({ "error": "Device not paired. Open /pair to enter your 6-digit code." })),
            )
                .into_response();
        }
        return Html(PAIR_GATE_HTML).into_response();
    }
    next.run(request).await
}

fn content_type_for(path: &std::path::Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase().as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "woff2" => "font/woff2",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

async fn serve_spa(request: Request) -> Response {
    let Some(dist) = locate_ui_dist() else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            "VCORE UI build (ui/dist) not found. Run `npm run build` in ui/ first.",
        )
            .into_response();
    };
    let rel = request.uri().path().trim_start_matches('/');
    let mut candidate = dist.clone();
    let mut safe = true;
    for comp in std::path::Path::new(rel).components() {
        match comp {
            Component::Normal(seg) => candidate.push(seg),
            Component::CurDir => {}
            _ => {
                safe = false;
                break;
            }
        }
    }
    let target = if safe && !rel.is_empty() && candidate.is_file() {
        candidate
    } else {
        dist.join("index.html")
    };
    match tokio::fs::read(&target).await {
        Ok(bytes) => {
            let mut resp = bytes.into_response();
            resp.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static(content_type_for(&target)),
            );
            resp
        }
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

fn build_pairing_gateway_router(mut state: AppState) -> Router {
    let io_layer = crate::init_socket_io(&mut state);
    let api = crate::build_http_routes(state.clone());
    Router::new()
        .route("/pair", get(pair_landing))
        .route("/api/pairing/redeem", post(pair_redeem_post))
        .with_state(state.clone())
        .merge(api)
        .fallback(serve_spa)
        // Layer SocketIoLayer OUTSIDE the SPA fallback so `/socket.io/*`
        // never falls through to `serve_spa`, while keeping `pairing_auth_middleware`
        // outermost to protect Socket.IO handshakes as well.
        .layer(io_layer)
        .layer(middleware::from_fn_with_state(
            state,
            pairing_auth_middleware,
        ))
}

const PAIR_GATE_HTML: &str = r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Pair Device · VCORE Cowork</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0e0e10;color:#e4e4e7;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;padding:20px}
  .card{width:100%;max-width:380px;background:#16171a;border:1px solid #2a2c32;border-radius:16px;padding:24px;box-shadow:0 20px 50px rgba(0,0,0,.5)}
  h1{margin:0 0 6px;font-size:18px;font-weight:600}
  p{margin:0 0 18px;font-size:13px;color:#9ca3af;line-height:1.5}
  input{width:100%;height:48px;border-radius:10px;border:1px solid #373a42;background:#0e0e10;color:#fff;font-size:22px;letter-spacing:.35em;text-align:center;font-family:monospace;outline:none}
  input:focus{border-color:#e4e4e7}
  button{margin-top:12px;width:100%;height:40px;border:0;border-radius:10px;background:#e4e4e7;color:#111214;font-weight:600;font-size:13px;cursor:pointer}
  button:disabled{opacity:.45;cursor:default}
  .err{margin-top:10px;font-size:12px;color:#f28b82;min-height:16px;text-align:center}
</style>
</head>
<body>
<form class="card" id="f">
  <h1>Pair with VCORE Cowork</h1>
  <p>Enter the 6-digit pairing code shown in <strong>Settings → Pairing</strong> on your desktop.</p>
  <input id="c" inputmode="numeric" maxlength="6" placeholder="000000" autocomplete="one-time-code" autofocus required/>
  <button id="b" type="submit">Connect device</button>
  <div class="err" id="e"></div>
</form>
<script>
const f=document.getElementById('f'),c=document.getElementById('c'),e=document.getElementById('e'),b=document.getElementById('b');
f.addEventListener('submit',async ev=>{
  ev.preventDefault();e.textContent='';b.disabled=true;
  try{
    const r=await fetch('/api/pairing/redeem',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:c.value})});
    const j=await r.json();
    if(!r.ok){e.textContent=j.error||'Invalid code';b.disabled=false;return;}
    location.replace('/');
  }catch(err){e.textContent='Connection failed.';b.disabled=false;}
});
</script>
</body>
</html>"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn generates_max_validity_self_signed_tls_cert() {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let sans = vec!["192.168.1.50".to_string(), "127.0.0.1".to_string(), "localhost".to_string()];
        let (cert_pem, key_pem, meta) = generate_long_lived_self_signed_cert(&sans).unwrap();
        assert!(cert_pem.contains("BEGIN CERTIFICATE"));
        assert!(key_pem.contains("BEGIN PRIVATE KEY"));
        assert_eq!(meta.not_after, "9999-12-31");
        assert_eq!(meta.sans, sans);
        assert_eq!(meta.fingerprint.split(':').count(), 32);

        // Verify rustls + axum_server accept the generated cert & key cleanly.
        let cfg = axum_server::tls_rustls::RustlsConfig::from_pem(
            cert_pem.into_bytes(),
            key_pem.into_bytes(),
        )
        .await;
        assert!(cfg.is_ok(), "RustlsConfig rejected self-signed cert: {:?}", cfg.err());
    }
}
