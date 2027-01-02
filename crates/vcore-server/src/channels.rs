use crate::{AppError, AppState};
use anyhow::{bail, ensure, Context, Result};
use axum::{
    extract::{DefaultBodyLimit, Path, State},
    http::StatusCode,
    routing::post,
    Json, Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use chrono::Utc;
use rand::{rngs::OsRng, RngCore};
use serde_json::{json, Value};
use std::{
    net::{SocketAddr, UdpSocket},
    time::Duration,
};
use vcore_core::{
    crypto::{derive_key, open, seal},
    new_uuid_v7, AppMode,
};

pub struct Network {
    pub port: u16,
    handle: Option<axum_server::Handle>,
    configured: bool,
    pinned: Option<(SocketAddr, String, reqwest::Client)>,
}
impl Default for Network {
    fn default() -> Self {
        Self {
            port: vcore_core::AppConfig::default_host_port(),
            handle: None,
            configured: false,
            pinned: None,
        }
    }
}
pub fn addresses() -> Vec<String> {
    let mut out = vec![];
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("192.0.2.1:80").is_ok() {
            if let Ok(addr) = sock.local_addr() {
                out.push(addr.ip().to_string());
            }
        }
    }
    out.push("127.0.0.1".into());
    out
}
pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/channels/join", post(join))
        .route("/api/channels/:id/action", post(action))
        .route("/api/channels/poll", post(poll))
        .route(
            "/api/channels/media/:token/:kind/:id",
            axum::routing::get(crate::transfer::media),
        )
        .layer(DefaultBodyLimit::max(32 * 1024 * 1024))
}
pub async fn is_team(s: &AppState, id: &str) -> Result<bool, AppError> {
    Ok(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM cowork_teams WHERE id=? AND studio_only=0")
            .bind(id)
            .fetch_one(s.db.pool())
            .await?
            > 0,
    )
}
pub async fn display_name(s: &AppState) -> Result<String, AppError> {
    Ok(sqlx::query_scalar("SELECT display_name FROM users ORDER BY is_admin DESC,password_hash IS NOT NULL DESC,created_at LIMIT 1").fetch_one(s.db.pool()).await?)
}
fn random() -> String {
    let mut bytes = [0; 32];
    OsRng.fill_bytes(&mut bytes);
    B64.encode(bytes)
}
fn bad(e: anyhow::Error) -> AppError {
    AppError::bad_request(e.to_string())
}
fn val<'a>(a: &'a Value, k: &str) -> Result<&'a str> {
    a[k].as_str()
        .filter(|x| !x.trim().is_empty())
        .with_context(|| format!("Missing {k}"))
}
pub async fn restore(s: &AppState) -> Result<()> {
    let row: Option<(String, u16, Option<String>)> =
        sqlx::query_as("SELECT mode,port,host FROM channel_network")
            .fetch_optional(s.db.pool())
            .await?;
    let cfg = s.config.read().await.clone();
    if s.network.lock().await.configured {
        return Ok(());
    }
    if let Some((mode, port, host)) = row {
        configure(s, serde_json::from_str(&mode)?, port, host).await?;
    } else if cfg.mode != AppMode::Local {
        configure(s, cfg.mode, vcore_core::AppConfig::default_host_port(), cfg.join_url).await?;
    }
    Ok(())
}
pub async fn configure(s: &AppState, mode: AppMode, port: u16, host: Option<String>) -> Result<()> {
    let mut net = s.network.lock().await;
    let private = s.config.read().await.port;
    let port = if port == private {
        private.saturating_add(2)
    } else {
        port
    };
    ensure!(port >= 1024, "Use a Team port between 1024 and 65535");
    if mode == AppMode::Join {
        parse_host(host.as_deref().unwrap_or(""))?;
    }
    let pool = s.db.pool();
    let mut next = None;
    if mode == AppMode::Host && (port != net.port || net.handle.is_none()) {
        // Match reqwest's selected rustls provider, including when both are linked.
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let listener = std::net::TcpListener::bind(("0.0.0.0", port))?;
        listener.set_nonblocking(true)?;
        let identity: Option<(String, String)> =
            sqlx::query_as("SELECT cert,secret FROM channel_network WHERE cert IS NOT NULL")
                .fetch_optional(pool)
                .await?;
        let (cert, key) = if let Some((cert, key)) = identity {
            (cert, open(&s.master_key, &key)?)
        } else {
            let mut names = addresses();
            names.extend(["vcore-team.invalid".into(), "localhost".into()]);
            let mut params = rcgen::CertificateParams::new(names)?;
            params.not_after = rcgen::date_time_ymd(9999, 12, 31);
            let pair = rcgen::KeyPair::generate()?;
            let cert = params.self_signed(&pair)?.pem();
            let key = pair.serialize_pem().into_bytes();
            sqlx::query("INSERT INTO channel_network(singleton,mode,port,cert,secret) VALUES(1,?,?,?,?) ON CONFLICT(singleton) DO UPDATE SET cert=excluded.cert,secret=excluded.secret")
                .bind(serde_json::to_string(&AppMode::Local)?).bind(port).bind(&cert).bind(seal(&s.master_key,&key)?).execute(pool).await?;
            (cert, key)
        };
        let tls = axum_server::tls_rustls::RustlsConfig::from_pem(cert.into_bytes(), key).await?;
        let handle = axum_server::Handle::new();
        let router = Router::new()
            .route("/team", post(incoming))
            .route(
                "/agents/:file",
                axum::routing::get(crate::bundles::download),
            )
            .layer(DefaultBodyLimit::max(32 * 1024 * 1024))
            .with_state(s.clone());
        let service = axum_server::from_tcp_rustls(listener, tls).handle(handle.clone());
        tokio::spawn(async move {
            if let Err(e) = service.serve(router.into_make_service()).await {
                tracing::warn!("Team listener failed: {e}");
            }
        });
        next = Some(handle);
    }
    sqlx::query("INSERT INTO channel_network(singleton,mode,port,host) VALUES(1,?,?,?) ON CONFLICT(singleton) DO UPDATE SET mode=excluded.mode,port=excluded.port,host=excluded.host")
        .bind(serde_json::to_string(&mode)?).bind(port).bind(&host).execute(pool).await?;
    if mode != AppMode::Host || next.is_some() {
        if let Some(old) = net.handle.take() {
            old.shutdown();
        }
        net.handle = next;
    }
    if mode != AppMode::Host && s.config.read().await.mode == AppMode::Host {
        crate::live::close_sessions(s, "guest:").await;
    }
    net.port = port;
    net.configured = true;
    let mut cfg = s.config.write().await;
    cfg.mode = mode;
    cfg.join_url = host;
    Ok(())
}
fn parse_host(host: &str) -> Result<SocketAddr> {
    let addr: SocketAddr = host
        .trim()
        .trim_start_matches("https://")
        .trim_end_matches('/')
        .parse()
        .context("Enter the host IP and Team port, e.g. 192.168.1.8:8790")?;
    ensure!(
        !addr.ip().is_unspecified() && !addr.ip().is_multicast(),
        "Invalid Team host"
    );
    Ok(addr)
}
pub(super) async fn client(s: &AppState, host: &str, cert: &str, token: &str, data: Value) -> Result<Value> {
    let addr = parse_host(host)?;
    // Reuse the connection only for the same address and pinned identity.
    let http = {
        let mut net = s.network.lock().await;
        if let Some((_, _, http)) = net
            .pinned
            .as_ref()
            .filter(|(socket, pem, _)| *socket == addr && pem == cert)
        {
            http.clone()
        } else {
            let http = reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .tls_built_in_root_certs(false)
                .add_root_certificate(reqwest::Certificate::from_pem(cert.as_bytes())?)
                .resolve("vcore-team.invalid", addr)
                .timeout(Duration::from_secs(18))
                .build()?;
            net.pinned = Some((addr, cert.to_owned(), http.clone()));
            http
        }
    };
    let mut res = http
        .post(format!("https://vcore-team.invalid:{}/team", addr.port()))
        .timeout(Duration::from_secs(if data["op"] == "live" {
            180
        } else {
            18
        }))
        .bearer_auth(token)
        .json(&data)
        .send()
        .await
        .context("Team host unreachable or certificate mismatch")?;
    ensure!(
        res.status().is_success(),
        "Team request rejected ({})",
        res.status()
    );
    let mut buf = vec![];
    while let Some(chunk) = res.chunk().await? {
        ensure!(
            buf.len() + chunk.len() <= 36 * 1024 * 1024,
            "Response too large"
        );
        buf.extend_from_slice(&chunk);
    }
    let v: Value = serde_json::from_slice(&buf)?;
    if let Some(msg) = v["error"].as_str() {
        bail!("{msg}");
    }
    Ok(v)
}
async fn incoming(
    State(s): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(a): Json<Value>,
) -> Result<Json<Value>, StatusCode> {
    let token = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let hash = derive_key(token.as_bytes()).to_vec();
    let member: Option<(String, String, String, Option<i64>, bool, bool)> = sqlx::query_as(
        "SELECT id,team,name,expires,can_use,can_write FROM channel_members WHERE token_hash=?",
    )
    .bind(&hash)
    .fetch_optional(s.db.pool())
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let (id, team, name, expires, can_use, write) = member.ok_or(StatusCode::FORBIDDEN)?;
    if s.config.read().await.mode != AppMode::Host {
        return Err(StatusCode::FORBIDDEN);
    }
    if let Some(exp) = expires {
        if exp < Utc::now().timestamp() || a["op"] != "accept" {
            return Err(StatusCode::FORBIDDEN);
        }
        let new = random();
        let title: String = sqlx::query_scalar("SELECT name FROM cowork_teams WHERE id=?")
            .bind(&team)
            .fetch_one(s.db.pool())
            .await
            .map_err(|_| StatusCode::FORBIDDEN)?;
        let updated=sqlx::query("UPDATE channel_members SET token_hash=?,expires=NULL,joined=?,seen=? WHERE id=? AND token_hash=?")
            .bind(derive_key(new.as_bytes()).to_vec()).bind(Utc::now().to_rfc3339()).bind(Utc::now().to_rfc3339()).bind(&id).bind(hash).execute(s.db.pool()).await.map_err(|_|StatusCode::INTERNAL_SERVER_ERROR)?;
        if updated.rows_affected() != 1 {
            return Err(StatusCode::FORBIDDEN);
        }
        let agent: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM channel_shares WHERE team=? AND agent_only=1)",
        )
        .bind(&team)
        .fetch_one(s.db.pool())
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        let lobby:bool=sqlx::query_scalar("SELECT studio_only FROM cowork_teams WHERE id=?").bind(&team).fetch_one(s.db.pool()).await.map_err(|_|StatusCode::FORBIDDEN)?;
        return Ok(Json(
            json!({"team":team,"lobby":lobby,"title":title,"secret":new,"member":id,"agent":agent}),
        ));
    }
    if a["op"] == "accept" {
        return Err(StatusCode::FORBIDDEN);
    }
    if a["op"] != "live"
        && sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM channel_shares WHERE team=? AND agent_only=1)",
        )
        .bind(&team)
        .fetch_one(s.db.pool())
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
    {
        return Err(StatusCode::FORBIDDEN);
    }
    let _ =
        sqlx::query("UPDATE channel_members SET seen=? WHERE id=? AND (seen IS NULL OR seen<?)")
            .bind(Utc::now().to_rfc3339())
            .bind(&id)
            .bind((Utc::now() - chrono::Duration::seconds(10)).to_rfc3339())
            .execute(s.db.pool())
            .await;
    if a["op"]=="studio" {
        return Ok(Json(crate::studio::handle(&s,Some(&team),&id,&name,&a["request"]).await.unwrap_or_else(|e| json!({"error":e.to_string()}))));
    }
    if sqlx::query_scalar::<_,bool>("SELECT studio_only FROM cowork_teams WHERE id=?").bind(&team).fetch_one(s.db.pool()).await.unwrap_or(true){return Err(StatusCode::FORBIDDEN)}
    if a["op"]=="owner_turn" {
        if !can_use && !write {
            return Ok(Json(json!({"error":"Your team access level is Can View. Ask the owner for Can Use or higher to talk to AI assistants."})));
        }
        return Ok(Json(crate::studio::turn(&s,&team,&name,&a,Some(write)).await.unwrap_or_else(|e| json!({"error":e.to_string()}))));
    }
    Ok(Json(
        host_action(&s, &team, &id, &name, write, &a)
            .await
            .unwrap_or_else(
                |_| json!({"error":"Team action failed. Check permission, folder or file limits."}),
            ),
    ))
}
async fn join(State(s): State<AppState>, Json(a): Json<Value>) -> Result<Json<Value>, AppError> {
    accept(&s, &a).await.map(Json).map_err(bad)
}
async fn accept(s: &AppState, a: &Value) -> Result<Value> {
    let cfg = s.config.read().await.clone();
    let pairing = a["agent"] == true;
    let host = if pairing {
        val(a, "host")?.to_owned()
    } else {
        ensure!(
            cfg.mode == AppMode::Join,
            "Switch to Join in Settings first"
        );
        cfg.join_url.context("Set host address")?
    };
    let code = val(a, "code")?
        .trim()
        .strip_prefix("vcore1.")
        .context("Invalid invitation")?;
    let ticket: Value = serde_json::from_slice(&B64.decode(code)?)?;
    ensure!(
        pairing == (ticket["agent"] == true),
        "Use the matching Team or Desktop Agent pairing screen"
    );
    let cert = val(&ticket, "cert")?;
    let data = client(s, &host, cert, val(&ticket, "key")?, json!({"op":"accept"})).await?;
    ensure!(pairing == (data["agent"] == true), "Wrong invitation type");
    let id = val(&data, "team")?;
    ensure!(
        id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'),
        "Invalid Team ID"
    );
    let name = val(&data, "title")?;
    let now = Utc::now().to_rfc3339();
    let mut tx = s.db.pool().begin().await?;
    sqlx::query("INSERT INTO cowork_teams(id,name,owner_id,created_at,updated_at) SELECT ?,?,id,?,? FROM users ORDER BY is_admin DESC,password_hash IS NOT NULL DESC,created_at LIMIT 1")
        .bind(id).bind(name).bind(&now).bind(&now).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO cowork_threads(id,type,title,team_id,owner_id,workspace_type,created_at,updated_at) SELECT id,'team',name,id,owner_id,'shared',?,? FROM cowork_teams WHERE id=?")
        .bind(&now).bind(&now).bind(id).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO channel_links(team,host,cert,secret,member) VALUES(?,?,?,?,?)")
        .bind(id)
        .bind(host)
        .bind(cert)
        .bind(seal(&s.master_key, val(&data, "secret")?.as_bytes())?)
        .bind(val(&data, "member")?)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE cowork_threads SET settings_json=? WHERE id=?")
        .bind(json!({"liveGuest":true,"permissionMode":"ask"}).to_string())
        .bind(id)
        .execute(&mut *tx)
        .await?;
    if pairing {
        sqlx::query("UPDATE channel_links SET agent_only=1 WHERE team=?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE cowork_threads SET type='ai',settings_json=? WHERE id=?")
            .bind(json!({"desktopAgent":true,"permissionMode":"ask"}).to_string())
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    if data["lobby"]==true {
        sqlx::query("DELETE FROM cowork_threads WHERE id=?").bind(id).execute(&mut *tx).await?;
        sqlx::query("UPDATE cowork_teams SET studio_only=1 WHERE id=?").bind(id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(json!({"id":id,"name":name,"lobby":data["lobby"]}))
}
async fn action(
    State(s): State<AppState>,
    Path(id): Path<String>,
    Json(a): Json<Value>,
) -> Result<Json<Value>, AppError> {
    local_action(&s, &id, &a).await.map(Json).map_err(bad)
}
type Link = (String, String, String, i64, bool);
pub(crate) async fn local_action(s: &AppState, id: &str, a: &Value) -> Result<Value> {
    let db = s.db.pool();
    let op = val(a, "op")?;
    if let Some(address)=id.strip_prefix("studio~"){
        let (via,room)=address.split_once('~').context("Invalid room address")?;
        return crate::studio::relay(s,via,&json!({"cmd":"media","room":room,"media":a})).await;
    }
    let link: Option<Link> =
        sqlx::query_as("SELECT host,cert,secret,cursor,agent_only FROM channel_links WHERE team=?")
            .bind(id)
            .fetch_optional(db)
            .await?;
    let title: String = sqlx::query_scalar("SELECT name FROM cowork_teams WHERE id=?")
        .bind(id)
        .fetch_one(db)
        .await?;
    if let Some((host, cert, secret, cursor, agent)) = link {
        let cfg = s.config.read().await.clone();
        ensure!(
            (agent && op == "live")
                || (!agent && cfg.mode == AppMode::Join && cfg.join_url.as_deref() == Some(&host)),
            "Reconnect this Team's host in Join mode"
        );
        let token = String::from_utf8(open(&s.master_key, &secret)?)?;
        if op == "pull" || op == "push" {
            let root = crate::resolve_thread_workspace_root(s, id)
                .await
                .map_err(|_| anyhow::anyhow!("Workspace unavailable"))?;
            let data = if op == "pull" {
                json!({"op":"files"})
            } else {
                crate::shared_files::outgoing(db, id, &root).await?
            };
            let res = client(s, &host, &cert, &token, data.clone()).await?;
            return crate::shared_files::finish(
                db,
                id,
                &root,
                if op == "pull" { &res } else { &data },
                op == "pull",
                &res,
            )
            .await;
        }
        if op == "sync" {
            let pending = messages(db, id, 0, true).await?;
            let reply = client(
                s,
                &host,
                &cert,
                &token,
                json!({"op":"sync","cursor":cursor,"send":pending}),
            )
            .await?;
            // The host owner wiped the channel (`/clear`): drop the local
            // synced copy too, or the guest keeps showing messages that are gone.
            if reply["empty"] == json!(true) && reply["messages"] == json!([]) {
                clear_channel(db, id).await?;
                sqlx::query("UPDATE channel_links SET cursor=MAX(cursor,?) WHERE team=?")
                    .bind(reply["cursor"].as_i64().unwrap_or(cursor))
                    .bind(id)
                    .execute(db)
                    .await?;
                return Ok(
                    json!({"new":[],"cursor":reply["cursor"],"me":reply["me"],"tasks":reply["tasks"]}),
                );
            }
            if pending.is_empty() && reply["messages"] == json!([]) {
                return Ok(
                    json!({"new":[],"cursor":cursor,"me":reply["me"],"tasks":reply["tasks"]}),
                );
            }
            let mut tx = db.begin().await?;
            for m in &pending {
                receipt(&mut tx, id, val(m, "id")?).await?;
            }
            let mut new = vec![];
            for m in reply["messages"].as_array().context("Missing messages")? {
                if insert(&mut tx, id, m, None).await? {
                    let mut copy = m.clone();
                    copy["incoming"] = json!(true);
                    new.push(copy);
                }
                receipt(&mut tx, id, val(m, "id")?).await?;
            }
            sqlx::query("UPDATE channel_links SET cursor=MAX(cursor,?) WHERE team=?")
                .bind(reply["cursor"].as_i64().unwrap_or(cursor))
                .bind(id)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            return Ok(
                json!({"new":new,"cursor":reply["cursor"],"me":reply["me"],"tasks":reply["tasks"]}),
            );
        }
        if op == "leave" {
            let _ = client(s, &host, &cert, &token, json!({"op":"leave"})).await;
            crate::live::close_sessions(s, &format!("guest:{id}:")).await;
            sqlx::query("DELETE FROM channel_links WHERE team=?").bind(id).execute(db).await?;
            sqlx::query("DELETE FROM cowork_teams WHERE id=?").bind(id).execute(db).await?;
            sqlx::query("DELETE FROM cowork_threads WHERE id=?").bind(id).execute(db).await?;
            return Ok(json!({"ok":true,"left":true}));
        }
        ensure!(
            matches!(
                op,
                "owner_turn" | "info" | "task" | "task_status" | "live" | "voice" | "asset" | "music"
            ),
            "Only the owner can do this"
        );
        return client(s, &host, &cert, &token, a.clone()).await;
    }
    match op {
        "invite" => {
            let is_local_add = a["local"] == true && s.config.read().await.mode != AppMode::Host;
            if !is_local_add {
                ensure!(
                    s.config.read().await.mode == AppMode::Host,
                    "Enable Host in Settings first"
                );
            }
            let cert: Option<String> = if is_local_add {
                None
            } else {
                Some(
                    sqlx::query_scalar("SELECT cert FROM channel_network")
                        .fetch_one(db)
                        .await?,
                )
            };
            sqlx::query(
                "DELETE FROM channel_members WHERE team=? AND expires IS NOT NULL AND expires<?",
            )
            .bind(id)
            .bind(Utc::now().timestamp())
            .execute(db)
            .await?;
            let key = random();
            let member = new_uuid_v7();
            let name = val(a, "name")?.trim();
            ensure!(
                name.len() <= 60 && !name.contains(['\n', '\r']),
                "Invalid display name"
            );
            let duplicate: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM channel_members WHERE team=? AND name=? COLLATE NOCASE)",
            )
            .bind(id)
            .bind(name)
            .fetch_one(db)
            .await?;
            ensure!(
                !duplicate
                    && !display_name(s)
                        .await
                        .unwrap_or_default()
                        .eq_ignore_ascii_case(name),
                "Choose a unique name for this member"
            );
            let role_str = a["role"].as_str().unwrap_or("");
            let (grant_use, grant_write, grant_exec) = match role_str {
                "view" => (false, false, false),
                "use" => (true, false, false),
                "edit" => (true, true, false),
                "run" => (true, true, true),
                _ => {
                    let gw = a["write"] == true;
                    let ge = a["execute"] == true && gw;
                    let gu = a["use"] == true || gw;
                    (gu, gw, ge)
                }
            };
            if is_local_add {
                let now = Utc::now().to_rfc3339();
                sqlx::query(
                    "INSERT INTO channel_members(id,team,name,token_hash,expires,joined,seen,can_use,can_write,can_execute) VALUES(?,?,?,?,NULL,?,?,?,?,?)",
                )
                .bind(&member)
                .bind(id)
                .bind(name)
                .bind(derive_key(key.as_bytes()).to_vec())
                .bind(&now)
                .bind(&now)
                .bind(grant_use)
                .bind(grant_write)
                .bind(grant_exec)
                .execute(db)
                .await?;
                return Ok(json!({"ok":true,"member":member,"local":true}));
            }
            sqlx::query(
                "INSERT INTO channel_members(id,team,name,token_hash,expires,can_use,can_write,can_execute) VALUES(?,?,?,?,?,?,?,?)",
            )
            .bind(&member)
            .bind(id)
            .bind(name)
            .bind(derive_key(key.as_bytes()).to_vec())
            .bind(Utc::now().timestamp() + 1800)
            .bind(grant_use)
            .bind(grant_write)
            .bind(grant_exec)
            .execute(db)
            .await?;
            Ok(
                json!({"member":member,"code":format!("vcore1.{}",B64.encode(json!({"cert":cert.unwrap_or_default(),"key":key,"agent":a["agent"]==true}).to_string()))}),
            )
        }
        "transfer_owner" => {
            let target = val(a, "member")?;
            let member_name: String = sqlx::query_scalar(
                "SELECT name FROM channel_members WHERE id=? AND team=?",
            )
            .bind(target)
            .bind(id)
            .fetch_optional(db)
            .await?
            .context("Member not found in this team")?;
            sqlx::query(
                "UPDATE channel_members SET can_use=1, can_write=1, can_execute=1 WHERE id=? AND team=?",
            )
            .bind(target)
            .bind(id)
            .execute(db)
            .await?;
            if let Ok(Some((uid,))) = sqlx::query_as::<_, (String,)>(
                "SELECT id FROM users WHERE display_name=? COLLATE NOCASE OR username=? COLLATE NOCASE LIMIT 1",
            )
            .bind(&member_name)
            .bind(&member_name)
            .fetch_optional(db)
            .await
            {
                let _ = sqlx::query("UPDATE cowork_teams SET owner_id=?, updated_at=? WHERE id=?")
                    .bind(&uid)
                    .bind(Utc::now().to_rfc3339())
                    .bind(id)
                    .execute(db)
                    .await;
            }
            if let Ok(Some((raw_s,))) = sqlx::query_as::<_, (String,)>(
                "SELECT settings_json FROM cowork_threads WHERE id=?",
            )
            .bind(id)
            .fetch_optional(db)
            .await
            {
                let mut sv: Value = serde_json::from_str(&raw_s).unwrap_or_else(|_| json!({}));
                if !sv.is_object() { sv = json!({}); }
                sv["teamOwnerName"] = json!(&member_name);
                sv["teamOwnerMemberId"] = json!(target);
                let _ = sqlx::query("UPDATE cowork_threads SET settings_json=? WHERE id=?")
                    .bind(sv.to_string())
                    .bind(id)
                    .execute(db)
                    .await;
            }
            Ok(json!({"ok":true,"ownerName":member_name,"ownerMemberId":target}))
        }
        "leave" => {
            bail!("Owners must transfer ownership to another member before leaving, or delete the team instead.");
        }
        "access" => {
            let target = val(a, "member")?;
            let role = val(a, "role")?;
            ensure!(matches!(role, "view" | "use" | "edit" | "run"), "Unknown access");
            sqlx::query(
                "UPDATE channel_members SET can_use=?,can_write=?,can_execute=? WHERE id=? AND team=?",
            )
            .bind(role != "view")
            .bind(matches!(role, "edit" | "run"))
            .bind(role == "run")
            .bind(target)
            .bind(id)
            .execute(db)
            .await?;
            if role != "run" {
                crate::live::close_sessions(s, &format!("guest:{id}:{target}")).await;
            }
            Ok(json!({"ok":true}))
        }
        "task_delete" => {
            sqlx::query("DELETE FROM cowork_team_tasks WHERE team_id=? AND id=?")
                .bind(id)
                .bind(val(a, "id")?)
                .execute(db)
                .await?;
            Ok(json!({"ok":true}))
        }
        "preferences" => {
            sqlx::query("UPDATE cowork_teams SET audio_enabled=? WHERE id=?")
                .bind(a["audio"] == true)
                .bind(id)
                .execute(db)
                .await?;
            if a["audio"] != true {
                sqlx::query("DELETE FROM channel_player WHERE team=?")
                    .bind(id)
                    .execute(db)
                    .await?;
            }
            sqlx::query("INSERT INTO channel_roster(team,owner_mode) VALUES(?,?) ON CONFLICT(team) DO UPDATE SET owner_mode=excluded.owner_mode").bind(id).bind(a["ownerMode"]==true).execute(db).await?;
            Ok(json!({"ok":true}))
        }
        "remove" => {
            let member = val(a, "member")?;
            sqlx::query("DELETE FROM channel_members WHERE id=? AND team=?")
                .bind(val(a, "member")?)
                .bind(id)
                .execute(db)
                .await?;
            crate::live::close_sessions(s, &format!("guest:{id}:{member}")).await;
            Ok(json!({"ok":true}))
        }
        "roster" => {
            let codes = a["assistants"].as_array().context("Select assistants")?;
            ensure!(
                codes.len() <= 24 && codes.iter().all(Value::is_string),
                "Invalid roster"
            );
            let leader_slot = a["leaderSlot"].as_u64().map(|v| v as usize);
            if let Some(slot) = leader_slot {
                ensure!(slot < codes.len(), "Leader slot out of range");
            }
            let leader_code = leader_slot
                .and_then(|slot| codes.get(slot).and_then(Value::as_str))
                .or_else(|| a["leader"].as_str());
            ensure!(
                leader_code.is_none() || codes.iter().any(|c| c.as_str() == leader_code),
                "Choose a leader in the roster"
            );
            sqlx::query(
                "INSERT INTO channel_roster(team,roster,leader,leader_slot) VALUES(?,?,?,?) \
                 ON CONFLICT(team) DO UPDATE SET roster=excluded.roster,leader=excluded.leader,leader_slot=excluded.leader_slot",
            )
            .bind(id)
            .bind(a["assistants"].to_string())
            .bind(leader_code)
            .bind(leader_slot.map(|v| v as i64))
            .execute(db)
            .await?;
            if let Some(om) = a["ownerMode"].as_bool() {
                sqlx::query("UPDATE channel_roster SET owner_mode=? WHERE team=?")
                    .bind(om)
                    .bind(id)
                    .execute(db)
                    .await?;
            }
            // Mirror leaderAssistantCode + optional custom slotNames into cowork_threads.settings_json
            // so the sidebar avatar and TeamTabs always stay in sync.
            if let Ok(Some((raw_s,))) = sqlx::query_as::<_, (String,)>(
                "SELECT settings_json FROM cowork_threads WHERE id=?",
            )
            .bind(id)
            .fetch_optional(db)
            .await
            {
                let mut sv: Value = serde_json::from_str(&raw_s).unwrap_or_else(|_| json!({}));
                if !sv.is_object() { sv = json!({}); }
                if let Some(lc) = leader_code {
                    sv["leaderAssistantCode"] = json!(lc);
                } else if let Some(obj) = sv.as_object_mut() {
                    obj.remove("leaderAssistantCode");
                }
                if a.get("slotNames").map(|v| v.is_object()).unwrap_or(false) {
                    sv["teamSlotNames"] = a["slotNames"].clone();
                }
                let _ = sqlx::query("UPDATE cowork_threads SET settings_json=? WHERE id=?")
                    .bind(sv.to_string())
                    .bind(id)
                    .execute(db)
                    .await;
            }
            Ok(json!({"ok":true}))
        }
        "update_meta" => {
            let new_name = a["name"].as_str().unwrap_or("").trim();
            ensure!(!new_name.is_empty(), "Team name required");
            let desc = a["description"].as_str().map(|s| s.trim().to_string());
            let now = Utc::now().to_rfc3339();
            sqlx::query("UPDATE cowork_teams SET name=?, description=?, updated_at=? WHERE id=?")
                .bind(new_name)
                .bind(&desc)
                .bind(&now)
                .bind(id)
                .execute(db)
                .await?;
            if let Ok(Some((raw_s,))) = sqlx::query_as::<_, (String,)>(
                "SELECT settings_json FROM cowork_threads WHERE id=?",
            )
            .bind(id)
            .fetch_optional(db)
            .await
            {
                let mut sv: Value = serde_json::from_str(&raw_s).unwrap_or_else(|_| json!({}));
                if !sv.is_object() { sv = json!({}); }
                if let Some(av) = a.get("teamAvatar") {
                    if av.is_null() || av.as_str().map(|s| s.trim().is_empty()).unwrap_or(false) {
                        if let Some(obj) = sv.as_object_mut() { obj.remove("teamAvatar"); }
                    } else if let Some(s) = av.as_str() {
                        sv["teamAvatar"] = json!(s);
                    }
                }
                sqlx::query("UPDATE cowork_threads SET title=?, settings_json=?, updated_at=? WHERE id=?")
                    .bind(new_name)
                    .bind(sv.to_string())
                    .bind(&now)
                    .bind(id)
                    .execute(db)
                    .await?;
            } else {
                sqlx::query("UPDATE cowork_threads SET title=?, updated_at=? WHERE id=?")
                    .bind(new_name)
                    .bind(&now)
                    .bind(id)
                    .execute(db)
                    .await?;
            }
            Ok(json!({"ok":true}))
        }
        _ => host_action(s, id, "owner", &title, true, a).await,
    }
}

/// Wipe a team channel's chat for everybody: feed rows, receipts and the
/// messages themselves. Callers gate this - `host_action` allows the owner only.
pub(crate) async fn clear_channel(db: &sqlx::SqlitePool, team: &str) -> Result<i64> {
    sqlx::query(
        "DELETE FROM channel_feed WHERE message IN (SELECT id FROM cowork_transcript WHERE thread_id=?)",
    )
    .bind(team)
    .execute(db)
    .await?;
    sqlx::query("DELETE FROM channel_receipts WHERE team=?")
        .bind(team)
        .execute(db)
        .await?;
    let deleted = sqlx::query("DELETE FROM cowork_messages WHERE thread_id=?")
        .bind(team)
        .execute(db)
        .await?
        .rows_affected() as i64;
    sqlx::query("UPDATE cowork_threads SET last_message_at=NULL, updated_at=? WHERE id=?")
        .bind(Utc::now().to_rfc3339())
        .bind(team)
        .execute(db)
        .await?;
    Ok(deleted)
}

async fn messages(
    db: &sqlx::SqlitePool,
    id: &str,
    cursor: i64,
    pending: bool,
) -> Result<Vec<Value>> {
    let rows:Vec<(i64,String,String,String,String,String,Option<String>,bool)>=sqlx::query_as("SELECT f.seq,id,sender_type,sender_name,substr(content,1,120000),created_at,reply_to_id,EXISTS(SELECT 1 FROM channel_receipts r WHERE r.message=m.id) FROM cowork_transcript m JOIN channel_feed f ON f.message=m.id WHERE thread_id=? AND sender_type IN ('assistant','user') AND deleted_at IS NULL AND status='sent' AND content!='' AND f.seq>? AND (?=0 OR NOT EXISTS (SELECT 1 FROM channel_receipts WHERE message=m.id)) ORDER BY f.seq LIMIT 30")
        .bind(id).bind(cursor).bind(pending).fetch_all(db).await?;
    Ok(rows.into_iter().map(|(seq,id,kind,name,text,at,reply,incoming)|json!({"incoming":incoming,"seq":seq,"id":id,"kind":kind,"name":name,"text":text,"at":at,"reply":reply})).collect())
}
async fn receipt(tx: &mut sqlx::SqliteConnection, team: &str, id: &str) -> Result<()> {
    sqlx::query("INSERT OR IGNORE INTO channel_receipts(team,message) SELECT thread_id,id FROM cowork_transcript WHERE thread_id=? AND id=?").bind(team).bind(id).execute(tx).await?;
    Ok(())
}
pub(super) async fn insert(
    tx: &mut sqlx::SqliteConnection,
    team: &str,
    m: &Value,
    member: Option<&str>,
) -> Result<bool> {
    let kind = val(m, "kind")?;
    let text = val(m, "text")?;
    let id = val(m, "id")?;
    ensure!(
        id.len() <= 64 && text.len() <= 500000 && matches!(kind, "user" | "assistant"),
        "Invalid message"
    );
    let mut name = val(m, "name")?.chars().take(120).collect::<String>();
    if let Some(sender) = member {
        name = if kind == "assistant" {
            format!("{name} · {sender}")
        } else {
            sender.into()
        };
    }
    let at = if member.is_some() {
        Utc::now().to_rfc3339()
    } else {
        val(m, "at")?.into()
    };
    let row=sqlx::query("INSERT OR IGNORE INTO cowork_messages(id,thread_id,sender_type,sender_name,content,status,metadata_json,created_at,reply_to_id) VALUES(?,?,?,?,?,'sent','{\"teamPeer\":true}',?,(SELECT id FROM cowork_transcript WHERE id=? AND thread_id=?))")
        .bind(id).bind(team).bind(kind).bind(name).bind(text).bind(&at).bind(m["reply"].as_str()).bind(team).execute(&mut *tx).await?;
    if row.rows_affected() > 0 {
        if member.is_some() {
            receipt(tx, team, id).await?;
        }
        sqlx::query("UPDATE cowork_threads SET last_message_at=?,updated_at=? WHERE id=?")
            .bind(&at)
            .bind(&at)
            .bind(team)
            .execute(tx)
            .await?;
        return Ok(true);
    }
    Ok(false)
}
async fn host_action(
    s: &AppState,
    team: &str,
    member: &str,
    name: &str,
    write: bool,
    a: &Value,
) -> Result<Value> {
    let db = s.db.pool();
    let owner = member == "owner";
    let now = Utc::now().to_rfc3339();
    match val(a, "op")? {
        "clear" => {
            // `/clear` in a team channel belongs to the OWNER alone: members
            // and contributors keep writing but never wipe the shared history.
            ensure!(owner, "Only the team owner can clear this channel");
            let deleted = clear_channel(db, team).await?;
            Ok(json!({"ok": true, "deleted": deleted}))
        }
        "info" => {
            let users:Vec<(String,String,bool,Option<String>,Option<String>,bool,bool)>=sqlx::query_as("SELECT id,name,can_write,joined,seen,can_execute,can_use FROM channel_members WHERE team=? AND (? OR joined IS NOT NULL)").bind(team).bind(owner).fetch_all(db).await?;
            let roster: Option<(String, Option<String>, Option<i64>)> =
                sqlx::query_as("SELECT roster,leader,leader_slot FROM channel_roster WHERE team=?")
                    .bind(team)
                    .fetch_optional(db)
                    .await?;
            let (assistants, leader, leader_slot) = roster.unwrap_or(("[]".into(), None, None));
            let team_meta: Option<(String, Option<String>, bool)> =
                sqlx::query_as("SELECT name,description,audio_enabled FROM cowork_teams WHERE id=?")
                    .bind(team)
                    .fetch_optional(db)
                    .await?;
            let (team_name, team_desc, audio) = team_meta.unwrap_or((String::new(), None, false));
            let tasks:Vec<(String,String,String,String,Option<String>)>=sqlx::query_as("SELECT id,subject,description,status,owner_id FROM cowork_team_tasks WHERE team_id=? ORDER BY updated_at DESC LIMIT 100").bind(team).fetch_all(db).await?;
            let solo: bool = sqlx::query_scalar(
                "SELECT COALESCE((SELECT owner_mode FROM channel_roster WHERE team=?),0)",
            )
            .bind(team)
            .fetch_one(db)
            .await?;
            let (execute, can_use) = if owner {
                (true, true)
            } else {
                let row: (bool, bool) = sqlx::query_as(
                    "SELECT can_execute, can_use FROM channel_members WHERE team=? AND id=?",
                )
                .bind(team)
                .bind(member)
                .fetch_one(db)
                .await?;
                (row.0, row.1 || write)
            };
            let access = if execute {
                "run"
            } else if write {
                "edit"
            } else if can_use {
                "use"
            } else {
                "view"
            };
            let root = if owner {
                crate::resolve_thread_workspace_root(s, team)
                    .await
                    .ok()
                    .map(|p| crate::workspace_routes::path_to_display(&p))
            } else {
                None
            };
            let thread_settings: Value = sqlx::query_scalar::<_, String>(
                "SELECT settings_json FROM cowork_threads WHERE id=?",
            )
            .bind(team)
            .fetch_optional(db)
            .await?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_else(|| json!({}));
            let team_avatar = thread_settings.get("teamAvatar").and_then(Value::as_str).map(ToString::to_string);
            let slot_names = thread_settings.get("teamSlotNames").cloned().unwrap_or_else(|| json!({}));
            let owner_name = thread_settings
                .get("teamOwnerName")
                .and_then(Value::as_str)
                .map(ToString::to_string)
                .unwrap_or_else(|| String::new());
            let owner_member_id = thread_settings
                .get("teamOwnerMemberId")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let host_name = crate::channels::display_name(s).await.unwrap_or_default();
            let effective_owner_name = if owner_name.is_empty() { host_name.clone() } else { owner_name };
            let codes: Vec<String>=serde_json::from_str(&assistants)?;
            let names=crate::studio::roster(s,&codes).await?;
            Ok(
                json!({"ownerAssistants":names,"name":team_name,"description":team_desc,"teamAvatar":team_avatar,"slotNames":slot_names,"audio":audio,"execute":execute,"canUse":can_use,"access":access,"ownerMode":solo,"owner":owner,"ownerName":effective_owner_name,"ownerMemberId":owner_member_id,"member":member,"write":write,"root":root,
                "hostName":host_name,
                "members":users.into_iter().map(|(id,name,write,joined,seen,execute,can_use)|{
                    let eff_use = can_use || write;
                    let role = if execute { "run" } else if write { "edit" } else if eff_use { "use" } else { "view" };
                    json!({"execute":execute,"canUse":eff_use,"access":role,"id":id,"name":name,"write":write,"joined":joined,"seen":seen})
                }).collect::<Vec<_>>(),
                "assistants":serde_json::from_str::<Value>(&assistants)?,"leader":leader,"leaderSlot":leader_slot,
                "tasks":tasks.into_iter().map(|(id,subject,description,status,assigned)|json!({"id":id,"subject":subject,"description":description,"status":status,"assigned":assigned})).collect::<Vec<_>>() }),
            )
        }
        "leave" => {
            ensure!(!owner, "Owners cannot leave via guest endpoint");
            sqlx::query("DELETE FROM channel_members WHERE id=? AND team=?")
                .bind(member)
                .bind(team)
                .execute(db)
                .await?;
            crate::live::close_sessions(s, &format!("guest:{team}:{member}")).await;
            Ok(json!({"ok":true}))
        }
        "task" => {
            let subject = val(a, "subject")?;
            ensure!(subject.len() < 1000, "Task name too long");
            let id = new_uuid_v7();
            sqlx::query("INSERT INTO cowork_team_tasks(id,team_id,thread_id,subject,description,status,owner_id,created_by_id,created_at,updated_at) VALUES(?,?,?,?,?,'pending',?,?,?,?)")
                .bind(&id).bind(team).bind(team).bind(subject).bind(a["description"].as_str().unwrap_or("")).bind(a["assigned"].as_str()).bind(member).bind(&now).bind(&now).execute(db).await?;
            Ok(json!({"ok":true,"id":id}))
        }
        "task_status" => {
            let status = val(a, "status")?;
            ensure!(
                matches!(status, "pending" | "in_progress" | "completed" | "blocked"),
                "Invalid status"
            );
            sqlx::query(
                "UPDATE cowork_team_tasks SET status=?,updated_at=? WHERE team_id=? AND id=?",
            )
            .bind(status)
            .bind(&now)
            .bind(team)
            .bind(val(a, "id")?)
            .execute(db)
            .await?;
            Ok(json!({"ok":true}))
        }
        "sync" => {
            if let Some(batch) = a["send"].as_array().filter(|b| !b.is_empty()) {
                let mut tx = db.begin().await?;
                ensure!(batch.len() <= 30, "Batch too large");
                for m in batch {
                    insert(&mut tx, team, m, Some(name)).await?;
                }
                tx.commit().await?;
            }
            let cursor = a["cursor"].as_i64().unwrap_or(0);
            let feed = messages(db, team, cursor, false).await?;
            let me = if owner {
                display_name(s)
                    .await
                    .map_err(|_| anyhow::anyhow!("No user"))?
            } else {
                name.to_owned()
            };
            let tasks:Vec<(String,String,String)>=sqlx::query_as("SELECT id,subject,created_at FROM cowork_team_tasks WHERE team_id=? AND owner_id=? AND created_by_id!=? ORDER BY created_at DESC LIMIT 10").bind(team).bind(&me).bind(member).fetch_all(db).await?;
            // `empty` tells a joined guest the channel has no messages at all
            // (the owner ran `/clear`), so it drops its stale local copy.
            let empty: bool = sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM cowork_transcript WHERE thread_id=? AND deleted_at IS NULL",
            )
            .bind(team)
            .fetch_one(db)
            .await?
                == 0;
            Ok(
                json!({"me":me,"tasks":tasks,"messages":feed,"cursor":feed.last().and_then(|v|v["seq"].as_i64()).unwrap_or(cursor),"empty":empty}),
            )
        }
        "asset" | "music" => crate::team_media::handle(s, team, member, a).await,
        "voice" => voice(s, team, member, a).await,
        "live" => crate::live::serve(s, team, member, write, a).await,
        "files" | "publish" => {
            ensure!(
                a["op"] == "files" || write,
                "Owner granted read-only access"
            );
            let root = crate::resolve_thread_workspace_root(s, team)
                .await
                .map_err(|_| anyhow::anyhow!("Workspace offline"))?;
            crate::shared_files::serve(root, a.clone()).await
        }
        _ => bail!("Unknown Team action"),
    }
}
async fn poll(State(s): State<AppState>, Json(a): Json<Value>) -> Result<Json<Value>, AppError> {
    let rows: Vec<(String, String, bool)> = sqlx::query_as(
        "SELECT t.id,t.name,l.team IS NOT NULL FROM cowork_teams t LEFT JOIN channel_links l ON t.id=l.team WHERE t.studio_only=0 AND COALESCE(l.agent_only,0)=0 AND NOT EXISTS(SELECT 1 FROM channel_shares WHERE team=t.id AND agent_only=1)",
    )
    .fetch_all(s.db.pool())
    .await?;
    let mut jobs = tokio::task::JoinSet::new();
    for (id, name, linked) in rows {
        let state = s.clone();
        let cursor = a["cursors"][&id].as_i64().unwrap_or(0);
        jobs.spawn(async move {
            let r=if linked{local_action(&state,&id,&json!({"op":"sync"})).await}
                else{host_action(&state,&id,"owner","",true,&json!({"op":"sync","cursor":cursor})).await};
            match r{
                Ok(v)=>json!({"id":id,"name":name,"me":v["me"],"tasks":v["tasks"],"cursor":v["cursor"],"events":if linked{&v["new"]}else{&v["messages"]}}),
                Err(e)=>json!({"id":id,"name":name,"error":e.to_string()})
            }
        });
    }
    let mut out = vec![];
    while let Some(Ok(v)) = jobs.join_next().await {
        out.push(v);
    }
    Ok(Json(json!(out)))
}

#[cfg(test)]
mod tests {
    use super::*;
    async fn desktop(path: &std::path::Path) -> AppState {
        let mut cfg = vcore_core::AppConfig::from_env();
        cfg.data_dir = path.to_owned();
        AppState::new(vcore_db::DbPool::open_in_memory().await.unwrap(), cfg)
    }
    #[tokio::test]
    async fn guest_turn_runs_against_owner_provider() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let host = desktop(&tmp.path().join("host")).await;
        let guest = desktop(&tmp.path().join("guest")).await;
        let addr = std::net::TcpListener::bind("127.0.0.1:0")?.local_addr()?;
        configure(&host, AppMode::Host, addr.port(), None).await?;
        configure(&guest, AppMode::Join, 8790, Some(addr.to_string())).await?;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let base = format!("http://{}/v1", listener.local_addr()?);
        let mock=Router::new().fallback(|Json(body):Json<Value>|async move{
                assert_eq!(body["model"],"owner-only-model");
                assert!(body["messages"].to_string().contains("guest question"));
                let chunk=json!({"choices":[{"index":0,"delta":{"content":"owner reply"},"finish_reason":"stop"}]});
                format!("data: {chunk}\n\ndata: [DONE]\n\n")
            });
        let service = tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });
        sqlx::query("UPDATE ai_backend_configs SET is_active=0,is_default=0")
            .execute(host.db.pool())
            .await?;
        let _ = crate::ai_backend::create_provider(State(host.clone()), axum::http::HeaderMap::new(), Json(serde_json::from_value(json!({
              "name":"Test host","providerType":"openai","apiType":"chat-completions","apiKey":"test","baseUrl":base,
              "modelId":"owner-only-model","isActive":true,"isDefault":true
            }))?)).await.map_err(|e|anyhow::anyhow!(e.1))?;
        let id = &new_uuid_v7();
        sqlx::query("INSERT INTO cowork_teams(id,name,owner_id,created_at,updated_at) SELECT ?,'Bots',id,'now','now' FROM users LIMIT 1").bind(id).execute(host.db.pool()).await?;
        sqlx::query("INSERT INTO cowork_threads(id,type,title,owner_id,team_id,created_at,updated_at) SELECT ?,'team','Bots',id,?,'now','now' FROM users LIMIT 1").bind(id).bind(id).execute(host.db.pool()).await?;
        sqlx::query("INSERT INTO channel_roster(team,roster,leader) VALUES(?,?,'coder')")
            .bind(id)
            .bind(json!(["coder"]).to_string())
            .execute(host.db.pool())
            .await?;
        let invite = local_action(&host, id, &json!({"op":"invite","name":"B","role":"view"})).await?;
        let invited_member = val(&invite, "member")?.to_owned();
        accept(&guest, &invite).await?;
        let roster = local_action(&guest, id, &json!({"op":"info"})).await?;
        assert_eq!(roster["ownerAssistants"][0]["code"], "coder");
        assert_eq!(roster["access"], "view");
        assert!(local_action(&guest,id,&json!({"op":"owner_turn","text":"guest question","code":"coder"})).await.is_err());
        local_action(&host, id, &json!({"op":"access","member":invited_member,"role":"use"})).await?;
        local_action(&guest,id,&json!({"op":"owner_turn","text":"guest question","code":"coder","providerId":"wrong","workspacePath":"guest","permissionMode":"allow"})).await?;
        let mut seen = false;
        for _ in 0..60 {
            tokio::time::sleep(Duration::from_millis(100)).await;
            let feed = local_action(&guest, id, &json!({"op":"sync"})).await?;
            if feed["new"].to_string().contains("owner reply") {
                seen = true;
                break;
            }
        }
        service.abort();
        assert!(seen, "Assistant reply must sync back to guest");
        Ok(())
    }
    #[tokio::test]
    async fn studio_lobby_is_not_a_team_or_a_workspace() -> Result<()> {
        use crate::studio::{handle, relay};
        let tmp = tempfile::tempdir()?;
        let host = desktop(&tmp.path().join("host")).await;
        let guest = desktop(&tmp.path().join("guest")).await;
        let addr = std::net::TcpListener::bind("127.0.0.1:0")?.local_addr()?;
        configure(&host, AppMode::Host, addr.port(), None).await?;
        configure(&guest, AppMode::Join, 8790, Some(addr.to_string())).await?;
        let list = relay(&host, "local", &json!({"cmd":"list"})).await?;
        let id = list["rooms"][0]["id"].as_str().unwrap();
        let linked = relay(
            &host,
            "local",
            &json!({"cmd":"create","access":"INVITE_ONLY","name":"Invite test"}),
        )
        .await?;
        let ticket = crate::studio::local(
            &host,
            &json!({"cmd":"ticket","room":linked["id"],"name":"Lobby guest"}),
        )
        .await?;
        assert_eq!(accept(&guest, &ticket).await?["lobby"], true);
        assert!(local_action(&guest, id, &json!({"op":"info"}))
            .await
            .is_err());
        assert!(local_action(&guest, id, &json!({"op":"live","cmd":"list"}))
            .await
            .is_err());
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM cowork_threads WHERE id=?")
            .bind(id)
            .fetch_one(guest.db.pool())
            .await?;
        assert_eq!(count, 0);
        let view = json!({"cmd":"view","room":id,"presence":{"tab":"Cinema"}});
        let data = relay(&guest, id, &view).await?;
        let member = val(&data, "me")?;
        assert_eq!(data["admin"], false);
        let inbox = relay(&guest, id, &json!({"cmd":"list"})).await?;
        assert!(inbox["rooms"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["id"] == linked["id"] && r["invited"] == true));
        relay(&guest, id, &json!({"cmd":"decline","room":linked["id"]})).await?;
        let delta=relay(&guest,id,&json!({"cmd":"view","room":id,"layoutKey":data["state"]["layoutKey"],"lastPost":data["lastPost"],"presence":{}})).await?;
        assert!(delta["layout"].is_null() && delta["posts"].is_null());
        let seat = json!({"cmd":"desks","room":id,"index":0,"target":member});
        assert!(relay(&guest, id, &seat).await.is_err());
        relay(&host, "local", &seat).await?;
        assert_eq!(
            relay(&guest, id, &view).await?["state"]["desks"]["0"],
            member
        );
        let create = json!({"cmd":"create","access":"INVITE_ONLY","name":"Private","audio":true});
        let room = relay(&host, "local", &create).await?;
        let rid = val(&room, "id")?;
        let watch = json!({"cmd":"view","room":rid,"presence":{}});
        assert!(relay(&guest, id, &watch).await.is_err());
        assert_eq!(
            relay(&guest, id, &json!({"cmd":"list"})).await?["rooms"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        relay(
            &host,
            "local",
            &json!({"cmd":"invite","room":rid,"target":member}),
        )
        .await?;
        relay(&guest, id, &json!({"cmd":"join","room":rid})).await?;
        let take = json!({"cmd":"cinema","room":rid,"index":23,"target":member});
        relay(&guest, id, &take).await?;
        assert!(relay(
            &guest,
            id,
            &json!({"cmd":"cinema","room":rid,"index":24,"target":member})
        )
        .await
        .is_err());
        assert!(relay(
            &guest,
            id,
            &json!({"cmd":"ports","room":rid,"index":0,"target":"owner"})
        )
        .await
        .is_err());
        relay(
            &host,
            "local",
            &json!({"cmd":"role","room":rid,"target":member,"cohost":true}),
        )
        .await?;
        assert_eq!(relay(&guest, id, &watch).await?["manage"], true);
        assert!(relay(&guest, id, &json!({"cmd":"delete","room":rid}))
            .await
            .is_err());
        let media = format!("studio~{id}~{rid}");
        local_action(&guest, &media, &json!({"op":"voice"})).await?;
        relay(
            &host,
            "local",
            &json!({"cmd":"kick","room":rid,"target":member}),
        )
        .await?;
        assert!(local_action(&guest, &media, &json!({"op":"voice"}))
            .await
            .is_err());
        assert!(relay(&guest, id, &watch).await.is_err());
        let protected = relay(
            &host,
            "local",
            &json!({"cmd":"create","access":"PASSWORD","name":"Locked","password":"abcd"}),
        )
        .await?;
        assert!(handle(
            &host,
            Some(id),
            member,
            "Guest",
            &json!({"cmd":"join","room":protected["id"],"password":"wrong"})
        )
        .await
        .is_err());
        relay(
            &guest,
            id,
            &json!({"cmd":"join","room":protected["id"],"password":"abcd"}),
        )
        .await?;
        Ok(())
    }
    #[tokio::test]
    async fn two_desktops_share_only_invited_channel() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let host = desktop(&tmp.path().join("host")).await;
        let guest = desktop(&tmp.path().join("guest")).await;
        let addr = std::net::TcpListener::bind("127.0.0.1:0")?.local_addr()?;
        configure(&host, AppMode::Host, addr.port(), None).await?;
        configure(&guest, AppMode::Join, 8790, Some(addr.to_string())).await?;
        let avatar = vcore_office::list_avatars(&host.db).await?[0].id.clone();
        let user: String = sqlx::query_scalar("SELECT id FROM users LIMIT 1")
            .fetch_one(host.db.pool())
            .await?;
        let Json(profile) = crate::update_user(
            State(host.clone()),
            axum::http::HeaderMap::new(),
            Path(user),
            Json(serde_json::from_value(json!({"sceneAvatarId":avatar}))?),
        )
        .await
        .unwrap();
        assert_eq!(profile.scene_avatar_id.as_ref(), Some(&avatar));
        let id = &new_uuid_v7();
        let db = host.db.pool();
        sqlx::query("INSERT INTO cowork_teams(id,name,owner_id,created_at,updated_at) SELECT ?,'Shared',id,'now','now' FROM users LIMIT 1").bind(id).execute(db).await?;
        sqlx::query("INSERT INTO cowork_threads(id,type,title,owner_id,team_id,created_at,updated_at) SELECT ?,'team','Shared',id,?,'now','now' FROM users LIMIT 1").bind(id).bind(id).execute(db).await?;
        let invite = local_action(
            &host,
            id,
            &json!({"op":"invite","name":"Guest","write":true}),
        )
        .await?;
        accept(&guest, &invite).await?;
        assert!(accept(&guest, &invite).await.is_err());
        let info = local_action(&guest, id, &json!({"op":"info"})).await?;
        assert_eq!(info["owner"], false);
        let create=json!({"cmd":"create","name":"Team","source":id,"access":"OPEN","audio":false});
        assert!(crate::studio::relay(&guest,id,&create).await.is_err());
        crate::studio::relay(&host,"local",&create).await?;
        let watch=json!({"cmd":"view","room":id,"presence":{}});
        let room=crate::studio::relay(&guest,id,&watch).await?;
        assert_eq!(room["kind"],"TEAM");
        assert_eq!(room["audio"],true);
        assert_eq!(room["me"],info["member"]);
        assert!(crate::studio::handle(&host,Some("different"),"other","Other",&watch).await.is_err());
        for cmd in ["leave","access","invite","audio","delete"]{
            assert!(crate::studio::relay(&guest,id,&json!({"cmd":cmd,"room":id})).await.is_err());
        }
        assert!(local_action(&guest,id,&json!({"op":"owner_turn","code":"not-on-roster","text":"hello"})).await.is_err());
        let upload = json!({"op":"asset","cmd":"upload","name":"demo.mp3","mime":"audio/mpeg","data":"AQID"});
        let asset = local_action(&guest, id, &upload).await?;
        {
            use crate::transfer::{stream, PART};
            use base64::engine::general_purpose::STANDARD;
            let start = local_action(
                &guest,
                id,
                &json!({"op":"asset","cmd":"begin","name":"big.bin"}),
            )
            .await?;
            let key = &start["id"];
            let mut op =
                json!({"op":"asset","cmd":"append","id":key,"data":STANDARD.encode(vec![7;PART])});
            assert!(
                local_action(&guest, id, &json!({"op":"asset","cmd":"stat","id":key}))
                    .await
                    .is_err()
            );
            for n in 0..17 {
                op["offset"] = json!(n * PART);
                local_action(&host, id, &op)
                    .await
                    .expect_err("Cannot append to another member's upload");
                local_action(&guest, id, &op).await?;
            }
            local_action(
                &guest,
                id,
                &json!({"op":"asset","cmd":"finish","id":key,"offset":17*PART}),
            )
            .await?;
            let mut headers = axum::http::HeaderMap::new();
            headers.insert("range", "bytes=16777212-16777219".parse()?);
            let response = stream(
                guest.clone(),
                id.to_owned(),
                json!({"op":"asset","id":key}),
                headers.clone(),
                None,
            )
            .await?;
            assert_eq!(response.status(), 206);
            assert_eq!(
                &axum::body::to_bytes(response.into_body(), 8).await?[..],
                &[7u8; 8]
            );
            let path = "large.bin";
            crate::transfer::upload(
                &guest,
                id,
                path,
                "rename",
                axum::body::Body::from(vec![11; 16 * PART + 8]),
            )
            .await?;
            let response = stream(
                guest.clone(),
                id.to_owned(),
                json!({"op":"live","path":path}),
                headers,
                Some("application/octet-stream"),
            )
            .await?;
            assert_eq!(
                &axum::body::to_bytes(response.into_body(), 8).await?[..],
                &[11u8; 8]
            );
            std::fs::remove_file(
                crate::resolve_thread_workspace_root(&host, id)
                    .await
                    .unwrap()
                    .join(path),
            )?;
        }
        assert_eq!(
            local_action(
                &host,
                id,
                &json!({"op":"asset","cmd":"get","id":asset["id"]})
            )
            .await?["data"],
            "AQID"
        );
        local_action(&host, id, &json!({"op":"preferences","audio":false})).await?;
        let mut music = upload.clone();
        music["op"] = json!("music");
        assert!(local_action(&guest, id, &music).await.is_err());
        local_action(&host, id, &json!({"op":"preferences","audio":true})).await?;
        let track = local_action(&guest, id, &music).await?;
        music["global"] = json!(true);
        assert!(local_action(&guest, id, &music).await.is_err());
        let shared = local_action(&host, id, &music).await?;
        let tag = json!({"op":"music","cmd":"mood","id":shared["id"],"mood":"calm"});
        assert!(local_action(&guest, id, &tag).await.is_err());
        assert!(local_action(&guest, id, &json!({"op":"music","cmd":"remove","id":shared["id"]})).await.is_err());
        local_action(&host, id, &tag).await?;
        local_action(&host, id, &json!({"op":"music","cmd":"shuffle","enabled":true})).await?;
        let other = new_uuid_v7();
        sqlx::query("INSERT INTO cowork_teams(id,name,owner_id,created_at,updated_at,audio_enabled) SELECT ?,'Other',id,'now','now',1 FROM users LIMIT 1").bind(&other).execute(db).await?;
        let lib = crate::team_media::handle(&host, &other, "listener", &json!({"op":"music","cmd":"state"})).await?;
        assert_eq!(lib["moods"][shared["id"].as_str().unwrap()], "calm");
        assert_eq!(lib["shuffle"], false);
        assert_eq!(lib["globalIds"], json!([shared["id"]]));
        assert_eq!(lib["tracks"].as_array().unwrap().len(), 1);
        assert!(crate::team_media::handle(&host, &other, "listener", &json!({"op":"music","cmd":"part","id":track["id"]})).await.is_err());
        crate::team_media::handle(&host, &other, "listener", &json!({"op":"music","cmd":"part","id":shared["id"]})).await?;
        crate::team_media::handle(&host, &other, "listener", &json!({"op":"music","cmd":"set","id":shared["id"],"position":0,"anchor":0})).await?;
        let play = json!({"op":"music","cmd":"set","id":track["id"],"playing":true,"position":2,"anchor":0});
        local_action(&host, id, &play).await?;
        let player = local_action(&guest, id, &json!({"op":"music","cmd":"state"})).await?;
        assert_eq!(player["playing"], true);
        local_action(&host,id,&json!({"op":"music","cmd":"repeat","repeat":"all"})).await?;
        assert_eq!(local_action(&guest,id,&json!({"op":"music","cmd":"state"})).await?["repeat"],"all");
        assert_eq!(player["shuffle"], true);
        let request=json!({"op":"music","cmd":"request","id":shared["id"],"listening":true});
        let requested=local_action(&guest,id,&request).await?;
        assert_eq!(requested["social"]["queue"][0]["approved"],false);
        let approve=json!({"op":"music","cmd":"approve","id":shared["id"],"listening":true});
        assert!(local_action(&guest,id,&approve).await.is_err());
        let approved=local_action(&host,id,&approve).await?;
        assert_eq!(approved["social"]["threshold"],2);
        let vote=json!({"op":"music","cmd":"vote","anchor":player["anchor"]});
        for _ in 0..2 {
            assert_eq!(local_action(&guest,id,&vote).await?["social"]["votes"],1);
        }
        let skipped=local_action(&host,id,&vote).await?;
        assert_eq!(skipped["id"],shared["id"]);
        assert_eq!(skipped["social"]["queue"],json!([]));
        assert!(local_action(&guest,id,&vote).await.is_err());
        let create=json!({"op":"music","cmd":"createList","name":"Break"});
        assert!(local_action(&guest,id,&create).await.is_err());
        let created=local_action(&host,id,&create).await?;
        let list=created["social"]["lists"].as_object().unwrap().keys().next().unwrap();
        local_action(&host,id,&json!({"op":"music","cmd":"listTracks","list":list,"ids":[track["id"]]})).await?;
        local_action(&host,id,&json!({"op":"music","cmd":"focus","pause":list})).await?;
        sqlx::query("UPDATE music_sessions SET data=json_set(data,'$.focus.start',json_extract(data,'$.focus.start')-1500100) WHERE team=?")
            .bind(id).execute(db).await?;
        let state=json!({"op":"music","cmd":"state"});
        let rest=local_action(&guest,id,&state).await?;
        assert_eq!(rest["social"]["focus"]["resting"],true);
        assert_eq!(rest["id"],track["id"]);
        assert_eq!(rest["playlist"],list.as_str());
        assert_eq!(local_action(&host,id,&state).await?["anchor"],rest["anchor"]);
        let after = local_action(&host, id, &json!({"op":"music","cmd":"remove","id":shared["id"]})).await?;
        assert_eq!(after["globalIds"], json!([]));
        assert_eq!(after["id"], track["id"]);
        assert!(player["position"].as_f64().unwrap() >= 2.0);
        assert!(local_action(&guest, id, &play).await.is_err());
        local_action(
            &guest,
            id,
            &json!({"op":"task","subject":"Test","assigned":"Guest"}),
        )
        .await?;
        let sync = json!({"op":"sync"});
        local_action(
            &host,
            id,
            &json!({"op":"task","subject":"Review","assigned":"Guest"}),
        )
        .await?;
        assert_eq!(
            local_action(&guest, id, &sync).await?["tasks"][0][1],
            "Review"
        );
        sqlx::query("UPDATE channel_members SET can_write=0")
            .execute(db)
            .await?;
        assert!(local_action(&guest, id, &json!({"op":"push"}))
            .await
            .is_err());
        sqlx::query("UPDATE channel_members SET can_write=1")
            .execute(db)
            .await?;
        sqlx::query("INSERT INTO cowork_messages(id,thread_id,sender_type,sender_name,content,status,created_at) VALUES('m',?,'user','fake','hello','sent','now')").bind(id).execute(guest.db.pool()).await?;
        local_action(&guest, id, &sync).await?;
        let got = local_action(&host, id, &sync).await?;
        assert_eq!(got["messages"][0]["name"], "Guest");
        assert_eq!(got["messages"][0]["incoming"], true);
        assert_eq!(local_action(&guest, id, &sync).await?["new"], json!([]));
        let a = crate::resolve_thread_workspace_root(&host, id)
            .await
            .unwrap()
            .join("sample.txt");
        let b = crate::resolve_thread_workspace_root(&guest, id)
            .await
            .unwrap()
            .join("sample.txt");
        std::fs::write(&a, "initial")?;
        let read = json!({"path":"sample.txt"});
        assert_eq!(
            crate::live::call(&guest, id, "read_file", read.clone()).await?["content"],
            "initial"
        );
        crate::live::call(
            &guest,
            id,
            "edit",
            json!({"path":"sample.txt","target":"initial","replacement":"live"}),
        )
        .await?;
        assert_eq!(std::fs::read_to_string(&a)?, "live");
        assert!(crate::live::call(&guest,id,"write_file",json!({"path":"sample.txt","content":"stale","revision":crate::live::revision(b"initial")})).await.is_err());
        assert_eq!(std::fs::read_to_string(&a)?, "live");
        assert!(!b.exists());
        assert!(local_action(
            &guest,
            id,
            &json!({"op":"access","member":info["member"],"role":"run"})
        )
        .await
        .is_err());
        local_action(
            &host,
            id,
            &json!({"op":"access","member":info["member"],"role":"run"}),
        )
        .await?;
        let output = crate::live::call(
            &guest,
            id,
            "terminal_run",
            json!({"command":"echo VCORE_LIVE_TEST","timeoutMs":8000}),
        )
        .await?;
        assert!(output.to_string().contains("VCORE_LIVE_TEST"), "{output}");
        let list = crate::live::call(&guest, id, "terminal_read", json!({})).await?;
        assert!(!list["sessions"].as_array().unwrap().is_empty());
        let sc = crate::live::call(&guest, id, "source_control", json!({"op":"status"})).await?;
        assert!(sc.is_object());
        sqlx::query("UPDATE channel_members SET can_execute=0")
            .execute(db)
            .await?;
        assert!(
            crate::live::call(&guest, id, "read_file", json!({"path":"../secret"}))
                .await
                .is_err()
        );
        assert!(
            crate::live::call(&guest, id, "terminal_run", json!({"command":"echo test"}))
                .await
                .is_err()
        );
        sqlx::query("UPDATE channel_members SET can_write=0")
            .execute(db)
            .await?;
        assert!(crate::live::call(
            &guest,
            id,
            "write_file",
            json!({"path":"sample.txt","content":"bad"})
        )
        .await
        .is_err());
        sqlx::query("UPDATE channel_members SET can_write=1")
            .execute(db)
            .await?;
        std::fs::write(&a, "initial")?;
        std::fs::write(a.with_file_name(".env"), "private")?;
        local_action(&guest, id, &json!({"op":"pull"})).await?;
        assert_eq!(std::fs::read_to_string(&b)?, "initial");
        assert!(!b.with_file_name(".env").exists());
        std::fs::write(&b, "updated")?;
        let push = json!({"op":"push"});
        local_action(&guest, id, &push).await?;
        assert_eq!(std::fs::read_to_string(&a)?, "updated");
        std::fs::write(&a, "mine")?;
        std::fs::write(&b, "other")?;
        assert_eq!(
            local_action(&guest, id, &push).await?["conflicts"],
            json!(["sample.txt"])
        );
        assert_eq!(std::fs::read_to_string(&a)?, "mine");
        local_action(&host, id, &json!({"op":"remove","member":info["member"]})).await?;
        assert!(local_action(&guest, id, &sync).await.is_err());
        let project = tmp.path().join("agent-project");
        std::fs::create_dir_all(&project)?;
        let Json(share) = crate::bundles::share(
            State(host.clone()),
            Json(
                json!({"name":"Desktop connection","folder":project,"write":true,"execute":false}),
            ),
        )
        .await
        .unwrap();
        configure(&guest, AppMode::Local, 8790, None).await?;
        let agent = accept(
            &guest,
            &json!({"host":addr.to_string(),"code":share["code"],"agent":true}),
        )
        .await?;
        let agent_id = val(&agent, "id")?;
        crate::live::call(
            &guest,
            agent_id,
            "write_file",
            json!({"path":"new.txt","content":"from B"}),
        )
        .await?;
        assert_eq!(std::fs::read_to_string(project.join("new.txt"))?, "from B");
        assert!(local_action(&guest, agent_id, &sync).await.is_err());
        assert!(crate::live::call(
            &guest,
            agent_id,
            "terminal_run",
            json!({"command":"echo test"})
        )
        .await
        .is_err());
        let listing = crate::live::call(&guest, agent_id, "fm_list", json!({"path":""})).await?;
        assert_eq!(listing[0]["name"], "new.txt");
        assert!(voice(&host, agent_id, "owner", &json!({})).await.is_err());
        let _ = voice(&host, id, "owner", &json!({})).await?;
        voice(
            &host,
            id,
            "peer",
            &json!({"to":"owner","signal":{"type":"offer"}}),
        )
        .await?;
        assert_eq!(
            voice(&host, id, "owner", &json!({})).await?["signals"][0]["from"],
            "peer"
        );
        configure(&host, AppMode::Local, 8790, None).await?;
        Ok(())
    }

    /// Room chat attachments ("room files") ride the asset relay: the host
    /// stores them, a guest of the General room lists and reads the same file,
    /// and only the uploader or the owner may delete one.
    #[tokio::test]
    async fn studio_room_chat_files_use_the_asset_relay() -> Result<()> {
        use crate::studio::relay;
        use base64::engine::general_purpose::STANDARD;
        let tmp = tempfile::tempdir()?;
        let host = desktop(&tmp.path().join("host")).await;
        let guest = desktop(&tmp.path().join("guest")).await;
        let addr = std::net::TcpListener::bind("127.0.0.1:0")?.local_addr()?;
        configure(&host, AppMode::Host, addr.port(), None).await?;
        configure(&guest, AppMode::Join, 8790, Some(addr.to_string())).await?;
        let id = relay(&host, "local", &json!({"cmd": "list"})).await?["rooms"][0]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let ticket = crate::studio::local(&host, &json!({"cmd": "ticket", "name": "Guest"})).await?;
        accept(&guest, &ticket).await?;
        let view = relay(&guest, &id, &json!({"cmd": "view", "room": id, "presence": {}})).await?;
        assert_eq!(view["admin"], false);
        let media = |cmd: &str, extra: Value| {
            let mut m = json!({"cmd": "media", "room": id, "media": {"op": "asset", "cmd": cmd}});
            for (k, v) in extra.as_object().unwrap() {
                m["media"][k] = v.clone();
            }
            m
        };
        let uploaded = relay(
            &host,
            "local",
            &media(
                "upload",
                json!({"name": "note.txt", "mime": "text/plain", "data": STANDARD.encode(b"hello room")}),
            ),
        )
        .await?;
        let key = val(&uploaded, "id")?.to_owned();
        // Guest of the General room sees the same file list and can read it.
        let list = relay(&guest, &id, &media("list", json!({}))).await?;
        assert_eq!(list["files"][0]["name"], "note.txt");
        assert_eq!(list["files"][0]["size"], 10);
        let got = relay(&guest, &id, &media("get", json!({"id": key}))).await?;
        assert_eq!(got["data"], STANDARD.encode(b"hello room"));
        // Only the uploader (owner here) deletes: a guest cannot.
        assert!(relay(&guest, &id, &media("delete", json!({"id": key})))
            .await
            .is_err());
        relay(&host, "local", &media("delete", json!({"id": key}))).await?;
        let empty = relay(&guest, &id, &media("list", json!({}))).await?;
        assert_eq!(empty["files"].as_array().unwrap().len(), 0);
        configure(&host, AppMode::Local, 8790, None).await?;
        Ok(())
    }

    /// `/clear` in a team channel is the OWNER's alone: a member is refused and
    /// the shared history survives; the owner wipes messages, feed and receipts.
    #[tokio::test]
    async fn team_channel_clear_is_owner_only() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let host = desktop(&tmp.path().join("host")).await;
        let id = "01a00000-0000-7000-8000-0000000000aa";
        sqlx::query("INSERT INTO cowork_teams(id,name,owner_id,created_at,updated_at) SELECT ?,'Bots',id,'now','now' FROM users LIMIT 1").bind(id).execute(host.db.pool()).await?;
        sqlx::query("INSERT INTO cowork_threads(id,type,title,owner_id,team_id,created_at,updated_at) SELECT ?,'team','Bots',id,?,'now','now' FROM users LIMIT 1").bind(id).bind(id).execute(host.db.pool()).await?;
        let mut tx = host.db.pool().begin().await?;
        insert(
            &mut tx,
            id,
            &json!({"kind":"user","name":"owner","text":"hello team","id":"m1","at":"now"}),
            Some("owner"),
        )
        .await?;
        tx.commit().await?;
        // A member (not the owner) cannot wipe the channel.
        assert!(host_action(&host, id, "member", "Guest", true, &json!({"op":"clear"}))
            .await
            .is_err());
        assert_eq!(messages(host.db.pool(), id, 0, false).await?.len(), 1);
        // The owner can, and the feed, receipts and messages are gone afterwards.
        let out = host_action(&host, id, "owner", "Owner", true, &json!({"op":"clear"})).await?;
        assert_eq!(out["deleted"], 1);
        assert_eq!(messages(host.db.pool(), id, 0, false).await?.len(), 0);
        let receipts: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM channel_receipts WHERE team=?")
            .bind(id)
            .fetch_one(host.db.pool())
            .await?;
        assert_eq!(receipts, 0);
        Ok(())
    }

    /// `/clear` in the room's "chat to everyone" feed empties `studio_posts` for
    /// everybody, and only the room owner / General admin may run it.
    #[tokio::test]
    async fn studio_room_clear_drops_everyones_posts() -> Result<()> {
        use crate::studio::relay;
        let tmp = tempfile::tempdir()?;
        let host = desktop(&tmp.path().join("host")).await;
        let guest = desktop(&tmp.path().join("guest")).await;
        let addr = std::net::TcpListener::bind("127.0.0.1:0")?.local_addr()?;
        configure(&host, AppMode::Host, addr.port(), None).await?;
        configure(&guest, AppMode::Join, 8790, Some(addr.to_string())).await?;
        let id = relay(&host, "local", &json!({"cmd": "list"})).await?["rooms"][0]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let ticket = crate::studio::local(&host, &json!({"cmd": "ticket", "name": "Guest"})).await?;
        accept(&guest, &ticket).await?;
        let view = json!({"cmd": "view", "room": id, "presence": {}});
        relay(&host, "local", &json!({"cmd": "chat", "room": id, "text": "hello room"})).await?;
        relay(&guest, &id, &json!({"cmd": "chat", "room": id, "text": "hi from guest"})).await?;
        let seen = relay(&guest, &id, &view).await?;
        assert_eq!(seen["posts"].as_array().unwrap().len(), 2);
        // A guest may post but may not wipe the room's feed.
        assert!(relay(&guest, &id, &json!({"cmd": "clear", "room": id}))
            .await
            .is_err());
        relay(&host, "local", &json!({"cmd": "clear", "room": id})).await?;
        let after = relay(&guest, &id, &view).await?;
        assert_eq!(after["posts"].as_array().unwrap().len(), 0);
        // The cleared feed keeps working: the next post shows up for the guest.
        relay(&host, "local", &json!({"cmd": "chat", "room": id, "text": "after clear"})).await?;
        let fresh = relay(&guest, &id, &view).await?;
        assert_eq!(fresh["posts"].as_array().unwrap().len(), 1);
        assert_eq!(fresh["posts"][0][1], "after clear");
        configure(&host, AppMode::Local, 8790, None).await?;
        Ok(())
    }
}

#[derive(Default)]
struct CallPeer {
    sharing: bool,
    seen: i64,
    queue: Vec<Value>,
}
pub(super) async fn voice(s: &AppState, team: &str, member: &str, a: &Value) -> Result<Value> {
    use std::{collections::HashMap, sync::LazyLock};
    type Calls = HashMap<String, HashMap<String, CallPeer>>;
    static ROOMS: LazyLock<tokio::sync::Mutex<Calls>> = LazyLock::new(Default::default);
    let enabled: bool = sqlx::query_scalar("SELECT audio_enabled FROM cowork_teams WHERE id=?")
        .bind(team)
        .fetch_one(s.db.pool())
        .await?;
    ensure!(enabled, "Voice is disabled");
    let now = Utc::now().timestamp();
    let mut rooms = ROOMS.lock().await;
    rooms.retain(|_, room| {
        room.retain(|_, peer| now - peer.seen < 12);
        !room.is_empty()
    });
    let room = rooms.entry(team.into()).or_default();
    if a["leave"] == true {
        room.remove(member);
        return Ok(json!({}));
    }
    if let Some(to) = a["to"].as_str() {
        ensure!(a["signal"].to_string().len() < 65536, "Invalid signal");
        if let Some(peer) = room.get_mut(to) {
            ensure!(peer.queue.len() < 80, "Too many signals");
            peer.queue.push(json!({"from":member,"signal":a["signal"]}));
        }
        return Ok(json!({}));
    }
    ensure!(room.contains_key(member) || room.len() < 12, "Call full");
    let peer = room.entry(member.into()).or_default();
    peer.seen = now;
    peer.sharing = a["sharing"] == true;
    let signals = std::mem::take(&mut peer.queue);
    Ok(json!({"screens":room.iter().filter(|(_,p)|p.sharing).map(|(id,_)|id).collect::<Vec<_>>(),"peers":room.keys().collect::<Vec<_>>(),"signals":signals}))
}
