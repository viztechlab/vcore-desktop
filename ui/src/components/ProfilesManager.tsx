import {
  Check,
  ExternalLink,
  FolderOpen,
  Layers,
  Loader2,
  Pencil,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { profilesBridge, type ProfileDto, type ProfilesSnapshot } from '../lib/tauri';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { ConfirmDialog } from './ConfirmDialog';
import { Switch } from './ui/Switch';

export const PROFILE_COLORS = [
  '#81c995',
  '#78a9ff',
  '#fdd663',
  '#f28b82',
  '#c58af9',
  '#67e8f9',
];

function slugifyPreview(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return cleaned || 'profile';
}

function nextAutoPort(profiles: ProfileDto[]): number {
  const used = new Set<number>();
  for (const p of profiles) {
    used.add(p.port);
    used.add(p.hostPort);
    used.add(p.pairingPort);
  }
  let api = 18791;
  while (used.has(api) || used.has(api + 100) || used.has(api + 200)) {
    api += 1;
  }
  return api;
}

interface NewProfileModalProps {
  open: boolean;
  snapshot: ProfilesSnapshot | null;
  onClose: () => void;
  onCreated: (next: ProfilesSnapshot) => void;
  onNotice: (msg: string) => void;
}

export function NewProfileModal({
  open,
  snapshot,
  onClose,
  onCreated,
  onNotice,
}: NewProfileModalProps) {
  const [name, setName] = useState('');
  const [color, setColor] = useState(PROFILE_COLORS[1]);
  const [copyBackends, setCopyBackends] = useState(false);
  const [launchNow, setLaunchNow] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const closeSafe = useCallback(() => {
    if (!saving) onClose();
  }, [saving, onClose]);
  const backdrop = useBackdropDismiss(closeSafe);

  const profileResetKey = `${open ? 1 : 0}|${snapshot?.profiles.length ?? 1}`;
  const [prevProfileResetKey, setPrevProfileResetKey] = useState('');
  if (prevProfileResetKey !== profileResetKey) {
    setPrevProfileResetKey(profileResetKey);
    if (open) {
      const count = snapshot?.profiles.length ?? 1;
      setName('');
      setColor(PROFILE_COLORS[count % PROFILE_COLORS.length]);
      setCopyBackends(false);
      setLaunchNow(true);
      setError(null);
    }
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, saving, onClose]);

  const previewPort = useMemo(
    () => nextAutoPort(snapshot?.profiles ?? []),
    [snapshot?.profiles],
  );
  const previewSlug = useMemo(() => slugifyPreview(name), [name]);
  const rootHint = snapshot?.profilesRootDir || '%LOCALAPPDATA%\\VCORE\\Profiles';

  if (!open) return null;

  async function submit() {
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Profile name is required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const next = await profilesBridge.create({
        name: trimmed,
        color,
        copyBackends,
        launchNow,
      });
      if (next) {
        onCreated(next);
        onNotice(
          next.launched
            ? `Created & launched "${trimmed}".`
            : `Created profile "${trimmed}".`,
        );
      }
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[9995] flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.58)', backdropFilter: 'blur(4px)' }}
      {...backdrop}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Create New Profile"
        className="w-full max-w-lg rounded-2xl border shadow-2xl overflow-hidden flex flex-col"
        style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
      >
        <div
          className="px-5 py-4 border-b flex items-start justify-between gap-3"
          style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
        >
          <div className="space-y-1">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Layers size={15} /> Create New Profile
            </h2>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Creates an isolated database, WebView2 session, and local server ports so you can run multiple instances side by side.
            </p>
          </div>
          <button
            type="button"
            onClick={closeSafe}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-muted)' }}
            aria-label="Close"
          >
            <X size={15} />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
              Profile name
            </label>
            <input
              autoFocus
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !saving) void submit();
              }}
              placeholder="e.g. Client Tester"
              className="w-full h-8 px-2.5 rounded-lg border outline-none text-xs"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
            />
            <div className="mt-1.5 text-[10.5px] font-mono break-all" style={{ color: 'var(--text-dim)' }}>
              Folder: {rootHint}\{previewSlug}
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium mb-1.5" style={{ color: 'var(--text-muted)' }}>
              Window color badge
            </label>
            <div className="flex items-center gap-2">
              {PROFILE_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  aria-label={`Color ${c}`}
                  className="w-6 h-6 rounded-full flex items-center justify-center transition-transform cursor-pointer"
                  style={{
                    background: c,
                    boxShadow: color === c ? '0 0 0 2px var(--bg-popover), 0 0 0 3.5px var(--text)' : 'none',
                  }}
                >
                  {color === c && <Check size={12} style={{ color: '#111214' }} strokeWidth={3} />}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium mb-1.5" style={{ color: 'var(--text-muted)' }}>
              Initial setup
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setCopyBackends(false)}
                className="p-2.5 rounded-xl border text-left transition-colors cursor-pointer"
                style={{
                  borderColor: !copyBackends ? 'var(--input-border-focus)' : 'var(--border)',
                  background: !copyBackends ? 'var(--bg-active)' : 'var(--bg-subtle)',
                }}
              >
                <div className="font-semibold text-xs">Start fresh</div>
                <div className="text-[10.5px] mt-0.5 leading-snug" style={{ color: 'var(--text-muted)' }}>
                  Clean database &amp; Local mode. Ideal for testing Host + User Join.
                </div>
              </button>
              <button
                type="button"
                onClick={() => setCopyBackends(true)}
                className="p-2.5 rounded-xl border text-left transition-colors cursor-pointer"
                style={{
                  borderColor: copyBackends ? 'var(--input-border-focus)' : 'var(--border)',
                  background: copyBackends ? 'var(--bg-active)' : 'var(--bg-subtle)',
                }}
              >
                <div className="font-semibold text-xs">Copy AI backends</div>
                <div className="text-[10.5px] mt-0.5 leading-snug" style={{ color: 'var(--text-muted)' }}>
                  Copies saved AI models &amp; keys from Default Profile; keeps chats empty.
                </div>
              </button>
            </div>
          </div>

          <div
            className="grid grid-cols-2 gap-3 p-3 rounded-xl border"
            style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
          >
            <div>
              <div className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                Local API port (auto)
              </div>
              <div className="text-[11px] font-mono mt-0.5">127.0.0.1:{previewPort}</div>
            </div>
            <div>
              <div className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                Host / Pairing ports
              </div>
              <div className="text-[11px] font-mono mt-0.5">
                {previewPort + 100} / {previewPort + 200}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between pt-0.5">
            <span className="text-xs">Launch new window immediately after creating</span>
            <Switch
              checked={launchNow}
              onCheckedChange={setLaunchNow}
              ariaLabel="Launch immediately"
            />
          </div>

          {error && (
            <div className="text-[11px]" style={{ color: 'var(--error)' }}>
              {error}
            </div>
          )}
        </div>

        <div
          className="px-5 py-3 border-t flex items-center justify-between gap-2"
          style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
        >
          <span className="text-[10.5px] font-mono" style={{ color: 'var(--text-dim)' }}>
            1 running instance per profile
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={closeSafe}
              disabled={saving}
              className="h-8 px-3.5 rounded-lg border text-xs font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"
              style={{ borderColor: 'var(--border)' }}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void submit()}
              disabled={saving}
              className="h-8 px-4 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            >
              {saving && <Loader2 size={12} className="animate-spin" />}
              {launchNow ? 'Create & Launch' : 'Create Profile'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

interface ManageProfilesModalProps {
  open: boolean;
  snapshot: ProfilesSnapshot | null;
  onClose: () => void;
  onRefresh: (next: ProfilesSnapshot) => void;
  onOpenNew: () => void;
  onNotice: (msg: string) => void;
}

export function ManageProfilesModal({
  open,
  snapshot,
  onClose,
  onRefresh,
  onOpenNew,
  onNotice,
}: ManageProfilesModalProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editColor, setEditColor] = useState(PROFILE_COLORS[0]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<ProfileDto | null>(null);

  const backdrop = useBackdropDismiss(onClose);

  useEffect(() => {
    if (!open) return;
    void profilesBridge.list().then((res) => {
      if (res) onRefresh(res);
    }).catch(() => undefined);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !confirmDelete) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, confirmDelete, onClose]);

  if (!open || !snapshot) return null;

  async function saveEdit(id: string) {
    const trimmed = editName.trim();
    if (!trimmed) return;
    setBusyId(id);
    try {
      const next = await profilesBridge.update({ id, name: trimmed, color: editColor });
      if (next) onRefresh(next);
      setEditingId(null);
      onNotice(`Updated profile "${trimmed}".`);
    } catch (e) {
      onNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }

  async function handleLaunch(p: ProfileDto) {
    setBusyId(p.id);
    try {
      const res = await profilesBridge.launch(p.id);
      if (res?.action === 'focused') {
        onNotice(`"${p.name}" is already running - focused existing window.`);
      } else {
        onNotice(`Launched "${p.name}" on port ${p.port}.`);
      }
      window.setTimeout(() => {
        void profilesBridge.list().then((s) => s && onRefresh(s)).catch(() => undefined);
      }, 600);
    } catch (e) {
      onNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(p: ProfileDto) {
    setBusyId(p.id);
    try {
      const next = await profilesBridge.remove(p.id);
      if (next) onRefresh(next);
      onNotice(`Deleted profile "${p.name}".`);
    } catch (e) {
      onNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
      setConfirmDelete(null);
    }
  }

  async function toggleAskOnStartup(enabled: boolean) {
    try {
      const next = await profilesBridge.setAskOnStartup(enabled);
      if (next) onRefresh(next);
    } catch (e) {
      onNotice(e instanceof Error ? e.message : String(e));
    }
  }

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[9994] flex items-center justify-center p-4"
        style={{ background: 'rgba(0,0,0,0.58)', backdropFilter: 'blur(4px)' }}
        {...backdrop}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Manage Profiles"
          className="w-full max-w-2xl max-h-[86vh] rounded-2xl border shadow-2xl overflow-hidden flex flex-col"
          style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
        >
          <div
            className="px-5 py-4 border-b flex items-start justify-between gap-3 shrink-0"
            style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
          >
            <div className="space-y-1">
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <Layers size={15} /> Manage Profiles
              </h2>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Each profile runs in its own isolated window &amp; folder. A profile that is already running cannot be launched twice.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)' }}
              aria-label="Close"
            >
              <X size={15} />
            </button>
          </div>

          <div className="p-5 space-y-3 overflow-y-auto flex-1 min-h-0">
            <div
              className="px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-3"
              style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
            >
              <div>
                <div className="text-xs font-medium">Ask which profile on startup</div>
                <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  When enabled and you have more than one profile, show the Profile Picker when opening VCORE Desktop directly.
                </div>
              </div>
              <Switch
                checked={snapshot.askOnStartup}
                onCheckedChange={(v) => void toggleAskOnStartup(v)}
                ariaLabel="Ask which profile on startup"
              />
            </div>

            <div className="space-y-2">
              {snapshot.profiles.map((p) => {
                const isEditing = editingId === p.id;
                const busy = busyId === p.id;
                return (
                  <div
                    key={p.id}
                    className="p-3 rounded-xl border space-y-2"
                    style={{
                      borderColor: p.isCurrent ? 'var(--border-strong)' : 'var(--border)',
                      background: 'var(--bg-subtle)',
                    }}
                  >
                    {isEditing ? (
                      <div className="space-y-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            autoFocus
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void saveEdit(p.id);
                              if (e.key === 'Escape') setEditingId(null);
                            }}
                            className="flex-1 min-w-[160px] h-8 px-2.5 rounded-lg border outline-none text-xs"
                            style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
                          />
                          <div className="flex items-center gap-1.5">
                            {PROFILE_COLORS.map((c) => (
                              <button
                                key={c}
                                type="button"
                                onClick={() => setEditColor(c)}
                                className="w-5 h-5 rounded-full cursor-pointer"
                                style={{
                                  background: c,
                                  boxShadow: editColor === c ? '0 0 0 2px var(--bg-subtle), 0 0 0 3.5px var(--text)' : 'none',
                                }}
                                aria-label={`Color ${c}`}
                              />
                            ))}
                          </div>
                        </div>
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="h-7 px-2.5 rounded-lg border text-[11px] hover:bg-[var(--bg-hover)]"
                            style={{ borderColor: 'var(--border)' }}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void saveEdit(p.id)}
                            className="h-7 px-3 rounded-lg text-[11px] font-medium disabled:opacity-40"
                            style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                          >
                            Save
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          <span
                            className="w-2.5 h-2.5 rounded-full mt-1.5 shrink-0"
                            style={{ background: p.color }}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-semibold truncate">{p.name}</span>
                              {p.isDefault && (
                                <span
                                  className="px-1.5 py-0.5 rounded-full text-[10px] border"
                                  style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                                >
                                  Default
                                </span>
                              )}
                              {p.isCurrent ? (
                                <span
                                  className="px-1.5 py-0.5 rounded-full text-[10px]"
                                  style={{ background: 'rgba(129,201,149,0.14)', color: 'var(--success)' }}
                                >
                                  This window
                                </span>
                              ) : p.running ? (
                                <span
                                  className="px-1.5 py-0.5 rounded-full text-[10px]"
                                  style={{ background: 'rgba(253,214,99,0.14)', color: 'var(--warning)' }}
                                >
                                  Running
                                </span>
                              ) : (
                                <span
                                  className="px-1.5 py-0.5 rounded-full text-[10px]"
                                  style={{ background: 'var(--bg)', color: 'var(--text-dim)' }}
                                >
                                  Stopped
                                </span>
                              )}
                              <span className="text-[10px] font-mono" style={{ color: 'var(--text-dim)' }}>
                                :{p.port} / :{p.hostPort} / :{p.pairingPort}
                              </span>
                            </div>
                            <div className="text-[10.5px] font-mono truncate mt-0.5" style={{ color: 'var(--text-dim)' }} title={p.dataDir}>
                              {p.dataDir}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {!p.isCurrent && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleLaunch(p)}
                              className="h-7 px-2.5 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-40"
                              style={
                                p.running
                                  ? { border: '1px solid var(--border-strong)', background: 'var(--bg-elevated)', color: 'var(--text)' }
                                  : { background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }
                              }
                            >
                              {p.running ? <ExternalLink size={11} /> : <Play size={11} />}
                              {p.running ? 'Focus' : 'Launch'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void profilesBridge.openFolder(p.id)}
                            className="h-7 w-7 rounded-lg border inline-flex items-center justify-center hover:bg-[var(--bg-hover)]"
                            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                            title="Open profile folder"
                            aria-label="Open profile folder"
                          >
                            <FolderOpen size={12} />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(p.id);
                              setEditName(p.name);
                              setEditColor(p.color);
                            }}
                            className="h-7 w-7 rounded-lg border inline-flex items-center justify-center hover:bg-[var(--bg-hover)]"
                            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                            title="Rename or change color"
                            aria-label="Edit profile"
                          >
                            <Pencil size={12} />
                          </button>
                          {!p.isDefault && (
                            <button
                              type="button"
                              disabled={p.running || busy}
                              onClick={() => setConfirmDelete(p)}
                              className="h-7 w-7 rounded-lg border inline-flex items-center justify-center hover:bg-[var(--bg-hover)] disabled:opacity-35 disabled:cursor-not-allowed"
                              style={{ borderColor: 'var(--border)', color: 'var(--error)' }}
                              title={p.running ? 'Close this profile window before deleting' : 'Delete profile'}
                              aria-label="Delete profile"
                            >
                              <Trash2 size={12} />
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div
            className="px-5 py-3 border-t flex items-center justify-between gap-2 shrink-0"
            style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
          >
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenNew();
              }}
              className="h-8 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-strong)' }}
            >
              <Plus size={13} /> New Profile
            </button>
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-4 rounded-lg text-xs font-medium"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            >
              Done
            </button>
          </div>
        </div>
      </div>

      {confirmDelete && (
        <ConfirmDialog
          variant="danger"
          title="Delete profile?"
          message={
            <>
              Delete <span className="font-semibold text-[var(--text)]">{confirmDelete.name}</span>? Its local database and WebView2 data folder will be permanently removed.
            </>
          }
          confirmText="Delete"
          onYes={() => void handleDelete(confirmDelete)}
          onNo={() => setConfirmDelete(null)}
        />
      )}
    </>,
    document.body,
  );
}

interface StartupProfilePickerProps {
  open: boolean;
  snapshot: ProfilesSnapshot | null;
  onContinue: () => void;
  onRefresh: (next: ProfilesSnapshot) => void;
  onOpenNew: () => void;
  onNotice: (msg: string) => void;
}

export function StartupProfilePicker({
  open,
  snapshot,
  onContinue,
  onRefresh,
  onOpenNew,
  onNotice,
}: StartupProfilePickerProps) {
  if (!open || !snapshot) return null;

  async function pick(p: ProfileDto) {
    if (p.isCurrent) {
      await profilesBridge.dismissStartupPrompt();
      onContinue();
      return;
    }
    try {
      const res = await profilesBridge.launch(p.id);
      if (res?.action === 'focused') {
        onNotice(`Focused running window "${p.name}".`);
      } else {
        onNotice(`Launched "${p.name}".`);
      }
      await profilesBridge.dismissStartupPrompt();
      onContinue();
    } catch (e) {
      onNotice(e instanceof Error ? e.message : String(e));
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center p-6"
      style={{ background: 'var(--bg)', color: 'var(--text)' }}
    >
      <div className="w-full max-w-2xl space-y-6">
        <div className="text-center space-y-1.5">
          <div className="inline-flex items-center justify-center gap-2 mb-1">
            <img src="/assets/brand/logo-dark.png" alt="VCORE" className="h-6 w-auto vcore-logo-dark" />
            <img src="/assets/brand/logo-light.png" alt="VCORE" className="h-6 w-auto vcore-logo-light" />
          </div>
          <h1 className="text-lg font-semibold tracking-tight">Choose a profile</h1>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Open your workspace or launch another isolated instance.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
          {snapshot.profiles.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => void pick(p)}
              className="p-4 rounded-2xl border flex flex-col items-center gap-2.5 text-center transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ borderColor: p.isCurrent ? 'var(--border-strong)' : 'var(--border)', background: 'var(--bg-subtle)' }}
            >
              <span
                className="w-11 h-11 rounded-full flex items-center justify-center text-sm font-bold"
                style={{ background: p.color, color: '#111214' }}
              >
                {p.name.trim().slice(0, 2).toUpperCase() || 'PR'}
              </span>
              <div className="space-y-0.5 min-w-0 w-full">
                <div className="text-xs font-semibold truncate">{p.name}</div>
                <div className="text-[10.5px] font-mono" style={{ color: 'var(--text-dim)' }}>
                  {p.isCurrent ? 'Current · Click to continue' : p.running ? 'Running · Focus' : `:${p.port}`}
                </div>
              </div>
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              void profilesBridge.dismissStartupPrompt();
              onContinue();
              onOpenNew();
            }}
            className="p-4 rounded-2xl border border-dashed flex flex-col items-center justify-center gap-2 text-center transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-strong)', background: 'transparent', color: 'var(--text-muted)' }}
          >
            <span
              className="w-11 h-11 rounded-full flex items-center justify-center border border-dashed"
              style={{ borderColor: 'var(--border-strong)' }}
            >
              <Plus size={18} />
            </span>
            <span className="text-xs font-medium">New Profile</span>
          </button>
        </div>

        <div className="flex items-center justify-center gap-2.5 text-xs" style={{ color: 'var(--text-muted)' }}>
          <Switch
            checked={snapshot.askOnStartup}
            onCheckedChange={(v) => {
              void profilesBridge.setAskOnStartup(v).then((next) => next && onRefresh(next));
            }}
            ariaLabel="Ask on startup"
          />
          <span>Ask on startup</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
