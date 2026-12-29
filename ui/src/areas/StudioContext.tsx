import { createContext, useContext, type ReactNode } from 'react';
import { req, vcoreApi } from '../lib/api';

export type Question = { title: string; message: string; destructive?: boolean };
export type Studio = {
  confirmAsync: (q: Question) => Promise<boolean>;
  router: { replace: (path: string) => void; push: (path: string) => void };
  isAdmin: boolean;
  toast: { info: (text: string) => void; success: (text: string) => void; error: (text: string) => void };
};
export const Context = createContext<Studio | null>(null);
export function useStudio() {
  return useContext(Context)!;
}
export function useToast() {
  return useStudio().toast;
}

export const api = {
  get: (path: string) => req<unknown>('/api' + path),
  post: (path: string, data: unknown) =>
    req<unknown>('/api' + path, { method: 'POST', body: JSON.stringify(data) }),
  put: (path: string, data: unknown) =>
    req<unknown>('/api' + path, { method: 'PUT', body: JSON.stringify(data) }),
  delete: (path: string) => req<unknown>('/api' + path, { method: 'DELETE' }),
};
export async function sceneUsers(self?: string) {
  const [users, avatars] = await Promise.all([vcoreApi.listUsers(), vcoreApi.listAvatars()]);
  return users
    .filter((u) => u.isActive)
    .map((u) => ({
      id: u.id,
      username: u.username,
      name: u.displayName,
      isSelf: self === u.id,
      paletteJson: JSON.stringify(avatars.find((a) => a.id === u.sceneAvatarId)?.paletteJson ?? null),
    }));
}
export function AppDialog({
  title,
  subtitle,
  children,
  onClose,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
  onClose: () => void;
  maxWidth: string;
  variant: string;
}) {
  return (
    <div
      className="fixed inset-0 z-40 grid place-items-center bg-black/50 p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-3xl max-h-[88vh] overflow-auto rounded-2xl border bg-[var(--surface)] p-5 shadow-xl"
      >
        <button className="float-right rounded-md border px-3 py-1 text-xs" onClick={onClose}>
          Close
        </button>
        <h3 className="font-semibold">{title}</h3>
        <p className="text-xs text-[var(--text-muted)] mb-4">{subtitle}</p>
        {children}
      </div>
    </div>
  );
}
