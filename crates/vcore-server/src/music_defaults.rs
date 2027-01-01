//! Default global music library downloader.
//!
//! Mirrors Cowork web `scripts/seed/fetch-room-audio.mjs` + `room-audio.defaults.ts`:
//! the 20 default tracks are Kevin MacLeod (Incompetech) CC BY 4.0 recordings
//! that live on the public site. The desktop keeps them in the global music
//! library (`channel_assets.global_music=1`, `music=1`, file-backed audio)
//! and downloads the missing ones from the server process so no Node.js
//! install is needed. The operation is idempotent: already present files/hashes
//! are skipped, and each finished track is committed on its own.

use crate::AppState;
use anyhow::{bail, Context, Result};
use futures_util::StreamExt;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Mutex;

#[derive(Clone, Copy)]
struct DefaultTrack {
    file: &'static str,
    title: &'static str,
    mood: &'static str,
}

const TRACKS: &[DefaultTrack] = &[
    DefaultTrack { file: "carefree.mp3", title: "Carefree", mood: "upbeat" },
    DefaultTrack { file: "wallpaper.mp3", title: "Wallpaper", mood: "calm" },
    DefaultTrack { file: "airport-lounge.mp3", title: "Airport Lounge", mood: "lounge" },
    DefaultTrack { file: "gymnopedie-no-1.mp3", title: "Gymnopedie No 1", mood: "piano" },
    DefaultTrack { file: "monkeys-spinning-monkeys.mp3", title: "Monkeys Spinning Monkeys", mood: "upbeat" },
    DefaultTrack { file: "sneaky-snitch.mp3", title: "Sneaky Snitch", mood: "upbeat" },
    DefaultTrack { file: "local-forecast.mp3", title: "Local Forecast", mood: "lounge" },
    DefaultTrack { file: "faster-does-it.mp3", title: "Faster Does It", mood: "upbeat" },
    DefaultTrack { file: "bossa-antigua.mp3", title: "Bossa Antigua", mood: "lounge" },
    DefaultTrack { file: "deliberate-thought.mp3", title: "Deliberate Thought", mood: "focus" },
    DefaultTrack { file: "fig-leaf-times-two.mp3", title: "Fig Leaf Times Two", mood: "upbeat" },
    DefaultTrack { file: "happy-alley.mp3", title: "Happy Alley", mood: "acoustic" },
    DefaultTrack { file: "hard-boiled.mp3", title: "Hard Boiled", mood: "focus" },
    DefaultTrack { file: "i-knew-a-guy.mp3", title: "I Knew a Guy", mood: "lounge" },
    DefaultTrack { file: "intrepid.mp3", title: "Intrepid", mood: "focus" },
    DefaultTrack { file: "meditation-impromptu-01.mp3", title: "Meditation Impromptu 01", mood: "calm" },
    DefaultTrack { file: "newer-wave.mp3", title: "Newer Wave", mood: "focus" },
    DefaultTrack { file: "opportunity-walks.mp3", title: "Opportunity Walks", mood: "acoustic" },
    DefaultTrack { file: "sidewalk-shade.mp3", title: "Sidewalk Shade", mood: "calm" },
    DefaultTrack { file: "sweeter-vermouth.mp3", title: "Sweeter Vermouth", mood: "acoustic" },
];

const MIN_TRACK_BYTES: u64 = 100_000;
/// A few parallel connections make the ~150 MB default set comfortable on a
/// slow link while keeping the host polite to incompetech.com.
const CONCURRENCY: usize = 4;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultsStatus {
    pub running: bool,
    pub total: usize,
    pub done: usize,
    pub imported: usize,
    pub skipped: usize,
    pub failed: usize,
    pub current: Option<String>,
    pub error: Option<String>,
    pub finished: bool,
}

pub type MusicDefaults = Arc<Mutex<DefaultsStatus>>;

pub fn idle() -> DefaultsStatus {
    DefaultsStatus {
        running: false,
        total: TRACKS.len(),
        done: 0,
        imported: 0,
        skipped: 0,
        failed: 0,
        current: None,
        error: None,
        finished: false,
    }
}

pub fn state() -> MusicDefaults {
    Arc::new(Mutex::new(idle()))
}

pub async fn status(s: &AppState) -> DefaultsStatus {
    s.music_defaults.lock().await.clone()
}

fn encoded_title(title: &str) -> String {
    let mut out = String::with_capacity(title.len() + 16);
    for byte in title.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(byte as char),
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

fn source_url(title: &str) -> String {
    format!(
        "https://incompetech.com/music/royalty-free/mp3-royaltyfree/{}.mp3",
        encoded_title(title)
    )
}

/// Starts the download job when idle. `team` is the channel whose action
/// triggered it: global rows keep the same `team` FK shape as a manual upload.
pub async fn start(s: &AppState, team: &str) -> DefaultsStatus {
    let mut st = s.music_defaults.lock().await;
    if st.running {
        return st.clone();
    }
    *st = DefaultsStatus {
        running: true,
        current: None,
        error: None,
        finished: false,
        ..idle()
    };
    let initial = st.clone();
    drop(st);
    let state = s.clone();
    let team = team.to_string();
    tokio::spawn(async move {
        run(&state, &team).await;
    });
    initial
}

async fn run(s: &AppState, team: &str) {
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .user_agent("VCORE-Cowork-Desktop/1.0")
        .build()
    {
        Ok(client) => client,
        Err(e) => {
            finish_error(s, format!("HTTP client unavailable: {e}")).await;
            return;
        }
    };
    let existing: Vec<String> = match sqlx::query_scalar(
        "SELECT filename FROM channel_assets WHERE music=1 AND complete=1 AND global_music=1",
    )
    .fetch_all(s.db.pool())
    .await
    {
        Ok(rows) => rows,
        Err(e) => {
            finish_error(s, format!("Could not read the music library: {e}")).await;
            return;
        }
    };
    let existing: HashSet<String> = existing.into_iter().collect();
    let mut pending: Vec<DefaultTrack> = Vec::new();
    {
        let mut st = s.music_defaults.lock().await;
        for track in TRACKS {
            if existing.contains(track.file) {
                st.done += 1;
                st.skipped += 1;
            } else {
                pending.push(*track);
            }
        }
    }
    let jobs = futures_util::stream::iter(pending.into_iter().map(|track: DefaultTrack| {
        let client = client.clone();
        async move { (track, fetch_track(&client, &track).await) }
    }))
    .buffer_unordered(CONCURRENCY);
    tokio::pin!(jobs);
    while let Some((track, fetched)) = jobs.next().await {
        let outcome = match fetched {
            Ok(bytes) => store_track(s, team, &track, &bytes).await,
            Err(e) => Err(e),
        };
        let mut st = s.music_defaults.lock().await;
        st.done += 1;
        match outcome {
            Ok(true) => st.imported += 1,
            Ok(false) => st.skipped += 1,
            Err(e) => {
                st.failed += 1;
                st.error = Some(format!("{}: {e}", track.file));
            }
        }
    }
    let mut st = s.music_defaults.lock().await;
    st.running = false;
    st.current = None;
    st.finished = true;
}

async fn finish_error(s: &AppState, message: String) {
    let mut st = s.music_defaults.lock().await;
    st.running = false;
    st.current = None;
    st.error = Some(message);
    st.finished = true;
}

async fn fetch_track(client: &reqwest::Client, track: &DefaultTrack) -> Result<Vec<u8>> {
    let response = client
        .get(source_url(track.title))
        .send()
        .await
        .with_context(|| format!("download {}", track.title))?;
    if !response.status().is_success() {
        bail!("HTTP {}", response.status());
    }
    let bytes = response.bytes().await?.to_vec();
    if (bytes.len() as u64) < MIN_TRACK_BYTES {
        bail!("too small ({} bytes)", bytes.len());
    }
    Ok(bytes)
}

/// Returns `Ok(true)` when a new row was inserted, `Ok(false)` when an
/// identical default track is already in the global library.
async fn store_track(
    s: &AppState,
    team: &str,
    track: &DefaultTrack,
    bytes: &[u8],
) -> Result<bool> {
    let db = s.db.pool();
    let hash = hex::encode(Sha256::digest(bytes));
    let duplicate: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM channel_assets WHERE music=1 AND complete=1 AND global_music=1 AND (filename=? OR music_hash=?))",
    )
    .bind(track.file)
    .bind(&hash)
    .fetch_one(db)
    .await?;
    if duplicate {
        return Ok(false);
    }
    let id = vcore_core::new_uuid_v7();
    let now = chrono::Utc::now().timestamp();
    let info = serde_json::json!({
        "title": track.title,
        "artist": "Kevin MacLeod",
        "license": "CC BY 4.0",
        "duration": 0.0,
    });
    let blob=crate::asset_files::put(s,bytes.to_vec()).await?;
    let mut tx=db.begin().await?;
    sqlx::query(
        "INSERT INTO channel_assets(id,team,sender,filename,mime,music,payload,complete,bytes,touched,global_music,music_mood,music_info,music_cover,music_hash) \
         VALUES(?,?,?,?,?,1,?,1,?,?,1,?,?,NULL,?)",
    )
    .bind(&id)
    .bind(team)
    .bind("owner")
    .bind(track.file)
    .bind("audio/mpeg")
    .bind(Vec::<u8>::new())
    .bind(bytes.len() as i64)
    .bind(now)
    .bind(track.mood)
    .bind(info.to_string())
    .bind(&hash)
    .execute(&mut *tx)
    .await?;
    crate::asset_files::insert(&mut tx,&id,0,&blob).await?;
    tx.commit().await?;
    Ok(true)
}
