/**
 * Persistent UI state helpers (mirrors DPCORE's `thread-storage.ts` and
 * `cowork:panel-rail:active-thread:<id>` / sidebar persistence).
 */

export type ViewMode = 'chat' | 'avatars' | 'studio' | 'settings';
export type StudioTab =
  | 'assistants'
  | 'skills'
  | 'mcp'
  | 'vault'
  | 'workflows'
  | 'scheduler'
  | 'artifacts'
  | 'channels'
  | 'rooms'
  | 'database';
export type RightTab = 'browser' | 'explorer' | 'search' | 'git' | 'terminal' | 'subagents' | 'context' | 'knowledge' | 'memory';
export type KnowledgeTab = 'plans' | 'todos' | 'notes';
export type ExecMode = 'agent' | 'plan' | 'ask';
export type PermMode = 'auto' | 'ask' | 'allow' | 'deny-readonly';

const KEYS = {
  lastThread: 'vcore.lastThread',
  viewMode: 'vcore.viewMode',
  studioTab: 'vcore.studioTab',
  lastNonRoomStudioTab: 'vcore.lastNonRoomStudioTab',
  settingsSection: 'vcore.settingsSection',
  theme: 'vcore.theme',
  sidebarOpen: 'vcore.sidebarOpen',
  sidebarWidth: 'vcore.sidebarWidth',
  rightOpen: 'vcore.rightOpen',
  rightExpanded: 'vcore.rightExpanded',
  rightWidth: 'vcore.rightWidth',
  previewWidth: 'vcore.previewWidth',
  rightTab: 'vcore.rightTab',
  knowledgeTab: 'vcore.knowledgeTab',
  selectedAssistant: 'vcore.selectedAssistant',
  execMode: 'vcore.execMode',
  permMode: 'vcore.permMode',
  sidebarCollapsed: 'vcore.sidebarCollapsed',
  threadPanelPrefix: 'vcore.panel.thread:',
  threadReadAt: 'vcore.threadReadAt',
  threadManualUnread: 'vcore.threadManualUnread',
} as const;

const VALID_VIEW_MODES: ReadonlySet<string> = new Set(['chat', 'avatars', 'studio', 'settings']);
const VALID_STUDIO_TABS: ReadonlySet<string> = new Set([
  'assistants',
  'skills',
  'mcp',
  'vault',
  'workflows',
  'scheduler',
  'artifacts',
  'channels',
  'rooms',
  'database',
]);
const VALID_RIGHT_TABS: ReadonlySet<string> = new Set(['browser', 'explorer', 'search', 'git', 'terminal', 'subagents', 'context', 'knowledge', 'memory']);
const VALID_KNOWLEDGE_TABS: ReadonlySet<string> = new Set(['plans', 'todos', 'notes']);
const VALID_EXEC_MODES: ReadonlySet<string> = new Set(['agent', 'plan', 'ask']);
const VALID_PERM_MODES: ReadonlySet<string> = new Set(['auto', 'ask', 'allow', 'deny-readonly']);

function readRaw(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeRaw(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* ignore storage blocked / quota errors */
  }
}

function removeRaw(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

function readBool(key: string, fallback: boolean): boolean {
  const raw = readRaw(key);
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  return fallback;
}

function writeBool(key: string, value: boolean): void {
  writeRaw(key, value ? '1' : '0');
}

function readClampedNumber(key: string, fallback: number, min: number, max: number): number {
  const raw = readRaw(key);
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function readLastThread(): string | null {
  return readRaw(KEYS.lastThread);
}

export function writeLastThread(id: string): void {
  writeRaw(KEYS.lastThread, id);
}

export function clearLastThread(): void {
  removeRaw(KEYS.lastThread);
}

export function readViewMode(): ViewMode {
  const raw = readRaw(KEYS.viewMode);
  return raw && VALID_VIEW_MODES.has(raw) ? (raw as ViewMode) : 'chat';
}

export function writeViewMode(mode: ViewMode): void {
  writeRaw(KEYS.viewMode, mode);
}

export function readStudioTab(): StudioTab {
  const raw = readRaw(KEYS.studioTab);
  return raw && VALID_STUDIO_TABS.has(raw) ? (raw as StudioTab) : 'assistants';
}

export function readLastNonRoomStudioTab(): StudioTab {
  const raw = readRaw(KEYS.lastNonRoomStudioTab);
  return raw && VALID_STUDIO_TABS.has(raw) && raw !== 'rooms' ? (raw as StudioTab) : 'assistants';
}

export function writeStudioTab(tab: StudioTab): void {
  writeRaw(KEYS.studioTab, tab);
  if (tab !== 'rooms') writeRaw(KEYS.lastNonRoomStudioTab, tab);
}

export function readSettingsSection(): string {
  return readRaw(KEYS.settingsSection) || 'backends';
}

export function writeSettingsSection(section: string): void {
  writeRaw(KEYS.settingsSection, section);
}

/**
 * The room the user was standing in last (the `Launch` that opened it).
 *
 * Persisted so the app comes back to THAT room on the next start instead of
 * the room list: viewMode 'studio' + this launch re-enters the same room.
 */
export type StoredRoomLaunch = {
  id?: string;
  general?: boolean;
  source?: string;
  name?: string;
  team?: boolean;
  via?: string;
};

export function readRoomLaunch(): StoredRoomLaunch | null {
  const raw = readRaw('vcore.roomLaunch');
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown> | null;
    if (!v || typeof v !== 'object') return null;
    if (v.general === true) return { general: true };
    if (typeof v.id === 'string' && v.id) {
      return {
        id: v.id,
        name: typeof v.name === 'string' ? v.name : undefined,
        team: v.team === true,
        via: typeof v.via === 'string' ? v.via : 'local',
        ...(typeof v.source === 'string' && v.source ? { source: v.source } : {}),
      };
    }
    if (typeof v.source === 'string' && v.source) {
      return {
        source: v.source,
        name: typeof v.name === 'string' ? v.name : undefined,
        team: v.team === true,
        via: typeof v.via === 'string' ? v.via : 'local',
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function writeRoomLaunch(launch: StoredRoomLaunch | null): void {
  if (!launch) {
    removeRaw('vcore.roomLaunch');
    return;
  }
  writeRaw('vcore.roomLaunch', JSON.stringify(launch));
}

/**
 * Room detail panel width (Cowork web `mc-visual.panel-width` parity: the
 * splitter drags between the same bounds; the default is a little wider than
 * the web's 400px because the desktop panel hosts the whole compact chat).
 */
export const ROOM_PANEL_MIN_WIDTH = 360;
export const ROOM_PANEL_DEFAULT_WIDTH = 440;
export const ROOM_PANEL_MAX_WIDTH = 720;

export function readRoomPanelWidth(): number {
  return readClampedNumber(
    'vcore.roomPanelWidth',
    ROOM_PANEL_DEFAULT_WIDTH,
    ROOM_PANEL_MIN_WIDTH,
    ROOM_PANEL_MAX_WIDTH,
  );
}

export function writeRoomPanelWidth(width: number): void {
  writeRaw('vcore.roomPanelWidth', String(Math.round(width)));
}

/**
 * Room scene follow camera (Cowork web `mc-visual.follow` parity): default ON.
 * A view preference - the Follow switch is the ONLY thing that flips it, so a
 * pan, a click on the floor or a focus change can never turn it off silently.
 */
export function readRoomFollow(): boolean {
  return readBool('vcore.roomFollow', true);
}

export function writeRoomFollow(on: boolean): void {
  writeBool('vcore.roomFollow', on);
}

/** Per-room Working Area view: saved so each room remembers floor + zoom/pan. */
export type RoomViewState = {
  floor: number;
  zoom: number;
  centerX: number;
  centerY: number;
};

export function readRoomView(roomId: string): RoomViewState | null {
  if (!roomId) return null;
  const raw = readRaw(`vcore.roomView.${roomId}`);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown> | null;
    if (!v || typeof v !== 'object') return null;
    const floor = Number(v.floor);
    const zoom = Number(v.zoom);
    const centerX = Number(v.centerX);
    const centerY = Number(v.centerY);
    if (![floor, zoom, centerX, centerY].every((n) => Number.isFinite(n))) return null;
    return {
      floor: Math.max(0, Math.floor(floor)),
      zoom: Math.max(0.2, Math.min(4, zoom)),
      centerX,
      centerY,
    };
  } catch {
    return null;
  }
}

export function writeRoomView(roomId: string, view: RoomViewState | null): void {
  if (!roomId) return;
  if (!view) {
    removeRaw(`vcore.roomView.${roomId}`);
    return;
  }
  writeRaw(`vcore.roomView.${roomId}`, JSON.stringify(view));
}

export function readTheme(): 'dark' | 'light' {
  const stored = readRaw(KEYS.theme);
  if (stored === 'light') return 'light';
  if (stored === 'dark') return 'dark';
  // Fresh installs default to System: follow the OS until the user picks one.
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
}

export function writeTheme(theme: 'dark' | 'light'): void {
  writeRaw(KEYS.theme, theme);
}

export function readSidebarOpen(): boolean {
  return readBool(KEYS.sidebarOpen, true);
}

export function writeSidebarOpen(open: boolean): void {
  writeBool(KEYS.sidebarOpen, open);
}

export function readSidebarWidth(): number {
  return readClampedNumber(KEYS.sidebarWidth, 244, 180, 480);
}

export function writeSidebarWidth(width: number): void {
  writeRaw(KEYS.sidebarWidth, String(Math.round(width)));
}

export function readRightOpen(): boolean {
  return readBool(KEYS.rightOpen, true);
}

export function writeRightOpen(open: boolean): void {
  writeBool(KEYS.rightOpen, open);
}

export function readRightExpanded(): boolean {
  return readBool(KEYS.rightExpanded, false);
}

export function writeRightExpanded(expanded: boolean): void {
  writeBool(KEYS.rightExpanded, expanded);
}

export function readRightWidth(): number {
  return readClampedNumber(KEYS.rightWidth, 370, 260, 720);
}

export function writeRightWidth(width: number): void {
  writeRaw(KEYS.rightWidth, String(Math.round(width)));
}

export function readPreviewWidth(): number {
  return readClampedNumber(KEYS.previewWidth, 420, 260, 1100);
}

export function writePreviewWidth(width: number): void {
  writeRaw(KEYS.previewWidth, String(Math.round(width)));
}

export function readRightTab(): RightTab {
  const raw = readRaw(KEYS.rightTab);
  return raw && VALID_RIGHT_TABS.has(raw) ? (raw as RightTab) : 'context';
}

export function writeRightTab(tab: RightTab): void {
  writeRaw(KEYS.rightTab, tab);
}

export function readKnowledgeTab(): KnowledgeTab {
  const raw = readRaw(KEYS.knowledgeTab);
  return raw && VALID_KNOWLEDGE_TABS.has(raw) ? (raw as KnowledgeTab) : 'plans';
}

export function writeKnowledgeTab(tab: KnowledgeTab): void {
  writeRaw(KEYS.knowledgeTab, tab);
}

export function readSelectedAssistant(): string {
  return readRaw(KEYS.selectedAssistant) || 'vcore-ai';
}

export function writeSelectedAssistant(code: string): void {
  if (code) writeRaw(KEYS.selectedAssistant, code);
}

export function readExecMode(): ExecMode {
  const raw = readRaw(KEYS.execMode);
  return raw && VALID_EXEC_MODES.has(raw) ? (raw as ExecMode) : 'agent';
}

export function writeExecMode(mode: ExecMode): void {
  writeRaw(KEYS.execMode, mode);
}

export function readPermMode(): PermMode {
  const raw = readRaw(KEYS.permMode);
  return raw && VALID_PERM_MODES.has(raw) ? (raw as PermMode) : 'ask';
}

export function writePermMode(mode: PermMode): void {
  writeRaw(KEYS.permMode, mode);
}

export interface ThreadPanelState {
  tab: RightTab;
  open: boolean;
}

export function readThreadPanel(threadId: string): ThreadPanelState | null {
  const raw = readRaw(`${KEYS.threadPanelPrefix}${threadId}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ThreadPanelState>;
    if (parsed && typeof parsed.tab === 'string' && VALID_RIGHT_TABS.has(parsed.tab)) {
      return {
        tab: parsed.tab as RightTab,
        open: typeof parsed.open === 'boolean' ? parsed.open : true,
      };
    }
  } catch {
    /* ignore malformed entry */
  }
  return null;
}

export function writeThreadPanel(threadId: string, state: ThreadPanelState): void {
  writeRaw(`${KEYS.threadPanelPrefix}${threadId}`, JSON.stringify(state));
}

export function clearThreadPanel(threadId: string): void {
  removeRaw(`${KEYS.threadPanelPrefix}${threadId}`);
}

export function readSidebarCollapsed(): Set<string> {
  const raw = readRaw(KEYS.sidebarCollapsed);
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((x): x is string => typeof x === 'string'));
    }
  } catch {
    /* ignore malformed entry */
  }
  return new Set();
}

export function writeSidebarCollapsed(sections: Set<string>): void {
  writeRaw(KEYS.sidebarCollapsed, JSON.stringify([...sections]));
}

/** Last-read timestamp per thread (ISO string keyed by thread id). */
export function readThreadReadAtMap(): Record<string, string> {
  const raw = readRaw(KEYS.threadReadAt);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' && value) out[id] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeThreadReadAtMap(map: Record<string, string>): void {
  const entries = Object.entries(map);
  const trimmed = entries.length > 600 ? Object.fromEntries(entries.slice(entries.length - 600)) : map;
  writeRaw(KEYS.threadReadAt, JSON.stringify(trimmed));
}

/** Threads explicitly marked unread by the user. */
export function readThreadManualUnreadIds(): string[] {
  const raw = readRaw(KEYS.threadManualUnread);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(-600);
  } catch {
    return [];
  }
}

export function writeThreadManualUnreadIds(ids: string[]): void {
  writeRaw(KEYS.threadManualUnread, JSON.stringify(ids.slice(-600)));
}
