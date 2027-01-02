use super::export::{ExportFormat, ExportWriter};
use super::*;
use rusqlite::{
    backup::Backup,
    hooks::{AuthAction, AuthContext, Authorization},
    limits::Limit,
    params_from_iter,
    types::{Value as SqlValue, ValueRef},
    Batch, Connection, OpenFlags,
};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

struct SqliteTx {
    conn: Connection,
    #[allow(dead_code)]
    path: PathBuf,
    last_used: Instant,
}

static SQLITE_TX: LazyLock<Mutex<HashMap<String, Arc<Mutex<SqliteTx>>>>> =
    LazyLock::new(Default::default);

/// Lightweight safety authorizer: allows full read access to all tables, columns,
/// views, indexes, triggers, functions, and read PRAGMAs; blocks only dynamic
/// native extension loading and unauthorized writes on read-only connections.
fn guard(conn: &Connection, write: bool) {
    conn.authorizer(Some(move |ctx: AuthContext<'_>| {
        use AuthAction::*;
        let ok = match ctx.action {
            Function { function_name } => !function_name.eq_ignore_ascii_case("load_extension"),
            Select | Recursive | Read { .. } | Pragma { .. } | Analyze { .. } => true,
            Transaction { .. } | Savepoint { .. } => false,
            Attach { .. } | Detach { .. } => write,
            _ => write,
        };
        if ok {
            Authorization::Allow
        } else {
            Authorization::Deny
        }
    }))
}

fn json_to_sql_value(v: &Value) -> SqlValue {
    match v {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(if *b { 1 } else { 0 }),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                SqlValue::Integer(i)
            } else if let Some(f) = n.as_f64() {
                SqlValue::Real(f)
            } else {
                SqlValue::Text(n.to_string())
            }
        }
        Value::String(s) => SqlValue::Text(s.clone()),
        _ => SqlValue::Text(v.to_string()),
    }
}

fn extract_params(args: &Value) -> Vec<SqlValue> {
    args["params"]
        .as_array()
        .map(|arr| arr.iter().map(json_to_sql_value).collect())
        .unwrap_or_default()
}

fn row_value(v: ValueRef<'_>) -> Result<Value> {
    Ok(match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(n) => number(n),
        ValueRef::Real(n) => json!(n),
        ValueRef::Text(bytes) => json!(std::str::from_utf8(bytes)?),
        ValueRef::Blob(bytes) => json!({"blob": bytes.len()}),
    })
}

fn catalog(db: &Connection) -> Result<Vec<Value>> {
    let mut objects = Vec::new();
    let mut q = db.prepare(
        "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name LIMIT 3000",
    )?;
    let mut rows = q.query([])?;
    while let Some(r) = rows.next()? {
        let kind: String = r.get(0)?;
        let name: String = r.get(1)?;
        let table: String = r.get(2)?;
        let mut cols = Vec::new();
        let mut links = Vec::new();
        if kind == "table" || kind == "view" {
            let mut fields =
                db.prepare("SELECT name,type,\"notnull\",dflt_value,pk FROM pragma_table_info(?)")?;
            let mut it = fields.query([&name])?;
            while let Some(c) = it.next()? {
                cols.push(json!({
                    "name": c.get::<_, String>(0)?,
                    "type": c.get::<_, String>(1)?,
                    "nullable": c.get::<_, i64>(2)? == 0,
                    "default": c.get::<_, Option<String>>(3)?,
                    "pk": c.get::<_, i64>(4)? > 0
                }));
            }
            let mut keys = db.prepare("SELECT * FROM pragma_foreign_key_list(?)")?;
            let mut it = keys.query([&name])?;
            while let Some(f) = it.next()? {
                links.push(json!({
                    "from": f.get::<_, String>(3)?,
                    "table": f.get::<_, String>(2)?,
                    "to": f.get::<_, Option<String>>(4)?
                }));
            }
        }
        let ddl = r.get::<_, Option<String>>(3)?.unwrap_or_default();
        objects.push(json!({
            "name": name,
            "type": kind,
            "table": table,
            "ddl": ddl,
            "cols": cols,
            "links": links
        }));
    }
    Ok(objects)
}

pub(super) fn backup_name(s: &str) -> bool {
    s.starts_with("cowork-")
        && s.ends_with(".db")
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
}

/// Creates a full, consistent editable working copy using SQLite's online Backup API,
/// preserving all tables, columns, views, indexes, triggers, and foreign keys.
fn copy_full(src: &Connection, dir: &Path, stop: CancellationToken) -> Result<Value> {
    let folder = dir.join("database-studio");
    std::fs::create_dir_all(&folder)?;
    let file = tempfile::NamedTempFile::new_in(&folder)?;
    let mut dest = Connection::open(file.path())?;
    {
        let backup = Backup::new(src, &mut dest)?;
        loop {
            if stop.is_cancelled() {
                bail!("Copy cancelled.");
            }
            let status = backup.step(256)?;
            if matches!(status, rusqlite::backup::StepResult::Done) {
                break;
            }
        }
    }
    drop(dest);
    let name = format!("copy-{}.db", vcore_core::new_uuid_v7());
    let path = folder.join(&name);
    file.persist_noclobber(&path)?;
    Ok(json!({"path": path, "name": name}))
}

fn open_validated(app: &Path, source: &Value, write: bool) -> Result<(Connection, bool, PathBuf)> {
    let local = field(source, "kind") == "local";
    let path = if local {
        app.to_owned()
    } else {
        let p = Path::new(field(source, "path"));
        ensure!(
            p.is_absolute() && p.is_file(),
            "Choose an existing SQLite database with an absolute path."
        );
        if write && same_file::is_same_file(app, p)? {
            bail!("Create an editable working copy instead of writing directly to the live application database.");
        }
        p.to_owned()
    };
    let flags = if write && !local {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    };
    let db = Connection::open_with_flags(&path, flags)?;
    db.busy_timeout(Duration::from_secs(2))?;
    db.execute_batch("PRAGMA foreign_keys=ON;")?;
    Ok((db, local, path))
}

fn run_batch(
    db: &Connection,
    sql: &str,
    bind_params: &[SqlValue],
    write: bool,
    single_row: bool,
    max_rows: usize,
) -> Result<Vec<Value>> {
    let mut batch = Batch::new(db, sql);
    let mut results = Vec::new();
    let mut bytes = 0;
    let mut count = 0;
    let mut stmt_idx = 0usize;
    while let Some(mut st) = batch.next()? {
        ensure!(results.len() < 64, "Use at most 64 statements per run.");
        ensure!(
            st.readonly() || write,
            "This connection is read-only. Open an editable copy or enable writes in connection settings."
        );
        let pcount = st.parameter_count();
        if pcount > 0 {
            ensure!(
                stmt_idx == 0 && bind_params.len() >= pcount,
                "Provide values for all SQL parameters."
            );
        }
        let columns = st
            .column_names()
            .iter()
            .map(|c| c.to_string())
            .collect::<Vec<_>>();
        let reads = st.readonly();
        let mut data = Vec::new();
        let mut cut = false;
        {
            let slice = if pcount > 0 {
                &bind_params[..pcount]
            } else {
                &[]
            };
            let mut cursor = st.query(params_from_iter(slice.iter()))?;
            while let Some(row) = cursor.next()? {
                if count >= max_rows {
                    cut = true;
                    if reads {
                        break;
                    } else {
                        continue;
                    }
                }
                let mut vals = Vec::with_capacity(columns.len());
                for i in 0..columns.len() {
                    let val = row_value(row.get_ref(i)?)?;
                    bytes += val.to_string().len() + 1;
                    ensure!(
                        bytes <= MAX_BYTES,
                        "Result exceeds 32 MiB. Select fewer columns or rows."
                    );
                    vals.push(val);
                }
                count += 1;
                data.push(vals);
            }
        }
        let changed = if reads { 0 } else { db.changes() };
        if single_row {
            ensure!(changed == 1, "Row changed or missing. Refresh and retry.");
        }
        results.push(json!({
            "columns": columns,
            "rows": data,
            "truncated": cut,
            "affected": changed
        }));
        stmt_idx += 1;
    }
    ensure!(!results.is_empty(), "Enter a statement to execute.");
    Ok(results)
}

fn evict_stale_tx() {
    let mut map = SQLITE_TX.lock().unwrap();
    let stale: Vec<String> = map
        .iter()
        .filter_map(|(k, v)| {
            v.try_lock().ok().and_then(|tx| {
                if tx.last_used.elapsed() > Duration::from_secs(900) {
                    Some(k.clone())
                } else {
                    None
                }
            })
        })
        .collect();
    for k in stale {
        if let Some(arc) = map.remove(&k) {
            if let Ok(tx) = arc.lock() {
                tx.conn
                    .authorizer(None::<fn(AuthContext<'_>) -> Authorization>);
                let _ = tx.conn.execute_batch("ROLLBACK");
            }
        }
    }
}

pub(super) fn tx_begin(app: &Path, owner: &str, args: &Value) -> Result<Value> {
    evict_stale_tx();
    let source = &args["source"];
    ensure!(
        field(source, "kind") == "sqlite" && source["writable"] == true,
        "Manual transactions require a writable external SQLite file or working copy."
    );
    let (db, _, path) = open_validated(app, source, true)?;
    db.set_limit(Limit::SQLITE_LIMIT_LENGTH, MAX_BYTES as i32);
    db.set_limit(Limit::SQLITE_LIMIT_COLUMN, 512);
    db.execute_batch("BEGIN IMMEDIATE")?;
    let tx_id = format!("sqtx:{owner}:{}", vcore_core::new_uuid_v7());
    let mut map = SQLITE_TX.lock().unwrap();
    ensure!(map.len() < 8, "Too many active transactions.");
    map.insert(
        tx_id.clone(),
        Arc::new(Mutex::new(SqliteTx {
            conn: db,
            path,
            last_used: Instant::now(),
        })),
    );
    Ok(json!({"txId": tx_id}))
}

pub(super) fn tx_finish(owner: &str, tx_id: &str, commit: bool) -> Result<Value> {
    let prefix = format!("sqtx:{owner}:");
    ensure!(tx_id.starts_with(&prefix), "Transaction not found.");
    let arc = SQLITE_TX
        .lock()
        .unwrap()
        .remove(tx_id)
        .ok_or_else(|| anyhow!("Transaction is no longer active."))?;
    let tx = arc.lock().unwrap();
    tx.conn
        .authorizer(None::<fn(AuthContext<'_>) -> Authorization>);
    tx.conn
        .execute_batch(if commit { "COMMIT" } else { "ROLLBACK" })?;
    Ok(json!({"committed": commit}))
}

pub(super) fn tx_query(
    owner: &str,
    tx_id: &str,
    args: &Value,
    stop: CancellationToken,
) -> Result<Value> {
    let prefix = format!("sqtx:{owner}:");
    ensure!(tx_id.starts_with(&prefix), "Transaction not found.");
    let arc = SQLITE_TX
        .lock()
        .unwrap()
        .get(tx_id)
        .cloned()
        .ok_or_else(|| anyhow!("Transaction is no longer active."))?;
    let mut tx = arc.lock().unwrap();
    tx.last_used = Instant::now();
    let until = Instant::now() + Duration::from_secs(15);
    let sig = stop.clone();
    tx.conn.progress_handler(
        2000,
        Some(move || sig.is_cancelled() || Instant::now() > until),
    );
    guard(&tx.conn, true);
    let bind_params = extract_params(args);
    let results = run_batch(
        &tx.conn,
        field(args, "sql"),
        &bind_params,
        true,
        args["singleRow"] == true,
        super::query_row_limit(args),
    )?;
    tx.conn
        .authorizer(None::<fn(AuthContext<'_>) -> Authorization>);
    tx.conn.progress_handler(0, None::<fn() -> bool>);
    Ok(json!({"results": results, "inTransaction": true}))
}

pub(super) fn export_stream(
    app: &Path,
    args: &Value,
    stop: CancellationToken,
) -> Result<Value> {
    let source = &args["source"];
    let (db, _, _) = open_validated(app, source, false)?;
    let until = Instant::now() + Duration::from_secs(120);
    let sig = stop.clone();
    db.progress_handler(
        2000,
        Some(move || sig.is_cancelled() || Instant::now() > until),
    );
    db.set_limit(Limit::SQLITE_LIMIT_LENGTH, MAX_BYTES as i32);
    db.set_limit(Limit::SQLITE_LIMIT_COLUMN, 512);
    guard(&db, false);

    let format = ExportFormat::parse(field(args, "format"))?;
    let target = Path::new(field(args, "path"));
    let table_name = field(args, "tableName");
    let escape_formulae = args["escapeFormulae"] != false;
    let mut writer = ExportWriter::new(target, format, table_name, "sqlite", escape_formulae)?;
    let bind_params = extract_params(args);

    let mut batch = Batch::new(&db, field(args, "sql"));
    let Some(mut st) = batch.next()? else {
        bail!("Enter a SELECT statement to export.");
    };
    ensure!(st.readonly(), "Streaming export supports read-only queries only.");
    let pcount = st.parameter_count();
    if pcount > 0 {
        ensure!(
            bind_params.len() >= pcount,
            "Provide values for all SQL parameters."
        );
    }
    let columns: Vec<String> = st.column_names().iter().map(|c| c.to_string()).collect();
    writer.set_columns(columns.clone())?;

    let slice = if pcount > 0 {
        &bind_params[..pcount]
    } else {
        &[]
    };
    let mut cursor = st.query(params_from_iter(slice.iter()))?;
    let mut vals = Vec::with_capacity(columns.len());
    while let Some(row) = cursor.next()? {
        if stop.is_cancelled() {
            bail!("Export cancelled.");
        }
        vals.clear();
        for i in 0..columns.len() {
            vals.push(row_value(row.get_ref(i)?)?);
        }
        writer.write_row(&vals)?;
    }
    let (saved, rows, bytes) = writer.finish()?;
    Ok(json!({
        "path": saved,
        "rows": rows,
        "bytes": bytes
    }))
}

pub(super) fn dispatch(
    app: &Path,
    dir: &Path,
    args: &Value,
    stop: CancellationToken,
) -> Result<Value> {
    let source = &args["source"];
    let op = field(args, "op");
    let backup = field(args, "backup");
    if op == "copy" {
        let path = if backup.is_empty() {
            app.to_owned()
        } else {
            ensure!(backup_name(backup), "Invalid snapshot.");
            let p = dir.join("backups").join(backup);
            ensure!(
                p.symlink_metadata()?.file_type().is_file(),
                "Invalid snapshot."
            );
            p
        };
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.busy_timeout(Duration::from_secs(2))?;
        return copy_full(&db, dir, stop);
    }

    let write = field(source, "kind") != "local"
        && source["writable"] == true
        && args["write"] == true
        && op == "query";
    let (db, _, _) = open_validated(app, source, write)?;
    let until = Instant::now() + Duration::from_secs(15);
    let sig = stop.clone();
    db.progress_handler(
        2000,
        Some(move || sig.is_cancelled() || Instant::now() > until),
    );
    if op == "test" {
        db.query_row("SELECT COUNT(*) FROM sqlite_schema", [], |_| Ok(()))?;
        return Ok(json!({}));
    }
    if op == "schema" {
        return Ok(json!({"objects": catalog(&db)?}));
    }
    db.set_limit(Limit::SQLITE_LIMIT_LENGTH, MAX_BYTES as i32);
    db.set_limit(Limit::SQLITE_LIMIT_COLUMN, 512);
    if write {
        db.execute_batch("BEGIN IMMEDIATE")?
    }
    guard(&db, write);
    let bind_params = extract_params(args);
    let results = run_batch(
        &db,
        field(args, "sql"),
        &bind_params,
        write,
        args["singleRow"] == true,
        super::query_row_limit(args),
    )?;
    if write {
        db.authorizer(None::<fn(AuthContext<'_>) -> Authorization>);
        ensure!(!stop.is_cancelled(), "Cancelled.");
        db.execute_batch("COMMIT")?
    }
    Ok(json!({"results": results}))
}
