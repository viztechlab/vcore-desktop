//! Native-only Database Studio. Never register on the shared HTTP router.
mod agent_bridge;
mod backup;
mod export;
mod remote;
mod sqlite;
mod store;
#[cfg(test)]
mod tests;

pub use agent_bridge::{agent_prompt_for_thread, execute_agent_tool};

use crate::{fetch_user_by_id, AppMode, AppState, AuthClaims};
use anyhow::{anyhow, bail, ensure, Result};
use jsonwebtoken::{decode, DecodingKey, Validation};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

static RUNS: LazyLock<Mutex<HashMap<String, CancellationToken>>> = LazyLock::new(Default::default);
const MAX_ROWS: usize = 10_000;
const MAX_ROWS_CAP: usize = 50_000;
const MAX_BYTES: usize = 32 * 1024 * 1024;

pub(super) fn query_row_limit(args: &Value) -> usize {
    args["maxRows"]
        .as_u64()
        .map(|n| (n as usize).clamp(100, MAX_ROWS_CAP))
        .unwrap_or(MAX_ROWS)
}

fn field<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or_default()
}

fn number(n: i64) -> Value {
    if n.unsigned_abs() > 9_007_199_254_740_991 {
        json!(n.to_string())
    } else {
        json!(n)
    }
}

/// Resolves the local owner identity for Database Studio.
///
/// Database Studio ALWAYS targets this machine's own local profile database
/// (`s.config.db_path`), never a remote Host's database:
/// - In `AppMode::Join`, the user is joined to someone else's Host, so we ignore
///   any remote Host token and bind directly to this user's own personal local DB.
/// - In `AppMode::Local`, we bind to the local profile owner.
/// - In `AppMode::Host`, only the signed-in Host administrator may open the Host DB.
async fn authorize(s: &AppState, token: Option<String>) -> Result<(String, AppMode)> {
    let mode = s.config.read().await.mode.clone();
    if matches!(mode, AppMode::Join) {
        let local_id: Option<String> = sqlx::query_scalar(
            "SELECT id FROM users WHERE is_active=1 ORDER BY is_admin DESC, created_at LIMIT 1",
        )
        .fetch_optional(s.db.pool())
        .await?;
        return Ok((local_id.unwrap_or_else(|| "personal".to_string()), mode));
    }
    if matches!(mode, AppMode::Host) {
        let t = token
            .filter(|t| !t.is_empty())
            .ok_or_else(|| anyhow!("Sign in as the host administrator."))?;
        let c = decode::<AuthClaims>(
            &t,
            &DecodingKey::from_secret(&s.master_key),
            &Validation::default(),
        )
        .map_err(|_| anyhow!("Please sign in again."))?
        .claims;
        ensure!(c.kind == "access", "Invalid session.");
        let u = fetch_user_by_id(s.db.pool(), &c.sub)
            .await
            .map_err(|_| anyhow!("Account unavailable."))?;
        ensure!(
            u.is_admin && u.is_active,
            "Host administrator access is required."
        );
        return Ok((c.sub, mode));
    }
    // AppMode::Local
    let id = if let Some(t) = token.filter(|t| !t.is_empty()) {
        if let Ok(decoded) = decode::<AuthClaims>(
            &t,
            &DecodingKey::from_secret(&s.master_key),
            &Validation::default(),
        ) {
            if decoded.claims.kind == "access" {
                decoded.claims.sub
            } else {
                bail!("Invalid session.");
            }
        } else {
            bail!("Please sign in again.");
        }
    } else {
        sqlx::query_scalar::<_, String>(
            "SELECT id FROM users WHERE is_active=1 ORDER BY is_admin DESC, created_at LIMIT 1",
        )
        .fetch_one(s.db.pool())
        .await?
    };
    let u = fetch_user_by_id(s.db.pool(), &id)
        .await
        .map_err(|_| anyhow!("Account unavailable."))?;
    ensure!(u.is_active, "Account unavailable.");
    Ok((id, mode))
}

/// Hydrates stored encrypted passwords into `args["source"]` in memory when not provided by UI.
fn hydrate_secrets(
    dir: &std::path::Path,
    master_key: &[u8; 32],
    owner: &str,
    args: &mut Value,
) -> Result<()> {
    let conn_id = args["source"]["id"].as_str().unwrap_or_default().to_string();
    if conn_id.is_empty() || conn_id == "local" {
        return Ok(());
    }
    let has_pwd = args["source"]["password"]
        .as_str()
        .is_some_and(|p| !p.is_empty());
    if !has_pwd {
        if let Some(pwd) = store::secret_load(dir, master_key, owner, &conn_id, "password")? {
            args["source"]["password"] = json!(pwd);
        }
    }
    Ok(())
}

pub async fn command(s: &AppState, token: Option<String>, mut args: Value) -> Result<Value> {
    let (owner, mode) = authorize(s, token).await?;
    let cfg = s.config.read().await;
    let dir = cfg.data_dir.clone();
    let path = cfg.db_path.clone();
    drop(cfg);
    let master_key = s.master_key;
    let op = field(&args, "op").to_string();

    match op.as_str() {
        "init" => {
            let key = hex::encode(<sha2::Sha256 as sha2::Digest>::digest(format!(
                "{}:{owner}",
                path.display()
            )));
            let dir_c = dir.clone();
            let owner_c = owner.clone();
            let secrets = tokio::task::spawn_blocking(move || {
                store::secret_list_conns(&dir_c, &owner_c)
            })
            .await??;
            let mode_str = match mode {
                AppMode::Local => "local",
                AppMode::Host => "host",
                AppMode::Join => "join",
            };
            return Ok(json!({
                "key": key,
                "windows": cfg!(windows),
                "mode": mode_str,
                "dbName": path.file_name().and_then(|n| n.to_str()).unwrap_or("cowork.db"),
                "storedSecrets": secrets
            }));
        }
        "state_get" => {
            let key = field(&args, "key").to_string();
            let dir_c = dir.clone();
            let owner_c = owner.clone();
            let val = tokio::task::spawn_blocking(move || store::kv_get(&dir_c, &owner_c, &key))
                .await??;
            return Ok(json!({"value": val}));
        }
        "state_put" => {
            let key = field(&args, "key").to_string();
            let val = args["value"].clone();
            let dir_c = dir.clone();
            let owner_c = owner.clone();
            tokio::task::spawn_blocking(move || store::kv_put(&dir_c, &owner_c, &key, &val))
                .await??;
            return Ok(json!({"ok": true}));
        }
        "state_delete_prefix" => {
            let prefix = field(&args, "prefix").to_string();
            let dir_c = dir.clone();
            let owner_c = owner.clone();
            tokio::task::spawn_blocking(move || {
                store::kv_delete_prefix(&dir_c, &owner_c, &prefix)
            })
            .await??;
            return Ok(json!({"ok": true}));
        }
        "secret_save" => {
            let conn_id = field(&args, "connId").to_string();
            let kind = {
                let k = field(&args, "kind");
                if k.is_empty() { "password" } else { k }.to_string()
            };
            let plaintext = field(&args, "secret").to_string();
            ensure!(!conn_id.is_empty() && conn_id != "local", "Invalid connection ID.");
            let dir_c = dir.clone();
            let owner_c = owner.clone();
            tokio::task::spawn_blocking(move || {
                store::secret_save(&dir_c, &master_key, &owner_c, &conn_id, &kind, &plaintext)
            })
            .await??;
            return Ok(json!({"ok": true}));
        }
        "secret_delete" => {
            let conn_id = field(&args, "connId").to_string();
            let dir_c = dir.clone();
            let owner_c = owner.clone();
            let cid = conn_id.clone();
            tokio::task::spawn_blocking(move || store::secret_delete_conn(&dir_c, &owner_c, &cid))
                .await??;
            remote::pool_close(&conn_id).await;
            return Ok(json!({"ok": true}));
        }
        "pool_close" => {
            let conn_id = field(&args, "connId").to_string();
            remote::pool_close(&conn_id).await;
            return Ok(json!({"ok": true}));
        }
        "agent_context" => {
            return agent_bridge::register_context(&owner, &args).await;
        }
        "agent_context_clear" => {
            return agent_bridge::clear_context(&args).await;
        }
        "history_list" => {
            let conn_id = field(&args, "connId").to_string();
            let search = field(&args, "search").to_string();
            let limit = args["limit"].as_i64().unwrap_or(150);
            let dir_c = dir.clone();
            let owner_c = owner.clone();
            let rows = tokio::task::spawn_blocking(move || {
                store::history_list(&dir_c, &owner_c, &conn_id, &search, limit)
            })
            .await??;
            return Ok(json!({"items": rows}));
        }
        "history_add" => {
            let conn_id = field(&args, "connId").to_string();
            let id = {
                let raw = field(&args, "id");
                if raw.is_empty() {
                    vcore_core::new_uuid_v7()
                } else {
                    raw.to_string()
                }
            };
            let name = field(&args, "name").to_string();
            let sql = field(&args, "sql").to_string();
            let ms = args["ms"].as_f64().unwrap_or(0.0);
            let rows = args["rows"].as_i64().unwrap_or(0);
            let ok = args["ok"] != false;
            let error = field(&args, "error").to_string();
            let dir_c = dir.clone();
            let owner_c = owner.clone();
            tokio::task::spawn_blocking(move || {
                store::history_add(&dir_c, &owner_c, &conn_id, &id, &name, &sql, ms, rows, ok, &error)
            })
            .await??;
            return Ok(json!({"ok": true}));
        }
        "history_clear" => {
            let conn_id = field(&args, "connId").to_string();
            let dir_c = dir.clone();
            let owner_c = owner.clone();
            tokio::task::spawn_blocking(move || store::history_clear(&dir_c, &owner_c, &conn_id))
                .await??;
            return Ok(json!({"ok": true}));
        }
        "backup" => {
            return crate::settings_tools::execute(
                s,
                json!({"action":"run","area":"database","data":{"operation":"backup"}}),
            )
            .await;
        }
        "backup_history" => {
            return backup::history_list(&dir, &owner, &args).await;
        }
        "backup_default_path" => {
            hydrate_secrets(&dir, &master_key, &owner, &mut args)?;
            return backup::default_path(&dir, &args).await;
        }
        "backup_browse" => {
            hydrate_secrets(&dir, &master_key, &owner, &mut args)?;
            return backup::browse(&dir, &args).await;
        }
        "restore_preview" => {
            hydrate_secrets(&dir, &master_key, &owner, &mut args)?;
            return backup::restore_preview(&dir, &args).await;
        }
        "backup_run" => {
            hydrate_secrets(&dir, &master_key, &owner, &mut args)?;
            return backup::run_backup(s, &path, &dir, &owner, &args).await;
        }
        "restore_run" => {
            hydrate_secrets(&dir, &master_key, &owner, &mut args)?;
            return backup::run_restore(&path, &dir, &owner, &args).await;
        }
        "backup_download" => {
            hydrate_secrets(&dir, &master_key, &owner, &mut args)?;
            return backup::download_backup(&dir, &args).await;
        }
        "backups" => {
            let mut files = Vec::new();
            let folder = dir.join("backups");
            if folder.exists() {
                for entry in std::fs::read_dir(folder)? {
                    let entry = entry?;
                    let name = entry.file_name().to_string_lossy().to_string();
                    if entry.file_type()?.is_file() && sqlite::backup_name(&name) {
                        files.push(json!({
                            "name": name,
                            "bytes": entry.metadata()?.len(),
                            "date": chrono::DateTime::<chrono::Utc>::from(entry.metadata()?.modified()?)
                        }));
                    }
                }
            }
            files.sort_by(|a, b| field(b, "date").cmp(field(a, "date")));
            return Ok(json!(files));
        }
        "stop" => {
            let id = format!("{owner}:{}", field(&args, "runId"));
            if let Some(c) = RUNS.lock().unwrap().get(&id) {
                c.cancel();
            }
            return Ok(Value::Null);
        }
        "tx_begin" => {
            hydrate_secrets(&dir, &master_key, &owner, &mut args)?;
            let kind = field(&args["source"], "kind");
            return if kind == "sqlite" {
                let owner_c = owner.clone();
                tokio::task::spawn_blocking(move || sqlite::tx_begin(&path, &owner_c, &args))
                    .await?
            } else {
                remote::tx_begin(&owner, &args).await
            };
        }
        "tx_commit" | "tx_rollback" => {
            let tx_id = field(&args, "txId").to_string();
            let commit = op == "tx_commit";
            return if tx_id.starts_with("sqtx:") {
                let owner_c = owner.clone();
                tokio::task::spawn_blocking(move || sqlite::tx_finish(&owner_c, &tx_id, commit))
                    .await?
            } else {
                remote::tx_finish(&owner, &tx_id, commit).await
            };
        }
        _ => {}
    }

    ensure!(
        matches!(
            op.as_str(),
            "query" | "explain" | "schema" | "copy" | "test" | "drivers" | "databases" | "export_stream"
        ),
        "Unknown database operation."
    );
    ensure!(
        field(&args, "sql").len() <= 1024 * 1024,
        "SQL exceeds the 1 MiB limit."
    );
    hydrate_secrets(&dir, &master_key, &owner, &mut args)?;

    let id = format!("{owner}:{}", field(&args, "runId"));
    let cancel = CancellationToken::new();
    {
        let mut runs = RUNS.lock().unwrap();
        ensure!(
            runs.len() < 6 && !runs.contains_key(&id),
            "Too many active queries."
        );
        runs.insert(id.clone(), cancel.clone());
    }
    let start = Instant::now();
    let tx_id = field(&args, "txId").to_string();
    let kind = field(&args["source"], "kind").to_string();

    let result: Result<Value> = async {
        if op == "export_stream" {
            return if matches!(kind.as_str(), "local" | "sqlite") {
                let signal = cancel.clone();
                tokio::task::spawn_blocking(move || sqlite::export_stream(&path, &args, signal))
                    .await?
            } else {
                let signal = cancel.clone();
                tokio::select! {
                    _ = cancel.cancelled() => {
                        if matches!(kind.as_str(), "sqlserver" | "odbc" | "access") {
                            remote::reset_windows_worker().await;
                        }
                        bail!("Export cancelled.");
                    }
                    res = tokio::time::timeout(Duration::from_secs(180), remote::export_stream(&args, signal)) => {
                        res.map_err(|_| anyhow!("Export timed out."))?
                    }
                }
            };
        }

        if op == "query" && !tx_id.is_empty() {
            return if tx_id.starts_with("sqtx:") {
                let signal = cancel.clone();
                let owner_c = owner.clone();
                tokio::task::spawn_blocking(move || sqlite::tx_query(&owner_c, &tx_id, &args, signal))
                    .await?
            } else {
                tokio::select! {
                    _ = cancel.cancelled() => bail!("Stopped. Check the remote transaction state before committing."),
                    res = tokio::time::timeout(Duration::from_secs(30), remote::tx_query(&owner, &tx_id, &args)) => {
                        res.map_err(|_| anyhow!("Query timed out."))?
                    }
                }
            };
        }

        if op == "copy" || (matches!(kind.as_str(), "local" | "sqlite") && op != "drivers") {
            let signal = cancel.clone();
            tokio::task::spawn_blocking(move || sqlite::dispatch(&path, &dir, &args, signal))
                .await?
        } else {
            tokio::select! {
                _ = cancel.cancelled() => {
                    if matches!(kind.as_str(), "sqlserver" | "odbc" | "access") {
                        remote::reset_windows_worker().await;
                    }
                    bail!("Stopped. Check the remote database before retrying a write.");
                }
                res = tokio::time::timeout(Duration::from_secs(60), remote::dispatch(&args)) => {
                    match res {
                        Ok(inner) => inner,
                        Err(_) => {
                            if matches!(kind.as_str(), "sqlserver" | "odbc" | "access") {
                                remote::reset_windows_worker().await;
                            }
                            bail!("Query timed out after 60s. Check the remote database before retrying.");
                        }
                    }
                }
            }
        }
    }
    .await;

    RUNS.lock().unwrap().remove(&id);
    let mut out = result?;
    out["ms"] = json!((start.elapsed().as_secs_f64() * 10000.).round() / 10.);
    Ok(out)
}
