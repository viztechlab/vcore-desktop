// X2T WASM converter proxy - delegates heavy document conversion to a Web
// Worker so the UI thread stays responsive. Ported from ZIZIYI
// office-website utils/editor/x2t.ts (AGPL-3.0).

import type { X2tConvertParams, X2tConvertResult } from './types';

interface WorkerResponse {
    id: number;
    type: string;
    payload?: any;
    error?: string;
}

interface PendingMessage {
    resolve: (value: any) => void;
    reject: (error: Error) => void;
}

class X2tConverter {
    private worker: Worker | null = null;
    private initPromise: Promise<void> | null = null;
    private messageId = 0;
    private pending = new Map<number, PendingMessage>();

    private init(): Promise<void> {
        if (this.initPromise) return this.initPromise;
        this.initPromise = new Promise<void>((resolve, reject) => {
            try {
                this.worker = new Worker('/converter.js');
                this.worker.onmessage = this.handleMessage;
                this.worker.onerror = (e) => this.handleError(e);
                resolve();
            } catch (err) {
                this.initPromise = null;
                reject(err);
            }
        });
        return this.initPromise;
    }

    private handleMessage = (event: MessageEvent<WorkerResponse>) => {
        const { id, type, payload, error } = event.data;
        if (type === 'ready') return;
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        if (type === 'error') pending.reject(new Error(error || 'Unknown worker error'));
        else pending.resolve(payload);
    };

    private handleError = (error: ErrorEvent) => {
        console.error('[X2tConverter] worker error:', error);
        for (const [id, pending] of this.pending) {
            pending.reject(new Error(`Worker error: ${error.message}`));
            this.pending.delete(id);
        }
    };

    private sendMessage<T>(type: string, payload?: any): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            if (!this.worker) {
                reject(new Error('Worker not initialized'));
                return;
            }
            const id = ++this.messageId;
            this.pending.set(id, { resolve, reject });
            if (type === 'convert' && payload?.data instanceof ArrayBuffer) {
                this.worker.postMessage({ id, type, payload }, [payload.data]);
            } else {
                this.worker.postMessage({ id, type, payload });
            }
        });
    }

    async convert(params: X2tConvertParams): Promise<X2tConvertResult> {
        await this.init();
        const cloneMap = (map?: { [key: string]: Uint8Array }) =>
            map
                ? Object.fromEntries(Object.entries(map).map(([k, v]) => [k, v.slice(0)]))
                : undefined;
        // Clone because the ArrayBuffer is transferred (zero-copy) to the worker.
        const dataClone = params.data.slice(0);
        const payload: X2tConvertParams = {
            ...params,
            data: dataClone,
            media: cloneMap(params.media),
            fonts: cloneMap(params.fonts),
            themes: cloneMap(params.themes),
        };
        return this.sendMessage<X2tConvertResult>('convert', payload);
    }
}

// Singleton shared across tabs - the WASM runtime is heavy to re-initialize.
export const converter = new X2tConverter();
