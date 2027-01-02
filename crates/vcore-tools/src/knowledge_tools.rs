use crate::catalog::{ToolContext, ToolMetadata, ToolTier};
use anyhow::{anyhow, Result};
use chrono::Utc;
use serde_json::{json, Value};
use vcore_core::new_uuid_v7;

pub fn definitions() -> Vec<ToolMetadata> {
    vec![
        ToolMetadata {
            name: "note_create".into(),
            category: "knowledge".into(),
            tier: ToolTier::Core,
            read_only: false,
            description: "Create a persistent thread-scoped note in SQLite.".into(),
            parameters: json!({
                "type": "object",
                "properties": { "body": { "type": "string" } },
                "required": ["body"]
            }),
        },
        ToolMetadata {
            name: "note_list".into(),
            category: "knowledge".into(),
            tier: ToolTier::Core,
            read_only: true,
            description: "List all notes saved for the active thread.".into(),
            parameters: json!({ "type": "object", "properties": {} }),
        },
        ToolMetadata {
            name: "todowrite".into(),
            category: "knowledge".into(),
            tier: ToolTier::Core,
            read_only: false,
            description: "Replace the whole thread todo list with the COMPLETE list you send (OpenCode parity: the last todowrite call wins). Items you omit are deleted - re-send every item you want to keep. To add a single item without re-sending the list, use todo_add instead. Only completed marks done.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "todos": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": { "type": "string" },
                                "content": { "type": "string" },
                                "status": { "type": "string", "enum": ["pending", "in_progress", "completed"] }
                            },
                            "required": ["content", "status"]
                        }
                    }
                },
                "required": ["todos"]
            }),
        },
        ToolMetadata {
            name: "todo_add".into(),
            category: "knowledge".into(),
            tier: ToolTier::Core,
            read_only: false,
            description: "Add a single checklist item to the thread Knowledge Todos without replacing the whole list (use todowrite to replace the complete list).".into(),
            parameters: json!({
                "type": "object",
                "properties": { "text": { "type": "string" } },
                "required": ["text"]
            }),
        },
        ToolMetadata {
            name: "todo_list".into(),
            category: "knowledge".into(),
            tier: ToolTier::Core,
            read_only: true,
            description: "List thread todos. Paginate with offset and limit.".into(),
            parameters: json!({ "type": "object", "properties": {"offset":{"type":"integer"},"limit":{"type":"integer"}} }),
        },
        ToolMetadata {
            name: "plan_create".into(),
            category: "knowledge".into(),
            tier: ToolTier::Core,
            read_only: false,
            description: "Create a markdown plan row in cowork_plans for user approval.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "body": { "type": "string" }
                },
                "required": ["title", "body"]
            }),
        },
        ToolMetadata {
            name: "plan_update".into(),
            category: "knowledge".into(),
            tier: ToolTier::Core,
            read_only: false,
            description: "Update an existing plan document by id.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string" },
                    "title": { "type": "string" },
                    "body": { "type": "string" }
                },
                "required": ["id", "body"]
            }),
        },
        ToolMetadata {
            name: "plan_list".into(),
            category: "knowledge".into(),
            tier: ToolTier::Core,
            read_only: true,
            description: "List markdown plans stored on the current thread.".into(),
            parameters: json!({ "type": "object", "properties": {} }),
        },
        ToolMetadata {
            name: "memory_read".into(),
            category: "memory".into(),
            tier: ToolTier::Core,
            read_only: true,
            description: "Read a workspace .vcore/.memory markdown file.".into(),
            parameters: json!({
                "type": "object",
                "properties": { "name": { "type": "string" }, "offset":{"type":"integer"}, "limit":{"type":"integer"} },
                "required": ["name"]
            }),
        },
        ToolMetadata {
            name: "memory_write".into(),
            category: "memory".into(),
            tier: ToolTier::Core,
            read_only: false,
            description: "Write a workspace .vcore/.memory markdown file (rejects legacy plan.md).".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string" },
                    "content": { "type": "string" }
                },
                "required": ["name", "content"]
            }),
        },
        ToolMetadata {
            name: "vcore_render".into(),
            category: "render".into(),
            tier: ToolTier::Core,
            read_only: true,
            description: "Render an inline sandboxed interactive HTML card inside chat (charts, flowcharts, calculators, dashboards, custom forms, or visual pickers). Inside the HTML, call window.vcore.submit(value, label?) or submit a standard <form> to return a response to the agent, window.vcore.send(text) to post a follow-up message, or window.vcore.cancel() to dismiss. Set waitForResponse: true to pause the run until the user responds from the rendered card.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "html": { "type": "string" },
                    "waitForResponse": {
                        "type": "boolean",
                        "description": "When true, pause the run until the user submits via window.vcore.submit(value) or a <form>, or dismisses the card."
                    }
                },
                "required": ["title", "html"]
            }),
        },
    ]
}

pub fn handles(name: &str) -> bool {
    matches!(
        name,
        "note_create"
            | "note_list"
            | "todo_add"
            | "todo_list"
            | "plan_create"
            | "plan_update"
            | "plan_list"
            | "memory_read"
            | "memory_write"
            | "vcore_render"
    )
}

pub async fn execute(name: &str, args: Value, ctx: &ToolContext) -> Result<Value> {
    let now = Utc::now().to_rfc3339();
    let pool = ctx.db.pool();

    match name {
        "note_create" => {
            let body = args.get("body").and_then(|v| v.as_str()).ok_or_else(|| anyhow!("missing body"))?;
            let id = new_uuid_v7();
            sqlx::query("INSERT INTO cowork_notes (id, thread_id, body, source, created_at, updated_at) VALUES (?, ?, ?, 'agent', ?, ?)")
                .bind(&id)
                .bind(&ctx.thread_id)
                .bind(body)
                .bind(&now)
                .bind(&now)
                .execute(pool)
                .await?;
            Ok(json!({ "id": id, "ok": true }))
        }
        "note_list" => {
            let rows: Vec<(String, String, String)> = sqlx::query_as(
                "SELECT id, body, created_at FROM cowork_notes WHERE thread_id = ? ORDER BY created_at DESC LIMIT 20",
            )
            .bind(&ctx.thread_id)
            .fetch_all(pool)
            .await?;
            let notes: Vec<Value> = rows.into_iter().map(|r| json!({ "id": r.0, "body": r.1, "createdAt": r.2 })).collect();
            Ok(json!({ "notes": notes }))
        }
        "todo_add" => {
            let text = args.get("text").and_then(|v| v.as_str()).ok_or_else(|| anyhow!("missing text"))?;
            let id = new_uuid_v7();
            sqlx::query("INSERT INTO cowork_todos (id, thread_id, text, completed, sort_order, created_at, updated_at) VALUES (?, ?, ?, 0, 1024, ?, ?)")
                .bind(&id)
                .bind(&ctx.thread_id)
                .bind(text)
                .bind(&now)
                .bind(&now)
                .execute(pool)
                .await?;
            Ok(json!({ "id": id, "ok": true }))
        }
        "todo_list" => {
            let rows: Vec<(String, String, i64, Option<String>, Option<String>)> = sqlx::query_as(
                "SELECT id, text, completed, note, note_by FROM cowork_todos WHERE thread_id = ? ORDER BY sort_order ASC, created_at, id LIMIT ? OFFSET ?",
            )
            .bind(&ctx.thread_id)
            .bind(args["limit"].as_i64().unwrap_or(30).clamp(1,100))
            .bind(args["offset"].as_i64().unwrap_or(0).max(0))
            .fetch_all(pool)
            .await?;
            let todos: Vec<Value> = rows.into_iter().map(|r| json!({ "id": r.0, "text": r.1, "completed": r.2 != 0, "note": r.3, "noteBy": r.4 })).collect();
            Ok(json!({ "todos": todos }))
        }
        "plan_create" => {
            let title = args.get("title").and_then(|v| v.as_str()).ok_or_else(|| anyhow!("missing title"))?;
            let body = args.get("body").and_then(|v| v.as_str()).ok_or_else(|| anyhow!("missing body"))?;
            let id = new_uuid_v7();
            sqlx::query("INSERT INTO cowork_plans (id, thread_id, title, body, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 1024, ?, ?)")
                .bind(&id)
                .bind(&ctx.thread_id)
                .bind(title)
                .bind(body)
                .bind(&now)
                .bind(&now)
                .execute(pool)
                .await?;
            Ok(json!({ "id": id, "title": title, "ok": true }))
        }
        "plan_update" => {
            let id = args.get("id").and_then(|v| v.as_str()).ok_or_else(|| anyhow!("missing id"))?;
            let body = args.get("body").and_then(|v| v.as_str()).ok_or_else(|| anyhow!("missing body"))?;
            let updated = sqlx::query("UPDATE cowork_plans SET body = ?, title=COALESCE(?,title), updated_at = ? WHERE id = ? AND thread_id = ?")
                .bind(body)
                .bind(args["title"].as_str())
                .bind(&now)
                .bind(id)
                .bind(&ctx.thread_id)
                .execute(pool)
                .await?;
            anyhow::ensure!(updated.rows_affected() == 1, "Unknown plan in this thread");
            Ok(json!({ "ok": true }))
        }
        "plan_list" => {
            let rows: Vec<(String, String, String)> = sqlx::query_as(
                "SELECT id, title, updated_at FROM cowork_plans WHERE thread_id = ? ORDER BY updated_at DESC",
            )
            .bind(&ctx.thread_id)
            .fetch_all(pool)
            .await?;
            let plans: Vec<Value> = rows.into_iter().map(|r| json!({ "id": r.0, "title": r.1, "updatedAt": r.2 })).collect();
            Ok(json!({ "plans": plans }))
        }
        "memory_read" | "memory_write" => crate::advanced::execute(name,args,ctx).await,
        "vcore_render" => {
            let title = args.get("title").and_then(|v| v.as_str()).unwrap_or("Interactive Card");
            let html = args.get("html").and_then(|v| v.as_str()).unwrap_or("");
            Ok(json!({ "rendered": true, "title": title, "htmlLength": html.len() }))
        }
        _ => Err(anyhow!("unknown knowledge tool")),
    }
}
