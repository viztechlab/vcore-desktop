import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Eye, Lock, Shield, ShieldAlert } from 'lucide-react';
import { readPreferences } from '../lib/preferences';

export type ExecMode = 'agent' | 'plan' | 'ask';
export type PermMode = 'auto' | 'ask' | 'allow' | 'deny-readonly';

const MODE_OPTIONS: Array<{ value: ExecMode; label: string; sublabel: string }> = [
  { value: 'agent', label: 'Agent', sublabel: 'Full workspace tools' },
  { value: 'plan', label: 'Plan', sublabel: 'Read-only + planning' },
  { value: 'ask', label: 'Ask', sublabel: 'Read-only Q&A (no write/shell)' },
];

const PERM_OPTIONS: Array<{
  value: PermMode;
  label: string;
  sublabel: string;
  icon: typeof Shield;
}> = [
  { value: 'ask', label: 'Ask perms', sublabel: 'Ask before every write or shell command', icon: Lock },
  { value: 'auto', label: 'Auto', sublabel: 'Automatically decide if commands run', icon: Shield },
  { value: 'allow', label: 'Allow all', sublabel: 'Run all tools & commands without asking', icon: ShieldAlert },
  { value: 'deny-readonly', label: 'Read-only', sublabel: 'Block write & shell tools', icon: Eye },
];

const MODE_LABEL: Record<ExecMode, string> = {
  agent: 'Agent',
  plan: 'Plan',
  ask: 'Ask',
};

const PERM_LABEL: Record<PermMode, string> = {
  auto: 'Auto',
  allow: 'Allow all',
  ask: 'Ask perms',
  'deny-readonly': 'Read-only',
};

const PERM_ICON: Record<PermMode, typeof Shield> = {
  auto: Shield,
  allow: ShieldAlert,
  ask: Lock,
  'deny-readonly': Eye,
};

const PERM_COLOR: Record<PermMode, string> = {
  'deny-readonly': 'var(--error)',
  allow: 'var(--accent)',
  auto: 'var(--text-muted)',
  ask: 'var(--warning)',
};

export function ModePermissionPicker({
  execMode,
  permMode,
  onExecModeChange,
  onPermModeChange,
  showPermissions = true,
}: {
  execMode: ExecMode;
  permMode: PermMode;
  onExecModeChange: (m: ExecMode) => void;
  onPermModeChange: (p: PermMode) => void;
  showPermissions?: boolean;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; bottom: number }>({ left: 0, bottom: 0 });
  const settingsDefaultPerm = open ? readPreferences().defaultPermMode : 'auto';

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const width = 272;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const bottom = Math.max(8, window.innerHeight - rect.top + 6);
    setPos({ left, bottom });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const nonDefaultPerm = showPermissions && execMode === 'agent' && permMode !== 'auto';
  const tooltip = showPermissions
    ? `Mode: ${MODE_LABEL[execMode]} · Permissions: ${PERM_LABEL[permMode]}`
    : `Execution Mode: ${MODE_LABEL[execMode]}`;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={tooltip}
        aria-expanded={open}
        aria-haspopup="menu"
        className="h-7 px-1.5 rounded-lg border border-transparent hover:bg-[var(--bg-hover)] inline-flex items-center gap-1 text-xs shrink-0 transition-colors"
        style={{
          background: open ? 'var(--bg-hover)' : 'transparent',
          color: 'var(--text)',
        }}
      >
        <span>{MODE_LABEL[execMode]}</span>
        {nonDefaultPerm &&
          (() => {
            const PermIcon = PERM_ICON[permMode];
            return (
              <PermIcon
                size={13}
                className="shrink-0"
                style={{ color: PERM_COLOR[permMode] }}
                aria-hidden="true"
              />
            );
          })()}
        <ChevronDown size={12} className="shrink-0 text-[var(--text-muted)]" />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            className="fixed z-[200] w-[272px] max-w-[calc(100vw-16px)] rounded-xl border p-1.5 shadow-xl text-xs"
            style={{
              left: pos.left,
              bottom: pos.bottom,
              background: 'var(--bg-popover)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text)',
            }}
          >
            <div
              className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider"
              style={{ color: 'var(--text-dim)' }}
            >
              Execution Mode
            </div>
            {MODE_OPTIONS.map((opt) => {
              const active = execMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  onClick={() => {
                    onExecModeChange(opt.value);
                    if (!showPermissions) setOpen(false);
                  }}
                  className="w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  style={active ? { background: 'var(--bg-active)' } : undefined}
                >
                  <div className="min-w-0">
                    <div className="font-medium leading-tight">{opt.label}</div>
                    <div className="text-[11px] leading-tight mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      {opt.sublabel}
                    </div>
                  </div>
                  {active && <Check size={13} className="shrink-0" style={{ color: 'var(--text)' }} />}
                </button>
              );
            })}

            {showPermissions && (
              <>
                <div className="my-1.5 border-t" style={{ borderColor: 'var(--border)' }} />
                <div className="px-2 py-1 flex items-center justify-between">
                  <span
                    className="text-[10px] font-semibold uppercase tracking-wider"
                    style={{ color: 'var(--text-dim)' }}
                  >
                    Tool Permissions
                  </span>
                  {execMode !== 'agent' && (
                    <span className="text-[10px]" style={{ color: 'var(--text-dim)' }}>
                      Agent only
                    </span>
                  )}
                </div>
                {PERM_OPTIONS.map((opt) => {
                  const active = permMode === opt.value;
                  const Icon = opt.icon;
                  const isFromSettings = opt.value === settingsDefaultPerm;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={active}
                      onClick={() => {
                        onPermModeChange(opt.value);
                        setOpen(false);
                      }}
                      className={`w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors hover:bg-[var(--bg-hover)] ${
                        execMode !== 'agent' ? 'opacity-50' : ''
                      }`}
                      style={active ? { background: 'var(--bg-active)' } : undefined}
                    >
                      <div className="flex items-start gap-2 min-w-0">
                        <Icon
                          size={14}
                          className="shrink-0 mt-0.5"
                          style={{ color: active ? 'var(--text)' : 'var(--text-muted)' }}
                        />
                        <div className="min-w-0">
                          <div className="font-medium leading-tight flex items-center gap-1.5 flex-wrap">
                            <span>{opt.label}</span>
                            {isFromSettings && (
                              <span
                                className="px-1.5 py-0.5 rounded-full text-[10px] font-normal leading-none"
                                style={{
                                  background: 'var(--bg-hover)',
                                  color: 'var(--text-muted)',
                                  border: '1px solid var(--border)',
                                }}
                              >
                                From settings
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] leading-tight mt-0.5" style={{ color: 'var(--text-muted)' }}>
                            {opt.sublabel}
                          </div>
                        </div>
                      </div>
                      {active && <Check size={13} className="shrink-0" style={{ color: 'var(--text)' }} />}
                    </button>
                  );
                })}
              </>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
