import { useCallback, useEffect, useState } from 'react';
import {
  Download,
  File as FileIcon,
  FileText,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { getApiBase, req, vcoreApi } from '../lib/api';
import { saveUrlDownload } from '../lib/downloads';
import { useCommittedRef } from '../lib/use-committed-ref';

/** One shared room file (`channel_assets` row, op `asset`). */
export type RoomFile = {
  id: string;
  name: string;
  mime: string;
  size: number;
  sender: string;
  at: number;
};

export function assetAction<T>(address: string, body: Record<string, unknown>): Promise<T> {
  return req<T>('/api/channels/' + address + '/action', {
    method: 'POST',
    body: JSON.stringify({ op: 'asset', ...body }),
  });
}

function fmtSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** `channel_assets.touched` is a UNIX timestamp in SECONDS (server parity),
 *  while the media player stores milliseconds - accept both so a file never
 *  reads as 1970. */
function fmtDate(stamp: number): string {
  if (!Number.isFinite(stamp) || stamp <= 0) return '';
  const ms = stamp < 1e12 ? stamp * 1000 : stamp;
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleDateString([], { day: '2-digit', month: 'short', year: 'numeric' });
}

function FileKindIcon({ mime }: { mime: string }) {
  if (mime.startsWith('image/')) return <ImageIcon size={14} />;
  if (mime.startsWith('text/') || /(json|xml|csv|markdown|pdf|word|sheet)/i.test(mime)) return <FileText size={14} />;
  return <FileIcon size={14} />;
}

/**
 * The room's shared files (Cowork web floating workspace files, scoped to what
 * a room without a thread actually owns): the attachments people put in the
 * "chat to everyone" feed. Admin only - guests never see this panel.
 *
 * Everything rides the room asset pipeline (`channel_assets`, op `asset`), the
 * same host-stored, relay-friendly path team media and the music player use.
 */
export function RoomFiles({
  address,
  onClose,
  onCount,
}: {
  address: string;
  /** Close the overlay. */
  onClose: () => void;
  /** Optional: report how many files exist (the toolbar could badge it). */
  onCount?: (n: number) => void;
}) {
  const [files, setFiles] = useState<RoomFile[] | null>(null);
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [confirmRemove, setConfirmRemove] = useState<RoomFile | null>(null);

  const onCountRef = useCommittedRef(onCount);
  const load = useCallback(async () => {
    try {
      const res = await assetAction<{ files?: RoomFile[] }>(address, { cmd: 'list' });
      const list = res?.files ?? [];
      setError('');
      setFiles(list);
      onCountRef.current?.(list.length);
    } catch (e) {
      setError(String(e));
      setFiles([]);
    }
  }, [address, onCountRef]);

  useEffect(() => {
    const t = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(t);
  }, [load]);

  // One preview token per address: every file URL on the list shares it
  // (the media route streams without the auth header, like team files do).
  useEffect(() => {
    let live = true;
    void vcoreApi
      .getPreviewToken(address)
      .then((res) => {
        if (live && res?.token) setToken(res.token);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [address]);

  const mediaUrl = (id: string) =>
    token ? `${getApiBase()}/api/channels/media/${encodeURIComponent(token)}/asset/${encodeURIComponent(id)}` : '';

  async function download(f: RoomFile) {
    try {
      setError('');
      setBusy(f.id);
      const url = mediaUrl(f.id);
      if (!url) throw new Error('Files are still loading.');
      await saveUrlDownload(url, f.name);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy('');
    }
  }

  async function remove(f: RoomFile) {
    try {
      setError('');
      setBusy(f.id);
      await assetAction<{ ok: boolean }>(address, { cmd: 'delete', id: f.id });
      setFiles((prev) => (prev ?? []).filter((x) => x.id !== f.id));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="rs-roomfiles">
      <div className="rs-roomfiles-head">
        <strong>Room files</strong>
        <span className="rs-roomfiles-note">shared in this room</span>
        <span className="rs-grow" />
        <button type="button" title="Refresh" aria-label="Refresh room files" onClick={() => void load()}>
          <RefreshCw size={13} />
        </button>
        <button type="button" title="Close files" aria-label="Close files" onClick={onClose}>
          <X size={14} />
        </button>
      </div>
      <div className="rs-roomfiles-body">
        {files === null ? (
          <p className="rs-roomfiles-empty">Loading files…</p>
        ) : files.length === 0 ? (
          <p className="rs-roomfiles-empty">
            No files yet. Attach a file in the room chat and it lands here.
          </p>
        ) : (
          files.map((f) => {
            const isImage = f.mime.startsWith('image/');
            const url = isImage ? mediaUrl(f.id) : '';
            return (
              <div className="rs-roomfiles-row" key={f.id}>
                {url ? (
                  <a
                    className="rs-roomfiles-thumb"
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    title={`Open ${f.name}`}
                  >
                    <img src={url} alt={f.name} />
                  </a>
                ) : (
                  <span className="rs-roomfiles-icon" aria-hidden="true">
                    <FileKindIcon mime={f.mime} />
                  </span>
                )}
                <div className="rs-roomfiles-id">
                  <strong title={f.name}>{f.name}</strong>
                  <small>
                    {[f.sender, fmtSize(f.size), fmtDate(f.at)].filter(Boolean).join(' · ')}
                  </small>
                </div>
                <button
                  type="button"
                  title={`Download ${f.name}`}
                  aria-label={`Download ${f.name}`}
                  disabled={busy === f.id}
                  onClick={() => void download(f)}
                >
                  {busy === f.id ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                </button>
                <button
                  type="button"
                  className="danger"
                  title={`Delete ${f.name}`}
                  aria-label={`Delete ${f.name}`}
                  disabled={busy === f.id}
                  onClick={() => setConfirmRemove(f)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            );
          })
        )}
        {error && (
          <p role="alert" className="rs-roomfiles-error">
            {error}
          </p>
        )}
      </div>
      {confirmRemove && (
        <ConfirmDialog
          title="Delete file?"
          message={`"${confirmRemove.name}" is removed from this room's files. The message that shared it stays.`}
          confirmText="Delete"
          variant="danger"
          onYes={() => {
            const f = confirmRemove;
            setConfirmRemove(null);
            void remove(f);
          }}
          onNo={() => setConfirmRemove(null)}
        />
      )}
    </div>
  );
}
