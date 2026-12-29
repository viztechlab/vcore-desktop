//! Offline Neural Text-to-Speech manager (Piper TTS) with per-language auto-download & auto-install.
//! Stores runtime + voice packs under `<data_dir>/voice/piper/`:
//! - `bin/piper.exe` + `onnxruntime.dll` + `espeak-ng-data/` (auto-installed once with first voice)
//! - `voices/<id>.onnx` + `<id>.onnx.json` (~63 MB per language)

use anyhow::{anyhow, Context, Result};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;

const PIPER_WIN_ZIP_URL: &str =
    "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip";
const HF_VOICES_BASE: &str = "https://huggingface.co/rhasspy/piper-voices/resolve/main/";

#[derive(Debug, Clone, Copy)]
pub struct VoicePackSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub language: &'static str,
    pub lang_label: &'static str,
    pub sample_text: &'static str,
    pub hf_subpath: &'static str,
    pub size_mb: u32,
}

pub const LOCAL_VOICE_CATALOG: &[VoicePackSpec] = &[
    VoicePackSpec {
        id: "id_ID-news_tts-medium",
        label: "Indonesian (News Neural)",
        language: "id-ID",
        lang_label: "Indonesian",
        sample_text: "Halo, suara Bahasa Indonesia offline VCORE sudah siap digunakan.",
        hf_subpath: "id/id_ID/news_tts/medium/id_ID-news_tts-medium",
        size_mb: 63,
    },
    VoicePackSpec {
        id: "en_US-amy-medium",
        label: "English US — Amy (Female)",
        language: "en-US",
        lang_label: "English (US)",
        sample_text: "Hello! VCORE offline neural voice is ready.",
        hf_subpath: "en/en_US/amy/medium/en_US-amy-medium",
        size_mb: 63,
    },
    VoicePackSpec {
        id: "en_US-ryan-medium",
        label: "English US — Ryan (Male)",
        language: "en-US",
        lang_label: "English (US)",
        sample_text: "Hello! VCORE offline neural voice is ready.",
        hf_subpath: "en/en_US/ryan/medium/en_US-ryan-medium",
        size_mb: 63,
    },
    VoicePackSpec {
        id: "zh_CN-huayan-medium",
        label: "Chinese — Huayan (Mandarin)",
        language: "zh-CN",
        lang_label: "Chinese",
        sample_text: "你好，VCORE 离线语音已经准备好了。",
        hf_subpath: "zh/zh_CN/huayan/medium/zh_CN-huayan-medium",
        size_mb: 63,
    },
    VoicePackSpec {
        id: "es_ES-davefx-medium",
        label: "Spanish — Davefx",
        language: "es-ES",
        lang_label: "Spanish",
        sample_text: "Hola, la voz neuronal sin conexión de VCORE está lista.",
        hf_subpath: "es/es_ES/davefx/medium/es_ES-davefx-medium",
        size_mb: 63,
    },
    VoicePackSpec {
        id: "fr_FR-siwis-medium",
        label: "French — Siwis",
        language: "fr-FR",
        lang_label: "French",
        sample_text: "Bonjour, la voix neuronale hors ligne VCORE est prête.",
        hf_subpath: "fr/fr_FR/siwis/medium/fr_FR-siwis-medium",
        size_mb: 63,
    },
    VoicePackSpec {
        id: "de_DE-thorsten-medium",
        label: "German — Thorsten",
        language: "de-DE",
        lang_label: "German",
        sample_text: "Hallo, die Offline-Stimme von VCORE ist einsatzbereit.",
        hf_subpath: "de/de_DE/thorsten/medium/de_DE-thorsten-medium",
        size_mb: 63,
    },
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalVoicePackDto {
    pub id: String,
    pub label: String,
    pub language: String,
    pub lang_label: String,
    pub sample_text: String,
    pub size_mb: u32,
    pub installed: bool,
    pub downloading: bool,
    pub download_progress: Option<f32>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalTtsStatusDto {
    pub runtime_installed: bool,
    pub installed_count: usize,
    pub dir: String,
    pub voices: Vec<LocalVoicePackDto>,
}

#[derive(Default, Clone)]
struct VoiceDlState {
    downloading: bool,
    progress: Option<f32>,
    last_error: Option<String>,
}

#[derive(Clone)]
pub struct LocalTtsManager {
    data_dir: PathBuf,
    dl_states: Arc<Mutex<HashMap<String, VoiceDlState>>>,
}

pub fn piper_root(data_dir: &Path) -> PathBuf {
    data_dir.join("voice").join("piper")
}

pub fn piper_bin_dir(data_dir: &Path) -> PathBuf {
    piper_root(data_dir).join("bin")
}

pub fn piper_exe_path(data_dir: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        piper_bin_dir(data_dir).join("piper.exe")
    }
    #[cfg(not(windows))]
    {
        piper_bin_dir(data_dir).join("piper")
    }
}

pub fn piper_voices_dir(data_dir: &Path) -> PathBuf {
    piper_root(data_dir).join("voices")
}

pub fn voice_onnx_path(data_dir: &Path, voice_id: &str) -> PathBuf {
    piper_voices_dir(data_dir).join(format!("{voice_id}.onnx"))
}

pub fn voice_json_path(data_dir: &Path, voice_id: &str) -> PathBuf {
    piper_voices_dir(data_dir).join(format!("{voice_id}.onnx.json"))
}

pub fn find_spec(voice_id: &str) -> Option<&'static VoicePackSpec> {
    LOCAL_VOICE_CATALOG.iter().find(|v| v.id == voice_id)
}

impl LocalTtsManager {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            data_dir,
            dl_states: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn is_voice_installed(&self, voice_id: &str) -> bool {
        piper_exe_path(&self.data_dir).is_file()
            && voice_onnx_path(&self.data_dir, voice_id).is_file()
            && voice_json_path(&self.data_dir, voice_id).is_file()
    }

    pub async fn status(&self) -> LocalTtsStatusDto {
        let runtime_installed = piper_exe_path(&self.data_dir).is_file();
        let states = self.dl_states.lock().await.clone();
        let mut voices = Vec::with_capacity(LOCAL_VOICE_CATALOG.len());
        let mut installed_count = 0;

        for spec in LOCAL_VOICE_CATALOG {
            let installed = self.is_voice_installed(spec.id);
            if installed {
                installed_count += 1;
            }
            let st = states.get(spec.id).cloned().unwrap_or_default();
            voices.push(LocalVoicePackDto {
                id: spec.id.into(),
                label: spec.label.into(),
                language: spec.language.into(),
                lang_label: spec.lang_label.into(),
                sample_text: spec.sample_text.into(),
                size_mb: spec.size_mb,
                installed,
                downloading: st.downloading,
                download_progress: st.progress,
                last_error: st.last_error,
            });
        }

        LocalTtsStatusDto {
            runtime_installed,
            installed_count,
            dir: piper_root(&self.data_dir).display().to_string(),
            voices,
        }
    }

    /// Resolve the best installed local voice pack for a requested voice ID or language hint.
    pub fn pick_installed_voice(
        &self,
        requested_voice: Option<&str>,
        language_hint: Option<&str>,
    ) -> Option<&'static VoicePackSpec> {
        if !piper_exe_path(&self.data_dir).is_file() {
            return None;
        }
        if let Some(vid) = requested_voice.map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(spec) = find_spec(vid) {
                if self.is_voice_installed(spec.id) {
                    return Some(spec);
                }
            }
        }
        if let Some(lang) = language_hint.map(str::trim).filter(|s| !s.is_empty()) {
            let primary = lang
                .split(['-', '_'])
                .next()
                .unwrap_or(lang)
                .to_ascii_lowercase();
            if let Some(spec) = LOCAL_VOICE_CATALOG.iter().find(|s| {
                self.is_voice_installed(s.id)
                    && s.language
                        .split('-')
                        .next()
                        .unwrap_or("")
                        .eq_ignore_ascii_case(&primary)
            }) {
                return Some(spec);
            }
        }
        LOCAL_VOICE_CATALOG
            .iter()
            .find(|s| self.is_voice_installed(s.id))
    }

    /// Auto-download & auto-install Piper runtime (if missing) + the selected language voice pack in the background.
    pub async fn start_install(&self, voice_id: &str) -> Result<LocalTtsStatusDto> {
        let Some(spec) = find_spec(voice_id) else {
            return Err(anyhow!("Unknown voice pack: {voice_id}"));
        };
        {
            let mut map = self.dl_states.lock().await;
            if map.get(voice_id).is_some_and(|s| s.downloading) {
                return Ok(self.status().await);
            }
            map.insert(
                voice_id.to_string(),
                VoiceDlState {
                    downloading: true,
                    progress: Some(0.04),
                    last_error: None,
                },
            );
        }

        let mgr = self.clone();
        let vid = spec.id.to_string();
        tokio::spawn(async move {
            let res = mgr.install_inner(spec).await;
            let mut map = mgr.dl_states.lock().await;
            match res {
                Ok(()) => {
                    map.insert(
                        vid,
                        VoiceDlState {
                            downloading: false,
                            progress: Some(1.0),
                            last_error: None,
                        },
                    );
                }
                Err(e) => {
                    map.insert(
                        vid,
                        VoiceDlState {
                            downloading: false,
                            progress: None,
                            last_error: Some(format!("{e:#}")),
                        },
                    );
                }
            }
        });

        Ok(self.status().await)
    }

    async fn set_progress(&self, voice_id: &str, pct: f32) {
        let mut map = self.dl_states.lock().await;
        if let Some(st) = map.get_mut(voice_id) {
            st.progress = Some(pct.clamp(0.0, 1.0));
        }
    }

    async fn install_inner(&self, spec: &VoicePackSpec) -> Result<()> {
        let bin_dir = piper_bin_dir(&self.data_dir);
        let voices_dir = piper_voices_dir(&self.data_dir);
        tokio::fs::create_dir_all(&bin_dir)
            .await
            .context("create piper bin dir")?;
        tokio::fs::create_dir_all(&voices_dir)
            .await
            .context("create piper voices dir")?;

        let client = reqwest::Client::builder()
            .user_agent("VCORE-Cowork-Desktop")
            .connect_timeout(std::time::Duration::from_secs(30))
            .timeout(std::time::Duration::from_secs(600))
            .build()?;

        // 1. Download & extract Piper Windows runtime once (~20 MB) if missing
        #[cfg(windows)]
        if !piper_exe_path(&self.data_dir).is_file() {
            self.set_progress(spec.id, 0.08).await;
            let zip_path = piper_root(&self.data_dir).join("piper-runtime.zip.part");
            let mut resp = client
                .get(PIPER_WIN_ZIP_URL)
                .send()
                .await
                .context("download piper runtime")?
                .error_for_status()
                .context("piper runtime HTTP error")?;
            let total = resp.content_length().unwrap_or(20_000_000) as f32;
            let mut out = tokio::fs::File::create(&zip_path).await?;
            let mut got: u64 = 0;
            while let Some(chunk) = resp.chunk().await? {
                out.write_all(&chunk).await?;
                got += chunk.len() as u64;
                self.set_progress(spec.id, 0.08 + 0.22 * (got as f32 / total).min(1.0))
                    .await;
            }
            out.flush().await?;
            drop(out);

            let bin_dir_clone = bin_dir.clone();
            let zip_clone = zip_path.clone();
            tokio::task::spawn_blocking(move || -> Result<()> {
                let file = std::fs::File::open(&zip_clone).context("open piper zip")?;
                let mut archive = zip::ZipArchive::new(file).context("read piper zip")?;
                for i in 0..archive.len() {
                    let mut entry = archive.by_index(i)?;
                    let raw = entry.name().replace('\\', "/");
                    // Strip leading `piper/` directory inside archive
                    let rel = raw.strip_prefix("piper/").unwrap_or(&raw);
                    if rel.is_empty() || rel.contains("..") {
                        continue;
                    }
                    let target = bin_dir_clone.join(rel);
                    if entry.is_dir() {
                        std::fs::create_dir_all(&target)?;
                    } else {
                        if let Some(parent) = target.parent() {
                            std::fs::create_dir_all(parent)?;
                        }
                        let mut out_file = std::fs::File::create(&target)?;
                        std::io::copy(&mut entry, &mut out_file)?;
                    }
                }
                Ok(())
            })
            .await??;

            let _ = tokio::fs::remove_file(&zip_path).await;
            if !piper_exe_path(&self.data_dir).is_file() {
                return Err(anyhow!("piper.exe was not found after extracting archive."));
            }
        }

        // 2. Download `.onnx.json` config (~5 KB) and strip multi-codepoint phoneme keys
        //    (e.g. `id_ID-news_tts-medium` has 2-char diphthongs like "aɪ" that piper.exe rejects).
        self.set_progress(spec.id, 0.34).await;
        let json_path = voice_json_path(&self.data_dir, spec.id);
        if !json_path.is_file() {
            let url = format!("{HF_VOICES_BASE}{}.onnx.json", spec.hf_subpath);
            let bytes = client
                .get(&url)
                .send()
                .await
                .with_context(|| format!("download voice config ({url})"))?
                .error_for_status()?
                .bytes()
                .await?;
            tokio::fs::write(&json_path, &bytes).await?;
        }
        let _ = sanitize_piper_config_file(&json_path).await;

        // 3. Download `.onnx` neural voice model (~63 MB) atomically via `.part`
        let onnx_path = voice_onnx_path(&self.data_dir, spec.id);
        if !onnx_path.is_file() {
            let url = format!("{HF_VOICES_BASE}{}.onnx", spec.hf_subpath);
            let part = voices_dir.join(format!("{}.onnx.part", spec.id));
            let mut resp = client
                .get(&url)
                .send()
                .await
                .with_context(|| format!("download voice model ({url})"))?
                .error_for_status()?;
            let total = resp
                .content_length()
                .unwrap_or((spec.size_mb as u64) * 1_000_000) as f32;
            let mut out = tokio::fs::File::create(&part).await?;
            let mut got: u64 = 0;
            while let Some(chunk) = resp.chunk().await? {
                out.write_all(&chunk).await?;
                got += chunk.len() as u64;
                let pct = 0.36 + 0.62 * (got as f32 / total).min(1.0);
                self.set_progress(spec.id, pct).await;
            }
            out.flush().await?;
            drop(out);
            tokio::fs::rename(&part, &onnx_path).await?;
        }

        Ok(())
    }

    pub async fn remove_voice(&self, voice_id: &str) -> Result<LocalTtsStatusDto> {
        let _ = tokio::fs::remove_file(voice_onnx_path(&self.data_dir, voice_id)).await;
        let _ = tokio::fs::remove_file(voice_json_path(&self.data_dir, voice_id)).await;
        let _ = tokio::fs::remove_file(
            piper_voices_dir(&self.data_dir).join(format!("{voice_id}.onnx.part")),
        )
        .await;
        self.dl_states.lock().await.remove(voice_id);
        Ok(self.status().await)
    }

    /// Synthesize text to WAV bytes offline using Piper TTS (~100-250ms on CPU).
    pub async fn synthesize_wav(
        &self,
        text: &str,
        requested_voice: Option<&str>,
        language_hint: Option<&str>,
        speed: f32,
    ) -> Result<Vec<u8>> {
        let spec = self
            .pick_installed_voice(requested_voice, language_hint)
            .ok_or_else(|| {
                anyhow!(
                    "No offline neural voice is installed. Download a voice pack in Settings -> Voice & Audio."
                )
            })?;

        let bin = piper_exe_path(&self.data_dir);
        let bin_dir = piper_bin_dir(&self.data_dir);
        let onnx = voice_onnx_path(&self.data_dir, spec.id);
        let cfg = voice_json_path(&self.data_dir, spec.id);
        let espeak_dir = bin_dir.join("espeak-ng-data");

        // Ensure already-downloaded voice configs have single-codepoint phoneme keys only.
        let _ = sanitize_piper_config_file(&cfg).await;

        let tmp_wav = std::env::temp_dir().join(format!(
            "vcore-piper-{}.wav",
            vcore_core::new_uuid_v7().replace('-', "")
        ));

        let length_scale = (1.0 / speed.clamp(0.6, 1.8)).clamp(0.55, 1.7);
        let mut cmd = tokio::process::Command::new(&bin);
        cmd.current_dir(&bin_dir)
            .args([
                "--model",
                &onnx.display().to_string(),
                "--config",
                &cfg.display().to_string(),
                "--length_scale",
                &format!("{length_scale:.2}"),
                "--output_file",
                &tmp_wav.display().to_string(),
            ])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped());
        if espeak_dir.is_dir() {
            cmd.args(["--espeak_data", &espeak_dir.display().to_string()]);
        }
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000);

        let mut child = cmd.spawn().context("spawn piper TTS")?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(text.as_bytes()).await?;
            stdin.write_all(b"\n").await?;
            let _ = stdin.shutdown().await;
        }

        let output = tokio::time::timeout(
            std::time::Duration::from_secs(20),
            child.wait_with_output(),
        )
        .await
        .map_err(|_| anyhow!("Offline TTS synthesis timed out."))??;

        if !output.status.success() {
            let _ = tokio::fs::remove_file(&tmp_wav).await;
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(anyhow!(
                "Offline TTS failed: {}",
                stderr.trim().chars().take(200).collect::<String>()
            ));
        }

        let wav_bytes = tokio::fs::read(&tmp_wav)
            .await
            .context("read synthesized wav")?;
        let _ = tokio::fs::remove_file(&tmp_wav).await;
        if wav_bytes.len() <= 44 {
            return Err(anyhow!("Offline TTS produced empty audio."));
        }
        Ok(wav_bytes)
    }
}

/// Remove multi-codepoint keys (like `"aɪ"`, `"aʊ"`, `"ɔɪ"`, `"eɪ"`, `"oʊ"`) from Piper's
/// `phoneme_id_map` so `piper.exe` (which requires single UTF-32 codepoint keys) loads cleanly.
async fn sanitize_piper_config_file(path: &Path) -> Result<()> {
    let raw = tokio::fs::read_to_string(path).await?;
    let mut val: serde_json::Value = serde_json::from_str(&raw)?;
    let mut changed = false;
    if let Some(map) = val.get_mut("phoneme_id_map").and_then(|v| v.as_object_mut()) {
        let before = map.len();
        map.retain(|k, _| k.chars().count() == 1);
        if map.len() != before {
            changed = true;
        }
    }
    if changed {
        let updated = serde_json::to_string_pretty(&val)?;
        tokio::fs::write(path, updated).await?;
    }
    Ok(())
}
