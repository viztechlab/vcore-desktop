import { req, vcoreApi } from './api';

/** Resolve a workspace file reference (bare basename, relative path) to its real path. */
export async function resolveWorkspaceFilePath(threadId: string, path: string): Promise<string> {
  const raw = (path ?? '').trim();
  if (!threadId || !raw) return raw;
  try {
    const res = await vcoreApi.fsResolve(threadId, raw);
    if (res?.resolved && res.path) return res.path;
  } catch {
    // Fall back to the supplied path; the caller's endpoint validates it again.
  }
  return raw;
}

async function localFileAction(
  threadId: string,
  path: string,
  action: 'open-external' | 'reveal',
): Promise<void> {
  const target = await resolveWorkspaceFilePath(threadId, path);
  await req(`/api/ai-cowork/threads/${encodeURIComponent(threadId)}/fm/${action}`, {
    method: 'POST',
    body: JSON.stringify({ path: target }),
  });
}

/** Open a local workspace file with the OS default application. */
export function openFileOnComputer(threadId: string, path: string): Promise<void> {
  return localFileAction(threadId, path, 'open-external');
}

/** Reveal a local workspace file in File Explorer / Finder. */
export function revealFileOnComputer(threadId: string, path: string): Promise<void> {
  return localFileAction(threadId, path, 'reveal');
}
