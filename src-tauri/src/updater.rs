//! Dual-mode desktop auto-updater (Windows Installer + Portable).
//!
//! Reads a `latest.json` manifest (default: public GitHub Releases
//! `viztechlab/vcore-desktop`, overridable via `VCORE_UPDATE_FEED_URL`),
//! selects the matching asset for the running install mode (`installer` or
//! `portable`), streams and verifies its SHA-256 digest, and launches a
//! detached apply helper before gracefully exiting so the binary can be
//! replaced cleanly without touching user data.

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

pub const DEFAULT_UPDATE_FEED_URL: &str =
    "https://github.com/viztechlab/vcore-desktop/releases/latest/download/latest.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAsset {
    pub url: String,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub size: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateManifest {
    pub version: String,
    #[serde(default)]
    pub pub_date: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub release_url: Option<String>,
    #[serde(default)]
    pub installer: Option<UpdateAsset>,
    #[serde(default)]
    pub portable: Option<UpdateAsset>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub install_mode: String,
    pub feed_url: String,
    pub pub_date: Option<String>,
    pub notes: Option<String>,
    pub release_url: Option<String>,
    pub asset: Option<UpdateAsset>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub stage: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: Option<u8>,
    pub message: String,
}

impl Default for UpdateProgress {
    fn default() -> Self {
        Self {
            stage: "idle".to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: None,
            message: String::new(),
        }
    }
}

fn progress_store() -> &'static Mutex<UpdateProgress> {
    static STORE: OnceLock<Mutex<UpdateProgress>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(UpdateProgress::default()))
}

fn set_progress(app: &AppHandle, progress: UpdateProgress) {
    if let Ok(mut g) = progress_store().lock() {
        *g = progress.clone();
    }
    let _ = app.emit("vcore:update-progress", &progress);
}

pub fn current_progress() -> UpdateProgress {
    progress_store()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

pub fn install_mode_str() -> &'static str {
    if crate::profiles::is_portable() {
        "portable"
    } else {
        "installer"
    }
}

pub fn resolve_feed_url(override_url: Option<String>) -> String {
    if let Some(u) = override_url
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        return u;
    }
    if let Ok(env_url) = std::env::var("VCORE_UPDATE_FEED_URL") {
        let trimmed = env_url.trim().to_string();
        if !trimmed.is_empty() {
            return trimmed;
        }
    }
    DEFAULT_UPDATE_FEED_URL.to_string()
}

/// Compare two semver-like strings (`x.y.z`, optional leading `v`).
/// Returns `true` strictly when `latest` is newer than `current`.
pub fn is_newer_version(latest: &str, current: &str) -> bool {
    let parse = |s: &str| -> (u64, u64, u64) {
        let clean = s.trim().trim_start_matches(['v', 'V']);
        let core = clean.split(['-', '+']).next().unwrap_or(clean);
        let mut parts = core.split('.');
        let major = parts.next().and_then(|p| p.parse().ok()).unwrap_or(0);
        let minor = parts.next().and_then(|p| p.parse().ok()).unwrap_or(0);
        let patch = parts.next().and_then(|p| p.parse().ok()).unwrap_or(0);
        (major, minor, patch)
    };
    parse(latest) > parse(current)
}

fn http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .user_agent(format!("VCORE-Cowork-Desktop/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))
}

pub async fn check(feed_url: Option<String>) -> Result<UpdateCheckResult, String> {
    let url = resolve_feed_url(feed_url);
    let client = http_client(15)?;
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Failed to reach update feed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "Update feed returned HTTP {} ({})",
            resp.status().as_u16(),
            url
        ));
    }
    let manifest: UpdateManifest = resp
        .json()
        .await
        .map_err(|e| format!("Invalid update manifest JSON: {e}"))?;

    let current = env!("CARGO_PKG_VERSION").to_string();
    let latest = manifest.version.trim().trim_start_matches(['v', 'V']).to_string();
    let mode = install_mode_str();
    let asset = if mode == "portable" {
        manifest.portable.clone()
    } else {
        manifest.installer.clone()
    };
    let update_available = is_newer_version(&latest, &current) && asset.is_some();

    Ok(UpdateCheckResult {
        current_version: current,
        latest_version: latest,
        update_available,
        install_mode: mode.to_string(),
        feed_url: url,
        pub_date: manifest.pub_date,
        notes: manifest.notes,
        release_url: manifest.release_url,
        asset,
    })
}

pub async fn download_and_install(
    app: AppHandle,
    feed_url: Option<String>,
) -> Result<Value, String> {
    let info = check(feed_url).await?;
    if !info.update_available {
        return Err(format!(
            "Already on the latest version (v{}).",
            info.current_version
        ));
    }
    let asset = info
        .asset
        .ok_or_else(|| format!("Release v{} has no {} package.", info.latest_version, info.install_mode))?;

    // Each attempt must see only its own helper's readiness marker.
    let staging = tempfile::Builder::new()
        .prefix("vcore-update-")
        .tempdir()
        .map_err(|e| format!("Failed to create temp update folder: {e}"))?;
    let work_dir = staging.path().to_path_buf();

    let file_name = if info.install_mode == "portable" {
        format!("VCORE-Cowork-Desktop-Portable-{}.zip", info.latest_version)
    } else {
        format!("VCORE-Cowork-Desktop-Setup-{}.exe", info.latest_version)
    };
    let download_path = work_dir.join(&file_name);

    set_progress(
        &app,
        UpdateProgress {
            stage: "downloading".into(),
            downloaded_bytes: 0,
            total_bytes: asset.size,
            percent: Some(0),
            message: format!("Downloading v{} ({})...", info.latest_version, info.install_mode),
        },
    );

    let client = http_client(600)?;
    let resp = client
        .get(&asset.url)
        .send()
        .await
        .map_err(|e| {
            let msg = format!("Download failed: {e}");
            set_progress(
                &app,
                UpdateProgress {
                    stage: "error".into(),
                    downloaded_bytes: 0,
                    total_bytes: asset.size,
                    percent: None,
                    message: msg.clone(),
                },
            );
            msg
        })?;
    if !resp.status().is_success() {
        let msg = format!("Download returned HTTP {}", resp.status().as_u16());
        set_progress(
            &app,
            UpdateProgress {
                stage: "error".into(),
                downloaded_bytes: 0,
                total_bytes: asset.size,
                percent: None,
                message: msg.clone(),
            },
        );
        return Err(msg);
    }

    let total_bytes = resp.content_length().or(asset.size);
    let mut file = tokio::fs::File::create(&download_path)
        .await
        .map_err(|e| format!("Failed to create download file: {e}"))?;
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_emit_pct: Option<u8> = Some(0);
    let mut stream = resp.bytes_stream();

    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| {
            let msg = format!("Download interrupted: {e}");
            set_progress(
                &app,
                UpdateProgress {
                    stage: "error".into(),
                    downloaded_bytes: downloaded,
                    total_bytes,
                    percent: None,
                    message: msg.clone(),
                },
            );
            msg
        })?;
        hasher.update(&bytes);
        tokio::io::AsyncWriteExt::write_all(&mut file, &bytes)
            .await
            .map_err(|e| format!("Failed writing update file: {e}"))?;
        downloaded = downloaded.saturating_add(bytes.len() as u64);
        let pct = total_bytes
            .filter(|&t| t > 0)
            .map(|t| ((downloaded.saturating_mul(100)) / t).min(100) as u8);
        if pct != last_emit_pct {
            last_emit_pct = pct;
            set_progress(
                &app,
                UpdateProgress {
                    stage: "downloading".into(),
                    downloaded_bytes: downloaded,
                    total_bytes,
                    percent: pct,
                    message: match pct {
                        Some(p) => format!("Downloading v{}... {}%", info.latest_version, p),
                        None => format!(
                            "Downloading v{}... {:.1} MB",
                            info.latest_version,
                            downloaded as f64 / (1024.0 * 1024.0)
                        ),
                    },
                },
            );
        }
    }
    tokio::io::AsyncWriteExt::flush(&mut file)
        .await
        .map_err(|e| format!("Failed flushing download file: {e}"))?;
    drop(file);

    set_progress(
        &app,
        UpdateProgress {
            stage: "verifying".into(),
            downloaded_bytes: downloaded,
            total_bytes,
            percent: Some(100),
            message: "Verifying package checksum...".into(),
        },
    );

    if let Some(expected_sha) = asset
        .sha256
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
    {
        let actual_sha = hex::encode(hasher.finalize());
        if actual_sha != expected_sha {
            let _ = std::fs::remove_dir_all(&work_dir);
            let msg = format!(
                "Checksum mismatch for v{} (expected {}, got {}). Update aborted.",
                info.latest_version,
                &expected_sha[..expected_sha.len().min(12)],
                &actual_sha[..actual_sha.len().min(12)]
            );
            set_progress(
                &app,
                UpdateProgress {
                    stage: "error".into(),
                    downloaded_bytes: downloaded,
                    total_bytes,
                    percent: None,
                    message: msg.clone(),
                },
            );
            return Err(msg);
        }
    }

    set_progress(
        &app,
        UpdateProgress {
            stage: "applying".into(),
            downloaded_bytes: downloaded,
            total_bytes,
            percent: Some(100),
            message: format!("Applying v{} and restarting...", info.latest_version),
        },
    );

    #[cfg(windows)]
    {
        let current_exe = std::env::current_exe()
            .map_err(|e| format!("Failed to locate current executable: {e}"))?;
        let pid = std::process::id();
        let helper = if info.install_mode == "portable" {
            spawn_portable_apply_helper(&work_dir, &download_path, &current_exe, pid)?
        } else {
            spawn_installer_apply_helper(&work_dir, &download_path, &current_exe, pid)?
        };
        wait_for_helper(helper, &work_dir).await?;
        let _ = staging.keep(); // The helper cleans up after relaunch.
    }

    #[cfg(not(windows))]
    {
        return Err("Automatic update apply is currently supported on Windows only.".to_string());
    }

    // Give the UI a moment to render the "Applying..." state, then shut down
    // sidecars cleanly and exit so the helper can replace files and relaunch.
    let app_for_exit = app.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(350)).await;
        if let Some(st) = crate::PILOT_SERVER.get() {
            vcore_server::shutdown_sidecars(st).await;
        }
        app_for_exit.exit(0);
    });

    Ok(json!({
        "ok": true,
        "version": info.latest_version,
        "installMode": info.install_mode,
        "restarting": true,
    }))
}

#[cfg(windows)]
fn ps_single_quote(p: &Path) -> String {
    p.to_string_lossy().replace('\'', "''")
}

#[cfg(windows)]
fn spawn_hidden_powershell(script_path: &Path) -> Result<std::process::Child, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
    // DETACHED_PROCESS can make Windows PowerShell exit successfully without
    // running the script. Never retry inside the app's kill-on-close job.
    std::process::Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-WindowStyle",
            "Hidden",
            "-File",
        ])
        .arg(script_path)
        .creation_flags(CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB)
        .spawn()
        .map_err(|e| format!("Failed to launch update helper: {e}"))
}

#[cfg(windows)]
async fn wait_for_helper(mut child: std::process::Child, work_dir: &Path) -> Result<(), String> {
    let ready = work_dir.join("helper.ready");
    for _ in 0..200 {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            return Err(format!("Update helper exited before startup ({status})."));
        }
        if ready.is_file() {
            return Ok(());
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    let _ = child.kill();
    let _ = child.wait();
    Err("Update helper did not start within 10 seconds.".into())
}

#[cfg(windows)]
fn spawn_installer_apply_helper(
    work_dir: &Path,
    setup_exe: &Path,
    current_exe: &Path,
    pid: u32,
) -> Result<std::process::Child, String> {
    let script_path = work_dir.join("apply-installer-update.ps1");
    let log_path = std::env::temp_dir().join("vcore-update.log");
    let script = format!(
        "$ErrorActionPreference = 'Stop'\r\n\
         $log = '{log}'\r\n\
         function Log($m) {{ Add-Content -LiteralPath $log -Value ('[' + (Get-Date -Format 'HH:mm:ss') + '] ' + $m) -ErrorAction SilentlyContinue }}\r\n\
         Log 'Installer update helper started (pid={pid})'\r\n\
         [IO.File]::WriteAllText((Join-Path $PSScriptRoot 'helper.ready'), 'ready')\r\n\
         $oldPid = {pid}\r\n\
         for ($i = 0; $i -lt 60; $i++) {{\r\n\
           if (-not (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) {{ break }}\r\n\
           Start-Sleep -Milliseconds 500\r\n\
         }}\r\n\
         if (Get-Process -Id $oldPid -ErrorAction SilentlyContinue) {{ Log 'App still running, aborting update.'; exit 1 }}\r\n\
         Start-Sleep -Milliseconds 500\r\n\
         $setup = '{setup}'\r\n\
         Log ('Running silent installer: ' + $setup)\r\n\
         $exe = '{exe}'\r\n\
         $appDir = Split-Path -Parent $exe\r\n\
         try {{\r\n\
           $p = Start-Process -FilePath $setup -ArgumentList ('/S /D=' + $appDir) -Wait -PassThru\r\n\
           if ($p.ExitCode -ne 0) {{ throw ('Installer exited with code ' + $p.ExitCode) }}\r\n\
         }} catch {{ Log ('ERROR: ' + $_.Exception.Message); exit 1 }}\r\n\
         Log ('Installer exited with code ' + $p.ExitCode)\r\n\
         Start-Sleep -Milliseconds 600\r\n\
         if (Test-Path -LiteralPath $exe) {{\r\n\
           Log ('Relaunching ' + $exe)\r\n\
           Start-Process -FilePath $exe -WorkingDirectory $appDir\r\n\
         }}\r\n\
         Remove-Item -LiteralPath '{work}' -Recurse -Force -ErrorAction SilentlyContinue\r\n",
        log = ps_single_quote(&log_path),
        pid = pid,
        setup = ps_single_quote(setup_exe),
        exe = ps_single_quote(current_exe),
        work = ps_single_quote(work_dir),
    );
    std::fs::write(&script_path, script)
        .map_err(|e| format!("Failed to write installer update helper: {e}"))?;
    spawn_hidden_powershell(&script_path)
}

#[cfg(windows)]
fn spawn_portable_apply_helper(
    work_dir: &Path,
    zip_path: &Path,
    current_exe: &Path,
    pid: u32,
) -> Result<std::process::Child, String> {
    let app_dir = current_exe
        .parent()
        .ok_or_else(|| "Cannot determine portable app directory.".to_string())?;
    let extract_dir = work_dir.join("extract");
    let script_path = work_dir.join("apply-portable-update.ps1");
    let log_path = std::env::temp_dir().join("vcore-update.log");
    let script = format!(
        "$ErrorActionPreference = 'Stop'\r\n\
         $log = '{log}'\r\n\
         function Log($m) {{ Add-Content -LiteralPath $log -Value ('[' + (Get-Date -Format 'HH:mm:ss') + '] ' + $m) -ErrorAction SilentlyContinue }}\r\n\
         try {{\r\n\
           Log 'Portable update helper started (pid={pid})'\r\n\
           [IO.File]::WriteAllText((Join-Path $PSScriptRoot 'helper.ready'), 'ready')\r\n\
           $oldPid = {pid}\r\n\
           for ($i = 0; $i -lt 60; $i++) {{\r\n\
             if (-not (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) {{ break }}\r\n\
             Start-Sleep -Milliseconds 500\r\n\
           }}\r\n\
           if (Get-Process -Id $oldPid -ErrorAction SilentlyContinue) {{ throw 'App still running, aborting update.' }}\r\n\
           $appDir = '{app_dir}'\r\n\
           Get-Process -Name 'opencode-cli','whisper-server' -ErrorAction SilentlyContinue |\r\n\
             Where-Object {{ $_.Path -and $_.Path.ToLower().StartsWith($appDir.ToLower()) }} |\r\n\
             Stop-Process -Force -ErrorAction SilentlyContinue\r\n\
           Start-Sleep -Milliseconds 500\r\n\
           $extractDir = '{extract_dir}'\r\n\
           New-Item -ItemType Directory -Force -Path $extractDir | Out-Null\r\n\
           Log 'Extracting portable archive...'\r\n\
           & tar.exe -xf '{zip_path}' -C $extractDir\r\n\
           if ($LASTEXITCODE -ne 0) {{ throw ('tar.exe failed with exit ' + $LASTEXITCODE) }}\r\n\
           $srcRoot = $extractDir\r\n\
           $exeDirect = Join-Path $extractDir 'vcore-cowork-desktop.exe'\r\n\
           if (-not (Test-Path -LiteralPath $exeDirect)) {{\r\n\
             $found = Get-ChildItem -LiteralPath $extractDir -Directory | Select-Object -First 1\r\n\
             if ($found) {{ $srcRoot = $found.FullName }}\r\n\
           }}\r\n\
           if (-not (Test-Path -LiteralPath (Join-Path $srcRoot 'vcore-cowork-desktop.exe'))) {{ throw 'Missing portable executable.' }}\r\n\
           Log ('Replacing files from ' + $srcRoot + ' into ' + $appDir)\r\n\
           foreach ($f in @('vcore-cowork-desktop.exe', 'WebView2Loader.dll', 'portable.flag')) {{\r\n\
             $s = Join-Path $srcRoot $f\r\n\
             if (Test-Path -LiteralPath $s) {{\r\n\
               $dst = Join-Path $appDir $f\r\n\
               for ($try = 0; $try -lt 10; $try++) {{\r\n\
                 try {{ Copy-Item -LiteralPath $s -Destination $dst -Force; break }}\r\n\
                 catch {{ if ($try -eq 9) {{ throw }}; Start-Sleep -Milliseconds 500 }}\r\n\
               }}\r\n\
             }}\r\n\
           }}\r\n\
           foreach ($d in @('artifact-node', 'opencode-cli', 'artifacts', 'agent-modules', 'remote-workspace-builder')) {{\r\n\
             $s = Join-Path $srcRoot $d\r\n\
             if (Test-Path -LiteralPath $s) {{\r\n\
               & robocopy $s (Join-Path $appDir $d) /E /PURGE /NFL /NDL /NJH /NJS /NP /R:3 /W:1 | Out-Null\r\n\
               if ($LASTEXITCODE -ge 8) {{ throw ('robocopy failed for ' + $d + ' exit ' + $LASTEXITCODE) }}\r\n\
             }}\r\n\
           }}\r\n\
           $exe = Join-Path $appDir 'vcore-cowork-desktop.exe'\r\n\
           if (Test-Path -LiteralPath $exe) {{\r\n\
             Log ('Relaunching ' + $exe)\r\n\
             Start-Process -FilePath $exe -WorkingDirectory $appDir\r\n\
           }}\r\n\
           Remove-Item -LiteralPath '{work}' -Recurse -Force -ErrorAction SilentlyContinue\r\n\
           Log 'Portable update completed successfully.'\r\n\
         }} catch {{\r\n\
           Log ('ERROR: ' + $_.Exception.Message)\r\n\
         }}\r\n",
        log = ps_single_quote(&log_path),
        pid = pid,
        app_dir = ps_single_quote(app_dir),
        extract_dir = ps_single_quote(&extract_dir),
        zip_path = ps_single_quote(zip_path),
        work = ps_single_quote(work_dir),
    );
    std::fs::write(&script_path, script)
        .map_err(|e| format!("Failed to write portable update helper: {e}"))?;
    spawn_hidden_powershell(&script_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[tokio::test]
    async fn helper_must_run_script_before_shutdown() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("probe.ps1");
        std::fs::write(&script, "exit 0").unwrap();
        let child = spawn_hidden_powershell(&script).unwrap();
        assert!(wait_for_helper(child, dir.path()).await.is_err());

        std::fs::write(
            &script,
            "[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'helper.ready'), 'ready')\r\nStart-Sleep -Seconds 1",
        )
        .unwrap();
        let child = spawn_hidden_powershell(&script).unwrap();
        wait_for_helper(child, dir.path()).await.unwrap();
    }

    #[test]
    fn semver_comparison_handles_v_prefix_and_multidigit() {
        assert!(is_newer_version("0.2.0", "0.1.0"));
        assert!(is_newer_version("v0.10.0", "0.2.0"));
        assert!(is_newer_version("1.0.0", "0.9.9"));
        assert!(!is_newer_version("0.1.0", "0.1.0"));
        assert!(!is_newer_version("v0.1.0", "0.1.0"));
        assert!(!is_newer_version("0.1.0", "0.2.0"));
    }
}
