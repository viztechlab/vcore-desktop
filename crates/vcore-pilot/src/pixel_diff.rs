//! Fast RGB patch difference helpers for pre-action target verification,
//! post-action change detection, and animated/lively region tolerance (ACT-2, ACT-4, ACT-19).

use crate::types::{NormRect, ScreenFrame};

#[derive(Debug, Clone, Copy)]
pub struct PatchDiff {
    /// Mean absolute per-channel difference (0.0 .. 255.0).
    pub mae: f64,
    /// Fraction of sampled pixels differing by >= threshold (0.0 .. 1.0).
    pub changed_ratio: f64,
}

/// Compute RGB patch diff between two frames over a normalized rectangle `(0..1000)`.
/// Strides automatically on larger areas so comparisons stay sub-millisecond.
pub fn diff_norm_rect(a: &ScreenFrame, b: &ScreenFrame, rect: NormRect) -> PatchDiff {
    if a.orig_width == 0
        || a.orig_height == 0
        || a.orig_width != b.orig_width
        || a.orig_height != b.orig_height
    {
        return PatchDiff {
            mae: 255.0,
            changed_ratio: 1.0,
        };
    }
    let w = a.orig_width as i32;
    let h = a.orig_height as i32;
    let x0 = ((rect.x.clamp(0.0, 1000.0) / 1000.0) * w as f64).floor() as i32;
    let y0 = ((rect.y.clamp(0.0, 1000.0) / 1000.0) * h as f64).floor() as i32;
    let x1 = (((rect.x + rect.w).clamp(0.0, 1000.0) / 1000.0) * w as f64).ceil() as i32;
    let y1 = (((rect.y + rect.h).clamp(0.0, 1000.0) / 1000.0) * h as f64).ceil() as i32;

    let x0 = x0.clamp(0, w.saturating_sub(1));
    let y0 = y0.clamp(0, h.saturating_sub(1));
    let x1 = x1.clamp(x0 + 1, w);
    let y1 = y1.clamp(y0 + 1, h);

    let rw = (x1 - x0).max(1);
    let rh = (y1 - y0).max(1);
    let area = (rw as usize) * (rh as usize);
    let step = if area > 64_000 {
        4
    } else if area > 16_000 {
        2
    } else {
        1
    };

    let mut total_abs: u64 = 0;
    let mut changed_px: u64 = 0;
    let mut sampled: u64 = 0;
    let stride = (w as usize) * 3;

    let mut y = y0;
    while y < y1 {
        let row_off = (y as usize) * stride;
        let mut x = x0;
        while x < x1 {
            let idx = row_off + (x as usize) * 3;
            if idx + 2 < a.orig_rgb.len() && idx + 2 < b.orig_rgb.len() {
                let dr = (a.orig_rgb[idx] as i32 - b.orig_rgb[idx] as i32).unsigned_abs() as u64;
                let dg =
                    (a.orig_rgb[idx + 1] as i32 - b.orig_rgb[idx + 1] as i32).unsigned_abs() as u64;
                let db =
                    (a.orig_rgb[idx + 2] as i32 - b.orig_rgb[idx + 2] as i32).unsigned_abs() as u64;
                total_abs += dr + dg + db;
                if dr + dg + db >= 24 {
                    changed_px += 1;
                }
                sampled += 1;
            }
            x += step;
        }
        y += step;
    }

    if sampled == 0 {
        return PatchDiff {
            mae: 0.0,
            changed_ratio: 0.0,
        };
    }

    PatchDiff {
        mae: total_abs as f64 / (sampled as f64 * 3.0),
        changed_ratio: changed_px as f64 / sampled as f64,
    }
}

/// Build a small normalized box around a normalized target point `(nx, ny)`.
pub fn point_patch(nx: f64, ny: f64, half_size: f64) -> NormRect {
    let x = (nx - half_size).clamp(0.0, 1000.0 - half_size * 2.0);
    let y = (ny - half_size).clamp(0.0, 1000.0 - half_size * 2.0);
    NormRect {
        x,
        y,
        w: (half_size * 2.0).min(1000.0 - x),
        h: (half_size * 2.0).min(1000.0 - y),
    }
}

/// Returns true when the region still matches the original frame closely enough
/// to safely send an action (ACT-2 / ACT-3).
pub fn patch_matches(a: &ScreenFrame, b: &ScreenFrame, rect: NormRect) -> bool {
    let d = diff_norm_rect(a, b, rect);
    d.mae < 6.5 && d.changed_ratio < 0.08
}

/// Returns true when visible pixels changed meaningfully after an action (ACT-4 / ACT-15).
pub fn patch_changed(a: &ScreenFrame, b: &ScreenFrame, rect: NormRect) -> bool {
    let d = diff_norm_rect(a, b, rect);
    d.mae >= 2.2 || d.changed_ratio >= 0.015
}

/// Look for vertical translation of textured pixels near the wheel. Stationary
/// backgrounds, a caret or a redraw elsewhere cannot establish direction.
pub fn scroll_moved(a: &ScreenFrame, b: &ScreenFrame, px: i32, py: i32, dy: i32) -> bool {
    if a.orig_width != b.orig_width || a.orig_height != b.orig_height || dy == 0 {
        return false;
    }
    let (w, h) = (a.orig_width as i32, a.orig_height as i32);
    let (cx, cy) = (px - a.display.bounds.x, py - a.display.bounds.y);
    let value = |f: &ScreenFrame, x: i32, y: i32| {
        let i = ((y * w + x) * 3) as usize;
        let rgb = &f.orig_rgb[i..i + 3];
        (rgb[0] as i32 + 2 * rgb[1] as i32 + rgb[2] as i32) / 4
    };
    let mut points = Vec::new();
    for y in ((cy - 260).max(2)..(cy + 260).min(h - 2)).step_by(3) {
        for x in ((cx - 175).max(0)..(cx + 175).min(w)).step_by(9) {
            let v = value(a, x, y);
            if (v - value(b, x, y)).abs() > 24 && (v - value(a, x, y + 2)).abs() > 20 {
                points.push((x, y, v));
            }
        }
    }
    if points.len() < 12 {
        return false;
    }
    let score = |sign: i32| {
        let mut best = 0;
        for shift in 2..h.min(1200) {
            let mut hits = 0;
            for &(x, y, v) in points.iter().step_by((points.len() / 400).max(1)) {
                let t = y - sign * shift;
                if t >= 0
                    && t < h - 2
                    && (value(b, x, t) - v).abs() < 16
                    && (value(b, x, t + 2) - value(a, x, y + 2)).abs() < 16
                {
                    hits += 1;
                }
            }
            best = best.max(hits);
        }
        best
    };
    let forward = score(dy.signum());
    forward >= 10 && forward * 5 > score(-dy.signum()) * 6
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{DisplayInfo, Rect};

    fn fake_frame(fill: u8) -> ScreenFrame {
        ScreenFrame {
            display: DisplayInfo {
                window: None,
                id: "disp-0".into(),
                name: "Primary".into(),
                is_primary: true,
                bounds: Rect {
                    x: 0,
                    y: 0,
                    width: 100,
                    height: 100,
                },
                work_area: Rect {
                    x: 0,
                    y: 0,
                    width: 100,
                    height: 100,
                },
                scale_factor: 1.0,
            },
            orig_width: 100,
            orig_height: 100,
            orig_rgb: vec![fill; 100 * 100 * 3],
            scaled_width: 100,
            scaled_height: 100,
            png_bytes: vec![],
            captured_at_ms: 0,
        }
    }

    #[test]
    fn distinguishes_direction_and_stationary_panes() {
        let mut a = fake_frame(0);
        for (i, pixel) in a.orig_rgb.chunks_mut(3).enumerate() {
            pixel.fill(((i * 7919 ^ (i * i + 17)) % 251) as u8);
        }
        let mut b = a.clone();
        b.orig_rgb.rotate_left(15 * 100 * 3);
        assert!(scroll_moved(&a, &b, 50, 50, 600));
        assert!(!scroll_moved(&a, &b, 50, 50, -600));
        assert!(!scroll_moved(&a, &a, 50, 50, 600));
    }

    #[test]
    fn detects_identical_vs_changed_patches() {
        let f1 = fake_frame(20);
        let f2 = fake_frame(20);
        let mut f3 = fake_frame(20);
        for y in 40..60 {
            for x in 40..60 {
                let idx = (y * 100 + x) * 3;
                f3.orig_rgb[idx] = 220;
                f3.orig_rgb[idx + 1] = 220;
                f3.orig_rgb[idx + 2] = 220;
            }
        }
        let patch = point_patch(500.0, 500.0, 80.0);
        assert!(patch_matches(&f1, &f2, patch));
        assert!(!patch_changed(&f1, &f2, patch));
        assert!(!patch_matches(&f1, &f3, patch));
        assert!(patch_changed(&f1, &f3, patch));
    }
}
