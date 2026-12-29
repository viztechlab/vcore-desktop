// XMLHttpRequest proxy - intercepts the editor iframe's XHR calls and answers
// them through middleware (the in-browser EditorServer). Ported from ZIZIYI
// office-website utils/editor/xhr.ts (AGPL-3.0).

import type { XHRMiddleware } from './fetch-proxy';

export function createXHRProxy(BaseXHR: typeof XMLHttpRequest = globalThis.XMLHttpRequest) {
    return class ProxyXMLHttpRequest extends BaseXHR {
        private static _middlewares: XHRMiddleware[] = [];
        private _isMocked = false;
        private _requestMethod = 'GET';
        private _requestUrl = '';
        private _requestHeaders = new Headers();
        private _requestBody: Document | XMLHttpRequestBodyInit | null | undefined = null;

        static use(middleware: XHRMiddleware) {
            this._middlewares.push(middleware);
        }

        static clearMiddlewares() {
            this._middlewares = [];
        }

        open(method: string, url: string | URL, async = true, username?: string | null, password?: string | null): void {
            this._requestMethod = method;
            this._requestUrl = url.toString();
            this._requestHeaders = new Headers();
            this._isMocked = false;
            super.open(method, url.toString(), async, username ?? undefined, password ?? undefined);
        }

        setRequestHeader(name: string, value: string): void {
            this._requestHeaders.append(name, value);
            if (!this._isMocked) super.setRequestHeader(name, value);
        }

        send(body?: Document | XMLHttpRequestBodyInit | null): void {
            this._requestBody = body;
            this._tryMiddlewares()
                .then((handled) => {
                    if (!handled) super.send(body === undefined ? null : body);
                })
                .catch(() => super.send(body === undefined ? null : body));
        }

        private async _tryMiddlewares(): Promise<boolean> {
            let request: Request;
            try {
                const reqInit: RequestInit = {
                    method: this._requestMethod,
                    headers: this._requestHeaders,
                    body: this._requestBody as BodyInit,
                    mode: 'cors',
                };
                if (this.withCredentials) reqInit.credentials = 'include';
                request = new Request(this._requestUrl, reqInit);
            } catch {
                return false;
            }
            for (const mw of ProxyXMLHttpRequest._middlewares) {
                const response = await mw(request.clone());
                if (response) {
                    this._isMocked = true;
                    await this._handleMockResponse(response);
                    return true;
                }
            }
            return false;
        }

        private async _handleMockResponse(response: Response) {
            this.dispatchEvent(new ProgressEvent('loadstart'));
            Object.defineProperty(this, 'readyState', { value: 2, writable: false, configurable: true });
            this.dispatchEvent(new Event('readystatechange'));
            Object.defineProperty(this, 'readyState', { value: 3, writable: false, configurable: true });
            this.dispatchEvent(new Event('readystatechange'));
            try {
                let responseData: any;
                if (this.responseType === 'json') responseData = await response.json();
                else if (this.responseType === 'arraybuffer') responseData = await response.arrayBuffer();
                else if (this.responseType === 'blob') responseData = await response.blob();
                else if (this.responseType === 'document') {
                    responseData = new DOMParser().parseFromString(await response.text(), 'text/xml');
                } else responseData = await response.text();

                Object.defineProperty(this, 'status', { value: response.status, writable: false, configurable: true });
                Object.defineProperty(this, 'statusText', { value: response.statusText, writable: false, configurable: true });
                Object.defineProperty(this, 'response', { value: responseData, writable: false, configurable: true });
                Object.defineProperty(this, 'responseText', {
                    value: typeof responseData === 'string' ? responseData : JSON.stringify(responseData),
                    writable: false,
                    configurable: true,
                });
                Object.defineProperty(this, 'responseURL', { value: response.url, writable: false, configurable: true });
                this.dispatchEvent(new ProgressEvent('progress', { lengthComputable: true, loaded: 100, total: 100 }));
                Object.defineProperty(this, 'readyState', { value: 4, writable: false, configurable: true });
                this.dispatchEvent(new Event('readystatechange'));
                this.dispatchEvent(new ProgressEvent('load'));
                this.dispatchEvent(new ProgressEvent('loadend'));
            } catch {
                Object.defineProperty(this, 'readyState', { value: 4, writable: false, configurable: true });
                this.dispatchEvent(new Event('readystatechange'));
                this.dispatchEvent(new ProgressEvent('error'));
                this.dispatchEvent(new ProgressEvent('loadend'));
            }
        }
    };
}
