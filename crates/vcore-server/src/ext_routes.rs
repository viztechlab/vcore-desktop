use axum::{
    extract::{Path, State},
    routing::{delete, get, patch, post, put},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use vcore_mcp::{
    acp_handshake_info, create_server, delete_credential, delete_server, discover_oauth_metadata,
    list_credentials, list_servers, list_templates, mcp_http_rpc, update_server, upsert_credential,
    AcpCapabilities, CreateMcpServerReq, CredentialDto, McpServerDto, McpTemplateDto,
    UpdateMcpServerReq, UpsertCredentialReq,
};
use vcore_workflow::{
    approve_pairing, copy_dir_all, create_automation, create_channel,
    create_pairing_code, create_skill, create_workflow, delete_automation,
    delete_channel, delete_command, delete_skill, delete_workflow, duplicate_skill,
    list_automation_runs, list_automations, list_channels, list_commands, list_contacts, list_runs,
    list_skills, list_workflows, materialize_skill_with_store, parse_skill_md,
    run_workflow_with_runtime, sanitize_slug, set_automation_status,
    update_automation, update_skill, update_workflow, write_command, AutomationDto,
    AutomationRunDto, ChannelContactDto, ChannelDto, CreateAutomationReq,
    CreateChannelReq, CreateScheduledTaskReq, CreateSkillReq, CreateWorkflowReq, EmitEventReq,
    EmitEventResult, ScheduledTaskDto, SkillDto, UpdateAutomationReq, UpdateSkillReq,
    UpdateWorkflowReq, WorkflowDto, WorkflowRunDto, WorkflowRunResponse,
};

use crate::{AppError, AppState};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunWorkflowReq {
    #[serde(default)]
    pub input: Value,
    #[serde(default)]
    pub dry_run: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToggleTaskReq {
    pub is_active: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunAutomationReq {
    #[serde(default)]
    pub input: Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingReq {
    pub external_user_id: String,
    pub display_name: Option<String>,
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
        // Skills
        .route("/api/ai-cowork/skills", get(skills_list).post(skills_create))
        .route("/api/ai-cowork/skills/import-github", post(skills_import_github))
        .route("/api/ai-cowork/skills/import-folder", post(skills_import_folder))
        .route(
            "/api/ai-cowork/skills/:id",
            put(skills_update).delete(skills_delete),
        )
        .route("/api/ai-cowork/skills/:id/duplicate", post(skills_duplicate))
        .route("/api/ai-cowork/skills/:id/materialize", post(skills_materialize))
        .route(
            "/api/ai-cowork/skills/:id/commands",
            get(skill_commands_list).post(skill_commands_write),
        )
        .route(
            "/api/ai-cowork/skills/:id/commands/:name",
            delete(skill_commands_delete),
        )
        .route("/api/ai-cowork/skills/:id/files/list", get(skill_files_list))
        .route("/api/ai-cowork/skills/:id/files/read", get(skill_files_read))
        .route("/api/ai-cowork/skills/:id/files/raw", get(skill_files_raw))
        .route("/api/ai-cowork/skills/:id/files/mkdir", post(skill_files_mkdir))
        .route("/api/ai-cowork/skills/:id/files/write", post(skill_files_write))
        .route("/api/ai-cowork/skills/:id/files/upload", post(skill_files_upload))
        .route("/api/ai-cowork/skills/:id/files/move", post(skill_files_move))
        .route("/api/ai-cowork/skills/:id/files/rename", post(skill_files_rename))
        .route("/api/ai-cowork/skills/:id/files/delete", post(skill_files_delete))
        .layer(axum::extract::DefaultBodyLimit::max(32 * 1024 * 1024))
        // MCP, Templates & ACP
        .route("/api/ai-cowork/mcp", get(mcp_list).post(mcp_create))
        .route("/api/ai-cowork/mcp/:id", put(mcp_update).delete(mcp_delete))
        .route("/api/ai-cowork/mcp/:id/probe", post(mcp_probe))
        .route("/api/ai-cowork/mcp/templates", get(mcp_templates))
        .route("/api/ai-cowork/acp/info", get(acp_info))
        // Credentials Vault
        .route(
            "/api/ai-cowork/credentials",
            get(creds_list).post(creds_upsert),
        )
        .route("/api/ai-cowork/credentials/:id", delete(creds_delete))
        // Workflows
        .route(
            "/api/ai-cowork/workflows",
            get(wf_list).post(wf_create),
        )
        .route(
            "/api/ai-cowork/workflows/:id",
            put(wf_update).delete(wf_delete),
        )
        .route("/api/ai-cowork/workflows/:id/run", post(wf_run))
        .route("/api/ai-cowork/workflows/:id/runs", get(wf_runs))
        // Automations (OpenCode Automation parity; supersedes Scheduled Tasks)
        .route(
            "/api/ai-cowork/automations",
            get(auto_list).post(auto_create),
        )
        .route("/api/ai-cowork/automations/events", post(auto_emit_event))
        .route(
            "/api/ai-cowork/automations/:id",
            put(auto_update).delete(auto_delete),
        )
        .route("/api/ai-cowork/automations/:id/pause", post(auto_pause))
        .route("/api/ai-cowork/automations/:id/resume", post(auto_resume))
        .route("/api/ai-cowork/automations/:id/run", post(auto_run))
        .route("/api/ai-cowork/automations/:id/runs", get(auto_runs))
        // Legacy Scheduled Tasks API backed by Automations
        .route(
            "/api/ai-cowork/scheduled-tasks",
            get(sched_list).post(sched_create),
        )
        .route(
            "/api/ai-cowork/scheduled-tasks/:id",
            patch(sched_toggle).delete(sched_delete),
        )
        .merge(crate::artifacts::routes())
        // Channels
        .route(
            "/api/ai-cowork/channels",
            get(chan_list).post(chan_create),
        )
        .route("/api/ai-cowork/channels/:id", delete(chan_delete))
        .route(
            "/api/ai-cowork/channels/:id/contacts",
            get(chan_contacts).post(chan_pair_create),
        )
        .route(
            "/api/ai-cowork/channels/contacts/:contact_id/approve",
            post(chan_pair_approve),
        )
}

#[derive(Debug, Deserialize)]
struct SkillsListQuery {
    #[serde(rename = "withCommands")]
    with_commands: Option<String>,
}

pub(crate) async fn skills_base_dir(state: &AppState) -> PathBuf {
    let cfg = state.config.read().await;
    cfg.db_path
        .parent()
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("skills")
}

async fn skills_list(
    State(state): State<AppState>,
    axum::extract::Query(q): axum::extract::Query<SkillsListQuery>,
) -> Result<Json<Vec<SkillDto>>, AppError> {
    let mut rows = list_skills(&state.db)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    let base = skills_base_dir(&state).await;
    vcore_workflow::sync_builtin_skill_files(&base, None);
    if q.with_commands.as_deref() == Some("1") || q.with_commands.as_deref() == Some("true") {
        for row in &mut rows {
            let dir = base.join(&row.name);
            let cmds = list_commands(&dir, false);
            row.commands = Some(cmds);
        }
    }
    Ok(Json(rows))
}

pub(crate) async fn skills_create(
    State(state): State<AppState>,
    Json(req): Json<CreateSkillReq>,
) -> Result<Json<SkillDto>, AppError> {
    let uid = default_user_id(&state).await?;
    let created = create_skill(&state.db, &uid, req)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    let base = skills_base_dir(&state).await;
    let dir = base.join(&created.name);
    let _ = std::fs::create_dir_all(&dir);
    let body = format!(
        "---\nname: {}\ndescription: {}\n---\n\n{}\n",
        created.name, created.description, created.content
    );
    let _ = std::fs::write(dir.join("SKILL.md"), body.as_bytes());
    Ok(Json(created))
}

async fn skills_duplicate(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<SkillDto>, AppError> {
    let uid = default_user_id(&state).await?;
    let base = skills_base_dir(&state).await;
    duplicate_skill(&state.db, &uid, &id, &base)
        .await
        .map(Json)
        .map_err(|e| AppError::bad_request(e.to_string()))
}

async fn skills_update(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<UpdateSkillReq>,
) -> Result<Json<SkillDto>, AppError> {
    let updated = update_skill(&state.db, &id, req)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    // Keep on-disk SKILL.md synchronized with DB edits.
    let base = skills_base_dir(&state).await;
    let dir = base.join(&updated.name);
    let _ = std::fs::create_dir_all(&dir);
    let body = format!(
        "---\nname: {}\ndescription: {}\n---\n\n{}\n",
        updated.name, updated.description, updated.content
    );
    let _ = std::fs::write(dir.join("SKILL.md"), body.as_bytes());
    Ok(Json(updated))
}

async fn skills_delete(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let name: Option<String> = sqlx::query_scalar("SELECT name FROM cowork_skills WHERE id = ? AND source != 'BUILTIN'")
        .bind(&id)
        .fetch_optional(state.db.pool())
        .await?;
    delete_skill(&state.db, &id)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    if let Some(n) = name {
        let base = skills_base_dir(&state).await;
        let dir = base.join(n);
        if dir.is_dir() {
            let _ = vcore_core::path_guard::safe_delete_path(&dir);
        }
    }
    Ok(Json(json!({ "ok": true })))
}

async fn skills_materialize(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let root = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let base = skills_base_dir(&state).await;
    let path = materialize_skill_with_store(&state.db, Some(&base), &root, &id)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true, "path": path.to_string_lossy() })))
}

#[derive(Debug, Deserialize)]
struct CommandsQuery {
    #[serde(rename = "withBody")]
    with_body: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WriteCommandReq {
    name: String,
    #[serde(default)]
    description: String,
    argument_hint: Option<String>,
    #[serde(default)]
    aliases: Vec<String>,
    body: String,
}

async fn skill_commands_list(
    State(state): State<AppState>,
    Path(id): Path<String>,
    axum::extract::Query(q): axum::extract::Query<CommandsQuery>,
) -> Result<Json<Value>, AppError> {
    let (_name, _source, dir) = resolve_skill_dir(&state, &id).await?;
    let with_body = q.with_body.as_deref().is_none_or(|v| v != "0" && v != "false");
    let cmds = list_commands(&dir, with_body);
    Ok(Json(json!(cmds)))
}

async fn skill_commands_write(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<WriteCommandReq>,
) -> Result<Json<Value>, AppError> {
    let (_name, source, dir) = resolve_skill_dir(&state, &id).await?;
    if source == "BUILTIN" {
        return Err(AppError::bad_request("Built-in skills are read-only. Copy to customize."));
    }
    let saved = write_command(
        &dir,
        &req.name,
        &req.description,
        req.argument_hint.as_deref(),
        &req.aliases,
        &req.body,
    )
    .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!(saved)))
}

async fn skill_commands_delete(
    State(state): State<AppState>,
    Path((id, name)): Path<(String, String)>,
) -> Result<Json<Value>, AppError> {
    let (_name, source, dir) = resolve_skill_dir(&state, &id).await?;
    if source == "BUILTIN" {
        return Err(AppError::bad_request("Built-in skills are read-only. Copy to customize."));
    }
    delete_command(&dir, &name).map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn resolve_skill_dir(state: &AppState, skill_id: &str) -> Result<(String, String, PathBuf), AppError> {
    let row: Option<(String, String, String, String)> = sqlx::query_as(
        "SELECT name, description, content, source FROM cowork_skills WHERE id = ?",
    )
    .bind(skill_id)
    .fetch_optional(state.db.pool())
    .await?;
    let Some((name, description, content, source)) = row else {
        return Err(AppError::not_found("Skill not found"));
    };
    let safe_name: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if safe_name.is_empty() {
        return Err(AppError::bad_request("Invalid skill name"));
    }
    let base = skills_base_dir(&state).await;
    vcore_workflow::sync_builtin_skill_files(&base, Some(&name));
    let dir = base.join(&safe_name);
    std::fs::create_dir_all(&dir).map_err(|e| AppError::internal(e.to_string()))?;
    let skill_md = dir.join("SKILL.md");
    if !skill_md.exists() {
        let body = format!("---\nname: {name}\ndescription: {description}\n---\n\n{content}\n");
        let _ = std::fs::write(&skill_md, body.as_bytes());
    }
    Ok((name, source, dir))
}

#[derive(serde::Deserialize)]
struct SkillPathQuery {
    path: Option<String>,
}

#[derive(serde::Deserialize)]
struct SkillPathBody {
    path: String,
    content: Option<String>,
    to: Option<String>,
}

async fn skill_files_list(
    State(state): State<AppState>,
    Path(id): Path<String>,
    axum::extract::Query(q): axum::extract::Query<SkillPathQuery>,
) -> Result<Json<Value>, AppError> {
    let (_name, source, root) = resolve_skill_dir(&state, &id).await?;
    let rel = q.path.unwrap_or_default().trim().trim_matches('/').to_string();
    let target = if rel.is_empty() {
        root.clone()
    } else {
        vcore_core::path_guard::resolve_contained_path(&root, &rel)
            .map_err(|e| AppError::bad_request(e.to_string()))?
    };
    let mut entries = Vec::new();
    if target.is_dir() {
        let rd = std::fs::read_dir(&target).map_err(|e| AppError::bad_request(e.to_string()))?;
        for item in rd.flatten() {
            let meta = match item.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            let name = item.file_name().to_string_lossy().to_string();
            let entry_type = if meta.is_dir() { "dir" } else { "file" };
            let size = if meta.is_file() { Some(meta.len()) } else { None };
            entries.push(json!({
                "name": name,
                "type": entry_type,
                "size": size,
            }));
        }
    }
    entries.sort_by(|a, b| {
        let ad = a["type"] == "dir";
        let bd = b["type"] == "dir";
        bd.cmp(&ad).then_with(|| {
            a["name"]
                .as_str()
                .unwrap_or("")
                .to_lowercase()
                .cmp(&b["name"].as_str().unwrap_or("").to_lowercase())
        })
    });
    Ok(Json(json!({
        "entries": entries,
        "readOnly": source == "BUILTIN",
        "root": root.to_string_lossy(),
    })))
}

async fn skill_files_read(
    State(state): State<AppState>,
    Path(id): Path<String>,
    axum::extract::Query(q): axum::extract::Query<SkillPathQuery>,
) -> Result<Json<Value>, AppError> {
    let (_name, _source, root) = resolve_skill_dir(&state, &id).await?;
    let rel = q.path.unwrap_or_default().trim().trim_matches('/').to_string();
    if rel.is_empty() {
        return Err(AppError::bad_request("path required"));
    }
    let target = vcore_core::path_guard::resolve_contained_path(&root, &rel)
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    if !target.is_file() {
        return Err(AppError::bad_request("File not found"));
    }
    let bytes = std::fs::read(&target).map_err(|e| AppError::bad_request(e.to_string()))?;
    if bytes.len() > 512 * 1024 {
        return Err(AppError::bad_request("File too large to preview (max 512 KB)"));
    }
    let content = String::from_utf8_lossy(&bytes).to_string();
    Ok(Json(json!({ "path": rel, "content": content, "size": bytes.len() })))
}

async fn skill_files_mkdir(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SkillPathBody>,
) -> Result<Json<Value>, AppError> {
    let (_name, source, root) = resolve_skill_dir(&state, &id).await?;
    if source == "BUILTIN" {
        return Err(AppError::bad_request("Built-in skills are read-only. Copy to customize."));
    }
    let rel = body.path.trim().trim_matches('/');
    if rel.is_empty() {
        return Err(AppError::bad_request("Folder path required"));
    }
    let target = vcore_core::path_guard::resolve_contained_path(&root, rel)
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    std::fs::create_dir_all(&target).map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true, "path": rel })))
}

async fn skill_files_write(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SkillPathBody>,
) -> Result<Json<Value>, AppError> {
    let (_name, source, root) = resolve_skill_dir(&state, &id).await?;
    if source == "BUILTIN" {
        return Err(AppError::bad_request("Built-in skills are read-only. Copy to customize."));
    }
    let rel = body.path.trim().trim_matches('/');
    if rel.is_empty() {
        return Err(AppError::bad_request("File path required"));
    }
    let target = vcore_core::path_guard::resolve_contained_path(&root, rel)
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| AppError::bad_request(e.to_string()))?;
    }
    let content = body.content.unwrap_or_default();
    std::fs::write(&target, content.as_bytes()).map_err(|e| AppError::bad_request(e.to_string()))?;
    if rel.eq_ignore_ascii_case("SKILL.md") {
        let (_fm_name, fm_desc, stripped) = parse_skill_md(&content);
        if let Some(desc) = fm_desc {
            let _ = sqlx::query("UPDATE cowork_skills SET description = ?, content = ?, updated_at = ? WHERE id = ?")
                .bind(desc)
                .bind(&stripped)
                .bind(chrono::Utc::now().to_rfc3339())
                .bind(&id)
                .execute(state.db.pool())
                .await;
        } else {
            let _ = sqlx::query("UPDATE cowork_skills SET content = ?, updated_at = ? WHERE id = ?")
                .bind(&stripped)
                .bind(chrono::Utc::now().to_rfc3339())
                .bind(&id)
                .execute(state.db.pool())
                .await;
        }
    }
    Ok(Json(json!({ "ok": true, "path": rel })))
}

#[derive(Debug, Deserialize)]
struct UploadSkillFileItem {
    name: String,
    data: String,
}

#[derive(Debug, Deserialize)]
struct UploadSkillFilesBody {
    #[serde(default)]
    dir: String,
    files: Vec<UploadSkillFileItem>,
}

async fn skill_files_upload(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<UploadSkillFilesBody>,
) -> Result<Json<Value>, AppError> {
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    let (_name, source, root) = resolve_skill_dir(&state, &id).await?;
    if source == "BUILTIN" {
        return Err(AppError::bad_request("Built-in skills are read-only. Copy to customize."));
    }
    let dir_clean = body.dir.trim().trim_matches('/').replace('\\', "/");
    let mut uploaded = 0usize;
    for item in body.files.into_iter().take(60) {
        let fname = item.name.trim().trim_matches('/').replace('\\', "/");
        if fname.is_empty() || fname.contains("..") {
            return Err(AppError::bad_request("Invalid upload filename"));
        }
        let rel = if dir_clean.is_empty() {
            fname
        } else {
            format!("{dir_clean}/{fname}")
        };
        let bytes = B64
            .decode(item.data.trim())
            .map_err(|_| AppError::bad_request("Invalid base64 upload payload"))?;
        if bytes.len() > 12 * 1024 * 1024 {
            return Err(AppError::bad_request("File exceeds 12 MB limit"));
        }
        let target = vcore_core::path_guard::resolve_contained_path(&root, &rel)
            .map_err(|e| AppError::bad_request(e.to_string()))?;
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| AppError::bad_request(e.to_string()))?;
        }
        std::fs::write(&target, &bytes).map_err(|e| AppError::bad_request(e.to_string()))?;
        if rel.eq_ignore_ascii_case("SKILL.md") {
            let text = String::from_utf8_lossy(&bytes);
            let (_n, fm_desc, stripped) = parse_skill_md(&text);
            if let Some(desc) = fm_desc {
                let _ = sqlx::query("UPDATE cowork_skills SET description = ?, content = ?, updated_at = ? WHERE id = ?")
                    .bind(desc)
                    .bind(&stripped)
                    .bind(chrono::Utc::now().to_rfc3339())
                    .bind(&id)
                    .execute(state.db.pool())
                    .await;
            } else {
                let _ = sqlx::query("UPDATE cowork_skills SET content = ?, updated_at = ? WHERE id = ?")
                    .bind(&stripped)
                    .bind(chrono::Utc::now().to_rfc3339())
                    .bind(&id)
                    .execute(state.db.pool())
                    .await;
            }
        }
        uploaded += 1;
    }
    Ok(Json(json!({ "ok": true, "uploaded": uploaded })))
}

#[derive(Debug, Deserialize)]
struct MoveSkillFileBody {
    from: String,
    #[serde(default)]
    to: String,
}

async fn skill_files_move(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<MoveSkillFileBody>,
) -> Result<Json<Value>, AppError> {
    let (_name, source, root) = resolve_skill_dir(&state, &id).await?;
    if source == "BUILTIN" {
        return Err(AppError::bad_request("Built-in skills are read-only. Copy to customize."));
    }
    let from = body.from.trim().trim_matches('/').replace('\\', "/");
    let to_dir = body.to.trim().trim_matches('/').replace('\\', "/");
    if from.is_empty() {
        return Err(AppError::bad_request("Source path required"));
    }
    let file_name = from.rsplit('/').next().unwrap_or(&from);
    let dst_rel = if to_dir.is_empty() {
        file_name.to_string()
    } else {
        format!("{to_dir}/{file_name}")
    };
    if dst_rel == from || dst_rel.starts_with(&format!("{from}/")) {
        return Err(AppError::bad_request("Cannot move item into itself"));
    }
    let src = vcore_core::path_guard::resolve_contained_path(&root, &from)
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    let dst = vcore_core::path_guard::resolve_contained_path(&root, &dst_rel)
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| AppError::bad_request(e.to_string()))?;
    }
    std::fs::rename(&src, &dst).map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true, "path": dst_rel })))
}

async fn skill_files_raw(
    State(state): State<AppState>,
    Path(id): Path<String>,
    axum::extract::Query(q): axum::extract::Query<SkillPathQuery>,
) -> Result<axum::response::Response, AppError> {
    let (_name, _source, root) = resolve_skill_dir(&state, &id).await?;
    let rel = q.path.unwrap_or_default().trim().trim_matches('/').to_string();
    if rel.is_empty() {
        return Err(AppError::bad_request("path required"));
    }
    let target = vcore_core::path_guard::resolve_contained_path(&root, &rel)
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    if !target.is_file() {
        return Err(AppError::not_found("File not found"));
    }
    let bytes = std::fs::read(&target).map_err(|e| AppError::bad_request(e.to_string()))?;
    let mime = match target.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "md" => "text/markdown; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "txt" | "rs" | "ts" | "tsx" | "js" | "jsx" | "py" | "sh" | "ps1" | "toml" | "yaml" | "yml" | "css" | "html" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    };
    let resp = axum::response::Response::builder()
        .header("Content-Type", mime)
        .header("X-Content-Type-Options", "nosniff")
        .body(axum::body::Body::from(bytes))
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(resp)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportGithubSkillReq {
    url: String,
    name: Option<String>,
    token: Option<String>,
}

fn parse_github_target(raw: &str) -> anyhow::Result<(String, String, Option<String>, String)> {
    let trimmed = raw.trim().trim_end_matches('/');
    let stripped = trimmed
        .strip_prefix("https://github.com/")
        .or_else(|| trimmed.strip_prefix("http://github.com/"))
        .or_else(|| trimmed.strip_prefix("github.com/"))
        .unwrap_or(trimmed);
    let stripped = stripped.strip_suffix(".git").unwrap_or(stripped);
    let parts: Vec<&str> = stripped.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() < 2 {
        anyhow::bail!("Use a GitHub URL like https://github.com/owner/repo or https://github.com/owner/repo/tree/main/path/to/skill");
    }
    let owner = parts[0].to_string();
    let repo = parts[1].to_string();
    if parts.len() >= 4 && (parts[2] == "tree" || parts[2] == "blob") {
        let branch = parts[3].to_string();
        let mut sub = if parts.len() > 4 { parts[4..].join("/") } else { String::new() };
        if parts[2] == "blob" && sub.to_lowercase().ends_with("skill.md") {
            sub = sub.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default();
        }
        Ok((owner, repo, Some(branch), sub))
    } else if parts.len() > 2 {
        Ok((owner, repo, None, parts[2..].join("/")))
    } else {
        Ok((owner, repo, None, String::new()))
    }
}

async fn skills_import_github(
    State(state): State<AppState>,
    Json(req): Json<ImportGithubSkillReq>,
) -> Result<Json<SkillDto>, AppError> {
    let (owner, repo, branch_opt, subpath) =
        parse_github_target(&req.url).map_err(|e| AppError::bad_request(e.to_string()))?;
    let client = reqwest::Client::builder()
        .user_agent("vcore-cowork-desktop")
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| AppError::internal(e.to_string()))?;
    let add_auth = |rb: reqwest::RequestBuilder| -> reqwest::RequestBuilder {
        if let Some(tok) = req.token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            rb.bearer_auth(tok)
        } else {
            rb
        }
    };
    let branch = match branch_opt {
        Some(b) => b,
        None => {
            let meta: Value = add_auth(client.get(format!("https://api.github.com/repos/{owner}/{repo}")))
                .send()
                .await
                .map_err(|e| AppError::bad_request(format!("GitHub request failed: {e}")))?
                .error_for_status()
                .map_err(|e| AppError::bad_request(format!("GitHub repository unavailable: {e}")))?
                .json()
                .await
                .map_err(|e| AppError::bad_request(e.to_string()))?;
            meta["default_branch"].as_str().unwrap_or("main").to_string()
        }
    };
    let tree_url = format!(
        "https://api.github.com/repos/{owner}/{repo}/git/trees/{branch}?recursive=1"
    );
    let tree_json: Value = add_auth(client.get(&tree_url))
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("GitHub tree request failed: {e}")))?
        .error_for_status()
        .map_err(|e| AppError::bad_request(format!("Could not read repo tree ({branch}): {e}")))?
        .json()
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;

    let prefix = if subpath.is_empty() {
        String::new()
    } else {
        format!("{}/", subpath.trim_matches('/'))
    };
    let items: Vec<(String, String, u64)> = tree_json["tree"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|e| {
            if e["type"].as_str()? != "blob" {
                return None;
            }
            let full = e["path"].as_str()?.to_string();
            let size = e["size"].as_u64().unwrap_or(0);
            if size > 5 * 1024 * 1024 {
                return None;
            }
            let rel = if prefix.is_empty() {
                full.clone()
            } else {
                full.strip_prefix(&prefix)?.to_string()
            };
            if rel.is_empty() || rel.contains("..") || rel.starts_with(".git/") {
                return None;
            }
            Some((full, rel, size))
        })
        .take(150)
        .collect();

    if items.is_empty() {
        return Err(AppError::bad_request(
            "No files found at that GitHub path. Check the URL and branch.",
        ));
    }

    let mut total_bytes = 0u64;
    let mut downloaded: Vec<(String, Vec<u8>)> = Vec::new();
    for (full, rel, est_size) in items {
        if total_bytes + est_size > 16 * 1024 * 1024 {
            break;
        }
        let raw_url = format!("https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{full}");
        let resp = add_auth(client.get(&raw_url)).send().await;
        let Ok(r) = resp else { continue };
        if !r.status().is_success() {
            continue;
        }
        let Ok(bytes) = r.bytes().await else { continue };
        total_bytes += bytes.len() as u64;
        if total_bytes > 16 * 1024 * 1024 {
            break;
        }
        downloaded.push((rel, bytes.to_vec()));
    }

    let skill_md_bytes = downloaded
        .iter()
        .find(|(rel, _)| rel.eq_ignore_ascii_case("SKILL.md"))
        .map(|(_, b)| b.as_slice());
    let (fm_name, fm_desc, fm_body) = match skill_md_bytes {
        Some(bytes) => parse_skill_md(&String::from_utf8_lossy(bytes)),
        None => (None, None, String::new()),
    };

    let fallback_slug = subpath
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or(&repo);
    let base_slug = sanitize_slug(
        req.name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or(fm_name.as_deref())
            .unwrap_or(fallback_slug),
    );
    let mut final_name = if base_slug.is_empty() {
        "imported-skill".to_string()
    } else {
        base_slug.clone()
    };
    let mut n = 2;
    while sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM cowork_skills WHERE name = ?)")
        .bind(&final_name)
        .fetch_one(state.db.pool())
        .await?
    {
        final_name = format!("{base_slug}-{n}");
        n += 1;
    }

    let uid = default_user_id(&state).await?;
    let description = fm_desc.unwrap_or_else(|| format!("Imported from GitHub {owner}/{repo}"));
    let created = create_skill(
        &state.db,
        &uid,
        CreateSkillReq {
            name: final_name.clone(),
            description,
            content: fm_body,
            is_auto_inject: Some(false),
            auto_inject_scope: Some("both".into()),
        },
    )
    .await
    .map_err(|e| AppError::bad_request(e.to_string()))?;

    let base = skills_base_dir(&state).await;
    let dir = base.join(&created.name);
    std::fs::create_dir_all(&dir).map_err(|e| AppError::internal(e.to_string()))?;
    for (rel, bytes) in downloaded {
        if let Ok(target) = vcore_core::path_guard::resolve_contained_path(&dir, &rel) {
            if let Some(parent) = target.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let _ = std::fs::write(&target, &bytes);
        }
    }
    let skill_md = dir.join("SKILL.md");
    if !skill_md.exists() {
        let fallback = format!(
            "---\nname: {}\ndescription: {}\n---\n\n{}\n",
            created.name, created.description, created.content
        );
        let _ = std::fs::write(&skill_md, fallback.as_bytes());
    }
    let mut out = created;
    out.commands = Some(list_commands(&dir, false));
    Ok(Json(out))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportFolderSkillReq {
    path: String,
    name: Option<String>,
}

async fn skills_import_folder(
    State(state): State<AppState>,
    Json(req): Json<ImportFolderSkillReq>,
) -> Result<Json<SkillDto>, AppError> {
    let src = PathBuf::from(req.path.trim());
    if !src.is_dir() {
        return Err(AppError::bad_request("Select a valid skill folder"));
    }
    let skill_md_path = src.join("SKILL.md");
    let (fm_name, fm_desc, fm_body) = if skill_md_path.is_file() {
        let text = std::fs::read_to_string(&skill_md_path).unwrap_or_default();
        parse_skill_md(&text)
    } else {
        (None, None, String::new())
    };
    let folder_name = src
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("imported-skill");
    let base_slug = sanitize_slug(
        req.name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or(fm_name.as_deref())
            .unwrap_or(folder_name),
    );
    let mut final_name = if base_slug.is_empty() {
        "imported-skill".to_string()
    } else {
        base_slug.clone()
    };
    let mut n = 2;
    while sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM cowork_skills WHERE name = ?)")
        .bind(&final_name)
        .fetch_one(state.db.pool())
        .await?
    {
        final_name = format!("{base_slug}-{n}");
        n += 1;
    }
    let uid = default_user_id(&state).await?;
    let created = create_skill(
        &state.db,
        &uid,
        CreateSkillReq {
            name: final_name.clone(),
            description: fm_desc.unwrap_or_else(|| format!("Imported from {folder_name}")),
            content: fm_body,
            is_auto_inject: Some(false),
            auto_inject_scope: Some("both".into()),
        },
    )
    .await
    .map_err(|e| AppError::bad_request(e.to_string()))?;

    let base = skills_base_dir(&state).await;
    let dst = base.join(&created.name);
    copy_dir_all(&src, &dst).map_err(|e| AppError::bad_request(e.to_string()))?;
    if !dst.join("SKILL.md").exists() {
        let fallback = format!(
            "---\nname: {}\ndescription: {}\n---\n\n{}\n",
            created.name, created.description, created.content
        );
        let _ = std::fs::write(dst.join("SKILL.md"), fallback.as_bytes());
    }
    let mut out = created;
    out.commands = Some(list_commands(&dst, false));
    Ok(Json(out))
}

async fn skill_files_rename(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SkillPathBody>,
) -> Result<Json<Value>, AppError> {
    let (_name, source, root) = resolve_skill_dir(&state, &id).await?;
    if source == "BUILTIN" {
        return Err(AppError::bad_request("Built-in skills are read-only. Copy to customize."));
    }
    let from = body.path.trim().trim_matches('/');
    let to = body.to.unwrap_or_default().trim().trim_matches('/').to_string();
    if from.is_empty() || to.is_empty() {
        return Err(AppError::bad_request("Both source and destination paths are required"));
    }
    let src = vcore_core::path_guard::resolve_contained_path(&root, from)
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    let dst = vcore_core::path_guard::resolve_contained_path(&root, &to)
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| AppError::bad_request(e.to_string()))?;
    }
    std::fs::rename(&src, &dst).map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn skill_files_delete(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SkillPathBody>,
) -> Result<Json<Value>, AppError> {
    let (_name, source, root) = resolve_skill_dir(&state, &id).await?;
    if source == "BUILTIN" {
        return Err(AppError::bad_request("Built-in skills are read-only. Copy to customize."));
    }
    let rel = body.path.trim().trim_matches('/');
    if rel.is_empty() {
        return Err(AppError::bad_request("Path required"));
    }
    let target = vcore_core::path_guard::resolve_contained_path(&root, rel)
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    vcore_core::path_guard::safe_delete_path(&target)
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn mcp_templates(State(state): State<AppState>) -> Result<Json<Vec<McpTemplateDto>>, AppError> {
    list_templates(&state.db)
        .await
        .map(Json)
        .map_err(|e| AppError::internal(e.to_string()))
}

async fn mcp_list(State(state): State<AppState>) -> Result<Json<Vec<McpServerDto>>, AppError> {
    list_servers(&state.db)
        .await
        .map(Json)
        .map_err(|e| AppError::internal(e.to_string()))
}

async fn mcp_create(
    State(state): State<AppState>,
    Json(req): Json<CreateMcpServerReq>,
) -> Result<Json<McpServerDto>, AppError> {
    let uid = default_user_id(&state).await?;
    create_server(&state.db, &state.master_key, &uid, req)
        .await
        .map(Json)
        .map_err(|e| AppError::bad_request(e.to_string()))
}

async fn mcp_update(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<UpdateMcpServerReq>,
) -> Result<Json<McpServerDto>, AppError> {
    update_server(&state.db, &state.master_key, &id, req)
        .await
        .map(Json)
        .map_err(|e| AppError::bad_request(e.to_string()))
}

async fn mcp_delete(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    delete_server(&state.db, &id)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn mcp_probe(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let servers = list_servers(&state.db)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    let Some(srv) = servers.into_iter().find(|s| s.id == id) else {
        return Err(AppError::bad_request("MCP server not found"));
    };
    let Some(url) = srv.url else {
        return Ok(Json(json!({ "ok": true, "transport": srv.transport, "note": "stdio server configured" })));
    };
    let oauth = discover_oauth_metadata(&url).await.ok();
    let rpc = mcp_http_rpc(&url, "tools/list", json!({})).await;
    match rpc {
        Ok(res) => Ok(Json(json!({ "ok": true, "rpc": res, "oauth": oauth }))),
        Err(e) => Ok(Json(json!({ "ok": false, "error": e.to_string(), "oauth": oauth }))),
    }
}

async fn acp_info() -> Json<AcpCapabilities> {
    Json(acp_handshake_info())
}

async fn creds_list(State(state): State<AppState>) -> Result<Json<Vec<CredentialDto>>, AppError> {
    let uid = default_user_id(&state).await?;
    list_credentials(&state.db, &uid)
        .await
        .map(Json)
        .map_err(|e| AppError::internal(e.to_string()))
}

async fn creds_upsert(
    State(state): State<AppState>,
    Json(req): Json<UpsertCredentialReq>,
) -> Result<Json<CredentialDto>, AppError> {
    let uid = default_user_id(&state).await?;
    upsert_credential(&state.db, &state.master_key, &uid, req)
        .await
        .map(Json)
        .map_err(|e| AppError::bad_request(e.to_string()))
}

async fn creds_delete(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let uid = default_user_id(&state).await?;
    delete_credential(&state.db, &uid, &id)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn wf_list(State(state): State<AppState>) -> Result<Json<Vec<WorkflowDto>>, AppError> {
    list_workflows(&state.db)
        .await
        .map(Json)
        .map_err(|e| AppError::internal(e.to_string()))
}

async fn wf_create(
    State(state): State<AppState>,
    Json(req): Json<CreateWorkflowReq>,
) -> Result<Json<WorkflowDto>, AppError> {
    let uid = default_user_id(&state).await?;
    create_workflow(&state.db, &uid, req)
        .await
        .map(Json)
        .map_err(|e| AppError::bad_request(e.to_string()))
}

async fn wf_update(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<UpdateWorkflowReq>,
) -> Result<Json<WorkflowDto>, AppError> {
    update_workflow(&state.db, &id, req)
        .await
        .map(Json)
        .map_err(|e| AppError::bad_request(e.to_string()))
}

async fn wf_delete(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    delete_workflow(&state.db, &id)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn wf_run(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<RunWorkflowReq>,
) -> Result<Json<WorkflowRunResponse>, AppError> {
    let runtime = crate::automation_engine::ServerWorkflowRuntime::for_workflow(&state, &id).await;
    run_workflow_with_runtime(
        &state.db,
        Some(&runtime),
        &id,
        req.input,
        req.dry_run,
        Some("manual"),
    )
    .await
    .map(Json)
    .map_err(|e| AppError::bad_request(e.to_string()))
}

async fn wf_runs(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Vec<WorkflowRunDto>>, AppError> {
    list_runs(&state.db, &id)
        .await
        .map(Json)
        .map_err(|e| AppError::internal(e.to_string()))
}

async fn auto_list(State(state): State<AppState>) -> Result<Json<Vec<AutomationDto>>, AppError> {
    list_automations(&state.db)
        .await
        .map(Json)
        .map_err(|e| AppError::internal(e.to_string()))
}

async fn auto_create(
    State(state): State<AppState>,
    Json(req): Json<CreateAutomationReq>,
) -> Result<Json<AutomationDto>, AppError> {
    let uid = default_user_id(&state).await?;
    create_automation(&state.db, &uid, req)
        .await
        .map(Json)
        .map_err(|e| AppError::bad_request(e.to_string()))
}

async fn auto_update(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<UpdateAutomationReq>,
) -> Result<Json<AutomationDto>, AppError> {
    update_automation(&state.db, &id, req)
        .await
        .map(Json)
        .map_err(|e| AppError::bad_request(e.to_string()))
}

async fn auto_delete(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    delete_automation(&state.db, &id)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn auto_pause(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<AutomationDto>, AppError> {
    set_automation_status(&state.db, &id, "paused")
        .await
        .map(Json)
        .map_err(|e| AppError::bad_request(e.to_string()))
}

async fn auto_resume(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<AutomationDto>, AppError> {
    set_automation_status(&state.db, &id, "active")
        .await
        .map(Json)
        .map_err(|e| AppError::bad_request(e.to_string()))
}

async fn auto_run(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<RunAutomationReq>,
) -> Result<Json<Value>, AppError> {
    let run_id = state
        .automations
        .run_now(state.clone(), &id, req.input)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true, "runId": run_id })))
}

async fn auto_runs(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Vec<AutomationRunDto>>, AppError> {
    list_automation_runs(&state.db, &id)
        .await
        .map(Json)
        .map_err(|e| AppError::internal(e.to_string()))
}

async fn auto_emit_event(
    State(state): State<AppState>,
    Json(req): Json<EmitEventReq>,
) -> Result<Json<EmitEventResult>, AppError> {
    state
        .automations
        .emit_event(state.clone(), &req.event, req.payload)
        .await
        .map(Json)
        .map_err(|e| AppError::bad_request(e.to_string()))
}

fn automation_to_scheduled(a: &AutomationDto) -> Option<ScheduledTaskDto> {
    let trigger_kind = a.trigger.get("type").and_then(Value::as_str)?;
    let action_kind = a.action.get("type").and_then(Value::as_str)?;
    if trigger_kind != "cron" || action_kind != "prompt" {
        return None;
    }
    Some(ScheduledTaskDto {
        id: a.id.clone(),
        thread_id: a
            .action
            .get("threadId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        name: a.name.clone(),
        cron_expression: a
            .trigger
            .get("cron")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        timezone: a.tz.clone(),
        prompt: a
            .action
            .get("prompt")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        is_active: a.status == "active",
        run_count: a.run_count,
        created_at: a.created_at.clone(),
        updated_at: a.updated_at.clone(),
    })
}

async fn sched_list(State(state): State<AppState>) -> Result<Json<Vec<ScheduledTaskDto>>, AppError> {
    let list = list_automations(&state.db)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(list.iter().filter_map(automation_to_scheduled).collect()))
}

async fn sched_create(
    State(state): State<AppState>,
    Json(req): Json<CreateScheduledTaskReq>,
) -> Result<Json<ScheduledTaskDto>, AppError> {
    let uid = default_user_id(&state).await?;
    let tz = req
        .timezone
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "UTC".into());
    let trigger = json!({
        "type": "cron",
        "cron": req.cron_expression.trim(),
        "tz": tz,
    });
    let action = json!({
        "type": "prompt",
        "prompt": req.prompt.trim(),
        "threadId": req.thread_id,
    });
    let created = create_automation(
        &state.db,
        &uid,
        CreateAutomationReq {
            name: req.name,
            trigger,
            tz: Some(tz),
            action,
            expires_at: None,
            timeout_secs: None,
            state: None,
        },
    )
    .await
    .map_err(|e| AppError::bad_request(e.to_string()))?;
    automation_to_scheduled(&created)
        .map(Json)
        .ok_or_else(|| AppError::internal("created automation is not a scheduled task"))
}

async fn sched_toggle(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<ToggleTaskReq>,
) -> Result<Json<Value>, AppError> {
    set_automation_status(&state.db, &id, if req.is_active { "active" } else { "paused" })
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn sched_delete(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    delete_automation(&state.db, &id)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn chan_list(State(state): State<AppState>) -> Result<Json<Vec<ChannelDto>>, AppError> {
    list_channels(&state.db)
        .await
        .map(Json)
        .map_err(|e| AppError::internal(e.to_string()))
}

async fn chan_create(
    State(state): State<AppState>,
    Json(req): Json<CreateChannelReq>,
) -> Result<Json<ChannelDto>, AppError> {
    let uid = default_user_id(&state).await?;
    create_channel(&state.db, &state.master_key, &uid, req)
        .await
        .map(Json)
        .map_err(|e| AppError::bad_request(e.to_string()))
}

async fn chan_delete(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    delete_channel(&state.db, &id)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn chan_contacts(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Vec<ChannelContactDto>>, AppError> {
    list_contacts(&state.db, &id)
        .await
        .map(Json)
        .map_err(|e| AppError::internal(e.to_string()))
}

async fn chan_pair_create(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<PairingReq>,
) -> Result<Json<ChannelContactDto>, AppError> {
    create_pairing_code(&state.db, &id, &req.external_user_id, req.display_name)
        .await
        .map(Json)
        .map_err(|e| AppError::bad_request(e.to_string()))
}

async fn chan_pair_approve(
    State(state): State<AppState>,
    Path(contact_id): Path<String>,
) -> Result<Json<Value>, AppError> {
    approve_pairing(&state.db, &contact_id)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}
