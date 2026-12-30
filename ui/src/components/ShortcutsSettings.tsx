import { useEffect, useMemo, useState } from 'react';
import { RotateCcw, Search, Trash2, X } from 'lucide-react';
import {
  SHORTCUT_DEFINITIONS,
  SHORTCUT_GROUPS,
  formatShortcutParts,
  normalizeKeyEventToBinding,
  resetAllShortcuts,
  setShortcutBinding,
  useShortcuts,
  type ShortcutActionId,
} from '../lib/shortcuts';

/**
 * Antigravity / OpenCode-style customizable Keyboard Shortcuts panel:
 * - Filterable list grouped by Navigation, Conversation, Layout Controls, and View & Zoom
 * - Click any shortcut pill to record a new key combination
 * - Clear (unbind) or restore individual / all defaults
 */
export function ShortcutsSettings() {
  const shortcuts = useShortcuts();
  const [query, setQuery] = useState('');
  const [recordingId, setRecordingId] = useState<ShortcutActionId | null>(null);

  useEffect(() => {
    if (!recordingId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecordingId(null);
        return;
      }
      if (e.key === 'Backspace' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        setShortcutBinding(recordingId, '');
        setRecordingId(null);
        return;
      }
      const next = normalizeKeyEventToBinding(e);
      if (next) {
        setShortcutBinding(recordingId, next);
        setRecordingId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recordingId]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SHORTCUT_DEFINITIONS;
    return SHORTCUT_DEFINITIONS.filter(
      (def) =>
        def.label.toLowerCase().includes(q) ||
        def.description.toLowerCase().includes(q) ||
        def.group.toLowerCase().includes(q) ||
        (shortcuts[def.id] || '').toLowerCase().includes(q),
    );
  }, [query, shortcuts]);

  const hasCustomizations = useMemo(
    () => SHORTCUT_DEFINITIONS.some((def) => shortcuts[def.id] !== def.defaultBinding),
    [shortcuts],
  );

  return (
    <div className="space-y-5 text-xs">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold tracking-tight">Shortcuts</h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            Keyboard shortcuts for quick navigation and control. Click any shortcut to rebind it.
          </p>
        </div>
        {hasCustomizations && (
          <button
            type="button"
            onClick={() => {
              setRecordingId(null);
              resetAllShortcuts();
            }}
            className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1.5 text-[11px] font-medium shrink-0 hover:bg-[var(--bg-hover)] transition-colors"
            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
          >
            <RotateCcw size={12} /> Reset all
          </button>
        )}
      </div>

      {/* Dedicated search bar matching Antigravity Shortcuts */}
      <div className="relative">
        <Search
          size={13}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"
          style={{ color: 'var(--text-dim)' }}
        />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search shortcuts…"
          aria-label="Search shortcuts"
          className="w-full h-9 pl-8 pr-8 rounded-xl border text-xs outline-none"
          style={{
            background: 'var(--input-bg)',
            borderColor: 'var(--input-border)',
            color: 'var(--text)',
          }}
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery('')}
            aria-label="Clear shortcut filter"
            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-muted)' }}
          >
            <X size={13} />
          </button>
        )}
      </div>

      {filtered.length === 0 ? (
        <div
          className="p-6 rounded-xl border text-center"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
        >
          No shortcuts match &ldquo;{query.trim()}&rdquo;.
        </div>
      ) : (
        SHORTCUT_GROUPS.map((group) => {
          const rows = filtered.filter((d) => d.group === group);
          if (rows.length === 0) return null;
          return (
            <section key={group} className="space-y-2">
              <div className="text-[12.5px] font-semibold tracking-tight px-0.5" style={{ color: 'var(--text)' }}>
                {group}
              </div>
              <div
                className="rounded-xl border divide-y overflow-hidden"
                style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
              >
                {rows.map((def) => {
                  const binding = shortcuts[def.id] ?? '';
                  const parts = formatShortcutParts(binding);
                  const isRecording = recordingId === def.id;
                  const isModified = binding !== def.defaultBinding;

                  return (
                    <div
                      key={def.id}
                      className="px-4 py-3 flex items-center justify-between gap-3"
                      style={{ borderColor: 'var(--border-muted)' }}
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-[12.5px]" style={{ color: 'var(--text)' }}>
                          {def.label}
                        </div>
                        <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                          {def.description}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setRecordingId(isRecording ? null : def.id)}
                          title={
                            isRecording
                              ? 'Press a modifier + key combination (Esc to cancel)'
                              : 'Click to change shortcut'
                          }
                          className="h-7 px-2.5 rounded-full border inline-flex items-center gap-1 font-mono text-[11px] transition-colors hover:bg-[var(--bg-hover)]"
                          style={
                            isRecording
                              ? {
                                  borderColor: 'var(--accent)',
                                  background: 'var(--accent-soft)',
                                  color: 'var(--text)',
                                }
                              : {
                                  borderColor: 'var(--border-strong)',
                                  background: 'var(--bg)',
                                  color: parts.length > 0 ? 'var(--text)' : 'var(--text-dim)',
                                }
                          }
                        >
                          {isRecording ? (
                            <span>Press keys…</span>
                          ) : parts.length > 0 ? (
                            parts.map((p, idx) => (
                              <span key={`${p}-${parts.slice(0, idx).join('+')}`} className="inline-flex items-center gap-1">
                                {idx > 0 && <span style={{ color: 'var(--text-dim)' }}>+</span>}
                                <span>{p}</span>
                              </span>
                            ))
                          ) : (
                            <span>Unbound</span>
                          )}
                        </button>

                        {isModified && (
                          <button
                            type="button"
                            onClick={() => {
                              setRecordingId(null);
                              setShortcutBinding(def.id, def.defaultBinding);
                            }}
                            title={`Restore default (${def.defaultBinding})`}
                            aria-label={`Restore default for ${def.label}`}
                            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--bg-hover)]"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            <RotateCcw size={12} />
                          </button>
                        )}

                        {binding && (
                          <button
                            type="button"
                            onClick={() => {
                              setRecordingId(null);
                              setShortcutBinding(def.id, '');
                            }}
                            title="Clear shortcut"
                            aria-label={`Clear shortcut for ${def.label}`}
                            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--bg-hover)]"
                            style={{ color: 'var(--text-dim)' }}
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })
      )}
    </div>
  );
}
