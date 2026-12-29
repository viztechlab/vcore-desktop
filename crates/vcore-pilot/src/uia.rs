#![allow(non_upper_case_globals)]
//! Isolated Windows UI Automation inspector & focus-less InvokePattern actor (SEE-7, ACT-9, ACT-11).
//! Runs on dedicated blocking threads with strict timeouts so a hung third-party window
//! can never freeze VCORE Cowork Desktop. Never reads password fields or text box contents.

use crate::input::get_active_app;
use crate::types::{ControlInfo, FocusInfo, Rect};
use anyhow::{anyhow, Result};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

#[derive(Debug, Clone)]
pub struct WalkResult {
    pub window_id: String,
    pub controls: Vec<ControlInfo>,
    pub truncated: bool,
}

fn sha256_hex(s: &str) -> String {
    let mut h = Sha256::new();
    h.update(s.as_bytes());
    format!("{:x}", h.finalize())
}

/// Inspect the foreground window, its DWM visible bounds, and currently focused keyboard control.
pub async fn inspect_focus() -> Result<FocusInfo> {
    tokio::time::timeout(
        Duration::from_millis(1200),
        tokio::task::spawn_blocking(inspect_focus_sync),
    )
    .await
    .map_err(|_| anyhow!("Focus check timed out"))??
}

/// Walk visible interactive controls of the foreground window (buttons, switches, links,
/// checkboxes, tabs, radios, menu items, selectable list items).
/// `named = true` uses a deeper budget (up to 512 nodes / 3s) for unique-name matching.
pub async fn walk_foreground_controls(named: bool) -> Result<WalkResult> {
    let timeout_ms = if named { 3500 } else { 950 };
    tokio::time::timeout(
        Duration::from_millis(timeout_ms),
        tokio::task::spawn_blocking(move || walk_controls_sync(named)),
    )
    .await
    .map_err(|_| anyhow!("UI control scan timed out"))??
}

/// Probe the interactive UIA control under physical `(px, py)` in the foreground window.
pub async fn probe_control_at(px: i32, py: i32) -> Result<Option<ControlInfo>> {
    tokio::time::timeout(
        Duration::from_millis(900),
        tokio::task::spawn_blocking(move || probe_control_sync(px, py)),
    )
    .await
    .map_err(|_| anyhow!("Control probe timed out"))??
}

/// Press a UIA button directly via `InvokePattern.Invoke()` without moving the user's mouse
/// or stealing focus (ACT-9). Re-verifies window & control identity right before invoking.
pub async fn invoke_control_at(
    px: i32,
    py: i32,
    expected_id: &str,
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<bool> {
    let id_owned = expected_id.to_string();
    let token = cancel.child_token();
    let _guard = token.clone().drop_guard();
    tokio::time::timeout(
        Duration::from_millis(1200),
        tokio::task::spawn_blocking(move || invoke_control_sync(px, py, &id_owned, &token)),
    )
    .await
    .map_err(|_| anyhow!("Direct button press timed out"))??
}

#[cfg(windows)]
fn rect_from_win_rect(r: windows::Win32::Foundation::RECT) -> Option<Rect> {
    let w = r.right - r.left;
    let h = r.bottom - r.top;
    if w < 1 || h < 1 || r.left.abs() > 1_000_000 || r.top.abs() > 1_000_000 {
        None
    } else {
        Some(Rect {
            x: r.left,
            y: r.top,
            width: w,
            height: h,
        })
    }
}

#[cfg(windows)]
fn control_type_role(ct_id: i32) -> Option<&'static str> {
    use windows::Win32::UI::Accessibility::*;
    match UIA_CONTROLTYPE_ID(ct_id) {
        UIA_ButtonControlTypeId => Some("button"),
        UIA_HyperlinkControlTypeId => Some("link"),
        UIA_CheckBoxControlTypeId => Some("checkbox"),
        UIA_TabItemControlTypeId => Some("tab"),
        UIA_RadioButtonControlTypeId => Some("radio"),
        UIA_MenuItemControlTypeId => Some("menuitem"),
        UIA_ListItemControlTypeId | UIA_TreeItemControlTypeId => Some("listitem"),
        _ => None,
    }
}

#[cfg(windows)]
struct ComGuard;
#[cfg(windows)]
impl ComGuard {
    fn init() -> Self {
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        Self
    }
}
#[cfg(windows)]
impl Drop for ComGuard {
    fn drop(&mut self) {
        use windows::Win32::System::Com::CoUninitialize;
        unsafe {
            CoUninitialize();
        }
    }
}

#[cfg(windows)]
fn create_uia() -> Result<windows::Win32::UI::Accessibility::IUIAutomation> {
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
    use windows::Win32::UI::Accessibility::CUIAutomation;
    unsafe {
        CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| anyhow!("CUIAutomation init failed: {e}"))
    }
}

#[cfg(windows)]
fn element_identity(
    el: &windows::Win32::UI::Accessibility::IUIAutomationElement,
    prefix: &str,
) -> Option<String> {
    use windows::Win32::System::Ole::{
        SafeArrayAccessData, SafeArrayGetLBound, SafeArrayGetUBound, SafeArrayUnaccessData,
    };
    unsafe {
        let sa = el.GetRuntimeId().ok()?;
        let l = SafeArrayGetLBound(sa, 1).ok()?;
        let u = SafeArrayGetUBound(sa, 1).ok()?;
        if u < l {
            return None;
        }
        let mut ptr: *mut std::ffi::c_void = std::ptr::null_mut();
        SafeArrayAccessData(sa, &mut ptr).ok()?;
        let len = (u - l + 1) as usize;
        let slice = std::slice::from_raw_parts(ptr as *const i32, len);
        let joined: Vec<String> = slice.iter().map(|v| v.to_string()).collect();
        let _ = SafeArrayUnaccessData(sa);
        Some(sha256_hex(&format!("{prefix}:{}", joined.join("."))))
    }
}

#[cfg(windows)]
fn read_control_info(
    el: &windows::Win32::UI::Accessibility::IUIAutomationElement,
    window_id: &str,
    self_pid: u32,
) -> Option<ControlInfo> {
    use windows::Win32::UI::Accessibility::*;
    unsafe {
        let pid = el.CurrentProcessId().ok()? as u32;
        if pid == 0 || pid == self_pid {
            return None;
        }
        if !el.CurrentIsEnabled().ok()?.as_bool() {
            return None;
        }
        if el.CurrentIsPassword().ok()?.as_bool() {
            return None;
        }
        if el.CurrentIsOffscreen().ok()?.as_bool() {
            return None;
        }
        let ct = el.CurrentControlType().ok()?;
        let mut role = control_type_role(ct.0)?;
        let bounds = rect_from_win_rect(el.CurrentBoundingRectangle().ok()?)?;

        let has_invoke = el
            .GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
            .is_ok();
        let toggle_pat = el
            .GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
            .ok();
        let sel_pat = el
            .GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
            .ok();
        let exp_pat = el
            .GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId)
            .ok();

        if role == "listitem" && sel_pat.is_none() && !has_invoke {
            return None;
        }
        if role == "button" && toggle_pat.is_some() {
            role = "switch";
        }

        // Never read text/value patterns - only the control's accessible Name (SEE-7).
        let name = el.CurrentName().ok()?.to_string();
        let trimmed = name.trim();
        if trimmed.is_empty() || trimmed.chars().count() > 96 {
            return None;
        }

        let state = if matches!(role, "checkbox" | "switch") {
            toggle_pat.and_then(|p| match p.CurrentToggleState().ok()? {
                ToggleState_On => Some(true),
                ToggleState_Off => Some(false),
                _ => None,
            })
        } else if matches!(role, "radio" | "tab") {
            sel_pat.and_then(|p| p.CurrentIsSelected().ok().map(|b| b.as_bool()))
        } else if role == "menuitem" {
            exp_pat.and_then(|p| match p.CurrentExpandCollapseState().ok()? {
                ExpandCollapseState_Expanded => Some(true),
                ExpandCollapseState_Collapsed => Some(false),
                _ => None,
            })
        } else {
            None
        };

        let id = element_identity(el, &pid.to_string()).unwrap_or_else(|| {
            sha256_hex(&format!("{pid}:{role}:{trimmed}:{}:{}", bounds.x, bounds.y))
        });

        Some(ControlInfo {
            id,
            window_id: window_id.to_string(),
            role: role.to_string(),
            name: trimmed.to_string(),
            bounds,
            state,
            can_invoke: has_invoke,
        })
    }
}

#[cfg(windows)]
fn inspect_focus_sync() -> Result<FocusInfo> {
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
    use windows::Win32::UI::WindowsAndMessaging::GetWindowRect;

    let _com = ComGuard::init();
    let self_pid = std::process::id();
    let app = get_active_app().ok_or_else(|| anyhow!("No foreground window"))?;
    let hwnd = HWND(app.hwnd as *mut _);
    let window_id = sha256_hex(&format!("{}:{}", app.pid, app.hwnd));

    let mut outer_r = RECT::default();
    let frame = unsafe {
        if GetWindowRect(hwnd, &mut outer_r).is_ok() {
            rect_from_win_rect(outer_r)
        } else {
            None
        }
    };
    let mut vis_r = RECT::default();
    let visible_frame = unsafe {
        if DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut vis_r as *mut RECT as *mut _,
            std::mem::size_of::<RECT>() as u32,
        )
        .is_ok()
        {
            rect_from_win_rect(vis_r)
        } else {
            frame
        }
    };

    let mut field_id = None;
    let mut field_bounds = None;
    if let Ok(uia) = create_uia() {
        unsafe {
            if let Ok(focused) = uia.GetFocusedElement() {
                if focused.CurrentProcessId().ok().map(|p| p as u32) != Some(self_pid) {
                    if let Ok(r) = focused.CurrentBoundingRectangle() {
                        if let Some(b) = rect_from_win_rect(r) {
                            field_bounds = Some(b);
                            field_id = element_identity(&focused, &window_id);
                        }
                    }
                }
            }
        }
    }

    Ok(FocusInfo {
        window_id,
        hwnd: app.hwnd,
        pid: app.pid,
        process_name: app.process_name,
        window_title: app.title,
        frame,
        visible_frame,
        field_id,
        field_bounds,
        elevated: app.elevated,
    })
}

#[cfg(not(windows))]
fn inspect_focus_sync() -> Result<FocusInfo> {
    Ok(FocusInfo::default())
}

#[cfg(windows)]
fn walk_controls_sync(named: bool) -> Result<WalkResult> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Accessibility::*;

    let _com = ComGuard::init();
    let self_pid = std::process::id();
    let app = get_active_app().ok_or_else(|| anyhow!("No foreground window"))?;
    if app.pid == self_pid {
        return Err(anyhow!("Foreground window is VCORE itself"));
    }
    let hwnd = HWND(app.hwnd as *mut _);
    let window_id = sha256_hex(&format!("{}:{}", app.pid, app.hwnd));
    let uia = create_uia()?;
    let root =
        unsafe { uia.ElementFromHandle(hwnd) }.map_err(|e| anyhow!("ElementFromHandle: {e}"))?;
    let walker =
        unsafe { uia.ControlViewWalker() }.map_err(|e| anyhow!("ControlViewWalker: {e}"))?;

    let started = Instant::now();
    let budget_ms = if named { 2800 } else { 600 };
    let max_nodes: usize = 512;
    let max_controls: usize = if named { 256 } else { 96 };

    let mut controls = Vec::new();
    let mut visited: usize = 0;
    let mut truncated = false;
    let mut stack: Vec<(IUIAutomationElement, usize)> = vec![(root, 0)];

    while let Some((node, depth)) = stack.pop() {
        if visited >= max_nodes
            || started.elapsed().as_millis() as u64 >= budget_ms
            || controls.len() >= max_controls
        {
            truncated = true;
            break;
        }
        visited += 1;

        if depth > 0 {
            if let Some(info) = read_control_info(&node, &window_id, self_pid) {
                controls.push(info);
            }
        }
        if depth >= 32 {
            continue;
        }
        // Skip descending into Edit/ComboBox/Spinner/Password subtrees (SEE-7).
        let skip_children = unsafe {
            let ct = node.CurrentControlType().ok();
            let is_pw = node
                .CurrentIsPassword()
                .ok()
                .map(|b| b.as_bool())
                .unwrap_or(false);
            is_pw
                || matches!(
                    ct,
                    Some(
                        UIA_EditControlTypeId
                            | UIA_ComboBoxControlTypeId
                            | UIA_SpinnerControlTypeId
                    )
                )
        };
        if skip_children {
            continue;
        }

        let mut children = Vec::new();
        let mut cur = unsafe { walker.GetFirstChildElement(&node) }.ok();
        while let Some(child) = cur {
            let next = unsafe { walker.GetNextSiblingElement(&child) }.ok();
            children.push(child);
            cur = next;
            if children.len() >= 128 {
                truncated = true;
                break;
            }
        }
        for child in children.into_iter().rev() {
            stack.push((child, depth + 1));
        }
    }

    Ok(WalkResult {
        window_id,
        controls,
        truncated,
    })
}

#[cfg(not(windows))]
fn walk_controls_sync(_named: bool) -> Result<WalkResult> {
    Ok(WalkResult {
        window_id: String::new(),
        controls: vec![],
        truncated: false,
    })
}

#[cfg(windows)]
fn probe_control_sync(px: i32, py: i32) -> Result<Option<ControlInfo>> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::Accessibility::*;

    let _com = ComGuard::init();
    let self_pid = std::process::id();
    let app = match get_active_app() {
        Some(a) if a.pid != self_pid => a,
        _ => return Ok(None),
    };
    let window_id = sha256_hex(&format!("{}:{}", app.pid, app.hwnd));
    let uia = create_uia()?;
    let walker = unsafe { uia.ControlViewWalker() }.map_err(|e| anyhow!("{e}"))?;
    let mut el = match unsafe { uia.ElementFromPoint(POINT { x: px, y: py }) } {
        Ok(e) => e,
        Err(_) => return Ok(None),
    };

    // Walk up through text/image/group child labels inside a button (up to 4 levels).
    for _ in 0..4 {
        if let Some(info) = read_control_info(&el, &window_id, self_pid) {
            return Ok(Some(info));
        }
        let ct = unsafe { el.CurrentControlType().ok() };
        if !matches!(
            ct,
            Some(UIA_TextControlTypeId | UIA_ImageControlTypeId | UIA_GroupControlTypeId)
        ) {
            break;
        }
        match unsafe { walker.GetParentElement(&el) } {
            Ok(parent) => el = parent,
            Err(_) => break,
        }
    }
    Ok(None)
}

#[cfg(not(windows))]
fn probe_control_sync(_px: i32, _py: i32) -> Result<Option<ControlInfo>> {
    Ok(None)
}

#[cfg(windows)]
fn invoke_control_sync(
    px: i32,
    py: i32,
    expected_id: &str,
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<bool> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::Accessibility::*;

    let _com = ComGuard::init();
    let self_pid = std::process::id();
    let app = match get_active_app() {
        Some(a) if a.pid != self_pid => a,
        _ => return Ok(false),
    };
    let window_id = sha256_hex(&format!("{}:{}", app.pid, app.hwnd));
    let uia = create_uia()?;
    let walker = unsafe { uia.ControlViewWalker() }.map_err(|e| anyhow!("{e}"))?;
    let mut el = match unsafe { uia.ElementFromPoint(POINT { x: px, y: py }) } {
        Ok(e) => e,
        Err(_) => return Ok(false),
    };

    for _ in 0..4 {
        if let Some(info) = read_control_info(&el, &window_id, self_pid) {
            if info.id == expected_id && info.role == "button" && info.can_invoke {
                if let Ok(pat) = unsafe {
                    el.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
                } {
                    crate::input::check_input(cancel)?;
                    if crate::input::window_at((px, py)) != Some((app.hwnd, app.pid)) {
                        return Err(anyhow!("Button is covered."));
                    }
                    unsafe { pat.Invoke() }.map_err(|e| anyhow!("InvokePattern failed: {e}"))?;
                    return Ok(true);
                }
            }
            return Ok(false);
        }
        match unsafe { walker.GetParentElement(&el) } {
            Ok(parent) => el = parent,
            Err(_) => break,
        }
    }
    Ok(false)
}

#[cfg(not(windows))]
fn invoke_control_sync(
    _px: i32,
    _py: i32,
    _expected_id: &str,
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<bool> {
    Ok(false)
}
