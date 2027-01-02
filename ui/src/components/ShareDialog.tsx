import { Globe, Share2, Trash2, UserPlus, Users, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ShareGrantDto, UserDto, vcoreApi } from '../lib/api';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { Combobox } from './ui/Combobox';
import { Switch } from './ui/Switch';

export type ShareResourceType =
  | 'assistant'
  | 'skill'
  | 'mcp_server'
  | 'workflow'
  | 'artifact'
  | 'ai_backend'
  | 'ai_provider_group';

interface ShareDialogProps {
  open: boolean;
  resourceType: ShareResourceType;
  resourceId: string;
  resourceName: string;
  users: UserDto[];
  shares: ShareGrantDto[];
  onSharesChange: (next: ShareGrantDto[]) => void;
  onClose: () => void;
}

export function summarizeResourceShares(
  shares: ShareGrantDto[],
  resourceType: ShareResourceType,
  resourceId: string
): string {
  const mine = shares.filter((s) => s.resourceType === resourceType && s.resourceId === resourceId);
  if (mine.some((s) => s.subjectType === 'everyone')) return 'Shared · Everyone';
  if (mine.length === 0) return 'Private';
  return `Shared · ${mine.length}`;
}

export function ShareDialog({
  open,
  resourceType,
  resourceId,
  resourceName,
  users,
  shares,
  onSharesChange,
  onClose,
}: ShareDialogProps) {
  const backdrop = useBackdropDismiss(onClose);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [busy, setBusy] = useState(false);

  const resourceGrants = useMemo(
    () => shares.filter((s) => s.resourceType === resourceType && s.resourceId === resourceId),
    [shares, resourceType, resourceId]
  );
  const everyoneGrant = resourceGrants.find((g) => g.subjectType === 'everyone');
  const userGrants = resourceGrants.filter((g) => g.subjectType === 'user');
  const grantedUserIds = new Set(userGrants.map((g) => g.subjectId).filter(Boolean));
  const availableUsers = users.filter((u) => !grantedUserIds.has(u.id));

  if (!open) return null;

  async function toggleEveryone(next: boolean) {
    setBusy(true);
    try {
      if (next && !everyoneGrant) {
        const created = await vcoreApi.createShare({
          resourceType,
          resourceId,
          subjectType: 'everyone',
        });
        onSharesChange([...shares, created]);
      } else if (!next && everyoneGrant) {
        await vcoreApi.deleteShare(everyoneGrant.id);
        onSharesChange(shares.filter((s) => s.id !== everyoneGrant.id));
      }
    } finally {
      setBusy(false);
    }
  }

  async function addUserGrant() {
    if (!selectedUserId) return;
    setBusy(true);
    try {
      const created = await vcoreApi.createShare({
        resourceType,
        resourceId,
        subjectType: 'user',
        subjectId: selectedUserId,
      });
      onSharesChange([...shares, created]);
      setSelectedUserId('');
    } finally {
      setBusy(false);
    }
  }

  async function removeGrant(id: string) {
    setBusy(true);
    try {
      await vcoreApi.deleteShare(id);
      onSharesChange(shares.filter((s) => s.id !== id));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50" {...backdrop}>
      <div
        className="w-full max-w-md rounded-2xl border overflow-hidden oc-surface-floating text-xs"
        style={{ borderColor: 'var(--oc-edge-strong)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b flex items-center justify-between" style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}>
          <div className="flex items-center gap-2 min-w-0">
            <Share2 size={14} />
            <div className="truncate font-semibold">Share “{resourceName}”</div>
          </div>
          <button className="p-1 rounded-md hover:bg-[var(--bg-hover)]" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            Shared access lets recipients use this {resourceType.replace('_', ' ')} in HOST &amp; shared workspaces without modifying the original.
          </p>

          {/* Everyone toggle */}
          <div className="p-3 rounded-xl border flex items-center justify-between gap-3" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
            <div className="flex items-center gap-2.5">
              <Globe size={15} style={{ color: everyoneGrant ? 'var(--success)' : 'var(--text-muted)' }} />
              <div>
                <div className="font-medium">Everyone in VCORE Workspace</div>
                <div className="text-[11px]" style={{ color: 'var(--text-dim)' }}>
                  Any active user joining this desktop host can use it
                </div>
              </div>
            </div>
            <Switch
              checked={Boolean(everyoneGrant)}
              onCheckedChange={toggleEveryone}
              disabled={busy}
              ariaLabel="Share with everyone"
            />
          </div>

          {/* Add named user */}
          <div className="space-y-2">
            <div className="text-[11px] font-medium flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
              <Users size={12} /> Named People ({userGrants.length})
            </div>
            <div className="flex items-center gap-2">
              <Combobox
                className="flex-1"
                searchable
                value={selectedUserId}
                placeholder={availableUsers.length ? 'Select a workspace user…' : 'All users already granted'}
                options={availableUsers.map((u) => ({
                  value: u.id,
                  label: u.displayName,
                  sublabel: `@${u.username}`,
                  badge: u.isAdmin ? 'Admin' : undefined,
                }))}
                onChange={setSelectedUserId}
                disabled={busy || availableUsers.length === 0}
              />
              <button
                type="button"
                className="h-8 px-3 rounded-lg text-xs font-medium flex items-center gap-1 shrink-0 disabled:opacity-40"
                style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                disabled={busy || !selectedUserId}
                onClick={addUserGrant}
              >
                <UserPlus size={12} /> Grant
              </button>
            </div>

            {userGrants.length > 0 && (
              <div className="rounded-xl border divide-y max-h-40 overflow-y-auto" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
                {userGrants.map((g) => {
                  const u = users.find((x) => x.id === g.subjectId);
                  return (
                    <div key={g.id} className="px-3 py-2 flex items-center justify-between">
                      <div>
                        <div className="font-medium">{u?.displayName || g.subjectId}</div>
                        {u && <div className="text-[10px] font-mono" style={{ color: 'var(--text-dim)' }}>@{u.username}</div>}
                      </div>
                      <button
                        className="p-1 rounded hover:bg-[var(--bg-hover)]"
                        style={{ color: 'var(--error)' }}
                        onClick={() => removeGrant(g.id)}
                        disabled={busy}
                        title="Revoke"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="px-4 py-2.5 border-t flex justify-end" style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}>
          <button
            className="h-8 px-4 rounded-lg text-xs font-medium border hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border)' }}
            onClick={onClose}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
