use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use tauri::Webview;

static REDUCE: AtomicBool = AtomicBool::new(true);
static OVERLAY_EPOCH: AtomicU64 = AtomicU64::new(0);

// Only the transparent, display-only Pilot overlay may suspend. The main
// renderer, Pilot controls and external tabs may own media or network clients.
pub fn overlay(win: &tauri::WebviewWindow, hidden: bool) {
    let epoch = OVERLAY_EPOCH.fetch_add(1, Ordering::Relaxed) + 1;
    #[cfg(windows)]
    {
        let win = win.clone();
        tauri::async_runtime::spawn(async move {
            if hidden {
                tokio::time::sleep(std::time::Duration::from_secs(90)).await;
                if !REDUCE.load(Ordering::Relaxed) || win.is_visible().unwrap_or(true) {
                    return;
                }
            }
            let _ = win.with_webview(move |view| unsafe {
                if OVERLAY_EPOCH.load(Ordering::Relaxed) != epoch {
                    return;
                }
                let controller = view.controller();
                if let Ok(core) = controller
                    .CoreWebView2()
                    .and_then(|v| v.cast::<ICoreWebView2_3>())
                {
                    if hidden {
                        if controller.SetIsVisible(false).is_ok() {
                            let callback = webview2_com::TrySuspendCompletedHandler::create(
                                Box::new(|_, _| Ok(())),
                            );
                            let _ = core.TrySuspend(&callback);
                        }
                    } else {
                        let _ = core.Resume();
                        let _ = controller.SetIsVisible(true);
                    }
                }
            });
        });
    }
}

#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::*;
#[cfg(windows)]
use windows_core::Interface;

// A low target can evict caches but leaves scripts, media and sockets running.
pub fn target(view: &Webview, low: bool) -> Result<(), String> {
    let low = low && REDUCE.load(Ordering::Relaxed);
    #[cfg(windows)]
    view.with_webview(move |wv| unsafe {
        if let Ok(core) = wv
            .controller()
            .CoreWebView2()
            .and_then(|v| v.cast::<ICoreWebView2_19>())
        {
            let level = if low {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
            } else {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
            };
            let _ = core.SetMemoryUsageTargetLevel(level);
        }
    })
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn desktop_hidden(webview: Webview) -> Result<bool, String> {
    if webview.label() != "main" {
        return Err("Main window only".into());
    }
    let w = webview.window();
    Ok(w.is_minimized().unwrap_or(false) || !w.is_visible().unwrap_or(true))
}

#[tauri::command]
pub async fn memory_target(webview: Webview, low: bool, enabled: bool) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("Main window only".into());
    }
    if REDUCE.swap(enabled, Ordering::Relaxed) && !enabled {
        use tauri::Manager;
        for (name, child) in webview.app_handle().webviews() {
            if name.starts_with("native-browser-") {
                let _ = target(&child, false);
            }
        }
    }
    target(&webview, low)
}

#[derive(serde::Serialize)]
pub struct Sample {
    pid: u32,
    kind: &'static str,
    bytes: Option<usize>,
}

#[cfg(windows)]
fn private_bytes(pid: u32) -> Option<usize> {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::{
            ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX2},
            Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
        },
    };
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut info: PROCESS_MEMORY_COUNTERS_EX2 = std::mem::zeroed();
        let size = std::mem::size_of_val(&info) as u32;
        let ok = K32GetProcessMemoryInfo(
            handle,
            (&mut info as *mut PROCESS_MEMORY_COUNTERS_EX2).cast(),
            size,
        );
        CloseHandle(handle);
        (ok != 0 && info.PrivateWorkingSetSize > 0).then_some(info.PrivateWorkingSetSize)
    }
}

#[tauri::command]
pub async fn memory_report(webview: Webview) -> Result<Vec<Sample>, String> {
    if webview.label() != "main" {
        return Err("Main window only".into());
    }
    #[cfg(not(windows))]
    return Err("Available on Windows".into());
    #[cfg(windows)]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        webview
            .with_webview(move |wv| {
                let collect = || -> windows_core::Result<_> {
                    let mut rows = vec![(std::process::id(), "Desktop")];
                    unsafe {
                        let list = wv
                            .environment()
                            .cast::<ICoreWebView2Environment8>()?
                            .GetProcessInfos()?;
                        let mut count = 0;
                        list.Count(&mut count)?;
                        for i in 0..count {
                            let item = list.GetValueAtIndex(i)?;
                            let mut pid = 0;
                            let mut kind = COREWEBVIEW2_PROCESS_KIND_UTILITY;
                            item.ProcessId(&mut pid)?;
                            item.Kind(&mut kind)?;
                            if pid <= 0 || rows.iter().any(|(id, _)| *id == pid as u32) {
                                continue;
                            }
                            let label = match kind {
                                COREWEBVIEW2_PROCESS_KIND_BROWSER => "Browser",
                                COREWEBVIEW2_PROCESS_KIND_GPU => "GPU",
                                COREWEBVIEW2_PROCESS_KIND_RENDERER => "Renderer",
                                _ => "Utility",
                            };
                            rows.push((pid as u32, label));
                        }
                    }
                    Ok(rows)
                };
                let _ = tx.send(collect().map_err(|e| e.to_string()));
            })
            .map_err(|e| e.to_string())?;
        let rows = rx.await.map_err(|e| e.to_string())??;
        Ok(rows
            .into_iter()
            .map(|(pid, kind)| Sample {
                pid,
                kind,
                bytes: private_bytes(pid),
            })
            .collect())
    }
}
