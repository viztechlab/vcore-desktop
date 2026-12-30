interface TauriInternals {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  metadata?: {
    currentWebview?: { label?: string };
    currentWindow?: { label?: string };
  };
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

export function isTauriDesktop(): boolean {
  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__?.invoke) return false;
  const label = window.__TAURI_INTERNALS__?.metadata?.currentWebview?.label;
  // Embedded child browser webviews (e.g. previewing localhost inside BrowserPanel)
  // must run as a regular browser client so they never hijack the host window's Tauri APIs.
  if (label && label !== 'main') return false;
  return true;
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!isTauriDesktop()) return null;
  return window.__TAURI_INTERNALS__!.invoke<T>(cmd, args);
}

export const perfNative = {
  hidden: () => tauriInvoke<boolean>('desktop_hidden'),
  target: (low: boolean, enabled: boolean) => tauriInvoke<void>('memory_target', {low,enabled}),
  report: () => tauriInvoke<{pid:number;kind:string;bytes:number|null}[]>('memory_report'),
};

export const nativeBrowser = {
  open: (tabId: string, url: string, rect: { x: number; y: number; width: number; height: number }) =>
    tauriInvoke<void>('native_browser_open', {
      tabId,
      url,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    }),
  navigate: (tabId: string, url: string) =>
    tauriInvoke<void>('native_browser_navigate', { tabId, url }),
  bounds: (
    tabId: string,
    rect: { x: number; y: number; width: number; height: number },
    visible: boolean,
  ) =>
    tauriInvoke<void>('native_browser_bounds', {
      tabId,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      visible,
    }),
  nav: (tabId: string, action: 'back' | 'forward' | 'reload' | 'stop' | 'hard-reload' | 'clear-cookies' | 'clear-cache') =>
    tauriInvoke<void>('native_browser_nav', { tabId, action }),
  info: (tabId: string) =>
    tauriInvoke<{ url: string } | null>('native_browser_info', { tabId }),
  zoom: (tabId: string, factor: number) =>
    tauriInvoke<void>('native_browser_zoom', { tabId, factor }),
  devtools: (tabId: string) =>
    tauriInvoke<void>('native_browser_devtools', { tabId }),
  openExternal: (url: string) =>
    tauriInvoke<void>('native_browser_open_external', { url }),
  eval: (tabId: string, script: string) =>
    tauriInvoke<void>('native_browser_eval', { tabId, script }),
  close: (tabId: string) => tauriInvoke<void>('native_browser_close', { tabId }),
};

export interface ProfileDto {
  id: string;
  name: string;
  slug: string;
  color: string;
  port: number;
  hostPort: number;
  pairingPort: number;
  dataDir: string;
  isDefault: boolean;
  isCurrent: boolean;
  running: boolean;
  createdAt: string;
}

export interface ProfilesSnapshot {
  currentProfileId: string;
  askOnStartup: boolean;
  shouldPromptOnStartup: boolean;
  profilesRootDir: string;
  profiles: ProfileDto[];
  createdId?: string;
  launched?: boolean;
}

export const profilesBridge = {
  list: () => tauriInvoke<ProfilesSnapshot>('profiles_list'),
  create: (args: { name: string; color?: string; copyBackends?: boolean; launchNow?: boolean }) =>
    tauriInvoke<ProfilesSnapshot>('profiles_create', args),
  update: (args: { id: string; name?: string; color?: string }) =>
    tauriInvoke<ProfilesSnapshot>('profiles_update', args),
  remove: (id: string) => tauriInvoke<ProfilesSnapshot>('profiles_delete', { id }),
  launch: (id: string) =>
    tauriInvoke<{ action: 'launched' | 'focused'; id: string; name: string }>('profiles_launch', { id }),
  openFolder: (id: string) => tauriInvoke<void>('profiles_open_folder', { id }),
  setAskOnStartup: (enabled: boolean) =>
    tauriInvoke<ProfilesSnapshot>('profiles_set_ask_on_startup', { enabled }),
  dismissStartupPrompt: () => tauriInvoke<boolean>('profiles_dismiss_startup_prompt'),
};

export const tauriBridge = {
  openArtifactFolder: (path: string) => tauriInvoke<void>('open_artifact_folder', { path }),
  getAppVersion: () => tauriInvoke<string>('get_app_version'),
  getInstallMode: () => tauriInvoke<'installer' | 'portable'>('get_install_mode'),
  checkForUpdates: (feedUrl?: string) =>
    tauriInvoke<{
      currentVersion: string;
      latestVersion: string;
      updateAvailable: boolean;
      installMode: 'installer' | 'portable';
      feedUrl: string;
      pubDate?: string | null;
      notes?: string | null;
      releaseUrl?: string | null;
      asset?: { url: string; sha256?: string | null; size?: number | null } | null;
    }>('check_for_updates', feedUrl ? { feedUrl } : undefined),
  installUpdate: (feedUrl?: string) =>
    tauriInvoke<{ ok: boolean; version: string; installMode: string; restarting: boolean }>(
      'install_update',
      feedUrl ? { feedUrl } : undefined,
    ),
  getUpdateProgress: () =>
    tauriInvoke<{
      stage: 'idle' | 'downloading' | 'verifying' | 'applying' | 'error';
      downloadedBytes: number;
      totalBytes?: number | null;
      percent?: number | null;
      message: string;
    }>('get_update_progress'),
  getLaunchAtLogin: () => tauriInvoke<boolean>('get_launch_at_login'),
  setLaunchAtLogin: (enabled: boolean) => tauriInvoke<boolean>('set_launch_at_login', { enabled }),
  getCloseToTray: () => tauriInvoke<boolean>('get_close_to_tray'),
  setCloseToTray: (enabled: boolean) => tauriInvoke<boolean>('set_close_to_tray', { enabled }),
  getKeepScreenActive: () => tauriInvoke<boolean>('get_keep_screen_active'),
  setKeepScreenActive: (enabled: boolean) => tauriInvoke<boolean>('set_keep_screen_active', { enabled }),
};

export const windowControls = {
  minimize: () => tauriInvoke<void>('window_minimize'),
  toggleMaximize: () => tauriInvoke<boolean>('window_toggle_maximize'),
  isMaximized: () => tauriInvoke<boolean>('window_is_maximized'),
  close: () => tauriInvoke<void>('window_close'),
  startDragging: () => tauriInvoke<void>('window_start_dragging'),
};
