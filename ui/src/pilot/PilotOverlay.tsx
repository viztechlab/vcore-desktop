import { useEffect, useRef, useState } from 'react';
import { pilotWindows, type PilotNumberBadge, type PilotOverlayCommand } from '../lib/pilot-api';

interface MarkItem {
  id: number;
  kind: 'label' | 'box' | 'line';
  x: number;
  y: number;
  w?: number;
  h?: number;
  text?: string | null;
}

/**
 * Full-screen transparent click-through overlay (`pilot-overlay` Tauri window).
 * Draws VCORE Pilot's own virtual pointer, pointing labels/boxes/lines (7s TTL),
 * and up to 48 numbered control badges (20s TTL). Never captures clicks (MARK-1).
 */
export function PilotOverlay() {
  const [pointer, setPointer] = useState<{ x: number; y: number; slow: boolean; tap: number } | null>(null);
  const [marks, setMarks] = useState<MarkItem[]>([]);
  const [numbers, setNumbers] = useState<PilotNumberBadge[]>([]);
  const clearTimerRef = useRef<number | null>(null);
  const nextIdRef = useRef(1);

  useEffect(() => {
    document.documentElement.setAttribute('data-pilot-window', 'overlay');
    document.documentElement.style.setProperty('background', 'transparent', 'important');
    document.body.style.setProperty('background', 'transparent', 'important');
    document.getElementById('root')?.style.setProperty('background', 'transparent', 'important');

    const overlays = new BroadcastChannel('vcore-pilot-overlay');

    const scheduleAutoClear = (ttlMs: number) => {
      if (clearTimerRef.current) window.clearTimeout(clearTimerRef.current);
      clearTimerRef.current = window.setTimeout(() => {
        setMarks([]);
        setNumbers([]);
        setPointer(null);
        void pilotWindows.hideOverlay();
      }, ttlMs);
    };

    overlays.addEventListener('message', ({ data }: MessageEvent<PilotOverlayCommand | 'ping'>) => {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel.postMessage takes 1 argument.
      if (data === 'ping') { overlays.postMessage('ready'); return; }
      const cmd = data;
      if (!cmd) return;
      if (cmd.kind === 'clear') {
        if (clearTimerRef.current) window.clearTimeout(clearTimerRef.current);
        setMarks([]);
        setNumbers([]);
        setPointer(null);
        void pilotWindows.hideOverlay();
        return;
      }
      if (cmd.kind === 'pointer') {
        setPointer((prev) => ({
          x: cmd.x,
          y: cmd.y,
          slow: cmd.slow,
          tap: prev?.tap ?? 0,
        }));
        scheduleAutoClear(6000);
        return;
      }
      if (cmd.kind === 'tap') {
        setPointer((prev) => (prev ? { ...prev, tap: prev.tap + 1 } : null));
        return;
      }
      if (cmd.kind === 'numbers') {
        setMarks([]);
        setNumbers(cmd.items);
        scheduleAutoClear(cmd.ttlMs || 20_000);
        return;
      }
      if (cmd.kind === 'label' || cmd.kind === 'box' || cmd.kind === 'line') {
        const id = nextIdRef.current++;
        setNumbers([]);
        setMarks((prev) => [
          ...prev.slice(-6),
          {
            id,
            kind: cmd.kind,
            x: cmd.x,
            y: cmd.y,
            w: 'w' in cmd ? cmd.w : undefined,
            h: 'h' in cmd ? cmd.h : undefined,
            text: cmd.text,
          },
        ]);
        scheduleAutoClear(cmd.ttlMs || 7000);
      }
    });
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel.postMessage takes 1 argument.
    overlays.postMessage('ready');

    return () => {
      if (clearTimerRef.current) window.clearTimeout(clearTimerRef.current);
      overlays.close();
    };
  }, []);

  return (
    <div className="fixed inset-0 pointer-events-none select-none overflow-hidden bg-transparent">
      {/* VCORE Pilot virtual pointer */}
      {pointer && (
        <div
          key="pilot-pointer"
          className="fixed top-0 left-0 will-change-transform"
          style={{
            transform: `translate(${(pointer.x / 10).toFixed(2)}vw, ${(pointer.y / 10).toFixed(2)}vh)`,
            transition: pointer.slow
              ? 'transform 360ms cubic-bezier(0.22, 1, 0.36, 1)'
              : 'transform 140ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        >
          <div
            key={pointer.tap}
            className="relative -translate-x-1 -translate-y-1"
            style={{
              animation: pointer.tap > 0 ? 'pilot-tap-dip 240ms ease-out' : undefined,
            }}
          >
            <svg width="26" height="26" viewBox="0 0 28 28" className="drop-shadow-[0_3px_10px_rgba(37,99,235,0.55)]">
              <path
                d="M4 3 L23 12.5 L14.5 15 L11.5 23.5 Z"
                fill="#3b82f6"
                stroke="#ffffff"
                strokeWidth="2"
                strokeLinejoin="round"
              />
            </svg>
            {pointer.tap > 0 && (
              <span className="absolute -top-2 -left-2 w-6 h-6 rounded-full border-2 border-blue-400 animate-ping opacity-75" />
            )}
          </div>
        </div>
      )}

      {/* Pointing Marks: Labels, Boxes, Underlines */}
      {marks.map((m) => {
        if (m.kind === 'label') {
          return (
            <div
              key={m.id}
              className="fixed flex items-center gap-1.5 -translate-y-1/2"
              style={{
                left: `clamp(12px, ${(m.x / 10).toFixed(2)}vw, calc(100vw - 220px))`,
                top: `clamp(24px, ${(m.y / 10).toFixed(2)}vh, calc(100vh - 36px))`,
              }}
            >
              <span className="w-2.5 h-2.5 rounded-full bg-blue-500 ring-4 ring-blue-500/30 shrink-0" />
              <span className="px-2.5 py-1 rounded-lg bg-[#111318]/95 border border-blue-400/50 text-white text-xs font-medium shadow-xl whitespace-nowrap">
                {m.text}
              </span>
            </div>
          );
        }
        if (m.kind === 'box') {
          return (
            <div
              key={m.id}
              className="fixed rounded-lg border-2 border-blue-400 bg-blue-500/10 shadow-[0_0_0_1px_rgba(0,0,0,0.45)]"
              style={{
                left: `${(m.x / 10).toFixed(2)}vw`,
                top: `${(m.y / 10).toFixed(2)}vh`,
                width: `${((m.w ?? 100) / 10).toFixed(2)}vw`,
                height: `${((m.h ?? 60) / 10).toFixed(2)}vh`,
              }}
            >
              {m.text && (
                <span className="absolute -top-6 left-0 px-2 py-0.5 rounded bg-[#111318]/95 border border-blue-400/50 text-white text-[11px] font-medium whitespace-nowrap">
                  {m.text}
                </span>
              )}
            </div>
          );
        }
        return (
          <div
            key={m.id}
            className="fixed border-b-[3px] border-blue-400 shadow-[0_2px_8px_rgba(59,130,246,0.6)]"
            style={{
              left: `${(m.x / 10).toFixed(2)}vw`,
              top: `${(m.y / 10).toFixed(2)}vh`,
              width: `${((m.w ?? 100) / 10).toFixed(2)}vw`,
              height: `${Math.max(4, (m.h ?? 8) / 10)}px`,
            }}
          >
            {m.text && (
              <span className="absolute top-2 left-0 px-2 py-0.5 rounded bg-[#111318]/95 border border-blue-400/50 text-white text-[11px] font-medium whitespace-nowrap">
                {m.text}
              </span>
            )}
          </div>
        );
      })}

      {/* Numbered Control Badges (1..48, 20s TTL) */}
      {numbers.map((b) => (
        <div
          key={b.number}
          className="fixed -translate-x-1/2 -translate-y-1/2 min-w-[22px] h-[20px] px-1.5 rounded-md bg-[#111318]/95 border border-blue-400/80 text-white text-[11px] font-mono font-semibold flex items-center justify-center shadow-lg"
          style={{
            left: `${(b.x / 10).toFixed(2)}vw`,
            top: `${(b.y / 10).toFixed(2)}vh`,
          }}
        >
          {b.number}
        </div>
      ))}
    </div>
  );
}
