import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ClipboardPaste, Copy, Scissors, TextSelect } from 'lucide-react';

type Control = HTMLInputElement | HTMLTextAreaElement;

type MenuState = {
  x: number;
  y: number;
  editable: boolean;
  selectedText: string;
  control: Control | null;
  contentEditable: HTMLElement | null;
  start: number | null;
  end: number | null;
  range: Range | null;
};

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number', '']);

function isTextControl(el: Element | null): el is Control {
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) {
    return TEXT_INPUT_TYPES.has((el.getAttribute('type') || 'text').toLowerCase());
  }
  return false;
}

function findContentEditable(el: Element | null): HTMLElement | null {
  const hit = el?.closest(
    '[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]',
  );
  return hit instanceof HTMLElement ? hit : null;
}

function setControlValue(el: Control, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.focus();
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

function restoreRange(m: MenuState) {
  const el = m.contentEditable;
  if (!el) return;
  el.focus();
  const sel = window.getSelection();
  if (!sel || !m.range) return;
  sel.removeAllRanges();
  sel.addRange(m.range);
}

async function cutSelection(m: MenuState) {
  if (!m.editable) return;
  if (m.selectedText) await writeClipboard(m.selectedText);
  if (m.control) {
    const el = m.control;
    el.focus();
    if (m.start != null && m.end != null && m.end > m.start) {
      const next = el.value.slice(0, m.start) + el.value.slice(m.end);
      setControlValue(el, next);
      const pos = m.start;
      requestAnimationFrame(() => {
        try {
          el.setSelectionRange(pos, pos);
        } catch {
          // ignore unsupported input types
        }
      });
    }
  } else if (m.contentEditable) {
    restoreRange(m);
    document.execCommand('delete');
  }
}

async function pasteInto(m: MenuState) {
  if (!m.editable) return;
  let text = '';
  try {
    text = await navigator.clipboard.readText();
  } catch {
    return;
  }
  if (!text) return;
  if (m.control) {
    const el = m.control;
    el.focus();
    const start = m.start ?? el.value.length;
    const end = m.end ?? start;
    try {
      el.setSelectionRange(start, end);
    } catch {
      // ignore unsupported input types
    }
    if (!document.execCommand('insertText', false, text)) {
      setControlValue(el, el.value.slice(0, start) + text + el.value.slice(end));
      const pos = start + text.length;
      try {
        el.setSelectionRange(pos, pos);
      } catch {
        // ignore
      }
    }
  } else if (m.contentEditable) {
    restoreRange(m);
    document.execCommand('insertText', false, text);
  }
}

function selectAll(m: MenuState) {
  if (m.control) {
    const el = m.control;
    el.focus();
    try {
      el.setSelectionRange(0, el.value.length);
    } catch {
      el.select();
    }
    el.dispatchEvent(new Event('select', { bubbles: true }));
  } else if (m.contentEditable) {
    const el = m.contentEditable;
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  } else {
    const sel = window.getSelection();
    if (sel) {
      sel.removeAllRanges();
      const range = document.createRange();
      range.selectNodeContents(document.body);
      sel.addRange(range);
    }
  }
}

function MenuButton({
  icon,
  label,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
      style={{ color: 'var(--text)' }}
    >
      <span className="shrink-0 opacity-75">{icon}</span>
      <span>{label}</span>
    </button>
  );
}

export function GlobalContextMenu() {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      // In-app custom context menus (sidebar rows, explorer, git, ...) already
      // handled the event and prevented the browser default.
      if (e.defaultPrevented) return;
      e.preventDefault();

      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest('[data-vcore-context-menu]')) return;

      const input = target?.closest('input, textarea') ?? null;
      const control = isTextControl(input) ? input : null;
      const contentEditable = control ? null : findContentEditable(target);

      let selectedText = '';
      let start: number | null = null;
      let end: number | null = null;
      let range: Range | null = null;

      if (control) {
        try {
          start = control.selectionStart;
          end = control.selectionEnd;
        } catch {
          start = null;
          end = null;
        }
        if (start != null && end != null && end > start) {
          selectedText = control.value.slice(start, end);
        }
      } else {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
          selectedText = sel.toString();
          range = sel.getRangeAt(0).cloneRange();
        }
      }

      const editable = Boolean(
        control
          ? !control.disabled && !control.readOnly
          : contentEditable
            ? contentEditable.isContentEditable
            : false,
      );

      // Nothing useful to do on a bare right-click: no browser menu, no copy menu.
      if (!editable && !selectedText) {
        setMenu(null);
        return;
      }

      setMenu({
        x: e.clientX,
        y: e.clientY,
        editable,
        selectedText,
        control,
        contentEditable,
        start,
        end,
        range,
      });
    };

    document.addEventListener('contextmenu', onContextMenu);
    return () => document.removeEventListener('contextmenu', onContextMenu);
  }, []);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  if (!menu) return null;

  const showCut = menu.editable && Boolean(menu.selectedText);
  const showCopy = Boolean(menu.selectedText);
  const showPaste = menu.editable;
  const showSelectAll = Boolean(menu.control) || Boolean(menu.contentEditable);
  const itemCount = Number(showCut) + Number(showCopy) + Number(showPaste) + Number(showSelectAll);
  if (!itemCount) return null;

  const width = 148;
  const height = itemCount * 32 + 10;
  const left = Math.max(6, Math.min(menu.x, window.innerWidth - width - 6));
  const top = Math.max(6, Math.min(menu.y, window.innerHeight - height - 6));

  return createPortal(
    <div
      ref={menuRef}
      data-vcore-context-menu="1"
      role="menu"
      className="fixed z-[10001] rounded-lg border p-1 text-xs shadow-xl"
      style={{
        left,
        top,
        minWidth: 112,
        background: 'var(--bg-popover)',
        borderColor: 'var(--border-strong)',
        boxShadow: 'var(--oc-elevation-floating)',
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {showCut && (
        <MenuButton
          icon={<Scissors size={12} />}
          label="Cut"
          onClick={() => {
            void cutSelection(menu);
            setMenu(null);
          }}
        />
      )}
      {showCopy && (
        <MenuButton
          icon={<Copy size={12} />}
          label="Copy"
          onClick={() => {
            void writeClipboard(menu.selectedText);
            setMenu(null);
          }}
        />
      )}
      {showPaste && (
        <MenuButton
          icon={<ClipboardPaste size={12} />}
          label="Paste"
          onClick={() => {
            void pasteInto(menu);
            setMenu(null);
          }}
        />
      )}
      {showSelectAll && (
        <MenuButton
          icon={<TextSelect size={12} />}
          label="Select all"
          onClick={() => {
            selectAll(menu);
            setMenu(null);
          }}
        />
      )}
    </div>,
    document.body,
  );
}
