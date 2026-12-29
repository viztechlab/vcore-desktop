import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Download, Loader2, Pencil, Save } from 'lucide-react';
import { api, uploadFile } from './explorer-support';
import { isTauriDesktop } from '../lib/tauri';
import { ConfirmDialog } from './ConfirmDialog';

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
  const [error, setError] = useState('');
  if (origin) return null;
  function setup() {
    setAsk(false);
    if (installation || !isTauriDesktop()) return;
    setError('');
    installation = window.__TAURI_INTERNALS__!.invoke<string>('setup_office');
    update();
    installation
      .then(update)
      .catch((e) => setError(String(e)))
      .finally(() => {
        installation = undefined;
        update();
      });
  }
  return (
    <>
      <button
        disabled={busy}
        className="preview-action"
        title="Setup Office"
        aria-label="Setup Office"
        onClick={() => setAsk(true)}
      >
        {busy ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}{' '}
        {compact ? 'Office' : 'Setup Office'}
      </button>
      {ask && (
        <ConfirmDialog
          title="Set up Office editing?"
          message={
            isTauriDesktop()
              ? 'Install ONLYOFFICE and its WASM converter once for this user (about 1 GB). Setup uses local assets when available or downloads them using Node.js. Editing supports DOCX, XLSX and PPTX.'
              : 'Open the desktop application to install the Office editor.'
          }
          confirmText={isTauriDesktop() ? 'Install' : 'OK'}
          onNo={() => setAsk(false)}
          onYes={setup}
        />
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
    port1.onmessage = ({ data }) => {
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
    };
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
