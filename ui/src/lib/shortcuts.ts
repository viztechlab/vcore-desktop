import { useEffect, useState } from 'react';

export type ShortcutActionId =
  // Navigation
  | 'openConversationPicker'
  | 'openFileSearch'
  | 'commandPalette'
  | 'newConversation'
  | 'goBack'
  | 'goForward'
  | 'openAutomations'
  | 'selectPrevConversation'
  | 'selectNextConversation'
  | 'prevSidePanelTab'
  | 'nextSidePanelTab'
  | 'openKeyboardShortcuts'
  | 'openSettings'
  | 'searchSettings'
  | 'searchWorkspace'
  // Conversation
  | 'focusComposer'
  | 'submitPromptAlt'
  | 'jumpPrevPrompt'
  | 'jumpNextPrompt'
  | 'cancelGeneration'
  | 'toggleModelSelector'
  | 'recordAudio'
  | 'voiceMode'
  | 'muteVoiceMic'
  | 'muteVoiceSpeaker'
  | 'findInConversation'
  | 'pinConversation'
  | 'archiveConversation'
  // Layout Controls
  | 'toggleSidebar'
  | 'toggleRightPanel'
  | 'toggleMaximizeSidePanel'
  | 'toggleOverviewPanel'
  | 'toggleTerminal'
  | 'newTerminalTab'
  | 'terminalAddToChat'
  | 'terminalSelectAll'
  // View & Zoom
  | 'zoomIn'
  | 'zoomOut'
  | 'resetZoom';

export type ShortcutGroup = 'Navigation' | 'Conversation' | 'Layout Controls' | 'View & Zoom';

export interface ShortcutDefinition {
  id: ShortcutActionId;
  group: ShortcutGroup;
  label: string;
  description: string;
  defaultBinding: string;
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  'Navigation',
  'Conversation',
  'Layout Controls',
  'View & Zoom',
];

export const SHORTCUT_DEFINITIONS: ShortcutDefinition[] = [
  // ── Navigation ─────────────────────────────────────────────────────────────
  {
    id: 'openConversationPicker',
    group: 'Navigation',
    label: 'Open Conversation Picker',
    description: 'Search and jump directly to any conversation.',
    defaultBinding: 'Ctrl+K',
  },
  {
    id: 'openFileSearch',
    group: 'Navigation',
    label: 'Open File Search',
    description: 'Search files and contents in the active workspace.',
    defaultBinding: 'Ctrl+P',
  },
  {
    id: 'commandPalette',
    group: 'Navigation',
    label: 'Open Command Palette',
    description: 'Search commands, models, panels, and conversations.',
    defaultBinding: 'Ctrl+Shift+P',
  },
  {
    id: 'newConversation',
    group: 'Navigation',
    label: 'New Conversation',
    description: 'Start a fresh conversation in the current workspace.',
    defaultBinding: 'Ctrl+N',
  },
  {
    id: 'goBack',
    group: 'Navigation',
    label: 'Go Back',
    description: 'Navigate to the previous conversation or view.',
    defaultBinding: 'Alt+ArrowLeft',
  },
  {
    id: 'goForward',
    group: 'Navigation',
    label: 'Go Forward',
    description: 'Navigate forward in conversation history.',
    defaultBinding: 'Alt+ArrowRight',
  },
  {
    id: 'openAutomations',
    group: 'Navigation',
    label: 'Automations',
    description: 'Open scheduled and event-driven Automations.',
    defaultBinding: 'Ctrl+Shift+A',
  },
  {
    id: 'selectPrevConversation',
    group: 'Navigation',
    label: 'Select Previous Conversation',
    description: 'Switch to the conversation above the active one in the sidebar.',
    defaultBinding: 'Alt+ArrowUp',
  },
  {
    id: 'selectNextConversation',
    group: 'Navigation',
    label: 'Select Next Conversation',
    description: 'Switch to the conversation below the active one in the sidebar.',
    defaultBinding: 'Alt+ArrowDown',
  },
  {
    id: 'prevSidePanelTab',
    group: 'Navigation',
    label: 'Previous Side Panel Tab',
    description: 'Switch to the previous tab in the right context panel.',
    defaultBinding: 'Ctrl+Alt+[',
  },
  {
    id: 'nextSidePanelTab',
    group: 'Navigation',
    label: 'Next Side Panel Tab',
    description: 'Switch to the next tab in the right context panel.',
    defaultBinding: 'Ctrl+Alt+]',
  },
  {
    id: 'openKeyboardShortcuts',
    group: 'Navigation',
    label: 'Open Keyboard Shortcuts',
    description: 'Open Settings directly to Keyboard Shortcuts.',
    defaultBinding: 'Ctrl+Shift+K',
  },
  {
    id: 'openSettings',
    group: 'Navigation',
    label: 'Open Settings',
    description: 'Toggle the Settings panel.',
    defaultBinding: 'Ctrl+,',
  },
  {
    id: 'searchSettings',
    group: 'Navigation',
    label: 'Search Settings',
    description: 'Open Settings and focus the Settings search box.',
    defaultBinding: 'Ctrl+Shift+,',
  },
  {
    id: 'searchWorkspace',
    group: 'Navigation',
    label: 'Search Workspace Files',
    description: 'Open full-text search across the active workspace.',
    defaultBinding: 'Ctrl+Shift+F',
  },

  // ── Conversation ───────────────────────────────────────────────────────────
  {
    id: 'focusComposer',
    group: 'Conversation',
    label: 'Focus Input',
    description: 'Jump straight to the chat composer.',
    defaultBinding: 'Ctrl+L',
  },
  {
    id: 'submitPromptAlt',
    group: 'Conversation',
    label: 'Submit Prompt (Alternate to Enter)',
    description: 'Adds a second keyboard shortcut to send the active prompt.',
    defaultBinding: 'Ctrl+Enter',
  },
  {
    id: 'jumpPrevPrompt',
    group: 'Conversation',
    label: 'Jump to Previous Prompt',
    description: 'Scroll up to the previous user message in this conversation.',
    defaultBinding: 'Alt+PageUp',
  },
  {
    id: 'jumpNextPrompt',
    group: 'Conversation',
    label: 'Jump to Next Prompt',
    description: 'Scroll down to the next user message in this conversation.',
    defaultBinding: 'Alt+PageDown',
  },
  {
    id: 'cancelGeneration',
    group: 'Conversation',
    label: 'Cancel Generation',
    description: 'Stop the assistant while it is streaming a response.',
    defaultBinding: 'Ctrl+Shift+X',
  },
  {
    id: 'toggleModelSelector',
    group: 'Conversation',
    label: 'Toggle Model Selector',
    description: 'Open the AI model picker for the active conversation.',
    defaultBinding: 'Ctrl+/',
  },
  {
    id: 'recordAudio',
    group: 'Conversation',
    label: 'Toggle Voice Recording',
    description: 'Start or stop inline voice dictation in the composer.',
    defaultBinding: 'Alt+M',
  },
  {
    id: 'voiceMode',
    group: 'Conversation',
    label: 'Start Voice Mode',
    description: 'Launch live hands-free Voice Mode on the active chat.',
    defaultBinding: 'Alt+V',
  },
  {
    id: 'muteVoiceMic',
    group: 'Conversation',
    label: 'Mute Voice Mic',
    description: 'Mute or unmute the microphone while Voice Mode is open.',
    defaultBinding: 'Alt+Shift+M',
  },
  {
    id: 'muteVoiceSpeaker',
    group: 'Conversation',
    label: 'Mute Voice Speaker',
    description: 'Mute or unmute assistant voice playback in Voice Mode.',
    defaultBinding: 'Alt+Shift+S',
  },
  {
    id: 'findInConversation',
    group: 'Conversation',
    label: 'Find in Conversation',
    description: 'Search messages and Q&A turns in the current conversation.',
    defaultBinding: 'Ctrl+F',
  },
  {
    id: 'pinConversation',
    group: 'Conversation',
    label: 'Pin / Unpin Conversation',
    description: 'Pin or unpin the active conversation at the top of the sidebar.',
    defaultBinding: 'Alt+Shift+P',
  },
  {
    id: 'archiveConversation',
    group: 'Conversation',
    label: 'Archive This Conversation',
    description: 'Archive the active conversation out of the main sidebar list.',
    defaultBinding: 'Alt+Shift+A',
  },

  // ── Layout Controls ────────────────────────────────────────────────────────
  {
    id: 'toggleSidebar',
    group: 'Layout Controls',
    label: 'Toggle Sidebar',
    description: 'Show or collapse the left conversations sidebar.',
    defaultBinding: 'Ctrl+B',
  },
  {
    id: 'toggleRightPanel',
    group: 'Layout Controls',
    label: 'Toggle Side Panel',
    description: 'Show or hide the right Explorer / Git / Terminal / Browser panel.',
    defaultBinding: 'Ctrl+J',
  },
  {
    id: 'toggleMaximizeSidePanel',
    group: 'Layout Controls',
    label: 'Toggle Maximize Side Panel',
    description: 'Expand the right side panel to full width or restore it.',
    defaultBinding: 'Ctrl+Shift+J',
  },
  {
    id: 'toggleOverviewPanel',
    group: 'Layout Controls',
    label: 'Toggle Overview Panel',
    description: 'Open or close the Context overview panel for the active chat.',
    defaultBinding: 'Ctrl+Shift+O',
  },
  {
    id: 'toggleTerminal',
    group: 'Layout Controls',
    label: 'Toggle Terminal',
    description: 'Show or hide the integrated Terminal panel.',
    defaultBinding: 'Ctrl+`',
  },
  {
    id: 'newTerminalTab',
    group: 'Layout Controls',
    label: 'New Terminal Tab',
    description: 'Open a fresh terminal tab in the Terminal panel.',
    defaultBinding: 'Ctrl+Shift+`',
  },
  {
    id: 'terminalAddToChat',
    group: 'Layout Controls',
    label: 'Terminal: Add to Chat',
    description: 'Send the currently selected terminal output to the chat composer.',
    defaultBinding: 'Ctrl+Shift+L',
  },
  {
    id: 'terminalSelectAll',
    group: 'Layout Controls',
    label: 'Terminal: Select All',
    description: 'Select all buffer text in the active terminal session.',
    defaultBinding: 'Alt+Shift+L',
  },

  // ── View & Zoom ────────────────────────────────────────────────────────────
  {
    id: 'zoomIn',
    group: 'View & Zoom',
    label: 'Zoom In',
    description: 'Increase interface zoom level.',
    defaultBinding: 'Ctrl+=',
  },
  {
    id: 'zoomOut',
    group: 'View & Zoom',
    label: 'Zoom Out',
    description: 'Decrease interface zoom level.',
    defaultBinding: 'Ctrl+-',
  },
  {
    id: 'resetZoom',
    group: 'View & Zoom',
    label: 'Reset Zoom',
    description: 'Restore default 100% interface zoom.',
    defaultBinding: 'Ctrl+0',
  },
];

export type ShortcutMap = Record<ShortcutActionId, string>;

const STORAGE_KEY = 'vcore.shortcuts.v2';
const LEGACY_STORAGE_KEY = 'vcore.shortcuts.v1';
const EVENT_NAME = 'vcore:shortcuts-changed';

export function getDefaultShortcuts(): ShortcutMap {
  const out = {} as ShortcutMap;
  for (const def of SHORTCUT_DEFINITIONS) out[def.id] = def.defaultBinding;
  return out;
}

export function readShortcuts(): ShortcutMap {
  const defaults = getDefaultShortcuts();
  if (typeof window === 'undefined') return defaults;
  try {
    const raw =
      window.localStorage.getItem(STORAGE_KEY) ||
      window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return defaults;
    const isLegacy = !window.localStorage.getItem(STORAGE_KEY);
    const parsed = JSON.parse(raw) as Partial<Record<ShortcutActionId, string>>;
    if (!parsed || typeof parsed !== 'object') return defaults;
    for (const def of SHORTCUT_DEFINITIONS) {
      if (typeof parsed[def.id] === 'string') {
        // When migrating from v1, avoid colliding old default commandPalette (Ctrl+K) with openConversationPicker.
        if (isLegacy && def.id === 'commandPalette' && parsed[def.id] === 'Ctrl+K') {
          continue;
        }
        defaults[def.id] = parsed[def.id]!;
      }
    }
    return defaults;
  } catch {
    return defaults;
  }
}

export function writeShortcuts(next: ShortcutMap): ShortcutMap {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  try {
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: next }));
  } catch {
    // ignore
  }
  return next;
}

export function setShortcutBinding(id: ShortcutActionId, binding: string): ShortcutMap {
  const cur = readShortcuts();
  return writeShortcuts({ ...cur, [id]: binding });
}

export function resetAllShortcuts(): ShortcutMap {
  return writeShortcuts(getDefaultShortcuts());
}

export function useShortcuts(): ShortcutMap {
  const [map, setMap] = useState<ShortcutMap>(() => readShortcuts());
  useEffect(() => {
    const sync = () => setMap(readShortcuts());
    window.addEventListener(EVENT_NAME, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(EVENT_NAME, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return map;
}

const KEY_DISPLAY: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  Enter: '↵',
  ' ': 'Space',
  Escape: 'Esc',
  Backspace: '⌫',
};

const CODE_TO_BASE_KEY: Record<string, string> = {
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  BracketLeft: '[',
  BracketRight: ']',
  Minus: '-',
  Equal: '=',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
};

function canonicalEventKey(e: KeyboardEvent): string {
  if (e.code && CODE_TO_BASE_KEY[e.code]) {
    return CODE_TO_BASE_KEY[e.code];
  }
  if (e.key === '+') return '=';
  if (e.key === '~') return '`';
  if (e.key === '<') return ',';
  if (e.key === '>') return '.';
  if (e.key === '?') return '/';
  if (e.key === '{') return '[';
  if (e.key === '}') return ']';
  return e.key;
}

export function formatShortcutParts(binding: string): string[] {
  if (!binding.trim()) return [];
  return binding
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => KEY_DISPLAY[p] ?? (p.length === 1 ? p.toUpperCase() : p));
}

export function normalizeKeyEventToBinding(e: KeyboardEvent): string | null {
  const key = e.key;
  if (key === 'Control' || key === 'Shift' || key === 'Alt' || key === 'Meta') {
    return null;
  }
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');

  // Require at least one modifier for safety so plain typing never triggers global actions
  if (parts.length === 0) return null;

  let normKey = canonicalEventKey(e);
  if (normKey.length === 1) normKey = normKey.toUpperCase();
  parts.push(normKey);
  return parts.join('+');
}

export function matchesShortcut(e: KeyboardEvent, binding: string): boolean {
  const clean = binding.trim();
  if (!clean) return false;
  const parts = clean.split('+').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return false;

  let needCtrl = false;
  let needAlt = false;
  let needShift = false;
  let targetKey = '';

  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'ctrl' || lower === 'cmd' || lower === 'meta') needCtrl = true;
    else if (lower === 'alt' || lower === 'option') needAlt = true;
    else if (lower === 'shift') needShift = true;
    else targetKey = part;
  }

  if ((e.ctrlKey || e.metaKey) !== needCtrl) return false;
  if (e.altKey !== needAlt) return false;
  if (e.shiftKey !== needShift) return false;

  const evKey = canonicalEventKey(e);
  return evKey.toLowerCase() === targetKey.toLowerCase();
}
