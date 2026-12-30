import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, X } from 'lucide-react';
import { interceptDownloadClick } from '../lib/downloads';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { ImageContextMenu, type ImageMenuState } from './ImageContextMenu';

export interface LightboxImage {
  src: string;
  alt: string;
  /** Workspace-relative path of the local file, when the image maps to one. */
  path?: string;
  /** Thread that owns the workspace file (needed to reveal it in the file manager). */
  threadId?: string | null;
  /** True only for workspaces stored on this computer. */
  canReveal?: boolean;
}

interface ImageLightboxProps {
  image: LightboxImage | null;
  onClose: () => void;
}

export function ImageLightbox({ image, onClose }: ImageLightboxProps) {
  const backdrop = useBackdropDismiss(onClose);
  const [menu, setMenu] = useState<ImageMenuState | null>(null);
  const [prevImage, setPrevImage] = useState(image);
  if (prevImage !== image) {
    setPrevImage(image);
    setMenu(null);
  }
  useEffect(() => {
    if (!image) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [image, onClose]);

  if (!image || typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={image.alt || 'Image preview'}
      className="fixed inset-0 z-[1100] flex flex-col items-center justify-center p-4"
      style={{ background: 'rgba(0, 0, 0, 0.86)' }}
      {...backdrop}
    >
      <div
        className="absolute top-3 right-3 flex items-center gap-2"
        onClick={(e) => e.stopPropagation()}
      >
        <a
          href={image.src}
          download={image.alt || 'image.png'}
          className="h-8 px-3 rounded-lg border text-xs inline-flex items-center gap-1.5 hover:bg-white/10 transition-colors"
          style={{ borderColor: 'rgba(255,255,255,0.2)', color: '#fff', background: 'rgba(24,25,28,0.85)' }}
          title="Download image"
          onClick={(e) => {
            interceptDownloadClick(e, image.src, image.alt || 'image.png');
          }}
        >
          <Download size={13} /> Download
        </a>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close preview"
          className="h-8 w-8 rounded-lg border inline-flex items-center justify-center hover:bg-white/10 transition-colors"
          style={{ borderColor: 'rgba(255,255,255,0.2)', color: '#fff', background: 'rgba(24,25,28,0.85)' }}
        >
          <X size={15} />
        </button>
      </div>

      <img
        src={image.src}
        alt={image.alt}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenu({ x: e.clientX, y: e.clientY, image });
        }}
        className="max-w-[92vw] max-h-[82vh] object-contain rounded-xl shadow-2xl border"
        style={{ borderColor: 'rgba(255,255,255,0.12)' }}
      />
      <ImageContextMenu menu={menu} onClose={() => setMenu(null)} />

      {image.alt && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="mt-3 px-3 py-1 rounded-full text-xs font-mono max-w-[85vw] truncate"
          style={{ background: 'rgba(24,25,28,0.85)', color: 'rgba(255,255,255,0.85)' }}
        >
          {image.alt}
        </div>
      )}
    </div>,
    document.body,
  );
}
