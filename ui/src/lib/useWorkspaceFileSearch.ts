import { sortedCopy } from './array-order';
import { useEffect, useRef, useState } from 'react';
import { FsEntryDto, vcoreApi } from './api';

export interface WorkspaceFileHit {
  /** Basename, e.g. "report.docx". */
  name: string;
  /** Workspace-relative path, e.g. "docs/report.docx". */
  path: string;
  isDir: boolean;
}

export const FILE_MENTION_LIMIT = 8;
const MAX_DIRS = 60;
const MAX_ENTRIES = 600;
const DEBOUNCE_MS = 100;

/**
 * Workspace file/folder search for the composer `!` file reference (DPCORE
 * `useWorkspaceFileSearch` parity). Walks the thread workspace lazily via the
 * fs tree endpoint, caching every listed directory so consecutive keystrokes
 * stay cheap. Empty query lists root entries up front (browse mode); a query
 * matches name or path, case-insensitive, capped at `limit`.
 */
export function useWorkspaceFileSearch(
  threadId: string | null | undefined,
  query: string,
  enabled: boolean,
  limit = FILE_MENTION_LIMIT,
) {
  const [hits, setHits] = useState<WorkspaceFileHit[]>([]);
  const [loading, setLoading] = useState(false);
  const cacheRef = useRef<Map<string, FsEntryDto[]>>(new Map());
  const wasEnabledRef = useRef(false);

  const searchKey = `${threadId ?? ''}|${enabled ? 1 : 0}`;
  const [prevSearchKey, setPrevSearchKey] = useState(searchKey);
  if (prevSearchKey !== searchKey) {
    setPrevSearchKey(searchKey);
    setHits([]);
    if (!enabled || !threadId) setLoading(false);
  }

  // A different thread means a different workspace root: drop cached dirs.
  useEffect(() => {
    cacheRef.current = new Map();
  }, [threadId]);

  useEffect(() => {
    if (!enabled || !threadId) {
      wasEnabledRef.current = false;
      return;
    }
    // Every time the user opens `!` anew (false -> true), clear the directory
    // cache so newly created/uploaded/AI-written files (e.g. in My Space) appear immediately.
    if (!wasEnabledRef.current) {
      cacheRef.current = new Map();
      wasEnabledRef.current = true;
    }
    let cancelled = false;
    const needle = query.trim().toLowerCase();
    const loadingTimer = window.setTimeout(() => { if (!cancelled) setLoading(true); }, 0);

    const listDir = async (dir: string): Promise<FsEntryDto[]> => {
      const cache = cacheRef.current;
      const cached = cache.get(dir);
      if (cached) return cached;
      try {
        const res = await vcoreApi.fsTree(threadId, dir);
        const entries = sortedCopy((res?.entries ?? []), (a, b) => {
          if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
        cache.set(dir, entries);
        return entries;
      } catch {
        return [];
      }
    };

    const timer = window.setTimeout(() => {
      void (async () => {
        const results: WorkspaceFileHit[] = [];
        const queue: string[] = [''];
        const visited = new Set<string>();
        let dirsScanned = 0;
        let entriesSeen = 0;

        while (
          queue.length > 0 &&
          dirsScanned < MAX_DIRS &&
          entriesSeen < MAX_ENTRIES &&
          results.length < limit
        ) {
          if (cancelled) return;
          const dir = queue.shift() as string;
          if (visited.has(dir)) continue;
          visited.add(dir);
          dirsScanned += 1;

          // oxlint-disable-next-line no-await-in-loop -- Bounded BFS crawl stops as soon as result/entry caps are reached.
          const entries = await listDir(dir);
          if (cancelled) return;
          for (const e of entries) {
            if (cancelled) return;
            entriesSeen += 1;
            const rel = dir ? `${dir}/${e.name}` : e.name;
            const match =
              !needle ||
              e.name.toLowerCase().includes(needle) ||
              rel.toLowerCase().includes(needle);
            if (match) {
              results.push({ name: e.name, path: rel, isDir: e.isDir });
              if (results.length >= limit) break;
            }
            if (e.isDir) queue.push(rel);
          }
        }

        if (cancelled) return;
        if (!needle) results.sort((a, b) => a.path.localeCompare(b.path));
        setHits(results.slice(0, limit));
        setLoading(false);
      })();
    }, DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(loadingTimer);
      window.clearTimeout(timer);
    };
  }, [threadId, query, enabled, limit]);

  return { hits, loading };
}
