use crate::{resolve_request_user, AppError, AppState};
use anyhow::{ensure, Context, Result};
use axum::{
    body::Body,
    extract::{Path, Request, State},
    http::HeaderMap,
    response::{IntoResponse, Redirect, Response},
    routing::{any, get, post},
    Json, Router,
};
use serde_json::{json, Value};
use std::{collections::HashMap, path::PathBuf, process::Stdio, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::{mpsc, oneshot, Mutex},
};

type Job = (Value, oneshot::Sender<Result<Value>>);
#[derive(Default, Clone)]
pub(crate) struct Manager(
    Arc<Mutex<Option<mpsc::Sender<Job>>>>,
    Arc<Mutex<HashMap<String, RemoteTicket>>>,
);
impl Manager {
    async fn call(&self, state: &AppState, msg: Value) -> Result<Value> {
        let mut guard = self.0.lock().await;
        if guard.as_ref().is_none_or(|v| v.is_closed()) {
            let dir = std::env::current_exe()?
                .parent()
                .context("Application directory")?
                .to_owned();
            let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
            let installed =
                !cfg!(debug_assertions) || !dev.join("resources/artifacts/manager.cjs").is_file();
            let (script, modules, node) = if installed {
                (
                    dir.join("artifacts/manager.cjs"),
                    dir.join("agent-modules"),
                    dir.join("artifact-node/node.exe"),
                )
            } else {
                (
                    dev.join("resources/artifacts/manager.cjs"),
                    dev.join("ui/node_modules"),
                    PathBuf::from("node"),
                )
            };
            let cfg = state.config.read().await;
            let mut cmd = Command::new(node);
            cmd.arg(script)
                .arg(&cfg.db_path)
                .arg(&cfg.data_dir)
                .arg(modules)
                .env_clear()
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::inherit())
                .kill_on_drop(true);
            for name in [
                "SystemRoot",
                "TEMP",
                "TMP",
                "PATH",
                "ProgramFiles",
                "ProgramFiles(x86)",
                "LOCALAPPDATA",
                "USERPROFILE",
            ] {
                if let Some(v) = std::env::var_os(name) {
                    cmd.env(name, v);
                }
            }
            #[cfg(windows)]
            cmd.creation_flags(vcore_core::CREATE_NO_WINDOW);
            let mut child = cmd.spawn().context(
                "Artifact runtime unavailable. Install Node 24 or repair the desktop installation.",
            )?;
            let mut input = child.stdin.take().unwrap();
            let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
            let (tx, mut rx) = mpsc::channel::<Job>(64);
            *guard = Some(tx);
            tokio::spawn(async move {
                let mut waiting = HashMap::new();
                let mut seq = 0u64;
                loop {
                    tokio::select! {
                        job = rx.recv() => {
                            let Some((mut msg, reply)) = job else { break };
                            seq += 1;
                            msg["seq"] = json!(seq);
                            if input.write_all(format!("{msg}\n").as_bytes()).await.is_err() {
                                break
                            }
                            waiting.insert(seq, reply);
                        }
                        line = lines.next_line() => {
                            let Ok(Some(line)) = line else { break };
                            let Ok(reply) = serde_json::from_str::<Value>(&line) else { continue };
                            if let Some(tx) = waiting.remove(&reply["seq"].as_u64().unwrap_or(0)) {
                                let result = match reply["error"].as_str() {
                                    Some(error) => Err(anyhow::anyhow!("{error}")),
                                    None => Ok(reply["result"].clone()),
                                };
                                let _ = tx.send(result);
                            }
                        }
                    }
                }
                drop(input);
                let _ = child.wait().await;
            });
        }
        let tx = guard.as_ref().unwrap().clone();
        drop(guard);
        let (reply, rx) = oneshot::channel();
        tx.send((msg, reply))
            .await
            .map_err(|_| anyhow::anyhow!("Artifact runtime disconnected"))?;
        tokio::time::timeout(Duration::from_secs(120), rx)
            .await
            .context("Artifact operation timed out")?
            .context("Artifact runtime exited")?
    }
}

pub(crate) async fn boot(state: AppState) {
    if matches!(sqlx::query_scalar::<_,i64>("SELECT COUNT(*) FROM cowork_artifacts WHERE auto_start=1 AND desired_state='RUNNING' AND archived_at IS NULL").fetch_one(state.db.pool()).await,Ok(n) if n>0)
    {
        if let Err(e) = state
            .artifacts
            .call(&state, json!({"op":"template_list","user":"startup"}))
            .await
        {
            tracing::warn!("Artifact startup: {e}")
        }
    }
}
const OPS:&str="list template_list create update share delete duplicate build lint dev_start dev_stop status logs db_status db_query db_migrate db_reset_dev release releases rollback start stop preview delete_release clean_backups upgrade thumbnail export";
async fn execute(
    state: &AppState,
    user: &str,
    admin: bool,
    op: &str,
    mut a: Value,
) -> Result<Value> {
    if op == "remotes" {
        let rows:Vec<(String,String)>=sqlx::query_as("SELECT t.id,t.title FROM cowork_threads t JOIN remote_threads b ON b.thread=t.id JOIN cowork_remote_workspaces w ON w.id=b.remote WHERE t.owner_id=? AND w.owner_id=? AND w.transport='exe' AND t.team_id IS NULL ORDER BY t.updated_at DESC").bind(user).bind(user).fetch_all(state.db.pool()).await?;
        return Ok(json!(rows));
    }
    if op == "workspaces" {
        let rows:Vec<(String,String)>=sqlx::query_as("SELECT id,title FROM cowork_threads WHERE owner_id=? AND team_id IS NULL AND id NOT IN (SELECT thread FROM remote_threads) AND COALESCE(workspace_key,'') NOT LIKE 'remote:%' ORDER BY updated_at DESC").bind(user).fetch_all(state.db.pool()).await?;
        return Ok(json!(rows));
    }
    ensure!(
        OPS.split_whitespace().any(|v| v == op),
        "Unsupported artifact action"
    );
    if op.starts_with("dev_") {
        a["slot"] = json!("dev")
    }
    if let Some(thread) = a["threadId"].as_str().filter(|v| !v.is_empty()) {
        if let Some((remote, folder)) = vcore_remote::workspace::binding(&state.db, thread).await? {
            let owned: Option<String> = sqlx::query_scalar(
                "SELECT owner_id FROM cowork_threads WHERE id=? AND team_id IS NULL",
            )
            .bind(thread)
            .fetch_optional(state.db.pool())
            .await?;
            ensure!(
                owned.as_deref() == Some(user),
                "Select a remote workspace you own"
            );
            if op != "template_list" {
                return remote_action(state, remote, folder, user, op, &a).await;
            }
        } else {
            ensure!(a["remote"] != true, "Remote binding missing")
        }
    }
    let mut workspace = None;
    if matches!(op, "create" | "duplicate" | "upgrade") {
        let root = if let Some(thread) = a["threadId"].as_str().filter(|v| !v.is_empty()) {
            let owned:Option<String>=sqlx::query_scalar("SELECT owner_id FROM cowork_threads WHERE id=? AND team_id IS NULL AND id NOT IN (SELECT thread FROM remote_threads) AND COALESCE(workspace_key,'') NOT LIKE 'remote:%'").bind(thread).fetch_optional(state.db.pool()).await?;
            ensure!(
                owned.as_deref() == Some(user),
                "Select a local workspace you own"
            );
            crate::resolve_thread_workspace_root(state, thread).await?
        } else {
            state
                .config
                .read()
                .await
                .data_dir
                .join("workspaces/users")
                .join(user)
        };
        tokio::fs::create_dir_all(&root).await?;
        workspace = Some(crate::workspace_routes::path_to_display(
            &root.canonicalize()?,
        ));
    }
    state
        .artifacts
        .call(
            state,
            json!({"user":user,"admin":admin,"op":op,"a":a,"workspace":workspace}),
        )
        .await
}
pub(crate) async fn tool(state: &AppState, args: Value) -> Result<Value> {
    let thread = args["thread"].as_str().context("Missing thread")?;
    let user: String =
        sqlx::query_scalar("SELECT owner_id FROM cowork_threads WHERE id=? AND team_id IS NULL")
            .bind(thread)
            .fetch_one(state.db.pool())
            .await?;
    let op = args["op"].as_str().context("Missing action")?;
    ensure!(op != "route" && op != "public", "Invalid action");
    let mut a = args["args"].clone();
    ensure!(a.is_object(), "Invalid arguments");
    a["threadId"] = json!(thread);
    let mut result = execute(state, &user, false, op, a).await?;
    if let Some(path) = result["path"].as_str() {
        result["url"] = json!(format!(
            "http://127.0.0.1:{}{}",
            state.config.read().await.port,
            path
        ))
    }
    Ok(result)
}
fn bad(e: impl std::fmt::Display) -> AppError {
    AppError::bad_request(e.to_string())
}
pub(crate) async fn actor(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<vcore_core::UserDto, AppError> {
    let token = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "));
    if let Some(raw) = token.filter(|token| {
        headers
            .get("x-vcore-pair-token")
            .and_then(|v| v.to_str().ok())
            != Some(*token)
            || state
                .config
                .try_read()
                .is_ok_and(|c| c.mode == vcore_core::AppMode::Host)
    }) {
        let claims = jsonwebtoken::decode::<crate::AuthClaims>(
            raw,
            &jsonwebtoken::DecodingKey::from_secret(&state.master_key),
            &jsonwebtoken::Validation::default(),
        )
        .map_err(|_| AppError::unauthorized("Sign in again"))?;
        if claims.claims.kind != "access" {
            return Err(AppError::unauthorized("Invalid session"));
        }
        return crate::fetch_user_by_id(state.db.pool(), &claims.claims.sub)
            .await
            .and_then(|u| {
                if u.is_active {
                    Ok(u)
                } else {
                    Err(AppError::unauthorized("Account disabled"))
                }
            });
    }
    if state.config.read().await.mode == vcore_core::AppMode::Host {
        return Err(AppError::unauthorized("Sign in to manage artifacts"));
    }
    resolve_request_user(state, headers).await
}
async fn action(
    state: AppState,
    h: HeaderMap,
    op: &str,
    a: Value,
) -> Result<Json<Value>, AppError> {
    if !a.is_object() {
        return Err(bad("Expected an object"));
    }
    let user = actor(&state, &h).await?;
    execute(&state, &user.id, user.is_admin, op, a)
        .await
        .map(Json)
        .map_err(bad)
}
pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/ai-cowork/artifacts",
            get(|State(s), h: HeaderMap| async move { action(s, h, "list", json!({})).await })
                .post(|State(s), h: HeaderMap, Json(a)| async move { action(s, h, "create", a).await }))
        .route("/api/ai-cowork/artifacts/:id/release",
            post(|State(s), h: HeaderMap, Path(id): Path<String>| async move {
                action(s, h, "release", json!({"id":id})).await
            }))
        .route("/api/ai-cowork/artifacts/:id",
            axum::routing::delete(|State(s), h: HeaderMap, Path(id): Path<String>| async move {
                action(s, h, "delete", json!({"id":id})).await
            }))
        .route("/api/ai-cowork/artifacts/action/:op",
            post(|State(s), h: HeaderMap, Path(op): Path<String>, Json(a): Json<Value>| async move {
                action(s, h, &op, a).await
            }))
        .route("/a/*path", any(proxy))
}
pub(crate) fn is_uuid_ticket(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b[8] == b'-'
        && b[13] == b'-'
        && b[18] == b'-'
        && b[23] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| matches!(i, 8 | 13 | 18 | 23) || c.is_ascii_hexdigit())
}

pub(crate) fn is_ticketed_preview_path(path: &str) -> bool {
    let Some(raw) = path.strip_prefix("/a/") else {
        return false;
    };
    let tail = raw.strip_prefix("internal/").unwrap_or(raw);
    let mut parts = tail.splitn(3, '/');
    let name = parts.next().unwrap_or_default();
    let ticket = parts.next().unwrap_or_default();
    !name.is_empty() && is_uuid_ticket(ticket)
}

async fn proxy(State(state): State<AppState>, req: Request) -> Result<Response, AppError> {
    let uri = req.uri().clone();
    let raw = uri.path().trim_start_matches("/a/");
    let (slot, tail) = raw
        .strip_prefix("internal/")
        .map(|t| ("dev", t))
        .unwrap_or(("live", raw));
    let mut parts = tail.splitn(3, '/');
    let name = parts.next().unwrap_or_default();
    let ticket = parts.next().unwrap_or_default();
    let path = parts.next().unwrap_or_default();
    if slot == "live" && !is_uuid_ticket(ticket) {
        let subpath = if ticket.is_empty() {
            String::new()
        } else if path.is_empty() {
            ticket.to_string()
        } else {
            format!("{ticket}/{path}")
        };
        if subpath.contains('%')
            || subpath.contains('\\')
            || subpath.split('/').any(|s| s == ".." || s == ".")
            || subpath.starts_with("__vcore")
        {
            return Err(AppError::forbidden("Invalid artifact path"));
        }
        let p = state
            .artifacts
            .call(
                &state,
                json!({"op":"public","a":{"name":name,"subpath":subpath}}),
            )
            .await
            .map_err(|_| AppError::not_found("No public release"))?;
        let base_redirect = p["path"].as_str().unwrap_or("/");
        let target = match uri.query() {
            Some(q) if !q.is_empty() => format!("{base_redirect}?{q}"),
            _ => base_redirect.to_string(),
        };
        return Ok(Redirect::temporary(&target).into_response());
    }
    if path.contains('%')
        || path.contains('\\')
        || path.split('/').any(|s| s == ".." || s == ".")
        || (path.starts_with("__vcore") && !matches!(path, "__vcore/rev" | "__vcore/live.js"))
    {
        return Err(AppError::forbidden("Invalid artifact path"));
    }
    let remote = state.artifacts.1.lock().await.get(ticket).cloned();
    let mut upstream = if let Some(t) = remote {
        if t.slug != name || t.slot != slot || t.expiry <= std::time::Instant::now() {
            return Err(AppError::forbidden("Preview expired"));
        }
        let tail = format!(
            "/{slot}/{name}/{ticket}/{path}{}",
            uri.query().map(|q| format!("?{q}")).unwrap_or_default()
        );
        remote_request(
            &state,
            &t.remote,
            &t.owner,
            &t.folder,
            req.method().clone(),
            &tail,
        )
        .await
        .map_err(bad)?
    } else {
        let info = state
            .artifacts
            .call(
                &state,
                json!({"op":"route","a":{"name":name,"slot":slot,"token":ticket}}),
            )
            .await
            .map_err(|e| AppError::forbidden(e.to_string()))?;
        if info["public"] == true && !matches!(req.method().as_str(), "GET" | "HEAD") {
            return Err(AppError::forbidden("Public applications are read-only"));
        }
        let port = info["port"].as_u64().ok_or_else(|| bad("Missing port"))?;
        let url = format!(
            "http://127.0.0.1:{port}/{path}{}",
            req.uri()
                .query()
                .map(|q| format!("?{q}"))
                .unwrap_or_default()
        );
        static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
        let client = CLIENT.get_or_init(|| {
            reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .no_proxy()
                .build()
                .unwrap()
        });
        client.request(req.method().clone(), url).header(
            "x-vcore-slot-token",
            info["secret"].as_str().unwrap_or_default(),
        )
    };
    let prefix = if slot == "dev" {
        format!("/a/internal/{name}/")
    } else {
        format!("/a/{name}/")
    };
    let full = format!("{prefix}{ticket}/");
    for key in ["content-type", "accept", "last-event-id"] {
        if let Some(v) = req.headers().get(key) {
            upstream = upstream.header(key, v)
        }
    }
    let body = axum::body::to_bytes(req.into_body(), 1024 * 1024)
        .await
        .map_err(bad)?;
    let res = tokio::time::timeout(Duration::from_secs(30), upstream.body(body).send())
        .await
        .map_err(bad)?
        .map_err(bad)?;
    let mime = res
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_owned();
    let mut out=Response::builder().status(res.status()).header("content-type",&mime).header("cache-control","no-store").header("referrer-policy","no-referrer").header("x-content-type-options","nosniff").header("content-security-policy","sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline' 'self'; style-src 'unsafe-inline' 'self'; img-src data: blob: 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; worker-src 'none'");
    if let Some(loc) = res
        .headers()
        .get("location")
        .and_then(|v| v.to_str().ok())
        .filter(|v| v.starts_with(&prefix))
    {
        out = out.header("location", loc.replacen(&prefix, &full, 1))
    }
    let body = if mime.starts_with("text/html") || path == "__vcore/live.js" {
        let buf = axum::body::to_bytes(Body::from_stream(res.bytes_stream()), 8 * 1024 * 1024)
            .await
            .map_err(bad)?;
        Body::from(String::from_utf8_lossy(&buf).replace(&prefix, &full))
    } else {
        Body::from_stream(res.bytes_stream())
    };
    out.body(body).map_err(bad)
}

#[derive(Clone)]
struct RemoteTicket {
    remote: String,
    folder: String,
    owner: String,
    slug: String,
    slot: String,
    expiry: std::time::Instant,
}
async fn remote_request(
    state: &AppState,
    remote: &str,
    user: &str,
    folder: &str,
    method: reqwest::Method,
    tail: &str,
) -> Result<reqwest::RequestBuilder> {
    let ws = vcore_remote::get_workspace(&state.db, remote).await?;
    ensure!(
        ws.owner_id == user && ws.transport == "exe",
        "Select a Windows workspace agent you own"
    );
    let base = ws
        .base_url
        .as_deref()
        .context("Missing remote URL")?
        .trim_end_matches('/');
    let url = reqwest::Url::parse(base)?;
    ensure!(
        url.scheme() == "https"
            || matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")),
        "Use HTTPS or a local tunnel"
    );
    let token = vcore_remote::resolve_decrypted_token(&state.db, &state.master_key, remote)
        .await?
        .context("Reconnect this workspace")?;
    let client = vcore_remote::workspace::http_builder(&ws)?
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .build()?;
    let encoded = folder
        .as_bytes()
        .iter()
        .map(|b| format!("%{b:02X}"))
        .collect::<String>();
    Ok(client
        .request(method, format!("{base}/api/artifact/desktop{tail}"))
        .bearer_auth(token)
        .header("x-artifact-folder", encoded))
}
async fn remote_action(
    state: &AppState,
    remote: String,
    folder: String,
    user: &str,
    op: &str,
    a: &Value,
) -> Result<Value> {
    let req = remote_request(state, &remote, user, &folder, reqwest::Method::POST, "").await?;
    let response = req
        .json(&json!({"op":op,"a":a}))
        .timeout(Duration::from_secs(110))
        .send()
        .await
        .context("Remote workspace offline")?;
    ensure!(
        response.status() != reqwest::StatusCode::NOT_FOUND,
        "Update the remote workspace agent to use desktop Artifacts"
    );
    let status = response.status();
    let mut out = response
        .json::<Value>()
        .await
        .context("Unsupported remote workspace agent")?;
    ensure!(
        status.is_success(),
        "{}",
        out["error"].as_str().unwrap_or("Remote action failed")
    );
    if let Some(path) = out["path"].as_str() {
        let mut parts = path.strip_prefix("/a/").context("Invalid remote path")?;
        let slot = if let Some(tail) = parts.strip_prefix("internal/") {
            parts = tail;
            "dev"
        } else {
            "live"
        };
        let mut parts = parts.split('/');
        let slug = parts.next().context("Missing slug")?;
        let ticket = parts.next().context("Missing ticket")?;
        ensure!(
            ticket.len() == 36
                && ticket.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
                && a["slug"] == slug,
            "Invalid remote preview"
        );
        let mut tickets = state.artifacts.1.lock().await;
        tickets.retain(|_, t| t.expiry > std::time::Instant::now());
        ensure!(tickets.len() < 4096, "Too many remote previews");
        tickets.insert(
            ticket.to_string(),
            RemoteTicket {
                remote,
                folder,
                owner: user.to_string(),
                slug: slug.to_string(),
                slot: slot.to_string(),
                expiry: std::time::Instant::now() + Duration::from_secs(14400),
            },
        );
    }
    if let Some(rows) = out.as_array_mut() {
        for row in rows {
            if row.is_object() {
                row["remote"] = json!(true)
            }
        }
    } else if out.is_object() {
        out["remote"] = json!(true)
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use vcore_tools::{BuiltinRegistry, ToolContext};

    #[test]
    fn ticketed_preview_path_matcher() {
        let uuid = "123e4567-e89b-12d3-a456-426614174000";
        assert!(is_ticketed_preview_path(&format!("/a/my-app/{uuid}/")));
        assert!(is_ticketed_preview_path(&format!("/a/my-app/{uuid}/items")));
        assert!(is_ticketed_preview_path(&format!(
            "/a/internal/my-app/{uuid}/__vcore/rev"
        )));
        assert!(!is_ticketed_preview_path("/a/my-app/"));
        assert!(!is_ticketed_preview_path("/a/my-app/items"));
        assert!(!is_ticketed_preview_path("/api/ai-cowork/artifacts"));
    }

    #[tokio::test]
    async fn artifact_tools_run_in_the_chat_workspace() -> Result<()> {
        let root =
            std::env::temp_dir().join(format!("vcore-artifact-{}", vcore_core::new_uuid_v7()));
        let mut cfg = vcore_core::AppConfig::from_env();
        cfg.data_dir = root.clone();
        cfg.db_path = root.join("cowork.db");
        let db = vcore_db::DbPool::open(&cfg.db_path).await?;
        sqlx::query("INSERT INTO cowork_threads(id,title,owner_id,created_at,updated_at) SELECT 'test','Artifacts',id,datetime('now'),datetime('now') FROM users LIMIT 1").execute(db.pool()).await?;
        let state = AppState::new(db.clone(), cfg);
        let workspace = crate::resolve_thread_workspace_root(&state, "test").await?;
        let ctx = ToolContext {
            versions: None,
            on_terminal: None,
            on_background: None,
            on_progress: None,
            terminals: Default::default(),
            thread_id: "test".into(),
            workspace_root: workspace.clone(),
            db: db.clone(),
            is_admin: true,
            mode: "agent".into(),
            image_gen: None,
            host_call: Some(Arc::new(move |v| {
                let s = state.clone();
                Box::pin(async move { crate::settings_tools::execute(&s, v).await })
            })),
        };
        let registry = BuiltinRegistry::new();
        assert!(!registry.available_in_mode("artifact_release", "ask"));
        assert!(!registry.available_in_mode("artifact_db_query", "plan"));
        assert!(registry.available_in_mode("artifact_status", "ask"));
        let row = registry
            .execute("artifact_create", json!({"title":"Demo"}), &ctx)
            .await?;
        let slug = row["slug"].as_str().context("No slug")?;
        assert!(workspace
            .join("artifacts")
            .join(slug)
            .join("app/index.html")
            .exists());
        let live = registry
            .execute("artifact_release", json!({"slug":slug}), &ctx)
            .await?;
        assert_eq!(live["publicEnabled"], false);
        assert_eq!(live["live"], "running");
        registry
            .execute("artifact_delete", json!({"slug":slug}), &ctx)
            .await?;
        drop(ctx);
        db.pool().close().await;
        tokio::time::sleep(Duration::from_millis(500)).await;
        std::fs::remove_dir_all(root)?;
        Ok(())
    }
}
