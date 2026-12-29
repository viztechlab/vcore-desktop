/**
 * Pure-Node PDF page rasterizer (pdfjs-dist + @napi-rs/canvas, both bundled
 * with the repo). Unlike LibreOffice's CLI - which exports only page 1 - this
 * renders EVERY page, with no system rasterizer (pdftoppm / Ghostscript) and no
 * browser process.
 *
 * Used by the `file_conversion` tool's image routes so `pdf -> png` (and any
 * `* -> pdf -> png`) produces one image per page.
 */
import { Buffer } from 'buffer';
import * as path from 'path';

/**
 * The canvas build MUST be the one pdfjs itself resolves.
 *
 * TRAP: this repo hoists TWO copies of @napi-rs/canvas - 0.1.x (a dependency of
 * pdf-parse) and 1.0.x (pdfjs-dist's own). They bundle separate Skia builds, and
 * loading both into one process segfaults (0xC0000005) the moment a page
 * contains an image, which is most real PDFs - an invoice logo, a scan, a
 * screenshot. Resolving from pdfjs's own folder keeps a single copy alive.
 */
function canvasModule(): any {
    try {
        const pdfjsPkg = require.resolve('pdfjs-dist/package.json', { paths: [__dirname] });
        const canvasPath = require.resolve('@napi-rs/canvas', { paths: [path.dirname(pdfjsPkg)] });
        return require(canvasPath);
    } catch {
        // Older layout (single hoisted copy): use it rather than failing.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return require('@napi-rs/canvas');
    }
}

/** Load pdfjs with the canvas globals it expects (one copy of the native lib). */
async function loadPdfjs(): Promise<any> {
    const canvasLib: any = canvasModule();
    const g = globalThis as any;
    g.DOMMatrix = canvasLib.DOMMatrix;
    g.Path2D = canvasLib.Path2D;
    g.ImageData = canvasLib.ImageData;
    return importEsm('pdfjs-dist/legacy/build/pdf.mjs');
}

/**
 * Extract the text of every page, in order.
 *
 * Deliberately NOT pdf-parse: that package pins its own pdfjs (`5.4.x`) and its
 * own canvas, so a repo that hoists a different pair answers "The API version
 * does not match the Worker version" (or crashes outright). This walks the same
 * pdfjs instance the rasterizer uses, so there is only one to keep aligned.
 */
export async function pdfToText(pdfBuffer: Buffer): Promise<string> {
    const pdfjs: any = await loadPdfjs();
    const task = pdfjs.getDocument({
        data: new Uint8Array(pdfBuffer),
        isEvalSupported: false,
        useSystemFonts: true,
        disableFontFace: true,
    });
    const doc = await task.promise;
    const out: string[] = [];
    try {
        for (let n = 1; n <= doc.numPages; n += 1) {
            const page = await doc.getPage(n);
            const content = await page.getTextContent();
            let line = '';
            const lines: string[] = [];
            for (const item of content.items as any[]) {
                if (typeof item?.str !== 'string') continue;
                line += item.str;
                if (item.hasEOL) {
                    lines.push(line.replace(/\s+$/, ''));
                    line = '';
                }
            }
            if (line.trim()) lines.push(line.replace(/\s+$/, ''));
            out.push(lines.join('\n'));
            page.cleanup?.();
        }
    } finally {
        try { await task.destroy(); } catch { /* already gone */ }
    }
    return out.join('\n\n').replace(/\n{3,}/g, '\n\n');
}

/** Resolve an ESM-only package at runtime without tripping TS module resolution. */
async function importEsm<T = any>(specifier: string): Promise<T> {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    return (new Function('s', 'return import(s)') as (s: string) => Promise<T>)(specifier);
}

/** Parse a human page spec: "all" | "1" | "1-3" | "1,3,5". Undefined = all pages. */
export function parsePages(spec: string | undefined): number[] | undefined {
    const s = String(spec ?? '').trim();
    if (!s || /^all$/i.test(s)) return undefined;
    const set = new Set<number>();
    for (const part of s.split(',')) {
        const m = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(part);
        if (!m) continue;
        const a = Number(m[1]);
        const b = m[2] ? Number(m[2]) : a;
        for (let i = Math.min(a, b); i <= Math.max(a, b); i += 1) set.add(i);
    }
    return set.size ? [...set].sort((x, y) => x - y) : undefined;
}

function normExt(v: string | undefined): string {
    return String(v ?? '').trim().toLowerCase().replace(/^\./, '');
}

/**
 * Render the requested PDF pages to image buffers. `to`: png | jpg | webp.
 * `scale` is the render zoom (2 = ~144 DPI). Returns one buffer per page, in
 * page order (page 1 first).
 */
export async function pdfToImages(
    pdfBuffer: Buffer,
    opts: { to: string; scale?: number; pages?: string },
): Promise<Buffer[]> {
    const scale = Math.max(1, Math.min(4, opts.scale ?? 2));
    const target = normExt(opts.to) === 'jpeg' ? 'jpg' : normExt(opts.to);

    const canvasLib: any = canvasModule();
    const pdfjs: any = await loadPdfjs();
    const task = pdfjs.getDocument({
        data: new Uint8Array(pdfBuffer),
        isEvalSupported: false,
        useSystemFonts: true,
        disableFontFace: true,
    });
    const doc = await task.promise;

    const requested = parsePages(opts.pages);
    const wanted = (requested ?? Array.from({ length: doc.numPages }, (_, i) => i + 1))
        .filter((n) => n >= 1 && n <= doc.numPages);
    if (!wanted.length) {
        await task.destroy?.().catch?.(() => undefined);
        throw new Error(`No valid pages requested (PDF has ${doc.numPages} page(s)).`);
    }

    const out: Buffer[] = [];
    for (const n of wanted) {
        const page = await doc.getPage(n);
        const viewport = page.getViewport({ scale });
        const canvas = canvasLib.createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        const ctx = canvas.getContext('2d');
        // PDFs render on a transparent canvas; paint white first.
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport }).promise;
        let buf: Buffer = canvas.toBuffer('image/png');
        if (target === 'jpg') {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const sharp = require('sharp');
            buf = await sharp(buf).jpeg({ quality: 90 }).toBuffer();
        } else if (target === 'webp') {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const sharp = require('sharp');
            buf = await sharp(buf).webp().toBuffer();
        }
        out.push(buf);
    }
    // pdfjs v6: release via the loading task (the document proxy has no destroy()).
    try { await task.destroy(); } catch { /* ignore */ }
    return out;
}
