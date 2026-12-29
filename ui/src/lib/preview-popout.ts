import { isTauriDesktop } from './tauri';

export type PreviewTargetData =
  | { kind: 'file'; path: string; line?: number; highlight?: string; caseSensitive?: boolean; nonce?: number }
  | { kind: 'diff'; path: string; staged: boolean }
  | { kind: 'commit-diff'; hash: string; path: string }
  | { kind: 'tool-diff'; id: string; path: string; patch: string };

export type PreviewPopoutPayload = {
  threadId: string;
  target: PreviewTargetData;
};

declare global {
  interface Window {
    __VCORE_PREVIEW_POPOUT__?: PreviewPopoutPayload;
    __vcorePreviewPopoutSet?: (payload: PreviewPopoutPayload) => void;
  }
}

function targetKey(threadId: string, target: PreviewTargetData): string {
  return JSON.stringify([
    threadId,
    target.kind,
    target.path,
    target.kind === 'diff' ? target.staged : '',
    target.kind === 'commit-diff' ? target.hash : '',
    target.kind === 'tool-diff' ? target.id : '',
  ]);
}

/**
 * Opens the preview in its own native window (Tauri) or browser popup (web dev),
 * reusing an existing window for the same thread + target and refreshing its content.
 */
export async function openPreviewPopout(threadId: string, target: PreviewTargetData): Promise<void> {
  const payload: PreviewPopoutPayload = { threadId, target };
  if (isTauriDesktop()) {
    const key = targetKey(threadId, target);
    const name = target.path.split('/').pop() || 'Preview';
    const title = `${name} - VCORE Cowork`;
    await window.__TAURI_INTERNALS__!.invoke('preview_window_open', { key, title, payload });
    return;
  }

  const id = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  localStorage.setItem(`vcore.previewPopout.${id}`, JSON.stringify(payload));
  const url = new URL(window.location.href);
  url.searchParams.set('previewPopout', id);
  window.open(url.toString(), '_blank', 'width=1080,height=780,popup=yes,resizable=yes');
}

export function readBrowserPopoutPayload(): PreviewPopoutPayload | null {
  try {
    const id = new URLSearchParams(window.location.search).get('previewPopout');
    if (!id) return null;
    const raw = localStorage.getItem(`vcore.previewPopout.${id}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PreviewPopoutPayload;
    return parsed && parsed.threadId && parsed.target ? parsed : null;
  } catch {
    return null;
  }
}
