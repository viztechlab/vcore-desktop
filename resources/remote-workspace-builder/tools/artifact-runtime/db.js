#!/usr/bin/env node
/**
 * `@vcore/db` - the ONLY way an artifact touches its SQLite file (P3).
 *
 * Two callers, one implementation:
 *   - the slot supervisor, to create the file and apply migrations before the
 *     app starts (a failed migration must fail the START, so a release keeps
 *     the old build serving);
 *   - the artifact itself, through `require('@vcore/db')`, which `node-guard.js`
 *     resolves to `createArtifactDb()` and nothing else.
 *
 * Why a wrapper instead of handing the app `node:sqlite`:
 *   1. the file is opened with the mode the OWNER chose (`dataEntry` off means a
 *      read-only handle, and that is enforced here, not by convention);
 *   2. pragmas are fixed (`foreign_keys`, `busy_timeout`, WAL in rw mode) so two
 *      slots cannot disagree about the database;
 *   3. `ATTACH`, `DETACH`, `load_extension` and behaviour-changing `PRAGMA`
 *      statements are refused before SQLite sees them;
 *   4. every write lands in `_vcore_writes`, so "what changed this data" is
 *      answerable from inside the same file.
 *
 * This file runs in the SAME process as the app, so it must stay dependency
 * free and must never print to stdout: the slot's stdout is a JSON protocol.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync, backup, constants } = require('node:sqlite');

const WRITE_VERB = /^\s*(insert|update|delete|replace)\b/i;
const AUDIT_TABLE = '_vcore_writes';
const MIGRATION_TABLE = '_vcore_migrations';
const BUSY_TIMEOUT_MS = 5000;

/**
 * Everything the artifact cannot run, in one list. These are POLICY checks that
 * run before SQLite parses the string; the permission model is the second layer.
 */
const FORBIDDEN = [
    { re: /(^|;|\s)attach\b/i, why: 'ATTACH is not allowed: an artifact has exactly one database file.' },
    { re: /(^|;|\s)detach\b/i, why: 'DETACH is not allowed.' },
    { re: /\bload_extension\s*\(/i, why: 'load_extension is not allowed.' },
    { re: /\bpragma\s+[a-z0-9_]+\s*=/i, why: 'Changing a PRAGMA is not allowed; the runtime sets them.' },
    { re: /\bpragma\s+[a-z0-9_]+\s*\(/i, why: 'Only PRAGMA reads without parentheses are allowed.' },
];

function assertSql(sql) {
    const text = String(sql ?? '');
    if (!text.trim()) throw new Error('Empty SQL statement.');
    if (text.includes('\0')) throw new Error('SQL must not contain NUL bytes.');
    for (const rule of FORBIDDEN) {
        if (rule.re.test(text)) throw new Error(rule.why);
    }
    return text;
}

/** Table name for the audit row. Best effort: `insert into items` -> items. */
function targetOf(sql) {
    const match = /^\s*(?:insert\s+into|update|delete\s+from|replace\s+into)\s+["'`[]?([a-z0-9_.]+)/i.exec(sql);
    return match ? match[1] : 'sql';
}

function verbOf(sql) {
    const match = /^\s*([a-z]+)/i.exec(sql);
    return match ? match[1].toUpperCase() : 'SQL';
}

/**
 * Build one handle for one slot database.
 *
 * options: { file, mode: 'off' | 'rw', migrationsDir?: string }
 * The handle opens LAZILY: an app that never imports `@vcore/db` must not need
 * the file to exist (and in `off` mode a missing file cannot be created).
 */
function createArtifactDb(options) {
    const file = String(options?.file ?? '');
    const mode = options?.mode === 'rw' ? 'rw' : 'off';
    /**
     * WAL needs write access to the `-shm` file, so a read-only handle cannot
     * open it. When `dataEntry` is off the supervisor therefore leaves the file
     * in rollback-journal mode, which a read-only child can read without any
     * write permission. WAL comes back the moment the owner turns writes on.
     */
    const journal = options?.journal === 'wal' ? 'wal' : 'delete';
    const migrationsDir = options?.migrationsDir ? String(options.migrationsDir) : null;
    if (!file) throw new Error('@vcore/db needs a database file; the runtime did not provide one.');

    let handle = null;

    const open = () => {
        if (handle) return handle;
        if (mode !== 'rw' && !fs.existsSync(file)) {
            throw new Error('This artifact has no database yet. Release it (or start dev) so the schema can be created.');
        }
        const connect = () => {
            const db = new DatabaseSync(file, { readOnly: mode !== 'rw' });
            db.exec('PRAGMA busy_timeout = ' + BUSY_TIMEOUT_MS);
            if (mode === 'rw') {
                db.exec(`PRAGMA journal_mode = ${journal.toUpperCase()}`);
                db.exec('PRAGMA foreign_keys = ON');
                db.exec(
                    'CREATE TABLE IF NOT EXISTS ' + AUDIT_TABLE
                    + ' (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, verb TEXT NOT NULL,'
                    + ' target TEXT NOT NULL, rows INTEGER, ms INTEGER NOT NULL)',
                );
            }
            // The SQLite parser enforces the single-file boundary for migrations too.
            if (typeof db.setAuthorizer === 'function') {
                db.setAuthorizer((action) =>
                    action === constants.SQLITE_ATTACH || action === constants.SQLITE_DETACH
                        ? constants.SQLITE_DENY : constants.SQLITE_OK);
            }
            return db;
        };
        // Open FIRST, create the folder only when SQLite says it is missing.
        // `fs.existsSync(dir)` needs a permission grant of its own, and on the
        // live slot that directory also holds `app.dev.db`: asking for it would
        // either fail (the bug: the app answered 500 on release, 23/11/2026) or
        // force a grant that exposes the dev database to a live app.
        let db;
        try {
            db = connect();
        } catch (error) {
            if (mode !== 'rw') throw error;
            fs.mkdirSync(path.dirname(file), { recursive: true });
            db = connect();
        }
        handle = db;
        return db;
    };

    const audit = (sql, rows, ms) => {
        if (mode !== 'rw' || !WRITE_VERB.test(sql)) return;
        try {
            open().prepare(
                'INSERT INTO ' + AUDIT_TABLE + ' (at, verb, target, rows, ms) VALUES (?, ?, ?, ?, ?)',
            ).run(new Date().toISOString(), verbOf(sql), targetOf(sql), rows, Math.max(0, Math.round(ms)));
        } catch {
            // An audit failure must never fail the write it describes.
        }
    };

    const requireWritable = (what) => {
        if (mode !== 'rw') {
            throw new Error(`This artifact is read-only (data entry is off): ${what} is not allowed.`);
        }
    };

    const api = {
        /** SELECT-shaped helper: returns plain row objects. */
        query(sql, params = []) {
            const text = assertSql(sql);
            return open().prepare(text).all(...params);
        },
        /** Single row (or undefined) for `SELECT ... WHERE id = ?`. */
        get(sql, params = []) {
            const text = assertSql(sql);
            return open().prepare(text).get(...params);
        },
        /** Escape hatch for one or more statements. Writes need data entry ON. */
        exec(sql, params = []) {
            const text = assertSql(sql);
            if (WRITE_VERB.test(text)) requireWritable('a write');
            const started = Date.now();
            const result = open().prepare(text).run(...params);
            audit(text, Number(result?.changes ?? 0), Date.now() - started);
            return result;
        },
        /** BEGIN IMMEDIATE / COMMIT, with a rollback on any throw. */
        transaction(fn) {
            if (typeof fn !== 'function') throw new Error('transaction(fn) needs a function.');
            requireWritable('a transaction');
            const db = open();
            db.exec('BEGIN IMMEDIATE');
            try {
                const out = fn();
                db.exec('COMMIT');
                return out;
            } catch (error) {
                try {
                    db.exec('ROLLBACK');
                } catch {
                    // The transaction was already gone; the original error wins.
                }
                throw error;
            }
        },
        /** Pending migration filenames, newest list first time. */
        pendingMigrations() {
            const done = new Set(
                open().prepare('SELECT name FROM ' + MIGRATION_TABLE).all().map((row) => String(row.name)),
            );
            return listMigrationFiles(migrationsDir).filter((name) => !done.has(name));
        },
        /**
         * Apply pending files in filename order. `backupFirst` copies the file to
         * `<file>.bak-<stamp>` when at least one migration will run, which is what
         * a release uses to keep a way back.
         */
        async migrate(opts = {}) {
            if (mode !== 'rw') return { applied: [], pending: [], skipped: 'read-only' };
            const db = open();
            db.exec(
                'CREATE TABLE IF NOT EXISTS ' + MIGRATION_TABLE
                + ' (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)',
            );
            const files = listMigrationFiles(migrationsDir);
            const done = new Set(
                db.prepare('SELECT name FROM ' + MIGRATION_TABLE).all().map((row) => String(row.name)),
            );
            const pending = files.filter((name) => !done.has(name));
            if (pending.length === 0) return { applied: [], pending: [], skipped: null };

            if (opts.backupFirst && fs.existsSync(file) && fs.statSync(file).size > 0) {
                const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
                try {
                    const source = new DatabaseSync(file, { readOnly: true });
                    await backup(source, `${file}.bak-${stamp}`);
                    source.close();
                } catch {
                    // A copy is a safety net, not a precondition: a release is not
                    // blocked because the file could not be duplicated.
                }
            }

            const applied = [];
            for (const name of pending) {
                const sql = assertSql(fs.readFileSync(path.join(migrationsDir, name), 'utf8'));
                db.exec('BEGIN IMMEDIATE');
                try {
                    db.exec(sql);
                    db.prepare('INSERT INTO ' + MIGRATION_TABLE + ' (name, applied_at) VALUES (?, ?)')
                        .run(name, new Date().toISOString());
                    db.exec('COMMIT');
                } catch (error) {
                    try {
                        db.exec('ROLLBACK');
                    } catch {
                        // Nothing to roll back.
                    }
                    throw new Error(`migration ${name} failed: ${error && error.message ? error.message : error}`);
                }
                applied.push(name);
            }
            return { applied, pending: [], skipped: null };
        },
        /** What the detail page and `artifact_db_status` show. */
        status() {
            const db = open();
            const tables = db.prepare(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
            ).all().map((row) => String(row.name));
            let applied = [];
            let pending = [];
            try {
                applied = db.prepare('SELECT name FROM ' + MIGRATION_TABLE + ' ORDER BY name').all().map((row) => String(row.name));
                pending = listMigrationFiles(migrationsDir).filter((name) => !applied.includes(name));
            } catch {
                // Before the first migration run the table does not exist yet.
                pending = listMigrationFiles(migrationsDir);
            }
            let sizeBytes = 0;
            try {
                sizeBytes = fs.statSync(file).size;
            } catch {
                // Not created yet.
            }
            return {
                mode,
                file: path.basename(file),
                sizeBytes,
                tables,
                migrations: { applied, pending },
            };
        },
        close() {
            if (!handle) return;
            try {
                handle.close();
            } catch {
                // Already closed.
            }
            handle = null;
        },
    };

    return api;
}

function listMigrationFiles(dir) {
    if (!dir || !fs.existsSync(dir)) return [];
    try {
        return fs.readdirSync(dir).filter((name) => /\.sql$/i.test(name)).sort();
    } catch {
        return [];
    }
}

module.exports = { createArtifactDb, assertSql };
