/**
 * Audit log for the remote workspace EXE - an append-only record of every
 * privileged action this machine performed on behalf of a VCORE agent.
 *
 * Why this exists
 * ---------------
 * `/api/exec`, `/api/terminal/ws`, `/api/git/*` and `/api/lsp` are all
 * powerful surfaces: the first two can run arbitrary code as the logged-in
 * user. Today the EXE only writes to a 200-line in-memory ring buffer that is
 * lost on restart, so after an incident there is no way to answer "what ran,
 * when, and from where". This module is the minimum that makes the machine
 * auditable.
 *
 * Deliberately NOT a security control
 * -----------------------------------
 * This is a RECORD, not a gate. It never rejects a request, never blocks, and
 * never changes a response. That is on purpose: the whole point of shipping it
 * first is that it adds zero capability loss and zero new failure modes. If
 * the log file cannot be written (disk full, permissions), the request still
 * succeeds - the failure is reported once to the console and the audit entry
 * is dropped. A logging bug must never take the workspace down.
 *
 * Location
 * --------
 * `<appData>/vcore-workspace/.vcore-audit.log`, i.e. `%APPDATA%` on Windows
 * (XDG state dir or the temp dir elsewhere). It used to live INSIDE the shared
 * folder, which made the audit record a child of the thing it audits: deleting
 * or re-pointing the workspace root - both now normal operations - would have
 * destroyed the history of the very actions worth auditing. A log must not be
 * stored inside the resource it describes. `migrateLegacy()` moves an old
 * in-folder log across once, on the first write.
 *
 * Format
 * ------
 * JSON Lines (one JSON object per line). JSONL because it appends without
 * rewriting, survives a partial write (a torn last line is skipped on read),
 * and is trivially greppable.
 *
 * Rotation
 * --------
 * When the file passes MAX_BYTES it is renamed to `.vcore-audit.log.1` (one
 * generation, overwriting any previous `.1`). A single generation is enough:
 * the goal is "recent history survives", not archival. Rotation is best
 * effort - a failure leaves the current file in place and keeps appending.
 *
 * What is recorded
 * ----------------
 * - `exec`     : the command, cwd, exit code, duration, timeout flag.
 * - `terminal` : session open/close, the shell, and the peer address.
 * - `git`      : the action and the cwd (never the PAT - see below).
 * - `lsp`      : the operation and the file.
 * - `auth`     : failed auth attempts (the peer address only, never the token).
 *
 * What is NEVER recorded
 * ----------------------
 * - The Bearer token, in any form (not even a prefix).
 * - Git PATs passed to push/pull.
 * - File CONTENTS (only paths). A read of a secret file is recorded as a path,
 *   not as the secret.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

/** Rotate once the log passes this size. */
const MAX_BYTES = 5 * 1024 * 1024;
/** File name (also the legacy name, which is why it stays dot-prefixed). */
const LOG_NAME = '.vcore-audit.log';
/** Name of the app-data folder that holds the log. */
const DIR_NAME = 'vcore-workspace';

/** True for the audit log itself (legacy in-folder name, kept for the hack of
 *  hiding it from a listing on an older root). */
function isAuditFile(name) {
    return name === LOG_NAME || name === LOG_NAME + '.1';
}

/**
 * Directory that holds the audit log - per-user app data, never the shared
 * folder. Best effort by design: an exotic environment without APPDATA/XDG/HOME
 * still gets a log (in the temp dir) rather than losing auditing entirely.
 */
function baseDir() {
    if (process.env.APPDATA) return path.join(process.env.APPDATA, DIR_NAME);
    const stateHome = process.env.XDG_STATE_HOME || (process.env.HOME ? path.join(process.env.HOME, '.local', 'state') : '');
    if (stateHome) return path.join(stateHome, DIR_NAME);
    return path.join(os.tmpdir(), DIR_NAME);
}

/** Absolute path of the audit log. Takes no folder: the log is not per-folder. */
function logPathFor() {
    return path.join(baseDir(), LOG_NAME);
}

/**
 * Move a legacy in-folder `.vcore-audit.log` (and its `.1` rotation) into the
 * app-data dir, once. Best effort: a failure leaves the old file alone and the
 * new log simply starts empty.
 *
 * @param {string} folder  the pre-upgrade shared folder, or falsy
 */
let legacyChecked = false;
function migrateLegacy(folder) {
    if (legacyChecked || !folder) return;
    legacyChecked = true;
    try {
        const target = logPathFor();
        if (fs.existsSync(target)) return;
        for (const suffix of ['', '.1']) {
            const from = path.join(folder, LOG_NAME + suffix);
            if (!fs.existsSync(from)) continue;
            fs.mkdirSync(baseDir(), { recursive: true });
            fs.renameSync(from, target + suffix);
            return;
        }
    } catch {
        /* best effort - a torn migration must not block logging */
    }
}

/**
 * Append one audit entry. Never throws.
 *
 * @param {object} entry   { action, ... } - `ts` and `action` are added here
 * @param {(msg: string) => void} [logLine] optional console logger
 */
function audit(entry, logLine) {
    try {
        const file = logPathFor();
        fs.mkdirSync(baseDir(), { recursive: true });
        // Rotate before appending so the current file never exceeds MAX_BYTES
        // by more than one entry.
        try {
            const st = fs.statSync(file);
            if (st.size > MAX_BYTES) {
                fs.renameSync(file, file + '.1');
            }
        } catch {
            /* no file yet - nothing to rotate */
        }
        const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n';
        fs.appendFileSync(file, line, 'utf8');
    } catch (e) {
        // A logging failure must never fail the request. Report once per call
        // to the console (not the ring buffer - that would recurse).
        if (logLine) logLine('audit: failed to write entry (' + (e && e.message) + ')');
    }
}

/**
 * Read audit entries (oldest first), for the control panel and for the VCORE
 * server's incremental pull.
 *
 * Best effort: a torn or unparsable line is skipped rather than throwing.
 *
 * @param {object} [opts]
 * @param {number} [opts.limit]  max entries to return (default 200)
 * @param {string} [opts.since]  ISO timestamp - only entries strictly AFTER it
 *                               (used by the server to pull incrementally)
 */
function readAudit(opts = {}) {
    const limit = Math.max(1, Number(opts.limit) || 200);
    const since = typeof opts.since === 'string' && opts.since ? opts.since : '';
    const out = [];
    // Oldest file first so `since` filtering and the limit both behave.
    for (const file of [logPathFor() + '.1', logPathFor()]) {
        let text;
        try {
            text = fs.readFileSync(file, 'utf8');
        } catch {
            continue;
        }
        for (const line of text.split('\n')) {
            if (!line.trim()) continue;
            try {
                const entry = JSON.parse(line);
                if (since && typeof entry.ts === 'string' && entry.ts <= since) continue;
                out.push(entry);
            } catch {
                /* torn line - skip */
            }
        }
    }
    // Newest last, capped to the most recent `limit` entries.
    return out.slice(-limit);
}

module.exports = { audit, readAudit, logPathFor, baseDir, migrateLegacy, isAuditFile, LOG_NAME };
