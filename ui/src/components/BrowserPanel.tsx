import {
  ArrowLeft,
  ArrowRight,
  Cloud,
  Database,
  ExternalLink,
  Globe,
  Keyboard,
  Laptop,
  Loader2,
  Minimize,
  Minus,
  MousePointer2,
  PenTool,
  Plus,
  RotateCcw,
  RotateCw,
  Scan,
  Send,
  Smartphone,
  SquareDashed,
  Tablet,
  TerminalSquare,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getApiBase, getWsBase, RemoteWorkspaceDto } from '../lib/api';
import { isTauriDesktop, nativeBrowser } from '../lib/tauri';
import { useIsMobile } from '../lib/use-viewport';
import { RemoteBrowser } from './RemoteBrowser';

interface BrowserPanelProps {
  workspaceId?: string;
  threadId: string | null;
  serverOnline: boolean;
  lane: 'native' | 'agent';
  onLaneChange: (lane: 'native' | 'agent') => void;
  remoteWorkspaces: RemoteWorkspaceDto[];
  visible: boolean;
  onClose?: () => void;
  onToggleExpand?: () => void;
  panelExpanded?: boolean;
  onAttachAnnotation?: (text: string) => void;
  externalOpenRequest?: { url: string; nonce: number } | null;
}

interface BrowserTab {
  id: string;
  title: string;
  url: string;
}

interface HistoryEntry {
  url: string;
  title: string;
  visitedAt: number;
}

type ViewportPreset = 'desktop' | 'tablet' | 'mobile';

const TABS_STORAGE_KEY = 'vcore.browser.tabs.v2';
const LEGACY_TABS_STORAGE_KEY = 'vcore.browser.tabs';
const HISTORY_STORAGE_KEY = 'vcore.browser.history';

function isLegacyOrSelfDefaultUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed === 'about:blank') return true;
  try {
    const parsed = new URL(trimmed);
    const isLocalhost =
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1';
    // Never auto-open the legacy hardcoded dev URL or the VCORE app's own origin on boot
    if (isLocalhost && (parsed.port === '5173' || parsed.port === '5174' || parsed.port === '8788')) {
      return true;
    }
    if (typeof window !== 'undefined' && window.location?.origin && parsed.origin === window.location.origin) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function readSavedTabs(): BrowserTab[] {
  try {
    // Clean up old v1 storage that defaulted to http://localhost:5173
    const legacy = window.localStorage.getItem(LEGACY_TABS_STORAGE_KEY);
    if (legacy) {
      window.localStorage.removeItem(LEGACY_TABS_STORAGE_KEY);
    }
    const raw = window.localStorage.getItem(TABS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const cleaned = parsed
          .filter((t) => t && typeof t.id === 'string' && typeof t.url === 'string')
          .map((t: BrowserTab) =>
            isLegacyOrSelfDefaultUrl(t.url)
              ? Object.assign({}, t, { title: 'New Tab', url: 'about:blank' })
              : t,
          );
        if (cleaned.length > 0) return cleaned;
      }
    }
  } catch {
    // ignore
  }
  return [{ id: 'tab-1', title: 'New Tab', url: 'about:blank' }];
}

function readHistory(): HistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore
  }
  return [];
}

function hostLabel(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return u.hostname || rawUrl;
  } catch {
    return rawUrl || 'New Tab';
  }
}

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'about:blank';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/.*)?$/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  if (/^[^\s]+\.[^\s]+/.test(trimmed) && !trimmed.includes(' ')) {
    return `https://${trimmed}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

function splitAddress(address: string): { scheme: string; host: string; rest: string } | null {
  const match = /^(https?:\/\/)?([^/?#\s]+)(.*)$/i.exec(address.trim());
  if (!match) return null;
  return { scheme: match[1] || '', host: match[2], rest: match[3] };
}

export function BrowserPanel(props: BrowserPanelProps) {
  if (props.lane === 'agent') {
    const id = props.workspaceId || '';
    return <RemoteBrowser key={props.threadId + ':' + id} thread={props.threadId || ''} workspace={id}
      name={props.remoteWorkspaces.find(r=>r.id===id)?.name || id}
      visible={props.visible && props.serverOnline} local={()=>props.onLaneChange('native')}
      expand={props.onToggleExpand} close={props.onClose} nonce={props.externalOpenRequest?.nonce}
      onAttachAnnotation={props.onAttachAnnotation} />;
  }
  return <InternalBrowserPanel {...props} />;
}

function InternalBrowserPanel({
  serverOnline,
  lane,
  onLaneChange,
  remoteWorkspaces,
  workspaceId,
  visible,
  onClose,
  onToggleExpand,
  panelExpanded = false,
  onAttachAnnotation,
  externalOpenRequest,
}: BrowserPanelProps) {
  const isTauri = isTauriDesktop();
  const isMobileScreen = useIsMobile();
  const [tabs, setTabs] = useState<BrowserTab[]>(() => readSavedTabs());
  const [activeTabId, setActiveTabId] = useState<string>(() => readSavedTabs()[0]?.id || 'tab-1');
  const [urlInput, setUrlInput] = useState<string>(() => {
    const u = readSavedTabs()[0]?.url || 'about:blank';
    return u === 'about:blank' ? '' : u;
  });
  const [history, setHistory] = useState<HistoryEntry[]>(() => readHistory());
  const [addressFocused, setAddressFocused] = useState(false);
  const [activeSuggestion, setActiveSuggestion] = useState(-1);
  const [zoom, setZoom] = useState(1);
  const [deviceBarOpen, setDeviceBarOpen] = useState(false);
  const [annotating, setAnnotating] = useState(false);
  const [annotateMode, setAnnotateMode] = useState<'element' | 'region' | 'draw'>('element');
  const [annotateNote, setAnnotateNote] = useState('');
  const [viewportPreset, setViewportPreset] = useState<ViewportPreset>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'mobile' : 'desktop',
  );
  const [customWidth, setCustomWidth] = useState<string>('1280');
  const [nativeError, setNativeError] = useState<string | null>(null);

  const [cdpConnecting, setCdpConnecting] = useState(false);
  const [cdpConnected, setCdpConnected] = useState(false);
  const [cdpError, setCdpError] = useState<string | null>(null);
  const [mobileInputOpen, setMobileInputOpen] = useState(false);
  const [mobileInputText, setMobileInputText] = useState('');

  const viewportRef = useRef<HTMLDivElement | null>(null);

  const cdpCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cdpWsRef = useRef<WebSocket | null>(null);
  const touchStateRef = useRef<{ x: number; y: number; startX: number; startY: number; moved: boolean } | null>(null);
  const openedNativeTabs = useRef<Set<string>>(new Set());
  const openingNativeTabs = useRef<Set<string>>(new Set());

  const activeTab = tabs.find((t) => t.id === activeTabId) || tabs[0];
  const isBlankTab = !activeTab?.url || activeTab.url === 'about:blank';
  const cdpDims = useMemo(() => {
    if (viewportPreset === 'mobile') return { width: 390, height: 844, mobile: true };
    if (viewportPreset === 'tablet') return { width: 768, height: 1024, mobile: true };
    const w = Math.max(480, Math.min(1920, Number(customWidth) || 1280));
    return { width: w, height: 800, mobile: false };
  }, [viewportPreset, customWidth]);

  useEffect(() => {
    try {
      window.localStorage.setItem(TABS_STORAGE_KEY, JSON.stringify(tabs));
    } catch {
      // ignore
    }
  }, [tabs]);

  useEffect(() => {
    try {
      window.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(history.slice(0, 60)));
    } catch {
      // ignore
    }
  }, [history]);



  const activeTabUrl = activeTab?.url;
  const tabUrlKey = `${activeTabId}|${activeTabUrl ?? ''}`;
  const [prevTabUrlKey, setPrevTabUrlKey] = useState(tabUrlKey);
  if (prevTabUrlKey !== tabUrlKey) {
    setPrevTabUrlKey(tabUrlKey);
    if (activeTabUrl !== undefined) setUrlInput(activeTabUrl === 'about:blank' ? '' : activeTabUrl);
  }

  const recordHistory = (url: string, title?: string) => {
    if (!url || url === 'about:blank') return;
    setHistory((prev) => {
      const filtered = prev.filter((h) => h.url !== url);
      return [{ url, title: title || hostLabel(url), visitedAt: Date.now() }, ...filtered].slice(0, 60);
    });
  };

  const extOpenNonce = externalOpenRequest?.nonce;
  const [prevExtOpenNonce, setPrevExtOpenNonce] = useState<number | undefined>(undefined);
  if (extOpenNonce !== undefined && prevExtOpenNonce !== extOpenNonce && externalOpenRequest?.url) {
    setPrevExtOpenNonce(extOpenNonce);
    const clean = normalizeUrl(externalOpenRequest.url);
    const title = hostLabel(clean);
    const existing = tabs.find((t) => t.url === clean);
    if (existing) {
      setActiveTabId(existing.id);
      setUrlInput(clean);
    } else {
      const id = `tab-ext-${extOpenNonce}`;
      setTabs((prev) => [...prev, { id, title, url: clean }]);
      setActiveTabId(id);
      setUrlInput(clean);
    }
    recordHistory(clean, title);
  }

  // Poll live URL from the native WebView2 child window so clicking links updates the address bar.
  useEffect(() => {
    if (!isTauri || lane !== 'native' || !visible || !activeTabId || isBlankTab) return;
    const timer = window.setInterval(() => {
      if (!openedNativeTabs.current.has(activeTabId)) return;
      nativeBrowser
        .info(activeTabId)
        .then((info) => {
          if (!info?.url || info.url === 'about:blank') return;
          const label = hostLabel(info.url);
          setTabs((prev) =>
            prev.map((t) =>
              t.id === activeTabId && t.url !== info.url
                ? { ...t, url: info.url, title: label }
                : t,
            ),
          );
          setUrlInput((cur) => (addressFocused ? cur : cur === activeTabUrl ? info.url : cur));
          recordHistory(info.url, label);
        })
        .catch(() => undefined);
    }, 1200);
    return () => window.clearInterval(timer);
  }, [isTauri, lane, visible, activeTabId, activeTabUrl, isBlankTab, addressFocused]);

  const clearElementPicker = () => {
    if (!isTauriDesktop()) return;
    nativeBrowser.eval(
      activeTabId,
      `(function(){if(window.__vcoreAnnotateCleanup){window.__vcoreAnnotateCleanup();window.__vcoreAnnotateCleanup=null;}})()`,
    ).catch(() => undefined);
  };

  const injectElementPicker = () => {
    if (!isTauriDesktop()) return;
    nativeBrowser.eval(
      activeTabId,
      `(function(){
        if(window.__vcoreAnnotateCleanup) window.__vcoreAnnotateCleanup();
        var box=document.createElement('div');
        box.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #f59e0b;background:rgba(245,158,11,0.14);border-radius:3px;transition:all 60ms ease;';
        document.body.appendChild(box);
        function sel(el){
          if(!el||!el.tagName) return '';
          if(el.id) return '#'+el.id;
          var cls=(typeof el.className==='string'&&el.className.trim())?'.'+el.className.trim().split(/\\s+/).slice(0,2).join('.'):'';
          return el.tagName.toLowerCase()+cls;
        }
        function onMove(e){
          var el=document.elementFromPoint(e.clientX,e.clientY);
          if(!el||el===box) return;
          var r=el.getBoundingClientRect();
          box.style.left=r.left+'px';box.style.top=r.top+'px';box.style.width=r.width+'px';box.style.height=r.height+'px';
        }
        function onClick(e){
          e.preventDefault();e.stopPropagation();
          var el=document.elementFromPoint(e.clientX,e.clientY);
          if(el&&el!==box){
            var txt=(el.innerText||'').trim().slice(0,120).replace(/\\s+/g,' ');
            var info='Element: '+sel(el)+(txt?' | Text: "'+txt+'"':'');
            try{navigator.clipboard.writeText(info);}catch(err){}
          }
          cleanup();
        }
        function onKey(e){if(e.key==='Escape') cleanup();}
        function cleanup(){
          document.removeEventListener('mousemove',onMove,true);
          document.removeEventListener('click',onClick,true);
          document.removeEventListener('keydown',onKey,true);
          if(box.parentNode) box.parentNode.removeChild(box);
          window.__vcoreAnnotateCleanup=null;
        }
        document.addEventListener('mousemove',onMove,true);
        document.addEventListener('click',onClick,true);
        document.addEventListener('keydown',onKey,true);
        window.__vcoreAnnotateCleanup=cleanup;
      })()`,
    ).catch(() => undefined);
  };

  const toggleAnnotate = () => {
    const next = !annotating;
    setAnnotating(next);
    if (next && annotateMode === 'element') {
      injectElementPicker();
    } else if (!next) {
      clearElementPicker();
    }
  };

  const handleAttachAnnotation = async () => {
    if (!activeTab) return;
    let picked = '';
    try {
      const clip = await navigator.clipboard.readText();
      if (clip && clip.startsWith('Element: ')) picked = clip.trim();
    } catch {
      // clipboard read may be unavailable
    }
    const lines = [
      `[Browser Annotation - INTERNAL BROWSER (via: "local") · ${annotateMode.toUpperCase()}]`,
      `URL: ${activeTab.url}`,
      picked ? picked : null,
      annotateNote.trim() ? `Note: ${annotateNote.trim()}` : null,
    ].filter(Boolean);
    onAttachAnnotation?.(lines.join('\n'));
    setAnnotateNote('');
    setAnnotating(false);
    clearElementPicker();
  };

  // Hide native webview while address autocomplete dropdown is open so the dropdown sits above it.
  const suggestions = useMemo(() => {
    const q = urlInput.trim().toLowerCase();
    if (!q) return history.slice(0, 6);
    return history
      .filter((h) => h.url.toLowerCase().includes(q) || h.title.toLowerCase().includes(q))
      .slice(0, 6);
  }, [history, urlInput]);

  const dropdownVisible = addressFocused && suggestions.length > 0;

  // Lane A: Native Tauri Child WebView2 bounds + lifecycle sync
  useEffect(() => {
    if (!isTauri) return;
    const el = viewportRef.current;
    if (!el || lane !== 'native' || !visible || !activeTab || isBlankTab || dropdownVisible) {
      openedNativeTabs.current.forEach((tid) => {
        nativeBrowser.bounds(tid, { x: 0, y: 0, width: 100, height: 100 }, false).catch(() => undefined);
      });
      return;
    }

    let cancelled = false;
    let lastSent = '';
    const computeVisibleRect = () => {
      const r = el.getBoundingClientRect();
      // Intersect against clipping ancestors (like CollapsibleWidth while sliding open)
      // and the window viewport so the native HWND never overflows or drifts off-panel.
      let left = Math.max(0, r.left);
      let top = Math.max(0, r.top);
      let right = Math.min(window.innerWidth, r.right);
      let bottom = Math.min(window.innerHeight, r.bottom);
      let cur: HTMLElement | null = el.parentElement;
      while (cur && cur !== document.body) {
        const style = window.getComputedStyle(cur);
        if (
          style.overflow === 'hidden' ||
          style.overflowX === 'hidden' ||
          style.overflowY === 'hidden' ||
          style.overflow === 'clip'
        ) {
          const cr = cur.getBoundingClientRect();
          left = Math.max(left, cr.left);
          top = Math.max(top, cr.top);
          right = Math.min(right, cr.right);
          bottom = Math.min(bottom, cr.bottom);
        }
        cur = cur.parentElement;
      }
      const docZoom = parseFloat(document.documentElement.dataset.zoom || '1') || 1;
      return {
        x: Math.round(left * docZoom),
        y: Math.round(top * docZoom),
        width: Math.round(Math.max(0, right - left) * docZoom),
        height: Math.round(Math.max(0, bottom - top) * docZoom),
      };
    };

    const syncBounds = async (force = false) => {
      if (cancelled) return;
      const rect = computeVisibleRect();
      if (rect.width < 80 || rect.height < 60) {
        if (openedNativeTabs.current.has(activeTab.id)) {
          lastSent = 'hidden';
          await nativeBrowser.bounds(activeTab.id, { x: 0, y: 0, width: 100, height: 100 }, false).catch(() => undefined);
        }
        return;
      }
      const sig = `${activeTab.id}:${rect.x},${rect.y},${rect.width},${rect.height}`;
      if (!force && sig === lastSent && openedNativeTabs.current.has(activeTab.id)) {
        return;
      }
      lastSent = sig;

      if (!openedNativeTabs.current.has(activeTab.id)) {
        if (openingNativeTabs.current.has(activeTab.id)) return;
        openingNativeTabs.current.add(activeTab.id);
        try {
          await nativeBrowser.open(activeTab.id, activeTab.url, rect);
          if (cancelled) return;
          openedNativeTabs.current.add(activeTab.id);
          setNativeError(null);
          if (zoom !== 1) await nativeBrowser.zoom(activeTab.id, zoom).catch(() => undefined);
        } catch (err) {
          if (!cancelled) {
            setNativeError(err instanceof Error ? err.message : String(err));
          }
        } finally {
          openingNativeTabs.current.delete(activeTab.id);
        }
      } else {
        await nativeBrowser.bounds(activeTab.id, rect, true).catch((err) => {
          if (!cancelled) setNativeError(err instanceof Error ? err.message : String(err));
        });
      }
      openedNativeTabs.current.forEach((tid) => {
        if (tid !== activeTab.id) {
          nativeBrowser.bounds(tid, rect, false).catch(() => undefined);
        }
      });
    };

    void syncBounds(true);

    // Track position & size smoothly while CollapsibleWidth / CSS transitions animate (~400ms)
    let rafId = 0;
    const animStart = performance.now();
    const animLoop = () => {
      if (cancelled) return;
      void syncBounds();
      if (performance.now() - animStart < 450) {
        rafId = window.requestAnimationFrame(animLoop);
      }
    };
    rafId = window.requestAnimationFrame(animLoop);

    // Also catch sidebar toggles, panel splitter drags, and zoom changes that move (x, y)
    // without changing `el`'s own width/height.
    const ro = new ResizeObserver(() => {
      void syncBounds();
    });
    ro.observe(el);
    if (document.body) ro.observe(document.body);
    const onResizeOrTransition = () => {
      void syncBounds();
    };
    window.addEventListener('resize', onResizeOrTransition);
    window.addEventListener('transitionend', onResizeOrTransition, true);
    const driftTimer = window.setInterval(() => {
      void syncBounds();
    }, 220);

    const opened = openedNativeTabs.current;
    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      window.clearInterval(driftTimer);
      ro.disconnect();
      window.removeEventListener('resize', onResizeOrTransition);
      window.removeEventListener('transitionend', onResizeOrTransition, true);
      if (opened.has(activeTab.id)) {
        nativeBrowser.bounds(activeTab.id, { x: 0, y: 0, width: 100, height: 100 }, false).catch(() => undefined);
      }
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- native bounds sync intentionally ignores zoom/tab object churn
  }, [isTauri, lane, visible, activeTabId, activeTab?.url, isBlankTab, dropdownVisible, viewportPreset, customWidth, deviceBarOpen, annotating, panelExpanded]);

  // Cleanup native webviews on component unmount
  useEffect(() => {
    const opened = openedNativeTabs.current;
    return () => {
      if (!isTauri) return;
      opened.forEach((tid) => {
        nativeBrowser.close(tid).catch(() => undefined);
      });
    };
  }, [isTauri]);

  const cdpActive = !isTauri && lane === 'native' && visible && serverOnline && Boolean(activeTab) && !isBlankTab;
  const cdpResetKey = `${cdpActive ? 1 : 0}|${activeTab?.id ?? ''}`;
  const [prevCdpResetKey, setPrevCdpResetKey] = useState(cdpResetKey);
  if (prevCdpResetKey !== cdpResetKey) {
    setPrevCdpResetKey(cdpResetKey);
    if (!cdpActive) {
      setCdpConnecting(false);
      setCdpConnected(false);
    } else {
      setCdpConnecting(true);
      setCdpError(null);
    }
  }
  // Host CDP Screencast Live Stream (used automatically in Web / Mobile Pairing)
  useEffect(() => {
    if (!cdpActive || !activeTab) return;
    let closed = false;
    const params = new URLSearchParams({
      tab: activeTab.id,
      w: String(cdpDims.width),
      h: String(cdpDims.height),
      mobile: String(cdpDims.mobile),
      url: activeTab.url,
    });
    const pairToken = window.localStorage.getItem('vcore.pairToken') || '';
    if (pairToken) params.set('token', pairToken);

    const ws = new WebSocket(`${getWsBase()}/api/browser/cdp/ws?${params.toString()}`);
    ws.binaryType = 'blob';
    cdpWsRef.current = ws;

    ws.addEventListener('open', () => {
      if (closed) return;
      setCdpConnected(true);
    });

    ws.addEventListener('message', async (ev) => {
      if (closed) return;
      if (ev.data instanceof Blob) {
        const canvas = cdpCanvasRef.current;
        if (!canvas) return;
        const bmp = await createImageBitmap(ev.data).catch(() => null);
        if (!bmp || closed || !cdpCanvasRef.current) return;
        const ctx = cdpCanvasRef.current.getContext('2d');
        if (ctx) {
          if (cdpCanvasRef.current.width !== bmp.width) cdpCanvasRef.current.width = bmp.width;
          if (cdpCanvasRef.current.height !== bmp.height) cdpCanvasRef.current.height = bmp.height;
          ctx.drawImage(bmp, 0, 0);
        }
        bmp.close();
        setCdpConnecting(false);
        return;
      }
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data) as {
            type?: string;
            message?: string;
            url?: string;
            title?: string;
          };
          if (msg.type === 'ready') {
            setCdpConnecting(false);
            setCdpConnected(true);
          } else if (msg.type === 'error') {
            setCdpConnecting(false);
            setCdpError(msg.message || 'Host CDP browser error.');
          } else if (msg.type === 'meta' && msg.url && msg.url !== 'about:blank') {
            const label = msg.title?.trim() || hostLabel(msg.url);
            setTabs((prev) =>
              prev.map((t) =>
                t.id === activeTab.id && (t.url !== msg.url || t.title !== label)
                  ? { ...t, url: msg.url!, title: label }
                  : t,
              ),
            );
            setUrlInput((cur) => (addressFocused ? cur : msg.url!));
            recordHistory(msg.url, label);
          }
        } catch {
          // ignore malformed control frame
        }
      }
    });

    ws.addEventListener('error', () => {
      if (closed) return;
      setCdpConnecting(false);
      setCdpConnected(false);
      setCdpError('Host browser live stream disconnected.');
    });

    ws.addEventListener('close', () => {
      if (closed) return;
      setCdpConnected(false);
      setCdpConnecting(false);
    });

    return () => {
      closed = true;
      if (cdpWsRef.current === ws) cdpWsRef.current = null;
      ws.close();
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- CDP WebSocket reconnects only on tab/visibility change; resize effect handles dims
  }, [isTauri, lane, visible, serverOnline, activeTab?.id, isBlankTab]);

  // Keep CDP viewport synced if device preset changes while connected
  useEffect(() => {
    const ws = cdpWsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: 'resize',
        width: cdpDims.width,
        height: cdpDims.height,
        mobile: cdpDims.mobile,
      }),
    );
  }, [cdpDims.width, cdpDims.height, cdpDims.mobile]);

  async function navigateTo(target: string) {
    const clean = normalizeUrl(target);
    const title = clean === 'about:blank' ? 'New Tab' : hostLabel(clean);
    setUrlInput(clean === 'about:blank' ? '' : clean);
    setAddressFocused(false);
    setActiveSuggestion(-1);
    setNativeError(null);
    setCdpError(null);
    setTabs((prev) => prev.map((t) => (t.id === activeTabId ? { ...t, url: clean, title } : t)));
    recordHistory(clean, title);

    if (isTauri && lane === 'native') {
      if (openedNativeTabs.current.has(activeTabId)) {
        await nativeBrowser.navigate(activeTabId, clean).catch((err) => {
          setNativeError(err instanceof Error ? err.message : String(err));
        });
      }
    } else if (!isTauri && lane === 'native' && cdpWsRef.current?.readyState === WebSocket.OPEN) {
      cdpWsRef.current.send(JSON.stringify({ type: 'goto', url: clean }));
    }

  }

  function addTab(url = 'about:blank') {
    const id = `tab-${Date.now()}`;
    setTabs((prev) => [...prev, { id, title: url === 'about:blank' ? 'New Tab' : hostLabel(url), url }]);
    setActiveTabId(id);
  }

  function closeTab(id: string) {
    if (!isTauri && serverOnline) {
      const token = window.localStorage.getItem('vcore.accessToken');
      const pairToken = window.localStorage.getItem('vcore.pairToken');
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token || pairToken) headers.Authorization = `Bearer ${token || pairToken}`;
      if (pairToken) headers['X-Vcore-Pair-Token'] = pairToken;
      void fetch(`${getApiBase()}/api/browser/cdp/close`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ tab: id }),
      }).catch(() => undefined);
    }
    if (tabs.length === 1) {
      if (isTauri) {
        openedNativeTabs.current.delete(id);
        void nativeBrowser.close(id);
      }
      setTabs([{ id: 'tab-1', title: 'New Tab', url: 'about:blank' }]);
      setActiveTabId('tab-1');
      setUrlInput('');
      onClose?.();
      return;
    }
    setTabs((prev) => {
      const next = prev.filter((t) => t.id !== id);
      if (activeTabId === id) setActiveTabId(next[0].id);
      return next;
    });
    if (isTauri) {
      openedNativeTabs.current.delete(id);
      nativeBrowser.close(id).catch(() => undefined);
    }
  }

  function adjustZoom(delta: number | 'reset') {
    const next = delta === 'reset' ? 1 : Math.max(0.5, Math.min(2.5, Number((zoom + delta).toFixed(2))));
    setZoom(next);
    if (isTauri && lane === 'native') {
      nativeBrowser.zoom(activeTabId, next).catch(() => undefined);
    }
  }

  function sendBrowserNav(action: 'back' | 'forward' | 'reload' | 'hard-reload' | 'clear-cookies' | 'clear-cache') {
    if (isTauri) {
      void nativeBrowser.nav(activeTabId, action);
      return;
    }
    if (cdpWsRef.current?.readyState === WebSocket.OPEN) {
      cdpWsRef.current.send(JSON.stringify({ type: 'nav', action }));
    }
  }

  function mapClientToCdp(clientX: number, clientY: number) {
    const canvas = cdpCanvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const r = canvas.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return { x: 0, y: 0 };
    const x = Math.max(0, Math.min(canvas.width, ((clientX - r.left) / r.width) * canvas.width));
    const y = Math.max(0, Math.min(canvas.height, ((clientY - r.top) / r.height) * canvas.height));
    return { x, y };
  }

  function sendCdpEvent(payload: Record<string, unknown>) {
    const ws = cdpWsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  const presetWidth =
    viewportPreset === 'mobile'
      ? '390px'
      : viewportPreset === 'tablet'
        ? '768px'
        : deviceBarOpen && Number(customWidth) >= 240
          ? `${Math.min(2400, Number(customWidth))}px`
          : '100%';

  const split = !addressFocused ? splitAddress(urlInput) : null;
  const zoomPercent = Math.round(zoom * 100);

  return (
    <div className="flex-1 flex flex-col min-h-0 text-xs" style={{ background: 'var(--bg)' }}>
      {/* Row 1: OpenChamber slim tab bar integrated as panel header */}
      <div
        className="h-9 min-h-9 flex items-center justify-between border-b shrink-0 select-none"
        style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-sidebar)' }}
      >
        <div className="flex items-stretch h-full min-w-0 flex-1 overflow-x-auto">
          {tabs.map((t) => {
            const active = t.id === activeTabId;
            return (
              <div
                key={t.id}
                onClick={() => setActiveTabId(t.id)}
                title={t.url}
                className="group flex items-center gap-1.5 px-2.5 h-full border-r cursor-pointer shrink-0 max-w-[160px] transition-colors"
                style={{
                  background: active ? 'var(--bg)' : 'transparent',
                  borderColor: 'var(--border-muted)',
                  borderTop: active ? '2px solid #f59e0b' : '2px solid transparent',
                  color: active ? 'var(--text)' : 'var(--text-muted)',
                }}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(t.id);
                  }}
                  title="Close tab"
                  className="opacity-55 hover:opacity-100 shrink-0 p-0.5 rounded hover:bg-[var(--bg-hover)]"
                >
                  <X size={10} />
                </button>
                <span className="truncate text-[11.5px] font-medium">{t.title || 'New Tab'}</span>
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-1 px-1.5 shrink-0">
          {workspaceId && (
            <div
              className="inline-flex items-center rounded-full p-0.5 border text-[11px] shrink-0"
              style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
              role="group"
              aria-label="Browser target"
            >
              <button
                type="button"
                onClick={() => onLaneChange('native')}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium transition-colors"
                style={
                  lane === 'native'
                    ? { background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }
                    : { color: 'var(--text-muted)' }
                }
                title="Internal desktop browser on this computer"
              >
                <Laptop size={11} />
                <span>Local</span>
              </button>
              <button
                type="button"
                onClick={() => onLaneChange('agent')}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium transition-colors"
                style={
                  lane === 'agent'
                    ? { background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }
                    : { color: 'var(--text-muted)' }
                }
                title={`Switch to Remote Browser (${remoteWorkspaces.find((r) => r.id === workspaceId)?.name || 'Remote PC'})`}
              >
                <Cloud size={11} />
                <span>Remote</span>
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => addTab()}
            title="New Tab"
            className="p-1 rounded hover:bg-[var(--bg-hover)] transition-colors"
            style={{ color: 'var(--text-muted)' }}
          >
            <Plus size={14} />
          </button>
          {onToggleExpand && (
            <button
              type="button"
              onClick={onToggleExpand}
              title={panelExpanded ? 'Minimize' : 'Maximize'}
              aria-label={panelExpanded ? 'Minimize' : 'Maximize'}
              className="p-1 rounded hover:bg-[var(--bg-hover)] transition-colors"
              style={{ color: 'var(--text-muted)' }}
            >
              {panelExpanded ? <Minimize className="h-3.5 w-3.5" /> : <Scan className="h-3.5 w-3.5" />}
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              title="Close panel"
              aria-label="Close panel"
              className="p-1 rounded hover:bg-[var(--bg-hover)] transition-colors"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Compact browser toolbar (adapts cleanly to phone & desktop) */}
      <div
        className="flex items-center gap-1 sm:gap-1.5 px-2 py-1.5 border-b shrink-0 relative z-20"
        style={{ borderColor: 'var(--border-muted)', background: 'var(--bg)' }}
      >
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            title="Back"
            className="p-1 rounded hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-muted)' }}
            onClick={() => sendBrowserNav('back')}
          >
            <ArrowLeft size={13} />
          </button>
          <button
            type="button"
            title="Forward"
            className="p-1 rounded hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-muted)' }}
            onClick={() => sendBrowserNav('forward')}
          >
            <ArrowRight size={13} />
          </button>
          <button
            type="button"
            title="Reload"
            className="p-1 rounded hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-muted)' }}
            onClick={() => sendBrowserNav('reload')}
          >
            <RotateCw size={13} />
          </button>
          {!isMobileScreen && (
            <button
              type="button"
              title="Hard reload"
              className="p-1 rounded hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)' }}
              onClick={() => sendBrowserNav('hard-reload')}
            >
              <RotateCcw size={13} />
            </button>
          )}
        </div>

        {/* Rounded pill address bar with host highlight & history suggestions */}
        <form
          className="relative flex-1 min-w-0"
          onSubmit={(e) => {
            e.preventDefault();
            void navigateTo(urlInput);
          }}
        >
          <input
            value={urlInput}
            onChange={(e) => {
              setUrlInput(e.target.value);
              setActiveSuggestion(-1);
            }}
            onFocus={(e) => {
              setAddressFocused(true);
              e.currentTarget.select();
            }}
            onBlur={() => {
              window.setTimeout(() => setAddressFocused(false), 120);
            }}
            onKeyDown={(e) => {
              if (!dropdownVisible) return;
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const step = e.key === 'ArrowDown' ? 1 : -1;
                setActiveSuggestion((cur) => {
                  const next = cur + step;
                  if (next < -1) return suggestions.length - 1;
                  if (next >= suggestions.length) return -1;
                  return next;
                });
              } else if (e.key === 'Enter' && activeSuggestion >= 0) {
                e.preventDefault();
                const chosen = suggestions[activeSuggestion];
                if (chosen) void navigateTo(chosen.url);
              } else if (e.key === 'Escape') {
                setAddressFocused(false);
              }
            }}
            spellCheck={false}
            autoComplete="off"
            placeholder="Search or enter address…"
            className={`h-7 w-full rounded-full px-3.5 text-[11.5px] font-mono outline-none border ${
              zoomPercent !== 100 ? 'pr-12' : ''
            } ${split ? 'text-transparent' : ''}`}
            style={{
              background: 'var(--input-bg)',
              borderColor: addressFocused ? 'var(--input-border-focus)' : 'var(--input-border)',
              color: split ? 'transparent' : 'var(--text)',
            }}
          />
          {split && (
            <span
              aria-hidden="true"
              className={`pointer-events-none absolute inset-y-0 left-0 flex items-center overflow-hidden px-3.5 text-[11.5px] font-mono ${
                zoomPercent !== 100 ? 'right-12' : 'right-0'
              }`}
            >
              <span className="truncate">
                <span style={{ color: 'var(--text-dim)' }}>{split.scheme}</span>
                <span style={{ color: 'var(--text)' }}>{split.host}</span>
                <span style={{ color: 'var(--text-dim)' }}>{split.rest}</span>
              </span>
            </span>
          )}
          {zoomPercent !== 100 && (
            <button
              type="button"
              onClick={() => adjustZoom('reset')}
              title="Reset zoom"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded-full text-[10px] font-mono hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)', background: 'var(--bg-elevated)' }}
            >
              {zoomPercent}%
            </button>
          )}
          {dropdownVisible && (
            <div
              className="absolute left-0 right-0 top-8 z-50 rounded-lg border py-1 shadow-xl"
              style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)' }}
            >
              {suggestions.map((item, idx) => (
                <div
                  key={item.url}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    void navigateTo(item.url);
                  }}
                  className="flex items-center justify-between gap-2 px-3 py-1.5 cursor-pointer text-[11px]"
                  style={{
                    background: idx === activeSuggestion ? 'var(--bg-active)' : 'transparent',
                  }}
                >
                  <div className="min-w-0 truncate">
                    <span className="font-medium mr-1.5">{item.title}</span>
                    <span className="font-mono opacity-60">{item.url}</span>
                  </div>
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setHistory((prev) => prev.filter((h) => h.url !== item.url));
                    }}
                    className="opacity-50 hover:opacity-100 shrink-0"
                    title="Remove from history"
                  >
                    <X size={10} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </form>

        {/* Right compact action icons */}
        <div className="flex items-center gap-0.5 shrink-0">
          {isTauri && !isMobileScreen && (
            <>
              <button
                type="button"
                title="Zoom out"
                className="p-1 rounded hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-muted)' }}
                onClick={() => adjustZoom(-0.1)}
              >
                <Minus size={13} />
              </button>
              <button
                type="button"
                title="Zoom in"
                className="p-1 rounded hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-muted)' }}
                onClick={() => adjustZoom(0.1)}
              >
                <Plus size={13} />
              </button>
            </>
          )}
          <button
            type="button"
            title="Clear cookies & site storage"
            className="p-1 rounded hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-muted)' }}
            onClick={() => sendBrowserNav('clear-cookies')}
          >
            <Trash2 size={13} />
          </button>
          {!isMobileScreen && (
            <button
              type="button"
              title="Clear cache & reload"
              className="p-1 rounded hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)' }}
              onClick={() => sendBrowserNav('clear-cache')}
            >
              <Database size={13} />
            </button>
          )}
          <button
            type="button"
            title="Toggle device viewport"
            className="p-1 rounded hover:bg-[var(--bg-hover)]"
            style={
              deviceBarOpen
                ? { background: 'var(--bg-active)', color: 'var(--text)' }
                : { color: 'var(--text-muted)' }
            }
            onClick={() => setDeviceBarOpen((v) => !v)}
          >
            <Smartphone size={13} />
          </button>
          {!isTauri && (
            <button
              type="button"
              title="Send text / mobile keyboard"
              className="p-1 rounded hover:bg-[var(--bg-hover)]"
              style={
                mobileInputOpen
                  ? { background: 'var(--bg-active)', color: 'var(--text)' }
                  : { color: 'var(--text-muted)' }
              }
              onClick={() => setMobileInputOpen((v) => !v)}
            >
              <Keyboard size={13} />
            </button>
          )}
          {isTauri && (
            <>
              <button
                type="button"
                title="Annotate page (attach element/note to chat)"
                className="p-1 rounded hover:bg-[var(--bg-hover)]"
                style={
                  annotating
                    ? { background: '#f59e0b2a', color: '#f59e0b' }
                    : { color: 'var(--text-muted)' }
                }
                onClick={toggleAnnotate}
              >
                <PenTool size={13} />
              </button>
              <button
                type="button"
                title="Toggle Developer Tools"
                className="p-1 rounded hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-muted)' }}
                onClick={() => nativeBrowser.devtools(activeTabId)}
              >
                <TerminalSquare size={13} />
              </button>
            </>
          )}
          <button
            type="button"
            title="Open in external browser"
            className="p-1 rounded hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-muted)' }}
            onClick={() => {
              if (!activeTab || isBlankTab) return;
              if (isTauri) void nativeBrowser.openExternal(activeTab.url);
              else window.open(activeTab.url, '_blank', 'noreferrer');
            }}
          >
            <ExternalLink size={13} />
          </button>
        </div>
      </div>

      {/* Mobile / Remote Keyboard Helper Bar */}
      {!isTauri && lane === 'native' && mobileInputOpen && !isBlankTab && (
        <form
          className="flex items-center gap-1.5 px-2.5 py-1.5 border-b shrink-0"
          style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
          onSubmit={(e) => {
            e.preventDefault();
            if (mobileInputText) {
              sendCdpEvent({ type: 'text', text: mobileInputText });
              setMobileInputText('');
            }
            sendCdpEvent({ type: 'key', action: 'down', key: 'Enter', code: 'Enter' });
            sendCdpEvent({ type: 'key', action: 'up', key: 'Enter', code: 'Enter' });
          }}
        >
          <input
            value={mobileInputText}
            onChange={(e) => setMobileInputText(e.target.value)}
            placeholder="Tap a field on the page, type here & press Send…"
            className="flex-1 h-7 px-2.5 rounded-md border outline-none text-xs"
            style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
          />
          <button
            type="submit"
            className="h-7 px-2.5 rounded-md text-[11px] font-medium shrink-0"
            style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
          >
            Send
          </button>
          <button
            type="button"
            onClick={() => {
              sendCdpEvent({ type: 'key', action: 'down', key: 'Backspace', code: 'Backspace' });
              sendCdpEvent({ type: 'key', action: 'up', key: 'Backspace', code: 'Backspace' });
            }}
            className="h-7 px-2 rounded-md border text-[11px] shrink-0 hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
          >
            Del
          </button>
        </form>
      )}

      {/* Annotate Page Toolbar (Element / Region / Draw + Note -> Attach to Chat) */}
      {lane === 'native' && annotating && (
        <div
          className="flex flex-col gap-1.5 px-2.5 py-2 border-b text-[11px] shrink-0"
          style={{ borderColor: '#f59e0b55', background: 'var(--bg-subtle)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              {([
                ['element', MousePointer2, 'Element'],
                ['region', SquareDashed, 'Region'],
                ['draw', PenTool, 'Draw'],
              ] as const).map(([mode, Icon, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => {
                    setAnnotateMode(mode);
                    if (mode === 'element') injectElementPicker();
                    else clearElementPicker();
                  }}
                  className="px-2 py-0.5 rounded flex items-center gap-1 border hover:bg-[var(--bg-hover)]"
                  style={
                    annotateMode === mode
                      ? { background: '#f59e0b22', borderColor: '#f59e0b88', color: '#f59e0b' }
                      : { borderColor: 'var(--border)', color: 'var(--text-muted)' }
                  }
                >
                  <Icon size={11} />
                  <span>{label}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              className="text-[10.5px] px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)' }}
              onClick={() => {
                setAnnotating(false);
                clearElementPicker();
              }}
            >
              Cancel
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            <input
              autoFocus
              value={annotateNote}
              onChange={(e) => setAnnotateNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleAttachAnnotation();
                } else if (e.key === 'Escape') {
                  setAnnotating(false);
                  clearElementPicker();
                }
              }}
              placeholder={
                annotateMode === 'element'
                  ? 'Click an element on the page, then describe the change…'
                  : 'Describe what to change in this view…'
              }
              className="flex-1 h-7 px-2.5 rounded-md border outline-none text-[11px]"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
            />
            <button
              type="button"
              onClick={() => void handleAttachAnnotation()}
              className="h-7 px-2.5 rounded-md text-[11px] font-medium flex items-center gap-1 shrink-0"
              style={{ background: '#f59e0b', color: '#111' }}
            >
              <Send size={11} /> Attach
            </button>
          </div>
        </div>
      )}

      {/* Optional collapsible Device Toolbar (hidden by default for max viewport height) */}
      {lane === 'native' && deviceBarOpen && (
        <div
          className="flex items-center justify-between gap-2 px-2.5 py-1 border-b text-[11px] shrink-0"
          style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
        >
          <div className="flex items-center gap-1">
            {([
              ['desktop', Laptop, 'Desktop'],
              ['tablet', Tablet, 'Tablet 768'],
              ['mobile', Smartphone, 'Mobile 390'],
            ] as const).map(([preset, Icon, label]) => (
              <button
                key={preset}
                type="button"
                onClick={() => setViewportPreset(preset)}
                className="px-2 py-0.5 rounded flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                style={
                  viewportPreset === preset
                    ? { background: 'var(--bg-active)', color: 'var(--text)' }
                    : { color: 'var(--text-muted)' }
                }
              >
                <Icon size={11} />
                <span>{label}</span>
              </button>
            ))}
          </div>
          {viewportPreset === 'desktop' && (
            <div className="flex items-center gap-1 font-mono" style={{ color: 'var(--text-muted)' }}>
              <span>W:</span>
              <input
                type="number"
                value={customWidth}
                onChange={(e) => setCustomWidth(e.target.value)}
                className="w-16 h-5 px-1.5 rounded border outline-none text-[10.5px]"
              />
              <span>px</span>
            </div>
          )}
        </div>
      )}

      {/* Viewport */}
      {lane === 'native' ? (
        <div
          className="flex-1 min-h-0 flex justify-center overflow-hidden"
          style={{ background: viewportPreset === 'desktop' ? 'var(--bg)' : 'var(--bg-code)' }}
        >
          {isBlankTab ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-4">
              <div
                className="w-11 h-11 rounded-2xl border flex items-center justify-center"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
              >
                <Globe size={20} />
              </div>
              <div className="space-y-1 max-w-xs">
                <div className="text-sm font-semibold">
                  {isTauri ? 'Desktop Browser' : 'Host Live Browser (CDP Stream)'}
                </div>
                <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  {isTauri
                    ? 'Enter a URL above or pick a shortcut to open inside the integrated WebView2 window.'
                    : 'Pages open on your host PC via headless Chromium CDP and stream interactively to this device - even localhost apps and sites that block iframes.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-1.5">
                {[
                  { label: 'Google', url: 'https://www.google.com' },
                  { label: 'GitHub', url: 'https://github.com' },
                  { label: 'MDN Docs', url: 'https://developer.mozilla.org' },
                ].map((q) => (
                  <button
                    key={q.url}
                    type="button"
                    onClick={() => void navigateTo(q.url)}
                    className="h-7 px-3 rounded-full border text-[11px] hover:bg-[var(--bg-hover)] transition-colors"
                    style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                  >
                    {q.label}
                  </button>
                ))}
              </div>
            </div>
          ) : isTauri ? (
            <div
              ref={viewportRef}
              className="h-full relative transition-[width] duration-150"
              style={{
                width: presetWidth,
                maxWidth: '100%',
                borderLeft: viewportPreset !== 'desktop' ? '1px solid var(--border)' : undefined,
                borderRight: viewportPreset !== 'desktop' ? '1px solid var(--border)' : undefined,
              }}
            >
              {nativeError && (
                <div className="p-4 text-xs space-y-2" style={{ color: 'var(--error)' }}>
                  <div className="font-semibold">Internal WebView2 failed to open:</div>
                  <pre
                    className="p-2 rounded border text-[11px] font-mono whitespace-pre-wrap"
                    style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)', color: 'var(--text)' }}
                  >
                    {nativeError}
                  </pre>
                  <button
                    type="button"
                    onClick={() => activeTab && void nativeBrowser.openExternal(activeTab.url)}
                    className="h-7 px-3 rounded-lg border text-xs inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)]"
                    style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                  >
                    <ExternalLink size={12} /> Open in external browser
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="flex-1 min-h-0 flex flex-col items-center justify-center p-1.5 sm:p-2.5 overflow-hidden relative">
              {cdpError ? (
                <div className="max-w-sm p-4 rounded-xl border text-center space-y-2.5" style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-subtle)' }}>
                  <div className="text-xs font-semibold" style={{ color: 'var(--error)' }}>
                    Host CDP Browser Unavailable
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {cdpError}
                  </div>
                  <div className="flex items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => activeTab && void navigateTo(activeTab.url)}
                      className="h-7 px-3 rounded-lg border text-[11px] hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border-strong)' }}
                    >
                      Retry
                    </button>
                    <button
                      type="button"
                      onClick={() => activeTab && window.open(activeTab.url, '_blank', 'noreferrer')}
                      className="h-7 px-3 rounded-lg border text-[11px] hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border-strong)' }}
                    >
                      Open in device tab
                    </button>
                  </div>
                </div>
              ) : (
                <div className="relative w-full h-full flex items-center justify-center overflow-hidden rounded-lg border" style={{ borderColor: 'var(--border)', background: '#0b0c0e' }}>
                  <canvas
                    ref={cdpCanvasRef}
                    tabIndex={0}
                    className="max-w-full max-h-full object-contain outline-none touch-none select-none cursor-pointer"
                    onMouseMove={(e) => {
                      const pt = mapClientToCdp(e.clientX, e.clientY);
                      sendCdpEvent({ type: 'mouse', action: 'move', x: pt.x, y: pt.y });
                    }}
                    onMouseDown={(e) => {
                      e.currentTarget.focus();
                      const pt = mapClientToCdp(e.clientX, e.clientY);
                      sendCdpEvent({
                        type: 'mouse',
                        action: 'down',
                        x: pt.x,
                        y: pt.y,
                        button: e.button === 2 ? 'right' : 'left',
                      });
                    }}
                    onMouseUp={(e) => {
                      const pt = mapClientToCdp(e.clientX, e.clientY);
                      sendCdpEvent({
                        type: 'mouse',
                        action: 'up',
                        x: pt.x,
                        y: pt.y,
                        button: e.button === 2 ? 'right' : 'left',
                      });
                    }}
                    onWheel={(e) => {
                      const pt = mapClientToCdp(e.clientX, e.clientY);
                      sendCdpEvent({
                        type: 'wheel',
                        x: pt.x,
                        y: pt.y,
                        deltaX: e.deltaX,
                        deltaY: e.deltaY,
                      });
                    }}
                    onTouchStart={(e) => {
                      const t = e.touches[0];
                      if (!t) return;
                      touchStateRef.current = {
                        x: t.clientX,
                        y: t.clientY,
                        startX: t.clientX,
                        startY: t.clientY,
                        moved: false,
                      };
                    }}
                    onTouchMove={(e) => {
                      const t = e.touches[0];
                      const prev = touchStateRef.current;
                      if (!t || !prev) return;
                      const dx = prev.x - t.clientX;
                      const dy = prev.y - t.clientY;
                      if (
                        Math.abs(t.clientX - prev.startX) > 7 ||
                        Math.abs(t.clientY - prev.startY) > 7
                      ) {
                        prev.moved = true;
                      }
                      prev.x = t.clientX;
                      prev.y = t.clientY;
                      if (prev.moved) {
                        const pt = mapClientToCdp(t.clientX, t.clientY);
                        sendCdpEvent({
                          type: 'wheel',
                          x: pt.x,
                          y: pt.y,
                          deltaX: dx * 1.4,
                          deltaY: dy * 1.4,
                        });
                      }
                    }}
                    onTouchEnd={() => {
                      const st = touchStateRef.current;
                      touchStateRef.current = null;
                      if (!st || st.moved) return;
                      const pt = mapClientToCdp(st.startX, st.startY);
                      sendCdpEvent({ type: 'mouse', action: 'move', x: pt.x, y: pt.y });
                      sendCdpEvent({ type: 'mouse', action: 'down', x: pt.x, y: pt.y, button: 'left' });
                      sendCdpEvent({ type: 'mouse', action: 'up', x: pt.x, y: pt.y, button: 'left' });
                    }}
                    onKeyDown={(e) => {
                      if (e.ctrlKey || e.metaKey || e.altKey) return;
                      if (e.key.length === 1) {
                        e.preventDefault();
                        sendCdpEvent({ type: 'text', text: e.key });
                      } else if (
                        ['Backspace', 'Enter', 'Tab', 'Escape', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)
                      ) {
                        e.preventDefault();
                        sendCdpEvent({ type: 'key', action: 'down', key: e.key, code: e.code });
                        sendCdpEvent({ type: 'key', action: 'up', key: e.key, code: e.code });
                      }
                    }}
                  />
                  {(cdpConnecting || !cdpConnected) && (
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/50 text-xs text-white/90 gap-2">
                      <Loader2 size={14} className="animate-spin" />
                      <span>Starting host CDP browser stream…</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        null
      )}
    </div>
  );
}
