import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Download, Headphones, Loader2, Mic, Play, Radio, RefreshCw, Sparkles, Trash2, Volume2 } from 'lucide-react';
import { VoiceIdleSetting } from './VoiceIdle';
import { Combobox } from './ui/Combobox';
import { Switch } from './ui/Switch';
import { vcoreApi, type EdgeVoiceDto, type LocalVoicePackDto, type VoiceCapabilitiesDto } from '../lib/api';
import { WhisperModels } from './WhisperModels';
import { toast } from '../lib/toast';
import {
  AUDIO_PREFS_EVENT,
  getAudioPrefs,
  isMicSecureContextBlocked,
  listAudioDevices,
  playTestTone,
  requestMicrophoneAccess,
  setAudioPrefs,
  supportsOutputSelection,
  type AudioDeviceInfo,
  type AudioDevicePrefs,
} from '../lib/audio-devices';
import {
  GEMINI_LIVE_VOICES,
  OPENAI_TTS_VOICES,
  OPENAI_LIVE_VOICES,
  VOICE_LANGUAGE_OPTIONS,
  VOICE_PREFS_EVENT,
  VoiceSpeechPlayer,
  getVoicePrefs,
  listSystemVoices,
  setVoicePrefs,
  type VoicePrefs,
} from '../lib/voice-engine';

/**
 * Settings -> Voice & Audio:
 * - Speaker (output) and Microphone (input) devices (Discord-style)
 * - Record Audio (dictation) and Voice Mode (hands-free / push-to-talk) settings
 */
export function AudioSettings() {
  const [prefs, setPrefs] = useState<AudioDevicePrefs>(() => getAudioPrefs());
  const [voicePrefs, setVoicePrefsState] = useState<VoicePrefs>(() => getVoicePrefs());
  const [caps, setCaps] = useState<VoiceCapabilitiesDto | null>(null);
  const [edgeVoices, setEdgeVoices] = useState<EdgeVoiceDto[]>([]);
  const [systemVoices, setSystemVoices] = useState<SpeechSynthesisVoice[]>(() => listSystemVoices());
  const [inputs, setInputs] = useState<AudioDeviceInfo[]>([]);
  const [outputs, setOutputs] = useState<AudioDeviceInfo[]>([]);
  const [labelsAvailable, setLabelsAvailable] = useState(true);
  const [canSelectOutput, setCanSelectOutput] = useState(() => supportsOutputSelection());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testingVoice, setTestingVoice] = useState(false);
  const [previewingPackId, setPreviewingPackId] = useState<string | null>(null);
  const micBlockedByHttp = isMicSecureContextBlocked();

  async function refresh() {
    setError('');
    try {
      const [devices, voiceCaps, eVoices] = await Promise.all([
        listAudioDevices(),
        vcoreApi.getVoiceCapabilities().catch(() => null),
        vcoreApi.getEdgeTtsVoices().catch(() => []),
      ]);
      setInputs(devices.inputs);
      setOutputs(devices.outputs);
      setLabelsAvailable(devices.labelsAvailable);
      setCanSelectOutput(devices.canSelectOutput);
      if (voiceCaps) setCaps(voiceCaps);
      if (Array.isArray(eVoices) && eVoices.length > 0) setEdgeVoices(eVoices);
      setSystemVoices(listSystemVoices());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => {
    const initTimer = window.setTimeout(() => { void refresh(); }, 0);
    const md = navigator.mediaDevices;
    const onDeviceChange = () => void refresh();
    md?.addEventListener?.('devicechange', onDeviceChange);
    const onPrefs = () => setPrefs(getAudioPrefs());
    const onVoicePrefs = () => setVoicePrefsState(getVoicePrefs());
    const onVoicesChanged = () => setSystemVoices(listSystemVoices());
    window.addEventListener(AUDIO_PREFS_EVENT, onPrefs);
    window.addEventListener(VOICE_PREFS_EVENT, onVoicePrefs);
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.addEventListener?.('voiceschanged', onVoicesChanged);
    }
    return () => {
      window.clearTimeout(initTimer);
      md?.removeEventListener?.('devicechange', onDeviceChange);
      window.removeEventListener(AUDIO_PREFS_EVENT, onPrefs);
      window.removeEventListener(VOICE_PREFS_EVENT, onVoicePrefs);
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.removeEventListener?.('voiceschanged', onVoicesChanged);
      }
    };
  }, []);

  const change = (patch: Partial<AudioDevicePrefs>) => {
    setPrefs(setAudioPrefs(patch));
  };

  const changeVoice = (patch: Partial<VoicePrefs>) => {
    setVoicePrefsState(setVoicePrefs(patch));
  };

  const kokoroDownloading = Boolean(caps?.kokoroTts?.downloading);
  useEffect(() => {
    if (!kokoroDownloading) return;
    const timer = window.setInterval(() => {
      void vcoreApi
        .getKokoroStatus()
        .then((kt) => {
          setCaps((prev) =>
            prev
              ? {
                  ...prev,
                  kokoroTts: kt,
                  ttsAvailable:
                    kt.installed ||
                    (prev.localTts?.installedCount ?? 0) > 0 ||
                    prev.ttsBackends.length > 0,
                }
              : prev,
          );
          if (!kt.downloading) {
            if (kt.installed) toast.success('Kokoro-82M Offline TTS installed and ready!');
            else if (kt.lastError) toast.error(kt.lastError);
          }
        })
        .catch(() => {});
    }, 1000);
    return () => window.clearInterval(timer);
  }, [kokoroDownloading]);

  async function handleInstallKokoro() {
    try {
      const kt = await vcoreApi.installKokoro();
      setCaps((prev) => (prev ? { ...prev, kokoroTts: kt } : prev));
      toast.info('Downloading Kokoro-82M Offline Neural TTS (~166 MB)…');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to start Kokoro-82M download');
    }
  }

  async function handleRemoveKokoro() {
    try {
      const kt = await vcoreApi.removeKokoro();
      setCaps((prev) =>
        prev
          ? {
              ...prev,
              kokoroTts: kt,
              ttsAvailable:
                (prev.localTts?.installedCount ?? 0) > 0 || prev.ttsBackends.length > 0,
            }
          : prev,
      );
      toast.success('Kokoro-82M removed.');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to remove Kokoro-82M');
    }
  }

  const anyLocalTtsDownloading = Boolean(caps?.localTts?.voices?.some((v) => v.downloading));
  useEffect(() => {
    if (!anyLocalTtsDownloading) return;
    const timer = window.setInterval(() => {
      void vcoreApi
        .getLocalTtsVoices()
        .then((lt) => {
          setCaps((prev) =>
            prev
              ? {
                  ...prev,
                  localTts: lt,
                  ttsAvailable: lt.installedCount > 0 || prev.ttsBackends.length > 0,
                }
              : prev,
          );
        })
        .catch(() => {});
    }, 1000);
    return () => window.clearInterval(timer);
  }, [anyLocalTtsDownloading]);

  async function handleInstallLocalVoice(pack: LocalVoicePackDto) {
    try {
      const lt = await vcoreApi.installLocalTtsVoice(pack.id);
      setCaps((prev) => (prev ? { ...prev, localTts: lt } : prev));
      toast.info(`Downloading & installing ${pack.label}…`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : `Failed to download ${pack.label}`);
    }
  }

  async function handleDeleteLocalVoice(pack: LocalVoicePackDto) {
    try {
      const lt = await vcoreApi.deleteLocalTtsVoice(pack.id);
      setCaps((prev) =>
        prev
          ? {
              ...prev,
              localTts: lt,
              ttsAvailable: lt.installedCount > 0 || prev.ttsBackends.length > 0,
            }
          : prev,
      );
      if (voicePrefs.ttsLocalVoice === pack.id) {
        changeVoice({ ttsLocalVoice: '' });
      }
      toast.success(`Removed ${pack.label}.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : `Failed to remove ${pack.label}`);
    }
  }

  async function handlePreviewLocalVoice(pack: LocalVoicePackDto) {
    setPreviewingPackId(pack.id);
    try {
      const blob = await vcoreApi.speakAudio({
        text: pack.sampleText,
        voice: pack.id,
        speed: voicePrefs.ttsSpeed,
        engine: 'local_piper',
        language: pack.language,
      });
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      const finishPreview = () => {
        URL.revokeObjectURL(url);
        setPreviewingPackId((cur) => (cur === pack.id ? null : cur));
      };
      audio.addEventListener('ended', finishPreview);
      audio.addEventListener('error', finishPreview);
      await audio.play();
    } catch (e) {
      setPreviewingPackId(null);
      toast.error(e instanceof Error ? e.message : 'Preview failed');
    }
  }

  async function allowMicrophone() {
    setBusy(true);
    setError('');
    try {
      await requestMicrophoneAccess();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function testSpeaker() {
    setTesting(true);
    setError('');
    try {
      await playTestTone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setTesting(false);
    }
  }

  async function testVoiceSample() {
    setTestingVoice(true);
    setError('');
    const player = new VoiceSpeechPlayer({
      onStateChange: (speaking) => {
        if (!speaking) setTestingVoice(false);
      },
    });
    player.setCapabilities(caps);
    try {
      const sample =
        voicePrefs.language === 'id-ID'
          ? 'Halo, mode suara VCORE siap digunakan.'
          : 'Hello! VCORE Voice Mode is ready.';
      player.enqueue(sample);
      window.setTimeout(() => {
        setTestingVoice(false);
      }, 6000);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setTestingVoice(false);
    }
  }

  const outputOptions = useMemo(() => {
    const list = [
      { value: '', label: 'System default', sublabel: 'Follows your Windows speaker setting' },
      ...outputs.map((d) => ({ value: d.deviceId, label: d.label, sublabel: 'Speaker' })),
    ];
    if (prefs.outputId && !outputs.some((d) => d.deviceId === prefs.outputId)) {
      list.push({ value: prefs.outputId, label: 'Unavailable speaker', sublabel: 'Disconnected - falls back to System default' });
    }
    return list;
  }, [outputs, prefs.outputId]);

  const inputOptions = useMemo(() => {
    const list = [
      { value: '', label: 'System default', sublabel: 'Follows your Windows microphone setting' },
      ...inputs.map((d) => ({ value: d.deviceId, label: d.label, sublabel: 'Microphone' })),
    ];
    if (prefs.inputId && !inputs.some((d) => d.deviceId === prefs.inputId)) {
      list.push({ value: prefs.inputId, label: 'Unavailable microphone', sublabel: 'Disconnected - falls back to System default' });
    }
    return list;
  }, [inputs, prefs.inputId]);

  const sttBackendOptions = useMemo(
    () => [
      { value: '', label: 'Auto (best audio backend)', sublabel: 'Uses active audio model or Whisper' },
      ...(caps?.sttBackends ?? []).map((b) => ({
        value: b.id,
        label: b.name,
        sublabel: `${b.modelId} · ${b.mode}`,
      })),
    ],
    [caps],
  );

  const ttsBackendOptions = useMemo(
    () => [
      { value: '', label: 'Auto (default TTS backend)', sublabel: 'Uses active OpenAI-compatible TTS backend' },
      ...(caps?.ttsBackends ?? []).map((b) => ({
        value: b.id,
        label: b.name,
        sublabel: b.modelId,
      })),
    ],
    [caps],
  );

  const liveBackendOptions = useMemo(
    () => [
      { value: '', label: 'Auto (Active Gemini / OpenAI chat model)', sublabel: 'Uses Native Live when chat model supports it, else Cascaded' },
      ...(caps?.liveBackends ?? []).map((b) => ({
        value: b.id,
        label: b.name,
        sublabel: `${b.modelId} · ${b.mode === 'gemini_live' ? 'Gemini Live' : 'OpenAI Realtime'}`,
      })),
    ],
    [caps],
  );

  const edgeVoiceOptions = useMemo(
    () => [
      { value: '', label: 'Auto (matches reply language)', sublabel: 'Gadis for Indonesian, Ava Multilingual for English, etc.' },
      ...edgeVoices.map((v) => ({
        value: v.shortName,
        label: v.friendlyName,
        sublabel: `${v.locale}${v.gender ? ` · ${v.gender}` : ''}`,
      })),
    ],
    [edgeVoices],
  );

  const installedLocalVoices = useMemo(
    () => (caps?.localTts?.voices ?? []).filter((v) => v.installed),
    [caps?.localTts?.voices],
  );

  const localVoiceOptions = useMemo(
    () => [
      { value: '', label: 'Auto (matches reply language)', sublabel: 'Automatically picks the downloaded voice for each language' },
      ...installedLocalVoices.map((v) => ({
        value: v.id,
        label: v.label,
        sublabel: `${v.language} · Offline Neural`,
        badge: 'Offline',
      })),
    ],
    [installedLocalVoices],
  );

  const combinedAutoVoiceOptions = useMemo(
    () => [
      { value: '', label: 'Auto (matches spoken language)', sublabel: 'Prefers downloaded Offline Neural voices, then System voices' },
      ...installedLocalVoices.map((v) => ({
        value: `local:${v.id}`,
        label: v.label,
        sublabel: `${v.language} · Offline Neural`,
        badge: 'Offline',
        group: 'Downloaded Offline Voices',
      })),
      ...systemVoices.slice(0, 80).map((v) => ({
        value: v.voiceURI,
        label: v.name.replace(/Microsoft |Google /g, ''),
        sublabel: v.lang,
        group: installedLocalVoices.length > 0 ? 'System Voices (Windows)' : undefined,
      })),
    ],
    [installedLocalVoices, systemVoices],
  );

  const systemVoiceOptions = useMemo(
    () => [
      { value: '', label: 'Auto (matches spoken language)', sublabel: 'Prefers Natural / Neural voices' },
      ...systemVoices.slice(0, 80).map((v) => ({
        value: v.voiceURI,
        label: v.name.replace(/Microsoft |Google /g, ''),
        sublabel: v.lang,
      })),
    ],
    [systemVoices],
  );

  return (
    <section className="space-y-4 text-xs">
      <div>
        <h2 className="text-base font-semibold tracking-tight flex items-center gap-1.5">
          <Headphones size={15} /> Voice &amp; Audio
        </h2>
        <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
          Choose your speaker and microphone devices, and customize Record Audio dictation and live
          Voice Mode.
        </p>
      </div>

      {/* Speaker & Microphone card */}
      <div
        className="p-4 rounded-xl border space-y-4"
        style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
      >
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--text)' }}>
            <Volume2 size={14} /> Speaker / Audio output
          </div>
          <Combobox
            className="w-full"
            size="sm"
            searchable
            searchPlaceholder="Search speakers…"
            value={prefs.outputId}
            options={outputOptions}
            onChange={(v) => change({ outputId: v })}
            title="Speaker / Audio output"
            ariaLabel="Speaker / Audio output"
            placeholder="System default"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <small style={{ color: 'var(--text-muted)' }}>
              {canSelectOutput
                ? 'System default follows the Windows output device. Pick a specific speaker to pin it.'
                : 'This WebView does not support choosing a speaker; System default is used.'}
            </small>
            <button
              type="button"
              disabled={testing}
              onClick={() => void testSpeaker()}
              className="shrink-0 h-8 px-2.5 rounded-lg border inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-50"
              style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
              title="Play a short test tone through the selected speaker"
            >
              <Play size={12} /> {testing ? 'Playing…' : 'Test speaker'}
            </button>
          </div>
        </div>

        <div
          className="pt-4 border-t space-y-2"
          style={{ borderColor: 'var(--border-muted)' }}
        >
          <div className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--text)' }}>
            <Mic size={14} /> Microphone / Audio input
          </div>
          <Combobox
            className="w-full"
            size="sm"
            searchable
            searchPlaceholder="Search microphones…"
            value={prefs.inputId}
            options={inputOptions}
            onChange={(v) => change({ inputId: v })}
            title="Microphone / Audio input"
            ariaLabel="Microphone / Audio input"
            placeholder="System default"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <small style={{ color: 'var(--text-muted)' }}>
              {labelsAvailable
                ? 'System default follows the Windows input device. Pick a specific microphone to pin it.'
                : 'Device names need microphone permission. Allow access to see the real names.'}
            </small>
            <div className="flex items-center gap-1.5 shrink-0">
              {!labelsAvailable && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void allowMicrophone()}
                  className="h-8 px-2.5 rounded-lg border inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                  style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                  title="Allow microphone access so device names appear"
                >
                  <Mic size={12} /> {busy ? 'Allowing…' : 'Allow mic'}
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void refresh()}
                className="h-8 px-2.5 rounded-lg border inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                title="Refresh device list"
              >
                <RefreshCw size={12} /> Refresh
              </button>
            </div>
          </div>
        </div>

        {micBlockedByHttp && (
          <div
            role="note"
            className="px-3 py-2 rounded-lg border text-[11px] leading-relaxed"
            style={{
              borderColor: 'color-mix(in srgb, var(--warning) 45%, var(--border))',
              color: 'var(--warning)',
              background: 'color-mix(in srgb, var(--warning) 8%, var(--bg))',
            }}
          >
            Microphone access is blocked by your browser over plain HTTP. To use Record Audio and
            Voice Mode on paired devices, enable <strong>Local HTTPS (Self-signed)</strong> or{' '}
            <strong>Cloudflare Tunnel</strong> in <strong>Settings &rarr; Pairing</strong>.
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="px-3 py-2 rounded-lg border text-[11px]"
            style={{ borderColor: 'var(--border)', color: 'var(--error)', background: 'var(--bg)' }}
          >
            {error}
          </div>
        )}
      </div>

      {/* Record Audio & Voice Mode card */}
      <div
        className="p-4 rounded-xl border space-y-4"
        style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--text)' }}>
            <Sparkles size={14} /> Record Audio &amp; Voice Mode
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
            <span
              className="px-2 py-0.5 rounded-full border"
              style={{
                borderColor: 'var(--border)',
                background: 'var(--bg)',
                color: caps?.localWhisper?.installed ? 'var(--success)' : 'var(--text-muted)',
              }}
            >
              {caps?.localWhisper?.installed ? 'Local Whisper ready (~260ms)' : 'Local Whisper not installed'}
            </span>
            <span
              className="px-2 py-0.5 rounded-full border"
              style={{
                borderColor: 'var(--border)',
                background: 'var(--bg)',
                color: caps?.liveAvailable ? 'var(--success)' : 'var(--text-muted)',
              }}
            >
              {caps?.liveAvailable
                ? `${caps.liveBackends.length} Native Live ready`
                : 'Cascaded Voice Mode'}
            </span>
          </div>
        </div>

        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          Chat and VCORE Pilot share these input and output settings. Native Realtime uses the live voice instead of text-to-speech.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <div className="font-medium" style={{ color: 'var(--text)' }}>Speech-to-Text engine</div>
            <Combobox
              className="w-full"
              size="sm"
              value={voicePrefs.sttEngine}
              options={[
                { value: 'auto', label: 'Auto (Recommended)', sublabel: 'Local Whisper if installed, else AI backend / browser' },
                { value: 'local_whisper', label: 'Local Whisper (Offline ~260ms)', sublabel: 'Fast on-device transcription, zero API cost' },
                { value: 'backend', label: 'AI Backend', sublabel: 'Cloud Whisper / Gemini / Groq audio API' },
                { value: 'browser', label: 'Browser Speech API', sublabel: 'Built-in live dictation (when supported)' },
              ]}
              onChange={(v) => changeVoice({ sttEngine: v as VoicePrefs['sttEngine'] })}
              ariaLabel="Speech-to-Text engine"
            />
          </div>

          <div className="space-y-1.5">
            <div className="font-medium" style={{ color: 'var(--text)' }}>Spoken language</div>
            <Combobox
              className="w-full"
              size="sm"
              searchable
              value={voicePrefs.language}
              options={VOICE_LANGUAGE_OPTIONS}
              onChange={(v) => changeVoice({ language: v })}
              ariaLabel="Spoken language"
            />
          </div>

          <WhisperModels status={caps?.localWhisper} onChange={st => setCaps(prev => prev ? {
            ...prev, localWhisper: st, sttAvailable: st.installed || prev.sttBackends.length > 0,
          } : prev)} />

          {voicePrefs.sttEngine !== 'browser' && voicePrefs.sttEngine !== 'local_whisper' && (
            <div className="space-y-1.5 sm:col-span-2">
              <div className="font-medium" style={{ color: 'var(--text)' }}>Transcription AI backend (cloud fallback)</div>
              <Combobox
                className="w-full"
                size="sm"
                searchable
                value={voicePrefs.sttBackendId}
                options={sttBackendOptions}
                onChange={(v) => changeVoice({ sttBackendId: v })}
                ariaLabel="Transcription AI backend"
              />
            </div>
          )}
        </div>

        {/* Native Live Speech-to-Speech vs Cascaded Voice Mode */}
        <div className="pt-3 border-t space-y-3" style={{ borderColor: 'var(--border-muted)' }}>
          <div className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--text)' }}>
            <Radio size={13} /> Native Live Voice Mode (Gemini Live &amp; OpenAI Realtime)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="font-medium" style={{ color: 'var(--text)' }}>Voice Mode engine</div>
              <Combobox
                className="w-full"
                size="sm"
                value={voicePrefs.voiceModeEngine}
                options={[
                  { value: 'auto', label: 'Auto (Recommended)', sublabel: 'Native Live for Gemini/OpenAI, Cascaded for Claude/DeepSeek' },
                  { value: 'live', label: 'Always Native Live (~300-500ms)', sublabel: 'Direct audio-to-audio via Gemini Live or OpenAI Realtime' },
                  { value: 'cascaded', label: 'Always Cascaded (Full Tools)', sublabel: 'Uses active chat model + full workspace/MCP tools' },
                ]}
                onChange={(v) => changeVoice({ voiceModeEngine: v as VoicePrefs['voiceModeEngine'] })}
                ariaLabel="Voice Mode engine"
              />
            </div>

            <div className="space-y-1.5">
              <div className="font-medium">Gemini Live voice</div>
              <Combobox className="w-full" size="sm" value={voicePrefs.liveVoice}
                options={GEMINI_LIVE_VOICES} onChange={liveVoice => changeVoice({ liveVoice })}
                ariaLabel="Gemini Live voice" />
            </div>
            <div className="space-y-1.5">
              <div className="font-medium">OpenAI Realtime voice</div>
              <Combobox className="w-full" size="sm" value={voicePrefs.openaiLiveVoice}
                options={OPENAI_LIVE_VOICES} onChange={openaiLiveVoice => changeVoice({ openaiLiveVoice })}
                ariaLabel="OpenAI Realtime voice" />
            </div>

            {voicePrefs.voiceModeEngine !== 'cascaded' && (
              <div className="space-y-1.5 sm:col-span-2">
                <div className="font-medium" style={{ color: 'var(--text)' }}>Native Live backend</div>
                <Combobox
                  className="w-full"
                  size="sm"
                  searchable
                  value={voicePrefs.liveBackendId}
                  options={liveBackendOptions}
                  onChange={(v) => changeVoice({ liveBackendId: v })}
                  ariaLabel="Native Live backend"
                />
                <small style={{ color: 'var(--text-dim)' }}>
                  Anthropic Claude, DeepSeek, and Ollama do not provide a native speech-to-speech API and automatically run through the fast Cascaded pipeline with full workspace tools.
                </small>
              </div>
            )}
          </div>
        </div>

        <div className="pt-3 border-t grid grid-cols-1 sm:grid-cols-2 gap-3" style={{ borderColor: 'var(--border-muted)' }}>
          <div className="space-y-1.5">
            <div className="font-medium" style={{ color: 'var(--text)' }}>Voice Mode input</div>
            <Combobox
              className="w-full"
              size="sm"
              value={voicePrefs.voiceInputMode}
              options={[
                { value: 'hands-free', label: 'Hands-free (Auto-send)', sublabel: 'Detects when you finish speaking' },
                { value: 'push-to-talk', label: 'Push-to-talk (Hold Space)', sublabel: 'Hold Space or Talk button to speak' },
              ]}
              onChange={(v) => changeVoice({ voiceInputMode: v as VoicePrefs['voiceInputMode'] })}
              ariaLabel="Voice Mode input"
            />
          </div>

          <div className="space-y-1.5">
            <div className="font-medium" style={{ color: 'var(--text)' }}>Pause before auto-send</div>
            <Combobox
              className="w-full"
              size="sm"
              value={String(voicePrefs.vadSilenceMs)}
              options={[
                { value: '800', label: '0.8s (Snappy)', sublabel: 'Fast turn-taking' },
                { value: '1300', label: '1.3s (Balanced)', sublabel: 'Natural conversational pause' },
                { value: '1800', label: '1.8s (Relaxed)', sublabel: 'Room to think mid-sentence' },
                { value: '2400', label: '2.4s (Patient)', sublabel: 'Longer pauses allowed' },
              ]}
              onChange={(v) => changeVoice({ vadSilenceMs: Number(v) || 1300 })}
              ariaLabel="Pause before auto-send"
            />
          </div>

          <div className="space-y-1.5">
            <div className="font-medium" style={{ color: 'var(--text)' }}>Voice output (TTS) engine</div>
            <Combobox
              className="w-full"
              size="sm"
              value={voicePrefs.ttsEngine}
              options={[
                { value: 'auto', label: 'Auto (Recommended)', sublabel: 'Uses installed Offline Neural voices, else AI / System' },
                { value: 'edge_neural', label: 'Edge Neural Voices (Free · 300+ voices)', sublabel: 'Streaming Microsoft Neural voices across 100+ languages (ID Gadis/Ardi, EN, JP, etc.)' },
                { value: 'kokoro', label: 'Kokoro-82M (Offline Studio Quality)', sublabel: 'Ultra-natural 82M local neural TTS (EN US/UK, JP, ZH, ES, FR · 100% offline)' },
                { value: 'local_piper', label: 'Offline Neural Voices (Piper)', sublabel: 'Fast local Piper neural TTS per language including Indonesian (100% offline)' },
                { value: 'system', label: 'System Voices (Windows SAPI)', sublabel: 'Built-in OS voices' },
                { value: 'backend', label: 'AI Voice (OpenAI TTS)', sublabel: 'High-fidelity /audio/speech API (requires OpenAI / TTS backend)' },
              ]}
              onChange={(v) => changeVoice({ ttsEngine: v as VoicePrefs['ttsEngine'] })}
              ariaLabel="Voice output engine"
            />
          </div>

          <div className="space-y-1.5">
            <div className="font-medium" style={{ color: 'var(--text)' }}>Speech speed</div>
            <Combobox
              className="w-full"
              size="sm"
              value={String(voicePrefs.ttsSpeed)}
              options={[
                { value: '0.85', label: '0.85× (Slower)' },
                { value: '1', label: '1.0× (Normal)' },
                { value: '1.15', label: '1.15× (Crisp)' },
                { value: '1.3', label: '1.3× (Fast)' },
              ]}
              onChange={(v) => changeVoice({ ttsSpeed: Number(v) || 1.0 })}
              ariaLabel="Speech speed"
            />
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <div className="flex items-center justify-between gap-2">
              <div className="font-medium" style={{ color: 'var(--text)' }}>
                {voicePrefs.ttsEngine === 'backend'
                  ? 'AI Voice preset'
                  : voicePrefs.ttsEngine === 'edge_neural'
                    ? `Edge Neural voice (${edgeVoices.length || '300+'} voices · 100+ languages)`
                    : voicePrefs.ttsEngine === 'kokoro'
                      ? 'Kokoro-82M voice (Offline)'
                      : voicePrefs.ttsEngine === 'local_piper'
                        ? 'Offline Neural voice (Piper)'
                        : voicePrefs.ttsEngine === 'auto'
                          ? 'Speaker voice'
                          : 'System speaker voice'}
              </div>
              <button
                type="button"
                disabled={testingVoice}
                onClick={() => void testVoiceSample()}
                className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-50 text-[11px]"
                style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
              >
                <Play size={11} /> {testingVoice ? 'Speaking…' : 'Preview voice'}
              </button>
            </div>
            {voicePrefs.ttsEngine === 'edge_neural' ? (
              <Combobox
                className="w-full"
                size="sm"
                searchable
                searchPlaceholder="Search by language or name (e.g. id-ID, Gadis, Ardi, en-US, ja-JP)…"
                value={voicePrefs.ttsEdgeVoice}
                options={edgeVoiceOptions}
                onChange={(v) => changeVoice({ ttsEdgeVoice: v })}
                ariaLabel="Edge Neural voice"
              />
            ) : voicePrefs.ttsEngine === 'kokoro' ? (
              <Combobox
                className="w-full"
                size="sm"
                searchable
                searchPlaceholder="Search Kokoro voice (Heart, Bella, Michael, Emma, Alpha, Xiaoxiao)…"
                value={voicePrefs.ttsKokoroVoice}
                options={(caps?.kokoroTts?.voices ?? []).map((v) => ({
                  value: v.id,
                  label: v.label,
                  sublabel: `${v.language} · ${v.gender}`,
                }))}
                onChange={(v) => changeVoice({ ttsKokoroVoice: v })}
                ariaLabel="Kokoro-82M voice"
              />
            ) : voicePrefs.ttsEngine === 'local_piper' ? (
              <Combobox
                className="w-full"
                size="sm"
                searchable
                value={voicePrefs.ttsLocalVoice}
                options={localVoiceOptions}
                onChange={(v) => changeVoice({ ttsLocalVoice: v })}
                ariaLabel="Offline Neural voice"
              />
            ) : voicePrefs.ttsEngine === 'backend' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Combobox
                  className="w-full"
                  size="sm"
                  value={voicePrefs.ttsBackendVoice}
                  options={OPENAI_TTS_VOICES}
                  onChange={(v) => changeVoice({ ttsBackendVoice: v })}
                  ariaLabel="AI Voice preset"
                />
                {ttsBackendOptions.length > 1 && (
                  <Combobox
                    className="w-full"
                    size="sm"
                    value={voicePrefs.ttsBackendId}
                    options={ttsBackendOptions}
                    onChange={(v) => changeVoice({ ttsBackendId: v })}
                    ariaLabel="TTS backend"
                  />
                )}
              </div>
            ) : voicePrefs.ttsEngine === 'auto' ? (
              <Combobox
                className="w-full"
                size="sm"
                searchable
                value={voicePrefs.ttsLocalVoice ? `local:${voicePrefs.ttsLocalVoice}` : voicePrefs.ttsVoice}
                options={combinedAutoVoiceOptions}
                onChange={(v) => {
                  if (v.startsWith('local:')) {
                    changeVoice({ ttsLocalVoice: v.slice('local:'.length), ttsVoice: '' });
                  } else {
                    changeVoice({ ttsLocalVoice: '', ttsVoice: v });
                  }
                }}
                ariaLabel="Speaker voice"
              />
            ) : (
              <Combobox
                className="w-full"
                size="sm"
                searchable
                value={voicePrefs.ttsVoice}
                options={systemVoiceOptions}
                onChange={(v) => changeVoice({ ttsVoice: v })}
                ariaLabel="System speaker voice"
              />
            )}
          </div>

          {/* Offline Kokoro-82M Neural TTS (~166 MB, zero Python, 18 flagship voices) */}
          {caps?.kokoroTts && (
            <div
              className="sm:col-span-2 px-3 py-2.5 rounded-lg border space-y-2"
              style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5 font-medium flex-wrap" style={{ color: 'var(--text)' }}>
                    <span>Kokoro-82M Offline Neural TTS (~{caps.kokoroTts.sizeMb} MB)</span>
                    {caps.kokoroTts.installed && (
                      <span className="inline-flex items-center gap-1 text-[10.5px]" style={{ color: 'var(--success)' }}>
                        <CheckCircle2 size={11} /> Installed · {caps.kokoroTts.voices.length} voices
                      </span>
                    )}
                    {caps.kokoroTts.installed && voicePrefs.ttsEngine === 'kokoro' && (
                      <span
                        className="px-1.5 py-0.5 rounded-full text-[10px] font-medium"
                        style={{ background: 'var(--bg-active)', color: 'var(--text)' }}
                      >
                        Active
                      </span>
                    )}
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Studio-quality 82M local neural TTS (Sherpa-ONNX, zero Python) - English US/UK, Japanese, Mandarin, Spanish &amp; French. Great high-naturalness alternative to Piper.
                  </div>
                  {caps.kokoroTts.downloading && caps.kokoroTts.downloadStage && (
                    <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                      {caps.kokoroTts.downloadStage}
                    </div>
                  )}
                  {caps.kokoroTts.lastError && (
                    <div className="text-[10.5px]" style={{ color: 'var(--error)' }}>
                      {caps.kokoroTts.lastError}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {caps.kokoroTts.downloading ? (
                    <span
                      className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1.5 text-[11px]"
                      style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                    >
                      <Loader2 size={11} className="animate-spin" />
                      <span>
                        {typeof caps.kokoroTts.downloadProgress === 'number'
                          ? `${Math.round(caps.kokoroTts.downloadProgress * 100)}%`
                          : 'Installing…'}
                      </span>
                    </span>
                  ) : caps.kokoroTts.installed ? (
                    <>
                      {voicePrefs.ttsEngine !== 'kokoro' && (
                        <button
                          type="button"
                          onClick={() => {
                            changeVoice({ ttsEngine: 'kokoro' });
                            toast.success('Switched Voice Output to Kokoro-82M (Offline)');
                          }}
                          className="h-7 px-2.5 rounded-lg border text-[11px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
                          style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                        >
                          Use Kokoro
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleRemoveKokoro()}
                        className="h-7 w-7 rounded-lg border inline-flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
                        style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                        title="Remove Kokoro-82M (~166 MB)"
                        aria-label="Remove Kokoro-82M"
                      >
                        <Trash2 size={11} />
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleInstallKokoro()}
                      className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1.5 text-[11px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                    >
                      <Download size={11} />
                      <span>Download &amp; Install</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Per-Language Downloadable Offline Neural Voices (Piper TTS) */}
          {caps?.localTts && (
            <div className="sm:col-span-2 space-y-2 pt-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-medium" style={{ color: 'var(--text)' }}>
                    Offline Neural Voice Packs (Auto-Download &amp; Install per Language)
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Download natural neural voices (~63 MB each) to speak Indonesian, English, and more 100% offline without Windows language packs or API keys.
                  </div>
                </div>
                {caps.localTts.installedCount > 0 && (
                  <span
                    className="px-2 py-0.5 rounded-full border text-[10.5px]"
                    style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--success)' }}
                  >
                    {caps.localTts.installedCount} voice{caps.localTts.installedCount === 1 ? '' : 's'} installed
                  </span>
                )}
              </div>

              <div className="rounded-lg border divide-y" style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}>
                {caps.localTts.voices.map((pack) => {
                  const isActive =
                    pack.installed &&
                    (voicePrefs.ttsLocalVoice === pack.id ||
                      (!voicePrefs.ttsLocalVoice &&
                        (voicePrefs.language || 'id-ID').toLowerCase().startsWith(pack.language.slice(0, 2).toLowerCase())));
                  return (
                    <div
                      key={pack.id}
                      className="px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                      style={{ borderColor: 'var(--border-muted)' }}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className="px-1.5 py-0.5 rounded font-mono text-[10px] border"
                            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                          >
                            {pack.language}
                          </span>
                          <span className="font-medium text-[12px]" style={{ color: 'var(--text)' }}>
                            {pack.label}
                          </span>
                          <span className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                            ~{pack.sizeMb} MB
                          </span>
                          {pack.installed && (
                            <span className="inline-flex items-center gap-0.5 text-[10.5px]" style={{ color: 'var(--success)' }}>
                              <CheckCircle2 size={11} /> Installed
                            </span>
                          )}
                          {isActive && (
                            <span
                              className="px-1.5 py-0.5 rounded-full text-[10px] font-medium"
                              style={{ background: 'var(--bg-active)', color: 'var(--text)' }}
                            >
                              Active
                            </span>
                          )}
                        </div>
                        {pack.lastError && (
                          <div className="text-[10.5px] mt-0.5" style={{ color: 'var(--error)' }}>
                            {pack.lastError}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {pack.downloading ? (
                          <span
                            className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1.5 text-[11px]"
                            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                          >
                            <Loader2 size={11} className="animate-spin" />
                            <span>
                              {typeof pack.downloadProgress === 'number'
                                ? `${Math.round(pack.downloadProgress * 100)}%`
                                : 'Installing…'}
                            </span>
                          </span>
                        ) : pack.installed ? (
                          <>
                            <button
                              type="button"
                              disabled={previewingPackId === pack.id}
                              onClick={() => void handlePreviewLocalVoice(pack)}
                              className="h-7 px-2 rounded-lg border inline-flex items-center gap-1 text-[11px] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                              style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                              title="Play sample"
                            >
                              <Play size={10} /> {previewingPackId === pack.id ? 'Playing…' : 'Test'}
                            </button>
                            {voicePrefs.ttsLocalVoice !== pack.id && (
                              <button
                                type="button"
                                onClick={() =>
                                  changeVoice({
                                    ttsEngine: voicePrefs.ttsEngine === 'system' ? 'local_piper' : voicePrefs.ttsEngine,
                                    ttsLocalVoice: pack.id,
                                  })
                                }
                                className="h-7 px-2 rounded-lg border text-[11px] hover:bg-[var(--bg-hover)] cursor-pointer"
                                style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                              >
                                Use
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleDeleteLocalVoice(pack)}
                              className="h-7 w-7 rounded-lg border inline-flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
                              style={{ borderColor: 'var(--border)', color: 'var(--error)' }}
                              title={`Remove ${pack.label}`}
                              aria-label={`Remove ${pack.label}`}
                            >
                              <Trash2 size={11} />
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleInstallLocalVoice(pack)}
                            className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1 text-[11px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
                            style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                          >
                            <Download size={11} /> Download &amp; Install
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="pt-3 border-t space-y-2.5" style={{ borderColor: 'var(--border-muted)' }}>
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium" style={{ color: 'var(--text)' }}>Auto-send after Record Audio</div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                When off, transcribed text is inserted into the prompt box so you can review before sending.
              </div>
            </div>
            <Switch
              checked={voicePrefs.autoSendRecord}
              onCheckedChange={(v) => changeVoice({ autoSendRecord: v })}
              ariaLabel="Auto-send after Record Audio"
            />
          </div>
          <VoiceIdleSetting minutes={voicePrefs.idleMinutes} />
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium" style={{ color: 'var(--text)' }}>Interrupt by voice</div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                In hands-free Chat and Pilot, speak loudly to interrupt work or playback and start a new turn.
              </div>
            </div>
            <Switch
              checked={voicePrefs.bargeIn}
              onCheckedChange={(v) => changeVoice({ bargeIn: v })}
              ariaLabel="Voice barge-in"
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium" style={{ color: 'var(--text)' }}>Subtle voice sound cues</div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Play soft audio chimes when starting or ending a recording or Voice Mode session.
              </div>
            </div>
            <Switch
              checked={voicePrefs.soundCues}
              onCheckedChange={(v) => changeVoice({ soundCues: v })}
              ariaLabel="Subtle voice sound cues"
            />
          </div>
        </div>
      </div>

      <p className="text-[11px]" style={{ color: 'var(--text-dim)' }}>
        Current selection: Speaker {prefs.outputId ? outputs.find((d) => d.deviceId === prefs.outputId)?.label || 'Unavailable' : 'System default'} ·
        Microphone {prefs.inputId ? inputs.find((d) => d.deviceId === prefs.inputId)?.label || 'Unavailable' : 'System default'}
      </p>
    </section>
  );
}
