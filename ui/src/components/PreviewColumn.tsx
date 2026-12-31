import { useKeyedState } from '../lib/use-keyed-state';
import { useCommittedRef } from '../lib/use-committed-ref';
import { usePerformance } from '../lib/performance-mode';
import { useIsMobile } from '../lib/use-viewport';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Code,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileDiff,
  FileText,
  ImageOff,
  Maximize2,
  Minimize2,
  Pencil,
  RefreshCw,
  Save,
  WrapText,
  X,
} from 'lucide-react';
import {mergeDraft} from '../lib/mergeDraft';
import { createPatch } from 'diff';
import { Columns2, Timer } from 'lucide-react';
import { getApiBase, vcoreApi } from '../lib/api';
import { saveApiDownload, saveBlobDownload } from '../lib/downloads';
import { openPreviewPopout, type PreviewTargetData } from '../lib/preview-popout';
import { copyToClipboard } from './explorer-support';
import { Markdown } from './ChatMarkdown';
import { ChangeView } from './ChangeView';
import { ConfirmDialog } from './ConfirmDialog';
import { CollapsibleWidth } from './ui/CollapsibleWidth';
import { OfficePreview, SetupOffice } from './OfficePreview';
import { fileTypeIcon } from './file-type-icon';
import './preview.css';

const PreviewCode = lazy(() => import('./PreviewCode'));
type Target = PreviewTargetData;
export type PreviewTarget = Target | null;

function keyOf(t: Target) {
  return JSON.stringify([
    t.kind,
    t.path,
    t.kind === 'diff' ? t.staged : t.kind === 'commit-diff' ? t.hash : t.kind === 'tool-diff' ? t.id : '',
  ]);
}
function tabTitle(t: Target): string {
  if (t.kind === 'diff') {
    return `${t.path} · ${t.staged ? 'Staged changes' : 'Working tree changes'}`;
  }
  if (t.kind === 'commit-diff') return `${t.path} · Commit ${t.hash.slice(0, 7)}`;
  if (t.kind === 'tool-diff') return `${t.path} · Edit`;
  return t.path;
}
type Tab = { target: Target; id: string; revision: number; dirty: boolean };
type Props = {
  teamLive?: boolean;
  threadId: string | null;
  target: PreviewTarget;
  width: number;
  onClose: () => void;
  visible: boolean;
  refreshKey: number;
  onOpenPathsChange?: (paths: string[]) => void;
  /** Force read-only preview (no edit, no save, read-only Office view). */
  readOnly?: boolean;
};

// Retain the tab and its target. Never evict an editor with unsaved data,
// an Office session, embedded web content or potentially playing media.
function IdlePreview({active,tab,children}:{active:boolean;tab:Tab;children:React.ReactNode}){
  const prefs=usePerformance();
  const safe=!active && !tab.dirty && (tab.target.kind!=='file' || /\.(png|jpe?g|webp|bmp|gif|pdf|txt|log|json|csv|ts|tsx|rs|py|css)$/i.test(tab.target.path));
  const [released,setReleased]=useKeyedState(safe, false);
  useEffect(()=>{
    if(!safe)return;
    const release=()=>setReleased(true);
    window.addEventListener('vcore:release-caches',release);
    const timer=prefs.previews && prefs.mode!=='Performance' ? window.setTimeout(release,prefs.mode==='Memory Saver'?30000:180000):undefined;
    return ()=>{clearTimeout(timer);window.removeEventListener('vcore:release-caches',release)};
  },[safe,prefs,setReleased]);
  return released && safe?null:children;
}

export function PreviewColumn({ teamLive, threadId, target, width, onClose, visible, refreshKey, onOpenPathsChange, readOnly = false }: Props) {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState('');
  const [large, setLarge] = useState(false);
  const mobile = useIsMobile();
  const [discard, setDiscard] = useState<{ tab: Tab; reload: boolean }>();
  const bar = useRef<HTMLDivElement>(null);
  function open(t: Target) {
    const id = keyOf(t);
    setTabs((old) =>
      old.some((tab) => tab.id === id)
        ? old.map((tab) =>
            tab.id === id
              ? !tab.dirty && (t.kind !== 'file' || !isOffice(t.path))
                ? { ...tab, target: t, revision: tab.revision + 1 }
                : { ...tab, target: t }
              : tab,
          )
        : [...old, { id, target: t, revision: 0, dirty: false }],
    );
    setActive(id);
  }
  const onOpenPathsRef = useCommittedRef(onOpenPathsChange);
  useEffect(() => {
    const cb = onOpenPathsRef.current;
    if (!cb) return;
    const paths = Array.from(
      new Set(tabs.filter((tab) => tab.target.kind === 'file').map((tab) => tab.target.path)),
    );
    cb(paths);
  }, [onOpenPathsRef, tabs]);
  const [prevTarget, setPrevTarget] = useState<Target | null>(null);
  if (prevTarget !== target) {
    setPrevTarget(target);
    if (target) open(target);
  }
  const [prevRefreshKey, setPrevRefreshKey] = useState(refreshKey);
  if (prevRefreshKey !== refreshKey) {
    setPrevRefreshKey(refreshKey);
    setTabs((old) =>
      old.map((t) =>
        !t.dirty && (t.target.kind === 'diff' || (t.target.kind === 'file' && !isOffice(t.target.path)))
          ? { ...t, revision: t.revision + 1 }
          : t,
      ),
    );
  }
  useEffect(() => {
    bar.current
      ?.querySelector('[aria-selected=true]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, visible]);
  useEffect(() => {
    if (!tabs.some((t) => t.dirty)) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [tabs]);
  function remove(tab: Tab, reload = false, confirmed = false) {
    if (tab.dirty && !confirmed) {
      setDiscard({ tab, reload });
      return;
    }
    if (reload) {
      setTabs((old) =>
        old.map((t) => (t.id === tab.id ? { ...t, revision: t.revision + 1, dirty: false } : t)),
      );
      return;
    }
    const others = tabs.filter((t) => t.id !== tab.id);
    setTabs(others);
    if (tab.id === active) setActive(others[Math.min(others.length - 1, tabs.indexOf(tab))]?.id ?? '');
    if (!others.length) {
      setLarge(false);
      onClose();
    }
  }
  const index = tabs.findIndex((t) => t.id === active);
  const current = tabs[index]?.target;
  const pane = (
    <aside
      className={'preview-pane ' + (large ? 'preview-max' : 'border-l') + (mobile ? ' preview-mobile' : '')}
      style={{
        width: '100%',
        display: 'flex',
        background: 'var(--bg)',
        borderColor: large ? undefined : 'var(--border-muted)',
      }}
    >
      <div className="flex h-10 shrink-0 items-center border-b pr-1 gap-0.5">
        <div
          ref={bar}
          role="tablist"
          className="flex flex-1 h-full overflow-x-auto min-w-0 [scrollbar-width:none]"
        >
          {tabs.map((t) => (
            <div
              key={t.id}
              className={
                'flex items-center border-r px-1 gap-1 shrink-0 ' +
                (t.id === active
                  ? 'bg-[var(--bg-elevated)] border-b-2 border-b-[var(--accent)]'
                  : 'text-[var(--text-muted)]')
              }
            >
              <button
                role="tab"
                aria-selected={t.id === active}
                title={`${tabTitle(t.target)} (Middle-click to close)`}
                onClick={() => setActive(t.id)}
                onMouseDown={(e) => {
                  if (e.button === 1) e.preventDefault();
                }}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    remove(t);
                  }
                }}
                className="px-1 flex items-center gap-1.5 h-full max-w-48 min-w-0"
              >
                {t.target.kind === 'file' ? fileTypeIcon(t.target.path) : <FileDiff size={14} className="shrink-0" />}
                <span className="min-w-0 truncate">{t.target.path.split(/[\\/]/).pop()}</span>
                {t.target.kind === 'diff' && (
                  <span
                    className="inline-flex shrink-0 items-center text-[var(--text-muted)]"
                    title={t.target.staged ? 'Staged changes' : 'Working tree changes'}
                  >
                    {t.target.staged ? <Check size={11} /> : <Pencil size={11} />}
                  </span>
                )}
                {t.target.kind === 'commit-diff' && (
                  <span className="shrink-0 font-mono text-[10px] opacity-70">{t.target.hash.slice(0, 7)}</span>
                )}
                {t.target.kind === 'tool-diff' && (
                  <span className="shrink-0 text-[10px] opacity-70">Edit</span>
                )}
                {t.dirty ? ' ●' : ''}
              </button>
              <button className="preview-action" title="Close tab" onClick={() => remove(t)}>
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
        {visible && !(current?.kind === 'file' && isOffice(current.path)) && (
          <SetupOffice compact={Boolean(current)} />
        )}
        {tabs.length > 1 && (
          <>
            <button
              className="preview-action"
              title="Previous tab"
              disabled={index <= 0}
              onClick={() => setActive(tabs[index - 1].id)}
            >
              <ArrowLeft size={13} />
            </button>
            <button
              className="preview-action"
              title="Next tab"
              disabled={index >= tabs.length - 1}
              onClick={() => setActive(tabs[index + 1].id)}
            >
              <ArrowRight size={13} />
            </button>
          </>
        )}
        <button
          className="preview-action"
          title={large ? 'Restore preview' : 'Maximize preview'}
          onClick={() => setLarge(!large)}
        >
          {large ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
        <button
          className="preview-action"
          title="Hide preview"
          onClick={() => {
            setLarge(false);
            onClose();
          }}
        >
          <X size={15} />
        </button>
      </div>
      {(!tabs.length || !threadId) && (
        <div className="m-auto px-4 text-center text-[var(--text-muted)]">
          <FileText className="mx-auto mb-3" size={26} />
          Open a file or select a change in chat or Git.
        </div>
      )}
      {threadId &&
        tabs.map((tab) => (
          <IdlePreview key={tab.id} active={visible && tab.id === active} tab={tab}>
          <Pane teamLive={teamLive}
            readOnly={readOnly}
            key={tab.id + ':' + tab.revision}
            threadId={threadId}
            tab={tab}
            active={visible && tab.id === active}
            open={open}
            refresh={() => remove(tab, true)}
            onDirty={(dirty) => setTabs((old) => old.map((t) => (t.id === tab.id ? { ...t, dirty } : t)))}
          />
          </IdlePreview>
        ))}
      {discard && (
        <ConfirmDialog
          title="Discard unsaved changes?"
          message={discard.tab.target.path}
          variant="danger"
          confirmText="Discard"
          onNo={() => setDiscard(undefined)}
          onYes={() => {
            remove(discard.tab, discard.reload, true);
            setDiscard(undefined);
          }}
        />
      )}
    </aside>
  );
  // Maximized preview is a fixed full-screen overlay; closing/opening the
  // docked preview springs its width (interruptible, reduced-motion aware).
  if (large) return visible ? pane : null;
  return (
    <CollapsibleWidth
      open={visible}
      width={width}
      className={mobile ? 'flex min-h-0 min-w-0 flex-1' : 'flex min-h-0 shrink-0'}
      style={{ background: 'var(--bg)' }}
      innerClassName={mobile ? 'flex h-full w-full min-w-0' : 'flex h-full shrink-0'}
      fade={!mobile}
      retain
    >
      {pane}
    </CollapsibleWidth>
  );
}

export const isOffice = (path: string) => /\.(docx?|xlsx?|xlsm|pptx?|odt|ods|odp)$/i.test(path);
type PaneProps = {
  teamLive?: boolean;
  threadId: string;
  tab: Tab;
  active: boolean;
  open: (t: Target) => void;
  refresh: () => void;
  onDirty: (v: boolean) => void;
  readOnly?: boolean;
};
const BINARY_DIFF_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'tiff', 'svgz',
  'mp4', 'mov', 'webm', 'mkv', 'avi', 'wmv', 'flv', 'm4v',
  'mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a',
  'pdf', 'ppt', 'pptx', 'doc', 'docx', 'xls', 'xlsx',
  'zip', '7z', 'rar', 'tar', 'gz', 'bz2', 'xz',
  'exe', 'dll', 'so', 'dylib', 'wasm', 'bin', 'dat', 'db', 'sqlite', 'sqlite3',
  'ttf', 'otf', 'woff', 'woff2', 'eot', 'psd', 'ai', 'sketch', 'fig',
]);
const MAX_DIFF_BYTES = 260_000;
const MAX_DIFF_LINES = 3000;

function isBinaryDiffPath(p: string): boolean {
  const ext = p.split('.').pop()?.toLowerCase() ?? '';
  return BINARY_DIFF_EXTS.has(ext);
}

export function GuardedDiffView({ path, patch }: { path: string; patch: string }) {
  const [forceShow, setForceShow] = useState(false);
  const looksBinary =
    isBinaryDiffPath(path) ||
    /^Binary files .+ differ$/m.test(patch) ||
    patch.includes('\u0000');
  const lineCount = patch ? patch.split('\n').length : 0;
  const tooLarge = patch.length > MAX_DIFF_BYTES || lineCount > MAX_DIFF_LINES;

  if (looksBinary) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2 p-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
        <FileDiff size={24} className="opacity-50" />
        <div className="font-semibold" style={{ color: 'var(--text)' }}>Binary file - diff preview skipped</div>
        <div className="max-w-sm opacity-80">
          {path} is a binary or media file (image, video, archive, presentation, or executable). Open or download it directly instead.
        </div>
      </div>
    );
  }
  if (tooLarge && !forceShow) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2.5 p-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
        <FileDiff size={24} className="opacity-50" />
        <div className="font-semibold" style={{ color: 'var(--text)' }}>Large diff hidden for performance</div>
        <div className="max-w-sm opacity-80">
          {Math.round(patch.length / 1024)} KB · {lineCount.toLocaleString()} lines in <span className="font-mono">{path}</span>.
        </div>
        <button
          type="button"
          onClick={() => setForceShow(true)}
          className="px-3 py-1.5 rounded-md border text-xs font-medium hover:bg-[var(--bg-hover)] transition-colors"
          style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
        >
          Show diff anyway
        </button>
      </div>
    );
  }
  return <ChangeView patch={patch} />;
}

function Pane({ teamLive, threadId, tab, active, open, refresh, onDirty, readOnly = false }: PaneProps) {
  const { target: t, dirty } = tab;
  const { path } = t;
  const base = '/api/ai-cowork/threads/' + encodeURIComponent(threadId) + '/fm';
  const file = t.kind === 'file';
  const office = file && isOffice(path);
  const image = file && /\.(png|gif|jpe?g|svg|bmp|ico|webp|avif)$/i.test(path);
  const video = file && /\.(mp4|webm|mov)$/i.test(path);
  const audio = file && /\.(wav|mp3|ogg|flac|m4a)$/i.test(path);
  const pdf = file && /\.pdf$/i.test(path);
  const media = image || video || audio || pdf;
  const html = file && /\.html?$/i.test(path);
  const markdown = file && /\.(md|markdown)$/i.test(path);
  const [text, setText] = useState('');
  const [conflict,setConflict]=useState<string|null>(null);
  const [saved, setSaved] = useState('');
  const [binary, setBinary] = useState(false);
  const [loading, setLoading] = useState(!office);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const searchLine = t.kind === 'file' ? t.line : undefined;
  const searchQuery = t.kind === 'file' ? t.highlight : undefined;
  const searchCase = t.kind === 'file' ? t.caseSensitive : false;
  const searchNonce = t.kind === 'file' ? t.nonce : undefined;
  const [mode, setMode] = useState<'code' | 'view' | 'changes' | 'split'>(
    searchLine ? 'code' : markdown || html ? 'view' : 'code',
  );
  const searchFocusKey = `${searchLine ?? ''}|${searchNonce ?? ''}`;
  const [prevSearchFocusKey, setPrevSearchFocusKey] = useState(searchFocusKey);
  if (prevSearchFocusKey !== searchFocusKey) {
    setPrevSearchFocusKey(searchFocusKey);
    if (searchLine && mode === 'view') setMode('code');
  }
  const [auto, setAuto] = useState(false);
  const latest = useRef('');
  const [failed, setFailed] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [url, setUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [zoom, setZoom] = useState(100);
  const eol = useRef('\n');
  // A new URL (fresh tab / retry) clears the previous load failure.
  const [mediaError, setMediaError] = useKeyedState(url, false);
  useEffect(() => {
    let live = true;
    async function load() {
      if (t.kind === 'tool-diff') return t.patch;
      if (t.kind === 'diff') return (await vcoreApi.scDiff(threadId, path, t.staged)).unified;
      if (t.kind === 'commit-diff') return (await vcoreApi.scCommitDiff(threadId, t.hash, path)).unified;
      if (office) return '';
      if (media || html) {
        const token = (await vcoreApi.getPreviewToken(threadId)).token;
        if (live)
          setUrl(
            getApiBase() +
              '/api/ai-cowork/fm/raw/' +
              token +
              '/' +
              path.split('/').map(encodeURIComponent).join('/'),
          );
        if (media) return '';
      }
      const result = await vcoreApi.fsRead(threadId, path);
      if (live) {
        setBinary(result.isBinary);
        eol.current = result.content.includes('\r\n') ? '\r\n' : '\n';
      }
      return result.content.replace(/\r\n/g, '\n');
    }
    load()
      .then((v) => {
        if (live) {
          latest.current = v;
          setText(v);
          setSaved(v);
        }
      })
      .catch((e) => {
        if (live) {
          setFailed(true);
          setError(String(e));
        }
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [threadId, t, path, office, html, media]);
  const editable = !readOnly && file && !binary && !office && !media && !failed && !loading;
  useEffect(()=>{
    if(!teamLive||!active||!editable||saving||dirty||conflict!==null||saved.length>1048576)return
    let live=true,reading=false
    const timer=setInterval(async()=>{
      if(document.hidden||reading)return
      reading=true
      try{
        const disk=await vcoreApi.fsRead(threadId,path)
        if(!live||disk.isBinary||latest.current!==saved)return
        const current=disk.content.replace(/\r\n/g,'\n')
        if(current!==saved){latest.current=current;setSaved(current);setText(current)}
      }catch{/* Keep the existing buffer while disconnected. */}
      finally{reading=false}
    },4000)
    return()=>{live=false;clearInterval(timer)}
  },[teamLive,active,editable,threadId,path,saving,dirty,saved,conflict])
  async function save() {
    if (!dirty || saving || !editable) return;
    setError('');
    setSaving(true);
    try {
      const disk = await vcoreApi.fsRead(threadId, path);
      if (disk.isBinary) throw Error('File is now binary. Save cancelled.');
      const theirs=disk.content.replace(/\r\n/g,'\n')
      const merged=mergeDraft(saved,text,theirs)
      if(merged===null){
        setConflict(theirs)
        throw Error('Both edits touch the same lines. Compare the latest file below. Your draft is still open.')
      }
      if(latest.current!==text)return;
      if(merged!==theirs)await vcoreApi.fsWrite(threadId,path,merged.replace(/\n/g,disk.content.includes('\r\n')?'\r\n':'\n'),disk.revision)
      setConflict(null)
      if(latest.current===text){latest.current=merged;setText(merged)}
      else if(merged!==text){setAuto(false);setError('New edits arrived during save. Review the merged file.');setConflict(merged);return}
      setSaved(merged)
      onDirty(latest.current!==merged)
      setMode((m) => (m === 'changes' ? 'code' : m));
    } catch (e) {
      setAuto(false);
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }
  const saveRef = useCommittedRef(save);
  useEffect(() => {
    if (!active || !editable || !auto || !dirty || saving) return;
    const timeout = setTimeout(() => void saveRef.current(), 1000);
    return () => clearTimeout(timeout);
  }, [active, editable, auto, dirty, saving, text, saveRef]);
  useEffect(() => {
    if (!active || !editable) return;
    function key(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void save();
      }
    }
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });
  async function download() {
    try {
      const name = (path.split('/').pop() || 'changes') + (file ? '' : '.patch');
      if (!file || (!office && dirty)) {
        await saveBlobDownload(new Blob([text]), name);
      } else {
        // Streams from the API with progress after the Save As dialog opens.
        await saveApiDownload(base + '/download?path=' + encodeURIComponent(path), name);
      }
    } catch (e) {
      setError(String(e));
    }
  }
  async function popout() {
    setError('');
    try {
      await openPreviewPopout(threadId, t);
    } catch (e) {
      setError(String(e));
    }
  }
  const rendered = html ? (
    <iframe
      title={path}
      sandbox="allow-scripts"
      src={url}
      srcDoc={dirty ? text : undefined}
      className="flex-1 min-w-0 bg-white border-0"
    />
  ) : (
    <article className="flex-1 min-w-0 overflow-auto p-5 text-sm">
      <Markdown
        content={text}
        onOpenFile={(target) => {
          // Links inside a markdown preview may name a bare filename; resolve
          // it to the workspace path before opening a new tab.
          void vcoreApi
            .fsResolve(threadId, target)
            .then((res) => open({ kind: 'file', path: res?.path || target }))
            .catch(() => open({ kind: 'file', path: target }));
        }}
      />
    </article>
  );
  const editor = (
    <Suspense fallback={<div className="m-auto">Loading editor…</div>}>
      <PreviewCode
        path={path}
        wrap={wrap}
        value={text}
        readOnly={!editable}
        highlight={searchQuery}
        highlightLine={searchLine}
        highlightCaseSensitive={searchCase}
        highlightNonce={searchNonce}
        onChange={(value) => {
          latest.current = value;
          setText(value);
          onDirty(saving || value !== saved);
        }}
      />
    </Suspense>
  );
  return (
    <div className="min-h-0 flex-1 flex-col" style={{ display: active ? 'flex' : 'none' }}>
      <div className="flex gap-1 items-center px-2 py-1.5 border-b flex-wrap">
        <button
          className="flex flex-1 min-w-12 items-center gap-1.5 text-[var(--text-muted)] text-[11px]"
          title={'Copy path · ' + path}
          onClick={async () => {
            setCopied(await copyToClipboard(path));
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          <span className="truncate">{path}</span>
          {copied ? <Check size={12} /> : <Copy size={12} />}
        </button>
        {!file && path !== 'Workspace' && (
          <button className="preview-action" onClick={() => open({ kind: 'file', path })}>
            Open file
          </button>
        )}
        {editable && (
          <>
            {(html || markdown) && (
              <button className="preview-action" onClick={() => setMode(mode === 'view' ? 'code' : 'view')}>
                {mode === 'view' ? <Code size={14} /> : <Eye size={14} />}
                {mode === 'view' ? 'Code' : 'Preview'}
              </button>
            )}
            {(markdown || html) && (
              <button
                className="preview-action"
                aria-pressed={mode === 'split'}
                title="Split editor and preview"
                onClick={() => setMode(mode === 'split' ? 'code' : 'split')}
              >
                <Columns2 size={14} />
              </button>
            )}
            {(mode === 'code' || mode === 'split') && (
              <button
                className="preview-action"
                aria-pressed={wrap}
                title="Wrap lines"
                onClick={() => setWrap(!wrap)}
              >
                <WrapText size={14} />
              </button>
            )}
            {dirty && (
              <button
                className="preview-action"
                title="Review unsaved changes"
                aria-pressed={mode === 'changes'}
                onClick={() => setMode(mode === 'changes' ? 'code' : 'changes')}
              >
                <FileDiff size={14} />
              </button>
            )}
            <button
              className="preview-action"
              disabled={!dirty || saving}
              title="Save (Ctrl+S)"
              onClick={save}
            >
              <Save size={14} />
              Save
            </button>
            <button
              className="preview-action"
              title={auto ? 'Disable autosave' : 'Enable autosave'}
              aria-pressed={auto}
              onClick={() => setAuto(!auto)}
            >
              <Timer size={14} />
              {auto ? 'Auto' : ''}
            </button>
          </>
        )}
        {image && (
          <button
            className="preview-action"
            title="Cycle zoom"
            onClick={() => setZoom(zoom === 200 ? 50 : zoom + 50)}
          >
            {zoom}%
          </button>
        )}
        {!binary && (
          <button className="preview-action" title="Pop out preview" onClick={() => void popout()}>
            <ExternalLink size={13} />
          </button>
        )}
        <button className="preview-action" title="Download" onClick={download}>
          <Download size={14} />
        </button>
        {t.kind !== 'tool-diff' && (
          <button className="preview-action" title="Reload" onClick={refresh}>
            <RefreshCw size={13} />
          </button>
        )}
      </div>
      {conflict!==null&&<div className="max-h-60 overflow-auto p-3 text-xs">
        <b>Latest on disk → your draft</b>
        <ChangeView patch={createPatch(path,conflict,text)} />
        <button className="border rounded p-2" onClick={()=>{setSaved(conflict);setConflict(null);setError('');onDirty(text!==conflict)}}>I reviewed the changes · use my draft on next save</button>
        <button className="border rounded p-2" onClick={()=>{setSaved(conflict);setText(conflict);latest.current=conflict;onDirty(false);setConflict(null);setError('')}}>Discard draft and use disk</button>
      </div>}
      {error && (
        <div role="alert" className="p-3 text-[var(--error)]">
          {error} <button onClick={() => setError('')}>×</button>
        </div>
      )}
      {failed ? (
        <button className="preview-action m-auto" onClick={refresh}>
          Retry loading
        </button>
      ) : loading ? (
        <div className="m-auto">Loading…</div>
      ) : office ? (
        <OfficePreview base={base} path={path} dirty={dirty} onDirty={onDirty} readOnly={readOnly} />
      ) : !file ? (
        <GuardedDiffView path={path} patch={text} />
      ) : binary ? (
        <p className="m-auto">Binary file · Download to open</p>
      ) : mediaError && (image || video || audio) ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-2 p-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
          <ImageOff size={26} className="opacity-60" />
          <div className="font-semibold" style={{ color: 'var(--text)' }}>File could not be loaded</div>
          <div className="max-w-sm break-all">
            <span className="font-mono">{path}</span> was not found in this chat's workspace, or the content is not a
            readable {image ? 'image' : video ? 'video' : 'audio file'}.
          </div>
          <button
            type="button"
            onClick={refresh}
            className="px-3 py-1.5 rounded-md border text-xs font-medium hover:bg-[var(--bg-hover)] transition-colors"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
          >
            Try again
          </button>
        </div>
      ) : image ? (
        <div className="flex-1 overflow-auto grid items-center">
          <img
            alt={path}
            src={url}
            onError={() => setMediaError(true)}
            style={{ width: zoom + '%', maxWidth: 'none' }}
          />
        </div>
      ) : video ? (
        <video src={url} controls onError={() => setMediaError(true)} className="w-full min-h-0 flex-1" />
      ) : audio ? (
        <audio src={url} controls onError={() => setMediaError(true)} className="w-full my-auto" />
      ) : pdf ? (
        // oxlint-disable-next-line react/iframe-missing-sandbox -- WebView2 built-in PDF viewer requires unsandboxed plugin rendering.
        <iframe title={path} src={url} className="flex-1 border-0" />
      ) : mode === 'changes' ? (
        <ChangeView patch={createPatch(path, saved, text)} />
      ) : mode === 'split' ? (
        <div className="flex flex-1 min-h-0 divide-x">
          {editor}
          {rendered}
        </div>
      ) : mode === 'view' ? (
        rendered
      ) : (
        editor
      )}
    </div>
  );
}
