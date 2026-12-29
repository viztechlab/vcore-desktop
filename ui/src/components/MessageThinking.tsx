import { ActivityHeadline } from './ActivityHeadline';
import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { usePreferences } from '../lib/preferences';
import { extractReasoningHeading } from '../lib/tool-activity';

/** Format ms as "12s" or "1m 5s". */
function fmtDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return seconds + 's';
  return Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's';
}

/**
 * opencode-style reasoning row: "Thinking" with its latest reasoning heading
 * while the model is still writing, then "Thought" (plus heading, and the
 * duration inline once it is long enough) after the step settles.
 *
 */
export function MessageThinking({
  text,
  isStreaming,
  isFailed = false,
  durationMs,
  startedAt,
}: {
  text: string;
  isStreaming: boolean;
  isFailed?: boolean;
  durationMs?: number | null;
  startedAt?: number | null;
}) {
  const [prefs] = usePreferences();
  const [manual,setExpanded] = useState<boolean>();
  const expanded = manual ?? Boolean(isStreaming && prefs.expandThinkingWhileStreaming);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isStreaming && expanded && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [text, isStreaming, expanded]);

  if (!prefs.showThinkingBlocks) return null;

  const heading = extractReasoningHeading(text);
  const streaming = isStreaming;

  const knownDuration =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : null;
  const word = streaming ? 'Thinking' : isFailed ? 'Thinking failed' : 'Thought';
  const settledSecs = !streaming && knownDuration !== null ? Math.round(knownDuration / 1000) : null;
  // opencode keeps sub-10s thought durations in the tooltip only.
  const inlineDuration =
    settledSecs !== null && settledSecs >= 10 ? fmtDuration(knownDuration!) : null;
  const tooltip =
    knownDuration !== null
      ? `${word}${heading ? ` ${heading}` : ''} · ${fmtDuration(knownDuration)}`
      : undefined;
  const hasDetails = Boolean(text.trim());
  const showBody = hasDetails && expanded;

  return (
    <div className="my-0.5 w-full min-w-0">
      {heading && <ActivityHeadline text={heading} active={streaming} />}
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        disabled={!hasDetails}
        aria-expanded={showBody}
        title={tooltip}
        className="inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-[4px] border-0 bg-transparent px-0 text-left text-[13px] leading-5 text-[var(--text-muted)] hover:text-[var(--text)] transition-colors cursor-pointer disabled:cursor-default"
      >
        <span
          className={`shrink-0 whitespace-nowrap ${
            streaming ? 'vc-shimmer-text font-medium' : isFailed ? 'text-[var(--error)]' : ''
          }`}
        >
          {word}
        </span>
        {inlineDuration && (
          <span className="shrink-0 text-[11.5px] tabular-nums opacity-80">· {inlineDuration}</span>
        )}
        {hasDetails && (
          <ChevronRight
            className={`h-3 w-3 shrink-0 transition-transform duration-150 ${showBody ? 'rotate-90' : ''}`}
          />
        )}
      </button>
      {showBody && (
        <div
          ref={bodyRef}
          className="mt-0.5 border-l pl-3 text-[13px] leading-[1.65] whitespace-pre-wrap break-words max-h-[220px] overflow-y-auto text-[var(--text-muted)]"
          style={{ borderColor: 'var(--border)' }}
        >
          {text}
        </div>
      )}
    </div>
  );
}
