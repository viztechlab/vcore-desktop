mod browser;
mod performance;
mod downloads;
mod pilot;
mod preview_window;
mod profiles;

use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    OnceLock,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, WebviewWindowBuilder, WindowEvent,
};
use vcore_core::AppConfig;
use vcore_db::DbPool;
use vcore_server::{build_router, AppState};

mod office_editor;
mod splash;
mod updater;
static PILOT_SERVER: OnceLock<AppState> = OnceLock::new();

/// Keep database operations off the shared HTTP and pairing routes.
#[tauri::command]
async fn database_studio(
    webview: tauri::Webview,
    token: Option<String>,
    args: Value,
) -> Result<Value, String> {
    if webview.label() != "main" {
        return Err("Access denied.".into());
    }
    let state = PILOT_SERVER.get().ok_or("Desktop server is starting.")?;
    vcore_server::database_studio::command(state, token, args)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn pilot_system(webview: tauri::Webview, token: Option<String>, args: Value) -> Result<Value, String> {
    if !matches!(webview.label(), "main" | "pilot-bar") {
        return Err("Access denied.".into());
    }
    let state = PILOT_SERVER.get().ok_or("Desktop server is starting.")?;
    let open = args["op"] == "open";
    let result = vcore_server::pilot_tasks::command(state, token, args).await?;
    if open {
        let win = webview.get_webview_window("main").ok_or("Main window unavailable.")?;
        win.eval(&format!("window.dispatchEvent(new CustomEvent('pilot-open-thread',{{detail:{result}}}))")).map_err(|e|e.to_string())?;
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
    Ok(result)
}

static SERVER_URL: OnceLock<String> = OnceLock::new();
static WEBVIEW_DATA_DIR: OnceLock<std::path::PathBuf> = OnceLock::new();
static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(false);
static KEEP_SCREEN_ACTIVE: AtomicBool = AtomicBool::new(false);

/// WebView2 user-data folder for secondary windows (Pilot bar/overlay/review, preview
/// pop-outs, embedded browser tabs) so portable mode and named profiles never fall back
/// to `%LOCALAPPDATA%\com.vcore.cowork.desktop`. `None` keeps Tauri's default.
pub(crate) fn webview_data_dir() -> Option<std::path::PathBuf> {
    WEBVIEW_DATA_DIR.get().cloned()
}

#[cfg(windows)]
fn apply_keep_screen_active(enabled: bool) {
    const ES_CONTINUOUS: u32 = 0x8000_0000;
    const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;
    const ES_DISPLAY_REQUIRED: u32 = 0x0000_0002;
    extern "system" {
        fn SetThreadExecutionState(es_flags: u32) -> u32;
    }
    let flags = if enabled {
        ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED
    } else {
        ES_CONTINUOUS
    };
    unsafe {
        let _ = SetThreadExecutionState(flags);
    }
}

#[tauri::command]
fn get_keep_screen_active() -> bool {
    KEEP_SCREEN_ACTIVE.load(Ordering::Relaxed)
}

#[tauri::command]
fn set_keep_screen_active(enabled: bool) -> bool {
    KEEP_SCREEN_ACTIVE.store(enabled, Ordering::Relaxed);
    #[cfg(windows)]
    apply_keep_screen_active(enabled);
    enabled
}

fn tray_prefs_path() -> Option<std::path::PathBuf> {
    Some(profiles::default_base_dir().join("tray-prefs.json"))
}

fn load_close_to_tray_pref() -> bool {
    let Some(path) = tray_prefs_path() else { return false };
    let Ok(raw) = std::fs::read_to_string(path) else { return false };
    serde_json::from_str::<Value>(&raw)
        .ok()
        .and_then(|v| v.get("closeToTray").and_then(Value::as_bool))
        .unwrap_or(false)
}

fn save_close_to_tray_pref(enabled: bool) -> Result<(), String> {
    let Some(path) = tray_prefs_path() else { return Ok(()) };
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, json!({ "closeToTray": enabled }).to_string())
        .map_err(|e| e.to_string())
}

/// Focus payload carried by a system toast: what the UI should open when the
/// user clicks it. Serialized into the toast activation arguments (Windows)
/// and re-emitted into the webview as `vcore:notification-activate`.
#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct NotificationTarget {
    #[serde(skip_serializing_if = "Option::is_none")]
    thread_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    room_id: Option<String>,
}

/// Bring the main window to the front and tell the UI which thread/room to
/// open. Shared by the toast click handler and the non-Windows path.
fn focus_main_window_for(app: &tauri::AppHandle, target: &NotificationTarget) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
    if target.thread_id.is_none() && target.room_id.is_none() {
        return;
    }
    let payload = serde_json::to_string(target).unwrap_or_else(|_| "{}".into());
    // The webview listens for this and navigates (same bridge the pilot bar
    // uses with `pilot-open-thread`).
    if let Some(main) = app.get_webview_window("main") {
        let js = format!(
            "window.dispatchEvent(new CustomEvent('vcore:notification-activate',{{detail:{payload}}}))"
        );
        let _ = main.eval(&js);
    }
}

fn send_system_toast(app: &tauri::AppHandle, title: &str, body: &str) -> Result<(), String> {
    send_system_toast_to(app, title, body, None)
}

fn send_system_toast_to(
    app: &tauri::AppHandle,
    title: &str,
    body: &str,
    target: Option<NotificationTarget>,
) -> Result<(), String> {
    let clean_title: String = title.chars().take(100).collect();
    let clean_body: String = body.chars().take(240).collect();
    #[cfg(windows)]
    {
        let app_id = app.config().identifier.clone();
        ensure_notification_identity(&app_id, "VCORE Cowork Desktop");
        let handle = app.clone();
        let target_json = target
            .as_ref()
            .and_then(|t| serde_json::to_string(t).ok());
        let has_target = target_json.is_some();
        let mut toast = tauri_winrt_notification::Toast::new(&app_id)
            .title(&clean_title)
            .text1(&clean_body)
            .sound(None)
            .duration(tauri_winrt_notification::Duration::Short);
        // Clicking the toast brings the app forward and opens the thread/room
        // that produced it. Without this handler Windows just dismisses it.
        toast = toast.on_activated(move |action| {
            let parsed: Option<NotificationTarget> = action
                .as_deref()
                .and_then(|a| serde_json::from_str::<NotificationTarget>(a).ok());
            let resolved = parsed.or_else(|| {
                target_json
                    .as_deref()
                    .and_then(|a| serde_json::from_str::<NotificationTarget>(a).ok())
            });
            if let Some(t) = resolved {
                focus_main_window_for(&handle, &t);
            } else if has_target {
                focus_main_window_for(
                    &handle,
                    &NotificationTarget { thread_id: None, room_id: None },
                );
            } else if let Some(win) = handle.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
            Ok(())
        });
        toast.show().map_err(|e| format!("{e:?}"))
    }
    #[cfg(not(windows))]
    {
        use tauri_plugin_notification::NotificationExt;
        app.notification()
            .builder()
            .title(clean_title)
            .body(clean_body)
            .show()
            .map_err(|e| e.to_string())?;
        if let Some(t) = target {
            focus_main_window_for(app, &t);
        }
        Ok(())
    }
}

fn hide_to_tray(app: &tauri::AppHandle, window: &tauri::Window) {
    let _ = window.hide();
    let _ = send_system_toast(
        app,
        "VCORE Cowork Desktop",
        "Running in the background. Click the system tray icon to reopen.",
    );
}

#[tauri::command]
fn get_close_to_tray() -> bool {
    CLOSE_TO_TRAY.load(Ordering::Relaxed)
}

#[tauri::command]
fn set_close_to_tray(enabled: bool) -> Result<bool, String> {
    CLOSE_TO_TRAY.store(enabled, Ordering::Relaxed);
    save_close_to_tray_pref(enabled)?;
    Ok(enabled)
}

#[tauri::command]
fn get_launch_at_login() -> Result<bool, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out = std::process::Command::new("reg.exe")
            .args([
                "query",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                "VCORECoworkDesktop",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| e.to_string())?;
        Ok(out.status.success())
    }
    #[cfg(not(windows))]
    {
        Ok(false)
    }
}

#[tauri::command]
fn set_launch_at_login(enabled: bool) -> Result<bool, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
        if enabled {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let val = format!("\"{}\"", exe.display());
            let out = std::process::Command::new("reg.exe")
                .args(["add", key, "/v", "VCORECoworkDesktop", "/t", "REG_SZ", "/d", &val, "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|e| e.to_string())?;
            if !out.status.success() {
                return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
            }
            Ok(true)
        } else {
            let _ = std::process::Command::new("reg.exe")
                .args(["delete", key, "/v", "VCORECoworkDesktop", "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
            Ok(false)
        }
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Ok(false)
    }
}

#[tauri::command]
fn get_server_url() -> String {
    SERVER_URL
        .get()
        .cloned()
        .unwrap_or_else(|| "http://127.0.0.1:8788".to_string())
}

#[tauri::command]
fn get_app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[tauri::command]
fn window_minimize(window: tauri::Window) {
    let _ = window.minimize();
}

#[tauri::command]
fn window_toggle_maximize(window: tauri::Window) -> Result<bool, String> {
    let currently_max = window.is_maximized().map_err(|e| e.to_string())?;
    if currently_max {
        window.unmaximize().map_err(|e| e.to_string())?;
        Ok(false)
    } else {
        window.maximize().map_err(|e| e.to_string())?;
        Ok(true)
    }
}

#[tauri::command]
fn window_is_maximized(window: tauri::Window) -> Result<bool, String> {
    window.is_maximized().map_err(|e| e.to_string())
}

#[tauri::command]
fn window_close(app: tauri::AppHandle, window: tauri::Window) {
    if window.label() == "main" && CLOSE_TO_TRAY.load(Ordering::Relaxed) {
        hide_to_tray(&app, &window);
        return;
    }
    let _ = window.close();
}

#[tauri::command]
fn window_start_dragging(window: tauri::Window) {
    let _ = window.start_dragging();
}

#[tauri::command]
fn get_install_mode() -> &'static str {
    updater::install_mode_str()
}

/// Checks GitHub Releases (or `VCORE_UPDATE_FEED_URL` / explicit `feed_url`)
/// for a newer VCORE Cowork Desktop release matching the running install mode.
#[tauri::command]
async fn check_for_updates(feed_url: Option<String>) -> Result<Value, String> {
    let info = updater::check(feed_url).await?;
    serde_json::to_value(info).map_err(|e| e.to_string())
}

/// Downloads, SHA-256 verifies, and applies the latest update for the running
/// install mode (NSIS silent upgrade for Installer, safe folder swap preserving
/// `data\` for Portable), then restarts the app.
#[tauri::command]
async fn install_update(app: tauri::AppHandle, feed_url: Option<String>) -> Result<Value, String> {
    updater::download_and_install(app, feed_url).await
}

#[tauri::command]
fn get_update_progress() -> Value {
    serde_json::to_value(updater::current_progress()).unwrap_or_else(|_| json!({}))
}

#[cfg(windows)]
mod single_instance {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    const ERROR_ALREADY_EXISTS: u32 = 183;
    const SW_RESTORE: i32 = 9;

    extern "system" {
        fn CreateMutexW(lp_mutex_attributes: *mut std::ffi::c_void, b_initial_owner: i32, lp_name: *const u16) -> *mut std::ffi::c_void;
        fn GetLastError() -> u32;
        fn FindWindowW(lp_class_name: *const u16, lp_window_name: *const u16) -> *mut std::ffi::c_void;
        fn ShowWindow(hwnd: *mut std::ffi::c_void, n_cmd_show: i32) -> i32;
        fn SetForegroundWindow(hwnd: *mut std::ffi::c_void) -> i32;
    }

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    /// Returns `true` if this is the primary instance, or `false` if another instance
    /// is already running (in which case the existing window is restored and focused).
    pub fn acquire_or_focus_named(mutex_name: &str, focus_title: &str) -> bool {
        let name = to_wide(mutex_name);
        unsafe {
            let handle = CreateMutexW(std::ptr::null_mut(), 0, name.as_ptr());
            if handle.is_null() {
                return true;
            }
            if GetLastError() == ERROR_ALREADY_EXISTS {
                let title = to_wide(focus_title);
                let hwnd = FindWindowW(std::ptr::null(), title.as_ptr());
                if !hwnd.is_null() {
                    ShowWindow(hwnd, SW_RESTORE);
                    SetForegroundWindow(hwnd);
                }
                return false;
            }
            // Intentionally leak mutex handle so Windows holds it until process exit.
            let _ = handle;
            true
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[tauri::command]
fn desktop_notification(
    app: tauri::AppHandle,
    window: tauri::Window,
    title: String,
    body: String,
    thread_id: Option<String>,
    room_id: Option<String>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Not available here".into());
    }
    let target = if thread_id.is_some() || room_id.is_some() {
        Some(NotificationTarget { thread_id, room_id })
    } else {
        None
    };
    send_system_toast_to(&app, &title, &body, target)
}

/// Register the app's own AppUserModelID in HKCU so Windows toast notifications
/// show the VCORE Cowork name & logo instead of falling back to PowerShell.
#[cfg(windows)]
fn ensure_notification_identity(identifier: &str, display_name: &str) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const ICON_PNG: &[u8] = include_bytes!("../icons/icon.png");

    let base = profiles::default_base_dir();
    if std::fs::create_dir_all(&base).is_err() {
        return;
    }
    let icon_path = base.join("app-icon.png");
    let needs_write = std::fs::read(&icon_path)
        .map(|existing| existing != ICON_PNG)
        .unwrap_or(true);
    if needs_write {
        let _ = std::fs::write(&icon_path, ICON_PNG);
    }

    let key = format!(r"HKCU\Software\Classes\AppUserModelId\{identifier}");
    let icon_str = icon_path.to_string_lossy().to_string();
    for (name, value) in [
        ("DisplayName", display_name),
        ("IconUri", icon_str.as_str()),
        ("IconBackgroundColor", "FF111214"),
    ] {
        let _ = std::process::Command::new("reg.exe")
            .args(["add", &key, "/v", name, "/t", "REG_SZ", "/d", value, "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
    }
}

fn window_title(profile: Option<u8>) -> String {
    profile.map(|n| format!("VCORE Cowork Desktop - Test {n}"))
        .unwrap_or_else(|| "VCORE Cowork Desktop".into())
}

#[cfg(windows)]
static PROCESS_JOB_HANDLE: OnceLock<usize> = OnceLock::new();

/// Attach this desktop process to a Windows Job Object configured with
/// `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`. Every child process spawned by VCORE
/// (`opencode-cli.exe`, `whisper-server.exe`, PTYs, helpers) inherits the job
/// automatically, so the Windows kernel terminates the entire process tree and
/// releases all file locks the instant `vcore-cowork-desktop.exe` exits - even
/// on Task Manager End Task or crash.
#[cfg(windows)]
fn attach_kill_on_close_job() {
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_BREAKAWAY_OK, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcess;

    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        // Allow explicit breakaway (`CREATE_BREAKAWAY_FROM_JOB`) ONLY for the
        // self-update apply helper so it survives app exit; all normal sidecars
        // (opencode-cli, whisper, PTYs) remain bound and terminate on close.
        info.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
        let ok = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok == 0 {
            CloseHandle(job);
            return;
        }
        let assigned = AssignProcessToJobObject(job, GetCurrentProcess());
        if assigned == 0 {
            CloseHandle(job);
            return;
        }
        // Keep the handle open for the process lifetime; closing on exit kills all children.
        let _ = PROCESS_JOB_HANDLE.set(job as usize);
    }
}

pub fn run() {
    if pilot::try_forward_cli_action() {
        return;
    }
    let test_profile = std::env::args_os().find_map(|arg| {
        let arg = arg.to_str()?.strip_prefix("--test-profile=")?;
        Some(arg.parse::<u8>().ok().filter(|n| (1..=9).contains(n))
            .expect("Use --test-profile=1 through --test-profile=9"))
    });
    let named_profile_arg = std::env::args_os().find_map(|arg| {
        let val = arg.to_str()?.strip_prefix("--profile=")?;
        let trimmed = val.trim();
        if trimmed.is_empty() { None } else { Some(trimmed.to_string()) }
    });

    let registry = profiles::load_registry();
    let active_named_profile = if test_profile.is_none() {
        let target_id = named_profile_arg
            .as_deref()
            .unwrap_or(profiles::DEFAULT_PROFILE_ID);
        registry
            .profiles
            .iter()
            .find(|p| p.id == target_id)
            .cloned()
            .or_else(|| registry.profiles.first().cloned())
    } else {
        None
    };

    let (mutex_name, resolved_title) = if let Some(n) = test_profile {
        (
            format!("Local\\VCORECoworkDesktop_SingleInstance_test_{n}"),
            window_title(Some(n)),
        )
    } else if let Some(ref p) = active_named_profile {
        (
            profiles::mutex_name_for_profile_id(&p.id),
            profiles::window_title_for_profile(p),
        )
    } else {
        (
            profiles::mutex_name_for_profile_id(profiles::DEFAULT_PROFILE_ID),
            window_title(None),
        )
    };
    #[cfg(windows)]
    if !single_instance::acquire_or_focus_named(&mutex_name, &resolved_title) {
        return;
    }

    let mut profile_webview_dir: Option<std::path::PathBuf> = None;

    if let Some(n) = test_profile {
        profiles::set_current_profile_id(format!("test-{n}"));
        profiles::set_prompt_on_startup(false);
        let root = match profiles::portable_data_root() {
            Some(dir) => dir.join("test-profiles").join(n.to_string()),
            None => std::path::PathBuf::from(
                std::env::var_os("LOCALAPPDATA").expect("Windows test profiles require LOCALAPPDATA"),
            )
            .join("VCORE")
            .join("TestProfiles")
            .join(n.to_string()),
        };
        let port = 18780 + u16::from(n);
        if std::net::TcpListener::bind(("127.0.0.1", port)).is_err() {
            eprintln!("Test profile port {port} is in use");
            return;
        }
        let _ = std::fs::create_dir_all(root.join("WebView2"));
        profile_webview_dir = Some(root.join("WebView2"));
        std::env::set_var("VCORE_DATA_DIR", root.join("data"));
        std::env::set_var("VCORE_PORT", port.to_string());
        std::env::set_var("VCORE_HOST_PORT", (18880 + u16::from(n)).to_string());
        std::env::set_var("VCORE_PAIRING_PORT", (18980 + u16::from(n)).to_string());
        for key in ["VCORE_DB_PATH", "VCORE_MODE", "VCORE_JOIN_URL", "VCORE_MASTER_KEY"] {
            std::env::remove_var(key);
        }
    } else if let Some(ref p) = active_named_profile {
        profiles::set_current_profile_id(p.id.clone());
        // Only show the startup profile picker when launched directly (no --profile flag),
        // the user opted in via "Ask on startup", and more than 1 profile exists.
        let show_picker = named_profile_arg.is_none()
            && registry.ask_on_startup
            && registry.profiles.len() > 1;
        profiles::set_prompt_on_startup(show_picker);

        if !p.is_default && p.id != profiles::DEFAULT_PROFILE_ID {
            let data_dir = profiles::profile_data_dir(p);
            let webview_dir = profiles::profile_webview_dir(p);
            let _ = std::fs::create_dir_all(&data_dir);
            let _ = std::fs::create_dir_all(&webview_dir);
            profile_webview_dir = Some(webview_dir);
            std::env::set_var("VCORE_DATA_DIR", &data_dir);
            std::env::set_var("VCORE_PORT", p.port.to_string());
            std::env::set_var("VCORE_HOST_PORT", p.host_port.to_string());
            std::env::set_var("VCORE_PAIRING_PORT", p.pairing_port.to_string());
            for key in ["VCORE_DB_PATH", "VCORE_MODE", "VCORE_JOIN_URL", "VCORE_MASTER_KEY"] {
                std::env::remove_var(key);
            }
        }
    }

    // Portable mode: keep SQLite, logs and WebView2 storage inside <exe folder>\data
    // so nothing is written to %LOCALAPPDATA%.
    if let Some(root) = profiles::portable_data_root() {
        let data_dir = root.clone();
        let webview_dir = root.join("WebView2");
        let _ = std::fs::create_dir_all(&data_dir);
        let _ = std::fs::create_dir_all(&webview_dir);
        if std::env::var_os("VCORE_DATA_DIR").is_none() {
            std::env::set_var("VCORE_DATA_DIR", &data_dir);
        }
        if std::env::var_os("VCORE_PORT").is_none() {
            std::env::set_var("VCORE_PORT", profiles::DEFAULT_PORTABLE_API_PORT.to_string());
        }
        if std::env::var_os("VCORE_HOST_PORT").is_none() {
            std::env::set_var("VCORE_HOST_PORT", profiles::DEFAULT_PORTABLE_HOST_PORT.to_string());
        }
        if std::env::var_os("VCORE_PAIRING_PORT").is_none() {
            std::env::set_var("VCORE_PAIRING_PORT", profiles::DEFAULT_PORTABLE_PAIRING_PORT.to_string());
        }
        if profile_webview_dir.is_none() {
            profile_webview_dir = Some(webview_dir);
        }
    }

    if let Some(dir) = profile_webview_dir.clone() {
        let _ = WEBVIEW_DATA_DIR.set(dir);
    }

    vcore_core::path_guard::sanitize_stale_playwright_env();

    #[cfg(windows)]
    attach_kill_on_close_job();

    // Show an instant native Win32 splash on its own UI thread so first-time
    // portable launches (creating `<exe>\data\WebView2`) always look responsive.
    let splash_subtitle = if profiles::portable_data_root().is_some() {
        "Initializing portable workspace..."
    } else {
        "Starting workspace..."
    };
    let native_splash = splash::NativeSplash::show(splash_subtitle);

    // Enable localhost CDP on WebView2 so Playwright can attach directly to VCORE's
    // Internal Browser panel tabs when the agent runs with `mode: "internal"` (OpenChamber parity).
    #[cfg(windows)]
    {
        if std::env::var("VCORE_WEBVIEW2_CDP_PORT").is_err() {
            if let Ok(listener) = std::net::TcpListener::bind("127.0.0.1:0") {
                if let Ok(addr) = listener.local_addr() {
                    let cdp_port = addr.port();
                    drop(listener);
                    let flag = format!("--remote-debugging-port={cdp_port}");
                    let merged = match std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") {
                        Ok(prev) if !prev.contains("--remote-debugging-port") && !prev.trim().is_empty() => {
                            format!("{prev} {flag}")
                        }
                        Ok(prev) if prev.contains("--remote-debugging-port") => prev,
                        _ => flag,
                    };
                    std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", merged);
                    std::env::set_var("VCORE_WEBVIEW2_CDP_PORT", cdp_port.to_string());
                }
            }
        }
    }

    let config = AppConfig::from_env();
    let local_url = format!("http://127.0.0.1:{}", config.port);
    let _ = SERVER_URL.set(local_url);

    // Boot embedded Rust vcore-server (SQLite WAL + Axum + Socket.IO) on a background Tokio thread.
    std::thread::spawn(move || {
        let log_path = config
            .db_path
            .parent()
            .map(|p| p.join("startup.log"))
            .unwrap_or_else(|| std::path::PathBuf::from("startup.log"));
        let log_line = |msg: &str| {
            use std::io::Write;
            if let Some(parent) = log_path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&log_path) {
                let _ = writeln!(f, "{msg}");
            }
        };
        let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
        rt.block_on(async move {
            let bind_addr = config.bind_addr();
            log_line(&format!("booting embedded server db={} addr={}", config.db_path.display(), bind_addr));
            match DbPool::open(&config.db_path).await {
                Ok(db) => {
                    let mut state = AppState::new(db, config);
                    state.native_pilot = true;
                    vcore_server::asset_files::initialize(&state).await;
                    vcore_server::init_socket_io(&mut state);
                    vcore_server::git_credentials::init_helper(&state).await;
                    vcore_server::pairing::init_on_startup(&state).await;
                    vcore_server::pilot_tasks::recover(&state).await;
                    let _ = PILOT_SERVER.set(state.clone());
                    let app = build_router(state);
                    match tokio::net::TcpListener::bind(&bind_addr).await {
                        Ok(listener) => {
                            log_line(&format!("listening on {bind_addr}"));
                            tracing::info!(addr = %bind_addr, "embedded vcore-server listening");
                            if let Err(e) = axum::serve(listener, app).await {
                                log_line(&format!("axum serve error: {e}"));
                            }
                        }
                        Err(e) => {
                            log_line(&format!("bind error on {bind_addr}: {e}"));
                        }
                    }
                }
                Err(e) => {
                    log_line(&format!("DB open error: {e:?}"));
                    tracing::error!("failed to initialize embedded SQLite DB: {e}");
                }
            }
        });
    });

    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .setup(move |app| {
            if let Ok(resource_dir) = app.path().resource_dir() {
                for candidate in [
                    resource_dir.join("remote-workspace-builder"),
                    resource_dir.join("resources/remote-workspace-builder"),
                ] {
                    if candidate.join("scripts/build/build-agent.js").is_file() {
                        std::env::set_var("VCORE_REMOTE_BUILDER_DIR", &candidate);
                        break;
                    }
                }
            }
            // The main window is declared with `create: false` in tauri.conf.json so the
            // WebView2 data directory can be chosen before the webview starts: portable mode
            // keeps its cache inside <exe folder>\data\WebView2, profiles get their own folder,
            // and an installed default profile keeps Tauri's default %LOCALAPPDATA% path.
            // Start hidden until the page finishes loading so Windows never paints a grey
            // "(Not Responding)" ghost window while WebView2 creates a fresh portable profile.
            let mut window_config = app.config().app.windows[0].clone();
            window_config.title = resolved_title.clone();
            window_config.visible = false;
            let splash_on_load = native_splash.clone();
            let splash_fallback = native_splash.clone();
            let shown_once = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let shown_on_load = shown_once.clone();
            let shown_fallback = shown_once.clone();
            let mut builder = WebviewWindowBuilder::from_config(app.handle(), &window_config)?
                .background_color(tauri::webview::Color(15, 17, 23, 255))
                .on_new_window(|url, _features| {
                    let _ = browser::open_external_url(url.as_str());
                    tauri::webview::NewWindowResponse::Deny
                })
                .on_page_load(move |window, payload| {
                    if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished)
                        && !shown_on_load.swap(true, Ordering::AcqRel)
                    {
                        let _ = window.show();
                        let _ = window.set_focus();
                        splash_on_load.close();
                    }
                });
            if let Some(dir) = profile_webview_dir.clone() {
                builder = builder.data_directory(dir);
            }
            let main_window = builder.build()?;
            if let Some(icon) = app.default_window_icon().cloned() {
                let _ = main_window.set_icon(icon);
            }
            // Safety fallback: reveal main window even if PageLoadEvent::Finished is delayed.
            let fallback_win = main_window.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(10));
                if !shown_fallback.swap(true, Ordering::AcqRel) {
                    let _ = fallback_win.show();
                    let _ = fallback_win.set_focus();
                    splash_fallback.close();
                }
            });
            let title = resolved_title.clone();
            CLOSE_TO_TRAY.store(load_close_to_tray_pref(), Ordering::Relaxed);
            #[cfg(windows)]
            ensure_notification_identity(&app.config().identifier, "VCORE Cowork Desktop");
            if let Some(win) = app.get_webview_window("main") { win.set_title(&title)?; }
            pilot::start_global_hotkey_listener(app.handle().clone());
            let pilot_open_i = MenuItem::with_id(app, "pilot_open", "Open VCORE Pilot (Ctrl+Shift+Space)", true, None::<&str>)?;
            let pilot_stop_i = MenuItem::with_id(app, "pilot_stop", "Stop VCORE Pilot", true, None::<&str>)?;
            let show_i = MenuItem::with_id(app, "show", "Show VCORE Cowork", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&pilot_open_i, &pilot_stop_i, &show_i, &quit_i])?;
            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip(title)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }
                    | TrayIconEvent::DoubleClick {
                        button: MouseButton::Left,
                        ..
                    } = event
                    {
                        if let Some(win) = tray.app_handle().get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                })
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "pilot_open" => {
                        let handle = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = pilot::pilot_bar_open(handle).await;
                        });
                    }
                    "pilot_stop" => {
                        let handle = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = pilot::pilot_stop_all(handle).await;
                        });
                    }
                    "show" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                });
            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            let _tray = tray_builder.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, WindowEvent::Focused(_) | WindowEvent::Resized(_)) {
                if let Some(main) = window.app_handle().get_webview("main") {
                    let _ = main.eval("window.dispatchEvent(new Event('vcore:native-visibility'))");
                }
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" && CLOSE_TO_TRAY.load(Ordering::Relaxed) {
                    api.prevent_close();
                    hide_to_tray(window.app_handle(), window);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            database_studio,
            downloads::pick_database_file,
            performance::desktop_hidden,
            performance::memory_report,
            performance::memory_target,
            desktop_notification,
            get_launch_at_login,
            set_launch_at_login,
            get_close_to_tray,
            set_close_to_tray,
            get_keep_screen_active,
            set_keep_screen_active,
            downloads::default_download_dir,
            downloads::prepare_download_path,
            downloads::write_download_file,
            downloads::download_begin_write,
            downloads::download_write_chunk,
            downloads::download_finish_write,
            downloads::download_abort_write,
            downloads::download_save_file,
            downloads::pick_directory_dialog,
            get_server_url,
            get_app_version,
            get_install_mode,
            office_editor::office_editor_url,
            office_editor::setup_office,
            office_editor::office_setup_progress,
            check_for_updates,
            install_update,
            get_update_progress,
            window_minimize,
            window_toggle_maximize,
            window_is_maximized,
            window_close,
            window_start_dragging,
            browser::native_browser_open,
            browser::native_browser_navigate,
            browser::native_browser_bounds,
            browser::native_browser_nav,
            browser::native_browser_info,
            browser::native_browser_zoom,
            browser::native_browser_devtools,
            browser::native_browser_open_external,
            browser::open_artifact_folder,
            browser::native_browser_eval,
            browser::native_browser_close,
            preview_window::preview_window_open,
            pilot_system,
            pilot::pilot_bar_open,
            pilot::pilot_bar_toggle,
            pilot::pilot_bar_hide,
            pilot::pilot_bar_minimize,
            pilot::pilot_bar_resize,
            pilot::pilot_bar_focus,
            pilot::pilot_overlay_ensure,
            pilot::pilot_overlay_hide,
            pilot::pilot_review_open,
            pilot::pilot_review_close,
            pilot::pilot_stop_all,
            profiles::profiles_list,
            profiles::profiles_create,
            profiles::profiles_update,
            profiles::profiles_delete,
            profiles::profiles_launch,
            profiles::profiles_open_folder,
            profiles::profiles_set_ask_on_startup,
            profiles::profiles_dismiss_startup_prompt,
        ])
        .build(tauri::generate_context!())
        .expect("error while building VCORE Cowork Desktop")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = PILOT_SERVER.get().cloned() {
                    tauri::async_runtime::block_on(async move {
                        let _ = tokio::time::timeout(
                            std::time::Duration::from_secs(2),
                            vcore_server::shutdown_sidecars(&state),
                        )
                        .await;
                    });
                }
            }
        });
}
