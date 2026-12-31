import { useEffect, useState } from 'react';
import { Bot, Check, ChevronRight, Loader2, X } from 'lucide-react';
import type { UiToolCall } from './ToolCallsGroup';

export function isSubagentRunning(tc: UiToolCall): boolean {
  return (
    tc.name === 'task' &&
    (tc.status === 'running' || tc.status === 'streaming')
  );
}

type SubagentStep = {
  id?: string;
  name?: string;
  detail?: string;
  status?: 'running' | 'ok' | 'error';
  durationMs?: number;
};

type SubagentProgress = {
  stage?: string;
  model?: string;
  continued?: boolean;
  turn?: number;
  maxTurns?: number;
  totalTools?: number;
  currentTool?: string;
  startedAt?: number;
  steps?: SubagentStep[];
};

function argsOf(tc: UiToolCall): Record<string, unknown> {
  const raw = tc.args ?? tc.arguments;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // fall through
    }
  }
  return {};
}

function formatElapsed(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}m ${s}s`;
}

function formatDuration(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function SubagentCard({ tool }: { tool: UiToolCall }) {
  const args = argsOf(tool);
  const progress = (args.progress ?? {}) as SubagentProgress;
  const description =
    (typeof args.description === 'string' && args.description.trim()) ||
    'Subagent task';
  const profile =
    (typeof args.subagent_type === 'string' && args.subagent_type.trim()) ||
    (typeof args.assistant === 'string' && args.assistant.trim()) ||
    'general';
  const continued = Boolean(progress.continued ?? args.session_id ?? args.sessionId);
  const turn = typeof progress.turn === 'number' ? progress.turn : 0;
  const maxTurns = typeof progress.maxTurns === 'number' ? progress.maxTurns : undefined;
  const totalTools = typeof progress.totalTools === 'number' ? progress.totalTools : 0;
  const stage = typeof progress.stage === 'string' ? progress.stage : 'starting';
  const allSteps = Array.isArray(progress.steps) ? progress.steps : [];
  const hiddenCount = Math.max(0, allSteps.length - 5);
  const steps = allSteps.slice(-5);

  const startedAt =
    (typeof progress.startedAt === 'number' && progress.startedAt > 0
      ? progress.startedAt
      : typeof tool.startedAt === 'number' && tool.startedAt > 0
        ? tool.startedAt
        : null);

  const [now, setNow] = useState(() => Date.now());
  const [fallbackStart] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const elapsed = formatElapsed(now - (startedAt ?? fallbackStart));
  const hasRunningStep = steps.some((s) => s.status === 'running');

  return (
    <button
      type="button"
      onClick={() => {
        window.dispatchEvent(
          new CustomEvent('vcore:inspect-subagent', { detail: { id: tool.id } }),
        );
      }}
      className="group w-full text-left rounded-lg border px-3 py-2 text-[12px] transition-colors hover:brightness-105 cursor-pointer"
      style={{
        borderColor: 'color-mix(in srgb, var(--accent) 32%, var(--border))',
        background: 'color-mix(in srgb, var(--bg-elevated) 82%, transparent)',
      }}
      title="Click to inspect full subagent activity in the Subagents panel"
    >
      <div className="flex items-center gap-2 min-w-0">
        <Loader2
          size={13}
          className="animate-spin shrink-0"
          style={{ color: 'var(--accent)' }}
        />
        <span
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium shrink-0"
          style={{
            background: 'color-mix(in srgb, var(--accent) 14%, transparent)',
            color: 'var(--accent)',
          }}
        >
          <Bot size={11} />
          {profile}
        </span>
        <span
          className="font-medium truncate min-w-0 flex-1"
          style={{ color: 'var(--text)' }}
          title={description}
        >
          {continued ? `Continue - ${description}` : description}
        </span>
        <span
          className="shrink-0 font-mono text-[10.5px] tabular-nums"
          style={{ color: 'var(--text-muted)' }}
        >
          {turn > 0 ? `Turn ${turn}${maxTurns ? '/' + maxTurns : ''}` : 'Starting'}
          {totalTools > 0 ? ` · ${totalTools} tool${totalTools === 1 ? '' : 's'}` : ''}
          {` · ${elapsed}`}
        </span>
        <ChevronRight
          size={13}
          className="shrink-0 opacity-40 group-hover:opacity-90 transition-opacity"
          style={{ color: 'var(--text-muted)' }}
        />
      </div>

      <div
        className="mt-1.5 pl-4 border-l space-y-1"
        style={{ borderColor: 'var(--border)' }}
      >
        {hiddenCount > 0 && (
          <div className="text-[10px] font-mono opacity-60" style={{ color: 'var(--text-muted)' }}>
            +{hiddenCount} earlier step{hiddenCount === 1 ? '' : 's'}
          </div>
        )}
        {steps.map((step, idx) => (
          <div
            key={step.id || `${step.name}-${idx}`}
            className="flex items-center gap-1.5 text-[11px] min-w-0"
            style={{
              color:
                step.status === 'error'
                  ? 'var(--error)'
                  : step.status === 'running'
                    ? 'var(--text)'
                    : 'var(--text-muted)',
            }}
          >
            {step.status === 'running' ? (
              <Loader2 size={11} className="animate-spin shrink-0" style={{ color: 'var(--accent)' }} />
            ) : step.status === 'error' ? (
              <X size={11} className="shrink-0" style={{ color: 'var(--error)' }} />
            ) : (
              <Check size={11} className="shrink-0" style={{ color: 'var(--success)' }} />
            )}
            <span className="font-mono shrink-0">{step.name || 'tool'}</span>
            {step.detail && (
              <span className="truncate opacity-80 min-w-0 flex-1" title={step.detail}>
                {step.detail}
              </span>
            )}
            {step.status !== 'running' && step.durationMs != null && (
              <span className="shrink-0 font-mono text-[10px] opacity-65 tabular-nums">
                {formatDuration(step.durationMs)}
              </span>
            )}
          </div>
        ))}
        {!hasRunningStep && (
          <div
            className="flex items-center gap-1.5 text-[11px] animate-pulse"
            style={{ color: 'var(--text-muted)' }}
          >
            <span>
              {stage === 'thinking'
                ? 'Thinking…'
                : stage === 'starting'
                  ? 'Starting subagent…'
                  : 'Working…'}
            </span>
          </div>
        )}
      </div>
    </button>
  );
}
