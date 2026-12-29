/**
 * Browser for the remote workspace EXE - Playwright + Chromium running on the
 * machine that actually owns the app under test.
 *
 * Why this lives on the EXE
 * -------------------------
 * The VCORE API already drives a Playwright browser, but that Chromium runs on
 * the API HOST. For a remote workspace that is the wrong network: an app the
 * user is building on their own machine (a dev server on `localhost:5173`, an
 * intranet page, a service bound to their LAN) is unreachable from the server.
 * The EXE answers instead, so the browser sits next to the code.
 *
 * The live view still reaches the Cowork panel: the EXE streams CDP
 * `Page.startScreencast` JPEG frames over a WebSocket (`/api/browser/ws`), the
 * API proxies them to the browser, and the panel renders them exactly like the
 * server-side browser. So "client-side" costs nothing in visibility.
 *
 * Degradation
 * -----------
 * Playwright is a HEAVY dependency (a driver plus a ~150 MB Chromium). It is
 * loaded LAZILY and its absence is not fatal: the HTTP API keeps working and
 * the browser endpoints answer 501 with a clear message, so an EXE built
 * without the browser still serves files/exec/git/terminal/LSP.
 *
 * Session model
 * -------------
 * One browser per THREAD (the same key the API uses), plus a namespaced key
 * for workflow runs. A session is created on demand by `run`/`open` and
 * reclaimed by the idle sweeper. `storageState` (cookies + localStorage) can
 * be passed in on open and read back on close, which is how per-thread session
 * persistence works in client mode.
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const { spawn } = require('child_process');
const { audit } = require('./audit');
const lazy = require('./lazy-resources');
// Same ffmpeg the renderer uses: bundled in the EXE (resources/ffmpeg), from
// PATH on a headless Linux agent.
const { ffmpegBinary } = require('./motion');

/** Max concurrent browser sessions per EXE process. */
/* A GLOBAL safety valve only: the product has no per-chat profile cap, so this
 * must not get in the way of a user who opens many jars. */
const MAX_SESSIONS = 64;
/** Tabs per SESSION. A page costs memory on the user's machine, so a runaway
 *  agent cannot open an unbounded number of them. */
const MAX_TABS = 12;
/** Idle timeout: a session with no traffic for this long is closed. */
const IDLE_TIMEOUT_MS = 10 * 60 * 1000;
/** Per-action timeout. */
const ACTION_TIMEOUT_MS = 15_000;
/**
 * Actions that already race a JS dialog themselves and can answer it in the
 * same call (`acceptDialog`), so the step loop must not wrap them again.
 */
const DIALOG_AWARE_ACTIONS = new Set(['click', 'press', 'dialog']);
/** Total budget for one `run` call. */
const DEFAULT_TOTAL_TIMEOUT_MS = 60_000;
const MAX_TOTAL_TIMEOUT_MS = 120_000;
/** Max steps in one `run` call. */
const MAX_STEPS = 50;
/** Max characters returned by an extract/snapshot/html step. */
const MAX_EXTRACT_CHARS = (() => {
    const n = Number(process.env.COWORK_BROWSER_EXTRACT_MAX_CHARS);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 12_000;
})();
/**
 * Max bytes buffered for a WS client that is not reading.
 *
 * This is a FRESHNESS budget, not a memory limit. 1 MB of JPEG (about four
 * 70 KB frames) was a QUEUE the user feels: a panel that cannot decode at the
 * producer's rate filled it and every frame then arrived ~1.2 s late, which
 * reads as "the remote browser is much laggier than local". 256 KB keeps the
 * worst case near ~250-350 ms and simply drops what cannot be delivered on
 * time - a stale picture is worse than a skipped one.
 */
const MAX_BUFFERED_BYTES = 256 * 1024;

/**
 * Screencast quality presets, chosen from the panel.
 *
 * `standard` is the DEFAULT and is the ORIGINAL setting (q70 / 1280x800, the
 * lowest bandwidth). `high` and `ultra` trade bytes for sharper small text.
 * Mirrors SCREENCAST_PRESETS in the API's cowork-browser.service.ts.
 */
const SCREENCAST_PRESETS = {
    low: { quality: 55, maxWidth: 960, maxHeight: 600 },
    standard: { quality: 70, maxWidth: 1280, maxHeight: 800 },
    high: { quality: 85, maxWidth: 1920, maxHeight: 1200 },
    ultra: { quality: 92, maxWidth: 2560, maxHeight: 1600 },
};
/** Resolve a preset name to its options (unknown -> standard). */
function screencastOpts(preset) {
    return Object.prototype.hasOwnProperty.call(SCREENCAST_PRESETS, preset)
        ? SCREENCAST_PRESETS[preset]
        : SCREENCAST_PRESETS.standard;
}

/**
 * Live-view frame rate: 30, not 60 - mirrors SCREENCAST_FPS in the API's
 * cowork-browser.service.ts. A frame costs three times (encode, transport,
 * decode+paint) and at 60 fps a slow consumer fell behind for good; 30 halves
 * every one of those costs and is the interval the whole stream is paced on.
 */
const SCREENCAST_FPS = 30;
const SCREENCAST_INTERVAL_MS = Math.round(1000 / SCREENCAST_FPS);
/** CDP `everyNthFrame` that turns a ~60Hz compositor into ~SCREENCAST_FPS. */
const SCREENCAST_EVERY_NTH = Math.max(1, Math.round(60 / SCREENCAST_FPS));

/**
 * Frame rate of a REMOTE stream, per session.
 *
 * 30 is the default and stays the default: every frame is paid for four times
 * (encode JPEG here, transport, decode, paint), and on a thin link 60 makes all
 * four twice as expensive. 60 is the "high performance" switch the panel offers
 * - the SAME screencast, with no frame dropped by `everyNthFrame` and a pacer
 * twice as fast, which is what makes scrolling and video look native on a LAN.
 *
 * The rate lives on the SESSION and can be changed while streaming, but CDP
 * fixes `everyNthFrame` when the screencast STARTS - so a change restarts it,
 * exactly like the quality preset.
 */
const SCREENCAST_FPS_MIN = 10;
const SCREENCAST_FPS_MAX = 60;

function clampScreencastFps(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return SCREENCAST_FPS;
    return Math.min(SCREENCAST_FPS_MAX, Math.max(SCREENCAST_FPS_MIN, Math.round(n)));
}

function screencastFpsOf(session) {
    return clampScreencastFps(session && session.screencastFps);
}

/** Pace interval + CDP frame stride for a rate (a ~60Hz compositor feeds it). */
function screencastPacing(fps) {
    // SCREENCAST_INTERVAL_MS / SCREENCAST_EVERY_NTH stay the authority for the
    // default rate, so the constants and the computed values cannot drift.
    const intervalMs = fps === SCREENCAST_FPS ? SCREENCAST_INTERVAL_MS : Math.round(1000 / fps);
    const everyNthFrame = fps === SCREENCAST_FPS ? SCREENCAST_EVERY_NTH : Math.max(1, Math.round(60 / fps));
    return { intervalMs, everyNthFrame };
}

/**
 * Paces screencast frames to a fixed rate, keeping only the NEWEST one.
 *
 * FLOW CONTROL: the CDP frame is ACKed only when it is actually sent (or
 * dropped as superseded), so Chromium produces the next one at OUR pace
 * instead of filling a socket nobody drains - the noVNC rule ("make sure the
 * client doesn't get updates faster than it has time to process them").
 * LATEST-WINS: a superseded frame is worthless; a fresh picture late is worse
 * than dropping the stale one (Sunshine's variable frame rate).
 */
class FramePacer {
    constructor(intervalMs) {
        this.intervalMs = intervalMs;
        this.pending = null;
        this.timer = null;
        this.last = 0;
    }
    /** Offer a frame; it is sent at the next slot, or dropped if a newer wins. */
    push(frame) {
        if (this.pending) {
            try { this.pending.ack(); } catch { /* detached */ }
        }
        this.pending = frame;
        if (this.timer) return;
        const wait = Math.max(0, this.intervalMs - (Date.now() - this.last));
        this.timer = setTimeout(() => this.flush(), wait);
        if (typeof this.timer.unref === 'function') this.timer.unref();
    }
    dispose() {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        // A pending frame must be ACKed before it is dropped: Chromium holds the
        // whole stream (and throttles the tab) until the frame it produced is
        // acked, so tearing a screencast down on a frame boundary used to leave
        // one frame unacked. `push` already acks a superseded frame for the same
        // reason.
        if (this.pending) {
            try { this.pending.ack(); } catch { /* detached */ }
        }
        this.pending = null;
    }
    flush() {
        this.timer = null;
        const frame = this.pending;
        this.pending = null;
        if (!frame) return;
        this.last = Date.now();
        try {
            frame.send();
        } catch {
            try { frame.ack(); } catch { /* detached */ }
        }
    }
}

/**
 * In-page `<select>` shim (init script, runs in every page/frame).
 *
 * The browser runs HEADLESS, and a native `<select>` dropdown is an OS/Chromium
 * POPUP widget that is NOT part of the page render - so it never appears in the
 * CDP screencast. The user clicks the combobox, Chromium opens its (invisible)
 * popup, and the panel shows nothing. Every remote/streamed browser hits this;
 * it is not specific to VCORE.
 *
 * Fix: intercept the forwarded mousedown on a `<select>` and render the options
 * as an ordinary in-page list, which IS captured by the screencast and IS
 * clickable via forwarded mouse coordinates. Choosing an option sets
 * `selectedIndex` and fires `input` + `change`, so the page behaves exactly as
 * if the native popup had been used.
 *
 * The native `<select>` element is left in place (its CLOSED state renders fine
 * in the screencast), so form submission, `form.elements` reads and a site's own
 * programmatic changes keep working. Only `multiple`/`size>1` list-boxes and
 * disabled selects are left alone.
 *
 * Must stay in sync with the same shim in the API's local browser
 * (`cowork-browser.service.ts`, `SELECT_SHIM_INIT`).
 */
function selectShimInit() {
    if (window.__vcSelectShim) return;
    window.__vcSelectShim = true;
    var openSel = null;
    var openList = null;

    function closeList() {
        if (openList && openList.parentNode) openList.parentNode.removeChild(openList);
        if (openSel) openSel.removeAttribute('data-vc-open');
        openList = null;
        openSel = null;
    }

    function isDropdown(sel) {
        return !!sel && !sel.disabled && !sel.multiple && (!sel.size || sel.size <= 1);
    }

    function labelOf(o) {
        return String(o.label || o.textContent || o.value || '').replace(/\s+/g, ' ').trim();
    }

    function build(sel) {
        var r = sel.getBoundingClientRect();
        var width = Math.max(r.width, 140);
        var left = Math.max(0, Math.min(r.left, (window.innerWidth || 0) - width - 4));
        var list = document.createElement('div');
        list.setAttribute('data-vc-select-list', '1');
        list.style.cssText = 'position:fixed;left:' + left + 'px;top:' + r.bottom + 'px;'
            + 'min-width:' + width + 'px;max-height:280px;overflow-y:auto;z-index:2147483647;'
            + 'background:#ffffff;color:#111827;border:1px solid #d1d5db;border-radius:8px;'
            + 'box-shadow:0 10px 30px rgba(0,0,0,.25);'
            + 'font:13px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;padding:4px 0';
        var opts = Array.prototype.slice.call(sel.options || []);
        if (!opts.length) return null;
        var lastGroup = null;
        opts.forEach(function (o, i) {
            var parent = o.parentNode;
            var group = parent && parent.tagName === 'OPTGROUP' ? (parent.getAttribute('label') || '') : null;
            if (group && group !== lastGroup) {
                var head = document.createElement('div');
                head.textContent = group;
                head.style.cssText = 'padding:6px 12px 2px;font-size:11px;font-weight:600;color:#6b7280;text-transform:uppercase;letter-spacing:.04em';
                list.appendChild(head);
                lastGroup = group;
            }
            var row = document.createElement('div');
            row.setAttribute('data-vc-option', String(i));
            row.textContent = labelOf(o) || ' ';
            row.style.cssText = 'padding:6px 12px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis'
                + (o.selected ? ';background:#eff6ff;font-weight:600' : '')
                + (o.disabled ? ';color:#9ca3af;cursor:default' : '');
            if (!o.disabled) {
                row.addEventListener('mouseenter', function () { row.style.background = '#f3f4f6'; });
                row.addEventListener('mouseleave', function () { row.style.background = o.selected ? '#eff6ff' : 'transparent'; });
            }
            list.appendChild(row);
        });
        return list;
    }

    function choose(sel, index) {
        var o = sel.options[index];
        if (!o || o.disabled) return;
        sel.selectedIndex = index;
        sel.dispatchEvent(new Event('input', { bubbles: true }));
        sel.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function toggle(sel) {
        if (openSel === sel) { closeList(); return; }
        closeList();
        var list = build(sel);
        if (!list) return;
        openSel = sel;
        sel.setAttribute('data-vc-open', '1');
        openList = list;
        (document.body || document.documentElement).appendChild(list);
    }

    // mousedown opens/toggles; a forwarded click is mousedown+mouseup+click, so
    // handling open here (and option choice on click) never double-toggles.
    document.addEventListener('mousedown', function (e) {
        var t = e.target;
        if (!t || !t.closest) return;
        if (openList && t.closest('[data-vc-select-list]')) return; // row: handled on click
        var sel = t.closest('select');
        if (sel && isDropdown(sel)) {
            e.preventDefault();
            e.stopPropagation();
            toggle(sel);
            return;
        }
        if (openList) closeList();
    }, true);

    document.addEventListener('click', function (e) {
        var t = e.target;
        if (!t || !t.closest) { if (openList) closeList(); return; }
        var list = t.closest('[data-vc-select-list]');
        if (list && list === openList) {
            e.preventDefault();
            e.stopPropagation();
            var row = t.closest('[data-vc-option]');
            if (row && openSel) choose(openSel, Number(row.getAttribute('data-vc-option')));
            closeList();
            return;
        }
        var sel = t.closest('select');
        if (sel && isDropdown(sel)) { e.preventDefault(); e.stopPropagation(); return; }
        if (openList) closeList();
    }, true);

    document.addEventListener('keydown', function (e) {
        if (openList && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeList(); }
    }, true);
    window.addEventListener('resize', function () { if (openList) closeList(); }, true);
    window.addEventListener('scroll', function () { if (openList) closeList(); }, true);
}

/**
 * FULLSCREEN IS CSS HERE, NOT A REAL FULLSCREEN.
 *
 * A real `requestFullscreen()` moves the page onto another compositor surface
 * and the CDP screencast does not follow it: measured on this runtime, frames
 * stop the very moment the page enters fullscreen, so the panel freezes on the
 * last picture and every click after it maps to a frame that no longer matches
 * the page. The panel IS the screen, so fullscreen means "the element fills the
 * viewport": same surface, same frame size, same coordinates, while the page
 * still believes it is fullscreen (`document.fullscreenElement`,
 * `fullscreenchange`, Esc to leave).
 *
 * Mirrors `FULLSCREEN_SHIM_INIT` in `cowork-browser.service.ts`; the two
 * runtimes cannot share a module, so keep them in sync.
 */
function fullscreenShimInit() {
    if (window.__vcFullscreenShim) return;
    window.__vcFullscreenShim = true;

    var active = null;
    var savedStyle = null;
    var savedOverflow = '';

    function live() {
        // A navigation detaches the element without telling us.
        if (active && !active.isConnected) {
            active = null;
            savedStyle = null;
        }
        return active;
    }

    function announce() {
        var names = ['fullscreenchange', 'webkitfullscreenchange'];
        for (var i = 0; i < names.length; i += 1) {
            try { document.dispatchEvent(new Event(names[i], { bubbles: true })); } catch { /* old engine */ }
        }
    }

    function enter(el) {
        if (live()) return;
        if (!el || el.nodeType !== 1) return;
        active = el;
        savedStyle = el.getAttribute('style');
        savedOverflow = document.documentElement.style.overflow;
        document.documentElement.style.overflow = 'hidden';
        el.setAttribute('data-vc-fullscreen', '1');
        var css = {
            position: 'fixed', top: '0', left: '0', right: '0', bottom: '0',
            width: '100%', height: '100%', 'max-width': 'none', 'max-height': 'none',
            margin: '0', padding: '0', 'z-index': '2147483647', background: '#000',
        };
        for (var k in css) {
            if (Object.prototype.hasOwnProperty.call(css, k)) el.style.setProperty(k, css[k], 'important');
        }
        announce();
    }

    function leave() {
        var el = live();
        if (!el) return;
        active = null;
        if (savedStyle === null || savedStyle === undefined) el.removeAttribute('style');
        else el.setAttribute('style', savedStyle);
        savedStyle = null;
        el.removeAttribute('data-vc-fullscreen');
        document.documentElement.style.overflow = savedOverflow || '';
        announce();
    }

    function request() { enter(this); return Promise.resolve(); }
    var proto = Element.prototype;
    var reqs = ['requestFullscreen', 'webkitRequestFullscreen', 'webkitRequestFullScreen', 'mozRequestFullScreen', 'msRequestFullscreen'];
    for (var i = 0; i < reqs.length; i += 1) {
        try { Object.defineProperty(proto, reqs[i], { configurable: true, writable: true, value: request }); } catch { /* frozen */ }
    }
    var exits = ['exitFullscreen', 'webkitExitFullscreen', 'webkitCancelFullScreen', 'mozCancelFullScreen', 'msExitFullscreen'];
    for (var j = 0; j < exits.length; j += 1) {
        try {
            Object.defineProperty(document, exits[j], {
                configurable: true,
                writable: true,
                value: function () { leave(); return Promise.resolve(); },
            });
        } catch { /* frozen */ }
    }
    function defineGetter(name, getter) {
        // An own property on document shadows the prototype accessor.
        try { Object.defineProperty(document, name, { configurable: true, get: getter }); } catch { /* frozen */ }
    }
    var elementNames = ['fullscreenElement', 'webkitFullscreenElement', 'webkitCurrentFullScreenElement'];
    for (var a = 0; a < elementNames.length; a += 1) {
        defineGetter(elementNames[a], function () { return live(); });
    }
    var flagNames = ['fullscreenEnabled', 'webkitFullscreenEnabled'];
    for (var b = 0; b < flagNames.length; b += 1) {
        defineGetter(flagNames[b], function () { return true; });
    }
    // A real browser leaves fullscreen on Esc, so the page keeps getting the
    // same contract (and the player stops eating the key).
    document.addEventListener('keydown', function (e) {
        if (live() && (e.key === 'Escape' || e.keyCode === 27)) {
            e.preventDefault();
            e.stopPropagation();
            leave();
        }
    }, true);
}

let playwrightModule = null;
let playwrightLoadError = null;
// patchright is a patched, undetected Playwright (drop-in). Preferred when
// present: it fixes the CDP Runtime.enable leak and the automation flags that
// Google reads as "This browser or app may not be secure".
let patchrightModule = null;
let patchrightLoadError = null;

/**
 * Point Playwright at the Chromium bundled next to the EXE.
 *
 * A portable EXE unpacks to a temp dir on every launch, so a browser
 * downloaded into the user's profile (`%LOCALAPPDATA%\ms-playwright`) would
 * either be missing on a fresh machine or re-downloaded on every run. The
 * build ships Chromium under `resources/ms-playwright` instead, and
 * `PLAYWRIGHT_BROWSERS_PATH` must be set BEFORE playwright is required (it
 * reads the env var at module load).
 *
 * Only set when the folder actually exists - a dev run (`node server.js`)
 * keeps using the normal per-user cache.
 */
function configureBrowsersPath() {
    if (process.env.PLAYWRIGHT_BROWSERS_PATH) return;
    // SSH agent bundle: Chromium ships next to server.js (agent-full). This is
    // not Electron, so there is no process.resourcesPath to rely on.
    try {
        const bundledAgent = require('path').join(__dirname, 'vendor', 'ms-playwright');
        if (require('fs').existsSync(bundledAgent)) {
            process.env.PLAYWRIGHT_BROWSERS_PATH = bundledAgent;
            return;
        }
    } catch { /* not the agent bundle */ }
    try {
        // Electron: process.resourcesPath points at the unpacked resources dir.
        const resources = process.resourcesPath;
        if (!resources) return;
        const bundled = require('path').join(resources, 'ms-playwright');
        // The portable launcher unpacks Chromium lazily on the first launch.
        // The env var must still be pointed at its future cache location NOW,
        // because Playwright reads it when this module is first required (the
        // startup capability probe does that before any browser is launched).
        if (lazy.isBundled('ms-playwright') || require('fs').existsSync(bundled)) {
            process.env.PLAYWRIGHT_BROWSERS_PATH = bundled;
        }
    } catch { /* not Electron / no bundled browsers - use the default cache */ }
}

/** Lazily require playwright (a heavy dep - never load it at startup). */
function loadPlaywright() {
    if (playwrightModule || playwrightLoadError) return playwrightModule;
    try {
        configureBrowsersPath();
        // eslint-disable-next-line global-require
        playwrightModule = require('playwright');
    } catch (e) {
        playwrightLoadError = e;
    }
    return playwrightModule;
}

/** True when Playwright is available in this build. */
function browserAvailable() {
    return !!loadPatchright() || !!loadPlaywright();
}

/**
 * True when the bundled browser can actually RUN here.
 *
 * `browserAvailable()` only proves the driver module loaded. Chromium itself is
 * a native binary: on a Linux host without `libnss3` and friends it exits
 * immediately, and the launch error is buried under a 40-line command line. One
 * `--version` probe, cached, answers it honestly (the panel then offers
 * "Check browser libraries").
 */
let browserProbe = null;

/**
 * Every folder a browser could live in, most specific first.
 *
 * `PLAYWRIGHT_BROWSERS_PATH` is the bundled root (set from the unpacked EXE),
 * `vendor/` is the SSH agent bundle, and the per-user cache is the machine's own
 * installation - which is what saves a build that shipped one of the two
 * Chromium builds but not the other.
 */
function browserRoots() {
    const path = require('path');
    const os = require('os');
    const roots = [];
    if (process.env.PLAYWRIGHT_BROWSERS_PATH) roots.push(process.env.PLAYWRIGHT_BROWSERS_PATH);
    roots.push(path.join(__dirname, 'vendor', 'ms-playwright'));
    if (process.platform === 'win32') {
        if (process.env.LOCALAPPDATA) roots.push(path.join(process.env.LOCALAPPDATA, 'ms-playwright'));
    } else if (process.platform === 'darwin') {
        roots.push(path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'));
    } else {
        roots.push(path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'ms-playwright'));
    }
    return roots;
}

/**
 * Find a browser binary by folder PREFIX, ignoring the revision.
 *
 * Playwright resolves the path for the exact revision it expects, so a bundle
 * whose `chromium_headless_shell-<rev>` folder exists but is EMPTY fails with
 * "Executable doesn't exist at ...\chromium_headless_shell-<rev>\...". That is
 * exactly what shipped once, so we resolve it ourselves and hand Playwright an
 * `executablePath` it cannot get wrong.
 */
function findBrowserBinary(prefix, subdirs, exeName) {
    const path = require('path');
    for (const root of browserRoots()) {
        let names = [];
        try { names = fs.readdirSync(root); } catch { continue; }
        // Newest revision first, so a machine with two builds uses the current one.
        for (const name of names.sort().reverse()) {
            if (!name.startsWith(prefix)) continue;
            for (const sub of subdirs) {
                const candidate = path.join(root, name, sub, exeName);
                if (fs.existsSync(candidate)) return candidate;
            }
            const direct = path.join(root, name, exeName);
            if (fs.existsSync(direct)) return direct;
        }
    }
    return null;
}

/** The headless-shell binary `chromium.launch({ headless: true })` should use. */
function headlessShellBinary() {
    const win = process.platform === 'win32';
    const mac = process.platform === 'darwin';
    const subs = win
        ? ['chrome-headless-shell-win64']
        : mac
            ? ['chrome-headless-shell-mac-x64', 'chrome-headless-shell-mac-arm64']
            : ['chrome-headless-shell-linux64', 'chrome-headless-shell-linux-arm64'];
    return findBrowserBinary('chromium_headless_shell-', subs, 'chrome-headless-shell' + (win ? '.exe' : ''));
}

/** The FULL Chromium binary, for a host that has no headless shell. */
function fullChromiumBinary() {
    const win = process.platform === 'win32';
    const mac = process.platform === 'darwin';
    const subs = win
        ? ['chrome-win64', 'chrome-win']
        : mac
            ? ['chrome-mac-x64', 'chrome-mac-arm64', 'chrome-mac']
            : ['chrome-linux64', 'chrome-linux'];
    return findBrowserBinary('chromium-', subs, 'chrome' + (win ? '.exe' : ''));
}

/** Drop the cached probe (after dependencies were installed). */
function resetBrowserProbe() {
    browserProbe = null;
}

/** `command -v` on POSIX; false on Windows (never used there). */
function commandExists(cmd) {
    if (process.platform === 'win32') return false;
    try {
        return require('child_process').spawnSync('sh', ['-c', 'command -v ' + cmd], { timeout: 3000, stdio: 'ignore' }).status === 0;
    } catch {
        return false;
    }
}

/** Real Google Chrome (patchright's `channel: 'chrome'` needs it). */
function chromeInstalled() {
    if (process.platform === 'win32') {
        const fs = require('fs');
        const path = require('path');
        const env = process.env;
        const candidates = [
            env.PROGRAMFILES && path.join(env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            env['PROGRAMFILES(X86)'] && path.join(env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
            env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ].filter(Boolean);
        return candidates.some((p) => {
            try { return fs.existsSync(p); } catch { return false; }
        });
    }
    return commandExists('google-chrome') || commandExists('google-chrome-stable');
}

/**
 * Stealth is possible when patchright + real Chrome exist, and on Linux also a
 * virtual display (Xvfb): the mode launches HEADED Chrome, so a headless server
 * needs a display server even though nobody looks at it.
 */
function stealthPossible() {
    if (!loadPatchright()) return false;
    // The desktop EXE is Electron: it runs inside the user's interactive session,
    // so a headed Chrome works. A plain-node agent (SSH) on Windows runs under
    // sshd in session 0, with no desktop - never offer stealth there.
    if (process.platform === 'win32') return !!process.versions.electron && chromeInstalled();
    if (process.platform !== 'linux') return true;
    return chromeInstalled() && commandExists('Xvfb');
}

let xvfb = null; // { proc, display, number }
let stealthSessions = 0;

function xSocket(number) {
    return fs.existsSync('/tmp/.X11-unix/X' + number);
}

/** Start (or reuse) a virtual display for headed Chrome on a headless host. */
async function ensureVirtualDisplay() {
    if (process.platform !== 'linux') return null;
    if (process.env.DISPLAY) return process.env.DISPLAY;
    if (xvfb && xvfb.proc && xvfb.proc.exitCode === null) return xvfb.display;
    let number = 99;
    while (number < 120 && xSocket(number)) number++;
    const display = ':' + number;
    const proc = require('child_process').spawn(
        'Xvfb',
        [display, '-screen', '0', '1920x1080x24', '-nolisten', 'tcp'],
        { stdio: 'ignore', detached: true },
    );
    proc.on('error', (e) => console.warn('[vcore-workspace] Xvfb failed to start: ' + e.message));
    try { proc.unref(); } catch { /* ignore */ }
    xvfb = { proc, display, number };
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
        if (xSocket(number)) return display;
        if (proc.exitCode !== null) break;
        await new Promise((r) => setTimeout(r, 75));
    }
    throw Object.assign(new Error('Could not start Xvfb on ' + display + '. Is the "xvfb" package installed?'), { status: 500 });
}

/** Stop the virtual display once the last stealth browser is gone. */
function releaseVirtualDisplay() {
    stealthSessions = Math.max(0, stealthSessions - 1);
    if (stealthSessions > 0 || !xvfb) return;
    try { xvfb.proc.kill(); } catch { /* gone */ }
    xvfb = null;
}

function browserWorks() {
    if (browserProbe !== null) return browserProbe;
    if (!browserAvailable()) { browserProbe = false; return browserProbe; }
    try {
        // Shell OR full build: the launch path falls back to the full Chromium
        // when a build shipped an empty shell folder, so reporting "unavailable"
        // for that shape would contradict a launch that actually works.
        const exe = headlessShellBinary() || fullChromiumBinary();
        if (!exe) {
            // Portable builds unpack the bundled browser lazily on first use.
            // It is complete and runnable (the launcher verifies the archive),
            // it just is not on disk yet - do not unpack it from /health.
            if (lazy.isBundled('ms-playwright')) {
                browserProbe = stealthPossible() ? 'stealth+headless' : 'headless';
                return browserProbe;
            }
            browserProbe = false;
            console.warn('[vcore-workspace] browser: no Chromium found in this build');
            return browserProbe;
        }
        // Capability = "the bundle is complete and runnable", NOT "a spawn just
        // succeeded". Probing with a spawn was fragile: the first run on a cold
        // page cache could exceed the timeout and cache a false negative for the
        // whole process, while the same binary ran fine seconds later (which is
        // exactly what "all libraries present, Browser off" looked like).
        // Missing system libraries are diagnosed by "Browser setup" (--version +
        // ldd) and by the launch error, which names the library.
        fs.accessSync(exe, fs.constants.X_OK);
        browserProbe = stealthPossible() ? 'stealth+headless' : 'headless';
    } catch (e) {
        browserProbe = false;
        console.warn('[vcore-workspace] browser: headless shell missing or not executable: ' + (e && e.message));
    }
    return browserProbe;
}

/**
 * Turn Playwright's launch failure into something actionable.
 *
 * The real cause is one line from the dynamic loader, buried under the whole
 * Chromium command line; the API truncates the message, so the useful part is
 * often cut off. Name the missing library (and the fix) explicitly.
 */
function chromiumLaunchError(err) {
    const message = String(err && err.message ? err.message : err);
    const missing = /error while loading shared libraries: ([^:\s]+):/.exec(message);
    if (!missing) {
        // A missing BINARY is a packaging bug, not a host problem: say where we
        // looked so the next report is actionable instead of a truncated path.
        if (/Executable doesn't exist|is not found at/i.test(message)) {
            const shell = headlessShellBinary();
            const full = fullChromiumBinary();
            return Object.assign(new Error(
                'Chromium is missing from this build. '
                + (shell || full
                    ? 'Found a browser at ' + (shell || full) + ' but Playwright resolved another path. '
                    : 'No Chromium was found in: ' + browserRoots().join('; ') + '. ')
                + 'First line: ' + (message.split('\n')[0] || message),
            ), { status: 500 });
        }
        return err;
    }
    return Object.assign(new Error(
        `Chromium cannot start: this host is missing the system library "${missing[1]}". ` +
        'Install the browser dependencies as root, e.g. `sudo npx playwright install-deps chromium` ' +
        '(or `sudo apt-get install -y libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libgbm1 libxkbcommon0 libxcomposite1 libxdamage1 libxrandr2 libasound2 libpango-1.0-0 libcairo2`).',
    ), { status: 500 });
}

/** Lazily require patchright (the preferred, undetected driver). */
function loadPatchright() {
    if (patchrightModule || patchrightLoadError) return patchrightModule;
    try {
        // eslint-disable-next-line global-require
        patchrightModule = require('patchright');
    } catch (e) {
        patchrightLoadError = e;
    }
    return patchrightModule;
}

/** Clip a string to a max length. */
function clip(s, max = MAX_EXTRACT_CHARS) {
    if (!s) return s;
    if (s.length <= max) return s;
    return s.slice(0, max) + `\n...[truncated ${s.length - max} chars]`;
}

/**
 * Navigate a page, tolerating a URL typed WITHOUT a scheme the way a browser's
 * address bar does.
 *
 * A bare host (`example-host:4000`) is ambiguous - it may be served over http OR
 * https. The old code always prefixed `https://`, so an http-only dev/LAN
 * server failed with `net::ERR_SSL_PROTOCOL_ERROR` and never tried http. Try
 * `http://` FIRST (the common case for localhost / LAN / dev servers), then
 * `https://`. An explicit scheme in the input is respected verbatim, and a real
 * HTTP response (even 4xx/5xx) counts as success - only a transport/protocol
 * failure falls through to the next scheme.
 *
 * @returns the URL actually loaded.
 */
async function gotoWithSchemeFallback(page, rawUrl, timeoutMs, resolveFile) {
    const url = String(rawUrl || '').trim();
    if (!url) throw new Error('url is required');
    // A workspace file the API could not resolve (remote): the API sends a
    // `workspace-file:<rel>` marker because only this machine knows its own
    // absolute workspace paths. Resolve it here to a real file:// URL.
    if (/^workspace-file:/i.test(url)) {
        if (typeof resolveFile !== 'function') throw new Error('workspace file resolution is not available.');
        const rel = url.replace(/^workspace-file:/i, '').replace(/^[/\\]+/, '');
        if (!rel || rel.split(/[\\/]/).includes('..')) throw new Error('Invalid workspace file path.');
        const abs = String(resolveFile(rel) || '');
        if (!abs) throw new Error('Workspace file not found: ' + rel);
        const norm = abs.replace(/\\/g, '/');
        const fileUrl = 'file://' + (norm.startsWith('/') ? '' : '/') + norm;
        await page.goto(fileUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
        return fileUrl;
    }
    const candidates = [];
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
        candidates.push(url);
        // An explicitly wrong scheme still recovers once (https-only input on an
        // http-only server, or vice versa).
        if (/^https:\/\//i.test(url)) candidates.push('http://' + url.slice(8));
        else if (/^http:\/\//i.test(url)) candidates.push('https://' + url.slice(7));
    } else {
        // Bare host: browsers try a transport instead of hard-failing on one.
        // http first (localhost / LAN / dev servers), then https.
        candidates.push('http://' + url, 'https://' + url);
    }
    let lastErr = null;
    for (const target of candidates) {
        try {
            await page.goto(target, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
            return target;
        } catch (e) {
            lastErr = e;
            // Let the failed navigation (and its chrome-error page) settle before
            // the next attempt, otherwise the retry is "interrupted by another
            // navigation to chrome-error://chromewebdata/".
            await new Promise((r) => setTimeout(r, 200));
        }
    }
    throw lastErr || new Error('Navigation failed');
}

/** Playwright `locator.ariaSnapshot()` renders a text accessibility tree. */
async function accessibilitySnapshot(page, selector, opts = {}) {
    try {
        const loc = selector ? page.locator(selector) : page.locator('body');
        // `mode: "ai"` adds `[ref=eN]` ids (and iframe snapshots) so the model
        // can act on a stable ref instead of guessing a CSS selector. Older
        // Playwright builds ignore/refuse the option - fall back to the plain
        // snapshot rather than dropping to page text.
        try {
            const snap = await loc.ariaSnapshot({
                mode: 'ai',
                ...(opts.boxes === true ? { boxes: true } : {}),
                ...(Number.isFinite(opts.depth) && opts.depth > 0 ? { depth: opts.depth } : {}),
            });
            return String(snap ?? '').trim();
        } catch {
            const snap = await loc.ariaSnapshot();
            return String(snap ?? '').trim();
        }
    } catch {
        const body = await page.evaluate(() => (document.body?.innerText || document.body?.textContent || '').trim());
        return String(body ?? '');
    }
}

/** Headers shown in network details: secrets never reach the model. */
function redactHeaders(headers) {
    const out = {};
    for (const [key, value] of Object.entries(headers || {})) {
        out[key] = /authorization|cookie|token|secret|api[-_]?key/i.test(key) ? '[redacted]' : value;
    }
    return out;
}

/**
 * Attach the browser endpoints to an existing HTTP server.
 *
 * @param {import('http').Server} server
 * @param {() => { tokens: string[], folder: string }} getState
 * @param {(line: string) => void} logLine
 * @param {(ticket: string, pathname: string, key: string) => boolean} redeemTicket
 */
/**
 * Kill the Chrome processes holding ONE of our stealth profile dirs.
 *
 * A stealth browser is a persistent-context Chrome on
 * `~/.vcore-cowork-browser-profile/...`. When the app/EXE restarts, the session
 * is gone but its Chrome CHILD keeps running, so the next launch of that dir
 * fails with "Opening in existing browser session ... profile is already in
 * use". This clears those orphans by matching the COMMAND LINE against the dir -
 * the user's own Chrome uses the DEFAULT profile dir, so it can never match.
 */
function killChromeOnProfileDir(profileDir) {
    if (!profileDir) return;
    const { execFileSync } = require('child_process');
    try {
        if (process.platform === 'win32') {
            // -like match; the dir goes through the environment so its
            // backslashes need no quoting.
            const script = 'Get-CimInstance Win32_Process -Filter "Name=\'chrome.exe\'" '
                + '| Where-Object { $_.CommandLine -like (\'*\' + $env:VCORE_PROFILE_DIR + \'*\') } '
                + '| ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }';
            execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
                env: { ...process.env, VCORE_PROFILE_DIR: profileDir },
                stdio: 'ignore',
                timeout: 15000,
            });
        } else {
            execFileSync('pkill', ['-f', profileDir], { stdio: 'ignore', timeout: 10000 });
        }
    } catch { /* best effort - nothing to kill is fine */ }
}

function attachBrowser(server, getState, logLine, redeemTicket) {
    /** Live sessions, keyed by `threadKey + SEP + profileId` (or `wf:<id>` for
     *  workflow runs). A PROFILE is a full browser session: its own cookies,
     *  localStorage and cache. Two tabs share a jar only when they live in the
     *  same profile. */
    const sessions = new Map();
    /** Which profile each thread key is currently SHOWING (the screencast and
     *  every panel action follow it). */
    const activeProfiles = new Map();
    const DEFAULT_PROFILE = 'default';
    /** `\u0001` cannot appear in a thread key or a sanitized profile id. */
    const PROFILE_SEP = '\u0001';

    function normProfile(id) {
        const clean = String(id ?? '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
        return clean || DEFAULT_PROFILE;
    }
    /**
     * Directory that captures EVERY file this session downloads - agent-driven
     * (`download` step) AND manual clicks in the panel. Playwright's default is
     * a temp dir that vanishes with the context, which is why a manual click
     * "lost" the file; with `downloadsPath` pointed here the file survives and
     * the API pulls it into the chat workspace (`files/.vcore/browser/`).
     * One dir per thread key + profile, created lazily at session launch.
     */
    function downloadsDirFor(key, profile) {
        const safeKey = String(key || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
        const safeProfile = String(profile || DEFAULT_PROFILE).replace(/[^a-zA-Z0-9_-]/g, '_');
        const dir = require('path').join(require('os').homedir(), '.vcore-cowork-browser-downloads', safeKey + '--' + safeProfile);
        try { require('fs').mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
        return dir;
    }
    function sessionId(key, profile) {
        return String(key || '') + PROFILE_SEP + normProfile(profile);
    }
    /** Every live session that serves this thread key. */
    function sessionsFor(key) {
        const prefix = String(key || '') + PROFILE_SEP;
        const out = [];
        for (const [sid, s] of sessions) if (sid.startsWith(prefix)) out.push([sid, s]);
        return out;
    }
    function findSession(key, profile) {
        return sessions.get(sessionId(key, profile));
    }
    function activeProfileOf(key) {
        return activeProfiles.get(String(key || '')) || DEFAULT_PROFILE;
    }
    /** Smallest unused `pN` for this thread - profile ids stay human-sized. */
    function newProfileId(key) {
        const used = new Set(sessionsFor(key).map(([, s]) => s.profileId));
        for (let i = 2; i < 1000; i++) if (!used.has('p' + i)) return 'p' + i;
        return 'p' + Date.now().toString(36);
    }
    /** Per-key serialization of session (re)builds. TWO callers can race the
     *  same key - the panel's `/open` (a mode switch) and the API's mount-time
     *  `/open` or an agent `run` - and a second `launchPersistentContext` on the
     *  same profile dir fails with "Opening in existing browser session ... the
     *  profile is already in use". Chaining per key means the second caller waits
     *  and then REUSES the session the first one built. */
    const keyLocks = new Map();
    /** Safety net: a wedged operation must not block this key FOREVER. After this
     *  long, the queued call proceeds anyway (the profile-lock kill/retry below
     *  then recovers it) instead of hanging every later open/run. */
    const LOCK_WAIT_TIMEOUT_MS = 120000;
    function withKeyLock(key, fn) {
        const prev = keyLocks.get(key) || Promise.resolve();
        const gate = Promise.race([
            prev,
            new Promise((r) => setTimeout(r, LOCK_WAIT_TIMEOUT_MS)),
        ]);
        const run = gate.then(fn, fn);
        // Swallow rejections on the stored chain so one failure cannot wedge it.
        keyLocks.set(key, run.then(() => undefined, () => undefined));
        return run;
    }
    /** Live screencast subscribers, keyed by a random id. */
    const streams = new Map();

    // ── Session helpers ───────────────────────────────────────────────────

    function makeSession() {
        return {
            browser: null,
            context: null,
            page: null,
            pages: [],
            /** Cookie jar this session belongs to. */
            profileId: DEFAULT_PROFILE,
            /** Captures every download (agent + manual) - synced to the workspace. */
            downloadsDir: '',
            /** Who last drove this page: 'agent' | 'user' (panel chip). */
            lastActor: null,
            lastActorAt: 0,
            /** The key (thread id / `wf:<id>`) this session serves. Used to keep
             *  the frame broadcast PER KEY - without it, two live sessions on the
             *  same machine cross-talk (each panel saw the OTHER chat's page). */
            key: '',
            consoleLog: [],
            networkLog: [],
            routes: [],
            pageErrors: [],
            pendingDialog: null,
            /** Info shown to the panel while a dialog waits for an answer. */
            pendingDialogInfo: null,
            /** Two-minute safety valve for an unanswered dialog. */
            dialogTimer: null,
            lastActivityAt: Date.now(),
            visible: false,
            mode: 'headless',
            cdp: null,
            screencastOn: false,
            screencastPreset: 'standard',
            /** Frames per second this session streams at (see SCREENCAST_FPS). */
            screencastFps: SCREENCAST_FPS,
            /** Paces live frames to SCREENCAST_FPS (see FramePacer). */
            screencastPacer: null,
            idleTimer: null,
        };
    }

    function touch(session) {
        session.lastActivityAt = Date.now();
        if (session.idleTimer) clearTimeout(session.idleTimer);
        session.idleTimer = setTimeout(() => {
            if (Date.now() - session.lastActivityAt > IDLE_TIMEOUT_MS) {
                void closeSession(session, 'idle timeout');
            }
        }, IDLE_TIMEOUT_MS + 5_000);
        if (session.idleTimer.unref) session.idleTimer.unref();
    }

    /** Cache the page title on the page object so the SYNC stateOf can report it
     *  (the panel identifies tabs by title, and stateOf cannot await). */
    function refreshTitle(p) {
        if (!p) return;
        try {
            void p.title().then((t) => { p.__vcoreTitle = clip(String(t || ''), 200); }).catch(() => { /* gone */ });
        } catch { /* gone */ }
    }

    function attachListeners(session) {
        const onPage = (p) => {
            // NEVER attach twice: `attachListeners` iterates every page and is
            // called again when a tab is opened, which used to duplicate the
            // console/network entries of the pages that were already hooked.
            if (p.__vcoreHooked) { refreshTitle(p); return; }
            p.__vcoreHooked = true;
            // STEALTH has no init scripts (see `seedContextState`), so the two
            // things they used to do are done here instead, on the live document:
            // the select shim (idempotent, it bails when already installed) and a
            // stored localStorage seed (applied once per origin, then reloaded).
            if (session.mode === 'stealth') {
                p.on('load', () => {
                    void p.evaluate(selectShimInit).catch(() => undefined);
                    void p.evaluate(fullscreenShimInit).catch(() => undefined);
                    void applyPendingStorageSeed(session, p).catch(() => undefined);
                });
                // A headed tab can come out of a navigation DEAF (see
                // `tabTakesInput`), so every main-frame navigation is followed by
                // one cheap probe that re-opens the tab when it has gone silent.
                p.on('framenavigated', (frame) => {
                    try {
                        if (frame && p.mainFrame && frame !== p.mainFrame()) return;
                    } catch { return; }
                    scheduleInputSelfHeal(session, p);
                });
            }
            p.on('console', (msg) => {
                session.consoleLog.push({ level: msg.type() || 'log', text: clip(String(msg.text() || ''), 2_000) });
            });
            p.on('pageerror', (err) => {
                session.pageErrors.push(clip(String(err && err.message ? err.message : err), 2_000));
            });
            p.on('request', (req) => {
                session.networkLog.push({
                    method: req.method() || '',
                    url: String(req.url() || ''),
                    status: null,
                    type: req.resourceType ? req.resourceType() : 'other',
                    headers: redactHeaders(req.headers ? req.headers() : {}),
                });
            });
            p.on('response', (res) => {
                const url = String(res.url() || '');
                const hit = session.networkLog.find((n) => n.url === url && n.status === null);
                const type = res.request && res.request().resourceType ? res.request().resourceType() : 'other';
                const headers = redactHeaders(res.headers ? res.headers() : {});
                if (hit) {
                    hit.status = res.status ? res.status() : null;
                    hit.headers = headers;
                } else {
                    session.networkLog.push({ method: 'GET', url, status: res.status ? res.status() : null, type, headers });
                }
                const row = hit || session.networkLog[session.networkLog.length - 1];
                // Bodies only for XHR/fetch, and capped: enough for debugging
                // without dumping a binary asset into the context.
                if (row && (row.type === 'xhr' || row.type === 'fetch') && row.body === undefined) {
                    row.bodyPromise = res.text().then((text) => {
                        if (typeof text === 'string') row.body = text.slice(0, 20_000);
                    }).catch(() => { /* binary / already consumed */ });
                }
            });
            p.on('requestfailed', (req) => {
                session.networkLog.push({ method: req.method ? req.method() : 'GET', url: String(req.url ? req.url() : ''), status: -1, type: req.resourceType ? req.resourceType() : 'other' });
            });
            // Downloads: Playwright names its own artifact with a GUID, so the
            // real file name MUST come from the event's `suggestedFilename()`
            // (that is why a bare `downloadsPath` produced UUID files). Saving
            // through `saveAs` is also what gives the panel a progress list.
            p.on('download', (dl) => {
                const entry = {
                    id: 'dl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
                    name: '',
                    suggested: '',
                    url: (() => { try { return String(dl.url() || ''); } catch { return ''; } })(),
                    state: 'downloading',
                    startedAt: Date.now(),
                    finishedAt: 0,
                    sizeBytes: 0,
                    error: '',
                };
                session.downloads = session.downloads || [];
                session.downloads.push(entry);
                if (session.downloads.length > 50) session.downloads.shift();
                // Keep the live handle so the panel's Stop can cancel it.
                entry.__dl = dl;
                void (async () => {
                    try {
                        const suggested = String(dl.suggestedFilename() || '').trim();
                        entry.suggested = suggested;
                        const dir = session.downloadsDir || downloadsDirFor(session.key, session.profileId);
                        require('fs').mkdirSync(dir, { recursive: true });
                        const base = sanitizeDownloadName(suggested || ('download-' + entry.id));
                        const dest = uniquePath(dir, base);
                        // A big file must not fight the live view for the CDP pipe:
                        // the screencast is paused while any download runs (it is
                        // resumed afterwards). Without this a 100MB download made
                        // the panel feel frozen - frames and clicks share the same
                        // CDP connection.
                        session.downloadingCount = (session.downloadingCount || 0) + 1;
                        if (session.downloadingCount === 1 && session.screencastOn) {
                            // `disableScreencast` also detaches CDP, so the resume
                            // below creates a fresh session (a stopped one cannot
                            // simply be restarted on the old handle).
                            try { await disableScreencast(session); } catch { /* detached */ }
                        }
                        // Prefer a RENAME of Playwright's own artifact (no second
                        // full copy); fall back to saveAs when it is on another
                        // volume.
                        let moved = false;
                        try {
                            const tmp = await dl.path();
                            if (tmp) {
                                try { require('fs').renameSync(tmp, dest); moved = true; } catch { moved = false; }
                            }
                        } catch { /* streamed / no path */ }
                        if (!moved) await dl.saveAs(dest);
                        const st = require('fs').statSync(dest);
                        entry.name = require('path').basename(dest);
                        entry.sizeBytes = st.size;
                        entry.state = 'completed';
                        entry.finishedAt = Date.now();
                        touch(session);
                    } catch (err) {
                        entry.state = 'failed';
                        entry.error = clip(String(err && err.message ? err.message : err), 300);
                        entry.finishedAt = Date.now();
                    } finally {
                        session.downloadingCount = Math.max(0, (session.downloadingCount || 1) - 1);
                        if (session.downloadingCount === 0 && session.screencastOn && session.page) {
                            void enableScreencast(session).catch(() => undefined);
                        }
                    }
                })();
            });
            // Keep the tab label fresh; a SPA renames itself after load.
            p.on('load', () => refreshTitle(p));
            p.on('framenavigated', () => refreshTitle(p));
            refreshTitle(p);
        };
        for (const p of session.pages) onPage(p);
    }

    /**
     * Seed a context with a stored session (cookies + per-origin localStorage).
     *
     * Needed for STEALTH: a PERSISTENT context ignores `storageState` at launch,
     * so a workflow's cookie seed has to be injected after the fact. A HEADLESS
     * context is seeded at `newContext({ storageState })` instead.
     */
    async function seedContextState(context, storageState, opts) {
        if (!context || !storageState) return;
        try {
            const cookies = Array.isArray(storageState.cookies) ? storageState.cookies : [];
            if (cookies.length) await context.addCookies(cookies);
        } catch { /* a malformed cookie must not abort the launch */ }
        try {
            const origins = Array.isArray(storageState.origins) ? storageState.origins : [];
            if (!origins.length) return;
            if (opts && opts.initScript === false) {
                // STEALTH: patchright implements `addInitScript` by REWRITING the
                // HTML response through a route (its own README says so), and a
                // STREAMED App Router document does not survive that: the shell
                // renders, the inline flight payload is mangled and React never
                // hydrates - silently, with no console error, so the login form
                // falls through to a native GET and the page looks "dead".
                // (Measured on Chrome 157 + patchright 1.63: ANY init script,
                // even an empty one, and no hydration; the same page over plain
                // playwright hydrates fine.) So the seed is written into the live
                // document instead - see `applyPendingStorageSeed`.
                if (opts.session) opts.session.pendingStorageSeeds = origins;
                return;
            }
            await context.addInitScript((seed) => {
                try {
                    const hit = seed.find((o) => o && o.origin === location.origin);
                    if (!hit) return;
                    for (const item of (hit.localStorage || [])) {
                        try { localStorage.setItem(String(item.name), String(item.value)); } catch { /* opaque origin */ }
                    }
                } catch { /* sandboxed frame */ }
            }, origins);
        } catch { /* best effort */ }
    }

    /**
     * Write a session's localStorage seed into the LIVE document (stealth only).
     *
     * The stealth path cannot use `addInitScript` (see `seedContextState`), so the
     * values are applied once the page is actually on that origin, and the page is
     * reloaded ONCE so the app boots with them in place. Bounded by construction:
     * the seed for an origin is dropped before it is applied, so this cannot loop.
     */
    async function applyPendingStorageSeed(session, page) {
        const seeds = session.pendingStorageSeeds;
        if (!seeds || !seeds.length) return;
        let origin = '';
        try { origin = new URL(page.url()).origin; } catch { return; }
        const hit = seeds.find((s) => s && s.origin === origin);
        if (!hit) return;
        session.pendingStorageSeeds = seeds.filter((s) => s !== hit);
        const changed = await page.evaluate((items) => {
            let changed = false;
            for (const item of items) {
                try {
                    if (localStorage.getItem(String(item.name)) !== String(item.value)) {
                        localStorage.setItem(String(item.name), String(item.value));
                        changed = true;
                    }
                } catch { /* opaque origin */ }
            }
            return changed;
        }, Array.isArray(hit.localStorage) ? hit.localStorage : []).catch(() => false);
        if (changed) await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => undefined);
    }

    async function launch(session, storageState, mode, key, downloadsDirRel) {
        // Chromium is a lazy payload of the portable EXE: unpack it once, right
        // before the first real browser launch (never from a capability probe).
        if (!lazy.ensureBundled('ms-playwright')) {
            throw Object.assign(new Error(
                'The bundled Chromium could not be unpacked for this build. Restart VCORE Workspace and try again; ' +
                'if it keeps failing, close VCORE Workspace and reinstall it in Downloads.'
            ), { status: 500 });
        }
        // Remember which key this session serves: the screencast is broadcast
        // PER KEY (see broadcastFrame), or two chats' frames cross-talk.
        session.key = key || '';
        // Manual downloads must survive too - and on a remote workspace the
        // chat workspace IS a folder on this machine, so point the context
        // STRAIGHT at `<project>/.vcore/browser/downloads` (the API sends it
        // as `downloadsDirRel`). A manual click then lands in the workspace
        // with no sync step at all. Anything unresolvable (no shared folder
        // yet, panel-only session) falls back to the staging dir, which the
        // API pulls on its download-sync pass.
        session.downloadsDir = (() => {
            try {
                if (downloadsDirRel) {
                    const abs = getState().resolveFile(String(downloadsDirRel));
                    require('fs').mkdirSync(abs, { recursive: true });
                    return abs;
                }
            } catch { /* fall through to staging */ }
            return downloadsDirFor(session.key, session.profileId || DEFAULT_PROFILE);
        })();
        const patchright = loadPatchright();
        const playwright = loadPlaywright();
        const stealth = mode === 'stealth';
        session.mode = stealth ? 'stealth' : 'headless';
        // The MODE picks the driver:
        //   stealth  -> patchright driving this machine's REAL, HEADED Google
        //               Chrome (parked off-screen), with a PERSISTENT profile.
        //               patchright removes the CDP `Runtime.enable` leak and the
        //               automation flags; the persistent profile is what carries
        //               history + cookies so the browser looks like a real user's
        //               Chrome - a FRESH profile is the main reason a bot wall
        //               (Google "unusual traffic") fires even WITH patchright.
        //   headless -> plain Playwright + bundled Chromium, headless (DEFAULT).
        // `--hide-scrollbars` is removed either way so overflow shows a real
        // scrollbar (a page that fits used to look identical to one that did not).
        if (stealth) {
            if (!patchright) {
                throw Object.assign(new Error('Stealth mode needs the patchright driver, which is missing from this build.'), { status: 501 });
            }
            if (process.platform === 'linux' && !stealthPossible()) {
                throw Object.assign(new Error(
                    'Stealth on Linux needs a virtual display (Xvfb) and Google Chrome. ' +
                    'Open Remote workspaces -> Browser setup -> Enable stealth to install them, ' +
                    'or run: sudo apt-get install -y xvfb google-chrome-stable',
                ), { status: 501 });
            }
            // Profile: VCORE's OWN profile. It NEVER touches the machine's
            // personal Chrome profile - otherwise VCORE's cookies/logins would
            // be the user's real ones, and a "Clear all" could wipe them. Being
            // isolated is the whole point: the built-in browser stays private to
            // VCORE, and clearing it leaves the user's real Chrome alone.
            //   COWORK_BROWSER_PROFILE_DIR is the ONLY way to point it elsewhere
            //   (an explicit opt-in; then Clear all refuses to wipe it).
            const override = (process.env.COWORK_BROWSER_PROFILE_DIR || '').trim();
            const safeKey = String(key || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
            const profileId = String(session.profileId || DEFAULT_PROFILE).replace(/[^a-zA-Z0-9_-]/g, '_');
            // The default profile keeps its historical dir. Isolated profiles live
            // under `profiles/` so the default path is NOT a prefix of theirs -
            // otherwise killing stale Chrome for one profile (pkill/-like matching
            // is a substring match) could kill its siblings.
            const profileDir = override
                ? (session.profileId && session.profileId !== DEFAULT_PROFILE ? `${override}--${profileId}` : override)
                : require('path').join(
                    require('os').homedir(),
                    '.vcore-cowork-browser-profile',
                    ...(session.profileId && session.profileId !== DEFAULT_PROFILE
                        ? ['profiles', `${safeKey}--${profileId}`]
                        : [safeKey]),
                );
            // A Chrome user-data-dir can only be held by ONE process at a time;
            // evict any live session already using this exact dir.
            for (const [otherKey, other] of Array.from(sessions.entries())) {
                if (other === session) continue;
                const live = other.browser ? (() => { try { return other.browser.isConnected(); } catch { return false; } })() : false;
                if (live && other.mode === 'stealth' && other.profileDir === profileDir) {
                    await closeSession(other, 'stealth profile reused by ' + (key || '?'));
                    sessions.delete(otherKey);
                }
            }
            // A headless Linux host still needs a DISPLAY for HEADED Chrome;
            // Xvfb is started on demand and shared by every stealth session.
            const display = await ensureVirtualDisplay();
            const launchOpts = {
                channel: 'chrome',
                headless: false,
                viewport: null,
                ignoreDefaultArgs: ['--hide-scrollbars', '--mute-audio'],
                args: ['--disable-blink-features=AutomationControlled', '--window-position=-30000,-30000', '--autoplay-policy=no-user-gesture-required'],
                // No downloadsPath: Playwright would name the artifact with a
                // GUID. The download listener saves it with its real name.
                ...(display ? { env: { ...process.env, DISPLAY: display } } : {}),
            };
            const startPersistent = () => patchright.chromium.launchPersistentContext(profileDir, launchOpts);
            let launched = false;
            try {
                try {
                    session.context = await startPersistent();
                } catch (e) {
                    const msg = (e && e.message) ? e.message : '';
                    if (/already in use|existing browser session/i.test(msg)) {
                        // Almost always an ORPHAN: an earlier EXE/app instance left its
                        // Chrome child running, and it still holds this profile dir.
                        // Clear only the processes ON THIS dir (the user's own Chrome
                        // uses the default dir, so it can never match), then retry once.
                        logLine('browser: stealth profile busy - clearing stale Chrome on it');
                        killChromeOnProfileDir(profileDir);
                        await new Promise((r) => setTimeout(r, 800));
                        session.context = await startPersistent();
                    } else {
                        throw e;
                    }
                }
                launched = true;
            } finally {
                // A failed launch must not leave an orphan Xvfb behind.
                if (!launched && display && stealthSessions === 0) {
                    try { if (xvfb) xvfb.proc.kill(); } catch { /* gone */ }
                    xvfb = null;
                }
            }
            if (display) {
                stealthSessions++;
                session.stealthDisplay = true;
            }
            session.profileDir = profileDir;
            session.browser = session.context.browser();
            // A persistent context IGNORES `storageState` at launch: seed it so a
            // workflow's stealth session starts signed in.
            await seedContextState(session.context, storageState, { initScript: false, session });
            logLine('browser: launched - patchright + real Chrome (headed'
                + (display ? ', DISPLAY ' + display : '') + ', profile ' + session.profileDir + ')');
        } else {
            if (!playwright) {
                throw Object.assign(new Error('Playwright is not available in this build.'), { status: 501 });
            }
            // Launch by PATH. Playwright resolves the path for the exact revision
            // it expects, so a bundle that shipped the full Chromium and an EMPTY
            // headless-shell folder fails with "Executable doesn't exist at ...
            // \chromium_headless_shell-<rev>\..." - which is what a user reported.
            // The shell is preferred (that is what headless mode expects); the
            // full build runs headless too and is a valid fallback.
            const executablePath = headlessShellBinary() || fullChromiumBinary() || undefined;
            session.browser = await playwright.chromium.launch({
                headless: true,
                ignoreDefaultArgs: ['--hide-scrollbars', '--mute-audio'],
                args: ['--autoplay-policy=no-user-gesture-required'],
                ...(executablePath ? { executablePath } : {}),
            }).catch((e) => { throw chromiumLaunchError(e); });
            // NOTE: no `downloadsPath` - Playwright names its artifacts with a
            // GUID, so the real name comes from the `download` event listener
            // (`suggestedFilename` + `saveAs`) installed in attachListeners.
            session.context = storageState
                ? await session.browser.newContext({ storageState, acceptDownloads: true })
                : await session.browser.newContext({ acceptDownloads: true });
            logLine('browser: launched - playwright chromium (headless)');
        }
        // Make native <select> dropdowns usable: a headless select popup never
        // reaches the screencast, so the panel renders an in-page list instead.
        //
        // NOT on the stealth path: patchright implements init scripts by rewriting
        // the HTML response through a route, which breaks hydration of this app's
        // streamed document (see `seedContextState`). Stealth gets the same shim
        // injected into the live document on every load, below.
        if (!stealth) {
            await session.context.addInitScript(selectShimInit);
            // Same reason (see fullscreenShimInit): a REAL fullscreen stops the
            // screencast, so the page gets a viewport-sized one instead.
            await session.context.addInitScript(fullscreenShimInit);
        }
        const page = await session.context.newPage();
        page.setDefaultTimeout(ACTION_TIMEOUT_MS);
        session.pages = [page];
        session.page = page;
        // A persistent (stealth) context opens one blank tab of its own; close
        // any stray about:blank tab so the panel's tab list matches reality.
        for (const p of session.context.pages()) {
            if (p !== page && p.url() === 'about:blank') {
                try { await p.close(); } catch { /* ignore */ }
            }
        }
        attachListeners(session);
        // A JS dialog (alert/confirm/prompt/beforeunload) BLOCKS the page until
        // it is answered, and Chromium's own dialog UI is NOT part of the
        // screencast (it is browser chrome, not page content) - so the panel
        // would never show it. The dialog is therefore held here and answered
        // by the PANEL's own modal (or by the agent's `dialog` step). A timeout
        // releases the page if nobody answers, so a session can never stay
        // frozen forever.
        session.context.on('dialog', (d) => {
            const info = {
                id: 'dlg_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
                type: String(d.type() || 'alert'),
                message: clip(String(d.message() || ''), 500),
                defaultValue: (() => { try { return String(d.defaultValue() || ''); } catch { return ''; } })(),
                at: Date.now(),
            };
            session.pendingDialog = d;
            session.pendingDialogInfo = info;
            session.dialogs = session.dialogs || [];
            session.dialogs.push(info);
            if (session.dialogs.length > 20) session.dialogs.shift();
            session.lastDialog = info;
            // Auto-answer ONLY `beforeunload` (a navigation must not be blocked
            // by an invisible prompt). Everything else waits for the user.
            if (info.type === 'beforeunload') {
                void d.accept().catch(() => undefined);
                session.pendingDialog = null;
                session.pendingDialogInfo = null;
            } else {
                // Safety valve: an unanswered dialog keeps the page blocked, so
                // release it after two minutes (treat it as "cancel") instead of
                // freezing the session forever.
                if (session.dialogTimer) clearTimeout(session.dialogTimer);
                session.dialogTimer = setTimeout(() => {
                    if (session.pendingDialog !== d) return;
                    session.pendingDialog = null;
                    session.pendingDialogInfo = null;
                    session.dialogTimer = null;
                    void d.dismiss().catch(() => undefined);
                }, 120_000);
                if (session.dialogTimer.unref) session.dialogTimer.unref();
            }
        });
    }

    async function closeSession(session, reason) {
        if (session.closed) return;
        session.closed = true;
        if (session.idleTimer) clearTimeout(session.idleTimer);
        await disableScreencast(session);
        if (session.browser) {
            try { await session.browser.close(); } catch { /* best effort */ }
        }
        for (const [key, s] of sessions) {
            if (s === session) sessions.delete(key);
        }
        if (session.mode === 'stealth' && session.stealthDisplay) {
            session.stealthDisplay = false;
            releaseVirtualDisplay();
        }
        logLine('browser: session closed (' + reason + ')');
    }

    /** Get (or create) the session for (key, profile) - in the requested MODE. */
    async function ensureSession(key, storageState, mode, profileId, downloadsDirRel) {
        // `null` = "keep the session's current driver"; only an EXPLICIT mode
        // forces a relaunch. An absent mode must NOT coerce to headless, or a
        // panel refresh (which re-seeds by calling open with no mode) would
        // downgrade a stealth browser back to headless.
        const wanted = mode === 'stealth' ? 'stealth' : (mode === 'headless' ? 'headless' : null);
        const profile = normProfile(profileId);
        const sid = sessionId(key, profile);
        let session = sessions.get(sid);
        const alive = session && session.browser ? (() => { try { return session.browser.isConnected(); } catch { return false; } })() : false;
        if (session && session.browser && !alive) {
            await closeSession(session, 'dead browser');
            session = null;
        }
        // A MODE change (the panel's Headless/Stealth toggle) needs a fresh
        // driver, so relaunch the session instead of reusing the old one. With
        // no explicit mode, keep the driver the session already runs.
        const effective = wanted || (session && session.mode) || 'headless';
        if (session && session.browser && session.mode !== effective) {
            await closeSession(session, 'mode change');
            session = null;
        }
        if (!session || !session.browser) {
            if (sessions.size >= MAX_SESSIONS) {
                throw Object.assign(new Error('Too many browser sessions.'), { status: 503 });
            }
            session = makeSession();
            session.key = key || '';
            session.profileId = profile;
            sessions.set(sid, session);
            try {
                await launch(session, storageState, effective, key, downloadsDirRel);
            } catch (err) {
                sessions.delete(sid);
                throw err;
            }
        }
        session.mode = effective;
        touch(session);
        return session;
    }

    /**
     * Make one profile the VISIBLE one for a thread: its page is streamed and
     * every panel action targets it. Other profiles stay alive (their tabs keep
     * running) but stop streaming.
     */
    async function makeActive(key, profile) {
        const p = normProfile(profile);
        activeProfiles.set(String(key || ''), p);
        for (const [, s] of sessionsFor(key)) {
            if (!s.browser) continue;
            const on = s.profileId === p;
            if (on) {
                s.visible = true;
                await enableScreencast(s);
                await pushFrame(s).catch(() => null);
            } else {
                s.visible = false;
                await disableScreencast(s);
            }
        }
    }

    /**
     * End ONE profile: close its browser and, when it was visible, switch the
     * stream to another live profile. Cookies are NOT persisted here - callers
     * either discard the jar (close) or reopen it empty (clear).
     */
    async function closeProfileSession(key, session) {
        const pid = session.profileId;
        const wasActive = activeProfileOf(key) === pid;
        await closeSession(session, 'profile closed');
        if (wasActive) {
            const rest = sessionsFor(key).filter(([, s]) => !!s.browser);
            if (rest.length) await makeActive(key, rest[0][1].profileId);
            else activeProfiles.delete(String(key || ''));
        }
        return pid;
    }

    /** Tabs + active index of every live profile, for `stateOf`. */
    function stateProfiles(key) {
        return sessionsFor(key)
            .filter(([, s]) => s.browser)
            .map(([, s]) => ({
                id: s.profileId,
                mode: s.mode || 'headless',
                tabs: s.pages.map((p) => ({ url: p.url(), title: p.__vcoreTitle || '' })),
                activeIndex: Math.max(0, s.pages.indexOf(s.page)),
            }));
    }

    // ── CDP screencast ────────────────────────────────────────────────────

    async function enableScreencast(session) {
        if (!session.page || session.screencastOn) return;
        try {
            const cdp = await session.page.context().newCDPSession(session.page);
            session.cdp = cdp;
            await cdp.send('Page.enable');
            const q = screencastOpts(session.screencastPreset);
            const pacing = screencastPacing(screencastFpsOf(session));
            await cdp.send('Page.startScreencast', {
                // Quality is user-selectable from the panel (see
                // SCREENCAST_PRESETS). Frames are produced only on page CHANGE,
                // so a static page costs nothing.
                format: 'jpeg',
                quality: q.quality,
                // Frame stride for the session's rate: 2 at the default 30fps
                // (half the compositor's frames), 1 at 60 (every frame).
                everyNthFrame: pacing.everyNthFrame,
                maxWidth: q.maxWidth,
                maxHeight: q.maxHeight,
            });
            session.screencastOn = true;
            if (!session.screencastPacer) session.screencastPacer = new FramePacer(pacing.intervalMs);
            cdp.on('Page.screencastFrame', (msg) => {
                const data = msg && msg.data;
                if (!data) return;
                // ACK only once the frame is SENT (or dropped as superseded):
                // that is what makes Chromium follow our rate instead of
                // queueing frames the panel cannot drain.
                const ack = () => {
                    if (msg.sessionId) {
                        cdp.send('Page.screencastFrameAck', { sessionId: msg.sessionId }).catch(() => { /* detached */ });
                    }
                };
                // Created in enableScreencast; re-created here only if a
                // teardown raced the listener (never ACK = a stalled stream).
                if (!session.screencastPacer) {
                    session.screencastPacer = new FramePacer(screencastPacing(screencastFpsOf(session)).intervalMs);
                }
                session.screencastPacer.push({
                    ack,
                    send: () => {
                        broadcastFrame(Buffer.from(data, 'base64'), session.key);
                        ack();
                    },
                });
            });
        } catch (e) {
            session.screencastOn = false;
            session.cdp = null;
            if (session.screencastPacer) {
                session.screencastPacer.dispose();
                session.screencastPacer = null;
            }
            logLine('browser: screencast unavailable (' + (e && e.message) + ')');
        }
    }

    async function disableScreencast(session) {
        session.screencastOn = false;
        if (session.screencastPacer) {
            session.screencastPacer.dispose();
            session.screencastPacer = null;
        }
        const cdp = session.cdp;
        session.cdp = null;
        if (cdp) {
            try { await cdp.send('Page.stopScreencast'); } catch { /* detached */ }
            try { await cdp.detach(); } catch { /* detached */ }
        }
    }

    /**
     * Re-attach the live stream to the session's ACTIVE page.
     * The CDP screencast is bound to ONE page, so switching tabs (from the panel
     * or from a `tab` step) would otherwise keep streaming the OLD page - the
     * panel would look frozen on the previous tab. Only meaningful for a visible
     * session; a hidden one streams nothing.
     */
    async function rebindScreencast(session) {
        if (!session || !session.visible) return;
        if (session.screencastOn) {
            await disableScreencast(session);
            await enableScreencast(session);
        }
        await pushFrame(session).catch(() => null);
    }

    /**
     * Set the page's size - but a HEADED (stealth) page has to be resized through
     * its WINDOW, never with an emulated viewport.
     *
     * `page.setViewportSize` installs a device-metrics override. On a real Chrome
     * tab that leaves a widget that disagrees with the window (measured: a
     * 1280x800 page inside a 945x1012 window), and Chrome then DROPS EVERY input
     * event for that tab: clicks, wheel and keys all vanish while the page keeps
     * running (React is mounted, a synthetic `.click()` still works). That is the
     * "login worked, now nothing responds" report. Resizing the window keeps the
     * widget real, so the panel's presets, the clicks the panel forwards and the
     * screencast all agree again.
     */
    async function resizeViewport(session, page, width, height) {
        const w = Math.round(width);
        const h = Math.round(height);
        if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;
        if (session.mode !== 'stealth') {
            await page.setViewportSize({ width: w, height: h });
            return;
        }
        const cdp = await session.context.newCDPSession(page);
        try {
            const { windowId } = await cdp.send('Browser.getWindowForTarget');
            const read = () => page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight })).catch(() => null);
            const bounds = (await cdp.send('Browser.getWindowBounds', { windowId })).bounds;
            const view = await read();
            if (!view || !view.w || !view.h) return;
            // CSS px vs device px: the window is DPI-scaled, so scale the request.
            const sx = bounds.width / view.w;
            const sy = bounds.height / view.h;
            await cdp.send('Browser.setWindowBounds', {
                windowId,
                bounds: { width: Math.round(w * sx), height: Math.round(h * sy), windowState: 'normal' },
            });
            // One correction pass: the window carries chrome (tab strip and, on
            // Windows, the caption), so measure the page again and trim the delta.
            const now = await read();
            if (!now || !now.w || !now.h) return;
            const dw = w - now.w;
            const dh = h - now.h;
            if (Math.abs(dw) > 2 || Math.abs(dh) > 2) {
                const after = (await cdp.send('Browser.getWindowBounds', { windowId })).bounds;
                await cdp.send('Browser.setWindowBounds', {
                    windowId,
                    bounds: { width: Math.max(400, Math.round(after.width + dw * sx)), height: Math.max(300, Math.round(after.height + dh * sy)) },
                }).catch(() => undefined);
            }
        } finally {
            await cdp.detach().catch(() => undefined);
        }
    }

    /** Resolve `promise`, or give up after `ms`: a deaf tab can hang forever. */
    function withDeadline(promise, ms) {
        return Promise.race([
            promise,
            new Promise((_, reject) => setTimeout(() => reject(new Error('timeout after ' + ms + 'ms')), ms)),
        ]);
    }

    /**
     * Does this tab still take INPUT?
     *
     * Measured trap (Chrome 157, headed = stealth): a tab can come out of a
     * renderer-initiated navigation completely deaf. Mousemove, click, wheel and
     * keys all vanish while the page keeps rendering, `evaluate` works and
     * screenshots still come back, so it reads as a UI bug and never as a browser
     * one. The renderer itself is healthy - `Input.insertText` still lands - and
     * the dead part is the tab's COMPOSITOR input path: no CDP call revives it
     * either (a gesture command never even returns). A NEW tab in the same
     * context takes input immediately, so a fresh widget is the only cure.
     *
     * The probe installs a CAPTURE-phase counter in the page (no page handler can
     * swallow it), sends ONE synthetic mouseMove at the last position the panel
     * used - so nothing visibly moves and no hover state changes - and reads the
     * counter back. Cheap enough to run after every navigation.
     */
    async function tabTakesInput(session, page) {
        try {
            await page.evaluate(() => {
                window.__vcInputSeen = 0;
                if (!window.__vcInputArmed) {
                    window.__vcInputArmed = true;
                    window.addEventListener('mousemove', () => { window.__vcInputSeen += 1; }, true);
                }
            });
        } catch {
            return true; // a page we cannot reach is not one we should replace
        }
        const point = session.pointer && Number.isFinite(session.pointer.x) && Number.isFinite(session.pointer.y)
            ? session.pointer
            : { x: 2, y: 2 };
        const cdp = await session.context.newCDPSession(page).catch(() => null);
        if (!cdp) return true;
        try {
            await withDeadline(cdp.send('Input.dispatchMouseEvent', {
                type: 'mouseMoved',
                x: Math.round(point.x),
                y: Math.round(point.y),
                buttons: 0,
            }), 2000);
        } catch {
            // A hung dispatch IS the symptom: fall through and read the counter.
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
        const seen = await page.evaluate(() => window.__vcInputSeen).catch(() => 1);
        await cdp.detach().catch(() => undefined);
        return seen > 0;
    }

    /**
     * Re-open a deaf tab in the SAME slot. Only the WIDGET can get stuck, so a
     * new page in the same context - same profile, same cookies, same URL - is a
     * working tab again.
     */
    async function reopenDeafTab(session, page) {
        const index = session.pages.indexOf(page);
        if (index < 0) return false;
        let url = '';
        try { url = page.url(); } catch { /* already gone */ }
        if (!url || url === 'about:blank') return false;
        const active = session.page === page;
        const fresh = await session.context.newPage().catch(() => null);
        if (!fresh) return false;
        fresh.__vcoreHealSkip = true;
        fresh.setDefaultTimeout(ACTION_TIMEOUT_MS);
        session.pages[index] = fresh;
        if (active) session.page = fresh;
        attachListeners(session);
        await gotoWithSchemeFallback(fresh, url, ACTION_TIMEOUT_MS, getState().resolveFile).catch(() => undefined);
        fresh.__vcoreHealSkip = false;
        // A deaf tab can hang even on close, so never wait on it.
        void withDeadline(page.close(), 3000).catch(() => undefined);
        if (active) await rebindScreencast(session).catch(() => undefined);
        logLine('browser: stealth tab re-opened (it had stopped taking input): ' + url);
        return true;
    }

    /**
     * Follow every navigation with one input probe and re-open the tab when it
     * has gone deaf. STEALTH only: a headless tab never loses input (measured), so
     * the check there would only cost time.
     */
    function scheduleInputSelfHeal(session, page) {
        if (session.mode !== 'stealth') return;
        if (page.__vcoreHealSkip) return;
        if ((page.__vcoreHealCount || 0) >= 2) return; // never loop on one page
        if (page.__vcoreHealTimer) clearTimeout(page.__vcoreHealTimer);
        page.__vcoreHealTimer = setTimeout(() => {
            page.__vcoreHealTimer = null;
            void (async () => {
                if (!session.pages.includes(page)) return;
                if (await tabTakesInput(session, page)) return;
                page.__vcoreHealCount = (page.__vcoreHealCount || 0) + 1;
                await reopenDeafTab(session, page).catch(() => false);
            })().catch(() => undefined);
        }, 900);
    }

    /**
     * Open a new TAB in the session (shared code for the panel and the agent).
     *
     * A fresh page would come up at the CONTEXT default viewport, which is not
     * what the panel is showing - so the new tab INHERITS the active tab's
     * viewport. The live stream then follows it.
     */
    async function openTab(session, url) {
        if (session.pages.length >= MAX_TABS) {
            return { error: `Too many tabs (max ${MAX_TABS}) - close one first.` };
        }
        const prev = session.page;
        // A brand-new session starts with ONE blank page. Reuse it instead of
        // adding a second blank tab (which made every new profile open with a
        // stray `about:blank` behind the requested page).
        const blankOnly = session.pages.length === 1 && prev && (() => {
            try { const u = prev.url(); return !u || u === 'about:blank'; } catch { return false; }
        })();
        const vp = prev && prev.viewportSize ? prev.viewportSize() : null;
        const p = blankOnly ? prev : await session.context.newPage();
        if (!blankOnly) {
            p.setDefaultTimeout(ACTION_TIMEOUT_MS);
            session.pages.push(p);
            attachListeners(session);
        }
        session.page = p;
        if (vp) {
            // STEALTH never inherits an emulated viewport: a headed tab must keep
            // the window's own size or Chrome stops delivering input to it (see
            // `resizeViewport`).
            if (session.mode !== 'stealth') {
                try { await p.setViewportSize(vp); } catch { /* headed: the window rules */ }
            }
        }
        if (url) {
            try { await gotoWithSchemeFallback(p, url, ACTION_TIMEOUT_MS, getState().resolveFile); } catch { /* keep the empty tab */ }
        }
        await rebindScreencast(session);
        return { page: p };
    }

    /** Push a JPEG frame to every stream SUBSCRIBED TO THE SAME KEY.
     *
     *  The KEY filter is load-bearing: `streams` is one global map, so without it
     *  a frame from chat A was written to chat B's panel too (and to a workflow's
     *  session), which made two live browsers on one machine look mixed. */
    function broadcastFrame(buf, key) {
        // Announce the frame with a tiny text frame carrying the PRODUCER
        // timestamp: the panel subtracts it from its own clock (offset-corrected
        // over this same socket, see the `ping` -> `pong` handshake) to know how
        // far behind the picture is. WebSocket ordering guarantees it lands right
        // before its image.
        for (const stream of streams.values()) {
            if (key && stream.key !== key) continue;
            const sock = stream.socket;
            if (sock.destroyed) continue;
            // BACKPRESSURE: a client that is still holding more than the ceiling
            // does NOT get this frame. The old guard read `stream.buffered`, a
            // field initialised to 0 and never updated again - so nothing was
            // ever dropped and a slow panel accumulated every frame, which is
            // the "lag that keeps growing" bug.
            if (typeof sock.writableLength === 'number' && sock.writableLength > MAX_BUFFERED_BYTES) {
                stream.dropped = (stream.dropped || 0) + 1;
                continue;
            }
            // The drop count rides the notice so the panel can SHOW the stall
            // instead of leaving the user guessing why frames look choppy.
            const dropped = stream.dropped || 0;
            stream.dropped = 0;
            const notice = '{"type":"frame","t":' + Date.now() + (dropped ? ',"dropped":' + dropped : '') + '}';
            try {
                sock.write(encodeFrame(0x1, Buffer.from(notice, 'utf8')));
                sock.write(encodeFrame(0x2, buf));
            } catch { /* client gone */ }
        }
    }

    /** Capture one fresh frame and push it (seed frames on open). */
    async function pushFrame(session) {
        if (!session.page) return;
        refreshTitle(session.page);
        try {
            const buf = await session.page.screenshot({ type: 'jpeg', quality: screencastOpts(session.screencastPreset).quality });
            broadcastFrame(Buffer.from(buf), session.key);
        } catch { /* best effort */ }
    }

    // ── Browser audio: the audible PAGE, captured on THIS machine ─────────
    //
    // The local workspace encodes Opus into mediasoup. A remote machine has no
    // mediasoup worker, and no API-side code can record a sound that plays on
    // another computer - so the agent captures its own session and streams PCM
    // down the frame socket the panel already has open: same authentication,
    // same lifetime, no second connection.
    //
    // PCM and not Opus ON PURPOSE (first version): no container, no decoder, no
    // negotiation, and the shortest possible latency. The header carries a codec
    // byte so an Opus lane can slot in later without breaking the wire.
    const AUDIO_TAG = 0x56;        // 'V' - a JPEG always starts FF D8, so no clash
    const AUDIO_CODEC_PCM = 0x01;  // s16le, 48 kHz, stereo
    const AUDIO_RATE = 48000;
    const AUDIO_CHANNELS = 2;
    const AUDIO_CHUNK_MS = 20;
    const AUDIO_CHUNK_BYTES = Math.round((AUDIO_RATE * AUDIO_CHANNELS * 2 * AUDIO_CHUNK_MS) / 1000);
    /** Audio is dropped SOONER than video: a socket that is already behind must
     *  not pile seconds of sound on top of the frames it cannot take. */
    const AUDIO_MAX_BUFFERED_BYTES = 96 * 1024;
    /**
     * How long `POST /browser/audio` may wait for the FIRST PCM chunk before it
     * answers "ok" anyway. DirectShow opens a device in well under 300 ms when
     * one exists, so the deadline only exists for a machine whose audio stack is
     * slow: past it the answer goes back to optimistic and the stream either
     * works or reports through the stop notice, exactly as before.
     */
    const AUDIO_START_TIMEOUT_MS = 1500;
    /**
     * Loopback capture devices, in PREFERENCE ORDER.
     *
     * A virtual CABLE only carries what is routed INTO it, while the
     * screen-capture-recorder filter (`virtual-audio-capturer`) records the
     * DEFAULT render endpoint - the sound the machine is actually playing. One
     * regex over the device list got this wrong on a Windows test machine (2026-11-22): the
     * cable is listed FIRST there, ffmpeg recorded it happily, every chunk was
     * digital silence, and the panel showed "audio on" with no sound and no error
     * anywhere. A cable stays available as the last resort, for a host whose
     * output is routed into one.
     */
    const AUDIO_LOOPBACK_PATTERNS = [
        /virtual-audio|stereo mix|what u hear|wave out mix|loopback/i,
        /screen-capture/i,
        /cable/i,
    ];
    const audioCaptures = new Map(); // key -> { child, device, pending, ... }

    /** Send one text control frame to every stream of a key. */
    function notifyStreams(key, payload) {
        const text = Buffer.from(JSON.stringify(payload), 'utf8');
        for (const stream of streams.values()) {
            if (key && stream.key !== key) continue;
            try { stream.socket.write(encodeFrame(0x1, text)); } catch { /* gone */ }
        }
    }

    /** Run a short-lived command and collect stdout+stderr (device enumeration). */
    function runCapture(bin, args, timeoutMs) {
        return new Promise((resolve) => {
            let out = '';
            let child;
            try {
                child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
            } catch { resolve(''); return; }
            const collect = (b) => { out = (out + String(b)).slice(-32_000); };
            child.stdout.on('data', collect);
            child.stderr.on('data', collect);
            const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs || 8000);
            child.on('close', () => { clearTimeout(timer); resolve(out); });
            child.on('error', () => { clearTimeout(timer); resolve(out); });
        });
    }

    /**
     * Which capture device to record from, on THIS machine.
     *
     * Windows exposes audio endpoints PER SESSION, so the same rule as the API
     * applies: a PIN wins when it is visible, a pin that is missing falls back to
     * a loopback (never to a microphone), and no loopback at all is an error the
     * panel can show. On Linux the monitor of the default sink is "what you
     * hear"; a pin is used verbatim as a PulseAudio source name.
     */
    async function pickAudioDevice() {
        const wanted = String(process.env.COWORK_BROWSER_AUDIO_DEVICE || '').trim();
        if (process.platform !== 'win32') {
            if (wanted) return wanted;
            const sink = (await runCapture('pactl', ['get-default-sink'], 4000)).trim();
            return sink ? sink + '.monitor' : 'default';
        }
        const list = await runCapture(ffmpegBinary(), ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], 8000);
        const devices = [];
        for (const line of list.split(/\r?\n/)) {
            if (line.indexOf('@device_') !== -1) continue;
            const m = /\]\s+"([^"]+)"\s*$/.exec(line);
            if (m) devices.push(m[1]);
        }
        const want = wanted.toLowerCase();
        if (want) {
            const hit = devices.find((d) => d.toLowerCase().indexOf(want) !== -1);
            if (hit) return hit;
            // A pin that is not visible in this session is not a failure: fall
            // through to a loopback instead of going silent.
        }
        // First MATCH wins, so the order of these patterns decides which device a
        // machine with several loopbacks records from. See the table above.
        for (const pattern of AUDIO_LOOPBACK_PATTERNS) {
            const hit = devices.find((d) => pattern.test(d));
            if (hit) return hit;
        }
        return null;
    }

    function audioArgs(device) {
        const head = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
        // NO inner quotes around the device name. `audio="NAME"` is what a shell
        // needs (Start-Process flattens the argument list), but spawn() hands the
        // argv over already quoted for CreateProcess, so the inner quotes survive
        // into the name and ffmpeg then answers:
        //   Could not find audio only device with name ["CABLE Output (...)"].
        // Measured on a Windows test machine: bare `audio=NAME` captures (188 KB/s), quoted
        // `audio="NAME"` fails with I/O error, even though -list_devices shows it.
        const input = process.platform === 'win32'
            ? ['-f', 'dshow', '-i', 'audio=' + device]
            : ['-f', 'pulse', '-i', device];
        return head.concat(input, ['-ac', String(AUDIO_CHANNELS), '-ar', String(AUDIO_RATE), '-f', 's16le', 'pipe:1']);
    }

    /**
     * Turn ffmpeg's DirectShow complaint into something a user can act on.
     *
     * The three messages below are the whole vocabulary of this failure, and all
     * three are about the SESSION, not about the device being missing:
     *   - "Could not find output pin" / "Could not enumerate": the filter is
     *     registered (ffmpeg lists it) but cannot build its pin, which is what a
     *     session with NO audio endpoint does - measured on a Windows test machine, whose app
     *     sat in a DISCONNECTED RDP session (qwinsta: session 2, state Disc).
     *   - 0x80070490 (ERROR_NOT_FOUND): GetDefaultAudioEndpoint found no render
     *     device in this session - the same situation, reported one layer down.
     *   - "Unable to BindToObject": the class is registered but the DLL cannot be
     *     loaded (wrong architecture, or the file it points at is gone).
     */
    function audioFailureHint(text) {
        const raw = String(text || '');
        if (/Unable to BindToObject/i.test(raw)) {
            return 'The capture filter is registered but cannot be loaded: its DLL is missing or the wrong architecture. Re-install the capture device in the workspace app (Session card).';
        }
        if (/0x80070490|Could not find output pin|Could not enumerate audio only devices/i.test(raw)) {
            // Name the session: "no endpoint" is abstract, "you are in
            // RDP-Tcp#12" is something the user can check against qwinsta.
            const name = sessionName();
            return 'This Windows session has no audio device, so a loopback has nothing to record'
                + (name ? ' (session "' + name + '")' : '')
                + '. RDP disconnects look like that: click "Reclaim console" in the workspace app, or keep the RDP window open.';
        }
        return null;
    }

    /** How this process's Windows session names itself ("Console", "RDP-Tcp#12"). */
    function sessionName() {
        const name = String(process.env.SESSIONNAME || '').trim();
        return name || null;
    }

    function startAudioCapture(key) {
        const existing = audioCaptures.get(key);
        if (existing) return Promise.resolve({ ok: true, device: existing.device, codec: 'pcm', rate: AUDIO_RATE, channels: AUDIO_CHANNELS, chunkMs: AUDIO_CHUNK_MS });
        return pickAudioDevice().then((device) => {
            if (!device) {
                return { ok: false, error: 'No audio capture device on this machine. Enable Stereo Mix, install a virtual cable, or set COWORK_BROWSER_AUDIO_DEVICE.' };
            }
            let child;
            try {
                child = spawn(ffmpegBinary(), audioArgs(device), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
            } catch (err) {
                return { ok: false, error: 'ffmpeg could not start: ' + (err && err.message ? err.message : err) };
            }
            const capture = {
                key, device, child, pending: Buffer.alloc(0), bytes: 0, tail: '', started: false,
                startAt: Date.now(), lastSignalAt: 0, warnedSilence: false,
            };
            audioCaptures.set(key, capture);
            const okBody = { ok: true, device, codec: 'pcm', rate: AUDIO_RATE, channels: AUDIO_CHANNELS, chunkMs: AUDIO_CHUNK_MS };
            // Answer the CALLER from what actually happened. A session with no
            // audio endpoint makes ffmpeg exit in ~130 ms, and answering "ok"
            // before that flashed the switch on for a sound that could never
            // exist (the panel then had to walk it back when the stop notice
            // arrived). The first PCM chunk IS the proof the device works.
            let settled = false;
            let timer = null;
            let answer = (_result) => { /* replaced below */ };
            const settle = (result) => {
                if (settled) return;
                settled = true;
                if (timer) clearTimeout(timer);
                answer(result);
            };
            const reported = new Promise((resolve) => { answer = resolve; });
            timer = setTimeout(() => settle(okBody), AUDIO_START_TIMEOUT_MS);
            child.stdout.on('data', (chunk) => {
                if (!capture.started) {
                    capture.started = true;
                    logLine('browser: audio started device="' + device + '" codec=pcm rate=' + AUDIO_RATE);
                    settle(okBody);
                }
                capture.bytes += chunk.length;
                // Digital silence is LEGAL audio: a virtual cable with nothing
                // routed into it looks exactly like a quiet page. Remember when the
                // device last said something so `/state` can explain a silent "on"
                // switch, and say it once in the log instead of never.
                if (!chunk.every((b) => b === 0)) {
                    capture.lastSignalAt = Date.now();
                } else if (!capture.warnedSilence && !capture.lastSignalAt && Date.now() - capture.startAt > 5000) {
                    capture.warnedSilence = true;
                    logLine('browser: audio device "' + device + '" produced 5s of digital silence - a virtual cable only carries what is routed into it');
                }
                let buf = capture.pending.length ? Buffer.concat([capture.pending, chunk]) : chunk;
                while (buf.length >= AUDIO_CHUNK_BYTES) {
                    sendAudio(key, buf.subarray(0, AUDIO_CHUNK_BYTES));
                    buf = buf.subarray(AUDIO_CHUNK_BYTES);
                }
                capture.pending = buf;
            });
            child.stderr.on('data', (b) => { capture.tail = (capture.tail + String(b)).slice(-400); });
            child.on('error', (err) => {
                audioCaptures.delete(key);
                const why = err && err.message ? err.message : String(err);
                logLine('browser: audio failed - ' + why);
                settle({ ok: false, error: 'ffmpeg could not start: ' + why });
                notifyStreams(key, { type: 'audio', state: 'error', error: 'audio capture failed' });
            });
            child.on('close', (code) => {
                if (audioCaptures.get(key) === capture) audioCaptures.delete(key);
                if (capture.stopping && !capture.started) {
                    // Killed while the device was still opening: the caller asked
                    // for "off", so a session that cannot capture is not a failure
                    // to report here.
                    logLine('browser: audio stopped before the device opened');
                    settle({ ok: true, enabled: false });
                    return;
                }
                const why = capture.tail.trim();
                const hint = code === 0 ? null : audioFailureHint(why);
                if (!capture.started) {
                    logLine('browser: audio never started (exit ' + code + ') device="' + device + '"'
                        + (why ? ' - ' + why : '') + (hint ? ' | ' + hint : ''));
                    // The same text the panel gets from the POST that is still
                    // waiting: one failure, one message, and the switch never
                    // claims a sound that does not exist.
                    settle({ ok: false, error: hint || why || 'the device produced no audio', device });
                } else {
                    logLine('browser: audio stopped (exit ' + code + ') device="' + device + '"'
                        + (why ? ' - ' + why : '') + (hint ? ' | ' + hint : ''));
                }
                notifyStreams(key, { type: 'audio', state: 'stopped', exit: code, error: why || null, hint });
            });
            return reported;
        });
    }

    function stopAudioCapture(key) {
        const capture = audioCaptures.get(key);
        if (!capture) return false;
        capture.stopping = true;
        audioCaptures.delete(key);
        try { capture.child.kill('SIGKILL'); } catch { /* already gone */ }
        logLine('browser: audio stopping on request');
        return true;
    }

    /** Write one PCM chunk to every stream of a key, prefixed with the tag. */
    function sendAudio(key, pcm) {
        const head = Buffer.from([AUDIO_TAG, AUDIO_CODEC_PCM, 0, 0]);
        const frame = Buffer.concat([head, pcm]);
        for (const stream of streams.values()) {
            if (key && stream.key !== key) continue;
            const sock = stream.socket;
            if (sock.destroyed) continue;
            if (typeof sock.writableLength === 'number' && sock.writableLength > AUDIO_MAX_BUFFERED_BYTES) continue;
            try { sock.write(encodeFrame(0x2, frame)); } catch { /* gone */ }
        }
    }

    // ── Step runner (mirrors the API service's action switch) ─────────────

    /** Answer the dialog this session is HOLDING (panel modal / `dialog` step /
     *  the click that raised it). Clears the safety-valve timer too. */
    async function settleDialog(session, accept, value) {
        const d = session.pendingDialog;
        if (!d) return null;
        const info = session.pendingDialogInfo;
        try {
            if (accept) {
                if (typeof value === 'string' && value !== '') await d.accept(value);
                else await d.accept();
            } else {
                await d.dismiss();
            }
        } catch { /* already answered, or the tab is gone */ }
        session.pendingDialog = null;
        session.pendingDialogInfo = null;
        if (session.dialogTimer) { clearTimeout(session.dialogTimer); session.dialogTimer = null; }
        return `${accept ? 'accepted' : 'dismissed'} ${(info && info.type) || 'dialog'}`;
    }

    /**
     * Run a page action that may open a JS dialog, and return as soon as one
     * does. Playwright does NOT resolve the action while a dialog is open, so
     * awaiting it made an agent step hang until the 120 s valve dismissed the
     * dialog. The dialog stays HELD, so it can still be answered.
     */
    async function actWithDialog(session, run, ignore) {
        let listener = null;
        const skip = ignore || ['beforeunload'];
        const opened = new Promise((resolve) => {
            listener = (d) => {
                const type = String(d.type() || 'dialog');
                // beforeunload is auto-accepted by the context handler, so it
                // never blocks: reporting it would turn every navigating click
                // into a false "dialog is WAITING".
                if (skip.includes(type)) return;
                resolve({ dialog: { type, message: clip(String(d.message() || ''), 200) } });
            };
            session.context.on('dialog', listener);
        });
        try {
            const settled = run();
            // The action keeps running after we return; its rejection is not ours.
            settled.catch(() => undefined);
            return await Promise.race([settled.then((value) => ({ value })), opened]);
        } finally {
            if (listener) { try { session.context.off('dialog', listener); } catch { /* torn down */ } }
        }
    }

    async function runOne(session, action, step) {
        const page = session.page;
        // NOTE: no `step` here - the caller (`run`) stamps the real index, so
        // `persistBytes` on the API can map a result back to its input step and
        // honor the step's `filename`. A hardcoded 0 made EVERY binary result
        // look like step 0, so a screenshot's own filename was ignored.
        const base = { action, ok: true };
        // Snapshot refs (`e12`) are stable targets; `aria-ref=` is Playwright's
        // selector engine for the AI snapshot. A hand-written selector still
        // works for callers that do not use the snapshot.
        if (step.ref) step.selector = `aria-ref=${String(step.ref).trim()}`;
        if (step.sourceRef) step.source = `aria-ref=${String(step.sourceRef).trim()}`;
        if (step.targetRef) step.target = `aria-ref=${String(step.targetRef).trim()}`;

        const selectPage = (index) => {
            if (!Number.isInteger(index) || index < 0 || index >= session.pages.length) {
                throw new Error(`invalid tab index ${index} (have ${session.pages.length} tabs)`);
            }
            session.page = session.pages[index];
            session.page.setDefaultTimeout(ACTION_TIMEOUT_MS);
        };

        switch (action) {
            case 'goto': {
                const url = String(step.url || '').trim();
                if (!url) return { ...base, ok: false, error: 'goto requires url' };
                await gotoWithSchemeFallback(page, url, ACTION_TIMEOUT_MS, getState().resolveFile);
                return { ...base, detail: `navigated to ${page.url()}` };
            }
            case 'click': {
                if (!step.selector) return { ...base, ok: false, error: 'click requires selector' };
                const opts = { timeout: ACTION_TIMEOUT_MS };
                const kind = step.doubleClick ? 'double-clicked' : 'clicked';
                if (step.button) opts.button = String(step.button);
                if (Array.isArray(step.modifiers) && step.modifiers.length) opts.modifiers = step.modifiers.map(String);
                const outcome = await actWithDialog(session, () => (
                    step.doubleClick ? page.dblclick(String(step.selector), opts) : page.click(String(step.selector), opts)
                ));
                if (!outcome.dialog) return { ...base, detail: `${kind} ${step.selector}` };
                // `acceptDialog` answers it in the SAME call; without it the dialog
                // stays held and the caller answers with the `dialog` action (or
                // from the panel).
                if (step.acceptDialog !== undefined) {
                    const answered = await settleDialog(session, step.acceptDialog !== false);
                    return { ...base, detail: `${kind} ${step.selector}; ${answered || 'dialog already closed'}` };
                }
                return {
                    ...base,
                    detail: `${kind} ${step.selector}; a ${outcome.dialog.type} dialog is WAITING`
                        + ` ("${outcome.dialog.message}") - answer it with { action: "dialog", accept: true|false },`
                        + ` or pass acceptDialog on the click`,
                };
            }
            case 'hover': {
                if (!step.selector) return { ...base, ok: false, error: 'hover requires selector' };
                await page.hover(String(step.selector), { timeout: ACTION_TIMEOUT_MS });
                return { ...base, detail: `hovered ${step.selector}` };
            }
            case 'fill': {
                if (!step.selector) return { ...base, ok: false, error: 'fill requires selector' };
                await page.fill(String(step.selector), String(step.value || ''), { timeout: ACTION_TIMEOUT_MS });
                return { ...base, detail: `filled ${step.selector}` };
            }
            case 'type': {
                if (!step.selector) return { ...base, ok: false, error: 'type requires selector' };
                // `slowly: false` fills at once (MCP default); omitted keeps the
                // legacy character-by-character behavior for old callers.
                if (step.slowly === false) await page.fill(String(step.selector), String(step.value || ''), { timeout: ACTION_TIMEOUT_MS });
                else await page.type(String(step.selector), String(step.value || ''), { delay: 25, timeout: ACTION_TIMEOUT_MS });
                return { ...base, detail: `typed into ${step.selector}` };
            }
            case 'select': {
                if (!step.selector) return { ...base, ok: false, error: 'select requires selector' };
                const value = Array.isArray(step.values) ? step.values.map(String) : String(step.value || '');
                await page.selectOption(String(step.selector), value, { timeout: ACTION_TIMEOUT_MS });
                return { ...base, detail: `selected option on ${step.selector}` };
            }
            case 'press': {
                if (!step.selector) return { ...base, ok: false, error: 'press requires selector' };
                if (!step.key) return { ...base, ok: false, error: 'press requires key' };
                // Enter on a form can raise the same confirm a click does.
                const outcome = await actWithDialog(session, () => page.press(String(step.selector), String(step.key), { timeout: ACTION_TIMEOUT_MS }));
                if (!outcome.dialog) return { ...base, detail: `pressed ${step.key} on ${step.selector}` };
                if (step.acceptDialog !== undefined) {
                    const answered = await settleDialog(session, step.acceptDialog !== false);
                    return { ...base, detail: `pressed ${step.key} on ${step.selector}; ${answered || 'dialog already closed'}` };
                }
                return {
                    ...base,
                    detail: `pressed ${step.key} on ${step.selector}; a ${outcome.dialog.type} dialog is WAITING`
                        + ` ("${outcome.dialog.message}") - answer it with { action: "dialog", accept: true|false }`,
                };
            }
            case 'keyPress': {
                // Global key, no element needed (Playwright MCP browser_press_key).
                const keyName = String(step.key || '').trim();
                if (!keyName) return { ...base, ok: false, error: 'keyPress requires key' };
                await page.keyboard.press(keyName);
                return { ...base, detail: `pressed ${keyName}` };
            }
            case 'check': {
                if (!step.selector) return { ...base, ok: false, error: 'check requires selector/ref' };
                const checked = step.checked !== false;
                if (checked) await page.check(String(step.selector), { timeout: ACTION_TIMEOUT_MS });
                else await page.uncheck(String(step.selector), { timeout: ACTION_TIMEOUT_MS });
                return { ...base, detail: `${checked ? 'checked' : 'unchecked'} ${step.selector}` };
            }
            case 'upload': {
                if (!step.selector) return { ...base, ok: false, error: 'upload requires selector' };
                if (!Array.isArray(step.files) || !step.files.length) return { ...base, ok: false, error: 'upload requires files (array of paths)' };
                const fsMod = require('fs');
                const absPaths = [];
                for (const f of step.files) {
                    const abs = String(f);
                    if (!fsMod.existsSync(abs)) return { ...base, ok: false, error: `file not found: ${f}` };
                    absPaths.push(abs);
                }
                await page.setInputFiles(String(step.selector), absPaths);
                return { ...base, detail: `uploaded ${step.files.length} file(s) to ${step.selector}` };
            }
            case 'drag': {
                if (!step.source || !step.target) return { ...base, ok: false, error: 'drag requires source and target' };
                await page.dragAndDrop(String(step.source), String(step.target), { timeout: ACTION_TIMEOUT_MS });
                return { ...base, detail: `dragged ${step.source} -> ${step.target}` };
            }
            case 'drop': {
                if (!step.selector) return { ...base, ok: false, error: 'drop requires selector/ref' };
                const data = (step.data && typeof step.data === 'object') ? step.data : {};
                const files = Array.isArray(step.dropFiles) ? step.dropFiles : [];
                if (!files.length && !Object.keys(data).length) {
                    return { ...base, ok: false, error: 'drop requires files or data' };
                }
                const handle = await page.evaluateHandle(({ files, data }) => {
                    const dt = new DataTransfer();
                    for (const f of files) {
                        const bin = atob(String(f.b64 || ''));
                        const bytes = new Uint8Array(bin.length);
                        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
                        dt.items.add(new File([bytes], String(f.name || 'file'), { type: String(f.type || 'application/octet-stream') }));
                    }
                    for (const [type, value] of Object.entries(data || {})) dt.setData(type, String(value));
                    return dt;
                }, { files, data });
                const target = page.locator(String(step.selector));
                await target.dispatchEvent('dragover', { dataTransfer: handle });
                await target.dispatchEvent('drop', { dataTransfer: handle });
                await handle.dispose();
                return { ...base, detail: `dropped ${files.length ? files.length + ' file(s)' : 'data'} on ${step.selector}` };
            }
            case 'dialog': {
                // Answered by the PANEL's modal (or this step). With nothing
                // pending, report the last recorded one so the caller still
                // learns what the site asked.
                if (!session.pendingDialog) {
                    const last = session.lastDialog;
                    return last
                        ? { ...base, detail: `last dialog (already answered): ${last.type} ${last.message ? '- ' + last.message : ''}` }
                        : { ...base, ok: false, error: 'no dialog was opened' };
                }
                const accept = step.accept !== false;
                const promptText = step.value ? String(step.value) : undefined;
                // `type()` / `message()` are METHODS on a Playwright dialog; report
                // the recorded info instead (settleDialog is the same path the
                // panel uses).
                const info = session.pendingDialogInfo;
                const detail = await settleDialog(session, accept, promptText);
                return { ...base, detail: `${detail || 'answered a dialog'}${info && info.message ? ': ' + clip(String(info.message), 500) : ''}` };
            }
            case 'evaluate': {
                const expr = String(step.expression || '').trim();
                if (!expr) return { ...base, ok: false, error: 'evaluate requires expression' };
                const evaluateWith = (fn, arg) => fn(arg).catch((e) => ({ __evalError: e && e.message ? e.message : String(e) }));
                let result;
                if (step.selector) {
                    // Element-scoped evaluate (Playwright MCP browser_evaluate
                    // with a target): `el` is the element node.
                    result = await evaluateWith((code) => page.locator(String(step.selector)).first().evaluate((el, src) => {
                        try {
                            // eslint-disable-next-line no-new-func
                            const fn = new Function('el', `return (${src})`);
                            const value = fn(el);
                            return (value && typeof value.then === 'function')
                                ? value.then((v) => JSON.parse(JSON.stringify(v)))
                                : JSON.parse(JSON.stringify(value));
                        } catch (e) {
                            return { __evalError: e && e.message ? e.message : String(e) };
                        }
                    }, code), expr);
                } else {
                    result = await evaluateWith((code) => page.evaluate((src) => {
                        try {
                            // eslint-disable-next-line no-new-func
                            const fn = new Function(`return (${src})`);
                            const value = fn();
                            return (value && typeof value.then === 'function')
                                ? value.then((v) => JSON.parse(JSON.stringify(v)))
                                : JSON.parse(JSON.stringify(value));
                        } catch (e) {
                            return { __evalError: e && e.message ? e.message : String(e) };
                        }
                    }, code), expr);
                }
                // Paged like html: continue a big result with offset/maxLength
                // instead of being cut (report #6). Binary data should still go
                // through the save/download actions - paging base64 is slow.
                const whole = typeof result === 'string' ? result : JSON.stringify(result);
                const from = Math.max(0, parseInt(step.offset, 10) || 0);
                const maxLen = Math.max(200, Math.min(parseInt(step.maxLength, 10) || MAX_EXTRACT_CHARS, 400_000));
                const slice = whole.slice(from, from + maxLen);
                const more = whole.length > from + slice.length;
                return {
                    ...base,
                    detail: clip(slice, maxLen)
                        + (more ? `\n...[chars ${from}-${from + slice.length} of ${whole.length}; call again with offset:${from + slice.length} (maxLength:${maxLen}). For binary data use the save/download action instead.]` : ''),
                };
            }
            case 'resize': {
                const w = parseInt(step.width, 10);
                const h = parseInt(step.height, 10);
                if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return { ...base, ok: false, error: 'resize requires width and height' };
                await resizeViewport(session, page, w, h);
                return { ...base, detail: `sized to ${w}x${h}` };
            }
            case 'emulateMedia': {
                const opts = {};
                if (step.colorScheme !== undefined) opts.colorScheme = step.colorScheme || null;
                if (step.reducedMotion !== undefined) opts.reducedMotion = step.reducedMotion || null;
                if (step.media !== undefined) opts.media = step.media || null;
                await page.emulateMedia(opts);
                return { ...base, detail: 'media features emulated' };
            }
            case 'tab': {
                const op = String(step.op || 'list');
                if (op === 'list') {
                    const titles = await Promise.all(session.pages.map((p) => p.title().catch(() => '')));
                    return { ...base, detail: clip(session.pages.map((p, idx) => `${idx}${p === session.page ? '*' : ' '}: ${titles[idx] || '(untitled)'} ${p.url()}`).join('\n')) };
                }
                if (op === 'new') {
                    const url = String(step.url || '').trim();
                    const opened = await openTab(session, url);
                    if (opened.error) return { ...base, ok: false, error: opened.error };
                    return { ...base, detail: `opened tab ${session.pages.length - 1}` };
                }
                const idx = parseInt(step.index, 10);
                if (op === 'select') {
                    selectPage(idx);
                    await rebindScreencast(session);
                    return { ...base, detail: `switched to tab ${idx}` };
                }
                if (op === 'close') {
                    if (session.pages.length === 1) return { ...base, ok: false, error: 'cannot close the last tab' };
                    const target = Number.isFinite(idx) ? idx : session.pages.length - 1;
                    if (target < 0 || target >= session.pages.length) return { ...base, ok: false, error: `invalid tab index ${target}` };
                    const closedActive = session.pages[target] === session.page;
                    await session.pages[target].close();
                    session.pages.splice(target, 1);
                    if (!session.pages.includes(session.page)) session.page = session.pages[session.pages.length - 1];
                    if (closedActive) await rebindScreencast(session);
                    return { ...base, detail: `closed tab ${target}` };
                }
                return { ...base, ok: false, error: `unknown tab op: ${op}` };
            }
            case 'wait': {
                const ms = parseInt(step.ms, 10);
                await page.waitForTimeout(Number.isFinite(ms) && ms > 0 ? Math.min(ms, 30_000) : 1_000);
                return { ...base, detail: `waited ${Number.isFinite(ms) && ms > 0 ? ms : 1000}ms` };
            }
            case 'waitForSelector': {
                if (!step.selector) return { ...base, ok: false, error: 'waitForSelector requires selector' };
                await page.waitForSelector(String(step.selector), { timeout: ACTION_TIMEOUT_MS });
                return { ...base, detail: `selector appeared: ${step.selector}` };
            }
            case 'waitForText': {
                const text = String(step.text || '').trim();
                if (!text) return { ...base, ok: false, error: 'waitForText requires text' };
                const timeout = Math.min(Math.max(parseInt(step.ms, 10) || 15_000, 1_000), 60_000);
                const loc = page.getByText(text, { exact: false }).first();
                await loc.waitFor({ state: step.gone === true ? 'detached' : 'visible', timeout });
                return { ...base, detail: `${step.gone === true ? 'text disappeared' : 'text appeared'}: ${text}` };
            }
            case 'waitForURL': {
                const target = String(step.urlOrRegex || '').trim();
                if (!target) return { ...base, ok: false, error: 'waitForURL requires urlOrRegex' };
                let matcher = target;
                if (target.startsWith('/') && target.lastIndexOf('/') > 0) {
                    const last = target.lastIndexOf('/');
                    try { matcher = new RegExp(target.slice(1, last), target.slice(last + 1)); } catch { matcher = target; }
                }
                await page.waitForURL(matcher, { timeout: ACTION_TIMEOUT_MS });
                return { ...base, detail: `URL matched: ${page.url()}` };
            }
            case 'snapshot': {
                let snap = await accessibilitySnapshot(page, step.selector ? String(step.selector) : undefined, {
                    boxes: step.boxes === true,
                    depth: parseInt(step.depth, 10) || undefined,
                });
                // `compact` collapses indentation/blank filler; `offset`/`maxLines`
                // page a big tree instead of returning one truncated blob (#8).
                if (step.compact === true) {
                    snap = snap.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l && l !== '-').join('\n');
                }
                const snapLines = snap.split('\n');
                const from = Math.max(0, parseInt(step.offset, 10) || 0);
                const maxLines = Math.max(1, Math.min(parseInt(step.maxLines, 10) || snapLines.length, 2000));
                const slice = snapLines.slice(from, from + maxLines);
                const more = snapLines.length > from + slice.length;
                return {
                    ...base,
                    detail: clip(slice.join('\n'))
                        + (more ? `\n...[lines ${from + 1}-${from + slice.length} of ${snapLines.length}; call again with offset:${from + slice.length} (add maxLines/compact for a smaller page)]` : ''),
                };
            }
            case 'find': {
                const text = String(step.text || '').trim();
                const regexSrc = String(step.regex || '').trim();
                if (!text && !regexSrc) return { ...base, ok: false, error: 'find requires text or regex' };
                let re = null;
                if (regexSrc) {
                    try { re = new RegExp(regexSrc); } catch { return { ...base, ok: false, error: `invalid regex: ${regexSrc}` }; }
                }
                const snap = await accessibilitySnapshot(page, step.selector ? String(step.selector) : undefined, {
                    boxes: false,
                });
                const lines = snap.split('\n');
                const needle = text.toLowerCase();
                const hits = [];
                lines.forEach((ln, idx) => { if (re ? re.test(ln) : ln.toLowerCase().includes(needle)) hits.push(idx); });
                const label = re ? `regex ${regexSrc}` : `"${text}"`;
                if (!hits.length) return { ...base, detail: `no matches for ${label}` };
                const out = hits.map((idx) => `-- match at line ${idx + 1} --\n${lines.slice(Math.max(0, idx - 2), idx + 3).join('\n')}`).join('\n\n');
                return { ...base, detail: clip(out) };
            }
            case 'console': {
                const lvl = String(step.level || 'info');
                const order = ['debug', 'info', 'warning', 'error'];
                const min = order.indexOf(lvl) >= 0 ? order.indexOf(lvl) : 1;
                const rows = [
                    ...session.pageErrors.map((t) => ({ level: 'error', text: t })),
                    ...session.consoleLog,
                ].filter((m) => order.indexOf(m.level) >= min);
                if (!rows.length) return { ...base, detail: '(no console messages at or above level: ' + lvl + ')' };
                return { ...base, detail: clip(rows.map((m, idx) => `${idx + 1}. [${m.level}] ${m.text}`).join('\n')) };
            }
            case 'network': {
                const includeStatic = step.static === true;
                const staticTypes = new Set(['image', 'font', 'stylesheet', 'script', 'media', 'other']);
                const filter = step.filter ? new RegExp(String(step.filter)) : null;
                const rows = session.networkLog.filter((n) => (includeStatic || !staticTypes.has(n.type)) && (!filter || filter.test(n.url)));
                if (!rows.length) return { ...base, detail: '(no non-static network requests captured)' };
                return { ...base, detail: clip(rows.map((n, idx) => `${idx + 1}. ${n.method} ${n.url} (${n.status === null ? '...' : n.status}) [${n.type}]`).join('\n')) };
            }
            case 'networkRequest': {
                const idx = parseInt(step.index, 10) - 1;
                const row = session.networkLog[idx];
                if (!row) return { ...base, ok: false, error: `networkRequest: no request at index ${step.index}` };
                if (row.bodyPromise) { try { await row.bodyPromise; } catch { /* binary */ } }
                const { bodyPromise: _bodyPromise, ...clean } = row;
                return { ...base, detail: clip(JSON.stringify(clean, null, 2)) };
            }
            case 'extract': {
                if (step.selector) {
                    const txt = await page.$eval(String(step.selector), (el) => (el.innerText || el.textContent || '').trim()).catch(() => null);
                    if (txt === null) return { ...base, ok: false, error: `selector not found: ${step.selector}` };
                    return { ...base, detail: clip(txt) };
                }
                const body = await page.evaluate(() => (document.body?.innerText || document.body?.textContent || '').trim());
                return { ...base, detail: clip(body) };
            }
            case 'html': {
                let htmlText;
                if (step.selector) {
                    htmlText = await page.$eval(String(step.selector), (el) => el.outerHTML || el.innerHTML || '').catch(() => null);
                    if (htmlText === null) return { ...base, ok: false, error: `selector not found: ${step.selector}` };
                } else {
                    htmlText = await page.content();
                }
                // Pageable + length-capped so a huge SPA document is searchable
                // instead of one truncated string (#8).
                const whole = String(htmlText);
                const from = Math.max(0, parseInt(step.offset, 10) || 0);
                const maxLen = Math.max(200, Math.min(parseInt(step.maxLength, 10) || MAX_EXTRACT_CHARS, 400_000));
                const slice = whole.slice(from, from + maxLen);
                const more = whole.length > from + slice.length;
                return {
                    ...base,
                    detail: clip(slice, maxLen)
                        + (more ? `\n...[chars ${from}-${from + slice.length} of ${whole.length}; call again with offset:${from + slice.length} (maxLength:${maxLen})]` : ''),
                };
            }
            case 'links': {
                const links = await page.$$eval(String(step.selector || 'a'), (els) => els.map((a) => a.href).filter(Boolean));
                const uniq = [...new Set(links)].slice(0, 200);
                return { ...base, detail: clip(uniq.join('\n')) };
            }
            case 'title': return { ...base, detail: await page.title() };
            case 'url': return { ...base, detail: page.url() };
            case 'screenshot': {
                // `selector` screenshots JUST that element (an image, a card) - the
                // report asked for this: a full-page shot of a complex page is a
                // lot of pixels for one small element. `fullPage` defaults to true
                // for legacy callers; the compact browser tool always sends it
                // explicitly (false = viewport, like Playwright MCP).
                const fullPage = step.fullPage === undefined ? true : step.fullPage === true;
                const shotOpts = {
                    timeout: ACTION_TIMEOUT_MS,
                    ...(step.type ? { type: String(step.type) } : {}),
                    ...(step.scale ? { scale: String(step.scale) } : {}),
                    ...(step.type === 'jpeg' && step.quality ? { quality: Number(step.quality) } : {}),
                };
                const buf = step.selector
                    ? await page.locator(String(step.selector)).screenshot(shotOpts)
                    : await page.screenshot({ ...shotOpts, fullPage });
                return { ...base, detail: Buffer.from(buf).toString('base64') };
            }
            case 'save': {
                // Save bytes from the page STRAIGHT to the workspace, avoiding the
                // tool-result size cap that made a base64 transfer impossible
                // (~11KB per call, needing 18 sliced evaluates). `expression` must
                // resolve to a data URL OR a plain base64 string; `selector` grabs
                // an <img>/<canvas>/<svg>.
                let dataUrl = null;
                if (step.expression) {
                    dataUrl = await page.evaluate((code) => {
                        try {
                            // eslint-disable-next-line no-new-func
                            const v = new Function(`return (${code})`)();
                            return (v && typeof v.then === 'function') ? v : v;
                        } catch { return null; }
                    }, String(step.expression)).catch(() => null);
                    if (dataUrl && typeof dataUrl.then === 'function') dataUrl = await dataUrl;
                } else if (step.selector) {
                    dataUrl = await page.evaluate((sel) => {
                        const el = document.querySelector(sel);
                        if (!el) return null;
                        try {
                            if (el.tagName === 'CANVAS') return el.toDataURL('image/png');
                            if (el.tagName === 'IMG') {
                                if (el.currentSrc && el.currentSrc.startsWith('data:')) return el.currentSrc;
                                const c = document.createElement('canvas');
                                c.width = el.naturalWidth || el.width;
                                c.height = el.naturalHeight || el.height;
                                c.getContext('2d').drawImage(el, 0, 0);
                                return c.toDataURL('image/png');
                            }
                            if (el.tagName === 'svg') {
                                const s = new XMLSerializer().serializeToString(el);
                                return 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(s)));
                            }
                        } catch { return null; }
                        return null;
                    }, String(step.selector)).catch(() => null);
                } else {
                    return { ...base, ok: false, error: 'save requires selector or expression' };
                }
                if (!dataUrl || typeof dataUrl !== 'string') return { ...base, ok: false, error: 'save: nothing to save (the selector did not match an img/canvas, or the expression returned no data URL)' };
                const mSave = /^data:[^;]+;base64,(.*)$/s.exec(dataUrl);
                const b64 = (mSave ? mSave[1] : dataUrl).trim();
                // Neither a data URL nor a base64 blob means the image was likely
                // canvas-TAINTED (cross-origin) and we fell back to a plain URL:
                // fail loudly instead of writing a garbage file.
                if (!mSave && !/^[A-Za-z0-9+/=\r\n]{64,}$/.test(b64)) {
                    return { ...base, ok: false, error: 'save: the value is neither a data URL nor base64 (an <img> from another origin can be canvas-tainted) - use an expression that returns a data URL, or fetch the bytes in the page' };
                }
                return { ...base, detail: b64, saveAs: true };
            }
            case 'download': {
                // Trigger (or await) a file download and capture its BYTES. The
                // download LISTENER already saved it under its real name, so
                // wait for that entry instead of Playwright's GUID artifact.
                const waitMs = Math.min(Math.max(parseInt(step.timeout, 10) || 30, 1), 120) * 1000;
                const before = (session.downloads || []).length;
                const startedAt = Date.now();
                if (step.selector) await page.click(String(step.selector), { timeout: ACTION_TIMEOUT_MS });
                let entry = null;
                while (Date.now() - startedAt < waitMs) {
                    const list = session.downloads || [];
                    if (list.length > before) {
                        const cand = list[list.length - 1];
                        if (cand.state !== 'downloading') { entry = cand; break; }
                    }
                    await new Promise((r) => setTimeout(r, 150));
                }
                if (!entry) return { ...base, ok: false, error: 'download: no download finished within the timeout (did the selector trigger one?)' };
                if (entry.state !== 'completed' || !entry.name) {
                    return { ...base, ok: false, error: 'download failed: ' + (entry.error || 'the browser did not finish the file') };
                }
                const dir = session.downloadsDir || downloadsDirFor(session.key, session.profileId);
                const filePath = require('path').join(dir, entry.name);
                let bytes;
                try { bytes = await require('fs').promises.readFile(filePath); } catch {
                    return { ...base, ok: false, error: 'download: the file disappeared before it could be read (' + entry.name + ')' };
                }
                return { ...base, detail: Buffer.from(bytes).toString('base64'), saveAs: true, suggestedName: entry.name };
            }
            case 'back': {
                await page.goBack({ timeout: ACTION_TIMEOUT_MS });
                return { ...base, detail: `back to ${page.url()}` };
            }
            case 'forward': {
                await page.goForward({ timeout: ACTION_TIMEOUT_MS });
                return { ...base, detail: `forward to ${page.url()}` };
            }
            case 'reload': {
                await page.reload({ waitUntil: 'domcontentloaded', timeout: ACTION_TIMEOUT_MS });
                return { ...base, detail: `reloaded ${page.url()}` };
            }
            case 'runCode': {
                const code = String(step.code || '').trim();
                if (!code) return { ...base, ok: false, error: 'runCode requires code (an async function: async (page) => {...})' };
                const fn = new Function(`return (${code})`)();
                if (typeof fn !== 'function') return { ...base, ok: false, error: 'runCode code must evaluate to a function' };
                const out = await fn(page);
                const whole = typeof out === 'string' ? out : JSON.stringify(out ?? null);
                return { ...base, detail: clip(whole, 20_000) };
            }
            case 'pdf': {
                const buf = await page.pdf({
                    format: String(step.format || 'A4'),
                    printBackground: step.printBackground !== false,
                    landscape: step.landscape === true,
                });
                return { ...base, detail: Buffer.from(buf).toString('base64') };
            }
            case 'storage': {
                const area = String(step.area || 'local');
                const op = String(step.op || 'list');
                if (area === 'cookie') {
                    const ctx = page.context();
                    if (op === 'list') {
                        const cookies = await ctx.cookies(step.url ? String(step.url) : undefined);
                        return { ...base, detail: clip(JSON.stringify(cookies, null, 2)) };
                    }
                    if (op === 'get') {
                        const cookies = await ctx.cookies(step.url ? String(step.url) : undefined);
                        const hit = cookies.find((c) => c.name === String(step.key || ''));
                        return { ...base, detail: clip(JSON.stringify(hit ?? null, null, 2)) };
                    }
                    if (op === 'set') {
                        if (!step.key) return { ...base, ok: false, error: 'storage cookie set requires key' };
                        const cookie = { name: String(step.key), value: String(step.value ?? '') };
                        if (step.domain) {
                            cookie.domain = String(step.domain);
                            cookie.path = String(step.path || '/');
                        } else {
                            cookie.url = String(step.url || page.url());
                        }
                        await ctx.addCookies([cookie]);
                        return { ...base, detail: `cookie set: ${step.key}` };
                    }
                    if (op === 'delete') {
                        await ctx.clearCookies({ name: String(step.key || '') });
                        return { ...base, detail: `cookie deleted: ${step.key || '(all named)'}` };
                    }
                    if (op === 'clear') {
                        await ctx.clearCookies();
                        return { ...base, detail: 'cookies cleared' };
                    }
                    return { ...base, ok: false, error: `unknown cookie storage op: ${op}` };
                }
                if (area !== 'local' && area !== 'session') return { ...base, ok: false, error: 'storage area must be cookie, local or session' };
                const result = await page.evaluate(({ area, op, key, value }) => {
                    const store = area === 'session' ? sessionStorage : localStorage;
                    if (op === 'list') return Object.fromEntries(Object.keys(store).map((k) => [k, store.getItem(k)]));
                    if (op === 'get') return store.getItem(key);
                    if (op === 'set') { store.setItem(key, value); return true; }
                    if (op === 'delete') { store.removeItem(key); return true; }
                    if (op === 'clear') { store.clear(); return true; }
                    return null;
                }, { area, op, key: String(step.key || ''), value: String(step.value ?? '') });
                return { ...base, detail: typeof result === 'string' ? result : JSON.stringify(result) };
            }
            case 'storageState': {
                const state = await page.context().storageState();
                return { ...base, detail: clip(JSON.stringify(state, null, 2)) };
            }
            case 'setStorageState': {
                const state = typeof step.state === 'string' ? JSON.parse(step.state) : step.state;
                if (!state || typeof state !== 'object') return { ...base, ok: false, error: 'setStorageState requires a state object' };
                if (Array.isArray(state.cookies) && state.cookies.length) await page.context().addCookies(state.cookies);
                if (Array.isArray(state.origins) && state.origins.length) {
                    await page.addInitScript((origins) => {
                        try {
                            const hit = origins.find((o) => o && o.origin === location.origin);
                            if (!hit) return;
                            for (const item of (hit.localStorage || [])) localStorage.setItem(String(item.name), String(item.value));
                        } catch { /* opaque origin */ }
                    }, state.origins);
                }
                return { ...base, detail: 'storage state applied' };
            }
            case 'networkState': {
                await page.context().setOffline(String(step.state || 'online') === 'offline');
                return { ...base, detail: `network ${String(step.state || 'online')}` };
            }
            case 'route': {
                const ctx = page.context();
                const routes = session.routes || (session.routes = []);
                const op = String(step.op || 'add');
                if (op === 'list') return { ...base, detail: JSON.stringify(routes) };
                const pattern = String(step.pattern || '').trim();
                if (!pattern) return { ...base, ok: false, error: 'route requires pattern' };
                if (op === 'remove') {
                    await ctx.unroute(pattern);
                    session.routes = routes.filter((p) => p !== pattern);
                    return { ...base, detail: `route removed: ${pattern}` };
                }
                if (op === 'add') {
                    const status = Number(step.status) || 200;
                    const body = step.body !== undefined ? String(step.body) : '';
                    const headers = {};
                    if (Array.isArray(step.headers)) {
                        for (const raw of step.headers) {
                            const text = String(raw);
                            const at = text.indexOf(':');
                            if (at > 0) headers[text.slice(0, at).trim()] = text.slice(at + 1).trim();
                        }
                    }
                    if (step.contentType) headers['content-type'] = String(step.contentType);
                    await ctx.route(pattern, async (route) => {
                        await route.fulfill({ status, body, headers });
                    });
                    if (!routes.includes(pattern)) routes.push(pattern);
                    return { ...base, detail: `route added: ${pattern} -> ${status}` };
                }
                return { ...base, ok: false, error: `unknown route op: ${op}` };
            }
            case 'config': {
                const info = {
                    url: page.url(),
                    title: await page.title().catch(() => ''),
                    viewport: page.viewportSize ? page.viewportSize() : null,
                    mode: session.mode || 'headless',
                    profile: session.profileId || 'default',
                    headless: session.mode !== 'stealth',
                };
                return { ...base, detail: JSON.stringify(info) };
            }
            case 'tracing': {
                const op = String(step.op || 'start');
                if (op === 'start') {
                    if (session.tracing) return { ...base, detail: 'tracing already started' };
                    await session.context.tracing.start({ screenshots: true, snapshots: true, sources: true });
                    session.tracing = true;
                    return { ...base, detail: 'tracing started' };
                }
                if (op === 'stop') {
                    if (!session.tracing) return { ...base, ok: false, error: 'tracing is not started; call tracing op:"start" first' };
                    const file = require('os').tmpdir() + '/vcore-trace-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.zip';
                    try {
                        await session.context.tracing.stop({ path: file });
                        session.tracing = false;
                        const buf = fs.readFileSync(file);
                        return { ...base, detail: buf.toString('base64'), saveAs: true, suggestedName: 'trace.zip' };
                    } finally {
                        try { fs.unlinkSync(file); } catch { /* already gone */ }
                    }
                }
                return { ...base, ok: false, error: `unknown tracing op: ${op}` };
            }
            case 'mouse': {
                const op = String(step.op || 'move');
                const button = ['left', 'right', 'middle'].includes(String(step.button)) ? String(step.button) : 'left';
                if (op === 'wheel') {
                    await page.mouse.wheel(Number(step.dx) || 0, Number(step.dy) || 0);
                    return { ...base, detail: `wheel ${Number(step.dx) || 0},${Number(step.dy) || 0}` };
                }
                const x = Number(step.x);
                const y = Number(step.y);
                if (!Number.isFinite(x) || !Number.isFinite(y)) return { ...base, ok: false, error: 'mouse requires x and y' };
                if (op === 'move') await page.mouse.move(x, y);
                else if (op === 'down') await page.mouse.down({ button });
                else if (op === 'up') await page.mouse.up({ button });
                else if (op === 'click') await page.mouse.click(x, y, { button });
                else return { ...base, ok: false, error: `unknown mouse op: ${op}` };
                return { ...base, detail: `mouse ${op} ${x},${y}` };
            }
            case 'verify': {
                if (!step.selector) return { ...base, ok: false, error: 'verify requires selector/ref' };
                const loc = page.locator(String(step.selector));
                const op = String(step.op || 'visible');
                if (op === 'list') {
                    const count = await loc.count();
                    return { ...base, detail: `count ${count}` };
                }
                const visible = await loc.first().isVisible().catch(() => false);
                return { ...base, detail: `${visible}` };
            }
            case 'locator': {
                const target = step.selector || (step.ref ? `aria-ref=${step.ref}` : '');
                if (!target) return { ...base, ok: false, error: 'locator requires selector/ref' };
                return { ...base, detail: String(target) };
            }
            case 'highlight': {
                const hide = String(step.op || 'show') === 'hide';
                if (hide) {
                    await page.evaluate(() => {
                        document.querySelectorAll('[data-vcore-highlight]').forEach((el) => {
                            el.style.outline = el.dataset.vcoreOldOutline || '';
                            delete el.dataset.vcoreOldOutline;
                            el.removeAttribute('data-vcore-highlight');
                        });
                    });
                    return { ...base, detail: 'highlights hidden' };
                }
                if (!step.selector) return { ...base, ok: false, error: 'highlight requires selector/ref' };
                const loc = page.locator(String(step.selector)).first();
                await loc.evaluate((el) => {
                    el.dataset.vcoreOldOutline = el.style.outline || '';
                    el.style.outline = '3px solid red';
                    el.setAttribute('data-vcore-highlight', '1');
                });
                return { ...base, detail: `highlighted ${step.selector}` };
            }
            default:
                return { ...base, ok: false, error: `unknown action: ${action}` };
        }
    }

    /** Run a linear step sequence against a thread's browser. */
    async function run(key, steps, opts) {
        // Serialized with `open`/`clearAll` for the same key: an agent run must
        // not race the panel's mode switch into the same profile dir.
        return withKeyLock(key, () => runLocked(key, steps, opts));
    }

    async function runLocked(key, steps, opts) {
        opts = opts || {};
        const totalTimeoutMs = Math.min(
            Math.max((parseInt(String(opts.timeout || 0), 10) || DEFAULT_TOTAL_TIMEOUT_MS / 1000) * 1000, 5_000),
            MAX_TOTAL_TIMEOUT_MS,
        );
        if (!Array.isArray(steps) || steps.length === 0) {
            return { ok: false, stepCount: 0, results: [], error: 'steps is required and must be a non-empty array' };
        }
        if (steps.length > MAX_STEPS) {
            return { ok: false, stepCount: 0, results: [], error: `too many steps (max ${MAX_STEPS})` };
        }
        const profile = normProfile(opts.profile || activeProfileOf(key));
        let session;
        try {
            session = await ensureSession(key, opts.storageState, opts.mode, profile, opts.downloadsDir);
            session.lastActor = 'agent';
            session.lastActorAt = Date.now();
            // An explicit profile from the agent must FOLLOW the panel when it is
            // open. With no panel there is nothing to follow (and starting a
            // screencast for an invisible run would be wasted work).
            if (opts.profile && activeProfileOf(key) !== profile
                && sessionsFor(key).some(([, s]) => s.visible)) {
                await makeActive(key, profile);
            }
        } catch (err) {
            return { ok: false, stepCount: 0, results: [], error: clip(String(err && err.message ? err.message : err), 2_000) };
        }

        const results = [];
        const startedAt = Date.now();
        for (let i = 0; i < steps.length; i++) {
            if (Date.now() - startedAt > totalTimeoutMs) {
                results.push({ step: i, action: (steps[i] && steps[i].action) || '?', ok: false, error: 'total timeout exceeded' });
                break;
            }
            const step = steps[i] || {};
            const action = String(step.action || '').trim();
            const base = { step: i, action, ok: true };
            try {
                if (step.optional && step.selector
                    && !['goto', 'wait', 'title', 'url', 'back', 'forward', 'reload', 'tab', 'console', 'network', 'dialog', 'evaluate', 'resize', 'waitForURL', 'snapshot', 'find'].includes(action)) {
                    const exists = await session.page.$(String(step.selector)).catch(() => null);
                    if (!exists) {
                        results.push({ ...base, detail: `skipped (optional, selector not found): ${step.selector}` });
                        continue;
                    }
                }
                // Any action can raise a native dialog (a select's change
                // handler, an upload, an evaluate that calls confirm()); the ones
                // that answer it themselves are skipped, the rest are raced so a
                // blocked page names the dialog instead of a bare 15s timeout.
                if (DIALOG_AWARE_ACTIONS.has(action)) {
                    results.push({ ...(await runOne(session, action, step)), step: i });
                } else {
                    const outcome = await actWithDialog(session, () => runOne(session, action, step));
                    if (outcome.dialog) {
                        results.push({
                            ...base,
                            detail: `${action} opened a ${outcome.dialog.type} dialog and the page is waiting`
                                + ` ("${outcome.dialog.message}") - answer it with a following { action: "dialog", accept: true|false } step`,
                        });
                        // The page is blocked, so nothing else can run - but a
                        // `dialog` step is exactly what the caller was told to
                        // send, and it must be allowed to answer it.
                        if (String((steps[i + 1] && steps[i + 1].action) || '').trim() !== 'dialog') break;
                        continue;
                    }
                    results.push({ ...(outcome.value), step: i });
                }
            } catch (err) {
                const held = session.pendingDialog ? session.pendingDialogInfo : null;
                results.push({
                    ...base,
                    ok: false,
                    error: held
                        ? clip(`${action} opened a ${held.type || 'dialog'} dialog and the page is waiting`
                            + ` ("${held.message || ''}") - answer it with a following { action: "dialog", accept: true|false } step`, 2_000)
                        : clip(String(err && err.message ? err.message : err), 2_000),
                });
                break;
            }
        }
        touch(session);
        return { ok: results.every((r) => r.ok), stepCount: results.length, results };
    }

    /** Open (or reuse) a session and start streaming frames to subscribers. */
    async function open(key, opts) {
        // Serialized per key: a concurrent `open` (the panel's mode switch racing
        // the API's mount-time open) must not launch the same profile twice.
        return withKeyLock(key, () => openLocked(key, opts));
    }

    /** Open ONE profile's tabs (restore them when it has no real page yet). */
    async function openProfile(key, entry, opts) {
        const profile = normProfile(entry.id);
        const session = await ensureSession(key, entry.storageState, opts.mode, profile, opts.downloadsDir);
        // Apply the panel's saved quality preset before the stream starts.
        if (typeof opts.preset === 'string' && Object.prototype.hasOwnProperty.call(SCREENCAST_PRESETS, opts.preset)) {
            session.screencastPreset = opts.preset;
        }
        // ... and its saved frame rate. Same reason: the CDP screencast fixes
        // everyNthFrame when it starts, so the value has to be on the session
        // BEFORE the first frame, not applied afterwards.
        if (opts.fps !== undefined && opts.fps !== null) {
            session.screencastFps = clampScreencastFps(opts.fps);
        }
        // Restore ONLY on a FRESH session (no real page yet). A session that
        // ALREADY has real pages IS the tab set; re-creating every restored tab
        // on top of it duplicated them on each panel open.
        const hasRealPages = session.pages.some((p) => {
            try { const u = p.url(); return Boolean(u) && u !== 'about:blank'; } catch { return false; }
        });
        if (!hasRealPages) {
            const restoreUrls = Array.isArray(entry.tabs)
                ? entry.tabs.map((t) => String(t && typeof t === 'object' ? t.url : t || '').trim()).filter(Boolean)
                : [];
            const firstUrl = restoreUrls[0] || String(entry.url || '').trim();
            if (firstUrl && session.page) {
                const cur = session.page.url();
                if (!cur || cur === 'about:blank') {
                    await gotoWithSchemeFallback(session.page, firstUrl, ACTION_TIMEOUT_MS, getState().resolveFile).catch(() => null);
                }
            }
            const vp = session.page && session.page.viewportSize ? session.page.viewportSize() : null;
            for (let i = 1; i < restoreUrls.length; i += 1) {
                if (session.pages.length >= MAX_TABS) break;
                const p = await session.context.newPage().catch(() => null);
                if (!p) break;
                p.setDefaultTimeout(ACTION_TIMEOUT_MS);
                session.pages.push(p);
                session.page = p;
                attachListeners(session);
                if (vp && session.mode !== 'stealth') { try { await p.setViewportSize(vp); } catch { /* headed: window rules */ } }
                await gotoWithSchemeFallback(p, restoreUrls[i], ACTION_TIMEOUT_MS, getState().resolveFile).catch(() => null);
            }
            if (restoreUrls.length > 1) logLine('browser: restored ' + session.pages.length + ' tab(s) [' + profile + ']');
        }
        // Re-activate the tab the caller was on, when it still exists.
        const want = String(entry.activeUrl || entry.url || '').trim();
        if (want) {
            const at = session.pages.findIndex((p) => { try { return p.url() === want; } catch { return false; } });
            if (at >= 0) session.page = session.pages[at];
        }
        if (opts.actor === 'agent' || opts.actor === 'user') {
            session.lastActor = opts.actor;
            session.lastActorAt = Date.now();
        }
        touch(session);
        return session;
    }

    async function openLocked(key, opts) {
        opts = opts || {};
        // Callers may send ONE profile (the agent's browser_open) or the whole
        // set (the panel restoring a thread). Keep that order: the strip shows
        // tabs grouped by profile in it.
        const requested = Array.isArray(opts.profiles) && opts.profiles.length
            ? opts.profiles
            : [{ id: opts.profile || DEFAULT_PROFILE, storageState: opts.storageState, tabs: opts.tabs, activeUrl: opts.activeUrl, url: opts.url }];
        const seen = new Set();
        const entries = [];
        for (const raw of requested) {
            const id = normProfile(raw && raw.id);
            if (seen.has(id)) continue;
            seen.add(id);
            entries.push({ ...(raw || {}), id });
        }
        // Sequential on purpose: parallel launches fight for CPU and make the
        // first paint slow on a small host.
        for (const entry of entries) await openProfile(key, entry, opts);
        const active = normProfile(opts.activeProfile || opts.profile || (entries[0] && entries[0].id));
        await makeActive(key, active);
        const s = findSession(key, active);
        // Seed frames: the CDP stream only emits on page CHANGE, so a static
        // page would leave the panel on "waiting for the first frame".
        void (async () => {
            for (const delay of [0, 150, 400, 800]) {
                if (delay) await new Promise((r) => setTimeout(r, delay));
                const cur = findSession(key, active);
                if (cur) await pushFrame(cur).catch(() => null);
            }
        })();
        return {
            visible: true,
            url: s && s.page ? s.page.url() : '',
            activeProfile: active,
            profiles: stateProfiles(key),
        };
    }

    /** Close a profile (or every profile of the thread) and return the
     *  storageState of each closed profile, for persistence. */
    async function close(key, opts) {
        opts = opts || {};
        const target = opts.profile ? normProfile(opts.profile) : null;
        const entries = target
            ? [[sessionId(key, target), findSession(key, target)]].filter(([, s]) => !!s)
            : sessionsFor(key);
        if (!entries.length) return { ok: true, closed: false, states: {} };
        const states = {};
        for (const [, session] of entries) {
            if (opts.captureState && session.context) {
                try { states[session.profileId] = await session.context.storageState(); } catch { /* best effort */ }
            }
            await closeSession(session, 'requested');
        }
        if (!sessionsFor(key).length) activeProfiles.delete(String(key || ''));
        const activeState = target ? states[target] : states[activeProfileOf(key)];
        return {
            ok: true,
            closed: true,
            states,
            // Backward compat for an older caller: the active profile's state.
            storageState: activeState ?? Object.values(states)[0] ?? null,
        };
    }

    /** True only for OUR OWN managed stealth profile dirs - the only ones a
     *  "clear all" may delete (never a real Chrome profile / dir override). */
    function isManagedProfileDir(dir) {
        try {
            const p = require('path');
            const os = require('os');
            const base = p.resolve(p.join(os.homedir(), '.vcore-cowork-browser-profile'));
            const target = p.resolve(dir);
            return target === base || target.startsWith(base + p.sep);
        } catch {
            return false;
        }
    }

    /** Best-effort in-place wipe of a LIVE session's cookies + site data. */
    async function clearSessionData(session) {
        try { if (session.context && session.context.clearCookies) await session.context.clearCookies(); } catch { /* ignore */ }
        const script = '(() => {'
            + 'try { localStorage.clear(); } catch (e) {}'
            + 'try { sessionStorage.clear(); } catch (e) {}'
            + 'try { if (window.indexedDB && indexedDB.databases) { indexedDB.databases().then((dbs) => dbs.forEach((d) => { if (d.name) indexedDB.deleteDatabase(d.name); })); } } catch (e) {}'
            + 'try { if (typeof caches !== "undefined") { caches.keys().then((ks) => ks.forEach((k) => caches.delete(k))); } } catch (e) {}'
            + 'return true; })()';
        for (const p of (session.pages || [])) {
            try { await p.evaluate(script); } catch { /* about:blank / cross-origin */ }
        }
    }

    /**
     * Clear ALL browsing data for a key: cookies + site data + any persisted
     * session. In STEALTH mode it also deletes our managed persistent profile so
     * a login/history cannot survive. Reopens when the browser was visible.
     */
    async function clearAll(key, opts) {
        opts = opts || {};
        return withKeyLock(key, () => clearAllLocked(key, opts));
    }

    async function clearAllLocked(key, opts) {
        opts = opts || {};
        const entries = sessionsFor(key);
        const clearingAll = !opts.profile;
        const active = opts.profile ? normProfile(opts.profile) : activeProfileOf(key);
        const targets = opts.profile ? entries.filter(([, s]) => s.profileId === active) : entries;
        const current = findSession(key, active) || (targets[0] && targets[0][1]) || null;
        const mode = (current && current.mode) || 'headless';
        const visible = targets.some(([, s]) => s.visible);
        let profileCleared = false;
        let shared = false;
        if (!entries.length) {
            // The panel closed the browser first: there is no LIVE session to
            // capture, but "Clear all" must still delete OUR managed stealth
            // dirs for this key (never the COWORK_BROWSER_PROFILE_DIR override).
            try {
                const fs = require('fs');
                const os = require('os');
                const p = require('path');
                const safeKey = String(key || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
                const base = p.join(os.homedir(), '.vcore-cowork-browser-profile');
                const dirs = [p.join(base, safeKey)];
                const profilesRoot = p.join(base, 'profiles');
                if (fs.existsSync(profilesRoot)) {
                    for (const name of fs.readdirSync(profilesRoot)) {
                        if (name.startsWith(safeKey + '--')) dirs.push(p.join(profilesRoot, name));
                    }
                }
                for (const d of dirs) {
                    try { fs.rmSync(d, { recursive: true, force: true }); profileCleared = true; } catch { /* best effort */ }
                }
            } catch { /* best effort */ }
        }
        for (const [, s] of targets) {
            const dir = s.profileDir;
            // SAFETY: only ever wipe a profile WE own. The in-memory headless
            // context is always ours; a stealth profile counts as ours only when
            // it is one of our managed dirs. A COWORK_BROWSER_PROFILE_DIR
            // override may point at the user's REAL Chrome profile - wiping that
            // would delete their own cookies.
            const owned = s.mode !== 'stealth' || !dir || isManagedProfileDir(dir);
            if (owned) await clearSessionData(s);
            else shared = true;
            await closeSession(s, 'clear all');
            if (owned && s.mode === 'stealth' && dir) {
                try {
                    require('fs').rmSync(dir, { recursive: true, force: true });
                    profileCleared = true;
                } catch { /* best effort */ }
            }
        }
        if (clearingAll) activeProfiles.delete(String(key || ''));
        // NOTE: call the UNLOCKED variant on purpose - `clearAll` already holds
        // this key's lock, and `open()` would deadlock on it.
        // A per-PROFILE clear keeps that jar in the strip (reopened empty); a
        // clear-ALL only reopens when the browser was visible.
        const shouldReopen = clearingAll ? visible : true;
        if (shouldReopen) {
            const keepActive = clearingAll ? active : activeProfileOf(key);
            await openLocked(key, { mode, profiles: [{ id: active }], activeProfile: keepActive }).catch(() => null);
        }
        logLine('browser: cleared ' + (clearingAll ? 'ALL' : 'profile ' + active) + ' (' + key + ') profiles=' + targets.length + ' mode=' + mode + ' profileCleared=' + profileCleared + ' sharedProfile=' + shared);
        return { ok: true, mode, profileCleared, sharedProfile: shared };
    }

    /** Current state of a thread's browser (null when no profile is live). */
    function stateOf(key) {
        const live = sessionsFor(key).filter(([, s]) => s.browser);
        if (!live.length) return null;
        const active = activeProfileOf(key);
        const s = findSession(key, active) || live[0][1];
        const tabs = [];
        let activeIndex = 0;
        const profiles = [];
        for (const [, p] of live) {
            const start = tabs.length;
            const pTabs = p.pages.map((page, index) => {
                const tab = { url: page.url(), title: page.__vcoreTitle || '', profile: p.profileId, index };
                if (p === s && page === s.page) activeIndex = start + index;
                return tab;
            });
            tabs.push(...pTabs);
            profiles.push({
                id: p.profileId,
                mode: p.mode || 'headless',
                tabs: pTabs.map((t) => ({ url: t.url, title: t.title })),
                activeIndex: Math.max(0, p.pages.indexOf(p.page)),
            });
        }
        return {
            visible: !!s.visible,
            url: s.page ? s.page.url() : '',
            title: '',
            tabs,
            activeIndex,
            busy: false,
            viewport: s.page && s.page.viewportSize ? s.page.viewportSize() : null,
            mode: s.mode || 'headless',
            profiles,
            activeProfile: s.profileId,
            actor: s.lastActor || null,
            actorAt: s.lastActorAt || 0,
            // JS dialog waiting for an answer: the panel renders its own modal
            // (Chromium's native one never reaches the screencast).
            pendingDialog: s.pendingDialogInfo || null,
            // Last JS dialog the site opened: the panel shows it so an alert is
            // never silent.
            lastDialog: s.lastDialog || null,
            // Which device is RECORDING right now and whether it is saying
            // anything. Without this, a silent capture looks identical to a
            // working one from every other surface (the switch is on, ffmpeg
            // runs, no error) - the exact hole that made a cable with nothing
            // routed into it so hard to see.
            audio: (() => {
                const cap = audioCaptures.get(key);
                if (!cap) return { active: false, device: null, bytes: 0, silentMs: 0 };
                return {
                    active: true,
                    device: cap.device,
                    bytes: cap.bytes,
                    // > 0 = no non-zero sample yet/for that long. A quiet page is
                    // real silence, so this is a hint, never an error.
                    silentMs: Date.now() - (cap.lastSignalAt || cap.startAt),
                };
            })(),
        };
    }

    /** Capture a fresh screenshot (base64 JPEG). */
    async function screenshot(key, opts) {
        opts = opts || {};
        const s = findSession(key, opts.profile || activeProfileOf(key));
        if (!s || !s.page) return null;
        try {
            const buf = opts.viewportOnly === false
                ? await s.page.screenshot({ fullPage: true })
                : await s.page.screenshot({ type: 'jpeg', quality: screencastOpts(s.screencastPreset).quality });
            touch(s);
            return Buffer.from(buf).toString('base64');
        } catch {
            return null;
        }
    }

    /**
     * Guess a file extension from magic bytes (first 12 bytes). Used for
     * downloads the server sent without a usable filename (bare UUID, no
     * extension): renaming with the guessed extension makes the file open
     * correctly. Returns '' when unknown - the file is kept as-is.
     */
    function sniffExt(dir, name) {
        try {
            const fd = require('fs').openSync(require('path').join(dir, name), 'r');
            const buf = Buffer.alloc(12);
            const n = require('fs').readSync(fd, buf, 0, 12, 0);
            require('fs').closeSync(fd);
            if (n < 4) return '';
            if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
            if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
            if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return '.gif';
            if (buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) return '.pdf';
            if (n >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return '.webp';
            if (n >= 8 && buf.toString('ascii', 4, 8) === 'ftyp') return '.mp4';
            if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) return '.zip';
            if (buf[0] === 0x1f && buf[1] === 0x8b) return '.gz';
            if (buf[0] === 0x25 && buf[1] === 0x21) return '.ps';
            if (n >= 4 && buf.toString('ascii', 0, 4) === 'fLaC') return '.flac';
            if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) return '.mp3';
        } catch { /* unreadable - keep as-is */ }
        return '';
    }

    /**
     * Files this key's sessions have downloaded (agent-driven AND manual
     * clicks - both land in the session downloads dir). In-flight Chromium
     * partials (`.crdownload`) are hidden: they are not complete files yet.
     * Extensionless files carry a sniffed `ext` so the sync can save them
     * with an extension that actually opens.
     */
    function downloads(key) {
        const out = [];
        for (const [, s] of sessionsFor(key)) {
            const dir = s.downloadsDir || downloadsDirFor(key, s.profileId);
            let names;
            try { names = require('fs').readdirSync(dir); } catch { continue; }
            for (const name of names) {
                if (!name || /^\./.test(name) || /\.crdownload$/i.test(name) || /\.part$/i.test(name) || /\.tmp$/i.test(name)) continue;
                try {
                    const st = require('fs').statSync(require('path').join(dir, name));
                    if (!st.isFile()) continue;
                    const entry = { profile: s.profileId, name, sizeBytes: st.size, mtimeMs: st.mtimeMs };
                    if (!/\.[a-z0-9]{2,5}$/i.test(name)) {
                        const ext = sniffExt(dir, name);
                        if (ext) entry.ext = ext;
                    }
                    out.push(entry);
                } catch { /* vanished mid-list */ }
            }
        }
        out.sort((a, b) => b.mtimeMs - a.mtimeMs);
        return out;
    }

    /**
     * Move one downloaded file into the workspace (same machine, so this is
     * a plain rename - no bytes travel). `destRel` is workspace-relative
     * (e.g. `.vcore/browser/downloads/report.pdf`) and resolves inside the
     * shared folder, the same confinement as every other write endpoint.
     * Never overwrites: a taken name gets a (1), (2), ... suffix, and the
     * FINAL name is returned so the API can report the real workspace path.
     */
    function keepDownload(key, profile, name, destRel) {
        const s = findSession(key, normProfile(profile));
        if (!s) throw Object.assign(new Error('No browser session for this download.'), { status: 404 });
        const dir = s.downloadsDir || downloadsDirFor(key, s.profileId);
        const file = require('path').join(dir, require('path').basename(String(name || '')));
        if (!file.startsWith(dir)) throw Object.assign(new Error('Invalid download name.'), { status: 400 });
        let st;
        try { st = require('fs').statSync(file); } catch { throw Object.assign(new Error('Download not found.'), { status: 404 }); }
        if (!st.isFile()) throw Object.assign(new Error('Download not found.'), { status: 404 });
        const clean = String(destRel || '').replace(/\\/g, '/')
            .split('/')
            .map((p) => p.replace(/[^a-zA-Z0-9._-]/g, '_'))
            .filter(Boolean)
            .join('/');
        if (!clean) throw Object.assign(new Error('Invalid destination.'), { status: 400 });
        const resolveDest = getState().resolveFile;
        if (typeof resolveDest !== 'function') throw Object.assign(new Error('Workspace file access is unavailable.'), { status: 500 });
        let dest = resolveDest(clean);
        // Already in the workspace (the session saves downloads straight into
        // files/.vcore/browser/downloads): nothing to move. Renaming it onto
        // itself used to spin "name (1) (1) ..." chains.
        try {
            if (require('path').resolve(dest) === require('path').resolve(file)) {
                touch(s);
                return { name: require('path').basename(file), alreadyInPlace: true };
            }
        } catch { /* fall through to a real move */ }
        if (fsSafeExists(dest)) {
            const ext = require('path').extname(dest);
            const stem = dest.slice(0, dest.length - ext.length);
            let n = 1;
            while (n < 1000 && fsSafeExists(`${stem} (${n})${ext}`)) n++;
            dest = `${stem} (${n})${ext}`;
        }
        try { require('fs').mkdirSync(require('path').dirname(dest), { recursive: true }); } catch { /* ignore */ }
        require('fs').renameSync(file, dest);
        touch(s);
        return { name: require('path').basename(dest) };
    }

    function fsSafeExists(p) {
        try { return require('fs').existsSync(p); } catch { return false; }
    }

    /**
     * Stop ONE in-flight download (Playwright `download.cancel()`). The partial
     * file is removed so nothing half-written is left in the workspace.
     */
    function cancelDownload(key, id) {
        for (const [, s] of sessionsFor(key)) {
            const entry = (s.downloads || []).find((d) => d.id === id);
            if (!entry) continue;
            if (entry.state !== 'downloading') return { ok: false, error: 'that download already finished' };
            try { void entry.__dl?.cancel?.().catch(() => undefined); } catch { /* already gone */ }
            entry.state = 'canceled';
            entry.error = 'Canceled by the user.';
            entry.finishedAt = Date.now();
            if (entry.name) {
                try { require('fs').unlinkSync(require('path').join(s.downloadsDir || downloadsDirFor(key, s.profileId), entry.name)); } catch { /* not written yet */ }
            }
            return { ok: true };
        }
        return { ok: false, error: 'download not found' };
    }

    /** Safe file name for a download (keeps the real name when usable). */
    function sanitizeDownloadName(name) {
        const base = require('path').basename(String(name || '').replace(/\\/g, '/'));
        // oxlint-disable-next-line no-control-regex -- stripping control chars from a downloaded file name is intentional
        const clean = base.replace(/[<>:"|?*\u0000-\u001f]/g, '_').trim();
        return clean || 'download';
    }

    /** `dir/name` or `dir/name (n).ext` - never overwrites an existing file. */
    function uniquePath(dir, name) {
        const p = require('path');
        let dest = p.join(dir, name);
        if (!fsSafeExists(dest)) return dest;
        const ext = p.extname(name);
        const stem = name.slice(0, name.length - ext.length);
        let n = 1;
        while (n < 1000 && fsSafeExists(p.join(dir, `${stem} (${n})${ext}`))) n++;
        return p.join(dir, `${stem} (${n})${ext}`);
    }

    /**
     * Download PROGRESS for this key (newest first) - powers the browser
     * panel's download list, Chrome-style. Entries are in-memory per session.
     */
    function downloadList(key) {
        const out = [];
        for (const [, s] of sessionsFor(key)) {
            for (const d of (s.downloads || [])) {
                out.push({ ...d, profile: s.profileId });
            }
        }
        out.sort((a, b) => b.startedAt - a.startedAt);
        return out.slice(0, 50);
    }

    /** Panel interactions (viewport coordinates / text / keys). */
    async function interact(key, op, args) {
        args = args || {};
        let profile = normProfile(args.profile || activeProfileOf(key));
        // `newProfile` asks the agent to mint an id (the panel's "+ isolated").
        // It only makes sense for a `tab new`.
        if (op === 'tab' && String(args.op || '') === 'new' && args.newProfile) {
            profile = newProfileId(key);
        }
        let s = findSession(key, profile);
        // A profile exists as soon as it has a session. A `tab new` in an
        // unknown profile CREATES it (that is how "isolated tab" starts).
        if ((!s || !s.page) && op === 'tab' && String(args.op || '') === 'new') {
            const current = findSession(key, activeProfileOf(key));
            const mode = args.mode || (current && current.mode) || 'headless';
            try {
                s = await ensureSession(key, args.storageState, mode, profile);
            } catch (err) {
                return { ok: false, error: String(err && err.message ? err.message : err) };
            }
        }
        if (!s || !s.page) return { ok: false, error: 'no browser session' };
        s.lastActor = 'user';
        s.lastActorAt = Date.now();
        try {
            switch (op) {
                // Browser audio on THIS machine: the panel flips it on, the agent
                // records its own session (see the audio section above).
                case 'audio': {
                    if (args.on === false) {
                        return { ok: true, enabled: false, stopped: stopAudioCapture(key) };
                    }
                    return await startAudioCapture(key);
                }
                case 'goto': {
                    const url = String(args.url || '').trim();
                    if (!url) return { ok: false, error: 'url is required' };
                    await gotoWithSchemeFallback(s.page, url, ACTION_TIMEOUT_MS, getState().resolveFile);
                    break;
                }
                case 'nav': {
                    if (args.op === 'back') await s.page.goBack({ timeout: ACTION_TIMEOUT_MS });
                    else if (args.op === 'forward') await s.page.goForward({ timeout: ACTION_TIMEOUT_MS });
                    else await s.page.reload({ waitUntil: 'domcontentloaded', timeout: ACTION_TIMEOUT_MS });
                    break;
                }
                case 'resize': await resizeViewport(s, s.page, Number(args.width), Number(args.height)); break;
                // Tabs from the PANEL (remote). Same semantics as the agent's
                // `tab` step, and the live stream follows the active tab.
                case 'tab': {
                    const tabOp = String(args.op || 'list');
                    if (tabOp === 'list') {
                        const titles = await Promise.all(s.pages.map((p) => p.title().catch(() => '')));
                        return {
                            ok: true,
                            profile: s.profileId,
                            tabs: s.pages.map((p, idx) => ({ index: idx, profile: s.profileId, url: p.url(), title: titles[idx] || '', active: p === s.page })),
                        };
                    }
                    if (tabOp === 'new') {
                        const opened = await openTab(s, String(args.url || '').trim());
                        if (opened.error) return { ok: false, error: opened.error };
                        await makeActive(key, s.profileId);
                        touch(s);
                        return { ok: true, profile: s.profileId };
                    }
                    if (tabOp === 'isolate') {
                        // Duplicate the tab into a DIFFERENT profile: from then on
                        // that copy has its own cookie jar. The source tab is left
                        // alone on purpose - closing it here would either kill the
                        // user's page or strand an empty profile.
                        const srcIdx = Number(args.index);
                        const src = Number.isInteger(srcIdx) && s.pages[srcIdx] ? s.pages[srcIdx] : s.page;
                        const url = String(args.url || (src ? src.url() : '') || '').trim();
                        if (!url || url === 'about:blank') return { ok: false, error: 'This tab has no page to duplicate yet.' };
                        let target = args.newProfile ? normProfile(args.newProfile) : newProfileId(key);
                        if (target === s.profileId) target = newProfileId(key);
                        const targetSession = await ensureSession(key, args.storageState, args.mode || s.mode, target);
                        const opened = await openTab(targetSession, url);
                        if (opened.error) return { ok: false, error: opened.error };
                        await makeActive(key, target);
                        return { ok: true, profile: target, url };
                    }
                    const idx = Number(args.index);
                    if (tabOp === 'select') {
                        if (!Number.isInteger(idx) || idx < 0 || idx >= s.pages.length) return { ok: false, error: `invalid tab index ${args.index}` };
                        const wasActive = activeProfileOf(key) === s.profileId;
                        s.page = s.pages[idx];
                        s.page.setDefaultTimeout(ACTION_TIMEOUT_MS);
                        // Selecting a tab in ANOTHER profile also switches the
                        // visible/profile pointer; within the SAME profile the CDP
                        // screencast must be re-bound to the new page.
                        if (wasActive) {
                            s.visible = true;
                            await rebindScreencast(s);
                        } else {
                            await makeActive(key, s.profileId);
                        }
                        touch(s);
                        return { ok: true, profile: s.profileId };
                    }
                    if (tabOp === 'closeProfile') {
                        if (s.profileId === DEFAULT_PROFILE) {
                            return { ok: false, error: 'The default profile cannot be closed.' };
                        }
                        const pid = await closeProfileSession(key, s);
                        return { ok: true, closedProfile: pid };
                    }
                    if (tabOp === 'close') {
                        // Last tab of an ISOLATED profile = close that whole profile.
                        // The DEFAULT profile keeps its last tab (the shared jar is
                        // the panel's home).
                        if (s.pages.length === 1 && s.profileId !== DEFAULT_PROFILE) {
                            const pid = await closeProfileSession(key, s);
                            return { ok: true, closedProfile: pid };
                        }
                        if (s.pages.length === 1) return { ok: false, error: 'cannot close the last tab' };
                        const target = Number.isFinite(idx) ? idx : s.pages.length - 1;
                        if (target < 0 || target >= s.pages.length) return { ok: false, error: `invalid tab index ${args.index}` };
                        const closedActive = s.pages[target] === s.page;
                        await s.pages[target].close();
                        s.pages.splice(target, 1);
                        if (!s.pages.includes(s.page)) s.page = s.pages[s.pages.length - 1];
                        if (closedActive && s.visible) await rebindScreencast(s);
                        touch(s);
                        return { ok: true };
                    }
                    return { ok: false, error: `unknown tab op: ${tabOp}` };
                }
                // Change the stream quality. Restarting the CDP screencast is the
                // only way to apply new quality/size (they are set at start).
                case 'quality': {
                    const preset = String(args.preset || '');
                    s.screencastPreset = Object.prototype.hasOwnProperty.call(SCREENCAST_PRESETS, preset) ? preset : 'standard';
                    await disableScreencast(s);
                    await enableScreencast(s);
                    await pushFrame(s).catch(() => null);
                    break;
                }
                // Frame rate of the live view (see SCREENCAST_FPS). The panel
                // offers 30 (default) and 60 ("high performance"); anything else
                // is clamped, so a stale client cannot ask for 1000. Like the
                // preset, `everyNthFrame` is fixed when the screencast starts,
                // so a change restarts it - and needs a NEW pacer, whose
                // interval is fixed in the constructor.
                case 'stream': {
                    let changed = false;
                    if (args.fps !== undefined && args.fps !== null) {
                        const next = clampScreencastFps(args.fps);
                        if (next !== screencastFpsOf(s)) {
                            s.screencastFps = next;
                            changed = true;
                        }
                    }
                    if (typeof args.preset === 'string'
                        && Object.prototype.hasOwnProperty.call(SCREENCAST_PRESETS, args.preset)
                        && args.preset !== s.screencastPreset) {
                        s.screencastPreset = args.preset;
                        changed = true;
                    }
                    if (changed) {
                        if (s.screencastPacer) {
                            s.screencastPacer.dispose();
                            s.screencastPacer = null;
                        }
                        await disableScreencast(s);
                        await enableScreencast(s);
                        await pushFrame(s).catch(() => null);
                    }
                    touch(s);
                    return { ok: true, fps: screencastFpsOf(s), preset: s.screencastPreset };
                }
                case 'click': await s.page.mouse.click(Number(args.x), Number(args.y)); break;
                case 'dblclick': await s.page.mouse.dblclick(Number(args.x), Number(args.y)); break;
                // Press / drag / release, streamed as separate ops so a native
                // text selection can be made: a selection needs down -> move... ->
                // up, which a single `click` cannot express. `mouseOp` is
                // down | move | up; button defaults to left. Forwarding the moves
                // live also makes the user SEE the selection grow (each page
                // change emits a screencast frame).
                case 'mouse': {
                    const mx = Number(args.x);
                    const my = Number(args.y);
                    const mouseOp = String(args.mouseOp || 'move');
                    const button = ['left', 'right', 'middle'].includes(String(args.button)) ? String(args.button) : 'left';
                    // Remember where the pointer is: the input self-check probes
                    // with a move to THIS point, so it never disturbs a hover.
                    if (Number.isFinite(mx) && Number.isFinite(my)) s.pointer = { x: mx, y: my };
                    if (mouseOp === 'down') { await s.page.mouse.move(mx, my); await s.page.mouse.down({ button }); }
                    else if (mouseOp === 'up') { await s.page.mouse.move(mx, my); await s.page.mouse.up({ button }); }
                    else await s.page.mouse.move(mx, my);
                    break;
                }
                case 'type': {
                    const txt = String(args.text || '');
                    if (txt.length > 1) await s.page.keyboard.insertText(txt);
                    else if (txt.length === 1) await s.page.keyboard.type(txt);
                    break;
                }
                case 'key': {
                    // `key` here is the SESSION key (the thread id) - the key to
                    // PRESS arrives in `press`. Reading `args.key` pressed the
                    // thread id, and Playwright threw "Unknown key: <uuid>", so
                    // the panel's Enter/Tab looked unhandled on a REMOTE
                    // workspace.
                    const keyName = String(args.press ?? '').trim();
                    if (!keyName) throw new Error('key requires `press` (the key name, e.g. Enter)');
                    await s.page.keyboard.press(keyName);
                    break;
                }
                case 'scroll': {
                    const dx = Number(args.dx) || 0;
                    const dy = Number(args.dy) || 0;
                    if (args.x != null && args.y != null) {
                        const nx = Number(args.x);
                        const ny = Number(args.y);
                        if (!s.pointer || s.pointer.x !== nx || s.pointer.y !== ny) {
                            s.pointer = { x: nx, y: ny };
                            await s.page.mouse.move(nx, ny);
                        }
                    }
                    await s.page.mouse.wheel(dx, dy);
                    break;
                }
                case 'hover': {
                    const hx = Number(args.x);
                    const hy = Number(args.y);
                    if (Number.isFinite(hx) && Number.isFinite(hy)) s.pointer = { x: hx, y: hy };
                    await s.page.mouse.move(hx, hy);
                    const now = Date.now();
                    let shape = s.__lastCursor || 'default';
                    if (now - (s.__lastCursorProbeAt || 0) >= 100) {
                        s.__lastCursorProbeAt = now;
                        shape = await s.page.evaluate(([px, py]) => {
                            try {
                                const el = document.elementFromPoint(px, py);
                                if (!el) return 'default';
                                const tag = el.tagName.toLowerCase();
                                if (tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable) return 'text';
                                if (tag === 'a' || tag === 'button' || tag === 'summary' || tag === 'label'
                                    || el.closest('a, button, [role="button"], [onclick]')) return 'pointer';
                                return 'default';
                            } catch { return 'default'; }
                        }, [hx, hy]).catch(() => 'default');
                        s.__lastCursor = String(shape || 'default');
                    }
                    touch(s);
                    return { ok: true, cursor: String(shape || 'default') };
                }
                // Clipboard bridge for the panel's Ctrl+C / Ctrl+V / Ctrl+X.
                // The browser is headless and has no clipboard permission, so a
                // real Ctrl+C would copy into Chromium's own clipboard and the
                // user's OS clipboard would never see it. These ops move the
                // text explicitly instead.
                case 'selection': {
                    const text = await s.page.evaluate(() => {
                        const el = document.activeElement;
                        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
                            const start = el.selectionStart || 0;
                            const end = el.selectionEnd || 0;
                            return end > start ? String(el.value).slice(start, end) : '';
                        }
                        return String(window.getSelection() ? window.getSelection().toString() : '');
                    });
                    touch(s);
                    return { ok: true, text };
                }
                case 'insert': await s.page.keyboard.insertText(String(args.text || '')); break;
                case 'delete': await s.page.keyboard.press('Delete'); break;
                // The page's HTML, for the panel's "Add Element to Chat".
                case 'html': {
                    const html = await s.page.evaluate(() => document.documentElement.outerHTML);
                    touch(s);
                    return { ok: true, html: String(html || '') };
                }
                // The element at a viewport point (VS Code-style "Add Element
                // to Chat"): the panel sends the click position and gets back
                // that element's markup plus its box, so it can highlight it.
                case 'element': {
                    const result = await s.page.evaluate(([px, py]) => {
                        const el = document.elementFromPoint(px, py);
                        if (!el) return null;
                        const rect = el.getBoundingClientRect();
                        const tag = el.tagName.toLowerCase();
                        const id = el.id ? '#' + el.id : '';
                        const cls = el.classList.length ? '.' + el.classList[0] : '';
                        // The nearest link (a click target is often a child of it):
                        // lets the panel offer "Open link in new tab".
                        const anchor = el.closest ? el.closest('a') : null;
                        const href = anchor && anchor.href ? anchor.href : null;
                        return {
                            html: el.outerHTML,
                            selector: tag + id + cls,
                            tag,
                            href,
                            box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
                        };
                    }, [Number(args.x), Number(args.y)]);
                    touch(s);
                    if (!result) return { ok: false, error: 'No element at that position.' };
                    return { ok: true, ...result };
                }
                default: return { ok: false, error: `unknown op: ${op}` };
            }
            touch(s);
            return { ok: true, url: s.page.url() };
        } catch (err) {
            return { ok: false, error: String(err && err.message ? err.message : err) };
        }
    }

    /** Close every session (process shutdown). */
    async function closeAll() {
        for (const session of [...sessions.values()]) {
            await closeSession(session, 'shutdown').catch(() => null);
        }
    }

    // ── WebSocket: live frame stream ──────────────────────────────────────

    server.on('upgrade', (req, socket, _head) => {
        let url;
        try {
            url = new URL(req.url, 'http://localhost');
        } catch {
            socket.destroy();
            return;
        }
        if (url.pathname !== '/api/browser/ws') {
            // Not ours - leave the socket alone so another upgrade handler
            // (e.g. the terminal PTY) can serve it.
            return;
        }

        const state = getState();
        const header = String(req.headers['authorization'] || '');
        const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
        // The `key` must be read BEFORE the auth check: a ticket is bound to it.
        const key = url.searchParams.get('key') || '';
        const ticket = url.searchParams.get('ticket') || '';
        // Auth: see terminal.js - a one-shot `?ticket=` or an Authorization
        // header. `?token=` is deliberately gone: keeping it would keep the
        // reverse-shell EDR signature alive.
        const ok = ticket
            ? redeemTicket(ticket, url.pathname, key)
            : Array.isArray(state.tokens) && !!bearer && state.tokens.some((t) => timingSafeEqualStr(bearer, t));
        if (!ok) {
            socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
        }

        if (!key) {
            socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
        }

        const wsKey = req.headers['sec-websocket-key'];
        if (!wsKey) {
            socket.destroy();
            return;
        }
        const accept = crypto.createHash('sha1')
            .update(wsKey + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
            .digest('base64');
        socket.write(
            'HTTP/1.1 101 Switching Protocols\r\n' +
            'Upgrade: websocket\r\n' +
            'Connection: Upgrade\r\n' +
            'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n',
        );
        socket.setNoDelay(true);

        const id = crypto.randomBytes(8).toString('hex');
        // No `buffered` field: backpressure is read from `socket.writableLength`
        // (the old counter was never updated, so it never dropped anything).
        const stream = { id, socket, key };
        streams.set(id, stream);
        logLine('browser: stream ' + id + ' attached to ' + key);
        audit({ action: 'browser', event: 'stream-open', key, peer: req.socket ? req.socket.remoteAddress : '' }, logLine);

        // Seed a frame immediately so the panel is not blank.
        const s = findSession(key, activeProfileOf(key));
        if (s) void pushFrame(s);

        let frameBuf = Buffer.alloc(0);
        let wsInputChain = Promise.resolve();
        const wsPointerSeq = new Map();
        socket.on('data', (chunk) => {
            frameBuf = Buffer.concat([frameBuf, chunk]);
            for (;;) {
                const frame = decodeFrame(frameBuf);
                if (!frame) break;
                frameBuf = frameBuf.subarray(frame.totalLength);
                if (frame.opcode === 0x8) { // close
                    streams.delete(id);
                    socket.end();
                    return;
                }
                if (frame.opcode === 0x9) { // ping -> pong
                    socket.write(encodeFrame(0xA, frame.payload));
                    continue;
                }
                if (frame.opcode === 0x1) { // text: JSON control or low-latency panel input
                    let msg;
                    try { msg = JSON.parse(frame.payload.toString('utf8')); } catch { continue; }
                    if (msg && msg.type === 'ping') {
                        socket.write(encodeFrame(0x1, Buffer.from(JSON.stringify({
                            type: 'pong',
                            t: msg.t ?? null,
                            now: Date.now(),
                        }))));
                    } else if (msg && msg.type === 'input' && typeof msg.op === 'string') {
                        const op = msg.op;
                        const coalesce = op === 'hover' || op === 'move' ? op : '';
                        let seq = 0;
                        if (coalesce) {
                            seq = (wsPointerSeq.get(coalesce) || 0) + 1;
                            wsPointerSeq.set(coalesce, seq);
                        }
                        wsInputChain = wsInputChain.catch(() => undefined).then(async () => {
                            if (coalesce && wsPointerSeq.get(coalesce) !== seq) return;
                            try {
                                let res;
                                if (op === 'hover') {
                                    res = await interact(key, 'hover', { x: msg.x, y: msg.y });
                                    if (res && res.cursor && !socket.destroyed) {
                                        socket.write(encodeFrame(0x1, Buffer.from(JSON.stringify({ type: 'cursor', cursor: res.cursor }))));
                                    }
                                } else if (op === 'down' || op === 'move' || op === 'up') {
                                    await interact(key, 'mouse', { mouseOp: op, x: msg.x, y: msg.y, button: msg.button || 'left' });
                                } else if (op === 'click') {
                                    await interact(key, 'click', { x: msg.x, y: msg.y });
                                } else if (op === 'dblclick') {
                                    await interact(key, 'dblclick', { x: msg.x, y: msg.y });
                                } else if (op === 'wheel') {
                                    await interact(key, 'scroll', { dx: msg.dx || 0, dy: msg.dy || 0, x: msg.x, y: msg.y });
                                } else if (op === 'type') {
                                    await interact(key, 'type', { text: msg.text || '' });
                                } else if (op === 'key') {
                                    await interact(key, 'key', { press: msg.key || msg.press || '' });
                                } else if (op === 'insert') {
                                    await interact(key, 'insert', { text: msg.text || '' });
                                }
                            } catch { /* ignore per-event input failure */ }
                        });
                    }
                }
            }
        });
        // Nobody is listening any more means nobody wants the sound either: a
        // detached ffmpeg would keep the cable/monitor open for the whole day.
        const detach = () => {
            streams.delete(id);
            let stillOpen = false;
            for (const s of streams.values()) {
                if (s.key === key) { stillOpen = true; break; }
            }
            if (!stillOpen) stopAudioCapture(key);
        };
        socket.on('error', detach);
        socket.on('close', detach);
    });

    return {
        run,
        open,
        close,
        clearAll,
        stateOf,
        screenshot,
        interact,
        closeAll,
        downloads,
        downloadList,
        cancelDownload,
        keepDownload,
        hasSession: (key) => sessionsFor(key).some(([, s]) => !!s.browser),
        sessionCount: () => sessions.size,
    };
}

// ── RFC 6455 frame codec (same narrow subset as terminal.js) ──────────────

function timingSafeEqualStr(a, b) {
    const ba = Buffer.from(String(a));
    const bb = Buffer.from(String(b));
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
}

/** Encode a server->client frame (unmasked). */
function encodeFrame(opcode, payload) {
    const len = payload.length;
    let header;
    if (len < 126) {
        header = Buffer.alloc(2);
        header[1] = len;
    } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[1] = 126;
        header.writeUInt16BE(len, 2);
    } else {
        header = Buffer.alloc(10);
        header[1] = 127;
        header.writeUInt32BE(0, 2);
        header.writeUInt32BE(len, 6);
    }
    header[0] = 0x80 | opcode;
    return Buffer.concat([header, payload]);
}

/** Decode one client->server frame (masked). Returns null when incomplete. */
function decodeFrame(buf) {
    if (buf.length < 2) return null;
    const opcode = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f;
    let offset = 2;
    if (len === 126) {
        if (buf.length < 4) return null;
        len = buf.readUInt16BE(2);
        offset = 4;
    } else if (len === 127) {
        if (buf.length < 10) return null;
        len = buf.readUInt32BE(6);
        offset = 10;
    }
    let mask = null;
    if (masked) {
        if (buf.length < offset + 4) return null;
        mask = buf.subarray(offset, offset + 4);
        offset += 4;
    }
    if (buf.length < offset + len) return null;
    const payload = Buffer.from(buf.subarray(offset, offset + len));
    if (mask) {
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    }
    return { opcode, payload, totalLength: offset + len };
}

module.exports = {
    attachBrowser,
    browserAvailable,
    browserWorks,
    resetBrowserProbe,
    selectShimInit,
    gotoWithSchemeFallback,
    // Motion capture launches its own Chromium; it must resolve the binary the
    // same way this module does (see findBrowserBinary) or a rendered frame
    // fails on a revision the bundled Playwright did not expect.
    headlessShellBinary,
    fullChromiumBinary,
};
