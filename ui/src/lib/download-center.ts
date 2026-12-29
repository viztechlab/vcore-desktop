/**
 * App-wide download activity store (progress cards rendered by DownloadCenter).
 *
 * Every desktop download goes through `lib/downloads.ts` and registers one job
 * here: preparing destination -> streaming/writing chunks -> done/error/
 * cancelled. Progress updates are throttled for React; finished jobs
 * auto-dismiss after a few seconds and can also be dismissed manually.
 */

export type DownloadStatus = 'preparing' | 'downloading' | 'saving' | 'done' | 'error' | 'cancelled';

export interface DownloadJob {
  id: number;
  name: string;
  path?: string;
  dir?: string;
  status: DownloadStatus;
  received: number;
  total: number;
  speedBps: number;
  startedAt: number;
  finishedAt?: number;
  error?: string;
  canCancel: boolean;
}

type Listener = () => void;

let jobs: DownloadJob[] = [];
let nextId = 1;
const listeners = new Set<Listener>();
const cancelHandlers = new Map<number, () => void>();
const cancelled = new Set<number>();
const samples = new Map<number, { at: number; bytes: number; speed: number }>();
const dismissTimers = new Map<number, number>();

let scheduled: number | null = null;

function emitNow(): void {
  if (scheduled !== null) {
    window.clearTimeout(scheduled);
    scheduled = null;
  }
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* broken listener must not break downloads */
    }
  }
}

function scheduleEmit(): void {
  if (scheduled !== null) return;
  scheduled = window.setTimeout(() => {
    scheduled = null;
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        /* ignore */
      }
    }
  }, 60);
}

function patchJob(
  id: number,
  patch: Partial<DownloadJob>,
  immediate = false,
): void {
  let found = false;
  jobs = jobs.map((job) => {
    if (job.id !== id) return job;
    found = true;
    return { ...job, ...patch };
  });
  if (!found) return;
  if (immediate) emitNow();
  else scheduleEmit();
}

function clearDismissTimer(id: number): void {
  const timer = dismissTimers.get(id);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    dismissTimers.delete(id);
  }
}

function scheduleDismiss(id: number, ms: number): void {
  clearDismissTimer(id);
  const timer = window.setTimeout(() => {
    dismissTimers.delete(id);
    const job = jobs.find((j) => j.id === id);
    if (!job) return;
    if (job.status === 'done' || job.status === 'error' || job.status === 'cancelled') {
      dismissDownloadJob(id);
    }
  }, ms);
  dismissTimers.set(id, timer);
}

export function subscribeDownloadCenter(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getDownloadJobs(): DownloadJob[] {
  return jobs;
}

export function addDownloadJob(name: string): number {
  const id = nextId++;
  const now = Date.now();
  const created: DownloadJob = {
    id,
    name,
    status: 'preparing',
    received: 0,
    total: 0,
    speedBps: 0,
    startedAt: now,
    canCancel: false,
  };
  jobs = [...jobs, created].slice(-8);
  samples.set(id, { at: now, bytes: 0, speed: 0 });
  emitNow();
  return id;
}

export function setDownloadTarget(
  id: number,
  target: { name?: string; path?: string; dir?: string },
): void {
  patchJob(id, {
    ...(target.name ? { name: target.name } : {}),
    ...(target.path ? { path: target.path } : {}),
    ...(target.dir ? { dir: target.dir } : {}),
  });
}

export function setDownloadTotal(id: number, total: number): void {
  if (!Number.isFinite(total) || total < 0) return;
  patchJob(id, { total });
}

export function setDownloadStatus(id: number, status: DownloadStatus): void {
  patchJob(id, { status }, true);
}

export function setDownloadCancelHandler(id: number, handler: (() => void) | null): void {
  if (handler) {
    cancelHandlers.set(id, handler);
    patchJob(id, { canCancel: true });
  } else {
    cancelHandlers.delete(id);
    patchJob(id, { canCancel: false });
  }
}

export function updateDownloadProgress(id: number, received: number, total?: number): void {
  const job = jobs.find((j) => j.id === id);
  if (!job) return;
  const nextTotal =
    typeof total === 'number' && Number.isFinite(total) && total > 0 ? total : job.total;
  const sample = samples.get(id) ?? { at: Date.now(), bytes: 0, speed: 0 };
  const now = Date.now();
  const elapsed = (now - sample.at) / 1000;
  let speed = sample.speed;
  if (elapsed >= 0.25) {
    const instant = Math.max(0, (received - sample.bytes) / elapsed);
    speed = sample.speed > 0 ? sample.speed * 0.6 + instant * 0.4 : instant;
    samples.set(id, { at: now, bytes: received, speed });
  }
  patchJob(id, { received, total: nextTotal, speedBps: speed });
}

export function finishDownloadJob(
  id: number,
  info: { name?: string; path?: string; dir?: string; received?: number },
): void {
  clearDismissTimer(id);
  cancelHandlers.delete(id);
  cancelled.delete(id);
  const job = jobs.find((j) => j.id === id);
  if (!job) return;
  const finalBytes = info.received ?? job.received;
  patchJob(
    id,
    {
      status: 'done',
      received: finalBytes,
      total: Math.max(job.total, finalBytes),
      speedBps: 0,
      canCancel: false,
      finishedAt: Date.now(),
      error: undefined,
      ...(info.name ? { name: info.name } : {}),
      ...(info.path ? { path: info.path } : {}),
      ...(info.dir ? { dir: info.dir } : {}),
    },
    true,
  );
  scheduleDismiss(id, 9000);
}

export function failDownloadJob(id: number, message: string): void {
  clearDismissTimer(id);
  cancelHandlers.delete(id);
  cancelled.delete(id);
  patchJob(
    id,
    {
      status: 'error',
      error: message || 'Download failed',
      speedBps: 0,
      canCancel: false,
      finishedAt: Date.now(),
    },
    true,
  );
  scheduleDismiss(id, 12000);
}

export function markDownloadCancelled(id: number): void {
  clearDismissTimer(id);
  cancelHandlers.delete(id);
  cancelled.delete(id);
  patchJob(
    id,
    {
      status: 'cancelled',
      speedBps: 0,
      canCancel: false,
      finishedAt: Date.now(),
    },
    true,
  );
  scheduleDismiss(id, 3000);
}

export function isDownloadCancelled(id: number): boolean {
  return cancelled.has(id);
}

export function requestCancelDownload(id: number): void {
  const job = jobs.find((j) => j.id === id);
  if (!job || !job.canCancel) return;
  cancelled.add(id);
  const handler = cancelHandlers.get(id);
  cancelHandlers.delete(id);
  patchJob(id, { canCancel: false }, true);
  try {
    handler?.();
  } catch {
    /* cancellation must never throw into UI */
  }
}

export function dismissDownloadJob(id: number): void {
  clearDismissTimer(id);
  cancelHandlers.delete(id);
  cancelled.delete(id);
  samples.delete(id);
  jobs = jobs.filter((j) => j.id !== id);
  emitNow();
}
