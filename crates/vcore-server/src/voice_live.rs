//! Native Speech-to-Speech Live Voice Mode bridge for VCORE Chat:
//! Upgrades `GET /api/ai-cowork/voice/live` to a WebSocket and bridges real-time
//! bidirectional PCM16 audio directly to Gemini Live (`models/gemini-live-1`) or
//! OpenAI Realtime (`gpt-realtime`), seeding thread context and persisting spoken
//! transcripts back into `cowork_messages` + Socket.IO.

use axum::{
    extract::{
        ws::{Message as ClientWsMsg, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    response::Response,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{sqlite::SqliteRow, Row};
use tokio_tungstenite::tungstenite::Message as UpstreamWsMsg;
use vcore_agent::ResolvedBackend;
use vcore_core::ProviderDto;

use crate::{ai_backend, AppState, MessageDto};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveVoiceQuery {
    pub thread_id: Option<String>,
    pub provider_id: Option<String>,
    pub voice: Option<String>,
    pub language: Option<String>,
    pub assistant_code: Option<String>,
}

pub(crate) fn live_voice_name<'a>(provider: &str, voice: Option<&'a str>) -> &'a str {
    let selected = voice.map(str::trim).unwrap_or_default();
    let openai = matches!(selected, "alloy" | "ash" | "ballad" | "coral" | "echo" | "sage" | "shimmer" | "verse");
    match provider {
        "openai" if openai => selected,
        "openai" => "alloy",
        _ if selected.is_empty() || openai || matches!(selected, "nova" | "onyx") => "Fola",
        _ => selected,
    }
}

pub fn supports_live_voice(dto: &ProviderDto) -> bool {
    if !dto.is_active || dto.provider_type == "orchestrator" {
        return false;
    }
    if dto.auth_mode != "api_key" || !dto.has_api_key {
        return false;
    }
    matches!(dto.provider_type.as_str(), "gemini" | "openai")
}

pub async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    Query(query): Query<LiveVoiceQuery>,
) -> Response {
    ws.on_upgrade(move |socket| handle_live_socket(socket, state, query))
}

async fn resolve_live_backend(
    state: &AppState,
    requested_provider_id: Option<&str>,
) -> Option<(ResolvedBackend, ProviderDto)> {
    let rows: Vec<SqliteRow> = sqlx::query(
        "SELECT b.*, g.oauth_json_encrypted AS group_oauth_json_encrypted, \
         g.oauth_account AS group_oauth_account, g.oauth_expires_at AS group_oauth_expires_at \
         FROM ai_backend_configs b \
         LEFT JOIN ai_provider_groups g ON g.id = b.group_id \
         WHERE b.is_active = 1 \
         ORDER BY b.is_default DESC, b.created_at ASC",
    )
    .fetch_all(state.db.pool())
    .await
    .ok()?;

    let dtos: Vec<(usize, ProviderDto)> = rows
        .iter()
        .enumerate()
        .map(|(idx, r)| (idx, ai_backend::row_to_provider_dto(r)))
        .collect();

    let picked = requested_provider_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|pid| {
            dtos.iter()
                .find(|(_, d)| d.id == pid && supports_live_voice(d))
                .map(|(i, _)| *i)
        })
        .or_else(|| {
            dtos.iter()
                .find(|(_, d)| supports_live_voice(d) && d.is_default)
                .map(|(i, _)| *i)
        })
        .or_else(|| {
            dtos.iter()
                .find(|(_, d)| supports_live_voice(d))
                .map(|(i, _)| *i)
        })?;

    let resolved = ai_backend::row_to_resolved(state, &rows[picked]).await;
    Some((resolved, dtos[picked].1.clone()))
}

async fn build_live_system_prompt(
    state: &AppState,
    thread_id: Option<&str>,
    assistant_code: Option<&str>,
    language: Option<&str>,
) -> (String, String, String) {
    let mut assistant_name = "VCORE AI".to_string();
    let mut assistant_id = assistant_code
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("vcore")
        .to_string();
    let mut persona = String::new();

    if let Some(code) = assistant_code.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(Some(row)) = sqlx::query(
            "SELECT code, name, system_prompt FROM cowork_assistants WHERE code = ? LIMIT 1",
        )
        .bind(code)
        .fetch_optional(state.db.pool())
        .await
        {
            if let Ok(n) = row.try_get::<String, _>("name") {
                if !n.trim().is_empty() {
                    assistant_name = n;
                }
            }
            if let Ok(c) = row.try_get::<String, _>("code") {
                assistant_id = c;
            }
            if let Ok(sp) = row.try_get::<String, _>("system_prompt") {
                persona = sp.chars().take(1200).collect();
            }
        }
    }

    let mut prompt = format!(
        "You are {assistant_name}, speaking in a live, real-time voice conversation inside VCORE Cowork Desktop.\n\
         Voice style rules:\n\
         - Speak naturally, warmly, and concisely like a real human collaborator (typically 1-4 spoken sentences unless the user asks for depth).\n\
         - Never read out raw markdown symbols, code fences, bullet syntax, or long URLs.\n\
         - Match the user's spoken language seamlessly (Indonesian, English, or mixed).\n\
         - Ignore ambient noise, background sounds, and sound annotations like (suara air) or [noise]; do not reply to them - wait for clear spoken words.\n"
    );

    if let Some(lang) = language
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"))
    {
        prompt.push_str(&format!("- Preferred language hint: {lang}.\n"));
    }

    if !persona.trim().is_empty() {
        prompt.push_str("\nAssistant persona:\n");
        prompt.push_str(persona.trim());
        prompt.push('\n');
    }

    if let Some(tid) = thread_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(rows) = sqlx::query(
            "SELECT sender_type, sender_name, content FROM cowork_transcript \
             WHERE thread_id = ? AND deleted_at IS NULL \
             ORDER BY created_at DESC LIMIT 10",
        )
        .bind(tid)
        .fetch_all(state.db.pool())
        .await
        {
            if !rows.is_empty() {
                prompt.push_str("\nRecent conversation context (oldest to newest):\n");
                for row in rows.into_iter().rev() {
                    let stype: String = row.try_get("sender_type").unwrap_or_default();
                    let sname: String = row.try_get("sender_name").unwrap_or_default();
                    let content: String = row.try_get("content").unwrap_or_default();
                    let snippet: String = content.trim().chars().take(360).collect();
                    if !snippet.is_empty() {
                        let label = if stype == "user" {
                            "User".to_string()
                        } else if !sname.trim().is_empty() {
                            sname
                        } else {
                            assistant_name.clone()
                        };
                        prompt.push_str(&format!("- {label}: {snippet}\n"));
                    }
                }
            }
        }
    }

    (prompt, assistant_id, assistant_name)
}

async fn persist_live_message(
    state: &AppState,
    thread_id: &str,
    sender_type: &str,
    sender_id: &str,
    sender_name: &str,
    content: &str,
) {
    let trimmed = content.trim();
    if trimmed.is_empty() || thread_id.trim().is_empty() {
        return;
    }

    let id = vcore_core::new_uuid_v7();
    let now = chrono::Utc::now().to_rfc3339();
    let res = sqlx::query(
        r#"
        INSERT INTO cowork_messages (id, thread_id, sender_type, sender_id, sender_name, content, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 'sent', ?)
        "#,
    )
    .bind(&id)
    .bind(thread_id)
    .bind(sender_type)
    .bind(sender_id)
    .bind(sender_name)
    .bind(trimmed)
    .bind(&now)
    .execute(state.db.pool())
    .await;

    if res.is_err() {
        return;
    }

    let _ = sqlx::query("UPDATE cowork_threads SET last_message_at = ?, updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&now)
        .bind(thread_id)
        .execute(state.db.pool())
        .await;

    let dto = MessageDto {
        id,
        thread_id: thread_id.to_string(),
        sender_type: sender_type.to_string(),
        sender_id: Some(sender_id.to_string()),
        sender_name: sender_name.to_string(),
        content: trimmed.to_string(),
        content_type: "text".into(),
        status: "sent".into(),
        metadata_json: None,
        tool_calls_json: None,
        usage_json: None,
        reply_to_id: None,
        forwarded_from: None,
        edited_at: None,
        deleted_at: None,
        created_at: now,
    };

    if let Some(ref io) = state.io {
        if let Some(ns) = io.of("/cowork") {
            let _ = ns.to(format!("thread:{thread_id}")).emit("message:new", &dto);
        }
        if let Some(ns) = io.of("/cowork") {
            let _ = ns.emit(
                "cowork:thread-updated",
                &json!({ "threadId": thread_id, "type": "ai" }),
            );
        }
    }
}

async fn send_client_json(
    tx: &mut futures_util::stream::SplitSink<WebSocket, ClientWsMsg>,
    val: Value,
) -> bool {
    tx.send(ClientWsMsg::Text(val.to_string())).await.is_ok()
}

async fn handle_live_socket(socket: WebSocket, state: AppState, query: LiveVoiceQuery) {
    let (mut client_tx, mut client_rx) = socket.split();

    let Some((backend, dto)) = resolve_live_backend(&state, query.provider_id.as_deref()).await
    else {
        let _ = send_client_json(
            &mut client_tx,
            json!({
                "type": "error",
                "message": "No Gemini or OpenAI API-key backend is configured for Native Live Voice Mode."
            }),
        )
        .await;
        return;
    };

    let (system_prompt, assistant_id, assistant_name) = build_live_system_prompt(
        &state,
        query.thread_id.as_deref(),
        query.assistant_code.as_deref(),
        query.language.as_deref(),
    )
    .await;

    let thread_id = query
        .thread_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    if backend.provider_type == "gemini" {
        bridge_gemini_live(
            &state,
            &backend,
            &dto,
            &system_prompt,
            query.voice.as_deref(),
            thread_id,
            &assistant_id,
            &assistant_name,
            &mut client_tx,
            &mut client_rx,
        )
        .await;
    } else {
        bridge_openai_realtime(
            &state,
            &backend,
            &dto,
            &system_prompt,
            query.voice.as_deref(),
            thread_id,
            &assistant_id,
            &assistant_name,
            &mut client_tx,
            &mut client_rx,
        )
        .await;
    }
}

#[allow(clippy::too_many_arguments)]
async fn bridge_gemini_live(
    state: &AppState,
    backend: &ResolvedBackend,
    dto: &ProviderDto,
    system_prompt: &str,
    voice: Option<&str>,
    thread_id: Option<String>,
    assistant_id: &str,
    assistant_name: &str,
    client_tx: &mut futures_util::stream::SplitSink<WebSocket, ClientWsMsg>,
    client_rx: &mut futures_util::stream::SplitStream<WebSocket>,
) {
    let model = if backend.model_id.contains("live") {
        backend.model_id.clone()
    } else {
        "models/gemini-live-1".to_string()
    };
    let model_ref = if model.starts_with("models/") {
        model.clone()
    } else {
        format!("models/{model}")
    };
    let voice_name = live_voice_name("gemini", voice);

    let url = format!(
        "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key={}",
        backend.api_key.trim()
    );

    let upstream = match tokio_tungstenite::connect_async(&url).await {
        Ok((ws, _)) => ws,
        Err(e) => {
            let _ = send_client_json(
                client_tx,
                json!({
                    "type": "error",
                    "message": format!("Could not connect to Gemini Live: {e}")
                }),
            )
            .await;
            return;
        }
    };

    let (mut up_tx, mut up_rx) = upstream.split();

    let setup = json!({
        "setup": {
            "model": model_ref,
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "speechConfig": {
                    "voiceConfig": {
                        "prebuiltVoiceConfig": {
                            "voiceName": voice_name
                        }
                    }
                }
            },
            "systemInstruction": {
                "parts": [{ "text": system_prompt }]
            },
            "inputAudioTranscription": {},
            "outputAudioTranscription": {}
        }
    });

    if let Err(e) = up_tx.send(UpstreamWsMsg::Text(setup.to_string().into())).await {
        let _ = send_client_json(
            client_tx,
            json!({ "type": "error", "message": format!("Gemini Live setup failed: {e}") }),
        )
        .await;
        return;
    }

    if !send_client_json(
        client_tx,
        json!({
            "type": "ready",
            "provider": "gemini",
            "providerId": dto.id,
            "providerName": dto.name,
            "modelId": model_ref,
            "voice": voice_name,
            "inputSampleRate": 16000,
            "outputSampleRate": 24000,
        }),
    )
    .await
    {
        return;
    }

    let mut cur_user_transcript = String::new();
    let mut cur_ai_transcript = String::new();

    loop {
        tokio::select! {
            maybe_client = client_rx.next() => {
                let Some(Ok(msg)) = maybe_client else { break; };
                match msg {
                    ClientWsMsg::Text(txt) => {
                        let Ok(val) = serde_json::from_str::<Value>(&txt) else { continue; };
                        let kind = val.get("type").and_then(Value::as_str).unwrap_or("");
                        match kind {
                            "audio" => {
                                if let Some(b64) = val.get("data").and_then(Value::as_str) {
                                    let payload = json!({
                                        "realtimeInput": {
                                            "mediaChunks": [{
                                                "mimeType": "audio/pcm;rate=16000",
                                                "data": b64
                                            }]
                                        }
                                    });
                                    if up_tx.send(UpstreamWsMsg::Text(payload.to_string().into())).await.is_err() {
                                        break;
                                    }
                                }
                            }
                            "text" => {
                                if let Some(t) = val.get("text").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                                    cur_user_transcript = t.to_string();
                                    let payload = json!({
                                        "clientContent": {
                                            "turns": [{
                                                "role": "user",
                                                "parts": [{ "text": t }]
                                            }],
                                            "turnComplete": true
                                        }
                                    });
                                    if up_tx.send(UpstreamWsMsg::Text(payload.to_string().into())).await.is_err() {
                                        break;
                                    }
                                }
                            }
                            "end_turn" => {
                                let payload = json!({
                                    "realtimeInput": { "audioStreamEnd": true }
                                });
                                let _ = up_tx.send(UpstreamWsMsg::Text(payload.to_string().into())).await;
                            }
                            "close" => break,
                            _ => {}
                        }
                    }
                    ClientWsMsg::Close(_) => break,
                    _ => {}
                }
            }
            maybe_up = up_rx.next() => {
                let Some(Ok(msg)) = maybe_up else { break; };
                let raw = match msg {
                    UpstreamWsMsg::Text(t) => t.to_string(),
                    UpstreamWsMsg::Binary(b) => String::from_utf8_lossy(&b).to_string(),
                    UpstreamWsMsg::Close(frame) => {
                        if let Some(f) = frame {
                            if !f.reason.is_empty() {
                                let _ = send_client_json(client_tx, json!({
                                    "type": "error",
                                    "message": format!("Gemini Live closed ({}): {}", f.code, f.reason)
                                })).await;
                            }
                        }
                        break;
                    }
                    _ => continue,
                };
                let Ok(val) = serde_json::from_str::<Value>(&raw) else { continue; };

                if let Some(err_msg) = val.pointer("/error/message").and_then(Value::as_str) {
                    let _ = send_client_json(client_tx, json!({ "type": "error", "message": err_msg })).await;
                    continue;
                }

                // Incoming user speech transcription
                if let Some(t) = val.pointer("/serverContent/inputTranscription/text").and_then(Value::as_str) {
                    if !t.is_empty() {
                        cur_user_transcript.push_str(t);
                        let _ = send_client_json(client_tx, json!({
                            "type": "user_transcript",
                            "delta": t,
                            "text": cur_user_transcript.trim(),
                            "final": false,
                        })).await;
                    }
                }

                if val.pointer("/serverContent/inputTranscription/finished").and_then(Value::as_bool) == Some(true) {
                    let _ = send_client_json(client_tx, json!({ "type": "thinking" })).await;
                }

                // Incoming model speech transcription
                if let Some(t) = val.pointer("/serverContent/outputTranscription/text").and_then(Value::as_str) {
                    if !t.is_empty() {
                        cur_ai_transcript.push_str(t);
                        let _ = send_client_json(client_tx, json!({
                            "type": "assistant_transcript",
                            "delta": t,
                            "text": cur_ai_transcript.trim(),
                            "final": false,
                        })).await;
                    }
                }

                // Model audio / text parts
                if let Some(parts) = val.pointer("/serverContent/modelTurn/parts").and_then(Value::as_array) {
                    for part in parts {
                        if let Some(data) = part.pointer("/inlineData/data").and_then(Value::as_str) {
                            if !data.is_empty() {
                                let _ = send_client_json(client_tx, json!({
                                    "type": "audio",
                                    "data": data,
                                    "sampleRate": 24000,
                                })).await;
                            }
                        }
                    }
                }

                // Barge-in / interrupted
                if val.pointer("/serverContent/interrupted").and_then(Value::as_bool) == Some(true) {
                    let _ = send_client_json(client_tx, json!({ "type": "interrupted" })).await;
                    cur_ai_transcript.clear();
                }

                // Turn complete -> finalize captions & sync to chat history
                if val.pointer("/serverContent/turnComplete").and_then(Value::as_bool) == Some(true) {
                    let u_text = crate::voice_routes::sanitize_transcript(&cur_user_transcript);
                    let a_text = cur_ai_transcript.trim().to_string();
                    cur_user_transcript.clear();
                    cur_ai_transcript.clear();

                    if !u_text.is_empty() {
                        let _ = send_client_json(client_tx, json!({
                            "type": "user_transcript",
                            "text": u_text,
                            "final": true,
                        })).await;
                    }
                    if !a_text.is_empty() {
                        let _ = send_client_json(client_tx, json!({
                            "type": "assistant_transcript",
                            "text": a_text,
                            "final": true,
                        })).await;
                    }
                    let _ = send_client_json(client_tx, json!({ "type": "turn_complete" })).await;

                    if let Some(ref tid) = thread_id {
                        if !u_text.is_empty() {
                            persist_live_message(state, tid, "user", "local", "User", &u_text).await;
                        }
                        if !a_text.is_empty() {
                            persist_live_message(state, tid, "assistant", assistant_id, assistant_name, &a_text).await;
                        }
                    }
                }
            }
        }
    }

    let _ = up_tx.close().await;
    let _ = send_client_json(client_tx, json!({ "type": "closed" })).await;
}

#[allow(clippy::too_many_arguments)]
async fn bridge_openai_realtime(
    state: &AppState,
    backend: &ResolvedBackend,
    dto: &ProviderDto,
    system_prompt: &str,
    voice: Option<&str>,
    thread_id: Option<String>,
    assistant_id: &str,
    assistant_name: &str,
    client_tx: &mut futures_util::stream::SplitSink<WebSocket, ClientWsMsg>,
    client_rx: &mut futures_util::stream::SplitStream<WebSocket>,
) {
    let model = if backend.model_id.contains("realtime") {
        backend.model_id.clone()
    } else {
        "gpt-realtime".to_string()
    };
    let voice_name = live_voice_name("openai", voice);

    let url = format!("wss://api.openai.com/v1/realtime?model={model}");
    let req = match tokio_tungstenite::tungstenite::http::Request::builder()
        .uri(&url)
        .header("Authorization", format!("Bearer {}", backend.api_key.trim()))
        .header("OpenAI-Beta", "realtime=v1")
        .body(())
    {
        Ok(r) => r,
        Err(e) => {
            let _ = send_client_json(
                client_tx,
                json!({ "type": "error", "message": format!("Invalid OpenAI Realtime request: {e}") }),
            )
            .await;
            return;
        }
    };

    let upstream = match tokio_tungstenite::connect_async(req).await {
        Ok((ws, _)) => ws,
        Err(e) => {
            let _ = send_client_json(
                client_tx,
                json!({ "type": "error", "message": format!("Could not connect to OpenAI Realtime: {e}") }),
            )
            .await;
            return;
        }
    };

    let (mut up_tx, mut up_rx) = upstream.split();

    let session_update = json!({
        "type": "session.update",
        "session": {
            "modalities": ["audio", "text"],
            "instructions": system_prompt,
            "voice": voice_name,
            "input_audio_format": "pcm16",
            "output_audio_format": "pcm16",
            "input_audio_transcription": { "model": "whisper-1" },
            "turn_detection": {
                "type": "server_vad",
                "threshold": 0.5,
                "prefix_padding_ms": 300,
                "silence_duration_ms": 650,
                "create_response": true,
                "interrupt_response": true
            }
        }
    });

    if let Err(e) = up_tx
        .send(UpstreamWsMsg::Text(session_update.to_string().into()))
        .await
    {
        let _ = send_client_json(
            client_tx,
            json!({ "type": "error", "message": format!("OpenAI Realtime setup failed: {e}") }),
        )
        .await;
        return;
    }

    if !send_client_json(
        client_tx,
        json!({
            "type": "ready",
            "provider": "openai",
            "providerId": dto.id,
            "providerName": dto.name,
            "modelId": model,
            "voice": voice_name,
            "inputSampleRate": 24000,
            "outputSampleRate": 24000,
        }),
    )
    .await
    {
        return;
    }

    let mut cur_ai_transcript = String::new();

    loop {
        tokio::select! {
            maybe_client = client_rx.next() => {
                let Some(Ok(msg)) = maybe_client else { break; };
                match msg {
                    ClientWsMsg::Text(txt) => {
                        let Ok(val) = serde_json::from_str::<Value>(&txt) else { continue; };
                        let kind = val.get("type").and_then(Value::as_str).unwrap_or("");
                        match kind {
                            "audio" => {
                                if let Some(b64) = val.get("data").and_then(Value::as_str) {
                                    let payload = json!({
                                        "type": "input_audio_buffer.append",
                                        "audio": b64
                                    });
                                    if up_tx.send(UpstreamWsMsg::Text(payload.to_string().into())).await.is_err() {
                                        break;
                                    }
                                }
                            }
                            "barge_in" => {
                                let _ = up_tx.send(UpstreamWsMsg::Text(json!({ "type": "response.cancel" }).to_string().into())).await;
                            }
                            "end_turn" => {
                                let _ = up_tx.send(UpstreamWsMsg::Text(json!({ "type": "input_audio_buffer.commit" }).to_string().into())).await;
                                let _ = up_tx.send(UpstreamWsMsg::Text(json!({ "type": "response.create" }).to_string().into())).await;
                            }
                            "text" => {
                                if let Some(t) = val.get("text").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                                    let item = json!({
                                        "type": "conversation.item.create",
                                        "item": {
                                            "type": "message",
                                            "role": "user",
                                            "content": [{ "type": "input_text", "text": t }]
                                        }
                                    });
                                    let _ = up_tx.send(UpstreamWsMsg::Text(item.to_string().into())).await;
                                    let _ = up_tx.send(UpstreamWsMsg::Text(json!({ "type": "response.create" }).to_string().into())).await;
                                }
                            }
                            "close" => break,
                            _ => {}
                        }
                    }
                    ClientWsMsg::Close(_) => break,
                    _ => {}
                }
            }
            maybe_up = up_rx.next() => {
                let Some(Ok(msg)) = maybe_up else { break; };
                let raw = match msg {
                    UpstreamWsMsg::Text(t) => t.to_string(),
                    UpstreamWsMsg::Binary(b) => String::from_utf8_lossy(&b).to_string(),
                    UpstreamWsMsg::Close(_) => break,
                    _ => continue,
                };
                let Ok(val) = serde_json::from_str::<Value>(&raw) else { continue; };
                let ev_type = val.get("type").and_then(Value::as_str).unwrap_or("");
                match ev_type {
                    "response.audio.delta" => {
                        if let Some(delta) = val.get("delta").and_then(Value::as_str) {
                            let _ = send_client_json(client_tx, json!({
                                "type": "audio",
                                "data": delta,
                                "sampleRate": 24000,
                            })).await;
                        }
                    }
                    "response.audio_transcript.delta" => {
                        if let Some(delta) = val.get("delta").and_then(Value::as_str) {
                            cur_ai_transcript.push_str(delta);
                            let _ = send_client_json(client_tx, json!({
                                "type": "assistant_transcript",
                                "delta": delta,
                                "text": cur_ai_transcript.trim(),
                                "final": false,
                            })).await;
                        }
                    }
                    "conversation.item.input_audio_transcription.completed" => {
                        if let Some(t) = val.get("transcript").and_then(Value::as_str).map(crate::voice_routes::sanitize_transcript).filter(|s| !s.is_empty()) {
                            let _ = send_client_json(client_tx, json!({
                                "type": "user_transcript",
                                "text": t,
                                "final": true,
                            })).await;
                            if let Some(ref tid) = thread_id {
                                persist_live_message(state, tid, "user", "local", "User", &t).await;
                            }
                        }
                    }
                    "response.created" => {
                        let _ = send_client_json(client_tx, json!({ "type": "thinking" })).await;
                    }
                    "input_audio_buffer.speech_started" => {
                        let _ = send_client_json(client_tx, json!({ "type": "interrupted" })).await;
                        cur_ai_transcript.clear();
                    }
                    "response.done" => {
                        let a_text = cur_ai_transcript.trim().to_string();
                        cur_ai_transcript.clear();
                        if !a_text.is_empty() {
                            let _ = send_client_json(client_tx, json!({
                                "type": "assistant_transcript",
                                "text": a_text,
                                "final": true,
                            })).await;
                            if let Some(ref tid) = thread_id {
                                persist_live_message(state, tid, "assistant", assistant_id, assistant_name, &a_text).await;
                            }
                        }
                        let _ = send_client_json(client_tx, json!({ "type": "turn_complete" })).await;
                    }
                    "error" => {
                        let err_msg = val
                            .pointer("/error/message")
                            .and_then(Value::as_str)
                            .unwrap_or("OpenAI Realtime error");
                        let _ = send_client_json(client_tx, json!({ "type": "error", "message": err_msg })).await;
                    }
                    _ => {}
                }
            }
        }
    }

    let _ = up_tx.close().await;
    let _ = send_client_json(client_tx, json!({ "type": "closed" })).await;
}
