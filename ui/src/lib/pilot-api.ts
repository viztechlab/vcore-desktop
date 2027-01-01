import { getApiBase } from './api';

export type AskBeforePolicy = 'matters' | 'all' | 'never';

export interface PilotSettingsDto {
  enabled: boolean;
  allowVcoreSystem: boolean;
  shortcut: string;
  providerId: string | null;
  liveConversation: boolean;
  conversationEngine: 'auto' | 'native' | 'continuous';
  liveProviderId?: string | null;
  voiceMode: 'local-whisper' | 'vcore-stt' | 'live' | 'off' | string;
  listenOnOpen: boolean;
  voiceLanguage: string;
  askBefore: AskBeforePolicy;
  voiceConfirmations?: boolean;
  pinnedDisplayId: string | null;
  oneWindowOnly: boolean;
  shareButtonNames: boolean;
  slowerMouse: boolean;
  maxSteps?: number;
  thinkingLevel?: string;
  customInstructions: string;
}

export interface PilotRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PilotDisplayDto {
  id: string;
  name: string;
  isPrimary: boolean;
  bounds: PilotRect;
  workArea: PilotRect;
  scaleFactor: number;
}

export interface PilotReviewRequestDto {
  id: string;
  epoch: number;
  action: string;
  effect: 'none' | 'pay' | 'delete' | 'run' | 'send' | 'record' | 'move' | 'agree' | 'unknown';
  headline: string;
  appName: string;
  controlName?: string | null;
  exactText?: string | null;
  previewDataUrl?: string | null;
  needsHand: boolean;
  timeoutMs: number;
  allowLabel: string;
  denyLabel: string;
}

export interface PilotStateDto {
  status: 'idle' | 'listening' | 'working' | 'asking' | 'paused' | 'recording' | 'done' | 'reply' | 'error';
  epoch: number;
  statusText: string;
  replyText?: string | null;
  lastRequest?: string | null;
  pausedReason?: string | null;
  canCarryOn: boolean;
  liveActive: boolean;
  liveInputRate: number;
  liveProviderLabel?: string | null;
  activeDisplay?: PilotDisplayDto | null;
  pinnedWindowTitle?: string | null;
  recordingSeconds?: number | null;
  pendingReview?: PilotReviewRequestDto | null;
  learningWorkflow?: string | null;
  learningStepCount: number;
  round: number;
}

export interface PilotNumberBadge {
  number: number;
  x: number;
  y: number;
  name: string;
  role: string;
}

export type PilotOverlayCommand =
  | { kind: 'clear' }
  | { kind: 'pointer'; x: number; y: number; slow: boolean }
  | { kind: 'tap' }
  | { kind: 'label'; x: number; y: number; text: string; ttlMs: number }
  | { kind: 'box'; x: number; y: number; w: number; h: number; text?: string | null; ttlMs: number }
  | { kind: 'line'; x: number; y: number; w: number; h: number; text?: string | null; ttlMs: number }
  | { kind: 'numbers'; items: PilotNumberBadge[]; ttlMs: number };

export interface PilotWorkflowDto {
  id: string;
  name: string;
  steps: string[];
  fields: string[];
  usesStates: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LocalWhisperModelDto {
  id: string;
  fileName: string;
  label: string;
  description: string;
  sizeMb: number;
  recommended: boolean;
  installed: boolean;
  active: boolean;
}

export interface LocalWhisperStatusDto {
  installed: boolean;
  binaryPresent: boolean;
  modelPresent: boolean;
  modelName: string;
  activeModelId?: string;
  dir: string;
  running: boolean;
  downloading: boolean;
  downloadingModelId?: string | null;
  downloadProgress?: number | null;
  lastError?: string | null;
  models?: LocalWhisperModelDto[];
}

export interface LocalVisionStatusDto {
  installed: boolean;
  binaryPresent: boolean;
  modelPresent: boolean;
  mmprojPresent: boolean;
  providerId: string;
  modelId: string;
  modelLabel: string;
  totalBytes: number;
  downloadedBytes: number;
  dir: string;
  running: boolean;
  downloading: boolean;
  downloadProgress?: number | null;
  downloadStage?: string | null;
  lastError?: string | null;
}

export interface PilotDiagnosticProbeDto {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
  hint?: string | null;
}

async function pilotReq<T>(path: string, init?: RequestInit): Promise<T> {
  const pairToken = localStorage.getItem('vcore.pairToken');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(pairToken ? { Authorization: `Bearer ${pairToken}` } : {}),
  };
  const res = await fetch(`${getApiBase()}${path}`, {
    ...init,
    headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
  });
  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    const err =
      (data && typeof data === 'object' && 'error' in data && typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : text) || `Request failed (${res.status})`;
    throw new Error(err);
  }
  return data as T;
}

export const pilotApi = {
  getState: () => pilotReq<PilotStateDto>('/api/pilot/state'),
  getSettings: () =>
    pilotReq<{
      settings: PilotSettingsDto;
      whisper: LocalWhisperStatusDto;
      localModel: LocalVisionStatusDto;
      displays: PilotDisplayDto[];
    }>('/api/pilot/settings'),
  saveAccess: async (settings: PilotSettingsDto) => {
    const saved = pilotWindows.isNativeAvailable()
      ? await pilotSystem<{ settings: PilotSettingsDto }>({ op: 'access', allow: settings.allowVcoreSystem })
      : await pilotApi.saveSettings(settings);
    const channel = new BroadcastChannel('vcore-pilot-access');
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel.postMessage takes 1 argument.
    channel.postMessage(saved.settings.allowVcoreSystem);
    channel.close();
    return saved;
  },
  saveSettings: (settings: PilotSettingsDto) =>
    pilotReq<{ settings: PilotSettingsDto }>('/api/pilot/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),
  listDisplays: () => pilotReq<{ displays: PilotDisplayDto[] }>('/api/pilot/displays'),
  runDiagnostics: () =>
    pilotReq<{ probes: PilotDiagnosticProbeDto[] }>('/api/pilot/diagnostics', { method: 'POST' }),
  run: (input: string, opts?: { fromVoice?: boolean; providerId?: string }) =>
    pilotReq<PilotStateDto>('/api/pilot/run', {
      method: 'POST',
      body: JSON.stringify({
        input,
        fromVoice: opts?.fromVoice ?? false,
        providerId: opts?.providerId,
      }),
    }),
  interrupt: (epoch: number, round = 0) => pilotReq<PilotStateDto>('/api/pilot/interrupt', {
    method: 'POST', body: JSON.stringify({ epoch, round }),
  }),
  stop: () => pilotReq<PilotStateDto>('/api/pilot/stop', { method: 'POST' }),
  pause: (reason?: string) =>
    pilotReq<PilotStateDto>('/api/pilot/pause', {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  carryOn: () => pilotReq<PilotStateDto>('/api/pilot/carry-on', { method: 'POST' }),
  resolveReview: (id: string, decision: 'allow' | 'deny' | 'stop', byVoice = false) =>
    pilotReq<{ ok: boolean }>(`/api/pilot/review/${encodeURIComponent(id)}`, {
      method: 'POST',
      body: JSON.stringify({ decision, byVoice }),
    }),
  captureFocus: () => pilotReq<{ ok: boolean }>('/api/pilot/focus/capture', { method: 'POST' }),
  listWorkflows: () => pilotReq<{ workflows: PilotWorkflowDto[] }>('/api/pilot/workflows'),
  saveWorkflow: (name: string, steps: string[]) =>
    pilotReq<{ workflow: PilotWorkflowDto }>('/api/pilot/workflows', {
      method: 'POST',
      body: JSON.stringify({ name, steps }),
    }),
  deleteWorkflow: (name: string) =>
    pilotReq<{ deleted: boolean }>(`/api/pilot/workflows/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    }),
  getWhisperStatus: () => pilotReq<LocalWhisperStatusDto>('/api/pilot/whisper/status'),
  installWhisper: (modelId?: string) =>
    pilotReq<LocalWhisperStatusDto>('/api/pilot/whisper/install', {
      method: 'POST',
      body: modelId ? JSON.stringify({ modelId }) : undefined,
    }),
  selectWhisperModel: (modelId: string) =>
    pilotReq<LocalWhisperStatusDto>('/api/pilot/whisper/select', {
      method: 'POST',
      body: JSON.stringify({ modelId }),
    }),
  removeWhisperModel: (modelId: string) =>
    pilotReq<LocalWhisperStatusDto>(`/api/pilot/whisper/models/${encodeURIComponent(modelId)}`, {
      method: 'DELETE',
    }),
  transcribeLocal: (audioBase64: string, language?: string) =>
    pilotReq<{ text: string; mode: string }>('/api/pilot/whisper/transcribe', {
      method: 'POST',
      body: JSON.stringify({ audioBase64, language }),
    }),
  getLocalModelStatus: () => pilotReq<LocalVisionStatusDto>('/api/pilot/local-model/status'),
  installLocalModel: () => pilotReq<LocalVisionStatusDto>('/api/pilot/local-model/install', { method: 'POST' }),
  cancelLocalModelInstall: () => pilotReq<LocalVisionStatusDto>('/api/pilot/local-model/cancel', { method: 'POST' }),
  removeLocalModel: () => pilotReq<LocalVisionStatusDto>('/api/pilot/local-model', { method: 'DELETE' }),
  startLive: (providerId?: string, voice?: string) =>
    pilotReq<PilotStateDto>('/api/pilot/live/start', {
      method: 'POST',
      body: JSON.stringify({ providerId, voice }),
    }),
  sendLiveAudio: (pcm16Base64: string, epoch: number) =>
    pilotReq<{ ok: boolean }>('/api/pilot/live/audio', {
      method: 'POST',
      body: JSON.stringify({ pcm16Base64, epoch }),
    }),
};

/** Safe Tauri invoke bridge allowed from main window and Pilot windows (`pilot-*`). */
async function invokePilotTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__?.invoke) return null;
  const label = window.__TAURI_INTERNALS__?.metadata?.currentWebview?.label;
  if (label && label !== 'main' && !label.startsWith('pilot-')) return null;
  return window.__TAURI_INTERNALS__.invoke<T>(cmd, args);
}

export async function pilotSystem<T>(args: Record<string, unknown>): Promise<T> {
  const token = localStorage.getItem('vcore.accessToken');
  const result = await invokePilotTauri<T>('pilot_system', { args, token });
  return result as T;
}

export const pilotWindows = {
  isNativeAvailable: () => {
    if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__?.invoke) return false;
    const label = window.__TAURI_INTERNALS__?.metadata?.currentWebview?.label;
    return !label || label === 'main' || label.startsWith('pilot-');
  },
  openBar: () => invokePilotTauri<void>('pilot_bar_open'),
  toggleBar: () => invokePilotTauri<boolean>('pilot_bar_toggle'),
  hideBar: () => invokePilotTauri<void>('pilot_bar_hide'),
  minimizeBar: () => invokePilotTauri<void>('pilot_bar_minimize'),
  focusBar: () => invokePilotTauri<void>('pilot_bar_focus'),
  resizeBar: (width: number, height: number) =>
    invokePilotTauri<void>('pilot_bar_resize', { width, height }),
  startDragging: () => invokePilotTauri<void>('window_start_dragging'),
  ensureOverlay: (display: PilotDisplayDto) => {
    const scale = display.scaleFactor || 1;
    return invokePilotTauri<void>('pilot_overlay_ensure', {
      x: display.bounds.x / scale,
      y: display.bounds.y / scale,
      width: display.bounds.width / scale,
      height: display.bounds.height / scale,
    });
  },
  hideOverlay: () => invokePilotTauri<void>('pilot_overlay_hide'),
  openReview: () => invokePilotTauri<void>('pilot_review_open'),
  closeReview: () => invokePilotTauri<void>('pilot_review_close'),
  stopAll: () => invokePilotTauri<void>('pilot_stop_all'),
};
