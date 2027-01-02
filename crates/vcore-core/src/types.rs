use crate::config::AppMode;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub fn new_uuid_v7() -> String {
    Uuid::now_v7().to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeStatus {
    pub mode: AppMode,
    pub port: u16,
    pub bind_addr: String,
    pub host_initialized: bool,
    pub mdns_enabled: bool,
    pub join_url: Option<String>,
    pub lan_addresses: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserDto {
    pub id: String,
    pub username: String,
    pub display_name: String,
    pub nickname: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub phone: Option<String>,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub scene_avatar_id: Option<String>,
    pub is_admin: bool,
    pub is_active: bool,
    /// EFFECTIVE presence others see: online | idle | dnd | offline
    /// (an "invisible" manual choice shows up here as offline).
    pub presence_status: String,
    /// The user's MANUAL choice: online | idle | dnd | invisible.
    #[serde(default)]
    pub presence_manual_status: String,
    /// Custom status message; None when unset or its deadline has passed.
    pub presence_message: Option<String>,
    /// ISO deadline of the custom status message (None = never expires).
    #[serde(default)]
    pub presence_message_expires_at: Option<String>,
    pub bio: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantDto {
    pub id: String,
    pub code: String,
    pub name: String,
    pub assistant_type: String,
    pub category: String,
    pub avatar: String,
    #[serde(default)]
    pub agent_avatar_id: Option<String>,
    pub description: String,
    pub system_prompt: String,
    pub default_prompts: Vec<String>,
    #[serde(default)]
    pub default_skills: Vec<String>,
    #[serde(default)]
    pub default_disabled_skills: Vec<String>,
    #[serde(default)]
    pub default_mcp_ids: Vec<String>,
    #[serde(default)]
    pub default_model_id: Option<String>,
    #[serde(default)]
    pub tool_policy: Option<serde_json::Value>,
    #[serde(default = "default_true")]
    pub is_active: bool,
    pub is_official: bool,
    pub sort_order: i64,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadDto {
    pub id: String,
    pub thread_type: String,
    pub title: String,
    pub workspace_type: String,
    pub workspace_key: Option<String>,
    pub settings_json: serde_json::Value,
    pub last_message_at: Option<String>,
    pub last_message_sender: Option<String>,
    pub last_message_preview: Option<String>,
    pub created_at: String,
    /// For `direct` (user-to-user) threads: the other participant's profile summary.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peer_user_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peer_username: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peer_display_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peer_avatar_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peer_presence_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peer_presence_message: Option<String>,
    /// True when the server currently has an active agent run for this thread.
    #[serde(default)]
    pub running: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderDto {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cli_default_mode: Option<String>,
    pub id: String,
    pub code: Option<String>,
    pub name: String,
    pub provider_type: String,
    pub api_type: String,
    pub base_url: Option<String>,
    pub use_full_url: bool,
    pub model_id: String,
    /// Catalog display name for `model_id` (e.g. "Hy4.1 flash"), when known.
    pub model_display_name: Option<String>,
    pub has_api_key: bool,
    /// 'api_key' or 'oauth'.
    pub auth_mode: String,
    #[serde(rename = "hasOAuth")]
    pub has_oauth: bool,
    pub oauth_account: Option<String>,
    pub oauth_expires_at: Option<String>,
    pub credential_id: Option<String>,
    pub is_active: bool,
    pub is_default: bool,
    pub is_vision: bool,
    pub supports_pdf: bool,
    pub supports_audio: bool,
    pub supports_video: bool,
    pub supports_image_gen: bool,
    pub vision_proxy_backend_id: Option<String>,
    pub pdf_proxy_backend_id: Option<String>,
    pub audio_proxy_backend_id: Option<String>,
    pub video_proxy_backend_id: Option<String>,
    pub image_gen_proxy_backend_id: Option<String>,
    pub video_gen_proxy_backend_id: Option<String>,
    pub max_tokens: Option<i64>,
    pub context_window: Option<i64>,
    pub temperature: Option<f64>,
    pub top_p: Option<f64>,
    pub seed: Option<i64>,
    pub thinking: bool,
    pub thinking_level: Option<String>,
    pub thinking_profile: Option<String>,
    pub debug_reasoning: bool,
    pub fallback_backend_ids: Vec<String>,
    pub retry_count: i64,
    pub timeout_ms: i64,
    pub default_instruction: Option<String>,
    pub comments: Option<String>,
    pub custom_headers: Option<serde_json::Value>,
    pub orchestrator_config: Option<serde_json::Value>,
    pub group_id: Option<String>,
    pub group_name: Option<String>,
    /// Manual `context_window` if set, otherwise resolved from `model-profiles.json`.
    pub effective_context_window: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_user_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_name: Option<String>,
    #[serde(default)]
    pub is_shared_with_me: bool,
    #[serde(default = "default_true")]
    pub can_edit: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderGroupDto {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cli_default_mode: Option<String>,
    pub id: String,
    pub name: String,
    pub provider_type: String,
    pub api_type: String,
    pub base_url: Option<String>,
    pub use_full_url: bool,
    pub has_api_key: bool,
    pub auth_mode: String,
    #[serde(rename = "hasOAuth")]
    pub has_oauth: bool,
    pub oauth_account: Option<String>,
    pub oauth_expires_at: Option<String>,
    pub custom_headers: Option<serde_json::Value>,
    pub is_active: bool,
    pub model_count: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_user_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_name: Option<String>,
    #[serde(default)]
    pub is_shared_with_me: bool,
    #[serde(default = "default_true")]
    pub can_edit: bool,
    pub created_at: String,
    pub updated_at: String,
}
