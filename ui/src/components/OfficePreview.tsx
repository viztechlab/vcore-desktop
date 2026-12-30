import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Download, Loader2, Pencil, Save, X } from 'lucide-react';
import { api, uploadFile } from './explorer-support';
import { isTauriDesktop } from '../lib/tauri';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { ConfirmDialog } from './ConfirmDialog';

type OfficeProgressState = {
  stage: string;
  percent: number | null;
  message: string;
};

const Reader = lazy(() => import('./OfficeReader'));
let installation: Promise<string> | undefined;
let lookup: Promise<string | null> | undefined;
let editorUrl = '';
const listeners = new Set<() => void>();
function update(url?: string | null) {
  if (url) editorUrl = url;
  listeners.forEach((notify) => notify());
}

function useOffice() {
  const [origin, setOrigin] = useState(editorUrl);
  const [busy, setBusy] = useState(Boolean(installation));
  useEffect(() => {
    const sync = () => {
      setOrigin(editorUrl);
      setBusy(Boolean(installation));
    };
    listeners.add(sync);
    sync();
    if (isTauriDesktop() && !lookup && !editorUrl) {
      lookup = window.__TAURI_INTERNALS__!.invoke<string | null>('office_editor_url');
      lookup.then(update).catch(() => {
        lookup = undefined;
      });
    }
    return () => {
      listeners.delete(sync);
    };
  }, []);
  return { origin, busy };
}

export function SetupOffice({ compact = false }: { compact?: boolean }) {
  const { origin, busy } = useOffice();
  const [ask, setAsk] = useState(false);
  const [showProgress, setShowProgress] = useState(false);
  const [progress, setProgress] = useState<OfficeProgressState | null>(null);
  const [error, setError] = useState('');
  const progressBackdrop = useBackdropDismiss(() => setShowProgress(false));

  useEffect(() => {
    if (!busy || !isTauriDesktop()) return;
    let active = true;
    const poll = () => {
      window.__TAURI_INTERNALS__!
        .invoke<OfficeProgressState>('office_setup_progress')
        .then((p) => {
          if (active && p) setProgress(p);
        })
        .catch(() => {});
    };
    poll();
    const timer = window.setInterval(poll, 350);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [busy]);

  useEffect(() => {
    if (!showProgress) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowProgress(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showProgress]);

  if (origin) return null;
  function setup() {
    setAsk(false);
    if (installation || !isTauriDesktop()) return;
    setError('');
    setProgress({ stage: 'preparing', percent: 3, message: 'Preparing Office editor setup...' });
    setShowProgress(true);
    installation = window.__TAURI_INTERNALS__!.invoke<string>('setup_office');
    update();
    installation
      .then((url) => {
        setShowProgress(false);
        update(url);
      })
      .catch((e) => {
        setShowProgress(false);
        setError(String(e));
      })
      .finally(() => {
        installation = undefined;
        update();
      });
  }
  const pctLabel =
    busy && progress?.percent !== null && progress?.percent !== undefined
      ? ` ${progress.percent}%`
      : '';
  return (
    <>
      <button
        className="preview-action"
        title={busy ? progress?.message || 'Setting up Office...' : 'Setup Office'}
        aria-label="Setup Office"
        onClick={() => (busy ? setShowProgress(true) : setAsk(true))}
      >
        {busy ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}{' '}
        {busy ? (compact ? `Office${pctLabel}` : `Setting up...${pctLabel}`) : compact ? 'Office' : 'Setup Office'}
      </button>
      {ask && (
        <ConfirmDialog
          title="Set up Office editing?"
          message={
            isTauriDesktop()
              ? 'Install ONLYOFFICE and its WASM converter once for this user (about 1 GB). Setup uses local assets when available or downloads them automatically. Editing supports DOCX, XLSX and PPTX.'
              : 'Open the desktop application to install the Office editor.'
          }
          confirmText={isTauriDesktop() ? 'Install' : 'OK'}
          onNo={() => setAsk(false)}
          onYes={setup}
        />
      )}
      {busy && showProgress && (
        <div
          className="fixed inset-0 z-[1100] flex items-center justify-center p-4"
          style={{ background: 'rgba(0, 0, 0, 0.56)', backdropFilter: 'blur(3px)' }}
          {...progressBackdrop}
        >
          <div
            className="w-full max-w-md rounded-xl border shadow-2xl overflow-hidden"
            style={{
              background: 'var(--bg-elevated)',
              borderColor: 'var(--border)',
              color: 'var(--text)',
            }}
          >
            <div
              className="px-4 py-3 border-b flex items-center justify-between gap-2"
              style={{ borderColor: 'var(--border-muted)' }}
            >
              <div className="flex items-center gap-2">
                <Loader2 size={15} className="animate-spin" style={{ color: 'var(--accent)' }} />
                <span className="font-semibold text-sm">Setting up Office Editor</span>
              </div>
              <button
                type="button"
                onClick={() => setShowProgress(false)}
                className="p-1 rounded-md hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-muted)' }}
                aria-label="Run in background"
              >
                <X size={15} />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div className="flex items-center justify-between gap-2" style={{ color: 'var(--text-muted)' }}>
                <span className="truncate">{progress?.message || 'Downloading ONLYOFFICE assets...'}</span>
                {progress?.percent !== null && progress?.percent !== undefined && (
                  <span className="font-mono tabular-nums shrink-0">{progress.percent}%</span>
                )}
              </div>
              <div className="h-1.5 w-full rounded-full overflow-hidden" style={{ background: 'var(--border)' }}>
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.max(4, progress?.percent ?? 12)}%`,
                    background: 'var(--accent)',
                  }}
                />
              </div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                One-time download (~1 GB for ONLYOFFICE + fonts + x2t WASM converter). You can keep working while it finishes in the background.
              </div>
            </div>
            <div
              className="px-4 py-2.5 border-t flex justify-end"
              style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
            >
              <button
                type="button"
                onClick={() => setShowProgress(false)}
                className="px-3 py-1.5 rounded-lg border text-xs font-medium hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)' }}
              >
                Run in Background
              </button>
            </div>
          </div>
        </div>
      )}
      {error && (
        <ConfirmDialog
          title="Office setup failed"
          message={error}
          confirmText="Retry"
          onYes={setup}
          onNo={() => setError('')}
        />
      )}
    </>
  );
}

export function OfficePreview({
  base,
  path,
  dirty,
  onDirty,
  readOnly = false,
}: {
  base: string;
  path: string;
  dirty: boolean;
  onDirty: (value: boolean) => void;
  readOnly?: boolean;
}) {
  const { origin, busy } = useOffice();
  const [theme] = useState(() => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'));
  const [edit, setEdit] = useState(false);
  const [error, setError] = useState('');
  const [file, setFile] = useState<File>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const channel = useRef<MessagePort | null>(null);
  const baseline = useRef<Blob | null>(null);
  const revision = useRef(0);
  const savingAt = useRef(0);
  const name = path.split('/').pop()!;
  const params = '?path=' + encodeURIComponent(path);
  const url = base + '/download' + params;
  const editable = /\.(docx|xlsx|pptx)$/i.test(name);
  useEffect(() => {
    let active = true;
    api
      .getBlob(url)
      .then((blob) => {
        if (active) {
          baseline.current = blob;
          setFile(new File([blob], name));
        }
      })
      .catch((e) => active && setError(String(e)));
    return () => {
      active = false;
      channel.current?.close();
    };
  }, [url, name]);

  async function persist(buffer: Uint8Array) {
    try {
      if (!buffer.length || buffer[0] !== 80 || buffer[1] !== 75)
        throw Error('Invalid Office output. File was not overwritten.');
      const current = await api.getBlob(url);
      const original = baseline.current!;
      const previous = new Uint8Array(await original.arrayBuffer());
      const latest = new Uint8Array(await current.arrayBuffer());
      if (previous.length !== latest.length || previous.some((v, i) => latest[i] !== v))
        throw Error('File changed on disk. Download your edits from the editor before reloading.');
      const updated = new File([buffer as BlobPart], name);
      await uploadFile(base + '/upload' + params + '&mode=overwrite', updated, () => {});
      baseline.current = updated;
      if (revision.current === savingAt.current) {
        onDirty(false);
        setSaved(true);
      }
    } catch (e) {
      setError(String(e));
      onDirty(true);
    } finally {
      setSaving(false);
    }
  }
  function connect(frame: HTMLIFrameElement) {
    channel.current?.close();
    const { port1, port2 } = new MessageChannel();
    channel.current = port1;
    port1.addEventListener('message', ({ data }) => {
      switch (data.type) {
        case 'dirty':
          revision.current++;
          onDirty(true);
          setSaved(false);
          break;
        case 'saving':
          savingAt.current = revision.current;
          setSaving(true);
          setError('');
          break;
        case 'error':
          setSaving(false);
          setError(data.message);
          break;
        case 'bytes':
          void persist(data.buffer);
          break;
      }
    });
    port1.start();
    frame.contentWindow?.postMessage(file, origin, [port2]);
  }
  return (
    <>
      <div className="flex gap-2 items-center border-b px-3 py-2 text-xs">
        <span className="flex-1 text-[var(--text-muted)]">
          {edit
            ? saved
              ? 'Saved'
              : dirty
                ? 'Unsaved changes'
                : 'Office editor'
            : busy
              ? 'Setting up Office…'
              : origin
                ? 'Read only'
                : 'Read only · Set up Office to edit here'}
        </span>
        {readOnly ? null : !origin ? (
          <SetupOffice />
        ) : !edit ? (
          <button className="preview-action" disabled={!file} onClick={() => setEdit(true)}>
            <Pencil size={13} /> {editable ? 'Edit' : 'Open in Office'}
          </button>
        ) : (
          <>
            <button
              className="preview-action"
              disabled={dirty || saving}
              onClick={() => {
                channel.current?.close();
                setEdit(false);
                setFile(new File([baseline.current!], name));
              }}
            >
              View
            </button>
            {editable && (
              <button
                className="preview-action"
                disabled={saving}
                onClick={() => channel.current?.postMessage('save')}
              >
                <Save size={13} />
                {saving ? 'Saving…' : 'Save'}
              </button>
            )}
          </>
        )}
      </div>
      {error && (
        <div role="alert" className="text-xs text-[var(--error)] p-3 max-h-32 overflow-auto break-words">
          {error}
        </div>
      )}
      {!file ? (
        <p className="p-3 text-xs">{!error && 'Loading…'}</p>
      ) : edit ? (
        // oxlint-disable-next-line react/iframe-missing-sandbox -- Isolated loopback ONLYOFFICE editor needs full SDK/WASM execution.
        <iframe
          className="flex-1 w-full border-0"
          title={name}
          src={origin + '/#' + theme}
          onLoad={(e) => connect(e.currentTarget)}
        />
      ) : (
        <Suspense fallback={<p className="p-3 text-xs">Loading viewer…</p>}>
          <Reader file={file} />
        </Suspense>
      )}
    </>
  );
}
