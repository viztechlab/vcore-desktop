//! Server-side executor for the assistant's `vcore_settings` tool.
//!
//! Every read/write goes through the same handlers/services as the HTTP API
//! (including secret encryption), so the tool cannot drift from the UI. The
//! tool output is intentionally compact and never contains secret values:
//! API keys, SMTP passwords, OAuth credentials and remote tokens are
//! write-only. Large lists are capped; secret fields only expose booleans
//! like `hasApiKey` / `saved` / `hasToken`.

use anyhow::{anyhow, bail, Context, Result};
use axum::extract::{Path, State};
use axum::Json;
use serde_json::{json, Value};
use vcore_core::{AppMode, ProviderDto, ProviderGroupDto, UserDto};
use vcore_remote::{RemoteWorkspaceDto, UpdateRemoteWorkspace};
use vcore_workflow::{
    create_automation, delete_automation, get_automation, list_automation_runs, list_automations,
    set_automation_status, update_automation, CreateAutomationReq, UpdateAutomationReq,
};

use crate::prefs_routes;
use crate::{ai_backend, mail, AppError, AppState};

const MAX_LIST: usize = 50;

fn msg(e: AppError) -> anyhow::Error {
    anyhow!(e.message().to_string())
}

fn bad(msg: impl Into<String>) -> anyhow::Error {
    anyhow!(msg.into())
}

fn action(args: &Value) -> Result<String> {
    let a = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_ascii_lowercase();
    if a.is_empty() {
        bail!("action is required (list, get, set, create, update, delete, test or run)");
    }
    Ok(a)
}

fn area(args: &Value) -> Option<String> {
    args.get("area")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase().replace('_', "-"))
}

fn id_of(args: &Value) -> Option<String> {
    args.get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn data_of(args: &Value) -> Value {
    args.get("data").cloned().unwrap_or_else(|| json!({}))
}

fn data_object(args: &Value) -> Result<serde_json::Map<String, Value>> {
    let data = data_of(args);
    match data {
        Value::Object(map) => Ok(map),
        Value::Null => Ok(serde_json::Map::new()),
        _ => bail!("data must be a JSON object"),
    }
}

pub(crate) fn areas_index() -> Value {
    json!({
        "areas": [
            {"area":"installation", "description":"Active VCORE profile and executable paths", "actions":["get"]},
            {"area":"database", "description":"SQLite migration status and consistent local snapshot", "actions":["get","run"], "fields":["operation (backup)"]},
            {"area":"skills", "description":"List skills or create an opt-in custom skill", "actions":["list","create"], "fields":["name","description","content"]},
            {
                "area": "providers",
                "description": "AI backends / model providers",
                "actions": ["list", "get", "create", "update", "delete", "test"],
                "fields": ["name", "providerType", "apiType", "baseUrl", "useFullUrl", "modelId", "apiKey (write-only)", "authMode", "isActive", "isDefault", "isVision", "supportsPdf", "supportsAudio", "supportsVideo", "supportsImageGen", "thinking", "thinkingLevel", "thinkingProfile", "maxTokens", "contextWindow", "temperature", "topP", "seed", "fallbackBackendIds", "retryCount", "timeoutMs", "defaultInstruction", "comments", "customHeaders", "orchestratorConfig", "*ProxyBackendId"]
            },
            {
                "area": "provider-groups",
                "description": "Shared endpoint groups with multiple discovered models",
                "actions": ["list", "get", "create", "update", "delete"],
                "fields": ["name", "providerType", "apiType", "baseUrl", "useFullUrl", "apiKey (write-only)", "authMode", "customHeaders", "isActive", "models[]"]
            },
            {
                "area": "mail",
                "description": "SMTP email notifications",
                "actions": ["get", "update", "test"],
                "fields": ["enabled", "host", "port", "tls (tls|starttls)", "user", "password (write-only; omit to keep)", "from", "to"]
            },
            {
                "area": "profile",
                "description": "Profile of the current/primary user (or optional id)",
                "actions": ["get", "update"],
                "fields": ["displayName", "nickname", "email", "phone", "bio", "presenceMessage", "avatarUrl (data URL; empty clears)", "sceneAvatarId"]
            },
            {
                "area": "users",
                "description": "Local user accounts",
                "actions": ["list", "get", "create", "update"],
                "fields": ["username (create)", "displayName", "password (create only; write-only)", "isAdmin (create)", "nickname", "email", "phone", "bio", "presenceMessage", "avatarUrl", "sceneAvatarId"]
            },
            {
                "area": "remote-workspaces",
                "description": "LAN portable EXE clients and SSH agents",
                "actions": ["list", "get", "create", "update", "delete", "test"],
                "fields": ["name", "transport (exe|ssh)", "baseUrl", "token (write-only; returned once as plainToken on create if generated)", "sshHost", "sshPort", "sshUsername", "sshAuth (write-only)", "sshHostKey"]
            },
            {
                "area": "mode",
                "description": "Deployment mode and Team network",
                "actions": ["get", "update"],
                "fields": ["mode (local|host|join)", "port (1024-65535)", "joinUrl (host:port)", "mdnsEnabled"]
            },
            {
                "area": "downloads",
                "description": "Per-device Save As folder and Ask-where-to-save toggle",
                "actions": ["get", "update"],
                "fields": ["dir (empty string resets to system Downloads)", "ask (true = show Save As dialog; false = save directly to dir/system Downloads; default true)"]
            },
            {
                "area": "notifications",
                "description": "Desktop notification categories",
                "actions": ["get", "update"],
                "fields": ["enabled", "teams", "mentions", "agents", "questions", "errors", "focused", "preview"]
            },
            {
                "area": "maintenance",
                "description": "SQLite WAL maintenance",
                "actions": ["get", "run"],
                "fields": []
            }
        ],
        "notes": [
            "update/delete/test need id for providers, provider-groups, users and remote-workspaces.",
            "action=set behaves like update when id is present, otherwise like create for list-style areas.",
            "Secrets are write-only and never returned; read-only status flags (hasApiKey, hasOAuth, saved, hasToken) show whether one is stored.",
            "Use vcore_setup_guide for field meanings and UI paths; inspect with get before changing."
        ]
    })
}

fn compact_provider(p: &ProviderDto, full: bool) -> Value {
    let mut v = json!({
        "id": p.id,
        "name": p.name,
        "code": p.code,
        "providerType": p.provider_type,
        "apiType": p.api_type,
        "modelId": p.model_id,
        "baseUrl": p.base_url,
        "useFullUrl": p.use_full_url,
        "isActive": p.is_active,
        "isDefault": p.is_default,
        "authMode": p.auth_mode,
        "hasApiKey": p.has_api_key,
        "hasOAuth": p.has_oauth,
        "oauthAccount": p.oauth_account,
        "isVision": p.is_vision,
        "supportsPdf": p.supports_pdf,
        "supportsAudio": p.supports_audio,
        "supportsVideo": p.supports_video,
        "supportsImageGen": p.supports_image_gen,
        "fallbackBackendIds": p.fallback_backend_ids,
        "groupId": p.group_id,
        "groupName": p.group_name,
    });
    if full {
        v["maxTokens"] = json!(p.max_tokens);
        v["contextWindow"] = json!(p.context_window);
        v["effectiveContextWindow"] = json!(p.effective_context_window);
        v["temperature"] = json!(p.temperature);
        v["topP"] = json!(p.top_p);
        v["seed"] = json!(p.seed);
        v["thinking"] = json!(p.thinking);
        v["thinkingLevel"] = json!(p.thinking_level);
        v["thinkingProfile"] = json!(p.thinking_profile);
        v["debugReasoning"] = json!(p.debug_reasoning);
        v["retryCount"] = json!(p.retry_count);
        v["timeoutMs"] = json!(p.timeout_ms);
        v["defaultInstruction"] = json!(p.default_instruction);
        v["comments"] = json!(p.comments);
        v["oauthExpiresAt"] = json!(p.oauth_expires_at);
        v["visionProxyBackendId"] = json!(p.vision_proxy_backend_id);
        v["pdfProxyBackendId"] = json!(p.pdf_proxy_backend_id);
        v["audioProxyBackendId"] = json!(p.audio_proxy_backend_id);
        v["videoProxyBackendId"] = json!(p.video_proxy_backend_id);
        v["imageGenProxyBackendId"] = json!(p.image_gen_proxy_backend_id);
        v["videoGenProxyBackendId"] = json!(p.video_gen_proxy_backend_id);
    }
    // customHeaders / orchestratorConfig are deliberately omitted: headers can
    // carry auth material and the rest is not needed for a setup summary.
    v
}

fn compact_group(g: &ProviderGroupDto, full: bool) -> Value {
    let mut v = json!({
        "id": g.id,
        "name": g.name,
        "providerType": g.provider_type,
        "apiType": g.api_type,
        "baseUrl": g.base_url,
        "useFullUrl": g.use_full_url,
        "isActive": g.is_active,
        "authMode": g.auth_mode,
        "hasApiKey": g.has_api_key,
        "hasOAuth": g.has_oauth,
        "oauthAccount": g.oauth_account,
        "modelCount": g.model_count,
    });
    if full {
        v["oauthExpiresAt"] = json!(g.oauth_expires_at);
        v["createdAt"] = json!(g.created_at);
        v["updatedAt"] = json!(g.updated_at);
    }
    v
}

fn compact_user(u: &UserDto, full: bool) -> Value {
    let mut v = json!({
        "id": u.id,
        "username": u.username,
        "displayName": u.display_name,
        "isAdmin": u.is_admin,
        "isActive": u.is_active,
    });
    if full {
        v["nickname"] = json!(u.nickname);
        v["email"] = json!(u.email);
        v["phone"] = json!(u.phone);
        v["bio"] = json!(u.bio);
        v["presenceStatus"] = json!(u.presence_status);
        v["presenceMessage"] = json!(u.presence_message);
        v["hasProfilePicture"] = json!(u.avatar_url.as_deref().is_some_and(|s| !s.is_empty()));
        v["sceneAvatarId"] = json!(u.scene_avatar_id);
    }
    v
}

fn compact_remote(w: &RemoteWorkspaceDto, full: bool) -> Value {
    let mut v = json!({
        "id": w.id,
        "name": w.name,
        "transport": w.transport,
        "baseUrl": w.base_url,
        "hasToken": w.has_token,
        "sshHost": w.ssh_host,
        "sshPort": w.ssh_port,
        "sshUsername": w.ssh_username,
        "sshAuthMode": w.ssh_auth_mode,
        "hasSshAuth": w.has_ssh_auth,
        "sshHostKey": w.ssh_host_key,
        "lastSeenAt": w.last_seen_at,
    });
    if full {
        v["ownerId"] = json!(w.owner_id);
        v["capabilities"] = w.agent_capabilities.clone();
        v["createdAt"] = json!(w.created_at);
        v["updatedAt"] = json!(w.updated_at);
    }
    v
}

async fn primary_user_id(state: &AppState) -> Result<String> {
    let (id,): (String,) =
        sqlx::query_as("SELECT id FROM users ORDER BY is_admin DESC, created_at ASC LIMIT 1")
            .fetch_one(state.db.pool())
            .await
            .context("No local user exists yet")?;
    Ok(id)
}

async fn providers_list(state: &AppState) -> Result<Vec<ProviderDto>> {
    Ok(ai_backend::list_providers(State(state.clone()), axum::http::HeaderMap::new())
        .await
        .map_err(msg)?
        .0)
}

async fn groups_list(state: &AppState) -> Result<Vec<ProviderGroupDto>> {
    Ok(ai_backend::list_provider_groups(State(state.clone()), axum::http::HeaderMap::new())
        .await
        .map_err(msg)?
        .0)
}

async fn users_list(state: &AppState) -> Result<Vec<UserDto>> {
    Ok(crate::list_users(State(state.clone())).await.map_err(msg)?.0)
}

async fn maintenance_status(state: &AppState) -> Result<Value> {
    let cfg = state.config.read().await.clone();
    let st = vcore_office::maintenance_status(&state.db, &cfg.db_path)
        .await
        .map_err(|e| anyhow!(e.to_string()))?;
    Ok(serde_json::to_value(st)?)
}

async fn maintenance_sweep(state: &AppState) -> Result<Value> {
    let cfg = state.config.read().await.clone();
    let st = vcore_office::run_sweep(&state.db, &cfg.db_path)
        .await
        .map_err(|e| anyhow!(e.to_string()))?;
    Ok(serde_json::to_value(st)?)
}

async fn get_area(state: &AppState, area: &str, id: Option<&str>) -> Result<Value> {
    match area {
        "installation" => {
            let cfg = state.config.read().await.clone();
            Ok(json!({
                "executable": std::env::current_exe()?,
                "dataDir": cfg.data_dir, "database": cfg.db_path,
                "skillsDir": crate::ext_routes::skills_base_dir(state).await,
                "memoryDir": cfg.data_dir.join("memory")
            }))
        }
        "database" => {
            let (version, failed): (Option<i64>, i64) = sqlx::query_as(
                "SELECT MAX(CASE WHEN success THEN version END), COUNT(CASE WHEN NOT success THEN 1 END) FROM _sqlx_migrations"
            ).fetch_one(state.db.pool()).await?;
            Ok(json!({"version":version, "failedMigrations":failed, "maintenance":maintenance_status(state).await?}))
        }
        "skills" => {
            let rows = vcore_workflow::list_skills(&state.db).await?;
            Ok(json!({"skills":rows.iter().map(|s| &s.name).collect::<Vec<_>>()}))
        }
        "providers" => {
            let rows = providers_list(state).await?;
            if let Some(id) = id {
                let p = rows
                    .iter()
                    .find(|p| p.id == id)
                    .ok_or_else(|| bad(format!("Provider '{id}' not found. Use action=list to see ids.")))?;
                Ok(json!({ "provider": compact_provider(p, true) }))
            } else {
                let total = rows.len();
                Ok(json!({
                    "providers": rows.iter().take(MAX_LIST).map(|p| compact_provider(p, false)).collect::<Vec<_>>(),
                    "total": total,
                    "truncated": total > MAX_LIST,
                }))
            }
        }
        "provider-groups" => {
            let rows = groups_list(state).await?;
            if let Some(id) = id {
                let g = rows
                    .iter()
                    .find(|g| g.id == id)
                    .ok_or_else(|| bad(format!("Provider group '{id}' not found.")))?;
                Ok(json!({ "providerGroup": compact_group(g, true) }))
            } else {
                let total = rows.len();
                Ok(json!({
                    "providerGroups": rows.iter().take(MAX_LIST).map(|g| compact_group(g, false)).collect::<Vec<_>>(),
                    "total": total
                }))
            }
        }
        "mail" => {
            let cfg = mail::load(State(state.clone())).await.map_err(msg)?.0;
            Ok(json!({ "mail": cfg }))
        }
        "profile" | "users" => {
            let rows = users_list(state).await?;
            if let Some(id) = id {
                let u = rows
                    .iter()
                    .find(|u| u.id == id)
                    .ok_or_else(|| bad(format!("User '{id}' not found.")))?;
                let key = if area == "profile" { "profile" } else { "user" };
                return Ok(json!({ key: compact_user(u, true) }));
            }
            if area == "profile" {
                let primary = primary_user_id(state).await?;
                let u = rows
                    .iter()
                    .find(|u| u.id == primary)
                    .ok_or_else(|| bad("Primary user not found"))?;
                Ok(json!({ "profile": compact_user(u, true) }))
            } else {
                let total = rows.len();
                Ok(json!({
                    "users": rows.iter().take(MAX_LIST).map(|u| compact_user(u, false)).collect::<Vec<_>>(),
                    "total": total
                }))
            }
        }
        "remote-workspaces" => {
            let rows = vcore_remote::list_workspaces(&state.db)
                .await
                .map_err(|e| anyhow!(e.to_string()))?;
            if let Some(id) = id {
                let w = rows
                    .iter()
                    .find(|w| w.id == id)
                    .ok_or_else(|| bad(format!("Remote workspace '{id}' not found.")))?;
                Ok(json!({ "workspace": compact_remote(w, true) }))
            } else {
                let total = rows.len();
                Ok(json!({
                    "workspaces": rows.iter().take(MAX_LIST).map(|w| compact_remote(w, false)).collect::<Vec<_>>(),
                    "total": total
                }))
            }
        }
        "mode" => {
            let m = crate::get_mode(State(state.clone())).await.map_err(msg)?.0;
            Ok(json!({ "mode": serde_json::to_value(m)? }))
        }
        "downloads" => {
            let dir = prefs_routes::read_download_dir(state).await.map_err(msg)?;
            let ask = prefs_routes::read_download_ask(state).await.map_err(msg)?;
            Ok(json!({
                "dir": dir,
                "ask": ask,
                "usesSystemDefault": dir.is_empty(),
            }))
        }
        "notifications" => {
            let prefs = prefs_routes::read_notifications(state).await.map_err(msg)?;
            Ok(json!({ "notifications": prefs }))
        }
        "maintenance" => Ok(json!({ "maintenance": maintenance_status(state).await? })),
        other => bail!(
            "Unknown area '{other}'. Available: providers, provider-groups, mail, profile, users, remote-workspaces, mode, downloads, notifications, maintenance."
        ),
    }
}

fn parse_mode(raw: &str) -> Result<AppMode> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "local" => Ok(AppMode::Local),
        "host" => Ok(AppMode::Host),
        "join" => Ok(AppMode::Join),
        other => bail!("mode must be local, host or join (got '{other}')."),
    }
}

async fn update_mode(state: &AppState, data: &serde_json::Map<String, Value>) -> Result<Value> {
    for key in data.keys() {
        if !matches!(key.as_str(), "mode" | "port" | "joinUrl" | "mdnsEnabled") {
            bail!("Unknown mode field '{key}'. Allowed: mode, port, joinUrl, mdnsEnabled.");
        }
    }
    let cur = crate::get_mode(State(state.clone())).await.map_err(msg)?.0;
    let mode = match data.get("mode") {
        Some(Value::String(s)) => parse_mode(s)?,
        Some(_) => bail!("mode must be a string (local, host or join)."),
        None => cur.mode,
    };
    let port = match data.get("port") {
        Some(v) => {
            let n = v
                .as_u64()
                .ok_or_else(|| bad("port must be an integer between 1024 and 65535"))?;
            if !(1024..=65535).contains(&n) {
                bail!("port must be between 1024 and 65535.");
            }
            n as u16
        }
        None => cur.port,
    };
    let join_url = match data.get("joinUrl") {
        Some(Value::Null) => None,
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                None
            } else {
                Some(t.to_string())
            }
        }
        Some(_) => bail!("joinUrl must be a string like 192.168.1.8:8790."),
        None => cur.join_url.clone(),
    };
    let mdns_enabled = match data.get("mdnsEnabled") {
        Some(v) => Some(
            v.as_bool()
                .ok_or_else(|| bad("mdnsEnabled must be true or false"))?,
        ),
        None => Some(cur.mdns_enabled),
    };
    let req = crate::SwitchModeReq {
        mode,
        port: Some(port),
        join_url,
        mdns_enabled,
    };
    let next = crate::set_mode(State(state.clone()), Json(req))
        .await
        .map_err(msg)?
        .0;
    Ok(json!({ "ok": true, "mode": serde_json::to_value(next)? }))
}

async fn update_mail(state: &AppState, data: &serde_json::Map<String, Value>) -> Result<Value> {
    const ALLOWED: [&str; 8] = ["enabled", "host", "port", "tls", "user", "password", "from", "to"];
    for key in data.keys() {
        if !ALLOWED.contains(&key.as_str()) {
            bail!(
                "Unknown mail field '{key}'. Allowed: {}.",
                ALLOWED.join(", ")
            );
        }
        if key == "tls" {
            if let Some(v) = data.get(key).and_then(Value::as_str) {
                if !matches!(v, "tls" | "starttls") {
                    bail!("tls must be 'tls' or 'starttls'.");
                }
            }
        }
    }
    let current = mail::load(State(state.clone())).await.map_err(msg)?.0;
    let mut merged = current.as_object().cloned().unwrap_or_default();
    merged.remove("saved");
    for (k, v) in data {
        merged.insert(k.clone(), v.clone());
    }
    // mail::save validates addresses/host/password presence and validates TLS
    // by building the SMTP transport on send; keep its own checks as source of
    // truth.
    let saved = mail::save(State(state.clone()), Json(Value::Object(merged)))
        .await
        .map_err(msg)?
        .0;
    Ok(json!({ "ok": true, "mail": saved }))
}

async fn create_area(state: &AppState, area: &str, data: &serde_json::Map<String, Value>) -> Result<Value> {
    let payload = Value::Object(data.clone());
    match area {
        "skills" => {
            let mut req: vcore_workflow::CreateSkillReq = serde_json::from_value(payload)?;
            req.is_auto_inject = Some(false);
            req.auto_inject_scope = None;
            anyhow::ensure!(!req.description.trim().is_empty() && !req.content.trim().is_empty(), "Provide a description and skill instructions.");
            let skill = crate::ext_routes::skills_create(State(state.clone()), Json(req)).await.map_err(msg)?.0;
            Ok(json!({"ok":true,"name":skill.name,"id":skill.id}))
        }
        "providers" => {
            let req: ai_backend::UpsertProviderReq = serde_json::from_value(payload)
                .context("Invalid provider fields (expected camelCase)")?;
            let p = ai_backend::create_provider(State(state.clone()), axum::http::HeaderMap::new(), Json(req))
                .await
                .map_err(msg)?
                .0;
            Ok(json!({
                "ok": true,
                "provider": compact_provider(&p, true),
                "note": "Provider saved. Secrets stay encrypted and are never returned."
            }))
        }
        "provider-groups" => {
            let req: ai_backend::UpsertGroupReq = serde_json::from_value(payload)
                .context("Invalid provider group fields (expected camelCase)")?;
            let g = ai_backend::create_provider_group(State(state.clone()), axum::http::HeaderMap::new(), Json(req))
                .await
                .map_err(msg)?
                .0;
            Ok(json!({ "ok": true, "providerGroup": compact_group(&g, true) }))
        }
        "users" => {
            let req: crate::CreateUserReq = serde_json::from_value(payload)
                .context("Invalid user fields: username, displayName, password (>=4 chars), optional isAdmin")?;
            let u = crate::create_user(State(state.clone()), Json(req))
                .await
                .map_err(msg)?
                .0;
            Ok(json!({ "ok": true, "user": compact_user(&u, true), "note": "Password is hashed and never returned." }))
        }
        "remote-workspaces" => {
            let req: vcore_remote::CreateRemoteWorkspace = serde_json::from_value(payload)
                .context("Invalid remote workspace fields (expected camelCase)")?;
            let owner_id = primary_user_id(state).await?;
            let (ws, token) =
                vcore_remote::create_workspace(&state.db, &state.master_key, &owner_id, req)
                    .await
                    .map_err(|e| anyhow!(e.to_string()))?;
            Ok(json!({
                "ok": true,
                "workspace": compact_remote(&ws, true),
                "plainToken": token,
                "note": "Save/share plainToken now - it is shown only once and is not stored in plaintext."
            }))
        }
        "profile" | "mail" | "mode" | "downloads" | "notifications" | "maintenance" => {
            bail!("Area '{area}' has no create action; use update or set.")
        }
        other => bail!("Unknown area '{other}'."),
    }
}

async fn update_area(
    state: &AppState,
    area: &str,
    id: Option<&str>,
    data: &serde_json::Map<String, Value>,
) -> Result<Value> {
    let payload = Value::Object(data.clone());
    match area {
        "providers" => {
            let id = id.ok_or_else(|| bad("id is required to update a provider."))?;
            let req: ai_backend::UpsertProviderReq = serde_json::from_value(payload)
                .context("Invalid provider fields (expected camelCase)")?;
            let p = ai_backend::update_provider(State(state.clone()), axum::http::HeaderMap::new(), Path(id.to_string()), Json(req))
                .await
                .map_err(msg)?
                .0;
            Ok(json!({ "ok": true, "provider": compact_provider(&p, true) }))
        }
        "provider-groups" => {
            let id = id.ok_or_else(|| bad("id is required to update a provider group."))?;
            let req: ai_backend::UpsertGroupReq = serde_json::from_value(payload)
                .context("Invalid provider group fields (expected camelCase)")?;
            let g = ai_backend::update_provider_group(State(state.clone()), axum::http::HeaderMap::new(), Path(id.to_string()), Json(req))
                .await
                .map_err(msg)?
                .0;
            Ok(json!({ "ok": true, "providerGroup": compact_group(&g, true) }))
        }
        "profile" => {
            let uid = match id {
                Some(id) => id.to_string(),
                None => primary_user_id(state).await?,
            };
            let req: crate::UpdateUserReq = serde_json::from_value(payload)
                .context("Invalid profile fields (expected camelCase)")?;
            let u = crate::update_user(State(state.clone()), axum::http::HeaderMap::new(), Path(uid), Json(req))
                .await
                .map_err(msg)?
                .0;
            Ok(json!({ "ok": true, "profile": compact_user(&u, true) }))
        }
        "users" => {
            let id = id.ok_or_else(|| bad("id is required to update a user."))?;
            let req: crate::UpdateUserReq = serde_json::from_value(payload)
                .context("Invalid user fields (expected camelCase)")?;
            let u = crate::update_user(State(state.clone()), axum::http::HeaderMap::new(), Path(id.to_string()), Json(req))
                .await
                .map_err(msg)?
                .0;
            Ok(json!({ "ok": true, "user": compact_user(&u, true) }))
        }
        "mail" => update_mail(state, data).await,
        "mode" => update_mode(state, data).await,
        "downloads" => {
            for key in data.keys() {
                if !matches!(key.as_str(), "dir" | "downloadDir" | "ask" | "askDownloadLocation") {
                    bail!(
                        "Unknown downloads field '{key}'. Allowed: dir, ask (askDownloadLocation)."
                    );
                }
            }
            let has_dir = data.contains_key("dir") || data.contains_key("downloadDir");
            let ask_raw = data.get("ask").or_else(|| data.get("askDownloadLocation"));
            if !has_dir && ask_raw.is_none() {
                bail!("downloads update needs data.dir and/or data.ask.");
            }
            let dir = if has_dir {
                let raw = data
                    .get("dir")
                    .or_else(|| data.get("downloadDir"))
                    .unwrap();
                let clean = prefs_routes::sanitize_download_dir(raw).map_err(msg)?;
                prefs_routes::write_download_dir(state, &clean)
                    .await
                    .map_err(msg)?
            } else {
                prefs_routes::read_download_dir(state).await.map_err(msg)?
            };
            let ask = if let Some(raw) = ask_raw {
                let flag = raw
                    .as_bool()
                    .ok_or_else(|| bad("downloads ask must be true or false."))?;
                prefs_routes::write_download_ask(state, flag)
                    .await
                    .map_err(msg)?
            } else {
                prefs_routes::read_download_ask(state).await.map_err(msg)?
            };
            Ok(json!({
                "ok": true,
                "dir": dir,
                "ask": ask,
                "usesSystemDefault": dir.is_empty(),
            }))
        }
        "notifications" => {
            let merged = prefs_routes::write_notifications(state, &payload)
                .await
                .map_err(msg)?;
            Ok(json!({ "ok": true, "notifications": merged }))
        }
        "remote-workspaces" => {
            let id = id.ok_or_else(|| bad("id is required to update a remote workspace."))?;
            let req: UpdateRemoteWorkspace = serde_json::from_value(payload)
                .context("Invalid remote workspace fields (expected camelCase)")?;
            let ws = vcore_remote::update_workspace(&state.db, &state.master_key, id, req)
                .await
                .map_err(|e| anyhow!(e.to_string()))?;
            Ok(json!({ "ok": true, "workspace": compact_remote(&ws, true) }))
        }
        "maintenance" => bail!("Area 'maintenance' uses action=run, not update."),
        other => bail!("Unknown area '{other}'."),
    }
}

async fn delete_area(state: &AppState, area: &str, id: Option<&str>) -> Result<Value> {
    let id = id.ok_or_else(|| bad("id is required for delete."))?;
    match area {
        "providers" => {
            let _ = ai_backend::delete_provider(State(state.clone()), axum::http::HeaderMap::new(), Path(id.to_string()))
                .await
                .map_err(msg)?;
        }
        "provider-groups" => {
            let _ = ai_backend::delete_provider_group(State(state.clone()), axum::http::HeaderMap::new(), Path(id.to_string()))
                .await
                .map_err(msg)?;
        }
        "remote-workspaces" => {
            vcore_remote::delete_workspace(&state.db, id)
                .await
                .map_err(|e| anyhow!(e.to_string()))?;
        }
        "users" => bail!("Deleting users is not supported by vcore_settings; use the local UI/API policy."),
        other => bail!("Area '{other}' does not support delete."),
    }
    Ok(json!({ "ok": true, "deleted": id }))
}

async fn test_area(state: &AppState, area: &str, id: Option<&str>) -> Result<Value> {
    match area {
        "providers" => {
            let id = id.ok_or_else(|| bad("id is required to test a provider."))?;
            let result = ai_backend::test_provider(State(state.clone()), Path(id.to_string()))
                .await
                .map_err(msg)?
                .0;
            Ok(json!({ "providerTest": result }))
        }
        "mail" => {
            let event = json!({
                "kind": "test",
                "title": "VCORE Desktop test email",
                "body": "VCORE Desktop is connected to your SMTP server."
            });
            let result = mail::send(State(state.clone()), Json(event))
                .await
                .map_err(msg)?
                .0;
            Ok(json!({
                "mailTest": result,
                "note": if result.get("sent").and_then(Value::as_bool) == Some(true) {
                    "SMTP server accepted the test email."
                } else {
                    "Email is disabled in mail settings (enabled=false); enable it and run test again."
                }
            }))
        }
        "remote-workspaces" => {
            let id = id.ok_or_else(|| bad("id is required to test a remote workspace."))?;
            let probe = vcore_remote::probe_remote(&state.db, &state.master_key, id)
                .await
                .map_err(|e| anyhow!(e.to_string()))?;
            Ok(json!({ "remoteTest": serde_json::to_value(probe)? }))
        }
        other => bail!("Area '{other}' does not support test. Supported: providers, mail, remote-workspaces."),
    }
}

async fn run_area(state: &AppState, area: Option<&str>) -> Result<Value> {
    match area.unwrap_or("maintenance") {
        "maintenance" => Ok(json!({ "ok": true, "maintenance": maintenance_sweep(state).await? })),
        other => bail!("Area '{other}' has no run action. Supported: maintenance."),
    }
}

/// Execute one `vcore_settings` / `automation` host tool call.
pub async fn execute(state: &AppState, args: Value) -> Result<Value> {
    if args["__tool"] == "artifacts" { return crate::artifacts::tool(state,args).await; }
    if args.get("__tool").and_then(Value::as_str) == Some("automation") {
        return execute_automation_tool(state, &args).await;
    }
    let action = action(&args)?;
    let area = area(&args);
    let id = id_of(&args);

    if action == "list" {
        return match area.as_deref() {
            None => Ok(areas_index()),
            Some(a) => get_area(state, a, id.as_deref()).await,
        };
    }
    if action == "sweep" {
        return run_area(state, Some("maintenance")).await;
    }
    let area = area.ok_or_else(|| bad("area is required for this action. Call action=list to see areas."))?;
    match action.as_str() {
        "get" => get_area(state, &area, id.as_deref()).await,
        "create" => {
            let data = data_object(&args)?;
            create_area(state, &area, &data).await
        }
        "update" => {
            let data = data_object(&args)?;
            update_area(state, &area, id.as_deref(), &data).await
        }
        "set" => {
            let data = data_object(&args)?;
            if id.is_none()
                && matches!(area.as_str(), "providers" | "provider-groups" | "users" | "remote-workspaces")
            {
                create_area(state, &area, &data).await
            } else {
                update_area(state, &area, id.as_deref(), &data).await
            }
        }
        "delete" => delete_area(state, &area, id.as_deref()).await,
        "test" => test_area(state, &area, id.as_deref()).await,
        "run" if area == "database" => {
            anyhow::ensure!(args["data"]["operation"] == "backup", "Only operation=backup is supported");
            let dir = state.config.read().await.data_dir.join("backups");
            tokio::fs::create_dir_all(&dir).await?;
            let path = dir.join(format!("cowork-{}.db", vcore_core::new_uuid_v7()));
            // SQLite snapshots the WAL as well. The caller cannot choose an output path.
            sqlx::query("VACUUM INTO ?").bind(path.to_string_lossy().as_ref()).execute(state.db.pool()).await?;
            if let Err(error)=crate::asset_files::pack_backup(state,&path).await {
                let _=tokio::fs::remove_file(&path).await;
                return Err(error);
            }
            Ok(json!({"ok":true,"backup":path,"bytes":tokio::fs::metadata(&path).await?.len()}))
        }
        "run" => run_area(state, Some(&area)).await,
        other => bail!("Unknown action '{other}'. Use list, get, set, create, update, delete, test or run."),
    }
}

/// Automation host tool (`automation`): thin wrapper over the same service
/// functions/routes the Automations UI uses.
async fn execute_automation_tool(state: &AppState, args: &Value) -> Result<Value> {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_ascii_lowercase();
    let id = args
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let data = args
        .get("data")
        .cloned()
        .unwrap_or_else(|| json!({}));
    match action.as_str() {
        "list" => {
            let rows = list_automations(&state.db)
                .await
                .context("list automations")?;
            Ok(serde_json::to_value(rows)?)
        }
        "get" => {
            let Some(id) = id else { bail!("id is required for action=get") };
            let row = get_automation(&state.db, id)
                .await
                .context("get automation")?;
            match row {
                Some(v) => Ok(serde_json::to_value(v)?),
                None => bail!("Automation not found: {id}"),
            }
        }
        "create" => {
            let req: CreateAutomationReq =
                serde_json::from_value(data).context("invalid automation data")?;
            let uid = primary_user_id(state).await?;
            let created = create_automation(&state.db, &uid, req)
                .await
                .context("create automation")?;
            Ok(serde_json::to_value(created)?)
        }
        "update" => {
            let Some(id) = id else { bail!("id is required for action=update") };
            let req: UpdateAutomationReq =
                serde_json::from_value(data).context("invalid automation data")?;
            let updated = update_automation(&state.db, id, req)
                .await
                .context("update automation")?;
            Ok(serde_json::to_value(updated)?)
        }
        "delete" => {
            let Some(id) = id else { bail!("id is required for action=delete") };
            delete_automation(&state.db, id)
                .await
                .context("delete automation")?;
            Ok(json!({ "ok": true }))
        }
        "pause" | "resume" => {
            let Some(id) = id else {
                bail!("id is required for action={action}");
            };
            let status = if action == "pause" { "paused" } else { "active" };
            let updated = set_automation_status(&state.db, id, status)
                .await
                .context("update automation status")?;
            Ok(serde_json::to_value(updated)?)
        }
        "run" => {
            let Some(id) = id else { bail!("id is required for action=run") };
            let input = data.get("input").cloned().unwrap_or_else(|| json!({}));
            let run_id = state
                .automations
                .run_now(state.clone(), id, input)
                .await
                .context("run automation")?;
            Ok(json!({ "ok": true, "runId": run_id }))
        }
        "runs" => {
            let Some(id) = id else { bail!("id is required for action=runs") };
            let runs = list_automation_runs(&state.db, id)
                .await
                .context("list automation runs")?;
            Ok(serde_json::to_value(runs)?)
        }
        "emit" => {
            let event = data
                .get("event")
                .and_then(Value::as_str)
                .or_else(|| args.get("event").and_then(Value::as_str))
                .unwrap_or("")
                .trim()
                .to_string();
            let payload = data.get("payload").cloned().unwrap_or_else(|| json!({}));
            let res = state
                .automations
                .emit_event(state.clone(), &event, payload)
                .await
                .context("emit automation event")?;
            Ok(serde_json::to_value(res)?)
        }
        other => bail!(
            "Unknown automation action '{other}'. Use list, get, create, update, delete, pause, resume, run, runs or emit."
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vcore_core::AppConfig;
    use vcore_db::DbPool;

    async fn test_state() -> AppState {
        let dir = std::env::temp_dir().join(format!("vcore-settings-test-{}", vcore_core::new_uuid_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = DbPool::open_in_memory().await.unwrap();
        let mut cfg = AppConfig::from_env();
        cfg.data_dir = dir.clone();
        cfg.db_path = dir.join("cowork.db");
        AppState::new(db, cfg)
    }

    #[tokio::test]
    async fn official_skill_and_active_profile_snapshot() {
        // An in-memory SQLite connection also opens VACUUM INTO targets in memory.
        let dir = tempfile::tempdir().unwrap();
        let mut cfg = AppConfig::from_env();
        cfg.data_dir = dir.path().to_owned();
        cfg.db_path = cfg.data_dir.join("cowork.db");
        let state = AppState::new(DbPool::open(&cfg.db_path).await.unwrap(), cfg);
        let paths = execute(&state, json!({"action":"get","area":"installation"})).await.unwrap();
        assert_eq!(paths["database"], json!(state.config.read().await.db_path));
        let skills = execute(&state, json!({"action":"list","area":"skills"})).await.unwrap();
        assert!(skills["skills"].as_array().unwrap().contains(&json!("vcore")));
        let status = execute(&state, json!({"action":"get","area":"database"})).await.unwrap();
        assert_eq!(status["failedMigrations"], 0);
        assert!(status["version"].is_number());
        assert!(execute(&state, json!({"action":"run","area":"database","data":{"operation":"drop"}})).await.is_err());
        let snapshot = execute(&state, json!({"action":"run","area":"database","data":{"operation":"backup"}})).await.unwrap();
        let path = std::path::Path::new(snapshot["backup"].as_str().unwrap());
        assert!(path.starts_with(state.config.read().await.data_dir.join("backups")));
        let pool = sqlx::SqlitePool::connect_with(sqlx::sqlite::SqliteConnectOptions::new().filename(path).read_only(true)).await.unwrap();
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cowork_skills WHERE name='vcore' AND source='BUILTIN'").fetch_one(&pool).await.unwrap();
        assert_eq!(count, 1);
        pool.close().await;
        let learned = execute(&state, json!({"action":"create","area":"skills","data":{
            "name":"review-results","description":"Review test results","content":"Compare the reports.","isAutoInject":true
        }})).await.unwrap();
        assert_eq!(learned["name"], "review-results");
        let auto: i64 = sqlx::query_scalar("SELECT is_auto_inject FROM cowork_skills WHERE name='review-results'").fetch_one(state.db.pool()).await.unwrap();
        assert_eq!(auto, 0);
        state.db.pool().close().await;
        assert!(crate::command_instruction("automation", true, "thread").unwrap().contains("action=list"));
        assert!(crate::command_instruction("schedule", false, "demo-id").unwrap().contains("demo-id"));
    }

    #[tokio::test]
    async fn downloads_and_notifications_round_trip_and_validate() {
        let state = test_state().await;
        let got = execute(&state, json!({"action":"get","area":"downloads"})).await.unwrap();
        assert_eq!(got["dir"], "");
        assert_eq!(got["ask"], true);
        assert_eq!(got["usesSystemDefault"], true);

        let set = execute(&state, json!({
            "action":"update","area":"downloads","data":{"dir":"C:\\Users\\Test\\Downloads\\VCORE","ask":false}
        })).await.unwrap();
        assert_eq!(set["dir"], "C:\\Users\\Test\\Downloads\\VCORE");
        assert_eq!(set["ask"], false);
        let got = execute(&state, json!({"action":"get","area":"downloads"})).await.unwrap();
        assert_eq!(got["dir"], "C:\\Users\\Test\\Downloads\\VCORE");
        assert_eq!(got["ask"], false);

        let only_ask = execute(&state, json!({
            "action":"set","area":"downloads","data":{"askDownloadLocation":true}
        })).await.unwrap();
        assert_eq!(only_ask["ask"], true);
        assert_eq!(only_ask["dir"], "C:\\Users\\Test\\Downloads\\VCORE");
        let bad = execute(&state, json!({
            "action":"update","area":"downloads","data":{"ask":"nope"}
        })).await.unwrap_err().to_string();
        assert!(bad.contains("true or false"), "{bad}");

        let prefs = execute(&state, json!({"action":"get","area":"notifications"})).await.unwrap();
        assert_eq!(prefs["notifications"]["enabled"], false);
        assert_eq!(prefs["notifications"]["agents"], true);

        let updated = execute(&state, json!({
            "action":"set","area":"notifications","data":{"enabled":true,"preview":true}
        })).await.unwrap();
        assert_eq!(updated["notifications"]["enabled"], true);
        assert_eq!(updated["notifications"]["preview"], true);
        assert_eq!(updated["notifications"]["teams"], true);

        let err = execute(&state, json!({
            "action":"set","area":"notifications","data":{"notifications":true}
        })).await.unwrap_err().to_string();
        assert!(err.contains("Unknown notification option"), "{err}");
        let err = execute(&state, json!({
            "action":"set","area":"notifications","data":{"agents":"yes"}
        })).await.unwrap_err().to_string();
        assert!(err.contains("true or false"), "{err}");
    }

    #[tokio::test]
    async fn providers_are_managed_without_ever_returning_secrets() {
        let state = test_state().await;
        let created = execute(&state, json!({
            "action":"create","area":"providers",
            "data":{
                "name":"Test Provider",
                "providerType":"opencode_go",
                "modelId":"test-model",
                "apiKey":"super-secret-key-value",
                "isDefault":true
            }
        })).await.unwrap();
        let text = created.to_string();
        assert!(!text.contains("super-secret-key-value"), "secret leaked: {text}");
        let id = created["provider"]["id"].as_str().unwrap().to_string();
        assert_eq!(created["provider"]["hasApiKey"], true);

        let listed = execute(&state, json!({"action":"list","area":"providers"})).await.unwrap();
        let before_total = listed["total"].as_u64().unwrap();
        assert!(before_total >= 1);
        assert!(listed["providers"].as_array().unwrap().iter().any(|p| p["id"] == id));
        assert!(!listed.to_string().contains("super-secret-key-value"));

        let detail = execute(&state, json!({"action":"get","area":"providers","id":id})).await.unwrap();
        assert_eq!(detail["provider"]["modelId"], "test-model");
        assert!(!detail.to_string().contains("super-secret-key-value"));

        let updated = execute(&state, json!({
            "action":"update","area":"providers","id":id,
            "data":{"modelId":"test-model-2","temperature":0.25}
        })).await.unwrap();
        assert_eq!(updated["provider"]["modelId"], "test-model-2");
        assert_eq!(updated["provider"]["hasApiKey"], true);
        let numeric = updated["provider"]["temperature"].as_f64().unwrap();
        assert!((numeric - 0.25).abs() < 0.001, "temperature {numeric}");

        let cleared = execute(&state, json!({
            "action":"set","area":"providers","id":id,"data":{"clearApiKey":true}
        })).await.unwrap();
        assert_eq!(cleared["provider"]["hasApiKey"], false);

        let deleted = execute(&state, json!({"action":"delete","area":"providers","id":id})).await.unwrap();
        assert_eq!(deleted["ok"], true);
        let listed = execute(&state, json!({"action":"list","area":"providers"})).await.unwrap();
        assert_eq!(listed["total"].as_u64().unwrap(), before_total - 1);
        assert!(!listed["providers"].as_array().unwrap().iter().any(|p| p["id"] == id));
    }

    #[tokio::test]
    async fn users_profile_mode_remote_and_mail_round_trip() {
        let state = test_state().await;
        let profile = execute(&state, json!({"action":"get","area":"profile"})).await.unwrap();
        let uid = profile["profile"]["id"].as_str().unwrap().to_string();
        assert!(profile["profile"]["displayName"].is_string());

        let renamed = execute(&state, json!({
            "action":"update","area":"profile","data":{"displayName":"Local Tester","bio":"hello"}
        })).await.unwrap();
        assert_eq!(renamed["profile"]["displayName"], "Local Tester");
        assert_eq!(renamed["profile"]["bio"], "hello");

        let created = execute(&state, json!({
            "action":"create","area":"users",
            "data":{"username":"tester2","displayName":"Tester Two","password":"pw-12345","isAdmin":false}
        })).await.unwrap();
        assert!(!created.to_string().contains("pw-12345"));
        assert_eq!(created["user"]["username"], "tester2");
        let users = execute(&state, json!({"action":"list","area":"users"})).await.unwrap();
        assert!(users["total"].as_u64().unwrap() >= 2);

        let mode = execute(&state, json!({"action":"get","area":"mode"})).await.unwrap();
        assert_eq!(mode["mode"]["mode"], "local");
        let mode2 = execute(&state, json!({
            "action":"update","area":"mode","data":{"mode":"local","mdnsEnabled":false}
        })).await.unwrap();
        assert_eq!(mode2["mode"]["mdnsEnabled"], false);
        let bad = execute(&state, json!({
            "action":"update","area":"mode","data":{"port":80}
        })).await.unwrap_err().to_string();
        assert!(bad.contains("between 1024 and 65535"), "{bad}");

        let remote = execute(&state, json!({
            "action":"create","area":"remote-workspaces",
            "data":{"name":"LAN Box","transport":"exe","baseUrl":"https://127.0.0.1:8799"}
        })).await.unwrap();
        let token = remote["plainToken"].as_str().unwrap().to_string();
        assert!(token.starts_with("vcw_"));
        let rid = remote["workspace"]["id"].as_str().unwrap().to_string();
        assert_eq!(remote["workspace"]["hasToken"], true);
        let listed = execute(&state, json!({"action":"list","area":"remote-workspaces"})).await.unwrap();
        assert!(!listed.to_string().contains(&token), "remote token leaked in list");
        let updated = execute(&state, json!({
            "action":"update","area":"remote-workspaces","id":rid,"data":{"name":"LAN Box 2"}
        })).await.unwrap();
        assert_eq!(updated["workspace"]["name"], "LAN Box 2");
        let deleted = execute(&state, json!({"action":"delete","area":"remote-workspaces","id":rid})).await.unwrap();
        assert_eq!(deleted["ok"], true);

        let mail = execute(&state, json!({
            "action":"update","area":"mail",
            "data":{
                "enabled":false,"host":"smtp.example.org","port":587,"tls":"starttls",
                "user":"bot@example.org","password":"smtp-secret","from":"bot@example.org","to":"me@example.org"
            }
        })).await.unwrap();
        assert!(!mail.to_string().contains("smtp-secret"), "smtp secret leaked");
        assert_eq!(mail["mail"]["saved"], true);
        let got = execute(&state, json!({"action":"get","area":"mail"})).await.unwrap();
        assert_eq!(got["mail"]["host"], "smtp.example.org");
        assert!(!got.to_string().contains("smtp-secret"));

        let _ = uid;
    }

    #[tokio::test]
    async fn registry_routes_settings_tool_to_server_callback() {
        let state = test_state().await;
        let call_state = state.clone();
        let db = state.db.clone();
        let ctx = vcore_tools::ToolContext {
            versions: None,
            on_terminal: None,
            on_background: None,
            on_progress: None,
            terminals: Default::default(),
            thread_id: "settings-test".into(),
            workspace_root: std::env::temp_dir(),
            db,
            is_admin: true,
            mode: "agent".into(),
            image_gen: None,
            host_call: Some(std::sync::Arc::new(move |args: Value| {
                let state = call_state.clone();
                Box::pin(async move { execute(&state, args).await })
            })),
        };
        let reg = vcore_tools::BuiltinRegistry::new();
        let out = reg
            .execute("vcore_settings", json!({"action":"list","area":"downloads"}), &ctx)
            .await
            .unwrap();
        assert_eq!(out["dir"], "");
    }
}
