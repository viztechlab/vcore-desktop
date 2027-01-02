//! Universal multi-engine Backup, Restore, Browse, Preview, and Download for Database Studio.
//!
//! Supports all database variants:
//! - SQL Server: native BACKUP/RESTORE DATABASE, xp_dirtree host browser, RESTORE FILELISTONLY
//!   restore plan preview + collision checks, and local or OPENROWSET(BULK) remote file download.
//! - PostgreSQL family: pg_dump / pg_restore / psql when installed, with a pure-Rust SQL dump &
//!   restore fallback over PgPool so backups always work out of the box.
//! - MySQL / MariaDB family: mysqldump / mysql when installed, with a pure-Rust SQL dump &
//!   restore fallback over MySqlPool.
//! - SQLite (external files & working copies): WAL-safe online Backup API + PRAGMA integrity_check
//!   and automatic pre-restore safety snapshot.
//! - VCORE Local: portable app snapshot (VACUUM INTO + assets) + download + safe restore-to-copy.
//! - ODBC: logical SQL dump & script restore.
use super::*;
use futures_util::TryStreamExt;
use rusqlite::{backup::Backup, Connection, OpenFlags};
use sqlx::{Column, Either, Executor, Row, TypeInfo};
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{BufWriter, Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::process::Command;

const MAX_HEADER_PROBES: usize = 25;

fn sql_lit(s: &str) -> String {
    format!("N'{}'", s.replace('\'', "''"))
}

fn mssql_bracket(name: &str) -> String {
    format!("[{}]", name.replace(']', "]]"))
}

fn pg_quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn mysql_quote(name: &str) -> String {
    format!("`{}`", name.replace('`', "``"))
}

fn with_trailing_sep(p: &str) -> String {
    if p.is_empty() || p.ends_with('\\') || p.ends_with('/') {
        p.to_string()
    } else if p.contains('\\') || cfg!(windows) {
        format!("{p}\\")
    } else {
        format!("{p}/")
    }
}

fn is_abs_host_path(p: &str) -> bool {
    let t = p.trim();
    t.starts_with('/')
        || t.starts_with("\\\\")
        || (t.len() >= 3
            && t.as_bytes()[0].is_ascii_alphabetic()
            && t.as_bytes()[1] == b':'
            && (t.as_bytes()[2] == b'\\' || t.as_bytes()[2] == b'/'))
}

fn sanitize_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "database".to_string()
    } else {
        cleaned
    }
}

fn default_local_backup_dir(dir: &Path, is_app_local: bool) -> Result<PathBuf> {
    let folder = if is_app_local {
        dir.join("backups")
    } else {
        dir.join("database-studio").join("backups")
    };
    std::fs::create_dir_all(&folder)?;
    Ok(folder)
}

fn source_for_database(src: &Value, db: &str) -> Value {
    let mut cloned = src.clone();
    if !db.trim().is_empty() {
        cloned["database"] = json!(db.trim());
    }
    cloned
}

async fn mssql_query(src: &Value, db: &str, op: &str, sql: &str) -> Result<Value> {
    let mut resolved = source_for_database(src, db);
    if resolved["ssh"]["enabled"] == true {
        let (h, p) = remote::resolve_endpoint(&resolved).await?;
        resolved["host"] = json!(h);
        resolved["port"] = json!(p);
    }
    let req = json!({
        "op": op,
        "source": resolved,
    });
    remote::windows(&req, sql).await
}

async fn mssql_instance_backup_dir(src: &Value) -> String {
    if let Ok(res) = mssql_query(
        src,
        "master",
        "query",
        "SELECT CAST(SERVERPROPERTY('InstanceDefaultBackupPath') AS nvarchar(4000)) AS p;",
    )
    .await
    {
        if let Some(p) = res["results"][0]["rows"][0][0].as_str() {
            let t = p.trim();
            if !t.is_empty() {
                return t.to_string();
            }
        }
    }
    if let Ok(res) = mssql_query(
        src,
        "master",
        "query",
        "DECLARE @p nvarchar(4000);
         EXEC master.dbo.xp_instance_regread N'HKEY_LOCAL_MACHINE',
              N'SOFTWARE\\Microsoft\\MSSQLServer\\MSSQLServer',
              N'BackupDirectory', @p OUTPUT;
         SELECT @p AS p;",
    )
    .await
    {
        if let Some(p) = res["results"][0]["rows"][0][0].as_str() {
            let t = p.trim();
            if !t.is_empty() {
                return t.to_string();
            }
        }
    }
    String::new()
}

async fn mssql_default_data_log_dirs(src: &Value) -> Result<(String, String)> {
    let res = mssql_query(
        src,
        "master",
        "query",
        "SELECT CAST(SERVERPROPERTY('InstanceDefaultDataPath') AS nvarchar(4000)),
                CAST(SERVERPROPERTY('InstanceDefaultLogPath') AS nvarchar(4000));",
    )
    .await?;
    let row = &res["results"][0]["rows"][0];
    let data = row[0].as_str().unwrap_or_default().trim().to_string();
    let log = row[1].as_str().unwrap_or_default().trim().to_string();
    if data.is_empty() && log.is_empty() {
        bail!("Cannot read SQL Server default data path. Enter Data file and Log file paths manually.");
    }
    Ok((
        if data.is_empty() { log.clone() } else { data.clone() },
        if log.is_empty() { data } else { log },
    ))
}

fn find_cli_binary(name: &str, extra_globs: &[&str]) -> Option<PathBuf> {
    let exe_name = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    };
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let cand = dir.join(&exe_name);
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    if cfg!(windows) {
        for base in extra_globs {
            let p = Path::new(base);
            if !p.exists() {
                continue;
            }
            if let Ok(entries) = std::fs::read_dir(p) {
                let mut dirs: Vec<PathBuf> = entries
                    .filter_map(|e| e.ok().map(|x| x.path()))
                    .filter(|x| x.is_dir())
                    .collect();
                dirs.sort();
                dirs.reverse();
                for sub in dirs {
                    let cand = sub.join("bin").join(&exe_name);
                    if cand.is_file() {
                        return Some(cand);
                    }
                }
            }
            let direct = p.join("bin").join(&exe_name);
            if direct.is_file() {
                return Some(direct);
            }
        }
    }
    None
}

fn atomic_copy_file(src: &Path, dst: &Path) -> Result<u64> {
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = dst.with_extension(format!(
        "{}.vcore-part",
        dst.extension().and_then(|e| e.to_str()).unwrap_or("tmp")
    ));
    let res = std::fs::copy(src, &tmp);
    match res {
        Ok(bytes) => {
            if dst.exists() {
                let _ = std::fs::remove_file(dst);
            }
            std::fs::rename(&tmp, dst)?;
            Ok(bytes)
        }
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            Err(e.into())
        }
    }
}

pub(super) async fn default_path(dir: &Path, args: &Value) -> Result<Value> {
    let src = &args["source"];
    let kind = field(src, "kind");
    if kind == "sqlserver" {
        let dir_str = mssql_instance_backup_dir(src).await;
        if !dir_str.is_empty() {
            return Ok(json!({ "path": with_trailing_sep(&dir_str), "remoteHost": true }));
        }
        if let Ok((data, _)) = mssql_default_data_log_dirs(src).await {
            return Ok(json!({ "path": with_trailing_sep(&data), "remoteHost": true }));
        }
        return Ok(json!({ "path": "", "remoteHost": true }));
    }
    let folder = default_local_backup_dir(dir, kind == "local")?;
    Ok(json!({
        "path": with_trailing_sep(&folder.to_string_lossy()),
        "remoteHost": false
    }))
}

pub(super) async fn browse(dir: &Path, args: &Value) -> Result<Value> {
    let src = &args["source"];
    let kind = field(src, "kind");
    let raw_path = field(args, "path").trim().to_string();

    if kind == "sqlserver" {
        if raw_path.is_empty() {
            let res = mssql_query(src, "master", "query", "EXEC master.dbo.xp_fixeddrives;").await?;
            let rows = res["results"][0]["rows"].as_array().cloned().unwrap_or_default();
            let mut dirs = Vec::new();
            for r in rows {
                if let Some(letter) = r[0].as_str() {
                    let l = letter.trim();
                    if l.len() == 1 && l.as_bytes()[0].is_ascii_alphabetic() {
                        let d = format!("{l}:\\");
                        dirs.push(json!({"name": d, "path": d}));
                    }
                }
            }
            return Ok(json!({ "path": "", "parent": Value::Null, "directories": dirs, "files": [] }));
        }

        let norm = with_trailing_sep(&raw_path);
        let sql = format!(
            "CREATE TABLE #fs ([name] nvarchar(512), [depth] int, [isFile] bit);
             INSERT #fs EXEC master.dbo.xp_dirtree {}, 1, 1;
             SELECT [name], [isFile] FROM #fs;",
            sql_lit(&norm)
        );
        let res = mssql_query(src, "master", "query", &sql).await?;
        let rows = res["results"][0]["rows"].as_array().cloned().unwrap_or_default();
        let mut directories = Vec::new();
        let mut raw_files: Vec<(String, String)> = Vec::new();
        for r in rows {
            let name = r[0].as_str().unwrap_or_default().to_string();
            if name.is_empty() {
                continue;
            }
            let is_file = r[1] == true || r[1].as_i64() == Some(1) || r[1].as_str() == Some("True");
            let full = format!("{norm}{name}");
            if !is_file {
                directories.push(json!({"name": name, "path": full}));
            } else if !name.contains('.') || name.to_ascii_lowercase().ends_with(".bak") {
                raw_files.push((name, full));
            }
        }
        directories.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
        raw_files.sort_by(|a, b| a.0.cmp(&b.0));

        let mut files = Vec::with_capacity(raw_files.len());
        for (idx, (name, full)) in raw_files.into_iter().enumerate() {
            let mut modified_at: Option<String> = None;
            let mut size_bytes: Option<i64> = None;
            if idx < MAX_HEADER_PROBES {
                if let Ok(hdr) = mssql_query(
                    src,
                    "master",
                    "query",
                    &format!("RESTORE HEADERONLY FROM DISK = {};", sql_lit(&full)),
                )
                .await
                {
                    if let (Some(cols), Some(row0)) = (
                        hdr["results"][0]["columns"].as_array(),
                        hdr["results"][0]["rows"][0].as_array(),
                    ) {
                        for (ci, c) in cols.iter().enumerate() {
                            let cn = c.as_str().unwrap_or_default();
                            if cn.eq_ignore_ascii_case("BackupFinishDate") {
                                if let Some(dt) = row0.get(ci).and_then(|v| v.as_str()) {
                                    modified_at = Some(dt.replace('T', " ").chars().take(19).collect());
                                }
                            } else if cn.eq_ignore_ascii_case("CompressedBackupSize")
                                || (size_bytes.is_none() && cn.eq_ignore_ascii_case("BackupSize"))
                            {
                                if let Some(n) = row0.get(ci).and_then(|v| v.as_i64()) {
                                    size_bytes = Some(n);
                                } else if let Some(s) = row0.get(ci).and_then(|v| v.as_str()) {
                                    if let Ok(n) = s.parse::<i64>() {
                                        size_bytes = Some(n);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            files.push(json!({
                "name": name,
                "path": full,
                "modifiedAt": modified_at,
                "sizeBytes": size_bytes
            }));
        }

        let clean = norm.trim_end_matches(['\\', '/']);
        let is_drive_root = clean.len() == 2 && clean.as_bytes()[1] == b':';
        let parent = if is_drive_root {
            json!("")
        } else if let Some(pos) = clean.rfind('\\') {
            json!(&clean[..pos])
        } else {
            json!("")
        };
        return Ok(json!({
            "path": norm,
            "parent": parent,
            "directories": directories,
            "files": files
        }));
    }

    // Local filesystem browser for SQLite, VCORE Local, PostgreSQL, MySQL, ODBC
    if raw_path.is_empty() && cfg!(windows) {
        let mut dirs = Vec::new();
        for ch in b'A'..=b'Z' {
            let root = format!("{}:\\", ch as char);
            if Path::new(&root).exists() {
                dirs.push(json!({"name": root, "path": root}));
            }
        }
        return Ok(json!({ "path": "", "parent": Value::Null, "directories": dirs, "files": [] }));
    }

    let target_dir = if raw_path.is_empty() {
        default_local_backup_dir(dir, kind == "local")?
    } else {
        PathBuf::from(&raw_path)
    };
    ensure!(
        target_dir.is_dir(),
        "Directory does not exist: {}",
        target_dir.display()
    );

    let allowed_exts = [
        "bak", "sql", "dump", "backup", "db", "sqlite", "sqlite3", "accdb", "mdb", "gz", "zip",
    ];
    let mut directories = Vec::new();
    let mut files = Vec::new();
    for entry in std::fs::read_dir(&target_dir)? {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            directories.push(json!({
                "name": name,
                "path": path.to_string_lossy()
            }));
        } else if meta.is_file() {
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if ext.is_empty() || allowed_exts.contains(&ext.as_str()) {
                let modified = meta.modified().ok().map(|t| {
                    chrono::DateTime::<chrono::Local>::from(t)
                        .format("%Y-%m-%d %H:%M:%S")
                        .to_string()
                });
                files.push(json!({
                    "name": name,
                    "path": path.to_string_lossy(),
                    "modifiedAt": modified,
                    "sizeBytes": meta.len() as i64
                }));
            }
        }
    }
    directories.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    files.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));

    let parent = match target_dir.parent() {
        Some(p) => json!(p.to_string_lossy()),
        None => {
            if cfg!(windows) {
                json!("")
            } else {
                Value::Null
            }
        }
    };
    Ok(json!({
        "path": with_trailing_sep(&target_dir.to_string_lossy()),
        "parent": parent,
        "directories": directories,
        "files": files
    }))
}

#[derive(Clone)]
struct PlannedFile {
    logical_name: String,
    kind: String,
    target_path: String,
    source: String,
}

async fn mssql_build_restore_plan(
    src: &Value,
    file_path: &str,
    database: &str,
    data_override: &str,
    log_override: &str,
) -> Result<(Vec<PlannedFile>, String, String, String, String)> {
    let listed = mssql_query(
        src,
        "master",
        "query",
        &format!("RESTORE FILELISTONLY FROM DISK = {};", sql_lit(file_path)),
    )
    .await?;
    let cols = listed["results"][0]["columns"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let rows = listed["results"][0]["rows"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    ensure!(
        !rows.is_empty(),
        "\"{file_path}\" contains no file list - is it a valid SQL Server backup?"
    );
    let logical_idx = cols
        .iter()
        .position(|c| c.as_str().unwrap_or_default().eq_ignore_ascii_case("LogicalName"))
        .unwrap_or(0);
    let type_idx = cols
        .iter()
        .position(|c| c.as_str().unwrap_or_default().eq_ignore_ascii_case("Type"))
        .unwrap_or(2);

    let mut groups: HashMap<&str, Vec<String>> = HashMap::new();
    groups.insert("DATA", Vec::new());
    groups.insert("LOG", Vec::new());
    groups.insert("OTHER", Vec::new());
    for r in &rows {
        let logical = r[logical_idx].as_str().unwrap_or_default().trim().to_string();
        if logical.is_empty() {
            continue;
        }
        let ftype = r[type_idx].as_str().unwrap_or_default().trim().to_ascii_uppercase();
        let kind = match ftype.as_str() {
            "L" => "LOG",
            "D" => "DATA",
            _ => "OTHER",
        };
        groups.get_mut(kind).unwrap().push(logical);
    }

    let existing_res = mssql_query(
        src,
        "master",
        "query",
        &format!(
            "SELECT mf.type_desc, mf.physical_name
             FROM sys.master_files mf
             JOIN sys.databases d ON d.database_id = mf.database_id
             WHERE d.name = {}
             ORDER BY mf.file_id;",
            sql_lit(database)
        ),
    )
    .await?;
    let mut existing_data = Vec::new();
    let mut existing_log = Vec::new();
    for r in existing_res["results"][0]["rows"]
        .as_array()
        .cloned()
        .unwrap_or_default()
    {
        let td = r[0].as_str().unwrap_or_default();
        let phys = r[1].as_str().unwrap_or_default().to_string();
        if phys.is_empty() {
            continue;
        }
        if td.eq_ignore_ascii_case("LOG") {
            existing_log.push(phys);
        } else {
            existing_data.push(phys);
        }
    }

    let (def_data_dir, def_log_dir) = mssql_default_data_log_dirs(src).await?;
    let data_folder = with_trailing_sep(&def_data_dir);
    let log_folder = with_trailing_sep(&def_log_dir);
    let safe_db = sanitize_filename(database);

    let gen_name = |kind: &str, idx: usize| -> String {
        match kind {
            "LOG" => {
                if idx == 0 {
                    format!("{safe_db}_log.ldf")
                } else {
                    format!("{safe_db}_log_{idx}.ldf")
                }
            }
            "DATA" => {
                if idx == 0 {
                    format!("{safe_db}.mdf")
                } else {
                    format!("{safe_db}_{idx}.ndf")
                }
            }
            _ => format!("{safe_db}_extra_{idx}"),
        }
    };

    let mut files = Vec::new();
    for kind in ["DATA", "LOG", "OTHER"] {
        let names = &groups[kind];
        let existing_list = if kind == "LOG" {
            &existing_log
        } else if kind == "DATA" {
            &existing_data
        } else {
            &Vec::new()
        };
        let override_str = if kind == "DATA" {
            data_override.trim()
        } else if kind == "LOG" {
            log_override.trim()
        } else {
            ""
        };
        let default_dir = if kind == "LOG" {
            &log_folder
        } else {
            &data_folder
        };

        for (i, logical) in names.iter().enumerate() {
            if i == 0 && !override_str.is_empty() {
                files.push(PlannedFile {
                    logical_name: logical.clone(),
                    kind: kind.to_string(),
                    target_path: override_str.to_string(),
                    source: "user".to_string(),
                });
            } else if let Some(reused) = existing_list.get(i) {
                files.push(PlannedFile {
                    logical_name: logical.clone(),
                    kind: kind.to_string(),
                    target_path: reused.clone(),
                    source: "existing".to_string(),
                });
            } else {
                files.push(PlannedFile {
                    logical_name: logical.clone(),
                    kind: kind.to_string(),
                    target_path: format!("{default_dir}{}", gen_name(kind, i)),
                    source: "folder".to_string(),
                });
            }
        }
    }

    // Pre-flight collision check against all other databases on the SQL Server instance
    let all_files = mssql_query(
        src,
        "master",
        "query",
        "SELECT d.name, mf.physical_name
         FROM sys.master_files mf
         JOIN sys.databases d ON d.database_id = mf.database_id;",
    )
    .await?;
    let mut owners: HashMap<String, String> = HashMap::new();
    for r in all_files["results"][0]["rows"]
        .as_array()
        .cloned()
        .unwrap_or_default()
    {
        if let (Some(db_name), Some(phys)) = (r[0].as_str(), r[1].as_str()) {
            owners.insert(phys.to_ascii_lowercase(), db_name.to_string());
        }
    }
    let me = database.to_ascii_lowercase();
    for f in &files {
        if let Some(other) = owners.get(&f.target_path.to_ascii_lowercase()) {
            if other.to_ascii_lowercase() != me {
                bail!(
                    "The restore would overwrite \"{}\", which belongs to database \"{}\". Change the Data/Log file paths or restore into \"{}\" instead.",
                    f.target_path,
                    other,
                    other
                );
            }
        }
    }

    let default_data_file = existing_data
        .first()
        .cloned()
        .unwrap_or_else(|| format!("{data_folder}{}", gen_name("DATA", 0)));
    let default_log_file = existing_log
        .first()
        .cloned()
        .unwrap_or_else(|| format!("{log_folder}{}", gen_name("LOG", 0)));
    let resolved_data = files
        .iter()
        .find(|f| f.kind == "DATA")
        .map(|f| f.target_path.clone())
        .unwrap_or_default();
    let resolved_log = files
        .iter()
        .find(|f| f.kind == "LOG")
        .map(|f| f.target_path.clone())
        .unwrap_or_default();

    Ok((
        files,
        resolved_data,
        resolved_log,
        default_data_file,
        default_log_file,
    ))
}

pub(super) async fn restore_preview(dir: &Path, args: &Value) -> Result<Value> {
    let src = &args["source"];
    let kind = field(src, "kind");
    let database = field(args, "database").trim().to_string();
    let mut file_path = field(args, "filePath").trim().to_string();
    ensure!(!file_path.is_empty(), "Backup file path is required.");

    if kind == "sqlserver" {
        ensure!(!database.is_empty(), "Target database name is required.");
        if !is_abs_host_path(&file_path) {
            let def_dir = mssql_instance_backup_dir(src).await;
            if !def_dir.is_empty() {
                file_path = format!("{}{}", with_trailing_sep(&def_dir), file_path);
            }
        }
        let (files, data_file, log_file, default_data, default_log) = mssql_build_restore_plan(
            src,
            &file_path,
            &database,
            field(args, "dataFile"),
            field(args, "logFile"),
        )
        .await?;
        let files_json: Vec<Value> = files
            .iter()
            .map(|f| {
                json!({
                    "logicalName": f.logical_name,
                    "kind": f.kind,
                    "targetPath": f.target_path,
                    "source": f.source
                })
            })
            .collect();
        return Ok(json!({
            "kind": "sqlserver",
            "database": database,
            "filePath": file_path,
            "files": files_json,
            "dataFile": data_file,
            "logFile": log_file,
            "defaultDataFile": default_data,
            "defaultLogFile": default_log
        }));
    }

    // Local file preview for SQLite, VCORE Local, PostgreSQL, MySQL, ODBC
    let path = if is_abs_host_path(&file_path) {
        PathBuf::from(&file_path)
    } else {
        default_local_backup_dir(dir, kind == "local")?.join(&file_path)
    };
    ensure!(path.is_file(), "Backup file not found: {}", path.display());
    let meta = std::fs::metadata(&path)?;
    let mut magic = [0u8; 32];
    let n = File::open(&path)?.read(&mut magic)?;
    let header = &magic[..n];
    let format = if header.starts_with(b"SQLite format 3\0") {
        "sqlite"
    } else if n >= 19
        && (&header[4..19] == b"Standard ACE DB" || &header[4..19] == b"Standard Jet DB")
    {
        "access"
    } else if header.starts_with(b"PGDMP") {
        "pg_custom"
    } else if header.starts_with(&[0x1f, 0x8b]) {
        "gzip"
    } else {
        "sql"
    };
    Ok(json!({
        "kind": kind,
        "database": database,
        "filePath": path.to_string_lossy(),
        "sizeBytes": meta.len() as i64,
        "format": format,
        "files": []
    }))
}

fn sql_literal_for_dump(v: &Value, kind: &str) -> String {
    match v {
        Value::Null => "NULL".to_string(),
        Value::Bool(b) => {
            if kind == "postgres" {
                if *b { "TRUE".to_string() } else { "FALSE".to_string() }
            } else if *b {
                "1".to_string()
            } else {
                "0".to_string()
            }
        }
        Value::Number(n) => n.to_string(),
        Value::String(s) => format!("'{}'", s.replace('\'', "''")),
        Value::Object(_) | Value::Array(_) => {
            format!("'{}'", v.to_string().replace('\'', "''"))
        }
    }
}

async fn pg_rust_dump(src: &Value, target_path: &Path) -> Result<u64> {
    let pool = remote::get_pg_pool(src).await?;
    let mut conn = pool.acquire().await?;
    if let Some(p) = target_path.parent() {
        std::fs::create_dir_all(p)?;
    }
    let tmp = target_path.with_extension("sql.vcore-part");
    let mut w = BufWriter::with_capacity(64 * 1024, File::create(&tmp)?);
    writeln!(w, "-- VCORE Database Studio PostgreSQL Backup")?;
    writeln!(w, "-- Generated at {}", chrono::Utc::now().to_rfc3339())?;
    writeln!(w, "BEGIN;\n")?;

    let tables: Vec<(String, String)> = sqlx::query_as(
        "SELECT table_schema, table_name
         FROM information_schema.tables
         WHERE table_type = 'BASE TABLE'
           AND table_schema NOT IN ('pg_catalog', 'information_schema')
         ORDER BY table_schema, table_name",
    )
    .fetch_all(&mut *conn)
    .await?;

    for (schema, table) in &tables {
        let cols: Vec<(String, String, String, Option<String>)> = sqlx::query_as(
            "SELECT c.column_name,
                    pg_catalog.format_type(a.atttypid, a.atttypmod),
                    c.is_nullable,
                    c.column_default
             FROM information_schema.columns c
             JOIN pg_namespace n ON n.nspname = c.table_schema
             JOIN pg_class cl ON cl.relnamespace = n.oid AND cl.relname = c.table_name
             JOIN pg_attribute a ON a.attrelid = cl.oid AND a.attname = c.column_name
             WHERE c.table_schema = $1 AND c.table_name = $2
             ORDER BY c.ordinal_position",
        )
        .bind(schema)
        .bind(table)
        .fetch_all(&mut *conn)
        .await?;

        let pks: Vec<(String,)> = sqlx::query_as(
            "SELECT a.attname
             FROM pg_index i
             JOIN pg_class cl ON cl.oid = i.indrelid
             JOIN pg_namespace n ON n.oid = cl.relnamespace
             JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
             WHERE i.indisprimary AND n.nspname = $1 AND cl.relname = $2",
        )
        .bind(schema)
        .bind(table)
        .fetch_all(&mut *conn)
        .await?;

        let qual = format!("{}.{}", pg_quote(schema), pg_quote(table));
        writeln!(w, "DROP TABLE IF EXISTS {qual} CASCADE;")?;
        writeln!(w, "CREATE TABLE {qual} (")?;
        let mut defs: Vec<String> = cols
            .iter()
            .map(|(cname, dtype, nullable, def)| {
                let mut s = format!("  {} {}", pg_quote(cname), dtype);
                if nullable == "NO" {
                    s.push_str(" NOT NULL");
                }
                if let Some(d) = def {
                    s.push_str(" DEFAULT ");
                    s.push_str(d);
                }
                s
            })
            .collect();
        if !pks.is_empty() {
            let pk_cols: Vec<String> = pks.iter().map(|(c,)| pg_quote(c)).collect();
            defs.push(format!("  PRIMARY KEY ({})", pk_cols.join(", ")));
        }
        writeln!(w, "{}\n);", defs.join(",\n"))?;

        let col_names: Vec<String> = cols.iter().map(|(c, _, _, _)| pg_quote(c)).collect();
        let select_cols: Vec<String> = cols
            .iter()
            .map(|(c, _, _, _)| format!("{}::text", pg_quote(c)))
            .collect();
        if !select_cols.is_empty() {
            let query_sql = format!("SELECT {} FROM {qual}", select_cols.join(", "));
            let mut stream = (&mut *conn).fetch_many(query_sql.as_str());
            let mut row_count = 0usize;
            while let Some(item) = stream.try_next().await? {
                if let Either::Right(row) = item {
                    let mut vals = Vec::with_capacity(cols.len());
                    for i in 0..cols.len() {
                        let v: Option<String> = row.try_get(i).ok().flatten();
                        vals.push(match v {
                            None => "NULL".to_string(),
                            Some(s) => format!("'{}'", s.replace('\'', "''")),
                        });
                    }
                    writeln!(
                        w,
                        "INSERT INTO {qual} ({}) VALUES ({});",
                        col_names.join(", "),
                        vals.join(", ")
                    )?;
                    row_count += 1;
                    if row_count >= 500_000 {
                        break;
                    }
                }
            }
        }
        writeln!(w)?;
    }

    writeln!(w, "COMMIT;")?;
    w.flush()?;
    drop(w);
    if target_path.exists() {
        let _ = std::fs::remove_file(target_path);
    }
    std::fs::rename(&tmp, target_path)?;
    Ok(std::fs::metadata(target_path)?.len())
}

async fn mysql_rust_dump(src: &Value, target_path: &Path) -> Result<u64> {
    let pool = remote::get_mysql_pool(src).await?;
    let mut conn = pool.acquire().await?;
    if let Some(p) = target_path.parent() {
        std::fs::create_dir_all(p)?;
    }
    let tmp = target_path.with_extension("sql.vcore-part");
    let mut w = BufWriter::with_capacity(64 * 1024, File::create(&tmp)?);
    writeln!(w, "-- VCORE Database Studio MySQL Backup")?;
    writeln!(w, "-- Generated at {}", chrono::Utc::now().to_rfc3339())?;
    writeln!(w, "SET FOREIGN_KEY_CHECKS=0;\n")?;

    let tables: Vec<(String, String)> = sqlx::query_as(
        "SELECT table_name, table_type
         FROM information_schema.tables
         WHERE table_schema = DATABASE()
         ORDER BY table_type, table_name",
    )
    .fetch_all(&mut *conn)
    .await?;

    for (name, ttype) in &tables {
        let q = mysql_quote(name);
        if ttype.eq_ignore_ascii_case("VIEW") {
            if let Ok(row) = sqlx::query(&format!("SHOW CREATE VIEW {q}"))
                .fetch_one(&mut *conn)
                .await
            {
                if let Ok(ddl) = row.try_get::<String, _>(1) {
                    writeln!(w, "DROP VIEW IF EXISTS {q};")?;
                    writeln!(w, "{ddl};\n")?;
                }
            }
            continue;
        }
        if let Ok(row) = sqlx::query(&format!("SHOW CREATE TABLE {q}"))
            .fetch_one(&mut *conn)
            .await
        {
            if let Ok(ddl) = row.try_get::<String, _>(1) {
                writeln!(w, "DROP TABLE IF EXISTS {q};")?;
                writeln!(w, "{ddl};")?;
            }
        }
        let query_sql = format!("SELECT * FROM {q}");
        let mut stream = (&mut *conn).fetch_many(query_sql.as_str());
        let mut row_count = 0usize;
        while let Some(item) = stream.try_next().await? {
            if let Either::Right(row) = item {
                let col_names: Vec<String> = row
                    .columns()
                    .iter()
                    .map(|c| mysql_quote(c.name()))
                    .collect();
                let mut vals = Vec::with_capacity(col_names.len());
                for (i, col) in row.columns().iter().enumerate() {
                    let tname = col.type_info().name();
                    let val = match row.try_get_unchecked::<Option<String>, _>(i) {
                        Ok(Some(s)) => {
                            let u = tname.to_ascii_uppercase();
                            if matches!(
                                u.as_str(),
                                "INT" | "BIGINT" | "SMALLINT" | "TINYINT" | "MEDIUMINT" | "FLOAT" | "DOUBLE" | "DECIMAL"
                            ) && s.parse::<f64>().is_ok()
                            {
                                s
                            } else {
                                format!("'{}'", s.replace('\\', "\\\\").replace('\'', "''"))
                            }
                        }
                        Ok(None) => "NULL".to_string(),
                        Err(_) => "NULL".to_string(),
                    };
                    vals.push(val);
                }
                writeln!(
                    w,
                    "INSERT INTO {q} ({}) VALUES ({});",
                    col_names.join(", "),
                    vals.join(", ")
                )?;
                row_count += 1;
                if row_count >= 500_000 {
                    break;
                }
            }
        }
        writeln!(w)?;
    }

    writeln!(w, "SET FOREIGN_KEY_CHECKS=1;")?;
    w.flush()?;
    drop(w);
    if target_path.exists() {
        let _ = std::fs::remove_file(target_path);
    }
    std::fs::rename(&tmp, target_path)?;
    Ok(std::fs::metadata(target_path)?.len())
}

fn split_sql_script(sql: &str) -> Vec<String> {
    let mut out = Vec::new();
    let bytes = sql.as_bytes();
    let n = bytes.len();
    let mut i = 0usize;
    let mut start = 0usize;
    let mut in_single = false;
    let mut in_double = false;
    let mut in_line_comment = false;
    let mut in_block_comment = false;
    while i < n {
        let b = bytes[i];
        let next = if i + 1 < n { bytes[i + 1] } else { 0 };
        if in_line_comment {
            if b == b'\n' {
                in_line_comment = false;
            }
            i += 1;
            continue;
        }
        if in_block_comment {
            if b == b'*' && next == b'/' {
                in_block_comment = false;
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        if !in_single && !in_double {
            if b == b'-' && next == b'-' {
                in_line_comment = true;
                i += 2;
                continue;
            }
            if b == b'/' && next == b'*' {
                in_block_comment = true;
                i += 2;
                continue;
            }
        }
        if b == b'\'' && !in_double {
            if in_single && next == b'\'' {
                i += 2;
                continue;
            }
            in_single = !in_single;
            i += 1;
            continue;
        }
        if b == b'"' && !in_single {
            in_double = !in_double;
            i += 1;
            continue;
        }
        if b == b';' && !in_single && !in_double {
            let chunk = sql[start..i].trim();
            if !chunk.is_empty() {
                out.push(chunk.to_string());
            }
            start = i + 1;
        }
        i += 1;
    }
    let tail = sql[start..].trim();
    if !tail.is_empty() {
        out.push(tail.to_string());
    }
    out
}

pub(super) async fn run_backup(
    s: &AppState,
    app_path: &Path,
    dir: &Path,
    owner: &str,
    args: &Value,
) -> Result<Value> {
    let src = &args["source"];
    let kind = field(src, "kind").to_string();
    let conn_id = field(src, "id").to_string();
    let conn_name = field(src, "name").to_string();
    let engine = field(src, "engine").to_string();
    let database = {
        let d = field(args, "database").trim();
        if !d.is_empty() {
            d.to_string()
        } else if !field(src, "database").is_empty() {
            field(src, "database").to_string()
        } else if kind == "local" {
            "VCORE Local".to_string()
        } else {
            conn_name.clone()
        }
    };
    let raw_file = field(args, "filePath").trim().to_string();
    let started = Instant::now();
    let run_id = vcore_core::new_uuid_v7();

    let outcome: Result<(String, Option<i64>, String)> = async {
        match kind.as_str() {
            "local" => {
                let res = crate::settings_tools::execute(
                    s,
                    json!({"action":"run","area":"database","data":{"operation":"backup"}}),
                )
                .await?;
                let path = res["backup"]
                    .as_str()
                    .ok_or_else(|| anyhow!("Backup succeeded but did not return a path."))?
                    .to_string();
                let size = std::fs::metadata(&path).ok().map(|m| m.len() as i64);
                Ok((path, size, "Portable app backup created.".to_string()))
            }
            "sqlite" => {
                let src_file = field(src, "path").trim();
                ensure!(!src_file.is_empty(), "SQLite database path is missing.");
                let target = if is_abs_host_path(&raw_file) {
                    PathBuf::from(&raw_file)
                } else {
                    let fname = if raw_file.is_empty() {
                        format!(
                            "{}_{}.db",
                            sanitize_filename(&database),
                            chrono::Local::now().format("%Y%m%d_%H%M")
                        )
                    } else {
                        raw_file.clone()
                    };
                    default_local_backup_dir(dir, false)?.join(fname)
                };
                if let Some(parent) = target.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                let src_owned = PathBuf::from(src_file);
                let target_clone = target.clone();
                let size = tokio::task::spawn_blocking(move || -> Result<i64> {
                    let tmp = target_clone.with_extension("db.vcore-part");
                    let src_db = Connection::open_with_flags(&src_owned, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
                    src_db.busy_timeout(Duration::from_secs(3))?;
                    let mut dst_db = Connection::open(&tmp)?;
                    {
                        let b = Backup::new(&src_db, &mut dst_db)?;
                        b.run_to_completion(200, Duration::from_millis(5), None)?;
                    }
                    drop(dst_db);
                    drop(src_db);
                    if target_clone.exists() {
                        let _ = std::fs::remove_file(&target_clone);
                    }
                    std::fs::rename(&tmp, &target_clone)?;
                    Ok(std::fs::metadata(&target_clone)?.len() as i64)
                })
                .await??;
                Ok((
                    target.to_string_lossy().to_string(),
                    Some(size),
                    "SQLite online backup completed.".to_string(),
                ))
            }
            "access" => {
                let src_file = field(src, "path").trim();
                ensure!(!src_file.is_empty(), "Microsoft Access database path is missing.");
                let src_path = PathBuf::from(src_file);
                ensure!(src_path.is_file(), "Microsoft Access file not found: {}", src_path.display());
                let src_ext = src_path
                    .extension()
                    .and_then(|e| e.to_str())
                    .filter(|e| e.eq_ignore_ascii_case("mdb") || e.eq_ignore_ascii_case("accdb"))
                    .unwrap_or("accdb");
                let target = if is_abs_host_path(&raw_file) {
                    PathBuf::from(&raw_file)
                } else {
                    let fname = if raw_file.is_empty() {
                        format!(
                            "{}_{}.{}",
                            sanitize_filename(&database),
                            chrono::Local::now().format("%Y%m%d_%H%M"),
                            src_ext
                        )
                    } else {
                        raw_file.clone()
                    };
                    default_local_backup_dir(dir, false)?.join(fname)
                };
                let target_clone = target.clone();
                let bytes = tokio::task::spawn_blocking(move || atomic_copy_file(&src_path, &target_clone))
                    .await??;
                Ok((
                    target.to_string_lossy().to_string(),
                    Some(bytes as i64),
                    "Microsoft Access backup completed.".to_string(),
                ))
            }
            "sqlserver" => {
                ensure!(!database.is_empty(), "Database name is required.");
                ensure!(!raw_file.is_empty(), "Backup file path is required.");
                let resolved_path = if is_abs_host_path(&raw_file) {
                    raw_file.clone()
                } else {
                    let def_dir = mssql_instance_backup_dir(src).await;
                    if !def_dir.is_empty() {
                        format!("{}{}", with_trailing_sep(&def_dir), raw_file)
                    } else {
                        raw_file.clone()
                    }
                };
                let mut with_opts = vec![
                    "FORMAT".to_string(),
                    "INIT".to_string(),
                    format!("NAME = {}", sql_lit(&format!("{database} full backup"))),
                ];
                if args["compression"] == true {
                    with_opts.push("COMPRESSION".to_string());
                }
                let sql = format!(
                    "BACKUP DATABASE {} TO DISK = {} WITH {};",
                    mssql_bracket(&database),
                    sql_lit(&resolved_path),
                    with_opts.join(", ")
                );
                mssql_query(src, "master", "backup_run", &sql).await?;
                if args["verify"] == true {
                    let verify_sql =
                        format!("RESTORE VERIFYONLY FROM DISK = {};", sql_lit(&resolved_path));
                    mssql_query(src, "master", "backup_run", &verify_sql).await?;
                }
                let mut size = std::fs::metadata(&resolved_path).ok().map(|m| m.len() as i64);
                if size.is_none() {
                    if let Ok(sz) = mssql_query(
                        src,
                        "master",
                        "query",
                        &format!(
                            "SELECT DATALENGTH(f.BulkColumn) FROM OPENROWSET(BULK {}, SINGLE_BLOB) AS f;",
                            sql_lit(&resolved_path)
                        ),
                    )
                    .await
                    {
                        size = sz["results"][0]["rows"][0][0].as_i64();
                    }
                }
                let msg = if args["verify"] == true {
                    "SQL Server backup completed and verified."
                } else {
                    "SQL Server backup completed."
                };
                Ok((resolved_path, size, msg.to_string()))
            }
            "postgres" => {
                ensure!(!database.is_empty(), "Database name is required.");
                let fname = if raw_file.is_empty() {
                    format!(
                        "{}_{}.sql",
                        sanitize_filename(&database),
                        chrono::Local::now().format("%Y%m%d_%H%M")
                    )
                } else {
                    raw_file.clone()
                };
                let target = if is_abs_host_path(&fname) {
                    PathBuf::from(&fname)
                } else {
                    default_local_backup_dir(dir, false)?.join(&fname)
                };
                if let Some(p) = target.parent() {
                    std::fs::create_dir_all(p)?;
                }
                let is_custom = target
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| matches!(e.to_ascii_lowercase().as_str(), "dump" | "backup"))
                    .unwrap_or(false);
                let pg_dump = find_cli_binary("pg_dump", &["C:\\Program Files\\PostgreSQL"]);
                if let Some(bin) = pg_dump {
                    let target_src = source_for_database(src, &database);
                    let (host, port) = remote::resolve_endpoint(&target_src).await?;
                    let mut cmd = Command::new(bin);
                    #[cfg(windows)]
                    cmd.creation_flags(0x0800_0000);
                    cmd.args([
                        "-h",
                        &host,
                        "-p",
                        &port.to_string(),
                        "-U",
                        field(&target_src, "user"),
                        "-d",
                        &database,
                        if is_custom { "-Fc" } else { "-Fp" },
                        "-f",
                        &target.to_string_lossy(),
                    ])
                    .env("PGPASSWORD", field(&target_src, "password"))
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());
                    let out = cmd.output().await?;
                    if !out.status.success() {
                        let err_txt = String::from_utf8_lossy(&out.stderr).trim().to_string();
                        bail!(
                            "pg_dump failed: {}",
                            if err_txt.is_empty() { "unknown error".to_string() } else { err_txt }
                        );
                    }
                    let size = std::fs::metadata(&target).ok().map(|m| m.len() as i64);
                    Ok((
                        target.to_string_lossy().to_string(),
                        size,
                        "PostgreSQL pg_dump backup completed.".to_string(),
                    ))
                } else {
                    ensure!(
                        !is_custom,
                        "Custom .dump format requires pg_dump on PATH. Use a .sql filename to use the built-in SQL backup."
                    );
                    let target_src = source_for_database(src, &database);
                    let bytes = pg_rust_dump(&target_src, &target).await?;
                    Ok((
                        target.to_string_lossy().to_string(),
                        Some(bytes as i64),
                        "PostgreSQL SQL backup completed (built-in engine).".to_string(),
                    ))
                }
            }
            "mysql" => {
                ensure!(!database.is_empty(), "Database name is required.");
                let fname = if raw_file.is_empty() {
                    format!(
                        "{}_{}.sql",
                        sanitize_filename(&database),
                        chrono::Local::now().format("%Y%m%d_%H%M")
                    )
                } else {
                    raw_file.clone()
                };
                let target = if is_abs_host_path(&fname) {
                    PathBuf::from(&fname)
                } else {
                    default_local_backup_dir(dir, false)?.join(&fname)
                };
                if let Some(p) = target.parent() {
                    std::fs::create_dir_all(p)?;
                }
                let mysqldump = find_cli_binary(
                    "mysqldump",
                    &["C:\\Program Files\\MySQL", "C:\\Program Files\\MariaDB"],
                );
                if let Some(bin) = mysqldump {
                    let target_src = source_for_database(src, &database);
                    let (host, port) = remote::resolve_endpoint(&target_src).await?;
                    let mut cmd = Command::new(bin);
                    #[cfg(windows)]
                    cmd.creation_flags(0x0800_0000);
                    cmd.args([
                        "-h",
                        &host,
                        "-P",
                        &port.to_string(),
                        "-u",
                        field(&target_src, "user"),
                        "--single-transaction",
                        "--routines",
                        "--triggers",
                        "--result-file",
                        &target.to_string_lossy(),
                        &database,
                    ])
                    .env("MYSQL_PWD", field(&target_src, "password"))
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());
                    let out = cmd.output().await?;
                    if !out.status.success() {
                        let err_txt = String::from_utf8_lossy(&out.stderr).trim().to_string();
                        bail!(
                            "mysqldump failed: {}",
                            if err_txt.is_empty() { "unknown error".to_string() } else { err_txt }
                        );
                    }
                    let size = std::fs::metadata(&target).ok().map(|m| m.len() as i64);
                    Ok((
                        target.to_string_lossy().to_string(),
                        size,
                        "MySQL mysqldump backup completed.".to_string(),
                    ))
                } else {
                    let target_src = source_for_database(src, &database);
                    let bytes = mysql_rust_dump(&target_src, &target).await?;
                    Ok((
                        target.to_string_lossy().to_string(),
                        Some(bytes as i64),
                        "MySQL SQL backup completed (built-in engine).".to_string(),
                    ))
                }
            }
            "odbc" => {
                let fname = if raw_file.is_empty() {
                    format!(
                        "{}_{}.sql",
                        sanitize_filename(&database),
                        chrono::Local::now().format("%Y%m%d_%H%M")
                    )
                } else {
                    raw_file.clone()
                };
                let target = if is_abs_host_path(&fname) {
                    PathBuf::from(&fname)
                } else {
                    default_local_backup_dir(dir, false)?.join(&fname)
                };
                if let Some(p) = target.parent() {
                    std::fs::create_dir_all(p)?;
                }
                let schema = remote::dispatch(&json!({"op": "schema", "source": src})).await?;
                let objs = schema["objects"].as_array().cloned().unwrap_or_default();
                let tmp = target.with_extension("sql.vcore-part");
                let mut w = BufWriter::new(File::create(&tmp)?);
                writeln!(w, "-- VCORE Database Studio ODBC Logical SQL Backup")?;
                writeln!(w, "-- Generated at {}\n", chrono::Utc::now().to_rfc3339())?;
                for o in objs {
                    if o["type"].as_str() != Some("table") {
                        continue;
                    }
                    let tname = o["name"].as_str().unwrap_or_default();
                    let schema_n = o["schema"].as_str().unwrap_or_default();
                    let qual = if schema_n.is_empty() {
                        pg_quote(tname)
                    } else {
                        format!("{}.{}", pg_quote(schema_n), pg_quote(tname))
                    };
                    if let Ok(qres) = remote::windows(
                        &json!({"op": "query", "source": src, "maxRows": 50000}),
                        &format!("SELECT * FROM {qual}"),
                    )
                    .await
                    {
                        if let (Some(cols), Some(rows)) = (
                            qres["results"][0]["columns"].as_array(),
                            qres["results"][0]["rows"].as_array(),
                        ) {
                            let cnames: Vec<String> = cols
                                .iter()
                                .map(|c| pg_quote(c.as_str().unwrap_or_default()))
                                .collect();
                            for r in rows {
                                if let Some(arr) = r.as_array() {
                                    let vals: Vec<String> = arr
                                        .iter()
                                        .map(|v| sql_literal_for_dump(v, "odbc"))
                                        .collect();
                                    writeln!(
                                        w,
                                        "INSERT INTO {qual} ({}) VALUES ({});",
                                        cnames.join(", "),
                                        vals.join(", ")
                                    )?;
                                }
                            }
                        }
                    }
                }
                w.flush()?;
                drop(w);
                if target.exists() {
                    let _ = std::fs::remove_file(&target);
                }
                std::fs::rename(&tmp, &target)?;
                let size = std::fs::metadata(&target).ok().map(|m| m.len() as i64);
                Ok((
                    target.to_string_lossy().to_string(),
                    size,
                    "ODBC logical SQL backup completed.".to_string(),
                ))
            }
            _ => bail!("Unsupported database engine for backup: {kind}"),
        }
    }
    .await;

    let _ = app_path;
    let duration_ms = started.elapsed().as_millis() as i64;
    let dir_c = dir.to_path_buf();
    let owner_c = owner.to_string();
    match outcome {
        Ok((file_path, size_bytes, msg)) => {
            let fp_c = file_path.clone();
            let id_c = run_id.clone();
            let cid_c = conn_id.clone();
            let cname_c = conn_name.clone();
            let eng_c = engine.clone();
            let kind_c = kind.clone();
            let db_c = database.clone();
            let msg_c = msg.clone();
            let _ = tokio::task::spawn_blocking(move || {
                store::backup_history_add(
                    &dir_c, &owner_c, &id_c, &cid_c, &cname_c, &eng_c, &kind_c, &db_c, "BACKUP",
                    &fp_c, size_bytes, duration_ms, "SUCCESS", &msg_c,
                )
            })
            .await;
            Ok(json!({
                "id": run_id,
                "status": "SUCCESS",
                "filePath": file_path,
                "sizeBytes": size_bytes,
                "durationMs": duration_ms,
                "message": msg
            }))
        }
        Err(err) => {
            let err_msg = err.to_string();
            let err_c = err_msg.clone();
            let id_c = run_id.clone();
            let cid_c = conn_id.clone();
            let cname_c = conn_name.clone();
            let eng_c = engine.clone();
            let kind_c = kind.clone();
            let db_c = database.clone();
            let fp_c = raw_file.clone();
            let _ = tokio::task::spawn_blocking(move || {
                store::backup_history_add(
                    &dir_c, &owner_c, &id_c, &cid_c, &cname_c, &eng_c, &kind_c, &db_c, "BACKUP",
                    &fp_c, None, duration_ms, "FAILED", &err_c,
                )
            })
            .await;
            Err(err)
        }
    }
}

pub(super) async fn run_restore(
    app_path: &Path,
    dir: &Path,
    owner: &str,
    args: &Value,
) -> Result<Value> {
    let src = &args["source"];
    let kind = field(src, "kind").to_string();
    let conn_id = field(src, "id").to_string();
    let conn_name = field(src, "name").to_string();
    let engine = field(src, "engine").to_string();
    let database = {
        let d = field(args, "database").trim();
        if !d.is_empty() {
            d.to_string()
        } else if !field(src, "database").is_empty() {
            field(src, "database").to_string()
        } else if kind == "local" {
            "VCORE Local".to_string()
        } else {
            conn_name.clone()
        }
    };
    let confirm_db = field(args, "confirmDatabase").trim().to_string();
    let raw_file = field(args, "filePath").trim().to_string();
    ensure!(!raw_file.is_empty(), "Backup file path is required.");
    ensure!(
        confirm_db == database,
        "Type \"{database}\" exactly to confirm restore."
    );

    let started = Instant::now();
    let run_id = vcore_core::new_uuid_v7();

    let outcome: Result<(String, Option<i64>, String, Option<String>)> = async {
        match kind.as_str() {
            "local" => {
                bail!(
                    "VCORE Local is the live running app database and cannot be overwritten in-place. Use 'Restore into editable copy' to open a snapshot safely."
                );
            }
            "sqlite" => {
                ensure!(
                    src["writable"] == true,
                    "Enable writes on this SQLite connection before restoring into it."
                );
                let target_db = PathBuf::from(field(src, "path").trim());
                ensure!(!target_db.as_os_str().is_empty(), "Target SQLite path missing.");
                let backup_file = if is_abs_host_path(&raw_file) {
                    PathBuf::from(&raw_file)
                } else {
                    default_local_backup_dir(dir, false)?.join(&raw_file)
                };
                ensure!(
                    backup_file.is_file(),
                    "Backup file not found: {}",
                    backup_file.display()
                );
                let size = std::fs::metadata(&backup_file).ok().map(|m| m.len() as i64);
                let backup_clone = backup_file.clone();
                let target_clone = target_db.clone();
                tokio::task::spawn_blocking(move || -> Result<()> {
                    // Validate backup integrity first
                    let check_conn =
                        Connection::open_with_flags(&backup_clone, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
                    let integrity: String =
                        check_conn.query_row("PRAGMA integrity_check;", [], |r| r.get(0))?;
                    ensure!(
                        integrity.eq_ignore_ascii_case("ok"),
                        "Backup integrity check failed: {integrity}"
                    );
                    // Save a pre-restore safety snapshot next to target
                    if target_clone.exists() {
                        let safety = target_clone.with_extension(format!(
                            "pre-restore-{}.db",
                            chrono::Local::now().format("%Y%m%d_%H%M%S")
                        ));
                        let _ = std::fs::copy(&target_clone, &safety);
                    }
                    let mut dst = Connection::open(&target_clone)?;
                    dst.busy_timeout(Duration::from_secs(5))?;
                    {
                        let b = Backup::new(&check_conn, &mut dst)?;
                        b.run_to_completion(200, Duration::from_millis(5), None)?;
                    }
                    Ok(())
                })
                .await??;
                Ok((
                    backup_file.to_string_lossy().to_string(),
                    size,
                    "SQLite database restored cleanly (pre-restore safety copy created).".to_string(),
                    None,
                ))
            }
            "access" => {
                ensure!(
                    src["writable"] == true,
                    "Enable writes on this Microsoft Access connection before restoring into it."
                );
                let target_db = PathBuf::from(field(src, "path").trim());
                ensure!(!target_db.as_os_str().is_empty(), "Target Microsoft Access path missing.");
                let backup_file = if is_abs_host_path(&raw_file) {
                    PathBuf::from(&raw_file)
                } else {
                    default_local_backup_dir(dir, false)?.join(&raw_file)
                };
                ensure!(
                    backup_file.is_file(),
                    "Backup file not found: {}",
                    backup_file.display()
                );
                let mut hdr = [0u8; 32];
                let hn = File::open(&backup_file)?.read(&mut hdr)?;
                ensure!(
                    hn >= 19
                        && (&hdr[4..19] == b"Standard ACE DB" || &hdr[4..19] == b"Standard Jet DB"),
                    "Selected file does not appear to be a valid Microsoft Access (.accdb / .mdb) database."
                );
                let size = std::fs::metadata(&backup_file).ok().map(|m| m.len() as i64);
                remote::reset_windows_worker().await;
                let backup_clone = backup_file.clone();
                let target_clone = target_db.clone();
                tokio::task::spawn_blocking(move || -> Result<()> {
                    if target_clone.exists() {
                        let ext = target_clone
                            .extension()
                            .and_then(|e| e.to_str())
                            .unwrap_or("accdb");
                        let safety = target_clone.with_extension(format!(
                            "pre-restore-{}.{ext}",
                            chrono::Local::now().format("%Y%m%d_%H%M%S")
                        ));
                        let _ = std::fs::copy(&target_clone, &safety);
                    }
                    atomic_copy_file(&backup_clone, &target_clone)?;
                    Ok(())
                })
                .await??;
                Ok((
                    backup_file.to_string_lossy().to_string(),
                    size,
                    "Microsoft Access database restored cleanly (pre-restore safety copy created).".to_string(),
                    None,
                ))
            }
            "sqlserver" => {
                ensure!(!database.is_empty(), "Database name is required.");
                let resolved_file = if is_abs_host_path(&raw_file) {
                    raw_file.clone()
                } else {
                    let def_dir = mssql_instance_backup_dir(src).await;
                    if !def_dir.is_empty() {
                        format!("{}{}", with_trailing_sep(&def_dir), raw_file)
                    } else {
                        raw_file.clone()
                    }
                };
                let (files, _, _, _, _) = mssql_build_restore_plan(
                    src,
                    &resolved_file,
                    &database,
                    field(args, "dataFile"),
                    field(args, "logFile"),
                )
                .await?;

                let close_conns = args["closeConnections"] != false;
                let exists_res = mssql_query(
                    src,
                    "master",
                    "query",
                    &format!(
                        "SELECT COUNT(*) FROM sys.databases WHERE name = {};",
                        sql_lit(&database)
                    ),
                )
                .await?;
                let db_exists = exists_res["results"][0]["rows"][0][0].as_i64().unwrap_or(0) > 0;
                let mut single_user = false;
                if close_conns && db_exists {
                    mssql_query(
                        src,
                        "master",
                        "restore_run",
                        &format!(
                            "ALTER DATABASE {} SET SINGLE_USER WITH ROLLBACK IMMEDIATE;",
                            mssql_bracket(&database)
                        ),
                    )
                    .await?;
                    single_user = true;
                }

                let mut with_parts = vec!["REPLACE".to_string(), "RECOVERY".to_string()];
                for f in &files {
                    with_parts.push(format!(
                        "MOVE {} TO {}",
                        sql_lit(&f.logical_name),
                        sql_lit(&f.target_path)
                    ));
                }
                let restore_sql = format!(
                    "RESTORE DATABASE {} FROM DISK = {} WITH {};",
                    mssql_bracket(&database),
                    sql_lit(&resolved_file),
                    with_parts.join(", ")
                );
                let restore_res = mssql_query(src, "master", "restore_run", &restore_sql).await;
                if single_user {
                    let _ = mssql_query(
                        src,
                        "master",
                        "restore_run",
                        &format!("ALTER DATABASE {} SET MULTI_USER;", mssql_bracket(&database)),
                    )
                    .await;
                }
                restore_res?;
                remote::pool_close(&conn_id).await;
                let size = std::fs::metadata(&resolved_file).ok().map(|m| m.len() as i64);
                Ok((
                    resolved_file,
                    size,
                    "SQL Server database restored successfully.".to_string(),
                    None,
                ))
            }
            "postgres" => {
                ensure!(!database.is_empty(), "Database name is required.");
                let backup_file = if is_abs_host_path(&raw_file) {
                    PathBuf::from(&raw_file)
                } else {
                    default_local_backup_dir(dir, false)?.join(&raw_file)
                };
                ensure!(
                    backup_file.is_file(),
                    "Backup file not found: {}",
                    backup_file.display()
                );
                let size = std::fs::metadata(&backup_file).ok().map(|m| m.len() as i64);
                let mut magic = [0u8; 5];
                let n = File::open(&backup_file)?.read(&mut magic)?;
                let is_custom = n >= 5 && &magic[..5] == b"PGDMP";
                let target_src = source_for_database(src, &database);
                let (host, port) = remote::resolve_endpoint(&target_src).await?;

                if is_custom {
                    let bin = find_cli_binary("pg_restore", &["C:\\Program Files\\PostgreSQL"])
                        .ok_or_else(|| {
                            anyhow!("Restoring a custom .dump archive requires pg_restore on PATH.")
                        })?;
                    let mut cmd = Command::new(bin);
                    #[cfg(windows)]
                    cmd.creation_flags(0x0800_0000);
                    cmd.args([
                        "--clean",
                        "--if-exists",
                        "--no-owner",
                        "-h",
                        &host,
                        "-p",
                        &port.to_string(),
                        "-U",
                        field(&target_src, "user"),
                        "-d",
                        &database,
                        &backup_file.to_string_lossy(),
                    ])
                    .env("PGPASSWORD", field(&target_src, "password"))
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());
                    let out = cmd.output().await?;
                    if !out.status.success() {
                        let err_txt = String::from_utf8_lossy(&out.stderr).trim().to_string();
                        bail!("pg_restore failed: {err_txt}");
                    }
                } else if let Some(bin) = find_cli_binary("psql", &["C:\\Program Files\\PostgreSQL"]) {
                    let mut cmd = Command::new(bin);
                    #[cfg(windows)]
                    cmd.creation_flags(0x0800_0000);
                    cmd.args([
                        "-v",
                        "ON_ERROR_STOP=1",
                        "-h",
                        &host,
                        "-p",
                        &port.to_string(),
                        "-U",
                        field(&target_src, "user"),
                        "-d",
                        &database,
                        "-f",
                        &backup_file.to_string_lossy(),
                    ])
                    .env("PGPASSWORD", field(&target_src, "password"))
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());
                    let out = cmd.output().await?;
                    if !out.status.success() {
                        let err_txt = String::from_utf8_lossy(&out.stderr).trim().to_string();
                        bail!("psql restore failed: {err_txt}");
                    }
                } else {
                    let sql_text = std::fs::read_to_string(&backup_file)?;
                    let pool = remote::get_pg_pool(&target_src).await?;
                    let mut conn = pool.acquire().await?;
                    for stmt in split_sql_script(&sql_text) {
                        conn.execute(stmt.as_str()).await?;
                    }
                }
                Ok((
                    backup_file.to_string_lossy().to_string(),
                    size,
                    "PostgreSQL database restored successfully.".to_string(),
                    None,
                ))
            }
            "mysql" => {
                ensure!(!database.is_empty(), "Database name is required.");
                let backup_file = if is_abs_host_path(&raw_file) {
                    PathBuf::from(&raw_file)
                } else {
                    default_local_backup_dir(dir, false)?.join(&raw_file)
                };
                ensure!(
                    backup_file.is_file(),
                    "Backup file not found: {}",
                    backup_file.display()
                );
                let size = std::fs::metadata(&backup_file).ok().map(|m| m.len() as i64);
                let target_src = source_for_database(src, &database);
                let (host, port) = remote::resolve_endpoint(&target_src).await?;

                if let Some(bin) = find_cli_binary(
                    "mysql",
                    &["C:\\Program Files\\MySQL", "C:\\Program Files\\MariaDB"],
                ) {
                    let file_in = File::open(&backup_file)?;
                    let mut cmd = Command::new(bin);
                    #[cfg(windows)]
                    cmd.creation_flags(0x0800_0000);
                    cmd.args([
                        "-h",
                        &host,
                        "-P",
                        &port.to_string(),
                        "-u",
                        field(&target_src, "user"),
                        &database,
                    ])
                    .env("MYSQL_PWD", field(&target_src, "password"))
                    .stdin(Stdio::from(file_in))
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());
                    let out = cmd.output().await?;
                    if !out.status.success() {
                        let err_txt = String::from_utf8_lossy(&out.stderr).trim().to_string();
                        bail!("mysql restore failed: {err_txt}");
                    }
                } else {
                    let sql_text = std::fs::read_to_string(&backup_file)?;
                    let pool = remote::get_mysql_pool(&target_src).await?;
                    let mut conn = pool.acquire().await?;
                    let _ = conn.execute("SET FOREIGN_KEY_CHECKS=0").await;
                    let mut run_err: Option<anyhow::Error> = None;
                    for stmt in split_sql_script(&sql_text) {
                        if let Err(e) = conn.execute(stmt.as_str()).await {
                            run_err = Some(e.into());
                            break;
                        }
                    }
                    let _ = conn.execute("SET FOREIGN_KEY_CHECKS=1").await;
                    if let Some(e) = run_err {
                        return Err(e);
                    }
                }
                Ok((
                    backup_file.to_string_lossy().to_string(),
                    size,
                    "MySQL database restored successfully.".to_string(),
                    None,
                ))
            }
            "odbc" => {
                let backup_file = if is_abs_host_path(&raw_file) {
                    PathBuf::from(&raw_file)
                } else {
                    default_local_backup_dir(dir, false)?.join(&raw_file)
                };
                ensure!(
                    backup_file.is_file(),
                    "Backup file not found: {}",
                    backup_file.display()
                );
                let size = std::fs::metadata(&backup_file).ok().map(|m| m.len() as i64);
                let sql_text = std::fs::read_to_string(&backup_file)?;
                for stmt in split_sql_script(&sql_text) {
                    remote::windows(&json!({"op": "restore_run", "source": src}), &stmt).await?;
                }
                Ok((
                    backup_file.to_string_lossy().to_string(),
                    size,
                    "ODBC SQL script restored successfully.".to_string(),
                    None,
                ))
            }
            _ => bail!("Unsupported database engine for restore: {kind}"),
        }
    }
    .await;

    let _ = app_path;
    let duration_ms = started.elapsed().as_millis() as i64;
    let dir_c = dir.to_path_buf();
    let owner_c = owner.to_string();
    match outcome {
        Ok((file_path, size_bytes, msg, working_copy)) => {
            let fp_c = file_path.clone();
            let id_c = run_id.clone();
            let cid_c = conn_id.clone();
            let cname_c = conn_name.clone();
            let eng_c = engine.clone();
            let kind_c = kind.clone();
            let db_c = database.clone();
            let msg_c = msg.clone();
            let _ = tokio::task::spawn_blocking(move || {
                store::backup_history_add(
                    &dir_c, &owner_c, &id_c, &cid_c, &cname_c, &eng_c, &kind_c, &db_c, "RESTORE",
                    &fp_c, size_bytes, duration_ms, "SUCCESS", &msg_c,
                )
            })
            .await;
            Ok(json!({
                "id": run_id,
                "status": "SUCCESS",
                "filePath": file_path,
                "sizeBytes": size_bytes,
                "durationMs": duration_ms,
                "message": msg,
                "workingCopy": working_copy
            }))
        }
        Err(err) => {
            let err_msg = err.to_string();
            let err_c = err_msg.clone();
            let id_c = run_id.clone();
            let cid_c = conn_id.clone();
            let cname_c = conn_name.clone();
            let eng_c = engine.clone();
            let kind_c = kind.clone();
            let db_c = database.clone();
            let fp_c = raw_file.clone();
            let _ = tokio::task::spawn_blocking(move || {
                store::backup_history_add(
                    &dir_c, &owner_c, &id_c, &cid_c, &cname_c, &eng_c, &kind_c, &db_c, "RESTORE",
                    &fp_c, None, duration_ms, "FAILED", &err_c,
                )
            })
            .await;
            Err(err)
        }
    }
}

pub(super) async fn download_backup(dir: &Path, args: &Value) -> Result<Value> {
    let src = &args["source"];
    let kind = field(src, "kind");
    let raw_file = field(args, "filePath").trim().to_string();
    let target_path = field(args, "targetPath").trim().to_string();
    ensure!(!raw_file.is_empty(), "Backup file path is required.");
    ensure!(!target_path.is_empty(), "Destination path is required.");
    let dst = PathBuf::from(&target_path);
    ensure!(dst.is_absolute(), "Destination path must be absolute.");

    // 1. Resolve bare filename when needed
    let mut resolved = raw_file.clone();
    if !is_abs_host_path(&resolved) {
        if kind == "sqlserver" {
            let def_dir = mssql_instance_backup_dir(src).await;
            ensure!(
                !def_dir.is_empty(),
                "\"{raw_file}\" is a relative name and SQL Server's default backup directory could not be read. Browse to pick the full path."
            );
            resolved = format!("{}{}", with_trailing_sep(&def_dir), raw_file);
        } else {
            let folder = default_local_backup_dir(dir, kind == "local")?;
            resolved = folder.join(&raw_file).to_string_lossy().to_string();
        }
    }

    // 2. Local fast path (works for SQLite, VCORE Local, Postgres, MySQL, ODBC, AND same-machine SQL Server)
    let local_src = PathBuf::from(&resolved);
    if local_src.is_file() {
        let dst_c = dst.clone();
        let bytes = tokio::task::spawn_blocking(move || atomic_copy_file(&local_src, &dst_c))
            .await??;
        return Ok(json!({ "path": target_path, "bytes": bytes, "transport": "local" }));
    }

    // 3. Remote SQL Server host download via OPENROWSET(BULK ...) chunked streaming straight to disk
    if kind == "sqlserver" {
        let mut resolved_src = source_for_database(src, "master");
        if resolved_src["ssh"]["enabled"] == true {
            let (h, p) = remote::resolve_endpoint(&resolved_src).await?;
            resolved_src["host"] = json!(h);
            resolved_src["port"] = json!(p);
        }
        let req = json!({
            "op": "backup_download",
            "source": resolved_src,
            "filePath": resolved,
            "targetPath": target_path
        });
        let out = remote::windows(&req, "").await?;
        return Ok(json!({
            "path": out["path"].as_str().unwrap_or(&target_path),
            "bytes": out["bytes"].as_i64().unwrap_or(0),
            "transport": "sqlserver-remote"
        }));
    }

    bail!("Backup file not found: {resolved}");
}

pub(super) async fn history_list(dir: &Path, owner: &str, args: &Value) -> Result<Value> {
    let conn_id = field(args, "connId").trim().to_string();
    let limit = args["limit"].as_i64().unwrap_or(100);
    let dir_c = dir.to_path_buf();
    let owner_c = owner.to_string();
    let mut items = tokio::task::spawn_blocking(move || {
        store::backup_history_list(
            &dir_c,
            &owner_c,
            if conn_id.is_empty() { None } else { Some(&conn_id) },
            limit,
        )
    })
    .await??;

    // Also surface existing portable app snapshots in `dir/backups/` that predate backup_history
    let mut seen_paths: HashSet<String> = items
        .iter()
        .filter_map(|i| i["filePath"].as_str().map(|s| s.to_ascii_lowercase()))
        .collect();
    let app_backups = dir.join("backups");
    if app_backups.is_dir() {
        if let Ok(rd) = std::fs::read_dir(&app_backups) {
            for entry in rd.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if !sqlite::backup_name(&name) {
                    continue;
                }
                let full = entry.path().to_string_lossy().to_string();
                if seen_paths.contains(&full.to_ascii_lowercase()) {
                    continue;
                }
                seen_paths.insert(full.to_ascii_lowercase());
                if let Ok(meta) = entry.metadata() {
                    let ts = meta
                        .modified()
                        .ok()
                        .map(|t| chrono::DateTime::<chrono::Utc>::from(t).timestamp_millis())
                        .unwrap_or(0);
                    items.push(json!({
                        "id": format!("snap:{name}"),
                        "connId": "local",
                        "connName": "VCORE Local",
                        "engine": "SQLite",
                        "kind": "local",
                        "databaseName": "VCORE Local",
                        "operation": "BACKUP",
                        "filePath": full,
                        "sizeBytes": meta.len() as i64,
                        "durationMs": Value::Null,
                        "status": "SUCCESS",
                        "message": "Portable snapshot on disk",
                        "startedAt": ts
                    }));
                }
            }
        }
    }
    items.sort_by(|a, b| b["startedAt"].as_i64().cmp(&a["startedAt"].as_i64()));
    Ok(json!({ "items": items }))
}
