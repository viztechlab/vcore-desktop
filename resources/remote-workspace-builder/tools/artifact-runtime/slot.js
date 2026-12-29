#!/usr/bin/env node
/**
 * vcore artifact slot server (P1 `html`, P2 `node`).
 *
 * ONE process per slot, spawned by the API host (local workspace) or by the
 * workspace agent (remote workspace). It is deliberately a plain Node script
 * with no dependencies and no VCORE imports: the same file runs on this machine
 * and inside the user's agent bundle.
 *
 * Two modes, one contract (same ports, same internal endpoints, same log ring):
 *
 *   kind=html  this process IS the server: static files out of the folder.
 *   kind=node  this process is the SUPERVISOR: it runs the compiled entry
 *              (`.vcore-build/<entry>.js`) as a child with Node's permission
 *              model plus `node-guard.js`, then proxies every request to it.
 *              Running the app as a child keeps a crash out of the supervisor,
 *              so the log tail and the "slot exited" state survive it.
 *
 * What it does:
 *   - serves the artifact folder on 127.0.0.1:<port 0> (never the LAN);
 *   - `GET /` answers the manifest entry, everything else is a file under the
 *     static root, with containment (`..`, absolute paths and symlink escapes
 *     are refused);
 *   - injects a reload script into HTML so a saved file reaches the browser
 *     within one poll, and bumps a revision counter 300 ms after the last change
 *     (the debounce is the point: an editor save is 3-4 fs events);
 *   - keeps the last N log lines in memory and on disk so the API can show a
 *     crash instead of a blank iframe;
 *   - exits by itself after `--idle-ms` without a request (dev 10 min, live
 *     30 min), which is the belt to the API's suspenders.
 *
 * Handshake: the FIRST stdout line is exactly one JSON object
 *   {"event":"listening","port":1234,"pid":42}
 * Everything after that is a JSON log line per event.
 *
 * Usage:
 *   node slot.js --root <abs> --static-root app --entry app/index.html
 *                --base /a/internal/<slug> --slug <slug> --slot dev
 *                --idle-ms 600000 --log <abs path> [--no-watch]
 *   node slot.js --root <abs> --kind node --entry app/server.ts ...
 * All values are DATA. Nothing here is ever passed to a shell.
 */
'use strict';

const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, timingSafeEqual } = require('node:crypto');
const { spawn } = require('node:child_process');
const { createArtifactDb, assertSql } = require('./db.js');

// --- argv -------------------------------------------------------------------
function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i += 1) {
        const key = argv[i];
        if (!key.startsWith('--')) continue;
        const name = key.slice(2);
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) {
            out[name] = true;
        } else {
            out[name] = next;
            i += 1;
        }
    }
    return out;
}

const args = parseArgs(process.argv.slice(2));
const ROOT = path.resolve(String(args.root || ''));
const STATIC_ROOT = String(args['static-root'] || args.staticRoot || '').replace(/^\/+|\/+$/g, '');
const ENTRY = String(args.entry || 'app/index.html').replace(/\\/g, '/');
const BASE = String(args.base || '').replace(/\/+$/, '');
const SLUG = String(args.slug || '');
const SLOT = String(args.slot || 'dev');
/**
 * Per-start secret. The slot binds loopback with no other authentication, and
 * the API host runs every server-side egress tool (`browser`, `http_request`,
 * `webfetch`), so a port alone was readable by ANY user of this app: measured
 * 24/11/2026, a different user's `curl http://127.0.0.1:<port>/` returned the
 * page. With a token the port says nothing; the proxy presents it as a header
 * and an owner's browser as `?t=` (which then sets a cookie, because a
 * subresource request cannot carry the query).
 *
 * Read from the ENVIRONMENT (`VCORE_SLOT_TOKEN`) and never from argv: a command
 * line is readable by any process of this user, while this value is the only
 * thing standing between another Cowork user and this slot. `--token` is still
 * accepted for a hand-run slot.
 *
 * Empty token = no gate. That is what an older host passes, so a slot started
 * by an older API keeps working unchanged.
 */
const TOKEN = String(process.env.VCORE_SLOT_TOKEN || args.token || '');
const TOKEN_COOKIE = 'vcore_slot';
const IDLE_MS = Number(args['idle-ms'] || 0) || 0;
const LOG_FILE = args.log ? path.resolve(String(args.log)) : null;
const WATCH = args['no-watch'] !== true;
const LOG_LIMIT = 400;
const KIND = String(args.kind || 'html') === 'node' ? 'node' : 'html';

// The logs folder is NOT part of the scaffold, and `appendFileSync` does not
// create it, so every log line (slot AND access) was silently dropped until the
// folder happened to exist. Creating it here is allowed even when `dataEntry`
// is off: that flag constrains the CHILD, and the supervisor opens the log.
if (LOG_FILE) {
    try {
        fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    } catch {
        // A read-only disk must not stop the slot from serving.
    }
}

/**
 * Database coordinates (P3). The API passes absolute paths because the LIVE
 * slot serves a release folder while its database lives at the ARTIFACT level
 * (`<artifact>/data/app.db`) - deriving it from ROOT would give every release
 * an empty database of its own.
 */
const DB_MODE = String(args['db-mode'] || 'off') === 'rw' ? 'rw' : 'off';
const DB_FILE = args['db-file']
    ? path.resolve(String(args['db-file']))
    : path.join(ROOT, 'data', SLOT === 'live' ? 'app.db' : 'app.dev.db');
const LIVE_DB_FILE = args['live-db-file']
    ? path.resolve(String(args['live-db-file']))
    : path.join(path.dirname(DB_FILE), 'app.db');
/**
 * Every path SQLite may touch for the artifact database: the file plus the
 * side files of both journal modes. Granted ONE BY ONE to the sandboxed child,
 * never the folder - on the live slot that folder also holds `app.dev.db`.
 */
const DB_PATHS = [DB_FILE, `${DB_FILE}-wal`, `${DB_FILE}-shm`, `${DB_FILE}-journal`];
const DB_MIGRATIONS = args['db-migrations']
    ? path.resolve(String(args['db-migrations']))
    : path.join(ROOT, 'db', 'migrations');
/**
 * `app/server.ts` compiles to `.vcore-build/app/server.js`. The mapping lives
 * here as well as in the build service because the supervisor is the one that
 * has to find the file, and a mismatch must fail loudly instead of serving a
 * stale build.
 */
function compiledEntry(entry) {
    const clean = String(entry || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (clean.endsWith('.mts')) return `${clean.slice(0, -4)}.mjs`;
    if (clean.endsWith('.cts')) return `${clean.slice(0, -4)}.cjs`;
    if (clean.endsWith('.tsx')) return `${clean.slice(0, -4)}.js`;
    if (clean.endsWith('.ts')) return `${clean.slice(0, -3)}.js`;
    return clean;
}

const COMPILED_ENTRY = KIND === 'node' ? compiledEntry(ENTRY) : '';
const APP_ENTRY = KIND === 'node' ? path.resolve(ROOT, '.vcore-build', COMPILED_ENTRY) : '';
const GUARD_FILE = path.join(__dirname, 'node-guard.js');

if (!ROOT || !fs.existsSync(ROOT)) {
    process.stdout.write(JSON.stringify({ event: 'error', message: `artifact root not found: ${ROOT}` }) + '\n');
    process.exit(2);
}

if (KIND === 'node') {
    const problem = !fs.existsSync(APP_ENTRY)
        ? `the compiled entry ".vcore-build/${COMPILED_ENTRY}" is missing. Run the build first.`
        : (!fs.existsSync(GUARD_FILE) ? `the artifact module guard is missing at "${GUARD_FILE}".` : null);
    if (problem) {
        process.stdout.write(JSON.stringify({ event: 'error', message: problem }) + '\n');
        process.exit(2);
    }
}

// --- log ring ---------------------------------------------------------------
const lines = [];
let cursor = 0;
let logBytes = 0;

function rotateIfNeeded(nextBytes) {
    if (!LOG_FILE) return;
    const MAX = 1024 * 1024;
    if (logBytes + nextBytes <= MAX) return;
    try {
        if (fs.existsSync(LOG_FILE)) fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
        logBytes = 0;
    } catch {
        // A rename failure must never take the slot down: the ring buffer still
        // has the lines and the API can show them.
        logBytes = 0;
    }
}

function log(level, message, extra) {
    const entry = { at: new Date().toISOString(), level, message, ...(extra || {}) };
    lines.push(entry);
    if (lines.length > LOG_LIMIT) lines.shift();
    cursor += 1;
    const text = JSON.stringify(entry) + '\n';
    process.stdout.write(text);
    if (LOG_FILE) {
        try {
            rotateIfNeeded(Buffer.byteLength(text));
            fs.appendFileSync(LOG_FILE, text, 'utf8');
            logBytes += Buffer.byteLength(text);
        } catch {
            // Same rule as rotation: logging must not kill the app.
        }
    }
}

process.on('uncaughtException', (error) => {
    log('error', `uncaught: ${error && error.message ? error.message : String(error)}`);
    process.exit(1);
});

// --- access log -------------------------------------------------------------
/**
 * One JSON line per request, in `logs/access.log` next to the slot log, rotated
 * at 1 MB (one older file kept).
 *
 * The path is stored WITHOUT the query string: the public link and a signed
 * `?t=` grant both travel there, and a log file is not the place for a
 * credential. The client address is hashed with a fixed prefix so the file can
 * answer "was this page opened, how often, how slow" without becoming a visitor
 * profile.
 */
const ACCESS_LOG = LOG_FILE ? path.join(path.dirname(LOG_FILE), 'access.log') : null;
const ACCESS_LOG_MAX = 1024 * 1024;
let accessBytes = 0;
try {
    accessBytes = ACCESS_LOG && fs.existsSync(ACCESS_LOG) ? fs.statSync(ACCESS_LOG).size : 0;
} catch {
    accessBytes = 0;
}

function accessIp(req) {
    // The API proxy sets x-forwarded-for; a direct hit (tests, curl) falls back
    // to the socket address.
    const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
    const raw = forwarded || String(req.socket?.remoteAddress ?? '');
    if (!raw) return null;
    return createHash('sha256').update(raw).digest('hex').slice(0, 12);
}

function writeAccessLine(req, res, startedAt) {
    if (!ACCESS_LOG) return;
    const text = JSON.stringify({
        at: new Date().toISOString(),
        slot: SLOT,
        method: req.method,
        path: String(req.url || '/').split('?')[0].slice(0, 200),
        status: res.statusCode,
        ms: Date.now() - startedAt,
        ip: accessIp(req),
    }) + '\n';
    try {
        if (accessBytes + Buffer.byteLength(text) > ACCESS_LOG_MAX) {
            if (fs.existsSync(ACCESS_LOG)) fs.renameSync(ACCESS_LOG, `${ACCESS_LOG}.1`);
            accessBytes = 0;
        }
        fs.appendFileSync(ACCESS_LOG, text, 'utf8');
        accessBytes += Buffer.byteLength(text);
    } catch {
        // Same rule as the slot log: a failed log write never fails a request.
    }
}

/** Calls `writeAccessLine` once the response is flushed (status is final then). */
function logAccess(req, res, startedAt) {
    if (!ACCESS_LOG) return;
    let done = false;
    const flush = () => {
        if (done) return;
        done = true;
        writeAccessLine(req, res, startedAt);
    };
    // `finish` for a normal response, `close` for a client that walked away
    // mid-body (a preview tab closed early is the common one). Both fire on a
    // normal end, hence the flag.
    res.on('finish', flush);
    res.on('close', flush);
}

/** Rows returned by a db query; anything above this is reported as truncated. */
const MAX_QUERY_ROWS = 200;

/**
 * A statement is a READ when it starts with SELECT/EXPLAIN/VALUES, or with a
 * CTE that contains no write verb. Everything else has to be asked for with
 * `write: true`, which is what keeps an accidental `DELETE` from being sent as
 * a harmless-looking "query".
 */
function isWriteSql(sql) {
    const text = String(sql ?? '').trim();
    if (/^(select|explain|values)\b/i.test(text)) return false;
    if (/^with\b/i.test(text) && !/\b(insert|update|delete|replace)\b/i.test(text)) return false;
    return true;
}

/** Small JSON body reader: the query endpoint accepts a few hundred KB at most. */
function readJsonBody(req, limit) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > limit) {
                reject(new Error(`Body is larger than ${Math.round(limit / 1024)} KB.`));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            if (!text) return resolve({});
            try {
                resolve(JSON.parse(text));
            } catch {
                reject(new Error('Body is not valid JSON.'));
            }
        });
        req.on('error', reject);
    });
}

// --- paths ------------------------------------------------------------------
function insideRoot(target) {
    const rel = path.relative(ROOT, target);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Map a URL path to a file. `..`, null bytes and absolute paths are rejected
 * BEFORE touching the disk; the resolved path is checked again so a symlink
 * cannot walk out of the artifact.
 */
function resolveFile(urlPath) {
    let clean;
    try {
        clean = decodeURIComponent(urlPath);
    } catch {
        return null;
    }
    if (clean.includes('\0')) return null;
    clean = clean.replace(/\\/g, '/');
    if (clean.split('/').includes('..')) return null;
    const rel = clean.replace(/^\/+/, '');
    // `/` answers the manifest entry; anything else lives under the static root.
    const candidate = rel === ''
        ? path.resolve(ROOT, ENTRY)
        : path.resolve(ROOT, STATIC_ROOT, rel);
    if (!insideRoot(candidate)) return null;
    return candidate;
}

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/plain; charset=utf-8',
    '.csv': 'text/csv; charset=utf-8',
    '.xml': 'application/xml; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.avif': 'image/avif',
    '.ico': 'image/x-icon',
    '.bmp': 'image/bmp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
    '.wasm': 'application/wasm',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.pdf': 'application/pdf',
};

// --- reload injection -------------------------------------------------------
/**
 * The autoreload poller, pointing at whichever origin actually serves the page.
 *
 * Through the proxy the page lives under `BASE`, so the poll must carry the
 * prefix. A `?t=` request is a DIRECT hit on the slot, where that prefix does
 * not exist: prefixing there polled a 404 every 700 ms and the page never
 * reloaded.
 */
function liveScript(direct) {
    const url = direct ? '/__vcore/rev' : `${BASE || '.'}/__vcore/rev`;
    return `(() => {
  const url = ${JSON.stringify(url)};
  let current = null;
  let failures = 0;
  const tick = async () => {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error('status ' + res.status);
      const body = await res.json();
      failures = 0;
      if (current === null) current = body.rev;
      else if (current !== body.rev) {
        current = body.rev;
        location.reload();
      }
    } catch {
      failures += 1;
      if (failures > 20) return; // the slot is gone; stop polling
    }
    setTimeout(tick, 700);
  };
  tick();
})();
`;
}

/**
 * Inject the reload script and rewrite root-absolute asset URLs.
 *
 * The rewrite is a SAFETY NET for hand-written `<img src="/logo.png">`: the
 * artifact is served under a prefix, so a root-absolute URL would point at the
 * VCORE app instead of the artifact. JavaScript-built URLs are still the
 * author's problem - that is what `BASE_PATH` is for.
 *
 * A DIRECT request (the owner opening `?t=`) is served at the slot's own root,
 * so there is no prefix to add and adding one would 404 every absolute asset.
 */
function prepareHtml(html, direct) {
    const nonce = '';
    let out = html;
    if (BASE && !direct) {
        out = out.replace(/(\s(?:src|href)=)(["'])\/(?!\/)([^"']*)\2/gi, (_m, attr, quote, rest) => {
            return `${attr}${quote}${BASE}/${rest}${quote}`;
        });
    }
    const tag = `<script${nonce}>(function(){${liveScript(direct)}})();</script>`;
    if (/<\/body>/i.test(out)) return out.replace(/<\/body>/i, `${tag}</body>`);
    if (/<\/html>/i.test(out)) return out.replace(/<\/html>/i, `${tag}</html>`);
    return out + tag;
}

/** Constant-time compare, so a wrong token cannot be found one byte at a time. */
function tokenOk(given) {
    const a = Buffer.from(String(given));
    const b = Buffer.from(TOKEN);
    return a.length === b.length && timingSafeEqual(a, b);
}

/** Which credential (if any) proves this request may be served. */
function tokenVia(req, query) {
    const header = req.headers['x-vcore-slot-token'];
    if (typeof header === 'string' && tokenOk(header)) return 'header';
    const asked = query.get('t');
    if (asked && tokenOk(asked)) return 'query';
    for (const part of String(req.headers.cookie || '').split(';')) {
        const eq = part.indexOf('=');
        if (eq === -1 || part.slice(0, eq).trim() !== TOKEN_COOKIE) continue;
        if (tokenOk(decodeURIComponent(part.slice(eq + 1).trim()))) return 'cookie';
    }
    return null;
}

/**
 * What a caller without the token gets.
 *
 * Deliberately says WHAT to do instead of 404: the common arrival here is a
 * person who opened a stale preview link, not an attacker, and "not found"
 * reads like the artifact is broken.
 */
function denyToken(res) {
    res.writeHead(403, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
    });
    res.end('<!doctype html><meta charset="utf-8"><title>Preview locked</title>'
        + '<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;'
        + 'font:14px/1.6 ui-sans-serif,system-ui,sans-serif;background:#0b0d12;color:#e6e8ee">'
        + '<main style="max-width:420px;padding:24px;text-align:center">'
        + '<h1 style="font-size:16px;margin:0 0 8px">This preview belongs to its owner</h1>'
        + '<p style="margin:0;color:#98a2b3">Open the artifact from its page and press preview. '
        + 'The link carries a token this slot requires, and it changes every time the slot starts.</p>'
        + '</main>');
}

// --- revision watcher -------------------------------------------------------
let rev = 1;
let debounceTimer = null;

function bumpRev(reason) {
    rev += 1;
    log('info', `change detected, rev ${rev}`, { reason });
}

function startWatch() {
    if (!WATCH) return;
    const ignored = new Set(['data', 'logs', '.vcore-build', 'node_modules', '.git']);
    const attach = (dir) => {
        try {
            const watcher = fs.watch(dir, { recursive: true }, (_event, filename) => {
                const rel = String(filename || '').replace(/\\/g, '/');
                if (!rel) return;
                const first = rel.split('/')[0];
                if (ignored.has(first)) return;
                if (debounceTimer) clearTimeout(debounceTimer);
                debounceTimer = setTimeout(() => bumpRev(rel), 300);
            });
            watcher.on('error', (error) => log('warn', `watcher: ${error.message}`));
        } catch (error) {
            // fs.watch recursive is not available everywhere; the app still runs,
            // it just does not autoreload.
            log('warn', `watch disabled: ${error.message}`);
        }
    };
    attach(ROOT);
}

// --- server -----------------------------------------------------------------
let lastRequestAt = Date.now();
const startedAt = Date.now();

const server = http.createServer((req, res) => {
    const requestAt = Date.now();
    lastRequestAt = requestAt;
    const url = req.url || '/';
    const queryAt = url.indexOf('?');
    const pathname = queryAt === -1 ? url : url.slice(0, queryAt);
    const query = new URLSearchParams(queryAt === -1 ? '' : url.slice(queryAt + 1));

    /* --- owner gate -------------------------------------------------------
     * Without a token the port WAS the authorisation, and every egress tool of
     * this app runs on the API host, so any user could read any slot. With a
     * token the proxy presents it as a header and the owner's browser as `?t=`;
     * that first request leaves a cookie behind because a subresource request
     * cannot repeat the query.
     *
     * `/__vcore/health` stays open on purpose: it answers liveness and a
     * readiness probe must not need the secret before the slot is up.
     */
    let via = 'open';
    if (TOKEN && pathname !== '/__vcore/health') {
        via = tokenVia(req, query);
        if (!via) return denyToken(res);
        if (via === 'query') {
            res.setHeader('set-cookie', `${TOKEN_COOKIE}=${TOKEN}; Path=/; HttpOnly; SameSite=Lax`);
        }
    }
    // Direct (not through the proxy) = the page lives at this origin's root, so
    // the base-prefix rewrite and the prefixed reload poll would both be wrong.
    // With no token configured the old behaviour is kept exactly.
    const direct = TOKEN ? via !== 'header' : false;

    // Internal endpoints: never part of the artifact's own routing.
    if (pathname === '/__vcore/health' || pathname === '/__vcore/rev'
        || pathname === '/__vcore/logs' || pathname === '/__vcore/live.js'
        || pathname === '/__vcore/db' || pathname === '/__vcore/db/query') {
        return handleInternal(pathname, query, req, res);
    }

    // Control-plane traffic (`/__vcore/*`) is excluded above: a health probe
    // every few seconds would bury the real page views.
    logAccess(req, res, requestAt);

    // kind=node: the artifact owns every route of its own app, so anything not
    // reserved above is forwarded verbatim - method, headers and body included.
    if (KIND === 'node') {
        proxyToApp(req, res);
        return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8', allow: 'GET, HEAD' });
        res.end('Method not allowed');
        return;
    }

    const file = resolveFile(pathname);
    if (!file) {
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Bad path');
        return;
    }

    fs.stat(file, (error, stat) => {
        const notFound = () => {
            res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
            res.end('Not found');
        };
        if (error || !stat.isFile()) {
            // A directory request without a trailing index is a 404, not a
            // listing: the artifact decides its own routes.
            return notFound();
        }

        const ext = path.extname(file).toLowerCase();
        const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
        const headers = {
            'content-type': MIME[ext] || 'application/octet-stream',
            'cache-control': ext === '.html' || ext === '.htm' ? 'no-store' : 'no-cache',
            etag,
            'x-content-type-options': 'nosniff',
        };
        if (req.headers['if-none-match'] === etag) {
            res.writeHead(304, headers);
            res.end();
            return;
        }

        if (ext === '.html' || ext === '.htm') {
            fs.readFile(file, 'utf8', (readError, html) => {
                if (readError) return notFound();
                const body = Buffer.from(prepareHtml(html, direct), 'utf8');
                headers['content-length'] = String(body.length);
                res.writeHead(200, headers);
                res.end(req.method === 'HEAD' ? undefined : body);
            });
            return;
        }

        headers['content-length'] = String(stat.size);
        res.writeHead(200, headers);
        if (req.method === 'HEAD') {
            res.end();
            return;
        }
        const stream = fs.createReadStream(file);
        stream.on('error', () => {
            res.destroy();
        });
        stream.pipe(res);
    });
});

// --- node kind: supervisor + proxy ------------------------------------------
let appPort = 0;
let appChild = null;
let appReady = false;

/**
 * Forward one request to the artifact's own server. The child was told to bind
 * 127.0.0.1 and is never reachable from the browser, so the supervisor stays the
 * only entrance: that is what keeps idle stop, the log ring and the handshake
 * identical for both kinds.
 */
function proxyToApp(req, res) {
    if (!appPort) {
        res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('The artifact server is not up yet.');
        return;
    }
    const headers = { ...req.headers };
    delete headers['x-vcore-slot-token'];
    delete headers.connection;
    delete headers['keep-alive'];
    delete headers['proxy-connection'];
    headers.host = `127.0.0.1:${appPort}`;
    const upstream = http.request({
        host: '127.0.0.1',
        port: appPort,
        method: req.method,
        path: req.url,
        headers,
    }, (upstreamRes) => {
        const out = { ...upstreamRes.headers };
        delete out.connection;
        delete out['keep-alive'];
        delete out['transfer-encoding'];
        res.writeHead(upstreamRes.statusCode || 502, out);
        upstreamRes.pipe(res);
    });
    upstream.on('error', (error) => {
        if (!res.headersSent) {
            res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
            res.end(`The artifact server did not answer: ${error.message}`);
            return;
        }
        res.destroy();
    });
    req.pipe(upstream);
}

/**
 * Pick a free port by binding and releasing one, then hand it to the app. The
 * gap is a few milliseconds and an artifact runs on the user's own machine, not
 * on a shared host, so the race is not worth a retry loop.
 */
function startNodeRuntime(ownPort) {
    const probe = net.createServer();
    probe.once('error', (error) => fail(`could not reserve a port for the app: ${error.message}`));
    probe.listen(0, '127.0.0.1', () => {
        const address = probe.address();
        const port = typeof address === 'object' && address ? address.port : 0;
        probe.close(() => {
            // The database is prepared BEFORE the app starts: dev gets its copy
            // of live, and a migration failure has to abort the START (so a
            // release keeps the old build) instead of surfacing as a 500 later.
            prepareDatabase()
                .then(() => spawnApp(port, ownPort))
                .catch((error) => fail(error && error.message ? error.message : String(error)));
        });
    });
}

/**
 * Create/copy the slot database and apply pending migrations.
 *
 * The supervisor ALWAYS opens it read-write: schema has to be applied even when
 * `dataEntry` is off. The mode only limits what the ARTIFACT may do, and that
 * handle is created inside the guarded child.
 */
async function prepareDatabase() {
    if (SLOT === 'dev' && !fs.existsSync(DB_FILE) && fs.existsSync(LIVE_DB_FILE)) {
        try {
            const { DatabaseSync, backup } = require('node:sqlite');
            fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
            const source = new DatabaseSync(LIVE_DB_FILE, { readOnly: true });
            await backup(source, DB_FILE);
            source.close();
            log('info', `dev database copied from ${path.basename(LIVE_DB_FILE)}`);
        } catch (error) {
            // A copy failure must not stop dev: it starts with an empty database
            // and the log says why the seeded data is missing.
            log('warn', `dev database copy failed: ${error.message}`);
        }
    }
    if (!fs.existsSync(DB_MIGRATIONS)) return;
    const db = createArtifactDb({
        file: DB_FILE,
        mode: 'rw',
        migrationsDir: DB_MIGRATIONS,
        // The child opens read-only when data entry is off, and a read-only
        // handle cannot use WAL (it needs to write the -shm file).
        journal: DB_MODE === 'rw' ? 'wal' : 'delete',
    });
    try {
        const result = await db.migrate({ backupFirst: SLOT === 'live' });
        if (result.applied.length) {
            log('info', `migrations applied: ${result.applied.join(', ')}`);
        }
        // Close the handle: the APP owns this file from here on. Keeping a second
        // connection open in the supervisor holds locks the app's first
        // `PRAGMA journal_mode = WAL` needs, which shows up as "database is
        // locked" on the very first query.
        db.close();
    } catch (error) {
        db.close();
        throw new Error(`migrations failed: ${error && error.message ? error.message : error}`);
    }
}

function spawnApp(port, ownPort) {
    const dataDir = path.join(ROOT, 'data');
    if (DB_MODE === 'rw') {
        try {
            fs.mkdirSync(dataDir, { recursive: true });
        } catch {
            // The app still starts; a write will fail with a clear permission error.
        }
    }

    const child = spawn(process.execPath, [
        // Layer 1: Node's own permission model. Writes are limited to `data/`,
        // child processes and workers stay blocked, and reading is the artifact
        // folder plus this runtime directory (the guard itself lives there).
        '--permission',
        ...(process.env.VCORE_MANAGED_SLOT ? ['--max-old-space-size=256'] : []),
        `--allow-fs-read=${ROOT}`,
        `--allow-fs-read=${__dirname}`,
        // The LIVE slot serves a release snapshot, so its database (which lives
        // in the artifact's own data/ folder) sits OUTSIDE the root above. Without
        // an explicit grant the app's first query dies with ERR_ACCESS_DENIED and
        // the release health check reports 500, while dev (root = the artifact
        // folder) looks fine - measured on a CRUD artifact, 23/11/2026. SQLite
        // needs its side files too, or WAL mode cannot be entered.
        ...DB_PATHS.map((entry) => `--allow-fs-read=${entry}`),
        // dataEntry off = NO write permission at all: the artifact cannot drop a
        // file next to its source, and `@vcore/db` opens read-only for the same
        // reason. ON = the whole folder, per the contract (section 13).
        ...(DB_MODE === 'rw'
            ? [...(process.env.VCORE_MANAGED_SLOT ? [] : [`--allow-fs-write=${ROOT}`]), ...DB_PATHS.map((entry) => `--allow-fs-write=${entry}`)]
            : []),
        '--require', GUARD_FILE,
        APP_ENTRY,
    ], {
        cwd: ROOT,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
            PATH: process.env.PATH ?? '',
            HOME: ROOT,
            TMP: ROOT,
            TEMP: ROOT,
            NODE_ENV: 'production',
            PORT: String(port),
            BASE_PATH: BASE,
            VCORE_ARTIFACT_SLUG: SLUG,
            VCORE_SLOT: SLOT,
            VCORE_ARTIFACT_ROOT: ROOT,
            VCORE_DB_FILE: DB_FILE,
            VCORE_DB_MODE: DB_MODE,
            VCORE_DB_MIGRATIONS: DB_MIGRATIONS,
            // On a packaged workspace app `process.execPath` is the EXE, not
            // node.exe. Without this flag the child starts the ELECTRON APP
            // instead of a Node process: the single-instance lock makes it exit
            // with code 0 before it ever binds a port, which reads as "the
            // artifact server exited before it answered". The host sets it for
            // the supervisor, so it has to be handed down.
            ...(process.env.ELECTRON_RUN_AS_NODE ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
        },
    });
    appChild = child;
    appPort = 0;

    for (const [stream, level] of [[child.stdout, 'app'], [child.stderr, 'stderr']]) {
        if (!stream) continue;
        stream.setEncoding('utf8');
        stream.on('data', (chunk) => {
            for (const line of String(chunk).split('\n')) {
                if (line.trim()) log(level, line.trim());
            }
        });
    }

    const deadline = Date.now() + 20_000;
    const tryConnect = () => {
        const socket = net.connect(port, '127.0.0.1');
        socket.once('connect', () => {
            socket.destroy();
            if (appReady) return;
            appReady = true;
            appPort = port;
            log('info', `artifact server listening on 127.0.0.1:${port}`);
            announce(ownPort);
        });
        socket.once('error', () => {
            socket.destroy();
            if (appChild !== child) return;
            if (Date.now() > deadline) {
                fail(`the artifact server did not open port ${port} within 20s`);
                return;
            }
            setTimeout(tryConnect, 150);
        });
    };
    tryConnect();

    child.on('exit', (code, signal) => {
        appPort = 0;
        log(code === 0 ? 'info' : 'error',
            `artifact server exited with code ${code}${signal ? ` (${signal})` : ''}`);
        if (!appReady) {
            fail(`the artifact server exited before it answered (code ${code}).`);
            return;
        }
        process.exit(code && code !== 0 ? 1 : 0);
    });
}

/** One handshake shape for both kinds: the API reads it before saying running. */
function announce(port) {
    process.stdout.write(JSON.stringify({ event: 'listening', port, pid: process.pid }) + '\n');
}

function fail(message) {
    log('error', message);
    process.stdout.write(JSON.stringify({ event: 'error', message }) + '\n');
    process.exit(1);
}

function handleInternal(pathname, query, req, res) {
    const json = (status, body) => {
        const text = JSON.stringify(body);
        res.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
            'content-length': String(Buffer.byteLength(text)),
        });
        res.end(text);
    };

    if (pathname === '/__vcore/health') {
        return json(200, {
            ok: true,
            slug: SLUG,
            slot: SLOT,
            rev,
            pid: process.pid,
            startedAt,
            uptimeMs: Date.now() - startedAt,
        });
    }
    if (pathname === '/__vcore/rev') {
        return json(200, { rev });
    }
    if (pathname === '/__vcore/live.js') {
        res.writeHead(200, {
            'content-type': 'text/javascript; charset=utf-8',
            'cache-control': 'no-store',
        });
        res.end(LIVE_SCRIPT);
        return;
    }
    if (pathname === '/__vcore/db') {
        // Status only: this endpoint never accepts SQL. Writes go through
        // `@vcore/db` inside the app, where the mode and audit table live.
        let db = null;
        try {
            db = createArtifactDb({
                file: DB_FILE,
                mode: 'rw',
                migrationsDir: DB_MIGRATIONS,
                journal: DB_MODE === 'rw' ? 'wal' : 'delete',
            });
            // The supervisor always holds a WRITE handle (schema must apply even
            // when the owner disabled writes), so `mode` from the handle is not
            // what the artifact sees. The env mode is the truth here.
            return json(200, { ...db.status(), mode: DB_MODE, slot: SLOT, dataEntry: DB_MODE === 'rw' });
        } catch (error) {
            return json(200, {
                slot: SLOT,
                mode: DB_MODE,
                dataEntry: DB_MODE === 'rw',
                error: error && error.message ? error.message : String(error),
            });
        } finally {
            // Never leave a second connection open while the app is running.
            if (db) db.close();
        }
    }
    if (pathname === '/__vcore/db/query') {
        // The ONLY way SQL is executed from outside. It runs against the same
        // policy as the app (`@vcore/db`), so the two can never disagree about
        // what is allowed: same pragmas, same ATTACH refusal, same mode.
        if (req.method !== 'POST') {
            res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'POST' });
            res.end(JSON.stringify({ ok: false, error: 'Use POST.' }));
            return;
        }
        readJsonBody(req, 256 * 1024).then((body) => {
            let db = null;
            try {
                const sql = String(body?.sql ?? '').trim();
                if (!sql) throw new Error('"sql" is required.');
                if (sql.length > 20_000) throw new Error('The statement is longer than 20000 characters.');
                // Policy FIRST, so `ATTACH` answers "ATTACH is not allowed"
                // instead of being misread as a write that needs a flag.
                assertSql(sql);
                const params = Array.isArray(body?.params) ? body.params : [];
                const write = body?.write === true;
                if (write) {
                    // Layer 1: the artifact's own flag. The handle below is opened
                    // read-only when data entry is off, so this is a clear message
                    // instead of SQLITE_READONLY.
                    if (DB_MODE !== 'rw') {
                        throw new Error('This artifact is read-only (data entry is off): a write is not allowed.');
                    }
                    if (!isWriteSql(sql)) {
                        throw new Error('write: true was set but the statement only reads. Drop the flag.');
                    }
                } else if (isWriteSql(sql)) {
                    throw new Error('This statement writes. Call again with write: true (data entry must be on).');
                }

                db = createArtifactDb({
                    file: DB_FILE,
                    mode: DB_MODE,
                    migrationsDir: DB_MIGRATIONS,
                    journal: DB_MODE === 'rw' ? 'wal' : 'delete',
                });
                const started = Date.now();
                if (write) {
                    const result = db.exec(sql, params);
                    return json(200, {
                        ok: true, write: true, changes: Number(result?.changes ?? 0),
                        ms: Date.now() - started, mode: DB_MODE,
                    });
                }
                const rows = db.query(sql, params);
                const capped = rows.slice(0, MAX_QUERY_ROWS);
                return json(200, {
                    ok: true, write: false, rows: capped, count: rows.length,
                    truncated: rows.length > capped.length,
                    ms: Date.now() - started, mode: DB_MODE,
                });
            } catch (error) {
                return json(400, { ok: false, error: error && error.message ? error.message : String(error), mode: DB_MODE });
            } finally {
                if (db) db.close();
            }
        }).catch((error) => {
            json(400, { ok: false, error: `Could not read the request body: ${error.message}`, mode: DB_MODE });
        });
        return;
    }

    // Log tail. `cursor` is a sequence number: the caller sends the last one it
    // saw and gets only what came after, so a poll can never multiply a line.
    const since = Number(query.get('cursor') || 0) || 0;
    const total = cursor;
    const skip = Math.max(0, lines.length - Math.min(lines.length, total - since));
    return json(200, { lines: lines.slice(skip), cursor: total });
}

// --- lifecycle --------------------------------------------------------------
const idleTimer = IDLE_MS > 0
    ? setInterval(() => {
        const idle = Date.now() - lastRequestAt;
        if (idle >= IDLE_MS) {
            log('info', `idle for ${Math.round(idle / 1000)}s, stopping`);
            shutdown('idle');
        }
    }, Math.min(30_000, Math.max(5_000, Math.floor(IDLE_MS / 4))))
    : null;
if (idleTimer && typeof idleTimer.unref === 'function') idleTimer.unref();

function shutdown(reason) {
    log('info', `stopping (${reason})`);
    if (appChild) {
        try {
            appChild.kill();
        } catch {
            // Already gone.
        }
    }
    server.close(() => process.exit(0));
    // Do not wait forever on a hanging keep-alive connection.
    setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGTERM', () => shutdown('signal'));
process.on('SIGINT', () => shutdown('signal'));
if (process.env.VCORE_MANAGED_SLOT === '1') {
    process.stdin.resume();
    process.stdin.on('end', () => shutdown('host disconnected'));
}

// A node app is rebuilt by the runtime, not by a file watcher: `rev` and the
// injected reload script only exist for html.
if (KIND === 'html') startWatch();

server.on('error', (error) => {
    log('error', `listen failed: ${error.message}`);
    process.stdout.write(JSON.stringify({ event: 'error', message: error.message }) + '\n');
    process.exit(1);
});

server.listen(Number(args.port || 0), String(args.host || '127.0.0.1'), () => {
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    log('info', `${SLOT} slot listening on 127.0.0.1:${port}`, { root: ROOT, kind: KIND, entry: ENTRY });
    if (KIND === 'node') {
        // The handshake waits for the app: startNodeRuntime announces once the
        // child answers, so `state: running` never means "the port is open but
        // nothing is behind it".
        startNodeRuntime(port);
        return;
    }
    // Handshake line. The API reads the first line and only then reports running.
    announce(port);
});
