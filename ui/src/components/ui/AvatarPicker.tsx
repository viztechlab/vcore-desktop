import { Check, ChevronDown, Lock, Palette, Search, UserRound, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AvatarDto } from '../../lib/api';
import {
  DEFAULT_PALETTES_V3,
  renderAvatarFrame,
  type AvatarPalette,
} from '../../lib/pixel-avatar';

type AvatarTab = 'mine' | 'presets' | 'all';

function normalizePalette(raw: Record<string, unknown> | undefined | null): AvatarPalette {
  return {
    ...(DEFAULT_PALETTES_V3[0] as AvatarPalette),
    ...((raw ?? {}) as unknown as AvatarPalette),
    artVersion: 'v3',
    v3Parts: { version: 1 },
  };
}

function AvatarSpriteCanvas({
  palette,
  size = 40,
  className = '',
}: {
  palette: Record<string, unknown> | undefined | null;
  size?: number;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, c.width, c.height);
    renderAvatarFrame(ctx, 'idle', 0, normalizePalette(palette), 0, 0, 1);
  }, [palette]);

  return (
    <canvas
      ref={ref}
      width={64}
      height={64}
      style={{
        width: size,
        height: size,
        imageRendering: 'pixelated',
        borderColor: 'var(--border)',
        background: 'var(--bg)',
      }}
      className={`rounded-md border shrink-0 ${className}`}
    />
  );
}

export interface AvatarPickerProps {
  value: string;
  avatars: AvatarDto[];
  onChange: (avatarId: string) => void;
  emptyLabel?: string;
  emptySublabel?: string;
  className?: string;
  disabled?: boolean;
  ariaLabel?: string;
  onOpenStudio?: () => void;
}

export function AvatarPicker({
  value,
  avatars,
  onChange,
  emptyLabel = 'Default character',
  emptySublabel = 'Use standard sprite',
  className = '',
  disabled = false,
  ariaLabel = 'Choose avatar',
  onOpenStudio,
}: AvatarPickerProps) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<AvatarTab>('mine');
  const [query, setQuery] = useState('');
  const [menuPos, setMenuPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const selected = useMemo(
    () => avatars.find((a) => a.id === value) ?? null,
    [avatars, value],
  );

  const myCount = useMemo(() => avatars.filter((a) => !a.isBuiltin).length, [avatars]);
  const presetCount = avatars.length - myCount;

  const tabs: { key: AvatarTab; label: string; count: number }[] = useMemo(
    () => [
      { key: 'mine', label: 'My Avatars', count: myCount },
      { key: 'presets', label: 'Presets', count: presetCount },
      { key: 'all', label: 'All', count: avatars.length },
    ],
    [myCount, presetCount, avatars.length],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return avatars.filter((a) => {
      if (tab === 'mine' && a.isBuiltin) return false;
      if (tab === 'presets' && !a.isBuiltin) return false;
      if (!q) return true;
      return a.name.toLowerCase().includes(q);
    });
  }, [avatars, tab, query]);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const gap = 6;
    const desiredWidth = Math.min(392, Math.max(320, rect.width));
    const spaceBelow = window.innerHeight - rect.bottom - gap;
    const spaceAbove = rect.top - gap;
    const dropUp = spaceBelow < 320 && spaceAbove > spaceBelow;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - desiredWidth - 8));

    if (dropUp) {
      setMenuPos({
        bottom: window.innerHeight - rect.top + gap,
        left,
        width: desiredWidth,
        maxHeight: Math.max(220, Math.min(380, spaceAbove - 12)),
      });
    } else {
      setMenuPos({
        top: rect.bottom + gap,
        left,
        width: desiredWidth,
        maxHeight: Math.max(220, Math.min(380, spaceBelow - 12)),
      });
    }
  }, []);

  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (!open) {
      setMenuPos(null);
    } else {
      // Always open on "My Avatars" by default per user preference
      setTab('mine');
      setQuery('');
    }
  }

  useLayoutEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      updatePosition();
      searchInputRef.current?.focus();
    });

    const onReflow = () => updatePosition();
    window.addEventListener('resize', onReflow);
    window.addEventListener('scroll', onReflow, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onReflow);
      window.removeEventListener('scroll', onReflow, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  function pick(id: string) {
    onChange(id);
    setOpen(false);
  }

  return (
    <div ref={rootRef} className={`relative w-full ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        data-popup-open={open ? '' : undefined}
        onClick={() => !disabled && setOpen((v) => !v)}
        className="w-full min-h-[46px] px-2.5 py-1.5 rounded-xl border flex items-center justify-between gap-2.5 text-left transition-all outline-none disabled:opacity-50 disabled:cursor-not-allowed"
        style={{
          background: open ? 'var(--bg-active)' : 'var(--bg-subtle)',
          borderColor: open ? 'var(--oc-edge-strong)' : 'var(--oc-edge)',
          boxShadow: 'var(--oc-elevation-button)',
          color: 'var(--text)',
        }}
      >
        <span className="flex items-center gap-2.5 min-w-0 flex-1">
          {selected ? (
            <AvatarSpriteCanvas palette={selected.paletteJson} size={32} />
          ) : (
            <span
              className="w-8 h-8 rounded-md border border-dashed flex items-center justify-center shrink-0"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--text-dim)', background: 'var(--bg)' }}
            >
              <UserRound size={15} />
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-medium truncate leading-snug">
              {selected ? selected.name : emptyLabel}
            </span>
            <span
              className="block text-[10.5px] truncate leading-tight"
              style={{ color: 'var(--text-dim)' }}
            >
              {selected ? (selected.isBuiltin ? 'Preset avatar' : 'My Avatar') : emptySublabel}
            </span>
          </span>
        </span>
        <span className="flex items-center gap-1 shrink-0">
          {selected && !disabled && (
            <span
              role="button"
              tabIndex={-1}
              title="Reset to default"
              onClick={(e) => {
                e.stopPropagation();
                onChange('');
              }}
              className="p-1 rounded-md hover:bg-[var(--bg-hover)] opacity-65 hover:opacity-100"
              style={{ color: 'var(--text-muted)' }}
            >
              <X size={12} />
            </span>
          )}
          <ChevronDown
            size={14}
            className={`opacity-60 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
          />
        </span>
      </button>

      {open &&
        menuPos &&
        createPortal(
          <div
            ref={menuRef}
            className="fixed z-[12100] rounded-xl border overflow-hidden oc-surface-floating flex flex-col"
            style={{
              top: menuPos.top,
              bottom: menuPos.bottom,
              left: menuPos.left,
              width: menuPos.width,
              maxHeight: menuPos.maxHeight,
              borderColor: 'var(--oc-edge-strong)',
              backdropFilter: 'blur(18px)',
            }}
          >
            {/* Tabs + Search */}
            <div className="p-2 border-b space-y-2 shrink-0" style={{ borderColor: 'var(--border-muted)' }}>
              <div
                role="tablist"
                aria-label="Avatar category"
                className="grid grid-cols-3 rounded-lg border p-0.5 gap-0.5 text-[11px]"
                style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
              >
                {tabs.map((t) => {
                  const active = tab === t.key;
                  return (
                    <button
                      key={t.key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setTab(t.key)}
                      className="h-7 px-2 rounded-md font-medium inline-flex items-center justify-center gap-1 transition-colors"
                      style={
                        active
                          ? { background: 'var(--bg-active)', color: 'var(--text)' }
                          : { color: 'var(--text-muted)' }
                      }
                    >
                      {t.key === 'presets' && <Lock size={10} className="opacity-75" />}
                      <span className="truncate">{t.label}</span>
                      <span className="text-[10px] opacity-65">{t.count}</span>
                    </button>
                  );
                })}
              </div>

              <div
                className="flex items-center gap-1.5 px-2 h-7 rounded-lg border"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
              >
                <Search size={12} style={{ color: 'var(--text-dim)' }} className="shrink-0" />
                <input
                  ref={searchInputRef}
                  className="flex-1 bg-transparent outline-none text-xs min-w-0"
                  placeholder="Search avatars…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="p-0.5 rounded hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--text-dim)' }}
                    aria-label="Clear search"
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
            </div>

            {/* Body */}
            <div className="overflow-y-auto p-2 space-y-2 flex-1 min-h-0">
              {/* Default / None row */}
              {!query.trim() && (
                <button
                  type="button"
                  onClick={() => pick('')}
                  className="w-full px-2.5 py-2 rounded-lg border flex items-center justify-between gap-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    borderColor: value === '' ? 'var(--accent)' : 'var(--border-muted)',
                    background: value === '' ? 'var(--bg-active)' : 'transparent',
                  }}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-7 h-7 rounded-md border border-dashed flex items-center justify-center shrink-0"
                      style={{ borderColor: 'var(--border-strong)', color: 'var(--text-dim)' }}
                    >
                      <UserRound size={13} />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-xs font-medium truncate">{emptyLabel}</span>
                      <span className="block text-[10px] truncate" style={{ color: 'var(--text-dim)' }}>
                        {emptySublabel}
                      </span>
                    </span>
                  </span>
                  {value === '' && <Check size={13} className="shrink-0" />}
                </button>
              )}

              {filtered.length === 0 ? (
                <div className="py-6 px-3 text-center space-y-2">
                  <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    {tab === 'mine' && myCount === 0
                      ? 'You have no custom avatars yet.'
                      : 'No avatars match your filter.'}
                  </div>
                  {tab === 'mine' && myCount === 0 && (
                    <div className="flex items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => setTab('presets')}
                        className="h-7 px-2.5 rounded-lg border text-[11px] font-medium hover:bg-[var(--bg-hover)]"
                        style={{ borderColor: 'var(--border)' }}
                      >
                        Browse Presets
                      </button>
                      {onOpenStudio && (
                        <button
                          type="button"
                          onClick={() => {
                            setOpen(false);
                            onOpenStudio();
                          }}
                          className="h-7 px-2.5 rounded-lg text-[11px] font-medium inline-flex items-center gap-1"
                          style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                        >
                          <Palette size={11} /> Avatar Studio
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-1.5">
                  {filtered.map((av) => {
                    const isSelected = av.id === value;
                    return (
                      <button
                        key={av.id}
                        type="button"
                        onClick={() => pick(av.id)}
                        title={av.name}
                        className="relative p-2 rounded-xl border flex flex-col items-center gap-1.5 text-center transition-all hover:bg-[var(--bg-hover)]"
                        style={{
                          borderColor: isSelected ? 'var(--accent)' : 'var(--border-muted)',
                          background: isSelected ? 'var(--bg-active)' : 'var(--bg-subtle)',
                        }}
                      >
                        {isSelected && (
                          <span
                            className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full flex items-center justify-center"
                            style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                          >
                            <Check size={10} />
                          </span>
                        )}
                        {av.isBuiltin && !isSelected && (
                          <span
                            className="absolute top-1.5 right-1.5 opacity-45"
                            title="Built-in preset"
                          >
                            <Lock size={9} />
                          </span>
                        )}
                        <AvatarSpriteCanvas palette={av.paletteJson} size={44} />
                        <span className="w-full text-[11px] font-medium truncate leading-tight">
                          {av.name}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Footer shortcut to Avatar Studio if provided */}
            {onOpenStudio && (
              <div
                className="px-2.5 py-1.5 border-t flex items-center justify-between shrink-0"
                style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
              >
                <span className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                  Want a custom look?
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenStudio();
                  }}
                  className="text-[11px] font-medium inline-flex items-center gap-1 hover:underline"
                  style={{ color: 'var(--text)' }}
                >
                  <Palette size={11} /> Open Avatar Studio
                </button>
              </div>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
