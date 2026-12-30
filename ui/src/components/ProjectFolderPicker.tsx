import { useEffect, useState } from 'react';
import { Monitor, Server } from 'lucide-react';
import { type RemoteWorkspaceDto, vcoreApi } from '../lib/api';
import { Combobox } from './ui/Combobox';
import { FolderPickerModal } from './FolderPickerModal';

export function useWorkspaceMachines(enabled: boolean) {
  const [machines, setMachines] = useState<RemoteWorkspaceDto[]>([]);
  const [failure, setFailure] = useState('');
  const [loading, setLoading] = useState(false);
  const [prevEnabled, setPrevEnabled] = useState(false);
  if (prevEnabled !== enabled) {
    setPrevEnabled(enabled);
    if (enabled) {
      setLoading(true);
      setFailure('');
    }
  }
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    vcoreApi
      .listRemoteWorkspaces()
      .then((rows) => {
        if (live) setMachines(rows);
      })
      .catch((e) => {
        if (live) setFailure(String(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [enabled]);
  return { machines, failure, loading };
}

export function projectPath(key: string, machines: RemoteWorkspaceDto[]) {
  const match = /^remote:([^:]+):(.+)$/.exec(key);
  if (!match) return key;
  const name = machines.find((m) => m.id === match[1])?.name || 'Remote ' + match[1].slice(0, 6);
  return name + ' · ' + match[2];
}

export function ProjectFolderPicker({
  initialPath,
  onClose,
  onSelect,
  sources,
}: {
  initialPath?: string | null;
  onClose: () => void;
  onSelect: (key: string) => void;
  sources: ReturnType<typeof useWorkspaceMachines>;
}) {
  const [source, setSource] = useState('local');
  const { machines, failure, loading } = sources;
  const remote = source !== 'local';
  const prefix = 'remote:' + source + ':';
  const start = remote
    ? initialPath?.startsWith(prefix)
      ? initialPath.slice(prefix.length)
      : null
    : initialPath?.startsWith('remote:')
      ? null
      : initialPath;
  return (
    <FolderPickerModal
      key={source}
      remoteId={remote ? source : undefined}
      title="Add project workspace folder"
      initialPath={start}
      onClose={onClose}
      onSelect={(path) => onSelect(remote ? prefix + path.replaceAll('\\', '/') : path)}
      sourcePicker={
        <div className="space-y-1">
          <div className="flex items-center gap-3">
            <span className="text-[var(--text-muted)]">Location</span>
            <Combobox
              ariaLabel="Workspace location"
              className="flex-1 min-w-0"
              value={source}
              onChange={setSource}
              searchable={machines.length > 5}
              searchPlaceholder="Search machines…"
              options={[
                {
                  value: 'local',
                  label: 'This computer',
                  icon: <Monitor size={14} />,
                },
                ...machines.map((m) => ({
                  value: m.id,
                  label: m.name,
                  group: 'Remote workspaces',
                  badge: m.transport === 'ssh' ? 'SSH' : 'Agent',
                  icon: <Server size={14} />,
                })),
              ]}
            />
          </div>
          {loading && <div className="text-[var(--text-muted)]">Loading remote workspaces…</div>}
          {failure && <div role="alert">Could not load remote workspaces. {failure}</div>}
          {!loading && !failure && !machines.length && (
            <div className="text-[var(--text-muted)]">
              Add a remote workspace in Settings to browse another computer.
            </div>
          )}
        </div>
      }
    />
  );
}
