use crate::types::{
    DiscoveredModel, GeneratedImage, ImageGenConfig, ImageGenProgress, ImageGenRequest, LlmEvent,
    LlmRequest, UsageStats, WireApiType,
};
use anyhow::{anyhow, Result};
use futures_util::StreamExt;
use reqwest::Client;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use tokio::sync::mpsc;

use crate::media::{audio_format_of, find_inline_media, normalized_data_url, MediaKind};

/// Account-wide Codex quota snapshot parsed from `x-codex-*` HTTP response headers
/// (Cowork Web `codex-usage.ts` parity).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexQuotaWindow {
    pub used: f64,
    pub minutes: Option<u64>,
    pub reset_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexQuotaSnapshot {
    pub observed_at: i64,
    pub primary: Option<CodexQuotaWindow>,
    pub secondary: Option<CodexQuotaWindow>,
}

fn codex_quota_store() -> &'static std::sync::Mutex<HashMap<String, CodexQuotaSnapshot>> {
    static STORE: std::sync::OnceLock<std::sync::Mutex<HashMap<String, CodexQuotaSnapshot>>> =
        std::sync::OnceLock::new();
    STORE.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

fn codex_quota_account_key(
    api_key: &str,
    custom_headers: Option<&HashMap<String, String>>,
) -> String {
    if let Some(acc) = custom_headers.and_then(|h| {
        h.iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("chatgpt-account-id"))
            .map(|(_, v)| v.trim())
            .filter(|s| !s.is_empty())
    }) {
        return format!("acc:{acc}");
    }
    let mut h: u64 = 0xcbf29ce484222325;
    for b in api_key.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("key:{h:016x}")
}

fn parse_header_f64(headers: &reqwest::header::HeaderMap, name: &str) -> Option<f64> {
    let raw = headers.get(name)?.to_str().ok()?.trim();
    if raw.is_empty() {
        return None;
    }
    let val: f64 = raw.parse().ok()?;
    if val.is_finite() && val >= 0.0 {
        Some(val)
    } else {
        None
    }
}

pub fn parse_codex_quota_headers(
    headers: &reqwest::header::HeaderMap,
    now_ms: i64,
) -> Option<CodexQuotaSnapshot> {
    let window_for = |slot: &str| -> Option<CodexQuotaWindow> {
        let used = parse_header_f64(headers, &format!("x-codex-{slot}-used-percent"))?;
        if used > 100.0 {
            return None;
        }
        let minutes = parse_header_f64(headers, &format!("x-codex-{slot}-window-minutes"))
            .filter(|&m| m > 0.0)
            .map(|m| m.round() as u64);
        let epoch = parse_header_f64(headers, &format!("x-codex-{slot}-reset-at"));
        let seconds = parse_header_f64(headers, &format!("x-codex-{slot}-reset-after-seconds"));
        let reset_at = if let Some(ep) = epoch.filter(|&e| e > 0.0) {
            Some((ep * 1000.0).round() as i64)
        } else {
            seconds.map(|s| now_ms + (s * 1000.0).round() as i64)
        };
        Some(CodexQuotaWindow {
            used,
            minutes,
            reset_at,
        })
    };
    let primary = window_for("primary");
    let secondary = window_for("secondary");
    if primary.is_some() || secondary.is_some() {
        Some(CodexQuotaSnapshot {
            observed_at: now_ms,
            primary,
            secondary,
        })
    } else {
        None
    }
}

pub fn record_codex_quota(
    api_key: &str,
    custom_headers: Option<&HashMap<String, String>>,
    headers: &reqwest::header::HeaderMap,
) {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    if let Some(snap) = parse_codex_quota_headers(headers, now_ms) {
        let key = codex_quota_account_key(api_key, custom_headers);
        if let Ok(mut guard) = codex_quota_store().lock() {
            guard.insert(key, snap);
        }
    }
}

pub fn get_codex_quota(
    api_key: &str,
    custom_headers: Option<&HashMap<String, String>>,
) -> Option<CodexQuotaSnapshot> {
    let key = codex_quota_account_key(api_key, custom_headers);
    codex_quota_store().lock().ok()?.get(&key).cloned()
}

/// Codex CLI version presented to the ChatGPT Codex backend. The
/// `/backend-api/codex/models` endpoint requires `?client_version=` and gates
/// which model slugs it returns on that value, so keep this close to the
/// current upstream Codex CLI release. Override with `VCORE_CODEX_CLIENT_VERSION`.
const CODEX_CLIENT_VERSION: &str = "0.179.0";

/// How many preview frames the Codex image tool is asked to stream while it
/// draws (0-3; Cowork web asks for 2). They drive the "picture taking shape"
/// preview on the generating-image card.
const IMAGE_GEN_PARTIAL_IMAGES: u32 = 2;

fn codex_client_version() -> String {
    std::env::var("VCORE_CODEX_CLIENT_VERSION")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| CODEX_CLIENT_VERSION.to_string())
}

/// Codex `/models` marks internal rows with `visibility: "hide" | "none"`.
fn codex_model_listed(item: &Value) -> bool {
    match item.get("visibility").and_then(|v| v.as_str()) {
        Some(v) => v.eq_ignore_ascii_case("list"),
        None => true,
    }
}

fn models_list_url(provider_type: &str, base: &str) -> String {
    let mut url = if base.ends_with("/models") {
        base.to_string()
    } else {
        format!("{base}/models")
    };
    if provider_type == "openai_codex" {
        let sep = if url.contains('?') { '&' } else { '?' };
        url.push(sep);
        url.push_str("client_version=");
        url.push_str(&codex_client_version());
    }
    url
}

/// Parse `retry-after-ms` or `retry-after` HTTP header into milliseconds (capped at 15 min).
fn parse_retry_after_ms(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    if let Some(v) = headers.get("retry-after-ms").and_then(|h| h.to_str().ok()) {
        if let Ok(ms) = v.trim().parse::<f64>() {
            if ms.is_finite() && ms >= 0.0 {
                return Some((ms.ceil() as u64).min(15 * 60 * 1000));
            }
        }
    }
    if let Some(v) = headers.get("retry-after").and_then(|h| h.to_str().ok()) {
        if let Ok(secs) = v.trim().parse::<f64>() {
            if secs.is_finite() && secs >= 0.0 {
                return Some(((secs * 1000.0).ceil() as u64).min(15 * 60 * 1000));
            }
        }
    }
    None
}

/// Turn provider HTTP failures into actionable messages instead of raw JSON.
fn format_provider_http_error(
    endpoint: &str,
    status: u16,
    provider_type: &str,
    body: &str,
    retry_after: Option<&str>,
    retry_after_ms: Option<u64>,
) -> String {
    let ra_tag = retry_after_ms
        .map(|ms| format!(" [retry-after-ms={ms}]"))
        .unwrap_or_default();
    if body.contains("FreeUsageLimitError") {
        let reset = retry_after
            .and_then(|s| s.trim().parse::<u64>().ok())
            .map(|secs| {
                if secs >= 120 {
                    format!(" Limit resets in ~{} min.", (secs + 59) / 60)
                } else {
                    format!(" Try again in ~{secs}s.")
                }
            })
            .unwrap_or_default();
        return format!(
            "OpenCode Zen free usage limit reached (the keyless free tier is shared and rate-limited).{reset} \
             Add your OpenCode API key in Settings → AI Backends (edit the Zen backend), or use an OpenCode Go / another backend, then send again. [HTTP {status} FreeUsageLimitError]{ra_tag}"
        );
    }
    if body.contains("MissingSessionID")
        || (provider_type == "opencode_go" && status == 400 && body.contains("x-opencode-session"))
    {
        return format!(
            "OpenCode Go requires the x-opencode-session header. Keep or generate it in the backend's Custom Headers tab. [HTTP {status}]"
        );
    }
    format!("{endpoint} HTTP {status}: {body}{ra_tag}")
}

#[derive(Clone)]
pub struct LlmClient {
    http: Client,
}

impl Default for LlmClient {
    fn default() -> Self {
        Self {
            http: Client::builder()
                .timeout(std::time::Duration::from_secs(180))
                .build()
                .expect("reqwest client"),
        }
    }
}

// (inline media parsing lives in crate::media so the agent pipeline shares it)

fn media_file_name(name: &str, fallback: &str) -> String {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

fn media_label(kind: MediaKind) -> Option<&'static str> {
    match kind {
        MediaKind::Image => Some("Image"),
        MediaKind::Pdf => Some("PDF"),
        MediaKind::Audio => Some("Audio"),
        MediaKind::Video => Some("Video"),
        MediaKind::Other => None,
    }
}

/// Converts markdown inline `![alt](data:<mime>;base64,...)` inside user
/// messages into native OpenAI Chat Completions content parts (images, PDFs,
/// audio, video) so vision/media-capable models receive the actual bytes
/// instead of raw base64 text.
fn encode_openai_content(role: &str, raw: &str) -> Value {
    if role != "user" || !raw.contains("](data:") {
        return json!(raw);
    }
    let tokens = find_inline_media(raw);
    if tokens.is_empty() {
        return json!(raw);
    }
    let mut parts: Vec<Value> = Vec::new();
    let mut cursor = 0usize;
    for t in tokens {
        let before = &raw[cursor..t.start];
        if !before.trim().is_empty() {
            parts.push(json!({ "type": "text", "text": before.trim() }));
        }
        let (kind, mime, data_url) = normalized_data_url(&t);
        // Name each attachment right before its bytes so the model can tell
        // which picture is `@pasted-image-1.png` when the user refers to it.
        if let Some(label) = media_label(kind) {
            parts.push(json!({
                "type": "text",
                "text": format!("[{label}: {}]", media_file_name(&t.name, "attachment"))
            }));
        }
        match kind {
            MediaKind::Image => parts.push(json!({
                "type": "image_url",
                "image_url": { "url": &data_url }
            })),
            MediaKind::Pdf => parts.push(json!({
                "type": "file",
                "file": {
                    "filename": media_file_name(&t.name, "document.pdf"),
                    "file_data": &data_url
                }
            })),
            MediaKind::Audio => parts.push(json!({
                "type": "input_audio",
                "input_audio": {
                    "data": &t.b64,
                    "format": audio_format_of(&mime)
                }
            })),
            // OpenRouter-style chat completions accept video as `video_url`.
            MediaKind::Video => parts.push(json!({
                "type": "video_url",
                "video_url": { "url": &data_url }
            })),
            MediaKind::Other => parts.push(json!({ "type": "text", "text": &raw[t.start..t.end] })),
        }
        cursor = t.end;
    }
    let rest = &raw[cursor..];
    if !rest.trim().is_empty() {
        parts.push(json!({ "type": "text", "text": rest.trim() }));
    }
    if parts.is_empty() {
        json!(raw)
    } else {
        Value::Array(parts)
    }
}

/// Converts markdown inline data-URI attachments into Anthropic content blocks
/// (images and PDF documents; audio/video are not native to Messages and stay
/// as text markers so the caller may proxy them).
fn encode_anthropic_content(role: &str, raw: &str) -> Value {
    if role != "user" || !raw.contains("](data:") {
        return json!(raw);
    }
    let tokens = find_inline_media(raw);
    if tokens.is_empty() {
        return json!(raw);
    }
    let mut parts: Vec<Value> = Vec::new();
    let mut cursor = 0usize;
    for t in tokens {
        let before = &raw[cursor..t.start];
        if !before.trim().is_empty() {
            parts.push(json!({ "type": "text", "text": before.trim() }));
        }
        let (kind, mime, _data_url) = normalized_data_url(&t);
        if let Some(label) = media_label(kind) {
            parts.push(json!({
                "type": "text",
                "text": format!("[{label}: {}]", media_file_name(&t.name, "attachment"))
            }));
        }
        match kind {
            MediaKind::Image => parts.push(json!({
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": &mime,
                    "data": &t.b64,
                }
            })),
            MediaKind::Pdf => parts.push(json!({
                "type": "document",
                "source": {
                    "type": "base64",
                    "media_type": &mime,
                    "data": &t.b64,
                }
            })),
            // Messages has no native audio/video part: the caller's media
            // pipeline proxies them (or adds a note); anything that survives
            // to here is flagged so nothing is silently dropped.
            _ => parts.push(json!({
                "type": "text",
                "text": format!("[attachment {} ({}) cannot be sent natively to this API]", media_file_name(&t.name, "file"), &mime)
            })),
        }
        cursor = t.end;
    }
    let rest = &raw[cursor..];
    if !rest.trim().is_empty() {
        parts.push(json!({ "type": "text", "text": rest.trim() }));
    }
    if parts.is_empty() {
        json!(raw)
    } else {
        Value::Array(parts)
    }
}

/// Converts markdown inline data-URI attachments into Responses API input
/// content parts (`input_image`, `input_file`, `input_audio`) for user turns.
fn encode_responses_content(role: &str, raw: &str) -> Value {
    if role != "user" || !raw.contains("](data:") {
        return json!(raw);
    }
    let tokens = find_inline_media(raw);
    if tokens.is_empty() {
        return json!(raw);
    }
    let mut parts: Vec<Value> = Vec::new();
    let mut cursor = 0usize;
    for t in tokens {
        let before = &raw[cursor..t.start];
        if !before.trim().is_empty() {
            parts.push(json!({ "type": "input_text", "text": before.trim() }));
        }
        let (kind, _mime, data_url) = normalized_data_url(&t);
        if let Some(label) = media_label(kind) {
            parts.push(json!({
                "type": "input_text",
                "text": format!("[{label}: {}]", media_file_name(&t.name, "attachment"))
            }));
        }
        match kind {
            MediaKind::Image => parts.push(json!({
                "type": "input_image",
                "image_url": &data_url
            })),
            MediaKind::Pdf => parts.push(json!({
                "type": "input_file",
                "filename": media_file_name(&t.name, "document.pdf"),
                "file_data": &data_url
            })),
            // Responses API (Codex + OpenCode Responses) expects `audio_url`
            // with a base64 data URL (verified live on gpt-6.3-astra and
            // muse-ember-1.1; the Chat Completions `input_audio: {data,format}`
            // shape fails with Missing required parameter: audio_url on Codex
            // and drops MP3 on OpenCode Responses).
            MediaKind::Audio => parts.push(json!({
                "type": "input_audio",
                "audio_url": &data_url
            })),
            // Responses gateways with video input accept `input_video` with a data URL.
            MediaKind::Video => parts.push(json!({
                "type": "input_video",
                "video_url": &data_url
            })),
            MediaKind::Other => parts.push(json!({ "type": "input_text", "text": &raw[t.start..t.end] })),
        }
        cursor = t.end;
    }
    let rest = &raw[cursor..];
    if !rest.trim().is_empty() {
        parts.push(json!({ "type": "input_text", "text": rest.trim() }));
    }
    if parts.is_empty() {
        json!(raw)
    } else {
        Value::Array(parts)
    }
}

fn base64_encode(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn base64_decode(text: &str) -> Option<Vec<u8>> {
    base64::engine::general_purpose::STANDARD
        .decode(text.trim())
        .ok()
}

impl LlmClient {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn stream(&self, req: LlmRequest, tx: mpsc::Sender<LlmEvent>) -> Result<()> {
        if crate::cli_agents::is_cli_agent_provider(&req.provider_type) {
            return crate::cli_agents::stream_cli_agent_native(req, tx).await;
        }
        match req.api_type {
            WireApiType::Messages => self.stream_anthropic(req, tx).await,
            WireApiType::Responses => self.stream_responses(req, tx).await,
            WireApiType::ChatCompletions => self.stream_chat_completions(req, tx).await,
        }
    }

    fn resolve_endpoint(&self, req: &LlmRequest, default_base: &str, suffix: &str) -> String {
        let trimmed = req.base_url.as_deref().map(str::trim).filter(|s| !s.is_empty());
        if req.use_full_url {
            if let Some(full) = trimmed {
                return full.to_string();
            }
        }
        let base = trimmed.unwrap_or(default_base).trim_end_matches('/');
        if base.ends_with(suffix) {
            base.to_string()
        } else {
            format!("{base}{suffix}")
        }
    }

    fn apply_custom_headers(
        mut builder: reqwest::RequestBuilder,
        custom_headers: Option<&HashMap<String, String>>,
    ) -> reqwest::RequestBuilder {
        if let Some(map) = custom_headers {
            for (k, v) in map {
                let lower = k.trim().to_ascii_lowercase();
                if lower.is_empty() || lower == "authorization" || lower == "x-api-key" || lower == "content-type"
                {
                    continue;
                }
                builder = builder.header(k.trim(), v.as_str());
            }
        }
        builder
    }

    /// Default headers some first-party backends require (Copilot, Codex).
    fn apply_provider_default_headers(
        mut builder: reqwest::RequestBuilder,
        provider_type: &str,
    ) -> reqwest::RequestBuilder {
        match provider_type {
            "github_copilot" => {
                builder = builder
                    .header("Editor-Version", "vscode/1.99.3")
                    .header("Editor-Plugin-Version", "copilot-chat/0.26.7")
                    .header("Copilot-Integration-Id", "vscode-chat")
                    .header("X-Github-Api-Version", "2025-05-01")
                    .header("Openai-Intent", "conversation-panel")
                    .header("User-Agent", "GitHubCopilotChat/0.26.7");
            }
            "openai_codex" => {
                builder = builder
                    .header("originator", "codex_cli_rs")
                    .header("OpenAI-Beta", "responses=experimental")
                    .header("User-Agent", format!("codex_cli_rs/{}", codex_client_version()));
            }
            "opencode_zen" | "opencode_go" => {
                builder = builder
                    .header("User-Agent", format!("opencode/{}", env!("CARGO_PKG_VERSION")))
                    .header("x-opencode-client", "cli");
            }
            _ => {}
        }
        builder
    }

    /// OpenCode session affinity headers (matches OpenCode `session/model-request.ts`).
    fn apply_opencode_session_headers(
        mut builder: reqwest::RequestBuilder,
        provider_type: &str,
        session_key: Option<&str>,
    ) -> reqwest::RequestBuilder {
        if provider_type == "opencode_zen" || provider_type == "opencode_go" {
            if let Some(key) = session_key.map(str::trim).filter(|s| !s.is_empty()) {
                builder = builder
                    .header("x-opencode-session", key)
                    .header("x-opencode-session-id", key)
                    .header("x-session-affinity", key)
                    .header("X-Session-Id", key);
            }
        }
        builder
    }

    pub async fn test_live(&self, req: LlmRequest) -> Result<String> {
        let (tx, mut rx) = mpsc::channel::<LlmEvent>(64);
        let client = self.clone();
        let handle = tokio::spawn(async move { client.stream(req, tx).await });

        let mut reply = String::new();
        while let Some(ev) = rx.recv().await {
            match ev {
                LlmEvent::TextDelta { delta } => {
                    if reply.len() < 400 {
                        reply.push_str(&delta);
                    }
                }
                LlmEvent::Error { message } => {
                    let _ = handle.await;
                    return Err(anyhow!(message));
                }
                LlmEvent::Done { .. } => break,
                _ => {}
            }
        }
        match handle.await {
            Ok(Ok(())) => Ok(if reply.trim().is_empty() {
                "Connected (empty response)".to_string()
            } else {
                reply.trim().to_string()
            }),
            Ok(Err(e)) => Err(e),
            Err(e) => Err(anyhow!("task join error: {e}")),
        }
    }

    /// Non-streaming completion (collects text deltas) used for internal helper
    /// calls such as multimodal proxy descriptions. Tool calls are ignored.
    pub async fn complete_text(&self, req: LlmRequest) -> Result<String> {
        let (tx, mut rx) = mpsc::channel::<LlmEvent>(128);
        let client = self.clone();
        let handle = tokio::spawn(async move { client.stream(req, tx).await });
        let mut out = String::new();
        while let Some(ev) = rx.recv().await {
            match ev {
                LlmEvent::TextDelta { delta } => out.push_str(&delta),
                LlmEvent::Error { message } => {
                    let _ = handle.await;
                    return Err(anyhow!(message));
                }
                LlmEvent::Done { .. } => break,
                _ => {}
            }
        }
        match handle.await {
            Ok(Ok(())) => Ok(out),
            Ok(Err(e)) => Err(e),
            Err(e) => Err(anyhow!("complete request failed: {e}")),
        }
    }

    /// Generate an image through the configured image-generation backend.
    ///
    /// Only the OpenAI Codex transport can draw today: image generation is a
    /// hosted TOOL on the Responses API (`tools:[{type:'image_generation'}]`)
    /// and the PNG comes back as a base64 `image_generation_call` item.
    ///
    /// `on_progress` receives the backend's live milestones (accepted,
    /// generating, partial preview frames, completed) exactly like Cowork web
    /// so the chat card can show a moving percentage and the picture forming.
    pub async fn generate_image(
        &self,
        cfg: &ImageGenConfig,
        req: &ImageGenRequest,
        on_progress: Option<&(dyn Fn(ImageGenProgress) + Send + Sync)>,
    ) -> Result<GeneratedImage> {
        let prompt = req.prompt.trim();
        if prompt.is_empty() {
            return Err(anyhow!("an image prompt is required"));
        }
        if cfg.provider_type != "openai_codex" {
            return Err(anyhow!(
                "backend \"{}\" ({}) cannot draw images. Select an active OpenAI Codex backend with Image Gen Tool enabled as the Image Generation Proxy (or on this chat model).",
                cfg.name,
                cfg.provider_type
            ));
        }
        let base = cfg
            .base_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("https://chatgpt.com/backend-api/codex")
            .trim_end_matches('/');
        let url = if base.ends_with("/responses") {
            base.to_string()
        } else {
            format!("{base}/responses")
        };

        let mut content: Vec<Value> = vec![json!({ "type": "input_text", "text": prompt })];
        for r in req.references.iter().take(5) {
            let mime = if r.mime.trim().is_empty() { "image/png" } else { r.mime.trim() };
            content.push(json!({
                "type": "input_image",
                "image_url": format!("data:{mime};base64,{}", base64_encode(&r.bytes))
            }));
        }
        let mut tool = serde_json::Map::new();
        tool.insert("type".into(), json!("image_generation"));
        if let Some(size) = req.size.as_deref().filter(|s| !s.trim().is_empty()) {
            tool.insert("size".into(), json!(size.trim()));
        }
        if let Some(quality) = req.quality.as_deref().filter(|q| !q.trim().is_empty()) {
            tool.insert("quality".into(), json!(quality.trim()));
        }
        // Preview frames while drawing (0-3). Without this the stream only
        // reports milestones; with it the card shows the picture taking shape.
        tool.insert("partial_images".into(), json!(IMAGE_GEN_PARTIAL_IMAGES));
        let mut body = json!({
            "input": [{ "type": "message", "role": "user", "content": content }],
            "tools": [Value::Object(tool)],
            "tool_choice": "auto",
            "store": false,
            "stream": true,
        });
        if !cfg.model_id.trim().is_empty() {
            body["model"] = json!(cfg.model_id.trim());
        }

        let mut builder = self.http.post(&url);
        if cfg.provider_type == "openai_codex" {
            // Cowork web's Codex image transport shape: originator + plain
            // codex_cli_rs user agent, no OpenAI-Beta header. Keep this exact
            // for drawing because the image stream's preview frames
            // (partial_images) are sensitive to the caller shape.
            builder = builder
                .header("originator", "codex_cli_rs")
                .header("User-Agent", "codex_cli_rs/0.0.0");
        } else {
            builder = Self::apply_provider_default_headers(builder, &cfg.provider_type);
        }
        if !cfg.api_key.trim().is_empty() {
            builder = builder.bearer_auth(cfg.api_key.trim());
        }
        builder = builder.header("Accept", "text/event-stream");
        let timeout = cfg.timeout_ms.filter(|&v| v > 0).unwrap_or(180_000);
        builder = builder.timeout(std::time::Duration::from_millis(timeout));
        builder = Self::apply_custom_headers(builder, cfg.custom_headers.as_ref());

        let res = builder.json(&body).send().await?;
        if cfg.provider_type == "openai_codex" {
            record_codex_quota(&cfg.api_key, cfg.custom_headers.as_ref(), res.headers());
        }
        if !res.status().is_success() {
            let status = res.status();
            let err_txt = res.text().await.unwrap_or_default();
            return Err(anyhow!("image generation HTTP {status}: {err_txt}"));
        }
        let mut stream = res.bytes_stream();
        let mut buf: Vec<u8> = Vec::new();
        let mut found: Option<GeneratedImage> = None;
        let mut done = false;
        let report = |progress: ImageGenProgress| {
            if let Some(cb) = on_progress {
                cb(progress);
            }
        };
        while !done && found.is_none() {
            let next = stream.next().await;
            let eof = next.is_none();
            match next {
                Some(chunk) => buf.extend_from_slice(&chunk?),
                None if buf.is_empty() => break,
                None => buf.push(b'\n'),
            }
            while let Some(pos) = buf.iter().position(|b| *b == b'\n') {
                let line = String::from_utf8_lossy(&buf[..pos]).trim().to_owned();
                buf.drain(..=pos);
                let Some(data) = line.strip_prefix("data:").map(str::trim_start) else {
                    continue;
                };
                if data.is_empty() || data == "[DONE]" {
                    continue;
                }
                let Ok(v) = serde_json::from_str::<Value>(data) else {
                    continue;
                };
                let event = v["type"].as_str().unwrap_or("");
                if event == "response.failed" || event == "error" {
                    let msg = v
                        .pointer("/response/error/message")
                        .or_else(|| v.pointer("/error/message"))
                        .or_else(|| v.get("message"))
                        .and_then(Value::as_str)
                        .unwrap_or("image generation failed");
                    return Err(anyhow!(msg.to_string()));
                }
                // Milestone ramp (Cowork-web parity): the backend has no real
                // percentage, so accepted -> drawing -> preview frames -> done
                // map onto a coarse 0-100 ramp the UI smooths between reports.
                match event {
                    "response.created" | "response.in_progress" => report(ImageGenProgress {
                        stage: "in_progress",
                        percent: 8,
                        preview: None,
                        index: None,
                    }),
                    "response.image_generation_call.in_progress" => report(ImageGenProgress {
                        stage: "in_progress",
                        percent: 15,
                        preview: None,
                        index: None,
                    }),
                    "response.image_generation_call.generating" => report(ImageGenProgress {
                        stage: "generating",
                        percent: 25,
                        preview: None,
                        index: None,
                    }),
                    "response.image_generation_call.partial_image" => {
                        let index = v
                            .get("partial_image_index")
                            .and_then(Value::as_u64)
                            .unwrap_or(0) as u32;
                        let preview = v
                            .get("partial_image_b64")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                            .map(ToString::to_string);
                        // Frames are spread over 25-80 (same ramp as Cowork).
                        let percent = (25.0
                            + (55.0 * f64::from(index + 1))
                                / f64::from(IMAGE_GEN_PARTIAL_IMAGES))
                        .round()
                        .min(80.0) as u8;
                        report(ImageGenProgress {
                            stage: "partial",
                            percent,
                            preview,
                            index: Some(index),
                        });
                    }
                    "response.image_generation_call.completed" => report(ImageGenProgress {
                        stage: "completed",
                        percent: 90,
                        preview: None,
                        index: None,
                    }),
                    _ => {}
                }
                let mut candidates: Vec<&Value> = Vec::new();
                if event == "response.output_item.done" {
                    if let Some(item) = v.get("item") {
                        candidates.push(item);
                    }
                }
                if let Some(arr) = v.pointer("/response/output").and_then(Value::as_array) {
                    candidates.extend(arr.iter());
                }
                for item in candidates {
                    if item["type"] == "image_generation_call" {
                        if let Some(b64) = item["result"].as_str().filter(|s| !s.is_empty()) {
                            if let Some(bytes) = base64_decode(b64) {
                                found = Some(GeneratedImage {
                                    bytes,
                                    format: item["output_format"]
                                        .as_str()
                                        .unwrap_or("png")
                                        .to_ascii_lowercase(),
                                    size: item["size"].as_str().map(ToString::to_string),
                                    revised_prompt: item["revised_prompt"].as_str().map(ToString::to_string),
                                });
                                done = true;
                                break;
                            }
                        }
                    }
                }
                if event == "response.completed" {
                    done = true;
                }
            }
            if eof {
                break;
            }
        }
        found.ok_or_else(|| {
            anyhow!("the backend finished without returning an image (no image_generation_call item)")
        })
    }

    pub async fn discover_models(
        &self,
        provider_type: &str,
        base_url: Option<&str>,
        api_key: Option<&str>,
        custom_headers: Option<&HashMap<String, String>>,
    ) -> Result<Vec<String>> {
        if crate::cli_agents::is_cli_agent_provider(provider_type) {
            return Ok(crate::cli_agents::discover_cli_agent_models(provider_type)
                .await
                .into_iter()
                .map(|m| m.id)
                .collect());
        }
        let default_base = match provider_type {
            "opencode_zen" => "https://opencode.ai/inference/openai/v1",
            "opencode_go" => "https://opencode.ai/zen/go/v1",
            "anthropic" => "https://api.anthropic.com/v1",
            "gemini" => "https://generativelanguage.googleapis.com/v1beta/openai",
            "openrouter" => "https://openrouter.ai/api/v1",
            "vercel_ai_gateway" => "https://ai-gateway.vercel.sh/v1",
            _ => "https://api.openai.com/v1",
        };
        let base = base_url
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default_base)
            .trim_end_matches('/');
        let url = models_list_url(provider_type, base);

        let mut builder = self.http.get(&url).timeout(std::time::Duration::from_secs(15));
        builder = Self::apply_provider_default_headers(builder, provider_type);
        let key = api_key.map(str::trim).filter(|s| !s.is_empty());
        if provider_type == "anthropic" {
            if let Some(k) = key {
                builder = builder.header("anthropic-version", "2023-06-01");
                if k.starts_with("sk-ant-oat") {
                    builder = builder.bearer_auth(k).header("anthropic-beta", "oauth-2025-04-20");
                } else {
                    builder = builder.header("x-api-key", k);
                }
            }
        } else if let Some(k) = key {
            builder = builder.bearer_auth(k);
        } else if provider_type == "opencode_zen" {
            builder = builder.bearer_auth("public");
        }
        builder = Self::apply_custom_headers(builder, custom_headers);

        let res = builder.send().await?;
        if !res.status().is_success() {
            let status = res.status();
            let txt = res.text().await.unwrap_or_default();
            return Err(anyhow!("models discovery HTTP {status}: {txt}"));
        }
        let val: Value = res.json().await?;
        let mut models = Vec::new();
        if let Some(arr) = val.get("data").and_then(|x| x.as_array()) {
            for item in arr {
                if let Some(id) = item.get("id").or_else(|| item.get("slug")).and_then(|x| x.as_str()) {
                    models.push(id.to_string());
                }
            }
        } else if let Some(arr) = val.get("models").and_then(|x| x.as_array()) {
            for item in arr {
                if provider_type == "openai_codex" && !codex_model_listed(item) {
                    continue;
                }
                if let Some(id) = item
                    .get("id")
                    .or_else(|| item.get("slug"))
                    .or_else(|| item.get("name"))
                    .and_then(|x| x.as_str())
                {
                    models.push(id.to_string());
                }
            }
        }
        Ok(models)
    }

    pub async fn discover_models_detailed(
        &self,
        provider_type: &str,
        base_url: Option<&str>,
        api_key: Option<&str>,
        custom_headers: Option<&HashMap<String, String>>,
    ) -> Result<Vec<DiscoveredModel>> {
        if crate::cli_agents::is_cli_agent_provider(provider_type) {
            return Ok(crate::cli_agents::discover_cli_agent_models(provider_type).await);
        }
        let default_base = match provider_type {
            "opencode_zen" => "https://opencode.ai/inference/openai/v1",
            "opencode_go" => "https://opencode.ai/zen/go/v1",
            "anthropic" => "https://api.anthropic.com/v1",
            "gemini" => "https://generativelanguage.googleapis.com/v1beta/openai",
            "openrouter" => "https://openrouter.ai/api/v1",
            "vercel_ai_gateway" => "https://ai-gateway.vercel.sh/v1",
            _ => "https://api.openai.com/v1",
        };
        let base = base_url
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default_base)
            .trim_end_matches('/');
        let url = models_list_url(provider_type, base);

        let mut builder = self.http.get(&url).timeout(std::time::Duration::from_secs(15));
        builder = Self::apply_provider_default_headers(builder, provider_type);
        let key = api_key.map(str::trim).filter(|s| !s.is_empty());
        if provider_type == "anthropic" {
            if let Some(k) = key {
                builder = builder.header("anthropic-version", "2023-06-01");
                if k.starts_with("sk-ant-oat") {
                    builder = builder.bearer_auth(k).header("anthropic-beta", "oauth-2025-04-20");
                } else {
                    builder = builder.header("x-api-key", k);
                }
            }
        } else if let Some(k) = key {
            builder = builder.bearer_auth(k);
        } else if provider_type == "opencode_zen" {
            builder = builder.bearer_auth("public");
        }
        builder = Self::apply_custom_headers(builder, custom_headers);

        let res = builder.send().await?;
        if !res.status().is_success() {
            let status = res.status();
            let txt = res.text().await.unwrap_or_default();
            return Err(anyhow!("models discovery HTTP {status}: {txt}"));
        }
        let val: Value = res.json().await?;
        let raw_items: Vec<&Value> = if let Some(arr) = val.get("data").and_then(|x| x.as_array()) {
            arr.iter().collect()
        } else if let Some(arr) = val.get("models").and_then(|x| x.as_array()) {
            if provider_type == "openai_codex" {
                arr.iter().filter(|item| codex_model_listed(item)).collect()
            } else {
                arr.iter().collect()
            }
        } else {
            Vec::new()
        };

        let mut seen = std::collections::HashSet::new();
        let mut out = Vec::new();
        for item in raw_items {
            let Some(id_raw) = item
                .get("id")
                .or_else(|| item.get("slug"))
                .or_else(|| item.get("name"))
                .and_then(|x| x.as_str())
            else {
                continue;
            };
            let id = id_raw.trim();
            if id.is_empty() || !seen.insert(id.to_string()) {
                continue;
            }
            let profile = vcore_core::detect_model_profile(id);
            let info = vcore_core::find_provider_model(provider_type, id);
            let api_ctx = item
                .get("context_length")
                .or_else(|| item.get("context_window"))
                .or_else(|| item.get("max_context_window"))
                .or_else(|| item.get("input_token_limit"))
                .or_else(|| item.get("inputTokenLimit"))
                .or_else(|| item.get("top_provider").and_then(|tp| tp.get("context_length")))
                .and_then(|v| v.as_i64())
                .filter(|&n| n > 0);
            let api_max = item
                .get("max_output_tokens")
                .or_else(|| item.get("maxOutputTokens"))
                .or_else(|| item.get("max_completion_tokens"))
                .or_else(|| item.get("top_provider").and_then(|tp| tp.get("max_completion_tokens")))
                .and_then(|v| v.as_i64())
                .filter(|&n| n > 0);
            let list_of = |value: Option<&Value>| -> Option<Vec<String>> {
                value
                    .and_then(|m| m.as_array())
                    .map(|arr| arr.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
            };
            let api_input_modalities = list_of(
                item.get("architecture")
                    .and_then(|a| a.get("input_modalities"))
                    .or_else(|| item.get("input_modalities")),
            );
            let api_output_modalities = list_of(
                item.get("architecture")
                    .and_then(|a| a.get("output_modalities"))
                    .or_else(|| item.get("output_modalities")),
            );

            let (context_window, context_source) = if let Some(c) = api_ctx {
                (Some(c), "api".to_string())
            } else if let Some(c) = info.and_then(|i| i.context_window) {
                (Some(c), "catalog".to_string())
            } else if let Some(p) = profile {
                (Some(p.context_window), "catalog".to_string())
            } else {
                (None, "unknown".to_string())
            };

            let display_name = item
                .get("display_name")
                .or_else(|| item.get("displayName"))
                .or_else(|| item.get("name"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != id)
                .map(ToString::to_string)
                .or_else(|| {
                    info.and_then(|i| i.name.clone())
                        .filter(|n| !n.trim().is_empty() && n.trim() != id)
                });

            let max_tokens = api_max
                .or_else(|| info.and_then(|i| i.max_output))
                .or_else(|| profile.and_then(|p| p.max_tokens));
            // Capabilities: API metadata → bundled provider catalog → family profile.
            let has_input = |name: &str| -> bool {
                if let Some(list) = &api_input_modalities {
                    return list.iter().any(|x| x.eq_ignore_ascii_case(name));
                }
                if let Some(i) = info {
                    return i.input_modalities.iter().any(|x| x.eq_ignore_ascii_case(name));
                }
                false
            };
            let from_profile = |f: fn(&vcore_core::ModelProfile) -> bool| -> bool {
                api_input_modalities.is_none() && info.is_none() && profile.is_some_and(f)
            };
            let is_vision = has_input("image") || from_profile(|p| p.is_vision);
            let supports_pdf = has_input("pdf") || from_profile(|p| p.supports_pdf);
            let supports_audio = has_input("audio") || from_profile(|p| p.supports_audio);
            let supports_video = has_input("video") || from_profile(|p| p.supports_video);
            let supports_image_gen = provider_type == "openai_codex"
                || api_output_modalities
                    .as_ref()
                    .map(|list| list.iter().any(|x| x.eq_ignore_ascii_case("image")))
                    .or_else(|| {
                        info.map(|i| {
                            i.output_modalities
                                .iter()
                                .any(|x| x.eq_ignore_ascii_case("image"))
                        })
                    })
                    .unwrap_or_else(|| {
                        api_output_modalities.is_none()
                            && info.is_none()
                            && profile.is_some_and(|p| p.supports_image_gen)
                    });

            out.push(DiscoveredModel {
                id: id.to_string(),
                display_name,
                context_window,
                max_tokens,
                is_vision,
                supports_pdf,
                supports_audio,
                supports_video,
                supports_image_gen,
                context_source,
            });
        }
        out.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(out)
    }

    async fn stream_chat_completions(&self, req: LlmRequest, tx: mpsc::Sender<LlmEvent>) -> Result<()> {
        let default_base = match req.provider_type.as_str() {
            "opencode_zen" => "https://opencode.ai/inference/openai/v1",
            "opencode_go" => "https://opencode.ai/zen/go/v1",
            "gemini" => "https://generativelanguage.googleapis.com/v1beta/openai",
            "openrouter" => "https://openrouter.ai/api/v1",
            "vercel_ai_gateway" => "https://ai-gateway.vercel.sh/v1",
            _ => "https://api.openai.com/v1",
        };
        let url = self.resolve_endpoint(&req, default_base, "/chat/completions");

        let mut msgs = Vec::new();
        if !req.system_prompt.is_empty() {
            msgs.push(json!({ "role": "system", "content": req.system_prompt }));
        }
        for m in &req.messages {
            let content = encode_openai_content(&m.role, &m.content);
            let mut obj = json!({ "role": m.role, "content": content });
            if let Some(id) = &m.tool_call_id {
                obj["tool_call_id"] = json!(id);
            }
            if let Some(tcs) = &m.tool_calls {
                obj["tool_calls"] = json!(tcs
                    .iter()
                    .map(|tc| json!({
                        "id": tc.id,
                        "type": "function",
                        "function": { "name": tc.name, "arguments": tc.arguments.to_string() }
                    }))
                    .collect::<Vec<_>>());
            }
            msgs.push(obj);
        }

        let mut body = json!({
            "model": req.model_id,
            "messages": msgs,
            "stream": true,
            "stream_options": { "include_usage": true },
        });
        if !req.tools.is_empty() {
            body["tools"] = json!(req
                .tools
                .iter()
                .map(|t| json!({
                    "type": "function",
                    "function": { "name": t.name, "description": t.description, "parameters": t.parameters }
                }))
                .collect::<Vec<_>>());
        }
        if let Some(temp) = req.temperature {
            body["temperature"] = json!(temp);
        }
        if let Some(top_p) = req.top_p {
            body["top_p"] = json!(top_p);
        }
        if let Some(seed) = req.seed {
            body["seed"] = json!(seed);
        }
        if let Some(max_t) = req.max_tokens {
            body["max_tokens"] = json!(max_t);
        }
        if let Some(key) = &req.prompt_cache_key {
            body["prompt_cache_key"] = json!(key);
        }
        crate::profiles::apply(&req, &mut body);

        let mut builder = self.http.post(url);
        builder = Self::apply_provider_default_headers(builder, &req.provider_type);
        builder = Self::apply_opencode_session_headers(
            builder,
            &req.provider_type,
            req.prompt_cache_key.as_deref(),
        );
        let key_trimmed = req.api_key.trim();
        if !key_trimmed.is_empty() {
            builder = builder.bearer_auth(key_trimmed);
        } else if req.provider_type == "opencode_zen" {
            builder = builder.bearer_auth("public");
        }
        if let Some(ms) = req.timeout_ms.filter(|&v| v > 0) {
            builder = builder.timeout(std::time::Duration::from_millis(ms));
        }
        builder = Self::apply_custom_headers(builder, req.custom_headers.as_ref());

        let res = builder.json(&body).send().await?;

        if !res.status().is_success() {
            let status_obj = res.status();
            let retry_after = res
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);
            let retry_after_ms = parse_retry_after_ms(res.headers());
            let err_txt = res.text().await.unwrap_or_default();
            return Err(anyhow!(format_provider_http_error(
                "chat-completions",
                status_obj.as_u16(),
                &req.provider_type,
                &err_txt,
                retry_after.as_deref(),
                retry_after_ms,
            )));
        }

        let mut stream = res.bytes_stream();
        let mut buf = Vec::<u8>::new();
        let mut active_tool_ids: HashMap<u64, String> = HashMap::new();
        let mut finish_reason = String::new();

        loop {
            let next = stream.next().await;
            let eof = next.is_none();
            match next {
                Some(chunk) => buf.extend_from_slice(&chunk?),
                None if buf.is_empty() => break,
                None => buf.push(b'\n'),
            }
            while let Some(pos) = buf.iter().position(|b| *b == b'\n') {
                let line = String::from_utf8_lossy(&buf[..pos]).trim().to_owned();
                buf.drain(..=pos);
                for ev in parse_openai_sse_line(&line, &mut active_tool_ids) {
                    if let LlmEvent::Done { finish_reason: fr } = ev {
                        finish_reason = fr;
                        continue;
                    }
                    let _ = tx.send(ev).await;
                }
            }
            if eof {
                break;
            }
        }
        let final_reason = if finish_reason.is_empty() {
            if active_tool_ids.is_empty() { "stop" } else { "tool_calls" }.to_string()
        } else {
            finish_reason
        };
        if matches!(
            final_reason.as_str(),
            "network_error" | "network-error" | "malformed_response" | "malformed-response"
        ) {
            let _ = tx
                .send(LlmEvent::Error {
                    message: format!("Provider stream ended with finish_reason={final_reason}"),
                })
                .await;
            return Ok(());
        }
        let _ = tx
            .send(LlmEvent::Done {
                finish_reason: final_reason,
            })
            .await;
        Ok(())
    }

    async fn stream_responses(&self, req: LlmRequest, tx: mpsc::Sender<LlmEvent>) -> Result<()> {
        let default_base = if req.provider_type == "openai_codex" {
            "https://chatgpt.com/backend-api/codex"
        } else if req.provider_type == "opencode_zen" {
            "https://opencode.ai/inference/openai/v1"
        } else if req.provider_type == "opencode_go" {
            "https://opencode.ai/zen/go/v1"
        } else {
            "https://api.openai.com/v1"
        };
        let url = self.resolve_endpoint(&req, default_base, "/responses");

        let input = response_history(&req.messages);
        let mut body = json!({
            "model": req.model_id,
            "instructions": req.system_prompt,
            "input": input,
            "stream": true,
        });
        if !req.tools.is_empty() {
            body["tools"] = json!(req.tools.iter().map(|t| json!({
                "type":"function","name":t.name,"description":t.description,"parameters":t.parameters,"strict":false
            })).collect::<Vec<_>>());
        }
        if req.provider_type == "openai_codex" {
            // ChatGPT's Codex backend rejects requests that persist server-side state.
            body["store"] = json!(false);
        }
        crate::profiles::apply(&req, &mut body);

        let mut builder = self.http.post(url);
        builder = Self::apply_provider_default_headers(builder, &req.provider_type);
        builder = Self::apply_opencode_session_headers(
            builder,
            &req.provider_type,
            req.prompt_cache_key.as_deref(),
        );
        let key_trimmed = req.api_key.trim();
        if !key_trimmed.is_empty() {
            builder = builder.bearer_auth(key_trimmed);
        } else if req.provider_type == "opencode_zen" {
            builder = builder.bearer_auth("public");
        }
        if let Some(key) = &req.prompt_cache_key {
            builder = builder.header("session_id", key);
        }
        if let Some(ms) = req.timeout_ms.filter(|&v| v > 0) {
            builder = builder.timeout(std::time::Duration::from_millis(ms));
        }
        builder = Self::apply_custom_headers(builder, req.custom_headers.as_ref());

        let res = builder.json(&body).send().await?;
        if req.provider_type == "openai_codex" {
            record_codex_quota(&req.api_key, req.custom_headers.as_ref(), res.headers());
        }
        if !res.status().is_success() {
            let status = res.status();
            let retry_after = res
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);
            let retry_after_ms = parse_retry_after_ms(res.headers());
            let err_txt = res.text().await.unwrap_or_default();
            return Err(anyhow!(format_provider_http_error(
                "responses",
                status.as_u16(),
                &req.provider_type,
                &err_txt,
                retry_after.as_deref(),
                retry_after_ms,
            )));
        }

        let mut response_calls = std::collections::HashSet::new();
        let mut finish_reason = String::new();
        let mut stream = res.bytes_stream();
        let mut buf = Vec::<u8>::new();
        loop {
            let next = stream.next().await;
            let eof = next.is_none();
            match next {
                Some(chunk) => buf.extend_from_slice(&chunk?),
                None if buf.is_empty() => break,
                None => buf.push(b'\n'),
            }
            while let Some(pos) = buf.iter().position(|b| *b == b'\n') {
                let line = String::from_utf8_lossy(&buf[..pos]).trim().to_owned();
                buf.drain(..=pos);
                if let Some(data) = line.strip_prefix("data:").map(str::trim_start) {
                    if data == "[DONE]" {
                        continue;
                    }
                    if let Ok(v) = serde_json::from_str::<Value>(data) {
                        let event = v["type"].as_str().unwrap_or("");
                        if event == "response.failed" || event == "error" {
                            let msg = v
                                .pointer("/response/error/message")
                                .or_else(|| v.pointer("/error/message"))
                                .or_else(|| v.get("message"))
                                .and_then(Value::as_str)
                                .unwrap_or("Responses stream failed");
                            let _ = tx
                                .send(LlmEvent::Error {
                                    message: msg.to_string(),
                                })
                                .await;
                            return Ok(());
                        }
                        if event == "response.incomplete" {
                            let reason = v
                                .pointer("/response/incomplete_details/reason")
                                .and_then(Value::as_str)
                                .unwrap_or("");
                            finish_reason = if reason == "max_output_tokens" {
                                "length".to_string()
                            } else if reason == "content_filter" {
                                "content_filter".to_string()
                            } else {
                                "length".to_string()
                            };
                        }
                        if event == "response.output_item.done" || event == "response.completed" {
                            let items = std::iter::once(&v["item"]).chain(
                                v.pointer("/response/output")
                                    .and_then(Value::as_array)
                                    .into_iter()
                                    .flatten(),
                            );
                            for item in items {
                                if item["type"] != "function_call" {
                                    continue;
                                }
                                if let (Some(id), Some(name), Some(args)) = (
                                    item["call_id"].as_str(),
                                    item["name"].as_str(),
                                    item["arguments"].as_str(),
                                ) {
                                    if response_calls.insert(id.to_string()) {
                                        let _ = tx
                                            .send(LlmEvent::ToolCallStart {
                                                id: id.into(),
                                                name: name.into(),
                                            })
                                            .await;
                                        let _ = tx
                                            .send(LlmEvent::ToolCallDelta {
                                                id: id.into(),
                                                arguments_delta: args.into(),
                                            })
                                            .await;
                                    }
                                }
                            }
                            if event == "response.completed" && finish_reason.is_empty() {
                                finish_reason = if response_calls.is_empty() {
                                    "stop".into()
                                } else {
                                    "tool_calls".into()
                                };
                            }
                        }
                        if let Some(usage) = openai_usage(&v) {
                            let _ = tx.send(LlmEvent::Usage { usage }).await;
                        }
                        if event == "response.reasoning_summary_text.delta"
                            || event == "response.reasoning_text.delta"
                        {
                            if let Some(delta) = v.get("delta").and_then(|d| d.as_str()) {
                                let _ = tx
                                    .send(LlmEvent::ThinkingDelta {
                                        delta: delta.into(),
                                    })
                                    .await;
                            }
                        }
                        if event == "response.output_text.delta" {
                            if let Some(delta) = v.get("delta").and_then(|d| d.as_str()) {
                                let _ = tx.send(LlmEvent::TextDelta { delta: delta.into() }).await;
                            }
                        }
                    }
                }
            }
            if eof {
                break;
            }
        }
        let final_reason = if finish_reason.is_empty() {
            if response_calls.is_empty() { "stop" } else { "tool_calls" }.to_string()
        } else {
            finish_reason
        };
        let _ = tx
            .send(LlmEvent::Done {
                finish_reason: final_reason,
            })
            .await;
        Ok(())
    }

    async fn stream_anthropic(&self, req: LlmRequest, tx: mpsc::Sender<LlmEvent>) -> Result<()> {
        let default_base = if req.provider_type == "opencode_zen" {
            "https://opencode.ai/inference/anthropic/v1"
        } else if req.provider_type == "opencode_go" {
            "https://opencode.ai/zen/go/v1"
        } else {
            "https://api.anthropic.com/v1"
        };
        let url = self.resolve_endpoint(&req, default_base, "/messages");

        let msgs = anthropic_history(&req.messages);

        let api_key = req.api_key.trim();
        let is_oauth = api_key.starts_with("sk-ant-oat");
        let mut system_blocks: Vec<Value> = Vec::new();
        if is_oauth {
            system_blocks.push(json!({
                "type": "text",
                "text": "You are Claude Code, Anthropic's official CLI for Claude."
            }));
        }
        system_blocks.push(json!({
            "type": "text",
            "text": req.system_prompt,
            "cache_control": { "type": "ephemeral" }
        }));

        let mut body = json!({
            "model": req.model_id,
            "max_tokens": req.max_tokens.unwrap_or(8192),
            "system": system_blocks,
            "messages": msgs,
            "stream": true,
        });
        if !req.tools.is_empty() {
            // OpenCode Anthropic prompt-cache parity: place a cache breakpoint
            // on the last tool definition (breakpoint 2 of 4: system, tools, +
            // rolling last 2 user turns in `anthropic_history`).
            let last_idx = req.tools.len() - 1;
            body["tools"] = json!(req
                .tools
                .iter()
                .enumerate()
                .map(|(i, t)| {
                    let mut entry = json!({
                        "name": t.name,
                        "description": t.description,
                        "input_schema": t.parameters,
                    });
                    if i == last_idx {
                        entry["cache_control"] = json!({ "type": "ephemeral" });
                    }
                    entry
                })
                .collect::<Vec<_>>());
        }
        crate::profiles::apply(&req, &mut body);
        if let Some(temp) = req.temperature.filter(|_| body["thinking"]["type"] != "enabled") {
            body["temperature"] = json!(temp);
        }

        let mut builder = self.http.post(url).header("anthropic-version", "2023-06-01");
        builder = Self::apply_provider_default_headers(builder, &req.provider_type);
        builder = Self::apply_opencode_session_headers(
            builder,
            &req.provider_type,
            req.prompt_cache_key.as_deref(),
        );
        if is_oauth {
            builder = builder.bearer_auth(api_key).header(
                "anthropic-beta",
                "oauth-2025-04-20,interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14",
            );
        } else {
            builder = builder
                .header("x-api-key", if api_key.is_empty() { "public" } else { api_key })
                .header(
                    "anthropic-beta",
                    "interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14",
                );
        }
        if let Some(ms) = req.timeout_ms.filter(|&v| v > 0) {
            builder = builder.timeout(std::time::Duration::from_millis(ms));
        }
        builder = Self::apply_custom_headers(builder, req.custom_headers.as_ref());

        let res = builder.json(&body).send().await?;

        if !res.status().is_success() {
            let status = res.status();
            let retry_after = res
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);
            let retry_after_ms = parse_retry_after_ms(res.headers());
            let err_txt = res.text().await.unwrap_or_default();
            return Err(anyhow!(format_provider_http_error(
                "anthropic",
                status.as_u16(),
                &req.provider_type,
                &err_txt,
                retry_after.as_deref(),
                retry_after_ms,
            )));
        }

        let mut stream = res.bytes_stream();
        let mut buf = Vec::<u8>::new();
        let mut block_tool_ids: HashMap<u64, String> = HashMap::new();
        let mut metering = AnthropicMeter::default();

        loop {
            let next = stream.next().await;
            let eof = next.is_none();
            match next {
                Some(chunk) => buf.extend_from_slice(&chunk?),
                None if buf.is_empty() => break,
                None => buf.push(b'\n'),
            }
            while let Some(pos) = buf.iter().position(|b| *b == b'\n') {
                let line = String::from_utf8_lossy(&buf[..pos]).trim().to_owned();
                buf.drain(..=pos);
                for ev in metering.parse(&line, &mut block_tool_ids) {
                    let _ = tx.send(ev).await;
                }
            }
            if eof {
                break;
            }
        }
        let finish_reason = metering.normalized_finish_reason();
        let _ = tx.send(LlmEvent::Done { finish_reason }).await;
        Ok(())
    }
}

fn response_history(messages: &[crate::types::ChatMessage]) -> Vec<Value> {
    let mut input = vec![];
    for m in messages {
        if let Some(id) = &m.tool_call_id {
            input.push(json!({"type":"function_call_output","call_id":id,"output":m.content}));
            continue;
        }
        if !m.content.is_empty() {
            if m.role == "user" {
                input.push(json!({"role":m.role,"content":encode_responses_content(&m.role,&m.content)}));
            } else {
                input.push(json!({"role":m.role,"content":m.content}));
            }
        }
        for tc in m.tool_calls.iter().flatten() {
            input.push(json!({"type":"function_call","call_id":tc.id,"name":tc.name,"arguments":tc.arguments.to_string()}));
        }
    }
    input
}

fn anthropic_content_blocks(value: Value) -> Vec<Value> {
    match value {
        Value::Array(arr) => arr,
        Value::String(s) if !s.is_empty() => vec![json!({ "type": "text", "text": s })],
        _ => vec![],
    }
}

fn anthropic_history(messages: &[crate::types::ChatMessage]) -> Vec<Value> {
    let mut raw: Vec<(String, Vec<Value>)> = vec![];
    let mut results = vec![];
    for m in messages {
        if let Some(id) = &m.tool_call_id {
            results.push(json!({"type":"tool_result","tool_use_id":id,"content":m.content}));
            continue;
        }
        if !results.is_empty() {
            raw.push(("user".into(), std::mem::take(&mut results)));
        }
        if !matches!(m.role.as_str(), "user" | "assistant") {
            continue;
        }
        if m.role == "assistant" {
            let mut blocks = vec![];
            // Replay signed thinking / redacted_thinking blocks FIRST (Anthropic
            // extended-thinking requirement). Unsigned thinking blocks are skipped
            // so a failed/switched turn never triggers a 400.
            if let Some(tbs) = &m.thinking_blocks {
                for b in tbs {
                    match b.get("type").and_then(Value::as_str) {
                        Some("redacted_thinking") if b.get("data").is_some() => {
                            blocks.push(json!({
                                "type": "redacted_thinking",
                                "data": b["data"],
                            }));
                        }
                        Some("thinking") => {
                            let thinking = b.get("thinking").and_then(Value::as_str).unwrap_or("");
                            let signature = b.get("signature").and_then(Value::as_str).unwrap_or("");
                            if !thinking.is_empty() && !signature.is_empty() {
                                blocks.push(json!({
                                    "type": "thinking",
                                    "thinking": thinking,
                                    "signature": signature,
                                }));
                            }
                        }
                        _ => {}
                    }
                }
            }
            if !m.content.is_empty() {
                blocks.push(json!({"type":"text","text":m.content}));
            }
            if let Some(calls) = m.tool_calls.as_ref().filter(|c| !c.is_empty()) {
                for tc in calls {
                    blocks.push(json!({"type":"tool_use","id":tc.id,"name":tc.name,"input":tc.arguments}));
                }
            }
            if !blocks.is_empty() {
                raw.push(("assistant".into(), blocks));
            }
        } else {
            let blocks = anthropic_content_blocks(encode_anthropic_content(&m.role, &m.content));
            if !blocks.is_empty() {
                raw.push(("user".into(), blocks));
            }
        }
    }
    if !results.is_empty() {
        raw.push(("user".into(), results));
    }

    // Merge consecutive same-role messages (Anthropic requires strict alternation).
    let mut merged: Vec<(String, Vec<Value>)> = vec![];
    for (role, blocks) in raw {
        if let Some(last) = merged.last_mut() {
            if last.0 == role {
                last.1.extend(blocks);
                continue;
            }
        }
        merged.push((role, blocks));
    }
    if merged.first().is_some_and(|(r, _)| r != "user") {
        merged.insert(0, ("user".into(), vec![json!({"type":"text","text":"Hello."})]));
    }

    // OpenCode rolling prompt-cache parity: mark the last 2 user turns with
    // `cache_control: ephemeral` on their final cacheable block (breakpoints 3 & 4
    // alongside system + tools) so multi-step tool loops reuse the KV prefix.
    let user_indices: Vec<usize> = merged
        .iter()
        .enumerate()
        .filter(|(_, (r, b))| r == "user" && !b.is_empty())
        .map(|(i, _)| i)
        .collect();
    for &ui in user_indices.iter().rev().take(2) {
        if let Some(last_block) = merged[ui].1.last_mut() {
            if let Some(obj) = last_block.as_object_mut() {
                obj.insert("cache_control".into(), json!({ "type": "ephemeral" }));
            }
        }
    }

    merged
        .into_iter()
        .map(|(role, content)| json!({ "role": role, "content": content }))
        .collect()
}

fn openai_usage(event: &Value) -> Option<UsageStats> {
    let u = event.pointer("/response/usage").or_else(|| event.get("usage"))?;
    let count = |paths: &[&str]| paths.iter().find_map(|p| u.pointer(p)?.as_u64()).unwrap_or(0);
    let input = count(&["/prompt_tokens", "/input_tokens"]);
    let output = count(&["/completion_tokens", "/output_tokens"]);
    if input == 0 && output == 0 {
        return None;
    }
    Some(UsageStats {
        input_tokens: input,
        output_tokens: output,
        reasoning_tokens: count(&[
            "/completion_tokens_details/reasoning_tokens",
            "/output_tokens_details/reasoning_tokens",
            "/reasoning_tokens",
        ]),
        cached_read_tokens: count(&[
            "/prompt_tokens_details/cached_tokens",
            "/input_tokens_details/cached_tokens",
            "/prompt_cache_hit_tokens",
            "/cached_tokens",
        ]),
        cached_write_tokens: count(&["/cache_creation_input_tokens"]),
    })
}

pub fn parse_openai_sse_line(line: &str, active_tool_ids: &mut HashMap<u64, String>) -> Vec<LlmEvent> {
    let mut out = Vec::new();
    let Some(data) = line.strip_prefix("data:").map(str::trim_start) else {
        return out;
    };
    if data == "[DONE]" {
        return out;
    }
    let Ok(val) = serde_json::from_str::<Value>(data) else {
        return out;
    };

    if let Some(usage) = openai_usage(&val) {
        out.push(LlmEvent::Usage { usage });
    }

    if let Some(err_msg) = val
        .pointer("/error/message")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
    {
        out.push(LlmEvent::Error {
            message: err_msg.to_string(),
        });
        return out;
    }

    if let Some(choice) = val.pointer("/choices/0") {
        if let Some(delta) = choice.get("delta") {
            if let Some(txt) = delta.get("content").and_then(|x| x.as_str()) {
                if !txt.is_empty() {
                    out.push(LlmEvent::TextDelta { delta: txt.into() });
                }
            }
            if let Some(reasoning) = delta
                .get("reasoning_content")
                .or_else(|| delta.get("reasoning"))
                .and_then(|x| x.as_str())
            {
                if !reasoning.is_empty() {
                    out.push(LlmEvent::ThinkingDelta {
                        delta: reasoning.into(),
                    });
                }
            }
            if let Some(tcs) = delta.get("tool_calls").and_then(|x| x.as_array()) {
                for tc in tcs {
                    let idx = tc.get("index").and_then(|x| x.as_u64()).unwrap_or(0);
                    if let Some(id) = tc.get("id").and_then(|x| x.as_str()) {
                        active_tool_ids.insert(idx, id.to_string());
                        let name = tc
                            .pointer("/function/name")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .to_string();
                        out.push(LlmEvent::ToolCallStart {
                            id: id.to_string(),
                            name,
                        });
                    }
                    if let Some(args) = tc.pointer("/function/arguments").and_then(|x| x.as_str()) {
                        if let Some(id) = active_tool_ids.get(&idx) {
                            out.push(LlmEvent::ToolCallDelta {
                                id: id.clone(),
                                arguments_delta: args.to_string(),
                            });
                        }
                    }
                }
            }
        }
        if let Some(fr) = choice
            .get("finish_reason")
            .and_then(|x| x.as_str())
            .filter(|s| !s.is_empty())
        {
            let normalized = match fr {
                "max_tokens" => "length",
                other => other,
            };
            out.push(LlmEvent::Done {
                finish_reason: normalized.to_string(),
            });
        }
    }
    out
}

pub fn parse_anthropic_sse_line(line: &str, block_tool_ids: &mut HashMap<u64, String>) -> Vec<LlmEvent> {
    AnthropicMeter::default().parse(line, block_tool_ids)
}

#[derive(Default)]
struct AnthropicThinkingBuf {
    thinking: String,
    signature: String,
}

#[derive(Default)]
struct AnthropicMeter {
    fresh: u64,
    usage: UsageStats,
    stop_reason: Option<String>,
    thinking_blocks: HashMap<u64, AnthropicThinkingBuf>,
}

impl AnthropicMeter {
    fn normalized_finish_reason(&self) -> String {
        match self.stop_reason.as_deref() {
            Some("max_tokens") => "length".into(),
            Some("tool_use") => "tool_calls".into(),
            Some("refusal") => "content_filter".into(),
            Some("end_turn") | Some("stop_sequence") | None => "stop".into(),
            Some(other) => other.to_string(),
        }
    }

    fn parse(&mut self, line: &str, block_tool_ids: &mut HashMap<u64, String>) -> Vec<LlmEvent> {
        let mut out = Vec::new();
        let Some(data) = line.strip_prefix("data:").map(str::trim_start) else {
            return out;
        };
        let Ok(val) = serde_json::from_str::<Value>(data) else {
            return out;
        };
        let kind = val.get("type").and_then(|x| x.as_str()).unwrap_or("");
        match kind {
            "error" => {
                let msg = val
                    .pointer("/error/message")
                    .or_else(|| val.get("message"))
                    .and_then(|x| x.as_str())
                    .unwrap_or("Anthropic stream error");
                let err_type = val
                    .pointer("/error/type")
                    .and_then(|x| x.as_str())
                    .unwrap_or("");
                let full = if err_type.is_empty() {
                    msg.to_string()
                } else {
                    format!("{err_type}: {msg}")
                };
                out.push(LlmEvent::Error { message: full });
            }
            "content_block_start" => {
                let idx = val.get("index").and_then(|x| x.as_u64()).unwrap_or(0);
                match val.pointer("/content_block/type").and_then(|x| x.as_str()) {
                    Some("tool_use") => {
                        let id = val
                            .pointer("/content_block/id")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .to_string();
                        let name = val
                            .pointer("/content_block/name")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .to_string();
                        block_tool_ids.insert(idx, id.clone());
                        out.push(LlmEvent::ToolCallStart { id, name });
                    }
                    Some("thinking") => {
                        self.thinking_blocks.insert(idx, AnthropicThinkingBuf::default());
                    }
                    Some("redacted_thinking") => {
                        if let Some(redacted) = val.pointer("/content_block/data") {
                            out.push(LlmEvent::ThinkingBlock {
                                block: json!({
                                    "type": "redacted_thinking",
                                    "data": redacted,
                                }),
                            });
                        }
                    }
                    _ => {}
                }
            }
            "content_block_delta" => {
                let idx = val.get("index").and_then(|x| x.as_u64()).unwrap_or(0);
                match val.pointer("/delta/type").and_then(|x| x.as_str()) {
                    Some("text_delta") => {
                        if let Some(t) = val.pointer("/delta/text").and_then(|x| x.as_str()) {
                            out.push(LlmEvent::TextDelta { delta: t.into() });
                        }
                    }
                    Some("thinking_delta") => {
                        if let Some(t) = val.pointer("/delta/thinking").and_then(|x| x.as_str()) {
                            if let Some(tb) = self.thinking_blocks.get_mut(&idx) {
                                tb.thinking.push_str(t);
                            }
                            out.push(LlmEvent::ThinkingDelta { delta: t.into() });
                        }
                    }
                    Some("signature_delta") => {
                        if let Some(sig) = val.pointer("/delta/signature").and_then(|x| x.as_str()) {
                            if let Some(tb) = self.thinking_blocks.get_mut(&idx) {
                                tb.signature.push_str(sig);
                            }
                        }
                    }
                    Some("input_json_delta") => {
                        if let (Some(id), Some(partial)) = (
                            block_tool_ids.get(&idx),
                            val.pointer("/delta/partial_json").and_then(|x| x.as_str()),
                        ) {
                            out.push(LlmEvent::ToolCallDelta {
                                id: id.clone(),
                                arguments_delta: partial.into(),
                            });
                        }
                    }
                    _ => {}
                }
            }
            "content_block_stop" => {
                let idx = val.get("index").and_then(|x| x.as_u64()).unwrap_or(0);
                if let Some(tb) = self.thinking_blocks.remove(&idx) {
                    if !tb.thinking.is_empty() && !tb.signature.is_empty() {
                        out.push(LlmEvent::ThinkingBlock {
                            block: json!({
                                "type": "thinking",
                                "thinking": tb.thinking,
                                "signature": tb.signature,
                            }),
                        });
                    }
                }
            }
            "message_start" | "message_delta" => {
                if let Some(sr) = val
                    .pointer("/delta/stop_reason")
                    .and_then(|x| x.as_str())
                    .filter(|s| !s.is_empty())
                {
                    self.stop_reason = Some(sr.to_string());
                }
                if let Some(u) = val.pointer("/message/usage").or_else(|| val.get("usage")) {
                    let update = |k: &str, old| u.get(k).and_then(Value::as_u64).unwrap_or(old);
                    let usage = &mut self.usage;
                    self.fresh = update("input_tokens", self.fresh);
                    usage.cached_read_tokens = update("cache_read_input_tokens", usage.cached_read_tokens);
                    usage.cached_write_tokens = update("cache_creation_input_tokens", usage.cached_write_tokens);
                    usage.input_tokens = self.fresh + usage.cached_read_tokens + usage.cached_write_tokens;
                    usage.output_tokens = update("output_tokens", usage.output_tokens);
                    if usage.input_tokens > 0 || usage.output_tokens > 0 {
                        out.push(LlmEvent::Usage { usage: usage.clone() });
                    }
                }
            }
            _ => {}
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_history_pairs_tools_with_results() {
        use crate::types::{ChatMessage, ToolCallRef};
        let messages = vec![
            ChatMessage::user("hi"),
            ChatMessage::assistant(
                "",
                Some(vec![ToolCallRef {
                    id: "abc".into(),
                    name: "terminal_read".into(),
                    arguments: json!({}),
                }]),
                Some(vec![json!({
                    "type": "thinking",
                    "thinking": "let me check",
                    "signature": "sig-123"
                })]),
            ),
            ChatMessage::tool("abc", "result"),
        ];
        let a = anthropic_history(&messages);
        assert_eq!(a[0]["role"], "user");
        assert_eq!(a[0]["content"][0]["cache_control"]["type"], "ephemeral");
        assert_eq!(a[1]["content"][0]["type"], "thinking");
        assert_eq!(a[1]["content"][0]["signature"], "sig-123");
        assert_eq!(a[1]["content"][1]["type"], "tool_use");
        assert_eq!(a[2]["content"][0]["tool_use_id"], "abc");
        assert_eq!(a[2]["content"][0]["cache_control"]["type"], "ephemeral");
        let r = response_history(&messages[1..]);
        assert_eq!(r[0]["type"], "function_call");
        assert_eq!(r[1]["output"], "result");
    }

    #[test]
    fn anthropic_meter_tracks_signature_and_stop_reason() {
        let mut ids = HashMap::new();
        let mut meter = AnthropicMeter::default();
        meter.parse(r#"data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking"}}"#, &mut ids);
        meter.parse(r#"data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"step 1"}}"#, &mut ids);
        meter.parse(r#"data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig-abc"}}"#, &mut ids);
        let evs = meter.parse(r#"data: {"type":"content_block_stop","index":0}"#, &mut ids);
        assert!(matches!(&evs[0], LlmEvent::ThinkingBlock { block } if block["signature"] == "sig-abc"));
        meter.parse(r#"data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":50}}"#, &mut ids);
        assert_eq!(meter.normalized_finish_reason(), "length");
    }

    #[test]
    fn classifies_errors_and_retry_after() {
        use crate::types::{classify_llm_error, LlmErrorKind};
        assert_eq!(
            classify_llm_error("anthropic HTTP 429: rate limit [retry-after-ms=4500]"),
            LlmErrorKind::RateLimit { retry_after_ms: Some(4500) }
        );
        assert_eq!(
            classify_llm_error("chat-completions HTTP 400: prompt is too long: 210000 tokens"),
            LlmErrorKind::ContextOverflow
        );
        assert_eq!(
            classify_llm_error("anthropic HTTP 401: invalid_api_key"),
            LlmErrorKind::AuthOrPermanent
        );
        assert_eq!(
            classify_llm_error("responses HTTP 503: overloaded_error"),
            LlmErrorKind::Overload { retry_after_ms: None }
        );
    }

    #[test]
    fn meter_handles_empty_chunks_cache_and_split_usage() {
        let mut ids = HashMap::new();
        assert!(parse_openai_sse_line(r#"data:{"usage":null,"choices":[]}"#, &mut ids).is_empty());
        let events = parse_openai_sse_line(
            r#"data:{"usage":{"prompt_tokens":104,"prompt_cache_hit_tokens":100,"completion_tokens":7},"choices":[]}"#,
            &mut ids,
        );
        assert!(
            matches!(&events[0], LlmEvent::Usage { usage } if usage.input_tokens == 104 && usage.cached_read_tokens == 100)
        );
        let usage = openai_usage(&serde_json::json!({"response":{"usage":{"input_tokens":300,"output_tokens":11,"output_tokens_details":{"reasoning_tokens":9}}}})).unwrap();
        assert_eq!(
            (usage.input_tokens, usage.output_tokens, usage.reasoning_tokens),
            (300, 11, 9)
        );
        let mut meter = AnthropicMeter::default();
        meter.parse(r#"data: {"type":"message_start","message":{"usage":{"input_tokens":2,"cache_read_input_tokens":90,"cache_creation_input_tokens":8}}}"#, &mut ids);
        let events = meter.parse(
            r#"data: {"type":"message_delta","usage":{"output_tokens":13}}"#,
            &mut ids,
        );
        assert!(
            matches!(&events[0], LlmEvent::Usage { usage } if usage.input_tokens == 100 && usage.output_tokens == 13)
        );
    }

    #[test]
    fn parses_openai_text_and_tool_sse() {
        let mut map = HashMap::new();
        let evs = parse_openai_sse_line(r#"data: {"choices":[{"delta":{"content":"Hello"}}]}"#, &mut map);
        assert!(matches!(&evs[0], LlmEvent::TextDelta { delta } if delta == "Hello"));

        let evs2 = parse_openai_sse_line(
            r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_file","arguments":"{\"path\":"}}]}}]}"#,
            &mut map,
        );
        assert!(matches!(&evs2[0], LlmEvent::ToolCallStart { id, name } if id == "call_1" && name == "read_file"));
        assert!(matches!(&evs2[1], LlmEvent::ToolCallDelta { id, .. } if id == "call_1"));
    }

    #[test]
    fn parses_anthropic_thinking_and_text_sse() {
        let mut map = HashMap::new();
        let ev1 = parse_anthropic_sse_line(
            r#"data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Checking..."}}"#,
            &mut map,
        );
        assert!(matches!(&ev1[0], LlmEvent::ThinkingDelta { delta } if delta == "Checking..."));

        let ev2 = parse_anthropic_sse_line(
            r#"data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Done"}}"#,
            &mut map,
        );
        assert!(matches!(&ev2[0], LlmEvent::TextDelta { delta } if delta == "Done"));
    }

    #[test]
    fn multimodal_attachments_become_native_parts() {
        let raw = "look ![shot](data:image/png;base64,AAAA)![doc](data:application/pdf;base64,BBBB)![clip](data:audio/mpeg;base64,CCCC)";
        let chat = encode_openai_content("user", raw);
        let parts = chat.as_array().unwrap();
        assert_eq!(parts[0]["type"], "text");
        assert_eq!(parts[0]["text"], "look");
        assert_eq!(parts[1]["text"], "[Image: shot]");
        assert_eq!(parts[2]["type"], "image_url");
        assert_eq!(parts[2]["image_url"]["url"], "data:image/png;base64,AAAA");
        assert_eq!(parts[3]["text"], "[PDF: doc]");
        assert_eq!(parts[4]["type"], "file");
        assert_eq!(parts[4]["file"]["filename"], "doc");
        assert_eq!(parts[4]["file"]["file_data"], "data:application/pdf;base64,BBBB");
        assert_eq!(parts[5]["text"], "[Audio: clip]");
        assert_eq!(parts[6]["type"], "input_audio");
        assert_eq!(parts[6]["input_audio"]["format"], "mp3");
        assert_eq!(parts[6]["input_audio"]["data"], "CCCC");

        let anth = encode_anthropic_content("user", raw);
        assert_eq!(anth[1]["text"], "[Image: shot]");
        assert_eq!(anth[2]["type"], "image");
        assert_eq!(anth[2]["source"]["media_type"], "image/png");
        assert_eq!(anth[2]["source"]["data"], "AAAA");
        assert_eq!(anth[3]["text"], "[PDF: doc]");
        assert_eq!(anth[4]["type"], "document");
        assert_eq!(anth[4]["source"]["media_type"], "application/pdf");
        // Messages has no native audio part: it stays a text note for the caller.
        assert_eq!(anth[5]["text"], "[Audio: clip]");
        assert_eq!(anth[6]["type"], "text");

        let resp = encode_responses_content("user", raw);
        assert_eq!(resp[1]["text"], "[Image: shot]");
        assert_eq!(resp[2]["type"], "input_image");
        assert_eq!(resp[2]["image_url"], "data:image/png;base64,AAAA");
        assert_eq!(resp[3]["text"], "[PDF: doc]");
        assert_eq!(resp[4]["type"], "input_file");
        assert_eq!(resp[4]["file_data"], "data:application/pdf;base64,BBBB");
        assert_eq!(resp[5]["text"], "[Audio: clip]");
        assert_eq!(resp[6]["type"], "input_audio");
        assert_eq!(resp[6]["audio_url"], "data:audio/mpeg;base64,CCCC");

        // Generic application/octet-stream falls back to filename extension so
        // Responses receives valid audio_url / video_url data URIs.
        let octet = "![voice.mp3](data:application/octet-stream;base64,DDDD)![demo.mp4](data:application/octet-stream;base64,EEEE)";
        let octet_resp = encode_responses_content("user", octet);
        assert_eq!(octet_resp[1]["type"], "input_audio");
        assert_eq!(octet_resp[1]["audio_url"], "data:audio/mpeg;base64,DDDD");
        assert_eq!(octet_resp[3]["type"], "input_video");
        assert_eq!(octet_resp[3]["video_url"], "data:video/mp4;base64,EEEE");

        // Non-user roles stay plain strings; plain text stays plain.
        assert_eq!(encode_openai_content("assistant", raw), json!(raw));
        assert_eq!(encode_openai_content("user", "no media"), json!("no media"));
        let history = response_history(&[crate::types::ChatMessage::user(raw)]);
        assert_eq!(history[0]["content"][2]["type"], "input_image");
    }

    #[test]
    fn humanizes_free_usage_limit_error() {
        let body =
            r#"{"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached."}}"#;
        let msg = format_provider_http_error("chat-completions", 429, "opencode_zen", body, Some("3807"), Some(3_807_000));
        assert!(msg.contains("OpenCode Zen free usage limit reached"));
        assert!(msg.contains("~64 min"));
        assert!(msg.contains("API key"));
        let missing = format_provider_http_error(
            "chat-completions",
            400,
            "opencode_go",
            r#"{"type":"error","error":{"type":"MissingSessionID"}}"#,
            None,
            None,
        );
        assert!(missing.contains("x-opencode-session"));
    }

    #[tokio::test]
    async fn codex_image_gen_requests_partials_and_reports_progress() {
        use std::sync::{Arc, Mutex};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let captured: Arc<Mutex<Value>> = Arc::new(Mutex::new(Value::Null));
        let cap = captured.clone();
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 65536];
            let mut req = String::new();
            loop {
                let n = sock.read(&mut buf).await.unwrap();
                if n == 0 {
                    break;
                }
                req.push_str(&String::from_utf8_lossy(&buf[..n]));
                if let Some(pos) = req.find("\r\n\r\n") {
                    let len = req[..pos]
                        .lines()
                        .find_map(|l| {
                            l.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .and_then(|v| v.trim().parse::<usize>().ok())
                        })
                        .unwrap_or(0);
                    if req.len() >= pos + 4 + len {
                        break;
                    }
                }
            }
            let body_start = req.find("\r\n\r\n").unwrap() + 4;
            if let Ok(v) = serde_json::from_str::<Value>(&req[body_start..]) {
                *cap.lock().unwrap() = v;
            }
            let result_b64 = base64_encode(&[1u8, 2, 3, 4]);
            let frames = vec![
                r#"data:{"type":"response.created"}"#.to_string(),
                r#"data:{"type":"response.image_generation_call.in_progress"}"#.to_string(),
                r#"data:{"type":"response.image_generation_call.generating"}"#.to_string(),
                r#"data:{"type":"response.image_generation_call.partial_image","partial_image_index":0,"partial_image_b64":"AAAA"}"#.to_string(),
                r#"data:{"type":"response.image_generation_call.partial_image","partial_image_index":1,"partial_image_b64":"BBBB"}"#.to_string(),
                r#"data:{"type":"response.image_generation_call.completed"}"#.to_string(),
                format!(
                    r#"data:{{"type":"response.output_item.done","item":{{"type":"image_generation_call","result":"{result_b64}","output_format":"png","size":"1024x1024"}}}}"#
                ),
            ];
            let mut payload = String::new();
            for f in frames {
                payload.push_str(&f);
                payload.push_str("\n\n");
            }
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                payload.len(),
                payload
            );
            let _ = sock.write_all(resp.as_bytes()).await;
            let _ = sock.shutdown().await;
        });

        let progress: Arc<Mutex<Vec<ImageGenProgress>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = progress.clone();
        let cfg = ImageGenConfig {
            id: "c".into(),
            name: "Codex".into(),
            provider_type: "openai_codex".into(),
            base_url: Some(format!("http://{addr}")),
            api_key: "token".into(),
            model_id: "gpt-6-luna".into(),
            custom_headers: None,
            timeout_ms: Some(5000),
        };
        let client = LlmClient::new();
        let img = client
            .generate_image(
                &cfg,
                &ImageGenRequest {
                    prompt: "a red dot".into(),
                    size: Some("1024x1024".into()),
                    quality: Some("low".into()),
                    references: vec![],
                },
                Some(&|p: ImageGenProgress| sink.lock().unwrap().push(p)),
            )
            .await
            .unwrap();
        assert_eq!(img.bytes, vec![1, 2, 3, 4]);

        let body = captured.lock().unwrap().clone();
        assert_eq!(body["tools"][0]["partial_images"], 2, "body: {body}");
        assert_eq!(body["tools"][0]["size"], "1024x1024");

        let stages: Vec<(String, u8, Option<String>, Option<u32>)> = progress
            .lock()
            .unwrap()
            .iter()
            .map(|p| (p.stage.to_string(), p.percent, p.preview.clone(), p.index))
            .collect();
        assert_eq!(stages[0].0, "in_progress");
        assert_eq!(stages[0].1, 8);
        assert!(stages.iter().any(|s| s.0 == "in_progress" && s.1 == 15));
        assert!(stages.iter().any(|s| s.0 == "generating" && s.1 == 25));
        assert!(stages
            .iter()
            .any(|s| s.0 == "partial" && s.1 == 53 && s.2.as_deref() == Some("AAAA") && s.3 == Some(0)));
        assert!(stages
            .iter()
            .any(|s| s.0 == "partial" && s.1 == 80 && s.2.as_deref() == Some("BBBB") && s.3 == Some(1)));
        assert!(stages.iter().any(|s| s.0 == "completed" && s.1 == 90));
        server.await.unwrap();
    }
}
