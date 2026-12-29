/**
 * Netpbm (pbm / pgm / ppm / pnm / pam) - the plainest image formats there are.
 *
 * p2r3/convert writes them through ImageMagick; they are simple enough (a magic
 * number, a header, raw samples) that a binary dependency would be silly. They
 * survive in fax/scan pipelines and in scientific tooling, which is exactly where
 * "convert this to something I can open" shows up.
 *
 * Supported: P1/P2/P3 (ASCII), P4/P5/P6 (binary), P7 (PAM). Writing uses 8-bit
 * samples with maxval 255, always the binary variant (P4/P5/P6/P7) because the
 * ASCII ones are 4x the size for no benefit.
 */
import { registerConverter } from '../graph';

interface Netpbm {
    kind: 'pbm' | 'pgm' | 'ppm' | 'pam';
    width: number;
    height: number;
    maxval: number;
    rgba: Buffer;
}

function sharpLib(): any {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('sharp');
}

/** Read the ASCII header tokens of P1-P6 (comments start with #). */
function readTokens(buf: Buffer, count: number, start: number): { tokens: string[]; offset: number } {
    const tokens: string[] = [];
    let i = start;
    while (tokens.length < count) {
        while (i < buf.length && /\s/.test(String.fromCharCode(buf[i]))) i += 1;
        if (buf[i] === 0x23) { // '#'
            while (i < buf.length && buf[i] !== 0x0a) i += 1;
            continue;
        }
        let token = '';
        while (i < buf.length && !/\s/.test(String.fromCharCode(buf[i]))) {
            token += String.fromCharCode(buf[i]);
            i += 1;
        }
        if (token) tokens.push(token);
        else break;
    }
    // One whitespace byte separates the header from the binary payload.
    while (i < buf.length && /\s/.test(String.fromCharCode(buf[i]))) i += 1;
    return { tokens, offset: i };
}

export function decodeNetpbm(input: Buffer): Netpbm {
    const magic = input.toString('ascii', 0, 2);
    if (!/^P[1-7]$/.test(magic)) throw new Error('Not a Netpbm file (expected P1..P7).');

    if (magic === 'P7') {
        // PAM: "P7\nWIDTH w\nHEIGHT h\nDEPTH d\nMAXVAL m\nTUPLTYPE ...\nENDHDR\n"
        const headerEnd = input.indexOf('ENDHDR');
        if (headerEnd < 0) throw new Error('PAM is missing ENDHDR.');
        const header = input.toString('ascii', 0, headerEnd);
        const get = (key: string) => {
            const m = new RegExp(`${key}\\s+(\\d+)`, 'i').exec(header);
            return m ? Number(m[1]) : 0;
        };
        const width = get('WIDTH');
        const height = get('HEIGHT');
        const depth = get('DEPTH');
        const maxval = get('MAXVAL') || 255;
        if (!width || !height || !depth) throw new Error('PAM header is incomplete.');
        let offset = headerEnd + 'ENDHDR'.length;
        while (offset < input.length && /\s/.test(String.fromCharCode(input[offset]))) offset += 1;
        const bytes = maxval > 255 ? 2 : 1;
        const channels = depth;
        const rgba = Buffer.alloc(width * height * 4, 255);
        for (let p = 0; p < width * height; p += 1) {
            const base = offset + p * channels * bytes;
            const sample = (c: number) => {
                if (bytes === 1) return input[base + c] ?? 0;
                return ((input[base + c * 2] ?? 0) << 8) | (input[base + c * 2 + 1] ?? 0);
            };
            const scale = (v: number) => (maxval === 255 ? v : Math.round((v / maxval) * 255));
            const o = p * 4;
            if (channels === 1) {
                const g = scale(sample(0));
                rgba[o] = g; rgba[o + 1] = g; rgba[o + 2] = g;
            } else {
                rgba[o] = scale(sample(0)); rgba[o + 1] = scale(sample(1)); rgba[o + 2] = scale(sample(2));
                if (channels >= 4) rgba[o + 3] = scale(sample(3));
            }
        }
        return { kind: 'pam', width, height, maxval, rgba };
    }

    const isBitmap = magic === 'P1' || magic === 'P4';
    const isGray = magic === 'P2' || magic === 'P5';
    const ascii = magic === 'P1' || magic === 'P2' || magic === 'P3';
    const need = isBitmap ? 2 : 3;
    const { tokens, offset } = readTokens(input, need, 2);
    const width = Number(tokens[0]);
    const height = Number(tokens[1]);
    const maxval = isBitmap ? 1 : Number(tokens[2] || 255);
    if (!width || !height) throw new Error('Netpbm header has no size.');

    const rgba = Buffer.alloc(width * height * 4, 255);
    const scale = (v: number) => (maxval <= 1 ? (v ? 0 : 255) : Math.round((v / maxval) * 255));

    if (isBitmap && !ascii) {
        // P4: rows are padded to a byte boundary, 1 bit per pixel, 1 = black.
        const stride = Math.ceil(width / 8);
        for (let y = 0; y < height; y += 1) {
            for (let x = 0; x < width; x += 1) {
                const byte = input[offset + y * stride + (x >> 3)] ?? 0;
                const bit = (byte >> (7 - (x & 7))) & 1;
                const o = (y * width + x) * 4;
                const v = bit ? 0 : 255;
                rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v;
            }
        }
        return { kind: 'pbm', width, height, maxval, rgba };
    }

    if (ascii) {
        const values = input.toString('ascii', offset).trim().split(/\s+/).map(Number);
        const channels = isGray || isBitmap ? 1 : 3;
        for (let p = 0; p < width * height; p += 1) {
            const o = p * 4;
            if (channels === 1) {
                const v = scale(values[p] ?? 0);
                rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v;
            } else {
                rgba[o] = scale(values[p * 3] ?? 0);
                rgba[o + 1] = scale(values[p * 3 + 1] ?? 0);
                rgba[o + 2] = scale(values[p * 3 + 2] ?? 0);
            }
        }
        return { kind: isBitmap ? 'pbm' : isGray ? 'pgm' : 'ppm', width, height, maxval, rgba };
    }

    // P5 / P6 binary.
    const bytes = maxval > 255 ? 2 : 1;
    const channels = isGray ? 1 : 3;
    for (let p = 0; p < width * height; p += 1) {
        const base = offset + p * channels * bytes;
        const sample = (c: number) => (bytes === 1
            ? (input[base + c] ?? 0)
            : ((input[base + c * 2] ?? 0) << 8) | (input[base + c * 2 + 1] ?? 0));
        const o = p * 4;
        if (channels === 1) {
            const v = scale(sample(0));
            rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v;
        } else {
            rgba[o] = scale(sample(0)); rgba[o + 1] = scale(sample(1)); rgba[o + 2] = scale(sample(2));
        }
    }
    return { kind: isGray ? 'pgm' : 'ppm', width, height, maxval, rgba };
}

/** RGBA -> the requested Netpbm variant (8-bit, binary). */
export function encodeNetpbm(rgba: Buffer, width: number, height: number, to: string): Buffer {
    // PNM is an umbrella name: pick gray when the image has no colour in it.
    let target = to;
    if (target === 'pnm') {
        let colourful = false;
        for (let i = 0; i < width * height && !colourful; i += 1) {
            const o = i * 4;
            if (Math.abs(rgba[o] - rgba[o + 1]) > 2 || Math.abs(rgba[o + 1] - rgba[o + 2]) > 2) colourful = true;
        }
        target = colourful ? 'ppm' : 'pgm';
    }

    if (target === 'pbm') {
        const stride = Math.ceil(width / 8);
        const body = Buffer.alloc(stride * height, 0);
        for (let y = 0; y < height; y += 1) {
            for (let x = 0; x < width; x += 1) {
                const o = (y * width + x) * 4;
                // Rounded like pgm, so the two encoders never disagree about a
                // pixel sitting exactly on the threshold.
                const luma = Math.round(0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2]);
                if (luma < 128) body[y * stride + (x >> 3)] |= 1 << (7 - (x & 7));
            }
        }
        return Buffer.concat([Buffer.from(`P4\n${width} ${height}\n`, 'ascii'), body]);
    }
    if (target === 'pgm') {
        const body = Buffer.alloc(width * height);
        for (let p = 0; p < width * height; p += 1) {
            const o = p * 4;
            body[p] = Math.round(0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2]);
        }
        return Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`, 'ascii'), body]);
    }
    if (target === 'pam') {
        const hasAlpha = (() => {
            for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) return true;
            return false;
        })();
        const depth = hasAlpha ? 4 : 3;
        const body = Buffer.alloc(width * height * depth);
        for (let p = 0; p < width * height; p += 1) {
            const o = p * 4;
            body[p * depth] = rgba[o];
            body[p * depth + 1] = rgba[o + 1];
            body[p * depth + 2] = rgba[o + 2];
            if (depth === 4) body[p * depth + 3] = rgba[o + 3];
        }
        const header = `P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH ${depth}\nMAXVAL 255\nTUPLTYPE ${depth === 4 ? 'RGB_ALPHA' : 'RGB'}\nENDHDR\n`;
        return Buffer.concat([Buffer.from(header, 'ascii'), body]);
    }
    // ppm (and anything else that reached here)
    const body = Buffer.alloc(width * height * 3);
    for (let p = 0; p < width * height; p += 1) {
        const o = p * 4;
        body[p * 3] = rgba[o];
        body[p * 3 + 1] = rgba[o + 1];
        body[p * 3 + 2] = rgba[o + 2];
    }
    return Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`, 'ascii'), body]);
}

const NETPBM = ['pbm', 'pgm', 'ppm', 'pnm', 'pam'];

registerConverter({
    id: 'netpbm',
    from: NETPBM,
    to: ['png'],
    run: async (input) => {
        const decoded = decodeNetpbm(input);
        // Every decoder path fills RGBA, so the raw buffer is always 4 channels.
        return sharpLib()(decoded.rgba, { raw: { width: decoded.width, height: decoded.height, channels: 4 } }).png().toBuffer();
    },
});

registerConverter({
    id: 'netpbm',
    from: ['png', 'jpg', 'webp', 'avif', 'tiff', 'gif'],
    to: NETPBM,
    run: async (input, _from, to) => {
        const { data, info } = await sharpLib()(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        return encodeNetpbm(data, info.width, info.height, to);
    },
});
