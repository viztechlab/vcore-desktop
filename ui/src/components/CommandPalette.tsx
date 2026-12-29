import { useEffect, useMemo, useState } from 'react';
import { BookOpen, ChartPie, Cpu, Folder, GitBranch, Globe, MessageSquare, Plus, Search, Settings, Terminal } from 'lucide-react';
import { ProviderDto, ThreadDto } from '../lib/api';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';

interface PaletteAction {
  id: string;
  label: string;
  hint: string;
  icon: typeof Search;
  run: () => void;
}

interface Props {
  open: boolean;
  mode?: 'all' | 'conversations';
  onClose: () => void;
  threads: ThreadDto[];
  providers: ProviderDto[];
  onSelectThread: (id: string) => void;
  onSelectProvider: (id: string) => void;
  onNewThread: () => void;
  onSetViewMode: (v: 'chat' | 'avatars' | 'studio' | 'settings') => void;
  onSetRightTab: (tab: 'browser' | 'explorer' | 'git' | 'terminal' | 'context' | 'knowledge') => void;
}

export function CommandPalette({
  open,
  mode = 'all',
  onClose,
  threads,
  providers,
  onSelectThread,
  onSelectProvider,
  onNewThread,
  onSetViewMode,
  onSetRightTab,
}: Props) {
  const backdrop = useBackdropDismiss(onClose);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery('');
      setIndex(0);
    }
  }, [open]);

  const actions = useMemo<PaletteAction[]>(() => {
    const base: PaletteAction[] = [];
    if (mode === 'conversations') {
      const visibleThreads = threads.filter(
        (t) => !(t.settingsJson as Record<string, unknown> | undefined)?.archived,
      );
      for (const t of visibleThreads) {
        const pinned = Boolean((t.settingsJson as Record<string, unknown> | undefined)?.pinned);
        base.push({
          id: `thread-${t.id}`,
          label: t.title || 'Untitled conversation',
          hint: pinned ? 'Pinned' : t.threadType === 'team' ? 'Team' : t.threadType === 'direct' ? 'DM' : 'Conversation',
          icon: MessageSquare,
          run: () => onSelectThread(t.id),
        });
      }
      base.push({ id: 'new-session', label: 'New Conversation', hint: 'Action', icon: Plus, run: onNewThread });
    } else {
      base.push(
        { id: 'new-session', label: 'New Chat Session', hint: 'Session', icon: Plus, run: onNewThread },
        { id: 'go-chat', label: 'Go to Chat Workspace', hint: 'View', icon: MessageSquare, run: () => onSetViewMode('chat') },
        { id: 'go-settings', label: 'Configure AI Backends & Settings', hint: 'Settings', icon: Settings, run: () => onSetViewMode('settings') },
        { id: 'tab-context', label: 'Open Context Panel', hint: 'Panel', icon: ChartPie, run: () => onSetRightTab('context') },
        { id: 'tab-browser', label: 'Open Dual Browser Panel', hint: 'Panel', icon: Globe, run: () => onSetRightTab('browser') },
        { id: 'tab-explorer', label: 'Open Workspace Explorer', hint: 'Panel', icon: Folder, run: () => onSetRightTab('explorer') },
        { id: 'tab-git', label: 'Open Source Control (Git)', hint: 'Panel', icon: GitBranch, run: () => onSetRightTab('git') },
        { id: 'tab-terminal', label: 'Open Terminal & Run Task', hint: 'Panel', icon: Terminal, run: () => onSetRightTab('terminal') },
        { id: 'tab-knowledge', label: 'Open Project Knowledge', hint: 'Panel', icon: BookOpen, run: () => onSetRightTab('knowledge') },
      );
      for (const p of providers) {
        base.push({
          id: `prov-${p.id}`,
          label: `Use Model: ${p.name} (${p.modelId})`,
          hint: 'AI Backend',
          icon: Cpu,
          run: () => onSelectProvider(p.id),
        });
      }
      for (const t of threads.slice(0, 12)) {
        base.push({
          id: `thread-${t.id}`,
          label: t.title,
          hint: 'Session',
          icon: MessageSquare,
          run: () => onSelectThread(t.id),
        });
      }
    }
    const q = query.trim().toLowerCase();
    if (!q) return base;
    return base.filter((a) => `${a.label} ${a.hint}`.toLowerCase().includes(q));
  }, [mode, query, threads, providers, onNewThread, onSetViewMode, onSetRightTab, onSelectProvider, onSelectThread]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 bg-black/60 flex items-start justify-center pt-20 p-4 z-50" {...backdrop}>
      <div className="w-full max-w-lg rounded-2xl border overflow-hidden oc-surface-floating" style={{ borderColor: 'var(--border-strong)' }} onClick={(e) => e.stopPropagation()}>
        <div className="px-3.5 py-2.5 border-b flex items-center gap-2" style={{ borderColor: 'var(--border-muted)' }}>
          <Search size={14} style={{ color: 'var(--text-dim)' }} />
          <input
            autoFocus
            className="flex-1 bg-transparent outline-none text-xs"
            placeholder={
              mode === 'conversations'
                ? 'Jump to a conversation…'
                : 'Type a command, session, or AI backend…'
            }
            value={query}
            onChange={(e) => { setQuery(e.target.value); setIndex(0); }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIndex((i) => Math.min(actions.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setIndex((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && actions[index]) {
                actions[index].run();
                onClose();
              }
            }}
          />
          <span className="text-[10px] px-1.5 py-0.5 rounded border" style={{ borderColor: 'var(--border)', color: 'var(--text-dim)' }}>ESC</span>
        </div>

        <div className="max-h-72 overflow-y-auto p-1.5 space-y-0.5 text-xs">
          {actions.length === 0 ? (
            <div className="p-4 text-center" style={{ color: 'var(--text-dim)' }}>No matching commands.</div>
          ) : (
            actions.map((a, i) => {
              const Icon = a.icon;
              const active = i === index;
              return (
                <button
                  key={a.id}
                  className="w-full px-2.5 py-2 rounded-lg flex items-center justify-between text-left"
                  style={{ background: active ? 'var(--bg-active)' : 'transparent' }}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => {
                    a.run();
                    onClose();
                  }}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Icon size={13} style={{ color: 'var(--text-muted)' }} />
                    <span className="truncate">{a.label}</span>
                  </span>
                  <span className="text-[10px] shrink-0 ml-2" style={{ color: 'var(--text-dim)' }}>{a.hint}</span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
