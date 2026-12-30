import { useKeyedState } from '../lib/use-keyed-state';
import { sortedCopy } from '../lib/array-order';
import { useCommittedRef } from '../lib/use-committed-ref';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Bot, ExternalLink, FolderTree, Loader2, MessageSquarePlus, RefreshCw, Users, X } from 'lucide-react';
import { AssistantProfileCard } from '../components/AssistantProfileCard';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ExplorerPanel } from '../components/ExplorerPanel';
import { UserProfileCard } from '../components/UserProfileCard';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import type { AssistantDto, ThreadDto, UserDto } from '../lib/api';
import type { Info } from './Rooms';
import type { RoomChatBridge, RoomTarget } from './Entry';
import { ThreadPicker } from './ThreadPicker';
import { RoomFiles } from './RoomFiles';

const PRESENCE_DOT: Record<string, string> = {
  online: '#22c55e',
  idle: '#f59e0b',
  dnd: '#ef4444',
  offline: '#6b7280',
};
const PRESENCE_LABEL: Record<string, string> = {
  online: 'Online',
  idle: 'Idle',
  dnd: 'Do Not Disturb',
  offline: 'Offline',
};

/** Small centred placeholder for the panel's empty / loading states (web `PanelNotice`). */
function Notice({
  icon,
  title,
  body,
  action,
}: {
  icon: ReactNode;
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div className="rs-notice">
      <span className="rs-notice-icon">{icon}</span>
      <strong>{title}</strong>
      <p>{body}</p>
      {action}
    </div>
  );
}

/** One 28px square icon button of the panel toolbar (web `PanelIconButton`). */
function IconBtn({
  title,
  onClick,
  disabled,
  active,
  children,
}: {
  title: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={'rs-iconbtn' + (active ? ' chosen' : '')}
      title={title}
      aria-label={title}
      aria-pressed={active || undefined}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export type RoomPanelProps = {
  info: Info;
  /** The app's chat bridge: the REAL compact ChatStage + thread controls. */
  chat?: RoomChatBridge;
  team: boolean;
  general: boolean;
  target: RoomTarget;
  tab: 'chat' | 'about';
  onTab: (tab: 'chat' | 'about') => void;
  /** Collapse the panel (the header's X, same as web's card close button). */
  onClose?: () => void;
  /** Room asset address (`studio~via~<room>` or the team id): the room's shared
   *  files panel reads it. */
  address: string;
  /** The room's "chat to everyone" rendered with the compact ChatStage (app
   *  bridge present): studio posts, no cowork thread. */
  roomFeed?: ReactNode;
  /** Fallback post list when the app bridge is absent (standalone render). */
  roomPosts: ReactNode;
};

/**
 * The room's right chat panel (Cowork web `panel-chat.tsx` + resident card
 * parity):
 *   - header: avatar + name + handle + Working/Idle chip (or presence chip)
 *   - Chat | About tabs
 *   - Chat: the thread toolbar (picker, new chat, reload, rename, delete, open
 *     in the full chat) above the SAME ChatStage the main view uses, compact
 *   - About: the assistant / person profile
 * Clicking a resident decides WHICH conversation the panel hosts; the chat
 * itself is never re-implemented here.
 */
export function RoomPanel({ info, chat, team, general, target, onClose, address, roomFeed, roomPosts }: RoomPanelProps) {
  const [confirmDelete, setConfirmDelete] = useState<ThreadDto | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const closeProfile = () => setProfileOpen(false);
  const roomInfoBackdrop = useBackdropDismiss(closeProfile);
  useEffect(() => {
    if (!profileOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setProfileOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [profileOpen]);
  /** The floating files overlay (web `useChatFiles`: belongs to ONE thread, so
   *  it closes itself whenever the panel switches conversation or resident). */
  const [filesTab, setFilesTab] = useState<'workspace' | 'shared'>('workspace');

  const activeId = chat?.activeThreadId ?? null;
  const activeThread = chat?.threads.find((t) => t.id === activeId) ?? null;

  const bot = target.kind === 'assistant' ? info.assistants.find((b) => b.id === target.id) : undefined;
  const canChatWithTarget = target.kind !== 'assistant' || bot?.canChat !== false;
  const chatAssistants = chat?.assistants;
  const chatThreads = chat?.threads;
  const botCode = bot?.code;
  const asst: AssistantDto | undefined = useMemo(() => {
    if (target.kind !== 'assistant' || !chatAssistants) return undefined;
    return (
      chatAssistants.find((a) => `a:${a.id}` === target.id) ??
      chatAssistants.find((a) => a.code === (botCode ?? target.code)) ??
      undefined
    );
  }, [target, chatAssistants, botCode]);
  const person: UserDto | undefined =
    target.kind === 'user' && chat ? chat.users.find((u) => u.id === target.id) : undefined;

  const asstCode = asst?.code;
  /** The caller's chats with the selected assistant (newest first). */
  const assistantThreads = useMemo(() => {
    if (target.kind !== 'assistant' || !chatThreads) return [] as ThreadDto[];
    const code = asstCode ?? botCode;
    if (!code) return [] as ThreadDto[];
    const list = chatThreads.filter(
      (t) => (t.settingsJson as Record<string, unknown> | undefined)?.assistantCode === code,
    );
    return sortedCopy(list, (a, b) =>
        new Date(b.lastMessageAt ?? b.createdAt).getTime() -
        new Date(a.lastMessageAt ?? a.createdAt).getTime());
  }, [target, chatThreads, asstCode, botCode]);
  const threadsKey = assistantThreads.map((t) => t.id).join('|');

  /** Start a brand-new chat with an assistant right in the panel; an assistant
   *  opened with no history yet does this automatically instead of bouncing to
   *  the full New Conversation page. */
  const [startingChat, setStartingChat] = useState(false);
  const autoChatRef = useRef<string | null>(null);
  const newChatWithRef = useCommittedRef(chat?.newChatWith);

  const dmThread =
    target.kind === 'user'
      ? chat?.threads.find((t) => t.threadType === 'direct' && t.peerUserId === target.id)
      : undefined;

  useEffect(() => {
    if (!chat || team || target.kind !== 'assistant') return;
    const code = asst?.code ?? bot?.code ?? '';
    if (!code || assistantThreads.length > 0) return;
    const key = `${target.id}|${code}`;
    if (autoChatRef.current === key) return;
    autoChatRef.current = key;
    setStartingChat(true);
    void Promise.resolve(newChatWithRef.current?.(code))
      .catch(() => null)
      .finally(() => setStartingChat(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat, team, target, asst?.code, bot?.code, assistantThreads.length]);

  // Follow the selection: put the right conversation in the panel (web parity:
  // clicking an assistant opens its chat, a person opens the DM, the room
  // itself opens the room's chat / team channel).
  useEffect(() => {
    if (!chat) return;
    if (target.kind === 'assistant') {
      if (team) {
        if (chat.activeThreadId !== info.id) chat.openThread(info.id);
        if (asst?.code) chat.selectTeamAssistant?.(asst.code);
        return;
      }
      if (!assistantThreads.some((t) => t.id === chat.activeThreadId)) {
        chat.openThread(assistantThreads[0]?.id ?? null);
      }
      return;
    }
    if (target.kind === 'user') {
      if (dmThread) {
        if (chat.activeThreadId !== dmThread.id) chat.openThread(dmThread.id);
      } else {
        void chat.openDirect(target.id);
      }
      return;
    }
    // The room chat itself.
    if (team) {
      if (chat.activeThreadId !== info.id) chat.openThread(info.id);
      chat.selectTeamAssistant?.(null);
    } else if (info.source && chat.activeThreadId !== info.source) {
      chat.openThread(info.source);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, team, info.id, info.source, chat?.activeThreadId, threadsKey, dmThread?.id, asst?.code]);

  // The files overlay belongs to ONE conversation: switching resident or thread
  // closes it (web `useChatFiles`).
  const [filesOpen, setFilesOpen] = useKeyedState(JSON.stringify([activeId, target.kind, target.kind === 'assistant' || target.kind === 'user' ? target.id : null]), false);

  /* ── Header ──────────────────────────────────────────────────────────────── */

  let header: {
    avatar?: ReactNode;
    title: string;
    handle: string;
    chip: string;
    dot?: string;
    tone?: 'working' | 'idle';
  };
  if (target.kind === 'assistant') {
    const code = asst?.code ?? bot?.code ?? '';
    const name = asst?.name ?? bot?.name ?? 'Assistant';
    const busy = (info.busy ?? []).some(
      (c) => c === code || c === target.id || c === bot?.code || c === bot?.id,
    );
    header = {
      avatar: (
        <img
          className="rs-panelav"
          src={asst?.avatar || `/assets/avatars/${code}.jpg`}
          alt=""
          onError={(e) => {
            const fallback = `/assets/avatars/${code}.jpg`;
            if (!e.currentTarget.src.endsWith(fallback)) e.currentTarget.src = fallback;
          }}
        />
      ),
      title: name,
      handle: code,
      chip: busy ? 'Working' : 'Idle',
      tone: busy ? 'working' : 'idle',
    };
  } else if (target.kind === 'user') {
    const name = person?.displayName || person?.username || info.users[target.id] || 'User';
    const status = (person?.presenceStatus || 'offline').toLowerCase();
    header = {
      avatar: person?.avatarUrl ? (
        <img className="rs-panelav rs-panelav-round" src={person.avatarUrl} alt="" />
      ) : (
        <span className="rs-panelav rs-panelav-round rs-panelav-letter">
          {(name[0] || 'U').toUpperCase()}
        </span>
      ),
      title: name,
      handle: person?.username ? `@${person.username}` : '',
      chip: PRESENCE_LABEL[status] ?? 'Offline',
      dot: PRESENCE_DOT[status] ?? PRESENCE_DOT.offline,
    };
  } else {
    header = {
      avatar: <span className="rs-panelav rs-panelav-letter">{general ? '#' : 'R'}</span>,
      title: info.name,
      handle: team ? 'Team channel' : general ? 'General room' : 'Room chat',
      chip: `${Object.keys(info.online).length} online`,
    };
  }

  /* ── Chat tab content ────────────────────────────────────────────────────── */

  const stage = chat?.renderStage();

  /** A 28px toolbar button that opens / closes the floating files overlay. */
  const filesBtn = (enabled: boolean) =>
    enabled ? (
      <IconBtn
        title={filesOpen ? 'Hide workspace files' : 'Show workspace files'}
        active={filesOpen}
        onClick={() => setFilesOpen((v) => !v)}
      >
        <FolderTree size={14} />
      </IconBtn>
    ) : null;

  /** The workspace files of a real thread, drawn in the app's own explorer. */
  const threadFiles = (threadId: string) =>
    filesOpen ? (
      <ExplorerPanel
        threadId={threadId}
        workspaceKey={threadId === activeId ? activeThread?.workspaceKey || threadId : threadId}
        onOpenFile={(path) => chat?.openPreviewFile(path, threadId)}
        onAddToChat={(path) => chat?.addFileToChat(path)}
        agentActive={false}
        notConnected={false}
        onClose={() => setFilesOpen(false)}
      />
    ) : null;

  let chatBody: ReactNode = null;
  /** What the FolderTree button toggles for the current conversation. */
  let filesNode: ReactNode = null;

  if (target.kind === 'assistant') {
    if (team) {
      // A team room's chat is ONE shared channel: nothing to pick, nothing to start.
      const onChannel = activeId === info.id;
      if (onChannel) filesNode = threadFiles(info.id);
      chatBody = (
        <>
          <div className="rs-threadbar">
            <span className="rs-shared" title="This room's chat is the team channel: one conversation the whole team shares. Mention the assistant to get an answer.">
              <Bot size={12} /> <span className="rs-grow">{info.name}</span> <em>shared</em>
            </span>
            {filesBtn(onChannel)}
            {activeId && (
              <IconBtn title="Open in full chat" onClick={() => chat?.openFullChat(activeId)}>
                <ExternalLink size={14} />
              </IconBtn>
            )}
          </div>
          {activeId === info.id && stage ? (
            stage
          ) : (
            <Notice icon={<Loader2 size={18} className="animate-spin" />} title="Opening the team channel" body="A team room has ONE conversation, shared by the whole team." />
          )}
        </>
      );
    } else if (!assistantThreads.length) {
      chatBody = startingChat ? (
        <Notice
          icon={<Loader2 size={18} className="animate-spin" />}
          title="Opening chat"
          body="Creating a new conversation with this assistant."
        />
      ) : (
        <Notice
          icon={<Bot size={20} />}
          title="No chat with this assistant"
          body="Start one here and it also appears in Cowork, with the same history."
          action={
            <button
              type="button"
              className="rs-notice-btn"
              onClick={() => void chat?.newChatWith(asst?.code ?? bot?.code ?? '')}
            >
              <MessageSquarePlus size={13} /> Start a chat
            </button>
          }
        />
      );
    } else {
      const inThread = assistantThreads.some((t) => t.id === activeId);
      if (inThread && activeId) filesNode = threadFiles(activeId);
      chatBody = (
        <>
          <div className="rs-threadbar">
            {/* Custom list with per-row rename/delete (web `AssistantChatPanel`). */}
            <ThreadPicker
              threads={assistantThreads}
              activeId={inThread ? activeId : null}
              projects={chat?.projects ?? []}
              onPick={(id) => chat?.openThread(id)}
              onRename={(id, title) => chat?.renameThread(id, title)}
              onDelete={(t) => setConfirmDelete(t)}
            />
            {filesBtn(inThread && Boolean(activeId))}
            <IconBtn
              title="New conversation"
              onClick={() => void chat?.newChatWith(asst?.code ?? bot?.code ?? '')}
            >
              <MessageSquarePlus size={14} />
            </IconBtn>
            <IconBtn title="Reload conversations" onClick={() => chat?.refreshThreads()}>
              <RefreshCw size={14} />
            </IconBtn>
            {inThread && activeId && (
              <IconBtn title="Open in full chat" onClick={() => chat?.openFullChat(activeId)}>
                <ExternalLink size={14} />
              </IconBtn>
            )}
          </div>
          {inThread && stage ? (
            stage
          ) : (
            <Notice
              icon={<Loader2 size={18} className="animate-spin" />}
              title="Loading chats"
              body="Reading the conversations you already have with this assistant."
            />
          )}
        </>
      );
    }
  } else if (target.kind === 'user') {
    const onDm = Boolean(dmThread && activeId === dmThread.id);
    if (onDm && dmThread) filesNode = threadFiles(dmThread.id);
    chatBody = (
      <>
        <div className="rs-threadbar">
          <span className="rs-shared rs-plain">
            Direct message - only you and <strong>{header.title}</strong>
          </span>
          {filesBtn(onDm)}
          {activeId && dmThread && (
            <IconBtn title="Open in full chat" onClick={() => chat?.openFullChat(activeId)}>
              <ExternalLink size={14} />
            </IconBtn>
          )}
        </div>
        {dmThread && activeId === dmThread.id && stage ? (
          stage
        ) : (
          <Notice
            icon={<Loader2 size={18} className="animate-spin" />}
            title="Opening the conversation"
            body={`Finding your direct message with ${header.title}.`}
          />
        )}
      </>
    );
  } else if (team || info.source) {
    // The room chat IS a cowork thread (team channel or the thread the room
    // was created from): the real ChatStage, compact.
    const roomThreadId = team ? info.id : info.source;
    const onRoomThread = activeId === roomThreadId;
    if (onRoomThread) filesNode = threadFiles(roomThreadId);
    chatBody = (
      <>
        <div className="rs-threadbar">
          <span className="rs-shared rs-plain">
            Everyone in <strong>{info.name || 'this room'}</strong> sees this - Enter to type, Esc to walk
          </span>
          {filesBtn(onRoomThread)}
          {activeId && (
            <IconBtn title="Open in full chat" onClick={() => chat?.openFullChat(activeId)}>
              <ExternalLink size={14} />
            </IconBtn>
          )}
        </div>
        {activeId === roomThreadId && stage ? (
          stage
        ) : (
          <Notice icon={<Loader2 size={18} className="animate-spin" />} title="Opening the room" body="Connecting the chat of this working area." />
        )}
      </>
    );
  } else if (roomFeed) {
    // GENERAL office (or a private room without a cowork thread): the shared
    // "chat to everyone" is the room's own posts, drawn with the SAME compact
    // ChatStage as every other panel (web RoomChatPanel parity) under the
    // same "Everyone in … sees this" bar. Its files button (the floating files
    // overlay of web's RoomChatPanel) is ADMIN ONLY and lists the room's
    // shared files - attachments uploaded in this very chat.
    const canSeeRoomFiles = info.kind === 'GENERAL' ? info.admin : info.manage;
    const wsTid = info.workspaceThreadId ?? null;
    if (canSeeRoomFiles && filesOpen) {
      filesNode = wsTid ? (
        <div className="rs-filesshell">
          <div className="rs-filestabs" role="tablist" aria-label="Room file sources">
            <button
              type="button"
              role="tab"
              aria-selected={filesTab === 'workspace'}
              className={filesTab === 'workspace' ? 'active' : undefined}
              onClick={() => setFilesTab('workspace')}
            >
              Workspace
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filesTab === 'shared'}
              className={filesTab === 'shared' ? 'active' : undefined}
              onClick={() => setFilesTab('shared')}
            >
              Shared
            </button>
          </div>
          <div className="rs-filesbody">
            {filesTab === 'workspace'
              ? threadFiles(wsTid)
              : <RoomFiles address={address} onClose={() => setFilesOpen(false)} />}
          </div>
        </div>
      ) : (
        <RoomFiles address={address} onClose={() => setFilesOpen(false)} />
      );
    }
    chatBody = (
      <>
        <div className="rs-threadbar">
          <span className="rs-shared rs-plain">
            Everyone in <strong>{info.name || 'this room'}</strong> sees this - Enter to type, Esc to walk
          </span>
          {canSeeRoomFiles &&
            filesBtn(canSeeRoomFiles)}
        </div>
        {roomFeed}
      </>
    );
  } else {
    // Standalone render (no app bridge): keep the plain post list.
    chatBody = roomPosts;
  }

  return (
    <div className="rs-panel">
      <div className="rs-panelhead">
        <button
          type="button"
          className="rs-panelhead-id"
          title="Click to view profile & details"
          onClick={() => setProfileOpen(true)}
        >
          {header.avatar}
          <div className="rs-panelid">
            <strong title={header.title}>{header.title}</strong>
            {header.handle && <small>{header.handle}</small>}
          </div>
        </button>
        <span
          className={
            'rs-chip' +
            (header.tone === 'working' ? ' rs-chip-working' : header.tone === 'idle' ? ' rs-chip-idle' : '')
          }
        >
          {header.dot && <i style={{ background: header.dot }} />}
          {header.chip}
        </span>
        {onClose && (
          <IconBtn title="Close panel" onClick={onClose}>
            <X size={14} />
          </IconBtn>
        )}
      </div>
      {!canChatWithTarget ? (
        <Notice
          icon={<Bot size={20} />}
          title={header.title}
          body="This assistant is private to another member. You can view its details, but you cannot start a chat."
          action={
            <button type="button" className="rs-notice-btn" onClick={() => setProfileOpen(true)}>
              View profile
            </button>
          }
        />
      ) : (
        <div className="rs-panelbody">
          {chatBody}
          {filesNode && <div className="rs-files">{filesNode}</div>}
        </div>
      )}
      {profileOpen && target.kind === 'assistant' && asst && (
        <AssistantProfileCard
          assistant={asst}
          onNewChat={chat ? (code) => { setProfileOpen(false); void chat.newChatWith(code); } : undefined}
          onClose={closeProfile}
        />
      )}
      {profileOpen && target.kind === 'user' && person && (
        <UserProfileCard user={person} onClose={closeProfile} />
      )}
      {profileOpen && (target.kind === 'room' || (target.kind === 'assistant' && !asst) || (target.kind === 'user' && !person)) &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[1050] flex items-center justify-center p-4"
            style={{ background: 'rgba(0,0,0,0.58)', backdropFilter: 'blur(2px)' }}
            {...roomInfoBackdrop}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={header.title}
              onClick={(e) => e.stopPropagation()}
              className="w-[380px] max-w-full overflow-hidden rounded-2xl border shadow-2xl"
              style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
            >
              <div
                className="h-14 border-b"
                style={{
                  background: 'linear-gradient(135deg, var(--bg-elevated) 0%, var(--bg-subtle) 100%)',
                  borderColor: 'var(--border)',
                }}
              />
              <div className="-mt-8 px-5 pb-5 space-y-3">
                <div className="flex items-end gap-3">
                  <span
                    className="w-16 h-16 rounded-2xl flex items-center justify-center text-xl font-bold shrink-0"
                    style={{ background: 'var(--bg-elevated)', border: '4px solid var(--bg-popover)', color: 'var(--text)' }}
                  >
                    {general ? '#' : team ? <Users size={24} /> : 'R'}
                  </span>
                  <span
                    className="mb-1 ml-auto rounded-md border px-2 py-0.5 text-[10px] font-semibold"
                    style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
                  >
                    {team ? 'Team room' : general ? 'General' : 'Room'}
                  </span>
                </div>
                <div>
                  <div className="text-[16px] font-semibold truncate">{info.name}</div>
                  <div className="text-[12px] mt-1 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    {team
                      ? 'A team room: the chat is the team channel, shared by everyone on the team.'
                      : general
                        ? 'The general office chat: everyone in this workspace sees it.'
                        : 'A room chat shared with everybody inside this room.'}
                  </div>
                </div>
                <div className="border-t pt-3 flex gap-4 text-[12px]" style={{ borderColor: 'var(--border)' }}>
                  <div>
                    <div className="text-[10px] uppercase tracking-wider font-semibold" style={{ color: 'var(--text-dim)' }}>Members</div>
                    <div className="font-mono font-semibold">{Object.keys(info.state.members).length}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase tracking-wider font-semibold" style={{ color: 'var(--text-dim)' }}>Online</div>
                    <div className="font-mono font-semibold">{Object.keys(info.online).length}</div>
                  </div>
                </div>
                <div className="pt-2 border-t flex justify-end" style={{ borderColor: 'var(--border)' }}>
                  <button
                    type="button"
                    onClick={closeProfile}
                    className="flex items-center gap-1.5 rounded-lg border bg-transparent px-3.5 py-1.5 text-[12px] font-medium hover:bg-[var(--bg-hover)]"
                    style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                  >
                    <X className="h-3.5 w-3.5" /> Close
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
      {confirmDelete && (
        <ConfirmDialog
          title="Delete chat?"
          message={`"${confirmDelete.title || 'Untitled chat'}" and its messages are deleted for good. This cannot be undone.`}
          confirmText="Delete"
          variant="danger"
          onYes={() => {
            void chat?.deleteThread(confirmDelete.id);
          }}
          onNo={() => setConfirmDelete(null)}
        />
      )}
    </div>
  );
}
