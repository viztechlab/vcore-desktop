import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Copy } from 'lucide-react';
import type { MessageDto } from '../lib/api';
import { reversedCopy } from '../lib/array-order';
import {
  freshInput,
  isCompactionRow,
  num,
  reasoningTextOf,
  usageOfMsg,
} from '../lib/contextUsage';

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

/**
 * Raw message records with expandable JSON, shared by the Context panel.
 * Lives inside the Agent run > History tab so the records are not listed twice.
 */
export function RawMessages({ messages }: { messages: MessageDto[] }) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const rawEntries = useMemo(() => buildRawEntries(messages), [messages]);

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
    <div>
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
                  onClick={() => setExpanded((prev) => ({ ...prev, [entry.id]: !prev[entry.id] }))}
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
  );
}
