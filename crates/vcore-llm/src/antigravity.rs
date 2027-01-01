//! Official Antigravity CLI (`agy`) subprocess adapter, auto-detection,
//! per-thread session resume, and quota usage reader.
//!
//! Uses only the documented headless CLI commands:
//! - `agy --version`
//! - `agy --input-format stream-json --output-format stream-json --disable-slash-commands [--conversation <id>]`
//! - `agy usage --json`
//!
//! Never probes internal desktop services or reads private credentials.

use anyhow::{anyhow, Result};
use base64::Engine;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha512};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::mpsc;

use crate::media::find_inline_media;
use crate::types::{DiscoveredModel, LlmEvent, LlmRequest, UsageStats};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyCliStatus {
    pub installed: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub install_hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyUsageItem {
    pub label: String,
    pub remaining_percent: f64,
    pub reset_at: Option<String>,
    pub reset_text: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyUsageGroup {
    pub name: String,
    pub items: Vec<AgyUsageItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyUsageStatus {
    pub installed: bool,
    pub available: bool,
    pub groups: Vec<AgyUsageGroup>,
    pub raw: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyInstallState {
    pub installing: bool,
    pub stage: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub error: Option<String>,
}

impl Default for AgyInstallState {
    fn default() -> Self {
        Self {
            installing: false,
            stage: None,
            downloaded_bytes: 0,
            total_bytes: None,
            error: None,
        }
    }
}

#[derive(Debug, Deserialize)]
struct AgyReleaseManifest {
    #[allow(dead_code)]
    version: String,
    url: String,
    sha512: String,
}

const AGY_MANIFEST_BASE: &str =
    "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";

const AGY_DOWNLOAD_UA: &str = "VCORE-Cowork-Desktop";

const INSTALL_HINT: &str =
    "Antigravity CLI (agy) is not installed. Click Download AGY CLI to install it automatically, then run `agy` in your terminal to sign in with Google.";

fn vcore_data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("VCORE_DATA_DIR").filter(|s| !s.is_empty()) {
        return PathBuf::from(dir);
    }
    if cfg!(windows) {
        if let Some(local) = std::env::var_os("LOCALAPPDATA").filter(|s| !s.is_empty()) {
            return PathBuf::from(local)
                .join("VCORE")
                .join("CoworkDesktop")
                .join("data");
        }
    } else if let Some(home) = std::env::var_os("HOME").filter(|s| !s.is_empty()) {
        return PathBuf::from(home).join(".vcore").join("data");
    }
    std::env::temp_dir().join("vcore-agy")
}

fn sessions_file_path() -> PathBuf {
    vcore_data_dir().join("agy-sessions.json")
}

fn load_sessions_from_disk() -> HashMap<String, String> {
    let path = sessions_file_path();
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return HashMap::new();
    };
    serde_json::from_str::<HashMap<String, String>>(&raw).unwrap_or_default()
}

fn save_sessions_to_disk(map: &HashMap<String, String>) {
    let path = sessions_file_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(map) {
        let _ = std::fs::write(&path, json);
    }
}

/// Maps VCORE thread key (`prompt_cache_key`) -> `agy` conversation ID so subsequent
/// turns resume the existing `agy` session across app restarts instead of resending full chat history.
fn session_map() -> &'static Mutex<HashMap<String, String>> {
    static MAP: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(load_sessions_from_disk()))
}

fn get_cached_session(thread_key: &str) -> Option<String> {
    session_map()
        .lock()
        .ok()
        .and_then(|m| m.get(thread_key).cloned())
}

fn set_cached_session(thread_key: &str, conversation_id: &str) {
    let trimmed = conversation_id.trim();
    if trimmed.is_empty() {
        return;
    }
    if let Ok(mut m) = session_map().lock() {
        if m.get(thread_key).map(String::as_str) != Some(trimmed) {
            m.insert(thread_key.to_string(), trimmed.to_string());
            save_sessions_to_disk(&m);
        }
    }
}

fn clear_cached_session(thread_key: &str) {
    if let Ok(mut m) = session_map().lock() {
        if m.remove(thread_key).is_some() {
            save_sessions_to_disk(&m);
        }
    }
}

fn ext_for_mime(mime: &str) -> &'static str {
    match mime.to_ascii_lowercase().as_str() {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "application/pdf" => "pdf",
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/wav" => "wav",
        "video/mp4" => "mp4",
        _ => "bin",
    }
}

/// Decode inline `![name](data:...;base64,...)` attachments into local files under
/// `<VCORE_DATA_DIR>/agy-attachments/<thread>/` and replace the huge base64 blob
/// with `[Attached file: <full_path>]` so `agy` can inspect them directly without
/// exceeding OS command-line argument limits.
fn materialize_inline_attachments(raw: &str, thread_key: Option<&str>) -> String {
    let media = find_inline_media(raw);
    if media.is_empty() {
        return raw.to_string();
    }

    let safe_thread: String = thread_key
        .unwrap_or("default")
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .take(48)
        .collect();
    let dir = vcore_data_dir().join("agy-attachments").join(safe_thread);
    let _ = std::fs::create_dir_all(&dir);

    let mut out = String::with_capacity(raw.len().min(4096));
    let mut cursor = 0usize;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);

    for (idx, item) in media.into_iter().enumerate() {
        if item.start > cursor {
            out.push_str(&raw[cursor..item.start]);
        }
        let clean_name: String = item
            .name
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' { c } else { '_' })
            .take(48)
            .collect();
        let ext = ext_for_mime(&item.mime);
        let filename = if clean_name.is_empty() {
            format!("attachment-{stamp}-{idx}.{ext}")
        } else if clean_name.contains('.') {
            format!("{stamp}-{idx}-{clean_name}")
        } else {
            format!("{stamp}-{idx}-{clean_name}.{ext}")
        };
        let file_path = dir.join(filename);
        if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(item.b64.trim()) {
            if std::fs::write(&file_path, bytes).is_ok() {
                out.push_str(&format!("[Attached file: {}]", file_path.display()));
            } else {
                out.push_str(&format!("[Attached {} ({})]", item.name, item.mime));
            }
        } else {
            out.push_str(&format!("[Attached {} ({})]", item.name, item.mime));
        }
        cursor = item.end;
    }
    if cursor < raw.len() {
        out.push_str(&raw[cursor..]);
    }
    out
}

/// Locate the `agy` CLI binary in `PATH` or standard user install directories.
pub fn resolve_agy_cli_path() -> Option<PathBuf> {
    let names: &[&str] = if cfg!(windows) {
        &["agy.exe", "agy.cmd", "agy.bat", "agy"]
    } else {
        &["agy"]
    };

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in names {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    let mut fallbacks: Vec<PathBuf> = Vec::new();
    if cfg!(windows) {
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let local = PathBuf::from(local);
            fallbacks.push(local.join("agy").join("bin").join("agy.exe"));
            fallbacks.push(local.join("Programs").join("antigravity").join("agy.exe"));
            fallbacks.push(local.join("Programs").join("Antigravity").join("agy.exe"));
            fallbacks.push(local.join("antigravity-cli").join("agy.exe"));
        }
        if let Some(home) = std::env::var_os("USERPROFILE") {
            let home = PathBuf::from(home);
            fallbacks.push(home.join(".local").join("bin").join("agy.exe"));
            fallbacks.push(home.join(".gemini").join("antigravity-cli").join("bin").join("agy.exe"));
        }
    } else {
        fallbacks.push(PathBuf::from("/usr/local/bin/agy"));
        fallbacks.push(PathBuf::from("/opt/homebrew/bin/agy"));
        if let Some(home) = std::env::var_os("HOME") {
            let home = PathBuf::from(home);
            fallbacks.push(home.join(".local").join("bin").join("agy"));
            fallbacks.push(home.join(".gemini").join("antigravity-cli").join("bin").join("agy"));
        }
    }

    fallbacks.into_iter().find(|p| p.is_file())
}

/// Check whether `agy` CLI is installed and read its version via `agy --version`.
pub async fn detect_agy_cli() -> AgyCliStatus {
    let Some(path) = resolve_agy_cli_path() else {
        return AgyCliStatus {
            installed: false,
            path: None,
            version: None,
            install_hint: Some(INSTALL_HINT.to_string()),
        };
    };

    let mut cmd = Command::new(&path);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000);
    }

    let version = match tokio::time::timeout(std::time::Duration::from_secs(5), cmd.output()).await {
        Ok(Ok(out)) if out.status.success() => {
            let txt = String::from_utf8_lossy(&out.stdout);
            txt.lines()
                .map(str::trim)
                .find(|l| !l.is_empty())
                .map(str::to_string)
        }
        _ => None,
    };

    AgyCliStatus {
        installed: true,
        path: Some(path.to_string_lossy().to_string()),
        version,
        install_hint: None,
    }
}

fn agy_install_state_lock() -> &'static Mutex<AgyInstallState> {
    static STATE: OnceLock<Mutex<AgyInstallState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(AgyInstallState::default()))
}

fn set_install_state(f: impl FnOnce(&mut AgyInstallState)) {
    if let Ok(mut guard) = agy_install_state_lock().lock() {
        f(&mut guard);
    }
}

/// Snapshot of the background Antigravity CLI download/install task.
pub fn agy_install_state() -> AgyInstallState {
    agy_install_state_lock()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

/// Directory where the bundled downloader places `agy` (matches the official installer).
fn agy_install_dir() -> Result<PathBuf> {
    if cfg!(windows) {
        if let Some(local) = std::env::var_os("LOCALAPPDATA").filter(|s| !s.is_empty()) {
            return Ok(PathBuf::from(local).join("agy").join("bin"));
        }
        if let Some(home) = std::env::var_os("USERPROFILE").filter(|s| !s.is_empty()) {
            return Ok(PathBuf::from(home).join(".local").join("bin"));
        }
    } else if let Some(home) = std::env::var_os("HOME").filter(|s| !s.is_empty()) {
        return Ok(PathBuf::from(home).join(".local").join("bin"));
    }
    Err(anyhow!(
        "Could not determine a user install directory for the Antigravity CLI."
    ))
}

fn agy_manifest_platform() -> Result<&'static str> {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        Ok("windows_amd64")
    }
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    {
        Ok("windows_arm64")
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        Ok("linux_amd64")
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        Ok("linux_arm64")
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        Ok("darwin_arm64")
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        Ok("darwin_amd64")
    }
    #[cfg(not(any(
        all(target_os = "windows", any(target_arch = "x86_64", target_arch = "aarch64")),
        all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")),
        all(target_os = "macos", any(target_arch = "x86_64", target_arch = "aarch64")),
    )))]
    {
        Err(anyhow!(
            "Automatic Antigravity CLI download is not available for this platform."
        ))
    }
}

fn cleanup_partial_downloads(dir: &Path) {
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with(".agy-download.") {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
}

/// Extract the `antigravity` binary from the official `.tar.gz` archive.
fn extract_tar_gz_binary(archive: &Path, dest: &Path) -> Result<()> {
    use std::io::{Read, Write};

    let file = std::fs::File::open(archive)?;
    let mut decoder = flate2::read::GzDecoder::new(std::io::BufReader::new(file));
    let mut header = [0u8; 512];

    loop {
        match decoder.read_exact(&mut header) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(anyhow!("Failed to read archive: {e}")),
        }
        if header.iter().all(|b| *b == 0) {
            break;
        }
        let name_end = header[..100].iter().position(|b| *b == 0).unwrap_or(100);
        let name = String::from_utf8_lossy(&header[..name_end]).to_string();
        let size_text = String::from_utf8_lossy(&header[124..136]);
        let size_text = size_text.trim_matches(|c: char| c == '\0' || c == ' ');
        let size = u64::from_str_radix(size_text, 8).unwrap_or(0);
        let typeflag = header[156];
        let is_regular = typeflag == b'0' || typeflag == 0;
        let file_name = name.rsplit('/').next().unwrap_or("");

        if is_regular && (file_name == "antigravity" || file_name == "agy") {
            let mut out = std::fs::File::create(dest)?;
            let mut remaining = size;
            let mut buf = [0u8; 8192];
            while remaining > 0 {
                let to_read = remaining.min(buf.len() as u64) as usize;
                decoder.read_exact(&mut buf[..to_read])?;
                out.write_all(&buf[..to_read])?;
                remaining -= to_read as u64;
            }
            out.flush()?;
            return Ok(());
        }

        // Skip the file payload plus tar block padding.
        let mut remaining = size.div_ceil(512) * 512;
        let mut buf = [0u8; 8192];
        while remaining > 0 {
            let to_read = remaining.min(buf.len() as u64) as usize;
            decoder.read_exact(&mut buf[..to_read])?;
            remaining -= to_read as u64;
        }
    }

    Err(anyhow!(
        "The downloaded Antigravity CLI archive did not contain an `antigravity` binary."
    ))
}

async fn run_agy_install() -> Result<AgyCliStatus> {
    use tokio::io::AsyncWriteExt;

    if resolve_agy_cli_path().is_some() {
        set_install_state(|s| {
            s.installing = false;
            s.stage = Some("installed".to_string());
            s.error = None;
        });
        return Ok(detect_agy_cli().await);
    }

    let platform = agy_manifest_platform()?;
    set_install_state(|s| {
        s.stage = Some("Fetching release manifest...".to_string());
        s.downloaded_bytes = 0;
        s.total_bytes = None;
        s.error = None;
    });

    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(30))
        .user_agent(AGY_DOWNLOAD_UA)
        .build()
        .map_err(|e| anyhow!("HTTP client error: {e}"))?;

    let manifest_url = format!("{AGY_MANIFEST_BASE}/{platform}.json");
    let resp = client
        .get(&manifest_url)
        .send()
        .await
        .map_err(|e| anyhow!("Failed to fetch Antigravity CLI release manifest: {e}"))?;
    if !resp.status().is_success() {
        return Err(anyhow!(
            "Antigravity CLI release manifest request failed with HTTP {}",
            resp.status()
        ));
    }
    let manifest: AgyReleaseManifest = resp
        .json()
        .await
        .map_err(|e| anyhow!("Invalid Antigravity CLI release manifest: {e}"))?;
    let expected_sha = manifest.sha512.trim().to_ascii_lowercase();
    if manifest.url.trim().is_empty() || expected_sha.is_empty() {
        return Err(anyhow!(
            "Antigravity CLI release manifest is missing download URL or checksum."
        ));
    }
    let is_tar_gz = manifest.url.to_ascii_lowercase().ends_with(".tar.gz");

    let target_dir = agy_install_dir()?;
    tokio::fs::create_dir_all(&target_dir)
        .await
        .map_err(|e| anyhow!("Failed to create {}: {e}", target_dir.display()))?;
    let binary_name = if cfg!(windows) { "agy.exe" } else { "agy" };
    let target_path = target_dir.join(binary_name);
    let tmp_path = target_dir.join(if is_tar_gz {
        ".agy-download.tar.gz.part"
    } else {
        ".agy-download.exe.part"
    });

    set_install_state(|s| {
        s.stage = Some("Downloading Antigravity CLI...".to_string());
    });
    let resp = client
        .get(&manifest.url)
        .send()
        .await
        .map_err(|e| anyhow!("Failed to start Antigravity CLI download: {e}"))?;
    if !resp.status().is_success() {
        return Err(anyhow!(
            "Antigravity CLI download failed with HTTP {}",
            resp.status()
        ));
    }
    let total = resp.content_length();
    set_install_state(|s| {
        s.total_bytes = total;
        s.downloaded_bytes = 0;
    });

    let mut file = tokio::fs::File::create(&tmp_path)
        .await
        .map_err(|e| anyhow!("Failed to create download temp file: {e}"))?;
    let mut hasher = Sha512::new();
    let mut downloaded: u64 = 0;
    let mut stream = resp.bytes_stream();
    while let Some(item) = stream.next().await {
        let chunk = item.map_err(|e| anyhow!("Antigravity CLI download interrupted: {e}"))?;
        file.write_all(&chunk)
            .await
            .map_err(|e| anyhow!("Failed to write downloaded binary: {e}"))?;
        hasher.update(&chunk);
        downloaded += chunk.len() as u64;
        set_install_state(|s| s.downloaded_bytes = downloaded);
    }
    file.flush().await.ok();
    drop(file);

    set_install_state(|s| {
        s.stage = Some("Verifying SHA-512 checksum...".to_string());
    });
    let actual_sha = hex::encode(hasher.finalize());
    if actual_sha != expected_sha {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(anyhow!(
            "Security halt: the downloaded Antigravity CLI failed checksum verification."
        ));
    }

    set_install_state(|s| {
        s.stage = Some("Installing Antigravity CLI...".to_string());
    });
    if is_tar_gz {
        let archive = tmp_path.clone();
        let dest = target_path.clone();
        tokio::task::spawn_blocking(move || extract_tar_gz_binary(&archive, &dest))
            .await
            .map_err(|e| anyhow!("Extraction task failed: {e}"))??;
        let _ = tokio::fs::remove_file(&tmp_path).await;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(
                &target_path,
                std::fs::Permissions::from_mode(0o755),
            );
        }
    } else {
        if target_path.exists() {
            let _ = tokio::fs::remove_file(&target_path).await;
        }
        tokio::fs::rename(&tmp_path, &target_path).await.map_err(|e| {
            let _ = std::fs::remove_file(&tmp_path);
            anyhow!("Failed to move Antigravity CLI into place: {e}")
        })?;
    }

    set_install_state(|s| {
        s.stage = Some("Configuring shell environment...".to_string());
    });
    let mut cmd = Command::new(&target_path);
    cmd.arg("install")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000);
    }
    let _ = tokio::time::timeout(std::time::Duration::from_secs(30), cmd.status()).await;

    set_install_state(|s| {
        s.installing = false;
        s.stage = Some("installed".to_string());
        s.error = None;
        s.downloaded_bytes = downloaded;
    });

    Ok(detect_agy_cli().await)
}

/// Kick off the background download + install of the official Antigravity CLI.
/// Returns the current installation state immediately.
pub fn start_agy_install() -> AgyInstallState {
    {
        let Ok(mut guard) = agy_install_state_lock().lock() else {
            return agy_install_state();
        };
        if guard.installing {
            return guard.clone();
        }
        if resolve_agy_cli_path().is_some() {
            guard.installing = false;
            guard.stage = Some("installed".to_string());
            guard.error = None;
            return guard.clone();
        }
        *guard = AgyInstallState {
            installing: true,
            stage: Some("Starting download...".to_string()),
            downloaded_bytes: 0,
            total_bytes: None,
            error: None,
        };
    }

    tokio::spawn(async {
        if let Err(err) = run_agy_install().await {
            if let Ok(dir) = agy_install_dir() {
                cleanup_partial_downloads(&dir);
            }
            set_install_state(|s| {
                s.installing = false;
                s.stage = None;
                s.error = Some(err.to_string());
            });
        }
    });

    agy_install_state()
}

/// Query quota usage from `agy usage --json` (available in Antigravity CLI >= 1.5.22).
pub async fn fetch_agy_usage() -> AgyUsageStatus {
    let Some(path) = resolve_agy_cli_path() else {
        return AgyUsageStatus {
            installed: false,
            available: false,
            groups: Vec::new(),
            raw: None,
            error: Some(INSTALL_HINT.to_string()),
        };
    };

    let mut cmd = Command::new(&path);
    cmd.arg("usage")
        .arg("--json")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000);
    }

    let out = match tokio::time::timeout(std::time::Duration::from_secs(10), cmd.output()).await {
        Ok(Ok(o)) => o,
        Ok(Err(e)) => {
            return AgyUsageStatus {
                installed: true,
                available: false,
                groups: Vec::new(),
                raw: None,
                error: Some(format!("Failed to run `agy usage --json`: {e}")),
            };
        }
        Err(_) => {
            return AgyUsageStatus {
                installed: true,
                available: false,
                groups: Vec::new(),
                raw: None,
                error: Some("Timed out waiting for `agy usage --json`.".to_string()),
            };
        }
    };

    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();

    if !out.status.success() {
        return AgyUsageStatus {
            installed: true,
            available: false,
            groups: Vec::new(),
            raw: if stdout.is_empty() { None } else { Some(stdout) },
            error: Some(if !stderr.is_empty() {
                stderr
            } else {
                format!("`agy usage --json` exited with status {:?}", out.status.code())
            }),
        };
    }

    let groups = parse_agy_usage_output(&stdout);
    if !groups.is_empty() {
        return AgyUsageStatus {
            installed: true,
            available: true,
            groups,
            raw: None,
            error: None,
        };
    }

    AgyUsageStatus {
        installed: true,
        available: !stdout.is_empty(),
        groups: Vec::new(),
        raw: None,
        error: None,
    }
}

fn parse_agy_usage_output(stdout: &str) -> Vec<AgyUsageGroup> {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }

    // 1. Pure JSON output
    if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
        let groups = parse_usage_json(&val);
        if !groups.is_empty() {
            return groups;
        }
    }

    // 2. Embedded JSON objects (e.g. JSONL or text prefix + JSON payload)
    for (idx, ch) in trimmed.char_indices() {
        if ch == '{' {
            let slice = &trimmed[idx..];
            let mut stream = serde_json::Deserializer::from_str(slice).into_iter::<Value>();
            if let Some(Ok(val)) = stream.next() {
                let groups = parse_usage_json(&val);
                if !groups.is_empty() {
                    return groups;
                }
            }
        }
    }

    // 3. Plain-text / tab-separated quota lines (e.g. "Gemini\tWeekly\t68%\t2026-12-29")
    parse_usage_text_lines(trimmed)
}

fn parse_usage_text_lines(text: &str) -> Vec<AgyUsageGroup> {
    let mut groups: Vec<AgyUsageGroup> = Vec::new();
    let mut current_group: Option<String> = None;

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty()
            || line.starts_with('{')
            || line.starts_with('}')
            || line.starts_with('[')
            || line.starts_with(']')
            || line.starts_with('"')
        {
            continue;
        }

        // Tab-separated columns:
        // - 3+ cols: <group>\t<window>\t<percent>[%\t<reset>]
        // - 2 cols: <window>\t<percent>% (under current_group or "Antigravity Quota")
        if line.contains('\t') {
            let cols: Vec<&str> = line
                .split('\t')
                .map(str::trim)
                .filter(|c| !c.is_empty())
                .collect();
            if cols.len() >= 3 {
                if let Some(pct) = parse_percent_token(cols[2]) {
                    let group_name = cols[0].to_string();
                    let label = cols[1].to_string();
                    let reset = cols.get(3).map(|s| (*s).to_string());
                    push_usage_group_item(&mut groups, group_name, label, pct, reset);
                    continue;
                }
            }
            if cols.len() >= 2 {
                if let Some(pct) = parse_percent_token(cols[1]) {
                    let group_name = current_group
                        .clone()
                        .unwrap_or_else(|| "Antigravity Quota".to_string());
                    let label = cols[0].to_string();
                    let reset = cols.get(2).map(|s| (*s).to_string());
                    push_usage_group_item(&mut groups, group_name, label, pct, reset);
                    continue;
                }
            }
        }

        // Colon-separated line: "<window>: <percent>% [(reset ...)]"
        if let Some((lhs, rhs)) = line.split_once(':') {
            let rhs_trim = rhs.trim();
            if let Some(pct) = parse_percent_token(rhs_trim) {
                let group_name = current_group
                    .clone()
                    .unwrap_or_else(|| "Antigravity Quota".to_string());
                let reset = extract_reset_suffix(rhs_trim);
                push_usage_group_item(&mut groups, group_name, lhs.trim().to_string(), pct, reset);
                continue;
            }
        }

        // Standalone section header (short non-sentence line without digits/percent)
        if !line.contains('%') && !line.contains(':') && line.len() <= 48 {
            current_group = Some(line.to_string());
        }
    }

    groups
}

fn parse_percent_token(s: &str) -> Option<f64> {
    let pct_idx = s.find('%')?;
    let before = s[..pct_idx].trim();
    let num_str = before
        .rsplit(|c: char| !c.is_ascii_digit() && c != '.')
        .next()
        .unwrap_or("");
    let val: f64 = num_str.parse().ok()?;
    if (0.0..=100.0).contains(&val) {
        Some(val)
    } else {
        None
    }
}

fn extract_reset_suffix(s: &str) -> Option<String> {
    let pct_idx = s.find('%')?;
    let rest = s[pct_idx + 1..].trim().trim_matches(|c| c == '(' || c == ')' || c == '-');
    let rest = rest.trim();
    if rest.is_empty() {
        None
    } else {
        Some(rest.to_string())
    }
}

fn push_usage_group_item(
    groups: &mut Vec<AgyUsageGroup>,
    group_name: String,
    label: String,
    remaining_percent: f64,
    reset: Option<String>,
) {
    let (reset_at, reset_text) = match reset {
        Some(r) if r.len() >= 10 && r.as_bytes().get(4) == Some(&b'-') && r.as_bytes().get(7) == Some(&b'-') => {
            (Some(r), None)
        }
        Some(r) => (None, Some(r)),
        None => (None, None),
    };
    let item = AgyUsageItem {
        label,
        remaining_percent,
        reset_at,
        reset_text,
    };
    if let Some(existing) = groups.iter_mut().find(|g| g.name == group_name) {
        existing.items.push(item);
    } else {
        groups.push(AgyUsageGroup {
            name: group_name,
            items: vec![item],
        });
    }
}

fn parse_usage_json(val: &Value) -> Vec<AgyUsageGroup> {
    let mut groups: Vec<AgyUsageGroup> = Vec::new();

    // Shape A: { groups: [{ name, items|limits|buckets: [...] }] }
    let raw_groups = val
        .get("groups")
        .or_else(|| val.get("quotas"))
        .or_else(|| val.get("buckets"))
        .and_then(|v| v.as_array());

    if let Some(arr) = raw_groups {
        // Check if items inside are already grouped or flat buckets.
        let mut flat_items: Vec<AgyUsageItem> = Vec::new();
        for entry in arr {
            if let Some(sub) = entry
                .get("items")
                .or_else(|| entry.get("limits"))
                .or_else(|| entry.get("windows"))
                .or_else(|| entry.get("buckets"))
                .and_then(|v| v.as_array())
            {
                let name = entry
                    .get("name")
                    .or_else(|| entry.get("label"))
                    .or_else(|| entry.get("group"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("Usage")
                    .to_string();
                let items: Vec<AgyUsageItem> = sub.iter().filter_map(parse_usage_item).collect();
                if !items.is_empty() {
                    groups.push(AgyUsageGroup { name, items });
                }
            } else if let Some(item) = parse_usage_item(entry) {
                flat_items.push(item);
            }
        }
        if groups.is_empty() && !flat_items.is_empty() {
            groups.push(AgyUsageGroup {
                name: "Antigravity Quota".to_string(),
                items: flat_items,
            });
        }
    }

    groups
}

fn parse_usage_item(entry: &Value) -> Option<AgyUsageItem> {
    let label = entry
        .get("label")
        .or_else(|| entry.get("name"))
        .or_else(|| entry.get("window"))
        .or_else(|| entry.get("bucket"))
        .and_then(|v| v.as_str())
        .unwrap_or("Limit")
        .to_string();

    let remaining_percent = if let Some(f) = entry
        .get("remaining_fraction")
        .or_else(|| entry.get("remainingFraction"))
        .and_then(|v| v.as_f64())
    {
        (f * 100.0).clamp(0.0, 100.0)
    } else if let Some(p) = entry
        .get("remaining_percent")
        .or_else(|| entry.get("remainingPercent"))
        .and_then(|v| v.as_f64())
    {
        p.clamp(0.0, 100.0)
    } else if let Some(used) = entry
        .get("used_fraction")
        .or_else(|| entry.get("usedFraction"))
        .and_then(|v| v.as_f64())
    {
        ((1.0 - used) * 100.0).clamp(0.0, 100.0)
    } else {
        return None;
    };

    let reset_at = entry
        .get("reset_time")
        .or_else(|| entry.get("resetTime"))
        .or_else(|| entry.get("reset_at"))
        .or_else(|| entry.get("resetAt"))
        .and_then(|v| v.as_str())
        .map(str::to_string);

    let reset_text = entry
        .get("reset_text")
        .or_else(|| entry.get("resetText"))
        .and_then(|v| v.as_str())
        .map(str::to_string);

    Some(AgyUsageItem {
        label,
        remaining_percent,
        reset_at,
        reset_text,
    })
}

/// Official Antigravity fallback model list (used when `agy models` is unavailable).
pub fn builtin_models() -> Vec<DiscoveredModel> {
    let specs: &[(&str, &str)] = &[
        ("gemini-4-neon", "Gemini Neon"),
        ("gemini-4-carbon", "Gemini Carbon"),
        ("gemini-helium", "Gemini Helium"),
        ("gemini-4-hydrogen", "Gemini Hydrogen"),
        ("orchestrator", "Orchestrator"),
        ("claude-opus-5.5", "Claude Opus 5.5"),
        ("claude-sonnet-5.5", "Claude Sonnet 5.5"),
    ];
    specs
        .iter()
        .map(|(id, name)| DiscoveredModel {
            id: (*id).to_string(),
            display_name: Some((*name).to_string()),
            context_window: None,
            max_tokens: None,
            is_vision: true,
            supports_pdf: false,
            supports_audio: false,
            supports_video: false,
            supports_image_gen: false,
            context_source: "catalog".to_string(),
        })
        .collect()
}

/// Discover models live from `agy models` when installed, falling back to `builtin_models()`.
pub async fn discover_agy_models() -> Vec<DiscoveredModel> {
    let Some(path) = resolve_agy_cli_path() else {
        return builtin_models();
    };

    let mut cmd = Command::new(&path);
    cmd.arg("models")
        .arg("--json")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000);
    }

    if let Ok(Ok(out)) = tokio::time::timeout(std::time::Duration::from_secs(8), cmd.output()).await {
        if out.status.success() {
            let txt = String::from_utf8_lossy(&out.stdout);
            if let Ok(val) = serde_json::from_str::<Value>(txt.trim()) {
                let parsed = parse_agy_models_json(&val);
                if !parsed.is_empty() {
                    return parsed;
                }
            }
        }
    }

    builtin_models()
}

fn parse_agy_models_json(val: &Value) -> Vec<DiscoveredModel> {
    let arr = val
        .as_array()
        .or_else(|| val.get("models").and_then(|v| v.as_array()))
        .or_else(|| val.get("data").and_then(|v| v.as_array()));
    let Some(list) = arr else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for item in list {
        let id = if let Some(s) = item.as_str() {
            s.trim().to_string()
        } else if let Some(s) = item
            .get("id")
            .or_else(|| item.get("slug"))
            .or_else(|| item.get("model"))
            .and_then(|v| v.as_str())
        {
            s.trim().to_string()
        } else {
            continue;
        };
        if id.is_empty() {
            continue;
        }
        let display_name = item
            .get("name")
            .or_else(|| item.get("displayName"))
            .or_else(|| item.get("display_name"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != id)
            .map(str::to_string);
        out.push(DiscoveredModel {
            id,
            display_name,
            context_window: item
                .get("contextWindow")
                .or_else(|| item.get("context_window"))
                .and_then(|v| v.as_i64()),
            max_tokens: item
                .get("maxTokens")
                .or_else(|| item.get("max_tokens"))
                .and_then(|v| v.as_i64()),
            is_vision: true,
            supports_pdf: false,
            supports_audio: false,
            supports_video: false,
            supports_image_gen: false,
            context_source: "api".to_string(),
        });
    }
    out
}

pub(crate) fn apply_thinking_level_suffix(model_id: &str, thinking_level: Option<&str>) -> String {
    let lower = model_id.to_ascii_lowercase();
    if lower == "orchestrator"
        || lower.ends_with("-low")
        || lower.ends_with("-medium")
        || lower.ends_with("-high")
        || lower.ends_with("-xhigh")
    {
        return model_id.to_string();
    }
    let Some(level) = thinking_level.map(str::trim).filter(|s| !s.is_empty()) else {
        return model_id.to_string();
    };
    let suffix = match level.to_ascii_lowercase().as_str() {
        "low" | "minimal" => Some("low"),
        "medium" | "med" => Some("medium"),
        "high" => Some("high"),
        "xhigh" | "extra" | "max" => Some("xhigh"),
        _ => None,
    };
    match suffix {
        Some(s) => format!("{model_id}-{s}"),
        None => model_id.to_string(),
    }
}

/// Extract a valid local workspace directory from VCORE's system prompt, if present.
fn extract_workspace_cwd(system_prompt: &str) -> Option<PathBuf> {
    let markers = [
        "working directory:",
        "workspace directory:",
        "workspace folder:",
        "project folder:",
        "workspace root:",
        "cwd:",
    ];
    for line in system_prompt.lines() {
        let trimmed = line.trim().trim_start_matches(['-', '*', ' ']);
        let lower = trimmed.to_ascii_lowercase();
        for marker in markers {
            if let Some(idx) = lower.find(marker) {
                let candidate = trimmed[idx + marker.len()..]
                    .trim()
                    .trim_matches(['`', '"', '\'', ',']);
                let p = Path::new(candidate);
                if p.is_absolute() && p.is_dir() {
                    return Some(p.to_path_buf());
                }
            }
        }
    }
    None
}

fn format_messages_for_cli(req: &LlmRequest, resuming: bool) -> String {
    // Slim prompt policy for Antigravity Built-in (`agy` CLI):
    // `agy` already brings its own system prompt, workspace awareness (via `cwd`),
    // and native tools - do NOT forward VCORE's large internal tool system prompt,
    // which would waste tokens on Turn 1.
    //
    // When resuming an existing `agy` conversation (`--conversation <id>`), only send
    // the newest user turn.
    if resuming {
        if let Some(last_user) = req.messages.iter().rev().find(|m| m.role == "user") {
            let text = last_user.content.trim();
            if !text.is_empty() {
                return text.to_string();
            }
        }
    }

    if req.messages.len() == 1 && req.messages[0].role == "user" {
        return req.messages[0].content.trim().to_string();
    }

    let mut parts: Vec<String> = Vec::new();
    for msg in &req.messages {
        let role_label = match msg.role.as_str() {
            "user" => "User",
            "assistant" => "Assistant",
            "tool" => "Tool",
            _ => continue,
        };
        let text = msg.content.trim();
        if !text.is_empty() {
            parts.push(format!("{role_label}:\n{text}"));
        }
    }
    parts.join("\n\n")
}

fn summarize_tool_args(args: Option<&Value>) -> String {
    let Some(v) = args else {
        return String::new();
    };
    let keys = ["path", "file_path", "filePath", "command", "cmd", "query", "pattern", "url"];
    for k in keys {
        if let Some(s) = v.get(k).and_then(|x| x.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
            let short: String = s.chars().take(80).collect();
            return format!(": {short}");
        }
    }
    String::new()
}

/// Extract live reasoning / thinking or tool-execution status from `agy --output-format stream-json`
/// so VCORE's Thinking/Working fold shows what `agy` is editing or running in real time.
fn extract_stream_json_thinking(val: &Value) -> Option<String> {
    if let Some(t) = val
        .get("thought")
        .or_else(|| val.get("thinking"))
        .or_else(|| val.get("reasoning"))
        .or_else(|| val.get("thinking_delta"))
        .or_else(|| val.get("thinkingDelta"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    {
        return Some(t.to_string());
    }

    let ev_type = val
        .get("type")
        .or_else(|| val.get("event"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    if ev_type.contains("thought") || ev_type.contains("thinking") || ev_type.contains("reasoning") {
        if let Some(t) = val
            .get("delta")
            .or_else(|| val.get("text"))
            .or_else(|| val.get("content"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        {
            return Some(t.to_string());
        }
    }

    // Tool call / execution progress events (e.g. edit_file, run_command, read_file, grep)
    let tool_obj = val
        .get("tool_call")
        .or_else(|| val.get("toolCall"))
        .or_else(|| val.get("tool_use"))
        .or_else(|| val.get("toolUse"))
        .or_else(|| {
            if ev_type.contains("tool") || ev_type.contains("function_call") {
                Some(val)
            } else {
                None
            }
        });

    if let Some(t) = tool_obj {
        if let Some(name) = t
            .get("name")
            .or_else(|| t.get("tool"))
            .or_else(|| t.get("tool_name"))
            .or_else(|| t.get("toolName"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let detail = summarize_tool_args(
                t.get("args")
                    .or_else(|| t.get("arguments"))
                    .or_else(|| t.get("input"))
                    .or_else(|| t.get("parameters")),
            );
            return Some(format!("\n• {name}{detail}\n"));
        }
    }

    None
}

fn extract_stream_json_delta(val: &Value, saw_output: bool) -> (Option<String>, Option<String>) {
    let step = val.get("step_update");
    let result = val.get("result").filter(|r| r.is_object());
    let conv_id = val
        .get("conversation_id")
        .or_else(|| val.get("conversationId"))
        .or_else(|| val.get("session_id"))
        .or_else(|| val.get("sessionId"))
        .or_else(|| result?.get("conversation_id"))
        .or_else(|| step?.get("conversation_id"))
        .and_then(|v| v.as_str())
        .map(str::to_string);

    // AGY 1.6.7 repeats the full response in its final result. Only use it
    // when the CLI did not stream any answer text.
    if let Some(result) = result {
        let response = result.get("response").and_then(Value::as_str);
        return (conv_id, response.filter(|_| !saw_output).map(str::to_owned));
    }
    if let Some(step) = step {
        let text = step.get("text_delta").and_then(Value::as_str)
            .filter(|_| step["step_type"] == "agent_response");
        return (conv_id, text.map(str::to_owned));
    }

    let text = val
        .get("delta")
        .and_then(|v| v.as_str())
        .or_else(|| val.get("text").and_then(|v| v.as_str()))
        .or_else(|| val.get("response").and_then(|v| v.as_str()))
        .or_else(|| {
            val.get("content")
                .and_then(|v| v.as_str())
        })
        .map(str::to_string);

    (conv_id, text)
}

fn stream_error(val: &Value) -> Option<String> {
    let result = val.get("result").filter(|r| r.is_object()).unwrap_or(val);
    let status = result.get("status").and_then(Value::as_str).unwrap_or("");
    let error = result.get("error").filter(|v| {
        v.as_str().is_some_and(|s| !s.trim().is_empty()) || v.is_object() || v.as_bool() == Some(true)
    });
    if val["event"] != "error" && val["type"] != "error" && error.is_none()
        && !matches!(status.to_ascii_uppercase().as_str(), "FAILED" | "FAILURE" | "ERROR" | "CANCELLED" | "CANCELED" | "TIMEOUT")
    {
        return None;
    }
    let detail = error.and_then(Value::as_str)
        .or_else(|| error?.get("message")?.as_str())
        .or_else(|| result.get("message")?.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(if status.is_empty() { "Request failed" } else { status });
    Some(detail.to_owned())
}

fn extract_stream_json_usage(val: &Value) -> Option<UsageStats> {
    let u = val
        .get("usage")
        .or_else(|| val.pointer("/result/usage"))
        .or_else(|| val.get("stats").and_then(|s| s.get("usage")))
        .or_else(|| val.get("metadata").and_then(|m| m.get("usage")))?;

    let pick = |keys: &[&str]| -> u64 {
        for k in keys {
            if let Some(n) = u.get(*k).and_then(|v| v.as_u64()) {
                return n;
            }
        }
        0
    };

    let input_tokens = pick(&["input_tokens", "inputTokens", "prompt_tokens", "promptTokens"]);
    let output_tokens = pick(&["output_tokens", "outputTokens", "completion_tokens", "completionTokens"]);
    let reasoning_tokens = pick(&["reasoning_tokens", "reasoningTokens", "thought_tokens", "thoughtTokens", "thinking_tokens"]);
    let cached_read_tokens = pick(&[
        "cache_read_tokens",
        "cached_read_tokens",
        "cachedReadTokens",
        "cache_read_input_tokens",
        "cacheReadInputTokens",
        "cached_tokens",
        "cachedTokens",
    ]);
    let cached_write_tokens = pick(&[
        "cached_write_tokens",
        "cachedWriteTokens",
        "cache_creation_input_tokens",
        "cacheCreationInputTokens",
    ]);

    if input_tokens == 0
        && output_tokens == 0
        && reasoning_tokens == 0
        && cached_read_tokens == 0
        && cached_write_tokens == 0
    {
        return None;
    }

    Some(UsageStats {
        input_tokens,
        output_tokens,
        reasoning_tokens,
        cached_read_tokens,
        cached_write_tokens,
    })
}

// Keep history out of argv, including on Windows where CreateProcessW caps it at 32767 UTF-16 units.
fn configure_print(cmd: &mut Command, permission: &str) {
    cmd.args(["--input-format", "stream-json", "--output-format", "stream-json", "--disable-slash-commands"])
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    match permission {
        "allow" => { cmd.arg("--dangerously-skip-permissions"); }
        "auto" => { cmd.args(["--mode", "auto"]); }
        "deny-readonly" | "readonly" | "sandbox" => { cmd.args(["--mode", "plan", "--sandbox"]); }
        _ => {}
    }
}

async fn write_turn(mut input: impl tokio::io::AsyncWrite + Unpin, prompt: String) -> Result<()> {
    use tokio::io::AsyncWriteExt;
    let event = serde_json::json!({"event":"user","message":{"content":prompt}});
    let mut line = serde_json::to_vec(&event)?;
    line.push(b'\n');
    input.write_all(&line).await?;
    input.shutdown().await?;
    Ok(())
}

fn configure_turn(cmd: &mut Command, req: &LlmRequest, cached_conv: Option<&str>) {
    let model_id = req.model_id.trim();
    if !model_id.is_empty() && !model_id.eq_ignore_ascii_case("default") && !model_id.eq_ignore_ascii_case("auto") {
        let model_arg = apply_thinking_level_suffix(model_id, req.thinking_level.as_deref());
        cmd.arg("--model").arg(model_arg);
    }
    if let Some(conv_id) = cached_conv {
        cmd.arg("--conversation").arg(conv_id);
    }
    let permission = req.custom_headers.as_ref()
        .and_then(|h| h.get("x-vcore-permission-mode"))
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();
    configure_print(cmd, &permission);

    if let Some(ms) = req.timeout_ms.filter(|&v| v > 0) {
        let secs = (ms / 1000).max(5);
        cmd.arg("--print-timeout").arg(format!("{secs}s"));
    }

}

pub struct AgyStream {
    key: Option<String>,
    pub saw_output: bool,
    pub finished: bool,
    pub last_conv_id: Option<String>,
    pub assistant_text: String,
}

impl AgyStream {
    fn new(key: Option<String>) -> Self {
        Self {
            key,
            saw_output: false,
            finished: false,
            last_conv_id: None,
            assistant_text: String::new(),
        }
    }

    pub fn remote(req: &LlmRequest, scope: &str) -> Result<(Self, Vec<String>, String)> {
        let key = req.prompt_cache_key.as_ref().map(|k|format!("remote:{scope}:{k}"));
        let resume = key.as_deref().and_then(get_cached_session);
        let prompt = format_messages_for_cli(req, resume.is_some());
        anyhow::ensure!(!prompt.trim().is_empty(), "Missing remote Antigravity prompt");
        let mut cmd = Command::new("agy");
        configure_turn(&mut cmd, req, resume.as_deref());
        let args = cmd.as_std().get_args().map(|v|v.to_string_lossy().into_owned()).collect();
        let line = serde_json::json!({"event":"user","message":{"content":prompt}}).to_string() + "\n";
        Ok((Self::new(key),args,line))
    }

    pub async fn line(&mut self, line: &str, tx: &mpsc::Sender<LlmEvent>) -> Result<()> {
        if line.is_empty() {return Ok(());}
        let Ok(val) = serde_json::from_str::<Value>(line) else {
            self.saw_output = true;
            tx.send(LlmEvent::TextDelta { delta:format!("{line}\n") }).await?;
            return Ok(());
        };
        if let Some(error) = stream_error(&val) {return Err(anyhow!(error));}
        self.finished |= val["result"].is_object();
        let (conv_id, text) = extract_stream_json_delta(&val, self.saw_output);
        if let Some(cid) = conv_id.as_deref() {
            self.last_conv_id = Some(cid.to_string());
            if let Some(key) = self.key.as_deref() {
                set_cached_session(key, cid);
            }
        }
        if let Some(step) = val.get("step_update") {
            if step["step_index"].is_u64() && (step["step_type"]=="tool" || step["subagent_info"].is_object()
                || (step["state"]=="DONE" && step["usage"].is_object())) {
                tx.send(LlmEvent::HarnessStep { step:step.clone() }).await?;
            }
        }
        if let Some(usage) = extract_stream_json_usage(&val) {
            tx.send(LlmEvent::Usage { usage }).await?;
        }
        if let Some(thought) = extract_stream_json_thinking(&val) {
            tx.send(LlmEvent::ThinkingDelta { delta:thought }).await?;
        } else if let Some(delta) = text.filter(|s|!s.is_empty()) {
            self.saw_output |= !delta.trim().is_empty();
            self.assistant_text.push_str(&delta);
            tx.send(LlmEvent::TextDelta { delta }).await?;
        }
        Ok(())
    }
}

#[path = "agy_acp.rs"]
mod acp;
pub use acp::stream_workspace_mcp;

/// Run one native headless turn with the CLI's own conversation history.
pub async fn stream_antigravity_cli(
    req: LlmRequest,
    tx: mpsc::Sender<LlmEvent>,
) -> Result<()> {
    let Some(agy_path) = resolve_agy_cli_path() else {
        return Err(anyhow!(
            "Antigravity CLI (agy) is not installed on this machine. {INSTALL_HINT} Or switch to the Google Gemini provider with an API key."
        ));
    };

    let thread_key = req.prompt_cache_key.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let explicit_cwd = req
        .custom_headers
        .as_ref()
        .and_then(|h| h.get("x-vcore-cwd"))
        .map(|s| PathBuf::from(s.trim()))
        .filter(|p| p.is_absolute() && p.is_dir());
    let resolved_cwd = explicit_cwd.or_else(|| extract_workspace_cwd(&req.system_prompt));
    let scope_str = resolved_cwd
        .as_ref()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    let watermark_key = thread_key.map(|tk| {
        crate::cli_sessions::make_session_key(tk, "antigravity", "native", &scope_str)
    });
    let existing_rec = watermark_key
        .as_deref()
        .and_then(crate::cli_sessions::get_session);
    let plan = crate::cli_sessions::build_prompt_plan(
        &req,
        existing_rec.as_ref(),
        false,
        crate::cli_sessions::DEFAULT_MAX_REPLAY_CHARS,
    );
    let cached_conv = plan
        .resuming_session_id
        .clone()
        .or_else(|| {
            // Backward-compatible fallback for threads created before watermark tracking.
            if existing_rec.is_none() {
                thread_key.and_then(get_cached_session)
            } else {
                None
            }
        });
    let resuming = cached_conv.is_some();

    let raw_prompt = if plan.is_delta {
        plan.prompt
    } else if resuming {
        format_messages_for_cli(&req, true)
    } else {
        plan.prompt
    };
    let prompt = materialize_inline_attachments(&raw_prompt, thread_key);
    if prompt.trim().is_empty() {
        let _ = tx
            .send(LlmEvent::Done {
                finish_reason: "stop".to_string(),
            })
            .await;
        return Ok(());
    }

    let mut cmd = Command::new(&agy_path);
    configure_turn(&mut cmd, &req, cached_conv.as_deref());

    if let Some(cwd) = resolved_cwd {
        cmd.current_dir(cwd);
    }

    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| anyhow!("Failed to launch Antigravity CLI ({}): {e}", agy_path.display()))?;

    let stdin = child.stdin.take().ok_or_else(|| anyhow!("Antigravity CLI did not open stdin."))?;
    // Drain both output pipes while writing. The CLI can emit startup events before reading.
    let input_task = tokio::spawn(write_turn(stdin, prompt));
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| anyhow!("Antigravity CLI did not open stdout pipe."))?;
    let stderr = child.stderr.take();

    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(mut se) = stderr {
            let _ = se.read_to_end(&mut buf).await;
        }
        String::from_utf8_lossy(&buf).trim().to_string()
    });

    let mut lines = BufReader::new(stdout).lines();
    let mut stream = AgyStream::new(thread_key.map(str::to_owned));
    let mut cli_error = None;

    while let Some(line) = lines.next_line().await? {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Err(error) = stream.line(trimmed, &tx).await {
            cli_error = Some(error.to_string());
        }
    }

    let status = child
        .wait()
        .await
        .map_err(|e| anyhow!("Failed waiting for Antigravity CLI: {e}"))?;
    let err_txt = stderr_task.await.unwrap_or_default();
    let input_result = input_task.await?;

    if !status.success() || cli_error.is_some() {
        // Clear stale conversation ID if resuming failed so the next turn starts fresh.
        if resuming {
            if let Some(key) = thread_key {
                clear_cached_session(key);
            }
            if let Some(wk) = watermark_key.as_deref() {
                crate::cli_sessions::clear_session(wk);
            }
        }
        let detail = if let Some(error) = cli_error {
            error
        } else if !err_txt.is_empty() {
            err_txt
        } else {
            format!("exit code {:?}", status.code())
        };
        return Err(anyhow!("Antigravity CLI error: {detail}"));
    }

    input_result.map_err(|e| anyhow!("Could not send the prompt to Antigravity CLI: {e}"))?;
    if !stream.saw_output {
        if !err_txt.is_empty() {
            return Err(anyhow!("Antigravity CLI error: {err_txt}"));
        }
        return Err(anyhow!("Antigravity CLI returned no assistant text. Check the CLI version and sign-in status."));
    }

    if let (Some(wk), Some(cid)) = (
        watermark_key.as_deref(),
        stream.last_conv_id.as_deref().or(cached_conv.as_deref()),
    ) {
        crate::cli_sessions::record_completed_turn(wk, cid, &req, &stream.assistant_text);
    }
    let _ = tx
        .send(LlmEvent::Done {
            finish_reason: "stop".to_string(),
        })
        .await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use std::io::Write;

    #[tokio::test]
    async fn agy_native_tool_is_only_an_observation_and_usage_is_final() {
        let (tx,mut rx)=mpsc::channel(8);
        let mut stream=AgyStream::new(None);
        let tool=serde_json::json!({"event":"step_update","step_update":{
            "step_index":4,"step_type":"tool","state":"DONE","tool_name":"run_command",
            "usage":{"input_tokens":3},"tool_info":{"error":{"message":"denied"}}}});
        stream.line(&tool.to_string(),&tx).await.unwrap();
        assert!(matches!(rx.recv().await,Some(LlmEvent::HarnessStep{step}) if step["tool_info"]["error"]["message"]=="denied"));
        assert!(rx.try_recv().is_err());
        let result=serde_json::json!({"result":{"response":"Done","usage":{"input_tokens":5}}});
        stream.line(&result.to_string(),&tx).await.unwrap();
        assert!(matches!(rx.recv().await,Some(LlmEvent::Usage{usage}) if usage.input_tokens==5));
        assert!(matches!(rx.recv().await,Some(LlmEvent::TextDelta{delta}) if delta=="Done"));
        assert!(stream.finished && stream.saw_output);
    }

    #[tokio::test]
    async fn agy_long_history_is_one_stdin_turn_and_auto_keeps_permissions() {
        let mut cmd = Command::new("agy");
        configure_print(&mut cmd, "auto");
        let args: Vec<_> = cmd.as_std().get_args().map(|arg| arg.to_str().unwrap()).collect();
        assert_eq!(args, ["--input-format", "stream-json", "--output-format", "stream-json",
            "--disable-slash-commands", "--mode", "auto"]);
        let prompt = "line\n\"quoted\" \u{3042} \u{1f600}\r\n".repeat(6000);
        let (writer, mut reader) = tokio::io::duplex(1024);
        let send = tokio::spawn(write_turn(writer, prompt.clone()));
        let mut wire = String::new();
        reader.read_to_string(&mut wire).await.unwrap();
        send.await.unwrap().unwrap();
        assert_eq!(wire.lines().count(), 1);
        assert!(wire.ends_with('\n'));
        let event: Value = serde_json::from_str(&wire).unwrap();
        assert_eq!(event["event"], "user");
        assert_eq!(event["message"]["content"], prompt);
    }

    #[test]
    fn agy_stream_emits_only_agent_deltas_and_uses_final_totals() {
        let step = |kind: &str, text: &str| serde_json::json!({
            "event": "step_update",
            "step_update": {"step_type": kind, "text_delta": text, "conversation_id": "c1"}
        });
        let result = serde_json::json!({
            "event": "result",
            "result": {"status": "SUCCESS", "response": "hello", "conversation_id": "c1",
                "usage": {"input_tokens": 42, "output_tokens": 8, "thinking_tokens": 5, "cache_read_tokens": 10}}
        });
        let mut answer = String::new();
        for event in [
            step("user_input", "question"),
            step("agent_response", "hel"),
            step("agent_response", "lo"),
            result.clone(),
        ] {
            assert_eq!(stream_error(&event), None);
            let (id, text) = extract_stream_json_delta(&event, !answer.is_empty());
            assert_eq!(id.as_deref(), Some("c1"));
            answer.push_str(text.as_deref().unwrap_or_default());
        }
        assert_eq!(answer, "hello");
        assert_eq!(extract_stream_json_delta(&result, false).1.as_deref(), Some("hello"));
        let usage = extract_stream_json_usage(&result).unwrap();
        assert_eq!((usage.input_tokens, usage.output_tokens), (42, 8));
        assert_eq!((usage.reasoning_tokens, usage.cached_read_tokens), (5, 10));
    }

    #[test]
    fn agy_preserves_flat_deltas_and_reports_structured_errors() {
        let flat = serde_json::json!({"sessionId": "s", "delta": "ok"});
        assert_eq!(extract_stream_json_delta(&flat, true), (Some("s".into()), Some("ok".into())));
        let failed = serde_json::json!({
            "event": "result", "result": {"status": "FAILED", "error": {"message": "Quota exceeded"}}
        });
        assert_eq!(stream_error(&failed).as_deref(), Some("Quota exceeded"));
    }

    fn tar_entry(name: &str, data: &[u8]) -> Vec<u8> {
        let mut header = [0u8; 512];
        header[..name.len()].copy_from_slice(name.as_bytes());
        let size_field = format!("{:011o}\0", data.len());
        header[124..136].copy_from_slice(size_field.as_bytes());
        header[156] = b'0';
        // checksum field filled with spaces during calculation
        for b in &mut header[148..156] {
            *b = b' ';
        }
        let sum: u32 = header.iter().map(|b| *b as u32).sum();
        let chk = format!("{:06o}\0 ", sum);
        header[148..156].copy_from_slice(chk.as_bytes());
        let mut out = header.to_vec();
        out.extend_from_slice(data);
        let pad = (512 - (data.len() % 512)) % 512;
        out.extend(std::iter::repeat(0u8).take(pad));
        out
    }

    #[test]
    fn extract_tar_gz_binary_picks_antigravity_entry() {
        let dir = std::env::temp_dir().join(format!("vcore-agy-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let archive = dir.join("agy.tar.gz");
        let dest = dir.join("antigravity");

        let mut tar = Vec::new();
        tar.extend(tar_entry("README.md", b"readme"));
        tar.extend(tar_entry("antigravity", b"#!/bin/sh\necho hi\n"));
        tar.extend(vec![0u8; 1024]);

        let mut enc = GzEncoder::new(Vec::new(), Compression::fast());
        enc.write_all(&tar).unwrap();
        let gz = enc.finish().unwrap();
        std::fs::write(&archive, gz).unwrap();

        extract_tar_gz_binary(&archive, &dest).unwrap();
        let content = std::fs::read_to_string(&dest).unwrap();
        assert!(content.contains("echo hi"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_agy_usage_handles_mixed_tsv_and_json_fragments() {
        let sample = "\
Gemini\tWeekly\t68%\t2026-12-29T00:00:00Z
Gemini\tFive Hour\t70%\tResets in 2h
Claude & GPT\tWeekly\t100%
Claude & GPT\tFive Hour\t100%
{\"name\":\"usage\",\"input_tokens\":1200}
";
        let groups = parse_agy_usage_output(sample);
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].name, "Gemini");
        assert_eq!(groups[0].items.len(), 2);
        assert_eq!(groups[0].items[0].label, "Weekly");
        assert!((groups[0].items[0].remaining_percent - 68.0).abs() < 0.01);
        assert_eq!(
            groups[0].items[0].reset_at.as_deref(),
            Some("2026-12-29T00:00:00Z")
        );
        assert_eq!(groups[0].items[1].label, "Five Hour");
        assert_eq!(groups[0].items[1].reset_text.as_deref(), Some("Resets in 2h"));
        assert_eq!(groups[1].name, "Claude & GPT");
        assert_eq!(groups[1].items.len(), 2);
    }

    #[test]
    fn parse_agy_usage_handles_pure_json_groups() {
        let sample = r#"{"groups":[{"name":"Gemini","items":[{"label":"Weekly","remaining_fraction":0.68,"reset_time":"2026-12-29"}]}]}"#;
        let groups = parse_agy_usage_output(sample);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].name, "Gemini");
        assert!((groups[0].items[0].remaining_percent - 68.0).abs() < 0.01);
    }
}
