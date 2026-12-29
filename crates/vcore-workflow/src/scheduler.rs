use anyhow::{anyhow, Result};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use vcore_db::DbPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledTaskDto {
    pub id: String,
    pub thread_id: String,
    pub name: String,
    pub cron_expression: String,
    pub timezone: String,
    pub prompt: String,
    pub is_active: bool,
    pub run_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateScheduledTaskReq {
    pub thread_id: String,
    pub name: String,
    pub cron_expression: String,
    pub timezone: Option<String>,
    pub prompt: String,
}

pub fn validate_cron_5field(expr: &str) -> Result<()> {
    let parts: Vec<&str> = expr.split_whitespace().collect();
    if parts.len() != 5 {
        return Err(anyhow!("cronExpression must have 5 space-separated fields"));
    }
    Ok(())
}

pub async fn list_scheduled_tasks(db: &DbPool) -> Result<Vec<ScheduledTaskDto>> {
    let rows: Vec<(String, String, String, String, String, String, i64, i64, String, String)> =
        sqlx::query_as(
            "SELECT id, thread_id, name, cron_expression, timezone, prompt, is_active, run_count, created_at, updated_at
             FROM cowork_scheduled_tasks ORDER BY created_at DESC",
        )
        .fetch_all(db.pool())
        .await?;
    Ok(rows
        .into_iter()
        .map(|r| ScheduledTaskDto {
            id: r.0,
            thread_id: r.1,
            name: r.2,
            cron_expression: r.3,
            timezone: r.4,
            prompt: r.5,
            is_active: r.6 != 0,
            run_count: r.7,
            created_at: r.8,
            updated_at: r.9,
        })
        .collect())
}

pub async fn create_scheduled_task(
    db: &DbPool,
    owner_id: &str,
    req: CreateScheduledTaskReq,
) -> Result<ScheduledTaskDto> {
    let name = req.name.trim();
    if name.is_empty() || req.prompt.trim().is_empty() {
        return Err(anyhow!("name and prompt are required"));
    }
    validate_cron_5field(&req.cron_expression)?;
    let id = Uuid::now_v7().to_string();
    let now = Utc::now().to_rfc3339();
    let tz = req.timezone.unwrap_or_else(|| "UTC".into());

    sqlx::query(
        "INSERT INTO cowork_scheduled_tasks
         (id, thread_id, owner_id, name, cron_expression, timezone, prompt, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
    )
    .bind(&id)
    .bind(&req.thread_id)
    .bind(owner_id)
    .bind(name)
    .bind(req.cron_expression.trim())
    .bind(&tz)
    .bind(req.prompt.trim())
    .bind(&now)
    .bind(&now)
    .execute(db.pool())
    .await?;

    Ok(ScheduledTaskDto {
        id,
        thread_id: req.thread_id,
        name: name.to_string(),
        cron_expression: req.cron_expression.trim().to_string(),
        timezone: tz,
        prompt: req.prompt.trim().to_string(),
        is_active: true,
        run_count: 0,
        created_at: now.clone(),
        updated_at: now,
    })
}

pub async fn toggle_scheduled_task(db: &DbPool, id: &str, is_active: bool) -> Result<()> {
    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE cowork_scheduled_tasks SET is_active = ?, updated_at = ? WHERE id = ?")
        .bind(if is_active { 1 } else { 0 })
        .bind(&now)
        .bind(id)
        .execute(db.pool())
        .await?;
    Ok(())
}

pub async fn delete_scheduled_task(db: &DbPool, id: &str) -> Result<()> {
    sqlx::query("DELETE FROM cowork_scheduled_tasks WHERE id = ?")
        .bind(id)
        .execute(db.pool())
        .await?;
    Ok(())
}
