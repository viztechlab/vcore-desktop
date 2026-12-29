import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, FoldVertical, Frame, Minimize2, Scan, UnfoldVertical, X } from 'lucide-react';
import { getApiBase, vcoreApi } from '../lib/api';
import { saveBlobDownload } from '../lib/downloads';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';

interface RenderPageCardProps {
  threadId?: string | null;
  title: string;
  html: string;
}

const MIN_HEIGHT = 120;
const MAX_HEIGHT = 860;
const DEFAULT_HEIGHT = 280;

function bodyOf(html: string): string {
  return html
    .replace(/<!doctype[^>]*>/gi, '')
    .replace(/<\/(?:html|head|body)\s*>/gi, '')
    .replace(/<(?:html|head|body)(?:\s[^>]*)?>/gi, '')
    .trim();
}

function rewriteRelativeWorkspaceUrls(html: string, rawBase: string | null): string {
  if (!rawBase) return html;
  return html.replace(
    /\b(src|href|poster)=(["'])([^"']+)\2/gi,
    (full, attr: string, quote: string, val: string) => {
      const trimmed = val.trim();
      if (
        !trimmed ||
        trimmed.startsWith('#') ||
        /^(https?:|data:|blob:|mailto:|tel:|javascript:)/i.test(trimmed)
      ) {
        return full;
      }
      if (trimmed.startsWith('/api/')) {
        return `${attr}=${quote}${getApiBase()}${trimmed}${quote}`;
      }
      const clean = trimmed.replace(/^\.?\//, '');
      const encoded = clean
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/');
      return `${attr}=${quote}${rawBase}/${encoded}${quote}`;
    },
  );
}

function readThemeVarsCss(): string {
  if (typeof window === 'undefined') return '';
  const root = getComputedStyle(document.documentElement);
  const map: Array<[string, string]> = [
    ['--background', '--bg'],
    ['--foreground', '--text'],
    ['--card', '--bg-subtle'],
    ['--border', '--border'],
    ['--primary', '--accent'],
    ['--primary-foreground', '--btn-primary-fg'],
    ['--muted', '--bg-elevated'],
    ['--muted-foreground', '--text-muted'],
    ['--destructive', '--error'],
    ['--success', '--success'],
    ['--warning', '--warning'],
  ];
  const pairs: string[] = [];
  for (const [target, src] of map) {
    const val = root.getPropertyValue(src).trim();
    if (val) pairs.push(`${target}:${val}`);
  }
  return pairs.join(';');
}

const BASE_CSS = `
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:var(--background,#111214);color:var(--foreground,#e6e6e8);font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-size:13px;line-height:1.5;overflow-wrap:anywhere}
body{padding:12px}
img,svg,video,canvas{max-width:100%;height:auto;border-radius:8px}
audio{max-width:100%;width:100%}
.card{border:1px solid var(--border,#2c2e33);border-radius:10px;padding:10px 12px;background:var(--card,#18191c);margin-bottom:8px}
.muted{color:var(--muted-foreground,#9ca3af)}
.badge{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:500;background:var(--muted,#222429);color:var(--muted-foreground,#9ca3af)}
.tbl{width:100%;border-collapse:collapse;font-size:12px}
.tbl th,.tbl td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--border,#2c2e33)}
.btn{padding:6px 12px;border-radius:8px;border:1px solid var(--border,#2c2e33);background:var(--muted,#222429);color:var(--foreground,#fff);cursor:pointer}
`;

export function RenderPageCard({ threadId, title, html }: RenderPageCardProps) {
  const [rawBase, setRawBase] = useState<string | null>(null);
  const [height, setHeight] = useState(DEFAULT_HEIGHT);
  const [collapsed, setCollapsed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const closeExpanded = useMemo(() => () => setExpanded(false), []);
  const expandedBackdrop = useBackdropDismiss(closeExpanded);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    if (!threadId) return;
    let active = true;
    vcoreApi
      .getPreviewToken(threadId)
      .then((res) => {
        if (active && res?.token) {
          setRawBase(`${getApiBase()}/api/ai-cowork/fm/raw/${res.token}`);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [threadId]);

  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (!iframeRef.current || ev.source !== iframeRef.current.contentWindow) return;
      if (ev.data?.type === 'vcore-render-height' && typeof ev.data.height === 'number') {
        const clamped = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.ceil(ev.data.height) + 4));
        setHeight(clamped);
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  const srcDoc = useMemo(() => {
    const apiOrigin = getApiBase();
    const csp = [
      "default-src 'none'",
      `img-src data: blob: https: http://127.0.0.1:* http://localhost:* ${apiOrigin}`,
      `media-src data: blob: https: http://127.0.0.1:* http://localhost:* ${apiOrigin}`,
      "font-src data: https:",
      "style-src 'unsafe-inline'",
      "script-src 'unsafe-inline'",
      `connect-src 'none'`,
      "form-action 'none'",
    ].join('; ');
    const themeVars = readThemeVarsCss();
    const rewritten = rewriteRelativeWorkspaceUrls(bodyOf(html), rawBase);
    const resizeScript = `<script>
(function(){
  function send(){
    try{
      var h=Math.max(document.body.scrollHeight,document.documentElement.scrollHeight);
      parent.postMessage({type:'vcore-render-height',height:h},'*');
    }catch(e){}
  }
  window.addEventListener('load',send);
  document.addEventListener('loadedmetadata',send,true);
  if(window.ResizeObserver){new ResizeObserver(send).observe(document.body);}
  setTimeout(send,120);setTimeout(send,500);
})();
</script>`;
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>:root{${themeVars}}${BASE_CSS}</style></head><body>${rewritten}${resizeScript}</body></html>`;
  }, [html, rawBase]);

  const handleDownload = () => {
    const blob = new Blob([srcDoc], { type: 'text/html;charset=utf-8' });
    const name = `${(title || 'render').replace(/[^a-z0-9-_]+/gi, '-').toLowerCase()}.html`;
    void saveBlobDownload(blob, name);
  };

  const frameEl = (
    <iframe
      ref={iframeRef}
      title={title || 'Rendered Page'}
      srcDoc={srcDoc}
      sandbox="allow-scripts"
      className="w-full border-0 block bg-transparent"
      style={{ height: expanded ? 'calc(90vh - 56px)' : height }}
    />
  );

  return (
    <>
      <div
        className="my-2 rounded-xl border overflow-hidden"
        style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-subtle)' }}
      >
        <div
          className="h-8 px-2.5 flex items-center justify-between gap-2 border-b text-[11.5px]"
          style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-elevated)' }}
        >
          <div className="flex items-center gap-1.5 min-w-0 font-medium">
            <Frame size={12} style={{ color: 'var(--accent)' }} className="shrink-0" />
            <span className="truncate">{title || 'Rendered Card'}</span>
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              className="p-1 rounded hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)' }}
              title={collapsed ? 'Expand card' : 'Collapse card'}
              onClick={() => setCollapsed((v) => !v)}
            >
              {collapsed ? <UnfoldVertical size={12} /> : <FoldVertical size={12} />}
            </button>
            <button
              type="button"
              className="p-1 rounded hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)' }}
              title="Download HTML"
              onClick={handleDownload}
            >
              <Download size={12} />
            </button>
            <button
              type="button"
              className="p-1 rounded hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)' }}
              title="Maximize view"
              onClick={() => setExpanded(true)}
            >
              <Scan size={12} />
            </button>
          </div>
        </div>
        {!collapsed && frameEl}
      </div>

      {expanded &&
        createPortal(
          <div
            className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
            {...expandedBackdrop}
          >
            <div
              className="w-full max-w-5xl rounded-2xl border overflow-hidden shadow-2xl"
              style={{ borderColor: 'var(--border-strong)', background: 'var(--bg)' }}
              onClick={(e) => e.stopPropagation()}
            >
              <div
                className="h-10 px-3 flex items-center justify-between border-b text-xs font-medium"
                style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-elevated)' }}
              >
                <span className="flex items-center gap-1.5">
                  <Frame size={13} style={{ color: 'var(--accent)' }} />
                  {title || 'Rendered Card'}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    className="p-1 rounded hover:bg-[var(--bg-hover)]"
                    onClick={() => setExpanded(false)}
                    title="Restore"
                  >
                    <Minimize2 size={14} />
                  </button>
                  <button
                    type="button"
                    className="p-1 rounded hover:bg-[var(--bg-hover)]"
                    onClick={() => setExpanded(false)}
                    title="Close"
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
              {frameEl}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
