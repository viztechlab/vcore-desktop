//! In-memory screen capture, downscaling (<=1440px), close-up cropping (SEE-8/9),
//! clipboard bitmap copy, Windows privacy consent check, and silent screen recording.

use crate::types::{DisplayInfo, NormRect, ScreenFrame};
use anyhow::{anyhow, Context, Result};
use base64::Engine as _;
use chrono::Utc;
use std::path::PathBuf;

pub const MAX_MODEL_LONGEST_EDGE: u32 = 1440;

/// Encode RGB24 bytes into PNG in memory (never touches disk, SEE-4).
pub fn encode_rgb_png(rgb: &[u8], width: u32, height: u32) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity((width as usize * height as usize) / 4 + 1024);
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header().context("png header")?;
        writer.write_image_data(rgb).context("png body")?;
    }
    Ok(out)
}

/// Fast bilinear downscale for RGB24 images.
pub fn downscale_rgb(src: &[u8], sw: u32, sh: u32, max_edge: u32) -> (Vec<u8>, u32, u32) {
    let longest = sw.max(sh);
    if longest <= max_edge || sw == 0 || sh == 0 {
        return (src.to_vec(), sw, sh);
    }
    let scale = max_edge as f64 / longest as f64;
    let dw = ((sw as f64 * scale).round() as u32).max(1);
    let dh = ((sh as f64 * scale).round() as u32).max(1);
    let mut dst = vec![0u8; (dw as usize) * (dh as usize) * 3];

    let x_ratio = sw as f64 / dw as f64;
    let y_ratio = sh as f64 / dh as f64;
    let sw_i = sw as usize;
    let sh_i = sh as usize;

    for dy in 0..dh as usize {
        let sy_f = (dy as f64 + 0.5) * y_ratio - 0.5;
        let sy0 = (sy_f.floor().max(0.0) as usize).min(sh_i - 1);
        let sy1 = (sy0 + 1).min(sh_i - 1);
        let fy = (sy_f - sy0 as f64).clamp(0.0, 1.0);
        let fy0 = 1.0 - fy;

        for dx in 0..dw as usize {
            let sx_f = (dx as f64 + 0.5) * x_ratio - 0.5;
            let sx0 = (sx_f.floor().max(0.0) as usize).min(sw_i - 1);
            let sx1 = (sx0 + 1).min(sw_i - 1);
            let fx = (sx_f - sx0 as f64).clamp(0.0, 1.0);
            let fx0 = 1.0 - fx;

            let i00 = (sy0 * sw_i + sx0) * 3;
            let i10 = (sy0 * sw_i + sx1) * 3;
            let i01 = (sy1 * sw_i + sx0) * 3;
            let i11 = (sy1 * sw_i + sx1) * 3;
            let out_i = (dy * dw as usize + dx) * 3;

            for c in 0..3 {
                let top = src[i00 + c] as f64 * fx0 + src[i10 + c] as f64 * fx;
                let bot = src[i01 + c] as f64 * fx0 + src[i11 + c] as f64 * fx;
                dst[out_i + c] = (top * fy0 + bot * fy).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    (dst, dw, dh)
}

/// Crop a normalized sub-region `(0..1000)` from the full-resolution original RGB pixels
/// (for SEE-8 close-up zoom or approval preview crops).
pub fn crop_norm_png(
    frame: &ScreenFrame,
    region: NormRect,
    max_edge: u32,
) -> Result<(Vec<u8>, u32, u32)> {
    let sw = frame.orig_width;
    let sh = frame.orig_height;
    if sw == 0 || sh == 0 {
        return Err(anyhow!("Empty frame"));
    }
    let x0 = ((region.x.clamp(0.0, 1000.0) / 1000.0) * sw as f64).floor() as u32;
    let y0 = ((region.y.clamp(0.0, 1000.0) / 1000.0) * sh as f64).floor() as u32;
    let x1 = (((region.x + region.w).clamp(0.0, 1000.0) / 1000.0) * sw as f64).ceil() as u32;
    let y1 = (((region.y + region.h).clamp(0.0, 1000.0) / 1000.0) * sh as f64).ceil() as u32;

    let x0 = x0.min(sw - 1);
    let y0 = y0.min(sh - 1);
    let x1 = x1.clamp(x0 + 1, sw);
    let y1 = y1.clamp(y0 + 1, sh);
    let cw = x1 - x0;
    let ch = y1 - y0;

    let mut rgb = vec![0u8; (cw as usize) * (ch as usize) * 3];
    let src_stride = (sw as usize) * 3;
    let dst_stride = (cw as usize) * 3;
    for row in 0..ch as usize {
        let s_off = (y0 as usize + row) * src_stride + (x0 as usize) * 3;
        let d_off = row * dst_stride;
        rgb[d_off..d_off + dst_stride].copy_from_slice(&frame.orig_rgb[s_off..s_off + dst_stride]);
    }

    let (scaled, w, h) = downscale_rgb(&rgb, cw, ch, max_edge);
    let png = encode_rgb_png(&scaled, w, h)?;
    Ok((png, w, h))
}

/// Produce a base64 `data:image/png;base64,...` crop around a normalized point for the Review window.
pub fn preview_crop_data_url(frame: &ScreenFrame, nx: f64, ny: f64) -> Option<String> {
    let half_w = 130.0;
    let half_h = 90.0;
    let x = (nx - half_w).clamp(0.0, (1000.0 - half_w * 2.0).max(0.0));
    let y = (ny - half_h).clamp(0.0, (1000.0 - half_h * 2.0).max(0.0));
    let region = NormRect {
        x,
        y,
        w: (half_w * 2.0).min(1000.0 - x),
        h: (half_h * 2.0).min(1000.0 - y),
    };
    let (png, _, _) = crop_norm_png(frame, region, 420).ok()?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&png);
    Some(format!("data:image/png;base64,{b64}"))
}

/// Checks Windows Settings / Group Policy programmatic screen capture consent (OpenSky `windows-capture.js`).
#[cfg(windows)]
pub fn windows_capture_blocked() -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RRF_RT_REG_SZ,
    };

    fn read_str(root: HKEY, subkey: &str, name: &str) -> Option<String> {
        let sk: Vec<u16> = subkey.encode_utf16().chain(Some(0)).collect();
        let nm: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
        let mut buf = [0u16; 128];
        let mut cb = (buf.len() * 2) as u32;
        let status = unsafe {
            RegGetValueW(
                root,
                PCWSTR(sk.as_ptr()),
                PCWSTR(nm.as_ptr()),
                RRF_RT_REG_SZ,
                None,
                Some(buf.as_mut_ptr() as *mut _),
                Some(&mut cb),
            )
        };
        if status.is_ok() {
            let len = (cb as usize / 2).saturating_sub(1);
            Some(String::from_utf16_lossy(&buf[..len.min(buf.len())]))
        } else {
            None
        }
    }

    fn read_dword(root: HKEY, subkey: &str, name: &str) -> Option<u32> {
        let sk: Vec<u16> = subkey.encode_utf16().chain(Some(0)).collect();
        let nm: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
        let mut val: u32 = 0;
        let mut cb = 4u32;
        let status = unsafe {
            RegGetValueW(
                root,
                PCWSTR(sk.as_ptr()),
                PCWSTR(nm.as_ptr()),
                RRF_RT_REG_DWORD,
                None,
                Some(&mut val as *mut u32 as *mut _),
                Some(&mut cb),
            )
        };
        if status.is_ok() {
            Some(val)
        } else {
            None
        }
    }

    if read_dword(
        HKEY_LOCAL_MACHINE,
        r"Software\Policies\Microsoft\Windows\AppPrivacy",
        "LetAppsAccessGraphicsCaptureProgrammatic",
    ) == Some(2)
    {
        return true;
    }
    let base = r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\graphicsCaptureProgrammatic";
    let non_pkg = format!(r"{base}\NonPackaged");
    for root in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        for key in [base, non_pkg.as_str()] {
            if read_str(root, key, "Value").as_deref() == Some("Deny") {
                return true;
            }
        }
    }
    false
}

#[cfg(not(windows))]
pub fn windows_capture_blocked() -> bool {
    false
}

pub fn verify_scope(display: &DisplayInfo) -> Result<()> {
    if let Some(identity) = display.window {
        let app = crate::input::get_active_app().ok_or_else(|| anyhow!("Window unavailable"))?;
        if (app.hwnd, app.pid) != identity || crate::input::is_pilot_surface(identity) {
            return Err(anyhow!("Paused · The selected window is no longer active."));
        }
        #[cfg(windows)]
        unsafe {
            use windows::Win32::{
                Foundation::{HWND, RECT},
                UI::WindowsAndMessaging::{GetWindowRect, IsIconic},
            };
            let hwnd = HWND(app.hwnd as *mut _);
            let mut r = RECT::default();
            GetWindowRect(hwnd, &mut r)?;
            let b = display.bounds;
            if IsIconic(hwnd).as_bool()
                || (r.left, r.top, r.right - r.left, r.bottom - r.top)
                    != (b.x, b.y, b.width, b.height)
            {
                return Err(anyhow!("Paused · The selected window moved or resized."));
            }
        }
    }
    Ok(())
}

/// Capture one display directly into RAM (`orig_rgb` + downscaled `png_bytes`).
#[cfg(windows)]
pub fn capture_display(display: &DisplayInfo) -> Result<ScreenFrame> {
    use std::mem::size_of;
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
        SRCCOPY,
    };

    if windows_capture_blocked() {
        return Err(anyhow!(
            "Screen capture is disabled in Windows Privacy settings (Screen capture / programmatic capture)."
        ));
    }

    verify_scope(display)?;
    let w = display.bounds.width.max(1) as u32;
    let h = display.bounds.height.max(1) as u32;
    let sx = display.bounds.x;
    let sy = display.bounds.y;

    let mut bgra = vec![0u8; (w as usize) * (h as usize) * 4];
    unsafe {
        let hdc_screen = GetDC(None);
        if hdc_screen.is_invalid() {
            return Err(anyhow!("GetDC(desktop) failed"));
        }
        let hdc_mem = CreateCompatibleDC(Some(hdc_screen));
        if hdc_mem.is_invalid() {
            let _ = ReleaseDC(None, hdc_screen);
            return Err(anyhow!("CreateCompatibleDC failed"));
        }
        let hbm = CreateCompatibleBitmap(hdc_screen, w as i32, h as i32);
        if hbm.is_invalid() {
            let _ = DeleteDC(hdc_mem);
            let _ = ReleaseDC(None, hdc_screen);
            return Err(anyhow!("CreateCompatibleBitmap failed"));
        }
        let old = SelectObject(hdc_mem, hbm.into());
        // A desktop crop can contain overlapping windows. Ask the pinned HWND to paint
        // into an empty bitmap instead. Never fall back to desktop pixels.
        let painted = if let Some((handle, _)) = display.window {
            use windows::Win32::Graphics::Gdi::{PatBlt, BLACKNESS};
            use windows::Win32::{
                Foundation::HWND,
                Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS},
            };
            PatBlt(hdc_mem, 0, 0, w as i32, h as i32, BLACKNESS).as_bool()
                && PrintWindow(HWND(handle as *mut _), hdc_mem, PRINT_WINDOW_FLAGS(2)).as_bool()
        } else {
            BitBlt(
                hdc_mem,
                0,
                0,
                w as i32,
                h as i32,
                Some(hdc_screen),
                sx,
                sy,
                SRCCOPY,
            )
            .is_ok()
        };
        let _ = SelectObject(hdc_mem, old);
        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w as i32,
                biHeight: -(h as i32), // top-down DIB
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let rows = if painted {
            GetDIBits(
                hdc_mem,
                hbm,
                0,
                h,
                Some(bgra.as_mut_ptr() as *mut _),
                &mut bmi,
                DIB_RGB_COLORS,
            )
        } else {
            0
        };
        let _ = DeleteObject(hbm.into());
        let _ = DeleteDC(hdc_mem);
        let _ = ReleaseDC(None, hdc_screen);
        if !painted || rows != h as i32 {
            return Err(anyhow!(
                "Failed to capture screen pixels via BitBlt/GetDIBits"
            ));
        }
    }

    verify_scope(display)?;
    if display.window.is_some() && bgra.chunks_exact(4).all(|c| c[..3] == bgra[..3]) {
        return Err(anyhow!("This window does not support isolated capture."));
    }
    let mut orig_rgb = vec![0u8; (w as usize) * (h as usize) * 3];
    for (i, chunk) in bgra.chunks_exact(4).enumerate() {
        let o = i * 3;
        orig_rgb[o] = chunk[2]; // R
        orig_rgb[o + 1] = chunk[1]; // G
        orig_rgb[o + 2] = chunk[0]; // B
    }

    let (scaled_rgb, scaled_w, scaled_h) = downscale_rgb(&orig_rgb, w, h, MAX_MODEL_LONGEST_EDGE);
    let png_bytes = encode_rgb_png(&scaled_rgb, scaled_w, scaled_h)?;

    Ok(ScreenFrame {
        display: display.clone(),
        orig_width: w,
        orig_height: h,
        orig_rgb,
        scaled_width: scaled_w,
        scaled_height: scaled_h,
        png_bytes,
        captured_at_ms: Utc::now().timestamp_millis(),
    })
}

#[cfg(not(windows))]
pub fn capture_display(display: &DisplayInfo) -> Result<ScreenFrame> {
    verify_scope(display)?;
    let w = display.bounds.width.max(1) as u32;
    let h = display.bounds.height.max(1) as u32;
    let orig_rgb = vec![24u8; (w as usize) * (h as usize) * 3];
    let (scaled_rgb, scaled_w, scaled_h) = downscale_rgb(&orig_rgb, w, h, MAX_MODEL_LONGEST_EDGE);
    let png_bytes = encode_rgb_png(&scaled_rgb, scaled_w, scaled_h)?;
    Ok(ScreenFrame {
        display: display.clone(),
        orig_width: w,
        orig_height: h,
        orig_rgb,
        scaled_width: scaled_w,
        scaled_height: scaled_h,
        png_bytes,
        captured_at_ms: Utc::now().timestamp_millis(),
    })
}

/// Copy a normalized region (or entire display) of a captured frame as a CF_DIB bitmap to the clipboard.
#[cfg(windows)]
pub fn copy_region_to_clipboard(frame: &ScreenFrame, region: NormRect) -> Result<()> {
    use std::mem::size_of;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Graphics::Gdi::{BITMAPINFOHEADER, BI_RGB};
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
    };
    use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};

    const CF_DIB: u32 = 8;
    let sw = frame.orig_width;
    let sh = frame.orig_height;
    let x0 = ((region.x.clamp(0.0, 1000.0) / 1000.0) * sw as f64).floor() as u32;
    let y0 = ((region.y.clamp(0.0, 1000.0) / 1000.0) * sh as f64).floor() as u32;
    let x1 = (((region.x + region.w).clamp(0.0, 1000.0) / 1000.0) * sw as f64).ceil() as u32;
    let y1 = (((region.y + region.h).clamp(0.0, 1000.0) / 1000.0) * sh as f64).ceil() as u32;
    let x0 = x0.min(sw.saturating_sub(1));
    let y0 = y0.min(sh.saturating_sub(1));
    let x1 = x1.clamp(x0 + 1, sw);
    let y1 = y1.clamp(y0 + 1, sh);
    let cw = x1 - x0;
    let ch = y1 - y0;

    let row_bytes = ((cw * 3 + 3) / 4) * 4;
    let img_bytes = (row_bytes as usize) * (ch as usize);
    let header_size = size_of::<BITMAPINFOHEADER>();
    let total_size = header_size + img_bytes;

    let hdr = BITMAPINFOHEADER {
        biSize: header_size as u32,
        biWidth: cw as i32,
        biHeight: ch as i32, // bottom-up DIB for maximum clipboard app compatibility
        biPlanes: 1,
        biBitCount: 24,
        biCompression: BI_RGB.0,
        biSizeImage: img_bytes as u32,
        ..Default::default()
    };

    let mut dib = vec![0u8; total_size];
    unsafe {
        std::ptr::copy_nonoverlapping(
            &hdr as *const BITMAPINFOHEADER as *const u8,
            dib.as_mut_ptr(),
            header_size,
        );
    }
    let src_stride = (sw as usize) * 3;
    for row in 0..ch as usize {
        let src_y = y0 as usize + (ch as usize - 1 - row);
        let dst_off = header_size + row * (row_bytes as usize);
        for col in 0..cw as usize {
            let s = src_y * src_stride + (x0 as usize + col) * 3;
            let d = dst_off + col * 3;
            dib[d] = frame.orig_rgb[s + 2]; // B
            dib[d + 1] = frame.orig_rgb[s + 1]; // G
            dib[d + 2] = frame.orig_rgb[s]; // R
        }
    }

    unsafe {
        let hmem = GlobalAlloc(GMEM_MOVEABLE, total_size).context("GlobalAlloc")?;
        let ptr = GlobalLock(hmem) as *mut u8;
        if ptr.is_null() {
            return Err(anyhow!("GlobalLock failed"));
        }
        std::ptr::copy_nonoverlapping(dib.as_ptr(), ptr, total_size);
        let _ = GlobalUnlock(hmem);

        OpenClipboard(None).context("OpenClipboard")?;
        let _ = EmptyClipboard();
        let res = SetClipboardData(CF_DIB, Some(HANDLE(hmem.0)));
        let _ = CloseClipboard();
        res.context("SetClipboardData")?;
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn copy_region_to_clipboard(_frame: &ScreenFrame, _region: NormRect) -> Result<()> {
    Ok(())
}

/// Resolve the user's Videos directory (REC-4: recordings stay local in Videos).
pub fn videos_dir() -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(profile) = std::env::var_os("USERPROFILE") {
            let p = PathBuf::from(profile).join("Videos");
            if p.is_dir() {
                return p;
            }
        }
    }
    directories::UserDirs::new()
        .and_then(|u| u.video_dir().map(|p| p.to_path_buf()))
        .or_else(|| directories::UserDirs::new().map(|u| u.home_dir().join("Videos")))
        .unwrap_or_else(std::env::temp_dir)
}

/// Silent screen recording (1..15 seconds) saved locally in the user's Videos folder (REC-1..4).
pub async fn record_screen_silent(
    display: &DisplayInfo,
    seconds: u32,
    cancel: tokio_util::sync::CancellationToken,
) -> Result<PathBuf> {
    let secs = seconds.clamp(1, 15);
    if display.window.is_some() || windows_capture_blocked() || cancel.is_cancelled() {
        return Err(anyhow!("Screen recording is unavailable in this mode."));
    }
    let dir = videos_dir();
    let _ = std::fs::create_dir_all(&dir);
    let stamp = uuid::Uuid::now_v7();

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out_path = dir.join(format!("vcore-pilot-{stamp}.mp4"));
        let mut cmd = tokio::process::Command::new("ffmpeg");
        cmd.kill_on_drop(true)
            .creation_flags(CREATE_NO_WINDOW)
            .args([
                "-n",
                "-f",
                "gdigrab",
                "-framerate",
                "20",
                "-offset_x",
                &display.bounds.x.to_string(),
                "-offset_y",
                &display.bounds.y.to_string(),
                "-video_size",
                &format!("{}x{}", display.bounds.width, display.bounds.height),
                "-t",
                &secs.to_string(),
                "-i",
                "desktop",
                "-vf",
                "pad=ceil(iw/2)*2:ceil(ih/2)*2",
                "-an", // strictly silent (REC-1)
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
            ])
            .arg(&out_path)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());

        if let Ok(mut child) = cmd.spawn() {
            tokio::select! {
                status = child.wait() => {
                    if status.map(|s| s.success()).unwrap_or(false) && out_path.metadata().is_ok_and(|m| m.len()>0) {
                        return Ok(out_path);
                    }
                }
                _ = cancel.cancelled() => {
                    let _ = child.kill().await;
                    let _ = std::fs::remove_file(&out_path);
                    return Err(anyhow!("Recording stopped"));
                }
            }
            let _ = std::fs::remove_file(&out_path);
        }
    }

    Err(anyhow!(
        "Video recording failed. Check that FFmpeg with gdigrab and libx264 is installed."
    ))
}
