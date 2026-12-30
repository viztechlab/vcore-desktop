/**
 * Audio input / output device preferences (Settings -> Audio, Discord-style).
 *
 * Stored per device in localStorage. Output selection uses HTMLMediaElement /
 * AudioContext.setSinkId where the WebView supports it; microphone capture
 * passes the chosen deviceId to getUserMedia. Empty id = System default.
 */

export type AudioDevicePrefs = {
  inputId: string;
  outputId: string;
};

export type AudioDeviceInfo = {
  deviceId: string;
  label: string;
};

export type AudioDeviceLists = {
  inputs: AudioDeviceInfo[];
  outputs: AudioDeviceInfo[];
  labelsAvailable: boolean;
  canSelectOutput: boolean;
};

export const AUDIO_PREFS_EVENT = 'vcore-audio-devices';
const STORAGE_KEY = 'vcore.audioDevices.v1';

function readPrefs(): AudioDevicePrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') as Partial<AudioDevicePrefs>;
    return {
      inputId: typeof raw.inputId === 'string' ? raw.inputId.trim() : '',
      outputId: typeof raw.outputId === 'string' ? raw.outputId.trim() : '',
    };
  } catch {
    return { inputId: '', outputId: '' };
  }
}

let prefs: AudioDevicePrefs = readPrefs();

// Pilot and Chat live in separate WebViews. Storage events only fire in peers.
if (typeof window !== 'undefined') window.addEventListener('storage', event => {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  prefs = readPrefs();
  window.dispatchEvent(new CustomEvent(AUDIO_PREFS_EVENT, { detail: getAudioPrefs() }));
});

export function getAudioPrefs(): AudioDevicePrefs {
  return { ...prefs };
}

export function setAudioPrefs(patch: Partial<AudioDevicePrefs>): AudioDevicePrefs {
  prefs = {
    inputId: patch.inputId !== undefined ? patch.inputId.trim() : prefs.inputId,
    outputId: patch.outputId !== undefined ? patch.outputId.trim() : prefs.outputId,
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage failures
  }
  window.dispatchEvent(new CustomEvent(AUDIO_PREFS_EVENT, { detail: getAudioPrefs() }));
  return getAudioPrefs();
}

export function supportsOutputSelection(): boolean {
  return typeof HTMLMediaElement !== 'undefined' && typeof (HTMLMediaElement.prototype as unknown as { setSinkId?: unknown }).setSinkId === 'function';
}

function isSystemDevice(deviceId: string): boolean {
  return deviceId === 'default' || deviceId === 'communications';
}

export async function listAudioDevices(): Promise<AudioDeviceLists> {
  if (!navigator.mediaDevices?.enumerateDevices) {
    return { inputs: [], outputs: [], labelsAvailable: false, canSelectOutput: supportsOutputSelection() };
  }
  const all = await navigator.mediaDevices.enumerateDevices();
  const map = (kind: MediaDeviceKind, fallbackPrefix: string): AudioDeviceInfo[] => {
    const seen = new Set<string>();
    const out: AudioDeviceInfo[] = [];
    let n = 0;
    for (const d of all) {
      if (d.kind !== kind) continue;
      if (!d.deviceId || isSystemDevice(d.deviceId) || seen.has(d.deviceId)) continue;
      seen.add(d.deviceId);
      n += 1;
      out.push({ deviceId: d.deviceId, label: d.label?.trim() || `${fallbackPrefix} ${n}` });
    }
    return out;
  };
  const inputs = map('audioinput', 'Microphone');
  const outputs = map('audiooutput', 'Speaker');
  return {
    inputs,
    outputs,
    labelsAvailable: inputs.some((d) => !/^Microphone \d+$/.test(d.label)) || outputs.some((d) => !/^Speaker \d+$/.test(d.label)),
    canSelectOutput: supportsOutputSelection(),
  };
}

export function isMicSecureContextBlocked(): boolean {
  return (
    typeof window !== 'undefined' &&
    !window.isSecureContext &&
    !navigator.mediaDevices?.getUserMedia
  );
}

export function getMicUnavailableMessage(): string {
  if (isMicSecureContextBlocked()) {
    return 'Microphone requires HTTPS on remote browsers. Enable Local HTTPS (Self-signed) or Cloudflare Tunnel in Settings -> Pairing, or open VCORE on localhost.';
  }
  return 'Microphone is not available in this environment.';
}

/** Ask for microphone permission so enumerateDevices() can expose real labels. */
export async function requestMicrophoneAccess(): Promise<void> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error(getMicUnavailableMessage());
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  stream.getTracks().forEach((t) => t.stop());
}

async function setSink(target: unknown, outputId: string): Promise<void> {
  const fn = (target as { setSinkId?: (id: string) => Promise<void> } | null)?.setSinkId;
  if (typeof fn !== 'function') return;
  const candidates = outputId ? [outputId] : ['', 'default'];
  for (const id of candidates) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- Try sink candidates in priority order until one succeeds.
      await fn.call(target, id);
      return;
    } catch {
      // Try the next default sentinel / leave the element on its current sink.
    }
  }
}

export async function applyOutputDevice(el: HTMLMediaElement): Promise<void> {
  await setSink(el, getAudioPrefs().outputId);
}

/** Keep one media element routed to the configured speaker; returns cleanup. */
export function bindAudioOutput(el: HTMLMediaElement): () => void {
  let active = true;
  const apply = () => {
    if (!active) return;
    void applyOutputDevice(el);
  };
  apply();
  window.addEventListener(AUDIO_PREFS_EVENT, apply);
  return () => {
    active = false;
    window.removeEventListener(AUDIO_PREFS_EVENT, apply);
  };
}

export async function applyContextOutput(ctx: AudioContext): Promise<void> {
  await setSink(ctx, getAudioPrefs().outputId);
}

export function micAudioConstraints(): MediaTrackConstraints {
  const { inputId } = getAudioPrefs();
  return {
    echoCancellation: true,
    noiseSuppression: true,
    ...(inputId ? { deviceId: { exact: inputId } } : {}),
  };
}

/**
 * Opens the microphone with the preferred input. If the saved device was
 * unplugged, falls back to the system default instead of failing the call.
 */
export async function openMicrophone(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error(getMicUnavailableMessage());
  const preferred = getAudioPrefs().inputId;
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        ...(preferred ? { deviceId: { exact: preferred } } : {}),
      },
    });
  } catch (e) {
    if (!preferred) throw e;
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch {
      throw e;
    }
  }
}

/** Short two-tone beep through the selected output (for the Settings test button). */
export async function playTestTone(): Promise<void> {
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) throw new Error('Audio test is not supported in this environment.');
  const ctx = new Ctor();
  try {
    await applyContextOutput(ctx);
    await ctx.resume().catch(() => undefined);
    const now = ctx.currentTime;
    for (const [at, freq] of [[0, 660], [0.18, 880]] as const) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + at);
      gain.gain.exponentialRampToValueAtTime(0.16, now + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + at + 0.14);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + at);
      osc.stop(now + at + 0.16);
    }
    await new Promise((resolve) => window.setTimeout(resolve, 420));
  } finally {
    await ctx.close().catch(() => undefined);
  }
}
