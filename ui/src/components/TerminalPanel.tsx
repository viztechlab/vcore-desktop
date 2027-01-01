import { useCommittedRef } from '../lib/use-committed-ref';
import { sortedCopy } from '../lib/array-order';
import { openExternalUrl } from '../lib/external-links';
import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import { SearchAddon } from '@xterm/addon-search';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ClipboardPaste,
  Copy,
  Eraser,
  Loader2,
  MessageSquarePlus,
  Play,
  Plus,
  Scissors,
  Search,
  Square,
  TextSelect,
  X,
  RefreshCcw,
  Layers,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  getWsBase,req,
  RemoteWorkspaceDto,
  ShellProfile,
  TaskInputSpec,
  TerminalSessionInfo,
  vcoreApi,
  WorkspaceTask,
} from '../lib/api';
import { RemoteAgySetup, setupCommand, type SetupAction } from './RemoteAgySetup';
import { Combobox } from './ui/Combobox';
import { matchesShortcut, readShortcuts } from '../lib/shortcuts';

interface TerminalPanelProps {
  request?: number;
  consumeRequests?: () => number;
  defaultRemote?:string;
  focus: { id: string } | null;
  onSelection: (text: string) => void;
  threadId: string | null;
  serverOnline: boolean;
  remoteWorkspaces: RemoteWorkspaceDto[];
}

interface TabState {
  info?: TerminalSessionInfo;
  id: string;
  title: string;
  shell: string;
  remoteId?: string;
  /** Remote EXE session id once the socket reports `ready`. */
  sessionId?: string;
  /** Attached from the Open sessions picker (kept even when not in this thread's list). */
  pinned?: boolean;
  startedAt: number;
  exited?: boolean;
}

// ── Stable "Terminal N" labels (OpenChamber parity) ─────────────────────────
// One number map per chat AND machine, persisted in localStorage. Numbers are
// allocated from the smallest free slot so closing a shell frees "Terminal 1"
// for the next one, and labels are pruned against the machine's live sessions.

function labelScope(machine: string, threadId: string | null | undefined): string {
  return `${machine}|${threadId ?? ''}`;
}

function labelStoreKey(scope: string): string {
  return `vc-term-labels:${scope}`;
}

function readLabels(scope: string): Map<string, number> {
  try {
    const raw = window.localStorage.getItem(labelStoreKey(scope));
    const obj = raw ? JSON.parse(raw) : {};
    const map = new Map<string, number>();
    if (obj && typeof obj === 'object') {
      for (const [k, v] of Object.entries(obj)) {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) map.set(k, n);
      }
    }
    return map;
  } catch {
    return new Map();
  }
}

function saveLabels(scope: string, map: Map<string, number>) {
  try {
    const key = labelStoreKey(scope);
    if (map.size === 0) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(Object.fromEntries(map)));
  } catch {
    /* private mode / quota */
  }
}

/** The stable "Terminal N" number for a session, allocating the smallest free slot. */
function labelFor(scope: string, sessionId: string): number {
  const map = readLabels(scope);
  const existing = map.get(sessionId);
  if (existing) return existing;
  const used = new Set(map.values());
  let n = 1;
  while (used.has(n)) n += 1;
  map.set(sessionId, n);
  saveLabels(scope, map);
  return n;
}

function releaseLabel(scope: string, sessionId: string) {
  const map = readLabels(scope);
  if (!map.delete(sessionId)) return;
  saveLabels(scope, map);
}

function pruneLabels(scope: string, liveIds: Set<string>, keepIds: Set<string>) {
  const map = readLabels(scope);
  let changed = false;
  for (const id of map.keys()) {
    if (liveIds.has(id) || keepIds.has(id)) continue;
    map.delete(id);
    changed = true;
  }
  if (changed) saveLabels(scope, map);
}

/** `12s`, `3m 05s`, `1h 04m` - compact elapsed label for a running terminal. */
function formatElapsed(totalSeconds: number): string {
  const total = Math.max(0, Math.floor(totalSeconds));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m ${String(total % 60).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

function tabOf(info: TerminalSessionInfo, scope: string, pinned = false): TabState {
  return {
    info,
    id: info.id,
    title: `Terminal ${labelFor(scope, info.id)}`,
    shell: info.shell,
    startedAt: Date.parse(info.createdAt) / 1000,
    exited: info.exited,
    pinned,
  };
}

function isPanelTerminalSession(s: TerminalSessionInfo): boolean {
  return (
    s.origin === 'panel' ||
    // Pre-origin sessions (older server build): fall back to the old
    // foreground-one-shot heuristic.
    (s.origin === undefined &&
      !(
        s.commandRun &&
        !s.background &&
        !s.focusedByAgent &&
        (s.title || '').startsWith('Agent · ')
      ))
  );
}

function openBinaryWebSocket(url: string): WebSocket {
  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  return socket;
}

export function TerminalPanel({
  request, consumeRequests,
  focus,
  onSelection,
  threadId,
  serverOnline,
  remoteWorkspaces,
  defaultRemote,
}: TerminalPanelProps) {
  const [shells, setShells] = useState<ShellProfile[]>([]);
  const [selectedShell, setSelectedShell] = useState<string>(() => localStorage.getItem('vcore.shell') || '');
  const [selectedRemote, setSelectedRemote] = useState<string>(defaultRemote||'');
  const [tabs, setTabs] = useState<TabState[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const activeTabRef = useRef<string | null>(null);
  useEffect(() => { activeTabRef.current = activeTabId; }, [activeTabId]);
  const [tasks, setTasks] = useState<WorkspaceTask[]>([]);
  const [taskInputs, setTaskInputs] = useState<TaskInputSpec[]>([]);
  const [taskMenuOpen, setTaskMenuOpen] = useState(false);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [sessionsList, setSessionsList] = useState<TerminalSessionInfo[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [taskQuery, setTaskQuery] = useState('');
  const [tasksLoading, setTasksLoading] = useState(false);
  const [runningTask, setRunningTask] = useState<string | null>(null);
  const [promptTask, setPromptTask] = useState<WorkspaceTask | null>(null);
  const [inputValues, setInputValues] = useState<Record<string, string>>({});
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  const [error, setError] = useState('');
  const fail = (e: unknown) => setError(String(e));
  const [search, setSearch] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [status, setStatus] = useState('');
  const [command, setCommand] = useState('');
  const [selection, setSelection] = useState('');
  const [termMenu, setTermMenu] = useState<{ x: number; y: number } | null>(null);
  const termMenuRef = useRef<HTMLDivElement | null>(null);
  const [jobs, setJobs] = useState(false);
  const searchRef = useRef<SearchAddon | null>(null);
  const selectedKey = 'vcore.activePty.' + threadId;
  const pendingFocus = useRef(focus?.id);
  const focusRef = useCommittedRef(focus);
  const serial = useRef(0);
  const localScope = labelScope('local', threadId);
  const tabsRef = useRef<TabState[]>([]);
  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);
  const closedSessions = useRef(new Set<string>());
  useEffect(() => {
    if (activeTabId) sessionStorage.setItem(selectedKey, activeTabId);
  }, [activeTabId, selectedKey]);
  const setup = useRef(new Map<string,{host:string;transport:string;action:SetupAction}>());
  const setupHost = remoteWorkspaces.find(w=>w.id===defaultRemote && ['ssh','exe'].includes(w.transport));
  function startSetup(action: SetupAction) {
    if(!setupHost || !serverOnline || !threadId) return;
    const id='agy-'+crypto.randomUUID();
    setup.current.set(id,{host:setupHost.id,transport:setupHost.transport,action});
    setTabs(prev=>[...prev,{id,title:'Antigravity',remoteId:setupHost.id,shell:setupHost.transport==='exe'?'powershell.exe':'bash',startedAt:Math.floor(Date.now()/1000)}]);
    setActiveTabId(id);
  }
  const remoteSessions = useRef(new Map<string, string>());
  const mountRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const activeButton = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    activeButton.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId]);
  useEffect(() => {
    if (focus?.id === activeTabId && wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'focusAck' }));
    }
  }, [activeTabId, focus]);

  useEffect(() => {
    const t = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (!serverOnline) return;
    vcoreApi
      .listShells()
      .then((list) => {
        setShells(list);
        if (list[0]) setSelectedShell((prev) => (list.some((sh) => sh.id === prev) ? prev : list[0].id));
      })
      .catch(() => undefined);
  }, [serverOnline]);

  useEffect(() => {
    if (!serverOnline || !threadId) return;
    let disposed = false;
    let timer = 0;
    pendingFocus.current = focus?.id;
    async function sync() {
      const n = ++serial.current;
      try {
        const list = await vcoreApi.listTerminalSessions(threadId!);
        if (disposed || n !== serial.current) return;
        const requested = pendingFocus.current;
        pendingFocus.current = undefined;
        const visible = list.filter((s) => {
          if (closedSessions.current.has(s.id)) return false;
          // Cowork web parity: the panel shows only panel-origin sessions
          // (interactive shells, panel tasks/jobs, agent `terminal create`
          // and shared-terminal `run_task`). Detached chat background jobs
          // live in the chat strip; foreground chat one-shots stay hidden
          // unless `terminal:focus` explicitly requested this session.
          if (!isPanelTerminalSession(s) && requested !== s.id) return false;
          return true;
        });
        const local = visible.map((s) => tabOf(s, localScope));
        const prevTabs = tabsRef.current;
        const localIds = new Set(local.map((t) => t.id));
        const merged = local.map((t) => {
          const old = prevTabs.find((x) => x.id === t.id);
          return old?.pinned ? Object.assign({}, t, { pinned: true }) : t;
        });
        for (const t of prevTabs) {
          if (localIds.has(t.id)) continue;
          if (t.remoteId || t.pinned) merged.push(t);
        }
        // Keep tabs in stable chronological creation order (Terminal 1, 2, 3...)
        // instead of pushing pinned/re-attached sessions to the end.
        merged.sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
        tabsRef.current = merged;
        pruneLabels(
          localScope,
          new Set(visible.map((s) => s.id)),
          new Set(merged.filter((t) => !t.remoteId).map((t) => t.id)),
        );
        if (requested && !merged.some((t) => t.id === requested))
          setError('This session has closed or expired.');
        setTabs(merged);
        const last = sessionStorage.getItem(selectedKey);
        const visibleIds = new Set(visible.map((s) => s.id));
        const mergedIds = new Set(merged.map((t) => t.id));
        setActiveTabId((old) => {
          if (requested && mergedIds.has(requested)) return requested;
          if (old && mergedIds.has(old)) return old;
          // Only ever fall back to sessions that are actually tabbable.
          // Falling back to the raw list here mounted a hidden
          // chat-origin session and left the tab strip empty.
          return (
            (last && visibleIds.has(last) ? last : undefined) ||
            visible.find((s) => !s.exited)?.id ||
            visible[visible.length - 1]?.id ||
            merged[merged.length - 1]?.id ||
            null
          );
        });
      } catch (e) {
        if (!disposed) fail(e);
      } finally {
        if (!disposed) timer = window.setTimeout(sync, document.hidden ? 5000 : 1500);
      }
    }
    void sync();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [serverOnline, threadId, localScope, focus, selectedKey]);

  async function loadTasks() {
    if (!serverOnline || !threadId) return;
    setTasksLoading(true);
    try {
      const res = await vcoreApi.listTasks(threadId);
      setTasks(res.tasks);
      setTaskInputs(res.inputs);
    } catch (e) {
      fail(e);
    } finally {
      setTasksLoading(false);
    }
  }

  async function loadSessions() {
    if (!serverOnline) return;
    setSessionsLoading(true);
    try {
      const list = await vcoreApi.listTerminalSessions();
      setSessionsList(list);
    } catch (e) {
      fail(e);
    } finally {
      setSessionsLoading(false);
    }
  }

  useEffect(() => {
    if (!serverOnline || !threadId) return;
    vcoreApi
      .listTasks(threadId)
      .then((res) => {
        setTasks(res.tasks);
        setTaskInputs(res.inputs);
      })
      .catch(() => undefined);
  }, [serverOnline, threadId]);

  // Clicking outside a toolbar popover (or Escape) closes it.
  useEffect(() => {
    if (!taskMenuOpen && !sessionsOpen) return;
    const onDown = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest('[data-terminal-popover]')) return;
      setTaskMenuOpen(false);
      setSessionsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTaskMenuOpen(false);
        setSessionsOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [taskMenuOpen, sessionsOpen]);

  // Right-click menu for the xterm canvas (copy / paste / cut / select all /
  // deselect). GlobalContextMenu only knows inputs and contenteditable nodes,
  // so the terminal owns its menu and keeps the event from reaching it.
  useEffect(() => {
    if (!termMenu) return;
    const close = () => setTermMenu(null);
    const onDown = (e: MouseEvent) => {
      if (termMenuRef.current && e.target instanceof Node && termMenuRef.current.contains(e.target)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('blur', close);
    };
  }, [termMenu]);

  // Mount xterm.js & attach raw WebSocket to active tab
  useEffect(() => {
    const el = mountRef.current;
    if (!el || !activeTabId || !serverOnline) return;

    const term = new Terminal({
      fontFamily: 'Cascadia Mono, Consolas, monospace',
      fontSize: 12,
      lineHeight: 1.35,
      cursorBlink: true,
      theme: {
        background: '#101113',
        foreground: '#e3e3e6',
        cursor: '#e3e3e6',
        selectionBackground: 'rgba(255,255,255,0.18)',
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        event.preventDefault();
        openExternalUrl(uri);
      }),
    );
    setSelection('');
    setStatus('Connecting');
    setSearch(null);
    const finder = new SearchAddon();
    searchRef.current = finder;
    term.loadAddon(finder);
    term.onSelectionChange(() => setSelection(term.getSelection()));
    term.attachCustomKeyEventHandler((e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        if (e.type === 'keydown') {
          e.preventDefault();
          setSearch('');
        }
        return false;
      }
      const map = readShortcuts();
      if (
        matchesShortcut(e, map.newTerminalTab) ||
        matchesShortcut(e, map.terminalAddToChat) ||
        matchesShortcut(e, map.terminalSelectAll) ||
        matchesShortcut(e, map.toggleTerminal) ||
        matchesShortcut(e, map.toggleRightPanel) ||
        matchesShortcut(e, map.toggleMaximizeSidePanel) ||
        matchesShortcut(e, map.prevSidePanelTab) ||
        matchesShortcut(e, map.nextSidePanelTab) ||
        matchesShortcut(e, map.openConversationPicker) ||
        matchesShortcut(e, map.commandPalette) ||
        matchesShortcut(e, map.focusComposer)
      ) {
        return false;
      }
      return true;
    });
    term.open(el);
    fit.fit();
    termRef.current = term;
    fitRef.current = fit;

    const tab = tabsRef.current.find((x) => x.id === activeTabId);
    const params = new URLSearchParams(tab?.remoteId ? {} : { session: activeTabId });
    if (tab?.shell) params.set('shell', tab.shell);
    if (tab?.remoteId) {
      params.set('ws', tab.remoteId);
      if(threadId)params.set('threadId',threadId);
      const existing = remoteSessions.current.get(tab.id);
      if (existing) params.set('session', existing);
    }

    const ws = openBinaryWebSocket(`${getWsBase()}/ai-cowork/terminal/ws?${params.toString()}`);
    wsRef.current = ws;

    let alive = true;
    ws.addEventListener('close', () => {
      if (alive) setStatus('Disconnected');
    });
    function sendSetup(transport:string) {
      if(!alive || !tab?.remoteId || remoteSessions.current.has(tab.id)) return;
      const job=setup.current.get(tab.id);
      if(!job || job.host!==tab.remoteId || job.transport!==transport) return;
      setup.current.delete(tab.id);
      ws.send(JSON.stringify({type:'input',data:setupCommand(transport,job.action)+'\r'}));
      term.focus();
    }
    ws.addEventListener('open', () => {
      if (!alive) return;
      sendSetup('ssh');
      setStatus('Connected');
      fit.fit();
      ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
    });

    ws.addEventListener('message', (ev) => {
      if (!alive) return;
      if (ev.data instanceof ArrayBuffer) {
        term.write(new Uint8Array(ev.data));
        return;
      }
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'ready') {
            sendSetup('exe');
            const sidRaw = msg.sessionId ?? msg.id;
            if (sidRaw) {
              const sid = String(sidRaw);
              const machine = tab?.remoteId || 'local';
              if (tab?.remoteId) remoteSessions.current.set(tab.id, sid);
              const title = `Terminal ${labelFor(labelScope(machine, threadId), sid)}`;
              setTabs((prev) =>
                prev.map((t) => (t.id === activeTabId ? { ...t, sessionId: sid, title } : t)),
              );
            }
            if (!tab?.remoteId && focusRef.current?.id === activeTabId) {
              ws.send(JSON.stringify({ type: 'focusAck' }));
            }
          }
          if (msg.type === 'error') {
            term.writeln(`\r\n\x1b[31m${msg.message}\x1b[0m`);
          }
        } catch {
          term.write(ev.data);
        }
      }
    });

    const dataSub = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const ro = new ResizeObserver(() => {
      fit.fit();
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    });
    ro.observe(el);

    return () => {
      alive = false;
      ro.disconnect();
      dataSub.dispose();
      ws.close();
      term.dispose();
      wsRef.current = null;
      termRef.current = null;
      fitRef.current = null;
    };
  }, [activeTabId, serverOnline, retry, threadId, focusRef]);

  async function handleNewShell() {
    if (!serverOnline) return;
    if (selectedRemote) {
      const id = `rem-${Date.now()}`;
      setTabs((prev) => [
        ...prev,
        {
          id,
          title: 'Terminal',
          shell: selectedShell || 'pwsh',
          remoteId: selectedRemote,
          startedAt: Math.floor(Date.now() / 1000),
        },
      ]);
      setActiveTabId(id);
      return;
    }
    const created = await vcoreApi.createTerminalSession({
      threadId: threadId || undefined,
      shell: selectedShell || undefined,
      cols: fitRef.current ? termRef.current?.cols : 100,
      rows: fitRef.current ? termRef.current?.rows : 28,
    });
    serial.current++;
    closedSessions.current.delete(created.id);
    setTabs((prev) => [...prev.filter((t) => t.id !== created.id), tabOf(created, localScope)]);
    setActiveTabId(created.id);
  }

  const terminalActionRef = useRef<{
    newTab: () => void;
    selectAll: () => void;
    addToChat: () => void;
  }>({ newTab: () => {}, selectAll: () => {}, addToChat: () => {} });
  useLayoutEffect(() => {
    terminalActionRef.current = {
      newTab: () => {
        void handleNewShell().catch(fail);
      },
      selectAll: () => {
        termRef.current?.selectAll();
      },
      addToChat: () => {
        const picked = termRef.current?.getSelection() || selection;
        if (!picked.trim()) return;
        onSelection(picked);
        const el = document.querySelector<HTMLTextAreaElement>('[data-composer-input]');
        el?.focus();
      },
    };
  });

  const consumeRequestsRef = useCommittedRef(consumeRequests);
  // Consume once after the lazy panel has mounted, even on a slow disk.
  useEffect(() => {
    if (!request || !serverOnline) return;
    const count = consumeRequestsRef.current?.() ?? 0;
    for (let i=0; i<count; i++) terminalActionRef.current.newTab();
  }, [request, serverOnline, consumeRequestsRef]);

  useEffect(() => {
    const onAction = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (detail === 'new-tab') terminalActionRef.current.newTab();
      else if (detail === 'select-all') terminalActionRef.current.selectAll();
      else if (detail === 'add-to-chat') terminalActionRef.current.addToChat();
    };
    window.addEventListener('vcore:terminal-action', onAction);
    return () => window.removeEventListener('vcore:terminal-action', onAction);
  }, []);

  async function handleCloseTab(id: string) {
    const closing = tabs.find((t) => t.id === id);
    if (serverOnline && !id.startsWith('rem-')) {
      try {
        await vcoreApi.killTerminalSession(id);
      } catch (e) {
        fail(e);
        return;
      }
      closedSessions.current.add(id);
      releaseLabel(localScope, id);
    } else if (closing?.remoteId && closing.sessionId) {
      if(closing.remoteId==='team-host'&&threadId){
        await req('/api/channels/'+threadId+'/action',{method:'POST',body:JSON.stringify({op:'live',tool:'terminal',args:{action:'close',sessionId:closing.sessionId}})}).catch(fail)
      }
      releaseLabel(labelScope(closing.remoteId, threadId), closing.sessionId);
    }
    setup.current.delete(id);
    if (closing?.remoteId) remoteSessions.current.delete(id);
    serial.current++;
    setTabs((prev) => prev.filter((t) => t.id !== id));
    if (activeTabId === id) setActiveTabId(tabs.find((t) => t.id !== id)?.id || null);
  }

  function attachSession(s: TerminalSessionInfo) {
    setSessionsOpen(false);
    const existing = tabs.find((t) => t.id === s.id || t.sessionId === s.id);
    if (existing) {
      setActiveTabId(existing.id);
      return;
    }
    closedSessions.current.delete(s.id);
    const tab = tabOf(s, localScope, true);
    setTabs((prev) =>
      sortedCopy(
        [...prev.filter((t) => t.id !== tab.id), tab],
        (a, b) => (a.startedAt || 0) - (b.startedAt || 0),
      ),
    );
    setActiveTabId(tab.id);
  }
  async function startJob() {
    if (!threadId || !command.trim()) return;
    const created = await vcoreApi.createTerminalSession({
      threadId,
      command,
      taskLabel: command.slice(0, 60),
      shell: selectedShell || undefined,
      background: true,
    });
    serial.current++;
    closedSessions.current.delete(created.id);
    setTabs((prev) => [...prev.filter((t) => t.id !== created.id), tabOf(created, localScope)]);
    setActiveTabId(created.id);
    setCommand('');
    setJobs(false);
  }

  async function executeTask(task: WorkspaceTask, values: Record<string, string>) {
    if (!threadId || !serverOnline) return;
    setRunningTask(task.label);
    try {
      const created = await vcoreApi.runTask(threadId, {
        label: task.label,
        source: task.source,
        inputs: values,
        shell: selectedShell || undefined,
      });
      serial.current++;
      closedSessions.current.delete(created.id);
      setTabs((prev) => [...prev.filter((t) => t.id !== created.id), tabOf(created, localScope)]);
      setActiveTabId(created.id);
      setTaskMenuOpen(false);
      setPromptTask(null);
    } finally {
      setRunningTask(null);
    }
  }

  function startTaskFlow(task: WorkspaceTask) {
    const joined = `${task.cwd || ''} ${task.command} ${task.args.join(' ')}`;
    const usedIds = Array.from(
      new Set(Array.from(joined.matchAll(/\$\{input:([^}]+)\}/g)).map((m) => m[1])),
    );
    if (usedIds.length > 0) {
      const defaults: Record<string, string> = {};
      usedIds.forEach((id) => {
        const spec = taskInputs.find((i) => i.id === id);
        defaults[id] = spec?.default ?? spec?.options?.[0] ?? '';
      });
      setInputValues(defaults);
      setPromptTask(task);
      setTaskMenuOpen(false);
      setTaskQuery('');
      return;
    }
    executeTask(task, {}).catch(fail);
  }

  const activeTab = tabs.find((t) => t.id === activeTabId);
  const info = activeTab?.info;
  const elapsed = activeTab
    ? Math.max(
        0,
        Math.floor((info?.endedAt ? Date.parse(info.endedAt) / 1000 : nowSec) - activeTab.startedAt),
      )
    : 0;
  const visibleTasks = tasks.filter((task) => {
    const q = taskQuery.trim().toLowerCase();
    if (!q) return true;
    return `${task.label} ${task.command}`.toLowerCase().includes(q);
  });
  const running = tabs.filter((t) => t.info?.background && !t.exited).length;
  const find = (back = false) => {
    if (!search) return;
    if (back) searchRef.current?.findPrevious(search);
    else searchRef.current?.findNext(search);
  };
  const button =
    'h-6 px-1.5 rounded flex items-center justify-center gap-1 hover:bg-[var(--bg-hover)] disabled:opacity-40';

  const terminalClipboard = {
    copy: async () => {
      const text = termRef.current?.getSelection() || selection;
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
      } catch (e) {
        fail(e);
      }
    },
    paste: async () => {
      try {
        const text = await navigator.clipboard.readText();
        const term = termRef.current;
        if (text && term) term.paste(text);
        term?.focus();
      } catch (e) {
        fail(e);
      }
    },
    cut: async () => {
      const term = termRef.current;
      const text = term?.getSelection() || selection;
      if (!term || !text) return;
      try {
        await navigator.clipboard.writeText(text);
      } catch (e) {
        fail(e);
        return;
      }
      term.clearSelection();
      // Terminal output is read-only, so "Cut" removes the selection rather
      // than erasing shell output.
    },
    selectAll: () => termRef.current?.selectAll(),
    deselect: () => termRef.current?.clearSelection(),
  };
  const termHasSelection = Boolean(selection);
  const termMenuItems: Array<{
    key: keyof typeof terminalClipboard;
    label: string;
    icon: ReactNode;
    disabled?: boolean;
  }> = [
    { key: 'cut', label: 'Cut', icon: <Scissors size={12} />, disabled: !termHasSelection },
    { key: 'copy', label: 'Copy', icon: <Copy size={12} />, disabled: !termHasSelection },
    { key: 'paste', label: 'Paste', icon: <ClipboardPaste size={12} /> },
    { key: 'selectAll', label: 'Select all', icon: <TextSelect size={12} /> },
    { key: 'deselect', label: 'Deselect', icon: <X size={12} />, disabled: !termHasSelection },
  ];
  return (
    <div
      className="relative flex-1 flex flex-col min-h-0 min-w-0 text-[11px]"
      style={{ background: 'var(--bg-code)' }}
    >
      {setupHost && <RemoteAgySetup host={setupHost} online={serverOnline} start={startSetup}/>}
      <div
        className="relative flex flex-wrap items-center gap-1 border-b p-1.5"
        style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
      >
        <Combobox
          size="sm"
          className="w-28"
          value={selectedShell}
          options={shells.map((s) => ({ value: s.id, label: s.name }))}
          onChange={(id) => {
            localStorage.setItem('vcore.shell', id);
            setSelectedShell(id);
          }}
          title="Default shell"
        />
        {(defaultRemote==='team-host'||remoteWorkspaces.length > 0) && (
          <Combobox
            size="sm"
            className="w-24"
            value={selectedRemote}
            options={[
              { value: '', label: 'Local PTY' },
              ...(defaultRemote==='team-host'?[{value:'team-host',label:'Live host'}]:[]),
              ...remoteWorkspaces.map((r) => ({ value: r.id, label: r.name })),
            ]}
            onChange={setSelectedRemote}
            title="Target for new shell"
          />
        )}
        <button className={button} onClick={() => handleNewShell().catch(fail)} title="New terminal">
          <Plus size={14} />
        </button>
        <button
          data-terminal-popover
          className={button}
          onClick={() => {
            const next = !taskMenuOpen;
            setTaskMenuOpen(next);
            setSessionsOpen(false);
            if (next) {
              setTaskQuery('');
              void loadTasks();
            }
          }}
          title="Run a task from .vscode/tasks.json or .vcore/tasks.json"
        >
          <Play size={12} />
          Tasks
        </button>
        <button
          data-terminal-popover
          className={button}
          onClick={() => {
            const next = !sessionsOpen;
            setSessionsOpen(next);
            setTaskMenuOpen(false);
            if (next) void loadSessions();
          }}
          title="Attach to an open terminal session (e.g. one the AI opened)"
        >
          <Layers size={13} />
          Sessions
        </button>
        <button className={button} onClick={() => setJobs((v) => !v)} title="Local background jobs">
          <Activity size={13} />
          Jobs {running || ''}
        </button>
        <button
          className={button + ' ml-auto'}
          title="Find (Ctrl+F)"
          onClick={() => setSearch(search === null ? '' : null)}
        >
          <Search size={13} />
        </button>
        {/* Run Task Popover */}
        {taskMenuOpen && (
          <div
            data-terminal-popover
            className="absolute right-2 top-full z-30 w-72 max-h-80 overflow-hidden rounded-xl border shadow-xl text-xs"
            style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)' }}
          >
            <div className="flex items-center justify-between px-2.5 pt-2 pb-1.5">
              <span
                className="text-[10px] font-semibold uppercase tracking-wide"
                style={{ color: 'var(--text-muted)' }}
              >
                Run task
              </span>
              <button
                type="button"
                className="rounded p-0.5 hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-muted)' }}
                title="Refresh tasks"
                aria-label="Refresh tasks"
                onClick={() => void loadTasks()}
              >
                <RefreshCcw size={11} />
              </button>
            </div>
            <div
              className="flex items-center gap-1.5 border-b px-2.5 pb-1.5"
              style={{ borderColor: 'var(--border-muted)' }}
            >
              <Search size={11} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
              <input
                value={taskQuery}
                onChange={(e) => setTaskQuery(e.target.value)}
                placeholder="Search tasks"
                aria-label="Search tasks"
                className="w-full min-w-0 border-0 bg-transparent text-[11.5px] outline-none"
                style={{ color: 'var(--text)' }}
              />
            </div>
            <div className="max-h-60 overflow-y-auto p-1.5 pt-1 space-y-0.5">
              {tasksLoading && tasks.length === 0 ? (
                <div
                  className="flex items-center gap-2 px-1.5 py-2 text-[11px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <Loader2 size={12} className="animate-spin" /> Loading tasks…
                </div>
              ) : visibleTasks.length === 0 ? (
                <p className="px-1.5 py-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {tasks.length
                    ? 'No task matches your search.'
                    : 'No tasks found. Add .vscode/tasks.json or .vcore/tasks.json.'}
                </p>
              ) : (
                visibleTasks.map((task) => (
                  <button
                    key={`${task.source}:${task.label}`}
                    className="w-full flex items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)] disabled:opacity-50"
                    disabled={runningTask !== null}
                    title={task.command}
                    onClick={() => startTaskFlow(task)}
                  >
                    <Play size={11} className="mt-0.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span
                          className="truncate text-[11.5px] font-medium"
                          style={{ color: 'var(--text)' }}
                        >
                          {task.label}
                        </span>
                        {task.isBackground && (
                          <span
                            className="shrink-0 rounded px-1 py-px text-[9px] uppercase tracking-wide"
                            style={{ background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
                          >
                            background
                          </span>
                        )}
                      </span>
                      <span
                        className="flex items-center gap-1.5 text-[10px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <span
                          className="shrink-0 rounded px-1"
                          style={
                            task.source === 'vscode'
                              ? {
                                  background: 'color-mix(in srgb, #0ea5e9 15%, transparent)',
                                  color: '#38bdf8',
                                }
                              : {
                                  background: 'color-mix(in srgb, #f59e0b 15%, transparent)',
                                  color: '#fbbf24',
                                }
                          }
                        >
                          .{task.source}
                        </span>
                        <span className="truncate font-mono">{task.command}</span>
                      </span>
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        )}
        {/* Open sessions popover */}
        {sessionsOpen && (
          <div
            data-terminal-popover
            className="absolute right-2 top-full z-30 w-72 max-h-80 overflow-hidden rounded-xl border shadow-xl text-xs"
            style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)' }}
          >
            <div className="flex items-center justify-between px-2.5 pt-2 pb-1.5">
              <span
                className="text-[10px] font-semibold uppercase tracking-wide"
                style={{ color: 'var(--text-muted)' }}
              >
                Open sessions
              </span>
              <button
                type="button"
                className="rounded p-0.5 hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-muted)' }}
                title="Refresh sessions"
                aria-label="Refresh sessions"
                onClick={() => void loadSessions()}
              >
                <RefreshCcw size={11} />
              </button>
            </div>
            <div className="max-h-60 overflow-y-auto p-1.5 pt-0.5 space-y-0.5">
              {sessionsLoading && sessionsList.length === 0 ? (
                <div
                  className="flex items-center gap-2 px-1.5 py-2 text-[11px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <Loader2 size={12} className="animate-spin" /> Loading sessions…
                </div>
              ) : sessionsList.length === 0 ? (
                <p className="px-1.5 py-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  No open sessions. Use + to open one.
                </p>
              ) : (
                sessionsList.map((s) => {
                  const inTab = tabs.find((t) => t.id === s.id || t.sessionId === s.id);
                  return (
                    <button
                      key={s.id}
                      className="w-full flex items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                      title={s.cwd}
                      onClick={() => attachSession(s)}
                    >
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          s.exited
                            ? 'bg-[var(--text-muted)]'
                            : s.commandRun
                              ? 'bg-sky-400'
                              : 'bg-green-500'
                        }`}
                      />
                      <span className="min-w-0 flex-1">
                        <span
                          className="block truncate text-[11.5px]"
                          style={{ color: 'var(--text)' }}
                        >
                          {s.taskLabel || s.title || s.shell || 'shell'} · {s.id.slice(0, 8)}
                        </span>
                        <span
                          className="block truncate text-[10px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {s.background ? 'background' : s.commandRun ? 'running' : s.shell}
                          {s.threadId && s.threadId !== threadId ? ' · other chat' : ''}
                          {inTab ? ' · open' : ''}
                        </span>
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>

      {error && (
        <button className="text-red-400 text-left px-2 py-1 break-all" onClick={() => setError('')}>
          {error} ×
        </button>
      )}
      {jobs && (
        <div
          className="border-b p-2 space-y-1 overflow-auto max-h-48"
          style={{ borderColor: 'var(--border-muted)' }}
        >
          <form
            className="flex gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              startJob().catch(fail);
            }}
          >
            <input
              className="flex-1 min-w-0 px-2 rounded bg-[var(--bg)] font-mono"
              placeholder="Local background command"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
            />
            <button className={button} disabled={!threadId || !command.trim()}>
              Run
            </button>
          </form>
          {tabs
            .filter((t) => t.info?.background)
            .map((t) => (
              <div key={t.id} className="flex items-center gap-2">
                <button
                  className="flex-1 truncate text-left hover:underline"
                  onClick={() => setActiveTabId(t.id)}
                >
                  {t.title} · {t.info?.pid}
                </button>
                <span>{t.exited ? 'Exit ' + t.info?.exitCode : 'Running'}</span>
                <button className={button} onClick={() => handleCloseTab(t.id)}>
                  {t.exited ? 'Remove' : 'Kill'}
                </button>
              </div>
            ))}
        </div>
      )}
      {tabs.length > 0 && (
        <div className="flex shrink-0 overflow-x-auto gap-1 p-1">
          {tabs.map((t) => (
            <div
              key={t.id}
              ref={t.id === activeTabId ? activeButton : undefined}
              className="flex items-center rounded pl-1.5 shrink-0 gap-1"
              style={{ background: t.id === activeTabId ? 'var(--bg-active)' : undefined }}
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  t.exited
                    ? t.info?.exitCode
                      ? 'bg-red-500'
                      : 'bg-[var(--text-muted)]'
                    : t.info?.commandRun
                      ? 'bg-sky-400 animate-pulse'
                      : t.info?.background
                        ? 'bg-amber-400'
                        : 'bg-green-500'
                }`}
              />
              <button
                className="max-w-28 truncate"
                title={t.info?.title || t.info?.cwd || t.title}
                onClick={() => setActiveTabId(t.id)}
              >
                {t.title}
              </button>
              {t.info?.commandRun && !t.exited && (
                <span className="text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {formatElapsed(Math.max(0, nowSec - t.startedAt))}
                </span>
              )}
              <button
                className={button}
                title={t.exited ? 'Close' : 'Terminate and close'}
                onClick={() => handleCloseTab(t.id)}
              >
                <X size={11} />
              </button>
            </div>
          ))}
        </div>
      )}
      {activeTab && (
        <div className="flex flex-wrap items-center gap-0.5 px-2 pb-1 text-[var(--text-muted)]">
          <span title={info?.title || info?.cwd} className="mr-auto">
            {activeTab.exited
              ? 'Exit ' + info?.exitCode
              : status !== 'Connected'
                ? status
                : info?.background
                  ? 'Background'
                  : info?.commandRun
                    ? 'Running'
                    : info?.title || activeTab.shell}{' '}
            · {formatElapsed(elapsed)} {info?.pid ? '· ' + info.pid : ''}
          </span>
          {status === 'Disconnected' && (
            <button className={button} onClick={() => setRetry((v) => v + 1)} title="Reconnect">
              <RefreshCcw size={12} />
            </button>
          )}
          {info?.commandRun && !info.background && !info.exited && (
            <button
              className={button}
              title="Move running command to background"
              onClick={() => vcoreApi.backgroundTerminal(info.id).catch(fail)}
            >
              Background
            </button>
          )}
          {selection && (
            <>
              <button
                className={button}
                title="Copy selection"
                onClick={() => navigator.clipboard.writeText(selection).catch(fail)}
              >
                <Copy size={12} />
              </button>
              <button
                className={button}
                title="Add selection to chat draft"
                onClick={() => onSelection(selection)}
              >
                <MessageSquarePlus size={13} />
              </button>
            </>
          )}
          <button className={button} title="Clear screen" onClick={() => termRef.current?.clear()}>
            <Eraser size={13} />
          </button>
          {!activeTab.exited && (
            <button
              className={button}
              title="Interrupt (Ctrl+C)"
              onClick={() => {
                if (wsRef.current?.readyState === WebSocket.OPEN)
                  wsRef.current.send(JSON.stringify({ type: 'input', data: '\x03' }));
              }}
            >
              <Square size={12} />
            </button>
          )}
        </div>
      )}
      {search !== null && (
        <div className="flex gap-1 px-2 py-1">
          <input
            autoFocus
            placeholder="Find in terminal"
            className="min-w-0 flex-1 px-2 rounded bg-[var(--bg)]"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              searchRef.current?.findNext(e.target.value, { incremental: true });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') find(e.shiftKey);
              if (e.key === 'Escape') setSearch(null);
            }}
          />
          <button className={button} title="Previous match" onClick={() => find(true)}>
            <ArrowUp size={12} />
          </button>
          <button className={button} title="Next match" onClick={() => find()}>
            <ArrowDown size={12} />
          </button>
          <button
            className={button}
            title="Close search"
            onClick={() => {
              setSearch(null);
              termRef.current?.focus();
            }}
          >
            <X size={12} />
          </button>
        </div>
      )}
      {/* Prompt Input Modal for ${input:...} */}
      {promptTask && (
        <div
          className="absolute inset-0 z-40 flex items-center justify-center bg-black/60 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setPromptTask(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Run task ${promptTask.label}`}
            className="w-full max-w-[320px] rounded-xl border overflow-hidden shadow-xl text-xs"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-strong)' }}
          >
            <div className="border-b px-3 py-2" style={{ borderColor: 'var(--border-muted)' }}>
              <p className="text-[12px] font-semibold" style={{ color: 'var(--text)' }}>
                Run task
              </p>
              <p
                className="truncate text-[10.5px]"
                style={{ color: 'var(--text-muted)' }}
                title={promptTask.label}
              >
                {promptTask.label}
              </p>
            </div>
            <div className="flex max-h-[240px] flex-col gap-2.5 overflow-y-auto p-3">
              {Object.keys(inputValues).map((key) => {
                const spec = taskInputs.find((i) => i.id === key);
                return (
                  <label key={key} className="flex flex-col gap-1">
                    <span className="text-[11px]" style={{ color: 'var(--text)' }}>
                      {spec?.description || key}
                    </span>
                    {spec?.options && spec.options.length > 0 ? (
                      <Combobox
                        size="sm"
                        className="w-full"
                        value={inputValues[key]}
                        options={spec.options.map((o) => ({ value: o, label: o }))}
                        onChange={(v) => setInputValues((p) => ({ ...p, [key]: v }))}
                      />
                    ) : (
                      <input
                        autoFocus
                        className="w-full h-7 px-2 rounded border text-[11.5px] outline-none"
                        style={{
                          background: 'var(--input-bg)',
                          borderColor: 'var(--input-border)',
                          color: 'var(--text)',
                        }}
                        value={inputValues[key]}
                        onChange={(e) =>
                          setInputValues((p) => ({ ...p, [key]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            executeTask(promptTask, inputValues).catch(fail);
                          }
                        }}
                      />
                    )}
                  </label>
                );
              })}
            </div>
            <div
              className="flex items-center justify-end gap-1.5 border-t px-3 py-2"
              style={{ borderColor: 'var(--border-muted)' }}
            >
              <button
                className="h-7 rounded-md border px-2.5 text-[11px]"
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                onClick={() => setPromptTask(null)}
              >
                Cancel
              </button>
              <button
                className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[11px] font-medium disabled:opacity-60"
                style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                disabled={runningTask !== null}
                onClick={() => executeTask(promptTask, inputValues).catch(fail)}
              >
                {runningTask !== null ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Play size={12} />
                )}
                Run
              </button>
            </div>
          </div>
        </div>
      )}

      {/* xterm.js Canvas - mount only when the active id is a real tab, so
          a stale/hidden session id can never leave an orphaned terminal
          with an empty tab strip. */}
      {activeTab ? (
        <div
          ref={mountRef}
          data-vcore-context-menu="1"
          className="flex-1 min-h-0 p-1.5 overflow-hidden"
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setTermMenu({ x: e.clientX, y: e.clientY });
          }}
        />
      ) : activeTabId ? (
        <div
          className="flex-1 flex flex-col items-center justify-center gap-2 text-xs"
          style={{ color: 'var(--text-muted)' }}
        >
          <span>Reattaching terminal...</span>
        </div>
      ) : (
        <div
          className="flex-1 flex flex-col items-center justify-center gap-2 text-xs"
          style={{ color: 'var(--text-muted)' }}
        >
          <span>Open a shell or run a workspace task.</span>
          <button
            className="px-3 py-1.5 rounded-full font-medium"
            style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            onClick={() => handleNewShell().catch(fail)}
          >
            Open Shell
          </button>
        </div>
      )}
      {termMenu &&
        createPortal(
          <div
            ref={termMenuRef}
            data-vcore-context-menu="1"
            role="menu"
            className="fixed z-[10001] rounded-lg border p-1 text-xs shadow-xl"
            style={{
              left: Math.max(6, Math.min(termMenu.x, window.innerWidth - 168)),
              top: Math.max(6, Math.min(termMenu.y, window.innerHeight - 170)),
              minWidth: 132,
              background: 'var(--bg-popover)',
              borderColor: 'var(--border-strong)',
              boxShadow: 'var(--oc-elevation-floating)',
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onMouseDown={(e) => e.preventDefault()}
          >
            {termMenuItems.map((item) => (
              <button
                key={item.key}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onClick={() => {
                  void terminalClipboard[item.key]();
                  setTermMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40"
                style={{ color: 'var(--text)' }}
              >
                <span className="shrink-0 opacity-75">{item.icon}</span>
                <span>{item.label}</span>
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}
