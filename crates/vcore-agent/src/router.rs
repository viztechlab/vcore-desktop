//! Dispatch after normal permission checks. Workspace operations never fall through to the local root.
use crate::loop_runner::WorkspaceCall;
use anyhow::{anyhow, bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use vcore_remote::workspace::{execute, relative};
use vcore_tools::{BuiltinRegistry, ToolContext};
type Target = (String, String);

fn desktop(name: &str) -> bool {
    matches!(
        name,
        "tool_search"
            | "update_focus"
            | "preview_open"
            | "automation"
            | "vcore_settings"
            | "vcore_setup_guide"
            | "vcore_render"
            | "todowrite"
            | "question"
            | "motion_render"
    ) || ["note_", "todo_", "plan_", "thread_", "artifact_"]
        .iter()
        .any(|prefix| name.starts_with(prefix))
}
fn network(name: &str) -> bool {
    matches!(
        name,
        "webfetch" | "http_request" | "browser" | "browser_open" | "websearch"
    )
}
pub async fn dispatch(
    reg: &BuiltinRegistry,
    ctx: &ToolContext,
    key: Option<&[u8; 32]>,
    target: Option<&Target>,
    live: Option<&WorkspaceCall>,
    name: &str,
    mut a: Value,
) -> Result<Value> {
    let local = |args| reg.execute(name, args, ctx);
    if name == "automation" && a["data"]["action"]["type"] == "shell" {
        if let Some((remote, folder)) = target {
            a["data"]["action"]["remoteWorkspace"] =
                json!({"thread":ctx.thread_id,"id":remote,"folder":folder});
        }
    }
    if desktop(name) {
        return local(a).await;
    }
    if network(name) {
        let via = a["via"].as_str().unwrap_or("auto");
        ensure!(matches!(via, "auto" | "local" | "remote"), "Invalid via");
        if via == "local"
            || (via == "auto"
                && (a["mode"] == "internal" || a["lane"] == "native" || target.is_none()))
        {
            ensure!(
                target.is_none() || a["action"] != "upload",
                "Use remote browser for remote files"
            );
            if name == "browser_open" && via == "local" {
                a["lane"] = json!("native");
            }
            return local(a).await;
        }
        ensure!(
            target.is_some() && live.is_none(),
            "Remote network unavailable for this workspace"
        );
    }
    if let Some(host) = live {
        return host(name.to_string(), a).await;
    }
    let Some(t) = target else {
        return local(a).await;
    };
    let k = key.context("Missing remote credentials")?;
    let db = &ctx.db;
    let tid = &ctx.thread_id;
    let notify = |id: &str, event: &str| {
        if let Some(cb) = &ctx.on_background {
            cb(id.into(), event.into())
        }
    };
    let sid = a["sessionId"].as_str().unwrap_or_default().to_owned();
    if matches!(
        name,
        "terminal" | "terminal_run" | "terminal_read" | "run_command"
    ) && (!sid.starts_with("remote-")
        && (name == "terminal" && a["action"] != "run" || !sid.is_empty()))
    {
        let op = if name == "terminal_read" {
            "read".to_string()
        } else {
            a["action"].as_str().unwrap_or("run").to_string()
        };
        a["scope"] = json!(tid);
        a["action"] = json!(match op.as_str() {
            "type" | "interrupt" => "input",
            "stop" => "close",
            other => other,
        });
        if op == "interrupt" {
            a["data"] = json!("\u{3}");
        }
        if op == "type" && a["enter"] == true {
            a["data"] = json!(format!("{}\r", a["data"].as_str().unwrap_or("")));
        }
        let mut result = execute(db, k, t, "remote_pty", &a).await?;
        if op == "create" {
            result["sessionId"] = result["id"].clone();
        }
        return Ok(result);
    }
    match name {
        "webfetch" | "http_request" | "websearch" => {
            let search = name == "websearch";
            let req = if search {
                let parallel = a["provider"] == "parallel";
                let (url, tool, params) = if parallel {
                    (
                        "https://search.parallel.ai/mcp",
                        "web_search",
                        json!({"objective":a["query"],"search_queries":[a["query"]]}),
                    )
                } else {
                    (
                        "https://mcp.exa.ai/mcp",
                        "web_search_exa",
                        json!({"query":a["query"],"numResults":a["numResults"].as_u64().unwrap_or(5).min(10),"contextMaxCharacters":8000}),
                    )
                };
                json!({"method":"POST","url":url,"headers":{"Content-Type":"application/json","Accept":"application/json, text/event-stream"},"body":json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":tool,"arguments":params}}).to_string()})
            } else {
                let url = a["url"].as_str().context("Missing URL")?;
                ensure!(
                    url.starts_with("https://") || url.starts_with("http://"),
                    "HTTP(S) required"
                );
                let mut req = json!({"url":url,"method":"GET","maxBytes":1048576});
                if name == "http_request" {
                    req["method"] = json!(a["method"].as_str().unwrap_or("GET").to_uppercase());
                    if let Some(body) = a["body"].as_str() {
                        req["body"] = json!(body);
                    }
                }
                req
            };
            let data = execute(db, k, t, "remote_fetch", &req).await?;
            let bytes = STANDARD.decode(
                data["base64"]
                    .as_str()
                    .context("Agent does not support remote HTTP")?,
            )?;
            let text = String::from_utf8_lossy(&bytes);
            if search {
                return Ok(
                    json!({"via":"remote","text":vcore_tools::search::extract(&text)?.chars().take(12000).collect::<String>()}),
                );
            }
            Ok(
                json!({"via":"remote","status":data["status"],"body":text.chars().take(24000).collect::<String>()}),
            )
        }
        "browser" | "browser_open" => {
            let action = a["action"].as_str().unwrap_or("open").to_string();
            let mut body = json!({"key":tid});
            if let Some(profile) = a["profile"].as_str() {
                body["profile"] = json!(profile);
            }
            if let Some(mode) = a["mode"].as_str().filter(|m| matches!(*m, "stealth" | "headless")) {
                body["mode"] = json!(mode);
            }
            if let Some(url) = a["url"].as_str() {
                ensure!(
                    url.starts_with("https://")
                        || url.starts_with("http://")
                        || url == "about:blank",
                    "HTTP(S) required"
                );
            }
            match action.as_str() {
                "open" => {
                    body["action"] = json!("open");
                    body["url"] = a["url"].clone();
                }
                "close" | "screenshot" => body["action"] = json!(action),
                "tabs" => body["action"] = json!("state"),
                "back" | "forward" | "reload" => {
                    body["action"] = json!("nav");
                    body["op"] = json!(action);
                }
                "upload" => {
                    let path = vcore_remote::workspace::resolve_remote_path(
                        a["filePath"].as_str().context("Missing filePath")?,
                    )?;
                    ensure!(!path.is_empty(), "Select a file");
                    body["action"] = json!("workspace-upload");
                    body["cwd"] = json!(t.1);
                    body["path"] = json!(path);
                    body["selector"] = a["selector"].clone();
                    if let Some(id) = a["ref"].as_u64() {
                        body["ref"] = json!(format!("e{id}"));
                    }
                }
                "snapshot" | "extract" | "eval" | "click" | "hover" | "press" | "fill"
                | "select" | "wait" | "switch" | "console" | "scroll" | "resize" | "drag"
                | "dialog" => {
                    for field in ["ref", "targetRef"] {
                        if let Some(n) = a[field].as_u64() {
                            a[field] = json!(format!("e{n}"));
                        }
                    }
                    if action == "drag" {
                        a["sourceRef"] = a["ref"].clone();
                    }
                    if action == "snapshot" {
                        a["compact"] = json!(true);
                        a["maxLines"] = json!(120);
                    }
                    if action == "wait" {
                        a["ms"] = a["timeoutMs"].clone();
                    }
                    if action == "press" && a["selector"].is_null() && a["ref"].is_null() {
                        a["action"] = json!("keyPress");
                    }
                    if action == "scroll" {
                        let dy = a["deltaY"].as_i64().unwrap_or(600).clamp(-5000, 5000);
                        a = json!({"action":"evaluate","expression":format!("window.scrollBy(0,{dy})")});
                    }
                    if action == "eval" {
                        a["action"] = json!("evaluate");
                        a["expression"] = a["script"].clone();
                    }
                    if action == "switch" {
                        a["action"] = json!("tab");
                        a["op"] = json!("select");
                    }
                    if action == "fill" || action == "select" {
                        a["value"] = a["text"].clone();
                    }
                    body["action"] = json!("run");
                    body["steps"] = json!([&a]);
                }
                _ => bail!("Unsupported remote browser action"),
            }
            let mut out = execute(db, k, t, "remote_browser", &body).await?;
            if name == "browser_open" {
                return Ok(json!({"lane":"agent","opened":true,"url":a.get("url")}));
            }
            if action == "screenshot" {
                let (_, b64) = out["dataUrl"]
                    .as_str()
                    .and_then(|s| s.split_once(','))
                    .context("Open remote browser first")?;
                let path = format!(".vcore/generated/{}.jpg", vcore_core::new_uuid_v7());
                execute(db, k, t, "binary_write", &json!({"path":path,"base64":b64})).await?;
                return Ok(json!({"path":path,"via":"remote"}));
            }
            if let Some(obj) = out.as_object_mut() {
                obj.remove("storageState");
                obj.insert("via".into(), json!("remote"));
            }
            Ok(out)
        }
        "process_list" | "terminal_read" | "process_kill" | "terminal"
            if matches!(name, "process_list" | "terminal_read" | "process_kill")
                || matches!(
                    a["action"].as_str(),
                    Some("list" | "read" | "stop" | "close")
                ) =>
        {
            let kill =
                name == "process_kill" || matches!(a["action"].as_str(), Some("stop" | "close"));
            let id = a["sessionId"].as_str().or(a["id"].as_str());
            ensure!(!kill || id.is_some(), "Missing sessionId");
            let ids: Vec<String> = if let Some(id) = id {
                vec![id.to_string()]
            } else {
                sqlx::query_scalar("SELECT id FROM cowork_remote_jobs WHERE thread=? AND remote=? AND folder=? ORDER BY started DESC LIMIT 12")
                    .bind(tid).bind(&t.0).bind(&t.1).fetch_all(db.pool()).await?
            };
            let mut rows = vec![];
            for id in ids {
                let mut data = vcore_remote::jobs::read(db, k, t, tid, &id, kill).await?;
                if kill {
                    notify(&id, "assistant_stop");
                    return Ok(data);
                }
                if data["running"] == false && name == "terminal_read" && a["sessionId"].is_string()
                {
                    notify(&id, "consumed")
                }
                if name == "terminal_read" && a["sessionId"].is_string() {
                    return Ok(data);
                }
                data["output"] = json!(data["output"]
                    .as_str()
                    .unwrap_or("")
                    .chars()
                    .rev()
                    .take(360)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect::<String>());
                rows.push(data);
            }
            Ok(json!({"sessions":rows}))
        }
        "terminal_run" | "run_command" | "terminal" | "run_task" => {
            if name == "run_task" {
                let tmp = tempfile::tempdir()?;
                for path in [".vcore/tasks.json", ".vscode/tasks.json"] {
                    if let Ok(text) = read_text(ctx, k, t, path).await {
                        let p = tmp.path().join(path);
                        std::fs::create_dir_all(p.parent().unwrap())?;
                        std::fs::write(p, text)?;
                    }
                }
                let discovery = vcore_terminal::discover_tasks(tmp.path())?;
                if a["action"] == "list" {
                    return Ok(json!({"tasks":discovery.tasks,"inputs":discovery.inputs}));
                }
                ensure!(a["action"] == "run", "Expected run or list");
                let task = discovery
                    .tasks
                    .iter()
                    .find(|x| {
                        a["label"] == x.label && (a["source"].is_null() || a["source"] == x.source)
                    })
                    .context("Unknown remote task")?;
                let inputs = serde_json::from_value(a.get("inputs").cloned().unwrap_or(json!({})))?;
                let command =
                    vcore_terminal::resolve_task_command(task, std::path::Path::new(&t.1), &inputs);
                ensure!(!command.contains("${input:"), "Missing task inputs");
                a = json!({"command":command,"background":task.is_background,"cwd":task.cwd.as_deref().unwrap_or("").trim_start_matches("${workspaceFolder}").trim_start_matches('/')});
            }
            ensure!(
                a["sessionId"].is_null(),
                "Interactive remote input requires a PTY session"
            );
            if a["background"] == true {
                let out = vcore_remote::jobs::start(db, k, t, tid, &a).await?;
                notify(out["sessionId"].as_str().unwrap(), "remote_started");
                return Ok(out);
            }
            execute(db, k, t, "terminal_run", &a).await
        }
        "apply_patch" | "generate_image" => staged(reg, ctx, k, t, name, a).await,
        n if n.starts_with("memory_") => memory(ctx, k, t, n, a).await,
        "write_file" | "edit" => {
            let path = vcore_remote::workspace::resolve_remote_path(
                a["path"].as_str().context("Missing path")?,
            )?;
            ensure!(!path.is_empty(), "Missing filename");
            // Absolute paths outside the workspace root bypass `/api/workspace/batch`
            // (which enforces workspace-relative paths) and go straight to `execute`.
            if vcore_remote::workspace::is_absolute_remote_path(&path) {
                return execute(db, k, t, name, &a).await;
            }
            let ws = vcore_remote::get_workspace(db, &t.0).await?;
            if ws.transport != "ssh"
                && ws.agent_capabilities["batch"] != true
                && ws.agent_capabilities["capabilities"]["batch"] != true
            {
                return execute(db, k, t, name, &a).await;
            }
            let old = maybe_text(ctx, k, t, &path).await?;
            let content = if name == "edit" {
                let text = old.as_deref().context("File not found")?;
                let from = a["oldString"]
                    .as_str()
                    .or_else(|| a["target"].as_str())
                    .context("Missing oldString / target")?;
                let to = a["newString"]
                    .as_str()
                    .or_else(|| a["replacement"].as_str())
                    .context("Missing newString / replacement")?;
                let replace_all = a["replaceAll"] == true;
                ensure!(!from.is_empty(), "oldString / target cannot be empty");
                let count = text.matches(from).count();
                ensure!(count > 0, "Target text not found in file");
                if replace_all {
                    text.replace(from, to)
                } else {
                    ensure!(
                        count == 1,
                        "Target must occur exactly once (found {count} matches; pass replaceAll: true to replace all)"
                    );
                    text.replacen(from, to, 1)
                }
            } else {
                a["content"]
                    .as_str()
                    .context("Missing content")?
                    .to_string()
            };
            batch(
                ctx,
                k,
                t,
                &json!([{"path":path,"before":old,"after":content}]),
            )
            .await
        }
        "read_file" => {
            let target_path = vcore_remote::workspace::resolve_remote_path(
                a["path"].as_str().context("Missing path")?,
            )?;
            ensure!(!target_path.is_empty(), "Missing path");
            let mime = vcore_llm::mime_for_path(&target_path);
            let kind = vcore_llm::media_kind(mime);
            if kind != vcore_llm::MediaKind::Other {
                let raw = execute(db, k, t, "raw", &json!({ "path": target_path })).await?;
                let bytes = if let Some(b64) = raw.get("base64").and_then(|v| v.as_str()) {
                    STANDARD.decode(b64).context("Invalid base64 media payload")?
                } else if let Some(text) = raw.get("content").and_then(|v| v.as_str()) {
                    text.as_bytes().to_vec()
                } else {
                    bail!("Remote workspace did not return binary data for {target_path}");
                };
                let staged_rel = if vcore_remote::workspace::is_absolute_remote_path(&target_path) {
                    let base = target_path
                        .rsplit('/')
                        .next()
                        .filter(|s| !s.is_empty())
                        .unwrap_or("media.bin")
                        .replace(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '.' | '-' | '_'), "_");
                    format!(".vcore/remote-media/{base}")
                } else {
                    target_path.clone()
                };
                let staged = vcore_core::path_guard::resolve_contained_path(&ctx.workspace_root, &staged_rel)?;
                if let Some(parent) = staged.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                std::fs::write(&staged, &bytes)?;
                let mut res = json!({
                    "path": staged_rel,
                    "sourcePath": target_path,
                    "type": kind.label(),
                    "mime": mime,
                    "bytes": bytes.len(),
                    "delivered": true,
                    "note": format!(
                        "Queued as a {} attachment right after this tool result (delivered natively or via the configured {} proxy) - read it from there.",
                        kind.label(),
                        kind.label()
                    ),
                });
                if let Some(p) = a
                    .get("prompt")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    res["prompt"] = json!(p);
                }
                return Ok(res);
            }
            execute(db, k, t, "read_file", &a).await
        }
        "list_files" | "glob" | "grep" | "move_file" | "delete_file" | "git"
        | "git_status" | "git_diff" | "git_log" | "git_inspect" | "lsp" => {
            execute(db, k, t, name, &a).await
        }
        _ => bail!("{name} is unavailable for this remote workspace"),
    }
}

async fn read_text(ctx: &ToolContext, k: &[u8; 32], t: &Target, path: &str) -> Result<String> {
    let out = execute(&ctx.db, k, t, "read", &json!({"path":path})).await?;
    Ok(out["content"]
        .as_str()
        .context("Expected text")?
        .to_string())
}
async fn maybe_text(
    ctx: &ToolContext,
    k: &[u8; 32],
    t: &Target,
    path: &str,
) -> Result<Option<String>> {
    match read_text(ctx, k, t, path).await {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.to_string().contains("404") || e.to_string().contains("FileNotFoundError") => {
            Ok(None)
        }
        Err(e) => Err(e),
    }
}
async fn memory(
    ctx: &ToolContext,
    k: &[u8; 32],
    t: &Target,
    name: &str,
    a: Value,
) -> Result<Value> {
    let folder = ".vcore/.memory";
    if name == "memory_list" {
        return match execute(&ctx.db, k, t, "list_files", &json!({"path":folder})).await {
            Ok(v) => Ok(json!({"files":v.get("entries").unwrap_or(&v)})),
            Err(e)
                if e.to_string().contains("404") || e.to_string().contains("FileNotFoundError") =>
            {
                Ok(json!({"files":[]}))
            }
            Err(e) => Err(e),
        };
    }
    let key = a["name"].as_str().context("Missing memory name")?;
    ensure!(
        !key.is_empty() && relative(key)? == key && !key.contains('/') && !key.ends_with('.'),
        "Invalid memory name"
    );
    let path = format!("{folder}/{key}");
    if name == "memory_read" {
        let text = read_text(ctx, k, t, &path).await?;
        let start = a["offset"].as_u64().unwrap_or(0) as usize;
        let n = a["limit"].as_u64().unwrap_or(6000).clamp(1, 14000) as usize;
        let mut chars = text.chars().skip(start);
        let content: String = chars.by_ref().take(n).collect();
        return Ok(json!({"name":key,"content":content,"nextOffset":chars.next().map(|_|start+n)}));
    }
    ensure!(
        !key.eq_ignore_ascii_case("plan.md"),
        "Use plan tools for plan.md"
    );
    if name == "memory_delete" {
        return execute(&ctx.db, k, t, "delete_file", &json!({"path":path})).await;
    }
    let mut content = a["content"]
        .as_str()
        .context("Missing memory content")?
        .to_string();
    if name == "memory_append" {
        let old = maybe_text(ctx, k, t, &path).await?;
        content.insert_str(0, old.as_deref().unwrap_or(""));
        return batch(
            ctx,
            k,
            t,
            &json!([{"path":path,"before":old,"after":content}]),
        )
        .await;
    }
    execute(
        &ctx.db,
        k,
        t,
        "write_file",
        &json!({"path":path,"content":content}),
    )
    .await
}
async fn batch(ctx: &ToolContext, k: &[u8; 32], t: &Target, changes: &Value) -> Result<Value> {
    let message:Option<String>=sqlx::query_scalar("SELECT id FROM cowork_transcript WHERE thread_id=? AND sender_type='assistant' AND deleted_at IS NULL ORDER BY rowid DESC LIMIT 1")
        .bind(&ctx.thread_id).fetch_optional(ctx.db.pool()).await?;
    let result = execute(&ctx.db, k, t, "remote_batch", &json!({"changes":changes}))
        .await
        .map_err(|e| {
            anyhow!("Remote transaction failed. Update agent if missing batch support. {e}")
        })?;
    if let Some(message) = message {
        if sqlx::query(
            "INSERT INTO cowork_remote_changes(message,remote,folder,changes) VALUES(?,?,?,?)",
        )
        .bind(message)
        .bind(&t.0)
        .bind(&t.1)
        .bind(changes.to_string())
        .execute(ctx.db.pool())
        .await
        .is_err()
        {
            return Ok(json!({"ok":true,"warning":"Saved without an undo checkpoint"}));
        }
    }
    Ok(result)
}
async fn staged(
    reg: &BuiltinRegistry,
    ctx: &ToolContext,
    k: &[u8; 32],
    t: &Target,
    name: &str,
    a: Value,
) -> Result<Value> {
    let tmp = tempfile::tempdir()?;
    let mut sandbox = ctx.clone();
    sandbox.workspace_root = tmp.path().to_owned();
    if name == "generate_image" {
        for item in a["references"].as_array().into_iter().flatten().take(5) {
            let path = relative(item.as_str().context("Invalid reference")?)?;
            let raw = execute(&ctx.db, k, t, "raw", &json!({"path":path})).await?;
            let file = tmp.path().join(path);
            std::fs::create_dir_all(file.parent().unwrap())?;
            std::fs::write(
                file,
                STANDARD.decode(raw["base64"].as_str().context("Missing binary reference")?)?,
            )?;
        }
        let out = reg.execute(name, a, &sandbox).await?;
        let path = relative(out["path"].as_str().context("Missing generated path")?)?;
        let bytes = std::fs::read(tmp.path().join(&path))?;
        execute(
            &ctx.db,
            k,
            t,
            "binary_write",
            &json!({"path":path,"base64":STANDARD.encode(bytes)}),
        )
        .await?;
        return Ok(out);
    }
    let patch = a["patchText"].as_str().context("Missing patchText")?;
    let mut paths = std::collections::BTreeSet::new();
    for line in patch.lines() {
        for prefix in [
            "*** Update File: ",
            "*** Delete File: ",
            "*** Add File: ",
            "*** Move to: ",
        ] {
            if let Some(p) = line.strip_prefix(prefix) {
                paths.insert(relative(p.trim())?);
            }
        }
    }
    ensure!(paths.len() <= 100, "Split large patches");
    let mut changes = vec![];
    for path in paths {
        let old = maybe_text(ctx, k, t, &path).await?;
        let dest = tmp.path().join(&path);
        if let Some(s) = &old {
            std::fs::create_dir_all(dest.parent().unwrap())?;
            std::fs::write(&dest, s)?;
        }
        changes.push(json!({"path":path,"before":old}));
    }
    let dry = a["dryRun"] == true || a["dryRun"] == "true";
    let result = reg.execute(name, a, &sandbox).await?;
    if !dry {
        for c in &mut changes {
            let p = tmp.path().join(c["path"].as_str().unwrap());
            if p.exists() {
                c["after"] = json!(std::fs::read_to_string(p)?)
            } else {
                c["after"] = Value::Null;
            }
        }
        batch(ctx, k, t, &json!(changes)).await?;
    }
    Ok(result)
}
