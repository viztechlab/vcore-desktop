import { useEffect, useRef, type RefObject } from 'react';
import { NO_PAD, readPad, samePad, anyPadConnected, listGamePads, type PadFrame } from '../lib/game-pad';
import { onVirtualPadChange, virtualPadFrame } from '../lib/virtual-pad';
import { K1_CODES, K2_CODES } from './game-keyboard-hint';
import type { MediaHandle } from './Media';

// Eight couch seats, at most four live ports in the bundled runtime.
export function activePorts(core?: string) {
  if (!core || ['mupen64plus_next', 'fbneo', 'mame2003_plus'].includes(core)) return 4;
  if (['gambatte', 'mgba', 'melonds', 'handy', 'beetle_vb', 'mednafen_ngp', 'mednafen_wswan'].includes(core)) return 1;
  return 2;
}

// Same physical keys and standard libretro IDs as web use-game-input.K1.
export const codes = [...K1_CODES];
export const labels = ['B', 'Y', 'Select', 'Start', '↑', '↓', '←', '→', 'A', 'X', 'L', 'R', 'L2', 'R2', 'L3', 'R3'];
export type InputFrame = PadFrame & { port: number };

export function applyFrame(port: number, prev: PadFrame, next: PadFrame) {
  const changed = prev.buttons ^ next.buttons;
  function inject(key: number, value: number | boolean) {
    window.dispatchEvent(new CustomEvent('room-pad', { detail: [port, key, value] }));
  }
  for (let key = 0; key < 16; key++) if (changed & (1 << key)) inject(key, !!(next.buttons & (1 << key)));
  next.axes.forEach((n, i) => {
    const last = prev.axes[i];
    if (n === last) return;
    if (last > 0 || n > 0) inject(16 + i * 2, Math.max(0, n));
    if (last < 0 || n < 0) inject(17 + i * 2, Math.max(0, -n));
  });
}

/**
 * Supports all Cowork web device modes + dual-keyboard bonus:
 *  - `auto`: connected controller first + K1 keyboard fallback + on-screen pad
 *  - `controller`: any connected controller ONLY (keyboard ignored)
 *  - `keyboard`: K1 keyboard ONLY (Arrows + Z/X/C/V + Q/E + RShift/Enter)
 *  - `keyboard2`: K2 keyboard ONLY (WASD + G/H/T/Y + R/U + Tab/F) for 2P same-keyboard!
 *  - `pad:<idx>`: specific physical gamepad by index
 *  - `touch`: console-accurate `RoomVirtualPad` (buttons + N64 analog stick + C-pad axes)
 *  - `none`: parked / no input
 */
export function useControllers(bindings: string, host: boolean, media: RefObject<MediaHandle | null>) {
  const touch = useRef((_key: number, _down: boolean) => {});
  useEffect(() => {
    const seats = JSON.parse(bindings) as [number, string][];
    if (!seats.length) return;
    let k1 = 0,
      k2 = 0,
      raf = 0,
      paused = document.hidden;
    const sent = new Map<number, PadFrame>();

    function send(port: number, frame: PadFrame, force = false) {
      const prev = sent.get(port) ?? NO_PAD;
      if (!force && samePad(frame, prev)) return;
      if (host) applyFrame(port, prev, frame);
      else media.current?.input({ port, ...frame });
      sent.set(port, frame);
    }
    function blocked() {
      return paused || document.hidden || !!document.querySelector('[role="dialog"][aria-modal="true"],[data-popup-open]');
    }
    function update(force = false) {
      if (blocked()) {
        release();
        return;
      }
      const vpad = virtualPadFrame();
      for (const [port, device] of seats) {
        const pad =
          device === 'auto' || device === 'controller'
            ? readPad()
            : device.startsWith('pad:') && listGamePads().some((p) => p.index === Number(device.slice(4)))
              ? readPad(Number(device.slice(4)))
              : NO_PAD;
        const keys =
          device === 'keyboard' || device === 'auto'
            ? k1
            : device === 'keyboard2'
              ? k2
              : 0;
        const useTouch = device === 'touch' || device === 'auto';
        const vButtons = useTouch ? vpad.buttons : 0;
        const axes = useTouch && vpad.axes.some((a) => a !== 0) ? vpad.axes : pad.axes;
        send(port, { buttons: pad.buttons | keys | vButtons, axes }, force);
      }
    }
    function focusIn(e: FocusEvent) {
      if ((e.target as HTMLElement)?.closest?.('input,textarea,[contenteditable=true],[aria-modal=true]')) release();
    }
    function release() {
      k1 = 0;
      k2 = 0;
      for (const [port] of seats) send(port, NO_PAD);
    }
    function key(e: KeyboardEvent) {
      const i1 = seats.some(([, s]) => s === 'keyboard' || s === 'auto')
        ? (K1_CODES as readonly string[]).indexOf(e.code)
        : -1;
      const i2 = seats.some(([, s]) => s === 'keyboard2')
        ? (K2_CODES as readonly string[]).indexOf(e.code)
        : -1;
      if (i1 < 0 && i2 < 0) return;
      const down = e.type === 'keydown';
      if (
        down &&
        (blocked() ||
          e.altKey ||
          e.ctrlKey ||
          e.metaKey ||
          e.isComposing ||
          (e.target as HTMLElement)?.closest?.('input,textarea,[contenteditable=true]'))
      )
        return;
      if (!down && (i1 < 0 || !(k1 & (1 << i1))) && (i2 < 0 || !(k2 & (1 << i2)))) return;
      e.preventDefault();
      if (e.repeat) return;
      if (i1 >= 0) k1 = down ? k1 | (1 << i1) : k1 & ~(1 << i1);
      if (i2 >= 0) k2 = down ? k2 | (1 << i2) : k2 & ~(1 << i2);
      update();
    }
    const unsubVirtual = onVirtualPadChange(() => update());
    touch.current = (i, down) => {
      const cur = virtualPadFrame();
      const nextBits = down ? cur.buttons | (1 << i) : cur.buttons & ~(1 << i);
      if (nextBits !== cur.buttons) {
        update();
      }
    };
    const wantsPad = seats.some(([, s]) => s === 'auto' || s === 'controller' || s.startsWith('pad:'));
    function tick() {
      raf = 0;
      if (paused) return;
      update();
      raf = requestAnimationFrame(tick);
    }
    function connect() {
      if (!paused && !raf && wantsPad && anyPadConnected()) raf = requestAnimationFrame(tick);
    }
    function disconnect() {
      cancelAnimationFrame(raf);
      raf = 0;
      update();
      connect();
    }
    function suspend() {
      paused = true;
      cancelAnimationFrame(raf);
      raf = 0;
      release();
    }
    function resume() {
      paused = document.hidden;
      connect();
    }
    function visibility() {
      if (document.hidden) suspend();
      else resume();
    }
    const beat = host ? undefined : window.setInterval(() => { if (!paused) update(true); }, 300);
    connect();
    window.addEventListener('focusin', focusIn);
    window.addEventListener('keydown', key, true);
    window.addEventListener('keyup', key, true);
    window.addEventListener('blur', suspend);
    window.addEventListener('focus', resume);
    window.addEventListener('gamepadconnected', connect);
    window.addEventListener('gamepaddisconnected', disconnect);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      suspend();
      unsubVirtual();
      clearInterval(beat);
      touch.current = () => {};
      window.removeEventListener('focusin', focusIn);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('keyup', key, true);
      window.removeEventListener('blur', suspend);
      window.removeEventListener('focus', resume);
      window.removeEventListener('gamepadconnected', connect);
      window.removeEventListener('gamepaddisconnected', disconnect);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [bindings, host, media]);
  return touch;
}
