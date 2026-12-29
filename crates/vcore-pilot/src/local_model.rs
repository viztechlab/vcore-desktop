//! Optional on-device Local Vision Model manager (OpenSky `on-device.js` parity).
//! Downloads `llama-server.exe` + `Qwen3VL-2B-Instruct-Q4_K_M.gguf` (~1.11 GB) +
//! `mmproj-Qwen3VL-2B-Instruct-F16.gguf` (~819 MB) on demand into `<data_dir>/pilot/local-model/`.
//! Runs strictly on `127.0.0.1:<ephemeral>` with a random secret `--api-prefix` and `--offline`.

use crate::engine::PilotLlmBackend;
use anyhow::{anyhow, Context, Result};
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use vcore_llm::WireApiType;

pub const LOCAL_VISION_PROVIDER_ID: &str = "local:qwen3-vl-2b";
pub const LOCAL_VISION_MODEL_ID: &str = "qwen3-vl-2b";
pub const LOCAL_VISION_MODEL_LABEL: &str = "Qwen3-VL 2B Instruct (Q4_K_M)";

/// Exact HuggingFace commit & filenames pinned by OpenSky `on-device.js`.
pub const HF_BASE_URL: &str =
    "https://huggingface.co/Qwen/Qwen3-VL-2B-Instruct-GGUF/resolve/52d6c8ffea26cc873ac5ad116f8631268d7eb503/";
pub const MODEL_GGUF_FILE: &str = "Qwen3VL-2B-Instruct-Q4_K_M.gguf";
pub const MODEL_GGUF_SIZE: u64 = 1_107_409_952;
pub const MMPROJ_GGUF_FILE: &str = "mmproj-Qwen3VL-2B-Instruct-F16.gguf";
pub const MMPROJ_GGUF_SIZE: u64 = 819_394_848;
pub const TOTAL_MODEL_BYTES: u64 = MODEL_GGUF_SIZE + MMPROJ_GGUF_SIZE;

const LLAMA_CPP_RELEASES_API: &str = "https://api.github.com/repos/ggml-org/llama.cpp/releases/latest";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalVisionStatus {
    pub installed: bool,
    pub binary_present: bool,
    pub model_present: bool,
    pub mmproj_present: bool,
    pub provider_id: String,
    pub model_id: String,
    pub model_label: String,
    pub total_bytes: u64,
    pub downloaded_bytes: u64,
    pub dir: String,
    pub running: bool,
    pub downloading: bool,
    pub download_progress: Option<f32>,
    pub download_stage: Option<String>,
    pub last_error: Option<String>,
}

pub fn local_model_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("pilot").join("local-model")
}

pub fn llama_binary_path(data_dir: &Path) -> PathBuf {
    let dir = local_model_dir(data_dir);
    #[cfg(windows)]
    {
        dir.join("llama-server.exe")
    }
    #[cfg(not(windows))]
    {
        dir.join("llama-server")
    }
}

pub fn model_gguf_path(data_dir: &Path) -> PathBuf {
    local_model_dir(data_dir).join(MODEL_GGUF_FILE)
}

pub fn mmproj_gguf_path(data_dir: &Path) -> PathBuf {
    local_model_dir(data_dir).join(MMPROJ_GGUF_FILE)
}

fn file_size_or_zero(path: &Path) -> u64 {
    std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

fn compute_saved_bytes(data_dir: &Path) -> (bool, bool, u64) {
    let dir = local_model_dir(data_dir);
    let m_path = dir.join(MODEL_GGUF_FILE);
    let p_path = dir.join(MMPROJ_GGUF_FILE);

    let m_size = file_size_or_zero(&m_path);
    let m_ready = m_size >= MODEL_GGUF_SIZE.saturating_sub(1024 * 1024) && m_path.is_file();
    let m_bytes = if m_ready {
        MODEL_GGUF_SIZE
    } else {
        file_size_or_zero(&dir.join(format!("{MODEL_GGUF_FILE}.part"))).min(MODEL_GGUF_SIZE)
    };

    let p_size = file_size_or_zero(&p_path);
    let p_ready = p_size >= MMPROJ_GGUF_SIZE.saturating_sub(1024 * 1024) && p_path.is_file();
    let p_bytes = if p_ready {
        MMPROJ_GGUF_SIZE
    } else {
        file_size_or_zero(&dir.join(format!("{MMPROJ_GGUF_FILE}.part"))).min(MMPROJ_GGUF_SIZE)
    };

    (m_ready, p_ready, m_bytes + p_bytes)
}

struct RunningLlama {
    url: String,
    child: tokio::process::Child,
}

#[derive(Default, Clone)]
struct DownloadState {
    downloading: bool,
    progress: Option<f32>,
    stage: Option<String>,
    downloaded_bytes: u64,
    last_error: Option<String>,
}

#[derive(Clone)]
pub struct LocalVisionManager {
    data_dir: PathBuf,
    server: Arc<Mutex<Option<RunningLlama>>>,
    dl_state: Arc<Mutex<DownloadState>>,
    dl_cancel: Arc<Mutex<Option<CancellationToken>>>,
}

impl LocalVisionManager {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            data_dir,
            server: Arc::new(Mutex::new(None)),
            dl_state: Arc::new(Mutex::new(DownloadState::default())),
            dl_cancel: Arc::new(Mutex::new(None)),
        }
    }

    pub async fn status(&self) -> LocalVisionStatus {
        let dir = local_model_dir(&self.data_dir);
        let bin_present = llama_binary_path(&self.data_dir).is_file();
        let (model_present, mmproj_present, saved_bytes) = compute_saved_bytes(&self.data_dir);
        let running = self.server.lock().await.is_some();
        let ds = self.dl_state.lock().await.clone();

        LocalVisionStatus {
            installed: bin_present && model_present && mmproj_present,
            binary_present: bin_present,
            model_present,
            mmproj_present,
            provider_id: LOCAL_VISION_PROVIDER_ID.into(),
            model_id: LOCAL_VISION_MODEL_ID.into(),
            model_label: LOCAL_VISION_MODEL_LABEL.into(),
            total_bytes: TOTAL_MODEL_BYTES,
            downloaded_bytes: if ds.downloading {
                ds.downloaded_bytes.max(saved_bytes)
            } else {
                saved_bytes
            },
            dir: dir.display().to_string(),
            running,
            downloading: ds.downloading,
            download_progress: ds.progress,
            download_stage: ds.stage,
            last_error: ds.last_error,
        }
    }

    pub async fn stop(&self) {
        if let Some(mut srv) = self.server.lock().await.take() {
            let _ = srv.child.kill().await;
        }
    }

    pub async fn cancel_install(&self) -> LocalVisionStatus {
        if let Some(token) = self.dl_cancel.lock().await.take() {
            token.cancel();
        }
        {
            let mut ds = self.dl_state.lock().await;
            ds.downloading = false;
            ds.stage = None;
            ds.progress = None;
            ds.last_error = None;
        }
        self.status().await
    }

    pub async fn remove(&self) -> Result<LocalVisionStatus> {
        let _ = self.cancel_install().await;
        self.stop().await;
        let dir = local_model_dir(&self.data_dir);
        if dir.exists() {
            let _ = tokio::fs::remove_dir_all(&dir).await;
        }
        *self.dl_state.lock().await = DownloadState::default();
        Ok(self.status().await)
    }

    /// Starts downloading `llama-server.exe` + `Qwen3VL-2B` GGUF + `mmproj` in the background
    /// and returns immediately with live status so HTTP requests never time out on ~1.9 GB.
    pub async fn start_install(&self) -> Result<LocalVisionStatus> {
        {
            let mut ds = self.dl_state.lock().await;
            if ds.downloading {
                return Ok(self.status().await);
            }
            ds.downloading = true;
            ds.progress = Some(0.01);
            ds.stage = Some("Preparing local model download…".into());
            ds.last_error = None;
        }

        let token = CancellationToken::new();
        *self.dl_cancel.lock().await = Some(token.clone());

        let mgr = self.clone();
        tokio::spawn(async move {
            let res = mgr.install_inner(token.clone()).await;
            let mut ds = mgr.dl_state.lock().await;
            ds.downloading = false;
            match res {
                Ok(()) => {
                    ds.progress = Some(1.0);
                    ds.stage = Some("Ready".into());
                    ds.downloaded_bytes = TOTAL_MODEL_BYTES;
                    ds.last_error = None;
                }
                Err(e) => {
                    if token.is_cancelled() {
                        ds.progress = None;
                        ds.stage = None;
                        ds.last_error = None;
                    } else {
                        ds.progress = None;
                        ds.stage = None;
                        ds.last_error = Some(e.to_string());
                    }
                }
            }
            *mgr.dl_cancel.lock().await = None;
        });

        Ok(self.status().await)
    }

    async fn install_inner(&self, cancel: CancellationToken) -> Result<()> {
        let dir = local_model_dir(&self.data_dir);
        tokio::fs::create_dir_all(&dir)
            .await
            .context("create local-model dir")?;

        let client = reqwest::Client::builder()
            .user_agent("VCORE-Cowork-Desktop")
            .connect_timeout(std::time::Duration::from_secs(30))
            .build()?;

        // 1. Download llama-server binary (Windows release zip from ggml-org/llama.cpp)
        #[cfg(windows)]
        if !llama_binary_path(&self.data_dir).is_file() {
            self.set_stage("Downloading llama-server runtime…", 0.02, 0)
                .await;
            self.download_llama_server_windows(&client, &dir, &cancel)
                .await?;
        }

        if cancel.is_cancelled() {
            return Err(anyhow!("Download cancelled."));
        }

        // 2. Download Qwen3VL-2B-Instruct-Q4_K_M.gguf (~1.11 GB)
        let model_path = model_gguf_path(&self.data_dir);
        let (model_ready, mmproj_ready, _) = compute_saved_bytes(&self.data_dir);
        if !model_ready {
            self.download_gguf_file(
                &client,
                &format!("{HF_BASE_URL}{MODEL_GGUF_FILE}"),
                &model_path,
                MODEL_GGUF_SIZE,
                0,
                "Downloading Qwen3-VL 2B model (1.11 GB)…",
                &cancel,
            )
            .await?;
        }

        if cancel.is_cancelled() {
            return Err(anyhow!("Download cancelled."));
        }

        // 3. Download mmproj-Qwen3VL-2B-Instruct-F16.gguf (~819 MB)
        let mmproj_path = mmproj_gguf_path(&self.data_dir);
        if !mmproj_ready {
            self.download_gguf_file(
                &client,
                &format!("{HF_BASE_URL}{MMPROJ_GGUF_FILE}"),
                &mmproj_path,
                MMPROJ_GGUF_SIZE,
                MODEL_GGUF_SIZE,
                "Downloading Qwen3-VL vision projector (819 MB)…",
                &cancel,
            )
            .await?;
        }

        Ok(())
    }

    async fn set_stage(&self, stage: &str, progress: f32, downloaded_bytes: u64) {
        let mut ds = self.dl_state.lock().await;
        ds.stage = Some(stage.to_string());
        ds.progress = Some(progress.clamp(0.0, 1.0));
        ds.downloaded_bytes = downloaded_bytes;
    }

    #[cfg(windows)]
    async fn download_llama_server_windows(
        &self,
        client: &reqwest::Client,
        dir: &Path,
        cancel: &CancellationToken,
    ) -> Result<()> {
        let release: Value = client
            .get(LLAMA_CPP_RELEASES_API)
            .send()
            .await
            .context("query llama.cpp latest release")?
            .error_for_status()?
            .json()
            .await?;

        let assets = release
            .get("assets")
            .and_then(Value::as_array)
            .ok_or_else(|| anyhow!("No release assets found for llama.cpp"))?;

        // Prefer Vulkan GPU acceleration on Windows x64, falling back to CPU x64.
        let pick_url = assets
            .iter()
            .find_map(|a| {
                let name = a.get("name")?.as_str()?.to_ascii_lowercase();
                if name.contains("win-vulkan-x64") && name.ends_with(".zip") {
                    a.get("browser_download_url")?.as_str().map(str::to_string)
                } else {
                    None
                }
            })
            .or_else(|| {
                assets.iter().find_map(|a| {
                    let name = a.get("name")?.as_str()?.to_ascii_lowercase();
                    if name.contains("win-cpu-x64") && name.ends_with(".zip") {
                        a.get("browser_download_url")?.as_str().map(str::to_string)
                    } else {
                        None
                    }
                })
            })
            .ok_or_else(|| anyhow!("No Windows x64 llama-server zip found in latest release."))?;

        let zip_path = dir.join("llama-server.zip.part");
        let mut resp = client
            .get(&pick_url)
            .send()
            .await
            .context("download llama-server zip")?
            .error_for_status()?;
        let mut out = tokio::fs::File::create(&zip_path).await?;
        use tokio::io::AsyncWriteExt;
        while let Some(chunk) = tokio::select! {
            _ = cancel.cancelled() => {
                drop(out);
                let _ = tokio::fs::remove_file(&zip_path).await;
                return Err(anyhow!("Download cancelled."));
            }
            c = resp.chunk() => c?,
        } {
            out.write_all(&chunk).await?;
        }
        out.flush().await?;
        drop(out);

        let dir_clone = dir.to_path_buf();
        let zip_clone = zip_path.clone();
        tokio::task::spawn_blocking(move || -> Result<()> {
            let file = std::fs::File::open(&zip_clone)?;
            let mut archive = zip::ZipArchive::new(file)?;
            let mut found_server = false;
            for i in 0..archive.len() {
                let mut entry = archive.by_index(i)?;
                let name = entry.name().to_string();
                let lower = name.to_ascii_lowercase();
                if lower.ends_with("llama-server.exe") || lower.ends_with(".dll") {
                    if let Some(fname) = Path::new(&name).file_name() {
                        if lower.ends_with("llama-server.exe") {
                            found_server = true;
                        }
                        let mut target = std::fs::File::create(dir_clone.join(fname))?;
                        std::io::copy(&mut entry, &mut target)?;
                    }
                }
            }
            if !found_server {
                return Err(anyhow!("llama-server.exe not found inside archive."));
            }
            Ok(())
        })
        .await??;

        let _ = tokio::fs::remove_file(&zip_path).await;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    async fn download_gguf_file(
        &self,
        client: &reqwest::Client,
        url: &str,
        dest: &Path,
        expected_size: u64,
        bytes_before: u64,
        stage_label: &str,
        cancel: &CancellationToken,
    ) -> Result<()> {
        let part = dest.with_extension("gguf.part");
        let existing = file_size_or_zero(&part);
        let resume_from = if existing > 0 && existing < expected_size {
            existing
        } else {
            0
        };

        let mut req = client.get(url);
        if resume_from > 0 {
            req = req.header(reqwest::header::RANGE, format!("bytes={resume_from}-"));
        }
        let mut resp = req.send().await.context(stage_label.to_string())?.error_for_status()?;

        let is_partial = resp.status() == reqwest::StatusCode::PARTIAL_CONTENT;
        let mut got = if is_partial { resume_from } else { 0 };

        let mut out = if is_partial {
            tokio::fs::OpenOptions::new()
                .append(true)
                .open(&part)
                .await?
        } else {
            tokio::fs::File::create(&part).await?
        };

        use tokio::io::AsyncWriteExt;
        let mut last_tick = std::time::Instant::now();
        while let Some(chunk) = tokio::select! {
            _ = cancel.cancelled() => {
                let _ = out.flush().await;
                return Err(anyhow!("Download cancelled."));
            }
            c = resp.chunk() => c?,
        } {
            out.write_all(&chunk).await?;
            got += chunk.len() as u64;
            if last_tick.elapsed() >= std::time::Duration::from_millis(250) {
                last_tick = std::time::Instant::now();
                let total_got = bytes_before + got;
                let pct = 0.04 + 0.95 * (total_got as f32 / TOTAL_MODEL_BYTES as f32);
                self.set_stage(stage_label, pct, total_got).await;
            }
        }
        out.flush().await?;
        drop(out);

        tokio::fs::rename(&part, dest).await?;
        Ok(())
    }

    /// Ensures `llama-server.exe` is running on `127.0.0.1` and returns a `PilotLlmBackend`
    /// pointed straight at its OpenAI-compatible `/v1/chat/completions` endpoint.
    pub async fn ensure_backend(&self) -> Result<PilotLlmBackend> {
        let url = self.ensure_running().await?;
        Ok(PilotLlmBackend {
            id: LOCAL_VISION_PROVIDER_ID.into(),
            name: LOCAL_VISION_MODEL_LABEL.into(),
            provider_type: "openai_compat".into(),
            api_type: WireApiType::ChatCompletions,
            base_url: Some(format!("{url}/v1/chat/completions")),
            use_full_url: true,
            api_key: "local".into(),
            model_id: LOCAL_VISION_MODEL_ID.into(),
            is_vision: true,
            vision_proxy: None,
            custom_headers: None,
            thinking_profile: None,
            default_thinking_level: None,
            custom_stream: None,
        })
    }

    pub async fn ensure_running(&self) -> Result<String> {
        let mut guard = self.server.lock().await;
        if let Some(ref mut srv) = *guard {
            if srv.child.try_wait()?.is_none() {
                return Ok(srv.url.clone());
            }
            *guard = None;
        }

        let bin = llama_binary_path(&self.data_dir);
        let dir = local_model_dir(&self.data_dir);
        let (model_ok, mmproj_ok, _) = compute_saved_bytes(&self.data_dir);
        if !bin.is_file() || !model_ok || !mmproj_ok {
            return Err(anyhow!(
                "Local Vision model is not installed yet. Download it (~1.9 GB) in Settings -> VCORE Pilot."
            ));
        }

        let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
        let port = listener.local_addr()?.port();
        drop(listener);

        let prefix = format!("/{}", Uuid::new_v4().simple());
        let url = format!("http://127.0.0.1:{port}{prefix}");

        let mut cmd = tokio::process::Command::new(&bin);
        cmd.current_dir(&dir)
            .args([
                "--host",
                "127.0.0.1",
                "--port",
                &port.to_string(),
                "--api-prefix",
                &prefix,
                "--model",
                MODEL_GGUF_FILE,
                "--mmproj",
                MMPROJ_GGUF_FILE,
                "--ctx-size",
                "8192",
                "--parallel",
                "1",
                "--offline",
                "--no-webui",
                "--jinja",
            ])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW

        let mut child = cmd.spawn().context("spawn llama-server")?;

        // Poll /health until ready (loading a 1.9 GB vision model on CPU can take 10-60s).
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(3))
            .build()?;
        let health_url = format!("{url}/health");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
        let mut ready = false;
        while std::time::Instant::now() < deadline {
            if let Ok(Some(code)) = child.try_wait() {
                return Err(anyhow!("llama-server exited early ({code})."));
            }
            if let Ok(resp) = client.get(&health_url).send().await {
                if resp.status().is_success() {
                    if let Ok(val) = resp.json::<Value>().await {
                        if val.get("status").and_then(Value::as_str) == Some("ok") {
                            ready = true;
                            break;
                        }
                    }
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        if !ready {
            let _ = child.kill().await;
            return Err(anyhow!(
                "Local Vision model timed out while loading. Ensure at least 8 GB RAM is available."
            ));
        }

        *guard = Some(RunningLlama {
            url: url.clone(),
            child,
        });
        Ok(url)
    }
}
