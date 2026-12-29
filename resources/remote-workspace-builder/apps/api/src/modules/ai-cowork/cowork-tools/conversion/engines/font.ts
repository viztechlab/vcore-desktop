/**
 * Fonts: TTF/OTF <-> WOFF/WOFF2.
 *
 * All four are the SAME sfnt tables in different wrappers:
 *   - TTF (glyf outlines) and OTF (CFF outlines) are bare sfnt containers.
 *   - WOFF is sfnt with the tables zlib-compressed and a directory that says so.
 *   - WOFF2 is that plus brotli and a table transform - which is why WOFF2 is
 *     delegated to `wawoff2` (the reference implementation, compiled to wasm)
 *     instead of being hand-rolled.
 *
 * A .ttf and a .otf are NOT interchangeable: the outline format is inside the
 * tables (glyf vs CFF ), so converting between them is a font compiler's job.
 * Asking for otf from a TrueType font fails with a message that says exactly
 * that, instead of writing a file whose extension lies.
 */
import * as zlib from 'zlib';
import { registerConverter } from '../graph';
import { REQUIREMENTS } from '../requirements';

interface TableRecord {
    tag: string;
    checksum: number;
    offset: number;
    length: number;
}

/** Read the sfnt offset table + directory. */
function readSfntTables(sfnt: Buffer): { flavour: number; records: TableRecord[] } {
    if (sfnt.length < 12) throw new Error('Not a font: file is too short.');
    const flavour = sfnt.readUInt32BE(0);
    const numTables = sfnt.readUInt16BE(4);
    const records: TableRecord[] = [];
    for (let i = 0; i < numTables; i += 1) {
        const o = 12 + i * 16;
        if (o + 16 > sfnt.length) throw new Error('Not a font: truncated table directory.');
        records.push({
            tag: sfnt.toString('ascii', o, o + 4),
            checksum: sfnt.readUInt32BE(o + 4),
            offset: sfnt.readUInt32BE(o + 8),
            length: sfnt.readUInt32BE(o + 12),
        });
    }
    return { flavour, records };
}

function tableData(sfnt: Buffer, record: TableRecord): Buffer {
    return sfnt.subarray(record.offset, record.offset + record.length);
}

/** Assemble a bare sfnt from table payloads, in the order given. */
function buildSfnt(flavour: number, tables: Array<{ tag: string; checksum: number; data: Buffer }>): Buffer {
    const numTables = tables.length;
    const entrySelector = Math.floor(Math.log2(numTables));
    const searchRange = 16 * 2 ** entrySelector;
    const header = Buffer.alloc(12);
    header.writeUInt32BE(flavour >>> 0, 0);
    header.writeUInt16BE(numTables, 4);
    header.writeUInt16BE(searchRange, 6);
    header.writeUInt16BE(entrySelector, 8);
    header.writeUInt16BE(16 * numTables - searchRange, 10);

    const directory = Buffer.alloc(16 * numTables);
    const bodies: Buffer[] = [];
    let offset = 12 + 16 * numTables;
    tables.forEach((table, i) => {
        const o = i * 16;
        directory.write(table.tag, o, 4, 'ascii');
        directory.writeUInt32BE(table.checksum >>> 0, o + 4);
        directory.writeUInt32BE(offset, o + 8);
        directory.writeUInt32BE(table.data.length, o + 12);
        const padded = Buffer.alloc((table.data.length + 3) & ~3, 0);
        table.data.copy(padded);
        bodies.push(padded);
        offset += padded.length;
    });
    return Buffer.concat([header, directory, ...bodies]);
}

/** WOFF -> sfnt. */
export function woffToSfnt(woff: Buffer): Buffer {
    if (woff.toString('ascii', 0, 4) !== 'wOFF') throw new Error('Not a WOFF file (missing wOFF signature).');
    const flavour = woff.readUInt32BE(4);
    const numTables = woff.readUInt16BE(12);
    const tables: Array<{ tag: string; checksum: number; data: Buffer }> = [];
    for (let i = 0; i < numTables; i += 1) {
        const o = 44 + i * 20;
        const tag = woff.toString('ascii', o, o + 4);
        const offset = woff.readUInt32BE(o + 4);
        const compLength = woff.readUInt32BE(o + 8);
        const origLength = woff.readUInt32BE(o + 12);
        const checksum = woff.readUInt32BE(o + 16);
        if (offset + compLength > woff.length) throw new Error(`WOFF table ${tag} points outside the file.`);
        const raw = woff.subarray(offset, offset + compLength);
        const data = compLength < origLength ? zlib.inflateSync(raw) : raw;
        if (data.length !== origLength) throw new Error(`WOFF table ${tag} is ${data.length} bytes, expected ${origLength}.`);
        tables.push({ tag, checksum, data });
    }
    return buildSfnt(flavour, tables);
}

/** sfnt -> WOFF (zlib per table, kept raw when compressing makes it bigger). */
export function sfntToWoff(sfnt: Buffer): Buffer {
    const { flavour, records } = readSfntTables(sfnt);
    const entries = records.map((record) => {
        const raw = tableData(sfnt, record);
        const deflated = zlib.deflateSync(raw);
        const useDeflate = deflated.length < raw.length;
        return {
            tag: record.tag,
            checksum: record.checksum,
            origLength: raw.length,
            data: useDeflate ? deflated : raw,
        };
    });

    const header = Buffer.alloc(44);
    const directory = Buffer.alloc(entries.length * 20);
    let offset = 44 + entries.length * 20;
    const bodies: Buffer[] = [];
    entries.forEach((entry, i) => {
        const o = i * 20;
        directory.write(entry.tag, o, 4, 'ascii');
        directory.writeUInt32BE(offset, o + 4);
        directory.writeUInt32BE(entry.data.length, o + 8);
        directory.writeUInt32BE(entry.origLength, o + 12);
        directory.writeUInt32BE(entry.checksum >>> 0, o + 16);
        const padded = Buffer.alloc((entry.data.length + 3) & ~3, 0);
        entry.data.copy(padded);
        bodies.push(padded);
        offset += padded.length;
    });
    const total = offset;

    header.write('wOFF', 0, 'ascii');
    header.writeUInt32BE(flavour >>> 0, 4);
    header.writeUInt32BE(total, 8);
    header.writeUInt16BE(entries.length, 12);
    header.writeUInt16BE(0, 14);
    header.writeUInt32BE(12 + 16 * entries.length + bodies.reduce((n, b) => n + b.length, 0), 16);
    return Buffer.concat([header, directory, ...bodies]);
}

function fontFlavour(sfnt: Buffer): 'ttf' | 'otf' {
    const { records } = readSfntTables(sfnt);
    if (records.some((r) => r.tag === 'glyf')) return 'ttf';
    if (records.some((r) => r.tag === 'CFF ' || r.tag === 'CFF2')) return 'otf';
    // Bitmap-only fonts are rare; they are still sfnt, and .ttf is the safer name.
    return 'ttf';
}

function assertFlavour(sfnt: Buffer, target: string): void {
    const actual = fontFlavour(sfnt);
    if (actual !== target) {
        throw new Error(
            `This font uses ${actual === 'ttf' ? 'TrueType (glyf)' : 'OpenType (CFF)'} outlines, so it cannot be written as .${target}. ` +
            `Convert to .${actual} instead - wrapper formats (woff/woff2) do not change the outlines.`,
        );
    }
}

function wawoff2(): any {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('wawoff2');
}

// WOFF is a zlib container, so it needs nothing beyond Node. WOFF2 needs the
// brotli + transform implementation (wawoff2), which is why the two directions
// are separate converters: a missing wawoff2 must not disable WOFF.
registerConverter({
    id: 'font:woff',
    from: ['ttf', 'otf'],
    to: ['woff'],
    run: async (input) => sfntToWoff(input),
});

registerConverter({
    id: 'font:woff',
    from: ['woff'],
    to: ['ttf', 'otf'],
    run: async (input, _from, to) => {
        const sfnt = woffToSfnt(input);
        assertFlavour(sfnt, to);
        return sfnt;
    },
});

registerConverter({
    id: 'font:woff2',
    from: ['ttf', 'otf'],
    to: ['woff2'],
    requires: [REQUIREMENTS.wawoff2],
    run: async (input) => Buffer.from(await wawoff2().compress(input)),
});

registerConverter({
    id: 'font:woff2',
    from: ['woff2'],
    to: ['ttf', 'otf'],
    requires: [REQUIREMENTS.wawoff2],
    run: async (input, _from, to) => {
        const sfnt = Buffer.from(await wawoff2().decompress(input));
        assertFlavour(sfnt, to);
        return sfnt;
    },
});
