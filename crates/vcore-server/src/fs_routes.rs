use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::{header, StatusCode},
    response::Response,
    routing::{delete, get, post},
    Json, Router,
};
use chrono::Utc;
use ignore::WalkBuilder;
use regex::RegexBuilder;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use vcore_core::path_guard::{resolve_contained_path, safe_delete_path};

use crate::{resolve_thread_workspace_root, AppError, AppState};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PathQuery {
    pub path: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteFileReq {
    pub path: String,
    pub content: String,
    pub revision: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MkdirReq {
    pub path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameReq {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchQuery {
    pub q: String,
    pub glob: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsEntryDto {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsSearchHit {
    pub path: String,
    pub line: usize,
    pub column: usize,
    pub preview: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsResolveDto {
    pub path: String,
    pub resolved: bool,
    pub matches: usize,
}

/// Resolve a path the chat UI was handed to a real workspace file.
///
/// Assistant prose often names a file by its bare basename ("wide-test.png")
/// while the file lives in a subfolder (`.vcore/generated/`). Opening that
/// name previewed a nonexistent root path and showed a broken image. When the
/// given path does not exist, fall back to a workspace file whose name
/// matches: the unique hit, or the shallowest path when several share a name.
/// True when the HTTP request arrived on loopback (`127.0.0.1` / `localhost` / `[::1]`) or
/// an in-process test (no `Host` header), so paired LAN/remote clients stay strictly sandboxed.
pub(crate) fn is_loopback_request(headers: &axum::http::HeaderMap) -> bool {
    let Some(host) = headers.get(axum::http::header::HOST).and_then(|v| v.to_str().ok()) else {
        return true;
    };
    let h = host.trim().to_ascii_lowercase();
    let bare = h
        .strip_prefix('[')
        .and_then(|s| s.split(']').next())
        .unwrap_or_else(|| h.split(':').next().unwrap_or(&h));
    matches!(bare, "127.0.0.1" | "localhost" | "::1")
}

/// Resolve a workspace-relative path first; for loopback desktop requests, also allow an
/// explicit local absolute path outside the workspace (e.g. `C:\Projects\Other\file.ts`)
/// for read-only preview, Reveal in File Explorer, and Open in OS default app.
pub(crate) fn resolve_desktop_view_path(
    root: &std::path::Path,
    raw: &str,
    allow_external: bool,
) -> Result<PathBuf, AppError> {
    if let Ok(p) = resolve_contained_path(root, raw) {
        return Ok(p);
    }
    if !allow_external {
        return resolve_contained_path(root, raw).map_err(|e| AppError::bad_request(e.to_string()));
    }
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.contains(['\0', '\r', '\n'])
        || trimmed.starts_with(r"\\")
        || trimmed.starts_with("//")
    {
        return Err(AppError::bad_request("Invalid file path"));
    }
    let normalized = trimmed.replace('\\', "/");
    let is_win_abs = normalized.as_bytes().get(1..3) == Some(b":/")
        && normalized.as_bytes()[0].is_ascii_alphabetic();
    let is_unix_abs = normalized.starts_with('/') && !normalized.starts_with("//");
    if !(is_win_abs || is_unix_abs) {
        return resolve_contained_path(root, raw).map_err(|e| AppError::bad_request(e.to_string()));
    }
    if normalized.split('/').any(|seg| seg == "..") {
        return Err(AppError::bad_request("Path traversal is not allowed"));
    }
    let candidate = PathBuf::from(trimmed);
    if !candidate.exists() {
        return Err(AppError::bad_request("Path does not exist"));
    }
    std::fs::canonicalize(&candidate).map_err(|e| AppError::bad_request(e.to_string()))
}

async fn fs_resolve(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    headers: axum::http::HeaderMap,
    Query(q): Query<PathQuery>,
) -> Result<Json<FsResolveDto>, AppError> {
    let original = q
        .path
        .unwrap_or_default()
        .trim()
        .replace('\\', "/");
    let original = original
        .trim_start_matches("./")
        .trim_start_matches('/')
        .to_string();
    if original.is_empty() {
        return Ok(Json(FsResolveDto {
            path: original,
            resolved: false,
            matches: 0,
        }));
    }
    // Live/remote workspaces resolve server-side; leave those paths untouched.
    if crate::live::linked(&state, &thread_id).await?
        || crate::live::remote_fs(&state, &thread_id).await?
    {
        return Ok(Json(FsResolveDto {
            path: original,
            resolved: true,
            matches: 1,
        }));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    if let Ok(target) = resolve_contained_path(&root, &original) {
        if target.is_file() {
            return Ok(Json(FsResolveDto {
                path: original,
                resolved: true,
                matches: 1,
            }));
        }
    }
    if is_loopback_request(&headers) {
        if let Ok(ext) = resolve_desktop_view_path(&root, &original, true) {
            if ext.is_file() {
                return Ok(Json(FsResolveDto {
                    path: original,
                    resolved: true,
                    matches: 1,
                }));
            }
        }
    }
    let basename = original.rsplit('/').next().unwrap_or("").to_string();
    if basename.is_empty() || basename == "." || basename == ".." {
        return Ok(Json(FsResolveDto {
            path: original,
            resolved: false,
            matches: 0,
        }));
    }
    let basename_lc = basename.to_lowercase();
    let root_for_walk = root.clone();
    let found = tokio::task::spawn_blocking(move || -> Vec<String> {
        let mut hits: Vec<String> = Vec::new();
        let walker = WalkBuilder::new(&root_for_walk)
            .hidden(false)
            .filter_entry(|e| {
                let name = e.file_name().to_string_lossy();
                name != ".git" && name != "node_modules" && name != "target"
            })
            .build();
        for ent in walker.flatten() {
            if !ent.file_type().is_some_and(|ft| ft.is_file()) {
                continue;
            }
            if ent.file_name().to_string_lossy().to_lowercase() != basename_lc {
                continue;
            }
            let rel = ent
                .path()
                .strip_prefix(&root_for_walk)
                .unwrap_or(ent.path())
                .to_string_lossy()
                .replace('\\', "/");
            if !hits.contains(&rel) {
                hits.push(rel);
            }
            if hits.len() >= 50 {
                break;
            }
        }
        hits
    })
    .await
    .map_err(|e| AppError::internal(e.to_string()))?;
    let count = found.len();
    if count == 0 {
        return Ok(Json(FsResolveDto {
            path: original,
            resolved: false,
            matches: 0,
        }));
    }
    let mut sorted = found;
    sorted.sort_by(|a, b| {
        a.matches('/')
            .count()
            .cmp(&b.matches('/').count())
            .then_with(|| a.len().cmp(&b.len()))
            .then_with(|| a.cmp(b))
    });
    Ok(Json(FsResolveDto {
        path: sorted.remove(0),
        resolved: true,
        matches: count,
    }))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/ai-cowork/threads/:id/fs/tree", get(fs_tree))
        .route("/api/ai-cowork/threads/:id/fs/read", get(fs_read))
        .route("/api/ai-cowork/threads/:id/fs/write", post(fs_write))
        .route("/api/ai-cowork/threads/:id/fs/mkdir", post(fs_mkdir))
        .route("/api/ai-cowork/threads/:id/fs/rename", post(fs_rename))
        .route("/api/ai-cowork/threads/:id/fs/delete", delete(fs_delete))
        .route("/api/ai-cowork/threads/:id/fs/search", get(fs_search))
        .route("/api/ai-cowork/threads/:id/fs/resolve", get(fs_resolve))
        .route("/api/ai-cowork/threads/:id/fm/find", get(fm_find))
        .route("/api/ai-cowork/threads/:id/fm/replace", post(fm_replace))
        .route(
            "/api/ai-cowork/threads/:id/fm/preview-token",
            get(fm_preview_token),
        )
        .route("/api/ai-cowork/fm/raw/:token/*path", get(fm_serve_raw))
}

async fn fs_tree(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Query(q): Query<PathQuery>,
) -> Result<Json<Value>, AppError> {
    if crate::live::remote_fs(&state, &thread_id).await? {
        let data = json!({"path":q.path.unwrap_or_default()});
        let result = crate::live::call(&state, &thread_id, "fm_list", data.clone())
            .await
            .map_err(|e| AppError::bad_request(e.to_string()))?;
        let mut entries = result;
        if let Some(rows) = entries.as_array_mut() {
            for row in rows {
                row["isDir"] = json!(row["type"] == "dir");
            }
        }
        return Ok(Json(
            json!({"root":"remote","path":data["path"],"entries":entries}),
        ));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let rel = q.path.unwrap_or_default();
    let target: PathBuf = if rel.trim().is_empty() {
        root.clone()
    } else {
        resolve_contained_path(&root, &rel).map_err(|e| AppError::bad_request(e.to_string()))?
    };

    let mut rd = tokio::fs::read_dir(&target)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    let mut entries = Vec::new();
    while let Ok(Some(ent)) = rd.next_entry().await {
        let name = ent.file_name().to_string_lossy().to_string();
        if name == ".git" || name == "node_modules" || name == "target" {
            continue;
        }
        let meta = ent.metadata().await.ok();
        let is_dir = meta.as_ref().is_some_and(|m| m.is_dir());
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let child_rel = if rel.trim().is_empty() {
            name.clone()
        } else {
            format!("{}/{}", rel.trim_end_matches('/'), name)
        };
        entries.push(FsEntryDto {
            name,
            path: child_rel,
            is_dir,
            size,
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    Ok(Json(json!({
        "root": root.to_string_lossy(),
        "path": rel,
        "entries": entries
    })))
}

async fn fs_read(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    headers: axum::http::HeaderMap,
    Query(q): Query<PathQuery>,
) -> Result<Json<Value>, AppError> {
    if crate::live::remote_fs(&state, &thread_id).await? {
        let path = q.path.unwrap_or_default();
        let bytes = crate::live::raw(&state, &thread_id, &path).await?;
        let binary = bytes.iter().take(4096).any(|&b| b == 0);
        return Ok(Json(
            json!({"path":path,"revision":crate::live::revision(&bytes),"size":bytes.len(),"isBinary":binary,"content":if binary{String::new()}else{String::from_utf8_lossy(&bytes).into_owned()}}),
        ));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let raw_rel = q.path.ok_or_else(|| AppError::bad_request("path required"))?;
    // Axum already decoded the URL. Preserve literal percent sequences in filenames.
    let rel = raw_rel;
    let target = resolve_desktop_view_path(&root, &rel, is_loopback_request(&headers))?;
    let bytes = tokio::fs::read(&target)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;

    let is_binary = bytes.iter().take(4096).any(|&b| b == 0);
    let content = if is_binary {
        String::new()
    } else {
        String::from_utf8_lossy(&bytes).to_string()
    };

    Ok(Json(json!({
        "path": rel,
        "revision":crate::live::revision(&bytes),
        "size": bytes.len(),
        "isBinary": is_binary,
        "content": content
    })))
}

async fn fs_write(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<WriteFileReq>,
) -> Result<Json<Value>, AppError> {
    if crate::live::remote_fs(&state, &thread_id).await? {
        return crate::live::call(
            &state,
            &thread_id,
            "write_file",
            json!({"path":req.path,"content":req.content,"revision":req.revision}),
        )
        .await
        .map(Json)
        .map_err(|e| AppError::bad_request(e.to_string()));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let target =
        resolve_contained_path(&root, &req.path).map_err(|e| AppError::bad_request(e.to_string()))?;
    if let Some(expected) = req.revision {
        let result=tokio::task::spawn_blocking(move || crate::live::conditional_write(&target,&expected,&req.content))
            .await.map_err(|e|AppError::internal(e.to_string()))?.map_err(|e|AppError::bad_request(e.to_string()))?;
        if let Some(reason)=result["denied"].as_str(){return Err(AppError::bad_request(reason.to_owned()));}
        return Ok(Json(result));
    }
    if let Some(parent) = target.parent() {
        let _ = tokio::fs::create_dir_all(parent).await;
    }
    tokio::fs::write(&target, req.content.as_bytes())
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(
        json!({ "ok": true, "path": req.path, "bytes": req.content.len() }),
    ))
}

async fn fs_mkdir(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<MkdirReq>,
) -> Result<Json<Value>, AppError> {
    if crate::live::remote_fs(&state, &thread_id).await? {
        let data = json!({"path":req.path});
        let result = crate::live::call(&state, &thread_id, "mkdir", data.clone())
            .await
            .map_err(|e| AppError::bad_request(e.to_string()))?;
        return Ok(Json(result));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let target =
        resolve_contained_path(&root, &req.path).map_err(|e| AppError::bad_request(e.to_string()))?;
    tokio::fs::create_dir_all(&target)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(json!({ "ok": true, "path": req.path })))
}

async fn fs_rename(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<RenameReq>,
) -> Result<Json<Value>, AppError> {
    if crate::live::remote_fs(&state, &thread_id).await? {
        let data = json!({"from":req.from,"to":req.to});
        let result = crate::live::call(&state, &thread_id, "move_file", data.clone())
            .await
            .map_err(|e| AppError::bad_request(e.to_string()))?;
        return Ok(Json(result));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let src = resolve_contained_path(&root, &req.from).map_err(|e| AppError::bad_request(e.to_string()))?;
    let dst = resolve_contained_path(&root, &req.to).map_err(|e| AppError::bad_request(e.to_string()))?;
    tokio::fs::rename(&src, &dst)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn fs_delete(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Query(q): Query<PathQuery>,
) -> Result<Json<Value>, AppError> {
    if crate::live::remote_fs(&state, &thread_id).await? {
        let data = json!({"path":q.path});
        let result = crate::live::call(&state, &thread_id, "delete_file", data.clone())
            .await
            .map_err(|e| AppError::bad_request(e.to_string()))?;
        return Ok(Json(result));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let rel = q.path.ok_or_else(|| AppError::bad_request("path required"))?;
    if rel.trim().is_empty() || rel.trim() == "." {
        return Err(AppError::bad_request("cannot delete workspace root"));
    }
    let target = resolve_contained_path(&root, &rel).map_err(|e| AppError::bad_request(e.to_string()))?;
    safe_delete_path(&target).map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

fn sign_preview_payload(master_key: &[u8; 32], thread_id: &str, exp: i64) -> String {
    let mut h = Sha256::new();
    h.update(master_key);
    h.update(b":preview:");
    h.update(thread_id.as_bytes());
    h.update(b":");
    h.update(exp.to_string().as_bytes());
    hex::encode(h.finalize())
}

/// Mints a short-lived signed path token for sandboxed HTML previews (VCORE 62be7340 parity).
async fn fm_preview_token(State(state): State<AppState>, Path(thread_id): Path<String>) -> Json<Value> {
    let exp = Utc::now().timestamp() + 3600;
    let sig = sign_preview_payload(&state.master_key, &thread_id, exp);
    let token = format!("{thread_id}.{exp}.{sig}");
    Json(json!({ "token": token, "expiresAt": exp }))
}

fn guess_mime(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "pdf" => "application/pdf",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "flac" => "audio/flac",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        _ => "text/plain; charset=utf-8",
    }
}

pub(crate) fn verify_preview<'a>(state:&AppState, token:&'a str)->Result<&'a str,AppError>{
    let parts: Vec<&str> = token.splitn(3, '.').collect();
    if parts.len() != 3 {
        return Err(AppError::unauthorized("invalid preview token"));
    }
    let thread_id = parts[0];
    let exp: i64 = parts[1]
        .parse()
        .map_err(|_| AppError::unauthorized("invalid token exp"))?;
    if Utc::now().timestamp() > exp {
        return Err(AppError::unauthorized("preview token expired"));
    }
    let expected = sign_preview_payload(&state.master_key, thread_id, exp);
    if parts[2] != expected {
        return Err(AppError::unauthorized("invalid token signature"));
    }

    Ok(thread_id)
}

async fn fm_serve_raw(
    State(state): State<AppState>,
    Path((token, raw_rel)): Path<(String, String)>,
    headers: axum::http::HeaderMap,
) -> Result<Response, AppError> {
    let thread_id=verify_preview(&state,&token)?;
    let rel = raw_rel.trim_start_matches('/');
    if crate::live::linked(&state,thread_id).await?{
        return crate::transfer::stream(state,thread_id.to_string(),json!({"op":"live","path":rel}),headers,Some(guess_mime(rel))).await.map_err(|e|AppError::bad_request(e.to_string()));
    }
    let bytes = if crate::live::remote_fs(&state, thread_id).await? {
        crate::live::raw(&state, thread_id, rel).await?
    } else {
        let root = resolve_thread_workspace_root(&state, thread_id).await?;
        let target = resolve_desktop_view_path(&root, rel, is_loopback_request(&headers))?;
        tokio::fs::read(&target)
            .await
            .map_err(|e| AppError::bad_request(e.to_string()))?
    };
    let mime = guess_mime(rel);

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(bytes))
        .map_err(|e| AppError::internal(e.to_string()))
}

async fn fs_search(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Query(q): Query<SearchQuery>,
) -> Result<Json<Vec<FsSearchHit>>, AppError> {
    let query = q.q.trim().to_string();
    if query.is_empty() {
        return Ok(Json(Vec::new()));
    }
    if crate::live::linked(&state, &thread_id).await? {
        let data = crate::live::call(
            &state,
            &thread_id,
            "grep",
            json!({"pattern":format!("(?i){}",regex::escape(&query))}),
        )
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
        let mut rows = Vec::new();
        for hit in data["matches"].as_array().into_iter().flatten() {
            let path = hit["path"].as_str().unwrap_or("");
            if q.glob.as_ref().is_some_and(|g| !path.contains(g)) {
                continue;
            }
            let text = hit["text"].as_str().unwrap_or("");
            rows.push(FsSearchHit {
                path: path.into(),
                preview: text.into(),
                line: hit["line"].as_u64().unwrap_or(1) as usize,
                column: text.to_lowercase().find(&query.to_lowercase()).unwrap_or(0) + 1,
            })
        }
        return Ok(Json(rows));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let glob_filter = q.glob.clone();

    let hits = tokio::task::spawn_blocking(move || -> anyhow::Result<Vec<FsSearchHit>> {
        let re = RegexBuilder::new(&regex::escape(&query))
            .case_insensitive(true)
            .build()?;
        let mut results = Vec::new();
        let walker = WalkBuilder::new(&root)
            .hidden(false)
            .filter_entry(|e| {
                let name = e.file_name().to_string_lossy();
                name != ".git" && name != "node_modules" && name != "target"
            })
            .build();

        for ent in walker.flatten() {
            if !ent.file_type().is_some_and(|ft| ft.is_file()) {
                continue;
            }
            let rel = ent
                .path()
                .strip_prefix(&root)
                .unwrap_or(ent.path())
                .to_string_lossy()
                .replace('\\', "/");
            if let Some(ref g) = glob_filter {
                if !g.trim().is_empty() && !rel.contains(g.trim()) {
                    continue;
                }
            }
            let Ok(text) = std::fs::read_to_string(ent.path()) else {
                continue;
            };
            for (idx, line) in text.lines().enumerate() {
                if let Some(m) = re.find(line) {
                    results.push(FsSearchHit {
                        path: rel.clone(),
                        line: idx + 1,
                        column: m.start() + 1,
                        preview: line.chars().take(160).collect(),
                    });
                    if results.len() >= 200 {
                        return Ok(results);
                    }
                }
            }
        }
        Ok(results)
    })
    .await
    .map_err(|e| AppError::internal(e.to_string()))?
    .map_err(|e| AppError::bad_request(e.to_string()))?;

    Ok(Json(hits))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FmFindQuery {
    q: Option<String>,
    regex: Option<String>,
    case_sensitive: Option<String>,
    whole_word: Option<String>,
    include: Option<String>,
    exclude: Option<String>,
    respect_ignore: Option<String>,
    limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FmReplaceReq {
    query: String,
    #[serde(default)]
    replace: String,
    #[serde(default)]
    regex: bool,
    #[serde(default)]
    case_sensitive: bool,
    #[serde(default)]
    whole_word: bool,
    #[serde(default)]
    preserve_case: bool,
    include: Option<String>,
    exclude: Option<String>,
    #[serde(default = "default_true_bool")]
    respect_ignore: bool,
    paths: Option<Vec<String>>,
    path: Option<String>,
    line: Option<usize>,
}

fn default_true_bool() -> bool {
    true
}

fn build_search_regex(
    query: &str,
    is_regex: bool,
    whole_word: bool,
    case_sensitive: bool,
) -> Result<regex::Regex, String> {
    let mut pattern = if is_regex {
        query.to_string()
    } else {
        regex::escape(query)
    };
    if whole_word {
        pattern = format!(r"\b(?:{pattern})\b");
    }
    regex::RegexBuilder::new(&pattern)
        .case_insensitive(!case_sensitive)
        .build()
        .map_err(|e| format!("Invalid regex pattern: {e}"))
}

fn build_walk_overrides(
    root: &std::path::Path,
    include: Option<&str>,
    exclude: Option<&str>,
) -> Result<Option<ignore::overrides::Override>, String> {
    let inc: Vec<String> = include
        .unwrap_or("")
        .split(',')
        .map(|s| s.trim().replace('\\', "/"))
        .filter(|s| !s.is_empty())
        .collect();
    let exc: Vec<String> = exclude
        .unwrap_or("")
        .split(',')
        .map(|s| s.trim().replace('\\', "/"))
        .filter(|s| !s.is_empty())
        .collect();
    if inc.is_empty() && exc.is_empty() {
        return Ok(None);
    }
    let mut ob = ignore::overrides::OverrideBuilder::new(root);
    for g in inc {
        ob.add(&g)
            .map_err(|e| format!("Invalid include glob '{g}': {e}"))?;
    }
    for g in exc {
        let neg = if g.starts_with('!') { g } else { format!("!{g}") };
        ob.add(&neg).map_err(|e| format!("Invalid exclude glob: {e}"))?;
    }
    ob.build()
        .map(Some)
        .map_err(|e| format!("Invalid glob filter: {e}"))
}

fn apply_preserve_case(value: &str, matched: &str) -> String {
    if value.is_empty() || matched.is_empty() {
        return value.to_string();
    }
    let upper = matched.to_uppercase();
    let lower = matched.to_lowercase();
    if matched == upper && matched != lower {
        return value.to_uppercase();
    }
    if matched == lower && matched != upper {
        return value.to_lowercase();
    }
    if matched.chars().next().is_some_and(|c| c.is_uppercase()) {
        // Title case each word
        let mut out = String::with_capacity(value.len());
        let mut new_word = true;
        for ch in value.chars() {
            if ch.is_alphanumeric() {
                if new_word {
                    for uc in ch.to_uppercase() {
                        out.push(uc);
                    }
                    new_word = false;
                } else {
                    out.push(ch);
                }
            } else {
                out.push(ch);
                new_word = true;
            }
        }
        return out;
    }
    value.to_string()
}

fn expand_replacement(template: &str, caps: &regex::Captures<'_>, preserve_case: bool) -> String {
    let matched = caps.get(0).map(|m| m.as_str()).unwrap_or("");
    let bytes = template.as_bytes();
    let mut out = String::with_capacity(template.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'$' && i + 1 < bytes.len() {
            let next = bytes[i + 1];
            if next == b'$' {
                out.push('$');
                i += 2;
                continue;
            } else if next == b'&' {
                out.push_str(matched);
                i += 2;
                continue;
            } else if next.is_ascii_digit() {
                let mut end = i + 2;
                if end < bytes.len() && bytes[end].is_ascii_digit() {
                    end += 1;
                }
                if let Ok(idx) = template[i + 1..end].parse::<usize>() {
                    if idx == 0 {
                        out.push_str(matched);
                    } else if let Some(g) = caps.get(idx) {
                        out.push_str(g.as_str());
                    }
                    i = end;
                    continue;
                }
            }
        }
        if let Some(ch) = template[i..].chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }
    if preserve_case {
        apply_preserve_case(&out, matched)
    } else {
        out
    }
}

async fn fm_find(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Query(q): Query<FmFindQuery>,
) -> Result<Json<Value>, AppError> {
    let query = q.q.unwrap_or_default().trim().to_string();
    if query.is_empty() {
        return Ok(Json(
            json!({ "query": "", "total": 0, "truncated": false, "groups": [] }),
        ));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let is_regex = q.regex.as_deref() == Some("true");
    let case_sensitive = q.case_sensitive.as_deref() == Some("true");
    let whole_word = q.whole_word.as_deref() == Some("true");
    let respect_ignore = q.respect_ignore.as_deref() != Some("false");
    let cap = q.limit.unwrap_or(500).clamp(1, 2000);
    let include = q.include.clone();
    let exclude = q.exclude.clone();

    let re =
        build_search_regex(&query, is_regex, whole_word, case_sensitive).map_err(AppError::bad_request)?;
    if crate::live::linked(&state, &thread_id).await? {
        let pattern = if case_sensitive {
            re.as_str().to_string()
        } else {
            format!("(?i){}", re.as_str())
        };
        let data = crate::live::call(&state, &thread_id, "grep", json!({"pattern":pattern}))
            .await
            .map_err(|e| AppError::bad_request(e.to_string()))?;
        let mut groups = std::collections::BTreeMap::<String, Vec<Value>>::new();
        let mut count = 0;
        for hit in data["matches"].as_array().into_iter().flatten().take(cap) {
            let path = hit["path"].as_str().unwrap_or("");
            groups
                .entry(path.to_owned())
                .or_default()
                .push(json!({"lineNumber":hit["line"],"line":hit["text"]}));
            count += 1;
        }
        let rows = groups
            .into_iter()
            .map(|(path, matches)| json!({"name":path.rsplit('/').next(),"path":path,"matches":matches}))
            .collect::<Vec<_>>();
        return Ok(Json(
            json!({"query":query,"groups":rows,"total":count,"truncated":count>=cap||data["truncated"]==true}),
        ));
    }
    if crate::live::remote_fs(&state, &thread_id).await? {
        return Err(AppError::bad_request(
            "Use grep from remote chat for this connection",
        ));
    }
    let query_ret = query.clone();

    let (groups, total, truncated) =
        tokio::task::spawn_blocking(move || -> Result<(Vec<Value>, usize, bool), String> {
            let mut wb = ignore::WalkBuilder::new(&root);
            wb.hidden(false)
                .git_ignore(respect_ignore)
                .git_global(respect_ignore)
                .git_exclude(respect_ignore)
                .ignore(respect_ignore)
                .filter_entry(|e| {
                    let name = e.file_name().to_string_lossy();
                    name != ".git"
                });
            if let Some(ov) = build_walk_overrides(&root, include.as_deref(), exclude.as_deref())? {
                wb.overrides(ov);
            }

            let mut total = 0usize;
            let mut truncated = false;
            let mut group_order: Vec<String> = Vec::new();
            let mut group_map: std::collections::HashMap<String, Vec<Value>> =
                std::collections::HashMap::new();

            for ent in wb.build().flatten() {
                if !ent.file_type().is_some_and(|ft| ft.is_file()) {
                    continue;
                }
                if ent.metadata().map(|m| m.len() > 4 * 1024 * 1024).unwrap_or(false) {
                    continue;
                }
                let Ok(bytes) = std::fs::read(ent.path()) else {
                    continue;
                };
                // Skip binary files (NUL byte in first 8 KB)
                if bytes.iter().take(8192).any(|&b| b == 0) {
                    continue;
                }
                let Ok(text) = std::str::from_utf8(&bytes) else {
                    continue;
                };
                let rel = ent
                    .path()
                    .strip_prefix(&root)
                    .unwrap_or(ent.path())
                    .to_string_lossy()
                    .replace('\\', "/");

                for (idx, line) in text.lines().enumerate() {
                    if re.is_match(line) {
                        let entry = group_map.entry(rel.clone()).or_insert_with(|| {
                            group_order.push(rel.clone());
                            Vec::new()
                        });
                        entry.push(json!({
                            "lineNumber": idx + 1,
                            "line": line.chars().take(400).collect::<String>(),
                        }));
                        total += 1;
                        if total >= cap {
                            truncated = true;
                            break;
                        }
                    }
                }
                if truncated {
                    break;
                }
            }

            let groups = group_order
                .into_iter()
                .filter_map(|rel| {
                    let matches = group_map.remove(&rel)?;
                    let name = rel.rsplit('/').next().unwrap_or(&rel).to_string();
                    Some(json!({
                        "path": rel,
                        "name": name,
                        "matches": matches,
                    }))
                })
                .collect();

            Ok((groups, total, truncated))
        })
        .await
        .map_err(|e| AppError::internal(e.to_string()))?
        .map_err(AppError::bad_request)?;

    Ok(Json(json!({
        "query": query_ret,
        "total": total,
        "truncated": truncated,
        "groups": groups,
    })))
}

async fn fm_replace(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<FmReplaceReq>,
) -> Result<Json<Value>, AppError> {
    if crate::live::remote_fs(&state, &thread_id).await? {
        return Err(AppError::bad_request("Use individual edits for live files"));
    }
    let query = req.query.trim().to_string();
    if query.is_empty() {
        return Err(AppError::bad_request("query is required."));
    }
    let root = resolve_thread_workspace_root(&state, &thread_id).await?;
    let re = build_search_regex(&query, req.regex, req.whole_word, req.case_sensitive)
        .map_err(AppError::bad_request)?;
    let replace_tpl = req.replace.clone();
    let preserve_case = req.preserve_case;

    let (files_changed, replacements, errors) =
        tokio::task::spawn_blocking(move || -> Result<(usize, usize, Vec<Value>), String> {
            const MAX_FILE_BYTES: u64 = 5 * 1024 * 1024;
            let mut target_files: Vec<String> = Vec::new();

            if let Some(ref single) = req.path {
                target_files.push(single.replace('\\', "/"));
            } else if let Some(ref scoped) = req.paths {
                for p in scoped {
                    let n = p.replace('\\', "/");
                    if !n.is_empty() && !target_files.contains(&n) {
                        target_files.push(n);
                    }
                }
            } else {
                let mut wb = ignore::WalkBuilder::new(&root);
                wb.hidden(false)
                    .git_ignore(req.respect_ignore)
                    .git_global(req.respect_ignore)
                    .git_exclude(req.respect_ignore)
                    .ignore(req.respect_ignore)
                    .filter_entry(|e| e.file_name().to_string_lossy() != ".git");
                if let Some(ov) = build_walk_overrides(&root, req.include.as_deref(), req.exclude.as_deref())?
                {
                    wb.overrides(ov);
                }
                for ent in wb.build().flatten() {
                    if !ent.file_type().is_some_and(|ft| ft.is_file()) {
                        continue;
                    }
                    if ent.metadata().map(|m| m.len() > MAX_FILE_BYTES).unwrap_or(false) {
                        continue;
                    }
                    let Ok(bytes) = std::fs::read(ent.path()) else {
                        continue;
                    };
                    if bytes.iter().take(8192).any(|&b| b == 0) {
                        continue;
                    }
                    let Ok(text) = std::str::from_utf8(&bytes) else {
                        continue;
                    };
                    if re.is_match(text) {
                        let rel = ent
                            .path()
                            .strip_prefix(&root)
                            .unwrap_or(ent.path())
                            .to_string_lossy()
                            .replace('\\', "/");
                        target_files.push(rel);
                    }
                }
            }

            let mut files_changed = 0usize;
            let mut replacements = 0usize;
            let mut errors: Vec<Value> = Vec::new();

            for rel in target_files {
                let abs = match resolve_contained_path(&root, &rel) {
                    Ok(p) => p,
                    Err(e) => {
                        errors.push(json!({ "path": rel, "error": e.to_string() }));
                        continue;
                    }
                };
                let meta = match std::fs::metadata(&abs) {
                    Ok(m) => m,
                    Err(e) => {
                        errors.push(json!({ "path": rel, "error": e.to_string() }));
                        continue;
                    }
                };
                if meta.len() > MAX_FILE_BYTES {
                    errors.push(
                        json!({ "path": rel, "error": "File is larger than the replace limit (5 MB)." }),
                    );
                    continue;
                }
                let text = match std::fs::read_to_string(&abs) {
                    Ok(t) => t,
                    Err(e) => {
                        errors.push(json!({ "path": rel, "error": e.to_string() }));
                        continue;
                    }
                };

                let (next_text, count) = if let Some(line_no) = req.line {
                    // Per-match: replace the FIRST match on that 1-based line only.
                    let idx = line_no.saturating_sub(1);
                    let mut lines: Vec<String> = text.split('\n').map(ToString::to_string).collect();
                    if idx >= lines.len() {
                        errors.push(json!({ "path": rel, "error": "Line is out of range." }));
                        continue;
                    }
                    let target = &lines[idx];
                    if let Some(caps) = re.captures(target) {
                        let m = caps.get(0).unwrap();
                        let rep = expand_replacement(&replace_tpl, &caps, preserve_case);
                        let mut updated = String::with_capacity(target.len() + rep.len());
                        updated.push_str(&target[..m.start()]);
                        updated.push_str(&rep);
                        updated.push_str(&target[m.end()..]);
                        lines[idx] = updated;
                        (lines.join("\n"), 1usize)
                    } else {
                        (text.clone(), 0usize)
                    }
                } else {
                    let mut count = 0usize;
                    let replaced = re.replace_all(&text, |caps: &regex::Captures<'_>| {
                        count += 1;
                        expand_replacement(&replace_tpl, caps, preserve_case)
                    });
                    (replaced.into_owned(), count)
                };

                if count > 0 && next_text != text {
                    if let Err(e) = std::fs::write(&abs, next_text) {
                        errors.push(json!({ "path": rel, "error": e.to_string() }));
                        continue;
                    }
                    files_changed += 1;
                    replacements += count;
                }
            }

            Ok((files_changed, replacements, errors))
        })
        .await
        .map_err(|e| AppError::internal(e.to_string()))?
        .map_err(AppError::bad_request)?;

    Ok(Json(json!({
        "filesChanged": files_changed,
        "replacements": replacements,
        "errors": errors,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    #[tokio::test]
    async fn resolve_maps_bare_basename_to_subfolder_file() {
        let db = vcore_db::DbPool::open_in_memory().await.unwrap();
        let mut cfg = vcore_core::AppConfig::from_env();
        let data_dir = std::env::temp_dir().join(format!(
            "vcore-fs-resolve-{}",
            vcore_core::new_uuid_v7()
        ));
        cfg.data_dir = data_dir.clone();
        cfg.db_path = data_dir.join("cowork.db");
        let state = crate::AppState::new(db.clone(), cfg);
        let thread_id = vcore_core::new_uuid_v7();
        let now = Utc::now().to_rfc3339();
        sqlx::query(
            "INSERT INTO cowork_threads (id, type, title, owner_id, workspace_type, created_at, updated_at) \
             SELECT ?, 'ai', 'resolve test', id, 'private', ?, ? FROM users LIMIT 1",
        )
        .bind(&thread_id)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
        let ws = data_dir.join("workspaces").join("threads").join(&thread_id);
        std::fs::create_dir_all(ws.join(".vcore").join("generated")).unwrap();
        std::fs::write(
            ws.join(".vcore").join("generated").join("wide-test-fhd.png"),
            b"\x89PNG",
        )
        .unwrap();
        std::fs::write(ws.join("notes.txt"), b"hi").unwrap();

        let app = crate::build_router(state);
        let get = |path: String| {
            let app = app.clone();
            async move {
                let res = app
                    .oneshot(Request::builder().uri(path).body(Body::empty()).unwrap())
                    .await
                    .unwrap();
                let status = res.status().as_u16();
                let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
                (
                    status,
                    serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null),
                )
            }
        };

        let (status, body) = get(format!(
            "/api/ai-cowork/threads/{thread_id}/fs/resolve?path=wide-test-fhd.png"
        ))
        .await;
        assert_eq!(status, 200, "{body}");
        assert_eq!(body["path"], ".vcore/generated/wide-test-fhd.png");
        assert_eq!(body["resolved"], true);

        let (_, body) = get(format!(
            "/api/ai-cowork/threads/{thread_id}/fs/resolve?path=notes.txt"
        ))
        .await;
        assert_eq!(body["path"], "notes.txt");
        assert_eq!(body["resolved"], true);

        let (_, body) = get(format!(
            "/api/ai-cowork/threads/{thread_id}/fs/resolve?path=missing.png"
        ))
        .await;
        assert_eq!(body["path"], "missing.png");
        assert_eq!(body["resolved"], false);
    }
}
