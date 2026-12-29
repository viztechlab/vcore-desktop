import { useState } from 'react';
import { ChevronRight, Scissors, XCircle } from 'lucide-react';
import { MessageDto } from '../lib/api';
import { Markdown } from './ChatMarkdown';

/**
 * Compaction checkpoint row - port of DPCORE `compaction-divider.tsx`.
 * A collapsed line with a scissors icon, "Conversation compacted", and a
 * disclosure that opens the model-facing summary as Markdown.
 */
export function isCompactionMarker(m: MessageDto): boolean {
  if (m.senderType !== 'system') return false;
  const content = m.content ?? '';
  return (
    m.senderName === 'Context Compaction' ||
    /^\[Compacted \d+ earlier messages\]/.test(content) ||
    /^Conversation compacted[.\s]/i.test(content)
  );
}

export function readCompactionSummary(m: MessageDto): string {
  const meta = (m.metadataJson ?? {}) as Record<string, unknown>;
  if (typeof meta.summary === 'string' && meta.summary.trim()) return meta.summary.trim();
  return (m.content ?? '')
    .replace(/^\[Compacted \d+ earlier messages\]\s*/i, '')
    .replace(/^Conversation compacted\.\s*Summary:\s*/i, '')
    .replace(/^Conversation compacted\.\s*/i, '')
    .trim();
}

export function CompactionDivider({ message }: { message: MessageDto }) {
  const [open, setOpen] = useState(false);
  const summary = readCompactionSummary(message);
  const failed = message.status === 'failed';
  const title = failed ? 'Compaction failed' : 'Conversation compacted';
  const toggleLabel = open ? 'Hide summary' : 'Show summary';

  return (
    <div className="w-full my-1">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={toggleLabel}
        title={toggleLabel}
        className="inline-flex items-center gap-1.5 text-[13px] text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer select-none leading-none bg-transparent border-0 p-0 transition-colors"
      >
        <span className="inline-flex items-center justify-center shrink-0 w-[14px] h-[14px]">
          {failed ? (
            <XCircle className="w-3.5 h-3.5 text-[var(--error)]" />
          ) : (
            <Scissors className="w-3.5 h-3.5" />
          )}
        </span>
        <span className="whitespace-nowrap">{title}</span>
        <span
          className={`inline-flex items-center shrink-0 text-[var(--text-muted)] transition-transform duration-200 ${
            open ? 'rotate-90' : ''
          }`}
        >
          <ChevronRight className="w-3 h-3" />
        </span>
      </button>
      {open && summary && (
        <div className="text-[13px] leading-[1.7] p-[10px_14px] mt-1.5 ml-5 bg-[var(--bg-elevated)] border border-[var(--border)] rounded-[8px] max-h-[60vh] overflow-y-auto">
          <Markdown content={summary} />
        </div>
      )}
    </div>
  );
}
