use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use vcore_core::{crypto::derive_key, path_guard::resolve_contained_path};
static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
pub(crate) fn allowed(path: &str) -> bool {
    !path.contains(['\\', ':', '\0'])
        && path.split('/').all(|part| {
            let p = part.to_lowercase();
            !part.is_empty()
                && !part.starts_with('.')
                && !part.ends_with([' ', '.'])
                && !matches!(
                    p.as_str(),
                    "node_modules"
                        | "target"
                        | "dist"
                        | "build"
                        | "__pycache__"
                        | "credentials"
                        | "id_rsa"
                        | "id_ed25519"
                        | "desktop.ini"
                )
                && ![".key", ".pem", ".pfx", ".p12", ".lnk", ".bat", ".cmd", ".exe"]
                    .iter()
                    .any(|s| p.ends_with(s))
        })
}
fn scan(root: &Path, dir: &Path, files: &mut Vec<Value>, size: &mut u64) -> Result<()> {
    for ent in fs::read_dir(dir)? {
        let ent = ent?;
        let path = ent.path();
        let rel = path
            .strip_prefix(root)?
            .to_str()
            .context("Unsupported path")?
            .replace('\\', "/");
        if !allowed(&rel) || ent.file_type()?.is_symlink() || path.canonicalize()? != path {
            continue;
        }
        if ent.file_type()?.is_dir() {
            scan(root, &path, files, size)?;
            continue;
        }
        if !ent.file_type()?.is_file() || ent.metadata()?.len() > 4 * 1024 * 1024 {
            continue;
        }
        *size += ent.metadata()?.len();
        ensure!(
            *size <= 20 * 1024 * 1024 && files.len() < 3000,
            "Team sync limit 20 MB or 3000 files exceeded"
        );
        let data = fs::read(&path)?;
        files.push(json!({"path":rel,"hash":B64.encode(derive_key(&data)),"data":B64.encode(data)}));
    }
    Ok(())
}
fn snapshot(root: &Path) -> Result<Vec<Value>> {
    let root = root.canonicalize()?;
    let mut files = vec![];
    scan(&root, &root, &mut files, &mut 0)?;
    Ok(files)
}
fn apply(root: &Path, files: &[Value], base: Option<&BTreeMap<String, String>>) -> Result<Value> {
    let root = root.canonicalize()?;
    let mut saved = vec![];
    let mut conflicts = vec![];
    ensure!(files.len() <= 3000, "File limit exceeded");
    for item in files {
        let rel = item["path"].as_str().context("Missing path")?;
        ensure!(allowed(rel), "File excluded");
        let mut cursor = root.clone();
        for part in rel.split('/') {
            cursor.push(part);
            match fs::symlink_metadata(&cursor) {
                Ok(meta) => {
                    ensure!(!meta.is_symlink(), "Links are excluded");
                    #[cfg(windows)]
                    {
                        use std::os::windows::fs::MetadataExt;
                        ensure!(meta.file_attributes() & 0x400 == 0, "Reparse points are excluded");
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
                Err(e) => return Err(e.into()),
            }
        }
        let target = resolve_contained_path(&root, rel)?;
        ensure!(
            target == root.join(rel) && !target.is_symlink(),
            "Invalid destination"
        );
        let data = B64.decode(item["data"].as_str().context("Missing file")?)?;
        let hash = B64.encode(derive_key(&data));
        ensure!(item["hash"] == hash && data.len() <= 4194304, "Invalid content");
        let actual = match fs::symlink_metadata(&target) {
            Ok(m) => {
                ensure!(m.is_file() && m.len() <= 4194304, "Cannot update target");
                Some(B64.encode(derive_key(&fs::read(&target)?)))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.into()),
        };
        let expected = match base {
            Some(map) => map.get(rel).map(String::as_str),
            None => item["base"].as_str(),
        };
        if actual.as_deref() != Some(&hash) {
            if actual.as_deref() != expected {
                conflicts.push(rel);
                continue;
            }
            let dir = target.parent().unwrap();
            fs::create_dir_all(dir)?;
            let mut f = tempfile::NamedTempFile::new_in(dir)?;
            f.write_all(&data)?;
            if let Ok(m) = target.metadata() {
                f.as_file().set_permissions(m.permissions())?;
            }
            if expected.is_none() {
                f.persist_noclobber(&target)?;
            } else {
                f.persist(&target)?;
            }
        }
        saved.push(json!({"path":rel,"hash":hash}));
    }
    Ok(json!({"saved":saved,"conflicts":conflicts}))
}
pub async fn serve(root: PathBuf, a: Value) -> Result<Value> {
    tokio::task::spawn_blocking(move || {
        let _guard = LOCK.lock().unwrap();
        if a["op"] == "files" {
            Ok(json!({"files":snapshot(&root)?}))
        } else {
            apply(&root, a["files"].as_array().context("Files required")?, None)
        }
    })
    .await?
}
async fn baseline(db: &sqlx::SqlitePool, id: &str) -> Result<BTreeMap<String, String>> {
    Ok(
        sqlx::query_as::<_, (String, String)>("SELECT path,hash FROM channel_files WHERE team=?")
            .bind(id)
            .fetch_all(db)
            .await?
            .into_iter()
            .collect(),
    )
}
pub async fn outgoing(db: &sqlx::SqlitePool, id: &str, root: &Path) -> Result<Value> {
    let map = baseline(db, id).await?;
    let root = root.to_owned();
    let mut files = tokio::task::spawn_blocking(move || snapshot(&root)).await??;
    files.retain_mut(|entry| {
        entry["base"] = json!(map.get(entry["path"].as_str().unwrap()));
        entry["base"] != entry["hash"]
    });
    Ok(json!({"op":"publish","files":files}))
}
pub async fn finish(
    db: &sqlx::SqlitePool,
    id: &str,
    root: &Path,
    data: &Value,
    pull: bool,
    res: &Value,
) -> Result<Value> {
    let result = if pull {
        let map = baseline(db, id).await?;
        let root = root.to_owned();
        let payload = data.clone();
        tokio::task::spawn_blocking(move || {
            let _guard = LOCK.lock().unwrap();
            apply(
                &root,
                payload["files"].as_array().context("No files")?,
                Some(&map),
            )
        })
        .await??
    } else {
        res.clone()
    };
    let mut tx = db.begin().await?;
    for item in result["saved"].as_array().context("No result")? {
        sqlx::query("INSERT INTO channel_files(team,path,hash) VALUES(?,?,?) ON CONFLICT(team,path) DO UPDATE SET hash=excluded.hash").bind(id).bind(item["path"].as_str()).bind(item["hash"].as_str()).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(json!({"count":result["saved"].as_array().unwrap().len(),"conflicts":result["conflicts"]}))
}
