use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::Path;
use vcore_db::DbPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaintenanceStatus {
    pub db_size_bytes: u64,
    pub wal_mode: String,
    pub rooms_count: i64,
    pub threads_count: i64,
    pub avatars_count: i64,
}

pub async fn maintenance_status(db: &DbPool, db_path: &Path) -> Result<MaintenanceStatus> {
    let db_size_bytes = std::fs::metadata(db_path).map(|m| m.len()).unwrap_or(0);
    let (wal_mode,): (String,) = sqlx::query_as("PRAGMA journal_mode")
        .fetch_one(db.pool())
        .await
        .unwrap_or_else(|_| ("wal".into(),));
    let (rooms_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM cowork_rooms")
        .fetch_one(db.pool())
        .await?;
    let (threads_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM cowork_threads")
        .fetch_one(db.pool())
        .await?;
    let (avatars_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM agent_avatars")
        .fetch_one(db.pool())
        .await?;

    Ok(MaintenanceStatus {
        db_size_bytes,
        wal_mode,
        rooms_count,
        threads_count,
        avatars_count,
    })
}

pub async fn run_sweep(db: &DbPool, db_path: &Path) -> Result<MaintenanceStatus> {
    let _ = sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
        .execute(db.pool())
        .await;
    // VCORE 75b86a2c / 4b6d59b2 parity: soft-prune old temporary messages > 90 days cleanly
    let cutoff = (chrono::Utc::now() - chrono::Duration::days(90)).to_rfc3339();
    let _ = sqlx::query("UPDATE cowork_messages SET deleted_at = ? WHERE deleted_at IS NULL AND created_at < ? AND status = 'failed'")
        .bind(chrono::Utc::now().to_rfc3339())
        .bind(cutoff)
        .execute(db.pool())
        .await;
    maintenance_status(db, db_path).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn shares_and_maintenance_sweep() {
        let db = DbPool::open_in_memory().await.unwrap();
        let st = run_sweep(&db, Path::new(":memory:")).await.unwrap();
        assert_eq!(st.rooms_count, 0);

        let g = crate::sharing::create_share(
            &db,
            crate::sharing::CreateShareReq {
                resource_type: "room".into(),
                resource_id: "r1".into(),
                subject_type: "everyone".into(),
                subject_id: None,
            },
        )
        .await
        .unwrap();
        let list = crate::sharing::list_shares(&db, Some("room"), Some("r1"))
            .await
            .unwrap();
        assert_eq!(list.len(), 1);
        crate::sharing::delete_share(&db, &g.id).await.unwrap();
    }
}
