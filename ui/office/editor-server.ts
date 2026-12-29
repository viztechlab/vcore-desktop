// EditorServer - in-browser emulation of the ONLYOFFICE Document Server
// backend. The editor iframe talks to it through the fetch/XHR proxies and
// the mock socket. Ported from ZIZIYI office-website utils/editor/server.ts
// (AGPL-3.0), adapted for the VCORE preview panel:
//
//   - save flow: /downloadas/{key} accumulates parts, converts back to the
//     original format via x2t, and resolves a save promise instead of
//     triggering a browser download (the viewer uploads the bytes to the
//     FileManager API).
//   - one server instance per viewer mount; socket listeners are scoped to
//     the instance (no global static emitters).

import { converter } from './x2t';
import { BUILD_NUMBER, BUILD_VERSION } from './assets';
import { MockSocket, io } from './mock-socket';
import { AscSaveTypes, DocumentType, type Participant, type ServerOptions, type User } from './types';
import JSZip from 'jszip';

// Mime type best-effort for a file name (octet-stream fallback).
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

// Browser download from raw bytes. The mock server runs on the main thread,
// so this can create an <a download> and click it (mirrors the SDK's own
// onDownloadUrl -> Gateway.downloadAs path, which we can't reach because the
// internal File > Download As menu doesn't set isFromFileDownloadAs).
function triggerBrowserDownload(buffer: Uint8Array, name: string) {
    try {
        const blob = new Blob([buffer as Uint8Array<ArrayBuffer>], { type: mimeFor(name) });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 3000);
        console.debug('[EditorServer] triggered browser download', name, buffer.byteLength);
    } catch (err) {
        console.error('[EditorServer] triggerBrowserDownload failed', err);
    }
}

function mergeBuffers(buffers: Uint8Array[]) {
    const totalLength = buffers.reduce((acc, buffer) => acc + buffer.length, 0);
    const mergedBuffer = new Uint8Array(totalLength);
    let offset = 0;
    for (const buffer of buffers) {
        mergedBuffer.set(buffer, offset);
        offset += buffer.length;
    }
    return mergedBuffer;
}

function randomId() {
    return Math.random().toString(36).substring(2, 9);
}

function getUrl(data: Uint8Array, type?: string) {
    const blob = new Blob([data as Uint8Array<ArrayBuffer>], {
        type: type || 'application/octet-stream',
    });
    return URL.createObjectURL(blob);
}

function getFileExt(name: string) {
    const type = name.split('.').pop() || '';
    return type.toLowerCase();
}

const docTypeMap: Record<string, DocumentType> = {
    docx: DocumentType.Word,
    doc: DocumentType.Word,
    odt: DocumentType.Word,
    rtf: DocumentType.Word,
    txt: DocumentType.Word,
    html: DocumentType.Word,
    mht: DocumentType.Word,
    epub: DocumentType.Word,
    fb2: DocumentType.Word,
    mobi: DocumentType.Word,
    docm: DocumentType.Word,
    dotx: DocumentType.Word,
    dotm: DocumentType.Word,
    pptx: DocumentType.Slide,
    ppt: DocumentType.Slide,
    odp: DocumentType.Slide,
    ppsx: DocumentType.Slide,
    pptm: DocumentType.Slide,
    ppsm: DocumentType.Slide,
    potx: DocumentType.Slide,
    potm: DocumentType.Slide,
    otp: DocumentType.Slide,
    odg: DocumentType.Slide,
    xlsx: DocumentType.Cell,
    xls: DocumentType.Cell,
    ods: DocumentType.Cell,
    csv: DocumentType.Cell,
    xlsm: DocumentType.Cell,
    xltx: DocumentType.Cell,
    xltm: DocumentType.Cell,
    xlsb: DocumentType.Cell,
    ots: DocumentType.Cell,
    vsdx: DocumentType.Draw,
    pdf: DocumentType.Pdf,
};

export function getDocumentType(ext: string): DocumentType {
    return docTypeMap[ext.toLowerCase()] || DocumentType.Word;
}

export class EditorServer {
    private id = '';
    private socket: MockSocket | null = null;
    private sessionId = 'session-id';
    private readonly user: User = { id: 'uid', name: 'Me' };
    private client = { buildVersion: BUILD_VERSION, buildNumber: BUILD_NUMBER };
    private participants: Participant[] = [];
    private syncChangesIndex = 0;
    private loadPromise: Promise<void> | null = null;

    private fileType = 'docx';
    private title = '';
    private readonly fsMap = new Map<string, Uint8Array>();
    private readonly urlsMap = new Map<string, string>();
    private downloadParts: Uint8Array[] = [];
    private saveResolvers: ((result: { buffer: Uint8Array; title: string; fileType: string }) => void)[] = [];
    // Pivot preservation: original file may contain xl/pivotTables/*.xml
    // which x2t can drop on round-trip (Editor.bin -> xlsx). We stash them
    // at open() and merge back if the converted output is missing them.
    private originalPivotEntries: Map<string, Uint8Array> | null = null;
    private originalFileBuffer: ArrayBuffer | null = null;

    private readonly options: ServerOptions;

    constructor(options: ServerOptions = {}) {
        this.options = options;
        this.send = this.send.bind(this);
        this.handleConnect = this.handleConnect.bind(this);
        this.handleMessage = this.handleMessage.bind(this);
    }

    /** Open a file from bytes (FileManager blob fetched by the viewer). */
    async open(
        file: File,
        { fileType, fileName }: { fileType?: string; fileName?: string } = {},
    ): Promise<{ id: string; documentType: DocumentType }> {
        const title = fileName || file.name;
        this.fileType = fileType || getFileExt(file.name) || 'docx';
        this.id = randomId();
        this.title = title;
        const buffer = await file.arrayBuffer();
        // Stash original for pivot Save-As merge (full file needed to overlay)
        this.originalFileBuffer = buffer.slice(0);
        // Stash pivot parts for later merge (xlsx/xlsm only) - best-effort, await so save can't race it
        if (['xlsx', 'xlsm', 'xltx', 'xltm'].includes(this.fileType)) {
            try { this.originalPivotEntries = await this.extractPivotEntries(buffer); } catch { this.originalPivotEntries = null; }
        } else {
            this.originalPivotEntries = null;
        }
        this.loadPromise = this.loadDocument(buffer, this.fileType);
        return { id: this.id, documentType: getDocumentType(this.fileType) };
    }

    private async extractPivotEntries(buffer: ArrayBuffer): Promise<Map<string, Uint8Array> | null> {
        try {
            const zip = await JSZip.loadAsync(buffer);
            const out = new Map<string, Uint8Array>();
            // Real OOXML paths: xl/pivotTables/, xl/pivotCache/ (definition +
            // records), and legacy xl/pivotCacheRecords/. NB: the common typo
            // xl/pivotCacheDefinitions/ does NOT exist in the wild - matching
            // the real xl/pivotCache/ prefix is what actually stashes the
            // corrupted pivotCacheDefinition*.xml parts.
            const pivotPrefix = /^(xl\/pivotTables\/|xl\/pivotCache\/|xl\/pivotCacheRecords\/)/;
            for (const [path, entry] of Object.entries(zip.files)) {
                if (!entry.dir && pivotPrefix.test(path)) {
                    const data = await (entry as unknown as { async: (t: string) => Promise<Uint8Array> }).async('uint8array');
                    out.set(path, data);
                }
            }
            return out.size ? out : null;
        } catch { return null; }
    }

    private async mergePivotEntries(output: Uint8Array, original: Map<string, Uint8Array>): Promise<Uint8Array> {
        try {
            const zip = await JSZip.loadAsync(output);
            const pivotPrefix = /^(xl\/pivotTables\/|xl\/pivotCache\/|xl\/pivotCacheRecords\/)/;
            const hasPivotInOutput = Object.keys(zip.files).some(
                (p) => pivotPrefix.test(p) && !(zip.files[p] as unknown as { dir?: boolean }).dir,
            );

            // The cryptpad x2t (core 9.3) preserves xl/pivotTables + xl/pivotCache
            // through the Editor.bin round-trip, so the /downloadas output is a
            // fully self-consistent workbook: edited sheets + pivot parts, with
            // workbook.xml / rels / cacheId all renumbered together by the SDK
            // export. When that is the case we MUST NOT mix the ORIGINAL file in:
            // the original uses its own rId/cacheId numbering (e.g. sheet=rId1,
            // pivot cacheId=32), and stamping the SDK-exported workbook.xml over
            // the original package while keeping the original _rels makes Excel
            // resolve the sheet relationship to the pivotCacheDefinition part and
            // open the workbook EMPTY (or discard the pivot view on repair).
            if (hasPivotInOutput) {
                // Light touch only: make sure pivot tables refresh when opened.
                let patched = false;
                for (const path of Object.keys(zip.files).filter((p) => p.startsWith('xl/pivotTables/'))) {
                    const file = zip.file(path);
                    if (!file) continue;
                    const txt = await file.async('string');
                    if (!txt.includes('refreshOnLoad')) {
                        zip.file(path, txt.replace('<pivotTableDefinition', '<pivotTableDefinition refreshOnLoad="1"'));
                        patched = true;
                    }
                }
                if (patched) {
                    console.debug('[EditorServer] x2t output already carries pivot parts - skipped original overlay, patched refreshOnLoad');
                    return await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
                }
                console.debug('[EditorServer] x2t output already carries pivot parts - returned as-is');
                return output;
            }

            // Legacy fallback (x2t build that drops pivots): re-add the original
            // pivot entries into the converted output. Safety net only - the
            // shipped cryptpad x2t preserves pivots so this normally never runs.
            let added = 0;
            let patched = false;
            for (const path of Object.keys(zip.files).filter((p) => p.startsWith('xl/pivotTables/'))) {
                const file = zip.file(path);
                if (!file) continue;
                const txt = await file.async('string');
                if (!txt.includes('refreshOnLoad')) {
                    zip.file(path, txt.replace('<pivotTableDefinition', '<pivotTableDefinition refreshOnLoad="1"'));
                    patched = true;
                }
            }
            for (const [path, data] of original) {
                if (!zip.file(path)) {
                    zip.file(path, data);
                    added++;
                }
            }
            if (added) console.debug('[EditorServer] merged', added, 'pivot entries back into xlsx (legacy x2t fallback)');
            if (patched) console.debug('[EditorServer] patched pivotTable refreshOnLoad');
            if (!added && !patched) return output;
            return await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
        } catch (e) {
            console.warn('[EditorServer] pivot merge failed, returning raw output', e);
            return output;
        }
    }

    /**
     * Repair broken xlsx relationship wiring left by the ONLYOFFICE SDK/x2t
     * export of a workbook that contains pivot tables. Known SDK defects seen
     * in the /downloadas -> Editor.bin -> xlsx round-trip (9.4.0-129 cell
     * editor):
     *   1. workbook.xml points <sheet r:id> at the pivotCache relationship and
     *      <pivotCache r:id> at the worksheet relationship (swapped), while
     *      workbook.xml.rels has them the correct way around.
     *   2. A sheet's .rels points at pivotTable2.xml even though only
     *      pivotTable1.xml exists (or vice-versa), leaving a dangling rel.
     *   3. workbook <pivotCache cacheId> disagrees with pivotTableN cacheId.
     * Excel tolerates none of these: it opens the sheet empty and discards the
     * PivotTable view on repair. This method rewrites the relationships to be
     * consistent and returns the repaired package (or the original buffer if
     * nothing needed fixing / repair is not possible).
     */
    private async repairXlsxRelationships(buffer: Uint8Array): Promise<Uint8Array> {
        try {
            const zip = await JSZip.loadAsync(buffer);
            const wbEntry = zip.file('xl/workbook.xml');
            const wbRelsEntry = zip.file('xl/_rels/workbook.xml.rels');
            if (!wbEntry || !wbRelsEntry) return buffer;
            let wb = await wbEntry.async('string');
            let wbRels = await wbRelsEntry.async('string');
            let changed = false;

            // Map existing rIds in workbook.xml.rels -> { type, target }
            const relMap = new Map<string, { kind: 'worksheet' | 'pivotCache' | 'other'; target: string }>();
            for (const m of wbRels.matchAll(/<Relationship\s+[^>]*Id="(rId\d+)"[^>]*Type="([^"]*)"[^>]*Target="([^"]*)"/g)) {
                const [, id, type, target] = m;
                const kind = type.includes('/worksheet') ? 'worksheet' : type.includes('/pivotCacheDefinition') ? 'pivotCache' : 'other';
                relMap.set(id, { kind, target });
            }

            // Which parts actually exist in the package?
            const partNames = new Set(Object.keys(zip.files).filter((p) => !(zip.files[p] as unknown as { dir?: boolean }).dir));
            const has = (p: string) => partNames.has(p);

            // --- Fix 1: workbook.xml sheet/pivotCache rIds must point at the
            // correct rel kind. Rewrite workbook.xml so <sheet r:id> matches a
            // rel whose target is a worksheet and <pivotCache r:id> matches a
            // rel whose target is a pivotCacheDefinition.
            const sheetRid = (wb.match(/<sheet\s+[^>]*r:id="(rId\d+)"/) || [])[1];
            const pivotRid = (wb.match(/<pivotCache\s+[^>]*r:id="(rId\d+)"/) || [])[1];
            if (sheetRid && relMap.get(sheetRid)?.kind !== 'worksheet') {
                const good = [...relMap.entries()].find(([, v]) => v.kind === 'worksheet');
                if (good) {
                    wb = wb.replace(new RegExp(`(<sheet\\s+[^>]*r:id=")${sheetRid}(")`), `$1${good[0]}$2`);
                    changed = true;
                }
            }
            if (pivotRid && relMap.get(pivotRid)?.kind !== 'pivotCache') {
                const good = [...relMap.entries()].find(([, v]) => v.kind === 'pivotCache');
                if (good) {
                    wb = wb.replace(new RegExp(`(<pivotCache\\s+[^>]*r:id=")${pivotRid}(")`), `$1${good[0]}$2`);
                    changed = true;
                }
            }

            // --- Fix 3: align cacheId between workbook <pivotCache cacheId> and
            // pivotTableN.xml. workbook wins (Excel reads the mapping there).
            const wbCacheId = (wb.match(/<pivotCache\s+[^>]*cacheId="(\d+)"/) || [])[1];
            if (wbCacheId !== undefined) {
                for (const p of [...partNames].filter((n) => /^xl\/pivotTables\/pivotTable\d+\.xml$/.test(n))) {
                    const ptEntry = zip.file(p);
                    if (!ptEntry) continue;
                    const pt = await ptEntry.async('string');
                    const ptCacheId = (pt.match(/cacheId="(\d+)"/) || [])[1];
                    if (ptCacheId !== undefined && ptCacheId !== wbCacheId) {
                        zip.file(p, pt.replace(/cacheId="\d+"/, `cacheId="${wbCacheId}"`));
                        changed = true;
                    }
                }
            }

            // --- Fix 2: each sheetN.xml.rels must point at an existing
            // pivotTableN.xml. When the target is dangling, retarget to the
            // pivotTable part that actually exists (single-pivot case) - or
            // drop the rel if no pivot table part exists at all.
            for (const p of [...partNames].filter((n) => /^xl\/worksheets\/_rels\/sheet\d+\.xml\.rels$/.test(n))) {
                const relsEntry = zip.file(p);
                if (!relsEntry) continue;
                let rels = await relsEntry.async('string');
                const relsMatch = /<Relationship\s+[^>]*Id="(rId\d+)"[^>]*Type="([^"]*pivotTable)"[^>]*Target="([^"]*)"/g;
                let m: RegExpExecArray | null;
                let relChanged = false;
                const existingPivot = [...partNames].find((n) => /^xl\/pivotTables\/pivotTable\d+\.xml$/.test(n));
                let rebuilt = '';
                let lastIndex = 0;
                while ((m = relsMatch.exec(rels)) !== null) {
                    const [, , , target] = m;
                    const part = 'xl/pivotTables/' + target.replace(/^.*\/(pivotTable\d+\.xml)$/, '$1');
                    if (has(part)) {
                        // Valid rel - keep as-is
                        rebuilt += rels.slice(lastIndex, m.index + m[0].length);
                    } else if (existingPivot) {
                        // Dangling - retarget to the pivotTable part that exists
                        const newTarget = '../' + existingPivot.replace(/^xl\//, '');
                        rebuilt += rels.slice(lastIndex, m.index) + m[0].replace(/Target="[^"]*"/, `Target="${newTarget}"`);
                        relChanged = true;
                    } else {
                        // No pivot part at all - drop this rel element
                        rebuilt += rels.slice(lastIndex, m.index);
                        relChanged = true;
                    }
                    lastIndex = m.index + m[0].length;
                }
                rebuilt += rels.slice(lastIndex);
                if (relChanged) {
                    zip.file(p, rebuilt);
                    changed = true;
                }
            }

            if (!changed) return buffer;
            if (wb !== await wbEntry.async('string')) zip.file('xl/workbook.xml', wb);
            if (wbRels !== await wbRelsEntry.async('string')) zip.file('xl/_rels/workbook.xml.rels', wbRels);
            console.debug('[EditorServer] repaired xlsx relationships (workbook rels / pivotTable dangling rel / cacheId)');
            return await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
        } catch (e) {
            console.warn('[EditorServer] xlsx relationship repair failed, returning raw output', e);
            return buffer;
        }
    }

    getUser() {
        return this.user;
    }

    getDocument() {
        if (!this.id) {
            throw new Error('EditorServer.open() must be called before getDocument()');
        }
        return {
            fileType: this.fileType,
            key: this.id,
            title: this.title,
            url: '/' + this.id,
        };
    }

    setClient(info: Partial<{ buildVersion: string; buildNumber: number }>) {
        this.client = { ...this.client, ...info };
    }

    private async loadDocument(buffer: ArrayBuffer, fileType: string) {
        let output: Uint8Array | null = null;
        let media: { [key: string]: Uint8Array } = {};
        if (fileType === 'pdf') {
            output = new Uint8Array(buffer);
        } else {
            const result = await converter.convert({
                data: buffer,
                fileFrom: 'doc.' + fileType,
                fileTo: 'Editor.bin',
            });
            output = result.output;
            media = result.media;
        }
        if (!output) throw new Error('Failed to convert file');
        this.revokeAllUrls();
        this.fsMap.set('Editor.bin', output);
        this.urlsMap.set('Editor.bin', getUrl(output));
        for (const name in media) this.addMedia(name, media[name]);
    }

    private revokeAllUrls() {
        for (const url of this.urlsMap.values()) URL.revokeObjectURL(url);
        this.urlsMap.clear();
    }

    private addMedia(name: string, data: Uint8Array) {
        const pathname = 'media/' + name;
        const url = getUrl(data);
        this.fsMap.set(pathname, data);
        this.urlsMap.set(pathname, url);
        return url;
    }

    handleConnect({ socket }: { socket: MockSocket }) {
        this.socket = socket;
        const { send, sessionId, user } = this;
        this.participants = [
            {
                connectionId: sessionId,
                encrypted: false,
                id: user.id,
                idOriginal: user.id,
                indexUser: 1,
                isCloseCoAuthoring: false,
                isLiveViewer: false,
                username: user.name,
                view: false,
            },
        ];
        socket.server.on('message', this.handleMessage);
        send({ maxPayload: 100000000, pingInterval: 25000, pingTimeout: 20000, sid: sessionId, upgrades: [] });
        send({
            type: 'license',
            license: {
                type: 3,
                buildNumber: this.client.buildNumber,
                buildVersion: this.client.buildVersion,
                light: false,
                mode: 0,
                rights: 1,
                protectionSupport: true,
                isAnonymousSupport: true,
                liveViewerSupport: true,
                branding: false,
                customization: true,
                advancedApi: false,
            },
        });
    }

    handleDisconnect() {
        if (this.socket) {
            this.socket.server.off('message', this.handleMessage);
        }
        this.socket = null;
    }

    destroy() {
        this.handleDisconnect();
        this.revokeAllUrls();
        this.fsMap.clear();
        this.downloadParts = [];
        this.saveResolvers = [];
    }

    private send(...msg: unknown[]) {
        // Peer gone (e.g. post-save status notify racing unmount, or a save
        // triggered before connect) — best effort, never loud: shouting
        // console.error here only confuses users for an already-handled case.
        if (!this.socket) return;
        this.socket.server.emit('message', ...msg);
    }

    private async handleMessage(msg: unknown, ...args: unknown[]) {
        try {
            const raw = msg as Record<string, unknown>;
            const { send, sessionId, participants, user } = this;
            const type = typeof raw === 'object' && raw && 'type' in raw ? String((raw as { type: unknown }).type) : null;
            switch (type) {
                case 'auth': {
                    send({ type: 'authChanges', changes: [] });
                    send({
                        type: 'auth',
                        result: 1,
                        sessionId,
                        participants,
                        locks: [],
                        indexUser: 1,
                        buildVersion: this.client.buildVersion,
                        buildNumber: this.client.buildNumber,
                        licenseType: 3,
                        editorType: 2,
                        mode: 'edit',
                        permissions: {
                            comment: true,
                            chat: true,
                            download: true,
                            edit: true,
                            fillForms: false,
                            modifyFilter: true,
                            protect: true,
                            print: true,
                            review: false,
                            copy: true,
                        },
                    });
                    try {
                        if (this.loadPromise) await this.loadPromise;
                        send({
                            type: 'documentOpen',
                            data: {
                                type: 'open',
                                status: 'ok',
                                data: { ...Object.fromEntries(this.urlsMap) },
                            },
                        });
                    } catch (err) {
                        console.error('[EditorServer] document open failed:', err);
                        send({
                            type: 'documentOpen',
                            data: { type: 'open', status: 'ok', data: { 'Editor.bin': '' } },
                        });
                    }
                    break;
                }
                case 'isSaveLock':
                    console.debug('[EditorServer] isSaveLock -> saveLock:false');
                    send({ type: 'saveLock', saveLock: false });
                    break;
                case 'saveChanges':
                    console.debug('[EditorServer] saveChanges -> unSaveLock idx', this.syncChangesIndex);
                    send({ type: 'unSaveLock', index: -1, syncChangesIndex: ++this.syncChangesIndex, time: +new Date() });
                    break;
                case 'getLock': {
                    // SDK sends `block` as different shapes: number (doc), or
                    // array of range objects (sheet: [{sheetId, type, guid, rangeOrObjectId}]).
                    // String(array-obj) is "[object Object]" which makes SDK crash on indexOf.
                    const block = (raw as { block?: unknown })?.block ?? null;
                    const locksRaw = (raw as { locks?: unknown })?.locks;
                    if (block === null || block === undefined || block === '') {
                        // Some SDK versions send locks map instead of block
                        if (locksRaw && typeof locksRaw === 'object' && Object.keys(locksRaw as object).length) {
                            const locksEcho: Record<string, unknown> = {};
                            for (const [k, v] of Object.entries(locksRaw as Record<string, unknown>)) {
                                locksEcho[k] = { time: +new Date(), user: user?.id, block: (v as { block?: unknown })?.block ?? v };
                            }
                            send({ type: 'getLock', locks: locksEcho });
                            send({ type: 'releaseLock', locks: locksEcho });
                            break;
                        }
                        console.warn('[EditorServer] getLock missing block, ignoring', raw);
                        send({ type: 'getLock', locks: {} });
                        send({ type: 'releaseLock', locks: {} });
                        break;
                    }
                    // Sheet range locks: block is array of objects -> key by guid/range
                    if (Array.isArray(block)) {
                        const locks: Record<string, unknown> = {};
                        for (const entry of block as unknown[]) {
                            const e = entry as { guid?: string; rangeOrObjectId?: unknown; sheetId?: string };
                            const key = e.guid || (e.rangeOrObjectId ? JSON.stringify(e.rangeOrObjectId) + ':' + (e.sheetId ?? '') : String(entry));
                            locks[key] = { time: +new Date(), user: user?.id, block: entry };
                        }
                        // Fallback single key if array empty
                        if (Object.keys(locks).length === 0) locks[String(block)] = { time: +new Date(), user: user?.id, block };
                        console.debug('[EditorServer] getLock array block granted:', Object.keys(locks).join(',').slice(0,120));
                        send({ type: 'getLock', locks });
                        send({ type: 'releaseLock', locks });
                        break;
                    }
                    if (typeof block === 'object') {
                        const o = block as { guid?: string };
                        const key = o.guid || JSON.stringify(block).slice(0,80);
                        send({ type: 'getLock', locks: { [key]: { time: +new Date(), user: user?.id, block } } });
                        send({ type: 'releaseLock', locks: { [key]: { time: +new Date(), user: user?.id, block } } });
                        break;
                    }
                    console.debug('[EditorServer] getLock block granted:', String(block));
                    send({ type: 'getLock', locks: { [String(block)]: { time: +new Date(), user: user?.id, block } } });
                    send({ type: 'releaseLock', locks: { [String(block)]: { time: +new Date(), user: user?.id, block } } });
                    break;
                }
                case 'clientLog':
                    // SDK diagnostic channel - carries the changesError stack that surfaces the load crash.
                    // Log it (truncated) so the real crash site is visible in the dev server console.
                    {
                        let preview = '';
                        try {
                            preview = JSON.stringify(raw)?.slice(0, 1500) ?? String(raw).slice(0, 1500);
                        } catch {
                            preview = String(raw).slice(0, 1500);
                        }
                        console.debug('[EditorServer] clientLog', preview);
                    }
                    break;
                case 'close':
                    // Browser tab hidden/visible triggers SDK → server close. Keep session alive in preview panel.
                    // No response needed; just don't treat as unhandled.
                    break;
                case 'savePart':
                case 'updateDocument':
                case 'isEditLock':
                case 'checkConvert':
                    // Co-editing internals that the minimal mock doesn't need to implement fully.
                    // Ack with benign defaults where SDK expects a response.
                    if (type === 'isEditLock') send({ type: 'editLock', editLock: false });
                    break;
                case 'openDocument': {
                    // The editor wraps command requests as
                    // { type:'openDocument', message:{ c:'imgurls', data:[...] } }.
                    // "imgurls" is sent when images are pasted/inserted: the SDK
                    // blocks interaction (LoadImage) until it gets
                    // { type:'imgurls', status:'ok', data:{ urls:[{path,url}], error } }.
                    // Without a reply the pasted image spins forever. We echo the
                    // source URLs (data:/blob:) so the editor can load them directly.
                    const inner = ((raw as { message?: unknown }).message ?? raw) as Record<string, unknown> | null;
                    const cmd = inner && typeof inner === 'object' ? (inner as { c?: unknown }).c : undefined;
                    if (cmd === 'imgurls') {
                        const imgs: unknown[] = Array.isArray((inner as { data?: unknown }).data) ? (inner as { data: unknown[] }).data : [];
                        const urls = imgs.map((p) => ({ path: p, url: p }));
                        // SDK dispatch (DocsCoApi.prototype._onMessage) routes
                        // type='documentOpen' to onDocumentOpen(inputWrap), which
                        // reads inputWrap.data and feeds it to fCurCallback. So the
                        // imgurls reply must be nested under { type:'documentOpen', data }.
                        send({ type: 'documentOpen', data: { type: 'imgurls', status: 'ok', data: { urls, error: 0 } } });
                    }
                    break;
                }
                default: {
                    if (type || args.length) {
                        let preview = '';
                        try { preview = JSON.stringify(raw)?.slice(0, 1000) ?? String(raw).slice(0,1000); } catch { preview = String(raw).slice(0,1000); }
                        console.log('[EditorServer] unhandled message:', type, preview, args.length ? args : '');
                    }
                    if (type && String(type).toLowerCase().includes('lock')) {
                        send({ type: 'getLock', locks: {} });
                        send({ type: 'releaseLock', locks: {} });
                    }
                    break;
                }
            }
        } catch (innerErr) {
            console.error('[EditorServer] handleMessage crashed:', innerErr instanceof Error ? (innerErr.stack ?? innerErr.message) : String(innerErr), innerErr, 'msg:', (()=>{ try{ return JSON.stringify(msg)?.slice(0,1200);}catch{ return String(msg).slice(0,1200);} })());
        }
    }

    /** Wait for the next save operation (downloadAs) to produce bytes. Rejects if SDK never posts /downloadas. */
    waitForSave(timeoutMs = 15000): Promise<{ buffer: Uint8Array; title: string; fileType: string }> {
        return new Promise((resolve, reject) => {
            const entry = (result: { buffer: Uint8Array; title: string; fileType: string }) => resolve(result);
            (entry as any)._reject = reject;
            this.saveResolvers.push(entry as any);
            const timer = setTimeout(() => {
                const idx = this.saveResolvers.indexOf(entry as any);
                if (idx !== -1) this.saveResolvers.splice(idx, 1);
                reject(new Error('Save timed out: editor did not send the document (no /downloadas request). The file may be unchanged or the editor is still initializing.'));
            }, timeoutMs);
            // Clear timeout on resolve: wrap resolve
            const orig = entry;
            const wrapped = (r: { buffer: Uint8Array; title: string; fileType: string }) => { clearTimeout(timer); orig(r); };
            // replace last pushed with wrapped that has _reject
            this.saveResolvers[this.saveResolvers.length - 1] = wrapped as any;
            (wrapped as any)._reject = reject;
        });
    }

    rejectPendingSaves(err: Error) {
        for (const r of this.saveResolvers.splice(0)) (r as unknown as { _reject?: (e: Error) => void })._reject?.(err);
    }

    async handleRequest(req: Request): Promise<Response | null> {
        const u = new URL(req.url);
        const { id: key, send } = this;
        // Debug trace: console.log('[EditorServer] handleRequest', req.method, u.pathname, u.search.slice(0,120));

        if (u.pathname.endsWith('/downloadas/' + key)) {
            const cmd = JSON.parse(u.searchParams.get('cmd') || '{}');
            const buffer = await req.arrayBuffer();
            console.debug('[EditorServer] downloadas', req.method, 'savetype=' + cmd.savetype, 'format=' + cmd.format, 'outputformat=' + cmd.outputformat, 'title=' + (cmd.title || ''), 'bytes=' + buffer.byteLength, 'cmd=' + JSON.stringify(cmd).slice(0, 300));

            // SDK sends title (e.g. "MyDoc.xlsx") and outputformat (Avs enum).
            // Derive the output file name extension from the title, but only
            // trust known extensions - a title without one would give a bogus
            // "doc.mydoc" and make the converter fail.
            const KNOWN_EXTS = ['docx', 'doc', 'xlsx', 'xls', 'xlsm', 'pptx', 'ppt', 'pdf', 'csv', 'odt', 'ods', 'odp', 'rtf', 'txt', 'html'];
            const titleExt = (cmd.title || '').split('.').pop()?.toLowerCase();
            const fileTo = 'doc.' + (titleExt && KNOWN_EXTS.includes(titleExt) ? titleExt : this.fileType);
            const formatTo = cmd.outputformat;
            // PDF is a special case: SDK sends outputformat=513 (AVS_FILE_CROSSPLATFORM_PDF)
            // so this is usually false; keep it as a safety net.
            const isPdf = fileTo.endsWith('.pdf') && !formatTo;

            const finish = async (): Promise<{ status: string }> => {
                const input = mergeBuffers(this.downloadParts);
                const mediaOnly = Object.fromEntries(
                    [...this.fsMap].filter(([name]) => name.startsWith('media/')),
                );
                let output: Uint8Array<ArrayBuffer> | null = null;
                try {
                    // PDF: x2t needs the format hint on the source side (Editor.bin is not a real extension).
                    // Pass formatFrom=PDF so the converter knows input is PDF-derived.
                    const isPdfSave = fileTo.endsWith('.pdf');
                    const res = await converter.convert({
                        data: input.buffer,
                        fileFrom: 'Editor.bin',
                        fileTo,
                        formatFrom: isPdfSave ? 513 : undefined,
                        formatTo: isPdf ? 513 : formatTo,
                        media: mediaOnly,
                    });
                    output = res.output;
                    // The SDK/x2t export of pivot-bearing workbooks can produce
                    // dangling/swapped relationship wiring (sheet <-> pivotCache
                    // rIds, sheet .rels -> non-existent pivotTableN.xml, cacheId
                    // mismatch) which makes Excel open the sheet empty and drop
                    // the PivotTable view. Repair before any pivot merge.
                    if (output && /\.(xlsx|xlsm)$/.test(fileTo)) {
                        output = await this.repairXlsxRelationships(output as unknown as Uint8Array) as unknown as Uint8Array<ArrayBuffer>;
                    }
                    // Pivot preservation: if x2t dropped xl/pivotTables, merge original back
                    if (output && this.originalPivotEntries && this.originalPivotEntries.size) {
                        const beforeSize = output.byteLength;
                        output = await this.mergePivotEntries(output as unknown as Uint8Array, this.originalPivotEntries) as unknown as Uint8Array<ArrayBuffer>;
                        if (output.byteLength !== beforeSize) console.debug('[EditorServer] pivot-preserved xlsx', beforeSize, '->', output.byteLength);
                    }
                } catch (e) {
                    console.error('[EditorServer] x2t convert threw', e);
                }
                // Only fallback to raw Editor.bin if the saved file is still PDF - writing Editor.bin bytes
                // to a .pdf file corrupts it (editor reopens as -82). Better to fail than corrupt.
                // If the fallback was taken earlier, it already corrupted the saved file.
                if (!output) {
                    console.error('[EditorServer] conversion failed for save', fileTo, 'formatTo=', formatTo, 'isPdf=', isPdf, 'inputBytes=', input.byteLength);
                    // Reject any waiting save so waitForSave doesn't hang for 30s.
                    for (const resolve of this.saveResolvers.splice(0)) {
                        (resolve as unknown as { _reject?: (e: Error) => void })._reject?.(new Error('Conversion failed'));
                    }
                    return { status: 'error' };
                }
                const result = { buffer: output, title: cmd.title || this.title, fileType: this.fileType };
                const waiters = this.saveResolvers.splice(0);
                if (waiters.length === 0) {
                    // No React waiter (menu File > Download As triggers the SDK
                    // directly, bypassing our downloadAs()). The SDK's own
                    // onDownloadUrl flow needs isFromFileDownloadAs which the
                    // internal menu doesn't set, so it would silently drop the
                    // file. Trigger the download from here instead - the mock
                    // server runs on the main thread so this is safe.
                    triggerBrowserDownload(output, cmd.title || this.title);
                } else {
                    for (const resolve of waiters) resolve(result);
                }
                return { status: 'ok' };
            };

            let result: { status: string } = { status: 'ok' };
            switch (cmd.savetype) {
                case AscSaveTypes.PartStart:
                    this.downloadParts = [new Uint8Array(buffer)];
                    break;
                case AscSaveTypes.Part:
                    this.downloadParts.push(new Uint8Array(buffer));
                    break;
                case AscSaveTypes.Complete:
                    this.downloadParts.push(new Uint8Array(buffer));
                    result = await finish();
                    this.downloadParts = [];
                    break;
                case AscSaveTypes.CompleteAll:
                    this.downloadParts = [new Uint8Array(buffer)];
                    result = await finish();
                    this.downloadParts = [];
                    break;
            }

            setTimeout(() => {
                send({
                    type: 'documentOpen',
                    data: { type: 'save', status: result.status, data: 'data:,', filetype: this.fileType },
                });
            }, 100);

            // The SDK treats `data` as a URL to fetch (AscCommon.getFile). We
            // deliver the bytes through saveResolvers instead, so return null to
            // stop the SDK from fetching the old dummy id (_123).
            return Response.json({ status: result.status, type: 'save', data: null });
        }

        if (u.pathname.endsWith('/upload/' + key)) {
            const buffer = await req.arrayBuffer();
            const data = new Uint8Array(buffer);
            const filename = Date.now() + '.png';
            const pathname = 'media/' + filename;
            const url = this.addMedia(filename, data);
            return Response.json({ [pathname]: url });
        }

        if (u.pathname === '/plugins.json') {
            // Plugins disabled in the preview panel (self-contained viewer).
            return Response.json({ url: '', pluginsData: [], autostart: [] });
        }

        return null;
    }
}

export { io };
