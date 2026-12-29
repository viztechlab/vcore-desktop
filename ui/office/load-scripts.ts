// Script bootstrapping for the ONLYOFFICE editor:
//   - injects the hidden preload iframe (loads fonts + sdkjs into its own
//     window context),
//   - loads api.js once (creates window.DocsAPI).
// Both are idempotent and shared across viewer mounts.

import { API_JS, APP_ROOT, BUILD_VERSION, PRELOAD_HTML } from './assets';

let apiJsPromise: Promise<void> | null = null;

export function ensurePreloadIframe(): HTMLIFrameElement {
    const existing = document.querySelector<HTMLIFrameElement>('iframe[data-office-preload]');
    if (existing) return existing;
    const iframe = document.createElement('iframe');
    iframe.setAttribute('data-office-preload', '1');
    iframe.style.cssText = 'width:0;height:0;display:none;border:0;';
    iframe.src = APP_ROOT + PRELOAD_HTML;
    document.body.appendChild(iframe);
    return iframe;
}

export function ensureApiScript(): Promise<void> {
    if (typeof window !== 'undefined' && (window as any).DocsAPI?.DocEditor) {
        return Promise.resolve();
    }
    if (apiJsPromise) return apiJsPromise;
    // Cache-bust api.js so non-incognito tabs pick up vendor fixes without a
    // manual clear-cache (api.js has an unhashed name; see next.config.ts).
    const apiUrl = `${APP_ROOT}${API_JS}?v=${encodeURIComponent(BUILD_VERSION)}`;
    apiJsPromise = new Promise<void>((resolve, reject) => {
        const existing = document.querySelector<HTMLScriptElement>(`script[src="${apiUrl}"]`);
        if (existing) {
            if (existing.dataset.loaded === '1') return resolve();
            existing.addEventListener('load', () => resolve(), { once: true });
            existing.addEventListener('error', () => reject(new Error('Failed to load ONLYOFFICE api.js')), {
                once: true,
            });
            return;
        }
        const script = document.createElement('script');
        script.src = apiUrl;
        script.onload = () => {
            script.dataset.loaded = '1';
            resolve();
        };
        script.onerror = () => reject(new Error('Failed to load ONLYOFFICE api.js'));
        document.head.appendChild(script);
    });
    return apiJsPromise;
}

/** True once the DocsAPI bootstrap script has loaded. */
export function isApiLoaded(): boolean {
    return typeof window !== 'undefined' && Boolean((window as any).DocsAPI?.DocEditor);
}
