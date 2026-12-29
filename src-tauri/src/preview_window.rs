use serde_json::Value;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

fn preview_label(key: &str) -> String {
    let mut hasher = DefaultHasher::new();
    key.hash(&mut hasher);
    format!("preview-{:016x}", hasher.finish())
}

fn payload_script(payload: &Value) -> Result<String, String> {
    let json = serde_json::to_string(payload).map_err(|e| e.to_string())?;
    Ok(format!("window.__VCORE_PREVIEW_POPOUT__ = {json};"))
}

// Must be async: on Windows `WebviewWindowBuilder::new` deadlocks inside a synchronous
// command / event handler because WebView2 creation needs the main event loop (wry#583).
#[tauri::command]
pub async fn preview_window_open(
    app: AppHandle,
    key: String,
    title: String,
    payload: Value,
) -> Result<(), String> {
    let label = preview_label(&key);
    let json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;

    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        let _ = existing.set_title(&title);
        let update = format!(
            "window.__VCORE_PREVIEW_POPOUT__ = {json}; if (window.__vcorePreviewPopoutSet) window.__vcorePreviewPopoutSet({json}); else window.dispatchEvent(new CustomEvent('vcore-preview-popout', {{ detail: {json} }}));"
        );
        let _ = existing.eval(&update);
        return Ok(());
    }

    let script = payload_script(&payload)?;
    let mut window_builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()));
    if let Some(dir) = crate::webview_data_dir() {
        window_builder = window_builder.data_directory(dir);
    }
    let window = window_builder
        .title(title)
        .inner_size(1080.0, 780.0)
        .min_inner_size(480.0, 320.0)
        .center()
        .initialization_script(script)
        .build()
        .map_err(|e| format!("Failed to open preview window: {e}"))?;
    let _ = window.set_focus();
    Ok(())
}
