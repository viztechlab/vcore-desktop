import { useCommittedRef } from '../lib/use-committed-ref';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Columns2,
  Crown,
  LayoutGrid,
  ListTodo,
  Maximize2,
  MessageSquare,
  Pencil,
  Plus,
  Send,
  Trash2,
  Users,
} from 'lucide-react';
import { AssistantDto, MessageDto } from '../lib/api';
import { post } from './TeamsBoardModal';
import { Voice } from './Voice';
import { Markdown } from './ChatMarkdown';
import { Combobox } from './ui/Combobox';

export type TeamViewMode = 'single' | 'parallel' | 'board';
export const TEAM_AGG_SLOT = '__team__';

export interface TeamChannelInfo {
  ownerAssistants?: Pick<AssistantDto,'code'|'id'|'name'|'avatar'>[];
  name?: string;
  description?: string | null;
  teamAvatar?: string | null;
  slotNames?: Record<string, string>;
  execute: boolean;
  canUse?: boolean;
  access?: 'view' | 'use' | 'edit' | 'run';
  audio: boolean;
  ownerMode: boolean;
  owner: boolean;
  member: string;
  root?: string;
  write: boolean;
  hostName: string;
  members: { execute: boolean; canUse?: boolean; access?: 'view' | 'use' | 'edit' | 'run'; id: string; name: string; write: boolean; joined: string; seen: string }[];
  assistants: string[];
  leader: string | null;
  leaderSlot?: number | null;
  tasks: { id: string; subject: string; assigned: string; status: string }[];
}

/** Represents a single AI member slot in a team channel.
 *  Duplicate assistants get automatic disambiguated names:
 *  `VCORE AI`, `VCORE AI (1)`, `VCORE AI (2)` - each with its own `slotId` and mailbox,
 *  while exactly 1 slot holds `isLeader = true`. */
export interface TeamMemberSlot {
  slotIndex: number;
  slotId: string;
  code: string;
  assistant: AssistantDto;
  /** Disambiguated display name: "VCORE AI", "VCORE AI (1)", "VCORE AI (2)" */
  displayName: string;
  /** 0 for first occurrence, 1 for "(1)", 2 for "(2)" */
  dupIndex: number;
  isLeader: boolean;
}

const TEAM_MEMBER_PALETTE = [
  '#3b82f6', '#10b981', '#f59e0b', '#a855f7',
  '#ec4899', '#06b6d4', '#f97316', '#84cc16',
  '#6366f1', '#14b8a6', '#e11d48', '#8b5cf6',
];

function memberColor(idx: number): string {
  return TEAM_MEMBER_PALETTE[idx % TEAM_MEMBER_PALETTE.length];
}

export function useTeamChannelInfo(threadId: string | null, enabled: boolean, refreshSignal?: number) {
  const [snapshot, saveInfo] = useState<{thread:string;data:TeamChannelInfo}|null>(null);
  const info = snapshot?.thread === threadId ? snapshot.data : null;
  const currentThread = useCommittedRef(threadId);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    if (!threadId || !enabled) return;
    try {
      const res = await post<TeamChannelInfo>(`/api/channels/${threadId}/action`, { op: 'info' });
      if(currentThread.current!==threadId)return;
      saveInfo({thread:threadId,data:res});
      setError('');
    } catch (e) {
      setError(String(e));
    }
  }, [currentThread, threadId, enabled]);

  const teamKey = threadId && enabled ? threadId : null;
  const [prevTeamKey, setPrevTeamKey] = useState(teamKey);
  if (prevTeamKey !== teamKey) {
    setPrevTeamKey(teamKey);
    if (!teamKey) saveInfo(null);
  }

  useEffect(() => {
    if (!threadId || !enabled) return;
    const initTimer = window.setTimeout(() => { void refresh(); }, 0);
    const id = window.setInterval(() => void refresh(), 6000);
    return () => { window.clearTimeout(initTimer); window.clearInterval(id); };
  }, [threadId, enabled, refresh, refreshSignal]);

  return { info, error, refresh };
}

/** Build ordered TeamMemberSlots (Leader first, duplicates auto-numbered: Name, Name (1), Name (2)). */
export function buildTeamMemberSlots(
  allAssistants: AssistantDto[],
  rosterCodes: string[],
  leaderCode: string | null,
  leaderSlot?: number | null,
  slotNames?: Record<string, string>,
): TeamMemberSlot[] {
  const byCode = new Map(allAssistants.map((a) => [a.code, a]));
  const counts = new Map<string, number>();

  // Resolve exact single leader slot index
  let resolvedLeaderIdx: number | null =
    typeof leaderSlot === 'number' && leaderSlot >= 0 && leaderSlot < rosterCodes.length
      ? leaderSlot
      : null;
  if (resolvedLeaderIdx === null && leaderCode) {
    const first = rosterCodes.indexOf(leaderCode);
    if (first >= 0) resolvedLeaderIdx = first;
  }

  const slots: TeamMemberSlot[] = [];
  rosterCodes.forEach((code, slotIndex) => {
    const assistant = byCode.get(code);
    if (!assistant) return;
    const dupIndex = counts.get(code) ?? 0;
    counts.set(code, dupIndex + 1);
    const customName = slotNames?.[String(slotIndex)]?.trim();
    const displayName = customName || (dupIndex === 0 ? assistant.name : `${assistant.name} (${dupIndex})`);
    slots.push({
      slotIndex,
      slotId: `${code}#${slotIndex}`,
      code,
      assistant,
      displayName,
      dupIndex,
      isLeader: resolvedLeaderIdx === slotIndex,
    });
  });

  // Stable sort: Leader slot leftmost, preserving relative order of remaining slots
  const lead = slots.filter((s) => s.isLeader);
  const rest = slots.filter((s) => !s.isLeader);
  return [...lead, ...rest];
}

/** Match messages belonging to a specific AI member slot (keeps duplicate AI instances in separate threads!). */
export function filterMessagesForSlot(
  messages: MessageDto[],
  slot: TeamMemberSlot,
  totalSameCode: number,
): MessageDto[] {
  const codeLower = slot.code.toLowerCase();
  const nameLower = slot.assistant.name.toLowerCase();
  const slotTag = `[slot:${slot.slotId}]`;
  const displayLower = slot.displayName.toLowerCase();

  // Track which slot the most recent user message was directed to so assistant replies
  // (which carry senderId = code) land in the exact duplicate slot's mailbox.
  let activeTurnSlotId: string | null = null;
  const out: MessageDto[] = [];

  for (const m of messages) {
    if (m.senderType === 'user') {
      const raw = m.content ?? '';
      const lower = raw.toLowerCase();
      const tagMatch = raw.match(/\[slot:([^\]]+)\]/i);
      if (tagMatch) {
        activeTurnSlotId = tagMatch[1];
        if (tagMatch[1].toLowerCase() === slot.slotId.toLowerCase()) {
          out.push(m);
        }
        continue;
      }
      if (lower.includes(`@${displayLower}`)) {
        activeTurnSlotId = slot.slotId;
        out.push(m);
        continue;
      }
      if (totalSameCode <= 1 && (lower.includes(`@${codeLower}`) || lower.includes(`@${nameLower}`))) {
        activeTurnSlotId = slot.slotId;
        out.push(m);
        continue;
      }
      if (slot.isLeader && !/@[a-z0-9_-]+/i.test(lower)) {
        activeTurnSlotId = slot.slotId;
        out.push(m);
        continue;
      }
      activeTurnSlotId = null;
    } else if (m.senderType === 'assistant') {
      const meta = (m.metadataJson ?? {}) as Record<string, any>;
      if (meta.task) {
        // Delegated task card lives in the assignee's column only.
        const to: string[] = Array.isArray(meta.delegation?.to)
          ? meta.delegation.to.map((id: unknown) => String(id))
          : [];
        const targetMatches = to.some((id) => {
          const lower = id.toLowerCase();
          return lower === slot.slotId.toLowerCase() || lower === codeLower;
        });
        if (targetMatches) {
          activeTurnSlotId = slot.slotId;
          out.push(m);
        }
        continue;
      }
      const sameAssistant =
        (m.senderId ?? '').toLowerCase() === codeLower ||
        (m.senderName ?? '').toLowerCase() === nameLower;
      if (!sameAssistant) continue;
      if (totalSameCode <= 1) {
        out.push(m);
      } else if (activeTurnSlotId === slot.slotId) {
        out.push(m);
      } else if (!activeTurnSlotId && slot.dupIndex === 0) {
        out.push(m);
      }
    }
  }
  void slotTag;
  return out;
}

function MemberAvatar({ assistant, size = 18 }: { assistant: AssistantDto; size?: number }) {
  return (
    <img
      src={assistant.avatar || `/assets/avatars/${assistant.code}.jpg`}
      alt={assistant.name}
      style={{ width: size, height: size, background: 'var(--bg-elevated)' }}
      className="rounded-full object-cover shrink-0"
      onError={(e) => {
        const img = e.currentTarget;
        const fallback = `/assets/avatars/${assistant.code}.jpg`;
        if (!img.dataset.retried && !img.src.endsWith(fallback)) {
          img.dataset.retried = '1';
          img.src = fallback;
        }
      }}
    />
  );
}

export function TeamChannelHeader({
  threadId,
  info,
  error,
  assistants,
  viewMode,
  onChangeViewMode,
  activeSlot,
  onSelectSlot,
  isStreaming,
  runningSlotId,
  isWaiting,
  onOpenEditTeam,
  onOpenPeople,
}: {
  threadId: string;
  info: TeamChannelInfo | null;
  error?: string;
  assistants: AssistantDto[];
  viewMode: TeamViewMode;
  onChangeViewMode: (m: TeamViewMode) => void;
  activeSlot: string;
  onSelectSlot: (slotId: string, assistantCode?: string) => void;
  isStreaming: boolean;
  runningSlotId: string | null;
  isWaiting: boolean;
  onOpenEditTeam: () => void;
  onOpenPeople: () => void;
}) {
  const slots = useMemo(
    () => buildTeamMemberSlots(assistants, info?.assistants ?? [], info?.leader ?? null, info?.leaderSlot, info?.slotNames),
    [assistants, info?.assistants, info?.leader, info?.leaderSlot, info?.slotNames],
  );

  return (
    <div className="shrink-0 border-b" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
      {/* Top toolbar row */}
      <div className="flex items-center gap-2 px-3 py-1.5 border-b text-xs" style={{ borderColor: 'var(--border-muted)' }}>
        {info?.teamAvatar && (
          <img
            src={info.teamAvatar}
            alt=""
            title={info.name || 'Team'}
            className="w-5 h-5 rounded-[5px] object-cover shrink-0 border"
            style={{ borderColor: 'var(--border)' }}
          />
        )}
        <span
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold"
          style={{ background: 'var(--brand-soft)', color: 'var(--brand-text)', boxShadow: 'inset 0 0 0 1px var(--brand-border)' }}
        >
          <Users size={11} />
          Team
        </span>
        <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {slots.length} AI
        </span>
        {info && (
          <span
            className="px-2 py-0.5 rounded-full text-[10px] border"
            style={{
              borderColor: info.ownerMode ? 'var(--border)' : 'var(--brand-border)',
              color: info.ownerMode ? 'var(--text-muted)' : 'var(--brand-text)',
              background: info.ownerMode ? 'transparent' : 'var(--brand-soft)',
            }}
            title={
              info.ownerMode
                ? 'Owner Mode: assistant works solo without delegating to other members'
                : 'Leader & Multi-Agent Mode: leader can delegate tasks and AI members collaborate'
            }
          >
            {info.ownerMode ? 'Owner Mode (Solo)' : 'Multi-Agent Delegation'}
          </span>
        )}
        {info && !info.owner && (
          <span className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
            Live · {info.execute ? 'Can Edit + Terminal' : info.write ? 'Can Edit' : info.canUse ? 'Can Use' : 'Can View'}
          </span>
        )}

        <div className="ml-auto flex items-center gap-1.5">
          {info?.audio && <Voice info={info} id={threadId} member={info.member} />}

          {/* 3-way Layout Switcher */}
          <div
            className="flex items-center rounded-md border overflow-hidden"
            style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
          >
            {(
              [
                ['parallel', Columns2, 'Parallel columns view'],
                ['single', Maximize2, 'Single chat view'],
                ['board', LayoutGrid, 'Kanban / Activity Board view'],
              ] as const
            ).map(([m, Icon, title]) => {
              const active = viewMode === m;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => onChangeViewMode(m)}
                  title={title}
                  aria-label={title}
                  aria-pressed={active}
                  className="flex items-center justify-center w-7 h-6 border-0 transition-colors hover:bg-[var(--bg-hover)]"
                  style={
                    active
                      ? { background: 'var(--brand-soft)', color: 'var(--brand-text)' }
                      : { background: 'transparent', color: 'var(--text-muted)' }
                  }
                >
                  <Icon size={13} />
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onOpenPeople}
            title="People"
            className="inline-flex items-center gap-1 h-6 px-2 rounded-md border text-[11px] hover:bg-[var(--bg-hover)] transition-colors"
            style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text-muted)' }}
          >
            <Users size={12} />
            <span>{(info?.members?.length ?? 0) + 1}</span>
          </button>

          <button
            type="button"
            onClick={onOpenEditTeam}
            title="Edit Team (name, AI roster, leader, owner mode)"
            className="inline-flex items-center gap-1 h-6 px-2 rounded-md border text-[11px] font-medium hover:bg-[var(--bg-hover)] transition-colors"
            style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text)' }}
          >
            <Pencil size={11} />
            <span>Edit Team</span>
          </button>
        </div>
      </div>

      {/* Second row: TeamTabs pill bar (Team aggregate + AI member slots, Leader first with Crown) */}
      <div className="flex items-center gap-1.5 px-3 py-1.5 overflow-x-auto">
        <button
          type="button"
          onClick={() => {
            onSelectSlot(TEAM_AGG_SLOT);
            if (viewMode !== 'single') onChangeViewMode('single');
          }}
          title="Aggregate chat of the whole team - @mention an assistant or message the leader"
          className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full border text-[11.5px] font-medium transition-colors shrink-0"
          style={
            activeSlot === TEAM_AGG_SLOT && viewMode === 'single'
              ? {
                  borderColor: 'var(--brand-border)',
                  background: 'var(--brand-soft)',
                  color: 'var(--brand-text)',
                }
              : {
                  borderColor: 'var(--border)',
                  background: 'var(--bg)',
                  color: 'var(--text-muted)',
                }
          }
        >
          <Users size={13} />
          <span>Team</span>
        </button>

        {slots.map((slot) => {
          const isActive = activeSlot === slot.slotId;
          const isTargetRun = runningSlotId
            ? runningSlotId.includes('#')
              ? runningSlotId === slot.slotId
              : slot.code === runningSlotId && slot.dupIndex === 0
            : slot.isLeader;
          const busy = isStreaming && isTargetRun;
          const waiting = isWaiting && isTargetRun;
          const hasError = Boolean(error) && isTargetRun && !busy && !waiting;
          const dotColor = waiting ? '#facc15' : busy ? '#22c55e' : hasError ? '#ef4444' : '#6b7280';
          return (
            <button
              key={slot.slotId}
              type="button"
              onClick={() => onSelectSlot(slot.slotId, slot.code)}
              title={
                waiting
                  ? `${slot.displayName} is waiting for your answer`
                  : busy
                    ? `${slot.displayName} is working`
                    : hasError
                      ? `${slot.displayName} error`
                      : viewMode === 'single'
                        ? `Chat directly with ${slot.displayName}${slot.isLeader ? ' (Team Leader)' : ''}`
                        : `Focus ${slot.displayName}'s lane`
              }
              className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full border text-[11.5px] font-medium transition-colors shrink-0 hover:bg-[var(--bg-hover)]"
              style={
                isActive
                  ? {
                      borderColor: 'var(--brand-border)',
                      background: 'var(--brand-soft)',
                      color: 'var(--brand-text)',
                    }
                  : {
                      borderColor: 'var(--border)',
                      background: 'var(--bg)',
                      color: 'var(--text-muted)',
                    }
              }
            >
              <span className="relative inline-flex items-center justify-center shrink-0">
                <MemberAvatar assistant={slot.assistant} size={18} />
                <span
                  className={`absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full border ${
                    waiting || busy ? 'animate-pulse' : ''
                  }`}
                  style={{
                    borderColor: 'var(--bg)',
                    background: dotColor,
                    boxShadow: waiting
                      ? '0 0 6px rgba(250, 204, 21, 0.85)'
                      : busy
                        ? '0 0 6px rgba(34, 197, 94, 0.8)'
                        : undefined,
                  }}
                />
              </span>
              <span className="truncate max-w-[150px]">{slot.displayName}</span>
              {slot.isLeader && <Crown size={11} className="shrink-0" style={{ color: '#facc15' }} fill="currentColor" />}
            </button>
          );
        })}

        {error && <span className="ml-auto text-[10.5px] truncate text-red-400">{error}</span>}
      </div>
    </div>
  );
}

function ParallelSlotColumn({
  slot,
  colMsgs,
  busy,
  focused,
  memberTasksCount,
  draft,
  onDraftChange,
  onSend,
  onStop,
  colRef,
}: {
  slot: TeamMemberSlot;
  colMsgs: MessageDto[];
  busy: boolean;
  focused: boolean;
  memberTasksCount: number;
  draft: string;
  onDraftChange: (val: string) => void;
  onSend: (text: string) => void;
  onStop?: () => void;
  colRef: (el: HTMLDivElement | null) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const visibleMsgs = useMemo(
    () =>
      colMsgs.filter(
        (m) => (m.content ?? '').replace(/^\[slot:[^\]]+\]\s*/i, '').trim().length > 0 || m.status === 'streaming',
      ),
    [colMsgs],
  );
  const lastContentLen = visibleMsgs.length ? (visibleMsgs[visibleMsgs.length - 1].content ?? '').length : 0;

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = scrollRef.current;
    if (!el) return;
    pinnedRef.current = true;
    setShowJump(false);
    el.scrollTo({ top: el.scrollHeight, behavior });
  }, []);

  // Start pinned to latest on mount and follow new messages/streaming growth while pinned.
  useEffect(() => {
    if (!pinnedRef.current) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [visibleMsgs.length, lastContentLen, busy]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    pinnedRef.current = distance < 100;
    setShowJump(distance > 100);
  };

  const submitDraft = () => {
    const text = draft.trim();
    if (!text) return;
    onDraftChange('');
    pinnedRef.current = true;
    onSend(text);
    window.requestAnimationFrame(() => scrollToBottom('auto'));
  };

  return (
    <div
      ref={colRef}
      className="flex-1 min-w-[min(88vw,330px)] max-w-[560px] flex flex-col min-h-0"
      style={{
        background: focused ? 'color-mix(in srgb, var(--brand-soft) 35%, var(--bg))' : 'var(--bg)',
        borderColor: 'var(--border)',
      }}
    >
      {/* Column header */}
      <div
        className="px-3 py-2 border-b flex items-center gap-2 shrink-0"
        style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
      >
        <span className="relative inline-flex items-center justify-center shrink-0">
          <MemberAvatar assistant={slot.assistant} size={22} />
          <span
            className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 ${busy ? 'animate-pulse' : ''}`}
            style={{
              borderColor: 'var(--bg-subtle)',
              background: busy ? '#22c55e' : '#6b7280',
              boxShadow: busy ? '0 0 6px rgba(34, 197, 94, 0.8)' : undefined,
            }}
          />
        </span>
        <span className="text-xs font-semibold truncate">{slot.displayName}</span>
        {slot.isLeader && <Crown size={12} style={{ color: '#facc15' }} fill="currentColor" />}
        {busy && <span className="text-[11px] font-medium vc-shimmer-text">Working…</span>}
        {memberTasksCount > 0 && (
          <span
            className="ml-auto text-[10px] px-1.5 py-0.5 rounded-full"
            style={{ background: 'var(--bg-hover)', color: 'var(--text-muted)' }}
          >
            {memberTasksCount} task{memberTasksCount > 1 ? 's' : ''}
          </span>
        )}
      </div>

      {/* Messages (compact ChatStage style + pinned bottom + Jump to latest) */}
      <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-3"
        >
          {visibleMsgs.length === 0 ? (
            <div className="py-12 text-center text-[11.5px]" style={{ color: 'var(--text-dim)' }}>
              No messages for {slot.displayName} yet.
            </div>
          ) : (
            visibleMsgs.map((m) => {
              const cleaned = (m.content || (m.status === 'streaming' ? '…' : '')).replace(
                /^\[slot:[^\]]+\]\s*/i,
                '',
              );
              if (m.senderType === 'user') {
                return (
                  <div key={m.id} className="flex flex-col items-end gap-0.5">
                    <div className="text-[10px] px-1" style={{ color: 'var(--text-dim)' }}>
                      {m.senderName} ·{' '}
                      {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </div>
                    <div
                      className="max-w-[88%] rounded-2xl px-3 py-2 text-[12.5px] border"
                      style={{
                        background: 'var(--bg-user-msg)',
                        borderColor: 'var(--border)',
                        color: 'var(--text)',
                      }}
                    >
                      <div className="prose-cowork text-[12.5px]">
                        <Markdown content={cleaned} />
                      </div>
                    </div>
                  </div>
                );
              }
              return (
                <div key={m.id} className="flex items-start gap-2">
                  <div className="mt-0.5 shrink-0">
                    <MemberAvatar assistant={slot.assistant} size={24} />
                  </div>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-1.5 text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                      <span className="font-semibold" style={{ color: 'var(--text)' }}>
                        {m.senderName}
                      </span>
                      <span style={{ color: 'var(--text-dim)' }}>
                        {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                    <div className="prose-cowork text-[12.5px]">
                      <Markdown content={cleaned} />
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {showJump && (
          <button
            type="button"
            onClick={() => scrollToBottom('smooth')}
            title="Jump to latest"
            aria-label="Jump to latest"
            className="absolute bottom-3 left-1/2 -translate-x-1/2 z-30 w-8 h-8 rounded-full border flex items-center justify-center oc-surface-floating text-[var(--text-muted)] hover:text-[var(--text)] hover:scale-110 transition-transform"
            style={{ borderColor: 'var(--border)' }}
          >
            <ArrowDown className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Compact ChatStage-style composer */}
      <div className="px-3 pb-3 pt-1 shrink-0" style={{ background: 'var(--bg)' }}>
        <div
          className="rounded-2xl border transition-colors focus-within:border-[var(--input-border-focus)]"
          style={{ borderColor: 'var(--input-border)', background: 'var(--input-bg)' }}
        >
          <textarea
            rows={2}
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submitDraft();
              }
            }}
            placeholder={`Message ${slot.displayName}…`}
            className="w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-xs outline-none leading-relaxed max-h-28"
            style={{ color: 'var(--text)' }}
          />
          <div className="flex items-center justify-between gap-2 px-2.5 pb-2 pt-0.5">
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium border"
              style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
            >
              @{slot.code}
            </span>
            <div className="flex items-center gap-1.5">
              {busy && onStop && (
                <button
                  type="button"
                  onClick={onStop}
                  className="w-7 h-7 rounded-full flex items-center justify-center sendbox-stop-button shrink-0"
                  style={{ border: '1px solid var(--border)', color: 'var(--text)' }}
                  title="Stop"
                  aria-label="Stop"
                >
                  <span className="w-2.5 h-2.5 rounded-[2px] bg-current block" />
                </button>
              )}
              <button
                type="button"
                disabled={!draft.trim()}
                onClick={submitDraft}
                className="w-7 h-7 rounded-full flex items-center justify-center transition-colors disabled:opacity-35 shrink-0"
                style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                title={`Send to ${slot.displayName}`}
                aria-label={`Send to ${slot.displayName}`}
              >
                <ArrowUp size={14} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Parallel View: one side-by-side chat column per AI member slot with its own mini composer. */
export function TeamParallelView({
  messages,
  assistants,
  info,
  focusedSlotId,
  isStreaming,
  runningSlotId,
  onSendToSlot,
  onStop,
}: {
  messages: MessageDto[];
  assistants: AssistantDto[];
  info: TeamChannelInfo | null;
  focusedSlotId: string | null;
  isStreaming: boolean;
  runningSlotId: string | null;
  onSendToSlot: (slot: TeamMemberSlot, text: string) => void;
  onStop?: () => void;
}) {
  const slots = useMemo(
    () => buildTeamMemberSlots(assistants, info?.assistants ?? [], info?.leader ?? null, info?.leaderSlot, info?.slotNames),
    [assistants, info?.assistants, info?.leader, info?.leaderSlot, info?.slotNames],
  );
  const codeCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of slots) m.set(s.code, (m.get(s.code) ?? 0) + 1);
    return m;
  }, [slots]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const colRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (focusedSlotId && focusedSlotId !== TEAM_AGG_SLOT) {
      colRefs.current[focusedSlotId]?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  }, [focusedSlotId]);

  if (slots.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center text-xs" style={{ color: 'var(--text-muted)' }}>
        No AI members in this team yet. Click Edit Team to add assistants.
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex overflow-x-auto divide-x" style={{ borderColor: 'var(--border)' }}>
      {slots.map((slot) => {
        const colMsgs = filterMessagesForSlot(messages, slot, codeCounts.get(slot.code) ?? 1);
        const busy =
          isStreaming &&
          (runningSlotId
            ? runningSlotId.includes('#')
              ? runningSlotId === slot.slotId
              : slot.code === runningSlotId && slot.dupIndex === 0
            : slot.isLeader);
        const draft = drafts[slot.slotId] ?? '';
        const memberTasks = (info?.tasks ?? []).filter(
          (t) =>
            t.status !== 'deleted' &&
            (t.assigned.replace(/^@/, '').toLowerCase() === slot.slotId.toLowerCase() ||
              (slot.dupIndex === 0 && t.assigned.replace(/^@/, '').toLowerCase() === slot.code.toLowerCase())),
        );
        return (
          <ParallelSlotColumn
            key={slot.slotId}
            slot={slot}
            colMsgs={colMsgs}
            busy={busy}
            focused={focusedSlotId === slot.slotId}
            memberTasksCount={memberTasks.length}
            draft={draft}
            onDraftChange={(val) => setDrafts((prev) => ({ ...prev, [slot.slotId]: val }))}
            onSend={(text) => onSendToSlot(slot, text)}
            onStop={onStop}
            colRef={(el) => {
              colRefs.current[slot.slotId] = el;
            }}
          />
        );
      })}
    </div>
  );
}

const statusBadge = (status: string) => {
  if (status === 'completed')
    return { label: 'Completed', bg: 'rgba(16, 185, 129, 0.16)', fg: '#34d399' };
  if (status === 'in_progress')
    return { label: 'In progress', bg: 'var(--brand-soft)', fg: 'var(--brand-text)' };
  return { label: 'Pending', bg: 'var(--bg-hover)', fg: 'var(--text-muted)' };
};

/** Board / Kanban View: 296px lane per AI member slot + Tasks & Messages. */
export function TeamActivityBoard({
  threadId,
  messages,
  assistants,
  info,
  focusedSlotId,
  onRefreshInfo,
  onOpenSlotChat,
}: {
  threadId: string;
  messages: MessageDto[];
  assistants: AssistantDto[];
  info: TeamChannelInfo | null;
  focusedSlotId: string | null;
  onRefreshInfo: () => void;
  onOpenSlotChat: (slot: TeamMemberSlot) => void;
}) {
  const slots = useMemo(
    () => buildTeamMemberSlots(assistants, info?.assistants ?? [], info?.leader ?? null, info?.leaderSlot, info?.slotNames),
    [assistants, info?.assistants, info?.leader, info?.leaderSlot, info?.slotNames],
  );
  const codeCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of slots) m.set(s.code, (m.get(s.code) ?? 0) + 1);
    return m;
  }, [slots]);
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'in_progress' | 'completed'>('all');
  const [showTasks, setShowTasks] = useState(true);
  const [showMessages, setShowMessages] = useState(true);
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [newTaskSubject, setNewTaskSubject] = useState('');
  const [newTaskOwner, setNewTaskOwner] = useState('');
  const [busyTask, setBusyTask] = useState(false);
  const laneRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (focusedSlotId && focusedSlotId !== TEAM_AGG_SLOT) {
      laneRefs.current[focusedSlotId]?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  }, [focusedSlotId]);

  const tasks = useMemo(
    () =>
      (info?.tasks ?? []).filter(
        (t) => t.status !== 'deleted' && (statusFilter === 'all' || t.status === statusFilter),
      ),
    [info?.tasks, statusFilter],
  );

  const cycleStatus = async (taskId: string, current: string) => {
    const next = current === 'pending' ? 'in_progress' : current === 'in_progress' ? 'completed' : 'pending';
    await post(`/api/channels/${threadId}/action`, { op: 'task_status', id: taskId, status: next });
    onRefreshInfo();
  };

  const deleteTask = async (taskId: string) => {
    await post(`/api/channels/${threadId}/action`, { op: 'task_delete', id: taskId });
    onRefreshInfo();
  };

  const createTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskSubject.trim() || busyTask) return;
    setBusyTask(true);
    try {
      await post(`/api/channels/${threadId}/action`, {
        op: 'task',
        subject: newTaskSubject.trim(),
        assigned: newTaskOwner ? `@${newTaskOwner}` : '',
      });
      setNewTaskSubject('');
      setNewTaskOpen(false);
      onRefreshInfo();
    } finally {
      setBusyTask(false);
    }
  };

  const assignedKeys = new Set([
    ...slots.map((s) => s.slotId.toLowerCase()),
    ...slots.map((s) => s.code.toLowerCase()),
  ]);
  const unassignedTasks = tasks.filter((t) => {
    const owner = t.assigned.replace(/^@/, '').toLowerCase();
    return !owner || !assignedKeys.has(owner);
  });

  return (
    <div className="flex-1 min-h-0 flex flex-col" style={{ background: 'var(--bg)' }}>
      {/* Board Control Bar */}
      <div
        className="px-3 py-2 border-b flex flex-wrap items-center gap-2 text-xs shrink-0"
        style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
      >
        <div className="flex items-center p-0.5 rounded-md border" style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}>
          {(['all', 'pending', 'in_progress', 'completed'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className="px-2 py-0.5 rounded text-[11px] capitalize transition-colors"
              style={
                statusFilter === st
                  ? { background: 'var(--brand-soft)', color: 'var(--brand-text)' }
                  : { color: 'var(--text-muted)' }
              }
            >
              {st === 'in_progress' ? 'In progress' : st}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setShowTasks((v) => !v)}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px]"
          style={
            showTasks
              ? { borderColor: 'var(--brand-border)', background: 'var(--brand-soft)', color: 'var(--brand-text)' }
              : { borderColor: 'var(--border)', color: 'var(--text-muted)' }
          }
        >
          <ListTodo size={12} /> Tasks
        </button>
        <button
          type="button"
          onClick={() => setShowMessages((v) => !v)}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px]"
          style={
            showMessages
              ? { borderColor: 'var(--brand-border)', background: 'var(--brand-soft)', color: 'var(--brand-text)' }
              : { borderColor: 'var(--border)', color: 'var(--text-muted)' }
          }
        >
          <MessageSquare size={12} /> Messages
        </button>

        <button
          type="button"
          onClick={() => setNewTaskOpen((v) => !v)}
          className="ml-auto inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium"
          style={{ background: 'var(--brand)', color: '#fff' }}
        >
          <Plus size={12} /> Add Task
        </button>
      </div>

      {newTaskOpen && (
        <form
          onSubmit={createTask}
          className="px-3 py-2 border-b flex flex-wrap items-center gap-2 text-xs shrink-0"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)' }}
        >
          <input
            autoFocus
            value={newTaskSubject}
            onChange={(e) => setNewTaskSubject(e.target.value)}
            placeholder="Task subject…"
            className="flex-1 min-w-[200px] h-7 px-2.5 rounded-md border text-xs outline-none"
            style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
          />
          <Combobox
            value={newTaskOwner}
            options={[
              { value: '', label: 'Unassigned' },
              ...slots.map((s) => ({ value: s.slotId, label: `@${s.displayName}` })),
            ]}
            onChange={setNewTaskOwner}
            searchable
            searchPlaceholder="Search assignee…"
            size="sm"
            ariaLabel="Task owner"
          />
          <button
            type="submit"
            disabled={!newTaskSubject.trim() || busyTask}
            className="h-7 px-3 rounded-md text-xs font-medium disabled:opacity-40"
            style={{ background: 'var(--brand)', color: '#fff' }}
          >
            Create
          </button>
        </form>
      )}

      {/* Horizontally scrolling 296px Kanban Lanes */}
      <div className="flex-1 min-h-0 flex gap-3 p-3 overflow-x-auto">
        {slots.map((slot, idx) => {
          const dot = memberColor(idx);
          const laneTasks = tasks.filter(
            (t) =>
              t.assigned.replace(/^@/, '').toLowerCase() === slot.slotId.toLowerCase() ||
              (slot.dupIndex === 0 && t.assigned.replace(/^@/, '').toLowerCase() === slot.code.toLowerCase()),
          );
          const laneMsgs = filterMessagesForSlot(messages, slot, codeCounts.get(slot.code) ?? 1)
            // Hide tool-call-only and thought-only intermediate steps on the Kanban board.
            .filter((m) => (m.content ?? '').replace(/^\[slot:[^\]]+\]\s*/i, '').trim().length > 0)
            .slice(-25);
          laneMsgs.reverse();
          return (
            <div
              key={slot.slotId}
              ref={(el) => {
                laneRefs.current[slot.slotId] = el;
              }}
              className="w-[296px] min-w-[296px] flex flex-col rounded-xl border min-h-0 overflow-hidden"
              style={{
                background: 'var(--bg-subtle)',
                borderColor: focusedSlotId === slot.slotId ? 'var(--brand-border)' : 'var(--border)',
              }}
            >
              {/* Lane Header */}
              <div
                className="px-3 py-2 border-b flex items-center gap-2 shrink-0"
                style={{ borderColor: 'var(--border)', background: 'var(--bg-panel)' }}
              >
                <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: dot }} />
                <MemberAvatar assistant={slot.assistant} size={20} />
                <span className="text-xs font-semibold truncate">{slot.displayName}</span>
                {slot.isLeader && <Crown size={11} style={{ color: '#facc15' }} fill="currentColor" />}
                <button
                  type="button"
                  onClick={() => onOpenSlotChat(slot)}
                  title={`Open direct chat with ${slot.displayName}`}
                  className="ml-auto p-1 rounded hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <Send size={11} />
                </button>
              </div>

              {/* Lane Body */}
              <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2">
                {showTasks &&
                  laneTasks.map((t) => {
                    const st = statusBadge(t.status);
                    return (
                      <div
                        key={t.id}
                        className="p-2.5 rounded-lg border space-y-1.5 text-xs"
                        style={{ background: 'var(--bg)', borderColor: 'var(--border)' }}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <button
                            type="button"
                            onClick={() => void cycleStatus(t.id, t.status)}
                            title="Click to cycle status"
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium"
                            style={{ background: st.bg, color: st.fg }}
                          >
                            {t.status === 'completed' && <Check size={10} />}
                            {st.label}
                          </button>
                          <button
                            type="button"
                            onClick={() => void deleteTask(t.id)}
                            title="Delete task"
                            className="p-0.5 rounded opacity-60 hover:opacity-100 hover:text-red-400"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                        <div className="font-medium leading-snug" style={{ color: 'var(--text)' }}>
                          {t.subject}
                        </div>
                      </div>
                    );
                  })}

                {showMessages &&
                  laneMsgs.map((m) => (
                    <div
                      key={m.id}
                      className="p-2.5 rounded-lg border space-y-1 text-[11.5px]"
                      style={{ background: 'var(--bg-panel)', borderColor: 'var(--border-muted)' }}
                    >
                      <div className="flex items-center justify-between text-[10px]" style={{ color: 'var(--text-dim)' }}>
                        <span className="font-medium" style={{ color: 'var(--text-muted)' }}>
                          {m.senderName}
                        </span>
                        <span>{new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                      </div>
                      <div className="line-clamp-4 whitespace-pre-wrap leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                        {(m.content ?? '').replace(/^\[slot:[^\]]+\]\s*/i, '')}
                      </div>
                    </div>
                  ))}

                {(!showTasks || laneTasks.length === 0) && (!showMessages || laneMsgs.length === 0) && (
                  <div className="py-8 text-center text-[11px]" style={{ color: 'var(--text-dim)' }}>
                    No activity yet
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {/* Unassigned Lane */}
        {unassignedTasks.length > 0 && showTasks && (
          <div
            className="w-[296px] min-w-[296px] flex flex-col rounded-xl border min-h-0 overflow-hidden"
            style={{ background: 'var(--bg-subtle)', borderColor: 'var(--border)' }}
          >
            <div
              className="px-3 py-2 border-b flex items-center gap-2 shrink-0"
              style={{ borderColor: 'var(--border)', background: 'var(--bg-panel)' }}
            >
              <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: '#71717a' }} />
              <span className="text-xs font-semibold">Unassigned</span>
              <span className="ml-auto text-[10px]" style={{ color: 'var(--text-muted)' }}>
                {unassignedTasks.length}
              </span>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2">
              {unassignedTasks.map((t) => {
                const st = statusBadge(t.status);
                return (
                  <div
                    key={t.id}
                    className="p-2.5 rounded-lg border space-y-1.5 text-xs"
                    style={{ background: 'var(--bg)', borderColor: 'var(--border)' }}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() => void cycleStatus(t.id, t.status)}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium"
                        style={{ background: st.bg, color: st.fg }}
                      >
                        {st.label}
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteTask(t.id)}
                        className="p-0.5 rounded opacity-60 hover:opacity-100 hover:text-red-400"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                    <div className="font-medium leading-snug">{t.subject}</div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
