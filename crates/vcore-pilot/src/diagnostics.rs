//! Independent local Computer Check diagnostics (OpenSky PERM-6 parity).
//! Discards the test capture immediately, sends no input, and never records microphone audio.

use crate::capture::{capture_display, windows_capture_blocked};
use crate::display::{cursor_position, list_displays};
use crate::uia::inspect_focus;
use crate::whisper::local_whisper_status;
use crate::types::DiagnosticProbe;
use std::path::Path;

pub async fn run_computer_check(data_dir: &Path, has_vcore_stt: bool) -> Vec<DiagnosticProbe> {
    let mut probes = Vec::with_capacity(5);

    // 1. Displays & DPI
    let displays = list_displays();
    let primary = displays.iter().find(|d| d.is_primary).or(displays.first()).cloned();
    probes.push(if let Some(ref d) = primary {
        DiagnosticProbe {
            id: "display".into(),
            label: "Display size & DPI".into(),
            ok: true,
            detail: format!(
                "{} display(s) detected · Primary {}×{} ({:.0}% scale)",
                displays.len(),
                d.bounds.width,
                d.bounds.height,
                d.scale_factor * 100.0
            ),
            hint: None,
        }
    } else {
        DiagnosticProbe {
            id: "display".into(),
            label: "Display size & DPI".into(),
            ok: false,
            detail: "No active displays detected.".into(),
            hint: Some("Reconnect a display and run the check again.".into()),
        }
    });

    // 2. Screen Capture (local test picture discarded immediately)
    let cap_probe = if windows_capture_blocked() {
        DiagnosticProbe {
            id: "capture".into(),
            label: "Screen capture".into(),
            ok: false,
            detail: "Blocked by Windows Privacy settings.".into(),
            hint: Some(
                "Enable Screen Capture in Windows Settings → Privacy & security → Screenshot borders / programmatic capture."
                    .into(),
            ),
        }
    } else if let Some(d) = primary.clone() {
        match tokio::task::spawn_blocking(move || capture_display(&d)).await {
            Ok(Ok(frame)) => DiagnosticProbe {
                id: "capture".into(),
                label: "Screen capture".into(),
                ok: true,
                detail: format!(
                    "Captured {}×{} → {}×{} in RAM ({} KB PNG, discarded).",
                    frame.orig_width,
                    frame.orig_height,
                    frame.scaled_width,
                    frame.scaled_height,
                    frame.png_bytes.len() / 1024
                ),
                hint: None,
            },
            Ok(Err(e)) => DiagnosticProbe {
                id: "capture".into(),
                label: "Screen capture".into(),
                ok: false,
                detail: format!("Capture failed: {e}"),
                hint: Some("Check Windows Screen Capture settings or display drivers.".into()),
            },
            Err(e) => DiagnosticProbe {
                id: "capture".into(),
                label: "Screen capture".into(),
                ok: false,
                detail: format!("Capture task error: {e}"),
                hint: None,
            },
        }
    } else {
        DiagnosticProbe {
            id: "capture".into(),
            label: "Screen capture".into(),
            ok: false,
            detail: "Skipped (no display available).".into(),
            hint: None,
        }
    };
    probes.push(cap_probe);

    // 3. UI Automation & Keyboard Focus
    let focus_probe = match inspect_focus().await {
        Ok(f) => DiagnosticProbe {
            id: "focus".into(),
            label: "Keyboard focus & UI controls".into(),
            ok: true,
            detail: format!(
                "Active window: {} ({}){}",
                if f.window_title.is_empty() { "Desktop" } else { &f.window_title },
                if f.process_name.is_empty() { "system" } else { &f.process_name },
                if f.elevated { " · Running as Administrator" } else { "" }
            ),
            hint: if f.elevated {
                Some("Windows blocks automated input into Administrator windows unless VCORE is also elevated.".into())
            } else {
                None
            },
        },
        Err(e) => DiagnosticProbe {
            id: "focus".into(),
            label: "Keyboard focus & UI controls".into(),
            ok: false,
            detail: format!("UI Automation probe unavailable: {e}"),
            hint: Some("Try clicking a normal desktop window and re-running the check.".into()),
        },
    };
    probes.push(focus_probe);

    // 4. Pointer position
    probes.push(if let Some((x, y)) = cursor_position() {
        DiagnosticProbe {
            id: "pointer".into(),
            label: "Pointer position".into(),
            ok: true,
            detail: format!("Cursor readable at ({x}, {y})."),
            hint: None,
        }
    } else {
        DiagnosticProbe {
            id: "pointer".into(),
            label: "Pointer position".into(),
            ok: false,
            detail: "Could not read pointer coordinates.".into(),
            hint: None,
        }
    });

    // 5. Voice / Speech recognition
    let whisper = local_whisper_status(data_dir);
    probes.push(if whisper.installed {
        DiagnosticProbe {
            id: "voice".into(),
            label: "Voice & speech recognition".into(),
            ok: true,
            detail: format!(
                "Local Whisper installed ({} · offline, private).",
                whisper.model_name
            ),
            hint: None,
        }
    } else if has_vcore_stt {
        DiagnosticProbe {
            id: "voice".into(),
            label: "Voice & speech recognition".into(),
            ok: true,
            detail: "Using VCORE configured Speech-to-Text backend. Local offline Whisper available for download."
                .into(),
            hint: Some("Install Local Whisper in Pilot settings for ~260ms offline voice commands.".into()),
        }
    } else {
        DiagnosticProbe {
            id: "voice".into(),
            label: "Voice & speech recognition".into(),
            ok: false,
            detail: "No local Whisper or cloud STT backend configured yet.".into(),
            hint: Some("Download Local Whisper in Settings → Pilot, or add an OpenAI/Groq/Gemini backend.".into()),
        }
    });

    probes
}
