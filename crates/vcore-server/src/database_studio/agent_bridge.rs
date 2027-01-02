//! Scoped Database Studio AI agent bridge.
//!
//! Tracks active Database Studio sessions bound to specific Cowork threads so
//! `sql_*` tools are ONLY attached and runnable while the user is actively inside
//! Database Studio, and pushes live editor/result mutations back to the UI over
//! Socket.IO (`db_studio:sync`).
use super::*;
use regex::Regex;
use std::collections::HashSet;

#[derive(Clone)]
struct TabSnap {
    id: String,
    name: String,
    sql: String,
    prior: Option<String>,
    table: Option<String>,
    map: bool,
}

#[derive(Clone)]
struct StudioSession {
    session_id: String,
    owner: String,
    source: Value,
    sources: Vec<Value>,
    tabs: Vec<TabSnap>,
    active_tab_id: String,
    updated_at: Instant,
}

static SESSIONS: LazyLock<tokio::sync::Mutex<HashMap<String, StudioSession>>> =
    LazyLock::new(Default::default);

fn parse_tabs(val: &Value) -> Vec<TabSnap> {
    val.as_array()
        .map(|arr| {
            arr.iter()
                .map(|t| TabSnap {
                    id: field(t, "id").to_string(),
                    name: field(t, "name").to_string(),
                    sql: field(t, "sql").to_string(),
                    prior: t["prior"].as_str().map(str::to_string),
                    table: t["table"].as_str().map(str::to_string),
                    map: t["map"] == true,
                })
                .filter(|t| !t.id.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

pub(super) async fn register_context(owner: &str, args: &Value) -> Result<Value> {
    let thread_id = field(args, "threadId").to_string();
    ensure!(!thread_id.is_empty(), "threadId is required.");
    let session_id = field(args, "sessionId").to_string();
    let source = args["source"].clone();
    let sources = args["sources"].as_array().cloned().unwrap_or_default();
    let tabs = parse_tabs(&args["tabs"]);
    let active_tab_id = field(args, "activeTabId").to_string();
    let mut map = SESSIONS.lock().await;
    // Evict sessions idle > 6 hours
    map.retain(|_, s| s.updated_at.elapsed() < Duration::from_secs(6 * 3600));
    map.insert(
        thread_id,
        StudioSession {
            session_id,
            owner: owner.to_string(),
            source,
            sources,
            tabs,
            active_tab_id,
            updated_at: Instant::now(),
        },
    );
    Ok(json!({"ok": true}))
}

pub(super) async fn clear_context(args: &Value) -> Result<Value> {
    let thread_id = field(args, "threadId");
    let session_id = field(args, "sessionId");
    if !thread_id.is_empty() {
        let mut map = SESSIONS.lock().await;
        let should_remove = match map.get(thread_id) {
            Some(existing) => {
                session_id.is_empty()
                    || existing.session_id.is_empty()
                    || existing.session_id == session_id
            }
            None => false,
        };
        if should_remove {
            map.remove(thread_id);
        }
    }
    Ok(json!({"ok": true}))
}

fn describe_dialect(kind: &str) -> &'static str {
    match kind {
        "sqlserver" => "T-SQL (Microsoft SQL Server): quote identifiers with `[schema].[table]`, limit rows with `SELECT TOP (N)` or `OFFSET ... FETCH NEXT`, use `EXEC` for stored procedures, `ISNULL`/`COALESCE`, and `GETDATE()`.",
        "postgres" => "PostgreSQL: quote identifiers with `\"schema\".\"table\"`, limit rows with `LIMIT N`, use `COALESCE`, `NOW()`, and `CALL` for procedures.",
        "mysql" => "MySQL / MariaDB: quote identifiers with `` `table` ``, limit rows with `LIMIT N`, use `IFNULL`/`COALESCE`, `NOW()`, and `CALL` for stored procedures.",
        "odbc" => "ODBC data source: follow the target DSN driver's SQL dialect and inspect the catalog with `sql_schema` before assuming dialect extensions.",
        "access" => "Microsoft Access SQL (ACE/Jet): quote identifiers with `[table]` and `[column]`, limit rows with `SELECT TOP N` (Access does NOT support `LIMIT` or `OFFSET`), wrap date literals with `#yyyy-mm-dd#`, use `Nz(x, y)` or `IIf(IsNull(x), y, x)`, `Now()`, and note Access requires a `FROM` clause on `SELECT` queries.",
        _ => "SQLite: quote identifiers with `\"table\"`, limit rows with `LIMIT N`, use `IFNULL`/`COALESCE`, and `datetime('now')`.",
    }
}

fn describe_target(source: &Value) -> String {
    let kind = field(source, "kind");
    match kind {
        "local" => "Built-in personal SQLite database".to_string(),
        "sqlite" => {
            let path = field(source, "path");
            if path.is_empty() {
                "Local SQLite file".to_string()
            } else {
                format!("SQLite file `{path}`")
            }
        }
        "odbc" => {
            let dsn = field(source, "dsn");
            if dsn.is_empty() {
                "ODBC DSN".to_string()
            } else {
                format!("ODBC DSN `{dsn}`")
            }
        }
        "access" => {
            let path = field(source, "path");
            if path.is_empty() {
                "Local Microsoft Access file".to_string()
            } else {
                format!("Microsoft Access file `{path}`")
            }
        }
        _ => {
            let host = field(source, "host");
            let port = source["port"].as_u64().unwrap_or(0);
            let db = field(source, "database");
            let addr = if !host.is_empty() && port > 0 {
                format!("{host}:{port}")
            } else if !host.is_empty() {
                host.to_string()
            } else {
                "remote server".to_string()
            };
            if db.is_empty() {
                addr
            } else {
                format!("{addr} / database `{db}`")
            }
        }
    }
}

/// Returns a tailored Database Studio system instruction ONLY when `thread_id`
/// has an active Database Studio session; returns `None` for all other chats.
pub async fn agent_prompt_for_thread(thread_id: &str) -> Option<String> {
    let mut map = SESSIONS.lock().await;
    map.retain(|_, s| s.updated_at.elapsed() < Duration::from_secs(6 * 3600));
    let sess = map.get(thread_id)?;
    let name = field(&sess.source, "name");
    let engine = field(&sess.source, "engine");
    let kind = field(&sess.source, "kind");
    let env = field(&sess.source, "env");
    let target = describe_target(&sess.source);
    let dialect = describe_dialect(kind);
    let access_mode = if kind == "local"
        || (matches!(kind, "sqlite" | "access") && sess.source["writable"] != true)
    {
        "read-only"
    } else {
        "read/write"
    };
    let active_title = sess
        .tabs
        .iter()
        .find(|t| t.id == sess.active_tab_id)
        .map(|t| t.name.as_str())
        .unwrap_or("(none)");
    Some(format!(
        "## Database Studio Active Context\n\
         You are assisting the user directly inside VCORE Database Studio.\n\
         - Active connection: **{name}** (engine: **{engine}**, kind: `{kind}`, env: `{env}`, access: {access_mode})\n\
         - Target: {target}\n\
         - SQL dialect: {dialect}\n\
         - Configured connections: {} (use `sql_list_connections` to inspect them)\n\
         - Open tabs: {} (active tab: **{active_title}**)\n\
         - Use the `sql_*` tools to inspect real tables, columns, views, stored procedures, functions, indexes, and foreign keys before writing SQL.\n\
         - Always write SQL strictly matching the active engine's dialect ({engine} / `{kind}`).\n\
         - Use `sql_active_tab` / `sql_list_tabs` to see the user's current SQL draft.\n\
         - Use `sql_create_tab`, `sql_update_tab`, `sql_edit_tab`, `sql_focus_tab`, or `sql_revert_tab` to edit the query editor directly.\n\
         - Use `sql_read` for read-only SELECT analysis, `sql_explain` for execution plans, `sql_review` and `sql_validate` to verify SQL safety/schema, and `sql_execute` to run SQL and populate the results grid when permitted.\n\
         - Always report the exact connection and what changed or ran.",
        sess.sources.len(),
        sess.tabs.len()
    ))
}

fn emit_sync(state: &AppState, thread_id: &str, event: Value) {
    if let Some(ns) = state.io.as_ref().and_then(|io| io.of("/cowork")) {
        let mut payload = event;
        payload["threadId"] = json!(thread_id);
        let _ = ns.emit("db_studio:sync", &payload);
    }
}

async fn load_catalog(state: &AppState, sess: &StudioSession) -> Result<Vec<Value>> {
    let cfg = state.config.read().await;
    let dir = cfg.data_dir.clone();
    let app_path = cfg.db_path.clone();
    drop(cfg);
    let mut args = json!({ "op": "schema", "source": sess.source });
    hydrate_secrets(&dir, &state.master_key, &sess.owner, &mut args)?;
    let kind = field(&args["source"], "kind").to_string();
    let out = if matches!(kind.as_str(), "local" | "sqlite") {
        let stop = CancellationToken::new();
        tokio::task::spawn_blocking(move || sqlite::dispatch(&app_path, &dir, &args, stop)).await??
    } else {
        match tokio::time::timeout(Duration::from_secs(45), remote::dispatch(&args)).await {
            Ok(inner) => inner?,
            Err(_) => {
                if matches!(kind.as_str(), "sqlserver" | "odbc" | "access") {
                    remote::reset_windows_worker().await;
                }
                bail!("Schema fetch timed out after 45s.");
            }
        }
    };
    Ok(out["objects"].as_array().cloned().unwrap_or_default())
}

fn obj_full_name(o: &Value) -> String {
    let schema = field(o, "schema");
    let name = field(o, "name");
    if schema.is_empty() {
        name.to_string()
    } else {
        format!("{schema}.{name}")
    }
}

fn match_object<'a>(objects: &'a [Value], query: &str) -> Option<&'a Value> {
    let q = query.trim().trim_matches(|c| c == '"' || c == '`' || c == '[' || c == ']').to_lowercase();
    if q.is_empty() {
        return None;
    }
    objects
        .iter()
        .find(|o| obj_full_name(o).to_lowercase() == q)
        .or_else(|| objects.iter().find(|o| field(o, "name").to_lowercase() == q))
}

fn classify_sql(sql: &str) -> (&'static str, Vec<String>) {
    let clean = sql.trim().trim_end_matches(';').trim();
    let upper = clean.to_uppercase();
    let mut risks = Vec::new();
    let stype = if upper.contains("DROP ") || upper.contains("TRUNCATE ") {
        "DESTRUCTIVE"
    } else if upper.starts_with("CREATE ") || upper.starts_with("ALTER ") {
        "DDL"
    } else if upper.starts_with("INSERT ")
        || upper.starts_with("UPDATE ")
        || upper.starts_with("DELETE ")
        || upper.starts_with("MERGE ")
        || upper.starts_with("REPLACE ")
    {
        "WRITE"
    } else if upper.starts_with("SELECT ")
        || upper.starts_with("WITH ")
        || upper.starts_with("EXPLAIN ")
        || upper.starts_with("PRAGMA ")
        || upper.starts_with("SHOW ")
        || upper.starts_with("DESCRIBE ")
    {
        "READ"
    } else {
        "OTHER"
    };

    if (upper.contains("UPDATE ") || upper.contains("DELETE ")) && !upper.contains(" WHERE ") {
        risks.push("UPDATE/DELETE without a WHERE clause affects every row.".into());
    }
    if (upper.starts_with("SELECT ") || upper.starts_with("WITH "))
        && !upper.contains(" LIMIT ")
        && !upper.contains(" TOP ")
        && !upper.contains(" FETCH ")
        && !upper.contains(" WHERE ")
    {
        risks.push("Unbounded SELECT without LIMIT/TOP or WHERE may return many rows.".into());
    }
    if stype == "DESTRUCTIVE" {
        risks.push("Contains DROP or TRUNCATE which can permanently remove data or objects.".into());
    }
    if clean.contains(';') {
        risks.push("Contains multiple statements in one batch.".into());
    }
    (stype, risks)
}

fn strip_sql_comments_and_literals(sql: &str) -> String {
    let bytes = sql.as_bytes();
    let mut out = String::with_capacity(sql.len());
    let mut i = 0;
    while i < bytes.len() {
        if i + 1 < bytes.len() && bytes[i] == b'-' && bytes[i + 1] == b'-' {
            i += 2;
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            out.push(' ');
        } else if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(bytes.len());
            out.push(' ');
        } else if bytes[i] == b'\'' {
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\'' {
                    if i + 1 < bytes.len() && bytes[i + 1] == b'\'' {
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                i += 1;
            }
            out.push_str("''");
        } else {
            let ch = sql[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn is_readonly_sql(sql: &str) -> bool {
    let stripped = strip_sql_comments_and_literals(sql);
    let upper = stripped.trim().to_uppercase();
    let first_word = upper.split_whitespace().next().unwrap_or("");
    let ok_verb = matches!(
        first_word,
        "SELECT" | "WITH" | "EXPLAIN" | "PRAGMA" | "SHOW" | "DESCRIBE" | "DESC" | "VALUES"
    );
    if !ok_verb {
        return false;
    }
    let has_mutating = upper
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .any(|tok| {
            matches!(
                tok,
                "INSERT"
                    | "UPDATE"
                    | "DELETE"
                    | "DROP"
                    | "ALTER"
                    | "TRUNCATE"
                    | "CREATE"
                    | "MERGE"
                    | "REPLACE"
                    | "GRANT"
                    | "REVOKE"
                    | "EXEC"
                    | "EXECUTE"
            )
        });
    !has_mutating
}

async fn run_op_on_session(
    state: &AppState,
    sess: &StudioSession,
    op: &str,
    sql: &str,
    allow_write: bool,
) -> Result<Value> {
    let cfg = state.config.read().await;
    let dir = cfg.data_dir.clone();
    let app_path = cfg.db_path.clone();
    drop(cfg);
    let kind = field(&sess.source, "kind").to_string();
    let writable = allow_write
        && (kind != "local")
        && (!matches!(kind.as_str(), "sqlite" | "access") || sess.source["writable"] == true);
    let mut args = json!({
        "op": op,
        "source": sess.source,
        "sql": sql,
        "write": writable,
        "confirmed": true
    });
    hydrate_secrets(&dir, &state.master_key, &sess.owner, &mut args)?;
    let start = Instant::now();
    let mut out = if matches!(kind.as_str(), "local" | "sqlite") {
        let stop = CancellationToken::new();
        tokio::task::spawn_blocking(move || sqlite::dispatch(&app_path, &dir, &args, stop)).await??
    } else {
        match tokio::time::timeout(Duration::from_secs(60), remote::dispatch(&args)).await {
            Ok(inner) => inner?,
            Err(_) => {
                if matches!(kind.as_str(), "sqlserver" | "odbc" | "access") {
                    remote::reset_windows_worker().await;
                }
                bail!("Query timed out after 60s. Check the remote database before retrying.");
            }
        }
    };
    out["ms"] = json!((start.elapsed().as_secs_f64() * 10000.).round() / 10.);
    Ok(out)
}

async fn run_sql_on_session(
    state: &AppState,
    sess: &StudioSession,
    sql: &str,
    allow_write: bool,
) -> Result<Value> {
    run_op_on_session(state, sess, "query", sql, allow_write).await
}

fn cap_tool_results(out: &Value, max_rows: usize) -> Value {
    let results = out["results"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .map(|g| {
                    let rows = g["rows"].as_array().cloned().unwrap_or_default();
                    let total = rows.len();
                    let sliced: Vec<Value> = rows.into_iter().take(max_rows).collect();
                    json!({
                        "columns": g["columns"],
                        "rows": sliced,
                        "returnedRows": total,
                        "affected": g["affected"],
                        "truncated": g["truncated"] == true || total > max_rows
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    json!({ "results": results, "ms": out["ms"] })
}

fn resolve_tab_index(sess: &StudioSession, args: &Value) -> Result<usize> {
    let tid = field(args, "tabId").trim();
    if !tid.is_empty() {
        return sess
            .tabs
            .iter()
            .position(|t| t.id == tid)
            .ok_or_else(|| anyhow!("Tab `{tid}` not found."));
    }
    let title = field(args, "title").trim();
    if !title.is_empty() {
        let matches: Vec<usize> = sess
            .tabs
            .iter()
            .enumerate()
            .filter(|(_, t)| t.name == title)
            .map(|(i, _)| i)
            .collect();
        if matches.is_empty() {
            bail!("No tab titled \"{title}\".");
        }
        if matches.len() > 1 {
            bail!("Multiple tabs share title \"{title}\". Pass tabId from sql_list_tabs.");
        }
        return Ok(matches[0]);
    }
    sess.tabs
        .iter()
        .position(|t| t.id == sess.active_tab_id)
        .or_else(|| if sess.tabs.is_empty() { None } else { Some(0) })
        .ok_or_else(|| anyhow!("No open tab in Database Studio."))
}

pub async fn execute_agent_tool(
    state: &AppState,
    thread_id: &str,
    tool_name: &str,
    args: Value,
) -> Result<Value> {
    let sess = {
        let map = SESSIONS.lock().await;
        map.get(thread_id)
            .cloned()
            .ok_or_else(|| anyhow!("Database Studio is not open for this conversation."))?
    };
    let conn_label = format!(
        "{} ({})",
        field(&sess.source, "name"),
        field(&sess.source, "engine")
    );

    match tool_name {
        "sql_schema" => {
            let objects = load_catalog(state, &sess).await?;
            let q = field(&args, "filter").trim().to_lowercase();
            let mut tables = Vec::new();
            let mut views = Vec::new();
            let mut procedures = Vec::new();
            let mut functions = Vec::new();
            let mut indexes = Vec::new();
            let mut triggers = Vec::new();
            for o in &objects {
                let full = obj_full_name(o);
                if !q.is_empty() && !full.to_lowercase().contains(&q) {
                    continue;
                }
                match field(o, "type") {
                    "table" => tables.push(full),
                    "view" => views.push(full),
                    "procedure" => procedures.push(format!("{full}({})", field(o, "params"))),
                    "function" => functions.push(format!("{full}({})", field(o, "params"))),
                    "index" => indexes.push(full),
                    "trigger" => triggers.push(full),
                    _ => {}
                }
            }
            Ok(json!({
                "ok": true,
                "connection": conn_label,
                "tables": tables,
                "views": views,
                "procedures": procedures,
                "functions": functions,
                "indexes": indexes,
                "triggers": triggers
            }))
        }
        "sql_columns" => {
            let table = field(&args, "table");
            let objects = load_catalog(state, &sess).await?;
            let obj = match_object(&objects, table)
                .ok_or_else(|| anyhow!("Table or view `{table}` not found on {conn_label}."))?;
            Ok(json!({
                "ok": true,
                "connection": conn_label,
                "table": obj_full_name(obj),
                "type": obj["type"],
                "columns": obj["cols"]
            }))
        }
        "sql_object_definition" => {
            let name = field(&args, "name");
            let objects = load_catalog(state, &sess).await?;
            let obj = match_object(&objects, name)
                .ok_or_else(|| anyhow!("Object `{name}` not found on {conn_label}."))?;
            Ok(json!({
                "ok": true,
                "connection": conn_label,
                "name": obj_full_name(obj),
                "type": obj["type"],
                "params": obj["params"],
                "returns": obj["returns"],
                "ddl": obj["ddl"],
                "columns": obj["cols"]
            }))
        }
        "sql_relationships" => {
            let filter_tbl = field(&args, "table").trim().to_lowercase();
            let objects = load_catalog(state, &sess).await?;
            let mut rels = Vec::new();
            for o in &objects {
                let from_tbl = obj_full_name(o);
                if let Some(links) = o["links"].as_array() {
                    for l in links {
                        let to_tbl = field(l, "table");
                        if !filter_tbl.is_empty()
                            && from_tbl.to_lowercase() != filter_tbl
                            && field(o, "name").to_lowercase() != filter_tbl
                            && to_tbl.to_lowercase() != filter_tbl
                        {
                            continue;
                        }
                        rels.push(json!({
                            "fromTable": from_tbl,
                            "fromColumn": l["from"],
                            "toTable": to_tbl,
                            "toColumn": l["to"]
                        }));
                    }
                }
            }
            Ok(json!({
                "ok": true,
                "connection": conn_label,
                "count": rels.len(),
                "relationships": rels
            }))
        }
        "sql_indexes" => {
            let filter_tbl = field(&args, "table").trim().to_lowercase();
            let objects = load_catalog(state, &sess).await?;
            let list: Vec<Value> = objects
                .iter()
                .filter(|o| field(o, "type") == "index")
                .filter(|o| {
                    filter_tbl.is_empty()
                        || field(o, "table").to_lowercase() == filter_tbl
                        || obj_full_name(o).to_lowercase().contains(&filter_tbl)
                })
                .map(|o| {
                    json!({
                        "name": obj_full_name(o),
                        "table": o["table"],
                        "ddl": o["ddl"]
                    })
                })
                .collect();
            Ok(json!({ "ok": true, "connection": conn_label, "indexes": list }))
        }
        "sql_search" => {
            let term = field(&args, "term").trim().to_lowercase();
            ensure!(term.len() >= 2, "Provide at least 2 characters in term.");
            let objects = load_catalog(state, &sess).await?;
            let mut matches = Vec::new();
            for o in &objects {
                let full = obj_full_name(o);
                if full.to_lowercase().contains(&term) {
                    matches.push(json!({"kind": o["type"], "object": full}));
                }
                if let Some(cols) = o["cols"].as_array() {
                    for c in cols {
                        if field(c, "name").to_lowercase().contains(&term) {
                            matches.push(json!({
                                "kind": "column",
                                "object": full,
                                "column": c["name"],
                                "type": c["type"]
                            }));
                        }
                    }
                }
                if matches.len() >= 80 {
                    break;
                }
            }
            Ok(json!({ "ok": true, "connection": conn_label, "count": matches.len(), "matches": matches }))
        }
        "sql_table_stats" => {
            let top = args["top"].as_u64().unwrap_or(25).clamp(1, 50) as usize;
            let kind = field(&sess.source, "kind");
            if kind == "postgres" {
                let sql = format!(
                    "SELECT schemaname || '.' || relname AS table_name, n_live_tup AS estimated_rows, pg_total_relation_size(relid) / 1024 AS total_kb FROM pg_stat_user_tables ORDER BY n_live_tup DESC LIMIT {top}"
                );
                let out = run_sql_on_session(state, &sess, &sql, false).await?;
                return Ok(json!({"ok": true, "connection": conn_label, "stats": cap_tool_results(&out, top)}));
            }
            if kind == "mysql" {
                let sql = format!(
                    "SELECT table_name, table_rows AS estimated_rows, ROUND((data_length + index_length) / 1024) AS total_kb FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE' ORDER BY table_rows DESC LIMIT {top}"
                );
                let out = run_sql_on_session(state, &sess, &sql, false).await?;
                return Ok(json!({"ok": true, "connection": conn_label, "stats": cap_tool_results(&out, top)}));
            }
            if kind == "sqlserver" {
                let sql = format!(
                    "SELECT TOP ({top}) s.name + '.' + t.name AS table_name, \
                     SUM(CASE WHEN p.index_id IN (0,1) THEN p.rows ELSE 0 END) AS row_count, \
                     SUM(a.total_pages) * 8 AS total_kb \
                     FROM sys.tables t \
                     JOIN sys.schemas s ON s.schema_id = t.schema_id \
                     JOIN sys.partitions p ON p.object_id = t.object_id \
                     JOIN sys.allocation_units a ON a.container_id = p.partition_id \
                     GROUP BY s.name, t.name \
                     ORDER BY row_count DESC"
                );
                let out = run_sql_on_session(state, &sess, &sql, false).await?;
                return Ok(json!({"ok": true, "connection": conn_label, "stats": cap_tool_results(&out, top)}));
            }
            if kind == "odbc" || kind == "access" {
                let objects = load_catalog(state, &sess).await?;
                let rows: Vec<Value> = objects
                    .iter()
                    .filter(|o| field(o, "type") == "table")
                    .take(top)
                    .map(|o| {
                        let col_count = o["cols"].as_array().map(|c| c.len()).unwrap_or(0);
                        json!([obj_full_name(o), col_count])
                    })
                    .collect();
                return Ok(json!({
                    "ok": true,
                    "connection": conn_label,
                    "note": "This driver does not expose a universal row-count system catalog; returning discovered tables and column counts.",
                    "stats": {
                        "results": [{
                            "columns": ["table_name", "column_count"],
                            "rows": rows,
                            "returnedRows": rows.len(),
                            "affected": 0,
                            "truncated": false
                        }]
                    }
                }));
            }
            // SQLite: count rows for tables via safe batched UNION ALL (capped to 40 tables)
            let objects = load_catalog(state, &sess).await?;
            let tables: Vec<String> = objects
                .iter()
                .filter(|o| field(o, "type") == "table")
                .map(|o| field(o, "name").to_string())
                .take(40)
                .collect();
            if tables.is_empty() {
                return Ok(json!({"ok": true, "connection": conn_label, "tables": []}));
            }
            let union_sql = tables
                .iter()
                .map(|t| {
                    let esc_lit = t.replace('\'', "''");
                    let esc_id = t.replace('"', "\"\"");
                    format!("SELECT '{esc_lit}' AS table_name, COUNT(*) AS row_count FROM \"{esc_id}\"")
                })
                .collect::<Vec<_>>()
                .join(" UNION ALL ");
            let sql = format!("SELECT table_name, row_count FROM ({union_sql}) ORDER BY row_count DESC LIMIT {top}");
            let out = run_sql_on_session(state, &sess, &sql, false).await?;
            Ok(json!({"ok": true, "connection": conn_label, "stats": cap_tool_results(&out, top)}))
        }
        "sql_list_connections" => {
            let list: Vec<Value> = sess
                .sources
                .iter()
                .map(|s| {
                    json!({
                        "id": s["id"],
                        "name": s["name"],
                        "engine": s["engine"],
                        "kind": s["kind"],
                        "env": s["env"],
                        "host": s["host"],
                        "port": s["port"],
                        "database": s["database"],
                        "dsn": s["dsn"],
                        "writable": s["writable"],
                        "active": s["id"] == sess.source["id"]
                    })
                })
                .collect();
            Ok(json!({
                "ok": true,
                "activeConnection": conn_label,
                "activeKind": field(&sess.source, "kind"),
                "activeEngine": field(&sess.source, "engine"),
                "activeDatabase": field(&sess.source, "database"),
                "connections": list
            }))
        }
        "sql_review" => {
            let sql = field(&args, "sql");
            ensure!(!sql.trim().is_empty(), "sql is required.");
            let (stype, risks) = classify_sql(sql);
            Ok(json!({
                "ok": true,
                "connection": conn_label,
                "statementType": stype,
                "risks": risks,
                "verdict": if risks.is_empty() { "looks safe" } else { "review carefully" }
            }))
        }
        "sql_validate" => {
            let sql = field(&args, "sql");
            ensure!(!sql.trim().is_empty(), "sql is required.");
            let objects = load_catalog(state, &sess).await?;
            let known: HashSet<String> = objects
                .iter()
                .filter(|o| matches!(field(o, "type"), "table" | "view"))
                .flat_map(|o| [obj_full_name(o).to_lowercase(), field(o, "name").to_lowercase()])
                .collect();
            let re_tbl = Regex::new(r#"(?i)\b(?:from|join)\s+([`"\[\]A-Za-z0-9_.]+)(?:\s+(?:as\s+)?([A-Za-z_][A-Za-z0-9_]*))?"#)?;
            let mut refs = Vec::new();
            let mut missing_tables = Vec::new();
            let mut alias_map = HashMap::<String, String>::new();
            let keywords = [
                "on", "where", "inner", "left", "right", "full", "join", "cross", "order",
                "group", "having", "limit", "union", "set", "with", "top", "into", "nolock",
                "option", "fetch", "offset", "except", "intersect", "values", "output",
                "when", "then", "else", "end", "and", "or", "not", "in", "is", "null",
                "between", "like", "exists", "case", "distinct", "all", "by", "asc", "desc",
            ];
            for cap in re_tbl.captures_iter(sql) {
                let raw_tbl = cap[1].replace(['"', '`', '[', ']'], "");
                if raw_tbl.starts_with('(') {
                    continue;
                }
                refs.push(raw_tbl.clone());
                if !known.contains(&raw_tbl.to_lowercase()) {
                    missing_tables.push(raw_tbl.clone());
                }
                let alias = cap
                    .get(2)
                    .map(|m| m.as_str())
                    .filter(|a| !keywords.contains(&a.to_lowercase().as_str()))
                    .unwrap_or_else(|| raw_tbl.split('.').next_back().unwrap_or(&raw_tbl));
                alias_map.insert(alias.to_lowercase(), raw_tbl);
            }
            let re_col = Regex::new(r#"[`"\[]?([A-Za-z_][A-Za-z0-9_]*)[`"\]]?\.[`"\[]?([A-Za-z_][A-Za-z0-9_]*)[`"\]]?"#)?;
            let mut unknown_columns = Vec::new();
            for cap in re_col.captures_iter(sql) {
                let a = cap[1].to_lowercase();
                let c = cap[2].to_lowercase();
                if let Some(tbl) = alias_map.get(&a) {
                    if let Some(obj) = match_object(&objects, tbl) {
                        let has_col = obj["cols"]
                            .as_array()
                            .is_some_and(|arr| arr.iter().any(|col| field(col, "name").to_lowercase() == c));
                        if !has_col {
                            unknown_columns.push(format!("{}.{}", &cap[1], &cap[2]));
                        }
                    }
                }
            }
            Ok(json!({
                "ok": true,
                "connection": conn_label,
                "tables": refs,
                "missingTables": missing_tables,
                "unknownColumns": unknown_columns
            }))
        }
        "sql_explain" => {
            let sql = field(&args, "sql").trim();
            ensure!(!sql.is_empty(), "sql is required.");
            ensure!(is_readonly_sql(sql), "sql_explain accepts read-only SELECT/WITH queries only.");
            let kind = field(&sess.source, "kind");
            let out = match kind {
                "local" | "sqlite" => {
                    run_sql_on_session(state, &sess, &format!("EXPLAIN QUERY PLAN {sql}"), false).await?
                }
                "postgres" | "mysql" => {
                    run_sql_on_session(state, &sess, &format!("EXPLAIN {sql}"), false).await?
                }
                "sqlserver" => {
                    run_op_on_session(state, &sess, "explain", sql, false).await?
                }
                "odbc" => {
                    match run_sql_on_session(state, &sess, &format!("EXPLAIN {sql}"), false).await {
                        Ok(res) => res,
                        Err(e) => bail!("This ODBC driver did not accept `EXPLAIN`: {e}"),
                    }
                }
                "access" => {
                    bail!("Microsoft Access (ACE/Jet) does not support SQL EXPLAIN execution plans.");
                }
                _ => bail!("Unsupported database engine `{kind}` for sql_explain."),
            };
            Ok(json!({
                "ok": true,
                "connection": conn_label,
                "kind": kind,
                "plan": cap_tool_results(&out, 100)
            }))
        }
        "sql_read" => {
            let sql = field(&args, "sql").trim();
            ensure!(!sql.is_empty(), "sql is required.");
            ensure!(
                is_readonly_sql(sql),
                "sql_read accepts single read-only SELECT/WITH/PRAGMA/SHOW/DESCRIBE statements only. Use sql_execute for mutations."
            );
            let out = run_sql_on_session(state, &sess, sql, false).await?;
            Ok(json!({
                "ok": true,
                "connection": conn_label,
                "kind": field(&sess.source, "kind"),
                "engine": field(&sess.source, "engine"),
                "data": cap_tool_results(&out, 200)
            }))
        }
        "sql_list_tabs" => {
            let tabs: Vec<Value> = sess
                .tabs
                .iter()
                .map(|t| {
                    json!({
                        "id": t.id,
                        "title": t.name,
                        "isActive": t.id == sess.active_tab_id,
                        "isTable": t.table.is_some(),
                        "isMap": t.map,
                        "table": t.table,
                        "lines": t.sql.lines().count(),
                        "preview": t.sql.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(180).collect::<String>()
                    })
                })
                .collect();
            Ok(json!({"ok": true, "connection": conn_label, "tabs": tabs}))
        }
        "sql_active_tab" => {
            let idx = resolve_tab_index(&sess, &json!({}))?;
            let t = &sess.tabs[idx];
            Ok(json!({
                "ok": true,
                "connection": conn_label,
                "tab": {
                    "id": t.id,
                    "title": t.name,
                    "table": t.table,
                    "sql": t.sql
                }
            }))
        }
        "sql_create_tab" => {
            let title = field(&args, "title").trim();
            let title = if title.is_empty() { "AI Query" } else { title };
            let sql = field(&args, "sql");
            let focus = args["focus"] != false;
            let new_id = vcore_core::new_uuid_v7();
            {
                let mut map = SESSIONS.lock().await;
                if let Some(s) = map.get_mut(thread_id) {
                    s.tabs.push(TabSnap {
                        id: new_id.clone(),
                        name: title.to_string(),
                        sql: sql.to_string(),
                        prior: None,
                        table: None,
                        map: false,
                    });
                    if focus {
                        s.active_tab_id = new_id.clone();
                    }
                    s.updated_at = Instant::now();
                }
            }
            emit_sync(
                state,
                thread_id,
                json!({"action": "create_tab", "tabId": new_id, "title": title, "sql": sql, "focus": focus}),
            );
            Ok(json!({"ok": true, "connection": conn_label, "tab": {"id": new_id, "title": title}, "focused": focus}))
        }
        "sql_update_tab" => {
            let mut map = SESSIONS.lock().await;
            let s = map
                .get_mut(thread_id)
                .ok_or_else(|| anyhow!("Database Studio session expired."))?;
            let idx = resolve_tab_index(s, &args)?;
            let tab = &mut s.tabs[idx];
            let new_sql = args["sql"].as_str().map(str::to_string);
            let new_title = args["newTitle"]
                .as_str()
                .map(str::trim)
                .filter(|x| !x.is_empty())
                .map(str::to_string);
            if let Some(ref sql) = new_sql {
                if tab.prior.is_none() {
                    tab.prior = Some(tab.sql.clone());
                }
                tab.sql = sql.clone();
            }
            if let Some(ref t) = new_title {
                tab.name = t.clone();
            }
            let tab_id = tab.id.clone();
            let final_title = tab.name.clone();
            let final_sql = tab.sql.clone();
            s.updated_at = Instant::now();
            drop(map);
            emit_sync(
                state,
                thread_id,
                json!({"action": "update_tab", "tabId": tab_id, "title": final_title, "sql": final_sql}),
            );
            Ok(json!({"ok": true, "connection": conn_label, "tab": {"id": tab_id, "title": final_title}}))
        }
        "sql_edit_tab" => {
            let old_text = field(&args, "oldText");
            let new_text = field(&args, "newText");
            let replace_all = args["replaceAll"] == true;
            ensure!(!old_text.is_empty(), "oldText is required.");
            ensure!(old_text != new_text, "oldText and newText are identical.");
            let mut map = SESSIONS.lock().await;
            let s = map
                .get_mut(thread_id)
                .ok_or_else(|| anyhow!("Database Studio session expired."))?;
            let idx = resolve_tab_index(s, &args)?;
            let tab = &mut s.tabs[idx];
            let count = tab.sql.matches(old_text).count();
            ensure!(count > 0, "oldText not found in tab \"{}\". Read it with sql_active_tab first.", tab.name);
            ensure!(
                count == 1 || replace_all,
                "oldText matched {count} times in tab \"{}\". Include more context or pass replaceAll:true.",
                tab.name
            );
            if tab.prior.is_none() {
                tab.prior = Some(tab.sql.clone());
            }
            tab.sql = if replace_all {
                tab.sql.replace(old_text, new_text)
            } else {
                tab.sql.replacen(old_text, new_text, 1)
            };
            let tab_id = tab.id.clone();
            let final_title = tab.name.clone();
            let final_sql = tab.sql.clone();
            s.updated_at = Instant::now();
            drop(map);
            emit_sync(
                state,
                thread_id,
                json!({"action": "update_tab", "tabId": tab_id, "title": final_title, "sql": final_sql}),
            );
            Ok(json!({"ok": true, "connection": conn_label, "tab": {"id": tab_id, "title": final_title}, "replacements": if replace_all { count } else { 1 }}))
        }
        "sql_focus_tab" => {
            let mut map = SESSIONS.lock().await;
            let s = map
                .get_mut(thread_id)
                .ok_or_else(|| anyhow!("Database Studio session expired."))?;
            let idx = resolve_tab_index(s, &args)?;
            let tab_id = s.tabs[idx].id.clone();
            let title = s.tabs[idx].name.clone();
            s.active_tab_id = tab_id.clone();
            s.updated_at = Instant::now();
            drop(map);
            emit_sync(state, thread_id, json!({"action": "focus_tab", "tabId": tab_id}));
            Ok(json!({"ok": true, "tab": {"id": tab_id, "title": title}}))
        }
        "sql_revert_tab" => {
            let mut map = SESSIONS.lock().await;
            let s = map
                .get_mut(thread_id)
                .ok_or_else(|| anyhow!("Database Studio session expired."))?;
            let idx = resolve_tab_index(s, &args)?;
            let tab = &mut s.tabs[idx];
            let prior = tab
                .prior
                .take()
                .ok_or_else(|| anyhow!("No AI edit to revert on tab \"{}\".", tab.name))?;
            tab.sql = prior.clone();
            let tab_id = tab.id.clone();
            let title = tab.name.clone();
            s.updated_at = Instant::now();
            drop(map);
            emit_sync(state, thread_id, json!({"action": "revert_tab", "tabId": tab_id, "sql": prior}));
            Ok(json!({"ok": true, "tab": {"id": tab_id, "title": title}}))
        }
        "sql_execute" => {
            let sql = field(&args, "sql").trim();
            ensure!(!sql.is_empty(), "sql is required.");
            let out = run_sql_on_session(state, &sess, sql, true).await?;
            let tab_id = {
                let map = SESSIONS.lock().await;
                map.get(thread_id)
                    .and_then(|s| resolve_tab_index(s, &args).ok().map(|i| s.tabs[i].id.clone()))
                    .unwrap_or_else(|| sess.active_tab_id.clone())
            };
            // Push full result grid directly into Database Studio UI!
            emit_sync(
                state,
                thread_id,
                json!({
                    "action": "execution_result",
                    "tabId": tab_id,
                    "sql": sql,
                    "output": out
                }),
            );
            Ok(json!({
                "ok": true,
                "connection": conn_label,
                "kind": field(&sess.source, "kind"),
                "engine": field(&sess.source, "engine"),
                "tabId": tab_id,
                "execution": cap_tool_results(&out, 200)
            }))
        }
        _ => bail!("Unknown Database Studio tool: {tool_name}"),
    }
}
