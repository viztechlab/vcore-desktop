use axum::{
    extract::{Path, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::sqlite::SqliteRow;
use std::time::{Duration, Instant};
use vcore_agent::ResolvedBackend;
use vcore_core::ProviderDto;
use vcore_llm::{ChatMessage, LlmClient, LlmRequest};

use crate::{
    ai_backend, edge_tts, kokoro_tts::KokoroTtsStatusDto, local_tts::LocalTtsStatusDto,
    voice_live, AppError, AppState,
};

/// 16 MB raw audio cap (~8 minutes of 16 kHz mono 16-bit WAV).
const MAX_AUDIO_BYTES: usize = 16 * 1024 * 1024;
/// Maximum text length sent to a single TTS synthesis call.
const MAX_TTS_CHARS: usize = 4096;

const DICTATION_SYSTEM_PROMPT: &str = r#"You are a verbatim speech-to-text dictation engine.
Transcribe the user's spoken audio faithfully in the exact language or mix of languages spoken.
Rules:
- Return ONLY the clean spoken transcript with natural punctuation and capitalization.
- Do NOT add timestamps, speaker labels, markdown code blocks, quotes, explanations, or commentary.
- Preserve technical terms, code identifiers, filenames, and English/Indonesian mixed speech accurately.
- If the audio contains only silence, background noise, or no recognizable speech, return an empty string."#;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceBackendOption {
    pub id: String,
    pub name: String,
    pub provider_type: String,
    pub model_id: String,
    pub is_default: bool,
    pub mode: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceCapabilitiesResp {
    pub stt_available: bool,
    pub tts_available: bool,
    pub live_available: bool,
    pub stt_backends: Vec<VoiceBackendOption>,
    pub tts_backends: Vec<VoiceBackendOption>,
    pub live_backends: Vec<VoiceBackendOption>,
    pub local_whisper: vcore_pilot::LocalWhisperStatus,
    pub local_tts: LocalTtsStatusDto,
    pub kokoro_tts: KokoroTtsStatusDto,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeReq {
    pub audio_base64: String,
    pub mime: Option<String>,
    pub language: Option<String>,
    pub provider_id: Option<String>,
    pub prompt: Option<String>,
    /// Optional explicit STT engine: `"auto"`, `"local_whisper"`, or `"backend"`.
    pub engine: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeResp {
    pub text: String,
    pub provider_id: String,
    pub provider_name: String,
    pub model_id: String,
    pub mode: String,
    pub duration_ms: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeakReq {
    pub text: String,
    pub voice: Option<String>,
    pub speed: Option<f32>,
    pub provider_id: Option<String>,
    pub model: Option<String>,
    /// Optional TTS engine: `"auto"`, `"local_piper"`, or `"backend"`.
    pub engine: Option<String>,
    /// Optional language hint (e.g. `"id-ID"`, `"en-US"`) for picking an installed local voice.
    pub language: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstallLocalVoiceReq {
    voice_id: String,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/ai-cowork/voice/capabilities", get(get_capabilities))
        .route("/api/ai-cowork/voice/transcribe", post(transcribe_audio))
        .route("/api/ai-cowork/voice/speak", post(speak_audio))
        .route("/api/ai-cowork/voice/live", get(voice_live::ws_handler))
        .route("/api/ai-cowork/voice/local-tts/voices", get(get_local_tts_voices))
        .route("/api/ai-cowork/voice/local-tts/install", post(post_local_tts_install))
        .route("/api/ai-cowork/voice/local-tts/:voice_id", delete(delete_local_tts_voice))
        .route("/api/ai-cowork/voice/edge-tts/voices", get(get_edge_tts_voices))
        .route("/api/ai-cowork/voice/kokoro/status", get(get_kokoro_status))
        .route("/api/ai-cowork/voice/kokoro/install", post(post_kokoro_install))
        .route("/api/ai-cowork/voice/kokoro", delete(delete_kokoro))
}

fn is_whisper_like_model(model_id: &str) -> bool {
    let m = model_id.trim().to_ascii_lowercase();
    m.contains("whisper") || m.contains("transcribe") || m.starts_with("stt-") || m.contains("/stt")
}

fn is_tts_like_model(model_id: &str) -> bool {
    let m = model_id.trim().to_ascii_lowercase();
    m.contains("tts") || m.contains("kokoro") || m.contains("speech")
}

fn supports_whisper_endpoint(dto: &ProviderDto) -> bool {
    if dto.provider_type == "orchestrator" || !dto.is_active {
        return false;
    }
    if is_whisper_like_model(&dto.model_id) {
        return true;
    }
    if dto.auth_mode != "api_key" || !dto.has_api_key {
        return false;
    }
    matches!(dto.provider_type.as_str(), "openai" | "groq")
}

fn supports_tts_endpoint(dto: &ProviderDto) -> bool {
    if dto.provider_type == "orchestrator" || !dto.is_active {
        return false;
    }
    if dto.auth_mode != "api_key" {
        return false;
    }
    if is_tts_like_model(&dto.model_id) {
        return true;
    }
    if dto.provider_type == "openai" && dto.has_api_key {
        return true;
    }
    false
}

fn classify_stt_mode(dto: &ProviderDto) -> Option<&'static str> {
    if !dto.is_active || dto.provider_type == "orchestrator" {
        return None;
    }
    if is_whisper_like_model(&dto.model_id) {
        Some("whisper")
    } else if dto.supports_audio {
        Some("multimodal")
    } else if supports_whisper_endpoint(dto) {
        Some("whisper")
    } else {
        None
    }
}

fn default_base_url_for(provider_type: &str) -> Option<&'static str> {
    match provider_type {
        "openai" => Some("https://api.openai.com/v1"),
        "groq" => Some("https://api.groq.com/openai/v1"),
        "openrouter" => Some("https://openrouter.ai/api/v1"),
        _ => None,
    }
}

fn endpoint_for(backend: &ResolvedBackend, suffix: &str) -> Result<String, AppError> {
    let raw = backend
        .base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| default_base_url_for(&backend.provider_type))
        .ok_or_else(|| {
            AppError::bad_request(format!(
                "Backend \"{}\" has no base URL configured for audio endpoints.",
                backend.name
            ))
        })?;
    let trimmed = raw.trim_end_matches('/');
    let base = trimmed
        .strip_suffix("/chat/completions")
        .or_else(|| trimmed.strip_suffix("/responses"))
        .or_else(|| trimmed.strip_suffix("/messages"))
        .or_else(|| trimmed.strip_suffix("/audio/transcriptions"))
        .or_else(|| trimmed.strip_suffix("/audio/speech"))
        .unwrap_or(trimmed);
    Ok(format!("{}/{}", base.trim_end_matches('/'), suffix.trim_start_matches('/')))
}

fn normalize_lang_iso(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if s.is_empty() || s.eq_ignore_ascii_case("auto") {
        return None;
    }
    let primary = s.split(['-', '_']).next().unwrap_or(s).trim().to_ascii_lowercase();
    if primary.len() == 2 && primary.chars().all(|c| c.is_ascii_alphabetic()) {
        Some(primary)
    } else {
        None
    }
}

fn build_whisper_multipart(
    boundary: &str,
    audio_bytes: &[u8],
    filename: &str,
    mime: &str,
    model: &str,
    language: Option<&str>,
    prompt: Option<&str>,
) -> Vec<u8> {
    let mut body = Vec::with_capacity(audio_bytes.len() + 512);
    let mut push_field = |name: &str, val: &str| {
        body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        body.extend_from_slice(
            format!("Content-Disposition: form-data; name=\"{name}\"\r\n\r\n{val}\r\n").as_bytes(),
        );
    };

    push_field("model", model);
    push_field("response_format", "json");
    if let Some(lang) = language {
        push_field("language", lang);
    }
    if let Some(p) = prompt.map(str::trim).filter(|s| !s.is_empty()) {
        push_field("prompt", p);
    }

    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\nContent-Type: {mime}\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(audio_bytes);
    body.extend_from_slice(b"\r\n");
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    body
}

async fn load_active_backend_rows(state: &AppState) -> Result<Vec<SqliteRow>, AppError> {
    let rows = sqlx::query(
        "SELECT b.*, g.oauth_json_encrypted AS group_oauth_json_encrypted, \
         g.oauth_account AS group_oauth_account, g.oauth_expires_at AS group_oauth_expires_at \
         FROM ai_backend_configs b \
         LEFT JOIN ai_provider_groups g ON g.id = b.group_id \
         WHERE b.is_active = 1 \
         ORDER BY b.is_default DESC, b.created_at ASC",
    )
    .fetch_all(state.db.pool())
    .await?;
    Ok(rows)
}

async fn get_capabilities(
    State(state): State<AppState>,
) -> Result<Json<VoiceCapabilitiesResp>, AppError> {
    let rows = load_active_backend_rows(&state).await?;
    let mut stt_backends = Vec::new();
    let mut tts_backends = Vec::new();
    let mut live_backends = Vec::new();

    for row in &rows {
        let dto = ai_backend::row_to_provider_dto(row);
        if let Some(mode) = classify_stt_mode(&dto) {
            stt_backends.push(VoiceBackendOption {
                id: dto.id.clone(),
                name: dto.name.clone(),
                provider_type: dto.provider_type.clone(),
                model_id: dto.model_id.clone(),
                is_default: dto.is_default,
                mode: mode.to_string(),
            });
        }
        if supports_tts_endpoint(&dto) {
            tts_backends.push(VoiceBackendOption {
                id: dto.id.clone(),
                name: dto.name.clone(),
                provider_type: dto.provider_type.clone(),
                model_id: dto.model_id.clone(),
                is_default: dto.is_default,
                mode: "openai_tts".to_string(),
            });
        }
        if voice_live::supports_live_voice(&dto) {
            live_backends.push(VoiceBackendOption {
                id: dto.id.clone(),
                name: dto.name.clone(),
                provider_type: dto.provider_type.clone(),
                model_id: dto.model_id.clone(),
                is_default: dto.is_default,
                mode: if dto.provider_type == "gemini" {
                    "gemini_live".to_string()
                } else {
                    "openai_realtime".to_string()
                },
            });
        }
    }

    let local_whisper = state.pilot.whisper.status().await;
    let local_tts = state.local_tts.status().await;
    let kokoro_tts = state.kokoro_tts.status().await;

    Ok(Json(VoiceCapabilitiesResp {
        stt_available: local_whisper.installed || !stt_backends.is_empty(),
        tts_available: kokoro_tts.installed || local_tts.installed_count > 0 || !tts_backends.is_empty(),
        live_available: !live_backends.is_empty(),
        stt_backends,
        tts_backends,
        live_backends,
        local_whisper,
        local_tts,
        kokoro_tts,
    }))
}

async fn get_local_tts_voices(State(state): State<AppState>) -> Json<LocalTtsStatusDto> {
    Json(state.local_tts.status().await)
}

async fn get_edge_tts_voices() -> Json<Vec<edge_tts::EdgeVoiceDto>> {
    Json(edge_tts::list_voices().await)
}

async fn get_kokoro_status(State(state): State<AppState>) -> Json<KokoroTtsStatusDto> {
    Json(state.kokoro_tts.status().await)
}

async fn post_kokoro_install(
    State(state): State<AppState>,
) -> Result<Json<KokoroTtsStatusDto>, AppError> {
    let status = state
        .kokoro_tts
        .start_install()
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(status))
}

async fn delete_kokoro(State(state): State<AppState>) -> Result<Json<KokoroTtsStatusDto>, AppError> {
    let status = state
        .kokoro_tts
        .remove()
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(status))
}

async fn post_local_tts_install(
    State(state): State<AppState>,
    Json(req): Json<InstallLocalVoiceReq>,
) -> Result<Json<LocalTtsStatusDto>, AppError> {
    let status = state
        .local_tts
        .start_install(req.voice_id.trim())
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(status))
}

async fn delete_local_tts_voice(
    State(state): State<AppState>,
    Path(voice_id): Path<String>,
) -> Result<Json<LocalTtsStatusDto>, AppError> {
    let status = state
        .local_tts
        .remove_voice(voice_id.trim())
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    Ok(Json(status))
}

async fn resolve_stt_backend(
    state: &AppState,
    requested_provider_id: Option<&str>,
) -> Result<(ResolvedBackend, &'static str), AppError> {
    let rows = load_active_backend_rows(state).await?;
    let dtos: Vec<(usize, ProviderDto)> = rows
        .iter()
        .enumerate()
        .map(|(idx, r)| (idx, ai_backend::row_to_provider_dto(r)))
        .collect();

    if let Some(pid) = requested_provider_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some((idx, dto)) = dtos.iter().find(|(_, d)| d.id == pid) {
            // If the chat backend delegates audio to a proxy backend, honor that first.
            if let Some(proxy_id) = dto
                .audio_proxy_backend_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                if let Some((p_idx, p_dto)) = dtos.iter().find(|(_, d)| d.id == proxy_id) {
                    if let Some(mode) = classify_stt_mode(p_dto) {
                        let resolved = ai_backend::row_to_resolved(state, &rows[*p_idx]).await;
                        return Ok((resolved, mode));
                    }
                }
            }
            if let Some(mode) = classify_stt_mode(dto) {
                let resolved = ai_backend::row_to_resolved(state, &rows[*idx]).await;
                return Ok((resolved, mode));
            }
        }
    }

    // Priority 1: dedicated Whisper / STT model.
    if let Some((idx, _)) = dtos
        .iter()
        .find(|(_, d)| d.provider_type != "orchestrator" && is_whisper_like_model(&d.model_id))
    {
        let resolved = ai_backend::row_to_resolved(state, &rows[*idx]).await;
        return Ok((resolved, "whisper"));
    }

    // Priority 2: audio-capable multimodal backend (Gemini, GPT-4o-audio, etc.).
    // Prefer default first, then fast audio models (flash / mini).
    let multimodal_candidates: Vec<(usize, &ProviderDto)> = dtos
        .iter()
        .filter(|(_, d)| d.provider_type != "orchestrator" && d.supports_audio)
        .map(|(i, d)| (*i, d))
        .collect();
    if let Some((idx, _)) = multimodal_candidates
        .iter()
        .find(|(_, d)| d.is_default)
        .or_else(|| {
            multimodal_candidates.iter().find(|(_, d)| {
                let m = d.model_id.to_ascii_lowercase();
                m.contains("flash") || m.contains("mini")
            })
        })
        .or_else(|| multimodal_candidates.first())
    {
        let resolved = ai_backend::row_to_resolved(state, &rows[*idx]).await;
        return Ok((resolved, "multimodal"));
    }

    // Priority 3: OpenAI or Groq API-key backend via /audio/transcriptions.
    if let Some((idx, _)) = dtos.iter().find(|(_, d)| supports_whisper_endpoint(d)) {
        let resolved = ai_backend::row_to_resolved(state, &rows[*idx]).await;
        return Ok((resolved, "whisper"));
    }

    Err(AppError::bad_request(
        "No audio-capable AI backend is configured. Enable an audio-capable model (e.g. Gemini, GPT-4o, OpenAI, or Groq) in Settings -> AI Backends.",
    ))
}

async fn transcribe_via_whisper(
    backend: &ResolvedBackend,
    audio_bytes: &[u8],
    mime: &str,
    language: Option<&str>,
    prompt: Option<&str>,
) -> Result<(String, String), AppError> {
    let url = endpoint_for(backend, "/audio/transcriptions")?;
    let model = if is_whisper_like_model(&backend.model_id) {
        backend.model_id.clone()
    } else if backend.provider_type == "groq" {
        "whisper-large-v3-turbo".to_string()
    } else {
        "whisper-1".to_string()
    };

    let ext = if mime.contains("mp3") || mime.contains("mpeg") {
        "mp3"
    } else if mime.contains("ogg") {
        "ogg"
    } else if mime.contains("webm") {
        "webm"
    } else {
        "wav"
    };
    let filename = format!("recording.{ext}");
    let boundary = format!("----vcoreVoiceBoundary{}", vcore_core::new_uuid_v7().replace('-', ""));
    let lang_iso = normalize_lang_iso(language);
    let body = build_whisper_multipart(
        &boundary,
        audio_bytes,
        &filename,
        mime,
        &model,
        lang_iso.as_deref(),
        prompt,
    );

    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(backend.timeout_ms.unwrap_or(60_000).clamp(15_000, 120_000)))
        .build()
        .map_err(|e| AppError::internal(format!("HTTP client error: {e}")))?;

    let mut req = client
        .post(&url)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(body);
    if !backend.api_key.trim().is_empty() {
        req = req.bearer_auth(backend.api_key.trim());
    }
    if let Some(headers) = &backend.custom_headers {
        for (k, v) in headers {
            req = req.header(k.as_str(), v.as_str());
        }
    }

    let resp = req
        .send()
        .await
        .map_err(|e| AppError::internal(format!("Transcription request failed: {e}")))?;
    let status = resp.status();
    let text_body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let preview: String = text_body.chars().take(280).collect();
        return Err(AppError::bad_request(format!(
            "Transcription failed ({}): {}",
            status.as_u16(),
            preview
        )));
    }

    let parsed = serde_json::from_str::<Value>(&text_body)
        .ok()
        .and_then(|v| v.get("text").and_then(|t| t.as_str()).map(|s| s.to_string()))
        .unwrap_or(text_body);
    Ok((parsed.trim().to_string(), model))
}

async fn transcribe_via_multimodal(
    backend: &ResolvedBackend,
    audio_b64: &str,
    mime: &str,
    language: Option<&str>,
    prompt: Option<&str>,
) -> Result<(String, String), AppError> {
    let mut system_prompt = DICTATION_SYSTEM_PROMPT.to_string();
    if let Some(lang) = language.map(str::trim).filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto")) {
        system_prompt.push_str(&format!("\nPreferred spoken language hint: {lang}."));
    }
    if let Some(ctx) = prompt.map(str::trim).filter(|s| !s.is_empty()) {
        system_prompt.push_str(&format!("\nDomain vocabulary hint: {ctx}"));
    }

    let ext = if mime.contains("mp3") || mime.contains("mpeg") {
        "mp3"
    } else {
        "wav"
    };
    let data_url = format!("data:{mime};base64,{audio_b64}");
    let llm_req = LlmRequest {
        provider_type: backend.provider_type.clone(),
        api_type: backend.api_type,
        base_url: backend.base_url.clone(),
        use_full_url: backend.use_full_url,
        api_key: backend.api_key.clone(),
        model_id: backend.model_id.clone(),
        system_prompt,
        messages: vec![ChatMessage::user(format!(
            "Transcribe this voice recording verbatim.\n![recording.{ext}]({data_url})"
        ))],
        tools: Vec::new(),
        // Disable heavy reasoning for dictation so latency stays low.
        thinking_level: Some("off".to_string()),
        thinking_profile: backend.thinking_profile.clone(),
        max_tokens: Some(1024),
        temperature: Some(0.0),
        top_p: None,
        seed: None,
        timeout_ms: Some(backend.timeout_ms.unwrap_or(45_000).clamp(15_000, 90_000)),
        custom_headers: backend.custom_headers.clone(),
        prompt_cache_key: None,
    };

    let client = LlmClient::new();
    let raw = match client.complete_text(llm_req.clone()).await {
        Ok(text) => text,
        Err(first_err) => {
            let err_str = first_err.to_string();
            let err_lower = err_str.to_ascii_lowercase();
            let should_retry_responses = backend.api_type == vcore_llm::WireApiType::ChatCompletions
                && (err_lower.contains("input_audio")
                    || err_lower.contains("not portable")
                    || err_lower.contains("audio_url"));
            if should_retry_responses {
                let mut retry_req = llm_req;
                retry_req.api_type = vcore_llm::WireApiType::Responses;
                if let Some(ref base) = retry_req.base_url {
                    let trimmed = base.trim_end_matches('/');
                    if let Some(stripped) = trimmed.strip_suffix("/chat/completions") {
                        retry_req.base_url = Some(stripped.to_string());
                        retry_req.use_full_url = false;
                    }
                }
                client
                    .complete_text(retry_req)
                    .await
                    .map_err(|e| AppError::bad_request(format!("Audio transcription failed: {e}")))?
            } else {
                return Err(AppError::bad_request(format!(
                    "Audio transcription failed: {first_err}"
                )));
            }
        }
    };

    let cleaned = sanitize_transcript(&raw);
    Ok((cleaned, backend.model_id.clone()))
}

pub(crate) fn sanitize_transcript(raw: &str) -> String {
    // Single source of truth in `vcore_pilot::voice_guard` (shared with Pilot).
    vcore_pilot::voice_guard::sanitize_transcript(raw)
}

async fn transcribe_audio(
    State(state): State<AppState>,
    Json(req): Json<TranscribeReq>,
) -> Result<Json<TranscribeResp>, AppError> {
    let raw_b64 = req.audio_base64.trim();
    if raw_b64.is_empty() {
        return Err(AppError::bad_request("Empty audio recording."));
    }
    let clean_b64 = raw_b64
        .split_once(";base64,")
        .map(|(_, b)| b)
        .unwrap_or(raw_b64)
        .trim();
    let audio_bytes = base64::engine::general_purpose::STANDARD
        .decode(clean_b64)
        .map_err(|_| AppError::bad_request("Invalid base64 audio payload."))?;
    if audio_bytes.is_empty() {
        return Err(AppError::bad_request("Audio recording is empty."));
    }
    if audio_bytes.len() > MAX_AUDIO_BYTES {
        return Err(AppError::bad_request(format!(
            "Audio recording exceeds the {} MB limit.",
            MAX_AUDIO_BYTES / (1024 * 1024)
        )));
    }

    let mime = req
        .mime
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("audio/wav");

    let engine = req
        .engine
        .as_deref()
        .map(str::trim)
        .unwrap_or("auto")
        .to_ascii_lowercase();
    let has_explicit_provider = req
        .provider_id
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty());
    let started = Instant::now();

    // Local Whisper offline fast path (~260ms):
    // - Explicit `engine == "local_whisper"` always uses local Whisper.
    // - `engine == "auto"` uses local Whisper whenever it is installed and the user didn't pin a specific cloud STT backend.
    if engine == "local_whisper" || (engine == "auto" && !has_explicit_provider) {
        let lw_status = state.pilot.whisper.status().await;
        if lw_status.installed {
            let lang_iso = normalize_lang_iso(req.language.as_deref());
            match state
                .pilot
                .whisper
                .transcribe_wav(audio_bytes.clone(), lang_iso.as_deref())
                .await
            {
                Ok(text) => {
                    return Ok(Json(TranscribeResp {
                        text: sanitize_transcript(&text),
                        provider_id: "local-whisper".to_string(),
                        provider_name: "Local Whisper (Offline)".to_string(),
                        model_id: lw_status.model_name,
                        mode: "local_whisper".to_string(),
                        duration_ms: started.elapsed().as_millis() as u64,
                    }));
                }
                Err(e) if engine == "local_whisper" => {
                    return Err(AppError::bad_request(format!(
                        "Local Whisper transcription failed: {e}"
                    )));
                }
                Err(_) => {
                    // Auto mode falls through smoothly to cloud AI backend.
                }
            }
        } else if engine == "local_whisper" {
            return Err(AppError::bad_request(
                "Local Whisper is not installed yet. Download it (~60 MB) in Settings -> Voice & Audio or Settings -> VCORE Pilot.",
            ));
        }
    }

    let (backend, mode) = resolve_stt_backend(&state, req.provider_id.as_deref()).await?;
    let (text, model_id) = match mode {
        "whisper" => {
            transcribe_via_whisper(
                &backend,
                &audio_bytes,
                mime,
                req.language.as_deref(),
                req.prompt.as_deref(),
            )
            .await?
        }
        _ => {
            transcribe_via_multimodal(
                &backend,
                clean_b64,
                mime,
                req.language.as_deref(),
                req.prompt.as_deref(),
            )
            .await?
        }
    };

    Ok(Json(TranscribeResp {
        text: sanitize_transcript(&text),
        provider_id: backend.id,
        provider_name: backend.name,
        model_id,
        mode: mode.to_string(),
        duration_ms: started.elapsed().as_millis() as u64,
    }))
}

async fn resolve_tts_backend(
    state: &AppState,
    requested_provider_id: Option<&str>,
) -> Result<ResolvedBackend, AppError> {
    let rows = load_active_backend_rows(state).await?;
    let dtos: Vec<(usize, ProviderDto)> = rows
        .iter()
        .enumerate()
        .map(|(idx, r)| (idx, ai_backend::row_to_provider_dto(r)))
        .collect();

    if let Some(pid) = requested_provider_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some((idx, dto)) = dtos.iter().find(|(_, d)| d.id == pid) {
            if dto.provider_type != "orchestrator" {
                return Ok(ai_backend::row_to_resolved(state, &rows[*idx]).await);
            }
        }
    }

    // Prefer dedicated TTS models first, then active OpenAI API-key backend.
    if let Some((idx, _)) = dtos
        .iter()
        .find(|(_, d)| supports_tts_endpoint(d) && is_tts_like_model(&d.model_id))
        .or_else(|| dtos.iter().find(|(_, d)| supports_tts_endpoint(d)))
    {
        return Ok(ai_backend::row_to_resolved(state, &rows[*idx]).await);
    }

    Err(AppError::bad_request(
        "No AI Text-to-Speech backend configured. Switch TTS Engine to System Neural Voices or add an OpenAI API key in Settings -> AI Backends.",
    ))
}

async fn speak_audio(
    State(state): State<AppState>,
    Json(req): Json<SpeakReq>,
) -> Result<Response, AppError> {
    let text = req.text.trim();
    if text.is_empty() {
        return Err(AppError::bad_request("Text to speak is empty."));
    }
    let clipped: String = text.chars().take(MAX_TTS_CHARS).collect();
    let speed = req.speed.unwrap_or(1.0).clamp(0.5, 2.0);
    let engine = req
        .engine
        .as_deref()
        .map(str::trim)
        .unwrap_or("auto")
        .to_ascii_lowercase();

    // Free Microsoft Edge Neural TTS path (300+ voices across 100+ languages, zero API key):
    // Streams MP3 chunks directly over HTTP chunked transfer as soon as the first frame arrives.
    if engine == "edge_neural" {
        let rx = edge_tts::synthesize_mp3_stream(
            &clipped,
            req.voice.as_deref(),
            req.language.as_deref(),
            speed,
        )
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
        let stream = futures_util::stream::unfold(rx, |mut rx| async move {
            rx.recv().await.map(|item| (item, rx))
        });
        return Ok((
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, "audio/mpeg".to_string()),
                (header::CACHE_CONTROL, "no-store".to_string()),
            ],
            axum::body::Body::from_stream(stream),
        )
            .into_response());
    }

    // Offline Kokoro-82M Neural TTS (Sherpa-ONNX, 100% local, ultra-natural):
    if engine == "kokoro" {
        let wav_bytes = state
            .kokoro_tts
            .synthesize_wav(&clipped, req.voice.as_deref(), req.language.as_deref(), speed)
            .await
            .map_err(|e| AppError::bad_request(e.to_string()))?;
        return Ok((
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, "audio/wav".to_string()),
                (header::CACHE_CONTROL, "no-store".to_string()),
            ],
            wav_bytes,
        )
            .into_response());
    }

    // Offline Local Neural TTS (Piper) path:
    // - Explicit `engine == "local_piper"` always synthesizes offline via Piper.
    // - `engine == "auto"` uses Piper when an installed voice matches `voice` or `language`
    //   and the caller didn't explicitly pin a cloud TTS provider.
    let has_explicit_provider = req
        .provider_id
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty());
    if engine == "local_piper"
        || (engine == "auto"
            && !has_explicit_provider
            && state
                .local_tts
                .pick_installed_voice(req.voice.as_deref(), req.language.as_deref())
                .is_some())
    {
        match state
            .local_tts
            .synthesize_wav(&clipped, req.voice.as_deref(), req.language.as_deref(), speed)
            .await
        {
            Ok(wav_bytes) => {
                return Ok((
                    StatusCode::OK,
                    [
                        (header::CONTENT_TYPE, "audio/wav".to_string()),
                        (header::CACHE_CONTROL, "no-store".to_string()),
                    ],
                    wav_bytes,
                )
                    .into_response());
            }
            Err(e) if engine == "local_piper" => {
                return Err(AppError::bad_request(e.to_string()));
            }
            Err(_) => {
                // Auto falls through to cloud TTS if available.
            }
        }
    }

    let backend = resolve_tts_backend(&state, req.provider_id.as_deref()).await?;
    let url = endpoint_for(&backend, "/audio/speech")?;

    let model = req
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            if is_tts_like_model(&backend.model_id) {
                backend.model_id.clone()
            } else {
                "gpt-4o-mini-tts".to_string()
            }
        });
    let voice = req
        .voice
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("nova");

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|e| AppError::internal(format!("HTTP client error: {e}")))?;

    let mut http_req = client.post(&url).json(&serde_json::json!({
        "model": model,
        "input": clipped,
        "voice": voice,
        "response_format": "mp3",
        "speed": speed,
    }));
    if !backend.api_key.trim().is_empty() {
        http_req = http_req.bearer_auth(backend.api_key.trim());
    }
    if let Some(headers) = &backend.custom_headers {
        for (k, v) in headers {
            http_req = http_req.header(k.as_str(), v.as_str());
        }
    }

    let resp = http_req
        .send()
        .await
        .map_err(|e| AppError::internal(format!("Speech synthesis request failed: {e}")))?;
    let status = resp.status();
    if !status.is_success() {
        let err_text = resp.text().await.unwrap_or_default();
        let preview: String = err_text.chars().take(240).collect();
        return Err(AppError::bad_request(format!(
            "Speech synthesis failed ({}): {}",
            status.as_u16(),
            preview
        )));
    }

    let content_type = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("audio/mpeg")
        .to_string();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| AppError::internal(format!("Failed reading audio stream: {e}")))?;

    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, content_type),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
        bytes,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whisper_multipart_contains_fields_and_bytes() {
        let bytes = b"RIFFtestWAVE";
        let payload = build_whisper_multipart(
            "bound123",
            bytes,
            "recording.wav",
            "audio/wav",
            "whisper-1",
            Some("id"),
            Some("VCORE"),
        );
        let as_str = String::from_utf8_lossy(&payload);
        assert!(as_str.contains("name=\"model\"\r\n\r\nwhisper-1"));
        assert!(as_str.contains("name=\"language\"\r\n\r\nid"));
        assert!(as_str.contains("name=\"prompt\"\r\n\r\nVCORE"));
        assert!(as_str.contains("filename=\"recording.wav\""));
        assert!(as_str.contains("RIFFtestWAVE"));
        assert!(as_str.ends_with("--bound123--\r\n"));
    }

    #[test]
    fn reject_sound_cues_but_keep_speech() {
        for noise in ["[suara kecil]", "(Suara kecil.)", "[Selamat tinggal]!", "[noise] (musik) [suara kecil]", "…"] {
            assert_eq!(sanitize_transcript(noise), "");
        }
        for speech in ["Selamat tinggal.", "suara kecil", "你好"] {
            assert_eq!(sanitize_transcript(speech), speech);
        }
        assert_eq!(sanitize_transcript("(gemuruh mesin) buka YouTube"), "buka YouTube");
        assert_eq!(sanitize_transcript("[project] buat laporan"), "buat laporan");
        assert_eq!(sanitize_transcript("(musik) buka YouTube [suara kecil]"), "buka YouTube");
    }

    #[test]
    fn normalize_lang_extracts_iso_code() {
        assert_eq!(normalize_lang_iso(Some("id-ID")).as_deref(), Some("id"));
        assert_eq!(normalize_lang_iso(Some("en_US")).as_deref(), Some("en"));
        assert_eq!(normalize_lang_iso(Some("auto")), None);
        assert_eq!(normalize_lang_iso(Some("")), None);
    }

    #[test]
    fn endpoint_strips_chat_suffix() {
        let mut b = ResolvedBackend {
            id: "1".into(),
            name: "OpenAI".into(),
            provider_type: "openai".into(),
            api_type: vcore_llm::WireApiType::ChatCompletions,
            base_url: Some("https://api.openai.com/v1/chat/completions".into()),
            use_full_url: false,
            api_key: "sk-test".into(),
            model_id: "gpt-4o".into(),
            custom_headers: None,
            max_tokens: None,
            temperature: None,
            top_p: None,
            seed: None,
            thinking_level: None,
            thinking_profile: None,
            timeout_ms: None,
            default_instruction: None,
        };
        assert_eq!(
            endpoint_for(&b, "/audio/transcriptions").unwrap(),
            "https://api.openai.com/v1/audio/transcriptions"
        );
        b.base_url = None;
        assert_eq!(
            endpoint_for(&b, "/audio/speech").unwrap(),
            "https://api.openai.com/v1/audio/speech"
        );
    }
}
