pub mod catalog;
pub mod config;
pub mod crypto;
pub mod path_guard;
pub mod types;

pub use catalog::*;
pub use config::{AppConfig, AppMode};
pub use types::*;

/// Windows creation flag that suppresses spawning a visible console window
/// for background subprocesses (`powershell.exe`, `git`, `ssh`, etc.).
#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

// Ordered like DPCORE's detectThinkingProfile. Levels and wire templates come
// from 20261009-140200-seed-ai-thinking-profiles.sql.
pub fn thinking_profiles() -> &'static [ThinkingProfile] {
    static CATALOG: std::sync::OnceLock<Vec<ThinkingProfile>> = std::sync::OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("thinking-profiles.json")).expect("thinking profiles")
    })
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThinkingProfile {
    pub code: String,
    pub name: String,
    pub api_style: String,
    pub levels: Vec<String>,
    pub default_level: String,
    pub budget_map: serde_json::Value,
    pub options: serde_json::Value,
    pub patterns: Vec<String>,
}

/// Default context window / output limit / capability catalog per model family.
pub fn model_profiles() -> &'static [ModelProfile] {
    static CATALOG: std::sync::OnceLock<Vec<ModelProfile>> = std::sync::OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("model-profiles.json")).expect("model profiles")
    })
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelProfile {
    pub family: String,
    pub context_window: i64,
    pub max_tokens: Option<i64>,
    pub is_vision: bool,
    pub supports_pdf: bool,
    #[serde(default)]
    pub supports_audio: bool,
    #[serde(default)]
    pub supports_video: bool,
    #[serde(default)]
    pub supports_image_gen: bool,
    /// Model family reasons natively (thinking default candidate).
    #[serde(default)]
    pub reasoning: bool,
    /// Whether a `temperature` parameter is accepted; defaults to true.
    #[serde(default = "default_true")]
    pub temperature: bool,
    pub patterns: Vec<String>,
}

fn default_true() -> bool {
    true
}

/// Match a model ID (e.g. `anthropic/claude-sonnet-4-6`, `deepseek-v4.1-flash`)
/// against the bundled model metadata catalog.
pub fn detect_model_profile(model_id: &str) -> Option<&'static ModelProfile> {
    let lower = model_id.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return None;
    }
    let tail = lower.rsplit('/').next().unwrap_or(&lower);
    // Prefer the longest matching pattern so more specific entries (e.g. `qwen-vl`) win.
    let mut best: Option<(usize, &'static ModelProfile)> = None;
    for profile in model_profiles() {
        for pat in &profile.patterns {
            let p = pat.to_ascii_lowercase();
            if lower.contains(&p) || tail.contains(&p) {
                let score = p.len();
                if best.is_none_or(|(b, _)| score > b) {
                    best = Some((score, profile));
                }
            }
        }
    }
    best.map(|(_, p)| p)
}
