use axum::{response::Html, routing::get, Router};
use std::{
    fs, io,
    path::{Path, PathBuf},
    process::Command,
};
use tower_http::services::ServeDir;

const VERSION: &str = "9.4.0-1";
static SERVER: tokio::sync::OnceCell<String> = tokio::sync::OnceCell::const_new();
static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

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
        return Ok(());
    }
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
        for sub in [VERSION, "x2t"] {
            copy_assets(&src.join(sub), &stage.join(sub)).map_err(|e| e.to_string())?;
        }
    } else {
        let script = temp.path().join("scripts/vendor.cjs");
        fs::create_dir_all(script.parent().unwrap()).map_err(|e| e.to_string())?;
        fs::write(&script, include_str!("../../scripts/vendor-onlyoffice.cjs"))
            .map_err(|e| e.to_string())?;
        let mut cmd = Command::new("node");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let output = cmd
            .arg(script)
            .current_dir(temp.path())
            .env("TEMP", temp.path())
            .env("TMP", temp.path())
            .env("TMPDIR", temp.path())
            .env("OFFICE_VERSION", "9.4.0")
            .env("OFFICE_HASH", "1")
            .output()
            .map_err(|e| format!("Office setup needs Node.js on PATH. {e}"))?;
        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            return Err(format!(
                "Setup failed. {}",
                err.lines().rev().take(4).collect::<Vec<_>>().join(" ")
            ));
        }
    }
    if !ready(&stage) {
        return Err("Incomplete Office assets. Retry setup.".into());
    }
    if dir.exists() {
        let backup = parent.join(format!("incomplete-{}", vcore_core::new_uuid_v7()));
        fs::rename(dir, backup).map_err(|e| e.to_string())?;
    }
    fs::rename(stage, dir).map_err(|e| e.to_string())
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
