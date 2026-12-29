//! Ultra-lightweight native Win32 splash window running on its own OS thread.
//!
//! Visually mirrors `ui/src/components/SplashScreen.tsx` (exact 4-polygon VCORE
//! mark, dark `#0d0d0f` surface, `VCORE · Cowork` wordmark, and subtle animated
//! bar pulse + hairline progress). Appears in <15ms and stays 100% responsive
//! while WebView2 initializes a fresh portable `<exe>\data\WebView2` profile.

use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::Arc;

#[derive(Clone)]
pub struct NativeSplash {
    #[cfg(windows)]
    hwnd: Arc<AtomicIsize>,
    #[cfg(windows)]
    closed: Arc<AtomicBool>,
}

impl NativeSplash {
    #[cfg(not(windows))]
    pub fn show(_subtitle: &str) -> Self {
        Self {}
    }

    #[cfg(not(windows))]
    pub fn close(&self) {}

    #[cfg(windows)]
    pub fn show(subtitle: &str) -> Self {
        let hwnd = Arc::new(AtomicIsize::new(0));
        let closed = Arc::new(AtomicBool::new(false));
        let hwnd_thread = hwnd.clone();
        let closed_thread = closed.clone();
        let subtitle_owned = subtitle.to_string();

        std::thread::spawn(move || {
            run_splash_loop(hwnd_thread, closed_thread, subtitle_owned);
        });

        Self { hwnd, closed }
    }

    #[cfg(windows)]
    pub fn close(&self) {
        if self.closed.swap(true, Ordering::AcqRel) {
            return;
        }
        let raw = self.hwnd.load(Ordering::Acquire);
        if raw != 0 {
            unsafe {
                windows_sys::Win32::UI::WindowsAndMessaging::PostMessageW(
                    raw as windows_sys::Win32::Foundation::HWND,
                    windows_sys::Win32::UI::WindowsAndMessaging::WM_CLOSE,
                    0,
                    0,
                );
            }
        }
    }
}

#[cfg(windows)]
fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
struct SplashData {
    subtitle: Vec<u16>,
    phase: i32,
}

#[cfg(windows)]
fn run_splash_loop(hwnd_slot: Arc<AtomicIsize>, closed: Arc<AtomicBool>, subtitle: String) {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::Graphics::Gdi::{CreateRoundRectRgn, SetWindowRgn};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DispatchMessageW, GetMessageW, GetSystemMetrics, RegisterClassW,
        SetTimer, ShowWindow, TranslateMessage, MSG, SM_CXSCREEN, SM_CYSCREEN, SW_SHOW,
        WNDCLASSW, WS_EX_APPWINDOW, WS_EX_TOPMOST, WS_POPUP, WS_VISIBLE,
    };

    const W: i32 = 360;
    const H: i32 = 204;

    unsafe {
        if closed.load(Ordering::Acquire) {
            return;
        }
        let hinstance = GetModuleHandleW(std::ptr::null());
        let class_name = to_wide("VCoreCoworkNativeSplash");
        let wc = WNDCLASSW {
            style: 0,
            lpfnWndProc: Some(splash_wnd_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: hinstance,
            hIcon: std::ptr::null_mut(),
            hCursor: std::ptr::null_mut(),
            hbrBackground: std::ptr::null_mut(),
            lpszMenuName: std::ptr::null(),
            lpszClassName: class_name.as_ptr(),
        };
        RegisterClassW(&wc);

        let sx = GetSystemMetrics(SM_CXSCREEN);
        let sy = GetSystemMetrics(SM_CYSCREEN);
        let x = (sx - W) / 2;
        let y = (sy - H) / 2;

        let data = Box::new(SplashData {
            subtitle: to_wide(&subtitle),
            phase: 0,
        });
        let data_ptr = Box::into_raw(data);

        let title = to_wide("VCORE Cowork Desktop");
        let hwnd: HWND = CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_APPWINDOW,
            class_name.as_ptr(),
            title.as_ptr(),
            WS_POPUP | WS_VISIBLE,
            x,
            y,
            W,
            H,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            hinstance,
            data_ptr as *const std::ffi::c_void,
        );
        if hwnd.is_null() {
            let _ = Box::from_raw(data_ptr);
            return;
        }

        let rgn = CreateRoundRectRgn(0, 0, W + 1, H + 1, 18, 18);
        if !rgn.is_null() {
            SetWindowRgn(hwnd, rgn, 1);
        }

        hwnd_slot.store(hwnd as isize, Ordering::Release);
        if closed.load(Ordering::Acquire) {
            windows_sys::Win32::UI::WindowsAndMessaging::PostMessageW(
                hwnd,
                windows_sys::Win32::UI::WindowsAndMessaging::WM_CLOSE,
                0,
                0,
            );
        }

        ShowWindow(hwnd, SW_SHOW);
        SetTimer(hwnd, 1, 30, None);

        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        hwnd_slot.store(0, Ordering::Release);
    }
}

#[cfg(windows)]
unsafe extern "system" fn splash_wnd_proc(
    hwnd: windows_sys::Win32::Foundation::HWND,
    msg: u32,
    wparam: windows_sys::Win32::Foundation::WPARAM,
    lparam: windows_sys::Win32::Foundation::LPARAM,
) -> windows_sys::Win32::Foundation::LRESULT {
    use windows_sys::Win32::Foundation::{POINT, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        BeginPaint, BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, CreateFontW, CreatePen,
        CreateSolidBrush, DeleteDC, DeleteObject, DrawTextW, EndPaint, FillRect, InvalidateRect,
        Polygon, RoundRect, SelectObject, SetBkMode, SetTextColor, DT_CENTER, DT_SINGLELINE,
        DT_VCENTER, PAINTSTRUCT, PS_SOLID, SRCCOPY, TRANSPARENT,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        DefWindowProcW, DestroyWindow, GetClientRect, GetWindowLongPtrW, KillTimer,
        PostQuitMessage, SetWindowLongPtrW, CREATESTRUCTW, GWLP_USERDATA, WM_CLOSE, WM_CREATE,
        WM_DESTROY, WM_ERASEBKGND, WM_PAINT, WM_TIMER,
    };

    const fn rgb(r: u32, g: u32, b: u32) -> u32 {
        r | (g << 8) | (b << 16)
    }

    match msg {
        WM_CREATE => {
            let cs = lparam as *const CREATESTRUCTW;
            if !cs.is_null() {
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, (*cs).lpCreateParams as isize);
            }
            0
        }
        WM_ERASEBKGND => 1,
        WM_TIMER => {
            let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut SplashData;
            if !ptr.is_null() {
                (*ptr).phase = ((*ptr).phase + 5) % 420;
            }
            InvalidateRect(hwnd, std::ptr::null(), 0);
            0
        }
        WM_PAINT => {
            let mut ps: PAINTSTRUCT = std::mem::zeroed();
            let hdc_screen = BeginPaint(hwnd, &mut ps);
            let mut rc: RECT = std::mem::zeroed();
            GetClientRect(hwnd, &mut rc);
            let w = rc.right - rc.left;
            let h = rc.bottom - rc.top;

            // Double-buffer for completely flicker-free animation.
            let hdc = CreateCompatibleDC(hdc_screen);
            let bmp = CreateCompatibleBitmap(hdc_screen, w, h);
            let old_bmp = SelectObject(hdc, bmp as _);

            // Surface matching SplashScreen.tsx dark `--bg` (#0d0d0f)
            let bg_brush = CreateSolidBrush(rgb(13, 13, 15));
            FillRect(hdc, &rc, bg_brush);
            DeleteObject(bg_brush as _);

            // Subtle hairline border (#242429)
            let border_pen = CreatePen(PS_SOLID as i32, 1, rgb(36, 36, 41));
            let fill_brush = CreateSolidBrush(rgb(13, 13, 15));
            let op = SelectObject(hdc, border_pen as _);
            let ob = SelectObject(hdc, fill_brush as _);
            RoundRect(hdc, 0, 0, w, h, 18, 18);
            SelectObject(hdc, op);
            SelectObject(hdc, ob);
            DeleteObject(border_pen as _);
            DeleteObject(fill_brush as _);

            let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut SplashData;
            let phase = if !ptr.is_null() { (*ptr).phase } else { 0 };

            // Exact 4 geometric polygons from `ui/src/components/SplashScreen.tsx`
            // (viewBox 0 0 100 100 -> 56x56 centered at top).
            let logo_size = 56;
            let lx = (w - logo_size) / 2;
            let ly = 36;
            let scale = |x: i32, y: i32| POINT {
                x: lx + (x * logo_size + 50) / 100,
                y: ly + (y * logo_size + 50) / 100,
            };
            let bars: [[(i32, i32); 4]; 4] = [
                [(0, 12), (21, 12), (33, 48), (23, 76)],
                [(52, 12), (73, 12), (48, 88), (27, 88)],
                [(78, 12), (99, 12), (92, 32), (71, 32)],
                [(59, 68), (87, 68), (80, 88), (52, 88)],
            ];
            for (idx, coords) in bars.iter().enumerate() {
                // Subtle staggered brightness wave across the 4 bars (190..245).
                let angle = ((phase as f32 / 420.0) * std::f32::consts::TAU) - (idx as f32 * 0.55);
                let lum = (212.0 + 34.0 * angle.sin().max(-1.0)) as u32;
                let color = rgb(lum, lum, (lum + 4).min(255));
                let brush = CreateSolidBrush(color);
                let pen = CreatePen(PS_SOLID as i32, 1, color);
                let op = SelectObject(hdc, pen as _);
                let ob = SelectObject(hdc, brush as _);
                let pts = [
                    scale(coords[0].0, coords[0].1),
                    scale(coords[1].0, coords[1].1),
                    scale(coords[2].0, coords[2].1),
                    scale(coords[3].0, coords[3].1),
                ];
                Polygon(hdc, pts.as_ptr(), 4);
                SelectObject(hdc, op);
                SelectObject(hdc, ob);
                DeleteObject(pen as _);
                DeleteObject(brush as _);
            }

            SetBkMode(hdc, TRANSPARENT as i32);
            let font_face = to_wide("Segoe UI");

            // Wordmark matching SplashScreen.tsx: `V C O R E  ·  Cowork`
            let f_word = CreateFontW(
                -13, 0, 0, 0, 600, 0, 0, 0, 0, 0, 0, 5, 0, font_face.as_ptr(),
            );
            let of = SelectObject(hdc, f_word as _);
            SetTextColor(hdc, rgb(236, 236, 240));
            let mut r_word = RECT { left: 16, top: 108, right: w - 16, bottom: 130 };
            let word = to_wide("V C O R E   ·   Cowork");
            DrawTextW(hdc, word.as_ptr(), -1, &mut r_word, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
            SelectObject(hdc, of);
            DeleteObject(f_word as _);

            // Subtle status subtitle
            let f_sub = CreateFontW(
                -11, 0, 0, 0, 400, 0, 0, 0, 0, 0, 0, 5, 0, font_face.as_ptr(),
            );
            let of = SelectObject(hdc, f_sub as _);
            SetTextColor(hdc, rgb(120, 122, 134));
            let mut r_sub = RECT { left: 16, top: 136, right: w - 16, bottom: 154 };
            if !ptr.is_null() {
                DrawTextW(
                    hdc,
                    (*ptr).subtitle.as_ptr(),
                    -1,
                    &mut r_sub,
                    DT_CENTER | DT_VCENTER | DT_SINGLELINE,
                );
            }
            SelectObject(hdc, of);
            DeleteObject(f_sub as _);

            // Thin monochrome hairline progress bar
            let track_l = 76;
            let track_r = w - 76;
            let track_t = 168;
            let track_b = 171;
            let track_w = track_r - track_l;
            let track_brush = CreateSolidBrush(rgb(34, 34, 40));
            let track_pen = CreatePen(PS_SOLID as i32, 1, rgb(34, 34, 40));
            let op = SelectObject(hdc, track_pen as _);
            let ob = SelectObject(hdc, track_brush as _);
            RoundRect(hdc, track_l, track_t, track_r, track_b, 3, 3);
            SelectObject(hdc, op);
            SelectObject(hdc, ob);
            DeleteObject(track_pen as _);
            DeleteObject(track_brush as _);

            let bar_w = 64;
            let pos = (phase * (track_w + bar_w)) / 420 - bar_w;
            let bl = (track_l + pos).max(track_l);
            let br = (track_l + pos + bar_w).min(track_r);
            if br > bl {
                let bar_brush = CreateSolidBrush(rgb(212, 212, 220));
                let bar_pen = CreatePen(PS_SOLID as i32, 1, rgb(212, 212, 220));
                let op = SelectObject(hdc, bar_pen as _);
                let ob = SelectObject(hdc, bar_brush as _);
                RoundRect(hdc, bl, track_t, br, track_b, 3, 3);
                SelectObject(hdc, op);
                SelectObject(hdc, ob);
                DeleteObject(bar_pen as _);
                DeleteObject(bar_brush as _);
            }

            BitBlt(hdc_screen, 0, 0, w, h, hdc, 0, 0, SRCCOPY);
            SelectObject(hdc, old_bmp);
            DeleteObject(bmp as _);
            DeleteDC(hdc);
            EndPaint(hwnd, &ps);
            0
        }
        WM_CLOSE => {
            KillTimer(hwnd, 1);
            DestroyWindow(hwnd);
            0
        }
        WM_DESTROY => {
            let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut SplashData;
            if !ptr.is_null() {
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                let _ = Box::from_raw(ptr);
            }
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}
