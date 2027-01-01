use axum::{
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{remote_git, resolve_thread_workspace_root, AppError, AppState};

fn bad(e: impl std::fmt::Display) -> AppError {
    AppError::bad_request(e.to_string())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffQuery {
    pub path: String,
    pub staged: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PathsReq {
    #[serde(default)]
    pub paths: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitReq {
    pub message: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitAmendReq {
    pub message: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchReq {
    pub name: String,
    pub checkout: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeReq {
    pub target: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteBranchReq {
    pub name: String,
    /// Force delete (`git branch -D`) unmerged branches.
    pub force: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteReq {
    pub name: Option<String>,
    pub url: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitDiffQuery {
    pub hash: String,
    pub path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogQuery {
    pub limit: Option<usize>,
    pub branches: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitFilesQuery {
    pub hash: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointReq {
    pub label: Option<String>,
    pub oid: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloneReq {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub repo_url: Option<String>,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/ai-cowork/threads/:id/sc/lines", get(sc_lines))
        .route("/api/ai-cowork/threads/:id/sc/status", get(sc_status))
        .route("/api/ai-cowork/threads/:id/sc/worktree", post(sc_worktree))
        .route("/api/ai-cowork/threads/:id/sc/init", post(sc_init))
        .route("/api/ai-cowork/threads/:id/sc/diff", get(sc_diff))
        .route("/api/ai-cowork/threads/:id/sc/stage", post(sc_stage))
        .route("/api/ai-cowork/threads/:id/sc/unstage", post(sc_unstage))
        .route("/api/ai-cowork/threads/:id/sc/discard", post(sc_discard))
        .route("/api/ai-cowork/threads/:id/sc/commit", post(sc_commit))
        .route("/api/ai-cowork/threads/:id/sc/commit-amend", post(sc_commit_amend))
        .route("/api/ai-cowork/threads/:id/sc/log", get(sc_log))
        .route("/api/ai-cowork/threads/:id/sc/commit-files", get(sc_commit_files))
        .route("/api/ai-cowork/threads/:id/sc/commit-diff", get(sc_commit_diff))
        .route("/api/ai-cowork/threads/:id/sc/branches", get(sc_branches))
        .route("/api/ai-cowork/threads/:id/sc/branch/create", post(sc_branch_create))
        .route("/api/ai-cowork/threads/:id/sc/branch/switch", post(sc_branch_switch))
        .route("/api/ai-cowork/threads/:id/sc/branch/delete", post(sc_branch_delete))
        .route("/api/ai-cowork/threads/:id/sc/merge", post(sc_merge))
        .route("/api/ai-cowork/threads/:id/sc/remote/set", post(sc_remote_set))
        .route("/api/ai-cowork/threads/:id/sc/remote/remove", post(sc_remote_remove))
        .route("/api/ai-cowork/threads/:id/sc/clone", post(sc_clone))
        .route("/api/ai-cowork/threads/:id/sc/remove-repo", post(sc_remove_repo))
        .route("/api/ai-cowork/threads/:id/sc/fetch", post(sc_fetch))
        .route("/api/ai-cowork/threads/:id/sc/pull", post(sc_pull))
        .route("/api/ai-cowork/threads/:id/sc/push", post(sc_push))
        .route("/api/ai-cowork/threads/:id/sc/sync", post(sc_sync))
        .route("/api/ai-cowork/threads/:id/checkpoints", post(checkpoint_create))
        .route("/api/ai-cowork/threads/:id/checkpoints/revert", post(checkpoint_revert))
}

async fn sc_lines(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
) -> Result<Json<(u64, u64)>, AppError> {
    if crate::live::remote_fs(&state, &thread_id).await?
        || vcore_remote::workspace::binding(&state.db, &thread_id).await.map_err(bad)?.is_some()
    {
        return Err(bad("Line totals require a local repository"));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    Ok(Json(vcore_git::line_counts(&root).await.map_err(bad)?))
}

async fn sc_status(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
) -> Result<Json<vcore_git::GitStatus>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        return Ok(Json(remote_git::status(&state, &ws, &root).await?));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let st = vcore_git::status(&root)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(st))
}

async fn sc_init(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
) -> Result<Json<vcore_git::GitStatus>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        return Ok(Json(remote_git::init(&state, &ws, &root).await?));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let st = vcore_git::init(&root)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(st))
}

async fn sc_diff(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Query(q): Query<DiffQuery>,
) -> Result<Json<vcore_git::GitDiff>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        return Ok(Json(
            remote_git::diff(&state, &ws, &root, &q.path, q.staged.unwrap_or(false)).await?,
        ));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let d = vcore_git::diff(&root, &q.path, q.staged.unwrap_or(false))
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(d))
}

async fn sc_stage(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<PathsReq>,
) -> Result<Json<vcore_git::GitStatus>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        return Ok(Json(remote_git::stage(&state, &ws, &root, &req.paths).await?));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let st = vcore_git::stage(&root, &req.paths)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(st))
}

async fn sc_unstage(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<PathsReq>,
) -> Result<Json<vcore_git::GitStatus>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        return Ok(Json(remote_git::unstage(&state, &ws, &root, &req.paths).await?));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let st = vcore_git::unstage(&root, &req.paths)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(st))
}

async fn sc_discard(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<PathsReq>,
) -> Result<Json<vcore_git::GitStatus>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        return Ok(Json(remote_git::discard(&state, &ws, &root, &req.paths).await?));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let st = vcore_git::discard(&root, &req.paths)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(st))
}

async fn sc_commit(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<CommitReq>,
) -> Result<Json<Value>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        let out = remote_git::commit(&state, &ws, &root, &req.message).await?;
        return Ok(Json(json!({ "ok": true, "output": out })));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let out = vcore_git::commit(&root, &req.message)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true, "output": out })))
}

async fn sc_commit_amend(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<CommitAmendReq>,
) -> Result<Json<Value>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        let out = remote_git::commit_amend(&state, &ws, &root, req.message.as_deref()).await?;
        return Ok(Json(json!({ "ok": true, "output": out })));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let out = vcore_git::commit_amend(&root, req.message.as_deref())
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true, "output": out })))
}

async fn sc_log(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Query(q): Query<LogQuery>,
) -> Result<Json<Vec<vcore_git::GitCommit>>, AppError> {
    let branch_list: Vec<String> = q
        .branches
        .as_deref()
        .unwrap_or("")
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        return Ok(Json(
            remote_git::log(&state, &ws, &root, q.limit.unwrap_or(80), &branch_list).await?,
        ));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let filter = if branch_list.is_empty() {
        None
    } else {
        Some(branch_list.as_slice())
    };
    let items = vcore_git::log_filtered(&root, q.limit.unwrap_or(80), filter)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(items))
}

async fn sc_commit_diff(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Query(q): Query<CommitDiffQuery>,
) -> Result<Json<vcore_git::GitDiff>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        return Ok(Json(
            remote_git::commit_diff(&state, &ws, &root, &q.hash, &q.path).await?,
        ));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let d = vcore_git::commit_diff(&root, &q.hash, &q.path)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(d))
}

async fn sc_branches(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
) -> Result<Json<Vec<vcore_git::GitBranchInfo>>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        return Ok(Json(remote_git::branches(&state, &ws, &root).await?));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let items = vcore_git::branches(&root)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(items))
}

async fn sc_worktree(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<vcore_core::ThreadDto>, AppError> {
    let user = crate::resolve_request_user(&state, &headers).await?;
    let raw: Option<String> = sqlx::query_scalar(
        "SELECT settings_json FROM cowork_threads WHERE id=? AND owner_id=? AND type='ai'"
    ).bind(&thread_id).bind(&user.id).fetch_optional(state.db.pool()).await?;
    let settings: Value = serde_json::from_str(&raw.ok_or_else(|| bad("Choose your own local AI chat."))?).map_err(bad)?;
    if !settings["desktopAgent"].is_null() || !settings["roomThreadFor"].is_null()
        || remote_git::remote_target(&state, &thread_id).await?.is_some()
        || crate::live::linked(&state, &thread_id).await? {
        return Err(bad("Worktrees require a private local Git workspace."));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let id = crate::new_uuid_v7();
    let branch = format!("vcore/{}", &id[id.len()-12..]);
    let base = state.config.read().await.data_dir.join("worktrees");
    tokio::fs::create_dir_all(&base).await.map_err(bad)?;
    let target = std::path::absolute(base.join(id)).map_err(bad)?;
    vcore_git::add_worktree(&root, &target, &branch).await.map_err(bad)?;
    let mut inherited = settings;
    if let Some(obj) = inherited.as_object_mut() {
        obj.remove("permissionMode");
        obj.insert("verificationAttempts".into(), Value::Null);
    }
    let path = crate::workspace_routes::path_to_display(&target);
    crate::create_thread(State(state), headers, Json(crate::CreateThreadReq {
        title: format!("Worktree {branch}"),
        thread_type: Some("ai".into()),
        workspace_key: Some(path.clone()),
        assistant_code: None,
        project_id: None,
        user_ids: None,
        settings: Some(inherited),
    })).await.map_err(|_| bad(format!("Worktree created at {path}. Open this folder in a new chat.")))
}

async fn sc_branch_create(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<BranchReq>,
) -> Result<Json<vcore_git::GitStatus>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        return Ok(Json(
            remote_git::branch_create(&state, &ws, &root, &req.name, req.checkout.unwrap_or(true))
                .await?,
        ));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let st = vcore_git::create_branch(&root, &req.name, req.checkout.unwrap_or(true))
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(st))
}

async fn sc_branch_switch(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<BranchReq>,
) -> Result<Json<vcore_git::GitStatus>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        return Ok(Json(
            remote_git::branch_switch(&state, &ws, &root, &req.name).await?,
        ));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let st = vcore_git::switch_branch(&root, &req.name)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(st))
}

async fn sc_branch_delete(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<DeleteBranchReq>,
) -> Result<Json<vcore_git::GitStatus>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        return Ok(Json(
            remote_git::branch_delete(&state, &ws, &root, &req.name, req.force.unwrap_or(false))
                .await?,
        ));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    // git refuses to delete a branch that a linked worktree has checked out.
    // Isolated Git workspace chats live under data/worktrees/<threadId>; remove
    // that checkout first (the branch delete is already confirmed as forced).
    if let Some(wt) = vcore_git::worktree_for_branch(&root, &req.name)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?
    {
        let base = state.config.read().await.data_dir.join("worktrees");
        let canon_wt = std::fs::canonicalize(&wt).unwrap_or_else(|_| wt.clone());
        let canon_base = std::fs::canonicalize(&base).unwrap_or(base);
        if !canon_wt.starts_with(&canon_base) {
            return Err(bad(format!(
                "Branch \"{}\" is checked out in the worktree at {}. Remove that worktree first.",
                req.name,
                wt.display()
            )));
        }
        vcore_git::remove_worktree(&root, &wt)
            .await
            .map_err(|e| AppError::bad_request(e.to_string()))?;
    }
    vcore_git::delete_branch(&root, &req.name, req.force.unwrap_or(false))
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    let st = vcore_git::status(&root)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(st))
}

async fn sc_merge(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<MergeReq>,
) -> Result<Json<Value>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        let out = remote_git::merge(&state, &ws, &root, &req.target).await?;
        return Ok(Json(json!({ "ok": true, "output": out })));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let out = vcore_git::merge_ref(&root, &req.target)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true, "output": out })))
}

async fn sc_remote_set(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<RemoteReq>,
) -> Result<Json<vcore_git::GitStatus>, AppError> {
    let name = req.name.as_deref().unwrap_or("origin");
    let url = req.url.as_deref().unwrap_or("");
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        return Ok(Json(
            remote_git::remote_set(&state, &ws, &root, name, url).await?,
        ));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let st = vcore_git::remote_set(&root, name, url)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(st))
}

async fn sc_remote_remove(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<RemoteReq>,
) -> Result<Json<vcore_git::GitStatus>, AppError> {
    let name = req.name.as_deref().unwrap_or("origin");
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        return Ok(Json(
            remote_git::remote_remove(&state, &ws, &root, name).await?,
        ));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let st = vcore_git::remote_remove(&root, name)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(st))
}

async fn sc_remove_repo(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
) -> Result<Json<Value>, AppError> {
    if remote_git::remote_target(&state, &thread_id).await?.is_some() {
        return Err(bad(
            "This workspace is a folder on another machine. Delete its .git folder there.",
        ));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    vcore_git::remove_repo(&root)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn auth_env_for_root(
    state: &AppState,
    thread_id: &str,
    root: &std::path::Path,
    headers: &HeaderMap,
) -> Vec<(String, String)> {
    let Ok(user) = crate::resolve_request_user(state, headers).await else {
        return Vec::new();
    };
    let Ok(st) = vcore_git::status(root).await else {
        return Vec::new();
    };
    let Some(url) = st.remote_url.as_deref() else {
        return Vec::new();
    };
    let _ = thread_id;
    crate::git_credentials::auth_env_for_url(state, &user.id, url)
        .await
        .unwrap_or_default()
}

async fn sc_clone(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    headers: HeaderMap,
    Json(req): Json<CloneReq>,
) -> Result<Json<Value>, AppError> {
    if crate::live::remote_fs(&state, &thread_id).await? {
        return Err(bad(
            "Cloning is available for workspaces stored on this computer.",
        ));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let url = req
        .repo_url
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(req.url.as_str())
        .trim()
        .to_string();
    if url.is_empty() {
        return Err(bad("Repository URL is required."));
    }
    let user = crate::resolve_request_user(&state, &headers).await?;
    let env = crate::git_credentials::auth_env_for_url(&state, &user.id, &url).await?;
    vcore_git::clone_into_root(&root, &url, &env)
        .await
        .map_err(bad)?;
    Ok(Json(json!({ "ok": true })))
}

async fn sc_sync(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        let out = remote_git::sync(&state, &ws, &root, &headers).await?;
        return Ok(Json(json!({ "ok": true, "output": out })));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let env = auth_env_for_root(&state, &thread_id, &root, &headers).await;
    let out = vcore_git::sync_env(&root, &env)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true, "output": out })))
}

async fn sc_commit_files(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Query(q): Query<CommitFilesQuery>,
) -> Result<Json<Vec<vcore_git::GitCommitFile>>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        return Ok(Json(
            remote_git::commit_files(&state, &ws, &root, &q.hash).await?,
        ));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let items = vcore_git::commit_files(&root, &q.hash)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(items))
}

async fn sc_fetch(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        let out = remote_git::fetch(&state, &ws, &root, &headers).await?;
        return Ok(Json(json!({ "ok": true, "output": out })));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let env = auth_env_for_root(&state, &thread_id, &root, &headers).await;
    let out = vcore_git::fetch_env(&root, &env)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true, "output": out })))
}

async fn sc_pull(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        let out = remote_git::pull(&state, &ws, &root, &headers).await?;
        return Ok(Json(json!({ "ok": true, "output": out })));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let env = auth_env_for_root(&state, &thread_id, &root, &headers).await;
    let out = vcore_git::pull_env(&root, &env)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true, "output": out })))
}

async fn sc_push(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    if let Some((ws, root)) = remote_git::remote_target(&state, &thread_id).await? {
        let out = remote_git::push(&state, &ws, &root, &headers).await?;
        return Ok(Json(json!({ "ok": true, "output": out })));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let env = auth_env_for_root(&state, &thread_id, &root, &headers).await;
    let out = vcore_git::push_env(&root, &env)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true, "output": out })))
}

async fn checkpoint_create(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<CheckpointReq>,
) -> Result<Json<Value>, AppError> {
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let oid = vcore_git::checkpoint_snapshot(&root, req.label.as_deref().unwrap_or("checkpoint"))
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true, "oid": oid })))
}

async fn checkpoint_revert(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<CheckpointReq>,
) -> Result<Json<Value>, AppError> {
    let oid = req.oid.ok_or_else(|| AppError::bad_request("oid required"))?;
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    vcore_git::checkpoint_revert(&root, &oid)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}
