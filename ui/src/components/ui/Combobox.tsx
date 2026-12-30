import { Check, ChevronDown, Search } from 'lucide-react';
import { Fragment, ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface ComboboxOption {
  value: string;
  label: string;
  sublabel?: string;
  badge?: string;
  avatar?: string;
  icon?: ReactNode;
  group?: string;
  disabled?: boolean;
}

interface ComboboxProps {
  value: string;
  options: ComboboxOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  size?: 'sm' | 'md' | 'pill';
  placement?: 'auto' | 'top' | 'bottom';
  align?: 'start' | 'end';
  className?: string;
  menuClassName?: string;
  disabled?: boolean;
  title?: string;
  ariaLabel?: string;
  leadingIcon?: ReactNode;
}

export function Combobox({
  value,
  options,
  onChange,
  placeholder = 'Select…',
  searchable = false,
  searchPlaceholder = 'Filter options…',
  size = 'md',
  placement = 'auto',
  align = 'start',
  className = '',
  menuClassName = '',
  disabled = false,
  title,
  ariaLabel,
  leadingIcon,
}: ComboboxProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [menuPos, setMenuPos] = useState<{
    top?: number;
    bottom?: number;
    left?: number;
    right?: number;
    minWidth: number;
    maxHeight: number;
  } | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const selected = useMemo(
    () => options.find((o) => o.value === value) || null,
    [options, value]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) =>
      `${o.label} ${o.sublabel || ''} ${o.badge || ''} ${o.value}`.toLowerCase().includes(q)
    );
  }, [options, query]);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const gap = 6;
    const spaceBelow = window.innerHeight - rect.bottom - gap;
    const spaceAbove = rect.top - gap;
    const shouldDropUp =
      placement === 'top' ? true : placement === 'bottom' ? false : spaceBelow < 240 && spaceAbove > spaceBelow;
    const minWidth = Math.max(208, rect.width);

    const vertical = shouldDropUp
      ? {
          bottom: window.innerHeight - rect.top + gap,
          maxHeight: Math.max(120, Math.min(280, spaceAbove - 12)),
        }
      : {
          top: rect.bottom + gap,
          maxHeight: Math.max(120, Math.min(280, spaceBelow - 12)),
        };

    const horizontal =
      align === 'end'
        ? { right: Math.max(8, window.innerWidth - rect.right) }
        : { left: Math.max(8, Math.min(rect.left, window.innerWidth - Math.min(minWidth, 352) - 8)) };

    setMenuPos({ ...vertical, ...horizontal, minWidth });
  }, [align, placement]);

  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (!open) {
      setMenuPos(null);
    } else {
      setQuery('');
      const idx = Math.max(0, options.findIndex((o) => o.value === value));
      setHighlightIdx(idx);
    }
  }

  useLayoutEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      updatePosition();
      if (searchable) searchInputRef.current?.focus();
    });

    const onReflow = () => updatePosition();
    window.addEventListener('resize', onReflow);
    window.addEventListener('scroll', onReflow, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onReflow);
      window.removeEventListener('scroll', onReflow, true);
    };
  }, [open, searchable, updatePosition]);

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

  function selectValue(val: string) {
    onChange(val);
    setOpen(false);
  }

  const sizeClass =
    size === 'pill'
      ? 'h-7 px-2.5 rounded-full text-xs'
      : size === 'sm'
        ? 'h-7 px-2.5 rounded-lg text-xs'
        : 'h-8 px-2.5 rounded-lg text-xs';

  return (
    <div ref={rootRef} className={`relative inline-block ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        title={title || selected?.label || placeholder}
        aria-label={ariaLabel}
        aria-expanded={open}
        data-popup-open={open ? '' : undefined}
        onClick={() => !disabled && setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (!open) {
              setOpen(true);
            } else {
              const step = e.key === 'ArrowDown' ? 1 : -1;
              setHighlightIdx((i) => Math.max(0, Math.min(filtered.length - 1, i + step)));
            }
          } else if (e.key === 'Enter' && open && filtered[highlightIdx] && !filtered[highlightIdx].disabled) {
            e.preventDefault();
            selectValue(filtered[highlightIdx].value);
          }
        }}
        className={`w-full flex items-center justify-between gap-1.5 whitespace-nowrap outline-none text-left transition-all select-none disabled:opacity-50 disabled:cursor-not-allowed ${sizeClass}`}
        style={{
          background: open ? 'var(--bg-active)' : 'var(--bg-subtle)',
          border: '1px solid var(--oc-edge)',
          boxShadow: 'var(--oc-elevation-button)',
          color: selected ? 'var(--text)' : 'var(--text-muted)',
        }}
      >
        <span className="flex items-center gap-1.5 min-w-0 flex-1">
          {selected?.avatar && (
            <img src={selected.avatar} alt="" className="w-3.5 h-3.5 rounded object-cover shrink-0" />
          )}
          {!selected?.avatar && (selected?.icon || leadingIcon) && (
            <span className="shrink-0 opacity-80">{selected?.icon || leadingIcon}</span>
          )}
          <span className="truncate">{selected?.label || placeholder}</span>
        </span>
        <ChevronDown
          size={13}
          className={`shrink-0 opacity-55 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open &&
        menuPos &&
        createPortal(
          <div
            ref={menuRef}
            data-combobox-menu="true"
            className={`fixed z-[12100] max-w-[22rem] w-max rounded-xl border overflow-hidden oc-surface-floating ${menuClassName}`}
            style={{
              top: menuPos.top,
              bottom: menuPos.bottom,
              left: menuPos.left,
              right: menuPos.right,
              minWidth: menuPos.minWidth,
              borderColor: 'var(--oc-edge-strong)',
              backdropFilter: 'blur(18px)',
            }}
          >
            {searchable && (
              <div className="p-1.5 border-b flex items-center gap-1.5" style={{ borderColor: 'var(--border-muted)' }}>
                <Search size={12} style={{ color: 'var(--text-dim)' }} className="ml-1 shrink-0" />
                <input
                  ref={searchInputRef}
                  className="flex-1 bg-transparent outline-none text-xs h-6 min-w-0"
                  placeholder={searchPlaceholder}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setHighlightIdx(0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setHighlightIdx((i) => Math.min(filtered.length - 1, i + 1));
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setHighlightIdx((i) => Math.max(0, i - 1));
                    } else if (e.key === 'Enter' && filtered[highlightIdx] && !filtered[highlightIdx].disabled) {
                      e.preventDefault();
                      selectValue(filtered[highlightIdx].value);
                    }
                  }}
                />
              </div>
            )}

            <div className="overflow-y-auto p-1 space-y-0.5 text-xs" style={{ maxHeight: menuPos.maxHeight }}>
              {filtered.length === 0 ? (
                <div className="px-2.5 py-3 text-center text-[11px]" style={{ color: 'var(--text-dim)' }}>
                  No matching option
                </div>
              ) : (
                filtered.map((opt, idx) => {
                  const isSelected = opt.value === value;
                  const isHighlighted = idx === highlightIdx;
                  const showGroup = Boolean(opt.group) && (idx === 0 || filtered[idx - 1].group !== opt.group);
                  return (
                    <Fragment key={opt.value}>
                      {showGroup && (
                        <div
                          className="px-2 pt-1.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wider select-none"
                          style={{ color: 'var(--text-dim)' }}
                        >
                          {opt.group}
                        </div>
                      )}
                      <button
                        type="button"
                        disabled={opt.disabled}
                        onMouseEnter={() => setHighlightIdx(idx)}
                        onClick={() => !opt.disabled && selectValue(opt.value)}
                        className="w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2.5 text-left transition-colors disabled:opacity-40"
                        style={{
                          background: isSelected
                            ? 'var(--bg-active)'
                            : isHighlighted
                              ? 'var(--bg-hover)'
                              : 'transparent',
                          color: 'var(--text)',
                        }}
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          {opt.avatar && (
                            <img src={opt.avatar} alt="" className="w-4 h-4 rounded object-cover shrink-0" />
                          )}
                          {!opt.avatar && opt.icon && <span className="shrink-0 opacity-85">{opt.icon}</span>}
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium leading-snug">{opt.label}</div>
                            {opt.sublabel && (
                              <div className="truncate text-[10px] font-mono leading-tight" style={{ color: 'var(--text-dim)' }}>
                                {opt.sublabel}
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {opt.badge && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] border" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                              {opt.badge}
                            </span>
                          )}
                          <span className="w-3.5 flex items-center justify-center">
                            {isSelected && <Check size={12} style={{ color: 'var(--text)' }} />}
                          </span>
                        </div>
                      </button>
                    </Fragment>
                  );
                })
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
