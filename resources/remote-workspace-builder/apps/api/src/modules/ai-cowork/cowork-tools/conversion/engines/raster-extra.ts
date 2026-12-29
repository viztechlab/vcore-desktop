/**
 * Raster formats libvips does not carry: BMP, ICO, CUR, QOI - plus the Krita
 * containers (KRA/KRZ), which are just zips with a merged preview.
 *
 * These are hand-written codecs on purpose. Adding ImageMagick for four formats
 * would drag ~50 MB and a second image pipeline into the deploy, and the formats
 * themselves are small: BMP and ICO are fixed headers, QOI is a dozen opcodes.
 *
 * Decoding always ends at PNG (24/32-bit, alpha preserved) so the rest of the
 * graph (sharp, pdf-lib, LibreOffice) can take over; encoding accepts any raster
 * sharp can read and always goes through raw RGBA.
 *
 * TRAPS
 *   - BMP rows are bottom-up unless height is negative, and padded to 4 bytes.
 *   - An ICO "BMP" entry has NO file header and its height field is DOUBLED (it
 *     covers the XOR image plus the AND mask).
 *   - A 32-bit BMP from a scanner is frequently XRGB (alpha byte = 0); treating
 *     it as transparent produces an invisible image, so all-zero alpha is read
 *     as opaque.
 */
import { registerConverter, type ConvertOptions } from '../graph';

// --- shared helpers ---------------------------------------------------------

function sharpLib(): any {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('sharp');
}

let psdCanvasReady = false;

/**
 * PSD -> PNG (the flattened composite).
 *
 * `ag-psd` reads the file in pure JS and, with `useImageData`, hands back the
 * composite as raw RGBA - no canvas, no Photoshop, no ImageMagick. A PSD saved
 * WITHOUT "Maximize Compatibility" has no composite at all, which is why that
 * case gets its own message instead of a black image.
 */
async function psdToPng(input: Buffer): Promise<Buffer> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const agPsd: any = require('ag-psd');
    // TRAP: ag-psd needs a canvas implementation even when the caller asks for
    // plain imageData - it decodes the composite through one internally. The
    // repo already ships @napi-rs/canvas (pdfjs uses it), so hand ag-psd that
    // instead of pulling node-canvas.
    if (typeof agPsd.initializeCanvas === 'function' && !psdCanvasReady) {
        try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const canvasLib: any = require('@napi-rs/canvas');
            agPsd.initializeCanvas(canvasLib.createCanvas);
            psdCanvasReady = true;
        } catch {
            // Leave it unset: the read below will explain what is missing.
        }
    }
    const psd: any = agPsd.readPsd(input, {
        useImageData: true,
        skipLayerImageData: true,
        skipThumbnail: true,
        skipLayerEffects: true,
    });
    const img = psd?.imageData;
    if (!img || !img.data || !img.width || !img.height) {
        throw new Error('This PSD has no flattened composite. Re-save it with "Maximize Compatibility" enabled, then convert again.');
    }
    return rgbaToPng(Buffer.from(img.data), img.width, img.height);
}

async function toRgba(input: Buffer): Promise<{ data: Buffer; width: number; height: number }> {
    const { data, info } = await sharpLib()(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
}

async function rgbaToPng(rgba: Buffer, width: number, height: number): Promise<Buffer> {
    return sharpLib()(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

/** RGB (no alpha) -> RGBA, so every decode path feeds sharp the same shape. */
function rgbaFromRgb(rgb: Buffer, width: number, height: number): Buffer {
    const out = Buffer.alloc(width * height * 4, 255);
    for (let p = 0; p < width * height; p += 1) {
        out[p * 4] = rgb[p * 3];
        out[p * 4 + 1] = rgb[p * 3 + 1];
        out[p * 4 + 2] = rgb[p * 3 + 2];
    }
    return out;
}

const pad4 = (n: number) => (n + 3) & ~3;

// --- BMP --------------------------------------------------------------------

/** Decode a BMP buffer (also used for the DIB payload inside an ICO). */
export function decodeBmp(buf: Buffer, dibOnly = false): { data: Buffer; width: number; height: number } {
    const base = dibOnly ? 0 : 14;
    if (!dibOnly) {
        if (buf.toString('ascii', 0, 2) !== 'BM') throw new Error('Not a BMP file (missing BM signature).');
    }
    const headerSize = buf.readUInt32LE(base);
    if (headerSize < 40) throw new Error(`Unsupported BMP header (${headerSize} bytes) - only BITMAPINFOHEADER and later.`);
    const width = buf.readInt32LE(base + 4);
    const rawHeight = buf.readInt32LE(base + 8);
    const height = Math.abs(rawHeight);
    const bottomUp = rawHeight > 0;
    const bpp = buf.readUInt16LE(base + 14);
    const compression = buf.readUInt32LE(base + 16);

    if (![1, 4, 8, 24, 32].includes(bpp)) throw new Error(`Unsupported BMP bit depth: ${bpp}`);
    if (compression !== 0 && compression !== 3) throw new Error(`Unsupported BMP compression: ${compression} (only BI_RGB / BI_BITFIELDS)`);

    let palette: Buffer | null = null;
    if (bpp <= 8) {
        const colorsUsed = buf.readUInt32LE(base + 28) || 1 << bpp;
        const start = base + headerSize;
        palette = buf.subarray(start, start + colorsUsed * 4);
    }
    // BI_BITFIELDS on a 40-byte header keeps the masks right after it.
    const maskBytes = compression === 3 && headerSize === 40 ? 12 : 0;
    const pixelStart = dibOnly
        ? headerSize + maskBytes + (palette ? (buf.readUInt32LE(base + 28) || 1 << bpp) * 4 : 0)
        : buf.readUInt32LE(10);

    const stride = pad4(Math.ceil((width * bpp) / 8));
    const out = Buffer.alloc(width * height * 4, 0);
    let opaque = true;

    for (let row = 0; row < height; row += 1) {
        const srcRow = pixelStart + (bottomUp ? height - 1 - row : row) * stride;
        for (let x = 0; x < width; x += 1) {
            const o = (row * width + x) * 4;
            if (bpp === 24) {
                const p = srcRow + x * 3;
                out[o] = buf[p + 2]; out[o + 1] = buf[p + 1]; out[o + 2] = buf[p]; out[o + 3] = 255;
            } else if (bpp === 32) {
                const p = srcRow + x * 4;
                out[o] = buf[p + 2]; out[o + 1] = buf[p + 1]; out[o + 2] = buf[p]; out[o + 3] = buf[p + 3];
                if (buf[p + 3] !== 0) opaque = false;
            } else {
                const bit = x * bpp;
                const byte = buf[srcRow + (bit >> 3)];
                const shift = 8 - bpp - (bit & 7);
                const index = (byte >> shift) & ((1 << bpp) - 1);
                const p = index * 4;
                if (!palette || p + 3 > palette.length) { out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 255; }
                else { out[o] = palette[p + 2]; out[o + 1] = palette[p + 1]; out[o + 2] = palette[p]; out[o + 3] = 255; }
            }
        }
    }
    // All-zero alpha across the whole image means XRGB, not a transparent image.
    if (bpp === 32 && opaque) for (let i = 3; i < out.length; i += 4) out[i] = 255;
    return { data: out, width, height };
}

/** Encode RGBA as a 24-bit BMP (or 32-bit when it actually has transparency). */
export function encodeBmp(rgba: Buffer, width: number, height: number): Buffer {
    let hasAlpha = false;
    for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) { hasAlpha = true; break; }
    const bpp = hasAlpha ? 32 : 24;
    const stride = pad4(width * (bpp / 8));
    const pixelBytes = stride * height;
    const header = Buffer.alloc(54);
    header.write('BM', 0, 'ascii');
    header.writeUInt32LE(54 + pixelBytes, 2);
    header.writeUInt32LE(54, 10);
    header.writeUInt32LE(40, 14);
    header.writeInt32LE(width, 18);
    header.writeInt32LE(height, 22); // positive = bottom-up
    header.writeUInt16LE(1, 26);
    header.writeUInt16LE(bpp, 28);
    header.writeUInt32LE(0, 30); // BI_RGB
    header.writeUInt32LE(pixelBytes, 34);
    header.writeInt32LE(2835, 38);
    header.writeInt32LE(2835, 42);

    const pixels = Buffer.alloc(pixelBytes, 0);
    for (let row = 0; row < height; row += 1) {
        const src = (height - 1 - row) * width * 4;
        const dst = row * stride;
        for (let x = 0; x < width; x += 1) {
            const s = src + x * 4;
            const d = dst + x * (bpp / 8);
            pixels[d] = rgba[s + 2]; pixels[d + 1] = rgba[s + 1]; pixels[d + 2] = rgba[s];
            if (bpp === 32) pixels[d + 3] = rgba[s + 3];
        }
    }
    return Buffer.concat([header, pixels]);
}

// --- ICO / CUR --------------------------------------------------------------

const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

async function encodeIco(input: Buffer, cur: boolean, opts: ConvertOptions): Promise<Buffer> {
    const requested = String(opts.sizes ?? '').trim();
    let sizes = requested
        ? requested.split(',').map((s) => parseInt(s.trim(), 10)).filter((n) => Number.isFinite(n) && n > 0 && n <= 256)
        : [];
    if (!sizes.length) {
        // Default: the sizes Windows actually asks for, never upscaled.
        const meta = await sharpLib()(input).metadata();
        const largest = Math.max(meta.width || 0, meta.height || 0);
        sizes = ICO_SIZES.filter((s) => s <= largest);
        if (!sizes.length) sizes = [ICO_SIZES[0]];
    }
    sizes = [...new Set(sizes)].sort((a, b) => a - b);

    const images: Buffer[] = [];
    for (const size of sizes) {
        images.push(await sharpLib()(input).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer());
    }

    const header = Buffer.alloc(6 + sizes.length * 16);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(cur ? 2 : 1, 2);
    header.writeUInt16LE(sizes.length, 4);
    let offset = header.length;
    for (let i = 0; i < sizes.length; i += 1) {
        const dir = 6 + i * 16;
        const size = sizes[i];
        header[dir] = size >= 256 ? 0 : size;
        header[dir + 1] = size >= 256 ? 0 : size;
        header[dir + 2] = 0; // palette size
        header[dir + 3] = 0;
        // CUR stores the hotspot where ICO stores planes/bit count.
        header.writeUInt16LE(cur ? 0 : 1, dir + 4);
        header.writeUInt16LE(cur ? 0 : 32, dir + 6);
        header.writeUInt32LE(images[i].length, dir + 8);
        header.writeUInt32LE(offset, dir + 12);
        offset += images[i].length;
    }
    return Buffer.concat([header, ...images]);
}

function decodeIco(buf: Buffer): { data: Buffer; width: number; height: number } {
    if (buf.length < 22) throw new Error('Not a valid ICO/CUR file.');
    const count = buf.readUInt16LE(4);
    if (!count) throw new Error('ICO contains no images.');
    let best: { size: number; payload: Buffer } | null = null;
    for (let i = 0; i < count; i += 1) {
        const dir = 6 + i * 16;
        if (dir + 16 > buf.length) break;
        const w = buf[dir] === 0 ? 256 : buf[dir];
        const h = buf[dir + 1] === 0 ? 256 : buf[dir + 1];
        const bytes = buf.readUInt32LE(dir + 8);
        const offset = buf.readUInt32LE(dir + 12);
        if (!bytes || offset + bytes > buf.length) continue;
        const payload = buf.subarray(offset, offset + bytes);
        // Same rule as Windows: the biggest image wins.
        if (!best || w * h > best.size) best = { size: w * h, payload };
    }
    if (!best) throw new Error('ICO has no readable image entry.');
    const payload = best.payload;
    if (payload.length > 8 && payload.readUInt32BE(0) === 0x89504e47) {
        // PNG payload: hand it back as-is, the caller re-decodes with sharp.
        return decodeIcoPng(payload);
    }
    return decodeBmp(payload, true);
}

/** PNG entries are passed straight through; this keeps the return shape uniform. */
function decodeIcoPng(png: Buffer): { data: Buffer; width: number; height: number } {
    // Width/height from the IHDR so the caller does not need sharp metadata.
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    return { data: png, width, height, png: true } as any;
}

// --- QOI --------------------------------------------------------------------

const QOI_OP_INDEX = 0x00;
const QOI_OP_DIFF = 0x40;
const QOI_OP_LUMA = 0x80;
// 0xc0 is the RUN opcode: its 6 low bits are the run length minus one.
const QOI_OP_RGB = 0xfe;
const QOI_OP_RGBA = 0xff;

export function decodeQoi(buf: Buffer): { data: Buffer; width: number; height: number } {
    if (buf.toString('ascii', 0, 4) !== 'qoif') throw new Error('Not a QOI file (missing qoif magic).');
    const width = buf.readUInt32BE(4);
    const height = buf.readUInt32BE(8);
    if (!width || !height || width > 20000 || height > 20000) throw new Error(`Implausible QOI dimensions: ${width}x${height}`);
    const out = Buffer.alloc(width * height * 4, 255);
    const index = new Int32Array(64); // packed r,g,b,a (one byte each)
    let r = 0, g = 0, b = 0, a = 255;
    let p = 14;
    let px = 0;
    const total = width * height;
    const hash = (rr: number, gg: number, bb: number, aa: number) => (rr * 3 + gg * 5 + bb * 7 + aa * 11) % 64;

    while (px < total) {
        if (p >= buf.length) throw new Error('QOI stream ended early.');
        const byte = buf[p++];
        if (byte === QOI_OP_RGB) { r = buf[p++]; g = buf[p++]; b = buf[p++]; }
        else if (byte === QOI_OP_RGBA) { r = buf[p++]; g = buf[p++]; b = buf[p++]; a = buf[p++]; }
        else if ((byte & 0xc0) === QOI_OP_INDEX) { const v = index[byte]; r = (v >> 24) & 255; g = (v >> 16) & 255; b = (v >> 8) & 255; a = v & 255; }
        else if ((byte & 0xc0) === QOI_OP_DIFF) {
            r = (r + ((byte >> 4) & 3) - 2) & 255;
            g = (g + ((byte >> 2) & 3) - 2) & 255;
            b = (b + (byte & 3) - 2) & 255;
        } else if ((byte & 0xc0) === QOI_OP_LUMA) {
            const b2 = buf[p++];
            const dg = (byte & 0x3f) - 32;
            r = (r + dg + ((b2 >> 4) & 0x0f) - 8) & 255;
            g = (g + dg) & 255;
            b = (b + dg + (b2 & 0x0f) - 8) & 255;
        } else {
            const run = (byte & 0x3f) + 1;
            for (let i = 0; i < run && px < total; i += 1) {
                const o = px * 4;
                out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = a;
                px += 1;
            }
            index[hash(r, g, b, a)] = (r << 24) | (g << 16) | (b << 8) | a;
            continue;
        }
        const o = px * 4;
        out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = a;
        index[hash(r, g, b, a)] = (r << 24) | (g << 16) | (b << 8) | a;
        px += 1;
    }
    return { data: out, width, height };
}

/**
 * Encode as QOI using only RGB/RGBA opcodes.
 *
 * The spec's INDEX/DIFF/LUMA/RUN tricks exist to shrink photographic images;
 * emitting the two literal opcodes is still a valid QOI file and keeps this
 * encoder something a reader can audit in one pass.
 */
export function encodeQoi(rgba: Buffer, width: number, height: number): Buffer {
    const header = Buffer.alloc(14);
    header.write('qoif', 0, 'ascii');
    header.writeUInt32BE(width, 4);
    header.writeUInt32BE(height, 8);
    header[12] = 4; // channels
    header[13] = 0; // sRGB
    const body: number[] = [];
    for (let i = 0; i < width * height; i += 1) {
        const o = i * 4;
        const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2], a = rgba[o + 3];
        if (a === 255) body.push(QOI_OP_RGB, r, g, b);
        else body.push(QOI_OP_RGBA, r, g, b, a);
    }
    body.push(0, 0, 0, 0, 0, 0, 1);
    return Buffer.concat([header, Buffer.from(body)]);
}

// --- Krita (KRA / KRZ) ------------------------------------------------------

async function kraToPng(input: Buffer): Promise<Buffer> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const JSZip: any = require('jszip');
    const zip: any = await JSZip.loadAsync(input);
    const candidates = ['mergedimage.png', 'preview.png'];
    for (const name of candidates) {
        const entry = zip.file(name) || Object.values(zip.files as Record<string, any>).find((f: any) => f.name?.toLowerCase().endsWith(name));
        if (entry) return await entry.async('nodebuffer');
    }
    throw new Error('Krita file has no mergedimage.png or preview.png - it may be saved without a merged image.');
}

// --- registration -----------------------------------------------------------

const DECODABLE = ['bmp', 'ico', 'cur', 'qoi', 'kra', 'krz', 'psd', 'rgb', 'rgba'];
const ENCODABLE = ['bmp', 'ico', 'cur', 'qoi', 'rgb', 'rgba'];

const OPTIONS = [
    { key: 'width', type: 'number' as const, description: 'Pixel width (REQUIRED for headerless rgb/rgba).', min: 1, max: 20000 },
    { key: 'height', type: 'number' as const, description: 'Pixel height (REQUIRED for headerless rgb/rgba).', min: 1, max: 20000 },
    { key: 'sizes', type: 'string' as const, description: 'ICO/CUR sizes as a comma list (default: the common Windows sizes up to the source size).' },
];

registerConverter({
    id: 'raster:decode',
    from: DECODABLE,
    to: ['png'],
    options: OPTIONS,
    run: async (input, from, _to, opts) => {
        if (from === 'rgb' || from === 'rgba') {
            // Headerless pixels: the geometry has to come from the caller.
            const width = Number(opts.width);
            const height = Number(opts.height);
            if (!width || !height) throw new Error('rgb/rgba has no header - pass options.width and options.height.');
            const channels = from === 'rgba' ? 4 : 3;
            const expected = width * height * channels;
            if (input.length < expected) throw new Error(`rgb/rgba is ${input.length} bytes, expected ${expected} for ${width}x${height}x${channels}.`);
            return rgbaToPng(
                channels === 4 ? input.subarray(0, expected) : rgbaFromRgb(input.subarray(0, expected), width, height),
                width,
                height,
            );
        }
        if (from === 'kra' || from === 'krz') return kraToPng(input);
        if (from === 'psd') return psdToPng(input);
        if (from === 'qoi') {
            const { data, width, height } = decodeQoi(input);
            return rgbaToPng(data, width, height);
        }
        if (from === 'bmp') {
            const { data, width, height } = decodeBmp(input);
            return rgbaToPng(data, width, height);
        }
        // ico / cur
        const decoded: any = decodeIco(input);
        if (decoded.png) return decoded.data as Buffer;
        return rgbaToPng(decoded.data, decoded.width, decoded.height);
    },
});

registerConverter({
    id: 'raster:encode',
    from: ['png', 'jpg', 'webp', 'avif', 'tiff', 'gif'],
    to: ENCODABLE,
    options: OPTIONS,
    run: async (input, _from, to, opts) => {
        if (to === 'ico' || to === 'cur') return encodeIco(input, to === 'cur', opts);
        const { data, width, height } = await toRgba(input);
        if (to === 'rgb' || to === 'rgba') {
            const channels = to === 'rgba' ? 4 : 3;
            const out = Buffer.alloc(width * height * channels);
            for (let p = 0; p < width * height; p += 1) {
                out[p * channels] = data[p * 4];
                out[p * channels + 1] = data[p * 4 + 1];
                out[p * channels + 2] = data[p * 4 + 2];
                if (channels === 4) out[p * channels + 3] = data[p * 4 + 3];
            }
            return out;
        }
        if (to === 'bmp') return encodeBmp(data, width, height);
        return encodeQoi(data, width, height);
    },
});
