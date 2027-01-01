//! HTTP & WebSocket/Socket.IO endpoints for VCORE Pilot (desktop voice & screen copilot).

use axum::{
    extract::{Path, State},
    routing::{delete, get, post},
    Json, Router,
};
use base64::Engine as _;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::sqlite::SqliteRow;
use vcore_pilot::{
    diagnostics::run_computer_check,
    display::list_displays,
    workflows::{delete_workflow, list_workflows, save_workflow},
    PilotCustomStream, PilotEvent, PilotLlmBackend, PilotSettings, ReviewDecision,
    LOCAL_VISION_PROVIDER_ID,
};

use crate::{ai_backend, AppError, AppState};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/pilot/state", get(get_state))
        .route("/api/pilot/settings", get(get_settings).put(put_settings))
        .route("/api/pilot/displays", get(get_displays))
        .route("/api/pilot/diagnostics", post(post_diagnostics))
        .route("/api/pilot/run", post(post_run))
        .route("/api/pilot/stop", post(post_stop))
        .route("/api/pilot/interrupt", post(post_interrupt))
        .route("/api/pilot/pause", post(post_pause))
        .route("/api/pilot/carry-on", post(post_carry_on))
        .route("/api/pilot/review/:id", post(post_review))
        .route("/api/pilot/focus/capture", post(post_capture_focus))
        .route(
            "/api/pilot/workflows",
            get(get_workflows).post(post_workflow),
        )
        .route("/api/pilot/workflows/:name", delete(del_workflow))
        .route("/api/pilot/whisper/status", get(get_whisper_status))
        .route("/api/pilot/whisper/install", post(post_whisper_install))
        .route("/api/pilot/whisper/select", post(post_whisper_select))
        .route(
            "/api/pilot/whisper/models/:model_id",
            delete(delete_whisper_model),
        )
        .route(
            "/api/pilot/whisper/transcribe",
            post(post_whisper_transcribe),
        )
        .route("/api/pilot/local-model/status", get(get_local_model_status))
        .route(
            "/api/pilot/local-model/install",
            post(post_local_model_install),
        )
        .route(
            "/api/pilot/local-model/cancel",
            post(post_local_model_cancel),
        )
        .route("/api/pilot/local-model", delete(delete_local_model))
        .route("/api/pilot/live/start", post(post_live_start))
        .route("/api/pilot/live/audio", post(post_live_audio))
}

/// Forward PilotEngine broadcast events onto the shared `/cowork` Socket.IO namespace.
pub fn start_event_bridge(state: &AppState) {
    let Some(io) = state.io.clone() else {
        return;
    };
    let mut rx = state.pilot.subscribe();
    let state_bg = state.clone();
    tokio::spawn(async move {
        loop {
            let ev = match rx.recv().await {
                Ok(ev) => ev,
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => break,
            };
            if let PilotEvent::BarAction { action, data } = &ev {
                if action == "task-autosend" {
                    let epoch = data["epoch"].as_u64().unwrap_or(0);
                    let st = state_bg.clone();
                    let io_bg = io.clone();
                    tokio::spawn(async move {
                        match crate::pilot_tasks::auto_submit_proposal(&st, epoch).await {
                            Ok((job_id, label)) => {
                                st.pilot.complete_auto_task(epoch, &label).await;
                                if let Some(ns) = io_bg.of("/cowork") {
                                    let _ = ns.emit(
                                        "pilot:bar",
                                        &PilotEvent::BarAction {
                                            action: "task-autosent".into(),
                                            data: json!({ "id": job_id, "label": label, "epoch": epoch }),
                                        },
                                    );
                                }
                            }
                            Err(err) => {
                                st.pilot.fail_auto_task(epoch, &err).await;
                            }
                        }
                    });
                    continue;
                }
            }
            if let Some(ns) = io.of("/cowork") {
                let event_name = match &ev {
                    PilotEvent::State(_) => "pilot:state",
                    PilotEvent::Overlay { .. } => "pilot:overlay",
                    PilotEvent::Review(_) => "pilot:review",
                    PilotEvent::BarAction { .. } => "pilot:bar",
                };
                let _ = ns.emit(event_name, &ev);
            }
        }
    });
}

pub(crate) async fn resolve_pilot_backend(
    state: &AppState,
    requested_id: Option<&str>,
    require_live: bool,
) -> Result<Option<PilotLlmBackend>, AppError> {
    if !require_live
        && requested_id
            .map(str::trim)
            .is_some_and(|id| id == LOCAL_VISION_PROVIDER_ID)
    {
        let local = state
            .pilot
            .local_model
            .ensure_backend()
            .await
            .map_err(|e| AppError::bad_request(e.to_string()))?;
        return Ok(Some(local));
    }

    let rows: Vec<SqliteRow> = sqlx::query(
        "SELECT b.*, g.oauth_json_encrypted AS group_oauth_json_encrypted, \
         g.oauth_account AS group_oauth_account, g.oauth_expires_at AS group_oauth_expires_at \
         FROM ai_backend_configs b \
         LEFT JOIN ai_provider_groups g ON g.id = b.group_id \
         WHERE b.is_active = 1 \
         ORDER BY b.is_default DESC, b.name ASC",
    )
    .fetch_all(state.db.pool())
    .await
    .unwrap_or_default();

    let dtos: Vec<(usize, vcore_core::ProviderDto)> = rows
        .iter()
        .enumerate()
        .map(|(i, r)| (i, ai_backend::row_to_provider_dto(r)))
        .collect();

    let eligible = |d: &vcore_core::ProviderDto| {
        if require_live {
            crate::voice_live::supports_live_voice(d)
        } else {
            d.provider_type != "orchestrator"
                && (d.is_vision || d.vision_proxy_backend_id.is_some())
        }
    };
    let pick_idx = match requested_id.map(str::trim).filter(|id| !id.is_empty()) {
        Some(id) => Some(dtos.iter().find(|(_, d)| d.id == id && eligible(d))
            .map(|(idx, _)| *idx)
            .ok_or_else(|| AppError::bad_request("Selected Pilot provider is unavailable or incompatible. Choose another provider in Settings."))?),
        None => dtos.iter().find(|(_, d)| eligible(d)).map(|(idx, _)| *idx),
    };

    if let Some(idx) = pick_idx {
        let mut backend = pilot_backend_at(state, &rows[idx], &dtos[idx].1).await;
        if !require_live {
            if let Some(proxy_id) = dtos[idx]
                .1
                .vision_proxy_backend_id
                .as_deref()
                .filter(|s| !s.is_empty())
            {
                let (p, proxy) = dtos
                    .iter()
                    .find(|(i, d)| {
                        *i != idx
                            && d.id == proxy_id
                            && d.is_vision
                            && d.provider_type != "orchestrator"
                            && d.vision_proxy_backend_id.is_none()
                    })
                    .ok_or_else(|| {
                        AppError::bad_request(
                            "The configured vision proxy is unavailable. Check AI Backends.",
                        )
                    })?;
                backend.vision_proxy =
                    Some(Box::new(pilot_backend_at(state, &rows[*p], proxy).await));
            }
        }
        return Ok(Some(backend));
    }

    // Fallback to installed on-device Qwen3-VL model if no cloud backend is configured.
    if !require_live && state.pilot.local_model.status().await.installed {
        let local = state
            .pilot
            .local_model
            .ensure_backend()
            .await
            .map_err(|e| AppError::bad_request(e.to_string()))?;
        return Ok(Some(local));
    }

    Ok(None)
}

async fn pilot_backend_at(
    state: &AppState,
    row: &SqliteRow,
    dto: &vcore_core::ProviderDto,
) -> PilotLlmBackend {
    let resolved = ai_backend::row_to_resolved(state, row).await;
    let custom_stream = if resolved.provider_type == "opencode_local" {
        let opencode = state.opencode.clone();
        Some(PilotCustomStream::new(move |req, ev_tx, cancel| {
            let oc = opencode.clone();
            async move { oc.run_pilot_step(req, ev_tx, cancel).await }
        }))
    } else {
        None
    };
    PilotLlmBackend {
        id: dto.id.clone(),
        name: dto.name.clone(),
        provider_type: resolved.provider_type,
        api_type: resolved.api_type,
        base_url: resolved.base_url,
        use_full_url: resolved.use_full_url,
        api_key: resolved.api_key,
        model_id: resolved.model_id,
        is_vision: dto.is_vision,
        custom_headers: resolved.custom_headers,
        vision_proxy: None,
        thinking_profile: resolved.thinking_profile,
        default_thinking_level: resolved.thinking_level,
        custom_stream,
    }
}

async fn get_state(State(state): State<AppState>) -> Json<Value> {
    let snap = state.pilot.snapshot().await;
    Json(json!(snap))
}

async fn get_settings(State(state): State<AppState>) -> Json<Value> {
    let settings = state.pilot.load_settings().await;
    let whisper = state.pilot.whisper.status().await;
    let local_model = state.pilot.local_model.status().await;
    let displays = list_displays();
    Json(json!({
        "settings": settings,
        "whisper": whisper,
        "localModel": local_model,
        "displays": displays,
    }))
}

async fn put_settings(
    State(state): State<AppState>,
    Json(mut req): Json<PilotSettings>,
) -> Result<Json<Value>, AppError> {
    // Desktop access is changed through trusted native IPC only. A stale form,
    // legacy client or paired browser cannot silently re-enable it.
    let _guard=state.pilot_submit.lock().await;
    if state.native_pilot {
        req.allow_vcore_system = state.pilot.load_settings().await.allow_vcore_system;
    }
    if !req.allow_vcore_system || !req.enabled { state.pilot_check.lock().await.take(); }
    let saved = state
        .pilot
        .save_settings(req)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    if let Some(io) = &state.io {
        if let Some(ns) = io.of("/cowork") {
            let _ = ns.emit("pilot:settings", &saved);
        }
    }
    Ok(Json(json!({ "settings": saved })))
}

async fn get_displays() -> Json<Value> {
    Json(json!({ "displays": list_displays() }))
}

async fn post_diagnostics(State(state): State<AppState>) -> Json<Value> {
    let data_dir = state.config.read().await.data_dir.clone();
    let has_vcore_stt = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM ai_backend_configs WHERE is_active = 1 AND (supports_audio = 1 OR provider_type IN ('openai','groq','gemini'))",
    )
    .fetch_one(state.db.pool())
    .await
    .unwrap_or(0)
        > 0;
    let probes = run_computer_check(&data_dir, has_vcore_stt).await;
    Json(json!({ "probes": probes }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunReq {
    input: String,
    #[serde(default)]
    from_voice: bool,
    provider_id: Option<String>,
}

async fn post_run(
    State(state): State<AppState>,
    Json(req): Json<RunReq>,
) -> Result<Json<Value>, AppError> {
    let settings = state.pilot.load_settings().await;
    let pid = req
        .provider_id
        .as_deref()
        .or(settings.provider_id.as_deref());
    let backend = resolve_pilot_backend(&state, pid, false);
    let snap = state
        .pilot
        .run_request(req.input, req.from_voice, backend, false)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!(snap)))
}

#[derive(Debug, Deserialize)]
struct InterruptReq {
    epoch: u64,
    #[serde(default)]
    round: u32,
}

async fn post_interrupt(
    State(state): State<AppState>,
    Json(req): Json<InterruptReq>,
) -> Json<Value> {
    Json(json!(state.pilot.interrupt(req.epoch, req.round).await))
}

async fn post_stop(State(state): State<AppState>) -> Json<Value> {
    let snap = state.pilot.stop().await;
    Json(json!(snap))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PauseReq {
    reason: Option<String>,
}

async fn post_pause(State(state): State<AppState>, Json(req): Json<PauseReq>) -> Json<Value> {
    let reason = req.reason.unwrap_or_else(|| "Paused".into());
    let snap = state.pilot.pause(&reason).await;
    Json(json!(snap))
}

async fn post_carry_on(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let cur = state.pilot.snapshot().await;
    let Some(last) = cur.last_request else {
        return Err(AppError::bad_request("No previous request to carry on."));
    };
    let settings = state.pilot.load_settings().await;
    let backend = resolve_pilot_backend(&state, settings.provider_id.as_deref(), false);
    let snap = state
        .pilot
        .run_request(last, false, backend, true)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!(snap)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewActionReq {
    decision: ReviewDecision,
    #[serde(default)]
    by_voice: bool,
}

async fn post_review(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<ReviewActionReq>,
) -> Result<Json<Value>, AppError> {
    state
        .pilot
        .resolve_review(&id, req.decision, req.by_voice)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn post_capture_focus(State(state): State<AppState>) -> Json<Value> {
    state.pilot.capture_previous_foreground().await;
    Json(json!({ "ok": true }))
}

async fn get_workflows(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let list = list_workflows(&state.db)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "workflows": list })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveWorkflowReq {
    name: String,
    steps: Vec<String>,
}

async fn post_workflow(
    State(state): State<AppState>,
    Json(req): Json<SaveWorkflowReq>,
) -> Result<Json<Value>, AppError> {
    let saved = save_workflow(&state.db, &req.name, req.steps)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "workflow": saved })))
}

async fn del_workflow(
    State(state): State<AppState>,
    Path(name): Path<String>,
) -> Result<Json<Value>, AppError> {
    let deleted = delete_workflow(&state.db, &name)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "deleted": deleted })))
}

async fn get_whisper_status(State(state): State<AppState>) -> Json<Value> {
    Json(json!(state.pilot.whisper.status().await))
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct WhisperModelReq {
    model_id: Option<String>,
}

async fn post_whisper_install(
    State(state): State<AppState>,
    body: Option<Json<WhisperModelReq>>,
) -> Result<Json<Value>, AppError> {
    let model_id = body.and_then(|Json(r)| r.model_id);
    let status = state
        .pilot
        .whisper
        .install_model(model_id.as_deref())
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!(status)))
}

async fn post_whisper_select(
    State(state): State<AppState>,
    Json(req): Json<WhisperModelReq>,
) -> Result<Json<Value>, AppError> {
    let model_id = req
        .model_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Missing modelId"))?;
    let status = state
        .pilot
        .whisper
        .select_model(model_id)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!(status)))
}

async fn delete_whisper_model(
    State(state): State<AppState>,
    Path(model_id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let status = state
        .pilot
        .whisper
        .remove_model(&model_id)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!(status)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LocalTranscribeReq {
    audio_base64: String,
    language: Option<String>,
}

async fn post_whisper_transcribe(
    State(state): State<AppState>,
    Json(req): Json<LocalTranscribeReq>,
) -> Result<Json<Value>, AppError> {
    let wav = base64::engine::general_purpose::STANDARD
        .decode(req.audio_base64.trim())
        .map_err(|_| AppError::bad_request("Invalid base64 audio payload"))?;
    let text = state
        .pilot
        .whisper
        .transcribe_wav(wav, req.language.as_deref())
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "text": text, "mode": "local-whisper" })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartLiveReq {
    voice: Option<String>,
    provider_id: Option<String>,
}

async fn get_local_model_status(State(state): State<AppState>) -> Json<Value> {
    Json(json!(state.pilot.local_model.status().await))
}

async fn post_local_model_install(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let status = state
        .pilot
        .local_model
        .start_install()
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!(status)))
}

async fn post_local_model_cancel(State(state): State<AppState>) -> Json<Value> {
    Json(json!(state.pilot.local_model.cancel_install().await))
}

async fn delete_local_model(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let status = state
        .pilot
        .local_model
        .remove()
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!(status)))
}

async fn post_live_start(
    State(state): State<AppState>,
    Json(req): Json<StartLiveReq>,
) -> Result<Json<Value>, AppError> {
    let settings = state.pilot.load_settings().await;
    if settings.conversation_engine == vcore_pilot::ConversationEngine::Continuous {
        return Err(AppError::bad_request("Continuous Voice is selected."));
    }
    let pid = req
        .provider_id
        .as_deref()
        .or(settings.live_provider_id.as_deref())
        .or(settings.provider_id.as_deref());
    let backend = resolve_pilot_backend(&state, pid, true)
        .await?
        .ok_or_else(|| {
            AppError::bad_request(
                "Live conversation requires an active Google Gemini or OpenAI API key provider in Settings → AI Backends.",
            )
        })?;
    let voice =
        crate::voice_live::live_voice_name(&backend.provider_type, req.voice.as_deref()).to_owned();
    let snap = state
        .pilot
        .start_live(backend, voice)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!(snap)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LiveAudioReq {
    pcm16_base64: String,
    epoch: u64,
}

async fn post_live_audio(
    State(state): State<AppState>,
    Json(req): Json<LiveAudioReq>,
) -> Result<Json<Value>, AppError> {
    state
        .pilot
        .send_live_audio_chunk(req.pcm16_base64, req.epoch)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}
