use axum::{
    extract::{Path, Query, State},
    routing::{delete, get, post, put},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use vcore_office::{
    create_avatar, create_room, create_share, delete_avatar, delete_share, get_audio_state,
    join_room, leave_room, list_avatars, list_members, list_positions, list_rooms, list_shares,
    maintenance_status, run_sweep, update_audio_state, update_avatar, upsert_position, AvatarDto,
    CreateAvatarReq, CreateRoomReq, CreateShareReq, MaintenanceStatus, ResidentPositionDto,
    RoomAudioStateDto, RoomDto, RoomMemberDto, ShareGrantDto, UpdateAudioReq, UpdateAvatarReq,
    UpsertPositionReq,
};

use crate::{AppError, AppState};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinLeaveReq {
    pub user_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareQuery {
    pub resource_type: Option<String>,
    pub resource_id: Option<String>,
}

pub(crate) async fn resolve_default_user_id(state: &AppState) -> Result<String, AppError> {
    let (uid,): (String,) =
        sqlx::query_as("SELECT id FROM users ORDER BY is_admin DESC, created_at ASC LIMIT 1")
            .fetch_one(state.db.pool())
            .await?;
    Ok(uid)
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/ai-cowork/rooms", get(rooms_list).post(rooms_create))
        .route("/api/ai-cowork/rooms/:id/join", post(rooms_join))
        .route("/api/ai-cowork/rooms/:id/leave", post(rooms_leave))
        .route("/api/ai-cowork/rooms/:id/members", get(rooms_members))
        .route(
            "/api/ai-cowork/rooms/:id/positions",
            get(rooms_positions).post(rooms_upsert_position),
        )
        .route(
            "/api/ai-cowork/rooms/:id/audio",
            get(rooms_audio_get).post(rooms_audio_update),
        )
        .route("/api/ai-cowork/avatars", get(avatars_list).post(avatars_create))
        .route(
            "/api/ai-cowork/avatars/:id",
            put(avatars_update).delete(avatars_delete),
        )
        .route("/api/ai-cowork/shares", get(shares_list).post(shares_create))
        .route("/api/ai-cowork/shares/:id", delete(shares_delete))
        .route("/api/ai-cowork/maintenance/status", get(maint_status))
        .route("/api/ai-cowork/maintenance/sweep", post(maint_sweep))
}

async fn rooms_list(State(state): State<AppState>) -> Result<Json<Vec<RoomDto>>, AppError> {
    let list = list_rooms(&state.db)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(list))
}

async fn rooms_create(
    State(state): State<AppState>,
    Json(req): Json<CreateRoomReq>,
) -> Result<Json<RoomDto>, AppError> {
    let uid = resolve_default_user_id(&state).await?;
    let room = create_room(&state.db, &uid, req)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(room))
}

async fn rooms_join(
    State(state): State<AppState>,
    Path(room_id): Path<String>,
    Json(req): Json<JoinLeaveReq>,
) -> Result<Json<Vec<RoomMemberDto>>, AppError> {
    let uid = match req.user_id.filter(|s| !s.trim().is_empty()) {
        Some(u) => u,
        None => resolve_default_user_id(&state).await?,
    };
    let members = join_room(&state.db, &room_id, &uid)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(members))
}

async fn rooms_leave(
    State(state): State<AppState>,
    Path(room_id): Path<String>,
    Json(req): Json<JoinLeaveReq>,
) -> Result<Json<Value>, AppError> {
    let uid = match req.user_id.filter(|s| !s.trim().is_empty()) {
        Some(u) => u,
        None => resolve_default_user_id(&state).await?,
    };
    leave_room(&state.db, &room_id, &uid)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn rooms_members(
    State(state): State<AppState>,
    Path(room_id): Path<String>,
) -> Result<Json<Vec<RoomMemberDto>>, AppError> {
    let members = list_members(&state.db, &room_id)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(members))
}

async fn rooms_positions(
    State(state): State<AppState>,
    Path(room_id): Path<String>,
) -> Result<Json<Vec<ResidentPositionDto>>, AppError> {
    let scene_key = format!("room:{room_id}");
    let list = list_positions(&state.db, &scene_key)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(list))
}

async fn rooms_upsert_position(
    State(state): State<AppState>,
    Path(room_id): Path<String>,
    Json(req): Json<UpsertPositionReq>,
) -> Result<Json<ResidentPositionDto>, AppError> {
    let uid = match req.user_id.filter(|s| !s.trim().is_empty()) {
        Some(u) => u,
        None => resolve_default_user_id(&state).await?,
    };
    let scene_key = format!("room:{room_id}");
    let pos = upsert_position(
        &state.db,
        &scene_key,
        &uid,
        req.x,
        req.y,
        req.facing.as_deref().unwrap_or("front"),
    )
    .await
    .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(pos))
}

async fn rooms_audio_get(
    State(state): State<AppState>,
    Path(room_id): Path<String>,
) -> Result<Json<RoomAudioStateDto>, AppError> {
    let audio = get_audio_state(&state.db, &room_id)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(audio))
}

async fn rooms_audio_update(
    State(state): State<AppState>,
    Path(room_id): Path<String>,
    Json(req): Json<UpdateAudioReq>,
) -> Result<Json<RoomAudioStateDto>, AppError> {
    let uid = resolve_default_user_id(&state).await?;
    let audio = update_audio_state(&state.db, &room_id, &uid, req)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    if let Some(io) = &state.io {
        if let Some(ns) = io.of("/cowork") {
            let _ = ns.to(format!("office:{room_id}")).emit("room:audio", &audio);
        }
    }
    Ok(Json(audio))
}

async fn avatars_list(State(state): State<AppState>) -> Result<Json<Vec<AvatarDto>>, AppError> {
    let list = list_avatars(&state.db)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(list))
}

async fn avatars_create(
    State(state): State<AppState>,
    Json(req): Json<CreateAvatarReq>,
) -> Result<Json<AvatarDto>, AppError> {
    let uid = resolve_default_user_id(&state).await?;
    let av = create_avatar(&state.db, &uid, req)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(av))
}

async fn avatars_update(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<UpdateAvatarReq>,
) -> Result<Json<AvatarDto>, AppError> {
    let av = update_avatar(&state.db, &id, req)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(av))
}

async fn avatars_delete(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    delete_avatar(&state.db, &id)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn shares_list(
    State(state): State<AppState>,
    Query(q): Query<ShareQuery>,
) -> Result<Json<Vec<ShareGrantDto>>, AppError> {
    let list = list_shares(
        &state.db,
        q.resource_type.as_deref(),
        q.resource_id.as_deref(),
    )
    .await
    .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(list))
}

async fn shares_create(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(req): Json<CreateShareReq>,
) -> Result<Json<ShareGrantDto>, AppError> {
    if req.resource_type == "artifact" {
        require_artifact_owner(&state, &headers, &req.resource_id).await?;
    } else if req.resource_type == "ai_backend" || req.resource_type == "ai_provider_group" {
        require_ai_backend_owner(&state, &headers, &req.resource_type, &req.resource_id).await?;
    }
    let grant = create_share(&state.db, req)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(grant))
}

async fn require_artifact_owner(state: &AppState, headers: &axum::http::HeaderMap, artifact: &str) -> Result<(), AppError> {
    let user = crate::artifacts::actor(state, headers).await?;
    let owner = sqlx::query_scalar::<_, Option<String>>("SELECT created_by_id FROM cowork_artifacts WHERE id=?")
        .bind(artifact).fetch_optional(state.db.pool()).await?.flatten();
    if owner.as_deref() != Some(user.id.as_str()) {
        return Err(AppError::forbidden("Only the owner may change artifact sharing"));
    }
    Ok(())
}

async fn require_ai_backend_owner(
    state: &AppState,
    headers: &axum::http::HeaderMap,
    resource_type: &str,
    resource_id: &str,
) -> Result<(), AppError> {
    if state.config.read().await.mode == vcore_core::AppMode::Local {
        return Ok(());
    }
    let user = crate::artifacts::actor(state, headers).await?;
    let is_admin = user.is_admin;
    let owner: Option<String> = if resource_type == "ai_provider_group" {
        sqlx::query_scalar("SELECT owner_user_id FROM ai_provider_groups WHERE id = ?")
            .bind(resource_id)
            .fetch_optional(state.db.pool())
            .await?
            .flatten()
    } else {
        sqlx::query_scalar(
            "SELECT COALESCE(b.owner_user_id, g.owner_user_id) FROM ai_backend_configs b \
             LEFT JOIN ai_provider_groups g ON g.id = b.group_id WHERE b.id = ?",
        )
        .bind(resource_id)
        .fetch_optional(state.db.pool())
        .await?
        .flatten()
    };
    let ok = match owner.as_deref().filter(|s| !s.is_empty()) {
        Some(o) => o == user.id.as_str(),
        None => is_admin,
    };
    if !ok {
        return Err(AppError::forbidden("Only the owner may change AI backend sharing"));
    }
    Ok(())
}

async fn shares_delete(
    headers: axum::http::HeaderMap,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    if let Some((rtype, rid)) = sqlx::query_as::<_, (String, String)>(
        "SELECT resource_type, resource_id FROM cowork_share_grants WHERE id = ?",
    )
    .bind(&id)
    .fetch_optional(state.db.pool())
    .await?
    {
        if rtype == "artifact" {
            require_artifact_owner(&state, &headers, &rid).await?;
        } else if rtype == "ai_backend" || rtype == "ai_provider_group" {
            require_ai_backend_owner(&state, &headers, &rtype, &rid).await?;
        }
    }
    delete_share(&state.db, &id)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn maint_status(State(state): State<AppState>) -> Result<Json<MaintenanceStatus>, AppError> {
    let cfg = state.config.read().await;
    let st = maintenance_status(&state.db, &cfg.db_path)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(st))
}

async fn maint_sweep(State(state): State<AppState>) -> Result<Json<MaintenanceStatus>, AppError> {
    let cfg = state.config.read().await;
    let st = run_sweep(&state.db, &cfg.db_path)
        .await
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(st))
}
