use axum::{response::Html, routing::get, Router};
use serde::Serialize;
use std::{
    fs, io,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Mutex, OnceLock},
};
use tower_http::services::ServeDir;

const VERSION: &str = "9.4.0-1";
static SERVER: tokio::sync::OnceCell<String> = tokio::sync::OnceCell::const_new();
static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeSetupProgress {
    pub stage: String,
    pub percent: Option<u8>,
    pub message: String,
}

impl Default for OfficeSetupProgress {
    fn default() -> Self {
        Self {
            stage: "idle".to_string(),
            percent: None,
            message: String::new(),
        }
    }
}

fn progress_store() -> &'static Mutex<OfficeSetupProgress> {
    static STORE: OnceLock<Mutex<OfficeSetupProgress>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(OfficeSetupProgress::default()))
}

fn set_progress(stage: &str, percent: Option<u8>, message: impl Into<String>) {
    if let Ok(mut g) = progress_store().lock() {
        *g = OfficeSetupProgress {
            stage: stage.to_string(),
            percent,
            message: message.into(),
        };
    }
}

#[tauri::command]
pub fn office_setup_progress() -> OfficeSetupProgress {
    progress_store()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

fn parse_vendor_progress(raw_line: &str, current_pct: u8) -> (String, u8, String) {
    let cleaned = raw_line
        .trim()
        .strip_prefix("[vendor:office]")
        .unwrap_or(raw_line.trim())
        .trim();
    let lower = cleaned.to_ascii_lowercase();

    // Parse "fonts 125/218 ..." -> 65%..88%
    if let Some(rest) = lower.strip_prefix("fonts ") {
        if let Some(frac) = rest.split_whitespace().next() {
            if let Some((a, b)) = frac.split_once('/') {
                if let (Ok(done), Ok(total)) = (a.parse::<u64>(), b.parse::<u64>()) {
                    if total > 0 {
                        let p = 65 + ((done.min(total) * 23) / total) as u8;
                        return (
                            "fonts".to_string(),
                            p.max(current_pct),
                            format!("Downloading fonts ({done}/{total})..."),
                        );
                    }
                }
            }
        }
    }

    // Parse explicit percentage if present (e.g. "42%")
    for tok in cleaned.split_whitespace() {
        if let Some(num) = tok.strip_suffix('%') {
            if let Ok(p) = num.parse::<f64>() {
                if (0.0..=100.0).contains(&p) {
                    let mapped = if lower.contains("download") {
                        10 + ((p * 0.35) as u8)
                    } else if lower.contains("extract") {
                        45 + ((p * 0.20) as u8)
                    } else {
                        (p as u8).clamp(5, 95)
                    };
                    return ("running".to_string(), mapped.max(current_pct), cleaned.to_string());
                }
            }
        }
    }

    let (stage, target_pct) = if lower.contains("x2t") {
        ("x2t", 90u8)
    } else if lower.contains("font") {
        ("fonts", 65u8)
    } else if lower.contains("extract")
        || lower.contains("tar")
        || lower.contains("7-zip")
        || lower.contains("7z")
    {
        ("extracting", 50u8)
    } else if lower.contains("download") || lower.contains("fetch") || lower.contains(".deb") {
        ("downloading", 20u8)
    } else if lower.contains("copy") || lower.contains("stage") {
        ("copying", 75u8)
    } else {
        ("running", current_pct.max(10))
    };

    let next_pct = if target_pct > current_pct {
        target_pct
    } else if cleaned.contains("MB") && current_pct < 62 {
        (current_pct + 1).min(62)
    } else {
        current_pct
    };
    (stage.to_string(), next_pct, cleaned.to_string())
}

fn resolve_node_binary() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let bundled = dir.join("artifact-node").join("node.exe");
            if bundled.is_file() {
                return bundled;
            }
        }
    }
    PathBuf::from("node")
}

fn root() -> PathBuf {
    vcore_core::AppConfig::from_env()
        .data_dir
        .join("office-editor")
        .join(VERSION)
}

fn ready(dir: &Path) -> bool {
    [
        "x2t/x2t.js",
        "x2t/x2t.wasm",
        "9.4.0-1/web-apps/apps/api/documents/api.js",
        "9.4.0-1/sdkjs/common/AllFonts.js",
        "9.4.0-1/web-apps/apps/documenteditor/main/index.html",
        "9.4.0-1/web-apps/apps/spreadsheeteditor/main/index.html",
        "9.4.0-1/web-apps/apps/presentationeditor/main/index.html",
    ]
    .iter()
    .all(|p| dir.join(p).metadata().is_ok_and(|m| m.len() > 0))
        && dir.join(VERSION).join("fonts").is_dir()
}

fn copy_assets(src: &Path, dst: &Path) -> io::Result<()> {
    if !src.is_dir() || dst.starts_with(src) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid asset directory",
        ));
    }
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let path = entry.path();
        let target = dst.join(entry.file_name());
        let ty = entry.file_type()?;
        if ty.is_dir() {
            copy_assets(&path, &target)?;
        } else if ty.is_file() {
            fs::copy(path, target)?;
        }
    }
    Ok(())
}

fn install(dir: &Path) -> Result<(), String> {
    if ready(dir) {
        set_progress("done", Some(100), "Office editor is ready.");
        return Ok(());
    }
    set_progress("preparing", Some(3), "Preparing Office editor setup...");
    let parent = dir.parent().unwrap();
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let temp = tempfile::tempdir_in(parent).map_err(|e| e.to_string())?;
    let stage = temp.path().join("apps/web/public/office");
    let source = std::env::var_os("VCORE_OFFICE_SOURCE")
        .map(PathBuf::from)
        .or_else(|| {
            #[cfg(debug_assertions)]
            {
                let local = Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("../../DPCORE/apps/web/public/office");
                if ready(&local) {
                    return Some(local);
                }
            }
            None
        });
    if let Some(src) = source {
        if !ready(&src) {
            return Err("Incomplete VCORE_OFFICE_SOURCE asset directory".into());
        }
        set_progress("copying", Some(35), "Copying local ONLYOFFICE assets...");
        copy_assets(&src.join(VERSION), &stage.join(VERSION)).map_err(|e| e.to_string())?;
        set_progress("copying", Some(85), "Copying x2t WASM converter...");
        copy_assets(&src.join("x2t"), &stage.join("x2t")).map_err(|e| e.to_string())?;
    } else {
        set_progress("downloading", Some(6), "Starting ONLYOFFICE download...");
        let script = temp.path().join("scripts/vendor.cjs");
        fs::create_dir_all(script.parent().unwrap()).map_err(|e| e.to_string())?;
        fs::write(&script, include_str!("../../scripts/vendor-onlyoffice.cjs"))
            .map_err(|e| e.to_string())?;
        let node_bin = resolve_node_binary();
        let mut cmd = Command::new(&node_bin);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let mut child = cmd
            .arg(script)
            .current_dir(temp.path())
            .env("TEMP", temp.path())
            .env("TMP", temp.path())
            .env("TMPDIR", temp.path())
            .env("OFFICE_VERSION", "9.4.0")
            .env("OFFICE_HASH", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Office setup needs Node.js ({}). {e}", node_bin.display()))?;

        let stderr_handle = child.stderr.take().map(|mut err_pipe| {
            std::thread::spawn(move || {
                let mut buf = String::new();
                let _ = err_pipe.read_to_string(&mut buf);
                buf
            })
        });

        if let Some(mut out_pipe) = child.stdout.take() {
            let mut byte_buf = [0u8; 1024];
            let mut pending = Vec::<u8>::new();
            let mut current_pct: u8 = 8;
            while let Ok(n) = out_pipe.read(&mut byte_buf) {
                if n == 0 {
                    break;
                }
                for &b in &byte_buf[..n] {
                    if b == b'\r' || b == b'\n' {
                        if !pending.is_empty() {
                            let line = String::from_utf8_lossy(&pending).trim().to_string();
                            pending.clear();
                            if !line.is_empty() {
                                let (st, pct, msg) = parse_vendor_progress(&line, current_pct);
                                current_pct = pct;
                                set_progress(&st, Some(pct), msg);
                            }
                        }
                    } else if pending.len() < 512 {
                        pending.push(b);
                    }
                }
            }
            if !pending.is_empty() {
                let line = String::from_utf8_lossy(&pending).trim().to_string();
                if !line.is_empty() {
                    let (st, pct, msg) = parse_vendor_progress(&line, current_pct);
                    set_progress(&st, Some(pct), msg);
                }
            }
        }

        let status = child.wait().map_err(|e| e.to_string())?;
        let stderr_text = stderr_handle
            .and_then(|h| h.join().ok())
            .unwrap_or_default();
        if !status.success() {
            let msg = format!(
                "Setup failed. {}",
                stderr_text
                    .lines()
                    .rev()
                    .take(4)
                    .collect::<Vec<_>>()
                    .join(" ")
            );
            set_progress("error", None, msg.clone());
            return Err(msg);
        }
    }
    set_progress("finalizing", Some(96), "Verifying and finalizing Office assets...");
    if !ready(&stage) {
        let msg = "Incomplete Office assets. Retry setup.".to_string();
        set_progress("error", None, msg.clone());
        return Err(msg);
    }
    if dir.exists() {
        let backup = parent.join(format!("incomplete-{}", vcore_core::new_uuid_v7()));
        fs::rename(dir, backup).map_err(|e| e.to_string())?;
    }
    fs::rename(stage, dir).map_err(|e| e.to_string())?;
    set_progress("done", Some(100), "Office editor is ready.");
    Ok(())
}

#[tauri::command]
pub async fn setup_office() -> Result<String, String> {
    let _lock = INSTALL.lock().await;
    tokio::task::spawn_blocking(|| install(&root()))
        .await
        .map_err(|e| e.to_string())??;
    office_editor_url()
        .await?
        .ok_or_else(|| "Editor unavailable".into())
}

// An isolated loopback origin lets the SDK patch its own iframe and run the
// classic x2t worker. It has no API routes, workspace paths or authentication data.
#[tauri::command]
pub async fn office_editor_url() -> Result<Option<String>, String> {
    let dir = root();
    if !ready(&dir) {
        return Ok(None);
    }
    let url = SERVER
        .get_or_try_init(|| async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
                .await
                .map_err(|e| e.to_string())?;
            let url = format!(
                "http://{}",
                listener.local_addr().map_err(|e| e.to_string())?
            );
            let router = Router::new()
                .route(
                    "/",
                    get(|| async { Html(include_str!("../../ui/office/index.html")) }),
                )
                .route(
                    "/host.js",
                    get(|| async {
                        (
                            [("content-type", "text/javascript")],
                            include_str!(concat!(env!("OUT_DIR"), "/host.js")),
                        )
                    }),
                )
                .route(
                    "/converter.js",
                    get(|| async {
                        (
                            [("content-type", "text/javascript")],
                            include_str!(concat!(env!("OUT_DIR"), "/converter.js")),
                        )
                    }),
                )
                .nest_service("/office", ServeDir::new(dir));
            tokio::spawn(async move {
                let _ = axum::serve(listener, router).await;
            });
            Ok::<_, String>(url)
        })
        .await?;
    Ok(Some(url.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "needs a local VCORE_OFFICE_SOURCE and an isolated VCORE_DATA_DIR"]
    async fn local_office_setup_and_assets() {
        assert!(std::env::var_os("VCORE_OFFICE_SOURCE").is_some());
        assert!(std::env::var_os("VCORE_DATA_DIR").is_some());
        assert!(!root().exists());
        let url = setup_office().await.unwrap();
        assert_eq!(setup_office().await.unwrap(), url);
        for (path, mime) in [
            ("/", "text/html"),
            ("/host.js", "text/javascript"),
            ("/converter.js", "text/javascript"),
            ("/office/x2t/x2t.wasm", "application/wasm"),
            (
                "/office/9.4.0-1/web-apps/apps/api/documents/api.js",
                "text/javascript",
            ),
        ] {
            let res = reqwest::get(format!("{url}{path}")).await.unwrap();
            assert!(res.status().is_success(), "{path}");
            let ty = res.headers()["content-type"].to_str().unwrap();
            assert!(
                ty.starts_with(mime)
                    || (mime == "text/javascript" && ty == "application/javascript"),
                "{path}: {ty}"
            );
        }
    }
}
