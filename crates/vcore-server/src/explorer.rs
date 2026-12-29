use crate::{resolve_thread_workspace_root, AppError, AppState};
use anyhow::{ensure, Result};
use axum::{
    body::Body,
    extract::{Path as Param, Query, State},
    response::Response,
    routing::{get, post},
    Json, Router,
};
use futures_util::StreamExt;
use ignore::{gitignore::GitignoreBuilder, WalkBuilder};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs,
    io::Seek,
    path::{Path, PathBuf},
};
use tokio::io::AsyncWriteExt;
use tokio_util::io::ReaderStream;
use zip::{write::SimpleFileOptions, ZipWriter};

pub fn routes() -> Router<AppState> {
    Router::new().nest(
        "/api/ai-cowork/threads/:id/fm",
        Router::new()
            .route("/list", get(list))
            .route("/search", get(list))
            .route("/download", get(download))
            .route("/upload", post(upload))
            .route("/reveal", post(reveal))
            .route("/open-external", post(open_external))
            .route("/:operation", post(change)),
    )
}

#[derive(Default, Deserialize, serde::Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Options {
    path: String,
    q: Option<String>,
    hidden: bool,
    respect_gitignore: Option<bool>,
    mark_ignored: bool,
    mode: String,
    archive: bool,
}

fn bad(e: impl std::fmt::Display) -> AppError {
    AppError::bad_request(e.to_string())
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T, AppError> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?
        .map_err(bad)
}

// Keep the lexical path for mutations. A canonicalized link could delete its target.
pub(crate) fn checked(root: &Path, rel: &str) -> Result<PathBuf> {
    let mut p = root.to_owned();
    if rel.is_empty() {
        return Ok(p);
    }
    for part in rel.split('/') {
        ensure!(
            !part.is_empty() && !part.contains(['\\', ':', '\0']) && !part.ends_with(['.', ' ']),
            "Invalid workspace path"
        );
        p.push(part);
        match p.symlink_metadata() {
            Ok(m) => ensure!(!linked(&m), "Links are not supported"),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
    }
    Ok(p)
}

fn linked(m: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    m.is_symlink()
}

async fn list(
    State(state): State<AppState>,
    Param(id): Param<String>,
    Query(q): Query<Options>,
) -> Result<Json<Value>, AppError> {
    if crate::live::remote_fs(&state, &id).await? {
        return crate::live::call(&state, &id, "fm_list", json!(q))
            .await
            .map(Json)
            .map_err(bad);
    }
    let root = resolve_thread_workspace_root(&state, &id).await?;
    blocking(move || browse(&root, q).map(Json)).await
}

fn browse(root: &Path, q: Options) -> Result<Value> {
    let dir = checked(root, &q.path)?;
    let mut rows = Vec::new();
    let needle = q.q.as_ref().map(|s| s.to_lowercase());
    let respect = q.respect_gitignore.unwrap_or(needle.is_some());
    let mut rules = GitignoreBuilder::new(root);
    for base in dir
        .ancestors()
        .take_while(|p| p.starts_with(root))
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
    {
        let file = base.join(".gitignore");
        if file.symlink_metadata().is_ok_and(|m| m.is_file() && !linked(&m)) {
            rules.add(file);
        }
    }
    let rules = rules.build()?;
    let mut walk = WalkBuilder::new(&dir);
    walk.standard_filters(false)
        .hidden(!q.hidden)
        .require_git(false)
        .git_ignore(needle.is_some() && respect)
        .max_depth(if needle.is_some() { None } else { Some(1) })
        .filter_entry(move |e| {
            e.depth() == 0
                || ((!respect || e.file_name() != "node_modules")
                    && e.path().symlink_metadata().is_ok_and(|m| !linked(&m)))
        });
    ensure!(dir.is_dir(), "Folder not found");
    for entry in walk.build().flatten().filter(|e| e.depth() > 0) {
        let name = entry.file_name().to_string_lossy();
        let path = entry
            .path()
            .strip_prefix(root)?
            .to_string_lossy()
            .replace('\\', "/");
        if needle.as_ref().is_some_and(|n| !path.to_lowercase().contains(n)) {
            continue;
        }
        let meta = entry.metadata()?;
        let ignored = name == "node_modules"
            || rules
                .matched_path_or_any_parents(entry.path(), meta.is_dir())
                .is_ignore();
        if ignored && respect {
            continue;
        }
        rows.push(json!({"name":name,"path":path,"type":if meta.is_dir(){"dir"}else{"file"},
            "ignored":q.mark_ignored && ignored,"size":meta.len(),"modifiedAt":meta.modified().ok().map(chrono::DateTime::<chrono::Utc>::from)}));
        if needle.is_some() && rows.len() >= 100 {
            break;
        }
    }
    Ok(Value::Array(rows))
}

#[derive(Default, Deserialize, serde::Serialize)]
#[serde(default)]
struct Edit {
    path: String,
    from: String,
    to: String,
    overwrite: bool,
}

async fn change(
    State(state): State<AppState>,
    Param((id, op)): Param<(String, String)>,
    Json(edit): Json<Edit>,
) -> Result<Json<Value>, AppError> {
    let root = resolve_thread_workspace_root(&state, &id).await?;
    if crate::live::remote_fs(&state, &id).await? {
        return crate::live::call(&state, &id, "fm_change", json!({"operation":op,"edit":edit}))
            .await
            .map(Json)
            .map_err(bad);
    }
    blocking(move || {
        mutate(&root, &op, edit)?;
        Ok(Json(json!({"ok":true})))
    })
    .await
}

pub(crate) fn available(path: &Path) -> PathBuf {
    if !path.exists() {
        return path.into();
    }
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let ext = path
        .extension()
        .map(|s| format!(".{}", s.to_string_lossy()))
        .unwrap_or_default();
    (1..)
        .map(|n| path.with_file_name(format!("{stem} ({n}){ext}")))
        .find(|p| !p.exists())
        .unwrap()
}

fn copy_tree(from: &Path, to: &Path) -> Result<()> {
    let meta = from.symlink_metadata()?;
    ensure!(!linked(&meta), "Cannot copy linked files");
    if meta.is_file() {
        fs::copy(from, to)?;
    } else {
        ensure!(meta.is_dir(), "Unsupported file type");
        fs::create_dir(to)?;
        for entry in fs::read_dir(from)? {
            let entry = entry?;
            copy_tree(&entry.path(), &to.join(entry.file_name()))?;
        }
    }
    Ok(())
}

fn mutate(root: &Path, op: &str, e: Edit) -> Result<()> {
    if matches!(op, "mkdir" | "write" | "delete") {
        ensure!(!e.path.is_empty(), "Select an item");
        let target = checked(root, &e.path)?;
        match op {
            "delete" => vcore_core::path_guard::safe_delete_path(&target)?,
            "mkdir" => fs::create_dir_all(target)?,
            _ => {
                fs::create_dir_all(target.parent().unwrap())?;
                fs::File::create_new(target)?;
            }
        }
        return Ok(());
    }
    ensure!(
        matches!(op, "rename" | "copy" | "move") && !e.from.is_empty(),
        "Invalid operation"
    );
    let src = checked(root, &e.from)?;
    let mut dst = checked(root, &e.to)?;
    if op != "rename" {
        dst.push(src.file_name().unwrap());
    }
    if op == "copy" && !e.overwrite {
        dst = available(&dst);
    }
    ensure!(dst != root, "Invalid destination");
    let parent = dst.parent().unwrap();
    let real_src = src.canonicalize()?;
    let real_parent = parent.canonicalize()?;
    ensure!(
        !real_parent.starts_with(&real_src),
        "Cannot paste into the source"
    );
    if dst.exists() {
        #[cfg(windows)]
        if op == "rename" && src != dst && real_src == dst.canonicalize()? {
            fs::rename(src, dst)?;
            return Ok(());
        }
        ensure!(
            e.overwrite
                && op != "rename"
                && !linked(&dst.symlink_metadata()?)
                && !real_src.starts_with(dst.canonicalize()?),
            "Destination already exists or overlaps the source"
        );
    }
    let stage = tempfile::tempdir_in(parent)?;
    let incoming = if op == "copy" {
        let p = stage.path().join("copy");
        copy_tree(&src, &p)?;
        p
    } else {
        src
    };
    let previous = stage.path().join("previous");
    if dst.exists() {
        ensure!(e.overwrite, "Destination already exists");
        fs::rename(&dst, &previous)?;
    }
    if let Err(err) = fs::rename(incoming, &dst) {
        if previous.exists() && fs::rename(&previous, &dst).is_err() {
            anyhow::bail!("Restore original from {}", stage.keep().display())
        }
        return Err(err.into());
    }
    Ok(())
}

async fn upload(
    State(state): State<AppState>,
    Param(id): Param<String>,
    Query(q): Query<Options>,
    body: Body,
) -> Result<Json<Value>, AppError> {
    if crate::live::linked(&state,&id).await?{
        return crate::transfer::upload(&state,&id,&q.path,&q.mode,body).await.map(Json).map_err(bad)
    }
    if crate::live::remote_fs(&state, &id).await? {
        use base64::Engine;
        let bytes = axum::body::to_bytes(body, 16 * 1024 * 1024).await.map_err(bad)?;
        return crate::live::call(
            &state,
            &id,
            "upload",
            json!({"path":q.path,"data":base64::engine::general_purpose::STANDARD.encode(bytes)}),
        )
        .await
        .map(Json)
        .map_err(bad);
    }
    let root = resolve_thread_workspace_root(&state, &id).await?;
    let mut path = checked(&root, &q.path).map_err(bad)?;
    if path.is_dir() {
        return Err(bad("Select a file destination"));
    }
    if q.mode == "skip" && path.exists() {
        return Ok(Json(json!({"skipped":true})));
    }
    if q.mode == "rename" {
        path = available(&path);
    }
    let (file, temp) = tempfile::NamedTempFile::new_in(path.parent().unwrap())
        .map_err(bad)?
        .into_parts();
    let mut out = tokio::fs::File::from_std(file);
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        out.write_all(&chunk.map_err(bad)?).await.map_err(bad)?;
    }
    out.flush().await.map_err(bad)?;
    drop(out);
    if q.mode == "overwrite" {
        temp.persist(path)
    } else {
        temp.persist_noclobber(path)
    }
    .map_err(bad)?;
    Ok(Json(json!({"ok":true})))
}

fn archive(dir: &Path) -> Result<fs::File> {
    ensure!(dir.is_dir(), "Select a folder");
    let mut zip = ZipWriter::new(tempfile::tempfile()?);
    let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut walk = WalkBuilder::new(dir);
    walk.standard_filters(false).filter_entry(|e| {
        e.depth() == 0
            || (!e.file_name().to_string_lossy().starts_with('.')
                && e.path().symlink_metadata().is_ok_and(|m| !linked(&m)))
    });
    for entry in walk.build() {
        let entry = entry?;
        if entry.depth() == 0 {
            continue;
        }
        let name = entry
            .path()
            .strip_prefix(dir)?
            .to_string_lossy()
            .replace('\\', "/");
        if entry.metadata()?.is_dir() {
            zip.add_directory(name, opts)?;
        } else if entry.metadata()?.is_file() {
            zip.start_file(name, opts)?;
            std::io::copy(&mut fs::File::open(entry.path())?, &mut zip)?;
        }
    }
    let mut file = zip.finish()?;
    file.rewind()?;
    Ok(file)
}

async fn download(
    State(state): State<AppState>,
    Param(id): Param<String>,
    Query(q): Query<Options>,
) -> Result<Response, AppError> {
    if crate::live::remote_fs(&state, &id).await? {
        if q.archive {
            return Err(bad("Select individual files in a live workspace"));
        }
        if crate::live::linked(&state,&id).await?{
            return crate::transfer::stream(state,id,json!({"op":"live","path":q.path}),Default::default(),Some("application/octet-stream")).await.map_err(bad)
        }
        let data = crate::live::raw(&state, &id, &q.path).await?;
        return Response::builder()
            .header("Content-Type", "application/octet-stream")
            .header("Content-Disposition", "attachment")
            .body(Body::from(data))
            .map_err(bad);
    }
    let root = resolve_thread_workspace_root(&state, &id).await?;
    let path = checked(&root, &q.path).map_err(bad)?;
    let file = blocking(move || {
        if q.archive {
            archive(&path)
        } else {
            ensure!(path.is_file(), "Select a file");
            Ok(fs::File::open(path)?)
        }
    })
    .await?;
    let len = file.metadata().map_err(bad)?.len();
    Response::builder()
        .header("Content-Type", "application/octet-stream")
        .header("Content-Length", len)
        .header("Content-Disposition", "attachment")
        .body(Body::from_stream(ReaderStream::new(tokio::fs::File::from_std(
            file,
        ))))
        .map_err(bad)
}

#[derive(Default, Deserialize, serde::Serialize)]
#[serde(default)]
struct PathPayload {
    path: String,
}

async fn reveal(
    State(state): State<AppState>,
    Param(id): Param<String>,
    headers: axum::http::HeaderMap,
    Json(body): Json<PathPayload>,
) -> Result<Json<Value>, AppError> {
    // `resolve_thread_workspace_root` resolves a local directory even for a
    // remote thread; reveal/open-external only make sense for files that
    // actually live on this computer.
    if crate::live::remote_fs(&state, &id).await? {
        return Err(bad(
            "Reveal in File Explorer is only available for workspaces stored on this computer.",
        ));
    }
    let root = resolve_thread_workspace_root(&state, &id).await?;
    let target = crate::fs_routes::resolve_desktop_view_path(
        &root,
        body.path.trim(),
        crate::fs_routes::is_loopback_request(&headers),
    )?;
    ensure_exists_and_reveal(target).await
}

#[cfg(windows)]
fn strip_windows_verbatim_prefix(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.into_owned()
    }
}

async fn ensure_exists_and_reveal(target: PathBuf) -> Result<Json<Value>, AppError> {
    blocking(move || {
        ensure!(target.exists(), "Path does not exist");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let clean = strip_windows_verbatim_prefix(&target);
            let mut cmd = std::process::Command::new("explorer.exe");
            if target.is_file() {
                // `explorer.exe /select,<path>` expects no space after comma and
                // does not accept `\\?\` verbatim prefixes from `std::fs::canonicalize`.
                cmd.arg(format!("/select,{clean}"));
            } else {
                cmd.arg(&clean);
            }
            cmd.creation_flags(vcore_core::CREATE_NO_WINDOW);
            cmd.spawn()?;
        }
        #[cfg(target_os = "macos")]
        {
            let mut cmd = std::process::Command::new("open");
            if target.is_file() {
                cmd.arg("-R");
            }
            cmd.arg(&target).spawn()?;
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let dir = if target.is_file() {
                target.parent().unwrap_or(&target)
            } else {
                &target
            };
            std::process::Command::new("xdg-open").arg(dir).spawn()?;
        }
        Ok(json!({ "ok": true, "path": target.to_string_lossy() }))
    })
    .await
    .map(Json)
}

async fn open_external(
    State(state): State<AppState>,
    Param(id): Param<String>,
    headers: axum::http::HeaderMap,
    Json(body): Json<PathPayload>,
) -> Result<Json<Value>, AppError> {
    if crate::live::remote_fs(&state, &id).await? {
        return Err(bad(
            "Open File is only available for workspaces stored on this computer.",
        ));
    }
    let root = resolve_thread_workspace_root(&state, &id).await?;
    let target = crate::fs_routes::resolve_desktop_view_path(
        &root,
        body.path.trim(),
        crate::fs_routes::is_loopback_request(&headers),
    )?;
    blocking(move || {
        ensure!(target.exists(), "Path does not exist");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let clean = strip_windows_verbatim_prefix(&target);
            std::process::Command::new("explorer.exe")
                .arg(&clean)
                .creation_flags(vcore_core::CREATE_NO_WINDOW)
                .spawn()?;
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open").arg(&target).spawn()?;
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            std::process::Command::new("xdg-open").arg(&target).spawn()?;
        }
        Ok(json!({ "ok": true }))
    })
    .await
    .map(Json)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filters_and_conflicts() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::write(root.join(".gitignore"), "*.log\n").unwrap();
        fs::write(root.join("a.log"), "keep").unwrap();
        fs::write(root.join("b.txt"), "visible").unwrap();
        let rows = browse(
            root,
            Options {
                respect_gitignore: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        let rows = browse(
            root,
            Options {
                hidden: true,
                mark_ignored: true,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 3);
        assert!(rows
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["name"] == "a.log" && e["ignored"] == true));
        assert!(mutate(
            root,
            "write",
            Edit {
                path: "a.log".into(),
                ..Default::default()
            }
        )
        .is_err());
        mutate(
            root,
            "copy",
            Edit {
                from: "a.log".into(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(fs::read(root.join("a (1).log")).unwrap(), b"keep");
        for path in ["", ".", "../x", "a/..", "C:/x", "/x", "a\\.."] {
            assert!(mutate(
                root,
                "delete",
                Edit {
                    path: path.into(),
                    ..Default::default()
                }
            )
            .is_err());
        }
        fs::create_dir(root.join("dir")).unwrap();
        assert!(mutate(
            root,
            "copy",
            Edit {
                from: "dir".into(),
                to: "dir".into(),
                ..Default::default()
            }
        )
        .is_err());
    }
}

pub(crate) fn live_list(root: &Path, args: Value) -> Result<Value> {
    let mut options: Options = serde_json::from_value(args)?;
    options.hidden = false;
    let mut rows = browse(root, options)?;
    if let Some(arr) = rows.as_array_mut() {
        arr.retain(|v| v["path"].as_str().is_some_and(crate::shared_files::allowed));
    }
    Ok(rows)
}
pub(crate) fn live_change(root: &Path, args: &Value) -> Result<Value> {
    let edit: Edit = serde_json::from_value(args["edit"].clone())?;
    for path in [&edit.path, &edit.from, &edit.to] {
        if !path.is_empty() {
            ensure!(crate::shared_files::allowed(path), "Excluded path");
        }
    }
    ensure!(!edit.overwrite, "Overwriting an existing destination is disabled");
    mutate(root, args["operation"].as_str().unwrap_or(""), edit)?;
    Ok(json!({"ok":true}))
}
