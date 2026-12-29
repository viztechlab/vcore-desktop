import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Copy, Download, FolderOpen } from 'lucide-react';
import type { LightboxImage } from './ImageLightbox';
import { copyImageToClipboard, saveImageAs } from '../lib/image-actions';
import { revealFileOnComputer } from '../lib/local-files';
import { toast } from '../lib/toast';

export interface ImageMenuState {
  x: number;
  y: number;
  image: LightboxImage;
}

/**
 * Right-click actions for a chat image / lightbox image:
 * Copy Image, Save Image As..., Reveal in File Explorer (when the image maps
 * to a real file on this computer).
 */
export function ImageContextMenu({
  menu,
  onClose,
}: {
  menu: ImageMenuState | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-vcore-image-menu]')) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('blur', onClose);
    window.addEventListener('resize', onClose);
    window.addEventListener('scroll', onClose, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('scroll', onClose, true);
    };
  }, [menu, onClose]);

  if (!menu) return null;

  const { image } = menu;
  const canReveal = Boolean(image.canReveal && image.path && image.threadId);
  const itemCount = canReveal ? 3 : 2;
  const width = 214;
  const height = itemCount * 30 + 12;
  const left = Math.max(6, Math.min(menu.x, window.innerWidth - width - 6));
  const top = Math.max(6, Math.min(menu.y, window.innerHeight - height - 6));
  const item =
    'w-full flex items-center gap-2 px-3 py-1.5 text-left text-[12px] bg-transparent border-0 cursor-pointer hover:bg-[var(--bg-hover)]';

  const copy = () => {
    onClose();
    void copyImageToClipboard(image.src)
      .then(() => toast.success('Image copied to clipboard'))
      .catch((e: unknown) =>
        toast.error(e instanceof Error && e.message ? e.message : 'Could not copy the image.'),
      );
  };

  const save = () => {
    onClose();
    void saveImageAs(image.src, image.alt).catch((e: unknown) =>
      toast.error(e instanceof Error && e.message ? e.message : 'Could not save the image.'),
    );
  };

  const reveal = () => {
    onClose();
    if (!image.threadId || !image.path) return;
    void revealFileOnComputer(image.threadId, image.path).catch((e: unknown) =>
      toast.error(e instanceof Error && e.message ? e.message : 'Could not reveal the image file.'),
    );
  };

  return createPortal(
    <div
      data-vcore-context-menu="1"
      data-vcore-image-menu="1"
      role="menu"
      className="fixed z-[10001] rounded-lg border py-1 shadow-2xl"
      style={{
        left,
        top,
        minWidth: 190,
        background: 'var(--bg-popover)',
        borderColor: 'var(--border-strong)',
        color: 'var(--text)',
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <button type="button" role="menuitem" className={item} onClick={copy}>
        <Copy size={13} className="shrink-0 opacity-80" />
        Copy Image
      </button>
      <button type="button" role="menuitem" className={item} onClick={save}>
        <Download size={13} className="shrink-0 opacity-80" />
        Save Image As...
      </button>
      {canReveal && (
        <button type="button" role="menuitem" className={item} onClick={reveal}>
          <FolderOpen size={13} className="shrink-0 opacity-80" />
          Reveal in File Explorer
        </button>
      )}
    </div>,
    document.body,
  );
}
