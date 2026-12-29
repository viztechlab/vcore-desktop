/**
 * Structured data: json / jsonl / yaml / xml / csv / tsv / toml / ini / xlsx.
 *
 * Everything goes through ONE canonical value tree (plain JS objects, arrays
 * and scalars), exactly like the pandoc handler in p2r3/convert: each format
 * knows how to parse into the tree and how to serialize out of it, so the
 * matrix is N + N edges instead of N * N converters.
 *
 * The tree is carried between hops as JSON text - cheap, in memory, and it makes
 * the graph engine the only place that decides routing (csv -> xlsx is
 * csv -> json -> xlsx).
 */
import { registerConverter, type ConvertOptions } from '../graph';

// --- csv / tsv --------------------------------------------------------------

/** RFC 4180 parse: quotes, doubled quotes and embedded newlines all survive. */
export function parseDelimited(text: string, delimiter: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let inQuotes = false;
    let i = 0;
    // A BOM would otherwise end up inside the first header cell.
    const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    while (i < src.length) {
        const c = src[i];
        if (inQuotes) {
            if (c === '"') {
                if (src[i + 1] === '"') { field += '"'; i += 2; continue; }
                inQuotes = false; i += 1; continue;
            }
            field += c; i += 1; continue;
        }
        if (c === '"') { inQuotes = true; i += 1; continue; }
        if (c === delimiter) { row.push(field); field = ''; i += 1; continue; }
        if (c === '\r') { i += 1; continue; }
        if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i += 1; continue; }
        field += c; i += 1;
    }
    if (field.length || row.length) { row.push(field); rows.push(row); }
    return rows.filter((r) => r.length > 1 || (r[0] ?? '').trim() !== '');
}

/** Remove // and block comments plus trailing commas, leaving strings intact. */
function stripJsonComments(src: string): string {
    let out = '';
    let i = 0;
    let inString = false;
    let quote = '';
    while (i < src.length) {
        const c = src[i];
        const next = src[i + 1];
        if (inString) {
            out += c;
            if (c === '\\') { out += next ?? ''; i += 2; continue; }
            if (c === quote) inString = false;
            i += 1;
            continue;
        }
        if (c === '"' || c === "'") { inString = true; quote = c; out += c; i += 1; continue; }
        if (c === '/' && next === '/') { while (i < src.length && src[i] !== '\n') i += 1; continue; }
        if (c === '/' && next === '*') {
            i += 2;
            while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
            i += 2;
            continue;
        }
        out += c;
        i += 1;
    }
    // Trailing commas before } or ] (a comma inside a string was already copied
    // verbatim and cannot appear right before a brace there).
    return out.replace(/,\s*([}\]])/g, '$1');
}

/** Cell text -> number / boolean / null, keeping "007" and "1.2.3" as strings. */
function inferScalar(raw: string): unknown {
    const v = raw.trim();
    if (v === '') return null;
    if (v === 'true') return true;
    if (v === 'false') return false;
    if (v === 'null') return null;
    if (/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(v)) {
        const n = Number(v);
        if (Number.isFinite(n)) return n;
    }
    return v;
}

function rowsToObjects(rows: string[][]): unknown[] {
    if (!rows.length) return [];
    const header = rows[0].map((h, i) => {
        const name = String(h ?? '').trim();
        return name || `column_${i + 1}`;
    });
    // Duplicate headers would silently overwrite each other in an object.
    const seen = new Map<string, number>();
    const keys = header.map((h) => {
        const n = (seen.get(h) ?? 0) + 1;
        seen.set(h, n);
        return n === 1 ? h : `${h}_${n}`;
    });
    return rows.slice(1).map((r) => {
        const obj: Record<string, unknown> = {};
        for (let i = 0; i < keys.length; i += 1) obj[keys[i]] = inferScalar(String(r[i] ?? ''));
        return obj;
    });
}

function escapeCell(v: unknown, delimiter: string): string {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /["\r\n]/.test(s) || s.includes(delimiter) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Value tree -> rows (arrays) for a delimited or spreadsheet target. */
function toRows(value: unknown): unknown[][] {
    if (Array.isArray(value)) {
        if (!value.length) return [];
        if (Array.isArray(value[0])) return value as unknown[][];
        if (typeof value[0] !== 'object' || value[0] === null) {
            return [['value'], ...value.map((v) => [v as unknown])];
        }
        const keys: string[] = [];
        for (const row of value) {
            if (row && typeof row === 'object') {
                for (const k of Object.keys(row as Record<string, unknown>)) {
                    if (!keys.includes(k)) keys.push(k);
                }
            }
        }
        const out: unknown[][] = [keys];
        for (const row of value) {
            out.push(keys.map((k) => (row && typeof row === 'object' ? (row as any)[k] : null)));
        }
        return out;
    }
    if (value && typeof value === 'object') {
        // { rows: [...] } / { data: [...] } / the single array a caller wrapped.
        const arrays = Object.entries(value as Record<string, unknown>).filter(([, v]) => Array.isArray(v));
        if (arrays.length === 1) return toRows(arrays[0][1]);
        const entries = Object.entries(value as Record<string, unknown>);
        return [['key', 'value'], ...entries.map(([k, v]) => [k, v])];
    }
    return [['value'], [value as unknown]];
}

function serializeDelimited(value: unknown, delimiter: string): string {
    const rows = toRows(value);
    if (!rows.length) return '';
    return rows.map((r) => r.map((c) => escapeCell(c, delimiter)).join(delimiter)).join('\r\n') + '\r\n';
}

// --- value tree parsers -----------------------------------------------------

type Mapper = (input: string, opts: ConvertOptions) => unknown;

const PARSERS: Record<string, Mapper> = {
    json: (input) => JSON.parse(input.charCodeAt(0) === 0xfeff ? input.slice(1) : input),
    jsonl: (input) => input.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => JSON.parse(l)),
    yaml: (input) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const yaml: any = require('js-yaml');
        const out = yaml.load(input);
        return out === undefined ? null : out;
    },
    xml: (input) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { XMLParser } = require('fast-xml-parser');
        return new XMLParser({
            ignoreAttributes: false,
            attributeNamePrefix: '@_',
            textNodeName: '#text',
            parseTagValue: true,
            parseAttributeValue: true,
            trimValues: true,
            allowBooleanAttributes: true,
        }).parse(input);
    },
    csv: (input, opts) => rowsToObjects(parseDelimited(input, opts.delimiter || ',')),
    tsv: (input, opts) => rowsToObjects(parseDelimited(input, opts.delimiter || '\t')),
    toml: (input) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const toml: any = require('smol-toml');
        return toml.parse(input);
    },
    json5: (input) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const JSON5: any = require('json5');
        return JSON5.parse(input);
    },
    // jsonc is JSON with comments and trailing commas: strip both, then the
    // normal parser handles it (no dependency, and the scanner respects
    // strings so a // inside a URL is not a comment).
    jsonc: (input) => JSON.parse(stripJsonComments(input)),
    ini: (input) => {
        const root: Record<string, unknown> = {};
        let section: Record<string, unknown> = root;
        for (const raw of input.split(/\r?\n/)) {
            const line = raw.trim();
            if (!line || line.startsWith(';') || line.startsWith('#')) continue;
            const head = /^\[(.+)]$/.exec(line);
            if (head) {
                const name = head[1].trim();
                const bucket: Record<string, unknown> = {};
                root[name] = bucket;
                section = bucket;
                continue;
            }
            const eq = line.indexOf('=');
            if (eq < 0) continue;
            const key = line.slice(0, eq).trim();
            if (!key) continue;
            section[key] = inferScalar(line.slice(eq + 1));
        }
        return root;
    },
};

function readWorkbook(input: Buffer, opts: ConvertOptions): unknown {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const XLSX: any = require('@saadeh/xlsx');
    const wb = XLSX.read(input, { type: 'buffer', cellDates: true });
    const names: string[] = opts.sheet
        ? (wb.SheetNames as string[]).filter((n) => n.toLowerCase() === String(opts.sheet).toLowerCase())
        : (wb.SheetNames as string[]);
    if (!names.length) throw new Error(`Sheet not found: ${opts.sheet}. Available: ${(wb.SheetNames as string[]).join(', ')}`);
    const sheets: Record<string, unknown> = {};
    for (const n of names) {
        sheets[n] = XLSX.utils.sheet_to_json(wb.Sheets[n], { defval: null, raw: true });
    }
    return names.length === 1 ? sheets[names[0]] : sheets;
}

// --- value tree serializers -------------------------------------------------

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);

const SERIALIZERS: Record<string, (value: unknown, opts: ConvertOptions) => Buffer> = {
    json: (value) => Buffer.from(JSON.stringify(value ?? null, null, 2) + '\n', 'utf8'),
    jsonl: (value) => {
        const rows = Array.isArray(value) ? value : [value];
        return Buffer.from(rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    },
    yaml: (value) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const yaml: any = require('js-yaml');
        return Buffer.from(yaml.dump(value ?? null, { lineWidth: 120, noRefs: true, sortKeys: false }), 'utf8');
    },
    xml: (value) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { XMLBuilder } = require('fast-xml-parser');
        const builder = new XMLBuilder({
            ignoreAttributes: false,
            attributeNamePrefix: '@_',
            textNodeName: '#text',
            format: true,
            indentBy: '  ',
            suppressEmptyNode: true,
        });
        // A document needs ONE root: keep an existing single-key object as-is,
        // otherwise wrap (arrays have no root tag of their own).
        const doc = isPlainObject(value) && Object.keys(value).length === 1 ? value : { root: value ?? null };
        return Buffer.from(builder.build(doc), 'utf8');
    },
    csv: (value, opts) => Buffer.from(serializeDelimited(value, opts.delimiter || ','), 'utf8'),
    tsv: (value, opts) => Buffer.from(serializeDelimited(value, opts.delimiter || '\t'), 'utf8'),
    json5: (value) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const JSON5: any = require('json5');
        return Buffer.from(JSON5.stringify(value ?? null, null, 2) + '\n', 'utf8');
    },
    // A JSONC file IS valid JSON: the comment-tolerant reader is the input side.
    jsonc: (value) => Buffer.from(JSON.stringify(value ?? null, null, 2) + '\n', 'utf8'),
    bson: (value) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { serialize } = require('bson');
        // BSON has no top-level array or scalar: wrap it so the tree survives.
        const doc = isPlainObject(value) ? value : { value: value ?? null };
        return Buffer.from(serialize(doc));
    },
    toml: (value) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const toml: any = require('smol-toml');
        const doc = isPlainObject(value) ? value : { items: value ?? null };
        return Buffer.from(toml.stringify(doc as any) + '\n', 'utf8');
    },
    ini: (value) => {
        const lines: string[] = [];
        const obj = isPlainObject(value) ? value : { value };
        const scalars: Array<[string, unknown]> = [];
        const sections: Array<[string, Record<string, unknown>]> = [];
        for (const [k, v] of Object.entries(obj)) {
            if (isPlainObject(v)) sections.push([k, v]); else scalars.push([k, v]);
        }
        for (const [k, v] of scalars) lines.push(`${k} = ${v === null || v === undefined ? '' : String(v)}`);
        for (const [name, body] of sections) {
            if (lines.length) lines.push('');
            lines.push(`[${name}]`);
            for (const [k, v] of Object.entries(body)) lines.push(`${k} = ${v === null || v === undefined ? '' : String(v)}`);
        }
        return Buffer.from(lines.join('\n') + '\n', 'utf8');
    },
    xlsx: (value) => writeWorkbook(value),
};

function writeWorkbook(value: unknown): Buffer {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const XLSX: any = require('@saadeh/xlsx');
    const wb = XLSX.utils.book_new();
    const tables: Array<[string, unknown]> = [];
    if (Array.isArray(value)) tables.push(['Sheet1', value]);
    else if (isPlainObject(value)) {
        for (const [k, v] of Object.entries(value)) tables.push([k, v]);
    } else tables.push(['Sheet1', [value]]);

    let sheets = 0;
    for (const [name, rows] of tables) {
        const grid = Array.isArray(rows) ? rows : [rows];
        const ws = Array.isArray(grid[0])
            ? XLSX.utils.aoa_to_sheet(grid as unknown[][])
            : XLSX.utils.json_to_sheet(grid as Record<string, unknown>[]);
        // Excel rejects a sheet name over 31 chars, and a workbook needs one.
        const safe = String(name || `Sheet${sheets + 1}`).replace(/[\\/?*[\]:]/g, '-').slice(0, 31) || `Sheet${sheets + 1}`;
        XLSX.utils.book_append_sheet(wb, ws, sheets === 0 ? safe : `${safe}`.slice(0, 31));
        sheets += 1;
    }
    if (!sheets) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[]]), 'Sheet1');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

// --- registration -----------------------------------------------------------
//
// Registered BEFORE the office engine, so csv <-> xlsx resolves through the
// value tree here instead of shelling out to LibreOffice.

/** The two edges worth naming: a spreadsheet is what people mean by "csv". */
registerConverter({
    id: 'data:sheet',
    from: ['csv', 'tsv'],
    to: ['xlsx'],
    run: async (input, from, _to, opts) => {
        const delimiter = opts.delimiter || (from === 'tsv' ? '\t' : ',');
        return writeWorkbook(rowsToObjects(parseDelimited(input.toString('utf8'), delimiter)));
    },
});

registerConverter({
    id: 'data:sheet',
    from: ['xlsx'],
    to: ['csv', 'tsv'],
    run: async (input, _from, to, opts) => {
        const delimiter = opts.delimiter || (to === 'tsv' ? '\t' : ',');
        let value = readWorkbook(input, opts);
        // A multi-sheet workbook cannot become ONE csv, so the first sheet wins
        // (an explicit `sheet` option picks a different one).
        if (isPlainObject(value) && !Array.isArray(value)) {
            value = Object.values(value).find((v) => Array.isArray(v)) ?? value;
        }
        return Buffer.from(serializeDelimited(value, delimiter), 'utf8');
    },
});

const DATA_FORMATS = ['json', 'jsonl', 'yaml', 'xml', 'csv', 'tsv', 'toml', 'ini', 'json5', 'jsonc', 'bson', 'xlsx'] as const;

for (const fmt of DATA_FORMATS) {
    registerConverter({
        id: `data:${fmt}`,
        from: [fmt],
        to: ['json'],
        run: async (input, from, _to, opts) => {
            // xlsx and bson are BINARY: they read the buffer directly. Every
            // other format is text and reaches its parser as UTF-8 (passing a
            // UTF-8 string to BSON.deserialize corrupts it outright).
            let value: unknown;
            if (from === 'xlsx') {
                value = readWorkbook(input, opts);
            } else if (from === 'bson') {
                // eslint-disable-next-line @typescript-eslint/no-require-imports
                const { deserialize } = require('bson');
                value = deserialize(input);
            } else {
                const parser = PARSERS[from];
                if (!parser) throw new Error(`No ${from} parser.`);
                value = parser(input.toString('utf8'), opts);
            }
            return Buffer.from(JSON.stringify(value ?? null, null, 2) + '\n', 'utf8');
        },
    });
    if (fmt === 'json') continue;
    registerConverter({
        id: `data:to-${fmt}`,
        from: ['json'],
        to: [fmt],
        run: async (input, _from, to, opts) => {
            const serialize = SERIALIZERS[to];
            if (!serialize) throw new Error(`No ${to} writer.`);
            const value = JSON.parse(input.toString('utf8'));
            return serialize(value, opts);
        },
    });
}
