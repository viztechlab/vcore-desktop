import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useCommittedRef } from '../lib/use-committed-ref';
import { createPortal } from 'react-dom';
import { AudioLines, Check, ChevronDown, ChevronRight, Cpu, FileText, Image as ImageIcon, Layers, Search, Settings2, Type, Video, Wand2 } from 'lucide-react';
import type { ProviderDto, ThinkingProfileDto } from '../lib/api';
import { effortFor, effortLabel, modelKey, profileFor } from '../lib/thinking';

export interface ModelPickerProps {
  providers: ProviderDto[];
  profiles: ThinkingProfileDto[];
  efforts: Record<string, string>;
  selectedProviderId: string;
  onSelectProviderId: (model: ProviderDto, level?: string) => void;
  onOpenSettings: () => void;
  /** Bumped by the composer `/model` slash command to open this picker. */
  openSignal?: number;
  /** Dropdown direction; the landing page opens downward, the composer upward. */
  placement?: 'top' | 'bottom' | 'auto';
  /** `landing` matches the new-conversation pill row; `ghost` matches the compact borderless composer toolbar. */
  appearance?: 'default' | 'landing' | 'ghost';
}

const PROVIDER_LABELS: Record<string, string> = {
  opencode_local: 'OpenCode Free',
  opencode_zen: 'OpenCode Zen',
  opencode_go: 'OpenCode Go',
  orchestrator: 'Orchestrator',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  openai_codex: 'OpenAI Codex',
  gemini: 'Google Gemini',
  gemini_oauth: 'Google Gemini (OAuth)',
  openrouter: 'OpenRouter',
  vercel_ai_gateway: 'Vercel AI Gateway',
  azure_openai: 'Azure OpenAI',
  github_copilot: 'GitHub Copilot',
  m365_copilot: 'Microsoft 365 Copilot',
  antigravity: 'Antigravity Built-in',
  custom: 'Custom',
};

export function formatContextWindow(tokens?: number | null): string | null {
  if (!tokens || tokens <= 0) return null;
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  return `${Math.round(tokens / 1000)}k`;
}

/** Filter predicate shared by the list and by query changes (so query edits can
 *  immediately highlight the first match without waiting a render). */
function matchesModelQuery(p: ProviderDto, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [p.name, p.modelDisplayName || '', p.providerType, p.modelId, p.groupName || '', PROVIDER_LABELS[p.providerType] || '']
    .join(' ')
    .toLowerCase()
    .includes(q);
}

function groupKeyOf(p: ProviderDto): string {
  return p.groupId ? `g:${p.groupId}` : `p:${p.providerType}`;
}

const MENU_WIDTH_PX = 448;
const panel = 'fixed z-[200] rounded-xl border border-[var(--border)] bg-[var(--bg-popover)] text-[var(--text)] shadow-xl text-xs p-1';
const row = 'flex items-center w-full gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-active)] outline-none';

/** Small capability icons under a model row (text, PDF, audio, image input /
 *  vision, video input, then image GENERATION). Input capability and output
 *  capability are separate flags: a model can read pictures without drawing
 *  them and vice versa. */
function CapabilityIcons({ p }: { p: ProviderDto }) {
  const items = [
    { Icon: Type, title: 'Text' },
    p.supportsPdf ? { Icon: FileText, title: 'PDF input' } : null,
    p.supportsAudio ? { Icon: AudioLines, title: 'Audio input' } : null,
    p.isVision ? { Icon: ImageIcon, title: 'Image input (vision)' } : null,
    p.supportsVideo ? { Icon: Video, title: 'Video input' } : null,
    p.supportsImageGen ? { Icon: Wand2, title: 'Can generate images (generate_image tool)' } : null,
  ].filter((v): v is { Icon: typeof Type; title: string } => v !== null);
  return (
    <span className="flex items-center gap-1 mt-0.5 text-[var(--text-muted)]">
      {items.map(({ Icon, title }) => (
        <span key={title} title={title} aria-label={title} className="inline-flex">
          <Icon size={11} />
        </span>
      ))}
    </span>
  );
}

export function ModelPicker({ providers, profiles, efforts, selectedProviderId, onSelectProviderId, onOpenSettings, openSignal, placement = 'top', appearance = 'default' }: ModelPickerProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const sub = useRef<HTMLDivElement>(null);
  const pending = useRef<number | undefined>(undefined);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hover, setHover] = useState('');
  const [subOpen, setSubOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number }>({ left: 0, maxHeight: 300 });
  const [side, setSide] = useState({ left: 0, top: 0 });

  const selected = providers.find((p) => p.id === selectedProviderId);
  const q = query.trim().toLowerCase();
  const visible = useMemo(
    () => providers.filter((p) => matchesModelQuery(p, query)),
    [providers, query],
  );

  // External "open" trigger (composer `/model` slash command).
  useEffect(() => {
    if (openSignal && openSignal > 0) openMenu();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSignal]);

  const grouped = useMemo(() => {
    const map = new Map<string, { key: string; label: string; isExplicitGroup: boolean; items: ProviderDto[] }>();
    for (const p of visible) {
      const key = groupKeyOf(p);
      const label = p.groupName || PROVIDER_LABELS[p.providerType] || p.providerType;
      let bucket = map.get(key);
      if (!bucket) {
        bucket = { key, label, isExplicitGroup: Boolean(p.groupId), items: [] };
        map.set(key, bucket);
      }
      bucket.items.push(p);
    }
    return Array.from(map.values());
  }, [visible]);

  const current = visible.find((p) => p.id === hover);
  const profile = current && profileFor(current, profiles);
  const effort = (p: ProviderDto) => effortFor(profileFor(p, profiles), efforts[modelKey(p)], p.thinkingLevel);
  const level = selected && effort(selected);
  const selectedCtx = formatContextWindow(selected?.effectiveContextWindow ?? selected?.contextWindow);

  function toggleGroup(key: string) {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  // Allow diagonal movement into the effort menu across neighbouring rows.
  function highlight(id: string, delay = false) {
    window.clearTimeout(pending.current);
    if (delay && profile && id !== hover) {
      pending.current = window.setTimeout(() => setHover(id), 150);
    } else setHover(id);
  }

  useEffect(() => () => window.clearTimeout(pending.current), []);

  /** Open the dropdown with the current model highlighted (and its group
   *  expanded) so reopening continues from where the user left off instead of
   *  snapping back to the top of the list. */
  function openMenu() {
    setQuery('');
    const currentModel = providers.find((p) => p.id === selectedProviderId);
    if (currentModel) {
      const key = groupKeyOf(currentModel);
      setCollapsedGroups((prev) => {
        if (!prev.has(key)) return prev;
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
    setHover(currentModel ? currentModel.id : '');
    setSubOpen(false);
    setOpen(true);
  }

  function close() {
    setOpen(false);
    highlight('');
    setQuery('');
    setSubOpen(false);
    trigger.current?.focus();
  }

  function choose(model: ProviderDto, value?: string) {
    onSelectProviderId(model, value);
    close();
  }

  /** Keep the highlighted row inside the list viewport without scrolling the
   *  page. Used on open and by keyboard navigation (pointer hover shouldn't
   *  yank the list under the cursor). */
  function revealRow(id: string) {
    const scroller = menu.current?.querySelector<HTMLElement>('[data-model-list]');
    if (!scroller || !id) return;
    const rowEl = Array.from(scroller.querySelectorAll<HTMLElement>('[data-model-row]')).find(
      (el) => el.dataset.modelRow === id,
    );
    if (!rowEl) return;
    const sRect = scroller.getBoundingClientRect();
    const rRect = rowEl.getBoundingClientRect();
    if (rRect.top < sRect.top) scroller.scrollTop -= sRect.top - rRect.top + 8;
    else if (rRect.bottom > sRect.bottom) scroller.scrollTop += rRect.bottom - sRect.bottom + 8;
  }

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = trigger.current!.getBoundingClientRect();
      const menuW = Math.min(MENU_WIDTH_PX, window.innerWidth - 16);
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - menuW - 8));
      const spaceAbove = rect.top - 8;
      const spaceBelow = window.innerHeight - rect.bottom - 8;
      const openBelow =
        placement === 'bottom' ||
        (placement === 'auto' && spaceBelow >= 260 && spaceBelow >= spaceAbove);
      if (openBelow) {
        setPos({
          left,
          top: rect.bottom + 6,
          maxHeight: Math.min(440, Math.max(140, spaceBelow - 6)),
        });
      } else {
        setPos({
          left,
          bottom: window.innerHeight - rect.top + 6,
          maxHeight: Math.min(440, Math.max(140, spaceAbove - 6)),
        });
      }
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, placement]);

  const hoverRef = useCommittedRef(hover);
  useLayoutEffect(() => {
    if (!open || !hoverRef.current) return;
    revealRow(hoverRef.current);
  }, [open, pos.left, pos.bottom, pos.top, openSignal, hoverRef]);

  useLayoutEffect(() => {
    if (!open || !subOpen || !profile || !sub.current) return;
    const anchor = menu.current?.querySelector<HTMLElement>('[data-active=true]');
    if (!anchor) return;
    const rect = menu.current!.getBoundingClientRect();
    const width = sub.current.offsetWidth;
    setSide({
      left: rect.right + width + 8 <= window.innerWidth ? rect.right : rect.left - width,
      top: Math.max(8, Math.min(anchor.getBoundingClientRect().top - 4, window.innerHeight - sub.current.offsetHeight - 8)),
    });
  }, [hover, open, profile, pos, query, subOpen]);

  useEffect(() => {
    if (!open) return;
    function outside(e: Event) {
      if ([menu, sub, trigger].some((r) => r.current?.contains(e.target as Node))) return;
      window.clearTimeout(pending.current);
      setOpen(false);
      setQuery('');
      setHover('');
      setSubOpen(false);
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);

  function keyboard(e: React.KeyboardEvent) {
    const inSub = sub.current?.contains(e.target as Node);
    if (inSub) {
      const items = Array.from(sub.current?.querySelectorAll<HTMLElement>('button') ?? []);
      const index = items.indexOf(e.target as HTMLElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (items.length) {
          items[(index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
        }
      } else if (e.key === 'ArrowLeft' || e.key === 'Escape') {
        setSubOpen(false);
        menu.current?.querySelector<HTMLInputElement>('input')?.focus();
      } else {
        return; // Enter/Space on a focused option falls through to the button click.
      }
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    const count = visible.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!count) return;
      // Start from the highlighted row; when nothing is highlighted yet use the
      // selected model. Wrap around like a native listbox.
      const step = e.key === 'ArrowDown' ? 1 : -1;
      let base = visible.findIndex((p) => p.id === hover);
      if (base < 0) base = visible.findIndex((p) => p.id === selectedProviderId);
      const nextIdx = base < 0 ? (step > 0 ? 0 : count - 1) : (base + step + count) % count;
      const nextId = visible[nextIdx].id;
      setSubOpen(false);
      highlight(nextId);
      revealRow(nextId);
      menu.current?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
    } else if (e.key === 'ArrowRight' && current && profile) {
      setSubOpen(true);
      window.requestAnimationFrame(() => {
        sub.current?.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus();
      });
    } else if (e.key === 'Escape') {
      close();
    } else if (e.key === 'Enter') {
      const target = visible.find((p) => p.id === hover) ?? visible[0];
      if (target) choose(target);
    } else {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        title={selectedCtx ? `AI Backend / Model (${selectedCtx} context)` : 'AI Backend / Model'}
        aria-expanded={open}
        className={
          appearance === 'landing'
            ? 'h-7 max-w-full shrink-0 inline-flex items-center gap-1.5 px-3 rounded-full border bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] transition-colors text-xs text-[var(--text-muted)]'
            : appearance === 'ghost'
              ? 'h-7 min-w-0 max-w-full shrink inline-flex items-center gap-1.5 px-1.5 rounded-lg border border-transparent hover:bg-[var(--bg-hover)] transition-colors text-xs'
              : 'h-7 max-w-full shrink-0 inline-flex items-center gap-1.5 px-2.5 rounded-full border bg-[var(--bg)] hover:bg-[var(--bg-hover)] transition-colors text-xs'
        }
        onClick={() => (open ? close() : openMenu())}
      >
        <Cpu size={12} className="shrink-0 text-[var(--text-muted)]" />
        <span
          className={`truncate ${
            appearance === 'landing'
              ? 'max-w-[130px]'
              : appearance === 'ghost'
                ? 'max-w-[125px] sm:max-w-[175px]'
                : 'max-w-[125px] sm:max-w-44'
          }`}
        >
          {selected?.name || 'Model'}
        </span>
        {appearance !== 'landing' && selected?.supportsImageGen && (
          <Wand2 size={11} className="shrink-0 text-[var(--text-muted)]" aria-label="Can generate images" />
        )}
        {appearance !== 'landing' && level && (
          <span
            className={
              appearance === 'ghost'
                ? 'shrink-0 text-[11px] px-1 rounded bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                : 'shrink-0 text-[var(--text-muted)]'
            }
          >
            {effortLabel(level)}
          </span>
        )}
        <ChevronDown size={12} className="shrink-0 text-[var(--text-muted)]" />
      </button>
      {open &&
        createPortal(
          <>
            <div
              ref={menu}
              className={panel + ' w-[28rem] max-w-[calc(100vw-16px)] flex flex-col'}
              onKeyDown={keyboard}
              style={{
                left: pos.left,
                ...(pos.top !== undefined ? { top: pos.top } : { bottom: pos.bottom }),
                maxHeight: pos.maxHeight,
              }}
            >
              <div className="flex items-center gap-2 px-2 py-2 text-[var(--text-muted)] border-b mb-1">
                <Search size={14} />
                <input
                  autoFocus
                  aria-label="Search models"
                  className="outline-none flex-1 bg-transparent text-[var(--text)]"
                  value={query}
                  onFocus={() => setSubOpen(false)}
                  placeholder="Search models, groups, or providers…"
                  onChange={(e) => {
                    const nextQuery = e.target.value;
                    setQuery(nextQuery);
                    setSubOpen(false);
                    const first = providers.find((p) => matchesModelQuery(p, nextQuery));
                    highlight(first ? first.id : '');
                  }}
                />
              </div>
              <div
                data-model-list
                className="overflow-y-auto min-h-0 space-y-1"
                onPointerMove={(e) => {
                  pointer.current = { x: e.clientX, y: e.clientY };
                }}
              >
                {grouped.map((g) => {
                  const isCollapsed = !q && collapsedGroups.has(g.key);
                  return (
                    <div key={g.key} className="space-y-0.5">
                      <button
                        type="button"
                        className="flex items-center w-full gap-1.5 px-2 py-1 rounded-md text-[10px] font-semibold uppercase tracking-wide text-[var(--text-dim)] hover:text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                        onClick={() => toggleGroup(g.key)}
                      >
                        {isCollapsed ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
                        {g.isExplicitGroup && <Layers size={10} />}
                        <span className="truncate flex-1 text-left">{g.label}</span>
                        <span className="font-normal tabular-nums">{g.items.length}</span>
                      </button>
                      {!isCollapsed &&
                        g.items.map((p) => {
                          const value = effort(p);
                          const active = selectedProviderId === p.id;
                          const ctxBadge = formatContextWindow(p.effectiveContextWindow ?? p.contextWindow);
                          return (
                            <button
                              key={p.id}
                              data-model-row={p.id}
                              data-selected={active ? 'true' : undefined}
                              data-active={hover === p.id}
                              aria-pressed={active}
                              className={row + ' data-[active=true]:bg-[var(--bg-active)]'}
                              onPointerEnter={(e) => {
                                const dx = e.clientX - (pointer.current?.x ?? e.clientX);
                                const dy = e.clientY - (pointer.current?.y ?? e.clientY);
                                const towardMenu = side.left > pos.left ? dx : -dx;
                                highlight(p.id, towardMenu > Math.abs(dy) * 0.5);
                                setSubOpen(true);
                              }}
                              onFocus={() => highlight(p.id)}
                              onClick={(e) => {
                                if ((e.target as Element).closest('[data-effort]')) {
                                  highlight(p.id);
                                  setSubOpen(true);
                                } else choose(p);
                              }}
                            >
                              <span className="w-4 shrink-0 flex items-center justify-center">
                                {active ? <Check size={14} /> : null}
                              </span>
                              <span className="flex-1 min-w-0">
                                <span className="flex items-center gap-1.5">
                                  <span className="truncate font-medium">{p.name}</span>
                                  {p.isDefault && (
                                    <span className="shrink-0 text-[10px] text-[var(--text-muted)]">Default</span>
                                  )}
                                  {ctxBadge && (
                                    <span
                                      className="shrink-0 px-1 py-px rounded text-[9px] font-mono text-[var(--text-dim)] border"
                                      style={{ borderColor: 'var(--border-muted)' }}
                                      title={`Context window: ${(p.effectiveContextWindow ?? p.contextWindow)?.toLocaleString()} tokens`}
                                    >
                                      {ctxBadge}
                                    </span>
                                  )}
                                </span>
                                <span className="block truncate text-[11px] text-[var(--text-muted)]" title={p.modelId}>
                                  {p.modelDisplayName ? `${p.modelDisplayName} · ${p.modelId}` : p.modelId}
                                </span>
                                <CapabilityIcons p={p} />
                              </span>
                              {value && (
                                <span
                                  data-effort
                                  title="Thinking effort"
                                  className="flex items-center gap-1 text-[var(--text-muted)] hover:text-[var(--text)]"
                                >
                                  {effortLabel(value)}
                                  <ChevronRight size={12} />
                                </span>
                              )}
                            </button>
                          );
                        })}
                    </div>
                  );
                })}
                {!visible.length && <p className="px-3 py-5 text-center text-[var(--text-muted)]">No models found</p>}
              </div>
              <div className="border-t mt-1 pt-1">
                <button
                  className={row}
                  onPointerEnter={() => highlight('', true)}
                  onFocus={() => highlight('')}
                  onClick={() => {
                    close();
                    onOpenSettings();
                  }}
                >
                  <Settings2 size={14} /> Configure AI Backends…
                </button>
              </div>
            </div>
            {subOpen && current && profile && (
              <div
                ref={sub}
                role="menu"
                aria-label="Thinking effort"
                onKeyDown={keyboard}
                onPointerEnter={() => window.clearTimeout(pending.current)}
                className={panel + ' w-44'}
                style={side}
              >
                <div className="px-2 pt-1.5 pb-2 text-[11px] font-medium text-[var(--text-muted)]" title={profile.name}>
                  Thinking effort
                </div>
                {profile.levels.map((value) => (
                  <button
                    key={value}
                    role="menuitemradio"
                    aria-checked={value === effort(current)}
                    className={row + ' justify-between'}
                    onClick={() => choose(current, value)}
                  >
                    {effortLabel(value)}
                    {value === effort(current) && <Check size={14} />}
                  </button>
                ))}
              </div>
            )}
          </>,
          document.body,
        )}
    </>
  );
}
