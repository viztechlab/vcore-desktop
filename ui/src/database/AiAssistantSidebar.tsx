import { memo, type PointerEvent } from 'react';
import {
  ExternalLink,
  FolderTree,
  MessageSquarePlus,
  PanelRightClose,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { ExplorerPanel } from '../components/ExplorerPanel';
import { ThreadPicker } from '../rooms/ThreadPicker';
import type { ThreadDto } from '../lib/api';
import { Action } from './Controls';
import type { StudioChat } from './model';

type Props = {
  chat: StudioChat;
  sourceName: string;
  threadId: string;
  chatReady: boolean;
  opening: boolean;
  contextCount: number;
  filesOpen: boolean;
  aiThreads: ThreadDto[];
  savedThread: ThreadDto | null;
  activeChatThread: ThreadDto | null;
  onClose: () => void;
  onSelectThread: (id: string) => void;
  onRequestDeleteThread: (t: ThreadDto) => void;
  onToggleFiles: () => void;
  onCloseFiles: () => void;
  onStartNew: () => void;
  onResume: (id: string) => void;
  onOpenContext: () => void;
  onPromptAI: (goal: string) => void;
  onReviewSuggestion: (sql: string) => void;
  onSplitterPointerDown: (e: PointerEvent) => void;
};

export const AiAssistantSidebar = memo(function AiAssistantSidebar({
  chat,
  sourceName,
  threadId,
  chatReady,
  opening,
  contextCount,
  filesOpen,
  aiThreads,
  savedThread,
  activeChatThread,
  onClose,
  onSelectThread,
  onRequestDeleteThread,
  onToggleFiles,
  onCloseFiles,
  onStartNew,
  onResume,
  onOpenContext,
  onPromptAI,
  onReviewSuggestion,
  onSplitterPointerDown,
}: Props) {
  return (
    <aside className="db-ai">
      <div className="db-split" onPointerDown={onSplitterPointerDown} />
      <div className="db-bar">
        <Sparkles size={14} />
        <strong>AI assistant</strong>
        <span className="grow" />
        <Action icon={PanelRightClose} title="Close assistant" click={onClose} />
      </div>
      <div className="db-ai-body">
        <div className="db-threadbar">
          <ThreadPicker
            threads={aiThreads}
            activeId={chatReady ? threadId : null}
            projects={chat.projects ?? []}
            placeholder={aiThreads.length ? 'Select conversation...' : 'No conversation yet'}
            onPick={onSelectThread}
            onRename={(id, t) => chat.renameThread?.(id, t)}
            onDelete={onRequestDeleteThread}
            disabled={opening}
          />
          {chatReady && chat.openPreviewFile && chat.addFileToChat && (
            <button
              type="button"
              className={'db-iconbtn' + (filesOpen ? ' chosen' : '')}
              title={filesOpen ? 'Hide workspace files' : 'Show workspace files'}
              aria-label={filesOpen ? 'Hide workspace files' : 'Show workspace files'}
              aria-pressed={filesOpen || undefined}
              onClick={onToggleFiles}
            >
              <FolderTree size={14} />
            </button>
          )}
          <button
            type="button"
            className="db-iconbtn"
            title="New conversation"
            aria-label="New conversation"
            disabled={opening}
            onClick={onStartNew}
          >
            <MessageSquarePlus size={14} />
          </button>
          {chat.refreshThreads && (
            <button
              type="button"
              className="db-iconbtn"
              title="Reload conversations"
              aria-label="Reload conversations"
              onClick={() => chat.refreshThreads?.()}
            >
              <RefreshCw size={14} />
            </button>
          )}
          {chatReady && chat.openFullChat && (
            <button
              type="button"
              className="db-iconbtn"
              title="Open in full chat"
              aria-label="Open in full chat"
              onClick={() => chat.openFullChat?.(threadId)}
            >
              <ExternalLink size={14} />
            </button>
          )}
        </div>
        {chatReady ? (
          <>
            <div className="db-bar">
              <Action label={'Context (' + contextCount + ')'} click={onOpenContext} />
              <Action label="Explain" click={() => onPromptAI('Explain this SQL')} />
              <Action label="Optimize" click={() => onPromptAI('Optimize the query')} />
              <Action label="Generate" click={() => onPromptAI('Generate a query')} />
              {chat.suggestion && (
                <Action
                  label="Review SQL"
                  primary
                  click={() => onReviewSuggestion(chat.suggestion)}
                />
              )}
            </div>
            <div className="flex flex-col min-h-0 flex-1 min-w-0">{chat.render()}</div>
          </>
        ) : (
          <div className="db-empty">
            <p>
              Pick an existing conversation above or start a new one for {sourceName}. Database Studio tools attach
              automatically while this workspace is open.
            </p>
            <div className="db-row">
              {savedThread ? (
                <>
                  <Action
                    primary
                    label={'Resume "' + (savedThread.title || 'conversation') + '"'}
                    disabled={opening}
                    click={() => onResume(savedThread.id)}
                  />
                  <Action label="New conversation" disabled={opening} click={onStartNew} />
                </>
              ) : (
                <Action primary label="New conversation" disabled={opening} click={onStartNew} />
              )}
            </div>
          </div>
        )}
        {filesOpen && chatReady && chat.openPreviewFile && chat.addFileToChat && (
          <div className="db-ai-files">
            <ExplorerPanel
              threadId={threadId}
              workspaceKey={activeChatThread?.workspaceKey || threadId}
              onOpenFile={(path) => chat.openPreviewFile?.(path, threadId)}
              onAddToChat={(path) => chat.addFileToChat?.(path)}
              agentActive={false}
              notConnected={false}
              onClose={onCloseFiles}
            />
          </div>
        )}
      </div>
    </aside>
  );
});
