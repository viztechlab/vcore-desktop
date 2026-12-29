/**
 * Comic / scan archives (CBZ, CBT, CB7) -> PDF or one PNG per page.
 *
 * A .cbz is a zip of images, so this is extract + sort + page. The sort is
 * "natural" (page2 before page10), because a lexical sort is the classic way to
 * hand back a comic with its pages in the wrong order.
 *
 * Pages are laid out at A4 width with the image's own aspect ratio: a 300 DPI
 * scan would otherwise become a 2500-point page that no reader or printer
 * handles well.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { registerConverter } from '../graph';
import { run7za } from './archive';
import { sevenZipBinary } from '../runtime';
import { REQUIREMENTS } from '../requirements';

const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'tiff', 'jxl', 'jp2']);
const MAX_PAGES = 1000;
const A4_WIDTH_PT = 595.28;

function sharpLib(): any {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('sharp');
}

/** Extract the archive and return image paths in reading order. */
async function extractImages(input: Buffer, from: string): Promise<{ dir: string; files: string[] }> {
    const bin = sevenZipBinary();
    if (!bin) throw new Error('7-Zip (7za) is not available on this server - comic archives need it.');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcore-comic-'));
    const src = path.join(dir, `input.${from}`);
    const out = path.join(dir, 'pages');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(src, input);
    try {
        await run7za(bin, ['x', src, `-o${out}`, '-y']);
    } catch (e) {
        fs.rmSync(dir, { recursive: true, force: true });
        throw e;
    }
    const files: string[] = [];
    const walk = (d: string) => {
        for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
            const full = path.join(d, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (IMAGE_EXT.has(path.extname(entry.name).toLowerCase().replace('.', ''))) files.push(full);
        }
    };
    walk(out);
    const sorted = files.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
    if (!sorted.length) {
        fs.rmSync(dir, { recursive: true, force: true });
        throw new Error('That archive contains no images (cbz/cbt/cb7 must hold jpg/png/webp pages).');
    }
    if (sorted.length > MAX_PAGES) {
        fs.rmSync(dir, { recursive: true, force: true });
        throw new Error(`That archive has ${sorted.length} images - the limit is ${MAX_PAGES}.`);
    }
    return { dir, files: sorted };
}

async function comicToPdf(input: Buffer, from: string): Promise<Buffer> {
    const { dir, files } = await extractImages(input, from);
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { PDFDocument } = require('@cantoo/pdf-lib');
        const doc = await PDFDocument.create();
        for (const file of files) {
            // PNG normalises JPEG variants (progressive, CMYK) that pdf-lib
            // refuses to embed directly.
            const png = await sharpLib()(file).rotate().png().toBuffer();
            const meta = await sharpLib()(png).metadata();
            const width = meta.width || A4_WIDTH_PT;
            const height = meta.height || A4_WIDTH_PT;
            const pageHeight = (A4_WIDTH_PT * height) / width;
            const image = await doc.embedPng(png);
            const page = doc.addPage([A4_WIDTH_PT, pageHeight]);
            page.drawImage(image, { x: 0, y: 0, width: A4_WIDTH_PT, height: pageHeight });
        }
        return Buffer.from(await doc.save());
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* windows lock */ }
    }
}

async function comicToPng(input: Buffer, from: string): Promise<Buffer[]> {
    const { dir, files } = await extractImages(input, from);
    try {
        const out: Buffer[] = [];
        for (const file of files) out.push(await sharpLib()(file).rotate().png().toBuffer());
        return out;
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* windows lock */ }
    }
}

registerConverter({
    id: 'comic:pdf',
    from: ['cbz', 'cbt', 'cb7'],
    to: ['pdf'],
    requires: [REQUIREMENTS.sevenzip],
    run: async (input, from) => comicToPdf(input, from),
});

registerConverter({
    id: 'comic:png',
    from: ['cbz', 'cbt', 'cb7'],
    to: ['png'],
    // One file per page: terminal hop.
    multi: true,
    requires: [REQUIREMENTS.sevenzip],
    run: async (input, from) => comicToPng(input, from),
});
