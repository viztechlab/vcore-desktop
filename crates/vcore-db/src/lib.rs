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

        let migrator = desktop_migrator();
        repair_legacy_migration_checksums(&pool, &migrator).await?;
        migrator.run(&pool).await?;
        seed::ensure_defaults(&pool).await?;
        reconcile_interrupted_messages(&pool).await?;

        Ok(Self { pool })
    }

    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }
}

// Some Windows worktrees retained CRLF (mixed endings in 27) despite eol=lf.
// Keep local builds compatible with release builds without touching applied files.
fn desktop_migrator() -> sqlx::migrate::Migrator {
    let mut migrator = sqlx::migrate!("./migrations");
    for m in migrator.migrations.to_mut() {
        if matches!(m.version, 25 | 26 | 27 | 29 | 39 | 40) && m.sql.contains("\r\n") {
            *m = sqlx::migrate::Migration::new(
                m.version,
                m.description.clone(),
                m.migration_type,
                m.sql.replace("\r\n", "\n").into(),
                m.no_tx,
            );
        }
    }
    migrator
}

/// Known legacy SHA-384 checksums for applied migrations whose comments/line
/// endings were normalized (em dash -> ASCII hyphen or CRLF -> LF) while
/// sanitizing the repository for open source. Existing databases recorded the
/// old SHA-384 checksums, so sqlx rejects them with `migration N was previously
/// applied but has been modified` and the desktop stays on the splash screen.
/// Rewrite only these known legacy checksums before running the migrator so
/// old and new databases both open cleanly.
const LEGACY_MIGRATION_CHECKSUMS: &[(i64, &str)] = &[
    (
        1,
        "32f8619e8b19c297833602e12a8f71cc3c8ac35e2914073967d0d468d5f4b3aa7f76e57029b360a2dd3e71d10118470c",
    ),
    (
        7,
        "28508d999c431587728389d841802958c8d4d30875d47b5711c46f21b56f803ae777b9f99de98e0f76813017c4a4597e",
    ),
    (
        25,
        "a8fc43d6a453fef9722d6101cf9f374067049ad5106d107a973768f6cab7bdcaa931ce5acffb533a7b8139c9b6cc5287",
    ),
    (
        26,
        "eb00430fde97be8e6524c4a473ccd2a032e68bf6c5833fa7f7e726745b54cfd83cce4086edab1b1d829064b90498dd98",
    ),
    (
        27,
        "c138686af11345e56def7c21abf180beddc633d4f91b30a551679119edbd72c2c1ea6bcb20579bd8418f9376bfcfeef6",
    ),
    (
        29,
        "8919354457d7efedf0aa4944a123968fb99a929db0a791b5a1fd650cbbf74691fe77dc917acdc1ec7dd8ae98505813f4",
    ),
    (
        39,
        "3561c048958fcc921620c1b7d077690dbdcd0829111f4e0b7c665cc4e07b53b361563c27280b310cf00b13ea9cf43441",
    ),
    (
        40,
        "7e695b0f0c6d3e578acb76097404c1e03a2935358cadafec1ecf0c83fd3d69bc26c4d438a700343088924051b36b4c37",
    ),
    (
        41,
        "f8d78316b85a0c862f8a9ad5f209e03ba29909d676353a7d5d4e63c2ae7fdaf97b630836380bf673aa8e9e6dfd5ebf0c",
    ),
    (
        43,
        "aec6c0001edfd8f9f236f80f4c30049983745984c9dc45e05d99848c133a845a4981512e07c710844fe463e1a30d6916",
    ),
];

async fn repair_legacy_migration_checksums(
    pool: &SqlitePool,
    migrator: &sqlx::migrate::Migrator,
) -> Result<()> {
    let table_exists: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = '_sqlx_migrations'",
    )
    .fetch_one(pool)
    .await?;
    if table_exists == 0 {
        return Ok(());
    }
    for &(version, legacy_checksum) in LEGACY_MIGRATION_CHECKSUMS {
        let Some(migration) = migrator.iter().find(|m| m.version == version) else {
            continue;
        };
        sqlx::query(
            "UPDATE _sqlx_migrations SET checksum = ? \
             WHERE version = ? AND success = 1 AND lower(hex(checksum)) = ?",
        )
        .bind(migration.checksum.to_vec())
        .bind(version)
        .bind(legacy_checksum)
        .execute(pool)
        .await?;
    }
    Ok(())
}

/// A `streaming` message only means anything while its in-process run is alive.
/// Opening the database means no run is alive yet, so any leftover row is from
/// a crash, a forced quit, or a stop that raced the writer. Settle it (and any
/// still-running tool calls inside it) so the UI never shows a permanent
/// "Working..." spinner after a restart.
async fn reconcile_interrupted_messages(pool: &SqlitePool) -> Result<()> {
    let rows: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT id, tool_calls_json FROM cowork_transcript WHERE status = 'streaming'",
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
    async fn parts_reassemble_clear_and_cascade() -> anyhow::Result<()> {
        let db = DbPool::open_url("sqlite::memory:").await?;
        let pool = db.pool();
        sqlx::query("INSERT INTO cowork_threads(id,title,owner_id,created_at,updated_at)
                     SELECT 'parts','Parts',id,'now','now' FROM users LIMIT 1").execute(pool).await?;
        sqlx::query(r#"INSERT INTO cowork_messages(id,thread_id,sender_type,sender_name,content,created_at,tool_calls_json,attachments_json,metadata_json)
            VALUES('p','parts','assistant','AI','original','now','[{"n":2},{"n":1}]','["image"]','{"thinking":"why","other":1}')"#)
            .execute(pool).await?;
        let count = "SELECT count(*) FROM cowork_message_parts WHERE message='p'";
        assert_eq!(sqlx::query_scalar::<_,i64>(count).fetch_one(pool).await?, 5);
        let row: (String,String,String,String) = sqlx::query_as(
            "SELECT content,tool_calls_json,attachments_json,json_extract(metadata_json,'$.thinking')
             FROM cowork_transcript WHERE id='p'").fetch_one(pool).await?;
        assert_eq!(row, ("original".into(),r#"[{"n":2},{"n":1}]"#.into(),r#"["image"]"#.into(),"why".into()));
        sqlx::query("UPDATE cowork_messages SET content='edited',metadata_json=NULL,tool_calls_json='[]',attachments_json=NULL WHERE id='p'").execute(pool).await?;
        assert_eq!(sqlx::query_scalar::<_,i64>(count).fetch_one(pool).await?, 1);
        let hits = "SELECT count(*) FROM cowork_message_search WHERE cowork_message_search MATCH 'edited'";
        assert_eq!(sqlx::query_scalar::<_,i64>(hits).fetch_one(pool).await?, 1);
        sqlx::query("UPDATE cowork_messages SET content='' WHERE id='p'").execute(pool).await?;
        assert_eq!(sqlx::query_scalar::<_,i64>(hits).fetch_one(pool).await?, 0);
        sqlx::query("UPDATE cowork_messages SET content='edited' WHERE id='p'").execute(pool).await?;
        sqlx::query("DELETE FROM cowork_threads WHERE id='parts'").execute(pool).await?;
        assert_eq!(sqlx::query_scalar::<_,i64>(count).fetch_one(pool).await?, 0);
        assert_eq!(sqlx::query_scalar::<_,i64>(hits).fetch_one(pool).await?, 0);
        Ok(())
    }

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
            "SELECT status, error_message, tool_calls_json FROM cowork_transcript WHERE id = 'm1'",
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

    #[tokio::test]
    async fn repairs_known_legacy_checksums_only() {
        let db = DbPool::open_in_memory().await.unwrap();
        let migrator = desktop_migrator();
        for &(version, legacy) in LEGACY_MIGRATION_CHECKSUMS {
            let current = migrator.iter().find(|m| m.version == version).unwrap();
            assert!(!current.sql.contains("\r\n"));
            sqlx::query(&format!(
                "UPDATE _sqlx_migrations SET checksum = X'{legacy}' WHERE version = ?"
            ))
            .bind(version)
            .execute(db.pool())
            .await
            .unwrap();
        }
        repair_legacy_migration_checksums(db.pool(), &migrator).await.unwrap();
        migrator.run(db.pool()).await.unwrap();

        sqlx::query("UPDATE _sqlx_migrations SET checksum = X'00' WHERE version = 25")
            .execute(db.pool())
            .await
            .unwrap();
        repair_legacy_migration_checksums(db.pool(), &migrator).await.unwrap();
        assert!(matches!(
            migrator.run(db.pool()).await,
            Err(sqlx::migrate::MigrateError::VersionMismatch(25))
        ));
    }
}
