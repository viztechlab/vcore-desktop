//! Only authenticated channel calls reach this dispatcher. The client never chooses the root.
use crate::{channels, explorer, shared_files::allowed, AppError, AppState};
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde_json::{json, Value};
use std::{fs, io::Write, path::Path};
use vcore_tools::{BuiltinRegistry, ToolContext};

pub async fn linked(s: &AppState, id: &str) -> Result<bool, AppError> {
    Ok(
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM channel_links WHERE team=?)")
            .bind(id)
            .fetch_one(s.db.pool())
            .await?,
    )
}
pub async fn remote_fs(s: &AppState, id: &str) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM channel_links WHERE team=? UNION ALL SELECT 1 FROM remote_threads WHERE thread=?)").bind(id).bind(id).fetch_one(s.db.pool()).await?)
}
async fn direct(
    s: &AppState,
    target: &(String, String),
    tool: &str,
    args: &Value,
) -> Result<Value> {
    use vcore_remote::workspace::execute;
    let key = &s.master_key;
    match tool {
        "fm_list" => {
            let base = args["path"].as_str().unwrap_or("").trim_matches('/');
            let query = args["q"].as_str().unwrap_or("").trim().to_lowercase();
            let items = if query.is_empty() {
                execute(&s.db, key, target, "list_files", args).await?
            } else {
                let results = execute(
                    &s.db,
                    key,
                    target,
                    "glob",
                    &json!({"path":base,"pattern":"*"}),
                )
                .await?;
                results
                    .get("matches")
                    .or_else(|| results.get("files"))
                    .unwrap_or(&results)
                    .clone()
            };
            let mut rows = vec![];
            for item in items.as_array().context("Expected file list")? {
                let file = item
                    .as_str()
                    .or_else(|| item["name"].as_str())
                    .or_else(|| item["path"].as_str())
                    .unwrap_or("");
                let name = file.rsplit('/').next().unwrap_or("");
                if name.is_empty() || !name.to_lowercase().contains(&query) {
                    continue;
                }
                let path = if base.is_empty() || !query.is_empty() {
                    file.to_string()
                } else {
                    format!("{base}/{file}")
                };
                let dir = item["type"] == "dir" || item["isDir"] == true;
                rows.push(json!({"name":name,"path":path,"type":if dir{"dir"}else{"file"},"size":item["size"],"modifiedAt":item["modifiedAt"]}));
            }
            Ok(json!(rows))
        }
        "fm_change" => {
            let e = &args["edit"];
            let (op, data) = match args["operation"].as_str() {
                Some("mkdir") => ("mkdir", e.clone()),
                Some("delete") => ("delete_file", e.clone()),
                Some("rename") => ("move_file", e.clone()),
                Some("move") => {
                    let from = e["from"].as_str().context("Source")?;
                    let folder = e["to"].as_str().unwrap_or("");
                    let to = format!("{folder}/{}", from.rsplit('/').next().unwrap());
                    (
                        "move_file",
                        json!({"from":from,"to":to.trim_start_matches('/')}),
                    )
                }
                Some("write") => {
                    let path = e["path"].as_str().context("Path")?;
                    let (dir, name) = path.rsplit_once('/').unwrap_or(("", path));
                    let files =
                        execute(&s.db, key, target, "list_files", &json!({"path":dir})).await?;
                    ensure!(
                        !files
                            .as_array()
                            .context("File list")?
                            .iter()
                            .any(|f| f["name"] == name),
                        "Already exists"
                    );
                    ("write_file", json!({"path":path,"content":""}))
                }
                _ => bail!("Unsupported remote file operation"),
            };
            execute(&s.db, key, target, op, &data).await
        }
        "raw" => {
            let v = execute(&s.db, key, target, "raw", args).await?;
            if let Some(data) = v["base64"].as_str() {
                return Ok(json!({"data":data}));
            }
            Ok(json!({"data":B64.encode(v["content"].as_str().context("Invalid content")?)}))
        }
        _ => execute(&s.db, key, target, tool, args).await,
    }
}
pub async fn call(s: &AppState, id: &str, tool: &str, args: Value) -> Result<Value> {
    if let Some(target) = vcore_remote::workspace::binding(&s.db, id).await? {
        return direct(s, &target, tool, &args).await;
    }
    let res = channels::local_action(s, id, &json!({"op":"live","tool":tool,"args":args})).await?;
    if let Some(msg) = res["denied"].as_str() {
        bail!("{msg}")
    }
    Ok(res)
}
pub async fn raw(s: &AppState, id: &str, path: &str) -> Result<Vec<u8>, AppError> {
    let data = call(s, id, "raw", json!({"path":path}))
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    B64.decode(data["data"].as_str().unwrap_or(""))
        .map_err(|e| AppError::bad_request(e.to_string()))
}
pub async fn serve(
    s: &AppState,
    team: &str,
    member: &str,
    write: bool,
    a: &Value,
) -> Result<Value> {
    let root = crate::resolve_thread_workspace_root(s, team)
        .await
        .map_err(|_| anyhow::anyhow!("Workspace unavailable"))?;
    let name = a["tool"].as_str().context("Missing tool")?;
    let args = &a["args"];
    let read = matches!(
        name,
        "list_files" | "read_file" | "fm_list" | "raw" | "file_range" | "glob" | "grep"
    );
    if !read && !write {
        return Ok(json!({"denied":"Read-only invitation. Ask the owner for edit access."}));
    }
    if name == "upload_stream" {
        let team = team.to_owned();
        let member = member.to_owned();
        let args = args.clone();
        return tokio::task::spawn_blocking(move || {
            crate::transfer::receive(&root, &team, &member, &args)
        })
        .await?;
    }
    if matches!(
        name,
        "terminal"
            | "pty"
            | "source_control"
            | "terminal_run"
            | "run_command"
            | "process_list"
            | "process_kill"
            | "terminal_read"
            | "run_task"
            | "git"
            | "git_inspect"
            | "lsp"
            | "apply_patch"
    ) {
        let allowed: bool = sqlx::query_scalar(
            "SELECT can_execute FROM channel_members WHERE id=? AND team=? AND can_write=1",
        )
        .bind(member)
        .bind(team)
        .fetch_optional(s.db.pool())
        .await?
        .unwrap_or(false);
        if !allowed {
            return Ok(json!({"denied":"Host execution is disabled for this member."}));
        }
        if name == "source_control" {
            return source_control(s, team, args).await;
        }
        if name == "pty" {
            let session = s
                .terminals
                .get(args["id"].as_str().context("Missing session")?)
                .await
                .context("No session")?;
            ensure!(
                session.snapshot().thread_id == Some(format!("guest:{team}:{member}")),
                "Session ownership mismatch"
            );
            if let (Some(cols), Some(rows)) = (args["cols"].as_u64(), args["rows"].as_u64()) {
                session.resize(cols as u16, rows as u16)?;
            }
            if let Some(text) = args["input"].as_str().filter(|s| !s.is_empty()) {
                session.write_input(text.as_bytes())?;
            }
            let (data, offset) = session.raw_since(args["since"].as_u64().unwrap_or(0));
            return Ok(
                json!({"data":B64.encode(data),"offset":offset,"exit":session.snapshot().exited}),
            );
        }
        let ctx = ToolContext {
            versions: None,
            on_terminal: None,
            on_progress: None,
            on_background: None,
            terminals: s.terminals.clone(),
            thread_id: format!("guest:{team}:{member}"),
            workspace_root: root,
            db: s.db.clone(),
            is_admin: false,
            mode: "agent".into(),
            image_gen: None,
            host_call: None,
        };
        return BuiltinRegistry::new()
            .execute(name, args.clone(), &ctx)
            .await;
    }
    let tool = name.to_owned();
    let args = args.clone();
    tokio::task::spawn_blocking(move || file_op(&root, &tool, &args)).await?
}
pub fn revision(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(bytes))
}

pub(crate) fn conditional_write(path: &Path, expected: &str, content: &str) -> Result<Value> {
    let _lock = WRITER
        .lock()
        .map_err(|_| anyhow::anyhow!("Workspace busy"))?;
    let current = fs::read(path)?;
    if revision(&current) != expected {
        return Ok(json!({"denied":"File changed during save. Retry to merge the latest edits."}));
    }
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().context("Missing parent")?)?;
    tmp.write_all(content.as_bytes())?;
    tmp.as_file()
        .set_permissions(path.metadata()?.permissions())?;
    tmp.persist(path)?;
    Ok(json!({"ok":true,"bytes":content.len()}))
}

static WRITER: std::sync::Mutex<()> = std::sync::Mutex::new(());
pub(crate) fn file_op(root: &Path, name: &str, args: &Value) -> Result<Value> {
    let raw = args["path"].as_str().unwrap_or("");
    let rel = if raw == "." {
        ""
    } else {
        raw.trim_start_matches("./")
    };
    ensure!(rel.is_empty() || allowed(rel), "Excluded path");
    let path = explorer::checked(root, rel)?;
    match name {
        "fm_list" | "list_files" => {
            let mut opts = args.clone();
            opts["path"] = json!(rel);
            let rows = explorer::live_list(root, opts)?;
            if name == "fm_list" {
                return Ok(rows);
            }
            return Ok(
                json!({"entries":rows.as_array().context("List")?.iter().take(500).map(|r|json!({"name":r["name"],"size":r["size"],"isDir":r["type"]=="dir"})).collect::<Vec<_>>()}),
            );
        }
        "grep" | "glob" => {
            let pattern = args["pattern"].as_str().context("Missing pattern")?;
            let regex = if name == "grep" {
                Some(regex::Regex::new(pattern)?)
            } else {
                None
            };
            let glob = if name == "glob" {
                Some(globset::Glob::new(pattern)?.compile_matcher())
            } else {
                None
            };
            let mut hits = vec![];
            let base = root.to_owned();
            let mut walk = ignore::WalkBuilder::new(path);
            walk.standard_filters(false).filter_entry(move |e| {
                e.depth() == 0
                    || e.path()
                        .strip_prefix(&base)
                        .ok()
                        .and_then(|p| p.to_str())
                        .map(|p| p.replace('\\', "/"))
                        .is_some_and(|rel| allowed(&rel) && explorer::checked(&base, &rel).is_ok())
            });
            for e in walk.build().flatten().take(20000) {
                if !e.file_type().is_some_and(|t| t.is_file()) {
                    continue;
                }
                let p = e
                    .path()
                    .strip_prefix(root)?
                    .to_string_lossy()
                    .replace('\\', "/");
                if let Some(g) = &glob {
                    if g.is_match(&p) {
                        hits.push(json!(p))
                    }
                }
                if let Some(re) = &regex {
                    if e.metadata()?.len() > 2097152 {
                        continue;
                    }
                    if let Ok(text) = fs::read_to_string(e.path()) {
                        for (i, line) in text.lines().enumerate() {
                            if re.is_match(line) {
                                hits.push(json!({"path":p,"line":i+1,"text":line.chars().take(500).collect::<String>()}));
                                if hits.len() >= 150 {
                                    break;
                                }
                            }
                        }
                    }
                }
                if hits.len() >= 150 {
                    break;
                }
            }
            return Ok(json!({"matches":hits,"truncated":hits.len()>=150}));
        }
        "file_range" => {
            use std::io::{Read, Seek, SeekFrom};
            let mut file = fs::File::open(&path)?;
            let meta = file.metadata()?;
            ensure!(meta.is_file(), "Select a file");
            let size = meta.len();
            if args["cmd"] == "stat" {
                return Ok(json!({"size":size,"name":path.file_name().and_then(|n|n.to_str())}));
            }
            file.seek(SeekFrom::Start(
                args["offset"].as_u64().context("Missing offset")?,
            ))?;
            let mut bytes = Vec::new();
            file.take(crate::transfer::PART as u64)
                .read_to_end(&mut bytes)?;
            return Ok(json!({"size":size,"data":B64.encode(bytes)}));
        }
        "raw" | "read_file" => {
            ensure!(
                path.is_file() && path.metadata()?.len() <= 16 * 1024 * 1024,
                "File unavailable or too large"
            );
            let data = fs::read(path)?;
            if name == "raw" {
                return Ok(json!({"data":B64.encode(data)}));
            }
            let text = String::from_utf8(data)?;
            let start = args["offset"].as_u64().unwrap_or(1).saturating_sub(1) as usize;
            let limit = args["limit"].as_u64().unwrap_or(400).min(2000) as usize;
            return Ok(
                json!({"content":text.lines().skip(start).take(limit).collect::<Vec<_>>().join("\n").chars().take(64000).collect::<String>(),"lines":text.lines().count()}),
            );
        }
        _ => {}
    }
    if name == "write_file" {
        if let Some(expected) = args["revision"].as_str() {
            let content = args["content"].as_str().context("Missing content")?;
            ensure!(content.len() <= 16777216, "File too large");
            return conditional_write(&path, expected, content);
        }
    }
    let _lock = WRITER
        .lock()
        .map_err(|_| anyhow::anyhow!("Workspace busy"))?;
    if name == "fm_change" {
        return explorer::live_change(root, args);
    }
    if name == "move_file" {
        return explorer::live_change(root, &json!({"operation":"rename","edit":args}));
    }
    ensure!(!rel.is_empty(), "File path missing");
    if matches!(name, "delete_file" | "mkdir") {
        return explorer::live_change(
            root,
            &json!({"operation":if name=="mkdir"{"mkdir"}else{"delete"},"edit":{"path":rel}}),
        );
    }
    let bytes = match name {
        "write_file" => args["content"]
            .as_str()
            .context("Missing content")?
            .as_bytes()
            .to_vec(),
        "upload" => B64.decode(args["data"].as_str().context("Missing data")?)?,
        "edit" => {
            ensure!(path.metadata()?.len() <= 16777216, "File too large");
            let original = fs::read_to_string(&path)?;
            let target = args["target"].as_str().context("Missing target")?;
            if target.is_empty() || original.matches(target).count() != 1 {
                return Ok(json!({"denied":"Target changed or ambiguous. Read the file again."}));
            }
            original
                .replacen(
                    target,
                    args["replacement"]
                        .as_str()
                        .context("Missing replacement")?,
                    1,
                )
                .into_bytes()
        }
        _ => bail!("Unknown workspace operation"),
    };
    ensure!(bytes.len() <= 16777216, "File too large");
    let parent = path.parent().context("Folder required")?;
    fs::create_dir_all(parent)?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    tmp.write_all(&bytes)?;
    if let Ok(m) = path.metadata() {
        tmp.as_file().set_permissions(m.permissions())?;
    }
    if name == "upload" || name == "write_file" {
        ensure!(!path.exists(),"File exists. Read it and use edit with a unique target to preserve collaborators' changes.");
        tmp.persist_noclobber(path)?;
    } else {
        tmp.persist(path)?;
    }
    Ok(json!({"ok":true,"path":rel,"bytes":bytes.len()}))
}

async fn source_control(s: &AppState, team: &str, args: &Value) -> Result<Value> {
    use axum::{
        body::{to_bytes, Body},
        http::Request,
    };
    use tower::ServiceExt;
    let op = args["op"].as_str().context("Missing operation")?;
    let method = match op {
        "status" | "diff" | "log" | "commit-files" | "commit-diff" | "branches" => "GET",
        "stage" | "unstage" | "commit" | "branch/create" | "branch/switch" => "POST",
        _ => bail!("Unsupported Git operation"),
    };
    let query = args["query"].as_str().unwrap_or("");
    let uri = format!("/api/ai-cowork/threads/{team}/sc/{op}?{query}");
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(args["body"].to_string()))?;
    let response = crate::git_routes::routes()
        .with_state(s.clone())
        .oneshot(request)
        .await?;
    let status = response.status();
    let body = to_bytes(response.into_body(), 8 * 1024 * 1024).await?;
    let data: Value = serde_json::from_slice(&body)?;
    if !status.is_success() {
        return Ok(json!({"denied":data["error"].as_str().unwrap_or("Git operation failed")}));
    }
    Ok(data)
}
pub async fn git_proxy(
    axum::extract::State(s): axum::extract::State<AppState>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> Result<axum::response::Response, AppError> {
    use axum::response::IntoResponse;
    let Some((id, op)) = request
        .uri()
        .path()
        .strip_prefix("/api/ai-cowork/threads/")
        .and_then(|p| p.split_once("/sc/"))
    else {
        return Ok(next.run(request).await);
    };
    if !linked(&s, id).await? {
        return Ok(next.run(request).await);
    }
    let (id, op, query) = (
        id.to_string(),
        op.to_string(),
        request.uri().query().unwrap_or("").to_string(),
    );
    let bytes = axum::body::to_bytes(request.into_body(), 1024 * 1024)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    let body = if bytes.is_empty() {
        json!({})
    } else {
        serde_json::from_slice(&bytes).map_err(|e| AppError::bad_request(e.to_string()))?
    };
    let result = call(
        &s,
        &id,
        "source_control",
        json!({"op":op,"query":query,"body":body}),
    )
    .await
    .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(axum::Json(result).into_response())
}

pub(crate) async fn close_sessions(s: &AppState, prefix: &str) {
    for session in s.terminals.list_sessions().await {
        if session
            .thread_id
            .as_deref()
            .is_some_and(|id| id.starts_with(prefix))
        {
            let _ = s.terminals.kill_session(&session.id).await;
        }
    }
}
