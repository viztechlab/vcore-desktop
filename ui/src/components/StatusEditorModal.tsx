import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Loader2, Smile, X } from 'lucide-react';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';

/**
 * Discord-style custom status bubble (DPCORE Cowork web `StatusBubble`
 * parity): the saved message as a rounded bubble, or the muted placeholder
 * "Set a custom status" when empty. The caller supplies the click target.
 */
export function StatusBubble({
    text,
    placeholder = 'Set a custom status',
    className = '',
    action,
}: {
    text?: string | null;
    placeholder?: string;
    className?: string;
    action?: ReactNode;
}) {
    const label = text?.trim();
    const empty = !label;
    return (
        <span className={`relative inline-block min-w-0 text-left ${className}`}>
            {/* Tail pointing back at the avatar. Only a filled bubble gets one;
                the empty (dashed) state is a placeholder, not a real status. */}
            {!empty && (
                <span
                    aria-hidden="true"
                    className="absolute z-10 h-2.5 w-2.5 rotate-45 rounded-bl-[2px]"
                    style={{
                        left: -5,
                        bottom: 3,
                        background: 'var(--bg-elevated)',
                        borderLeft: '1px solid var(--border)',
                        borderBottom: '1px solid var(--border)',
                    }}
                />
            )}
            <span
                className={`relative flex items-center gap-1.5 rounded-2xl px-3 py-1.5 text-[11px] leading-snug ${
                    empty ? 'italic' : 'rounded-bl-none font-medium'
                }`}
                style={
                    empty
                        ? {
                              // Opaque fill: the bubble row is lifted over the
                              // banner strip, and a see-through pill would put
                              // the dashed outline on the blue gradient.
                              border: '1px dashed var(--border)',
                              background: 'var(--bg-popover)',
                              color: 'var(--text-muted)',
                          }
                        : {
                              border: '1px solid var(--border)',
                              background: 'var(--bg-elevated)',
                              color: 'var(--text)',
                          }
                }
            >
                <span className="min-w-0 flex-1 whitespace-pre-line break-words">
                    {empty ? placeholder : label}
                </span>
                {action}
            </span>
        </span>
    );
}

/** Discord-style quick statuses (web cowork `STATUS_PRESETS` parity). */
export const STATUS_PRESETS: Array<{ label: string }> = [
    { label: 'In a meeting' },
    { label: 'Focused' },
    { label: 'At lunch' },
    { label: 'On leave' },
    { label: 'Working remotely' },
];

/** Discord's "clear after" choices. `minutes: 0` means never expires. */
const CUSTOM_EXPIRY = 'custom' as const;
export const STATUS_EXPIRY_OPTIONS: Array<{ label: string; minutes: number }> = [
    { label: 'Never', minutes: 0 },
    { label: '30 minutes', minutes: 30 },
    { label: '1 hour', minutes: 60 },
    { label: '4 hours', minutes: 240 },
    { label: 'Today', minutes: 480 },
];

/** Minutes remaining until a "YYYY-MM-DDTHH:mm" deadline, floored at 1. */
function minutesUntil(value: string): number {
    if (!value) return 0;
    const target = new Date(value);
    if (Number.isNaN(target.getTime())) return 0;
    const diff = Math.round((target.getTime() - Date.now()) / 60_000);
    // A deadline in the past is meaningless as "expires in N minutes" - the
    // server would store an already-expired message. Floor it at one minute.
    return Math.max(1, diff);
}

/** Dot colour per effective presence status (same palette as UserProfileCard). */
const DOT_BY_STATUS: Record<string, string> = {
    online: '#22c55e',
    idle: '#f59e0b',
    dnd: '#ef4444',
    offline: '#6b7280',
};

/**
 * "Set your status" - the modal behind the sidebar profile's custom-status
 * line (DPCORE Cowork web `StatusEditorModal` parity).
 *
 * The preview is LIVE: it renders the draft, not the saved value, so the user
 * sees what the status will look like on their avatar before saving.
 */
const padTwo = (n: number) => String(n).padStart(2, '0');

export function StatusEditorModal({
    open,
    onClose,
    message,
    status,
    displayName,
    username,
    avatarUrl,
    initials,
    saving,
    onSave,
}: {
    open: boolean;
    onClose: () => void;
    /** The currently SAVED message, used to seed the draft. */
    message: string | null;
    /** Effective presence status, for the dot on the preview avatar. */
    status: string;
    displayName: string;
    username: string;
    avatarUrl: string | null;
    initials: string;
    saving: boolean;
    /** Persist the message. `minutes` = 0 means never expires. */
    onSave: (message: string | null, minutes: number) => Promise<void> | void;
}) {
    const [draft, setDraft] = useState('');
    const [expiryChoice, setExpiryChoice] = useState<number | typeof CUSTOM_EXPIRY>(0);
    const [customExpiry, setCustomExpiry] = useState('');
    const [expiryOpen, setExpiryOpen] = useState(false);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    // Backdrop dismissal that survives a text selection: only a press that
    // STARTS on the backdrop closes the modal (selecting text in the textarea
    // and releasing over the backdrop used to close it).
    const backdrop = useBackdropDismiss(onClose);

    // Re-seed on every open so a cancelled edit never leaks into the next one.
    const statusOpenKey = `${open ? 1 : 0}|${message ?? ''}`;
    const [prevStatusOpenKey, setPrevStatusOpenKey] = useState('');
    if (prevStatusOpenKey !== statusOpenKey) {
        setPrevStatusOpenKey(statusOpenKey);
        if (open) {
            setDraft(message ?? '');
            setExpiryChoice(0);
            setCustomExpiry('');
            setExpiryOpen(false);
        }
    }

    useEffect(() => {
        if (!open) return;
        const id = window.setTimeout(() => textareaRef.current?.focus(), 50);
        return () => window.clearTimeout(id);
    }, [open]);

    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
            }
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [open, onClose]);

    if (!open) return null;

    const trimmed = draft.trim();
    const resolvedMinutes = expiryChoice === CUSTOM_EXPIRY ? minutesUntil(customExpiry) : expiryChoice;
    const expiryLabel =
        expiryChoice === CUSTOM_EXPIRY
            ? (customExpiry ? 'Custom' : 'Pick a time')
            : (STATUS_EXPIRY_OPTIONS.find((o) => o.minutes === expiryChoice)?.label ?? 'Never');

    async function save() {
        await onSave(trimmed || null, trimmed ? resolvedMinutes : 0);
        onClose();
    }

    async function clear() {
        await onSave(null, 0);
        onClose();
    }

    return createPortal(
        <div
            data-status-modal
            className="fixed inset-0 z-[10000] flex items-center justify-center p-4"
            style={{ background: 'rgba(0,0,0,0.6)' }}
            {...backdrop}
        >
            <div
                role="dialog"
                aria-modal="true"
                aria-label="Set your status"
                className="w-full max-w-[440px] rounded-2xl border shadow-2xl"
                style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="flex items-center justify-between px-5 py-4">
                    <h3 className="m-0 text-base font-bold">Set your status</h3>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close"
                        className="rounded-lg border-0 bg-transparent p-1 transition-colors hover:bg-[var(--bg-hover)]"
                        style={{ color: 'var(--text-muted)' }}
                    >
                        <X size={16} />
                    </button>
                </div>

                <div className="space-y-4 px-5 pb-5">
                    {/* Live preview: banner + avatar + the status bubble exactly as
                        it will read elsewhere. Draft-driven on purpose. */}
                    <div className="overflow-hidden rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                        <div
                            className="h-20"
                            style={{ background: 'linear-gradient(135deg, var(--accent), #60a5fa)' }}
                        />
                        <div className="px-4 pb-4">
                            <div className="-mt-10 flex items-center gap-3">
                                <div className="relative shrink-0">
                                    {avatarUrl ? (
                                        <img
                                            src={avatarUrl}
                                            alt=""
                                            className="h-20 w-20 rounded-full object-cover"
                                            style={{ border: '4px solid var(--bg-popover)' }}
                                        />
                                    ) : (
                                        <div
                                            className="flex h-20 w-20 items-center justify-center rounded-full text-2xl font-bold text-white"
                                            style={{ background: '#6f9ae8', border: '4px solid var(--bg-popover)' }}
                                        >
                                            {initials}
                                        </div>
                                    )}
                                    <span
                                        className="absolute bottom-0.5 right-0.5 h-5 w-5 rounded-full"
                                        style={{
                                            background: DOT_BY_STATUS[status] ?? DOT_BY_STATUS.offline,
                                            border: '3px solid var(--bg-popover)',
                                        }}
                                    />
                                </div>
                                <StatusBubble text={trimmed} placeholder="Set a custom status" className="min-w-0 flex-1" />
                            </div>

                            <div className="mt-3">
                                <div className="truncate text-[15px] font-bold leading-tight">{displayName}</div>
                                <div className="truncate text-[12px]" style={{ color: 'var(--text-muted)' }}>
                                    {username}
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Message box: 128 chars, Ctrl/Cmd+Enter saves. */}
                    <div className="space-y-1.5">
                        <label
                            htmlFor="status-message-input"
                            className="block text-[11px] font-bold uppercase tracking-wider"
                            style={{ color: 'var(--text-muted)' }}
                        >
                            Status
                        </label>
                        <div
                            className="flex items-start gap-2 rounded-lg border px-3 py-2"
                            style={{ borderColor: 'var(--border)' }}
                        >
                            <Smile size={15} className="mt-0.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                            <textarea
                                id="status-message-input"
                                ref={textareaRef}
                                value={draft}
                                maxLength={128}
                                rows={2}
                                disabled={saving}
                                placeholder="What are you doing?"
                                aria-label="Custom status"
                                onChange={(e) => setDraft(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                                        e.preventDefault();
                                        void save();
                                    }
                                }}
                                className="min-w-0 flex-1 resize-none border-0 bg-transparent text-[13px] leading-snug outline-none disabled:opacity-50"
                                style={{ color: 'var(--text)' }}
                            />
                            <span
                                className="shrink-0 pt-0.5 text-[10px] tabular-nums"
                                style={{ color: 'var(--text-muted)' }}
                            >
                                {draft.length}/128
                            </span>
                        </div>

                        {/* One-click presets: they only FILL the draft. */}
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                            {STATUS_PRESETS.map((preset) => {
                                const active = draft === preset.label;
                                return (
                                    <button
                                        key={preset.label}
                                        type="button"
                                        disabled={saving}
                                        onClick={() => setDraft(preset.label)}
                                        className="cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-50"
                                        style={
                                            active
                                                ? {
                                                      borderColor: 'var(--border-strong)',
                                                      background: 'var(--bg-active)',
                                                      color: 'var(--text)',
                                                  }
                                                : {
                                                      borderColor: 'var(--border)',
                                                      background: 'transparent',
                                                      color: 'var(--text-muted)',
                                                  }
                                        }
                                    >
                                        {preset.label}
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* Footer: expiry on the left, actions on the right. */}
                    <div className="flex items-center justify-between gap-3 pt-1">
                        <div className="flex min-w-0 items-center gap-1">
                            {trimmed && (
                                <button
                                    type="button"
                                    disabled={saving}
                                    onClick={() => void clear()}
                                    className="shrink-0 cursor-pointer border-0 bg-transparent text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:text-[var(--error)] disabled:opacity-50"
                                >
                                    Clear
                                </button>
                            )}
                            <div className="relative">
                                <button
                                    type="button"
                                    disabled={saving || !trimmed}
                                    aria-haspopup="menu"
                                    aria-expanded={expiryOpen}
                                    onClick={() => setExpiryOpen((v) => !v)}
                                    title="When the status should clear itself"
                                    className="flex cursor-pointer items-center gap-1 rounded-lg border-0 bg-transparent px-2 py-1 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-default disabled:opacity-50"
                                    style={{ color: 'var(--text-muted)' }}
                                >
                                    <span className="truncate">
                                        {expiryChoice !== 0 ? `Clear after: ${expiryLabel}` : 'Clear after'}
                                    </span>
                                    <ChevronDown
                                        size={12}
                                        className={`shrink-0 transition-transform ${expiryOpen ? 'rotate-180' : ''}`}
                                    />
                                </button>

                                {expiryOpen && (
                                    <div
                                        role="menu"
                                        className="absolute bottom-[calc(100%+6px)] left-0 z-10 min-w-[170px] overflow-hidden rounded-xl border shadow-xl"
                                        style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)' }}
                                    >
                                        {STATUS_EXPIRY_OPTIONS.map((option) => {
                                            const active = expiryChoice === option.minutes;
                                            return (
                                                <button
                                                    key={option.minutes}
                                                    type="button"
                                                    role="menuitemradio"
                                                    aria-checked={active}
                                                    onClick={() => {
                                                        setExpiryChoice(option.minutes);
                                                        setExpiryOpen(false);
                                                    }}
                                                    className="flex w-full cursor-pointer items-center gap-2 border-0 px-3 py-2 text-left text-[12px] transition-colors"
                                                    style={{
                                                        background: active ? 'var(--bg-active)' : 'transparent',
                                                        color: 'var(--text)',
                                                        fontWeight: active ? 600 : 400,
                                                    }}
                                                >
                                                    <span className="flex-1 truncate">{option.label}</span>
                                                    {active && <Check size={12} className="shrink-0" />}
                                                </button>
                                            );
                                        })}
                                        <div className="border-t" style={{ borderColor: 'var(--border)' }}>
                                            <button
                                                type="button"
                                                role="menuitemradio"
                                                aria-checked={expiryChoice === CUSTOM_EXPIRY}
                                                onClick={() => {
                                                    setExpiryChoice(CUSTOM_EXPIRY);
                                                    setExpiryOpen(false);
                                                    if (!customExpiry) {
                                                        const seed = new Date();
                                                        seed.setSeconds(0, 0);
                                                        seed.setMinutes(Math.ceil(seed.getMinutes() / 5) * 5 + 60);
                                                        setCustomExpiry(
                                                            `${seed.getFullYear()}-${padTwo(seed.getMonth() + 1)}-${padTwo(seed.getDate())}T${padTwo(seed.getHours())}:${padTwo(seed.getMinutes())}`,
                                                        );
                                                    }
                                                }}
                                                className="flex w-full cursor-pointer items-center gap-2 border-0 px-3 py-2 text-left text-[12px] transition-colors"
                                                style={{
                                                    background: expiryChoice === CUSTOM_EXPIRY ? 'var(--bg-active)' : 'transparent',
                                                    color: 'var(--text)',
                                                    fontWeight: expiryChoice === CUSTOM_EXPIRY ? 600 : 400,
                                                }}
                                            >
                                                <span className="flex-1 truncate">Custom date &amp; time</span>
                                                {expiryChoice === CUSTOM_EXPIRY && <Check size={12} className="shrink-0" />}
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                            <button
                                type="button"
                                disabled={saving}
                                onClick={onClose}
                                className="cursor-pointer rounded-lg border bg-transparent px-3 py-1.5 text-[12px] font-semibold transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                disabled={saving || (expiryChoice === CUSTOM_EXPIRY && !customExpiry)}
                                onClick={() => void save()}
                                className="flex cursor-pointer items-center gap-1.5 rounded-lg border-0 px-4 py-1.5 text-[12px] font-semibold transition-opacity hover:opacity-90 disabled:opacity-50"
                                style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                            >
                                {saving && <Loader2 size={12} className="animate-spin" />}
                                Save
                            </button>
                        </div>
                    </div>
                </div>

                {/* Custom deadline: a calendar needs room, so it sits under the
                    footer rather than inside the dropdown. */}
                {expiryChoice === CUSTOM_EXPIRY && trimmed && (
                    <div
                        className="space-y-2 rounded-b-2xl border-t px-5 py-4"
                        style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
                    >
                        <label
                            className="block text-[11px] font-bold uppercase tracking-wider"
                            style={{ color: 'var(--text-muted)' }}
                        >
                            Clear status on
                        </label>
                        <input
                            type="datetime-local"
                            value={customExpiry}
                            onChange={(e) => setCustomExpiry(e.target.value)}
                            className="w-full rounded-lg border px-2.5 py-1.5 text-[12px] outline-none"
                            style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
                        />
                        <p className="m-0 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            Your status clears itself at this time. Pick a moment in the future.
                        </p>
                    </div>
                )}
            </div>
        </div>,
        document.body,
    );
}
