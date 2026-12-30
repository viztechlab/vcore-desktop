import { chunkOffsets, forEachSerial } from './serial';
import { getApiBase } from './api';
import { isTauriDesktop } from './tauri';
import { toast } from './toast';
import {
  addDownloadJob,
  failDownloadJob,
  finishDownloadJob,
  isDownloadCancelled,
  markDownloadCancelled,
  setDownloadCancelHandler,
  setDownloadStatus,
  setDownloadTarget,
  setDownloadTotal,
  updateDownloadProgress,
} from './download-center';

/**
 * File download plumbing shared by every "Download" button in the app.
 *
 * Desktop flow (all downloads carry progress in DownloadCenter):
 *   1. prepare_download_path - native Save As dialog opens IMMEDIATELY (when
 *      "Ask where to save" is on), or a unique direct path is reserved.
 *   2. download_begin_write - create a hidden `.vcore-part-*` next to target.
 *   3. Fetch/stream or read the Blob in 2 MB chunks -> download_write_chunk.
 *      Progress (bytes, percent, speed) is reported to the shared download
 *      store as the body arrives / is written; Cancel aborts and deletes the
 *      part file without touching an existing target.
 *   4. download_finish_write - verify length and rename the part file into
 *      place atomically.
 *
 * Plain browser (dev): falls back to an anchor download and a "started" toast.
 */

const DOWNLOAD_DIR_KEY = 'vcore.downloadDir';
const DOWNLOAD_ASK_KEY = 'vcore.downloadAsk';
const CHUNK_SIZE = 2 * 1024 * 1024;

export function getDownloadDir(): string {
  try {
    return (localStorage.getItem(DOWNLOAD_DIR_KEY) || '').trim();
  } catch {
    return '';
  }
}

/** Empty string = use the system Downloads folder. */
export function setDownloadDir(dir: string): void {
  const value = (dir || '').trim();
  try {
    if (value) localStorage.setItem(DOWNLOAD_DIR_KEY, value);
    else localStorage.removeItem(DOWNLOAD_DIR_KEY);
  } catch {
    /* storage blocked */
  }
}

/** Default true: ask for a location on every download. */
export function getAskDownloadLocation(): boolean {
  try {
    return localStorage.getItem(DOWNLOAD_ASK_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setAskDownloadLocation(ask: boolean): void {
  try {
    localStorage.setItem(DOWNLOAD_ASK_KEY, ask ? '1' : '0');
  } catch {
    /* storage blocked */
  }
}

interface DownloadTarget {
  cancelled?: boolean;
  path?: string;
  dir?: string;
  name?: string;
}

interface BeginWriteResult extends DownloadTarget {
  partPath?: string;
}

interface FinishWriteResult extends DownloadTarget {
  ok?: boolean;
}

interface DesktopJob {
  jobId: number;
  target: { path: string; dir: string; name: string };
  partPath: string;
}

interface InvokeOptions {
  headers?: Record<string, string>;
}

function errorText(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e) return String((e as { message?: unknown }).message || e);
  return String(e);
}

function isAbortError(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const err = e as { name?: string; code?: number };
  return err.name === 'AbortError' || err.code === 20;
}

function cancelledError(): Error {
  const err = new Error('Cancelled');
  err.name = 'AbortError';
  return err;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode.apply(
      null,
      bytes.subarray(i, i + step) as unknown as number[],
    );
  }
  return btoa(binary);
}

function browserDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/** Ask Rust for the save path (dialog when ask=true, direct reserved name otherwise). */
async function prepareDownloadTarget(
  fileName: string,
): Promise<{ path: string; dir: string; name: string } | null> {
  const res = await window.__TAURI_INTERNALS__!.invoke<DownloadTarget>('prepare_download_path', {
    fileName,
    defaultDir: getDownloadDir() || undefined,
    ask: getAskDownloadLocation(),
  });
  if (!res || res.cancelled || !res.path) return null;
  return {
    path: res.path,
    dir: res.dir || '',
    name: res.name || fileName,
  };
}

async function startDesktopJob(fileName: string): Promise<DesktopJob | null> {
  const target = await prepareDownloadTarget(fileName);
  if (!target) return null;
  const jobId = addDownloadJob(target.name || fileName);
  setDownloadTarget(jobId, target);
  try {
    const begun = await window.__TAURI_INTERNALS__!.invoke<BeginWriteResult>(
      'download_begin_write',
      { path: target.path },
    );
    if (!begun || !begun.partPath) throw new Error('Could not create the temporary download file.');
    const finalTarget = {
      path: begun.path || target.path,
      dir: begun.dir || target.dir,
      name: begun.name || target.name,
    };
    setDownloadTarget(jobId, finalTarget);
    return { jobId, target: finalTarget, partPath: begun.partPath };
  } catch (e) {
    failDownloadJob(jobId, errorText(e));
    return null;
  }
}

async function abortPart(partPath: string): Promise<void> {
  try {
    await window.__TAURI_INTERNALS__!.invoke('download_abort_write', { partPath });
  } catch {
    /* best effort - the part file is hidden and never replaces the target */
  }
}

async function writeChunk(partPath: string, bytes: Uint8Array): Promise<void> {
  if (!bytes.length) return;
  await window.__TAURI_INTERNALS__!.invoke('download_write_chunk', {
    partPath,
    dataBase64: bytesToBase64(bytes),
  });
}

async function finishDesktopJob(
  ctx: DesktopJob,
  received: number,
): Promise<string | null> {
  setDownloadCancelHandler(ctx.jobId, null);
  try {
    const res = await window.__TAURI_INTERNALS__!.invoke<FinishWriteResult>(
      'download_finish_write',
      {
        partPath: ctx.partPath,
        path: ctx.target.path,
        expectedBytes: received,
      },
    );
    if (!res || !res.path) throw new Error('The download could not be finalized.');
    const savedPath = res.path;
    finishDownloadJob(ctx.jobId, {
      name: res.name || ctx.target.name,
      path: savedPath,
      dir: res.dir || ctx.target.dir,
      received,
    });
    return savedPath;
  } catch (e) {
    await abortPart(ctx.partPath);
    failDownloadJob(ctx.jobId, errorText(e));
    return null;
  }
}

async function handleStreamFailure(ctx: DesktopJob, e: unknown): Promise<null> {
  await abortPart(ctx.partPath);
  if (isDownloadCancelled(ctx.jobId) || isAbortError(e)) {
    markDownloadCancelled(ctx.jobId);
  } else {
    failDownloadJob(ctx.jobId, errorText(e));
  }
  return null;
}

/** Buffers arbitrary network chunks up to CHUNK_SIZE before each Rust write. */
class ChunkBuffer {
  private buf = new Uint8Array(CHUNK_SIZE);
  private len = 0;

  constructor(private readonly partPath: string) {}

  async push(data: Uint8Array): Promise<void> {
    let offset = 0;
    while (offset < data.length) {
      const n = Math.min(CHUNK_SIZE - this.len, data.length - offset);
      this.buf.set(data.subarray(offset, offset + n), this.len);
      this.len += n;
      offset += n;
      // oxlint-disable-next-line no-await-in-loop -- Flush full chunks in strict file offset order.
      if (this.len === CHUNK_SIZE) await this.flush();
    }
  }

  async flush(): Promise<void> {
    if (!this.len) return;
    const chunk = this.buf.slice(0, this.len);
    this.len = 0;
    await writeChunk(this.partPath, chunk);
  }
}

async function streamUrlToDesktop(
  ctx: DesktopJob,
  url: string,
  options?: InvokeOptions,
): Promise<string | null> {
  const jobId = ctx.jobId;
  const controller = new AbortController();
  setDownloadCancelHandler(jobId, () => controller.abort());
  setDownloadStatus(jobId, 'downloading');
  try {
    const res = await fetch(url, {
      ...(options?.headers ? { headers: options.headers } : {}),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Could not fetch the file (HTTP ${res.status}).`);
    const headerLength = Number(res.headers.get('content-length') || 0);
    const total = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : 0;
    if (total > 0) setDownloadTotal(jobId, total);
    updateDownloadProgress(jobId, 0, total);

    let received = 0;
    const body = res.body;
    if (!body || typeof body.getReader !== 'function') {
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (isDownloadCancelled(jobId)) throw cancelledError();
      received = bytes.length;
      setDownloadStatus(jobId, 'saving');
      updateDownloadProgress(jobId, received, total || received);
      await forEachSerial(chunkOffsets(bytes.length, CHUNK_SIZE), async offset => {
        if (isDownloadCancelled(jobId)) throw cancelledError();
        await writeChunk(ctx.partPath, bytes.subarray(offset, offset + CHUNK_SIZE));
      });
    } else {
      const reader = body.getReader();
      const writer = new ChunkBuffer(ctx.partPath);
      for (;;) {
        if (isDownloadCancelled(jobId)) {
          // oxlint-disable-next-line no-await-in-loop -- Cancel stream immediately before exiting loop.
          try { await reader.cancel(); } catch { /* ignore */ }
          throw cancelledError();
        }
        // oxlint-disable-next-line no-await-in-loop -- ReadableStream chunks must be read sequentially.
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || !value.length) continue;
        received += value.length;
        // Reflect network progress immediately; the chunk is written below.
        updateDownloadProgress(jobId, received, total);
        // oxlint-disable-next-line no-await-in-loop -- Streamed download chunks must be written in order.
        await writer.push(value);
      }
      if (isDownloadCancelled(jobId)) throw cancelledError();
      setDownloadStatus(jobId, 'saving');
      await writer.flush();
    }
    if (isDownloadCancelled(jobId)) throw cancelledError();
    updateDownloadProgress(jobId, received, total || received);
    return await finishDesktopJob(ctx, received);
  } catch (e) {
    return await handleStreamFailure(ctx, e);
  }
}

async function streamBlobToDesktop(ctx: DesktopJob, blob: Blob): Promise<string | null> {
  const jobId = ctx.jobId;
  const total = blob.size;
  setDownloadCancelHandler(jobId, () => {});
  setDownloadStatus(jobId, 'saving');
  setDownloadTotal(jobId, total);
  updateDownloadProgress(jobId, 0, total);
  let received = 0;
  try {
    await forEachSerial(chunkOffsets(total, CHUNK_SIZE), async offset => {
      if (isDownloadCancelled(jobId)) throw cancelledError();
      const piece = blob.slice(offset, Math.min(offset + CHUNK_SIZE, total));
      const bytes = new Uint8Array(await piece.arrayBuffer());
      if (isDownloadCancelled(jobId)) throw cancelledError();
      await writeChunk(ctx.partPath, bytes);
      received += bytes.length;
      updateDownloadProgress(jobId, received, total);
    });
    if (isDownloadCancelled(jobId)) throw cancelledError();
    return await finishDesktopJob(ctx, received);
  } catch (e) {
    return await handleStreamFailure(ctx, e);
  }
}

/**
 * Save a Blob to disk. Returns the saved path (desktop), or null when the user
 * cancelled, the browser handled it, or the save failed (error shown in the
 * download progress card). Never throws.
 */
export async function saveBlobDownload(blob: Blob, fileName: string): Promise<string | null> {
  const name = (fileName || 'download').trim() || 'download';
  if (!isTauriDesktop()) {
    try {
      browserDownload(blob, name);
      toast.success(`Download started: ${name}`, 'Your browser decides the download folder.');
    } catch (e) {
      toast.error('Download failed', errorText(e));
    }
    return null;
  }
  try {
    const ctx = await startDesktopJob(name);
    if (!ctx) return null;
    return await streamBlobToDesktop(ctx, blob);
  } catch (e) {
    toast.error('Download failed', errorText(e));
    return null;
  }
}

/**
 * Pick the destination first, then produce the Blob. For API files prefer
 * `saveApiDownload` so the network transfer itself also reports progress.
 */
export async function saveBlobDownloadLazy(
  fileName: string,
  loadBlob: () => Blob | Promise<Blob>,
): Promise<string | null> {
  const name = (fileName || 'download').trim() || 'download';
  if (!isTauriDesktop()) {
    try {
      const blob = await loadBlob();
      browserDownload(blob, name);
      toast.success(`Download started: ${name}`, 'Your browser decides the download folder.');
    } catch (e) {
      toast.error('Download failed', errorText(e));
    }
    return null;
  }
  try {
    const ctx = await startDesktopJob(name);
    if (!ctx) return null;
    try {
      const blob = await loadBlob();
      return await streamBlobToDesktop(ctx, blob);
    } catch (e) {
      return await handleStreamFailure(ctx, e);
    }
  } catch (e) {
    toast.error('Download failed', errorText(e));
    return null;
  }
}

/** Pick the target first, then fetch a URL with streamed progress + cancel. */
export async function saveUrlDownload(
  url: string,
  fileName: string,
  options?: InvokeOptions,
): Promise<string | null> {
  const name = (fileName || 'download').trim() || 'download';
  if (!isTauriDesktop()) {
    try {
      const res = await fetch(url, options?.headers ? { headers: options.headers } : undefined);
      if (!res.ok) throw new Error(`Could not fetch the file (HTTP ${res.status}).`);
      browserDownload(await res.blob(), name);
      toast.success(`Download started: ${name}`, 'Your browser decides the download folder.');
    } catch (e) {
      toast.error('Download failed', errorText(e));
    }
    return null;
  }
  try {
    const ctx = await startDesktopJob(name);
    if (!ctx) return null;
    return await streamUrlToDesktop(ctx, url, options);
  } catch (e) {
    toast.error('Download failed', errorText(e));
    return null;
  }
}

/** Download an API path (auth token from localStorage) with full progress. */
export async function saveApiDownload(apiPath: string, fileName: string): Promise<string | null> {
  const token = (() => {
    try { return localStorage.getItem('vcore.accessToken'); } catch { return null; }
  })();
  return await saveUrlDownload(getApiBase() + apiPath, fileName, token
    ? { headers: { Authorization: 'Bearer ' + token } }
    : undefined);
}

/**
 * Click handler for `<a download>` anchors. In the desktop app the anchor's
 * default is intercepted so the file goes through the native picker/target
 * flow; in a plain browser it returns false and the anchor keeps its normal
 * behaviour.
 */
export function interceptDownloadClick(
  event: { preventDefault: () => void },
  url: string,
  fileName: string,
): boolean {
  if (!isTauriDesktop()) return false;
  event.preventDefault();
  void saveUrlDownload(url, fileName);
  return true;
}

/** Native folder picker for the Downloads setting; null on cancel. */
export async function pickDownloadDirectory(): Promise<string | null> {
  if (!isTauriDesktop()) return null;
  try {
    const picked = await window.__TAURI_INTERNALS__!.invoke<string | null>('pick_directory_dialog', {
      initialDir: getDownloadDir() || undefined,
    });
    return picked || null;
  } catch (e) {
    toast.error('Could not open the folder picker', errorText(e));
    return null;
  }
}

let defaultDirCache: string | undefined;

/** The OS Downloads folder the desktop shell uses when nothing is configured. */
export async function getDefaultDownloadDir(): Promise<string> {
  if (!isTauriDesktop()) return '';
  if (defaultDirCache !== undefined) return defaultDirCache;
  try {
    defaultDirCache = (await window.__TAURI_INTERNALS__!.invoke<string>('default_download_dir')) || '';
  } catch {
    defaultDirCache = '';
  }
  return defaultDirCache;
}
