import type { MessageDto } from './api';

/**
 * Shared context-window math for the composer usage ring and the Context rail
 * panel. Both readouts MUST print the same number: the indicator used to be
 * computed separately from the panel, so a `/compact` or a per-message usage
 * reading could make them disagree (DPCORE resolves both from the newest
 * measured reading, OpenChamber style).
 */

export interface SessionTokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  totalTokens?: number;
}

export type MessageUsage = {
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cached_read_tokens: number;
  cached_write_tokens: number;
  thought_tokens: number;
};

export const num = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;

export const fillOf = (u: MessageUsage | null | undefined): number => {
  if (!u) return 0;
  const total = num(u.total_tokens);
  if (total > 0) return total;
  return num(u.input_tokens) + num(u.output_tokens);
};

export const freshInput = (u: MessageUsage | null | undefined): number => {
  if (!u) return 0;
  return Math.max(
    0,
    num(u.input_tokens) - num(u.cached_read_tokens) - num(u.cached_write_tokens)
  );
};

export const cacheHit = (
  u: MessageUsage | null | undefined
): { percent: number; hasInput: boolean } => {
  const input = num(u?.input_tokens);
  if (input <= 0 || u?.cached_read_tokens == null) return { percent: 0, hasInput: false };
  const read = num(u.cached_read_tokens);
  return { percent: Math.max(0, Math.min(100, (read / input) * 100)), hasInput: true };
};

export const usageOfMsg = (m: MessageDto): MessageUsage | null => {
  const u = m.usageJson;
  if (!u) return null;
  const mapped: MessageUsage = {
    total_tokens: num(u.totalTokens ?? u.total_tokens),
    input_tokens: num(u.inputTokens ?? u.input_tokens),
    output_tokens: num(u.outputTokens ?? u.output_tokens),
    cached_read_tokens: num(u.cachedReadTokens ?? u.cached_read_tokens),
    cached_write_tokens: num(u.cachedWriteTokens ?? u.cached_write_tokens),
    thought_tokens: num(u.reasoningTokens ?? u.thought_tokens),
  };
  return fillOf(mapped) > 0 ? mapped : null;
};

/**
 * A compaction checkpoint row. VCORE persists one as a system message
 * (`[Compacted N earlier messages] ...`), and DPCORE uses a separate
 * `contentType: 'system'` row - accept both shapes.
 */
export const isCompactionRow = (m: MessageDto): boolean => {
  if (m.senderType !== 'system') return false;
  const content = String(m.content ?? '');
  return (
    content.startsWith('[Compacted ') ||
    content.startsWith('Conversation compacted.') ||
    m.senderName === 'Context Compaction'
  );
};

/**
 * True when the newest COMPACTION is more recent than the newest MEASURED
 * usage - the context just shrank, so every number on screen still describes
 * the pre-compaction request ("Context compacted. Usage updates after the next
 * response.").
 */
export const compactionUsagePending = (messages: MessageDto[]): boolean => {
  let compactedAt = 0;
  let measuredAt = 0;
  for (const m of messages) {
    const at = Date.parse(String(m.createdAt ?? '')) || 0;
    if (isCompactionRow(m)) compactedAt = Math.max(compactedAt, at);
    if (m.senderType === 'assistant' && fillOf(usageOfMsg(m)) > 0) {
      measuredAt = Math.max(measuredAt, at);
    }
  }
  return compactedAt > 0 && compactedAt > measuredAt;
};

export const estimateChars = (value: unknown): number => {
  if (typeof value === 'string') return value.length;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).length;
  if (Array.isArray(value)) return value.reduce<number>((sum, x) => sum + estimateChars(x), 0);
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).reduce<number>(
      (sum, x) => sum + estimateChars(x),
      0
    );
  }
  return 0;
};

export const reasoningTextOf = (m: MessageDto): string | null => {
  const thinking = typeof m.metadataJson?.thinking === 'string' ? m.metadataJson.thinking.trim() : '';
  return thinking || null;
};

export const estimateBreakdown = (
  messages: MessageDto[]
): { user: number; assistant: number; tool: number; other: number } => {
  // Start from the newest compaction checkpoint forward so pre-compaction
  // history does not double-count against the active context window.
  let startIdx = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (isCompactionRow(messages[i])) {
      startIdx = i;
      break;
    }
  }
  let user = 0;
  let assistant = 0;
  let tool = 0;
  let other = 0;
  for (let i = startIdx; i < messages.length; i += 1) {
    const m = messages[i];
    if (m.senderType === 'user') {
      user += (m.content ?? '').length;
    } else if (m.senderType === 'assistant') {
      const thinking = reasoningTextOf(m) ?? '';
      assistant += (m.content ?? '').length + thinking.length;
      for (const tc of m.toolCallsJson ?? []) {
        const rec = tc as Record<string, unknown>;
        tool += estimateChars(rec?.arguments ?? rec?.args);
        if (typeof rec?.resultChars === 'number' && rec.resultChars > 0) {
          tool += rec.resultChars;
        } else if (rec?.result !== undefined) {
          tool += estimateChars(rec.result);
        } else if (rec?.resultPreview !== undefined) {
          tool += estimateChars(rec.resultPreview);
        }
      }
    } else {
      other += (m.content ?? '').length;
    }
  }
  return {
    user: Math.ceil(user / 4),
    assistant: Math.ceil(assistant / 4),
    tool: Math.ceil(tool / 4),
    other: Math.ceil(other / 4),
  };
};

/** Newest measured fill: per-message usage first, thread usage blob fallback. */
export const resolveMeasuredUsage = (
  messages: MessageDto[],
  tokenUsage: SessionTokenUsage | null,
  usagePending: boolean
): MessageUsage | null => {
  if (usagePending) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m.senderType !== 'assistant') continue;
    const u = usageOfMsg(m);
    if (fillOf(u) > 0) return u;
  }
  if (tokenUsage) {
    const fallback: MessageUsage = {
      total_tokens: num(tokenUsage.totalTokens),
      input_tokens: num(tokenUsage.inputTokens),
      output_tokens: num(tokenUsage.outputTokens),
      cached_read_tokens: num(tokenUsage.cachedReadTokens),
      cached_write_tokens: num(tokenUsage.cachedWriteTokens),
      thought_tokens: num(tokenUsage.reasoningTokens),
    };
    if (fillOf(fallback) > 0) return fallback;
  }
  return null;
};

/** Compact token label (DPCORE `formatTokenCount`): 294,986 / 500K / 1.0M. */
export const formatTokenCount = (n: number, compact = false): string => {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (compact) {
    if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
    if (n >= 1_000) return (n / 1_000).toFixed(n % 1_000 === 0 ? 0 : 1) + 'K';
  }
  return n.toLocaleString();
};
