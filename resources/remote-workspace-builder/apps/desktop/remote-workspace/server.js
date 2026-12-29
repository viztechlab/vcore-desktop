#!/usr/bin/env node
/**
 * vcore-workspace - expose a local folder as a REST API for VCORE AI Cowork.
 *
 * A tiny zero-dependency HTTP server (Node built-ins only) that lets the
 * VCORE server (and its AI agents) browse/read/write files in a folder on
 * this machine over the local network. Auth is a single Bearer token that
 * the VCORE server generates and the user pastes into the config.
 *
 * Usage:
 *   node server.js --port 8787 --token rw_abc...
 *   # or via config.json next to the exe:
 *   # { "port": 8787, "token": "rw_abc...", "roots": ["D:\\Projects\\A"] }
 *
 * The FOLDER is not configured here. VCORE picks a folder per chat with its own
 * picker and registers it through POST /api/settings { roots }. One machine can
 * therefore serve several project folders at once, which a single `--folder`
 * could not express.
 *
 * Web UI (LOOPBACK ONLY - the page is the EXE's own UI; the Electron window
 * renders ui/index.html over IPC and never fetches it):
 *   GET  /                       -> control panel (token, port, logs)
 *   GET  /api/info               -> { version, folder, allowedRootCount, port, host, ... }
 *   POST /api/settings           -> { token?, port?, roots?, tls? } -> { saved, restartNeeded }
 *   POST /api/restart            -> respawn the process (needed after port change)
 *   GET  /api/logs               -> { logs: [line] }
 *
 * Auth: every OTHER route needs `Authorization: Bearer <token>`. The control
 * panel page (`/`) and `GET /api/info` are unauthenticated but LOOPBACK-ONLY, so
 * a LAN peer cannot read them (it gets a 404). The single unauthenticated WRITE
 * is the first-run bootstrap of POST /api/settings, also loopback-only - see the
 * request handler. /api/info deliberately omits absolute folder paths.
 *
 * Endpoints (all require `Authorization: Bearer <token>`):
 *   GET  /health                 -> { ok, folder, allowedRoots, fileCount, sizeBytes }
 *   GET  /api/browse?path=       -> { path, parent, entries, roots } (dirs only)
 *   GET  /api/directory-stat?path= -> { exists, isDirectory, allowed }
 *   GET  /api/list?path=         -> [{ name, type, size, modifiedAt }]
 *   GET  /api/search?path=&q=    -> [{ path, name, type }] one request, name match
 *   GET  /api/read?path=         -> { name, size, content } (text) | { base64 } (binary)
 *   POST /api/write              -> { path, written }   body: { path, content }
 *   POST /api/mkdir              -> { path, created }   body: { path }
 *   POST /api/delete             -> { path, deleted }   body: { path }
 *                                   409 { error, code: 'IN_USE' } when the folder
 *                                   is held open by another process (OneDrive
 *                                   sync, an open file, a terminal cwd)
 *   POST /api/move               -> { from, to, moved } body: { from, to }
 *   POST /api/rename             -> { from, to, renamed } body: { from, to }
 *   GET  /api/download?path=     -> binary stream (Content-Disposition)
 *   POST /api/upload?path=       -> multipart/form-data (field "files")
 *   GET  /api/glob?pattern=&path=-> [relative paths]
 *   GET  /api/grep?pattern=&path=&maxResults= -> [{ path, line, lineNumber }]
 *   POST /api/exec               -> { exit, stdout, stderr, timedOut, durationMs }
 *                                   body: { command, cwd?, timeoutMs? }
 *   POST /api/exec/promote       -> { id, pid, command, cwd, startedAt }
 *                                   body: { runId }  (adopt a STREAMING run)
 *   POST /api/exec/background    -> { id, pid, command, cwd, startedAt }
 *                                   body: { command, cwd? }  (detached + tracked)
 *   GET  /api/exec/processes     -> { processes: [{ id, pid, running, exit, stdout, stderr, ... }] }
 *   POST /api/exec/kill          -> { id, pid, killed, wasRunning }  body: { id | pid }
 *   POST /api/ws-ticket          -> { ticket, expiresInMs }  body: { path, key? }
 *   POST /api/lsp                -> { definitions | references | hover | symbols }
 *   POST /api/office             -> run the bundled officecli (args[], cwd) -> { ok, exit, stdout, stderr }
 *                                   body: { operation, path, line?, character? }
 *   GET  /api/audit?limit=       -> { entries: [{ ts, action, ... }] }
 *   POST /api/browser/run        -> { ok, stepCount, results }  body: { key, steps, timeout?, storageState? }
 *   POST /api/browser/open       -> { visible, url }            body: { key, storageState?, preset?, fps? }
 *   POST /api/browser/close      -> { ok, closed, storageState? } body: { key, captureState? }
 *   GET  /api/browser/state?key= -> { state }
 *   GET  /api/browser/screenshot?key= -> { dataUrl }
 *   GET  /api/browser/downloads?key= -> { downloads: [{ profile, name, sizeBytes, mtimeMs }] }
 *   POST /api/browser/download-keep -> { name }  body: { key, profile, name, dest }  (move into the shared folder)
 *   POST /api/browser/<op>       -> { ok, url? }  op = goto|nav|resize|click|dblclick|type|key|scroll|hover|mouse|quality|stream
 *                                    (`stream` takes { fps, preset }: it restarts the CDP screencast, because
 *                                    `everyNthFrame` and the quality/size are fixed when it starts)
 *                                   body: { key, ...opArgs }
 *   GET  /api/git/status         -> { initialized, branch, branches, remoteBranches, tracking, ahead, behind, status: [{ path, index, worktree }] }
 *   GET  /api/git/log?limit=&branches= -> [{ hash, parents, subject, author, date, refs, graph }]
 *   GET  /api/git/commit-files?hash= -> { files: [{ file, status }] }  (files the COMMIT changed)
 *   GET  /api/git/diff?hash=&path= -> { diff } | { files: [{ file, status, additions, deletions }] }
 *   GET  /api/git/show?hash=&path= -> { content }              (user's repo)
 *   GET  /api/git/snapshot-show?hash=&path= -> { content }     (shadow snapshot tree)
 *   POST /api/git/init           -> { ok }            body: {}
 *   POST /api/git/stage          -> { ok }            body: { paths?: [] }
 *   POST /api/git/unstage        -> { ok }            body: { paths?: [] }
 *   POST /api/git/discard        -> { ok }            body: { paths?: [] }
 *   POST /api/git/snapshot       -> { ok, hash }      body: {}   (checkpoint tree)
 *   POST /api/git/restore        -> { ok }            body: { hash, paths?: [] }
 *   POST /api/git/commit         -> { hash }          body: { message }
 *   POST /api/git/amend          -> { hash }          body: { message? }
 *   POST /api/git/branch         -> { ok }            body: { name, create? }
 *   POST /api/git/merge          -> { ok, error? }    body: { ref }
 *   POST /api/git/remote         -> { ok, url? }      body: { action: 'get'|'add'|'set-url'|'remove', url? }
 *   POST /api/git/push           -> { ok, error? }    body: { token? }
 *   POST /api/git/pull           -> { ok, error? }    body: { token? }
 *   POST /api/git/fetch          -> { ok, error? }    body: { token? }  (--prune, no worktree change)
 *
 * WebSocket (upgrade on the same port, `Authorization: Bearer <token>` or
 * `?token=` query - browsers cannot set headers on a WS handshake):
 *   /api/terminal/ws             -> interactive PTY. Binary frames carry the
 *                                   raw terminal bytes; text frames carry JSON
 *                                   control messages ({ type: 'resize', cols, rows }
 *                                   | { type: 'input', data } | { type: 'ping' }).
 *                                   Server sends { type: 'ready', pid, shell } on
 *                                   open and { type: 'exit', code } on close.
 *   /api/browser/ws?key=<thread> -> live browser frames. Binary frames carry
 *                                   raw JPEG (CDP screencast); text frames carry
 *                                   JSON control ({ type: 'ping' }).
 *
 * Security:
 *   - Bearer token required on every request (constant-time compare).
 *   - Path traversal is rejected (mirrors VCORE resolveSafe).
 *   - Listens on the LAN interface only (default 0.0.0.0 - change with --host).
 *   - No secrets on disk beyond the token in config.json (chmod 600).
 *   - /api/exec runs a shell command in the shared folder. It is a REMOTE
 *     CODE EXECUTION surface: keep the token secret and the port on the LAN.
 *   - /api/git/* runs git in the shared folder. `git push`/`pull` accept a
 *     token in the body and never persist it (the remote URL stays clean).
 *   - Every privileged action (exec / terminal / git / lsp) and every failed
 *     auth attempt is appended to `.vcore-audit.log` in the shared folder.
 *     The log is a RECORD, not a gate - it never blocks a request. It never
 *     contains the Bearer token, a git PAT, or any file content.
 */
'use strict';

const http = require('http');
const https = require('https');
const zlib = require('zlib');
const tls = require('tls');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, spawnSync, execFile } = require('child_process');
const { attachTerminal, ptyAvailable } = require('./terminal');
const { runLsp, lspAvailable } = require('./lsp');
const { attachBrowser, browserAvailable, browserWorks, resetBrowserProbe } = require('./browser');
const { renderMotion } = require('./motion');
// ffmpeg/Playwright media operations (probe/extract/optimize/concat/scroll).
// Light to load: ffmpeg is spawned per call and Playwright stays lazy.
const media = require('./media');
// The HyperFrames CLI, run here because the composition folder is here.
// Installed on demand into a per-user cache (see cli.js for why not bundled).
const cli = require('./cli');
const { audit, readAudit, logPathFor, migrateLegacy } = require('./audit');
// Repository binding: which account answers a git network command typed in a
// shell, and the credential helper a bound repo runs (see git-binding.js).
const gitBinding = require('./git-binding');
const gitCredential = require('./git-credential-helper');
// "Sign in on this machine": store a pasted token where git itself keeps one, so
// a terminal on this machine can clone/push without VCORE (see the module).
const machineLogin = require('./git-machine-login');
const { formatFile: formatProjectFile } = require('./format-project');
const { generateSelfSigned } = require('./self-signed');
const selfUpdate = require('./self-update');
const lazy = require('./lazy-resources');

// ── Version ───────────────────────────────────────────────────────────────

/**
 * The version reported by GET /health, so the VCORE side can tell which
 * client build it is talking to (a stale EXE is otherwise indistinguishable
 * from a current one). Read from package.json, which electron-builder also
 * uses for the EXE metadata - one place to bump.
 */
const APP_VERSION = (() => {
    try { return require('./package.json').version || '0.0.0'; } catch { return '0.0.0'; }
})();

// ── WebSocket tickets ─────────────────────────────────────────────────────
//
// Browsers cannot set an Authorization header on a WebSocket handshake, so the
// terminal and browser sockets used to authenticate with `?token=<bearer>`.
// That URL is an EDR signature: `http://host:port/.../ws?token=...` plus a
// shell spawn reads as a reverse shell, and endpoint protection (verified:
// "Network Attack Defense ... Attack.ReverseShell.1") resets the connection
// before the handshake - which looks like an unreachable server, not a block.
//
// So the bearer token never goes in a URL now. The API asks for a one-shot
// ticket over authenticated HTTPS (the token rides in the Authorization
// header) and hands only that opaque value to the socket. Tickets are random,
// expire in seconds, are single use, and grant nothing on their own.
const WS_TICKET_TTL_MS = 30_000;
const WS_TICKET_MAX = 256;
/** Socket paths a ticket may be minted for - a ticket is worthless elsewhere. */
const WS_TICKET_PATHS = new Set(['/api/terminal/ws', '/api/browser/ws']);
const wsTickets = new Map();

/** Mint a one-shot ticket for (path, key). Returns the opaque value. */
function issueWsTicket(pathname, key) {
    const now = Date.now();
    for (const [t, rec] of wsTickets) {
        if (rec.expiresAt <= now) wsTickets.delete(t);
    }
    // Hard cap: a caller looping /api/ws-ticket must not grow this without bound.
    while (wsTickets.size >= WS_TICKET_MAX) {
        const oldest = wsTickets.keys().next().value;
        if (oldest === undefined) break;
        wsTickets.delete(oldest);
    }
    const ticket = crypto.randomBytes(32).toString('base64url');
    wsTickets.set(ticket, { pathname, key: String(key || ''), expiresAt: now + WS_TICKET_TTL_MS });
    return ticket;
}

/**
 * Redeem a ticket for (pathname, key). Single use: a valid ticket is deleted
 * before it is returned, so a leaked URL cannot be replayed.
 */
function redeemWsTicket(ticket, pathname, key) {
    const rec = wsTickets.get(ticket);
    if (!rec) return false;
    wsTickets.delete(ticket);
    if (rec.expiresAt <= Date.now()) return false;
    if (rec.pathname !== pathname) return false;
    if (rec.key && rec.key !== String(key || '')) return false;
    return true;
}

// ── Config ────────────────────────────────────────────────────────────────

function parseArgs(argv) {
    const out = {};
    for (let i = 2; i < argv.length; i++) {
        const a = argv[i];
        if (a.startsWith('--')) {
            const key = a.slice(2);
            const val = argv[i + 1];
            if (val !== undefined && !val.startsWith('--')) {
                out[key] = val;
                i++;
            } else {
                out[key] = true;
            }
        }
    }
    return out;
}

/** Normalize a single token or token list into a unique non-empty array. */
function normalizeTokens(value) {
    const list = [];
    const push = (raw) => {
        const t = String(raw ?? '').trim();
        if (!t || /[\r\n]/.test(t)) return;
        if (!list.includes(t)) list.push(t);
    };
    if (Array.isArray(value)) value.forEach(push);
    else if (typeof value === 'string') value.split(/\r?\n|,/).forEach(push);
    return list;
}

function loadConfig() {
    const args = parseArgs(process.argv);
    // When compiled with `bun build --compile`, process.execPath is the exe;
    // when run via `node server.js`, it is node.exe - so prefer the script
    // dir, then the exe dir, then the CWD.
    const scriptDir = __dirname;
    const exeDir = path.dirname(process.execPath);
    const candidates = [
        path.join(scriptDir, 'config.json'),
        path.join(exeDir, 'config.json'),
        path.join(process.cwd(), 'config.json'),
    ];
    const configPath = args.config
        ? path.resolve(args.config)
        : (process.env.VCORE_CONFIG_PATH
            // The Electron shell tells us the REAL (writable, per-user) config
            // path before requiring this module. Without it we default to a path
            // inside the read-only app.asar, which both loses settings and made
            // TLS fall back to plaintext HTTP (cert dir not writable in asar).
            ? path.resolve(process.env.VCORE_CONFIG_PATH)
            : (candidates.find((c) => fs.existsSync(c)) ?? candidates[0]));
    let file = {};
    try {
        const raw = fs.readFileSync(configPath, 'utf8');
        // PowerShell 5.1 writes `Set-Content -Encoding UTF8` as UTF-8 WITH a BOM,
        // and `JSON.parse` refuses a leading BOM. The failure used to land in the
        // bare `catch` below, so the agent silently started with DEFAULTS: port
        // 8787 instead of the configured one, and NO TOKEN - which reads as
        // "first-run mode" and leaves the API unable to authenticate. Same trap
        // as the artifact sidecars (see readSidecar in the API).
        file = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
    } catch {
        // No config.json - fall back to CLI args only.
    }
    const cfg = { ...file, ...args };
    // Port 0 means "let the OS pick an ephemeral port". The SSH agent uses it
    // (VCORE tunnels to whatever port comes up, so the number never needs to be
    // stable), and `Number(cfg.port) || 8787` would silently turn it into 8787.
    const port = cfg.port === 0 || cfg.port === '0' ? 0 : (Number(cfg.port) || 8787);
    const folder = cfg.folder ? path.resolve(cfg.folder) : '';
    const rawTokens = args.tokens !== undefined
        ? normalizeTokens(String(args.tokens).split(','))
        : args.token !== undefined
            ? normalizeTokens(args.token)
            : (Array.isArray(cfg.tokens) && cfg.tokens.length
                ? normalizeTokens(cfg.tokens)
                : normalizeTokens(cfg.token));
    const tokens = rawTokens;
    const token = tokens[0] || '';
    const host = String(cfg.host || '0.0.0.0');
    const noOpen = cfg['no-open'] === true;
    // TLS is ON by default: the terminal/browser WebSocket over PLAIN HTTP on a
    // LAN IP reads as a reverse shell to endpoint protection. Turn it off only
    // when something else already terminates TLS (an external reverse proxy or
    // an SSH tunnel, OpenChamber-style). Config: `{ "tls": false }` or `--no-tls`.
    const tls = args['no-tls'] ? false : cfg.tls !== false;
    // Extra per-chat roots VCORE registered. MUST be loaded back: they are
    // WRITTEN to config.json by saveConfigToDisk, and forgetting them on the
    // next launch made every per-chat folder vanish from allowedRoots(), so
    // every remote file operation 400'd with "outside the allowed workspace
    // roots" until VCORE re-registered (subject to a 5-minute TTL).
    const roots = Array.isArray(cfg.roots) ? cfg.roots.filter(Boolean) : [];
    // No token = FIRST-RUN mode: the control panel is open so the user can
    // paste one or more tokens; the file APIs stay locked until one is saved.
    if (!tokens.length) {
        console.warn('[vcore-workspace] WARNING: no token configured - first-run mode. Open the control panel and save a token to lock it.');
    }
    // A missing or unset root is NOT fatal any more. VCORE picks the folder
    // per chat (see /api/browse), so "no root configured yet" is the normal
    // first-run state. Exiting here used to make the app die on launch and
    // loop when a previously-shared folder was moved or deleted.
    if (folder && (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory())) {
        console.warn(`[vcore-workspace] WARNING: configured folder is missing, ignoring it: ${folder}`);
        return { port, folder: '', token, tokens, host, configPath, noOpen, tls, roots };
    }
    return { port, folder, token, tokens, host, configPath, noOpen, tls, roots };
}

const CONFIG = loadConfig();

// ── In-process API (used by the Electron shell) ───────────────────────────
// The Electron main process requires() this file and calls
// startServerWithConfig() instead of spawning a child - this sidesteps the
// portable-EXE spawn/ENOENT issue entirely (the server runs inside the
// Electron process, no second process needed).

/** Start listening with explicit config. Resolves once the server is up. */
function startServerWithConfig(cfg) {
    return new Promise((resolve, reject) => {
        try {
            // Explicit `undefined` check, NOT truthiness. STATE starts as a copy
            // of the config file, so a truthy-only guard makes a value
            // impossible to CLEAR: passing folder:'' would silently keep the
            // folder from config.json, which then acts as an allowed root the
            // user never granted and cannot see or revoke. It also made a
            // caller believe it started with no root while /health reported one.
            if (cfg.folder !== undefined) STATE.folder = String(cfg.folder || '').trim();
            if (cfg.tokens !== undefined) STATE.tokens = normalizeTokens(cfg.tokens);
            else if (cfg.token !== undefined) STATE.tokens = normalizeTokens(cfg.token);
            if (cfg.port) STATE.port = Number(cfg.port) || STATE.port;
            if (cfg.host) STATE.host = String(cfg.host);
            if (cfg.configPath) STATE.configPath = String(cfg.configPath);
            // Same "impossible to clear" trap as `folder` above: a stale roots
            // list must be replaceable, not merely additive.
            if (cfg.roots !== undefined) {
                STATE.roots = Array.isArray(cfg.roots) ? cfg.roots.filter(Boolean) : [];
            }
            // An empty root is valid (VCORE picks a folder per chat). Only a
            // root that was explicitly set but does not exist is an error.
            if (STATE.folder && (!fs.existsSync(STATE.folder) || !fs.statSync(STATE.folder).isDirectory())) {
                throw new Error('Folder does not exist or is not a directory: ' + STATE.folder);
            }
            if (!STATE.folder) {
                logLine('No root configured - VCORE picks a folder per chat when it selects a remote workspace.');
            }
            // One-time move of a pre-upgrade in-folder audit log to app data.
            migrateLegacy(STATE.folder);
            // Interactive terminal (WebSocket upgrade on the same port).
            // Attached once; the handler reads the live token/folder from STATE
            // so a settings change applies to the next connection.
            if (!terminal) {
                terminal = attachTerminal(server, () => ({ tokens: STATE.tokens, folder: STATE.folder }), logLine, redeemWsTicket, (f) => { try { return safePath(f); } catch { return undefined; } });
            }
            // Client-side browser (Playwright + Chromium on THIS machine).
            // Attached once; the handler reads the live token/folder from STATE.
            if (!browser) {
                browser = attachBrowser(server, () => ({ tokens: STATE.tokens, folder: STATE.folder, resolveFile: (rel) => safePath(rel) }), logLine, redeemWsTicket);
            }
            server.listen(STATE.port, STATE.host, () => {
                // With `port: 0` the OS assigned the real port; adopt and publish it.
                noteListeningPort();
                // Report the ACTUAL policy, not just the default root. The old
                // `serving ${STATE.folder}` line claimed a folder was shared
                // even when it was empty or when only extra roots were
                // registered - which is exactly how a stale folder hides.
                const roots = allowedRoots();
                logLine(roots.length
                    ? `roots: ${roots.join(', ')}`
                    : 'roots: none yet (VCORE registers one per chat)');
                logLine(`listening on ${SCHEME}://${STATE.host}:${STATE.port}`);
                logLine(`terminal: ${ptyAvailable() ? 'available' : 'unavailable (node-pty missing)'}`);
                logLine(`browser: ${browserAvailable() ? 'available' : 'unavailable (playwright missing)'}`);
                resolve({ ok: true, port: STATE.port });
            });
            server.once('error', (err) => {
                reject(Object.assign(new Error('Listen failed: ' + err.message), { status: 500 }));
            });
        } catch (e) {
            reject(e);
        }
    });
}

/** Stop the in-process HTTP server (no-op if not running). */
function stopServerInProcess() {
    return new Promise((resolve) => {
        if (terminal) {
            try { terminal.closeAll(); } catch { /* best effort */ }
        }
        if (browser) {
            try { void browser.closeAll(); } catch { /* best effort */ }
        }
        if (!server.listening) {
            resolve({ ok: true, stopped: false });
            return;
        }
        server.close(() => resolve({ ok: true, stopped: true }));
        setTimeout(() => resolve({ ok: true, stopped: true }), 500);
    });
}

module.exports = {
    startServerWithConfig,
    stopServerInProcess,
    getRuntimeInfo,
    getUpdateInfo,
    runSelfUpdateNow,
    applyUpdateNow,
    setUpdateStateSink,
};

/**
 * Update offer for the control panel (Electron IPC, not HTTP): the newest
 * version VCORE advertised, the signed link to it, whether the local build is
 * behind, and the live local update state (downloading / ready / applying).
 * Read-only.
 */
function getUpdateInfo() {
    const info = STATE.updateInfo || null;
    const local = selfUpdate.status();
    return {
        version: APP_VERSION,
        latestVersion: info?.version || local.stagedVersion || null,
        updateAvailable: !!(local.stagedVersion || (info?.version && selfUpdate.versionLess(APP_VERSION, info.version))),
        apiUrl: info?.apiUrl || null,
        /** {phase, progress, stagedVersion, lastUpdate, canApply, error} */
        update: local,
    };
}

/**
 * Self-update state in a flat, JSON-friendly shape for VCORE.
 *
 * The desktop panel reads the same numbers over IPC (`getUpdateInfo`); this is
 * the copy a remote caller can see. It belongs on `/health` rather than
 * `/api/info` for two reasons: `/api/info` answers loopback only (VCORE talks to
 * this machine over the LAN), and `/health` is ALREADY the one route VCORE
 * polls - every 5 minutes for the update offer, once a second while a pushed
 * update is running.
 */
function healthUpdateState() {
    const u = selfUpdate.status();
    const p = u.progress || {};
    return {
        phase: u.phase || 'idle',
        percent: p.percent || 0,
        received: p.received || 0,
        total: p.total || 0,
        bytesPerSec: p.bytesPerSec || 0,
        stagedVersion: u.stagedVersion || null,
        error: u.error || null,
    };
}

/**
 * Download + verify the advertised update WITHOUT restarting. The panel shows
 * a progress bar; the app keeps working. Applying is a separate, explicit call
 * (`applyUpdateNow`) so a 300 MB download can never yank the app out from under
 * the user.
 */
function runSelfUpdateNow() {
    const info = STATE.updateInfo;
    if (!info || !info.url) {
        return { ok: false, error: 'No update has been offered yet. Open VCORE > AI Cowork > Remote workspaces and press Update on this machine.' };
    }
    return selfUpdate.stage({ ...info, autoApply: false });
}

/** Install an already-downloaded update: hands over to the staged build. */
function applyUpdateNow() {
    return selfUpdate.apply();
}

/**
 * Push update state to the UI. The Electron shell registers an emitter that
 * broadcasts it over IPC; headless mode simply has no listener.
 */
function setUpdateStateSink(fn) {
    selfUpdate.onState(fn);
}

/** Snapshot of the live path policy, for the control panel and /api/info. */
function getRuntimeInfo() {
    return { folder: STATE.folder, roots: (STATE.roots || []).slice(), allowedRoots: allowedRoots() };
}

/** Terminal hub (attached on first start; null until then). */
let terminal = null;
/** Browser hub (attached on first start; null until then). */
let browser = null;

// ── Runtime state (editable from the control panel) ───────────────────────

/** Settings live in a mutable runtime object so the control panel can update
 *  them without a process restart (folder/token apply immediately; port needs
 *  a restart via /api/restart). */
const STATE = {
    folder: CONFIG.folder,
    /**
     * Extra roots a VCORE chat may point at, beyond `folder`.
     *
     * VCORE picks a folder PER CHAT (`workspace_key = 'remote:<id>:<abs path>'`),
     * so one machine legitimately serves several project folders at once. A
     * single `folder` cannot express that: re-pointing it to satisfy one chat
     * silently moves every other chat that shares the machine. `folder` is kept
     * as the default/first root, and this list is the rest.
     */
    roots: Array.isArray(CONFIG.roots) ? CONFIG.roots.filter(Boolean) : [],
    tokens: normalizeTokens(CONFIG.tokens && CONFIG.tokens.length ? CONFIG.tokens : CONFIG.token),
    port: CONFIG.port,
    /**
     * The port as CONFIGURED (`0` = ephemeral). Kept separate from `port`, which
     * becomes the ACTUAL port once the server listens - otherwise saving the
     * config after a port-0 start would pin the random port forever.
     */
    portConfigured: CONFIG.port,
    startedAt: Date.now(),
    host: CONFIG.host,
    noOpen: CONFIG.noOpen,
    configPath: CONFIG.configPath,
    /** Serve HTTPS/WSS with a self-signed cert (default true - see loadConfig). */
    tls: CONFIG.tls !== false,
    /**
     * Newest build VCORE advertised on one of its calls:
     * { url, sha256, version, apiUrl }. In-memory on purpose - VCORE re-sends it
     * on the next call (the health poll does), and a stale offer after a restart
     * must never be applied.
     */
    updateInfo: null,
    logs: [],           // ring buffer of recent log lines
};

function logLine(msg) {
    const line = `[${new Date().toISOString()}] ${msg}`;
    STATE.logs.push(line);
    if (STATE.logs.length > 200) STATE.logs.shift();
    console.log(line);
}

// --- Crash containment ---------------------------------------------------
// This process IS the workspace for every chat on the machine. Node's default
// for both events below is "print the stack and exit", so ONE bad request used
// to take the agent down and leave the operator pressing Start with no
// explanation anywhere they could see.
//
// Staying alive is the right call: the failure is almost always per-REQUEST
// (a path that cannot be opened, a stream that broke mid-flight), not a
// corrupted process - the listener, the token and every other chat keep
// working. The stack goes to agent.log, which is where the operator looks.
//
// `crashed` is what makes "a crash leaves state.json behind" actually true:
// `process.on('exit')` runs for an uncaught exception too, so the old
// unconditional removeStateFile() erased the evidence and VCORE then reported
// "no agent installed" instead of "the agent stopped".
let crashed = false;

function reportFatal(kind, err) {
    crashed = true;
    const detail = err && err.stack ? err.stack : String(err);
    try { logLine(`${kind}: ${detail}`); } catch { /* logging must never throw */ }
    try { console.error(`[vcore-workspace] ${kind}`, err); } catch { /* gone */ }
}

process.on('uncaughtException', (err) => reportFatal('uncaughtException', err));
process.on('unhandledRejection', (reason) => reportFatal('unhandledRejection', reason));

// ── Self-update wiring ────────────────────────────────────────────────────
// self-update.js owns the whole lifecycle: download + verify while the app
// keeps running, then the NEW build copies itself over the old EXE once it is
// up (see that file for why no external helper is spawned). `booted()` records
// this start and confirms the swap that produced it - or hands the install to
// adopt() when this process IS the staged build - so it runs as early as
// possible.
selfUpdate.configure({
    appVersion: APP_VERSION,
    configPath: STATE.configPath,
    log: logLine,
});
selfUpdate.booted();

function saveConfigToDisk() {
    try {
        // `roots` is persisted because VCORE grows it when a chat picks a new
        // folder; without it an EXE restart would forget every root but one.
        const tokens = normalizeTokens(STATE.tokens);
        const file = { port: STATE.portConfigured, folder: STATE.folder, token: tokens[0] || '', host: STATE.host };
        if (tokens.length > 1) file.tokens = tokens;
        if (STATE.roots && STATE.roots.length) file.roots = STATE.roots;
        // Persist TLS only when it is OFF, so the default (on) stays implicit and
        // a hand-edited config is not overwritten with a redundant `tls: true`.
        if (STATE.tls === false) file.tls = false;
        fs.writeFileSync(STATE.configPath, JSON.stringify(file, null, 2), 'utf8');
        return true;
    } catch (e) {
        logLine('Failed to write config: ' + e.message);
        return false;
    }
}

// ── Runtime state file (agent mode) ────────────────────────────────────────

/**
 * Where the agent publishes what it is actually running.
 *
 * The SSH transport starts the agent with `port: 0`, so VCORE cannot know the
 * port in advance: it reads this file over SFTP after the start, then tunnels to
 * that port. The path is explicit (`VCORE_STATE_PATH`) because config.json lives
 * inside the version directory while the state is per machine.
 */
function stateFilePath() {
    return process.env.VCORE_STATE_PATH
        ? path.resolve(process.env.VCORE_STATE_PATH)
        : path.join(path.dirname(STATE.configPath), 'state.json');
}

function writeStateFile() {
    try {
        fs.writeFileSync(stateFilePath(), JSON.stringify({
            version: APP_VERSION,
            pid: process.pid,
            port: STATE.port,
            host: STATE.host,
            os: process.platform,
            arch: process.arch,
            startedAt: STATE.startedAt,
            capabilities: capabilities(),
        }, null, 2), 'utf8');
    } catch (e) {
        logLine('Failed to write the state file: ' + e.message);
    }
}

/**
 * Capability probes must NEVER stop the agent from announcing its port.
 *
 * `browserWorks()`/`officeCliWorks()` run a binary; a bug (or a missing library
 * that makes the probe itself throw) used to abort the state-file write, so the
 * process was up but VCORE waited forever for a port. Each probe is isolated.
 */
function capabilities() {
    const caps = { batch: true, lsp: true, httpFetch: true, background: true, terminal: false, browser: false, office: false, search: 'walker' };
    try { caps.terminal = ptyAvailable(); } catch { /* keep false */ }
    try { caps.browser = browserWorks() || false; } catch { /* keep false */ }
    try { caps.office = officeCliWorks(); } catch { /* keep false */ }
    // Which engine /api/grep and /api/glob use here: 'ripgrep' (fast,
    // ignore-aware) or the built-in JS walker (slower). Perf diagnosis only.
    try { caps.search = rgBinary() ? 'ripgrep' : 'walker'; } catch { /* keep walker */ }
    return caps;
}

function removeStateFile() {
    // A CLEAN exit removes the state file; a crash leaves it behind on purpose.
    // VCORE checks whether the pid is alive, so a stale file reads as "the agent
    // stopped" (with the pid and port it had) rather than "never installed" -
    // which is the difference between an actionable message and a dead end.
    if (crashed) {
        try { logLine('state.json kept: the process is exiting after a crash.'); } catch { /* gone */ }
        return;
    }
    try { fs.unlinkSync(stateFilePath()); } catch { /* not there */ }
}

/**
 * Adopt the ACTUAL port after listen (with `port: 0` the OS assigns it), then
 * publish it. Called by both entries, so /health never reports 0.
 */
function noteListeningPort() {
    try {
        const addr = server.address();
        if (addr && typeof addr === 'object' && addr.port) STATE.port = addr.port;
    } catch { /* not listening */ }
    writeStateFile();
    // The helper's endpoint points at THIS listener, so it is (re)installed
    // whenever the port is known - first listen and a port-change restart alike.
    void installGitCredentialHelper();
}

// ── Path policy ───────────────────────────────────────────────────────────

/** True when `child` sits at or under `parent` (case-insensitive on Windows). */
function isUnder(child, parent) {
    const norm = (p) => {
        const r = path.resolve(p);
        return process.platform === 'win32' ? r.toLowerCase() : r;
    };
    const c = norm(child);
    const p = norm(parent);
    if (c === p) return true;
    const withSep = p.endsWith(path.sep) ? p : p + path.sep;
    return c.startsWith(withSep);
}

/**
 * Every root this server may touch: the configured folder plus the extra
 * per-chat roots. Duplicates and non-existent entries are dropped so a stale
 * root in config.json cannot make containment checks depend on entry order.
 */
function allowedRoots() {
    const out = [];
    for (const r of [STATE.folder, ...(STATE.roots || [])]) {
        if (!r) continue;
        let resolved;
        try { resolved = path.resolve(String(r)); } catch { continue; }
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) continue;
        if (!out.some((x) => isUnder(resolved, x) && isUnder(x, resolved))) out.push(resolved);
    }
    return out;
}

function pathError(message) {
    const err = new Error(message);
    err.status = 400;
    return err;
}

/**
 * Resolve a caller-supplied path to an absolute path inside an ALLOWED root.
 *
 * Accepts an absolute path (e.g. `D:\\Projects\\A`) or a relative one (resolved
 * against the default root), because VCORE addresses a remote folder per chat
 * and that folder may be anywhere the user has allowed. What stays forbidden is
 * a path that escapes every allowed root - a `..` segment still fails outright
 * rather than being silently stripped, since a LAN-exposed server should never
 * guess that a traversal was a typo.
 */
function safePath(rawPath) {
    const raw = String(rawPath ?? '').trim();
    if (!raw || raw === '.') {
        if (!STATE.folder) throw pathError('No workspace folder selected yet.');
        return STATE.folder;
    }
    if (raw.includes('\0')) {
        throw pathError('Invalid path: null byte rejected.');
    }
    const segments = raw.replace(/\\/g, '/').split('/');
    if (segments.some((s) => s === '..')) {
        throw pathError('Invalid path: traversal detected.');
    }
    const base = STATE.folder || process.cwd();
    return path.resolve(base, path.normalize(raw));
}

/**
 * Resolve a path for BROWSE-ONLY operations (directory discovery before a root
 * is chosen). Unlike safePath this is not restricted to the allowed roots -
 * the whole point is to look around before allowing something.
 *
 * Safe to expose because every caller of this is read-only (list / stat). It
 * must never be used by write, delete, exec, git or lsp.
 */
function browsePath(rawPath) {
    const raw = String(rawPath ?? '').trim();
    // Empty / '.' mean "the default start" (the user's home). '/' is NOT
    // special: on Linux it is the real filesystem root AND the entry the drive
    // list offers, so treating it as "home" made the top of the tree
    // unreachable (browsing /var, /opt, ... was impossible).
    if (!raw || raw === '.') {
        const home = process.env.USERPROFILE || process.env.HOME || '';
        return home && fs.existsSync(home) ? home : rootsForBrowsing()[0] || process.cwd();
    }
    const segments = raw.replace(/\\/g, '/').split('/');
    if (segments.some((s) => s === '..')) {
        throw pathError('Invalid path: traversal detected.');
    }
    return path.resolve(path.normalize(raw));
}

/**
 * The top of the browse tree: one entry per drive on Windows, or `/` elsewhere.
 * This is what lets the picker reach a folder that was never configured.
 */
function rootsForBrowsing() {
    if (process.platform !== 'win32') return ['/'];
    const out = [];
    for (let c = 65; c <= 90; c++) {
        const drive = String.fromCharCode(c) + ':' + path.sep;
        try { if (fs.existsSync(drive)) out.push(drive); } catch { /* no such drive */ }
    }
    return out;
}

// ── Helpers ───────────────────────────────────────────────────────────────

/**
 * Constant-time token comparison (timing-safe).
 *
 * Returns FALSE when no token is configured. That early return is the whole
 * point: `Buffer.from('')` equals `Buffer.from('')`, so the naive comparison
 * authorises EVERY request - including one with no Authorization header at
 * all - while STATE.tokens is still empty. That would leave every endpoint
 * (exec, read, write, delete, terminal) wide open on a server that has not
 * been given a token yet. The one thing that must work before a token exists
 * is the first-run bootstrap, and that is handled explicitly in the request
 * handler instead of being an accident of an empty-string compare.
 */
function tokenMatches(provided) {
    const tokens = Array.isArray(STATE.tokens) ? STATE.tokens : [];
    if (!tokens.length) return false;
    const a = Buffer.from(String(provided || ''));
    let ok = false;
    for (const token of tokens) {
        const b = Buffer.from(token);
        if (a.length === b.length && crypto.timingSafeEqual(a, b)) ok = true;
    }
    return ok;
}

/**
 * True when the request comes from THIS machine.
 *
 * The control panel is reachable from the whole LAN (the server binds
 * 0.0.0.0), so "is this the local PC?" can only be answered from the socket
 * peer address - never from a header, which the caller controls.
 */
function isLoopback(req) {
    const ip = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
    return ip === '127.0.0.1' || ip === '::1';
}

/** Recursive dir stats (best effort). */
function dirStats(absPath) {
    let fileCount = 0;
    let sizeBytes = 0;
    try {
        const walk = (dir) => {
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, e.name);
                if (e.isDirectory()) {
                    walk(full);
                } else {
                    fileCount++;
                    try { sizeBytes += fs.statSync(full).size; } catch { /* ignore */ }
                }
            }
        };
        walk(absPath);
    } catch { /* missing dir = 0/0 */ }
    return { fileCount, sizeBytes };
}

/** Names that are ALWAYS hidden from a listing, whatever the toggles say.
 *
 *  - `.skills` is VCORE's own read-only junction farm (`ensureSkillLinks`): every
 *    entry is a symlink into `storage/private/cowork/skills`, so showing it only
 *    invites the user (or the agent) to edit something that is not real content.
 *  `.vcore` stays VISIBLE on purpose: it holds VCORE's scratch output
 *  (`.vcore/browser`, `.vcore/converted`, `.vcore/generated`) that the user can
 *  open from the tree.
 */
const ALWAYS_HIDDEN_ENTRIES = new Set(['.skills']);

/**
 * Entry names inside `dir` that git ignores, in ONE call.
 *
 * `git check-ignore --stdin` answers for the whole listing at once, so a
 * directory crawl never pays a process per entry. Exit 1 means "none matched"
 * and anything else non-zero (128 = not a repository) leaves the listing
 * untouched - a folder outside a repo simply has nothing ignored.
 */
function gitIgnoredNames(dir, names) {
    if (!names.length) return new Set();
    try {
        const res = require('child_process').spawnSync('git', ['-C', dir, 'check-ignore', '--stdin'], {
            input: names.join('\n'),
            encoding: 'utf8',
            timeout: 5000,
            windowsHide: true,
        });
        if (res.status !== 0 && res.status !== 1) return new Set();
        return new Set(String(res.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
    } catch { return new Set(); }
}

/** List a directory (mirrors VCORE listDir shape).
 *
 * Does NOT create the directory. It used to `mkdirSync` the target, so a typo
 * or a stale path in VCORE silently materialised an empty folder on the user's
 * disk and then reported it as existing. A missing directory is a 404.
 *
 * `respectGitignore` is OpenChamber's flag (`GET /fs/list?respectGitignore=`);
 * the caller (the file tree) sets it unless the user asked to SEE ignored
 * entries. Dotfiles are NOT filtered here - the tree applies its own
 * "show hidden" choice, exactly like OpenChamber's `mapDirectoryEntries`.
 */
function listDir(rawPath, opts = {}) {
    const dir = opts.browse ? browsePath(rawPath) : safePath(rawPath);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
        const err = new Error('Directory not found: ' + (rawPath || '.'));
        err.status = 404;
        throw err;
    }
    const entries = fs.readdirSync(dir, { withFileTypes: true })
        .filter((e) => !ALWAYS_HIDDEN_ENTRIES.has(e.name));
    // One `check-ignore` pass answers BOTH questions: which entries to DROP
    // (`respectGitignore`) and which to MARK as ignored when they are shown
    // (`markIgnored`), so the file tree can dim them and the user can tell what
    // git is ignoring, exactly like a coding IDE.
    const ignored = (opts.respectGitignore || opts.markIgnored)
        ? gitIgnoredNames(dir, entries.map((e) => e.name))
        : null;
    return entries
        .filter((e) => !opts.respectGitignore || !ignored.has(e.name))
        .map((e) => {
            const full = path.join(dir, e.name);
            let isDir = e.isDirectory();
            if (!isDir && !e.isFile()) {
                try { isDir = fs.statSync(full).isDirectory(); } catch { return null; }
            }
            const stat = fs.statSync(full);
            return {
                name: e.name,
                type: isDir ? 'dir' : 'file',
                size: isDir ? null : stat.size,
                modifiedAt: stat.mtime.toISOString(),
                ...(ignored && ignored.has(e.name) ? { ignored: true } : {}),
            };
        })
        .filter((x) => x !== null)
        .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
}

/**
 * Non-ignored files under `root` from the repository index, as paths relative to
 * `root`. `null` when the folder is not inside a git repository.
 *
 * This is the fast path for search: ONE `git ls-files` process returns every
 * tracked and untracked-but-not-ignored path at once - the same index a code
 * editor's quick-open reads. `--exclude-standard` applies .gitignore, so
 * `node_modules` and build output never even enter the list.
 */
function gitFileList(root) {
    const run = require('child_process').spawnSync;
    try {
        const opts = { encoding: 'utf8', timeout: 15000, windowsHide: true, maxBuffer: 128 * 1024 * 1024 };
        const prefixRes = run('git', ['-C', root, 'rev-parse', '--show-prefix'], opts);
        if (prefixRes.status !== 0) return null;
        const prefix = String(prefixRes.stdout || '').replace(/\r?\n$/, '');
        const listRes = run('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], opts);
        if (listRes.status !== 0) return null;
        const out = [];
        for (const rel of String(listRes.stdout || '').split('\0')) {
            if (!rel) continue;
            // ls-files reports from the REPOSITORY root, while the file tree's
            // paths are relative to the folder the workspace opened.
            if (prefix && !rel.startsWith(prefix)) continue;
            out.push(prefix ? rel.slice(prefix.length) : rel);
        }
        return out;
    } catch {
        return null;
    }
}

/** Trees skipped by the walk fallback (they are what git would have ignored). */
const SEARCH_SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '__pycache__', '.venv', 'venv', 'vendor', 'target']);

/**
 * Search a workspace by NAME in ONE request.
 *
 * The file tree used to walk itself from the browser, one `/api/list` per
 * directory - hundreds of round trips on a real project, each paying its own
 * `git check-ignore`. A server answers from an index instead: `git ls-files`
 * when the folder is a repository, a bounded walk when it is not. Matching is a
 * case-insensitive substring of the entry NAME (files and directories alike) and
 * the order is stable, so a later query that matches a superset does not
 * reshuffle the rows the user is looking at.
 */
function searchFiles(rawPath, opts = {}) {
    const root = safePath(rawPath);
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
        const err = new Error('Directory not found: ' + (rawPath || '.'));
        err.status = 404;
        throw err;
    }
    const needle = String(opts.query || '').trim().toLowerCase();
    if (!needle) return [];
    const limit = Math.min(Math.max(Number(opts.limit) || 60, 1), 500);
    const found = new Map();
    const consider = (rel) => {
        if (found.size >= limit) return;
        const at = rel.lastIndexOf('/');
        const name = at === -1 ? rel : rel.slice(at + 1);
        if (!name || ALWAYS_HIDDEN_ENTRIES.has(name)) return;
        if (name.toLowerCase().includes(needle)) found.set(rel, { path: rel, name, type: 'file' });
        // A directory matches on ITS OWN name, so a folder query is answered
        // without listing the folder (which is the whole point of the index).
        let dir = at === -1 ? '' : rel.slice(0, at);
        while (dir) {
            const cut = dir.lastIndexOf('/');
            const dirName = cut === -1 ? dir : dir.slice(cut + 1);
            if (dirName.toLowerCase().includes(needle) && !ALWAYS_HIDDEN_ENTRIES.has(dirName)) {
                found.set(dir, { path: dir, name: dirName, type: 'dir' });
            }
            dir = cut === -1 ? '' : dir.slice(0, cut);
        }
    };

    const indexed = opts.respectGitignore === false ? null : gitFileList(root);
    if (indexed) {
        for (const rel of indexed) {
            consider(rel);
            if (found.size >= limit) break;
        }
    } else {
        // No repository index: a bounded walk. Directories that make a naive walk
        // slow are skipped - they are also what git would have ignored.
        const queue = [''];
        const visited = new Set();
        let scanned = 0;
        while (queue.length && found.size < limit && scanned < 2000) {
            const dir = queue.shift();
            if (visited.has(dir)) continue;
            visited.add(dir);
            let entries;
            try {
                entries = fs.readdirSync(dir ? path.join(root, dir) : root, { withFileTypes: true });
            } catch { continue; }
            scanned += 1;
            for (const e of entries) {
                if (ALWAYS_HIDDEN_ENTRIES.has(e.name)) continue;
                const rel = dir ? `${dir}/${e.name}` : e.name;
                let isDir = e.isDirectory();
                if (!isDir && !e.isFile()) {
                    try { isDir = fs.statSync(path.join(root, rel)).isDirectory(); } catch { isDir = false; }
                }
                if (isDir) {
                    if (SEARCH_SKIP_DIRS.has(e.name)) continue;
                    queue.push(rel);
                }
                consider(rel);
            }
        }
    }
    const results = [...found.values()];
    results.sort((a, b) => (a.type === b.type ? a.path.localeCompare(b.path) : a.type === 'dir' ? -1 : 1));
    return results.slice(0, limit);
}

/** Glob -> RegExp (mirrors CoworkWorkspaceService.globToRegExp). */
function globToRegExp(pattern) {
    let out = '';
    let i = 0;
    while (i < pattern.length) {
        const c = pattern[i];
        if (c === '*') {
            if (pattern[i + 1] === '*') {
                if (pattern[i + 2] === '/') {
                    out += '(?:[^/]+/)*';
                    i += 3;
                } else {
                    out += '.*';
                    i += 2;
                }
            } else {
                out += '[^/]*';
                i += 1;
            }
        } else if (c === '?') {
            out += '[^/]';
            i += 1;
        } else if ('.[]{}()+|^$'.includes(c)) {
            out += '\\' + c;
            i += 1;
        } else {
            out += c;
            i += 1;
        }
    }
    return new RegExp('^' + out + '$');
}

/** Recursively collect relative paths (dirs suffixed with '/'). */
function walkRelative(dir, prefix, out, dot = false) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
        if (!dot && e.name.startsWith('.') && e.name !== '.vcore') continue;
        const rel = prefix ? prefix + '/' + e.name : e.name;
        const full = path.join(dir, e.name);
        let isDir = e.isDirectory();
        let isFile = e.isFile();
        if (!isDir && !isFile) {
            try {
                const st = fs.statSync(full);
                isDir = st.isDirectory();
                isFile = st.isFile();
            } catch { continue; }
        }
        if (isDir) {
            out.push(rel + '/');
            walkRelative(full, rel, out, dot);
        } else if (isFile) {
            out.push(rel);
        }
    }
}

/** True when `dest` is the same as `src` or lives inside it - copying or moving
 *  a folder there would recurse forever. Backstop for the UI guard. */
function isInsideOrSame(src, dest) {
    const rel = path.relative(src, dest);
    return !rel || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Recursively copy a file or folder tree (used by /api/copy). */
function copyRecursive(src, dest) {
    const stat = fs.statSync(src);
    if (stat.isDirectory()) {
        fs.mkdirSync(dest, { recursive: true });
        for (const entry of fs.readdirSync(src)) {
            copyRecursive(path.join(src, entry), path.join(dest, entry));
        }
    } else {
        fs.copyFileSync(src, dest);
    }
}

/**
 * Glob search scoped to the root.
 *
 * `opts`: `{ dot, exclude: string[], limit }`. `dot` includes dotfiles/dirs;
 * `exclude` drops matches by glob; `limit` caps results (default 500, max 5000).
 * Kept in sync with the local `glob` tool so remote and local behave the same.
 */
function globFiles(pattern, basePath, opts = {}) {
    const base = safePath(basePath);
    if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) {
        const err = new Error('Directory not found: ' + (basePath || '.'));
        err.status = 404;
        throw err;
    }
    const cleaned = String(pattern || '').trim().replace(/\\/g, '/');
    if (!cleaned) {
        const err = new Error('Pattern is required.');
        err.status = 400;
        throw err;
    }
    const re = globToRegExp(cleaned);
    const excludeRes = (Array.isArray(opts.exclude) ? opts.exclude : [])
        .map((e) => String(e || '').trim())
        .filter(Boolean)
        .map(globToRegExp);
    const limit = Math.min(Math.max(Number(opts.limit) || 500, 1), 5000);
    const all = [];
    walkRelative(base, '', all, opts.dot === true);
    return all
        .filter((rel) => re.test(rel))
        .filter((rel) => {
            if (!excludeRes.length) return true;
            const bare = rel.replace(/\/$/, '');
            return !excludeRes.some((r) => r.test(rel) || r.test(bare));
        })
        .map((rel) => rel.replace(/\/$/, ''))
        .slice(0, limit);
}

/**
 * Grep file contents.
 *
 * `opts`: `{ maxResults, literal, caseSensitive, dot, include[], exclude[],
 * maxFileBytes, context }`. Mirrors the local `grep` tool's options so remote
 * and local behave the same. `context` adds `before`/`after` lines to each hit.
 */
function grepFiles(pattern, basePath, opts = {}) {
    const base = safePath(basePath);
    if (!fs.existsSync(base)) {
        const err = new Error('Path not found: ' + (basePath || '.'));
        err.status = 404;
        throw err;
    }
    const raw = String(pattern || '');
    const flags = opts.caseSensitive === true ? '' : 'i';
    const src = opts.literal === true ? raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : raw;
    let re;
    try {
        re = new RegExp(src, flags);
    } catch (e) {
        const err = new Error('Invalid pattern: ' + (e && e.message));
        err.status = 400;
        throw err;
    }
    const cap = Math.min(Math.max(Number(opts.maxResults) || 100, 1), 5000);
    const maxFileBytes = Math.min(Math.max(Number(opts.maxFileBytes) || 5 * 1024 * 1024, 1024), 200 * 1024 * 1024);
    const toRes = (list) => (Array.isArray(list) ? list : [])
        .map((g) => String(g || '').trim())
        .filter(Boolean)
        .map(globToRegExp);
    const includeRes = toRes(opts.include);
    const excludeRes = toRes(opts.exclude);
    const dot = opts.dot === true;
    const context = Math.min(Math.max(Number(opts.context) || 0, 0), 10);
    const hits = [];
    const matchesFilter = (rel) => {
        const bare = rel.replace(/\/$/, '');
        if (includeRes.length && !includeRes.some((r) => r.test(rel) || r.test(bare))) return false;
        if (excludeRes.some((r) => r.test(rel) || r.test(bare))) return false;
        return true;
    };
    const searchFile = (full, rel) => {
        if (hits.length >= cap) return;
        try {
            const stat = fs.statSync(full);
            if (stat.size > maxFileBytes) return;
            const text = fs.readFileSync(full, 'utf8');
            if (text.includes('\u0000')) return; // binary
            const lines = text.split('\n');
            for (let i = 0; i < lines.length && hits.length < cap; i++) {
                if (!re.test(lines[i])) continue;
                if (context > 0) {
                    const before = [];
                    for (let b = Math.max(0, i - context); b < i; b++) before.push({ lineNumber: b + 1, line: lines[b].slice(0, 2000) });
                    const after = [];
                    for (let a = i + 1; a <= Math.min(lines.length - 1, i + context); a++) after.push({ lineNumber: a + 1, line: lines[a].slice(0, 2000) });
                    hits.push({ path: rel, lineNumber: i + 1, line: lines[i].slice(0, 2000), before, after });
                } else {
                    hits.push({ path: rel, lineNumber: i + 1, line: lines[i].slice(0, 2000) });
                }
            }
        } catch { /* skip unreadable */ }
    };
    // Single-file grep: `path` may point at a FILE, so search just that file.
    if (fs.statSync(base).isFile()) {
        searchFile(base, String(basePath || '').replace(/^[\\/]+/, ''));
        return hits;
    }
    const walk = (dir, prefix) => {
        if (hits.length >= cap) return;
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
            if (hits.length >= cap) return;
            if (!dot && e.name.startsWith('.') && e.name !== '.vcore') continue;
            const rel = prefix ? prefix + '/' + e.name : e.name;
            const full = path.join(dir, e.name);
            let isDir = e.isDirectory();
            let isFile = e.isFile();
            if (!isDir && !isFile) {
                try {
                    const st = fs.statSync(full);
                    isDir = st.isDirectory();
                    isFile = st.isFile();
                } catch { continue; }
            }
            if (isDir) walk(full, rel);
            else if (isFile && matchesFilter(rel)) searchFile(full, rel);
        }
    };
    walk(base, '');
    return hits;
}

// ── Command execution ─────────────────────────────────────────────────────

/** Default command timeout (5 min) - mirrors OpenChamber's
 *  OPENCHAMBER_FS_EXEC_TIMEOUT_MS default. */
const EXEC_TIMEOUT_MS = 5 * 60 * 1000;
/** Hard cap on captured stdout/stderr per stream (1 MiB). */
const EXEC_MAX_OUTPUT_BYTES = 1024 * 1024;

/**
 * Background processes started through /api/exec/background.
 *
 * WHY THIS EXISTS
 * A dev server, a watcher or a long build has to outlive the HTTP request that
 * started it. Doing that with `start /b ... &` inside a normal /api/exec call
 * is a trap: cmd.exe keeps the inherited stdout pipe open for the detached
 * child, so the request does not resolve until the child exits - which for a
 * server is never. The agent then sees a timeout even though the process DID
 * start, and has to guess a PID from `netstat` to stop it later.
 *
 * So the EXE owns the lifecycle instead: it spawns the command detached, keeps
 * the child handle, and hands back a stable id. `process_list` reports what is
 * still alive and `process_kill` stops it by that id.
 *
 * Bounded on purpose: a runaway agent cannot accumulate processes forever, and
 * the registry is in-memory only - a restart of the EXE forgets them (the
 * processes themselves keep running, which is the honest behaviour for a
 * detached child).
 */
const BG_MAX_PROCESSES = 32;
/** Ring buffer of captured output per background process (last N bytes). */
const BG_MAX_LOG_BYTES = 64 * 1024;
/** How long a finished process stays listed before it is reaped. */
const BG_REAP_AFTER_MS = 10 * 60 * 1000;

/** id -> { id, pid, command, cwd, startedAt, child, stdout, stderr, exit, endedAt, timer } */
const BG_PROCESSES = new Map();
let BG_SEQ = 0;

/**
 * runId -> the STREAMING /api/exec call a client is watching right now.
 *
 * A foreground command is only alive while its response is open, which is
 * exactly the problem when the command turns out to take minutes: the user
 * should be able to say "keep this running" instead of restarting it. Promoting
 * ADOPTS the child into BG_PROCESSES (the registry /api/exec/processes lists and
 * /api/exec/processes/:id/kill stops) - starting a second copy of the command
 * would be a different, much worse thing.
 */
const EXEC_RUNS = new Map();
let EXEC_RUN_SEQ = 0;

function reapExecRuns() {
    const now = Date.now();
    for (const [id, run] of EXEC_RUNS) {
        if (run.settled && now - (run.endedAt || run.startedAt) > BG_REAP_AFTER_MS) EXEC_RUNS.delete(id);
    }
}

/**
 * Move a live streaming run into the background registry.
 *
 * Returns `{ entry }` or `{ error }`. The streaming block owns the response and
 * the timer; this only creates the tracked entry and hands it back, so there is
 * ONE place that decides what "promote" means.
 */
function adoptExecRun(run) {
    reapBackgroundProcesses();
    if (BG_PROCESSES.size >= BG_MAX_PROCESSES) {
        reapBackgroundProcesses();
        if (BG_PROCESSES.size >= BG_MAX_PROCESSES) {
            return { error: `Too many background processes (limit ${BG_MAX_PROCESSES}). Stop one first.` };
        }
    }
    const id = 'bg_' + (++BG_SEQ) + '_' + Date.now().toString(36);
    const entry = {
        id,
        pid: run.child.pid ?? null,
        command: run.command,
        cwd: run.cwd,
        startedAt: run.startedAt,
        child: run.child,
        stdout: run.stdout,
        stderr: run.stderr,
        exit: null,
        endedAt: null,
        timer: null,
        lastOutputAt: Date.now(),
    };
    BG_PROCESSES.set(id, entry);
    run.bg = entry;
    run.promoted = true;
    if (run.timer) { clearTimeout(run.timer); run.timer = null; }
    run.child.on('close', (code) => {
        entry.shellExit = typeof code === 'number' ? code : -1;
        entry.shellEndedAt = Date.now();
    });
    // `exit` is the REAL end of the command; `close` can lag behind it (or never
    // arrive) when a GRANDCHILD inherits the pipes - `winget install` hands them
    // to the MSI installer, so the launcher had exited while the entry still
    // counted as running for hours.
    run.child.on('exit', (code) => {
        entry.exit = typeof code === 'number' ? code : -1;
        entry.endedAt = entry.endedAt ?? Date.now();
    });
    run.child.on('error', (e) => {
        entry.stderr = appendBounded(entry.stderr, '\n[spawn error] ' + e.message);
        entry.exit = entry.exit === null ? -1 : entry.exit;
        entry.endedAt = entry.endedAt ?? Date.now();
    });
    return { entry };
}

// --- Outbound HTTP from THIS machine (the agent's via:"remote" lane) ---
//
// WHY THIS EXISTS: `webfetch` / `http_request` used to run on the API host, so a
// remote chat downloaded through the SERVER's internet and then pushed the bytes
// back as base64 - two legs, the wrong network (a LAN URL the API host cannot
// even reach), and a ~37.5 MB ceiling because /api/write takes base64 in a 50 MB
// body. Here the USER'S machine makes the request: their bandwidth, their IP,
// their intranet.
//
// TLS: a private host may serve a self-signed certificate (an internal ERP), so
// verification is relaxed exactly there - same rule as self-update.js.
// SSRF: deliberately NOT checked. The request leaves from the machine that owns
// the network, so private/loopback targets are legitimate here (that is the
// feature); the SERVER lane keeps its own guard.
// Secrets: the API resolves `{cred.*}` / MCP tokens and sends them per request.
// They are never written here - the audit entry records the URL and status only.

const FETCH_MAX_REDIRECTS = 5;
const FETCH_DEFAULT_TIMEOUT = 30 * 1000;
const FETCH_MAX_TIMEOUT = 30 * 60 * 1000;
const FETCH_READ_DEFAULT_MAX = 5 * 1024 * 1024;

/** Loopback / RFC1918 / mDNS: a self-signed certificate is expected there. */
function isPrivateHostName(hostname) {
    const h = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
    if (!h) return false;
    if (h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.lan') || !h.includes('.')) return true;
    if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
    const m = /^172\.(\d+)\./.exec(h);
    return !!m && Number(m[1]) >= 16 && Number(m[1]) <= 31;
}

/** Response headers worth echoing back (never cookies or auth). */
function pickFetchHeaders(h) {
    const out = {};
    for (const n of ['content-type', 'content-length', 'content-disposition', 'last-modified', 'etag', 'location', 'server']) {
        if (h && h[n] !== undefined) out[n] = String(h[n]);
    }
    return out;
}

/**
 * Decode a compressing response, so a server that answers gzip anyway still
 * hands us the bytes the caller expects (Node's core client does not do this
 * for us the way `fetch` does).
 */
function decodedBodyStream(upstream) {
    const enc = String(upstream.headers['content-encoding'] || '').toLowerCase().trim();
    if (!enc || enc === 'identity') return upstream;
    if (enc === 'gzip' || enc === 'x-gzip') return upstream.pipe(zlib.createGunzip());
    if (enc === 'deflate') return upstream.pipe(zlib.createInflate());
    if (enc === 'br') return upstream.pipe(zlib.createBrotliDecompress());
    return upstream;
}

/**
 * One HTTP request from this machine, handing the response to `sink`.
 *
 * `onControl(fn)` exposes a kill switch: the API's Stop must reach the socket,
 * and a download whose caller went away must stop writing instead of finishing
 * into a file nobody asked for any more.
 */
function clientHttpRequest(rawUrl, opts, sink, onControl) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let currentReq = null;
        const settle = (fn, value) => {
            if (settled) return;
            settled = true;
            fn(value);
        };
        const go = (target, method, hops) => {
            let u;
            try { u = new URL(target); } catch { settle(reject, new Error('Invalid URL: ' + target)); return; }
            if (u.protocol !== 'http:' && u.protocol !== 'https:') {
                settle(reject, new Error('Only http:// and https:// URLs are supported.'));
                return;
            }
            const isHttps = u.protocol === 'https:';
            const mod = isHttps ? https : http;
            const reqOpts = { method, headers: opts.headers || {} };
            if (isHttps) reqOpts.rejectUnauthorized = !isPrivateHostName(u.hostname);
            let req;
            try {
                req = mod.request(u, reqOpts, (upstream) => {
                    const status = upstream.statusCode || 0;
                    const location = upstream.headers.location;
                    if (status >= 300 && status < 400 && location) {
                        upstream.resume();
                        if (hops >= FETCH_MAX_REDIRECTS) {
                            settle(reject, new Error('Too many redirects (limit ' + FETCH_MAX_REDIRECTS + ').'));
                            return;
                        }
                        // 303 - and 301/302 on a non-GET - drop the body.
                        const nextMethod = status === 303 || ((status === 301 || status === 302) && method !== 'GET' && method !== 'HEAD')
                            ? 'GET' : method;
                        go(new URL(location, u).toString(), nextMethod, hops + 1);
                        return;
                    }
                    const body = decodedBodyStream(upstream);
                    sink(body, upstream, status, (err, out) => (err ? settle(reject, err) : settle(resolve, out)));
                });
            } catch (e) {
                settle(reject, e);
                return;
            }
            currentReq = req;
            req.setTimeout(opts.timeoutMs, () => req.destroy(new Error('The request timed out after ' + opts.timeoutMs + ' ms.')));
            req.on('error', (e) => settle(reject, e));
            if (opts.bodyText && method !== 'GET' && method !== 'HEAD') req.write(opts.bodyText);
            req.end();
        };
        if (typeof onControl === 'function') {
            onControl(() => { try { currentReq?.destroy(new Error('Cancelled.')); } catch { /* already gone */ } });
        }
        go(rawUrl, opts.method, 0);
    });
}

/** Drop finished processes that nobody has looked at for a while. */
function reapBackgroundProcesses() {
    const now = Date.now();
    for (const [id, p] of BG_PROCESSES) {
        if (p.exit !== null && p.endedAt && now - p.endedAt > BG_REAP_AFTER_MS) {
            BG_PROCESSES.delete(id);
        }
    }
}

/** Append to a bounded ring buffer, keeping the TAIL (the newest output). */
function appendBounded(current, chunk) {
    const next = current + chunk;
    if (next.length <= BG_MAX_LOG_BYTES) return next;
    return next.slice(next.length - BG_MAX_LOG_BYTES);
}

/**
 * Start a command detached and return a handle immediately.
 *
 * `stdio: 'ignore'` is deliberate: the child must NOT inherit the request's
 * pipes, or the same hang this endpoint exists to avoid would come back. Output
 * is captured by redirecting the shell's own stdout/stderr into the ring
 * buffer through pipes we own, and the child is unref'd so it never keeps the
 * EXE's event loop alive.
 */
function runBackground(command, cwd) {
    reapBackgroundProcesses();
    if (BG_PROCESSES.size >= BG_MAX_PROCESSES) {
        // Reap finished ones first; only refuse if they are all still running.
        reapBackgroundProcesses();
        if (BG_PROCESSES.size >= BG_MAX_PROCESSES) {
            return { error: `Too many background processes (limit ${BG_MAX_PROCESSES}). Stop one with process_kill first.` };
        }
    }

    const isWin = process.platform === 'win32';
    const shell = isWin ? (process.env.ComSpec || 'cmd.exe') : (process.env.SHELL || '/bin/sh');
    const shellArgs = isWin ? ['/d', '/s', '/c', command] : ['-c', command];

    let child;
    try {
        // NOT detached, and NOT unref'd - deliberately.
        //
        // `cmd.exe /c <cmd>` stays alive for as long as the command it runs
        // does, so `child.pid` IS the process we must track and kill. With
        // `detached: true` the shell is free to exit immediately (and with
        // `start /b` it always does), leaving us holding a dead launcher's pid:
        // `process.kill(pid, 0)` then reports the live dev server as dead, and
        // `taskkill /T` on that pid kills nothing.
        //
        // The process still outlives the HTTP request - we simply never await
        // it. The trade-off is that it dies with the EXE, which is the
        // behaviour we want: no orphaned dev server holding a port after the
        // user closes the workspace app.
        child = spawn(shell, shellArgs, {
            cwd,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            // Windows: hand the command line to cmd.exe VERBATIM. Without this,
            // Node wraps the whole command in quotes and `cmd /d /s /c "<...>"`
            // mis-parses nested quotes + pipes together - `powershell -Command
            // "A | B" 2>&1` came back echoing the command text (exit 0) instead
            // of running it, which sent the model into a retry loop.
            windowsVerbatimArguments: isWin,
        });
    } catch (e) {
        return { error: e.message };
    }

    const id = 'bg_' + (++BG_SEQ) + '_' + Date.now().toString(36);
    const entry = {
        id,
        pid: child.pid ?? null,
        command,
        cwd,
        startedAt: Date.now(),
        child,
        stdout: '',
        stderr: '',
        exit: null,
        endedAt: null,
        timer: null,
        // Progress clock: when output last arrived, so the agent can tell
        // "still working" (idleMs small) from "gone quiet / stuck".
        lastOutputAt: Date.now(),
    };
    BG_PROCESSES.set(id, entry);

    child.stdout.on('data', (chunk) => { entry.stdout = appendBounded(entry.stdout, chunk.toString('utf8')); entry.lastOutputAt = Date.now(); });
    child.stderr.on('data', (chunk) => { entry.stderr = appendBounded(entry.stderr, chunk.toString('utf8')); entry.lastOutputAt = Date.now(); });
    child.on('error', (e) => {
        entry.stderr = appendBounded(entry.stderr, '\n[spawn error] ' + e.message);
        entry.exit = entry.exit === null ? -1 : entry.exit;
        entry.endedAt = entry.endedAt ?? Date.now();
    });
    // `exit` is the REAL end of the command: `close` waits for the stdio pipes,
    // and one can stay open long after the shell is gone (a grandchild inheriting
    // it - `winget install` gives them to the MSI installer). Without this the
    // entry reported "running" for hours after the command had finished.
    child.on('exit', (code) => {
        entry.exit = typeof code === 'number' ? code : -1;
        entry.endedAt = entry.endedAt ?? Date.now();
    });
    // `close` fires when the SHELL exits. Because the shell is NOT detached it
    // waits for the command, so this is the real end of the process.
    child.on('close', (code) => {
        entry.shellExit = typeof code === 'number' ? code : -1;
        entry.shellEndedAt = Date.now();
    });

    return {
        id,
        pid: entry.pid,
        command,
        cwd,
        startedAt: entry.startedAt,
    };
}

/**
 * Is a pid still alive?
 *
 * `process.kill(pid, 0)` sends no signal - it only probes. ESRCH means the pid
 * is gone; EPERM means it exists but belongs to someone else (still alive).
 * This is what makes `running` honest for a detached child whose launcher
 * shell has already exited.
 */
function isPidAlive(pid) {
    if (!pid) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        if (!e || e.code !== 'EPERM') return false;
        // POSIX: EPERM means "exists, but not ours" - alive.
        if (process.platform !== 'win32') return true;
        // Windows ALSO answers EPERM for a pid whose process has terminated but
        // whose object is still referenced (a grandchild holding the inherited
        // pipes keeps it around). tasklist is the authority there: trusting EPERM
        // is what left a finished `winget install` "running" for hours, and no
        // kill could ever clear it.
        return windowsPidExists(pid);
    }
}

/** Windows liveness by the OS's own process list; only used after EPERM. */
function windowsPidExists(pid) {
    try {
        const r = spawnSync('tasklist', ['/FI', 'PID eq ' + pid, '/NH', '/FO', 'CSV'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
        if (r.error || r.status !== 0) return true; // cannot verify: never call a live task dead
        return new RegExp('^"' + pid + '"', 'm').test(String(r.stdout || ''));
    } catch {
        return true;
    }
}

/** How long a kill is given to be verifiable (an elevated child never is). */
const KILL_VERIFY_MS = 1500;

/** A short pause for the kill verification - never blocks the event loop. */
function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── Dev servers: what is LISTENING, and is it answering? ──────────────────
//
// Windows uses `netstat -ano -p TCP`; POSIX tries `lsof`. The agent (and a
// panel) can find the dev server it just started and ask whether it RESPONDS -
// the "responding / not responding" check OpenChamber's dev-servers panel does.
// A failed scan reports FAILURE and never an empty list, so "nothing is
// running" cannot be confused with "the scan broke".

/** Parse `netstat -ano -p TCP` LISTENING rows into {port, pid}. */
function parseNetstatListeners(text) {
    const byPort = new Map();
    for (const line of String(text).split(/\r?\n/)) {
        const m = /^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)/i.exec(line);
        if (!m) continue;
        const port = Number(m[1]);
        if (!port || byPort.has(port)) continue;
        byPort.set(port, { port, pid: Number(m[2]) || null, command: null });
    }
    return [...byPort.values()];
}

/** Parse `lsof -iTCP -sTCP:LISTEN -P -n -F pcn` output into {port, pid, command}. */
function parseLsofListeners(text) {
    const byPort = new Map();
    let pid = null;
    let command = null;
    for (const line of String(text).split(/\r?\n/)) {
        if (!line) continue;
        const tag = line[0];
        const val = line.slice(1);
        if (tag === 'p') { pid = Number(val) || null; command = null; }
        else if (tag === 'c') { command = val || null; }
        else if (tag === 'n') {
            const m = /:(\d+)$/.exec(val);
            if (!m) continue;
            const port = Number(m[1]);
            if (!port || byPort.has(port)) continue;
            byPort.set(port, { port, pid, command });
        }
    }
    return [...byPort.values()];
}

/** Every TCP LISTENING socket except our own (port + pid), sorted by port. */
function scanDevServers() {
    const isWin = process.platform === 'win32';
    let raw;
    if (isWin) {
        const r = spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true, timeout: 3000 });
        if (!r || r.error || typeof r.stdout !== 'string') return { ok: false, reason: 'netstat-unavailable' };
        raw = parseNetstatListeners(r.stdout);
    } else {
        const r = spawnSync('lsof', ['-iTCP', '-sTCP:LISTEN', '-P', '-n', '-F', 'pcn'], { encoding: 'utf8', timeout: 3000 });
        if (!r || r.error || typeof r.stdout !== 'string' || !r.stdout) return { ok: false, reason: 'lsof-unavailable' };
        raw = parseLsofListeners(r.stdout);
    }
    const ownPort = Number(STATE.port) || 0;
    const servers = raw
        .filter((l) => l.pid !== process.pid && l.port !== ownPort)
        .map((l) => ({ port: l.port, pid: l.pid ?? null, command: l.command ?? null, url: 'http://localhost:' + l.port + '/' }))
        .sort((a, b) => a.port - b.port);
    return { ok: true, servers };
}

/**
 * Is a dev server answering? LOOPBACK ONLY: a dev server is local to the EXE,
 * so a probe from here proves it; anything else would be an SSRF hole.
 */
async function probeUrl(rawUrl) {
    let u;
    try { u = new URL(String(rawUrl)); } catch { return { ok: false, error: 'invalid url' }; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: 'only http(s) is supported' };
    const host = u.hostname.toLowerCase();
    const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    if (!loopback) return { ok: false, error: 'probe is limited to localhost / 127.0.0.1' };
    const started = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
        const r = await fetch(u.toString(), { method: 'GET', redirect: 'manual', signal: ctrl.signal });
        clearTimeout(timer);
        return { ok: true, responding: true, status: r.status, ms: Date.now() - started };
    } catch (e) {
        clearTimeout(timer);
        return { ok: true, responding: false, status: null, ms: Date.now() - started, error: e && e.name === 'AbortError' ? 'timed out' : (e && e.message) || String(e) };
    }
}

/** Snapshot of one background process (no live handles - JSON-safe). */
function backgroundInfo(p) {
    // An entry that already reported its exit is FINISHED - probing the pid again
    // is how a dead task came back to life (see `isPidAlive`).
    const finished = p.exit !== null;
    const alive = finished ? false : isPidAlive(p.pid);
    // A process is "running" while its pid is alive. Once it is gone, the
    // shell's exit code is the best answer we have (a command that finished on
    // its own reports its real code; one we killed reports -1).
    const running = alive;
    const exit = running ? null : (p.exit !== null ? p.exit : (p.shellExit ?? -1));
    const endedAt = running ? null : (p.endedAt ?? p.shellEndedAt ?? Date.now());
    return {
        id: p.id,
        pid: p.pid,
        command: p.command,
        cwd: p.cwd,
        startedAt: p.startedAt,
        running,
        exit,
        endedAt,
        durationMs: (endedAt ?? Date.now()) - p.startedAt,
        // Progress: how long since this process last wrote output. A running
        // process with a large idleMs has gone quiet (a real build/serve would
        // keep logging; a hung one would not) - the agent uses this to decide
        // whether to keep waiting or investigate.
        lastOutputAt: p.lastOutputAt ?? p.startedAt,
        idleMs: running ? Date.now() - (p.lastOutputAt ?? p.startedAt) : 0,
        stdout: p.stdout,
        stderr: p.stderr,
    };
}

/** List every tracked background process, newest first. */
function listBackgroundProcesses() {
    reapBackgroundProcesses();
    return Array.from(BG_PROCESSES.values())
        .sort((a, b) => b.startedAt - a.startedAt)
        .map(backgroundInfo);
}

/**
 * A holder that makes the delete IMPOSSIBLE and that we can name reliably:
 * a terminal session with shell integration (its live cwd is tracked), a
 * foreground command still streaming, or a background command. Checked BEFORE
 * rmSync so a refused delete does not remove the children first.
 */
function findDeleteHolder(full) {
    const inside = (p) => {
        if (!p) return false;
        const rel = path.relative(full, p);
        return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    };
    if (terminal) {
        try {
            const hit = terminal.listSessions().find((s) => s.integration && inside(s.cwd));
            if (hit) return `a terminal is open in "${hit.cwd}" - close that terminal first`;
        } catch { /* best effort */ }
    }
    for (const run of EXEC_RUNS.values()) {
        if (!run.settled && inside(run.cwd)) return `a command is still running in "${run.cwd}" - stop it first`;
    }
    for (const p of BG_PROCESSES.values()) {
        if (p.exit === null && isPidAlive(p.pid) && inside(p.cwd)) {
            return `a background command is running in "${p.cwd}" - stop it first`;
        }
    }
    return null;
}

/**
 * Windows Shell delete fallback (same Win32 `SHFileOperationW` path Windows
 * Explorer uses: silent, no UI/error dialogs, sends to Recycle Bin).
 *
 * Why: OneDrive synced folders (`cldflt.sys` / Cloud Files On-Demand) and
 * ReadOnly/System folders (e.g. `desktop.ini`) often answer `EPERM` to raw
 * Node `RemoveDirectoryW` (`fs.rm`) even when Windows Explorer deletes them
 * cleanly. `FOF_SILENT | FOF_NOCONFIRMATION | FOF_ALLOWUNDO | FOF_NOERRORUI`
 * (0x0454) never pops up a dialog and handles Cloud Filter folders natively.
 */
function windowsShellDelete(full) {
    if (process.platform !== 'win32') return Promise.resolve(false);
    const script = [
        '$ErrorActionPreference = "Stop"',
        '$target = $env:VCORE_DELETE_TARGET',
        'if (-not $target -or -not (Test-Path -LiteralPath $target)) { exit 0 }',
        'Add-Type -TypeDefinition @"',
        'using System;',
        'using System.Runtime.InteropServices;',
        'public static class VcoreShellDelete {',
        '    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]',
        '    public struct SHFILEOPSTRUCT {',
        '        public IntPtr hwnd;',
        '        public uint wFunc;',
        '        public string pFrom;',
        '        public string pTo;',
        '        public ushort fFlags;',
        '        [MarshalAs(UnmanagedType.Bool)] public bool fAnyOperationsAborted;',
        '        public IntPtr hNameMappings;',
        '        public string lpszProgressTitle;',
        '    }',
        '    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]',
        '    public static extern int SHFileOperation(ref SHFILEOPSTRUCT FileOp);',
        '    public static int Delete(string path) {',
        '        var op = new SHFILEOPSTRUCT {',
        '            wFunc = 0x0003,',
        '            pFrom = path + (char)0 + (char)0,',
        '            fFlags = 0x0454',
        '        };',
        '        return SHFileOperation(ref op);',
        '    }',
        '}',
        '"@',
        '$rc = [VcoreShellDelete]::Delete($target)',
        'if ($rc -ne 0) { exit $rc }',
        'exit 0',
    ].join('\n');
    return new Promise((resolve) => {
        execFile(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', script],
            {
                windowsHide: true,
                timeout: 15_000,
                env: { ...process.env, VCORE_DELETE_TARGET: full },
            },
            (err) => {
                resolve(!err && !fs.existsSync(full));
            },
        );
    });
}

/**
 * Explain WHY a delete hit EPERM/EBUSY on Windows (async so the event loop
 * stays responsive to /health probes and never trips a false disconnect).
 *
 * A folder cannot be removed while another process holds it or a file inside
 * it: a terminal session whose cwd is that folder, a running command started
 * there, OneDrive syncing, or an open document. Name the holder so the user
 * knows what to close instead of reading a raw `EPERM, Permission denied:
 * \\?\D:\...` path. Returns { why, locked } - `locked` is the child entry that
 * could not be removed (null when the folder itself is held).
 */
async function explainDeleteLock(full) {
    const holder = findDeleteHolder(full);
    if (holder) return { why: holder, locked: null };
    // Walk the tree: the first entry that cannot be removed is the locked one.
    // fs.promises.rm already removed everything it could, so this only finishes
    // the job and names the entry that is actually held.
    const walk = async (dir, depth) => {
        if (depth > 12) return null;
        let entries;
        try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return null; }
        for (const e of entries) {
            const child = path.join(dir, e.name);
            if (e.isDirectory()) {
                const inner = await walk(child, depth + 1);
                if (inner) return inner;
            }
            try {
                await fs.promises.rm(child, { recursive: true, force: true, maxRetries: 1, retryDelay: 100 });
            } catch (err) {
                const code = err && err.code;
                if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES' || code === 'ENOTEMPTY') return child;
            }
        }
        return null;
    };
    const locked = await walk(full, 0);
    if (locked) {
        const rel = path.relative(full, locked) || path.basename(locked);
        return { why: `"${rel}" inside it is open in another program`, locked };
    }
    // The folder ITSELF is held (every child was removed). A cmd.exe terminal
    // has no shell integration, so its live cwd is unknown - name the open
    // sessions as a hint instead of pretending nothing is open.
    if (terminal) {
        try {
            const blind = terminal.listSessions().filter((s) => !s.integration);
            if (blind.length) {
                return {
                    why: 'the folder itself is held open - a cmd terminal session is open (close it if you cd\'d into this folder), or OneDrive sync / an antivirus scan',
                    locked: null,
                };
            }
        } catch { /* best effort */ }
    }
    return { why: 'the folder itself is held open (OneDrive sync, an Explorer window on it, or an antivirus scan)', locked: null };
}

/**
 * Stop a background process by id (or by raw pid).
 *
 * Kills the whole TREE: on Windows the spawned cmd.exe is only a launcher, so
 * killing it alone leaves the real child (node, npm, ...) running - the same
 * trap the git and exec paths already document.
 */
async function killBackgroundProcess(idOrPid) {
    const key = String(idOrPid || '').trim();
    if (!key) return { error: 'id is required.' };

    let entry = BG_PROCESSES.get(key);
    if (!entry) {
        // Allow a raw pid so the agent can stop something it started before a
        // restart, or a process it found with process_list.
        const asPid = Number(key);
        if (Number.isFinite(asPid)) {
            entry = Array.from(BG_PROCESSES.values()).find((p) => p.pid === asPid) ?? null;
        }
    }
    if (!entry) return { error: `No tracked background process "${key}".` };

    const pid = entry.pid;
    // A finished entry needs no kill: report it as such so the caller can drop the
    // row instead of waiting for a signal that has already been sent.
    const wasRunning = entry.exit === null && isPidAlive(pid);
    if (pid && wasRunning) {
        try {
            if (process.platform === 'win32') {
                spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
            } else {
                try { process.kill(-pid, 'SIGKILL'); } catch { entry.child.kill('SIGKILL'); }
            }
        } catch { /* best effort */ }
    }
    // VERIFY. `taskkill` resolves as soon as it has SENT the kill, and an elevated
    // child (an installer behind UAC) simply survives it. Reporting success there
    // made the chat strip remove the row and re-add it on the next refresh -
    // forever. Ask again before answering.
    let stillRunning = wasRunning;
    if (wasRunning) {
        const deadline = Date.now() + KILL_VERIFY_MS;
        while (stillRunning && Date.now() < deadline) {
            await delay(120);
            stillRunning = isPidAlive(pid);
        }
    }
    if (wasRunning && !stillRunning) {
        entry.exit = -1;
        entry.endedAt = Date.now();
    }
    return {
        id: entry.id,
        pid,
        killed: wasRunning && !stillRunning,
        wasRunning,
        stillRunning,
        ...(stillRunning
            ? { reason: 'The command is still running: Windows refused the kill for it. An elevated process (an installer behind UAC) has to be stopped from Task Manager, as administrator.' }
            : {}),
    };
}

// ── OfficeCLI ─────────────────────────────────────────────────────────────
//
// The EXE bundles `officecli.exe` (electron-builder extraResources) so the
// granular office_* tools can run on the CLIENT machine - where the files
// actually live - instead of the API host. The API forwards each officecli
// invocation here with the workspace-RELATIVE file path; we run it with the
// shared folder as cwd, so officecli resolves the same file the agent sees.

/** Absolute path to the bundled/dev officecli binary, or null. */
function officeCliBinary() {
    const exe = process.platform === 'win32' ? '.exe' : '';
    const candidates = [];
    if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'officecli', 'officecli' + exe));
    candidates.push(path.join(__dirname, 'officecli', 'officecli' + exe));
    // SSH agent bundle: bin/officecli next to server.js (scripts/build/build-agent.js).
    candidates.push(path.join(__dirname, 'bin', 'officecli' + exe));
    // Dev / headless from the repo: ../../../tools/officecli/officecli.exe
    candidates.push(path.join(__dirname, '..', '..', '..', 'tools', 'officecli', 'officecli' + exe));
    for (const c of candidates) {
        try { if (fs.existsSync(c)) return c; } catch { /* keep looking */ }
    }
    return null;
}

/** Spawn a binary with an argv (no shell) and capture stdout/stderr. */
function runBinary(bin, args, cwd, timeoutMs) {
    return new Promise((resolve) => {
        let child;
        try {
            child = spawn(bin, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (e) {
            resolve({ exit: null, stdout: '', stdoutBase64: '', stderr: '', timedOut: false, error: e.message });
            return;
        }
        const cap = 8 * 1024 * 1024;
        let stdout = Buffer.alloc(0);
        let stderr = '';
        let timedOut = false;
        let settled = false;
        const killTree = () => {
            try {
                if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
                else child.kill('SIGKILL');
            } catch { /* best effort */ }
        };
        const timer = setTimeout(() => { timedOut = true; killTree(); }, Math.min(Math.max(Number(timeoutMs) || 120000, 1000), 10 * 60 * 1000));
        child.stdout?.on('data', (d) => { if (stdout.length < cap) stdout = Buffer.concat([stdout, d]); });
        child.stderr?.on('data', (d) => { if (stderr.length < cap) stderr += d.toString(); });
        child.on('error', (e) => {
            if (settled) return;
            settled = true; clearTimeout(timer);
            resolve({ exit: null, stdout: '', stdoutBase64: '', stderr, timedOut, error: e.message });
        });
        child.on('close', (code) => {
            if (settled) return;
            settled = true; clearTimeout(timer);
            resolve({ exit: code, stdout: stdout.toString('utf8'), stdoutBase64: stdout.toString('base64'), stderr, timedOut });
        });
    });
}

// --- Conversion worker (child process; see /api/convert) -------------------

/** Absolute path to the bundled/dev conversion worker, or null. */
function convertWorkerPath() {
    const candidates = [];
    if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'convert', 'convert.js'));
    candidates.push(path.join(__dirname, 'convert', 'convert.js'));
    // SSH agent bundle: bin/convert next to server.js (see scripts/build/build-agent.js).
    candidates.push(path.join(__dirname, 'bin', 'convert', 'convert.js'));
    // Dev / headless straight from the repo.
    candidates.push(path.join(__dirname, '..', '..', '..', 'apps', 'desktop', 'remote-workspace', 'convert', 'convert.js'));
    for (const c of candidates) {
        try { if (fs.existsSync(c)) return c; } catch { /* keep looking */ }
    }
    return null;
}

/**
 * Run ONE conversion job in the worker process.
 *
 * Resolves with `{ data }` on a parsed JSON answer, `{ missing }` when this build
 * carries no worker (501), `{ timedOut }` at the cap. A conversion that FAILED is
 * `data.ok === false` - not an error here, because the API relays it verbatim and
 * that is what tells the model which runtime to install.
 */
function runConvertWorker(job, timeoutMs) {
    return new Promise((resolve) => {
        if (!lazy.ensureBundled('convert')) {
            resolve({ missing: false, error: 'The bundled conversion worker could not be unpacked. Restart VCORE Workspace and try again.' });
            return;
        }
        const worker = convertWorkerPath();
        if (!worker) {
            resolve({ missing: true, error: 'the conversion worker is not bundled in this build (build it with scripts/build/build-convert-worker.js)' });
            return;
        }
        const env = { ...process.env };
        // Electron: re-exec the same binary as plain Node. SSH agent: execPath IS node.
        if (process.versions && process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
        if (!env.VCORE_RESOURCES && process.resourcesPath) env.VCORE_RESOURCES = process.resourcesPath;
        let child;
        try {
            child = spawn(process.execPath, [worker], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        } catch (e) {
            resolve({ error: e.message });
            return;
        }
        const cap = 4 * 1024 * 1024;
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        let settled = false;
        const killTree = () => {
            try {
                if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
                else child.kill('SIGKILL');
            } catch { /* best effort */ }
        };
        const timer = setTimeout(() => { timedOut = true; killTree(); }, Math.min(Math.max(Number(timeoutMs) || 300000, 1000), 30 * 60 * 1000));
        child.stdout?.on('data', (d) => { if (stdout.length < cap) stdout += d.toString('utf8'); });
        child.stderr?.on('data', (d) => { if (stderr.length < cap) stderr += d.toString('utf8'); });
        child.on('error', (e) => {
            if (settled) return;
            settled = true; clearTimeout(timer);
            resolve({ error: e.message, stderr });
        });
        child.on('close', () => {
            if (settled) return;
            settled = true; clearTimeout(timer);
            // The worker writes exactly one JSON line. Take the LAST parseable one
            // so a library that prints a warning on stdout cannot break the answer.
            const lines = stdout.split('\n').map((l) => l.trim()).filter(Boolean);
            for (let i = lines.length - 1; i >= 0; i -= 1) {
                try { resolve({ data: JSON.parse(lines[i]), timedOut, stderr }); return; } catch { /* keep looking */ }
            }
            resolve({ error: 'the conversion worker exited without a JSON answer', stderr, timedOut });
        });
        child.stdin?.on('error', () => { /* a killed child closes the pipe */ });
        child.stdin?.end(JSON.stringify(job) + '\n');
    });
}

// ── Ripgrep (bundled) ──────────────────────────────────────────────────────
// Fast, ignore-aware file search (OpenChamber/OpenCode parity). The EXE ships
// rg.exe (electron-builder extraResources); when it is missing we fall back to
// the JS walkers (globFiles/grepFiles) so an older build still works.

/**
 * Absolute path to the bundled/dev ripgrep binary, or null.
 *
 * `undefined` = PATH not probed yet, `null` = probed and absent. The probe is
 * cached because /health is polled and spawning `which` on every poll is waste.
 */
let rgPathProbe;
function rgBinary() {
    const exe = process.platform === 'win32' ? '.exe' : '';
    const candidates = [];
    if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'ripgrep', 'rg' + exe));
    candidates.push(path.join(__dirname, 'ripgrep', 'rg' + exe));
    // SSH agent bundle: bin/rg next to server.js (see scripts/build/build-agent.js).
    candidates.push(path.join(__dirname, 'bin', 'rg' + exe));
    // Dev / headless from the repo: ../../../tools/ripgrep/rg.exe
    candidates.push(path.join(__dirname, '..', '..', '..', 'tools', 'ripgrep', 'rg' + exe));
    for (const c of candidates) {
        try { if (fs.existsSync(c)) return c; } catch { /* keep looking */ }
    }
    // A host that ALREADY has ripgrep installed (distro package, brew, a
    // dotfiles bin) must not fall back to the slow JS walker. This matters for
    // the SSH agent: the Linux bundle does not ship `rg` unless the build was
    // given one, so on most servers this lookup is the only way to get it.
    if (rgPathProbe === undefined) {
        rgPathProbe = null;
        try {
            const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['rg'], { timeout: 3000, encoding: 'utf8' });
            const first = String(probe.stdout || '').split(/\r?\n/).map((l) => l.trim()).find((l) => l);
            if (probe.status === 0 && first) rgPathProbe = first;
        } catch { /* no rg on PATH */ }
    }
    return rgPathProbe;
}

/**
 * True when the bundled officecli can actually RUN here.
 *
 * The capability badge must not claim Office because a file exists: a
 * self-contained .NET binary can still fail on a missing runtime dependency
 * (`libicu` on a stripped-down Linux). One `--version` probe per process, then
 * cached - this is called from /health, which is polled.
 */
let officeReady = null;
function officeCliWorks() {
    if (officeReady !== null) return officeReady;
    const bin = officeCliBinary();
    if (!bin) {
        // Packaged portable builds unpack OfficeCLI lazily on first use. The
        // capability badge must still advertise it before that first call, or
        // the API hides office_* tools on every fresh cache.
        if (lazy.isBundled('officecli')) { officeReady = true; return officeReady; }
        officeReady = false;
        return officeReady;
    }
    try {
        const probe = spawnSync(bin, ['--version'], { timeout: 5000, encoding: 'utf8' });
        officeReady = probe.status === 0;
        if (!officeReady) {
            const why = String(probe.stderr || probe.error?.message || '').trim().split('\n')[0];
            logLine(`officecli found but not runnable: ${why.slice(0, 200)}`);
        }
    } catch (e) {
        officeReady = false;
        logLine('officecli probe failed: ' + (e && e.message));
    }
    return officeReady;
}

const RG_DEFAULT_IGNORES = ['**/.git/**', '**/node_modules/**'];

function rgCommonFlags(respectIgnore, dot) {
    return ['--no-config', ...(dot ? ['--hidden'] : []), respectIgnore ? '--no-require-git' : '--no-ignore'];
}
function rgIgnoreGlobs(respectIgnore) {
    return respectIgnore ? RG_DEFAULT_IGNORES.map((g) => `--glob=!${g}`) : [];
}
function rgNormaliseRel(p) {
    return String(p || '').replace(/^(?:\.[\\/])+/, '').replace(/^[\\/]+/, '').replace(/\\/g, '/');
}

/** rg-backed glob; returns the same relative paths the walker did. */
async function rgGlobFiles(rg, base, pattern, opts) {
    const respectIgnore = opts.respectIgnore !== false;
    const exclude = (Array.isArray(opts.exclude) ? opts.exclude : []).map((e) => String(e || '').trim()).filter(Boolean);
    const args = [
        ...rgCommonFlags(respectIgnore, opts.dot === true),
        '--files',
        ...rgIgnoreGlobs(respectIgnore),
        ...exclude.map((e) => `--glob=!${e}`),
        `--glob=${pattern}`,
        '.',
    ];
    const r = await runBinary(rg, args, base, 60000);
    if (r.exit === 2) { const e = new Error((r.stderr || '').trim() || 'invalid glob pattern'); e.status = 400; throw e; }
    if (r.exit !== 0 && r.exit !== 1) { const e = new Error((r.stderr || '').trim() || 'ripgrep failed'); e.status = 500; throw e; }
    const limit = Math.min(Math.max(Number(opts.limit) || 500, 1), 5000);
    return String(r.stdout || '').split(/\r?\n/).filter(Boolean).map(rgNormaliseRel).slice(0, limit);
}

/** rg-backed content grep; returns { path, lineNumber, line }. */
async function rgGrepFiles(rg, pattern, opts) {
    const respectIgnore = opts.respectIgnore !== false;
    const args = [...rgCommonFlags(respectIgnore, opts.dot === true), '--json', '--no-messages'];
    if (opts.caseSensitive !== true) args.push('-i');
    if (opts.literal === true) args.push('-F');
    if (opts.maxFileBytes) args.push('--max-filesize', String(opts.maxFileBytes));
    for (const g of (Array.isArray(opts.include) ? opts.include : [])) { const v = String(g || '').trim(); if (v) args.push(`--glob=${v}`); }
    for (const g of (Array.isArray(opts.exclude) ? opts.exclude : [])) { const v = String(g || '').trim(); if (v) args.push(`--glob=!${v}`); }
    args.push(...rgIgnoreGlobs(respectIgnore));
    args.push('--', pattern, opts.target);
    const r = await runBinary(rg, args, opts.cwd, 60000);
    if (r.exit === 2 && /regex parse error|error parsing regex|unrecognized|invalid/i.test(r.stderr || '')) {
        const e = new Error('Invalid regex pattern.'); e.status = 400; throw e;
    }
    const cap = Math.min(Math.max(Number(opts.maxResults) || 100, 1), 5000);
    const hits = [];
    for (const line of String(r.stdout || '').split(/\r?\n/)) {
        if (!line || hits.length >= cap) continue;
        let obj; try { obj = JSON.parse(line); } catch { continue; }
        if (!obj || obj.type !== 'match') continue;
        const d = obj.data || {};
        const rel = opts.displayPath != null ? opts.displayPath : rgNormaliseRel(d.path && d.path.text);
        hits.push({ path: rel, lineNumber: Number(d.line_number || 0), line: String((d.lines && d.lines.text) || '').replace(/\r?\n$/, '').slice(0, 2000) });
    }
    return hits;
}

/**
 * Run a shell command inside the shared folder.
 *
 * Mirrors OpenChamber's `runCommandInDirectory`: spawn the platform shell
 * with the command as a single argument, capture stdout/stderr, and kill the
 * whole process tree on timeout. On Windows the spawned `cmd.exe` is a
 * launcher, so killing it alone leaves the real child running - `taskkill /T`
 * is required (same trap OpenChamber documents for git.exe).
 *
 * Resolves (never rejects) with a result object so the caller can always
 * report exit code + output to the agent.
 */
function runCommand(command, cwd, timeoutMs, onSpawn) {
    return new Promise((resolve) => {
        const isWin = process.platform === 'win32';
        const shell = isWin ? (process.env.ComSpec || 'cmd.exe') : (process.env.SHELL || '/bin/sh');
        const shellArgs = isWin ? ['/d', '/s', '/c', command] : ['-c', command];
        const startedAt = Date.now();
        let stdout = '';
        let stderr = '';
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let timedOut = false;
        let settled = false;

        let child;
        try {
            child = spawn(shell, shellArgs, {
                cwd,
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe'],
                // Verbatim cmd line - see the note in the background spawn above.
                windowsVerbatimArguments: isWin,
            });
        } catch (e) {
            resolve({ exit: null, stdout: '', stderr: '', timedOut: false, durationMs: 0, error: e.message });
            return;
        }

        const killTree = () => {
            try {
                if (isWin && child.pid) {
                    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
                } else {
                    child.kill('SIGKILL');
                }
            } catch { /* best effort */ }
        };
        // Hand the killer to the caller: a request that dies (Stop) must take
        // the process tree with it instead of leaving an orphan behind.
        if (onSpawn) onSpawn(killTree);

        const timer = setTimeout(() => {
            timedOut = true;
            killTree();
        }, timeoutMs);

        const finish = (exit, error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({
                exit: typeof exit === 'number' ? exit : null,
                stdout,
                stderr,
                timedOut,
                durationMs: Date.now() - startedAt,
                ...(error ? { error } : {}),
            });
        };

        child.stdout.on('data', (chunk) => {
            if (stdoutBytes >= EXEC_MAX_OUTPUT_BYTES) return;
            stdoutBytes += chunk.length;
            stdout += chunk.toString('utf8');
        });
        child.stderr.on('data', (chunk) => {
            if (stderrBytes >= EXEC_MAX_OUTPUT_BYTES) return;
            stderrBytes += chunk.length;
            stderr += chunk.toString('utf8');
        });
        child.on('error', (e) => finish(null, e.message));
        child.on('close', (code) => finish(code));
    });
}

// ── Git ───────────────────────────────────────────────────────────────────

/** Timeout for a single git command (2 min) - push/pull can be slow. */
const GIT_TIMEOUT_MS = 2 * 60 * 1000;

/**
 * Run a git command in the shared folder (or a subfolder of it).
 *
 * Unlike the VCORE-internal repo (which keeps its gitdir outside the
 * worktree), this operates on the user's REAL repository: `cwd` is the
 * shared folder, so `.git` is wherever the user's project put it. That is
 * the whole point - the agent sees the same history the user does.
 *
 * Never rejects: resolves with { code, stdout, stderr } so callers can
 * report git's own error text (e.g. "nothing to commit").
 */
// ── Git binary discovery (OpenChamber parity) ──────────────────────────────
//
// git is NOT bundled - the shared folder is the user's own machine and may or
// may not have it. Find it the way OpenChamber does, so "Git for Windows is
// installed but not on PATH" (the common case) still works:
//   env override -> PATH -> standard Windows install dirs -> bare name.
// The resolved path is cached for the process.

let resolvedGitBinary = null;

function isExecutableFile(candidate) {
    if (typeof candidate !== 'string' || !candidate.trim()) return false;
    try {
        const stat = fs.statSync(candidate);
        if (!stat.isFile()) return false;
        if (process.platform === 'win32') {
            const ext = path.extname(candidate).toLowerCase();
            return ext.length === 0 || ext === '.exe' || ext === '.cmd' || ext === '.bat' || ext === '.com';
        }
        fs.accessSync(candidate, fs.constants.X_OK);
        return true;
    } catch { return false; }
}

/** `.cmd`/`.bat` are launchers; prefer the sibling `.exe` when it exists. */
function normalizeGitCandidate(candidate) {
    if (typeof candidate !== 'string') return null;
    const trimmed = candidate.trim();
    if (!trimmed) return null;
    const ext = path.extname(trimmed).toLowerCase();
    if (ext === '.cmd' || ext === '.bat' || ext === '.com') {
        const exe = trimmed.slice(0, -ext.length) + '.exe';
        if (isExecutableFile(exe)) return exe;
    }
    return trimmed;
}

function listPathGitCandidates(binaryName) {
    const out = [];
    const seen = new Set();
    for (const segment of String(process.env.PATH || '').split(path.delimiter)) {
        const dir = (segment || '').trim();
        if (!dir || seen.has(dir)) continue;
        seen.add(dir);
        out.push(path.join(dir, binaryName));
    }
    return out;
}

function listWindowsGitInstallCandidates() {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LocalAppData]
        .map((v) => (typeof v === 'string' ? v.trim() : ''))
        .filter(Boolean);
    const out = [];
    for (const root of roots) {
        out.push(path.join(root, 'Git', 'cmd', 'git.exe'));
        out.push(path.join(root, 'Git', 'bin', 'git.exe'));
        out.push(path.join(root, 'Git', 'mingw64', 'bin', 'git.exe'));
        out.push(path.join(root, 'Programs', 'Git', 'cmd', 'git.exe'));
        out.push(path.join(root, 'Programs', 'Git', 'bin', 'git.exe'));
    }
    return out;
}

function resolveGitBinary() {
    if (resolvedGitBinary) return resolvedGitBinary;
    if (process.platform !== 'win32') {
        resolvedGitBinary = 'git';
        return resolvedGitBinary;
    }
    const explicit = [process.env.VCORE_GIT_BINARY, process.env.GIT_BINARY]
        .map((v) => (typeof v === 'string' ? v.trim() : ''))
        .filter(Boolean);
    for (const candidate of explicit) {
        const normalized = normalizeGitCandidate(candidate);
        if (isExecutableFile(normalized)) { resolvedGitBinary = normalized; return resolvedGitBinary; }
    }
    const onPath = [...listPathGitCandidates('git.exe'), ...listPathGitCandidates('git')]
        .map(normalizeGitCandidate)
        .filter((c) => c && isExecutableFile(c));
    if (onPath.length) { resolvedGitBinary = 'git'; return resolvedGitBinary; }
    const discovered = listWindowsGitInstallCandidates()
        .map(normalizeGitCandidate)
        .filter((c) => c && isExecutableFile(c));
    const preferred = discovered.find((c) => c.toLowerCase().endsWith('.exe')) || discovered[0];
    resolvedGitBinary = preferred || 'git.exe';
    return resolvedGitBinary;
}

/**
 * Run git. `input` is fed to stdin when given - `git credential approve/fill`
 * take their request there, which is also how a token avoids argv entirely.
 */
function runGit(args, cwd, env, input) {
    return new Promise((resolve) => {
        let child;
        try {
            child = spawn(resolveGitBinary(), args, {
                cwd,
                windowsHide: true,
                stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
                env: { ...process.env, ...(env || {}) },
            });
        } catch (e) {
            resolve({ code: 1, stdout: '', stderr: e.message });
            return;
        }
        if (input !== undefined) {
            try { child.stdin.end(input); } catch { /* the child may have exited */ }
        }
        let stdout = '';
        let stderr = '';
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            try {
                if (process.platform === 'win32' && child.pid) {
                    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
                } else {
                    child.kill('SIGKILL');
                }
            } catch { /* best effort */ }
        }, GIT_TIMEOUT_MS);
        const finish = (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ code: typeof code === 'number' ? code : 1, stdout, stderr });
        };
        child.stdout.on('data', (c) => { stdout += c.toString('utf8'); });
        child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
        child.on('error', (e) => {
            // ENOENT = git could not be found at all. Say so plainly instead of
            // the raw "spawn git.exe ENOENT" (matching OpenChamber's message).
            stderr = stderr || (e && e.code === 'ENOENT'
                ? 'git is not installed on this machine (looked on PATH and in Program Files). Install Git for Windows, or set VCORE_GIT_BINARY to git.exe.'
                : e.message);
            finish(1);
        });
        child.on('close', (code) => finish(code));
    });
}

/** True when the shared folder (or a subfolder) is inside a git work tree. */
async function gitInitialized(cwd) {
    const res = await runGit(['rev-parse', '--is-inside-work-tree'], cwd);
    return res.code === 0 && res.stdout.trim() === 'true';
}

/**
 * VCORE writes its own folders into the shared folder (`.vcore/`, `.skills/`,
 * `.mcp/`). On a remote workspace that folder IS the user's repo, so those must
 * never show up as untracked. Write them to the repo's LOCAL exclude
 * (`.git/info/exclude`, the same mechanism OpenCode uses) so `git status` stays
 * clean WITHOUT touching any tracked file. Idempotent; best effort.
 */
async function ensureGitExcludes(cwd) {
    try {
        const pathRes = await runGit(['rev-parse', '--git-path', 'info/exclude'], cwd);
        if (pathRes.code !== 0) return;
        let excludePath = pathRes.stdout.trim();
        if (!excludePath) return;
        if (!path.isAbsolute(excludePath)) excludePath = path.join(cwd, excludePath);
        const wanted = ['.vcore/', '.skills/', '.mcp/'];
        let existing = '';
        try { existing = fs.readFileSync(excludePath, 'utf8'); } catch { /* none yet */ }
        const lines = existing.split('\n').map((l) => l.trim());
        const missing = wanted.filter((w) => !lines.includes(w));
        if (!missing.length) return;
        fs.mkdirSync(path.dirname(excludePath), { recursive: true });
        const base = existing && !existing.endsWith('\n') ? existing + '\n' : existing;
        fs.writeFileSync(excludePath, base + missing.join('\n') + '\n', 'utf8');
    } catch { /* best effort - never block a git action */ }
}

// ── Snapshot (checkpoint) shadow repository ────────────────────────────────
//
// Per-message checkpoints / revert need a content-addressed tree of the
// workspace at a point in time. The user's own repo must NOT be used for that:
// staging into their index and read-tree-ing their worktree would clobber
// whatever they had staged. Instead the EXE keeps its OWN git directory per
// shared folder (OpenCode/OpenChamber parity): worktree = the shared folder,
// git dir = a private location outside it, and the user's object store is only
// BORROWED read-only via `objects/info/alternates`. Nothing is ever written
// into the user's `.git`.

/** Writable per-user base for EXE-owned data (snapshots, credential helper). */
function agentDataDir() {
    const dir = path.dirname(STATE.configPath || path.join(__dirname, 'config.json'));
    const base = (/\.asar([\\/]|$)/i.test(dir) || !canWriteDir(dir))
        ? path.join(process.env.APPDATA || process.env.LOCALAPPDATA || os.tmpdir(), 'vcore-workspace')
        : path.join(dir, 'vcore-workspace');
    return base;
}

/** Where the checkpoint shadow repos live (snapshot repos live here). */
function snapshotBaseDir() {
    return path.join(agentDataDir(), 'snapshots');
}

// ── Repository binding: which account answers a git network command ────────
//
// A `git push` typed into a shell has no session: git knows only the repository
// it runs in and the URL it talks to. So the DECISION has to be readable by git
// at that moment, which is why it lives in the repository's own config (see
// git-binding.js: credential.helper / core.sshCommand) and nowhere else.
//
// The credential itself may NOT live there, and does not live on this disk at
// all: the helper asks this agent over loopback and the agent answers from a
// grant VCORE pushed into memory. A token on disk would outlive the chat that
// authorised it, and "never written to the machine" is what the panel promises.
// The honest cost: after a restart the grant is gone, so the first push needs
// VCORE to have touched this workspace once (opening Source Control does it).

const CREDENTIAL_GRANT_TTL_MS = 12 * 60 * 60 * 1000;

/** resolved repo folder -> { host, path, username, password, expiresAt } */
const CREDENTIAL_GRANTS = new Map();

let credentialHelper = null;
let credentialHelperError = null;
let bindingApi = null;

let machineLoginApi = null;

/**
 * Login state is machine-wide and repo-independent, so these calls run OUTSIDE
 * any repository (tmpdir) - a repo-local credential helper must not take part in
 * "is this machine signed in", and `git config --global` does not care about cwd.
 */
function machineGitLogin() {
    if (!machineLoginApi) {
        machineLoginApi = machineLogin.createMachineLogin({
            git: (args, opts = {}) => runGit(args, os.tmpdir(), opts.env, opts.input),
        });
    }
    return machineLoginApi;
}

/**
 * Lazily built so it always sees the helper command of the CURRENT process (the
 * helper is installed after the listener knows its port).
 */
function repoBinding() {
    if (!bindingApi) {
        bindingApi = gitBinding.createGitBinding({
            git: (args, cwd) => runGit(args, cwd),
            helperCommand: credentialHelper ? credentialHelper.command : null,
        });
    }
    return bindingApi;
}

/** Write the helper + a fresh endpoint secret. Never throws, never blocks the agent. */
async function installGitCredentialHelper() {
    try {
        credentialHelper = await gitCredential.installCredentialHelper({ dataDir: agentDataDir(), port: STATE.port, scheme: SCHEME });
        credentialHelperError = null;
        bindingApi = null;
        logLine('git credential helper: ready for repositories bound to an account');
    } catch (err) {
        credentialHelper = null;
        bindingApi = null;
        credentialHelperError = err && err.message ? err.message : String(err);
        logLine('git credential helper: unavailable - ' + credentialHelperError);
    }
}

/** `protocol=https`, `host=...`, `path=...` - the query git writes on stdin. */
function parseCredentialQuery(text) {
    const out = { protocol: '', host: '', path: '' };
    for (const line of String(text || '').split(/\r?\n/)) {
        if (!line || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim().toLowerCase();
        const value = line.slice(eq + 1).trim();
        if (key === 'protocol') out.protocol = value.toLowerCase();
        else if (key === 'host') out.host = value.toLowerCase();
        else if (key === 'path') out.path = value;
        else if (key === 'url') {
            const parsed = gitBinding.parseGitRemote(value);
            if (parsed) {
                if (!out.host) out.host = parsed.host;
                if (!out.path) out.path = parsed.path;
                if (!out.protocol) out.protocol = parsed.kind === 'ssh' ? 'ssh' : 'https';
            }
        }
    }
    if (out.path) out.path = out.path.replace(/^\/+/, '').replace(/\.git$/i, '').replace(/\/+$/, '');
    return out;
}

const sameRepoPath = (a, b) => String(a || '').replace(/\.git$/i, '').toLowerCase()
    === String(b || '').replace(/\.git$/i, '').toLowerCase();

/**
 * Answer ONE credential request for the repository at `cwd`.
 *
 * Three answers, and the difference between the last two is the whole point:
 *   system  - this repo is not bound to an account, so the machine's own chain
 *             answers (the helper delegates out-of-repo).
 *   managed - the bound account's credential for this one request.
 *   none    - the repo IS bound but the credential is not usable right now.
 *             The helper then prints nothing and explains on stderr, so git
 *             fails instead of silently pushing as another account.
 */
async function answerGitCredential({ cwd, query }) {
    let dir;
    try {
        dir = safePath(String(cwd || '').trim());
    } catch {
        return { mode: 'none', reason: 'the credential request pointed outside the shared folder' };
    }
    if (!dir) return { mode: 'none', reason: 'the credential request carried no working directory' };
    const asked = parseCredentialQuery(query);

    let state;
    try {
        state = await repoBinding().read(dir);
    } catch (err) {
        return { mode: 'none', reason: 'could not read the repository config: ' + (err && err.message ? err.message : String(err)) };
    }
    if (!state || !state.initialized || state.transport !== 'https-token') return { mode: 'system' };
    if (!state.remote || state.remote.kind !== 'https') {
        return { mode: 'none', reason: 'this repository is bound to an account, but its origin is not an HTTPS URL' };
    }
    if (asked.protocol && asked.protocol !== 'https') return { mode: 'system' };
    if (asked.host && state.remote.host && asked.host !== state.remote.host) {
        return { mode: 'none', reason: 'this repository is bound to ' + state.remote.host + ', not ' + asked.host };
    }
    const grant = CREDENTIAL_GRANTS.get(dir);
    if (!grant) {
        return { mode: 'none', reason: 'VCORE has not loaded a credential for this repository yet - open Source Control in VCORE (or press Refresh) and retry' };
    }
    if (grant.expiresAt && Date.now() > grant.expiresAt) {
        CREDENTIAL_GRANTS.delete(dir);
        return { mode: 'none', reason: 'the VCORE credential for this repository expired - open Source Control in VCORE and retry' };
    }
    if (asked.path && grant.path && !sameRepoPath(asked.path, grant.path)) {
        return { mode: 'none', reason: 'this repository is bound to ' + grant.path + ', not ' + asked.path };
    }
    return { mode: 'managed', username: grant.username, password: grant.password };
}

/** The shadow git dir + worktree for one shared folder. */
function shadowRepoFor(cwd) {
    const worktree = path.resolve(cwd);
    const key = crypto.createHash('sha1').update(worktree.toLowerCase()).digest('hex');
    return { worktree, gitDir: path.join(snapshotBaseDir(), key) };
}

/**
 * Ensure the shadow repo for `cwd` exists. Returns `{ gitDir, worktree }` or
 * `{ error }`. Idempotent; borrows the user's objects and excludes VCORE's own
 * folders ONLY on first create.
 */
async function ensureShadowRepo(cwd) {
    const { worktree, gitDir } = shadowRepoFor(cwd);
    const head = path.join(gitDir, 'HEAD');
    if (!fs.existsSync(head)) {
        try { fs.mkdirSync(gitDir, { recursive: true }); }
        catch (e) { return { error: 'Could not create snapshot storage: ' + e.message }; }
        // Bare git dir; the worktree is supplied per command via --work-tree, so
        // no `.git` entry is ever written into the shared folder.
        const init = await runGit(['init', '--bare', '--quiet', gitDir], worktree);
        if (init.code !== 0) return { error: init.stderr.trim() || 'shadow git init failed.' };
        for (const [k, v] of [
            ['core.autocrlf', 'false'], ['core.longpaths', 'true'], ['core.symlinks', 'true'],
            ['core.fsmonitor', 'false'], ['core.untrackedCache', 'true'],
        ]) {
            await runGit(['--git-dir', gitDir, 'config', k, v], worktree);
        }
        // Borrow the user's object store when their folder IS a repo, so
        // unchanged blobs are referenced rather than duplicated. Read-only.
        if (await gitInitialized(worktree)) {
            const common = await runGit(['rev-parse', '--git-common-dir'], worktree);
            if (common.code === 0 && common.stdout.trim()) {
                let commonDir = common.stdout.trim();
                if (!path.isAbsolute(commonDir)) commonDir = path.join(worktree, commonDir);
                try {
                    fs.mkdirSync(path.join(gitDir, 'objects', 'info'), { recursive: true });
                    fs.writeFileSync(path.join(gitDir, 'objects', 'info', 'alternates'), path.resolve(commonDir, 'objects') + '\n', 'utf8');
                } catch { /* best effort */ }
            }
        }
        // VCORE's own folders never belong in a snapshot.
        try {
            const excludePath = path.join(gitDir, 'info', 'exclude');
            fs.mkdirSync(path.dirname(excludePath), { recursive: true });
            fs.writeFileSync(excludePath, '.vcore/\n.skills/\n.mcp/\n', 'utf8');
        } catch { /* best effort */ }
    }
    return { worktree, gitDir };
}

/**
 * Environment that authenticates ONE git command, with nothing written anywhere.
 *
 * The old way - `git remote set-url origin https://<token>@host/repo`, run the
 * command, then set the clean URL back - kept the PAT inside `.git/config` for
 * the whole call and FOREVER if the process died in between. It also meant a
 * concurrent `git config --get remote.origin.url` (a curious agent, a watcher, a
 * user in another terminal) could print the token, which is exactly how one got
 * into a session transcript.
 *
 * `GIT_CONFIG_COUNT`/`_KEY_n`/`_VALUE_n` (git 2.31+) hand git a config entry for
 * the lifetime of the process only: no file, no `.git/config` edit, no argv entry
 * that shows up in `ps`. Git puts the header on the requests it makes to that
 * host, and nothing else - a submodule or a mirror pointing somewhere else must
 * not receive this credential.
 */
function gitAuthEnv(token, remoteUrl) {
    const value = String(token || '').trim();
    if (!value) return undefined;
    const basic = Buffer.from(`x-access-token:${value}`, 'utf8').toString('base64');
    let key = 'http.extraheader';
    try {
        const u = new URL(remoteUrl);
        if (u.protocol === 'https:' || u.protocol === 'http:') key = `http.${u.protocol}//${u.host}/.extraheader`;
    } catch { /* not a URL: the unscoped key still works for a single host */ }
    return {
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: key,
        GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
        // A shell has no terminal: stop git from waiting on a prompt that can
        // never be answered.
        GIT_TERMINAL_PROMPT: '0',
    };
}

// ── HTTP helpers ──────────────────────────────────────────────────────────

function sendJson(res, status, data) {
    const body = JSON.stringify(data);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
}

function sendHtml(res, status, html) {
    const body = Buffer.from(html, 'utf8');
    res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': body.length,
    });
    res.end(body);
}

function sendError(res, err) {
    const status = err.status || 500;
    const message = err.message || 'Internal server error';
    if (status >= 500) console.error('[vcore-workspace]', err);
    // A streaming route (exec NDJSON, fetch download, motion render) writes its
    // headers BEFORE the work that can fail. Calling writeHead again throws
    // ERR_HTTP_HEADERS_SENT - and because that throw happens INSIDE the catch
    // block of the request handler, it escapes as an unhandled rejection and
    // kills the process. Once the headers are out the status is already decided,
    // so the only correct move is to cut the connection and let the client see a
    // truncated response.
    if (res.headersSent) {
        try { res.destroy(); } catch { /* already gone */ }
        return;
    }
    sendJson(res, status, { error: message });
}

function readBody(req, limit = 50 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', (c) => {
            size += c.length;
            if (size > limit) {
                reject(Object.assign(new Error('Body too large.'), { status: 413 }));
                req.destroy();
                return;
            }
            chunks.push(c);
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });
}

/** Parse multipart/form-data (minimal, field "files" only). */
function parseMultipart(buf, boundary) {
    const files = [];
    const parts = buf.toString('binary').split(`--${boundary}`);
    for (const part of parts) {
        if (!part || part === '--\r\n' || part === '--') continue;
        const headerEnd = part.indexOf('\r\n\r\n');
        if (headerEnd === -1) continue;
        const headers = part.slice(0, headerEnd);
        const body = part.slice(headerEnd + 4);
        const nameMatch = /name="([^"]+)"/.exec(headers);
        const filenameMatch = /filename="([^"]+)"/.exec(headers);
        if (!nameMatch) continue;
        const name = nameMatch[1];
        if (name !== 'files' || !filenameMatch) continue;
        // Strip trailing \r\n (part terminator).
        const content = body.endsWith('\r\n') ? body.slice(0, -2) : body;
        files.push({
            originalname: filenameMatch[1],
            buffer: Buffer.from(content, 'binary'),
        });
    }
    return files;
}

// ── Request handler ───────────────────────────────────────────────────────

/** Non-internal IPv4 addresses of this machine (for the "Connect from VCORE" hints). */
function lanAddresses() {
    const out = [];
    for (const list of Object.values(os.networkInterfaces())) {
        for (const ni of list || []) {
            if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
        }
    }
    return out;
}

/** Directory for the EXE's self-signed TLS material (next to config.json). */
function tlsDir() {
    const dir = path.dirname(STATE.configPath || path.join(__dirname, 'config.json'));
    // A packaged Electron app requires this file from INSIDE app.asar, so a
    // default config path is READ-ONLY: writing the cert there throws and TLS
    // silently fell back to plaintext HTTP on every launch (which is what the
    // endpoint-protection "reverse shell" alert on the terminal WS was seeing).
    // Use a per-user writable location when the config dir sits in an asar
    // archive or simply cannot be written.
    if (/\.asar([\\/]|$)/i.test(dir) || !canWriteDir(dir)) {
        const base = process.env.APPDATA || process.env.LOCALAPPDATA || os.tmpdir();
        return path.join(base, 'vcore-workspace', 'vcore-workspace-tls');
    }
    return path.join(dir, 'vcore-workspace-tls');
}

/** True when `dir` exists (or can be created) and is writable. */
function canWriteDir(dir) {
    try {
        fs.mkdirSync(dir, { recursive: true });
        fs.accessSync(dir, fs.constants.W_OK);
        return true;
    } catch {
        return false;
    }
}

/** notAfter of a PEM certificate in ms, or 0 when it cannot be read. */
function certExpiryMs(certPem) {
    try {
        const x = new crypto.X509Certificate(certPem);
        const d = x.validToDate;
        if (d instanceof Date && !Number.isNaN(d.getTime())) return d.getTime();
        const parsed = Date.parse(x.validTo);
        return Number.isFinite(parsed) ? parsed : 0;
    } catch {
        return 0;
    }
}

/**
 * Renew a certificate once it has less than this long to live. A long-lived
 * cert never reaches it in practice, but a machine that only wakes occasionally
 * should not silently keep serving an expired certificate.
 */
const TLS_RENEW_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Build - or reuse - the self-signed certificate.
 *
 * Regenerated when the SANs change (a DHCP move changes the LAN IP) OR when the
 * stored certificate is within `TLS_RENEW_WINDOW_MS` of expiring, so the cert
 * always covers every address the user could put in the VCORE Base URL and is
 * never served expired. Key + cert live next to config.json and are reused
 * across restarts; deleting the folder forces a fresh pair.
 */
function ensureTlsCert() {
    const dir = tlsDir();
    const keyPath = path.join(dir, 'key.pem');
    const certPath = path.join(dir, 'cert.pem');
    const metaPath = path.join(dir, 'meta.json');
    const dnsNames = ['localhost', os.hostname()].filter(Boolean);
    const ipAddresses = ['127.0.0.1', ...lanAddresses()];
    const want = JSON.stringify({
        dnsNames: [...dnsNames].sort(),
        ipAddresses: [...ipAddresses].sort(),
    });
    try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        if (meta && meta.want === want && fs.existsSync(keyPath) && fs.existsSync(certPath)) {
            const key = fs.readFileSync(keyPath, 'utf8');
            const cert = fs.readFileSync(certPath, 'utf8');
            const expiresAt = certExpiryMs(cert);
            // expiresAt === 0 means the stored cert could not be parsed at all.
            // That is NOT "no expiry" - returning it handed a broken certificate
            // straight to `https.createServer`, which threw an uncaught
            // INVALID_INTEGER/illegal-padding error and killed the main process.
            // An unreadable cert is always regenerated.
            if (expiresAt === 0) {
                logLine('tls: stored certificate is unreadable - regenerating');
            } else if (expiresAt - Date.now() > TLS_RENEW_WINDOW_MS) {
                return { key, cert };
            } else {
                logLine('tls: certificate expires within 30 days - regenerating');
            }
        }
    } catch { /* missing or stale - (re)generate below */ }
    // `generateSelfSigned` is deterministic DER built by hand, so a fresh pair is
    // verified with the SAME parser that will load it. One retry covers a
    // generator bug (e.g. a non-minimal serial) instead of shipping a cert the
    // server cannot use.
    let generated = null;
    for (let attempt = 0; attempt < 2 && !generated; attempt++) {
        const pair = generateSelfSigned({
            commonName: os.hostname() || 'vcore-workspace',
            dnsNames,
            ipAddresses,
        });
        try {
            tls.createSecureContext({ key: pair.key, cert: pair.cert });
            generated = pair;
        } catch (e) {
            logLine('tls: generated certificate rejected (' + (e && e.message) + ') - retrying');
        }
    }
    if (!generated) throw new Error('self-signed certificate generation failed');
    const { key, cert } = generated;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(keyPath, key, 'utf8');
    fs.writeFileSync(certPath, cert, 'utf8');
    fs.writeFileSync(metaPath, JSON.stringify({ want, generatedAt: new Date().toISOString() }, null, 2), 'utf8');
    return { key, cert };
}

// ── Artifact runtime helpers (html + node) ────────────────────────────────
/**
 * Slots live in THIS process so the agent is the only thing that can start one
 * on this machine. A slot is a child running `artifact-slot.js` (a copy of
 * tools/artifact-runtime/slot.js, synced at build time) on 127.0.0.1:0.
 *
 * The map is in memory on purpose: an agent restart drops it, the idle timeout
 * in the child closes whatever was left, and a stale "running" is worse than a
 * "stopped" the owner can retry.
 */
const ARTIFACT_SLOTS = new Map();
const ARTIFACT_LOG_LIMIT = 400;
const ARTIFACT_HANDSHAKE_TIMEOUT_MS = 20_000;
const ARTIFACT_HEALTH_TIMEOUT_MS = 5_000;
const ARTIFACT_SLUG_RE = /^[a-z0-9][a-z0-9-]{2,79}$/;

/** Absolute path of the bundled slot runner, or null in a build without it. */
function artifactSlotScript() {
    const candidates = [
        path.join(__dirname, 'artifact-slot.js'),
        path.join(__dirname, '..', '..', '..', 'tools', 'artifact-runtime', 'slot.js'),
    ];
    return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function artifactPushLog(entry, level, message) {
    const line = String(message ?? '').trim();
    if (!line) return;
    entry.cursor += 1;
    entry.logs.push({ at: new Date().toISOString(), level, message: line, cursor: entry.cursor });
    if (entry.logs.length > ARTIFACT_LOG_LIMIT) entry.logs.shift();
}

function artifactStatusOf(slug, slotName) {
    const entry = ARTIFACT_SLOTS.get(slug + ':' + slotName);
    if (!entry) {
        return {
            slot: slotName, state: 'stopped', port: null, pid: null, uptimeMs: 0,
            releaseId: null, exitCode: null, error: null, startedAt: null,
            stopReason: null, stoppedAt: null,
        };
    }
    const live = entry.state === 'running';
    return {
        slot: slotName,
        state: entry.state,
        port: live ? entry.port || null : null,
        pid: live ? entry.pid || null : null,
        uptimeMs: live ? Date.now() - entry.startedAt : 0,
        releaseId: entry.releaseId,
        exitCode: entry.exitCode,
        error: entry.error,
        startedAt: new Date(entry.startedAt).toISOString(),
        // Same rule as the API runtime: a stopped slot must say WHY, otherwise
        // an idle stop looks like a crash with no evidence.
        stopReason: entry.stopReason ?? null,
        stoppedAt: entry.stoppedAt ? new Date(entry.stoppedAt).toISOString() : null,
    };
}

function artifactSlotsFor(slug) {
    return { dev: artifactStatusOf(slug, 'dev'), live: artifactStatusOf(slug, 'live') };
}

function artifactKill(entry, reason) {
    if (!entry || !entry.child) return;
    entry.state = 'stopped';
    entry.stopReason = reason || 'stopped';
    entry.stoppedAt = entry.stoppedAt || Date.now();
    try { entry.child.kill(); } catch { /* already gone */ }
    // The child closes itself on SIGTERM; a stuck one is killed for real after
    // 3 s so a restart can never queue behind it.
    const child = entry.child;
    setTimeout(() => {
        if (child.exitCode === null) {
            try { child.kill('SIGKILL'); } catch { /* best effort */ }
        }
    }, 3000).unref?.();
}

/**
 * Start a slot. Blue-green by construction: the new child must answer before it
 * replaces a running one, so a broken release never blanks a shared link.
 */
async function artifactStart(body) {
    const slug = String(body && body.slug || '').trim();
    if (!ARTIFACT_SLUG_RE.test(slug)) throw pathError('Invalid artifact slug.');
    const slotName = body.slot === 'live' ? 'live' : 'dev';
    const dir = String(body.dir || '').trim();
    if (!dir) throw pathError('"dir" is required.');
    const root = safePath(dir);
    let stat;
    try {
        stat = fs.statSync(root);
    } catch {
        throw pathError('The artifact folder does not exist: ' + dir);
    }
    if (!stat.isDirectory()) throw pathError('The artifact root is not a folder: ' + dir);

    const script = artifactSlotScript();
    if (!script) {
        const missing = new Error('This build does not bundle the artifact runtime. Repack or update the workspace app.');
        missing.status = 501;
        throw missing;
    }

    const key = slug + ':' + slotName;
    const running = ARTIFACT_SLOTS.get(key);
    if (running && running.state === 'running') {
        return { state: 'running', port: running.port, pid: running.pid, releaseId: running.releaseId, already: true };
    }

    const logRoot = body.logDir ? safePath(String(body.logDir)) : root;
    const idleMs = Number(body.idleMs) > 0
        ? Number(body.idleMs)
        : (slotName === 'dev' ? 600000 : 1800000);
    // Per-start secret. The slot binds 127.0.0.1 with no other authentication,
    // and the API host runs every egress tool (`browser`, `http_request`,
    // `webfetch`), so a bare port was readable by any user of the app. The token
    // stays on THIS machine: the API never needs it, because every remote
    // request comes through `artifactProxy` below.
    const slotToken = crypto.randomBytes(24).toString('hex');
    const env = {
        PATH: process.env.PATH || '',
        HOME: root,
        TMP: root,
        TEMP: root,
        NODE_ENV: 'production',
        VCORE_ARTIFACT_SLUG: slug,
        VCORE_SLOT: slotName,
        VCORE_SLOT_TOKEN: slotToken,
        VCORE_DB_MODE: 'off',
        BASE_PATH: String(body.base || ''),
        ...(process.versions && process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    };

    // `kind: node` makes artifact-slot.js a supervisor: it runs the compiled
    // entry under --permission + node-guard.js and proxies to it. Both files sit
    // next to the runner in the packaged app (build.files).
    const kind = body.kind === 'node' ? 'node' : 'html';
    const args = [
        script,
        '--root', root,
        '--kind', kind,
        '--static-root', String(body.staticRoot || 'app'),
        '--entry', String(body.entry || (kind === 'node' ? 'app/server.ts' : 'app/index.html')),
        '--base', String(body.base || ''),
        '--slug', slug,
        '--slot', slotName,
        '--idle-ms', String(idleMs),
        '--log', path.join(logRoot, 'logs', slotName + '.log'),
        // P3: the artifact database lives at the ARTIFACT level, even when this
        // slot serves a release snapshot inside `data/releases/<id>`.
        '--db-mode', String(body.dbMode === 'rw' ? 'rw' : 'off'),
        '--db-file', path.join(logRoot, 'data', slotName === 'live' ? 'app.db' : 'app.dev.db'),
        '--live-db-file', path.join(logRoot, 'data', 'app.db'),
        '--db-migrations', path.join(logRoot, 'db', 'migrations'),
        ...(slotName === 'live' ? ['--no-watch'] : []),
    ];

    const entry = {
        key,
        slug,
        slot: slotName,
        child: null,
        port: 0,
        pid: 0,
        token: slotToken,
        state: 'starting',
        error: null,
        exitCode: null,
        startedAt: Date.now(),
        releaseId: body.releaseId ? String(body.releaseId) : null,
        logs: running ? running.logs : [],
        cursor: running ? running.cursor : 0,
        stopReason: null,
        stoppedAt: null,
    };

    const child = spawn(process.execPath, args, { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    entry.child = child;
    entry.pid = child.pid || 0;
    ARTIFACT_SLOTS.set(key + ':next', entry);
    artifactPushLog(entry, 'info', `starting ${slotName} slot from ${dir}`);

    const ready = new Promise((resolve, reject) => {
        let settled = false;
        const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            fn(value);
        };
        const timer = setTimeout(() => {
            finish(reject, new Error(`The ${slotName} slot did not start within ${ARTIFACT_HANDSHAKE_TIMEOUT_MS / 1000}s.`));
        }, ARTIFACT_HANDSHAKE_TIMEOUT_MS);

        let buffer = '';
        child.stdout.on('data', (chunk) => {
            buffer += String(chunk);
            let index;
            while ((index = buffer.indexOf('\n')) !== -1) {
                const line = buffer.slice(0, index).trim();
                buffer = buffer.slice(index + 1);
                if (!line) continue;
                let parsed = null;
                try { parsed = JSON.parse(line); } catch { /* plain text */ }
                if (!parsed) {
                    artifactPushLog(entry, 'info', line);
                    continue;
                }
                if (parsed.event === 'listening') {
                    entry.port = Number(parsed.port) || 0;
                    entry.pid = Number(parsed.pid) || entry.pid;
                    entry.state = 'running';
                    finish(resolve, true);
                    continue;
                }
                if (parsed.event === 'error') {
                    entry.state = 'error';
                    entry.error = String(parsed.message || 'slot error');
                    artifactPushLog(entry, 'error', entry.error);
                    finish(reject, new Error(entry.error));
                    continue;
                }
                artifactPushLog(entry, String(parsed.level || 'info'), String(parsed.message || ''));
            }
        });
        child.stderr.on('data', (chunk) => {
            for (const line of String(chunk).split('\n')) artifactPushLog(entry, 'stderr', line);
        });
        child.on('exit', (code) => {
            entry.exitCode = code;
            entry.stoppedAt = entry.stoppedAt || Date.now();
            if (entry.state === 'starting') {
                entry.state = 'error';
                entry.error = `The ${slotName} slot exited before it answered (code ${code}).`;
                entry.stopReason = entry.stopReason || 'exited during the handshake';
                finish(reject, new Error(entry.error));
                return;
            }
            entry.state = entry.state === 'error' ? 'error' : 'stopped';
            entry.stopReason = entry.stopReason || (code === 0 ? 'exited on its own (code 0, usually the idle timeout)' : `crashed (code ${code})`);
            artifactPushLog(entry, code === 0 ? 'info' : 'error', `${slotName} slot exited with code ${code}`);
            // Keep the entry: `/api/artifact/status` and `/logs` are the only
            // evidence the API has, and deleting it made an idle stop look like
            // a crash with every field null (reported 2026-11-23).
        });
    });

    try {
        await ready;
    } catch (err) {
        ARTIFACT_SLOTS.delete(key + ':next');
        artifactKill(entry);
        // Keep the entry (state error + its log ring) under the MAIN key. A
        // failed start used to drop it, so /api/artifact/logs answered with an
        // empty list and the only clue left was "exited before it answered".
        entry.state = 'error';
        entry.error = String((err && err.message) || err);
        ARTIFACT_SLOTS.set(key, entry);
        throw err;
    }

    // Health check BEFORE the swap: a live slot that serves nothing must not
    // replace the one that does.
    if (slotName === 'live') {
        const deadline = Date.now() + ARTIFACT_HEALTH_TIMEOUT_MS;
        let lastError = 'no answer';
        let healthy = false;
        while (Date.now() < deadline && !healthy) {
            try {
                const probe = await fetch('http://127.0.0.1:' + entry.port + '/', { redirect: 'manual' });
                if (probe.status >= 200 && probe.status < 400) healthy = true;
                else lastError = 'status ' + probe.status;
            } catch (err) {
                lastError = (err && err.message) || String(err);
            }
            if (!healthy) await new Promise((r) => setTimeout(r, 250));
        }
        if (!healthy) {
            ARTIFACT_SLOTS.delete(key + ':next');
            artifactKill(entry);
            entry.state = 'error';
            entry.error = 'Health check failed: ' + lastError;
            ARTIFACT_SLOTS.set(key, entry);
            throw new Error('Health check failed: ' + lastError);
        }
    }

    ARTIFACT_SLOTS.delete(key + ':next');
    const previous = ARTIFACT_SLOTS.get(key);
    ARTIFACT_SLOTS.set(key, entry);
    if (previous && previous !== entry) artifactKill(previous);
    artifactPushLog(entry, 'info', `${slotName} slot running on 127.0.0.1:${entry.port}`);
    return { state: 'running', port: entry.port, pid: entry.pid, releaseId: entry.releaseId };
}

async function artifactStop(body) {
    const slug = String(body && body.slug || '').trim();
    if (!ARTIFACT_SLUG_RE.test(slug)) throw pathError('Invalid artifact slug.');
    const slotName = body.slot === 'live' ? 'live' : 'dev';
    const key = slug + ':' + slotName;
    const entry = ARTIFACT_SLOTS.get(key);
    // Same rule as the API runtime: a slot that already stopped keeps its entry
    // (with the reason and the tail of its log), so this is not an error.
    if (!entry || entry.state !== 'running') return { state: 'stopped', already: true };
    artifactKill(entry, 'stopped by the owner');
    return { state: 'stopped' };
}

/**
 * Delete the DEV database (and its WAL companions) so the next dev start takes
 * a fresh copy of live.
 *
 * The dev slot must be stopped first: on Windows an open SQLite handle keeps
 * the file locked, and a running app would keep writing to a deleted file. The
 * API stops the slot before it calls this, and the check here is the second
 * layer so a direct call cannot pull the file from under a live process.
 */
async function artifactResetDevDb(body) {
    const slug = String(body && body.slug || '').trim();
    if (!ARTIFACT_SLUG_RE.test(slug)) throw pathError('Invalid artifact slug.');
    const dir = String(body.dir || '').trim();
    if (!dir) throw pathError('"dir" is required.');
    const root = safePath(dir);
    const dev = ARTIFACT_SLOTS.get(slug + ':dev');
    if (dev && dev.state === 'running') {
        const err = new Error('The dev slot is running; stop it before resetting the database.');
        err.status = 409;
        throw err;
    }
    const dataDir = path.join(root, 'data');
    const removed = [];
    for (const name of ['app.dev.db', 'app.dev.db-wal', 'app.dev.db-shm']) {
        const file = path.join(dataDir, name);
        if (!fs.existsSync(file)) continue;
        try {
            fs.rmSync(file, { force: true });
        } catch (error) {
            throw new Error(`Could not delete ${name}: ${error.code || error.message}`);
        }
        removed.push(name);
    }
    return { ok: true, removed };
}

/** Forward one proxied request to a running slot, streaming both ways. */
function artifactProxy(req, res, slug, tail, slotName) {
    const entry = ARTIFACT_SLOTS.get(slug + ':' + slotName);
    if (!entry || entry.state !== 'running') {
        return sendJson(res, 503, { error: 'The ' + slotName + ' slot is not running.' });
    }
    const headers = {};
    for (const name of ['accept', 'accept-language', 'content-type', 'content-length', 'range', 'if-none-match', 'x-forwarded-for']) {
        if (req.headers[name] !== undefined) headers[name] = req.headers[name];
    }
    // The port alone is not authorisation any more: the slot demands the secret
    // its own start generated.
    if (entry.token) headers['x-vcore-slot-token'] = entry.token;
    const upstream = http.request({
        host: '127.0.0.1',
        port: entry.port,
        method: req.method,
        path: tail || '/',
        headers,
        timeout: 20_000,
    }, (upstreamRes) => {
        const out = { ...upstreamRes.headers };
        delete out['set-cookie'];
        delete out.connection;
        delete out['keep-alive'];
        delete out['transfer-encoding'];
        res.writeHead(upstreamRes.statusCode || 502, out);
        // SSE is idle between events by design; the 20 s guard is for a slot that
        // never answers, not for one holding a stream open (see the API proxy).
        if (String(upstreamRes.headers['content-type'] || '').includes('text/event-stream')) {
            upstream.setTimeout(0);
        }
        upstreamRes.pipe(res);
    });
    upstream.on('timeout', () => upstream.destroy(new Error('artifact slot timed out')));
    upstream.on('error', () => {
        if (!res.headersSent) sendJson(res, 502, { error: 'The artifact slot stopped answering.' });
        else res.destroy();
    });
    if (req.method === 'GET' || req.method === 'HEAD') upstream.end();
    else req.pipe(upstream);
}

const requestHandler = async (req, res) => {
    try {
        const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
        const p = url.pathname;
        const q = url.searchParams;

        // ── Control panel (LOOPBACK ONLY) ──
        // The panel is the EXE's own UI. It used to be world-readable on the LAN,
        // which exposed the config path, shared-folder stats and connect URLs to
        // every peer. It is now served only to THIS machine: the Electron window
        // renders `ui/index.html` over IPC (it never fetches this page), so the
        // only caller left is a browser opened on the machine itself (headless
        // mode). A LAN peer gets a plain 404 - nothing hints the panel exists.
        if (req.method === 'GET' && p === '/') {
            if (!isLoopback(req)) return sendJson(res, 404, { error: 'Not found.' });
            return sendHtml(res, 200, CONTROL_PANEL_HTML);
        }

        // ── Control panel: info (LOOPBACK ONLY) ──
        // Same gate as the page: it carries the config path, shared-folder stats
        // and the connect URLs, none of which a LAN peer should see. VCORE does
        // NOT call this route (it reads /health, which is authenticated), so
        // loopback is enough. It still never exposes the real `allowedRoots`
        // paths - only a count; the path list stays behind auth (/api/browse).
        if (req.method === 'GET' && p === '/api/info') {
            if (!isLoopback(req)) return sendJson(res, 404, { error: 'Not found.' });
            const stats = dirStats(STATE.folder);
            // Suggested connect URLs for the VCORE Base URL field: one per
            // LAN IPv4 (loopback omitted - only useful when the server runs
            // on this same machine).
            const urls = lanAddresses().map((ip) => `${SCHEME}://${ip}:${STATE.port}`);
            return sendJson(res, 200, {
                ok: true,
                name: 'vcore-workspace',
                version: APP_VERSION,
                /** Newest build VCORE advertised on a previous call (headers). */
                latestVersion: getUpdateInfo().latestVersion,
                updateAvailable: getUpdateInfo().updateAvailable,
                apiUrl: STATE.updateInfo?.apiUrl || null,
                folder: STATE.folder,
                allowedRootCount: allowedRoots().length,
                port: STATE.port,
                host: STATE.host,
                scheme: SCHEME,
                tls: !!tlsContext,
                configPath: STATE.configPath,
                tokenSet: STATE.tokens.length > 0,
                tokenCount: STATE.tokens.length,
                fileCount: stats.fileCount,
                sizeBytes: stats.sizeBytes,
                urls,
                // Capability flags so the VCORE UI can hide what this build
                // cannot do (a build without the native PTY has no terminal).
                capabilities: {
                    exec: true,
                    git: true,
                    terminal: ptyAvailable(),
                    lsp: lspAvailable(STATE.folder),
                    browser: !!browserWorks(),
                },
                /** Live self-update state: phase, download progress, staged build. */
                updateState: selfUpdate.status(),
            });
        }

        // ── Control panel: pick a folder via the native dialog (public -
        //    the dialog only appears on this machine's desktop).
        //    INTERNAL STUB: throws today. A native dialog cannot tell the user
        //    what the folder contains, so it is not the way a VCORE chat picks
        //    a remote folder any more. The route is kept so the Electron shell
        //    keeps compiling while the picker moves to /api/browse.
        if (req.method === 'POST' && p === '/api/pick-folder') {
            throw new Error('NOT_IMPLEMENTED: folder picking moved to the VCORE-side picker (GET /api/browse).');
        }

        // Auth: Bearer token on every request.
        //
        // The ONLY unauthenticated path is the first-run bootstrap of
        // POST /api/settings, and it requires two conditions at once:
        //   1. no token is configured yet (there is nothing to authenticate
        //      with - the user still has to paste one), and
        //   2. the request comes from THIS machine (loopback).
        //
        // Condition 2 is not optional. Without it, anyone on the LAN could POST
        // a token of their own choosing and take the share over - lock the
        // rightful owner out of their own machine. Once a token exists the
        // route is credentialed like every other one, so VCORE can still call
        // it to register the root of a chat (it always sends a Bearer token).
        const isSettings = req.method === 'POST' && p === '/api/settings';
        const isLocalBootstrap = isSettings && STATE.tokens.length === 0 && isLoopback(req);
        // The git credential hook is the ONE route git itself calls: a bound
        // repository's helper asks it over loopback, and git has no UI session
        // to present. It carries its own secret instead (0600 file next to the
        // helper) and is refused to every peer that is not this machine - see
        // its handler below.
        const isCredentialHook = req.method === 'POST' && p === '/api/git/credential';
        if (!isLocalBootstrap && !isCredentialHook) {
            const auth = req.headers.authorization || '';
            const provided = auth.startsWith('Bearer ') ? auth.slice(7) : '';
            if (!tokenMatches(provided)) {
                // Small delay to slow brute-force.
                await new Promise((r) => setTimeout(r, 150));
                // Record the attempt (peer address only - NEVER the token).
                audit({
                    action: 'auth',
                    result: 'denied',
                    method: req.method,
                    path: p,
                    peer: req.socket?.remoteAddress || '',
                }, logLine);
                return sendJson(res, 401, { error: 'Unauthorized.' });
            }
        }

        // ── Git credential hook: answered to GIT, not to a browser ─────────
        //
        // Answers `{ mode: 'managed' | 'system' | 'none', ... }` for one
        // repository. Loopback only: the helper always runs on this machine, so
        // anything arriving from the LAN is not it.
        if (isCredentialHook) {
            if (!isLoopback(req)) {
                return sendJson(res, 403, { mode: 'none', reason: 'the git credential endpoint answers this machine only' });
            }
            const authHeader = String(req.headers.authorization || '');
            const secret = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
            if (!credentialHelper || !gitCredential.secretMatches(credentialHelper.secret, secret)) {
                return sendJson(res, 403, { mode: 'none', reason: 'the git credential endpoint secret does not match' });
            }
            const payload = JSON.parse((await readBody(req, 256 * 1024)).toString('utf8') || '{}');
            const answer = await answerGitCredential({ cwd: payload.cwd, query: payload.query });
            audit({ action: 'git-credential', result: answer.mode, peer: req.socket?.remoteAddress || '' }, logLine);
            return sendJson(res, 200, answer);
        }

        // ── Update offer from VCORE ────────────────────────────────────────
        // Every authenticated call from VCORE carries the newest build's
        // version + a short-lived signed download link. Storing it here (no
        // credentials, no outbound polling) is what lets the UI show an
        // "Update available" button even though THIS app never talks to VCORE
        // on its own.
        {
            const h = req.headers;
            const upUrl = String(h['x-vcore-update-url'] || '').trim();
            if (upUrl) {
                STATE.updateInfo = {
                    url: upUrl,
                    sha256: String(h['x-vcore-update-sha'] || '').trim().toLowerCase(),
                    version: String(h['x-vcore-latest-version'] || '').trim(),
                    apiUrl: String(h['x-vcore-api-url'] || '').trim(),
                };
            }
        }

        // ── Self-update (pushed by VCORE) ──────────────────────────────────
        // Body: { url, sha256, version, autoApply?, reinstall? }. The same staged flow
        // the control panel uses (see self-update.js): download + checksum first,
        // hand over to the new build only after this process exits. `autoApply`
        // defaults to true because an operator pressing Update in VCORE asked
        // for the machine to end up on the new build; the panel's own button
        // stages only. `reinstall` lets a REPACK of the same version through -
        // VCORE sends it only for an explicit Reinstall action.
        if (req.method === 'POST' && p === '/api/self-update') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            const url = String(body.url || '').trim();
            const sha256 = String(body.sha256 || '').trim().toLowerCase();
            const version = String(body.version || '').trim();
            if (!/^https?:\/\//i.test(url)) return sendJson(res, 400, { error: 'A http(s) download URL is required.' });
            const started = await selfUpdate.stage({
                url,
                sha256,
                version,
                autoApply: body.autoApply !== false,
                reinstall: body.reinstall === true,
            });
            if (!started.ok) return sendJson(res, 400, { error: started.error });
            audit({ action: 'update', event: 'stage', version, peer: req.socket?.remoteAddress || '' }, logLine);
            return sendJson(res, 200, { ok: true, detail: started.detail });
        }

        // ── Artifact runtime (kind html, P1) ──────────────────────────────
        // Contract: docs/contributing/artifacts.md section 17. A slot is a child
        // process (`artifact-slot.js`) bound to 127.0.0.1:0; this machine is the
        // only place it can run, so VCORE drives it through these routes. Every
        // field is data and `dir` goes through `safePath`, never to a shell.
        if (p === '/api/artifact/desktop' || p.startsWith('/api/artifact/desktop/')) {
            const desktop = require('./artifact-desktop.js');
            const root = safePath(decodeURIComponent(String(req.headers['x-artifact-folder'] || '')));
            const directory = path.dirname(STATE.configPath || path.join(require('os').homedir(), '.vcore', 'workspace.json'));
            return await desktop({ req, res, p, root, directory, sendJson, readBody });
        }
        if (req.method === 'GET' && p === '/api/artifact/health') {
            return sendJson(res, 200, {
                ok: true,
                version: APP_VERSION,
                slots: artifactSlotsFor(String(q.get('slug') || '')),
            });
        }

        if (req.method === 'GET' && p === '/api/artifact/status') {
            return sendJson(res, 200, { slots: artifactSlotsFor(String(q.get('slug') || '')) });
        }

        if (req.method === 'POST' && p === '/api/artifact/start') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            return sendJson(res, 200, await artifactStart(body));
        }

        if (req.method === 'POST' && p === '/api/artifact/stop') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            return sendJson(res, 200, await artifactStop(body));
        }

        if (req.method === 'POST' && p === '/api/artifact/db-reset') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            return sendJson(res, 200, await artifactResetDevDb(body));
        }

        if (req.method === 'GET' && p === '/api/artifact/logs') {
            const slug = String(q.get('slug') || '');
            const slotName = q.get('slot') === 'live' ? 'live' : 'dev';
            const cursor = Number(q.get('cursor') || 0) || 0;
            const entry = ARTIFACT_SLOTS.get(slug + ':' + slotName);
            return sendJson(res, 200, {
                slot: slotName,
                state: entry ? entry.state : 'stopped',
                exitCode: entry ? entry.exitCode : null,
                error: entry ? entry.error : null,
                lines: (entry ? entry.logs : []).filter((line) => line.cursor > cursor),
                cursor: entry ? entry.cursor : 0,
            });
        }

        if (p.startsWith('/api/artifact/proxy/')) {
            const rest = p.slice('/api/artifact/proxy/'.length);
            const slash = rest.indexOf('/');
            const slug = slash === -1 ? rest : rest.slice(0, slash);
            // `p` is url.pathname, so the query is NOT in it. It has to be added
            // back or every artifact loses search/pagination: the app read
            // `?q=`/`?page=` from a URL that arrived bare (2026-11-23).
            // `slot` is the agent's own routing hint and is dropped here.
            const forward = new URLSearchParams(q);
            forward.delete('slot');
            const tailQuery = forward.toString();
            const tail = (slash === -1 ? '/' : rest.slice(slash)) + (tailQuery ? '?' + tailQuery : '');
            return artifactProxy(req, res, slug, tail, q.get('slot') === 'live' ? 'live' : 'dev');
        }

        // ── Control panel: save settings ──
        if (req.method === 'POST' && p === '/api/settings') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            let restartNeeded = false;
            if (body.folder !== undefined && body.folder !== STATE.folder) {
                const f = String(body.folder).trim();
                if (!f) return sendJson(res, 400, { error: 'Folder cannot be empty.' });
                if (!fs.existsSync(f) || !fs.statSync(f).isDirectory()) {
                    return sendJson(res, 400, { error: 'Folder does not exist or is not a directory.' });
                }
                STATE.folder = path.resolve(f);
                logLine('Folder changed to ' + STATE.folder);
            }
            if (body.tokens !== undefined || body.token !== undefined) {
                const next = normalizeTokens(body.tokens !== undefined ? body.tokens : body.token);
                if (!next.length) return sendJson(res, 400, { error: 'At least one token is required.' });
                const current = Array.isArray(STATE.tokens) ? STATE.tokens : [];
                const changed = next.length !== current.length || next.some((t, i) => t !== current[i]);
                if (changed) {
                    STATE.tokens = next;
                    logLine('Tokens updated (' + next.length + ').');
                }
            }
            if (body.port !== undefined && Number(body.port) !== STATE.port) {
                const port = Number(body.port);
                if (!port || port < 1 || port > 65535) return sendJson(res, 400, { error: 'Invalid port.' });
                STATE.port = port;
                STATE.portConfigured = port;
                restartNeeded = true;
                logLine('Port changed to ' + port + ' (restart needed).');
            }
            // TLS is on by default (see loadConfig); the toggle exists so a user
            // who fronts the EXE with an external TLS terminator can turn it off.
            if (body.tls !== undefined && Boolean(body.tls) !== (STATE.tls !== false)) {
                STATE.tls = Boolean(body.tls);
                restartNeeded = true;
                logLine('TLS ' + (STATE.tls ? 'enabled' : 'disabled') + ' (restart needed).');
            }
            // `roots` is how a VCORE chat registers the folder it picked.
            // Additive only: sending a list APPENDS new roots, never drops one,
            // because two chats may have registered folders independently.
            // A root that does not exist is skipped rather than rejected - a
            // stale entry must not break the whole settings save.
            if (Array.isArray(body.roots)) {
                const next = (STATE.roots || []).slice();
                for (const r of body.roots) {
                    const value = String(r || '').trim();
                    if (!value) continue;
                    let resolved;
                    try { resolved = path.resolve(value); } catch { continue; }
                    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
                        logLine('ignoring root that does not exist on this machine: ' + value);
                        continue;
                    }
                    if (!next.some((x) => isUnder(x, resolved) && isUnder(resolved, x))) next.push(resolved);
                    logLine('root registered: ' + resolved);
                }
                STATE.roots = next;
            }
            if (body.removeRoot) {
                const value = String(body.removeRoot).trim();
                STATE.roots = (STATE.roots || []).filter((x) => !(isUnder(x, value) && isUnder(value, x)));
            }
            const saved = saveConfigToDisk();
            return sendJson(res, 200, { saved, restartNeeded });
        }

        // ── Control panel: restart (re-listen, applies a port change) ──
        // Advertised in the header; the panel's own "Restart" button uses it.
        // We CLOSE and re-LISTEN rather than exit the process, so a port change
        // takes effect without the user relaunching the app. Existing keep-alive
        // connections are drained by close(); a short delay lets the socket
        // release before the rebind.
        if (req.method === 'POST' && p === '/api/restart') {
            sendJson(res, 200, { ok: true, restarting: true, port: STATE.port });
            setImmediate(() => {
                try { server.close(); } catch { /* not listening */ }
                setTimeout(() => {
                    try {
                        server.listen(STATE.port, STATE.host, () => {
                            noteListeningPort();
                            logLine(`restarted on ${SCHEME}://${STATE.host}:${STATE.port}`);
                        });
                        server.once('error', (err) => logLine('restart listen failed: ' + (err && err.message)));
                    } catch (e) {
                        logLine('restart failed: ' + (e && e.message));
                    }
                }, 300);
            });
            return;
        }

        // ── Control panel: logs ──
        if (req.method === 'GET' && p === '/api/logs') {
            return sendJson(res, 200, { logs: STATE.logs.slice(-100) });
        }

        // ── Capabilities: re-probe after dependencies were installed ──
        // The probe results are memoized per process; installing libnss3 while
        // the agent is running would otherwise keep reporting `browser: false`
        // until the next restart.
        if (req.method === 'POST' && p === '/api/capabilities/refresh') {
            resetBrowserProbe();
            officeReady = null;
            return sendJson(res, 200, { ok: true, capabilities: capabilities() });
        }

        // ── Health ──
        if (req.method === 'GET' && p === '/health') {            const stats = dirStats(STATE.folder);
            return sendJson(res, 200, {
                ok: true,
                name: 'vcore-workspace',
                version: APP_VERSION,
                folder: STATE.folder,
                allowedRoots: allowedRoots(),
                fileCount: stats.fileCount,
                sizeBytes: stats.sizeBytes,
                // Agent identity: the SSH installer reads the real port from the
                // state file, but /health is what proves the agent is alive and
                // which capabilities this host actually has.
                pid: process.pid,
                port: STATE.port,
                host: STATE.host,
                os: process.platform,
                arch: process.arch,
                capabilities: capabilities(),
                // Pushed-update progress (see healthUpdateState). Absent on
                // builds before 1.9.55 - VCORE then tracks the version only.
                update: healthUpdateState(),
            });
        }

        // ── List ──
        if (req.method === 'GET' && p === '/api/list') {
            return sendJson(res, 200, listDir(q.get('path') || '', {
                respectGitignore: q.get('respectGitignore') === 'true',
                markIgnored: q.get('markIgnored') === 'true',
            }));
        }

        // ── Search ──
        // A name query in ONE request, answered from the repository index when
        // the folder is a repository (see `searchFiles`). The file tree calls
        // this instead of walking itself directory by directory.
        if (req.method === 'GET' && p === '/api/search') {
            return sendJson(res, 200, searchFiles(q.get('path') || '', {
                query: q.get('q') || '',
                limit: Number(q.get('limit') || 60),
                respectGitignore: q.get('respectGitignore') !== 'false',
            }));
        }

        // ── Browse (folder picker support) ──
        // Answers "what folders are on this machine" so the VCORE picker can
        // show real contents instead of relying on a native dialog that only
        // the person sitting at this PC can see. Credentialed exactly like
        // every other file route - the picker prompts for the token if needed.
        if (req.method === 'GET' && p === '/api/browse') {
            const raw = q.get('path') || '';
            const wantRoots = q.get('roots') === '1';
            const wantHome = q.get('home') === '1';
            // Same resolution browsePath('') uses, so the picker can label the
            // home entry without a second round trip.
            const home = browsePath('');
            // Drive list. `roots=1` asks for it explicitly; an EMPTY PATH WITH
            // NO FLAG keeps its original meaning, so a caller written against
            // 1.3.0 sees byte-for-byte the same response as before.
            if (wantRoots || (!raw && !wantHome)) {
                const drives = rootsForBrowsing().map((r) => ({ name: r, path: r, type: 'dir', size: null }));
                return sendJson(res, 200, {
                    path: '',
                    parent: null,
                    home,
                    roots: drives,
                    entries: drives,
                    allowed: allowedRoots(),
                });
            }
            // `home=1` with no path = the user's home directory. This is the
            // "Add project directory" starting point, where the common case
            // (a project under the user's profile) is one screen away.
            const dir = (!raw && wantHome) ? home : browsePath(raw);
            if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
                return sendJson(res, 404, { error: 'Directory not found: ' + (raw || home) });
            }
            // Directories only: the picker chooses a folder, and listing files
            // would make it look like a file manager it is not.
            const entries = fs.readdirSync(dir, { withFileTypes: true })
                .filter((e) => {
                    try { return e.isDirectory() || fs.statSync(path.join(dir, e.name)).isDirectory(); }
                    catch { return false; }
                })
                .map((e) => ({ name: e.name, path: path.join(dir, e.name), type: 'dir', size: null }))
                .sort((a, b) => a.name.localeCompare(b.name));
            return sendJson(res, 200, {
                path: dir,
                parent: path.dirname(dir) === dir ? null : path.dirname(dir),
                home,
                roots: rootsForBrowsing().map((r) => ({ name: r, path: r, type: 'dir' })),
                entries,
                allowed: allowedRoots(),
            });
        }

        // Folder creation for the PICKER. It browses OUTSIDE the allowed roots
        // (a root is only registered AFTER the user picks the folder), so this
        // uses browsePath - the same scope /api/browse lists - rather than the
        // root-checked safePath of /api/mkdir. Traversal is still rejected.
        if (req.method === 'POST' && p === '/api/browse/mkdir') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            const raw = String(body.path || '');
            let full;
            try { full = browsePath(raw); } catch (e) { return sendJson(res, e.status || 400, { error: e.message }); }
            if (fs.existsSync(full)) return sendJson(res, 400, { error: 'Already exists.' });
            fs.mkdirSync(full, { recursive: true });
            return sendJson(res, 200, { path: raw, created: true });
        }

        if (req.method === 'GET' && p === '/api/directory-stat') {
            const raw = q.get('path') || '';
            let dir;
            try { dir = browsePath(raw); } catch (e) { return sendJson(res, e.status || 400, { error: e.message }); }
            let isDirectory = false;
            try { isDirectory = fs.statSync(dir).isDirectory(); } catch { /* missing */ }
            const allowed = allowedRoots();
            return sendJson(res, 200, {
                path: raw,
                exists: fs.existsSync(dir),
                isDirectory,
                allowed: allowed.some((root) => isUnder(dir, root)),
                allowedRoots: allowed,
            });
        }

        // ── Read ──
        if (req.method === 'GET' && p === '/api/read') {
            const rel = q.get('path') || '';
            const full = safePath(rel);
            if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
                return sendJson(res, 404, { error: 'File not found: ' + rel });
            }
            const size = fs.statSync(full).size;
            const ext = path.extname(rel).toLowerCase();
            const binaryExt = new Set([
                '.zip', '.tar', '.gz', '.exe', '.dll', '.so', '.class', '.jar', '.war',
                '.7z', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods',
                '.odp', '.bin', '.dat', '.obj', '.o', '.a', '.lib', '.wasm', '.pyc', '.pyo',
                '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.avif', '.pdf',
                '.mp3', '.m4a', '.aac', '.flac', '.wav', '.ogg', '.opus', '.mp4', '.m4v',
                '.mov', '.mkv', '.webm', '.avi',
            ]);
            if (binaryExt.has(ext)) {
                const buf = fs.readFileSync(full);
                return sendJson(res, 200, { name: rel, size: buf.length, base64: buf.toString('base64') });
            }
            // Range read for text: `offset` = 1-based first line, `limit` = line
            // count. Lets the API page a large file WITHOUT transferring the whole
            // thing over the LAN. (Binary files ignore it - they are whole-file.)
            const offset = Number(q.get('offset'));
            const limit = Number(q.get('limit'));
            if (Number.isFinite(offset) && offset > 0) {
                const text = fs.readFileSync(full, 'utf8');
                const all = text.split('\n');
                const start = Math.min(Math.max(0, offset - 1), all.length);
                const take = Number.isFinite(limit) && limit > 0 ? limit : 2000;
                const slice = all.slice(start, start + take);
                return sendJson(res, 200, {
                    name: rel,
                    size,
                    content: slice.join('\n'),
                    totalLines: all.length,
                    startLine: start + 1,
                    endLine: start + slice.length,
                });
            }
            const buf = fs.readFileSync(full);
            return sendJson(res, 200, { name: rel, size: buf.length, revision: crypto.createHash('sha256').update(buf).digest('hex'), content: buf.toString('utf8') });
        }

        if (req.method === 'POST' && p === '/api/workspace/batch') {
            const { cwd, changes } = JSON.parse((await readBody(req)).toString('utf8'));
            const root = fs.realpathSync(safePath(cwd));
            if (!Array.isArray(changes) || !changes.length || changes.length > 100)
                return sendJson(res, 400, { error: 'Invalid change set' });
            const seen = new Set(), pending = [], applied = [];
            const read = file => fs.existsSync(file) ? fs.readFileSync(file) : null;
            const matches = (file, text) => {
                const buf = read(file);
                return buf === null ? text === null : typeof text === 'string' && buf.equals(Buffer.from(text));
            };
            function replace(file, text) {
                if (text === null) return fs.unlinkSync(file);
                const parentDir = path.dirname(file);
                if (!fs.existsSync(parentDir)) fs.mkdirSync(parentDir, { recursive: true });
                const tmp = file + '.' + crypto.randomUUID() + '.tmp';
                try {
                    fs.writeFileSync(tmp, text, { flag: 'wx', mode: fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : 0o600 });
                    fs.renameSync(tmp, file);
                } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
            }
            // Synchronous preflight and replaces keep concurrent API calls out of the critical section.
            for (const { path: rel, before, after } of changes) {
                if (!rel || typeof rel !== 'string' || rel.includes(':') || rel.includes('\0') || path.isAbsolute(rel)
                    || (typeof after !== 'string' && after !== null))
                    return sendJson(res, 400, { error: 'Invalid change' });
                const file = safePath(path.join(root, rel));
                const key = process.platform === 'win32' ? file.toLowerCase() : file;
                if (!isUnder(file, root) || seen.has(key) || file === root)
                    return sendJson(res, 400, { error: 'Invalid or duplicate path' });
                seen.add(key);
                for (let dir = file; dir !== root; dir = path.dirname(dir)) {
                    if (dir === path.dirname(dir) || fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink())
                        return sendJson(res, 400, { error: 'Invalid linked path' });
                }
                if (!matches(file, before)) return sendJson(res, 409, { error: 'Conflict: ' + rel });
                if (before !== after) pending.push({ file, before, after });
            }
            try {
                for (const change of pending) {
                    if (!matches(change.file, change.before)) throw new Error('File changed during patch');
                    replace(change.file, change.after);
                    applied.push(change);
                }
            } catch (err) {
                let partial = false;
                for (const { file, before, after } of applied.reverse()) {
                    try { if (matches(file, after)) replace(file, before); else partial = true; }
                    catch { partial = true; }
                }
                return sendJson(res, 409, { error: partial ? 'Rollback incomplete. Review affected files.' : err.message });
            }
            return sendJson(res, 200, { ok: true, changed: applied.length });
        }

        // ── Write ──
        if (req.method === 'POST' && p === '/api/write') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            const rel = String(body.path || '');
            const full = safePath(rel);
            const parentDir = path.dirname(full);
            if (!fs.existsSync(parentDir)) fs.mkdirSync(parentDir, { recursive: true });
            if (body.revision != null && (!fs.existsSync(full) ||
                crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex') !== body.revision))
                return sendJson(res, 409, { error: 'File changed during save. Read again before retrying.' });
            // Binary content arrives as base64 (office files, images, ...).
            if (body.base64 !== undefined) {
                fs.writeFileSync(full, Buffer.from(String(body.base64), 'base64'));
                return sendJson(res, 200, { path: rel, written: true, formatted: false });
            }
            fs.writeFileSync(full, String(body.content ?? ''));
            // Project formatter, right here so the caller pays ONE round-trip
            // (OpenCode parity: `write`/`edit`/`patch` all format after writing).
            // Best-effort - the write ALREADY succeeded, so a missing formatter or
            // a failing one is reported as `formatted: false`, never an error.
            let formatted = false;
            if (body.format === true) {
                formatted = await formatProjectFile(full, STATE.folder || undefined);
            }
            return sendJson(res, 200, { path: rel, written: true, formatted });
        }

        // ── Mkdir ──
        if (req.method === 'POST' && p === '/api/mkdir') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            const rel = String(body.path || '');
            const full = safePath(rel);
            if (fs.existsSync(full)) return sendJson(res, 400, { error: 'Already exists.' });
            fs.mkdirSync(full, { recursive: true });
            return sendJson(res, 200, { path: rel, created: true });
        }

        // ── Delete ──
        if (req.method === 'POST' && p === '/api/delete') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            const rel = String(body.path || '');
            const full = safePath(rel);
            if (full === STATE.folder) return sendJson(res, 400, { error: 'Cannot delete root.' });
            if (!fs.existsSync(full)) return sendJson(res, 404, { error: 'Not found.' });
            // Refuse BEFORE deleting anything when a known holder has the folder
            // as its working directory: rmSync would remove the children and then
            // fail on the folder itself, leaving a half-deleted tree.
            const holder = findDeleteHolder(full);
            if (holder) {
                return sendJson(res, 409, {
                    error: `"${path.basename(full)}" is in use on that PC: ${holder}. Close it and try again.`,
                    code: 'IN_USE',
                });
            }
            // Windows answers EPERM/EBUSY while another process holds the folder
            // or a file inside it (OneDrive Cloud Filter `cldflt.sys`, an open
            // document, a terminal whose cwd is that folder, an AV scan).
            // Use async `fs.promises.rm` (NEVER `rmSync`) so retries never block
            // the event loop or trip the 2.5s `/health` probe timeout.
            try {
                await fs.promises.rm(full, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
            } catch (err) {
                const code = err && err.code;
                if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES' || code === 'ENOTEMPTY') {
                    // On Windows, OneDrive synced folders and ReadOnly/System
                    // trees often refuse raw RemoveDirectoryW with EPERM even
                    // when Windows Explorer deletes them cleanly. Try the same
                    // silent Shell API (SHFileOperationW -> Recycle Bin) first.
                    if (await windowsShellDelete(full)) {
                        return sendJson(res, 200, { path: rel, deleted: true });
                    }
                    const { why } = await explainDeleteLock(full);
                    // The walk inside explainDeleteLock removed what it could; if
                    // the lock was on a child that has since been released, the
                    // folder itself may go now.
                    try {
                        await fs.promises.rm(full, { recursive: true, force: true, maxRetries: 2, retryDelay: 250 });
                        return sendJson(res, 200, { path: rel, deleted: true });
                    } catch { /* still held - try Shell delete once more before failing */ }
                    if (await windowsShellDelete(full)) {
                        return sendJson(res, 200, { path: rel, deleted: true });
                    }
                    return sendJson(res, 409, {
                        error: `"${path.basename(full)}" is in use on that PC: ${why} (${code}). Close it and try again.`,
                        code: 'IN_USE',
                    });
                }
                throw err;
            }
            return sendJson(res, 200, { path: rel, deleted: true });
        }

        // ── Move ──
        if (req.method === 'POST' && p === '/api/move') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            const from = String(body.from || '');
            const to = String(body.to || '');
            const src = safePath(from);
            const target = safePath(to || '');
            if (src === STATE.folder) return sendJson(res, 400, { error: 'Cannot move root.' });
            if (!fs.existsSync(src)) return sendJson(res, 404, { error: 'Source not found.' });
            // `mv` semantics, byte-for-byte the same rule as the API host
            // (cowork-workspace.service.ts moveAsync), so one `move_file` call
            // behaves identically whether the workspace is local or remote:
            //   - target is an EXISTING folder -> move INTO it (the explorer's
            //     paste/drag lane sends a folder);
            //   - anything else -> the full destination path, so a rename keeps
            //     its name and a missing parent folder is created, not ENOENT.
            const intoFolder = fs.existsSync(target) && fs.statSync(target).isDirectory();
            const destPath = intoFolder ? path.join(target, path.basename(src)) : target;
            if (destPath === src) return sendJson(res, 400, { error: 'Source and destination are the same.' });
            if (isInsideOrSame(src, intoFolder ? target : path.dirname(destPath))) {
                return sendJson(res, 400, { error: 'Cannot move a folder into itself.' });
            }
            if (fs.existsSync(destPath)) {
                if (body.overwrite === true) await fs.promises.rm(destPath, { recursive: true, force: true });
                else return sendJson(res, 400, { error: `"${path.basename(destPath)}" already exists there.` });
            }
            const destParent = path.dirname(destPath);
            if (!fs.existsSync(destParent)) fs.mkdirSync(destParent, { recursive: true });
            fs.renameSync(src, destPath);
            return sendJson(res, 200, { from, to, moved: true });
        }

        // ── Rename ──
        if (req.method === 'POST' && p === '/api/rename') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            const from = String(body.from || '');
            const to = String(body.to || '');
            const src = safePath(from);
            const dir = path.dirname(src);
            // Accept a bare name OR a full path: some callers (and older API
            // builds) send the whole new path. A rename is always IN PLACE - the
            // parent comes from `from` - so only the last segment matters.
            const newName = path.basename(String(to || '').trim().replace(/[\\/]+$/, ''));
            if (!newName || newName === '.' || newName === '..') {
                return sendJson(res, 400, { error: 'newName must be a plain file/folder name (no path separators)' });
            }
            const dest = path.join(dir, newName);
            if (!fs.existsSync(src)) return sendJson(res, 404, { error: 'Source not found.' });
            if (fs.existsSync(dest)) return sendJson(res, 400, { error: 'A file or folder with that name already exists.' });
            fs.renameSync(src, dest);
            return sendJson(res, 200, { from, to: newName, renamed: true });
        }

        // ── Copy (file or folder tree) ──
        if (req.method === 'POST' && p === '/api/copy') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            const from = String(body.from || '');
            const to = String(body.to || '');
            const src = safePath(from);
            const destDir = safePath(to || '');
            if (!fs.existsSync(src)) return sendJson(res, 404, { error: 'Source not found.' });
            if (fs.existsSync(destDir) && !fs.statSync(destDir).isDirectory()) {
                return sendJson(res, 400, {
                    error: `"${to}" is a file; a copy destination must be a folder.`,
                });
            }
            // A missing destination folder is created, not refused - same rule as
            // the API host (see cowork-workspace.service.ts copyAsync): copying a
            // fresh asset next to a new composition is one call, not three.
            fs.mkdirSync(destDir, { recursive: true });
            const basename = path.basename(src);
            const destPath = path.join(destDir, basename);
            if (destPath === src) return sendJson(res, 400, { error: 'Source and destination are the same.' });
            if (isInsideOrSame(src, destDir)) return sendJson(res, 400, { error: 'Cannot copy a folder into itself.' });
            if (fs.existsSync(destPath)) {
                if (body.overwrite === true) await fs.promises.rm(destPath, { recursive: true, force: true });
                else return sendJson(res, 400, { error: `"${basename}" already exists in the target folder.` });
            }
            copyRecursive(src, destPath);
            return sendJson(res, 200, { from, to, copied: true });
        }

        // ── Stat (metadata for a single path) ──
        if (req.method === 'GET' && p === '/api/stat') {
            const rel = q.get('path') || '';
            const full = safePath(rel);
            if (!fs.existsSync(full)) {
                return sendJson(res, 404, { error: 'Not found: ' + rel });
            }
            const stat = fs.statSync(full);
            return sendJson(res, 200, {
                name: path.basename(full),
                type: stat.isDirectory() ? 'dir' : 'file',
                size: stat.isDirectory() ? null : stat.size,
                modifiedAt: stat.mtime.toISOString(),
            });
        }

        // ── Download (binary stream) ──
        if (req.method === 'GET' && p === '/api/download') {
            const rel = q.get('path') || '';
            const full = safePath(rel);
            if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
                return sendJson(res, 404, { error: 'File not found: ' + rel });
            }
            const stat = fs.statSync(full);
            res.writeHead(200, {
                'Content-Type': 'application/octet-stream',
                'Content-Length': stat.size,
                'Content-Disposition': `attachment; filename="${path.basename(full)}"`,
            });
            // The stream MUST carry its own error handler. `existsSync` +
            // `statSync` above only prove the path is a file: the open can still
            // fail (EACCES on a file owned by another user, EBUSY, EPERM, or the
            // file vanishing between the stat and the open). Unhandled, that
            // 'error' event is thrown by the EventEmitter and takes the WHOLE
            // agent down - every chat on the machine loses its workspace until
            // somebody presses Start. The headers are already out, so the only
            // honest answer is to cut the connection.
            const stream = fs.createReadStream(full);
            stream.on('error', (err) => {
                logLine(`download failed for ${rel}: ${err && err.code ? err.code : err}`);
                res.destroy();
            });
            stream.pipe(res);
            return;
        }

        // ── Upload (multipart) ──
        if (req.method === 'POST' && p === '/api/upload') {
            const contentType = req.headers['content-type'] || '';
            const m = /boundary=(.+)$/.exec(contentType);
            if (!m) return sendJson(res, 400, { error: 'Missing multipart boundary.' });
            const buf = await readBody(req, 500 * 1024 * 1024);
            const files = parseMultipart(buf, m[1]);
            const rel = q.get('path') || '';
            const dir = safePath(rel);
            fs.mkdirSync(dir, { recursive: true });
            const results = [];
            for (const f of files) {
                // oxlint-disable-next-line no-control-regex -- strip illegal filename chars on purpose
            const safeName = path.basename(f.originalname).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-');
                const dest = path.join(dir, safeName);
                fs.writeFileSync(dest, f.buffer);
                results.push({ name: safeName, size: f.buffer.length });
            }
            return sendJson(res, 200, results);
        }

        // --- Fetch a URL from THIS machine (agent lane: via "remote") ---
        if (req.method === 'POST' && p === '/api/fetch') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            const url = String(body.url || '').trim();
            if (!/^https?:\/\//i.test(url)) return sendJson(res, 400, { error: 'url must start with http:// or https://' });
            const method = String(body.method || 'GET').toUpperCase();
            if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
                return sendJson(res, 400, { error: 'Unsupported method: ' + method });
            }
            const headers = {};
            if (body.headers && typeof body.headers === 'object') {
                for (const [k, v] of Object.entries(body.headers)) {
                    // Framing belongs to this client, not to the caller.
                    if (/^(host|content-length|connection|transfer-encoding|accept-encoding)$/i.test(k)) continue;
                    headers[k] = String(v);
                }
            }
            const bodyText = method === 'GET' || method === 'HEAD'
                ? null
                : (typeof body.body === 'string' ? body.body : null);
            const askedTimeout = Number(body.timeoutMs);
            const timeoutMs = Number.isFinite(askedTimeout) && askedTimeout > 0
                ? Math.min(Math.max(askedTimeout, 1000), FETCH_MAX_TIMEOUT)
                : FETCH_DEFAULT_TIMEOUT;
            const askedMax = Number(body.maxBytes);
            const maxBytes = Number.isFinite(askedMax) && askedMax > 0
                ? Math.min(askedMax, 50 * 1024 * 1024)
                : FETCH_READ_DEFAULT_MAX;
            const saveTo = typeof body.saveTo === 'string' ? body.saveTo.trim() : '';
            const startedAt = Date.now();
            logLine('fetch: ' + method + ' ' + url.slice(0, 300) + (saveTo ? ' -> ' + saveTo : ''));

            if (!saveTo) {
                // READ mode: the bytes travel back to the caller (capped - this is
                // a page for the model, not a download).
                let killFetch = null;
                let readSettled = false;
                // Stop (or a cut connection) must reach the socket, otherwise the
                // transfer keeps running after nobody is listening for it.
                res.on('close', () => {
                    if (readSettled || !killFetch) return;
                    try { killFetch(); } catch { /* already gone */ }
                });
                try {
                    const out = await clientHttpRequest(url, { method, headers, bodyText, timeoutMs }, (stream, _upstream, status, done) => {
                        const chunks = [];
                        let total = 0;
                        stream.on('data', (chunk) => {
                            total += chunk.length;
                            if (total > maxBytes) {
                                stream.destroy(new Error('Response exceeded ' + maxBytes + ' bytes - use saveTo to download it.'));
                                return;
                            }
                            chunks.push(chunk);
                        });
                        stream.on('error', (e) => done(e));
                        stream.on('end', () => done(null, {
                            status,
                            headers: pickFetchHeaders(_upstream.headers),
                            body: Buffer.concat(chunks),
                        }));
                    }, (fn) => { killFetch = fn; });
                    readSettled = true;
                    const durationMs = Date.now() - startedAt;
                    audit({ action: 'fetch', method, url, status: out.status, size: out.body.length, durationMs, peer: req.socket?.remoteAddress || '' }, logLine);
                    return sendJson(res, 200, {
                        ok: out.status >= 200 && out.status < 300,
                        status: out.status,
                        headers: out.headers,
                        contentType: out.headers['content-type'] || '',
                        size: out.body.length,
                        base64: out.body.toString('base64'),
                    });
                } catch (e) {
                    readSettled = true;
                    const message = e?.message || String(e);
                    audit({ action: 'fetch', method, url, error: message, durationMs: Date.now() - startedAt }, logLine);
                    return sendJson(res, 502, { error: message });
                }
            }

            // DOWNLOAD mode: stream straight to disk inside the shared folder.
            // No base64, no size ceiling, and progress the chat card can render.
            let dest;
            try {
                dest = safePath(saveTo);
            } catch (e) {
                return sendJson(res, 400, { error: e?.message || String(e) });
            }
            res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
            const write = (obj) => { try { res.write(JSON.stringify(obj) + '\n'); } catch { /* gone */ } };
            let out = null;
            let received = 0;
            let settled = false;
            const cleanupPartial = () => {
                try { out?.destroy(); } catch { /* gone */ }
                // A truncated file wearing the final name is worse than none: every
                // later reader would treat it as complete.
                try { fs.unlinkSync(dest); } catch { /* nothing written yet */ }
            };
            res.on('close', () => {
                if (settled) return;
                settled = true;
                cleanupPartial();
            });
            try {
                const destParent = path.dirname(dest);
                if (!fs.existsSync(destParent)) fs.mkdirSync(destParent, { recursive: true });
                const result = await clientHttpRequest(url, { method, headers, bodyText, timeoutMs }, (stream, upstream, status, done) => {
                    // http_request refuses to keep a non-2xx body (a 404 HTML page
                    // saved as "report.pdf" is worse than an error).
                    if (body.expect2xx === true && (status < 200 || status >= 300)) {
                        let text = '';
                        stream.setEncoding('utf8');
                        stream.on('data', (chunk) => { if (text.length < 2000) text += chunk; });
                        stream.on('error', () => done(new Error('HTTP ' + status + ' - not saved.')));
                        stream.on('end', () => done(new Error('HTTP ' + status + ' - not saved. ' + text.slice(0, 300))));
                        return;
                    }
                    const total = Number(upstream.headers['content-length']) || 0;
                    out = fs.createWriteStream(dest);
                    let lastEmit = 0;
                    write({ type: 'started', path: saveTo, status, total });
                    stream.on('data', (chunk) => {
                        received += chunk.length;
                        out.write(chunk);
                        const now = Date.now();
                        if (now - lastEmit >= 250) {
                            lastEmit = now;
                            write({ type: 'progress', received, total });
                        }
                    });
                    const fail = (e) => { cleanupPartial(); done(e); };
                    stream.on('error', fail);
                    out.on('error', fail);
                    stream.on('end', () => {
                        out.end(() => done(null, { status, size: received, contentType: upstream.headers['content-type'] || '' }));
                    });
                });
                settled = true;
                const durationMs = Date.now() - startedAt;
                write({ type: 'done', path: saveTo, size: result.size, status: result.status, contentType: result.contentType, durationMs });
                audit({ action: 'fetch', method, url, saveTo, status: result.status, size: result.size, durationMs }, logLine);
                return res.end();
            } catch (e) {
                settled = true;
                cleanupPartial();
                const message = e?.message || String(e);
                write({ type: 'error', message });
                audit({ action: 'fetch', method, url, saveTo, error: message, durationMs: Date.now() - startedAt }, logLine);
                return res.end();
            }
        }

        // ── Glob ──
        if (req.method === 'GET' && p === '/api/glob') {
            const listParam = (name) => {
                const out = [];
                for (const v of q.getAll(name)) {
                    for (const part of String(v).split(',')) if (part.trim()) out.push(part.trim());
                }
                return out;
            };
            const truthy = (name) => q.get(name) === '1' || q.get(name) === 'true' || q.get(name) === 'yes';
            const pattern = q.get('pattern') || '';
            const basePath = q.get('path') || '';
            const opts = {
                dot: truthy('dot'),
                exclude: listParam('exclude'),
                limit: q.get('limit') || undefined,
                // Respect ignore rules by default; the API sends ignore=0 to opt out.
                respectIgnore: q.get('ignore') !== '0',
            };
            const rg = rgBinary();
            if (rg) {
                try {
                    const base = safePath(basePath);
                    if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) {
                        return sendJson(res, 404, { error: 'Directory not found: ' + (basePath || '.') });
                    }
                    const cleaned = String(pattern).trim().replace(/\\/g, '/');
                    if (!cleaned) return sendJson(res, 400, { error: 'Pattern is required.' });
                    return sendJson(res, 200, await rgGlobFiles(rg, base, cleaned, opts));
                } catch (e) {
                    if (e && e.status) return sendJson(res, e.status, { error: e.message });
                    // any other failure -> walker fallback
                }
            }
            return sendJson(res, 200, globFiles(pattern, basePath, opts));
        }

        // ── Grep ──
        if (req.method === 'GET' && p === '/api/grep') {
            const listParam = (name) => {
                const out = [];
                for (const v of q.getAll(name)) {
                    for (const part of String(v).split(',')) if (part.trim()) out.push(part.trim());
                }
                return out;
            };
            const truthy = (name) => q.get(name) === '1' || q.get(name) === 'true' || q.get(name) === 'yes';
            const pattern = q.get('pattern') || '';
            const basePath = q.get('path') || '';
            const opts = {
                maxResults: q.get('maxResults') || undefined,
                maxFileBytes: q.get('maxFileBytes') || undefined,
                literal: truthy('literal'),
                caseSensitive: truthy('caseSensitive'),
                dot: truthy('dot'),
                context: q.get('context') || undefined,
                include: listParam('include'),
                exclude: listParam('exclude'),
                // Respect ignore rules by default; the API sends ignore=0 to opt out.
                respectIgnore: q.get('ignore') !== '0',
            };
            const rg = rgBinary();
            // `context` (before/after lines) is only implemented by the walker.
            if (rg && !opts.context) {
                try {
                    const base = safePath(basePath);
                    if (!fs.existsSync(base)) return sendJson(res, 404, { error: 'Path not found: ' + (basePath || '.') });
                    const cleaned = String(pattern).trim();
                    if (!cleaned) return sendJson(res, 400, { error: 'Pattern is required.' });
                    const isFile = fs.statSync(base).isFile();
                    const hits = await rgGrepFiles(rg, cleaned, {
                        ...opts,
                        cwd: isFile ? path.dirname(base) : base,
                        target: isFile ? path.basename(base) : '.',
                        displayPath: isFile ? String(basePath).replace(/^[\\/]+/, '') : undefined,
                    });
                    return sendJson(res, 200, hits);
                } catch (e) {
                    if (e && e.status) return sendJson(res, e.status, { error: e.message });
                    // any other failure -> walker fallback
                }
            }
            return sendJson(res, 200, grepFiles(pattern, basePath, opts));
        }

        // ── Dev servers: what is LISTENING, and is it responding? ──
        if (p === '/api/dev-servers' && req.method === 'GET') {
            const r = scanDevServers();
            return sendJson(res, r.ok ? 200 : 503, r);
        }
        if (p === '/api/probe' && req.method === 'POST') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            return sendJson(res, 200, await probeUrl(body.url));
        }

        // ── Terminal sessions (shared PTY; agent + panel use the SAME session) ──
        // Scoped to the workspace FOLDER: two chats on the same folder share the
        // pool; a different folder is a different pool. `scope` is the chat's
        // workspace key (e.g. 'remote:<id>:D:/workspace'); '' = the machine root.
        if (p === '/api/terminal/sessions' && req.method === 'GET') {
            if (!terminal) return sendJson(res, 503, { error: 'Terminal is not available.' });
            const scope = q.get('scope');
            return sendJson(res, 200, terminal.listSessions(scope === null ? undefined : scope));
        }
        if (p === '/api/terminal/shells' && req.method === 'GET') {
            if (!terminal) return sendJson(res, 503, { error: 'Terminal is not available.' });
            return sendJson(res, 200, { shells: terminal.listShells() });
        }
        if (p === '/api/terminal/sessions' && req.method === 'POST') {
            if (!terminal) return sendJson(res, 503, { error: 'Terminal is not available.' });
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            let cwd;
            try { cwd = body.cwd ? safePath(body.cwd) : undefined; } catch (e) { return sendJson(res, 400, { error: e.message }); }
            const r = terminal.createSession({
                cwd, cols: body.cols, rows: body.rows, shell: body.shell,
                persist: body.persist !== false,
                scope: body.scope,
                focus: body.focus === true,
            });
            if (r.error) return sendJson(res, 400, { error: r.error });
            return sendJson(res, 200, { id: r.session.id, shell: r.session.shell, cwd: r.session.cwd, pid: r.session.pid, integration: !!r.session.integration });
        }
        {
            const mInput = /^\/api\/terminal\/sessions\/([0-9a-f]+)\/input$/.exec(p);
            if (mInput && req.method === 'POST') {
                if (!terminal) return sendJson(res, 503, { error: 'Terminal is not available.' });
                const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
                const r = terminal.writeInput(mInput[1], String(body.data ?? ''), body.scope);
                return sendJson(res, r.error ? 404 : 200, r);
            }
            const mRun = /^\/api\/terminal\/sessions\/([0-9a-f]+)\/run$/.exec(p);
            if (mRun && req.method === 'POST') {
                if (!terminal) return sendJson(res, 503, { error: 'Terminal is not available.' });
                const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
                const command = String(body.command ?? '');
                if (!command.trim()) return sendJson(res, 400, { error: 'command is required.' });
                const r = await terminal.runInSession(mRun[1], command, body.timeoutMs, body.scope);
                if (body.focus === true && !r.error) terminal.focusSession(mRun[1], body.scope);
                return sendJson(res, r.error ? 404 : 200, r);
            }
            const mFocus = /^\/api\/terminal\/sessions\/([0-9a-f]+)\/focus$/.exec(p);
            if (mFocus && req.method === 'POST') {
                if (!terminal) return sendJson(res, 503, { error: 'Terminal is not available.' });
                const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
                const r = terminal.focusSession(mFocus[1], body.scope);
                return sendJson(res, r.error ? 404 : 200, r);
            }
            const mRelease = /^\/api\/terminal\/sessions\/([0-9a-f]+)\/release$/.exec(p);
            if (mRelease && req.method === 'POST') {
                if (!terminal) return sendJson(res, 503, { error: 'Terminal is not available.' });
                const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
                const r = terminal.releaseSession(mRelease[1], body.scope);
                return sendJson(res, r.error ? 404 : 200, r);
            }
            const mOutput = /^\/api\/terminal\/sessions\/([0-9a-f]+)\/output$/.exec(p);
            if (mOutput && req.method === 'GET') {
                if (!terminal) return sendJson(res, 503, { error: 'Terminal is not available.' });
                const since = parseInt(q.get('since') || '0', 10) || 0;
                const waitMs = parseInt(q.get('waitMs') || '0', 10) || 0;
                const r = await terminal.readOutput(mOutput[1], since, waitMs, q.get('scope') ?? '');
                return sendJson(res, r.error ? 404 : 200, r);
            }
            const mSession = /^\/api\/terminal\/sessions\/([0-9a-f]+)$/.exec(p);
            if (mSession && req.method === 'DELETE') {
                if (!terminal) return sendJson(res, 503, { error: 'Terminal is not available.' });
                const ok = terminal.closeSession(mSession[1], q.get('scope') ?? '');
                return sendJson(res, ok ? 200 : 404, ok ? { ok: true } : terminal.sessionError(mSession[1], q.get('scope') ?? ''));
            }
        }

        // ── Exec (run a shell command in the shared folder) ──
        if (req.method === 'POST' && p === '/api/exec') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            const command = String(body.command || '').trim();
            if (!command) return sendJson(res, 400, { error: 'command is required.' });
            // cwd is resolved inside the shared folder (traversal rejected).
            const cwd = safePath(body.cwd || '');
            if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
                return sendJson(res, 400, { error: 'cwd is not a directory: ' + (body.cwd || '.') });
            }
            const requested = Number(body.timeoutMs);
            const timeoutMs = Number.isFinite(requested) && requested > 0
                ? Math.min(requested, 30 * 60 * 1000)
                : EXEC_TIMEOUT_MS;
            logLine('exec: ' + command.slice(0, 200));
            if (body.stream === true) {
                // Streaming mode: NDJSON frames as the command runs, so the API
                // can show LIVE output instead of a frozen tool chip. The final
                // { type:'exit' } frame carries the exit code + duration.
                const startedAt = Date.now();
                res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
                const isWin = process.platform === 'win32';
                const shell = isWin ? (process.env.ComSpec || 'cmd.exe') : (process.env.SHELL || '/bin/sh');
                const shellArgs = isWin ? ['/d', '/s', '/c', command] : ['-c', command];
                let child;
                try {
                    child = spawn(shell, shellArgs, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], windowsVerbatimArguments: isWin });
                } catch (e) {
                    res.write(JSON.stringify({ type: 'exit', exit: null, error: e.message, durationMs: 0 }) + '\n');
                    return res.end();
                }
                let timedOut = false;
                let settled = false;
                const write = (obj) => { try { res.write(JSON.stringify(obj) + '\n'); } catch { /* gone */ } };
                const killTree = () => {
                    try {
                        if (isWin && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
                        else child.kill('SIGKILL');
                    } catch { /* best effort */ }
                };
                // The run is ADDRESSABLE from the moment it exists: the client can
                // ask to promote it while it is still streaming, and that request
                // arrives on a SECOND connection.
                const runId = 'run_' + (++EXEC_RUN_SEQ) + '_' + Date.now().toString(36);
                const run = {
                    runId, child, command, cwd, startedAt,
                    settled: false, promoted: false, bg: null, timer: null,
                    stdout: '', stderr: '',
                    /** Set below: ends the stream with a `detached` frame. */
                    release: null,
                };
                EXEC_RUNS.set(runId, run);
                reapExecRuns();
                write({ type: 'started', runId, pid: child.pid ?? null, startedAt });
                run.timer = setTimeout(() => { timedOut = true; killTree(); }, timeoutMs);
                // The caller went away (the user pressed Stop, or the API request
                // was cut): kill the tree. OpenCode does the same for a
                // FOREGROUND shell (`jobs.cancel` on interrupt); a command meant
                // to survive uses /api/exec/background and never reaches here.
                // A PROMOTED run is the exception: it now belongs to the
                // background registry, so closing this stream is expected.
                res.on('close', () => { if (!settled && !run.promoted) killTree(); });
                const forward = (stream, d) => {
                    const text = d.toString();
                    if (stream === 'stdout') run.stdout = appendBounded(run.stdout, text);
                    else run.stderr = appendBounded(run.stderr, text);
                    if (run.bg) {
                        if (stream === 'stdout') run.bg.stdout = appendBounded(run.bg.stdout, text);
                        else run.bg.stderr = appendBounded(run.bg.stderr, text);
                        run.bg.lastOutputAt = Date.now();
                    }
                    write({ stream, data: text });
                };
                child.stdout?.on('data', (d) => forward('stdout', d));
                child.stderr?.on('data', (d) => forward('stderr', d));
                const finish = (code, error) => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(run.timer);
                    run.settled = true;
                    run.endedAt = Date.now();
                    write({ type: 'exit', exit: code, timedOut, durationMs: Date.now() - startedAt, ...(error ? { error } : {}) });
                    try { res.end(); } catch { /* gone */ }
                };
                // Called by /api/exec/promote once the child is tracked as a
                // background process: the command lives on, this stream is done.
                run.release = (bg) => {
                    if (settled) return;
                    settled = true;
                    run.settled = true;
                    run.endedAt = Date.now();
                    if (run.timer) { clearTimeout(run.timer); run.timer = null; }
                    write({ type: 'detached', id: bg.id, pid: bg.pid, durationMs: Date.now() - startedAt });
                    try { res.end(); } catch { /* gone */ }
                };
                child.on('error', (err) => finish(null, err.message));
                child.on('close', (code) => finish(code));
                audit({ action: 'exec', command, cwd: body.cwd || '', stream: true, peer: req.socket?.remoteAddress || '' }, logLine);
                return;
            }
            // The caller went away (the user pressed Stop, or the request was
            // cut) -> kill the tree, the same cancel-on-interrupt OpenCode does
            // for a foreground shell. `done` keeps the normal end from looking
            // like a disconnect.
            let kill = null;
            let done = false;
            res.on('close', () => { if (!done && kill) kill(); });
            const result = await runCommand(command, cwd, timeoutMs, (fn) => { kill = fn; });
            done = true;
            audit({
                action: 'exec',
                command,
                cwd: body.cwd || '',
                exit: result.exit,
                timedOut: result.timedOut,
                durationMs: result.durationMs,
                peer: req.socket?.remoteAddress || '',
            }, logLine);
            return sendJson(res, 200, result);
        }

        // --- Exec: promote a STREAMING run to the background ---
        // "This is taking longer than the tool allows - keep it running." The
        // child already exists (it is the one the open stream is running), so
        // this ADOPTS it: starting a second copy would run the command twice.
        if (req.method === 'POST' && p === '/api/exec/promote') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            const runId = String(body.runId || '').trim();
            if (!runId) return sendJson(res, 400, { error: 'runId is required.' });
            const run = EXEC_RUNS.get(runId);
            if (!run) return sendJson(res, 404, { error: 'Unknown run: ' + runId });
            // Already promoted: answer with the SAME id. The stream is closed by
            // now (so `settled` is true), but the process is alive - "already
            // finished" would be a lie and would make a retry look like a
            // failure when nothing is wrong.
            if (run.promoted && run.bg) {
                return sendJson(res, 200, {
                    id: run.bg.id,
                    pid: run.bg.pid,
                    command: run.command,
                    cwd: run.cwd,
                    startedAt: run.startedAt,
                });
            }
            if (run.settled) return sendJson(res, 409, { error: 'The command already finished.' });
            if (!run.promoted) {
                const adopted = adoptExecRun(run);
                if (adopted.error) return sendJson(res, 409, { error: adopted.error });
                logLine('exec/promote: ' + run.command.slice(0, 200) + ' -> ' + adopted.entry.id);
                if (typeof run.release === 'function') run.release(adopted.entry);
                return sendJson(res, 200, {
                    id: adopted.entry.id,
                    pid: adopted.entry.pid,
                    command: run.command,
                    cwd: run.cwd,
                    startedAt: run.startedAt,
                });
            }
            return sendJson(res, 409, { error: 'The command already finished.' });
        }

        // ── Exec: background (detached, tracked) ──
        // A dev server / watcher must outlive the request. See runBackground()
        // for why `start /b ... &` inside /api/exec is a trap.
        if (req.method === 'POST' && p === '/api/exec/background') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            const command = String(body.command || '').trim();
            if (!command) return sendJson(res, 400, { error: 'command is required.' });
            const cwd = safePath(body.cwd || '');
            if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
                return sendJson(res, 400, { error: 'cwd is not a directory: ' + (body.cwd || '.') });
            }
            logLine('exec/background: ' + command.slice(0, 200));
            const started = runBackground(command, cwd);
            audit({
                action: 'exec-background',
                command,
                cwd: body.cwd || '',
                id: started.id || '',
                pid: started.pid || null,
                error: started.error || '',
                peer: req.socket?.remoteAddress || '',
            }, logLine);
            if (started.error) return sendJson(res, 400, { error: started.error });
            return sendJson(res, 200, started);
        }

        // ── Exec: list tracked background processes ──
        if (req.method === 'GET' && p === '/api/exec/processes') {
            return sendJson(res, 200, { processes: listBackgroundProcesses() });
        }

        // ── WebSocket ticket ──
        // Authenticated (Bearer header, never a query string): the caller gets
        // an opaque, single-use, 30s ticket for a specific socket path so the
        // bearer token never has to appear in a WebSocket URL. See the
        // WS_TICKET_TTL_MS comment for why that matters.
        if (req.method === 'POST' && p === '/api/ws-ticket') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            const target = String(body.path || '').trim();
            if (!WS_TICKET_PATHS.has(target)) {
                return sendJson(res, 400, { error: 'path must be one of: ' + Array.from(WS_TICKET_PATHS).join(', ') });
            }
            const key = String(body.key || '').trim();
            if (target === '/api/browser/ws' && !key) {
                return sendJson(res, 400, { error: 'key is required for ' + target });
            }
            const ticket = issueWsTicket(target, key);
            audit({
                action: 'ws-ticket',
                path: target,
                key: key ? 'yes' : '',
                peer: req.socket?.remoteAddress || '',
            }, logLine);
            return sendJson(res, 200, { ticket, expiresInMs: WS_TICKET_TTL_MS });
        }

        // ── Exec: stop a tracked background process ──
        if (req.method === 'POST' && p === '/api/exec/kill') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            const result = await killBackgroundProcess(body.id ?? body.pid);
            audit({
                action: 'exec-kill',
                id: String(body.id ?? body.pid ?? ''),
                killed: result.killed === true,
                error: result.error || '',
                peer: req.socket?.remoteAddress || '',
            }, logLine);
            if (result.error) return sendJson(res, 400, result);
            return sendJson(res, 200, result);
        }

        // ── LSP (read-only code intelligence on THIS machine) ──
        // The API's own LSP tool runs against a path on the API host, which is
        // meaningless for a remote workspace. The EXE answers instead, using
        // the `typescript` resolved from the shared folder's own node_modules.
        // ── OfficeCLI (granular office_* tools, run on THIS machine) ──
        if (req.method === 'POST' && p === '/api/office') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            const args = Array.isArray(body.args) ? body.args.map((a) => String(a)) : [];
            if (!args.length) return sendJson(res, 400, { error: 'args is required.' });
            if (!lazy.ensureBundled('officecli')) {
                return sendJson(res, 503, { error: 'The bundled OfficeCLI could not be unpacked. Restart VCORE Workspace and try again.' });
            }
            const bin = officeCliBinary();
            if (!bin) return sendJson(res, 501, { error: 'officecli is not bundled in this build.' });
            let cwd;
            try { cwd = safePath(body.cwd || ''); } catch { cwd = STATE.folder || (allowedRoots()[0] || ''); }
            audit({
                action: 'office',
                officeAction: args[0] || '',
                peer: req.socket?.remoteAddress || '',
            }, logLine);
            const r = await runBinary(bin, args, cwd, Number(body.timeoutMs) || 120000);
            if (r.error) return sendJson(res, 500, { error: r.error });
            if (body.base64 === true) {
                return sendJson(res, 200, { ok: r.exit === 0, exit: r.exit, timedOut: r.timedOut, base64: r.stdoutBase64, stderr: r.stderr });
            }
            return sendJson(res, 200, { ok: r.exit === 0, exit: r.exit, timedOut: r.timedOut, stdout: r.stdout, stderr: r.stderr });
        }

        // --- File conversion (file_conversion on THIS machine) ---
        //
        // The API decides the LANE, and a remote workspace always converts HERE:
        // the files are already on this disk, nothing is uploaded, and a missing
        // runtime is reported for THIS machine - the one the user can install.
        //
        // The worker is a separate process (`convert/convert.js`, built by
        // scripts/build/build-convert-worker.js) so a 500 MB conversion cannot take the
        // agent down, and native modules live outside the asar.
        if (req.method === 'GET' && p === '/api/convert/capabilities') {
            const started = Date.now();
            const r = await runConvertWorker({ mode: 'capabilities' }, 60000);
            if (r.error) return sendJson(res, r.missing ? 501 : 500, { ok: false, error: r.error, code: r.missing ? 'WORKER_MISSING' : undefined });
            return sendJson(res, 200, { ...r.data, ms: Date.now() - started });
        }

        if (req.method === 'POST' && p === '/api/convert') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            let input;
            let output;
            try {
                if (!body.path) throw new Error('path is required.');
                input = safePath(body.path);
            } catch (e) {
                return sendJson(res, 400, { ok: false, error: e.message });
            }
            try {
                if (!body.out) throw new Error('out is required (absolute or workspace-relative).');
                output = safePath(body.out);
            } catch (e) {
                return sendJson(res, 400, { ok: false, error: e.message });
            }
            if (!body.from || !body.to) return sendJson(res, 400, { ok: false, error: 'from and to are required.' });

            const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 300000, 1000), 30 * 60 * 1000);
            audit({ action: 'convert', convertFrom: String(body.from), convertTo: String(body.to), peer: req.socket?.remoteAddress || '' }, logLine);
            const started = Date.now();
            const r = await runConvertWorker({
                in: input,
                out: output,
                from: String(body.from),
                to: String(body.to),
                options: body.options && typeof body.options === 'object' ? body.options : {},
            }, timeoutMs);
            if (r.error) return sendJson(res, r.missing ? 501 : 500, { ok: false, error: r.error, code: r.missing ? 'WORKER_MISSING' : undefined });
            if (r.timedOut) return sendJson(res, 504, { ok: false, error: `conversion timed out after ${timeoutMs} ms` });
            if (!r.data) return sendJson(res, 500, { ok: false, error: 'the conversion worker returned no JSON', stderr: r.stderr.slice(-500) });
            return sendJson(res, 200, { ...r.data, via: 'client', ms: Date.now() - started });
        }

        // ── Motion render (motion_render on THIS machine) ──
        //
        // The API preprocesses the composition (validates data-*, extracts the
        // audio tags, inlines GSAP/Three) and sends the capture-ready HTML
        // here. This side owns the expensive half - Chromium and ffmpeg - so a
        // REMOTE workspace renders on the machine that owns the files instead
        // of on the server. Assets are never uploaded: the HTML is written to a
        // temp dir with a <base href> pointing at the composition folder.
        if (req.method === 'POST' && p === '/api/motion/render') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            if (typeof body?.html !== 'string' || !body.html.trim()) {
                return sendJson(res, 400, { error: 'html is required (the capture-ready composition).' });
            }
            if (body.html.length > 16 * 1024 * 1024) {
                return sendJson(res, 400, { error: 'Composition HTML is too large (limit 16 MB).' });
            }
            if (typeof body?.path !== 'string' || !body.path.trim()) {
                return sendJson(res, 400, { error: 'path is required (the composition path, for the asset base URL).' });
            }
            let absPath;
            try {
                absPath = safePath(body.path);
            } catch (e) {
                return sendJson(res, 400, { error: e.message });
            }
            const duration = Number(body.duration);
            const fps = Number(body.fps);
            const width = Number(body.width);
            const height = Number(body.height);
            if (!(duration > 0) || !(fps > 0) || !(width > 0) || !(height > 0)) {
                return sendJson(res, 400, { error: 'duration, fps, width and height must all be positive numbers.' });
            }
            // Encoder effort from the API. Absent or unknown means "this build's
            // historical default" (CRF 18), so a caller that predates the option
            // keeps byte-identical output.
            const quality = body.quality === 'draft' || body.quality === 'high' || body.quality === 'standard'
                ? body.quality
                : undefined;
            const formats = (Array.isArray(body.formats) ? body.formats : ['mp4'])
                .map((f) => String(f).toLowerCase())
                .filter((f) => f === 'mp4' || f === 'webm');
            // A still pass encodes nothing, so it does not need a container.
            if (!formats.length && !(Array.isArray(body.stills) && body.stills.length)) {
                return sendJson(res, 400, { error: 'formats must contain mp4 and/or webm.' });
            }
            const outDir = String(body.outDir || '.vcore/generated');
            const outName = String(body.outName || 'motion')
                .replace(/[^a-zA-Z0-9._-]+/g, '-')
                .replace(/^-+|-+$/g, '') || 'motion';

            // PRE-RENDER STILLS: the caller asks for times, this machine
            // captures them and stops. `stillsDir` is jailed HERE (a 400 beats
            // a 500 discovered after the browser is up).
            const stills = Array.isArray(body.stills)
                ? body.stills.map((value) => Number(value)).filter((value) => Number.isFinite(value) && value >= 0).slice(0, 24)
                : [];
            let stillsDir = null;
            if (stills.length) {
                stillsDir = String(body.stillsDir || '').trim()
                    || (outDir.replace(/\/+$/, '') + '/' + outName + '-stills');
                try {
                    safePath(stillsDir);
                } catch (e) {
                    return sendJson(res, 400, { error: e.message });
                }
            }

            // Streaming mode (the API's progress bar): NDJSON frames, one
            // `progress` per captured frame, then `done` or `error`. A client
            // that does not ask for it gets the original single JSON body, so
            // an older API keeps working unchanged.
            const wantsStream = body.stream === true;
            let streaming = false;
            const emit = (frame) => {
                if (!streaming) {
                    res.writeHead(200, {
                        'Content-Type': 'application/x-ndjson',
                        'Cache-Control': 'no-store',
                    });
                    streaming = true;
                }
                try { res.write(JSON.stringify(frame) + '\n'); } catch { /* client vanished */ }
            };

            try {
                const started = Date.now();
                const result = await renderMotion({
                    html: body.html,
                    absPath,
                    duration,
                    fps,
                    width: Math.round(width),
                    height: Math.round(height),
                    background: String(body.background || '#000000'),
                    audio: Array.isArray(body.audio) ? body.audio : [],
                    formats,
                    stills,
                    ...(stillsDir ? { stillsDir } : {}),
                    posterAt: Number.isFinite(Number(body.posterAt)) ? Number(body.posterAt) : undefined,
                    quality,
                    // Hardware encode is ON unless the caller explicitly says
                    // no; the probe on this machine picks NVENC/AMF/QSV or
                    // falls back to libx264.
                    gpu: body.gpu !== false,
                    outDir,
                    outName,
                }, {
                    safePath,
                    log: logLine,
                    onProgress: wantsStream
                        ? (progress) => emit({ type: 'progress', ...progress })
                        : undefined,
                });
                logLine(`motion_render ${outName}: ${result.frames} frame(s) in ${Math.round((Date.now() - started) / 1000)}s`);
                if (wantsStream) {
                    emit({ type: 'done', result });
                    res.end();
                    return;
                }
                return sendJson(res, 200, { ok: true, ...result });
            } catch (e) {
                const error = (e && e.message) || String(e);
                if (wantsStream) {
                    emit({ type: 'error', error });
                    res.end();
                    return;
                }
                return sendJson(res, 500, { error });
            }
        }

        // --- Media operations on THIS machine (agent lane: motion_media) ---
        //
        // The API decides WHAT to do (action, ranges, output names); this side
        // runs ffmpeg/Playwright next to the files, so a 200 MB clip is never
        // pulled to the server and pushed back. Every filesystem input goes
        // through safePath, and `outDirRel` is echoed back so the tool can
        // report the same workspace-relative path the local lane would.
        if (req.method === 'POST' && p === '/api/media') {
            if (!media) return sendJson(res, 501, { error: 'Media operations are not available in this build.' });
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            const action = String(body.action || '').trim();
            const outDirRel = String(body.outDirRel || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
            const outName = String(body.outName || 'media')
                .replace(/[^a-zA-Z0-9._-]+/g, '-')
                .replace(/^-+|-+$/g, '') || 'media';
            let outDir = '';
            try {
                if (body.outDir) outDir = safePath(String(body.outDir));
            } catch (e) {
                return sendJson(res, 400, { error: e.message });
            }
            const withFile = () => {
                if (!body.path) {
                    sendJson(res, 400, { error: 'path is required.' });
                    return null;
                }
                try {
                    return safePath(String(body.path));
                } catch (e) {
                    sendJson(res, 400, { error: e.message });
                    return null;
                }
            };
            const startedAt = Date.now();
            try {
                if (action === 'probe') {
                    const file = withFile();
                    if (!file) return undefined;
                    const info = await media.probeMedia(file);
                    logLine('media probe: ' + body.path);
                    return sendJson(res, 200, { ok: true, ...info });
                }
                if (action === 'extract') {
                    const file = withFile();
                    if (!file) return undefined;
                    const result = await media.extractMedia({
                        file,
                        outDir,
                        outDirRel,
                        times: body.times,
                        every: body.every,
                        count: body.count,
                        start: body.start,
                        chroma: body.chroma,
                        quality: body.quality,
                    });
                    logLine('media extract: ' + body.path + ' -> ' + result.frames.length + ' frame(s)');
                    return sendJson(res, 200, { ok: true, ...result });
                }
                if (action === 'optimize') {
                    const file = withFile();
                    if (!file) return undefined;
                    const result = await media.optimizeMedia({
                        file,
                        outDir,
                        outDirRel,
                        outName,
                        format: body.format,
                        width: body.width,
                        fps: body.fps,
                        start: body.start,
                        duration: body.duration,
                        quality: body.quality,
                        loop: body.loop,
                        alpha: body.alpha,
                    });
                    logLine('media optimize: ' + body.path + ' -> ' + result.path);
                    return sendJson(res, 200, { ok: true, ...result });
                }
                if (action === 'concat') {
                    const list = Array.isArray(body.paths) ? body.paths : [];
                    if (list.length < 2) return sendJson(res, 400, { error: 'paths needs at least two clips.' });
                    const files = [];
                    for (const rel of list) {
                        try {
                            files.push(safePath(String(rel)));
                        } catch (e) {
                            return sendJson(res, 400, { error: e.message });
                        }
                    }
                    const result = await media.concatMedia({
                        files,
                        outDir,
                        outDirRel,
                        outName,
                        width: body.width,
                        height: body.height,
                        fps: body.fps,
                        crf: body.crf,
                    });
                    logLine('media concat: ' + files.length + ' clip(s) -> ' + result.path
                        + ' in ' + Math.round((Date.now() - startedAt) / 1000) + 's');
                    return sendJson(res, 200, { ok: true, ...result });
                }
                if (action === 'scroll_capture') {
                    const result = await media.scrollCapture({
                        url: body.url,
                        path: body.path,
                        width: body.width,
                        height: body.height,
                        step: body.step,
                        settleMs: body.settleMs,
                        selector: body.selector,
                        fps: body.fps,
                        video: body.video,
                        keepFrames: body.keepFrames,
                        maxFrames: body.maxFrames,
                        outDir,
                        outDirRel,
                        outName,
                    }, { safePath });
                    logLine('media scroll: ' + (body.url || body.path) + ' -> '
                        + result.framesWritten + ' frame(s) in ' + Math.round((Date.now() - startedAt) / 1000) + 's');
                    return sendJson(res, 200, { ok: true, ...result });
                }
                return sendJson(res, 400, { error: 'Unknown media action: ' + (action || '(none)') });
            } catch (e) {
                logLine('media ' + action + ' failed: ' + (e && e.message ? e.message : e));
                return sendJson(res, 500, { error: (e && e.message) || String(e) });
            }
        }

        // --- HyperFrames CLI on THIS machine (agent lane: motion_cli) ---
        //
        // The CLI reads the composition folder, and that folder is here. `install`
        // is the one-time per-version cache install (the machine's own npm and
        // internet); every other call forwards argv verbatim to it.
        if (req.method === 'POST' && p === '/api/cli') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            if (body.install === true) {
                const result = await cli.installCli({ version: body.version });
                logLine('cli install ' + String(body.version || '') + ': ' + (result.ok ? 'ok' : 'failed'));
                // A failed install is a RESULT, not a transport error: the caller
                // needs the npm output to say anything useful about it.
                return sendJson(res, 200, result);
            }
            const command = String(body.command || '').trim();
            if (!command) return sendJson(res, 400, { error: 'command is required.' });
            let cwd = STATE.folder || undefined;
            if (body.path) {
                try {
                    cwd = safePath(String(body.path));
                } catch (e) {
                    return sendJson(res, 400, { error: e.message });
                }
            }
            const result = await cli.runCli({
                command,
                args: body.args,
                cwd,
                timeoutSec: body.timeoutSec,
                version: body.version,
            });
            logLine('cli ' + command + ': exit ' + String(result.code)
                + (result.timedOut ? ' (timed out)' : ''));
            if (result.code === 'CLI_NOT_INSTALLED' || result.code === 'CLI_SPAWN_FAILED') {
                return sendJson(res, 501, result);
            }
            return sendJson(res, 200, result);
        }

        if (req.method === 'POST' && p === '/api/lsp') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
            const operation = String(body.operation || '').trim();
            if (!operation) return sendJson(res, 400, { error: 'operation is required.' });
            let absFile;
            try {
                absFile = safePath(body.path || '');
            } catch (e) {
                return sendJson(res, e.status || 400, { error: e.message });
            }
            try {
                const result = await runLsp(STATE.folder, absFile, operation, {
                    line: body.line,
                    character: body.character,
                });
                audit({
                    action: 'lsp',
                    operation,
                    path: body.path || '',
                    result: 'ok',
                    peer: req.socket?.remoteAddress || '',
                }, logLine);
                return sendJson(res, 200, result);
            } catch (e) {
                audit({
                    action: 'lsp',
                    operation,
                    path: body.path || '',
                    result: 'error',
                    error: e.message,
                    peer: req.socket?.remoteAddress || '',
                }, logLine);
                return sendJson(res, e.status || 500, { error: e.message });
            }
        }

        // ── Audit log (read-only view for the control panel) ──
        // `since` lets the VCORE server pull incrementally: it passes the
        // timestamp of the last entry it stored and gets only what is newer.
        if (req.method === 'GET' && p === '/api/audit') {
            const limit = Math.min(Math.max(parseInt(q.get('limit') || '200', 10) || 200, 1), 2000);
            const since = q.get('since') || '';
            return sendJson(res, 200, {
                path: logPathFor(),
                entries: readAudit({ limit, since }),
            });
        }

        // ── Browser (Playwright + Chromium on THIS machine) ──
        // The API's own Playwright browser runs on the API host, which cannot
        // reach an app the user is building locally (a dev server on
        // localhost, an intranet page). The EXE drives the browser instead and
        // streams CDP screencast frames over /api/browser/ws.
        if (p.startsWith('/api/browser/')) {
            if (!browser) {
                return sendJson(res, 501, { error: 'Browser is not available in this build.' });
            }
            const action = p.slice('/api/browser/'.length);
            const body = req.method === 'POST'
                ? JSON.parse((await readBody(req)).toString('utf8') || '{}')
                : {};
            const key = String(body.key || q.get('key') || '').trim();
            if (!key) return sendJson(res, 400, { error: 'key is required.' });
            const peer = req.socket?.remoteAddress || '';
            try {
                if (action === 'workspace-upload') {
                    const root = fs.realpathSync(safePath(body.cwd));
                    const rel = String(body.path || '');
                    if (!rel || path.isAbsolute(rel) || rel.includes(':'))
                        return sendJson(res, 400, { error: 'Select a workspace file.' });
                    const file = fs.realpathSync(safePath(path.resolve(root, rel)));
                    if (!isUnder(file, root) || !fs.statSync(file).isFile())
                        return sendJson(res, 400, { error: 'Select a workspace file.' });
                    const step = { action: 'upload', selector: body.selector, ref: body.ref, files: [file] };
                    return sendJson(res, 200, await browser.run(key, [step], { profile: body.profile }));
                }
                if (action === 'run') {
                    const result = await browser.run(key, body.steps, {
                        timeout: body.timeout,
                        storageState: body.storageState,
                        mode: body.mode,
                        profile: body.profile,
                        downloadsDir: body.downloadsDir,
                    });
                    audit({
                        action: 'browser',
                        event: 'run',
                        key,
                        steps: Array.isArray(body.steps) ? body.steps.length : 0,
                        result: result.ok ? 'ok' : 'error',
                        peer,
                    }, logLine);
                    return sendJson(res, 200, result);
                }
                if (action === 'open') {
                    const result = await browser.open(key, {
                        storageState: body.storageState,
                        preset: body.preset,
                        fps: body.fps,
                        mode: body.mode,
                        url: body.url,
                        tabs: body.tabs,
                        activeUrl: body.activeUrl,
                        profile: body.profile,
                        profiles: body.profiles,
                        activeProfile: body.activeProfile,
                        actor: body.actor,
                        downloadsDir: body.downloadsDir,
                    });
                    audit({ action: 'browser', event: 'open', key, peer }, logLine);
                    return sendJson(res, 200, result);
                }
                if (action === 'close') {
                    const result = await browser.close(key, { captureState: body.captureState === true, profile: body.profile });
                    audit({ action: 'browser', event: 'close', key, peer }, logLine);
                    return sendJson(res, 200, result);
                }
                if (action === 'clear') {
                    // `url` reopens the same page after the wipe (cookies/storage/
                    // profile cleared, the page kept) - parity with the local
                    // driver, whose open() restores settingsJson.browserState.url.
                    const result = await browser.clearAll(key, { url: body.url, profile: body.profile });
                    audit({ action: 'browser', event: 'clear', key, peer }, logLine);
                    return sendJson(res, 200, result);
                }
                if (action === 'state') {
                    return sendJson(res, 200, { state: browser.stateOf(key) });
                }
                if (action === 'screenshot') {
                    const b64 = await browser.screenshot(key, { viewportOnly: q.get('full') !== '1', profile: q.get('profile') || '' });
                    return sendJson(res, 200, { dataUrl: b64 ? `data:image/jpeg;base64,${b64}` : null });
                }
                // Files downloaded in this key's sessions (agent-driven AND
                // manual panel clicks - both land in the session downloads
                // dir). The API moves new ones into the chat workspace.
                if (action === 'downloads') {
                    return sendJson(res, 200, { downloads: browser.downloads(key) });
                }
                // Chrome-style download panel: progress list (downloading /
                // completed / failed) for this thread's sessions.
                if (action === 'download-list') {
                    return sendJson(res, 200, { downloads: browser.downloadList(key) });
                }
                if (action === 'download-cancel') {
                    const out = browser.cancelDownload(key, String(body.id || ''));
                    return sendJson(res, out.ok ? 200 : 400, out);
                }
                if (action === 'download-keep') {
                    const kept = browser.keepDownload(key, String(body.profile || ''), String(body.name || ''), String(body.dest || ''));
                    audit({ action: 'browser', event: 'download-keep', key, name: kept.name, peer }, logLine);
                    return sendJson(res, 200, kept);
                }
                // Panel interactions: goto / nav / resize / click / dblclick /
                // type / key / scroll / hover.
                const result = await browser.interact(key, action, body);
                return sendJson(res, result.ok ? 200 : 400, result);
            } catch (e) {
                audit({
                    action: 'browser',
                    event: action,
                    key,
                    result: 'error',
                    error: e.message,
                    peer,
                }, logLine);
                return sendJson(res, e.status || 500, { error: e.message });
            }
        }

        // ── Git (operates on the user's REAL repo in the shared folder) ──
        if (p.startsWith('/api/git/')) {
            const action = p.slice('/api/git/'.length);
            const body = req.method === 'POST'
                ? JSON.parse((await readBody(req)).toString('utf8') || '{}')
                : {};
            // Every git call runs in the shared folder (or a subfolder of it).
            const cwd = safePath(body.cwd || q.get('cwd') || '');
            if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
                return sendJson(res, 400, { error: 'cwd is not a directory: ' + (body.cwd || q.get('cwd') || '.') });
            }
            const paths = Array.isArray(body.paths) ? body.paths.map((x) => String(x)) : [];

            // ── Repository binding: opt-in, one repo at a time ─────────────
            //
            // The repository config IS the binding (credential.helper /
            // core.sshCommand, written by git-binding.js), so a read answers
            // from git itself and a write changes what every later git command -
            // from any shell on this machine - will do. Nothing about it is
            // stored elsewhere.
            if (req.method === 'GET' && action === 'binding') {
                try {
                    const state = await repoBinding().read(cwd);
                    const grant = CREDENTIAL_GRANTS.get(cwd);
                    const live = !!grant && (!grant.expiresAt || Date.now() <= grant.expiresAt);
                    return sendJson(res, 200, {
                        ...state,
                        credentialLoaded: live,
                        credentialExpiresAt: live && grant.expiresAt ? new Date(grant.expiresAt).toISOString() : null,
                        helperAvailable: !!credentialHelper,
                        helperError: credentialHelperError,
                    });
                } catch (err) {
                    return sendJson(res, 400, { error: err && err.message ? err.message : String(err) });
                }
            }
            if (req.method === 'POST' && action === 'binding') {
                const transport = String(body.transport || 'system');
                try {
                    const state = await repoBinding().apply(cwd, { transport, sshKeyPath: body.sshKeyPath });
                    if (transport !== 'https-token') CREDENTIAL_GRANTS.delete(cwd);
                    return sendJson(res, 200, {
                        ok: true,
                        ...state,
                        credentialLoaded: CREDENTIAL_GRANTS.has(cwd),
                        helperAvailable: !!credentialHelper,
                    });
                } catch (err) {
                    return sendJson(res, 400, { error: err && err.message ? err.message : String(err) });
                }
            }
            // The credential grant itself. The body carries a token, so nothing
            // about it is logged: the audit entry above records the ACTION only,
            // and the answer records the mode.
            if (req.method === 'POST' && (action === 'credential-grant' || action === 'credential-clear')) {
                if (action === 'credential-clear' || !body.username || !body.password) {
                    CREDENTIAL_GRANTS.delete(cwd);
                    return sendJson(res, 200, { ok: true, cleared: true });
                }
                const expiresAt = Number(body.expiresAt) > 0 ? Number(body.expiresAt) : Date.now() + CREDENTIAL_GRANT_TTL_MS;
                CREDENTIAL_GRANTS.set(cwd, {
                    host: String(body.host || '').toLowerCase(),
                    path: String(body.path || '').replace(/^\/+/, '').replace(/\.git$/i, ''),
                    username: String(body.username),
                    password: String(body.password),
                    expiresAt,
                });
                return sendJson(res, 200, { ok: true, expiresAt });
            }

            // Record the git action. NEVER the body: push/pull carry a PAT in
            // it, and the audit log must not become a credential store.
            audit({
                action: 'git',
                gitAction: action,
                method: req.method,
                cwd: body.cwd || q.get('cwd') || '',
                paths: paths.length ? paths : undefined,
                peer: req.socket?.remoteAddress || '',
            }, logLine);

            // ── Read-only ──
            if (req.method === 'GET' && action === 'status') {
                const initialized = await gitInitialized(cwd);
                if (!initialized) return sendJson(res, 200, { initialized: false, branch: 'main', branches: [], status: [] });
                // Keep VCORE's own folders out of the user's `git status`.
                await ensureGitExcludes(cwd);
                const [branchRes, branchesRes, statusRes, v2Res, remoteBranchesRes] = await Promise.all([
                    runGit(['branch', '--show-current'], cwd),
                    runGit(['branch', '--format=%(refname:short)'], cwd),
                    runGit(['status', '--porcelain=v1', '-z', '--untracked-files=all'], cwd),
                    // One extra call for the POSITION (OpenChamber's GitStatus
                    // `tracking` / `ahead` / `behind`): v2's header lines carry the
                    // upstream ref and how far the branch has drifted from it. Only
                    // `#` lines are read, so it cannot disturb the v1 entry parsing
                    // below. Without this the panel could not say where the branch
                    // stands - locally or against the remote after a fetch.
                    runGit(['status', '--porcelain=v2', '--branch'], cwd),
                    // And the remote branches, for a picker that can group them.
                    runGit(['branch', '-r', '--format=%(refname:short)'], cwd),
                ]);
                const status = [];
                for (const entry of statusRes.stdout.split('\0')) {
                    if (!entry) continue;
                    const xy = entry.slice(0, 2);
                    let rel = entry.slice(3);
                    if (rel.includes(' -> ')) rel = rel.split(' -> ')[1];
                    status.push({ path: rel, index: xy[0], worktree: xy[1] });
                }
                let tracking = null;
                let ahead = 0;
                let behind = 0;
                for (const line of v2Res.stdout.split('\n')) {
                    if (!line.startsWith('#')) continue;
                    if (line.startsWith('# branch.upstream ')) {
                        tracking = line.slice('# branch.upstream '.length).trim() || null;
                    }
                    const ab = /^# branch\.ab \+(\d+) -(\d+)/.exec(line);
                    if (ab) {
                        ahead = Number(ab[1]);
                        behind = Number(ab[2]);
                    }
                }
                return sendJson(res, 200, {
                    initialized: true,
                    branch: branchRes.stdout.trim() || 'main',
                    branches: branchesRes.stdout.split('\n').map((b) => b.trim()).filter(Boolean),
                    // Remote-tracking branches too: OpenChamber's branch picker
                    // groups Local / Remote, and a branch that only exists on the
                    // remote is exactly what a user wants to switch to.
                    remoteBranches: remoteBranchesRes.stdout.split('\n').map((b) => b.trim()).filter(Boolean),
                    status,
                    tracking,
                    ahead,
                    behind,
                });
            }

            if (req.method === 'GET' && action === 'log') {
                if (!(await gitInitialized(cwd))) return sendJson(res, 200, { commits: [] });
                const limit = Math.min(Math.max(parseInt(q.get('limit') || '50', 10) || 50, 1), 200);
                const branches = (q.get('branches') || '').split(',').map((b) => b.trim()).filter(Boolean);
                const revArgs = branches.length > 0 && !branches.includes('*') && !branches.includes('all')
                    ? branches
                    : ['--all'];
                const res2 = await runGit([
                    'log', '--graph', '--oneline', '--decorate',
                    '--date=short', '--pretty=format:%H%x1f%h%x1f%P%x1f%an%x1f%ad%x1f%D%x1f%s',
                    '-n', String(limit), ...revArgs,
                ], cwd);
                const commits = [];
                for (const line of res2.stdout.split('\n')) {
                    if (!line.trim()) continue;
                    // oxlint-disable-next-line no-control-regex -- \x1f is the git pretty-format field separator.
                    const m = line.match(/^([*|/\\ _-]*?)([0-9a-f]{40})\x1f(.*)$/);
                    if (!m) continue;
                    const [, graph, hash, rest] = m;
                    const [, parentsRaw, author, date, refsRaw, subject] = rest.split('\x1f');
                    commits.push({
                        hash,
                        parents: (parentsRaw || '').split(' ').map((x) => x.trim()).filter((x) => /^[0-9a-f]{40}$/.test(x)),
                        author: author || '',
                        date: date || '',
                        refs: (refsRaw || '').split(',').map((r) => r.trim()).filter(Boolean)
                            // `%D` prints "HEAD -> master" while HEAD sits on a
                            // branch. Split it into the two facts it carries (the
                            // branch name, and that HEAD is here) so the graph can
                            // colour the branch chip AND mark the HEAD row. As one
                            // literal string it did neither, and rendered a
                            // duplicate badge.
                            .flatMap((r) => {
                                const clean = r.replace(/^refs\/heads\//, '').replace(/^refs\/remotes\//, '').replace(/^refs\/tags\//, '').replace(/^tag:\s*/, '');
                                const arrow = clean.match(/^HEAD\s*->\s*(.+)$/);
                                return arrow ? [arrow[1].trim(), 'HEAD'] : [clean];
                            }),
                        subject: subject || '',
                        graph: graph || '',
                    });
                }
                return sendJson(res, 200, { commits });
            }

            if (req.method === 'GET' && action === 'commit-files') {
                if (!(await gitInitialized(cwd))) return sendJson(res, 200, { files: [] });
                const hash = q.get('hash') || '';
                if (!/^[0-9a-fA-F]{4,40}$/.test(hash)) return sendJson(res, 400, { error: 'hash is required.' });
                // The files a COMMIT changed, relative to its parent. NOT the same
                // question as GET /api/git/diff?hash=, which compares the WORKING
                // TREE against a ref - asked that way, the tip commit (HEAD) came
                // back empty on a clean tree, which is why the newest Source
                // Control graph row read "No files". `--root` covers the initial
                // commit (every file an addition) and `-m --first-parent` makes a
                // MERGE report what it introduced instead of printing nothing.
                const res2 = await runGit([
                    'diff-tree', '--no-commit-id', '--name-status', '-r', '--root', '-m', '--first-parent', hash,
                ], cwd);
                const files = [];
                for (const line of res2.stdout.split('\n')) {
                    if (!line.trim()) continue;
                    const parts = line.split('\t');
                    const status = (parts[0] || '').trim();
                    // Renames/copies report "R100\told\tnew" - the NEW path is the
                    // file that exists now.
                    const file = (parts.length > 2 ? parts[parts.length - 1] : parts[1] || '').trim();
                    if (!file || !status) continue;
                    files.push({ file, status: status[0].toUpperCase() });
                }
                return sendJson(res, 200, { files });
            }

            if (req.method === 'GET' && action === 'inspect') {
                const rel = q.get('path') || '';
                const mode = q.get('action');
                if (rel && !isUnder(safePath(path.resolve(cwd, rel)), cwd))
                    return sendJson(res, 400, { error: 'Invalid filename' });
                if (mode !== 'staged' && !(mode === 'blame' && rel))
                    return sendJson(res, 400, { error: 'Invalid inspection' });
                const args = mode === 'staged' ? ['diff', '--no-ext-diff', '--cached'] : ['blame'];
                const result = await runGit([...args, '--', rel || '.'], cwd);
                return sendJson(res, 200, { exitCode: result.code, stdout: result.stdout.slice(0, 32000), stderr: result.stderr });
            }
            if (req.method === 'GET' && action === 'diff') {
                if (!(await gitInitialized(cwd))) return sendJson(res, 200, { diff: '', files: [] });
                const hash = q.get('hash') || '';
                const relPath = q.get('path') || '';
                if (relPath) {
                    const res2 = await runGit(['diff', '--no-ext-diff', hash || 'HEAD', '--', relPath], cwd);
                    return sendJson(res, 200, { diff: res2.stdout });
                }
                const res2 = await runGit(['diff', '--numstat', hash || 'HEAD', '--', '.'], cwd);
                const files = [];
                for (const line of res2.stdout.split('\n')) {
                    if (!line.trim()) continue;
                    const [add, del, file] = line.split('\t');
                    if (!file) continue;
                    const additions = add === '-' ? 0 : parseInt(add, 10) || 0;
                    const deletions = del === '-' ? 0 : parseInt(del, 10) || 0;
                    let status = 'modified';
                    if (add === '-' && del === '-') status = 'binary';
                    else if (deletions > 0 && additions === 0) status = fs.existsSync(path.join(cwd, file)) ? 'modified' : 'deleted';
                    else if (additions > 0 && deletions === 0) {
                        const base = await runGit(['cat-file', '-e', (hash || 'HEAD') + ':' + file], cwd);
                        status = base.code === 0 ? 'modified' : 'added';
                    }
                    files.push({ file, status, additions, deletions });
                }
                return sendJson(res, 200, { files });
            }

            if (req.method === 'GET' && action === 'show') {
                const hash = q.get('hash') || 'HEAD';
                const relPath = q.get('path') || '';
                if (!relPath) return sendJson(res, 400, { error: 'path is required.' });
                const res2 = await runGit(['show', hash + ':' + relPath.replace(/\\/g, '/')], cwd);
                if (res2.code !== 0) return sendJson(res, 404, { error: res2.stderr.trim() || 'Not found in that revision.' });
                return sendJson(res, 200, { content: res2.stdout });
            }

            // ── Write ──
            if (req.method === 'POST' && action === 'init') {
                // Refuse a filesystem / drive root: a `git init` there is nearly
                // always accidental and would put the whole disk under version
                // control. Same rule as OpenChamber's unsupportedRepositoryRootReason.
                const root = path.parse(cwd).root;
                if (root && path.resolve(root) === path.resolve(cwd)) {
                    return sendJson(res, 200, { ok: false, error: 'Refusing to initialize a repository at a filesystem root. Point the workspace at a project folder instead.' });
                }
                const res2 = await runGit(['init'], cwd);
                if (res2.code !== 0) return sendJson(res, 200, { ok: false, error: res2.stderr.trim() || 'git init failed.' });
                await runGit(['config', 'core.autocrlf', 'false'], cwd);
                await runGit(['config', 'core.longpaths', 'true'], cwd);
                await runGit(['config', 'user.name', 'VCORE AI'], cwd);
                await runGit(['config', 'user.email', 'ai@vcore.local'], cwd);
                await ensureGitExcludes(cwd);
                logLine('git init: ' + cwd);
                return sendJson(res, 200, { ok: true });
            }

            if (req.method === 'POST' && action === 'stage') {
                const args = paths.length ? ['add', '--', ...paths] : ['add', '-A', '--', '.'];
                const res2 = await runGit(args, cwd);
                return sendJson(res, 200, res2.code === 0 ? { ok: true } : { ok: false, error: res2.stderr.trim() });
            }

            if (req.method === 'POST' && action === 'unstage') {
                const args = paths.length ? ['reset', 'HEAD', '--', ...paths] : ['reset', 'HEAD', '--', '.'];
                const res2 = await runGit(args, cwd);
                return sendJson(res, 200, res2.code === 0 ? { ok: true } : { ok: false, error: res2.stderr.trim() });
            }

            if (req.method === 'POST' && action === 'discard') {
                if (!paths.length) {
                    // Tracked -> HEAD, untracked -> removed. No -x: ignored
                    // build output must survive a discard-all.
                    const co = await runGit(['checkout', '--', '.'], cwd);
                    const clean = await runGit(['clean', '-f', '-d'], cwd);
                    return sendJson(res, 200, co.code === 0 && clean.code === 0
                        ? { ok: true }
                        : { ok: false, error: (co.stderr || clean.stderr || 'discard failed.').trim() });
                }
                let ok = true;
                const errors = [];
                for (const rel of paths) {
                    const tracked = await runGit(['ls-files', '--error-unmatch', '--', rel], cwd);
                    if (tracked.code === 0) {
                        const co = await runGit(['checkout', '--', rel], cwd);
                        if (co.code !== 0) { ok = false; errors.push(co.stderr.trim()); }
                        continue;
                    }
                    // `checkout` refuses an untracked path; remove it ourselves.
                    const abs = path.resolve(cwd, rel);
                    const inside = path.relative(cwd, abs);
                    if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) {
                        ok = false;
                        errors.push(`refusing to remove ${rel} outside the workspace`);
                        continue;
                    }
                    try {
                        await fs.promises.rm(abs, { recursive: true, force: true });
                    } catch (e) {
                        ok = false;
                        errors.push(String(e && e.message || e));
                    }
                }
                return sendJson(res, 200, ok ? { ok: true } : { ok: false, error: errors.filter(Boolean).join('; ') || 'discard failed.' });
            }

            if (req.method === 'POST' && action === 'snapshot') {
                // Checkpoint snapshot into the EXE's SHADOW repo (never the user's
                // .git): stage everything, write a TREE object, return its hash.
                // The tree lives in the shadow object store, so a hash stays valid
                // for the whole undo/redo window.
                const shadow = await ensureShadowRepo(cwd);
                if (shadow.error) return sendJson(res, 200, { ok: false, error: shadow.error });
                const { gitDir, worktree } = shadow;
                const G = (...a) => runGit(['--git-dir', gitDir, '--work-tree', worktree, ...a], worktree);
                const add = await G('add', '-A', '--', '.');
                if (add.code !== 0) return sendJson(res, 200, { ok: false, error: add.stderr.trim() || 'git add failed.' });
                const tree = await G('write-tree');
                const hash = tree.stdout.trim();
                if (tree.code !== 0 || !hash) return sendJson(res, 200, { ok: false, error: tree.stderr.trim() || 'write-tree failed.' });
                return sendJson(res, 200, { ok: true, hash });
            }

            if (req.method === 'POST' && action === 'restore') {
                // Restore the shared folder to a snapshot tree hash, from the
                // shadow repo. With `paths`, restore only those files (deleting
                // any ABSENT from the tree, so an undo also removes files the run
                // created); without, reset the whole worktree to the tree.
                const hash = String(body.hash || '').trim();
                if (!/^[0-9a-f]{4,40}$/i.test(hash)) return sendJson(res, 400, { error: 'hash is required.' });
                const shadow = await ensureShadowRepo(cwd);
                if (shadow.error) return sendJson(res, 200, { ok: false, error: shadow.error });
                const { gitDir, worktree } = shadow;
                const G = (...a) => runGit(['--git-dir', gitDir, '--work-tree', worktree, ...a], worktree);
                if (paths.length) {
                    for (const rel of paths) {
                        const p = String(rel).replace(/\\/g, '/');
                        const co = await G('checkout', hash, '--', p);
                        if (co.code !== 0) {
                            const ls = await G('ls-tree', hash, '--', p);
                            if (ls.code === 0 && !ls.stdout.trim()) {
                                try { fs.rmSync(path.join(worktree, p), { force: true }); } catch { /* ignore */ }
                            } else {
                                return sendJson(res, 200, { ok: false, error: co.stderr.trim() || 'checkout failed.' });
                            }
                        }
                    }
                    return sendJson(res, 200, { ok: true });
                }
                const rt = await G('read-tree', '--reset', '-u', hash);
                return sendJson(res, 200, rt.code === 0 ? { ok: true } : { ok: false, error: rt.stderr.trim() || 'read-tree failed.' });
            }

            if (req.method === 'GET' && action === 'snapshot-diff') {
                // Diff the CURRENT worktree against a snapshot tree hash, from the
                // shadow repo. Returns `{ diff }` for one path, else `{ files }`
                // with per-file status computed against the REAL worktree.
                const hash = q.get('hash') || '';
                const relPath = q.get('path') || '';
                const shadow = await ensureShadowRepo(cwd);
                if (shadow.error) return sendJson(res, 200, { diff: '', files: [] });
                const { gitDir, worktree } = shadow;
                const G = (...a) => runGit(['--git-dir', gitDir, '--work-tree', worktree, ...a], worktree);
                if (relPath) {
                    const d = await G('diff', '--no-ext-diff', hash, '--', relPath);
                    return sendJson(res, 200, { diff: d.stdout });
                }
                const res2 = await G('diff', '--numstat', hash, '--', '.');
                const files = [];
                for (const line of res2.stdout.split('\n')) {
                    if (!line.trim()) continue;
                    const [add, del, file] = line.split('\t');
                    if (!file) continue;
                    const additions = add === '-' ? 0 : parseInt(add, 10) || 0;
                    const deletions = del === '-' ? 0 : parseInt(del, 10) || 0;
                    let status = 'modified';
                    if (add === '-' && del === '-') status = 'binary';
                    else if (deletions > 0 && additions === 0) status = fs.existsSync(path.join(worktree, file)) ? 'modified' : 'deleted';
                    else if (additions > 0 && deletions === 0) {
                        const base = await G('cat-file', '-e', hash + ':' + file);
                        status = base.code === 0 ? 'modified' : 'added';
                    }
                    files.push({ file, status, additions, deletions });
                }
                return sendJson(res, 200, { files });
            }

            if (req.method === 'GET' && action === 'snapshot-show') {
                // Read ONE file out of a snapshot tree in the SHADOW repo.
                // The plain `show` above runs in the user's own repository,
                // whose object store has never seen a shadow tree hash - the
                // turn-change diff therefore came back empty for every remote
                // workspace. This is the snapshot-side twin of `show`.
                const hash = q.get('hash') || '';
                const relPath = q.get('path') || '';
                if (!/^[0-9a-f]{4,40}$/i.test(hash)) return sendJson(res, 400, { error: 'hash is required.' });
                if (!relPath) return sendJson(res, 400, { error: 'path is required.' });
                const shadow = await ensureShadowRepo(cwd);
                if (shadow.error) return sendJson(res, 200, { error: shadow.error });
                const { gitDir, worktree } = shadow;
                const G = (...a) => runGit(['--git-dir', gitDir, '--work-tree', worktree, ...a], worktree);
                const shown = await G('show', hash + ':' + String(relPath).replace(/\\/g, '/'));
                if (shown.code !== 0) return sendJson(res, 404, { error: shown.stderr.trim() || 'Not found in that snapshot.' });
                return sendJson(res, 200, { content: shown.stdout });
            }

            if (req.method === 'POST' && action === 'commit') {
                const message = String(body.message || '').trim() || 'Update';
                const res2 = await runGit(['commit', '-m', message], cwd);
                if (res2.code !== 0) return sendJson(res, 200, { ok: false, error: res2.stderr.trim() || res2.stdout.trim() || 'Commit failed.' });
                const rev = await runGit(['rev-parse', 'HEAD'], cwd);
                return sendJson(res, 200, { ok: true, hash: rev.stdout.trim() });
            }

            if (req.method === 'POST' && action === 'amend') {
                const message = String(body.message || '').trim();
                const args = message ? ['commit', '--amend', '-m', message] : ['commit', '--amend', '--no-edit'];
                const res2 = await runGit(args, cwd);
                if (res2.code !== 0) return sendJson(res, 200, { ok: false, error: res2.stderr.trim() || 'Amend failed.' });
                const rev = await runGit(['rev-parse', 'HEAD'], cwd);
                return sendJson(res, 200, { ok: true, hash: rev.stdout.trim() });
            }

            if (req.method === 'POST' && action === 'branch') {
                const name = String(body.name || '').trim();
                if (!name) return sendJson(res, 400, { error: 'name is required.' });
                const args = body.create ? ['checkout', '-b', name] : ['checkout', name];
                const res2 = await runGit(args, cwd);
                return sendJson(res, 200, res2.code === 0 ? { ok: true } : { ok: false, error: res2.stderr.trim() || 'Checkout failed.' });
            }

            if (req.method === 'POST' && action === 'merge') {
                const ref = String(body.ref || '').trim();
                if (!ref) return sendJson(res, 400, { error: 'ref is required.' });
                const res2 = await runGit(['merge', '--no-ff', ref], cwd);
                return sendJson(res, 200, res2.code === 0 ? { ok: true } : { ok: false, error: res2.stderr.trim() || 'Merge failed.' });
            }

            if (req.method === 'POST' && action === 'remote') {
                const op = String(body.action || 'get');
                if (op === 'get') {
                    const res2 = await runGit(['remote', 'get-url', 'origin'], cwd);
                    return sendJson(res, 200, { ok: res2.code === 0, url: res2.code === 0 ? res2.stdout.trim() : null });
                }
                if (op === 'add') {
                    const url = String(body.url || '').trim();
                    if (!url) return sendJson(res, 400, { error: 'url is required.' });
                    const res2 = await runGit(['remote', 'add', 'origin', url], cwd);
                    return sendJson(res, 200, res2.code === 0 ? { ok: true } : { ok: false, error: res2.stderr.trim() });
                }
                if (op === 'remove') {
                    const res2 = await runGit(['remote', 'remove', 'origin'], cwd);
                    return sendJson(res, 200, res2.code === 0 ? { ok: true } : { ok: false, error: res2.stderr.trim() });
                }
                if (op === 'set-url') {
                    // Used by the API's withAuthRemote to inject/restore the
                    // token URL for one push/pull. `add` fails when origin
                    // already exists, which is why set-url is its own action.
                    const url = String(body.url || '').trim();
                    if (!url) return sendJson(res, 400, { error: 'url is required.' });
                    const res2 = await runGit(['remote', 'set-url', 'origin', url], cwd);
                    return sendJson(res, 200, res2.code === 0 ? { ok: true } : { ok: false, error: res2.stderr.trim() });
                }
                return sendJson(res, 400, { error: 'Unknown remote action: ' + op });
            }

            if (req.method === 'POST' && (action === 'push' || action === 'pull' || action === 'fetch')) {
                const token = String(body.token || '').trim();
                const urlRes = await runGit(['remote', 'get-url', 'origin'], cwd);
                if (urlRes.code !== 0 || !urlRes.stdout.trim()) {
                    return sendJson(res, 200, { ok: false, error: 'No remote configured.' });
                }
                // The credential travels in the process ENVIRONMENT, never in
                // `.git/config` and never in the remote URL: see gitAuthEnv.
                const env = gitAuthEnv(token, urlRes.stdout.trim());
                // `fetch` prunes: a branch deleted on the remote must stop
                // showing up locally, or the position readout lies about it.
                const args = action === 'fetch' ? ['fetch', '--prune'] : [action];
                const res2 = await runGit(args, cwd, env);
                return sendJson(res, 200, res2.code === 0 ? { ok: true } : { ok: false, error: res2.stderr.trim() || res2.stdout.trim() || (action + ' failed.') });
            }

            // ── Sign in on this machine (the panel's `gh auth login`) ───────
            //
            // Writes the credential where git itself keeps one, so a terminal on
            // this machine can clone/push without VCORE and without a repository
            // binding. The token is NOT logged: the audit entry above records the
            // action, never the body.
            if ((action === 'login' || action === 'logout')) {
                const originUrl = (await runGit(['remote', 'get-url', 'origin'], cwd)).stdout.trim();
                const parsedRemote = originUrl ? gitBinding.parseGitRemote(originUrl) : null;
                const host = String(body.host || (parsedRemote && parsedRemote.host) || 'github.com').toLowerCase();
                try {
                    if (action === 'login' && req.method === 'GET') {
                        return sendJson(res, 200, await machineGitLogin().status(host));
                    }
                    if (action === 'login') {
                        const token = String(body.token || '').trim();
                        if (!token) return sendJson(res, 400, { error: 'A token is required to sign in.' });
                        const result = await machineGitLogin().login({ token, host, username: body.username });
                        return sendJson(res, 200, { ok: true, ...result });
                    }
                    return sendJson(res, 200, { ok: true, ...(await machineGitLogin().logout({ host })) });
                } catch (err) {
                    return sendJson(res, 400, { error: err && err.message ? err.message : String(err) });
                }
            }

            return sendJson(res, 404, { error: 'Unknown git action: ' + action });
        }

        return sendJson(res, 404, { error: 'Not found.' });
    } catch (err) {
        sendError(res, err);
    }
};

// ── Transport (HTTPS by default) ───────────────────────────────────────────
//
// A self-signed cert keeps the terminal/browser WebSocket OFF plaintext HTTP,
// which is what endpoint protection reads as a reverse shell on a LAN IP. The
// VCORE API accepts this leaf on the EXE connection only (its bearer token is
// the real auth); the WS proxies already `tls.connect(..., rejectUnauthorized:
// false)`. Set `{ "tls": false }` / `--no-tls` when an external TLS terminator
// (reverse proxy or SSH tunnel) sits in front - the OpenChamber layout.
let tlsContext = null;
let server = null;
if (STATE.tls) {
    try {
        tlsContext = ensureTlsCert();
        server = https.createServer({ key: tlsContext.key, cert: tlsContext.cert }, requestHandler);
    } catch (e) {
        // `createServer` parses the cert/key through BoringSSL and can still
        // reject a pair that looked fine on disk (bad DER INTEGER, truncated
        // file). Uncaught, that became the Electron "A JavaScript error
        // occurred in the main process" dialog and the app never started. Drop
        // the material so the NEXT launch regenerates it, and serve plain HTTP
        // for this run.
        logLine('tls: could not prepare a certificate (' + (e && e.message) + ') - falling back to HTTP');
        tlsContext = null;
        server = null;
        try {
            const dir = tlsDir();
            for (const f of ['key.pem', 'cert.pem', 'meta.json']) fs.rmSync(path.join(dir, f), { force: true });
        } catch { /* best effort - next launch regenerates anyway */ }
    }
}
if (!server) server = http.createServer(requestHandler);
/** 'https' when TLS is active, else 'http'. Read by logs + /api/info. */
const SCHEME = tlsContext ? 'https' : 'http';

// ── Control panel HTML (single-file UI, no external assets) ────────────────

const CONTROL_PANEL_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>vcore-workspace - AI Cowork Remote</title>
<style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
        margin: 0; padding: 32px 16px;
        background: #0f1115; color: #e6e8eb;
        font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
        line-height: 1.5;
    }
    .wrap { max-width: 720px; margin: 0 auto; }
    h1 { font-size: 20px; margin: 0 0 4px; display: flex; align-items: center; gap: 10px; }
    h1 .dot { width: 10px; height: 10px; border-radius: 50%; background: #4ade80; display: inline-block; }
    p.sub { color: #9aa3ad; margin: 0 0 24px; font-size: 13px; }
    .card {
        background: #161a21; border: 1px solid #262c36;
        border-radius: 12px; padding: 20px; margin-bottom: 16px;
    }
    .card h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .06em; color: #9aa3ad; margin: 0 0 14px; }
    label { display: block; font-size: 12px; color: #9aa3ad; margin: 0 0 6px; }
    .row { display: flex; gap: 10px; align-items: center; }
    input[type=text], input[type=password], input[type=number], textarea {
        width: 100%; background: #0f1115; border: 1px solid #2a313c;
        border-radius: 8px; padding: 9px 12px; color: #e6e8eb; font-size: 13px;
        outline: none; font-family: Consolas, monospace;
    }
    textarea { min-height: 82px; resize: vertical; line-height: 1.45; }
    input:focus, textarea:focus { border-color: #4f8cff; }
    button {
        background: #2a313c; color: #e6e8eb; border: 1px solid #39424f;
        border-radius: 8px; padding: 9px 14px; font-size: 13px; cursor: pointer;
        white-space: nowrap;
    }
    button:hover { background: #333c48; }
    button.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
    button.primary:hover { background: #1d4ed8; }
    button:disabled { opacity: .5; cursor: not-allowed; }
    .stat { display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #1c222b; font-size: 13px; }
    .stat:last-child { border-bottom: 0; }
    .stat .k { color: #9aa3ad; }
    .stat .v { font-family: Consolas, monospace; font-size: 12px; word-break: break-all; text-align: right; max-width: 70%; }
    #msg { display: none; margin-top: 12px; padding: 10px 12px; border-radius: 8px; font-size: 13px; }
    #msg.ok { display: block; background: #10251c; color: #6ee7a0; border: 1px solid #1d4a33; }
    #msg.err { display: block; background: #2a1414; color: #fca5a5; border: 1px solid #5b1e1e; }
    pre.logs {
        background: #0a0c10; border: 1px solid #1c222b; border-radius: 8px;
        padding: 12px; font-size: 11px; color: #8fa3c0; overflow: auto;
        max-height: 180px; margin: 0;
    }
    .hint { font-size: 11px; color: #6b7684; margin-top: 6px; }
    .flex { display: flex; gap: 8px; align-items: center; }
    .grow { flex: 1; min-width: 0; }
    .token-masked { -webkit-text-security: disc; text-security: disc; }
</style>
</head>
<body>
<div class="wrap">
    <h1><span class="dot"></span> vcore-workspace</h1>
    <p class="sub">AI Cowork remote workspace server - exposes folders on this machine over the LAN.</p>

    <div class="card">
        <h2>Access</h2>
        <div class="flex" style="justify-content:space-between;margin-bottom:6px">
            <label for="tokens" style="margin:0">Tokens (one per line)</label>
            <button type="button" id="toggleTokensBtn" style="padding:3px 9px;font-size:11px">Show</button>
        </div>
        <textarea id="tokens" class="token-masked" rows="3" placeholder="rw_...&#10;rw_..." autocomplete="off" spellcheck="false"></textarea>
        <div class="hint">Paste one or more tokens from VCORE &gt; AI Cowork &gt; Remote workspaces, one per line. Any listed token can connect. Saving only works from this PC - a browser on another machine cannot change these settings.</div>
    </div>

    <div class="card">
        <h2>Network</h2>
        <label for="port">Port (restart required)</label>
        <input type="number" id="port" min="1" max="65535" />
        <div class="hint">Listening on 0.0.0.0 - reachable from other machines on the LAN.</div>

        <label for="tls" style="display:flex;align-items:center;gap:8px;margin-top:12px;cursor:pointer">
            <input type="checkbox" id="tls" style="width:auto;margin:0" />
            Serve HTTPS (recommended)
        </label>
        <div class="hint">Self-signed certificate generated on this machine. Keeps antivirus from flagging the remote terminal as a reverse shell (plain HTTP on a LAN IP reads that way). Turn OFF only if an external TLS proxy or SSH tunnel already fronts this server. Restart required.</div>
    </div>

    <button class="primary" id="saveBtn" type="button">Save settings</button>
    <button id="restartBtn" type="button" style="margin-left:8px;display:none">Restart to apply port</button>

    <div id="msg"></div>

    <div class="card" style="margin-top:16px">
        <h2>Status</h2>
        <div class="stat"><span class="k">Running version</span><span class="v" id="st-ver">-</span></div>
        <div class="stat"><span class="k">Allowed roots</span><span class="v" id="st-roots">-</span></div>
        <div class="stat"><span class="k">Files shared</span><span class="v" id="st-files">-</span></div>
        <div class="stat"><span class="k">Total size</span><span class="v" id="st-size">-</span></div>
        <div class="stat"><span class="k">Config file</span><span class="v" id="st-cfg">-</span></div>
    </div>

    <div class="card">
        <h2>Connect from VCORE</h2>
        <p class="hint" style="margin:0 0 8px">Paste one of these into the Base URL of your remote workspace in VCORE (AI Cowork &gt; Remote workspaces). Prefer a hostname or IP below - NOT localhost, unless the VCORE server runs on this same machine.</p>
        <div id="connect-urls"></div>
    </div>

    <div class="card">
        <h2>Logs</h2>
        <pre class="logs" id="logs"></pre>
    </div>
</div>

<script>
(function () {
    'use strict';
    const $ = (id) => document.getElementById(id);
    let token = '';
    let firstRun = false;   // config has no token yet -> settings API is open

    // Auth token: prefer the confirmed one; fall back to the first token typed
    // in the list, so logs/browse work as soon as a token is pasted (before Save).
    function parseTokens() {
        const seen = new Set();
        const out = [];
        String($('tokens').value || '').split(/\\r?\\n|,/).forEach(function (raw) {
            const t = raw.trim();
            if (!t || /\\s/.test(t)) return;
            if (seen.has(t)) return;
            seen.add(t);
            out.push(t);
        });
        return out;
    }

    function authToken() {
        return token || (parseTokens()[0] || '');
    }

    function fmtSize(n) {
        if (n == null) return '-';
        if (n < 1024) return n + ' B';
        if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
        if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
        return (n / 1073741824).toFixed(1) + ' GB';
    }

    function msg(text, ok) {
        const el = $('msg');
        el.textContent = text;
        el.className = ok ? 'ok' : 'err';
    }

    // Clipboard with a legacy fallback: the panel is served over plain HTTP,
    // where navigator.clipboard is unavailable (secure-context only).
    function copyText(text) {
        if (navigator.clipboard && window.isSecureContext) {
            return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return false; });
        }
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(ta);
            return Promise.resolve(ok);
        } catch (e) {
            return Promise.resolve(false);
        }
    }

    function renderConnectUrls(urls) {
        const box = $('connect-urls');
        box.innerHTML = '';
        if (!urls || !urls.length) {
            box.innerHTML = '<div class="hint">No LAN IP detected.</div>';
            return;
        }
        urls.forEach(function (u) {
            const row = document.createElement('div');
            row.className = 'flex';
            row.style.marginBottom = '6px';

            const code = document.createElement('code');
            code.className = 'grow';
            code.style.cssText = 'background:#0a0c10;border:1px solid #1c222b;border-radius:6px;padding:6px 10px;font-size:12px;color:#8fa3c0;user-select:all';
            code.textContent = u;

            const btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = 'Copy';
            btn.style.cursor = 'pointer';
            btn.addEventListener('click', async function () {
                const ok = await copyText(u);
                btn.textContent = ok ? 'Copied!' : 'Failed';
                setTimeout(function () { btn.textContent = 'Copy'; }, 1200);
            });

            row.appendChild(code);
            row.appendChild(btn);
            box.appendChild(row);
        });
    }

    async function req(url, opts) {
        const headers = Object.assign({ 'Content-Type': 'application/json' }, opts && opts.headers);
        const t = authToken();
        if (t) headers['Authorization'] = 'Bearer ' + t;
        const res = await fetch(url, Object.assign({}, opts, { headers }));
        if (!res.ok) {
            let text = 'HTTP ' + res.status;
            try { const j = await res.json(); text = j.error || text; } catch (e) { /* ignore */ }
            throw new Error(text);
        }
        return res.json();
    }

    $('toggleTokensBtn').addEventListener('click', function () {
        const masked = $('tokens').classList.toggle('token-masked');
        $('toggleTokensBtn').textContent = masked ? 'Show' : 'Hide';
    });
    async function loadInfo() {
        try {
            const info = await req('/api/info');
            $('port').value = info.port;
            $('tls').checked = info.tls !== false;
            $('st-ver').textContent = 'v' + info.version;
            $('st-roots').textContent = String(info.allowedRootCount ?? 0);
            $('st-files').textContent = String(info.fileCount);
            $('st-size').textContent = fmtSize(info.sizeBytes);
            $('st-cfg').textContent = info.configPath;
            renderConnectUrls(info.urls);
            firstRun = !info.tokenSet;
            if (firstRun) {
                msg('No token set yet - enter one or more tokens and Save to lock this panel. You must be on the PC running this app.', false);
            } else if (info.tokenCount > 1) {
                msg(info.tokenCount + ' tokens are active. Paste a new list below to replace them, or leave it empty to keep them.', true);
            }
            // Keep the confirmed token in memory (never re-display tokens in
            // the field), so logs/browse keep working after a save.
            $('tokens').value = '';
        } catch (e) {
            msg('Failed to load info: ' + e.message, false);
        }
    }

    async function refreshLogs() {
        try {
            const r = await req('/api/logs');
            $('logs').textContent = (r.logs || []).join('\\n');
            const el = $('logs'); el.scrollTop = el.scrollHeight;
        } catch (e) { /* token not set yet */ }
    }

    $('saveBtn').addEventListener('click', async () => {
        const list = parseTokens();
        const payload = {
            port: Number($('port').value),
            tls: $('tls').checked,
        };
        if (list.length) payload.tokens = list;
        else if (firstRun) { msg('Enter at least one token first.', false); return; }
        if (!token) {
            // Need a valid token in the header: either the newly typed list or
            // an existing token. On first run the settings API is open, so the
            // new list can be used directly.
            if (!list.length) { msg('Paste at least one existing token (or a new token list) to authenticate this save.', false); return; }
            token = list[0];
        }
        try {
            const r = await req('/api/settings', { method: 'POST', body: JSON.stringify(payload) });
            if (r.saved) {
                if (list.length) token = list[0];
                msg('Settings saved. Restart needed: ' + (r.restartNeeded ? 'YES' : 'no'), true);
                if (r.restartNeeded) $('restartBtn').style.display = '';
                loadInfo();
            } else {
                msg('Failed to write config file.', false);
            }
        } catch (e) {
            msg('Save failed: ' + e.message, false);
        }
    });

    $('restartBtn').addEventListener('click', async () => {
        try {
            await req('/api/settings', { method: 'POST', body: JSON.stringify({}) });
            msg('Restarting...', true);
            setTimeout(() => location.reload(), 1500);
        } catch (e) { /* server went down mid-restart - reload anyway */ }
        setTimeout(() => location.reload(), 2000);
    });

    loadInfo();
    setInterval(refreshLogs, 2500);
})();
</script>
</body>
</html>`;

// ── Standalone / headless entry ───────────────────────────────────────────
// Only runs when invoked directly (`node server.js`), not when the Electron
// shell requires() this file.

if (require.main === module) {
    // Attach the terminal hub here too: the headless entry does not go through
    // startServerWithConfig, so without this the WS endpoint would 401 (the
    // HTTP handler answers the upgrade request instead of the upgrade event).
    if (!terminal) {
        terminal = attachTerminal(server, () => ({ tokens: STATE.tokens, folder: STATE.folder }), logLine, redeemWsTicket, (f) => { try { return safePath(f); } catch { return undefined; } });
    }
    if (!browser) {
        browser = attachBrowser(server, () => ({ tokens: STATE.tokens, folder: STATE.folder, resolveFile: (rel) => safePath(rel) }), logLine, redeemWsTicket);
    }
    server.listen(STATE.port, STATE.host, () => {
        noteListeningPort();
        // Same honest reporting as startServerWithConfig: show the real root
        // set, so a stale folder in config.json cannot masquerade as "serving".
        const roots = allowedRoots();
        logLine(roots.length
            ? `roots: ${roots.join(', ')}`
            : 'roots: none yet (VCORE registers one per chat)');
        logLine(`listening on ${SCHEME}://${STATE.host}:${STATE.port}`);
        logLine(`terminal: ${ptyAvailable() ? 'available' : 'unavailable (node-pty missing)'}`);
        logLine(`browser: ${browserAvailable() ? 'available' : 'unavailable (playwright missing)'}`);
        logLine(`config: ${STATE.configPath}`);
        // Open the control panel in the default browser on first start (skip
        // when bound to a wildcard host or spawned with --no-open).
        if ((STATE.host === '0.0.0.0' || STATE.host === '::') && !STATE.noOpen) {
            try {
                require('child_process').exec(`start ${SCHEME}://localhost:${STATE.port}`);
            } catch { /* non-fatal */ }
        }
    });

    // A clean exit removes the state file. A crash leaves it behind on purpose:
    // VCORE checks whether the pid is alive, so a stale file reads as "agent
    // stopped" rather than "never installed".
    process.on('exit', removeStateFile);
    process.on('SIGINT', () => { removeStateFile(); process.exit(0); });
    process.on('SIGTERM', () => { removeStateFile(); process.exit(0); });
}
