//! Unified disk-backed session store, watermark-based delta prompt builder, and
//! bounded replay formatter for all built-in CLI coding agents.
//!
//! Design goals:
//! - Maximize upstream prompt-cache hit rates by resuming CLI sessions and
//!   sending only the newest user turn (or exact missed delta after a mid-thread
//!   provider switch) instead of replaying full chat history.
//! - Prevent sudden token/quota spikes on cold starts, mode switches, or
//!   provider switches by capping replay size and trimming old tool outputs.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use crate::types::{ChatMessage, LlmRequest};

/// Default character ceiling (~12k tokens) when replaying history into a cold
/// CLI session. The latest user message is always preserved verbatim.
pub const DEFAULT_MAX_REPLAY_CHARS: usize = 48_000;
const MAX_STORED_SESSIONS: usize = 512;
const OLD_TOOL_TRIM_CHARS: usize = 1_200;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionRecord {
    pub session_id: String,
    pub synced_msg_count: usize,
    pub last_msg_fingerprint: String,
    #[serde(default)]
    pub last_model: String,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Debug, Clone)]
pub struct PromptPlan {
    pub prompt: String,
    pub resuming_session_id: Option<String>,
    pub is_delta: bool,
    pub target_msg_count: usize,
    pub target_fingerprint: String,
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn vcore_data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("VCORE_DATA_DIR").filter(|s| !s.is_empty()) {
        return PathBuf::from(dir);
    }
    if cfg!(windows) {
        if let Some(local) = std::env::var_os("LOCALAPPDATA").filter(|s| !s.is_empty()) {
            return PathBuf::from(local)
                .join("VCORE")
                .join("CoworkDesktop")
                .join("data");
        }
    } else if let Some(home) = std::env::var_os("HOME").filter(|s| !s.is_empty()) {
        return PathBuf::from(home).join(".vcore").join("data");
    }
    std::env::temp_dir().join("vcore-cli")
}

fn sessions_file_path() -> PathBuf {
    vcore_data_dir().join("cli-sessions.json")
}

fn load_store() -> HashMap<String, SessionRecord> {
    let path = sessions_file_path();
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return HashMap::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_store(map: &HashMap<String, SessionRecord>) {
    let path = sessions_file_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(map) {
        let _ = std::fs::write(&path, json);
    }
}

fn store() -> &'static Mutex<HashMap<String, SessionRecord>> {
    static MAP: OnceLock<Mutex<HashMap<String, SessionRecord>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(load_store()))
}

pub fn make_session_key(
    thread_id: &str,
    provider_type: &str,
    mode: &str,
    workspace_scope: &str,
) -> String {
    format!(
        "{}|{}|{}|{}",
        thread_id.trim(),
        provider_type.trim(),
        mode.trim(),
        workspace_scope.trim()
    )
}

pub fn get_session(key: &str) -> Option<SessionRecord> {
    store().lock().ok()?.get(key).cloned()
}

pub fn put_session(key: &str, mut record: SessionRecord) {
    if record.session_id.trim().is_empty() {
        return;
    }
    record.updated_at = now_secs();
    if let Ok(mut map) = store().lock() {
        map.insert(key.to_string(), record);
        if map.len() > MAX_STORED_SESSIONS {
            let mut entries: Vec<(String, u64)> =
                map.iter().map(|(k, v)| (k.clone(), v.updated_at)).collect();
            entries.sort_by_key(|(_, ts)| *ts);
            let remove_count = map.len() - MAX_STORED_SESSIONS;
            for (old_key, _) in entries.into_iter().take(remove_count) {
                map.remove(&old_key);
            }
        }
        save_store(&map);
    }
}

pub fn clear_session(key: &str) {
    if let Ok(mut map) = store().lock() {
        if map.remove(key).is_some() {
            save_store(&map);
        }
    }
}

/// Records the watermark after a CLI turn completes so the next turn on the
/// same thread can resume with only the newest user message (or exact missed
/// delta if another provider ran in between).
pub fn record_completed_turn(
    key: &str,
    session_id: &str,
    req: &LlmRequest,
    assistant_text: &str,
) {
    let trimmed_id = session_id.trim();
    if trimmed_id.is_empty() {
        return;
    }
    let assistant_msg = ChatMessage::assistant(assistant_text.trim(), None, None);
    put_session(
        key,
        SessionRecord {
            session_id: trimmed_id.to_string(),
            synced_msg_count: req.messages.len() + 1,
            last_msg_fingerprint: message_fingerprint(&assistant_msg),
            last_model: req.model_id.trim().to_string(),
            updated_at: now_secs(),
        },
    );
}

/// Deterministic, fast FNV-1a 64-bit fingerprint of a message's role and content.
pub fn message_fingerprint(msg: &ChatMessage) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let feed = |h: &mut u64, bytes: &[u8]| {
        for &b in bytes {
            *h ^= u64::from(b);
            *h = h.wrapping_mul(0x0000_0100_0000_01b3);
        }
    };
    feed(&mut hash, msg.role.as_bytes());
    feed(&mut hash, b"|");
    feed(&mut hash, &msg.content.len().to_le_bytes());
    feed(&mut hash, b"|");
    let content = msg.content.as_bytes();
    if content.len() <= 512 {
        feed(&mut hash, content);
    } else {
        feed(&mut hash, &content[..256]);
        feed(&mut hash, &content[content.len() - 256..]);
    }
    format!("{hash:016x}")
}

fn role_label(role: &str) -> &str {
    match role {
        "user" => "User",
        "assistant" => "Assistant",
        "tool" => "Tool",
        "system" => "System",
        other => other,
    }
}

fn format_message_entry(msg: &ChatMessage, trim_tool: bool) -> Option<String> {
    let text = msg.content.trim();
    if text.is_empty() {
        return None;
    }
    let body = if trim_tool && msg.role == "tool" && text.chars().count() > OLD_TOOL_TRIM_CHARS {
        let head: String = text.chars().take(OLD_TOOL_TRIM_CHARS).collect();
        format!("{head}\n[Tool output trimmed for replay]")
    } else {
        text.to_string()
    };
    Some(format!("[{}]\n{body}", role_label(&msg.role)))
}

/// Formats a bounded replay of `messages` (plus optional system prompt), always
/// preserving the latest user turn verbatim and trimming older messages when
/// the total exceeds `max_chars`.
pub fn format_bounded_replay(
    system_prompt: &str,
    messages: &[ChatMessage],
    include_system: bool,
    max_chars: usize,
) -> String {
    if messages.is_empty() {
        return String::new();
    }

    let mut prefix_parts: Vec<String> = Vec::new();
    let mut used = 0usize;
    if include_system && !system_prompt.trim().is_empty() {
        let sys = format!("[System]\n{}", system_prompt.trim());
        used += sys.len();
        prefix_parts.push(sys);
    }

    // Always keep the last message verbatim so the current user request is never lost.
    let last_idx = messages.len() - 1;
    let last_entry = format_message_entry(&messages[last_idx], false).unwrap_or_default();
    used += last_entry.len();

    let mut kept_older: Vec<String> = Vec::new();
    let mut truncated_any = false;
    for (idx, msg) in messages[..last_idx].iter().enumerate().rev() {
        let is_old = last_idx.saturating_sub(idx) > 4;
        let Some(entry) = format_message_entry(msg, is_old) else {
            continue;
        };
        if used + entry.len() + 2 > max_chars {
            truncated_any = true;
            break;
        }
        used += entry.len() + 2;
        kept_older.push(entry);
    }
    kept_older.reverse();

    let mut out = prefix_parts;
    if truncated_any {
        out.push(
            "[Earlier conversation truncated to preserve context budget. Ask or read workspace files if earlier details are needed.]"
                .to_string(),
        );
    }
    out.extend(kept_older);
    if !last_entry.is_empty() {
        out.push(last_entry);
    }
    out.join("\n\n")
}

/// Computes whether to resume an existing CLI session (sending only the newest
/// message or missed delta after a mid-thread provider switch) or start fresh
/// with a bounded replay.
pub fn build_prompt_plan(
    req: &LlmRequest,
    record: Option<&SessionRecord>,
    include_system: bool,
    max_replay_chars: usize,
) -> PromptPlan {
    let target_msg_count = req.messages.len();
    let target_fingerprint = req
        .messages
        .last()
        .map(message_fingerprint)
        .unwrap_or_default();

    if let Some(rec) = record {
        let can_resume = rec.synced_msg_count > 0
            && rec.synced_msg_count < req.messages.len()
            && message_fingerprint(&req.messages[rec.synced_msg_count - 1])
                == rec.last_msg_fingerprint;
        if can_resume {
            let delta = &req.messages[rec.synced_msg_count..];
            // Fast path: linear turn with a single new user message.
            if delta.len() == 1 && delta[0].role == "user" {
                return PromptPlan {
                    prompt: delta[0].content.trim().to_string(),
                    resuming_session_id: Some(rec.session_id.clone()),
                    is_delta: true,
                    target_msg_count,
                    target_fingerprint,
                };
            }
            // Mid-thread provider switch path: send only the messages missed since watermark.
            let missed = format_bounded_replay("", delta, false, max_replay_chars);
            let prompt = format!(
                "[Context update: messages exchanged while another model was active]\n\n{missed}"
            );
            return PromptPlan {
                prompt,
                resuming_session_id: Some(rec.session_id.clone()),
                is_delta: true,
                target_msg_count,
                target_fingerprint,
            };
        }
    }

    let prompt = format_bounded_replay(
        &req.system_prompt,
        &req.messages,
        include_system,
        max_replay_chars,
    );
    PromptPlan {
        prompt,
        resuming_session_id: None,
        is_delta: false,
        target_msg_count,
        target_fingerprint,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::WireApiType;

    fn req_with(messages: Vec<ChatMessage>) -> LlmRequest {
        LlmRequest {
            provider_type: "claude_code".into(),
            api_type: WireApiType::Messages,
            base_url: None,
            use_full_url: false,
            api_key: String::new(),
            model_id: "sonnet".into(),
            system_prompt: "You are helpful.".into(),
            messages,
            tools: Vec::new(),
            thinking_level: None,
            thinking_profile: None,
            max_tokens: None,
            temperature: None,
            top_p: None,
            seed: None,
            timeout_ms: None,
            custom_headers: None,
            prompt_cache_key: Some("thread-1".into()),
        }
    }

    #[test]
    fn linear_resume_sends_only_latest_user_message() {
        let m1 = ChatMessage::user("hello");
        let m2 = ChatMessage::assistant("hi there", None, None);
        let m3 = ChatMessage::user("fix bug");
        let rec = SessionRecord {
            session_id: "sess-1".into(),
            synced_msg_count: 2,
            last_msg_fingerprint: message_fingerprint(&m2),
            last_model: "sonnet".into(),
            updated_at: 1,
        };
        let plan = build_prompt_plan(&req_with(vec![m1, m2, m3]), Some(&rec), true, 48_000);
        assert_eq!(plan.resuming_session_id.as_deref(), Some("sess-1"));
        assert!(plan.is_delta);
        assert_eq!(plan.prompt, "fix bug");
        assert_eq!(plan.target_msg_count, 3);
    }

    #[test]
    fn mid_thread_provider_switch_sends_only_missed_delta() {
        let m1 = ChatMessage::user("turn 1");
        let m2 = ChatMessage::assistant("reply 1 from claude", None, None);
        let m3 = ChatMessage::user("turn 2 on openai");
        let m4 = ChatMessage::assistant("reply 2 from openai", None, None);
        let m5 = ChatMessage::user("back to claude");
        let rec = SessionRecord {
            session_id: "sess-1".into(),
            synced_msg_count: 2,
            last_msg_fingerprint: message_fingerprint(&m2),
            last_model: "sonnet".into(),
            updated_at: 1,
        };
        let plan = build_prompt_plan(&req_with(vec![m1, m2, m3, m4, m5]), Some(&rec), true, 48_000);
        assert_eq!(plan.resuming_session_id.as_deref(), Some("sess-1"));
        assert!(plan.is_delta);
        assert!(plan.prompt.contains("turn 2 on openai"));
        assert!(plan.prompt.contains("reply 2 from openai"));
        assert!(plan.prompt.contains("back to claude"));
        assert!(!plan.prompt.contains("turn 1"));
    }

    #[test]
    fn diverged_history_falls_back_to_bounded_cold_replay() {
        let m1 = ChatMessage::user("edited history");
        let m2 = ChatMessage::assistant("different reply", None, None);
        let m3 = ChatMessage::user("next");
        let rec = SessionRecord {
            session_id: "sess-1".into(),
            synced_msg_count: 2,
            last_msg_fingerprint: "0000000000000000".into(),
            last_model: "sonnet".into(),
            updated_at: 1,
        };
        let plan = build_prompt_plan(&req_with(vec![m1, m2, m3]), Some(&rec), false, 48_000);
        assert!(plan.resuming_session_id.is_none());
        assert!(!plan.is_delta);
        assert!(plan.prompt.contains("edited history"));
        assert!(plan.prompt.contains("next"));
    }

    #[test]
    fn bounded_replay_trims_old_messages_and_preserves_latest_user_prompt() {
        let mut msgs = Vec::new();
        for i in 0..20 {
            msgs.push(ChatMessage::user(format!("old question {i}: {}", "x".repeat(500))));
            msgs.push(ChatMessage::tool("tc", "y".repeat(3000)));
        }
        msgs.push(ChatMessage::user("current critical request"));
        let replay = format_bounded_replay("", &msgs, false, 4_000);
        assert!(replay.contains("current critical request"));
        assert!(replay.contains("Earlier conversation truncated"));
        assert!(replay.len() < 5_000);
    }
}
