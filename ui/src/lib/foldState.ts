/**
 * Persisted open/closed choice for collapsible rows (turn work folds and
 * their Activity groups).
 *
 * Every fold starts COLLAPSED; once the reader opens (or closes) one, that
 * choice is remembered in localStorage keyed by the row's stable id, so it
 * survives scrolling, switching chats and a full reload - the same choice is
 * still in place when the reader comes back to that turn.
 *
 * Reads stay in a module map (loaded lazily from localStorage) so a row can
 * read its state synchronously during the first render; writes update the map
 * and flush it back to localStorage.
 */

const MAX_ENTRIES = 1000;
const stores = new Map<string, Map<string, boolean>>();

function load(storageKey: string): Map<string, boolean> {
  const cached = stores.get(storageKey);
  if (cached) return cached;
  const map = new Map<string, boolean>();
  try {
    if (typeof window !== 'undefined') {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [id, open] of Object.entries(parsed)) {
            if (typeof open === 'boolean') map.set(id, open);
          }
        }
      }
    }
  } catch {
    // Corrupted JSON or storage disabled - start with every fold collapsed.
  }
  stores.set(storageKey, map);
  return map;
}

/** True only when the reader explicitly opened this row before. */
export function readFoldOpen(storageKey: string, id: string): boolean {
  return load(storageKey).get(id) === true;
}

/** The reader's stored choice for this row, or undefined when never toggled. */
export function readFoldChoice(storageKey: string, id: string): boolean | undefined {
  return load(storageKey).get(id);
}

/** Same as writeFoldOpen - named for callers that keep a tri-state choice. */
export function writeFoldChoice(storageKey: string, id: string, open: boolean): void {
  writeFoldOpen(storageKey, id, open);
}

/** Remember the reader's choice for this row (and flush it to localStorage). */
export function writeFoldOpen(storageKey: string, id: string, open: boolean): void {
  const map = load(storageKey);
  map.delete(id);
  map.set(id, open);
  while (map.size > MAX_ENTRIES) {
    const oldest = map.keys().next().value;
    if (typeof oldest !== 'string') break;
    map.delete(oldest);
  }
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(map)));
    }
  } catch {
    // Quota / private mode - the in-memory choice still lasts for the session.
  }
}

/**
 * Single boolean preferences (not per-row), e.g. the reader's LAST choice for
 * an Activity row ("open" / "closed"). Cached in a module map so every mounted
 * row reads the same value; stored in localStorage so it survives a reload.
 */
const flags = new Map<string, boolean>();

export function readFoldFlag(key: string, fallback: boolean): boolean {
  const cached = flags.get(key);
  if (cached !== undefined) return cached;
  let value = fallback;
  try {
    if (typeof window !== 'undefined') {
      const raw = window.localStorage.getItem(key);
      if (raw === 'true') value = true;
      else if (raw === 'false') value = false;
    }
  } catch {
    // Storage disabled - use the fallback.
  }
  flags.set(key, value);
  return value;
}

export function writeFoldFlag(key: string, value: boolean): void {
  flags.set(key, value);
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(key, value ? 'true' : 'false');
    }
  } catch {
    // Quota / private mode - the in-memory value still lasts for the session.
  }
}

/** localStorage keys (one per family of collapsible rows). */
export const FOLD_STATE_KEYS = {
  turnWork: 'vcore.foldState.turnWork',
  activityGroup: 'vcore.foldState.activityGroup',
  turnChanges: 'vcore.foldState.turnChanges',
  /** The reader's LAST Activity choice: is the newest (live) activity open? */
  latestActivity: 'vcore.foldState.latestActivity',
} as const;
