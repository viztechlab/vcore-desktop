import { ChevronDown, ChevronRight, Plus, Settings2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { profilesBridge, tauriBridge, type ProfileDto, type ProfilesSnapshot } from '../lib/tauri';
import { toast } from '../lib/toast';

interface AppLogoMenuProps {
  onNewConversation: () => void;
  onCreateProject?: () => void;
  onOpenPalette: () => void;
  onOpenSettings?: () => void;
  profilesSnapshot?: ProfilesSnapshot | null;
  onProfilesChange?: (next: ProfilesSnapshot) => void;
  onOpenNewProfile?: () => void;
  onOpenManageProfiles?: () => void;
  updateAvailable?: boolean;
  latestVersion?: string | null;
  onCheckUpdates?: () => void;
}

export function AppLogoMenu({
  onNewConversation,
  onCreateProject,
  onOpenPalette,
  onOpenSettings,
  profilesSnapshot,
  onProfilesChange,
  onOpenNewProfile,
  onOpenManageProfiles,
  updateAvailable,
  latestVersion,
  onCheckUpdates,
}: AppLogoMenuProps) {
  const [open, setOpen] = useState(false);
  const [submenu, setSubmenu] = useState<'file' | 'profiles' | 'zoom' | null>(null);
  const [version, setVersion] = useState('0.1.0');
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    tauriBridge
      .getAppVersion()
      .then((v) => {
        if (v) setVersion(v);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!open) return;
    const syncPos = () => {
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect) return;
      setMenuPos({ left: Math.max(8, rect.left), top: rect.bottom + 4 });
    };
    syncPos();
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        rootRef.current &&
        !rootRef.current.contains(target) &&
        (!menuRef.current || !menuRef.current.contains(target))
      ) {
        setOpen(false);
        setSubmenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setSubmenu(null);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', syncPos);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', syncPos);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !onProfilesChange) return;
    void profilesBridge
      .list()
      .then((res) => {
        if (res) onProfilesChange(res);
      })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const currentProfile = profilesSnapshot?.profiles.find((p) => p.isCurrent) ?? null;

  const handleProfileClick = async (p: ProfileDto) => {
    setOpen(false);
    setSubmenu(null);
    if (p.isCurrent) {
      toast.info(`You are already in "${p.name}".`);
      return;
    }
    try {
      const res = await profilesBridge.launch(p.id);
      if (res?.action === 'focused') {
        toast.info(`"${p.name}" is already running - focused existing window.`);
      } else {
        toast.info(`Launched "${p.name}".`);
      }
      window.setTimeout(() => {
        void profilesBridge.list().then((s) => s && onProfilesChange?.(s)).catch(() => undefined);
      }, 600);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const applyZoom = (delta: number | 'reset') => {
    const html = document.documentElement;
    const cur = parseFloat(html.dataset.zoom || '1') || 1;
    const next = delta === 'reset' ? 1 : Math.max(0.75, Math.min(1.5, Number((cur + delta).toFixed(2))));
    html.dataset.zoom = String(next);
    (html.style as unknown as Record<string, string>).zoom = String(next);
    setOpen(false);
    setSubmenu(null);
  };

  const handleCheckUpdates = async () => {
    if (onCheckUpdates) {
      setOpen(false);
      setSubmenu(null);
      onCheckUpdates();
      return;
    }
    setUpdateMsg('Checking...');
    try {
      const res = await tauriBridge.checkForUpdates();
      if (res?.updateAvailable) {
        setUpdateMsg(`Update available: v${res.latestVersion}`);
      } else {
        setUpdateMsg('Up to date');
      }
    } catch {
      setUpdateMsg('Up to date (offline)');
    }
    window.setTimeout(() => setUpdateMsg(null), 2600);
  };

  return (
    <div className="relative flex items-center" ref={rootRef}>
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          setSubmenu(null);
        }}
        className="flex items-center gap-1 px-1.5 py-1 rounded-md hover:bg-[var(--bg-hover)] transition-colors"
        title="VCORE Menu"
      >
        <img
          src="/assets/brand/logo-dark.png"
          alt="VCORE"
          className="h-4 w-auto pointer-events-none vcore-logo-dark"
        />
        <img
          src="/assets/brand/logo-light.png"
          alt="VCORE"
          className="h-4 w-auto pointer-events-none vcore-logo-light"
        />
        {currentProfile && !currentProfile.isDefault && (
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ background: currentProfile.color }}
            title={`Profile: ${currentProfile.name}`}
          />
        )}
        <ChevronDown size={11} style={{ color: 'var(--text-muted)' }} />
      </button>

      {open && menuPos && typeof document !== 'undefined' && createPortal(
        <div
          ref={menuRef}
          className="fixed z-[200] w-48 rounded-xl border py-1.5 text-xs shadow-2xl"
          style={{
            left: menuPos.left,
            top: menuPos.top,
            background: 'var(--bg-popover)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text)',
          }}
        >
          {/* File submenu */}
          <div
            className="relative"
            onMouseEnter={() => setSubmenu('file')}
          >
            <button
              type="button"
              className="w-full px-3 py-1.5 flex items-center justify-between hover:bg-[var(--bg-hover)] text-left"
              onClick={() => setSubmenu((s) => (s === 'file' ? null : 'file'))}
            >
              <span>File</span>
              <ChevronRight size={12} style={{ color: 'var(--text-muted)' }} />
            </button>
            {submenu === 'file' && (
              <div
                className="absolute left-full top-0 ml-1 w-56 rounded-xl border py-1.5 shadow-2xl"
                style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)' }}
              >
                <button
                  type="button"
                  className="w-full px-3 py-1.5 flex items-center justify-between hover:bg-[var(--bg-hover)] text-left"
                  onClick={() => {
                    setOpen(false);
                    setSubmenu(null);
                    onNewConversation();
                  }}
                >
                  <span>New Conversation</span>
                  <span className="text-[10.5px] font-mono" style={{ color: 'var(--text-dim)' }}>Ctrl+N</span>
                </button>
                {onCreateProject && (
                  <button
                    type="button"
                    className="w-full px-3 py-1.5 flex items-center justify-between hover:bg-[var(--bg-hover)] text-left"
                    onClick={() => {
                      setOpen(false);
                      setSubmenu(null);
                      onCreateProject();
                    }}
                  >
                    <span>Create Project</span>
                  </button>
                )}
                <button
                  type="button"
                  className="w-full px-3 py-1.5 flex items-center justify-between hover:bg-[var(--bg-hover)] text-left"
                  onClick={() => {
                    setOpen(false);
                    setSubmenu(null);
                    onOpenPalette();
                  }}
                >
                  <span>Open Command Palette</span>
                  <span className="text-[10.5px] font-mono" style={{ color: 'var(--text-dim)' }}>Ctrl+K</span>
                </button>
              </div>
            )}
          </div>

          {/* Zoom submenu */}
          <div
            className="relative"
            onMouseEnter={() => setSubmenu('zoom')}
          >
            <button
              type="button"
              className="w-full px-3 py-1.5 flex items-center justify-between hover:bg-[var(--bg-hover)] text-left"
              onClick={() => setSubmenu((s) => (s === 'zoom' ? null : 'zoom'))}
            >
              <span>Zoom</span>
              <ChevronRight size={12} style={{ color: 'var(--text-muted)' }} />
            </button>
            {submenu === 'zoom' && (
              <div
                className="absolute left-full top-0 ml-1 w-44 rounded-xl border py-1.5 shadow-2xl"
                style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)' }}
              >
                <button
                  type="button"
                  className="w-full px-3 py-1.5 flex items-center justify-between hover:bg-[var(--bg-hover)] text-left"
                  onClick={() => applyZoom(0.1)}
                >
                  <span>Zoom In</span>
                  <span className="text-[10.5px] font-mono" style={{ color: 'var(--text-dim)' }}>Ctrl+=</span>
                </button>
                <button
                  type="button"
                  className="w-full px-3 py-1.5 flex items-center justify-between hover:bg-[var(--bg-hover)] text-left"
                  onClick={() => applyZoom(-0.1)}
                >
                  <span>Zoom Out</span>
                  <span className="text-[10.5px] font-mono" style={{ color: 'var(--text-dim)' }}>Ctrl+-</span>
                </button>
                <button
                  type="button"
                  className="w-full px-3 py-1.5 flex items-center justify-between hover:bg-[var(--bg-hover)] text-left"
                  onClick={() => applyZoom('reset')}
                >
                  <span>Reset Zoom</span>
                  <span className="text-[10.5px] font-mono" style={{ color: 'var(--text-dim)' }}>Ctrl+0</span>
                </button>
              </div>
            )}
          </div>

          {/* Profiles submenu (Tauri desktop multi-profile) */}
          {profilesSnapshot && (onOpenNewProfile || onOpenManageProfiles) && (
            <div
              className="relative"
              onMouseEnter={() => setSubmenu('profiles')}
            >
              <button
                type="button"
                className="w-full px-3 py-1.5 flex items-center justify-between hover:bg-[var(--bg-hover)] text-left"
                onClick={() => setSubmenu((s) => (s === 'profiles' ? null : 'profiles'))}
              >
                <span>Profiles</span>
                <ChevronRight size={12} style={{ color: 'var(--text-muted)' }} />
              </button>
              {submenu === 'profiles' && (
                <div
                  className="absolute left-full top-0 ml-1 w-64 rounded-xl border py-1.5 shadow-2xl"
                  style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)' }}
                >
                  <div
                    className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider"
                    style={{ color: 'var(--text-dim)' }}
                  >
                    Active &amp; Saved Profiles
                  </div>
                  <div className="max-h-60 overflow-y-auto">
                    {profilesSnapshot.profiles.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className="w-full px-3 py-1.5 flex items-center justify-between gap-2 hover:bg-[var(--bg-hover)] text-left"
                        onClick={() => void handleProfileClick(p)}
                      >
                        <span className="flex items-center gap-2 min-w-0 flex-1">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ background: p.color }}
                          />
                          <span className="min-w-0 flex-1">
                            <span className={`block truncate ${p.isCurrent ? 'font-semibold' : ''}`}>
                              {p.name}
                            </span>
                            <span className="block text-[10px] truncate" style={{ color: 'var(--text-dim)' }}>
                              {p.isCurrent
                                ? `Current window · :${p.port}`
                                : p.running
                                  ? 'Running · Click to focus'
                                  : 'Stopped · Click to launch'}
                            </span>
                          </span>
                        </span>
                        <span className="text-[10px] font-mono shrink-0" style={{ color: 'var(--text-dim)' }}>
                          {p.isCurrent ? '●' : p.running ? '↗' : '▶'}
                        </span>
                      </button>
                    ))}
                  </div>
                  <div className="my-1 border-t" style={{ borderColor: 'var(--border-muted)' }} />
                  {onOpenNewProfile && (
                    <button
                      type="button"
                      className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-left"
                      onClick={() => {
                        setOpen(false);
                        setSubmenu(null);
                        onOpenNewProfile();
                      }}
                    >
                      <Plus size={12} style={{ color: 'var(--text-muted)' }} />
                      <span>New Profile…</span>
                    </button>
                  )}
                  {onOpenManageProfiles && (
                    <button
                      type="button"
                      className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-left"
                      onClick={() => {
                        setOpen(false);
                        setSubmenu(null);
                        onOpenManageProfiles();
                      }}
                    >
                      <Settings2 size={12} style={{ color: 'var(--text-muted)' }} />
                      <span>Manage Profiles…</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {onOpenSettings && (
            <button
              type="button"
              className="w-full px-3 py-1.5 flex items-center justify-between hover:bg-[var(--bg-hover)] text-left"
              onMouseEnter={() => setSubmenu(null)}
              onClick={() => {
                setOpen(false);
                setSubmenu(null);
                onOpenSettings();
              }}
            >
              <span>Settings</span>
              <span className="text-[10.5px] font-mono" style={{ color: 'var(--text-dim)' }}>Ctrl+,</span>
            </button>
          )}

          <div className="my-1 border-t" style={{ borderColor: 'var(--border-muted)' }} />
          <div className="px-3 py-1 text-[11px]" style={{ color: 'var(--text-dim)' }}>
            Version {version}
          </div>
          <button
            type="button"
            className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2"
            onClick={() => void handleCheckUpdates()}
          >
            <span>
              {updateMsg || (updateAvailable && latestVersion ? `Update Available (v${latestVersion})` : 'Check for Updates')}
            </span>
            {updateAvailable && !updateMsg && (
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ background: 'var(--accent)' }}
              />
            )}
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
}
