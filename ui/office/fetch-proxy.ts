// fetch middleware proxy - lets the ONLYOFFICE editor iframe's fetch calls be
// intercepted and answered by the in-browser EditorServer. Ported from
// ZIZIYI office-website utils/editor/fetch.ts (AGPL-3.0).

export type XHRMiddleware = (request: Request) => Response | null | Promise<Response | null>;

export type FetchProxy = typeof fetch & {
    use(middleware: XHRMiddleware): void;
    clearMiddlewares(): void;
};

/**
 * Creates a fetch function that runs registered middleware before falling
 * back to the real fetch. The editor iframe gets this function injected as
 * its `window.fetch`.
 */
export function createFetchProxy(target?: { fetch: typeof fetch } | typeof fetch): FetchProxy {
    const middlewares: XHRMiddleware[] = [];
    const BaseFetch: typeof fetch =
        typeof target === 'function' ? target : target?.fetch.bind(target) ?? globalThis.fetch.bind(globalThis);

    const proxy = (async (input: RequestInfo | URL, init?: RequestInit) => {
        let request: Request;
        try {
            request = new Request(input, init);
        } catch {
            return BaseFetch(input, init);
        }
        try {
            for (const mw of middlewares) {
                const response = await mw(request.clone());
                if (response) return response;
            }
        } catch (err) {
            console.error('[FetchProxy] middleware error:', err);
        }
        return BaseFetch(request);
    }) as FetchProxy;

    proxy.use = (middleware: XHRMiddleware) => {
        middlewares.push(middleware);
    };
    proxy.clearMiddlewares = () => {
        middlewares.length = 0;
    };
    return proxy;
}
