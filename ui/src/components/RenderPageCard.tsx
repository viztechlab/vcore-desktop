import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Download, FoldVertical, Frame, Minimize2, Scan, UnfoldVertical, X } from 'lucide-react';
import { getApiBase, vcoreApi } from '../lib/api';
import { saveBlobDownload } from '../lib/downloads';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';

interface RenderPageCardProps {
  threadId?: string | null;
  /** Pre-resolved `/api/ai-cowork/fm/raw/<token>` base URL from ChatStage to avoid mount flicker. */
  rawBase?: string | null;
  title: string;
  html: string;
  /** Active question ID when vcore_render was called with waitForResponse: true. */
  pendingQuestionId?: string | null;
  /** Called when the user submits a response to a pending waitForResponse card. */
  onSubmitPending?: (questionId: string, answer: string) => void;
  /** Called when the user dismisses/cancels a pending waitForResponse card. */
  onDismissPending?: (questionId: string) => void;
  /** Called when an interactive action sends a follow-up message on a non-blocking card. */
  onSendMessage?: (text: string) => void;
  /** Persisted resolution state from tool result after a waitForResponse run completes. */
  statusBadge?: 'answered' | 'dismissed';
  /** Optional summary text of the submitted response. */
  submittedText?: string;
}

function formatInteractivePayload(value: unknown, label?: unknown): string {
  const lbl = typeof label === 'string' && label.trim() ? label.trim() : '';
  let body = '';
  if (typeof value === 'string') {
    body = value.trim();
  } else if (typeof value === 'number' || typeof value === 'boolean') {
    body = String(value);
  } else if (value !== null && value !== undefined) {
    try {
      body = JSON.stringify(value);
    } catch {
      body = String(value);
    }
  }
  if (lbl && body && lbl !== body) return `${lbl}: ${body}`;
  return body || lbl;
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

function resolveApiOrigin(): string {
  const base = getApiBase().trim().replace(/\/+$/, '');
  if (base) return base;
  if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
    return window.location.origin;
  }
  return '';
}

function rewriteSingleUrl(val: string, rawBase: string | null): string | null {
  const trimmed = val.trim();
  if (
    !trimmed ||
    trimmed.startsWith('#') ||
    /^(https?:|data:|blob:|mailto:|tel:|javascript:)/i.test(trimmed)
  ) {
    return null;
  }
  const origin = resolveApiOrigin();
  if (trimmed.startsWith('/api/')) {
    return origin ? `${origin}${trimmed}` : trimmed;
  }
  if (!rawBase) return null;
  let normalized = trimmed;
  if (/^file:\/\//i.test(normalized)) {
    normalized = normalized.replace(/^file:\/\/(?:localhost)?\//i, '');
    try {
      normalized = decodeURIComponent(normalized);
    } catch {
      // Keep raw string if percent-encoding is malformed.
    }
  }
  normalized = normalized.replace(/\\/g, '/').replace(/^\.\//, '');
  // Preserve Windows drive paths (e.g. X:/foo/bar.png) and strip only a single leading slash for workspace-relative paths.
  if (!/^[a-zA-Z]:\//.test(normalized)) {
    normalized = normalized.replace(/^\/+/, '');
  }
  const encoded = normalized
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `${rawBase}/${encoded}`;
}

function rewriteRelativeWorkspaceUrls(html: string, rawBase: string | null): string {
  const withAttrs = html.replace(
    /\b(src|href|poster)=(["'])([^"']+)\2/gi,
    (full, attr: string, quote: string, val: string) => {
      const next = rewriteSingleUrl(val, rawBase);
      return next ? `${attr}=${quote}${next}${quote}` : full;
    },
  );
  return withAttrs.replace(
    /url\(\s*(["']?)([^)"']+)\1\s*\)/gi,
    (full, quote: string, val: string) => {
      const next = rewriteSingleUrl(val, rawBase);
      return next ? `url(${quote}${next}${quote})` : full;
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
html{scrollbar-width:none;-ms-overflow-style:none}
html::-webkit-scrollbar,body::-webkit-scrollbar{display:none;width:0;height:0}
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

export function RenderPageCard({
  threadId,
  rawBase: rawBaseProp,
  title,
  html,
  pendingQuestionId,
  onSubmitPending,
  onDismissPending,
  onSendMessage,
  statusBadge,
  submittedText,
}: RenderPageCardProps) {
  const [fetchedRawBase, setFetchedRawBase] = useState<string | null>(null);
  const rawBase = rawBaseProp ?? fetchedRawBase;
  const [height, setHeight] = useState(DEFAULT_HEIGHT);
  const [collapsed, setCollapsed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [localStatus, setLocalStatus] = useState<'sent' | 'submitted' | 'dismissed' | null>(null);
  const closeExpanded = useMemo(() => () => setExpanded(false), []);
  const expandedBackdrop = useBackdropDismiss(closeExpanded);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const expandedIframeRef = useRef<HTMLIFrameElement>(null);
  const callbacksRef = useRef({
    pendingQuestionId,
    onSubmitPending,
    onDismissPending,
    onSendMessage,
  });

  useEffect(() => {
    callbacksRef.current = {
      pendingQuestionId,
      onSubmitPending,
      onDismissPending,
      onSendMessage,
    };
  }, [pendingQuestionId, onSubmitPending, onDismissPending, onSendMessage]);

  useEffect(() => {
    if (!threadId || rawBaseProp) return;
    let active = true;
    vcoreApi
      .getPreviewToken(threadId)
      .then((res) => {
        if (active && res?.token) {
          const origin = resolveApiOrigin();
          setFetchedRawBase(`${origin}/api/ai-cowork/fm/raw/${res.token}`);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [threadId, rawBaseProp]);

  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      const fromInline = iframeRef.current && ev.source === iframeRef.current.contentWindow;
      const fromModal = expandedIframeRef.current && ev.source === expandedIframeRef.current.contentWindow;
      if (!fromInline && !fromModal) return;
      const data = ev.data;
      if (!data || typeof data !== 'object') return;

      if (data.type === 'vcore-render-height' && typeof data.height === 'number') {
        // The expanded (lightbox) iframe must not resize the inline card:
        // it shares the same srcDoc bridge, so its ResizeObserver reports
        // the modal viewport height and would stretch the inline card to
        // MAX_HEIGHT on close.
        if (!fromInline) return;
        const clamped = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.ceil(data.height) + 4));
        setHeight(clamped);
        return;
      }

      const cb = callbacksRef.current;
      if (data.type === 'vcore-render-submit' || data.type === 'vcore-render-action') {
        const formatted = formatInteractivePayload(data.value ?? data.payload ?? data.text, data.label);
        if (!formatted) return;
        if (cb.pendingQuestionId && cb.onSubmitPending) {
          cb.onSubmitPending(cb.pendingQuestionId, formatted);
          setLocalStatus('submitted');
        } else if (cb.onSendMessage) {
          cb.onSendMessage(formatted);
          setLocalStatus('sent');
        }
        return;
      }

      if (data.type === 'vcore-render-send') {
        const text = formatInteractivePayload(data.text ?? data.value, data.label);
        if (!text) return;
        if (cb.pendingQuestionId && cb.onSubmitPending) {
          cb.onSubmitPending(cb.pendingQuestionId, text);
          setLocalStatus('submitted');
        } else if (cb.onSendMessage) {
          cb.onSendMessage(text);
          setLocalStatus('sent');
        }
        return;
      }

      if (data.type === 'vcore-render-cancel') {
        if (cb.pendingQuestionId && cb.onDismissPending) {
          cb.onDismissPending(cb.pendingQuestionId);
          setLocalStatus('dismissed');
        }
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  const srcDoc = useMemo(() => {
    const apiOrigin = resolveApiOrigin();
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
    const bridgeScript = `<script>
(function(){
  var api={
    submit:function(value,label){
      parent.postMessage({type:'vcore-render-submit',value:value,label:label},'*');
    },
    send:function(text){
      parent.postMessage({type:'vcore-render-send',text:String(text==null?'':text)},'*');
    },
    action:function(value,label){
      parent.postMessage({type:'vcore-render-action',value:value,label:label},'*');
    },
    cancel:function(){
      parent.postMessage({type:'vcore-render-cancel'},'*');
    }
  };
  window.vcore=api;
  window.openchamber=api;
  document.addEventListener('submit',function(e){
    var form=e.target;
    if(!form||!(form instanceof HTMLFormElement))return;
    e.preventDefault();
    try{
      var fd=new FormData(form);
      var out={};
      fd.forEach(function(v,k){
        if(Object.prototype.hasOwnProperty.call(out,k)){
          if(!Array.isArray(out[k]))out[k]=[out[k]];
          out[k].push(v);
        }else{
          out[k]=v;
        }
      });
      api.submit(out,form.getAttribute('data-label')||form.getAttribute('aria-label')||undefined);
    }catch(err){}
  });
  document.addEventListener('click',function(e){
    var el=e.target&&e.target.closest?e.target.closest('[data-vcore-submit],[data-vcore-send]'):null;
    if(!el)return;
    e.preventDefault();
    var sub=el.getAttribute('data-vcore-submit');
    if(sub!==null){
      api.submit(sub||el.textContent||'',el.getAttribute('data-vcore-label')||undefined);
      return;
    }
    var snd=el.getAttribute('data-vcore-send');
    if(snd!==null){
      api.send(snd||el.textContent||'');
    }
  });
  function sendHeight(){
    try{
      var h=Math.max(document.body.scrollHeight,document.documentElement.scrollHeight);
      parent.postMessage({type:'vcore-render-height',height:h},'*');
    }catch(e){}
  }
  window.addEventListener('load',sendHeight);
  document.addEventListener('load',sendHeight,true);
  document.addEventListener('error',sendHeight,true);
  document.addEventListener('loadedmetadata',sendHeight,true);
  if(window.ResizeObserver){new ResizeObserver(sendHeight).observe(document.body);}
  setTimeout(sendHeight,120);setTimeout(sendHeight,500);
})();
</script>`;
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>:root{${themeVars}}${BASE_CSS}</style>${bridgeScript}</head><body>${rewritten}</body></html>`;
  }, [html, rawBase]);

  const handleDownload = () => {
    const blob = new Blob([srcDoc], { type: 'text/html;charset=utf-8' });
    const name = `${(title || 'render').replace(/[^a-z0-9-_]+/gi, '-').toLowerCase()}.html`;
    void saveBlobDownload(blob, name);
  };

  const isPending = Boolean(pendingQuestionId);
  const isCollapsed = collapsed && !isPending;
  const resolvedState = isPending
    ? null
    : statusBadge ?? (localStatus === 'submitted' ? 'answered' : localStatus);

  const inlineFrameEl = (
    <iframe
      ref={iframeRef}
      title={title || 'Rendered Page'}
      srcDoc={srcDoc}
      sandbox="allow-scripts"
      className="w-full border-0 block bg-transparent"
      style={{ height }}
    />
  );

  const modalFrameEl = (
    <iframe
      ref={expandedIframeRef}
      title={title || 'Rendered Page'}
      srcDoc={srcDoc}
      sandbox="allow-scripts"
      className="w-full border-0 block bg-transparent"
      style={{ height: 'calc(90vh - 56px)' }}
    />
  );

  return (
    <>
      <div
        className="my-2 rounded-xl border overflow-hidden"
        style={{
          borderColor: isPending
            ? 'color-mix(in srgb, var(--warning, #f59e0b) 45%, var(--border-strong))'
            : 'var(--border-strong)',
          background: 'var(--bg-subtle)',
        }}
      >
        <div
          className="h-8 px-2.5 flex items-center justify-between gap-2 border-b text-[11.5px]"
          style={{
            borderColor: 'var(--border-muted)',
            background: isPending
              ? 'color-mix(in srgb, #facc15 10%, var(--bg-elevated))'
              : 'var(--bg-elevated)',
          }}
        >
          <div className="flex items-center gap-1.5 min-w-0 font-medium">
            <Frame size={12} style={{ color: 'var(--accent)' }} className="shrink-0" />
            <span className="truncate">{title || 'Rendered Card'}</span>
            {isPending && (
              <span
                className="px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0"
                style={{
                  background: 'color-mix(in srgb, #facc15 18%, transparent)',
                  color: 'var(--warning, #f59e0b)',
                }}
              >
                Waiting for response
              </span>
            )}
            {resolvedState === 'answered' && (
              <span
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0"
                style={{
                  background: 'color-mix(in srgb, var(--success, #22c55e) 15%, transparent)',
                  color: 'var(--success, #22c55e)',
                }}
                title={submittedText}
              >
                <Check size={10} />
                Submitted
              </span>
            )}
            {resolvedState === 'sent' && (
              <span
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0"
                style={{
                  background: 'color-mix(in srgb, var(--accent) 15%, transparent)',
                  color: 'var(--accent)',
                }}
              >
                <Check size={10} />
                Sent
              </span>
            )}
            {resolvedState === 'dismissed' && (
              <span
                className="px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0"
                style={{ background: 'var(--bg-hover)', color: 'var(--text-muted)' }}
              >
                Dismissed
              </span>
            )}
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            {isPending && pendingQuestionId && onDismissPending && (
              <button
                type="button"
                className="px-1.5 py-0.5 rounded text-[10.5px] font-medium hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-muted)' }}
                title="Dismiss interactive prompt"
                onClick={() => {
                  onDismissPending(pendingQuestionId);
                  setLocalStatus('dismissed');
                }}
              >
                Dismiss
              </button>
            )}
            <button
              type="button"
              className="p-1 rounded hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)' }}
              title={isCollapsed ? 'Expand card' : 'Collapse card'}
              onClick={() => setCollapsed((v) => !v)}
            >
              {isCollapsed ? <UnfoldVertical size={12} /> : <FoldVertical size={12} />}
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
        {!isCollapsed && inlineFrameEl}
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
              {modalFrameEl}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
