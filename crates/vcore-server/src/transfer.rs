//! Stream over the authenticated channel without making a file fit in one JSON envelope.
use crate::{channels, fs_routes, live, AppError, AppState};
use anyhow::{ensure, Context, Result};
use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::HeaderMap,
    response::Response,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde_json::{json, Value};
use std::collections::HashMap;
pub const PART: usize = 1024 * 1024;

fn bad(e: impl std::fmt::Display) -> AppError {
    AppError::bad_request(e.to_string())
}

pub async fn media(
    State(state): State<AppState>,
    Path((token, kind, id)): Path<(String, String, String)>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let team = fs_routes::verify_preview(&state, &token)?.to_owned();
    if kind == "arcade" {
        let media_kind = query.get("kind").map(String::as_str).unwrap_or("image");
        let version = query.get("v").map(String::as_str);
        return crate::arcade::stream_media(&state, &id, media_kind, version, &headers)
            .await
            .map_err(bad);
    }
    if !matches!(kind.as_str(), "music" | "asset") {
        return Err(bad("Unknown media type"));
    }
    stream(state, team, json!({"op":kind,"id":id}), headers, None)
        .await
        .map_err(bad)
}

async fn read(
    state: &AppState,
    team: &str,
    mut request: Value,
    offset: Option<u64>,
) -> Result<Value> {
    request["cmd"] = json!(if offset.is_some() { "part" } else { "stat" });
    request["offset"] = json!(offset);
    if request["op"] == "live" {
        live::call(state, team, "file_range", request).await
    } else {
        channels::local_action(state, team, &request).await
    }
}

fn bounds(range: &str, size: u64) -> Option<(u64, u64)> {
    let (a, b) = range.strip_prefix("bytes=")?.split_once('-')?;
    let (start, end) = if a.is_empty() {
        (size.saturating_sub(b.parse().ok()?), size)
    } else {
        (
            a.parse().ok()?,
            if b.is_empty() {
                size
            } else {
                b.parse::<u64>().ok()?.saturating_add(1).min(size)
            },
        )
    };
    (start < end).then_some((start, end))
}

pub async fn stream(
    state: AppState,
    team: String,
    request: Value,
    headers: HeaderMap,
    workspace_type: Option<&str>,
) -> Result<Response> {
    let info = read(&state, &team, request.clone(), None).await?;
    let size = info["size"].as_u64().context("Missing file size")?;
    let mut response = Response::builder()
        .header("Accept-Ranges", "bytes")
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff");
    let (start, end) = if let Some(range) = headers.get("range") {
        let Some((start, end)) = bounds(range.to_str()?, size) else {
            return Ok(response
                .status(416)
                .header("Content-Range", format!("bytes */{size}"))
                .body(Body::empty())?);
        };
        response = response
            .status(206)
            .header("Content-Range", format!("bytes {start}-{}/{size}", end - 1));
        (start, end)
    } else {
        (0, size)
    };
    let mime = info["mime"].as_str().unwrap_or("");
    let mime = match workspace_type {
        Some(mime) => mime,
        None if request["op"] == "music" && mime.starts_with("audio/") => mime,
        None if matches!(
            mime,
            "image/png" | "image/jpeg" | "image/webp" | "image/gif"
        ) =>
        {
            mime
        }
        _ => "application/octet-stream",
    };
    if mime == "application/octet-stream" {
        let name = info["name"].as_str().unwrap_or("file");
        let encoded: String = name.bytes().map(|b| format!("%{b:02X}")).collect();
        response = response.header(
            "Content-Disposition",
            format!("attachment; filename*=UTF-8''{encoded}"),
        );
    }
    let chunks = futures_util::stream::try_unfold(
        (state, team, request, start),
        move |(state, team, request, pos)| async move {
            if pos >= end {
                return Ok::<_, anyhow::Error>(None);
            }
            let part = read(&state, &team, request.clone(), Some(pos)).await?;
            ensure!(part["size"] == size, "File size changed");
            let mut bytes = B64.decode(part["data"].as_str().context("Missing chunk")?)?;
            ensure!(!bytes.is_empty(), "File ended unexpectedly");
            bytes.truncate((end - pos).min(PART as u64) as usize);
            let next = pos + bytes.len() as u64;
            Ok(Some((bytes, (state, team, request, next))))
        },
    );
    Ok(response
        .header("Content-Type", mime)
        .header("Content-Length", end - start)
        .body(Body::from_stream(chunks))?)
}

#[test]
fn http_ranges() {
    assert_eq!(bounds("bytes=13-17", 30), Some((13, 18)));
    assert_eq!(bounds("bytes=-10", 30), Some((20, 30)));
    assert_eq!(bounds("bytes=20-", 30), Some((20, 30)));
    assert_eq!(bounds("bytes=30-", 30), None);
    assert_eq!(bounds("bytes=0-0", 0), None);
}

pub async fn upload(
    state: &AppState,
    team: &str,
    path: &str,
    mode: &str,
    body: Body,
) -> Result<Value> {
    use futures_util::TryStreamExt;
    use tokio::io::AsyncReadExt;
    let mut input =
        tokio_util::io::StreamReader::new(body.into_data_stream().map_err(std::io::Error::other));
    let begin = live::call(
        state,
        team,
        "upload_stream",
        json!({"cmd":"begin","path":path,"mode":mode}),
    )
    .await?;
    if begin["skipped"] == true {
        return Ok(begin);
    }
    let id = begin["id"].as_str().context("Upload failed")?;
    let result = async {
        let mut offset = 0u64;
        loop {
            let mut part = Vec::with_capacity(PART);
            let count = (&mut input)
                .take(PART as u64)
                .read_to_end(&mut part)
                .await?;
            if count == 0 {
                break;
            }
            live::call(
                state,
                team,
                "upload_stream",
                json!({"cmd":"append","id":id,"offset":offset,"data":B64.encode(part)}),
            )
            .await?;
            offset += count as u64;
        }
        live::call(
            state,
            team,
            "upload_stream",
            json!({"cmd":"finish","id":id,"offset":offset}),
        )
        .await
    }
    .await;
    if result.is_err() {
        let _ = live::call(state, team, "upload_stream", json!({"cmd":"abort","id":id})).await;
    }
    result
}

struct Pending {
    file: tempfile::NamedTempFile,
    rel: String,
    updated: std::time::Instant,
    overwrite: bool,
}

pub fn receive(root: &std::path::Path, team: &str, member: &str, a: &Value) -> Result<Value> {
    use crate::explorer;
    use std::{
        collections::HashMap,
        io::Write,
        sync::{LazyLock, Mutex},
        time::Instant,
    };
    type Key = (String, String, String);
    static ACTIVE: LazyLock<Mutex<HashMap<Key, Pending>>> = LazyLock::new(Default::default);
    let mut transfers = ACTIVE.lock().map_err(|_| anyhow::anyhow!("Upload busy"))?;
    transfers.retain(|_, v| v.updated.elapsed().as_secs() < 3600);
    let cmd = a["cmd"].as_str().context("Missing command")?;
    if cmd == "begin" {
        let rel = a["path"].as_str().context("Missing file path")?;
        ensure!(crate::shared_files::allowed(rel), "Excluded path");
        let mut path = explorer::checked(root, rel)?;
        ensure!(!path.is_dir(), "Select a file destination");
        if a["mode"] == "skip" && path.exists() {
            return Ok(json!({"skipped":true}));
        }
        if a["mode"] == "rename" {
            path = explorer::available(&path);
        }
        let rel = path
            .strip_prefix(root)?
            .to_str()
            .context("Invalid filename")?
            .replace('\\', "/");
        let parent = path.parent().context("Missing parent")?;
        std::fs::create_dir_all(parent)?;
        let id = vcore_core::new_uuid_v7();
        let file = tempfile::Builder::new()
            .prefix(".vcore-upload-")
            .tempfile_in(parent)?;
        transfers.insert(
            (team.into(), member.into(), id.clone()),
            Pending {
                file,
                rel,
                updated: Instant::now(),
                overwrite: a["mode"] == "overwrite",
            },
        );
        return Ok(json!({"id":id}));
    }
    let key = (
        team.into(),
        member.into(),
        a["id"].as_str().context("Upload ID required")?.to_owned(),
    );
    let mut entry = transfers.remove(&key).context("Upload expired")?;
    if cmd == "abort" {
        return Ok(json!({"ok":true}));
    }
    let offset = entry.file.as_file().metadata()?.len();
    ensure!(
        a["offset"].as_u64() == Some(offset),
        "Upload offset mismatch"
    );
    if cmd == "append" {
        let data = B64.decode(a["data"].as_str().context("Missing bytes")?)?;
        entry.file.write_all(&data)?;
        entry.updated = Instant::now();
        transfers.insert(key, entry);
        return Ok(json!({"ok":true}));
    }
    ensure!(cmd == "finish", "Unknown action");
    let path = explorer::checked(root, &entry.rel)?;
    ensure!(
        entry.file.path().parent() == path.parent(),
        "Destination changed"
    );
    if entry.overwrite {
        entry.file.persist(path)?;
    } else {
        entry.file.persist_noclobber(path)?;
    }
    Ok(json!({"ok":true,"path":entry.rel,"bytes":offset}))
}
