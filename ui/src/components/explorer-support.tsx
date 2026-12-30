import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { getApiBase, req } from '../lib/api';

export const api = {
  get: req,
  post: (path: string, body: object) => req(path, { method:'POST', body:JSON.stringify(body) }),
  async getBlob(path: string) {
    const token = localStorage.getItem('vcore.accessToken');
    const res = await fetch(getApiBase() + path, { headers: token ? { Authorization:'Bearer ' + token } : {} });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
    return res.blob();
  },
};

export function uploadFile(path:string, file:File, progress:(loaded:number)=>void) {
  return new Promise<void>((resolve,reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST',getApiBase() + path);
    const token = localStorage.getItem('vcore.accessToken');
    if (token) xhr.setRequestHeader('Authorization','Bearer ' + token);
    xhr.setRequestHeader('Content-Type','application/octet-stream');
    xhr.responseType = 'json';
    xhr.upload.addEventListener('progress', e => progress(e.loaded));
    const interrupt = () => reject(new Error('Upload interrupted'));
    xhr.addEventListener('error', interrupt);
    xhr.addEventListener('abort', interrupt);
    xhr.addEventListener('load', () => xhr.status >= 200 && xhr.status < 300
      ? resolve() : reject(new Error(xhr.response?.error || xhr.statusText)));
    xhr.send(file);
  });
}

export async function copyToClipboard(text:string) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch { return false; }
}

export function buildExplorerClipboardText(paths:string[]) {
  return paths.map(path => '!' + path.replace(/([\\\s,;!?()[\]{}])/g, '\\$1')).join(' ');
}

export function writeOsClipboard(text:string) { void copyToClipboard(text); }

interface DialogProps {
  title:string;
  subtitle:string;
  variant:'custom';
  maxWidth?:string;
  children:ReactNode;
  onClose:()=>void;
}

export function AppDialog({ title, subtitle, children, onClose, maxWidth='max-w-sm' }:DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(
    <dialog ref={ref} aria-label={title} onCancel={onClose}
      className={'m-auto w-[90vw] rounded-xl border bg-[var(--bg-popover)] text-[var(--text)] p-5 shadow-xl backdrop:bg-black/50 ' + maxWidth}>
      <div className="flex items-center justify-between text-sm font-semibold">
        {title}<button aria-label="Close" onClick={onClose}><X size={15}/></button>
      </div>
      <p className="text-xs break-words mt-1 mb-3 text-[var(--text-muted)]">{subtitle}</p>
      {children}
    </dialog>, document.body);
}
