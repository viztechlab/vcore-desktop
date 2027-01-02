use axum::{
    extract::{Path, Query, State},
    routing::{get, patch, post},
    Json, Router,
};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{sqlite::SqliteRow, Row};
use std::collections::{HashMap, HashSet};
use vcore_agent::{MediaSetup, ResolvedBackend};
use vcore_core::{
    crypto::{open, seal},
    detect_model_profile, new_uuid_v7, ProviderDto, ProviderGroupDto,
};
use vcore_llm::{ChatMessage, LlmClient, LlmRequest, WireApiType};

use crate::{oauth_routes, AppError, AppState};

fn deserialize_optional_nullable<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Ok(Some(Option::deserialize(deserializer)?))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertProviderReq {
    pub code: Option<String>,
    pub name: Option<String>,
    pub provider_type: Option<String>,
    pub api_type: Option<String>,
    pub base_url: Option<String>,
    pub use_full_url: Option<bool>,
    pub api_key: Option<String>,
    pub clear_api_key: Option<bool>,
    pub auth_mode: Option<String>,
    pub oauth_attempt_id: Option<String>,
    #[serde(rename = "clearOAuth", alias = "clearOauth")]
    pub clear_oauth: Option<bool>,
    pub copy_secrets_from: Option<String>,
    pub model_id: Option<String>,
    pub is_active: Option<bool>,
    pub is_default: Option<bool>,
    pub is_vision: Option<bool>,
    pub supports_pdf: Option<bool>,
    pub supports_audio: Option<bool>,
    pub supports_video: Option<bool>,
    pub supports_image_gen: Option<bool>,
    pub vision_proxy_backend_id: Option<String>,
    pub pdf_proxy_backend_id: Option<String>,
    pub audio_proxy_backend_id: Option<String>,
    pub video_proxy_backend_id: Option<String>,
    pub image_gen_proxy_backend_id: Option<String>,
    pub video_gen_proxy_backend_id: Option<String>,
    pub max_tokens: Option<i64>,
    pub context_window: Option<i64>,
    #[serde(default, deserialize_with = "deserialize_optional_nullable")]
    pub temperature: Option<Option<f64>>,
    #[serde(default, deserialize_with = "deserialize_optional_nullable")]
    pub top_p: Option<Option<f64>>,
    #[serde(default, deserialize_with = "deserialize_optional_nullable")]
    pub seed: Option<Option<i64>>,
    pub thinking: Option<bool>,
    pub thinking_level: Option<String>,
    pub thinking_profile: Option<String>,
    pub debug_reasoning: Option<bool>,
    pub fallback_backend_ids: Option<Vec<String>>,
    pub retry_count: Option<i64>,
    pub timeout_ms: Option<i64>,
    pub default_instruction: Option<String>,
    pub comments: Option<String>,
    pub custom_headers: Option<Value>,
    pub orchestrator_config: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoverModelsReq {
    pub provider_type: Option<String>,
    pub base_url: Option<String>,
    pub api_key: Option<String>,
    pub backend_id: Option<String>,
    pub group_id: Option<String>,
    pub oauth_attempt_id: Option<String>,
    pub custom_headers: Option<HashMap<String, String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncModelInput {
    pub id: String,
    pub display_name: Option<String>,
    pub context_window: Option<i64>,
    pub max_tokens: Option<i64>,
    pub is_vision: Option<bool>,
    pub supports_pdf: Option<bool>,
    pub supports_audio: Option<bool>,
    pub supports_video: Option<bool>,
    pub supports_image_gen: Option<bool>,
    pub temperature: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertGroupReq {
    pub cli_default_mode: Option<String>,
    pub name: Option<String>,
    pub provider_type: Option<String>,
    pub api_type: Option<String>,
    pub base_url: Option<String>,
    pub use_full_url: Option<bool>,
    pub api_key: Option<String>,
    pub clear_api_key: Option<bool>,
    pub auth_mode: Option<String>,
    pub oauth_attempt_id: Option<String>,
    #[serde(rename = "clearOAuth", alias = "clearOauth")]
    pub clear_oauth: Option<bool>,
    pub custom_headers: Option<Value>,
    pub is_active: Option<bool>,
    pub models: Option<Vec<SyncModelInput>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncGroupReq {
    pub models: Vec<SyncModelInput>,
    #[serde(default)]
    pub remove_missing: bool,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/ai-cowork/providers", get(list_providers).post(create_provider))
        .route("/api/ai-cowork/opencode-local/status", get(opencode_local_status))
        .route("/api/ai-cowork/providers/test-live", post(test_live_provider))
        .route(
            "/api/ai-cowork/providers/discover-models",
            post(discover_models),
        )
        .route(
            "/api/ai-cowork/providers/:id",
            patch(update_provider).delete(delete_provider),
        )
        .route("/api/ai-cowork/providers/:id/test", post(test_provider))
        .route(
            "/api/ai-cowork/provider-groups",
            get(list_provider_groups).post(create_provider_group),
        )
        .route(
            "/api/ai-cowork/provider-groups/:id",
            patch(update_provider_group).delete(delete_provider_group),
        )
        .route(
            "/api/ai-cowork/provider-groups/:id/sync",
            post(sync_provider_group),
        )
        .route(
            "/api/ai-cowork/provider-groups/:id/refresh-free",
            post(refresh_opencode_free_group),
        )
        .route("/api/ai-cowork/thinking-profiles", get(list_thinking_profiles))
        .route("/api/ai-cowork/model-profiles", get(list_model_profiles))
        .route(
            "/api/ai-cowork/providers/antigravity/status",
            get(get_antigravity_status),
        )
        .route(
            "/api/ai-cowork/providers/antigravity/usage",
            get(get_antigravity_usage),
        )
        .route(
            "/api/ai-cowork/ai-backends/:id/codex-quota",
            get(get_codex_quota_for_backend),
        )
        .route(
            "/api/ai-cowork/providers/antigravity/install",
            post(install_antigravity_cli),
        )
        .route(
            "/api/ai-cowork/providers/antigravity/install-status",
            get(get_antigravity_install_status),
        )
        .route(
            "/api/ai-cowork/providers/cli-agent/:provider_type/status",
            get(get_cli_agent_status),
        )
        .route("/api/ai-cowork/model-defaults", get(get_model_defaults))
}

async fn get_antigravity_status() -> Json<vcore_llm::AgyCliStatus> {
    Json(vcore_llm::detect_agy_cli().await)
}

async fn get_antigravity_usage() -> Json<vcore_llm::AgyUsageStatus> {
    Json(vcore_llm::fetch_agy_usage().await)
}

async fn get_codex_quota_for_backend(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Json<Value> {
    let row = sqlx::query("SELECT * FROM ai_backend_configs WHERE id = ?")
        .bind(&id)
        .fetch_optional(state.db.pool())
        .await
        .ok()
        .flatten();
    let Some(row) = row else {
        return Json(json!({ "quota": null }));
    };
    let resolved = row_to_resolved(&state, &row).await;
    if resolved.provider_type != "openai_codex" {
        return Json(json!({ "quota": null }));
    }
    let quota = vcore_llm::get_codex_quota(&resolved.api_key, resolved.custom_headers.as_ref());
    Json(json!({ "quota": quota }))
}

async fn install_antigravity_cli() -> Json<vcore_llm::AgyInstallState> {
    Json(vcore_llm::start_agy_install())
}

async fn get_antigravity_install_status() -> Json<vcore_llm::AgyInstallState> {
    Json(vcore_llm::agy_install_state())
}

async fn get_cli_agent_status(
    Path(provider_type): Path<String>,
) -> Json<vcore_llm::CliAgentStatus> {
    Json(vcore_llm::detect_cli_agent(&provider_type).await)
}

fn default_api_type(provider_type: &str) -> &'static str {
    match provider_type {
        "anthropic" => "messages",
        "openai_codex" => "responses",
        _ => "chat-completions",
    }
}

/// Default thinking state for a provider + model pair: derived from the
/// bundled thinking-profile patterns (same detection the request pipeline uses
/// when a backend keeps `thinking_profile` on Auto).
fn thinking_defaults_for(provider_type: &str, model_id: &str) -> (bool, Option<String>) {
    if vcore_core::is_non_chat_model(model_id) {
        return (false, None);
    }
    match vcore_llm::profiles::detect_thinking_profile(provider_type, model_id) {
        Some(p) => (p.default_level != "off", Some(p.default_level.clone())),
        None => (false, None),
    }
}

fn clean_opt_str(val: Option<String>) -> Option<String> {
    val.and_then(|s| {
        let t = s.trim();
        if t.is_empty() {
            None
        } else {
            Some(t.to_string())
        }
    })
}

fn parse_headers_map(val: &Option<Value>) -> Option<HashMap<String, String>> {
    let v = val.as_ref()?;
    let obj = v.as_object()?;
    let mut out = HashMap::new();
    for (k, val) in obj {
        if let Some(s) = val.as_str() {
            out.insert(k.clone(), s.to_string());
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

/// Validate + normalise the customHeaders object into the JSON string stored in
/// `custom_headers_json`. Empty objects clear the column (`None`).
///
/// OpenCode Go requires a stable `x-opencode-session` header on every request,
/// so a missing one is generated automatically (the value stays editable).
fn normalize_custom_headers(
    raw: Option<&Value>,
    provider_type: &str,
) -> Result<Option<String>, AppError> {
    let mut map: serde_json::Map<String, Value> = serde_json::Map::new();
    if let Some(v) = raw.filter(|v| !v.is_null()) {
        let Some(obj) = v.as_object() else {
            return Err(AppError::bad_request(
                "Custom headers must be a JSON object of \"name\": \"value\" pairs.",
            ));
        };
        for (k, val) in obj {
            let key = k.trim();
            if key.is_empty() || val.is_null() {
                continue;
            }
            let s = match val {
                Value::String(s) => s.trim().to_string(),
                Value::Number(n) => n.to_string(),
                Value::Bool(b) => b.to_string(),
                _ => {
                    return Err(AppError::bad_request(format!(
                        "Custom header \"{key}\" must be a string value."
                    )));
                }
            };
            if s.is_empty() {
                continue;
            }
            map.insert(key.to_string(), Value::String(s));
        }
    }
    if provider_type == "opencode_go"
        && !map
            .keys()
            .any(|k| k.eq_ignore_ascii_case("x-opencode-session"))
    {
        map.insert(
            "x-opencode-session".to_string(),
            Value::String(new_uuid_v7()),
        );
    }
    if map.is_empty() {
        Ok(None)
    } else {
        Ok(Some(Value::Object(map).to_string()))
    }
}

pub(crate) fn row_to_provider_dto(row: &SqliteRow) -> ProviderDto {
    let enc_key: Option<String> = row.try_get("api_key_encrypted").ok().flatten();
    let cred_id: Option<String> = row.try_get("credential_id").ok().flatten();
    let oauth_enc: Option<String> = row.try_get("oauth_json_encrypted").ok().flatten();
    let group_oauth_enc: Option<String> =
        row.try_get("group_oauth_json_encrypted").ok().flatten();
    let group_has_oauth = group_oauth_enc
        .as_deref()
        .map(|s| !s.is_empty())
        .unwrap_or(false);
    let auth_mode: String = row
        .try_get("auth_mode")
        .unwrap_or_else(|_| "api_key".to_string());
    let fallback_raw: Option<String> = row.try_get("fallback_backend_ids_json").ok().flatten();
    let custom_headers_raw: Option<String> = row.try_get("custom_headers_json").ok().flatten();
    let orch_raw: Option<String> = row.try_get("orchestrator_config_json").ok().flatten();
    let provider_type: String = row.try_get("provider_type").unwrap_or_default();
    let model_id: String = row.try_get("model_id").unwrap_or_default();
    let model_display_name = vcore_core::model_defaults(&provider_type, &model_id)
        .display_name
        .filter(|n| !n.trim().is_empty() && n.trim() != model_id.trim());

    ProviderDto {
        cli_default_mode: row.try_get("cli_default_mode").ok().flatten(),
        id: row.try_get("id").unwrap_or_default(),
        code: row.try_get("code").ok().flatten(),
        name: row.try_get("name").unwrap_or_default(),
        provider_type,
        api_type: row.try_get("api_type").unwrap_or_else(|_| "chat-completions".into()),
        base_url: row.try_get("base_url").ok().flatten(),
        use_full_url: row.try_get::<i64, _>("use_full_url").unwrap_or(0) != 0,
        model_id,
        model_display_name,
        has_api_key: enc_key.as_deref().map(|s| !s.is_empty()).unwrap_or(false)
            || cred_id.as_deref().map(|s| !s.is_empty()).unwrap_or(false),
        auth_mode,
        // Group children inherit the group's OAuth credential (resolve_backend_oauth
        // already does); expose that to the editor so grouped models can be saved.
        has_oauth: oauth_enc.as_deref().map(|s| !s.is_empty()).unwrap_or(false) || group_has_oauth,
        oauth_account: row
            .try_get::<Option<String>, _>("oauth_account")
            .ok()
            .flatten()
            .filter(|s| !s.is_empty())
            .or_else(|| {
                if !group_has_oauth {
                    return None;
                }
                row.try_get::<Option<String>, _>("group_oauth_account")
                    .ok()
                    .flatten()
                    .filter(|s| !s.is_empty())
            }),
        oauth_expires_at: row
            .try_get::<Option<String>, _>("oauth_expires_at")
            .ok()
            .flatten()
            .filter(|s| !s.is_empty())
            .or_else(|| {
                if !group_has_oauth {
                    return None;
                }
                row.try_get::<Option<String>, _>("group_oauth_expires_at")
                    .ok()
                    .flatten()
                    .filter(|s| !s.is_empty())
            }),
        credential_id: cred_id,
        is_active: row.try_get::<i64, _>("is_active").unwrap_or(1) != 0,
        is_default: row.try_get::<i64, _>("is_default").unwrap_or(0) != 0,
        is_vision: row.try_get::<i64, _>("is_vision").unwrap_or(0) != 0,
        supports_pdf: row.try_get::<i64, _>("supports_pdf").unwrap_or(0) != 0,
        supports_audio: row.try_get::<i64, _>("supports_audio").unwrap_or(0) != 0,
        supports_video: row.try_get::<i64, _>("supports_video").unwrap_or(0) != 0,
        supports_image_gen: row.try_get::<i64, _>("supports_image_gen").unwrap_or(0) != 0,
        vision_proxy_backend_id: row.try_get("vision_proxy_backend_id").ok().flatten(),
        pdf_proxy_backend_id: row.try_get("pdf_proxy_backend_id").ok().flatten(),
        audio_proxy_backend_id: row.try_get("audio_proxy_backend_id").ok().flatten(),
        video_proxy_backend_id: row.try_get("video_proxy_backend_id").ok().flatten(),
        image_gen_proxy_backend_id: row.try_get("image_gen_proxy_backend_id").ok().flatten(),
        video_gen_proxy_backend_id: row.try_get("video_gen_proxy_backend_id").ok().flatten(),
        max_tokens: row.try_get("max_tokens").ok().flatten(),
        context_window: row.try_get("context_window").ok().flatten(),
        temperature: row.try_get("temperature").ok().flatten(),
        top_p: row.try_get("top_p").ok().flatten(),
        seed: row.try_get("seed").ok().flatten(),
        thinking: row.try_get::<i64, _>("thinking").unwrap_or(0) != 0,
        thinking_level: row.try_get("thinking_level").ok().flatten(),
        thinking_profile: row.try_get("thinking_profile").ok().flatten(),
        debug_reasoning: row.try_get::<i64, _>("debug_reasoning").unwrap_or(0) != 0,
        fallback_backend_ids: fallback_raw
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default(),
        retry_count: row.try_get::<i64, _>("retry_count").unwrap_or(2),
        timeout_ms: row.try_get::<i64, _>("timeout_ms").unwrap_or(120000),
        default_instruction: row.try_get("default_instruction").ok().flatten(),
        comments: row.try_get("comments").ok().flatten(),
        custom_headers: custom_headers_raw.and_then(|s| serde_json::from_str(&s).ok()),
        orchestrator_config: orch_raw.and_then(|s| serde_json::from_str(&s).ok()),
        group_id: row.try_get("group_id").ok().flatten(),
        group_name: row.try_get("group_name").ok().flatten(),
        effective_context_window: row
            .try_get::<Option<i64>, _>("context_window")
            .ok()
            .flatten()
            .filter(|&n| n > 0)
            .or_else(|| {
                let pt: String = row.try_get("provider_type").unwrap_or_default();
                let mid: String = row.try_get("model_id").unwrap_or_default();
                vcore_core::catalog::model_defaults(&pt, &mid)
                    .context_window
                    .or_else(|| detect_model_profile(&mid).map(|p| p.context_window))
            }),
        owner_user_id: row
            .try_get::<Option<String>, _>("effective_owner_user_id")
            .ok()
            .flatten()
            .or_else(|| row.try_get::<Option<String>, _>("owner_user_id").ok().flatten()),
        owner_name: row.try_get::<Option<String>, _>("owner_name").ok().flatten(),
        is_shared_with_me: false,
        can_edit: true,
        created_at: row.try_get("created_at").unwrap_or_default(),
        updated_at: row.try_get("updated_at").unwrap_or_default(),
    }
}

async fn resolve_backend_actor(
    state: &AppState,
    headers: &axum::http::HeaderMap,
) -> Option<(String, bool)> {
    match crate::artifacts::actor(state, headers).await {
        Ok(user) => Some((user.id, user.is_admin)),
        Err(_) => None,
    }
}

fn is_backend_owner(owner_user_id: Option<&str>, actor: Option<&(String, bool)>) -> bool {
    let Some((uid, is_admin)) = actor else {
        // Local unauthenticated fallback (tests / single-user local mode)
        return true;
    };
    match owner_user_id {
        Some(owner) if !owner.is_empty() => owner == uid.as_str(),
        // Legacy / seeded rows with NULL owner belong to the Host / admin user
        _ => *is_admin,
    }
}

async fn shared_backend_ids(
    pool: &sqlx::SqlitePool,
    user_id: &str,
) -> Result<(HashSet<String>, HashSet<String>), AppError> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT resource_type, resource_id FROM cowork_share_grants \
         WHERE resource_type IN ('ai_backend', 'ai_provider_group') \
           AND (subject_type = 'everyone' OR (subject_type = 'user' AND subject_id = ?))",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let mut backends = HashSet::new();
    let mut groups = HashSet::new();
    for (rtype, rid) in rows {
        if rtype == "ai_provider_group" {
            groups.insert(rid);
        } else {
            backends.insert(rid);
        }
    }
    Ok((backends, groups))
}

async fn fetch_provider_by_id(state: &AppState, id: &str) -> Result<ProviderDto, AppError> {
    let row = sqlx::query(
        "SELECT b.*, g.cli_default_mode, g.name AS group_name, g.oauth_json_encrypted AS group_oauth_json_encrypted, \
         g.oauth_account AS group_oauth_account, g.oauth_expires_at AS group_oauth_expires_at, \
         COALESCE(b.owner_user_id, g.owner_user_id) AS effective_owner_user_id, \
         COALESCE(NULLIF(u.display_name, ''), u.username) AS owner_name \
         FROM ai_backend_configs b \
         LEFT JOIN ai_provider_groups g ON g.id = b.group_id \
         LEFT JOIN cowork_users u ON u.id = COALESCE(b.owner_user_id, g.owner_user_id) \
         WHERE b.id = ?",
    )
    .bind(id)
    .fetch_optional(state.db.pool())
    .await?
    .ok_or_else(|| AppError::bad_request("AI backend not found"))?;
    Ok(row_to_provider_dto(&row))
}

pub(crate) async fn list_providers(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
) -> Result<Json<Vec<ProviderDto>>, AppError> {
    let actor = resolve_backend_actor(&state, &headers).await;
    let is_local = {
        let cfg = state.config.read().await;
        cfg.mode == vcore_core::AppMode::Local
    };
    let (shared_backends, shared_groups) = match &actor {
        Some((uid, _)) if !is_local => shared_backend_ids(state.db.pool(), uid).await?,
        _ => (HashSet::new(), HashSet::new()),
    };
    let rows = sqlx::query(
        "SELECT b.*, g.cli_default_mode, g.name AS group_name, g.oauth_json_encrypted AS group_oauth_json_encrypted, \
         g.oauth_account AS group_oauth_account, g.oauth_expires_at AS group_oauth_expires_at, \
         COALESCE(b.owner_user_id, g.owner_user_id) AS effective_owner_user_id, \
         COALESCE(NULLIF(u.display_name, ''), u.username) AS owner_name \
         FROM ai_backend_configs b \
         LEFT JOIN ai_provider_groups g ON g.id = b.group_id \
         LEFT JOIN cowork_users u ON u.id = COALESCE(b.owner_user_id, g.owner_user_id) \
         ORDER BY b.is_default DESC, b.is_active DESC, b.created_at ASC",
    )
    .fetch_all(state.db.pool())
    .await?;
    let mut out = Vec::with_capacity(rows.len());
    for row in &rows {
        let mut dto = row_to_provider_dto(row);
        if is_local {
            dto.can_edit = true;
            dto.is_shared_with_me = false;
            out.push(dto);
            continue;
        }
        let owned = is_backend_owner(dto.owner_user_id.as_deref(), actor.as_ref());
        let shared = shared_backends.contains(&dto.id)
            || dto
                .group_id
                .as_deref()
                .is_some_and(|gid| shared_groups.contains(gid));
        if owned || shared {
            dto.can_edit = owned;
            dto.is_shared_with_me = !owned;
            out.push(dto);
        }
    }
    Ok(Json(out))
}

pub(crate) async fn create_provider(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(req): Json<UpsertProviderReq>,
) -> Result<Json<ProviderDto>, AppError> {
    let actor = resolve_backend_actor(&state, &headers).await;
    let owner_user_id = actor.as_ref().map(|(uid, _)| uid.clone());
    let name = req
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Backend name is required"))?
        .to_string();
    let provider_type = req
        .provider_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("opencode_local")
        .to_string();
    let model_id = req
        .model_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            match provider_type.as_str() {
                "orchestrator" => "orchestrator",
                "opencode_go" => "deepseek-v4.1-flash",
                _ => "big-pickle",
            }
        })
        .to_string();

    let defaults = vcore_core::model_defaults(&provider_type, &model_id);
    let (default_thinking, default_thinking_level) = thinking_defaults_for(&provider_type, &model_id);

    let id = new_uuid_v7();
    let now = Utc::now().to_rfc3339();
    let api_type = req
        .api_type
        .unwrap_or_else(|| default_api_type(&provider_type).to_string());
    let base_url = clean_opt_str(req.base_url).or_else(|| match provider_type.as_str() {
        "opencode_zen" => Some("https://opencode.ai/inference/openai/v1".to_string()),
        "opencode_go" => Some("https://opencode.ai/zen/go/v1".to_string()),
        _ => None,
    });
    let is_default = req.is_default.unwrap_or(false);

    let mut api_key_encrypted = match req.api_key.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(raw) => Some(
            seal(&state.master_key, raw.trim().as_bytes())
                .map_err(|e| AppError::internal(e.to_string()))?,
        ),
        None => None,
    };

    let mut auth_mode = oauth_routes::normalize_auth_mode(req.auth_mode.as_deref());
    let mut oauth_encrypted: Option<String> = None;
    let mut oauth_account: Option<String> = None;
    let mut oauth_expires_at: Option<String> = None;

    if let Some(attempt_id) = clean_opt_str(req.oauth_attempt_id.clone()) {
        let cred = oauth_routes::consume_attempt_credential(&attempt_id, &provider_type).await?;
        oauth_encrypted = Some(
            oauth_routes::encrypt_credential(&state.master_key, &cred)
                .map_err(AppError::internal)?,
        );
        oauth_account = cred.account.clone();
        oauth_expires_at = oauth_routes::expiry_iso(&cred);
        auth_mode = oauth_routes::AUTH_MODE_OAUTH.to_string();
    }

    if api_key_encrypted.is_none()
        || (auth_mode == oauth_routes::AUTH_MODE_OAUTH && oauth_encrypted.is_none())
    {
        if let Some(src_id) = clean_opt_str(req.copy_secrets_from.clone()) {
            let src_row = sqlx::query(
                "SELECT b.api_key_encrypted, b.oauth_json_encrypted, b.oauth_account, b.oauth_expires_at, \
                 COALESCE(b.owner_user_id, g.owner_user_id) AS effective_owner_user_id \
                 FROM ai_backend_configs b LEFT JOIN ai_provider_groups g ON g.id = b.group_id WHERE b.id = ?",
            )
            .bind(&src_id)
            .fetch_optional(state.db.pool())
            .await?;
            if let Some(row) = src_row {
                let src_owner: Option<String> = row.try_get("effective_owner_user_id").ok().flatten();
                if !is_backend_owner(src_owner.as_deref(), actor.as_ref()) {
                    return Err(AppError::forbidden(
                        "Cannot copy credentials from a shared AI backend you do not own",
                    ));
                }
                if api_key_encrypted.is_none() {
                    api_key_encrypted = row.try_get("api_key_encrypted").ok().flatten();
                }
                if oauth_encrypted.is_none() {
                    oauth_encrypted = row.try_get("oauth_json_encrypted").ok().flatten();
                    oauth_account = row.try_get("oauth_account").ok().flatten();
                    oauth_expires_at = row.try_get("oauth_expires_at").ok().flatten();
                }
            }
        }
    }

    if auth_mode == oauth_routes::AUTH_MODE_OAUTH {
        let Some(enc) = oauth_encrypted.as_deref() else {
            return Err(AppError::bad_request(
                "Sign in with OAuth before saving this backend, or switch authentication to API key.",
            ));
        };
        let cred = oauth_routes::decrypt_credential(&state.master_key, enc).ok_or_else(|| {
            AppError::bad_request("Stored OAuth credential is unreadable. Sign in again.")
        })?;
        if cred.provider_type != provider_type {
            return Err(AppError::bad_request(
                "The OAuth sign-in belongs to a different provider type. Sign in again for this provider.",
            ));
        }
    }

    if is_default {
        if let Some((uid, is_admin)) = &actor {
            sqlx::query(
                "UPDATE ai_backend_configs SET is_default = 0 \
                 WHERE owner_user_id = ? OR (? = 1 AND owner_user_id IS NULL)",
            )
            .bind(uid)
            .bind(if *is_admin { 1_i64 } else { 0_i64 })
            .execute(state.db.pool())
            .await?;
        } else {
            sqlx::query("UPDATE ai_backend_configs SET is_default = 0")
                .execute(state.db.pool())
                .await?;
        }
    }

    let fallback_json = req
        .fallback_backend_ids
        .as_ref()
        .map(|v| serde_json::to_string(v).unwrap_or_else(|_| "[]".into()));
    let headers_json = normalize_custom_headers(req.custom_headers.as_ref(), &provider_type)?;
    let orch_json = req
        .orchestrator_config
        .as_ref()
        .filter(|v| !v.is_null())
        .map(|v| v.to_string());

    sqlx::query(
        r#"
        INSERT INTO ai_backend_configs (
            id, code, name, provider_type, api_type, base_url, use_full_url, model_id,
            custom_headers_json, api_key_encrypted, auth_mode, oauth_json_encrypted,
            oauth_account, oauth_expires_at, is_vision, supports_pdf, supports_audio,
            supports_video, supports_image_gen, vision_proxy_backend_id, pdf_proxy_backend_id,
            audio_proxy_backend_id, video_proxy_backend_id, image_gen_proxy_backend_id,
            video_gen_proxy_backend_id, max_tokens, context_window, temperature, top_p, seed,
            thinking, thinking_level, thinking_profile, debug_reasoning, fallback_backend_ids_json,
            orchestrator_config_json, retry_count, timeout_ms, default_instruction, comments,
            is_active, is_default, owner_user_id, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        "#,
    )
    .bind(&id)
    .bind(clean_opt_str(req.code))
    .bind(&name)
    .bind(&provider_type)
    .bind(&api_type)
    .bind(&base_url)
    .bind(if req.use_full_url.unwrap_or(false) { 1 } else { 0 })
    .bind(&model_id)
    .bind(headers_json)
    .bind(api_key_encrypted)
    .bind(&auth_mode)
    .bind(&oauth_encrypted)
    .bind(&oauth_account)
    .bind(&oauth_expires_at)
    .bind(if req.is_vision.unwrap_or(defaults.is_vision) { 1 } else { 0 })
    .bind(if req.supports_pdf.unwrap_or(defaults.supports_pdf) { 1 } else { 0 })
    .bind(if req.supports_audio.unwrap_or(defaults.supports_audio) { 1 } else { 0 })
    .bind(if req.supports_video.unwrap_or(defaults.supports_video) { 1 } else { 0 })
    .bind(if req.supports_image_gen.unwrap_or(defaults.supports_image_gen) { 1 } else { 0 })
    .bind(clean_opt_str(req.vision_proxy_backend_id))
    .bind(clean_opt_str(req.pdf_proxy_backend_id))
    .bind(clean_opt_str(req.audio_proxy_backend_id))
    .bind(clean_opt_str(req.video_proxy_backend_id))
    .bind(clean_opt_str(req.image_gen_proxy_backend_id))
    .bind(clean_opt_str(req.video_gen_proxy_backend_id))
    .bind(req.max_tokens.or(defaults.max_tokens))
    .bind(req.context_window.or(defaults.context_window))
    .bind(req.temperature.flatten())
    .bind(req.top_p.flatten())
    .bind(req.seed.flatten())
    .bind(if req.thinking.unwrap_or(default_thinking) { 1 } else { 0 })
    .bind(clean_opt_str(req.thinking_level).or(default_thinking_level))
    .bind(clean_opt_str(req.thinking_profile))
    .bind(if req.debug_reasoning.unwrap_or(false) { 1 } else { 0 })
    .bind(fallback_json)
    .bind(orch_json)
    .bind(req.retry_count.unwrap_or(1).clamp(0, 10))
    .bind(req.timeout_ms.unwrap_or(120000).max(0))
    .bind(clean_opt_str(req.default_instruction))
    .bind(clean_opt_str(req.comments))
    .bind(if req.is_active.unwrap_or(true) { 1 } else { 0 })
    .bind(if is_default { 1 } else { 0 })
    .bind(&owner_user_id)
    .bind(&now)
    .bind(&now)
    .execute(state.db.pool())
    .await?;

    Ok(Json(fetch_provider_by_id(&state, &id).await?))
}

pub(crate) async fn update_provider(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<UpsertProviderReq>,
) -> Result<Json<ProviderDto>, AppError> {
    let actor = resolve_backend_actor(&state, &headers).await;
    let cur = fetch_provider_by_id(&state, &id).await?;
    let is_local = state.config.read().await.mode == vcore_core::AppMode::Local;
    if !is_local && !is_backend_owner(cur.owner_user_id.as_deref(), actor.as_ref()) {
        return Err(AppError::forbidden(
            "Only the owner can modify this AI backend",
        ));
    }
    let now = Utc::now().to_rfc3339();

    let is_default = req.is_default.unwrap_or(cur.is_default);
    if is_default {
        if let Some((uid, is_admin)) = &actor {
            sqlx::query(
                "UPDATE ai_backend_configs SET is_default = 0 \
                 WHERE owner_user_id = ? OR (? = 1 AND owner_user_id IS NULL)",
            )
            .bind(uid)
            .bind(if *is_admin { 1_i64 } else { 0_i64 })
            .execute(state.db.pool())
            .await?;
        } else {
            sqlx::query("UPDATE ai_backend_configs SET is_default = 0")
                .execute(state.db.pool())
                .await?;
        }
    }

    let effective_provider_type =
        clean_opt_str(req.provider_type.clone()).unwrap_or_else(|| cur.provider_type.clone());

    let secret_row = sqlx::query(
        "SELECT api_key_encrypted, auth_mode, oauth_json_encrypted, oauth_account, oauth_expires_at, group_id FROM ai_backend_configs WHERE id = ?",
    )
    .bind(&id)
    .fetch_one(state.db.pool())
    .await?;
    let mut next_enc: Option<String> = secret_row.try_get("api_key_encrypted").ok().flatten();
    if req.clear_api_key.unwrap_or(false) {
        next_enc = None;
    } else if let Some(raw) = req.api_key.as_deref().filter(|s| !s.trim().is_empty()) {
        next_enc = Some(
            seal(&state.master_key, raw.trim().as_bytes())
                .map_err(|e| AppError::internal(e.to_string()))?,
        );
    }

    let cur_auth_mode: String = secret_row
        .try_get("auth_mode")
        .unwrap_or_else(|_| "api_key".to_string());
    let mut next_auth_mode = match req.auth_mode.as_deref() {
        Some(v) => oauth_routes::normalize_auth_mode(Some(v)),
        None => oauth_routes::normalize_auth_mode(Some(&cur_auth_mode)),
    };
    let mut next_oauth_enc: Option<String> =
        secret_row.try_get("oauth_json_encrypted").ok().flatten();
    let mut next_oauth_account: Option<String> = secret_row.try_get("oauth_account").ok().flatten();
    let mut next_oauth_expires: Option<String> =
        secret_row.try_get("oauth_expires_at").ok().flatten();
    if req.clear_oauth.unwrap_or(false) {
        next_oauth_enc = None;
        next_oauth_account = None;
        next_oauth_expires = None;
    }
    if let Some(attempt_id) = clean_opt_str(req.oauth_attempt_id.clone()) {
        let cred =
            oauth_routes::consume_attempt_credential(&attempt_id, &effective_provider_type)
                .await?;
        next_oauth_enc = Some(
            oauth_routes::encrypt_credential(&state.master_key, &cred)
                .map_err(AppError::internal)?,
        );
        next_oauth_account = cred.account.clone();
        next_oauth_expires = oauth_routes::expiry_iso(&cred);
        next_auth_mode = oauth_routes::AUTH_MODE_OAUTH.to_string();
    }
    if next_auth_mode == oauth_routes::AUTH_MODE_OAUTH {
        // A group child inherits the group's sign-in (resolve_backend_oauth does
        // the same at run time); without this fallback saving any grouped OAuth
        // model failed with "Sign in with OAuth before saving this backend".
        let mut credential_enc = next_oauth_enc.clone();
        if credential_enc.as_deref().map(|s| s.is_empty()).unwrap_or(true)
            && !req.clear_oauth.unwrap_or(false)
        {
            let group_id: Option<String> = secret_row.try_get("group_id").ok().flatten();
            if let Some(gid) = group_id.filter(|s| !s.trim().is_empty()) {
                let group_row = sqlx::query("SELECT oauth_json_encrypted FROM ai_provider_groups WHERE id = ?")
                    .bind(&gid)
                    .fetch_optional(state.db.pool())
                    .await?;
                credential_enc = group_row.and_then(|row| row.try_get("oauth_json_encrypted").ok().flatten());
            }
        }
        let Some(enc) = credential_enc.as_deref().filter(|s| !s.is_empty()) else {
            return Err(AppError::bad_request(
                "Sign in with OAuth before saving this backend, or switch authentication to API key.",
            ));
        };
        let cred = oauth_routes::decrypt_credential(&state.master_key, enc).ok_or_else(|| {
            AppError::bad_request("Stored OAuth credential is unreadable. Sign in again.")
        })?;
        if cred.provider_type != effective_provider_type {
            return Err(AppError::bad_request(
                "The OAuth sign-in belongs to a different provider type. Sign in again for this provider.",
            ));
        }
    }

    let next_fallbacks = req
        .fallback_backend_ids
        .unwrap_or(cur.fallback_backend_ids);
    let next_orch = req.orchestrator_config.or(cur.orchestrator_config);
    let headers_json = if req.custom_headers.is_some() {
        normalize_custom_headers(req.custom_headers.as_ref(), &effective_provider_type)?
    } else if effective_provider_type == "opencode_go" {
        normalize_custom_headers(cur.custom_headers.as_ref(), &effective_provider_type)?
    } else {
        cur.custom_headers
            .as_ref()
            .filter(|v| !v.is_null())
            .map(|v| v.to_string())
    };

    sqlx::query(
        r#"
        UPDATE ai_backend_configs SET
            code = ?, name = ?, provider_type = ?, api_type = ?, base_url = ?, use_full_url = ?,
            model_id = ?, custom_headers_json = ?, api_key_encrypted = ?, auth_mode = ?,
            oauth_json_encrypted = ?, oauth_account = ?, oauth_expires_at = ?, is_vision = ?,
            supports_pdf = ?, supports_audio = ?, supports_video = ?, supports_image_gen = ?,
            vision_proxy_backend_id = ?, pdf_proxy_backend_id = ?, audio_proxy_backend_id = ?,
            video_proxy_backend_id = ?, image_gen_proxy_backend_id = ?, video_gen_proxy_backend_id = ?,
            max_tokens = ?, context_window = ?, temperature = ?, top_p = ?, seed = ?,
            thinking = ?, thinking_level = ?, thinking_profile = ?, debug_reasoning = ?,
            fallback_backend_ids_json = ?, orchestrator_config_json = ?, retry_count = ?,
            timeout_ms = ?, default_instruction = ?, comments = ?, is_active = ?, is_default = ?,
            updated_at = ?
        WHERE id = ?
        "#,
    )
    .bind(req.code.or(cur.code))
    .bind(clean_opt_str(req.name).unwrap_or(cur.name))
    .bind(&effective_provider_type)
    .bind(clean_opt_str(req.api_type).unwrap_or(cur.api_type))
    .bind(if req.base_url.is_some() { clean_opt_str(req.base_url) } else { cur.base_url })
    .bind(if req.use_full_url.unwrap_or(cur.use_full_url) { 1 } else { 0 })
    .bind(clean_opt_str(req.model_id).unwrap_or(cur.model_id))
    .bind(headers_json)
    .bind(next_enc)
    .bind(&next_auth_mode)
    .bind(&next_oauth_enc)
    .bind(&next_oauth_account)
    .bind(&next_oauth_expires)
    .bind(if req.is_vision.unwrap_or(cur.is_vision) { 1 } else { 0 })
    .bind(if req.supports_pdf.unwrap_or(cur.supports_pdf) { 1 } else { 0 })
    .bind(if req.supports_audio.unwrap_or(cur.supports_audio) { 1 } else { 0 })
    .bind(if req.supports_video.unwrap_or(cur.supports_video) { 1 } else { 0 })
    .bind(if req.supports_image_gen.unwrap_or(cur.supports_image_gen) { 1 } else { 0 })
    .bind(if req.vision_proxy_backend_id.is_some() { clean_opt_str(req.vision_proxy_backend_id) } else { cur.vision_proxy_backend_id })
    .bind(if req.pdf_proxy_backend_id.is_some() { clean_opt_str(req.pdf_proxy_backend_id) } else { cur.pdf_proxy_backend_id })
    .bind(if req.audio_proxy_backend_id.is_some() { clean_opt_str(req.audio_proxy_backend_id) } else { cur.audio_proxy_backend_id })
    .bind(if req.video_proxy_backend_id.is_some() { clean_opt_str(req.video_proxy_backend_id) } else { cur.video_proxy_backend_id })
    .bind(if req.image_gen_proxy_backend_id.is_some() { clean_opt_str(req.image_gen_proxy_backend_id) } else { cur.image_gen_proxy_backend_id })
    .bind(if req.video_gen_proxy_backend_id.is_some() { clean_opt_str(req.video_gen_proxy_backend_id) } else { cur.video_gen_proxy_backend_id })
    .bind(req.max_tokens.or(cur.max_tokens))
    .bind(req.context_window.or(cur.context_window))
    .bind(match req.temperature { Some(v) => v, None => cur.temperature })
    .bind(match req.top_p { Some(v) => v, None => cur.top_p })
    .bind(match req.seed { Some(v) => v, None => cur.seed })
    .bind(if req.thinking.unwrap_or(cur.thinking) { 1 } else { 0 })
    .bind(if req.thinking_level.is_some() { clean_opt_str(req.thinking_level) } else { cur.thinking_level })
    .bind(if req.thinking_profile.is_some() { clean_opt_str(req.thinking_profile) } else { cur.thinking_profile })
    .bind(if req.debug_reasoning.unwrap_or(cur.debug_reasoning) { 1 } else { 0 })
    .bind(serde_json::to_string(&next_fallbacks).unwrap_or_else(|_| "[]".into()))
    .bind(next_orch.filter(|v| !v.is_null()).map(|v| v.to_string()))
    .bind(req.retry_count.unwrap_or(cur.retry_count).clamp(0, 10))
    .bind(req.timeout_ms.unwrap_or(cur.timeout_ms).max(0))
    .bind(if req.default_instruction.is_some() { clean_opt_str(req.default_instruction) } else { cur.default_instruction })
    .bind(if req.comments.is_some() { clean_opt_str(req.comments) } else { cur.comments })
    .bind(if req.is_active.unwrap_or(cur.is_active) { 1 } else { 0 })
    .bind(if is_default { 1 } else { 0 })
    .bind(&now)
    .bind(&id)
    .execute(state.db.pool())
    .await?;

    Ok(Json(fetch_provider_by_id(&state, &id).await?))
}

pub(crate) async fn delete_provider(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let actor = resolve_backend_actor(&state, &headers).await;
    let is_local = state.config.read().await.mode == vcore_core::AppMode::Local;
    if !is_local {
        let cur = fetch_provider_by_id(&state, &id).await?;
        if !is_backend_owner(cur.owner_user_id.as_deref(), actor.as_ref()) {
            return Err(AppError::forbidden(
                "Only the owner can delete this AI backend",
            ));
        }
    }
    sqlx::query("DELETE FROM cowork_share_grants WHERE resource_type = 'ai_backend' AND resource_id = ?")
        .bind(&id)
        .execute(state.db.pool())
        .await?;
    sqlx::query("DELETE FROM ai_backend_configs WHERE id = ?")
        .bind(&id)
        .execute(state.db.pool())
        .await?;
    Ok(Json(json!({ "ok": true })))
}

async fn decrypt_backend_secret(state: &AppState, row: &SqliteRow) -> String {
    let cred_id: Option<String> = row.try_get("credential_id").ok().flatten();
    let enc_key: Option<String> = row.try_get("api_key_encrypted").ok().flatten();
    let shared_enc = if let Some(cid) = &cred_id {
        let found: Option<(String,)> =
            sqlx::query_as("SELECT credential_encrypted FROM external_credentials WHERE id = ?")
                .bind(cid)
                .fetch_optional(state.db.pool())
                .await
                .unwrap_or(None);
        found.map(|(s,)| s)
    } else {
        None
    };

    shared_enc
        .as_deref()
        .or(enc_key.as_deref())
        .and_then(|s| open(&state.master_key, s).ok())
        .and_then(|b| String::from_utf8(b).ok())
        .unwrap_or_default()
}

pub(crate) async fn row_to_resolved(state: &AppState, row: &SqliteRow) -> ResolvedBackend {
    let dto = row_to_provider_dto(row);
    let mut custom_headers = parse_headers_map(&dto.custom_headers);
    let api_key = if dto.auth_mode == oauth_routes::AUTH_MODE_OAUTH {
        match oauth_routes::resolve_backend_oauth(state, row).await {
            Some(cred) => {
                if dto.provider_type == "openai_codex" {
                    if let Some(acc) = cred.account_id.as_deref().filter(|s| !s.is_empty()) {
                        custom_headers
                            .get_or_insert_with(HashMap::new)
                            .insert("ChatGPT-Account-Id".to_string(), acc.to_string());
                    }
                } else if dto.provider_type == "opencode_zen" || dto.provider_type == "opencode_go" {
                    if let Some(org) = cred.account_id.as_deref().filter(|s| !s.is_empty()) {
                        custom_headers
                            .get_or_insert_with(HashMap::new)
                            .insert("x-org-id".to_string(), org.to_string());
                    }
                }
                cred.access_token
            }
            None => String::new(),
        }
    } else {
        decrypt_backend_secret(state, row).await
    };
    ResolvedBackend {
        id: dto.id,
        name: dto.name,
        provider_type: dto.provider_type.clone(),
        api_type: WireApiType::from_str_lossy(&dto.api_type),
        base_url: dto.base_url,
        use_full_url: dto.use_full_url,
        api_key,
        model_id: dto.model_id,
        custom_headers,
        max_tokens: dto.max_tokens.map(|v| v.clamp(1, u32::MAX as i64) as u32),
        temperature: dto.temperature.map(|v| v as f32),
        top_p: dto.top_p.map(|v| v as f32),
        seed: dto.seed,
        thinking_level: dto.thinking_level,
        thinking_profile: dto.thinking_profile,
        timeout_ms: (dto.timeout_ms > 0).then_some(dto.timeout_ms as u64),
        default_instruction: dto.default_instruction,
    }
}

pub(crate) struct ResolvedRunBackends {
    pub primary: ResolvedBackend,
    pub fallbacks: Vec<ResolvedBackend>,
    pub retry_count: u32,
    pub orchestrator_prompt: Option<String>,
    /// Drawing backend for `generate_image`, gated by the chat backend's
    /// Image Gen Tool capability and routed through the configured proxy.
    pub image_gen: Option<vcore_llm::ImageGenConfig>,
    /// Media capability gates + resolved proxy backends for the primary run.
    pub media: MediaSetup,
    /// Media setups aligned with `fallbacks` by index.
    pub fallback_media: Vec<MediaSetup>,
}

/// Resolves the backend that draws `generate_image` pictures for a chat run
/// (Cowork / OpenChamber parity).
///
/// - `supports_image_gen` on the chat backend is the GATE: unchecked = `None`
///   and the tool is never registered.
/// - An explicitly configured `image_gen_proxy_backend_id` wins over the chat
///   backend drawing itself; a stale/invalid proxy falls back to the chat
///   backend when that one is OpenAI Codex, otherwise the first active OpenAI
///   Codex backend is used automatically so `generate_image` still works
///   (the only drawing transport is Codex).
/// - For an orchestrator, the coordinator row's gate/proxy also qualifies.
/// - The transport only exists for OpenAI Codex today; other provider types
///   keep the tool and fail with an explanation when called, so a config
///   mistake is visible instead of silently removing the tool.
async fn resolve_image_gen(
    state: &AppState,
    own_row: &SqliteRow,
    coord_row: Option<&SqliteRow>,
) -> Option<vcore_llm::ImageGenConfig> {
    let own = row_to_provider_dto(own_row);
    let coord = coord_row.map(row_to_provider_dto);
    let gate = own.supports_image_gen
        || coord.as_ref().is_some_and(|c| c.supports_image_gen);
    if !gate {
        return None;
    }
    let proxy_id = [
        own.image_gen_proxy_backend_id.as_deref(),
        coord.as_ref().and_then(|c| c.image_gen_proxy_backend_id.as_deref()),
    ]
    .into_iter()
    .flatten()
    .map(str::trim)
    .find(|s| !s.is_empty())
    .map(str::to_string);

    let mut target_row: Option<SqliteRow> = None;
    if let Some(pid) = &proxy_id {
        match sqlx::query("SELECT * FROM ai_backend_configs WHERE id = ?")
            .bind(pid)
            .fetch_optional(state.db.pool())
            .await
        {
            Ok(Some(found)) => {
                let tdto = row_to_provider_dto(&found);
                if tdto.is_active && tdto.provider_type != "orchestrator" && tdto.supports_image_gen {
                    target_row = Some(found);
                } else {
                    tracing::warn!(proxy = %tdto.name, "image generation proxy is inactive, virtual or lacks Image Gen Tool - drawing with the chat backend itself");
                }
            }
            Ok(None) => {
                tracing::warn!(proxy = %pid, "image generation proxy not found - drawing with the chat backend itself");
            }
            Err(e) => {
                tracing::warn!(proxy = %pid, "image generation proxy lookup failed: {e}");
            }
        }
    }
    let fallback_row = coord_row.unwrap_or(own_row);
    // The chat backend cannot draw (it is not OpenAI Codex) and the stored
    // proxy is missing/stale/ineligible: auto-delegate to an active Codex row
    // (preferring one whose Image Gen Tool is already ticked and whose group
    // has an OAuth credential) so generate_image works without manual proxy
    // fiddling instead of erroring on every call.
    let chat_draws = coord
        .as_ref()
        .map(|c| c.provider_type == "openai_codex")
        .unwrap_or(own.provider_type == "openai_codex");
    if target_row.is_none() && !chat_draws {
        match sqlx::query(
            "SELECT b.* FROM ai_backend_configs b \
             LEFT JOIN ai_provider_groups g ON g.id = b.group_id \
             WHERE b.is_active = 1 AND b.provider_type = 'openai_codex' \
             ORDER BY b.supports_image_gen DESC, \
               CASE WHEN COALESCE(b.oauth_json_encrypted, '') <> '' OR COALESCE(g.oauth_json_encrypted, '') <> '' THEN 0 ELSE 1 END, \
               b.is_default DESC, b.created_at ASC LIMIT 1",
        )
        .fetch_optional(state.db.pool())
        .await
        {
            Ok(Some(found)) => {
                let dto = row_to_provider_dto(&found);
                tracing::info!(
                    codex = %dto.name,
                    chat = %own.name,
                    "generate_image auto-delegated to active OpenAI Codex backend"
                );
                target_row = Some(found);
            }
            Ok(None) => {
                tracing::warn!(
                    chat = %own.name,
                    "generate_image: chat backend cannot draw and no active OpenAI Codex backend is configured"
                );
            }
            Err(e) => {
                tracing::warn!(chat = %own.name, "generate_image: Codex auto-delegation lookup failed: {e}");
            }
        }
    }
    let target_ref = target_row.as_ref().unwrap_or(fallback_row);
    let rb = row_to_resolved(state, target_ref).await;
    Some(vcore_llm::ImageGenConfig {
        id: rb.id,
        name: rb.name,
        provider_type: rb.provider_type,
        base_url: rb.base_url,
        api_key: rb.api_key,
        model_id: rb.model_id,
        custom_headers: rb.custom_headers,
        // A drawing takes far longer than a chat turn; the stored chat timeout
        // must not kill a slow render (Cowork also floors this at 180s).
        timeout_ms: Some(rb.timeout_ms.unwrap_or(180_000).max(180_000)),
    })
}

/// Resolves one media proxy target for a modality.
///
/// Cowork parity rules: the proxy target must be an active, callable (not
/// orchestrator) backend that has the matching capability flag ON and is not
/// itself delegated to another proxy. Anything else is logged and ignored so
/// the chat falls back to native delivery (or an explicit note).
async fn resolve_proxy_target(
    state: &AppState,
    proxy_id: Option<&str>,
    kind: vcore_llm::MediaKind,
) -> Option<ResolvedBackend> {
    let pid = proxy_id.map(str::trim).filter(|s| !s.is_empty())?;
    let row = match sqlx::query("SELECT * FROM ai_backend_configs WHERE id = ?")
        .bind(pid)
        .fetch_optional(state.db.pool())
        .await
    {
        Ok(Some(r)) => r,
        Ok(None) => {
            tracing::warn!(proxy = %pid, kind = kind.label(), "media proxy backend not found - proxy ignored");
            return None;
        }
        Err(e) => {
            tracing::warn!(proxy = %pid, kind = kind.label(), error = %e, "media proxy lookup failed - proxy ignored");
            return None;
        }
    };
    let dto = row_to_provider_dto(&row);
    if !dto.is_active || dto.provider_type == "orchestrator" {
        tracing::warn!(proxy = %dto.name, kind = kind.label(), "media proxy is not an active callable backend - proxy ignored");
        return None;
    }
    let capable = match kind {
        vcore_llm::MediaKind::Image => dto.is_vision,
        vcore_llm::MediaKind::Pdf => dto.supports_pdf,
        vcore_llm::MediaKind::Audio => dto.supports_audio,
        vcore_llm::MediaKind::Video => dto.supports_video,
        vcore_llm::MediaKind::Other => false,
    };
    if !capable {
        tracing::warn!(proxy = %dto.name, kind = kind.label(), "media proxy target lacks the matching capability flag - proxy ignored");
        return None;
    }
    let chains = match kind {
        vcore_llm::MediaKind::Image => dto.vision_proxy_backend_id.as_deref(),
        vcore_llm::MediaKind::Pdf => dto.pdf_proxy_backend_id.as_deref(),
        vcore_llm::MediaKind::Audio => dto.audio_proxy_backend_id.as_deref(),
        vcore_llm::MediaKind::Video => dto.video_proxy_backend_id.as_deref(),
        vcore_llm::MediaKind::Other => None,
    }
    .map(str::trim)
    .is_some_and(|s| !s.is_empty());
    if chains {
        tracing::warn!(proxy = %dto.name, kind = kind.label(), "media proxy target is itself delegated to another proxy - proxy ignored");
        return None;
    }
    Some(row_to_resolved(state, &row).await)
}

/// Builds the media plan for one chat backend row.
///
/// `chat_row` is the effective backend that answers the chat (the coordinator
/// row for an orchestrator); `orch_row` is the orchestrator wrapper whose
/// proxy ids act as fallbacks. A modality's proxy is only resolved while that
/// modality's capability is on - the checkbox is the gate.
async fn resolve_media_setup(
    state: &AppState,
    chat_row: &SqliteRow,
    orch_row: Option<&SqliteRow>,
) -> MediaSetup {
    let chat = row_to_provider_dto(chat_row);
    let orch = orch_row.map(row_to_provider_dto);
    let caps = vcore_llm::MediaCaps {
        vision: chat.is_vision,
        pdf: chat.supports_pdf,
        audio: chat.supports_audio,
        video: chat.supports_video,
    };
    let pick = |own: &Option<String>, fallback: Option<&Option<String>>| -> Option<String> {
        let a = own.as_deref().map(str::trim).filter(|s| !s.is_empty());
        let b = fallback
            .and_then(|f| f.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        a.or(b).map(str::to_string)
    };
    let vision_proxy = if caps.vision {
        resolve_proxy_target(
            state,
            pick(
                &chat.vision_proxy_backend_id,
                orch.as_ref().map(|o| &o.vision_proxy_backend_id),
            )
            .as_deref(),
            vcore_llm::MediaKind::Image,
        )
        .await
    } else {
        None
    };
    let pdf_proxy = if caps.pdf {
        resolve_proxy_target(
            state,
            pick(
                &chat.pdf_proxy_backend_id,
                orch.as_ref().map(|o| &o.pdf_proxy_backend_id),
            )
            .as_deref(),
            vcore_llm::MediaKind::Pdf,
        )
        .await
    } else {
        None
    };
    let audio_proxy = if caps.audio {
        resolve_proxy_target(
            state,
            pick(
                &chat.audio_proxy_backend_id,
                orch.as_ref().map(|o| &o.audio_proxy_backend_id),
            )
            .as_deref(),
            vcore_llm::MediaKind::Audio,
        )
        .await
    } else {
        None
    };
    let video_proxy = if caps.video {
        resolve_proxy_target(
            state,
            pick(
                &chat.video_proxy_backend_id,
                orch.as_ref().map(|o| &o.video_proxy_backend_id),
            )
            .as_deref(),
            vcore_llm::MediaKind::Video,
        )
        .await
    } else {
        None
    };
    MediaSetup { caps, vision_proxy, pdf_proxy, audio_proxy, video_proxy }
}

pub(crate) async fn resolve_run_backends(
    state: &AppState,
    provider_id: Option<&str>,
) -> Result<ResolvedRunBackends, AppError> {
    let primary_row = if let Some(pid) = provider_id.filter(|s| !s.trim().is_empty()) {
        sqlx::query("SELECT * FROM ai_backend_configs WHERE id = ?")
            .bind(pid)
            .fetch_optional(state.db.pool())
            .await?
    } else {
        sqlx::query("SELECT * FROM ai_backend_configs WHERE is_active = 1 ORDER BY is_default DESC, created_at ASC LIMIT 1")
            .fetch_optional(state.db.pool())
            .await?
    };

    let Some(row) = primary_row else {
        return Err(AppError::bad_request(
            "No AI provider configured yet. Add one in Settings -> AI Backends.",
        ));
    };

    let dto = row_to_provider_dto(&row);
    let mut visited = HashSet::new();
    visited.insert(dto.id.clone());

    let mut orchestrator_prompt: Option<String> = None;
    let mut effective_dto = dto.clone();
    let image_gen: Option<vcore_llm::ImageGenConfig>;
    let media: MediaSetup;
    let primary = if dto.provider_type == "orchestrator" {
        let orch = dto.orchestrator_config.as_ref().ok_or_else(|| {
            AppError::bad_request("Orchestrator backend is missing orchestratorConfig.")
        })?;
        let coord_id = orch
            .get("coordinatorBackendId")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| AppError::bad_request("Orchestrator requires coordinatorBackendId."))?;
        let coord_row = sqlx::query("SELECT * FROM ai_backend_configs WHERE id = ?")
            .bind(coord_id)
            .fetch_optional(state.db.pool())
            .await?
            .ok_or_else(|| AppError::bad_request("Orchestrator coordinator backend not found."))?;
        effective_dto = row_to_provider_dto(&coord_row);
        visited.insert(effective_dto.id.clone());

        let max_par = orch.get("maxParallelSubagents").and_then(|v| v.as_i64()).unwrap_or(4);
        let max_depth = orch.get("maxDepth").and_then(|v| v.as_i64()).unwrap_or(2);
        let auto_plan = orch.get("autoPlan").and_then(|v| v.as_bool()).unwrap_or(true);
        let allow_swarm = orch.get("allowSwarm").and_then(|v| v.as_bool()).unwrap_or(true);
        let custom_orch = orch.get("orchestratorPrompt").and_then(|v| v.as_str()).unwrap_or("").trim();

        let mut note = format!(
            "[Multi-Model Orchestrator Mode Active]\nCoordinator: {} ({})\nMax parallel subagents: {max_par}, max depth: {max_depth}, auto-plan: {auto_plan}, allow /swarm: {allow_swarm}.",
            effective_dto.name, effective_dto.model_id
        );
        for (label, key) in [
            ("Research", "researchBackendId"),
            ("Coder", "coderBackendId"),
            ("Browser", "browserBackendId"),
            ("Verifier", "verifierBackendId"),
        ] {
            if let Some(wid) = orch.get(key).and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                note.push_str(&format!("\nRole {label} routed to backend `{wid}`."));
            }
        }
        if !custom_orch.is_empty() {
            note.push_str(&format!("\n\n{custom_orch}"));
        }
        orchestrator_prompt = Some(note);
        image_gen = resolve_image_gen(state, &row, Some(&coord_row)).await;
        media = resolve_media_setup(state, &coord_row, Some(&row)).await;
        row_to_resolved(state, &coord_row).await
    } else {
        image_gen = resolve_image_gen(state, &row, None).await;
        media = resolve_media_setup(state, &row, None).await;
        row_to_resolved(state, &row).await
    };

    // Merge fallback chains from the wrapper/primary backend and effective coordinator backend.
    let mut fallback_ids = dto.fallback_backend_ids.clone();
    if effective_dto.id != dto.id {
        fallback_ids.extend(effective_dto.fallback_backend_ids.clone());
    }

    let mut fallbacks = Vec::new();
    let mut fallback_media = Vec::new();
    for fid in fallback_ids {
        if !visited.insert(fid.clone()) {
            continue;
        }
        if let Some(fb_row) = sqlx::query("SELECT * FROM ai_backend_configs WHERE id = ? AND is_active = 1")
            .bind(&fid)
            .fetch_optional(state.db.pool())
            .await?
        {
            let fb_dto = row_to_provider_dto(&fb_row);
            if fb_dto.provider_type != "orchestrator" {
                fallback_media.push(resolve_media_setup(state, &fb_row, None).await);
                fallbacks.push(row_to_resolved(state, &fb_row).await);
            }
        }
    }

    Ok(ResolvedRunBackends {
        primary,
        fallbacks,
        retry_count: dto.retry_count.max(effective_dto.retry_count).clamp(0, 5) as u32,
        orchestrator_prompt,
        image_gen,
        media,
        fallback_media,
    })
}

pub(crate) async fn test_provider(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let resolved = resolve_run_backends(&state, Some(&id)).await?;
    let p = resolved.primary;
    let started = std::time::Instant::now();
    if p.provider_type == "opencode_local" {
        return match state.opencode.test_live(&p.model_id).await {
            Ok(reply) => Ok(Json(json!({
                "ok": true,
                "modelId": p.model_id,
                "latencyMs": started.elapsed().as_millis() as u64,
                "reply": reply,
            }))),
            Err(e) => Ok(Json(json!({
                "ok": false,
                "modelId": p.model_id,
                "latencyMs": started.elapsed().as_millis() as u64,
                "error": e.to_string(),
            }))),
        };
    }
    let client = LlmClient::new();
    let req = LlmRequest {
        provider_type: p.provider_type,
        api_type: p.api_type,
        base_url: p.base_url,
        use_full_url: p.use_full_url,
        api_key: p.api_key,
        model_id: p.model_id.clone(),
        system_prompt: "You are a connectivity probe.".into(),
        messages: vec![ChatMessage::user("Reply with OK")],
        tools: Vec::new(),
        thinking_level: p.thinking_level,
        thinking_profile: p.thinking_profile,
        max_tokens: Some(16),
        temperature: Some(0.0),
        top_p: None,
        seed: None,
        timeout_ms: Some(20000),
        custom_headers: p.custom_headers,
        prompt_cache_key: None,
    };

    match client.test_live(req).await {
        Ok(reply) => Ok(Json(json!({
            "ok": true,
            "modelId": p.model_id,
            "latencyMs": started.elapsed().as_millis() as u64,
            "reply": reply,
        }))),
        Err(e) => Ok(Json(json!({
            "ok": false,
            "modelId": p.model_id,
            "latencyMs": started.elapsed().as_millis() as u64,
            "error": e.to_string(),
        }))),
    }
}

async fn test_live_provider(
    State(state): State<AppState>,
    Json(req): Json<UpsertProviderReq>,
) -> Result<Json<Value>, AppError> {
    let provider_type = req
        .provider_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("opencode_local")
        .to_string();

    if provider_type == "orchestrator" {
        let coord_id = req
            .orchestrator_config
            .as_ref()
            .and_then(|v| v.get("coordinatorBackendId"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::bad_request("Select a Coordinator backend first"))?;
        return test_provider(State(state), Path(coord_id.to_string())).await;
    }

    let api_type = WireApiType::from_str_lossy(
        req.api_type
            .as_deref()
            .unwrap_or_else(|| default_api_type(&provider_type)),
    );
    let model_id = req
        .model_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("big-pickle")
        .to_string();
    let mut api_key = req.api_key.unwrap_or_default().trim().to_string();
    let mut custom_headers = parse_headers_map(&req.custom_headers);
    if api_key.is_empty() {
        if let Some(aid) = clean_opt_str(req.oauth_attempt_id.clone()) {
            if let Some(cred) = oauth_routes::attempt_credential(&aid, Some(&provider_type)).await
            {
                api_key = cred.access_token;
                if provider_type == "openai_codex" {
                    if let Some(acc) = cred.account_id.as_deref().filter(|s| !s.is_empty()) {
                        custom_headers
                            .get_or_insert_with(HashMap::new)
                            .insert("ChatGPT-Account-Id".to_string(), acc.to_string());
                    }
                }
            }
        }
    }

    let started = std::time::Instant::now();
    if provider_type == "opencode_local" {
        return match state.opencode.test_live(&model_id).await {
            Ok(reply) => Ok(Json(json!({
                "ok": true,
                "modelId": model_id,
                "latencyMs": started.elapsed().as_millis() as u64,
                "reply": reply,
            }))),
            Err(e) => Ok(Json(json!({
                "ok": false,
                "modelId": model_id,
                "latencyMs": started.elapsed().as_millis() as u64,
                "error": e.to_string(),
            }))),
        };
    }
    let client = LlmClient::new();
    let llm_req = LlmRequest {
        provider_type,
        api_type,
        base_url: clean_opt_str(req.base_url),
        use_full_url: req.use_full_url.unwrap_or(false),
        api_key,
        model_id: model_id.clone(),
        system_prompt: "You are a connectivity probe.".into(),
        messages: vec![ChatMessage::user("Reply with OK")],
        tools: Vec::new(),
        thinking_level: req.thinking_level,
        thinking_profile: req.thinking_profile,
        max_tokens: Some(16),
        temperature: Some(0.0),
        top_p: None,
        seed: None,
        timeout_ms: Some(20000),
        custom_headers,
        prompt_cache_key: None,
    };

    match client.test_live(llm_req).await {
        Ok(reply) => Ok(Json(json!({
            "ok": true,
            "modelId": model_id,
            "latencyMs": started.elapsed().as_millis() as u64,
            "reply": reply,
        }))),
        Err(e) => Ok(Json(json!({
            "ok": false,
            "modelId": model_id,
            "latencyMs": started.elapsed().as_millis() as u64,
            "error": e.to_string(),
        }))),
    }
}

async fn discover_models(
    State(state): State<AppState>,
    Json(req): Json<DiscoverModelsReq>,
) -> Result<Json<Value>, AppError> {
    let mut provider_type = req
        .provider_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("opencode_local")
        .to_string();
    let mut base_url = clean_opt_str(req.base_url);
    let mut api_key = clean_opt_str(req.api_key);
    let mut custom_headers = req.custom_headers;

    if api_key.is_none() {
        if let Some(aid) = clean_opt_str(req.oauth_attempt_id.clone()) {
            if let Some(cred) = oauth_routes::attempt_credential(&aid, None).await {
                if provider_type == "openai_codex" {
                    if let Some(acc) = cred.account_id.as_deref().filter(|s| !s.is_empty()) {
                        custom_headers
                            .get_or_insert_with(HashMap::new)
                            .insert("ChatGPT-Account-Id".to_string(), acc.to_string());
                    }
                }
                api_key = Some(cred.access_token);
            }
        }
    }

    if api_key.is_none() {
        if let Some(gid) = clean_opt_str(req.group_id) {
            if let Some(row) = sqlx::query("SELECT * FROM ai_provider_groups WHERE id = ?")
                .bind(gid)
                .fetch_optional(state.db.pool())
                .await?
            {
                provider_type = row.try_get("provider_type").unwrap_or(provider_type);
                if base_url.is_none() {
                    base_url = row.try_get("base_url").ok().flatten();
                }
                if let Some(enc) = row.try_get::<Option<String>, _>("api_key_encrypted").ok().flatten() {
                    if let Ok(bytes) = open(&state.master_key, &enc) {
                        if let Ok(plain) = String::from_utf8(bytes) {
                            if !plain.is_empty() {
                                api_key = Some(plain);
                            }
                        }
                    }
                }
                if custom_headers.is_none() {
                    let hraw: Option<String> = row.try_get("custom_headers_json").ok().flatten();
                    custom_headers = hraw.and_then(|s| serde_json::from_str(&s).ok());
                }
                if api_key.is_none() {
                    if let Some(cred) = oauth_routes::resolve_group_oauth(&state, &row).await {
                        api_key = Some(cred.access_token);
                    }
                }
            }
        } else if let Some(bid) = clean_opt_str(req.backend_id) {
            if let Some(row) = sqlx::query("SELECT * FROM ai_backend_configs WHERE id = ?")
                .bind(bid)
                .fetch_optional(state.db.pool())
                .await?
            {
                let res = row_to_resolved(&state, &row).await;
                provider_type = res.provider_type;
                if base_url.is_none() {
                    base_url = res.base_url;
                }
                if !res.api_key.is_empty() {
                    api_key = Some(res.api_key);
                }
                if custom_headers.is_none() {
                    custom_headers = res.custom_headers;
                }
            }
        }
    }

    if provider_type == "opencode_local" {
        let detailed = state
            .opencode
            .discover_models()
            .await
            .map_err(|e| AppError::bad_request(e.to_string()))?;
        let models: Vec<String> = detailed.iter().map(|m| m.id.clone()).collect();
        return Ok(Json(json!({ "models": models, "detailedModels": detailed })));
    }

    let client = LlmClient::new();
    let detailed = client
        .discover_models_detailed(
            &provider_type,
            base_url.as_deref(),
            api_key.as_deref(),
            custom_headers.as_ref(),
        )
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    let models: Vec<String> = detailed.iter().map(|m| m.id.clone()).collect();

    Ok(Json(json!({ "models": models, "detailedModels": detailed })))
}

async fn opencode_local_status(State(state): State<AppState>) -> Json<Value> {
    Json(json!(state.opencode.status().await))
}

async fn list_thinking_profiles() -> Json<&'static [vcore_core::ThinkingProfile]> {
    Json(vcore_core::thinking_profiles())
}

async fn list_model_profiles() -> Json<&'static [vcore_core::ModelProfile]> {
    Json(vcore_core::model_profiles())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelDefaultsQuery {
    provider_type: Option<String>,
    model_id: Option<String>,
}

/// Auto-fill defaults for a provider + model pair: context window, output
/// ceiling, native capabilities, sampling temperature and thinking profile.
/// Used by the backend editor to prefill fields the user can still override.
async fn get_model_defaults(Query(q): Query<ModelDefaultsQuery>) -> Json<Value> {
    let provider_type = q.provider_type.unwrap_or_default();
    let model_id = q.model_id.unwrap_or_default();
    let defaults = vcore_core::model_defaults(&provider_type, &model_id);
    let non_chat = vcore_core::is_non_chat_model(&model_id);
    let thinking_profile = if non_chat {
        None
    } else {
        vcore_llm::profiles::detect_thinking_profile(&provider_type, &model_id)
    };
    let thinking_level = thinking_profile.map(|p| p.default_level.clone());
    let thinking = thinking_level.as_deref().is_some_and(|l| l != "off");
    let reasoning = defaults.reasoning || thinking_profile.is_some();
    Json(json!({
        "providerType": defaults.provider_type,
        "modelId": defaults.model_id,
        "source": defaults.source,
        "displayName": defaults.display_name,
        "contextWindow": defaults.context_window,
        "maxTokens": defaults.max_tokens,
        "isVision": defaults.is_vision,
        "supportsPdf": defaults.supports_pdf,
        "supportsAudio": defaults.supports_audio,
        "supportsVideo": defaults.supports_video,
        "supportsImageGen": defaults.supports_image_gen,
        "reasoning": reasoning,
        "temperatureSupported": defaults.temperature_supported,
        "defaultTemperature": defaults.default_temperature,
        "thinkingProfile": thinking_profile.map(|p| p.code.clone()),
        "thinkingProfileName": thinking_profile.map(|p| p.name.clone()),
        "thinkingLevel": thinking_level,
        "thinking": thinking,
    }))
}

fn row_to_group_dto(row: &SqliteRow) -> ProviderGroupDto {
    let enc_key: Option<String> = row.try_get("api_key_encrypted").ok().flatten();
    let oauth_enc: Option<String> = row.try_get("oauth_json_encrypted").ok().flatten();
    let auth_mode: String = row
        .try_get("auth_mode")
        .unwrap_or_else(|_| "api_key".to_string());
    let hraw: Option<String> = row.try_get("custom_headers_json").ok().flatten();
    ProviderGroupDto {
        cli_default_mode: row.try_get("cli_default_mode").ok().flatten(),
        id: row.try_get("id").unwrap_or_default(),
        name: row.try_get("name").unwrap_or_default(),
        provider_type: row.try_get("provider_type").unwrap_or_default(),
        api_type: row.try_get("api_type").unwrap_or_else(|_| "chat-completions".into()),
        base_url: row.try_get("base_url").ok().flatten(),
        use_full_url: row.try_get::<i64, _>("use_full_url").unwrap_or(0) != 0,
        has_api_key: enc_key.as_deref().map(|s| !s.is_empty()).unwrap_or(false),
        auth_mode,
        has_oauth: oauth_enc.as_deref().map(|s| !s.is_empty()).unwrap_or(false),
        oauth_account: row.try_get("oauth_account").ok().flatten(),
        oauth_expires_at: row.try_get("oauth_expires_at").ok().flatten(),
        custom_headers: hraw.and_then(|s| serde_json::from_str(&s).ok()),
        is_active: row.try_get::<i64, _>("is_active").unwrap_or(1) != 0,
        model_count: row.try_get("model_count").unwrap_or(0),
        owner_user_id: row.try_get::<Option<String>, _>("owner_user_id").ok().flatten(),
        owner_name: row.try_get::<Option<String>, _>("owner_name").ok().flatten(),
        is_shared_with_me: false,
        can_edit: true,
        created_at: row.try_get("created_at").unwrap_or_default(),
        updated_at: row.try_get("updated_at").unwrap_or_default(),
    }
}

async fn fetch_group_by_id(state: &AppState, id: &str) -> Result<ProviderGroupDto, AppError> {
    let row = sqlx::query(
        "SELECT g.*, (SELECT COUNT(*) FROM ai_backend_configs b WHERE b.group_id = g.id) AS model_count, \
         COALESCE(NULLIF(u.display_name, ''), u.username) AS owner_name \
         FROM ai_provider_groups g LEFT JOIN cowork_users u ON u.id = g.owner_user_id WHERE g.id = ?",
    )
    .bind(id)
    .fetch_optional(state.db.pool())
    .await?
    .ok_or_else(|| AppError::bad_request("Provider group not found"))?;
    Ok(row_to_group_dto(&row))
}

pub(crate) async fn list_provider_groups(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
) -> Result<Json<Vec<ProviderGroupDto>>, AppError> {
    let actor = resolve_backend_actor(&state, &headers).await;
    let is_local = state.config.read().await.mode == vcore_core::AppMode::Local;
    let (_, shared_groups) = match &actor {
        Some((uid, _)) if !is_local => shared_backend_ids(state.db.pool(), uid).await?,
        _ => (HashSet::new(), HashSet::new()),
    };
    let rows = sqlx::query(
        "SELECT g.*, (SELECT COUNT(*) FROM ai_backend_configs b WHERE b.group_id = g.id) AS model_count, \
         COALESCE(NULLIF(u.display_name, ''), u.username) AS owner_name \
         FROM ai_provider_groups g LEFT JOIN cowork_users u ON u.id = g.owner_user_id \
         ORDER BY g.created_at ASC",
    )
    .fetch_all(state.db.pool())
    .await?;
    let mut out = Vec::with_capacity(rows.len());
    for row in &rows {
        let mut dto = row_to_group_dto(row);
        if is_local {
            dto.can_edit = true;
            dto.is_shared_with_me = false;
            out.push(dto);
            continue;
        }
        let owned = is_backend_owner(dto.owner_user_id.as_deref(), actor.as_ref());
        let shared = shared_groups.contains(&dto.id);
        if owned || shared {
            dto.can_edit = owned;
            dto.is_shared_with_me = !owned;
            out.push(dto);
        }
    }
    Ok(Json(out))
}

async fn insert_group_models(
    state: &AppState,
    group_id: &str,
    owner_user_id: Option<&str>,
    provider_type: &str,
    api_type: &str,
    base_url: Option<&str>,
    use_full_url: bool,
    enc_key: Option<&str>,
    headers_json: Option<&str>,
    auth_mode: &str,
    is_active: bool,
    models: &[SyncModelInput],
    remove_missing: bool,
) -> Result<(), AppError> {
    let now = Utc::now().to_rfc3339();
    let existing: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, model_id FROM ai_backend_configs WHERE group_id = ?",
    )
    .bind(group_id)
    .fetch_all(state.db.pool())
    .await?;
    let existing_by_model: HashMap<String, String> = existing
        .into_iter()
        .map(|(id, mid)| (mid, id))
        .collect();

    let mut keep_ids: HashSet<String> = HashSet::new();
    for m in models {
        let model_id = m.id.trim();
        if model_id.is_empty() {
            continue;
        }
        keep_ids.insert(model_id.to_string());
        if existing_by_model.contains_key(model_id) {
            continue;
        }
        let defaults = vcore_core::model_defaults(provider_type, model_id);
        let (default_thinking, default_thinking_level) =
            thinking_defaults_for(provider_type, model_id);
        let ctx_win = m
            .context_window
            .filter(|&n| n > 0)
            .or(defaults.context_window);
        let max_tok = m
            .max_tokens
            .filter(|&n| n > 0)
            .or(defaults.max_tokens);
        let is_vision = m.is_vision.unwrap_or(defaults.is_vision);
        let supports_pdf = m.supports_pdf.unwrap_or(defaults.supports_pdf);
        let supports_audio = m.supports_audio.unwrap_or(defaults.supports_audio);
        let supports_video = m.supports_video.unwrap_or(defaults.supports_video);
        let supports_image_gen = m.supports_image_gen.unwrap_or(defaults.supports_image_gen);
        let temperature = m.temperature;
        let display_name = m
            .display_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or(defaults.display_name.as_deref())
            .unwrap_or(model_id);
        let id = new_uuid_v7();
        sqlx::query(
            "INSERT INTO ai_backend_configs (
                id, name, provider_type, api_type, base_url, use_full_url,
                model_id, custom_headers_json, api_key_encrypted, is_active, is_default,
                is_vision, supports_pdf, supports_audio, supports_video, supports_image_gen,
                max_tokens, context_window, group_id, auth_mode, temperature,
                thinking, thinking_level, owner_user_id, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(display_name)
        .bind(provider_type)
        .bind(api_type)
        .bind(base_url)
        .bind(if use_full_url { 1_i64 } else { 0_i64 })
        .bind(model_id)
        .bind(headers_json)
        .bind(enc_key)
        .bind(if is_active { 1_i64 } else { 0_i64 })
        .bind(if is_vision { 1_i64 } else { 0_i64 })
        .bind(if supports_pdf { 1_i64 } else { 0_i64 })
        .bind(if supports_audio { 1_i64 } else { 0_i64 })
        .bind(if supports_video { 1_i64 } else { 0_i64 })
        .bind(if supports_image_gen { 1_i64 } else { 0_i64 })
        .bind(max_tok)
        .bind(ctx_win)
        .bind(group_id)
        .bind(auth_mode)
        .bind(temperature)
        .bind(if default_thinking { 1_i64 } else { 0_i64 })
        .bind(default_thinking_level)
        .bind(owner_user_id)
        .bind(&now)
        .bind(&now)
        .execute(state.db.pool())
        .await?;
    }

    if remove_missing {
        for (mid, row_id) in existing_by_model {
            if !keep_ids.contains(&mid) {
                sqlx::query("DELETE FROM ai_backend_configs WHERE id = ?")
                    .bind(row_id)
                    .execute(state.db.pool())
                    .await?;
            }
        }
    }
    Ok(())
}

fn group_mode<'a>(provider: &str, value: Option<&'a str>) -> Result<Option<&'a str>,AppError> {
    if !vcore_llm::is_cli_agent_provider(provider) { return Ok(None); }
    match value.unwrap_or("mcp") {
        mode @ ("native" | "hybrid" | "mcp") => Ok(Some(mode)),
        _ => Err(AppError::bad_request("Invalid CLI agent execution mode")),
    }
}

pub(crate) async fn create_provider_group(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(req): Json<UpsertGroupReq>,
) -> Result<Json<ProviderGroupDto>, AppError> {
    let actor = resolve_backend_actor(&state, &headers).await;
    let owner_user_id = actor.as_ref().map(|(uid, _)| uid.clone());
    let name = req
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Group name is required"))?
        .to_string();
    let provider_type = req
        .provider_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("opencode_go")
        .to_string();
    let api_type = req
        .api_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| default_api_type(&provider_type))
        .to_string();
    let base_url = clean_opt_str(req.base_url);
    let use_full_url = req.use_full_url.unwrap_or(false);
    let is_active = req.is_active.unwrap_or(true);
    let enc_key = match clean_opt_str(req.api_key) {
        Some(raw) => Some(seal(&state.master_key, raw.trim().as_bytes()).map_err(|e| AppError::internal(e.to_string()))?),
        None => None,
    };
    let mut auth_mode = oauth_routes::normalize_auth_mode(req.auth_mode.as_deref());
    let mut oauth_enc: Option<String> = None;
    let mut oauth_account: Option<String> = None;
    let mut oauth_exp: Option<String> = None;
    if let Some(attempt_id) = clean_opt_str(req.oauth_attempt_id.clone()) {
        let cred =
            oauth_routes::consume_attempt_credential(&attempt_id, &provider_type).await?;
        oauth_enc = Some(
            oauth_routes::encrypt_credential(&state.master_key, &cred)
                .map_err(AppError::internal)?,
        );
        oauth_account = cred.account.clone();
        oauth_exp = oauth_routes::expiry_iso(&cred);
        auth_mode = oauth_routes::AUTH_MODE_OAUTH.to_string();
    }
    if auth_mode == oauth_routes::AUTH_MODE_OAUTH && oauth_enc.is_none() {
        return Err(AppError::bad_request(
            "Sign in with OAuth before saving this group, or switch authentication to API key.",
        ));
    }
    let headers_json = req
        .custom_headers
        .and_then(|v| serde_json::to_string(&v).ok())
        .filter(|s| s != "null" && s != "{}");
    let now = Utc::now().to_rfc3339();
    let id = new_uuid_v7();

    sqlx::query(
        "INSERT INTO ai_provider_groups (
            id, name, provider_type, api_type, base_url, use_full_url,
            api_key_encrypted, auth_mode, oauth_json_encrypted, oauth_account,
            oauth_expires_at, custom_headers_json, is_active, created_at, updated_at, cli_default_mode, owner_user_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&name)
    .bind(&provider_type)
    .bind(&api_type)
    .bind(&base_url)
    .bind(if use_full_url { 1_i64 } else { 0_i64 })
    .bind(&enc_key)
    .bind(&auth_mode)
    .bind(&oauth_enc)
    .bind(&oauth_account)
    .bind(&oauth_exp)
    .bind(&headers_json)
    .bind(if is_active { 1_i64 } else { 0_i64 })
    .bind(&now)
    .bind(&now)
    .bind(group_mode(&provider_type, req.cli_default_mode.as_deref())?)
    .bind(&owner_user_id)
    .execute(state.db.pool())
    .await?;

    if let Some(models) = req.models {
        insert_group_models(
            &state,
            &id,
            owner_user_id.as_deref(),
            &provider_type,
            &api_type,
            base_url.as_deref(),
            use_full_url,
            enc_key.as_deref(),
            headers_json.as_deref(),
            &auth_mode,
            is_active,
            &models,
            false,
        )
        .await?;
    }

    Ok(Json(fetch_group_by_id(&state, &id).await?))
}

pub(crate) async fn update_provider_group(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<UpsertGroupReq>,
) -> Result<Json<ProviderGroupDto>, AppError> {
    let actor = resolve_backend_actor(&state, &headers).await;
    let existing = sqlx::query("SELECT * FROM ai_provider_groups WHERE id = ?")
        .bind(&id)
        .fetch_optional(state.db.pool())
        .await?
        .ok_or_else(|| AppError::bad_request("Provider group not found"))?;
    let is_local = state.config.read().await.mode == vcore_core::AppMode::Local;
    let existing_owner: Option<String> = existing.try_get("owner_user_id").ok().flatten();
    if !is_local && !is_backend_owner(existing_owner.as_deref(), actor.as_ref()) {
        return Err(AppError::forbidden(
            "Only the owner can modify this provider group",
        ));
    }

    let name = clean_opt_str(req.name)
        .unwrap_or_else(|| existing.try_get("name").unwrap_or_default());
    let provider_type = clean_opt_str(req.provider_type)
        .unwrap_or_else(|| existing.try_get("provider_type").unwrap_or_default());
    let api_type = clean_opt_str(req.api_type)
        .unwrap_or_else(|| existing.try_get("api_type").unwrap_or_else(|_| "chat-completions".into()));
    let base_url = if req.base_url.is_some() {
        clean_opt_str(req.base_url)
    } else {
        existing.try_get("base_url").ok().flatten()
    };
    let use_full_url = req
        .use_full_url
        .unwrap_or_else(|| existing.try_get::<i64, _>("use_full_url").unwrap_or(0) != 0);
    let is_active = req
        .is_active
        .unwrap_or_else(|| existing.try_get::<i64, _>("is_active").unwrap_or(1) != 0);
    let enc_key: Option<String> = if req.clear_api_key.unwrap_or(false) {
        None
    } else if let Some(raw) = clean_opt_str(req.api_key) {
        Some(seal(&state.master_key, raw.trim().as_bytes()).map_err(|e| AppError::internal(e.to_string()))?)
    } else {
        existing.try_get("api_key_encrypted").ok().flatten()
    };
    let cur_auth_mode: String = existing
        .try_get("auth_mode")
        .unwrap_or_else(|_| "api_key".to_string());
    let mut next_auth_mode = match req.auth_mode.as_deref() {
        Some(v) => oauth_routes::normalize_auth_mode(Some(v)),
        None => oauth_routes::normalize_auth_mode(Some(&cur_auth_mode)),
    };
    let mut next_oauth_enc: Option<String> = existing.try_get("oauth_json_encrypted").ok().flatten();
    let mut next_oauth_account: Option<String> = existing.try_get("oauth_account").ok().flatten();
    let mut next_oauth_exp: Option<String> = existing.try_get("oauth_expires_at").ok().flatten();
    if req.clear_oauth.unwrap_or(false) {
        next_oauth_enc = None;
        next_oauth_account = None;
        next_oauth_exp = None;
    }
    if let Some(attempt_id) = clean_opt_str(req.oauth_attempt_id.clone()) {
        let cred =
            oauth_routes::consume_attempt_credential(&attempt_id, &provider_type).await?;
        next_oauth_enc = Some(
            oauth_routes::encrypt_credential(&state.master_key, &cred)
                .map_err(AppError::internal)?,
        );
        next_oauth_account = cred.account.clone();
        next_oauth_exp = oauth_routes::expiry_iso(&cred);
        next_auth_mode = oauth_routes::AUTH_MODE_OAUTH.to_string();
    }
    if next_auth_mode == oauth_routes::AUTH_MODE_OAUTH {
        let Some(enc) = next_oauth_enc.as_deref() else {
            return Err(AppError::bad_request(
                "Sign in with OAuth before saving this group, or switch authentication to API key.",
            ));
        };
        let cred = oauth_routes::decrypt_credential(&state.master_key, enc).ok_or_else(|| {
            AppError::bad_request("Stored OAuth credential is unreadable. Sign in again.")
        })?;
        if cred.provider_type != provider_type {
            return Err(AppError::bad_request(
                "The OAuth sign-in belongs to a different provider type. Sign in again for this provider.",
            ));
        }
    }
    let headers_json: Option<String> = if let Some(v) = req.custom_headers {
        serde_json::to_string(&v)
            .ok()
            .filter(|s| s != "null" && s != "{}")
    } else {
        existing.try_get("custom_headers_json").ok().flatten()
    };
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        "UPDATE ai_provider_groups SET
            cli_default_mode = ?, name = ?, provider_type = ?, api_type = ?, base_url = ?, use_full_url = ?,
            api_key_encrypted = ?, auth_mode = ?, oauth_json_encrypted = ?, oauth_account = ?,
            oauth_expires_at = ?, custom_headers_json = ?, is_active = ?, updated_at = ?
         WHERE id = ?",
    )
    .bind(group_mode(&provider_type, req.cli_default_mode.as_deref().or_else(||existing.try_get::<&str,_>("cli_default_mode").ok()))?)
    .bind(&name)
    .bind(&provider_type)
    .bind(&api_type)
    .bind(&base_url)
    .bind(if use_full_url { 1_i64 } else { 0_i64 })
    .bind(&enc_key)
    .bind(&next_auth_mode)
    .bind(&next_oauth_enc)
    .bind(&next_oauth_account)
    .bind(&next_oauth_exp)
    .bind(&headers_json)
    .bind(if is_active { 1_i64 } else { 0_i64 })
    .bind(&now)
    .bind(&id)
    .execute(state.db.pool())
    .await?;

    // Propagate connection settings to all child models in this group.
    sqlx::query(
        "UPDATE ai_backend_configs SET
            provider_type = ?, api_type = ?, base_url = ?, use_full_url = ?,
            api_key_encrypted = ?, auth_mode = ?, custom_headers_json = ?, updated_at = ?
         WHERE group_id = ?",
    )
    .bind(&provider_type)
    .bind(&api_type)
    .bind(&base_url)
    .bind(if use_full_url { 1_i64 } else { 0_i64 })
    .bind(&enc_key)
    .bind(&next_auth_mode)
    .bind(&headers_json)
    .bind(&now)
    .bind(&id)
    .execute(state.db.pool())
    .await?;

    Ok(Json(fetch_group_by_id(&state, &id).await?))
}

pub(crate) async fn delete_provider_group(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let actor = resolve_backend_actor(&state, &headers).await;
    let is_local = state.config.read().await.mode == vcore_core::AppMode::Local;
    if !is_local {
        let existing_owner: Option<String> = sqlx::query_scalar(
            "SELECT owner_user_id FROM ai_provider_groups WHERE id = ?",
        )
        .bind(&id)
        .fetch_optional(state.db.pool())
        .await?
        .flatten();
        if !is_backend_owner(existing_owner.as_deref(), actor.as_ref()) {
            return Err(AppError::forbidden(
                "Only the owner can delete this provider group",
            ));
        }
    }
    sqlx::query("DELETE FROM cowork_share_grants WHERE resource_type = 'ai_provider_group' AND resource_id = ?")
        .bind(&id)
        .execute(state.db.pool())
        .await?;
    sqlx::query("DELETE FROM cowork_share_grants WHERE resource_type = 'ai_backend' AND resource_id IN (SELECT id FROM ai_backend_configs WHERE group_id = ?)")
        .bind(&id)
        .execute(state.db.pool())
        .await?;
    sqlx::query("DELETE FROM ai_backend_configs WHERE group_id = ?")
        .bind(&id)
        .execute(state.db.pool())
        .await?;
    sqlx::query("DELETE FROM ai_provider_groups WHERE id = ?")
        .bind(&id)
        .execute(state.db.pool())
        .await?;
    Ok(Json(json!({ "ok": true })))
}

async fn sync_provider_group(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<SyncGroupReq>,
) -> Result<Json<ProviderGroupDto>, AppError> {
    let actor = resolve_backend_actor(&state, &headers).await;
    let existing = sqlx::query("SELECT * FROM ai_provider_groups WHERE id = ?")
        .bind(&id)
        .fetch_optional(state.db.pool())
        .await?
        .ok_or_else(|| AppError::bad_request("Provider group not found"))?;
    let is_local = state.config.read().await.mode == vcore_core::AppMode::Local;
    let existing_owner: Option<String> = existing.try_get("owner_user_id").ok().flatten();
    if !is_local && !is_backend_owner(existing_owner.as_deref(), actor.as_ref()) {
        return Err(AppError::forbidden(
            "Only the owner can sync models in this provider group",
        ));
    }
    let provider_type: String = existing.try_get("provider_type").unwrap_or_default();
    let api_type: String = existing.try_get("api_type").unwrap_or_else(|_| "chat-completions".into());
    let base_url: Option<String> = existing.try_get("base_url").ok().flatten();
    let use_full_url = existing.try_get::<i64, _>("use_full_url").unwrap_or(0) != 0;
    let enc_key: Option<String> = existing.try_get("api_key_encrypted").ok().flatten();
    let headers_json: Option<String> = existing.try_get("custom_headers_json").ok().flatten();
    let auth_mode: String = existing
        .try_get("auth_mode")
        .unwrap_or_else(|_| "api_key".to_string());
    let is_active = existing.try_get::<i64, _>("is_active").unwrap_or(1) != 0;

    insert_group_models(
        &state,
        &id,
        existing_owner.as_deref(),
        &provider_type,
        &api_type,
        base_url.as_deref(),
        use_full_url,
        enc_key.as_deref(),
        headers_json.as_deref(),
        &auth_mode,
        is_active,
        &req.models,
        req.remove_missing,
    )
    .await?;

    Ok(Json(fetch_group_by_id(&state, &id).await?))
}

/// Sync an `opencode_local` ("OpenCode Free") provider group against the live
/// free models currently advertised by the local OpenCode CLI server:
/// - upserts every free model with its exact context window, output limit, and
///   multimodal capabilities (vision / PDF / audio / video);
/// - removes stale free models that OpenCode no longer offers for free;
/// - preserves the user's current default backend (or promotes DeepSeek Free /
///   the first free model if no default remains).
pub(crate) async fn sync_opencode_free_group(state: &AppState, group_id: &str) -> Result<Value, AppError> {
    let existing_group = sqlx::query("SELECT id, name, provider_type, is_active FROM ai_provider_groups WHERE id = ?")
        .bind(group_id)
        .fetch_optional(state.db.pool())
        .await?
        .ok_or_else(|| AppError::bad_request("Provider group not found"))?;
    let provider_type: String = existing_group.try_get("provider_type").unwrap_or_default();
    if provider_type != "opencode_local" {
        return Err(AppError::bad_request(
            "Refresh free models is only supported for OpenCode Free (opencode_local) groups",
        ));
    }
    let group_name: String = existing_group
        .try_get("name")
        .unwrap_or_else(|_| "OpenCode Free".to_string());
    let group_active = existing_group.try_get::<i64, _>("is_active").unwrap_or(1) != 0;

    let live_models = state
        .opencode
        .discover_free_models()
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    if live_models.is_empty() {
        return Err(AppError::bad_request(
            "OpenCode CLI returned no free models right now",
        ));
    }

    let now = Utc::now().to_rfc3339();
    let existing_rows: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT id, model_id, is_default FROM ai_backend_configs WHERE group_id = ?",
    )
    .bind(group_id)
    .fetch_all(state.db.pool())
    .await?;

    let mut existing_by_model: HashMap<String, (String, bool)> = HashMap::new();
    let mut had_default_in_group = false;
    for (bid, mid, is_def) in existing_rows {
        if is_def != 0 {
            had_default_in_group = true;
        }
        existing_by_model.insert(mid, (bid, is_def != 0));
    }

    let mut keep_model_ids: HashSet<String> = HashSet::new();
    let mut added: usize = 0;
    let mut updated: usize = 0;
    let mut synced_ids: Vec<(String, String)> = Vec::new(); // (backend_id, model_id)

    for m in &live_models {
        let model_id = m.id.trim();
        if model_id.is_empty() {
            continue;
        }
        keep_model_ids.insert(model_id.to_string());

        let defaults = vcore_core::model_defaults("opencode_local", model_id);
        let (default_thinking, default_thinking_level) =
            thinking_defaults_for("opencode_local", model_id);

        let ctx_win = m
            .context_window
            .filter(|&n| n > 0)
            .or(defaults.context_window);
        let max_tok = m
            .max_tokens
            .filter(|&n| n > 0)
            .or(defaults.max_tokens);
        let label = m
            .display_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or(defaults.display_name.as_deref())
            .unwrap_or(model_id);
        let full_name = if label.starts_with(&group_name) {
            label.to_string()
        } else {
            format!("{group_name} · {label}")
        };

        if let Some((bid, _)) = existing_by_model.get(model_id) {
            sqlx::query(
                "UPDATE ai_backend_configs SET
                    name = ?, provider_type = 'opencode_local', api_type = 'chat-completions',
                    base_url = NULL, is_vision = ?, supports_pdf = ?, supports_audio = ?,
                    supports_video = ?, max_tokens = ?, context_window = ?, updated_at = ?
                 WHERE id = ?",
            )
            .bind(&full_name)
            .bind(if m.is_vision { 1_i64 } else { 0_i64 })
            .bind(if m.supports_pdf { 1_i64 } else { 0_i64 })
            .bind(if m.supports_audio { 1_i64 } else { 0_i64 })
            .bind(if m.supports_video { 1_i64 } else { 0_i64 })
            .bind(max_tok)
            .bind(ctx_win)
            .bind(&now)
            .bind(bid)
            .execute(state.db.pool())
            .await?;
            updated += 1;
            synced_ids.push((bid.clone(), model_id.to_string()));
        } else {
            let bid = new_uuid_v7();
            sqlx::query(
                "INSERT INTO ai_backend_configs (
                    id, name, provider_type, api_type, base_url, use_full_url,
                    model_id, is_active, is_default,
                    is_vision, supports_pdf, supports_audio, supports_video, supports_image_gen,
                    max_tokens, context_window, group_id, auth_mode, temperature,
                    thinking, thinking_level, comments, created_at, updated_at
                ) VALUES (?, ?, 'opencode_local', 'chat-completions', NULL, 0, ?, ?, 0, ?, ?, ?, ?, 0, ?, ?, ?, 'api_key', 0.2, ?, ?, ?, ?, ?)",
            )
            .bind(&bid)
            .bind(&full_name)
            .bind(model_id)
            .bind(if group_active { 1_i64 } else { 0_i64 })
            .bind(if m.is_vision { 1_i64 } else { 0_i64 })
            .bind(if m.supports_pdf { 1_i64 } else { 0_i64 })
            .bind(if m.supports_audio { 1_i64 } else { 0_i64 })
            .bind(if m.supports_video { 1_i64 } else { 0_i64 })
            .bind(max_tok)
            .bind(ctx_win)
            .bind(group_id)
            .bind(if default_thinking { 1_i64 } else { 0_i64 })
            .bind(default_thinking_level)
            .bind("Free model synced live from the local OpenCode CLI server.")
            .bind(&now)
            .bind(&now)
            .execute(state.db.pool())
            .await?;
            added += 1;
            synced_ids.push((bid, model_id.to_string()));
        }
    }

    let mut removed: usize = 0;
    for (mid, (bid, _)) in &existing_by_model {
        if !keep_model_ids.contains(mid) {
            sqlx::query("DELETE FROM ai_backend_configs WHERE id = ?")
                .bind(bid)
                .execute(state.db.pool())
                .await?;
            removed += 1;
        }
    }

    // If no default backend remains anywhere (or this group owned the default and it rotated out),
    // promote DeepSeek Free (or the first available free model) to default.
    let (any_default,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM ai_backend_configs WHERE is_default = 1 AND is_active = 1",
    )
    .fetch_one(state.db.pool())
    .await?;
    if any_default == 0 || (had_default_in_group && any_default == 0) {
        if let Some((preferred_id, _)) = synced_ids
            .iter()
            .find(|(_, mid)| mid.starts_with("deepseek-"))
            .or_else(|| synced_ids.first())
        {
            sqlx::query("UPDATE ai_backend_configs SET is_default = 1, updated_at = ? WHERE id = ?")
                .bind(&now)
                .bind(preferred_id)
                .execute(state.db.pool())
                .await?;
        }
    }

    let group = fetch_group_by_id(state, group_id).await?;
    Ok(json!({
        "ok": true,
        "groupId": group_id,
        "added": added,
        "updated": updated,
        "removed": removed,
        "total": live_models.len(),
        "group": group,
    }))
}

async fn refresh_opencode_free_group(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let summary = sync_opencode_free_group(&state, &id).await?;
    Ok(Json(summary))
}

/// Copy AI provider groups and AI backend configs from one profile's data dir
/// to another, re-encrypting `api_key_encrypted` and `oauth_json_encrypted` with
/// the destination profile's derived master key.
pub async fn copy_ai_backends_between_dbs(
    src_data_dir: &std::path::Path,
    dst_data_dir: &std::path::Path,
) -> Result<usize, String> {
    let src_db_path = src_data_dir.join("cowork.db");
    if !src_db_path.is_file() {
        return Ok(0);
    }
    std::fs::create_dir_all(dst_data_dir).map_err(|e| e.to_string())?;
    let dst_db_path = dst_data_dir.join("cowork.db");

    let src_db = vcore_db::DbPool::open(&src_db_path)
        .await
        .map_err(|e| format!("open source db: {e}"))?;
    let dst_db = vcore_db::DbPool::open(&dst_db_path)
        .await
        .map_err(|e| format!("open destination db: {e}"))?;

    let src_key = vcore_core::crypto::derive_key(
        format!("vcore-desktop-{}", src_data_dir.display()).as_bytes(),
    );
    let dst_key = vcore_core::crypto::derive_key(
        format!("vcore-desktop-{}", dst_data_dir.display()).as_bytes(),
    );

    async fn copy_table(
        src_pool: &sqlx::SqlitePool,
        dst_pool: &sqlx::SqlitePool,
        table: &str,
        src_key: &[u8; 32],
        dst_key: &[u8; 32],
    ) -> Result<usize, String> {
        let src_cols: Vec<String> = sqlx::query(&format!("PRAGMA table_info({table})"))
            .fetch_all(src_pool)
            .await
            .map_err(|e| e.to_string())?
            .into_iter()
            .filter_map(|r| r.try_get::<String, _>("name").ok())
            .collect();
        let dst_cols: HashSet<String> = sqlx::query(&format!("PRAGMA table_info({table})"))
            .fetch_all(dst_pool)
            .await
            .map_err(|e| e.to_string())?
            .into_iter()
            .filter_map(|r| r.try_get::<String, _>("name").ok())
            .collect();
        let cols: Vec<String> = src_cols
            .into_iter()
            .filter(|c| dst_cols.contains(c))
            .collect();
        if cols.is_empty() {
            return Ok(0);
        }
        let col_list = cols.join(", ");
        let placeholders = vec!["?"; cols.len()].join(", ");
        let rows = sqlx::query(&format!("SELECT {col_list} FROM {table}"))
            .fetch_all(src_pool)
            .await
            .map_err(|e| e.to_string())?;
        let insert_sql = format!("INSERT OR REPLACE INTO {table} ({col_list}) VALUES ({placeholders})");
        let mut count = 0usize;
        for row in &rows {
            let mut q = sqlx::query(&insert_sql);
            for (i, col) in cols.iter().enumerate() {
                if matches!(col.as_str(), "api_key_encrypted" | "oauth_json_encrypted") {
                    let raw: Option<String> = row.try_get(i).ok().flatten();
                    let reencrypted = raw.and_then(|enc| {
                        open(src_key, &enc)
                            .ok()
                            .and_then(|plain| seal(dst_key, &plain).ok())
                    });
                    q = q.bind(reencrypted);
                } else if col == "credential_id" {
                    // External vault credentials aren't copied; keep FK clean.
                    q = q.bind(Option::<String>::None);
                } else if let Ok(v) = row.try_get::<Option<i64>, _>(i) {
                    q = q.bind(v);
                } else if let Ok(v) = row.try_get::<Option<f64>, _>(i) {
                    q = q.bind(v);
                } else if let Ok(v) = row.try_get::<Option<String>, _>(i) {
                    q = q.bind(v);
                } else {
                    q = q.bind(Option::<String>::None);
                }
            }
            q.execute(dst_pool).await.map_err(|e| e.to_string())?;
            count += 1;
        }
        Ok(count)
    }

    let _groups = copy_table(
        src_db.pool(),
        dst_db.pool(),
        "ai_provider_groups",
        &src_key,
        &dst_key,
    )
    .await?;
    let backends = copy_table(
        src_db.pool(),
        dst_db.pool(),
        "ai_backend_configs",
        &src_key,
        &dst_key,
    )
    .await?;
    Ok(backends)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn deepseek_effort_reaches_chat_completions() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (tx, mut rx) = tokio::sync::mpsc::channel(2);
        let mock = Router::new().route(
            "/chat/completions",
            post(move |Json(body): Json<Value>| async move {
                tx.send(body).await.unwrap();
                "data: [DONE]\n\n"
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });
        let client = LlmClient::new();
        for level in ["max", "off"] {
            let req = serde_json::from_value(json!({
                "providerType": "opencode_go", "apiType": "chat-completions",
                "baseUrl": base, "modelId": "deepseek-v4.1-flash", "apiKey": "",
                "thinkingLevel": level, "messages": [], "tools": [], "systemPrompt": "",
                "timeoutMs": 3000
            })).unwrap();
            let (events, _reader) = tokio::sync::mpsc::channel(8);
            client.stream(req, events).await.unwrap();
            let body = rx.try_recv().unwrap();
            if level == "max" {
                assert_eq!(body["reasoning_effort"], "max");
            } else {
                assert_eq!(body["thinking"]["type"], "disabled");
                assert!(body.get("reasoning_effort").is_none());
            }
        }
        server.abort();
    }

    #[tokio::test]
    async fn codex_models_discovery_sends_client_version_and_reads_slugs() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let seen = std::sync::Arc::new(tokio::sync::Mutex::new((String::new(), String::new())));
        let seen_route = seen.clone();
        let mock = Router::new().route(
            "/codex/models",
            get(move |uri: axum::http::Uri, headers: axum::http::HeaderMap| {
                let seen = seen_route.clone();
                async move {
                    let auth = headers
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    *seen.lock().await = (uri.query().unwrap_or("").to_string(), auth);
                    Json(json!({
                        "models": [
                            {
                                "slug": "gpt-5-codex",
                                "display_name": "GPT-5 Codex",
                                "visibility": "list",
                                "supported_in_api": true,
                                "context_window": 272000,
                                "input_modalities": ["text", "image"]
                            },
                            {
                                "slug": "codex-auto-review",
                                "display_name": "Codex Auto Review",
                                "visibility": "hide",
                                "supported_in_api": true
                            }
                        ]
                    }))
                }
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });
        let client = LlmClient::new();
        let base_url = format!("{base}/codex");
        let detailed = client
            .discover_models_detailed("openai_codex", Some(&base_url), Some("oauth-token"), None)
            .await
            .unwrap();
        let (query, auth) = seen.lock().await.clone();
        assert!(
            query.contains("client_version=") && !query.ends_with("client_version="),
            "query: {query}"
        );
        assert_eq!(auth, "Bearer oauth-token");
        assert_eq!(detailed.len(), 1, "hidden rows must be filtered: {detailed:?}");
        assert_eq!(detailed[0].id, "gpt-5-codex");
        assert_eq!(detailed[0].display_name.as_deref(), Some("GPT-5 Codex"));
        assert_eq!(detailed[0].context_window, Some(272000));
        assert!(detailed[0].is_vision);

        let plain = client
            .discover_models("openai_codex", Some(&base_url), Some("oauth-token"), None)
            .await
            .unwrap();
        assert_eq!(plain, vec!["gpt-5-codex".to_string()]);
        server.abort();
    }

    #[tokio::test]
    async fn opencode_go_catalog_defaults_reach_backends_and_groups() {
        use axum::body::Body;
        use axum::http::Request;
        use tower::ServiceExt;

        let db = vcore_db::DbPool::open_in_memory().await.unwrap();
        let mut cfg = vcore_core::AppConfig::from_env();
        let data_dir = std::env::temp_dir().join(format!("vcore-defaults-{}", new_uuid_v7()));
        cfg.data_dir = data_dir.clone();
        cfg.db_path = data_dir.join("cowork.db");
        let app = crate::build_router(AppState::new(db.clone(), cfg));

        let get = |uri: &str| {
            let app = app.clone();
            let uri = uri.to_string();
            async move {
                let res = app
                    .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                    .await
                    .unwrap();
                let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
                serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null)
            }
        };
        let post = |uri: &str, body: Value| {
            let app = app.clone();
            let uri = uri.to_string();
            async move {
                let res = app
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(uri)
                            .header("content-type", "application/json")
                            .body(Body::from(body.to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                let status = res.status().as_u16();
                let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
                (status, serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null))
            }
        };

        // 1) Defaults endpoint uses the bundled models.dev snapshot, not guesses.
        let ds = get("/api/ai-cowork/model-defaults?providerType=opencode_go&modelId=deepseek-v4.1-flash").await;
        assert_eq!(ds["source"], "catalog", "defaults: {ds}");
        assert_eq!(ds["contextWindow"], 1_000_000);
        assert_eq!(ds["maxTokens"], 384_000);
        assert_eq!(ds["isVision"], true);
        assert_eq!(ds["supportsAudio"], false);
        assert_eq!(ds["reasoning"], true);
        assert_eq!(ds["temperatureSupported"], true);
        assert!(ds["defaultTemperature"].is_null(), "reasoning models leave sampling unset: {ds}");
        assert_eq!(ds["thinkingProfile"], "deepseek-v4");
        assert_eq!(ds["thinkingLevel"], "high");
        assert_eq!(ds["thinking"], true);

        let kimi = get("/api/ai-cowork/model-defaults?providerType=opencode_go&modelId=kimi-k3").await;
        assert_eq!(kimi["contextWindow"], 1_048_576);
        assert_eq!(kimi["supportsVideo"], true);
        assert_eq!(kimi["temperatureSupported"], false);
        assert!(kimi["defaultTemperature"].is_null());

        // 2) Creating a single backend without capabilities gets catalog defaults.
        let (status, created) = post(
            "/api/ai-cowork/providers",
            json!({ "name": "Go DeepSeek", "providerType": "opencode_go", "modelId": "deepseek-v4.1-flash" }),
        )
        .await;
        assert_eq!(status, 200, "create failed: {created}");
        assert_eq!(created["contextWindow"], 1_000_000, "created: {created}");
        assert_eq!(created["maxTokens"], 384_000);
        assert_eq!(created["isVision"], true);
        assert_eq!(created["temperature"], Value::Null);
        assert_eq!(created["thinking"], true);
        assert_eq!(created["thinkingLevel"], "high");

        // 3) Group model sync applies catalog defaults, capabilities and thinking.
        let (status, group) = post(
            "/api/ai-cowork/provider-groups",
            json!({
                "name": "OpenCode Go", "providerType": "opencode_go",
                "models": [
                    { "id": "gemini-4-argon" },
                    { "id": "qwen3-embedding-8b" },
                    { "id": "mimo-v2.6-flash" }
                ]
            }),
        )
        .await;
        assert_eq!(status, 200, "group failed: {group}");
        let (_, providers) = {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/ai-cowork/providers")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
            (0, serde_json::from_slice::<Vec<Value>>(&bytes).unwrap_or_default())
        };
        let gemini = providers
            .iter()
            .find(|p| p["modelId"] == "gemini-4-argon")
            .cloned()
            .unwrap();
        assert_eq!(gemini["contextWindow"], 1_048_576, "gemini: {gemini}");
        assert_eq!(gemini["maxTokens"], 65_536);
        assert_eq!(gemini["supportsAudio"], true);
        assert_eq!(gemini["supportsVideo"], true);
        assert_eq!(gemini["supportsPdf"], true);
        assert_eq!(gemini["temperature"], Value::Null, "gemini-4-argon rejects temperature");
        assert_eq!(gemini["thinking"], true);
        assert_eq!(gemini["thinkingLevel"], "medium");

        let mimo = providers
            .iter()
            .find(|p| p["modelId"] == "mimo-v2.6-flash")
            .cloned()
            .unwrap();
        assert_eq!(mimo["contextWindow"], 1_048_576);
        assert_eq!(mimo["supportsAudio"], true);
        assert_eq!(mimo["supportsVideo"], true);
        assert_eq!(mimo["thinkingLevel"], "on");

        let embed = providers
            .iter()
            .find(|p| p["modelId"] == "qwen3-embedding-8b")
            .cloned()
            .unwrap();
        assert_eq!(embed["thinking"], false, "embedding models do not reason: {embed}");
        assert_eq!(embed["temperature"], Value::Null);
    }

    #[tokio::test]
    async fn grouped_oauth_model_patch_uses_group_credential() {
        use axum::body::Body;
        use axum::http::Request;
        use tower::ServiceExt;

        let db = vcore_db::DbPool::open_in_memory().await.unwrap();
        let mut cfg = vcore_core::AppConfig::from_env();
        let data_dir = std::env::temp_dir().join(format!("vcore-group-oauth-{}", new_uuid_v7()));
        cfg.data_dir = data_dir.clone();
        cfg.db_path = data_dir.join("cowork.db");
        let state = crate::AppState::new(db.clone(), cfg);
        let master_key = state.master_key;
        let group_id = new_uuid_v7();
        let model_id = new_uuid_v7();
        let now = Utc::now().to_rfc3339();
        let cred = oauth_routes::OAuthCredential {
            provider_type: "openai_codex".into(),
            method: "browser".into(),
            access_token: "token".into(),
            refresh_token: None,
            expires_at: Some(Utc::now().timestamp() + 3600),
            account: Some("group@example.com".into()),
            account_id: None,
        };
        let enc = oauth_routes::encrypt_credential(&master_key, &cred).unwrap();
        sqlx::query(
            "INSERT INTO ai_provider_groups (id, name, provider_type, api_type, base_url, use_full_url, is_active, created_at, updated_at, auth_mode, oauth_json_encrypted, oauth_account, oauth_expires_at) \
             VALUES (?, 'OpenAI Codex', 'openai_codex', 'responses', 'https://chatgpt.com/backend-api/codex', 0, 1, ?, ?, 'oauth', ?, 'group@example.com', ?)",
        )
        .bind(&group_id)
        .bind(&now)
        .bind(&now)
        .bind(&enc)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO ai_backend_configs (id, name, provider_type, api_type, base_url, use_full_url, model_id, is_active, created_at, updated_at, group_id, auth_mode) \
             VALUES (?, 'GPT-6-Luna', 'openai_codex', 'responses', 'https://chatgpt.com/backend-api/codex', 0, 'gpt-6-luna', 1, ?, ?, ?, 'oauth')",
        )
        .bind(&model_id)
        .bind(&now)
        .bind(&now)
        .bind(&group_id)
        .execute(db.pool())
        .await
        .unwrap();

        let app = crate::build_router(state);
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri(format!("/api/ai-cowork/providers/{model_id}"))
                    .header("content-type", "application/json")
                    .body(Body::from(json!({ "supportsImageGen": true }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = res.status().as_u16();
        let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        assert_eq!(status, 200, "grouped OAuth PATCH failed: {body}");
        assert_eq!(body["supportsImageGen"], true);
        assert_eq!(body["hasOAuth"], true);
        assert_eq!(body["oauthAccount"], "group@example.com");

        // The row itself keeps inheriting the group credential (no copy needed).
        let (own,): (Option<String>,) =
            sqlx::query_as("SELECT oauth_json_encrypted FROM ai_backend_configs WHERE id = ?")
                .bind(&model_id)
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert!(own.as_deref().unwrap_or("").is_empty());
    }

    #[tokio::test]
    async fn image_gen_auto_delegates_to_active_codex_when_proxy_stale() {
        let db = vcore_db::DbPool::open_in_memory().await.unwrap();
        let mut cfg = vcore_core::AppConfig::from_env();
        let data_dir = std::env::temp_dir().join(format!("vcore-img-auto-{}", new_uuid_v7()));
        cfg.data_dir = data_dir.clone();
        cfg.db_path = data_dir.join("cowork.db");
        let state = crate::AppState::new(db.clone(), cfg);
        let now = Utc::now().to_rfc3339();
        let group_id = new_uuid_v7();
        let codex_id = new_uuid_v7();
        let chat_id = new_uuid_v7();
        let stale_proxy_id = new_uuid_v7();

        sqlx::query(
            "INSERT INTO ai_provider_groups (id, name, provider_type, api_type, base_url, use_full_url, is_active, created_at, updated_at, auth_mode) \
             VALUES (?, 'OpenAI Codex', 'openai_codex', 'responses', 'https://chatgpt.com/backend-api/codex', 0, 1, ?, ?, 'oauth')",
        )
        .bind(&group_id)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
        // Codex row whose Image Gen Tool gate is still off (as in the legacy
        // default seed) - still usable as drawing transport.
        sqlx::query(
            "INSERT INTO ai_backend_configs (id, name, provider_type, api_type, base_url, use_full_url, model_id, is_active, created_at, updated_at, group_id, auth_mode) \
             VALUES (?, 'GPT-6-Luna', 'openai_codex', 'responses', 'https://chatgpt.com/backend-api/codex', 0, 'gpt-6-luna', 1, ?, ?, ?, 'oauth')",
        )
        .bind(&codex_id)
        .bind(&now)
        .bind(&now)
        .bind(&group_id)
        .execute(db.pool())
        .await
        .unwrap();
        // Legacy OpenCode Go row wrongly stored as the image-gen proxy.
        sqlx::query(
            "INSERT INTO ai_backend_configs (id, name, provider_type, api_type, base_url, use_full_url, model_id, is_active, created_at, updated_at) \
             VALUES (?, 'GPT-6 Luna', 'opencode_go', 'chat-completions', 'https://opencode.ai/zen/go/v1', 0, 'gpt-6-luna', 1, ?, ?)",
        )
        .bind(&stale_proxy_id)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
        // Chat backend with the tool gate ON and the stale proxy id.
        sqlx::query(
            "INSERT INTO ai_backend_configs (id, name, provider_type, api_type, base_url, use_full_url, model_id, is_active, supports_image_gen, image_gen_proxy_backend_id, created_at, updated_at) \
             VALUES (?, 'DeepSeek V4.1 Flash 1214', 'opencode_go', 'chat-completions', 'https://opencode.ai/zen/go/v1', 0, 'deepseek-v4.1-flash', 1, 1, ?, ?, ?)",
        )
        .bind(&chat_id)
        .bind(&stale_proxy_id)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();

        let resolved = resolve_run_backends(&state, Some(&chat_id)).await.unwrap();
        let image_gen = resolved
            .image_gen
            .expect("generate_image config must resolve even with a stale proxy");
        assert_eq!(image_gen.id, codex_id, "drawing must auto-delegate to the Codex row");

        // Gate off on the chat backend still keeps the tool unregistered.
        sqlx::query("UPDATE ai_backend_configs SET supports_image_gen = 0 WHERE id = ?")
            .bind(&chat_id)
            .execute(db.pool())
            .await
            .unwrap();
        let resolved = resolve_run_backends(&state, Some(&chat_id)).await.unwrap();
        assert!(resolved.image_gen.is_none());
    }
}
