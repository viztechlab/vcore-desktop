import { sortedCopy } from './array-order';
import { getApiBase, vcoreApi, type VoiceCapabilitiesDto } from './api';
import { applyContextOutput, applyOutputDevice, openMicrophone } from './audio-devices';

export type SttEngineMode = 'auto' | 'local_whisper' | 'backend' | 'browser';
export type TtsEngineMode = 'auto' | 'edge_neural' | 'kokoro' | 'local_piper' | 'system' | 'backend';
export type VoiceModeEngine = 'auto' | 'live' | 'cascaded';
export type VoiceInputMode = 'hands-free' | 'push-to-talk';
export type VadSensitivity = 'low' | 'medium' | 'high';

export interface VoicePrefs {
  sttEngine: SttEngineMode;
  sttBackendId: string;
  voiceModeEngine: VoiceModeEngine;
  liveBackendId: string;
  liveVoice: string;
  openaiLiveVoice: string;
  language: string;
  ttsEngine: TtsEngineMode;
  ttsBackendId: string;
  ttsVoice: string;
  ttsLocalVoice: string;
  ttsKokoroVoice: string;
  ttsEdgeVoice: string;
  ttsBackendVoice: string;
  ttsSpeed: number;
  voiceInputMode: VoiceInputMode;
  vadSilenceMs: number;
  idleMinutes: number;
  vadSensitivity: VadSensitivity;
  bargeIn: boolean;
  autoSendRecord: boolean;
  soundCues: boolean;
}

export const VOICE_PREFS_EVENT = 'vcore-voice-prefs';
const VOICE_PREFS_KEY = 'vcore.voicePrefs.v1';

export const DEFAULT_VOICE_PREFS: VoicePrefs = {
  sttEngine: 'auto',
  sttBackendId: '',
  voiceModeEngine: 'auto',
  liveBackendId: '',
  liveVoice: 'Fola',
  openaiLiveVoice: 'alloy',
  language: '',
  ttsEngine: 'auto',
  ttsBackendId: '',
  ttsVoice: '',
  ttsLocalVoice: '',
  ttsKokoroVoice: 'af_heart',
  ttsEdgeVoice: '',
  ttsBackendVoice: 'nova',
  ttsSpeed: 1.0,
  voiceInputMode: 'hands-free',
  vadSilenceMs: 1300,
  idleMinutes: 0,
  vadSensitivity: 'medium',
  bargeIn: true,
  autoSendRecord: false,
  soundCues: true,
};

export const GEMINI_LIVE_VOICES = [
  { value: 'Fola', label: 'Fola (Default)', sublabel: 'Gemini Live default natural voice' },
  { value: 'Puck', label: 'Puck', sublabel: 'Upbeat & conversational' },
  { value: 'Kore', label: 'Kore', sublabel: 'Clear & poised' },
  { value: 'Aoede', label: 'Aoede', sublabel: 'Warm & expressive' },
  { value: 'Charon', label: 'Charon', sublabel: 'Calm & informative' },
  { value: 'Fenrir', label: 'Fenrir', sublabel: 'Energetic & bold' },
];

export const VOICE_LANGUAGE_OPTIONS = [
  { value: '', label: 'Auto-detect', sublabel: 'Detects spoken language automatically' },
  { value: 'en-US', label: 'English (US)', sublabel: 'en-US' },
  { value: 'id-ID', label: 'Indonesian', sublabel: 'id-ID' },
  { value: 'en-GB', label: 'English (UK)', sublabel: 'en-GB' },
  { value: 'ja-JP', label: 'Japanese', sublabel: 'ja-JP' },
  { value: 'zh-CN', label: 'Chinese (Mandarin)', sublabel: 'zh-CN' },
  { value: 'ko-KR', label: 'Korean', sublabel: 'ko-KR' },
  { value: 'es-ES', label: 'Spanish', sublabel: 'es-ES' },
  { value: 'fr-FR', label: 'French', sublabel: 'fr-FR' },
  { value: 'de-DE', label: 'German', sublabel: 'de-DE' },
];

export const OPENAI_TTS_VOICES = [
  { value: 'nova', label: 'Nova', sublabel: 'Warm & balanced' },
  { value: 'alloy', label: 'Alloy', sublabel: 'Neutral & clear' },
  { value: 'ash', label: 'Ash', sublabel: 'Crisp & direct' },
  { value: 'coral', label: 'Coral', sublabel: 'Expressive & friendly' },
  { value: 'sage', label: 'Sage', sublabel: 'Calm & steady' },
  { value: 'shimmer', label: 'Shimmer', sublabel: 'Bright & upbeat' },
  { value: 'onyx', label: 'Onyx', sublabel: 'Deep & resonant' },
  { value: 'echo', label: 'Echo', sublabel: 'Smooth & conversational' },
];

// Live speech uses a different voice catalog from the TTS endpoint.
export const OPENAI_LIVE_VOICES = [
  ...OPENAI_TTS_VOICES.filter(v => !['nova', 'onyx'].includes(v.value)),
  { value: 'ballad', label: 'Ballad' },
  { value: 'verse', label: 'Verse' },
];

function readVoicePrefs(): VoicePrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(VOICE_PREFS_KEY) || '{}') as Partial<VoicePrefs>;
    return {
      sttEngine:
        raw.sttEngine === 'auto' ||
        raw.sttEngine === 'local_whisper' ||
        raw.sttEngine === 'backend' ||
        raw.sttEngine === 'browser'
          ? raw.sttEngine
          : DEFAULT_VOICE_PREFS.sttEngine,
      sttBackendId: typeof raw.sttBackendId === 'string' ? raw.sttBackendId.trim() : '',
      voiceModeEngine:
        raw.voiceModeEngine === 'auto' ||
        raw.voiceModeEngine === 'live' ||
        raw.voiceModeEngine === 'cascaded'
          ? raw.voiceModeEngine
          : DEFAULT_VOICE_PREFS.voiceModeEngine,
      liveBackendId: typeof raw.liveBackendId === 'string' ? raw.liveBackendId.trim() : '',
      liveVoice: GEMINI_LIVE_VOICES.find(v => v.value === raw.liveVoice)?.value ?? DEFAULT_VOICE_PREFS.liveVoice,
      openaiLiveVoice: OPENAI_LIVE_VOICES.find(v => v.value === (raw.openaiLiveVoice ?? raw.liveVoice))?.value
        ?? DEFAULT_VOICE_PREFS.openaiLiveVoice,
      language: typeof raw.language === 'string' ? raw.language.trim() : '',
      ttsEngine:
        raw.ttsEngine === 'auto' ||
        raw.ttsEngine === 'edge_neural' ||
        raw.ttsEngine === 'kokoro' ||
        raw.ttsEngine === 'local_piper' ||
        raw.ttsEngine === 'system' ||
        raw.ttsEngine === 'backend'
          ? raw.ttsEngine
          : DEFAULT_VOICE_PREFS.ttsEngine,
      ttsBackendId: typeof raw.ttsBackendId === 'string' ? raw.ttsBackendId.trim() : '',
      ttsVoice: typeof raw.ttsVoice === 'string' ? raw.ttsVoice : '',
      ttsLocalVoice: typeof raw.ttsLocalVoice === 'string' ? raw.ttsLocalVoice.trim() : '',
      ttsKokoroVoice:
        typeof raw.ttsKokoroVoice === 'string' && raw.ttsKokoroVoice.trim()
          ? raw.ttsKokoroVoice.trim()
          : DEFAULT_VOICE_PREFS.ttsKokoroVoice,
      ttsEdgeVoice: typeof raw.ttsEdgeVoice === 'string' ? raw.ttsEdgeVoice.trim() : '',
      ttsBackendVoice:
        typeof raw.ttsBackendVoice === 'string' && raw.ttsBackendVoice.trim()
          ? raw.ttsBackendVoice.trim()
          : DEFAULT_VOICE_PREFS.ttsBackendVoice,
      ttsSpeed:
        typeof raw.ttsSpeed === 'number' && Number.isFinite(raw.ttsSpeed)
          ? Math.min(1.6, Math.max(0.7, raw.ttsSpeed))
          : DEFAULT_VOICE_PREFS.ttsSpeed,
      voiceInputMode:
        raw.voiceInputMode === 'hands-free' || raw.voiceInputMode === 'push-to-talk'
          ? raw.voiceInputMode
          : DEFAULT_VOICE_PREFS.voiceInputMode,
      idleMinutes: [1, 3, 5, 10, 15].includes(raw.idleMinutes ?? 0) ? Number(raw.idleMinutes) : 0,
      vadSilenceMs:
        typeof raw.vadSilenceMs === 'number' && Number.isFinite(raw.vadSilenceMs)
          ? Math.min(3000, Math.max(600, Math.round(raw.vadSilenceMs)))
          : DEFAULT_VOICE_PREFS.vadSilenceMs,
      vadSensitivity:
        raw.vadSensitivity === 'low' || raw.vadSensitivity === 'medium' || raw.vadSensitivity === 'high'
          ? raw.vadSensitivity
          : DEFAULT_VOICE_PREFS.vadSensitivity,
      bargeIn: typeof raw.bargeIn === 'boolean' ? raw.bargeIn : DEFAULT_VOICE_PREFS.bargeIn,
      autoSendRecord:
        typeof raw.autoSendRecord === 'boolean' ? raw.autoSendRecord : DEFAULT_VOICE_PREFS.autoSendRecord,
      soundCues: typeof raw.soundCues === 'boolean' ? raw.soundCues : DEFAULT_VOICE_PREFS.soundCues,
    };
  } catch {
    return { ...DEFAULT_VOICE_PREFS };
  }
}

let cachedVoicePrefs: VoicePrefs = readVoicePrefs();

// Pilot and Chat live in separate WebViews. Storage events only fire in peers.
if (typeof window !== 'undefined') window.addEventListener('storage', event => {
  if (event.key !== VOICE_PREFS_KEY && event.key !== null) return;
  cachedVoicePrefs = readVoicePrefs();
  window.dispatchEvent(new CustomEvent(VOICE_PREFS_EVENT, { detail: getVoicePrefs() }));
});

export function getVoicePrefs(): VoicePrefs {
  return { ...cachedVoicePrefs };
}

// Pre-unification Pilot profiles could pin offline STT and an ISO language.
// Import once. Later edits to the shared preferences must always win.
const PILOT_INPUT_IMPORTED = 'vcore.sharedVoiceInput.v1';
export function importPilotInput(mode: string, language: string) {
  try {
    if (localStorage.getItem(PILOT_INPUT_IMPORTED)) return;
    const patch: Partial<VoicePrefs> = {};
    if (mode === 'local-whisper') patch.sttEngine = 'local_whisper';
    if (!cachedVoicePrefs.language && language && language !== 'auto') {
      patch.language = VOICE_LANGUAGE_OPTIONS.find(o => o.value.startsWith(language + '-'))?.value ?? language;
    }
    if (Object.keys(patch).length) setVoicePrefs(patch);
    localStorage.setItem(PILOT_INPUT_IMPORTED, '1');
  } catch {
    if (mode === 'local-whisper') setVoicePrefs({ sttEngine: 'local_whisper' });
  }
}

export function setVoicePrefs(patch: Partial<VoicePrefs>): VoicePrefs {
  cachedVoicePrefs = readMerged(cachedVoicePrefs, patch);
  try {
    localStorage.setItem(VOICE_PREFS_KEY, JSON.stringify(cachedVoicePrefs));
    if (patch.sttEngine !== undefined) localStorage.setItem(PILOT_INPUT_IMPORTED, '1');
  } catch {
    // ignore storage errors
  }
  window.dispatchEvent(new CustomEvent(VOICE_PREFS_EVENT, { detail: getVoicePrefs() }));
  return getVoicePrefs();
}

function readMerged(base: VoicePrefs, patch: Partial<VoicePrefs>): VoicePrefs {
  return {
    ...base,
    ...patch,
    ttsSpeed:
      patch.ttsSpeed !== undefined
        ? Math.min(1.6, Math.max(0.7, patch.ttsSpeed))
        : base.ttsSpeed,
    vadSilenceMs:
      patch.vadSilenceMs !== undefined
        ? Math.min(3000, Math.max(600, Math.round(patch.vadSilenceMs)))
        : base.vadSilenceMs,
  };
}

// ---------------------------------------------------------------------------
// 16 kHz Mono PCM WAV Encoder + Live Analyser Capture
// ---------------------------------------------------------------------------

const TARGET_SAMPLE_RATE = 16000;

export function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate || input.length === 0) return input;
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[Math.min(idx, input.length - 1)] ?? 0;
    const b = input[Math.min(idx + 1, input.length - 1)] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

export function encodePcmToWav(samples: Float32Array, sampleRate = TARGET_SAMPLE_RATE): Blob {
  const numSamples = samples.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('error', () => reject(new Error('Failed to encode audio recording')));
    reader.addEventListener('load', () => {
      const str = String(reader.result || '');
      const idx = str.indexOf(',');
      resolve(idx >= 0 ? str.slice(idx + 1) : str);
    });
    reader.readAsDataURL(blob);
  });
}

/** Shared utterance boundaries for the Chat orb and the Pilot bar. */
export class VoiceActivityDetector {
  private floor = 0.015;
  private speechFrames = 0;
  private interruptFrames = 0;
  private started = 0;
  private lastVoice = 0;
  progress = 0;

  begin(now = performance.now()) {
    this.started = this.lastVoice = now;
    this.progress = this.speechFrames = this.interruptFrames = 0;
  }

  sample(phase: string, level: number, output: number, prefs: VoicePrefs, now: number) {
    const delta = { low: 0.058, medium: 0.036, high: 0.022 }[prefs.vadSensitivity];
    const threshold = Math.min(0.32, Math.max(0.032, this.floor + delta));
    const interruptible = phase === 'speaking' || phase === 'thinking';
    if (!interruptible || !prefs.bargeIn) this.interruptFrames = 0;
    if (phase === 'listening') {
      if (level > threshold) {
        if (++this.speechFrames >= 5) { this.speechFrames = 0; return 'begin'; }
      } else {
        this.speechFrames = Math.max(0, this.speechFrames - 1);
        this.floor = this.floor * 0.985 + level * 0.015;
      }
    } else if (phase === 'user_speaking') {
      if (level > threshold * 0.78) this.lastVoice = now;
      this.progress = Math.min(1, (now - this.lastVoice) / prefs.vadSilenceMs);
      if (this.progress >= 1 && now - this.started >= 450) return 'commit';
    } else if (interruptible && prefs.bargeIn) {
      if (level > Math.max(0.26, output * 0.78, threshold * 2.8)) {
        if (++this.interruptFrames >= 13) { this.interruptFrames = 0; return 'interrupt'; }
      } else this.interruptFrames = Math.max(0, this.interruptFrames - 1);
    }
    return null;
  }
}

export interface CapturedWavResult {
  blob: Blob;
  base64: string;
  durationMs: number;
  peakRms: number;
}

/**
 * Unified Web Audio microphone capture:
 * - Drives live waveform / voice orb via AnalyserNode
 * - Supports both one-shot Record Audio and continuous rolling-buffer Voice Mode VAD
 * - Always encodes clean 16 kHz mono WAV accepted by every AI audio backend
 */
export class WavAudioCapture {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;

  private chunks: Float32Array[] = [];
  private totalSamples = 0;
  private capturing = false;
  private muted = false;
  private startedAt = 0;
  private peakRms = 0;

  // Rolling pre-roll ring (stores recent chunks up to ~600ms so VAD never clips the first syllable)
  private preRollChunks: Float32Array[] = [];
  private preRollSamples = 0;
  private maxPreRollSamples = 0;

  private timeDomainData = new Uint8Array(512);
  private freqData = new Uint8Array(256);

  async start(options?: { immediateCapture?: boolean; preRollMs?: number }): Promise<void> {
    const immediate = options?.immediateCapture ?? true;
    const preRollMs = options?.preRollMs ?? 500;
    this.stream = await openMicrophone();

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      this.close();
      throw new Error('Web Audio API is not available in this environment.');
    }

    this.ctx = new AudioCtx();
    await this.ctx.resume().catch(() => undefined);
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.72;
    this.timeDomainData = new Uint8Array(this.analyser.fftSize);
    this.freqData = new Uint8Array(this.analyser.frequencyBinCount);

    this.maxPreRollSamples = Math.round((this.ctx.sampleRate * preRollMs) / 1000);
    // ScriptProcessor is universally supported across Windows WebView2 & browsers
    this.processor = this.ctx.createScriptProcessor(2048, 1, 1);
    this.silentGain = this.ctx.createGain();
    this.silentGain.gain.value = 0;

    this.processor.onaudioprocess = (ev) => {
      if (this.muted) return;
      const input = ev.inputBuffer.getChannelData(0);
      const copy = new Float32Array(input.length);
      copy.set(input);

      if (this.capturing) {
        this.chunks.push(copy);
        this.totalSamples += copy.length;
        // Track peak RMS so we can detect empty/silent clips
        let sum = 0;
        for (let i = 0; i < copy.length; i += 4) sum += copy[i] * copy[i];
        const rms = Math.sqrt(sum / Math.max(1, copy.length / 4));
        if (rms > this.peakRms) this.peakRms = rms;
      } else if (this.maxPreRollSamples > 0) {
        this.preRollChunks.push(copy);
        this.preRollSamples += copy.length;
        while (this.preRollSamples > this.maxPreRollSamples && this.preRollChunks.length > 1) {
          const dropped = this.preRollChunks.shift();
          if (dropped) this.preRollSamples -= dropped.length;
        }
      }
    };

    this.source.connect(this.analyser);
    this.analyser.connect(this.processor);
    this.processor.connect(this.silentGain);
    this.silentGain.connect(this.ctx.destination);

    this.startedAt = performance.now();
    this.capturing = immediate;
    this.chunks = [];
    this.totalSamples = 0;
    this.peakRms = 0;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) {
        track.enabled = !muted;
      }
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  /** Begin recording an utterance in Voice Mode, prepending the rolling pre-roll buffer. */
  beginUtterance(): void {
    this.chunks = [...this.preRollChunks];
    this.totalSamples = this.preRollSamples;
    this.preRollChunks = [];
    this.preRollSamples = 0;
    this.peakRms = 0;
    this.capturing = true;
  }

  /** Discard current utterance buffer and return to pre-roll monitoring. */
  discardUtterance(): void {
    this.capturing = false;
    this.chunks = [];
    this.totalSamples = 0;
    this.peakRms = 0;
  }

  /** Finalize current utterance without closing the microphone stream (used in Voice Mode). */
  async finishUtterance(): Promise<CapturedWavResult | null> {
    this.capturing = false;
    const rawChunks = this.chunks;
    const sampleCount = this.totalSamples;
    const peakRms = this.peakRms;
    this.chunks = [];
    this.totalSamples = 0;
    this.peakRms = 0;

    if (!this.ctx || sampleCount === 0) return null;
    const merged = new Float32Array(sampleCount);
    let offset = 0;
    for (const c of rawChunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    const fromRate = this.ctx.sampleRate;
    const resampled = resampleLinear(merged, fromRate, TARGET_SAMPLE_RATE);
    const durationMs = Math.round((resampled.length / TARGET_SAMPLE_RATE) * 1000);
    const blob = encodePcmToWav(resampled, TARGET_SAMPLE_RATE);
    const base64 = await blobToBase64(blob);
    return { blob, base64, durationMs, peakRms };
  }

  /** Finalize recording AND release the microphone stream (used in Record Audio). */
  async stopAndEncode(): Promise<CapturedWavResult | null> {
    const result = await this.finishUtterance();
    this.close();
    return result;
  }

  getElapsedMs(): number {
    if (!this.startedAt) return 0;
    return Math.max(0, Math.round(performance.now() - this.startedAt));
  }

  /** Live normalized microphone RMS amplitude (0..1). */
  getLevel(): number {
    if (!this.analyser || this.muted) return 0;
    this.analyser.getByteTimeDomainData(this.timeDomainData);
    let sum = 0;
    for (let i = 0; i < this.timeDomainData.length; i++) {
      const v = (this.timeDomainData[i] - 128) / 128;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / this.timeDomainData.length);
    return Math.min(1, rms * 3.2);
  }

  /** Live normalized spectrum bars (0..1) focused on vocal frequencies. */
  getSpectrum(barCount: number): number[] {
    const out = Array.from({ length: barCount }, () => 0);
    if (!this.analyser || this.muted) return out;
    this.analyser.getByteFrequencyData(this.freqData);
    // Focus on lower ~55% of FFT bins (human speech fundamentals & harmonics)
    const usable = Math.max(barCount, Math.floor(this.freqData.length * 0.55));
    const step = usable / barCount;
    for (let i = 0; i < barCount; i++) {
      const start = Math.floor(i * step);
      const end = Math.max(start + 1, Math.floor((i + 1) * step));
      let acc = 0;
      for (let j = start; j < end && j < this.freqData.length; j++) {
        acc += this.freqData[j];
      }
      out[i] = Math.min(1, (acc / Math.max(1, end - start)) / 215);
    }
    return out;
  }

  close(): void {
    this.capturing = false;
    this.chunks = [];
    this.preRollChunks = [];
    this.totalSamples = 0;
    this.preRollSamples = 0;
    try {
      this.processor?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.analyser?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.source?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.silentGain?.disconnect();
    } catch {
      // ignore
    }
    if (this.stream) {
      for (const t of this.stream.getTracks()) {
        try {
          t.stop();
        } catch {
          // ignore
        }
      }
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => undefined);
    }
    this.processor = null;
    this.analyser = null;
    this.source = null;
    this.silentGain = null;
    this.stream = null;
    this.ctx = null;
  }
}

// ---------------------------------------------------------------------------
// Browser Web Speech Recognition (optional live preview + browser STT fallback)
// ---------------------------------------------------------------------------

interface SpeechRecLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecEventLike) => void) | null;
  addEventListener(type: 'error', listener: (ev: { error?: string }) => void): void;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

interface SpeechRecEventLike {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
}

export function supportsBrowserSpeechRecognition(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecLike;
    webkitSpeechRecognition?: new () => SpeechRecLike;
  };
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export class BrowserSpeechSession {
  private rec: SpeechRecLike | null = null;
  private finalText = '';
  private interimText = '';
  private failed = false;
  private stopped = false;

  start(opts: {
    language?: string;
    onUpdate?: (text: string, interim: string) => void;
    onError?: (err: string) => void;
  }): boolean {
    if (typeof window === 'undefined') return false;
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecLike;
      webkitSpeechRecognition?: new () => SpeechRecLike;
    };
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) return false;
    try {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = opts.language || navigator.language || 'en-US';
      this.finalText = '';
      this.interimText = '';
      this.failed = false;
      this.stopped = false;

      rec.onresult = (ev) => {
        let nextFinal = this.finalText;
        let nextInterim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const res = ev.results[i];
          const chunk = (res[0]?.transcript ?? '').trim();
          if (!chunk) continue;
          if (res.isFinal) {
            nextFinal = nextFinal ? `${nextFinal} ${chunk}` : chunk;
          } else {
            nextInterim = nextInterim ? `${nextInterim} ${chunk}` : chunk;
          }
        }
        this.finalText = nextFinal;
        this.interimText = nextInterim;
        opts.onUpdate?.(this.getFullTranscript(), nextInterim);
      };

      rec.addEventListener('error', (ev) => {
        const code = ev?.error || 'unknown';
        if (code !== 'no-speech' && code !== 'aborted') {
          this.failed = true;
          opts.onError?.(code);
        }
      });

      rec.onend = () => {
        if (!this.stopped && !this.failed) {
          try {
            rec.start();
          } catch {
            // ignore restart race
          }
        }
      };

      rec.start();
      this.rec = rec;
      return true;
    } catch {
      this.failed = true;
      return false;
    }
  }

  getFullTranscript(): string {
    return [this.finalText, this.interimText].filter(Boolean).join(' ').trim();
  }

  hasFailed(): boolean {
    return this.failed;
  }

  stop(): string {
    this.stopped = true;
    const text = this.getFullTranscript();
    try {
      this.rec?.stop();
    } catch {
      // ignore
    }
    this.rec = null;
    return text;
  }

  abort(): void {
    this.stopped = true;
    try {
      this.rec?.abort();
    } catch {
      // ignore
    }
    this.rec = null;
  }
}

// ---------------------------------------------------------------------------
// Smart Transcription Orchestrator
// ---------------------------------------------------------------------------

export interface SmartTranscribeResult {
  text: string;
  source: 'local_whisper' | 'backend' | 'browser';
  providerName?: string;
}

// Keep in sync with voice_guard::sanitize_transcript. STT models emit bracketed
// sound annotations for ambient noise, e.g. "(suara air)" or "[bunyi notifikasi]".
// Speech does not normally contain bracketed segments, so strip every "(...)"
// / "[...]" segment; if nothing outside brackets remains it's not speech.
const BRACKETED_SEGMENT = /[[(][^()[\]\n]*[\])]/g;
const PLACEHOLDER_TRANSCRIPT_RE = /^(?:_?transcriber_placeholder|no\s*speech\s*detected\.?|silence\.?|empty\.?)$/i;

export function sanitizeVoiceTranscript(raw: string): string {
  const cleaned = (raw || '').replace(/[\u200B-\u200D\uFEFF\u25CC]/g, '')
    .replace(BRACKETED_SEGMENT, ' ')
    .replace(/[ \t]{2,}/g, ' ').trim();
  if (!cleaned || PLACEHOLDER_TRANSCRIPT_RE.test(cleaned)) return '';
  if (/^_[a-z0-9_]+$/i.test(cleaned) && /placeholder|blank|silent|empty|transcrib/i.test(cleaned)) {
    return '';
  }
  // Reject punctuation/symbol-only noise (no letters or digits in any script)
  if (!/[\p{L}\p{N}]/u.test(cleaned)) return '';
  return cleaned;
}

export async function transcribeRecording(opts: {
  wavBase64: string;
  engine?: SttEngineMode;
  language?: string;
  browserTranscript?: string;
  activeProviderId?: string;
  capabilities?: VoiceCapabilitiesDto | null;
}): Promise<SmartTranscribeResult> {
  const saved = getVoicePrefs();
  const prefs = { ...saved, sttEngine: opts.engine ?? saved.sttEngine, language: opts.language ?? saved.language };
  const browserText = sanitizeVoiceTranscript(opts.browserTranscript ?? '');

  if (prefs.sttEngine === 'browser') {
    if (browserText || opts.browserTranscript?.trim()) return { text: browserText, source: 'browser' };
    throw new Error(
      'Browser speech recognition did not return text. Switch STT Engine to Auto, Local Whisper, or AI Backend in Voice settings.',
    );
  }

  // Only pass explicit providerId when using cloud AI backend (or when user explicitly pinned an STT backend).
  // Leaving providerId undefined in `auto` lets the server prefer installed Local Whisper (~260ms) automatically!
  const providerId =
    prefs.sttEngine === 'local_whisper'
      ? undefined
      : prefs.sttBackendId || (prefs.sttEngine === 'backend' ? opts.activeProviderId : undefined) || undefined;

  const shouldTryServer =
    prefs.sttEngine === 'local_whisper' ||
    prefs.sttEngine === 'backend' ||
    opts.capabilities?.localWhisper?.installed === true ||
    opts.capabilities?.sttAvailable !== false;

  if (shouldTryServer) {
    try {
      const resp = await vcoreApi.transcribeAudio({
        audioBase64: opts.wavBase64,
        mime: 'audio/wav',
        language: prefs.language || undefined,
        providerId,
        engine: prefs.sttEngine,
      });
      return {
        text: sanitizeVoiceTranscript(resp.text || ''),
        source: resp.mode === 'local_whisper' ? 'local_whisper' : 'backend',
        providerName: resp.providerName,
      };
    } catch (err) {
      if (prefs.sttEngine === 'auto' && browserText) {
        return { text: browserText, source: 'browser' };
      }
      throw err;
    }
  }

  if (browserText) {
    return { text: browserText, source: 'browser' };
  }

  throw new Error(
    'No speech-to-text backend available. Enable an audio-capable model (e.g. Gemini, GPT-4o, OpenAI, or Groq) in Settings -> AI Backends.',
  );
}

// ---------------------------------------------------------------------------
// Markdown-to-Speech Cleaner + Streaming Sentence Chunker
// ---------------------------------------------------------------------------

export function stripMarkdownForSpeech(raw: string): string {
  if (!raw) return '';
  let text = raw;
  // Remove thinking / XML blocks if any leaked
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, ' ');
  // Replace fenced code blocks with a brief pause (never read raw syntax aloud)
  const hadCodeBlock = /```[\s\S]*?```/.test(text);
  text = text.replace(/```[\s\S]*?```/g, ' ');
  // Remove inline data-URI images and attachment tags
  text = text.replace(/!\[[^\]]*\]\([^)]+\)/g, ' ');
  text = text.replace(/\[Attached[^\]]*\]/gi, ' ');
  text = text.replace(/\[Team file:[^\]]*\]/gi, ' ');
  // Convert markdown links [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+|[^)]+)\)/g, '$1');
  // Strip bare URLs
  text = text.replace(/https?:\/\/\S+/g, '');
  // Strip markdown table divider rows
  text = text.replace(/^\|?[\s:|-]+\|[\s:|-]*$/gm, ' ');
  // Replace table pipes with commas
  text = text.replace(/\|/g, ', ');
  // Strip headings, blockquotes, list markers, bold/italic/code backticks, emojis & arrows
  text = text.replace(/^#{1,6}\s+/gm, '');
  text = text.replace(/^\s*>\s?/gm, '');
  text = text.replace(/^\s*[-*+•▪▸]\s+/gm, '');
  text = text.replace(/(\*\*|__|~~)/g, '');
  text = text.replace(/`([^`]+)`/g, '$1');
  text = text.replace(/[*_]/g, '');
  text = text.replace(/[→←↑↓⇒⇐↔]/g, ', ');
  text = text.replace(/\p{Extended_Pictographic}/gu, ' ');
  text = text.replace(/\uFE0F/g, '');
  text = text.replace(/\s+/g, ' ').trim();

  if (!text && hadCodeBlock) {
    return 'I have written the code in the chat.';
  }
  return text;
}

function splitLongSpeechChunk(cleaned: string, maxLen = 220): string[] {
  if (cleaned.length <= maxLen) return cleaned ? [cleaned] : [];
  const parts: string[] = [];
  // First split by sentence endings, then break any remaining long run at punctuation or spaces
  const sentences = cleaned.split(/(?<=[.!?。！？])\s+/);
  let buf = '';
  const pushBuf = () => {
    const t = buf.trim();
    if (t) parts.push(t);
    buf = '';
  };
  for (const s of sentences) {
    if (s.length <= maxLen) {
      if (buf && buf.length + 1 + s.length > maxLen) pushBuf();
      buf = buf ? `${buf} ${s}` : s;
      continue;
    }
    pushBuf();
    // Break period-less long text (e.g. Indonesian bullet lists) at natural clauses or words
    let rest = s.trim();
    while (rest.length > maxLen) {
      const slice = rest.slice(0, maxLen);
      let cut = Math.max(
        slice.lastIndexOf('; '),
        slice.lastIndexOf(': '),
        slice.lastIndexOf(' - '),
        slice.lastIndexOf(', '),
      );
      if (cut < Math.floor(maxLen * 0.45)) {
        cut = slice.lastIndexOf(' ');
      }
      if (cut <= 0) cut = maxLen;
      const piece = rest.slice(0, cut + 1).trim();
      if (piece) parts.push(piece);
      rest = rest.slice(cut + 1).trim();
    }
    if (rest) buf = rest;
  }
  pushBuf();
  return parts;
}

/**
 * Extracts complete speakable sentences/lines from a growing markdown stream so Voice
 * Mode begins speaking immediately while the assistant is still streaming, including
 * period-less bullet lists.
 */
export class StreamingSpeechChunker {
  private consumedRawIndex = 0;

  reset(): void {
    this.consumedRawIndex = 0;
  }

  /** Pull newly completed sentences or bullet lines from streaming markdown. */
  pullReady(fullMarkdown: string): string[] {
    if (!fullMarkdown || fullMarkdown.length <= this.consumedRawIndex) return [];
    const tail = fullMarkdown.slice(this.consumedRawIndex);

    // Pause while inside an unclosed fenced code block
    const fenceCount = (fullMarkdown.match(/```/g) || []).length;
    if (fenceCount % 2 === 1) return [];

    const ready: string[] = [];
    let scan = tail;
    let advanced = 0;

    while (scan.length > 0) {
      // Match sentence ending (. ! ? CJK) followed by whitespace, OR any newline boundary
      const match = scan.match(/([\s\S]*?(?:[.!?。！？](?=\s|$)|\n+))([\s\S]*)/);
      if (!match) break;
      const chunk = match[1];
      const rest = match[2];
      const hasNewline = chunk.includes('\n');
      // Don't split tiny abbreviations ("e.g.", "1.") or very short heading fragments prematurely
      if (chunk.trim().length < 18 && !chunk.includes('\n\n') && (!hasNewline || rest.length < 20)) {
        break;
      }
      advanced += chunk.length;
      scan = rest;
      const cleaned = stripMarkdownForSpeech(chunk);
      if (cleaned.length >= 2) {
        ready.push(...splitLongSpeechChunk(cleaned, 220));
      }
    }

    if (advanced > 0) {
      this.consumedRawIndex += advanced;
    }
    return ready;
  }

  /** Flush any remaining text when the assistant finishes streaming. */
  flush(fullMarkdown: string): string[] {
    if (!fullMarkdown || fullMarkdown.length <= this.consumedRawIndex) return [];
    const tail = fullMarkdown.slice(this.consumedRawIndex);
    this.consumedRawIndex = fullMarkdown.length;
    // Preserve line breaks as brief spoken pauses before collapsing whitespace
    const normalized = tail.replace(/\r?\n+/g, '. ');
    const cleaned = stripMarkdownForSpeech(normalized);
    if (!cleaned) return [];
    return splitLongSpeechChunk(cleaned, 220);
  }
}

// ---------------------------------------------------------------------------
// System / Neural + Backend AI Speech Player
// ---------------------------------------------------------------------------

const scoreSystemVoice = (v: SpeechSynthesisVoice) =>
  (/natural|neural|online/i.test(v.name) ? 0 : 1) * 10 + (v.default ? 0 : 1);

export function listSystemVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  const voices = window.speechSynthesis.getVoices() || [];
  // Sort Natural / Online neural voices first so Windows Edge voices shine
  return sortedCopy(voices, (a, b) => {
    const diff = scoreSystemVoice(a) - scoreSystemVoice(b);
    if (diff !== 0) return diff;
    return a.name.localeCompare(b.name);
  });
}

function pickSystemVoice(
  voices: SpeechSynthesisVoice[],
  preferredUri: string,
  textHint: string,
  langPref: string,
): SpeechSynthesisVoice | null {
  if (voices.length === 0) return null;
  if (preferredUri) {
    const exact = voices.find((v) => v.voiceURI === preferredUri || v.name === preferredUri);
    if (exact) return exact;
  }
  const targetLang = (
    langPref ||
    detectQuickLang(textHint) ||
    navigator.language ||
    'en-US'
  ).toLowerCase();
  const primary = targetLang.split('-')[0];

  const exactLang = voices.filter((v) => v.lang.toLowerCase() === targetLang);
  if (exactLang.length > 0) return exactLang[0];
  const primaryLang = voices.filter((v) => v.lang.toLowerCase().startsWith(`${primary}-`) || v.lang.toLowerCase() === primary);
  if (primaryLang.length > 0) return primaryLang[0];
  return voices[0];
}

export function detectQuickLang(text: string): string {
  const sample = text.toLowerCase();
  // Unmistakable Indonesian words (1 hit is enough even on short headings/bullets)
  if (
    /\b(nggak|ngga|udah|gimana|makasih|selamat|silakan|silahkan|bagaimana|kenapa|siapa|otomatis|halaman|dokumen|selesai|beres|terima kasih|dengan|untuk|tidak|sudah|adalah|kalau|karena|bikin|jalanin|tampil|sebut|walau|catatan|laporan|memori|gambar|proses|tolong|mohon|semua|belum)\b/.test(
      sample,
    )
  ) {
    return 'id-ID';
  }
  // Common Indonesian words (formal + casual) - 2 hits confirm Indonesian
  const idHits = (
    sample.match(
      /\b(yang|dan|gak|ga|bisa|akan|dari|atau|ini|itu|saya|aku|gue|gw|kamu|lu|lo|ada|pada|juga|klo|jadi|halo|siap|bantu|coba|aja|apa|kasih|lagi|mau|nih|sih|banget|buat|buka|baca|lihat|simpan|kirim|dulu|langsung|tinggal|misal|bro|dong|deh|yuk|ya|yg|utk|dgn|tdk)\b/g,
    ) || []
  ).length;
  if (idHits >= 2) return 'id-ID';
  if (/[\u3040-\u30ff]/.test(text)) return 'ja-JP';
  if (/[\uac00-\ud7af]/.test(text)) return 'ko-KR';
  if (/[\u4e00-\u9fff]/.test(text)) return 'zh-CN';
  return 'en-US';
}

export class VoiceSpeechPlayer {
  private queue: Array<{ text: string; prefetched?: Promise<Blob> }> = [];
  private speaking = false;
  private muted = false;
  private generation = 0;
  private abortCtrl: AbortController | null = null;
  private prefetchCtrl: AbortController | null = null;
  private activeAudio: HTMLAudioElement | null = null;
  private activeObjectUrl: string | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private freqBuf = new Uint8Array(64);
  private synthPulseSeed = 0;
  private capabilities: VoiceCapabilitiesDto | null = null;
  private turnLangHint: string | null = null;
  private onStateChange?: (speaking: boolean) => void;
  private onTtsFallback?: (reason: string) => void;
  private onTtsOk?: () => void;

  constructor(opts?: {
    onStateChange?: (speaking: boolean) => void;
    onTtsFallback?: (reason: string) => void;
    onTtsOk?: () => void;
  }) {
    this.onStateChange = opts?.onStateChange;
    this.onTtsFallback = opts?.onTtsFallback;
    this.onTtsOk = opts?.onTtsOk;
  }

  setCapabilities(caps: VoiceCapabilitiesDto | null): void {
    this.capabilities = caps;
  }

  /** Lock detected language for the active assistant turn from full text so short headings/bullets never flip to English. */
  setTurnLanguage(fullText: string): void {
    if (!fullText || !fullText.trim()) return;
    const detected = detectQuickLang(fullText);
    if (detected !== 'en-US' || !this.turnLangHint) {
      this.turnLangHint = detected;
    }
  }

  resetTurnLanguage(): void {
    this.turnLangHint = null;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.interrupt();
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  isSpeaking(): boolean {
    return this.speaking;
  }

  enqueue(sentence: string): void {
    const clean = sentence.trim();
    if (!clean || this.muted) return;
    const detected = detectQuickLang(clean);
    if (detected !== 'en-US') {
      this.turnLangHint = detected;
    }
    this.queue.push({ text: clean });
    if (!this.speaking) {
      void this.drain();
    }
  }

  interrupt(): void {
    this.generation += 1;
    this.queue = [];
    this.turnLangHint = null;
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.prefetchCtrl?.abort();
    this.prefetchCtrl = null;
    if (this.activeAudio) {
      try {
        this.activeAudio.pause();
        this.activeAudio.currentTime = 0;
        this.activeAudio.src = '';
      } catch {
        // ignore
      }
      this.activeAudio = null;
    }
    if (this.activeObjectUrl) {
      URL.revokeObjectURL(this.activeObjectUrl);
      this.activeObjectUrl = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    if (this.speaking) {
      this.speaking = false;
      this.onStateChange?.(false);
    }
  }

  destroy(): void {
    this.interrupt();
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => undefined);
      this.audioCtx = null;
      this.analyser = null;
    }
  }

  /** Returns live output amplitude (0..1) while speaking so the Voice Orb animates with speech. */
  getOutputLevel(): number {
    if (!this.speaking || this.muted) return 0;
    if (this.analyser && this.activeAudio && !this.activeAudio.paused) {
      this.analyser.getByteFrequencyData(this.freqBuf);
      let sum = 0;
      for (let i = 0; i < this.freqBuf.length; i++) sum += this.freqBuf[i];
      return Math.min(1, (sum / this.freqBuf.length) / 130);
    }
    // Smooth organic vocal envelope for Web Speech synthesis (which doesn't expose PCM output)
    this.synthPulseSeed += 0.16;
    const t = this.synthPulseSeed;
    const env =
      0.38 +
      0.24 * Math.sin(t * 1.9) +
      0.18 * Math.sin(t * 4.3 + 0.9) +
      0.12 * Math.cos(t * 7.1);
    return Math.max(0.14, Math.min(0.95, env));
  }

  private shouldUseServerSpeak(prefs: VoicePrefs): boolean {
    if (prefs.ttsEngine === 'auto' && prefs.ttsVoice && !prefs.ttsLocalVoice) return false;
    const hasLocalTts = (this.capabilities?.localTts?.installedCount ?? 0) > 0;
    const hasKokoro = Boolean(this.capabilities?.kokoroTts?.installed);
    return (
      prefs.ttsEngine === 'edge_neural' ||
      prefs.ttsEngine === 'kokoro' ||
      prefs.ttsEngine === 'local_piper' ||
      prefs.ttsEngine === 'backend' ||
      (prefs.ttsEngine === 'auto' && (hasKokoro || hasLocalTts || Boolean(this.capabilities?.ttsAvailable)))
    );
  }

  private buildSpeakPayload(
    text: string,
    prefs: VoicePrefs,
    overrideEngine?: 'edge_neural' | 'kokoro' | 'local_piper' | 'backend' | 'auto',
  ) {
    const effEngine = overrideEngine ?? prefs.ttsEngine;
    const isEdge = effEngine === 'edge_neural';
    const isKokoro = effEngine === 'kokoro';
    const isLocal =
      !isEdge &&
      !isKokoro &&
      (effEngine === 'local_piper' ||
        (effEngine === 'auto' &&
          (this.capabilities?.localTts?.installedCount ?? 0) > 0 &&
          !prefs.ttsBackendId));
    const chunkLang = detectQuickLang(text);
    const detectedLang = chunkLang !== 'en-US' ? chunkLang : this.turnLangHint || chunkLang;
    const langHint = prefs.language || detectedLang;
    return {
      text,
      voice: isEdge
        ? prefs.ttsEdgeVoice || undefined
        : isKokoro
          ? prefs.ttsKokoroVoice || 'af_heart'
          : isLocal
            ? prefs.ttsLocalVoice || undefined
            : prefs.ttsBackendVoice || 'nova',
      speed: prefs.ttsSpeed,
      providerId: isEdge || isKokoro || isLocal ? undefined : prefs.ttsBackendId || undefined,
      engine: isEdge
        ? 'edge_neural'
        : isKokoro
          ? 'kokoro'
          : effEngine === 'local_piper'
            ? 'local_piper'
            : isLocal
              ? 'auto'
              : 'backend',
      language: langHint,
    };
  }

  private fetchServerBlob(
    text: string,
    prefs: VoicePrefs,
    signal: AbortSignal,
    overrideEngine?: 'edge_neural' | 'kokoro' | 'local_piper' | 'backend' | 'auto',
  ): Promise<Blob> {
    return vcoreApi.speakAudio(this.buildSpeakPayload(text, prefs, overrideEngine), signal);
  }

  private canStreamMpeg(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof MediaSource !== 'undefined' &&
      typeof MediaSource.isTypeSupported === 'function' &&
      MediaSource.isTypeSupported('audio/mpeg')
    );
  }

  /**
   * Merge consecutive queued chunks (up to `maxChars`) into a single request so Edge/Cloud TTS
   * sends 1-2 big natural paragraphs instead of 10-15 tiny WebSocket bursts.
   */
  private coalesceQueueHead(maxChars = 1000): void {
    if (this.queue.length < 2) return;
    if (this.queue[0].prefetched) return;
    let combined = this.queue[0].text;
    let consumed = 1;
    while (consumed < this.queue.length && !this.queue[consumed].prefetched) {
      const piece = this.queue[consumed].text;
      const sep = /[.!?。！？:;,]$/.test(combined) ? ' ' : '. ';
      if (combined.length + sep.length + piece.length > maxChars) break;
      combined = `${combined}${sep}${piece}`;
      consumed += 1;
    }
    if (consumed > 1) {
      this.queue.splice(0, consumed, { text: combined });
    }
  }

  /** Prefetch the next queued chunk while the current one is playing audio (never concurrently with active download). */
  private maybePrefetchNext(): void {
    if (this.muted || this.queue.length === 0) return;
    // Coalesce subsequent chunks up to ~650 chars while chunk 1 is playing out loud
    this.coalesceQueueHead(650);
    const head = this.queue[0];
    if (head.prefetched) return;
    const prefs = getVoicePrefs();
    if (!this.shouldUseServerSpeak(prefs)) return;
    const ctrl = new AbortController();
    this.prefetchCtrl = ctrl;
    head.prefetched = this.fetchServerBlob(head.text, prefs, ctrl.signal);
    // Prevent unhandled rejection if interrupted before awaited
    head.prefetched.catch(() => undefined);
  }

  private async drain(): Promise<void> {
    if (this.speaking) return;
    const gen = this.generation;
    this.speaking = true;
    this.onStateChange?.(true);
    let isFirstChunk = true;

    try {
      while (this.queue.length > 0 && !this.muted && gen === this.generation) {
        const prefs = getVoicePrefs();
        const useServerSpeak = this.shouldUseServerSpeak(prefs);
        // Never coalesce the very first chunk so first-audio latency stays ~1s;
        // subsequent chunks coalesce up to ~650 chars while audio is already playing.
        if (useServerSpeak && !isFirstChunk) {
          this.coalesceQueueHead(650);
        }
        isFirstChunk = false;
        const next = this.queue.shift();
        if (!next) continue;

        if (useServerSpeak) {
          const useStreamingEdge =
            prefs.ttsEngine === 'edge_neural' && !next.prefetched && this.canStreamMpeg();
          try {
            if (useStreamingEdge) {
              // oxlint-disable-next-line no-await-in-loop -- Speech queue must play utterances strictly in order.
              await this.speakViaBackendStream(next.text, prefs, gen);
            } else {
              // oxlint-disable-next-line no-await-in-loop -- Speech queue must play utterances strictly in order.
              await this.speakViaBackend(next.text, prefs, gen, next.prefetched);
            }
            continue;
          } catch (err) {
            if (gen !== this.generation || (err as { name?: string })?.name === 'AbortError') break;
            // Retry once with a fresh request before falling back (handles transient WS/network hiccups)
            try {
              // oxlint-disable-next-line no-await-in-loop -- Retry current utterance before advancing queue.
              await this.speakViaBackend(next.text, prefs, gen, undefined);
              continue;
            } catch (retryErr) {
              if (gen !== this.generation || (retryErr as { name?: string })?.name === 'AbortError') break;
              const reason = retryErr instanceof Error ? retryErr.message : String(retryErr);
              console.warn('[VoiceSpeechPlayer] Server TTS failed, trying fallback:', reason);
              // If Edge Neural or cloud TTS failed and Offline Neural (Piper) is installed, prefer Piper over English system speech!
              const hasLocalTts = (this.capabilities?.localTts?.installedCount ?? 0) > 0;
              if (prefs.ttsEngine !== 'local_piper' && hasLocalTts) {
                try {
                  // oxlint-disable-next-line no-await-in-loop -- Fallback TTS runs serially for the current utterance.
                  await this.speakViaBackend(next.text, prefs, gen, undefined, 'local_piper');
                  if (gen === this.generation) {
                    this.onTtsFallback?.(`Neural TTS fallback to Offline Voice (${reason})`);
                  }
                  continue;
                } catch {
                  if (gen !== this.generation) break;
                  // fall through to system voice
                }
              }
              if (gen !== this.generation) break;
              this.onTtsFallback?.(`TTS fallback to System Voice (${reason})`);
              // oxlint-disable-next-line no-await-in-loop -- System voice fallback plays before next queued utterance.
              await this.speakViaSystem(next.text, prefs, gen);
              continue;
            }
          }
        }
        if (gen !== this.generation) break;
        // oxlint-disable-next-line no-await-in-loop -- Speech queue must play utterances strictly in order.
        await this.speakViaSystem(next.text, prefs, gen);
      }
    } finally {
      if (gen === this.generation) {
        this.speaking = false;
        this.onStateChange?.(false);
      }
    }
  }

  /**
   * True end-to-end streaming MP3 playback using MediaSource (`audio/mpeg`):
   * begins speaking on the very first MP3 chunk (~350-600ms) while Microsoft Edge TTS
   * continues streaming the rest of the paragraph in real time.
   */
  private async speakViaBackendStream(
    text: string,
    prefs: VoicePrefs,
    gen: number,
  ): Promise<void> {
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const res = await vcoreApi.speakAudioResponse(this.buildSpeakPayload(text, prefs), ctrl.signal);
    if (gen !== this.generation || ctrl.signal.aborted || this.muted) {
      void res.body?.cancel().catch(() => undefined);
      return;
    }
    if (!res.body) {
      const blob = await res.blob();
      if (gen !== this.generation || ctrl.signal.aborted || this.muted) return;
      await this.playAudioBlob(blob, ctrl, gen, false);
      return;
    }

    this.onTtsOk?.();

    const mediaSource = new MediaSource();
    const url = URL.createObjectURL(mediaSource);
    this.activeObjectUrl = url;
    const audio = new Audio(url);
    audio.crossOrigin = 'anonymous';
    this.activeAudio = audio;
    await applyOutputDevice(audio).catch(() => undefined);
    await this.wireAudioAnalyser(audio);

    if (gen !== this.generation || ctrl.signal.aborted || this.muted) {
      void res.body.cancel().catch(() => undefined);
      this.cleanupAudio(audio, url);
      return;
    }

    const reader = res.body.getReader();

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let startedPlay = false;

      const finish = (err?: unknown) => {
        if (settled) return;
        settled = true;
        audio.removeEventListener('ended', onEnded);
        audio.removeEventListener('error', onError);
        ctrl.signal.removeEventListener('abort', onAbort);
        void reader.cancel().catch(() => undefined);
        this.cleanupAudio(audio, url);
        if (err && gen === this.generation && !ctrl.signal.aborted) {
          reject(err);
        } else {
          resolve();
        }
      };

      const onAbort = () => finish();
      const onEnded = () => finish();
      const onError = () => finish(startedPlay ? undefined : new Error('Streaming audio playback error'));
      ctrl.signal.addEventListener('abort', onAbort, { once: true });
      audio.addEventListener('ended', onEnded);
      audio.addEventListener('error', onError);

      // oxlint-disable-next-line unicorn/consistent-function-scoping -- Local SourceBuffer helper for this streaming session.
      const appendChunk = (sb: SourceBuffer, chunk: Uint8Array): Promise<void> =>
        new Promise<void>((resAppend, rejAppend) => {
          const onEnd = () => {
            sb.removeEventListener('updateend', onEnd);
            sb.removeEventListener('error', onErr);
            resAppend();
          };
          const onErr = () => {
            sb.removeEventListener('updateend', onEnd);
            sb.removeEventListener('error', onErr);
            rejAppend(new Error('SourceBuffer append error'));
          };
          sb.addEventListener('updateend', onEnd, { once: true });
          sb.addEventListener('error', onErr, { once: true });
          try {
            const copy = new Uint8Array(chunk.byteLength);
            copy.set(chunk);
            sb.appendBuffer(copy);
          } catch (e) {
            sb.removeEventListener('updateend', onEnd);
            sb.removeEventListener('error', onErr);
            rejAppend(e);
          }
        });

      const pump = async () => {
        try {
          const sb = mediaSource.addSourceBuffer('audio/mpeg');
          let gotBytes = false;
          while (true) {
            if (gen !== this.generation || ctrl.signal.aborted || this.muted || settled) {
              finish();
              return;
            }
            // oxlint-disable-next-line no-await-in-loop -- ReadableStream chunks must be read sequentially.
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;
            gotBytes = true;
            if (sb.updating) {
              // oxlint-disable-next-line no-await-in-loop -- MediaSource SourceBuffer accepts one append at a time.
              await new Promise<void>((r) => sb.addEventListener('updateend', () => r(), { once: true }));
            }
            if (gen !== this.generation || ctrl.signal.aborted || this.muted || settled) {
              finish();
              return;
            }
            // oxlint-disable-next-line no-await-in-loop -- Audio chunks must be appended in stream order.
            await appendChunk(sb, value);
            if (!startedPlay) {
              startedPlay = true;
              void audio.play().catch((e) => finish(e));
            }
          }
          if (!gotBytes) {
            finish(new Error('Edge Neural TTS returned empty audio.'));
            return;
          }
          if (mediaSource.readyState === 'open') {
            if (sb.updating) {
              await new Promise<void>((r) => sb.addEventListener('updateend', () => r(), { once: true }));
            }
            try {
              mediaSource.endOfStream();
            } catch {
              // ignore if already ended
            }
          }
          // Current stream download finished -> safe to prefetch next queued chunk while tail plays
          if (gen === this.generation && !ctrl.signal.aborted && !this.muted) {
            this.maybePrefetchNext();
          }
          if (audio.ended) {
            finish();
          }
        } catch (err) {
          finish(err);
        }
      };

      if (mediaSource.readyState === 'open') {
        void pump();
      } else {
        mediaSource.addEventListener('sourceopen', () => void pump(), { once: true });
      }
    });
  }

  private cleanupAudio(audio: HTMLAudioElement, url: string): void {
    try {
      audio.pause();
    } catch {
      // ignore
    }
    if (this.activeAudio === audio) this.activeAudio = null;
    if (this.activeObjectUrl === url) {
      URL.revokeObjectURL(url);
      this.activeObjectUrl = null;
    }
  }

  private async wireAudioAnalyser(audio: HTMLAudioElement): Promise<void> {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        if (!this.audioCtx) {
          this.audioCtx = new AudioCtx();
          await applyContextOutput(this.audioCtx).catch(() => undefined);
        }
        await this.audioCtx.resume().catch(() => undefined);
        const src = this.audioCtx.createMediaElementSource(audio);
        const analyser = this.audioCtx.createAnalyser();
        analyser.fftSize = 128;
        this.analyser = analyser;
        this.freqBuf = new Uint8Array(analyser.frequencyBinCount);
        src.connect(analyser);
        analyser.connect(this.audioCtx.destination);
      }
    } catch {
      this.analyser = null;
    }
  }

  private async playAudioBlob(
    blob: Blob,
    ctrl: AbortController,
    gen: number,
    isFallbackOverride: boolean,
  ): Promise<void> {
    if (gen !== this.generation || ctrl.signal.aborted || this.muted) return;
    if (!isFallbackOverride) {
      this.onTtsOk?.();
      this.maybePrefetchNext();
    }

    const url = URL.createObjectURL(blob);
    this.activeObjectUrl = url;
    const audio = new Audio(url);
    audio.crossOrigin = 'anonymous';
    this.activeAudio = audio;
    await applyOutputDevice(audio).catch(() => undefined);
    if (gen !== this.generation || ctrl.signal.aborted || this.muted) {
      this.cleanupAudio(audio, url);
      return;
    }

    await this.wireAudioAnalyser(audio);
    if (gen !== this.generation || ctrl.signal.aborted || this.muted) {
      this.cleanupAudio(audio, url);
      return;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        audio.removeEventListener('ended', finish);
        audio.removeEventListener('error', finish);
        ctrl.signal.removeEventListener('abort', finish);
        this.cleanupAudio(audio, url);
        resolve();
      };
      audio.addEventListener('ended', finish);
      audio.addEventListener('error', finish);
      if (gen !== this.generation || ctrl.signal.aborted || this.muted) {
        finish();
        return;
      }
      ctrl.signal.addEventListener('abort', finish, { once: true });
      void audio.play().catch(finish);
    });
  }

  private async speakViaBackend(
    text: string,
    prefs: VoicePrefs,
    gen: number,
    prefetched?: Promise<Blob>,
    overrideEngine?: 'edge_neural' | 'kokoro' | 'local_piper' | 'backend' | 'auto',
  ): Promise<void> {
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const blob = await (prefetched ?? this.fetchServerBlob(text, prefs, ctrl.signal, overrideEngine));
    await this.playAudioBlob(blob, ctrl, gen, Boolean(overrideEngine));
  }

  private speakViaSystem(text: string, prefs: VoicePrefs, gen: number): Promise<void> {
    if (
      gen !== this.generation ||
      typeof window === 'undefined' ||
      !('speechSynthesis' in window) ||
      this.muted
    ) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      try {
        const utter = new SpeechSynthesisUtterance(text);
        const voices = listSystemVoices();
        const picked = pickSystemVoice(voices, prefs.ttsVoice, text, prefs.language);
        if (picked) {
          utter.voice = picked;
          utter.lang = picked.lang;
        } else if (prefs.language) {
          utter.lang = prefs.language;
        }
        utter.rate = prefs.ttsSpeed;
        utter.pitch = 1.0;

        // Chromium can stall on long utterances. Whichever path finishes first cleans up both listeners.
        const done = () => {
          window.clearTimeout(timer);
          utter.removeEventListener('end', done);
          utter.removeEventListener('error', done);
          resolve();
        };
        const timer = window.setTimeout(done, Math.max(8000, text.length * 140));
        utter.addEventListener('end', done);
        utter.addEventListener('error', done);
        window.speechSynthesis.speak(utter);
      } catch {
        resolve();
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Subtle Acoustic Earcons (Antigravity-style minimal audio cues)
// ---------------------------------------------------------------------------

export async function playVoiceCue(kind: 'start' | 'stop' | 'send' | 'ready'): Promise<void> {
  if (!getVoicePrefs().soundCues) return;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return;
  const ctx = new Ctor();
  try {
    await applyContextOutput(ctx).catch(() => undefined);
    await ctx.resume().catch(() => undefined);
    const now = ctx.currentTime;
    const notes: ReadonlyArray<readonly [number, number, number]> =
      kind === 'start'
        ? [
            [0, 520, 0.08],
            [0.07, 680, 0.09],
          ]
        : kind === 'ready'
          ? [
              [0, 440, 0.07],
              [0.06, 587, 0.08],
              [0.13, 784, 0.09],
            ]
          : kind === 'send'
            ? [[0, 620, 0.07]]
            : [
                [0, 520, 0.07],
                [0.06, 390, 0.08],
              ];

    for (const [offset, freq, dur] of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.09, now + offset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.02);
    }
    await new Promise((r) => window.setTimeout(r, 260));
  } catch {
    // ignore audio cue errors
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

export function formatDurationClock(ms: number): string {
  const totalSecs = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSecs / 60);
  const secs = totalSecs % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// Native Speech-to-Speech Live Voice Client (Gemini Live & OpenAI Realtime)
// ---------------------------------------------------------------------------

export interface NativeLiveReadyInfo {
  provider: 'gemini' | 'openai';
  providerId: string;
  providerName: string;
  modelId: string;
  voice: string;
  inputSampleRate: number;
  outputSampleRate: number;
}

export interface NativeLiveClientCallbacks {
  onReady?: (info: NativeLiveReadyInfo) => void;
  onUserTranscript?: (text: string, isFinal: boolean) => void;
  onAssistantTranscript?: (text: string, isFinal: boolean) => void;
  onSpeakingChange?: (speaking: boolean) => void;
  onInterrupted?: () => void;
  onThinking?: () => void;
  onTurnComplete?: () => void;
  onError?: (message: string) => void;
  onClose?: () => void;
}

export function pcm16ToBase64(samples: Float32Array): string {
  const buf = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buf);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToPcm16Float(b64: string): Float32Array {
  const bin = atob(b64);
  const len = Math.floor(bin.length / 2);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const lo = bin.charCodeAt(i * 2);
    const hi = bin.charCodeAt(i * 2 + 1);
    let val = (hi << 8) | lo;
    if (val >= 0x8000) val -= 0x10000;
    out[i] = val / 32768;
  }
  return out;
}

export class NativeLiveVoiceClient {
  private ws: WebSocket | null = null;
  private stream: MediaStream | null = null;
  private recCtx: AudioContext | null = null;
  private recSource: MediaStreamAudioSourceNode | null = null;
  private recAnalyser: AnalyserNode | null = null;
  private recProcessor: ScriptProcessorNode | null = null;
  private recSilentGain: GainNode | null = null;
  private recTimeData = new Uint8Array(512);

  private playCtx: AudioContext | null = null;
  private playGain: GainNode | null = null;
  private playAnalyser: AnalyserNode | null = null;
  private playTimeData = new Uint8Array(512);
  private activeSources: AudioBufferSourceNode[] = [];
  private nextPlayTime = 0;
  private speaking = false;
  private speakIdleTimer: number | null = null;

  private inputSampleRate = 16000;
  private outputSampleRate = 24000;
  private micMuted = false;
  private speakerMuted = false;
  private closed = false;
  private receivingTurn = false;
  private skipTurn = false;
  private cbs: NativeLiveClientCallbacks;

  constructor(callbacks: NativeLiveClientCallbacks) {
    this.cbs = callbacks;
  }

  async connect(opts: {
    threadId?: string | null;
    providerId?: string;
    voice?: string;
    language?: string;
    assistantCode?: string;
  }): Promise<void> {
    this.closed = false;
    const base = getApiBase().replace(/\/+$/, '');
    const wsBase = base.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    const params = new URLSearchParams();
    if (opts.threadId) params.set('threadId', opts.threadId);
    if (opts.providerId) params.set('providerId', opts.providerId);
    if (opts.voice) params.set('voice', opts.voice);
    if (opts.language) params.set('language', opts.language);
    if (opts.assistantCode) params.set('assistantCode', opts.assistantCode);

    const url = `${wsBase}/api/ai-cowork/voice/live?${params.toString()}`;

    // Prepare audio playback context immediately so first audio chunk plays with ~0ms lag
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) throw new Error('Web Audio API is unavailable in this environment.');

    this.playCtx = new AudioCtx();
    await applyContextOutput(this.playCtx).catch(() => undefined);
    await this.playCtx.resume().catch(() => undefined);
    this.playGain = this.playCtx.createGain();
    this.playGain.gain.value = this.speakerMuted ? 0 : 1;
    this.playAnalyser = this.playCtx.createAnalyser();
    this.playAnalyser.fftSize = 512;
    this.playTimeData = new Uint8Array(this.playAnalyser.fftSize);
    this.playGain.connect(this.playAnalyser);
    this.playAnalyser.connect(this.playCtx.destination);
    this.nextPlayTime = this.playCtx.currentTime;

    // Open microphone stream (with AEC / NS / AGC enabled in openMicrophone)
    this.stream = await openMicrophone();
    if (this.closed) {
      this.close();
      return;
    }

    const ws = new WebSocket(url);
    this.ws = ws;

    ws.addEventListener('message', (ev) => {
      if (this.closed) return;
      try {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        const type = String(msg.type || '');
        if (type === 'ready') {
          this.inputSampleRate = Number(msg.inputSampleRate) || 16000;
          this.outputSampleRate = Number(msg.outputSampleRate) || 24000;
          this.startMicStreaming(AudioCtx);
          this.cbs.onReady?.({
            provider: msg.provider === 'openai' ? 'openai' : 'gemini',
            providerId: String(msg.providerId || ''),
            providerName: String(msg.providerName || ''),
            modelId: String(msg.modelId || ''),
            voice: String(msg.voice || ''),
            inputSampleRate: this.inputSampleRate,
            outputSampleRate: this.outputSampleRate,
          });
        } else if (type === 'thinking') {
          this.receivingTurn = true;
          if (!this.skipTurn) this.cbs.onThinking?.();
        } else if (type === 'audio' && typeof msg.data === 'string') {
          this.receivingTurn = true;
          if (this.skipTurn) return;
          const sr = Number(msg.sampleRate) || this.outputSampleRate;
          this.enqueuePcmAudio(msg.data, sr);
        } else if (type === 'user_transcript' && typeof msg.text === 'string') {
          this.cbs.onUserTranscript?.(msg.text, Boolean(msg.final));
        } else if (type === 'assistant_transcript' && typeof msg.text === 'string') {
          if (!this.skipTurn) this.cbs.onAssistantTranscript?.(msg.text, Boolean(msg.final));
        } else if (type === 'interrupted') {
          this.receivingTurn = this.skipTurn = false;
          this.flushPlayback();
          this.cbs.onInterrupted?.();
        } else if (type === 'turn_complete') {
          this.receivingTurn = this.skipTurn = false;
          this.cbs.onTurnComplete?.();
        } else if (type === 'error') {
          this.cbs.onError?.(String(msg.message || 'Live voice session error.'));
        }
      } catch {
        // ignore malformed frames
      }
    });

    ws.addEventListener('error', () => {
      if (!this.closed) {
        this.cbs.onError?.('Live voice connection error.');
      }
    });

    ws.addEventListener('close', () => {
      if (!this.closed) {
        this.closed = true;
        this.cleanupAudio();
        this.cbs.onClose?.();
      }
    });
  }

  private startMicStreaming(AudioCtx: typeof AudioContext) {
    if (!this.stream || this.closed) return;
    this.recCtx = new AudioCtx();
    void this.recCtx.resume().catch(() => undefined);
    this.recSource = this.recCtx.createMediaStreamSource(this.stream);
    this.recAnalyser = this.recCtx.createAnalyser();
    this.recAnalyser.fftSize = 512;
    this.recAnalyser.smoothingTimeConstant = 0.72;
    this.recTimeData = new Uint8Array(this.recAnalyser.fftSize);

    // 4096 samples at 48 kHz ≈ 85 ms chunks - great balance of low latency & WS efficiency
    this.recProcessor = this.recCtx.createScriptProcessor(4096, 1, 1);
    this.recSilentGain = this.recCtx.createGain();
    this.recSilentGain.gain.value = 0;

    this.recProcessor.onaudioprocess = (ev) => {
      if (this.closed || this.micMuted) return;
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const input = ev.inputBuffer.getChannelData(0);
      const fromRate = this.recCtx?.sampleRate || 48000;
      const resampled = resampleLinear(input, fromRate, this.inputSampleRate);
      const b64 = pcm16ToBase64(resampled);
      try {
        this.ws.send(JSON.stringify({ type: 'audio', data: b64 }));
      } catch {
        // ignore send race
      }
    };

    this.recSource.connect(this.recAnalyser);
    this.recAnalyser.connect(this.recProcessor);
    this.recProcessor.connect(this.recSilentGain);
    this.recSilentGain.connect(this.recCtx.destination);
  }

  private enqueuePcmAudio(b64: string, sampleRate: number) {
    if (!this.playCtx || !this.playGain || this.closed) return;
    if (this.playCtx.state === 'suspended') {
      void this.playCtx.resume().catch(() => undefined);
    }
    const floats = base64ToPcm16Float(b64);
    if (floats.length === 0) return;

    const buffer = this.playCtx.createBuffer(1, floats.length, sampleRate);
    buffer.getChannelData(0).set(floats);

    const src = this.playCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.playGain);

    const now = this.playCtx.currentTime;
    const startAt = Math.max(now + 0.015, this.nextPlayTime);
    src.start(startAt);
    this.nextPlayTime = startAt + buffer.duration;
    this.activeSources.push(src);

    if (!this.speaking) {
      this.speaking = true;
      this.cbs.onSpeakingChange?.(true);
    }

    src.addEventListener('ended', () => {
      this.activeSources = this.activeSources.filter((s) => s !== src);
      if (this.activeSources.length === 0) {
        if (this.speakIdleTimer !== null) window.clearTimeout(this.speakIdleTimer);
        this.speakIdleTimer = window.setTimeout(() => {
          if (this.activeSources.length === 0 && this.speaking) {
            this.speaking = false;
            this.cbs.onSpeakingChange?.(false);
          }
        }, 180);
      }
    });
  }

  flushPlayback(): void {
    if (this.speakIdleTimer !== null) {
      window.clearTimeout(this.speakIdleTimer);
      this.speakIdleTimer = null;
    }
    for (const src of this.activeSources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // ignore
      }
    }
    this.activeSources = [];
    if (this.playCtx) {
      this.nextPlayTime = this.playCtx.currentTime;
    }
    if (this.speaking) {
      this.speaking = false;
      this.cbs.onSpeakingChange?.(false);
    }
  }

  bargeIn(): void {
    // Providers may finish sending after local playback was flushed.
    this.skipTurn = this.receivingTurn;
    this.flushPlayback();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({ type: 'barge_in' }));
      } catch {
        // ignore
      }
    }
  }

  sendEndTurn(): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({ type: 'end_turn' }));
      } catch {
        // ignore
      }
    }
  }

  setMicMuted(muted: boolean): void {
    this.micMuted = muted;
    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) {
        track.enabled = !muted;
      }
    }
  }

  setSpeakerMuted(muted: boolean): void {
    this.speakerMuted = muted;
    if (this.playGain) {
      this.playGain.gain.value = muted ? 0 : 1;
    }
  }

  getInputLevel(): number {
    if (!this.recAnalyser || this.micMuted) return 0;
    this.recAnalyser.getByteTimeDomainData(this.recTimeData);
    let sum = 0;
    for (let i = 0; i < this.recTimeData.length; i++) {
      const v = (this.recTimeData[i] - 128) / 128;
      sum += v * v;
    }
    return Math.min(1, Math.sqrt(sum / this.recTimeData.length) * 3.2);
  }

  getOutputLevel(): number {
    if (!this.playAnalyser || !this.speaking || this.speakerMuted) return 0;
    this.playAnalyser.getByteTimeDomainData(this.playTimeData);
    let sum = 0;
    for (let i = 0; i < this.playTimeData.length; i++) {
      const v = (this.playTimeData[i] - 128) / 128;
      sum += v * v;
    }
    return Math.min(1, Math.sqrt(sum / this.playTimeData.length) * 3.5);
  }

  private cleanupAudio(): void {
    this.flushPlayback();
    try {
      this.recProcessor?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.recAnalyser?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.recSource?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.recSilentGain?.disconnect();
    } catch {
      // ignore
    }
    if (this.stream) {
      for (const t of this.stream.getTracks()) {
        try {
          t.stop();
        } catch {
          // ignore
        }
      }
    }
    if (this.recCtx) void this.recCtx.close().catch(() => undefined);
    if (this.playCtx) void this.playCtx.close().catch(() => undefined);
    this.recProcessor = null;
    this.recAnalyser = null;
    this.recSource = null;
    this.recSilentGain = null;
    this.stream = null;
    this.recCtx = null;
    this.playCtx = null;
    this.playGain = null;
    this.playAnalyser = null;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'close' }));
      }
      this.ws?.close();
    } catch {
      // ignore
    }
    this.ws = null;
    this.cleanupAudio();
  }
}
