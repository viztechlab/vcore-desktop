import { ArrowRight, ChevronDown, ChevronRight, FileText, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';

interface QueuedMessagesCardProps {
  items: string[];
  onSendNow: (index: number) => void;
  onEdit: (index: number) => void;
  onRemove: (index: number) => void;
  onOpenImage?: (img: { src: string; alt: string }) => void;
  onOpenFile?: (path: string) => void;
}

function parseQueuedItem(raw: string): {
  text: string;
  images: Array<{ alt: string; src: string }>;
  files: Array<{ label: string; path?: string }>;
} {
  const images: Array<{ alt: string; src: string }> = [];
  const files: Array<{ label: string; path?: string }> = [];
  let text = raw.replace(/!\[([^\]]*)\]\((data:image\/[^)]+)\)/g, (_m, alt: string, src: string) => {
    images.push({ alt: alt || 'image', src });
    return '';
  });
  text = text.replace(/\[Attached(?: (?:image|file))?:\s*(@?)([^\]]+)\]/g, (_m, at: string, name: string) => {
    const clean = name.trim();
    files.push({
      label: clean.split('/').pop() || clean,
      path: at === '@' ? clean : undefined,
    });
    return '';
  });
  return { text: text.replace(/\n{2,}/g, ' ').trim(), images, files };
}

export function QueuedMessagesCard({
  items,
  onSendNow,
  onEdit,
  onRemove,
  onOpenImage,
  onOpenFile,
}: QueuedMessagesCardProps) {
  const [open, setOpen] = useState(true);
  if (items.length === 0) return null;

  return (
    <div
      className="mb-2 rounded-xl border overflow-hidden"
      style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-[11.5px] hover:bg-[var(--bg-hover)] transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-medium" style={{ color: 'var(--text)' }}>
            Queued Messages
          </span>
          <span
            className="px-1.5 py-0 rounded text-[10px] font-mono font-medium"
            style={{ background: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
          >
            {items.length}
          </span>
          <span className="truncate text-[11px]" style={{ color: 'var(--text-dim)' }}>
            Sends after agent finishes working
          </span>
        </div>
        {open ? (
          <ChevronDown size={13} style={{ color: 'var(--text-muted)' }} />
        ) : (
          <ChevronRight size={13} style={{ color: 'var(--text-muted)' }} />
        )}
      </button>

      {open && (
        <div className="border-t divide-y" style={{ borderColor: 'var(--border-muted)' }}>
          {(() => {
            const seenItems = new Map<string, number>();
            return items.map((raw, idx) => {
              const count = (seenItems.get(raw) ?? 0) + 1;
              seenItems.set(raw, count);
              const itemKey = `${raw}::${count}`;
              const parsed = parseQueuedItem(raw);
              return (
                <div
                  key={itemKey}
                  className="group px-3 py-2 flex items-center justify-between gap-2.5 text-xs hover:bg-[var(--bg-hover)]/60"
                  style={{ borderColor: 'var(--border-muted)' }}
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    {parsed.images.length > 0 && (
                      <div className="flex items-center gap-1 shrink-0">
                        {parsed.images.slice(0, 3).map((img) => (
                          <button
                            key={`${img.src}::${img.alt}`}
                            type="button"
                            onClick={() => onOpenImage?.(img)}
                            title={`Preview ${img.alt}`}
                            className="p-0 border-0 bg-transparent rounded-md overflow-hidden cursor-pointer hover:opacity-85 transition-opacity focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                          >
                            <img
                              src={img.src}
                              alt={img.alt}
                              className="w-7 h-7 rounded-md object-cover border block"
                              style={{ borderColor: 'var(--border-strong)', background: 'var(--bg)' }}
                            />
                          </button>
                        ))}
                        {parsed.images.length > 3 && (
                          <button
                            type="button"
                            onClick={() => onOpenImage?.(parsed.images[3])}
                            title={`Preview ${parsed.images[3].alt}`}
                            className="text-[10px] font-mono px-1 rounded cursor-pointer hover:bg-[var(--bg-active)]"
                            style={{ background: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
                          >
                            +{parsed.images.length - 3}
                          </button>
                        )}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate" style={{ color: 'var(--text)' }}>
                        {parsed.text || (parsed.images.length > 0 ? 'Image attachment' : 'Queued message')}
                      </div>
                      {parsed.files.length > 0 && (
                        <div className="flex items-center gap-1 mt-0.5 flex-wrap">
                          {parsed.files.map((f) =>
                            f.path && onOpenFile ? (
                              <button
                                key={`${f.path}::${f.label}`}
                                type="button"
                                onClick={() => onOpenFile(f.path!)}
                                title={`Open ${f.label}`}
                                className="inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0 rounded border cursor-pointer hover:bg-[var(--bg-active)] transition-colors"
                                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                              >
                                <FileText size={9} /> {f.label}
                              </button>
                            ) : (
                              <span
                                key={`${f.path ?? ''}::${f.label}`}
                                className="inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0 rounded border"
                                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                              >
                                <FileText size={9} /> {f.label}
                              </span>
                            ),
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onSendNow(idx)}
                    className="p-1 rounded hover:bg-[var(--bg-active)] transition-colors"
                    style={{ color: 'var(--text-muted)' }}
                    title="Send now (stops current turn)"
                  >
                    <ArrowRight size={13} />
                  </button>
                  <button
                    type="button"
                    onClick={() => onEdit(idx)}
                    className="p-1 rounded hover:bg-[var(--bg-active)] transition-colors"
                    style={{ color: 'var(--text-muted)' }}
                    title="Edit queued message"
                  >
                    <Pencil size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemove(idx)}
                    className="p-1 rounded hover:bg-[var(--bg-active)] transition-colors"
                    style={{ color: 'var(--text-muted)' }}
                    title="Remove from queue"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
              );
            });
          })()}
        </div>
      )}
    </div>
  );
}
