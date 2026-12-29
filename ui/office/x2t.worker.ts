// X2T converter Web Worker. Loads the Emscripten x2t module and runs
// document conversion off the main thread. Ported from ZIZIYI
// office-website utils/editor/x2t.worker.ts (AGPL-3.0).
//
// The x2t assets are served from /office/x2t/ (plain on disk, gzip via
// Next - see apps/web/next.config.ts).
/// <reference lib="webworker" />

import { AvsFileType, type X2tConvertParams, type X2tConvertResult } from './types';

/* eslint-disable no-restricted-globals */

const BASE_URL = self.location.origin + '/office/x2t/';

const selfAny = self as unknown as {
    Module?: any;
    onmessage: ((event: MessageEvent) => void) | null;
    location: Location;
    postMessage: (message: any, options?: { transfer?: Transferable[] }) => void;
    importScripts: (...urls: string[]) => void;
    __filename?: string;
};

let x2t: any = null;
let initPromise: Promise<void> | null = null;

async function initX2t(): Promise<void> {
    if (x2t) return;
    const scriptUrl = BASE_URL + 'x2t.js';
    // Emscripten locates the .wasm relative to __filename.
    selfAny.__filename = BASE_URL;
    selfAny.importScripts(scriptUrl);
    x2t = selfAny.Module;
    await new Promise<void>((resolve) => {
        x2t.onRuntimeInitialized = () => resolve();
    });
    try {
        x2t.FS.mkdir('/working');
        x2t.FS.mkdir('/working/media');
        x2t.FS.mkdir('/working/fonts');
        x2t.FS.mkdir('/working/themes');
    } catch {
        // dirs may already exist
    }
    console.log('[x2t.worker] initialized');
}

async function ensureInit(): Promise<void> {
    if (!initPromise) initPromise = initX2t();
    return initPromise;
}

ensureInit().catch((err) => console.error('[x2t.worker] init failed:', err));

function cleanMedia() {
    try {
        const files = x2t.FS.readdir('/working/media/');
        for (const f of files) {
            if (f !== '.' && f !== '..') x2t.FS.unlink('/working/media/' + f);
        }
    } catch {
        /* ignore */
    }
}

function cleanupFiles(files: string[]) {
    for (const f of files) {
        try {
            x2t.FS.unlink(f);
        } catch {
            /* ignore */
        }
    }
    cleanMedia();
}

function readMedia(): { [key: string]: Uint8Array<ArrayBuffer> } {
    const media: { [key: string]: Uint8Array<ArrayBuffer> } = {};
    try {
        const files = x2t.FS.readdir('/working/media/');
        for (const f of files) {
            if (f !== '.' && f !== '..') {
                media[f] = x2t.FS.readFile('/working/media/' + f, { encoding: 'binary' });
            }
        }
    } catch {
        /* ignore */
    }
    return media;
}

const xmlPath = '/working/params.xml';

function writeInputs(params: X2tConvertParams & { fileFrom: string; fileTo: string }) {
    const { fileFrom, fileTo, formatFrom, formatTo, data, media } = params;
    const entries: [string, string | number | boolean][] = [
        ['m_sFileFrom', fileFrom],
        ['m_sThemeDir', '/working/themes'],
        ['m_sFileTo', fileTo],
        ['m_bIsPDFA', formatTo === AvsFileType.AVS_FILE_CROSSPLATFORM_PDFA],
        ['m_bIsNoBase64', false],
        ['m_sFontDir', '/working/fonts/'],
    ];
    if (formatFrom) entries.push(['m_nFormatFrom', formatFrom]);
    if (formatTo) entries.push(['m_nFormatTo', formatTo]);
    const content = entries
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .reduce((a, [k, v]) => a + `<${k}>${v}</${k}>\n`, '');
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<TaskQueueDataConvert
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xmlns:xsd="http://www.w3.org/2001/XMLSchema"
>
${content}
</TaskQueueDataConvert>`;
    x2t.FS.writeFile(xmlPath, xml);
    if (data) x2t.FS.writeFile(fileFrom, new Uint8Array(data));
    if (media) {
        cleanMedia();
        for (const [key, value] of Object.entries(media)) {
            try {
                x2t.FS.writeFile('/working/' + key, value);
            } catch (err) {
                console.error('[x2t.worker] media write:', key, err);
            }
        }
    }
}

async function convert(params: X2tConvertParams): Promise<X2tConvertResult> {
    const fromPath = '/working/' + params.fileFrom;
    const toPath = '/working/' + params.fileTo;
    const files = [fromPath, toPath, xmlPath];
    writeInputs({ ...params, fileFrom: fromPath, fileTo: toPath });

    // Legacy .doc needs a two-step conversion via .docx.
    if (
        params.fileFrom.endsWith('.doc') ||
        params.formatFrom === AvsFileType.AVS_FILE_DOCUMENT_DOC
    ) {
        const viaPath = fromPath + '.docx';
        writeInputs({ ...params, fileFrom: fromPath, fileTo: viaPath, data: undefined as never });
        x2t.ccall('main1', ['number'], ['string'], [xmlPath]);
        writeInputs({ ...params, fileFrom: viaPath, fileTo: toPath, data: undefined as never });
        files.push(viaPath);
    }

    try {
        const pathInfo = x2t.FS.analyzePath(toPath);
        if (pathInfo.exists) x2t.FS.unlink(toPath);
    } catch {
        /* ignore */
    }

    try {
        x2t.ccall('main1', ['number'], ['string'], [xmlPath]);
    } catch (e) {
        console.error('[x2t.worker] ccall:', e);
    }

    let output: Uint8Array<ArrayBuffer> | null = null;
    try {
        output = x2t.FS.readFile(toPath);
    } catch (e) {
        console.error('[x2t.worker] read output:', e);
    }
    const outputMedia = readMedia();
    setTimeout(() => cleanupFiles(files));
    return { output, media: outputMedia };
}

interface WorkerMessage {
    id?: number;
    type: string;
    payload?: any;
}

selfAny.onmessage = async (event: MessageEvent<WorkerMessage>) => {
    const { id, type, payload } = event.data;
    try {
        switch (type) {
            case 'convert': {
                await ensureInit();
                const result = await convert(payload as X2tConvertParams);
                const transferables: Transferable[] = [];
                if (result.output) transferables.push(result.output.buffer);
                Object.values(result.media).forEach((m) => transferables.push(m.buffer));
                selfAny.postMessage({ id, type: 'convert:done', payload: result }, { transfer: transferables });
                break;
            }
            default:
                selfAny.postMessage({ id, type: 'error', error: `Unknown message type: ${type}` });
        }
    } catch (error) {
        selfAny.postMessage({
            id,
            type: 'error',
            error: error instanceof Error ? error.message : String(error),
        });
    }
};

selfAny.postMessage({ type: 'ready' });
