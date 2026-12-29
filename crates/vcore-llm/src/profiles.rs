use crate::types::{LlmRequest, ThinkingProfile, WireApiType};
use regex::Regex;
use serde_json::{json, Value};
use std::sync::OnceLock;
use vcore_core::thinking_profiles;

pub fn builtin_profiles() -> Vec<ThinkingProfile> {
    thinking_profiles().to_vec()
}

pub fn resolve_profile(code: &str) -> Option<ThinkingProfile> {
    thinking_profiles()
        .iter()
        .find(|p| p.code == code.trim())
        .cloned()
}

/// Resolves the thinking profile for a provider + model pair from the bundled
/// `thinking-profiles.json` regex patterns (first profile whose patterns all
/// match, in catalog order).
pub fn detect_thinking_profile(provider: &str, model: &str) -> Option<&'static ThinkingProfile> {
    static RULES: OnceLock<Vec<Vec<Regex>>> = OnceLock::new();
    let rules = RULES.get_or_init(|| {
        thinking_profiles()
            .iter()
            .map(|p| {
                p.patterns
                    .iter()
                    .map(|s| Regex::new(s).expect("profile pattern"))
                    .collect()
            })
            .collect()
    });
    let key = format!("{} {}", provider.trim(), model.trim()).to_lowercase();
    thinking_profiles()
        .iter()
        .zip(rules)
        .find_map(|(p, patterns)| {
            (!patterns.is_empty() && patterns.iter().all(|re| re.is_match(&key))).then_some(p)
        })
}

fn render(node: &Value, level: &str, profile: &ThinkingProfile) -> Value {
    match node {
        Value::Object(map) => Value::Object(
            map.iter()
                .filter_map(|(k, v)| {
                    let value = render(v, level, profile);
                    (!value.is_null()).then(|| (k.clone(), value))
                })
                .collect(),
        ),
        Value::String(s) if s == "{{enabled}}" => json!(level != "off"),
        Value::String(s) if s == "{{budget}}" => profile.budget_map[level].clone(),
        Value::String(s) if s == "{{value}}" => profile.options["valueMap"]
            .get(level)
            .cloned()
            .unwrap_or_else(|| json!(level)),
        _ => node.clone(),
    }
}

fn patch(profile: &ThinkingProfile, requested: &str, protocol: WireApiType) -> Value {
    let requested = requested.trim().to_lowercase();
    let level = if profile.levels.contains(&requested) {
        &requested
    } else {
        &profile.default_level
    };
    let key = match protocol {
        WireApiType::ChatCompletions => "chat",
        WireApiType::Responses => "responses",
        WireApiType::Messages => "messages",
    };
    let opts = &profile.options;
    let template = if level == "off"
        && (opts["off"].get(key).is_some() || opts["valueMap"].get("off").is_none())
    {
        &opts["off"][key]
    } else {
        &opts[key]
    };
    render(template, level, profile)
}

pub(crate) fn apply(req: &LlmRequest, body: &mut Value) {
    let code = req.thinking_profile.as_deref().unwrap_or_default().trim();
    let profile = thinking_profiles()
        .iter()
        .find(|p| p.code == code)
        .or_else(|| detect_thinking_profile(&req.provider_type, &req.model_id));
    let requested = req.thinking_level.as_deref().unwrap_or_default();
    let Some(profile) = profile else {
        if requested == "off" {
            body["enable_thinking"] = json!(false);
        }
        return;
    };
    if let Value::Object(params) = patch(profile, requested, req.api_type) {
        body.as_object_mut().expect("request body").extend(params);
        // Reserve output space inside the configured ceiling, including tiny probes.
        if let (Some(max), Some(budget)) = (
            body["max_tokens"].as_u64(),
            body.pointer("/thinking/budget_tokens").and_then(Value::as_u64),
        ) {
            if max <= 1024 {
                body.as_object_mut().unwrap().remove("thinking");
            } else if budget >= max {
                body["thinking"]["budget_tokens"] = json!((max.saturating_sub(1024)).max(1024));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use WireApiType::*;

    #[test]
    fn catalog_and_wire_templates() {
        assert_eq!(thinking_profiles().len(), 41);
        for p in thinking_profiles() {
            assert!(p.levels.contains(&p.default_level));
            for level in &p.levels {
                for api in [ChatCompletions, Responses, Messages] {
                    assert!(
                        !patch(p, level, api).to_string().contains("{{"),
                        "{}",
                        p.code
                    );
                }
            }
        }
        let deep = detect_thinking_profile("opencode_go", "DeepSeek-V4.1-Flash").unwrap();
        assert_eq!(deep.levels, ["off", "low", "high", "max"]);
        assert_eq!(
            patch(deep, "max", ChatCompletions),
            json!({"reasoning_effort":"max"})
        );
        assert_eq!(
            patch(deep, "medium", ChatCompletions),
            json!({"reasoning_effort":"high"})
        );
        assert_eq!(
            patch(deep, "off", ChatCompletions),
            json!({"thinking":{"type":"disabled"}})
        );
        assert_eq!(
            patch(deep, "off", Responses),
            json!({"reasoning":{"effort":"none"}})
        );
        assert_eq!(
            patch(deep, "max", Messages),
            json!({"output_config":{"effort":"max"}})
        );
        assert_eq!(
            patch(detect_thinking_profile("anthropic", "minimax-m3").unwrap(), "on", Messages),
            json!({"thinking":{"type":"enabled"}})
        );
        assert_eq!(
            patch(
                detect_thinking_profile("anthropic", "claude-haiku-4-5").unwrap(),
                "low",
                Messages
            )["thinking"]["budget_tokens"],
            2048
        );
        assert_eq!(
            patch(
                detect_thinking_profile("opencode_zen", "glm-5.1").unwrap(),
                "on",
                ChatCompletions
            )["enable_thinking"],
            true
        );
        assert!(detect_thinking_profile("custom", "local").is_none());
    }

    #[test]
    fn gateway_model_families() {
        for (model, code) in [
            ("claude-opus-4-5", "anthropic-effort45"),
            ("claude-sonnet-4.6", "anthropic-effort"),
            ("gpt-5-mini", "openai-gpt5-mini"),
            ("gpt-5.4", "openai-gpt5"),
            ("gpt-5.6", "openai-gpt5-max"),
            ("gpt-6.1", "openai-sol"),
            ("gemini-3-flash", "gemini-level-4"),
            ("Qwen3", "qwen3"),
            ("glm-5.3", "glm-53"),
            ("kimi-k3", "kimi-k3"),
            ("grok-4.6", "xai-grok46"),
        ] {
            assert_eq!(detect_thinking_profile("openrouter", model).unwrap().code, code, "{model}");
        }
    }
}
