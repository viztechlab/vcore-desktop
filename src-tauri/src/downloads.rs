//! Native download support for the desktop shell.
//!
//! Downloads used to leave through `<a download>` anchors: WebView2 saved them
//! straight into the default Downloads folder with no prompt and no feedback.
//! These commands put a real Save As dialog in front of every download
//! (starting in the user's configured download folder) and write the bytes
//! there, so the UI can confirm exactly where the file landed.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    use base64::Engine as _;
    let trimmed = input.trim();
    // Accept either raw base64 or a `data:<mime>;base64,<payload>` URL.
    let payload = if trimmed.starts_with("data:") {
        trimmed.rsplit(',').next().unwrap_or("")
    } else {
        trimmed
    };
    base64::engine::general_purpose::STANDARD
        .decode(payload.trim())
        .map_err(|e| format!("Invalid download payload: {e}"))
}

/// The OS Downloads folder, used when no download directory is configured.
fn downloads_dir() -> PathBuf {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        if !profile.trim().is_empty() {
            return PathBuf::from(profile).join("Downloads");
        }
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        if !local.trim().is_empty() {
            return PathBuf::from(local).join("Downloads");
        }
    }
    std::env::temp_dir()
}

/// Where the Save As dialog should open: the configured folder when it is (or
/// can be made) usable, otherwise the OS Downloads folder.
fn resolve_initial_dir(default_dir: Option<String>) -> PathBuf {
    if let Some(dir) = default_dir
        .map(|d| d.trim().to_string())
        .filter(|d| !d.is_empty())
    {
        let p = PathBuf::from(dir);
        if std::fs::create_dir_all(&p).is_ok() && p.is_dir() {
            return p;
        }
    }
    let fallback = downloads_dir();
    let _ = std::fs::create_dir_all(&fallback);
    if fallback.is_dir() {
        fallback
    } else {
        std::env::temp_dir()
    }
}

/// Strip anything Windows would reject (or that would escape the folder the
/// user just picked in the dialog).
fn sanitize_file_name(name: &str) -> String {
    let base = name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim()
        .trim_matches(|c| c == '.' || c == ' ');
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') {
                '-'
            } else {
                c
            }
        })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.').to_string();
    if cleaned.is_empty() {
        "download".to_string()
    } else {
        cleaned
    }
}

/// JSON response for a chosen/created download target.
fn saved_path_json(target: &Path) -> Value {
    let dir = target
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    json!({
        "cancelled": false,
        "ok": true,
        "path": target.to_string_lossy(),
        "dir": dir,
        "name": name,
    })
}

/// `name.ext` if free, else `name (1).ext`, `name (2).ext`, ...
/// Used when "Ask where to save" is off so a direct save never overwrites a
/// previous download silently.
fn unique_download_path(dir: &Path, file_name: &str) -> PathBuf {
    let first = dir.join(file_name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(file_name);
    let stem = p
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("download");
    let ext = p
        .extension()
        .and_then(|s| s.to_str())
        .map(|e| format!(".{e}"))
        .unwrap_or_default();
    for i in 1..=9999 {
        let candidate = dir.join(format!("{stem} ({i}){ext}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    dir.join(format!("{stem} ({stamp}){ext}"))
}

/// Owner window handle passed across the blocking-dialog thread boundary as a
/// raw `isize` (window handles are plain pointers, not `Send`).
#[cfg(windows)]
type OwnerHandle = isize;
#[cfg(windows)]
fn owner_handle(window: &tauri::Window) -> OwnerHandle {
    window.hwnd().map(|h| h.0 as isize).unwrap_or(0)
}
#[cfg(not(windows))]
type OwnerHandle = isize;
#[cfg(not(windows))]
fn owner_handle(_window: &tauri::Window) -> OwnerHandle {
    0
}

/// Default download folder shown in Settings when nothing custom is set.
#[tauri::command]
pub fn default_download_dir() -> String {
    downloads_dir().to_string_lossy().to_string()
}

#[tauri::command]
pub async fn pick_database_file(
    webview: tauri::Webview,
    kind: Option<String>,
) -> Result<Option<String>, String> {
    if webview.label() != "main" { return Err("Access denied.".into()); }
    #[cfg(windows)]
    {
        let owner = owner_handle(&webview.window());
        let is_access = kind.as_deref() == Some("access");
        tauri::async_runtime::spawn_blocking(move || native::pick_database(owner, is_access))
            .await.map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = kind;
        Err("Enter an absolute path to your database file.".into())
    }
}

/// Pick the destination path BEFORE the frontend fetches/encodes the bytes.
///
/// This is the fast path that fixes the "click Download, hang for seconds,
/// then the Save As dialog appears" delay: opening the dialog no longer waits
/// for the whole file to be fetched, base64-encoded and decoded. When
/// `ask` is false the target is computed directly inside the configured
/// folder (or system Downloads) and the caller saves without a dialog.
#[tauri::command]
pub async fn prepare_download_path(
    window: tauri::Window,
    file_name: String,
    default_dir: Option<String>,
    ask: Option<bool>,
) -> Result<Value, String> {
    let name = sanitize_file_name(&file_name);
    let initial_dir = resolve_initial_dir(default_dir);
    let ask = ask.unwrap_or(true);
    let owner = owner_handle(&window);
    tauri::async_runtime::spawn_blocking(move || {
        if ask {
            native::pick_save_path(owner, &name, &initial_dir)
        } else {
            std::fs::create_dir_all(&initial_dir)
                .map_err(|e| format!("Could not create download folder: {e}"))?;
            let target = unique_download_path(&initial_dir, &name);
            Ok(saved_path_json(&target))
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A temporary `.vcore-part-*` file next to the target so a cancelled or
/// failed download never truncates/overwrites an existing file. The part file
/// is renamed over the target only on `finish`.
fn part_path_for(target: &Path) -> PathBuf {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "download".into());
    let parent = target
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(std::env::temp_dir);
    parent.join(format!(".{name}.vcore-part-{pid}-{stamp}"))
}

fn is_part_path(part: &Path) -> bool {
    part.file_name()
        .map(|n| n.to_string_lossy().contains(".vcore-part-"))
        .unwrap_or(false)
}

fn create_part_file(part: &Path) -> Result<(), String> {
    if let Some(parent) = part.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Could not create download folder: {e}"))?;
    }
    std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(part)
        .map_err(|e| format!("Could not create temporary download file: {e}"))?;
    Ok(())
}

fn append_part_bytes(part: &Path, bytes: &[u8]) -> Result<usize, String> {
    use std::io::Write as _;
    let mut file = std::fs::OpenOptions::new()
        .append(true)
        .open(part)
        .map_err(|e| format!("Could not open temporary download file: {e}"))?;
    file.write_all(bytes)
        .map_err(|e| format!("Could not write download data: {e}"))?;
    Ok(bytes.len())
}

fn finish_part_file(part: &Path, target: &Path, expected_bytes: u64) -> Result<(), String> {
    let actual = std::fs::metadata(part)
        .map_err(|e| format!("Temporary download file is missing: {e}"))?
        .len();
    if expected_bytes > 0 && actual != expected_bytes {
        return Err(format!(
            "Download size mismatch (expected {expected_bytes} bytes, got {actual})."
        ));
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Could not create download folder: {e}"))?;
    }
    if target.exists() {
        std::fs::remove_file(target)
            .map_err(|e| format!("Could not replace existing file: {e}"))?;
    }
    std::fs::rename(part, target).map_err(|e| format!("Could not finalize download: {e}"))?;
    Ok(())
}

fn remove_part_file(part: &Path) -> Result<(), String> {
    match std::fs::remove_file(part) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Could not remove temporary download file: {e}")),
    }
}

/// Write the bytes to the path chosen by `prepare_download_path`.
#[tauri::command]
pub async fn write_download_file(path: String, data_base64: String) -> Result<Value, String> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err("Download destination path is empty.".into());
    }
    let target = PathBuf::from(trimmed);
    if !target.is_absolute() {
        return Err("Download destination path must be absolute.".into());
    }
    let bytes = decode_base64(&data_base64)?;
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Could not create download folder: {e}"))?;
        }
        std::fs::write(&target, bytes).map_err(|e| format!("Could not write file: {e}"))?;
        Ok(saved_path_json(&target))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Open a temporary part file next to the destination path. The frontend then
/// streams chunks with `download_write_chunk`, reports progress as each chunk
/// is accepted, and calls `download_finish_write` or `download_abort_write`.
#[tauri::command]
pub async fn download_begin_write(path: String) -> Result<Value, String> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err("Download destination path is empty.".into());
    }
    let target = PathBuf::from(trimmed);
    if !target.is_absolute() {
        return Err("Download destination path must be absolute.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let part = part_path_for(&target);
        create_part_file(&part)?;
        let mut out = saved_path_json(&target);
        if let Some(obj) = out.as_object_mut() {
            obj.insert("partPath".into(), json!(part.to_string_lossy()));
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Append one base64-encoded chunk to an in-progress `.vcore-part-*` file.
#[tauri::command]
pub async fn download_write_chunk(part_path: String, data_base64: String) -> Result<Value, String> {
    let part = PathBuf::from(part_path.trim());
    if !part.is_absolute() || !is_part_path(&part) {
        return Err("Invalid temporary download path.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = decode_base64(&data_base64)?;
        let written = append_part_bytes(&part, &bytes)?;
        Ok(json!({ "ok": true, "bytes": written }))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Finalize a streamed download: verify length, replace the target atomically
/// from its part file, and return the final path/dir/name.
#[tauri::command]
pub async fn download_finish_write(
    part_path: String,
    path: String,
    expected_bytes: u64,
) -> Result<Value, String> {
    let part = PathBuf::from(part_path.trim());
    if !part.is_absolute() || !is_part_path(&part) {
        return Err("Invalid temporary download path.".into());
    }
    let target = PathBuf::from(path.trim());
    if target.as_os_str().is_empty() || !target.is_absolute() {
        return Err("Download destination path must be absolute.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        finish_part_file(&part, &target, expected_bytes)?;
        Ok(saved_path_json(&target))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Delete an unfinished part file (cancel or failed download).
#[tauri::command]
pub async fn download_abort_write(part_path: String) -> Result<Value, String> {
    let part = PathBuf::from(part_path.trim());
    if !part.is_absolute() || !is_part_path(&part) {
        return Err("Invalid temporary download path.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        remove_part_file(&part)?;
        Ok(json!({ "ok": true }))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Show a native Save As dialog and write `data_base64` to the chosen path.
///
/// Returns `{ cancelled: true }` when the user dismissed the dialog, otherwise
/// `{ cancelled: false, path, dir, name }` with the final location on disk.
/// Kept for compatibility; the UI now splits dialog and write into separate
/// commands so the picker appears immediately and writes can stream progress.
#[tauri::command]
pub async fn download_save_file(
    window: tauri::Window,
    file_name: String,
    default_dir: Option<String>,
    data_base64: String,
) -> Result<Value, String> {
    let bytes = decode_base64(&data_base64)?;
    let name = sanitize_file_name(&file_name);
    let initial_dir = resolve_initial_dir(default_dir);
    let owner = owner_handle(&window);
    tauri::async_runtime::spawn_blocking(move || {
        native::save_file_dialog(owner, &name, &initial_dir, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Native folder picker for the Downloads setting. Returns `None` on cancel.
#[tauri::command]
pub async fn pick_directory_dialog(
    window: tauri::Window,
    initial_dir: Option<String>,
) -> Result<Option<String>, String> {
    let start = resolve_initial_dir(initial_dir);
    let owner = owner_handle(&window);
    tauri::async_runtime::spawn_blocking(move || native::pick_folder(owner, &start))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(windows)]
mod native {
    use super::{json, saved_path_json, Path, PathBuf, Value};
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::System::Com::{
        CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED,
        COINIT_DISABLE_OLE1DDE,
    };
    use windows_sys::Win32::UI::Controls::Dialogs::{
        GetSaveFileNameW, OPENFILENAMEW, OFN_EXPLORER, OFN_HIDEREADONLY, OFN_NOCHANGEDIR,
        OFN_OVERWRITEPROMPT, OFN_PATHMUSTEXIST,
    };
    use windows_sys::Win32::UI::Shell::{
        SHBrowseForFolderW, SHGetPathFromIDListW, BIF_NEWDIALOGSTYLE, BIF_RETURNONLYFSDIRS,
        BROWSEINFOW,
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// Filter string is a sequence of `label\0pattern\0` pairs ending in `\0\0`.
    fn wide_double_null(pairs: &[(&str, &str)]) -> Vec<u16> {
        let mut out = Vec::new();
        for (label, pattern) in pairs {
            out.extend(label.encode_utf16());
            out.push(0);
            out.extend(pattern.encode_utf16());
            out.push(0);
        }
        out.push(0);
        out
    }

    fn filter_for(name: &str) -> Vec<u16> {
        let ext = name
            .rsplit('.')
            .next()
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        let looks_like_ext = !ext.is_empty()
            && ext.len() <= 8
            && ext.chars().all(|c| c.is_ascii_alphanumeric())
            && name.contains('.');
        if !looks_like_ext {
            return wide_double_null(&[("All Files (*.*)", "*.*")]);
        }
        let label = format!("*.{ext} files");
        let pattern = format!("*.{ext}");
        wide_double_null(&[(&label, &pattern), ("All Files (*.*)", "*.*")])
    }

    /// Runs a blocking common dialog. The Explorer-style dialogs need COM on
    /// the calling worker thread; ignore an already-initialized mode.
    fn with_com<T>(f: impl FnOnce() -> T) -> T {
        unsafe {
            let hr = CoInitializeEx(
                std::ptr::null(),
                (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
            );
            let result = f();
            if hr >= 0 {
                CoUninitialize();
            }
            result
        }
    }

    /// Select an existing SQLite or Microsoft Access file without changing the process working directory.
    pub fn pick_database(owner: isize, is_access: bool) -> Option<String> {
        use windows_sys::Win32::UI::Controls::Dialogs::{GetOpenFileNameW, OFN_FILEMUSTEXIST};
        let filters = if is_access {
            wide_double_null(&[
                ("Microsoft Access database", "*.accdb;*.mdb"),
                ("All files", "*.*"),
            ])
        } else {
            wide_double_null(&[
                ("SQLite database", "*.sqlite;*.sqlite3;*.db;*.db3"),
                ("All files", "*.*"),
            ])
        };
        let mut path = vec![0u16; 32768];
        let mut dialog: OPENFILENAMEW = unsafe { std::mem::zeroed() };
        dialog.lStructSize = std::mem::size_of::<OPENFILENAMEW>() as u32;
        dialog.hwndOwner = owner as HWND;
        dialog.lpstrFilter = filters.as_ptr();
        dialog.lpstrFile = path.as_mut_ptr();
        dialog.nMaxFile = path.len() as u32;
        dialog.Flags = OFN_EXPLORER | OFN_NOCHANGEDIR | OFN_FILEMUSTEXIST | OFN_HIDEREADONLY;
        if with_com(|| unsafe { GetOpenFileNameW(&mut dialog) }) == 0 { return None; }
        Some(String::from_utf16_lossy(&path[..path.iter().position(|c| *c == 0)?]))
    }

    fn show_save_dialog(owner: isize, file_name: &str, initial_dir: &Path) -> Option<PathBuf> {
        let owner: HWND = owner as HWND;
        let mut buf: Vec<u16> = vec![0; 4096];
        // Seed the file-name box with the initial folder so the dialog opens
        // there with the suggested name already filled in.
        let seed = if initial_dir.is_dir() {
            format!(
                "{}\\{}",
                initial_dir.to_string_lossy().trim_end_matches(['\\', '/']),
                file_name
            )
        } else {
            file_name.to_string()
        };
        for (i, u) in seed.encode_utf16().enumerate() {
            if i + 1 >= buf.len() {
                break;
            }
            buf[i] = u;
        }
        let filter = filter_for(file_name);
        let title = wide("Save file");
        let init_w = wide(&initial_dir.to_string_lossy());
        let mut ofn: OPENFILENAMEW = unsafe { std::mem::zeroed() };
        ofn.lStructSize = std::mem::size_of::<OPENFILENAMEW>() as u32;
        ofn.hwndOwner = owner;
        ofn.lpstrFilter = filter.as_ptr();
        ofn.nFilterIndex = 1;
        ofn.lpstrFile = buf.as_mut_ptr();
        ofn.nMaxFile = buf.len() as u32;
        ofn.lpstrInitialDir = if initial_dir.is_dir() {
            init_w.as_ptr()
        } else {
            std::ptr::null()
        };
        ofn.lpstrTitle = title.as_ptr();
        ofn.Flags =
            OFN_EXPLORER | OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR | OFN_HIDEREADONLY;
        let ok = with_com(|| unsafe { GetSaveFileNameW(&mut ofn) });
        if ok == 0 {
            return None;
        }
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let path_str = String::from_utf16_lossy(&buf[..len]);
        if path_str.trim().is_empty() {
            return None;
        }
        Some(PathBuf::from(path_str))
    }

    pub fn pick_save_path(
        owner: isize,
        file_name: &str,
        initial_dir: &Path,
    ) -> Result<Value, String> {
        Ok(match show_save_dialog(owner, file_name, initial_dir) {
            Some(target) => saved_path_json(&target),
            None => json!({ "cancelled": true }),
        })
    }

    pub fn save_file_dialog(
        owner: isize,
        file_name: &str,
        initial_dir: &Path,
        bytes: &[u8],
    ) -> Result<Value, String> {
        Ok(match show_save_dialog(owner, file_name, initial_dir) {
            None => json!({ "cancelled": true }),
            Some(target) => {
                std::fs::write(&target, bytes)
                    .map_err(|e| format!("Could not write file: {e}"))?;
                saved_path_json(&target)
            }
        })
    }

    pub fn pick_folder(owner: isize, _initial_dir: &Path) -> Result<Option<String>, String> {
        let owner: HWND = owner as HWND;
        let title = wide("Select download folder");
        let mut display = vec![0u16; 260];
        let mut bi: BROWSEINFOW = unsafe { std::mem::zeroed() };
        bi.hwndOwner = owner;
        bi.pszDisplayName = display.as_mut_ptr();
        bi.lpszTitle = title.as_ptr();
        bi.ulFlags = BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE;
        let pidl = with_com(|| unsafe { SHBrowseForFolderW(&bi) });
        if pidl.is_null() {
            return Ok(None);
        }
        let mut pathbuf = vec![0u16; 1024];
        let ok = unsafe { SHGetPathFromIDListW(pidl, pathbuf.as_mut_ptr()) };
        unsafe { CoTaskMemFree(pidl as *const core::ffi::c_void) };
        if ok == 0 {
            return Ok(None);
        }
        let len = pathbuf.iter().position(|&c| c == 0).unwrap_or(0);
        Ok(Some(String::from_utf16_lossy(&pathbuf[..len])))
    }
}

#[cfg(not(windows))]
mod native {
    use super::{Path, Value};

    pub fn pick_save_path(
        _owner: isize,
        _file_name: &str,
        _initial_dir: &Path,
    ) -> Result<Value, String> {
        Err("The native save dialog is only implemented on Windows.".into())
    }

    pub fn save_file_dialog(
        _owner: isize,
        _file_name: &str,
        _initial_dir: &Path,
        _bytes: &[u8],
    ) -> Result<Value, String> {
        Err("The native save dialog is only implemented on Windows.".into())
    }

    pub fn pick_folder(_owner: isize, _initial_dir: &Path) -> Result<Option<String>, String> {
        Err("The native folder picker is only implemented on Windows.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_strips_directories_and_illegal_chars() {
        assert_eq!(sanitize_file_name("C:\\Users\\x\\secret.png"), "secret.png");
        assert_eq!(sanitize_file_name("..\\..\\evil.txt"), "evil.txt");
        assert_eq!(sanitize_file_name("a:b*c?.txt"), "a-b-c-.txt");
        assert_eq!(sanitize_file_name("notes.txt"), "notes.txt");
        assert_eq!(sanitize_file_name("   "), "download");
    }

    #[test]
    fn decode_accepts_raw_and_data_url_base64() {
        assert_eq!(decode_base64("aGk=").unwrap(), b"hi");
        assert_eq!(decode_base64("data:text/plain;base64,aGk=").unwrap(), b"hi");
        assert!(decode_base64("not base64!!").is_err());
    }

    #[test]
    fn direct_save_picks_a_free_name_instead_of_overwriting() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("vcore-download-test-{stamp}"));
        std::fs::create_dir_all(&dir).unwrap();
        let first = unique_download_path(&dir, "report.pdf");
        assert_eq!(first.file_name().unwrap().to_string_lossy(), "report.pdf");
        std::fs::write(&first, b"one").unwrap();
        let second = unique_download_path(&dir, "report.pdf");
        assert_eq!(second.file_name().unwrap().to_string_lossy(), "report (1).pdf");
        std::fs::write(&second, b"two").unwrap();
        let third = unique_download_path(&dir, "report.pdf");
        assert_eq!(third.file_name().unwrap().to_string_lossy(), "report (2).pdf");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn streamed_part_file_finalizes_and_aborts_without_touching_existing() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("vcore-part-test-{stamp}"));
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("report.bin");
        std::fs::write(&target, b"old").unwrap();

        let part = part_path_for(&target);
        assert!(is_part_path(&part));
        create_part_file(&part).unwrap();
        assert_eq!(append_part_bytes(&part, b"hel").unwrap(), 3);
        assert_eq!(append_part_bytes(&part, b"lo").unwrap(), 2);
        // Existing target stays untouched until finish.
        assert_eq!(std::fs::read(&target).unwrap(), b"old");
        finish_part_file(&part, &target, 5).unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"hello");
        assert!(!part.exists());

        // Aborted part leaves target untouched and removes the part file.
        let part2 = part_path_for(&target);
        create_part_file(&part2).unwrap();
        append_part_bytes(&part2, b"partial").unwrap();
        remove_part_file(&part2).unwrap();
        assert!(!part2.exists());
        assert_eq!(std::fs::read(&target).unwrap(), b"hello");

        // Size mismatch refuses to replace the target.
        let part3 = part_path_for(&target);
        create_part_file(&part3).unwrap();
        append_part_bytes(&part3, b"abc").unwrap();
        assert!(finish_part_file(&part3, &target, 99).is_err());
        assert_eq!(std::fs::read(&target).unwrap(), b"hello");
        let _ = std::fs::remove_file(&part3);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
