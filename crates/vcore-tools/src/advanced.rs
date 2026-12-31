use crate::{ToolContext, ToolMetadata, ToolTier};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{fs, io::Write, path::Path};
use vcore_core::path_guard::resolve_contained_path;

pub fn definitions() -> Vec<ToolMetadata> {
    let tool = |name: &str, cat: &str, read_only, desc: &str, props: Value, required: &[&str]| ToolMetadata {
        name: name.into(),
        category: cat.into(),
        tier: ToolTier::Situated,
        read_only,
        description: desc.into(),
        parameters: json!({"type":"object","properties":props,"required":required}),
    };
    let s = json!({"type":"string"});
    let n = json!({"type":"integer"});
    let b = json!({"type":"boolean"});
    let id = json!({"id":s});
    let mut tools=vec![
        tool(
            "apply_patch", "file", false,
            "Verify all files first. Wrap in *** Begin Patch / *** End Patch. Use *** Add File: path (+lines), *** Delete File: path or *** Update File: path, optional *** Move to: dest, @@ then exact space/context, -old, +new lines. dryRun previews only.",
            json!({"patchText":s,"dryRun":b}),
            &["patchText"],
        ),
        tool(
            "todo_update", "knowledge", false,
            "Change text or completion of a thread todo.",
            json!({"id":s,"text":s,"completed":b}),
            &["id"],
        ),
        // `todowrite` metadata lives in `knowledge_tools::definitions` (Core);
        // execution stays here because it shares the todo transaction path.
        tool(
            "plan_read", "knowledge", true,
            "Read one thread plan. Optional character offset and limit.",
            json!({"id":s,"offset":n,"limit":n}),
            &["id"],
        ),
        tool(
            "memory_list", "memory", true,
            "List workspace memory names and sizes.",
            json!({}),
            &[],
        ),
        tool(
            "memory_append", "memory", false,
            "Append exact content to a named workspace memory file.",
            json!({"name":s,"content":s}),
            &["name","content"],
        ),
        tool(
            "memory_delete", "memory", false,
            "Delete one named workspace memory file.",
            json!({"name":s}),
            &["name"],
        ),
        tool(
            "git", "git", false,
            "Selective local changes. stage/unstage need exact file paths. commit needs reviewed index tree from git_inspect. Branch switch never forces.",
            json!({"action":{"type":"string","enum":["stage","unstage","commit","create_branch","switch_branch"]},"paths":{"type":"array","items":s},"message":s,"branch":s,"tree":s}),
            &["action"],
        ),
        tool(
            "git_inspect", "git", true,
            "Inspect branches, staged summary and tree, history by path, commit files, blame or a commit diff. Use full commit hashes.",
            json!({"action":{"type":"string","enum":["branches","staged","history","files","blame","commit_diff"]},"path":s,"hash":s,"line":n,"limit":n}),
            &["action"],
        ),
        tool(
            "lsp", "code", true,
            "Built-in JS/TS language service and configured local stdio servers for Rust, Python, Go, C/C++, C#, JSON, YAML, HTML and CSS. Use workspace paths and 1-based positions.",
            json!({"operation":{"type":"string","enum":["goToDefinition","findReferences","findImplementations","hover","documentSymbol","diagnostics"]},"path":s,"line":n,"character":n,"limit":n}),
            &["operation","path"],
        ),
        tool(
            "browser", "browser", false,
            "Automate Chromium via Playwright. Default mode is \"headless\" (silent background browsing). Pass mode: \"internal\" ONLY when the user asks to open/show the browser or interact with a logged-in page inside VCORE's Internal Browser panel (live CDP control, OpenChamber style). Actions: open http(s), snapshot (visible controls with ref & href), extract (readable text + links), eval (JS expression), click (by ref or CSS selector), fill, upload (filePath to <input type=file>), press, hover, select, wait, back, forward, reload, tabs, switch, screenshot (fullPage optional), console, scroll, resize, drag, dialog, close.",
            json!({"action":{"type":"string","enum":["open","snapshot","extract","eval","click","fill","upload","press","hover","select","wait","back","forward","reload","tabs","switch","close","screenshot","console","scroll","resize","drag","dialog"]},"mode":{"type":"string","enum":["headless","internal"]},"url":s,"ref":n,"selector":s,"text":s,"filePath":s,"key":s,"script":s,"limit":n,"force":b,"fullPage":b,"index":n,"timeoutMs":n,"deltaY":n,"width":n,"height":n,"targetRef":n,"accept":b}),
            &["action"],
        ),
        tool(
            "websearch", "web", true,
            "Search public web via Exa or Parallel. Use returned URLs for citations. Never include private data.",
            json!({"query":s,"numResults":n,"contextMaxCharacters":n,"provider":{"type":"string","enum":["exa","parallel"]}}),
            &["query"],
        ),
    ];
    for (name, desc) in [
        ("todo_delete", "Delete a thread todo."),
        ("note_delete", "Delete a thread note."),
        ("plan_delete", "Delete a thread plan."),
    ] {
        tools.push(tool(name, "knowledge", false, desc, id.clone(), &["id"]));
    }
    tools
}
pub fn handles(name: &str) -> bool {
    matches!(
        name,
        "apply_patch"
            | "todo_update"
            | "todo_delete"
            | "todowrite"
            | "note_delete"
            | "plan_read"
            | "plan_delete"
            | "memory_list"
            | "memory_append"
            | "memory_delete"
            | "memory_write"
            | "memory_read"
            | "git"
            | "git_inspect"
            | "lsp"
            | "browser"
            | "websearch"
    )
}
pub fn string<'a>(a: &'a Value, k: &str) -> Result<&'a str> {
    a[k].as_str()
        .filter(|s| !s.trim().is_empty())
        .with_context(|| format!("Missing {k}"))
}
fn page(content: &str, a: &Value) -> Value {
    let offset = a["offset"].as_u64().unwrap_or(0) as usize;
    let size = a["limit"].as_u64().unwrap_or(6000).clamp(1, 14000) as usize;
    let mut it = content.chars().skip(offset);
    let text: String = it.by_ref().take(size).collect();
    json!({"content":text,"nextOffset":it.next().map(|_|offset+size)})
}
fn memory(root: &Path, name: &str, a: &Value) -> Result<Value> {
    let folder = resolve_contained_path(root, ".vcore/.memory")?;
    ensure!(
        folder == root.canonicalize()?.join(".vcore/.memory"),
        "Invalid memory directory"
    );
    ensure!(!folder.is_symlink(), "Invalid memory directory");
    if name == "memory_list" {
        let mut files = vec![];
        if folder.exists() {
            for entry in fs::read_dir(folder)? {
                let e = entry?;
                if e.file_type()?.is_file() {
                    files.push(json!({"name":e.file_name().to_string_lossy(),"bytes":e.metadata()?.len()}));
                }
                if files.len() == 100 {
                    break;
                }
            }
        }
        return Ok(json!({"files":files}));
    }
    let key = string(a, "name")?;
    ensure!(
        !key.contains(['/', '\\', ':']) && !matches!(key, "." | "..") && !key.ends_with([' ', '.']),
        "Expected a memory filename"
    );
    let file = folder.join(key);
    let mut bytes = 0;
    if let Ok(m) = file.symlink_metadata() {
        ensure!(m.is_file(), "Not a regular memory file");
        bytes = m.len();
    }
    if name == "memory_read" {
        ensure!(bytes <= 2_000_000, "Memory file too large");
        let mut v = page(&fs::read_to_string(file)?, a);
        v["name"] = json!(key);
        return Ok(v);
    }
    ensure!(!key.eq_ignore_ascii_case("plan.md"), "Use plan tools for plan.md");
    if name == "memory_delete" {
        fs::remove_file(file)?;
    } else {
        let content = a["content"].as_str().context("Expected text content")?;
        let append = name == "memory_append";
        ensure!(
            content.len() as u64 + if append { bytes } else { 0 } <= 2_000_000,
            "Memory too large"
        );
        fs::create_dir_all(folder)?;
        fs::OpenOptions::new()
            .create(true)
            .write(true)
            .append(append)
            .truncate(!append)
            .open(file)?
            .write_all(content.as_bytes())?;
    }
    Ok(json!({"ok":true,"name":key}))
}

pub async fn execute(name: &str, a: Value, ctx: &ToolContext) -> Result<Value> {
    let pool = ctx.db.pool();
    let tid = &ctx.thread_id;
    let now = chrono::Utc::now().to_rfc3339();
    match name {
        "apply_patch" => {
            let root = ctx.workspace_root.clone();
            let dry_run = match a.get("dryRun") {
                None => false,
                Some(Value::Bool(value)) => *value,
                Some(Value::String(value)) => value
                    .to_ascii_lowercase()
                    .parse::<bool>()
                    .context("Invalid dryRun flag")?,
                _ => bail!("Expected boolean dryRun"),
            };
            tokio::task::spawn_blocking(move || crate::patch::apply(&root, string(&a, "patchText")?, dry_run))
                .await?
        }
        "git" | "git_inspect" => git(&ctx.workspace_root, name, &a).await,
        "lsp" | "browser" => crate::automation::call(name, a, ctx).await,
        "websearch" => crate::search::search(&a).await,
        "plan_read" => {
            let (title, body, updated): (String, String, String) =
                sqlx::query_as("SELECT title,body,updated_at FROM cowork_plans WHERE id=? AND thread_id=?")
                    .bind(string(&a, "id")?)
                    .bind(tid)
                    .fetch_one(pool)
                    .await?;
            let mut v = page(&body, &a);
            v["title"] = json!(title);
            v["updatedAt"] = json!(updated);
            let body = v.as_object_mut().unwrap().remove("content");
            v["body"] = body.unwrap_or_default();
            Ok(v)
        }
        "note_delete" | "plan_delete" | "todo_delete" => {
            let sql = match name {
                "note_delete" => "DELETE FROM cowork_notes WHERE id=? AND thread_id=?",
                "plan_delete" => "DELETE FROM cowork_plans WHERE id=? AND thread_id=?",
                _ => "DELETE FROM cowork_todos WHERE id=? AND thread_id=?",
            };
            let result = sqlx::query(sql)
                .bind(string(&a, "id")?)
                .bind(tid)
                .execute(pool)
                .await?;
            ensure!(result.rows_affected() == 1, "Unknown id for this thread");
            Ok(json!({"ok":true}))
        }
        "todo_update" => {
            let text = a["text"].as_str().filter(|s| !s.trim().is_empty());
            let done = a["completed"].as_bool();
            ensure!(text.is_some() || done.is_some(), "Expected text or completed");
            let result=sqlx::query("UPDATE cowork_todos SET text=COALESCE(?,text),completed=COALESCE(?,completed),updated_at=? WHERE id=? AND thread_id=?").bind(text).bind(done).bind(now).bind(string(&a,"id")?).bind(tid).execute(pool).await?;
            ensure!(result.rows_affected() == 1, "Unknown todo in this thread");
            Ok(json!({"ok":true}))
        }
        "todowrite" => {
            // OpenCode parity: todowrite sends the COMPLETE list and REPLACES
            // it wholesale (the last call wins). Items omitted from the payload
            // are deleted, so a model can rebuild the list from scratch in one
            // call; todo_add is the incremental single-item path. Existing ids
            // are preserved (so user notes survive a status flip) by matching
            // explicit id first, then exact text.
            let items = a["todos"].as_array().context("Missing todos")?;
            ensure!((1..=100).contains(&items.len()), "Expected 1-100 todos");
            let mut tx = pool.begin().await?;
            let mut ids = vec![];
            for (index, item) in items.iter().enumerate() {
                let text = string(item, "content")?;
                let status = string(item, "status")?;
                ensure!(
                    matches!(status, "completed" | "pending" | "in_progress"),
                    "Invalid todo status"
                );
                let id = match item["id"].as_str() {
                    Some(id) => Some(id.to_owned()),
                    None => {
                        sqlx::query_scalar::<_, String>(
                            "SELECT id FROM cowork_todos WHERE text=? AND thread_id=? LIMIT 1",
                        )
                        .bind(text)
                        .bind(tid)
                        .fetch_optional(&mut *tx)
                        .await?
                    }
                };
                let order = (index as i64 + 1) * 1024;
                let done = status == "completed";
                let id = if let Some(id) = id {
                    let row=sqlx::query("UPDATE cowork_todos SET text=?,completed=?,sort_order=?,updated_at=? WHERE id=? AND thread_id=?").bind(text).bind(done).bind(order).bind(&now).bind(&id).bind(tid).execute(&mut *tx).await?;
                    ensure!(row.rows_affected() == 1, "Invalid todo id");
                    id
                } else {
                    let id = vcore_core::new_uuid_v7();
                    sqlx::query("INSERT INTO cowork_todos(id,thread_id,text,completed,sort_order,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").bind(&id).bind(tid).bind(text).bind(done).bind(order).bind(&now).bind(&now).execute(&mut *tx).await?;
                    id
                };
                ids.push(id);
            }
            // Replace-all: anything not in the new list is removed in the same
            // transaction (an unknown id above already rolled back, so a bad
            // payload never leaves a half-replaced list behind).
            if ids.is_empty() {
                sqlx::query("DELETE FROM cowork_todos WHERE thread_id=?").bind(tid).execute(&mut *tx).await?;
            } else {
                let mut qb = sqlx::QueryBuilder::new("DELETE FROM cowork_todos WHERE thread_id=");
                qb.push_bind(tid);
                qb.push(" AND id NOT IN (");
                qb.push_values(ids.iter(), |mut b, id| { b.push_bind(id); });
                qb.push(")");
                qb.build().execute(&mut *tx).await?;
            }
            tx.commit().await?;
            Ok(json!({"ids":ids}))
        }
        n if n.starts_with("memory_") => memory(&ctx.workspace_root, n, &a),
        _ => bail!("Unknown tool"),
    }
}

async fn command(root: &Path, args: &[&str]) -> Result<String> {
    let mut cmd = tokio::process::Command::new("git");
    cmd.current_dir(root)
        .args(["--literal-pathspecs", "--no-pager"])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(vcore_core::CREATE_NO_WINDOW);
    let out = tokio::time::timeout(std::time::Duration::from_secs(45), cmd.output()).await??;
    ensure!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
            .chars()
            .take(900)
            .collect::<String>()
    );
    Ok(String::from_utf8_lossy(&out.stdout)
        .chars()
        .take(12000)
        .collect::<String>()
        .trim_end()
        .to_owned())
}

async fn git(root: &Path, name: &str, a: &Value) -> Result<Value> {
    let action = string(a, "action")?;
    let limit = a["limit"].as_u64().unwrap_or(15).clamp(1, 80);
    let path = || -> Result<&str> {
        let p = string(a, "path")?;
        resolve_contained_path(root, p)?;
        Ok(p)
    };
    let hash = || -> Result<&str> {
        let h = string(a, "hash")?;
        ensure!(
            (7..=64).contains(&h.len()) && h.bytes().all(|b| b.is_ascii_hexdigit()),
            "Expected commit hash"
        );
        Ok(h)
    };
    if name == "git_inspect" {
        return Ok(match action {
            "branches" => {
                json!({"branches":vcore_git::branches(root).await?.into_iter().take(100).collect::<Vec<_>>()})
            }
            "staged" => {
                json!({"tree":command(root,&["write-tree"]).await?,"summary":command(root,&["diff","--cached","--stat"]).await?})
            }
            "history" => {
                let count = format!("-{limit}");
                let mut args = vec!["log", "--format=%H %s", &count, "--"];
                if a["path"].is_string() {
                    args.push(path()?);
                }
                json!({"history":command(root,&args).await?})
            }
            "files" => {
                json!({"files":command(root,&["show","--format=","--name-status",hash()?,"--"]).await?})
            }
            "commit_diff" => {
                json!({"path":path()?,"diff":command(root,&["show","--no-ext-diff","--format=",hash()?,"--",path()?]).await?})
            }
            "blame" => {
                let start = a["line"].as_u64().unwrap_or(1).max(1);
                json!({"blame":command(root,&["blame","-L",&format!("{start},+{limit}"),"--",path()?]).await?})
            }
            _ => bail!("Unknown inspection"),
        });
    }
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = LOCK.lock().await;
    let output = match action {
        "stage" | "unstage" => {
            let paths = a["paths"].as_array().context("List exact files")?;
            ensure!((1..=80).contains(&paths.len()), "Expected 1-80 files");
            let mut args = if action == "stage" {
                vec!["add", "--"]
            } else if command(root, &["rev-parse", "--verify", "HEAD"]).await.is_ok() {
                vec!["restore", "--staged", "--"]
            } else {
                vec!["rm", "--cached", "--"]
            };
            for v in paths {
                let p = v.as_str().context("Expected file path")?;
                ensure!(
                    !p.trim().is_empty()
                        && !p.ends_with(['/', '\\'])
                        && !resolve_contained_path(root, p)?.is_dir(),
                    "Expected exact file"
                );
                args.push(p);
            }
            command(root, &args).await?
        }
        "commit" => {
            let tree = string(a, "tree")?;
            ensure!(
                command(root, &["write-tree"]).await? == tree,
                "Staged tree changed. Review git_inspect staged again"
            );
            vcore_git::commit(root, string(a, "message")?).await?
        }
        "create_branch" | "switch_branch" => {
            let branch = string(a, "branch")?;
            ensure!(
                !branch.starts_with('-') && !branch.contains("@{"),
                "Invalid branch"
            );
            command(root, &["check-ref-format", "--branch", branch]).await?;
            if action == "create_branch" {
                command(root, &["branch", branch]).await?
            } else {
                command(root, &["switch", "--no-guess", branch]).await?
            }
        }
        _ => bail!("Unknown Git action"),
    };
    Ok(json!({"ok":true,"output":output}))
}

#[cfg(test)]
mod tests {
    use super::*;
    async fn fixture(root: &Path) -> ToolContext {
        let db = vcore_db::DbPool::open_in_memory().await.unwrap();
        sqlx::query("INSERT INTO cowork_threads(id,owner_id,title,created_at,updated_at) SELECT 'test',id,'test','now','now' FROM users LIMIT 1").execute(db.pool()).await.unwrap();
        ToolContext {
            versions: None,
            workspace_root: root.into(),
            thread_id: "test".into(),
            db,
            mode: "agent".into(),
            is_admin: false,
            terminals: Default::default(),
            on_terminal: None,
            on_background: None,
            on_progress: None,
            image_gen: None,
            host_call: None,
        }
    }
    #[tokio::test]
    async fn knowledge_scoping_bulk_rollback_and_memory() {
        let t = tempfile::tempdir().unwrap();
        let mut c = fixture(t.path()).await;
        let r = crate::BuiltinRegistry::new();
        for name in [
            "git",
            "git_inspect",
            "apply_patch",
            "todo_update",
            "plan_read",
            "memory_append",
            "lsp",
            "websearch",
            "browser",
        ] {
            assert!(r.search(name).iter().any(|t| t.name == name));
            assert!(r
                .active_definitions("agent", &[name.to_owned()].into_iter().collect())
                .iter()
                .any(|t| t.name == name));
        }
        let v = r
            .execute(
                "todowrite",
                json!({"todos":[{"content":"abc","status":"pending"},{"content":"xyz","status":"pending"}]}),
                &c,
            )
            .await
            .unwrap();
        let id = v["ids"][0].clone();
        r.execute("todo_update", json!({"id":id,"completed":true}), &c)
            .await
            .unwrap();
        // OpenCode parity: todowrite REPLACES the whole list - an unlisted
        // item ("xyz") is gone afterwards, and a bad payload (unknown id)
        // still fails atomically.
        assert!(r.execute("todowrite",json!({"todos":[{"content":"abc","status":"completed"},{"id":"unknown","content":"bad","status":"pending"}]}),&c).await.is_err());
        let listed = r.execute("todo_list", json!({}), &c).await.unwrap();
        assert_eq!(listed["todos"].as_array().unwrap().len(), 2);
        assert_eq!(listed["todos"][0]["completed"], true);
        r.execute(
            "todowrite",
            json!({"todos":[{"id":id,"content":"abc","status":"completed"}]}),
            &c,
        )
        .await
        .unwrap();
        let listed = r.execute("todo_list", json!({}), &c).await.unwrap();
        assert_eq!(listed["todos"].as_array().unwrap().len(), 1);
        assert_eq!(listed["todos"][0]["id"], id);
        // Back to the two-item list so the scoping assertions below still hold.
        r.execute(
            "todowrite",
            json!({"todos":[{"id":id,"content":"abc","status":"completed"},{"content":"xyz","status":"pending"}]}),
            &c,
        )
        .await
        .unwrap();
        let p = r
            .execute("plan_create", json!({"title":"test","body":"body"}), &c)
            .await
            .unwrap();
        assert_eq!(
            r.execute("plan_read", json!({"id":p["id"]}), &c).await.unwrap()["body"],
            "body"
        );
        c.thread_id = "other".into();
        assert!(r.execute("todo_delete", json!({"id":id}), &c).await.is_err());
        assert!(r
            .execute("plan_update", json!({"id":p["id"],"body":"bad"}), &c)
            .await
            .is_err());
        c.thread_id = "test".into();
        for (op, s) in [("memory_write", "true"), ("memory_append", "123")] {
            r.execute(op, json!({"name":"note.md","content":s}), &c)
                .await
                .unwrap();
        }
        assert_eq!(
            r.execute("memory_read", json!({"name":"note.md"}), &c)
                .await
                .unwrap()["content"],
            "true123"
        );
        assert!(r
            .execute("memory_delete", json!({"name":"../note.md"}), &c)
            .await
            .is_err());
        r.execute("memory_delete", json!({"name":"note.md"}), &c)
            .await
            .unwrap();
        c.mode = "ask".into();
        assert!(r
            .execute("git", json!({"action":"stage","paths":["file"]}), &c)
            .await
            .is_err());
    }

    #[tokio::test]
    async fn git_exact_paths_and_stale_review() {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        command(r, &["init"]).await.unwrap();
        command(r, &["config", "user.email", "test@example.org"])
            .await
            .unwrap();
        command(r, &["config", "user.name", "Test"]).await.unwrap();
        fs::write(r.join("a"), "hello").unwrap();
        fs::write(r.join("b"), "world").unwrap();
        git(r, "git", &json!({"action":"stage","paths":["a"]}))
            .await
            .unwrap();
        assert_eq!(
            command(r, &["diff", "--cached", "--name-only"]).await.unwrap(),
            "a"
        );
        let review = git(r, "git_inspect", &json!({"action":"staged"})).await.unwrap();
        git(r, "git", &json!({"action":"stage","paths":["b"]}))
            .await
            .unwrap();
        let commit = json!({"action":"commit","message":"test","tree":review["tree"]});
        assert!(git(r, "git", &commit).await.is_err());
        git(r, "git", &json!({"action":"unstage","paths":["b"]}))
            .await
            .unwrap();
        git(r, "git", &commit).await.unwrap();
        assert_eq!(
            command(r, &["ls-tree", "--name-only", "HEAD"]).await.unwrap(),
            "a"
        );
    }

    #[tokio::test]
    #[ignore = "requires Node and UI modules"]
    async fn lsp_cross_file() {
        let t = tempfile::tempdir().unwrap();
        let c = fixture(t.path()).await;
        fs::write(t.path().join("a.ts"), "export const flag = 42;").unwrap();
        fs::write(
            t.path().join("b.ts"),
            "import {flag} from './a';\nconst name: string = flag;",
        )
        .unwrap();
        let v = execute(
            "lsp",
            json!({"operation":"goToDefinition","path":"b.ts","line":2,"character":22}),
            &c,
        )
        .await
        .unwrap();
        assert_eq!(v["items"][0]["path"], "a.ts", "{v}");
        let diag = execute("lsp", json!({"operation":"diagnostics","path":"b.ts"}), &c)
            .await
            .unwrap();
        assert!(diag["total"].as_u64().unwrap() > 0);
        fs::write(t.path().join("valid.ts"), "export const value: Promise<number> = Promise.resolve(42);").unwrap();
        let valid = execute("lsp", json!({"operation":"diagnostics","path":"valid.ts"}), &c)
            .await.unwrap();
        assert_eq!(valid["total"],0,"{valid}");
    }

    #[tokio::test]
    #[ignore = "requires Node, UI modules and Chromium"]
    async fn browser_session() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let t = tempfile::tempdir().unwrap();
        let c = fixture(t.path()).await;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let mock = tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0; 1024];
                    let _ = stream.read(&mut buf).await;
                    let _=stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n<input id='x'><button onclick='document.body.innerText=document.querySelector(\"input\").value'>Submit</button>").await;
                });
            }
        });
        let v = execute(
            "browser",
            json!({"action":"open","url":format!("http://{addr}")}),
            &c,
        )
        .await
        .unwrap();
        assert_eq!(v["controls"][1][1], "button Submit");
        execute("browser", json!({"action":"fill","ref":1,"text":"done!"}), &c)
            .await
            .unwrap();
        execute("browser", json!({"action":"click","ref":2}), &c)
            .await
            .unwrap();
        let v = execute("browser", json!({"action":"snapshot"}), &c)
            .await
            .unwrap();
        assert_eq!(v["text"], "done!");
        let shot = execute("browser", json!({"action":"screenshot"}), &c)
            .await
            .unwrap();
        assert!(t.path().join(shot["path"].as_str().unwrap()).is_file());
        execute("browser", json!({"action":"close"}), &c).await.unwrap();
        mock.abort();
    }
}
