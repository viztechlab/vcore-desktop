import { validateSvg, type CustomTheme } from './custom-theme';

type Kind = 'image' | 'svg' | 'video';
export type WallpaperFile = { kind: Kind; blob: Blob };
export const wallpaperTypes = 'image/svg+xml,image/png,image/jpeg,image/webp,video/mp4,video/webm';

export async function importWallpaper(file: File): Promise<WallpaperFile> {
  if (!wallpaperTypes.split(',').includes(file.type)) throw Error('Choose SVG, PNG, JPEG, WebP, MP4 or WebM.');
  if (file.size > 128 * 1024 * 1024) throw Error('Choose a file smaller than 128 MB.');
  if (file.type === 'image/svg+xml') {
    const svg = file.size <= 262144 && validateSvg(await file.text());
    if (!svg) throw Error('Use a self-contained SVG with a viewBox, up to 256 KB.');
    return { kind: 'svg', blob: new Blob([svg], { type: file.type }) };
  }
  const video = file.type.startsWith('video/');
  const media = video ? document.createElement('video') : new Image();
  if (media instanceof HTMLVideoElement) {
    media.muted = true;
    media.preload = 'auto';
  }
  const url = URL.createObjectURL(file);
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(Error('Could not load wallpaper.')), 12000);
      media.addEventListener(video ? 'loadeddata' : 'load', () => {
        clearTimeout(timeout);
        resolve();
      }, { once: true });
      media.addEventListener('error', () => {
        clearTimeout(timeout);
        reject(Error('Cannot decode this file. Try a different format or video codec.'));
      }, { once: true });
      media.src = url;
    });
  } finally {
    media.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
  return { kind: video ? 'video' : 'image', blob: file };
}

async function transact<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('vcore.wallpapers', 1);
    req.addEventListener('upgradeneeded', () => req.result.createObjectStore('media'));
    req.addEventListener('success', () => resolve(req.result));
    req.addEventListener('error', () => reject(req.error));
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('media', mode);
      const req = run(tx.objectStore('media'));
      tx.addEventListener('complete', () => resolve(req.result));
      tx.addEventListener('abort', () => reject(tx.error));
    });
  } finally {
    db.close();
  }
}

export const readWallpaper = (id: string): Promise<Blob | undefined> =>
  transact('readonly', store => store.get(id));

export const deleteWallpaper = (id: string) => transact('readwrite', store => store.delete(id));

export async function persistWallpaper(theme: CustomTheme, file?: WallpaperFile): Promise<CustomTheme> {
  const blob = file?.blob ?? (theme.svg ? new Blob([theme.svg], { type: 'image/svg+xml' }) : undefined);
  if (!blob) return theme;
  const assetId = crypto.randomUUID();
  await transact('readwrite', store => store.add(blob, assetId));
  return { ...theme, svg: undefined, assetId };
}
