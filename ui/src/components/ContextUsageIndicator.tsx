import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Gauge } from 'lucide-react';
import type { MessageDto } from '../lib/api';
import {
  compactionUsagePending,
  estimateBreakdown,
  fillOf,
  formatTokenCount,
  resolveMeasuredUsage,
  type SessionTokenUsage,
} from '../lib/contextUsage';

interface Props {
  messages: MessageDto[];
  /** Thread-level usage blob fallback when messages carry no usageJson. */
  tokenUsage: SessionTokenUsage | null;
  /** Context window size in tokens (0 = unknown -> hollow track). */
  contextLimit: number;
  /** Fixed per-request cost (system prompt + tool schemas), when known. */
  overheadTokens?: number;
  /** Click -> open the Context panel in the right rail. */
  onOpenPanel?: () => void;
  size?: number;
  className?: string;
}

const POPOVER_WIDTH = 272;

/**
 * Context usage ring next to the composer send button - VCORE Cowork
 * (`context-usage-indicator.tsx`, AionUI port) parity.
 *
 * Shows how much of the model's context window the conversation has used:
 * warning >70%, danger >90%; a hollow track (no percentage) when the window is
 * unknown. Hovering opens the honest numbers popover (prompt/cached/output,
 * remaining room, fixed overhead); clicking opens the Context rail panel.
 * Numbers come from the same shared helpers as SessionContextPanel, so the
 * ring and the panel always agree.
 */
export function ContextUsageIndicator({
  messages,
  tokenUsage,
  contextLimit,
  overheadTokens = 0,
  onOpenPanel,
  size = 20,
  className = '',
}: Props) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const closeTimer = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ left: 0, bottom: 0 });

  const usagePending = useMemo(() => compactionUsagePending(messages), [messages]);
  const measured = useMemo(
    () => resolveMeasuredUsage(messages, tokenUsage, usagePending),
    [messages, tokenUsage, usagePending]
  );
  const estimate = useMemo(() => estimateBreakdown(messages), [messages]);
  const estimatedTotal =
    contextLimit > 0
      ? estimate.user + estimate.assistant + estimate.tool + estimate.other + overheadTokens
      : 0;

  const total = measured ? fillOf(measured) : estimatedTotal;
  const hasWindow = contextLimit > 0;
  const pct = hasWindow ? (total / contextLimit) * 100 : 0;
  const remaining = hasWindow ? Math.max(0, contextLimit - total) : 0;
  const isWarning = pct > 70;
  const isDanger = pct > 90;
  const usingEstimate = !usagePending && !measured && estimatedTotal > 0;

  const cancelClose = useCallback(() => {
    if (closeTimer.current) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);
  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      setOpen(false);
    }, 160);
  }, [cancelClose]);
  const show = useCallback(() => {
    cancelClose();
    setOpen(true);
  }, [cancelClose]);

  const updatePos = useCallback(() => {
    const el = buttonRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const left = Math.max(
      8,
      Math.min(rect.right - POPOVER_WIDTH, window.innerWidth - POPOVER_WIDTH - 8)
    );
    setPos({ left, bottom: window.innerHeight - rect.top + 8 });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePos();
    const onChange = () => updatePos();
    window.addEventListener('resize', onChange);
    window.addEventListener('scroll', onChange, true);
    return () => {
      window.removeEventListener('resize', onChange);
      window.removeEventListener('scroll', onChange, true);
    };
  }, [open, updatePos]);

  useEffect(() => () => cancelClose(), [cancelClose]);

  // Nothing to say before the first message exists: no measured usage and no
  // conversation estimate (DPCORE parity - the ring appears with the first turn).
  if (!usagePending && !measured && estimatedTotal <= 0) return null;

  const strokeWidth = 1.8;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (Math.min(100, pct) / 100) * circumference;
  const stroke = isDanger ? '#e5484d' : isWarning ? '#f5a623' : 'var(--text)';

  const breakdown: string[] = [];
  if (measured) {
    const notes: string[] = [];
    if (measured.cached_read_tokens > 0) notes.push(`cached ${formatTokenCount(measured.cached_read_tokens)}`);
    if (measured.cached_write_tokens > 0) notes.push(`written ${formatTokenCount(measured.cached_write_tokens)}`);
    if (measured.input_tokens > 0) {
      breakdown.push(
        `Prompt ${formatTokenCount(measured.input_tokens)}${notes.length ? ` (${notes.join(', ')})` : ''}`
      );
    }
    if (measured.output_tokens > 0) {
      const reasoning =
        measured.thought_tokens > 0 ? ` (reasoning ${formatTokenCount(measured.thought_tokens)})` : '';
      breakdown.push(`Output ${formatTokenCount(measured.output_tokens)}${reasoning}`);
    }
  }

  const label = usagePending
    ? 'Context compacted'
    : hasWindow
      ? `Context ${formatTokenCount(total)} / ${formatTokenCount(contextLimit, true)} (${pct.toFixed(1)}%)`
      : `Context ${formatTokenCount(total)} tokens used`;

  const popover =
    open && typeof document !== 'undefined' ? (
      <div
        role="tooltip"
        className="pointer-events-none fixed z-[2000] rounded-md px-2.5 py-2 text-[11px] leading-[1.45]"
        style={{
          left: pos.left,
          bottom: pos.bottom,
          width: POPOVER_WIDTH,
          background: 'var(--bg-popover)',
          border: '1px solid var(--border-strong)',
          color: 'var(--text)',
          boxShadow: 'var(--oc-elevation-floating)',
        }}
      >
        {usagePending ? (
          <>
            <div className="font-medium">Context compacted.</div>
            <div className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
              Usage updates after the next response.
            </div>
          </>
        ) : (
          <>
            <div className="font-medium">
              {hasWindow
                ? `Context ${formatTokenCount(total)} / ${formatTokenCount(contextLimit, true)} (${pct.toFixed(1)}%)`
                : `Context ${formatTokenCount(total)} tokens used`}
            </div>
            {usingEstimate && (
              <div className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Estimated from the conversation - this run has not been measured yet.
              </div>
            )}
            {hasWindow ? (
              <>
                <div className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {formatTokenCount(contextLimit, true)} context window
                </div>
                <div className="mt-1" style={{ color: 'var(--text-muted)' }}>
                  Used {pct.toFixed(1)}% -{' '}
                  {remaining > 0 ? `${formatTokenCount(remaining, true)} left` : 'no room left'}
                </div>
              </>
            ) : (
              <div className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Context window size unknown
              </div>
            )}
            {breakdown.length > 0 && (
              <div className="mt-1" style={{ color: 'var(--text-muted)' }}>
                {breakdown.join(' · ')}
              </div>
            )}
            {overheadTokens > 0 && (
              <div className="mt-1" style={{ color: 'var(--text-muted)' }}>
                Fixed overhead {formatTokenCount(overheadTokens, true)} (system + tools) - not history,
                compaction cannot reduce it
              </div>
            )}
            {onOpenPanel && (
              <div
                className="mt-1.5 flex items-center gap-1"
                style={{ color: 'var(--text-muted)', opacity: 0.85 }}
              >
                <Gauge className="h-3 w-3" />
                <span>Click to open the Context panel</span>
              </div>
            )}
          </>
        )}
      </div>
    ) : null;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        title={label}
        aria-label={`${label} - context usage`}
        onClick={() => {
          setOpen(false);
          onOpenPanel?.();
        }}
        onMouseEnter={show}
        onMouseLeave={scheduleClose}
        onFocus={show}
        onBlur={scheduleClose}
        className={`relative inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-transparent bg-transparent p-0 transition-colors hover:bg-[var(--bg-hover)] ${className}`}
      >
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="block shrink-0"
          style={{ transform: 'rotate(-90deg)' }}
        >
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth={strokeWidth}
          />
          {!usagePending && hasWindow && (
            <circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke={stroke}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              style={{ transition: 'stroke-dashoffset 0.3s ease, stroke 0.3s ease' }}
            />
          )}
        </svg>
      </button>
      {popover ? createPortal(popover, document.body) : null}
    </>
  );
}
