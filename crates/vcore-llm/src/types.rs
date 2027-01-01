use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::media::MediaKind;

/// Per-backend modality capability flags (AI Backend setup checkboxes).
///
/// A flag is the gate for one media kind on the chat backend:
/// - unchecked: attachments of that kind are NOT delivered (the model gets an
///   explicit note instead of the content);
/// - checked without a proxy: attachments travel natively as content parts;
/// - checked with a proxy: the proxy backend turns them into text first.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaCaps {
    #[serde(default)]
    pub vision: bool,
    #[serde(default)]
    pub pdf: bool,
    #[serde(default)]
    pub audio: bool,
    #[serde(default)]
    pub video: bool,
}

impl MediaCaps {
    pub fn enabled(&self, kind: MediaKind) -> bool {
        match kind {
            MediaKind::Image => self.vision,
            MediaKind::Pdf => self.pdf,
            MediaKind::Audio => self.audio,
            MediaKind::Video => self.video,
            MediaKind::Other => false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WireApiType {
    ChatCompletions,
    Responses,
    Messages,
}

impl WireApiType {
    pub fn from_str_lossy(s: &str) -> Self {
        match s {
            "responses" => Self::Responses,
            "messages" => Self::Messages,
            _ => Self::ChatCompletions,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallRef {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub role: String, // system | user | assistant | tool
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Vec<ToolCallRef>>,
    /// Anthropic extended-thinking / redacted_thinking blocks (with signature)
    /// preserved for verbatim round-trip on continued tool turns.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_blocks: Option<Vec<Value>>,
}

impl ChatMessage {
    pub fn user(content: impl Into<String>) -> Self {
        Self {
            role: "user".into(),
            content: content.into(),
            tool_call_id: None,
            tool_calls: None,
            thinking_blocks: None,
        }
    }

    pub fn assistant(
        content: impl Into<String>,
        tool_calls: Option<Vec<ToolCallRef>>,
        thinking_blocks: Option<Vec<Value>>,
    ) -> Self {
        Self {
            role: "assistant".into(),
            content: content.into(),
            tool_call_id: None,
            tool_calls,
            thinking_blocks,
        }
    }

    pub fn tool(tool_call_id: impl Into<String>, content: impl Into<String>) -> Self {
        Self {
            role: "tool".into(),
            content: content.into(),
            tool_call_id: Some(tool_call_id.into()),
            tool_calls: None,
            thinking_blocks: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDefinition {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

pub use vcore_core::{ModelProfile, ThinkingProfile};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredModel {
    pub id: String,
    pub display_name: Option<String>,
    pub context_window: Option<i64>,
    pub max_tokens: Option<i64>,
    pub is_vision: bool,
    pub supports_pdf: bool,
    pub supports_audio: bool,
    pub supports_video: bool,
    pub supports_image_gen: bool,
    /// `"api"` if provided by `/models`, `"catalog"` if matched from the
    /// bundled provider/model catalog, or `"unknown"`.
    pub context_source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmRequest {
    pub provider_type: String,
    pub api_type: WireApiType,
    pub base_url: Option<String>,
    #[serde(default)]
    pub use_full_url: bool,
    pub api_key: String,
    pub model_id: String,
    pub system_prompt: String,
    pub messages: Vec<ChatMessage>,
    pub tools: Vec<ToolDefinition>,
    pub thinking_level: Option<String>,
    pub thinking_profile: Option<String>,
    pub max_tokens: Option<u32>,
    pub temperature: Option<f32>,
    #[serde(default)]
    pub top_p: Option<f32>,
    #[serde(default)]
    pub seed: Option<i64>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub custom_headers: Option<std::collections::HashMap<String, String>>,
    pub prompt_cache_key: Option<String>,
}

/// One backend that can draw an image (OpenAI Codex `image_generation` tool).
#[derive(Debug, Clone)]
pub struct ImageGenConfig {
    pub id: String,
    pub name: String,
    pub provider_type: String,
    pub base_url: Option<String>,
    pub api_key: String,
    pub model_id: String,
    pub custom_headers: Option<std::collections::HashMap<String, String>>,
    pub timeout_ms: Option<u64>,
}

/// One reference image passed to the drawing model as real pixels.
#[derive(Debug, Clone)]
pub struct ImageReference {
    pub bytes: Vec<u8>,
    pub mime: String,
}

#[derive(Debug, Clone, Default)]
pub struct ImageGenRequest {
    pub prompt: String,
    pub size: Option<String>,
    pub quality: Option<String>,
    pub references: Vec<ImageReference>,
}

#[derive(Debug, Clone)]
pub struct GeneratedImage {
    pub bytes: Vec<u8>,
    pub format: String,
    pub size: Option<String>,
    pub revised_prompt: Option<String>,
}

/// One live milestone of a Codex image-generation run.
///
/// The backend reports milestones, not a real percentage: request accepted,
/// drawing started, preview frames arriving, drawing completed. `percent` is a
/// coarse ramp derived from them; the chat UI eases it between reports so the
/// number keeps moving instead of jumping (Cowork-web parity - the same shape
/// as `message:tool` -> `args.progress`).
#[derive(Debug, Clone)]
pub struct ImageGenProgress {
    /// `in_progress` | `generating` | `partial` | `completed`
    pub stage: &'static str,
    /// Coarse 0-100 milestone ramp.
    pub percent: u8,
    /// Base64 PNG preview frame (no `data:` prefix), `partial` only.
    pub preview: Option<String>,
    /// Preview frame index, `partial` only.
    pub index: Option<u32>,
}

impl ImageGenProgress {
    pub fn to_json(&self) -> Value {
        let mut obj = serde_json::Map::new();
        obj.insert("stage".into(), Value::String(self.stage.to_string()));
        obj.insert("percent".into(), serde_json::json!(self.percent));
        if let Some(preview) = self.preview.as_deref().filter(|p| !p.is_empty()) {
            obj.insert("preview".into(), Value::String(preview.to_string()));
        }
        if let Some(index) = self.index {
            obj.insert("index".into(), serde_json::json!(index));
        }
        Value::Object(obj)
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageStats {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub reasoning_tokens: u64,
    pub cached_read_tokens: u64,
    pub cached_write_tokens: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum LlmEvent {
    TextDelta { delta: String },
    ThinkingDelta { delta: String },
    /// Observation from a native harness. Never dispatch this as a tool request.
    HarnessStep { step: Value },
    /// Completed Anthropic thinking / redacted_thinking block (with signature)
    /// for verbatim replay on subsequent tool turns.
    ThinkingBlock { block: Value },
    ToolCallStart { id: String, name: String },
    ToolCallDelta { id: String, arguments_delta: String },
    Usage { usage: UsageStats },
    Done { finish_reason: String },
    Error { message: String },
}

/// Typed classification of LLM transport/provider failures (OpenCode `model-retry.ts`
/// & `step.ts` parity) so the agent loop decides accurately between reactive
/// compaction, exponential+jitter backoff with Retry-After, or immediate failure.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LlmErrorKind {
    ContextOverflow,
    PayloadTooLarge,
    MediaLimit,
    InvalidSignature,
    RateLimit { retry_after_ms: Option<u64> },
    Overload { retry_after_ms: Option<u64> },
    Timeout,
    NetworkTransient,
    AuthOrPermanent,
    Unknown,
}

impl LlmErrorKind {
    pub fn is_retryable(&self) -> bool {
        matches!(
            self,
            Self::RateLimit { .. }
                | Self::Overload { .. }
                | Self::Timeout
                | Self::NetworkTransient
        )
    }

    pub fn retry_after_ms(&self) -> Option<u64> {
        match self {
            Self::RateLimit { retry_after_ms } | Self::Overload { retry_after_ms } => {
                *retry_after_ms
            }
            _ => None,
        }
    }
}

/// Extract `[retry-after-ms=1234]` embedded by `LlmClient` HTTP error formatting.
fn extract_retry_after_ms(msg: &str) -> Option<u64> {
    if let Some(idx) = msg.find("[retry-after-ms=") {
        let rest = &msg[idx + "[retry-after-ms=".len()..];
        if let Some(end) = rest.find(']') {
            if let Ok(ms) = rest[..end].trim().parse::<u64>() {
                // Cap at 15 minutes (OpenCode RETRY_AFTER_MAX parity).
                return Some(ms.min(15 * 60 * 1000));
            }
        }
    }
    None
}

pub fn classify_llm_error(message: &str) -> LlmErrorKind {
    let lower = message.to_ascii_lowercase();
    let retry_after_ms = extract_retry_after_ms(message);

    // Certificate/TLS errors are permanent until the trust store changes.
    if lower.contains("certificate verify failed")
        || lower.contains("self-signed certificate")
        || lower.contains("self signed certificate")
        || lower.contains("err_cert_")
        || lower.contains("err_tls_cert_")
        || lower.contains("unknown_ca")
        || lower.contains("cert_has_expired")
        || lower.contains("hostname_mismatch")
    {
        return LlmErrorKind::AuthOrPermanent;
    }

    // Invalid or missing thinking signature rejected by provider.
    if (lower.contains("thinking") || lower.contains("reasoning"))
        && (lower.contains("signature") || lower.contains("redacted_thinking"))
    {
        return LlmErrorKind::InvalidSignature;
    }

    // Context overflow (eligible for reactive compaction + retry).
    if lower.contains("context_length_exceeded")
        || lower.contains("prompt is too long")
        || lower.contains("maximum context length")
        || lower.contains("exceeds the context window")
        || lower.contains("too many tokens")
        || lower.contains("input is too long")
        || lower.contains("context window exceeded")
        || lower.contains("token limit exceeded")
        || lower.contains("prompt_too_long")
    {
        return LlmErrorKind::ContextOverflow;
    }

    // Payload too large (HTTP 413 / request_too_large).
    if lower.contains("http 413")
        || lower.contains("request_too_large")
        || lower.contains("payload too large")
        || lower.contains("request entity too large")
    {
        return LlmErrorKind::PayloadTooLarge;
    }

    // Media count / dimension / format limits.
    if lower.contains("too many images")
        || lower.contains("image_too_large")
        || lower.contains("exceeds maximum image")
    {
        return LlmErrorKind::MediaLimit;
    }

    // Rate limit (HTTP 429).
    if lower.contains("http 429")
        || lower.contains("rate_limit")
        || lower.contains("rate limit")
        || lower.contains("too many requests")
        || lower.contains("freeusagelimiterror")
    {
        // FreeUsageLimitError has a long cooldown; don't hammer-retry when no short retry-after.
        if lower.contains("freeusagelimiterror") {
            return LlmErrorKind::AuthOrPermanent;
        }
        return LlmErrorKind::RateLimit { retry_after_ms };
    }

    // Provider overload (HTTP 503 / 529).
    if lower.contains("http 529")
        || lower.contains("http 503")
        || lower.contains("overloaded_error")
        || lower.contains("service unavailable")
        || lower.contains("temporarily overloaded")
    {
        return LlmErrorKind::Overload { retry_after_ms };
    }

    // Auth / client config errors - never retry.
    if lower.contains("http 401")
        || lower.contains("http 403")
        || lower.contains("http 404")
        || lower.contains("http 400")
        || lower.contains("http 422")
        || lower.contains("invalid_api_key")
        || lower.contains("authentication_error")
        || lower.contains("permission_error")
    {
        return LlmErrorKind::AuthOrPermanent;
    }

    // Timeouts (capped retry count in loop_runner).
    if lower.contains("timed out")
        || lower.contains("timeout")
        || lower.contains("deadline has elapsed")
    {
        return LlmErrorKind::Timeout;
    }

    // Transient server/network/stream errors.
    if lower.contains("http 500")
        || lower.contains("http 502")
        || lower.contains("http 504")
        || lower.contains("connection reset")
        || lower.contains("broken pipe")
        || lower.contains("unexpected eof")
        || lower.contains("network_error")
        || lower.contains("malformed_response")
        || lower.contains("error sending request")
        || lower.contains("dns error")
        || lower.contains("connection refused")
        || lower.contains("incomplete-stream")
    {
        return LlmErrorKind::NetworkTransient;
    }

    LlmErrorKind::Unknown
}
