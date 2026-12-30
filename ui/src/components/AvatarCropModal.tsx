import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Minus, Plus, RotateCcw, X } from 'lucide-react';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';

const STAGE_HEIGHT = 320;
const FRAME_SIZE = 248;
const MIN_ZOOM = 1;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.05;

export function readImageFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('error', () => reject(new Error('Could not read image file.')));
    reader.addEventListener('load', () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Could not read image data.'));
    });
    reader.readAsDataURL(file);
  });
}

function clamp(v: number, min: number, max: number) {
  return Math.min(max, Math.max(min, v));
}

export interface AvatarCropModalProps {
  imageSrc: string;
  title?: string;
  shape?: 'round' | 'rounded';
  outputSize?: number;
  outputFormat?: 'image/png' | 'image/jpeg' | 'image/webp';
  outputQuality?: number;
  onSave: (dataUrl: string) => void;
  onClose: () => void;
}

/**
 * Shared profile picture crop/zoom dialog (Cowork web `avatar-crop-modal.tsx` parity).
 * Supports drag-to-pan, mouse-wheel zoom, zoom slider, +/- buttons, and Reset.
 * Exports a square PNG (default) preserving alpha transparency.
 */
export function AvatarCropModal({
  imageSrc,
  title = 'Crop profile picture',
  shape = 'round',
  outputSize = 256,
  outputFormat = 'image/png',
  outputQuality = 0.92,
  onSave,
  onClose,
}: AvatarCropModalProps) {
  const backdrop = useBackdropDismiss(onClose);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const [nat, setNat] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const baseScale = nat ? Math.max(FRAME_SIZE / nat.w, FRAME_SIZE / nat.h) : 1;
  const drawW = nat ? nat.w * baseScale * zoom : FRAME_SIZE;
  const drawH = nat ? nat.h * baseScale * zoom : FRAME_SIZE;

  const clampOffset = useCallback(
    (x: number, y: number, z: number) => {
      if (!nat) return { x: 0, y: 0 };
      const s = Math.max(FRAME_SIZE / nat.w, FRAME_SIZE / nat.h) * z;
      const maxX = Math.max(0, (nat.w * s - FRAME_SIZE) / 2);
      const maxY = Math.max(0, (nat.h * s - FRAME_SIZE) / 2);
      return { x: clamp(x, -maxX, maxX), y: clamp(y, -maxY, maxY) };
    },
    [nat],
  );

  const updateZoom = useCallback(
    (next: number) => {
      const z = clamp(Number(next.toFixed(2)), MIN_ZOOM, MAX_ZOOM);
      setZoom(z);
      setOffset((prev) => clampOffset(prev.x, prev.y, z));
    },
    [clampOffset],
  );

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!nat || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    dragRef.current = { startX: e.clientX, startY: e.clientY, origX: offset.x, origY: offset.y };
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    setOffset(clampOffset(drag.origX + dx, drag.origY + dy, zoom));
  }

  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }

  function handleWheel(e: React.WheelEvent<HTMLDivElement>) {
    if (!nat) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.12 : -0.12;
    updateZoom(zoom + delta);
  }

  function handleReset() {
    setZoom(1);
    setOffset({ x: 0, y: 0 });
  }

  function handleSave() {
    const img = imgRef.current;
    if (!img || !nat || busy) return;
    setBusy(true);
    setError(null);
    try {
      const scale = baseScale * zoom;
      const imgLeft = FRAME_SIZE / 2 + offset.x - drawW / 2;
      const imgTop = FRAME_SIZE / 2 + offset.y - drawH / 2;
      const srcX = Math.max(0, -imgLeft / scale);
      const srcY = Math.max(0, -imgTop / scale);
      const srcSize = Math.min(FRAME_SIZE / scale, nat.w - srcX, nat.h - srcY);

      const canvas = document.createElement('canvas');
      canvas.width = outputSize;
      canvas.height = outputSize;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable.');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, srcX, srcY, srcSize, srcSize, 0, 0, outputSize, outputSize);
      const dataUrl =
        outputFormat === 'image/png'
          ? canvas.toDataURL('image/png')
          : canvas.toDataURL(outputFormat, outputQuality);
      onSave(dataUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to crop image.');
      setBusy(false);
    }
  }

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[1100] flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.68)', backdropFilter: 'blur(3px)' }}
      {...backdrop}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-[440px] max-w-full rounded-2xl border shadow-2xl overflow-hidden flex flex-col"
        style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
      >
        <div
          className="flex items-center justify-between px-4 py-3 border-b"
          style={{ borderColor: 'var(--border)' }}
        >
          <h3 className="text-[14px] font-semibold m-0">{title}</h3>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="w-7 h-7 rounded-lg inline-flex items-center justify-center hover:bg-[var(--bg-hover)] transition-colors"
            style={{ color: 'var(--text-muted)' }}
          >
            <X size={15} />
          </button>
        </div>

        {/* Interactive crop stage */}
        <div
          className="relative w-full select-none overflow-hidden touch-none"
          style={{
            height: STAGE_HEIGHT,
            background: '#0b0c0e',
            cursor: dragging ? 'grabbing' : 'grab',
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onWheel={handleWheel}
        >
          <img
            ref={imgRef}
            src={imageSrc}
            alt=""
            draggable={false}
            onLoad={(e) => {
              const el = e.currentTarget;
              if (!el.naturalWidth || !el.naturalHeight) {
                setError('Unsupported image format.');
                return;
              }
              setNat({ w: el.naturalWidth, h: el.naturalHeight });
              setZoom(1);
              setOffset({ x: 0, y: 0 });
            }}
            onError={() => setError('Could not load image preview.')}
            style={{
              position: 'absolute',
              left: '50%',
              top: '50%',
              width: drawW,
              height: drawH,
              maxWidth: 'none',
              maxHeight: 'none',
              transform: `translate(-50%, -50%) translate(${offset.x}px, ${offset.y}px)`,
              pointerEvents: 'none',
              opacity: nat ? 1 : 0,
            }}
          />
          {/* Dimmed mask around the crop frame */}
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: '50%',
              top: '50%',
              width: FRAME_SIZE,
              height: FRAME_SIZE,
              transform: 'translate(-50%, -50%)',
              borderRadius: shape === 'round' ? '999px' : '18px',
              boxShadow: '0 0 0 999px rgba(0, 0, 0, 0.58)',
              border: '1.5px solid rgba(255, 255, 255, 0.72)',
              pointerEvents: 'none',
            }}
          />
          <div
            className="absolute bottom-2.5 left-1/2 -translate-x-1/2 px-2.5 py-0.5 rounded-full text-[10px] pointer-events-none"
            style={{ background: 'rgba(0,0,0,0.62)', color: 'rgba(255,255,255,0.82)' }}
          >
            Drag to move · Scroll to zoom
          </div>
        </div>

        {/* Zoom controls */}
        <div
          className="px-4 py-3 border-t flex items-center gap-2.5"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
        >
          <button
            type="button"
            aria-label="Zoom out"
            disabled={zoom <= MIN_ZOOM}
            onClick={() => updateZoom(zoom - 0.15)}
            className="w-7 h-7 rounded-lg border inline-flex items-center justify-center hover:bg-[var(--bg-hover)] disabled:opacity-40"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
          >
            <Minus size={13} />
          </button>
          <input
            type="range"
            aria-label="Zoom"
            min={MIN_ZOOM}
            max={MAX_ZOOM}
            step={ZOOM_STEP}
            value={zoom}
            onChange={(e) => updateZoom(Number(e.target.value))}
            className="flex-1 cursor-pointer"
            style={{ accentColor: 'var(--text)' }}
          />
          <button
            type="button"
            aria-label="Zoom in"
            disabled={zoom >= MAX_ZOOM}
            onClick={() => updateZoom(zoom + 0.15)}
            className="w-7 h-7 rounded-lg border inline-flex items-center justify-center hover:bg-[var(--bg-hover)] disabled:opacity-40"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
          >
            <Plus size={13} />
          </button>
          <span
            className="w-10 text-right text-[11px] font-mono tabular-nums"
            style={{ color: 'var(--text-muted)' }}
          >
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            title="Reset position & zoom"
            aria-label="Reset position and zoom"
            onClick={handleReset}
            className="w-7 h-7 rounded-lg border inline-flex items-center justify-center hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
          >
            <RotateCcw size={12} />
          </button>
        </div>

        {error && (
          <div className="px-4 py-2 text-[11px]" style={{ color: 'var(--error)' }} role="alert">
            {error}
          </div>
        )}

        <div
          className="px-4 py-3 border-t flex items-center justify-end gap-2"
          style={{ borderColor: 'var(--border)' }}
        >
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="h-8 px-3.5 rounded-lg border text-xs font-medium hover:bg-[var(--bg-hover)] transition-colors"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!nat || busy}
            onClick={handleSave}
            className="h-8 px-4 rounded-lg text-xs font-medium disabled:opacity-40 transition-opacity hover:opacity-90"
            style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
