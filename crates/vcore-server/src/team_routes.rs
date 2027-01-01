use axum::{
    extract::{Path, Query, State},
    routing::{delete, get, patch, post, put},
    Json, Router,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use vcore_agent::AgentRunner;
use vcore_core::new_uuid_v7;
use vcore_mcp::AcpSessionEntry;

use crate::{AppError, AppState};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamDto {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub owner_id: String,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTeamReq {
    #[serde(default)] pub assistants:Vec<String>,
    pub leader_slot:Option<usize>,
    #[serde(default)] pub owner_mode:bool,
    #[serde(default)] pub audio_enabled:bool,
    pub workspace: Option<String>,
    pub name: String,
    pub description: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamTaskDto {
    pub id: String,
    pub thread_id: String,
    pub team_id: Option<String>,
    pub subject: String,
    pub description: String,
    pub status: String,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTeamTaskReq {
    pub subject: String,
    pub description: Option<String>,
    pub status: Option<String>,
    pub thread_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchTeamTaskReq {
    pub status: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateAssistantReq {
    pub code: String,
    pub name: String,
    pub category: Option<String>,
    pub description: Option<String>,
    pub system_prompt: Option<String>,
    pub avatar: Option<String>,
    pub agent_avatar_id: Option<String>,
    pub default_prompts: Option<Vec<String>>,
    pub default_skills: Option<Vec<String>>,
    pub default_disabled_skills: Option<Vec<String>>,
    pub default_mcp_ids: Option<Vec<String>>,
    pub default_model_id: Option<String>,
    pub tool_policy: Option<Value>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchQuery {
    pub q: String,
}

async fn default_user_id(state: &AppState) -> Result<String, AppError> {
    let (uid,): (String,) =
        sqlx::query_as("SELECT id FROM users ORDER BY is_admin DESC, created_at ASC LIMIT 1")
            .fetch_one(state.db.pool())
            .await?;
    Ok(uid)
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/ai-cowork/teams", get(teams_list).post(teams_create))
        .route("/api/ai-cowork/teams/:id", delete(teams_delete))
        .route(
            "/api/ai-cowork/teams/:id/tasks",
            get(team_tasks_list).post(team_tasks_create),
        )
        .route(
            "/api/ai-cowork/teams/:id/tasks/:task_id",
            patch(team_tasks_patch).delete(team_tasks_delete),
        )
        .route("/api/ai-cowork/assistants", post(assistant_create))
        .route(
            "/api/ai-cowork/assistants/:id",
            put(assistant_update).delete(assistant_delete),
        )
        .route(
            "/api/ai-cowork/assistants/:id/reset",
            post(assistant_reset),
        )
        .route("/api/ai-cowork/tools/catalog", get(tools_catalog))
        .route("/api/ai-cowork/threads/:id/context", get(thread_context))
        .route("/api/ai-cowork/threads/:id/compact", post(thread_compact))
        .route(
            "/api/ai-cowork/threads/:id/messages/search",
            get(thread_message_search),
        )
        .route("/api/ai-cowork/acp/sessions", get(acp_sessions_list))
        .route("/api/ai-cowork/acp/sweep", post(acp_sessions_sweep))
        .route("/api/updates/latest.json", get(updates_manifest))
}

async fn teams_list(State(state): State<AppState>) -> Result<Json<Vec<TeamDto>>, AppError> {
    let rows: Vec<(String, String, Option<String>, String, String)> = sqlx::query_as(
        "SELECT id, name, description, owner_id, created_at FROM cowork_teams WHERE studio_only=0 AND id NOT IN (SELECT team FROM channel_links WHERE agent_only=1 UNION SELECT team FROM channel_shares WHERE agent_only=1) ORDER BY created_at DESC",
    )
    .fetch_all(state.db.pool())
    .await?;
    Ok(Json(
        rows.into_iter()
            .map(|r| TeamDto {
                id: r.0,
                name: r.1,
                description: r.2,
                owner_id: r.3,
                created_at: r.4,
            })
            .collect(),
    ))
}

pub(crate) async fn teams_create(
    State(state): State<AppState>,
    Json(req): Json<CreateTeamReq>,
) -> Result<Json<TeamDto>, AppError> {
    let name = req.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("team name required"));
    }
    let owner_id = default_user_id(&state).await?;
    let id = new_uuid_v7();
    let folder = if let Some(key) = req.workspace.filter(|s| !s.trim().is_empty()) {
        let key = crate::workspace_routes::validate_workspace_key(&state, &owner_id, &key).await?;
        let path = crate::workspace_routes::resolve_workspace_path(&state, &owner_id, &id, Some(&key)).await?;
        let folder = std::fs::canonicalize(path).map_err(|e| AppError::bad_request(e.to_string()))?;
        if !folder.is_dir() || folder.parent().is_none() {return Err(AppError::bad_request("Choose a specific folder"));}
        Some(folder)
    } else { None };
    let now = Utc::now().to_rfc3339();
    let mut tx=state.db.pool().begin().await?;
    sqlx::query(
        "INSERT INTO cowork_teams (id, name, description, owner_id, audio_enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(name)
    .bind(&req.description)
    .bind(&owner_id)
    .bind(req.audio_enabled)
    .bind(&now)
    .bind(&now)
    .execute(&mut *tx)
    .await?;

    // Paired team thread so team activity board tasks satisfy thread_id FK cleanly
    sqlx::query(
        "INSERT INTO cowork_threads (id, type, title, team_id, owner_id, workspace_type, created_at, updated_at)
         VALUES (?, 'team', ?, ?, ?, 'shared', ?, ?)",
    )
    .bind(&id)
    .bind(name)
    .bind(&id)
    .bind(&owner_id)
    .bind(&now)
    .bind(&now)
    .execute(&mut *tx)
    .await?;

    if req.assistants.len()>24{return Err(AppError::bad_request("Choose up to 24 assistants"))}
    let leader=req.leader_slot.and_then(|i|req.assistants.get(i)).or(req.assistants.first());
    sqlx::query("INSERT INTO channel_roster(team,roster,leader,leader_slot,owner_mode) VALUES(?,?,?,?,?)")
    .bind(&id).bind(json!(req.assistants).to_string()).bind(leader).bind(req.leader_slot.map(|v|v as i64)).bind(req.owner_mode).execute(&mut *tx).await?;
    if let Some(root)=folder{
        sqlx::query("INSERT INTO channel_shares(team,root) VALUES(?,?)").bind(&id).bind(root.to_string_lossy().to_string()).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(Json(TeamDto {
        id,
        name: name.to_string(),
        description: req.description,
        owner_id,
        created_at: now,
    }))
}

async fn teams_delete(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, AppError> {
    crate::live::close_sessions(&state,&format!("guest:{id}:")).await;
    sqlx::query("DELETE FROM cowork_teams WHERE id = ? AND studio_only=0")
        .bind(id)
        .execute(state.db.pool())
        .await?;
    Ok(Json(json!({ "ok": true })))
}

async fn team_tasks_list(
    State(state): State<AppState>,
    Path(team_id): Path<String>,
) -> Result<Json<Vec<TeamTaskDto>>, AppError> {
    let rows: Vec<(String, String, Option<String>, String, String, String, String)> = sqlx::query_as(
        "SELECT id, thread_id, team_id, subject, description, status, created_at
         FROM cowork_team_tasks WHERE team_id = ? AND status != 'deleted' ORDER BY created_at DESC",
    )
    .bind(&team_id)
    .fetch_all(state.db.pool())
    .await?;
    Ok(Json(
        rows.into_iter()
            .map(|r| TeamTaskDto {
                id: r.0,
                thread_id: r.1,
                team_id: r.2,
                subject: r.3,
                description: r.4,
                status: r.5,
                created_at: r.6,
            })
            .collect(),
    ))
}

async fn team_tasks_create(
    State(state): State<AppState>,
    Path(team_id): Path<String>,
    Json(req): Json<CreateTeamTaskReq>,
) -> Result<Json<TeamTaskDto>, AppError> {
    let subj = req.subject.trim();
    if subj.is_empty() {
        return Err(AppError::bad_request("subject required"));
    }
    let id = new_uuid_v7();
    let now = Utc::now().to_rfc3339();
    let thread_id = req.thread_id.unwrap_or_else(|| team_id.clone());
    let status = req.status.unwrap_or_else(|| "pending".into());
    let desc = req.description.unwrap_or_default();

    sqlx::query(
        "INSERT INTO cowork_team_tasks (id, thread_id, team_id, subject, description, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&thread_id)
    .bind(&team_id)
    .bind(subj)
    .bind(&desc)
    .bind(&status)
    .bind(&now)
    .bind(&now)
    .execute(state.db.pool())
    .await?;

    Ok(Json(TeamTaskDto {
        id,
        thread_id,
        team_id: Some(team_id),
        subject: subj.to_string(),
        description: desc,
        status,
        created_at: now,
    }))
}

async fn team_tasks_patch(
    State(state): State<AppState>,
    Path((_team_id, task_id)): Path<(String, String)>,
    Json(req): Json<PatchTeamTaskReq>,
) -> Result<Json<Value>, AppError> {
    sqlx::query("UPDATE cowork_team_tasks SET status = ?, updated_at = ? WHERE id = ?")
        .bind(&req.status)
        .bind(Utc::now().to_rfc3339())
        .bind(&task_id)
        .execute(state.db.pool())
        .await?;
    Ok(Json(json!({ "ok": true })))
}

async fn team_tasks_delete(
    State(state): State<AppState>,
    Path((_team_id, task_id)): Path<(String, String)>,
) -> Result<Json<Value>, AppError> {
    sqlx::query("DELETE FROM cowork_team_tasks WHERE id = ?")
        .bind(task_id)
        .execute(state.db.pool())
        .await?;
    Ok(Json(json!({ "ok": true })))
}

async fn assistant_create(
    State(state): State<AppState>,
    Json(req): Json<CreateAssistantReq>,
) -> Result<Json<Value>, AppError> {
    let code = req.code.trim().to_lowercase().replace(' ', "-");
    if code.is_empty() || req.name.trim().is_empty() {
        return Err(AppError::bad_request("code and name required"));
    }
    let id = new_uuid_v7();
    let now = Utc::now().to_rfc3339();
    let cat = req.category.unwrap_or_else(|| "Custom".into());
    let desc = req.description.unwrap_or_default();
    let sp = req.system_prompt.unwrap_or_default();
    let avatar = req
        .avatar
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("/assets/avatars/vcore-ai.jpg")
        .to_string();
    let prompts = req.default_prompts.unwrap_or_default();
    let prompts_json = serde_json::to_string(&prompts).unwrap_or_else(|_| "[]".into());
    let skills = req.default_skills.unwrap_or_default();
    let skills_json = serde_json::to_string(&skills).unwrap_or_else(|_| "[]".into());
    let dis_skills = req.default_disabled_skills.unwrap_or_default();
    let dis_skills_json = serde_json::to_string(&dis_skills).unwrap_or_else(|_| "[]".into());
    let mcps = req.default_mcp_ids.unwrap_or_default();
    let mcps_json = serde_json::to_string(&mcps).unwrap_or_else(|_| "[]".into());
    let default_model_id = req.default_model_id.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(ToString::to_string);
    let agent_avatar_id = req.agent_avatar_id.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(ToString::to_string);
    let tool_policy_json = req
        .tool_policy
        .as_ref()
        .and_then(|v| serde_json::to_string(v).ok())
        .filter(|s| s != "null" && s != "{}");
    let is_active = req.is_active.unwrap_or(true);

    sqlx::query(
        "INSERT INTO cowork_assistants
         (id, code, name, type, category, avatar, agent_avatar_id, description, system_prompt,
          prompts_json, default_skills_json, default_disabled_skills_json, default_mcp_ids_json,
          tool_policy_json, default_model_id, is_active, is_official, created_at, updated_at)
         VALUES (?, ?, ?, 'CUSTOM', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
    )
    .bind(&id)
    .bind(&code)
    .bind(req.name.trim())
    .bind(&cat)
    .bind(&avatar)
    .bind(&agent_avatar_id)
    .bind(&desc)
    .bind(&sp)
    .bind(&prompts_json)
    .bind(&skills_json)
    .bind(&dis_skills_json)
    .bind(&mcps_json)
    .bind(&tool_policy_json)
    .bind(&default_model_id)
    .bind(if is_active { 1_i64 } else { 0_i64 })
    .bind(&now)
    .bind(&now)
    .execute(state.db.pool())
    .await?;

    Ok(Json(json!({
        "id": id,
        "code": code,
        "name": req.name.trim(),
        "assistantType": "CUSTOM",
        "category": cat,
        "avatar": avatar,
        "agentAvatarId": agent_avatar_id,
        "description": desc,
        "systemPrompt": sp,
        "defaultPrompts": prompts,
        "defaultSkills": skills,
        "defaultDisabledSkills": dis_skills,
        "defaultMcpIds": mcps,
        "toolPolicy": req.tool_policy,
        "defaultModelId": default_model_id,
        "isActive": is_active,
        "isOfficial": false,
        "sortOrder": 100
    })))
}

async fn assistant_update(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<CreateAssistantReq>,
) -> Result<Json<Value>, AppError> {
    let cur: Option<(Option<String>, Option<String>, String, String, String, String, Option<String>, Option<String>, i64)> =
        sqlx::query_as(
            "SELECT avatar, agent_avatar_id, prompts_json, default_skills_json, default_disabled_skills_json, default_mcp_ids_json, tool_policy_json, default_model_id, is_active FROM cowork_assistants WHERE id = ?",
        )
        .bind(&id)
        .fetch_optional(state.db.pool())
        .await?;
    let Some((cur_avatar, cur_agent_avatar, cur_prompts, cur_skills, cur_dis_skills, cur_mcps, cur_policy, cur_model, cur_active)) = cur else {
        return Err(AppError::bad_request("Assistant not found"));
    };
    let next_avatar = req
        .avatar
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .or(cur_avatar)
        .unwrap_or_else(|| "/assets/avatars/vcore-ai.jpg".into());
    let next_agent_avatar = match req.agent_avatar_id {
        Some(v) => {
            let t = v.trim();
            if t.is_empty() { None } else { Some(t.to_string()) }
        }
        None => cur_agent_avatar,
    };
    let next_prompts = req
        .default_prompts
        .map(|p| serde_json::to_string(&p).unwrap_or_else(|_| "[]".into()))
        .unwrap_or(cur_prompts);
    let next_skills = req
        .default_skills
        .map(|p| serde_json::to_string(&p).unwrap_or_else(|_| "[]".into()))
        .unwrap_or(cur_skills);
    let next_dis_skills = req
        .default_disabled_skills
        .map(|p| serde_json::to_string(&p).unwrap_or_else(|_| "[]".into()))
        .unwrap_or(cur_dis_skills);
    let next_mcps = req
        .default_mcp_ids
        .map(|p| serde_json::to_string(&p).unwrap_or_else(|_| "[]".into()))
        .unwrap_or(cur_mcps);
    let next_policy = match req.tool_policy {
        Some(v) => serde_json::to_string(&v).ok().filter(|s| s != "null" && s != "{}"),
        None => cur_policy,
    };
    let next_model = match req.default_model_id {
        Some(v) => {
            let t = v.trim();
            if t.is_empty() { None } else { Some(t.to_string()) }
        }
        None => cur_model,
    };
    let next_active = req.is_active.unwrap_or(cur_active != 0);

    sqlx::query(
        "UPDATE cowork_assistants SET
            name = ?, category = ?, avatar = ?, agent_avatar_id = ?, description = ?,
            system_prompt = ?, prompts_json = ?, default_skills_json = ?,
            default_disabled_skills_json = ?, default_mcp_ids_json = ?,
            tool_policy_json = ?, default_model_id = ?, is_active = ?, updated_at = ?
         WHERE id = ?",
    )
    .bind(req.name.trim())
    .bind(req.category.as_deref().unwrap_or("Custom"))
    .bind(&next_avatar)
    .bind(&next_agent_avatar)
    .bind(req.description.as_deref().unwrap_or(""))
    .bind(req.system_prompt.as_deref().unwrap_or(""))
    .bind(&next_prompts)
    .bind(&next_skills)
    .bind(&next_dis_skills)
    .bind(&next_mcps)
    .bind(&next_policy)
    .bind(&next_model)
    .bind(if next_active { 1_i64 } else { 0_i64 })
    .bind(Utc::now().to_rfc3339())
    .bind(&id)
    .execute(state.db.pool())
    .await?;
    Ok(Json(json!({ "ok": true })))
}

async fn tools_catalog() -> Json<Vec<Value>> {
    let reg = vcore_tools::catalog::BuiltinRegistry::new();
    let items: Vec<Value> = reg
        .all()
        .iter()
        .map(|t| {
            json!({
                "name": t.name,
                "category": t.category,
                "tier": t.tier,
                "readOnly": t.read_only,
                "description": t.description,
            })
        })
        .collect();
    Json(items)
}

async fn assistant_reset(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let row: Option<(String, i64)> =
        sqlx::query_as("SELECT code, is_official FROM cowork_assistants WHERE id = ?")
            .bind(&id)
            .fetch_optional(state.db.pool())
            .await?;
    let Some((code, is_official)) = row else {
        return Err(AppError::not_found("Assistant not found"));
    };
    if is_official == 0 {
        return Err(AppError::bad_request("Only official assistants can be reset to default"));
    }
    let ok = vcore_db::seed::reset_builtin_assistant(state.db.pool(), &code)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    if !ok {
        return Err(AppError::bad_request("No built-in seed found for this assistant"));
    }
    Ok(Json(json!({ "ok": true })))
}

async fn assistant_delete(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, AppError> {
    sqlx::query("DELETE FROM cowork_assistants WHERE id = ? AND is_official = 0")
        .bind(id)
        .execute(state.db.pool())
        .await?;
    Ok(Json(json!({ "ok": true })))
}

async fn thread_context(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let row: Option<(Option<String>, String)> =
        sqlx::query_as("SELECT last_token_usage_json, settings_json FROM cowork_threads WHERE id = ?")
            .bind(&thread_id)
            .fetch_optional(state.db.pool())
            .await?;
    let (msg_count,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM cowork_transcript WHERE thread_id = ? AND deleted_at IS NULL")
            .bind(&thread_id)
            .fetch_one(state.db.pool())
            .await?;

    let usage: Value = row
        .as_ref()
        .and_then(|(u, _)| u.as_deref())
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_else(|| json!({ "inputTokens": 0, "outputTokens": 0, "reasoningTokens": 0, "cachedReadTokens": 0, "cachedWriteTokens": 0 }));
    let settings: Value = row
        .as_ref()
        .and_then(|(_, s)| serde_json::from_str(s).ok())
        .unwrap_or_else(|| json!({}));

    Ok(Json(json!({
        "threadId": thread_id,
        "messageCount": msg_count,
        "usage": usage,
        "settings": settings,
    })))
}

async fn thread_compact(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
) -> Result<Json<Value>, AppError> {
    if state.active_runs.lock().await.contains_key(&thread_id) {
        return Err(AppError::bad_request("Wait for the current turn to finish before compacting."));
    }
    let model: Option<String> = sqlx::query_scalar(
        "SELECT json_extract(settings_json,'$.modelId') FROM cowork_threads WHERE id=?",
    ).bind(&thread_id).fetch_one(state.db.pool()).await?;
    let backend = crate::ai_backend::resolve_run_backends(&state, model.as_deref()).await?.primary;
    let mut runner = AgentRunner::new(state.db.clone());
    if backend.provider_type == "opencode_local" {
        let runtime = state.opencode.clone();
        runner = runner.with_custom_llm(std::sync::Arc::new(move |req, tx, cancel| {
            let rt = runtime.clone();
            Box::pin(async move { rt.run_pilot_step(req, tx, cancel).await })
        }));
    }
    let compacted = runner
        .compact_thread_history(&thread_id, &backend)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(json!({ "ok": true, "compactedCount": compacted })))
}

async fn thread_message_search(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Query(q): Query<SearchQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let pattern = format!("%{}%", q.q.trim());
    let rows: Vec<(String, String, String, String)> = sqlx::query_as(
        "SELECT id, sender_name, content, created_at FROM cowork_transcript
         WHERE thread_id = ? AND deleted_at IS NULL AND content LIKE ?
         ORDER BY created_at DESC LIMIT 50",
    )
    .bind(&thread_id)
    .bind(&pattern)
    .fetch_all(state.db.pool())
    .await?;

    Ok(Json(
        rows.into_iter()
            .map(|r| json!({ "id": r.0, "senderName": r.1, "content": r.2, "createdAt": r.3 }))
            .collect(),
    ))
}

async fn acp_sessions_list(State(state): State<AppState>) -> Json<Vec<AcpSessionEntry>> {
    Json(state.acp_pool.list_sessions().await)
}

async fn acp_sessions_sweep(State(state): State<AppState>) -> Json<Value> {
    let evicted = state.acp_pool.evict_stale(1800).await;
    Json(json!({ "ok": true, "evicted": evicted }))
}

async fn updates_manifest(State(_state): State<AppState>) -> Json<Value> {
    Json(json!({
        "version": env!("CARGO_PKG_VERSION"),
        "notes": "VCORE Cowork Desktop LAN Host & Release Update Feed",
        "pubDate": Utc::now().to_rfc3339(),
        "platforms": {
            "windows-x86_64": {
                "signature": "",
                "url": "/downloads/vcore-cowork-desktop-setup.exe"
            }
        }
    }))
}
