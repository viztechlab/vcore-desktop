use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use tauri::Manager;

pub const DEFAULT_PROFILE_ID: &str = "default";
pub const DEFAULT_PROFILE_COLOR: &str = "#81c995";
pub const DEFAULT_API_PORT: u16 = 8788;
pub const DEFAULT_HOST_PORT: u16 = 8790;
pub const DEFAULT_PAIRING_PORT: u16 = 8792;
/// Portable copies use their own default ports so they can run next to an installed VCORE.
pub const DEFAULT_PORTABLE_API_PORT: u16 = 8798;
pub const DEFAULT_PORTABLE_HOST_PORT: u16 = 8799;
pub const DEFAULT_PORTABLE_PAIRING_PORT: u16 = 8800;

static CURRENT_PROFILE_ID: OnceLock<String> = OnceLock::new();
static PROMPT_ON_STARTUP: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileEntry {
    pub id: String,
    pub name: String,
    pub slug: String,
    pub color: String,
    pub port: u16,
    pub host_port: u16,
    pub pairing_port: u16,
    pub created_at: String,
    #[serde(default)]
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileRegistry {
    #[serde(default)]
    pub ask_on_startup: bool,
    #[serde(default = "default_last_profile_id")]
    pub last_profile_id: String,
    #[serde(default)]
    pub profiles: Vec<ProfileEntry>,
}

fn default_last_profile_id() -> String {
    DEFAULT_PROFILE_ID.to_string()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileWithStatus {
    pub id: String,
    pub name: String,
    pub slug: String,
    pub color: String,
    pub port: u16,
    pub host_port: u16,
    pub pairing_port: u16,
    pub data_dir: String,
    pub is_default: bool,
    pub is_current: bool,
    pub running: bool,
    pub created_at: String,
}

/// Returns `<folder of the executable>\data` when the app runs in portable mode.
///
/// Portable mode is opt-in: it only turns on when a `portable.flag` file sits next to
/// `vcore-cowork-desktop.exe` (the portable archive ships one) or `VCORE_PORTABLE=1` is set.
/// An installed build never has that file, so its `%LOCALAPPDATA%` storage is untouched.
pub fn portable_data_root() -> Option<std::path::PathBuf> {
    let forced = std::env::var_os("VCORE_PORTABLE")
        .map(|v| {
            let v = v.to_string_lossy().trim().to_ascii_lowercase();
            v == "1" || v == "true" || v == "yes"
        })
        .unwrap_or(false);
    let exe_dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    if forced || exe_dir.join("portable.flag").is_file() {
        Some(exe_dir.join("data"))
    } else {
        None
    }
}

/// True when the process runs from a portable folder (see [`portable_data_root`]).
pub fn is_portable() -> bool {
    portable_data_root().is_some()
}

pub fn default_base_dir() -> PathBuf {
    if let Some(root) = portable_data_root() {
        return root;
    }
    #[cfg(windows)]
    {
        if let Some(dir) = std::env::var_os("LOCALAPPDATA") {
            return PathBuf::from(dir).join("VCORE").join("CoworkDesktop");
        }
    }
    #[cfg(not(windows))]
    {
        if let Some(dir) = std::env::var_os("HOME") {
            return PathBuf::from(dir).join(".config").join("vcore-cowork");
        }
    }
    std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join(".vcore-desktop")
}

pub fn profiles_root_dir() -> PathBuf {
    if let Some(root) = portable_data_root() {
        return root.join("profiles");
    }
    #[cfg(windows)]
    {
        if let Some(dir) = std::env::var_os("LOCALAPPDATA") {
            return PathBuf::from(dir).join("VCORE").join("Profiles");
        }
    }
    #[cfg(not(windows))]
    {
        if let Some(dir) = std::env::var_os("HOME") {
            return PathBuf::from(dir)
                .join(".local")
                .join("share")
                .join("vcore-cowork")
                .join("profiles");
        }
    }
    default_base_dir().join("profiles")
}

pub fn registry_path() -> PathBuf {
    default_base_dir().join("profiles.json")
}

pub fn default_data_dir() -> PathBuf {
    if let Some(root) = portable_data_root() {
        return root;
    }
    default_base_dir().join("data")
}

pub fn profile_root_dir(entry: &ProfileEntry) -> PathBuf {
    if entry.is_default || entry.id == DEFAULT_PROFILE_ID {
        default_base_dir()
    } else {
        profiles_root_dir().join(&entry.slug)
    }
}

pub fn profile_data_dir(entry: &ProfileEntry) -> PathBuf {
    if entry.is_default || entry.id == DEFAULT_PROFILE_ID {
        default_data_dir()
    } else {
        profile_root_dir(entry).join("data")
    }
}

pub fn profile_webview_dir(entry: &ProfileEntry) -> PathBuf {
    profile_root_dir(entry).join("WebView2")
}

pub fn current_profile_id() -> String {
    CURRENT_PROFILE_ID
        .get()
        .cloned()
        .unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string())
}

pub fn set_current_profile_id(id: String) {
    let _ = CURRENT_PROFILE_ID.set(id);
}

pub fn set_prompt_on_startup(prompt: bool) {
    PROMPT_ON_STARTUP.store(prompt, Ordering::Relaxed);
}

pub fn should_prompt_on_startup() -> bool {
    PROMPT_ON_STARTUP.load(Ordering::Relaxed)
}

pub fn window_title_for_profile(entry: &ProfileEntry) -> String {
    if entry.is_default || entry.id == DEFAULT_PROFILE_ID {
        "VCORE Cowork Desktop".to_string()
    } else {
        format!("VCORE Cowork Desktop - {}", entry.name)
    }
}

pub fn mutex_name_for_profile_id(id: &str) -> String {
    let portable = if is_portable() { "_portable" } else { "" };
    if id == DEFAULT_PROFILE_ID {
        format!("Local\\VCORECoworkDesktop_SingleInstance{portable}")
    } else {
        format!("Local\\VCORECoworkDesktop_SingleInstance_profile_{id}{portable}")
    }
}

fn default_profile_entry() -> ProfileEntry {
    let (port, host_port, pairing_port) = default_profile_ports();
    ProfileEntry {
        id: DEFAULT_PROFILE_ID.to_string(),
        name: "Default Profile".to_string(),
        slug: DEFAULT_PROFILE_ID.to_string(),
        color: DEFAULT_PROFILE_COLOR.to_string(),
        port,
        host_port,
        pairing_port,
        created_at: "2026-01-01T00:00:00Z".to_string(),
        is_default: true,
    }
}

/// Default ports for the Default Profile: installed builds use 8788/8790/8792,
/// portable copies use a separate set so both can run side by side.
pub fn default_profile_ports() -> (u16, u16, u16) {
    if is_portable() {
        (
            DEFAULT_PORTABLE_API_PORT,
            DEFAULT_PORTABLE_HOST_PORT,
            DEFAULT_PORTABLE_PAIRING_PORT,
        )
    } else {
        (DEFAULT_API_PORT, DEFAULT_HOST_PORT, DEFAULT_PAIRING_PORT)
    }
}

pub fn load_registry() -> ProfileRegistry {
    let path = registry_path();
    let mut reg = std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<ProfileRegistry>(&raw).ok())
        .unwrap_or_else(|| ProfileRegistry {
            ask_on_startup: false,
            last_profile_id: DEFAULT_PROFILE_ID.to_string(),
            profiles: vec![],
        });

    if let Some(def) = reg
        .profiles
        .iter_mut()
        .find(|p| p.id == DEFAULT_PROFILE_ID || p.is_default)
    {
        def.id = DEFAULT_PROFILE_ID.to_string();
        def.is_default = true;
        def.slug = DEFAULT_PROFILE_ID.to_string();
        if def.name.trim().is_empty() {
            def.name = "Default Profile".to_string();
        }
        if def.color.trim().is_empty() {
            def.color = DEFAULT_PROFILE_COLOR.to_string();
        }
        let (def_port, def_host_port, def_pairing_port) = default_profile_ports();
        if def.port < 1024 {
            def.port = def_port;
        }
        if def.host_port < 1024 {
            def.host_port = def_host_port;
        }
        if def.pairing_port < 1024 {
            def.pairing_port = def_pairing_port;
        }
    } else {
        reg.profiles.insert(0, default_profile_entry());
    }
    reg
}

pub fn save_registry(reg: &ProfileRegistry) -> Result<(), String> {
    let path = registry_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(reg).map_err(|e| e.to_string())?;
    std::fs::write(&path, body).map_err(|e| e.to_string())
}

pub fn slugify(name: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in name.trim().to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "profile".to_string()
    } else {
        trimmed.chars().take(40).collect()
    }
}

fn allocate_ports(reg: &ProfileRegistry) -> (u16, u16, u16) {
    let mut used = HashSet::new();
    for p in &reg.profiles {
        used.insert(p.port);
        used.insert(p.host_port);
        used.insert(p.pairing_port);
    }
    let mut api = 18791u16;
    while api < 60000 {
        let host = api + 100;
        let pair = api + 200;
        if !used.contains(&api)
            && !used.contains(&host)
            && !used.contains(&pair)
            && std::net::TcpListener::bind(("127.0.0.1", api)).is_ok()
        {
            return (api, host, pair);
        }
        api += 1;
    }
    (18791, 18891, 18991)
}

#[cfg(windows)]
fn to_wide(s: &str) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    std::ffi::OsStr::new(s)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

#[cfg(windows)]
pub fn is_profile_running(id: &str) -> bool {
    if id == current_profile_id() {
        return true;
    }
    const SYNCHRONIZE: u32 = 0x0010_0000;
    extern "system" {
        fn OpenMutexW(
            dw_desired_access: u32,
            b_inherit_handle: i32,
            lp_name: *const u16,
        ) -> *mut std::ffi::c_void;
        fn CloseHandle(h_object: *mut std::ffi::c_void) -> i32;
    }
    let name = to_wide(&mutex_name_for_profile_id(id));
    unsafe {
        let h = OpenMutexW(SYNCHRONIZE, 0, name.as_ptr());
        if !h.is_null() {
            let _ = CloseHandle(h);
            true
        } else {
            false
        }
    }
}

#[cfg(not(windows))]
pub fn is_profile_running(id: &str) -> bool {
    id == current_profile_id()
}

#[cfg(windows)]
pub fn focus_window_by_title(title: &str) -> bool {
    const SW_RESTORE: i32 = 9;
    extern "system" {
        fn FindWindowW(
            lp_class_name: *const u16,
            lp_window_name: *const u16,
        ) -> *mut std::ffi::c_void;
        fn ShowWindow(hwnd: *mut std::ffi::c_void, n_cmd_show: i32) -> i32;
        fn SetForegroundWindow(hwnd: *mut std::ffi::c_void) -> i32;
    }
    let wide = to_wide(title);
    unsafe {
        let hwnd = FindWindowW(std::ptr::null(), wide.as_ptr());
        if !hwnd.is_null() {
            ShowWindow(hwnd, SW_RESTORE);
            SetForegroundWindow(hwnd);
            true
        } else {
            false
        }
    }
}

#[cfg(not(windows))]
pub fn focus_window_by_title(_title: &str) -> bool {
    false
}

fn spawn_profile_process(id: &str) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("locate executable: {e}"))?;
    let mut cmd = std::process::Command::new(exe);
    cmd.arg(format!("--profile={id}"));
    // Strip parent instance's runtime overrides so the child resolves its own profile cleanly.
    for key in [
        "VCORE_DATA_DIR",
        "VCORE_DB_PATH",
        "VCORE_PORT",
        "VCORE_HOST_PORT",
        "VCORE_PAIRING_PORT",
        "VCORE_MODE",
        "VCORE_JOIN_URL",
        "VCORE_MASTER_KEY",
        "WEBVIEW2_USER_DATA_FOLDER",
        "VCORE_WEBVIEW2_CDP_PORT",
        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
    ] {
        cmd.env_remove(key);
    }
    cmd.spawn()
        .map_err(|e| format!("failed to launch profile window: {e}"))?;
    Ok(())
}

fn list_payload(reg: &ProfileRegistry) -> Value {
    let current = current_profile_id();
    let profiles: Vec<ProfileWithStatus> = reg
        .profiles
        .iter()
        .map(|p| ProfileWithStatus {
            id: p.id.clone(),
            name: p.name.clone(),
            slug: p.slug.clone(),
            color: p.color.clone(),
            port: p.port,
            host_port: p.host_port,
            pairing_port: p.pairing_port,
            data_dir: profile_data_dir(p).to_string_lossy().to_string(),
            is_default: p.is_default || p.id == DEFAULT_PROFILE_ID,
            is_current: p.id == current,
            running: is_profile_running(&p.id),
            created_at: p.created_at.clone(),
        })
        .collect();
    json!({
        "currentProfileId": current,
        "askOnStartup": reg.ask_on_startup,
        "shouldPromptOnStartup": should_prompt_on_startup() && reg.profiles.len() > 1,
        "profilesRootDir": profiles_root_dir().to_string_lossy().to_string(),
        "profiles": profiles,
    })
}

fn now_rfc3339() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("{secs}")
}

#[tauri::command]
pub fn profiles_list() -> Value {
    let reg = load_registry();
    list_payload(&reg)
}

#[tauri::command]
pub async fn profiles_create(
    name: String,
    color: Option<String>,
    copy_backends: Option<bool>,
    launch_now: Option<bool>,
) -> Result<Value, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Profile name is required.".to_string());
    }
    let mut reg = load_registry();
    let base_slug = slugify(trimmed);
    let mut slug = base_slug.clone();
    let mut idx = 2u32;
    while reg.profiles.iter().any(|p| p.slug == slug || p.id == slug) {
        slug = format!("{base_slug}-{idx}");
        idx += 1;
    }
    let (port, host_port, pairing_port) = allocate_ports(&reg);
    let entry = ProfileEntry {
        id: slug.clone(),
        name: trimmed.chars().take(60).collect(),
        slug: slug.clone(),
        color: color
            .filter(|c| c.starts_with('#') && c.len() == 7)
            .unwrap_or_else(|| "#78a9ff".to_string()),
        port,
        host_port,
        pairing_port,
        created_at: now_rfc3339(),
        is_default: false,
    };

    let data_dir = profile_data_dir(&entry);
    let webview_dir = profile_webview_dir(&entry);
    std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&webview_dir).map_err(|e| e.to_string())?;

    if copy_backends.unwrap_or(false) {
        let src_data = default_data_dir();
        if let Err(err) =
            vcore_server::ai_backend::copy_ai_backends_between_dbs(&src_data, &data_dir).await
        {
            eprintln!("profiles_create copy_ai_backends warning: {err}");
        }
    }

    reg.profiles.push(entry.clone());
    save_registry(&reg)?;

    let mut launched = false;
    if launch_now.unwrap_or(false) {
        spawn_profile_process(&entry.id)?;
        launched = true;
    }

    let mut payload = list_payload(&reg);
    if let Some(obj) = payload.as_object_mut() {
        obj.insert("createdId".to_string(), json!(entry.id));
        obj.insert("launched".to_string(), json!(launched));
    }
    Ok(payload)
}

#[tauri::command]
pub fn profiles_update(
    app: tauri::AppHandle,
    id: String,
    name: Option<String>,
    color: Option<String>,
) -> Result<Value, String> {
    let mut reg = load_registry();
    let entry = reg
        .profiles
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or_else(|| "Profile not found.".to_string())?;
    if let Some(n) = name {
        let trimmed = n.trim();
        if !trimmed.is_empty() {
            entry.name = trimmed.chars().take(60).collect();
        }
    }
    if let Some(c) = color {
        if c.starts_with('#') && c.len() == 7 {
            entry.color = c;
        }
    }
    let updated_title = window_title_for_profile(entry);
    let is_current = entry.id == current_profile_id();
    save_registry(&reg)?;

    if is_current {
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.set_title(&updated_title);
        }
    }
    Ok(list_payload(&reg))
}

#[tauri::command]
pub fn profiles_delete(id: String) -> Result<Value, String> {
    if id == DEFAULT_PROFILE_ID {
        return Err("Default Profile cannot be deleted.".to_string());
    }
    if is_profile_running(&id) {
        return Err("Close this profile's window before deleting it.".to_string());
    }
    let mut reg = load_registry();
    let pos = reg
        .profiles
        .iter()
        .position(|p| p.id == id)
        .ok_or_else(|| "Profile not found.".to_string())?;
    let entry = reg.profiles.remove(pos);
    if reg.last_profile_id == id {
        reg.last_profile_id = DEFAULT_PROFILE_ID.to_string();
    }
    save_registry(&reg)?;

    let root = profile_root_dir(&entry);
    if root.exists() && root.starts_with(profiles_root_dir()) {
        let _ = std::fs::remove_dir_all(&root);
    }
    Ok(list_payload(&reg))
}

#[tauri::command]
pub fn profiles_launch(id: String) -> Result<Value, String> {
    let reg = load_registry();
    let entry = reg
        .profiles
        .iter()
        .find(|p| p.id == id)
        .ok_or_else(|| "Profile not found.".to_string())?;
    let title = window_title_for_profile(entry);
    if is_profile_running(&entry.id) {
        let _ = focus_window_by_title(&title);
        return Ok(json!({
            "action": "focused",
            "id": entry.id,
            "name": entry.name,
        }));
    }
    spawn_profile_process(&entry.id)?;
    Ok(json!({
        "action": "launched",
        "id": entry.id,
        "name": entry.name,
    }))
}

#[tauri::command]
pub fn profiles_open_folder(id: String) -> Result<(), String> {
    let reg = load_registry();
    let entry = reg
        .profiles
        .iter()
        .find(|p| p.id == id)
        .ok_or_else(|| "Profile not found.".to_string())?;
    let dir = profile_data_dir(entry);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(&dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn profiles_set_ask_on_startup(enabled: bool) -> Result<Value, String> {
    let mut reg = load_registry();
    reg.ask_on_startup = enabled;
    if !enabled {
        PROMPT_ON_STARTUP.store(false, Ordering::Relaxed);
    }
    save_registry(&reg)?;
    Ok(list_payload(&reg))
}

#[tauri::command]
pub fn profiles_dismiss_startup_prompt() -> bool {
    PROMPT_ON_STARTUP.store(false, Ordering::Relaxed);
    true
}
