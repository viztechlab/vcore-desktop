import { CheckCircle2, Plug, Settings2 } from 'lucide-react';
import { useState } from 'react';
import { vcoreApi } from '../lib/api';

interface McpSuggestCardProps {
  slug: string;
  name: string;
  description?: string;
  onOpenStudio?: () => void;
}

export function McpSuggestCard({ slug, name, description, onOpenStudio }: McpSuggestCardProps) {
  const [installing, setInstalling] = useState(false);
  const [installed, setInstalled] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleInstall = async () => {
    setInstalling(true);
    setError(null);
    try {
      await vcoreApi.createMcpServer({
        name: name || slug,
        transport: 'stdio',
        command: 'npx',
        args: ['-y', slug],
      });
      setInstalled(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to install MCP');
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div
      className="my-2 rounded-xl border p-3 flex items-center justify-between gap-3"
      style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-subtle)' }}
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <div
          className="w-8 h-8 rounded-lg border flex items-center justify-center shrink-0"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)' }}
        >
          <Plug size={14} style={{ color: 'var(--accent)' }} />
        </div>
        <div className="min-w-0">
          <div className="text-xs font-semibold truncate">{name || slug}</div>
          <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
            {description || `MCP Server (${slug})`}
          </div>
          {error && (
            <div className="text-[10.5px] mt-0.5" style={{ color: 'var(--error)' }}>
              {error}
            </div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {installed ? (
          <span
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium"
            style={{ background: 'var(--bg-elevated)', color: 'var(--success)' }}
          >
            <CheckCircle2 size={12} /> Installed
          </span>
        ) : (
          <button
            type="button"
            disabled={installing}
            onClick={() => void handleInstall()}
            className="h-7 px-3 rounded-lg text-[11px] font-medium disabled:opacity-50"
            style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
          >
            {installing ? 'Installing…' : 'Install'}
          </button>
        )}
        {onOpenStudio && (
          <button
            type="button"
            onClick={onOpenStudio}
            className="h-7 px-2 rounded-lg border text-[11px] inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
            title="Configure in VCORE AI Studio"
          >
            <Settings2 size={12} />
          </button>
        )}
      </div>
    </div>
  );
}
