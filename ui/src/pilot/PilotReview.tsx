import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { AlertTriangle, Check, ShieldAlert, Square, X } from 'lucide-react';
import { getApiBase } from '../lib/api';
import {
  pilotApi,
  pilotWindows,
  type PilotReviewRequestDto,
} from '../lib/pilot-api';
import { useCommittedRef } from '../lib/use-committed-ref';

const EFFECT_BADGE: Record<string, { label: string; color: string; bg: string }> = {
  pay: { label: 'Payment', color: '#f87171', bg: 'rgba(239,68,68,0.16)' },
  delete: { label: 'Delete', color: '#f87171', bg: 'rgba(239,68,68,0.16)' },
  run: { label: 'Run Command', color: '#fb923c', bg: 'rgba(249,115,22,0.16)' },
  send: { label: 'Send / Post', color: '#fbbf24', bg: 'rgba(245,158,11,0.16)' },
  move: { label: 'Move / Rename', color: '#fbbf24', bg: 'rgba(245,158,11,0.16)' },
  record: { label: 'Record Screen', color: '#f87171', bg: 'rgba(239,68,68,0.16)' },
  agree: { label: 'Approve / Install', color: '#fbbf24', bg: 'rgba(245,158,11,0.16)' },
  unknown: { label: 'Verify Target', color: '#fbbf24', bg: 'rgba(245,158,11,0.16)' },
  none: { label: 'Confirm Action', color: '#60a5fa', bg: 'rgba(59,130,246,0.16)' },
};

/** Visualize hidden characters (newlines, tabs, zero-width spaces) so nothing hides in approvals (ASK-4). */
function revealHiddenChars(text: string): string {
  return text
    .replace(/\r\n/g, '↵\n')
    .replace(/\n/g, '↵\n')
    .replace(/\t/g, '⇥\t')
    .replace(/[\u200B-\u200D\uFEFF\u3164]/g, '⬚');
}

/**
 * Isolated Approval / Review Window (`pilot-review`, BAR-5, ASK-1..12):
 * - 400ms click-guard delay before Allow activates (ASK-9)
 * - 24s auto-deny countdown bar (ASK-2)
 * - Scroll-to-end gate for long text (ASK-9)
 * - Manual hand enforcement for pay/delete/run/unknown (ASK-6)
 */
export function PilotReview() {
  const [req, setReq] = useState<PilotReviewRequestDto | null>(null);
  const [guardReady, setGuardReady] = useState(false);
  const [scrolledEnd, setScrolledEnd] = useState(true);
  const [remainingMs, setRemainingMs] = useState(24_000);
  const [submitting, setSubmitting] = useState(false);
  const textBoxRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';

    void pilotApi.getState().then((st) => {
      if (st.pendingReview) setReq(st.pendingReview);
    }).catch(() => {});

    const pairToken = localStorage.getItem('vcore.pairToken');
    const sock = io(`${getApiBase()}/cowork`, {
      transports: ['websocket', 'polling'],
      ...(pairToken ? { query: { token: pairToken } } : {}),
    });
    sock.on('pilot:review', (ev: { payload?: PilotReviewRequestDto | null }) => {
      const next = ev?.payload ?? null;
      setReq(next);
      if (!next) void pilotWindows.closeReview();
    });
    return () => {
      sock.disconnect();
    };
  }, []);

  const reqId = req?.id;
  const reqTimeoutMs = req?.timeoutMs || 24_000;
  const [prevReqId, setPrevReqId] = useState<string | undefined>(undefined);
  if (prevReqId !== reqId) {
    setPrevReqId(reqId);
    if (reqId) {
      setGuardReady(false);
      setSubmitting(false);
      setRemainingMs(reqTimeoutMs);
    }
  }
  useEffect(() => {
    if (!reqId) return;
    const guardTimer = window.setTimeout(() => setGuardReady(true), 400);
    const started = Date.now();
    const tick = window.setInterval(() => {
      const left = Math.max(0, reqTimeoutMs - (Date.now() - started));
      setRemainingMs(left);
    }, 100);
    window.requestAnimationFrame(() => {
      const el = textBoxRef.current;
      if (!el) {
        setScrolledEnd(true);
      } else {
        setScrolledEnd(el.scrollHeight <= el.clientHeight + 4);
      }
    });
    return () => {
      window.clearTimeout(guardTimer);
      window.clearInterval(tick);
    };
  }, [reqId, reqTimeoutMs]);

  const decide = async (decision: 'allow' | 'deny' | 'stop') => {
    if (!req || submitting) return;
    if (decision === 'allow' && (!guardReady || !scrolledEnd)) return;
    setSubmitting(true);
    try {
      await pilotApi.resolveReview(req.id, decision, false);
      setReq(null);
      await pilotWindows.closeReview();
    } finally {
      setSubmitting(false);
    }
  };
  const decideRef = useCommittedRef(decide);

  useEffect(() => {
    if (!req) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return; // ASK-9: holding key never approves
      if (e.key === 'Escape') {
        e.preventDefault();
        void decideRef.current('deny');
      } else if (e.key === 'Enter' && guardReady) {
        if (!scrolledEnd && textBoxRef.current) {
          e.preventDefault();
          textBoxRef.current.scrollTop += 120;
          return;
        }
        e.preventDefault();
        void decideRef.current('allow');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [req, guardReady, scrolledEnd, decideRef]);

  if (!req) {
    return null;
  }

  const badge = EFFECT_BADGE[req.effect] ?? EFFECT_BADGE.unknown;
  const pct = Math.max(0, Math.min(100, (remainingMs / (req.timeoutMs || 24_000)) * 100));
  const secsLeft = Math.ceil(remainingMs / 1000);
  const canAllow = guardReady && scrolledEnd && !submitting;

  return (
    <div className="h-screen w-screen p-2 flex items-center justify-center bg-transparent select-none">
      <div
        className="w-full max-w-[384px] rounded-2xl border overflow-hidden shadow-2xl flex flex-col"
        style={{
          background: 'var(--bg-popover)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text)',
        }}
      >
        {/* Top Countdown Bar */}
        <div className="h-1 w-full" style={{ background: 'var(--border)' }}>
          <div
            className="h-full transition-[width] duration-100"
            style={{ width: `${pct}%`, background: badge.color }}
          />
        </div>

        {/* Header */}
        <div
          className="px-4 py-3 border-b flex items-start justify-between gap-2"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold"
                style={{ background: badge.bg, color: badge.color }}
              >
                <ShieldAlert size={11} />
                {badge.label}
              </span>
              <span className="text-[11px] font-mono" style={{ color: 'var(--text-dim)' }}>
                {secsLeft}s
              </span>
            </div>
            <h2 className="text-[13.5px] font-semibold leading-snug">{req.headline}</h2>
            <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
              App: <span style={{ color: 'var(--text)' }}>{req.appName}</span>
              {req.controlName ? ` · Control: ${req.controlName}` : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void decide('deny')}
            className="p-1 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)]"
            title="Deny (Esc)"
          >
            <X size={14} />
          </button>
        </div>

        {/* Preview Crop & Exact Text */}
        <div className="p-4 space-y-3 overflow-y-auto max-h-[220px]">
          {req.previewDataUrl && (
            <div
              className="rounded-xl border overflow-hidden flex items-center justify-center bg-black/30"
              style={{ borderColor: 'var(--border)' }}
            >
              <img
                src={req.previewDataUrl}
                alt="Target preview"
                className="max-h-[120px] w-auto object-contain block"
              />
            </div>
          )}

          {req.exactText && (
            <div className="space-y-1">
              <div className="text-[10.5px] font-medium uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>
                Exact input to send
              </div>
              <pre
                ref={textBoxRef}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  if (el.scrollHeight - el.scrollTop - el.clientHeight <= 6) {
                    setScrolledEnd(true);
                  }
                }}
                className="m-0 p-2.5 rounded-lg border text-xs font-mono whitespace-pre-wrap break-all max-h-[110px] overflow-y-auto"
                style={{
                  background: 'var(--bg-code)',
                  borderColor: 'var(--border)',
                  color: 'var(--text)',
                }}
              >
                {revealHiddenChars(req.exactText)}
              </pre>
              {!scrolledEnd && (
                <div className="text-[10.5px]" style={{ color: 'var(--warning)' }}>
                  Scroll to the end of the text before allowing.
                </div>
              )}
            </div>
          )}

          {req.needsHand && (
            <div
              className="flex items-center gap-1.5 text-[11px] px-2.5 py-1.5 rounded-lg border"
              style={{
                borderColor: 'var(--border)',
                background: 'var(--bg-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              <AlertTriangle size={12} className="shrink-0" style={{ color: badge.color }} />
              <span>Manual click or Enter required - voice approval disabled for safety.</span>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div
          className="px-4 py-3 border-t flex items-center justify-between gap-2"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
        >
          <button
            type="button"
            onClick={() => void decide('stop')}
            className="h-8 px-2.5 rounded-lg border inline-flex items-center gap-1.5 text-xs hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
          >
            <Square size={11} />
            Stop all
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void decide('deny')}
              className="h-8 px-3 rounded-lg border text-xs font-medium hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
            >
              {req.denyLabel || 'Deny'}
            </button>
            <button
              type="button"
              disabled={!canAllow}
              onClick={() => void decide('allow')}
              className="h-8 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-opacity disabled:opacity-40"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            >
              <Check size={13} />
              {req.allowLabel || 'Allow'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
