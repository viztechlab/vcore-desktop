use axum::{
    extract::{Path, State},
    routing::{get, post, put},
    Json, Router,
};
use base64::Engine as _;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path as FsPath, PathBuf};
use vcore_core::new_uuid_v7;

use crate::workspace_routes::project_id_from_settings;

async fn validate_workspace_key(state: &AppState, owner: &str, key: &str) -> Result<String, AppError> {
    if key.starts_with("remote:") {
        return crate::remote_io::prepare(state, key, &mut json!({})).await;
    }
    crate::workspace_routes::validate_workspace_key(state, owner, key).await
}

pub(crate) async fn includes(state: &AppState, project: &str, key: &str) -> Result<bool, AppError> {
    let raw: Option<String> = sqlx::query_scalar("SELECT COALESCE(workspace_folders_json,'[]') FROM cowork_projects WHERE id=?")
        .bind(project).fetch_optional(state.db.pool()).await?;
    Ok(parse_folders_json(raw.as_deref().unwrap_or("[]"), None).iter().any(|k| k == key))
}
use crate::{AppError, AppState};

const MAX_ICON_BYTES: u64 = 256 * 1024;
const MAX_SCAN_DEPTH: usize = 4;
const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    ".turbo",
    ".cache",
    ".venv",
    "venv",
    "__pycache__",
    "vendor",
    "coverage",
    ".vcore",
];
const APP_ICON_DIRS: &[&str] = &[
    "src-tauri/icons",
    "icons",
    "resources",
    "build",
    "packaging",
    "apps/desktop/src-tauri/icons",
];
const ASSET_PARENTS: &[&str] = &[
    "public",
    "static",
    "assets",
    "images",
    "img",
    "media",
    "icons",
    "brand",
    "app",
];

fn deserialize_optional_nullable<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Ok(Some(Option::deserialize(deserializer)?))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDto {
    pub id: String,
    pub name: String,
    pub color: Option<String>,
    pub icon_url: Option<String>,
    pub icon_url_override: Option<String>,
    pub default_permission_mode: Option<String>,
    pub default_assistant_code: Option<String>,
    pub default_workspace_key: Option<String>,
    pub workspace_folders: Vec<String>,
    pub sort_order: i64,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertProjectReq {
    pub name: String,
    #[serde(default, deserialize_with = "deserialize_optional_nullable")]
    pub color: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_optional_nullable")]
    pub icon_url: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_optional_nullable")]
    pub icon_url_override: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_optional_nullable")]
    pub default_permission_mode: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_optional_nullable")]
    pub default_assistant_code: Option<Option<String>>,
    pub default_workspace_key: Option<String>,
    pub workspace_folders: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReorderProjectsReq {
    #[serde(default)]
    pub ids: Vec<String>,
}

fn clean_opt(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn clean_color(v: Option<String>) -> Option<String> {
    let s = clean_opt(v)?;
    if s.starts_with('#') && s.len() == 7 && s[1..].chars().all(|c| c.is_ascii_hexdigit()) {
        Some(s)
    } else {
        None
    }
}

fn clean_perm_mode(v: Option<String>) -> Option<String> {
    match clean_opt(v).as_deref() {
        Some("auto") => Some("auto".to_string()),
        Some("ask") => Some("ask".to_string()),
        Some("allow") => Some("allow".to_string()),
        Some("deny-readonly") => Some("deny-readonly".to_string()),
        _ => None,
    }
}

fn mime_for_icon(path: &FsPath) -> Option<&'static str> {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("svg") => Some("image/svg+xml"),
        Some("png") => Some("image/png"),
        Some("ico") => Some("image/x-icon"),
        Some("webp") => Some("image/webp"),
        Some("jpg") | Some("jpeg") => Some("image/jpeg"),
        _ => None,
    }
}

/// OpenCode-parity candidate tiering:
/// - Tier 0: app icons (`app-icon.svg/png`, or `icon.svg/png` in app icon dirs like `src-tauri/icons/`)
/// - Tier 1: `apple-touch-icon.png`
/// - Tier 2: `favicon.svg`, or `icon.svg` in common asset folders
/// - Tier 3: `favicon.png`, `icon.png`, `favicon.ico`
/// - Tier 4: `logo.svg`, `logo.png` in common asset folders
fn classify_icon_candidate(lower: &str, rel_dir: &str, parent_name: &str) -> Option<(u8, u8)> {
    if lower == "app-icon.svg" {
        return Some((0, 0));
    }
    if lower == "app-icon.png" {
        return Some((0, 1));
    }
    if APP_ICON_DIRS.contains(&rel_dir) {
        if lower == "icon.svg" {
            return Some((0, 2));
        }
        if lower == "icon.png" {
            return Some((0, 3));
        }
    }
    if lower == "apple-touch-icon.png" {
        return Some((1, 0));
    }
    if lower == "favicon.svg" {
        return Some((2, 0));
    }
    if lower == "favicon.png" {
        return Some((3, 0));
    }
    if lower == "favicon.ico" {
        return Some((3, 2));
    }
    if !ASSET_PARENTS.contains(&parent_name) {
        return None;
    }
    if lower == "icon.svg" {
        return Some((2, 1));
    }
    if lower == "icon.png" {
        return Some((3, 1));
    }
    if lower == "logo.svg" {
        return Some((4, 0));
    }
    if lower == "logo.png" {
        return Some((4, 1));
    }
    None
}

/// Scan a local project directory for an icon file and return it as a data URL.
/// Returns `None` for remote keys, missing dirs, or repos with no icon file.
pub fn discover_project_icon_data_url(raw_dir: &str) -> Option<String> {
    if raw_dir.starts_with("remote:") { return None; }
    let trimmed = raw_dir.trim();
    if trimmed.is_empty() || trimmed.starts_with("remote:") || trimmed.starts_with("ssh:") {
        return None;
    }
    let root = FsPath::new(trimmed);
    if !root.is_dir() {
        return None;
    }

    let mut stack: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];
    let mut best: Option<((u8, usize, u8, u8, String), PathBuf)> = None;
    let mut visited = 0usize;

    while let Some((dir, depth)) = stack.pop() {
        if visited > 400 {
            break;
        }
        visited += 1;
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        let rel_dir = dir
            .strip_prefix(root)
            .ok()
            .map(|p| p.to_string_lossy().replace('\\', "/").to_lowercase())
            .unwrap_or_default();
        let parent_name = dir
            .file_name()
            .and_then(|n| n.to_str())
            .map(|s| s.to_lowercase())
            .unwrap_or_default();

        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            let name = entry.file_name().to_string_lossy().to_string();
            let lower = name.to_lowercase();
            if ft.is_dir() {
                if depth < MAX_SCAN_DEPTH && !SKIP_DIRS.contains(&lower.as_str()) {
                    // Do not descend into nested git repositories.
                    if depth > 0 && path.join(".git").exists() {
                        continue;
                    }
                    stack.push((path, depth + 1));
                }
                continue;
            }
            if !ft.is_file() {
                continue;
            }
            let Some((tier, subtier)) = classify_icon_candidate(&lower, &rel_dir, &parent_name)
            else {
                continue;
            };
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.len() == 0 || meta.len() > MAX_ICON_BYTES {
                continue;
            }
            let rel_str = path
                .strip_prefix(root)
                .ok()
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .unwrap_or_else(|| name.clone());
            // App icons (tier 0) always beat web icons regardless of depth;
            // within web icons, shallower depth beats tier.
            let group = if tier == 0 { 0 } else { 1 };
            let rank = (group, depth, tier, subtier, rel_str);
            if best.as_ref().map(|(r, _)| &rank < r).unwrap_or(true) {
                best = Some((rank, path));
            }
        }
    }

    let (_, best_path) = best?;
    let mime = mime_for_icon(&best_path)?;
    let bytes = std::fs::read(&best_path).ok()?;
    if bytes.is_empty() || bytes.len() as u64 > MAX_ICON_BYTES {
        return None;
    }
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:{mime};base64,{encoded}"))
}

fn parse_folders_json(raw: &str, default_ws: Option<&str>) -> Vec<String> {
    let mut out: Vec<String> = serde_json::from_str::<Vec<String>>(raw)
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if let Some(def) = default_ws.map(str::trim).filter(|s| !s.is_empty()) {
        if !out.iter().any(|x| x == def) {
            out.insert(0, def.to_string());
        }
    }
    out
}

async fn default_owner_id(state: &AppState) -> Result<String, AppError> {
    let (uid,): (String,) =
        sqlx::query_as("SELECT id FROM users ORDER BY is_admin DESC, created_at ASC LIMIT 1")
            .fetch_one(state.db.pool())
            .await?;
    Ok(uid)
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/ai-cowork/projects",
            get(projects_list).post(projects_create),
        )
        .route(
            "/api/ai-cowork/projects/reorder",
            put(projects_reorder),
        )
        .route(
            "/api/ai-cowork/projects/:id",
            put(projects_update).delete(projects_delete),
        )
        .route(
            "/api/ai-cowork/projects/:id/detect-icon",
            post(projects_detect_icon),
        )
}

type ProjectRow = (
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    String,
    i64,
    String,
);

fn row_to_dto(r: ProjectRow) -> ProjectDto {
    let folders = parse_folders_json(&r.8, r.7.as_deref());
    ProjectDto {
        id: r.0,
        name: r.1,
        color: r.2,
        icon_url: r.3,
        icon_url_override: r.4,
        default_permission_mode: r.5,
        default_assistant_code: r.6,
        default_workspace_key: r.7,
        workspace_folders: folders,
        sort_order: r.9,
        created_at: r.10,
    }
}

async fn projects_list(State(state): State<AppState>) -> Result<Json<Vec<ProjectDto>>, AppError> {
    let rows: Vec<ProjectRow> = sqlx::query_as(
        "SELECT id, name, color, icon_url, icon_url_override, default_permission_mode, default_assistant_code, \
         default_workspace_key, COALESCE(workspace_folders_json, '[]'), sort_order, created_at \
         FROM cowork_projects ORDER BY sort_order ASC, created_at ASC",
    )
    .fetch_all(state.db.pool())
    .await?;
    Ok(Json(rows.into_iter().map(row_to_dto).collect()))
}

pub(crate) async fn projects_create(
    State(state): State<AppState>,
    Json(req): Json<UpsertProjectReq>,
) -> Result<Json<ProjectDto>, AppError> {
    let name = req.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("project name required"));
    }
    let owner_id = default_owner_id(&state).await?;
    let id = new_uuid_v7();
    let now = Utc::now().to_rfc3339();
    let ws_input = req
        .default_workspace_key
        .as_deref()
        .map(str::trim)
        .unwrap_or("");
    let mut validated_folders: Vec<String> = Vec::new();
    if let Some(raw_list) = &req.workspace_folders {
        for raw in raw_list {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let v = validate_workspace_key(&state, &owner_id, trimmed).await?;
            if !validated_folders.iter().any(|x| x == &v) {
                validated_folders.push(v);
            }
        }
    }
    let mut ws = if ws_input.is_empty() {
        None
    } else {
        Some(if validated_folders.iter().any(|k| k == ws_input) { ws_input.to_owned() }
        else { validate_workspace_key(&state, &owner_id, ws_input).await? })
    };
    if let Some(ref def) = ws {
        if !validated_folders.iter().any(|x| x == def) {
            validated_folders.insert(0, def.clone());
        }
    } else if let Some(first) = validated_folders.first().cloned() {
        ws = Some(first);
    }

    let color = req.color.flatten().and_then(|c| clean_color(Some(c)));
    let icon_override = req.icon_url_override.flatten().and_then(|u| clean_opt(Some(u)));
    let perm_mode = req.default_permission_mode.flatten().and_then(|p| clean_perm_mode(Some(p)));
    let asst_code = req.default_assistant_code.flatten().and_then(|a| clean_opt(Some(a)));

    let icon_url = if icon_override.is_none() {
        let probe = ws.clone().or_else(|| validated_folders.first().cloned());
        match probe {
            Some(dir) => tokio::task::spawn_blocking(move || discover_project_icon_data_url(&dir))
                .await
                .ok()
                .flatten(),
            None => None,
        }
    } else {
        None
    };

    let folders_json = serde_json::to_string(&validated_folders).unwrap_or_else(|_| "[]".into());
    let (next_order,): (i64,) =
        sqlx::query_as("SELECT COALESCE(MAX(sort_order), 0) + 1 FROM cowork_projects")
            .fetch_one(state.db.pool())
            .await?;
    sqlx::query(
        "INSERT INTO cowork_projects (id, owner_id, name, color, icon_url, icon_url_override, default_permission_mode, default_assistant_code, default_workspace_key, workspace_folders_json, sort_order, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&owner_id)
    .bind(name)
    .bind(&color)
    .bind(&icon_url)
    .bind(&icon_override)
    .bind(&perm_mode)
    .bind(&asst_code)
    .bind(&ws)
    .bind(&folders_json)
    .bind(next_order)
    .bind(&now)
    .execute(state.db.pool())
    .await?;
    Ok(Json(ProjectDto {
        id,
        name: name.to_string(),
        color,
        icon_url,
        icon_url_override: icon_override,
        default_permission_mode: perm_mode,
        default_assistant_code: asst_code,
        default_workspace_key: ws,
        workspace_folders: validated_folders,
        sort_order: next_order,
        created_at: now,
    }))
}

async fn projects_reorder(
    State(state): State<AppState>,
    Json(req): Json<ReorderProjectsReq>,
) -> Result<Json<Value>, AppError> {
    let mut tx = state.db.pool().begin().await?;
    for (index, id) in req.ids.iter().enumerate() {
        sqlx::query("UPDATE cowork_projects SET sort_order = ? WHERE id = ?")
            .bind((index + 1) as i64)
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

pub(crate) async fn projects_update(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<UpsertProjectReq>,
) -> Result<Json<ProjectDto>, AppError> {
    let name = req.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("project name required"));
    }
    let existing: Option<(
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        String,
        i64,
        String,
        String,
    )> = sqlx::query_as(
        "SELECT id, name, color, icon_url, icon_url_override, default_permission_mode, default_assistant_code, \
         default_workspace_key, COALESCE(workspace_folders_json, '[]'), sort_order, created_at, owner_id \
         FROM cowork_projects WHERE id = ?",
    )
    .bind(&id)
    .fetch_optional(state.db.pool())
    .await?;
    let Some(cur) = existing else {
        return Err(AppError::bad_request("Project not found"));
    };
    let owner_id = cur.11.clone();
    let mut ws = clean_opt(cur.7.clone());
    let mut folders = parse_folders_json(&cur.8, ws.as_deref());
    if let Some(raw_list) = &req.workspace_folders {
        let mut next: Vec<String> = Vec::new();
        for raw in raw_list {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let v = if folders.iter().any(|k| k == trimmed) { trimmed.to_owned() }
                else { validate_workspace_key(&state, &owner_id, trimmed).await? };
            if !next.iter().any(|x| x == &v) {
                next.push(v);
            }
        }
        folders = next;
    }
    let mut default_changed = false;
    if let Some(raw_ws) = req.default_workspace_key.as_deref() {
        let trimmed = raw_ws.trim();
        ws = if trimmed.is_empty() {
            None
        } else {
            Some(if folders.iter().any(|k| k == trimmed) { trimmed.to_owned() }
                else { validate_workspace_key(&state, &owner_id, trimmed).await? })
        };
        default_changed = true;
    }
    if let Some(ref def) = ws {
        if !folders.iter().any(|x| x == def) {
            folders.insert(0, def.clone());
        }
    } else if !default_changed && req.workspace_folders.is_some() {
        ws = folders.first().cloned();
    }

    let next_color = match req.color {
        Some(v) => clean_color(v),
        None => cur.2,
    };
    let next_override = match req.icon_url_override {
        Some(v) => clean_opt(v),
        None => cur.4,
    };
    let mut next_icon_url = match req.icon_url {
        Some(v) => clean_opt(v),
        None => cur.3,
    };
    let next_perm = match req.default_permission_mode {
        Some(v) => clean_perm_mode(v),
        None => cur.5,
    };
    let next_asst = match req.default_assistant_code {
        Some(v) => clean_opt(v),
        None => cur.6,
    };

    let default_changed = ws != cur.7;
    // Re-scan icon automatically when default folder changes and user has no custom override.
    if default_changed && next_override.is_none() && next_icon_url.is_none() {
        if let Some(dir) = ws.clone() {
            next_icon_url = tokio::task::spawn_blocking(move || discover_project_icon_data_url(&dir))
                .await
                .ok()
                .flatten();
        }
    }

    let folders_json = serde_json::to_string(&folders).unwrap_or_else(|_| "[]".into());
    let mut remote_settings = json!({});
    let removed = parse_folders_json(&cur.8, cur.7.as_deref()).iter().any(|k| !folders.contains(k));
    if default_changed || removed {
        if let Some(key) = ws.as_deref().filter(|k| k.starts_with("remote:")) {
            crate::remote_io::prepare(&state, key, &mut remote_settings).await?;
        }
    }
    let mut tx = state.db.pool().begin().await?;
    sqlx::query(
        "UPDATE cowork_projects SET name = ?, color = ?, icon_url = ?, icon_url_override = ?, \
         default_permission_mode = ?, default_assistant_code = ?, default_workspace_key = ?, workspace_folders_json = ? \
         WHERE id = ?",
    )
    .bind(name)
    .bind(&next_color)
    .bind(&next_icon_url)
    .bind(&next_override)
    .bind(&next_perm)
    .bind(&next_asst)
    .bind(&ws)
    .bind(&folders_json)
    .bind(&id)
    .execute(&mut *tx)
    .await?;

    if let Some(new_default) = ws.as_deref().filter(|_| default_changed || removed) {
        let rows: Vec<(String, String, Option<String>)> = sqlx::query_as(
            "SELECT id, settings_json, workspace_key FROM cowork_threads WHERE type='ai' AND workspace_type='private' AND owner_id=?",
        ).bind(&owner_id).fetch_all(&mut *tx).await?;
        for (thread_id, raw, old) in rows {
            if project_id_from_settings(&raw).as_deref() != Some(id.as_str())
                || old.as_deref() == Some(new_default)
                || (old != cur.7 && old.as_ref().is_some_and(|k| folders.contains(k))) {
                continue;
            }
            let mut settings: Value = serde_json::from_str(&raw).map_err(|e| AppError::internal(e.to_string()))?;
            if settings["roomThreadFor"].is_string() || settings["desktopAgent"].is_object() { continue; }
            if state.active_runs.lock().await.contains_key(&thread_id) {
                return Err(AppError::bad_request("Wait for active project chats to finish before changing folders."));
            }
            let obj = settings.as_object_mut().ok_or_else(|| AppError::bad_request("Invalid chat settings"))?;
            for k in ["remoteId","remoteName","remoteFolder"] { obj.remove(k); }
            if let Some(fields) = remote_settings.as_object() {
                for (key, value) in fields {
                    if key != "permissionMode" || !obj.contains_key(key) {
                        obj.insert(key.clone(), value.clone());
                    }
                }
            }
            crate::remote_io::bind(&mut tx, &thread_id, Some(new_default)).await?;
            sqlx::query("UPDATE cowork_threads SET workspace_key=?, settings_json=?, updated_at=? WHERE id=?")
                .bind(new_default).bind(settings.to_string()).bind(Utc::now().to_rfc3339())
                .bind(thread_id).execute(&mut *tx).await?;
        }
    }
    tx.commit().await?;
    Ok(Json(ProjectDto {
        id: cur.0,
        name: name.to_string(),
        color: next_color,
        icon_url: next_icon_url,
        icon_url_override: next_override,
        default_permission_mode: next_perm,
        default_assistant_code: next_asst,
        default_workspace_key: ws,
        workspace_folders: folders,
        sort_order: cur.9,
        created_at: cur.10,
    }))
}

async fn projects_detect_icon(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<ProjectDto>, AppError> {
    let existing: Option<ProjectRow> = sqlx::query_as(
        "SELECT id, name, color, icon_url, icon_url_override, default_permission_mode, default_assistant_code, \
         default_workspace_key, COALESCE(workspace_folders_json, '[]'), sort_order, created_at \
         FROM cowork_projects WHERE id = ?",
    )
    .bind(&id)
    .fetch_optional(state.db.pool())
    .await?;
    let Some(cur) = existing else {
        return Err(AppError::bad_request("Project not found"));
    };
    let folders = parse_folders_json(&cur.8, cur.7.as_deref());
    let mut detected: Option<String> = None;
    for dir in &folders {
        let dir_owned = dir.clone();
        if let Some(url) = tokio::task::spawn_blocking(move || discover_project_icon_data_url(&dir_owned))
            .await
            .ok()
            .flatten()
        {
            detected = Some(url);
            break;
        }
    }
    sqlx::query("UPDATE cowork_projects SET icon_url = ? WHERE id = ?")
        .bind(&detected)
        .bind(&id)
        .execute(state.db.pool())
        .await?;
    let mut dto = row_to_dto(cur);
    dto.icon_url = detected;
    Ok(Json(dto))
}

async fn projects_delete(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let rows: Vec<(String, String)> = sqlx::query_as("SELECT id, settings_json FROM cowork_threads")
        .fetch_all(state.db.pool())
        .await?;
    for (thread_id, settings_raw) in rows {
        let mut settings: Value =
            serde_json::from_str(&settings_raw).unwrap_or_else(|_| json!({}));
        let matches = settings.get("projectId").and_then(Value::as_str) == Some(id.as_str());
        if !matches {
            continue;
        }
        if let Some(obj) = settings.as_object_mut() {
            obj.remove("projectId");
        }
        sqlx::query("UPDATE cowork_threads SET settings_json = ? WHERE id = ?")
            .bind(settings.to_string())
            .bind(&thread_id)
            .execute(state.db.pool())
            .await?;
    }
    sqlx::query("DELETE FROM cowork_projects WHERE id = ?")
        .bind(&id)
        .execute(state.db.pool())
        .await?;
    Ok(Json(json!({ "ok": true })))
}
