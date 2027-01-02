import { useEffect, type ReactNode } from 'react';
import { X, type LucideIcon } from 'lucide-react';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { Combobox } from '../components/ui/Combobox';

export function Action({
  icon: Icon,
  label,
  title,
  click,
  onDoubleClick,
  active,
  primary,
  danger,
  disabled,
  children,
}: {
  icon?: LucideIcon;
  label?: string;
  title?: string;
  click: () => void;
  onDoubleClick?: () => void;
  active?: boolean;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      className={
        'db-action' +
        (active ? ' db-active' : '') +
        (primary ? ' db-primary' : '') +
        (danger ? ' db-danger' : '')
      }
      aria-label={title || label}
      title={title || label}
      onClick={click}
      onDoubleClick={onDoubleClick}
      disabled={disabled}
    >
      {Icon && <Icon size={14} />} {label}
      {children}
    </button>
  );
}
export function Dialog({
  title,
  close,
  children,
  wide = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const backdrop = useBackdropDismiss(close);
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector('[data-combobox-menu]')) {
        e.stopPropagation();
        close();
      }
    }
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [close]);
  return (
    <div className="db-veil" {...backdrop}>
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={'db-dialog oc-surface-floating' + (wide ? ' db-wide' : '')}
      >
        <div className="db-bar">
          <strong>{title}</strong>
          <span className="grow" />
          <Action icon={X} title="Close dialog" click={close} />
        </div>
        <div className="db-body">{children}</div>
      </section>
    </div>
  );
}
export function Choice({ options, value, set }: { options: string[]; value: string; set: (v: string) => void }) {
  return (
    <Combobox
      size="sm"
      options={options.map((x) => ({ value: x, label: x }))}
      value={value}
      onChange={set}
      searchable={options.length > 9}
    />
  );
}
export function Field({
  label,
  value,
  set,
  password = false,
  placeholder,
}: {
  label: string;
  value: string;
  set: (v: string) => void;
  password?: boolean;
  placeholder?: string;
}) {
  return (
    <label className="db-field">
      {label}
      <input
        className="border"
        autoComplete={password ? 'new-password' : 'off'}
        type={password ? 'password' : 'text'}
        placeholder={placeholder}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  );
}
