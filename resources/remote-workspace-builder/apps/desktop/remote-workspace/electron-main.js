/**
 * vcore-workspace - Electron desktop shell.
 *
 * Provides:
 *   - A small window: pick folder (native dialog), paste token, port, START/STOP.
 *   - A tray icon: close/minimize to tray, right-click Show / Exit.
 *   - START starts the HTTP server in-process (REST API on the chosen port).
 *   - STOP stops the in-process server.
 *
 * The folder/token/port are persisted to config.json (same format server.js
 * reads), so the headless mode and the desktop mode are interchangeable.
 */
'use strict';

const { app, BrowserWindow, Tray, Menu, dialog, ipcMain, nativeImage, clipboard } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
// The DirectShow loopback filter this app can register for the current user -
// see the module header for why that needs no driver and no administrator.
const audioCapturer = require('./audio-capturer');

// Advanced / test override: keep Electron userData (config, Chromium profile,
// single-instance lock) in an explicit folder. Normal runs leave userData at
// the OS default `%APPDATA%\vcore-workspace`.
if (String(process.env.VCORE_WORKSPACE_USER_DATA || '').trim()) {
    try {
        app.setPath('userData', path.resolve(String(process.env.VCORE_WORKSPACE_USER_DATA).trim()));
    } catch (e) {
        console.warn('VCORE_WORKSPACE_USER_DATA override failed:', e && e.message ? e.message : e);
    }
}

// ── Paths ─────────────────────────────────────────────────────────────────

const APP_DIR = __dirname;
const SERVER_JS = path.join(APP_DIR, 'server.js');
const ICON_PATH = path.join(APP_DIR, 'ui', 'icon.png');
const SPLASH_PATH = path.join(APP_DIR, 'ui', 'splash.html');

// The version shown in the UI and on the splash screen. Taken from
// package.json (app.getVersion) so it can never drift from the build - bump
// `version` there and every surface follows on the next repack.
const APP_VERSION = (() => { try { return app.getVersion(); } catch { return '0.0.0'; } })();

// Packaged portable EXEs run from a per-user cache (scripts/build-portable.js)
// and app.asar is read-only - so persist settings in userData
// (%APPDATA%\vcore-workspace). In dev (electron .) keep config.json next to
// the sources so it stays in sync with headless mode.
const isPackaged = !process.defaultApp;
const CONFIG_PATH = isPackaged
    ? (() => { try { return path.join(app.getPath('userData'), 'config.json'); } catch { return path.join(APP_DIR, 'config.json'); } })()
    : path.join(APP_DIR, 'config.json');

const DEFAULT_PORT = 8787;

// ── State ─────────────────────────────────────────────────────────────────

let mainWindow = null;
let splashWindow = null;
let splashShownAt = 0;
let tray = null;
let serverProc = null;
let quitting = false;

// ── Config helpers ─────────────────────────────────────────────────────────

function readConfig() {
    try {
        return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    } catch {
        return {};
    }
}

function writeConfig(cfg) {
    try {
        fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
        return true;
    } catch (e) {
        console.error('writeConfig failed:', e.message);
        return false;
    }
}

/** Unique non-empty tokens; accepts a single string or an array. */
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

function tokensFromConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return [];
    if (Array.isArray(cfg.tokens)) {
        const list = normalizeTokens(cfg.tokens);
        if (list.length) return list;
    }
    return normalizeTokens(cfg.token);
}

/** Write the token list in the format server.js reads; keep legacy `token` first. */
function withTokens(cfg, tokens) {
    const next = { ...cfg, token: tokens[0] || '' };
    if (tokens.length > 1) next.tokens = tokens;
    else delete next.tokens;
    return next;
}

// ── Start with Windows ─────────────────────────────────────────────────────

const RUN_REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
/** Our own Run value name (what the user sees in Task Manager > Startup). */
const RUN_VALUE_NAME = 'VCORE Workspace';
/** Names earlier builds let Electron choose; they are migrated and removed. */
const LEGACY_RUN_VALUE_NAMES = ['electron.app.Electron'];

/**
 * The path Windows must launch at sign-in.
 *
 * This build is an electron-builder PORTABLE exe: the launcher unpacks itself
 * into a RANDOM `%TEMP%\\<random>\\` folder on every start and runs THAT copy, so
 * `process.execPath` is a throwaway path. Registering it (what older versions
 * did) produced a Run entry pointing at a folder Windows had already pruned:
 * the next sign-in silently launched nothing, and the checkbox then reported
 * "off" because the stored entry no longer matched.
 *
 * `PORTABLE_EXECUTABLE_FILE` is the stable file the user actually launched;
 * `install.json` records it across restarts for builds started without it.
 */
/** True when a path sits under %TEMP% - the throwaway unpack, never a keeper. */
function isTempPath(p) {
    try {
        const temp = path.resolve(os.tmpdir()).toLowerCase() + path.sep;
        return path.resolve(p).toLowerCase().startsWith(temp);
    } catch {
        return false;
    }
}

/** True when a path is a build downloaded into the update staging folder. */
function isStagedPath(p) {
    try {
        return path.basename(path.dirname(path.resolve(p))).toLowerCase() === '.vcore-update';
    } catch {
        return false;
    }
}

/** The stable EXE to launch, or null when only the temp unpack is known. */
function loginLaunchPath() {
    const usable = (p) => Boolean(p) && fs.existsSync(p) && !isTempPath(p) && !isStagedPath(p);
    // `self-update.targetExecutable()` already distinguishes the temp unpack, a
    // staged download in `.vcore-update` and the file the user keeps (it prefers
    // the install record when this run came from a staged build). Reusing it
    // keeps ONE definition of "the real installation".
    try {
        const target = selfUpdate.targetExecutable();
        if (usable(target)) return target;
    } catch { /* fall through */ }
    const portable = String(process.env.PORTABLE_EXECUTABLE_FILE || '').trim();
    if (usable(portable)) return portable;
    // Null, NOT process.execPath: registering the temp copy is the bug this
    // function exists to fix, and a Run entry pointing at %TEMP% is worse than
    // no entry (Windows fails silently at sign-in).
    return null;
}

/** The command line Windows should run. Dev runs need the app dir as an arg. */
function autoStartCommand() {
    if (process.defaultApp) return `"${process.execPath}" "${APP_DIR}" --autostart`;
    const exe = loginLaunchPath();
    return exe ? `"${exe}" --autostart` : null;
}

/** Read one value of the Run key, or null. */
function readRunCommand(name) {
    if (process.platform !== 'win32') return null;
    try {
        const { execFileSync } = require('child_process');
        const out = String(execFileSync('reg', ['query', RUN_REG_KEY, '/v', name], { encoding: 'utf8', windowsHide: true }));
        const match = /REG_SZ\s+(.+)$/m.exec(out);
        return match ? match[1].trim() : null;
    } catch {
        return null;
    }
}

function writeRunCommand(name, command) {
    const { execFileSync } = require('child_process');
    // execFileSync (no shell) keeps the quotes INSIDE the stored value, so a
    // path with spaces stays one argument for Windows.
    execFileSync('reg', ['add', RUN_REG_KEY, '/v', name, '/t', 'REG_SZ', '/d', command, '/f'], { windowsHide: true, stdio: 'ignore' });
}

function deleteRunCommand(name) {
    if (process.platform !== 'win32') return;
    try {
        const { execFileSync } = require('child_process');
        execFileSync('reg', ['delete', RUN_REG_KEY, '/v', name, '/f'], { windowsHide: true, stdio: 'ignore' });
    } catch { /* not there */ }
}

/** Any auto-start entry at all, ours or a legacy one. */
function hasAnyRunEntry() {
    if (readRunCommand(RUN_VALUE_NAME)) return true;
    return LEGACY_RUN_VALUE_NAMES.some((name) => Boolean(readRunCommand(name)));
}

/** True if the app is registered to launch at Windows sign-in. */
function isAutoStartEnabled() {
    if (process.platform === 'win32') {
        if (hasAnyRunEntry()) return true;
        return readConfig().autoStart === true;
    }
    try {
        return app.getLoginItemSettings().openAtLogin;
    } catch {
        return false;
    }
}

/**
 * Register/unregister the app in the Windows startup (Run key).
 *
 * Written with `reg` rather than `app.setLoginItemSettings` for two reasons: the
 * portable build's `process.execPath` is the temp unpack (see loginLaunchPath),
 * and Electron's own value name was `electron.app.Electron` - unreadable in Task
 * Manager and impossible to migrate.
 */
function setAutoStart(enabled) {
    enabled = !!enabled;
    if (process.platform === 'win32') {
        try {
            if (enabled) {
                const command = autoStartCommand();
                if (!command) {
                    return {
                        ok: false,
                        error: 'Cannot find the vcore-workspace.exe you keep: this app is running from a temporary copy. Start it once from the file on disk (for example Downloads\\vcore-workspace.exe), then tick this again.',
                    };
                }
                writeRunCommand(RUN_VALUE_NAME, command);
            } else {
                deleteRunCommand(RUN_VALUE_NAME);
            }
            for (const legacy of LEGACY_RUN_VALUE_NAMES) deleteRunCommand(legacy);
        } catch (e) {
            return { ok: false, error: e.message };
        }
    } else {
        try {
            const args = [];
            if (process.defaultApp) args.push(APP_DIR); // dev: electron . --autostart
            args.push('--autostart');
            app.setLoginItemSettings({ openAtLogin: enabled, path: process.execPath, args });
        } catch (e) {
            return { ok: false, error: e.message };
        }
    }
    const cfg = readConfig();
    cfg.autoStart = enabled;
    writeConfig(cfg);
    return { ok: true, enabled };
}

/**
 * Keep the Run entry pointing at the CURRENT installation.
 *
 * Runs on every start: the portable unpacks somewhere new each time, so a value
 * written by an earlier run (or by a build that stored the temp path) is dead by
 * the next sign-in. An existing entry is treated as "the user asked for this",
 * migrated to the stable path, and persisted - which is also what makes the
 * checkbox show the truth afterwards.
 */
function repairAutoStart() {
    if (process.platform !== 'win32') return;
    const cfg = readConfig();
    const wanted = cfg.autoStart === true || hasAnyRunEntry();
    if (!wanted) return;
    const command = autoStartCommand();
    if (!command) {
        console.warn('auto-start: the installation path is unknown (running from a temp copy) - leaving the Run entry as it is');
        return;
    }
    if (readRunCommand(RUN_VALUE_NAME) === command && !LEGACY_RUN_VALUE_NAMES.some((n) => readRunCommand(n))) return;
    try {
        writeRunCommand(RUN_VALUE_NAME, command);
        for (const legacy of LEGACY_RUN_VALUE_NAMES) deleteRunCommand(legacy);
        cfg.autoStart = true;
        writeConfig(cfg);
        console.log('auto-start: Run entry now points at ' + command);
    } catch (e) {
        console.error('auto-start repair failed:', e.message);
    }
}

// ── Port helpers ───────────────────────────────────────────────────────────

/**
 * Remove cached payloads of PREVIOUS portable builds once this build is up.
 *
 * `scripts/build-portable.js` gives every build its own cache directory under
 * `%LOCALAPPDATA%\VCORE\Workspace\<version>-<digest>` so an update never
 * mutates files a running old build still has open. That leaves one old
 * directory behind per update (~1.2 GB with every lazy payload unpacked), so
 * the new build sweeps siblings after start-up. A directory whose app exe is
 * still locked by a running process is left alone and retried next launch.
 */
function cleanStaleWorkspaceCaches() {
    const root = String(process.env.VCORE_WORKSPACE_CACHE_ROOT || '').trim();
    const active = String(process.env.VCORE_WORKSPACE_CACHE_DIR || '').trim();
    if (!root || !active) return;
    const keep = path.basename(path.resolve(active));
    let names = [];
    try { names = fs.readdirSync(root); } catch { return; }
    for (const name of names) {
        if (name === keep) continue;
        const dir = path.join(root, name);
        let isDir = false;
        try { isDir = fs.statSync(dir).isDirectory(); } catch { continue; }
        if (!isDir) continue;
        // Never pull files out from under another running copy of the app.
        try {
            const fd = fs.openSync(path.join(dir, 'vcore-workspace.exe'), 'r+');
            fs.closeSync(fd);
        } catch (e) {
            if (e && (e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'EACCES')) continue;
        }
        try {
            fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 250 });
            console.log('workspace cache: removed stale ' + dir);
        } catch { /* locked or in use - next launch retries */ }
    }
}

function isPortFree(port) {
    return new Promise((resolve) => {
        const srv = net.createServer();
        srv.once('error', () => resolve(false));
        srv.once('listening', () => {
            srv.close(() => resolve(true));
        });
        srv.listen(port, '0.0.0.0');
    });
}

/** Pick the requested port, or the next free one starting at 8787. */
async function pickPort(requested) {
    const want = Number(requested) || DEFAULT_PORT;
    if (await isPortFree(want)) return want;
    for (let p = want + 1; p < want + 200; p++) {
        if (await isPortFree(p)) return p;
    }
    return want; // give up, server.js will fail with a clear error
}

/** Best LAN IP of this machine (for the URL shown in the UI). */
function getLanIp() {
    let fallback = '';
    const ifaces = os.networkInterfaces();
    for (const name of Object.keys(ifaces)) {
        for (const iface of ifaces[name] || []) {
            if (iface.family !== 'IPv4' || iface.internal) continue;
            if (!fallback) fallback = iface.address;
            // Prefer common private ranges.
            if (/^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(iface.address)) {
                return iface.address;
            }
        }
    }
    return fallback || '127.0.0.1';
}

// ── Server (in-process) ────────────────────────────────────────────────────
// The HTTP server runs INSIDE the Electron main process (server.js exports
// start/stop functions). This avoids spawning a second process entirely -
// portable-EXE spawning is unreliable (the portable launcher extracts itself
// to a temp dir whose 8.3 short path breaks spawn with ENOENT).

// Tell server.js where the REAL (writable, per-user) config lives BEFORE
// requiring it. server.js reads its config - and derives the TLS cert dir - at
// module load; without this it defaults to a path inside the read-only
// app.asar, which made TLS fall back to plaintext HTTP on every packaged launch.
process.env.VCORE_CONFIG_PATH = CONFIG_PATH;
const serverModule = require(SERVER_JS);
const { getRuntimeInfo } = serverModule;

// The updater is a singleton inside server.js (it already called booted() so a
// staged build knows the update is still pending). The shell adds what the
// module cannot know on its own: how to broadcast state to the UI, how to quit
// so the staged build can take over, and which EXE that build must replace
// (`--vcore-adopt`, see bootstrap()).
const selfUpdate = require('./self-update');
const ADOPT = selfUpdate.parseAdoptArgs(process.argv);
selfUpdate.configure({
    quit: () => { quitting = true; app.quit(); },
});

function startServer(cfg) {
    return new Promise((resolve) => {
        if (serverProc) {
            resolve({ ok: false, error: 'Already running.' });
            return;
        }
        void (async () => {
            const port = await pickPort(cfg.port);
            const persisted = readConfig();
            const tokens = tokensFromConfig(cfg);
            try {
                await serverModule.startServerWithConfig({
                    port,
                    // No folder is normal: VCORE picks the folder per chat and
                    // registers it through /api/settings (see STATE.roots).
                    folder: cfg.folder || '',
                    tokens,
                    host: '0.0.0.0',
                    configPath: CONFIG_PATH,
                    // Per-chat roots VCORE registered earlier MUST be restored on
                    // launch, or every one is forgotten and remote file ops 400
                    // with "outside the allowed workspace roots" until the API
                    // re-registers (behind a 5-minute TTL).
                    roots: Array.isArray(cfg.roots)
                        ? cfg.roots
                        : (Array.isArray(persisted.roots) ? persisted.roots : []),
                });
                serverProc = { pid: process.pid, stopped: false };
                broadcast('server-started', { port, lanIp: getLanIp() });
                resolve({ ok: true, port });
            } catch (e) {
                resolve({ ok: false, error: e.message });
            }
        })();
    });
}

function stopServer() {
    return new Promise((resolve) => {
        if (!serverProc) {
            resolve({ ok: true, stopped: false });
            return;
        }
        serverProc = null;
        serverModule.stopServerInProcess().then((r) => {
            broadcast('server-stopped', { code: 0 });
            resolve(r);
        });
    });
}

// ── IPC to renderer ────────────────────────────────────────────────────────

function broadcast(channel, payload) {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(channel, payload);
    }
}

// Every updater state change - including throttled download progress - reaches
// the control panel through this one channel.
serverModule.setUpdateStateSink((st) => broadcast('update:state', st));

// ── UI ─────────────────────────────────────────────────────────────────────

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 620,
        height: 720,
        resizable: false,
        autoHideMenuBar: true,
        title: 'vcore-workspace',
        icon: ICON_PATH,
        // Hidden until the first paint so the splash is what the user sees
        // during load; `ready-to-show` below reveals it and drops the splash.
        show: false,
        webPreferences: {
            preload: path.join(APP_DIR, 'electron-preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
        },
    });

    // Attach BEFORE loadFile so the event cannot be missed, then reveal the
    // real window only once it has painted. `ready-to-show` is the documented
    // hook for this - showing earlier paints a white rectangle on slow machines.
    mainWindow.once('ready-to-show', () => {
        closeSplash();
        if (!mainWindow.isDestroyed() && !mainWindow.isVisible()) mainWindow.show();
    });

    mainWindow.loadFile(path.join(APP_DIR, 'ui', 'index.html'));

    mainWindow.on('close', (e) => {
        // Closing hides to tray instead of quitting.
        if (!quitting) {
            e.preventDefault();
            mainWindow.hide();
        }
    });
}

/**
 * Minimum time the splash stays up once it is actually visible (ms).
 *
 * Without this the splash is a race: createWindow() loads index.html, and
 * `ready-to-show` on the main window calls closeSplash(). index.html is a
 * small local file, so on a fast machine it paints in well under 100 ms and
 * the splash disappears before the user can see it - the app looks like it
 * starts with no splash at all. Holding it briefly makes the launch read as
 * intentional rather than as a missing screen.
 */
const SPLASH_MIN_MS = 700;

/**
 * Frameless splash shown while the main window loads.
 *
 * `show: false` + `ready-to-show` matters: `transparent: true` windows are
 * composited asynchronously on Windows, so showing one before its first paint
 * produces a black flash. The caller also arms a deadline so a stalled load
 * can never leave the user staring at a spinner forever.
 */
function createSplash() {
    if (splashWindow && !splashWindow.isDestroyed()) return;
    splashWindow = new BrowserWindow({
        width: 300,
        height: 300,
        frame: false,
        transparent: true,
        resizable: false,
        movable: true,
        show: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        title: 'vcore-workspace',
        icon: ICON_PATH,
        webPreferences: { contextIsolation: true, nodeIntegration: false },
    });
    splashWindow.loadFile(SPLASH_PATH, { query: { version: APP_VERSION } });
    splashWindow.once('ready-to-show', () => {
        if (splashWindow && !splashWindow.isDestroyed()) {
            splashShownAt = Date.now();
            splashWindow.show();
        }
    });
}

/**
 * Close the splash, but never before it has been visible for SPLASH_MIN_MS.
 *
 * `splashShownAt` is 0 until `ready-to-show` fires, so a close that arrives
 * while the splash is still loading falls through to an immediate close -
 * there is nothing on screen worth holding.
 */
function closeSplash() {
    if (!splashWindow || splashWindow.isDestroyed()) {
        splashWindow = null;
        return;
    }
    const shownFor = splashShownAt ? Date.now() - splashShownAt : SPLASH_MIN_MS;
    const wait = SPLASH_MIN_MS - shownFor;
    if (wait > 0) {
        const win = splashWindow;
        setTimeout(() => {
            if (!win.isDestroyed()) win.close();
            if (splashWindow === win) splashWindow = null;
        }, wait).unref?.();
        return;
    }
    splashWindow.close();
    splashWindow = null;
}

function showWindow() {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    mainWindow.show();
    mainWindow.focus();
}

function createTray() {
    let icon = null;
    try {
        icon = nativeImage.createFromPath(ICON_PATH);
        if (icon.isEmpty()) icon = null;
    } catch { /* ignore */ }
    tray = new Tray(icon || nativeImage.createEmpty());
    tray.setToolTip('vcore-workspace - AI Cowork remote share');
    const menu = Menu.buildFromTemplate([
        { label: 'Show', click: showWindow },
        { label: 'Exit', click: () => { quitting = true; app.quit(); } },
    ]);
    tray.setContextMenu(menu);
    tray.on('click', showWindow);
}

// ── IPC handlers ───────────────────────────────────────────────────────────

ipcMain.handle('clipboard:write', (_e, text) => {
    try {
        clipboard.writeText(String(text || ''));
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err.message };
    }
});

ipcMain.handle('config:get', () => {
    const cfg = readConfig();
    const tokens = tokensFromConfig(cfg);
    let runtime = { folder: '', roots: [], allowedRoots: [] };
    try { runtime = getRuntimeInfo(); } catch { /* server module not loaded yet */ }
    return {
        folder: runtime.folder || cfg.folder || '',
        allowedRoots: runtime.allowedRoots || [],
        token: tokens[0] || '',
        tokens,
        port: Number(cfg.port) || DEFAULT_PORT,
        running: !!serverProc,
        autoStart: isAutoStartEnabled(),
        lanIp: getLanIp(),
        // TLS is on by default (server.js); the UI builds https:// URLs unless
        // the config explicitly disables it.
        tls: cfg.tls !== false,
        version: APP_VERSION,
    };
});

/** Live allowed-root list (grows when VCORE registers a picked folder). */
ipcMain.handle('config:roots', () => {
    try {
        const runtime = getRuntimeInfo();
        return { folder: runtime.folder, allowedRoots: runtime.allowedRoots };
    } catch {
        return { folder: '', allowedRoots: [] };
    }
});

ipcMain.handle('app:version', () => APP_VERSION);

/**
 * Self-update for the control panel. The offer comes from VCORE (it rides on
 * the headers VCORE sends to this app); the buttons here only stage and apply
 * it. No credentials cross the bridge - the renderer never sees the token.
 *
 * Two steps on purpose: `update:now` downloads and verifies WITHOUT touching
 * the running app (the panel shows a progress bar), and `update:apply` is the
 * explicit "restart and install" the user presses once it says Ready.
 */
ipcMain.handle('update:info', () => {
    try { return serverModule.getUpdateInfo(); } catch { return { version: APP_VERSION, latestVersion: null, updateAvailable: false, apiUrl: null, update: null }; }
});
ipcMain.handle('update:now', async () => {
    try { return await serverModule.runSelfUpdateNow(); } catch (err) { return { ok: false, error: err && err.message ? err.message : String(err) }; }
});
ipcMain.handle('update:apply', () => {
    try {
        const res = serverModule.applyUpdateNow();
        if (res && res.ok) {
            // The staged build we just started needs this lock. Release it here
            // (it also waits for this PID to disappear before installing).
            try { app.releaseSingleInstanceLock(); } catch { /* not fatal */ }
        }
        return res;
    } catch (err) {
        return { ok: false, error: err && err.message ? err.message : String(err) };
    }
});

ipcMain.handle('autostart:get', () => isAutoStartEnabled());

ipcMain.handle('autostart:set', (evt, enabled) => setAutoStart(!!enabled));

ipcMain.handle('dialog:pick-folder', async () => {
    // On Windows the dialog can fail to show if the window is hidden or not
    // focused. Make sure the window is visible and focused first.
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
    }
    const res = await dialog.showOpenDialog(mainWindow, {
        title: 'Choose the AI Cowork workspace folder',
        properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
});

ipcMain.handle('server:start', async (evt, payload) => {
    const folder = String(payload.folder || '').trim();
    const tokens = normalizeTokens(payload.tokens !== undefined ? payload.tokens : payload.token);
    const port = Number(payload.port) || DEFAULT_PORT;
    // TLS defaults on; persisted so a later app restart serves HTTPS.
    const tls = payload.tls !== false;
    if (!tokens.length) return { ok: false, error: 'Enter at least one token.' };

    // Only a folder that was explicitly provided must exist. VCORE supplies
    // the folder later, per chat, so an empty one is a valid state.
    if (folder && (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory())) {
        return { ok: false, error: 'That folder does not exist: ' + folder };
    }
    // `roots` from the previous session must survive: writeConfig would drop
    // every root VCORE had registered.
    const saved = writeConfig(withTokens({ ...readConfig(), port, folder, tls }, tokens));
    try {
        const r = await startServer({ port, folder, tokens });
        return { ok: r.ok, port: r.port, error: r.error, saved };
    } catch (e) {
        return { ok: false, error: e.message };
    }
});

ipcMain.handle('server:stop', async () => {
    return stopServer();
});

ipcMain.handle('server:status', () => {
    return { running: !!serverProc };
});

// ---- Session: which Windows session is this, and can it be moved? ----------
// Windows exposes audio endpoints PER SESSION. A session living in a
// disconnected RDP window has none, so the browser audio cannot record there.
// Moving the SAME session back to the console fixes that without logging off -
// which is what the Parsec/Sunshine agents get for free by never using RDP.
//
// The session id comes from THIS process, never from $env:SESSIONNAME: tscon
// renames the session to "console" and the environment block of an already
// running process keeps the old name (measured on a Windows test machine).
const SESSION_PROBE = [
    '$sid = (Get-Process -Id ' + process.pid + ').SessionId',
    '$line = @(qwinsta 2>$null) | Where-Object { $_ -match ("\\s+" + $sid + "\\s+") } | Select-Object -First 1',
    '$name = ""',
    '$state = "unknown"',
    'if ($line) {',
    '  $name = (($line.Trim() -split "\\s{2,}")[0]).TrimStart(">")',
    '  if ($line -match "Active") { $state = "Active" }',
    '  elseif ($line -match "Disc") { $state = "Disc" }',
    '  elseif ($line -match "Conn") { $state = "Conn" }',
    '}',
    'Write-Output ($sid.ToString() + "|" + $name + "|" + $state)',
].join('\n');

/**
 * Run a PowerShell snippet and keep stderr as DATA.
 *
 * `execFile` (not a shell string) so the script travels as one argument and
 * nothing in it is re-parsed by cmd.exe.
 */
function psExec(command, timeoutMs) {
    const { execFile } = require('child_process');
    return new Promise((resolve) => {
        execFile(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
            { windowsHide: true, timeout: timeoutMs || 20000 },
            (err, stdout, stderr) => resolve({
                ok: !err,
                out: String(stdout || '').trim(),
                err: String(stderr || '').trim(),
                message: err ? String(err.message || err) : '',
            }),
        );
    });
}

ipcMain.handle('session:info', async () => {
    const r = await psExec(SESSION_PROBE, 15000);
    if (!r.ok) return { ok: false, error: r.err || r.message || 'session probe failed' };
    const parts = r.out.split('|');
    const id = Number(parts[0]);
    return {
        ok: true,
        id: Number.isFinite(id) ? id : 0,
        name: parts[1] || '',
        state: parts[2] || 'unknown',
    };
});

ipcMain.handle('session:reclaim', async () => {
    const info = await psExec(SESSION_PROBE, 15000);
    if (!info.ok) return { ok: false, error: info.err || info.message || 'session probe failed' };
    const parts = info.out.split('|');
    const id = Number(parts[0]);
    const name = parts[1] || '';
    const state = parts[2] || '';
    if (!Number.isFinite(id) || id <= 0) return { ok: false, error: 'Could not read this session id.' };
    if (name === 'console') return { ok: true, note: 'This session already runs on the console.' };
    if (state !== 'Active') return { ok: false, error: 'This session is ' + state + ', not Active.' };

    // tscon needs an Administrator token, so this asks for it ONCE per click.
    // The automatic path (SYSTEM task on Event 24) lives outside the app; see
    // powershell-script/setup-console-reclaim.ps1.
    const command = [
        '$p = Start-Process -FilePath (Join-Path $env:SystemRoot "System32\\tscon.exe") -ArgumentList @("' + id + '", "/dest:console") -Verb RunAs -PassThru -Wait',
        'if (-not $p) { Write-Output "error=no-process"; exit 1 }',
        'Write-Output ("exit=" + $p.ExitCode)',
    ].join('\n');
    const r = await psExec(command, 60000);
    if (!r.ok) {
        const msg = (r.err || r.message || '').trim();
        // Dismissing the UAC prompt is the common case, not a defect.
        if (/cancel|cancelled|canceled|The operation was canceled/i.test(msg)) {
            return { ok: false, error: 'Elevation was declined.' };
        }
        return { ok: false, error: msg || 'tscon could not run.' };
    }
    if (r.out.indexOf('exit=0') === 0) return { ok: true, note: 'Session ' + id + ' moved to the console.' };
    return { ok: false, error: 'tscon returned ' + (r.out || 'no result') };
});

// ---- Session: the AUTOMATIC reclaim task --------------------------------
// The button above only helps while somebody is sitting in this session. What
// keeps the audio alive through the working day is the SYSTEM task in
// powershell-script/setup-console-reclaim.ps1 (TerminalServices Event 24 ->
// tscon), and this build SHIPS that script so no file has to be copied onto the
// machine by hand first.
//
// The task stores the path of the script it runs, so it must NOT point into this
// app's install folder: a portable EXE is replaced by a self-update and even runs
// from a temp directory while it does. The shipped copy is staged in ProgramData,
// where the SYSTEM principal can read it and nothing overwrites it.
const RECLAIM_TASK_NAME = 'VCORE Console Reclaim';
const RECLAIM_TASK_DIR = path.join(process.env.ProgramData || 'C:\\ProgramData', 'VCORE');
const RECLAIM_TASK_SCRIPT = path.join(RECLAIM_TASK_DIR, 'console-reclaim.ps1');

/** The script as shipped (extraResources), or the repo copy when running from source. */
function reclaimScriptSource() {
    const packaged = path.join(process.resourcesPath || APP_DIR, 'powershell-script', 'setup-console-reclaim.ps1');
    if (fs.existsSync(packaged)) return packaged;
    const repo = path.resolve(APP_DIR, '..', '..', '..', 'powershell-script', 'setup-console-reclaim.ps1');
    return fs.existsSync(repo) ? repo : null;
}

/**
 * Is the task registered?
 *
 * A SYSTEM task grants no read access to an ordinary user, so `schtasks /query`
 * answering "Access is denied" MEANS REGISTERED - the same distinction the
 * script's own -Status makes. Any other failure is "not installed".
 */
async function reclaimTaskInstalled() {
    const r = await psExec("schtasks /query /tn '" + RECLAIM_TASK_NAME + "' /fo list", 15000);
    if (r.ok) return true;
    return /Access is denied/i.test(r.err + ' ' + r.out + ' ' + r.message);
}

ipcMain.handle('session:reclaim-task-status', async () => {
    try {
        return { ok: true, installed: await reclaimTaskInstalled() };
    } catch (err) {
        return { ok: false, error: String(err && err.message ? err.message : err) };
    }
});

ipcMain.handle('session:reclaim-task-setup', async (_event, options) => {
    const remove = !!(options && options.remove);
    const source = reclaimScriptSource();
    if (!source) return { ok: false, error: 'This build carries no reclaim script.' };

    let script = source;
    if (!remove) {
        try {
            fs.mkdirSync(RECLAIM_TASK_DIR, { recursive: true });
            fs.copyFileSync(source, RECLAIM_TASK_SCRIPT);
            script = RECLAIM_TASK_SCRIPT;
        } catch (err) {
            return { ok: false, error: 'Could not stage the script: ' + String(err && err.message ? err.message : err) };
        }
    }

    // A SYSTEM task can only be registered by an Administrator, so this asks for
    // it ONCE per click - the same deal as the manual reclaim above.
    const argLine = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + script + '"' + (remove ? ' -Remove' : '');
    const command = [
        // Full path, not "powershell.exe": a packaged app inherits whatever PATH the
        // session had, and Windows PowerShell is not guaranteed to be on it.
        '$ps = Join-Path $env:SystemRoot "System32\\WindowsPowerShell\\v1.0\\powershell.exe"',
        '$p = Start-Process -FilePath $ps -ArgumentList \'' + argLine + '\' -Verb RunAs -PassThru -Wait',
        'if (-not $p) { Write-Output "error=no-process"; exit 1 }',
        'Write-Output ("exit=" + $p.ExitCode)',
    ].join('\n');
    const r = await psExec(command, 180000);
    if (!r.ok) {
        const msg = (r.err || r.message || '').trim();
        if (/cancel|cancelled|canceled|The operation was canceled/i.test(msg)) {
            return { ok: false, error: 'Elevation was declined.' };
        }
        return { ok: false, error: msg || 'the setup could not run.' };
    }
    const match = /exit=(-?\d+)/.exec(r.out);
    const code = match ? Number(match[1]) : NaN;
    if (code === 0) return { ok: true, installed: !remove };
    // 2 is the script's own "not elevated" exit, 3 is schtasks refusing the XML.
    if (code === 2) return { ok: false, error: 'Windows did not grant the elevation the task needs.' };
    return { ok: false, error: 'the setup exited with ' + (Number.isFinite(code) ? code : 'no code') };
});

// ---- Session: the audio capture device ------------------------------------
// "Browser audio" needs a LOOPBACK capture device. Windows has three ways to get
// one, and only the filter this app ships can be installed without an
// administrator and without re-routing the output into a cable - so the Session
// card offers exactly that one. The registry work lives in the main process (the
// renderer has no Node) and touches HKCU only, never HKLM.
ipcMain.handle('audio:capturer-status', async () => audioCapturer.status());
ipcMain.handle('audio:capturer-setup', async () => audioCapturer.install());
ipcMain.handle('audio:capturer-remove', async () => audioCapturer.remove());

// ── Lifecycle ─────────────────────────────────────────────────────────────

/**
 * Startup, split in two so an update hand-over works.
 *
 * The staged build is spawned moments BEFORE the old process calls app.quit(),
 * so at that instant the old process still owns the single-instance lock and is
 * still listening on the port. Taking the lock first would make the new
 * instance quit on the spot (the update would never finish), and binding the
 * port first would push the server onto the next free port (8788). So a process
 * started by an update waits for the previous PID to disappear BEFORE it does
 * anything else.
 */
async function bootstrap() {
    const fromUpdate = !!ADOPT.target;
    if (fromUpdate) await selfUpdate.waitForExit(ADOPT.pid, 120_000);

    const gotLock = app.requestSingleInstanceLock();
    if (!gotLock) {
        app.quit();
        return;
    }

    app.on('second-instance', () => {
        showWindow();
    });

    app.whenReady().then(async () => {
        const isAutoStartLaunch = process.argv.includes('--autostart');

        // On Windows sign-in launch, start hidden in the tray - the tray menu
        // still lets the user Show / Exit.
        createTray();
        // The launcher exports PORTABLE_EXECUTABLE_FILE as the real outer EXE,
        // so repair any Run entry that an earlier build left pointing at a
        // throwaway temp/cache copy (idempotent on every start).
        repairAutoStart();
        if (!isAutoStartLaunch) {
            createSplash();
            createWindow();
            // Safety net: if the renderer never fires ready-to-show (a thrown
            // error in index.html, a stalled paint), the splash must not stay
            // on screen forever. 10s is well past a normal cold start.
            setTimeout(() => {
                closeSplash();
                if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) mainWindow.show();
            }, 10000).unref?.();
        }

        // Auto-start sharing if a token already exists. A folder is NOT
        // required any more: VCORE picks one per chat, and the app should come
        // up listening (token-only) so that first pick can even happen.
        const cfg = readConfig();
        const tokens = tokensFromConfig(cfg);
        if (tokens.length) {
            startServer({ port: Number(cfg.port) || DEFAULT_PORT, folder: cfg.folder || '', tokens })
                .then(() => broadcast('server-started', { port: cfg.port }))
                .catch((err) => console.error('Auto-start failed:', err.message));
        }

        // Only NOW is this build demonstrably able to run: install it over the
        // old EXE. A build that cannot get this far leaves the installation
        // exactly as it was, which is the whole point of doing it this way.
        if (fromUpdate) {
            const result = await selfUpdate.adopt({ target: ADOPT.target, pid: ADOPT.pid });
            broadcast('update:state', selfUpdate.status());
            if (!result.ok) console.error('Self-update not completed:', result.error);
        }

        // Deferred so deleting a previous build's cache never delays paint or
        // the health endpoint the update flow waits for.
        setTimeout(() => cleanStaleWorkspaceCaches(), 10_000).unref?.();
    });

    app.on('window-all-closed', () => {
        // Keep running in the tray.
    });

    app.on('before-quit', () => {
        quitting = true;
        closeSplash();
        if (serverProc) {
            // In-process server: closing the Electron process tears it down.
            try { serverModule.stopServerInProcess(); } catch { /* ignore */ }
        }
    });

    app.on('will-quit', () => {
        // No child process to kill - the server runs in-process and dies
        // with the app automatically.
    });
}

void bootstrap();
