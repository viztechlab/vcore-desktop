import { useKeyedState } from '../lib/use-keyed-state';
import { CommandIcon, commandGroup } from './CommandIcon';
import { Fragment, useEffect, useRef } from 'react';
import type { CSSProperties, MutableRefObject } from 'react';
import { FileText, Folder, Hash } from 'lucide-react';
import type { SlashCommandItem } from '../lib/composer-intents';

export interface ComposerMentionItem {
  key: string;
  kind: 'assistant' | 'file' | 'channel';
  name: string;
  subtitle?: string;
  /** Assistant code (assistant rows only). */
  code?: string;
  avatar?: string | null;
  /** Workspace-relative path (file rows only). */
  path?: string;
  isDir?: boolean;
}

const panelClass = 'rounded-xl overflow-hidden border';
const panelStyle: CSSProperties = {
  borderColor: 'var(--border-strong)',
  background: 'var(--bg-popover)',
  boxShadow: 'var(--oc-elevation-floating)',
};

function useActiveItemScroll(
  itemRefs: MutableRefObject<Array<HTMLButtonElement | null>>,
  activeIndex: number,
  itemCount: number,
) {
  useEffect(() => {
    const current = itemRefs.current[activeIndex];
    if (current) current.scrollIntoView({ block: 'nearest' });
  }, [itemRefs, activeIndex, itemCount]);
}

/**
 * Slash command dropdown shown above the composer while the box holds a
 * `/query` (DPCORE `SlashCommandMenu` parity): labelled rows with description
 * and optional badge, keyboard navigation and hover sync.
 */
export function SlashCommandMenu({
  items,
  activeIndex,
  onHoverItem,
  onSelectItem,
  emptyText,
}: {
  items: SlashCommandItem[];
  activeIndex: number;
  onHoverItem: (index: number) => void;
  onSelectItem: (item: SlashCommandItem) => void;
  emptyText: string;
}) {
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  useActiveItemScroll(itemRefs, activeIndex, items.length);

  return (
    <div className={panelClass} style={panelStyle} role="listbox" aria-label="Slash commands" data-composer-menu="commands">
      <div
        className="flex items-center justify-between gap-2 px-3 py-1.5 border-b"
        style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)' }}
      >
        <div className="text-[11px] font-semibold" style={{ color: 'var(--text)' }}>Commands</div>
        <div className="text-[10px] whitespace-nowrap" style={{ color: 'var(--text-dim)' }}>
          ↑↓ navigate · Enter select · Esc close
        </div>
      </div>
      <div className="overflow-y-auto pb-1" style={{ maxHeight: 'min(34vh, 260px)' }}>
        {items.length === 0 && (
          <div className="px-3 py-3 text-[12px]" style={{ color: 'var(--text-muted)' }}>{emptyText}</div>
        )}
        {items.map((item, index) => {
          const active = index === activeIndex;
          const group = commandGroup(item.key);
          const isFirstInGroup = index === 0 || commandGroup(items[index - 1].key) !== group;
          return (
            <Fragment key={item.key}>
              {isFirstInGroup && (
                // Group caption scrolls with the list (no sticky belt): a
                // sticky caption pinned 4px below the scrollport edge exposed
                // a sliver of the row behind it, which read as a see-through
                // gap between the header and the caption.
                <div
                  role="presentation"
                  className={`px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] ${
                    index === 0 ? 'pt-2' : 'pt-3'
                  }`}
                >
                  {group}
                </div>
              )}
              <button
                type="button"
                role="option"
                aria-selected={active}
                data-menu-item={item.label}
                ref={(node) => { itemRefs.current[index] = node; }}
                className="w-full scroll-mt-7 text-left px-2.5 py-1.5 rounded-lg border-0 bg-transparent flex items-center justify-between gap-2 transition-colors cursor-pointer"
                style={{ background: active ? 'var(--brand-soft)' : 'transparent', color: 'var(--text)' }}
                onMouseEnter={() => onHoverItem(index)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelectItem(item);
                }}
              >
                <div className="min-w-0 flex items-center gap-2">
                  <span
                    className="inline-flex items-center gap-2 text-[12px] font-semibold whitespace-nowrap"
                    style={{ color: active ? 'var(--brand-text)' : 'var(--text)' }}
                  >
                    <CommandIcon name={item.key} />
                    {item.label}
                  </span>
                  {item.description && (
                    <span
                      className="text-[11px] truncate"
                      style={{ color: 'var(--text-muted)' }}
                      title={item.description}
                    >
                      {item.description}
                    </span>
                  )}
                </div>
                {item.badge && (
                  <span
                    className="text-[9px] rounded-full px-1.5 py-0.5 shrink-0 border"
                    style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

function MentionAvatar({ item }: { item: ComposerMentionItem }) {
  const src = item.avatar || (item.code ? `/assets/avatars/${item.code}.jpg` : '');
  const [failed, setFailed] = useKeyedState(src, false);
  const initials =
    item.name
      .trim()
      .split(/\s+/)
      .map((p) => p[0])
      .slice(0, 2)
      .join('')
      .toUpperCase() || '?';
  if (!src || failed) {
    return (
      <span
        className="w-5 h-5 rounded-md shrink-0 border flex items-center justify-center text-[9px] font-semibold"
        style={{
          borderColor: 'var(--border-muted)',
          background: 'var(--accent-soft)',
          color: 'var(--accent)',
        }}
      >
        {initials}
      </span>
    );
  }
  return (
    <img
      src={src}
      alt=""
      className="w-5 h-5 rounded-md object-cover shrink-0 border"
      style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-elevated)' }}
      onError={() => setFailed(true)}
    />
  );
}

/**
 * Mention / file dropdown shown above the composer: `@` lists assistants,
 * `!` lists workspace files and folders. Same rows and keyboard contract for
 * both - only the header title differs.
 */
export function MentionMenu({
  items,
  activeIndex,
  onHoverItem,
  onSelectItem,
  title = 'Mention',
  emptyText,
}: {
  items: ComposerMentionItem[];
  activeIndex: number;
  onHoverItem: (index: number) => void;
  onSelectItem: (item: ComposerMentionItem) => void;
  title?: string;
  emptyText: string;
}) {
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  useActiveItemScroll(itemRefs, activeIndex, items.length);

  return (
    <div
      className={panelClass}
      style={panelStyle}
      role="listbox"
      aria-label={title}
      data-composer-menu={title.toLowerCase()}
    >
      <div
        className="flex items-center justify-between gap-2 px-3 py-1.5 border-b"
        style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)' }}
      >
        <div className="text-[11px] font-semibold" style={{ color: 'var(--text)' }}>{title}</div>
        <div className="text-[10px] whitespace-nowrap" style={{ color: 'var(--text-dim)' }}>
          ↑↓ navigate · Enter select · Esc close
        </div>
      </div>
      <div className="overflow-y-auto p-1" style={{ maxHeight: 'min(34vh, 260px)' }}>
        {items.length === 0 && (
          <div className="px-3 py-3 text-[12px]" style={{ color: 'var(--text-muted)' }}>{emptyText}</div>
        )}
        {items.map((item, index) => {
          const active = index === activeIndex;
          return (
            <button
              key={item.key}
              type="button"
              role="option"
              aria-selected={active}
              data-menu-item={item.kind === 'file' ? (item.path || item.name) : item.name}
              ref={(node) => { itemRefs.current[index] = node; }}
              className="w-full text-left px-2.5 py-1.5 rounded-lg border-0 bg-transparent flex items-center gap-2 min-w-0 transition-colors cursor-pointer"
              style={{ background: active ? 'var(--brand-soft)' : 'transparent', color: 'var(--text)' }}
              onMouseEnter={() => onHoverItem(index)}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelectItem(item);
              }}
            >
              {item.kind === 'assistant' ? (
                <MentionAvatar item={item} />
              ) : item.kind === 'channel' ? (
                <span
                  className="w-5 h-5 rounded-md shrink-0 border flex items-center justify-center"
                  style={{
                    borderColor: 'var(--border-muted)',
                    background: 'var(--accent-soft)',
                    color: 'var(--accent)',
                  }}
                >
                  <Hash size={12} />
                </span>
              ) : item.isDir ? (
                <Folder size={14} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
              ) : (
                <FileText size={14} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
              )}
              <div className="min-w-0 flex-1">
                <div
                  className="text-[12px] font-medium truncate"
                  style={{ color: active ? 'var(--brand-text)' : 'var(--text)' }}
                >
                  {item.name}
                </div>
                {item.subtitle && (
                  <div
                    className="text-[10px] truncate"
                    style={{ color: 'var(--text-muted)' }}
                    title={item.subtitle}
                  >
                    {item.subtitle}
                  </div>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
