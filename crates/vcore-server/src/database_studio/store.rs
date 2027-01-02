//! Persistent per-profile SQLite state store for Database Studio.
//! Keeps drafts, tabs, saved queries, query history, ER layouts, dashboards,
//! and AES-256-GCM encrypted connection secrets separate from the app DB.
use anyhow::{anyhow, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::path::Path;
use vcore_core::crypto::{open, seal};

fn open_store(dir: &Path) -> Result<Connection> {
    let folder = dir.join("database-studio");
    std::fs::create_dir_all(&folder)?;
    let db = Connection::open(folder.join("studio_state.db"))?;
    db.busy_timeout(std::time::Duration::from_secs(3))?;
    db.execute_batch(
        "PRAGMA journal_mode=WAL;
         PRAGMA synchronous=NORMAL;
         CREATE TABLE IF NOT EXISTS kv_store (
             owner TEXT NOT NULL,
             key TEXT NOT NULL,
             value_json TEXT NOT NULL,
             updated_at INTEGER NOT NULL,
             PRIMARY KEY (owner, key)
         );
         CREATE TABLE IF NOT EXISTS query_history (
             id TEXT PRIMARY KEY,
             owner TEXT NOT NULL,
             conn_id TEXT NOT NULL,
             name TEXT NOT NULL,
             sql TEXT NOT NULL,
             ms REAL NOT NULL,
             rows INTEGER NOT NULL,
             ok INTEGER NOT NULL,
             error TEXT NOT NULL DEFAULT '',
             created_at INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_history_owner_conn
             ON query_history(owner, conn_id, created_at DESC);
         CREATE TABLE IF NOT EXISTS secrets (
             owner TEXT NOT NULL,
             conn_id TEXT NOT NULL,
             kind TEXT NOT NULL,
             sealed TEXT NOT NULL,
             updated_at INTEGER NOT NULL,
             PRIMARY KEY (owner, conn_id, kind)
         );",
    )?;
    Ok(db)
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub(super) fn kv_get(dir: &Path, owner: &str, key: &str) -> Result<Value> {
    let db = open_store(dir)?;
    let raw: Option<String> = db
        .query_row(
            "SELECT value_json FROM kv_store WHERE owner = ?1 AND key = ?2",
            params![owner, key],
            |r| r.get(0),
        )
        .optional()?;
    match raw {
        Some(s) => Ok(serde_json::from_str(&s).unwrap_or(Value::Null)),
        None => Ok(Value::Null),
    }
}

pub(super) fn kv_put(dir: &Path, owner: &str, key: &str, value: &Value) -> Result<()> {
    let db = open_store(dir)?;
    let text = serde_json::to_string(value)?;
    db.execute(
        "INSERT INTO kv_store (owner, key, value_json, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(owner, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
        params![owner, key, text, now_ms()],
    )?;
    Ok(())
}

pub(super) fn kv_delete_prefix(dir: &Path, owner: &str, prefix: &str) -> Result<()> {
    let db = open_store(dir)?;
    let pattern = format!("{prefix}%");
    db.execute(
        "DELETE FROM kv_store WHERE owner = ?1 AND key LIKE ?2",
        params![owner, pattern],
    )?;
    Ok(())
}

pub(super) fn secret_save(
    dir: &Path,
    master_key: &[u8; 32],
    owner: &str,
    conn_id: &str,
    kind: &str,
    plaintext: &str,
) -> Result<()> {
    let db = open_store(dir)?;
    if plaintext.is_empty() {
        db.execute(
            "DELETE FROM secrets WHERE owner = ?1 AND conn_id = ?2 AND kind = ?3",
            params![owner, conn_id, kind],
        )?;
        return Ok(());
    }
    let sealed = seal(master_key, plaintext.as_bytes())?;
    db.execute(
        "INSERT INTO secrets (owner, conn_id, kind, sealed, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(owner, conn_id, kind) DO UPDATE SET sealed = excluded.sealed, updated_at = excluded.updated_at",
        params![owner, conn_id, kind, sealed, now_ms()],
    )?;
    Ok(())
}

pub(super) fn secret_load(
    dir: &Path,
    master_key: &[u8; 32],
    owner: &str,
    conn_id: &str,
    kind: &str,
) -> Result<Option<String>> {
    let db = open_store(dir)?;
    let sealed: Option<String> = db
        .query_row(
            "SELECT sealed FROM secrets WHERE owner = ?1 AND conn_id = ?2 AND kind = ?3",
            params![owner, conn_id, kind],
            |r| r.get(0),
        )
        .optional()?;
    let Some(s) = sealed else {
        return Ok(None);
    };
    let bytes = open(master_key, &s).map_err(|_| anyhow!("Stored credential could not be decrypted."))?;
    Ok(Some(String::from_utf8(bytes)?))
}

pub(super) fn secret_delete_conn(dir: &Path, owner: &str, conn_id: &str) -> Result<()> {
    let db = open_store(dir)?;
    db.execute(
        "DELETE FROM secrets WHERE owner = ?1 AND conn_id = ?2",
        params![owner, conn_id],
    )?;
    Ok(())
}

pub(super) fn secret_list_conns(dir: &Path, owner: &str) -> Result<Vec<Value>> {
    let db = open_store(dir)?;
    let mut stmt = db.prepare("SELECT conn_id, kind FROM secrets WHERE owner = ?1")?;
    let rows = stmt
        .query_map(params![owner], |r| {
            Ok(json!({
                "connId": r.get::<_, String>(0)?,
                "kind": r.get::<_, String>(1)?
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub(super) fn history_add(
    dir: &Path,
    owner: &str,
    conn_id: &str,
    id: &str,
    name: &str,
    sql: &str,
    ms: f64,
    rows: i64,
    ok: bool,
    error: &str,
) -> Result<()> {
    let db = open_store(dir)?;
    // Cap stored SQL per history entry at 64 KiB to keep state DB lean.
    let truncated_sql: String = sql.chars().take(65_536).collect();
    let truncated_err: String = error.chars().take(2_048).collect();
    db.execute(
        "INSERT OR REPLACE INTO query_history
         (id, owner, conn_id, name, sql, ms, rows, ok, error, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            id,
            owner,
            conn_id,
            name,
            truncated_sql,
            ms,
            rows,
            if ok { 1 } else { 0 },
            truncated_err,
            now_ms()
        ],
    )?;
    db.execute(
        "DELETE FROM query_history WHERE owner = ?1 AND conn_id = ?2 AND id NOT IN (
            SELECT id FROM query_history WHERE owner = ?1 AND conn_id = ?2
            ORDER BY created_at DESC LIMIT 500
         )",
        params![owner, conn_id],
    )?;
    Ok(())
}

pub(super) fn history_list(
    dir: &Path,
    owner: &str,
    conn_id: &str,
    search: &str,
    limit: i64,
) -> Result<Vec<Value>> {
    let db = open_store(dir)?;
    let lim = limit.clamp(1, 500);
    let mut out = Vec::new();
    if search.trim().is_empty() {
        let mut stmt = db.prepare(
            "SELECT id, name, sql, ms, rows, ok, error, created_at
             FROM query_history WHERE owner = ?1 AND conn_id = ?2
             ORDER BY created_at DESC LIMIT ?3",
        )?;
        let mut iter = stmt.query(params![owner, conn_id, lim])?;
        while let Some(r) = iter.next()? {
            out.push(json!({
                "id": r.get::<_, String>(0)?,
                "name": r.get::<_, String>(1)?,
                "sql": r.get::<_, String>(2)?,
                "ms": r.get::<_, f64>(3)?,
                "rows": r.get::<_, i64>(4)?,
                "ok": r.get::<_, i64>(5)? != 0,
                "error": r.get::<_, String>(6)?,
                "createdAt": r.get::<_, i64>(7)?,
            }));
        }
    } else {
        let pat = format!("%{}%", search.trim().to_lowercase());
        let mut stmt = db.prepare(
            "SELECT id, name, sql, ms, rows, ok, error, created_at
             FROM query_history
             WHERE owner = ?1 AND conn_id = ?2
               AND (lower(sql) LIKE ?3 OR lower(name) LIKE ?3)
             ORDER BY created_at DESC LIMIT ?4",
        )?;
        let mut iter = stmt.query(params![owner, conn_id, pat, lim])?;
        while let Some(r) = iter.next()? {
            out.push(json!({
                "id": r.get::<_, String>(0)?,
                "name": r.get::<_, String>(1)?,
                "sql": r.get::<_, String>(2)?,
                "ms": r.get::<_, f64>(3)?,
                "rows": r.get::<_, i64>(4)?,
                "ok": r.get::<_, i64>(5)? != 0,
                "error": r.get::<_, String>(6)?,
                "createdAt": r.get::<_, i64>(7)?,
            }));
        }
    }
    Ok(out)
}

pub(super) fn history_clear(dir: &Path, owner: &str, conn_id: &str) -> Result<()> {
    let db = open_store(dir)?;
    db.execute(
        "DELETE FROM query_history WHERE owner = ?1 AND conn_id = ?2",
        params![owner, conn_id],
    )?;
    Ok(())
}
