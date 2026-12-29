//! Offline Kokoro-82M Neural TTS manager powered by prebuilt `sherpa-onnx`
//! (`kokoro-int8-multi-lang-v1_0`, ~132 MB model + ~34 MB Windows x64 runtime).
//! Zero Python dependency, 100% offline, 53 voices across English US/UK,
//! Japanese, Mandarin, Spanish, French, Hindi, Italian, and Portuguese.

use anyhow::{anyhow, Context, Result};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::Mutex;

const SHERPA_RUNTIME_URL_WIN: &str =
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/sherpa-onnx-v2.0.4-win-x64-shared-MT-Release.tar.bz2";
const KOKORO_MODEL_URL: &str =
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-int8-multi-lang-v1_0.tar.bz2";
const KOKORO_MODEL_SUBDIR: &str = "kokoro-int8-multi-lang-v1_0";

#[derive(Debug, Clone, Copy)]
pub struct KokoroVoiceSpec {
    pub id: &'static str,
    pub sid: u32,
    pub label: &'static str,
    pub language: &'static str,
    pub gender: &'static str,
    pub sample_text: &'static str,
}

/// Curated flagship voices from `kokoro-int8-multi-lang-v1_0` (matches voices.bin speaker IDs).
pub const KOKORO_VOICE_CATALOG: &[KokoroVoiceSpec] = &[
    KokoroVoiceSpec {
        id: "af_heart",
        sid: 3,
        label: "Heart (US English · Flagship)",
        language: "en-US",
        gender: "Female",
        sample_text: "Hello! Kokoro 82M offline voice is ready and running locally.",
    },
    KokoroVoiceSpec {
        id: "af_bella",
        sid: 2,
        label: "Bella (US English · Warm)",
        language: "en-US",
        gender: "Female",
        sample_text: "Hi there! I am Bella, running completely offline on your device.",
    },
    KokoroVoiceSpec {
        id: "af_nova",
        sid: 7,
        label: "Nova (US English · Clear)",
        language: "en-US",
        gender: "Female",
        sample_text: "Nova offline neural voice is ready to assist you.",
    },
    KokoroVoiceSpec {
        id: "af_sarah",
        sid: 9,
        label: "Sarah (US English · Soft)",
        language: "en-US",
        gender: "Female",
        sample_text: "Hello! Sarah is ready for your voice conversation.",
    },
    KokoroVoiceSpec {
        id: "af_sky",
        sid: 10,
        label: "Sky (US English · Bright)",
        language: "en-US",
        gender: "Female",
        sample_text: "Hey! Sky offline voice is ready.",
    },
    KokoroVoiceSpec {
        id: "af_aoede",
        sid: 1,
        label: "Aoede (US English · Expressive)",
        language: "en-US",
        gender: "Female",
        sample_text: "Hello! Aoede neural voice is ready.",
    },
    KokoroVoiceSpec {
        id: "am_michael",
        sid: 16,
        label: "Michael (US English · Natural)",
        language: "en-US",
        gender: "Male",
        sample_text: "Hello! Michael offline neural voice is ready.",
    },
    KokoroVoiceSpec {
        id: "am_fenrir",
        sid: 14,
        label: "Fenrir (US English · Deep)",
        language: "en-US",
        gender: "Male",
        sample_text: "Fenrir offline voice is online and ready.",
    },
    KokoroVoiceSpec {
        id: "am_liam",
        sid: 15,
        label: "Liam (US English · Crisp)",
        language: "en-US",
        gender: "Male",
        sample_text: "Hi, I am Liam running locally with Kokoro 82M.",
    },
    KokoroVoiceSpec {
        id: "am_adam",
        sid: 11,
        label: "Adam (US English · Classic)",
        language: "en-US",
        gender: "Male",
        sample_text: "Hello! Adam offline voice is ready.",
    },
    KokoroVoiceSpec {
        id: "bf_emma",
        sid: 21,
        label: "Emma (British English)",
        language: "en-GB",
        gender: "Female",
        sample_text: "Hello! Emma British offline voice is ready.",
    },
    KokoroVoiceSpec {
        id: "bf_lily",
        sid: 23,
        label: "Lily (British English)",
        language: "en-GB",
        gender: "Female",
        sample_text: "Good day! Lily offline neural voice is ready.",
    },
    KokoroVoiceSpec {
        id: "bm_daniel",
        sid: 25,
        label: "Daniel (British English)",
        language: "en-GB",
        gender: "Male",
        sample_text: "Hello! Daniel British offline voice is ready.",
    },
    KokoroVoiceSpec {
        id: "bm_george",
        sid: 27,
        label: "George (British English)",
        language: "en-GB",
        gender: "Male",
        sample_text: "Hello there! George is ready to help.",
    },
    KokoroVoiceSpec {
        id: "jf_alpha",
        sid: 37,
        label: "Alpha (Japanese)",
        language: "ja-JP",
        gender: "Female",
        sample_text: "こんにちは、オフライン音声の準備ができました。",
    },
    KokoroVoiceSpec {
        id: "zf_xiaoxiao",
        sid: 47,
        label: "Xiaoxiao (Mandarin Chinese)",
        language: "zh-CN",
        gender: "Female",
        sample_text: "你好，离线语音已经准备好了。",
    },
    KokoroVoiceSpec {
        id: "ef_dora",
        sid: 30,
        label: "Dora (Spanish)",
        language: "es-ES",
        gender: "Female",
        sample_text: "Hola, la voz sin conexión está lista.",
    },
    KokoroVoiceSpec {
        id: "ff_siwis",
        sid: 33,
        label: "Siwis (French)",
        language: "fr-FR",
        gender: "Female",
        sample_text: "Bonjour, la voix hors ligne est prête.",
    },
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KokoroVoiceDto {
    pub id: String,
    pub sid: u32,
    pub label: String,
    pub language: String,
    pub gender: String,
    pub sample_text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KokoroTtsStatusDto {
    pub installed: bool,
    pub runtime_installed: bool,
    pub model_installed: bool,
    pub downloading: bool,
    pub download_progress: Option<f32>,
    pub download_stage: Option<String>,
    pub last_error: Option<String>,
    pub size_mb: u32,
    pub dir: String,
    pub voices: Vec<KokoroVoiceDto>,
}

#[derive(Debug, Clone, Default)]
struct DownloadState {
    downloading: bool,
    progress: Option<f32>,
    stage: Option<String>,
    last_error: Option<String>,
}

#[derive(Clone)]
pub struct KokoroTtsManager {
    data_dir: PathBuf,
    dl_state: Arc<Mutex<DownloadState>>,
}

fn kokoro_root(data_dir: &Path) -> PathBuf {
    data_dir.join("tts").join("kokoro")
}

fn find_file_recursive(root: &Path, target_name: &str, max_depth: usize) -> Option<PathBuf> {
    if !root.is_dir() || max_depth == 0 {
        return None;
    }
    let entries = std::fs::read_dir(root).ok()?;
    let mut subdirs = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if name.eq_ignore_ascii_case(target_name) {
                    return Some(path);
                }
            }
        } else if path.is_dir() {
            subdirs.push(path);
        }
    }
    for sub in subdirs {
        if let Some(found) = find_file_recursive(&sub, target_name, max_depth - 1) {
            return Some(found);
        }
    }
    None
}

fn sherpa_exe_path(data_dir: &Path) -> Option<PathBuf> {
    let runtime_dir = kokoro_root(data_dir).join("runtime");
    #[cfg(windows)]
    {
        find_file_recursive(&runtime_dir, "sherpa-onnx-offline-tts.exe", 4)
    }
    #[cfg(not(windows))]
    {
        find_file_recursive(&runtime_dir, "sherpa-onnx-offline-tts", 4)
    }
}

fn kokoro_model_dir(data_dir: &Path) -> PathBuf {
    kokoro_root(data_dir).join(KOKORO_MODEL_SUBDIR)
}

fn kokoro_onnx_path(data_dir: &Path) -> Option<PathBuf> {
    let dir = kokoro_model_dir(data_dir);
    let int8 = dir.join("model.int8.onnx");
    if int8.is_file() {
        return Some(int8);
    }
    let fp32 = dir.join("model.onnx");
    if fp32.is_file() {
        return Some(fp32);
    }
    None
}

fn resolve_voice(requested_voice: Option<&str>, language_hint: Option<&str>) -> &'static KokoroVoiceSpec {
    if let Some(v) = requested_voice.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(found) = KOKORO_VOICE_CATALOG
            .iter()
            .find(|spec| spec.id.eq_ignore_ascii_case(v) || spec.sid.to_string() == v)
        {
            return found;
        }
    }
    if let Some(lang) = language_hint.map(str::trim).filter(|s| !s.is_empty()) {
        let primary = lang
            .split(['-', '_'])
            .next()
            .unwrap_or(lang)
            .to_ascii_lowercase();
        if let Some(found) = KOKORO_VOICE_CATALOG.iter().find(|spec| {
            spec.language
                .split('-')
                .next()
                .unwrap_or("")
                .eq_ignore_ascii_case(&primary)
        }) {
            return found;
        }
    }
    &KOKORO_VOICE_CATALOG[0]
}

impl KokoroTtsManager {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            data_dir,
            dl_state: Arc::new(Mutex::new(DownloadState::default())),
        }
    }

    pub fn is_installed(&self) -> bool {
        self.runtime_installed() && self.model_installed()
    }

    fn runtime_installed(&self) -> bool {
        sherpa_exe_path(&self.data_dir).is_some()
    }

    fn model_installed(&self) -> bool {
        let dir = kokoro_model_dir(&self.data_dir);
        kokoro_onnx_path(&self.data_dir).is_some()
            && dir.join("voices.bin").is_file()
            && dir.join("tokens.txt").is_file()
            && dir.join("espeak-ng-data").is_dir()
    }

    pub async fn status(&self) -> KokoroTtsStatusDto {
        let runtime_installed = self.runtime_installed();
        let model_installed = self.model_installed();
        let st = self.dl_state.lock().await.clone();
        KokoroTtsStatusDto {
            installed: runtime_installed && model_installed,
            runtime_installed,
            model_installed,
            downloading: st.downloading,
            download_progress: st.progress,
            download_stage: st.stage,
            last_error: st.last_error,
            size_mb: 166,
            dir: kokoro_root(&self.data_dir).display().to_string(),
            voices: KOKORO_VOICE_CATALOG
                .iter()
                .map(|v| KokoroVoiceDto {
                    id: v.id.into(),
                    sid: v.sid,
                    label: v.label.into(),
                    language: v.language.into(),
                    gender: v.gender.into(),
                    sample_text: v.sample_text.into(),
                })
                .collect(),
        }
    }

    pub async fn start_install(&self) -> Result<KokoroTtsStatusDto> {
        {
            let mut st = self.dl_state.lock().await;
            if st.downloading {
                return Ok(self.status().await);
            }
            *st = DownloadState {
                downloading: true,
                progress: Some(0.02),
                stage: Some("Preparing download…".into()),
                last_error: None,
            };
        }

        let mgr = self.clone();
        tokio::spawn(async move {
            let res = mgr.install_inner().await;
            let mut st = mgr.dl_state.lock().await;
            match res {
                Ok(()) => {
                    *st = DownloadState {
                        downloading: false,
                        progress: Some(1.0),
                        stage: None,
                        last_error: None,
                    };
                }
                Err(e) => {
                    *st = DownloadState {
                        downloading: false,
                        progress: None,
                        stage: None,
                        last_error: Some(format!("{e:#}")),
                    };
                }
            }
        });

        Ok(self.status().await)
    }

    pub async fn remove(&self) -> Result<KokoroTtsStatusDto> {
        let root = kokoro_root(&self.data_dir);
        if root.exists() {
            tokio::fs::remove_dir_all(&root)
                .await
                .context("remove Kokoro-82M directory")?;
        }
        *self.dl_state.lock().await = DownloadState::default();
        Ok(self.status().await)
    }

    async fn set_progress(&self, pct: f32, stage: &str) {
        let mut st = self.dl_state.lock().await;
        st.progress = Some(pct.clamp(0.01, 0.99));
        st.stage = Some(stage.to_string());
    }

    async fn install_inner(&self) -> Result<()> {
        let root = kokoro_root(&self.data_dir);
        let runtime_dir = root.join("runtime");
        tokio::fs::create_dir_all(&runtime_dir)
            .await
            .context("create kokoro runtime dir")?;

        let client = reqwest::Client::builder()
            .user_agent("VCORE-Cowork-Desktop")
            .connect_timeout(std::time::Duration::from_secs(30))
            .timeout(std::time::Duration::from_secs(1200))
            .build()?;

        // 1. Download & extract Sherpa-ONNX Windows x64 runtime (~34 MB) if missing
        #[cfg(windows)]
        if !self.runtime_installed() {
            self.set_progress(0.04, "Downloading ONNX runtime (~34 MB)…")
                .await;
            let archive_path = root.join("sherpa-runtime.tar.bz2.part");
            download_with_progress(
                &client,
                SHERPA_RUNTIME_URL_WIN,
                &archive_path,
                34_000_000,
                |frac| {
                    let mgr = self.clone();
                    async move {
                        mgr.set_progress(0.04 + frac * 0.20, "Downloading ONNX runtime (~34 MB)…")
                            .await;
                    }
                },
            )
            .await
            .context("download sherpa-onnx runtime")?;

            self.set_progress(0.26, "Extracting ONNX runtime…").await;
            extract_tar_bz2(&archive_path, &runtime_dir).await?;
            let _ = tokio::fs::remove_file(&archive_path).await;
            if !self.runtime_installed() {
                return Err(anyhow!(
                    "sherpa-onnx-offline-tts.exe was not found after extracting runtime archive."
                ));
            }
        }

        // 2. Download & extract Kokoro-82M int8 multi-lang model (~132 MB) if missing
        if !self.model_installed() {
            self.set_progress(0.30, "Downloading Kokoro-82M model (~132 MB)…")
                .await;
            let archive_path = root.join("kokoro-model.tar.bz2.part");
            download_with_progress(
                &client,
                KOKORO_MODEL_URL,
                &archive_path,
                133_000_000,
                |frac| {
                    let mgr = self.clone();
                    async move {
                        mgr.set_progress(
                            0.30 + frac * 0.62,
                            "Downloading Kokoro-82M model (~132 MB)…",
                        )
                        .await;
                    }
                },
            )
            .await
            .context("download kokoro-82m model")?;

            self.set_progress(0.94, "Extracting Kokoro-82M model…").await;
            extract_tar_bz2(&archive_path, &root).await?;
            let _ = tokio::fs::remove_file(&archive_path).await;
            if !self.model_installed() {
                return Err(anyhow!(
                    "Kokoro-82M model files (model.int8.onnx, voices.bin, tokens.txt, espeak-ng-data) were not found after extraction."
                ));
            }
        }

        Ok(())
    }

    pub async fn synthesize_wav(
        &self,
        text: &str,
        requested_voice: Option<&str>,
        language_hint: Option<&str>,
        speed: f32,
    ) -> Result<Vec<u8>> {
        let exe = sherpa_exe_path(&self.data_dir).ok_or_else(|| {
            anyhow!("Kokoro-82M is not installed yet. Download it in Settings -> Voice & Audio.")
        })?;
        let onnx = kokoro_onnx_path(&self.data_dir).ok_or_else(|| {
            anyhow!("Kokoro-82M model is not installed yet. Download it in Settings -> Voice & Audio.")
        })?;
        let model_dir = kokoro_model_dir(&self.data_dir);
        let voices_bin = model_dir.join("voices.bin");
        let tokens_txt = model_dir.join("tokens.txt");
        let espeak_dir = model_dir.join("espeak-ng-data");
        if !voices_bin.is_file() || !tokens_txt.is_file() || !espeak_dir.is_dir() {
            return Err(anyhow!("Kokoro-82M installation is incomplete. Reinstall in Settings -> Voice & Audio."));
        }

        let spec = resolve_voice(requested_voice, language_hint);
        let length_scale = (1.0 / speed.clamp(0.5, 2.0)).clamp(0.5, 2.0);
        let tmp_wav = std::env::temp_dir().join(format!("vcore-kokoro-{}.wav", vcore_core::new_uuid_v7()));

        let mut cmd = tokio::process::Command::new(&exe);
        #[cfg(windows)]
        {
            cmd.creation_flags(0x0800_0000);
        }
        if let Some(parent) = exe.parent() {
            cmd.current_dir(parent);
        }
        cmd.arg(format!("--kokoro-model={}", onnx.display()))
            .arg(format!("--kokoro-voices={}", voices_bin.display()))
            .arg(format!("--kokoro-tokens={}", tokens_txt.display()))
            .arg(format!("--kokoro-data-dir={}", espeak_dir.display()))
            .arg(format!("--kokoro-length-scale={length_scale:.2}"))
            .arg(format!("--sid={}", spec.sid))
            .arg("--num-threads=4")
            .arg(format!("--output-filename={}", tmp_wav.display()));

        let dict_dir = model_dir.join("dict");
        if dict_dir.is_dir() {
            cmd.arg(format!("--kokoro-dict-dir={}", dict_dir.display()));
        }
        let lex_en = model_dir.join("lexicon-us-en.txt");
        let lex_zh = model_dir.join("lexicon-zh.txt");
        let lexicons: Vec<String> = [&lex_en, &lex_zh]
            .iter()
            .filter(|p| p.is_file())
            .map(|p| p.display().to_string())
            .collect();
        if !lexicons.is_empty() {
            cmd.arg(format!("--kokoro-lexicon={}", lexicons.join(",")));
        }

        cmd.arg(text.trim())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());

        let output = tokio::time::timeout(std::time::Duration::from_secs(45), cmd.output())
            .await
            .map_err(|_| anyhow!("Kokoro-82M synthesis timed out."))?
            .context("run sherpa-onnx-offline-tts")?;

        if !output.status.success() {
            let _ = tokio::fs::remove_file(&tmp_wav).await;
            let stderr = String::from_utf8_lossy(&output.stderr);
            let msg: String = stderr.trim().chars().take(260).collect();
            return Err(anyhow!(
                "Kokoro-82M failed: {}",
                if msg.is_empty() { "unknown error" } else { &msg }
            ));
        }

        let wav = tokio::fs::read(&tmp_wav)
            .await
            .context("read Kokoro-82M wav output")?;
        let _ = tokio::fs::remove_file(&tmp_wav).await;
        if wav.len() < 44 {
            return Err(anyhow!("Kokoro-82M returned empty audio."));
        }
        Ok(wav)
    }
}

async fn download_with_progress<F, Fut>(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    fallback_total: u64,
    on_progress: F,
) -> Result<()>
where
    F: Fn(f32) -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    use tokio::io::AsyncWriteExt;
    let mut resp = client
        .get(url)
        .send()
        .await
        .with_context(|| format!("request {url}"))?
        .error_for_status()
        .with_context(|| format!("HTTP error for {url}"))?;
    let total = resp.content_length().unwrap_or(fallback_total).max(1) as f32;
    let mut out = tokio::fs::File::create(dest).await?;
    let mut got: u64 = 0;
    let mut last_reported: u64 = 0;
    while let Some(chunk) = resp.chunk().await? {
        out.write_all(&chunk).await?;
        got += chunk.len() as u64;
        if got - last_reported >= 512 * 1024 {
            last_reported = got;
            on_progress((got as f32 / total).clamp(0.0, 1.0)).await;
        }
    }
    out.flush().await?;
    Ok(())
}

async fn extract_tar_bz2(archive: &Path, dest_dir: &Path) -> Result<()> {
    let mut cmd = tokio::process::Command::new("tar");
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000);
    }
    cmd.args(["-xjf"])
        .arg(archive)
        .arg("-C")
        .arg(dest_dir)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let output = cmd.output().await.context("run tar -xjf")?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(anyhow!("Failed extracting archive: {}", stderr.trim()));
    }
    Ok(())
}
