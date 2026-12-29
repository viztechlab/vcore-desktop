//! Real-time live multimodal streaming sessions for Gemini Live & OpenAI Realtime
//! (OpenSky `gemini.js` & `realtime.js` parity).
//! Streams microphone PCM audio + ~1 FPS screen frames over WebSocket and delivers
//! `desktop` tool calls directly into PilotEngine's Safety Guard.

use crate::capture::capture_display;
use crate::types::{DesktopStep, DisplayInfo};
use anyhow::{anyhow, Result};
use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::time::Duration;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone)]
pub enum LiveInbound {
    Thinking,
    /// Base64 PCM16 at 24 kHz. Empty data interrupts queued speech.
    Audio(String),
    TextDelta(String),
    TurnComplete,
    /// Assistant requested a batch of desktop actions to execute via Guard.
    DesktopToolCall {
        call_id: String,
        steps: Vec<DesktopStep>,
    },
    Error(String),
    Closed,
}

#[derive(Debug, Clone)]
pub enum LiveOutbound {
    /// Native-rate mono PCM16 audio chunk (base64 encoded).
    AudioPcm16(String),
    /// Text message / instruction injected into the live session.
    Text(String),
    /// Result of a `desktop` tool call + fresh post-action screenshot (base64 PNG).
    ToolResponse {
        interrupted: bool,
        call_id: String,
        result_text: String,
        fresh_png_b64: Option<String>,
    },
}

#[derive(Debug, Clone)]
pub struct LiveSessionConfig {
    pub provider_type: String, // "gemini" | "openai"
    pub api_key: String,
    pub model_id: String,
    pub voice: String,
    pub system_prompt: String,
    pub desktop_tool_schema: Value,
    pub display: DisplayInfo,
    #[cfg(test)]
    pub mock_endpoint: Option<String>,
}

/// Start a live WebSocket multimodal session (Gemini Live or OpenAI Realtime).
/// Returns `(outbound_tx, inbound_rx)`. Dropping or cancelling `cancel` immediately closes the socket (STOP-2).
pub async fn start_live_session(
    cfg: LiveSessionConfig,
    cancel: CancellationToken,
) -> Result<(mpsc::Sender<LiveOutbound>, mpsc::Receiver<LiveInbound>)> {
    let (out_tx, out_rx) = mpsc::channel::<LiveOutbound>(64);
    let (in_tx, in_rx) = mpsc::channel::<LiveInbound>(64);

    if cfg.provider_type.contains("gemini") {
        let stop = cancel.clone();
        tokio::spawn(async move {
            tokio::select! { _=stop.cancelled()=>{}, _=run_gemini_live(cfg,out_rx,in_tx,cancel)=>{} }
        });
        Ok((out_tx, in_rx))
    } else if cfg.provider_type.contains("openai") {
        let stop = cancel.clone();
        tokio::spawn(async move {
            tokio::select! { _=stop.cancelled()=>{}, _=run_openai_realtime(cfg,out_rx,in_tx,cancel)=>{} }
        });
        Ok((out_tx, in_rx))
    } else {
        Err(anyhow!(
            "Live conversation requires a Google Gemini or OpenAI API key provider."
        ))
    }
}

async fn run_gemini_live(
    cfg: LiveSessionConfig,
    mut out_rx: mpsc::Receiver<LiveOutbound>,
    in_tx: mpsc::Sender<LiveInbound>,
    cancel: CancellationToken,
) {
    let model = if cfg.model_id.contains("live") || cfg.model_id.contains("native-audio") {
        cfg.model_id.clone()
    } else {
        "models/gemini-4-live".to_string()
    };
    let model_ref = if model.starts_with("models/") {
        model
    } else {
        format!("models/{model}")
    };
    let url = format!(
        "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key={}",
        cfg.api_key.trim()
    );

    #[cfg(test)]
    let url = cfg.mock_endpoint.clone().unwrap_or(url);
    let Ok((mut ws, _)) = tokio_tungstenite::connect_async(&url).await else {
        let _ = in_tx
            .send(LiveInbound::Error(
                "Could not connect to Gemini Live WebSocket.".into(),
            ))
            .await;
        return;
    };

    let setup = json!({
        "setup": {
            "model": model_ref,
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "speechConfig":{"voiceConfig":{"prebuiltVoiceConfig":{"voiceName":cfg.voice}}},
                "mediaResolution":"MEDIA_RESOLUTION_HIGH"
            },
            "inputAudioTranscription": {},
            "outputAudioTranscription": {},
            "systemInstruction": {
                "parts": [{ "text": cfg.system_prompt }]
            },
            "tools": [{
                "functionDeclarations": [{
                    "name": "desktop",
                    "description": "Perform 1-8 desktop actions on the user's shared display.",
                    "parametersJsonSchema": cfg.desktop_tool_schema
                }]
            }]
        }
    });
    if ws
        .send(Message::Text(setup.to_string().into()))
        .await
        .is_err()
    {
        let _ = in_tx
            .send(LiveInbound::Error(
                "Failed to initialize Gemini Live session.".into(),
            ))
            .await;
        return;
    }

    // Stream ~1 FPS screen frames while listening (OpenSky Gemini Live cadence).
    let mut screen_tick = tokio::time::interval(Duration::from_millis(1000));
    screen_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    let mut ready = false;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(12);
    loop {
        tokio::select! {
            _ = tokio::time::sleep_until(deadline), if !ready => {
                let _=in_tx.send(LiveInbound::Error("Gemini Live setup timed out.".into())).await;
                break;
            }
            _ = cancel.cancelled() => {
                let _ = ws.close(None).await;
                break;
            }
            _ = screen_tick.tick(), if ready => {
                #[cfg(test)]
                if cfg.mock_endpoint.is_some() { continue; }
                let disp = cfg.display.clone();
                if let Ok(Ok(frame)) = tokio::task::spawn_blocking(move || capture_display(&disp)).await {
                    if cancel.is_cancelled() {break;}
                    let b64 = base64::engine::general_purpose::STANDARD.encode(&frame.png_bytes);
                    let msg = json!({
                        "realtimeInput": {
                            "video": {"mimeType":"image/png","data":b64}
                        }
                    });
                    if ws.send(Message::Text(msg.to_string().into())).await.is_err() {
                        break;
                    }
                }
            }
            maybe_out = out_rx.recv(), if ready => {
                let Some(out) = maybe_out else { break; };
                let payload = match out {
                    LiveOutbound::AudioPcm16(b64) => json!({
                        "realtimeInput": {
                            "audio": {"mimeType":"audio/pcm;rate=16000","data":b64}
                        }
                    }),
                    LiveOutbound::Text(text) => json!({
                        "clientContent": {
                            "turns": [{
                                "role": "user",
                                "parts": [{ "text": text }]
                            }],
                            "turnComplete": true
                        }
                    }),
                    LiveOutbound::ToolResponse { call_id, result_text, fresh_png_b64, .. } => {
                        if let Some(b64) = fresh_png_b64 {
                            let pic = json!({
                                "realtimeInput": {
                                    "video": {"mimeType":"image/png","data":b64}
                                }
                            });
                            let _ = ws.send(Message::Text(pic.to_string().into())).await;
                        }
                        json!({
                            "toolResponse": {
                                "functionResponses": [{
                                    "id": call_id,
                                    "name": "desktop",
                                    "response": { "result": result_text }
                                }]
                            }
                        })
                    }
                };
                if ws.send(Message::Text(payload.to_string().into())).await.is_err() {
                    break;
                }
            }
            maybe_msg = ws.next() => {
                let Some(Ok(msg)) = maybe_msg else { break; };
                let raw = match msg {
                    Message::Text(t) => t.to_string(),
                    Message::Binary(b) => String::from_utf8_lossy(&b).to_string(),
                    Message::Close(_) => break,
                    _ => continue,
                };
                let Ok(val) = serde_json::from_str::<Value>(&raw) else { continue; };

                if val.get("setupComplete").is_some() {ready=true; continue;}
                if let Some(err) = val.pointer("/error/message").and_then(Value::as_str) {
                    let _ = in_tx.send(LiveInbound::Error(err.into())).await;
                    break;
                }
                if val.pointer("/serverContent/inputTranscription/finished").and_then(Value::as_bool)==Some(true) {
                    let _ = in_tx.send(LiveInbound::Thinking).await;
                }
                if val.pointer("/serverContent/interrupted").and_then(Value::as_bool)==Some(true) {
                    let _ = in_tx.send(LiveInbound::Audio(String::new())).await;
                }
                if let Some(text) = val.pointer("/serverContent/outputTranscription/text").and_then(Value::as_str) {
                    let _ = in_tx.send(LiveInbound::TextDelta(text.into())).await;
                }
                if let Some(parts) = val.pointer("/serverContent/modelTurn/parts").and_then(Value::as_array) {
                    for p in parts {
                        if let Some(data) = p.pointer("/inlineData/data").and_then(Value::as_str) {
                            let _ = in_tx.send(LiveInbound::Audio(data.into())).await;
                        }
                        if let Some(text) = p.get("text").and_then(Value::as_str) {
                            if !text.is_empty() {
                                let _ = in_tx.send(LiveInbound::TextDelta(text.to_string())).await;
                            }
                        }
                    }
                }
                if val.pointer("/serverContent/turnComplete").and_then(Value::as_bool) == Some(true) {
                    let _ = in_tx.send(LiveInbound::TurnComplete).await;
                }
                if let Some(calls) = val.pointer("/toolCall/functionCalls").and_then(Value::as_array) {
                    for fc in calls {
                        if fc.get("name").and_then(Value::as_str) == Some("desktop") {
                            let call_id = fc.get("id").and_then(Value::as_str).unwrap_or("call").to_string();
                            let steps: Vec<DesktopStep> = fc
                                .pointer("/args/steps")
                                .cloned()
                                .and_then(|s| serde_json::from_value(s).ok())
                                .unwrap_or_default();
                            let _ = in_tx.send(LiveInbound::DesktopToolCall { call_id, steps }).await;
                        }
                    }
                }
            }
        }
    }
    let _ = in_tx.send(LiveInbound::Closed).await;
}

fn image_item(b64: &str) -> Value {
    json!({"type":"conversation.item.create","item":{"type":"message","role":"user",
        "content":[{"type":"input_image","image_url":format!("data:image/png;base64,{b64}")}]}})
}

async fn fresh_image(d: &DisplayInfo, cancel: &CancellationToken) -> Option<Message> {
    let disp = d.clone();
    let frame = tokio::task::spawn_blocking(move || capture_display(&disp))
        .await
        .ok()?
        .ok()?;
    if cancel.is_cancelled() {
        return None;
    }
    let b64 = base64::engine::general_purpose::STANDARD.encode(&frame.png_bytes);
    Some(Message::Text(image_item(&b64).to_string().into()))
}

async fn run_openai_realtime(
    cfg: LiveSessionConfig,
    mut out_rx: mpsc::Receiver<LiveOutbound>,
    in_tx: mpsc::Sender<LiveInbound>,
    cancel: CancellationToken,
) {
    let model = if cfg.model_id.contains("realtime") {
        cfg.model_id.clone()
    } else {
        "gpt-realtime".to_string()
    };
    let url = format!("wss://api.openai.com/v1/realtime?model={model}");
    #[cfg(test)]
    let url = cfg.mock_endpoint.clone().unwrap_or(url);
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    let Ok(mut req) = url.into_client_request() else {
        return;
    };
    let Ok(auth) = format!("Bearer {}", cfg.api_key.trim()).parse() else {
        return;
    };
    req.headers_mut().insert("Authorization", auth);

    let Ok((mut ws, _)) = tokio_tungstenite::connect_async(req).await else {
        let _ = in_tx
            .send(LiveInbound::Error(
                "Could not connect to OpenAI Realtime WebSocket.".into(),
            ))
            .await;
        return;
    };

    let session_update = json!({
        "type": "session.update",
        "session": {
            "type":"realtime",
            "output_modalities": ["audio"],
            "audio":{"output":{"voice":cfg.voice},"input":{"format":{"type":"audio/pcm","rate":24000},
                "turn_detection":{"type":"server_vad","create_response":false}}},
            "instructions": cfg.system_prompt,
            "tools": [{
                "type": "function",
                "name": "desktop",
                "description": "Perform 1-8 desktop actions on the user's shared display.",
                "parameters": cfg.desktop_tool_schema
            }]
        }
    });
    if ws
        .send(Message::Text(session_update.to_string().into()))
        .await
        .is_err()
    {
        return;
    }

    loop {
        tokio::select! {
            _ = cancel.cancelled() => {
                let _ = ws.close(None).await;
                break;
            }
            maybe_out = out_rx.recv() => {
                let Some(out) = maybe_out else { break; };
                let payload = match out {
                    LiveOutbound::AudioPcm16(b64) => json!({
                        "type": "input_audio_buffer.append",
                        "audio": b64
                    }),
                    LiveOutbound::Text(text) => {
                        let Some(image) = fresh_image(&cfg.display,&cancel).await else {break};
                        if ws.send(image).await.is_err() {break;}
                        let create = json!({
                            "type": "conversation.item.create",
                            "item": {
                                "type": "message",
                                "role": "user",
                                "content": [{ "type": "input_text", "text": text }]
                            }
                        });
                        let _ = ws.send(Message::Text(create.to_string().into())).await;
                        json!({ "type": "response.create" })
                    }
                    LiveOutbound::ToolResponse { call_id, result_text, fresh_png_b64, interrupted } => {
                        let create = json!({
                            "type": "conversation.item.create",
                            "item": {
                                "type": "function_call_output",
                                "call_id": call_id,
                                "output": result_text
                            }
                        });
                        if ws.send(Message::Text(create.to_string().into())).await.is_err(){ break; }
                        if interrupted { continue; }
                        if let Some(b64) = fresh_png_b64 {
                            if ws.send(Message::Text(image_item(&b64).to_string().into())).await.is_err(){break;}
                        }
                        json!({ "type": "response.create" })
                    }
                };
                if ws.send(Message::Text(payload.to_string().into())).await.is_err() {
                    break;
                }
            }
            maybe_msg = ws.next() => {
                let Some(Ok(msg)) = maybe_msg else { break; };
                if matches!(msg,Message::Close(_)) {break;}
                let Message::Text(raw) = msg else { continue; };
                let Ok(val) = serde_json::from_str::<Value>(&raw) else { continue; };
                match val.get("type").and_then(Value::as_str).unwrap_or("") {
                    "response.created" => {
                        let _ = in_tx.send(LiveInbound::Thinking).await;
                    }
                    "input_audio_buffer.speech_started" => {
                        let _ = in_tx.send(LiveInbound::Audio(String::new())).await;
                    }
                    "input_audio_buffer.committed" => {
                        let Some(image) = fresh_image(&cfg.display,&cancel).await else {break};
                        if ws.send(image).await.is_err() || ws.send(Message::Text(json!({"type":"response.create"}).to_string().into())).await.is_err() {break;}
                    }
                    "response.audio.delta" | "response.output_audio.delta" => {
                        if let Some(d) = val["delta"].as_str() {
                            let _ = in_tx.send(LiveInbound::Audio(d.into())).await;
                        }
                    }
                    "response.output_audio_transcript.delta" | "response.output_text.delta" | "response.text.delta" | "response.audio_transcript.delta" => {
                        if let Some(d) = val.get("delta").and_then(Value::as_str) {
                            let _ = in_tx.send(LiveInbound::TextDelta(d.to_string())).await;
                        }
                    }
                    "response.done" => {
                        let _ = in_tx.send(LiveInbound::TurnComplete).await;
                    }
                    "response.function_call_arguments.done" => {
                        if val.get("name").and_then(Value::as_str) == Some("desktop") {
                            let call_id = val.get("call_id").and_then(Value::as_str).unwrap_or("call").to_string();
                            let args_str = val.get("arguments").and_then(Value::as_str).unwrap_or("{}");
                            let steps: Vec<DesktopStep> = serde_json::from_str::<Value>(args_str)
                                .ok()
                                .and_then(|v| v.get("steps").cloned())
                                .and_then(|s| serde_json::from_value(s).ok())
                                .unwrap_or_default();
                            let _ = in_tx.send(LiveInbound::DesktopToolCall { call_id, steps }).await;
                        }
                    }
                    "error" => {
                        let msg = val.pointer("/error/message").and_then(Value::as_str).unwrap_or("Realtime error");
                        let _ = in_tx.send(LiveInbound::Error(msg.to_string())).await;
                    }
                    _ => {}
                }
            }
        }
    }
    let _ = in_tx.send(LiveInbound::Closed).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn loopback_audio_images_tools_and_disconnect() {
        for provider in ["openai", "gemini"] {
            tokio::time::timeout(Duration::from_secs(6), exercise(provider))
                .await
                .expect(provider);
        }
    }

    async fn exercise(provider: &str) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let voice = if provider == "gemini" { "Fola" } else { "ash" };
        let cfg=LiveSessionConfig {
            voice: voice.into(),
            provider_type:provider.into(),api_key:"fixture".into(),model_id:String::new(),
            system_prompt:"fixture".into(),desktop_tool_schema:crate::engine::desktop_tool_parameters(false),
            display:serde_json::from_value(json!({"id":"fixture","name":"fixture","isPrimary":true,
                "bounds":{"x":0,"y":0,"width":1,"height":1},"workArea":{"x":0,"y":0,"width":1,"height":1},"scaleFactor":1})).unwrap(),
            mock_endpoint:Some(format!("ws://{}",listener.local_addr().unwrap())),
        };
        let (tx, mut rx) = start_live_session(cfg, CancellationToken::new())
            .await
            .unwrap();
        let mut peer = tokio_tungstenite::accept_async(listener.accept().await.unwrap().0)
            .await
            .unwrap();
        let gemini = provider == "gemini";
        let setup = peer.next().await.unwrap().unwrap().into_text().unwrap();
        assert!(setup.contains("desktop"));
        assert!(setup.contains(voice));
        if gemini {
            peer.send(Message::Text(
                json!({"setupComplete":{}}).to_string().into(),
            ))
            .await
            .unwrap();
        }
        tx.send(LiveOutbound::AudioPcm16("AAABAA==".into()))
            .await
            .unwrap();
        assert!(peer
            .next()
            .await
            .unwrap()
            .unwrap()
            .into_text()
            .unwrap()
            .contains("AAABAA=="));
        let thinking = if gemini {
            json!({"serverContent":{"inputTranscription":{"finished":true}}})
        } else {
            json!({"type":"response.created"})
        };
        peer.send(Message::Text(thinking.to_string().into())).await.unwrap();
        assert!(matches!(rx.recv().await, Some(LiveInbound::Thinking)));
        let audio = if gemini {
            json!({"serverContent":{"modelTurn":{"parts":[{"inlineData":{"data":"AQACAA=="}}]}}})
        } else {
            json!({"type":"response.output_audio.delta","delta":"AQACAA=="})
        };
        peer.send(Message::Text(audio.to_string().into()))
            .await
            .unwrap();
        assert!(matches!(rx.recv().await,Some(LiveInbound::Audio(pcm)) if pcm=="AQACAA=="));
        let args = json!({"steps":[{"action":"scroll","dy":600,"effect":"none"}]});
        let tool = if gemini {
            json!({"toolCall":{"functionCalls":[{"name":"desktop","id":"sample","args":args}]}})
        } else {
            json!({"type":"response.function_call_arguments.done","name":"desktop","call_id":"sample","arguments":args.to_string()})
        };
        peer.send(Message::Text(tool.to_string().into()))
            .await
            .unwrap();
        assert!(
            matches!(rx.recv().await,Some(LiveInbound::DesktopToolCall{steps,..}) if steps[0].dy==Some(600))
        );
        tx.send(LiveOutbound::ToolResponse {
            interrupted: false,
            call_id: "sample".into(),
            result_text: "ok".into(),
            fresh_png_b64: Some("aW1hZ2U=".into()),
        })
        .await
        .unwrap();
        let mut response = String::new();
        for _ in 0..if gemini { 2 } else { 3 } {
            response.push_str(&peer.next().await.unwrap().unwrap().into_text().unwrap());
        }
        assert!(response.contains("sample") && response.contains("aW1hZ2U="));
        peer.close(None).await.unwrap();
        assert!(matches!(rx.recv().await, Some(LiveInbound::Closed)));
    }
}
