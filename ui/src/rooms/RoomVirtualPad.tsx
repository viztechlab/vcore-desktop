import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Save, X } from 'lucide-react';
import {
  resetVirtualPad,
  writeVirtualPadFrame,
  type PadAxisDirection,
  type PadControl,
  type PadLayout,
  type PadShoulder,
} from '../lib/virtual-pad';

type ClusterKey = 'up' | 'down' | 'left' | 'right';

/**
 * Console-accurate on-screen controller (Cowork web `RoomVirtualPad` parity).
 * Supports roll-able D-pad cross, N64 analog stick + C-pad right-stick cluster,
 * diamond/grid/row face layouts, shoulders, Select/Start, Save shortcut, and hide.
 */
export function RoomVirtualPad({
  layout,
  port,
  inTv,
  onHide,
  onOpenSaves,
}: {
  layout: PadLayout;
  port: number;
  inTv?: boolean;
  onHide: () => void;
  onOpenSaves?: () => void;
}) {
  const held = useRef(new Set<number>());
  const stickAxes = useRef<[number, number]>([0, 0]);
  const cluster = useRef(new Map<ClusterKey, PadAxisDirection>());
  const [pressed, setPressed] = useState<string[]>([]);
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const stickRef = useRef<HTMLDivElement | null>(null);
  const dpadRef = useRef<HTMLDivElement | null>(null);
  const clusterRef = useRef<HTMLDivElement | null>(null);
  const dpadPointer = useRef<number | null>(null);
  const clusterPointer = useRef<number | null>(null);
  const stickPointer = useRef<number | null>(null);

  const clusterAxis = useCallback((axis: 2 | 3) => {
    let sum = 0;
    for (const entry of cluster.current.values()) {
      if (entry.axis === axis) sum += entry.dir;
    }
    return Math.max(-1, Math.min(1, sum)) * 0x7fff;
  }, []);

  const publish = useCallback(() => {
    let buttons = 0;
    for (const id of held.current) buttons |= 1 << id;
    writeVirtualPadFrame({
      buttons,
      axes: [stickAxes.current[0], stickAxes.current[1], clusterAxis(2), clusterAxis(3)],
    });
    setPressed([
      ...[...held.current].map((id) => `id:${id}`),
      ...[...cluster.current.keys()].map((key) => `dir:${key}`),
    ]);
  }, [clusterAxis]);

  const press = useCallback((id: number) => {
    held.current.add(id);
    publish();
  }, [publish]);

  const release = useCallback((id: number) => {
    if (held.current.delete(id)) publish();
  }, [publish]);

  const crossAt = (ref: { current: HTMLDivElement | null }, offsetX: number, offsetY: number) => {
    const box = ref.current;
    if (!box || !box.offsetWidth || !box.offsetHeight) return null;
    const dx = (offsetX - box.offsetWidth / 2) / (box.offsetWidth / 2);
    const dy = (offsetY - box.offsetHeight / 2) / (box.offsetHeight / 2);
    if (Math.hypot(dx, dy) > 1.6) {
      return { up: false, down: false, left: false, right: false };
    }
    return {
      up: dy <= -0.34,
      down: dy >= 0.34,
      left: dx <= -0.34,
      right: dx >= 0.34,
    };
  };

  const setDpad = useCallback((next: { up: boolean; down: boolean; left: boolean; right: boolean }) => {
    let changed = false;
    const want: Array<[number, boolean]> = [[4, next.up], [5, next.down], [6, next.left], [7, next.right]];
    for (const [id, on] of want) {
      if (on && !held.current.has(id)) { held.current.add(id); changed = true; }
      else if (!on && held.current.delete(id)) changed = true;
    }
    if (changed) publish();
  }, [publish]);

  const setClusterKeys = useCallback((points: { up: boolean; down: boolean; left: boolean; right: boolean }) => {
    const directions = layout.cluster;
    if (!directions) return;
    let changed = false;
    for (const key of ['up', 'down', 'left', 'right'] as const) {
      const on = points[key];
      if (on && !cluster.current.has(key)) { cluster.current.set(key, directions[key]); changed = true; }
      else if (!on && cluster.current.delete(key)) changed = true;
    }
    if (changed) publish();
  }, [layout.cluster, publish]);

  const releaseAll = useCallback(() => {
    held.current.clear();
    cluster.current.clear();
    stickAxes.current = [0, 0];
    dpadPointer.current = null;
    clusterPointer.current = null;
    stickPointer.current = null;
    setKnob({ x: 0, y: 0 });
    publish();
  }, [publish]);

  useEffect(() => {
    const onHidden = () => { if (document.hidden) releaseAll(); };
    window.addEventListener('blur', releaseAll);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      window.removeEventListener('blur', releaseAll);
      document.removeEventListener('visibilitychange', onHidden);
      held.current.clear();
      cluster.current.clear();
      resetVirtualPad();
    };
  }, [releaseAll]);

  const renderBtn = (control: PadControl, cls: string) => {
    const down = pressed.includes(`id:${control.id}`);
    return (
      <button
        key={`${control.id}-${control.label}`}
        type="button"
        aria-pressed={down}
        className={`vpad-btn ${cls}${down ? ' down' : ''}`}
        onPointerDown={(e) => {
          e.preventDefault();
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
          press(control.id);
        }}
        onPointerUp={() => release(control.id)}
        onPointerCancel={() => release(control.id)}
        onLostPointerCapture={() => release(control.id)}
        onContextMenu={(e) => e.preventDefault()}
      >
        {control.label}
      </button>
    );
  };

  const renderCross = (
    ref: { current: HTMLDivElement | null },
    pointerRef: { current: number | null },
    label: string,
    isDown: (k: ClusterKey) => boolean,
    onAim: (ox: number, oy: number) => void,
    onReset: () => void,
    cls = '',
  ) => {
    const glyphs: Record<ClusterKey, ReactNode> = {
      up: <ChevronUp size={15} />,
      down: <ChevronDown size={15} />,
      left: <ChevronLeft size={15} />,
      right: <ChevronRight size={15} />,
    };
    return (
      <div
        ref={ref}
        role="application"
        aria-label={label}
        className={`vpad-cross ${cls}`}
        onPointerDown={(e) => {
          e.preventDefault();
          if (pointerRef.current !== null) return;
          pointerRef.current = e.pointerId;
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
          onAim(e.nativeEvent.offsetX, e.nativeEvent.offsetY);
        }}
        onPointerMove={(e) => {
          if (pointerRef.current !== e.pointerId) return;
          onAim(e.nativeEvent.offsetX, e.nativeEvent.offsetY);
        }}
        onPointerUp={(e) => {
          if (pointerRef.current !== e.pointerId) return;
          pointerRef.current = null;
          onReset();
        }}
        onPointerCancel={(e) => {
          if (pointerRef.current !== e.pointerId) return;
          pointerRef.current = null;
          onReset();
        }}
        onLostPointerCapture={() => {
          pointerRef.current = null;
          onReset();
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <span className="vpad-cross-h" aria-hidden="true" />
        <span className="vpad-cross-v" aria-hidden="true" />
        {(['up', 'left', 'right', 'down'] as const).map((dir) => (
          <span key={dir} aria-hidden="true" className={`vpad-arm vpad-arm-${dir}${isDown(dir) ? ' down' : ''}`}>
            {glyphs[dir]}
          </span>
        ))}
      </div>
    );
  };

  const moveStick = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = stickRef.current;
    if (!el || !el.offsetWidth) return;
    const r = el.offsetWidth / 2;
    let dx = (e.nativeEvent.offsetX - r) / r;
    let dy = (e.nativeEvent.offsetY - r) / r;
    const len = Math.hypot(dx, dy);
    if (len > 1) { dx /= len; dy /= len; }
    if (Math.hypot(dx, dy) < 0.2) { dx = 0; dy = 0; }
    stickAxes.current = [Math.round(dx * 0x7fff), Math.round(dy * 0x7fff)];
    setKnob({ x: dx * (r * 0.52), y: dy * (r * 0.52) });
    publish();
  };

  const stick = (
    <div
      ref={stickRef}
      role="application"
      aria-label="Analog stick"
      className="vpad-stick"
      onPointerDown={(e) => {
        e.preventDefault();
        if (stickPointer.current !== null) return;
        stickPointer.current = e.pointerId;
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        moveStick(e);
      }}
      onPointerMove={(e) => {
        if (stickPointer.current !== e.pointerId) return;
        moveStick(e);
      }}
      onPointerUp={(e) => {
        if (stickPointer.current !== e.pointerId) return;
        stickPointer.current = null;
        stickAxes.current = [0, 0];
        setKnob({ x: 0, y: 0 });
        publish();
      }}
      onPointerCancel={(e) => {
        if (stickPointer.current !== e.pointerId) return;
        stickPointer.current = null;
        stickAxes.current = [0, 0];
        setKnob({ x: 0, y: 0 });
        publish();
      }}
      onLostPointerCapture={() => {
        stickPointer.current = null;
        stickAxes.current = [0, 0];
        setKnob({ x: 0, y: 0 });
        publish();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span className="vpad-stick-dot" />
      <span className="vpad-stick-knob" style={{ transform: `translate(${knob.x}px, ${knob.y}px)` }} />
    </div>
  );

  const shoulderGroup = (side: PadShoulder['side']) =>
    layout.shoulders.filter((s) => s.side === side).map((s) => renderBtn({ id: s.id, label: s.label }, 'vpad-pill'));

  const faceButtons = layout.shape === 'diamond' ? (() => {
    const [top, left, bottom, right] = layout.face;
    return (
      <div className="vpad-diamond">
        <span />{top ? renderBtn(top, 'vpad-face') : <span />}<span />
        {left ? renderBtn(left, 'vpad-face') : <span />}<span />{right ? renderBtn(right, 'vpad-face') : <span />}
        <span />{bottom ? renderBtn(bottom, 'vpad-face') : <span />}<span />
      </div>
    );
  })() : (
    <div className={layout.shape === 'grid' ? (layout.face.length > 4 ? 'vpad-grid-3' : 'vpad-grid-2') : 'vpad-row'}>
      {layout.face.map((c) => renderBtn(c, 'vpad-face'))}
    </div>
  );

  const none = { up: false, down: false, left: false, right: false };

  return (
    <div className={`vpad-overlay${inTv ? ' in-tv' : ''}`} data-virtual-pad onContextMenu={(e) => e.preventDefault()}>
      <div className="vpad-left">
        <div className="vpad-shoulders">{shoulderGroup('left')}</div>
        {layout.left === 'stick'
          ? stick
          : renderCross(
              dpadRef,
              dpadPointer,
              'D-pad',
              (k) => pressed.includes(`id:${k === 'up' ? 4 : k === 'down' ? 5 : k === 'left' ? 6 : 7}`),
              (ox, oy) => { const at = crossAt(dpadRef, ox, oy); if (at) setDpad(at); },
              () => setDpad(none),
            )}
      </div>

      <div className="vpad-mid" title={`P${port + 1} · ${layout.label}`}>
        <div className="vpad-chrome">
          <span className="vpad-port">P{port + 1}</span>
          {onOpenSaves && (
            <button type="button" className="vpad-chrome-btn" title="Game saves" onClick={onOpenSaves}>
              <Save size={12} />
            </button>
          )}
          <button type="button" className="vpad-chrome-btn" title="Hide on-screen controller" onClick={onHide}>
            <X size={12} />
          </button>
        </div>
        {layout.middle.length > 0 && (
          <div className="vpad-middle-btns">
            {layout.middle.map((c) => renderBtn(c, 'vpad-pill'))}
          </div>
        )}
        {layout.cluster && renderCross(
          clusterRef,
          clusterPointer,
          'C-pad',
          (k) => pressed.includes(`dir:${k}`),
          (ox, oy) => { const at = crossAt(clusterRef, ox, oy); if (at) setClusterKeys(at); },
          () => setClusterKeys(none),
          'vpad-cross-sm',
        )}
      </div>

      <div className="vpad-right">
        <div className="vpad-shoulders">{shoulderGroup('right')}</div>
        {faceButtons}
      </div>
    </div>
  );
}
