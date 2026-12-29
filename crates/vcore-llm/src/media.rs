//! Inline markdown media helpers.
//!
//! The composer and the agent transport both carry attachments as markdown
//! data-URI tokens: `![name](data:<mime>;base64,<b64>)`. Parsing them in one
//! place keeps the transports (which turn them into native content parts) and
//! the media pipeline (which turns them into proxy text or notes) in sync.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaKind {
    Image,
    Pdf,
    Audio,
    Video,
    Other,
}

impl MediaKind {
    /// Lower-case noun used in notes and proxy blocks.
    pub fn label(self) -> &'static str {
        match self {
            MediaKind::Image => "image",
            MediaKind::Pdf => "pdf",
            MediaKind::Audio => "audio",
            MediaKind::Video => "video",
            MediaKind::Other => "file",
        }
    }
}

/// Classifies a MIME type into the four supported modality kinds.
pub fn media_kind(mime: &str) -> MediaKind {
    let m = mime.trim().to_ascii_lowercase();
    if m.starts_with("image/") {
        MediaKind::Image
    } else if m == "application/pdf" {
        MediaKind::Pdf
    } else if m.starts_with("audio/") {
        MediaKind::Audio
    } else if m.starts_with("video/") {
        MediaKind::Video
    } else {
        MediaKind::Other
    }
}

/// Infers a media MIME type from a filename or path extension.
pub fn mime_for_path(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "ogg" | "oga" => "audio/ogg",
        "flac" => "audio/flac",
        "aac" => "audio/aac",
        "opus" => "audio/opus",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        _ => "application/octet-stream",
    }
}

/// Normalizes a media MIME type using the filename extension when the reported
/// MIME is generic (e.g. `application/octet-stream` from OS/browser uploads).
pub fn normalize_media_mime(mime: &str, name: &str) -> String {
    if media_kind(mime) != MediaKind::Other {
        return mime.trim().to_string();
    }
    let inferred = mime_for_path(name);
    if media_kind(inferred) != MediaKind::Other {
        inferred.to_string()
    } else {
        mime.trim().to_string()
    }
}

/// Returns `(kind, mime, data_url)` for an inline attachment, upgrading
/// `application/octet-stream` data URLs when the filename names a known media
/// format so upstream APIs (Responses `audio_url`/`video_url`, Chat `image_url`)
/// receive a valid MIME header.
pub fn normalized_data_url(token: &InlineMedia) -> (MediaKind, String, String) {
    let mime = normalize_media_mime(&token.mime, &token.name);
    let kind = media_kind(&mime);
    let data_url = if mime.eq_ignore_ascii_case(token.mime.trim()) {
        token.data_url.clone()
    } else {
        format!("data:{mime};base64,{}", token.b64)
    };
    (kind, mime, data_url)
}

/// One inline data-URI attachment embedded as markdown: `![name](data:<mime>;base64,<b64>)`.
#[derive(Debug, Clone)]
pub struct InlineMedia {
    pub name: String,
    pub data_url: String,
    pub mime: String,
    pub b64: String,
    /// Byte range of the whole `![name](data:...)` token inside the source text.
    pub start: usize,
    pub end: usize,
}

/// Finds every inline data-URI media token in reading order.
pub fn find_inline_media(raw: &str) -> Vec<InlineMedia> {
    let mut out = Vec::new();
    let mut cursor = 0usize;
    while let Some(rel) = raw[cursor..].find("![") {
        let start = cursor + rel;
        let after = &raw[start + 2..];
        let Some(mid) = after.find("](") else {
            break;
        };
        let url_start = start + 2 + mid + 2;
        if !raw[url_start..].starts_with("data:") {
            cursor = start + 2;
            continue;
        }
        let Some(close_rel) = raw[url_start..].find(')') else {
            break;
        };
        let end = url_start + close_rel + 1;
        let data_url = &raw[url_start..url_start + close_rel];
        if let Some((head, b64)) = data_url.split_once(";base64,") {
            let mime = head.strip_prefix("data:").unwrap_or("application/octet-stream");
            out.push(InlineMedia {
                name: after[..mid].trim().trim_matches('\'').to_string(),
                data_url: data_url.to_string(),
                mime: mime.to_string(),
                b64: b64.to_string(),
                start,
                end,
            });
            cursor = end;
        } else {
            cursor = start + 2;
        }
    }
    out
}

/// OpenAI `input_audio.format` value. Only `wav` and `mp3` are accepted by the
/// API; everything else defaults to `mp3` (the provider rejects unsupported
/// formats, and the caller adds a note on failure).
pub fn audio_format_of(mime: &str) -> String {
    let m = mime.trim().to_ascii_lowercase();
    if m.contains("wav") {
        "wav".into()
    } else {
        "mp3".into()
    }
}
