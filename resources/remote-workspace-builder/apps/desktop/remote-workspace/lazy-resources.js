/**
 * On-demand extraction of the optional payloads in the portable EXE.
 *
 * `scripts/build-portable.js` splits the unpacked app into a small CORE
 * payload (Electron + the JS app + start-up-critical binaries) and heavy
 * OPTIONAL payloads (Chromium, conversion worker, ffmpeg, OfficeCLI).  The
 * launcher unpacks CORE once into `%LOCALAPPDATA%\VCORE\Workspace\<build>`
 * and advertises what is embedded through:
 *
 *   VCORE_WORKSPACE_COMPONENTS  comma-separated bundled optional components
 *   VCORE_WORKSPACE_CACHE_DIR   where the launcher writes `.vcore-<id>.ready`
 *   VCORE_WORKSPACE_LAUNCHER    the outer portable EXE (implements --vcore-ensure)
 *
 * Nothing here runs at start-up: each `ensureBundled()` call only happens on
 * the first real use of that feature (open browser, run conversion, encode
 * motion, run officecli).  Calls are synchronous on purpose - the call sites
 * are synchronous path resolvers - and the launcher is idempotent, so a
 * second call for an already extracted payload is just one marker check.
 *
 * A dev run (`electron .`, `node server.js`) or an SSH agent bundle has no
 * launcher metadata: `isBundled()` is false and `ensureBundled()` is a no-op,
 * preserving the old path discovery (including PATH fallbacks).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

/** Optional component id -> folder inside `process.resourcesPath`. */
const COMPONENTS = {
    'ms-playwright': 'ms-playwright',
    convert: 'convert',
    ffmpeg: 'ffmpeg',
    officecli: 'officecli',
};

let bundledCache = null;

function bundledSet() {
    if (bundledCache) return bundledCache;
    const set = new Set();
    const raw = String(process.env.VCORE_WORKSPACE_COMPONENTS || '');
    for (const part of raw.split(',')) {
        const name = part.trim();
        if (COMPONENTS[name]) set.add(name);
    }
    bundledCache = set;
    return set;
}

function isBundled(name) {
    return Boolean(COMPONENTS[name]) && bundledSet().has(name);
}

function componentPath(name) {
    const folder = COMPONENTS[name];
    if (!folder || !process.resourcesPath) return null;
    return path.join(process.resourcesPath, folder);
}

function markerPath(name) {
    const dir = String(process.env.VCORE_WORKSPACE_CACHE_DIR || '').trim();
    return dir ? path.join(dir, '.vcore-' + name + '.ready') : null;
}

function exists(file) {
    try {
        return Boolean(file) && fs.existsSync(file);
    } catch {
        return false;
    }
}

/** True when a bundled component has not been unpacked into the cache yet. */
function isPending(name) {
    if (!isBundled(name)) return false;
    const dir = componentPath(name);
    return !!dir && !exists(dir);
}

/**
 * Unpack a bundled component if needed. Returns true when this component is
 * usable (or when it is not bundled - dev/agent callers keep their own path
 * discovery). Returns false only when the component IS bundled and the
 * launcher could not make it available.
 */
function ensureBundled(name) {
    if (!COMPONENTS[name]) return false;
    if (!isBundled(name)) return true;
    const dir = componentPath(name);
    if (!dir) return false;
    const marker = markerPath(name);
    if (exists(dir) && (!marker || exists(marker))) return true;

    const launcher = String(
        process.env.VCORE_WORKSPACE_LAUNCHER || process.env.PORTABLE_EXECUTABLE_FILE || '',
    ).trim();
    if (!launcher || !exists(launcher)) return exists(dir);

    try {
        const r = spawnSync(launcher, ['--vcore-ensure=' + name], {
            windowsHide: true,
            stdio: 'ignore',
            timeout: 10 * 60 * 1000,
        });
        if (r && r.error) {
            console.error(`[vcore-workspace] could not unpack ${name}: ${r.error.message}`);
        }
    } catch (e) {
        console.error(`[vcore-workspace] could not unpack ${name}: ${e && e.message ? e.message : e}`);
    }
    return exists(dir) && (!marker || exists(marker));
}

module.exports = {
    COMPONENTS,
    isBundled,
    isPending,
    componentPath,
    ensureBundled,
};
