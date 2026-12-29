/**
 * The HyperFrames CLI, on THIS machine (the remote workspace client).
 *
 * `motion_cli` is the diagnostics half of motion work, and every command it
 * offers reads the composition folder it is pointed at: a checksum, a frame
 * snapshot, a diff against a reference. That folder lives HERE, so the CLI has
 * to run here - the API host has no way to see it.
 *
 * Two ways to have it, cheapest first:
 *   1. BUNDLED: `resources/hyperframes/node_modules/hyperframes` (a future
 *      build can ship it; nothing here changes).
 *   2. CACHED ON DEMAND: `%LOCALAPPDATA%/vcore-workspace/hyperframes/<version>`,
 *      installed once by the machine's own npm over the machine's own internet.
 *
 * Why on demand instead of bundling: the CLI's dependency closure is native and
 * heavy (esbuild, puppeteer-core, sharp), and a portable EXE already unpacks
 * Chromium on every launch. A one-time install keeps the app small, uses the
 * user's network (the same rule the egress lane follows), and is pinned to the
 * EXACT version the API runs - so a diagnostic cannot silently change meaning
 * because the client picked up a different CLI.
 */
'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const { ffmpegBinary } = require('./motion');

const MAX_OUTPUT = 8 * 1024 * 1024;
const MAX_TIMEOUT_MS = 10 * 60 * 1000;
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;

/** A version string we are willing to put on a command line. */
function safeVersion(raw) {
    const value = String(raw || '').trim();
    return /^[0-9][0-9A-Za-z.\-+]*$/.test(value) ? value : '';
}

/** Where a bundled CLI would live (nothing ships one yet). */
function bundledRoot() {
    if (!process.resourcesPath) return null;
    const root = path.join(process.resourcesPath, 'hyperframes');
    return fs.existsSync(path.join(root, 'node_modules', 'hyperframes', 'bin', 'hyperframes.mjs')) ? root : null;
}

/** Per-user cache, one folder per version. */
function cacheRoot() {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'vcore-workspace', 'hyperframes');
}

function cacheDirFor(version) {
    return path.join(cacheRoot(), version);
}

/** Resolve the CLI entry, bundled first, then the cache. */
function resolveCli(version) {
    const entry = ['node_modules', 'hyperframes', 'bin', 'hyperframes.mjs'];
    const bundled = bundledRoot();
    if (bundled) {
        const bin = path.join(bundled, ...entry);
        if (fs.existsSync(bin)) return { bin, root: bundled, source: 'bundled', version };
    }
    const clean = safeVersion(version);
    if (!clean) return null;
    const root = cacheDirFor(clean);
    const bin = path.join(root, ...entry);
    return fs.existsSync(bin) ? { bin, root, source: 'cache', version: clean } : null;
}

/** Node for the CLI: Electron's own binary in node mode, or this interpreter. */
function nodeCommand() {
    const env = { ...process.env };
    // A packaged Electron app IS a node binary when this flag is set. In a dev
    // run (plain `node server.js`) execPath is already node and the flag is
    // simply ignored by it.
    env.ELECTRON_RUN_AS_NODE = '1';
    return { bin: process.execPath, env };
}

function cliEnv() {
    const env = {
        ...process.env,
        ...nodeCommand().env,
        // Keep the CLI from opening a window, paging output, or phoning home:
        // a tool run must not decide any of that for the user.
        CI: '1',
        NO_COLOR: '1',
        FORCE_COLOR: '0',
        HYPERFRAMES_NO_OPEN: '1',
        DO_NOT_TRACK: '1',
        // The encoder is bundled with this app; ffprobe is left to PATH so the
        // CLI reports it in `doctor` instead of us guessing a path.
        HYPERFRAMES_FFMPEG_PATH: ffmpegBinary(),
    };
    return env;
}

function collect(child, timeoutMs) {
    return new Promise((resolve) => {
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        let settled = false;
        const finish = (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ code, stdout, stderr, timedOut });
        };
        const append = (current, chunk) => {
            const next = current + chunk.toString('utf8');
            return next.length > MAX_OUTPUT ? next.slice(-MAX_OUTPUT) : next;
        };
        child.stdout?.on('data', (chunk) => { stdout = append(stdout, chunk); });
        child.stderr?.on('data', (chunk) => { stderr = append(stderr, chunk); });
        const timer = setTimeout(() => {
            timedOut = true;
            try {
                if (process.platform === 'win32' && child.pid) {
                    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
                } else {
                    child.kill('SIGKILL');
                }
            } catch { /* best effort */ }
        }, Math.max(1000, timeoutMs));
        child.once('error', (error) => {
            stderr = append(stderr, '\n[spawn error] ' + (error && error.message ? error.message : String(error)));
            finish(-1);
        });
        child.once('close', (code) => finish(typeof code === 'number' ? code : -1));
    });
}

/**
 * Run one CLI command in a folder on this machine.
 *
 * `cwd` is already jailed by the caller (safePath), and argv is forwarded
 * verbatim - the API decided which subcommands are allowed, so nothing here
 * interpolates a shell string.
 */
async function runCli(request) {
    const resolved = resolveCli(request.version);
    if (!resolved) {
        return {
            ok: false,
            code: 'CLI_NOT_INSTALLED',
            version: safeVersion(request.version) || String(request.version || ''),
            error: 'The HyperFrames CLI is not installed on this machine yet.',
        };
    }
    const timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(1000, Math.round(Number(request.timeoutSec) > 0
        ? Number(request.timeoutSec) * 1000
        : 120_000)));
    const startedAt = Date.now();
    const { bin } = nodeCommand();
    const argv = [resolved.bin, String(request.command || ''), ...(Array.isArray(request.args) ? request.args.map(String) : [])];
    let child;
    try {
        child = spawn(bin, argv, {
            cwd: request.cwd || undefined,
            env: cliEnv(),
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
    } catch (error) {
        return {
            ok: false,
            code: 'CLI_SPAWN_FAILED',
            error: 'The CLI could not start (' + bin + '): ' + (error && error.message ? error.message : String(error)),
        };
    }
    const run = await collect(child, timeoutMs);
    return {
        ok: run.code === 0 && !run.timedOut,
        code: run.code,
        timedOut: run.timedOut,
        stdout: run.stdout,
        stderr: run.stderr,
        ms: Date.now() - startedAt,
        source: resolved.source,
        version: resolved.version,
        bin: resolved.bin,
    };
}

/** `npm` on this machine, or null when Node.js is not installed. */
function npmBinary() {
    return process.platform === 'win32' ? 'npm.cmd' : 'npm';
}

/**
 * Install the CLI into the per-user cache, once.
 *
 * Uses THIS machine's npm and THIS machine's internet: same rule as every other
 * outbound tool, and the only place where a large download belongs.
 */
async function installCli(request) {
    const version = safeVersion(request.version);
    if (!version) return { ok: false, error: 'A valid version is required (e.g. "0.9.10").' };

    const existing = resolveCli(version);
    if (existing && existing.source === 'cache') {
        return { ok: true, already: true, version, root: existing.root, bin: existing.bin };
    }

    const root = cacheDirFor(version);
    await fsp.mkdir(root, { recursive: true });
    const spec = 'hyperframes@' + version;
    const startedAt = Date.now();
    const wantsShell = process.platform === 'win32';
    const args = ['install', '--prefix', root, '--omit=dev', '--no-audit', '--no-fund', spec];
    const child = wantsShell
        ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm ' + args.map((a) => (/[\s"]/.test(a) ? '"' + a + '"' : a)).join(' ')], {
            cwd: root,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
        })
        : spawn(npmBinary(), args, { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

    const run = await collect(child, INSTALL_TIMEOUT_MS);
    if (run.timedOut) {
        return { ok: false, error: 'npm timed out while installing the CLI (' + version + ').', output: run.stderr.slice(-2000) };
    }
    if (run.code !== 0) {
        const detail = (run.stderr || run.stdout || '').trim().slice(-2000);
        return {
            ok: false,
            error: /not recognized|ENOENT|is not recognized as|cannot find/i.test(detail)
                ? 'npm is not available on this machine, so the CLI cannot be installed here. Install Node.js on that machine, then try again.'
                : 'npm could not install hyperframes@' + version + '.',
            output: detail,
        };
    }
    const resolved = resolveCli(version);
    if (!resolved) {
        return { ok: false, error: 'npm finished but the CLI entry is missing under ' + root + '.', output: run.stdout.slice(-2000) };
    }
    return { ok: true, version, root: resolved.root, bin: resolved.bin, ms: Date.now() - startedAt };
}

module.exports = { runCli, installCli, resolveCli };
