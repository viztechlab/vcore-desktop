/**
 * Sync helper for per-device desktop preferences (download folder,
 * notification categories, email enabled flag).
 *
 * The WebView keeps using localStorage as a synchronous cache (existing code
 * reads it directly); the Rust server stores the same logical values in
 * `desktop_prefs` so the assistant's `vcore_settings` tool can read/edit them.
 * On boot we hydrate localStorage from `/api/desktop/prefs` (and upload any
 * pre-existing local values when the server has none yet). Live assistant
 * edits arrive over Socket.IO as `settings:changed` events and are applied
 * here, then announced to mounted components via `vcore:prefs-changed`.
 */
import { getApiBase } from './api';

export const RAW_DOWNLOAD_KEY = 'vcore.downloadDir';
export const RAW_DOWNLOAD_ASK_KEY = 'vcore.downloadAsk';
export const RAW_NOTIFICATIONS_KEY = 'vcore.notifications.v1';
export const RAW_MAIL_KEY = 'vcore.mail';

const timers = new Map<string, number>();

function setRaw(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage blocked */
  }
}

function removeRaw(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* storage blocked */
  }
}

function getRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function announce(): void {
  try {
    window.dispatchEvent(new CustomEvent('vcore:prefs-changed'));
  } catch {
    /* ignore */
  }
}

/** Apply one raw localStorage update pushed by the server. */
export function applyDesktopPrefEvent(ev: { key?: string; value?: string | null } | null | undefined): void {
  const key = ev?.key;
  if (!key) return;
  const value = ev?.value;
  if (value === null || value === undefined) {
    removeRaw(key);
  } else if (key === RAW_DOWNLOAD_KEY && value === '') {
    removeRaw(key);
  } else if (key === RAW_MAIL_KEY && value !== '1') {
    removeRaw(key);
  } else {
    setRaw(key, value);
  }
  announce();
}

export type DesktopPrefKey = 'downloadDir' | 'askDownloadLocation' | 'notifications' | 'mailEnabled';

export async function pushDesktopPref(key: DesktopPrefKey, value: unknown): Promise<void> {
  try {
    await fetch(`${getApiBase()}/api/desktop/prefs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, value }),
    });
  } catch {
    /* offline / embedded server still starting - localStorage keeps the value */
  }
}

/** Debounced push for inputs that fire on every keystroke. */
export function queueDesktopPref(key: DesktopPrefKey, value: unknown): void {
  const prior = timers.get(key);
  if (prior !== undefined) window.clearTimeout(prior);
  const timer = window.setTimeout(() => {
    timers.delete(key);
    void pushDesktopPref(key, value);
  }, 250);
  timers.set(key, timer);
}

export async function hydrateDesktopPrefs(): Promise<void> {
  try {
    const res = await fetch(`${getApiBase()}/api/desktop/prefs`);
    if (!res.ok) return;
    const data = await res.json() as {
      downloadDir?: string | null;
      askDownloadLocation?: boolean | null;
      notifications?: Record<string, boolean> | null;
      mailEnabled?: boolean | null;
    };
    if (typeof data.mailEnabled === 'boolean') {
      if (data.mailEnabled) setRaw(RAW_MAIL_KEY, '1');
      else removeRaw(RAW_MAIL_KEY);
    }
    if (typeof data.downloadDir === 'string') {
      if (data.downloadDir) setRaw(RAW_DOWNLOAD_KEY, data.downloadDir);
      else removeRaw(RAW_DOWNLOAD_KEY);
    } else {
      const local = getRaw(RAW_DOWNLOAD_KEY);
      if (local && local.trim()) void pushDesktopPref('downloadDir', local.trim());
    }
    if (typeof data.askDownloadLocation === 'boolean') {
      setRaw(RAW_DOWNLOAD_ASK_KEY, data.askDownloadLocation ? '1' : '0');
    } else {
      const local = getRaw(RAW_DOWNLOAD_ASK_KEY);
      if (local === '0' || local === '1') {
        void pushDesktopPref('askDownloadLocation', local === '1');
      }
    }
    if (data.notifications && typeof data.notifications === 'object') {
      setRaw(RAW_NOTIFICATIONS_KEY, JSON.stringify(data.notifications));
    } else {
      const local = getRaw(RAW_NOTIFICATIONS_KEY);
      if (local) {
        try {
          const parsed = JSON.parse(local);
          if (parsed && typeof parsed === 'object') void pushDesktopPref('notifications', parsed);
        } catch {
          /* ignore malformed legacy value */
        }
      }
    }
  } catch {
    /* server not up yet - keep local cache; bootstrap retries happen elsewhere */
  }
  announce();
}
