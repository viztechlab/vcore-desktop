import { RunControls, type Controls } from './RunControls';
import { useClock } from '../lib/use-clock';
import { findLastMatching, reversedCopy } from '../lib/array-order';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart2,
  ChevronDown,
  ChevronRight,
  Copy,
  Gauge,
  Minimize,
  RefreshCw,
  Scan,
  Sparkles,
  X,
} from 'lucide-react';
import { MessageDto, vcoreApi } from '../lib/api';
import {
  cacheHit,
  compactionUsagePending,
  estimateBreakdown,
  fillOf,
  freshInput,
  isCompactionRow,
  num,
  reasoningTextOf,
  usageOfMsg,
  type MessageUsage,
} from '../lib/contextUsage';
import type { SessionTokenUsage } from '../lib/contextUsage';

export type { SessionTokenUsage };

/**
 * Context rail panel - VCORE Cowork (`session-context-panel.tsx`) parity.
 *
 * Shows the active thread's context window fill, the last assistant usage,
 * an estimated breakdown (user / assistant / tool / other), turn telemetry
 * when the messages carry step timing, and the raw message records with
 * expandable JSON. Uses the server's per-message `usageJson` (latest turn)
 * with the thread usage blob as fallback.
 */

interface Props {
  controls?: Controls;
  messages: MessageDto[];
  tokenUsage: SessionTokenUsage | null;
  /** Context window in tokens. 0 = unknown, so no percentage is claimed. */
  contextLimit: number;
  /** Fixed per-run overhead (system prompt + tool schemas), estimated. */
  overheadTokens?: number;
  sessionTitle?: string | null;
  modelLabel?: string | null;
  providerId?: string | null;
  providerType?: string | null;
  createdAt?: string | null;
  onClose?: () => void;
  onToggleExpand?: () => void;
  panelExpanded?: boolean;
}

function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(n % 1_000 === 0 ? 0 : 1) + 'K';
  return String(n);
}

function formatFull(n: number): string {
  return Number.isFinite(n) && n > 0 ? n.toLocaleString() : '0';
}

function collapse(text: string): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString(undefined, {
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function partsLabel(m: MessageDto, hasReasoning: boolean): string {
  if (m.senderType === 'system') return 'system';
  if (m.senderType !== 'assistant') return m.senderType || 'user';
  const seen: string[] = [];
  if (hasReasoning) seen.push('reasoning');
  if ((m.content ?? '').trim()) seen.push('text');
  for (const tc of m.toolCallsJson ?? []) {
    const name = String(tc?.name || 'tool').trim().toLowerCase();
    if (name && !seen.includes(name)) seen.push(name);
  }
  return seen.join(' + ') || 'assistant';
}

interface RawEntry {
  id: string;
  role: 'user' | 'assistant' | 'system';
  label: string;
  io: string;
  snippet: string;
  time: string;
  json: unknown;
}

function buildRawEntries(messages: MessageDto[]): RawEntry[] {
  return messages.map((m) => {
    const u = usageOfMsg(m);
    const reasoning = reasoningTextOf(m);
    const isUser = m.senderType === 'user';
    const role: RawEntry['role'] =
      isUser ? 'user' : m.senderType === 'system' ? 'system' : 'assistant';
    return {
      id: m.id,
      role,
      label: isCompactionRow(m) ? 'compaction' : partsLabel(m, Boolean(reasoning)),
      io: u ? `${formatFull(freshInput(u))} / ${formatFull(num(u.output_tokens))}` : '',
      snippet: isUser ? collapse(m.content ?? '') : '',
      time: formatTime(m.createdAt),
      json: {
        role: m.senderType,
        contentType: 'text',
        reasoning,
        content: m.content,
        toolCalls: m.toolCallsJson ?? undefined,
        usage: m.usageJson ?? null,
        createdAt: m.createdAt,
      },
    };
  });
}

interface TurnStats {
  responseTps: number | null;
  wholeTurnTps: number | null;
  elapsedMs: number | null;
  modelMs: number;
  toolMs: number;
  avgTtftMs: number | null;
}

function computeTurnStats(messages: MessageDto[]): TurnStats | null {
  let startIdx = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].senderType === 'user') {
      startIdx = i + 1;
      break;
    }
  }
  const steps = messages
    .slice(startIdx)
    .filter(
      (m) =>
        m.senderType === 'assistant' &&
        typeof m.metadataJson?.stepStartedAt === 'number' &&
        typeof m.metadataJson?.stepCompletedAt === 'number'
    );
  if (!steps.length) return null;

  let modelMs = 0;
  let toolMs = 0;
  let elapsedStart = Number.POSITIVE_INFINITY;
  let elapsedEnd = 0;
  let ttftSum = 0;
  let ttftCount = 0;
  let genTokens = 0;

  for (const s of steps) {
    const started = num(s.metadataJson?.stepStartedAt);
    const completed = num(s.metadataJson?.stepCompletedAt);
    if (completed < started) continue;
    const tools = num(s.metadataJson?.toolDurationMs);
    modelMs += Math.max(0, completed - started - tools);
    toolMs += tools;
    elapsedStart = Math.min(elapsedStart, started);
    elapsedEnd = Math.max(elapsedEnd, completed);
    const ttft = num(s.metadataJson?.ttftMs);
    if (ttft > 0) {
      ttftSum += ttft;
      ttftCount += 1;
    }
    genTokens += num(usageOfMsg(s)?.output_tokens);
  }
  if (!Number.isFinite(elapsedStart) || elapsedEnd <= elapsedStart) return null;

  const last = steps[steps.length - 1];
  const lastWindow = Math.max(
    0,
    num(last.metadataJson?.stepCompletedAt) -
      num(last.metadataJson?.stepStartedAt) -
      num(last.metadataJson?.toolDurationMs) -
      num(last.metadataJson?.ttftMs)
  );
  const lastOut = num(usageOfMsg(last)?.output_tokens);
  const responseTps = lastOut > 0 && lastWindow > 0 ? lastOut / (lastWindow / 1000) : null;
  const wholeTurnTps = genTokens > 0 && modelMs > 0 ? genTokens / (modelMs / 1000) : null;

  return {
    responseTps: plausibleRate(responseTps),
    wholeTurnTps: plausibleRate(wholeTurnTps),
    elapsedMs: elapsedEnd - elapsedStart,
    modelMs,
    toolMs,
    avgTtftMs: ttftCount ? ttftSum / ttftCount : null,
  };
}

function plausibleRate(tps: number | null): number | null {
  return tps !== null && Number.isFinite(tps) && tps > 0 && tps <= 5000 ? tps : null;
}

function fmtTurnDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return '-';
  if (ms < 100) return '<0.1s';
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  return `${minutes}m${seconds}s`;
}

function fmtTurnRate(tps: number | null): string {
  return tps === null ? '-' : `~${Math.round(tps)} tok/s`;
}

function fmtResetCountdown(resetAt?: string | null, resetText?: string | null): string | null {
  if (resetText?.trim()) return resetText.trim();
  if (!resetAt) return null;
  const target = Date.parse(resetAt);
  if (!Number.isFinite(target)) return null;
  const diffMs = Math.max(0, target - Date.now());
  const mins = Math.floor(diffMs / 60_000);
  const days = Math.floor(mins / (60 * 24));
  const hours = Math.floor((mins % (60 * 24)) / 60);
  const remMins = mins % 60;
  if (days > 0) return `Resets in ${days}d ${hours}h`;
  if (hours > 0) return `Resets in ${hours}h ${remMins}m`;
  return `Resets in ${Math.max(1, remMins)}m`;
}

function QuotaRing({ percent }: { percent: number }) {
  const clamped = Math.max(0, Math.min(100, percent));
  const r = 7;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - clamped / 100);
  const stroke = clamped > 30 ? '#22c55e' : clamped > 10 ? '#f59e0b' : '#ef4444';
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" className="shrink-0 -rotate-90" aria-hidden="true">
      <circle cx="9" cy="9" r={r} fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="2.2" />
      <circle
        cx="9"
        cy="9"
        r={r}
        fill="none"
        stroke={stroke}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={offset}
      />
    </svg>
  );
}

type AgyUsageState = Awaited<ReturnType<typeof vcoreApi.getAntigravityUsage>>;
type CodexQuotaState = Awaited<ReturnType<typeof vcoreApi.getCodexQuota>>['quota'];

function codexWindowLabel(minutes: number | null, fallback: string): string {
  if (!minutes) return fallback;
  if (minutes === 10080) return 'Weekly';
  return minutes % 60 ? `${minutes} min` : `${minutes / 60}h`;
}

export function SessionContextPanel({
  controls,
  messages,
  tokenUsage,
  contextLimit,
  overheadTokens = 0,
  sessionTitle,
  modelLabel,
  providerId,
  providerType,
  createdAt,
  onClose,
  onToggleExpand,
  panelExpanded,
}: Props) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [agyUsage, setAgyUsage] = useState<AgyUsageState | null>(null);
  const [agyUsageLoading, setAgyUsageLoading] = useState(false);
  const [codexQuota, setCodexQuota] = useState<CodexQuotaState | undefined>(undefined);
  const now = useClock(!!codexQuota, 15000);
  const [codexQuotaLoading, setCodexQuotaLoading] = useState(false);
  const [codexQuotaFailed, setCodexQuotaFailed] = useState(false);

  const isAntigravityProvider = providerType === 'antigravity';
  const isCodexProvider = providerType === 'openai_codex' && Boolean(providerId);

  const loadAgyUsage = useCallback(async () => {
    setAgyUsageLoading(true);
    try {
      const res = await vcoreApi.getAntigravityUsage();
      setAgyUsage(res);
    } catch {
      setAgyUsage(null);
    } finally {
      setAgyUsageLoading(false);
    }
  }, []);

  const loadCodexQuota = useCallback(async () => {
    if (!providerId) return;
    setCodexQuotaLoading(true);
    try {
      const res = await vcoreApi.getCodexQuota(providerId);
      setCodexQuota(res.quota);
      setCodexQuotaFailed(false);
    } catch {
      setCodexQuotaFailed(true);
    } finally {
      setCodexQuotaLoading(false);
    }
  }, [providerId]);

  const [prevAgyFlag, setPrevAgyFlag] = useState(isAntigravityProvider);
  if (prevAgyFlag !== isAntigravityProvider) {
    setPrevAgyFlag(isAntigravityProvider);
    if (!isAntigravityProvider) setAgyUsage(null);
  }
  useEffect(() => {
    if (!isAntigravityProvider) return;
    const t = window.setTimeout(() => { void loadAgyUsage(); }, 0);
    return () => window.clearTimeout(t);
  }, [isAntigravityProvider, loadAgyUsage]);

  const codexKey = isCodexProvider && providerId ? providerId : '';
  const [prevCodexKey, setPrevCodexKey] = useState(codexKey);
  if (prevCodexKey !== codexKey) {
    setPrevCodexKey(codexKey);
    if (!codexKey) {
      setCodexQuota(undefined);
      setCodexQuotaFailed(false);
    }
  }
  useEffect(() => {
    if (!isCodexProvider || !providerId) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (disposed) return;
      await loadCodexQuota();
      if (!disposed) {
        timer = setTimeout(() => void poll(), 30_000);
      }
    }
    const initTimer = window.setTimeout(() => { void poll(); }, 0);
    return () => {
      disposed = true;
      window.clearTimeout(initTimer);
      clearTimeout(timer);
    };
  }, [isCodexProvider, providerId, loadCodexQuota, messages.length]);

  const model = useMemo(() => {
    const last = findLastMatching(messages, (m) => m.metadataJson?.model);
    if (last?.metadataJson) {
      const provider = last.metadataJson.provider ? `${last.metadataJson.provider} / ` : '';
      return `${provider}${last.metadataJson.model}`;
    }
    return modelLabel || null;
  }, [messages, modelLabel]);

  const view = useMemo(() => {
    // Newest message that can state the fill. OpenChamber prefers the last
    // assistant reading and treats a compaction as "unknown until the next
    // response"; we fall back to the thread blob when nothing is loaded.
    const usagePending = compactionUsagePending(messages);
    let lastUsage: MessageUsage | null = null;
    if (!usagePending) {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const m = messages[i];
        if (m.senderType !== 'assistant') continue;
        const u = usageOfMsg(m);
        if (fillOf(u) > 0) {
          lastUsage = u;
          break;
        }
      }
      if (!lastUsage && tokenUsage) {
        const fallback: MessageUsage = {
          total_tokens: num(tokenUsage.totalTokens),
          input_tokens: num(tokenUsage.inputTokens),
          output_tokens: num(tokenUsage.outputTokens),
          cached_read_tokens: num(tokenUsage.cachedReadTokens),
          cached_write_tokens: num(tokenUsage.cachedWriteTokens),
          thought_tokens: num(tokenUsage.reasoningTokens),
        };
        if (fillOf(fallback) > 0) lastUsage = fallback;
      }
    }

    const fill = fillOf(lastUsage);
    const hasWindow = contextLimit > 0;
    const pct = hasWindow ? Math.min(999, (fill / contextLimit) * 100) : 0;
    const userMessages = messages.filter((m) => m.senderType === 'user').length;
    const assistantMessages = messages.filter((m) => m.senderType === 'assistant').length;
    const est = estimateBreakdown(messages);
    const other = Math.max(0, fill - est.user - est.assistant - est.tool, overheadTokens);

    return {
      lastUsage,
      usagePending,
      fill,
      hasWindow,
      pct,
      remaining: hasWindow ? Math.max(0, contextLimit - fill) : 0,
      isWarning: pct > 70,
      isDanger: pct > 90,
      messagesCount: messages.length,
      userMessages,
      assistantMessages,
      hit: cacheHit(lastUsage),
      breakdown: { user: est.user, assistant: est.assistant, tool: est.tool, other },
      breakdownTotal: est.user + est.assistant + est.tool + other,
    };
  }, [messages, tokenUsage, contextLimit, overheadTokens]);

  const rawEntries = useMemo(() => buildRawEntries(messages), [messages]);
  const turnStats = useMemo(() => computeTurnStats(messages), [messages]);

  const segments: Array<{ key: string; label: string; value: number; color: string }> = [
    { key: 'user', label: 'User', value: view.breakdown.user, color: '#2f9e44' },
    { key: 'assistant', label: 'Assistant', value: view.breakdown.assistant, color: 'var(--accent)' },
    { key: 'tool', label: 'Tool Calls', value: view.breakdown.tool, color: '#f5a623' },
    { key: 'other', label: 'Other', value: view.breakdown.other, color: 'var(--text-muted)' },
  ];

  const tokenFields: Array<{ label: string; value: number | null }> = [
    {
      label: 'Input',
      value: view.lastUsage == null ? null : freshInput(view.lastUsage),
    },
    { label: 'Output', value: view.lastUsage?.output_tokens ?? null },
    { label: 'Reasoning', value: view.lastUsage?.thought_tokens ?? null },
    { label: 'Cache Read', value: view.lastUsage?.cached_read_tokens ?? null },
    { label: 'Cache Write', value: view.lastUsage?.cached_write_tokens ?? null },
    { label: 'Cache Hit', value: view.hit.hasInput ? view.hit.percent : null },
  ];

  const handleCopy = (id: string, value: string) => {
    navigator.clipboard
      ?.writeText(value)
      .then(() => {
        setCopiedId(id);
        window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
      })
      .catch(() => {
        /* clipboard blocked */
      });
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-subtle)]">
      {/* Header matches the other rail surfaces so switching panels does not
          change the chrome height. */}
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-[var(--border-muted)] px-3">
        <Gauge className="h-4 w-4 text-[var(--text-muted)]" />
        <span className="text-xs font-medium">Context</span>
        <div className="flex-1" />
        {onToggleExpand ? (
          <button
            type="button"
            onClick={onToggleExpand}
            title={panelExpanded ? 'Minimize' : 'Maximize'}
            aria-label={panelExpanded ? 'Minimize' : 'Maximize'}
            className="border-0 bg-transparent p-1 text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            {panelExpanded ? (
              <Minimize className="h-3.5 w-3.5" />
            ) : (
              <Scan className="h-3.5 w-3.5" />
            )}
          </button>
        ) : null}
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            title="Close"
            aria-label="Close"
            className="border-0 bg-transparent p-1 text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {/* Session header */}
        <div className="pt-3">
          <div className="truncate text-sm font-semibold text-[var(--text)]">
            {sessionTitle || 'Conversation'}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[0.6875rem] text-[var(--text-muted)]">
            {model ? <span>{model}</span> : null}
            {model && createdAt ? <span>&middot;</span> : null}
            {createdAt ? <span>{formatDateTime(createdAt)}</span> : null}
          </div>
        </div>

        {controls && <RunControls {...controls} messages={messages} />}
        {/* Context usage */}
        <div className="mt-3 rounded-lg border border-[var(--border-muted)] bg-[var(--bg)]/40 px-3 py-2.5">
          <div className="flex items-baseline justify-between">
            <span className="text-[0.6875rem] text-[var(--text-muted)]">Context</span>
            <span className="text-[0.6875rem] tabular-nums text-[var(--text-muted)]">
              {view.hasWindow ? formatFull(view.fill) : formatTokens(view.fill)}
              {view.hasWindow ? ` / ${formatFull(contextLimit)}` : ''}
            </span>
          </div>
          <div className="mt-2 flex h-1 w-full overflow-hidden rounded-full bg-[var(--border-muted)]">
            {view.hasWindow && view.pct > 0 ? (
              <div
                className="rounded-full transition-all duration-300"
                style={{
                  width: `${Math.max(0.5, view.pct)}%`,
                  backgroundColor: view.pct > 80 ? '#f5a623' : 'var(--accent)',
                }}
              />
            ) : null}
          </div>
          <div className="mt-1.5 text-[0.6875rem] font-medium tabular-nums text-[var(--text)]">
            {view.hasWindow ? `${view.pct.toFixed(1)}% used` : 'Window size unknown'}
          </div>
        </div>

        {/* Stat grid */}
        <div className="mt-3 grid grid-cols-3 gap-2">
          {[
            { label: 'Messages', value: formatFull(view.messagesCount) },
            { label: 'User', value: formatFull(view.userMessages) },
            { label: 'Assistant', value: formatFull(view.assistantMessages) },
          ].map((item) => (
            <div
              key={item.label}
              className="rounded-lg border border-[var(--border-muted)] bg-[var(--bg)]/40 px-2.5 py-2"
            >
              <div className="truncate text-[0.625rem] text-[var(--text-muted)]">{item.label}</div>
              <div className="mt-0.5 text-sm tabular-nums text-[var(--text)]">{item.value}</div>
            </div>
          ))}
        </div>

        {/* Last turn tokens */}
        <div className="mt-3 rounded-lg border border-[var(--border-muted)] bg-[var(--bg)]/40 px-3 py-2.5">
          <div className="text-[0.6875rem] text-[var(--text-muted)]">Last Assistant Message</div>
          {view.usagePending ? (
            // OpenChamber parity: after a compaction the numbers above
            // describe a request that no longer exists, so say what is
            // actually true instead of printing them.
            <div className="mt-2 flex items-start gap-2 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
              <Sparkles className="mt-0.5 h-3 w-3 shrink-0" />
              <span>
                <span className="text-[var(--text)]">Context compacted.</span> Usage updates after the
                next response.
              </span>
            </div>
          ) : (
            <div className="mt-2 grid grid-cols-3 gap-x-3 gap-y-2.5">
              {tokenFields.map((f) => (
                <div key={f.label}>
                  <div className="truncate text-[0.625rem] text-[var(--text-muted)]">{f.label}</div>
                  <div className="mt-0.5 text-xs tabular-nums text-[var(--text)]">
                    {f.value === null
                      ? '-'
                      : f.label === 'Cache Hit'
                        ? `${f.value.toFixed(1)}%`
                        : formatFull(f.value)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Turn stats (OpenChamber telemetry parity) */}
        {turnStats ? (
          <div className="mt-3 rounded-lg border border-[var(--border-muted)] bg-[var(--bg)]/40 px-3 py-2.5">
            <div className="flex items-baseline justify-between">
              <span className="flex items-center gap-1.5 text-[0.6875rem] text-[var(--text-muted)]">
                <BarChart2 className="h-3 w-3" /> Turn stats
              </span>
              {turnStats.responseTps !== null ? (
                <span className="text-[0.6875rem] tabular-nums text-[var(--text-muted)]">
                  {fmtTurnRate(turnStats.responseTps)}
                </span>
              ) : null}
            </div>
            <div className="mt-2 space-y-1">
              {[
                { label: 'Response', value: fmtTurnRate(turnStats.responseTps) },
                { label: 'Whole turn', value: fmtTurnRate(turnStats.wholeTurnTps) },
                { label: 'Elapsed', value: fmtTurnDuration(turnStats.elapsedMs) },
                { label: 'Model time', value: fmtTurnDuration(turnStats.modelMs) },
                { label: 'Tool time', value: fmtTurnDuration(turnStats.toolMs) },
                { label: 'Average TTFT', value: fmtTurnDuration(turnStats.avgTtftMs) },
              ].map((row) => (
                <div key={row.label} className="flex items-center justify-between gap-2">
                  <span className="text-[0.6875rem] text-[var(--text-muted)]">{row.label}</span>
                  <span className="text-[0.6875rem] tabular-nums text-[var(--text)]">{row.value}</span>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {/* Context breakdown */}
        <div className="mt-3">
          <div className="flex h-1 w-full overflow-hidden rounded-full bg-[var(--border-muted)]">
            {segments.map((s) => {
              if (s.value <= 0 || view.breakdownTotal <= 0) return null;
              return (
                <div
                  key={s.key}
                  style={{
                    width: `${(s.value / view.breakdownTotal) * 100}%`,
                    backgroundColor: s.color,
                  }}
                />
              );
            })}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            {segments.map((s) => {
              const pct = view.breakdownTotal > 0 ? (s.value / view.breakdownTotal) * 100 : 0;
              return (
                <div key={s.key} className="inline-flex items-center gap-1.5">
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: s.color }}
                  />
                  <span className="text-[0.6875rem] text-[var(--text-muted)]">
                    {s.label} <span className="tabular-nums">{pct.toFixed(0)}%</span>
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {isCodexProvider ? (
          <div className="mt-3 rounded-lg border border-[var(--border-muted)] bg-[var(--bg)]/40 px-3 py-2.5 text-[0.6875rem] text-[var(--text-muted)]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="font-medium text-[var(--text)]">Codex quota</span>
                <span className="text-[0.65rem] text-[var(--text-muted)]">Account-wide</span>
              </div>
              <button
                type="button"
                onClick={() => void loadCodexQuota()}
                disabled={codexQuotaLoading}
                title="Refresh Codex quota"
                className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)] disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${codexQuotaLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>
            {codexQuota ? (
              <div className="mt-2 space-y-2">
                {(['primary', 'secondary'] as const).map((slot) => {
                  const w = codexQuota[slot];
                  if (!w) return null;
                  const label = codexWindowLabel(w.minutes, slot === 'primary' ? 'Primary' : 'Secondary');
                  const expired = w.resetAt !== null && w.resetAt <= now;
                  const remaining = Math.max(0, Math.min(100, Number((100 - w.used).toFixed(2))));
                  return (
                    <div key={slot} className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span>{label}</span>
                        <div className="flex items-center gap-1.5">
                          <span className="tabular-nums text-[var(--text)]">
                            {expired ? 'Awaiting new data' : `${remaining}% left`}
                          </span>
                          {!expired ? <QuotaRing percent={Math.round(remaining)} /> : null}
                        </div>
                      </div>
                      {!expired && w.resetAt ? (
                        <div className="text-[0.65rem] text-[var(--text-muted)]/80">
                          Resets {formatDateTime(new Date(w.resetAt).toISOString())}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
                <div className="text-[0.65rem] text-[var(--text-muted)]/80">
                  Last observed {formatDateTime(new Date(codexQuota.observedAt).toISOString())}
                </div>
              </div>
            ) : !codexQuotaFailed ? (
              <div className="mt-2">
                {codexQuota === undefined
                  ? 'Loading...'
                  : 'Waiting for a Codex response with quota data.'}
              </div>
            ) : (
              <div className="mt-2">Could not refresh quota.</div>
            )}
          </div>
        ) : null}

        {isAntigravityProvider && agyUsage?.installed && agyUsage.available ? (
          <div className="mt-3 rounded-lg border border-[var(--border-muted)] bg-[var(--bg)]/40 px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[0.6875rem] font-medium text-[var(--text-muted)]">Usage</span>
              <button
                type="button"
                onClick={() => void loadAgyUsage()}
                disabled={agyUsageLoading}
                title="Refresh Antigravity CLI usage"
                className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)] disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${agyUsageLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>
            {agyUsage.groups.length > 0 ? (
              <div className="mt-2 space-y-2.5">
                {agyUsage.groups.map((group) => (
                  <div key={group.name} className="space-y-1.5">
                    <div className="text-[0.75rem] font-semibold text-[var(--text)]">{group.name}</div>
                    {group.items.map((item) => {
                      const resetLine = fmtResetCountdown(item.resetAt, item.resetText);
                      const pct = Math.round(item.remainingPercent);
                      return (
                        <div key={`${group.name}:${item.label}`} className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[0.6875rem] text-[var(--text-muted)]">{item.label}</div>
                            {resetLine ? (
                              <div className="text-[0.65rem] text-[var(--text-muted)]/80">{resetLine}</div>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                            <span className="text-[0.6875rem] tabular-nums text-[var(--text-muted)]">
                              {pct}% left
                            </span>
                            <QuotaRing percent={pct} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            ) : (
              <div className="mt-2 text-[0.6875rem] text-[var(--text-muted)]">
                Usage format not recognized.
              </div>
            )}
          </div>
        ) : null}

        {view.hasWindow && (view.isWarning || view.isDanger) ? (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-[var(--border-muted)] bg-[var(--bg)]/40 px-3 py-2">
            <AlertTriangle
              className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${view.isDanger ? 'text-[#e5484d]' : 'text-[#f5a623]'}`}
            />
            <div className="text-[0.6875rem] leading-snug text-[var(--text-muted)]">
              {view.isDanger ? 'Past 90%.' : 'Past 70%.'} Remaining {formatTokens(view.remaining)}{' '}
              tokens.
            </div>
          </div>
        ) : null}

        {/* Raw messages */}
        <div className="mt-4">
          <div className="text-[0.6875rem] text-[var(--text-muted)]">Raw Messages</div>
          {rawEntries.length === 0 ? (
            <div className="mt-2 text-[0.6875rem] text-[var(--text-muted)]">
              No messages loaded yet.
            </div>
          ) : (
            <div className="mt-2 space-y-1">
              {reversedCopy(rawEntries).map((entry) => {
                const isOpen = expanded[entry.id] === true;
                const json = isOpen ? JSON.stringify(entry.json, null, 2) : '';
                return (
                  <div
                    key={entry.id}
                    className="overflow-hidden rounded-lg border border-[var(--border-muted)] bg-[var(--bg)]/40"
                  >
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                      aria-expanded={isOpen}
                      onClick={() =>
                        setExpanded((prev) => ({ ...prev, [entry.id]: !prev[entry.id] }))
                      }
                    >
                      {isOpen ? (
                        <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                      ) : (
                        <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                      )}
                      {entry.role === 'user' ? (
                        <span className="min-w-0 flex-1 truncate text-[0.6875rem] text-[var(--text-muted)]">
                          <span className="text-[var(--text)]">user:</span> {entry.snippet}
                        </span>
                      ) : (
                        <>
                          <span className="min-w-0 flex-1 truncate text-[0.6875rem] text-[var(--text-muted)]">
                            {entry.label}
                          </span>
                          {entry.io ? (
                            <span className="shrink-0 text-[0.6875rem] tabular-nums text-[var(--text-muted)]">
                              {entry.io}
                            </span>
                          ) : null}
                        </>
                      )}
                      <span className="shrink-0 text-[0.6875rem] text-[var(--text-muted)]">
                        {entry.time}
                      </span>
                    </button>
                    {isOpen ? (
                      <div className="relative border-t border-[var(--border-muted)]">
                        <button
                          type="button"
                          className="absolute right-1.5 top-1.5 z-10 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text)]"
                          title={copiedId === entry.id ? 'Copied' : 'Copy JSON'}
                          aria-label={copiedId === entry.id ? 'Copied' : 'Copy JSON'}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleCopy(entry.id, json);
                          }}
                        >
                          <Copy className="h-3 w-3" />
                        </button>
                        <pre className="max-h-[20rem] overflow-y-auto whitespace-pre-wrap p-2.5 text-[0.625rem] leading-snug text-[var(--text-muted)] [overflow-wrap:anywhere]">
                          {json}
                        </pre>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
