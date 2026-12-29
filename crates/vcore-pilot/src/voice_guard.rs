//! Voice transcript guard shared by Chat voice mode and VCORE Pilot.
//!
//! STT models (Whisper, live transcription) emit bracketed sound annotations
//! such as `(suara air)`, `[noise]`, or `(gemuruh mesin)` for ambient noise.
//! Speech does not normally contain bracketed/parenthesized segments, so any
//! `(...)` or `[...]` segment is treated as an annotation and stripped. If
//! nothing outside brackets remains, the transcript is ambient noise and must
//! never reach the assistant. Keep this in sync with `sanitizeVoiceTranscript`
//! in `ui/src/lib/voice-engine.ts`.

use regex::Regex;
use std::sync::OnceLock;

fn bracketed_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        // Any bracketed/parenthesized segment, e.g. "(suara air)", "[bunyi notifikasi]".
        Regex::new(r"[\[(][^()\[\]\n]*[\])]").expect("valid bracketed regex")
    })
}

/// Strip bracketed ambient-sound annotations from a voice transcript.
///
/// Returns an empty string when nothing but bracketed cues / placeholders was
/// captured, so callers can skip sending the turn to the assistant.
pub fn sanitize_transcript(raw: &str) -> String {
    let text = raw
        .trim()
        .trim_matches('"')
        .replace(['\u{200B}', '\u{200C}', '\u{200D}', '\u{FEFF}', '\u{25CC}'], "");
    let outside_cues = bracketed_re().replace_all(&text, " ");
    let trimmed = outside_cues.trim().to_owned();
    let lower = trimmed.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "_transcriber_placeholder"
            | "transcriber_placeholder"
            | "silence"
            | "silence."
            | "empty"
            | "empty."
            | "no speech detected"
            | "no speech detected."
    ) {
        return String::new();
    }
    if lower.starts_with('_')
        && lower.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        && (lower.contains("placeholder") || lower.contains("blank") || lower.contains("transcrib"))
    {
        return String::new();
    }
    // Reject punctuation/symbol-only noise (no letters or digits in any script)
    if !trimmed.chars().any(|c| c.is_alphanumeric()) {
        return String::new();
    }
    trimmed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_bracketed_ambient_cues_but_keeps_speech() {
        for noise in [
            "(suara air)",
            "[suara air]",
            "[suara kecil]",
            "(Suara kecil.)",
            "(musik) [suara kecil]",
            "[bunyi notifikasi]",
            "[noise]",
            "(hujan deras)",
            "(gemuruh mesin)",
            "…",
        ] {
            assert_eq!(sanitize_transcript(noise), "", "{noise}");
        }
        for speech in ["Selamat tinggal.", "suara kecil", "你好"] {
            assert_eq!(sanitize_transcript(speech), speech);
        }
        assert_eq!(
            sanitize_transcript("(suara air) buka YouTube"),
            "buka YouTube"
        );
        assert_eq!(
            sanitize_transcript("(musik) buka YouTube [suara kecil]"),
            "buka YouTube"
        );
        // Brackets are treated as annotations even when their content is speech-like.
        assert_eq!(
            sanitize_transcript("[project] buat laporan"),
            "buat laporan"
        );
    }
}
