import { type AssistantDto, type ModeStatus, type UserDto } from '../lib/api';
import { NewTeam } from './NewTeam';
import type { TeamChannelInfo } from './TeamWorkspaceViews';
import type { WorkspaceThreadOption } from './WorkspaceFootnote';

export type TeamEditModalProps = {
  open: boolean;
  threadId: string | null;
  info: TeamChannelInfo | null;
  assistants: AssistantDto[];
  users?: UserDto[];
  threads?: WorkspaceThreadOption[];
  mode?: ModeStatus;
  onClose: () => void;
  onSaved: () => void;
  onDeleted: (threadId: string) => Promise<void> | void;
  onOpenPeople?: () => void;
};

const DEFAULT_MODE: ModeStatus = {
  mode: 'local',
  port: 8790,
  bindAddr: '127.0.0.1',
  lanAddresses: [],
  joinUrl: null,
  hostInitialized: false,
  mdnsEnabled: false,
};

const EMPTY_USERS: UserDto[] = [];
const EMPTY_THREADS: WorkspaceThreadOption[] = [];

export function TeamEditModal({
  open,
  threadId,
  info,
  assistants,
  users = EMPTY_USERS,
  threads = EMPTY_THREADS,
  mode = DEFAULT_MODE,
  onClose,
  onSaved,
  onDeleted,
}: TeamEditModalProps) {
  if (!open || !threadId) return null;
  return (
    <NewTeam
      threads={threads}
      assistants={assistants}
      users={users}
      mode={mode}
      close={onClose}
      editThreadId={threadId}
      editInfo={info}
      onSaved={onSaved}
      onDeleted={onDeleted}
    />
  );
}
