// Mock Socket.IO client - in-memory event emitter satisfying ONLYOFFICE sdkjs.
// Ported from ZIZIYI baotlake/office-website utils/editor/socket.ts (AGPL-3.0)
// with `eventemitter3` replaced by a tiny Emitter to avoid extra dep.

type Callback = (...args: any[]) => void;

class Emitter {
    private listeners = new Map<string, Callback[]>();
    on(event: string, listener: Callback) {
        const list = this.listeners.get(event) ?? [];
        list.push(listener);
        this.listeners.set(event, list);
    }
    off(event: string, listener?: Callback) {
        if (!listener) { this.listeners.delete(event); return; }
        const list = this.listeners.get(event);
        if (!list) return;
        const idx = list.indexOf(listener);
        if (idx !== -1) list.splice(idx, 1);
        if (list.length === 0) this.listeners.delete(event);
    }
    once(event: string, listener: Callback) {
        const wrapper: Callback = (...args: any[]) => {
            this.off(event, wrapper);
            listener(...args);
        };
        this.on(event, wrapper);
    }
    emit(event: string, ...args: any[]) {
        const list = this.listeners.get(event);
        if (!list) return;
        for (const l of [...list]) {
            try {
                const res: unknown = l(...args);
                if (res instanceof Promise) {
                    (res as Promise<unknown>).catch((e: unknown) => {
                        let preview = '';
                        try {
                            preview = JSON.stringify(args)?.slice(0, 800) ?? String(args).slice(0, 800);
                        } catch {
                            preview = String(args).slice(0, 800);
                        }
                        console.error(
                            `[MockSocket] async listener error on "${event}"`,
                            e instanceof Error ? (e.stack ?? e.message) : String(e),
                            'args:',
                            preview,
                            e,
                        );
                    });
                }
            } catch (err: unknown) {
                let preview = '';
                try {
                    preview = JSON.stringify(args)?.slice(0, 800) ?? String(args).slice(0, 800);
                } catch {
                    preview = String(args).slice(0, 800);
                }
                console.error(
                    `[MockSocket] listener error on "${event}"`,
                    err instanceof Error ? (err.stack ?? err.message) : String(err),
                    'args:',
                    preview,
                    err,
                );
            }
        }
    }
    removeAll(event?: string) {
        if (event) this.listeners.delete(event);
        else this.listeners.clear();
    }
}

export interface MockSocketOptions { debug?: boolean; }

export class MockSocket {
    private static _staticEmitter = new Emitter();
    static on(event: string, listener: Callback) { MockSocket._staticEmitter.on(event, listener); }
    static off(event: string, listener?: Callback) { MockSocket._staticEmitter.off(event, listener); }
    static once(event: string, listener: Callback) { MockSocket._staticEmitter.once(event, listener); }

    public active = true;
    public connected = false;
    public disconnected = true;
    public recovered = false;
    public id = '';

    // Compat surface sdkjs touches as `socket.io.*` (prevents "reading 'on'" crash at sdk-all-min.js:277)
    public io = {
        setOpenToken: () => {},
        setSessionToken: () => {},
        on: () => {},
        reconnectionAttempts: () => {},
        reconnectionDelay: () => {},
        reconnectionDelayMax: () => {},
        timeout: () => {},
        transports: () => {},
        upgrade: () => {},
        upgradeTransport: () => {},
        upgradeTimeout: () => {},
    };

    private readonly _debug: boolean;
    private readonly _clientEmitter = new Emitter();
    private readonly _serverEmitter = new Emitter();

    public server = {
        on: (event: string, listener: Callback) => this._serverEmitter.on(event, listener),
        off: (event: string, listener?: Callback) => this._serverEmitter.off(event, listener),
        emit: (event: string, ...args: any[]) => { setTimeout(() => this._clientEmitter.emit(event, ...args), 0); },
    };

    constructor(options: MockSocketOptions = {}) {
        this._debug = options.debug ?? (typeof process !== 'undefined' && (process as any).env?.NODE_ENV === 'development');
        this.connect();
    }

    private _log(...args: any[]) { if (this._debug) console.log('[MockSocket]', ...args); }
    private _trigger(event: string, ...args: any[]) { this._log(`trigger ${event}`, ...args); this._clientEmitter.emit(event, ...args); return this; }

    open() { return this.connect(); }
    compress() {}

    connect() {
        this.connected = true;
        this.disconnected = false;
        this.id = Math.random().toString(36).substring(2, 15);
        setTimeout(() => {
            this._trigger('connect');
            MockSocket._staticEmitter.emit('connect', { socket: this });
        }, 0);
        return this;
    }

    disconnect() {
        this.connected = false;
        this.disconnected = true;
        this._trigger('disconnect');
        MockSocket._staticEmitter.emit('disconnect', { socket: this });
        return this;
    }
    close(): this { return this.disconnect(); }

    on(event: string, listener: Callback) { this._clientEmitter.on(event, listener); return this; }
    once(event: string, listener: Callback) { this._clientEmitter.once(event, listener); return this; }
    off(event: string, listener?: Callback) { this._clientEmitter.off(event, listener); return this; }
    removeAllListeners(event?: string): this { this._clientEmitter.removeAll(event); return this; }

    send(...args: any[]): this { if (!this.connected) return this; this.emit('message', ...args); return this; }

    emit(event: string, ...args: any[]): this {
        if (!this.connected) return this;
        this._log(`emit: ${event}`, ...args);
        setTimeout(() => this._serverEmitter.emit(event, ...args), 0);
        return this;
    }
}

export function io(url?: string, options?: MockSocketOptions): MockSocket {
    // url is ignored - mirrors socket.io-client `io(url, opts)` signature; ZIZIYI calls `io()` with no args.
    void url;
    return new MockSocket(options);
}
export default io;
export type SocketIOStatic = typeof io;
