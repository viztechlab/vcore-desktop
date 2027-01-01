//! Studio has no filesystem capability. A connection is either the local desktop
//! or a pinned Host link. The remote principal comes only from the TLS handler.
use crate::{channels, AgentRunReq, AppError, AppState};
use anyhow::{bail, ensure, Context, Result};
use axum::{extract::State, routing::post, Json, Router};
use chrono::Utc;
use serde_json::{json, Value};
use sqlx::Row;
use vcore_core::{crypto::open, new_uuid_v7, AppMode};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/studio", post(action))
        .layer(axum::extract::DefaultBodyLimit::max(64 * 1024 * 1024))
}
fn field<'a>(a: &'a Value, key: &str) -> &'a str {
    a[key].as_str().unwrap_or("")
}
async fn action(State(s): State<AppState>, Json(a): Json<Value>) -> Result<Json<Value>, AppError> {
    local(&s, &a)
        .await
        .map(Json)
        .map_err(|e| AppError::bad_request(e.to_string()))
}
pub(super) async fn local(s: &AppState, a: &Value) -> Result<Value> {
    if a["cmd"] == "view" {
        let mut request = a.clone();
        let palette:Option<String>=sqlx::query_scalar("SELECT a.palette_json FROM users u LEFT JOIN agent_avatars a ON a.id=u.scene_avatar_id ORDER BY u.is_admin DESC,u.password_hash IS NOT NULL DESC,u.created_at LIMIT 1").fetch_one(s.db.pool()).await?;
        if let Some(raw) = palette.filter(|p| p.len() < 12000) {
            request["presence"]["palette"] = serde_json::from_str(&raw)?
        }
        return relay(s, field(a, "via"), &request).await;
    }
    let db = s.db.pool();
    let cfg = s.config.read().await.clone();
    if a["cmd"] == "index" {
        let mut via = vec![];
        if cfg.mode == AppMode::Join {
            via=sqlx::query_scalar::<_,String>("SELECT l.team FROM channel_links l JOIN cowork_teams t ON t.id=l.team WHERE host=? AND agent_only=0 ORDER BY t.studio_only DESC,l.rowid").bind(cfg.join_url).fetch_all(db).await?;
        }
        let mut data = relay(s, "local", &json!({"cmd":"list"})).await?;
        data["mode"] = json!(cfg.mode);
        data["via"] = json!(via);
        return Ok(data);
    }
    if a["cmd"] == "ticket" {
        let id = general(s).await?;
        let room = field(a, "room");
        if !room.is_empty() {
            ensure!(sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM studio_rooms WHERE id=? AND kind='NORMAL' AND archived=0)").bind(room).fetch_one(db).await?,"Only normal rooms can use room invitations");
        }
        let ticket =
            channels::local_action(s, &id, &json!({"op":"invite","name":a["name"]})).await?;
        if !room.is_empty() {
            let member = field(&ticket, "member");
            ensure!(!member.is_empty(), "Invitation not created");
            sqlx::query("UPDATE studio_rooms SET state=json_set(state,?,json('true')),revision=revision+1 WHERE id=?").bind(format!("$.invites.{member}")).bind(room).execute(db).await?;
        }
        return Ok(ticket);
    }
    if a["cmd"] == "run" {
        let id = field(a, "room");
        ensure!(
            field(a, "via") == "local" && local_team(s, id).await?,
            "Select a local channel"
        );
        return turn(
            s,
            id,
            &channels::display_name(s)
                .await
                .map_err(|e| anyhow::anyhow!(e.1))?,
            a,
            None,
        )
        .await;
    }
    relay(s, field(a, "via"), a).await
}
pub async fn relay(s: &AppState, via: &str, a: &Value) -> Result<Value> {
    if via == "local" {
        let name = channels::display_name(s)
            .await
            .map_err(|e| anyhow::anyhow!(e.1))?;
        return handle(s, None, "owner", &name, a).await;
    }
    let cfg = s.config.read().await.clone();
    let (host, cert, secret): (String, String, String) =
        sqlx::query_as("SELECT host,cert,secret FROM channel_links WHERE team=? AND agent_only=0")
            .bind(via)
            .fetch_one(s.db.pool())
            .await?;
    ensure!(
        cfg.mode == AppMode::Join && Some(&host) == cfg.join_url.as_ref(),
        "Reconnect to the host"
    );
    let token = String::from_utf8(open(&s.master_key, &secret)?)?;
    channels::client(s, &host, &cert, &token, json!({"op":"studio","request":a})).await
}
async fn local_team(s: &AppState, id: &str) -> Result<bool> {
    Ok(sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM cowork_threads t WHERE t.id=? AND t.type='team' AND NOT EXISTS(SELECT 1 FROM channel_links WHERE team=t.id))").bind(id).fetch_one(s.db.pool()).await?)
}
pub async fn roster(s: &AppState, codes: &[String]) -> Result<Value> {
    let mut result = vec![];
    for row in sqlx::query("SELECT id,code,name,avatar FROM cowork_assistants WHERE is_active=1")
        .fetch_all(s.db.pool())
        .await?
    {
        let code: String = row.get("code");
        if codes.contains(&code) {
            result.push(json!({"id":row.get::<String,_>("id"),"code":code,"name":row.get::<String,_>("name"),"avatar":row.get::<Option<String>,_>("avatar")}));
        }
    }
    Ok(json!(result))
}
async fn team_codes(s: &AppState, id: &str) -> Result<Vec<String>> {
    let text: Option<String> = sqlx::query_scalar("SELECT roster FROM channel_roster WHERE team=?")
        .bind(id)
        .fetch_optional(s.db.pool())
        .await?;
    Ok(serde_json::from_str(text.as_deref().unwrap_or("[]"))?)
}
pub fn turn<'a>(
    s: &'a AppState,
    team: &'a str,
    name: &'a str,
    a: &'a Value,
    guest_write: Option<bool>,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value>> + Send + 'a>> {
    Box::pin(async move {
        ensure!(local_team(s, team).await?, "Unavailable channel");
        let codes = team_codes(s, team).await?;
        let code = field(a, "code");
        let prompt = field(a, "text").trim();
        ensure!(
            !prompt.is_empty() && prompt.len() <= 500000,
            "Invalid prompt"
        );
        ensure!(
            codes.iter().any(|v| v == code) && roster(s, &[code.to_owned()]).await?[0].is_object(),
            "Choose an active assistant from this team"
        );
        ensure!(
            !s.active_runs.lock().await.contains_key(team),
            "A teammate is already running"
        );
        let mut tx = s.db.pool().begin().await?;
        channels::insert(
            &mut tx,
            team,
            &json!({"id":new_uuid_v7(),"kind":"user","name":name,"text":prompt,"reply":a["reply"]}),
            Some(name),
        )
        .await?;
        tx.commit().await?;
        let others = a["others"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|x| *x != code && codes.iter().any(|c| c == *x))
            .take(23)
            .map(String::from)
            .collect();
        // No path, approval, credentials, model or system prompt is accepted from a guest.
        let req = AgentRunReq {
            from_guest: guest_write.is_some(),
            assistant_code: Some(code.to_owned()),
            team_assistants: Some(others),
            prompt: Some(prompt.into()),
            provider_id: None,
            mode: Some("agent".into()),
            permission_mode: Some(if guest_write == Some(false) {
                "deny-readonly".into()
            } else {
                "ask".into()
            }),
            thinking_level: None,
            workspace_path: None,
            reply_to_id: None,
        };
        ensure!(
            crate::start_agent_run(s, team, req, false)
                .await
                .map_err(|_| anyhow::anyhow!(
                    "Message posted. Check the host provider and workspace."
                ))?,
            "Message posted. A teammate is already running."
        );
        Ok(json!({"started":true}))
    })
}
async fn container(
    tx: &mut sqlx::SqliteConnection,
    id: &str,
    title: &str,
    audio: bool,
) -> Result<()> {
    sqlx::query("INSERT INTO cowork_teams(id,name,owner_id,created_at,updated_at,studio_only,audio_enabled) SELECT ?,?,id,datetime('now'),datetime('now'),1,? FROM users ORDER BY is_admin DESC,created_at LIMIT 1")
 .bind(id).bind(title).bind(audio).execute(tx).await?;
    Ok(())
}
async fn general(s: &AppState) -> Result<String> {
    let find = "SELECT id FROM studio_rooms WHERE kind='GENERAL'";
    if let Some(id) = sqlx::query_scalar(find).fetch_optional(s.db.pool()).await? {
        return Ok(id);
    }
    let id = new_uuid_v7();
    let mut tx = s.db.pool().begin().await?;
    container(&mut tx, &id, "General", true).await?;
    if sqlx::query("INSERT OR IGNORE INTO studio_rooms(id,name,kind,owner,access,state) VALUES(?,'General','GENERAL','owner','OPEN',?)").bind(&id).bind(initial("owner").to_string()).execute(&mut *tx).await?.rows_affected()==0{
 tx.rollback().await?;
 return Ok(sqlx::query_scalar(find).fetch_one(s.db.pool()).await?)
 }
    tx.commit().await?;
    Ok(id)
}
fn initial(owner: &str) -> Value {
    json!({"members":{(owner):"OWNER"},"invites":{},"desks":{},"cinema":{},"ports":{},"muted":{},"stage":"","game":"","dj":""})
}
fn password(a: &Value) -> Result<Option<String>> {
    if a["access"] != "PASSWORD" {
        return Ok(None);
    }
    let p = field(a, "password");
    ensure!(
        (4..=128).contains(&p.len()),
        "Use a password of 4-128 characters"
    );
    Ok(Some(
        crate::hash_password(p).map_err(|_| anyhow::anyhow!("Password setup failed"))?,
    ))
}
fn title(a: &Value) -> Result<&str> {
    let name = field(a, "name").trim();
    ensure!(
        !name.is_empty() && name.chars().count() <= 100,
        "Enter a room name (up to 100 characters)"
    );
    Ok(name)
}
fn access(a: &Value) -> Result<&str> {
    let key = field(a, "access");
    ensure!(
        matches!(key, "OPEN" | "PASSWORD" | "INVITE_ONLY"),
        "Unknown visibility"
    );
    Ok(key)
}
/// Preferred assistant order for General room default seating:
/// VCORE AI, Coder, Microsoft productivity (Word, Excel, PPT), then high-utility specialists.
const GENERAL_PREFERRED_ASSISTANTS: &[&str] = &[
    "vcore-ai",
    "coder",
    "word-creator",
    "excel-creator",
    "ppt-creator",
    "dashboard-creator",
    "planning-with-files",
    "ui-ux-pro-max",
    "vcore-butler",
    "cowork",
    "beautiful-mermaid",
    "financial-model-creator",
];

/// Fill General room default desks: Slot 1 ("0") = user ("owner"),
/// remaining empty slots = curated core + Microsoft productivity assistants first,
/// then any other active assistants ordered by sort_order, name.
async fn fill_general_seats(db: &sqlx::SqlitePool, desks: &mut Value, capacity: usize) {
    if !desks.is_object() {
        *desks = json!({});
    }
    let owner_seated = desks
        .as_object()
        .is_some_and(|m| m.values().any(|v| v == "owner"));
    if !owner_seated && desks["0"].is_null() {
        desks["0"] = json!("owner");
    }
    let mut rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, code FROM cowork_assistants WHERE is_active=1 ORDER BY sort_order ASC, name ASC",
    )
    .fetch_all(db)
    .await
    .unwrap_or_default();
    rows.sort_by_key(|(_, code)| {
        GENERAL_PREFERRED_ASSISTANTS
            .iter()
            .position(|p| p.eq_ignore_ascii_case(code))
            .unwrap_or(GENERAL_PREFERRED_ASSISTANTS.len())
    });
    for (aid, _) in rows {
        let key = format!("a:{aid}");
        let already = desks
            .as_object()
            .is_some_and(|m| m.values().any(|v| v == &key));
        if already {
            continue;
        }
        if let Some(i) = (0..capacity).find(|i| desks[i.to_string()].is_null()) {
            desks[i.to_string()] = json!(key);
        } else {
            break;
        }
    }
}

async fn layout(s: &AppState, ids: &Value, public: bool) -> Result<(Value, Value, usize)> {
    let mut scenes = vec![];
    let mut desks = json!({});
    let mut count = 0;
    let mut floors = 0;
    let mut keys = ids.as_array().cloned().unwrap_or_default();
    if public && keys.is_empty() {
        if let Some(id)=sqlx::query_scalar::<_,String>("SELECT id FROM agent_working_areas WHERE type='GENERAL' ORDER BY is_default DESC,created_at LIMIT 1").fetch_optional(s.db.pool()).await?{keys.push(json!(id))}
    }
    ensure!(keys.len() <= 10, "Use at most ten floors");
    for key in keys {
        let id = key.as_str().context("Invalid template")?;
        let raw: String =
            sqlx::query_scalar("SELECT scene_json FROM agent_working_areas WHERE id=? AND type=?")
                .bind(id)
                .bind(if public { "GENERAL" } else { "PRIVATE" })
                .fetch_optional(s.db.pool())
                .await?
                .context("Incompatible working area")?;
        let root: Value = serde_json::from_str(&raw)?;
        for slot in sqlx::query("SELECT slot_index,assistant_id,user_id,agent_id FROM agent_working_area_slots WHERE working_area_id=? AND room_id IS NULL").bind(id).fetch_all(s.db.pool()).await?{
    let n:i64=slot.get(0);
    let key=(count as i64+n).to_string();
    if let Some(v)=slot.get::<Option<String>,_>(1){desks[key]=json!(format!("a:{v}"))}
    else if slot.get::<Option<String>,_>(2).is_some(){desks[key]=json!("owner")}
    else if let Some(v)=slot.get::<Option<String>,_>(3){desks[key]=json!(format!("g:{v}"))}
   }
        for level in
            std::iter::once(&root).chain(root["upperFloors"].as_array().into_iter().flatten())
        {
            floors += 1;
            count += level["agentSlots"]
                .as_array()
                .context("Invalid area")?
                .len();
        }
        scenes.push(root)
    }
    ensure!(floors <= 10, "Use at most ten floors");
    let capacity = if floors == 0 { 10 } else { count };
    if public {
        fill_general_seats(s.db.pool(), &mut desks, capacity).await;
    }
    Ok((json!(scenes), desks, capacity))
}
async fn create(s: &AppState, a: &Value, local: bool, me: &str) -> Result<Value> {
    let source = field(a, "source");
    let team = !source.is_empty() && local_team(s, source).await?;
    ensure!(
        local || source.is_empty(),
        "Only the owner can attach a channel"
    );
    let id = if team { source.into() } else { new_uuid_v7() };
    let name = title(a)?;
    let mut state = initial(me);
    state["layoutKey"] = json!(new_uuid_v7());
    let ids = if local { a["areas"].clone() } else { json!([]) };
    let (scenes, seats, n) = layout(s, &ids, false).await?;
    let start_with_seats = team || a["startWithSeats"].as_bool().unwrap_or(true);
    state["desks"] = if start_with_seats { seats.clone() } else { json!({}) };
    state["defaults"] = seats;
    state["capacity"] = json!(n);
    state["areas"] = ids;
    let mut tx = s.db.pool().begin().await?;
    if !team {
        if !source.is_empty() {
            ensure!(sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM cowork_threads WHERE id=? AND type IN ('ai','space'))").bind(source).fetch_one(&mut *tx).await?,"Unsupported thread")
        }
        container(&mut tx, &id, name, a["audio"] == true).await?
    }
    sqlx::query("INSERT INTO studio_rooms(id,kind,owner,name,source,access,password,layout,state) VALUES(?,?,?,?,?,?,?,?,?)")
 .bind(&id).bind(if team{"TEAM"}else{"NORMAL"}).bind(me).bind(name).bind((!source.is_empty()).then_some(source))
 .bind(if team{"INVITE_ONLY"}else{access(a)?}).bind(if team{None}else{password(a)?}).bind(scenes.to_string()).bind(state.to_string()).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(json!({"id":id}))
}

fn remove(state: &mut Value, key: &str, target: &str) {
    if let Some(items) = state[key].as_object_mut() {
        items.remove(target);
    }
}
fn unseat(state: &mut Value, key: &str, target: &str) {
    if let Some(items) = state[key].as_object_mut() {
        items.retain(|_, v| v != target)
    }
}
fn seat(
    state: &mut Value,
    key: &str,
    target: &str,
    index: usize,
    n: usize,
    force: bool,
) -> Result<()> {
    ensure!(index < n, "Invalid seat");
    let slot = index.to_string();
    ensure!(
        force || state[key][&slot].is_null() || state[key][&slot] == target,
        "Seat occupied"
    );
    if !target.is_empty() {
        unseat(state, key, target);
        state[key][slot] = json!(target)
    } else {
        remove(state, key, &slot)
    }
    Ok(())
}
fn auto(state: &mut Value, keys: Vec<String>) {
    let cap = state["capacity"].as_u64().unwrap_or(10);
    for id in keys {
        if state["desks"]
            .as_object()
            .is_some_and(|obj| obj.values().any(|v| v == &id))
        {
            continue;
        }
        if let Some(i) = (0..cap).find(|i| state["desks"][i.to_string()].is_null()) {
            state["desks"][i.to_string()] = json!(id)
        }
    }
}
// Room `@mention` parity (DPCORE `cowork-room-echo`): routes the mention to the
// caller's active private `ai` thread (full workspace & tools), runs the real
// AgentRunner (publishing to `active_speakers` so the assistant walks to its
// workstation desk), and echoes the final assistant reply back into the room.
async fn ask(s: &AppState, room: &str, me: &str, name: &str, a: &Value, state: &Value) -> Result<Value> {
    let raw_bot = field(a, "code");
    let (bot, key): (String, String) = if let Some(k) = raw_bot.strip_prefix("a:") {
        (raw_bot.to_string(), k.to_string())
    } else if !raw_bot.is_empty() {
        let id: String = sqlx::query_scalar(
            "SELECT id FROM cowork_assistants WHERE code=? AND is_active=1 LIMIT 1",
        )
        .bind(raw_bot)
        .fetch_optional(s.db.pool())
        .await?
        .context("Assistant not found")?;
        (format!("a:{id}"), id)
    } else {
        anyhow::bail!("Not an assistant");
    };
    ensure!(
        state["desks"]
            .as_object()
            .context("No seats")?
            .values()
            .any(|v| v == &bot),
        "This assistant has no seat"
    );
    let (title, asst_code, asst_owner, is_official, is_shared): (String, String, Option<String>, i64, i64) = sqlx::query_as(
        "SELECT name,code,owner_id,is_official,is_shared FROM cowork_assistants WHERE id=? AND is_active=1",
    )
    .bind(&key)
    .fetch_one(s.db.pool())
    .await?;
    let can_chat = is_official != 0
        || is_shared != 0
        || asst_owner.as_deref().is_none()
        || asst_owner.as_deref() == Some(me);
    ensure!(can_chat, "You do not have access to chat with this assistant");
    let body = field(a, "text").trim();
    ensure!(!body.is_empty() && body.len() <= 16000, "Invalid message");

    let db = s.db.pool();
    let now = Utc::now().to_rfc3339();
    // 1. Show the user's @mention prompt in the room privately to this caller
    //    (DPCORE parity: `visibleToUserId = caller`), unless this is a secondary
    //    target of a multi-`@mention` message that already posted it.
    let skip_post = a["skipPost"].as_bool().unwrap_or(false);
    if !skip_post {
        sqlx::query("INSERT INTO studio_posts(room,author,body,sent,visible_to) VALUES(?,?,?,?,?)")
            .bind(room)
            .bind(name)
            .bind(body)
            .bind(&now)
            .bind(me)
            .execute(db)
            .await?;
    }

    // 2. Resolve the DEDICATED room thread for `(caller, room, assistant)`.
    //    Strictly separated from personal DM / latest `ai` chats AND isolated
    //    per user so User A and User B never share a General Room workspace
    //    (Team channels are the shared surface).
    let thread_owner_id: String = match sqlx::query_scalar::<_, String>("SELECT id FROM users WHERE id=? LIMIT 1")
        .bind(me)
        .fetch_optional(db)
        .await?
    {
        Some(uid) => uid,
        None => sqlx::query_scalar("SELECT id FROM users ORDER BY created_at LIMIT 1")
            .fetch_one(db)
            .await?,
    };
    let existing_room_tid: Option<(String,)> = sqlx::query_as(
        "SELECT id FROM cowork_threads \
         WHERE type='ai' \
           AND json_extract(settings_json, '$.roomThreadFor')=? \
           AND json_extract(settings_json, '$.assistantCode')=? \
           AND (json_extract(settings_json, '$.roomThreadOwner')=? \
                OR (json_extract(settings_json, '$.roomThreadOwner') IS NULL AND owner_id=?)) \
         ORDER BY updated_at DESC, rowid DESC LIMIT 1",
    )
    .bind(room)
    .bind(&asst_code)
    .bind(me)
    .bind(&thread_owner_id)
    .fetch_optional(db)
    .await?;
    let tid = match existing_room_tid {
        Some((id,)) => id,
        None => {
            let new_id = new_uuid_v7();
            let room_title: Option<String> =
                sqlx::query_scalar("SELECT name FROM studio_rooms WHERE id=?")
                    .bind(room)
                    .fetch_optional(db)
                    .await?;
            let thread_title = match room_title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(rn) => format!("{rn} · {title}"),
                None => format!("Room · {title}"),
            };
            let settings_str = json!({
                "assistantCode": asst_code,
                "roomThreadFor": room,
                "roomThreadOwner": me,
            })
            .to_string();
            sqlx::query(
                "INSERT INTO cowork_threads (id, type, title, owner_id, workspace_type, settings_json, created_at, updated_at) \
                 VALUES (?, 'ai', ?, ?, 'private', ?, ?, ?)",
            )
            .bind(&new_id)
            .bind(&thread_title)
            .bind(&thread_owner_id)
            .bind(&settings_str)
            .bind(&now)
            .bind(&now)
            .execute(db)
            .await?;
            new_id
        }
    };

    // 3. Persist the user turn in the private thread with roomEcho metadata.
    let user_msg_id = new_uuid_v7();
    let echo_meta = json!({ "roomEcho": { "roomId": room } }).to_string();
    let msg_at = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO cowork_messages (id, thread_id, sender_type, sender_name, content, metadata_json, status, created_at) \
         VALUES (?, ?, 'user', ?, ?, ?, 'sent', ?)",
    )
    .bind(&user_msg_id)
    .bind(&tid)
    .bind(name)
    .bind(body)
    .bind(&echo_meta)
    .bind(&msg_at)
    .execute(db)
    .await?;
    let _ = sqlx::query("UPDATE cowork_threads SET last_message_at=?, updated_at=? WHERE id=?")
        .bind(&msg_at)
        .bind(&msg_at)
        .bind(&tid)
        .execute(db)
        .await;

    // 4. Start the real AgentRunner on that thread (full workspace + tools +
    //    active_speakers desk rush).
    let mode = match field(a, "mode") {
        "plan" => Some("plan".to_string()),
        "ask" => Some("ask".to_string()),
        "agent" => Some("agent".to_string()),
        _ => None,
    };
    let perm_mode = match field(a, "permissionMode") {
        "auto" => Some("auto".to_string()),
        "allow" => Some("allow".to_string()),
        "deny-readonly" => Some("deny-readonly".to_string()),
        "ask" => Some("ask".to_string()),
        _ => None,
    };
    let started = crate::start_room_echo_run(s, &tid, &asst_code, body, mode, perm_mode)
        .await
        .map_err(|e| anyhow::anyhow!(e.1))?;
    if !started {
        sqlx::query("INSERT INTO studio_posts(room,author,body,sent,visible_to) VALUES(?,?,?,?,?)")
            .bind(room)
            .bind(&title)
            .bind("Busy with another task right now. Try again shortly.")
            .bind(Utc::now().to_rfc3339())
            .bind(me)
            .execute(db)
            .await?;
        return Ok(json!({"started": false, "threadId": tid}));
    }

    // 5. Watch for the run to finish and echo the final assistant reply back
    //    into the room's `studio_posts` feed privately to this caller.
    let s = s.clone();
    let id = room.to_string();
    let viewer = me.to_string();
    let tid_watch = tid.clone();
    let after_ts = msg_at;
    let bot_name = title;
    tokio::spawn(async move {
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(300);
        // Brief initial yield so the spawned run registers in active_runs.
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        loop {
            if !s.active_runs.lock().await.contains_key(&tid_watch) {
                break;
            }
            if tokio::time::Instant::now() >= deadline {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        let reply: Option<(String,)> = sqlx::query_as(
            "SELECT content FROM cowork_transcript \
             WHERE thread_id=? AND sender_type='assistant' AND deleted_at IS NULL \
               AND status='sent' AND created_at>=? \
             ORDER BY created_at DESC, rowid DESC LIMIT 1",
        )
        .bind(&tid_watch)
        .bind(&after_ts)
        .fetch_optional(s.db.pool())
        .await
        .ok()
        .flatten();
        let text = reply
            .map(|(c,)| c.trim().to_string())
            .filter(|c| !c.is_empty())
            .unwrap_or_else(|| "Could not reply. Check the host model settings.".to_string());
        let _ = sqlx::query("INSERT INTO studio_posts(room,author,body,sent,visible_to) VALUES(?,?,?,?,?)")
            .bind(&id)
            .bind(&bot_name)
            .bind(&text)
            .bind(Utc::now().to_rfc3339())
            .bind(&viewer)
            .execute(s.db.pool())
            .await;
    });
    Ok(json!({"started": true, "threadId": tid}))
}
// Automatic arrival/seat changes can race other arrivals. Retry only these
// idempotent snapshots. Never replay an explicit edit or a message.
#[derive(Debug)]
struct Stale;
impl std::fmt::Display for Stale {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Room changed. Try again.")
    }
}
impl std::error::Error for Stale {}
/// Avatars' broadcastable pose animations (`AnimationName` in pixel-avatar.ts):
/// emotes, floor sit, carry, rest poses and jumps. The room only forwards a
/// name from this list; anything else becomes the empty pose.
const POSE_ANIMS: &[&str] = &[
    "wave", "point", "talk", "celebrate", "operate", "thinking", "alert", "error", "offline",
    "working", "sleeping", "rushing_down", "rushing_up", "rushing_left", "rushing_right",
    "sit_down", "sit_up", "sit_left", "sit_right", "carry", "carry_down", "carry_up",
    "carry_left", "carry_right", "jump_down", "jump_up", "jump_left", "jump_right",
];
fn pose_name(raw: &str) -> &'static str {
    POSE_ANIMS.iter().copied().find(|name| *name == raw).unwrap_or("")
}
pub async fn handle(
    s: &AppState,
    link: Option<&str>,
    me: &str,
    name: &str,
    a: &Value,
) -> Result<Value> {
    let mut retries = if a["cmd"] == "view" { 3 } else { 0 };
    loop {
        match attempt(s, link, me, name, a).await {
            Err(e) if retries > 0 && e.is::<Stale>() => retries -= 1,
            other => return other,
        }
    }
}
async fn attempt(
    s: &AppState,
    link: Option<&str>,
    me: &str,
    name: &str,
    a: &Value,
) -> Result<Value> {
    let db = s.db.pool();
    let local = link.is_none();
    let cmd = field(a, "cmd");
    let id = field(a, "room");
    if cmd == "create" {
        return create(s, a, local, me).await;
    }
    if cmd == "list" {
        general(s).await?;
    }
    let mut result = vec![];
    let now = Utc::now().timestamp();
    let rows=sqlx::query("SELECT r.id,r.name,kind,owner,access,source,archived,revision,state,t.audio_enabled,(SELECT COUNT(*) FROM studio_presence WHERE room=r.id AND seen>?) online FROM studio_rooms r JOIN cowork_teams t ON t.id=r.id WHERE ? OR r.id=? ORDER BY r.kind,r.rowid DESC")
 .bind(now-12).bind(cmd=="list").bind(id).fetch_all(db).await?;
    for r in rows {
        let id: String = r.get("id");
        let kind: String = r.get("kind");
        let team = kind == "TEAM";
        let general = kind == "GENERAL";
        if team && !local && link != Some(&id) {
            continue;
        }
        let owner: String = r.get("owner");
        let mut st: Value = serde_json::from_str(r.get("state"))?;
        let admin = owner == me || local && !team;
        let manage = admin || st["members"][me] == "CO_HOST";
        let member = manage || general || team || !st["members"][me].is_null();
        let invited = st["invites"][me] == true;
        let mut access_type: String = r.get("access");
        let mut archived: bool = r.get("archived");
        if (!member && !invited && access_type == "INVITE_ONLY") || (archived && !admin) {
            continue;
        }
        let mut audio: bool = r.get("audio_enabled");
        let mut room_name: String = r.get("name");
        let mut rev: i64 = r.get("revision");
        if cmd == "list" {
            let owner_row: Option<(String, Option<String>, Option<String>)> = if owner == "owner" {
                sqlx::query_as(
                    "SELECT username, display_name, avatar_url FROM users ORDER BY is_admin DESC, password_hash IS NOT NULL DESC, created_at LIMIT 1",
                )
                .fetch_optional(db)
                .await
                .unwrap_or(None)
            } else {
                sqlx::query_as(
                    "SELECT username, display_name, avatar_url FROM users WHERE id=? OR username=? LIMIT 1",
                )
                .bind(&owner)
                .bind(&owner)
                .fetch_optional(db)
                .await
                .unwrap_or(None)
            };
            let (owner_name, owner_avatar_url) = match owner_row {
                Some((uname, dname, av)) => {
                    let name = dname
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or(uname);
                    let avatar = av.filter(|s| !s.trim().is_empty());
                    (name, avatar)
                }
                None => (String::new(), None),
            };
            result.push(json!({"id":id,"name":room_name,"kind":kind,"source":if local||team{r.get::<Option<String>,_>("source")}else{None},"access":access_type,"joined":member,"invited":invited,"archived":archived,"admin":admin,"manage":manage,"audio":audio,"online":r.get::<i64,_>("online"),"ownerName":owner_name,"ownerAvatarUrl":owner_avatar_url}));
            continue;
        }
        ensure!(
            !archived || matches!(cmd, "restore" | "delete"),
            "Room archived"
        );
        ensure!(
            member || cmd == "join" || cmd == "decline" && invited,
            "Join the room first"
        );
        if cmd == "arcade" {
            return crate::arcade::handle(s, &id, me, local, a).await;
        }
        if cmd == "media" {
            let m = &a["media"];
            return match field(m, "op") {
                // Room chat attachments ("room files"): plain files shared in
                // the chat, stored on the host like music so guests reach them
                // through the same relay. Not gated on the audio switch.
                "asset" => crate::team_media::handle(s, &id, me, m).await,
                "voice" => {
                    ensure!(audio, "Audio disabled");
                    channels::voice(s, &id, me, m).await
                }
                "music" => {
                    ensure!(audio, "Audio disabled");
                    ensure!(
                        manage
                            || field(&st, "dj").is_empty()
                            || st["dj"] == me
                            || crate::music_session::public(field(m, "cmd")),
                        "Only the DJ can control playback"
                    );
                    crate::team_media::handle(s, &id, me, m).await
                }
                _ => bail!("Invalid media type"),
            };
        }
        if cmd == "exit" {
            sqlx::query("DELETE FROM studio_presence WHERE room=? AND member=?")
                .bind(&id)
                .bind(me)
                .execute(db)
                .await?;
            return Ok(json!({}));
        }
        if cmd == "bindThread" {
            ensure!(!team && owner == "owner", "Not available for this room");
            let assistant_id = field(a, "assistantId").trim();
            let thread_id = field(a, "threadId").trim();
            ensure!(!assistant_id.is_empty() && !thread_id.is_empty(), "Missing thread binding");
            let valid: Option<(String,)> = sqlx::query_as(
                "SELECT id FROM cowork_threads WHERE id=? AND type='ai'",
            )
            .bind(thread_id)
            .fetch_optional(db)
            .await?;
            ensure!(valid.is_some(), "Thread not found");
            if !st["activeAssistantThreads"].is_object() {
                st["activeAssistantThreads"] = json!({});
            }
            st["activeAssistantThreads"][assistant_id] = json!(thread_id);
            sqlx::query("UPDATE studio_rooms SET state=?, revision=revision+1 WHERE id=?")
                .bind(st.to_string())
                .bind(&id)
                .execute(db)
                .await?;
            return Ok(json!({"ok": true}));
        }
        if cmd == "ask" {
            ensure!(
                !team && owner == "owner",
                "Use the Team channel for owner tools"
            );
            return ask(s, &id, me, name, a, &st).await;
        }
        if cmd == "chat" {
            let message = field(a, "text").trim();
            ensure!(
                !message.is_empty() && message.len() <= 16000,
                "Invalid message"
            );
            if team {
                let mut tx = db.begin().await?;
                channels::insert(
                    &mut tx,
                    &id,
                    &json!({"id":new_uuid_v7(),"name":name,"kind":"user","text":message}),
                    Some(name),
                )
                .await?;
                tx.commit().await?;
            } else {
                sqlx::query("INSERT INTO studio_posts(room,author,body,sent,visible_to) VALUES(?,?,?,?,NULL)")
                    .bind(&id)
                    .bind(name)
                    .bind(message)
                    .bind(Utc::now().to_rfc3339())
                    .execute(db)
                    .await?;
            }
            return Ok(json!({}));
        }
        if cmd == "clear" {
            // `/clear` in the room's "chat to everyone" feed: drop this room's
            // own posts. Owner only - a CO_HOST (manage) may moderate the room
            // but not wipe its history; the General office's admin runs it.
            ensure!(!team, "Clear the team channel from its own chat");
            ensure!(
                admin,
                "Only the room owner or the General office admin can clear this chat"
            );
            let deleted = sqlx::query("DELETE FROM studio_posts WHERE room=?")
                .bind(&id)
                .execute(db)
                .await?
                .rows_affected();
            return Ok(json!({"ok": true, "deleted": deleted}));
        }
        let mut users =
            json!({"owner":channels::display_name(s).await.map_err(|e|anyhow::anyhow!(e.1))?});
        for (key,value) in sqlx::query_as::<_,(String,String)>("SELECT m.id,m.name FROM channel_members m LEFT JOIN channel_shares c ON c.team=m.team WHERE joined IS NOT NULL AND COALESCE(c.agent_only,0)=0 AND (?=0 OR m.team=?)").bind(team).bind(&id).fetch_all(db).await?{
   users[key]=json!(value);
  }
        if team || general {
            for key in ["cinema", "ports", "desks"] {
                st[key].as_object_mut().unwrap().retain(|_, v| {
                    v.as_str()
                        .is_some_and(|key| key.contains(':') || users[key].is_string())
                });
            }
            for key in ["game", "stage", "dj"] {
                if !users[field(&st, key)].is_string() {
                    st[key] = json!("")
                }
            }
            if let Some(map) = st["members"].as_object_mut() {
                map.retain(|k, _| users[k].is_string());
                for key in users.as_object().unwrap().keys() {
                    map.entry(key).or_insert(json!("MEMBER"));
                }
            }
        }
        let target = field(a, "target");
        let valid = st["members"][target].is_string() && users[target].is_string();
        let mut pass: Option<String> = None;
        let mut scenes = None;
        let mut changed = false;
        let needs_layout = general && st["capacity"].is_null() && matches!(cmd, "view" | "layout");
        let mut assistants = vec![];
        let mut palettes = json!({});
        if general && st["generalFullSeeded"] != true && !needs_layout {
            let cap = st["capacity"].as_u64().unwrap_or(10) as usize;
            let mut defs = json!({"0": "owner"});
            fill_general_seats(db, &mut defs, cap).await;
            st["defaults"] = defs;
            fill_general_seats(db, &mut st["desks"], cap).await;
            st["generalFullSeeded"] = json!(true);
            changed = true;
        }
        if team {
            let codes = team_codes(s, &id).await?;
            let meta = roster(s, &codes).await?;
            for (index, code) in codes.iter().enumerate() {
                if let Some(v) = meta.as_array().unwrap().iter().find(|v| v["code"] == *code) {
                    let k = format!("a:{}:{index}", field(v, "id"));
                    users[&k] = v["name"].clone();
                    assistants.push(json!({"id":k,"name":v["name"],"code":code}));
                }
            }
        } else if local
            || st["desks"].as_object().is_some_and(|map| {
                map.values()
                    .any(|v| v.as_str().is_some_and(|k| k.starts_with("a:")))
            })
        {
            for (k, code, v, asst_owner, is_official, is_shared) in sqlx::query_as::<_, (String, String, String, Option<String>, i64, i64)>(
                "SELECT id,code,name,owner_id,is_official,is_shared FROM cowork_assistants WHERE is_active=1",
            )
            .fetch_all(db)
            .await?
            {
                let key = format!("a:{k}");
                let seated = st["desks"].as_object().unwrap().values().any(|v| v == &key);
                // Seated assistants always stay visible in the room ("furniture"),
                // while `canChat` controls whether this viewer may @mention or chat
                // with them (DPCORE `seatedAssistants` parity).
                let can_chat = owner == "owner"
                    && (is_official != 0
                        || is_shared != 0
                        || asst_owner.as_deref().is_none()
                        || asst_owner.as_deref() == Some(me));
                if seated {
                    assistants.push(json!({"name":v,"code":code,"id":key,"canChat":can_chat}))
                }
                if local || seated {
                    users[key] = json!(v)
                }
            }
        }
        if cmd == "view" {
            for (k,raw) in sqlx::query_as::<_,(String,String)>("SELECT c.id,a.palette_json FROM cowork_assistants c JOIN agent_avatars a ON a.id=c.agent_avatar_id").fetch_all(db).await?{
     let key=format!("a:{k}");
     for entry in users.as_object().unwrap().keys().filter(|x|*x==&key||x.starts_with(&(key.clone()+":"))){
       palettes[entry]=serde_json::from_str(&raw).unwrap_or(Value::Null)
     }
   }
        }
        if cmd == "layout" || needs_layout {
            ensure!(cmd != "layout" || admin && local, "Host only");
            let ids = if cmd == "layout" {
                a["areas"].clone()
            } else {
                json!([])
            };
            let (scene, mut seats, n) = layout(s, &ids, general).await?;
            if team {
                seats = json!({});
                st["roster"] = Value::Null
            }
            st["capacity"] = json!(n);
            st["areas"] = ids;
            let previous = st["defaults"].clone();
            st["defaults"] = seats.clone();
            if needs_layout && cmd != "layout" {
                // Updating the General template must keep manually seated people.
                for (k, v) in st["desks"].as_object().unwrap() {
                    if v != &previous[k] && k.parse::<usize>().is_ok_and(|index| index < n) {
                        seats[k] = v.clone();
                    }
                }
            }
            st["desks"] = seats;
            st["layoutKey"] = json!(new_uuid_v7());
            scenes = Some(scene.to_string());
            changed = true;
        }
        let mut auto_keys: Vec<String> =
            st["members"].as_object().unwrap().keys().cloned().collect();
        auto_keys.sort();
        auto_keys.extend(assistants.iter().map(|v| field(v, "id").to_owned()));
        if team {
            let previous = st["desks"].clone();
            st["desks"]
                .as_object_mut()
                .unwrap()
                .retain(|_, v| auto_keys.contains(&v.as_str().unwrap_or("").to_owned()));
            if st["roster"] != json!(auto_keys) || matches!(cmd, "layout" | "reset") {
                st["roster"] = json!(auto_keys);
                auto(&mut st, auto_keys.clone());
                changed = true;
            }
            changed |= previous != st["desks"];
        }
        if cmd == "view" {
            // Desks are durable. Cinema seats and controller ports belong to live visitors.
            let present: std::collections::HashSet<String> =
                sqlx::query_scalar("SELECT member FROM studio_presence WHERE room=? AND seen>?")
                    .bind(&id)
                    .bind(now - 12)
                    .fetch_all(db)
                    .await?
                    .into_iter()
                    .chain([me.to_owned()])
                    .collect();
            if st["gameRequest"]["by"].as_str().is_some_and(|id| !present.contains(id)) {
                st["gameRequest"]=Value::Null;
                changed=true;
            }
            let cinema = field(&a["presence"], "tab") == "Cinema";
            for k in ["cinema", "ports"] {
                let slots = st[k].as_object_mut().context("Invalid seating")?;
                let before = slots.len();
                slots.retain(|_, v| {
                    v.as_str().is_some_and(|user| {
                        present.contains(user) && (user != me || k != "cinema" || cinema)
                    })
                });
                changed |= slots.len() != before;
            }
            if cinema && !st["cinema"].as_object().unwrap().values().any(|v| v == me) {
                if let Some(index) = (0..24).find(|i| st["cinema"][i.to_string()].is_null()) {
                    st["cinema"][index.to_string()] = json!(me);
                    changed = true;
                }
            }
            for key in ["stage", "game"] {
                if !field(&st, key).is_empty() && !present.contains(field(&st, key)) {
                    st[key] = json!("");
                    changed = true;
                }
            }
        }
        match cmd {
            "join" => {
                if !member && !invited && access_type == "PASSWORD" {
                    let hash: String =
                        sqlx::query_scalar("SELECT password FROM studio_rooms WHERE id=?")
                            .bind(&id)
                            .fetch_one(db)
                            .await?;
                    let p = field(a, "password").to_owned();
                    ensure!(
                        tokio::task::spawn_blocking(move || crate::verify_password(&p, &hash))
                            .await?,
                        "Incorrect password"
                    )
                }
                if !member {
                    st["members"][me] = json!("MEMBER");
                    remove(&mut st, "invites", me);
                    changed = true
                }
            }
            "invite" | "cancel" | "decline" => {
                ensure!(
                    !team && !general && (manage || cmd == "decline"),
                    "Only room managers can invite"
                );
                if cmd == "invite" {
                    ensure!(
                        users[target].is_string() && !target.contains(':') && !valid,
                        "Choose a user"
                    );
                    st["invites"][target] = json!(true)
                } else {
                    remove(
                        &mut st,
                        "invites",
                        if cmd == "decline" { me } else { target },
                    )
                }
            }
            "role" => {
                ensure!(admin && valid && target != owner, "Owner only");
                st["members"][target] = json!(if a["cohost"] == true {
                    "CO_HOST"
                } else {
                    "MEMBER"
                })
            }
            "kick" | "leave" => {
                let who = if cmd == "leave" { me } else { target };
                ensure!(
                    !team
                        && !general
                        && who != owner
                        && (who == me
                            || manage && valid && (admin || st["members"][who] != "CO_HOST")),
                    "Cannot remove this member"
                );
                remove(&mut st, "members", who);
                for key in ["desks", "cinema", "ports"] {
                    unseat(&mut st, key, who)
                }
                for key in ["dj", "stage", "game"] {
                    if st[key] == who {
                        st[key] = json!("")
                    }
                }
            }
            "rename" => {
                ensure!(manage && !general, "Manager only");
                room_name = title(a)?.into()
            }
            "access" => {
                ensure!(admin && !team && !general, "Owner only");
                access_type = access(a)?.into();
                pass = password(a)?
            }
            "audio" => {
                ensure!(manage && !team, "Change team audio from Team settings");
                audio = a["enabled"] == true
            }
            "delete" => {
                ensure!(admin && !general, "Owner only");
                let q = if team {
                    "DELETE FROM studio_rooms WHERE id=?"
                } else {
                    "DELETE FROM cowork_teams WHERE id=? AND studio_only=1"
                };
                sqlx::query(q).bind(id).execute(db).await?;
                return Ok(json!({}));
            }
            "archive" | "restore" => {
                // General may be hidden/deactivated (archived) by its admin, but
                // it is never deletable (delete still refuses GENERAL below).
                ensure!(admin, "Owner only");
                archived = cmd == "archive"
            }
            "auto" | "reset" => {
                ensure!(manage, "Manager only");
                if cmd == "reset" {
                    if general {
                        let cap = st["capacity"].as_u64().unwrap_or(10) as usize;
                        let mut defs = json!({"0": "owner"});
                        fill_general_seats(db, &mut defs, cap).await;
                        st["defaults"] = defs.clone();
                        st["desks"] = defs;
                    } else {
                        st["desks"] = st["defaults"].clone();
                    }
                }
                if team || cmd == "auto" {
                    auto(&mut st, auto_keys)
                }
            }
            "desks" | "cinema" | "ports" => {
                let desk = cmd == "desks";
                let n = if desk {
                    st["capacity"].as_u64().unwrap_or(10) as usize
                } else if cmd == "cinema" {
                    24
                } else {
                    8
                };
                let index = a["index"].as_u64().context("Missing seat")? as usize;
                let control = if cmd == "cinema" {
                    false
                } else if desk && general {
                    admin
                } else {
                    manage || cmd == "ports" && st["game"] == me
                };
                ensure!(
                    control
                        || !desk
                            && (target == me
                                || target.is_empty() && st[cmd][index.to_string()] == me),
                    "Cannot move another member"
                );
                ensure!(
                    target.is_empty()
                        || valid
                        || desk
                            && (local || team)
                            && target.starts_with("a:")
                            && users[target].is_string(),
                    "Choose a member"
                );
                if cmd == "ports" && control && !target.is_empty() {
                    ensure!(index < n, "Invalid port");
                    let slot = index.to_string();
                    let previous = st[cmd][&slot].clone();
                    // Only the host/local desktop can hold several local controllers (for same-PC multiplayer).
                    let local_multi = local
                        && target == me
                        && (st["game"] == me || field(&st, "game").is_empty())
                        && a["extra"] == true;
                    if !local_multi {
                        let old = (0..n).find(|i| st[cmd][i.to_string()] == target);
                        unseat(&mut st, cmd, target);
                        if let Some(old) = old {
                            if !previous.is_null() && previous != target {
                                st[cmd][old.to_string()] = previous;
                            }
                        }
                    }
                    st[cmd][slot] = json!(target);
                } else {
                    // The occupancy guard would otherwise reject a guest vacating their own seat.
                    let leaving_own = !desk && target.is_empty() && st[cmd][index.to_string()] == me;
                    seat(&mut st, cmd, target, index, n, control || leaving_own)?
                }
            }
            "gameRequest" => {
                if target.is_empty() {
                    ensure!(local || st["gameRequest"]["by"] == me, "Only the host or requester can dismiss this request");
                    st["gameRequest"] = Value::Null;
                } else {
                    ensure!(field(&st,"game").is_empty(), "The TV is busy");
                    ensure!(st["gameRequest"].is_null() || st["gameRequest"]["by"] == me, "Another request is pending");
                    let title=crate::arcade::title(s,target).await?;
                    st["gameRequest"]=json!({"id":target,"by":me,"title":title});
                }
            }
            "stage" | "game" | "dj" => {
                let stale=cmd=="game"&&target.is_empty()&&!sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM studio_presence WHERE room=? AND member=? AND seen>?)").bind(&id).bind(field(&st,"game")).bind(now-12).fetch_one(db).await?;
                ensure!(
                    manage
                        || stale
                        || cmd == "game"
                            && (st["game"] == me && target.is_empty()
                                || target == me && field(&st, "game").is_empty()),
                    "Manager only"
                );
                ensure!(target.is_empty() || valid, "Choose a member");
                if cmd == "game" {
                    if !target.is_empty() {
                        ensure!(local && target == me && s.config.read().await.mode != AppMode::Join && (field(&st,"game").is_empty() || st["game"] == me), "Start games on the host desktop");
                        st["gameRequest"]=Value::Null;
                        st["gameTitle"] = json!(field(a,"title").chars().filter(|c| !c.is_control()).take(120).collect::<String>());
                        st["gameCore"] = json!(field(a,"core").chars().take(48).collect::<String>());
                        st["gameSession"] = json!(new_uuid_v7());
                        if !(0..8).any(|i| st["ports"][i.to_string()] == me) {
                            if let Some(i) = (0..8).find(|i| st["ports"][i.to_string()].is_null()) {
                                st["ports"][i.to_string()] = json!(me);
                            }
                        }
                    } else {
                        st["gameSession"] = Value::Null;
                        st["gameTitle"] = Value::Null;
                        st["gameCore"] = Value::Null;
                    }
                }
                st[cmd] = json!(target)
            }
            "mute" => {
                ensure!(valid && (manage || st["game"] == me), "Game host only");
                if let Some(index) = a["index"].as_u64() {
                    ensure!(index < 8 && st["ports"][index.to_string()] == target, "Seat changed");
                    st["blocked"][index.to_string()] = json!(a["enabled"] == true);
                } else {
                    st["muted"][target] = json!(a["enabled"] == true)
                }
            }
            "view" | "layout" => {}
            _ => bail!("Unknown room action"),
        }
        if changed || !matches!(cmd, "view" | "join") {
            let mut tx = db.begin().await?;
            let count=sqlx::query("UPDATE studio_rooms SET state=?,layout=COALESCE(?,layout),revision=revision+1,name=?,access=?,password=CASE WHEN ? THEN ? ELSE password END,archived=? WHERE id=? AND revision=?")
    .bind(st.to_string()).bind(scenes).bind(&room_name).bind(&access_type).bind(cmd=="access").bind(pass).bind(archived).bind(&id).bind(rev).execute(&mut *tx).await?.rows_affected();
            ensure!(count == 1, Stale);
            if cmd == "audio" {
                sqlx::query("UPDATE cowork_teams SET audio_enabled=? WHERE id=?")
                    .bind(audio)
                    .bind(&id)
                    .execute(&mut *tx)
                    .await?;
            }
            tx.commit().await?;
            if matches!(cmd, "kick" | "leave") {
                let who = if cmd == "leave" { me } else { target };
                let _ = channels::voice(s, &id, who, &json!({"leave":true})).await;
                sqlx::query("DELETE FROM studio_presence WHERE room=? AND member=?")
                    .bind(&id)
                    .bind(who)
                    .execute(db)
                    .await?;
            }
            rev += 1;
        }
        if cmd != "view" {
            return Ok(json!({"id":id}));
        }
        let mut detail = a["presence"].clone();
        ensure!(
            detail.is_object() && detail.to_string().len() <= 16384,
            "Invalid presence"
        );
        let tab = match field(&detail, "tab") {
            "Cinema" => "Cinema",
            "Gaming Room" => "Gaming Room",
            _ => "Working Area",
        };
        // Which way the body faces (last walked direction). Drives the idle_* /
        // walk_* poses of everybody else's screen; anything unknown is front.
        let facing = match field(&detail, "facing") {
            "up" => "up",
            "left" => "left",
            "right" => "right",
            _ => "down",
        };
        // Pose override: an emote, a floor sit, a carry, a rest pose or a jump.
        // Anything outside the avatar animation catalogue is dropped.
        let pose = pose_name(field(&detail, "emote"));
        // Sub-tile position while walking (the scene moves in fractional tiles).
        // Rounded to 3 decimals so two desktops compare the same tuple.
        let coord = |v: &Value| -> Option<f64> {
            v.as_f64()
                .filter(|n| n.is_finite())
                .map(|n| (n.clamp(0.0, 4096.0) * 1000.0).round() / 1000.0)
        };
        detail = json!({"tab":tab,"sharing":detail["sharing"]==true,"floor":detail["floor"].as_u64(),
            "x":coord(&detail["x"]),"y":coord(&detail["y"]),"facing":facing,"emote":pose,"palette":detail["palette"].as_object()});
        sqlx::query("INSERT INTO studio_presence VALUES(?,?,?,?) ON CONFLICT(room,member) DO UPDATE SET seen=excluded.seen,detail=excluded.detail WHERE seen!=excluded.seen OR detail!=excluded.detail")
  .bind(&id).bind(me).bind(now).bind(detail.to_string()).execute(db).await?;
        let mut online = json!({});
        for (key, detail) in sqlx::query_as::<_, (String, String)>(
            "SELECT member,detail FROM studio_presence WHERE room=? AND seen>?",
        )
        .bind(&id)
        .bind(now - 12)
        .fetch_all(db)
        .await?
        {
            if !st["members"][&key].is_null() {
                online[key] = serde_json::from_str(&detail)?
            }
        }
        let version: i64 = if team {
            sqlx::query_scalar(
                "SELECT COALESCE(MAX(rowid),0) FROM cowork_transcript WHERE thread_id=? AND deleted_at IS NULL AND status='sent'",
            )
            .bind(&id)
            .fetch_one(db)
            .await?
        } else {
            sqlx::query_scalar(
                "SELECT COALESCE(MAX(rowid),0) FROM studio_posts WHERE room=? AND (visible_to IS NULL OR visible_to=?)",
            )
            .bind(&id)
            .bind(me)
            .fetch_one(db)
            .await?
        };
        let history = if a["lastPost"] == version {
            None
        } else {
            let mut items = if team {
                sqlx::query_as::<_, (String, String, String)>(
                    "SELECT sender_name,substr(content,1,16000),created_at FROM cowork_transcript WHERE thread_id=? AND deleted_at IS NULL AND sender_type IN ('assistant','user') AND status='sent' ORDER BY rowid DESC LIMIT 60",
                )
                .bind(&id)
                .fetch_all(db)
                .await?
            } else {
                sqlx::query_as::<_, (String, String, String)>(
                    "SELECT author,body,sent FROM studio_posts WHERE room=? AND (visible_to IS NULL OR visible_to=?) ORDER BY rowid DESC LIMIT 60",
                )
                .bind(&id)
                .bind(me)
                .fetch_all(db)
                .await?
            };
            items.reverse();
            Some(items)
        };
        if !manage {
            st["invites"] = json!({})
        }
        if !local {
            st["defaults"] = Value::Null;
            st["areas"] = Value::Null;
        }
        if !manage || team || general {
            users
                .as_object_mut()
                .unwrap()
                .retain(|k, _| st["members"][k].is_string() || k.starts_with("a:"))
        }
        let layout = if st["layoutKey"].is_string() && a["layoutKey"] == st["layoutKey"] {
            None
        } else {
            Some(
                sqlx::query_scalar::<_, String>("SELECT layout FROM studio_rooms WHERE id=?")
                    .bind(&id)
                    .fetch_one(db)
                    .await?,
            )
        };
        let key = if team {
            id.clone()
        } else {
            format!("studio:{id}")
        };
        let running = s.active_runs.lock().await.contains_key(&key);
        // Assistant codes/ids with a reply in flight (room `ask`, team speaker
        // loop, or a private cowork chat). Including all active speakers lets
        // seated assistants walk to their workstation whether mentioned in the
        // room or chatted privately.
        let busy: Vec<String> = {
            let map = s.active_speakers.lock().await;
            let mut list: Vec<String> = map.values().cloned().collect();
            if let Some(local) = map.get(&key) {
                if !list.contains(local) {
                    list.push(local.clone());
                }
            }
            list.sort();
            list.dedup();
            list
        };
        let room_thread_id: Option<String> = if team {
            Some(id.clone())
        } else {
            let caller_user_id: String = sqlx::query_scalar::<_, String>("SELECT id FROM users WHERE id=? LIMIT 1")
                .bind(me)
                .fetch_optional(db)
                .await?
                .unwrap_or_default();
            sqlx::query_scalar(
                "SELECT id FROM cowork_threads \
                 WHERE type='ai' AND json_extract(settings_json, '$.roomThreadFor')=? \
                   AND (json_extract(settings_json, '$.roomThreadOwner')=? \
                        OR (json_extract(settings_json, '$.roomThreadOwner') IS NULL AND owner_id=?)) \
                 ORDER BY updated_at DESC, rowid DESC LIMIT 1",
            )
            .bind(&id)
            .bind(me)
            .bind(&caller_user_id)
            .fetch_optional(db)
            .await?
        };
        return Ok(
            json!({"running":running,"busy":busy,"id":id,"kind":kind,"name":room_name,"state":st,"layout":layout,"revision":rev,"manage":manage,"admin":admin,"owner":owner,"me":me,"online":online,"users":users,"palettes":palettes,"lastPost":version,"posts":history,"assistants":assistants,"audio":audio,"access":access_type,"workspaceThreadId":room_thread_id}),
        );
    }
    ensure!(cmd == "list", "Room unavailable");
    Ok(json!({"rooms":result,"me":me}))
}
