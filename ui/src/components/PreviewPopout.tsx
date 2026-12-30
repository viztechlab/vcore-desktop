import { lazy, Suspense, useEffect, useState } from 'react';
import {
  Check,
  Code,
  Copy,
  Download,
  Eye,
  FileDiff,
  ImageOff,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { getApiBase, vcoreApi } from '../lib/api';
import { saveApiDownload, saveBlobDownload } from '../lib/downloads';
import { readTheme } from '../lib/ui-state';
import type { PreviewPopoutPayload, PreviewTargetData } from '../lib/preview-popout';
import { copyToClipboard } from './explorer-support';
import { Markdown } from './ChatMarkdown';
import { OfficePreview } from './OfficePreview';
import { GuardedDiffView, isOffice } from './PreviewColumn';
import { fileTypeIcon } from './file-type-icon';
import './preview.css';

const PreviewCode = lazy(() => import('./PreviewCode'));

export function PreviewPopout({ initialPayload }: { initialPayload: PreviewPopoutPayload }) {
  const [payload, setPayload] = useState<PreviewPopoutPayload>(initialPayload);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState('');
  const [binary, setBinary] = useState(false);
  const [url, setUrl] = useState('');
  const [mediaError, setMediaError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [copied, setCopied] = useState(false);
  const [mode, setMode] = useState<'code' | 'view'>(() => defaultMode(initialPayload.target));

  const threadId = payload.threadId;
  const t = payload.target;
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

  useEffect(() => {
    const apply = () => {
      document.documentElement.setAttribute('data-theme', readTheme() === 'light' ? 'light' : '');
    };
    apply();
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === 'vcore.theme') apply();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    const onUpdate = (e: Event) => {
      const detail = (e as CustomEvent<PreviewPopoutPayload>).detail;
      if (detail?.threadId && detail.target) {
        setPayload(detail);
        setReloadKey((k) => k + 1);
      }
    };
    window.__vcorePreviewPopoutSet = (next) => {
      if (next?.threadId && next.target) setPayload(next);
    };
    window.addEventListener('vcore-preview-popout', onUpdate);
    return () => {
      window.removeEventListener('vcore-preview-popout', onUpdate);
      delete window.__vcorePreviewPopoutSet;
    };
  }, []);

  const popoutKey = `${path}|${t.kind}|${reloadKey}`;
  const [prevPopoutKey, setPrevPopoutKey] = useState(popoutKey);
  if (prevPopoutKey !== popoutKey) {
    setPrevPopoutKey(popoutKey);
    setMode(defaultMode(t));
    setLoading(true);
    setFailed(false);
    setError('');
    setBinary(false);
    setMediaError(false);
    setUrl('');
    setText('');
  }

  useEffect(() => {
    const name = path.split('/').pop() || 'Preview';
    document.title = `${name} - VCORE Cowork`;
  }, [path]);

  useEffect(() => {
    let live = true;

    async function load() {
      if (t.kind === 'tool-diff') return t.patch;
      if (t.kind === 'diff') return (await vcoreApi.scDiff(threadId, path, t.staged)).unified;
      if (t.kind === 'commit-diff') return (await vcoreApi.scCommitDiff(threadId, t.hash, path)).unified;
      if (office) return '';
      if (media || html) {
        const token = (await vcoreApi.getPreviewToken(threadId)).token;
        if (live) {
          setUrl(
            getApiBase() +
              '/api/ai-cowork/fm/raw/' +
              token +
              '/' +
              path.split('/').map(encodeURIComponent).join('/'),
          );
        }
        if (media) return '';
      }
      const result = await vcoreApi.fsRead(threadId, path);
      if (live) setBinary(result.isBinary);
      return result.content.replace(/\r\n/g, '\n');
    }

    load()
      .then((value) => {
        if (live) setText(value);
      })
      .catch((e) => {
        if (live) {
          setFailed(true);
          setError(String(e));
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [t, path, threadId, office, media, html, reloadKey]);

  async function download() {
    try {
      const name = (path.split('/').pop() || 'changes') + (file ? '' : '.patch');
      if (!file) {
        await saveBlobDownload(new Blob([text]), name);
      } else {
        await saveApiDownload(base + '/download?path=' + encodeURIComponent(path), name);
      }
    } catch (e) {
      setError(String(e));
    }
  }

  function followFileLink(targetPath: string) {
    void vcoreApi
      .fsResolve(threadId, targetPath)
      .then((res) => setPayload((p) => ({ ...p, target: { kind: 'file', path: res?.path || targetPath } })))
      .catch(() => setPayload((p) => ({ ...p, target: { kind: 'file', path: targetPath } })));
  }

  const editor = (
    <Suspense fallback={<div className="m-auto text-xs">Loading editor…</div>}>
      <PreviewCode
        path={path}
        wrap
        value={text}
        readOnly
        onChange={() => {}}
        highlight={t.kind === 'file' ? t.highlight : undefined}
        highlightLine={t.kind === 'file' ? t.line : undefined}
        highlightCaseSensitive={t.kind === 'file' ? t.caseSensitive : false}
        highlightNonce={t.kind === 'file' ? t.nonce : undefined}
      />
    </Suspense>
  );

  const rendered = html ? (
    <iframe
      title={path}
      sandbox="allow-scripts"
      src={url}
      className="flex-1 min-w-0 bg-white border-0"
    />
  ) : (
    <article className="flex-1 min-w-0 overflow-auto px-6 py-5 text-sm">
      <div className="max-w-4xl mx-auto prose-cowork">
        <Markdown content={text} onOpenFile={followFileLink} />
      </div>
    </article>
  );

  const content = failed ? (
    <div className="m-auto flex flex-col items-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
      <span>Failed to load preview.</span>
      <button className="preview-action" onClick={() => setReloadKey((k) => k + 1)}>
        <RefreshCw size={13} /> Try again
      </button>
    </div>
  ) : loading ? (
    <div className="m-auto flex items-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
      <Loader2 size={14} className="animate-spin" /> Loading…
    </div>
  ) : office ? (
    <OfficePreview base={base} path={path} dirty={false} onDirty={() => {}} />
  ) : !file ? (
    <GuardedDiffView path={path} patch={text} />
  ) : binary ? (
    <p className="m-auto text-xs" style={{ color: 'var(--text-muted)' }}>
      Binary file · Download to open
    </p>
  ) : mediaError && (image || video || audio) ? (
    <div
      className="flex-1 flex flex-col items-center justify-center gap-2 p-6 text-center text-xs"
      style={{ color: 'var(--text-muted)' }}
    >
      <ImageOff size={26} className="opacity-60" />
      <div className="font-semibold" style={{ color: 'var(--text)' }}>
        File could not be loaded
      </div>
      <div className="max-w-sm break-all">{path}</div>
      <button className="preview-action" onClick={() => setReloadKey((k) => k + 1)}>
        <RefreshCw size={13} /> Try again
      </button>
    </div>
  ) : image ? (
    <div className="flex-1 overflow-auto flex items-center justify-center p-4" style={{ background: 'var(--bg)' }}>
      <img
        alt={path}
        src={url}
        onError={() => setMediaError(true)}
        className="max-w-full max-h-full object-contain"
      />
    </div>
  ) : video ? (
    <div className="flex-1 min-h-0 flex items-center justify-center bg-black">
      <video src={url} controls onError={() => setMediaError(true)} className="max-w-full max-h-full" />
    </div>
  ) : audio ? (
    <div className="flex-1 flex items-center justify-center p-6">
      <audio src={url} controls onError={() => setMediaError(true)} className="w-full max-w-xl" />
    </div>
  ) : pdf ? (
    // oxlint-disable-next-line react/iframe-missing-sandbox -- WebView2 built-in PDF viewer requires unsandboxed plugin rendering.
    <iframe title={path} src={url} className="flex-1 border-0 bg-white" />
  ) : (markdown || html) && mode === 'view' ? (
    rendered
  ) : (
    editor
  );

  return (
    <div
      className="preview-popout h-screen w-screen flex flex-col min-h-0 overflow-hidden"
      style={{ background: 'var(--bg-subtle)', color: 'var(--text)' }}
    >
      <div
        className="flex h-10 shrink-0 items-center gap-1 px-2 border-b"
        style={{ background: 'var(--bg)', borderColor: 'var(--border-muted)' }}
      >
        <span className="shrink-0 opacity-75" style={{ color: 'var(--text-muted)' }}>
          {file ? fileTypeIcon(path) : <FileDiff size={14} />}
        </span>
        <button
          className="flex flex-1 min-w-0 items-center gap-1.5 text-[11px] text-left px-1 py-1 rounded-md hover:bg-[var(--bg-hover)]"
          title={'Copy path · ' + path}
          style={{ color: 'var(--text-muted)' }}
          onClick={async () => {
            setCopied(await copyToClipboard(path));
            window.setTimeout(() => setCopied(false), 1500);
          }}
        >
          <span className="truncate">{path}</span>
          {copied ? <Check size={12} className="shrink-0" /> : <Copy size={12} className="shrink-0" />}
        </button>
        {file && (markdown || html) && (
          <button
            className="preview-action"
            title={mode === 'view' ? 'View source' : 'Preview'}
            onClick={() => setMode((m) => (m === 'view' ? 'code' : 'view'))}
          >
            {mode === 'view' ? <Code size={14} /> : <Eye size={14} />}
            <span>{mode === 'view' ? 'Code' : 'Preview'}</span>
          </button>
        )}
        <button className="preview-action" title="Download" onClick={() => void download()}>
          <Download size={14} />
        </button>
        <button className="preview-action" title="Reload" onClick={() => setReloadKey((k) => k + 1)}>
          <RefreshCw size={13} />
        </button>
      </div>
      {error && (
        <div role="alert" className="px-3 py-2 text-xs border-b" style={{ color: 'var(--error)', borderColor: 'var(--border-muted)' }}>
          {error}
        </div>
      )}
      {content}
    </div>
  );
}

function defaultMode(target: PreviewTargetData): 'code' | 'view' {
  if (target.kind !== 'file') return 'code';
  if (target.line) return 'code';
  return /\.(md|markdown|html?)$/i.test(target.path) ? 'view' : 'code';
}
