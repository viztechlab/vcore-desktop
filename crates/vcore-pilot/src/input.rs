//! Native Windows mouse, keyboard, clipboard, focus handoff, elevation check,
//! and strict allowlisted app/folder launcher (ACT-1..10, CMD-6, BAR-3).

use crate::display::{cursor_position, virtual_desktop_bounds};
use crate::input_guard::is_mouse_button_held;
use crate::types::ActiveAppInfo;
use anyhow::{anyhow, Result};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

#[cfg(windows)]
pub fn window_at((x, y): (i32, i32)) -> Option<(isize, u32)> {
    use windows::Win32::{Foundation::POINT, UI::WindowsAndMessaging::*};
    unsafe {
        let root = GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT);
        let mut pid = 0;
        GetWindowThreadProcessId(root, Some(&mut pid));
        (pid != 0).then_some((root.0 as isize, pid))
    }
}
#[cfg(not(windows))]
pub fn window_at(_: (i32, i32)) -> Option<(isize, u32)> {
    None
}

pub fn is_pilot_surface((hwnd, pid): (isize, u32)) -> bool {
    if pid != std::process::id() {
        return false;
    }
    #[cfg(windows)]
    unsafe {
        use windows::Win32::{Foundation::HWND, UI::WindowsAndMessaging::GetPropW};
        return GetPropW(HWND(hwnd as *mut _), windows::core::w!("VCORE.Pilot.Main")).0 as isize
            != hwnd;
    }
    #[cfg(not(windows))]
    true
}

pub fn check_input(cancel: &CancellationToken) -> Result<()> {
    if cancel.is_cancelled() {
        return Err(anyhow!("Stopped"));
    }
    if is_mouse_button_held() || crate::input_guard::is_disruptive_modifier_held() {
        return Err(anyhow!(
            "Paused · Release the mouse buttons and modifier keys."
        ));
    }
    Ok(())
}

/// Check whether the foreground window is an elevated (Administrator) process (ACT-8).
#[cfg(windows)]
pub fn get_active_app() -> Option<ActiveAppInfo> {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, OpenProcessToken, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId,
    };

    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            return None;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 {
            return None;
        }

        let mut title_buf = [0u16; 256];
        let tlen = GetWindowTextW(hwnd, &mut title_buf) as usize;
        let title = String::from_utf16_lossy(&title_buf[..tlen.min(title_buf.len())]);

        let mut process_name = String::new();
        let mut elevated = false;
        if let Ok(proc_h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
            let mut path_buf = [0u16; 512];
            let mut plen = path_buf.len() as u32;
            if QueryFullProcessImageNameW(
                proc_h,
                PROCESS_NAME_WIN32,
                windows::core::PWSTR(path_buf.as_mut_ptr()),
                &mut plen,
            )
            .is_ok()
            {
                let full = String::from_utf16_lossy(&path_buf[..plen as usize]);
                process_name = full.rsplit(['\\', '/']).next().unwrap_or("").to_string();
            }
            let mut tok = HANDLE::default();
            if OpenProcessToken(proc_h, TOKEN_QUERY, &mut tok).is_ok() {
                let mut elev = TOKEN_ELEVATION::default();
                let mut ret_len = 0u32;
                if GetTokenInformation(
                    tok,
                    TokenElevation,
                    Some(&mut elev as *mut _ as *mut _),
                    std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                    &mut ret_len,
                )
                .is_ok()
                {
                    elevated = elev.TokenIsElevated != 0;
                }
                let _ = CloseHandle(tok);
            }
            let _ = CloseHandle(proc_h);
        }

        Some(ActiveAppInfo {
            hwnd: hwnd.0 as isize,
            pid,
            process_name,
            title,
            elevated,
        })
    }
}

#[cfg(not(windows))]
pub fn get_active_app() -> Option<ActiveAppInfo> {
    None
}

/// Returns true if the current VCORE process itself is running elevated (Administrator).
#[cfg(windows)]
pub fn is_self_elevated() -> bool {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    unsafe {
        let mut tok = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut tok).is_ok() {
            let mut elev = TOKEN_ELEVATION::default();
            let mut ret = 0u32;
            let ok = GetTokenInformation(
                tok,
                TokenElevation,
                Some(&mut elev as *mut _ as *mut _),
                std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                &mut ret,
            )
            .is_ok();
            let _ = CloseHandle(tok);
            return ok && elev.TokenIsElevated != 0;
        }
    }
    false
}

#[cfg(not(windows))]
pub fn is_self_elevated() -> bool {
    false
}

#[cfg(windows)]
pub fn owns_window(hwnd: isize, pid: u32) -> bool {
    use windows::Win32::{Foundation::HWND, UI::WindowsAndMessaging::GetWindowThreadProcessId};
    let mut owner = 0;
    unsafe {
        GetWindowThreadProcessId(HWND(hwnd as *mut _), Some(&mut owner));
    }
    owner != 0 && owner == pid && !is_pilot_surface((hwnd, pid))
}

#[cfg(not(windows))]
pub fn owns_window(_: isize, _: u32) -> bool {
    false
}

/// Restore keyboard focus to a previous target HWND (BAR-3: never send input to taskbar/Start).
#[cfg(windows)]
pub fn restore_foreground_window(hwnd_val: isize) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, IsIconic, IsWindow, IsWindowVisible, SetForegroundWindow, ShowWindow,
        SW_RESTORE,
    };
    if hwnd_val == 0 {
        return false;
    }
    let hwnd = HWND(hwnd_val as *mut _);
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() || !IsWindowVisible(hwnd).as_bool() {
            return false;
        }
        // Never restore focus to Windows taskbar or Start menu (BAR-3).
        let mut cls = [0u16; 128];
        let clen = GetClassNameW(hwnd, &mut cls) as usize;
        let class_name = String::from_utf16_lossy(&cls[..clen.min(cls.len())]);
        if matches!(
            class_name.as_str(),
            "Shell_TrayWnd" | "Shell_SecondaryTrayWnd" | "Windows.UI.Core.CoreWindow"
        ) {
            return false;
        }
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        SetForegroundWindow(hwnd).as_bool()
    }
}

#[cfg(not(windows))]
pub fn restore_foreground_window(_hwnd_val: isize) -> bool {
    false
}

/// Ensure the user isn't mid-drag before borrowing the mouse (ACT-5, wait up to 5s).
pub async fn wait_for_mouse_release(cancel: &tokio_util::sync::CancellationToken) -> Result<()> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while is_mouse_button_held() {
        if cancel.is_cancelled() {
            return Err(anyhow!("Stopped"));
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(anyhow!("Paused · Mouse button is held down."));
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
    check_input(cancel)
}

/// Refuse sending input to an elevated app when VCORE is not elevated (ACT-8).
pub fn ensure_can_input_active_app() -> Result<()> {
    if let Some(app) = get_active_app() {
        if is_pilot_surface((app.hwnd, app.pid)) {
            return Err(anyhow!("Paused · Return to the target app."));
        }
        if app.elevated && !is_self_elevated() {
            return Err(anyhow!(
                "Paused · {} is running as Administrator, so Windows blocks automated clicks and typing there. Complete that step yourself, then carry on.",
                if app.title.is_empty() { &app.process_name } else { &app.title }
            ));
        }
    }
    Ok(())
}

/// Convert physical screen coordinates `(px, py)` to Win32 `MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK` (0..65535).
#[cfg(windows)]
fn to_abs_virtual(px: i32, py: i32) -> (i32, i32) {
    let v = virtual_desktop_bounds();
    // Windows floors absolute * size / 65536. Aim at pixel centers, including
    // negative virtual origins and the final pixel of each monitor.
    let axis = |offset: i32, size: i32| {
        (((offset as f64 + 0.5) * 65536.) / f64::from(size.max(1)))
            .floor()
            .clamp(0., 65535.) as i32
    };
    (axis(px - v.x, v.width), axis(py - v.y, v.height))
}

#[cfg(windows)]
pub fn move_mouse_phys(px: i32, py: i32) -> Result<()> {
    use std::mem::size_of;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_MOVE,
        MOUSEEVENTF_VIRTUALDESK, MOUSEINPUT,
    };
    let (ax, ay) = to_abs_virtual(px, py);
    let inp = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: ax,
                dy: ay,
                mouseData: 0,
                dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    let sent = unsafe { SendInput(&[inp], size_of::<INPUT>() as i32) };
    if sent != 1 {
        return Err(anyhow!("Windows rejected mouse move input"));
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn move_mouse_phys(_px: i32, _py: i32) -> Result<()> {
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MouseClickKind {
    Left,
    DoubleLeft,
    Right,
}

/// Borrow the user's mouse briefly to click at physical `(px, py)` then restore it (OpenSky `pointer.js`).
#[cfg(windows)]
pub fn borrow_mouse_click(
    px: i32,
    py: i32,
    kind: MouseClickKind,
    restore_cursor: bool,
    cancel: &CancellationToken,
) -> Result<()> {
    use std::mem::size_of;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_LEFTDOWN,
        MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
        MOUSEEVENTF_VIRTUALDESK, MOUSEINPUT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_SWAPBUTTON};

    ensure_can_input_active_app()?;
    let prev = cursor_position();
    let (ax, ay) = to_abs_virtual(px, py);
    let swapped = unsafe { GetSystemMetrics(SM_SWAPBUTTON) != 0 };
    let (down_flag, up_flag) = match (kind, swapped) {
        (MouseClickKind::Right, false)
        | (MouseClickKind::Left | MouseClickKind::DoubleLeft, true) => {
            (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)
        }
        _ => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
    };

    let make = |flags| INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: ax,
                dy: ay,
                mouseData: 0,
                dwFlags: flags | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };

    let mut seq = vec![make(MOUSEEVENTF_MOVE), make(down_flag), make(up_flag)];
    if kind == MouseClickKind::DoubleLeft {
        seq.push(make(down_flag));
        seq.push(make(up_flag));
    }
    let expected = seq.len() as u32;
    check_input(cancel)?;
    let sent = unsafe { SendInput(&seq, size_of::<INPUT>() as i32) };
    if restore_cursor {
        if let Some((ox, oy)) = prev {
            std::thread::sleep(Duration::from_millis(18));
            if cursor_position() == Some((px, py)) {
                let _ = move_mouse_phys(ox, oy);
            }
        }
    }
    if sent != expected {
        return Err(anyhow!(
            "Windows accepted only {sent} of {expected} mouse events. Check the screen before continuing."
        ));
    }
    Ok(())
}

/// Smoothly drag the mouse from `(x1, y1)` to `(x2, y2)` in physical pixels with
/// grab hold + eased intermediate moves so browser tabs, sliders, and windows drag reliably.
#[cfg(windows)]
pub fn borrow_mouse_drag(
    x1: i32,
    y1: i32,
    x2: i32,
    y2: i32,
    slow: bool,
    cancel: &CancellationToken,
) -> Result<()> {
    use std::mem::size_of;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_LEFTDOWN,
        MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
        MOUSEEVENTF_VIRTUALDESK, MOUSEINPUT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_SWAPBUTTON};

    ensure_can_input_active_app()?;
    let swapped = unsafe { GetSystemMetrics(SM_SWAPBUTTON) != 0 };
    let (down_flag, up_flag) = if swapped {
        (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)
    } else {
        (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP)
    };

    let send_at = |px: i32, py: i32, flags| {
        let (ax, ay) = to_abs_virtual(px, py);
        let inp = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: ax,
                    dy: ay,
                    mouseData: 0,
                    dwFlags: flags | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        unsafe { SendInput(&[inp], size_of::<INPUT>() as i32) }
    };

    check_input(cancel)?;
    send_at(x1, y1, MOUSEEVENTF_MOVE);
    std::thread::sleep(Duration::from_millis(40));
    send_at(x1, y1, down_flag);
    // Hold briefly so Chromium/Windows registers a tab/window grab before moving.
    std::thread::sleep(Duration::from_millis(90));

    let steps: u32 = if slow { 32 } else { 20 };
    let step_ms: u64 = if slow { 16 } else { 11 };
    let mut last_x = x1;
    let mut last_y = y1;
    for i in 1..=steps {
        if cancel.is_cancelled() {
            send_at(last_x, last_y, up_flag);
            return Err(anyhow!("Stopped"));
        }
        let t = i as f64 / steps as f64;
        // Smoothstep ease-in-out curve for natural pointer motion
        let ease = t * t * (3.0 - 2.0 * t);
        let cx = (x1 as f64 + (x2 - x1) as f64 * ease).round() as i32;
        let cy = (y1 as f64 + (y2 - y1) as f64 * ease).round() as i32;
        last_x = cx;
        last_y = cy;
        send_at(cx, cy, MOUSEEVENTF_MOVE);
        std::thread::sleep(Duration::from_millis(step_ms));
    }

    std::thread::sleep(Duration::from_millis(60));
    send_at(x2, y2, up_flag);
    Ok(())
}

#[cfg(not(windows))]
pub fn borrow_mouse_drag(
    _x1: i32,
    _y1: i32,
    _x2: i32,
    _y2: i32,
    _slow: bool,
    _cancel: &CancellationToken,
) -> Result<()> {
    Ok(())
}

#[cfg(not(windows))]
pub fn borrow_mouse_click(
    _px: i32,
    _py: i32,
    _kind: MouseClickKind,
    _restore_cursor: bool,
    cancel: &CancellationToken,
) -> Result<()> {
    Ok(())
}

/// Scroll vertically at `(px, py)` (positive `dy` scrolls DOWN, matching OpenSky convention).
#[cfg(windows)]
pub fn scroll_at_phys(px: i32, py: i32, dy: i32, cancel: &CancellationToken) -> Result<()> {
    use std::mem::size_of;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_WHEEL, MOUSEINPUT,
    };

    ensure_can_input_active_app()?;
    let prev = cursor_position();
    check_input(cancel)?;
    let target = window_at((px, py)).ok_or_else(|| anyhow!("No window under the pointer."))?;
    if is_pilot_surface(target) {
        return Err(anyhow!("Move the pointer over the pane to scroll."));
    }
    let moved = if prev != Some((px, py)) {
        move_mouse_phys(px, py)?;
        // OpenSky Windows scroll settle: let pointer rest ~90ms so apps don't double-scroll.
        std::thread::sleep(Duration::from_millis(90));
        true
    } else {
        false
    };

    // Windows WHEEL_DELTA is 120 per notch; positive delta scrolls UP in Win32,
    // while positive `dy` in OpenSky scrolls DOWN.
    let wheel_delta = -(dy.clamp(-3000, 3000));
    let inp = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouseData: wheel_delta as u32,
                dwFlags: MOUSEEVENTF_WHEEL,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    let sent = (|| -> Result<u32> {
        check_input(cancel)?;
        if cursor_position() != Some((px, py)) || window_at((px, py)) != Some(target) {
            return Err(anyhow!("Paused · The pointer or scroll target moved."));
        }
        Ok(unsafe { SendInput(&[inp], size_of::<INPUT>() as i32) })
    })();
    if moved {
        if let Some((ox, oy)) = prev {
            std::thread::sleep(Duration::from_millis(20));
            if cursor_position() == Some((px, py)) {
                let _ = move_mouse_phys(ox, oy);
            }
        }
    }
    if sent? != 1 {
        return Err(anyhow!("Windows rejected scroll input"));
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn scroll_at_phys(_px: i32, _py: i32, _dy: i32, _cancel: &CancellationToken) -> Result<()> {
    Ok(())
}

/// Map a canonical key name (from `local_commands::normalize_shortcut`) to a Win32 Virtual-Key code.
#[cfg(windows)]
fn key_to_vk(part: &str) -> Option<u16> {
    use windows::Win32::UI::Input::KeyboardAndMouse::*;
    let vk: u16 = match part {
        "primary" | "ctrl" => VK_CONTROL.0,
        "alt" => VK_MENU.0,
        "shift" => VK_SHIFT.0,
        "meta" => VK_LWIN.0,
        "enter" => VK_RETURN.0,
        "tab" => VK_TAB.0,
        "space" => VK_SPACE.0,
        "escape" => VK_ESCAPE.0,
        "backspace" => VK_BACK.0,
        "delete" => VK_DELETE.0,
        "home" => VK_HOME.0,
        "end" => VK_END.0,
        "left" => VK_LEFT.0,
        "right" => VK_RIGHT.0,
        "up" => VK_UP.0,
        "down" => VK_DOWN.0,
        "pageup" => VK_PRIOR.0,
        "pagedown" => VK_NEXT.0,
        "," => VK_OEM_COMMA.0,
        "." => VK_OEM_PERIOD.0,
        "/" => VK_OEM_2.0,
        "=" => VK_OEM_PLUS.0,
        "-" => VK_OEM_MINUS.0,
        "[" => VK_OEM_4.0,
        "]" => VK_OEM_6.0,
        s if s.len() == 1 => {
            let b = s.as_bytes()[0];
            if b.is_ascii_lowercase() {
                (b.to_ascii_uppercase()) as u16
            } else if b.is_ascii_digit() {
                b as u16
            } else {
                return None;
            }
        }
        _ => return None,
    };
    Some(vk)
}

#[cfg(windows)]
fn is_extended_vk(vk: u16) -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::*;
    matches!(
        VIRTUAL_KEY(vk),
        VK_LEFT
            | VK_RIGHT
            | VK_UP
            | VK_DOWN
            | VK_HOME
            | VK_END
            | VK_PRIOR
            | VK_NEXT
            | VK_INSERT
            | VK_DELETE
            | VK_LWIN
            | VK_RWIN
    )
}

/// Press a canonical shortcut chord (e.g. `primary+c`, `ctrl+shift+t`, `enter`) with hardware scan codes
/// and reverse-order release on failure (ACT-10).
#[cfg(windows)]
pub fn press_chord(chord: &str) -> Result<()> {
    use std::mem::size_of;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetKeyboardLayout, MapVirtualKeyExW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT,
        KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, MAPVK_VK_TO_VSC, VIRTUAL_KEY,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

    ensure_can_input_active_app()?;
    let parts: Vec<&str> = chord.split('+').filter(|s| !s.is_empty()).collect();
    if parts.is_empty() {
        return Err(anyhow!("Empty shortcut chord"));
    }
    let mut vks = Vec::with_capacity(parts.len());
    for p in parts {
        let vk = key_to_vk(p).ok_or_else(|| anyhow!("Unsupported key `{p}`"))?;
        vks.push(vk);
    }

    let hkl = unsafe {
        let fg = GetForegroundWindow();
        let tid = GetWindowThreadProcessId(fg, None);
        GetKeyboardLayout(tid)
    };

    let make_key = |vk: u16, up: bool| {
        let sc = unsafe { MapVirtualKeyExW(vk as u32, MAPVK_VK_TO_VSC, Some(hkl)) } as u16;
        let mut flags = if up {
            KEYEVENTF_KEYUP
        } else {
            Default::default()
        };
        if is_extended_vk(vk) {
            flags |= KEYEVENTF_EXTENDEDKEY;
        }
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(vk),
                    wScan: sc,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    };

    let mut pressed = Vec::new();
    let mut err: Option<String> = None;
    for &vk in &vks {
        let inp = make_key(vk, false);
        let sent = unsafe { SendInput(&[inp], size_of::<INPUT>() as i32) };
        if sent != 1 {
            err = Some(format!("Failed to press key VK={vk}"));
            break;
        }
        pressed.push(vk);
    }

    // Always release pressed keys in reverse order (ACT-10).
    for &vk in pressed.iter().rev() {
        let inp = make_key(vk, true);
        let _ = unsafe { SendInput(&[inp], size_of::<INPUT>() as i32) };
    }

    if let Some(msg) = err {
        return Err(anyhow!(msg));
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn press_chord(_chord: &str) -> Result<()> {
    Ok(())
}

/// Type UTF-16 text into the foreground window using `KEYEVENTF_UNICODE`.
/// Uses `Shift+Enter` for embedded newlines in browser/messenger windows so a newline
/// never accidentally submits a message mid-type (OpenSky Windows typing rule).
#[cfg(windows)]
pub fn type_text(text: &str, cancel: &CancellationToken) -> Result<()> {
    use std::mem::size_of;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE,
        VIRTUAL_KEY,
    };

    ensure_can_input_active_app()?;
    let app = get_active_app();
    let use_shift_enter = app.as_ref().is_some_and(|a| {
        let p = a.process_name.to_ascii_lowercase();
        p.contains("chrome")
            || p.contains("msedge")
            || p.contains("firefox")
            || p.contains("brave")
            || p.contains("slack")
            || p.contains("discord")
            || p.contains("teams")
            || p.contains("whatsapp")
            || p.contains("telegram")
    });

    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetGUIThreadInfo, GUITHREADINFO,
    };
    let focus = || unsafe {
        let mut info = GUITHREADINFO {
            cbSize: size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        GetGUIThreadInfo(0, &mut info)
            .ok()
            .map(|_| (GetForegroundWindow(), info.hwndFocus))
    };
    let target = focus().ok_or_else(|| anyhow!("Cannot verify keyboard focus."))?;
    for ch in normalized.chars() {
        check_input(cancel)?;
        if focus() != Some(target) {
            return Err(anyhow!("Paused · Keyboard focus changed."));
        }
        if ch == '\n' {
            if use_shift_enter {
                press_chord("shift+enter")?;
            } else {
                press_chord("enter")?;
            }
            continue;
        }
        if ch == '\t' {
            press_chord("tab")?;
            continue;
        }
        let mut units = [0u16; 2];
        let encoded = ch.encode_utf16(&mut units);
        for &u in encoded.iter() {
            let down = INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(0),
                        wScan: u,
                        dwFlags: KEYEVENTF_UNICODE,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            };
            let up = INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(0),
                        wScan: u,
                        dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            };
            let sent = unsafe { SendInput(&[down, up], size_of::<INPUT>() as i32) };
            if sent != 2 {
                return Err(anyhow!("Windows rejected part of typed text"));
            }
        }
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn type_text(_text: &str, _cancel: &CancellationToken) -> Result<()> {
    Ok(())
}

/// Strictly allowlisted app / folder launcher (CMD-6: never executes arbitrary shell commands).
pub fn launch_allowlisted_app(canonical_name: &str) -> Result<String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let profile = std::env::var("USERPROFILE").unwrap_or_default();
        let open_folder = |sub: &str| -> Result<String> {
            let path = std::path::PathBuf::from(&profile).join(sub);
            std::process::Command::new("explorer.exe")
                .arg(&path)
                .spawn()?;
            Ok(format!("Opened {sub} folder"))
        };
        let open_uri = |uri: &str, label: &str| -> Result<String> {
            std::process::Command::new("cmd.exe")
                .creation_flags(CREATE_NO_WINDOW)
                .args(["/C", "start", "", uri])
                .spawn()?;
            Ok(format!("Opened {label}"))
        };
        match canonical_name {
            "desktop" => return open_folder("Desktop"),
            "downloads" => return open_folder("Downloads"),
            "documents" => return open_folder("Documents"),
            "pictures" => return open_folder("Pictures"),
            "videos" => return open_folder("Videos"),
            "calculator" => {
                std::process::Command::new("calc.exe").spawn()?;
                return Ok("Opened Calculator".into());
            }
            "notepad" | "notes" | "textedit" => {
                std::process::Command::new("notepad.exe").spawn()?;
                return Ok("Opened Notepad".into());
            }
            "files" => {
                std::process::Command::new("explorer.exe").spawn()?;
                return Ok("Opened File Explorer".into());
            }
            "settings" => return open_uri("ms-settings:", "Settings"),
            "calendar" => return open_uri("outlookcal:", "Calendar"),
            "mail" => return open_uri("mailto:", "Mail"),
            "camera" => return open_uri("microsoft.windows.camera:", "Camera"),
            "browser" => return open_uri("https://www.google.com", "Browser"),
            "spotify" | "music" => return open_uri("spotify:", "Spotify"),
            "slack" => return open_uri("slack:", "Slack"),
            "discord" => return open_uri("discord:", "Discord"),
            "chrome" | "youtube" => {
                const YOUTUBE: &str = "https://www.youtube.com/";
                // Check standard system paths first, then user install (CMD-6).
                let candidates = [
                    r"C:\Program Files\Google\Chrome\Application\chrome.exe".to_string(),
                    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe".to_string(),
                    format!(
                        r"{}\AppData\Local\Google\Chrome\Application\chrome.exe",
                        profile
                    ),
                ];
                for c in candidates {
                    if std::path::Path::new(&c).is_file() {
                        let mut chrome = std::process::Command::new(&c);
                        if canonical_name == "youtube" {
                            chrome.arg(YOUTUBE).spawn()?;
                            return Ok("Opened YouTube in Chrome".into());
                        }
                        chrome.spawn()?;
                        return Ok("Opened Google Chrome".into());
                    }
                }
                if canonical_name == "youtube" {
                    return open_uri(YOUTUBE, "YouTube");
                }
                return open_uri("chrome", "Google Chrome");
            }
            "edge" => return open_uri("msedge", "Microsoft Edge"),
            "vscode" => return open_uri("vscode:", "VS Code"),
            "word" => return open_uri("winword", "Microsoft Word"),
            "excel" => return open_uri("excel", "Microsoft Excel"),
            "teams" => return open_uri("msteams:", "Microsoft Teams"),
            "terminal" => return open_uri("wt", "Windows Terminal"),
            other => {
                return Err(anyhow!("App `{other}` is not on the allowed launch list."));
            }
        }
    }
    #[cfg(not(windows))]
    {
        Ok(format!("Opened {canonical_name}"))
    }
}
