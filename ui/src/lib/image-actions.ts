import { lastPathSegment } from './path-segment';
import { getApiBase } from './api';
import { saveBlobDownload, saveUrlDownload } from './downloads';

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i;

/** Resolve a chat image source to something `fetch` can read. */
function fetchUrlOf(src: string): string {
  const s = (src ?? '').trim();
  if (s.startsWith('/api/')) return `${getApiBase()}${s}`;
  return s;
}

function bearerToken(): string | null {
  try {
    return localStorage.getItem('vcore.accessToken');
  } catch {
    return null;
  }
}

/** Fetch image bytes, retrying with the session bearer token for protected API files. */
export async function fetchImageBlob(src: string): Promise<Blob> {
  const s = (src ?? '').trim();
  if (!s) throw new Error('Image source is empty.');
  const url = fetchUrlOf(s);
  const res = await fetch(url);
  if (res.ok) return await res.blob();
  const token = bearerToken();
  if (token && url.startsWith(getApiBase())) {
    const retry = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (retry.ok) return await retry.blob();
    throw new Error(`Could not read the image (HTTP ${retry.status}).`);
  }
  throw new Error(`Could not read the image (HTTP ${res.status}).`);
}

function extFromMime(mime: string): string {
  switch ((mime || '').toLowerCase()) {
    case 'image/jpeg':
    case 'image/jpg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    case 'image/bmp':
      return 'bmp';
    case 'image/svg+xml':
      return 'svg';
    default:
      return 'png';
  }
}

/** Best-effort file name with an image extension for Save Image As / download. */
export function imageFileName(alt: string, src: string, mime = ''): string {
  let name = (alt ?? '').trim().replace(/[\\/:*?"<>|]+/g, '_');
  if (!name) {
    try {
      const url = src.startsWith('data:') ? '' : new URL(src, window.location.href).pathname;
      const last = lastPathSegment(url);
      name = decodeURIComponent(last);
    } catch {
      name = '';
    }
  }
  if (!name) name = 'image';
  if (!IMAGE_EXT_RE.test(name)) name += `.${extFromMime(mime)}`;
  return name;
}

async function blobToPng(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.addEventListener('load', () => resolve());
      img.addEventListener('error', () => reject(new Error('Could not decode the image.')));
      img.src = url;
    });
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) throw new Error('Image has no drawable size.');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is unavailable.');
    ctx.drawImage(img, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (out) => (out ? resolve(out) : reject(new Error('Could not encode the image as PNG.'))),
        'image/png',
      );
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Copy the image pixels to the OS clipboard (as image/png, what clipboard APIs accept). */
export async function copyImageToClipboard(src: string): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error('Copying images is not supported by this clipboard.');
  }
  const blob = await fetchImageBlob(src);
  if (!blob.type.startsWith('image/')) throw new Error('That file is not an image.');
  const png = await blobToPng(blob);
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}

/** Save the original image bytes through the shared Save As / Downloads flow. */
export async function saveImageAs(src: string, alt: string): Promise<void> {
  const s = (src ?? '').trim();
  if (!s) throw new Error('Image source is empty.');
  if (s.startsWith('data:') || s.startsWith('blob:')) {
    const blob = await fetch(s).then((r) => r.blob());
    await saveBlobDownload(blob, imageFileName(alt, s, blob.type));
    return;
  }
  const url = fetchUrlOf(s);
  const token = bearerToken();
  const headers = token && url.startsWith(getApiBase()) ? { Authorization: `Bearer ${token}` } : undefined;
  await saveUrlDownload(url, imageFileName(alt, url), headers ? { headers } : undefined);
}
