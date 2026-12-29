/**
 * Container / plain-text formats that are one small header away from something
 * we already handle. No binary, no dependency beyond `jszip`:
 *
 *   icns           Apple icon container (entries are PNGs) -> png, and back
 *   cgbi-png       Apple's "PNG" with a CgBI chunk, raw deflate and BGRA
 *   har            HTTP Archive: just JSON
 *   sb3            Scratch 3 project: a zip with project.json
 *   mrpack         Modrinth modpack: a zip with modrinth.index.json
 *   gmd / gmd2     GameMaker project files: JSON
 *   hwpx           Hangul (Korean) document: a zip of XML sections
 */
import * as zlib from 'zlib';
import { registerConverter } from '../graph';

function sharpLib(): any {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('sharp');
}

function JSZipLib(): any {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('jszip');
}

// --- ICNS -------------------------------------------------------------------

/** OSType -> pixel size. Only the PNG-capable ones are read/written. */
const ICNS_TYPES: Array<[string, number]> = [
    ['icp4', 16],
    ['icp5', 32],
    ['icp6', 64],
    ['ic07', 128],
    ['ic08', 256],
    ['ic09', 512],
    ['ic10', 1024],
];

function icnsEntries(input: Buffer): Array<{ type: string; data: Buffer }> {
    if (input.toString('ascii', 0, 4) !== 'icns') throw new Error('Not an ICNS file (missing icns magic).');
    const entries: Array<{ type: string; data: Buffer }> = [];
    let offset = 8;
    while (offset + 8 <= input.length) {
        const type = input.toString('ascii', offset, offset + 4);
        const length = input.readUInt32BE(offset + 4);
        if (length < 8 || offset + length > input.length) break;
        entries.push({ type, data: input.subarray(offset + 8, offset + length) });
        offset += length;
    }
    return entries;
}

async function icnsToPng(input: Buffer): Promise<Buffer> {
    const entries = icnsEntries(input);
    if (!entries.length) throw new Error('ICNS has no entries.');
    // Prefer the biggest PNG entry; legacy 'it32'/'il32' entries are raw and rare.
    let best: Buffer | null = null;
    let bestSize = 0;
    for (const entry of entries) {
        if (entry.data.length < 8 || entry.data.readUInt32BE(0) !== 0x89504e47) continue;
        const size = ICNS_TYPES.find(([type]) => type === entry.type)?.[1] ?? entry.data.length;
        if (size >= bestSize) { best = entry.data; bestSize = size; }
    }
    if (!best) throw new Error('This ICNS holds no PNG entry (only legacy raw icons).');
    return best;
}

async function pngToIcns(input: Buffer): Promise<Buffer> {
    const meta = await sharpLib()(input).metadata();
    const largest = Math.max(meta.width || 0, meta.height || 0);
    const chosen = ICNS_TYPES.filter(([, size]) => size <= largest);
    if (!chosen.length) throw new Error('The source image is smaller than 16px - nothing to put in an ICNS.');
    const entries: Buffer[] = [];
    for (const [type, size] of chosen) {
        const png = await sharpLib()(input).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
        const header = Buffer.alloc(8);
        header.write(type, 0, 4, 'ascii');
        header.writeUInt32BE(png.length + 8, 4);
        entries.push(Buffer.concat([header, png]));
    }
    const body = Buffer.concat(entries);
    const header = Buffer.alloc(8);
    header.write('icns', 0, 4, 'ascii');
    header.writeUInt32BE(body.length + 8, 4);
    return Buffer.concat([header, body]);
}

// --- cgbi-png (Apple-optimised PNG) ----------------------------------------

/** Undo the five PNG scanline filters. */
function unfilter(raw: Buffer, width: number, height: number, bpp: number): Buffer {
    const stride = width * bpp;
    const out = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y += 1) {
        const filter = raw[y * (stride + 1)];
        const rowIn = y * (stride + 1) + 1;
        const rowOut = y * stride;
        for (let x = 0; x < stride; x += 1) {
            const value = raw[rowIn + x] ?? 0;
            const left = x >= bpp ? out[rowOut + x - bpp] : 0;
            const up = y > 0 ? out[rowOut - stride + x] : 0;
            const upLeft = y > 0 && x >= bpp ? out[rowOut - stride + x - bpp] : 0;
            let restored: number;
            switch (filter) {
                case 1: restored = value + left; break;
                case 2: restored = value + up; break;
                case 3: restored = value + ((left + up) >> 1); break;
                case 4: {
                    const p = left + up - upLeft;
                    const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
                    restored = value + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
                    break;
                }
                default: restored = value;
            }
            out[rowOut + x] = restored & 0xff;
        }
    }
    return out;
}

async function cgbiToPng(input: Buffer): Promise<Buffer> {
    if (input.readUInt32BE(0) !== 0x89504e47) throw new Error('Not a PNG (missing signature).');
    let offset = 8;
    let width = 0, height = 0, bitDepth = 8, colorType = 6, interlace = 0;
    let cgbi = false;
    const idat: Buffer[] = [];
    while (offset + 8 <= input.length) {
        const length = input.readUInt32BE(offset);
        const type = input.toString('ascii', offset + 4, offset + 8);
        const body = input.subarray(offset + 8, offset + 8 + length);
        if (type === 'CgBI') cgbi = true;
        else if (type === 'IHDR') {
            width = body.readUInt32BE(0);
            height = body.readUInt32BE(4);
            bitDepth = body[8];
            colorType = body[9];
            interlace = body[12];
        } else if (type === 'IDAT') idat.push(body);
        else if (type === 'IEND') break;
        offset += 12 + length;
    }
    if (!cgbi) throw new Error('This PNG has no CgBI chunk - convert it as a normal png.');
    if (!width || !height) throw new Error('CgBI PNG has no IHDR.');
    if (bitDepth !== 8 || interlace !== 0) throw new Error(`Unsupported CgBI PNG layout (depth ${bitDepth}, interlace ${interlace}).`);
    const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
    if (!bpp) throw new Error(`Unsupported CgBI colour type ${colorType}.`);

    // CgBI stores the deflate stream WITHOUT the zlib wrapper.
    const inflated = zlib.inflateRawSync(Buffer.concat(idat));
    const pixels = unfilter(inflated, width, height, bpp);
    const rgba = Buffer.alloc(width * height * 4, 255);
    for (let p = 0; p < width * height; p += 1) {
        const s = p * bpp;
        const o = p * 4;
        const b = pixels[s], g = pixels[s + 1], r = pixels[s + 2];
        const a = bpp === 4 ? pixels[s + 3] : 255;
        // CgBI is premultiplied BGRA; unpremultiply so it matches a normal PNG.
        const un = (v: number) => (a === 0 ? 0 : Math.min(255, Math.round((v * 255) / a)));
        rgba[o] = un(r); rgba[o + 1] = un(g); rgba[o + 2] = un(b); rgba[o + 3] = a;
    }
    return sharpLib()(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

// --- zip/JSON containers ----------------------------------------------------

async function zipJsonEntry(input: Buffer, candidates: string[], what: string): Promise<Buffer> {
    const zip: any = await JSZipLib().loadAsync(input);
    for (const name of candidates) {
        const entry = zip.file(name) || Object.values(zip.files as Record<string, any>).find((f: any) => String(f.name).toLowerCase() === name.toLowerCase());
        if (entry) {
            const text = await entry.async('string');
            // Re-serialize so the result is always a valid, pretty JSON file.
            return Buffer.from(JSON.stringify(JSON.parse(text), null, 2) + '\n', 'utf8');
        }
    }
    throw new Error(`${what} does not contain ${candidates.join(' or ')}.`);
}

/** HWPX sections -> readable HTML (the XML is mostly text runs). */
async function hwpxToHtml(input: Buffer): Promise<Buffer> {
    const zip: any = await JSZipLib().loadAsync(input);
    const sections = Object.keys(zip.files)
        .filter((name) => /^Contents\/section\d+\.xml$/i.test(name))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (!sections.length) throw new Error('This HWPX has no Contents/sectionN.xml - is it really a Hangul document?');
    const parts: string[] = [];
    for (const name of sections) {
        const xml = await zip.file(name).async('string');
        // Paragraphs are <hp:p>; keep their text, drop everything else.
        const paragraphs = [...xml.matchAll(/<hp:p\b[\s\S]*?<\/hp:p>/g)].map((m) => m[0]);
        const text = paragraphs
            .map((p) => [...p.matchAll(/<hp:t\b[^>]*>([\s\S]*?)<\/hp:t>/g)].map((t) => decodeXml(t[1])).join(''))
            .map((line) => line.trim())
            .filter(Boolean);
        parts.push(text.length ? text.map((line) => `<p>${escapeXml(line)}</p>`).join('\n') : '');
    }
    const html = `<!doctype html><meta charset="utf-8"><body>\n${parts.filter(Boolean).join('\n<hr/>\n')}\n</body>`;
    return Buffer.from(html, 'utf8');
}

function decodeXml(s: string): string {
    return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function escapeXml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// --- registration -----------------------------------------------------------

registerConverter({
    id: 'container:icns',
    from: ['icns'],
    to: ['png'],
    run: async (input) => icnsToPng(input),
});

registerConverter({
    id: 'container:icns',
    from: ['png', 'jpg', 'webp'],
    to: ['icns'],
    run: async (input) => pngToIcns(input),
});

registerConverter({
    id: 'container:cgbi',
    from: ['cgbi-png'],
    to: ['png'],
    run: async (input) => cgbiToPng(input),
});

registerConverter({
    id: 'container:har',
    from: ['har', 'gmd', 'gmd2'],
    to: ['json'],
    run: async (input) => {
        // HAR / GameMaker project files are plain JSON already: normalise them.
        const text = input.toString('utf8').replace(/^\uFEFF/, '');
        return Buffer.from(JSON.stringify(JSON.parse(text), null, 2) + '\n', 'utf8');
    },
});

registerConverter({
    id: 'container:sb3',
    from: ['sb3', 'mrpack'],
    to: ['json'],
    run: async (input, from) => (from === 'sb3'
        ? zipJsonEntry(input, ['project.json'], 'This Scratch project')
        : zipJsonEntry(input, ['modrinth.index.json'], 'This modpack')),
});

registerConverter({
    id: 'container:hwpx',
    from: ['hwpx'],
    to: ['html'],
    run: async (input) => hwpxToHtml(input),
});
