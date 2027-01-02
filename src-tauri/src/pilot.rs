//! Native Tauri v2 windows and Win32 global hotkeys for VCORE Pilot:
//! - `pilot-bar`: always-on-top, frameless, transparent floating command strip (WDA_EXCLUDEFROMCAPTURE)
//! - `pilot-overlay`: full-display transparent click-through overlay for virtual pointer, marks & numbers
//! - `pilot-review`: isolated always-on-top approval dialog window (BAR-5)
//! - Global hotkey thread (`Ctrl+Shift+Space`, fallback `Alt+Space` / `Ctrl+Alt+Space`).

use serde_json::json;
use tauri::{
    window::Color, AppHandle, LogicalPosition, LogicalSize, Manager, WebviewUrl,
    WebviewWindowBuilder,
};

pub const BAR_LABEL: &str = "pilot-bar";
pub const OVERLAY_LABEL: &str = "pilot-overlay";
pub const REVIEW_LABEL: &str = "pilot-review";

#[cfg(windows)]
const PILOT_IPC_TITLE: &str = "VCORE.Pilot.IPC";
#[cfg(windows)]
const WM_PILOT_OPEN: u32 = 0x0400 + 101;
#[cfg(windows)]
const WM_PILOT_SETTINGS: u32 = 0x0400 + 102;
#[cfg(windows)]
const WM_PILOT_END_CONV: u32 = 0x0400 + 103;
#[cfg(windows)]
const WM_PILOT_QUIT: u32 = 0x0400 + 104;

/// If the app was launched by a Windows Taskbar Jump List task (`--pilot-action=...`),
/// forward the action to the already-running instance and return `true` so this helper
/// invocation exits immediately without starting a second app instance.
pub fn try_forward_cli_action() -> bool {
    #[cfg(windows)]
    {
        let action = std::env::args().find_map(|a| a.strip_prefix("--pilot-action=").map(str::to_string));
        let Some(action) = action else {
            return false;
        };
        let msg = match action.as_str() {
            "open" => WM_PILOT_OPEN,
            "settings" => WM_PILOT_SETTINGS,
            "end-conversation" => WM_PILOT_END_CONV,
            "quit" => WM_PILOT_QUIT,
            _ => return false,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{FindWindowExW, PostMessageW, HWND_MESSAGE};
        let title: Vec<u16> = PILOT_IPC_TITLE.encode_utf16().chain(std::iter::once(0)).collect();
        let hwnd = unsafe {
            FindWindowExW(HWND_MESSAGE, std::ptr::null_mut(), std::ptr::null(), title.as_ptr())
        };
        if !hwnd.is_null() {
            unsafe {
                let _ = PostMessageW(hwnd, msg, 0, 0);
            }
            return true;
        }
        // App not running: quit/end-conversation are no-ops; open/settings let the app launch normally.
        return matches!(action.as_str(), "end-conversation" | "quit");
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Exclude a Tauri window from OS screen capture so VCORE Pilot's bar & pointer
/// never appear in screenshots sent to vision models (BAR-4, SEE-6).
#[cfg(windows)]
fn apply_exclude_from_capture(win: &tauri::WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE,
    };
    if let Ok(hwnd) = win.hwnd() {
        unsafe {
            let _ = SetWindowDisplayAffinity(hwnd.0 as _, WDA_EXCLUDEFROMCAPTURE);
        }
    }
}

#[cfg(not(windows))]
fn apply_exclude_from_capture(_win: &tauri::WebviewWindow) {}

/// Mark an overlay window non-activating (`WS_EX_NOACTIVATE`) so showing marks or
/// virtual pointer never steals keyboard focus from the user's active app.
#[cfg(windows)]
fn apply_no_activate(win: &tauri::WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_LAYERED, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
    };
    if let Ok(hwnd) = win.hwnd() {
        unsafe {
            let cur = GetWindowLongPtrW(hwnd.0 as _, GWL_EXSTYLE);
            let _ = SetWindowLongPtrW(
                hwnd.0 as _,
                GWL_EXSTYLE,
                cur | (WS_EX_NOACTIVATE as isize)
                    | (WS_EX_TOOLWINDOW as isize)
                    | (WS_EX_LAYERED as isize)
                    | (WS_EX_TRANSPARENT as isize),
            );
        }
    }
}

#[cfg(not(windows))]
fn apply_no_activate(_win: &tauri::WebviewWindow) {}

/// Give `pilot-bar` its own Windows AppUserModelID (`VCORE.Cowork.Pilot`) so Windows
/// shows VCORE Pilot as a separate taskbar icon instead of grouping it under VCORE Cowork Desktop.
#[cfg(windows)]
fn apply_pilot_taskbar_identity(win: &tauri::WebviewWindow) {
    use core::ffi::c_void;

    #[repr(C)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    #[repr(C)]
    struct PropertyKey {
        fmtid: Guid,
        pid: u32,
    }

    #[repr(C)]
    struct PropVariantLpwstr {
        vt: u16,
        r1: u16,
        r2: u16,
        r3: u16,
        ptr: *const u16,
        _pad: usize,
    }

    #[repr(C)]
    struct IPropertyStoreVtbl {
        query_interface: usize,
        add_ref: usize,
        release: unsafe extern "system" fn(*mut c_void) -> u32,
        get_count: usize,
        get_at: usize,
        get_value: usize,
        set_value: unsafe extern "system" fn(
            *mut c_void,
            *const PropertyKey,
            *const PropVariantLpwstr,
        ) -> i32,
        commit: unsafe extern "system" fn(*mut c_void) -> i32,
    }

    #[repr(C)]
    struct IPropertyStore {
        vtbl: *const IPropertyStoreVtbl,
    }

    #[link(name = "shell32")]
    extern "system" {
        fn SHGetPropertyStoreForWindow(
            hwnd: *mut c_void,
            riid: *const Guid,
            ppv: *mut *mut c_void,
        ) -> i32;
    }

    const IID_IPROPERTYSTORE: Guid = Guid {
        data1: 0x886d8eeb,
        data2: 0x8cf2,
        data3: 0x4446,
        data4: [0x8d, 0x02, 0xcd, 0xba, 0x1d, 0xbd, 0xcf, 0x99],
    };
    const FMTID_APPUSERMODEL: Guid = Guid {
        data1: 0x9f4c2855,
        data2: 0x9f79,
        data3: 0x4b39,
        data4: [0xa8, 0xd0, 0xe1, 0xd4, 0x2d, 0xe1, 0xd5, 0xf3],
    };
    const PKEY_APPUSERMODEL_ID: PropertyKey = PropertyKey {
        fmtid: FMTID_APPUSERMODEL,
        pid: 5,
    };
    const PKEY_APPUSERMODEL_RELAUNCH_DISPLAY_NAME: PropertyKey = PropertyKey {
        fmtid: FMTID_APPUSERMODEL,
        pid: 4,
    };
    const VT_LPWSTR: u16 = 31;

    let Ok(hwnd) = win.hwnd() else {
        return;
    };
    unsafe {
        let mut raw_store: *mut c_void = core::ptr::null_mut();
        if SHGetPropertyStoreForWindow(hwnd.0 as *mut c_void, &IID_IPROPERTYSTORE, &mut raw_store)
            != 0
            || raw_store.is_null()
        {
            return;
        }
        let store = raw_store as *mut IPropertyStore;
        let vtbl = &*(*store).vtbl;

        let aumid: Vec<u16> = "VCORE.Cowork.Pilot\0".encode_utf16().collect();
        let pv_id = PropVariantLpwstr {
            vt: VT_LPWSTR,
            r1: 0,
            r2: 0,
            r3: 0,
            ptr: aumid.as_ptr(),
            _pad: 0,
        };
        let _ = (vtbl.set_value)(raw_store, &PKEY_APPUSERMODEL_ID, &pv_id);

        let display_name: Vec<u16> = "VCORE Pilot\0".encode_utf16().collect();
        let pv_name = PropVariantLpwstr {
            vt: VT_LPWSTR,
            r1: 0,
            r2: 0,
            r3: 0,
            ptr: display_name.as_ptr(),
            _pad: 0,
        };
        let _ = (vtbl.set_value)(
            raw_store,
            &PKEY_APPUSERMODEL_RELAUNCH_DISPLAY_NAME,
            &pv_name,
        );

        let _ = (vtbl.commit)(raw_store);
        let _ = (vtbl.release)(raw_store);
    }
}

#[cfg(not(windows))]
fn apply_pilot_taskbar_identity(_win: &tauri::WebviewWindow) {}

/// Programmatically render a crisp 64×64 blue orb RGBA icon with the VC mark inside
/// so VCORE Pilot has a distinct taskbar icon matching its floating orb.
fn build_pilot_orb_icon() -> tauri::image::Image<'static> {
    const SIZE: u32 = 64;
    const POLYS: [&[(f32, f32)]; 4] = [
        &[(0.0, 12.0), (21.0, 12.0), (33.0, 48.0), (23.0, 76.0)],
        &[(52.0, 12.0), (73.0, 12.0), (48.0, 88.0), (27.0, 88.0)],
        &[(78.0, 12.0), (99.0, 12.0), (92.0, 32.0), (71.0, 32.0)],
        &[(59.0, 68.0), (87.0, 68.0), (80.0, 88.0), (52.0, 88.0)],
    ];

    fn point_in_poly(px: f32, py: f32, poly: &[(f32, f32)]) -> bool {
        let mut inside = false;
        let mut j = poly.len() - 1;
        for i in 0..poly.len() {
            let (xi, yi) = poly[i];
            let (xj, yj) = poly[j];
            if ((yi > py) != (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi) + xi) {
                inside = !inside;
            }
            j = i;
        }
        inside
    }

    let mut rgba = vec![0u8; (SIZE * SIZE * 4) as usize];
    let center = (SIZE as f32) * 0.5;
    let radius = (SIZE as f32) * 0.47;

    for y in 0..SIZE {
        for x in 0..SIZE {
            let mut r_acc = 0.0f32;
            let mut g_acc = 0.0f32;
            let mut b_acc = 0.0f32;
            let mut a_acc = 0.0f32;

            // 2×2 supersampling for crisp anti-aliased orb & logo edges
            for sy in 0..2 {
                for sx in 0..2 {
                    let fx = x as f32 + (sx as f32 + 0.5) * 0.5;
                    let fy = y as f32 + (sy as f32 + 0.5) * 0.5;
                    let dx = fx - center;
                    let dy = fy - center;
                    let dist = (dx * dx + dy * dy).sqrt();
                    let alpha = (radius - dist + 0.75).clamp(0.0, 1.0);
                    if alpha <= 0.0 {
                        continue;
                    }

                    // Blue radial gradient matching the Pilot orb (#e0f2fe -> #7dd3fc -> #3b82f6 -> #1d4ed8)
                    let hx = fx / SIZE as f32 - 0.35;
                    let hy = fy / SIZE as f32 - 0.30;
                    let t = ((hx * hx + hy * hy).sqrt() * 1.45).clamp(0.0, 1.0);
                    let (mut r, mut g, mut b) = if t < 0.48 {
                        let k = t / 0.48;
                        (
                            224.0 + (125.0 - 224.0) * k,
                            242.0 + (211.0 - 242.0) * k,
                            254.0 + (252.0 - 254.0) * k,
                        )
                    } else {
                        let k = (t - 0.48) / 0.52;
                        (
                            125.0 + (37.0 - 125.0) * k,
                            211.0 + (99.0 - 211.0) * k,
                            252.0 + (235.0 - 252.0) * k,
                        )
                    };

                    // Map pixel into 0..100 SVG space centered inside the orb (34×34 box)
                    let lx = (fx - 15.0) * (100.0 / 34.0);
                    let ly = (fy - 15.0) * (100.0 / 34.0);
                    if (0.0..=100.0).contains(&lx)
                        && (0.0..=100.0).contains(&ly)
                        && POLYS.iter().any(|p| point_in_poly(lx, ly, p))
                    {
                        r = 24.0;
                        g = 24.0;
                        b = 27.0;
                    }

                    r_acc += r * alpha;
                    g_acc += g * alpha;
                    b_acc += b * alpha;
                    a_acc += alpha;
                }
            }

            let idx = ((y * SIZE + x) * 4) as usize;
            if a_acc > 0.0 {
                rgba[idx] = (r_acc / a_acc).round().clamp(0.0, 255.0) as u8;
                rgba[idx + 1] = (g_acc / a_acc).round().clamp(0.0, 255.0) as u8;
                rgba[idx + 2] = (b_acc / a_acc).round().clamp(0.0, 255.0) as u8;
                rgba[idx + 3] = ((a_acc / 4.0) * 255.0).round().clamp(0.0, 255.0) as u8;
            }
        }
    }

    tauri::image::Image::new_owned(rgba, SIZE, SIZE)
}

fn server_url() -> String {
    crate::get_server_url()
}

async fn capture_focus(app: &AppHandle) -> Result<(), String> {
    // The main workspace shares a process with the bar and review windows.
    // Only this root window is a valid in-process scroll target.
    #[cfg(windows)]
    if let Some(main) = app.get_webview_window("main") {
        if let Ok(hwnd) = main.hwnd() {
            unsafe {
                windows_sys::Win32::UI::WindowsAndMessaging::SetPropW(
                    hwnd.0 as _,
                    windows_sys::core::w!("VCORE.Pilot.Main"),
                    hwnd.0 as _,
                );
            }
        }
    }
    let url = format!("{}/api/pilot/focus/capture", server_url());
    reqwest::Client::new()
        .post(url)
        .timeout(std::time::Duration::from_secs(2))
        .send()
        .await
        .and_then(|response| response.error_for_status())
        .map(|_| ())
        .map_err(|e| format!("Could not capture the target window: {e}"))
}

fn trigger_stop_async() {
    let url = format!("{}/api/pilot/stop", server_url());
    tauri::async_runtime::spawn(async move {
        let _ = reqwest::Client::new().post(url).send().await;
    });
}

fn pilot_init_script(mode: &str) -> String {
    let base = server_url();
    format!(
        r#"window.__VCORE_PILOT_WINDOW__ = {mode_json};
try {{ localStorage.setItem('vcore.apiBase', {base_json}); }} catch(_) {{}}
(function() {{
  var apply = function() {{
    var de = document.documentElement;
    if (de) {{
      de.setAttribute('data-pilot-window', {mode_json});
      de.style.setProperty('background', 'transparent', 'important');
      de.style.setProperty('background-color', 'transparent', 'important');
    }}
    if (document.body) {{
      document.body.style.setProperty('background', 'transparent', 'important');
      document.body.style.setProperty('background-color', 'transparent', 'important');
    }}
    var root = document.getElementById('root');
    if (root) {{
      root.style.setProperty('background', 'transparent', 'important');
      root.style.setProperty('background-color', 'transparent', 'important');
    }}
  }};
  apply();
  document.addEventListener('DOMContentLoaded', apply);
}})();"#,
        mode_json = json!(mode),
        base_json = json!(base),
    )
}

/// Register Windows Taskbar Jump List tasks for `VCORE.Cowork.Pilot` so right-clicking
/// the minimized VCORE Pilot icon on the Windows taskbar shows:
/// - Open VCORE Pilot
/// - Settings
/// - End Conversation Mode
/// - Quit VCORE Pilot
#[cfg(windows)]
fn register_pilot_jump_list() {
    use core::ffi::c_void;
    use windows_sys::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    };

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    #[repr(C)]
    struct PropertyKey {
        fmtid: Guid,
        pid: u32,
    }

    #[repr(C)]
    struct PropVariantLpwstr {
        vt: u16,
        r1: u16,
        r2: u16,
        r3: u16,
        ptr: *const u16,
        _pad: usize,
    }

    #[repr(C)]
    struct IUnknownVtbl {
        query_interface: unsafe extern "system" fn(*mut c_void, *const Guid, *mut *mut c_void) -> i32,
        _add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
        release: unsafe extern "system" fn(*mut c_void) -> u32,
    }

    #[repr(C)]
    struct ICustomDestinationListVtbl {
        base: IUnknownVtbl,
        set_app_id: unsafe extern "system" fn(*mut c_void, *const u16) -> i32,
        begin_list: unsafe extern "system" fn(*mut c_void, *mut u32, *const Guid, *mut *mut c_void) -> i32,
        _append_category: *const c_void,
        _append_known_category: *const c_void,
        add_user_tasks: unsafe extern "system" fn(*mut c_void, *mut c_void) -> i32,
        commit_list: unsafe extern "system" fn(*mut c_void) -> i32,
    }

    #[repr(C)]
    struct IObjectCollectionVtbl {
        base: IUnknownVtbl,
        _get_count: *const c_void,
        _get_at: *const c_void,
        add_object: unsafe extern "system" fn(*mut c_void, *mut c_void) -> i32,
    }

    #[repr(C)]
    struct IShellLinkWVtbl {
        base: IUnknownVtbl,
        _get_path: *const c_void,
        _get_id_list: *const c_void,
        _set_id_list: *const c_void,
        _get_description: *const c_void,
        set_description: unsafe extern "system" fn(*mut c_void, *const u16) -> i32,
        _get_working_dir: *const c_void,
        _set_working_dir: *const c_void,
        _get_arguments: *const c_void,
        set_arguments: unsafe extern "system" fn(*mut c_void, *const u16) -> i32,
        _get_hotkey: *const c_void,
        _set_hotkey: *const c_void,
        _get_show_cmd: *const c_void,
        _set_show_cmd: *const c_void,
        _get_icon_location: *const c_void,
        set_icon_location: unsafe extern "system" fn(*mut c_void, *const u16, i32) -> i32,
        _set_relative_path: *const c_void,
        _resolve: *const c_void,
        set_path: unsafe extern "system" fn(*mut c_void, *const u16) -> i32,
    }

    #[repr(C)]
    struct IPropertyStoreVtbl {
        base: IUnknownVtbl,
        _get_count: *const c_void,
        _get_at: *const c_void,
        _get_value: *const c_void,
        set_value: unsafe extern "system" fn(*mut c_void, *const PropertyKey, *const PropVariantLpwstr) -> i32,
        commit: unsafe extern "system" fn(*mut c_void) -> i32,
    }

    const CLSID_DESTINATION_LIST: Guid = Guid {
        data1: 0x77f10cf0,
        data2: 0x3db5,
        data3: 0x4966,
        data4: [0xb5, 0x20, 0xb7, 0xc5, 0x4f, 0xd3, 0x5e, 0xd6],
    };
    const IID_ICUSTOM_DESTINATION_LIST: Guid = Guid {
        data1: 0x6332debf,
        data2: 0x87b5,
        data3: 0x4670,
        data4: [0x90, 0xc0, 0x5e, 0x57, 0xb4, 0x08, 0xa4, 0x9e],
    };
    const CLSID_ENUMERABLE_OBJECT_COLLECTION: Guid = Guid {
        data1: 0x2d3468c1,
        data2: 0x36a7,
        data3: 0x43b6,
        data4: [0xac, 0x24, 0xd3, 0xf0, 0x2f, 0xd9, 0x60, 0x7a],
    };
    const IID_IOBJECT_COLLECTION: Guid = Guid {
        data1: 0x5632b1a4,
        data2: 0xe38a,
        data3: 0x400a,
        data4: [0x92, 0x8a, 0xd4, 0xcd, 0x63, 0x23, 0x02, 0x95],
    };
    const IID_IOBJECT_ARRAY: Guid = Guid {
        data1: 0x92ca9dcd,
        data2: 0x5622,
        data3: 0x4bba,
        data4: [0xa8, 0x05, 0x5e, 0x9f, 0x54, 0x1b, 0xd8, 0xc9],
    };
    const CLSID_SHELL_LINK: Guid = Guid {
        data1: 0x00021401,
        data2: 0x0000,
        data3: 0x0000,
        data4: [0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
    };
    const IID_ISHELL_LINK_W: Guid = Guid {
        data1: 0x000214f9,
        data2: 0x0000,
        data3: 0x0000,
        data4: [0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
    };
    const IID_IPROPERTY_STORE: Guid = Guid {
        data1: 0x886d8eeb,
        data2: 0x8cf2,
        data3: 0x4446,
        data4: [0x8d, 0x02, 0xcd, 0xba, 0x1d, 0xbd, 0xcf, 0x99],
    };
    const PKEY_TITLE: PropertyKey = PropertyKey {
        fmtid: Guid {
            data1: 0xf29f85e0,
            data2: 0x4ff9,
            data3: 0x1068,
            data4: [0xab, 0x91, 0x08, 0x00, 0x2b, 0x27, 0xb3, 0xd9],
        },
        pid: 2,
    };
    const VT_LPWSTR: u16 = 31;

    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let exe_w: Vec<u16> = exe.to_string_lossy().encode_utf16().chain(std::iter::once(0)).collect();
    let aumid_w: Vec<u16> = "VCORE.Cowork.Pilot\0".encode_utf16().collect();

    unsafe {
        let com_hr = CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32);
        let need_uninit = com_hr == 0 || com_hr == 1;

        let mut raw_cdl: *mut c_void = std::ptr::null_mut();
        if CoCreateInstance(
            &CLSID_DESTINATION_LIST as *const Guid as *const _,
            std::ptr::null_mut(),
            CLSCTX_INPROC_SERVER,
            &IID_ICUSTOM_DESTINATION_LIST as *const Guid as *const _,
            &mut raw_cdl,
        ) != 0
            || raw_cdl.is_null()
        {
            if need_uninit {
                CoUninitialize();
            }
            return;
        }
        let cdl_vtbl = &*(*(raw_cdl as *const *const ICustomDestinationListVtbl));

        let mut min_slots: u32 = 0;
        let mut raw_removed: *mut c_void = std::ptr::null_mut();
        let ok = (cdl_vtbl.set_app_id)(raw_cdl, aumid_w.as_ptr()) == 0
            && (cdl_vtbl.begin_list)(raw_cdl, &mut min_slots, &IID_IOBJECT_ARRAY, &mut raw_removed) == 0;
        if !raw_removed.is_null() {
            let unk = &*(*(raw_removed as *const *const IUnknownVtbl));
            let _ = (unk.release)(raw_removed);
        }

        if ok {
            let mut raw_coll: *mut c_void = std::ptr::null_mut();
            if CoCreateInstance(
                &CLSID_ENUMERABLE_OBJECT_COLLECTION as *const Guid as *const _,
                std::ptr::null_mut(),
                CLSCTX_INPROC_SERVER,
                &IID_IOBJECT_COLLECTION as *const Guid as *const _,
                &mut raw_coll,
            ) == 0
                && !raw_coll.is_null()
            {
                let coll_vtbl = &*(*(raw_coll as *const *const IObjectCollectionVtbl));
                let tasks = [
                    ("Open VCORE Pilot", "--pilot-action=open", "Restore the VCORE Pilot floating bar"),
                    ("Settings", "--pilot-action=settings", "Open VCORE Pilot settings"),
                    ("End Conversation Mode", "--pilot-action=end-conversation", "Stop active VCORE Pilot conversation"),
                    ("Quit VCORE Pilot", "--pilot-action=quit", "Close VCORE Pilot"),
                ];
                for (title, arg, desc) in tasks {
                    let mut raw_link: *mut c_void = std::ptr::null_mut();
                    if CoCreateInstance(
                        &CLSID_SHELL_LINK as *const Guid as *const _,
                        std::ptr::null_mut(),
                        CLSCTX_INPROC_SERVER,
                        &IID_ISHELL_LINK_W as *const Guid as *const _,
                        &mut raw_link,
                    ) != 0
                        || raw_link.is_null()
                    {
                        continue;
                    }
                    let link_vtbl = &*(*(raw_link as *const *const IShellLinkWVtbl));
                    let arg_w: Vec<u16> = arg.encode_utf16().chain(std::iter::once(0)).collect();
                    let desc_w: Vec<u16> = desc.encode_utf16().chain(std::iter::once(0)).collect();
                    let title_w: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
                    let _ = (link_vtbl.set_path)(raw_link, exe_w.as_ptr());
                    let _ = (link_vtbl.set_arguments)(raw_link, arg_w.as_ptr());
                    let _ = (link_vtbl.set_description)(raw_link, desc_w.as_ptr());
                    let _ = (link_vtbl.set_icon_location)(raw_link, exe_w.as_ptr(), 0);

                    let mut raw_ps: *mut c_void = std::ptr::null_mut();
                    if (link_vtbl.base.query_interface)(raw_link, &IID_IPROPERTY_STORE, &mut raw_ps) == 0
                        && !raw_ps.is_null()
                    {
                        let ps_vtbl = &*(*(raw_ps as *const *const IPropertyStoreVtbl));
                        let pv = PropVariantLpwstr {
                            vt: VT_LPWSTR,
                            r1: 0,
                            r2: 0,
                            r3: 0,
                            ptr: title_w.as_ptr(),
                            _pad: 0,
                        };
                        let _ = (ps_vtbl.set_value)(raw_ps, &PKEY_TITLE, &pv);
                        let _ = (ps_vtbl.commit)(raw_ps);
                        let _ = (ps_vtbl.base.release)(raw_ps);
                    }
                    let _ = (coll_vtbl.add_object)(raw_coll, raw_link);
                    let _ = (link_vtbl.base.release)(raw_link);
                }

                let mut raw_arr: *mut c_void = std::ptr::null_mut();
                if (coll_vtbl.base.query_interface)(raw_coll, &IID_IOBJECT_ARRAY, &mut raw_arr) == 0
                    && !raw_arr.is_null()
                {
                    if (cdl_vtbl.add_user_tasks)(raw_cdl, raw_arr) == 0 {
                        let _ = (cdl_vtbl.commit_list)(raw_cdl);
                    }
                    let arr_unk = &*(*(raw_arr as *const *const IUnknownVtbl));
                    let _ = (arr_unk.release)(raw_arr);
                }
                let _ = (coll_vtbl.base.release)(raw_coll);
            }
        }
        let _ = (cdl_vtbl.base.release)(raw_cdl);
        if need_uninit {
            CoUninitialize();
        }
    }
}

#[cfg(not(windows))]
fn register_pilot_jump_list() {}

#[tauri::command]
pub async fn pilot_bar_open(app: AppHandle) -> Result<(), String> {
    capture_focus(&app).await?;
    if let Some(win) = app.get_webview_window(BAR_LABEL) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = win.eval("window.dispatchEvent(new CustomEvent('vcore:pilot-bar-shown'));");
        return Ok(());
    }

    let (x, y) = primary_bar_top_center(&app, 420.0);
    let mut bar_builder = WebviewWindowBuilder::new(&app, BAR_LABEL, WebviewUrl::App("index.html".into()));
    if let Some(dir) = crate::webview_data_dir() {
        bar_builder = bar_builder.data_directory(dir);
    }
    let win = bar_builder
        .title("VCORE Pilot")
        .inner_size(420.0, 56.0)
        .position(x, y)
        .decorations(false)
        .transparent(true)
        .background_color(Color(0, 0, 0, 0))
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .initialization_script(pilot_init_script("bar"))
        .build()
        .map_err(|e| format!("Failed to open VCORE Pilot bar: {e}"))?;

    apply_exclude_from_capture(&win);
    apply_pilot_taskbar_identity(&win);
    let _ = win.set_icon(build_pilot_orb_icon());
    let _ = win.set_focus();
    Ok(())
}

#[tauri::command]
pub async fn pilot_bar_toggle(app: AppHandle) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window(BAR_LABEL) {
        if win.is_visible().unwrap_or(false) {
            trigger_stop_async();
            let _ = win.hide();
            return Ok(false);
        }
        capture_focus(&app).await?;
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = win.eval("window.dispatchEvent(new CustomEvent('vcore:pilot-bar-shown'));");
        return Ok(true);
    }
    pilot_bar_open(app).await?;
    Ok(true)
}

#[tauri::command]
pub async fn pilot_bar_hide(app: AppHandle) -> Result<(), String> {
    trigger_stop_async();
    if let Some(win) = app.get_webview_window(BAR_LABEL) {
        let _ = win.set_skip_taskbar(true);
        let _ = win.hide();
    }
    if let Some(win) = app.get_webview_window(OVERLAY_LABEL) {
        let _ = win.hide();
        crate::performance::overlay(&win,true);
    }
    Ok(())
}

/// Minimize `pilot-bar` to the Windows taskbar WITHOUT stopping Conversation Mode.
/// Clicking the taskbar icon restores the floating bar right back to its previous position;
/// right-clicking shows the registered Windows Jump List tasks.
#[tauri::command]
pub async fn pilot_bar_minimize(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(BAR_LABEL) {
        apply_pilot_taskbar_identity(&win);
        register_pilot_jump_list();
        let _ = win.set_icon(build_pilot_orb_icon());
        let _ = win.set_skip_taskbar(false);
        let _ = win.minimize();
    }
    Ok(())
}

#[tauri::command]
pub async fn pilot_bar_resize(app: AppHandle, width: f64, height: f64) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(BAR_LABEL) {
        let w = width.clamp(110.0, 560.0);
        let h = height.clamp(46.0, 560.0);
        let _ = win.set_size(LogicalSize::new(w, h));
    }
    Ok(())
}

/// Bring keyboard focus to `pilot-bar` when Pilot pauses (so Enter = Carry on / Esc = Stop
/// work immediately without moving the mouse). Does NOT overwrite the saved target window.
#[tauri::command]
pub async fn pilot_bar_focus(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(BAR_LABEL) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
    Ok(())
}

#[tauri::command]
pub async fn pilot_overlay_ensure(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(OVERLAY_LABEL) {
        let _ = win.set_position(LogicalPosition::new(x, y));
        let _ = win.set_size(LogicalSize::new(width.max(100.0), height.max(100.0)));
        let _ = win.set_ignore_cursor_events(true);
        crate::performance::overlay(&win,false);
        let _ = win.show();
        return Ok(());
    }

    let mut overlay_builder = WebviewWindowBuilder::new(&app, OVERLAY_LABEL, WebviewUrl::App("index.html".into()));
    if let Some(dir) = crate::webview_data_dir() {
        overlay_builder = overlay_builder.data_directory(dir);
    }
    let win = overlay_builder
        .title("VCORE Pilot Overlay")
        .inner_size(width.max(100.0), height.max(100.0))
        .position(x, y)
        .decorations(false)
        .transparent(true)
        .background_color(Color(0, 0, 0, 0))
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .focused(false)
        .initialization_script(pilot_init_script("overlay"))
        .build()
        .map_err(|e| format!("Failed to create Pilot overlay: {e}"))?;

    let _ = win.set_ignore_cursor_events(true);
    apply_no_activate(&win);
    apply_exclude_from_capture(&win);
    Ok(())
}

#[tauri::command]
pub async fn pilot_overlay_hide(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(OVERLAY_LABEL) {
        let _ = win.hide();
        crate::performance::overlay(&win,true);
    }
    Ok(())
}

#[tauri::command]
pub async fn pilot_review_open(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(REVIEW_LABEL) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }

    let mut review_builder = WebviewWindowBuilder::new(&app, REVIEW_LABEL, WebviewUrl::App("index.html".into()));
    if let Some(dir) = crate::webview_data_dir() {
        review_builder = review_builder.data_directory(dir);
    }
    let win = review_builder
        .title("VCORE Pilot Approval")
        .inner_size(400.0, 420.0)
        .center()
        .decorations(false)
        .transparent(true)
        .background_color(Color(0, 0, 0, 0))
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .initialization_script(pilot_init_script("review"))
        .build()
        .map_err(|e| format!("Failed to open Pilot review dialog: {e}"))?;

    apply_exclude_from_capture(&win);
    apply_pilot_taskbar_identity(&win);
    let _ = win.set_icon(build_pilot_orb_icon());
    let _ = win.set_focus();
    Ok(())
}

#[tauri::command]
pub async fn pilot_review_close(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(REVIEW_LABEL) {
        let _ = win.hide();
    }
    Ok(())
}

#[tauri::command]
pub async fn pilot_stop_all(app: AppHandle) -> Result<(), String> {
    trigger_stop_async();
    if let Some(win) = app.get_webview_window(REVIEW_LABEL) {
        let _ = win.hide();
    }
    if let Some(win) = app.get_webview_window(OVERLAY_LABEL) {
        let _ = win.hide();
        crate::performance::overlay(&win,true);
    }
    Ok(())
}

fn primary_bar_top_center(app: &AppHandle, width: f64) -> (f64, f64) {
    if let Ok(Some(mon)) = app.primary_monitor() {
        let scale = mon.scale_factor();
        let size = mon.size();
        let pos = mon.position();
        let lw = size.width as f64 / scale;
        let lx = pos.x as f64 / scale;
        let ly = pos.y as f64 / scale;
        return (lx + ((lw - width) / 2.0).max(16.0), ly + 22.0);
    }
    (460.0, 22.0)
}

async fn dispatch_pilot_hotkey(app: AppHandle, action: &'static str) {
    if app.get_webview_window(BAR_LABEL).is_none() {
        // Ensure pilot-bar exists before dispatching Conversation/Voice/Settings hotkeys
        if matches!(action, "toggle-conversation" | "toggle-mic" | "open-settings") {
            let _ = pilot_bar_open(app.clone()).await;
            tokio::time::sleep(std::time::Duration::from_millis(260)).await;
        } else {
            return;
        }
    }
    if let Some(win) = app.get_webview_window(BAR_LABEL) {
        if matches!(action, "toggle-conversation" | "toggle-mic" | "open-settings") {
            if !win.is_visible().unwrap_or(false) || win.is_minimized().unwrap_or(false) {
                let _ = win.unminimize();
                let _ = win.show();
            }
            if action == "open-settings" {
                let _ = win.set_focus();
            }
        }
        let js = format!(
            "window.dispatchEvent(new CustomEvent('vcore:pilot-hotkey', {{ detail: {} }}));",
            json!(action)
        );
        let _ = win.eval(&js);
    }
}

/// Start a lightweight native Win32 global hotkey listener:
/// - `Ctrl+Shift+Space` (fallback `Alt+Space` / `Ctrl+Alt+Space`): toggle Pilot bar
/// - `Alt+Shift+V`: toggle Conversation Mode (works without focusing Pilot bar)
/// - `Alt+Shift+M`: mute/unmute mic (or speak command when idle)
/// - `Alt+Shift+S`: mute/unmute speaker
/// - `Alt+Shift+X`: interrupt / stop
/// - `Alt+Shift+C`: carry on when paused
pub fn start_global_hotkey_listener(app: AppHandle) {
    #[cfg(windows)]
    std::thread::spawn(move || {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
            RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT,
            VK_SPACE,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, GetMessageW, HWND_MESSAGE, MSG, WM_HOTKEY,
        };

        register_pilot_jump_list();

        let cls: Vec<u16> = "STATIC\0".encode_utf16().collect();
        let title: Vec<u16> = PILOT_IPC_TITLE.encode_utf16().chain(std::iter::once(0)).collect();
        let ipc_hwnd = unsafe {
            CreateWindowExW(
                0,
                cls.as_ptr(),
                title.as_ptr(),
                0,
                0,
                0,
                0,
                0,
                HWND_MESSAGE,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            )
        };

        const HOTKEY_TOGGLE_ID: i32 = 0x5643; // "VC"
        const HOTKEY_CONV_ID: i32 = 0x5644;   // Alt+Shift+V
        const HOTKEY_MIC_ID: i32 = 0x5645;    // Alt+Shift+M
        const HOTKEY_SPK_ID: i32 = 0x5646;    // Alt+Shift+S
        const HOTKEY_STOP_ID: i32 = 0x5647;   // Alt+Shift+X
        const HOTKEY_CARRY_ID: i32 = 0x5648;  // Alt+Shift+C

        let candidates = [
            (MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT, VK_SPACE as u32),
            (MOD_ALT | MOD_NOREPEAT, VK_SPACE as u32),
            (MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, VK_SPACE as u32),
        ];

        let mut registered_toggle = false;
        let alt_shift = MOD_ALT | MOD_SHIFT | MOD_NOREPEAT;
        unsafe {
            for (mods, vk) in candidates {
                if RegisterHotKey(std::ptr::null_mut(), HOTKEY_TOGGLE_ID, mods, vk) != 0 {
                    registered_toggle = true;
                    break;
                }
            }
            let _ = RegisterHotKey(std::ptr::null_mut(), HOTKEY_CONV_ID, alt_shift, b'V' as u32);
            let _ = RegisterHotKey(std::ptr::null_mut(), HOTKEY_MIC_ID, alt_shift, b'M' as u32);
            let _ = RegisterHotKey(std::ptr::null_mut(), HOTKEY_SPK_ID, alt_shift, b'S' as u32);
            let _ = RegisterHotKey(std::ptr::null_mut(), HOTKEY_STOP_ID, alt_shift, b'X' as u32);
            let _ = RegisterHotKey(std::ptr::null_mut(), HOTKEY_CARRY_ID, alt_shift, b'C' as u32);
        }
        let _ = registered_toggle;

        let mut msg: MSG = unsafe { std::mem::zeroed() };
        while unsafe { GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) } > 0 {
            if msg.message == WM_HOTKEY {
                let handle = app.clone();
                match msg.wParam as i32 {
                    HOTKEY_TOGGLE_ID => {
                        tauri::async_runtime::spawn(async move {
                            let _ = pilot_bar_toggle(handle).await;
                        });
                    }
                    HOTKEY_CONV_ID => {
                        tauri::async_runtime::spawn(dispatch_pilot_hotkey(handle, "toggle-conversation"));
                    }
                    HOTKEY_MIC_ID => {
                        tauri::async_runtime::spawn(dispatch_pilot_hotkey(handle, "toggle-mic"));
                    }
                    HOTKEY_SPK_ID => {
                        tauri::async_runtime::spawn(dispatch_pilot_hotkey(handle, "toggle-speaker"));
                    }
                    HOTKEY_STOP_ID => {
                        tauri::async_runtime::spawn(dispatch_pilot_hotkey(handle, "stop"));
                    }
                    HOTKEY_CARRY_ID => {
                        tauri::async_runtime::spawn(dispatch_pilot_hotkey(handle, "carry-on"));
                    }
                    _ => {}
                }
            } else if msg.message == WM_PILOT_OPEN {
                let handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = pilot_bar_focus(handle).await;
                });
            } else if msg.message == WM_PILOT_SETTINGS {
                let handle = app.clone();
                tauri::async_runtime::spawn(dispatch_pilot_hotkey(handle, "open-settings"));
            } else if msg.message == WM_PILOT_END_CONV {
                let handle = app.clone();
                tauri::async_runtime::spawn(dispatch_pilot_hotkey(handle, "stop"));
            } else if msg.message == WM_PILOT_QUIT {
                let handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = pilot_bar_hide(handle).await;
                });
            }
        }
        unsafe {
            if !ipc_hwnd.is_null() {
                let _ = DestroyWindow(ipc_hwnd);
            }
            for id in [
                HOTKEY_TOGGLE_ID,
                HOTKEY_CONV_ID,
                HOTKEY_MIC_ID,
                HOTKEY_SPK_ID,
                HOTKEY_STOP_ID,
                HOTKEY_CARRY_ID,
            ] {
                let _ = UnregisterHotKey(std::ptr::null_mut(), id);
            }
        }
    });
}
