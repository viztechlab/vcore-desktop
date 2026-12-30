import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, Cog, Loader2, Square, SquareTerminal } from 'lucide-react';
import { type TerminalSessionInfo, vcoreApi } from '../lib/api';

/** Compact elapsed label (`12s`, `3m 05s`, `1h 04m`). */
function formatElapsed(totalSeconds: number): string {
  const total = Math.max(0, Math.floor(totalSeconds));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m ${String(total % 60).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

function startedAtMs(s: TerminalSessionInfo): number | null {
  const parsed = Date.parse(String(s.createdAt ?? ''));
  return Number.isFinite(parsed) ? parsed : null;
}

interface TaskOutput {
  output: string;
  running: boolean;
  exitCode: number | null;
  error?: string;
}

/**
 * Background tasks the agent detached (OpenChamber / DPCORE parity).
 *
 * `run_command` / `terminal_run` with `background:true`, a chat `run_task`
 * with `detach:true`, or a running command the user moved to the background
 * from its tool row, produces a thread-local background session. This strip
 * keeps those visible above the composer with a live elapsed clock,
 * expandable output (polled from the session), a button to reveal its
 * terminal, and Stop. Panel-origin sessions never appear here.
 */
function focusTerminalSession(id: string) {
  window.dispatchEvent(new CustomEvent('vcore:terminal', { detail: id }));
}

export function BackgroundTasks({ threadId }: { threadId: string | null }) {
  const [sessions, setSessions] = useState<TerminalSessionInfo[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem('vcore.bgTasks.collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [outputs, setOutputs] = useState<Record<string, TaskOutput>>({});
  const [stopBusy, setStopBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);

  const load = useCallback(async () => {
    if (!threadId) {
      setSessions([]);
      return;
    }
    try {
      const list = await vcoreApi.listTerminalSessions(threadId);
      // Cowork web parity: the strip is backed by the tracked-processes
      // registry, not the terminal store - only detached chat jobs
      // (`origin: 'chat_background'`) belong here. Panel shells, panel
      // tasks/jobs and shared-terminal `run_task` sessions never appear.
      const next = (Array.isArray(list) ? list : []).filter(
        (s) => s.origin === 'chat_background' && !s.exited,
      );
      setSessions((prev) => {
        const same =
          prev.length === next.length &&
          prev.every((p, i) => p.id === next[i].id && p.command === next[i].command);
        return same ? prev : next;
      });
    } catch {
      /* transient / offline: the next tick retries */
    }
  }, [threadId]);

  const [prevThreadId, setPrevThreadId] = useState(threadId);
  if (prevThreadId !== threadId) {
    setPrevThreadId(threadId);
    setExpandedId(null);
    setOutputs({});
    setError(null);
    if (!threadId) setSessions([]);
  }

  useEffect(() => {
    if (!threadId) return;
    let cancelled = false;
    const tick = () => {
      if (!cancelled) void load();
    };
    const initTimer = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 2500);
    const onRefresh = () => tick();
    window.addEventListener('vcore:bg-refresh', onRefresh);
    return () => {
      cancelled = true;
      window.clearTimeout(initTimer);
      window.clearInterval(timer);
      window.removeEventListener('vcore:bg-refresh', onRefresh);
    };
  }, [threadId, load]);

  const tasks = sessions;
  useEffect(() => {
    if (tasks.length === 0) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [tasks.length]);

  // Expanded row: read the captured tail from the PTY (no agent involved).
  useEffect(() => {
    const id = expandedId;
    if (!id) return;
    let cancelled = false;
    let timer: number | null = null;
    const read = async () => {
      try {
        const res = await vcoreApi.terminalSessionOutput(id, 6000);
        if (cancelled) return;
        const running = res.running !== false;
        setOutputs((prev) => ({
          ...prev,
          [id]: {
            output: String(res.output ?? ''),
            running,
            exitCode: typeof res.exitCode === 'number' ? res.exitCode : null,
          },
        }));
        if (running) timer = window.setTimeout(() => void read(), 1500);
      } catch {
        if (cancelled) return;
        setOutputs((prev) => ({
          ...prev,
          [id]: {
            output: '',
            running: false,
            exitCode: null,
            error: "Could not read this task's output.",
          },
        }));
      }
    };
    void read();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [expandedId]);

  useEffect(() => {
    const el = boxRef.current;
    if (!el || !stickRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [expandedId, outputs]);

  if (!threadId || tasks.length === 0) return null;

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('vcore.bgTasks.collapsed', next ? '1' : '0');
      } catch {
        /* storage blocked */
      }
      if (next) setExpandedId(null);
      return next;
    });
  };

  const stop = async (id: string) => {
    setStopBusy(id);
    setError(null);
    try {
      await vcoreApi.killTerminalSession(id);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Could not stop the background task.');
    } finally {
      setStopBusy(null);
      setExpandedId((cur) => (cur === id ? null : cur));
      await load();
    }
  };

  const focus = focusTerminalSession;

  return (
    <div
      className="mb-1.5 rounded-xl border px-2.5 py-1.5"
      style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
    >
      <button
        type="button"
        onClick={toggleCollapsed}
        aria-expanded={!collapsed}
        title={collapsed ? 'Show background tasks' : 'Collapse background tasks'}
        className="flex w-full items-center gap-1.5 border-0 bg-transparent p-0 text-left text-[10px] uppercase tracking-wide transition-colors"
        style={{ color: 'var(--text-muted)' }}
      >
        <ChevronDown
          className={`h-3 w-3 shrink-0 transition-transform ${collapsed ? '-rotate-90' : ''}`}
        />
        <Cog className="h-3 w-3 shrink-0" />
        <span className="min-w-0 truncate">
          {tasks.length === 1 ? 'Background task' : `${tasks.length} background tasks`}
        </span>
        <span className="ml-auto shrink-0 normal-case tracking-normal">
          {collapsed ? 'Show' : 'Hide'}
        </span>
      </button>

      {error && <div className="mt-1 text-[10px] text-red-400">{error}</div>}

      <ul
        className={`mt-1 max-h-[176px] flex-col gap-0.5 overflow-y-auto pr-1 ${
          collapsed ? 'hidden' : 'flex'
        }`}
      >
        {tasks.map((t) => {
          const open = expandedId === t.id;
          const cur = outputs[t.id];
          const command = t.command || t.taskLabel || t.title || t.shell || 'command';
          const since = startedAtMs(t);
          return (
            <li key={t.id} className="text-[11px]">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setExpandedId(open ? null : t.id);
                    if (!open) stickRef.current = true;
                  }}
                  title={open ? "Hide this task's output" : "Show this task's output"}
                  aria-label={open ? 'Hide output' : 'Show output'}
                  aria-expanded={open}
                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border-0 bg-transparent transition-colors"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <ChevronDown className={`h-3 w-3 transition-transform ${open ? '' : '-rotate-90'}`} />
                </button>
                <span
                  className="min-w-0 flex-1 truncate font-mono"
                  title={t.cwd ? `${command}\n${t.cwd}` : command}
                  style={{ color: 'var(--text)' }}
                >
                  {command}
                </span>
                <span className="shrink-0 tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {since === null ? '' : formatElapsed((now - since) / 1000)}
                </span>
                <button
                  type="button"
                  onClick={() => focus(t.id)}
                  title="Show this terminal in the panel"
                  aria-label={`Show background task terminal: ${command}`}
                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border-0 bg-transparent transition-colors"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <SquareTerminal className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => void stop(t.id)}
                  disabled={stopBusy === t.id}
                  title="Stop this background task"
                  aria-label={`Stop background task: ${command}`}
                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border-0 bg-transparent transition-colors disabled:opacity-50"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {stopBusy === t.id ? (
                    <Loader2 className="h-2.5 w-2.5 animate-spin" />
                  ) : (
                    <Square className="h-2.5 w-2.5" />
                  )}
                </button>
              </div>
              {open && (
                <div
                  className="mb-0.5 ml-5 mt-1 overflow-hidden rounded-lg border"
                  style={{ borderColor: 'var(--border)', background: 'var(--bg-code)' }}
                >
                  <div
                    className="flex items-center gap-1.5 border-b px-2 py-0.5 text-[10px]"
                    style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                  >
                    {!cur?.error && (cur?.running ?? true) ? (
                      <Loader2 className="h-2.5 w-2.5 animate-spin" />
                    ) : null}
                    <span className="min-w-0 flex-1 truncate">
                      {cur?.error
                        ? cur.error
                        : !cur
                          ? 'Reading output...'
                          : cur.running
                            ? 'Running'
                            : cur.exitCode === 0
                              ? 'Finished - exit 0'
                              : typeof cur.exitCode === 'number'
                                ? `Finished - exit ${cur.exitCode}`
                                : 'Finished'}
                    </span>
                  </div>
                  <div
                    ref={boxRef}
                    onScroll={(e) => {
                      const el = e.currentTarget;
                      stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
                    }}
                    className="max-h-[180px] overflow-auto"
                  >
                    {cur?.output ? (
                      <pre
                        className="m-0 whitespace-pre-wrap break-words px-2 py-1 font-mono text-[11px] leading-[1.45]"
                        style={{ color: 'var(--text)' }}
                      >
                        {cur.output}
                      </pre>
                    ) : (
                      <div
                        className="px-2 py-1.5 text-[11px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {cur?.error ? 'Nothing to show.' : 'No output yet.'}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
