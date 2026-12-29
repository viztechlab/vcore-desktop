'use client';

// ONLYOFFICE DocsAPI editor host - creates the editor iframe, patches its
// window (fetch/XHR/Worker/io) so it talks to the in-browser EditorServer.
// Ported from ZIZIYI office-website app/editor/page.tsx (AGPL-3.0).

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createXHRProxy } from './xhr-proxy';
import { createFetchProxy } from './fetch-proxy';
import { EditorServer, getDocumentType } from './editor-server';
import { MockSocket, io } from './mock-socket';
import { ensurePreloadIframe, ensureApiScript } from './load-scripts';
import { BUILD_VERSION, BUILD_NUMBER } from './assets';
import type { DocEditor } from './types';
const useAppTheme = () => ({ isDark: location.hash === '#dark' });

// Mime type for a file name (best-effort; octet-stream fallback).
function mimeFor(name: string): string {
    const ext = name.split('.').pop()?.toLowerCase();
    switch (ext) {
        case 'pdf':
            return 'application/pdf';
        case 'xlsx':
        case 'xls':
        case 'xlsm':
        case 'csv':
            return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        case 'docx':
        case 'doc':
            return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
        case 'pptx':
        case 'ppt':
            return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
        default:
            return 'application/octet-stream';
    }
}

// Trigger a client-side download from raw bytes (ZIZIYI Save behavior).
function triggerDownload(buffer: Uint8Array, name: string) {
    const blob = new Blob([buffer as unknown as BlobPart], { type: mimeFor(name) });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
}

export interface OnlyOfficeEditorHandle {
    save: () => Promise<void>;
    downloadAs: (format: string) => void;
}

export interface OnlyOfficeEditorProps {
    file: File;
    title: string;
    editable: boolean;
    onSaveBytes: (data: { buffer: Uint8Array; title: string; fileType: string }) => Promise<void> | void;
    onDirtyChange?: (dirty: boolean) => void;
}

export const OnlyOfficeEditor = React.forwardRef<OnlyOfficeEditorHandle, OnlyOfficeEditorProps>(
    function OnlyOfficeEditor({ file, title, editable, onSaveBytes, onDirtyChange }, ref) {
        const placeholderRef = useRef<HTMLDivElement>(null);
        const serverRef = useRef<EditorServer | null>(null);
        const editorRef = useRef<DocEditor | null>(null);
        const [error, setError] = useState<string | null>(null);
        const { isDark } = useAppTheme();

        const setDirty = useCallback((dirty: boolean) => onDirtyChange?.(dirty), [onDirtyChange]);
        const readyRef = useRef(false);
        // Latest downloadAs accessible from the editor events closure (which is
        // created once on mount but needs the current file name/ref).
        const downloadAsRef = useRef<(format: string) => void>(() => {});

        useEffect(() => {
            const placeholder = placeholderRef.current;
            if (!placeholder) return;
            let disposed = false;
            let editor: DocEditor | null = null;
            const server = new EditorServer();
            serverRef.current = server;

            // Mirror ZIZIYI: register global MockSocket listeners BEFORE creating the editor.
            // The iframe's `io()` will emit 'connect' on the static emitter.
            MockSocket.on('connect', server.handleConnect);
            MockSocket.on('disconnect', server.handleDisconnect);

            const onAppReady = () => {
                const iframe = document.querySelector<HTMLIFrameElement>('iframe[name="frameEditor"]');
                const win = iframe?.contentWindow as
                    | (typeof window & {
                          io?: unknown;
                          Worker: typeof Worker;
                          XMLHttpRequest: typeof XMLHttpRequest;
                          fetch: typeof fetch;
                      })
                    | null;
                const iframeDoc = iframe?.contentDocument;
                if (!iframeDoc || !win) {
                    setError('Editor iframe failed to load.');
                    return;
                }
                // altab-guard: SDK 9.3.1 has Alt-key handlers in doc/slide/sheet that read undefined .length
                // when coauth saveChanges hasn't initialized. Guard all editors, not just spreadsheeteditor.
                try {
                    const _oldOnError = win.onerror;
                    win.onerror = function(
                        msg: string | Event,
                        src?: string,
                        line?: number,
                        col?: number,
                        err?: Error,
                    ) {
                        const s = String(msg ?? '') + String(err ?? '');
                        // Match the same shape that surfaces as "changesError" via clientLog -> MockSocket
                        if (
                            s.includes("reading 'length'") ||
                            s.includes('reading "length"') ||
                            s.includes("Cannot read properties of undefined")
                        ) {
                            // Only suppress when it comes from office app.js (not app code)
                            const fromOffice =
                                String(src ?? '').includes('/office/') ||
                                s.includes('app.js:') ||
                                s.includes('changesError');
                            if (fromOffice) {
                                // Include the stack so we can find the real crash site (message-only hid it)
                                const stack = (err as Error | undefined)?.stack
                                    ? '\nSTACK:\n' + (err as Error).stack
                                    : '';
                                console.warn('[OfficeEditor] suppressed Alt-key SDK bug (all editors)', s.slice(0, 400) + stack.slice(0, 2000));
                                return true;
                            }
                        }
                        if (typeof _oldOnError === 'function')
                            return (_oldOnError as unknown as typeof win.onerror)?.call(
                                win as unknown as Window & typeof globalThis,
                                msg,
                                src,
                                line,
                                col,
                                err,
                            ) as boolean;
                        return false;
                    } as unknown as OnErrorEventHandler;
                    win.addEventListener(
                        'error',
                        (e: ErrorEvent) => {
                            const s = String(e.message ?? '') + String((e.error as Error | undefined)?.message ?? '');
                            if (
                                s.includes("reading 'length'") ||
                                s.includes('reading "length"') ||
                                s.includes("Cannot read properties of undefined")
                            ) {
                                // Log the stack so the load crash site is visible in the dev server console
                                const stack = (e.error as Error | undefined)?.stack;
                                if (stack && !String(stack).includes('suppressed')) {
                                    console.warn('[OfficeEditor] suppressed Alt-key SDK error-event (all editors)', s.slice(0, 400), '\nSTACK:\n' + stack.slice(0, 2000));
                                }
                                e.preventDefault();
                                e.stopImmediatePropagation();
                            }
                        },
                        true,
                    );
                    // Capture unhandled promise rejections from the same throw path (sdk uses promises internally)
                    win.addEventListener(
                        'unhandledrejection',
                        (e: PromiseRejectionEvent) => {
                            const s = String((e.reason as Error | undefined)?.message ?? e.reason ?? '');
                            if (
                                s.includes("reading 'length'") ||
                                s.includes('Cannot read properties of undefined') ||
                                s.includes('changesError')
                            ) {
                                const stack = (e.reason as Error | undefined)?.stack;
                                console.warn('[OfficeEditor] suppressed Alt-key rejection', s.slice(0, 400), stack ? '\nSTACK:\n' + stack.slice(0, 2000) : '');
                                e.preventDefault();
                            }
                        },
                        true,
                    );
                } catch {}
                const xhr = createXHRProxy(win.XMLHttpRequest);
                const fetchProxy = createFetchProxy(win);
                const _Worker = win.Worker;
                xhr.use((request: Request) => server.handleRequest(request));
                fetchProxy.use((request: Request) => server.handleRequest(request));
                try {
                    const kb = (e: KeyboardEvent) => {
                        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                            e.preventDefault();
                            e.stopImmediatePropagation();
                            if (typeof e.stopPropagation === 'function') e.stopPropagation();
                            // PDF is read-only — suppress Ctrl+S entirely
                            if (String(file.name).toLowerCase().endsWith('.pdf')) return;
                            window.dispatchEvent(new CustomEvent('office-ctrl-s', { detail: { fileName: file.name } }));
                        }
                    };
                    win.addEventListener('keydown', kb as unknown as EventListener, true);
                } catch { /* ignore */ }
                Object.assign(win, {
                    io,
                    XMLHttpRequest: xhr,
                    fetch: fetchProxy,
                    Worker: function (url: string | URL, options?: WorkerOptions) {
                        const u = new URL(String(url), location.origin);
                        return new _Worker(u.href, options);
                    },
                });
            };

            const createEditor = () => {
                const doc = server.getDocument();
                const documentType = getDocumentType(doc.fileType);
                const api = (window as unknown as { DocsAPI?: { DocEditor: (new (id: string, cfg: unknown) => DocEditor) & { version?: () => string }; version?: () => string } }).DocsAPI;
                if (!api?.DocEditor) throw new Error('ONLYOFFICE DocsAPI not loaded.');
                // Version handshake: onServerVersion compares the About-menu
                // version baked into app.js (txtVersionNum, e.g. "9.3.1.10" -
                // the 9.4.0 .deb still ships 9.3.1 web-apps) against the
                // buildVersion we send via auth/license. Send the APP's real
                // version (from DocsAPI) so they match and no "Editor updated"
                // modal appears. Do NOT send BUILD_VERSION (9.4.0) - it
                // mismatches app.js and triggers the modal on every open.
                try {
                    const v = (api.DocEditor as unknown as { version?: () => string }).version?.() ?? api.version?.();
                    if (v) server.setClient({ buildVersion: String(v), buildNumber: BUILD_NUMBER });
                    else server.setClient({ buildVersion: BUILD_VERSION, buildNumber: BUILD_NUMBER });
                } catch {
                    server.setClient({ buildVersion: BUILD_VERSION, buildNumber: BUILD_NUMBER });
                }
                editor = new api.DocEditor('placeholder', {
                    document: {
                        fileType: doc.fileType,
                        key: doc.key,
                        title: doc.title,
                        url: doc.url,
                        permissions: {
                            edit: editable && doc.fileType !== 'pdf',
                            chat: false,
                            rename: false,
                            protect: false,
                            review: false,
                            print: false,
                            // Allows the File menu > Download As to POST /downloadas
                            // (SDK: appOptions.canDownload = permissions.download !== false).
                            download: true,
                        },
                    },
                    documentType,
                    editorConfig: {
                        lang: 'en',
                        coEditing: { mode: 'fast', change: false },
                        user: { ...server.getUser() },
                        customization: {
                            uiTheme: isDark ? 'theme-dark' : 'theme-classic-light',
                            features: { spellcheck: { change: false } },
                            logo: { image: '', imageDark: '' },
                        },
                    },
                    events: {
                        onAppReady: (...a: unknown[]) => {
                            try {
                                readyRef.current = true;
                            } catch {}
                            return (onAppReady as (...a: unknown[]) => unknown)(...a);
                        },
                        onDocumentReady: () => {
                            try {
                                readyRef.current = true;
                            } catch {}
                        },
                        onDocumentStateChange: (e: { data: boolean }) => setDirty(e.data),
                        onError: (e: unknown) => {
                            const msg = (e as { data?: { msg?: string } })?.data?.msg ?? String(e);
                            const serialized = (() => {
                                try {
                                    return JSON.stringify(e);
                                } catch {
                                    return '';
                                }
                            })();
                            const blob = msg + ' ' + serialized;
                            // Alt-key focus bug surfaces as changesError reading 'length' across doc/slide/sheet — suppress spam
                            if (
                                blob.includes("reading 'length'") ||
                                blob.includes('reading "length"') ||
                                blob.includes('changesError') ||
                                blob.includes("Cannot read properties of undefined")
                            ) {
                                console.warn('[OfficeEditor] suppressed Alt-key changesError (all editors)', e);
                                return;
                            }
                            console.error('[OfficeEditor] error:', e);
                            if (String(msg).includes('-82') || serialized.includes('-82')) {
                                setError('Failed to open file (error -82). The converter may still be initializing — try reopening the file.');
                            }
                        },
                        // Internal Save button (asc_Save in the editor's own toolbar):
                        // the SDK serializes the doc and, because canSaveDocumentToBinary
                        // is on (this handler is registered), drives it through the same
                        // /downloadas POST the panel Save/Download use. EditorServer
                        // intercepts that POST and, when no React waiter is attached,
                        // converts Editor.bin -> original format (with pivot preservation)
                        // and triggers the browser download itself. So the payload arriving
                        // here is redundant: downloading it too produced a duplicate file
                        // (and a raw/Editor.bin payload mislabeled as .xlsx, which opens as
                        // plain text with the pivot missing). Keep the handler registered
                        // so canSaveDocumentToBinary stays true (enables the Save button +
                        // the /downloadas flow) but do NOT trigger a second download.
                        // NOTE: never clear dirty here — this also fires on the
                        // editor's periodic autosave, which persists NOTHING to our
                        // database. Dirty is owned by the host panel (cleared on real
                        // save / file reload only).
                        onSaveDocument: (e?: unknown) => {
                            const ev = (e ?? {}) as { data?: unknown };
                            const hasPayload =
                                ev.data instanceof ArrayBuffer ||
                                ev.data instanceof Uint8Array ||
                                (!!ev.data &&
                                    typeof ev.data === 'object' &&
                                    (((ev.data as { buffer?: unknown }).buffer instanceof ArrayBuffer) ||
                                        ((ev.data as { buffer?: unknown }).buffer instanceof Uint8Array) ||
                                        ((ev.data as { data?: unknown }).data instanceof ArrayBuffer) ||
                                        ((ev.data as { data?: unknown }).data instanceof Uint8Array)));
                            console.debug(
                                '[OfficeEditor] onSaveDocument received (ignored - /downloadas owns internal save)',
                                file.name,
                                hasPayload
                                    ? 'payload=' +
                                          ((ev.data as { byteLength?: number })?.byteLength ??
                                              (ev.data as { buffer?: { byteLength?: number } })?.buffer?.byteLength ??
                                              '?')
                                    : 'no payload',
                            );
                        },
                        // Same as onSaveDocument above: the editor's own save flow
                        // (including periodic autosave) persists nothing to our
                        // database, so it must not clear the host's dirty flag.
                        onSave: () => { /* dirty owned by host panel */ },
                    },
                    type: 'desktop',
                    width: '100%',
                    height: '100%',
                });
                editorRef.current = editor;
                return editor;
            };

            const init = async () => {
                try {
                    ensurePreloadIframe();
                    await server.open(file, { fileName: title });
                    await ensureApiScript();
                    if (disposed) return;
                    createEditor();
                } catch (err) {
                    if (!disposed) {
                        console.error('[OfficeEditor] init failed:', err);
                        setError(err instanceof Error ? err.message : String(err));
                    }
                }
            };

            void init();

            return () => {
                disposed = true;
                editorRef.current = null;
                MockSocket.off('connect', server.handleConnect);
                MockSocket.off('disconnect', server.handleDisconnect);
                try {
                    editor?.destroyEditor?.();
                } catch {
                    /* ignore */
                }
                server.destroy();
                serverRef.current = null;
            };
            // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [file, title, editable]);

        useEffect(() => {
            const editor = editorRef.current;
            if (!editor) return;
            try {
                editor.serviceCommand('uitheme:changed', {
                    theme: isDark ? 'theme-dark' : 'theme-classic-light',
                });
            } catch {
                /* ignore */
            }
        }, [isDark]);

        const readyRefInner = readyRef;
        const save = useCallback(async () => {
            const server = serverRef.current;
            const ed2 = editorRef.current;
            if (!server || !ed2) throw new Error('Editor is not ready.');
            const ext = file.name.split('.').pop() || 'docx';
            const p = server.waitForSave(30000);
            try {
                // SDK onDownloadAs(t) requires t to be a format string
                // (Asc.c_oAscFileType[t.toUpperCase()]); an object makes it bail
                // out and never POST /downloadas, so waitForSave would time out.
                (ed2 as unknown as { downloadAs: (o: unknown) => void }).downloadAs(ext);
            } catch (e) {
                server.rejectPendingSaves(e instanceof Error ? e : new Error(String(e)));
                throw e;
            }
            // readyRef is informational — waitForSave timeout (30s) will surface if SDK never POSTs /downloadas
            void readyRefInner.current;
            const result = await p;
            await onSaveBytes(result);
        }, [file, onSaveBytes]);

        const downloadAs = useCallback(
            (format: string) => {
                const ed2 = editorRef.current;
                const server = serverRef.current;
                if (!ed2) return;
                if (server) {
                    const p = server.waitForSave(30000);
                    try {
                        // Format string (e.g. "xlsx"), NOT an object - see save().
                        (ed2 as unknown as { downloadAs: (o: unknown) => void }).downloadAs(format);
                    } catch (e) {
                        server.rejectPendingSaves(e instanceof Error ? e : new Error(String(e)));
                        console.error('[OfficeEditor] downloadAs threw', e);
                        return;
                    }
                    p.then((r) => {
                        const dlName =
                            r.title && r.title.includes('.') ? r.title : file.name.replace(/\.[^.]+$/, '.' + format);
                        triggerDownload(r.buffer, dlName);
                    }).catch((e) => console.error('[OfficeEditor] downloadAs wait failed', e));
                    return;
                }
                (ed2 as unknown as { downloadAs: (o: unknown) => void }).downloadAs(format);
            },
            [file],
        );

        downloadAsRef.current = downloadAs;

        // Workspace Save for Ctrl+S inside iframe is handled by the outer
        // OnlyOfficeViewer (has the toast). No local listener here — the viewer
        // listens on window and calls handleSave() so toast.success shows.

        React.useImperativeHandle(ref, () => ({ save, downloadAs }), [save, downloadAs]);

        return (
            <div className="relative flex-1 min-h-0 overflow-hidden bg-[var(--surface-muted)]">
                <div id="placeholder" ref={placeholderRef} className="absolute inset-0" style={{ display: error ? 'none' : 'block' }} />
                {error && (
                    <div className="absolute inset-0 flex items-center justify-center p-6 text-center">
                        <div className="text-[13px] text-[var(--text-muted)] break-all">{error}</div>
                    </div>
                )}
                <style>{`
                    #placeholder iframe[name="frameEditor"] { width: 100%; height: 100%; border: 0; }
                    #placeholder { height: 100%; }
                `}</style>
            </div>
        );
    },
);
