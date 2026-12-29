import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, FolderOpen } from 'lucide-react';

export interface LocalFileMenuState {
  x: number;
  y: number;
  path: string;
}

/**
 * Right-click actions for a file that lives in a workspace on THIS computer.
 * Remote workspaces never open this menu; the backend rejects those endpoints
 * too. The menu is shared by chat file links and Source Control rows.
 */
export function LocalFileMenu({
  menu,
  onClose,
  onOpen,
  onReveal,
}: {
  menu: LocalFileMenuState | null;
  onClose: () => void;
  onOpen: (path: string) => void;
  onReveal: (path: string) => void;
}) {
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-vcore-file-menu]')) return;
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

  const width = 214;
  const height = 76;
  const left = Math.max(6, Math.min(menu.x, window.innerWidth - width - 6));
  const top = Math.max(6, Math.min(menu.y, window.innerHeight - height - 6));
  const item =
    'w-full flex items-center gap-2 px-3 py-1.5 text-left text-[12px] bg-transparent border-0 cursor-pointer hover:bg-[var(--bg-hover)]';

  return createPortal(
    <div
      data-vcore-context-menu="1"
      data-vcore-file-menu="1"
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
      <button
        type="button"
        role="menuitem"
        className={item}
        onClick={() => {
          const path = menu.path;
          onClose();
          onOpen(path);
        }}
      >
        <ExternalLink size={12} className="shrink-0 opacity-75" />
        Open File
      </button>
      <button
        type="button"
        role="menuitem"
        className={item}
        onClick={() => {
          const path = menu.path;
          onClose();
          onReveal(path);
        }}
      >
        <FolderOpen size={12} className="shrink-0 opacity-75" />
        Reveal in File Explorer
      </button>
    </div>,
    document.body,
  );
}
