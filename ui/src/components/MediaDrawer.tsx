import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import './media-drawer.css';

export function MediaDrawer({title, icon, close, children}: {
  title: string; icon: ReactNode; close: () => void; children: ReactNode;
}) {
  const backdrop = useBackdropDismiss(close);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    panel.current?.focus();
    return () => { if (previous instanceof HTMLElement) previous.focus(); };
  }, []);
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape' && !document.fullscreenElement && !panel.current?.querySelector('[data-popup-open]')) {
        event.stopPropagation();
        close();
      }
      if (event.key === 'Tab') {
        const items = panel.current?.querySelectorAll<HTMLElement>('button:enabled,input:enabled:not(.hidden),video[controls]');
        if (!items?.length) return;
        const first = items[0], last = items[items.length-1];
        if (event.shiftKey ? [panel.current, first].includes(document.activeElement as HTMLElement) : document.activeElement === last) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
    }
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [close]);
  return createPortal(
    <div className="vc-media-shade" {...backdrop}>
      <aside ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} className="vc-media">
        <header>{icon}<strong className="flex-1">{title}</strong>
          <button aria-label={'Close '+title} onClick={close}><X size={17}/></button>
        </header>
        {children}
      </aside>
    </div>, document.body);
}
