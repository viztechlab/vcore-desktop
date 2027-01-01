use serde::Serialize;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, WebviewBuilder, WebviewUrl, Window,
};
use url::Url;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserTabInfo {
    pub url: String,
}

fn label_for_tab(tab_id: &str) -> String {
    let sanitized: String = tab_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect();
    format!("native-browser-{sanitized}")
}

#[tauri::command]
pub async fn native_browser_open(
    app: AppHandle,
    webview: tauri::Webview,
    window: Window,
    tab_id: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Ok(());
    }
    let label = label_for_tab(&tab_id);
    let parsed: Url = url.parse().map_err(|e| format!("invalid url: {e}"))?;
    let pos = LogicalPosition::new(x, y);
    let size = LogicalSize::new(width.max(120.0), height.max(120.0));

    if let Some(existing) = app.get_webview(&label) {
        existing.set_position(pos).map_err(|e| e.to_string())?;
        existing.set_size(size).map_err(|e| e.to_string())?;
        let _ = existing.navigate(parsed);
        crate::performance::target(&existing, false)?;
        existing.show().map_err(|e| e.to_string())?;
        return Ok(());
    }

    let mut builder = WebviewBuilder::new(&label, WebviewUrl::External(parsed))
        .focused(false);
    if let Some(dir) = crate::webview_data_dir() {
        builder = builder.data_directory(dir);
    }
    let wv = window
        .add_child(builder, pos, size)
        .map_err(|e| format!("WebView2 add_child failed: {e}"))?;
    let _ = wv.set_position(pos);
    let _ = wv.set_size(size);
    let _ = wv.show();
    Ok(())
}

#[tauri::command]
pub async fn native_browser_navigate(
    app: AppHandle,
    webview: tauri::Webview,
    tab_id: String,
    url: String,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Ok(());
    }
    let label = label_for_tab(&tab_id);
    let parsed: Url = url.parse().map_err(|e| format!("invalid url: {e}"))?;
    if let Some(wv) = app.get_webview(&label) {
        wv.navigate(parsed).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn native_browser_bounds(
    app: AppHandle,
    webview: tauri::Webview,
    tab_id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Ok(());
    }
    let label = label_for_tab(&tab_id);
    if let Some(wv) = app.get_webview(&label) {
        if visible && width > 40.0 && height > 40.0 {
            wv.set_position(LogicalPosition::new(x, y))
                .map_err(|e| e.to_string())?;
            wv.set_size(LogicalSize::new(width, height))
                .map_err(|e| e.to_string())?;
            crate::performance::target(&wv, false)?;
            wv.show().map_err(|e| e.to_string())?;
        } else {
            wv.hide().map_err(|e| e.to_string())?;
            crate::performance::target(&wv, true)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn native_browser_nav(
    app: AppHandle,
    webview: tauri::Webview,
    tab_id: String,
    action: String,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Ok(());
    }
    let label = label_for_tab(&tab_id);
    if let Some(wv) = app.get_webview(&label) {
        let script = match action.as_str() {
            "back" => "window.history.back()",
            "forward" => "window.history.forward()",
            "stop" => "window.stop()",
            "hard-reload" => "window.location.reload()",
            "clear-cookies" => "(function(){try{document.cookie.split(';').forEach(function(c){var n=c.split('=')[0].trim();if(n){document.cookie=n+'=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/';}});}catch(e){}try{localStorage.clear();sessionStorage.clear();}catch(e){}window.location.reload();})()",
            "clear-cache" => "(function(){try{if(window.caches){caches.keys().then(function(k){k.forEach(function(n){caches.delete(n);});});}}catch(e){}window.location.reload();})()",
            _ => "window.location.reload()",
        };
        wv.eval(script).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn native_browser_info(
    app: AppHandle,
    webview: tauri::Webview,
    tab_id: String,
) -> Result<Option<BrowserTabInfo>, String> {
    if webview.label() != "main" {
        return Ok(None);
    }
    let label = label_for_tab(&tab_id);
    if let Some(wv) = app.get_webview(&label) {
        let url = wv.url().map_err(|e| e.to_string())?.to_string();
        return Ok(Some(BrowserTabInfo { url }));
    }
    Ok(None)
}

#[tauri::command]
pub async fn native_browser_zoom(
    app: AppHandle,
    webview: tauri::Webview,
    tab_id: String,
    factor: f64,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Ok(());
    }
    let label = label_for_tab(&tab_id);
    if let Some(wv) = app.get_webview(&label) {
        let clamped = factor.clamp(0.5, 2.5);
        wv.set_zoom(clamped).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn native_browser_devtools(
    app: AppHandle,
    webview: tauri::Webview,
    tab_id: String,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Ok(());
    }
    let label = label_for_tab(&tab_id);
    if let Some(wv) = app.get_webview(&label) {
        if wv.is_devtools_open() {
            wv.close_devtools();
        } else {
            wv.open_devtools();
        }
    }
    Ok(())
}

const ALLOWED_MAILTO_KEYS: &[&str] = &["to", "cc", "bcc", "subject", "body"];

/// OpenCode `is_safe_os_external_url` policy: strictly credential-free
/// `http:`/`https:` URLs with a host, or RFC 6068 allow-listed `mailto:` URLs.
fn parse_safe_external_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b <= 0x1f || b == 0x7f) {
        return Err("Invalid external URL".into());
    }
    let parsed: Url = trimmed.parse().map_err(|e| format!("invalid url: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => {
            if parsed.host_str().is_none() || !parsed.username().is_empty() || parsed.password().is_some() {
                return Err("Only credential-free http/https URLs can be opened externally".into());
            }
            Ok(parsed)
        }
        "mailto" => {
            for (key, _) in parsed.query_pairs() {
                let lower = key.to_ascii_lowercase();
                if !ALLOWED_MAILTO_KEYS.contains(&lower.as_str()) {
                    return Err("Disallowed mailto query parameter".into());
                }
            }
            Ok(parsed)
        }
        _ => Err("Only http/https/mailto URLs can be opened externally".into()),
    }
}

pub(crate) fn open_external_url(url: &str) -> Result<(), String> {
    let parsed = parse_safe_external_url(url)?;
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;

        // `explorer.exe <url>` treats an https URL as a filesystem path and just
        // opens Explorer, so hand the URL to the shell's default http/https handler.
        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: *mut std::ffi::c_void,
                lp_operation: *const u16,
                lp_file: *const u16,
                lp_parameters: *const u16,
                lp_directory: *const u16,
                n_show_cmd: i32,
            ) -> *mut std::ffi::c_void;
        }
        const SW_SHOWNORMAL: i32 = 1;
        fn wide(s: &str) -> Vec<u16> {
            std::ffi::OsStr::new(s)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect()
        }
        let verb = wide("open");
        let target = wide(parsed.as_str());
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        } as isize;
        // ShellExecuteW returns a value greater than 32 on success.
        if result <= 32 {
            return Err(format!("Could not open URL in the default browser (code {result})"));
        }
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(parsed.as_str())
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(parsed.as_str())
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn native_browser_open_external(webview: tauri::Webview, url: String) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("Only the main window can open external links".into());
    }
    open_external_url(&url)
}

#[tauri::command]
pub async fn native_browser_eval(
    app: AppHandle,
    webview: tauri::Webview,
    tab_id: String,
    script: String,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Ok(());
    }
    let label = label_for_tab(&tab_id);
    if let Some(wv) = app.get_webview(&label) {
        wv.eval(&script).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn native_browser_close(
    app: AppHandle,
    webview: tauri::Webview,
    tab_id: String,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Ok(());
    }
    let label = label_for_tab(&tab_id);
    if let Some(wv) = app.get_webview(&label) {
        wv.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn open_artifact_folder(webview: tauri::Webview, path: String) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("Only the main window can open folders".into());
    }
    let folder = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
    if !folder.is_dir() || folder.parent().and_then(|p| p.file_name()).and_then(|s| s.to_str()) != Some("artifacts") {
        return Err("Select an artifact folder".into());
    }
    #[cfg(windows)]
    std::process::Command::new("explorer.exe").arg(folder).spawn().map_err(|e| e.to_string())?;
    Ok(())
}
