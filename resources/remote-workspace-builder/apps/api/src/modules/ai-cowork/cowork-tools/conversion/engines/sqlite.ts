/**
 * SQLite: a database file -> JSON/CSV, and JSON/CSV -> a database file.
 *
 * Uses Node's built-in `node:sqlite` (Node 22+), so there is no native module to
 * build and no install step: the driver ships with the runtime.
 *
 * A multi-table database becomes an object keyed by table name; a single-table
 * one becomes a plain array, which is what people expect from "sqlite to json".
 * When a target can only hold one table (CSV), `sheet` picks it, otherwise the
 * first table in creation order wins.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { registerConverter, type ConvertOptions } from '../graph';

function sqlite(): any {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('node:sqlite');
}

/** node:sqlite can hand back BigInt for large integers; JSON cannot hold them. */
function sanitizeRow(row: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
        if (typeof v === 'bigint') out[k] = Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
        else if (v instanceof Uint8Array) out[k] = Buffer.from(v).toString('base64');
        else out[k] = v;
    }
    return out;
}

function quoteIdent(name: string): string {
    return '"' + String(name).replace(/"/g, '""') + '"';
}

function listTables(db: any): string[] {
    const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all();
    return rows.map((r: any) => String(r.name));
}

function withDatabase<T>(input: Buffer, fn: (db: any) => T): T {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcore-sqlite-'));
    const file = path.join(dir, 'input.sqlite');
    try {
        fs.writeFileSync(file, input);
        const db = new (sqlite().DatabaseSync)(file);
        try {
            return fn(db);
        } finally {
            try { db.close(); } catch { /* already closed */ }
        }
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* windows lock */ }
    }
}

function readAllTables(input: Buffer, opts: ConvertOptions): unknown {
    return withDatabase(input, (db) => {
        const tables = listTables(db);
        if (!tables.length) throw new Error('That SQLite file has no tables.');
        const only = opts.sheet ? tables.filter((t) => t.toLowerCase() === String(opts.sheet).toLowerCase()) : tables;
        if (!only.length) throw new Error(`Table not found: ${String(opts.sheet)}. Available: ${tables.join(', ')}`);
        const out: Record<string, unknown> = {};
        for (const table of only) {
            out[table] = db.prepare(`SELECT * FROM ${quoteIdent(table)}`).all().map(sanitizeRow);
        }
        return only.length === 1 ? out[only[0]] : out;
    });
}

/** Value tree -> a database file (one table per array, or one table for an array). */
function writeDatabase(value: unknown, opts: ConvertOptions): Buffer {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcore-sqlite-out-'));
    const file = path.join(dir, 'output.sqlite');
    try {
        const db = new (sqlite().DatabaseSync)(file);
        try {
            const tables: Array<[string, Array<Record<string, unknown>>]> = [];
            if (Array.isArray(value)) {
                tables.push([String(opts.sheet || 'data'), value as Array<Record<string, unknown>>]);
            } else if (value && typeof value === 'object') {
                for (const [name, rows] of Object.entries(value as Record<string, unknown>)) {
                    if (Array.isArray(rows)) tables.push([name, rows as Array<Record<string, unknown>>]);
                }
                if (!tables.length) tables.push([String(opts.sheet || 'data'), [value as Record<string, unknown>]]);
            } else {
                tables.push([String(opts.sheet || 'data'), [{ value }]]);
            }

            for (const [name, rows] of tables) {
                db.exec(`CREATE TABLE ${quoteIdent(name)} (${columnsFor(rows).map((c) => `${quoteIdent(c.name)} ${c.type}`).join(', ')})`);
                insertRows(db, name, rows);
            }
        } finally {
            try { db.close(); } catch { /* already closed */ }
        }
        return fs.readFileSync(file);
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* windows lock */ }
    }
}

function columnsFor(rows: Array<Record<string, unknown>>): Array<{ name: string; type: string }> {
    const names: string[] = [];
    for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        for (const key of Object.keys(row)) if (!names.includes(key)) names.push(key);
    }
    if (!names.length) return [{ name: 'value', type: 'TEXT' }];
    return names.map((name) => {
        const sample = rows.map((r) => (r && typeof r === 'object' ? r[name] : null)).find((v) => v !== null && v !== undefined);
        const type = typeof sample === 'number'
            ? (Number.isInteger(sample) ? 'INTEGER' : 'REAL')
            : typeof sample === 'boolean'
                ? 'INTEGER'
                : 'TEXT';
        return { name, type };
    });
}

function insertRows(db: any, table: string, rows: Array<Record<string, unknown>>): void {
    if (!rows.length) return;
    const columns = columnsFor(rows).map((c) => c.name);
    const statement = db.prepare(`INSERT INTO ${quoteIdent(table)} (${columns.map(quoteIdent).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
    db.exec('BEGIN');
    try {
        for (const row of rows) {
            const values = columns.map((key) => {
                const v = row && typeof row === 'object' ? row[key] : null;
                if (v === undefined || v === null) return null;
                if (typeof v === 'boolean') return v ? 1 : 0;
                if (typeof v === 'object') return JSON.stringify(v);
                return v as any;
            });
            statement.run(...values);
        }
        db.exec('COMMIT');
    } catch (e) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw e;
    }
}

const OPTIONS = [
    { key: 'sheet', type: 'string' as const, description: 'SQLite table to read into a single-table target (default: the first table).' },
];

registerConverter({
    id: 'sqlite',
    from: ['sqlite3'],
    to: ['json'],
    options: OPTIONS,
    run: async (input, _from, _to, opts) => Buffer.from(JSON.stringify(readAllTables(input, opts), null, 2) + '\n', 'utf8'),
});

registerConverter({
    id: 'sqlite',
    from: ['json'],
    to: ['sqlite3'],
    options: OPTIONS,
    run: async (input, _from, _to, opts) => writeDatabase(JSON.parse(input.toString('utf8')), opts),
});
