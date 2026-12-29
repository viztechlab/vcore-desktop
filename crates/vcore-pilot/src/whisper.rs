//! Local offline Whisper speech-to-text manager (OpenSky `whisper.js` parity).
//! Downloads `ggml-base-q5_1.bin` (~60 MB) + `whisper-server.exe` on demand into
//! `<data_dir>/pilot/whisper/`, runs strictly on `127.0.0.1` on an ephemeral port (DATA-4),
//! and never sends audio off the device when active (VOICE-2).

use anyhow::{anyhow, Context, Result};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::Mutex;

pub const WHISPER_MODEL_FILE: &str = "ggml-base-q5_1.bin";
pub const WHISPER_DEFAULT_MODEL_ID: &str = "small-q5_1";
pub const WHISPER_RELEASES_API: &str =
    "https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=12";
pub const WHISPER_BIN_FALLBACK_URL: &str =
    "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip";

#[derive(Debug, Clone, Copy)]
pub struct WhisperModelSpec {
    pub id: &'static str,
    pub file_name: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    pub size_mb: u32,
    pub approx_bytes: u64,
    pub recommended: bool,
    pub url: &'static str,
}

pub const WHISPER_MODEL_CATALOG: &[WhisperModelSpec] = &[
    WhisperModelSpec {
        id: "small-q5_1",
        file_name: "ggml-small-q5_1.bin",
        label: "Small Multilingual (Recommended)",
        description: "Best balance for Indonesian, English & auto-detect (~190 MB)",
        size_mb: 190,
        approx_bytes: 190_000_000,
        recommended: true,
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin",
    },
    WhisperModelSpec {
        id: "base-q5_1",
        file_name: "ggml-base-q5_1.bin",
        label: "Base Light (Fastest)",
        description: "Ultra-fast ~260ms, best when language is pinned (~60 MB)",
        size_mb: 60,
        approx_bytes: 60_000_000,
        recommended: false,
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base-q5_1.bin",
    },
    WhisperModelSpec {
        id: "large-v3-turbo-q5_0",
        file_name: "ggml-large-v3-turbo-q5_0.bin",
        label: "Large v3 Turbo (Highest Accuracy)",
        description: "Best accuracy for casual Indonesian, slang & mixed ID/EN (~574 MB)",
        size_mb: 574,
        approx_bytes: 574_000_000,
        recommended: false,
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin",
    },
];

pub fn find_whisper_model(id: &str) -> Option<&'static WhisperModelSpec> {
    let trimmed = id.trim();
    WHISPER_MODEL_CATALOG
        .iter()
        .find(|m| m.id.eq_ignore_ascii_case(trimmed) || m.file_name.eq_ignore_ascii_case(trimmed))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalWhisperModelDto {
    pub id: String,
    pub file_name: String,
    pub label: String,
    pub description: String,
    pub size_mb: u32,
    pub recommended: bool,
    pub installed: bool,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalWhisperStatus {
    pub installed: bool,
    pub binary_present: bool,
    pub model_present: bool,
    pub model_name: String,
    pub active_model_id: String,
    pub dir: String,
    pub running: bool,
    pub downloading: bool,
    pub downloading_model_id: Option<String>,
    pub download_progress: Option<f32>,
    pub last_error: Option<String>,
    pub models: Vec<LocalWhisperModelDto>,
}

pub fn whisper_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("pilot").join("whisper")
}

pub fn whisper_binary_path(data_dir: &Path) -> PathBuf {
    let dir = whisper_dir(data_dir);
    #[cfg(windows)]
    {
        dir.join("whisper-server.exe")
    }
    #[cfg(not(windows))]
    {
        dir.join("whisper-server")
    }
}

pub fn whisper_model_path_for(data_dir: &Path, spec: &WhisperModelSpec) -> PathBuf {
    whisper_dir(data_dir).join(spec.file_name)
}

fn active_model_marker_path(data_dir: &Path) -> PathBuf {
    whisper_dir(data_dir).join("active_model.txt")
}

pub fn resolve_active_whisper_model(data_dir: &Path) -> &'static WhisperModelSpec {
    if let Ok(raw) = std::fs::read_to_string(active_model_marker_path(data_dir)) {
        if let Some(spec) = find_whisper_model(&raw) {
            if whisper_model_path_for(data_dir, spec).is_file() {
                return spec;
            }
        }
    }
    // Prefer the highest-quality installed model if no explicit marker exists yet.
    for id in ["small-q5_1", "large-v3-turbo-q5_0", "base-q5_1"] {
        if let Some(spec) = find_whisper_model(id) {
            if whisper_model_path_for(data_dir, spec).is_file() {
                return spec;
            }
        }
    }
    find_whisper_model(WHISPER_DEFAULT_MODEL_ID).unwrap_or(&WHISPER_MODEL_CATALOG[0])
}

pub fn whisper_model_path(data_dir: &Path) -> PathBuf {
    let active = resolve_active_whisper_model(data_dir);
    whisper_model_path_for(data_dir, active)
}

pub fn local_whisper_status(data_dir: &Path) -> LocalWhisperStatus {
    let dir = whisper_dir(data_dir);
    let bin = whisper_binary_path(data_dir).is_file();
    let active = resolve_active_whisper_model(data_dir);
    let active_present = whisper_model_path_for(data_dir, active).is_file();
    let models: Vec<LocalWhisperModelDto> = WHISPER_MODEL_CATALOG
        .iter()
        .map(|spec| {
            let inst = whisper_model_path_for(data_dir, spec).is_file();
            LocalWhisperModelDto {
                id: spec.id.into(),
                file_name: spec.file_name.into(),
                label: spec.label.into(),
                description: spec.description.into(),
                size_mb: spec.size_mb,
                recommended: spec.recommended,
                installed: inst,
                active: inst && spec.id == active.id,
            }
        })
        .collect();
    LocalWhisperStatus {
        installed: bin && active_present,
        binary_present: bin,
        model_present: active_present,
        model_name: active.file_name.into(),
        active_model_id: active.id.into(),
        dir: dir.display().to_string(),
        running: false,
        downloading: false,
        downloading_model_id: None,
        download_progress: None,
        last_error: None,
        models,
    }
}

struct RunningServer {
    port: u16,
    model_id: String,
    child: tokio::process::Child,
}

#[derive(Clone)]
pub struct LocalWhisperManager {
    data_dir: PathBuf,
    server: Arc<Mutex<Option<RunningServer>>>,
    download_state: Arc<Mutex<(bool, Option<String>, Option<f32>, Option<String>)>>,
}

impl LocalWhisperManager {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            data_dir,
            server: Arc::new(Mutex::new(None)),
            download_state: Arc::new(Mutex::new((false, None, None, None))),
        }
    }

    pub async fn status(&self) -> LocalWhisperStatus {
        let mut s = local_whisper_status(&self.data_dir);
        let running = self.server.lock().await.is_some();
        let (downloading, dl_model_id, progress, err) = self.download_state.lock().await.clone();
        s.running = running;
        s.downloading = downloading;
        s.downloading_model_id = dl_model_id;
        s.download_progress = progress;
        s.last_error = err;
        s
    }

    pub async fn stop(&self) {
        if let Some(mut srv) = self.server.lock().await.take() {
            let _ = srv.child.kill().await;
        }
    }

    /// Switch the active model to an already-installed Whisper model and restart the daemon on next call.
    pub async fn select_model(&self, model_id: &str) -> Result<LocalWhisperStatus> {
        let Some(spec) = find_whisper_model(model_id) else {
            return Err(anyhow!("Unknown Whisper model: {model_id}"));
        };
        if !whisper_model_path_for(&self.data_dir, spec).is_file() {
            return Err(anyhow!(
                "Model '{}' is not downloaded yet. Download it first.",
                spec.label
            ));
        }
        let dir = whisper_dir(&self.data_dir);
        tokio::fs::create_dir_all(&dir).await?;
        tokio::fs::write(active_model_marker_path(&self.data_dir), spec.id).await?;
        self.stop().await;
        Ok(self.status().await)
    }

    /// Delete a downloaded Whisper model file to free disk space.
    pub async fn remove_model(&self, model_id: &str) -> Result<LocalWhisperStatus> {
        let Some(spec) = find_whisper_model(model_id) else {
            return Err(anyhow!("Unknown Whisper model: {model_id}"));
        };
        let active = resolve_active_whisper_model(&self.data_dir);
        if active.id == spec.id {
            self.stop().await;
            let _ = tokio::fs::remove_file(active_model_marker_path(&self.data_dir)).await;
        }
        let path = whisper_model_path_for(&self.data_dir, spec);
        if path.is_file() {
            let _ = tokio::fs::remove_file(&path).await;
        }
        Ok(self.status().await)
    }

    /// Start downloading the requested (or recommended) Whisper model + `whisper-server.exe`
    /// in the background so HTTP requests never time out and live progress polling works smoothly.
    pub async fn install(&self) -> Result<LocalWhisperStatus> {
        self.install_model(None).await
    }

    pub async fn install_model(&self, model_id: Option<&str>) -> Result<LocalWhisperStatus> {
        let spec = match model_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(id) => find_whisper_model(id)
                .ok_or_else(|| anyhow!("Unknown Whisper model: {id}"))?,
            None => find_whisper_model(WHISPER_DEFAULT_MODEL_ID)
                .unwrap_or(&WHISPER_MODEL_CATALOG[0]),
        };

        {
            let mut ds = self.download_state.lock().await;
            if ds.0 {
                return Ok(self.status().await);
            }
            *ds = (true, Some(spec.id.to_string()), Some(0.03), None);
        }

        let mgr = self.clone();
        tokio::spawn(async move {
            let res = mgr.install_inner(spec).await;
            match res {
                Ok(()) => {
                    *mgr.download_state.lock().await = (false, None, Some(1.0), None);
                }
                Err(e) => {
                    *mgr.download_state.lock().await =
                        (false, None, None, Some(format!("{e:#}")));
                }
            }
        });

        Ok(self.status().await)
    }

    async fn install_inner(&self, spec: &'static WhisperModelSpec) -> Result<()> {
        let dir = whisper_dir(&self.data_dir);
        tokio::fs::create_dir_all(&dir)
            .await
            .context("create whisper dir")?;
        let client = reqwest::Client::builder()
            .user_agent("VCORE-Cowork-Desktop")
            .connect_timeout(std::time::Duration::from_secs(30))
            .timeout(std::time::Duration::from_secs(1200))
            .build()?;

        // 1. Download selected GGML model if missing
        let model_path = whisper_model_path_for(&self.data_dir, spec);
        if !model_path.is_file() {
            let part = dir.join(format!("{}.part", spec.file_name));
            let mut resp = client
                .get(spec.url)
                .send()
                .await
                .with_context(|| format!("download whisper model {}", spec.file_name))?
                .error_for_status()
                .with_context(|| format!("whisper model HTTP error ({})", spec.url))?;
            let total = resp.content_length().unwrap_or(spec.approx_bytes) as f32;
            let mut out = tokio::fs::File::create(&part).await?;
            let mut got: u64 = 0;
            use tokio::io::AsyncWriteExt;
            while let Some(chunk) = resp.chunk().await? {
                out.write_all(&chunk).await?;
                got += chunk.len() as u64;
                let pct = (got as f32 / total).clamp(0.04, 0.78);
                self.download_state.lock().await.2 = Some(pct);
            }
            out.flush().await?;
            drop(out);
            tokio::fs::rename(&part, &model_path).await?;
        }

        // 2. Download Windows whisper-server binary archive if missing
        let bin_path = whisper_binary_path(&self.data_dir);
        #[cfg(windows)]
        if !bin_path.is_file() {
            self.download_state.lock().await.2 = Some(0.80);
            let zip_url = resolve_whisper_zip_url(&client).await;
            let zip_path = dir.join("whisper-bin.zip.part");
            let mut resp = client
                .get(&zip_url)
                .send()
                .await
                .with_context(|| format!("download whisper-server archive from {zip_url}"))?
                .error_for_status()
                .with_context(|| format!("whisper-server archive HTTP error ({zip_url})"))?;
            let mut out = tokio::fs::File::create(&zip_path).await?;
            use tokio::io::AsyncWriteExt;
            while let Some(chunk) = resp.chunk().await? {
                out.write_all(&chunk).await?;
            }
            out.flush().await?;
            drop(out);

            self.download_state.lock().await.2 = Some(0.92);
            let dir_clone = dir.clone();
            let zip_clone = zip_path.clone();
            tokio::task::spawn_blocking(move || -> Result<()> {
                let file = std::fs::File::open(&zip_clone).context("open whisper zip")?;
                let mut archive = zip::ZipArchive::new(file).context("read whisper zip")?;
                let mut found_server = false;
                let mut entry_names: Vec<String> = Vec::new();
                for i in 0..archive.len() {
                    let mut entry = archive.by_index(i)?;
                    if entry.is_dir() {
                        continue;
                    }
                    let raw_name = entry.name().to_string();
                    let Some(fname) = Path::new(&raw_name).file_name().and_then(|n| n.to_str())
                    else {
                        continue;
                    };
                    let lower = fname.to_ascii_lowercase();
                    entry_names.push(fname.to_string());
                    if lower == "whisper-server.exe" || lower == "server.exe" {
                        found_server = true;
                        let mut target =
                            std::fs::File::create(dir_clone.join("whisper-server.exe"))?;
                        std::io::copy(&mut entry, &mut target)?;
                    } else if lower.ends_with(".dll") {
                        let mut target = std::fs::File::create(dir_clone.join(fname))?;
                        std::io::copy(&mut entry, &mut target)?;
                    }
                }
                if !found_server {
                    return Err(anyhow!(
                        "whisper-server.exe was not found in archive (entries: {})",
                        entry_names.join(", ")
                    ));
                }
                Ok(())
            })
            .await??;

            let _ = tokio::fs::remove_file(&zip_path).await;
            if !bin_path.is_file() {
                return Err(anyhow!(
                    "whisper-server.exe was not extracted into {}",
                    dir.display()
                ));
            }
        }

        // 3. Activate the freshly downloaded model and restart whisper-server on next use.
        tokio::fs::write(active_model_marker_path(&self.data_dir), spec.id).await?;
        self.stop().await;

        Ok(())
    }

    async fn ensure_running(&self) -> Result<u16> {
        let active = resolve_active_whisper_model(&self.data_dir);
        let mut guard = self.server.lock().await;
        if let Some(ref mut srv) = *guard {
            if srv.model_id == active.id && srv.child.try_wait()?.is_none() {
                return Ok(srv.port);
            }
            let _ = srv.child.kill().await;
        }
        *guard = None;

        let bin = whisper_binary_path(&self.data_dir);
        let model = whisper_model_path_for(&self.data_dir, active);
        if !bin.is_file() || !model.is_file() {
            return Err(anyhow!("Local Whisper is not installed."));
        }

        // Bind an ephemeral loopback port then hand it to whisper-server (DATA-4).
        let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
        let port = listener.local_addr()?.port();
        drop(listener);

        let mut cmd = tokio::process::Command::new(&bin);
        #[cfg(windows)]
        {
            cmd.creation_flags(0x0800_0000);
        }
        cmd.args([
            "--host",
            "127.0.0.1",
            "--port",
            &port.to_string(),
            "-m",
            &model.display().to_string(),
            "-l",
            "auto",
            "--no-timestamps",
        ])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);

        let child = cmd.spawn().context("spawn whisper-server")?;
        *guard = Some(RunningServer {
            port,
            model_id: active.id.to_string(),
            child,
        });
        drop(guard);

        // Wait up to 8s for HTTP readiness on loopback (larger models take ~2-4s to load into RAM).
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_millis(400))
            .build()?;
        let url = format!("http://127.0.0.1:{port}/");
        for _ in 0..40 {
            if client.get(&url).send().await.is_ok() {
                return Ok(port);
            }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        }
        Ok(port)
    }

    /// Transcribe WAV/PCM audio locally on `127.0.0.1` (VOICE-2: never leaves machine).
    pub async fn transcribe_wav(&self, wav_bytes: Vec<u8>, language: Option<&str>) -> Result<String> {
        let port = self.ensure_running().await?;
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(20))
            .build()?;
        let boundary = format!("----vcore-pilot-{}", uuid::Uuid::new_v4().simple());
        let mut body = Vec::with_capacity(wav_bytes.len() + 512);
        let push_field = |buf: &mut Vec<u8>, name: &str, val: &str| {
            buf.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{val}\r\n").as_bytes());
        };
        push_field(&mut body, "response_format", "json");
        push_field(&mut body, "temperature", "0.0");
        let lang_val = language
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .unwrap_or("auto");
        push_field(&mut body, "language", lang_val);
        body.extend_from_slice(
            format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"clip.wav\"\r\nContent-Type: audio/wav\r\n\r\n").as_bytes(),
        );
        body.extend_from_slice(&wav_bytes);
        body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

        let resp = client
            .post(format!("http://127.0.0.1:{port}/inference"))
            .header(
                reqwest::header::CONTENT_TYPE,
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(body)
            .send()
            .await
            .context("whisper-server request")?
            .error_for_status()?;
        let v: serde_json::Value = resp.json().await?;
        let text = v
            .get("text")
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        Ok(text)
    }
}

#[cfg(windows)]
async fn resolve_whisper_zip_url(client: &reqwest::Client) -> String {
    // Note: ggml-org/whisper.cpp `v1.9.x` tags are often source-only while adjacent `bNNNN`
    // build releases carry `whisper-bin-x64.zip`, so scan the latest releases list in order.
    if let Ok(resp) = client.get(WHISPER_RELEASES_API).send().await {
        if let Ok(resp) = resp.error_for_status() {
            if let Ok(val) = resp.json::<serde_json::Value>().await {
                if let Some(releases) = val.as_array() {
                    for rel in releases {
                        if let Some(assets) = rel.get("assets").and_then(|a| a.as_array()) {
                            if let Some(url) = assets.iter().find_map(|a| {
                                let name = a.get("name")?.as_str()?.to_ascii_lowercase();
                                if name == "whisper-bin-x64.zip" {
                                    a.get("browser_download_url")?.as_str().map(str::to_string)
                                } else {
                                    None
                                }
                            }) {
                                return url;
                            }
                        }
                    }
                }
            }
        }
    }
    WHISPER_BIN_FALLBACK_URL.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn chat_and_pilot_share_the_selected_model_across_restarts() {
        let root = std::env::temp_dir().join(format!("whisper-{}", uuid::Uuid::now_v7()));
        let dir = whisper_dir(&root);
        std::fs::create_dir_all(&dir).unwrap();
        let pilot = LocalWhisperManager::new(root.clone());
        // Model selection only checks file presence. No download or daemon needed.
        for spec in WHISPER_MODEL_CATALOG {
            assert!(pilot.select_model(spec.id).await.is_err());
            std::fs::write(whisper_model_path_for(&root, spec), []).unwrap();
        }
        for spec in WHISPER_MODEL_CATALOG {
            let status = pilot.select_model(spec.id).await.unwrap();
            assert_eq!(status.active_model_id, spec.id);
            assert_eq!(status.models.iter().filter(|m| m.active).count(), 1);
            let chat = LocalWhisperManager::new(root.clone());
            assert_eq!(chat.status().await.model_name, spec.file_name);
            assert_eq!(whisper_model_path(&root), dir.join(spec.file_name));
        }
        for spec in WHISPER_MODEL_CATALOG {
            pilot.remove_model(spec.id).await.unwrap();
        }
        std::fs::remove_dir(dir).unwrap();
        std::fs::remove_dir(root.join("pilot")).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
}
