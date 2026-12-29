pub mod seed;

use anyhow::Result;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};
use sqlx::SqlitePool;
use std::path::Path;
use std::str::FromStr;
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct DbPool {
    pool: SqlitePool,
}

impl DbPool {
    /// Opens an embedded SQLite WAL database (creating parent folders & file if missing)
    /// and executes all embedded migrations + idempotent zero-setup seeds.
    pub async fn open(db_path: &Path) -> Result<Self> {
        if let Some(parent) = db_path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let url = format!("sqlite://{}?mode=rwc", db_path.to_string_lossy());
        Self::open_url(&url).await
    }

    pub async fn open_in_memory() -> Result<Self> {
        Self::open_url("sqlite::memory:").await
    }

    async fn open_url(url: &str) -> Result<Self> {
        let opts = SqliteConnectOptions::from_str(url)?
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .foreign_keys(true)
            .busy_timeout(Duration::from_millis(5000));

        let max_conns = if url.contains(":memory:") { 1 } else { 8 };
        let pool = SqlitePoolOptions::new()
            .max_connections(max_conns)
            .connect_with(opts)
            .await?;

        sqlx::migrate!("./migrations").run(&pool).await?;
        seed::ensure_defaults(&pool).await?;
        reconcile_interrupted_messages(&pool).await?;

        Ok(Self { pool })
    }

    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }
}

/// A `streaming` message only means anything while its in-process run is alive.
/// Opening the database means no run is alive yet, so any leftover row is from
/// a crash, a forced quit, or a stop that raced the writer. Settle it (and any
/// still-running tool calls inside it) so the UI never shows a permanent
/// "Working..." spinner after a restart.
async fn reconcile_interrupted_messages(pool: &SqlitePool) -> Result<()> {
    let rows: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT id, tool_calls_json FROM cowork_messages WHERE status = 'streaming'",
    )
    .fetch_all(pool)
    .await?;
    for (id, tools_raw) in rows {
        let tools_json = tools_raw.and_then(|raw| {
            let mut value: serde_json::Value = serde_json::from_str(&raw).ok()?;
            let items = value.as_array_mut()?;
            let mut changed = false;
            for item in items.iter_mut() {
                let status = item.get("status").and_then(|v| v.as_str()).unwrap_or("");
                if matches!(status, "running" | "streaming" | "pending") {
                    if let Some(obj) = item.as_object_mut() {
                        obj.insert("status".into(), serde_json::json!("error"));
                        let has_result = obj.get("result").map(|v| !v.is_null()).unwrap_or(false);
                        if !has_result {
                            obj.insert(
                                "result".into(),
                                serde_json::json!({
                                    "error": "Stopped - the app closed before this step finished."
                                }),
                            );
                        }
                        changed = true;
                    }
                }
            }
            if changed { Some(value.to_string()) } else { Some(raw) }
        });
        sqlx::query(
            "UPDATE cowork_messages \
             SET status = 'failed', \
                 error_message = COALESCE(error_message, 'Interrupted before this reply finished.'), \
                 tool_calls_json = COALESCE(?, tool_calls_json) \
             WHERE id = ? AND status = 'streaming'",
        )
        .bind(tools_json)
        .bind(&id)
        .execute(pool)
        .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn settles_streaming_rows_left_by_a_crash() {
        let path = std::env::temp_dir().join(format!(
            "vcore-db-reconcile-{}.db",
            vcore_core::new_uuid_v7()
        ));
        let db = DbPool::open(&path).await.expect("open db");
        let now = chrono::Utc::now().to_rfc3339();
        let (user_id,): (String,) = sqlx::query_as("SELECT id FROM users LIMIT 1")
            .fetch_one(db.pool())
            .await
            .expect("seed user");
        sqlx::query(
            "INSERT INTO cowork_threads (id, type, title, owner_id, created_at, updated_at) \
             VALUES ('t1', 'ai', 'Test', ?, ?, ?)",
        )
        .bind(&user_id)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .expect("insert thread");
        sqlx::query(
            "INSERT INTO cowork_messages (id, thread_id, sender_type, sender_name, content, status, tool_calls_json, created_at) \
             VALUES ('m1', 't1', 'assistant', 'AI', '', 'streaming', ?, ?)",
        )
        .bind(r#"[{"id":"c1","name":"terminal_run","status":"running"}]"#)
        .bind(&now)
        .execute(db.pool())
        .await
        .expect("insert streaming row");
        drop(db);

        let reopened = DbPool::open(&path).await.expect("reopen db");
        let row: (String, Option<String>, Option<String>) = sqlx::query_as(
            "SELECT status, error_message, tool_calls_json FROM cowork_messages WHERE id = 'm1'",
        )
        .fetch_one(reopened.pool())
        .await
        .expect("row");
        assert_eq!(row.0, "failed");
        assert!(row.1.unwrap_or_default().contains("Interrupted"));
        let tools: serde_json::Value = serde_json::from_str(&row.2.unwrap()).unwrap();
        assert_eq!(tools[0]["status"], "error");
        drop(reopened);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }

    #[tokio::test]
    async fn migrates_and_seeds_idempotently() {
        let db = DbPool::open_in_memory().await.expect("open in-memory db");
        let (assistant_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM cowork_assistants")
            .fetch_one(db.pool())
            .await
            .expect("count assistants");
        assert_eq!(assistant_count, 24);

        let (user_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM users WHERE username = 'local'")
            .fetch_one(db.pool())
            .await
            .expect("count local user");
        assert_eq!(user_count, 1);

        // Running seed again must stay idempotent.
        seed::ensure_defaults(db.pool()).await.expect("re-seed");
        let (assistant_count_after,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM cowork_assistants")
            .fetch_one(db.pool())
            .await
            .expect("count assistants after");
        assert_eq!(assistant_count_after, 24);
    }
}
