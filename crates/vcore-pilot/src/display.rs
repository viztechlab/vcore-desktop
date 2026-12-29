//! Multi-display enumeration, DPI scaling, and layout fingerprinting (SEE-1, ACT-7).

use crate::types::{DisplayInfo, Rect};

/// Compute a deterministic fingerprint of all connected displays, bounds, and scales (ACT-7).
pub fn layout_fingerprint(displays: &[DisplayInfo]) -> String {
    displays
        .iter()
        .map(|d| {
            format!(
                "{}:{},{},{}x{}@{:.2}:{}",
                d.id,
                d.bounds.x,
                d.bounds.y,
                d.bounds.width,
                d.bounds.height,
                d.scale_factor,
                d.is_primary
            )
        })
        .collect::<Vec<_>>()
        .join("|")
}

/// Pick the display matching a pinned ID, or the display holding >50% of the active
/// window, or the display containing the mouse pointer, or primary display (SEE-1).
pub fn resolve_target_display(
    displays: &[DisplayInfo],
    pinned_id: Option<&str>,
    window_rect: Option<Rect>,
    cursor: Option<(i32, i32)>,
) -> Option<DisplayInfo> {
    if displays.is_empty() {
        return None;
    }
    if let Some(pid) = pinned_id.filter(|s| !s.trim().is_empty()) {
        return displays.iter().find(|d| d.id == pid).cloned();
    }
    if let Some(wr) = window_rect {
        let mut best: Option<(&DisplayInfo, i64)> = None;
        for d in displays {
            let area = wr.overlap_area(&d.bounds);
            if area > 0 && best.map_or(true, |(_, cur)| area > cur) {
                best = Some((d, area));
            }
        }
        if let Some((d, _)) = best {
            return Some(d.clone());
        }
    }
    if let Some((cx, cy)) = cursor {
        if let Some(d) = displays.iter().find(|d| d.bounds.contains_point(cx, cy)) {
            return Some(d.clone());
        }
    }
    displays
        .iter()
        .find(|d| d.is_primary)
        .or_else(|| displays.first())
        .cloned()
}

#[cfg(windows)]
pub fn list_displays() -> Vec<DisplayInfo> {
    use std::mem::size_of;
    use windows::core::BOOL;
    use windows::Win32::Foundation::{LPARAM, RECT};
    use windows::Win32::Graphics::Gdi::{
        EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFOEXW,
    };
    use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};

    unsafe extern "system" fn enum_proc(
        hmon: HMONITOR,
        _hdc: HDC,
        _rect: *mut RECT,
        data: LPARAM,
    ) -> BOOL {
        let list = &mut *(data.0 as *mut Vec<DisplayInfo>);
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(hmon, &mut info.monitorInfo as *mut _ as *mut _).as_bool() {
            let r = info.monitorInfo.rcMonitor;
            let w = info.monitorInfo.rcWork;
            let is_primary = (info.monitorInfo.dwFlags & 1) != 0;
            let mut dpi_x: u32 = 96;
            let mut dpi_y: u32 = 96;
            let scale = if GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y).is_ok()
                && dpi_x > 0
            {
                dpi_x as f64 / 96.0
            } else {
                1.0
            };
            let raw_name: String = info
                .szDevice
                .iter()
                .take_while(|&&c| c != 0)
                .map(|&c| char::from_u32(c as u32).unwrap_or(' '))
                .collect();
            let idx = list.len() + 1;
            let id = if raw_name.trim().is_empty() {
                format!("display-{idx}")
            } else {
                raw_name.trim().to_string()
            };
            let label = if is_primary {
                format!(
                    "Display {idx} (Primary · {}×{})",
                    r.right - r.left,
                    r.bottom - r.top
                )
            } else {
                format!("Display {idx} ({}×{})", r.right - r.left, r.bottom - r.top)
            };
            list.push(DisplayInfo {
                window: None,
                id,
                name: label,
                is_primary,
                bounds: Rect {
                    x: r.left,
                    y: r.top,
                    width: r.right - r.left,
                    height: r.bottom - r.top,
                },
                work_area: Rect {
                    x: w.left,
                    y: w.top,
                    width: w.right - w.left,
                    height: w.bottom - w.top,
                },
                scale_factor: scale,
            });
        }
        BOOL(1)
    }

    let mut out: Vec<DisplayInfo> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(
            None,
            None,
            Some(enum_proc),
            LPARAM(&mut out as *mut Vec<DisplayInfo> as isize),
        );
    }
    out
}

#[cfg(not(windows))]
pub fn list_displays() -> Vec<DisplayInfo> {
    vec![DisplayInfo {
        window: None,
        id: "display-1".into(),
        name: "Primary Display (1920×1080)".into(),
        is_primary: true,
        bounds: Rect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        },
        work_area: Rect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        },
        scale_factor: 1.0,
    }]
}

#[cfg(windows)]
pub fn cursor_position() -> Option<(i32, i32)> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut pt = POINT::default();
    unsafe {
        if GetCursorPos(&mut pt).is_ok() {
            Some((pt.x, pt.y))
        } else {
            None
        }
    }
}

#[cfg(not(windows))]
pub fn cursor_position() -> Option<(i32, i32)> {
    Some((0, 0))
}

#[cfg(windows)]
pub fn virtual_desktop_bounds() -> Rect {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
        SM_YVIRTUALSCREEN,
    };
    unsafe {
        Rect {
            x: GetSystemMetrics(SM_XVIRTUALSCREEN),
            y: GetSystemMetrics(SM_YVIRTUALSCREEN),
            width: GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1),
            height: GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1),
        }
    }
}

#[cfg(not(windows))]
pub fn virtual_desktop_bounds() -> Rect {
    Rect {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
    }
}
