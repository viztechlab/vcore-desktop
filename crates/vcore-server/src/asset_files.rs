use crate::AppState;
use anyhow::{ensure, Result};
use sha2::{Digest, Sha256};
use std::{
    io::Write,
    path::{Path, PathBuf},
};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

fn file(root: &Path, hash: &str) -> Result<PathBuf> {
    ensure!(
        hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()),
        "Invalid asset reference"
    );
    Ok(root.join("channel-files").join(&hash[..2]).join(hash))
}

pub(crate) async fn put(s: &AppState, data: Vec<u8>) -> Result<String> {
    let root = s.config.read().await.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let hash = hex::encode(Sha256::digest(&data));
        let path = file(&root, &hash)?;
        let dir = path.parent().unwrap();
        std::fs::create_dir_all(dir)?;
        if !path.exists() {
            let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
            tmp.write_all(&data)?;
            tmp.as_file().sync_all()?;
            if let Err(e) = tmp.persist_noclobber(&path) {
                if !path.exists() {
                    return Err(e.error.into());
                }
            }
        }
        ensure!(
            std::fs::read(&path)? == data,
            "Asset integrity check failed"
        );
        Ok(hash)
    })
    .await?
}

pub(crate) async fn read(s: &AppState, hash: &str, start: u64, len: u64) -> Result<Vec<u8>> {
    let path = file(&s.config.read().await.data_dir, hash)?;
    let mut f = tokio::fs::File::open(path).await?;
    f.seek(std::io::SeekFrom::Start(start)).await?;
    let mut buf = Vec::new();
    f.take(len).read_to_end(&mut buf).await?;
    Ok(buf)
}

pub(crate) async fn insert(
    tx: &mut sqlx::SqliteConnection,
    id: &str,
    start: i64,
    hash: &str,
) -> Result<()> {
    sqlx::query("INSERT INTO channel_asset_parts(asset,start,data,blob_hash) VALUES(?,?,X'',?)")
        .bind(id)
        .bind(start)
        .bind(hash)
        .execute(tx)
        .await?;
    Ok(())
}

async fn migrate(s: &AppState) -> Result<u64> {
    let db = s.db.pool();
    let mut moved = 0;
    loop {
        let row:Option<(String,i64,Vec<u8>)>=sqlx::query_as("SELECT id,-1,payload FROM channel_assets WHERE length(payload)>0 UNION ALL SELECT asset,start,data FROM channel_asset_parts WHERE blob_hash IS NULL AND length(data)>0 LIMIT 1").fetch_optional(db).await?;
        let Some((id, pos, data)) = row else { break };
        let n = data.len() as u64;
        let hash = put(s, data).await?;
        let mut tx = db.begin().await?;
        if pos < 0 {
            if sqlx::query("UPDATE channel_assets SET payload=X'' WHERE id=? AND length(payload)>0")
                .bind(&id)
                .execute(&mut *tx)
                .await?
                .rows_affected()
                == 1
            {
                insert(&mut tx, &id, 0, &hash).await?;
            }
        } else {
            sqlx::query("UPDATE channel_asset_parts SET data=X'',blob_hash=? WHERE asset=? AND start=? AND blob_hash IS NULL").bind(hash).bind(id).bind(pos).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        moved += n;
    }
    Ok(moved)
}

// Run before accepting requests. Failed copies leave the original bytes readable.
pub async fn initialize(s: &AppState) {
    if let Err(e) = collect_detached(s).await {
        tracing::warn!("Asset cleanup deferred: {e}");
    }
    match migrate(s).await {
        Ok(n) if n >= 1024 * 1024 => {
            if let Err(e) = sqlx::query("VACUUM").execute(s.db.pool()).await {
                tracing::warn!("Asset compaction deferred: {e}");
            }
        }
        Err(e) => tracing::warn!("Asset migration deferred: {e}"),
        _ => {}
    }
}

// Called before accepting uploads. Never follow linked directories or remove
// untracked files. Other teams may still reference the same chunk.
async fn collect_detached(s: &AppState) -> Result<()> {
    let root = s.config.read().await.data_dir.clone();
    let pending: Vec<String> = sqlx::query_scalar(
        "SELECT hash FROM channel_file_gc WHERE detached_at < unixepoch()-86400 LIMIT 1024",
    )
    .fetch_all(s.db.pool())
    .await?;
    for hash in pending {
        let mut tx = s.db.pool().begin().await?;
        sqlx::query("DELETE FROM channel_file_gc WHERE hash=?")
            .bind(&hash)
            .execute(&mut *tx)
            .await?;
        let in_use: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM channel_asset_parts WHERE blob_hash=?)",
        )
        .bind(&hash)
        .fetch_one(&mut *tx)
        .await?;
        if !in_use {
            let path = file(&root, &hash)?;
            if tokio::fs::try_exists(&path).await? {
                let expected = tokio::fs::canonicalize(&root).await?;
                ensure!(
                    tokio::fs::canonicalize(&path).await? == file(&expected, &hash)?,
                    "Unexpected asset location"
                );
                tokio::fs::remove_file(path).await?;
            }
        }
        tx.commit().await?;
    }
    Ok(())
}

// A portable database backup must also work without the source data directory.
pub(crate) async fn pack_backup(s: &AppState, path: &Path) -> Result<()> {
    use sqlx::Connection;
    let mut db = sqlx::SqliteConnection::connect_with(
        &sqlx::sqlite::SqliteConnectOptions::new().filename(path),
    )
    .await?;
    let refs: Vec<(String, i64, String)> = sqlx::query_as(
        "SELECT asset,start,blob_hash FROM channel_asset_parts WHERE blob_hash IS NOT NULL",
    )
    .fetch_all(&mut db)
    .await?;
    for (id, pos, hash) in refs {
        let bytes = read(s, &hash, 0, u64::MAX).await?;
        ensure!(
            hex::encode(Sha256::digest(&bytes)) == hash,
            "Backup asset integrity check failed"
        );
        sqlx::query(
            "UPDATE channel_asset_parts SET data=?,blob_hash=NULL WHERE asset=? AND start=?",
        )
        .bind(bytes)
        .bind(id)
        .bind(pos)
        .execute(&mut db)
        .await?;
    }
    db.close().await?;
    Ok(())
}

pub(crate) async fn report(
    axum::extract::State(state): axum::extract::State<AppState>,
    headers: axum::http::HeaderMap,
) -> Result<axum::Json<serde_json::Value>, crate::AppError> {
    let caller = crate::resolve_request_user(&state, &headers).await?;
    if !caller.is_admin {
        return Err(crate::AppError::forbidden("Administrator required"));
    }
    let db = state.db.pool();
    let (messages,content,tools,meta):(i64,i64,i64,i64)=sqlx::query_as("SELECT COUNT(*),coalesce(sum(length(CAST(content AS BLOB))),0),coalesce(sum(length(CAST(tool_calls_json AS BLOB))),0),coalesce(sum(length(CAST(metadata_json AS BLOB))),0) FROM cowork_transcript").fetch_one(db).await?;
    let (assets,music,attachments):(i64,i64,i64)=sqlx::query_as("SELECT count(*),coalesce(sum(bytes) FILTER(WHERE music=1),0),coalesce(sum(bytes) FILTER(WHERE music=0),0) FROM channel_assets WHERE complete=1").fetch_one(db).await?;
    let (runs,tokens,priced,usd):(i64,i64,i64,f64)=sqlx::query_as(
        "SELECT count(*),coalesce(sum(tokens),0),count(usd),coalesce(sum(usd),0.0) FROM cowork_run_totals"
    ).fetch_one(db).await?;
    let free: i64 = sqlx::query_scalar(
        "SELECT freelist_count*page_size FROM pragma_freelist_count,pragma_page_size",
    )
    .fetch_one(db)
    .await?;
    Ok(axum::Json(
        serde_json::json!({"messages":messages,"content":content,"tools":tools,"metadata":meta,"assets":assets,"music":music,"attachments":attachments,"reusable":free,"runs":runs,"tokens":tokens,"priced":priced,"usd":usd}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn migration_and_backup_roundtrip() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut cfg = vcore_core::AppConfig::from_env();
        cfg.data_dir = dir.path().to_owned();
        cfg.db_path = cfg.data_dir.join("cowork.db");
        if let Some(source) = std::env::var_os("VCORE_STORAGE_TEST_COPY") {
            std::fs::copy(source, &cfg.db_path)?;
        }
        let state = AppState::new(vcore_db::DbPool::open(&cfg.db_path).await?, cfg);
        let db = state.db.pool();
        sqlx::query("INSERT INTO cowork_teams(id,name,owner_id,created_at,updated_at) SELECT 'test-storage','Test',id,'now','now' FROM users LIMIT 1").execute(db).await?;
        sqlx::query("INSERT INTO channel_assets(id,team,sender,filename,mime,music,payload,bytes) VALUES('test-storage','test-storage','owner','test','text/plain',0,X'616263',3)").execute(db).await?;
        let total: i64 = sqlx::query_scalar("SELECT sum(length(payload)) FROM channel_assets")
            .fetch_one(db)
            .await?;
        initialize(&state).await;
        assert_eq!(migrate(&state).await?, 0);
        let hash: String = sqlx::query_scalar(
            "SELECT blob_hash FROM channel_asset_parts WHERE asset='test-storage'",
        )
        .fetch_one(db)
        .await?;
        assert_eq!(read(&state, &hash, 1, 2).await?, b"bc");
        let backup = dir.path().join("backup.db");
        sqlx::query("VACUUM INTO ?")
            .bind(backup.to_string_lossy().as_ref())
            .execute(db)
            .await?;
        pack_backup(&state, &backup).await?;
        let packed = vcore_db::DbPool::open(&backup).await?;
        let size: i64 = sqlx::query_scalar("SELECT sum(length(data)) FROM channel_asset_parts")
            .fetch_one(packed.pool())
            .await?;
        assert!(size >= total);
        let bytes: i64 = sqlx::query_scalar(
            "SELECT page_count*page_size FROM pragma_page_count,pragma_page_size",
        )
        .fetch_one(db)
        .await?;
        let ok: String = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_one(db)
            .await?;
        assert_eq!(ok, "ok");
        sqlx::query("DELETE FROM channel_assets WHERE id='test-storage'")
            .execute(db)
            .await?;
        sqlx::query("UPDATE channel_file_gc SET detached_at=0 WHERE hash=?")
            .bind(&hash)
            .execute(db)
            .await?;
        collect_detached(&state).await?;
        assert!(!file(dir.path(), &hash)?.exists());
        println!("original asset bytes {total}, database after migration {bytes}");
        Ok(())
    }
}
