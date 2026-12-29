/**
 * Staged self-update for the portable EXE.
 *
 * A portable build is ONE file that the running process holds open, so it can
 * never replace itself. The update is therefore split in two phases:
 *
 *   1. STAGE (this process, while the app keeps running)
 *      Download to `<dir>/vcore-workspace-<version>.exe.part`, hash the bytes
 *      WHILE streaming, compare with the checksum VCORE sent, then rename to
 *      `<dir>/vcore-workspace-<version>.exe` and write `pending.json`. A failure
 *      deletes the partial file and leaves the running build untouched. The UI
 *      shows a real progress bar; nothing here blocks, restarts or freezes the
 *      app.
 *
 *      The download carries the product AND the version in its name, so a stray
 *      file in `.vcore-update` still says what it is. The INSTALLED file keeps
 *      its stable name - `vcore-workspace.exe` - because the swap is in place: a
 *      versioned install name would leave the previous EXE behind on every
 *      update (Windows cannot delete a running image) and would break the
 *      shortcut, the taskbar pin and the Run key.
 *
 *   2. APPLY (the NEW build does it, after this one has exited)
 *      `apply()` starts the staged build and quits. That build runs normally
 *      (no console, no window), waits for the old PID to disappear, backs the
 *      current EXE up to `.bak`, copies itself over it, verifies the size and
 *      records the result. Doing the swap only AFTER the new build is fully up
 *      is the health gate: a build that cannot start never touches the
 *      installation, so the worst case is "still on the old build".
 *
 * What this design deliberately avoids (all measured on a real Windows box):
 *
 *   * `cmd.exe` + `timeout /t 1` loops (the previous helper): `timeout` needs a
 *     real console. With `stdio: 'ignore'` its stdin is NUL and it exits in
 *     ~50 ms instead of sleeping (57 ms measured for `timeout /t 2`), so the
 *     "wait for the app to exit" loop became a busy spin that hammered
 *     `tasklist` at full CPU and could not even honour its 60 s retry budget.
 *   * a spawned PowerShell helper: a console-subsystem child does NOT reliably
 *     outlive its parent - once the parent's console goes away the child is
 *     terminated (measured: the helper never wrote its first log line after the
 *     parent called process.exit()). `detached: true` did not help either.
 *   * `detached: true` + `windowsHide: true`: DETACHED_PROCESS wins over
 *     CREATE_NO_WINDOW for a console app, which is exactly how the black cmd
 *     window used to appear on every update. A GUI-subsystem child (the staged
 *     EXE) has no console at all, so there is nothing to show.
 *   * `-EncodedCommand` for anything: a base64 PowerShell blob is a malware
 *     signature and endpoint protection refuses the spawn (EPERM above ~1.6 KB
 *     of base64 on the development machine - i.e. always).
 *
 * Staging lives NEXT TO the EXE (`<exe dir>/.vcore-update`) so the copy is a
 * same-volume operation; it falls back to the per-user folder when the EXE sits
 * somewhere read-only.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');

/** Update lifecycle. `ready` means "verified and waiting for a restart". */
const PHASE = {
    IDLE: 'idle',
    DOWNLOADING: 'downloading',
    READY: 'ready',
    APPLYING: 'applying',
    ERROR: 'error',
};

const OPTS = {
    appVersion: '0.0.0',
    /** Writable per-user config path (config.json) - the fallback staging root. */
    configPath: '',
    log: () => {},
    /** Called with a full status snapshot on every change (progress included). */
    onState: () => {},
    /** Told to exit so the staged build can take over. */
    quit: null,
};

const state = {
    phase: PHASE.IDLE,
    /** Version carried by the staged (or being downloaded) build. */
    version: null,
    error: null,
    progress: { received: 0, total: 0, percent: 0, bytesPerSec: 0 },
    stagedVersion: null,
    lastUpdate: null,
};

let inFlight = null;

// --- Small helpers ---------------------------------------------------------

function readJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}

function writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}

function removeQuiet(file) {
    try {
        fs.rmSync(file, { force: true, recursive: true });
    } catch { /* best effort */ }
}

function log(msg) {
    try {
        OPTS.log('[self-update] ' + msg);
    } catch { /* logging must never throw */ }
}

/** True when a directory can be created AND written to. */
function ensureWritableDir(dir) {
    try {
        fs.mkdirSync(dir, { recursive: true });
        const probe = path.join(dir, '.write-probe');
        fs.writeFileSync(probe, 'ok');
        fs.unlinkSync(probe);
        return true;
    } catch {
        return false;
    }
}

function sha256OfFile(file) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(file);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('error', reject);
        stream.on('end', () => resolve(hash.digest('hex')));
    });
}

/** Version "older than" test used by the whole self-update path. */
function versionLess(a, b) {
    const pa = String(a || '').split('.').map((n) => parseInt(n, 10) || 0);
    const pb = String(b || '').split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const x = pa[i] ?? 0;
        const y = pb[i] ?? 0;
        if (x !== y) return x < y;
    }
    return false;
}

/** True for loopback / RFC1918 / mDNS hosts (a self-hosted VCORE certificate). */
function isPrivateHost(hostname) {
    const h = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
    if (!h) return false;
    if (h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.lan') || !h.includes('.')) return true;
    if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
    const m = /^172\.(\d+)\./.exec(h);
    return !!m && Number(m[1]) >= 16 && Number(m[1]) <= 31;
}

// --- Configuration ---------------------------------------------------------

function configure(opts) {
    Object.assign(OPTS, opts || {});
    return status();
}

/** Register the state emitter (the Electron shell broadcasts it to the UI). */
function onState(fn) {
    OPTS.onState = typeof fn === 'function' ? fn : () => {};
}

function emit() {
    try {
        OPTS.onState(status());
    } catch { /* a broken listener must not break the update */ }
}

function setPhase(phase, extra) {
    state.phase = phase;
    if (extra) Object.assign(state, extra);
    emit();
}

// --- Locations -------------------------------------------------------------

/**
 * The EXE the user actually keeps.
 *
 * electron-builder's `portable` target runs the app from a copy it unpacks into
 * %TEMP%; `process.execPath` is that throwaway COPY, so replacing it would do
 * nothing. The real file is handed to us in `PORTABLE_EXECUTABLE_FILE`.
 */
function targetExecutable() {
    // An explicit override wins in every case: it is how the harness (and a
    // future "--update-target" flag) points the updater at a throwaway file.
    // Note the trap this ordering avoids: a test process spawned from INSIDE
    // the portable app inherits PORTABLE_EXECUTABLE_FILE, which points at the
    // REAL installed EXE - reading it first would aim a test swap at the live
    // installation.
    if (process.env.VCORE_UPDATE_TARGET) return path.resolve(process.env.VCORE_UPDATE_TARGET);
    const fromEnv = String(process.env.PORTABLE_EXECUTABLE_FILE || '').trim();
    if (fromEnv) {
        // A STAGED build is a portable EXE too, so it reports ITSELF here. Using
        // that as the file to replace installs over the download in
        // `.vcore-update` (which `pruneStaged` later deletes) and leaves the real
        // installation untouched. Fall back to the path a real install recorded,
        // or to the newest `vcore-workspace*.exe` sitting next to the update
        // folder - which is where the installation lives by construction.
        if (looksStaged(fromEnv)) {
            const recorded = readJson(installRecordFile());
            if (recorded && typeof recorded.path === 'string' && fs.existsSync(recorded.path)) return recorded.path;
            const beside = findInstalledBeside(fromEnv);
            if (beside) return beside;
        }
        return fromEnv;
    }
    return process.execPath;
}

/** True when `exePath` is a download inside the staging folder, not an install. */
function looksStaged(exePath) {
    if (!exePath) return false;
    const dir = path.dirname(path.resolve(exePath));
    if (path.basename(dir).toLowerCase() === '.vcore-update') return true;
    // The per-user fallback (`<config dir>/updates`) used when the EXE lives
    // somewhere read-only, e.g. Program Files.
    const base = OPTS.configPath ? path.dirname(OPTS.configPath) : path.join(os.homedir(), '.vcore-workspace');
    return path.resolve(dir) === path.resolve(path.join(base, 'updates'));
}

/**
 * Where the real installation lives, recorded by every start that ran from it.
 *
 * Deliberately kept OUTSIDE the staging folder: `updateDir()` is derived from
 * `targetExecutable()`, so a record stored there could not be read while
 * resolving the target - and it must survive the folder being pruned anyway.
 */
function installRecordFile() {
    const base = OPTS.configPath ? path.dirname(OPTS.configPath) : path.join(os.homedir(), '.vcore-workspace');
    return path.join(base, 'install.json');
}

function rememberInstalledPath(target) {
    if (!target) return;
    try {
        const record = readJson(installRecordFile());
        if (record && record.path === target) return;
        writeJson(installRecordFile(), { path: target, at: new Date().toISOString() });
    } catch { /* best effort: the beside-scan covers a missing record */ }
}

/**
 * Newest `vcore-workspace*.exe` in the folder that OWNS the staging directory.
 *
 * `.vcore-update` always sits next to the installed EXE (see `updateDir`), so
 * this recovers the real path on an install that was updated by a build which
 * had no `install.json` yet.
 */
function findInstalledBeside(stagedExe) {
    const root = path.dirname(path.dirname(path.resolve(stagedExe)));
    try {
        const found = fs.readdirSync(root)
            .filter((name) => /^vcore-workspace.*\.exe$/i.test(name))
            .map((name) => path.join(root, name))
            .filter((full) => {
                try { return fs.statSync(full).isFile(); } catch { return false; }
            });
        if (!found.length) return null;
        // Newest wins: an install (or a rename) writes the file last, and an
        // older leftover has an older mtime.
        found.sort((a, b) => {
            try { return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs; } catch { return 0; }
        });
        return found[0];
    } catch {
        return null;
    }
}

/**
 * Staging folder.
 *
 * Prefers `<dir of the EXE>/.vcore-update` so the swap is a same-volume copy
 * (no half-written 300 MB file). Falls back to a per-user folder next to
 * config.json when the EXE lives somewhere read-only (Program Files).
 *
 * Cached: status() is called on every progress tick and on every panel refresh,
 * and probing writability each time would hit the disk 5x/second.
 */
let dirCache = '';
function updateDir() {
    if (process.env.VCORE_UPDATE_DIR) return path.resolve(process.env.VCORE_UPDATE_DIR);
    if (dirCache) return dirCache;
    const beside = path.join(path.dirname(targetExecutable()), '.vcore-update');
    if (ensureWritableDir(beside)) {
        dirCache = beside;
        return dirCache;
    }
    const base = OPTS.configPath ? path.dirname(OPTS.configPath) : path.join(os.homedir(), '.vcore-workspace');
    const fallback = path.join(base, 'updates');
    ensureWritableDir(fallback);
    dirCache = fallback;
    return dirCache;
}

/**
 * The staging folder WITHOUT creating it. `status()` is polled by the panel and
 * on every progress tick, so resolving the path must not touch the disk (a
 * source run would otherwise create an `updates/` folder inside the repo).
 */
function updateDirSafe() {
    if (process.env.VCORE_UPDATE_DIR) return path.resolve(process.env.VCORE_UPDATE_DIR);
    return dirCache || '';
}

/**
 * Product stem for the files this module writes into `.vcore-update`.
 *
 * `<product>-<version>.exe`, lowercase, hyphen separator, no spaces: the same
 * shape every installer uses (`VSCodeUserSetup-x64-1.95.0.exe`). A space would
 * need quoting in every script, shortcut and URL that ever touches the path.
 */
const EXE_STEM = 'vcore-workspace';
const stagedName = (version) => EXE_STEM + '-' + (version || 'latest') + '.exe';
/**
 * A staged name nothing else can be holding: the tidy name plus a short stamp.
 * Used when the tidy one is locked by a build that is still running - see
 * moveIntoPlace for why that is routine after an update.
 */
const uniqueStagedName = (version) => EXE_STEM + '-' + (version || 'latest') + '-' + Date.now().toString(36) + '.exe';

const fileOf = {
    pending: () => path.join(updateDir(), 'pending.json'),
    lastUpdate: () => path.join(updateDir(), 'last-update.json'),
    lastBoot: () => path.join(updateDir(), 'last-boot.json'),
    log: () => path.join(updateDir(), 'apply.log'),
    stagedExe: (version) => path.join(updateDir(), stagedName(version)),
    partExe: (version) => path.join(updateDir(), stagedName(version) + '.part'),
    backup: () => targetExecutable() + '.bak',
};

/**
 * Where a recorded pending update actually lives on disk.
 *
 * `pending.staged` is the basename written at download time and wins whenever it
 * is present. The fallback exists for records written by builds up to 1.9.54:
 * they stored the bare `<version>.exe`, so those files must still be found - and
 * cleaned up - after the naming rule changed.
 */
function stagedPathOf(pending) {
    if (pending && pending.staged) return path.join(updateDir(), pending.staged);
    const version = pending && pending.version ? String(pending.version) : '';
    const legacy = path.join(updateDir(), version + '.exe');
    return fs.existsSync(legacy) ? legacy : fileOf.stagedExe(version);
}

// --- Preconditions ---------------------------------------------------------

function isPackagedApp() {
    if (process.env.VCORE_UPDATE_FORCE === '1') return true;
    try {
        return !!process.resourcesPath && fs.existsSync(path.join(process.resourcesPath, 'app.asar'));
    } catch {
        return false;
    }
}

/**
 * Checks that must pass before a download is allowed.
 *
 * The "running from a temp copy" case is refused on purpose: without
 * `PORTABLE_EXECUTABLE_FILE` the only path we know is the throwaway unpack
 * folder, so a "successful" swap would replace a file that is re-created from
 * the old stub on the next launch - an update that silently never happens.
 */
function preflight() {
    if (!/^win/i.test(os.platform())) return { ok: false, error: 'Self-update is supported on Windows only.' };
    if (!isPackagedApp()) return { ok: false, error: 'Self-update is only available in the packaged app (this is a source run).' };
    const target = targetExecutable();
    // The extension check guards a real installation; an explicit
    // VCORE_UPDATE_TARGET is a deliberate override (harness / manual repro),
    // where the "executable" may be a stand-in script.
    const overridden = !!process.env.VCORE_UPDATE_TARGET;
    if (!overridden && !/\.exe$/i.test(target)) return { ok: false, error: 'Self-update needs the portable .exe build.' };
    const fromEnv = String(process.env.PORTABLE_EXECUTABLE_FILE || '').trim();
    if (!fromEnv && !process.env.VCORE_UPDATE_TARGET && target.toLowerCase().startsWith(os.tmpdir().toLowerCase())) {
        return {
            ok: false,
            error: 'Cannot locate the portable executable to replace. Close the app, replace the EXE manually, then update normally next time.',
        };
    }
    if (!ensureWritableDir(updateDir())) return { ok: false, error: 'No writable folder for the downloaded update: ' + updateDir() };
    return { ok: true, target };
}

// --- Status ----------------------------------------------------------------

function status() {
    return {
        version: OPTS.appVersion,
        phase: state.phase,
        error: state.error,
        progress: { ...state.progress },
        stagedVersion: state.stagedVersion,
        lastUpdate: state.lastUpdate,
        canApply: state.phase === PHASE.READY && !!state.stagedVersion,
        updateDir: updateDirSafe(),
    };
}

// --- Boot reconcile --------------------------------------------------------

function removeBackup() {
    removeQuiet(fileOf.backup());
}

/**
 * Drop downloads whose build is already installed.
 *
 * `adopt()` deletes pending.json the moment the swap succeeds, so the branch
 * that removes `stagedExe(pending.version)` never runs again afterwards - the
 * ~300 MB archive would sit in `<exe dir>/.vcore-update` for the life of the
 * installation. Only `.exe` files are pruned: that folder holds downloads only
 * (the running build lives NEXT to it, not inside it), so nothing in use is
 * ever touched. An empty folder is removed too, so an updated machine looks
 * exactly like a freshly copied EXE.
 */
function pruneStaged(dir) {
    try {
        for (const name of fs.readdirSync(dir)) {
            if (name.toLowerCase().endsWith('.exe')) removeQuiet(path.join(dir, name));
        }
    } catch { /* unreadable folder - nothing to prune */ }
    // Non-empty (apply.log, last-update.json) is fine: rmdirSync only succeeds
    // on an empty directory, which is the only case worth cleaning.
    try { fs.rmdirSync(dir); } catch { /* still holds records - keep it */ }
}

/**
 * Keep the installed file on its STABLE name: `vcore-workspace.exe`.
 *
 * A version in the installed name looks tidy and breaks things: a shortcut, a
 * taskbar pin and the Run key all point at a PATH, so every update would orphan
 * them. The version stays visible without it - Explorer shows it on hover and
 * Task Manager has a column for it - so a versioned name (a browser download, or
 * an older build) is renamed back to the stable one.
 *
 * The rollback copy moves with it, or it would sit under the old name (~300 MB)
 * with nothing pointing at it. Returns the installed path, renamed or not.
 */
function normalizeInstalledName(target) {
    if (!target) return target;
    const base = path.basename(target);
    const stable = 'vcore-workspace.exe';
    if (base.toLowerCase() === stable) return target;
    // vcore-workspace-1.9.55.exe / vcore-workspace 1.9.55.exe / vcore-workspace_1.9.55.exe
    if (!/^vcore-workspace[-_ ]/i.test(base) || !/\.exe$/i.test(base)) return target;
    const renamed = path.join(path.dirname(target), stable);
    if (fs.existsSync(renamed)) {
        // Something already holds the stable name (usually an older copy the
        // operator keeps). Deleting a file this updater did not create is not its
        // call, so the install keeps its versioned name and the log says why.
        appendLog(fileOf.log(), 'kept ' + base + ' - ' + stable + ' already exists');
        return target;
    }
    try {
        fs.renameSync(target, renamed);
    } catch (e) {
        appendLog(fileOf.log(), 'could not rename ' + base + ': ' + (e && e.message ? e.message : e));
        return target;
    }
    const oldBak = target + '.bak';
    try {
        if (fs.existsSync(oldBak) && !fs.existsSync(renamed + '.bak')) fs.renameSync(oldBak, renamed + '.bak');
    } catch { /* the stale-backup sweep picks it up */ }
    appendLog(fileOf.log(), 'renamed ' + base + ' -> ' + stable);
    return renamed;
}

/**
 * Drop rollback copies left under an older name.
 *
 * Mainly for installs that were updated before the rename above existed: their
 * `vcore-workspace-1.9.54.exe.bak` has no owner any more. Only files that look
 * like this product's backup are touched, and `keep` is never removed.
 */
function removeStaleBackups(exeDir, keep) {
    try {
        for (const name of fs.readdirSync(exeDir)) {
            if (!/^vcore-workspace.*\.exe\.bak$/i.test(name)) continue;
            const full = path.join(exeDir, name);
            if (keep && path.resolve(full) === path.resolve(keep)) continue;
            removeQuiet(full);
        }
    } catch { /* unreadable folder - nothing to sweep */ }
}

/**
 * Called once the app is up (server listening). Does three things:
 * confirms a swap that just happened, cleans stale downloads, and decides
 * whether the previous update counts as "stable" (a second clean boot).
 */
function booted() {
    try {
        // A source run (`electron .`, `node server.js`) has no installation to
        // reconcile; touching the update folder there would only litter the
        // source tree.
        if (!isPackagedApp()) return status();
        const dir = updateDir();
        if (!dir) return status();
        writeJson(fileOf.lastBoot(), { version: OPTS.appVersion, pid: process.pid, at: new Date().toISOString() });

        // A leftover `.part` is an interrupted download - never resumable here.
        try {
            for (const name of fs.readdirSync(dir)) {
                if (name.endsWith('.exe.part')) removeQuiet(path.join(dir, name));
            }
        } catch { /* ignore */ }

        // Keep a versioned install name honest. Skipped when this process IS the
        // staged build (its `PORTABLE_EXECUTABLE_FILE` points inside the update
        // folder): adopt() renames the file it just installed, and doing it here
        // as well would move the target out from under that install.
        const exePath = targetExecutable();
        // Only a start from a real install knows the canonical path - remember
        // it here so the NEXT update, staged or not, aims at the right file.
        if (!looksStaged(exePath)) rememberInstalledPath(exePath);
        if (path.resolve(path.dirname(exePath)) !== path.resolve(dir)) {
            normalizeInstalledName(exePath);
        }

        const pending = readJson(fileOf.pending());
        const previous = readJson(fileOf.lastUpdate());
        // Count clean boots of the CURRENT version: the first one right after a
        // swap, and every later launch. The rollback copy is dropped once a
        // second clean boot proves the new build is fine.
        let boots = previous && previous.version === OPTS.appVersion && Number.isFinite(Number(previous.boots))
            ? Number(previous.boots)
            : 0;
        // `installedAt` is written by adopt() only AFTER the copy succeeded, so
        // it is the honest "the file on disk is this build" marker.
        if (pending && pending.version === OPTS.appVersion && pending.installedAt) {
            boots += 1;
            writeJson(fileOf.lastUpdate(), {
                version: pending.version,
                fromVersion: pending.fromVersion || null,
                appliedAt: pending.stagedAt || new Date().toISOString(),
                confirmedAt: new Date().toISOString(),
                boots,
            });
            removeQuiet(fileOf.pending());
            removeQuiet(stagedPathOf(pending));
            state.phase = PHASE.IDLE;
            state.stagedVersion = null;
            state.version = null;
            state.error = null;
            log('confirmed a healthy start on v' + OPTS.appVersion + ' (from v' + (pending.fromVersion || '?') + ')');
        } else if (pending && pending.version === OPTS.appVersion) {
            // This IS the staged build, and it has not installed itself yet:
            // adopt() is about to do that. Consuming the record here would
            // delete the download it needs, and offering "Restart & install"
            // for our own version would be nonsense.
            log('running the staged v' + pending.version + ' - handing the install to adopt()');
        } else if (pending) {
            // Staged but NOT installed: the helper aborted (locked file, app did
            // not exit, no healthy start). Keep the verified download so the
            // user can retry without downloading 300 MB again.
            state.phase = PHASE.READY;
            state.stagedVersion = pending.version;
            state.version = pending.version;
            log('v' + pending.version + ' is staged but not installed yet');
        } else if (previous && previous.version === OPTS.appVersion) {
            // Already installed by an earlier run (adopt() writes the record
            // with boots:0): every further clean start counts.
            boots += 1;
            writeJson(fileOf.lastUpdate(), { ...previous, boots });
            // The staged copy of THIS build (and of any earlier one) is spent.
            pruneStaged(dir);
        }
        // One clean start is proof enough: the staged copy was pruned above, so
        // the rollback copy goes with it and an updated machine keeps exactly ONE
        // EXE. Waiting for a second boot left ~300 MB behind for no real benefit
        // (this is a portable app in Downloads, not the only copy in existence).
        if (boots >= 1) {
            removeBackup();
            removeStaleBackups(path.dirname(targetExecutable()), fileOf.backup());
        }
        state.lastUpdate = readJson(fileOf.lastUpdate());
    } catch (e) {
        log('boot reconcile failed: ' + (e && e.message ? e.message : e));
    }
    emit();
    return status();
}

// --- Download --------------------------------------------------------------

/** Stream a URL to a file, hashing as it goes. Follows redirects. */
function downloadOnce(url, dest, onProgress, hops = 0) {
    return new Promise((resolve, reject) => {
        if (hops > 5) {
            reject(new Error('Too many redirects while downloading the update.'));
            return;
        }
        const isHttps = /^https:/i.test(url);
        const mod = isHttps ? https : http;
        // A self-hosted VCORE serves the artifact with its own generated
        // certificate: verify TLS when it CAN be verified, but let a private
        // host through - what protects this download is the HMAC link plus the
        // sha256 VCORE sent with it, not the certificate.
        let allowSelfSigned = false;
        try {
            allowSelfSigned = isHttps && isPrivateHost(new URL(url).hostname);
        } catch { /* a bad URL fails below */ }
        const req = mod.get(url, {
            headers: { 'User-Agent': 'vcore-workspace-updater' },
            ...(isHttps ? { rejectUnauthorized: !allowSelfSigned } : {}),
        }, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                const next = new URL(res.headers.location, url).toString();
                downloadOnce(next, dest, onProgress, hops + 1).then(resolve, reject);
                return;
            }
            if (res.statusCode !== 200) {
                res.resume();
                reject(new Error('The update server answered HTTP ' + res.statusCode + '.'));
                return;
            }
            const total = Number(res.headers['content-length']) || 0;
            const hash = crypto.createHash('sha256');
            const out = fs.createWriteStream(dest);
            let received = 0;
            let lastEmit = 0;
            res.on('data', (chunk) => {
                hash.update(chunk);
                received += chunk.length;
                const now = Date.now();
                if (now - lastEmit >= 200) {
                    lastEmit = now;
                    onProgress(received, total);
                }
            });
            res.on('error', reject);
            out.on('error', reject);
            out.on('finish', () => {
                onProgress(received, total || received);
                out.close(() => resolve({ sha256: hash.digest('hex'), size: received }));
            });
            res.pipe(out);
        });
        req.on('error', reject);
        // A stalled socket must not hang the download forever.
        req.setTimeout(10 * 60_000, () => req.destroy(new Error('The update download timed out.')));
    });
}

async function downloadWithProgress(url, dest, expectedTotal) {
    const startedAt = Date.now();
    const onProgress = (received, total) => {
        const size = total || expectedTotal || 0;
        const seconds = Math.max(0.2, (Date.now() - startedAt) / 1000);
        state.progress = {
            received,
            total: size,
            percent: size ? Math.min(100, Math.round((received / size) * 1000) / 10) : 0,
            bytesPerSec: Math.round(received / seconds),
        };
        emit();
    };
    try {
        return await downloadOnce(url, dest, onProgress);
    } catch (first) {
        // One retry: a LAN blip should not force the user to start over.
        removeQuiet(dest);
        log('download failed (' + (first && first.message ? first.message : first) + ') - retrying once');
        return downloadOnce(url, dest, onProgress);
    }
}

/** Lock-style failures: another process holds a handle on one of the two files. */
function isLockError(e) {
    const code = String(e && e.code || '');
    return code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
}

/**
 * Move the verified download onto its staged name.
 *
 * A rename cannot replace a file another process holds open, and on this app
 * that is the NORMAL case, not an edge one: after an update the app runs as the
 * CHILD of the staged EXE, so `<update dir>\vcore-workspace-<version>.exe` stays
 * locked for the whole session. A reinstall then downloads 341 MB, verifies it,
 * and dies on the rename with EPERM - measured on a Windows test machine (2026-11-22), where
 * pid 28328 held exactly that file (it was the app's own parent, started with
 * `--vcore-adopt`).
 *
 * Two answers, in order:
 *   1. retry with a short backoff - an antivirus scanning the freshly written
 *      file locks it too, but only for a moment;
 *   2. if it stays locked, use a name nothing can be holding. `pending.staged`
 *      records the basename, so apply() finds it again.
 */
async function moveIntoPlace(from, preferred, version, attempts = 8) {
    let last = null;
    for (let i = 0; i < attempts; i++) {
        try {
            removeQuiet(preferred);
            fs.renameSync(from, preferred);
            return preferred;
        } catch (e) {
            last = e;
            if (!isLockError(e)) throw e;
            await sleep(150 + i * 100);
        }
    }
    const unique = path.join(path.dirname(preferred), uniqueStagedName(version));
    appendLog(fileOf.log(), 'staged name ' + path.basename(preferred) + ' is locked ('
        + String((last && last.code) || last) + ') - using ' + path.basename(unique));
    fs.renameSync(from, unique);
    return unique;
}

/**
 * Turn a staging failure into something the operator can act on.
 *
 * The raw text ("EPERM: operation not permitted, rename ...") names a syscall,
 * not a cause, and the card only says "error".
 */
function describeStageError(e) {
    const message = e && e.message ? e.message : String(e);
    if (isLockError(e)) {
        return 'Windows would not move the downloaded update into place (' + String(e.code)
            + '): another program is holding the file - usually the app itself, which can be running from the update folder, or an antivirus scan. Nothing was changed; close the app on that machine and try again. [' + message + ']';
    }
    return message;
}

// --- Stage -----------------------------------------------------------------

/**
 * Download + verify + stage an offer. Never restarts or blocks the app.
 *
 * @param {{url:string, sha256:string, version:string, autoApply?:boolean, reinstall?:boolean}} offer
 */
async function stage(offer) {
    if (state.phase === PHASE.DOWNLOADING) return { ok: false, error: 'An update is already downloading.' };
    if (state.phase === PHASE.APPLYING) return { ok: false, error: 'The app is already restarting to install an update.' };
    if (inFlight) return { ok: false, error: 'An update is already downloading.' };

    const url = String(offer && offer.url || '').trim();
    const sha256 = String(offer && offer.sha256 || '').trim().toLowerCase();
    const version = String(offer && offer.version || '').trim();
    // A REINSTALL offer installs the build that is already running: the operator
    // repacked the artifact WITHOUT bumping the version (the normal case while
    // developing). Everything else about this flow stays the same - checksum,
    // staging, hand-over - so the marker records the flag and apply() honours it.
    const reinstall = !!(offer && offer.reinstall);
    if (!/^https?:\/\//i.test(url)) return { ok: false, error: 'A http(s) download URL is required.' };
    // Never install a build that cannot be verified.
    if (!/^[0-9a-f]{64}$/.test(sha256)) {
        return { ok: false, error: 'The update offer has no valid sha256 checksum - refusing to install it.' };
    }
    if (version && !reinstall && !versionLess(OPTS.appVersion, version)) {
        return { ok: false, error: 'This app is already on v' + OPTS.appVersion + ' - nothing to install.' };
    }
    const pre = preflight();
    if (!pre.ok) return pre;

    const dir = updateDir();
    const part = fileOf.partExe(version || 'latest');
    // Reassigned when the tidy name is held open by a build that is still
    // running (see moveIntoPlace): the marker always records what we actually
    // ended up with.
    let finalFile = fileOf.stagedExe(version || 'latest');
    state.error = null;
    state.version = version || null;
    state.stagedVersion = null;
    state.progress = { received: 0, total: 0, percent: 0, bytesPerSec: 0 };
    setPhase(PHASE.DOWNLOADING);
    log('downloading v' + (version || '?') + ' from ' + url + ' into ' + dir);

    inFlight = (async () => {
        try {
            removeQuiet(part);
            removeQuiet(finalFile);
            const result = await downloadWithProgress(url, part, 0);
            if (result.sha256 !== sha256) {
                throw new Error('The downloaded file does not match its checksum (sha256 mismatch) - the update was aborted and the current build is untouched.');
            }
            finalFile = await moveIntoPlace(part, finalFile, version);
            writeJson(fileOf.pending(), {
                version: version || '',
                fromVersion: OPTS.appVersion,
                sha256: result.sha256,
                size: result.size,
                stagedAt: new Date().toISOString(),
                staged: path.basename(finalFile),
                ...(reinstall ? { reinstall: true } : {}),
            });
            state.stagedVersion = version || null;
            state.progress = {
                received: result.size,
                total: result.size,
                percent: 100,
                bytesPerSec: state.progress.bytesPerSec,
            };
            setPhase(PHASE.READY);
            log('v' + (version || '?') + ' downloaded and verified (sha256 ok, ' + result.size + ' bytes) - waiting for a restart');
            const out = { ok: true, detail: 'v' + (version || '?') + ' downloaded and verified. Restart the app to install it.' };
            if (offer && offer.autoApply) {
                const applied = apply();
                if (!applied.ok) return { ...out, detail: out.detail + ' ' + applied.error };
                return { ok: true, detail: 'v' + (version || '?') + ' downloaded and verified - the app restarts itself now.' };
            }
            return out;
        } catch (e) {
            const message = describeStageError(e);
            removeQuiet(part);
            removeQuiet(finalFile);
            try {
                fs.rmSync(fileOf.pending(), { force: true });
            } catch { /* ignore */ }
            state.error = message;
            state.progress = { received: 0, total: 0, percent: 0, bytesPerSec: 0 };
            setPhase(PHASE.ERROR);
            log('FAILED: ' + message);
            return { ok: false, error: message };
        } finally {
            inFlight = null;
        }
    })();
    // Answer immediately: the caller is VCORE (or the panel) and must not wait
    // for a 300 MB download. The result lands in the status the UI polls.
    return { ok: true, accepted: true, detail: 'Downloading v' + (version || '?') + ' - progress is shown in the control panel.' };
}

/** Resolve when the current download finished (used by tests and VCORE push). */
function whenIdle() {
    return inFlight || Promise.resolve(status());
}

/** Drop a staged/partial update without installing it. */
function cancel() {
    if (state.phase === PHASE.DOWNLOADING || state.phase === PHASE.APPLYING) {
        return { ok: false, error: 'An update is running - try again in a moment.' };
    }
    try {
        const pending = readJson(fileOf.pending());
        if (pending && pending.version) removeQuiet(stagedPathOf(pending));
        removeQuiet(fileOf.pending());
        for (const name of fs.readdirSync(updateDir())) {
            if (name.endsWith('.exe.part') || name.endsWith('.exe')) removeQuiet(path.join(updateDir(), name));
        }
    } catch { /* ignore */ }
    state.phase = PHASE.IDLE;
    state.stagedVersion = null;
    state.version = null;
    state.error = null;
    state.progress = { received: 0, total: 0, percent: 0, bytesPerSec: 0 };
    emit();
    return { ok: true };
}
// --- Apply -----------------------------------------------------------------
//
// The swap is done by the NEW build itself, not by a spawned shell. Why:
//
//   * Windows refuses to overwrite the image of a running process, so the old
//     app can never replace its own file - something has to do it after it
//     exits.
//   * A spawned CONSOLE helper (cmd/powershell) does not reliably outlive the
//     parent: when the parent's console goes away the child goes with it
//     (measured here: a spawned powershell never even wrote its first log line
//     once the parent called process.exit()). A detached child performed no
//     better, and `detached` is what produced the visible black window in the
//     first place (DETACHED_PROCESS beats CREATE_NO_WINDOW).
//   * A GUI-subsystem child DOES survive its parent (verified with a GUI
//     process: it kept running after the parent exited). The portable EXE is a
//     GUI app, so the cleanest supervisor is... the new build.
//
// So `apply()` starts the STAGED build and exits. That build runs normally
// (no console, no window, the user sees the app), and only once it is really up
// does it copy the staged EXE over the old one. That ordering gives the health
// gate for free: a build that cannot start never touches the installation, and
// the old EXE stays exactly where it was.

/** Sleep helper (no busy loops anywhere in this file). */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Append one line to the update log. Never throws. */
function appendLog(file, message) {
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, '[' + new Date().toISOString() + '] ' + message + '\r\n', 'utf8');
    } catch { /* logging must never break an update */ }
}

/** True while a PID exists (Windows-safe; no console is involved). */
function pidAlive(pid) {
    const n = Number(pid);
    if (!n || n === process.pid) return false;
    try {
        process.kill(n, 0);
        return true;
    } catch (e) {
        // EPERM means "exists but not ours" - still alive.
        return !!e && e.code === 'EPERM';
    }
}

/** Wait for a PID to disappear. Returns true when it is gone. */
async function waitForExit(pid, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (!pidAlive(pid)) return true;
        await sleep(250);
    }
    return !pidAlive(pid);
}

/**
 * Copy the staged build over the target, with a backup and a size check.
 *
 * The copy is retried because antivirus, the shell or the portable stub can
 * hold the image for a moment after the old process exits. Nothing here deletes
 * the target first: if every attempt fails, the file is untouched and the old
 * build still runs.
 */
async function installStaged(opts) {
    const target = opts.target;
    const staged = opts.staged;
    const backup = opts.backup;
    const logFile = opts.logFile;
    const expectedSize = Number(opts.expectedSize) || 0;
    const attempts = Number(opts.attempts) || 60;
    const gapMs = Number(opts.gapMs) || 500;

    if (!fs.existsSync(staged)) return { ok: false, error: 'The downloaded build is missing - download it again.' };
    if (!fs.existsSync(target)) return { ok: false, error: 'The executable to replace is missing: ' + target };

    try {
        fs.copyFileSync(target, backup);
    } catch (e) {
        const message = e && e.message ? e.message : String(e);
        appendLog(logFile, 'could not back up the current build: ' + message);
        return { ok: false, error: 'Could not back up the current build: ' + message };
    }

    let lastError = null;
    for (let i = 1; i <= attempts; i++) {
        try {
            fs.copyFileSync(staged, target);
            const size = fs.statSync(target).size;
            if (expectedSize > 0 && size !== expectedSize) {
                throw new Error('the copied build has the wrong size (' + size + ' != ' + expectedSize + ')');
            }
            appendLog(logFile, 'installed v' + (opts.version || '?') + ' over ' + target + ' (attempt ' + i + ')');
            return { ok: true };
        } catch (e) {
            lastError = e && e.message ? e.message : String(e);
            if (i < attempts) await sleep(gapMs);
        }
    }

    // Put the previous build back in place: the copy may have been interrupted.
    try {
        fs.copyFileSync(backup, target);
        appendLog(logFile, 'install failed (' + lastError + ') - restored the previous build');
    } catch (e) {
        appendLog(logFile, 'install failed (' + lastError + ') and the restore failed too: ' + (e && e.message ? e.message : e));
    }
    return { ok: false, error: 'Could not replace the running executable: ' + lastError };
}

/**
 * Run by the NEW build, started by `apply()`. Waits for the old process to go
 * away, installs itself over the old EXE and records the result.
 *
 * Called only after the app is genuinely up (window created, server started),
 * which is what makes a broken build harmless: it never gets this far.
 */
async function adopt(opts) {
    let target = String(opts && opts.target || '').trim();
    const oldPid = Number(opts && opts.pid) || 0;
    const logFile = opts && opts.logFile ? opts.logFile : fileOf.log();
    const waitMs = Number(opts && opts.waitMs) || 120_000;

    if (!target) return { ok: false, error: 'No target executable was passed to the new build.' };
    // The build that spawned us may itself have been running from a staged copy,
    // in which case the path it passed points INTO `.vcore-update` (it only knows
    // its own PORTABLE_EXECUTABLE_FILE). Installing there would be undone by
    // pruneStaged on the next start and the real installation would never change.
    if (looksStaged(target)) {
        const recorded = readJson(installRecordFile());
        const resolved = recorded && typeof recorded.path === 'string' && fs.existsSync(recorded.path)
            ? recorded.path
            : findInstalledBeside(target);
        if (resolved) {
            appendLog(logFile, 'adopt: ' + target + ' is a staged download - installing over ' + resolved);
            target = resolved;
        }
    }
    appendLog(logFile, 'adopt: new build is up (' + OPTS.appVersion + ') - taking over ' + target);

    if (oldPid && !(await waitForExit(oldPid, waitMs))) {
        appendLog(logFile, 'adopt: the previous process (' + oldPid + ') is still running - nothing was changed');
        return { ok: false, error: 'The previous process is still running; the update will be retried on the next restart.' };
    }

    const pending = readJson(fileOf.pending());
    if (!pending || !pending.version) {
        appendLog(logFile, 'adopt: no pending update - nothing to do');
        return { ok: false, error: 'No pending update.' };
    }
    // Only the build that was staged may install itself.
    if (pending.version !== OPTS.appVersion) {
        appendLog(logFile, 'adopt: pending v' + pending.version + ' does not match this build (' + OPTS.appVersion + ') - ignored');
        return { ok: false, error: 'This build is not the staged update.' };
    }

    const staged = stagedPathOf(pending);
    const result = await installStaged({
        target,
        staged,
        backup: target + '.bak',
        logFile,
        expectedSize: pending.size,
        version: pending.version,
    });
    if (!result.ok) {
        // Surface it: the panel shows the reason, and the next start of the OLD
        // build finds the pending record and offers "Restart & install" again.
        state.phase = PHASE.ERROR;
        state.error = result.error;
        emit();
        return result;
    }

    // Mark the record BEFORE anything else: if this process dies right here, the
    // next start must know the file on disk is already the new build (otherwise
    // the panel would offer to install the version it is running).
    writeJson(fileOf.pending(), { ...pending, installedAt: new Date().toISOString() });
    // Keep the installed file on `vcore-workspace.exe`: shortcuts and the Run key
    // point at a path, so a versioned name would orphan them on every update.
    const installedAs = normalizeInstalledName(target);
    // 0 = "installed, not yet started on its own". booted() counts from here and
    // drops the rollback copy on the first clean start.
    writeJson(fileOf.lastUpdate(), {
        version: pending.version,
        fromVersion: pending.fromVersion || null,
        installedAs: path.basename(installedAs),
        appliedAt: new Date().toISOString(),
        confirmedAt: new Date().toISOString(),
        boots: 0,
        method: 'self-adopt',
    });
    removeQuiet(fileOf.pending());
    removeQuiet(fileOf.lastBoot());
    state.lastUpdate = readJson(fileOf.lastUpdate());
    state.phase = PHASE.IDLE;
    state.stagedVersion = null;
    state.version = null;
    emit();
    appendLog(logFile, 'adopt: v' + pending.version + ' is installed - the old build is kept as ' + path.basename(target) + '.bak');
    return { ok: true, detail: 'Installed v' + pending.version + '.' };
}

/**
 * Hand the update over to the staged build and exit.
 *
 * The staged EXE is a GUI app, so it survives this process (no console, no
 * window) and installs itself once it proves it can start.
 */
function apply() {
    if (!isPackagedApp()) return { ok: false, error: 'Self-update is only available in the packaged app (this is a source run).' };
    if (state.phase === PHASE.APPLYING) return { ok: false, error: 'The app is already restarting to install an update.' };
    if (!/^win/i.test(os.platform())) return { ok: false, error: 'Self-update is supported on Windows only.' };

    const pending = readJson(fileOf.pending());
    if (!pending || !pending.version) {
        return { ok: false, error: 'No verified update is waiting. Download it first.' };
    }
    // `reinstall` is set when the operator pushed the SAME version again (a
    // repack). Without this the hand-over would be refused for the very reason it
    // was staged.
    if (!pending.reinstall && !versionLess(OPTS.appVersion, pending.version)) {
        return { ok: false, error: 'This app already runs v' + OPTS.appVersion + '.' };
    }
    const dir = updateDir();
    const staged = path.join(dir, pending.staged || (pending.version + '.exe'));
    if (!fs.existsSync(staged)) {
        removeQuiet(fileOf.pending());
        return { ok: false, error: 'The downloaded update is missing - download it again.' };
    }

    const target = targetExecutable();
    try {
        // The staged build needs to know which file to replace: its own
        // PORTABLE_EXECUTABLE_FILE points at the copy in the update folder.
        const child = spawn(staged, [
            '--vcore-adopt=' + target,
            '--vcore-adopt-pid=' + process.pid,
        ], {
            // A GUI app: `detached` only decides whether it gets its own process
            // group, and it must not be a child of a process that is about to
            // die in a console sense. No stdio is inherited.
            detached: true,
            stdio: 'ignore',
        });
        child.on('error', (e) => log('could not start the staged build: ' + (e && e.message ? e.message : e)));
        child.unref();
    } catch (e) {
        const message = e && e.message ? e.message : String(e);
        appendLog(fileOf.log(), 'could not start the staged build: ' + message);
        return { ok: false, error: 'Could not start the staged build: ' + message };
    }

    appendLog(fileOf.log(), 'handing over to the staged build v' + pending.version + ' - this process exits now');
    setPhase(PHASE.APPLYING);
    log('handed v' + pending.version + ' to the staged build - this process exits now');
    const quit = typeof OPTS.quit === 'function' ? OPTS.quit : () => process.exit(0);
    setTimeout(() => {
        try {
            quit();
        } catch {
            process.exit(0);
        }
    }, 800).unref?.();
    return { ok: true, detail: 'Restarting on v' + pending.version + '...' };
}

/** Parse `--vcore-adopt=<target>` / `--vcore-adopt-pid=<pid>` from argv. */
function parseAdoptArgs(argv) {
    const out = { target: null, pid: 0 };
    for (const arg of argv || []) {
        const s = String(arg);
        if (s.startsWith('--vcore-adopt=')) out.target = s.slice('--vcore-adopt='.length);
        else if (s.startsWith('--vcore-adopt-pid=')) out.pid = Number(s.slice('--vcore-adopt-pid='.length)) || 0;
    }
    return out;
}

module.exports = {
    PHASE,
    configure,
    onState,
    status,
    booted,
    stage,
    apply,
    adopt,
    installStaged,
    parseAdoptArgs,
    cancel,
    whenIdle,
    versionLess,
    stagedPathOf,
    normalizeInstalledName,
    findInstalledBeside,
    looksStaged,
    updateDir: updateDirSafe,
    targetExecutable,
    sha256OfFile,
    appendLog,
    waitForExit,
};
