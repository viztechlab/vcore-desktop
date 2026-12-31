import { useKeyedState } from '../lib/use-keyed-state';
import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type { MessageDto } from '../lib/api';
import type { LiveToolChip } from './ChatStage';
import { Markdown } from './ChatMarkdown';

export interface SubagentStep {
  id?: string;
  turn?: number;
  name?: string;
  detail?: string;
  status?: 'running' | 'ok' | 'error';
  durationMs?: number;
  resultPreview?: string;
}

export interface SubagentEntry {
  id: string;
  messageId: string;
  sessionId: string;
  description: string;
  profile: string;
  model?: string;
  prompt?: string;
  continued: boolean;
  status: 'running' | 'ok' | 'error' | 'interrupted';
  stage: string;
  turn: number;
  maxTurns?: number;
  totalTools: number;
  startedAt?: number;
  durationMs?: number;
  steps: SubagentStep[];
  output?: string;
  error?: string;
  createdAt?: string;
}

function asObj(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // ignore
    }
  }
  return {};
}

function formatDuration(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const secs = Math.floor(ms / 1000);
  if (secs < 60) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}m ${s}s`;
}

function formatElapsed(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}m ${s}s`;
}

/**
 * Extract all `task` subagent runs from persisted thread messages + live
 * Socket.IO tool overlays. Running subagents come first, then newest first.
 */
export function extractSubagents(
  messages: MessageDto[],
  liveTools: Record<string, LiveToolChip[]>,
  isThreadRunning = true,
): SubagentEntry[] {
  const byId = new Map<string, SubagentEntry>();
  const order: string[] = [];

  // Only messages in the CURRENT trailing assistant turn (after the last user
  // message) can still have actively running subagents. Any older historical
  // message whose persisted `toolCallsJson` stayed `"running"` after an app
  // restart/crash is permanently `"interrupted"` and must NEVER resurrect as
  // `"running"` when a newer turn starts streaming.
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].senderType === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  const activeTurnMessageIds = new Set<string>();
  for (let i = lastUserIdx + 1; i < messages.length; i++) {
    if (messages[i].senderType === 'assistant') {
      activeTurnMessageIds.add(messages[i].id);
    }
  }

  const ingest = (
    msgId: string,
    createdAt: string | undefined,
    rawTool: Record<string, unknown>,
    isLiveOverlay: boolean,
  ) => {
    if (rawTool.name !== 'task') return;
    const id = String(rawTool.id ?? '');
    if (!id) return;

    const args = asObj(rawTool.args ?? rawTool.arguments);
    const progress = asObj(args.progress);
    const result = asObj(rawTool.result);

    const rawStatus = String(rawTool.status ?? 'ok');
    const canBeRunning = isThreadRunning && (isLiveOverlay || activeTurnMessageIds.has(msgId));
    const status: 'running' | 'ok' | 'error' | 'interrupted' =
      rawStatus === 'running' || rawStatus === 'streaming'
        ? canBeRunning
          ? 'running'
          : 'interrupted'
        : rawStatus === 'error'
          ? 'error'
          : 'ok';

    const description =
      (typeof result.description === 'string' && result.description.trim()) ||
      (typeof args.description === 'string' && args.description.trim()) ||
      'Subagent task';
    const profile =
      (typeof result.subagentType === 'string' && result.subagentType.trim()) ||
      (typeof args.subagent_type === 'string' && args.subagent_type.trim()) ||
      (typeof args.assistant === 'string' && args.assistant.trim()) ||
      'general';
    const sessionId =
      (typeof result.sessionId === 'string' && result.sessionId) ||
      (typeof result.taskId === 'string' && result.taskId) ||
      (typeof progress.sessionId === 'string' && progress.sessionId) ||
      (typeof args.session_id === 'string' && args.session_id) ||
      (typeof args.sessionId === 'string' && args.sessionId) ||
      id;
    const model =
      (typeof result.model === 'string' && result.model) ||
      (typeof progress.model === 'string' && progress.model) ||
      undefined;
    const prompt = typeof args.prompt === 'string' ? args.prompt : undefined;
    const continued = Boolean(
      result.continued ?? progress.continued ?? args.session_id ?? args.sessionId,
    );

    const progressSteps = Array.isArray(progress.steps) ? (progress.steps as SubagentStep[]) : [];
    const resultSteps = Array.isArray(result.steps) ? (result.steps as SubagentStep[]) : [];
    const steps = status === 'running'
      ? progressSteps
      : resultSteps.length > 0
        ? resultSteps
        : progressSteps;

    const turn =
      (typeof result.turns === 'number' ? result.turns : undefined) ??
      (typeof progress.turn === 'number' ? progress.turn : 0);
    const maxTurns =
      (typeof result.maxTurns === 'number' ? result.maxTurns : undefined) ??
      (typeof progress.maxTurns === 'number' ? progress.maxTurns : undefined);
    const totalTools =
      (typeof result.totalTools === 'number' ? result.totalTools : undefined) ??
      (typeof progress.totalTools === 'number' ? progress.totalTools : steps.length);
    const startedAt =
      (typeof progress.startedAt === 'number' && progress.startedAt > 0
        ? progress.startedAt
        : typeof rawTool.startedAt === 'number' && rawTool.startedAt > 0
          ? rawTool.startedAt
          : undefined);
    const durationMs =
      (typeof rawTool.durationMs === 'number' ? rawTool.durationMs : undefined) ??
      (typeof result.durationMs === 'number' ? result.durationMs : undefined);
    const output = typeof result.output === 'string' ? result.output : undefined;
    const error = typeof result.error === 'string' ? result.error : undefined;
    const stage = typeof progress.stage === 'string' ? progress.stage : status === 'running' ? 'working' : status;

    if (!byId.has(id)) order.push(id);
    const prev = byId.get(id);
    byId.set(id, {
      id,
      messageId: msgId,
      sessionId,
      description,
      profile,
      model: model ?? prev?.model,
      prompt: prompt ?? prev?.prompt,
      continued,
      status,
      stage,
      turn: turn || prev?.turn || 0,
      maxTurns,
      totalTools: totalTools || prev?.totalTools || 0,
      startedAt: startedAt ?? prev?.startedAt,
      durationMs: durationMs ?? prev?.durationMs,
      steps: steps.length > 0 ? steps : (prev?.steps ?? []),
      output: output ?? prev?.output,
      error: error ?? prev?.error,
      createdAt: createdAt ?? prev?.createdAt,
    });
  };

  for (const m of messages) {
    const persisted = Array.isArray(m.toolCallsJson) ? m.toolCallsJson : [];
    for (const tc of persisted) {
      if (tc && typeof tc === 'object') {
        ingest(m.id, m.createdAt, tc as Record<string, unknown>, false);
      }
    }
    const live = liveTools[m.id];
    if (Array.isArray(live)) {
      for (const tc of live) {
        ingest(m.id, m.createdAt, tc as unknown as Record<string, unknown>, true);
      }
    }
  }

  const list = order.map((id) => byId.get(id)!);
  list.reverse();
  const running = list.filter((e) => e.status === 'running');
  const finished = list.filter((e) => e.status !== 'running');
  return [...running, ...finished];
}

interface SubagentsPanelProps {
  threadId?: string | null;
  messages: MessageDto[];
  liveTools: Record<string, LiveToolChip[]>;
  isThreadRunning: boolean;
  selectedId: string | null;
  onSelectId: (id: string | null) => void;
  onStop?: () => void;
  onOpenFile?: (path: string) => void;
  onClose: () => void;
  onToggleExpand?: () => void;
  panelExpanded?: boolean;
}

function readDismissed(threadId?: string | null): Set<string> {
  if (!threadId) return new Set();
  try {
    const raw = localStorage.getItem(`vcore.dismissedSubagents:${threadId}`);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.filter((x): x is string => typeof x === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function writeDismissed(threadId: string | null | undefined, ids: Set<string>): void {
  if (!threadId) return;
  try {
    if (ids.size === 0) localStorage.removeItem(`vcore.dismissedSubagents:${threadId}`);
    else localStorage.setItem(`vcore.dismissedSubagents:${threadId}`, JSON.stringify([...ids]));
  } catch {
    // ignore quota errors
  }
}

export function SubagentsPanel({
  threadId,
  messages,
  liveTools,
  isThreadRunning,
  selectedId,
  onSelectId,
  onStop,
  onOpenFile,
}: SubagentsPanelProps) {
  const [dismissedIds, setDismissedIds] = useKeyedState<Set<string>>(threadId, () => readDismissed(threadId));

  const allEntries = useMemo(
    () => extractSubagents(messages, liveTools, isThreadRunning),
    [messages, liveTools, isThreadRunning],
  );
  const entries = useMemo(
    () => allEntries.filter((e) => e.status === 'running' || !dismissedIds.has(e.id)),
    [allEntries, dismissedIds],
  );
  const runningCount = useMemo(
    () => entries.filter((e) => e.status === 'running').length,
    [entries],
  );
  const clearableCount = useMemo(
    () => entries.filter((e) => e.status !== 'running').length,
    [entries],
  );
  const selected = useMemo(
    () => (selectedId ? entries.find((e) => e.id === selectedId) ?? null : null),
    [entries, selectedId],
  );
  const [now, setNow] = useState(() => Date.now());
  const [promptOpen, setPromptOpen] = useState(false);
  const [expandedStep, setExpandedStep] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState(false);

  const dismissOne = (id: string) => {
    setDismissedIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      writeDismissed(threadId, next);
      return next;
    });
    if (selectedId === id) onSelectId(null);
  };

  const clearFinished = () => {
    setDismissedIds((prev) => {
      const next = new Set(prev);
      for (const e of entries) {
        if (e.status !== 'running') next.add(e.id);
      }
      writeDismissed(threadId, next);
      return next;
    });
    if (selected && selected.status !== 'running') onSelectId(null);
  };

  useEffect(() => {
    if (runningCount === 0) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [runningCount]);

  const [prevSelectedId, setPrevSelectedId] = useState(selectedId);
  if (prevSelectedId !== selectedId) {
    setPrevSelectedId(selectedId);
    setPromptOpen(false);
    setExpandedStep(null);
  }

  const copySessionId = (sid: string) => {
    void navigator.clipboard?.writeText(sid).then(() => {
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1400);
    });
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Compact sub-toolbar (outer right-panel shell already renders title + expand + close) */}
      {(selected || runningCount > 0 || clearableCount > 0) && (
      <div
        className="h-9 px-3 flex items-center justify-between border-b shrink-0 gap-2"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-2 min-w-0">
          {selected ? (
            <>
              <button
                type="button"
                onClick={() => onSelectId(null)}
                className="p-1 -ml-1 rounded hover:bg-[var(--bg-hover)] shrink-0"
                style={{ color: 'var(--text-muted)' }}
                title="Back to all subagents"
              >
                <ArrowLeft size={14} />
              </button>
              <span className="text-[11.5px] font-medium truncate" style={{ color: 'var(--text)' }}>
                {selected.description}
              </span>
            </>
          ) : runningCount > 0 ? (
            <span
              className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium shrink-0"
              style={{
                background: 'color-mix(in srgb, var(--accent) 16%, transparent)',
                color: 'var(--accent)',
              }}
            >
              <Loader2 size={10} className="animate-spin" />
              {runningCount} running
            </span>
          ) : (
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {entries.length} subagent{entries.length === 1 ? '' : 's'}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {runningCount > 0 && onStop && (
            <button
              type="button"
              onClick={onStop}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] font-medium hover:brightness-110 transition-all"
              style={{
                background: 'color-mix(in srgb, var(--error) 16%, transparent)',
                color: 'var(--error)',
              }}
              title="Stop running subagents and current run"
            >
              <Square size={9} fill="currentColor" />
              Stop
            </button>
          )}
          {!selected && clearableCount > 0 && (
            <button
              type="button"
              onClick={clearFinished}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)' }}
              title="Clear finished and interrupted subagents from list"
            >
              <Trash2 size={12} />
              Clear
            </button>
          )}
        </div>
      </div>
      )}

      {/* Body */}
      {entries.length === 0 ? (
        <div
          className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-2"
          style={{ color: 'var(--text-muted)' }}
        >
          <Bot size={26} className="opacity-40" />
          <div className="text-xs font-medium" style={{ color: 'var(--text)' }}>
            No subagents in this thread yet
          </div>
          <p className="text-[11px] leading-relaxed max-w-[240px]">
            When the assistant delegates parallel or nested tasks, live progress, tool steps, and final reports appear here.
          </p>
        </div>
      ) : selected ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
          {/* Status & metadata */}
          <div
            className="rounded-lg border p-2.5 space-y-2"
            style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
          >
            <div className="flex items-center flex-wrap gap-1.5 text-[11px]">
              <span
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium"
                style={{
                  background:
                    selected.status === 'running'
                      ? 'color-mix(in srgb, var(--accent) 16%, transparent)'
                      : selected.status === 'error'
                        ? 'color-mix(in srgb, var(--error) 16%, transparent)'
                        : selected.status === 'interrupted'
                          ? 'color-mix(in srgb, #d97706 16%, transparent)'
                          : 'color-mix(in srgb, var(--success) 16%, transparent)',
                  color:
                    selected.status === 'running'
                      ? 'var(--accent)'
                      : selected.status === 'error'
                        ? 'var(--error)'
                        : selected.status === 'interrupted'
                          ? '#f59e0b'
                          : 'var(--success)',
                }}
              >
                {selected.status === 'running' ? (
                  <Loader2 size={10} className="animate-spin" />
                ) : selected.status === 'error' ? (
                  <X size={10} />
                ) : selected.status === 'interrupted' ? (
                  <AlertCircle size={10} />
                ) : (
                  <Check size={10} />
                )}
                {selected.status === 'running'
                  ? 'Running'
                  : selected.status === 'error'
                    ? 'Failed'
                    : selected.status === 'interrupted'
                      ? 'Interrupted'
                      : 'Completed'}
              </span>
              <span
                className="rounded px-1.5 py-0.5 font-medium"
                style={{ background: 'var(--bg-elevated)', color: 'var(--text)' }}
              >
                {selected.profile}
              </span>
              {selected.continued && (
                <span
                  className="rounded px-1.5 py-0.5 text-[10px]"
                  style={{ background: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
                >
                  Continued
                </span>
              )}
              {selected.model && (
                <span
                  className="font-mono text-[10.5px] truncate max-w-[160px]"
                  style={{ color: 'var(--text-muted)' }}
                  title={selected.model}
                >
                  {selected.model}
                </span>
              )}
            </div>

            <div
              className="flex items-center justify-between gap-2 text-[11px] font-mono"
              style={{ color: 'var(--text-muted)' }}
            >
              <span>
                Turn {selected.turn}{selected.maxTurns ? '/' + selected.maxTurns : ''} · {selected.totalTools} tool
                {selected.totalTools === 1 ? '' : 's'}
                {selected.status === 'running' && selected.startedAt
                  ? ` · ${formatElapsed(now - selected.startedAt)}`
                  : selected.durationMs != null
                    ? ` · ${formatDuration(selected.durationMs)}`
                    : ''}
              </span>
              <button
                type="button"
                onClick={() => copySessionId(selected.sessionId)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-[var(--bg-hover)] text-[10px]"
                title={`Copy session ID (${selected.sessionId})`}
              >
                {copiedId ? <Check size={10} /> : <Copy size={10} />}
                {copiedId ? 'Copied' : selected.sessionId.slice(0, 8)}
              </button>
            </div>
          </div>

          {/* Collapsible prompt */}
          {selected.prompt && (
            <div
              className="rounded-lg border overflow-hidden"
              style={{ borderColor: 'var(--border)' }}
            >
              <button
                type="button"
                onClick={() => setPromptOpen((v) => !v)}
                className="w-full px-2.5 py-1.5 flex items-center gap-1.5 text-[11px] font-medium hover:bg-[var(--bg-hover)] text-left"
                style={{ color: 'var(--text-muted)', background: 'var(--bg-subtle)' }}
              >
                {promptOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <span>Task prompt</span>
              </button>
              {promptOpen && (
                <pre
                  className="p-2.5 text-[11px] whitespace-pre-wrap break-words font-mono max-h-52 overflow-y-auto select-text"
                  style={{ color: 'var(--text)', background: 'var(--bg)' }}
                >
                  {selected.prompt}
                </pre>
              )}
            </div>
          )}

          {/* Tool timeline */}
          <div className="space-y-1.5">
            <div
              className="text-[10.5px] font-semibold uppercase tracking-wider"
              style={{ color: 'var(--text-muted)' }}
            >
              Activity ({selected.steps.length})
            </div>
            {selected.steps.length === 0 ? (
              <div
                className="text-[11px] px-2.5 py-2 rounded border"
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
              >
                {selected.status === 'running'
                  ? selected.stage === 'thinking'
                    ? 'Thinking…'
                    : 'Starting subagent…'
                  : 'No tool calls recorded.'}
              </div>
            ) : (
              <div className="space-y-1">
                {selected.steps.map((step, idx) => {
                  const key = step.id || `${step.name}-${idx}`;
                  const isExp = expandedStep === key;
                  const canExpand = Boolean(step.resultPreview);
                  return (
                    <div
                      key={key}
                      className="rounded border overflow-hidden"
                      style={{
                        borderColor: 'var(--border)',
                        background: step.status === 'running' ? 'var(--bg-elevated)' : 'var(--bg-subtle)',
                      }}
                    >
                      <button
                        type="button"
                        disabled={!canExpand}
                        onClick={() => canExpand && setExpandedStep(isExp ? null : key)}
                        className="w-full px-2 py-1.5 flex items-center gap-1.5 text-[11px] text-left disabled:cursor-default hover:bg-[var(--bg-hover)]"
                      >
                        {step.status === 'running' ? (
                          <Loader2 size={11} className="animate-spin shrink-0" style={{ color: 'var(--accent)' }} />
                        ) : step.status === 'error' ? (
                          <X size={11} className="shrink-0" style={{ color: 'var(--error)' }} />
                        ) : (
                          <Check size={11} className="shrink-0" style={{ color: 'var(--success)' }} />
                        )}
                        <span className="font-mono font-medium shrink-0" style={{ color: 'var(--text)' }}>
                          {step.name || 'tool'}
                        </span>
                        {step.detail && (
                          <span
                            className="truncate min-w-0 flex-1"
                            style={{ color: 'var(--text-muted)' }}
                            title={step.detail}
                          >
                            {step.detail}
                          </span>
                        )}
                        {step.status !== 'running' && step.durationMs != null && (
                          <span
                            className="shrink-0 font-mono text-[10px] tabular-nums"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {formatDuration(step.durationMs)}
                          </span>
                        )}
                      </button>
                      {isExp && step.resultPreview && (
                        <pre
                          className="px-2.5 py-1.5 border-t text-[10.5px] font-mono whitespace-pre-wrap break-all select-text max-h-36 overflow-y-auto"
                          style={{
                            borderColor: 'var(--border)',
                            background: 'var(--bg)',
                            color: 'var(--text-muted)',
                          }}
                        >
                          {step.resultPreview}
                        </pre>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Error or Final Output */}
          {selected.error && (
            <div
              className="rounded-lg border p-2.5 text-[11.5px] whitespace-pre-wrap break-words select-text"
              style={{
                borderColor: 'color-mix(in srgb, var(--error) 45%, var(--border))',
                background: 'color-mix(in srgb, var(--error) 10%, transparent)',
                color: 'var(--error)',
              }}
            >
              {selected.error}
            </div>
          )}

          {selected.output && (
            <div className="space-y-1.5">
              <div
                className="text-[10.5px] font-semibold uppercase tracking-wider"
                style={{ color: 'var(--text-muted)' }}
              >
                Report
              </div>
              <div
                className="rounded-lg border p-2.5 text-[12px] select-text"
                style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
              >
                <Markdown content={selected.output} onOpenFile={onOpenFile} />
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2">
          {entries.map((entry) => {
            const lastStep = entry.steps[entry.steps.length - 1];
            return (
              <div
                key={entry.id}
                className="group relative rounded-lg border transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  borderColor:
                    entry.status === 'running'
                      ? 'color-mix(in srgb, var(--accent) 42%, var(--border))'
                      : 'var(--border)',
                  background:
                    entry.status === 'running'
                      ? 'color-mix(in srgb, var(--accent) 6%, var(--bg-subtle))'
                      : 'var(--bg-subtle)',
                }}
              >
                <button
                  type="button"
                  onClick={() => onSelectId(entry.id)}
                  className="w-full text-left p-2.5 space-y-1.5"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    {entry.status === 'running' ? (
                      <Loader2 size={13} className="animate-spin shrink-0" style={{ color: 'var(--accent)' }} />
                    ) : entry.status === 'error' ? (
                      <X size={13} className="shrink-0" style={{ color: 'var(--error)' }} />
                    ) : entry.status === 'interrupted' ? (
                      <AlertCircle size={13} className="shrink-0" style={{ color: '#f59e0b' }} />
                    ) : (
                      <Check size={13} className="shrink-0" style={{ color: 'var(--success)' }} />
                    )}
                    <span
                      className="rounded px-1.5 py-0.5 text-[10px] font-medium shrink-0"
                      style={{
                        background: 'color-mix(in srgb, var(--accent) 14%, transparent)',
                        color: 'var(--accent)',
                      }}
                    >
                      {entry.profile}
                    </span>
                    <span
                      className="text-[12px] font-medium truncate flex-1 min-w-0"
                      style={{ color: 'var(--text)' }}
                    >
                      {entry.continued ? `Continue · ${entry.description}` : entry.description}
                    </span>
                    <ChevronRight size={13} className="shrink-0 opacity-50" />
                  </div>

                  <div
                    className="flex items-center justify-between gap-2 text-[10.5px] font-mono"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <span>
                      {entry.status === 'interrupted'
                        ? 'Interrupted'
                        : `Turn ${entry.turn}${entry.maxTurns ? '/' + entry.maxTurns : ''} · ${entry.totalTools} tool${entry.totalTools === 1 ? '' : 's'}`}
                    </span>
                    <span className="tabular-nums">
                      {entry.status === 'running' && entry.startedAt
                        ? formatElapsed(now - entry.startedAt)
                        : entry.durationMs != null
                          ? formatDuration(entry.durationMs)
                          : ''}
                    </span>
                  </div>

                  {entry.status === 'running' && lastStep && (
                    <div
                      className="text-[11px] font-mono truncate pt-0.5"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {lastStep.name}
                      {lastStep.detail ? ` ${lastStep.detail}` : ''}
                    </div>
                  )}
                </button>
                {entry.status !== 'running' && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      dismissOne(entry.id);
                    }}
                    className="absolute top-1.5 right-6 p-0.5 rounded opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-active)] transition-opacity"
                    style={{ color: 'var(--text-muted)' }}
                    title="Dismiss from list"
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
