import { useKeyedState } from '../lib/use-keyed-state';
import { forEachSerial } from '../lib/serial';
import { escapedNames } from '../lib/escaped-names';
import { useRealtimeWork } from '../lib/performance-mode';
import { VirtualChatRow } from './VirtualChatRow';
import { DisplayCache, usePerformance } from '../lib/performance-mode';
import { ModelPicker, type ModelPickerProps } from './ModelPicker';
import { EmojiPickerButton } from './EmojiPickerButton';
import { providerTypeLabel } from '../lib/providerCatalog';
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowUp,
  Ban,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Copy,
  CornerUpLeft,
  FileText,
  Forward,
  GitFork,
  HardDrive,
  Loader2,
  Mic,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Redo2,
  RotateCcw,
  Square,
  SquareCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { AssistantDto, getApiBase, MessageDto, ProviderDto, UserDto, vcoreApi, type VoiceCapabilitiesDto } from '../lib/api';
import { AudioRecordBar } from './AudioRecordBar';
import { VoiceModeIcon, VoiceModeOverlay } from './VoiceModeOverlay';
import { uploadFile } from './explorer-support';
import { Markdown } from './ChatMarkdown';
import { CompactionDivider, isCompactionMarker } from './CompactionDivider';
import { ConfirmDialog } from './ConfirmDialog';
import { ConfirmUndoDialog } from './ConfirmUndoDialog';
import { DeleteMessagesDialog } from './DeleteMessagesDialog';
import { ContextUsageIndicator } from './ContextUsageIndicator';
import { UserProfileCard } from './UserProfileCard';
import { AssistantProfileCard } from './AssistantProfileCard';
import { ImageLightbox, type LightboxImage } from './ImageLightbox';
import { ImageContextMenu, type ImageMenuState } from './ImageContextMenu';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { useIsMobile } from '../lib/use-viewport';
import { usePreferences, readPreferences } from '../lib/preferences';
import { matchesShortcut, readShortcuts } from '../lib/shortcuts';
import { toast } from '../lib/toast';
import { usePacedContent } from '../lib/usePacedContent';
import { subscribeStreamGrowth } from '../lib/stream-growth';
import { RenderPageCard } from './RenderPageCard';
import { ImageGenCard, isImageGenRunning } from './ImageGenCard';
import { McpSuggestCard } from './McpSuggestCard';
import { ThreadCapabilitiesTab, type ThreadCapabilityOverrides } from './ThreadCapabilitiesTab';
import { QuestionCard, type PendingQuestionPayload } from './QuestionCard';
import { ChatTodoCard, type TodoItemAction } from './ChatTodoCard';
import { QueuedMessagesCard } from './QueuedMessagesCard';
import { buildTeamMemberSlots, type TeamChannelInfo } from './TeamWorkspaceViews';

/** Preserves scroll position / bottom-pin state per thread across view switches (e.g. Settings → Back). */
const chatScrollCache = new DisplayCache<{ pinned: boolean; scrollTop: number }>(256);

/** Resize an attached image to a crisp data URL (max 1280px) so it renders & persists cleanly. */
function fileToResizedDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('error', () => reject(new Error('Failed to read image')));
    reader.addEventListener('load', () => {
      const raw = String(reader.result);
      if (file.size <= 160 * 1024) {
        resolve(raw);
        return;
      }
      const img = new Image();
      img.addEventListener('error', () => resolve(raw));
      img.addEventListener('load', () => {
        const maxDim = 1280;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const scale = maxDim / Math.max(width, height);
          width = Math.round(width * scale);
          height = Math.round(height * scale);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(raw);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      });
      img.src = raw;
    });
    reader.readAsDataURL(file);
  });
}

function pastedImageExt(mime: string): string {
  const m = (mime || '').toLowerCase();
  if (m === 'image/jpeg' || m === 'image/jpg') return 'jpg';
  if (m === 'image/webp') return 'webp';
  if (m === 'image/gif') return 'gif';
  if (m === 'image/bmp') return 'bmp';
  if (m === 'image/avif') return 'avif';
  return 'png';
}

/** Next `pasted-image-N` index for this conversation (never reused). */
function nextPastedImageNumber(texts: string[]): number {
  let max = 0;
  for (const text of texts) {
    if (!text) continue;
    for (const hit of text.matchAll(/pasted-image-(\d+)\.[a-z0-9]+/gi)) {
      const n = Number(hit[1]);
      if (Number.isFinite(n) && n > max) max = n;
    }
  }
  return max + 1;
}

/** Insert `@filename` reference tokens at the composer caret. */
function insertComposerTokens(
  text: string,
  start: number,
  end: number,
  tokens: string[],
): { next: string; caret: number } {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const joined = tokens.join(' ');
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  // Always leave a space after the badge so the next word the user types does
  // not glue itself onto `@pasted-image-1.png`.
  const trail = /^\s/.test(after) ? '' : ' ';
  const inserted = lead + joined + trail;
  return { next: before + inserted + after, caret: before.length + inserted.length };
}

/** Drop an `@filename` reference token (used when its attachment chip is removed). */
function removeComposerToken(text: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|\\s)@${escaped}(?=\\s|$)`, 'ig');
  return text
    .replace(re, (_m, pre: string) => pre ?? '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[ \t]+/, '');
}

function parseMessageAttachments(raw: string): {
  text: string;
  images: LightboxImage[];
  files: Array<{ label: string; path?: string }>;
} {
  const images: LightboxImage[] = [];
  const files: Array<{ label: string; path?: string }> = [];
  // Extract user-attached inline data-URI images; regular markdown images/video/audio
  // are rendered by <Markdown onOpenImage={...} /> so they support lightbox & players.
  let cleaned = raw.replace(/!\[([^\]]*)\]\((data:image\/[^)]+)\)/g, (_m, alt: string, src: string) => {
    const name = (alt || 'Image').trim() || 'Image';
    const bare = name.split(/[\\/]/).pop() || '';
    // Pasted/uploaded images also live at .vcore/uploads/<name>; that path lets
    // the context menu reveal the real file (and is harmless if missing).
    const uploadPath = /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(bare) ? `.vcore/uploads/${bare}` : undefined;
    images.push({ alt: name, src, ...(uploadPath ? { path: uploadPath } : {}) });
    return '';
  });
  // Extract legacy/file attachment markers
  cleaned = cleaned.replace(/\[Attached(?: (image|file))?:\s*(@?)([^\]]+)\]/g, (_m, _kind: string | undefined, at: string, name: string) => {
    const trimmed = name.trim();
    files.push({ label: trimmed.split('/').pop() || trimmed, path: at ? trimmed : undefined });
    return '';
  });
  return { text: cleaned.replace(/\n{3,}/g, '\n\n').trim(), images, files };
}
import { ForwardMessageDialog } from './ForwardMessageDialog';
import { MessageThinking } from './MessageThinking';
import { MessageAnchorRail } from './minimap/MessageAnchorRail';
import { MinimapSearchPanel } from './minimap/MinimapSearchPanel';
import { MIN_RAIL_WIDTH } from './minimap/geometry';
import { ToolCallsGroup, type UiToolCall, type OpenChange } from './ToolCallsGroup';
import { TurnChangesBar, TurnWorkFold, buildDesktopTurnFeed } from './TurnWorkFold';
import { BackgroundTasks } from './BackgroundTasks';
import { ModePermissionPicker } from './ModePermissionPicker';
import { ChatWallpaper } from './Wallpaper';
import { CommandIcon } from './CommandIcon';
import { MentionMenu, SlashCommandMenu, type ComposerMentionItem } from './ComposerMenus';
import {
  buildFileInsertion,
  filterSlashCommands,
  getActiveChannelQuery,
  getActiveFileQuery,
  getActiveMentionQuery,
  matchSlashQuery,
  resolveMentionMenuKey,
  resolveSlashMenuKey,
  sanitizeMentionName,
  type SlashCommandItem,
} from '../lib/composer-intents';
import { useWorkspaceFileSearch } from '../lib/useWorkspaceFileSearch';
import type { SessionTokenUsage } from '../lib/contextUsage';

export interface ChannelMentionTarget {
  id: string;
  name: string;
  kind: 'room' | 'team' | 'thread';
  subtitle?: string;
  roomKind?: string;
  source?: string;
  via?: string;
  threadId?: string;
}

export interface LiveToolChip {
  id: string;
  name: string;
  status: string;
  args?: unknown;
  result?: unknown;
  durationMs?: number;
  /** Epoch ms the call started (kept so remounted rich placeholders resume). */
  startedAt?: number;
}

import {uploadAsset,TeamFile} from './TeamMedia';
export type SideQuestionState = {
  question: string;
  answer: string | null;
  loading: boolean;
  error: string | null;
  model?: string | null;
};

export type ActiveGoalState = {
  objective: string;
  status: 'active' | 'completed' | 'blocked' | 'stopped' | 'max_rounds' | string;
  round: number;
  maxRounds: number;
};

interface Props {
  teamChannel?: boolean;
  /**
   * Compact "floating" look for the Rooms side panel (Cowork web `ChatView
   * variant="floating"` parity): the SAME chat - messages, streaming,
   * attachments, mentions - only with tighter gutters and without the
   * assistant/model/exec pickers the room panel's own header already covers.
   */
  compact?: boolean;
  indexedHistory?: boolean;
  loadHistory?: (all: boolean) => Promise<void>;
  /**
   * A room's "chat to everyone" feed (studio room posts, no thread): the same
   * bubbles and composer, with the thread-only machinery switched off (select,
   * reply, forward, undo, fork, attachments, tool permissions, usage ring).
   */
  plain?: boolean;
  /** Composer placeholder override (the plain room feed says "Message room…"). */
  placeholder?: string;
  /**
   * Room asset address (`studio~via~<room>` or the team id): renders the
   * `[Team file: id|name]` attachments of the plain room feed (web
   * RoomChatPanel attachment parity). Defaults to `threadId` elsewhere.
   */
  assetTeam?: string;
  /** Uploads one attachment into the room's shared files (plain feed) and
   *  returns the token to append to the post (`[Team file: id|name]`). */
  uploadAttachment?: (file: File) => Promise<string>;
  /** Known rooms and team channels mentionable with `#`. */
  channels?: ChannelMentionTarget[];
  /** Invoked when the user clicks a `#Channel` or `#Room` badge in a message. */
  onOpenChannel?: (channel: ChannelMentionTarget) => void;
  /** Users and assistants present in a room feed for `@mention` autocomplete. */
  roomMentions?: {
    key: string;
    name: string;
    subtitle?: string;
    code?: string;
    avatar?: string | null;
  }[];
  onOpenEditTeam?: () => void;
  threadId?: string | null;
  currentUser?: UserDto | null;
  messages: MessageDto[];
  liveTools: Record<string, LiveToolChip[]>;
  liveFocus?: string;
  assistants: AssistantDto[];
  selectedAssistant: string;
  onSelectAssistant: (code: string) => void;
  onStartNewChatWithAssistant?: (code: string) => void;
  providers: ProviderDto[];
  selectedProviderId: string;
  onSelectProviderId: ModelPickerProps['onSelectProviderId'];
  execMode: 'agent' | 'plan' | 'ask';
  onExecModeChange: (m: 'agent' | 'plan' | 'ask') => void;
  permMode: 'auto' | 'ask' | 'allow' | 'deny-readonly';
  onPermModeChange: (m: 'auto' | 'ask' | 'allow' | 'deny-readonly') => void;
  profiles: ModelPickerProps['profiles'];
  efforts: ModelPickerProps['efforts'];
  composerText: string;
  workspaceFiles: string[];
  onRemoveWorkspaceFile: (path: string) => void;
  onComposerTextChange: (txt: string) => void;
  isStreaming: boolean;
  commandQueue: string[];
  onClearQueue: () => void;
  onSendQueuedNow?: (index: number) => void;
  onEditQueued?: (index: number) => void;
  onRemoveQueued?: (index: number) => void;
  sideQuestion?: SideQuestionState | null;
  onDismissSideQuestion?: () => void;
  onContinueSideQuestionAsNewChat?: () => Promise<void> | void;
  activeGoal?: ActiveGoalState | null;
  onStopGoal?: () => void;
  pendingQuestion: PendingQuestionPayload | null;
  onAnswerQuestion: (questionId: string, answers: string[][]) => void;
  onDismissQuestion: (questionId: string) => void;
  todos?: import('../lib/api').TodoDto[];
  onTodoItemAction?: (todo: import('../lib/api').TodoDto, action: TodoItemAction, note: string) => Promise<void> | void;
  onClearTodos?: () => Promise<void> | void;
  onDismissTodos?: () => void;
  isTeam?: boolean;
  isDirect?: boolean;
  /** My Space: a personal notes/files room (no AI controls, no agent runs). */
  isSpace?: boolean;
  peerUser?: UserDto | null;
  users?: UserDto[];
  teamInfo?: TeamChannelInfo | null;
  teamActiveSlot?: string;
  teamRunningSlotId?: string | null;
  statusError: string | null;
  /** Thread usage blob fallback for the composer context ring. */
  tokenUsage?: SessionTokenUsage | null;
  onOpenContextPanel?: () => void;
  /** Bumped after Redo / restore to force-pin and scroll to the latest message. */
  scrollToBottomSignal?: number;
  /** Bumped when a fresh New Conversation should focus the composer. */
  focusComposerSignal?: number;
  onSend: (override?: string) => void;
  onStop: () => void;
  /** Runs an App-level slash command (new/stop/compact/clear/plan/approve/undo/redo). */
  onSlashCommand?: (key: string) => void | Promise<void>;
  /** Skills available to invoke as `/<skill>` or `/<skill> <command> [args]`. */
  skills?: import('../lib/api').SkillDto[];
  onApprovePlan: () => Promise<void>;
  onOpenFilePreview: (path: string) => void;
  /** Right-click on a local workspace file link (absent for remote workspaces). */
  onFileContextMenu?: (event: ReactMouseEvent<HTMLElement>, path: string) => void;
  /** True when the active workspace lives on this computer (enables Reveal in File Explorer). */
  workspaceLocal?: boolean;
  /** Optional directory picker rendered on the new-conversation landing next to the model pill. */
  workspaceControl?: ReactNode;
  /** Optional project picker rendered on the new-conversation landing so users can pick or switch project. */
  projectControl?: ReactNode;
  onOpenChange: OpenChange;
  onOpenSettings: () => void;
  capabilityOverrides?: ThreadCapabilityOverrides;
  onChangeCapabilityOverrides?: (patch: ThreadCapabilityOverrides) => void;
  onResetCapabilities?: () => void;
  replyTarget: MessageDto | null;
  onReply: (message: MessageDto) => void;
  onCancelReply: () => void;
  onEditMessage?: (messageId: string, content: string) => Promise<boolean>;
  onDeleteMessages?: (messageIds: string[], scope: 'me' | 'everyone') => Promise<boolean>;
  onUndoMessage: (messageId: string, revertFiles?: boolean) => Promise<void>;
  canRedo?: boolean;
  onRedoMessage?: () => void;
  onForkMessage: (messageId: string) => Promise<void>;
  onForwardMessages: (messageIds: string[], threadIds: string[], comment: string) => Promise<boolean>;
  onOpenThread: (threadId: string) => void;
}

/** OpenChamber / Cowork hover-row timestamp (DPCORE `fmtHoverTime`). */
function fmtHoverTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const tf = readPreferences().timeFormat;
    const hour12 = tf === '12h' ? true : tf === '24h' ? false : undefined;
    const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(hour12 !== undefined ? { hour12 } : {}) });
    const sameDay = new Date().toDateString() === d.toDateString();
    if (sameDay) return timeStr;
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${mm}-${dd} ${timeStr}`;
  } catch {
    return '';
  }
}

const isRunningStatus = (s?: string) => s === 'running' || s === 'streaming';

function mergeToolCalls(m: MessageDto, live: LiveToolChip[] | undefined): UiToolCall[] {
  const persisted: UiToolCall[] = (m.toolCallsJson ?? []).map((tc) => ({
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
  if (!live || live.length === 0) return persisted;
  const liveMapped: UiToolCall[] = live.map((l) => ({
    id: l.id,
    name: l.name,
    args: l.args,
    status: l.status,
    result: l.result,
    durationMs: l.durationMs,
    startedAt: l.startedAt,
  }));
  if (persisted.length === 0) return liveMapped;
  const persistedIds = new Set(persisted.map((p) => p.id));
  return [
    ...persisted.map((p) => {
      const mapped = live.find((x) => x.id === p.id);
      if (!mapped) return p;
      // A finished persisted record (loaded from the server after switching
      // away while the call completed) wins over a stale live "running"
      // entry that never saw the completion event.
      if (!isRunningStatus(p.status) && isRunningStatus(mapped.status)) {
        return Object.assign({}, p, { startedAt: mapped.startedAt ?? p.startedAt });
      }
      return Object.assign({}, p, mapped, {
        // Live progress args (which carry args.progress) beat the persisted
        // snapshot, which only holds the original tool arguments.
        args: mapped.args ?? p.args,
        result: p.name === 'agy_step' ? mapped.result ?? p.result : p.result ?? mapped.result,
        startedAt: mapped.startedAt ?? p.startedAt,
      });
    }),
    ...liveMapped.filter((l) => !persistedIds.has(l.id)),
  ];
}

const TASK_STATUS_COLOR: Record<string, string> = {
  pending: 'var(--text-muted)',
  in_progress: 'var(--accent)',
  completed: '#22c55e',
  deleted: '#ef4444',
};

/** AionUI / Cowork web parity: delegated team tasks render as a task card. */
const TaskMessageCardRow = memo(function TaskMessageCardRow({
  m,
  assistants,
  liveStatus,
  liveSubject,
}: {
  m: MessageDto;
  assistants: AssistantDto[];
  liveStatus?: string;
  liveSubject?: string;
}) {
  const meta = (m.metadataJson ?? {}) as Record<string, any>;
  const task = meta.task as { id?: string; subject?: string; status?: string } | undefined;
  const delegation = meta.delegation as { from?: string; to?: string[]; fromName?: string } | undefined;
  if (!task) return null;
  const taskId = String(task.id ?? '');
  const subject = liveSubject ?? task.subject ?? '';
  const status = liveStatus ?? task.status ?? 'pending';
  const description = m.content ?? '';
  const shortId = taskId.length > 8 ? taskId.slice(0, 8) : taskId;
  const statusColor = TASK_STATUS_COLOR[status] ?? 'var(--text-muted)';
  const assistant =
    assistants.find((a) => a.code === m.senderId || a.name === m.senderName);
  const senderName = assistant?.name || m.senderName || 'Assistant';
  const avatar = assistant?.avatar || (assistant ? `/assets/avatars/${assistant.code}.jpg` : '');
  return (
    <div className="flex items-start gap-2.5" data-message-id={m.id} data-role="assistant">
      {avatar ? (
        <img
          src={avatar}
          alt={senderName}
          className="w-[34px] h-[34px] rounded-full object-cover shrink-0 border"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)' }}
          onError={(e) => {
            const fallback = `/assets/avatars/${assistant?.code}.jpg`;
            if (!e.currentTarget.src.endsWith(fallback)) e.currentTarget.src = fallback;
          }}
        />
      ) : (
        <span
          className="w-[34px] h-[34px] rounded-full shrink-0 flex items-center justify-center text-[12px] font-semibold border"
          style={{ borderColor: 'var(--border)', background: 'var(--accent-soft)', color: 'var(--accent)' }}
        >
          {senderName.charAt(0).toUpperCase()}
        </span>
      )}
      <div className="min-w-0 flex flex-col gap-1 items-start">
        <div className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
          <span className="font-medium" style={{ color: 'var(--text)' }}>{senderName}</span>
          <span>{new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
        </div>
        <div
          className="task-assigned-card"
          style={{
            borderLeft: '3px solid var(--accent)',
            background: 'color-mix(in srgb, var(--accent) 7%, transparent)',
            borderRadius: 8,
            padding: '10px 12px',
            maxWidth: 420,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div className="flex items-center gap-1.5 text-[12px] font-semibold">
            <ClipboardList className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
            <span style={{ color: 'var(--text)' }}>
              {status === 'completed' ? 'Task completed' : 'Task assigned to you'}
            </span>
            {taskId && (
              <span className="text-[11px] font-normal" style={{ color: 'var(--text-muted)' }}>
                (#{shortId})
              </span>
            )}
            <span
              className="ml-auto text-[10px] uppercase tracking-wide font-medium px-1.5 py-0.5 rounded"
              style={{ color: statusColor, border: '1px solid ' + statusColor }}
            >
              {status.replace('_', ' ')}
            </span>
          </div>
          {subject && subject !== description && (
            <div className="text-[13px] font-medium" style={{ color: 'var(--text)' }}>
              {subject}
            </div>
          )}
          {description ? (
            <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
              <Markdown content={description} />
            </div>
          ) : null}
          {delegation?.from && (
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              from {delegation.fromName ?? m.senderName ?? String(delegation.from).slice(0, 8) + '...'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});

interface DraftAttachment {
  id: string;
  file: File;
  previewUrl?: string;
}

/**
 * Module-level per-conversation draft attachment store.
 * Keeps pasted/picked files isolated per thread/room AND preserves them when
 * ChatStage unmounts/remounts (e.g. switching between Chat and a Room).
 */
const draftAttachmentsStore = new Map<string, DraftAttachment[]>();
const draftAttachmentsListeners = new Set<() => void>();

function notifyDraftAttachments() {
  draftAttachmentsListeners.forEach((fn) => fn());
}

function getDraftAttachments(scopeKey: string): DraftAttachment[] {
  return draftAttachmentsStore.get(scopeKey) ?? [];
}

function updateDraftAttachments(
  scopeKey: string,
  updater: DraftAttachment[] | ((prev: DraftAttachment[]) => DraftAttachment[]),
) {
  const prev = draftAttachmentsStore.get(scopeKey) ?? [];
  const next = typeof updater === 'function' ? updater(prev) : updater;
  if (next.length === 0) {
    draftAttachmentsStore.delete(scopeKey);
  } else {
    draftAttachmentsStore.set(scopeKey, next);
  }
  notifyDraftAttachments();
}

function extractRenderCardData(t: UiToolCall): {
  html: string;
  title: string;
  waitForResponse: boolean;
  statusBadge?: 'answered' | 'dismissed';
  submittedText?: string;
} | null {
  const raw = t.args ?? t.arguments;
  let rawArgs: Record<string, unknown> = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    rawArgs = raw as Record<string, unknown>;
  } else if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        rawArgs = parsed as Record<string, unknown>;
      }
    } catch {
      // Ignore partial JSON while streaming tool arguments.
    }
  }
  const resObj = (t.result && typeof t.result === 'object' ? t.result : {}) as Record<string, unknown>;
  const html = String(rawArgs.html ?? resObj.html ?? '');
  if (!html) return null;
  const title = String(rawArgs.title ?? resObj.title ?? 'Rendered Card');
  const waitForResponse = Boolean(rawArgs.waitForResponse);
  const statusBadge =
    resObj.answered === true ? 'answered' : resObj.dismissed === true ? 'dismissed' : undefined;
  const submittedText =
    typeof resObj.response === 'string' && resObj.response.trim() ? resObj.response.trim() : undefined;
  return { html, title, waitForResponse, statusBadge, submittedText };
}

/** Own-message text taller than ~6 lines collapses with a fade until clicked. */
const MINE_COLLAPSE_LINES = 6;
const MINE_COLLAPSE_LINE_PX = 22;
const MINE_TEXT_COLLAPSE_PX = MINE_COLLAPSE_LINES * MINE_COLLAPSE_LINE_PX;

const MessageRow = memo(function MessageRow({
  m,
  threadId,
  rawBase,
  assistants,
  currentUser,
  liveTools,
  mentionNames,
  channelNames,
  onOpenChannelByName,
  onOpenFile,
  onFileContextMenu,
  onOpenChange,
  onSendRenderMessage,
  quotedMessage,
  highlighted,
  selectMode,
  selected,
  canSelect,
  onToggleSelect,
  onReply,
  onForward,
  onEdit,
  onDelete,
  onUndo,
  onFork,
  onJumpToMessage,
  onOpenUserProfile,
  onOpenAssistantProfile,
  onOpenImage,
  onImageContextMenu,
  hideInlineTools,
  isDirect,
  isSpace,
  peerUser,
  users,
  plain,
  assetTeam,
  isMobile,
  onOpenMobileMenu,
}: {
  m: MessageDto;
  threadId?: string | null;
  rawBase?: string | null;
  assistants: AssistantDto[];
  currentUser?: UserDto | null;
  isDirect?: boolean;
  isSpace?: boolean;
  plain?: boolean;
  /** Room asset address for `[Team file: …]` attachments (plain room feed). */
  assetTeam?: string;
  peerUser?: UserDto | null;
  users?: UserDto[];
  liveTools?: LiveToolChip[];
  mentionNames: string[];
  channelNames?: string[];
  onOpenChannelByName?: (name: string) => void;
  onOpenFile?: (path: string) => void;
  onFileContextMenu?: (event: ReactMouseEvent<HTMLElement>, path: string) => void;
  onOpenChange: OpenChange;
  onSendRenderMessage?: (text: string) => void;
  quotedMessage: MessageDto | null;
  highlighted: boolean;
  selectMode: boolean;
  selected: boolean;
  canSelect: boolean;
  onToggleSelect: (m: MessageDto) => void;
  onReply: (m: MessageDto) => void;
  onForward: (messages: MessageDto[]) => void;
  onEdit?: (messageId: string, content: string) => Promise<boolean>;
  onDelete?: (m: MessageDto) => void;
  onUndo?: (messageId: string) => void;
  onFork?: (messageId: string) => void;
  onJumpToMessage: (messageId: string) => void;
  onOpenUserProfile?: (user: UserDto) => void;
  onOpenAssistantProfile?: (assistant: AssistantDto) => void;
  onOpenImage?: (img: LightboxImage) => void;
  onImageContextMenu?: (event: ReactMouseEvent<HTMLElement>, img: LightboxImage) => void;
  hideInlineTools?: boolean;
  isMobile?: boolean;
  onOpenMobileMenu?: (payload: {
    m: MessageDto;
    displayName: string;
    isMine: boolean;
    canEdit: boolean;
    canDelete: boolean;
    startEdit: () => void;
  }) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [compactOpen, setCompactOpen] = useState(false);
  const [mineExpanded, setMineExpanded] = useState(false);
  const [mineTall, setMineTall] = useState(false);
  const mineBodyRef = useRef<HTMLDivElement | null>(null);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(m.content ?? '');
  const [editSaving, setEditSaving] = useState(false);
  const editRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    if (!editing) return;
    const el = editRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [editing]);
  const isUser = m.senderType === 'user';
  const isSystem = m.senderType === 'system';
  const isAssistant = m.senderType === 'assistant';
  const isDeleted = Boolean(m.deletedAt);
  const streaming = m.status === 'streaming';
  const failed = m.status === 'failed';
  const assistant = assistants.find((a) => a.code === m.senderId)
    ?? (isAssistant && streaming && !m.senderId
      ? assistants.find((a) => a.name === m.senderName)
      : undefined);
  const peer = m.metadataJson?.teamPeer === true;
  const isDmPeerMsg = Boolean(isDirect && isUser && currentUser?.id && m.senderId && m.senderId !== currentUser.id);
  const isMine = isUser && !peer && !isDmPeerMsg;
  const dmSenderUser = isDmPeerMsg
    ? users?.find((u) => u.id === m.senderId) || peerUser || null
    : peer
      ? users?.find(
          (u) =>
            (m.senderId && u.id === m.senderId) ||
            (m.senderName &&
              ((u.displayName && u.displayName.trim().toLowerCase() === m.senderName.trim().toLowerCase()) ||
                (u.username && u.username.trim().toLowerCase() === m.senderName.trim().toLowerCase()))),
        ) || null
      : currentUser || null;
  const userAvatarUrl = dmSenderUser?.avatarUrl || '';
  const displayName = isUser
    ? peer
      ? m.senderName || 'Member'
      : isDmPeerMsg
        ? dmSenderUser?.displayName || dmSenderUser?.username || m.senderName || 'User'
        : currentUser?.displayName || currentUser?.username || m.senderName || 'You'
    : assistant?.name || m.senderName || 'Assistant';
  const avatarUrl = assistant
    ? assistant.avatar || `/assets/avatars/${assistant.code}.jpg`
    : '';
  const initials =
    (displayName || 'U')
      .trim()
      .split(/\s+/)
      .map((part) => part[0])
      .slice(0, 2)
      .join('')
      .toUpperCase() || 'U';

  const tools = isAssistant ? mergeToolCalls(m, liveTools) : [];
  const meta = m.metadataJson;
  const thinking = typeof meta?.thinking === 'string' ? meta.thinking.trim() : '';
  const thinkingDuration =
    typeof meta?.stepStartedAt === 'number' && typeof meta?.stepCompletedAt === 'number'
      ? Math.max(0, meta.stepCompletedAt - meta.stepStartedAt)
      : undefined;
  const thinkingStarted =
    typeof meta?.stepStartedAt === 'number'
      ? meta.stepStartedAt
      : m.createdAt
        ? Date.parse(m.createdAt)
        : undefined;

  const content = m.content ?? '';
  // Own user messages whose TEXT renders taller than the clamp start collapsed
  // (Antigravity style). Images live outside the bubble and no longer take part
  // in the height measurement; the fade hints that more text follows.
  const mineCollapsible = isMine && !isDeleted && mineTall;
  const mineCollapsed = mineCollapsible && !mineExpanded && !editing;
  // Streaming assistant replies are revealed through the adaptive drip pacer
  // (OpenCode `line_reveal` parity). Completed messages render `content` as-is.
  const paced = usePacedContent(content, Boolean(isAssistant && streaming));
  const displayContent = paced.text;

  const mineAssets: { id: string; label: string }[] = [];
  if (displayContent) {
    // Room file chips come from the full arrived text; the parsed body uses the
    // paced (Markdown-safe) prefix and never shows a half team-file token.
    content.replace(/\[Team file: ([\da-f-]{36})\|([^\]\n]+)\]/gi, (_, id, label) => {
      mineAssets.push({ id, label });
      return '';
    });
  }
  const pacedForParse = displayContent
    .replace(/\[Team file: ([\da-f-]{36})\|([^\]\n]+)\]/gi, '')
    .replace(/\[Team file:[^\]]*$/i, '');
  const parsed = displayContent
    ? parseMessageAttachments(pacedForParse)
    : { text: '', images: [], files: [] };
  const fileTeam = assetTeam || threadId;

  // Reset the collapse state when the message text changes (e.g. after edit).
  const mineKey = `${m.id}|${content}`;
  const [minePrevKey, setMinePrevKey] = useState(mineKey);
  if (minePrevKey !== mineKey) {
    setMinePrevKey(mineKey);
    setMineTall(false);
    setMineExpanded(false);
  }
  useLayoutEffect(() => {
    if (!isMine || isDeleted || mineTall) return;
    const el = mineBodyRef.current;
    if (!el) return;
    const check = () => {
      // Measure the unclamped text block; once tall enough it collapses.
      if (el.getBoundingClientRect().height > MINE_TEXT_COLLAPSE_PX) setMineTall(true);
    };
    check();
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(check);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
  }, [isMine, isDeleted, mineTall, parsed.text]);

  const handleCopy = () => {
    if (!content) return;
    navigator.clipboard
      ?.writeText(content)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => undefined);
  };
  const actionBtn =
    'p-1 rounded-[4px] bg-transparent border-0 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto transition-opacity text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--accent-soft)]';
  const inSelect = selectMode && canSelect;
  const forwarded = m.forwardedFrom ?? null;
  const forwardCount = forwarded?.forwardCount ?? 1;
  // Image-only message (no text, files or other bubble content): hide the
  // text bubble entirely and show just the pictures.
  const imageOnlyMessage =
    parsed.images.length > 0 &&
    !parsed.text.trim() &&
    parsed.files.length === 0 &&
    mineAssets.length === 0 &&
    !forwarded &&
    !m.replyToId &&
    !isDeleted &&
    !editing &&
    !(isAssistant && (tools.length > 0 || thinking));
  const isTempId = m.id.startsWith('u-');
  const canEdit =
    Boolean(onEdit) &&
    !plain &&
    isMine &&
    !isDeleted &&
    !streaming &&
    !isTempId &&
    (!m.contentType || m.contentType === 'text');
  const canDelete =
    Boolean(onDelete) &&
    !plain &&
    !streaming &&
    !isTempId &&
    !isSystem;
  const canOpenActions = Boolean(
    !streaming && !selectMode && !editing && (content || tools.length > 0 || forwarded || isDeleted),
  );
  const holdTimerRef = useRef<number | null>(null);
  const holdStartRef = useRef<{ x: number; y: number } | null>(null);
  const clearHoldTimer = useCallback(() => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    holdStartRef.current = null;
  }, []);
  useEffect(() => clearHoldTimer, [clearHoldTimer]);

  const openMobileSheet = useCallback(() => {
    if (!canOpenActions || !onOpenMobileMenu) return;
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // ignore
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(12);
      } catch {
        // ignore
      }
    }
    onOpenMobileMenu({
      m,
      displayName,
      isMine,
      canEdit,
      canDelete,
      startEdit: () => {
        setEditDraft(m.content ?? '');
        setEditing(true);
      },
    });
  }, [canOpenActions, onOpenMobileMenu, m, displayName, isMine, canEdit, canDelete]);

  if (isSystem && /^\[Compacted \d+ earlier messages?\]/i.test(content)) {
    const [headline, ...rest] = content.split('\n');
    const details = rest.join('\n').trim();
    return (
      <div id={`msg-${m.id}`} className="my-2 flex flex-col items-center">
        <button
          type="button"
          onClick={() => setCompactOpen((v) => !v)}
          className="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-[11px] transition-colors hover:bg-[var(--bg-hover)]"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
          title="Click to toggle compacted summary"
        >
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: 'var(--accent)' }} />
          <span>{headline.replace(/^\[|\]$/g, '')}</span>
        </button>
        {compactOpen && details && (
          <div
            className="mt-2 w-full max-w-2xl rounded-xl border p-3 text-[11.5px] whitespace-pre-wrap font-mono"
            style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
          >
            {details}
          </div>
        )}
      </div>
    );
  }
  const cancelEdit = () => {
    setEditing(false);
    setEditDraft(m.content ?? '');
  };
  const submitEdit = async () => {
    if (!onEdit || editSaving) return;
    const next = editDraft.trim();
    if (!next) return;
    if (next === (m.content ?? '').trim()) {
      setEditing(false);
      return;
    }
    setEditSaving(true);
    const ok = await onEdit(m.id, next);
    setEditSaving(false);
    if (ok) setEditing(false);
  };

  return (
    <div
      className={`flex items-start gap-2.5 p-[3px] -m-[3px] ${isMine ? 'flex-row-reverse' : ''} ${
        selectMode && canSelect ? 'cursor-pointer' : ''
      }`}
      style={
        streaming
          ? undefined
          : { contentVisibility: 'auto', containIntrinsicSize: 'auto 110px' }
      }
      data-message-id={m.id}
      data-role={m.senderType}
      onClick={
        inSelect
          ? (e) => {
              const target = e.target as HTMLElement | null;
              if (
                target?.closest(
                  'a,button,input,textarea,select,summary,[role="button"],[contenteditable="true"]'
                )
              )
                return;
              const sel = typeof window !== 'undefined' ? window.getSelection() : null;
              if (sel && String(sel).trim()) return;
              onToggleSelect(m);
            }
          : undefined
      }
    >
      {selectMode ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (canSelect) onToggleSelect(m);
          }}
          disabled={!canSelect}
          aria-pressed={selected}
          title={
            canSelect
              ? selected
                ? 'Unselect message'
                : 'Select message'
              : 'This message cannot be forwarded'
          }
          className="w-[34px] h-[34px] shrink-0 flex items-center justify-center bg-transparent border-0 disabled:cursor-not-allowed"
        >
          <span
            className={`w-[18px] h-[18px] rounded-full border flex items-center justify-center transition-colors ${
              selected
                ? 'bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-fg)]'
                : canSelect
                  ? 'border-[var(--border-strong)] text-transparent hover:border-[var(--accent)]'
                  : 'border-[var(--border-muted)] text-transparent'
            }`}
          >
            <Check className="w-3 h-3" />
          </span>
        </button>
      ) : isUser ? (
        <button
          type="button"
          title={`View ${displayName}'s profile`}
          onClick={() => !peer && dmSenderUser && onOpenUserProfile?.(dmSenderUser)}
          className="w-[34px] h-[34px] shrink-0 rounded-full overflow-hidden border border-[var(--border)] bg-[var(--accent-soft)] flex items-center justify-center text-[12px] font-medium text-[var(--text)] select-none cursor-pointer hover:ring-2 hover:ring-[var(--border-hover)] transition-shadow"
        >
          {userAvatarUrl ? (
            <img src={userAvatarUrl} alt={displayName} className="w-full h-full object-cover" />
          ) : (
            initials
          )}
        </button>
      ) : avatarUrl ? (
        <button
          type="button"
          title={`View ${displayName} details`}
          onClick={() => assistant && onOpenAssistantProfile?.(assistant)}
          className="w-[34px] h-[34px] shrink-0 rounded-full overflow-hidden border border-[var(--border)] cursor-pointer hover:ring-2 hover:ring-[var(--border-hover)] transition-shadow"
        >
          <img
            src={avatarUrl}
            alt={displayName}
            className="w-full h-full object-cover"
          />
        </button>
      ) : (
        <button
          type="button"
          title={`View ${displayName} details`}
          onClick={() => assistant && onOpenAssistantProfile?.(assistant)}
          className="w-[34px] h-[34px] shrink-0 rounded-full border border-[var(--border)] bg-[var(--bg-elevated)] flex items-center justify-center text-[var(--text-muted)] cursor-pointer hover:ring-2 hover:ring-[var(--border-hover)] transition-shadow"
        >
          <Bot className="w-4 h-4" />
        </button>
      )}
      <div
        className={`group flex flex-col gap-1 min-w-0 ${
          isMine ? 'max-w-[85%] items-end' : isUser ? 'max-w-[85%] items-start' : 'w-full items-start'
        }`}
      >
        <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
          <span className="font-medium">{displayName}</span>
          {m.metadataJson?.resumeReason === 'background_process' && (
            <span className="text-[11px] text-[var(--text-muted)]">Resumed after background process completed</span>
          )}
          {isMobile && canOpenActions && onOpenMobileMenu && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openMobileSheet();
              }}
              aria-label="Message actions"
              title="Message actions"
              className="w-6 h-5 rounded flex items-center justify-center hover:bg-[var(--bg-hover)] text-[var(--text-muted)]"
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {isAssistant && thinking && !hideInlineTools && tools.length === 0 ? (
          <MessageThinking
            text={thinking}
            isStreaming={streaming}
            isFailed={failed}
            durationMs={thinkingDuration}
            startedAt={thinkingStarted}
          />
        ) : null}

        {/* Attached images sit outside the bubble (Antigravity style) so the
            text-only bubble can collapse without hiding the pictures. */}
        {!editing && parsed.images.length > 0 && (
          <div className={`flex flex-wrap gap-2 ${isUser ? 'justify-end' : 'justify-start'}`}>
            {parsed.images.map((img) => (
              <button
                key={`${img.src}::${img.alt}`}
                type="button"
                onClick={() => onOpenImage?.(img)}
                onContextMenu={
                  onImageContextMenu ? (event) => onImageContextMenu(event, img) : undefined
                }
                className="group relative rounded-xl overflow-hidden cursor-zoom-in transition-transform hover:scale-[1.01]"
                title={`Click to view ${img.alt}`}
              >
                <img
                  src={img.src}
                  alt={img.alt}
                  className="max-w-[260px] max-h-[220px] object-cover block"
                />
                {/\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(img.alt ?? '') && (
                  <span className="pointer-events-none absolute left-1.5 bottom-1.5 max-w-[220px] truncate rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-mono text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                    {img.alt}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}

        {!imageOnlyMessage && (
        <div
          onTouchStart={(e) => {
            if (!canOpenActions || !onOpenMobileMenu) return;
            const target = e.target as HTMLElement | null;
            if (target?.closest('a,button,input,textarea,select')) return;
            const t = e.touches[0];
            if (!t) return;
            clearHoldTimer();
            holdStartRef.current = { x: t.clientX, y: t.clientY };
            holdTimerRef.current = window.setTimeout(() => {
              holdTimerRef.current = null;
              openMobileSheet();
            }, 420);
          }}
          onTouchMove={(e) => {
            const start = holdStartRef.current;
            const t = e.touches[0];
            if (!start || !t) return;
            if (Math.abs(t.clientX - start.x) > 8 || Math.abs(t.clientY - start.y) > 8) {
              clearHoldTimer();
            }
          }}
          onTouchEnd={clearHoldTimer}
          onTouchCancel={clearHoldTimer}
          onContextMenu={(e) => {
            if (isMobile && canOpenActions && onOpenMobileMenu) {
              const target = e.target as HTMLElement | null;
              if (target?.closest('img,a,button')) return;
              e.preventDefault();
              openMobileSheet();
            }
          }}
          onClick={(e) => {
            // Antigravity behavior: once expanded the message stays open until
            // the view remounts (refresh or navigating away and back).
            if (!mineCollapsed) return;
            const target = e.target as HTMLElement | null;
            if (target?.closest('a,button,input,textarea,img')) return;
            // Do not expand while the user is selecting/copying text.
            if (window.getSelection()?.toString()) return;
            setMineExpanded(true);
          }}
          className={`vc-msg-text px-3 py-2 rounded-[6px] text-[13px] transition-shadow duration-300 max-w-full ${
            isMine
              ? 'bg-[var(--accent-soft)] rounded-tr-sm'
              : isUser
                ? 'bg-[var(--bg-subtle)] border border-[var(--border)] rounded-tl-sm'
                : 'w-full bg-transparent rounded-tl-sm'
          } ${failed ? 'border border-red-500/40' : ''} ${mineCollapsed ? 'cursor-pointer' : ''}`}
          style={
            highlighted
              ? { boxShadow: '0 0 0 2px var(--accent), 0 0 0 4px var(--accent-soft)' }
              : undefined
          }
        >
          {forwarded && !isDeleted ? (
            <div
              title={
                forwarded.fromThreadTitle ? `Forwarded from ${forwarded.fromThreadTitle}` : 'Forwarded'
              }
              className="mb-1.5 flex w-full items-start gap-1.5 rounded-[4px] border-l-2 px-2 py-1 text-left text-[11px]"
              style={{ borderColor: 'var(--text-muted)', background: 'var(--bg-hover)', color: 'var(--text-muted)' }}
            >
              <Forward className="w-3 h-3 shrink-0 mt-[1px]" />
              <span className="min-w-0">
                <span className="font-medium italic">
                  {forwardCount > 1 ? 'Forwarded many times' : 'Forwarded'}
                </span>
                {forwardCount <= 1 && forwarded.senderName ? (
                  <span className="ml-1">from {forwarded.senderName}</span>
                ) : null}
                {forwarded.excerpt ? (
                  <span className="mt-0.5 block truncate">{forwarded.excerpt}</span>
                ) : null}
              </span>
            </div>
          ) : null}
          {m.replyToId && quotedMessage ? (
            <button
              type="button"
              onClick={() => onJumpToMessage(quotedMessage.id)}
              title="Go to the replied message"
              className="mb-1.5 flex w-full max-w-full items-start gap-1.5 rounded-[4px] border-l-2 px-2 py-1 text-left text-[11px] cursor-pointer"
              style={{ borderColor: 'var(--accent)', background: 'var(--accent-soft)' }}
            >
              <CornerUpLeft className="w-3 h-3 shrink-0 mt-[1px]" style={{ color: 'var(--accent)' }} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium" style={{ color: 'var(--accent)' }}>
                  {quotedMessage.senderType === 'user' ? 'You' : quotedMessage.senderName || 'Message'}
                </span>
                <span className="block truncate" style={{ color: 'var(--text-muted)' }}>
                  {(quotedMessage.content ?? '').replace(/\s+/g, ' ').trim() || 'Attachment'}
                </span>
              </span>
            </button>
          ) : null}
          {isAssistant && !isDeleted && tools.length > 0 && !hideInlineTools ? (
            <div className="mb-1.5">
              <ToolCallsGroup
                toolCalls={tools}
                groupId={m.id}
                live={streaming}
                thought={thinking}
                thoughtStreaming={streaming && tools.length === 0}
                thoughtDurationMs={thinkingDuration}
                thoughtStartedAt={thinkingStarted}
                openChange={(path, patch, id) => onOpenChange(path, patch, m.id + ':' + id)}
              />
            </div>
          ) : null}
          {isAssistant && !isDeleted && tools.some(isImageGenRunning) ? (
            <div className="mb-1.5 space-y-2">
              {tools
                .filter(isImageGenRunning)
                .map((t) => (
                  <ImageGenCard key={t.id} tool={t} />
                ))}
            </div>
          ) : null}
          {isAssistant && !isDeleted && !hideInlineTools && tools.some((t) => t.name === 'vcore_render') ? (
            <div className="mb-1.5 space-y-2">
              {tools
                .filter((t) => t.name === 'vcore_render')
                .map((t) => {
                  const data = extractRenderCardData(t);
                  if (!data) return null;
                  return (
                    <RenderPageCard
                      key={t.id}
                      threadId={threadId}
                      rawBase={rawBase}
                      title={data.title}
                      html={data.html}
                      statusBadge={data.statusBadge}
                      submittedText={data.submittedText}
                      onSendMessage={plain ? undefined : onSendRenderMessage}
                    />
                  );
                })}
            </div>
          ) : null}
          {isAssistant && !isDeleted && tools.some((t) => t.name === 'mcp_suggest' || t.name === 'mcp_install') ? (
            <div className="mb-1.5 space-y-1.5">
              {tools
                .filter((t) => t.name === 'mcp_suggest' || t.name === 'mcp_install')
                .map((t) => {
                  const rawArgs = (t.args ?? t.arguments ?? {}) as Record<string, unknown>;
                  const slug = String(rawArgs.slug ?? rawArgs.package ?? rawArgs.command ?? '');
                  const name = String(rawArgs.name ?? slug);
                  const description = typeof rawArgs.description === 'string' ? rawArgs.description : undefined;
                  if (!slug) return null;
                  return <McpSuggestCard key={t.id} slug={slug} name={name} description={description} />;
                })}
            </div>
          ) : null}
          {isDeleted ? (
            <span className="inline-flex items-center gap-1.5 text-[var(--text-muted)] italic">
              <Ban className="w-3.5 h-3.5 shrink-0" />
              This message was deleted.
            </span>
          ) : editing ? (
            <div className="flex flex-col gap-1.5 min-w-[220px]">
              <textarea
                ref={editRef}
                value={editDraft}
                onChange={(e) => setEditDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    cancelEdit();
                  }
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void submitEdit();
                  }
                }}
                rows={Math.min(8, Math.max(1, editDraft.split('\n').length))}
                className="w-full resize-none rounded-[4px] bg-transparent border px-2 py-1.5 text-[13px] leading-[1.5] outline-none"
                style={{ borderColor: 'var(--accent)', color: 'var(--text)' }}
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void submitEdit()}
                  disabled={editSaving || !editDraft.trim()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-[4px] border-0 text-[11px] font-medium hover:opacity-90 disabled:opacity-40 cursor-pointer"
                  style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                >
                  {editSaving ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                  Save
                </button>
                <button
                  type="button"
                  onClick={cancelEdit}
                  disabled={editSaving}
                  className="px-2 py-1 rounded-[4px] bg-transparent border text-[11px] disabled:opacity-40 cursor-pointer"
                  style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                >
                  Cancel
                </button>
                <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  Enter to save, Esc to cancel
                </span>
              </div>
            </div>
          ) : displayContent ? (
            <div className="space-y-2">
              {fileTeam && mineAssets.map((a) => <TeamFile key={a.id} team={fileTeam} {...a} />)}
              {parsed.files.length > 0 && (
                <div className={`flex flex-wrap gap-1.5 ${isUser ? 'justify-end' : 'justify-start'}`}>
                  {parsed.files.map((f) => (
                    <button
                      key={`${f.path ?? ''}::${f.label}`}
                      type="button"
                      disabled={!f.path || !onOpenFile}
                      onClick={() => f.path && onOpenFile?.(f.path)}
                      {...(f.path && onFileContextMenu
                        ? {
                            onContextMenu: (event: ReactMouseEvent<HTMLElement>) => {
                              event.preventDefault();
                              event.stopPropagation();
                              onFileContextMenu(event, f.path as string);
                            },
                          }
                        : {})}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-mono disabled:cursor-default hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text-muted)' }}
                      title={f.path || f.label}
                    >
                      <FileText size={12} className="shrink-0" />
                      <span className="truncate max-w-[220px]">{f.label}</span>
                    </button>
                  ))}
                </div>
              )}
              {parsed.text && (
                <div
                  ref={mineBodyRef}
                  className={`min-w-0 ${paced.ink && content.length > 100 ? 'vcore-stream-ink' : ''}`}
                  style={
                    mineCollapsed
                      ? {
                          display: '-webkit-box',
                          WebkitLineClamp: MINE_COLLAPSE_LINES,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                          // Fade the clamped text out instead of a text button.
                          WebkitMaskImage: 'linear-gradient(to bottom, #000 78%, rgba(0,0,0,0.25) 100%)',
                          maskImage: 'linear-gradient(to bottom, #000 78%, rgba(0,0,0,0.25) 100%)',
                        }
                      : undefined
                  }
                >
                  <Markdown
                    content={parsed.text}
                    mentions={mentionNames}
                    channels={channelNames}
                    onOpenChannel={onOpenChannelByName}
                    onOpenFile={onOpenFile}
                    onFileContextMenu={onFileContextMenu}
                    onOpenImage={onOpenImage}
                    onImageContextMenu={onImageContextMenu}
                    rawBase={rawBase}
                  />
                </div>
              )}
            </div>
          ) : null}
        </div>
        )}

        {!isMobile && !streaming && !selectMode && (content || tools.length > 0 || forwarded || isDeleted) ? (
          <div className={`flex items-center gap-1 mt-1 ${isMine ? 'flex-row-reverse' : ''}`}>
            {!plain && !isDeleted && (
              <button
                type="button"
                onClick={() => onToggleSelect(m)}
                title="Select"
                aria-label="Select message"
                className={actionBtn}
              >
                <SquareCheck className="w-3.5 h-3.5" />
              </button>
            )}
            {!isDeleted && (
              <button
                type="button"
                onClick={handleCopy}
                title="Copy"
                className={actionBtn}
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            )}
            {!plain && !isDeleted && (
              <button
                type="button"
                onClick={() => onReply(m)}
                title="Reply"
                aria-label="Reply"
                className={actionBtn}
              >
                <CornerUpLeft className="w-3.5 h-3.5" />
              </button>
            )}
            {!plain && !isDeleted && (
              <button
                type="button"
                onClick={() => onForward([m])}
                title="Forward"
                aria-label="Forward"
                className={actionBtn}
              >
                <Forward className="w-3.5 h-3.5" />
              </button>
            )}
            {!plain && !isDeleted && isMine && onUndo && !isDirect && !isSpace ? (
              <button
                type="button"
                onClick={() => onUndo(m.id)}
                title="Undo this message"
                aria-label="Undo this message"
                className={actionBtn}
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            ) : null}
            {!plain && !isDeleted && (isUser || isAssistant) && onFork && !isDirect && !isSpace ? (
              <button
                type="button"
                onClick={() => onFork(m.id)}
                title="Fork chat here"
                aria-label="Fork chat here"
                className={actionBtn}
              >
                <GitFork className="w-3.5 h-3.5" />
              </button>
            ) : null}
            {canEdit ? (
              <button
                type="button"
                onClick={() => {
                  setEditDraft(m.content ?? '');
                  setEditing(true);
                }}
                title="Edit message"
                aria-label="Edit message"
                className={actionBtn}
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
            ) : null}
            {canDelete ? (
              <button
                type="button"
                onClick={() => onDelete?.(m)}
                title="Delete message"
                aria-label="Delete message"
                className="p-1 rounded-[4px] bg-transparent border-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity text-[var(--text-muted)] hover:text-red-500 hover:bg-red-500/10"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            ) : null}
            {!isUser && !isDeleted && meta?.model ? (
              <span
                title={meta.provider ? `${meta.provider} backend` : 'AI backend'}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border border-[var(--border)] bg-[var(--bg-elevated)] text-[10px] font-medium text-[var(--text-muted)] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity select-none"
              >
                <Bot className="w-2.5 h-2.5" />
                <span className="max-w-[140px] truncate">{meta.model}</span>
              </span>
            ) : null}
            {m.editedAt && !isDeleted ? (
              <span
                className="text-[10px] text-[var(--text-muted)] select-none"
                title={`Edited ${fmtHoverTime(m.editedAt)}`}
              >
                Edited
              </span>
            ) : null}
            <span className="text-[11px] text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity select-none">
              {fmtHoverTime(m.createdAt)}
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}, (prev, next) =>
  prev.m === next.m &&
  prev.liveTools === next.liveTools &&
  prev.highlighted === next.highlighted &&
  prev.selectMode === next.selectMode &&
  prev.selected === next.selected &&
  prev.canSelect === next.canSelect &&
  prev.quotedMessage === next.quotedMessage &&
  prev.rawBase === next.rawBase &&
  prev.threadId === next.threadId &&
  prev.assistants === next.assistants &&
  prev.currentUser === next.currentUser &&
  prev.isDirect === next.isDirect &&
  prev.isSpace === next.isSpace &&
  prev.plain === next.plain &&
  prev.assetTeam === next.assetTeam &&
  prev.peerUser === next.peerUser &&
  prev.users === next.users &&
  prev.isMobile === next.isMobile &&
  Boolean(prev.onEdit) === Boolean(next.onEdit) &&
  Boolean(prev.onDelete) === Boolean(next.onDelete)
);

export function ChatStage(props: Props) {
  const isMobile = useIsMobile();
  const [prefs] = usePreferences();
  const [mobileActionMenu, setMobileActionMenu] = useState<{
    m: MessageDto;
    displayName: string;
    isMine: boolean;
    canEdit: boolean;
    canDelete: boolean;
    startEdit: () => void;
  } | null>(null);
  const closeMobileActionMenu = useCallback(() => setMobileActionMenu(null), []);
  const mobileActionBackdrop = useBackdropDismiss(closeMobileActionMenu);
  useEffect(() => {
    if (!mobileActionMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMobileActionMenu();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileActionMenu, closeMobileActionMenu]);
  /** DMs and My Space rooms have no AI: hide model/assistant/exec/permission
   *  pickers, slash AI commands, mention menu and the context meter. */
  const noAi = Boolean(props.isDirect || props.isSpace);
  const [assistantPickerOpen, setAssistantPickerOpen] = useState(false);
  const closeAssistantPicker = useCallback(() => setAssistantPickerOpen(false), []);
  const assistantPickerBackdrop = useBackdropDismiss(closeAssistantPicker);
  const [assistantPickerTab, setAssistantPickerTab] = useState<'assistants' | 'capabilities'>('assistants');
  const [assistantPickerSection, setAssistantPickerSection] = useState<'skills' | 'mcp' | 'tools'>('skills');
  const [assistantFilter, setAssistantFilter] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const historyThread = props.indexedHistory && !props.compact && !props.plain ? props.threadId : null;
  const [anchorState, setAnchorState] = useState<{thread:string; items:import('../lib/api').HistoryAnchor[]}>();
  const [slice, setSlice] = useState<(import('../lib/api').HistorySlice & {thread:string; target:string; jumpNonce:number})>();
  const browsing = slice && slice.thread === historyThread ? slice : undefined;
  const anchorIndex = historyThread && anchorState?.thread === historyThread ? anchorState.items : undefined;
  const jumpSerial = useRef(0);
  const sliceExtendingRef = useRef<'earlier' | 'newer' | null>(null);
  const jumpScrollUntilRef = useRef(0);
  const jumpSettleTimerRef = useRef<number | null>(null);
  const jumpConvergeTokenRef = useRef(0);
  const pendingLiveJumpRef = useRef<{ id: string; align: 'start' | 'center' } | null>(null);
  const [jumpError, setJumpError] = useState(false);
  const [jumpPending, setJumpPending] = useState(false);
  useLayoutEffect(() => {
    jumpSerial.current++;
  }, [historyThread]);
  const [previousHistoryThread, setPreviousHistoryThread] = useState(historyThread);
  if (previousHistoryThread !== historyThread) {
    setPreviousHistoryThread(historyThread);
    setSlice(undefined);
    setAnchorState(undefined);
    setJumpError(false);
    setJumpPending(false);
  }
  // Refresh on committed changes, not on every streamed token.
  const historyVersion = useMemo(() => props.messages.map(m =>
    [m.id,m.status,m.editedAt,m.deletedAt].join(':')).join('|'), [props.messages]);
  useEffect(() => {
    if (!historyThread) return;
    let stale = false;
    const timer = window.setTimeout(() => {
      void vcoreApi.anchors(historyThread).then(items => {
        if (!stale) setAnchorState({thread:historyThread, items});
      }).catch(() => { if (!stale) setAnchorState(undefined); });
    }, 120);
    return () => { stale = true; window.clearTimeout(timer); };
  }, [historyThread, historyVersion]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const feedContentRef = useRef<HTMLDivElement>(null);
  const scrollCacheKey = `${props.threadId ?? '__draft__'}|${props.compact ? 'c' : 'f'}`;
  const pinnedRef = useRef(chatScrollCache.get(scrollCacheKey)?.pinned ?? true);
  const [colWidth, setColWidth] = useState(0);
  const [showJump, setShowJump] = useState(false);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [forwardTargets, setForwardTargets] = useState<MessageDto[]>([]);
  const [undoConfirmId, setUndoConfirmId] = useState<string | null>(null);
  const [forkConfirmId, setForkConfirmId] = useState<string | null>(null);
  const [deleteTargets, setDeleteTargets] = useState<MessageDto[]>([]);
  const [profileModalUser, setProfileModalUser] = useState<UserDto | null>(null);
  const [profileModalAssistant, setProfileModalAssistant] = useState<AssistantDto | null>(null);
  const [lightboxImage, setLightboxImage] = useState<LightboxImage | null>(null);
  const [imageMenu, setImageMenu] = useState<ImageMenuState | null>(null);
  const composerOverlayRef = useRef<HTMLDivElement>(null);
  const attachmentScopeKey = props.threadId
    ? `thread:${props.threadId}`
    : props.assetTeam
      ? `room:${props.assetTeam}`
      : 'draft:new';
  const [, setAttachmentVersion] = useState(0);
  useEffect(() => {
    const onStoreChange = () => setAttachmentVersion((v) => v + 1);
    draftAttachmentsListeners.add(onStoreChange);
    return () => {
      draftAttachmentsListeners.delete(onStoreChange);
    };
  }, []);
  const attachments = getDraftAttachments(attachmentScopeKey);
  const setAttachments = useCallback(
    (updater: DraftAttachment[] | ((prev: DraftAttachment[]) => DraftAttachment[])) => {
      updateDraftAttachments(attachmentScopeKey, updater);
    },
    [attachmentScopeKey],
  );
  const [uploadError,showUploadError]=useState('');
  const [uploadingAttach, setUploadingAttach] = useState(false);
  const [dragOverComposer, setDragOverComposer] = useState(false);
  const attachInputRef = useRef<HTMLInputElement>(null);
  const [rawBase, setRawBase] = useKeyedState<string | null>(props.threadId, null);
  const [caretPos, setCaretPos] = useState(0);
  const [composerFocused, setComposerFocused] = useState(false);
  const [slashDismissedFor, setSlashDismissedFor] = useState<string | null>(null);
  const [dismissedMentionToken, setDismissedMentionToken] = useState<string | null>(null);
  const [dismissedFileToken, setDismissedFileToken] = useState<string | null>(null);
  const [dismissedChannelToken, setDismissedChannelToken] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [modelPickerOpenSignal, setModelPickerOpenSignal] = useState(0);
  const [modelSwitchSelection, setModelSwitchSelection] = useState<string | null>(null);
  const prevModelSwitchThreadRef = useRef(props.threadId);
  if (prevModelSwitchThreadRef.current !== props.threadId) {
    prevModelSwitchThreadRef.current = props.threadId;
    if (modelSwitchSelection !== null) setModelSwitchSelection(null);
  }
  const handleModelSwitchSelect = useCallback<ModelPickerProps['onSelectProviderId']>(
    (provider, level) => {
      const { onSelectProviderId } = props;
      setModelSwitchSelection(provider.id);
      onSelectProviderId(provider, level);
    },
    [props],
  );
  const modelSwitchNotice = useMemo(() => {
    if (props.plain || props.isDirect || props.isStreaming || !props.messages.length) return null;
    const selected = props.providers.find((p) => p.id === props.selectedProviderId);
    if (!selected) return null;
    // Only a provider pick made in THIS ChatStage mount counts as a switch.
    // A thread switch restores the thread's saved provider into the global
    // selection (App) while this stage still renders the previous thread's
    // messages for a frame, and the stage is never remounted between threads -
    // comparing the restored selection against the previous thread's last
    // assistant row flashed "Switched to ..." on every such switch. Arming
    // only from the picker (which calls back into this stage) keeps the
    // notice a genuine in-thread switch signal.
    if (modelSwitchSelection === null || modelSwitchSelection !== selected.id) return null;
    let lastAssistant: MessageDto | undefined;
    for (let i = props.messages.length - 1; i >= 0; i -= 1) {
      const m = props.messages[i];
      if (m.senderType === 'assistant' && !m.deletedAt && (m.metadataJson?.model || m.metadataJson?.provider)) {
        lastAssistant = m;
        break;
      }
    }
    if (!lastAssistant) return null;
    const prevModel = (lastAssistant.metadataJson?.model || '').trim();
    const prevProvider = (lastAssistant.metadataJson?.provider || '').trim();
    const modelChanged = Boolean(prevModel && selected.modelId && prevModel !== selected.modelId);
    const providerChanged = Boolean(prevProvider && selected.providerType && prevProvider !== selected.providerType);
    if (!modelChanged && !providerChanged) return null;
    const label = selected.modelDisplayName || selected.name || selected.modelId;
    const providerLabel = providerTypeLabel(selected.providerType);
    const isLong = providerChanged || props.messages.length >= 8;
    return { label, providerLabel, providerChanged, isLong };
  }, [
    props.plain,
    props.isDirect,
    props.isStreaming,
    props.messages,
    props.providers,
    props.selectedProviderId,
    props.threadId,
    modelSwitchSelection,
  ]);
  const modelSwitchDividerByMsgId = useMemo(() => {
    const map = new Map<string, string>();
    if (props.plain || props.isDirect) return map;
    const labelByModel = new Map<string, string>();
    for (const p of props.providers) {
      if (p.modelId) labelByModel.set(p.modelId, p.modelDisplayName || p.name || p.modelId);
    }
    let prevModel = '';
    let prevProvider = '';
    for (const m of props.messages) {
      if (m.senderType !== 'assistant' || m.deletedAt) continue;
      const model = (m.metadataJson?.model || '').trim();
      const provider = (m.metadataJson?.provider || '').trim();
      if (!model && !provider) continue;
      if ((prevModel && model && model !== prevModel) || (prevProvider && provider && provider !== prevProvider)) {
        const display = labelByModel.get(model) || model || providerTypeLabel(provider);
        map.set(m.id, `Switched to ${display}`);
      }
      if (model) prevModel = model;
      if (provider) prevProvider = provider;
    }
    return map;
  }, [props.plain, props.isDirect, props.messages, props.providers]);
  const [recordingAudio, setRecordingAudio] = useState(false);
  const [voiceModeOpen, setVoiceModeOpen] = useState(false);
  useRealtimeWork(recordingAudio || voiceModeOpen);
  const [voiceCapabilities, setVoiceCapabilities] = useState<VoiceCapabilitiesDto | null>(null);

  const refreshVoiceCapabilities = useCallback(() => {
    vcoreApi
      .getVoiceCapabilities()
      .then((caps) => setVoiceCapabilities(caps))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (recordingAudio || voiceModeOpen) {
      refreshVoiceCapabilities();
    }
  }, [recordingAudio, voiceModeOpen, props.providers.length, refreshVoiceCapabilities]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const map = readShortcuts();
      if (matchesShortcut(e, map.recordAudio)) {
        if (voiceModeOpen) return;
        e.preventDefault();
        setRecordingAudio((v) => !v);
        return;
      }
      if (!noAi && !props.plain && matchesShortcut(e, map.voiceMode)) {
        e.preventDefault();
        setRecordingAudio(false);
        setVoiceModeOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [voiceModeOpen, noAi, props.plain]);

  // Fetch preview token once per thread so plain markdown media & download links
  // with relative workspace paths (e.g. media/sample-video.mp4) resolve automatically.
  useEffect(() => {
    if (!props.threadId) return;
    let active = true;
    vcoreApi
      .getPreviewToken(props.threadId)
      .then((res) => {
        if (active && res?.token) {
          setRawBase(`${getApiBase()}/api/ai-cowork/fm/raw/${res.token}`);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [props.threadId, setRawBase]);

  // Prompt history (ArrowUp / ArrowDown) & per-thread draft persistence
  const draftKey = props.plain ? 'vcore.draft:room-feed' : `vcore.draft:${props.threadId || 'new'}`;
  const lastDraftKeyRef = useRef<string>(draftKey);
  const historyIdxRef = useRef<number>(-1);
  const historyDraftRef = useRef<string>('');

  const sentPrompts = useMemo(
    () =>
      props.messages
        .filter((m) => m.senderType === 'user' && (m.content ?? '').trim().length > 0)
        .map((m) => (m.content ?? '').trim()),
    [props.messages],
  );

  // Restore draft when switching threads / returning from menus
  useEffect(() => {
    historyIdxRef.current = -1;
    if (lastDraftKeyRef.current !== draftKey) {
      lastDraftKeyRef.current = draftKey;
      try {
        const saved = window.localStorage.getItem(draftKey);
        props.onComposerTextChange(saved ?? '');
      } catch {
        props.onComposerTextChange('');
      }
    } else if (!props.composerText) {
      try {
        const saved = window.localStorage.getItem(draftKey);
        if (saved) props.onComposerTextChange(saved);
      } catch {
        // ignore
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);

  // Persist draft as user types
  useEffect(() => {
    try {
      if (props.composerText) {
        window.localStorage.setItem(draftKey, props.composerText);
      } else {
        window.localStorage.removeItem(draftKey);
      }
    } catch {
      // ignore
    }
  }, [draftKey, props.composerText]);

  // Restore inline data-URI image markdown (e.g. after Undo) back into thumbnail chips
  // so raw base64 never floods the composer textarea.
  useEffect(() => {
    const text = props.composerText;
    if (!text || !text.includes('data:image/')) return;
    const re = /!\[([^\]]*)\]\((data:image\/([^;]+);base64,[^)]+)\)/g;
    const extracted: Array<{ id: string; file: File; previewUrl: string }> = [];
    const cleaned = text.replace(re, (_m, alt: string, dataUrl: string, mimeSub: string) => {
      try {
        const parts = dataUrl.split(',');
        const bin = atob(parts[1] || '');
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const mime = `image/${mimeSub || 'png'}`;
        const name = (alt || `image.${mimeSub || 'png'}`).trim();
        const file = new File([bytes], name, { type: mime });
        extracted.push({ id: `restored-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, file, previewUrl: dataUrl });
        return '';
      } catch {
        return _m;
      }
    });
    if (extracted.length > 0) {
      const nextText = cleaned.replace(/\n{3,}/g, '\n\n').trim();
      const timer = window.setTimeout(() => {
        setAttachments((prev) => [...prev, ...extracted]);
        props.onComposerTextChange(nextText);
      }, 0);
      return () => window.clearTimeout(timer);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.composerText]);

  // Auto-resize composer textarea cleanly
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(200, Math.max(48, el.scrollHeight))}px`;
  }, [props.composerText]);

  const addFilesToComposer = (files: FileList | File[]) => {
    // The plain room feed has no thread of its own: attachments only exist when
    // the app bridge hands it a room asset uploader (web RoomChatPanel parity).
    if (props.plain && !props.uploadAttachment) return;
    const arr = Array.from(files);
    if (!arr.length) return;
    setAttachments((prev) => [
      ...prev,
      ...arr.map((file) => ({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined,
      })),
    ]);
  };

  const removeAttachment = (id: string) => {
    const hit = attachments.find((a) => a.id === id);
    if (hit) {
      if (hit.previewUrl) URL.revokeObjectURL(hit.previewUrl);
      if (hit.file.type.startsWith('image/')) {
        const next = removeComposerToken(props.composerText, hit.file.name);
        if (next !== props.composerText) props.onComposerTextChange(next);
      }
    }
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  };

  const stageThreadId = props.threadId;
  const stageWorkspaceLocal = props.workspaceLocal;
  const openImageInLightbox = useCallback(
    (img: LightboxImage) =>
      setLightboxImage({
        ...img,
        threadId: img.threadId ?? stageThreadId ?? null,
        canReveal: Boolean(stageWorkspaceLocal && img.path),
      }),
    // oxlint-disable-next-line react/preserve-manual-memoization -- explicit prop fields avoid recreating callback on unrelated ChatStage prop updates
    [stageThreadId, stageWorkspaceLocal],
  );

  const openImageMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>, img: LightboxImage) => {
      event.preventDefault();
      event.stopPropagation();
      setImageMenu({
        x: event.clientX,
        y: event.clientY,
        image: {
          ...img,
          threadId: img.threadId ?? stageThreadId ?? null,
          canReveal: Boolean(stageWorkspaceLocal && img.path),
        },
      });
    },
    // oxlint-disable-next-line react/preserve-manual-memoization -- explicit prop fields avoid recreating callback on unrelated ChatStage prop updates
    [stageThreadId, stageWorkspaceLocal],
  );

  const handleComposerPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (props.plain && !props.uploadAttachment) return; // text only: let the browser paste the plain text
    const items = e.clipboardData?.items;
    if (!items) return;
    const incoming: Array<{ file: File; type: string }> = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind !== 'file') continue;
      const f = item.getAsFile();
      if (!f) continue;
      incoming.push({ file: f, type: f.type || item.type || '' });
    }
    if (incoming.length === 0) return;
    const taken = new Set(attachments.map((a) => a.file.name.toLowerCase()));
    let nextNum = nextPastedImageNumber([
      props.composerText,
      ...attachments.map((a) => a.file.name),
      ...props.messages.map((m) => m.content ?? ''),
    ]);
    const prepared = incoming.map(({ file, type }, i) => {
      const mime = type || file.type || 'application/octet-stream';
      if (!mime.startsWith('image/')) {
        const name = file.name || `file-${Date.now()}-${i}`;
        return new File([file], name, { type: mime });
      }
      // Clipboard images get the OpenCode-style `pasted-image-N.<ext>` name so
      // the inline composer badge, the prompt reference and the uploaded file
      // all agree on which image is which.
      let name = '';
      do {
        name = `pasted-image-${nextNum++}.${pastedImageExt(mime)}`;
      } while (taken.has(name.toLowerCase()));
      taken.add(name.toLowerCase());
      return new File([file], name, { type: mime });
    });
    const images = prepared.filter((f) => f.type.startsWith('image/'));
    addFilesToComposer(prepared);
    if (images.length > 0) {
      const el = composerRef.current;
      const start = el?.selectionStart ?? props.composerText.length;
      const end = el?.selectionEnd ?? start;
      const { next, caret } = insertComposerTokens(
        props.composerText,
        start,
        end,
        images.map((f) => `@${f.name}`),
      );
      props.onComposerTextChange(next);
      setCaretPos(caret);
      window.requestAnimationFrame(() => {
        const node = composerRef.current;
        if (node) {
          node.focus();
          node.setSelectionRange(caret, caret);
        }
      });
    }
    e.preventDefault();
  };

  // Inline badge overlay for `@pasted-image-N.png` / `@<attached image>` tokens.
  // It mirrors the textarea text exactly (same font/leading/width); the token
  // gets a pill look without changing glyph width, so the caret stays aligned.
  const composerImageTokenRe = useMemo(() => {
    const names = new Set<string>();
    for (const a of attachments) if (a.file.type.startsWith('image/')) names.add(a.file.name);
    for (const m of props.messages) {
      const hits = (m.content ?? '').match(/@[A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|gif|webp|bmp|svg|avif)/gi);
      if (hits) for (const h of hits) names.add(h.slice(1));
    }
    const alts = escapedNames(names);
    return new RegExp(
      `@(?:pasted-image-\\d+\\.[a-z0-9]+${alts.length ? `|${alts.join('|')}` : ''})`,
      'gi',
    );
  }, [attachments, props.messages]);

  const composerOverlay = useMemo(() => {
    const text = props.composerText || '';
    const sources: string[] = [
      `(?<slash>(?:^|\\n)\\/[a-z][a-z0-9_-]{1,40}(?=$|[\\s,;!?()[\\]{}]))`,
      `(?<file>(?:^|\\s)!(?:\\\\.|[^\\\\\\s])+)(?=$|[\\s,;!?()[\\]{}])`,
      `(?<image>${composerImageTokenRe.source})`,
    ];
    const allowMentionBadges = !props.isSpace && !(props.compact && !props.isTeam && !props.plain);
    if (allowMentionBadges) {
      const names = new Set<string>();
      if (props.plain && props.roomMentions) {
        for (const m of props.roomMentions) {
          if (m.name?.trim()) {
            names.add(m.name.trim());
            const san = sanitizeMentionName(m.name);
            if (san) names.add(san);
          }
          if (m.code?.trim()) names.add(m.code.trim());
        }
      } else {
        for (const a of props.assistants) {
          if (a.name?.trim()) {
            names.add(a.name.trim());
            const san = sanitizeMentionName(a.name);
            if (san) names.add(san);
          }
          if (a.code?.trim()) names.add(a.code.trim());
        }
        if (props.teamInfo) {
          if (props.teamInfo.hostName?.trim()) names.add(props.teamInfo.hostName.trim());
          for (const m of props.teamInfo.members ?? []) {
            if (m.name?.trim()) names.add(m.name.trim());
          }
          for (const v of Object.values(props.teamInfo.slotNames ?? {})) {
            if (v?.trim()) names.add(v.trim());
          }
        }
      }
      const sorted = escapedNames(names);
      if (sorted.length > 0) {
        sources.push(`(?<mention>@(?:${sorted.join('|')})(?![\\w-]))`);
      }
    }
    if (props.channels && props.channels.length > 0) {
      const chNames = escapedNames(
        new Set(props.channels.flatMap((c) => [sanitizeMentionName(c.name), c.name.trim()])),
      );
      if (chNames.length > 0) {
        sources.push(`(?<channel>#(?:${chNames.join('|')})(?![\\w-]))`);
      }
    }
    const re = new RegExp(sources.join('|'), 'gi');
    type OverlayKind = 'text' | 'slash' | 'file' | 'channel' | 'mention';
    const parts: Array<{ text: string; kind: OverlayKind }> = [];
    let last = 0;
    let active = false;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      let matchStart = m.index;
      let matchText = m[0];
      let kind: OverlayKind = 'mention';
      if (m.groups?.slash) {
        kind = 'slash';
        if (matchText.startsWith('\n')) {
          matchStart += 1;
          matchText = matchText.slice(1);
        }
      } else if (m.groups?.file) {
        // Only highlight `!` when it looks like a file/path token (not plain exclamation like `!` or `!important`)
        const leadingWs = matchText.match(/^\s+/)?.[0] ?? '';
        const tok = matchText.slice(leadingWs.length);
        const body = tok.slice(1);
        const looksLikeRef =
          body.length > 0 &&
          !'=!<>['.includes(body[0]) &&
          (body.includes('.') || body.includes('/') || /^(dockerfile|makefile|readme|license|\.env|\.gitignore)$/i.test(body));
        if (!looksLikeRef) {
          continue;
        }
        kind = 'file';
        matchStart += leadingWs.length;
        matchText = tok;
      } else if (m.groups?.channel) {
        kind = 'channel';
      } else {
        kind = 'mention';
      }
      if (matchStart > last) parts.push({ text: text.slice(last, matchStart), kind: 'text' });
      parts.push({ text: matchText, kind });
      active = true;
      last = matchStart + matchText.length;
      if (m[0].length === 0) re.lastIndex += 1;
    }
    if (last < text.length) parts.push({ text: text.slice(last), kind: 'text' });
    return { active, parts };
  }, [
    props.composerText,
    composerImageTokenRe,
    props.compact,
    props.isTeam,
    props.isSpace,
    props.plain,
    props.roomMentions,
    props.assistants,
    props.teamInfo,
    props.channels,
  ]);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  // Background-process result cards default collapsed; ids here are expanded.
  const [bgExpanded, setBgExpanded] = useState<Set<string>>(() => new Set());
  const highlightTimerRef = useRef<number | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);

  const currentAssistant =
    props.assistants.find((a) => a.code === props.selectedAssistant) || props.assistants[0];
  const currentProvider =
    props.providers.find((p) => p.id === props.selectedProviderId) ||
    props.providers.find((p) => p.isDefault) ||
    props.providers[0];
  const contextLimit =
    currentProvider?.effectiveContextWindow ?? currentProvider?.contextWindow ?? 0;
  const filteredAssistants = props.assistants.filter(
    (a) =>
      !assistantFilter.trim() ||
      a.name.toLowerCase().includes(assistantFilter.toLowerCase()) ||
      a.code.toLowerCase().includes(assistantFilter.toLowerCase())
  );

  const channelNames = useMemo(
    () =>
      Array.from(
        new Set(
          (props.channels ?? [])
            .flatMap((c) => [sanitizeMentionName(c.name), c.name.trim()])
            .filter(Boolean),
        ),
      ),
    [props.channels],
  );
  const { onOpenChannel: chatOnOpenChannel, channels: chatChannels } = props;
  const openChannelByName = useCallback(
    (name: string) => {
      if (!chatOnOpenChannel || !chatChannels?.length) return;
      const needle = name.trim().toLowerCase();
      const found = chatChannels.find(
        (c) => sanitizeMentionName(c.name).toLowerCase() === needle || c.name.trim().toLowerCase() === needle,
      );
      if (found) chatOnOpenChannel(found);
    },
    [chatOnOpenChannel, chatChannels],
  );

  const mentionNames = useMemo(() => {
    const names = new Set<string>();
    for (const a of props.assistants) {
      if (a.name) {
        names.add(a.name);
        const san = sanitizeMentionName(a.name);
        if (san) names.add(san);
      }
      if (a.code) names.add(a.code);
    }
    if (props.currentUser?.displayName) {
      names.add(props.currentUser.displayName);
      const san = sanitizeMentionName(props.currentUser.displayName);
      if (san) names.add(san);
    }
    if (props.currentUser?.username) names.add(props.currentUser.username);
    // The room "chat to everyone" feed knows its seated assistants and members
    // through `roomMentions`; the bubble's mention badge reads the same list so
    // `@Name` renders as a badge, not plain text.
    for (const m of props.roomMentions ?? []) {
      if (m.name) {
        names.add(m.name);
        const san = sanitizeMentionName(m.name);
        if (san) names.add(san);
      }
      if (m.code) names.add(m.code);
    }
    // Team channel: the roster slot names (`VCORE AI (1)`), the owner and the
    // members are mentionable too (composer menu parity).
    if (props.isTeam && props.teamInfo) {
      for (const n of Object.values(props.teamInfo.slotNames ?? {})) if (n) names.add(n);
      if (props.teamInfo.hostName) names.add(props.teamInfo.hostName);
      for (const m of props.teamInfo.members ?? []) if (m.name) names.add(m.name);
      if (props.teamInfo.leader) names.add('leader');
      for (const slot of buildTeamMemberSlots(
        props.assistants,
        props.teamInfo.assistants ?? [],
        props.teamInfo.leader ?? null,
        props.teamInfo.leaderSlot,
        props.teamInfo.slotNames,
      )) {
        if (slot.displayName) names.add(slot.displayName);
      }
    }
    // Pasted image references (`@pasted-image-1.png`) are highlighted like
    // mentions in the sent bubble so they read as clickable attachment refs.
    for (const m of props.messages) {
      const hits = (m.content ?? '').match(/@([A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|gif|webp|bmp|svg|avif))/gi);
      if (hits) for (const h of hits) names.add(h.replace(/^@/, ''));
    }
    return [...names];
  }, [props.assistants, props.currentUser, props.messages, props.roomMentions, props.isTeam, props.teamInfo]);

  // ---------------------------------------------------------------------------
  // Composer intents: "/" commands, "@" assistant mentions, "!" file references
  // (DPCORE parity - dropdown menus above the composer with descriptions).
  // ---------------------------------------------------------------------------
  // A team channel's history is the OWNER's to wipe: `/clear` is hidden for
  // members and joined guests (the host refuses the op anyway). While `teamInfo`
  // is still loading the command stays - the server has the final say.
  const canClearTeam = !props.isTeam || !props.teamInfo || props.teamInfo.owner;
  const slashCommands: SlashCommandItem[] = useMemo(
    () =>
      // Plain room feed ("chat to everyone"): the one App-level command that
      // applies to a room's own posts is `/clear`. `onSlashCommand` is wired by
      // the shell only when the viewer may clear the room (owner / General
      // admin), so the dropdown never offers a command the server would refuse.
      props.plain
        ? props.onSlashCommand
          ? [
              {
                key: 'clear',
                label: '/clear',
                description: 'Clear this room’s chat for everyone',
                behavior: 'execute' as const,
              },
            ]
          : []
        : (() => {
            // Direct messages and My Space rooms are pure chat/notes: no AI
            // verbs in the slash menu (Cowork web `isDirectMode` parity).
            if (noAi) {
              return [
                {
                  key: 'clear',
                  label: '/clear',
                  description: props.isSpace
                    ? 'Clear this space for you'
                    : 'Clear this conversation for you only',
                  behavior: 'execute' as const,
                },
                {
                  key: 'help',
                  label: '/help',
                  description: 'Show available commands',
                  behavior: 'execute' as const,
                },
              ];
            }
            const all: SlashCommandItem[] = [
      { key: 'pair', label: '/pair', description: 'Open device pairing settings', behavior: 'execute' },
      { key: 'theme', label: '/theme', description: 'Open Appearance or type /theme followed by a design brief', behavior: 'execute' },
      { key: 'context', label: '/context', description: 'Inspect conversation context and token usage', behavior: 'execute' },
      { key: 'diff', label: '/diff', description: 'Review workspace changes in Git', behavior: 'execute' },
      { key: 'agents', label: '/agents', description: 'Inspect active subagents', behavior: 'execute' },
      ...[
        ['automation', 'Manage automations with the agent. Send without arguments to list jobs'],
        ['schedule', 'Schedule a one-time or recurring prompt in this chat'],
        ['browser', 'Use the browser agent for a web task'],
        ['grill-me', 'Interview me one question at a time before planning'],
        ['learn', 'Extract a reusable skill from this conversation'],
        ['boost', 'Compare independent investigations and verify the conclusion'],
        ['run-workflow', 'Coordinate a multi-step task with parallel workers and verification'],
      ].map(([key, description]) => ({
        key, description, label: '/' + key, behavior: 'insert' as const, insertText: '/' + key + ' ',
      })),
      { key: 'new', label: '/new', description: 'Start a new chat', behavior: 'execute' },
      { key: 'stop', label: '/stop', description: 'Stop the reply that is running', behavior: 'execute' },
      {
        key: 'compact',
        label: '/compact',
        description: 'Compact this conversation (summarize old history, keep the recent turns)',
        behavior: 'execute',
        aliases: ['summarize'],
      },
      { key: 'clear', label: '/clear', description: 'Clear this conversation', behavior: 'execute' },
      { key: 'plan', label: '/plan', description: 'Switch to plan mode (read-only + planning)', behavior: 'execute' },
      {
        key: 'mode',
        label: '/mode',
        description: 'Set the chat mode: /mode agent | plan | ask',
        behavior: 'insert',
        insertText: '/mode ',
      },
      { key: 'model', label: '/model', description: 'Open the model picker to show or change the model', behavior: 'execute' },
      {
        key: 'assistant',
        label: '/assistant',
        description: 'Open the assistant picker to switch the assistant',
        behavior: 'execute',
      },
      {
        key: 'permission',
        label: '/permission',
        description: 'Set tool permissions: /permission ask | allow | read-only',
        behavior: 'insert',
        insertText: '/permission ',
      },
      {
        key: 'skills',
        label: '/skills',
        description: 'Open this chat’s Skills tab (Switch Assistant → Skills)',
        behavior: 'execute',
      },
      { key: 'mcp', label: '/mcp', description: 'Open this chat’s MCP tab (Switch Assistant → MCP)', behavior: 'execute' },
      { key: 'tools', label: '/tools', description: 'Open this chat’s Tools tab (Switch Assistant → Tools)', behavior: 'execute' },
      { key: 'approve', label: '/approve', description: 'Approve the plan and start implementing it', behavior: 'execute' },
      {
        key: 'btw',
        label: '/btw',
        description: 'Ask a quick side question without interrupting or cluttering this chat',
        badge: 'side',
        behavior: 'insert',
        insertText: '/btw ',
      },
      {
        key: 'goal',
        label: '/goal',
        description: 'Autonomous Goal Mode - keeps working across rounds until verified complete',
        badge: 'mode',
        behavior: 'insert',
        insertText: '/goal ',
      },
      {
        key: 'teamwork',
        label: '/teamwork',
        description: 'Coordinate an autonomous team of specialized subagents for a large project',
        badge: 'mode',
        behavior: 'insert',
        insertText: '/teamwork ',
      },
      {
        key: 'swarm',
        label: '/swarm',
        description: 'Launch a multi-agent swarm with a shared message board and persistent workers',
        badge: 'mode',
        behavior: 'insert',
        insertText: '/swarm ',
      },
      { key: 'help', label: '/help', description: 'Show available commands', behavior: 'execute' },
      { key: 'voice', label: '/voice', description: 'Start live hands-free Voice Mode', badge: 'mode', behavior: 'execute' },
      { key: 'undo', label: '/undo', description: 'Undo the last message and put its text back in the composer', behavior: 'execute' },
      { key: 'redo', label: '/redo', description: 'Restore the last undone message', behavior: 'execute' },
            ];
            // Add standardized skills & skill commands (`/<skill>` and `/<skill> <command>`).
            const skillItems: SlashCommandItem[] = [];
            for (const sk of props.skills ?? []) {
              const slug = sk.name.replace(/^\//, '').toLowerCase();
              if (!slug) continue;
              skillItems.push({
                key: `skill:${slug}`,
                label: `/${slug}`,
                description: sk.description || `Use the ${slug} skill`,
                badge: 'skill',
                behavior: 'insert',
                insertText: `/${slug} `,
              });
              for (const cmd of sk.commands ?? []) {
                const hint = cmd.argumentHint ? ` ${cmd.argumentHint}` : '';
                skillItems.push({
                  key: `skillcmd:${slug}:${cmd.name}`,
                  label: `/${slug} ${cmd.name}`,
                  description: `${cmd.description || `Run ${cmd.name}`}${hint ? ` · ${hint}` : ''}`,
                  badge: 'cmd',
                  behavior: 'insert',
                  insertText: `/${slug} ${cmd.name} `,
                  aliases: (cmd.aliases ?? []).map((a) => `${slug} ${a}`),
                });
              }
            }
            const priority = ['goal', 'compact', 'schedule', 'browser', 'plan', 'grill-me', 'teamwork', 'learn', 'automation', 'pair', 'theme'];
            const rank = (key: string) => priority.includes(key) ? priority.indexOf(key) : priority.length;
            all.sort((a, b) => rank(a.key) - rank(b.key));
            const merged = [...all, ...skillItems.filter(s => !all.some(c => c.label === s.label))];
            return canClearTeam ? merged : merged.filter((c) => c.key !== 'clear');
          })(),
    [props.plain, props.onSlashCommand, canClearTeam, noAi, props.isSpace, props.skills],
  );

  const leadingCommand = composerOverlay.parts[0]?.kind === 'slash' ? composerOverlay.parts[0].text : '';
  const slashQuery = matchSlashQuery(props.composerText);
  const filteredSlashCommands = useMemo(
    () => (slashQuery === null ? [] : filterSlashCommands(slashCommands, slashQuery)),
    [slashCommands, slashQuery],
  );
  const slashMenuOpen =
    (!props.plain || slashCommands.length > 0) &&
    composerFocused &&
    slashQuery !== null &&
    slashDismissedFor !== props.composerText &&
    // A command with a trailing argument (`/mode plan`, `/teamwork goal`) must
    // not keep an empty "No commands found." dropdown on screen.
    (filteredSlashCommands.length > 0 || !/\s/.test(slashQuery));

  const activeMentionQuery = useMemo(
    () => (composerFocused ? getActiveMentionQuery(props.composerText, caretPos) : null),
    [composerFocused, props.composerText, caretPos],
  );
  const mentionTokenKey = activeMentionQuery
    ? `${activeMentionQuery.start}:${activeMentionQuery.rawQuery}`
    : null;
  const mentionItems = useMemo<ComposerMentionItem[]>(() => {
    if (props.isSpace) return [];
    if (props.plain && props.roomMentions) {
      return props.roomMentions.map((m) => ({
        key: m.key,
        kind: 'assistant' as const,
        name: m.name,
        subtitle: m.subtitle,
        code: m.code,
        avatar: m.avatar ?? null,
      }));
    }
    if (props.isTeam && props.teamInfo) {
      const items: ComposerMentionItem[] = [];
      const slots = buildTeamMemberSlots(
        props.assistants,
        props.teamInfo.assistants ?? [],
        props.teamInfo.leader ?? null,
        props.teamInfo.leaderSlot,
        props.teamInfo.slotNames,
      );
      for (const slot of slots) {
        items.push({
          key: `team-slot:${slot.slotId}`,
          kind: 'assistant' as const,
          name: slot.displayName,
          subtitle: slot.isLeader
            ? `Team Leader · ${slot.assistant.description?.trim() || 'AI Assistant'}`
            : slot.assistant.description?.trim() || 'Team AI Assistant',
          code: slot.slotId,
          avatar: slot.assistant.avatar || `/assets/avatars/${slot.code}.jpg`,
        });
      }
      const meId = props.currentUser?.id;
      const meNames = new Set(
        [props.currentUser?.displayName, props.currentUser?.username]
          .filter((v): v is string => Boolean(v && v.trim()))
          .map((v) => v.trim().toLowerCase()),
      );
      const isSelf = (name: string, id?: string) =>
        (Boolean(id) && Boolean(meId) && id === meId) || meNames.has(name.trim().toLowerCase());
      const findUserAvatar = (name: string, id?: string) => {
        const key = name.trim().toLowerCase();
        const u = props.users?.find(
          (usr) =>
            (id && usr.id === id) ||
            (usr.displayName && usr.displayName.trim().toLowerCase() === key) ||
            (usr.username && usr.username.trim().toLowerCase() === key),
        );
        return u?.avatarUrl || null;
      };
      if (props.teamInfo.hostName && !isSelf(props.teamInfo.hostName)) {
        items.push({
          key: `team-user:host`,
          kind: 'assistant' as const,
          name: props.teamInfo.hostName,
          subtitle: 'Team Owner (User)',
          code: props.teamInfo.hostName,
          avatar: findUserAvatar(props.teamInfo.hostName),
        });
      }
      for (const m of props.teamInfo.members ?? []) {
        if (isSelf(m.name, m.id)) continue;
        items.push({
          key: `team-user:${m.id}`,
          kind: 'assistant' as const,
          name: m.name,
          subtitle: m.joined ? 'Team Member (User)' : 'Invited User',
          code: m.name,
          avatar: findUserAvatar(m.name, m.id),
        });
      }
      return items;
    }
    return props.assistants.map((a) => ({
      key: `assistant:${a.code}`,
      kind: 'assistant' as const,
      name: a.name,
      subtitle: a.description?.trim() || 'AI Assistant',
      code: a.code,
      avatar: a.avatar || null,
    }));
  }, [
    props.isSpace,
    props.plain,
    props.roomMentions,
    props.isTeam,
    props.teamInfo,
    props.assistants,
    props.users,
    props.currentUser,
  ]);
  const filteredMentions = useMemo(() => {
    if (!activeMentionQuery) return [];
    const q = activeMentionQuery.query.trim().toLowerCase();
    if (!q) return mentionItems;
    const rank = (i: ComposerMentionItem) => {
      const name = i.name.toLowerCase();
      if (name.startsWith(q)) return 0;
      if (name.includes(q)) return 1;
      return 2;
    };
    const matches = mentionItems.filter(
      (i) =>
        i.name.toLowerCase().includes(q) ||
        (i.subtitle ?? '').toLowerCase().includes(q) ||
        (i.code ?? '').toLowerCase().includes(q),
    );
    matches.sort(
      (a, b) => rank(a) - rank(b) || b.name.length - a.name.length || a.name.localeCompare(b.name),
    );
    return matches;
  }, [activeMentionQuery, mentionItems]);
  // In a room's side panel, `@mention` is only for the everyone/general room
  // feed (`plain` + `roomMentions`) and team channels (`isTeam`). A private
  // assistant chat inside a room does not list other users or assistants.
  const privateRoomChat = Boolean(props.compact && !props.isTeam && !props.plain);
  const mentionMenuOpen =
    !privateRoomChat &&
    !props.isSpace &&
    (!props.plain || Boolean(props.roomMentions?.length)) &&
    Boolean(activeMentionQuery) &&
    // `@pasted-image-1.png` is an attachment reference, not an assistant mention.
    !/^@[^\s@]+\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(activeMentionQuery?.token ?? '') &&
    mentionTokenKey !== dismissedMentionToken &&
    !slashMenuOpen;

  const activeFileQuery = useMemo(
    () => (composerFocused ? getActiveFileQuery(props.composerText, caretPos) : null),
    [composerFocused, props.composerText, caretPos],
  );
  const fileTokenKey = activeFileQuery
    ? `${activeFileQuery.start}:${activeFileQuery.rawQuery}`
    : null;
  const { hits: fileHits, loading: fileSearchLoading } = useWorkspaceFileSearch(
    props.threadId,
    activeFileQuery?.query ?? '',
    Boolean(activeFileQuery) && !slashMenuOpen && !mentionMenuOpen,
  );
  const fileItems = useMemo<ComposerMentionItem[]>(
    () =>
      fileHits.map((h) => ({
        key: `file:${h.path}`,
        kind: 'file' as const,
        name: h.name,
        subtitle: h.path,
        path: h.path,
        isDir: h.isDir,
      })),
    [fileHits],
  );
  const fileMenuOpen =
    !props.plain &&
    Boolean(activeFileQuery) &&
    fileTokenKey !== dismissedFileToken &&
    !slashMenuOpen &&
    !mentionMenuOpen &&
    (fileItems.length > 0 || fileSearchLoading);

  const activeChannelQuery = useMemo(
    () => (composerFocused ? getActiveChannelQuery(props.composerText, caretPos) : null),
    [composerFocused, props.composerText, caretPos],
  );
  const channelTokenKey = activeChannelQuery
    ? `${activeChannelQuery.start}:${activeChannelQuery.rawQuery}`
    : null;
  const channelItems = useMemo<ComposerMentionItem[]>(
    () =>
      (props.channels ?? []).map((c) => ({
        key: `channel:${c.kind}:${c.id}`,
        kind: 'channel' as const,
        name: sanitizeMentionName(c.name) || c.name,
        subtitle: c.subtitle || (c.kind === 'room' ? 'Room' : 'Team Channel'),
      })),
    [props.channels],
  );
  const filteredChannels = useMemo(() => {
    if (!activeChannelQuery) return [];
    const q = activeChannelQuery.query.trim().toLowerCase();
    if (!q) return channelItems;
    const rank = (i: ComposerMentionItem) => {
      const name = i.name.toLowerCase();
      if (name.startsWith(q)) return 0;
      if (name.includes(q)) return 1;
      return 2;
    };
    const matches = channelItems.filter(
      (i) =>
        i.name.toLowerCase().includes(q) ||
        (i.subtitle ?? '').toLowerCase().includes(q),
    );
    matches.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    return matches;
  }, [activeChannelQuery, channelItems]);
  const channelMenuOpen =
    Boolean(activeChannelQuery) &&
    channelItems.length > 0 &&
    channelTokenKey !== dismissedChannelToken &&
    !slashMenuOpen &&
    !mentionMenuOpen &&
    !fileMenuOpen;

  const [slashActiveIndex, setSlashActiveIndex] = useKeyedState(slashQuery, 0);
  const [mentionActiveIndex, setMentionActiveIndex] = useKeyedState(mentionTokenKey, 0);
  const [fileActiveIndex, setFileActiveIndex] = useKeyedState(fileTokenKey, 0);
  const [channelActiveIndex, setChannelActiveIndex] = useKeyedState(channelTokenKey, 0);

  const focusComposerAt = (pos: number) => {
    window.requestAnimationFrame(() => {
      const el = composerRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(pos, pos);
      setCaretPos(pos);
    });
  };

  const pickMention = (item: ComposerMentionItem) => {
    if (!activeMentionQuery) return;
    const insertion = `@${sanitizeMentionName(item.name)} `;
    const nextValue =
      props.composerText.slice(0, activeMentionQuery.start) +
      insertion +
      props.composerText.slice(activeMentionQuery.end);
    props.onComposerTextChange(nextValue);
    const nextCaret = activeMentionQuery.start + insertion.length;
    setCaretPos(nextCaret);
    setDismissedMentionToken(`${activeMentionQuery.start}:${insertion.slice(1)}`);
    if (item.code) props.onSelectAssistant(item.code);
    focusComposerAt(nextCaret);
  };

  const pickFile = (item: ComposerMentionItem) => {
    if (!activeFileQuery || !item.path) return;
    const insertion = `${buildFileInsertion(item.path)} `;
    const nextValue =
      props.composerText.slice(0, activeFileQuery.start) +
      insertion +
      props.composerText.slice(activeFileQuery.end);
    props.onComposerTextChange(nextValue);
    const nextCaret = activeFileQuery.start + insertion.length;
    setCaretPos(nextCaret);
    setDismissedFileToken(`${activeFileQuery.start}:${insertion.slice(1)}`);
    focusComposerAt(nextCaret);
  };

  const pickChannel = (item: ComposerMentionItem) => {
    if (!activeChannelQuery) return;
    const insertion = `#${sanitizeMentionName(item.name)} `;
    const nextValue =
      props.composerText.slice(0, activeChannelQuery.start) +
      insertion +
      props.composerText.slice(activeChannelQuery.end);
    props.onComposerTextChange(nextValue);
    const nextCaret = activeChannelQuery.start + insertion.length;
    setCaretPos(nextCaret);
    setDismissedChannelToken(`${activeChannelQuery.start}:${insertion.slice(1)}`);
    focusComposerAt(nextCaret);
  };

  const executeSlashCommand = (cmd: SlashCommandItem) => {
    if (cmd.behavior === 'insert' && cmd.insertText) {
      props.onComposerTextChange(cmd.insertText);
      setSlashDismissedFor(cmd.insertText);
      setCaretPos(cmd.insertText.length);
      focusComposerAt(cmd.insertText.length);
      return;
    }
    props.onComposerTextChange('');
    setSlashDismissedFor('');
    setCaretPos(0);
    if (cmd.key === 'model') {
      setModelPickerOpenSignal((n) => n + 1);
      return;
    }
    if (cmd.key === 'assistant') {
      setAssistantPickerTab('assistants');
      setAssistantPickerOpen(true);
      return;
    }
    if (cmd.key === 'skills' || cmd.key === 'mcp' || cmd.key === 'tools') {
      setAssistantPickerSection(cmd.key === 'skills' ? 'skills' : cmd.key === 'mcp' ? 'mcp' : 'tools');
      setAssistantPickerTab('capabilities');
      setAssistantPickerOpen(true);
      return;
    }
    if (cmd.key === 'help') {
      setHelpOpen(true);
      return;
    }
    if (cmd.key === 'voice') {
      setRecordingAudio(false);
      setVoiceModeOpen(true);
      return;
    }
    void props.onSlashCommand?.(cmd.key);
    window.requestAnimationFrame(() => composerRef.current?.focus());
  };

  // Reserve the left gutter whenever the anchor rail is on screen, so its
  // ticks never sit on top of the message text.
  const railGutter = Boolean(props.threadId) && !props.compact && colWidth >= MIN_RAIL_WIDTH;
  const feedPad = props.compact ? 'pl-3 pr-3' : railGutter ? 'pl-12 pr-10' : 'pl-4 pr-4';

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const update = () => setColWidth(el.clientWidth);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const scrollToBottom = (behavior: ScrollBehavior = 'auto') => {
    jumpSerial.current++;
    jumpConvergeTokenRef.current++;
    pendingLiveJumpRef.current = null;
    if (jumpSettleTimerRef.current) {
      window.clearTimeout(jumpSettleTimerRef.current);
      jumpSettleTimerRef.current = null;
    }
    setJumpPending(false);
    setSlice(undefined);
    const el = scrollRef.current;
    if (!el) return;
    pinnedRef.current = true;
    setShowJump(false);
    el.scrollTo({ top: el.scrollHeight, behavior });
    chatScrollCache.set(scrollCacheKey, { pinned: true, scrollTop: el.scrollHeight });
  };

  const [prevScrollCacheKey, setPrevScrollCacheKey] = useState(scrollCacheKey);
  if (prevScrollCacheKey !== scrollCacheKey) {
    setPrevScrollCacheKey(scrollCacheKey);
    const cached = chatScrollCache.get(scrollCacheKey);
    const shouldPin = cached ? cached.pinned : true;
    setShowJump(!shouldPin);
    setSelectMode(false);
    setSelectedIds(new Set());
    setForwardTargets([]);
    setUndoConfirmId(null);
    setForkConfirmId(null);
    setDeleteTargets([]);
    setHighlightId(null);
    setSearchOpen(false);
    setHelpOpen(false);
    setRecordingAudio(false);
    setSlashDismissedFor(null);
    setDismissedMentionToken(null);
    setDismissedFileToken(null);
    setDismissedChannelToken(null);
  }

  useLayoutEffect(() => {
    const cached = chatScrollCache.get(scrollCacheKey);
    const shouldPin = cached ? cached.pinned : true;
    pinnedRef.current = shouldPin;
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = shouldPin ? el.scrollHeight : (cached?.scrollTop ?? 0);
    }
    const raf = window.requestAnimationFrame(() => {
      const node = scrollRef.current;
      if (!node) return;
      if (pinnedRef.current) {
        node.scrollTop = node.scrollHeight;
      } else if (cached) {
        node.scrollTop = cached.scrollTop;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [scrollCacheKey]);

  // Keep the viewport anchored to the bottom while pinned when async content
  // (images, code blocks, preference font/width changes, remount layout) grows the feed.
  useEffect(() => {
    const content = feedContentRef.current;
    if (!content || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const el = scrollRef.current;
      if (!el || !pinnedRef.current) return;
      el.scrollTop = el.scrollHeight;
    });
    ro.observe(content);
    return () => ro.disconnect();
  }, [scrollCacheKey]);

  useEffect(() => {
    if (!props.scrollToBottomSignal) return;
    pinnedRef.current = true;
    const id = window.requestAnimationFrame(() => {
      setShowJump(false);
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    return () => window.cancelAnimationFrame(id);
  }, [props.scrollToBottomSignal]);

  useEffect(() => {
    if (!props.replyTarget) return;
    const t = window.setTimeout(() => composerRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [props.replyTarget]);

  useEffect(() => {
    if (!props.focusComposerSignal) return;
    const t = window.setTimeout(() => {
      const el = composerRef.current;
      if (!el || el.disabled) return;
      el.focus({ preventScroll: true });
      const pos = el.value.length;
      try {
        el.setSelectionRange(pos, pos);
      } catch {
        // Some input types do not support selection ranges.
      }
      setCaretPos(pos);
    }, 0);
    return () => window.clearTimeout(t);
  }, [props.focusComposerSignal]);

  useEffect(
    () => () => {
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    },
    []
  );

  const getSearchAnchorRect = useCallback(
    () => rootRef.current?.getBoundingClientRect() ?? null,
    []
  );

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !pinnedRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [props.messages, props.liveTools, props.pendingQuestion, props.statusError, props.todos]);

  // Follow paced streaming text: the drip hook lives inside MessageRow and
  // updates outside App's message state, so it notifies us when visible text
  // actually grew. Only scroll while the user is pinned to the bottom.
  useEffect(() => {
    let raf = 0;
    const unsubscribe = subscribeStreamGrowth(() => {
      if (!pinnedRef.current || raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        if (!pinnedRef.current) return;
        const el = scrollRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      });
    });
    return () => {
      unsubscribe();
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, []);

  const expanding = useRef<Promise<void> | null>(null);
  const [historyError, setHistoryError] = useState(false);
  const loadHistory = async (all: boolean) => {
    const el = scrollRef.current;
    if (!el || !props.loadHistory || (expanding.current && !all)) return;
    // The transcript cache serializes requests per thread. Allow a full
    // history request to queue behind an in-flight scroll page.
    const pending = props.loadHistory(all);
    expanding.current = pending;
    setHistoryError(false);
    const height = el.scrollHeight;
    const top = el.scrollTop;
    try {
      await pending;
      requestAnimationFrame(() => {
        if (el === scrollRef.current && !pinnedRef.current && el.scrollTop === top)
          el.scrollTop = top + el.scrollHeight - height;
      });
    } catch {
      setHistoryError(true);
    } finally {
      if (expanding.current === pending) expanding.current = null;
    }
  };

  const extendSlice = useCallback(
    async (direction: 'earlier' | 'newer') => {
      const current = browsing;
      if (!current || !historyThread || sliceExtendingRef.current) return;
      const cursorId = direction === 'earlier' ? current.previous : current.next;
      if (!cursorId) return;
      const el = scrollRef.current;
      sliceExtendingRef.current = direction;
      const prevHeight = el?.scrollHeight ?? 0;
      const prevTop = el?.scrollTop ?? 0;
      try {
        const page = await vcoreApi.historySlice(historyThread, cursorId);
        setSlice((prev) => {
          if (!prev || prev.thread !== historyThread) return prev;
          const seen = new Set(prev.rows.map((r) => r.id));
          const merged =
            direction === 'earlier'
              ? [...page.rows.filter((r) => !seen.has(r.id)), ...prev.rows]
              : [...prev.rows, ...page.rows.filter((r) => !seen.has(r.id))];
          return {
            ...prev,
            rows: merged,
            previous: direction === 'earlier' ? page.previous : prev.previous,
            next: direction === 'newer' ? page.next : prev.next,
          };
        });
        if (direction === 'earlier' && el) {
          requestAnimationFrame(() => {
            if (el === scrollRef.current && !pinnedRef.current) {
              const delta = el.scrollHeight - prevHeight;
              if (delta > 0) el.scrollTop = prevTop + delta;
            }
          });
        }
      } catch {
        // Keep current slice intact; user can still use Earlier/Newer buttons.
      } finally {
        if (sliceExtendingRef.current === direction) sliceExtendingRef.current = null;
      }
    },
    [browsing, historyThread],
  );

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    // Cancel any pending jump settle loop as soon as the user scrolls manually.
    if (jumpSettleTimerRef.current) {
      window.clearTimeout(jumpSettleTimerRef.current);
      jumpSettleTimerRef.current = null;
    }
    jumpConvergeTokenRef.current++;
    const el = scrollRef.current;
    if (!el || Date.now() < jumpScrollUntilRef.current) return;
    if (e.deltaY < 0 && el.scrollTop <= 16) {
      if (browsing?.previous) void extendSlice('earlier');
      else if (!browsing && !historyError) void loadHistory(false);
    } else if (e.deltaY > 0 && browsing?.next) {
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (distance <= 16) void extendSlice('newer');
    }
  };

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (Date.now() >= jumpScrollUntilRef.current) {
      if (browsing) {
        if (el.scrollTop < 120 && browsing.previous) void extendSlice('earlier');
        else if (distance < 160 && browsing.next) void extendSlice('newer');
      } else if (el.scrollTop < 50 && !pinnedRef.current && !historyError) {
        void loadHistory(false);
      }
    }
    const pinned = distance < 100 && !browsing;
    pinnedRef.current = pinned;
    setShowJump(!pinned);
    chatScrollCache.set(scrollCacheKey, { pinned, scrollTop: el.scrollTop });
  };

  const sendAndPin = async (override?: string) => {
    if(uploadingAttach)return;
    showUploadError('');
    let finalOverride = override;
    if (!override && attachments.length > 0) {
      const refs: string[] = [];
      setUploadingAttach(true);
      try {
        await forEachSerial(attachments, async att => {
          if(props.teamChannel&&props.threadId){refs.push(await uploadAsset(props.threadId,att.file));return;}
          // Plain room feed: every attachment becomes a room file, and the post
          // carries its `[Team file: id|name]` token (rendered by TeamFile).
          if(props.plain&&props.uploadAttachment){refs.push(await props.uploadAttachment(att.file));return;}
          const isImg = att.file.type.startsWith('image/');
          const isAudio = att.file.type.startsWith('audio/');
          if (isImg) {
            try {
              const dataUrl = await fileToResizedDataUrl(att.file);
              refs.push(`![${att.file.name}](${dataUrl})`);
            } catch {
              refs.push(`[Attached image: ${att.file.name}]`);
            }
          }
          if (props.threadId) {
            try {
              const targetRel = `.vcore/uploads/${att.file.name}`;
              await uploadFile(
                `/api/ai-cowork/threads/${props.threadId}/fm/upload?path=${encodeURIComponent(targetRel)}&mode=${isImg ? 'overwrite' : 'rename'}`,
                att.file,
                () => undefined,
              );
              if (!isImg) refs.push(`[Attached file: @${targetRel}]`);
            } catch {
              if (!isImg) refs.push(`[Attached file: ${att.file.name}]`);
            }
          } else if (isAudio) {
            try {
              const dataUrl = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.addEventListener('error', () => reject(new Error('Failed to read audio')));
                reader.addEventListener('load', () => resolve(String(reader.result || '')));
                reader.readAsDataURL(att.file);
              });
              refs.push(`![${att.file.name}](${dataUrl})`);
            } catch {
              refs.push(`[Attached file: ${att.file.name}]`);
            }
          } else if (!isImg) {
            refs.push(`[Attached file: ${att.file.name}]`);
          }
        });
      } catch(e){showUploadError(String(e));return} finally {
        setUploadingAttach(false);
      }
      attachments.forEach((a) => {
        if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
      });
      setAttachments([]);
      finalOverride = [props.composerText.trim(), ...refs].filter(Boolean).join('\n\n');
      props.onComposerTextChange('');
    }
    pinnedRef.current = true;
    props.onSend(finalOverride);
    window.requestAnimationFrame(() => scrollToBottom('auto'));
  };

  const toggleSelect = useCallback((m: MessageDto) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(m.id)) next.delete(m.id);
      else next.add(m.id);
      setSelectMode(next.size > 0);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setSelectMode(false);
  }, []);

  const stageMessages = browsing?.rows ?? props.messages;
  const forwardableSelection = useMemo(
    () =>
      stageMessages.filter(
        (m) =>
          selectedIds.has(m.id) &&
          m.senderType !== 'system' &&
          !m.deletedAt &&
          !m.id.startsWith('u-') &&
          m.status !== 'streaming'
      ),
    [stageMessages, selectedIds]
  );

  const deletableSelection = useMemo(
    () =>
      stageMessages.filter(
        (m) =>
          selectedIds.has(m.id) &&
          m.senderType !== 'system' &&
          !m.id.startsWith('u-') &&
          m.status !== 'streaming'
      ),
    [stageMessages, selectedIds]
  );

  const openForwardDialog = useCallback((messages: MessageDto[]) => {
    if (!messages.length) return;
    setForwardTargets(messages);
  }, [setForwardTargets]);

  const performancePrefs = usePerformance();
  const stageLiveTools = props.liveTools;
  const turnFeed = buildDesktopTurnFeed(stageMessages, stageLiveTools);
  const messageById = useMemo(() => {
    const map = new Map<string, MessageDto>();
    for (const msg of stageMessages) map.set(msg.id, msg);
    return map;
  }, [stageMessages]);

  /**
   * Jump the conversation to a message (rail ticks, search panel hits, quoted
   * reply bars). Parks auto-follow first so a streaming delta cannot yank the
   * view back to the bottom, then flashes the target bubble.
   */
  const handleJumpToMessage = useCallback(
    (messageId: string, align: 'start' | 'center' = 'center') => {
      const root = scrollRef.current;
      if (!root) return;
      const placeholder = root.querySelector<HTMLElement>('[data-virtual-id="'+CSS.escape(messageId)+'"]');
      if (placeholder) {
        pinnedRef.current = false;
        placeholder.dispatchEvent(new Event('vcore:reveal'));
      }
      const findNode = () =>
        Array.from(root.querySelectorAll<HTMLElement>('[data-message-id]')).find(
          (node) => node.getAttribute('data-message-id') === messageId,
        ) ?? root.querySelector<HTMLElement>('[data-virtual-id="'+CSS.escape(messageId)+'"]');

      const computeTargetTop = (el: HTMLElement) => {
        const rootRect = root.getBoundingClientRect();
        const elRect = el.getBoundingClientRect();
        const offset =
          align === 'center'
            ? Math.max(0, (root.clientHeight - elRect.height) / 2)
            : 24;
        const maxScroll = Math.max(0, root.scrollHeight - root.clientHeight);
        return {
          maxScroll,
          targetTop: Math.min(maxScroll, Math.max(0, root.scrollTop + (elRect.top - rootRect.top) - offset)),
        };
      };

      const scrollToTarget = (el: HTMLElement) => {
        pinnedRef.current = false;
        const token = ++jumpConvergeTokenRef.current;
        jumpScrollUntilRef.current = Date.now() + 900;
        if (jumpSettleTimerRef.current) {
          window.clearTimeout(jumpSettleTimerRef.current);
          jumpSettleTimerRef.current = null;
        }
        const { maxScroll, targetTop } = computeTargetTop(el);
        const distance = Math.abs(root.scrollTop - targetTop);
        // Non-streaming rows use `content-visibility: auto; contain-intrinsic-size: auto 110px`.
        // Across long jumps, smooth-scrolling expands un-rendered rows underneath the
        // animation and stops thousands of pixels short. Snap straight to the target for
        // long jumps, then iteratively re-align as nearby rows finish laying out.
        const useSmooth = distance > 24 && distance <= 1200;
        const converge = (delays: number[], idx: number) => {
          if (idx >= delays.length) return;
          jumpSettleTimerRef.current = window.setTimeout(() => {
            jumpSettleTimerRef.current = null;
            if (token !== jumpConvergeTokenRef.current || root !== scrollRef.current) return;
            const settled = findNode();
            if (!settled) return;
            const { targetTop: finalTop } = computeTargetTop(settled);
            if (Math.abs(root.scrollTop - finalTop) > 4) {
              jumpScrollUntilRef.current = Date.now() + 350;
              root.scrollTop = finalTop;
            }
            converge(delays, idx + 1);
          }, delays[idx]);
        };

        if (useSmooth) {
          root.scrollTo({ top: targetTop, behavior: 'smooth' });
          converge([360, 120, 180, 240], 0);
        } else if (distance < 12 && maxScroll > 24) {
          // If we just swapped into a fresh slice and already sit at targetTop,
          // paint a nudged frame first so Chromium/WebView2 doesn't swallow the jump.
          const nudge = targetTop >= 96 ? targetTop - 96 : Math.min(maxScroll, targetTop + 96);
          root.scrollTop = nudge;
          requestAnimationFrame(() => {
            if (token !== jumpConvergeTokenRef.current || root !== scrollRef.current) return;
            root.scrollTo({ top: targetTop, behavior: 'smooth' });
            converge([360, 120], 0);
          });
        } else {
          root.scrollTop = targetTop;
          converge([32, 80, 140, 220, 300], 0);
        }
        setHighlightId(messageId);
        if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = window.setTimeout(() => setHighlightId(null), 2400);
      };

      const el = findNode();
      if (el && !placeholder) {
        scrollToTarget(el);
      } else if (placeholder) {
        // Wait one frame for `vcore:reveal` to swap the placeholder with the real message node.
        requestAnimationFrame(() => {
          const revealed = findNode();
          if (revealed) scrollToTarget(revealed);
        });
      }
    },
    // oxlint-disable-next-line react/memo-dependencies -- uses only stable refs and setState
    []
  );

  const jumpHistory = useCallback(async (id: string) => {
    const request = ++jumpSerial.current;
    setJumpError(false);
    setJumpPending(false);
    if (stageMessages.some(m => m.id === id) || !historyThread) {
      handleJumpToMessage(id, 'start');
      return;
    }
    // If the target is already in the live messages list (e.g. jumping back down
    // to a recent/latest turn), exit browsing slice mode instead of fetching a tiny
    // 1-message tail slice.
    if (browsing && props.messages.some(m => m.id === id)) {
      pinnedRef.current = false;
      pendingLiveJumpRef.current = { id, align: 'start' };
      setSlice(undefined);
      return;
    }
    pinnedRef.current = false;
    setJumpPending(true);
    try {
      const page = await vcoreApi.historySlice(historyThread, id);
      if (request !== jumpSerial.current) return;
      if (!page.rows.some(m => m.id === id)) throw new Error('Message unavailable');
      setSlice({...page, thread:historyThread, target:id, jumpNonce: request});
    } catch {
      if (request === jumpSerial.current) setJumpError(true);
    } finally {
      if (request === jumpSerial.current) setJumpPending(false);
    }
  }, [stageMessages, browsing, props.messages, historyThread, handleJumpToMessage]);
  const browsingTarget = browsing?.target;
  const browsingJumpNonce = browsing?.jumpNonce;
  useLayoutEffect(() => {
    if (!browsingTarget) return;
    pinnedRef.current = false;
    const frame = requestAnimationFrame(() => handleJumpToMessage(browsingTarget, 'start'));
    return () => cancelAnimationFrame(frame);
  }, [browsingTarget, browsingJumpNonce, handleJumpToMessage]);

  useLayoutEffect(() => {
    if (browsing || !pendingLiveJumpRef.current) return;
    const target = pendingLiveJumpRef.current;
    pendingLiveJumpRef.current = null;
    pinnedRef.current = false;
    const frame = requestAnimationFrame(() => handleJumpToMessage(target.id, target.align));
    return () => cancelAnimationFrame(frame);
  }, [browsing, props.messages, handleJumpToMessage]);

  const promptNavIdxRef = useRef<number | null>(null);
  useEffect(() => {
    promptNavIdxRef.current = null;
  }, [props.threadId]);

  const { onStop: chatOnStop, isStreaming: chatIsStreaming, messages: chatMessages, plain: chatPlain } = props;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const map = readShortcuts();
      if (matchesShortcut(e, map.cancelGeneration)) {
        if (chatIsStreaming) {
          e.preventDefault();
          chatOnStop();
        }
        return;
      }
      if (!noAi && !chatPlain && matchesShortcut(e, map.toggleModelSelector)) {
        e.preventDefault();
        setModelPickerOpenSignal((n) => n + 1);
        return;
      }
      if (matchesShortcut(e, map.jumpPrevPrompt) || matchesShortcut(e, map.jumpNextPrompt)) {
        const userMsgs = chatMessages.filter(
          (m) => m.senderType === 'user' && !m.deletedAt,
        );
        if (userMsgs.length === 0) return;
        e.preventDefault();
        const isPrev = matchesShortcut(e, map.jumpPrevPrompt);
        let nextIdx: number;
        if (promptNavIdxRef.current === null || promptNavIdxRef.current >= userMsgs.length) {
          nextIdx = isPrev ? userMsgs.length - 1 : 0;
        } else {
          nextIdx = isPrev
            ? Math.max(0, promptNavIdxRef.current - 1)
            : Math.min(userMsgs.length - 1, promptNavIdxRef.current + 1);
        }
        promptNavIdxRef.current = nextIdx;
        handleJumpToMessage(userMsgs[nextIdx].id, 'start');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleJumpToMessage, noAi, chatIsStreaming, chatMessages, chatOnStop, chatPlain]);

  const lastTurn = useMemo(() => {
    for (let i = props.messages.length - 1; i >= 0; i--) {
      const message = props.messages[i];
      if (message.senderType !== 'system') return message;
    }
  }, [props.messages]);
  const waitingForUser = !props.isStreaming && lastTurn?.senderType === 'assistant'
    && lastTurn.metadataJson?.waitState === 'user';
  const waitingForJob = !props.isStreaming && lastTurn?.senderType === 'assistant'
    && lastTurn.metadataJson?.waitState === 'background'
    && !props.messages.some((m) => m.senderType === 'system'
      && m.metadataJson?.kind === 'background_process'
      && m.metadataJson.processId === lastTurn.metadataJson?.waitSessionId);

  return (
    <div
      ref={rootRef}
      data-chat-focus-scope
      className="flex-1 flex flex-col min-h-0 relative"
    >
      {/* Scrollable Chat Column (DPCORE SlotMessageList parity: auto-follow,
          jump-to-latest, full-width column). The relative wrapper is the host
          for the left anchor rail and the jump-to-latest button. */}
      <div className="relative flex-1 min-h-0 flex isolate">
        <ChatWallpaper prefs={prefs} />
        {(jumpPending || jumpError) && (
          <div className="absolute top-1 left-1/2 -translate-x-1/2 z-20 flex items-center gap-3 text-xs rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 shadow">
            {jumpError && <span role="alert">Message unavailable</span>}
            {jumpPending && <span role="status">Loading messages...</span>}
          </div>
        )}
        <div ref={scrollRef} data-chat-scroll="true" onScroll={handleScroll} onWheel={handleWheel} className="flex-1 min-h-0 overflow-y-auto">
          <div ref={feedContentRef} className={`${feedPad} ${props.compact ? 'pt-3 pb-7' : 'vc-chat-column pt-4 pb-9'} space-y-3`}>
          {props.loadHistory && !browsing && <div className="flex justify-center gap-4 text-xs text-[var(--text-muted)]">
            <button type="button" onClick={() => void loadHistory(false)}>{historyError ? 'Retry loading history' : 'Load earlier messages'}</button>
            <button type="button" onClick={() => void loadHistory(true)}>Load all</button>
          </div>}
          {stageMessages.length === 0 ? (
            props.plain ? (
              /* Room "chat to everyone" (studio posts): web ChatView emptyNode. */
              <div className="flex h-full flex-col items-center justify-center gap-1 pt-10 text-[var(--text-muted)]">
                <Bot className="h-8 w-8 opacity-40" />
                <p className="text-[13px]">No messages yet.</p>
              </div>
            ) : props.isSpace ? (
              <div className="max-w-md mx-auto pt-12 pb-6 flex flex-col items-center text-center space-y-2.5">
                <HardDrive className="w-10 h-10" style={{ color: 'var(--text-muted)' }} />
                <h1 className="text-lg font-semibold tracking-tight">My Space</h1>
                <p className="text-xs max-w-sm" style={{ color: 'var(--text-muted)' }}>
                  A private space for your own notes and files. Paste text, links, images, or files here -
                  no AI assistant replies.
                </p>
              </div>
            ) : props.isDirect ? (
              <div className="max-w-md mx-auto pt-12 pb-6 flex flex-col items-center text-center space-y-3">
                {props.peerUser?.avatarUrl ? (
                  <img
                    src={props.peerUser.avatarUrl}
                    alt={props.peerUser.displayName || props.peerUser.username}
                    className="w-14 h-14 rounded-full object-cover border"
                    style={{ borderColor: 'var(--border-strong)' }}
                  />
                ) : (
                  <span
                    className="w-14 h-14 rounded-full flex items-center justify-center text-lg font-semibold border"
                    style={{ background: 'var(--accent-soft)', color: 'var(--accent)', borderColor: 'var(--border-strong)' }}
                  >
                    {((props.peerUser?.displayName || props.peerUser?.username || 'U')[0] || 'U').toUpperCase()}
                  </span>
                )}
                <div className="space-y-1">
                  <h1 className="text-lg font-semibold tracking-tight">
                    {props.peerUser?.displayName || props.peerUser?.username || 'Direct Message'}
                  </h1>
                  {props.peerUser?.username && (
                    <div className="text-[11px]" style={{ color: 'var(--text-dim)' }}>
                      @{props.peerUser.username} · {props.peerUser.presenceMessage || props.peerUser.presenceStatus || 'offline'}
                    </div>
                  )}
                  <p className="text-xs max-w-sm mx-auto pt-1" style={{ color: 'var(--text-muted)' }}>
                    This is the beginning of your direct conversation. Messages here are between you and this user only - AI assistants do not auto-reply.
                  </p>
                </div>
              </div>
            ) : !props.threadId && !props.compact && !props.isTeam ? (
            <div className="max-w-2xl mx-auto pt-8 pb-4 space-y-6">
              <div className="flex flex-col items-center text-center space-y-3">
                {currentAssistant && (
                  <img
                    src={currentAssistant.avatar || `/assets/avatars/${currentAssistant.code}.jpg`}
                    alt={currentAssistant.name}
                    className="w-14 h-14 rounded-2xl object-cover border"
                    style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-elevated)' }}
                    onError={(e) => {
                      const fallback = `/assets/avatars/${currentAssistant.code}.jpg`;
                      if (!e.currentTarget.src.endsWith(fallback)) {
                        e.currentTarget.src = fallback;
                      }
                    }}
                  />
                )}
                <div className="space-y-1">
                  <div className="flex items-center justify-center gap-2">
                    <h1 className="text-xl font-semibold tracking-tight">
                      {currentAssistant?.name || 'VCORE Cowork'}
                    </h1>
                    {currentAssistant && (
                      <span
                        className="text-[11px] px-2 py-0.5 rounded-full border"
                        style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                      >
                        {currentAssistant.category}
                      </span>
                    )}
                  </div>
                  <p className="text-xs max-w-md mx-auto" style={{ color: 'var(--text-muted)' }}>
                    {currentAssistant?.description ||
                      'Desktop AI engineering workspace powered by OpenCode Zen & VCORE tools.'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    className="h-7 px-3 rounded-full border text-xs flex items-center gap-1.5 hover:bg-[var(--bg-hover)]"
                    style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
                    onClick={() => setAssistantPickerOpen((v) => !v)}
                  >
                    <Users size={12} />
                    <span>Switch Assistant ({props.assistants.length})</span>
                    <ChevronDown size={12} />
                  </button>
                  {currentProvider && props.teamInfo?.owner!==false && (
                    <ModelPicker
                      {...props}
                      onSelectProviderId={handleModelSwitchSelect}
                      appearance="landing"
                      placement="bottom"
                    />
                  )}
                  {props.projectControl}
                  {props.workspaceControl}
                </div>
              </div>

              {currentAssistant && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {currentAssistant.defaultPrompts.map((p) => (
                    <button
                      key={p}
                      className="text-left p-3 rounded-xl border text-xs leading-relaxed transition-colors hover:bg-[var(--bg-elevated)]"
                      style={{
                        borderColor: 'var(--border)',
                        background: 'var(--bg-subtle)',
                        color: 'var(--text-muted)',
                      }}
                      onClick={() => sendAndPin(p)}
                    >
                      {p}
                    </button>
                  ))}
                </div>
              )}
            </div>
            ) : (
              /* Existing empty thread (assistant chat in a room, team channel,
                 room panel): the assistant welcome card belongs to New
                 Conversation only - Cowork web renders an empty feed here. */
              <div className="flex h-full flex-col items-center justify-center gap-1 pt-10 text-[var(--text-muted)]">
                <Bot className="h-8 w-8 opacity-40" />
                <p className="text-[13px]">No messages yet.</p>
                {props.isTeam && (
                  <p className="text-[11px]">
                    Message the team freely. Mention an assistant (or @leader) to start a chat with them.
                  </p>
                )}
              </div>
            )
          ) : (
            turnFeed.map((item, index) => {
              if (item.kind === 'turn-fold') {
                const thinkingTexts = item.workMessages
                  .map((wm) => (wm.metadataJson?.thinking ?? '').trim())
                  .filter(Boolean);
                const thinkingCount = thinkingTexts.length;
                const latestThinking = thinkingTexts.length > 0 ? thinkingTexts[thinkingTexts.length - 1] : undefined;
                const lastWork = item.workMessages[item.workMessages.length - 1];
                const lastWorkTools = lastWork ? mergeToolCalls(lastWork, props.liveTools?.[lastWork.id]) : [];
                const thinkingActive = Boolean(
                  item.live &&
                    lastWork &&
                    latestThinking &&
                    lastWork.status === 'streaming' &&
                    lastWorkTools.length === 0 &&
                    !(lastWork.content ?? '').trim(),
                );
                const renderPendingQuestionId =
                  props.pendingQuestion &&
                  props.pendingQuestion.questions.length === 1 &&
                  props.pendingQuestion.questions[0]?.type === 'render'
                    ? props.pendingQuestion.questionId
                    : null;
                const turnRenderCards = item.allTools
                  .filter((t) => t.name === 'vcore_render')
                  .map((t) => ({ tool: t, data: extractRenderCardData(t) }))
                  .filter((entry): entry is { tool: UiToolCall; data: NonNullable<ReturnType<typeof extractRenderCardData>> } => entry.data !== null);
                return (
                  <Fragment key={item.turnKey}>
                  <TurnWorkFold
                    turnKey={item.turnKey}
                    tools={item.allTools}
                    thinkingCount={thinkingCount}
                    live={item.live}
                    liveFocus={item.live ? props.liveFocus : undefined}
                    resumedFromBackground={item.workMessages.some(
                      (wm) => wm.metadataJson?.resumeReason === 'background_process',
                    )}
                    latestThinking={latestThinking}
                    thinkingActive={thinkingActive}
                    interrupted={item.interrupted}
                    startedAtMs={item.startedAtMs}
                    durationMs={item.durationMs}
                    onToggle={(open, live) => {
                      // A RUNNING turn's fold: opening jumps the chat to the
                      // latest message (bottom), where the newest step is.
                      // A settled turn's fold opens in place (no jump).
                      if (!open || !live) return;
                      pinnedRef.current = true;
                      setShowJump(false);
                      window.requestAnimationFrame(() => {
                        if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
                        window.requestAnimationFrame(() => {
                          if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
                        });
                      });
                    }}
                  >
                    {item.workMessages.map((wm) => {
                      const wmTools = mergeToolCalls(wm, props.liveTools?.[wm.id]);
                      const wmThinking = (wm.metadataJson?.thinking ?? '').trim();
                      const wmStreaming = wm.status === 'streaming';
                      const wmDur =
                        typeof wm.metadataJson?.stepStartedAt === 'number' &&
                        typeof wm.metadataJson?.stepCompletedAt === 'number'
                          ? Math.max(0, wm.metadataJson.stepCompletedAt - wm.metadataJson.stepStartedAt)
                          : undefined;
                      const wmThoughtStreaming =
                        wmStreaming && !(wm.content ?? '').trim() && wmTools.length === 0;
                      return (
                        <div key={wm.id} className="space-y-1">
                          {/* A step with tools carries its thought INSIDE the
                              Activity group (same MessageThinking format), so
                              the standalone row is only for thought-only steps. */}
                          {wmThinking && wmTools.length === 0 && (
                              <MessageThinking
                                text={wmThinking}
                                isStreaming={wmThoughtStreaming}
                                durationMs={wmDur}
                                startedAt={typeof wm.metadataJson?.stepStartedAt === 'number' ? wm.metadataJson.stepStartedAt : undefined}
                              />
                          )}
                          {wmTools.length > 0 && (
                            <ToolCallsGroup
                              toolCalls={wmTools}
                              groupId={wm.id}
                              live={item.live}
                              thought={wmThinking}
                              thoughtStreaming={wmStreaming && wmTools.length === 0}
                              thoughtDurationMs={wmDur}
                              thoughtStartedAt={typeof wm.metadataJson?.stepStartedAt === 'number' ? wm.metadataJson.stepStartedAt : undefined}
                              openChange={(path, patch, id) => props.onOpenChange(path, patch, wm.id + ':' + id)}
                            />
                          )}
                        </div>
                      );
                    })}
                  </TurnWorkFold>
                  {turnRenderCards.length > 0 && (
                    <div className="pl-[44px] my-1.5 space-y-2">
                      {turnRenderCards.map(({ tool, data }) => {
                        const isPendingCard = Boolean(
                          renderPendingQuestionId &&
                            item.live &&
                            (tool.status === 'running' || tool.status === 'streaming') &&
                            data.waitForResponse,
                        );
                        return (
                          <RenderPageCard
                            key={tool.id}
                            threadId={props.threadId}
                            rawBase={rawBase}
                            title={data.title}
                            html={data.html}
                            pendingQuestionId={isPendingCard ? renderPendingQuestionId : undefined}
                            onSubmitPending={(qid, answer) => props.onAnswerQuestion(qid, [[answer]])}
                            onDismissPending={props.onDismissQuestion}
                            onSendMessage={props.plain ? undefined : (text) => props.onSend(text)}
                            statusBadge={data.statusBadge}
                            submittedText={data.submittedText}
                          />
                        );
                      })}
                    </div>
                  )}
                  </Fragment>
                );
              }
              if (item.kind === 'turn-changes') {
                return (
                  <TurnChangesBar
                    key={`changes:${item.turnKey}`}
                    turnKey={item.turnKey}
                    changes={item.changes}
                    onOpenFile={(ch) => {
                      if (ch.patch) {
                        props.onOpenChange(ch.file, ch.patch, `${ch.messageId}:${ch.toolCallId}`);
                      } else {
                        props.onOpenFilePreview(ch.file);
                      }
                    }}
                    onReview={() => {
                      const first = item.changes[0];
                      if (first?.patch) {
                        props.onOpenChange(first.file, first.patch, `${first.messageId}:${first.toolCallId}`);
                      } else if (first) {
                        props.onOpenFilePreview(first.file);
                      }
                    }}
                  />
                );
              }
              const m = item.message;
              const renderMessage = () => {
              if (isCompactionMarker(m)) {
                return <CompactionDivider key={m.id} message={m} />;
              }
              if (m.senderType === 'system') {
                const meta = (m.metadataJson ?? {}) as Record<string, any>;
                if (meta.kind === 'background_process') {
                  const stopped = meta.stoppedBy === 'user';
                  const exitCode = meta.exit;
                  const cmd = typeof meta.command === 'string' ? meta.command : '';
                  const bodyText = String(m.content ?? '').replace(/^Background process[^\n]*\n+/, '');
                  const expanded = bgExpanded.has(m.id);
                  const toggleBg = () =>
                    setBgExpanded((prev) => {
                      const next = new Set(prev);
                      if (next.has(m.id)) next.delete(m.id);
                      else next.add(m.id);
                      return next;
                    });
                  const output = bodyText.trim() || '(no output)';
                  const outLineCount = output.split(/\r?\n/).length;
                  return (
                    <div
                      key={m.id}
                      className="mx-auto my-1.5 w-full max-w-[680px] rounded-xl border px-3 py-2 text-[11px]"
                      style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
                    >
                      <button
                        type="button"
                        className="flex w-full items-center gap-1.5 text-left font-medium"
                        style={{ color: 'var(--text-muted)' }}
                        onClick={toggleBg}
                        aria-expanded={expanded}
                        title={expanded ? 'Collapse output' : 'Expand output'}
                      >
                        <span
                          className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
                            stopped ? 'bg-amber-500' : exitCode === 0 ? 'bg-emerald-500' : 'bg-red-500'
                          }`}
                        />
                        <span>
                          {stopped ? 'Background process stopped by you' : 'Background process finished'}
                        </span>
                        <span className="ml-auto flex shrink-0 items-center gap-1.5 font-mono text-[10px]">
                          {!expanded && outLineCount > 1 && (
                            <span className="font-sans opacity-80">{outLineCount} lines</span>
                          )}
                          <span>
                            exit {exitCode === null || exitCode === undefined ? '?' : String(exitCode)}
                          </span>
                          {expanded ? (
                            <ChevronDown size={12} className="shrink-0" />
                          ) : (
                            <ChevronRight size={12} className="shrink-0" />
                          )}
                        </span>
                      </button>
                      {cmd && (
                        <div
                          className="mt-0.5 truncate font-mono text-[11px]"
                          title={cmd}
                          style={{ color: 'var(--text)' }}
                        >
                          $ {cmd}
                        </div>
                      )}
                      {expanded && (
                        <pre
                          className="mt-1 m-0 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-[1.45]"
                          style={{ color: 'var(--text)' }}
                        >
                          {output}
                        </pre>
                      )}
                    </div>
                  );
                }
                return (
                  <div key={m.id} className="text-center text-[11px] text-[var(--text-muted)] py-1">
                    {m.content}
                  </div>
                );
              }
              const quotedMessage = m.replyToId
                ? messageById.get(m.replyToId) ?? null
                : null;
              const streaming = m.status === 'streaming';
              const taskMeta = (m.metadataJson as Record<string, any> | null | undefined)?.task as
                | { id?: string }
                | undefined;
              if (taskMeta?.id) {
                const liveTask = props.teamInfo?.tasks?.find((t) => t.id === taskMeta.id);
                return (
                  <TaskMessageCardRow
                    key={m.id}
                    m={m}
                    assistants={props.assistants}
                    liveStatus={liveTask?.status}
                    liveSubject={liveTask?.subject}
                  />
                );
              }
              const switchDivider = modelSwitchDividerByMsgId.get(m.id);
              return (
                <Fragment key={m.id}>
                  {switchDivider && (
                    <div
                      className="my-2 flex items-center gap-2 text-[11px] select-none"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <span className="h-px flex-1" style={{ background: 'var(--border-muted)' }} />
                      <span className="truncate">{switchDivider}</span>
                      <span className="h-px flex-1" style={{ background: 'var(--border-muted)' }} />
                    </div>
                  )}
                  <MessageRow
                    m={m}
                  hideInlineTools={item.hideInlineTools}
                  isDirect={props.isDirect}
                  isSpace={props.isSpace}
                  plain={props.plain}
                  assetTeam={props.assetTeam}
                  peerUser={props.peerUser}
                  users={props.users}
                  threadId={props.threadId}
                  rawBase={rawBase}
                  assistants={props.assistants}
                  currentUser={props.currentUser}
                  liveTools={props.liveTools[m.id]}
                  mentionNames={mentionNames}
                  channelNames={channelNames}
                  onOpenChannelByName={props.onOpenChannel ? openChannelByName : undefined}
                  onOpenFile={props.onOpenFilePreview}
                  onFileContextMenu={props.onFileContextMenu}
                  onOpenChange={props.onOpenChange}
                  onSendRenderMessage={props.plain ? undefined : (text) => props.onSend(text)}
                  quotedMessage={quotedMessage}
                  highlighted={highlightId === m.id}
                  selectMode={selectMode}
                  selected={selectedIds.has(m.id)}
                  canSelect={!streaming && !m.id.startsWith('u-') && Boolean(props.threadId)}
                  onToggleSelect={toggleSelect}
                  onReply={props.onReply}
                  onForward={openForwardDialog}
                  onEdit={props.onEditMessage}
                  onDelete={props.onDeleteMessages ? (msg) => setDeleteTargets([msg]) : undefined}
                  onUndo={setUndoConfirmId}
                  onFork={setForkConfirmId}
                  onJumpToMessage={handleJumpToMessage}
                  onOpenUserProfile={setProfileModalUser}
                  onOpenAssistantProfile={setProfileModalAssistant}
                  onOpenImage={openImageInLightbox}
                  onImageContextMenu={openImageMenu}
                  isMobile={isMobile}
                  onOpenMobileMenu={setMobileActionMenu}
                />
                </Fragment>
              );
              };
              if (!performancePrefs.virtual || turnFeed.length < 80 || m.status === 'streaming' || m.senderType === 'system' || isCompactionMarker(m)) return renderMessage();
              return <VirtualChatRow key={m.id} id={m.id} cacheKey={scrollCacheKey + ':' + m.id}
                keep={index >= turnFeed.length-12 || selectMode || highlightId === m.id}
                estimate={Math.min(720,72+Math.ceil((m.content?.length||1)/85)*21)}
                render={renderMessage}/>;
            })
          )}

          {!props.plain && waitingForJob && (
            <div role="status" className="flex items-center justify-center gap-2 py-1 text-xs text-[var(--text-muted)]">
              Waiting for background process
              <button type="button" className="underline underline-offset-2 hover:text-[var(--text)]"
                title="Keep the command running without resuming the assistant" onClick={props.onStop}>
                Cancel auto-resume
              </button>
            </div>
          )}
          {!props.plain && (waitingForUser || props.pendingQuestion) && (
            <div role="status" className="flex items-center justify-center gap-2 py-1 text-xs text-[var(--text-muted)]">
              <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />
              Waiting for user
            </div>
          )}
          {props.statusError && (
            <div
              className="p-3 rounded-xl border text-xs flex items-start justify-between gap-2"
              style={{
                borderColor: 'var(--border)',
                background: 'var(--bg-subtle)',
                color: 'var(--error)',
              }}
            >
              <span className="min-w-0 flex-1 whitespace-pre-wrap break-words leading-relaxed select-text">
                {props.statusError}
              </span>
              <button
                className="px-2.5 py-1 rounded-lg text-xs border shrink-0"
                style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                onClick={props.onOpenSettings}
              >
                Configure Backends
              </button>
            </div>
          )}
          </div>
        </div>

        {/* Soft bottom fade kept INSIDE the scroll container so it never
            covers the multi-select bar or the bottom message's hover actions
            (which clear it via extra bottom padding above). */}
        {!selectMode && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 left-0 right-0 h-5"
            style={{ background: 'linear-gradient(to bottom, transparent, var(--bg))' }}
          />
        )}

        {showJump && (
          <button
            type="button"
            onClick={() => scrollToBottom('smooth')}
            title="Jump to latest"
            aria-label="Jump to latest"
            className="absolute bottom-4 left-1/2 -translate-x-1/2 z-30 w-9 h-9 rounded-full border flex items-center justify-center oc-surface-floating text-[var(--text-muted)] hover:text-[var(--text)] hover:scale-110 transition-transform"
            style={{ borderColor: 'var(--border)' }}
          >
            <ArrowDown className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Anchor rail is pinned to the whole chat column (rootRef, which spans
          messages + composer), NOT to the scroll wrapper above - so expanding
          the todo card or the composer area does not drag the rail off the
          vertical centre of the chat. Compact (floating) chat has no rail. */}
      {props.threadId && !props.compact && (
        <MessageAnchorRail
          index={anchorIndex}
          browsing={!!browsing}
          messages={stageMessages}
          containerWidth={colWidth}
          scrollContainerRef={scrollRef}
          onJump={jumpHistory}
          onOpenSearch={() => { setSearchOpen(true); if (!anchorIndex) void loadHistory(true); }}
        />
      )}

      {selectMode && (
        <div
          className="relative z-20 flex items-center gap-2 px-3 py-1.5 border-t shrink-0"
          style={{ borderColor: 'var(--border)', background: 'var(--accent-soft)' }}
        >
          <SquareCheck className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
          <span className="text-[12px] min-w-0 truncate">
            {selectedIds.size} selected
          </span>
          <div className="flex items-center gap-1.5 ml-auto shrink-0">
            <button
              type="button"
              onClick={clearSelection}
              className="px-2 h-[24px] rounded-[4px] border bg-transparent text-[12px] hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
            >
              Cancel
            </button>
            {props.onDeleteMessages && !props.plain && (
              <button
                type="button"
                onClick={() => setDeleteTargets(deletableSelection)}
                disabled={!deletableSelection.length}
                className="inline-flex items-center gap-1.5 px-2.5 h-[24px] rounded-[4px] border text-[12px] font-medium disabled:opacity-40 transition-colors hover:bg-red-500/20"
                style={{
                  borderColor: 'rgba(239, 68, 68, 0.45)',
                  background: 'rgba(239, 68, 68, 0.12)',
                  color: '#ef4444',
                }}
              >
                <Trash2 className="w-3 h-3" />
                Delete
              </button>
            )}
            <button
              type="button"
              onClick={() => openForwardDialog(forwardableSelection)}
              disabled={!forwardableSelection.length}
              className="inline-flex items-center gap-1.5 px-2.5 h-[24px] rounded-[4px] border-0 text-[12px] font-medium disabled:opacity-40"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            >
              <Forward className="w-3 h-3" />
              Forward
            </button>
          </div>
        </div>
      )}

      {/* Assistant Picker Popover */}
      {assistantPickerOpen && (
        <div
          className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-40"
          {...assistantPickerBackdrop}
        >
          <div
            className="w-full max-w-2xl rounded-2xl border p-4 space-y-3 oc-surface-floating"
            style={{ borderColor: 'var(--border-strong)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="flex p-0.5 rounded-lg border text-xs" style={{ background: 'var(--bg)', borderColor: 'var(--border)' }}>
                  <button
                    type="button"
                    onClick={() => setAssistantPickerTab('assistants')}
                    className="px-2.5 py-1 rounded-md font-medium transition-colors"
                    style={
                      assistantPickerTab === 'assistants'
                        ? { background: 'var(--brand-soft)', color: 'var(--brand-text)', boxShadow: 'inset 0 0 0 1px var(--brand-border)' }
                        : { color: 'var(--text-muted)' }
                    }
                  >
                    Assistants ({props.assistants.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAssistantPickerTab('capabilities')}
                    className="px-2.5 py-1 rounded-md font-medium transition-colors"
                    style={
                      assistantPickerTab === 'capabilities'
                        ? { background: 'var(--brand-soft)', color: 'var(--brand-text)', boxShadow: 'inset 0 0 0 1px var(--brand-border)' }
                        : { color: 'var(--text-muted)' }
                    }
                  >
                    Tools, Skills &amp; MCP
                  </button>
                </div>
              </div>
              {assistantPickerTab === 'assistants' && (
                <input
                  autoFocus
                  className="h-7 w-56 px-2.5 rounded-lg text-xs border outline-none"
                  style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                  placeholder="Search assistants…"
                  value={assistantFilter}
                  onChange={(e) => setAssistantFilter(e.target.value)}
                />
              )}
            </div>
            {assistantPickerTab === 'capabilities' ? (
              <ThreadCapabilitiesTab
                assistant={currentAssistant ?? null}
                overrides={props.capabilityOverrides ?? {}}
                onChangeOverrides={(patch) => props.onChangeCapabilityOverrides?.(patch)}
                onResetToDefault={() => props.onResetCapabilities?.()}
                hasThread={Boolean(props.threadId)}
                section={assistantPickerSection}
                onSectionChange={setAssistantPickerSection}
              />
            ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-80 overflow-y-auto pr-1">
              {filteredAssistants.map((a) => {
                const selected = a.code === props.selectedAssistant;
                return (
                  <button
                    key={a.code}
                    className="flex items-center gap-2.5 p-2 rounded-xl text-left border transition-colors"
                    style={{
                      background: selected ? 'var(--brand-soft)' : 'var(--bg-subtle)',
                      borderColor: selected ? 'var(--brand-border)' : 'var(--border)',
                    }}
                    onClick={() => {
                      props.onSelectAssistant(a.code);
                      setAssistantPickerOpen(false);
                    }}
                  >
                    <img
                      src={a.avatar || `/assets/avatars/${a.code}.jpg`}
                      alt={a.name}
                      className="w-7 h-7 rounded-lg object-cover shrink-0 border"
                      style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-elevated)' }}
                      onError={(e) => {
                        const img = e.currentTarget;
                        const fallback = `/assets/avatars/${a.code}.jpg`;
                        if (!img.dataset.retried && !img.src.endsWith(fallback)) {
                          img.dataset.retried = '1';
                          img.src = fallback;
                        }
                      }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium truncate" style={selected ? { color: 'var(--brand-text)' } : undefined}>
                        {a.name}
                      </div>
                      <div className="text-[10px]" style={{ color: 'var(--text-dim)' }}>
                        {a.category}
                      </div>
                    </div>
                    {selected && <Check size={14} className="shrink-0" style={{ color: 'var(--brand-text)' }} />}
                  </button>
                );
              })}
            </div>
            )}
          </div>
        </div>
      )}

      {/* Composer: seamless Antigravity-style floating box. */}
      <div
        className={
          props.compact
            ? 'relative z-20 pt-1 pb-2 px-2'
            : `relative z-20 pt-1 pb-3.5 vc-chat-column ${colWidth >= 720 ? 'px-6' : 'px-3'}`
        }
        style={{ background: 'var(--bg)' }}
      >
        {props.replyTarget && (
          <div
            className="mb-1.5 flex items-start gap-2 rounded-[4px] border-l-2 px-2.5 py-1.5"
            style={{ borderColor: 'var(--accent)', background: 'var(--accent-soft)' }}
          >
            <CornerUpLeft
              className="w-3.5 h-3.5 shrink-0 mt-[2px]"
              style={{ color: 'var(--accent)' }}
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[11px] font-medium" style={{ color: 'var(--accent)' }}>
                Replying to{' '}
                {props.replyTarget.senderType === 'user'
                  ? 'yourself'
                  : props.replyTarget.senderName || 'message'}
              </div>
              <div className="truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {(props.replyTarget.content ?? '').replace(/\s+/g, ' ').trim() || 'Attachment'}
              </div>
            </div>
            <button
              type="button"
              onClick={props.onCancelReply}
              title="Cancel reply"
              aria-label="Cancel reply"
              className="shrink-0 p-0.5 rounded bg-transparent border-0 hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {props.workspaceFiles.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {props.workspaceFiles.map(path => (
              <div key={path} title={path} className="flex items-center max-w-full gap-1.5 rounded-lg border bg-[var(--bg-elevated)] px-2 py-1 text-xs">
                <button
                  className="truncate"
                  onClick={() => props.onOpenFilePreview(path)}
                  {...(props.onFileContextMenu
                    ? {
                        onContextMenu: (event: ReactMouseEvent<HTMLElement>) => {
                          event.preventDefault();
                          event.stopPropagation();
                          props.onFileContextMenu?.(event, path);
                        },
                      }
                    : {})}
                >{path}</button>
                <button aria-label={'Remove ' + path} onClick={() => props.onRemoveWorkspaceFile(path)}><X size={13}/></button>
              </div>
            ))}
          </div>
        )}
        {!props.isSpace && props.sideQuestion && (
          <div
            className="mb-2 rounded-xl border overflow-hidden shadow-lg"
            style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-popover)', color: 'var(--text)' }}
          >
            <div
              className="px-3 py-1.5 border-b flex items-center justify-between gap-2 text-[11px]"
              style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold shrink-0"
                  style={{ background: 'var(--bg-elevated)', color: 'var(--text)' }}
                >
                  /btw
                </span>
                <span className="truncate font-medium" style={{ color: 'var(--text)' }}>
                  {props.sideQuestion.question}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {props.sideQuestion.answer && props.onContinueSideQuestionAsNewChat && (
                  <button
                    type="button"
                    title="Continue as a New Conversation"
                    aria-label="Continue as a New Conversation"
                    onClick={() => void props.onContinueSideQuestionAsNewChat?.()}
                    className="p-1 rounded hover:bg-[var(--bg-hover)] transition-colors"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                      <path d="M12 14V8" />
                      <path d="M9.5 10.5 12 8l2.5 2.5" />
                    </svg>
                  </button>
                )}
                {props.sideQuestion.answer && (
                  <button
                    type="button"
                    title="Copy answer"
                    onClick={() => void navigator.clipboard?.writeText(props.sideQuestion?.answer ?? '')}
                    className="p-1 rounded hover:bg-[var(--bg-hover)] transition-colors"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <Copy size={12} />
                  </button>
                )}
                <button
                  type="button"
                  title="Dismiss side question"
                  aria-label="Dismiss side question"
                  onClick={() => props.onDismissSideQuestion?.()}
                  className="p-1 rounded hover:bg-[var(--bg-hover)] transition-colors"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
            <div className="px-3 py-2.5 text-xs max-h-60 overflow-y-auto">
              {props.sideQuestion.loading ? (
                <span className="vc-shimmer-text font-medium">Thinking…</span>
              ) : props.sideQuestion.error ? (
                <span style={{ color: 'var(--error)' }}>{props.sideQuestion.error}</span>
              ) : (
                <Markdown content={props.sideQuestion.answer || ''} />
              )}
            </div>
          </div>
        )}

        {!props.isSpace && props.activeGoal && props.activeGoal.status === 'active' && (
          <div
            className="mb-2 px-3 py-2 rounded-xl border flex items-center justify-between gap-2.5 text-xs"
            style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-subtle)', color: 'var(--text)' }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold shrink-0"
                style={{ background: 'var(--bg-elevated)', color: 'var(--text)' }}
              >
                GOAL · {props.activeGoal.round}/{props.activeGoal.maxRounds}
              </span>
              <span className="truncate" style={{ color: 'var(--text-muted)' }} title={props.activeGoal.objective}>
                {props.activeGoal.objective}
              </span>
            </div>
            <button
              type="button"
              onClick={() => props.onStopGoal?.()}
              className="px-2 py-0.5 rounded-md border text-[11px] font-medium shrink-0 hover:bg-[var(--bg-hover)] transition-colors"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
            >
              Stop goal
            </button>
          </div>
        )}

        {props.pendingQuestion &&
          !(
            props.pendingQuestion.questions.length === 1 &&
            props.pendingQuestion.questions[0]?.type === 'render' &&
            turnFeed.some(
              (item) =>
                item.kind === 'turn-fold' &&
                item.live &&
                item.allTools.some(
                  (t) =>
                    t.name === 'vcore_render' &&
                    (t.status === 'running' || t.status === 'streaming') &&
                    Boolean(extractRenderCardData(t)?.waitForResponse),
                ),
            )
          ) &&
          (!props.isTeam ||
            !props.teamRunningSlotId ||
            props.teamActiveSlot === props.teamRunningSlotId) && (
          <div className="mb-2">
            <QuestionCard
              key={props.pendingQuestion.questionId}
              pending={props.pendingQuestion}
              onSubmit={(answers) => props.onAnswerQuestion(props.pendingQuestion!.questionId, answers)}
              onDismiss={() => props.onDismissQuestion(props.pendingQuestion!.questionId)}
            />
          </div>
        )}

        {!props.isSpace && props.commandQueue.length > 0 && (
          <QueuedMessagesCard
            items={props.commandQueue}
            onSendNow={(idx) => props.onSendQueuedNow?.(idx)}
            onEdit={(idx) => props.onEditQueued?.(idx)}
            onRemove={(idx) => props.onRemoveQueued?.(idx)}
            onOpenImage={(img) => openImageInLightbox(img)}
            onOpenFile={props.onOpenFilePreview}
          />
        )}

        {props.todos && props.todos.length > 0 && props.onTodoItemAction && (
          <div className="mb-2">
            <ChatTodoCard
              todos={props.todos}
              onItemAction={props.onTodoItemAction}
              onClear={props.onClearTodos}
              onDismiss={props.onDismissTodos}
            />
          </div>
        )}

        {!props.isSpace && <BackgroundTasks threadId={props.threadId ?? null} />}

        <div className="relative">
          {(slashMenuOpen || mentionMenuOpen || fileMenuOpen || channelMenuOpen) && (
            <div className="absolute bottom-full left-0 right-0 mb-1.5 z-40">
              {slashMenuOpen && (
                <SlashCommandMenu
                  items={filteredSlashCommands}
                  activeIndex={
                    filteredSlashCommands.length
                      ? Math.min(slashActiveIndex, filteredSlashCommands.length - 1)
                      : 0
                  }
                  onHoverItem={setSlashActiveIndex}
                  onSelectItem={executeSlashCommand}
                  emptyText="No commands found."
                />
              )}
              {mentionMenuOpen && (
                <MentionMenu
                  title="Mention"
                  items={filteredMentions}
                  activeIndex={
                    filteredMentions.length
                      ? Math.min(mentionActiveIndex, filteredMentions.length - 1)
                      : 0
                  }
                  onHoverItem={setMentionActiveIndex}
                  onSelectItem={pickMention}
                  emptyText={
                    activeMentionQuery?.query
                      ? 'No assistants match.'
                      : 'Type to mention an assistant.'
                  }
                />
              )}
              {fileMenuOpen && (
                <MentionMenu
                  title="Files"
                  items={fileItems}
                  activeIndex={
                    fileItems.length ? Math.min(fileActiveIndex, fileItems.length - 1) : 0
                  }
                  onHoverItem={setFileActiveIndex}
                  onSelectItem={pickFile}
                  emptyText={
                    fileSearchLoading && fileItems.length === 0
                      ? 'Searching workspace files…'
                      : 'No workspace files match.'
                  }
                />
              )}
              {channelMenuOpen && (
                <MentionMenu
                  title="Rooms, Channels & Threads"
                  items={filteredChannels}
                  activeIndex={
                    filteredChannels.length
                      ? Math.min(channelActiveIndex, filteredChannels.length - 1)
                      : 0
                  }
                  onHoverItem={setChannelActiveIndex}
                  onSelectItem={pickChannel}
                  emptyText="No rooms, channels, or threads match."
                />
              )}
            </div>
          )}
        <div
          className={`${props.compact ? 'rounded-xl' : 'rounded-2xl'} border overflow-hidden oc-surface-raised transition-shadow ${
            dragOverComposer ? 'ring-2 ring-[var(--accent)]' : ''
          }`}
          style={{ borderColor: dragOverComposer ? 'var(--accent)' : 'var(--border-strong)', background: 'var(--bg-subtle)' }}
          onDragOver={(e) => {
            if ((!props.plain || props.uploadAttachment) && e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              setDragOverComposer(true);
            }
          }}
          onDragLeave={() => setDragOverComposer(false)}
          onDrop={(e) => {
            if (e.dataTransfer.files?.length) {
              e.preventDefault();
              setDragOverComposer(false);
              addFilesToComposer(e.dataTransfer.files);
            }
          }}
        >
          {!noAi && modelSwitchNotice && (
            <div
              className="px-3 py-1.5 border-b flex flex-wrap items-center justify-between gap-2 text-[11.5px]"
              style={{
                background: modelSwitchNotice.isLong
                  ? 'rgba(245, 158, 11, 0.08)'
                  : 'var(--bg-subtle)',
                borderColor: modelSwitchNotice.isLong
                  ? 'rgba(245, 158, 11, 0.28)'
                  : 'var(--border-muted)',
              }}
            >
              <span
                className="min-w-0 flex-1 truncate"
                style={{ color: modelSwitchNotice.isLong ? 'var(--text)' : 'var(--text-muted)' }}
              >
                Switched to <strong className="font-medium">{modelSwitchNotice.label}</strong>
                {modelSwitchNotice.providerChanged ? ` (${modelSwitchNotice.providerLabel})` : ''}
                {' - '}
                {modelSwitchNotice.providerChanged
                  ? 'Prompt cache starts cold on the next turn.'
                  : 'Prompt cache resets on the next turn.'}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                {modelSwitchNotice.isLong && props.onStartNewChatWithAssistant && (
                  <button
                    type="button"
                    className="px-2 py-0.5 rounded border text-[11px] font-medium hover:bg-[var(--bg-hover)]"
                    style={{ borderColor: 'var(--border-muted)', color: 'var(--text)' }}
                    onClick={() => props.onStartNewChatWithAssistant?.(props.selectedAssistant)}
                  >
                    New chat
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Dismiss model switch notice"
                  className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--text-muted)' }}
                  onClick={() => setModelSwitchSelection(null)}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
          {!noAi && props.execMode === 'plan' && (
            <div
              className="px-3 py-1.5 border-b flex items-center justify-between text-xs"
              style={{ background: 'var(--bg-subtle)', borderColor: 'var(--border-muted)' }}
            >
              <span style={{ color: 'var(--text-muted)' }}>
                Plan mode active - read-only + plan tools
              </span>
              <button
                className="px-2.5 py-0.5 rounded-full font-medium"
                style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                onClick={props.onApprovePlan}
              >
                Approve Plan
              </button>
            </div>
          )}

          {!noAi && props.execMode === 'ask' && (
            <div
              className="px-3 py-1.5 border-b flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px]"
              style={{ background: 'var(--bg-subtle)', borderColor: 'var(--border-muted)' }}
            >
              <span style={{ color: 'var(--text-muted)' }}>
                Ask mode is read-only Q&amp;A - no write/shell tools
              </span>
              <button
                type="button"
                className="px-2.5 py-0.5 rounded-full font-medium shrink-0"
                style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                title="Switch to Agent mode and set Tool Permissions to Ask perms so each risky tool call asks for approval"
                onClick={() => {
                  props.onExecModeChange('agent');
                  props.onPermModeChange('ask');
                }}
              >
                Enable permission prompts
              </button>
            </div>
          )}

          <div className="p-2.5 sm:p-3 space-y-2 sm:space-y-2.5">
            {uploadError&&<div role="alert">{uploadError}</div>}
            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {attachments.map((att) => (
                  <div
                    key={att.id}
                    className="relative group rounded-lg border overflow-hidden flex items-center gap-1.5"
                    style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)' }}
                    title={att.file.name}
                  >
                    {att.previewUrl ? (
                      <div className="flex flex-col items-stretch">
                        <button
                          type="button"
                          onClick={() => openImageInLightbox({ src: att.previewUrl!, alt: att.file.name })}
                          onContextMenu={(e) =>
                            openImageMenu(e, { src: att.previewUrl!, alt: att.file.name })
                          }
                          className="block cursor-zoom-in"
                          title={`Preview ${att.file.name}`}
                        >
                          <img src={att.previewUrl} alt={att.file.name} className="w-14 h-14 object-cover block" />
                        </button>
                        <span
                          className="max-w-[96px] truncate px-1.5 pb-1 pt-0.5 text-[9.5px] font-mono leading-tight"
                          style={{ color: 'var(--text-muted)' }}
                          title={att.file.name}
                        >
                          {att.file.name}
                        </span>
                      </div>
                    ) : (
                      <div className="px-2.5 py-1.5 flex items-center gap-1.5 text-[11px] max-w-[180px]">
                        <FileText size={13} className="shrink-0 text-[var(--text-muted)]" />
                        <span className="truncate">{att.file.name}</span>
                      </div>
                    )}
                    <button
                      type="button"
                      aria-label={`Remove ${att.file.name}`}
                      onClick={() => removeAttachment(att.id)}
                      className="w-4 h-4 rounded-full flex items-center justify-center absolute top-0.5 right-0.5 opacity-85 hover:opacity-100"
                      style={{ background: 'rgba(0,0,0,0.72)', color: '#fff' }}
                    >
                      <X size={10} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="relative">
              {composerOverlay.active && (
                <div
                  ref={composerOverlayRef}
                  style={{ textIndent: leadingCommand ? 18 : 0 }}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words text-[13px] leading-[1.5] min-h-12 text-[var(--text)]"
                >
                  {leadingCommand && (
                    <span className="absolute left-0 top-[2px] p-px rounded-[4px] bg-[var(--brand-soft)] text-[var(--brand-text)]">
                      <CommandIcon name={leadingCommand} />
                    </span>
                  )}
                  {(() => {
                    let offset = 0;
                    return composerOverlay.parts.map((part) => {
                      const start = offset;
                      offset += part.text.length;
                      return part.kind !== 'text' ? (
                        <span
                          key={start}
                          className="rounded-[5px]"
                          style={
                            part.kind === 'slash'
                              ? {
                                  background: 'color-mix(in srgb, #8b5cf6 18%, transparent)',
                                  boxShadow: 'inset 0 0 0 1px color-mix(in srgb, #8b5cf6 44%, transparent)',
                                  color: '#a78bfa',
                                }
                              : part.kind === 'file'
                                ? {
                                    background: 'color-mix(in srgb, var(--warning, #f59e0b) 15%, transparent)',
                                    boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--warning, #f59e0b) 40%, transparent)',
                                    color: 'var(--warning, #f59e0b)',
                                  }
                                : part.kind === 'channel'
                                  ? {
                                      background: 'color-mix(in srgb, #10b981 16%, transparent)',
                                      boxShadow: 'inset 0 0 0 1px color-mix(in srgb, #10b981 42%, transparent)',
                                      color: '#10b981',
                                    }
                                  : {
                                      background: 'color-mix(in srgb, var(--accent) 18%, transparent)',
                                      boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--accent) 42%, transparent)',
                                      color: 'var(--accent)',
                                    }
                          }
                        >
                          {part.text}
                        </span>
                      ) : (
                        <span key={start}>{part.text}</span>
                      );
                    });
                  })()}
                  {'\u200b'}
                </div>
              )}
              <textarea
                ref={composerRef}
                data-composer-input
                spellCheck={prefs.composerSpellcheck}
                className="relative w-full bg-transparent outline-none resize-none text-[13px] leading-[1.5] min-h-[38px] sm:min-h-12"
                style={
                  composerOverlay.active
                    ? { color: 'transparent', caretColor: 'var(--text)', textIndent: leadingCommand ? 18 : 0 }
                    : undefined
                }
                onScroll={(e) => {
                  if (composerOverlayRef.current) {
                    composerOverlayRef.current.scrollTop = e.currentTarget.scrollTop;
                  }
                }}
                placeholder={
                  props.placeholder ??
                  (props.isSpace
                    ? 'Write a note, ! for files, or paste files to save them here...'
                    : props.isDirect
                    ? props.compact
                      ? `Message ${props.peerUser?.displayName || props.peerUser?.username || 'user'}…`
                      : `Message ${props.peerUser?.displayName || props.peerUser?.username || 'user'}… (Enter to send, Shift+Enter for new line)`
                    : props.compact
                      ? 'Ask anything… (@ assistants · # rooms · / commands)'
                      : 'Ask anything…  (/ commands · @ assistants · # rooms · ! files)')
                }
                value={props.composerText}
                onChange={(e) => {
                  props.onComposerTextChange(e.target.value);
                  setCaretPos(e.target.selectionStart ?? e.target.value.length);
                }}
                onSelect={(e) =>
                  setCaretPos(e.currentTarget.selectionStart ?? e.currentTarget.value.length)
                }
                onFocus={() => setComposerFocused(true)}
                onBlur={() => setComposerFocused(false)}
                onPaste={handleComposerPaste}
                onKeyDown={(e) => {
                  const el = e.currentTarget;
                  // Slash / mention / file menus take priority over history
                  // navigation and sending (DPCORE keyboard contract).
                  if (!e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
                    if (slashMenuOpen) {
                      const action = resolveSlashMenuKey(e.key, filteredSlashCommands.length > 0);
                      if (action === 'dismiss') {
                        e.preventDefault();
                        setSlashDismissedFor(props.composerText);
                        return;
                      }
                      if (action === 'down') {
                        e.preventDefault();
                        setSlashActiveIndex((p) => (p + 1) % filteredSlashCommands.length);
                        return;
                      }
                      if (action === 'up') {
                        e.preventDefault();
                        setSlashActiveIndex(
                          (p) => (p - 1 + filteredSlashCommands.length) % filteredSlashCommands.length,
                        );
                        return;
                      }
                      if (action === 'accept') {
                        e.preventDefault();
                        const pick =
                          filteredSlashCommands[
                            Math.min(slashActiveIndex, filteredSlashCommands.length - 1)
                          ];
                        if (pick) executeSlashCommand(pick);
                        return;
                      }
                    }
                    if (mentionMenuOpen) {
                      const action = resolveMentionMenuKey(e.key, filteredMentions.length > 0);
                      if (action === 'dismiss') {
                        e.preventDefault();
                        setDismissedMentionToken(mentionTokenKey);
                        return;
                      }
                      if (action === 'down' && filteredMentions.length > 0) {
                        e.preventDefault();
                        setMentionActiveIndex((p) => (p + 1) % filteredMentions.length);
                        return;
                      }
                      if (action === 'up' && filteredMentions.length > 0) {
                        e.preventDefault();
                        setMentionActiveIndex(
                          (p) => (p - 1 + filteredMentions.length) % filteredMentions.length,
                        );
                        return;
                      }
                      if (action === 'accept' && filteredMentions.length > 0) {
                        e.preventDefault();
                        const pick =
                          filteredMentions[Math.min(mentionActiveIndex, filteredMentions.length - 1)];
                        if (pick) pickMention(pick);
                        return;
                      }
                    }
                    if (fileMenuOpen) {
                      const action = resolveMentionMenuKey(e.key, fileItems.length > 0);
                      if (action === 'dismiss') {
                        e.preventDefault();
                        setDismissedFileToken(fileTokenKey);
                        return;
                      }
                      if (action === 'down' && fileItems.length > 0) {
                        e.preventDefault();
                        setFileActiveIndex((p) => (p + 1) % fileItems.length);
                        return;
                      }
                      if (action === 'up' && fileItems.length > 0) {
                        e.preventDefault();
                        setFileActiveIndex((p) => (p - 1 + fileItems.length) % fileItems.length);
                        return;
                      }
                      if (action === 'accept' && fileItems.length > 0) {
                        e.preventDefault();
                        const pick = fileItems[Math.min(fileActiveIndex, fileItems.length - 1)];
                        if (pick) pickFile(pick);
                        return;
                      }
                    }
                    if (channelMenuOpen) {
                      const action = resolveMentionMenuKey(e.key, filteredChannels.length > 0);
                      if (action === 'dismiss') {
                        e.preventDefault();
                        setDismissedChannelToken(channelTokenKey);
                        return;
                      }
                      if (action === 'down' && filteredChannels.length > 0) {
                        e.preventDefault();
                        setChannelActiveIndex((p) => (p + 1) % filteredChannels.length);
                        return;
                      }
                      if (action === 'up' && filteredChannels.length > 0) {
                        e.preventDefault();
                        setChannelActiveIndex(
                          (p) => (p - 1 + filteredChannels.length) % filteredChannels.length,
                        );
                        return;
                      }
                      if (action === 'accept' && filteredChannels.length > 0) {
                        e.preventDefault();
                        const pick =
                          filteredChannels[Math.min(channelActiveIndex, filteredChannels.length - 1)];
                        if (pick) pickChannel(pick);
                        return;
                      }
                    }
                  }
                  const shouldSendOnEnter =
                    prefs.sendShortcut === 'ctrl-enter'
                      ? e.key === 'Enter' && (e.ctrlKey || e.metaKey)
                      : e.key === 'Enter' && !e.shiftKey;
                  const shouldSendAlt = matchesShortcut(
                    e.nativeEvent,
                    readShortcuts().submitPromptAlt,
                  );
                  if (shouldSendOnEnter || shouldSendAlt) {
                    e.preventDefault();
                    historyIdxRef.current = -1;
                    try {
                      window.localStorage.removeItem(draftKey);
                    } catch {
                      // ignore
                    }
                    void sendAndPin();
                    return;
                  }
                  if (e.key === 'ArrowUp' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                    const beforeCursor = el.value.slice(0, el.selectionStart ?? 0);
                    if (!beforeCursor.includes('\n') && sentPrompts.length > 0) {
                      e.preventDefault();
                      if (historyIdxRef.current === -1) {
                        historyDraftRef.current = el.value;
                        historyIdxRef.current = sentPrompts.length - 1;
                      } else if (historyIdxRef.current > 0) {
                        historyIdxRef.current -= 1;
                      }
                      const nextText = sentPrompts[historyIdxRef.current] ?? '';
                      props.onComposerTextChange(nextText);
                      window.requestAnimationFrame(() => {
                        if (composerRef.current) {
                          composerRef.current.selectionStart = composerRef.current.selectionEnd = 0;
                        }
                      });
                    }
                    return;
                  }
                  if (e.key === 'ArrowDown' && !e.shiftKey && !e.ctrlKey && !e.metaKey && historyIdxRef.current !== -1) {
                    const afterCursor = el.value.slice(el.selectionEnd ?? el.value.length);
                    if (!afterCursor.includes('\n')) {
                      e.preventDefault();
                      if (historyIdxRef.current < sentPrompts.length - 1) {
                        historyIdxRef.current += 1;
                        const nextText = sentPrompts[historyIdxRef.current] ?? '';
                        props.onComposerTextChange(nextText);
                      } else {
                        historyIdxRef.current = -1;
                        props.onComposerTextChange(historyDraftRef.current);
                      }
                    }
                  }
                }}
              />
            </div>

            {recordingAudio && (
              <AudioRecordBar
                activeProviderId={currentProvider?.id}
                capabilities={voiceCapabilities}
                canAttachAudio={!props.plain || Boolean(props.uploadAttachment)}
                onAttachAudio={(file) => addFilesToComposer([file])}
                onOpenSettings={props.onOpenSettings}
                onTranscribed={(text, autoSend) => {
                  const trimmed = text.trim();
                  if (!trimmed) return;
                  if (autoSend && attachments.length === 0) {
                    const combined = props.composerText.trim()
                      ? `${props.composerText.trim()} ${trimmed}`
                      : trimmed;
                    props.onComposerTextChange('');
                    void sendAndPin(combined);
                    return;
                  }
                  const el = composerRef.current;
                  const cur = props.composerText;
                  const start = el?.selectionStart ?? cur.length;
                  const end = el?.selectionEnd ?? cur.length;
                  const before = cur.slice(0, start);
                  const after = cur.slice(end);
                  const lead = before && !/\s$/.test(before) ? ' ' : '';
                  const trail = after && !/^\s/.test(after) ? ' ' : '';
                  const next = `${before}${lead}${trimmed}${trail}${after}`;
                  const nextPos = before.length + lead.length + trimmed.length;
                  props.onComposerTextChange(next);
                  focusComposerAt(nextPos);
                }}
                onClose={() => setRecordingAudio(false)}
              />
            )}

            <div className="flex items-center justify-between gap-1.5 text-xs">
              <div className={`flex items-center gap-0.5 min-w-0 flex-1 ${isMobile ? 'vc-scroll-x-clean py-0.5' : ''}`}>
              {(!props.plain || props.uploadAttachment) && (
                <>
                  <input
                    ref={attachInputRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files) addFilesToComposer(e.target.files);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    className="h-7 w-7 rounded-lg flex items-center justify-center border border-transparent hover:bg-[var(--bg-hover)] hover:text-[var(--text)] transition-colors shrink-0"
                    style={{ color: 'var(--text-muted)' }}
                    onClick={() => attachInputRef.current?.click()}
                    title="Attach files or images (or paste with Ctrl+V)"
                    aria-label="Attach files or images"
                  >
                    <Paperclip size={14} />
                  </button>
                </>
              )}
              {!isMobile && (
                <EmojiPickerButton
                  appearance="ghost"
                  onSelect={(emoji) => {
                    const el = composerRef.current;
                    const text = props.composerText;
                    const start = el?.selectionStart ?? text.length;
                    const end = el?.selectionEnd ?? text.length;
                    const next = `${text.slice(0, start)}${emoji}${text.slice(end)}`;
                    props.onComposerTextChange(next);
                    const nextPos = start + emoji.length;
                    window.requestAnimationFrame(() => {
                      const node = composerRef.current;
                      if (!node) return;
                      node.focus();
                      node.setSelectionRange(nextPos, nextPos);
                      setCaretPos(nextPos);
                    });
                  }}
                />
              )}
              {!noAi && props.canRedo && props.onRedoMessage && (
                <button
                  type="button"
                  onClick={props.onRedoMessage}
                  title="Redo last undone message"
                  aria-label="Redo last undone message"
                  className="h-7 w-7 rounded-lg flex items-center justify-center border border-transparent hover:bg-[var(--bg-hover)] transition-colors shrink-0"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <Redo2 size={13} />
                </button>
              )}
              {!noAi && (
                <span
                  aria-hidden="true"
                  className="h-3.5 w-px mx-1 shrink-0"
                  style={{ background: 'var(--border-strong)' }}
                />
              )}
              {!noAi && props.compact && props.teamInfo?.owner !== false && (
                <ModePermissionPicker
                  execMode={props.execMode}
                  permMode={props.permMode}
                  onExecModeChange={props.onExecModeChange}
                  onPermModeChange={props.onPermModeChange}
                />
              )}
              {!noAi && !props.compact && (
                <>
                  <button
                    type="button"
                    className="h-7 px-1.5 rounded-lg flex items-center gap-1.5 border border-transparent hover:bg-[var(--bg-hover)] transition-colors min-w-0 shrink max-w-[130px]"
                    onClick={() => {
                      if (props.teamChannel && props.onOpenEditTeam) {
                        props.onOpenEditTeam();
                      } else {
                        setAssistantPickerOpen(true);
                      }
                    }}
                    title={
                      props.teamChannel
                        ? `Edit Team Assistants (${currentAssistant?.name || 'Assistant'})`
                        : `Switch Assistant (${currentAssistant?.name || 'Assistant'})`
                    }
                  >
                    {currentAssistant && (
                      <img
                        src={currentAssistant.avatar || `/assets/avatars/${currentAssistant.code}.jpg`}
                        alt=""
                        className="w-4 h-4 rounded-[4px] object-cover shrink-0"
                        style={{ background: 'var(--bg-elevated)' }}
                        onError={(e) => {
                          const fallback = `/assets/avatars/${currentAssistant.code}.jpg`;
                          if (!e.currentTarget.src.endsWith(fallback)) {
                            e.currentTarget.src = fallback;
                          }
                        }}
                      />
                    )}
                    <span className="truncate">{currentAssistant?.name || 'Assistant'}</span>
                  </button>

                  {props.teamInfo?.owner===false ? (
                    <span className="text-xs truncate shrink-0 px-1" style={{color:'var(--text-muted)'}} title="Uses the host model and team workspace">
                      {props.teamInfo.hostName} · {props.teamInfo.write?'Host approval':'Read-only'}
                    </span>
                  ) : (
                    <>
                      <ModelPicker {...props} onSelectProviderId={handleModelSwitchSelect} appearance="ghost" openSignal={modelPickerOpenSignal} />
                      <ModePermissionPicker
                        execMode={props.execMode}
                        permMode={props.permMode}
                        onExecModeChange={props.onExecModeChange}
                        onPermModeChange={props.onPermModeChange}
                      />
                    </>
                  )}
                </>
              )}
              </div>

              <div className="shrink-0 flex items-center gap-1">
                {!noAi && !props.plain && (
                  <ContextUsageIndicator
                    messages={props.messages}
                    tokenUsage={props.tokenUsage ?? null}
                    contextLimit={contextLimit}
                    onOpenPanel={props.onOpenContextPanel}
                    size={16}
                  />
                )}
                <button
                  type="button"
                  onClick={() => setRecordingAudio((v) => !v)}
                  className="w-7 h-7 rounded-lg flex items-center justify-center border border-transparent transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text)] shrink-0"
                  style={
                    recordingAudio
                      ? {
                          borderColor: 'rgba(239, 68, 68, 0.45)',
                          background: 'rgba(239, 68, 68, 0.14)',
                          color: '#ef4444',
                        }
                      : {
                          color: 'var(--text-muted)',
                        }
                  }
                  title={recordingAudio ? 'Stop recording audio (Esc)' : 'Record audio (Alt+M)'}
                  aria-label={recordingAudio ? 'Stop recording audio' : 'Record audio'}
                  aria-pressed={recordingAudio}
                >
                  <Mic size={14} />
                </button>
                {!noAi && !props.plain && (
                  <button
                    type="button"
                    onClick={() => {
                      setRecordingAudio(false);
                      setVoiceModeOpen(true);
                    }}
                    className="w-7 h-7 rounded-lg flex items-center justify-center border border-transparent transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text)] shrink-0"
                    style={{ color: 'var(--text-muted)' }}
                    title="Start voice mode (Alt+V)"
                    aria-label="Start voice mode"
                  >
                    <VoiceModeIcon size={14} />
                  </button>
                )}
                {!noAi && props.isStreaming ? (
                  <>
                    {(props.composerText.trim().length > 0 || attachments.length > 0) && (
                      <button
                        disabled={uploadingAttach}
                        className="w-7 h-7 rounded-full flex items-center justify-center transition-colors disabled:opacity-40 shrink-0 ml-0.5"
                        style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                        onClick={() => void sendAndPin()}
                        title="Queue message (sends when current turn finishes)"
                        aria-label="Queue message"
                      >
                        {uploadingAttach ? <Loader2 size={13} className="animate-spin" /> : <ArrowUp size={14} />}
                      </button>
                    )}
                    <button
                      className="w-7 h-7 rounded-full flex items-center justify-center sendbox-stop-button shrink-0 ml-0.5"
                      style={{ border: '1px solid var(--border)', color: 'var(--text)' }}
                      onClick={props.onStop}
                      title="Stop"
                      aria-label="Stop"
                    >
                      <Square size={11} />
                    </button>
                  </>
                ) : (
                  <button
                    disabled={uploadingAttach}
                    className="w-7 h-7 rounded-full flex items-center justify-center transition-colors disabled:opacity-40 shrink-0 ml-0.5"
                    style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                    onClick={() => void sendAndPin()}
                    title="Send"
                    aria-label="Send"
                  >
                    {uploadingAttach ? <Loader2 size={13} className="animate-spin" /> : <ArrowUp size={14} />}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
        </div>
      </div>

      {voiceModeOpen && !noAi && !props.plain && (
        <VoiceModeOverlay
          threadId={props.threadId}
          assistant={currentAssistant}
          provider={currentProvider}
          messages={props.messages}
          liveTools={props.liveTools}
          liveFocus={props.liveFocus}
          isStreaming={props.isStreaming}
          statusError={props.statusError}
          capabilities={voiceCapabilities}
          onSend={(spokenText) => void sendAndPin(spokenText)}
          onStop={props.onStop}
          onOpenSettings={props.onOpenSettings}
          onClose={() => setVoiceModeOpen(false)}
        />
      )}

      {forwardTargets.length > 0 && props.threadId && (
        <ForwardMessageDialog
          sourceThreadId={props.threadId}
          messages={forwardTargets}
          onConfirm={(threadIds, messageIds, comment) =>
            props.onForwardMessages(messageIds, threadIds, comment)
          }
          onOpenThread={props.onOpenThread}
          onClose={() => {
            setForwardTargets([]);
            clearSelection();
          }}
        />
      )}

      {undoConfirmId && (
        <ConfirmUndoDialog
          threadId={props.threadId}
          messageId={undoConfirmId}
          onConfirm={(revertFiles) => props.onUndoMessage(undoConfirmId, revertFiles)}
          onClose={() => setUndoConfirmId(null)}
        />
      )}

      {deleteTargets.length > 0 && props.onDeleteMessages && (
        <DeleteMessagesDialog
          messages={deleteTargets}
          isShared={Boolean(props.isDirect || props.isTeam)}
          currentUserId={props.currentUser?.id ?? null}
          onConfirm={async (scope) => {
            const ok = await props.onDeleteMessages!(
              deleteTargets.map((m) => m.id),
              scope,
            );
            if (ok) clearSelection();
            return ok;
          }}
          onClose={() => setDeleteTargets([])}
        />
      )}

      {forkConfirmId && (
        <ConfirmDialog
          title="Fork chat here?"
          message="A new chat will be created with the full history up to (and including) this message. The current chat stays unchanged. A long chat can take a few seconds to copy - this dialog stays open until it is done."
          confirmText="Fork"
          onYes={() => props.onForkMessage(forkConfirmId)}
          onNo={() => setForkConfirmId(null)}
        />
      )}

      {profileModalUser && (
        <UserProfileCard
          user={profileModalUser}
          onClose={() => setProfileModalUser(null)}
        />
      )}

      {profileModalAssistant && (
        <AssistantProfileCard
          assistant={profileModalAssistant}
          onNewChat={(code) => {
            if (props.onStartNewChatWithAssistant) {
              props.onStartNewChatWithAssistant(code);
            } else {
              props.onSelectAssistant(code);
            }
          }}
          onClose={() => setProfileModalAssistant(null)}
        />
      )}

      <ImageLightbox image={lightboxImage} onClose={() => setLightboxImage(null)} />
      <ImageContextMenu menu={imageMenu} onClose={() => setImageMenu(null)} />

      {/* Q&A search panel (DPCORE minimap search parity): opened from the left
          anchor rail's search button or Ctrl/Cmd+F. */}
      {/* Same as the anchor rail: the floating chat keeps the panel clean (web
          `{!isFloating && <MinimapSearchPanel .../>}`). */}
      {props.threadId && !props.compact && (
        <MinimapSearchPanel
          index={anchorIndex}
          threadId={props.threadId}
          messages={props.messages}
          open={searchOpen}
          onOpen={() => { setSearchOpen(true); if (!anchorIndex) void loadHistory(true); }}
          onClose={() => setSearchOpen(false)}
          getAnchorRect={getSearchAnchorRect}
          onJump={jumpHistory}
        />
      )}

      {helpOpen && (
        <div
          className="fixed inset-0 z-[300] flex items-center justify-center bg-black/50 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setHelpOpen(false);
          }}
        >
          <div
            className="w-full max-w-md max-h-[70vh] flex flex-col rounded-xl border shadow-2xl overflow-hidden"
            style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-popover)' }}
          >
            <div
              className="flex items-center justify-between gap-2 px-3 py-2 border-b"
              style={{ borderColor: 'var(--border)' }}
            >
              <div className="text-xs font-semibold">Commands</div>
              <button
                type="button"
                onClick={() => setHelpOpen(false)}
                aria-label="Close"
                className="p-1 rounded-md hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-muted)' }}
              >
                <X size={13} />
              </button>
            </div>
            <div className="overflow-y-auto p-1.5 space-y-0.5">
              {slashCommands.map((cmd) => (
                <div
                  key={cmd.key}
                  className="flex items-start gap-2.5 px-2 py-1.5 rounded-lg hover:bg-[var(--bg-hover)]"
                >
                  <span
                    className="inline-flex items-center gap-1 font-mono text-[11.5px] font-medium shrink-0"
                    style={{ color: 'var(--brand-text)' }}
                  >
                    <CommandIcon name={cmd.key} size={13} />{cmd.label}
                  </span>
                  <span className="text-[11px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                    {cmd.description}
                  </span>
                </div>
              ))}
            </div>
            <div
              className="border-t px-3 py-2 text-[10.5px] leading-snug"
              style={{ borderColor: 'var(--border)', color: 'var(--text-dim)' }}
            >
              Type <span className="font-mono">@</span> to mention an assistant, and{' '}
              <span className="font-mono">!</span> to reference a workspace file.
            </div>
          </div>
        </div>
      )}

      {mobileActionMenu && typeof document !== 'undefined' && createPortal(
        (() => {
          const { m, displayName, isMine, canEdit, canDelete, startEdit } = mobileActionMenu;
          const isDeleted = Boolean(m.deletedAt);
          const isUser = m.senderType === 'user';
          const isAssistant = m.senderType === 'assistant';
          const modelLabel = !isUser && !isDeleted ? m.metadataJson?.model : undefined;
          const excerpt = isDeleted
            ? 'This message was deleted.'
            : (m.content ?? '').replace(/\s+/g, ' ').trim() || 'Attachment / tool output';
          const runAndClose = (fn: () => void) => {
            closeMobileActionMenu();
            fn();
          };
          const rowCls =
            'w-full min-h-[44px] px-3.5 py-2.5 flex items-center gap-3 text-[13.5px] font-medium text-left rounded-xl hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)] transition-colors';
          return (
            <div
              className="fixed inset-0 z-[1060] flex items-end sm:items-center justify-center p-0 sm:p-4"
              style={{ background: 'rgba(0,0,0,0.58)', backdropFilter: 'blur(2px)' }}
              {...mobileActionBackdrop}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label="Message actions"
                className="w-full sm:max-w-sm rounded-t-2xl sm:rounded-2xl border shadow-2xl overflow-hidden pb-[max(0.75rem,env(safe-area-inset-bottom))]"
                style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
              >
                <div
                  className="px-4 py-3 border-b flex items-start justify-between gap-3"
                  style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      <span className="font-semibold" style={{ color: 'var(--text)' }}>{displayName}</span>
                      <span>·</span>
                      <span>{fmtHoverTime(m.createdAt)}</span>
                      {modelLabel && (
                        <span
                          className="px-1.5 py-0.5 rounded-full border text-[10px] truncate max-w-[130px]"
                          style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)' }}
                        >
                          {modelLabel}
                        </span>
                      )}
                    </div>
                    <div className="text-xs line-clamp-2" style={{ color: 'var(--text-muted)' }}>
                      {excerpt}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="Close"
                    onClick={closeMobileActionMenu}
                    className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <X size={16} />
                  </button>
                </div>

                <div className="p-2 space-y-0.5">
                  {!isDeleted && (m.content ?? '').length > 0 && (
                    <button
                      type="button"
                      className={rowCls}
                      onClick={() =>
                        runAndClose(() => {
                          void navigator.clipboard
                            ?.writeText(m.content ?? '')
                            .then(() => toast.success('Copied to clipboard'))
                            .catch(() => undefined);
                        })
                      }
                    >
                      <Copy size={16} style={{ color: 'var(--text-muted)' }} />
                      <span>Copy text</span>
                    </button>
                  )}
                  {!props.plain && !isDeleted && (
                    <button
                      type="button"
                      className={rowCls}
                      onClick={() => runAndClose(() => props.onReply(m))}
                    >
                      <CornerUpLeft size={16} style={{ color: 'var(--text-muted)' }} />
                      <span>Reply</span>
                    </button>
                  )}
                  {!props.plain && !isDeleted && (
                    <button
                      type="button"
                      className={rowCls}
                      onClick={() => runAndClose(() => openForwardDialog([m]))}
                    >
                      <Forward size={16} style={{ color: 'var(--text-muted)' }} />
                      <span>Forward</span>
                    </button>
                  )}
                  {!props.plain && !isDeleted && !m.id.startsWith('u-') && Boolean(props.threadId) && (
                    <button
                      type="button"
                      className={rowCls}
                      onClick={() => runAndClose(() => toggleSelect(m))}
                    >
                      <SquareCheck size={16} style={{ color: 'var(--text-muted)' }} />
                      <span>Select multiple</span>
                    </button>
                  )}
                  {canEdit && (
                    <button
                      type="button"
                      className={rowCls}
                      onClick={() => runAndClose(startEdit)}
                    >
                      <Pencil size={16} style={{ color: 'var(--text-muted)' }} />
                      <span>Edit message</span>
                    </button>
                  )}
                  {!props.plain && !isDeleted && (isUser || isAssistant) && !props.isDirect && !props.isSpace && (
                    <button
                      type="button"
                      className={rowCls}
                      onClick={() => runAndClose(() => setForkConfirmId(m.id))}
                    >
                      <GitFork size={16} style={{ color: 'var(--text-muted)' }} />
                      <span>Fork chat from here</span>
                    </button>
                  )}
                  {!props.plain && !isDeleted && isMine && !props.isDirect && !props.isSpace && (
                    <button
                      type="button"
                      className={rowCls}
                      onClick={() => runAndClose(() => setUndoConfirmId(m.id))}
                    >
                      <RotateCcw size={16} style={{ color: 'var(--text-muted)' }} />
                      <span>Undo to this message</span>
                    </button>
                  )}
                  {canDelete && (
                    <div className="pt-1 mt-1 border-t" style={{ borderColor: 'var(--border)' }}>
                      <button
                        type="button"
                        className={rowCls}
                        style={{ color: 'var(--error)' }}
                        onClick={() => runAndClose(() => setDeleteTargets([m]))}
                      >
                        <Trash2 size={16} />
                        <span>Delete</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })(),
        document.body,
      )}
    </div>
  );
}
