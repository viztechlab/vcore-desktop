use anyhow::{anyhow, Result};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;
use vcore_db::DbPool;

/// Redesigned Virtual Office capacity (expanded from VCORE's 10 cap to 24 participants, auto layout).
pub const MAX_ROOM_PARTICIPANTS: i64 = 24;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomDto {
    pub id: String,
    pub name: String,
    pub owner_id: String,
    pub kind: String,
    pub visibility: String,
    pub is_archived: bool,
    pub audio_enabled: bool,
    pub layout_mode: String,
    pub max_participants: i64,
    pub member_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomMemberDto {
    pub id: String,
    pub room_id: String,
    pub user_id: String,
    pub username: String,
    pub display_name: String,
    pub role: String,
    pub joined_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResidentPositionDto {
    pub scene_key: String,
    pub user_id: String,
    pub x: i64,
    pub y: i64,
    pub facing: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomAudioStateDto {
    pub thread_id: String,
    pub mode: String,
    pub track_id: Option<String>,
    pub playing: bool,
    pub shuffle: bool,
    pub position_sec: f64,
    pub queue_json: Value,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateRoomReq {
    pub name: String,
    pub kind: Option<String>,
    pub visibility: Option<String>,
    pub audio_enabled: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertPositionReq {
    pub user_id: Option<String>,
    pub x: i64,
    pub y: i64,
    pub facing: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAudioReq {
    pub mode: Option<String>,
    pub track_id: Option<String>,
    pub playing: Option<bool>,
    pub shuffle: Option<bool>,
    pub position_sec: Option<f64>,
    pub queue_json: Option<Value>,
}

async fn default_owner_id(db: &DbPool) -> Result<String> {
    let (uid,): (String,) =
        sqlx::query_as("SELECT id FROM users ORDER BY is_admin DESC, created_at ASC LIMIT 1")
            .fetch_one(db.pool())
            .await?;
    Ok(uid)
}

pub async fn ensure_default_room(db: &DbPool) -> Result<()> {
    let (count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM cowork_rooms")
        .fetch_one(db.pool())
        .await?;
    if count > 0 {
        return Ok(());
    }
    let owner_id = default_owner_id(db).await?;
    let _ = create_room(
        db,
        &owner_id,
        CreateRoomReq {
            name: "Main Studio".into(),
            kind: Some("NORMAL".into()),
            visibility: Some("PUBLIC".into()),
            audio_enabled: Some(true),
        },
    )
    .await?;
    Ok(())
}

pub async fn list_rooms(db: &DbPool) -> Result<Vec<RoomDto>> {
    ensure_default_room(db).await?;
    let rows: Vec<(String, String, String, String, String, i64, i64, String, String, i64)> =
        sqlx::query_as(
            "SELECT r.id, r.name, r.owner_id, r.kind, r.visibility, r.is_archived, r.audio_enabled, r.created_at, r.updated_at,
                    (SELECT COUNT(*) FROM cowork_room_members m WHERE m.room_id = r.id) AS member_count
             FROM cowork_rooms r
             WHERE r.is_archived = 0
             ORDER BY r.created_at ASC",
        )
        .fetch_all(db.pool())
        .await?;

    Ok(rows
        .into_iter()
        .map(|r| RoomDto {
            id: r.0,
            name: r.1,
            owner_id: r.2,
            kind: r.3,
            visibility: r.4,
            is_archived: r.5 != 0,
            audio_enabled: r.6 != 0,
            layout_mode: "auto".into(),
            max_participants: MAX_ROOM_PARTICIPANTS,
            member_count: r.9,
            created_at: r.7,
            updated_at: r.8,
        })
        .collect())
}

pub async fn create_room(db: &DbPool, owner_id: &str, req: CreateRoomReq) -> Result<RoomDto> {
    let name = req.name.trim();
    if name.is_empty() {
        return Err(anyhow!("room name is required"));
    }
    let id = Uuid::now_v7().to_string();
    let now = Utc::now().to_rfc3339();
    let kind = req.kind.unwrap_or_else(|| "NORMAL".into());
    let visibility = req.visibility.unwrap_or_else(|| "PUBLIC".into());
    let audio_enabled = req.audio_enabled.unwrap_or(true);

    sqlx::query(
        "INSERT INTO cowork_rooms (id, name, owner_id, kind, visibility, is_archived, audio_enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)",
    )
    .bind(&id)
    .bind(name)
    .bind(owner_id)
    .bind(&kind)
    .bind(&visibility)
    .bind(if audio_enabled { 1 } else { 0 })
    .bind(&now)
    .bind(&now)
    .execute(db.pool())
    .await?;

    // Paired thread row so Room Chat and Room Audio DJ satisfy FKs automatically.
    sqlx::query(
        "INSERT INTO cowork_threads (id, type, title, room_id, owner_id, workspace_type, settings_json, created_at, updated_at)
         VALUES (?, 'room', ?, ?, ?, 'shared', '{\"layoutMode\":\"auto\",\"maxParticipants\":24}', ?, ?)",
    )
    .bind(&id)
    .bind(name)
    .bind(&id)
    .bind(owner_id)
    .bind(&now)
    .bind(&now)
    .execute(db.pool())
    .await?;

    // Creator automatically joins as HOST.
    let mem_id = Uuid::now_v7().to_string();
    sqlx::query(
        "INSERT INTO cowork_room_members (id, room_id, user_id, role, joined_via, joined_at)
         VALUES (?, ?, ?, 'HOST', 'OWNER', ?)",
    )
    .bind(&mem_id)
    .bind(&id)
    .bind(owner_id)
    .bind(&now)
    .execute(db.pool())
    .await?;

    Ok(RoomDto {
        id,
        name: name.to_string(),
        owner_id: owner_id.to_string(),
        kind,
        visibility,
        is_archived: false,
        audio_enabled,
        layout_mode: "auto".into(),
        max_participants: MAX_ROOM_PARTICIPANTS,
        member_count: 1,
        created_at: now.clone(),
        updated_at: now,
    })
}

pub async fn join_room(db: &DbPool, room_id: &str, user_id: &str) -> Result<Vec<RoomMemberDto>> {
    let exists: Option<(String,)> =
        sqlx::query_as("SELECT id FROM cowork_room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(user_id)
            .fetch_optional(db.pool())
            .await?;
    if exists.is_none() {
        let (count,): (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM cowork_room_members WHERE room_id = ?")
                .bind(room_id)
                .fetch_one(db.pool())
                .await?;
        if count >= MAX_ROOM_PARTICIPANTS {
            return Err(anyhow!(
                "room is full (max {MAX_ROOM_PARTICIPANTS} participants)"
            ));
        }
        let id = Uuid::now_v7().to_string();
        let now = Utc::now().to_rfc3339();
        sqlx::query(
            "INSERT INTO cowork_room_members (id, room_id, user_id, role, joined_via, joined_at)
             VALUES (?, ?, ?, 'MEMBER', 'DIRECT', ?)",
        )
        .bind(id)
        .bind(room_id)
        .bind(user_id)
        .bind(now)
        .execute(db.pool())
        .await?;
    }
    list_members(db, room_id).await
}

pub async fn leave_room(db: &DbPool, room_id: &str, user_id: &str) -> Result<()> {
    sqlx::query("DELETE FROM cowork_room_members WHERE room_id = ? AND user_id = ?")
        .bind(room_id)
        .bind(user_id)
        .execute(db.pool())
        .await?;
    Ok(())
}

pub async fn list_members(db: &DbPool, room_id: &str) -> Result<Vec<RoomMemberDto>> {
    let rows: Vec<(String, String, String, String, String, String, String)> = sqlx::query_as(
        "SELECT m.id, m.room_id, m.user_id, u.username, u.display_name, m.role, m.joined_at
         FROM cowork_room_members m
         JOIN users u ON u.id = m.user_id
         WHERE m.room_id = ?
         ORDER BY m.joined_at ASC",
    )
    .bind(room_id)
    .fetch_all(db.pool())
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| RoomMemberDto {
            id: r.0,
            room_id: r.1,
            user_id: r.2,
            username: r.3,
            display_name: r.4,
            role: r.5,
            joined_at: r.6,
        })
        .collect())
}

pub async fn upsert_position(
    db: &DbPool,
    scene_key: &str,
    user_id: &str,
    x: i64,
    y: i64,
    facing: &str,
) -> Result<ResidentPositionDto> {
    let id = Uuid::now_v7().to_string();
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO cowork_resident_positions (id, scene_key, user_id, x, y, facing, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(scene_key, user_id) DO UPDATE SET
           x = excluded.x,
           y = excluded.y,
           facing = excluded.facing,
           updated_at = excluded.updated_at",
    )
    .bind(id)
    .bind(scene_key)
    .bind(user_id)
    .bind(x)
    .bind(y)
    .bind(facing)
    .bind(&now)
    .execute(db.pool())
    .await?;

    Ok(ResidentPositionDto {
        scene_key: scene_key.to_string(),
        user_id: user_id.to_string(),
        x,
        y,
        facing: facing.to_string(),
        updated_at: now,
    })
}

pub async fn list_positions(db: &DbPool, scene_key: &str) -> Result<Vec<ResidentPositionDto>> {
    let rows: Vec<(String, String, i64, i64, String, String)> = sqlx::query_as(
        "SELECT scene_key, user_id, x, y, facing, updated_at
         FROM cowork_resident_positions WHERE scene_key = ?",
    )
    .bind(scene_key)
    .fetch_all(db.pool())
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| ResidentPositionDto {
            scene_key: r.0,
            user_id: r.1,
            x: r.2,
            y: r.3,
            facing: r.4,
            updated_at: r.5,
        })
        .collect())
}

pub async fn get_audio_state(db: &DbPool, room_id: &str) -> Result<RoomAudioStateDto> {
    let row: Option<(String, String, Option<String>, i64, i64, f64, String)> = sqlx::query_as(
        "SELECT thread_id, mode, track_id, playing, shuffle, position_sec, queue_json
         FROM cowork_room_audio_states WHERE thread_id = ?",
    )
    .bind(room_id)
    .fetch_optional(db.pool())
    .await?;
    Ok(match row {
        Some(r) => RoomAudioStateDto {
            thread_id: r.0,
            mode: r.1,
            track_id: r.2,
            playing: r.3 != 0,
            shuffle: r.4 != 0,
            position_sec: r.5,
            queue_json: serde_json::from_str(&r.6).unwrap_or_else(|_| json!([])),
        },
        None => RoomAudioStateDto {
            thread_id: room_id.to_string(),
            mode: "ambient".into(),
            track_id: Some("lofi-focus".into()),
            playing: false,
            shuffle: false,
            position_sec: 0.0,
            queue_json: json!([
                { "id": "lofi-focus", "title": "Studio Lofi Pulse", "artist": "VCORE Synth" },
                { "id": "deep-ambient", "title": "Deep Work Horizon", "artist": "VCORE Synth" },
                { "id": "arcade-night", "title": "Midnight Chip", "artist": "VCORE Synth" }
            ]),
        },
    })
}

pub async fn update_audio_state(
    db: &DbPool,
    room_id: &str,
    user_id: &str,
    req: UpdateAudioReq,
) -> Result<RoomAudioStateDto> {
    let current = get_audio_state(db, room_id).await?;
    let mode = req.mode.unwrap_or(current.mode);
    let track_id = req.track_id.or(current.track_id);
    let playing = req.playing.unwrap_or(current.playing);
    let shuffle = req.shuffle.unwrap_or(current.shuffle);
    let position_sec = req.position_sec.unwrap_or(current.position_sec);
    let queue = req.queue_json.unwrap_or(current.queue_json);
    let queue_str = queue.to_string();
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO cowork_room_audio_states
         (thread_id, mode, track_id, playing, shuffle, position_sec, queue_json, updated_by_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           mode = excluded.mode,
           track_id = excluded.track_id,
           playing = excluded.playing,
           shuffle = excluded.shuffle,
           position_sec = excluded.position_sec,
           queue_json = excluded.queue_json,
           updated_by_id = excluded.updated_by_id,
           updated_at = excluded.updated_at",
    )
    .bind(room_id)
    .bind(&mode)
    .bind(&track_id)
    .bind(if playing { 1 } else { 0 })
    .bind(if shuffle { 1 } else { 0 })
    .bind(position_sec)
    .bind(&queue_str)
    .bind(user_id)
    .bind(&now)
    .execute(db.pool())
    .await?;

    Ok(RoomAudioStateDto {
        thread_id: room_id.to_string(),
        mode,
        track_id,
        playing,
        shuffle,
        position_sec,
        queue_json: queue,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn rooms_crud_enforces_auto_mode_and_24_cap() {
        let db = DbPool::open_in_memory().await.unwrap();
        let rooms = list_rooms(&db).await.unwrap();
        assert_eq!(rooms.len(), 1);
        assert_eq!(rooms[0].layout_mode, "auto");
        assert_eq!(rooms[0].max_participants, 24);

        let room_id = &rooms[0].id;
        // Seed 24 more dummy users and verify cap blocks the 25th participant.
        let now = Utc::now().to_rfc3339();
        for i in 1..=24 {
            let uid = format!("u-test-{i}");
            sqlx::query(
                "INSERT INTO users (id, username, display_name, is_admin, is_active, presence_status, created_at, updated_at)
                 VALUES (?, ?, ?, 0, 1, 'online', ?, ?)",
            )
            .bind(&uid)
            .bind(format!("user{i}"))
            .bind(format!("User {i}"))
            .bind(&now)
            .bind(&now)
            .execute(db.pool())
            .await
            .unwrap();

            let res = join_room(&db, room_id, &uid).await;
            if i < 24 {
                assert!(res.is_ok(), "member {i} should fit under 24 limit");
            } else {
                assert!(res.is_err(), "25th member should exceed 24 cap");
            }
        }
    }
}
