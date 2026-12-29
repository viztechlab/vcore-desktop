/**
 * Run the PROJECT's own formatter on a file that was just written.
 *
 * WHY this lives in the EXE: the formatter must be the PROJECT's version and
 * config, so it has to run on the machine that holds the project. For a REMOTE
 * workspace that machine is the user's, which is where this runs, right after
 * the write and INSIDE the same /api/write call - so the API pays ONE
 * round-trip, not two. A LOCAL cowork workspace is a managed document store
 * with no project and no toolchain, so nothing calls this there.
 *
 * Parity with OpenCode's `Formatter.Service` (packages/core/src/formatter.ts):
 * the project decides the formatter (we bundle none), the call is BEST-EFFORT (a
 * missing formatter or a non-zero exit never fails the write), and it is bounded
 * by a timeout.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

/** Give up on a formatter that hangs; the file is already written and valid. */
const FORMAT_TIMEOUT_MS = 10 * 1000;

const PRETTIER_CONFIGS = [
    '.prettierrc', '.prettierrc.json', '.prettierrc.json5', '.prettierrc.yml', '.prettierrc.yaml',
    '.prettierrc.toml', '.prettierrc.js', '.prettierrc.cjs', '.prettierrc.mjs',
    'prettier.config.js', 'prettier.config.cjs', 'prettier.config.mjs', 'prettier.config.ts',
];

/** `<dir>|<stopDir>` -> the resolved project root, or null. So the config walk
 *  runs ONCE per project instead of on every write. */
const rootCache = new Map();

function isFile(p) {
    try { return fs.statSync(p).isFile(); } catch { return false; }
}

function readJson(p) {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

/** Case-insensitive, slash-normalised, trailing-slash-free path (Windows-safe). */
function normPath(p) {
    let r;
    try { r = path.resolve(p); } catch { r = String(p); }
    r = r.replace(/\\/g, '/').replace(/\/+$/, '');
    return process.platform === 'win32' ? r.toLowerCase() : r;
}

function isUnder(child, parent) {
    const c = normPath(child);
    const p = normPath(parent);
    return c === p || c.startsWith(p + '/');
}

/** The formatter a project configures, by config presence (Biome wins if both). */
function detectFormatter(dir) {
    if (isFile(path.join(dir, 'biome.json')) || isFile(path.join(dir, 'biome.jsonc'))) {
        return { name: 'biome', args: ['format', '--write', '$FILE'] };
    }
    const pkg = readJson(path.join(dir, 'package.json'));
    const prettier = PRETTIER_CONFIGS.some((n) => isFile(path.join(dir, n))) || !!(pkg && pkg.prettier);
    if (prettier) return { name: 'prettier', args: ['--write', '$FILE'] };
    return null;
}

/**
 * Nearest ancestor of `dir`, walking UP to (and including) `stopDir`, that
 * configures a formatter. `stopDir` is the shared folder: the walk must never
 * leave it, so a config on the user's machine ABOVE the shared folder is not
 * picked up.
 */
function findRoot(dir, stopDir) {
    const stop = stopDir ? normPath(stopDir) : '';
    let cur = dir;
    for (;;) {
        const key = normPath(cur) + '|' + stop;
        const cached = rootCache.get(key);
        if (cached !== undefined) return cached;
        if (detectFormatter(cur)) { rootCache.set(key, cur); return cur; }
        if (stop && normPath(cur) === stop) { rootCache.set(key, null); return null; }
        const parent = path.dirname(cur);
        if (parent === cur) { rootCache.set(key, null); return null; }
        if (stop && !isUnder(parent, stop)) { rootCache.set(key, null); return null; }
        cur = parent;
    }
}

/** The project's OWN binary when installed, else the bare name (PATH lookup). */
function resolveBin(root, name) {
    const local = path.join(root, 'node_modules', '.bin', name + (process.platform === 'win32' ? '.cmd' : ''));
    return isFile(local) ? local : name;
}

/** Quote a token for the shell line (paths with spaces are routine). */
function quoteArg(value) {
    const s = String(value);
    return /^[A-Za-z0-9_@%+=:,./\\-]+$/.test(s) ? s : '"' + s.replace(/"/g, '\\"') + '"';
}

/** Run the command line in `cwd`; resolves true only on exit code 0. Never throws. */
function runLine(cmd, args, cwd) {
    return new Promise((resolve) => {
        let settled = false;
        let child;
        let timer;
        const finish = (ok) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            resolve(ok);
        };
        try {
            // `shell: true` is what lets a `.cmd` shim spawn on Windows (a bare
            // spawn of a .cmd throws EINVAL on Node 18/20/22).
            child = spawn([cmd, ...args].map(quoteArg).join(' '), {
                cwd, windowsHide: true, stdio: 'ignore', shell: true,
            });
        } catch { resolve(false); return; }
        timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } finish(false); }, FORMAT_TIMEOUT_MS);
        child.on('error', () => finish(false));
        child.on('close', (code) => finish(code === 0));
    });
}

/**
 * Format `file` with the project's formatter. `stopDir` bounds the upward config
 * walk (the shared folder). Best-effort: returns false when the project has no
 * formatter or the run fails, and NEVER throws.
 */
async function formatFile(file, stopDir) {
    try {
        const root = findRoot(path.dirname(file), stopDir);
        if (!root) return false;
        const formatter = detectFormatter(root);
        if (!formatter) return false;
        const args = formatter.args.map((a) => (a === '$FILE' ? file : a));
        return await runLine(resolveBin(root, formatter.name), args, root);
    } catch {
        return false;
    }
}

module.exports = { formatFile, detectFormatter, findRoot, resolveBin, FORMAT_TIMEOUT_MS };
