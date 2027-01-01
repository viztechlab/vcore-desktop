import { isTauriDesktop, nativeBrowser } from './tauri';

const ALLOWED_MAILTO_KEYS = new Set(['to', 'cc', 'bcc', 'subject', 'body']);

function hasUnsafeControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Check whether a URL is safe to hand to the OS default browser or mail client.
 * Matches OpenCode's `is_safe_os_external_url` allow-list:
 * - Credential-free `http:` / `https:` URLs with a valid host
 * - RFC 6068 `mailto:` URLs whose query keys stay inside `to/cc/bcc/subject/body`
 */
export function isSafeExternalUrl(raw: string | null | undefined): boolean {
  const value = String(raw ?? '').trim();
  if (!value || hasUnsafeControlChars(value)) return false;

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }

  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    return Boolean(parsed.hostname) && !parsed.username && !parsed.password;
  }

  if (parsed.protocol === 'mailto:') {
    for (const key of parsed.searchParams.keys()) {
      if (!ALLOWED_MAILTO_KEYS.has(key.toLowerCase())) return false;
    }
    return true;
  }

  return false;
}

/**
 * Open a safe external URL in the user's default browser (or mail client).
 * Inside Tauri Desktop, delegates to `native_browser_open_external` so
 * WebView2 does not silently swallow `target="_blank"` clicks.
 */
export function openExternalUrl(raw: string | null | undefined): boolean {
  const url = String(raw ?? '').trim();
  if (!isSafeExternalUrl(url)) return false;

  if (isTauriDesktop()) {
    void nativeBrowser.openExternal(url).catch(() => {
      // Best-effort fallback if the native command is unavailable.
      window.open(url, '_blank', 'noopener,noreferrer');
    });
    return true;
  }

  window.open(url, '_blank', 'noopener,noreferrer');
  return true;
}

let interceptorInstalled = false;

/**
 * Global safety net for Tauri Desktop: routes plain `<a target="_blank">` and
 * `.external-link` anchor clicks to the OS default browser while leaving
 * `#fragment`, `download`, file chips, and already-handled clicks untouched.
 */
export function installExternalLinkInterceptor(): void {
  if (interceptorInstalled || typeof document === 'undefined' || !isTauriDesktop()) return;
  interceptorInstalled = true;

  document.addEventListener('click', (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest('a[href]');
    if (!(anchor instanceof HTMLAnchorElement)) return;
    if (anchor.hasAttribute('download')) return;

    const rawHref = anchor.getAttribute('href')?.trim() ?? '';
    if (!rawHref || rawHref.startsWith('#')) return;

    const wantsExternal =
      anchor.target === '_blank' ||
      anchor.classList.contains('external-link') ||
      rawHref.startsWith('mailto:');
    if (!wantsExternal) return;

    const resolved = rawHref.startsWith('mailto:') ? rawHref : anchor.href;
    if (!isSafeExternalUrl(resolved)) return;

    event.preventDefault();
    openExternalUrl(resolved);
  });
}
