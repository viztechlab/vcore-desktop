use crate::catalog::{ToolContext, ToolMetadata, ToolTier};
use anyhow::{anyhow, Result};
use chrono::Utc;
use serde_json::{json, Value};
use vcore_core::new_uuid_v7;

pub fn definitions() -> Vec<ToolMetadata> {
    vec![
        ToolMetadata {
            name: "thread_list".into(),
            category: "threads".into(),
            tier: ToolTier::Core,
            read_only: true,
            description: "List or search conversation threads in VCORE Cowork Desktop.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Optional text to match in the thread title." },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "description": "Maximum threads to return (default 20)." }
                }
            }),
        },
        ToolMetadata {
            name: "thread_read".into(),
            category: "threads".into(),
            tier: ToolTier::Core,
            read_only: true,
            description: "Read recent messages from another conversation thread by threadId.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "threadId": { "type": "string", "description": "Target thread ID from thread_list." },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "description": "Maximum messages to return (default 20)." }
                },
                "required": ["threadId"]
            }),
        },
        ToolMetadata {
            name: "thread_status".into(),
            category: "threads".into(),
            tier: ToolTier::Situated,
            read_only: true,
            description: "Get metadata and last message status of a conversation thread.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "threadId": { "type": "string" }
                },
                "required": ["threadId"]
            }),
        },
        ToolMetadata {
            name: "thread_create".into(),
            category: "threads".into(),
            tier: ToolTier::Situated,
            read_only: false,
            description: "Create a new conversation thread, optionally seeding it with an initial prompt.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string", "description": "Short thread title." },
                    "prompt": { "type": "string", "description": "Optional initial user prompt to post into the new thread." },
                    "assistantCode": { "type": "string", "description": "Assistant code (default: coder)." },
                    "projectId": { "type": "string", "description": "Optional project ID to attach the new thread to." }
                }
            }),
        },
        ToolMetadata {
            name: "thread_send".into(),
            category: "threads".into(),
            tier: ToolTier::Situated,
            read_only: false,
            description: "Send a message into another conversation thread.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "threadId": { "type": "string", "description": "Target thread ID." },
                    "prompt": { "type": "string", "description": "Message text to send." }
                },
                "required": ["threadId", "prompt"]
            }),
        },
    ]
}

pub fn handles(name: &str) -> bool {
    matches!(
        name,
        "thread_list" | "thread_read" | "thread_status" | "thread_create" | "thread_send"
    )
}

pub async fn execute(name: &str, args: Value, ctx: &ToolContext) -> Result<Value> {
    let pool = ctx.db.pool();
    let now = Utc::now().to_rfc3339();

    match name {
        "thread_list" => {
            let query = args
                .get("query")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_lowercase();
            let limit = args
                .get("limit")
                .and_then(|v| v.as_i64())
                .unwrap_or(20)
                .clamp(1, 50);

            let rows: Vec<(String, String, String, Option<String>, String)> = sqlx::query_as(
                "SELECT id, title, type, last_message_at, created_at FROM cowork_threads ORDER BY COALESCE(last_message_at, created_at) DESC LIMIT ?",
            )
            .bind(limit)
            .fetch_all(pool)
            .await?;

            let threads: Vec<Value> = rows
                .into_iter()
                .filter(|r| query.is_empty() || r.1.to_lowercase().contains(&query))
                .map(|(id, title, ttype, last_at, created_at)| {
                    json!({
                        "id": id,
                        "title": title,
                        "type": ttype,
                        "isCurrent": id == ctx.thread_id,
                        "lastMessageAt": last_at,
                        "createdAt": created_at
                    })
                })
                .collect();

            Ok(json!({ "count": threads.len(), "threads": threads }))
        }
        "thread_read" => {
            let target_id = args
                .get("threadId")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| anyhow!("threadId is required"))?;
            let limit = args
                .get("limit")
                .and_then(|v| v.as_i64())
                .unwrap_or(20)
                .clamp(1, 50);

            let mut rows: Vec<(String, String, String, String, String)> = sqlx::query_as(
                "SELECT id, sender_type, sender_name, content, created_at FROM cowork_transcript WHERE thread_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT ?",
            )
            .bind(target_id)
            .bind(limit)
            .fetch_all(pool)
            .await?;
            rows.reverse();

            let messages: Vec<Value> = rows
                .into_iter()
                .map(|(id, sender_type, sender_name, content, created_at)| {
                    json!({
                        "id": id,
                        "senderType": sender_type,
                        "senderName": sender_name,
                        "content": content.chars().take(1200).collect::<String>(),
                        "createdAt": created_at
                    })
                })
                .collect();

            Ok(json!({ "threadId": target_id, "count": messages.len(), "messages": messages }))
        }
        "thread_status" => {
            let target_id = args
                .get("threadId")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| anyhow!("threadId is required"))?;

            let row: Option<(String, String, Option<String>, String)> = sqlx::query_as(
                "SELECT id, title, last_message_at, updated_at FROM cowork_threads WHERE id = ?",
            )
            .bind(target_id)
            .fetch_optional(pool)
            .await?;
            let Some((id, title, last_at, updated_at)) = row else {
                return Err(anyhow!("Thread not found: {target_id}"));
            };
            let (msg_count,): (i64,) = sqlx::query_as(
                "SELECT COUNT(*) FROM cowork_transcript WHERE thread_id = ? AND deleted_at IS NULL",
            )
            .bind(target_id)
            .fetch_one(pool)
            .await?;

            Ok(json!({
                "id": id,
                "title": title,
                "messageCount": msg_count,
                "lastMessageAt": last_at,
                "updatedAt": updated_at
            }))
        }
        "thread_create" => {
            let prompt = args.get("prompt").and_then(|v| v.as_str()).map(str::trim).unwrap_or("");
            let title = args
                .get("title")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| {
                    if !prompt.is_empty() {
                        prompt.chars().take(48).collect()
                    } else {
                        "New Thread".to_string()
                    }
                });
            let assistant_code = args
                .get("assistantCode")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("coder");
            let mut settings = json!({ "assistantCode": assistant_code, "sourceThreadId": ctx.thread_id });
            if let Some(pid) = args.get("projectId").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()) {
                settings["projectId"] = json!(pid);
            }

            let owner_id: String = sqlx::query_scalar::<_, String>(
                "SELECT owner_id FROM cowork_threads WHERE id = ? AND owner_id IS NOT NULL AND owner_id != ''",
            )
            .bind(&ctx.thread_id)
            .fetch_optional(pool)
            .await
            .ok()
            .flatten()
            .or(
                sqlx::query_scalar::<_, String>(
                    "SELECT owner_id FROM cowork_threads WHERE owner_id IS NOT NULL AND owner_id != '' ORDER BY created_at ASC LIMIT 1",
                )
                .fetch_optional(pool)
                .await
                .ok()
                .flatten(),
            )
            .unwrap_or_else(|| "local-user".to_string());

            let new_id = new_uuid_v7();
            sqlx::query(
                "INSERT INTO cowork_threads (id, type, title, owner_id, workspace_type, settings_json, last_message_at, created_at, updated_at) VALUES (?, 'ai', ?, ?, 'private', ?, ?, ?, ?)",
            )
            .bind(&new_id)
            .bind(&title)
            .bind(&owner_id)
            .bind(settings.to_string())
            .bind(if prompt.is_empty() { None } else { Some(&now) })
            .bind(&now)
            .bind(&now)
            .execute(pool)
            .await?;

            if !prompt.is_empty() {
                sqlx::query(
                    "INSERT INTO cowork_messages (id, thread_id, sender_type, sender_name, content, status, created_at) VALUES (?, ?, 'user', 'Thread Agent', ?, 'sent', ?)",
                )
                .bind(new_uuid_v7())
                .bind(&new_id)
                .bind(prompt)
                .bind(&now)
                .execute(pool)
                .await?;
            }

            Ok(json!({ "ok": true, "threadId": new_id, "title": title }))
        }
        "thread_send" => {
            let target_id = args
                .get("threadId")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| anyhow!("threadId is required"))?;
            let prompt = args
                .get("prompt")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| anyhow!("prompt is required"))?;

            let exists: Option<(String,)> =
                sqlx::query_as("SELECT id FROM cowork_threads WHERE id = ?")
                    .bind(target_id)
                    .fetch_optional(pool)
                    .await?;
            if exists.is_none() {
                return Err(anyhow!("Thread not found: {target_id}"));
            }

            let msg_id = new_uuid_v7();
            sqlx::query(
                "INSERT INTO cowork_messages (id, thread_id, sender_type, sender_name, content, status, created_at) VALUES (?, ?, 'user', 'Thread Agent', ?, 'sent', ?)",
            )
            .bind(&msg_id)
            .bind(target_id)
            .bind(prompt)
            .bind(&now)
            .execute(pool)
            .await?;
            sqlx::query("UPDATE cowork_threads SET last_message_at = ?, updated_at = ? WHERE id = ?")
                .bind(&now)
                .bind(&now)
                .bind(target_id)
                .execute(pool)
                .await?;

            Ok(json!({ "ok": true, "threadId": target_id, "messageId": msg_id }))
        }
        _ => Err(anyhow!("Unknown thread tool: {name}")),
    }
}
