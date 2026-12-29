/**
 * Raster images via sharp (libvips), plus raster -> pdf.
 *
 * Capability comes from libvips itself, not from a hardcoded list: the probe on
 * this build reports jpeg/png/webp/tiff/gif/svg/heif in and
 * jpeg/png/webp/tiff/gif/heif out. `avif` IS heif, so it is registered as the
 * `avif` target and sharp writes it through `.avif()`.
 *
 * Animated frames survive gif -> gif and webp -> webp; every other route takes
 * the first frame (a still is the only thing a spreadsheet or a PDF can hold).
 */
import { registerConverter, type ConvertOptions } from '../graph';

const RASTER = ['png', 'jpg', 'webp', 'avif', 'tiff', 'gif'];
/**
 * Everything this build of libvips can READ. `jxl` and `jp2` are input-only
 * (sharp reports no encoder for them), which is why they are not in RASTER.
 */
const IMAGE_IN = [...RASTER, 'svg', 'heic', 'jxl', 'jp2'];

const OPTIONS = [
    { key: 'quality', type: 'number' as const, description: '1-100 for jpg/webp/avif (defaults 90/82/60).', min: 1, max: 100 },
    { key: 'width', type: 'number' as const, description: 'Resize to this width in pixels (aspect kept).', min: 1, max: 20000 },
    { key: 'height', type: 'number' as const, description: 'Resize to this height in pixels (aspect kept).', min: 1, max: 20000 },
    { key: 'background', type: 'string' as const, description: 'Background for alpha flattening, e.g. "#ffffff" (jpg has no alpha).' },
];

function quality(opts: ConvertOptions, fallback: number): number {
    const q = Number(opts.quality);
    return Number.isFinite(q) && q > 0 ? Math.max(1, Math.min(100, Math.round(q))) : fallback;
}

function sharpFor(input: Buffer, animated: boolean): any {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sharp = require('sharp');
    return sharp(input, { animated, failOn: 'none' });
}

/** True when this build of libvips can WRITE that format. */
export function canWrite(format: string): boolean {
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const sharp = require('sharp');
        const key = format === 'avif' ? 'heif' : format === 'jpg' ? 'jpeg' : format;
        const slot = sharp.format?.[key];
        return !!(slot && slot.output && (slot.output.buffer || slot.output.file));
    } catch {
        return false;
    }
}

async function rasterConvert(input: Buffer, from: string, to: string, opts: ConvertOptions): Promise<Buffer> {
    if (!canWrite(to)) throw new Error(`This machine's image engine cannot write ${to}.`);
    const animated = (from === 'gif' && to === 'gif') || (from === 'webp' && to === 'webp');
    let pipeline = sharpFor(input, animated).rotate(); // honour EXIF orientation
    const width = Number(opts.width) || undefined;
    const height = Number(opts.height) || undefined;
    if (width || height) pipeline = pipeline.resize({ width, height, fit: 'inside', withoutEnlargement: false });
    if (to === 'jpg' || to === 'bmp') {
        // JPEG/BMP have no alpha channel: without a background, sharp would
        // composite onto black.
        pipeline = pipeline.flatten({ background: String(opts.background || '#ffffff') });
    }
    switch (to) {
        case 'png': pipeline = pipeline.png({ compressionLevel: 9 }); break;
        case 'jpg': pipeline = pipeline.jpeg({ quality: quality(opts, 90), chromaSubsampling: '4:4:4' }); break;
        case 'webp': pipeline = pipeline.webp({ quality: quality(opts, 82) }); break;
        case 'avif': pipeline = pipeline.avif({ quality: quality(opts, 60) }); break;
        case 'tiff': pipeline = pipeline.tiff({ quality: quality(opts, 90) }); break;
        case 'gif': pipeline = pipeline.gif(); break;
        default: throw new Error(`Unsupported image target: ${to}`);
    }
    return pipeline.toBuffer();
}

/**
 * Raster -> PDF: one page the size of the image.
 *
 * pdf-lib (not LibreOffice) because the point is to keep the pixels exactly as
 * they are - a screenshot does not need a word processor in the middle.
 */
async function imageToPdf(input: Buffer, from: string): Promise<Buffer> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { PDFDocument } = require('@cantoo/pdf-lib');
    let png = input;
    let jpg: Buffer | null = null;
    if (from === 'jpg') jpg = input;
    else if (from !== 'png') png = await sharpFor(input, false).png().toBuffer();

    const doc = await PDFDocument.create();
    const embedded = jpg ? await doc.embedJpg(jpg) : await doc.embedPng(png);
    const page = doc.addPage([embedded.width, embedded.height]);
    page.drawImage(embedded, { x: 0, y: 0, width: embedded.width, height: embedded.height });
    return Buffer.from(await doc.save());
}

registerConverter({
    id: 'image',
    from: IMAGE_IN,
    to: RASTER,
    options: OPTIONS,
    run: async (input, from, to, opts) => rasterConvert(input, from, to, opts),
});

registerConverter({
    id: 'image:pdf',
    from: RASTER,
    to: ['pdf'],
    run: async (input, from) => imageToPdf(input, from),
});
