/**
 * Raw PCM samples <-> WAV.
 *
 * This is the family p2r3/convert calls `wavebreak`: a headerless pile of samples
 * with an extension that names the layout (`s16le`, `f32be`, ...). Sound tools
 * emit them, business integrations occasionally receive them, and without a
 * header nothing can play them.
 *
 * Everything goes through normalised Float64 samples, which is exactly what a
 * decoder does: read the integer with the declared width/endianness/signedness,
 * scale to [-1, 1], then quantise into the target. WAV gets the matching bit
 * depth (8/16/24/32-bit PCM, or IEEE float when the source was float), so a
 * round trip does not lose precision it never had.
 *
 * The RAW side has no header, so the sample rate and channel count CANNOT be
 * inferred - they come from the options, defaulting to 44100 Hz mono.
 */
import { registerConverter, type ConvertOptions } from '../graph';

interface SampleFormat {
    bits: 8 | 16 | 24 | 32 | 64;
    signed: boolean;
    float: boolean;
    little: boolean;
}

const SAMPLES: Record<string, SampleFormat> = {
    u8: { bits: 8, signed: false, float: false, little: true },
    s8: { bits: 8, signed: true, float: false, little: true },
    u16le: { bits: 16, signed: false, float: false, little: true },
    u16be: { bits: 16, signed: false, float: false, little: false },
    s16le: { bits: 16, signed: true, float: false, little: true },
    s16be: { bits: 16, signed: true, float: false, little: false },
    u24le: { bits: 24, signed: false, float: false, little: true },
    u24be: { bits: 24, signed: false, float: false, little: false },
    s24le: { bits: 24, signed: true, float: false, little: true },
    s24be: { bits: 24, signed: true, float: false, little: false },
    u32le: { bits: 32, signed: false, float: false, little: true },
    u32be: { bits: 32, signed: false, float: false, little: false },
    s32le: { bits: 32, signed: true, float: false, little: true },
    s32be: { bits: 32, signed: true, float: false, little: false },
    f32le: { bits: 32, signed: true, float: true, little: true },
    f32be: { bits: 32, signed: true, float: true, little: false },
    f64le: { bits: 64, signed: true, float: true, little: true },
    f64be: { bits: 64, signed: true, float: true, little: false },
};

const RAW = Object.keys(SAMPLES);

const OPTIONS = [
    { key: 'sampleRate', type: 'number' as const, description: 'Sample rate in Hz for headerless PCM input (default 44100).', default: 44100, min: 1000, max: 768000 },
    { key: 'channels', type: 'number' as const, description: 'Channel count for headerless PCM input (default 1).', default: 1, min: 1, max: 8 },
];

const clamp = (v: number) => (v > 1 ? 1 : v < -1 ? -1 : v);

/** Raw bytes -> normalised samples. */
export function decodePcm(buf: Buffer, fmt: SampleFormat): Float64Array {
    const bytes = fmt.bits / 8;
    const count = Math.floor(buf.length / bytes);
    const out = new Float64Array(count);
    for (let i = 0; i < count; i += 1) {
        const o = i * bytes;
        if (fmt.float) {
            if (fmt.bits === 32) out[i] = fmt.little ? buf.readFloatLE(o) : buf.readFloatBE(o);
            else out[i] = fmt.little ? buf.readDoubleLE(o) : buf.readDoubleBE(o);
            continue;
        }
        let v = 0;
        if (fmt.bits === 8) v = buf[o];
        else if (fmt.bits === 16) v = fmt.little ? buf.readInt16LE(o) : buf.readInt16BE(o);
        else if (fmt.bits === 24) {
            v = fmt.little
                ? buf[o] | (buf[o + 1] << 8) | (buf[o + 2] << 16)
                : (buf[o] << 16) | (buf[o + 1] << 8) | buf[o + 2];
            if (v & 0x800000) v -= 0x1000000;
        } else v = fmt.little ? buf.readInt32LE(o) : buf.readInt32BE(o);
        if (!fmt.signed) {
            // Unsigned samples sit around 1 << (bits - 1).
            v -= fmt.bits === 8 ? 128 : 2 ** (fmt.bits - 1);
        }
        out[i] = clamp(v / (fmt.bits === 8 ? 128 : 2 ** (fmt.bits - 1)));
    }
    return out;
}

/** Normalised samples -> raw bytes in the target layout. */
export function encodePcm(samples: Float64Array | number[], fmt: SampleFormat): Buffer {
    const bytes = fmt.bits / 8;
    const buf = Buffer.alloc(samples.length * bytes);
    const full = fmt.bits === 8 ? 128 : 2 ** (fmt.bits - 1);
    for (let i = 0; i < samples.length; i += 1) {
        const s = clamp(samples[i]);
        const o = i * bytes;
        if (fmt.float) {
            if (fmt.bits === 32) {
                if (fmt.little) buf.writeFloatLE(s, o); else buf.writeFloatBE(s, o);
            } else if (fmt.little) buf.writeDoubleLE(s, o);
            else buf.writeDoubleBE(s, o);
            continue;
        }
        let v = Math.round(s * full);
        if (v > full - 1) v = full - 1;
        if (v < -full) v = -full;
        if (!fmt.signed) v += full;
        if (fmt.bits === 8) buf[o] = v & 0xff;
        else if (fmt.bits === 16) {
            if (fmt.little) buf.writeInt16LE(v, o); else buf.writeInt16BE(v, o);
        }
        else if (fmt.bits === 24) {
            const u = v & 0xffffff;
            if (fmt.little) { buf[o] = u & 0xff; buf[o + 1] = (u >> 8) & 0xff; buf[o + 2] = (u >> 16) & 0xff; }
            else { buf[o] = (u >> 16) & 0xff; buf[o + 1] = (u >> 8) & 0xff; buf[o + 2] = u & 0xff; }
        } else if (fmt.little) buf.writeInt32LE(v, o);
        else buf.writeInt32BE(v, o);
    }
    return buf;
}

interface WavInfo {
    format: 'pcm' | 'float';
    channels: number;
    sampleRate: number;
    bits: number;
    data: Buffer;
}

/** Parse the chunks that matter; everything else is skipped by length. */
export function parseWav(buf: Buffer): WavInfo {
    if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
        throw new Error('Not a WAV file (expected RIFF/WAVE).');
    }
    let offset = 12;
    let fmt: { format: string; channels: number; sampleRate: number; bits: number } | null = null;
    let data: Buffer | null = null;
    while (offset + 8 <= buf.length) {
        const id = buf.toString('ascii', offset, offset + 4);
        const size = buf.readUInt32LE(offset + 4);
        const body = offset + 8;
        if (id === 'fmt ') {
            const audioFormat = buf.readUInt16LE(body);
            const channels = buf.readUInt16LE(body + 2);
            const sampleRate = buf.readUInt32LE(body + 4);
            const bits = buf.readUInt16LE(body + 14);
            // 0xFFFE = extensible: the real format is the first two bytes of the
            // sub-format GUID at the end of the chunk.
            const real = audioFormat === 0xfffe && size >= 40 ? buf.readUInt16LE(body + 24) : audioFormat;
            fmt = { format: real === 3 ? 'float' : 'pcm', channels, sampleRate, bits };
        } else if (id === 'data') {
            data = buf.subarray(body, Math.min(body + size, buf.length));
        }
        offset = body + size + (size % 2);
    }
    if (!fmt || !data) throw new Error('WAV is missing its fmt or data chunk.');
    return { format: fmt.format as 'pcm' | 'float', channels: fmt.channels, sampleRate: fmt.sampleRate, bits: fmt.bits, data };
}

/** Build a WAV around raw sample bytes. */
export function buildWav(data: Buffer, fmt: { format: 'pcm' | 'float'; channels: number; sampleRate: number; bits: number }): Buffer {
    const blockAlign = (fmt.channels * fmt.bits) / 8;
    const header = Buffer.alloc(44);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(36 + data.length, 4);
    header.write('WAVE', 8, 'ascii');
    header.write('fmt ', 12, 'ascii');
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(fmt.format === 'float' ? 3 : 1, 20);
    header.writeUInt16LE(fmt.channels, 22);
    header.writeUInt32LE(fmt.sampleRate, 24);
    header.writeUInt32LE(fmt.sampleRate * blockAlign, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(fmt.bits, 34);
    header.write('data', 36, 'ascii');
    header.writeUInt32LE(data.length, 40);
    return Buffer.concat([header, data]);
}

/** WAV bit depth that can hold a sample layout without lying about it. */
function wavDepth(fmt: SampleFormat): { bits: number; format: 'pcm' | 'float' } {
    if (fmt.float) return { bits: fmt.bits === 64 ? 64 : 32, format: 'float' };
    if (fmt.bits === 8) return { bits: fmt.signed ? 16 : 8, format: 'pcm' };
    return { bits: fmt.bits, format: 'pcm' };
}

function headerOf(input: Buffer, opts: ConvertOptions): { channels: number; sampleRate: number } {
    const channels = Math.max(1, Math.min(8, Number(opts.channels) || 1));
    const sampleRate = Math.max(1000, Math.min(768000, Number(opts.sampleRate) || 44100));
    void input;
    return { channels, sampleRate };
}

registerConverter({
    id: 'pcm:wav',
    from: RAW,
    to: ['wav'],
    options: OPTIONS,
    run: async (input, from, _to, opts) => {
        const fmt = SAMPLES[from];
        const samples = decodePcm(input, fmt);
        const depth = wavDepth(fmt);
        const head = headerOf(input, opts);
        // Re-encode at the WAV depth so 8-bit signed and unsigned 16/24/32 land
        // on a container that can actually represent them.
        const outFmt: SampleFormat = depth.format === 'float'
            ? { bits: depth.bits as 32 | 64, signed: true, float: true, little: true }
            : { bits: depth.bits as 8 | 16 | 24 | 32, signed: depth.bits !== 8, float: false, little: true };
        const data = encodePcm(samples, outFmt);
        return buildWav(data, { format: depth.format, channels: head.channels, sampleRate: head.sampleRate, bits: depth.bits });
    },
});

registerConverter({
    id: 'pcm:wav',
    from: ['wav'],
    to: RAW,
    options: OPTIONS,
    run: async (input, _from, to) => {
        const wav = parseWav(input);
        const target = SAMPLES[to];
        // The WAV tells us the real layout; the raw target may be a different
        // width/endianness, which is exactly the conversion.
        const sourceFmt: SampleFormat = {
            bits: wav.bits as SampleFormat['bits'],
            signed: wav.format === 'float' || wav.bits !== 8,
            float: wav.format === 'float',
            little: true,
        };
        const samples = decodePcm(wav.data, sourceFmt);
        return encodePcm(samples, target);
    },
});
