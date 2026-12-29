//! Free Microsoft Edge Neural TTS client (300+ voices across 100+ languages,
//! including Indonesian `id-ID-GadisNeural` & `id-ID-ArdiNeural`).
//! Implements the Edge TTS v2 `Sec-MS-GEC` token (`2-143.0.3650.75`, CS64 + SHA-256)
//! and `Cookie: muid=...` handshake with zero external dependencies.

use anyhow::{anyhow, Context, Result};
use axum::body::Bytes;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::{mpsc, Mutex};
use tokio_tungstenite::tungstenite::Message as WsMsg;

const TRUSTED_CLIENT_TOKEN: &str = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const CHROMIUM_FULL_VERSION: &str = "143.0.3650.75";
const SEC_MS_GEC_VERSION: &str = "2-143.0.3650.75";
const WIN_EPOCH_SECS: u64 = 11_644_473_600;
const EDGE_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";
const EDGE_ORIGIN: &str = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeVoiceDto {
    pub short_name: String,
    pub friendly_name: String,
    pub locale: String,
    pub gender: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct RawEdgeVoice {
    short_name: String,
    friendly_name: Option<String>,
    locale: String,
    gender: Option<String>,
}

// ── Edge TTS v2 Sec-MS-GEC token (CS64 + SHA-256) ────────────────────────────

const SHA256_INITIAL: [u32; 8] = [
    0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A,
    0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19,
];
const SHA256_STATE: [u32; 8] = [
    0xFD9FBEA2, 0x91243CE7, 0xBE499094, 0xCD2E1E0A,
    0x6C006F49, 0x04BD35AB, 0xFEB0A7E4, 0x03EFFBD2,
];
const SHA256_SCHEDULE: [u32; 14] = [
    0xEB24BF9E, 0x1558691F, 0xA0C09EE2, 0x0CFA32BA,
    0xA622EE8C, 0xD1DD9491, 0xC0DD25A0, 0xF9E70AB6,
    0xF0C31573, 0x7058CE4E, 0x7188E606, 0x00E5AB33,
    0xD258B060, 0x72766564,
];
const SHA256_ROUND_CONSTANTS: [u32; 64] = [
    0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5, 0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5,
    0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3, 0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174,
    0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC, 0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
    0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7, 0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967,
    0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13, 0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85,
    0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3, 0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070,
    0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5, 0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
    0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208, 0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2,
];
const SHA256_ADJUSTMENT: u32 = 0xC9DC06A7;
const SHA256_SIGMA0_ADJUSTMENT: u32 = 0x059C0B80;
const SHA256_SIGMA1_ADJUSTMENT: u32 = 0x000B92C0;

const CS64_COEFFICIENTS: [(u32, u32); 14] = [
    (0xE82E91B1, 0xB32700D0),
    (0x44DE24C6, 0x88DFF51D),
    (0x3BEB65BC, 0x29514038),
    (0xC89C5933, 0xB328CBDF),
    (0x8D1EC211, 0xD405B4D5),
    (0x314EF5D5, 0x26E55F3C),
    (0xE92491B1, 0x607801C6),
    (0xF0A5B9D5, 0x82B2C1FB),
    (0x06064CF3, 0xFA51A3DA),
    (0xDA79FA60, 0x207CC464),
    (0xBED20560, 0x3C3C74F3),
    (0x89F9C9F8, 0xD2D14B61),
    (0x35FA38C6, 0xBB04A2C1),
    (0xCB49E3C6, 0xC5626167),
];
const CS64_FACTOR: u32 = 0x82893933;
const CS64_ADJUSTMENT0: u32 = 0xF2F90B1A;
const CS64_ADJUSTMENT1: u32 = 0x0B1A0000;

#[inline]
fn sigma0(v: u32) -> u32 {
    v.rotate_right(7) ^ v.rotate_right(18) ^ (v >> 3)
}

#[inline]
fn sigma1(v: u32) -> u32 {
    v.rotate_right(17) ^ v.rotate_right(19) ^ (v >> 10)
}

fn expand_sha256_schedule(words: &mut [u32; 64], first_word: usize) {
    for i in first_word..64 {
        words[i] = sigma1(words[i - 2])
            .wrapping_add(words[i - 7])
            .wrapping_add(sigma0(words[i - 15]))
            .wrapping_add(words[i - 16]);
    }
}

fn sha256_rounds(state: [u32; 8], words: &[u32; 64], first_round: usize) -> [u32; 8] {
    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;
    for i in first_round..64 {
        let k = if first_round == 14 && i == 14 {
            SHA256_ADJUSTMENT
        } else {
            SHA256_ROUND_CONSTANTS[i]
        };
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = g ^ (e & (f ^ g));
        let t1 = h
            .wrapping_add(s1)
            .wrapping_add(ch)
            .wrapping_add(k)
            .wrapping_add(words[i]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) | (c & (a | b));
        let t2 = s0.wrapping_add(maj);

        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(t1);
        d = c;
        c = b;
        b = a;
        a = t1.wrapping_add(t2);
    }
    [a, b, c, d, e, f, g, h]
}

fn sha256_init(prefix7: &[u8]) -> [u32; 8] {
    let mut words = [0u32; 64];
    words[14] = ((prefix7[0] as u32) << 16) | ((prefix7[1] as u32) << 8) | (prefix7[2] as u32);
    words[15] = u32::from_be_bytes([prefix7[3], prefix7[4], prefix7[5], prefix7[6]]);

    for i in 16..30 {
        let mut val = SHA256_SCHEDULE[i - 16];
        if i >= 16 {
            let s1 = if i == 16 {
                sigma1(words[i - 2]) ^ SHA256_SIGMA1_ADJUSTMENT
            } else {
                sigma1(words[i - 2])
            };
            val = val.wrapping_add(s1);
        }
        if i >= 21 {
            val = val.wrapping_add(words[i - 7]);
        }
        if i >= 29 {
            let s0 = if i == 29 {
                sigma0(words[i - 15]) ^ SHA256_SIGMA0_ADJUSTMENT
            } else {
                sigma0(words[i - 15])
            };
            val = val.wrapping_add(s0);
        }
        words[i] = val;
    }
    words[30] = sigma1(words[28])
        .wrapping_add(words[23])
        .wrapping_add(sigma0(words[15]))
        .wrapping_add(words[14])
        .wrapping_add(SHA256_ADJUSTMENT)
        .wrapping_sub(SHA256_ROUND_CONSTANTS[14]);
    expand_sha256_schedule(&mut words, 31);

    let working = sha256_rounds(SHA256_STATE, &words, 14);
    let mut out = [0u32; 8];
    for i in 0..8 {
        out[i] = SHA256_INITIAL[i].wrapping_add(working[i]);
    }
    out
}

fn v2_sha256_digest(data: &[u8]) -> [u8; 32] {
    let total_len = 57usize + data.len();
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(&data[7..]);
    padded.push(0x80);
    let zero_pad = (55isize - (total_len as isize)).rem_euclid(64) as usize;
    padded.resize(padded.len() + zero_pad, 0);
    padded.extend_from_slice(&((total_len as u64) * 8).to_be_bytes());

    let mut state = sha256_init(&data[..7]);
    for chunk in padded.chunks_exact(64) {
        let mut words = [0u32; 64];
        for (i, w) in chunk.chunks_exact(4).enumerate() {
            words[i] = u32::from_be_bytes([w[0], w[1], w[2], w[3]]);
        }
        expand_sha256_schedule(&mut words, 16);
        let working = sha256_rounds(state, &words, 0);
        for i in 0..8 {
            state[i] = state[i].wrapping_add(working[i]);
        }
    }

    let mut digest = [0u8; 32];
    for (i, word) in state.iter().enumerate() {
        digest[i * 4..(i + 1) * 4].copy_from_slice(&word.to_be_bytes());
    }
    digest
}

fn cs64_digest(data: &[u8], digest: &[u8; 32]) -> (u32, u32) {
    let key_a = u32::from_le_bytes([digest[0], digest[1], digest[2], digest[3]]) | 1;
    let key_b = u32::from_le_bytes([digest[4], digest[5], digest[6], digest[7]]) | 1;
    let factors = [
        key_a.wrapping_mul(CS64_FACTOR),
        key_b.wrapping_mul(CS64_FACTOR),
    ];

    let mut terms: Vec<u32> = CS64_COEFFICIENTS
        .iter()
        .enumerate()
        .map(|(i, (coeff, _))| coeff.wrapping_mul(factors[i % 2]))
        .collect();
    let mut offsets: Vec<u32> = CS64_COEFFICIENTS.iter().map(|(_, off)| *off).collect();

    let mut prefixed = Vec::with_capacity(1 + data.len() + 8);
    prefixed.push(0);
    prefixed.extend_from_slice(data);
    while prefixed.len() % 4 != 0 {
        prefixed.push(0);
    }
    let mut words: Vec<u32> = prefixed
        .chunks_exact(4)
        .map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect();
    if words.len() % 2 == 1 {
        words.push(0);
    }

    for (i, &w) in words.iter().enumerate() {
        let mut term = w.wrapping_mul(if i % 2 == 0 { key_a } else { key_b });
        let mut off = w
            .rotate_left(16)
            .wrapping_mul(if i % 2 == 0 { 0xEF0569FB } else { 0xC31713DB });
        if i == 0 {
            term = term.wrapping_add(CS64_ADJUSTMENT0.wrapping_mul(factors[0]));
            off = off.wrapping_add(CS64_ADJUSTMENT1);
        }
        terms.push(term);
        offsets.push(off);
    }

    let (mut swap_acc, mut swap_last, mut state, mut acc) = (0u32, 0u32, 0u32, 0u32);
    for i in (0..terms.len()).step_by(2) {
        let (x, y) = (terms[i], terms[i + 1]);
        let t = offsets[i].wrapping_add(x).rotate_left(16);
        let q = t.wrapping_mul(0x76F50F34);
        swap_acc = swap_acc.wrapping_add(q.rotate_left(16).wrapping_mul(0xC3EFEA97).wrapping_add(q));

        let t = offsets[i + 1].wrapping_add(y).rotate_left(16);
        let q = t.wrapping_mul(0x1881CE3C);
        swap_last = q.rotate_left(16).wrapping_mul(0x35BD1EC9).wrapping_add(q);
        swap_acc = swap_acc.wrapping_add(swap_last);

        state = state.wrapping_mul(key_a).wrapping_add(x);
        state = state.rotate_left(16).wrapping_mul(0xCF98B111);
        state = state.rotate_left(16).wrapping_mul(0x87085B9F);
        state = state.rotate_left(16).wrapping_mul(0x12CEB96D);
        state = state.rotate_left(16).wrapping_mul(0x257E1D83);
        acc = acc.wrapping_add(state);

        let t = state.wrapping_mul(key_b).wrapping_add(y);
        let t = t.rotate_left(16).wrapping_mul(0xA27416F5);
        let t = t.rotate_left(16).wrapping_mul(0xD38396FF);
        state = t
            .rotate_left(16)
            .wrapping_mul(0x7C932B89)
            .rotate_left(16)
            .wrapping_mul(0xBFA49F69);
        acc = acc.wrapping_add(state);
    }

    (swap_last ^ state, swap_acc ^ acc)
}

fn sec_ms_gec_v2() -> String {
    let unix_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let mut ticks = unix_secs + WIN_EPOCH_SECS;
    ticks -= ticks % 300;
    let ticks_100ns = (ticks as u128) * 10_000_000u128;
    let payload = format!("{ticks_100ns}{TRUSTED_CLIENT_TOKEN}");
    let digest = v2_sha256_digest(payload.as_bytes());
    let (c0, c1) = cs64_digest(payload.as_bytes(), &digest);
    let mut cs_bytes = [0u8; 8];
    cs_bytes[..4].copy_from_slice(&c0.to_le_bytes());
    cs_bytes[4..].copy_from_slice(&c1.to_le_bytes());
    format!("{}-{}", hex::encode_upper(cs_bytes), hex::encode_upper(digest))
}

fn fallback_voices() -> Vec<EdgeVoiceDto> {
    let presets = [
        ("id-ID-GadisNeural", "Gadis (Indonesian · Female)", "id-ID", "Female"),
        ("id-ID-ArdiNeural", "Ardi (Indonesian · Male)", "id-ID", "Male"),
        ("en-US-AvaMultilingualNeural", "Ava Multilingual (English US · Female)", "en-US", "Female"),
        ("en-US-AndrewMultilingualNeural", "Andrew Multilingual (English US · Male)", "en-US", "Male"),
        ("en-US-EmmaMultilingualNeural", "Emma Multilingual (English US · Female)", "en-US", "Female"),
        ("en-US-BrianMultilingualNeural", "Brian Multilingual (English US · Male)", "en-US", "Male"),
        ("en-GB-SoniaNeural", "Sonia (English UK · Female)", "en-GB", "Female"),
        ("ja-JP-NanamiNeural", "Nanami (Japanese · Female)", "ja-JP", "Female"),
        ("ko-KR-SunHiNeural", "SunHi (Korean · Female)", "ko-KR", "Female"),
        ("zh-CN-XiaoxiaoNeural", "Xiaoxiao (Chinese · Female)", "zh-CN", "Female"),
        ("ms-MY-YasminNeural", "Yasmin (Malay · Female)", "ms-MY", "Female"),
        ("es-ES-ElviraNeural", "Elvira (Spanish · Female)", "es-ES", "Female"),
        ("fr-FR-DeniseNeural", "Denise (French · Female)", "fr-FR", "Female"),
        ("de-DE-KatjaNeural", "Katja (German · Female)", "de-DE", "Female"),
    ];
    presets
        .into_iter()
        .map(|(s, f, l, g)| EdgeVoiceDto {
            short_name: s.into(),
            friendly_name: f.into(),
            locale: l.into(),
            gender: g.into(),
        })
        .collect()
}

fn voice_cache() -> &'static Mutex<Option<(Instant, Vec<EdgeVoiceDto>)>> {
    static CACHE: OnceLock<Mutex<Option<(Instant, Vec<EdgeVoiceDto>)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

pub async fn list_voices() -> Vec<EdgeVoiceDto> {
    {
        let guard = voice_cache().lock().await;
        if let Some((at, ref list)) = *guard {
            if at.elapsed() < Duration::from_secs(1800) && !list.is_empty() {
                return list.clone();
            }
        }
    }

    let url = format!(
        "https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list?trustedclienttoken={TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC={}&Sec-MS-GEC-Version={SEC_MS_GEC_VERSION}",
        sec_ms_gec_v2()
    );
    let fetched = async {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(12))
            .build()?;
        let resp = client
            .get(&url)
            .header("User-Agent", EDGE_UA)
            .header("Origin", EDGE_ORIGIN)
            .send()
            .await?
            .error_for_status()?;
        let raw: Vec<RawEdgeVoice> = resp.json().await?;
        let mut out: Vec<EdgeVoiceDto> = raw
            .into_iter()
            .map(|v| {
                let clean_name = v
                    .friendly_name
                    .as_deref()
                    .unwrap_or(&v.short_name)
                    .replace("Microsoft ", "")
                    .replace(" Online (Natural)", "")
                    .trim()
                    .to_string();
                EdgeVoiceDto {
                    short_name: v.short_name,
                    friendly_name: clean_name,
                    locale: v.locale,
                    gender: v.gender.unwrap_or_default(),
                }
            })
            .collect();
        out.sort_by(|a, b| {
            let rank = |loc: &str| match loc {
                "id-ID" => 0,
                "en-US" => 1,
                "en-GB" => 2,
                _ => 3,
            };
            rank(&a.locale)
                .cmp(&rank(&b.locale))
                .then_with(|| a.locale.cmp(&b.locale))
                .then_with(|| a.friendly_name.cmp(&b.friendly_name))
        });
        Ok::<Vec<EdgeVoiceDto>, anyhow::Error>(out)
    }
    .await;

    match fetched {
        Ok(list) if !list.is_empty() => {
            *voice_cache().lock().await = Some((Instant::now(), list.clone()));
            list
        }
        _ => fallback_voices(),
    }
}

pub fn default_voice_for_lang(lang: Option<&str>) -> &'static str {
    let primary = lang
        .map(str::trim)
        .unwrap_or("")
        .split(['-', '_'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    match primary.as_str() {
        "id" => "id-ID-GadisNeural",
        "ms" => "ms-MY-YasminNeural",
        "ja" => "ja-JP-NanamiNeural",
        "ko" => "ko-KR-SunHiNeural",
        "zh" => "zh-CN-XiaoxiaoNeural",
        "es" => "es-ES-ElviraNeural",
        "fr" => "fr-FR-DeniseNeural",
        "de" => "de-DE-KatjaNeural",
        "ar" => "ar-SA-ZariyahNeural",
        "th" => "th-TH-PremwadeeNeural",
        "vi" => "vi-VN-HoaiMyNeural",
        _ => "en-US-AvaMultilingualNeural",
    }
}

fn escape_xml(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 16);
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c if c.is_control() && c != '\n' && c != '\t' => {}
            c => out.push(c),
        }
    }
    out
}

fn format_edge_timestamp() -> String {
    chrono::Utc::now()
        .format("%a %b %d %Y %H:%M:%S GMT+0000 (Coordinated Universal Time)")
        .to_string()
}

/// Convert Edge short voice name (e.g. `id-ID-ArdiNeural`, `zh-CN-liaoning-XiaobeiNeural`)
/// into the canonical full SSML voice identifier expected by Microsoft Bing ReadAloud:
/// `Microsoft Server Speech Text to Speech Voice (id-ID, ArdiNeural)`.
fn canonical_edge_voice_name(short_or_full: &str) -> String {
    let trimmed = short_or_full.trim();
    if trimmed.starts_with("Microsoft Server Speech Text to Speech Voice") {
        return trimmed.to_string();
    }
    if let Some(last_dash) = trimmed.rfind('-') {
        let locale = &trimmed[..last_dash];
        let speaker = &trimmed[last_dash + 1..];
        if locale.contains('-') && !speaker.is_empty() {
            return format!(
                "Microsoft Server Speech Text to Speech Voice ({locale}, {speaker})"
            );
        }
    }
    trimmed.to_string()
}

/// True streaming Edge Neural TTS: retries up to 3 times if Bing drops before the
/// first MP3 frame arrives, then immediately returns an `mpsc::Receiver` yielding MP3
/// frames in real time as Microsoft streams them (~300-500ms time-to-first-audio).
pub async fn synthesize_mp3_stream(
    text: &str,
    requested_voice: Option<&str>,
    language_hint: Option<&str>,
    speed: f32,
) -> Result<mpsc::Receiver<Result<Bytes, std::io::Error>>> {
    let short_voice = requested_voice
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.contains('-'))
        .unwrap_or_else(|| default_voice_for_lang(language_hint));
    let voice_ssml = canonical_edge_voice_name(short_voice);

    let mut last_err: Option<anyhow::Error> = None;
    for attempt in 0..3u8 {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(250 * (attempt as u64))).await;
        }
        match open_edge_tts_stream_once(text, &voice_ssml, speed).await {
            Ok((first_chunk, mut ws)) => {
                let (tx, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(32);
                let _ = tx.send(Ok(first_chunk)).await;
                tokio::spawn(async move {
                    let deadline = Instant::now() + Duration::from_secs(45);
                    while Instant::now() < deadline {
                        let next = tokio::time::timeout(Duration::from_secs(15), ws.next()).await;
                        let Ok(Some(Ok(msg))) = next else { break; };
                        match msg {
                            WsMsg::Binary(bytes) => {
                                if bytes.len() > 2 {
                                    let hdr_len = u16::from_be_bytes([bytes[0], bytes[1]]) as usize;
                                    let start = 2 + hdr_len;
                                    if start < bytes.len() {
                                        let chunk = Bytes::copy_from_slice(&bytes[start..]);
                                        if tx.send(Ok(chunk)).await.is_err() {
                                            // Client disconnected / interrupted -> close Bing WS right away
                                            break;
                                        }
                                    }
                                }
                            }
                            WsMsg::Text(txt) => {
                                if txt.contains("Path:turn.end") {
                                    break;
                                }
                            }
                            WsMsg::Ping(payload) => {
                                let _ = ws.send(WsMsg::Pong(payload)).await;
                            }
                            WsMsg::Close(_) => break,
                            _ => {}
                        }
                    }
                    let _ = ws.close(None).await;
                });
                return Ok(rx);
            }
            Err(e) => {
                last_err = Some(e);
            }
        }
    }
    Err(last_err.unwrap_or_else(|| anyhow!("Edge Neural TTS returned empty audio.")))
}

type EdgeWsStream = tokio_tungstenite::WebSocketStream<
    tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
>;

async fn open_edge_tts_stream_once(
    text: &str,
    voice_ssml: &str,
    speed: f32,
) -> Result<(Bytes, EdgeWsStream)> {
    let conn_id = vcore_core::new_uuid_v7().replace('-', "");
    let req_id = vcore_core::new_uuid_v7().replace('-', "");
    let muid = vcore_core::new_uuid_v7().replace('-', "").to_ascii_uppercase();
    let _ = CHROMIUM_FULL_VERSION;
    let ws_url = format!(
        "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken={TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC={}&Sec-MS-GEC-Version={SEC_MS_GEC_VERSION}&ConnectionId={conn_id}",
        sec_ms_gec_v2()
    );

    let req = tokio_tungstenite::tungstenite::http::Request::builder()
        .uri(&ws_url)
        .header("Host", "speech.platform.bing.com")
        .header("Origin", EDGE_ORIGIN)
        .header("User-Agent", EDGE_UA)
        .header("Accept-Language", "en-US,en;q=0.9")
        .header("Pragma", "no-cache")
        .header("Cache-Control", "no-cache")
        .header("Cookie", format!("muid={muid};"))
        .header("Sec-WebSocket-Version", "13")
        .header(
            "Sec-WebSocket-Key",
            tokio_tungstenite::tungstenite::handshake::client::generate_key(),
        )
        .header("Connection", "Upgrade")
        .header("Upgrade", "websocket")
        .body(())
        .context("build edge tts websocket request")?;

    let (mut ws, _) = tokio::time::timeout(
        Duration::from_secs(12),
        tokio_tungstenite::connect_async(req),
    )
    .await
    .map_err(|_| anyhow!("Edge Neural TTS connection timed out."))?
    .context("connect to Edge Neural TTS")?;

    let ts = format_edge_timestamp();
    let cfg_msg = format!(
        "X-Timestamp:{ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n\
         {{\"context\":{{\"synthesis\":{{\"audio\":{{\"metadataoptions\":{{\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"false\"}},\"outputFormat\":\"audio-24khz-48kbitrate-mono-mp3\"}}}}}}}}\r\n"
    );
    ws.send(WsMsg::Text(cfg_msg.into()))
        .await
        .context("send edge tts config")?;

    let rate_pct = ((speed.clamp(0.5, 2.0) - 1.0) * 100.0).round() as i32;
    let rate_str = if rate_pct >= 0 {
        format!("+{rate_pct}%")
    } else {
        format!("{rate_pct}%")
    };
    let escaped = escape_xml(text);
    let ssml = format!(
        "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>\
         <voice name='{voice_ssml}'><prosody pitch='+0Hz' rate='{rate_str}' volume='+0%'>{escaped}</prosody></voice>\
         </speak>"
    );
    let ssml_msg = format!(
        "X-RequestId:{req_id}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:{ts}Z\r\nPath:ssml\r\n\r\n{ssml}"
    );
    ws.send(WsMsg::Text(ssml_msg.into()))
        .await
        .context("send edge tts ssml")?;

    // Wait for the very first non-empty MP3 frame before returning HTTP 200.
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        let next = tokio::time::timeout(Duration::from_secs(12), ws.next()).await;
        let Ok(Some(Ok(msg))) = next else { break; };
        match msg {
            WsMsg::Binary(bytes) => {
                if bytes.len() > 2 {
                    let hdr_len = u16::from_be_bytes([bytes[0], bytes[1]]) as usize;
                    let start = 2 + hdr_len;
                    if start < bytes.len() {
                        return Ok((Bytes::copy_from_slice(&bytes[start..]), ws));
                    }
                }
            }
            WsMsg::Text(txt) => {
                if txt.contains("Path:turn.end") {
                    break;
                }
            }
            WsMsg::Ping(payload) => {
                let _ = ws.send(WsMsg::Pong(payload)).await;
            }
            WsMsg::Close(_) => break,
            _ => {}
        }
    }
    let _ = ws.close(None).await;
    Err(anyhow!("Edge Neural TTS returned empty audio."))
}

#[allow(dead_code)]
pub async fn synthesize_mp3(
    text: &str,
    requested_voice: Option<&str>,
    language_hint: Option<&str>,
    speed: f32,
) -> Result<Vec<u8>> {
    let mut rx = synthesize_mp3_stream(text, requested_voice, language_hint, speed).await?;
    let mut audio = Vec::with_capacity(64 * 1024);
    while let Some(chunk) = rx.recv().await {
        audio.extend_from_slice(&chunk?);
    }
    if audio.is_empty() {
        return Err(anyhow!("Edge Neural TTS returned empty audio."));
    }
    Ok(audio)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "live network check against Microsoft Edge Neural TTS"]
    async fn live_synthesizes_indonesian_gadis_mp3() {
        let mp3 = synthesize_mp3("Halo, suara Bahasa Indonesia siap.", Some("id-ID-GadisNeural"), Some("id-ID"), 1.0)
            .await
            .expect("edge tts synthesis");
        assert!(mp3.len() > 2000, "expected real MP3 audio, got {} bytes", mp3.len());
    }
}
