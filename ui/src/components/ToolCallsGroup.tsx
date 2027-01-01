import { AgyStep } from './AgyStep';
import { ActivityHeadline } from './ActivityHeadline';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPatch } from 'diff';
import { ChangeView } from './ChangeView';
import { vcoreApi } from '../lib/api';
import { Check, ChevronRight, Copy } from 'lucide-react';
import { FOLD_STATE_KEYS, readFoldChoice, writeFoldChoice } from '../lib/foldState';
import { usePreferences } from '../lib/preferences';
import { MessageThinking } from './MessageThinking';
import {
  activityHeadline,
  extractReasoningHeading,
  isFailedToolStatus,
  isRunningToolStatus,
  isShellCommandTool,
  parseToolArgs,
  shellCommandOf,
  shellSessionIdOf,
  summarizeActivityLabel,
  toolLabel,
  toolSubject,
} from '../lib/tool-activity';

export type OpenChange = (path: string, patch: string, id: string) => void;

/**
 * opencode-style tool activity: consecutive tool calls share one quiet summary
 * row ("Edited file.ts · Ran 1 command · Read 2 files"). Tool rows stay muted
 * with the subject in base ink.
 */
export interface UiToolCall {
  id: string;
  name: string;
  args?: unknown;
  arguments?: unknown;
  status?: string;
  result?: unknown;
  detailRef?: import('../lib/api').ToolDetail;
  resultPreview?: string;
  resultChars?: number;
  durationMs?: number;
  /** Epoch ms the tool call started (used by live rich placeholders). */
  startedAt?: number;
}

/** One-line summary of what the steps did (opencode-style self-verbed clauses). */
export function summarizeActivity(calls: UiToolCall[]): string {
  return summarizeActivityLabel(calls);
}

function statusOf(tc: UiToolCall): 'running' | 'ok' | 'error' {
  if (isFailedToolStatus(tc.status)) return 'error';
  if (isRunningToolStatus(tc.status)) return 'running';
  return 'ok';
}

function inputTextOf(tc: UiToolCall): string {
  const raw = tc.args ?? tc.arguments;
  if (raw === undefined || raw === null) return '';
  if (typeof raw === 'string') return raw;
  try {
    return JSON.stringify(raw, null, 2);
  } catch {
    return String(raw);
  }
}

function outputTextOf(tc: UiToolCall, shell = false): string {
  if (tc.result !== undefined && tc.result !== null) {
    if (typeof tc.result === 'string') return tc.result;
    const obj = tc.result as Record<string, unknown>;
    if (obj && typeof obj === 'object') {
      const picked = ['stdout', 'stderr', 'output', 'content', 'text', 'message']
        .map((k) => obj[k])
        .filter(
          (v): v is string | number | boolean =>
            typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean',
        )
        .map(String)
        .filter((s) => s.trim().length > 0);
      if (picked.length) return picked.join('\n');
      if (shell) {
        const err = typeof obj.error === 'string' ? obj.error : '';
        if (err) return err;
        if (typeof tc.resultPreview === 'string' && tc.resultPreview) return tc.resultPreview;
        return '';
      }
    }
    try {
      return JSON.stringify(tc.result, null, 2);
    } catch {
      return String(tc.result);
    }
  }
  if (typeof tc.resultPreview === 'string' && tc.resultPreview) return tc.resultPreview;
  return '';
}

function exitCodeOf(tc: UiToolCall): number | null {
  const res = tc.result;
  if (!res || typeof res !== 'object') return null;
  const obj = res as Record<string, unknown>;
  const raw = obj.exitCode ?? obj.exit_code;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

function CopyChip({ text, what }: { text: string; what: 'input' | 'output' | 'command' }) {
  const [copied, setCopied] = useState(false);
  if (!text) return null;
  const label = copied ? 'Copied' : `Copy ${what}`;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        navigator.clipboard
          ?.writeText(text)
          .then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          })
          .catch(() => undefined);
      }}
      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] border-0 bg-transparent text-[var(--text-muted)] opacity-70 hover:opacity-100 hover:bg-[var(--bg-hover)] hover:text-[var(--text)] cursor-pointer transition-opacity"
    >
      {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
    </button>
  );
}

function ToolCallRow({
  tc,
  openChange,
  live = false,
  verbose,
  showSummary,
}: {
  verbose: boolean;
  showSummary: boolean;
  tc: UiToolCall;
  openChange: OpenChange;
  live?: boolean;
}) {
  const [explicitOpen, setExplicitOpen] = useState<boolean | undefined>(undefined);
  const status = statusOf(tc);
  const running = status === 'running';
  const isShell = isShellCommandTool(tc);
  const command = shellCommandOf(tc);
  const label = toolLabel(tc);
  const subject = toolSubject(tc);
  const args = parseToolArgs(tc);
  const inputText = inputTextOf(tc);
  const detail = tc.detailRef;
  const [full, setFull] = useState<{key:string; result:unknown}>();
  const [detailError, setDetailError] = useState(false);
  const detailKey = JSON.stringify(detail);
  const resolved = full && full.key === detailKey;
  const outputText = outputTextOf(resolved ? {...tc, result:full.result} : tc, isShell);
  const truncated =
    typeof tc.resultChars === 'number' && tc.resultChars > outputText.length && outputText.length > 0;

  const patchInfo =
    tc.name === 'apply_patch'
      ? (tc.result as { applied?: boolean; files?: Array<{ path: string; action?: string }> } | undefined)
      : undefined;
  const paths = patchInfo?.files;
  const path = paths?.length
    ? [
        patchInfo?.applied === false ? 'Preview' : '',
        paths.length === 1 ? paths[0].path : paths.length + ' files',
      ]
        .filter(Boolean)
        .join(' · ')
    : String(args.path ?? args.file_path ?? 'Workspace');

  const session = tc.result as { sessionId?: string; id?: string; background?: boolean } | undefined;
  const sessionId = shellSessionIdOf(tc);
  const isCommandRun = isShell;
  const canInspectCommand =
    isCommandRun && typeof sessionId === 'string' && running && !args.sessionId;

  const [liveOutput, setLiveOutput] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showContinue, setShowContinue] = useState(false);
  const liveBoxRef = useRef<HTMLPreElement | null>(null);

  const open = explicitOpen ?? (live && running && isShell && verbose);

  useEffect(() => {
    if (!open || !detail || resolved) return;
    let stale = false;
    void vcoreApi.toolDetail(detail).then(({ result }) => {
      if (!stale) setFull({ key:detailKey, result });
    }).catch(() => { if (!stale) setDetailError(true); });
    return () => { stale = true; };
  }, [open, detail, detailKey, resolved]);

  const consoleOutput = running
    ? liveOutput ?? outputText
    : outputText || liveOutput || '';
  const hasDetail = isShell
    ? Boolean(command.trim() || consoleOutput.trim() || running || sessionId)
    : Boolean(inputText.trim() || outputText.trim());

  const inspectKey = `${canInspectCommand ? 1 : 0}|${sessionId ?? ''}`;
  const [prevInspectKey, setPrevInspectKey] = useState(inspectKey);
  if (prevInspectKey !== inspectKey) {
    setPrevInspectKey(inspectKey);
    if (!canInspectCommand) setShowContinue(false);
  }
  // "Report now" appears only after a command has been running for a while.
  useEffect(() => {
    if (!canInspectCommand) return;
    const t = window.setTimeout(() => setShowContinue(true), 8000);
    return () => window.clearTimeout(t);
  }, [canInspectCommand, sessionId]);

  const pollKey = `${isShell ? 1 : 0}|${open ? 1 : 0}|${sessionId ?? ''}`;
  const [prevPollKey, setPrevPollKey] = useState(pollKey);
  if (prevPollKey !== pollKey) {
    setPrevPollKey(pollKey);
    if (isShell && open && sessionId) setLiveError(null);
  }
  // Poll only while the shell console is visible.
  useEffect(() => {
    if (!isShell || !open || !sessionId) return;
    let cancelled = false;
    let timer: number | null = null;
    const load = async () => {
      try {
        const res = await vcoreApi.terminalSessionOutput(sessionId, 4000);
        if (cancelled) return;
        setLiveOutput(String(res.output ?? ''));
        if (res.running !== false) timer = window.setTimeout(() => void load(), 1000);
      } catch (e: unknown) {
        if (cancelled) return;
        setLiveError(e instanceof Error ? e.message : "Could not read the command's output.");
      }
    };
    void load();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [isShell, open, sessionId]);

  useEffect(() => {
    const el = liveBoxRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    if (isShell && open) {
      const scroller = el.closest('[data-chat-scroll]') as HTMLElement | null;
      if (scroller) {
        const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 300;
        if (nearBottom) scroller.scrollTop = scroller.scrollHeight;
      }
    }
  }, [liveOutput, isShell, open, running]);

  const reportNow = async () => {
    if (!sessionId || reporting) return;
    setReporting(true);
    setActionError(null);
    try {
      await vcoreApi.continueTerminal(sessionId);
    } catch (e: unknown) {
      setActionError(e instanceof Error ? e.message : 'Could not stop waiting on the command.');
    } finally {
      setReporting(false);
    }
  };

  const saved = (tc.result as { diff?: unknown } | null)?.diff;
  const patch = useMemo(() => {
    if (status !== 'ok') return undefined;
    if (typeof saved === 'string') return saved;
    // Older edit records only have the replaced fragment, not its file offset.
    if (
      tc.name === 'edit' &&
      saved === undefined &&
      typeof args.target === 'string' &&
      typeof args.replacement === 'string'
    ) {
      return createPatch(path, args.target, args.replacement);
    }
  }, [status, saved, path, args.target, args.replacement, tc.name]);
  const diffCounts = useMemo(() => {
    if (patch) {
      let adds = 0;
      let dels = 0;
      for (const line of patch.split(/\r?\n/)) {
        if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue;
        if (line.startsWith('+')) adds += 1;
        else if (line.startsWith('-')) dels += 1;
      }
      return { adds, dels };
    }
    if (tc.name === 'write_file' && typeof args.content === 'string') {
      const lines = args.content.length === 0 ? 0 : args.content.split(/\r?\n/).length;
      return { adds: lines, dels: 0 };
    }
    return null;
  }, [patch, tc.name, args.content]);
  const sections = useMemo(() => {
    if (!paths?.length || !patch) return [];
    const diffs = patch.split(/(?=^diff --git )/m);
    return paths.map((item, index) => ({ ...item, diff: diffs[index] || '' }));
  }, [paths, patch]);
  const [fileIndex, setFileIndex] = useState(0);
  const selected = sections[fileIndex] ?? sections[0];
  const show = () => {
    if (!selected) return openChange(path, patch!, tc.id);
    const missing = patchInfo?.applied ? selected.action === 'delete' : selected.action === 'add';
    openChange(missing ? 'Workspace' : selected.path, selected.diff, tc.id + '-' + fileIndex);
  };

  const exitCode = exitCodeOf(tc);
  const failedTag =
    status === 'error'
      ? 'failed'
      : isShell && !running && exitCode !== null && exitCode !== 0
        ? `exit ${exitCode}`
        : null;
  const consoleOpen = isShell && open;
  const description = showSummary && [args.summary, args.toolSummary, args.description].find(
    (value): value is string => typeof value === 'string' && !!value.trim(),
  );
  const triggerTitle = [label, subject?.title ?? subject?.text].filter(Boolean).join(' ');

  return (
    <div className="flex min-w-0 flex-col">
      {description && <ActivityHeadline text={description} active={live && running} />}
      <div className="flex min-h-[28px] min-w-0 items-center gap-2 text-[13px] leading-5">
        <button
          type="button"
          onClick={() => {
            if (!hasDetail) return;
            setDetailError(false);
            setExplicitOpen(!open);
          }}
          disabled={!hasDetail}
          title={triggerTitle}
          className={`flex min-w-0 flex-1 items-center gap-1.5 border-0 bg-transparent p-0 text-left ${
            hasDetail ? 'cursor-pointer' : 'cursor-default'
          }`}
        >
          <span
            className={`shrink-0 whitespace-nowrap ${
              live && running ? 'vc-shimmer-text font-medium' : ''
            }`}
            style={{ color: live && running ? undefined : status === 'error' ? 'var(--error)' : 'var(--text-muted)' }}
          >
            {label}
          </span>
          {subject && !consoleOpen && (
            <span
              className={`min-w-0 flex-1 truncate ${
                subject.mono ? 'font-mono text-[11.5px]' : ''
              }`}
              style={{ color: status === 'error' ? 'var(--error)' : 'var(--text)' }}
              title={subject.title}
            >
              {subject.text.replace(/\s+/g, ' ')}
            </span>
          )}
          {diffCounts && (
            <span className="shrink-0 font-mono text-[11px] font-medium tabular-nums">
              <span className="text-emerald-400">+{diffCounts.adds}</span>{' '}
              <span className="text-red-400">-{diffCounts.dels}</span>
            </span>
          )}
          {failedTag && (
            <span className="shrink-0 text-[11px] font-medium text-[var(--error)]">{failedTag}</span>
          )}
          {hasDetail && (
            <ChevronRight
              className={`ml-auto h-3 w-3 shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
                open ? 'rotate-90' : ''
              }`}
            />
          )}
        </button>
        {showContinue && typeof sessionId === 'string' && (
          <button
            type="button"
            disabled={reporting}
            title="Stop waiting on this command and let the assistant report what it has so far. The command keeps running."
            onClick={(e) => {
              e.stopPropagation();
              void reportNow();
            }}
            className="shrink-0 rounded-[4px] border border-[var(--border)] bg-transparent px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--bg-hover)] disabled:opacity-60 cursor-pointer"
          >
            Report now
          </button>
        )}
        {typeof sessionId === 'string' && (
          <button
            type="button"
            className="shrink-0 border-0 bg-transparent p-0 text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] hover:underline cursor-pointer"
            onClick={() => window.dispatchEvent(new CustomEvent('vcore:terminal', { detail: sessionId }))}
          >
            {session?.background ? 'Background' : 'Terminal'} ↗
          </button>
        )}
        {patch !== undefined && (
          <button
            type="button"
            onClick={show}
            className="shrink-0 border-0 bg-transparent p-0 text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] hover:underline cursor-pointer"
          >
            {saved === undefined ? 'Fragment diff' : sections.length > 1 ? 'View file diff' : 'View diff'} ↗
          </button>
        )}
      </div>
      {open && detail && !resolved && <div className="text-xs text-[var(--text-muted)]">
        {detailError ? 'Showing preview. Reopen to retry.' : 'Loading full output...'}
      </div>}
      {actionError && <div className="mt-1 text-[10px] text-[var(--error)]">{actionError}</div>}
      {consoleOpen && (
        <div
          className="mt-1.5 mb-1 min-w-0 overflow-hidden rounded-[6px] border"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-base)' }}
        >
          <div
            className="flex items-start gap-2 border-b px-3 py-2"
            style={{ borderColor: 'var(--border)' }}
          >
            <span
              className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-[11.5px] leading-[1.5]"
              style={{ color: 'var(--text-muted)' }}
            >
              {command || label}
            </span>
            <CopyChip text={command} what="command" />
          </div>
          <div className="relative">
            {liveError ? (
              <div className="px-3 py-2 text-[11px] text-[var(--error)]">{liveError}</div>
            ) : (
              <pre
                ref={liveBoxRef}
                className="m-0 max-h-[240px] overflow-y-auto whitespace-pre-wrap break-words py-2 pl-3 pr-9 font-mono text-[11.5px] leading-[1.5]"
                style={{ color: consoleOutput ? 'var(--text)' : 'var(--text-muted)' }}
              >
                {consoleOutput || (running ? 'Waiting for output…' : 'No output')}
              </pre>
            )}
            {consoleOutput && (
              <div className="pointer-events-auto absolute right-1.5 top-1.5">
                <CopyChip text={consoleOutput} what="output" />
              </div>
            )}
          </div>
        </div>
      )}
      {!isShell && open && hasDetail && (
        <div className="mt-1.5 flex min-w-0 flex-col gap-1.5">
          {sections.length > 1 && (
            <div className="flex gap-1 overflow-x-auto pb-1" aria-label="Changed files">
              {sections.map((item, i) => (
                <button
                  key={item.path}
                  type="button"
                  title={item.path}
                  aria-pressed={i === fileIndex}
                  className="whitespace-nowrap rounded px-2 py-1 text-[11px] hover:bg-[var(--bg-hover)] aria-pressed:bg-[var(--bg-active)] cursor-pointer"
                  onClick={() => setFileIndex(i)}
                >
                  {item.action} · {item.path}
                </button>
              ))}
            </div>
          )}
          {patch !== undefined && (
            <ChangeView key={fileIndex} patch={selected?.diff ?? patch} compact onExpand={show} />
          )}
          <details open={patch === undefined}>
            <summary className="cursor-pointer text-[11px] text-[var(--text-muted)]">Tool details</summary>
            {inputText.trim().length > 0 && (
              <div className="mt-1 flex flex-col gap-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] uppercase text-[var(--text-muted)]">Input</span>
                  <CopyChip text={inputText} what="input" />
                </div>
                <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-[6px] border border-[var(--border)] bg-[var(--bg-elevated)] px-2 py-1 text-[10px] italic leading-[1.45] text-[var(--text-muted)]">
                  {inputText.slice(0, 2000)}
                </pre>
              </div>
            )}
            {outputText.trim().length > 0 && (
              <div className="mt-1 flex flex-col gap-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] uppercase text-[var(--text-muted)]">Output</span>
                  <CopyChip text={outputText} what="output" />
                </div>
                <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-[6px] border border-[var(--border)] bg-[var(--bg-elevated)] px-2 py-1 text-[10px] leading-[1.45]">
                  {outputText.slice(0, 2000)}
                </pre>
                {(outputText.length > 2000 || truncated) && (
                  <div className="text-[10px] text-[var(--text-muted)]">
                    Showing {outputText.slice(0, 2000).length.toLocaleString()} of{' '}
                    {(tc.resultChars ?? outputText.length).toLocaleString()} characters - the copy button has
                    all of it.
                  </div>
                )}
              </div>
            )}
          </details>
        </div>
      )}
    </div>
  );
}

export function ToolCallsGroup({
  toolCalls,
  openChange,
  groupId,
  live = false,
  thought,
  thoughtStreaming = false,
  thoughtDurationMs,
  thoughtStartedAt,
}: {
  toolCalls: UiToolCall[];
  openChange: OpenChange;
  /** Stable id of the bubble this group belongs to; remembers the reader's open/closed choice. */
  groupId?: string;
  live?: boolean;
  /** Reasoning of this step, rendered like the thought inside the turn fold. */
  thought?: string;
  thoughtStreaming?: boolean;
  thoughtDurationMs?: number | null;
  thoughtStartedAt?: number | null;
}) {
  const foldId = groupId || toolCalls[0]?.id || 'activity';
  const [prefs] = usePreferences();
  const [, bump] = useState(0);
  const override = readFoldChoice(FOLD_STATE_KEYS.activityGroup, foldId);
  const showMore = override ?? (live && (prefs.conversationSteps === 'verbose' || toolCalls.some(t => t.name === 'agy_step')));

  if (!toolCalls.length) return null;

  const toggle = () => {
    const next = !showMore;
    // This row's own choice - kept even after the turn settles, so a row the
    // reader opened is not closed under them when the turn ends.
    writeFoldChoice(FOLD_STATE_KEYS.activityGroup, foldId, next);
    bump((n) => n + 1);
  };

  const active = live && (thoughtStreaming || toolCalls.some((tc) => isRunningToolStatus(tc.status)));
  const thoughtText = (thought ?? '').trim();
  const headline = activityHeadline(toolCalls, undefined, prefs.showThinkingBlocks ? extractReasoningHeading(thoughtText) : null);
  const summary = summarizeActivityLabel(toolCalls, thoughtText ? 1 : 0);

  return (
    <div className="tool-group-summary">
      <ActivityHeadline text={headline} active={active} />
      <button
        type="button"
        className="tool-group-summary__header"
        onClick={toggle}
        aria-expanded={showMore}
        title={showMore ? "Collapse this step's activity" : "Show this step's activity"}
      >
        <span className={`tool-group-summary__label${active ? " vc-shimmer-text" : ""}`}>{summary || 'Activity'}</span>
        <span className={`tool-group-summary__arrow${showMore ? ' tool-group-summary__arrow--open' : ''}`}>
          <ChevronRight className="h-3 w-3" />
        </span>
      </button>
      {showMore && (
        <div className="tool-group-summary__body">
          {thoughtText && (
            <MessageThinking
              text={thoughtText}
              isStreaming={thoughtStreaming}
              durationMs={thoughtDurationMs}
              startedAt={thoughtStartedAt}
            />
          )}
          {toolCalls.map((tc) => tc.name === 'agy_step' ? (
            <AgyStep key={tc.id} tc={tc} openChange={openChange} />
          ) : (
            <ToolCallRow key={tc.id} tc={tc} openChange={openChange} live={live}
              verbose={prefs.conversationSteps === 'verbose'} showSummary={toolCalls.length > 1} />
          ))}
        </div>
      )}
    </div>
  );
}
