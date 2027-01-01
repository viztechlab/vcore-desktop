use axum::{
    extract::{Path, Query, State},
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path as FsPath, PathBuf};

use crate::{AppError, AppState};

/// Managed workspace layout under `<data_dir>/workspaces`:
///   threads/{threadId}   isolated per-chat folder (workspace_key = NULL)
///   users/{ownerId}      shared user workspace (workspace_key = 'user' / 'user:<sub>')
///   teams/{teamId}       team shared folder (workspace_key = 'team:{id}' / 'team:{id}:<sub>')
///
/// An absolute folder path is accepted as-is so a chat can work directly in a
/// real project folder on the user's machine (the desktop equivalent of the
/// hosted Cowork workspace picker).
///
/// Also supports `thread:{id}` / `thread:{id}:<sub>` to reuse another own chat's
/// managed folder.
const MANAGED_DIR: &str = "workspaces";

#[derive(Debug, Deserialize)]
pub struct BrowseQuery {
    pub path: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct BrowseEntryDto {
    pub name: String,
    pub path: String,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/ai-cowork/workspace/browse", get(workspace_browse))
        .route("/api/ai-cowork/workspace/mkdir", post(workspace_mkdir))
        .route("/api/ai-cowork/workspace/rename", post(workspace_rename))
        .route("/api/ai-cowork/workspace/delete", post(workspace_delete))
        .route("/api/ai-cowork/threads/:id/workspace", get(thread_workspace))
}

fn is_safe_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub(crate) fn path_to_display(p: &FsPath) -> String {
    let raw = p.to_string_lossy();
    let cleaned = if let Some(rest) = raw.strip_prefix(r"\\?\") {
        if let Some(unc) = rest.strip_prefix(r"UNC\") {
            format!(r"\\{unc}")
        } else {
            rest.to_string()
        }
    } else {
        raw.to_string()
    };
    cleaned.replace('\\', "/")
}

fn clean_local_key(raw: &str) -> String {
    let s = raw.trim().replace('\\', "/");
    let trimmed = s.trim_end_matches('/');
    if trimmed.is_empty() {
        return if s.starts_with('/') { "/".to_string() } else { s };
    }
    // Preserve Windows drive roots like "C:/".
    if trimmed.len() == 2
        && trimmed.ends_with(':')
        && trimmed.as_bytes()[0].is_ascii_alphabetic()
    {
        return format!("{trimmed}/");
    }
    trimmed.to_string()
}

fn normalize_rel(raw: &str) -> Result<String, AppError> {
    let cleaned = raw.trim().replace('\\', "/");
    let trimmed = cleaned.trim_matches('/');
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let mut out = Vec::new();
    for seg in trimmed.split('/') {
        if seg.is_empty() {
            continue;
        }
        if seg == "."
            || seg == ".."
            || seg.trim() != seg
            || seg
                .chars()
                .any(|c| matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0'))
        {
            return Err(AppError::bad_request("Invalid workspace folder path."));
        }
        out.push(seg);
    }
    Ok(out.join("/"))
}

fn join_rel(base: &FsPath, rel: &str) -> PathBuf {
    let mut p = base.to_path_buf();
    for seg in rel.split('/') {
        if !seg.is_empty() {
            p.push(seg);
        }
    }
    p
}

fn managed_root(data_dir: &FsPath) -> PathBuf {
    data_dir.join(MANAGED_DIR)
}

fn managed_thread_dir(data_dir: &FsPath, thread_id: &str) -> PathBuf {
    managed_root(data_dir).join("threads").join(thread_id)
}

fn managed_user_dir(data_dir: &FsPath, owner_id: &str) -> PathBuf {
    managed_root(data_dir).join("users").join(owner_id)
}

fn managed_team_dir(data_dir: &FsPath, team_id: &str) -> PathBuf {
    managed_root(data_dir).join("teams").join(team_id)
}

fn split_key_rest<'a>(key: &'a str, prefix: &str) -> (&'a str, &'a str) {
    let rest = key.strip_prefix(prefix).unwrap_or("");
    match rest.split_once(':') {
        Some((id, sub)) => (id.trim(), sub),
        None => (rest.trim(), ""),
    }
}

pub(crate) fn project_id_from_settings(raw: &str) -> Option<String> {
    let v: Value = serde_json::from_str(raw).ok()?;
    v.get("projectId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub(crate) async fn project_default_workspace(
    state: &AppState,
    project_id: &str,
) -> Result<Option<String>, AppError> {
    let row: Option<(Option<String>,)> = sqlx::query_as(
        "SELECT default_workspace_key FROM cowork_projects WHERE id = ?",
    )
    .bind(project_id)
    .fetch_optional(state.db.pool())
    .await?;
    Ok(row
        .and_then(|(k,)| k)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty()))
}

/// Validate + normalise a workspace key before it is stored on a thread or a
/// project default. Empty input is handled by callers (None/cleared).
pub(crate) async fn validate_workspace_key(
    state: &AppState,
    owner_id: &str,
    raw: &str,
) -> Result<String, AppError> {
    let key = raw.trim();
    if key.is_empty() {
        return Err(AppError::bad_request("Workspace folder is required."));
    }
    if key == "user" {
        return Ok("user".to_string());
    }
    if key.starts_with("user:") {
        let (_, sub_raw) = split_key_rest(key, "user:");
        let sub = normalize_rel(sub_raw)?;
        return Ok(if sub.is_empty() {
            "user".to_string()
        } else {
            format!("user:{sub}")
        });
    }
    if key.starts_with("thread:") {
        let (tid, sub_raw) = split_key_rest(key, "thread:");
        if !is_safe_id(tid) {
            return Err(AppError::bad_request("Invalid workspace chat reference."));
        }
        let row: Option<(String,)> =
            sqlx::query_as("SELECT owner_id FROM cowork_threads WHERE id = ?")
                .bind(tid)
                .fetch_optional(state.db.pool())
                .await?;
        match row {
            Some((owner,)) if owner == owner_id => {}
            _ => {
                return Err(AppError::bad_request(
                    "Workspace chat not found or not owned by you.",
                ))
            }
        }
        let sub = normalize_rel(sub_raw)?;
        return Ok(if sub.is_empty() {
            format!("thread:{tid}")
        } else {
            format!("thread:{tid}:{sub}")
        });
    }
    if key.starts_with("team:") {
        let (tid, sub_raw) = split_key_rest(key, "team:");
        if !is_safe_id(tid) {
            return Err(AppError::bad_request("Invalid team workspace reference."));
        }
        let row: Option<(String,)> = sqlx::query_as("SELECT id FROM cowork_teams WHERE id = ? AND studio_only=0")
            .bind(tid)
            .fetch_optional(state.db.pool())
            .await?;
        if row.is_none() {
            return Err(AppError::bad_request("Team workspace not found."));
        }
        let sub = normalize_rel(sub_raw)?;
        return Ok(if sub.is_empty() {
            format!("team:{tid}")
        } else {
            format!("team:{tid}:{sub}")
        });
    }
    if key.starts_with("remote:") {
        return Err(AppError::bad_request(
            "Remote workspace folders are not available in this workspace picker.",
        ));
    }

    // Local folder on this machine.
    let cleaned = clean_local_key(key);
    let p = PathBuf::from(&cleaned);
    if !p.is_absolute() {
        return Err(AppError::bad_request(
            "Workspace folder must be an absolute path.",
        ));
    }
    if !p.is_dir() {
        return Err(AppError::bad_request(format!(
            "Workspace folder does not exist: {cleaned}"
        )));
    }
    Ok(cleaned)
}

pub(crate) async fn resolve_workspace_path(
    state: &AppState,
    owner_id: &str,
    thread_id: &str,
    key: Option<&str>,
) -> Result<PathBuf, AppError> {
    let data_dir = state.config.read().await.data_dir.clone();
    let key = key.map(str::trim).filter(|s| !s.is_empty());
    match key {
        None => {
            let p = managed_thread_dir(&data_dir, thread_id);
            tokio::fs::create_dir_all(&p)
                .await
                .map_err(|e| AppError::internal(e.to_string()))?;
            Ok(p)
        }
        Some("user") => {
            let p = managed_user_dir(&data_dir, owner_id);
            tokio::fs::create_dir_all(&p)
                .await
                .map_err(|e| AppError::internal(e.to_string()))?;
            Ok(p)
        }
        Some(k) if k.starts_with("user:") => {
            let (_, sub_raw) = split_key_rest(k, "user:");
            let sub = normalize_rel(sub_raw)?;
            let base = managed_user_dir(&data_dir, owner_id);
            let target = join_rel(&base, &sub);
            tokio::fs::create_dir_all(&target)
                .await
                .map_err(|e| AppError::internal(e.to_string()))?;
            Ok(target)
        }
        Some(k) if k.starts_with("thread:") => {
            let (tid, sub_raw) = split_key_rest(k, "thread:");
            if !is_safe_id(tid) {
                return Err(AppError::bad_request("Invalid workspace chat reference."));
            }
            let row: Option<(String,)> =
                sqlx::query_as("SELECT owner_id FROM cowork_threads WHERE id = ?")
                    .bind(tid)
                    .fetch_optional(state.db.pool())
                    .await?;
            match row {
                Some((owner,)) if owner == owner_id => {}
                Some(_) => {
                    return Err(AppError::bad_request(
                        "Workspace chat is not owned by you.",
                    ))
                }
                None => return Err(AppError::bad_request("Workspace chat not found.")),
            }
            let sub = normalize_rel(sub_raw)?;
            let base = managed_thread_dir(&data_dir, tid);
            let target = join_rel(&base, &sub);
            tokio::fs::create_dir_all(&target)
                .await
                .map_err(|e| AppError::internal(e.to_string()))?;
            Ok(target)
        }
        Some(k) if k.starts_with("team:") => {
            let (tid, sub_raw) = split_key_rest(k, "team:");
            if !is_safe_id(tid) {
                return Err(AppError::bad_request("Invalid team workspace reference."));
            }
            let row: Option<(String,)> = sqlx::query_as("SELECT id FROM cowork_teams WHERE id = ? AND studio_only=0")
                .bind(tid)
                .fetch_optional(state.db.pool())
                .await?;
            if row.is_none() {
                return Err(AppError::bad_request("Team workspace not found."));
            }
            let sub = normalize_rel(sub_raw)?;
            let base = managed_team_dir(&data_dir, tid);
            let target = join_rel(&base, &sub);
            tokio::fs::create_dir_all(&target)
                .await
                .map_err(|e| AppError::internal(e.to_string()))?;
            Ok(target)
        }
        Some(k) if k.starts_with("remote:") => Err(AppError::bad_request(
            "Remote workspace folders are not available on this machine.",
        )),
        Some(k) => {
            let cleaned = clean_local_key(k);
            let p = PathBuf::from(&cleaned);
            if p.is_dir() {
                Ok(p)
            } else {
                // Legacy rows may hold a relative path from an earlier build.
                let legacy = PathBuf::from(k.trim());
                if legacy.is_dir() {
                    Ok(legacy)
                } else {
                    Err(AppError::bad_request(format!(
                        "Workspace folder not found: {k}"
                    )))
                }
            }
        }
    }
}

/// Resolve a thread's effective workspace folder.
///
/// Private AI chats filed into a project use the project's default workspace
/// when one is set (the project folder is where its credentials live).
pub(crate) async fn resolve_thread_workspace_root(
    state: &AppState,
    thread_id: &str,
) -> Result<PathBuf, AppError> {
    // A remote path is never a local filesystem path. Tools use remote_threads;
    // the runner still needs an isolated local directory for session metadata.
    if vcore_remote::workspace::binding(&state.db,thread_id).await.map_err(|e|AppError::internal(e.to_string()))?.is_some() {
        return resolve_workspace_path(state,"",thread_id,None).await;
    }
    if let Some((root,))=sqlx::query_as::<_,(String,)>("SELECT root FROM channel_shares WHERE team=?").bind(thread_id).fetch_optional(state.db.pool()).await?{
        let root=PathBuf::from(root);
        if !root.is_dir(){return Err(AppError::bad_request("Shared directory offline"));}
        return Ok(root);
    }
    if crate::channels::is_team(state,thread_id).await?{
        let root=managed_team_dir(&state.config.read().await.data_dir,thread_id);
        tokio::fs::create_dir_all(&root).await.map_err(|e|AppError::internal(e.to_string()))?;
        return Ok(root);
    }
    let row: Option<(String, String, Option<String>, String)> = sqlx::query_as(
        "SELECT owner_id, type, workspace_key, settings_json FROM cowork_threads WHERE id = ?",
    )
    .bind(thread_id)
    .fetch_optional(state.db.pool())
    .await?;
    if let Some((owner_id, thread_type, workspace_key, settings_json)) = row {
        // Dedicated room `@mention` threads share one managed workspace folder
        // per (user, room) across all assistants that user mentions there - so
        // General/normal rooms stay strictly isolated per user (team channels
        // are the shared cross-user workspace).
        if let Some(parsed) = serde_json::from_str::<Value>(&settings_json).ok() {
            if let Some(room_id) = parsed.get("roomThreadFor").and_then(|x| x.as_str()).filter(|s| !s.trim().is_empty()) {
                let raw_owner = parsed
                    .get("roomThreadOwner")
                    .and_then(|x| x.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(&owner_id);
                let safe_seg = |v: &str| -> String {
                    v.chars()
                        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') { c } else { '_' })
                        .collect()
                };
                let room_seg = safe_seg(room_id).replace("..", "_");
                let owner_seg = safe_seg(raw_owner).replace("..", "_");
                let root = managed_user_dir(&state.config.read().await.data_dir, &owner_seg)
                    .join("rooms")
                    .join(&room_seg);
                tokio::fs::create_dir_all(&root)
                    .await
                    .map_err(|e| AppError::internal(e.to_string()))?;
                return Ok(root);
            }
        }
        let mut key = workspace_key;
        if thread_type == "ai" {
            if let Some(pid) = project_id_from_settings(&settings_json) {
                if let Some(default_key) = project_default_workspace(state, &pid).await? {
                    if key.as_deref() != Some(&default_key) && !crate::project_routes::includes(state, &pid, key.as_deref().unwrap_or("")).await? {
                        key = Some(default_key);
                    }
                }
            }
        }
        return resolve_workspace_path(state, &owner_id, thread_id, key.as_deref()).await;
    }
    resolve_workspace_path(state, "", thread_id, None).await
}

async fn thread_workspace(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let row: Option<(String, String, Option<String>, String)> = sqlx::query_as(
        "SELECT owner_id, type, workspace_key, settings_json FROM cowork_threads WHERE id = ?",
    )
    .bind(&thread_id)
    .fetch_optional(state.db.pool())
    .await?;
    let Some((owner_id, thread_type, workspace_key, settings_json)) = row else {
        return Err(AppError::bad_request("Thread not found"));
    };
    let pid = project_id_from_settings(&settings_json);
    let mut project_name: Option<String> = None;
    let mut project_default: Option<String> = None;
    if let Some(ref pid) = pid {
        if let Some((name, default_key)) = sqlx::query_as::<_, (String, Option<String>)>(
            "SELECT name, default_workspace_key FROM cowork_projects WHERE id = ?",
        )
        .bind(pid)
        .fetch_optional(state.db.pool())
        .await?
        {
            project_name = Some(name);
            project_default = default_key
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
        }
    }
    let project_applies = thread_type == "ai";
    let locked = project_applies && pid.is_some() && project_default.is_some();
    let effective_key = if locked && workspace_key != project_default
        && !crate::project_routes::includes(&state, pid.as_deref().unwrap_or(""), workspace_key.as_deref().unwrap_or("")).await? {
        project_default.clone()
    } else {
        workspace_key.clone()
    };
    let is_room_thread = serde_json::from_str::<Value>(&settings_json)
        .ok()
        .and_then(|v| v.get("roomThreadFor").and_then(|x| x.as_str()).map(|s| !s.trim().is_empty()))
        .unwrap_or(false);
    let locked = locked || thread_type == "team" || is_room_thread;
    let is_remote = crate::live::remote_fs(&state, &thread_id).await?;
    if let Some((remote,folder))=vcore_remote::workspace::binding(&state.db,&thread_id).await.map_err(|e|AppError::internal(e.to_string()))? {
        return Ok(Json(json!({"threadId":thread_id,"workspaceKey":format!("remote:{remote}:{folder}"),"path":folder,"error":null,"projectId":pid,"projectName":project_name,"locked":locked,"isRemote":true})));
    }
    let (path, error) = match if thread_type == "team" || is_room_thread {
        resolve_thread_workspace_root(&state, &thread_id).await
    } else {
        resolve_workspace_path(
            &state,
            &owner_id,
            &thread_id,
            effective_key.as_deref(),
        )
        .await
    }
    {
        Ok(p) => (Some(path_to_display(&p)), None),
        Err(e) => (None, Some(e.message().to_string())),
    };
    Ok(Json(json!({
        "threadId": thread_id,
        "workspaceKey": effective_key,
        "path": path,
        "error": error,
        "projectId": pid,
        "projectName": project_name,
        "locked": locked,
        "isRemote": is_remote,
    })))
}

fn home_dir() -> PathBuf {
    #[cfg(windows)]
    {
        if let Ok(p) = std::env::var("USERPROFILE") {
            if !p.trim().is_empty() {
                return PathBuf::from(p);
            }
        }
    }
    if let Ok(p) = std::env::var("HOME") {
        if !p.trim().is_empty() {
            return PathBuf::from(p);
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn browse_roots(home: &FsPath) -> Vec<Value> {
    let mut roots = vec![json!({"label": "Home", "path": path_to_display(home)})];
    #[cfg(windows)]
    {
        for letter in b'A'..=b'Z' {
            let root = format!("{}:/", letter as char);
            if FsPath::new(&root).is_dir() {
                roots.push(json!({"label": format!("{}:", letter as char), "path": root}));
            }
        }
    }
    #[cfg(not(windows))]
    {
        roots.push(json!({"label": "/", "path": "/"}));
    }
    roots
}

async fn workspace_browse(
    State(_state): State<AppState>,
    Query(q): Query<BrowseQuery>,
) -> Result<Json<Value>, AppError> {
    let home = home_dir();
    let requested = q.path.unwrap_or_default();
    let requested = requested.trim();
    let start = if requested.is_empty() {
        home.clone()
    } else {
        PathBuf::from(requested)
    };
    let canon = tokio::fs::canonicalize(&start).await.map_err(|_| {
        AppError::bad_request(format!(
            "Folder not found: {}",
            if requested.is_empty() {
                start.display().to_string()
            } else {
                requested.to_string()
            }
        ))
    })?;
    let meta = tokio::fs::metadata(&canon)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    if !meta.is_dir() {
        return Err(AppError::bad_request("That path is not a folder."));
    }

    let mut entries = Vec::new();
    let mut rd = tokio::fs::read_dir(&canon)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    while let Ok(Some(ent)) = rd.next_entry().await {
        let name = ent.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name.starts_with('$') {
            continue;
        }
        let path = ent.path();
        let meta = match tokio::fs::metadata(&path).await {
            Ok(m) => m,
            Err(_) => continue,
        };
        if !meta.is_dir() {
            continue;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
            const FILE_ATTRIBUTE_SYSTEM: u32 = 0x4;
            if meta.file_attributes() & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM) != 0 {
                continue;
            }
        }
        entries.push(BrowseEntryDto {
            name,
            path: path_to_display(&path),
        });
        if entries.len() >= 1000 {
            break;
        }
    }
    entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

    let parent = canon
        .parent()
        .filter(|p| *p != canon)
        .map(path_to_display);
    let roots = browse_roots(&home);
    let current = path_to_display(&canon);

    Ok(Json(json!({
        "path": current,
        "parent": parent,
        "roots": roots,
        "entries": entries,
    })))
}

fn validate_folder_name(raw: &str) -> Result<String, AppError> {
    let name = raw.trim();
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.len() > 200
        || name.chars().any(|c| {
            matches!(
                c,
                '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0'
            )
        })
    {
        return Err(AppError::bad_request("Invalid folder name."));
    }
    Ok(name.to_string())
}

fn is_protected_root(canon: &FsPath, home: &FsPath) -> bool {
    if canon.parent().is_none() || canon == home {
        return true;
    }
    if let Ok(home_canon) = std::fs::canonicalize(home) {
        if canon == home_canon {
            return true;
        }
    }
    let disp = path_to_display(canon).to_lowercase();
    let trimmed = disp.trim_end_matches('/');
    matches!(
        trimmed,
        "/" | "/home" | "/users" | "/etc" | "/usr" | "/var" | "c:/windows" | "c:/users" | "c:/program files" | "c:/program files (x86)"
    )
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceMkdirReq {
    parent: String,
    name: String,
}

async fn workspace_mkdir(
    State(_state): State<AppState>,
    Json(req): Json<WorkspaceMkdirReq>,
) -> Result<Json<Value>, AppError> {
    let name = validate_folder_name(&req.name)?;
    let parent = tokio::fs::canonicalize(req.parent.trim())
        .await
        .map_err(|_| AppError::bad_request("Parent folder not found."))?;
    let meta = tokio::fs::metadata(&parent)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    if !meta.is_dir() {
        return Err(AppError::bad_request("Parent path is not a folder."));
    }
    let target = parent.join(&name);
    if tokio::fs::try_exists(&target).await.unwrap_or(false) {
        return Err(AppError::bad_request("A folder with that name already exists."));
    }
    tokio::fs::create_dir(&target)
        .await
        .map_err(|e| AppError::bad_request(format!("Could not create folder: {e}")))?;
    Ok(Json(json!({
        "ok": true,
        "name": name,
        "path": path_to_display(&target),
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceRenameReq {
    path: String,
    new_name: String,
}

async fn workspace_rename(
    State(_state): State<AppState>,
    Json(req): Json<WorkspaceRenameReq>,
) -> Result<Json<Value>, AppError> {
    let new_name = validate_folder_name(&req.new_name)?;
    let canon = tokio::fs::canonicalize(req.path.trim())
        .await
        .map_err(|_| AppError::bad_request("Folder not found."))?;
    let home = home_dir();
    if is_protected_root(&canon, &home) {
        return Err(AppError::bad_request("Cannot rename a protected root folder."));
    }
    let Some(parent) = canon.parent() else {
        return Err(AppError::bad_request("Cannot rename a root folder."));
    };
    let target = parent.join(&new_name);
    if target == canon {
        return Ok(Json(json!({
            "ok": true,
            "name": new_name,
            "path": path_to_display(&canon),
        })));
    }
    if tokio::fs::try_exists(&target).await.unwrap_or(false) {
        return Err(AppError::bad_request("A folder with that name already exists."));
    }
    tokio::fs::rename(&canon, &target)
        .await
        .map_err(|e| AppError::bad_request(format!("Could not rename folder: {e}")))?;
    Ok(Json(json!({
        "ok": true,
        "name": new_name,
        "path": path_to_display(&target),
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceDeleteReq {
    path: String,
}

async fn workspace_delete(
    State(_state): State<AppState>,
    Json(req): Json<WorkspaceDeleteReq>,
) -> Result<Json<Value>, AppError> {
    let canon = tokio::fs::canonicalize(req.path.trim())
        .await
        .map_err(|_| AppError::bad_request("Folder not found."))?;
    let meta = tokio::fs::metadata(&canon)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    if !meta.is_dir() {
        return Err(AppError::bad_request("That path is not a folder."));
    }
    let home = home_dir();
    if is_protected_root(&canon, &home) {
        return Err(AppError::bad_request("Cannot delete a protected root folder."));
    }
    tokio::fs::remove_dir_all(&canon)
        .await
        .map_err(|e| AppError::bad_request(format!("Could not delete folder: {e}")))?;
    Ok(Json(json!({ "ok": true })))
}
