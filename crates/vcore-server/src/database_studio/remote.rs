//! Pooled remote database execution, full catalog (including stored procedures & functions),
//! manual transaction sessions, SSH port-forwarding tunnels, and streaming file export.
use super::export::{ExportFormat, ExportWriter};
use super::*;
use futures_util::TryStreamExt;
use sha2::{Digest, Sha256};
use sqlx::{
    mysql::{MySqlConnectOptions, MySqlPool, MySqlPoolOptions, MySqlSslMode},
    pool::PoolConnection,
    postgres::{PgConnectOptions, PgPool, PgPoolOptions, PgSslMode},
    Column, Either, Executor, MySql, Postgres, Row, TypeInfo,
};
use std::path::Path;

// PostgreSQL catalog queries (columns+PK+nullable+default, FKs, routines, indexes, triggers)
const PG_COLS: &str = "
SELECT n.nspname AS table_schema,
       c.relname AS table_name,
       a.attname AS column_name,
       pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type,
       CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'VIEW' ELSE 'BASE TABLE' END AS table_type,
       COALESCE(EXISTS (
         SELECT 1 FROM pg_index ix
         WHERE ix.indrelid = c.oid AND ix.indisprimary AND a.attnum = ANY(ix.indkey)
       ), false)::text AS is_pk,
       (NOT a.attnotnull)::text AS is_nullable,
       pg_get_expr(ad.adbin, ad.adrelid) AS column_default
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
LEFT JOIN pg_attrdef ad ON ad.adrelid = c.oid AND ad.adnum = a.attnum
WHERE c.relkind IN ('r','p','v','m','f')
  AND n.nspname NOT IN ('pg_catalog','information_schema','pg_toast')
ORDER BY n.nspname, c.relname, a.attnum
LIMIT 20000";

const PG_FKS: &str = "
SELECT ns.nspname AS src_schema,
       src.relname AS src_table,
       sa.attname AS src_col,
       tn.nspname AS dst_schema,
       dst.relname AS dst_table,
       da.attname AS dst_col
FROM pg_constraint con
JOIN pg_class src ON src.oid = con.conrelid
JOIN pg_namespace ns ON ns.oid = src.relnamespace
JOIN pg_class dst ON dst.oid = con.confrelid
JOIN pg_namespace tn ON tn.oid = dst.relnamespace
JOIN unnest(con.conkey) WITH ORDINALITY AS sk(attnum, ord) ON true
JOIN unnest(con.confkey) WITH ORDINALITY AS dk(attnum, ord) ON dk.ord = sk.ord
JOIN pg_attribute sa ON sa.attrelid = src.oid AND sa.attnum = sk.attnum
JOIN pg_attribute da ON da.attrelid = dst.oid AND da.attnum = dk.attnum
WHERE con.contype = 'f'
  AND ns.nspname NOT IN ('pg_catalog','information_schema')
LIMIT 5000";

const PG_ROUTINES: &str = "
SELECT n.nspname AS routine_schema,
       p.proname AS routine_name,
       CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END AS routine_type,
       pg_catalog.pg_get_function_identity_arguments(p.oid) AS args,
       CASE WHEN p.prokind = 'p' THEN '' ELSE pg_catalog.pg_get_function_result(p.oid) END AS ret,
       COALESCE(pg_catalog.pg_get_functiondef(p.oid), '') AS ddl
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname NOT IN ('pg_catalog','information_schema')
  AND p.prokind IN ('f','p')
ORDER BY n.nspname, p.proname
LIMIT 2000";

const PG_INDEXES: &str = "
SELECT schemaname, tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname NOT IN ('pg_catalog','information_schema')
ORDER BY schemaname, tablename, indexname
LIMIT 3000";

const PG_TRIGGERS: &str = "
SELECT n.nspname, c.relname, t.tgname, pg_get_triggerdef(t.oid)
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE NOT t.tgisinternal AND n.nspname NOT IN ('pg_catalog','information_schema')
ORDER BY n.nspname, c.relname, t.tgname
LIMIT 2000";

// MySQL / MariaDB / TiDB catalog queries
const MY_COLS: &str = "
SELECT c.table_schema,
       c.table_name,
       c.column_name,
       c.column_type,
       t.table_type,
       CASE WHEN c.column_key = 'PRI' THEN '1' ELSE '0' END AS is_pk,
       CASE WHEN c.is_nullable = 'YES' THEN '1' ELSE '0' END AS is_nullable,
       c.column_default
FROM information_schema.columns c
JOIN information_schema.tables t
  ON t.table_schema = c.table_schema AND t.table_name = c.table_name
WHERE c.table_schema = DATABASE()
ORDER BY c.table_name, c.ordinal_position
LIMIT 20000";

const MY_FKS: &str = "
SELECT table_schema, table_name, column_name,
       referenced_table_schema, referenced_table_name, referenced_column_name
FROM information_schema.key_column_usage
WHERE table_schema = DATABASE() AND referenced_table_name IS NOT NULL
LIMIT 5000";

const MY_ROUTINES: &str = "
SELECT r.routine_schema,
       r.routine_name,
       LOWER(r.routine_type) AS routine_type,
       COALESCE((
         SELECT GROUP_CONCAT(CONCAT(COALESCE(p.parameter_mode,''), ' ', COALESCE(p.parameter_name,''), ' ', p.dtd_identifier)
                ORDER BY p.ordinal_position SEPARATOR ', ')
         FROM information_schema.parameters p
         WHERE p.specific_schema = r.routine_schema
           AND p.specific_name = r.specific_name
           AND p.ordinal_position > 0
       ), '') AS args,
       COALESCE(r.dtd_identifier, '') AS ret,
       COALESCE(r.routine_definition, '') AS ddl
FROM information_schema.routines r
WHERE r.routine_schema = DATABASE()
ORDER BY r.routine_name
LIMIT 2000";

const MY_INDEXES: &str = "
SELECT table_schema, table_name, index_name,
       CONCAT(CASE WHEN non_unique = 0 THEN 'UNIQUE ' ELSE '' END, 'INDEX ', index_name,
              ' ON ', table_name, ' (', GROUP_CONCAT(column_name ORDER BY seq_in_index SEPARATOR ', '), ')') AS ddl
FROM information_schema.statistics
WHERE table_schema = DATABASE()
GROUP BY table_schema, table_name, index_name, non_unique
ORDER BY table_name, index_name
LIMIT 3000";

const MY_TRIGGERS: &str = "
SELECT trigger_schema, event_object_table, trigger_name,
       CONCAT('CREATE TRIGGER ', trigger_name, ' ', action_timing, ' ', event_manipulation,
              ' ON ', event_object_table, ' FOR EACH ROW ', action_statement) AS ddl
FROM information_schema.triggers
WHERE trigger_schema = DATABASE()
ORDER BY trigger_name
LIMIT 2000";

// SQL Server multi-resultset catalog query (tables+cols+PK, FKs, procedures+functions, indexes+triggers)
const MS_SCHEMA_BATCH: &str = "
SELECT TOP (20000)
  s.name AS table_schema,
  o.name AS table_name,
  c.name AS column_name,
  (ty.name COLLATE DATABASE_DEFAULT) + CASE
    WHEN ty.name IN ('varchar','nvarchar','char','nchar','varbinary') THEN N'(' + CASE WHEN c.max_length = -1 THEN N'MAX' ELSE CAST(CASE WHEN ty.name LIKE 'n%' THEN c.max_length/2 ELSE c.max_length END AS NVARCHAR(10)) END + N')'
    WHEN ty.name IN ('decimal','numeric') THEN N'(' + CAST(c.precision AS NVARCHAR(10)) + N',' + CAST(c.scale AS NVARCHAR(10)) + N')'
    ELSE N'' END AS data_type,
  CASE o.type WHEN 'V' THEN N'VIEW' ELSE N'BASE TABLE' END AS table_type,
  CASE WHEN EXISTS (
    SELECT 1 FROM sys.indexes ix
    JOIN sys.index_columns ic ON ic.object_id = ix.object_id AND ic.index_id = ix.index_id
    WHERE ix.object_id = o.object_id AND ix.is_primary_key = 1 AND ic.column_id = c.column_id
  ) THEN 1 ELSE 0 END AS is_pk,
  CAST(c.is_nullable AS INT) AS is_nullable,
  dc.definition AS column_default
FROM sys.objects o
JOIN sys.schemas s ON s.schema_id = o.schema_id
JOIN sys.columns c ON c.object_id = o.object_id
JOIN sys.types ty ON ty.user_type_id = c.user_type_id
LEFT JOIN sys.default_constraints dc ON dc.object_id = c.default_object_id
WHERE o.type IN ('U','V') AND o.is_ms_shipped = 0
ORDER BY s.name, o.name, c.column_id;

SELECT TOP (5000)
  ps.name AS src_schema, pt.name AS src_table, pc.name AS src_col,
  rs.name AS dst_schema, rt.name AS dst_table, rc.name AS dst_col
FROM sys.foreign_key_columns fkc
JOIN sys.tables pt ON pt.object_id = fkc.parent_object_id
JOIN sys.schemas ps ON ps.schema_id = pt.schema_id
JOIN sys.columns pc ON pc.object_id = pt.object_id AND pc.column_id = fkc.parent_column_id
JOIN sys.tables rt ON rt.object_id = fkc.referenced_object_id
JOIN sys.schemas rs ON rs.schema_id = rt.schema_id
JOIN sys.columns rc ON rc.object_id = rt.object_id AND rc.column_id = fkc.referenced_column_id;

SELECT TOP (2000)
  s.name AS routine_schema,
  o.name AS routine_name,
  CASE o.type WHEN 'P' THEN N'procedure' ELSE N'function' END AS routine_type,
  ISNULL(STUFF((
    SELECT N', ' + (p.name COLLATE DATABASE_DEFAULT) + N' ' + (CAST(TYPE_NAME(p.user_type_id) AS NVARCHAR(128)) COLLATE DATABASE_DEFAULT) + CASE WHEN p.is_output = 1 THEN N' OUTPUT' ELSE N'' END
    FROM sys.parameters p
    WHERE p.object_id = o.object_id AND p.parameter_id > 0
    ORDER BY p.parameter_id
    FOR XML PATH(''), TYPE).value('.', 'NVARCHAR(MAX)'), 1, 2, N''), N'') AS args,
  N'' AS ret,
  ISNULL(m.definition, N'') COLLATE DATABASE_DEFAULT AS ddl
FROM sys.objects o
JOIN sys.schemas s ON s.schema_id = o.schema_id
LEFT JOIN sys.sql_modules m ON m.object_id = o.object_id
WHERE o.type IN ('P','FN','IF','TF') AND o.is_ms_shipped = 0
ORDER BY s.name, o.name;

SELECT TOP (3000)
  s.name COLLATE DATABASE_DEFAULT AS schema_name,
  t.name COLLATE DATABASE_DEFAULT AS table_name,
  i.name COLLATE DATABASE_DEFAULT AS obj_name,
  N'index' AS obj_type,
  N'CREATE ' + CASE WHEN i.is_unique = 1 THEN N'UNIQUE ' ELSE N'' END + (i.type_desc COLLATE DATABASE_DEFAULT) + N' INDEX ' + (QUOTENAME(i.name) COLLATE DATABASE_DEFAULT) + N' ON ' + (QUOTENAME(s.name) COLLATE DATABASE_DEFAULT) + N'.' + (QUOTENAME(t.name) COLLATE DATABASE_DEFAULT) AS ddl
FROM sys.indexes i
JOIN sys.tables t ON t.object_id = i.object_id
JOIN sys.schemas s ON s.schema_id = t.schema_id
WHERE i.name IS NOT NULL AND t.is_ms_shipped = 0
UNION ALL
SELECT TOP (2000)
  s.name COLLATE DATABASE_DEFAULT,
  t.name COLLATE DATABASE_DEFAULT,
  tr.name COLLATE DATABASE_DEFAULT,
  N'trigger',
  ISNULL(m.definition, N'') COLLATE DATABASE_DEFAULT
FROM sys.triggers tr
JOIN sys.tables t ON t.object_id = tr.parent_id
JOIN sys.schemas s ON s.schema_id = t.schema_id
LEFT JOIN sys.sql_modules m ON m.object_id = tr.object_id
WHERE tr.is_ms_shipped = 0;";

enum CachedPoolKind {
    Pg(PgPool),
    My(MySqlPool),
}

struct CachedPool {
    conn_id: String,
    kind: CachedPoolKind,
    last_used: Instant,
}

enum RemoteTxConn {
    Pg(PoolConnection<Postgres>),
    My(PoolConnection<MySql>),
}

struct RemoteTx {
    conn_id: String,
    conn: RemoteTxConn,
    last_used: Instant,
}

struct SshTunnel {
    conn_id: String,
    local_port: u16,
    child: tokio::process::Child,
    last_used: Instant,
}

static POOLS: LazyLock<tokio::sync::Mutex<HashMap<String, CachedPool>>> =
    LazyLock::new(Default::default);
static REMOTE_TX: LazyLock<tokio::sync::Mutex<HashMap<String, RemoteTx>>> =
    LazyLock::new(Default::default);
static SSH_TUNNELS: LazyLock<tokio::sync::Mutex<HashMap<String, SshTunnel>>> =
    LazyLock::new(Default::default);

fn cell(s: Option<String>, ty: &str) -> Value {
    let Some(text) = s else { return Value::Null };
    match ty {
        "INT2" | "INT4" | "INT8" | "SMALLINT" | "INT" | "BIGINT" | "TINYINT" | "INTEGER" => {
            if let Ok(n) = text.parse() {
                return number(n);
            }
        }
        "FLOAT4" | "FLOAT8" | "FLOAT" | "DOUBLE" => {
            if let Ok(n) = text.parse::<f64>() {
                return json!(n);
            }
        }
        "BOOL" | "BOOLEAN" => {
            if text == "t" || text == "true" {
                return Value::Bool(true);
            }
            if text == "f" || text == "false" {
                return Value::Bool(false);
            }
        }
        _ => {}
    }
    Value::String(text)
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_i64().unwrap_or(0) != 0,
        Value::String(s) => matches!(s.as_str(), "1" | "true" | "t" | "YES" | "yes"),
        _ => false,
    }
}

macro_rules! collect_rows {
    ($exec:expr, $sql:expr, $limit:expr) => {{
        let mut stream = $exec.fetch_many($sql);
        let mut results = Vec::new();
        let mut rows = Vec::<Vec<Value>>::new();
        let mut columns = Vec::<String>::new();
        let mut count = 0usize;
        let mut bytes = 0usize;
        let mut cut = false;
        while let Some(item) = stream.try_next().await? {
            match item {
                Either::Left(done) => {
                    ensure!(results.len() < 64, "Too many result sets.");
                    results.push(json!({
                        "rows": rows,
                        "columns": columns,
                        "affected": done.rows_affected(),
                        "truncated": cut
                    }));
                    rows.clear();
                    columns.clear();
                    cut = false;
                }
                Either::Right(row) => {
                    if count >= $limit {
                        cut = true;
                        continue;
                    }
                    if columns.is_empty() {
                        columns = row.columns().iter().map(|c| c.name().to_string()).collect();
                    }
                    let mut values = Vec::with_capacity(columns.len());
                    for (i, col) in row.columns().iter().enumerate() {
                        let v = match row.try_get_unchecked::<Option<String>, _>(i) {
                            Ok(text) => cell(text, col.type_info().name()),
                            Err(_) => json!({"binary": true}),
                        };
                        bytes += v.to_string().len() + 1;
                        ensure!(bytes <= MAX_BYTES, "Result too large. Narrow the query.");
                        values.push(v);
                    }
                    count += 1;
                    rows.push(values);
                }
            }
        }
        json!({"results": results})
    }};
}

fn pool_fingerprint(kind: &str, host: &str, port: u16, user: &str, db: &str, tls: bool, pwd: &str) -> String {
    let mut h = Sha256::new();
    h.update(format!("{kind}|{host}|{port}|{user}|{db}|{tls}|{pwd}").as_bytes());
    hex::encode(h.finalize())
}

pub(super) async fn resolve_endpoint(src: &Value) -> Result<(String, u16)> {
    let host = field(src, "host").to_string();
    let port = u16::try_from(src["port"].as_u64().unwrap_or(0))?;
    let ssh = &src["ssh"];
    if ssh["enabled"] != true {
        return Ok((host, port));
    }
    let ssh_host = field(ssh, "host");
    let ssh_user = field(ssh, "user");
    let ssh_port = u16::try_from(ssh["port"].as_u64().unwrap_or(22))?;
    let key_path = field(ssh, "keyPath");
    ensure!(
        !ssh_host.is_empty() && !ssh_user.is_empty(),
        "SSH tunnel requires an SSH host and username."
    );
    let tunnel_key = format!("{ssh_user}@{ssh_host}:{ssh_port}->{host}:{port}|{key_path}");
    let mut guard = SSH_TUNNELS.lock().await;
    if let Some(t) = guard.get_mut(&tunnel_key) {
        if t.child.try_wait()?.is_none() {
            t.last_used = Instant::now();
            return Ok(("127.0.0.1".to_string(), t.local_port));
        }
        guard.remove(&tunnel_key);
    }
    let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
    let local_port = listener.local_addr()?.port();
    drop(listener);

    #[cfg(windows)]
    let ssh_bin = std::env::var_os("SystemRoot")
        .map(|r| std::path::PathBuf::from(r).join("System32/OpenSSH/ssh.exe"))
        .filter(|p| p.is_file())
        .unwrap_or_else(|| std::path::PathBuf::from("ssh"));
    #[cfg(not(windows))]
    let ssh_bin = std::path::PathBuf::from("ssh");

    let mut cmd = tokio::process::Command::new(ssh_bin);
    cmd.args([
        "-N",
        "-o",
        "ExitOnForwardFailure=yes",
        "-o",
        "StrictHostKeyChecking=accept-new",
        "-o",
        "BatchMode=yes",
        "-o",
        "ServerAliveInterval=30",
        "-p",
        &ssh_port.to_string(),
        "-L",
        &format!("127.0.0.1:{local_port}:{host}:{port}"),
    ]);
    if !key_path.is_empty() {
        cmd.args(["-i", key_path]);
    }
    cmd.arg(format!("{ssh_user}@{ssh_host}"));
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);

    let mut child = cmd.spawn().map_err(|e| anyhow!("Could not launch OpenSSH client: {e}"))?;
    let mut ready = false;
    for _ in 0..30 {
        if let Some(status) = child.try_wait()? {
            let mut err = String::new();
            if let Some(mut se) = child.stderr.take() {
                use tokio::io::AsyncReadExt;
                let _ = se.read_to_string(&mut err).await;
            }
            bail!(
                "SSH tunnel failed ({status}): {}",
                err.trim().chars().take(240).collect::<String>()
            );
        }
        if tokio::net::TcpStream::connect(("127.0.0.1", local_port))
            .await
            .is_ok()
        {
            ready = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    if !ready {
        let _ = child.kill().await;
        bail!("SSH tunnel did not become ready within 6 seconds.");
    }
    guard.insert(
        tunnel_key,
        SshTunnel {
            conn_id: field(src, "id").to_string(),
            local_port,
            child,
            last_used: Instant::now(),
        },
    );
    Ok(("127.0.0.1".to_string(), local_port))
}

pub(super) async fn get_pg_pool(src: &Value) -> Result<PgPool> {
    let (host, port) = resolve_endpoint(src).await?;
    let user = field(src, "user");
    let pwd = field(src, "password");
    let db = field(src, "database");
    let tls = src["tls"] != false;
    let fp = pool_fingerprint("postgres", &host, port, user, db, tls, pwd);
    {
        let mut pools = POOLS.lock().await;
        if let Some(entry) = pools.get_mut(&fp) {
            if let CachedPoolKind::Pg(p) = &entry.kind {
                entry.last_used = Instant::now();
                return Ok(p.clone());
            }
        }
    }
    let opt = PgConnectOptions::new()
        .host(&host)
        .port(port)
        .username(user)
        .password(pwd)
        .database(db)
        .ssl_mode(if tls {
            PgSslMode::VerifyFull
        } else {
            PgSslMode::Disable
        });
    let pool = PgPoolOptions::new()
        .max_connections(4)
        .acquire_timeout(Duration::from_secs(10))
        .idle_timeout(Some(Duration::from_secs(300)))
        .connect_with(opt)
        .await?;
    let mut pools = POOLS.lock().await;
    if pools.len() >= 16 {
        if let Some(oldest) = pools
            .iter()
            .min_by_key(|(_, v)| v.last_used)
            .map(|(k, _)| k.clone())
        {
            pools.remove(&oldest);
        }
    }
    pools.insert(
        fp,
        CachedPool {
            conn_id: field(src, "id").to_string(),
            kind: CachedPoolKind::Pg(pool.clone()),
            last_used: Instant::now(),
        },
    );
    Ok(pool)
}

pub(super) async fn get_mysql_pool(src: &Value) -> Result<MySqlPool> {
    let (host, port) = resolve_endpoint(src).await?;
    let user = field(src, "user");
    let pwd = field(src, "password");
    let db = field(src, "database");
    let tls = src["tls"] != false;
    let fp = pool_fingerprint("mysql", &host, port, user, db, tls, pwd);
    {
        let mut pools = POOLS.lock().await;
        if let Some(entry) = pools.get_mut(&fp) {
            if let CachedPoolKind::My(p) = &entry.kind {
                entry.last_used = Instant::now();
                return Ok(p.clone());
            }
        }
    }
    let opt = MySqlConnectOptions::new()
        .host(&host)
        .port(port)
        .username(user)
        .password(pwd)
        .database(db)
        .ssl_mode(if tls {
            MySqlSslMode::VerifyIdentity
        } else {
            MySqlSslMode::Disabled
        });
    let pool = MySqlPoolOptions::new()
        .max_connections(4)
        .acquire_timeout(Duration::from_secs(10))
        .idle_timeout(Some(Duration::from_secs(300)))
        .connect_with(opt)
        .await?;
    let mut pools = POOLS.lock().await;
    if pools.len() >= 16 {
        if let Some(oldest) = pools
            .iter()
            .min_by_key(|(_, v)| v.last_used)
            .map(|(k, _)| k.clone())
        {
            pools.remove(&oldest);
        }
    }
    pools.insert(
        fp,
        CachedPool {
            conn_id: field(src, "id").to_string(),
            kind: CachedPoolKind::My(pool.clone()),
            last_used: Instant::now(),
        },
    );
    Ok(pool)
}

pub(super) async fn pool_close(conn_id: &str) {
    {
        let mut pools = POOLS.lock().await;
        pools.retain(|_, v| conn_id.is_empty() || v.conn_id != conn_id);
    }
    {
        let mut txs = REMOTE_TX.lock().await;
        let to_drop: Vec<String> = txs
            .iter()
            .filter(|(_, v)| conn_id.is_empty() || v.conn_id == conn_id)
            .map(|(k, _)| k.clone())
            .collect();
        for k in to_drop {
            if let Some(mut tx) = txs.remove(&k) {
                match &mut tx.conn {
                    RemoteTxConn::Pg(c) => {
                        let _ = c.execute("ROLLBACK").await;
                    }
                    RemoteTxConn::My(c) => {
                        let _ = c.execute("ROLLBACK").await;
                    }
                }
            }
        }
    }
    {
        let mut tunnels = SSH_TUNNELS.lock().await;
        let to_kill: Vec<String> = tunnels
            .iter()
            .filter(|(_, v)| conn_id.is_empty() || v.conn_id == conn_id)
            .map(|(k, _)| k.clone())
            .collect();
        for k in to_kill {
            if let Some(mut t) = tunnels.remove(&k) {
                let _ = t.child.kill().await;
            }
        }
    }
}

async fn evict_stale_remote_tx() {
    let mut txs = REMOTE_TX.lock().await;
    let stale: Vec<String> = txs
        .iter()
        .filter(|(_, v)| v.last_used.elapsed() > Duration::from_secs(900))
        .map(|(k, _)| k.clone())
        .collect();
    for k in stale {
        if let Some(mut tx) = txs.remove(&k) {
            match &mut tx.conn {
                RemoteTxConn::Pg(c) => {
                    let _ = c.execute("ROLLBACK").await;
                }
                RemoteTxConn::My(c) => {
                    let _ = c.execute("ROLLBACK").await;
                }
            }
        }
    }
}

pub(super) async fn tx_begin(owner: &str, args: &Value) -> Result<Value> {
    evict_stale_remote_tx().await;
    let src = &args["source"];
    let kind = field(src, "kind");
    let conn = match kind {
        "postgres" => {
            let pool = get_pg_pool(src).await?;
            let mut c = pool.acquire().await?;
            c.execute("BEGIN").await?;
            RemoteTxConn::Pg(c)
        }
        "mysql" => {
            let pool = get_mysql_pool(src).await?;
            let mut c = pool.acquire().await?;
            c.execute("BEGIN").await?;
            RemoteTxConn::My(c)
        }
        _ => bail!("Manual transactions are supported on SQLite, PostgreSQL, and MySQL."),
    };
    let tx_id = format!("rmtx:{owner}:{}", vcore_core::new_uuid_v7());
    let mut txs = REMOTE_TX.lock().await;
    ensure!(txs.len() < 8, "Too many active transactions.");
    txs.insert(
        tx_id.clone(),
        RemoteTx {
            conn_id: field(src, "id").to_string(),
            conn,
            last_used: Instant::now(),
        },
    );
    Ok(json!({"txId": tx_id}))
}

pub(super) async fn tx_query(owner: &str, tx_id: &str, args: &Value) -> Result<Value> {
    let prefix = format!("rmtx:{owner}:");
    ensure!(tx_id.starts_with(&prefix), "Transaction not found.");
    ensure!(
        args["confirmed"] == true,
        "Review the remote query before execution."
    );
    let sql = field(args, "sql");
    let mut txs = REMOTE_TX.lock().await;
    let tx = txs
        .get_mut(tx_id)
        .ok_or_else(|| anyhow!("Transaction is no longer active."))?;
    tx.last_used = Instant::now();
    let row_limit = super::query_row_limit(args);
    let mut out = match &mut tx.conn {
        RemoteTxConn::Pg(c) => collect_rows!(&mut **c, sql, row_limit),
        RemoteTxConn::My(c) => collect_rows!(&mut **c, sql, row_limit),
    };
    out["inTransaction"] = json!(true);
    Ok(out)
}

pub(super) async fn tx_finish(owner: &str, tx_id: &str, commit: bool) -> Result<Value> {
    let prefix = format!("rmtx:{owner}:");
    ensure!(tx_id.starts_with(&prefix), "Transaction not found.");
    let mut tx = REMOTE_TX
        .lock()
        .await
        .remove(tx_id)
        .ok_or_else(|| anyhow!("Transaction is no longer active."))?;
    let stmt = if commit { "COMMIT" } else { "ROLLBACK" };
    match &mut tx.conn {
        RemoteTxConn::Pg(c) => {
            c.execute(stmt).await?;
        }
        RemoteTxConn::My(c) => {
            c.execute(stmt).await?;
        }
    }
    Ok(json!({"committed": commit}))
}

fn assemble_catalog(
    col_rows: &[Value],
    fk_rows: &[Value],
    routine_rows: &[Value],
    extra_rows: &[Value],
    extra_default_type: Option<&str>,
) -> Vec<Value> {
    let mut objects = Vec::<Value>::new();
    let mut index_map = HashMap::<(String, String), usize>::new();

    for r in col_rows {
        let schema = r[0].as_str().unwrap_or_default().to_string();
        let name = r[1].as_str().unwrap_or_default().to_string();
        if name.is_empty() {
            continue;
        }
        let key = (schema.clone(), name.clone());
        let idx = if let Some(&existing) = index_map.get(&key) {
            existing
        } else {
            let pos = objects.len();
            let otype = if r[4]
                .as_str()
                .unwrap_or_default()
                .to_ascii_uppercase()
                .contains("VIEW")
            {
                "view"
            } else {
                "table"
            };
            objects.push(json!({
                "name": name,
                "schema": schema,
                "type": otype,
                "cols": [],
                "links": [],
                "ddl": ""
            }));
            index_map.insert(key, pos);
            pos
        };
        if !r[2].is_null() {
            objects[idx]["cols"]
                .as_array_mut()
                .unwrap()
                .push(json!({
                    "name": r[2],
                    "type": r[3],
                    "pk": truthy(&r[5]),
                    "nullable": if r[6].is_null() { true } else { truthy(&r[6]) },
                    "default": r[7]
                }));
        }
    }

    for r in fk_rows {
        let src_schema = r[0].as_str().unwrap_or_default().to_string();
        let src_table = r[1].as_str().unwrap_or_default().to_string();
        let src_col = r[2].as_str().unwrap_or_default();
        let dst_table = r[4].as_str().unwrap_or_default();
        let dst_col = r[5].as_str().unwrap_or_default();
        if let Some(&idx) = index_map.get(&(src_schema, src_table)) {
            objects[idx]["links"].as_array_mut().unwrap().push(json!({
                "from": src_col,
                "table": dst_table,
                "to": dst_col
            }));
        }
    }

    for r in routine_rows {
        let schema = r[0].as_str().unwrap_or_default();
        let name = r[1].as_str().unwrap_or_default();
        let rtype = r[2].as_str().unwrap_or("procedure");
        let args = r[3].as_str().unwrap_or_default();
        let ret = r[4].as_str().unwrap_or_default();
        let ddl = r[5].as_str().unwrap_or_default();
        if name.is_empty() {
            continue;
        }
        objects.push(json!({
            "name": name,
            "schema": schema,
            "type": rtype,
            "params": args,
            "returns": ret,
            "cols": [],
            "links": [],
            "ddl": ddl
        }));
    }

    for r in extra_rows {
        let schema = r[0].as_str().unwrap_or_default();
        let table = r[1].as_str().unwrap_or_default();
        let name = r[2].as_str().unwrap_or_default();
        let (etype, ddl) = if let Some(fixed) = extra_default_type {
            (fixed, r[3].as_str().unwrap_or_default())
        } else {
            (
                r[3].as_str().unwrap_or("index"),
                r[4].as_str().unwrap_or_default(),
            )
        };
        if name.is_empty() {
            continue;
        }
        objects.push(json!({
            "name": name,
            "schema": schema,
            "table": table,
            "type": etype,
            "cols": [],
            "links": [],
            "ddl": ddl
        }));
    }

    objects
}

pub(super) async fn export_stream(
    args: &Value,
    stop: CancellationToken,
) -> Result<Value> {
    let src = &args["source"];
    let kind = field(src, "kind");
    ensure!(
        args["confirmed"] == true,
        "Review the remote query before exporting."
    );
    let sql = field(args, "sql");
    let format = ExportFormat::parse(field(args, "format"))?;
    let target = Path::new(field(args, "path"));
    let table_name = field(args, "tableName");
    let escape_formulae = args["escapeFormulae"] != false;
    let mut writer = ExportWriter::new(target, format, table_name, kind, escape_formulae)?;

    match kind {
        "postgres" => {
            let pool = get_pg_pool(src).await?;
            let mut conn = pool.acquire().await?;
            let mut stream = (&mut *conn).fetch_many(sql);
            let mut columns_set = false;
            while let Some(item) = stream.try_next().await? {
                if stop.is_cancelled() {
                    bail!("Export cancelled.");
                }
                if let Either::Right(row) = item {
                    if !columns_set {
                        let cols = row.columns().iter().map(|c| c.name().to_string()).collect();
                        writer.set_columns(cols)?;
                        columns_set = true;
                    }
                    let mut values = Vec::with_capacity(row.columns().len());
                    for (i, col) in row.columns().iter().enumerate() {
                        let v = match row.try_get_unchecked::<Option<String>, _>(i) {
                            Ok(text) => cell(text, col.type_info().name()),
                            Err(_) => json!({"binary": true}),
                        };
                        values.push(v);
                    }
                    writer.write_row(&values)?;
                }
            }
        }
        "mysql" => {
            let pool = get_mysql_pool(src).await?;
            let mut conn = pool.acquire().await?;
            let mut stream = (&mut *conn).fetch_many(sql);
            let mut columns_set = false;
            while let Some(item) = stream.try_next().await? {
                if stop.is_cancelled() {
                    bail!("Export cancelled.");
                }
                if let Either::Right(row) = item {
                    if !columns_set {
                        let cols = row.columns().iter().map(|c| c.name().to_string()).collect();
                        writer.set_columns(cols)?;
                        columns_set = true;
                    }
                    let mut values = Vec::with_capacity(row.columns().len());
                    for (i, col) in row.columns().iter().enumerate() {
                        let v = match row.try_get_unchecked::<Option<String>, _>(i) {
                            Ok(text) => cell(text, col.type_info().name()),
                            Err(_) => json!({"binary": true}),
                        };
                        values.push(v);
                    }
                    writer.write_row(&values)?;
                }
            }
        }
        "sqlserver" | "odbc" | "access" => {
            let mut req = args.clone();
            req["op"] = json!("export_rows");
            let data = windows(&req, sql).await?;
            if let Some(first) = data["results"].as_array().and_then(|a| a.first()) {
                let cols: Vec<String> = first["columns"]
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .map(|c| c.as_str().unwrap_or_default().to_string())
                            .collect()
                    })
                    .unwrap_or_default();
                writer.set_columns(cols)?;
                if let Some(rows) = first["rows"].as_array() {
                    for r in rows {
                        if stop.is_cancelled() {
                            bail!("Export cancelled.");
                        }
                        if let Some(vals) = r.as_array() {
                            writer.write_row(vals)?;
                        }
                    }
                }
            }
        }
        _ => bail!("Unsupported database driver."),
    }

    let (saved, rows, bytes) = writer.finish()?;
    Ok(json!({
        "path": saved,
        "rows": rows,
        "bytes": bytes
    }))
}

pub(super) async fn dispatch(args: &Value) -> Result<Value> {
    let src = &args["source"];
    let kind = field(src, "kind");
    let op = field(args, "op");
    if op == "drivers" {
        return windows(args, "").await;
    }
    ensure!(
        matches!(op, "test" | "query" | "schema" | "databases" | "explain"),
        "Invalid operation."
    );
    if op == "query" {
        ensure!(
            args["confirmed"] == true,
            "Review the remote query before execution."
        );
    }

    if op == "schema" {
        return match kind {
            "postgres" => {
                let pool = get_pg_pool(src).await?;
                let mut conn = pool.acquire().await?;
                let cols = collect_rows!(&mut *conn, PG_COLS, 20_000);
                let fks = collect_rows!(&mut *conn, PG_FKS, 5_000);
                let routines = collect_rows!(&mut *conn, PG_ROUTINES, 2_000);
                let indexes = collect_rows!(&mut *conn, PG_INDEXES, 3_000);
                let triggers = collect_rows!(&mut *conn, PG_TRIGGERS, 2_000);
                let col_rows = cols["results"][0]["rows"].as_array().cloned().unwrap_or_default();
                let fk_rows = fks["results"][0]["rows"].as_array().cloned().unwrap_or_default();
                let rt_rows = routines["results"][0]["rows"].as_array().cloned().unwrap_or_default();
                let ix_rows = indexes["results"][0]["rows"].as_array().cloned().unwrap_or_default();
                let tr_rows = triggers["results"][0]["rows"].as_array().cloned().unwrap_or_default();
                let mut objects = assemble_catalog(&col_rows, &fk_rows, &rt_rows, &ix_rows, Some("index"));
                let trig_objs = assemble_catalog(&[], &[], &[], &tr_rows, Some("trigger"));
                objects.extend(trig_objs);
                Ok(json!({
                    "objects": objects,
                    "truncated": cols["results"][0]["truncated"]
                }))
            }
            "mysql" => {
                let pool = get_mysql_pool(src).await?;
                let mut conn = pool.acquire().await?;
                let cols = collect_rows!(&mut *conn, MY_COLS, 20_000);
                let fks = collect_rows!(&mut *conn, MY_FKS, 5_000);
                let routines = collect_rows!(&mut *conn, MY_ROUTINES, 2_000);
                let indexes = collect_rows!(&mut *conn, MY_INDEXES, 3_000);
                let triggers = collect_rows!(&mut *conn, MY_TRIGGERS, 2_000);
                let col_rows = cols["results"][0]["rows"].as_array().cloned().unwrap_or_default();
                let fk_rows = fks["results"][0]["rows"].as_array().cloned().unwrap_or_default();
                let rt_rows = routines["results"][0]["rows"].as_array().cloned().unwrap_or_default();
                let ix_rows = indexes["results"][0]["rows"].as_array().cloned().unwrap_or_default();
                let tr_rows = triggers["results"][0]["rows"].as_array().cloned().unwrap_or_default();
                let mut objects = assemble_catalog(&col_rows, &fk_rows, &rt_rows, &ix_rows, Some("index"));
                let trig_objs = assemble_catalog(&[], &[], &[], &tr_rows, Some("trigger"));
                objects.extend(trig_objs);
                Ok(json!({
                    "objects": objects,
                    "truncated": cols["results"][0]["truncated"]
                }))
            }
            "sqlserver" => {
                let mut resolved_args = args.clone();
                if src["ssh"]["enabled"] == true {
                    let (h, p) = resolve_endpoint(src).await?;
                    resolved_args["source"]["host"] = json!(h);
                    resolved_args["source"]["port"] = json!(p);
                }
                let data = windows(&resolved_args, MS_SCHEMA_BATCH).await?;
                let res = data["results"].as_array().ok_or_else(|| {
                    anyhow!("Catalog unavailable. Use the SQL editor.")
                })?;
                let col_rows = res.first().and_then(|x| x["rows"].as_array()).cloned().unwrap_or_default();
                let fk_rows = res.get(1).and_then(|x| x["rows"].as_array()).cloned().unwrap_or_default();
                let rt_rows = res.get(2).and_then(|x| x["rows"].as_array()).cloned().unwrap_or_default();
                let ex_rows = res.get(3).and_then(|x| x["rows"].as_array()).cloned().unwrap_or_default();
                let objects = assemble_catalog(&col_rows, &fk_rows, &rt_rows, &ex_rows, None);
                Ok(json!({
                    "objects": objects,
                    "truncated": res.first().map(|x| x["truncated"].clone()).unwrap_or(json!(false))
                }))
            }
            "odbc" => {
                let data = windows(args, "").await?;
                let col_rows = data["results"][0]["rows"].as_array().cloned().unwrap_or_default();
                let objects = assemble_catalog(&col_rows, &[], &[], &[], None);
                Ok(json!({"objects": objects, "truncated": false}))
            }
            "access" => {
                let data = windows(args, "").await?;
                let res = data["results"].as_array();
                let col_rows = res
                    .and_then(|a| a.first())
                    .and_then(|x| x["rows"].as_array())
                    .cloned()
                    .unwrap_or_default();
                let idx_rows = res
                    .and_then(|a| a.get(1))
                    .and_then(|x| x["rows"].as_array())
                    .cloned()
                    .unwrap_or_default();
                let objects = assemble_catalog(&col_rows, &[], &[], &idx_rows, Some("index"));
                Ok(json!({"objects": objects, "truncated": false}))
            }
            _ => bail!("Unsupported database driver."),
        };
    }

    if op == "databases" {
        let dbs = list_databases(args).await?;
        return Ok(json!({ "databases": dbs }));
    }

    let query = if op == "test" {
        "SELECT 1"
    } else {
        field(args, "sql")
    };
    let row_limit = super::query_row_limit(args);
    let mut out = match kind {
        "postgres" => {
            let pool = get_pg_pool(src).await?;
            let mut conn = pool.acquire().await?;
            collect_rows!(&mut *conn, query, row_limit)
        }
        "mysql" => {
            let pool = get_mysql_pool(src).await?;
            let mut conn = pool.acquire().await?;
            collect_rows!(&mut *conn, query, row_limit)
        }
        "sqlserver" | "odbc" | "access" => {
            if kind == "access" && op == "query" && src["writable"] != true {
                let head = query.trim_start().to_ascii_uppercase();
                if head.starts_with("INSERT")
                    || head.starts_with("UPDATE")
                    || head.starts_with("DELETE")
                    || head.starts_with("DROP")
                    || head.starts_with("ALTER")
                    || head.starts_with("CREATE")
                {
                    bail!("Enable writes in Connection Settings before running write queries on Microsoft Access.");
                }
            }
            let mut resolved_args = args.clone();
            if kind == "sqlserver" && src["ssh"]["enabled"] == true {
                let (h, p) = resolve_endpoint(src).await?;
                resolved_args["source"]["host"] = json!(h);
                resolved_args["source"]["port"] = json!(p);
            }
            windows(&resolved_args, query).await?
        }
        _ => bail!("Unsupported database driver."),
    };
    if op == "test" && matches!(kind, "postgres" | "mysql" | "sqlserver") {
        if let Ok(dbs) = list_databases(args).await {
            out["databases"] = json!(dbs);
        }
    }
    Ok(out)
}

async fn list_databases(args: &Value) -> Result<Vec<String>> {
    let src = &args["source"];
    let kind = field(src, "kind");
    let extract = |res: Value| -> Vec<String> {
        res["results"][0]["rows"]
            .as_array()
            .map(|rows| {
                rows.iter()
                    .filter_map(|r| r[0].as_str().map(|s| s.to_string()))
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default()
    };
    match kind {
        "postgres" => {
            let mut pg_src = src.clone();
            if field(&pg_src, "database").is_empty() {
                pg_src["database"] = json!("postgres");
            }
            let pool = get_pg_pool(&pg_src).await?;
            let mut conn = pool.acquire().await?;
            let res = collect_rows!(
                &mut *conn,
                "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname",
                500
            );
            Ok(extract(res))
        }
        "mysql" => {
            let pool = get_mysql_pool(src).await?;
            let mut conn = pool.acquire().await?;
            let res = collect_rows!(&mut *conn, "SHOW DATABASES", 500);
            Ok(extract(res))
        }
        "sqlserver" => {
            let mut req = args.clone();
            req["source"]["database"] = json!("master");
            if src["ssh"]["enabled"] == true {
                let (h, p) = resolve_endpoint(src).await?;
                req["source"]["host"] = json!(h);
                req["source"]["port"] = json!(p);
            }
            let res = windows(
                &req,
                "SELECT name FROM sys.databases WHERE state = 0 ORDER BY CASE WHEN database_id <= 4 THEN 1 ELSE 0 END, name",
            )
            .await?;
            Ok(extract(res))
        }
        _ => Ok(Vec::new()),
    }
}

#[cfg(not(windows))]
pub(super) async fn windows(_: &Value, _: &str) -> Result<Value> {
    bail!("This driver requires Windows.")
}

#[cfg(windows)]
mod win_worker {
    use super::*;
    use std::process::Stdio;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    struct Worker {
        child: tokio::process::Child,
        stdin: tokio::process::ChildStdin,
        stdout: BufReader<tokio::process::ChildStdout>,
    }

    static WORKER: LazyLock<tokio::sync::Mutex<Option<Worker>>> = LazyLock::new(Default::default);

    fn spawn_worker() -> Result<Worker> {
        let exe = std::path::PathBuf::from(
            std::env::var_os("SystemRoot").ok_or_else(|| anyhow!("Windows unavailable"))?,
        )
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let mut child = tokio::process::Command::new(exe)
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                include_str!("windows.ps1"),
            ])
            .creation_flags(0x0800_0000)
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let stdin = child.stdin.take().unwrap();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        Ok(Worker {
            child,
            stdin,
            stdout,
        })
    }

    pub(super) async fn call(args: &Value, sql: &str) -> Result<Value> {
        let mut slot = WORKER.lock().await;
        if let Some(w) = slot.as_mut() {
            if w.child.try_wait()?.is_some() {
                *slot = None;
            }
        }
        if slot.is_none() {
            *slot = Some(spawn_worker()?);
        }
        let mut req_obj = json!({
            "op": args["op"],
            "src": args["source"],
            "sql": sql,
            "maxRows": super::query_row_limit(args)
        });
        if let Some(fp) = args["filePath"].as_str() {
            req_obj["filePath"] = json!(fp);
        }
        if let Some(tp) = args["targetPath"].as_str() {
            req_obj["targetPath"] = json!(tp);
        }
        let payload = format!("{req_obj}\n");
        let worker = slot.as_mut().unwrap();
        if let Err(e) = worker.stdin.write_all(payload.as_bytes()).await {
            *slot = None;
            bail!("Windows database worker write failed: {e}");
        }
        if let Err(e) = worker.stdin.flush().await {
            *slot = None;
            bail!("Windows database worker flush failed: {e}");
        }
        let mut line = String::new();
        let n = match worker.stdout.read_line(&mut line).await {
            Ok(n) => n,
            Err(e) => {
                *slot = None;
                bail!("Windows database worker read failed: {e}");
            }
        };
        if n == 0 {
            *slot = None;
            bail!("Windows database provider exited unexpectedly.");
        }
        let mut v: Value = serde_json::from_str(line.trim())
            .map_err(|_| anyhow!("Windows database provider did not return valid JSON."))?;
        if let Some(error) = v["error"].as_str() {
            bail!("{error}");
        }
        // PowerShell 5.1 ConvertTo-Json can unwrap 1-element arrays into objects/scalars;
        // normalize `results`, `columns`, `rows`, and `dsns` to JSON arrays defensively.
        if let Some(obj) = v.as_object_mut() {
            if let Some(res) = obj.get_mut("results") {
                if !res.is_array() {
                    let single = res.take();
                    *res = if single.is_null() { json!([]) } else { json!([single]) };
                }
                if let Some(arr) = res.as_array_mut() {
                    for item in arr.iter_mut() {
                        if let Some(rs) = item.as_object_mut() {
                            if let Some(cols) = rs.get_mut("columns") {
                                if !cols.is_array() {
                                    let c = cols.take();
                                    *cols = if c.is_null() { json!([]) } else { json!([c]) };
                                }
                            }
                            if let Some(rows) = rs.get_mut("rows") {
                                if !rows.is_array() {
                                    let r = rows.take();
                                    *rows = if r.is_null() { json!([]) } else { json!([r]) };
                                } else if let Some(row_arr) = rows.as_array_mut() {
                                    for row in row_arr.iter_mut() {
                                        if !row.is_array() {
                                            let cell = row.take();
                                            *row = json!([cell]);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if let Some(dsns) = obj.get_mut("dsns") {
                if !dsns.is_array() {
                    let d = dsns.take();
                    *dsns = if d.is_null() { json!([]) } else { json!([d]) };
                }
            }
        }
        Ok(v)
    }

    pub(super) async fn reset() {
        let mut slot = WORKER.lock().await;
        if let Some(mut w) = slot.take() {
            let _ = w.child.kill().await;
        }
    }
}

#[cfg(windows)]
pub(super) async fn windows(args: &Value, sql: &str) -> Result<Value> {
    win_worker::call(args, sql).await
}

#[cfg(windows)]
pub(super) async fn reset_windows_worker() {
    win_worker::reset().await;
}

#[cfg(not(windows))]
pub(super) async fn reset_windows_worker() {}
