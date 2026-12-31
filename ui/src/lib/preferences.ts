import { deleteWallpaper } from './wallpaper-store';
import { parseTheme, type CustomTheme } from './custom-theme';
import { useEffect, useState } from 'react';
import {
  readExecMode,
  readPermMode,
  readTheme,
  writeExecMode,
  writePermMode,
  writeTheme,
  type ExecMode,
  type PermMode,
} from './ui-state';

export type ThemeMode = 'dark' | 'light' | 'system';
export type ContrastMode = 'default' | 'strong';
export type UiFontId = 'inter' | 'system' | 'segoe' | 'mono';
export type CodeFontId = 'jetbrains' | 'cascadia' | 'fira' | 'consolas';
export type ChatWidthMode = 'default' | 'wider' | 'full';
export type FontSizeMode = 'compact' | 'default' | 'large';
export type ReduceMotionMode = 'system' | 'on' | 'off';
export type FollowUpBehavior = 'queue' | 'steer';
export type DiffLayoutMode = 'auto' | 'inline' | 'side-by-side';
export type ConversationStepsMode = 'default' | 'verbose';
export type TimeFormatMode = 'system' | '12h' | '24h';
export type SendShortcutMode = 'enter' | 'ctrl-enter';

export interface ThemePresetSpec {
  id: string;
  label: string;
  mode: 'dark' | 'light';
  bg: string;
  fg: string;
  accent: string;
}

export const DARK_THEME_PRESETS: ThemePresetSpec[] = [
  { id: 'default-dark', label: 'Default Dark', mode: 'dark', bg: '#131314', fg: '#e4e4e7', accent: '#e4e4e7' },
  { id: 'legacy-dark', label: 'Legacy Dark', mode: 'dark', bg: '#0f1117', fg: '#e5e7eb', accent: '#60a5fa' },
  { id: 'catppuccin', label: 'Catppuccin', mode: 'dark', bg: '#1e1e2e', fg: '#cdd6f4', accent: '#cba6f7' },
  { id: 'dracula', label: 'Dracula', mode: 'dark', bg: '#282a36', fg: '#f8f8f2', accent: '#bd93f9' },
  { id: 'everforest', label: 'Everforest', mode: 'dark', bg: '#272e33', fg: '#d3c6aa', accent: '#a7c080' },
  { id: 'gruvbox', label: 'Gruvbox Material', mode: 'dark', bg: '#1d2021', fg: '#d4be98', accent: '#e78a4e' },
  { id: 'monokai', label: 'Monokai', mode: 'dark', bg: '#272822', fg: '#f8f8f2', accent: '#a6e22e' },
  { id: 'nord', label: 'Nord', mode: 'dark', bg: '#2e3440', fg: '#eceff4', accent: '#88c0d0' },
  { id: 'one-dark', label: 'One Dark Pro', mode: 'dark', bg: '#21252b', fg: '#abb2bf', accent: '#61afef' },
  { id: 'tokyo-night', label: 'Tokyo Night', mode: 'dark', bg: '#1a1b26', fg: '#c0caf5', accent: '#7aa2f7' },
  { id: 'solarized-dark', label: 'Solarized Dark', mode: 'dark', bg: '#002b36', fg: '#93a1a1', accent: '#268bd2' },
  { id: 'vesper', label: 'Vesper', mode: 'dark', bg: '#101010', fg: '#ffffff', accent: '#ffc799' },
];

export const LIGHT_THEME_PRESETS: ThemePresetSpec[] = [
  { id: 'default-light', label: 'Default Light', mode: 'light', bg: '#ffffff', fg: '#18181b', accent: '#18181b' },
  { id: 'catppuccin-latte', label: 'Catppuccin Latte', mode: 'light', bg: '#eff1f5', fg: '#4c4f69', accent: '#8839ef' },
  { id: 'everforest-light', label: 'Everforest Light', mode: 'light', bg: '#fdf6e3', fg: '#5c6a72', accent: '#8da101' },
  { id: 'github-light', label: 'GitHub Light', mode: 'light', bg: '#ffffff', fg: '#1f2328', accent: '#0969da' },
  { id: 'gruvbox-light', label: 'Gruvbox Light', mode: 'light', bg: '#fbf1c7', fg: '#3c3836', accent: '#af3a03' },
  { id: 'nord-light', label: 'Nord Light', mode: 'light', bg: '#eceff4', fg: '#2e3440', accent: '#5e81ac' },
  { id: 'one-light', label: 'One Light', mode: 'light', bg: '#fafafa', fg: '#383a42', accent: '#4078f2' },
  { id: 'rose-pine-dawn', label: 'Rosé Pine Dawn', mode: 'light', bg: '#faf4ed', fg: '#575279', accent: '#907aa9' },
  { id: 'solarized-light', label: 'Solarized Light', mode: 'light', bg: '#fdf6e3', fg: '#657b83', accent: '#268bd2' },
];

export const UI_FONT_FAMILIES: Record<UiFontId, { label: string; stack: string }> = {
  inter: {
    label: 'Inter (Default)',
    stack: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
  },
  system: {
    label: 'System Sans',
    stack: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, system-ui, sans-serif',
  },
  segoe: {
    label: 'Segoe UI',
    stack: '"Segoe UI Variable", "Segoe UI", system-ui, sans-serif',
  },
  mono: {
    label: 'JetBrains Mono',
    stack: '"JetBrains Mono", "Cascadia Mono", Consolas, monospace',
  },
};

export const CODE_FONT_FAMILIES: Record<CodeFontId, { label: string; stack: string }> = {
  jetbrains: {
    label: 'JetBrains Mono',
    stack: '"JetBrains Mono", "Cascadia Mono", Consolas, monospace',
  },
  cascadia: {
    label: 'Cascadia Mono',
    stack: '"Cascadia Mono", "Cascadia Code", Consolas, monospace',
  },
  fira: {
    label: 'Fira Code',
    stack: '"Fira Code", "JetBrains Mono", Consolas, monospace',
  },
  consolas: {
    label: 'Consolas',
    stack: 'Consolas, "Courier New", monospace',
  },
};

export interface AppPreferences {
  savedThemes: CustomTheme[];
  darkCustom: CustomTheme | null;
  lightCustom: CustomTheme | null;
  themeMode: ThemeMode;
  contrast: ContrastMode;
  uiFont: UiFontId;
  codeFont: CodeFontId;
  fontSizePx: number;
  darkPreset: string;
  darkBg: string;
  darkFg: string;
  darkAccent: string;
  lightPreset: string;
  lightBg: string;
  lightFg: string;
  lightAccent: string;
  chatWidth: ChatWidthMode;
  fontSize: FontSizeMode;
  reduceMotion: ReduceMotionMode;
  conversationSteps: ConversationStepsMode;
  timeFormat: TimeFormatMode;
  sendShortcut: SendShortcutMode;
  defaultExecMode: ExecMode;
  defaultPermMode: PermMode;
  followUpBehavior: FollowUpBehavior;
  showThinkingBlocks: boolean;
  expandThinkingWhileStreaming: boolean;
  codeBlockWrap: boolean;
  composerSpellcheck: boolean;
  showHiddenFiles: boolean;
  diffLayout: DiffLayoutMode;
  sharedRightPanel: boolean;
}

const STORAGE_KEY = 'vcore.preferences.v1';
const EVENT_NAME = 'vcore:app-preferences-changed';

export const DEFAULT_PREFERENCES: AppPreferences = {
  savedThemes: [],
  darkCustom: null,
  lightCustom: null,
  themeMode: 'dark',
  contrast: 'default',
  uiFont: 'inter',
  codeFont: 'jetbrains',
  fontSizePx: 14,
  darkPreset: 'default-dark',
  darkBg: '',
  darkFg: '',
  darkAccent: '',
  lightPreset: 'default-light',
  lightBg: '',
  lightFg: '',
  lightAccent: '',
  chatWidth: 'default',
  fontSize: 'default',
  reduceMotion: 'system',
  conversationSteps: 'default',
  timeFormat: 'system',
  sendShortcut: 'enter',
  defaultExecMode: 'agent',
  defaultPermMode: 'auto',
  followUpBehavior: 'queue',
  showThinkingBlocks: true,
  expandThinkingWhileStreaming: false,
  codeBlockWrap: false,
  composerSpellcheck: true,
  showHiddenFiles: false,
  diffLayout: 'auto',
  sharedRightPanel: false,
};

export function resolveEffectiveTheme(mode: ThemeMode): 'dark' | 'light' {
  if (mode === 'light') return 'light';
  if (mode === 'dark') return 'dark';
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
}

export function findPreset(mode: 'dark' | 'light', id: string): ThemePresetSpec {
  const list = mode === 'dark' ? DARK_THEME_PRESETS : LIGHT_THEME_PRESETS;
  return list.find((p) => p.id === id) || list[0];
}

function normalizeHex(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toLowerCase() : '';
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[clampByte(r), clampByte(g), clampByte(b)].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

function mixHex(a: string, b: string, weightB: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  const w = Math.max(0, Math.min(1, weightB));
  return rgbToHex(ar + (br - ar) * w, ag + (bg - ag) * w, ab + (bb - ab) * w);
}

function contrastFgFor(bgHex: string): string {
  const [r, g, b] = hexToRgb(bgHex);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.58 ? '#111214' : '#ffffff';
}

function rgbaHex(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

const MANAGED_THEME_VARS = [
  '--bg',
  '--bg-sidebar',
  '--bg-subtle',
  '--bg-elevated',
  '--bg-popover',
  '--bg-hover',
  '--bg-active',
  '--bg-user-msg',
  '--bg-code',
  '--input-bg',
  '--input-bg-hover',
  '--input-border',
  '--input-border-hover',
  '--input-border-focus',
  '--input-placeholder',
  '--text',
  '--text-muted',
  '--text-dim',
  '--accent',
  '--accent-hover',
  '--accent-soft',
  '--accent-fg',
  '--brand',
  '--brand-hover',
  '--brand-text',
  '--brand-soft',
  '--brand-border',
  '--border-muted',
  '--border',
  '--border-strong',
  '--border-hover',
  '--btn-primary-bg',
  '--btn-primary-hover',
  '--btn-primary-fg',
] as const;

export function readPreferences(): AppPreferences {
  const base: AppPreferences = {
    ...DEFAULT_PREFERENCES,
    themeMode: readTheme(),
    defaultExecMode: readExecMode(),
    defaultPermMode: readPermMode(),
  };
  if (typeof window === 'undefined') return base;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<AppPreferences>;
    if (!parsed || typeof parsed !== 'object') return base;
    const fontSize: FontSizeMode =
      parsed.fontSize === 'compact' || parsed.fontSize === 'default' || parsed.fontSize === 'large'
        ? parsed.fontSize
        : base.fontSize;
    const fallbackPx = fontSize === 'compact' ? 13 : fontSize === 'large' ? 15 : 14;
    const fontSizePx =
      typeof parsed.fontSizePx === 'number' && parsed.fontSizePx >= 12 && parsed.fontSizePx <= 16
        ? Math.round(parsed.fontSizePx)
        : fallbackPx;

    return {
      themeMode:
        parsed.themeMode === 'dark' || parsed.themeMode === 'light' || parsed.themeMode === 'system'
          ? parsed.themeMode
          : base.themeMode,
      contrast: parsed.contrast === 'strong' ? 'strong' : 'default',
      uiFont:
        parsed.uiFont === 'inter' ||
        parsed.uiFont === 'system' ||
        parsed.uiFont === 'segoe' ||
        parsed.uiFont === 'mono'
          ? parsed.uiFont
          : base.uiFont,
      codeFont:
        parsed.codeFont === 'jetbrains' ||
        parsed.codeFont === 'cascadia' ||
        parsed.codeFont === 'fira' ||
        parsed.codeFont === 'consolas'
          ? parsed.codeFont
          : base.codeFont,
      fontSizePx,
      darkPreset:
        typeof parsed.darkPreset === 'string' && DARK_THEME_PRESETS.some((p) => p.id === parsed.darkPreset)
          ? parsed.darkPreset
          : base.darkPreset,
      savedThemes: Array.isArray(parsed.savedThemes)
        ? parsed.savedThemes.map(parseTheme).filter((t): t is CustomTheme => t !== null) : [],
      darkCustom: parseTheme(parsed.darkCustom),
      lightCustom: parseTheme(parsed.lightCustom),
      darkBg: normalizeHex(parsed.darkBg),
      darkFg: normalizeHex(parsed.darkFg),
      darkAccent: normalizeHex(parsed.darkAccent),
      lightPreset:
        typeof parsed.lightPreset === 'string' && LIGHT_THEME_PRESETS.some((p) => p.id === parsed.lightPreset)
          ? parsed.lightPreset
          : base.lightPreset,
      lightBg: normalizeHex(parsed.lightBg),
      lightFg: normalizeHex(parsed.lightFg),
      lightAccent: normalizeHex(parsed.lightAccent),
      chatWidth:
        parsed.chatWidth === 'default' || parsed.chatWidth === 'wider' || parsed.chatWidth === 'full'
          ? parsed.chatWidth
          : base.chatWidth,
      fontSize,
      reduceMotion:
        parsed.reduceMotion === 'system' || parsed.reduceMotion === 'on' || parsed.reduceMotion === 'off'
          ? parsed.reduceMotion
          : base.reduceMotion,
      conversationSteps: parsed.conversationSteps === 'verbose' ? 'verbose' : 'default',
      timeFormat:
        parsed.timeFormat === 'system' || parsed.timeFormat === '12h' || parsed.timeFormat === '24h'
          ? parsed.timeFormat
          : base.timeFormat,
      sendShortcut: parsed.sendShortcut === 'ctrl-enter' ? 'ctrl-enter' : 'enter',
      defaultExecMode:
        parsed.defaultExecMode === 'agent' || parsed.defaultExecMode === 'plan' || parsed.defaultExecMode === 'ask'
          ? parsed.defaultExecMode
          : base.defaultExecMode,
      defaultPermMode:
        parsed.defaultPermMode === 'auto' ||
        parsed.defaultPermMode === 'ask' ||
        parsed.defaultPermMode === 'allow' ||
        parsed.defaultPermMode === 'deny-readonly'
          ? parsed.defaultPermMode
          : base.defaultPermMode,
      followUpBehavior:
        parsed.followUpBehavior === 'queue' || parsed.followUpBehavior === 'steer'
          ? parsed.followUpBehavior
          : base.followUpBehavior,
      showThinkingBlocks:
        typeof parsed.showThinkingBlocks === 'boolean' ? parsed.showThinkingBlocks : base.showThinkingBlocks,
      expandThinkingWhileStreaming:
        typeof parsed.expandThinkingWhileStreaming === 'boolean'
          ? parsed.expandThinkingWhileStreaming
          : base.expandThinkingWhileStreaming,
      codeBlockWrap: typeof parsed.codeBlockWrap === 'boolean' ? parsed.codeBlockWrap : base.codeBlockWrap,
      composerSpellcheck:
        typeof parsed.composerSpellcheck === 'boolean' ? parsed.composerSpellcheck : base.composerSpellcheck,
      showHiddenFiles: typeof parsed.showHiddenFiles === 'boolean' ? parsed.showHiddenFiles : base.showHiddenFiles,
      diffLayout:
        parsed.diffLayout === 'auto' || parsed.diffLayout === 'inline' || parsed.diffLayout === 'side-by-side'
          ? parsed.diffLayout
          : base.diffLayout,
      sharedRightPanel:
        typeof parsed.sharedRightPanel === 'boolean' ? parsed.sharedRightPanel : base.sharedRightPanel,
    };
  } catch {
    return base;
  }
}

export function applyPreferencesToDocument(prefs: AppPreferences): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;

  const effectiveTheme = resolveEffectiveTheme(prefs.themeMode);
  root.setAttribute('data-theme', effectiveTheme === 'light' ? 'light' : '');
  root.setAttribute('data-contrast', prefs.contrast);

  // Fonts
  root.style.setProperty('--font-sans', UI_FONT_FAMILIES[prefs.uiFont]?.stack || UI_FONT_FAMILIES.inter.stack);
  root.style.setProperty('--font-mono', CODE_FONT_FAMILIES[prefs.codeFont]?.stack || CODE_FONT_FAMILIES.jetbrains.stack);

  // Apply theme preset & custom color overrides (or revert to CSS baseline when untouched Default + Default contrast)
  const isDark = effectiveTheme === 'dark';
  const preset = findPreset(effectiveTheme, isDark ? prefs.darkPreset : prefs.lightPreset);
  const customBg = isDark ? prefs.darkBg : prefs.lightBg;
  const customFg = isDark ? prefs.darkFg : prefs.lightFg;
  const customAccent = isDark ? prefs.darkAccent : prefs.lightAccent;
  const isVanillaDefault =
    preset.id === (isDark ? 'default-dark' : 'default-light') &&
    !customBg &&
    !customFg &&
    !customAccent &&
    prefs.contrast === 'default';

  if (isVanillaDefault) {
    for (const v of MANAGED_THEME_VARS) root.style.removeProperty(v);
  } else {
    const bg = customBg || preset.bg;
    const fg = customFg || preset.fg;
    const accent = customAccent || preset.accent;
    const strong = prefs.contrast === 'strong';

    const bgSidebar = isDark ? mixHex(bg, '#000000', 0.24) : mixHex(bg, fg, 0.035);
    const bgSubtle = isDark ? mixHex(bg, fg, strong ? 0.055 : 0.04) : mixHex(bg, fg, strong ? 0.055 : 0.04);
    const bgElevated = isDark ? mixHex(bg, fg, strong ? 0.095 : 0.075) : mixHex(bg, fg, strong ? 0.085 : 0.065);
    const bgPopover = isDark ? mixHex(bg, fg, strong ? 0.12 : 0.095) : mixHex(bg, '#ffffff', 0.65);
    const bgUserMsg = isDark ? mixHex(bg, fg, 0.07) : mixHex(bg, fg, 0.055);
    const bgCode = isDark ? mixHex(bg, '#000000', 0.2) : mixHex(bg, fg, 0.03);
    const inputBg = isDark ? mixHex(bg, '#000000', 0.08) : bg;
    const inputBgHover = isDark ? mixHex(bg, fg, 0.03) : bg;

    const textMuted = mixHex(fg, bg, strong ? 0.22 : 0.34);
    const textDim = mixHex(fg, bg, strong ? 0.42 : 0.54);
    const borderMuted = rgbaHex(fg, strong ? 0.14 : 0.08);
    const border = mixHex(bg, fg, strong ? 0.22 : 0.13);
    const borderStrong = mixHex(bg, fg, strong ? 0.34 : 0.22);
    const borderHover = mixHex(bg, fg, strong ? 0.48 : 0.34);
    const accentFg = contrastFgFor(accent);
    const accentHover = isDark ? mixHex(accent, '#ffffff', 0.16) : mixHex(accent, '#000000', 0.14);

    root.style.setProperty('--bg', bg);
    root.style.setProperty('--bg-sidebar', bgSidebar);
    root.style.setProperty('--bg-subtle', bgSubtle);
    root.style.setProperty('--bg-elevated', bgElevated);
    root.style.setProperty('--bg-popover', bgPopover);
    root.style.setProperty('--bg-hover', rgbaHex(fg, isDark ? 0.06 : 0.055));
    root.style.setProperty('--bg-active', rgbaHex(fg, isDark ? 0.11 : 0.095));
    root.style.setProperty('--bg-user-msg', bgUserMsg);
    root.style.setProperty('--bg-code', bgCode);
    root.style.setProperty('--input-bg', inputBg);
    root.style.setProperty('--input-bg-hover', inputBgHover);
    root.style.setProperty('--input-border', borderStrong);
    root.style.setProperty('--input-border-hover', borderHover);
    root.style.setProperty('--input-border-focus', accent);
    root.style.setProperty('--input-placeholder', textDim);
    root.style.setProperty('--text', fg);
    root.style.setProperty('--text-muted', textMuted);
    root.style.setProperty('--text-dim', textDim);
    root.style.setProperty('--accent', accent);
    root.style.setProperty('--accent-hover', accentHover);
    root.style.setProperty('--accent-soft', rgbaHex(accent, isDark ? 0.14 : 0.12));
    root.style.setProperty('--accent-fg', accentFg);
    root.style.setProperty('--brand', accent);
    root.style.setProperty('--brand-hover', accentHover);
    root.style.setProperty('--brand-text', accent);
    root.style.setProperty('--brand-soft', rgbaHex(accent, isDark ? 0.14 : 0.11));
    root.style.setProperty('--brand-border', rgbaHex(accent, isDark ? 0.34 : 0.28));
    root.style.setProperty('--border-muted', borderMuted);
    root.style.setProperty('--border', border);
    root.style.setProperty('--border-strong', borderStrong);
    root.style.setProperty('--border-hover', borderHover);
    root.style.setProperty('--btn-primary-bg', accent);
    root.style.setProperty('--btn-primary-hover', accentHover);
    root.style.setProperty('--btn-primary-fg', accentFg);
  }

  const custom = isDark ? prefs.darkCustom : prefs.lightCustom;
  if (custom?.sidebar) root.style.setProperty('--bg-sidebar', custom.sidebar);
  if (custom?.code) root.style.setProperty('--bg-code', custom.code);
  if (custom?.bubble) root.style.setProperty('--bg-user-msg', custom.bubble);
  if (custom?.glow) {
    root.style.setProperty('--chat-wallpaper', 'radial-gradient(ellipse at top right, ' + custom.glow + '30, transparent 58%), radial-gradient(ellipse at bottom left, ' + custom.glow + '16, transparent 45%)');
  } else {
    root.style.removeProperty('--chat-wallpaper');
  }

  const chatMaxWidth =
    prefs.chatWidth === 'full' ? '100%' : prefs.chatWidth === 'wider' ? '1080px' : '820px';
  root.style.setProperty('--vc-chat-max-w', chatMaxWidth);
  root.setAttribute('data-chat-width', prefs.chatWidth);

  const chatPx = Math.max(12, Math.min(16, prefs.fontSizePx || 14));
  const codePx = Math.max(11, chatPx - 1.5);
  root.style.setProperty('--vc-chat-font-size', `${chatPx}px`);
  root.style.setProperty('--vc-code-font-size', `${codePx}px`);
  root.setAttribute('data-font-size', prefs.fontSize);

  const prefersReduced =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const reduceOn = prefs.reduceMotion === 'on' || (prefs.reduceMotion === 'system' && prefersReduced);
  root.setAttribute('data-reduce-motion', reduceOn ? 'on' : 'off');

  root.setAttribute('data-code-wrap', prefs.codeBlockWrap ? 'on' : 'off');
}

function mediaIds(prefs: AppPreferences) {
  return new Set([...prefs.savedThemes, prefs.darkCustom, prefs.lightCustom].map(t => t?.assetId).filter(Boolean));
}

export function updatePreferences(patch: Partial<AppPreferences>, requireSave = false): AppPreferences {
  const previous = readPreferences();
  const next: AppPreferences = { ...previous, ...patch };
  if (patch.fontSizePx !== undefined && patch.fontSize === undefined) {
    next.fontSize = patch.fontSizePx <= 13 ? 'compact' : patch.fontSizePx >= 15 ? 'large' : 'default';
  } else if (patch.fontSize !== undefined && patch.fontSizePx === undefined) {
    next.fontSizePx = patch.fontSize === 'compact' ? 13 : patch.fontSize === 'large' ? 15 : 14;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    if (patch.savedThemes || 'darkCustom' in patch || 'lightCustom' in patch) {
      const keep = mediaIds(next);
      for (const id of mediaIds(previous)) {
        if (id && !keep.has(id)) void deleteWallpaper(id).catch(() => {});
      }
    }
  } catch (err) {
    if (requireSave) throw err;
  }
  if (patch.themeMode !== undefined) {
    writeTheme(resolveEffectiveTheme(next.themeMode));
  }
  if (patch.defaultExecMode !== undefined) {
    writeExecMode(next.defaultExecMode);
  }
  if (patch.defaultPermMode !== undefined) {
    writePermMode(next.defaultPermMode);
  }
  applyPreferencesToDocument(next);
  try {
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: next }));
  } catch {
    /* ignore */
  }
  return next;
}

export function resetPreferences(): AppPreferences {
  return updatePreferences({ ...DEFAULT_PREFERENCES });
}

export function usePreferences(): [AppPreferences, (patch: Partial<AppPreferences>) => void] {
  const [prefs, setPrefs] = useState<AppPreferences>(() => readPreferences());

  useEffect(() => {
    const sync = () => setPrefs(readPreferences());
    window.addEventListener(EVENT_NAME, sync);
    window.addEventListener('storage', sync);

    const mediaTheme = window.matchMedia?.('(prefers-color-scheme: light)');
    const mediaMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const onMedia = () => applyPreferencesToDocument(readPreferences());
    mediaTheme?.addEventListener?.('change', onMedia);
    mediaMotion?.addEventListener?.('change', onMedia);

    return () => {
      window.removeEventListener(EVENT_NAME, sync);
      window.removeEventListener('storage', sync);
      mediaTheme?.removeEventListener?.('change', onMedia);
      mediaMotion?.removeEventListener?.('change', onMedia);
    };
  }, []);

  return [
    prefs,
    (patch) => {
      setPrefs(updatePreferences(patch));
    },
  ];
}
