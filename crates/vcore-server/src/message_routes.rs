//! Message-level actions parity with VCORE Cowork web:
//! reply (persisted on `post_message` / `run_agent`), forward (snapshot copy
//! into other conversations), fork (new thread with history up to a message)
//! and undo (cut a thread's tail and hand the message back to the composer).

use axum::{
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::{get, patch, post},
    Json, Router,
};
use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::FromRow;
use std::collections::{HashMap, HashSet};
use vcore_core::{new_uuid_v7, ThreadDto};

use crate::{resolve_request_user, AppError, AppState, MessageDto};

const MAX_FORWARD_MESSAGES: usize = 50;
const MAX_FORWARD_DESTINATIONS: usize = 20;
const FORWARD_EXCERPT_MAX_CHARS: usize = 1_000;
/// WhatsApp parity windows (matching VCORE Cowork `cowork-message-policy.ts`).
const MESSAGE_EDIT_WINDOW_SECS: i64 = 15 * 60;
const MESSAGE_DELETE_WINDOW_SECS: i64 = 60 * 60 * 60;
pub(crate) const DELETED_MESSAGE_PLACEHOLDER: &str = "This message was deleted.";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/ai-cowork/threads/:id/messages/forward",
            post(forward_messages),
        )
        .route(
            "/api/ai-cowork/threads/:id/messages/delete",
            post(delete_messages_batch),
        )
        .route(
            "/api/ai-cowork/threads/:id/messages/:message_id",
            patch(edit_message).delete(delete_message),
        )
        .route(
            "/api/ai-cowork/threads/:id/messages/:message_id/undo",
            post(undo_message),
        )
        .route(
            "/api/ai-cowork/threads/:id/messages/:message_id/undo/preview",
            get(undo_preview),
        )
        .route("/api/ai-cowork/threads/:id/redo", post(redo_message))
        .route("/api/ai-cowork/threads/:id/redo/status", get(redo_status))
        .route("/api/ai-cowork/threads/:id/redo/dismiss", post(dismiss_redo))
        .route("/api/ai-cowork/threads/:id/fork", post(fork_thread))
        .route("/api/ai-cowork/threads/:id/clear", post(clear_thread_messages))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditMessageReq {
    pub content: String,
}

fn can_edit_thread_type(thread_type: &str) -> bool {
    matches!(thread_type, "direct" | "team" | "ai" | "space")
}

fn can_delete_thread_type(thread_type: &str) -> bool {
    matches!(thread_type, "direct" | "team" | "space")
}

fn can_delete_for_me_thread_type(thread_type: &str) -> bool {
    matches!(thread_type, "direct" | "team" | "ai" | "space")
}

fn within_window(created_at: &str, window_secs: i64, now: DateTime<Utc>) -> bool {
    let Ok(parsed) = DateTime::parse_from_rfc3339(created_at) else {
        return false;
    };
    now.signed_duration_since(parsed.with_timezone(&Utc)).num_seconds() <= window_secs
}

fn is_own_user_message(
    sender_type: &str,
    sender_id: Option<&str>,
    metadata_json: Option<&str>,
    caller_id: Option<&str>,
) -> bool {
    if sender_type != "user" {
        return false;
    }
    let is_team_peer = metadata_json
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .and_then(|v| v.get("teamPeer").and_then(Value::as_bool))
        .unwrap_or(false);
    if is_team_peer {
        return false;
    }
    match (sender_id, caller_id) {
        (Some(sid), Some(cid)) => sid == cid,
        (None, _) => true,
        (Some(_), None) => false,
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardReq {
    #[serde(default)]
    pub thread_ids: Vec<String>,
    #[serde(default)]
    pub message_ids: Vec<String>,
    pub comment: Option<String>,
    pub sender_name: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForkReq {
    pub message_id: Option<String>,
}

fn dedupe(ids: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in ids {
        let id = raw.trim();
        if id.is_empty() {
            continue;
        }
        if seen.insert(id.to_string()) {
            out.push(id.to_string());
        }
    }
    out
}

fn collapse_ws(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Collapse a message body into a single-line excerpt, capped at `max_chars`.
pub(crate) fn quote_excerpt(content: &str, max_chars: usize) -> String {
    let text = collapse_ws(content);
    if text.chars().count() <= max_chars {
        return text;
    }
    let mut out: String = text.chars().take(max_chars).collect();
    out = out.trim_end().to_string();
    out.push_str("...");
    out
}

/// Build the `forwarded_from_json` snapshot for a forwarded copy. A message
/// that was itself forwarded carries its ORIGIN forward (the chain) and bumps
/// `forwardCount`, matching VCORE Cowork (WhatsApp "Forwarded many times").
#[allow(clippy::too_many_arguments)]
pub(crate) fn build_forward_snapshot(
    origin: Option<&Value>,
    sender_name: &str,
    sender_type: &str,
    content: &str,
    source_thread_id: &str,
    source_thread_title: Option<&str>,
    source_message_id: &str,
    source_created_at: &str,
) -> Value {
    let origin_str = |key: &str| -> Option<String> {
        origin
            .and_then(|o| o.get(key))
            .and_then(|v| v.as_str())
            .map(str::to_string)
    };
    let prev_count = origin
        .and_then(|o| o.get("forwardCount"))
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    json!({
        "senderName": sender_name,
        "senderType": sender_type,
        "excerpt": quote_excerpt(content, FORWARD_EXCERPT_MAX_CHARS),
        "fromThreadId": origin_str("fromThreadId").unwrap_or_else(|| source_thread_id.to_string()),
        "fromThreadTitle": origin_str("fromThreadTitle")
            .or_else(|| source_thread_title.map(str::to_string)),
        "originalId": origin_str("originalId").unwrap_or_else(|| source_message_id.to_string()),
        "originalAt": origin_str("originalAt").unwrap_or_else(|| source_created_at.to_string()),
        "forwardCount": prev_count + 1,
    })
}

async fn forward_messages(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<ForwardReq>,
) -> Result<Json<Value>, AppError> {
    let dest_ids: Vec<String> = dedupe(&req.thread_ids)
        .into_iter()
        .filter(|id| id != &thread_id)
        .collect();
    if dest_ids.is_empty() {
        return Err(AppError::bad_request(
            "Select at least one conversation to forward to.",
        ));
    }
    if dest_ids.len() > MAX_FORWARD_DESTINATIONS {
        return Err(AppError::bad_request(format!(
            "You can forward to up to {MAX_FORWARD_DESTINATIONS} conversations at a time."
        )));
    }
    let src_ids = dedupe(&req.message_ids);
    if src_ids.is_empty() {
        return Err(AppError::bad_request("Select at least one message to forward."));
    }
    if src_ids.len() > MAX_FORWARD_MESSAGES {
        return Err(AppError::bad_request(format!(
            "You can forward up to {MAX_FORWARD_MESSAGES} messages at a time."
        )));
    }

    let src_thread: Option<(String,)> =
        sqlx::query_as("SELECT title FROM cowork_threads WHERE id = ?")
            .bind(&thread_id)
            .fetch_optional(state.db.pool())
            .await?;
    let Some((src_title,)) = src_thread else {
        return Err(AppError::not_found("Thread not found."));
    };

    struct SrcRow {
        content: String,
        snapshot: Value,
    }

    let mut sources: Vec<SrcRow> = Vec::with_capacity(src_ids.len());
    for mid in &src_ids {
        let row: Option<(
            String,
            String,
            String,
            String,
            Option<String>,
            String,
        )> = sqlx::query_as(
            "SELECT thread_id, sender_type, sender_name, content, forwarded_from_json, created_at \
             FROM cowork_transcript WHERE id = ? AND deleted_at IS NULL",
        )
        .bind(mid)
        .fetch_optional(state.db.pool())
        .await?;
        let Some((row_thread, sender_type, sender_name, content, ff, created_at)) = row else {
            return Err(AppError::not_found(
                "One of the selected messages was not found in this conversation.",
            ));
        };
        if row_thread != thread_id {
            return Err(AppError::not_found(
                "One of the selected messages was not found in this conversation.",
            ));
        }
        if sender_type == "system" {
            return Err(AppError::bad_request(
                "One of the selected messages carries no content that can be forwarded.",
            ));
        }
        let origin: Option<Value> = ff.and_then(|s| serde_json::from_str(&s).ok());
        let snapshot = build_forward_snapshot(
            origin.as_ref(),
            &sender_name,
            &sender_type,
            &content,
            &thread_id,
            Some(&src_title),
            mid,
            &created_at,
        );
        sources.push(SrcRow { content, snapshot });
    }

    // Validate every destination before writing anything, so a bad destination
    // in the middle of the list cannot leave a half-done forward behind.
    for did in &dest_ids {
        let row: Option<(String,)> = sqlx::query_as("SELECT id FROM cowork_threads WHERE id = ?")
            .bind(did)
            .fetch_optional(state.db.pool())
            .await?;
        if row.is_none() {
            return Err(AppError::not_found(
                "One of the destination conversations was not found.",
            ));
        }
    }

    let comment = req.comment.unwrap_or_default().trim().to_string();
    // A batch has no single body to caption, so a stray comment is dropped.
    let caption = if sources.len() == 1 { comment } else { String::new() };
    let sender_name = req
        .sender_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("User")
        .to_string();

    let base = Utc::now();
    let mut tx = state.db.pool().begin().await?;
    let mut created: Vec<Value> = Vec::new();
    let mut seq: i64 = 0;
    for did in &dest_ids {
        for src in &sources {
            seq += 1;
            let now = (base + Duration::microseconds(seq)).to_rfc3339();
            let id = new_uuid_v7();
            let body = if caption.is_empty() {
                src.content.clone()
            } else {
                caption.clone()
            };
            let snapshot_str = src.snapshot.to_string();
            sqlx::query(
                "INSERT INTO cowork_messages \
                 (id, thread_id, sender_type, sender_id, sender_name, content, forwarded_from_json, status, created_at) \
                 VALUES (?, ?, 'user', NULL, ?, ?, ?, 'sent', ?)",
            )
            .bind(&id)
            .bind(did)
            .bind(&sender_name)
            .bind(&body)
            .bind(&snapshot_str)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
            created.push(json!({ "threadId": did, "id": id }));
        }
        let stamp = (base + Duration::microseconds(seq)).to_rfc3339();
        sqlx::query("UPDATE cowork_threads SET last_message_at = ?, updated_at = ? WHERE id = ?")
            .bind(&stamp)
            .bind(&stamp)
            .bind(did)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;

    Ok(Json(json!({
        "ok": true,
        "count": dest_ids.len(),
        "messageCount": sources.len(),
        "created": created,
    })))
}

#[derive(Debug, FromRow)]
struct ForkMessageRow {
    id: String,
    sender_type: String,
    sender_id: Option<String>,
    sender_name: String,
    content: String,
    content_type: String,
    attachments_json: Option<String>,
    tool_calls_json: Option<String>,
    metadata_json: Option<String>,
    usage_json: Option<String>,
    reply_to_id: Option<String>,
    forwarded_from_json: Option<String>,
    created_at: String,
    edited_at: Option<String>,
}

async fn fork_thread(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
    Json(req): Json<ForkReq>,
) -> Result<Json<ThreadDto>, AppError> {
    let message_id = req.message_id.unwrap_or_default().trim().to_string();
    if message_id.is_empty() {
        return Err(AppError::bad_request("messageId is required."));
    }

    let src: Option<(
        String,
        String,
        String,
        String,
        Option<String>,
        String,
    )> = sqlx::query_as(
        "SELECT type, title, owner_id, workspace_type, workspace_key, settings_json \
         FROM cowork_threads WHERE id = ?",
    )
    .bind(&thread_id)
    .fetch_optional(state.db.pool())
    .await?;
    let Some((thread_type, title, owner_id, workspace_type, workspace_key, settings_raw)) = src
    else {
        return Err(AppError::not_found("Thread not found."));
    };

    let rows: Vec<ForkMessageRow> = sqlx::query_as(
        "SELECT id, sender_type, sender_id, sender_name, content, content_type, \
                attachments_json, tool_calls_json, metadata_json, usage_json, reply_to_id, \
                forwarded_from_json, created_at, edited_at \
         FROM cowork_transcript \
         WHERE thread_id = ? AND deleted_at IS NULL \
         ORDER BY created_at ASC, rowid ASC",
    )
    .bind(&thread_id)
    .fetch_all(state.db.pool())
    .await?;
    let target_idx = rows
        .iter()
        .position(|r| r.id == message_id)
        .ok_or_else(|| AppError::not_found("Message not found in this thread."))?;
    let history = &rows[..=target_idx];

    let now = Utc::now().to_rfc3339();
    let fork_title = match title.trim() {
        "" | "New AI chat" | "New Chat" => "Forked chat".to_string(),
        other => format!("Fork of {other}"),
    };
    let mut settings: Value = serde_json::from_str(&settings_raw).unwrap_or_else(|_| json!({}));
    if let Some(obj) = settings.as_object_mut() {
        obj.remove("verificationAttempts");
        obj.remove("alwaysAllowedTools");
        obj.insert("forkedFrom".to_string(), json!(thread_id));
    }

    let new_id = new_uuid_v7();
    let last = history.last();
    let last_created = last.map(|m| m.created_at.clone()).unwrap_or_else(|| now.clone());
    let last_sender = last.map(|m| m.sender_name.clone());
    let last_preview = last.map(|m| m.content.clone());

    let mut tx = state.db.pool().begin().await?;
    sqlx::query(
        "INSERT INTO cowork_threads \
         (id, type, title, owner_id, workspace_type, workspace_key, settings_json, last_message_at, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&new_id)
    .bind(&thread_type)
    .bind(&fork_title)
    .bind(&owner_id)
    .bind(&workspace_type)
    .bind(&workspace_key)
    .bind(settings.to_string())
    .bind(&last_created)
    .bind(&now)
    .bind(&now)
    .execute(&mut *tx)
    .await?;

    let mut id_map: HashMap<&str, String> = HashMap::new();
    for m in history {
        id_map.insert(m.id.as_str(), new_uuid_v7());
    }
    for m in history {
        let new_msg_id = id_map.get(m.id.as_str()).cloned().unwrap_or_else(new_uuid_v7);
        let reply = m
            .reply_to_id
            .as_deref()
            .and_then(|rid| id_map.get(rid).cloned());
        sqlx::query(
            "INSERT INTO cowork_messages \
             (id, thread_id, sender_type, sender_id, sender_name, content, content_type, \
              attachments_json, tool_calls_json, metadata_json, usage_json, reply_to_id, \
              forwarded_from_json, status, created_at, edited_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sent', ?, ?)",
        )
        .bind(&new_msg_id)
        .bind(&new_id)
        .bind(&m.sender_type)
        .bind(&m.sender_id)
        .bind(&m.sender_name)
        .bind(&m.content)
        .bind(&m.content_type)
        .bind(&m.attachments_json)
        .bind(&m.tool_calls_json)
        .bind(&m.metadata_json)
        .bind(&m.usage_json)
        .bind(&reply)
        .bind(&m.forwarded_from_json)
        .bind(&m.created_at)
        .bind(&m.edited_at)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;

    Ok(Json(ThreadDto {
        id: new_id,
        thread_type,
        title: fork_title,
        workspace_type,
        workspace_key,
        settings_json: settings,
        last_message_at: Some(last_created),
        last_message_sender: last_sender,
        last_message_preview: last_preview,
        created_at: now,
        peer_user_id: None,
        peer_username: None,
        peer_display_name: None,
        peer_avatar_url: None,
        peer_presence_status: None,
        peer_presence_message: None,
        running: false,
    }))
}

async fn clear_thread_messages(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
) -> Result<Json<Value>, AppError> {
    // A team channel is shared history: only its owner may wipe it, and a
    // joined guest's local team copy is not theirs to erase either (the host
    // would only re-sync the same messages on the next pull).
    let linked: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM channel_links WHERE team = ?)")
            .bind(&thread_id)
            .fetch_one(state.db.pool())
            .await
            .unwrap_or(false);
    if linked {
        return Err(AppError::bad_request(
            "Only the team owner can clear this channel.",
        ));
    }
    let is_team: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM cowork_teams WHERE id = ?)")
            .bind(&thread_id)
            .fetch_one(state.db.pool())
            .await
            .unwrap_or(false);
    let cancelled = state.active_runs.lock().await.remove(&thread_id);
    if let Some(tok) = cancelled {
        tok.cancel();
    }
    if is_team {
        let deleted = crate::channels::clear_channel(state.db.pool(), &thread_id)
            .await
            .map_err(|e| AppError::bad_request(e.to_string()))?;
        return Ok(Json(json!({ "ok": true, "deletedCount": deleted })));
    }
    let res = sqlx::query("DELETE FROM cowork_messages WHERE thread_id = ?")
        .bind(&thread_id)
        .execute(state.db.pool())
        .await?;
    let existing_settings: Option<(Option<String>,)> =
        sqlx::query_as("SELECT settings_json FROM cowork_threads WHERE id = ?")
            .bind(&thread_id)
            .fetch_optional(state.db.pool())
            .await?;
    let mut settings: Value = existing_settings
        .and_then(|(s,)| s)
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| json!({}));
    if let Some(obj) = settings.as_object_mut() {
        obj.insert("titleLocked".to_string(), json!(true));
    }
    sqlx::query(
        "UPDATE cowork_threads SET last_message_at = NULL, settings_json = ?, updated_at = ? WHERE id = ?",
    )
    .bind(settings.to_string())
    .bind(Utc::now().to_rfc3339())
    .bind(&thread_id)
    .execute(state.db.pool())
    .await?;
    Ok(Json(json!({ "ok": true, "deletedCount": res.rows_affected() })))
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoMessageReq {
    #[serde(default = "default_true")]
    pub revert_files: bool,
}

// Coalesce only contiguous edits. A gap means somebody else changed the file.
async fn remote_checkpoint(state:&AppState, thread:&str, message:&str, redo:Option<&str>, apply:bool)
    ->Result<Option<Vec<String>>,AppError>{
    let error=|e:anyhow::Error|AppError::bad_request(e.to_string());
    let Some(target)=vcore_remote::workspace::binding(&state.db,thread).await.map_err(error)? else{return Ok(None)};
    let rows:Vec<String>=sqlx::query_scalar(
        "SELECT c.changes FROM cowork_remote_changes c JOIN cowork_transcript m ON m.id=c.message
        JOIN cowork_transcript start ON start.id=? AND start.thread_id=m.thread_id
        WHERE m.thread_id=? AND m.deleted_at IS ? AND c.remote=? AND c.folder=?
        AND (m.created_at>start.created_at OR (m.created_at=start.created_at AND m.rowid>=start.rowid))
        ORDER BY c.seq")
        .bind(message).bind(thread).bind(redo).bind(&target.0).bind(&target.1).fetch_all(state.db.pool()).await?;
    let mut files=std::collections::BTreeMap::<String,Value>::new();
    for row in rows {
        let changes:Vec<Value>=serde_json::from_str(&row).map_err(|_|AppError::bad_request("Invalid remote checkpoint"))?;
        for change in changes {
            let path=change["path"].as_str().ok_or_else(||AppError::bad_request("Missing checkpoint path"))?.to_owned();
            if let Some(prev)=files.get_mut(&path) {
                if apply && prev["after"]!=change["before"] {
                    return Err(AppError::bad_request(format!("External edits detected in {path}. Undo messages only.")))
                }
                prev["after"]=change["after"].clone();
            }else{files.insert(path,change);}
        }
    }
    files.retain(|_,v|v["after"]!=v["before"]);
    if apply && !files.is_empty(){
        let changes:Vec<_>=files.values().map(|v|if redo.is_some(){v.clone()}else{
            json!({"path":v["path"],"before":v["after"],"after":v["before"]})
        }).collect();
        vcore_remote::workspace::execute(&state.db,&state.master_key,&target,"remote_batch",&json!({"changes":changes})).await.map_err(error)?;
    }
    Ok(Some(files.into_keys().collect()))
}

async fn undo_preview(
    State(state): State<AppState>,
    Path((thread_id, message_id)): Path<(String, String)>,
) -> Result<Json<Value>, AppError> {
    let row: Option<(String,)> =
        sqlx::query_as("SELECT settings_json FROM cowork_threads WHERE id = ?")
            .bind(&thread_id)
            .fetch_optional(state.db.pool())
            .await?;
    let settings: Value = row
        .and_then(|(s,)| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| json!({}));
    let pre_oid = settings
        .get("msgCheckpoints")
        .and_then(|m| m.get(&message_id))
        .and_then(|v| v.as_str())
        .map(ToString::to_string);

    if let Some(files)=remote_checkpoint(&state,&thread_id,&message_id,None,false).await? {
        return Ok(Json(json!({"hasCheckpoint":!files.is_empty(),"changedFiles":files})))
    }
    let mut changed_files: Vec<String> = Vec::new();
    if let Some(ref pre) = pre_oid {
        if let Ok(root) = crate::resolve_thread_workspace_root(&state, &thread_id).await {
            if let Ok(files) = vcore_git::checkpoint_changed_files(&root, pre).await {
                changed_files = files;
            }
        }
    }

    Ok(Json(json!({
        "hasCheckpoint": pre_oid.is_some(),
        "changedFiles": changed_files,
    })))
}

async fn undo_message(
    State(state): State<AppState>,
    Path((thread_id, message_id)): Path<(String, String)>,
    body: Option<Json<UndoMessageReq>>,
) -> Result<Json<Value>, AppError> {
    let revert_files = body.map(|b| b.0.revert_files).unwrap_or(true);
    // Cancel any in-flight run first, and wait for it to unwind: the runner
    // could otherwise persist an assistant row after the tail was deleted.
    let cancelled = state.active_runs.lock().await.remove(&thread_id);
    if let Some(tok) = cancelled {
        tok.cancel();
    }
    for _ in 0..80 {
        if !state.active_runs.lock().await.contains_key(&thread_id) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }

    let target: Option<(i64, String, String, String, String)> = sqlx::query_as(
        "SELECT rowid, sender_type, sender_name, content, created_at \
         FROM cowork_transcript WHERE id = ? AND thread_id = ? AND deleted_at IS NULL",
    )
    .bind(&message_id)
    .bind(&thread_id)
    .fetch_optional(state.db.pool())
    .await?;
    let Some((rowid, sender_type, sender_name, content, created_at)) = target else {
        return Err(AppError::not_found("Message not found."));
    };

    let doomed: Vec<(String,)> = sqlx::query_as(
        "SELECT id FROM cowork_transcript WHERE thread_id = ? AND deleted_at IS NULL \
         AND (created_at > ? OR (created_at = ? AND rowid >= ?))",
    )
    .bind(&thread_id)
    .bind(&created_at)
    .bind(&created_at)
    .bind(rowid)
    .fetch_all(state.db.pool())
    .await?;

    let remote_files=remote_checkpoint(&state,&thread_id,&message_id,None,revert_files).await?;
    // Soft-delete with a batch marker so Redo can restore the exact rows without
    // re-running the agent.
    let batch_id = format!("undo:{}", new_uuid_v7());
    let res = sqlx::query(
        "UPDATE cowork_messages SET deleted_at = ? \
         WHERE thread_id = ? AND deleted_at IS NULL \
         AND (created_at > ? OR (created_at = ? AND rowid >= ?))",
    )
    .bind(&batch_id)
    .bind(&thread_id)
    .bind(&created_at)
    .bind(&created_at)
    .bind(rowid)
    .execute(state.db.pool())
    .await?;

    // Load thread settings to look up the pre-run git checkpoint for this message.
    let row: Option<(String,)> =
        sqlx::query_as("SELECT settings_json FROM cowork_threads WHERE id = ?")
            .bind(&thread_id)
            .fetch_optional(state.db.pool())
            .await?;
    let mut settings: Value = row
        .and_then(|(s,)| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| json!({}));
    if !settings.is_object() {
        settings = json!({});
    }
    let pre_oid = settings
        .get("msgCheckpoints")
        .and_then(|m| m.get(&message_id))
        .and_then(|v| v.as_str())
        .map(ToString::to_string);

    let mut post_oid: Option<String> = None;
    let mut files_reverted = revert_files && remote_files.as_ref().is_some_and(|v|!v.is_empty());
    if revert_files && remote_files.is_none() {
        if let Some(ref pre) = pre_oid {
            if let Ok(root) = crate::resolve_thread_workspace_root(&state, &thread_id).await {
                post_oid = vcore_git::checkpoint_snapshot(&root, "pre-undo")
                    .await
                    .ok()
                    .flatten();
                if vcore_git::checkpoint_revert(&root, pre).await.is_ok() {
                    files_reverted = true;
                }
            }
        }
    }

    settings["pendingUndo"] = json!({
        "batchId": batch_id,
        "messageId": message_id,
        "content": content,
        "preOid": pre_oid,
        "postOid": post_oid,
        "filesReverted": files_reverted,
        "remoteCheckpoint": files_reverted && remote_files.is_some(),
    });

    let last_at: (Option<String>,) = sqlx::query_as(
        "SELECT MAX(created_at) FROM cowork_transcript WHERE thread_id = ? AND deleted_at IS NULL",
    )
    .bind(&thread_id)
    .fetch_one(state.db.pool())
    .await?;
    sqlx::query(
        "UPDATE cowork_threads SET settings_json = ?, last_message_at = ?, updated_at = ? WHERE id = ?",
    )
    .bind(settings.to_string())
    .bind(&last_at.0)
    .bind(Utc::now().to_rfc3339())
    .bind(&thread_id)
    .execute(state.db.pool())
    .await?;

    if let Some(io) = &state.io {
        let room = format!("thread:{thread_id}");
        for (mid,) in &doomed {
            if let Some(ns) = io.of("/cowork") {
                let _ = ns.to(room.clone()).emit(
                    "message:deleted",
                    &json!({ "threadId": thread_id, "messageId": mid }),
                );
            }
        }
    }

    Ok(Json(json!({
        "ok": true,
        "deletedCount": res.rows_affected(),
        "canRedo": true,
        "filesReverted": files_reverted,
        "revertedMessage": {
            "id": message_id,
            "senderType": sender_type,
            "senderName": sender_name,
            "content": content,
            "createdAt": created_at,
        },
    })))
}

async fn redo_status(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let row: Option<(String,)> =
        sqlx::query_as("SELECT settings_json FROM cowork_threads WHERE id = ?")
            .bind(&thread_id)
            .fetch_optional(state.db.pool())
            .await?;
    let settings: Value = row
        .and_then(|(s,)| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| json!({}));
    if let Some(pending) = settings.get("pendingUndo").filter(|v| v.is_object()) {
        Ok(Json(json!({
            "canRedo": true,
            "messageId": pending.get("messageId"),
            "content": pending.get("content"),
            "filesReverted": pending.get("filesReverted").and_then(|v| v.as_bool()).unwrap_or(false),
        })))
    } else {
        Ok(Json(json!({ "canRedo": false })))
    }
}

async fn redo_message(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let row: Option<(String,)> =
        sqlx::query_as("SELECT settings_json FROM cowork_threads WHERE id = ?")
            .bind(&thread_id)
            .fetch_optional(state.db.pool())
            .await?;
    let mut settings: Value = row
        .and_then(|(s,)| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| json!({}));
    let Some(pending) = settings.get("pendingUndo").cloned().filter(|v| v.is_object()) else {
        return Ok(Json(json!({ "ok": false, "restoredCount": 0, "filesRestored": false })));
    };
    let batch_id = pending
        .get("batchId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if batch_id.is_empty() {
        return Ok(Json(json!({ "ok": false, "restoredCount": 0, "filesRestored": false })));
    }

    let mut files_restored = false;
    if pending["remoteCheckpoint"]==true {
        let files=remote_checkpoint(&state,&thread_id,pending["messageId"].as_str().unwrap_or_default(),Some(&batch_id),true).await?;
        if !files.is_some_and(|v|!v.is_empty()){
            return Err(AppError::bad_request("Reconnect the original remote workspace before redoing this edit."))
        }
        files_restored=true;
    }
    let res = sqlx::query(
        "UPDATE cowork_messages SET deleted_at = NULL WHERE thread_id = ? AND deleted_at = ?",
    )
    .bind(&thread_id)
    .bind(&batch_id)
    .execute(state.db.pool())
    .await?;

    if let Some(post_oid) = pending.get("postOid").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        if let Ok(root) = crate::resolve_thread_workspace_root(&state, &thread_id).await {
            if vcore_git::checkpoint_revert(&root, post_oid).await.is_ok() {
                files_restored = true;
            }
        }
    }

    if let Some(obj) = settings.as_object_mut() {
        obj.remove("pendingUndo");
    }
    let last_at: (Option<String>,) = sqlx::query_as(
        "SELECT MAX(created_at) FROM cowork_transcript WHERE thread_id = ? AND deleted_at IS NULL",
    )
    .bind(&thread_id)
    .fetch_one(state.db.pool())
    .await?;
    sqlx::query(
        "UPDATE cowork_threads SET settings_json = ?, last_message_at = ?, updated_at = ? WHERE id = ?",
    )
    .bind(settings.to_string())
    .bind(&last_at.0)
    .bind(Utc::now().to_rfc3339())
    .bind(&thread_id)
    .execute(state.db.pool())
    .await?;

    Ok(Json(json!({
        "ok": true,
        "restoredCount": res.rows_affected(),
        "filesRestored": files_restored,
    })))
}

async fn dismiss_redo(
    State(state): State<AppState>,
    Path(thread_id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let row: Option<(String,)> =
        sqlx::query_as("SELECT settings_json FROM cowork_threads WHERE id = ?")
            .bind(&thread_id)
            .fetch_optional(state.db.pool())
            .await?;
    let mut settings: Value = row
        .and_then(|(s,)| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| json!({}));
    if let Some(obj) = settings.as_object_mut() {
        obj.remove("pendingUndo");
    }
    sqlx::query("UPDATE cowork_threads SET settings_json = ? WHERE id = ?")
        .bind(settings.to_string())
        .bind(&thread_id)
        .execute(state.db.pool())
        .await?;
    Ok(Json(json!({ "ok": true })))
}

/// Edit your own message text (WhatsApp parity: text only, 15 minutes, marked
/// "Edited"). Allowed in direct messages, team channels and AI chats (in an AI
/// chat this only rewrites transcript text - it does not re-run the agent).
async fn edit_message(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((thread_id, message_id)): Path<(String, String)>,
    Json(req): Json<EditMessageReq>,
) -> Result<Json<MessageDto>, AppError> {
    let caller = resolve_request_user(&state, &headers).await.ok();
    let thread_type: Option<String> =
        sqlx::query_scalar("SELECT type FROM cowork_threads WHERE id = ?")
            .bind(&thread_id)
            .fetch_optional(state.db.pool())
            .await?;
    let Some(thread_type) = thread_type else {
        return Err(AppError::not_found("Thread not found."));
    };
    if !can_edit_thread_type(&thread_type) {
        return Err(AppError::bad_request(
            "Messages can only be edited in direct messages, team channels, AI chats and My Space.",
        ));
    }
    let text = req.content.trim().to_string();
    if text.is_empty() {
        return Err(AppError::bad_request("Message text is required."));
    }

    let row: Option<(
        String,
        String,
        String,
        Option<String>,
        String,
        String,
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        String,
    )> = sqlx::query_as(
        "SELECT id, thread_id, sender_type, sender_id, sender_name, content, content_type, status, \
                metadata_json, tool_calls_json, usage_json, reply_to_id, forwarded_from_json, \
                edited_at, deleted_at, created_at \
         FROM cowork_transcript WHERE id = ? AND thread_id = ?",
    )
    .bind(&message_id)
    .bind(&thread_id)
    .fetch_optional(state.db.pool())
    .await?;

    let Some(r) = row else {
        return Err(AppError::not_found("Message not found."));
    };
    if r.14.as_deref().is_some_and(|d| d.starts_with("undo:")) {
        return Err(AppError::not_found("Message not found."));
    }
    if !is_own_user_message(&r.2, r.3.as_deref(), r.8.as_deref(), caller.as_ref().map(|u| u.id.as_str())) {
        return Err(AppError::bad_request("You can only edit your own messages."));
    }
    if r.14.is_some() {
        return Err(AppError::bad_request("A deleted message cannot be edited."));
    }
    if r.6 != "text" {
        return Err(AppError::bad_request("Only text messages can be edited."));
    }
    let now = Utc::now();
    if !within_window(&r.15, MESSAGE_EDIT_WINDOW_SECS, now) {
        return Err(AppError::bad_request("This message is too old to edit."));
    }

    let edited_at = now.to_rfc3339();
    sqlx::query("UPDATE cowork_messages SET content = ?, edited_at = ? WHERE id = ? AND thread_id = ?")
        .bind(&text)
        .bind(&edited_at)
        .bind(&message_id)
        .bind(&thread_id)
        .execute(state.db.pool())
        .await?;

    let dto = MessageDto {
        id: r.0,
        thread_id: r.1,
        sender_type: r.2,
        sender_id: r.3,
        sender_name: r.4,
        content: text,
        content_type: r.6,
        status: r.7,
        metadata_json: r.8.and_then(vcore_agent::transcript::metadata),
        tool_calls_json: crate::parse_tool_calls_for_ui(r.9),
        usage_json: r.10.and_then(|s| serde_json::from_str(&s).ok()),
        reply_to_id: r.11,
        forwarded_from: r.12.and_then(|s| serde_json::from_str(&s).ok()),
        edited_at: Some(edited_at),
        deleted_at: None,
        created_at: r.15,
    };

    if let Some(ref io) = state.io {
        if let Some(ns) = io.of("/cowork") {
            let _ = ns.to(format!("thread:{thread_id}")).emit(
                "message:updated",
                &json!({
                    "payload": {
                        "messageId": dto.id,
                        "status": dto.status,
                        "content": dto.content,
                        "editedAt": dto.edited_at,
                    },
                    "threadId": thread_id,
                    "message": &dto,
                }),
            );
        }
    }

    Ok(Json(dto))
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct DeleteMessageQuery {
    scope: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteMessagesBatchReq {
    #[serde(default)]
    message_ids: Vec<String>,
    scope: Option<String>,
}

const MAX_BATCH_DELETE_MESSAGES: usize = 100;

async fn apply_delete_messages(
    state: &AppState,
    headers: &HeaderMap,
    thread_id: &str,
    message_ids: &[String],
    scope: &str,
) -> Result<Value, AppError> {
    let ids = dedupe(message_ids);
    if ids.is_empty() {
        return Err(AppError::bad_request("Select at least one message to delete."));
    }
    if ids.len() > MAX_BATCH_DELETE_MESSAGES {
        return Err(AppError::bad_request(format!(
            "You can delete up to {MAX_BATCH_DELETE_MESSAGES} messages at a time."
        )));
    }

    let caller = resolve_request_user(state, headers).await.ok();
    let viewer_id = caller
        .as_ref()
        .map(|u| u.id.clone())
        .unwrap_or_else(|| "local".to_string());

    let thread_type: Option<String> =
        sqlx::query_scalar("SELECT type FROM cowork_threads WHERE id = ?")
            .bind(thread_id)
            .fetch_optional(state.db.pool())
            .await?;
    let Some(thread_type) = thread_type else {
        return Err(AppError::not_found("Thread not found."));
    };

    let now = Utc::now();
    let now_ts = now.to_rfc3339();
    let is_delete_for_me = scope.eq_ignore_ascii_case("me");

    if is_delete_for_me {
        if !can_delete_for_me_thread_type(&thread_type) {
            return Err(AppError::bad_request(
                "Messages cannot be deleted in this conversation type.",
            ));
        }
        let mut removed_ids: Vec<String> = Vec::new();
        let is_shared = matches!(thread_type.as_str(), "direct" | "team");

        for mid in &ids {
            let exists: Option<(String, Option<String>)> = sqlx::query_as(
                "SELECT id, deleted_at FROM cowork_transcript WHERE id = ? AND thread_id = ?",
            )
            .bind(mid)
            .bind(thread_id)
            .fetch_optional(state.db.pool())
            .await?;
            let Some((_, deleted_at)) = exists else {
                continue;
            };
            if deleted_at.as_deref().is_some_and(|d| d.starts_with("undo:")) {
                continue;
            }
            if is_shared {
                // WhatsApp "Delete for me": hide only for this viewer; peers keep their view.
                sqlx::query(
                    "INSERT OR IGNORE INTO cowork_message_hidden (message_id, thread_id, user_id, hidden_at) \
                     VALUES (?, ?, ?, ?)",
                )
                .bind(mid)
                .bind(thread_id)
                .bind(&viewer_id)
                .bind(&now_ts)
                .execute(state.db.pool())
                .await?;
            } else {
                // Single-owner AI chat / My Space: remove the row cleanly so neither UI nor LLM sees it.
                sqlx::query("DELETE FROM cowork_messages WHERE id = ? AND thread_id = ?")
                    .bind(mid)
                    .bind(thread_id)
                    .execute(state.db.pool())
                    .await?;
            }
            removed_ids.push(mid.clone());
        }

        if !is_shared && !removed_ids.is_empty() {
            let last_at: (Option<String>,) = sqlx::query_as(
                "SELECT MAX(created_at) FROM cowork_transcript WHERE thread_id = ? AND deleted_at IS NULL",
            )
            .bind(thread_id)
            .fetch_one(state.db.pool())
            .await?;
            let _ = sqlx::query(
                "UPDATE cowork_threads SET last_message_at = ?, updated_at = ? WHERE id = ?",
            )
            .bind(&last_at.0)
            .bind(&now_ts)
            .bind(thread_id)
            .execute(state.db.pool())
            .await;
        }

        return Ok(json!({
            "ok": true,
            "scope": "me",
            "removedIds": removed_ids,
            "softDeletedIds": [],
            "deletedAt": now_ts,
        }));
    }

    // "Delete for everyone" (WhatsApp parity): soft-delete own recent messages in DM / Team / Space.
    if !can_delete_thread_type(&thread_type) {
        return Err(AppError::bad_request(
            "Delete for everyone is only available in direct messages, team channels and My Space.",
        ));
    }

    let mut soft_deleted_ids: Vec<String> = Vec::new();
    for mid in &ids {
        let row: Option<(String, Option<String>, Option<String>, Option<String>, String)> =
            sqlx::query_as(
                "SELECT sender_type, sender_id, metadata_json, deleted_at, created_at \
                 FROM cowork_transcript WHERE id = ? AND thread_id = ?",
            )
            .bind(mid)
            .bind(thread_id)
            .fetch_optional(state.db.pool())
            .await?;

        let Some((sender_type, sender_id, metadata_json, deleted_at, created_at)) = row else {
            if ids.len() == 1 {
                return Err(AppError::not_found("Message not found."));
            }
            continue;
        };
        if deleted_at.as_deref().is_some_and(|d| d.starts_with("undo:")) {
            if ids.len() == 1 {
                return Err(AppError::not_found("Message not found."));
            }
            continue;
        }
        if !is_own_user_message(
            &sender_type,
            sender_id.as_deref(),
            metadata_json.as_deref(),
            caller.as_ref().map(|u| u.id.as_str()),
        ) {
            return Err(AppError::bad_request(
                "Delete for everyone is only available for your own messages.",
            ));
        }
        if deleted_at.is_some() {
            continue;
        }
        if !within_window(&created_at, MESSAGE_DELETE_WINDOW_SECS, now) {
            return Err(AppError::bad_request(
                "One or more messages are too old to delete for everyone.",
            ));
        }

        sqlx::query(
            "UPDATE cowork_messages \
             SET deleted_at = ?, content = ?, content_type = 'text', \
                 attachments_json = NULL, tool_calls_json = NULL, \
                 metadata_json = NULL, error_message = NULL \
             WHERE id = ? AND thread_id = ?",
        )
        .bind(&now_ts)
        .bind(DELETED_MESSAGE_PLACEHOLDER)
        .bind(mid)
        .bind(thread_id)
        .execute(state.db.pool())
        .await?;

        soft_deleted_ids.push(mid.clone());

        if let Some(ref io) = state.io {
            if let Some(ns) = io.of("/cowork") {
                let _ = ns.to(format!("thread:{thread_id}")).emit(
                    "message:deleted",
                    &json!({
                        "threadId": thread_id,
                        "messageId": mid,
                        "payload": {
                            "messageId": mid,
                            "softDelete": true,
                            "deletedAt": now_ts,
                            "content": DELETED_MESSAGE_PLACEHOLDER,
                        },
                    }),
                );
            }
        }
    }

    Ok(json!({
        "ok": true,
        "scope": "everyone",
        "removedIds": [],
        "softDeletedIds": soft_deleted_ids,
        "deletedAt": now_ts,
    }))
}

async fn delete_message(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((thread_id, message_id)): Path<(String, String)>,
    Query(query): Query<DeleteMessageQuery>,
) -> Result<Json<Value>, AppError> {
    let scope = query.scope.as_deref().unwrap_or("everyone");
    let res = apply_delete_messages(&state, &headers, &thread_id, &[message_id], scope).await?;
    Ok(Json(res))
}

async fn delete_messages_batch(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(thread_id): Path<String>,
    Json(req): Json<DeleteMessagesBatchReq>,
) -> Result<Json<Value>, AppError> {
    let scope = req.scope.as_deref().unwrap_or("me");
    let res = apply_delete_messages(&state, &headers, &thread_id, &req.message_ids, scope).await?;
    Ok(Json(res))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edit_and_delete_policy_helpers_match_web() {
        assert!(can_edit_thread_type("direct"));
        assert!(can_edit_thread_type("team"));
        assert!(can_edit_thread_type("ai"));
        assert!(can_edit_thread_type("space"));
        assert!(!can_edit_thread_type("room"));

        assert!(can_delete_thread_type("direct"));
        assert!(can_delete_thread_type("team"));
        assert!(can_delete_thread_type("space"));
        assert!(!can_delete_thread_type("ai"));
        assert!(!can_delete_thread_type("room"));

        let now = Utc::now();
        let inside_edit = (now - Duration::minutes(14)).to_rfc3339();
        let outside_edit = (now - Duration::minutes(16)).to_rfc3339();
        assert!(within_window(&inside_edit, MESSAGE_EDIT_WINDOW_SECS, now));
        assert!(!within_window(&outside_edit, MESSAGE_EDIT_WINDOW_SECS, now));

        let inside_del = (now - Duration::hours(59)).to_rfc3339();
        let outside_del = (now - Duration::hours(61)).to_rfc3339();
        assert!(within_window(&inside_del, MESSAGE_DELETE_WINDOW_SECS, now));
        assert!(!within_window(&outside_del, MESSAGE_DELETE_WINDOW_SECS, now));
        assert!(!within_window("not-a-timestamp", MESSAGE_EDIT_WINDOW_SECS, now));

        assert!(is_own_user_message("user", Some("u1"), None, Some("u1")));
        assert!(!is_own_user_message("user", Some("u2"), None, Some("u1")));
        assert!(!is_own_user_message("assistant", Some("u1"), None, Some("u1")));
        assert!(!is_own_user_message(
            "user",
            None,
            Some(r#"{"teamPeer":true}"#),
            Some("u1"),
        ));
        assert!(is_own_user_message("user", None, None, Some("u1")));
    }

    #[tokio::test]
    async fn edit_and_delete_handlers_enforce_rules_and_soft_delete() {
        let dir = std::env::temp_dir().join(format!("vcore-msg-test-{}", new_uuid_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut cfg = vcore_core::AppConfig::from_env();
        cfg.data_dir = dir.clone();
        let db = vcore_db::DbPool::open_in_memory().await.unwrap();
        let pool = db.pool();

        // Ensure we have a primary caller user (u1) and another user (u2).
        let u1: String = match sqlx::query_scalar::<_, String>(
            "SELECT id FROM users ORDER BY is_admin DESC, created_at ASC LIMIT 1",
        )
        .fetch_optional(pool)
        .await
        .unwrap()
        {
            Some(id) => id,
            None => {
                sqlx::query(
                    "INSERT INTO users (id, username, display_name, password_hash, is_admin, is_active, created_at, updated_at) \
                     VALUES ('u1', 'alice', 'Alice', 'x', 1, 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
                )
                .execute(pool)
                .await
                .unwrap();
                "u1".to_string()
            }
        };
        sqlx::query(
            "INSERT INTO users (id, username, display_name, password_hash, is_admin, is_active, created_at, updated_at) \
             VALUES ('u2', 'bob', 'Bob', 'x', 0, 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        )
        .execute(pool)
        .await
        .unwrap();

        let state = crate::AppState::new(db.clone(), cfg);

        let now = Utc::now().to_rfc3339();
        let old_edit = (Utc::now() - Duration::minutes(20)).to_rfc3339();
        let old_del = (Utc::now() - Duration::hours(61)).to_rfc3339();

        // Seed threads: dm, team, ai, space.
        sqlx::query(
            "INSERT INTO cowork_threads (id, type, title, owner_id, workspace_type, settings_json, created_at, updated_at) \
             VALUES ('t-dm', 'direct', 'DM', ?, 'local', '{}', ?, ?), \
                    ('t-team', 'team', 'Team', ?, 'local', '{}', ?, ?), \
                    ('t-ai', 'ai', 'AI', ?, 'local', '{}', ?, ?), \
                    ('t-space', 'space', 'My Space', ?, 'local', '{}', ?, ?)",
        )
        .bind(&u1).bind(&now).bind(&now)
        .bind(&u1).bind(&now).bind(&now)
        .bind(&u1).bind(&now).bind(&now)
        .bind(&u1).bind(&now).bind(&now)
        .execute(pool)
        .await
        .unwrap();

        // Seed messages.
        sqlx::query(
            "INSERT INTO cowork_messages (id, thread_id, sender_type, sender_id, sender_name, content, content_type, status, attachments_json, metadata_json, created_at) \
             VALUES \
             ('m-dm', 't-dm', 'user', ?, 'Alice', 'hello dm', 'text', 'sent', '[{\"a\":1}]', '{\"k\":1}', ?), \
             ('m-dm-peer', 't-dm', 'user', 'u2', 'Bob', 'bob says', 'text', 'sent', NULL, NULL, ?), \
             ('m-dm-old-edit', 't-dm', 'user', ?, 'Alice', 'old edit', 'text', 'sent', NULL, NULL, ?), \
             ('m-dm-old-del', 't-dm', 'user', ?, 'Alice', 'old del', 'text', 'sent', NULL, NULL, ?), \
             ('m-ai', 't-ai', 'user', ?, 'Alice', 'ai prompt', 'text', 'sent', NULL, NULL, ?), \
             ('m-ai-asst', 't-ai', 'assistant', 'code', 'Coder', 'ai reply', 'text', 'sent', NULL, NULL, ?), \
             ('m-team-peer', 't-team', 'user', NULL, 'Peer', 'peer msg', 'text', 'sent', NULL, '{\"teamPeer\":true}', ?), \
             ('m-undone', 't-ai', 'user', ?, 'Alice', 'undone', 'text', 'sent', NULL, NULL, ?), \
             ('m-space', 't-space', 'user', ?, 'Alice', 'space note', 'text', 'sent', NULL, NULL, ?)",
        )
        .bind(&u1).bind(&now)
        .bind(&now)
        .bind(&u1).bind(&old_edit)
        .bind(&u1).bind(&old_del)
        .bind(&u1).bind(&now)
        .bind(&now)
        .bind(&now)
        .bind(&u1).bind(&now)
        .bind(&u1).bind(&now)
        .execute(pool)
        .await
        .unwrap();
        sqlx::query("UPDATE cowork_messages SET deleted_at = 'undo:batch1' WHERE id = 'm-undone'")
            .execute(pool)
            .await
            .unwrap();

        let headers = HeaderMap::new(); // falls back to primary admin u1

        // Edit in DM succeeds and sets edited_at.
        let Json(edited) = edit_message(
            State(state.clone()),
            headers.clone(),
            Path(("t-dm".into(), "m-dm".into())),
            Json(EditMessageReq { content: "  updated dm  ".into() }),
        )
        .await
        .unwrap();
        assert_eq!(edited.content, "updated dm");
        assert!(edited.edited_at.is_some());

        // Edit in AI chat succeeds.
        let Json(edited_ai) = edit_message(
            State(state.clone()),
            headers.clone(),
            Path(("t-ai".into(), "m-ai".into())),
            Json(EditMessageReq { content: "updated prompt".into() }),
        )
        .await
        .unwrap();
        assert_eq!(edited_ai.content, "updated prompt");

        // Edit empty rejected.
        assert!(edit_message(
            State(state.clone()),
            headers.clone(),
            Path(("t-dm".into(), "m-dm".into())),
            Json(EditMessageReq { content: "   ".into() }),
        )
        .await
        .is_err());

        // Edit outside 15 min window rejected.
        assert!(edit_message(
            State(state.clone()),
            headers.clone(),
            Path(("t-dm".into(), "m-dm-old-edit".into())),
            Json(EditMessageReq { content: "too late".into() }),
        )
        .await
        .is_err());

        // Edit other user / assistant / team peer rejected.
        assert!(edit_message(State(state.clone()), headers.clone(), Path(("t-dm".into(), "m-dm-peer".into())), Json(EditMessageReq { content: "nope".into() })).await.is_err());
        assert!(edit_message(State(state.clone()), headers.clone(), Path(("t-ai".into(), "m-ai-asst".into())), Json(EditMessageReq { content: "nope".into() })).await.is_err());
        assert!(edit_message(State(state.clone()), headers.clone(), Path(("t-team".into(), "m-team-peer".into())), Json(EditMessageReq { content: "nope".into() })).await.is_err());

        // Delete for everyone in AI chat rejected.
        assert!(delete_message(State(state.clone()), headers.clone(), Path(("t-ai".into(), "m-ai".into())), Query(DeleteMessageQuery::default())).await.is_err());
        // Delete for everyone outside 60h rejected.
        assert!(delete_message(State(state.clone()), headers.clone(), Path(("t-dm".into(), "m-dm-old-del".into())), Query(DeleteMessageQuery::default())).await.is_err());
        // Delete for everyone on other user / team peer rejected.
        assert!(delete_message(State(state.clone()), headers.clone(), Path(("t-dm".into(), "m-dm-peer".into())), Query(DeleteMessageQuery::default())).await.is_err());
        assert!(delete_message(State(state.clone()), headers.clone(), Path(("t-team".into(), "m-team-peer".into())), Query(DeleteMessageQuery::default())).await.is_err());

        // Delete own DM for everyone succeeds and scrubs payload columns.
        let Json(del_res) = delete_message(State(state.clone()), headers.clone(), Path(("t-dm".into(), "m-dm".into())), Query(DeleteMessageQuery::default())).await.unwrap();
        assert_eq!(del_res["ok"], true);

        let scrubbed: (String, String, Option<String>, Option<String>, Option<String>) = sqlx::query_as(
            "SELECT content, content_type, attachments_json, metadata_json, deleted_at FROM cowork_transcript WHERE id = 'm-dm'",
        )
        .fetch_one(pool)
        .await
        .unwrap();
        assert_eq!(scrubbed.0, DELETED_MESSAGE_PLACEHOLDER);
        assert_eq!(scrubbed.1, "text");
        assert!(scrubbed.2.is_none());
        assert!(scrubbed.3.is_none());
        assert!(scrubbed.4.is_some());

        // Idempotent second delete.
        let Json(del_again) = delete_message(State(state.clone()), headers.clone(), Path(("t-dm".into(), "m-dm".into())), Query(DeleteMessageQuery::default())).await.unwrap();
        assert_eq!(del_again["ok"], true);

        // Edit and delete in My Space succeed.
        let Json(edited_space) = edit_message(
            State(state.clone()),
            headers.clone(),
            Path(("t-space".into(), "m-space".into())),
            Json(EditMessageReq { content: "updated note".into() }),
        )
        .await
        .unwrap();
        assert_eq!(edited_space.content, "updated note");
        assert!(edited_space.edited_at.is_some());

        let Json(del_space) = delete_message(
            State(state.clone()),
            headers.clone(),
            Path(("t-space".into(), "m-space".into())),
            Query(DeleteMessageQuery::default()),
        )
        .await
        .unwrap();
        assert_eq!(del_space["ok"], true);

        // Editing deleted message rejected.
        assert!(edit_message(State(state.clone()), headers.clone(), Path(("t-dm".into(), "m-dm".into())), Json(EditMessageReq { content: "revive".into() })).await.is_err());

        // list_messages keeps soft-deleted placeholder row, hides undo:* row.
        let Json(listed_dm) = crate::list_messages(State(state.clone()), headers.clone(), Path("t-dm".into())).await.unwrap();
        let dm_row = listed_dm.iter().find(|m| m.id == "m-dm").unwrap();
        assert_eq!(dm_row.content, DELETED_MESSAGE_PLACEHOLDER);
        assert!(dm_row.deleted_at.is_some());

        // WhatsApp "Delete for me" (batch) hides peer message & placeholder for caller only.
        let Json(batch_me) = delete_messages_batch(
            State(state.clone()),
            headers.clone(),
            Path("t-dm".into()),
            Json(DeleteMessagesBatchReq {
                message_ids: vec!["m-dm-peer".into(), "m-dm".into()],
                scope: Some("me".into()),
            }),
        )
        .await
        .unwrap();
        assert_eq!(batch_me["ok"], true);
        assert_eq!(batch_me["removedIds"].as_array().unwrap().len(), 2);

        let Json(listed_dm_after) = crate::list_messages(State(state.clone()), headers.clone(), Path("t-dm".into())).await.unwrap();
        assert!(listed_dm_after.iter().all(|m| m.id != "m-dm-peer" && m.id != "m-dm"));

        // Batch delete in AI chat removes messages cleanly.
        let Json(batch_ai) = delete_messages_batch(
            State(state.clone()),
            headers.clone(),
            Path("t-ai".into()),
            Json(DeleteMessagesBatchReq {
                message_ids: vec!["m-ai-asst".into()],
                scope: Some("me".into()),
            }),
        )
        .await
        .unwrap();
        assert_eq!(batch_ai["ok"], true);

        let Json(listed_ai) = crate::list_messages(State(state.clone()), headers.clone(), Path("t-ai".into())).await.unwrap();
        assert!(listed_ai.iter().all(|m| m.id != "m-undone" && m.id != "m-ai-asst"));

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn forward_snapshot_bumps_chain_and_truncates_excerpt() {
        let long = "word ".repeat(400);
        let first = build_forward_snapshot(
            None,
            "Alice",
            "user",
            &long,
            "t1",
            Some("Source chat"),
            "m1",
            "2026-12-19T00:00:00Z",
        );
        assert_eq!(first["forwardCount"], 1);
        assert_eq!(first["senderName"], "Alice");
        assert_eq!(first["fromThreadId"], "t1");
        assert_eq!(first["fromThreadTitle"], "Source chat");
        assert_eq!(first["originalId"], "m1");
        let excerpt = first["excerpt"].as_str().unwrap();
        assert!(excerpt.ends_with("..."));
        assert!(excerpt.chars().count() <= FORWARD_EXCERPT_MAX_CHARS + 3);

        let second = build_forward_snapshot(
            Some(&first),
            "Bob",
            "user",
            "short reply",
            "t2",
            Some("Second chat"),
            "m2",
            "2026-12-19T00:01:00Z",
        );
        assert_eq!(second["forwardCount"], 2);
        assert_eq!(second["senderName"], "Bob");
        // The chain keeps the ORIGINAL origin, while the excerpt describes the
        // message actually being forwarded.
        assert_eq!(second["fromThreadId"], "t1");
        assert_eq!(second["originalId"], "m1");
        assert_eq!(second["excerpt"], "short reply");
    }
}
