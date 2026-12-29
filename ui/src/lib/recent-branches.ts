/**
 * Recently checked-out branches, per workspace (Cowork web picker parity).
 * localStorage only: convenience for this browser, pruned at render time
 * against branches that still exist.
 */
const KEY = 'vcore:recent-git-branches:v1';
const LIMIT = 5;

type Entries = Record<string, string[]>;

function read(): Entries {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Entries = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(value)) continue;
      out[key] = value.filter((item): item is string => typeof item === 'string').slice(0, LIMIT);
    }
    return out;
  } catch {
    return {};
  }
}

export function getRecentBranches(workspaceKey: string): string[] {
  if (!workspaceKey) return [];
  return read()[workspaceKey] ?? [];
}

export function rememberRecentBranch(workspaceKey: string, branch: string): string[] {
  const name = branch.trim();
  if (!workspaceKey || !name) return [];
  const entries = read();
  entries[workspaceKey] = [name, ...(entries[workspaceKey] ?? []).filter((item) => item !== name)].slice(0, LIMIT);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(entries));
  } catch {
    /* convenience only */
  }
  return entries[workspaceKey]!;
}
