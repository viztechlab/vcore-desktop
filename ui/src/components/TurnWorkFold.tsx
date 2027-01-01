import { useClock } from '../lib/use-clock';
import { useKeyedState } from '../lib/use-keyed-state';
import { ActivityHeadline } from './ActivityHeadline';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, ChevronRight, FileCode2, FileSearch, Loader2, SendToBack } from 'lucide-react';
import { vcoreApi, type MessageDto } from '../lib/api';
import { FOLD_STATE_KEYS, readFoldChoice, readFoldOpen, writeFoldOpen } from '../lib/foldState';
import {
  activityHeadline,
  extractReasoningHeading,
  hasRunningQuestion,
  isRunningShellTool,
  runningShellSessionId,
  runningSubagentCount,
  summarizeActivityLabel,
} from '../lib/tool-activity';
import { usePreferences } from '../lib/preferences';
import type { UiToolCall } from './ToolCallsGroup';
import { ImageGenCard, isImageGenRunning } from './ImageGenCard';
import { SubagentCard, isSubagentRunning } from './SubagentCard';

export interface TurnFileChange {
  file: string;
  additions: number;
  deletions: number;
  status: 'added' | 'modified' | 'deleted';
  patch?: string;
  toolCallId: string;
  messageId: string;
}

export type TurnFeedItem =
  | { kind: 'message'; message: MessageDto; hideInlineTools?: boolean }
  | {
      kind: 'turn-fold';
      turnKey: string;
      workMessages: MessageDto[];
      allTools: UiToolCall[];
      live: boolean;
      interrupted?: boolean;
      startedAtMs: number;
      durationMs: number;
    }
  | {
      kind: 'turn-changes';
      turnKey: string;
      changes: TurnFileChange[];
    };

// Open/closed choices for the turn fold and its changed-files bar live in
// localStorage (see lib/foldState.ts): default collapsed, and a reader's
// expand/collapse choice for a turn is still there after remount or reload.

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

export type LiveActivityKind =
  | 'working'
  | 'thinking'
  | 'waiting-shell'
  | 'waiting-answer'
  | 'waiting-approval'
  | 'waiting-subagents';

export interface LiveActivityState {
  kind: LiveActivityKind;
  label: string;
  heading?: string;
  shellSessionId?: string;
}

const STATUS_SETTLE_MS = 250;
const STATUS_DWELL_MS = 500;

/** opencode's compact live status words, driven by VCORE's own tool names. */
function deriveLiveActivity(
  tools: UiToolCall[],
  thinkingActive: boolean,
  latestThinking?: string,
): LiveActivityState {
  const native = tools.find(t => t.name === 'agy_step' && t.status === 'running');
  if (native) return { kind: 'working', label: 'Antigravity', heading: activityHeadline([native]) };
  if (hasRunningQuestion(tools)) {
    return { kind: 'waiting-answer', label: 'Waiting for your answer' };
  }
  if (tools.some(isRunningShellTool)) {
    return {
      kind: 'waiting-shell',
      label: 'Running command',
      shellSessionId: runningShellSessionId(tools),
    };
  }
  const subagents = runningSubagentCount(tools);
  if (subagents > 0) {
    return {
      kind: 'waiting-subagents',
      label: subagents === 1 ? 'Waiting for subagent' : 'Waiting for subagents',
    };
  }
  if (thinkingActive) {
    const heading = extractReasoningHeading(latestThinking) ?? undefined;
    return { kind: 'thinking', label: 'Thinking', heading };
  }
  return { kind: 'working', label: 'Working' };
}

/** Hold each live status briefly so fast tool hand-offs never flicker. */
function useSteadyLiveActivity(live: boolean, raw: LiveActivityState): LiveActivityState | null {
  const [shown, setShown] = useState<LiveActivityState | null>(() => (live ? raw : null));
  const [mountedAt] = useState(Date.now);
  const shownAtRef = useRef(mountedAt);
  const rawKey = `${raw.kind}|${raw.label}|${raw.heading ?? ''}|${raw.shellSessionId ?? ''}`;

  const [prevLive, setPrevLive] = useState(live);
  if (prevLive !== live) {
    setPrevLive(live);
    setShown(live ? raw : null);
  }

  useEffect(() => {
    if (!live) return;
    const cur = shown;
    const same =
      cur !== null &&
      cur.kind === raw.kind &&
      cur.label === raw.label &&
      (cur.heading ?? '') === (raw.heading ?? '') &&
      (cur.shellSessionId ?? '') === (raw.shellSessionId ?? '');
    if (same) return;
    const urgent = raw.kind === 'waiting-answer' || raw.kind === 'waiting-approval';
    const delay = !cur || urgent ? 0 : Math.max(STATUS_SETTLE_MS, STATUS_DWELL_MS - (Date.now() - shownAtRef.current));
    const timer = window.setTimeout(() => {
      shownAtRef.current = Date.now();
      setShown(raw);
    }, delay);
    return () => window.clearTimeout(timer);
    // rawKey captures every field read from raw; a fresh raw object with the
    // same values must not restart the settle timer on each stream delta.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, rawKey, shown]);

  return live ? shown : null;
}

function countDiffLines(patch: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) additions++;
    else if (line.startsWith('-')) deletions++;
  }
  return { additions, deletions };
}

function toolsOfMessage(m: MessageDto, liveTools?: Record<string, UiToolCall[]>): UiToolCall[] {
  const persisted: UiToolCall[] = (m.toolCallsJson ?? []).map((tc: any) => ({
    id: tc.id,
    name: tc.name,
    args: tc.args ?? tc.arguments,
    status: tc.status ?? 'ok',
    result: tc.result,
    detailRef: tc.detailRef,
    resultPreview: tc.resultPreview,
    resultChars: tc.resultChars,
    durationMs: tc.durationMs,
  }));
  const live = liveTools?.[m.id] ?? [];
  if (!live.length) return persisted;
  if (!persisted.length) return live;
  const seen = new Set(persisted.map((p) => p.id));
  const merged = persisted.map(p => p.name === 'agy_step' && p.status === 'running'
    ? live.find(t => t.id === p.id) ?? p : p);
  return [...merged, ...live.filter((l) => !seen.has(l.id))];
}

export function extractTurnFileChanges(entries: Array<{ messageId: string; tools: UiToolCall[] }>): TurnFileChange[] {
  const byFile = new Map<string, TurnFileChange>();
  for (const { messageId, tools } of entries) {
    for (const tc of tools) {
      if (!['write_file', 'edit', 'apply_patch', 'delete_file', 'move_file'].includes(tc.name)) continue;
      if (tc.status === 'error' || tc.status === 'failed') continue;
      const args = (tc.args ?? tc.arguments ?? {}) as Record<string, unknown>;
      const res = (tc.result && typeof tc.result === 'object' ? tc.result : {}) as Record<string, unknown>;
      const file = String(res.path ?? args.path ?? args.file_path ?? args.to ?? '').trim();
      if (!file) continue;

      const patch = typeof res.patch === 'string' ? res.patch : typeof res.diff === 'string' ? res.diff : undefined;
      let additions = typeof res.additions === 'number' ? res.additions : 0;
      let deletions = typeof res.deletions === 'number' ? res.deletions : 0;
      if (additions === 0 && deletions === 0 && patch) {
        const c = countDiffLines(patch);
        additions = c.additions;
        deletions = c.deletions;
      } else if (additions === 0 && deletions === 0 && tc.name === 'write_file' && typeof args.content === 'string') {
        additions = args.content.split('\n').length;
      } else if (additions === 0 && deletions === 0 && tc.name === 'edit') {
        const oldStr = String(args.old_string ?? args.target ?? '');
        const newStr = String(args.new_string ?? args.replacement ?? '');
        if (newStr) additions = newStr.split('\n').length;
        if (oldStr) deletions = oldStr.split('\n').length;
      }

      const status: TurnFileChange['status'] =
        tc.name === 'delete_file' ? 'deleted' : tc.name === 'write_file' && deletions === 0 ? 'added' : 'modified';

      const existing = byFile.get(file);
      if (existing) {
        existing.additions += additions;
        existing.deletions += deletions;
        if (patch) existing.patch = patch;
        existing.toolCallId = tc.id;
        existing.messageId = messageId;
        existing.status = status;
      } else {
        byFile.set(file, { file, additions, deletions, status, patch, toolCallId: tc.id, messageId });
      }
    }
  }
  return Array.from(byFile.values());
}

/**
 * Antigravity / Cowork Web parity:
 * Groups an entire assistant turn (all consecutive assistant messages between two user messages)
 * into ONE collapsible TurnWorkFold (default COLLAPSED until the user opens it),
 * followed by the final assistant text reply, and ONE full-width TurnChangesBar at the end of the turn.
 */
const PRIOR_TOOL_ACTIVITY_RE = /<prior_tool_activity>[\s\S]*?(?:<\/prior_tool_activity>|$)/gi;

function stripInternalControlTags(raw?: string | null): string {
  if (!raw) return '';
  return raw.replace(PRIOR_TOOL_ACTIVITY_RE, '').trim();
}

const isTaskCard = (msg: MessageDto) => Boolean((msg.metadataJson as Record<string, any> | null | undefined)?.task);

export function buildDesktopTurnFeed(
  messages: MessageDto[],
  liveTools?: Record<string, UiToolCall[]>,
): TurnFeedItem[] {
  const out: TurnFeedItem[] = [];
  let i = 0;
  while (i < messages.length) {
    const m = messages[i];
    if (m.senderType !== 'assistant' || isTaskCard(m)) {
      out.push({ kind: 'message', message: m });
      i++;
      continue;
    }
    // Collect all consecutive assistant messages belonging to this turn.
    // Delegated-task cards are standalone rows and break the turn.
    const group: MessageDto[] = [];
    while (i < messages.length && messages[i].senderType === 'assistant' && !isTaskCard(messages[i])) {
      group.push(messages[i]);
      i++;
    }
    const turnKey = `turn:${group[0].id}`;
    const isLive = group.some((g) => g.status === 'streaming');

    // The answer is the last text reply of the turn. While the turn is still
    // RUNNING only a text-only bubble (no step calls) can be the answer: a
    // streaming bubble that still carries its tools is an intermediate step, so
    // it stays in the fold's work rows in natural order with its Activity and
    // the thinking that follows it - it must not be pulled out as an avatar
    // bubble in the middle of the work. A settled turn keeps the last text row
    // even when it has tool calls, so a reply stopped mid-run is never folded
    // away.
    let finalIdx = -1;
    const hasRunningTool = group.some((g) =>
      toolsOfMessage(g, liveTools).some((t) => t.status === 'running'),
    );
    const hasPriorToolWork =
      group.length > 1 ||
      group.some((g) => toolsOfMessage(g, liveTools).some((t) => t.name !== 'update_focus' && t.name !== 'agy_step'));
    if (isLive) {
      // While the turn is still running, ONLY the latest message can be a live
      // answer bubble - never fall back to an earlier step, never pull out a
      // bubble while any tool is running, and during a multi-step tool run hold
      // short 1-line tool prefaces ("Let me check...") inside the fold until
      // they become a real multi-paragraph/long answer or the turn settles.
      const lastIdx = group.length - 1;
      const last = group[lastIdx];
      const cleanLastText = stripInternalControlTags(last?.content);
      const lastHasStepCalls = last
        ? toolsOfMessage(last, liveTools).some(
            (t) => t.name !== 'agy_step' && !(t.name === 'vcore_render' && t.status === 'ok'),
          )
        : false;
      const looksLikeFinalStream =
        !hasPriorToolWork ||
        last?.status !== 'streaming' ||
        cleanLastText.length >= 160 ||
        cleanLastText.includes('\n\n');
      if (cleanLastText.length > 0 && !lastHasStepCalls && !hasRunningTool && looksLikeFinalStream) {
        finalIdx = lastIdx;
      }
    } else {
      for (let k = group.length - 1; k >= 0; k--) {
        const g = group[k];
        if (stripInternalControlTags(g.content).length === 0) continue;
        finalIdx = k;
        break;
      }
    }

    const workMessages: MessageDto[] = [];
    const allTools: UiToolCall[] = [];
    const changeEntries: Array<{ messageId: string; tools: UiToolCall[] }> = [];

    group.forEach((g, idx) => {
      const t = toolsOfMessage(g, liveTools);
      if (t.length) {
        allTools.push(...t);
        changeEntries.push({ messageId: g.id, tools: t });
      }
      if (idx !== finalIdx) {
        workMessages.push(g);
      }
    });

    const finalMsg = finalIdx >= 0 ? group[finalIdx] : null;
    const finalHasTools = finalMsg ? toolsOfMessage(finalMsg, liveTools).length > 0 : false;
    const finalHasThinking = finalMsg ? Boolean((finalMsg.metadataJson?.thinking ?? '').trim()) : false;
    const hasWork = workMessages.length > 0 || finalHasTools || finalHasThinking;

    if (hasWork) {
      const tsList = group
        .map((g) => (g.createdAt ? Date.parse(g.createdAt) : NaN))
        .filter((v) => Number.isFinite(v));
      const startedAtMs = tsList.length ? Math.min(...tsList) : Date.now();
      const endedAtMs = tsList.length ? Math.max(...tsList) : startedAtMs;
      const toolDurMs = allTools.reduce((s, t) => s + (typeof t.durationMs === 'number' ? t.durationMs : 0), 0);
      const durationMs = Math.max(endedAtMs - startedAtMs, toolDurMs);

      out.push({
        kind: 'turn-fold',
        turnKey,
        workMessages: finalMsg && (finalHasTools || finalHasThinking) ? [...workMessages, finalMsg] : workMessages,
        allTools,
        live: isLive,
        interrupted: !isLive && group.some((g) => g.status === 'failed'),
        startedAtMs,
        durationMs,
      });
    }

    if (finalMsg) {
      out.push({ kind: 'message', message: finalMsg, hideInlineTools: hasWork });
    }

    if (!isLive) {
      const changes = extractTurnFileChanges(changeEntries);
      if (changes.length > 0) {
        out.push({ kind: 'turn-changes', turnKey, changes });
      }
    }
  }
  return out;
}

export function TurnWorkFold({
  turnKey,
  tools,
  thinkingCount,
  live,
  liveFocus,
  resumedFromBackground,
  latestThinking,
  thinkingActive = false,
  interrupted = false,
  startedAtMs,
  durationMs,
  onToggle,
  children,
}: {
  turnKey: string;
  tools: UiToolCall[];
  thinkingCount: number;
  live: boolean;
  liveFocus?: string;
  resumedFromBackground?: boolean;
  latestThinking?: string;
  /** True while the model is still streaming reasoning for the current step. */
  thinkingActive?: boolean;
  interrupted?: boolean;
  startedAtMs: number;
  durationMs: number;
  /** Notified after every open/close toggle (so the chat can jump to the
   *  latest message when a RUNNING turn's fold is opened). */
  onToggle?: (open: boolean, live: boolean) => void;
  children: ReactNode;
}) {
  const [prefs] = usePreferences();
  const [userOpen, setUserOpen] = useState<boolean | undefined>(() =>
    readFoldChoice(FOLD_STATE_KEYS.turnWork, turnKey),
  );
  const open = userOpen ?? (live && (tools.some(t => t.name === 'agy_step') || prefs.conversationSteps === 'verbose' || (thinkingActive && prefs.showThinkingBlocks && prefs.expandThinkingWhileStreaming)));

  // While the turn is RUNNING the work box is stuck to its newest row: opening
  // the fold jumps straight to the latest step (bottom) instead of the oldest
  // row at the top, and new rows keep it at the bottom. Scrolling up inside
  // the box releases the stick until the reader returns to the bottom.
  const bodyRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);

  useEffect(() => {
    // Re-opening (or first mounting open) starts at the newest row again.
    stickRef.current = true;
  }, [open, turnKey]);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !open || !live || !stickRef.current) return;
    el.scrollTop = el.scrollHeight;
  });

  const summary = useMemo(() => summarizeActivityLabel(tools, thinkingCount), [tools, thinkingCount]);
  const rawActivity = useMemo(
    () => deriveLiveActivity(tools, thinkingActive, latestThinking),
    [tools, thinkingActive, latestThinking],
  );
  const liveActivity = useSteadyLiveActivity(live, rawActivity);
  const now = useClock(live, 1000);
  const headline = activityHeadline(tools, liveFocus, prefs.showThinkingBlocks ? extractReasoningHeading(latestThinking) : null);
  const [movingBg, setMovingBg] = useState(false);
  const runningImageGens = useMemo(
    () => (live ? tools.filter(isImageGenRunning) : []),
    [live, tools],
  );
  const runningSubagents = useMemo(
    () => (live ? tools.filter(isSubagentRunning) : []),
    [live, tools],
  );
  const activeShellSessionId =
    live && liveActivity?.kind === 'waiting-shell' ? liveActivity.shellSessionId : undefined;

  const [bgError, setBgError] = useKeyedState<string | null>(activeShellSessionId, null);

  async function moveShellToBackground(sessionId: string) {
    if (movingBg) return;
    setMovingBg(true);
    setBgError(null);
    try {
      await vcoreApi.backgroundTerminal(sessionId);
      window.dispatchEvent(new CustomEvent('vcore:bg-refresh'));
    } catch (e: unknown) {
      setBgError(e instanceof Error ? e.message : 'Could not move the command to the background.');
    } finally {
      setMovingBg(false);
    }
  }

  // OpenCode parity: Ctrl+B moves the currently running foreground shell command to the background.
  useEffect(() => {
    if (!activeShellSessionId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        e.stopPropagation();
        void moveShellToBackground(activeShellSessionId);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeShellSessionId, movingBg]);

  const timeText = formatDuration(durationMs);
  const settledLabel = interrupted
    ? [`Stopped after ${timeText}`, summary].filter(Boolean).join(' · ')
    : [`Worked ${timeText}`, summary].filter(Boolean).join(' · ');
  const elapsedTitle = live
    ? `${liveActivity?.label ?? 'Working'} for ${formatDuration(Math.max(0, now - startedAtMs))}`
    : undefined;

  const toggle = () => {
    const next = !open;
    setUserOpen(next);
    writeFoldOpen(FOLD_STATE_KEYS.turnWork, turnKey, next);
    onToggle?.(next, live);
  };

  return (
    <div className="pl-[44px] my-1">
      {!live && resumedFromBackground && (
        <div className="mb-1 text-[11px] text-[var(--text-muted)]">Resumed after background process completed</div>
      )}
      <ActivityHeadline text={headline} active={live} />
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          title={live ? elapsedTitle : open ? "Collapse this turn's work" : "Show this turn's work"}
          className="-ml-1 inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-[4px] border-0 bg-transparent px-1 py-0.5 text-left text-[12.5px] leading-5 text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
        >
          {!live && interrupted && (
            <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
              <AlertCircle className="h-3.5 w-3.5" />
            </span>
          )}
          {live && liveActivity ? (
            <>
              <span
                key={`${liveActivity.kind}:${liveActivity.label}`}
                className="vc-status-word min-w-0 truncate font-medium"
              >
                <span className="vc-shimmer-text">{liveActivity.label}</span>
              </span>
            </>
          ) : (
            <span className="min-w-0 truncate">{settledLabel}</span>
          )}
          <ChevronRight className={`h-3 w-3 shrink-0 transition-transform duration-150 ${open ? 'rotate-90' : ''}`} />
        </button>
        {activeShellSessionId && (
          <button
            type="button"
            disabled={movingBg}
            title="Stop waiting and keep this command running in the background (Ctrl+B) - the assistant reports what it has so far"
            onClick={(e) => {
              e.stopPropagation();
              void moveShellToBackground(activeShellSessionId);
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded-[4px] border-0 bg-transparent px-1.5 py-0.5 text-[11.5px] leading-4 text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer disabled:opacity-60"
          >
            {movingBg ? <Loader2 className="h-3 w-3 animate-spin" /> : <SendToBack className="h-3 w-3" />}
            <span>Move to background</span>
            <kbd
              className="ml-0.5 rounded border px-1 text-[10px] font-mono leading-4 opacity-75"
              style={{ borderColor: 'var(--border)' }}
            >
              Ctrl+B
            </kbd>
          </button>
        )}
      </div>
      {runningImageGens.length > 0 && (
        <div className="mt-2 space-y-2">
          {runningImageGens.map((t) => (
            <ImageGenCard key={t.id} tool={t} />
          ))}
        </div>
      )}
      {runningSubagents.length > 0 && (
        <div className="mt-2 space-y-2">
          {runningSubagents.map((t) => (
            <SubagentCard key={t.id} tool={t} />
          ))}
        </div>
      )}
      {live && bgError && <div className="mt-1 text-[11px] text-[var(--error)]">{bgError}</div>}
      {open && (
        <div
          ref={bodyRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          }}
          className="mt-1.5 pl-3 pr-1.5 py-1 border-l space-y-1.5 max-h-[340px] overflow-y-auto overscroll-contain rounded-r-md"
          style={{
            borderColor: 'var(--border)',
            maskImage: 'linear-gradient(to bottom, transparent 0px, black 10px, black calc(100% - 14px), transparent 100%)',
            WebkitMaskImage: 'linear-gradient(to bottom, transparent 0px, black 10px, black calc(100% - 14px), transparent 100%)',
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}

export function TurnChangesBar({
  turnKey,
  changes,
  onOpenFile,
  onReview,
}: {
  turnKey: string;
  changes: ReadonlyArray<TurnFileChange>;
  onOpenFile: (change: TurnFileChange) => void;
  onReview: () => void;
}) {
  const [expanded, setExpanded] = useState<boolean>(() =>
    readFoldOpen(FOLD_STATE_KEYS.turnChanges, turnKey),
  );
  if (!changes.length) return null;

  const additions = changes.reduce((sum, c) => sum + (c.additions || 0), 0);
  const deletions = changes.reduce((sum, c) => sum + (c.deletions || 0), 0);
  const fileLabel = `${changes.length} file${changes.length === 1 ? '' : 's'} changed`;

  const toggle = () => {
    setExpanded((prev) => {
      const next = !prev;
      writeFoldOpen(FOLD_STATE_KEYS.turnChanges, turnKey, next);
      return next;
    });
  };

  return (
    <div className="w-full pl-[44px] mt-1 mb-2">
      <div
        className="w-full overflow-hidden rounded-lg border"
        style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
      >
        <div className="flex items-center gap-2 pr-2">
          <button
            type="button"
            onClick={toggle}
            aria-expanded={expanded}
            title={expanded ? 'Hide changed files' : 'Show changed files'}
            className="min-w-0 flex-1 flex items-center justify-start gap-2 bg-transparent border-0 px-3 py-2 text-left cursor-pointer"
          >
            <span className="min-w-0 truncate text-[12.5px] font-medium" style={{ color: 'var(--text)' }}>
              {fileLabel}
            </span>
            <span className="shrink-0 text-[12px] font-medium tabular-nums text-emerald-400">+{additions}</span>
            <span className="shrink-0 text-[12px] font-medium tabular-nums text-red-400">-{deletions}</span>
            <ChevronRight
              className={`ml-0.5 w-3.5 h-3.5 shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`}
              style={{ color: 'var(--text-muted)' }}
            />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onReview();
            }}
            title="Review changed files in Preview"
            className="shrink-0 inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[12px] font-medium hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
          >
            <FileSearch className="w-3.5 h-3.5" />
            Review
          </button>
        </div>
        {expanded && (
          <div className="border-t py-1" style={{ borderColor: 'var(--border)' }}>
            {changes.map((change) => {
              const parts = change.file.split('/');
              const fileName = parts.pop() || change.file;
              const dir = parts.join('/');
              const deleted = change.status === 'deleted';
              return (
                <button
                  key={change.file}
                  type="button"
                  onClick={() => onOpenFile(change)}
                  title={`View changes in ${change.file}`}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-left bg-transparent border-0 hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                >
                  <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-70" />
                  <span className="min-w-0 flex-1 flex items-baseline gap-2 overflow-hidden">
                    <span
                      className={`min-w-0 truncate text-[12.5px] ${deleted ? 'line-through opacity-60' : ''}`}
                      style={{ color: 'var(--text)' }}
                    >
                      {fileName}
                    </span>
                    {dir && (
                      <span className="min-w-0 flex-1 truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {dir}
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 text-[11px] tabular-nums">
                    <span className="text-emerald-400">+{change.additions}</span>
                    <span className="text-red-400"> -{change.deletions}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
