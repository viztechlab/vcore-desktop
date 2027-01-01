use super::*;
use futures_util::TryStreamExt;

pub(super) async fn window(
    db: &mut sqlx::SqliteConnection,
    viewer: &str,
    thread: &str,
    size: Option<i64>,
    turns: u8,
) -> Result<(Vec<(String, i64)>, bool), AppError> {
    let mut rows = sqlx::query_as::<_, (String, i64, String)>(
        "SELECT m.id,r.revision,m.sender_type FROM cowork_messages m
 JOIN cowork_message_revisions r ON r.message=m.id
 LEFT JOIN cowork_message_hidden h ON h.message_id=m.id AND h.user_id=?1
 WHERE m.thread_id=?2 AND h.message_id IS NULL
 AND (m.deleted_at IS NULL OR m.deleted_at NOT LIKE 'undo:%')
 AND (m.visible_to_user_id IS NULL OR m.visible_to_user_id=?1)
 ORDER BY m.created_at DESC,m.rowid DESC",
    )
    .bind(viewer)
    .bind(thread)
    .fetch(db);
    let mut remaining = turns.min(10);
    let mut order = Vec::new();
    while let Some((id, rev, role)) = rows.try_next().await? {
        if remaining == 0 && size.is_some_and(|n| order.len() >= n as usize) {
            return Ok((order, true));
        }
        if role == "user" {
            remaining = remaining.saturating_sub(1);
        }
        order.push((id, rev));
    }
    Ok((order, false))
}

pub(super) fn summarize(rows: &mut [MessageDto]) {
    for row in rows {
        if row.status == "streaming" {
            continue;
        }
        let Some(calls) = row.tool_calls_json.as_mut().and_then(Value::as_array_mut) else {
            continue;
        };
        for (ordinal, call) in calls.iter_mut().enumerate() {
            if call["status"] == "running" || !call["id"].is_string() {
                continue;
            }
            let Some(result) = call.get_mut("result") else {
                continue;
            };
            let mut shortened = false;
            for key in ["", "stdout", "stderr", "output", "text", "content"] {
                let value = if key.is_empty() {
                    &mut *result
                } else {
                    let Some(v) = result.get_mut(key) else {
                        continue;
                    };
                    v
                };
                if let Some(text) = value
                    .as_str()
                    .filter(|s| s.len() > 4096 && !s.starts_with("data:"))
                {
                    *value = json!(format!("{}...", text.chars().take(400).collect::<String>()));
                    shortened = true;
                }
            }
            if shortened {
                call["detailRef"] = json!({"thread":row.thread_id,"message":row.id,"ordinal":ordinal,"id":call["id"]});
            }
        }
    }
}

#[derive(serde::Deserialize)]
pub(super) struct Request {
    query: Option<String>,
    target: Option<String>,
    ordinal: Option<u32>,
    id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Anchor {
    index: usize,
    message_id: String,
    created_at: String,
    question: String,
    answer: String,
    #[serde(skip)]
    hit: bool,
}

fn preview(text: &str, query: &str) -> (String, bool) {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if query.is_empty() {
        return (text.chars().take(120).collect(), false);
    }
    let lower = text.to_lowercase();
    let found = lower.find(query);
    let start = found.map_or(0, |pos| lower[..pos].chars().count().saturating_sub(32));
    (
        text.chars().skip(start).take(160).collect(),
        found.is_some(),
    )
}

pub(super) async fn read(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Path(thread): Path<String>,
    Json(req): Json<Request>,
) -> Result<Json<Value>, AppError> {
    let viewer = resolve_request_user(&state, &headers).await?.id;
    let mut db = state.db.pool().begin().await?;
    let allowed:i64=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM cowork_threads t WHERE t.id=?1
 AND NOT EXISTS(SELECT 1 FROM channel_shares s WHERE s.team=t.team_id AND s.agent_only=1)
 AND (t.owner_id=?2 OR EXISTS(SELECT 1 FROM cowork_thread_participants p WHERE p.thread_id=t.id AND p.user_id=?2 AND p.archived_at IS NULL)
 OR t.type='team'))").bind(&thread).bind(&viewer).fetch_one(&mut *db).await?;
    if allowed == 0 {
        return Err(AppError::forbidden("Thread unavailable"));
    }
    if let Some(target) = req.target {
        let (time, pos): (String, i64) = sqlx::query_as(
            "SELECT created_at,rowid FROM cowork_messages m WHERE id=?1 AND thread_id=?2
     AND deleted_at IS NULL AND (visible_to_user_id IS NULL OR visible_to_user_id=?3)
     AND NOT EXISTS(SELECT 1 FROM cowork_message_hidden WHERE message_id=m.id AND user_id=?3)",
        )
        .bind(&target)
        .bind(&thread)
        .bind(&viewer)
        .fetch_optional(&mut *db)
        .await?
        .ok_or_else(|| AppError::not_found("Message unavailable"))?;
        if let Some(ordinal) = req.ordinal {
            let raw:Option<String>=sqlx::query_scalar("SELECT data FROM cowork_message_parts WHERE message=? AND kind='tool' AND ordinal=?").bind(target).bind(ordinal).fetch_optional(&mut *db).await?;
            let calls = parse_tool_calls_for_ui(raw.map(|s| format!("[{s}]"))).unwrap_or_default();
            let call = &calls[0];
            if req.id.is_none() || call["id"].as_str() != req.id.as_deref() {
                return Err(AppError::not_found("Tool output unavailable"));
            }
            return Ok(Json(json!({"result":call["result"]})));
        }
        let mut ids: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM cowork_messages m WHERE thread_id=?1 AND (created_at,rowid)>=(?2,?3)
    AND deleted_at IS NULL AND (visible_to_user_id IS NULL OR visible_to_user_id=?4)
    AND NOT EXISTS(SELECT 1 FROM cowork_message_hidden WHERE message_id=m.id AND user_id=?4)
    ORDER BY created_at,rowid LIMIT 101",
        )
        .bind(&thread)
        .bind(&time)
        .bind(pos)
        .bind(&viewer)
        .fetch_all(&mut *db)
        .await?;
        let next = if ids.len() > 100 { ids.pop() } else { None };
        let previous:Option<String>=sqlx::query_scalar("SELECT id FROM (SELECT id,created_at,rowid AS seq FROM cowork_messages m WHERE thread_id=?1 AND (created_at,rowid)<(?2,?3)
    AND deleted_at IS NULL AND (visible_to_user_id IS NULL OR visible_to_user_id=?4)
    AND NOT EXISTS(SELECT 1 FROM cowork_message_hidden WHERE message_id=m.id AND user_id=?4)
    ORDER BY created_at DESC,rowid DESC LIMIT 100) ORDER BY created_at,seq LIMIT 1").bind(&thread).bind(time).bind(pos).bind(&viewer).fetch_optional(&mut *db).await?;
        let mut rows =
            message_rows(&mut db, &viewer, &thread, Some(json!(ids).to_string())).await?;
        summarize(&mut rows);
        return Ok(Json(json!({"rows":rows,"next":next,"previous":previous})));
    }
    let query = req.query.unwrap_or_default().trim().to_lowercase();
    let terms = query
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .take(8)
        .map(|s| format!("{}*", s.chars().take(64).collect::<String>()))
        .collect::<Vec<_>>()
        .join(" AND ");
    let mut matches = std::collections::HashSet::<String>::new();
    if !terms.is_empty() {
        matches=sqlx::query_scalar("SELECT r.message FROM cowork_message_search f JOIN cowork_message_revisions r ON r.revision=f.rowid
     JOIN cowork_messages m ON m.id=r.message WHERE cowork_message_search MATCH ? AND m.thread_id=?")
     .bind(terms).bind(&thread).fetch_all(&mut *db).await?.into_iter().collect();
    }
    // Only read text parts. Literal matching also covers punctuation and mid-word searches.
    let mut stream=sqlx::query_as::<_,(String,String,String,String)>("SELECT m.id,m.sender_type,m.created_at,CASE WHEN ?3 THEN substr(p.data,1,240) ELSE p.data END
 FROM cowork_messages m JOIN cowork_message_parts p ON p.message=m.id AND p.kind='text'
 WHERE m.thread_id=?1 AND m.deleted_at IS NULL AND (m.visible_to_user_id IS NULL OR m.visible_to_user_id=?2)
 AND (m.sender_type='user' OR (m.sender_type='assistant' AND m.status='sent'))
 AND NOT EXISTS(SELECT 1 FROM cowork_message_hidden WHERE message_id=m.id AND user_id=?2)
 ORDER BY m.created_at,m.rowid").bind(&thread).bind(&viewer).bind(query.is_empty()).fetch(&mut *db);
    let mut anchors = Vec::<Anchor>::new();
    while let Some((id, role, time, text)) = stream.try_next().await? {
        if text.trim().is_empty() {
            continue;
        }
        let (label, literal) = preview(&text, &query);
        let hit = literal || matches.contains(&id);
        if role == "user" {
            anchors.push(Anchor {
                index: anchors.len() + 1,
                message_id: id,
                created_at: time,
                question: label,
                answer: String::new(),
                hit,
            });
        } else if let Some(anchor) = anchors.last_mut() {
            if anchor.answer.is_empty() || hit && !anchor.hit {
                anchor.answer = label;
            }
            anchor.hit |= hit;
        }
    }
    if !query.is_empty() {
        anchors.retain(|a| a.hit);
    }
    Ok(Json(json!(anchors)))
}
