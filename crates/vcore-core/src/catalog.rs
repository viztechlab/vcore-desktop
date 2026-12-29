//! Bundled per-provider model catalog + unified model defaults.
//!
//! `provider-models.json` is a trimmed snapshot of models.dev for the OpenCode
//! gateways (`opencode_go` = OpenCode Go, `opencode_zen` = OpenCode Zen). The
//! gateway `/models` endpoint only returns model IDs, so without this snapshot
//! context windows, output limits and capabilities would be guesswork.
//!
//! `model_defaults` combines that snapshot with the generic family profiles in
//! `model-profiles.json`. Every default is only a starting point — the user can
//! override any field in the backend editor.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::OnceLock;

use crate::detect_model_profile;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelInfo {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub context_window: Option<i64>,
    #[serde(default)]
    pub max_output: Option<i64>,
    #[serde(default)]
    pub input_modalities: Vec<String>,
    #[serde(default)]
    pub output_modalities: Vec<String>,
    #[serde(default)]
    pub reasoning: bool,
    /// Whether the model accepts a `temperature` parameter (models.dev flag).
    #[serde(default)]
    pub temperature: bool,
}

fn catalogs() -> &'static HashMap<String, Vec<ProviderModelInfo>> {
    static CATALOGS: OnceLock<HashMap<String, Vec<ProviderModelInfo>>> = OnceLock::new();
    CATALOGS.get_or_init(|| {
        serde_json::from_str(include_str!("provider-models.json")).expect("provider models catalog")
    })
}

/// Provider-specific model snapshot, if one is bundled for this provider type.
pub fn provider_models(provider_type: &str) -> Option<&'static [ProviderModelInfo]> {
    let key = match provider_type.trim().to_ascii_lowercase().as_str() {
        "opencode_go" | "opencode-go" => "opencode_go",
        "opencode_zen" | "opencode-zen" | "opencode_local" | "opencode-local" | "opencode" => {
            "opencode_zen"
        }
        _ => return None,
    };
    catalogs().get(key).map(Vec::as_slice)
}

/// Exact model id lookup in the bundled provider catalog.
pub fn find_provider_model(
    provider_type: &str,
    model_id: &str,
) -> Option<&'static ProviderModelInfo> {
    let id = model_id.trim();
    if id.is_empty() {
        return None;
    }
    provider_models(provider_type)?.iter().find(|m| m.id.eq_ignore_ascii_case(id))
}

fn has_modality(modalities: &[String], name: &str) -> bool {
    modalities.iter().any(|m| m.eq_ignore_ascii_case(name))
}

/// Default sampling temperature for plain (non-reasoning) chat models.
pub const DEFAULT_TEMPERATURE: f64 = 0.2;

/// Embedding / rerank models are not chat models: no thinking, no sampling.
pub fn is_non_chat_model(model_id: &str) -> bool {
    let lower = model_id.trim().to_ascii_lowercase();
    lower.contains("embedding") || lower.contains("embed-") || lower.contains("rerank")
}

/// Resolved defaults for one model (context window, output ceiling, native
/// capabilities, reasoning and sampling hints).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDefaults {
    pub provider_type: String,
    pub model_id: String,
    /// `catalog` (provider snapshot), `profile` (family heuristic) or `unknown`.
    pub source: String,
    pub display_name: Option<String>,
    pub context_window: Option<i64>,
    pub max_tokens: Option<i64>,
    pub is_vision: bool,
    pub supports_pdf: bool,
    pub supports_audio: bool,
    pub supports_video: bool,
    pub supports_image_gen: bool,
    pub reasoning: bool,
    pub temperature_supported: bool,
    /// Suggested sampling temperature; `None` = leave unset (provider default).
    /// Reasoning models and models flagged `temperature: false` keep it unset.
    pub default_temperature: Option<f64>,
}

/// Computes defaults for `(provider_type, model_id)`.
///
/// Order of preference: bundled provider catalog → generic model profile →
/// nothing (caller/user decides). Temperature policy:
/// - model rejects `temperature` → unset
/// - reasoning model → unset (providers tune sampling themselves)
/// - plain chat model → [`DEFAULT_TEMPERATURE`]
pub fn model_defaults(provider_type: &str, model_id: &str) -> ModelDefaults {
    let provider_type = provider_type.trim();
    let model_id = model_id.trim();
    let non_chat = is_non_chat_model(model_id);
    let mut out = ModelDefaults {
        provider_type: provider_type.to_string(),
        model_id: model_id.to_string(),
        source: "unknown".into(),
        display_name: None,
        context_window: None,
        max_tokens: None,
        is_vision: false,
        supports_pdf: false,
        supports_audio: false,
        supports_video: false,
        supports_image_gen: false,
        reasoning: false,
        temperature_supported: !non_chat,
        default_temperature: None,
    };
    if model_id.is_empty() {
        out.temperature_supported = false;
        return out;
    }

    if let Some(info) = find_provider_model(provider_type, model_id) {
        out.source = "catalog".into();
        out.display_name = info.name.clone();
        out.context_window = info.context_window;
        out.max_tokens = info.max_output;
        out.is_vision = has_modality(&info.input_modalities, "image");
        out.supports_pdf = has_modality(&info.input_modalities, "pdf");
        out.supports_audio = has_modality(&info.input_modalities, "audio");
        out.supports_video = has_modality(&info.input_modalities, "video");
        out.supports_image_gen = has_modality(&info.output_modalities, "image");
        out.reasoning = info.reasoning;
        out.temperature_supported = info.temperature && !non_chat;
    } else if let Some(profile) = detect_model_profile(model_id) {
        out.source = "profile".into();
        out.context_window = Some(profile.context_window);
        out.max_tokens = profile.max_tokens;
        out.is_vision = profile.is_vision;
        out.supports_pdf = profile.supports_pdf;
        out.supports_audio = profile.supports_audio;
        out.supports_video = profile.supports_video;
        out.supports_image_gen = profile.supports_image_gen;
        out.reasoning = profile.reasoning;
        out.temperature_supported = profile.temperature && !non_chat;
    }

    // OpenAI Codex draws through the hosted `image_generation` tool, so every
    // model on that provider can generate images: the Image Gen Tool preset is
    // ON by default instead of following the chat-model capability profile.
    if provider_type.eq_ignore_ascii_case("openai_codex") {
        out.supports_image_gen = true;
    }

    out.default_temperature = if out.temperature_supported && !out.reasoning {
        Some(DEFAULT_TEMPERATURE)
    } else {
        None
    };

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opencode_go_catalog_has_real_limits() {
        let ds = model_defaults("opencode_go", "deepseek-v4.1-flash");
        assert_eq!(ds.source, "catalog");
        assert_eq!(ds.context_window, Some(1_000_000));
        assert_eq!(ds.max_tokens, Some(384_000));
        assert!(ds.is_vision && ds.reasoning && ds.temperature_supported);
        assert_eq!(ds.default_temperature, None, "reasoning models keep provider sampling");

        let gem = model_defaults("opencode_go", "gemini-4-argon");
        assert_eq!(gem.context_window, Some(1_048_576));
        assert!(gem.is_vision && gem.supports_pdf && gem.supports_audio && gem.supports_video);
        assert!(!gem.temperature_supported, "gemini-4-argon rejects temperature");

        let kimi = model_defaults("opencode_go", "kimi-k3");
        assert_eq!(kimi.context_window, Some(1_048_576));
        assert!(kimi.supports_video);
        assert!(!kimi.temperature_supported);

        let claude = model_defaults("opencode_go", "claude-haiku-5-5");
        assert_eq!(claude.context_window, Some(1_000_000));
        assert!(claude.supports_pdf);
        assert_eq!(claude.default_temperature, None);

        let grok = model_defaults("opencode_go", "grok-4.7");
        assert_eq!(grok.context_window, Some(500_000));
        assert!(grok.is_vision && !grok.supports_pdf);

        let muse = model_defaults("opencode_go", "muse-ember-1.1");
        assert!(muse.is_vision && muse.supports_pdf && muse.supports_audio && muse.supports_video);

        let hy = model_defaults("opencode_go", "hy4-flash");
        assert_eq!(hy.display_name.as_deref(), Some("Hy4.1 flash"));
        assert_eq!(hy.context_window, Some(1_048_576));
    }

    #[test]
    fn profile_fallback_for_non_gateway_models() {
        let gpt = model_defaults("openai", "gpt-4o");
        assert_eq!(gpt.source, "profile");
        assert_eq!(gpt.context_window, Some(128_000));
        assert!(gpt.is_vision);
        assert_eq!(gpt.default_temperature, Some(DEFAULT_TEMPERATURE));

        let empty = model_defaults("custom", "");
        assert_eq!(empty.source, "unknown");
        assert_eq!(empty.default_temperature, None);

        let embed = model_defaults("opencode_go", "qwen3-embedding-8b");
        assert!(!embed.temperature_supported);
        assert_eq!(embed.default_temperature, None);
    }

    #[test]
    fn codex_models_preset_image_gen_tool_on() {
        // Every OpenAI Codex model draws through the hosted image_generation
        // tool, so Image Gen Tool defaults ON for that provider.
        let codex = model_defaults("openai_codex", "gpt-6-luna");
        assert!(codex.supports_image_gen, "codex: {codex:?}");
        // Other chat providers keep the profile default (off) unless the model
        // itself is an image-generation model.
        assert!(!model_defaults("opencode_go", "gpt-6-luna").supports_image_gen);
        assert!(model_defaults("openai", "gpt-image-1").supports_image_gen);
    }
}
