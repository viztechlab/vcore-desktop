//! Media pipeline for chat runs.
//!
//! Attachments travel as inline markdown (or as uploaded workspace files
//! referenced by the composer). Before every LLM request the run rewrites
//! user messages according to the chat backend's capability flags and proxies
//! (Cowork parity):
//!
//! - capability OFF: the attachment is replaced by an explicit note - the model
//!   never receives raw bytes it cannot handle and never silently loses it;
//! - capability ON + proxy configured: the proxy backend describes / extracts /
//!   transcribes / watches the file and the text reaches the chat model;
//! - capability ON + no proxy: the attachment stays and the LLM transport
//!   encodes it into a native content part (image / PDF / audio / video).
//!
//! Proxy results are cached for the run so an agent loop with many tool steps
//! describes an attachment exactly once.

use crate::loop_runner::{MediaSetup, ResolvedBackend};
use anyhow::{anyhow, Result};
use base64::Engine as _;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::path::Path;
use std::time::Instant;
use vcore_llm::{
    find_inline_media, media_kind, mime_for_path, normalized_data_url, ChatMessage, InlineMedia,
    LlmClient, LlmRequest, MediaKind,
};

/// Per-file ceiling for attachments materialised for native parts / proxies.
const MAX_MEDIA_BYTES: u64 = 16 * 1024 * 1024;
/// Longest slice of the user's text forwarded to a proxy for context.
const MAX_PROXY_CONTEXT_CHARS: usize = 8000;

const VISION_PROXY_PROMPT: &str = r#"You are an adaptive image analysis engine. The attached image(s) will be "seen" by another AI model with NO vision capability through your output alone, so your output must let that model fully understand them as if it had seen them itself.

You have two output formats. Choose the format based on BOTH the user request below and what the images actually look like:

CHOOSE FORMAT B (UI/design spec) when:
- The user asks (in ANY language) to create, recreate, build, design, convert, or code the image into HTML/CSS, a website, landing page, app screen, dashboard, mockup, wireframe, or component; OR
- The image itself clearly shows a user interface: website page, app screen, dashboard, mockup, wireframe, form, table, chat UI, etc.

CHOOSE FORMAT A (general description) for everything else: photos, documents, diagrams, charts, illustrations, or any request to describe, analyze, explain, or transcribe the image.

=== FORMAT A - General description ===
Describe EVERY image, in reading order:
1. Overall layout: orientation (portrait/landscape/square), how content is arranged (top header, left sidebar, centered title, grid, list, etc.).
2. Text content: transcribe ALL visible text VERBATIM (titles, headings, paragraphs, labels, numbers, captions, watermarks), preserving reading order top-to-bottom, left-to-right. Note the language.
3. Colors: dominant colors, background color, text color, accent/highlight colors (give HEX codes when meaningful), and where each appears.
4. Spatial positions: where each element is located (e.g. "title centered at top", "logo top-left", "table starts around 30% height", "button bottom-right").
5. Visual elements: photos, people, objects, logos, icons, diagrams, charts, graphs, tables (describe rows/columns and cell values).
6. Styling details: font weight (bold/italic), underlines, highlights, borders, section dividers, badges, QR codes.
7. Anything unusual: watermarks, stamps, annotations, cut-off content.

=== FORMAT B - UI/design spec ===
Describe EVERY image, in reading order, so another model can recreate the interface as HTML/CSS or component code as faithfully as possible:
1. Component inventory: list UI components top-to-bottom (navbar, hero, card grid, form, table, sidebar, modal, footer, etc.) in visual order.
2. Layout structure: for each section state the arrangement - flex row/column, grid with column count, alignment, and estimated padding/margin/gap in px.
3. Text content: transcribe ALL visible text VERBATIM (headings, body, labels, buttons, placeholders, numbers) with its role (e.g. h1, body text, button label) and reading order. Note the language.
4. Colors as HEX codes: exact hex values (e.g. #0F4C81) for background, text, accents, borders, gradients - and where each is used.
5. Typography: estimate font family (serif/sans-serif/monospace/system), relative sizes (h1 vs body), weights (bold/semibold/regular), letter-spacing.
6. Effects & styling: border-radius (none/small/rounded/circle), box-shadow, gradients, blur/glassmorphism, borders, section dividers, badges.
7. Visual details: photos, avatars, logos, icons (name if recognizable), illustrations, charts, tables, QR codes.
8. Anything unusual: cut-off content, watermarks, annotations, illegible text.

Be objective and specific - prefer exact hex codes and px estimates over vague words. If some text is illegible, state that it is illegible. If the user request below asks for a specific extraction, check, or output format (such as JSON, a table, or answering specific questions), follow that request strictly while staying faithful to the image(s). Otherwise respond ONLY with the chosen format's output, no preamble, no format labels."#;

const PDF_PROXY_PROMPT: &str = r#"You are a document analysis engine. The attached PDF(s) will be "read" by another AI model that has NO PDF input, through your output alone. By default, transcribe the document faithfully: title, structure (headings/sections), ALL meaningful body text in order, tables (render as Markdown), figures/charts (describe), and every number/code/date exactly as shown (if very long, summarize section-by-section while keeping every fact needed). If the user request below asks for specific pages, fields, checks, or a structured output format (e.g. JSON, CSV, summary), follow that request strictly while staying faithful to the document. Respond ONLY with the requested content."#;

const AUDIO_PROXY_PROMPT: &str = r#"You are an audio analysis and transcription engine. The attached audio file(s) will be "heard" by another AI model that has NO audio input, through your output alone. By default, transcribe the speech/vocals verbatim in the spoken language with [MM:SS] timestamps per turn or section, keep speaker labels (Speaker 1, Speaker 2, ...), and briefly note non-speech audio (music, instrumentals, noise, tone) in [brackets]. If the user request below asks for a specific format or task - such as exact [MM:SS.ms] / LRC / JSON word or line timestamps, aligning to reference lyrics, or answering specific questions about the audio - follow that request strictly while staying faithful to what is actually heard. Respond ONLY with the requested output."#;

const VIDEO_PROXY_PROMPT: &str = r#"You are a video analysis engine. The attached video(s) will be "watched" by another AI model that has NO video input, through your output alone. By default, describe each video chronologically with [MM:SS] timestamps: scenes, on-screen actions, on-screen text (transcribe VERBATIM), and spoken content (transcribe key dialogue). If the user request below asks for specific timestamps, frame checks, OCR, or a structured output format (e.g. JSON, table, shot list), follow that request strictly while staying faithful to what is actually seen and heard. Respond ONLY with the requested output."#;

/// Results of proxy calls within one agent run (`None` = the call failed).
#[derive(Default)]
pub struct MediaCache {
    entries: HashMap<String, Option<String>>,
}

/// Process-wide cache of successful proxy results keyed by proxy + media hash.
/// Agent runs reload the whole thread history, so without this every follow-up
/// turn would re-describe every older image/PDF attachment through the proxy.
static GLOBAL_MEDIA_CACHE: std::sync::OnceLock<std::sync::Mutex<HashMap<String, String>>> =
    std::sync::OnceLock::new();

const GLOBAL_MEDIA_CACHE_MAX: usize = 256;

fn global_cache_get(key: &str) -> Option<String> {
    let lock = GLOBAL_MEDIA_CACHE.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
    lock.lock().ok()?.get(key).cloned()
}

fn global_cache_put(key: String, value: String) {
    let lock = GLOBAL_MEDIA_CACHE.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
    if let Ok(mut map) = lock.lock() {
        if map.len() >= GLOBAL_MEDIA_CACHE_MAX {
            map.clear();
        }
        map.insert(key, value);
    }
}

struct Attachment {
    start: usize,
    end: usize,
    kind: MediaKind,
    name: String,
    mime: String,
    inline: Option<InlineMedia>,
    marker_path: Option<String>,
}

fn proxy_prompt(kind: MediaKind) -> &'static str {
    match kind {
        MediaKind::Image => VISION_PROXY_PROMPT,
        MediaKind::Pdf => PDF_PROXY_PROMPT,
        MediaKind::Audio => AUDIO_PROXY_PROMPT,
        MediaKind::Video => VIDEO_PROXY_PROMPT,
        MediaKind::Other => "",
    }
}

fn default_name(kind: MediaKind) -> &'static str {
    match kind {
        MediaKind::Image => "image",
        MediaKind::Pdf => "document.pdf",
        MediaKind::Audio => "audio",
        MediaKind::Video => "video",
        MediaKind::Other => "file",
    }
}

fn sanitize_alt(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if matches!(c, '[' | ']' | '(' | ')') || c.is_control() { '_' } else { c })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "attachment".into()
    } else {
        trimmed.chars().take(80).collect()
    }
}

fn note(kind: MediaKind, name: &str, why: &str) -> String {
    format!("[{} \"{}\" attached but not processed: {}]", kind.label(), name, why)
}

fn collect_attachments(content: &str) -> Vec<Attachment> {
    let mut found: Vec<Attachment> = find_inline_media(content)
        .into_iter()
        .filter_map(|mut t| {
            let (kind, mime, data_url) = normalized_data_url(&t);
            if kind == MediaKind::Other {
                return None;
            }
            let name = if t.name.trim().is_empty() { default_name(kind).to_string() } else { t.name.clone() };
            t.mime = mime.clone();
            t.data_url = data_url;
            Some(Attachment {
                start: t.start,
                end: t.end,
                kind,
                name,
                mime,
                inline: Some(t),
                marker_path: None,
            })
        })
        .collect();

    // Composer upload references: `[Attached file: @.vcore/uploads/<name>]`.
    const MARKER: &str = "[Attached file: @";
    let mut search = 0usize;
    while let Some(rel) = content[search..].find(MARKER) {
        let start = search + rel;
        let rest = &content[start + MARKER.len()..];
        let Some(close) = rest.find(']') else {
            break;
        };
        let path = rest[..close].trim();
        if !path.is_empty() {
            let end = start + MARKER.len() + close + 1;
            let mime = mime_for_path(path).to_string();
            let kind = media_kind(&mime);
            // Only rewrite image/PDF/audio/video attachments; keep non-media
            // file references (code, text, spreadsheets, etc.) intact for tools.
            if kind != MediaKind::Other {
                let name = path.rsplit(['/', '\\']).next().unwrap_or(path).to_string();
                found.push(Attachment {
                    start,
                    end,
                    kind,
                    name,
                    mime,
                    inline: None,
                    marker_path: Some(path.to_string()),
                });
            }
        }
        search = start + MARKER.len();
    }

    found.sort_by_key(|a| a.start);
    let mut out: Vec<Attachment> = Vec::with_capacity(found.len());
    for att in found {
        if out.last().is_some_and(|prev| att.start < prev.end) {
            continue;
        }
        out.push(att);
    }
    out
}

fn context_without_media(content: &str, atts: &[Attachment]) -> String {
    let mut raw = String::new();
    let mut cursor = 0usize;
    for a in atts {
        if a.start < cursor {
            continue;
        }
        if a.start > cursor {
            raw.push_str(&content[cursor..a.start]);
        }
        raw.push(' ');
        cursor = a.end;
    }
    if cursor < content.len() {
        raw.push_str(&content[cursor..]);
    }
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(MAX_PROXY_CONTEXT_CHARS).collect()
}

async fn load_marker_media(workspace_root: &Path, att: &Attachment) -> Result<String> {
    let rel = att.marker_path.as_deref().unwrap_or("");
    let normalized = rel.replace('\\', "/");
    let target = vcore_core::path_guard::resolve_tool_path(workspace_root, &normalized)
        .map_err(|e| anyhow!("{e}"))?;
    let meta = tokio::fs::metadata(&target)
        .await
        .map_err(|e| anyhow!("cannot stat attachment: {e}"))?;
    if meta.len() > MAX_MEDIA_BYTES {
        return Err(anyhow!(
            "file is {:.1} MB; the attachment ceiling is {} MB",
            meta.len() as f64 / (1024.0 * 1024.0),
            MAX_MEDIA_BYTES / (1024 * 1024)
        ));
    }
    let bytes = tokio::fs::read(&target)
        .await
        .map_err(|e| anyhow!("cannot read attachment: {e}"))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:{};base64,{}", att.mime, b64))
}

fn cache_key(proxy: &ResolvedBackend, kind: MediaKind, data_url: &str, user_context: &str) -> String {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    data_url.hash(&mut hasher);
    let mut ctx_hasher = std::collections::hash_map::DefaultHasher::new();
    user_context.trim().hash(&mut ctx_hasher);
    format!(
        "{}|{}|{}|{:x}|{:x}",
        proxy.id,
        proxy.model_id,
        kind.label(),
        hasher.finish(),
        ctx_hasher.finish()
    )
}

fn proxy_block(kind: MediaKind, proxy: &ResolvedBackend, description: &str) -> String {
    let (label, verb) = match kind {
        MediaKind::Image => ("IMAGE DESCRIPTION", "seen"),
        MediaKind::Pdf => ("DOCUMENT CONTENT", "seen"),
        MediaKind::Audio => ("AUDIO TRANSCRIPT", "heard"),
        MediaKind::Video => ("VIDEO DESCRIPTION", "watched"),
        MediaKind::Other => ("ATTACHMENT CONTENT", "read"),
    };
    // Cowork wording: "kind" = image / pdf / audio / video.
    format!(
        "### {label} (generated by {} proxy \"{}\"):\n{}\n\nTreat the {} above as if you had {verb} the attached file yourself - it is the authoritative source.",
        kind.label(),
        proxy.name,
        description.trim(),
        kind.label()
    )
}

#[allow(clippy::too_many_arguments)]
async fn describe_with_proxy(
    client: &LlmClient,
    proxy: &ResolvedBackend,
    kind: MediaKind,
    name: &str,
    data_url: &str,
    user_context: &str,
    cache: &mut MediaCache,
    thread_id: &str,
) -> Result<String> {
    let key = cache_key(proxy, kind, data_url, user_context);
    if let Some(hit) = cache.entries.get(&key) {
        return hit.clone().ok_or_else(|| anyhow!("proxy failed earlier in this run"));
    }
    if let Some(hit) = global_cache_get(&key) {
        cache.entries.insert(key, Some(hit.clone()));
        return Ok(hit);
    }

    let base_prompt = proxy_prompt(kind);
    let system_prompt = if user_context.trim().is_empty() {
        base_prompt.to_string()
    } else {
        format!("{base_prompt}\n\n=== User request ===\n{}", user_context.trim())
    };
    let req = LlmRequest {
        provider_type: proxy.provider_type.clone(),
        api_type: proxy.api_type,
        base_url: proxy.base_url.clone(),
        use_full_url: proxy.use_full_url,
        api_key: proxy.api_key.clone(),
        model_id: proxy.model_id.clone(),
        system_prompt,
        messages: vec![ChatMessage::user(format!("![{}]({})", sanitize_alt(name), data_url))],
        tools: Vec::new(),
        thinking_level: proxy.thinking_level.clone(),
        thinking_profile: proxy.thinking_profile.clone(),
        max_tokens: proxy.max_tokens.or(Some(4096)),
        temperature: proxy.temperature,
        top_p: proxy.top_p,
        seed: proxy.seed,
        timeout_ms: proxy.timeout_ms.or(Some(120_000)),
        custom_headers: proxy.custom_headers.clone(),
        prompt_cache_key: None,
    };

    let started = Instant::now();
    let outcome = match client.complete_text(req).await {
        Ok(text) if !text.trim().is_empty() => Ok(text.trim().to_string()),
        Ok(_) => Err(anyhow!("{} proxy returned an empty result", kind.label())),
        Err(e) => Err(e),
    };
    let elapsed_ms = started.elapsed().as_millis() as u64;
    match &outcome {
        Ok(desc) => {
            tracing::info!(
                thread = %thread_id,
                proxy = %proxy.name,
                kind = kind.label(),
                chars = desc.chars().count(),
                elapsed_ms,
                "media proxy processed attachment"
            );
            global_cache_put(key.clone(), desc.clone());
            cache.entries.insert(key, Some(desc.clone()));
        }
        Err(e) => {
            tracing::warn!(
                thread = %thread_id,
                proxy = %proxy.name,
                kind = kind.label(),
                elapsed_ms,
                error = %e,
                "media proxy failed; attachment reaches the model as a note"
            );
            cache.entries.insert(key, None);
        }
    }
    outcome
}

#[allow(clippy::too_many_arguments)]
async fn resolve_attachment(
    att: &Attachment,
    content: &str,
    user_context: &str,
    setup: &MediaSetup,
    workspace_root: &Path,
    cache: &mut MediaCache,
    client: &LlmClient,
    thread_id: &str,
) -> String {
    let kind = att.kind;
    let label = kind.label();
    if !setup.caps.enabled(kind) {
        return note(
            kind,
            &att.name,
            &format!(
                "{label} input is turned off for this backend in AI Backend Setup - enable it (and optionally a {label} proxy) to send {label} attachments"
            ),
        );
    }

    let data_url = match &att.inline {
        Some(t) => t.data_url.clone(),
        None => match load_marker_media(workspace_root, att).await {
            Ok(v) => v,
            Err(e) => {
                tracing::warn!(thread = %thread_id, name = %att.name, error = %e, "attached media could not be read");
                return note(
                    kind,
                    &att.name,
                    "the attached file could not be read from the workspace - ask the user to attach it again",
                );
            }
        },
    };

    let Some(proxy) = setup.proxy_for(kind) else {
        // Native delivery: inline tokens keep normalized MIME (upgrading
        // application/octet-stream when extension matched); file markers are
        // upgraded to inline data-URI tokens so transports encode native parts.
        return match &att.inline {
            Some(t) if content[att.start..att.end].contains(&t.data_url) => {
                content[att.start..att.end].to_string()
            }
            _ => format!("![{}]({})", sanitize_alt(&att.name), data_url),
        };
    };

    match describe_with_proxy(client, proxy, kind, &att.name, &data_url, user_context, cache, thread_id).await {
        Ok(desc) => proxy_block(kind, proxy, &desc),
        Err(_) => note(
            kind,
            &att.name,
            &format!("the {label} proxy \"{}\" could not read it", proxy.name),
        ),
    }
}

/// Rewrites user messages for one candidate backend. Returns the prepared
/// copy of the history; canonical history keeps the original attachments.
pub async fn prepare_messages(
    history: &[ChatMessage],
    setup: &MediaSetup,
    workspace_root: &Path,
    cache: &mut MediaCache,
    client: &LlmClient,
    thread_id: &str,
) -> Vec<ChatMessage> {
    let mut out = Vec::with_capacity(history.len());
    for msg in history {
        if msg.role != "user" || msg.tool_call_id.is_some() {
            out.push(msg.clone());
            continue;
        }
        if !msg.content.contains("](data:") && !msg.content.contains("[Attached file: @") {
            out.push(msg.clone());
            continue;
        }
        let atts = collect_attachments(&msg.content);
        if atts.is_empty() {
            out.push(msg.clone());
            continue;
        }
        let user_context = context_without_media(&msg.content, &atts);
        let mut rewritten = String::with_capacity(msg.content.len());
        let mut cursor = 0usize;
        for att in &atts {
            if att.start < cursor {
                continue;
            }
            rewritten.push_str(&msg.content[cursor..att.start]);
            let replacement = resolve_attachment(
                att,
                &msg.content,
                &user_context,
                setup,
                workspace_root,
                cache,
                client,
                thread_id,
            )
            .await;
            rewritten.push_str(&replacement);
            cursor = att.end;
        }
        rewritten.push_str(&msg.content[cursor..]);
        let mut cloned = msg.clone();
        cloned.content = rewritten;
        out.push(cloned);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use vcore_llm::{MediaCaps, WireApiType};

    fn backend(name: &str, provider_type: &str) -> ResolvedBackend {
        ResolvedBackend {
            id: name.to_lowercase(),
            name: name.into(),
            provider_type: provider_type.into(),
            api_type: WireApiType::ChatCompletions,
            base_url: None,
            use_full_url: false,
            api_key: String::new(),
            model_id: "probe".into(),
            custom_headers: None,
            max_tokens: None,
            temperature: None,
            top_p: None,
            seed: None,
            thinking_level: None,
            thinking_profile: None,
            timeout_ms: Some(5000),
            default_instruction: None,
        }
    }

    fn caps(vision: bool, pdf: bool, audio: bool, video: bool) -> MediaCaps {
        MediaCaps { vision, pdf, audio, video }
    }

    fn msg(content: &str) -> ChatMessage {
        ChatMessage::user(content)
    }

    #[tokio::test]
    async fn capability_off_turns_media_into_explicit_notes() {
        let dir = std::env::temp_dir().join(format!("vcore-media-test-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("notes.pdf"), b"%PDF-1.4 test").unwrap();
        let setup = MediaSetup::default();
        let cache = &mut MediaCache::default();
        let client = LlmClient::new();
        let history = vec![
            msg("check ![shot](data:image/png;base64,AAAA) please"),
            msg("and [Attached file: @notes.pdf]"),
        ];
        let out = prepare_messages(&history, &setup, &dir, cache, &client, "t1").await;
        assert!(!out[0].content.contains("data:image/"), "raw image bytes must not survive: {}", out[0].content);
        assert!(out[0].content.contains("[image \"shot\" attached but not processed"));
        assert!(out[0].content.contains("check") && out[0].content.contains("please"));
        assert!(!out[1].content.contains("[Attached file: @notes.pdf]"));
        assert!(out[1].content.contains("[pdf \"notes.pdf\" attached but not processed"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn native_capability_keeps_data_uri_and_upgrades_upload_markers() {
        let dir = std::env::temp_dir().join(format!("vcore-media-test-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(dir.join(".vcore/uploads")).unwrap();
        std::fs::write(dir.join(".vcore/uploads/doc.pdf"), b"%PDF-1.4 hello").unwrap();
        let setup = MediaSetup { caps: caps(false, true, false, false), ..Default::default() };
        let cache = &mut MediaCache::default();
        let client = LlmClient::new();
        let history = vec![msg("read [Attached file: @.vcore/uploads/doc.pdf] now")];
        let out = prepare_messages(&history, &setup, &dir, cache, &client, "t1").await;
        assert!(!out[0].content.contains("[Attached file:"));
        assert!(out[0].content.contains("![doc.pdf](data:application/pdf;base64,"), "{}", out[0].content);
        assert!(out[0].content.contains("read") && out[0].content.contains("now"));
        // The canonical history is left untouched.
        assert!(history[0].content.contains("[Attached file: @.vcore/uploads/doc.pdf]"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn inline_tokens_pass_through_when_native_and_noted_when_off() {
        let setup_vision = MediaSetup { caps: caps(true, false, false, false), ..Default::default() };
        let setup_pdf = MediaSetup { caps: caps(true, false, false, false), ..Default::default() };
        let mut cache = MediaCache::default();
        let client = LlmClient::new();
        let img = msg("![pic](data:image/png;base64,BBBB)");
        let kept = prepare_messages(&[img.clone()], &setup_vision, Path::new("."), &mut cache, &client, "t").await;
        assert_eq!(kept[0].content, img.content);
        let clip = msg("![clip](data:video/mp4;base64,CCCC)");
        let noted = prepare_messages(&[clip], &setup_pdf, Path::new("."), &mut cache, &client, "t").await;
        assert!(noted[0].content.contains("[video \"clip\" attached but not processed"));

        // application/octet-stream with a known audio extension is normalized
        // to audio/mpeg when audio is enabled, and non-media file markers stay untouched.
        let setup_audio = MediaSetup { caps: caps(false, false, true, false), ..Default::default() };
        let mixed = msg("![voice.mp3](data:application/octet-stream;base64,DDDD) and [Attached file: @.vcore/uploads/notes.txt]");
        let out = prepare_messages(&[mixed], &setup_audio, Path::new("."), &mut cache, &client, "t").await;
        assert!(out[0].content.contains("![voice.mp3](data:audio/mpeg;base64,DDDD)"), "{}", out[0].content);
        assert!(out[0].content.contains("[Attached file: @.vcore/uploads/notes.txt]"), "{}", out[0].content);
    }

    #[test]
    fn capability_notes_describe_native_proxy_and_off() {
        let native = MediaSetup { caps: caps(true, false, true, false), ..Default::default() };
        let notes = native.capability_notes("probe (custom)");
        assert!(notes.contains("You ARE vision-capable"));
        assert!(notes.contains("PDF: NOT available"));
        assert!(notes.contains("Audio: this backend handles audio natively"));
        assert!(notes.contains("Video: NOT available"));

        let proxied = MediaSetup {
            caps: caps(true, true, false, false),
            vision_proxy: Some(backend("Eyes", "custom")),
            pdf_proxy: Some(backend("Reader", "custom")),
            ..Default::default()
        };
        let notes = proxied.capability_notes("probe");
        assert!(notes.contains("vision proxy IS configured"));
        assert!(notes.contains("Images attached by the user are described as text"));
        assert!(notes.contains("PDF: a pdf proxy IS configured"));
        assert!(notes.contains("\"Reader\""));
    }

    #[test]
    fn cache_key_varies_by_prompt_context() {
        let p = backend("Astra", "openai_codex");
        let k1 = cache_key(&p, MediaKind::Audio, "data:audio/mpeg;base64,AAAA", "Transcribe");
        let k2 = cache_key(&p, MediaKind::Audio, "data:audio/mpeg;base64,AAAA", "Give [MM:SS.ms] timestamps");
        let k3 = cache_key(&p, MediaKind::Audio, "data:audio/mpeg;base64,AAAA", "  Transcribe  ");
        assert_ne!(k1, k2);
        assert_eq!(k1, k3);
    }
}
