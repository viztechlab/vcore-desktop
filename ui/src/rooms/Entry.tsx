import { useState, useEffect, type ReactNode } from 'react';
import { DoorOpen, Plus } from 'lucide-react';
import { req, type AssistantDto, type ThreadDto, type UserDto } from '../lib/api';
export type Launch = { id?: string; create?: boolean; general?: boolean; source?: string; name?: string; team?: boolean; via?: string };

/**
 * Which resident the room's right panel is showing (Cowork web resident card
 * parity): the room chat itself, an assistant's chat, a person's DM, or my own
 * body (which is the room chat too).
 */
export type RoomTarget =
  | { kind: 'room' }
  | { kind: 'assistant'; id: string; code?: string }
  | { kind: 'user'; id: string };

export type RoomMention = {
  key: string;
  name: string;
  subtitle?: string;
  code?: string;
  avatar?: string | null;
};

/**
 * The room's "chat to everyone" (studio posts, no cowork thread): the same
 * compact ChatStage as every other room panel, fed with the room's posts.
 */
export type RoomFeed = {
  /** `[author display name, body, sent ISO]` rows of the room's posts. */
  posts: [string, string, string][];
  placeholder?: string;
  /** Room asset address (`studio~via~<room>` or the team id): attachments are
   *  uploaded into the room's shared files and render as `[Team file: …]`. */
  assetTeam: string;
  /** Thread id mapped to this room's shared workspace (for file preview). */
  workspaceThreadId?: string | null;
  /** Users and assistants present in this room for `@mention` autocomplete. */
  mentions?: RoomMention[];
  onSend: (
    text: string,
    opts?: { mode?: 'agent' | 'plan' | 'ask'; permissionMode?: 'auto' | 'ask' | 'allow' | 'deny-readonly' },
  ) => void | Promise<void>;
  /** Upload one attachment into the room's shared files -> post token. */
  upload: (file: File) => Promise<string>;
  /** `/clear`: empty this room's "chat to everyone" feed for everybody. Owner
   *  only (the General office's admin); without it the `/clear` command is
   *  neither offered nor run, and the server refuses anyway. */
  clear?: () => void | Promise<void>;
};

/**
 * The desktop app hands the room its REAL chat (ChatStage, compact) plus the
 * thread controls the panel needs. Web parity: a room panel is not a second
 * chat implementation - it hosts the same chat component the main view uses
 * (`ChatView variant="floating"`), and only decides WHICH thread it shows.
 */
export type RoomChatBridge = {
  threads: ThreadDto[];
  activeThreadId: string | null;
  assistants: AssistantDto[];
  users: UserDto[];
  /** Projects: the conversation picker groups filed chats by project name. */
  projects: { id: string; name: string }[];
  /** Open a workspace file in the app's preview panel (floating explorer). */
  openPreviewFile: (path: string, threadIdOverride?: string | null) => void;
  /** Put a workspace file path on the composer as an attachment chip. */
  addFileToChat: (path: string) => void;
  /** Show an existing thread in the room panel (stays in the room view). */
  openThread: (id: string | null) => void;
  /** Find-or-create the DM with a person, then open it. */
  openDirect: (userId: string) => void | Promise<void>;
  /** Create a new chat with this assistant and open it in the room panel. */
  newChatWith: (assistantCode: string) => Promise<string | null> | void;
  /** Leave the room view for the full chat of a thread. */
  openFullChat: (id: string) => void;
  renameThread: (id: string, title: string) => Promise<void> | void;
  deleteThread: (id: string) => Promise<void> | void;
  refreshThreads: () => void;
  /** Team rooms: point the team channel at one assistant's slot (null = the
   *  whole-channel view). */
  selectTeamAssistant?: (code: string | null) => void;
  /** The compact ChatStage bound to the active thread. */
  renderStage: () => ReactNode;
  /** The compact ChatStage over the room's own "everyone" posts (no thread). */
  renderRoomFeed?: (feed: RoomFeed) => ReactNode;
};
export type Listing = {
  kind: 'GENERAL' | 'NORMAL' | 'TEAM';
  id: string;
  source?: string;
  name: string;
  joined: boolean;
  admin: boolean;
  /** Room manager: owner/admin or co-host (can rename/edit audio/areas). */
  manage?: boolean;
  archived: boolean;
  access: string;
  invited: boolean;
  audio: boolean;
  online: number;
  via: string;
  ownerName?: string;
  ownerAvatarUrl?: string | null;
};
/** The room the user is standing in, reported up so the shell can mark it. */
export type RoomActive = { id: string; kind: Listing['kind']; source?: string; name: string };

export function call<T = unknown>(cmd: string, params: object = {}) {
  return req<T>('/api/studio', { method: 'POST', body: JSON.stringify({ ...params, cmd }) });
}
export function RoomButton({ thread, open }: { thread: ThreadDto; open: (l: Launch) => void }) {
  const [exists, set] = useState<'new' | 'existing' | 'archived'>();
  const via = thread.settingsJson?.liveGuest ? thread.id : 'local';
  useEffect(() => {
    let active = true;
    const check = () =>
      call<{ rooms: Listing[] }>('list', { via })
        .then((v) => {
          const room = v.rooms.find((x) => x.source === thread.id);
          if (active) set(!room ? 'new' : room.archived ? 'archived' : 'existing');
        })
        .catch(() => {});
    void check();
    const timer = setInterval(check, 20000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [via, thread.id]);
  if (exists === undefined || (exists === 'new' && via !== 'local')) return null;
  return (
    <button
      onClick={() => open({ source: thread.id, name: thread.title, team: thread.threadType === 'team', via })}
      className="px-2 h-6 flex gap-1 items-center text-xs rounded-md hover:bg-[var(--bg-hover)]"
    >
      {exists !== 'new' ? <DoorOpen size={14} /> : <Plus size={14} />}
      {exists === 'archived' ? 'Archived Room' : exists === 'existing' ? 'Enter Room' : 'Create Room'}
    </button>
  );
}
