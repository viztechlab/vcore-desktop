import { useSyncExternalStore } from 'react';

/**
 * Per-reader wrap preferences for rendered markdown blocks (DPCORE VCORE
 * Cowork `markdown-block-prefs.ts` parity).
 *
 * One preference (`codeBlockLineWrap` / `tableCellWrap`, both default ON) that
 * every block follows, persisted per browser.
 */

const STORAGE_KEY = 'vcore.cowork.markdownBlocks';

export interface MarkdownBlockPrefs {
  /** Code blocks wrap long lines instead of scrolling horizontally. */
  codeBlockLineWrap: boolean;
  /** Table cells wrap (columns fit the width) instead of scrolling. */
  tableCellWrap: boolean;
}

const DEFAULTS: MarkdownBlockPrefs = { codeBlockLineWrap: true, tableCellWrap: true };

let state: MarkdownBlockPrefs = DEFAULTS;
let hydrated = false;
const listeners = new Set<() => void>();

function read(): MarkdownBlockPrefs {
  if (typeof window === 'undefined') return DEFAULTS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as Partial<MarkdownBlockPrefs>;
    return {
      codeBlockLineWrap:
        typeof parsed?.codeBlockLineWrap === 'boolean' ? parsed.codeBlockLineWrap : DEFAULTS.codeBlockLineWrap,
      tableCellWrap:
        typeof parsed?.tableCellWrap === 'boolean' ? parsed.tableCellWrap : DEFAULTS.tableCellWrap,
    };
  } catch {
    return DEFAULTS;
  }
}

function ensureHydrated(): void {
  if (hydrated || typeof window === 'undefined') return;
  hydrated = true;
  state = read();
}

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  ensureHydrated();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function persist(next: MarkdownBlockPrefs): void {
  state = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // A blocked storage must not break the toggle - the in-memory state is
    // what this session renders from.
  }
  emit();
}

export function toggleCodeBlockLineWrap(): void {
  ensureHydrated();
  persist({ ...state, codeBlockLineWrap: !state.codeBlockLineWrap });
}

export function toggleTableCellWrap(): void {
  ensureHydrated();
  persist({ ...state, tableCellWrap: !state.tableCellWrap });
}

/** Live preferences for one block. */
export function useMarkdownBlockPrefs(): MarkdownBlockPrefs {
  return useSyncExternalStore(
    subscribe,
    () => {
      ensureHydrated();
      return state;
    },
    () => DEFAULTS
  );
}
