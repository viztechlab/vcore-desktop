#!/usr/bin/env node
/**
 * Build the SSH agent bundle (agent-full).
 *
 * The SSH transport runs the SAME server.js as the desktop EXE, but as plain
 * Node on the target machine. This script assembles a self-contained tarball:
 * the agent sources, its own Node runtime, node-pty with a Linux prebuild, and
 * the Chromium tree Playwright uses (headless only - stealth is EXE-only).
 *
 * Usage:
 *   node scripts/build/build-agent.js --platform linux-x64 \
 *       --node /path/to/node-linux-x64 \
 *       [--chromium <ms-playwright dir>] [--rg <rg binary>] [--pty <pty.node>]
 *
 * Everything the script cannot find locally is reported as a WARNING and left
 * out, so the agent still installs: without Chromium the browser capability is
 * false, without node-pty the terminal is unavailable, without rg search falls
 * back to the JS walker. Only `--node` is mandatory - the whole point of the
 * bundle is that the host does not need Node installed.
 *
 * Output:
 *   tools/remote-workspace/agent/vcore-agent-<platform>.tar.gz
 *   tools/remote-workspace/agent/vcore-agent-<platform>.version.json
 *
 * The API uploads that tarball over SSH (see cowork-remote-agent.service.ts).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const AGENT_SRC = path.join(ROOT, 'apps', 'desktop', 'remote-workspace');
const OUT_DIR = path.join(ROOT, 'tools', 'remote-workspace', 'agent');
const CACHE_DIR = path.join(OUT_DIR, '.cache');

/** Agent sources copied verbatim. */
const AGENT_FILES = [
    'server.js',
    // Required unconditionally by server.js/browser.js/motion.js since the
    // cached portable EXE split heavy resources into lazy payloads. On an SSH
    // agent it is a no-op (no launcher env vars), but the require must resolve.
    'lazy-resources.js',
    'terminal.js',
    'lsp.js',
    'audit.js',
    'browser.js',
    'motion.js',
    // `server.js` requires these two unconditionally (ffmpeg/Playwright media
    // ops and the on-demand HyperFrames CLI). Forgetting them here produced a
    // bundle that died on startup with `Cannot find module './media'`, which
    // VCORE reports as "the agent did not report a listening port" - the real
    // cause is invisible from that message. The self-check below now catches
    // any require whose file is not bundled.
    'media.js',
    'cli.js',
    'motion-runtime.js',
    'format-project.js',
    'self-signed.js',
    // `server.js` requires this one unconditionally (the staged self-update
    // lives there). Without it every agent bundle dies on startup with
    // `Cannot find module './self-update'`, which reads as "the SSH workspace is
    // unreachable". The module is inert off Windows: it refuses to stage and its
    // boot reconcile returns early when the app is not packaged.
    'self-update.js',
    // Repository binding (see docs/ai-remote-cowork.md, "Git from a shell on the
    // user's machine"): `server.js` requires both unconditionally, so an agent
    // bundle without them dies on startup exactly like the cases above - and on
    // the Linux host the helper they install is the ONLY way `git push` typed in
    // a terminal can authenticate. They pull in nothing but Node builtins.
    'git-binding.js',
    'git-credential-helper.js',
    // "Sign in on this machine" (the panel's `gh auth login`): writes the pasted
    // token into git's own `store` file so a terminal there can clone/push.
    'git-machine-login.js',
];

function parseArgs(argv) {
    const out = {};
    for (let i = 2; i < argv.length; i++) {
        const a = argv[i];
        if (!a.startsWith('--')) continue;
        const key = a.slice(2);
        const value = argv[i + 1];
        if (value !== undefined && !value.startsWith('--')) { out[key] = value; i++; }
        else out[key] = true;
    }
    return out;
}

function fail(msg) {
    console.error('\n[build-agent] ERROR: ' + msg + '\n');
    process.exit(1);
}

function warn(msg) {
    console.warn('[build-agent] WARNING: ' + msg);
}

function info(msg) {
    console.log('[build-agent] ' + msg);
}

function copyDir(from, to, filter) {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
        if (filter && !filter(entry.name)) continue;
        const src = path.join(from, entry.name);
        const dest = path.join(to, entry.name);
        if (entry.isDirectory()) copyDir(src, dest);
        else if (entry.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(src), dest);
        else fs.copyFileSync(src, dest);
    }
}

function sha256File(file) {
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.allocUnsafe(1024 * 1024);
    try {
        for (;;) {
            const n = fs.readSync(fd, buf, 0, buf.length, null);
            if (!n) break;
            hash.update(buf.subarray(0, n));
        }
    } finally {
        fs.closeSync(fd);
    }
    return hash.digest('hex');
}

/** Raw HTTPS GET (follows redirects) for small JSON documents. */
function fetchJson(url, redirects = 0) {
    return new Promise((resolve, reject) => {
        https.get(url, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                if (redirects > 5) return reject(new Error('Too many redirects for ' + url));
                return fetchJson(new URL(res.headers.location, url).toString(), redirects + 1).then(resolve, reject);
            }
            if (res.statusCode !== 200) {
                res.resume();
                return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
            }
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (c) => { body += c; });
            res.on('end', () => {
                try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
            });
            res.on('error', reject);
        }).on('error', reject);
    });
}

/** Download a file with redirects and coarse progress (it is ~30-130 MB). */
function download(url, destPath, redirects = 0) {
    return new Promise((resolve, reject) => {
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        https.get(url, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                if (redirects > 5) return reject(new Error('Too many redirects for ' + url));
                return download(new URL(res.headers.location, url).toString(), destPath, redirects + 1).then(resolve, reject);
            }
            if (res.statusCode !== 200) {
                res.resume();
                return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
            }
            const total = Number(res.headers['content-length']) || 0;
            let got = 0;
            let lastLog = 0;
            const out = fs.createWriteStream(destPath);
            res.on('data', (chunk) => {
                got += chunk.length;
                if (total && Date.now() - lastLog > 2000) {
                    lastLog = Date.now();
                    info(`  ${Math.round((got / total) * 100)}% (${(got / 1048576).toFixed(0)}/${(total / 1048576).toFixed(0)} MB)`);
                }
            });
            res.pipe(out);
            out.on('finish', () => out.close(() => resolve(destPath)));
            out.on('error', reject);
            res.on('error', reject);
        }).on('error', reject);
    });
}

/**
 * Try to extract a .tar.xz / .tar.gz / .zip with bsdtar (Windows 10+, and
 * libarchive on Linux) or GNU tar, falling back to `unzip` for a zip GNU tar
 * cannot read. Returns false instead of aborting, so a caller can try the next
 * archive format.
 *
 * Why a boolean and not just fail(): Windows' bsdtar has zlib built in but NO
 * xz decoder - it shells out to an `xz.exe` that a stock Windows box does not
 * have, so `.tar.xz` fails with "Can't initialize filter; unable to run program
 * \"xz -d -qq\"". `.tar.gz` decompresses natively, which is why callers that can
 * pick a format try the xz archive first and fall back to gzip.
 */
function tryExtract(archive, destDir, members) {
    fs.mkdirSync(destDir, { recursive: true });
    const out = members && members.length ? ['-xf', archive, '-C', destDir, ...members] : ['-xf', archive, '-C', destDir];
    const tar = spawnSync('tar', out, { stdio: 'inherit' });
    if (!tar.error && tar.status === 0) return true;
    if (archive.toLowerCase().endsWith('.zip')) {
        const unzip = spawnSync('unzip', ['-q', '-o', archive, '-d', destDir], { stdio: 'inherit' });
        if (!unzip.error && unzip.status === 0) return true;
    }
    return false;
}

/** Extract an archive or abort the build. */
function extractArchive(archive, destDir, members) {
    if (tryExtract(archive, destDir, members)) return;
    fail(
        `Could not extract ${path.basename(archive)}. On Windows 10+ \`tar\` (bsdtar) is enough for .zip/.tar.gz; ` +
        '.tar.xz additionally needs xz.exe (Windows bsdtar does not bundle it) - install xz-utils, ' +
        'or let the script use the .tar.gz fallback. On Linux install xz-utils/unzip.',
    );
}

/**
 * Oldest Node build per major line that carries the December 2026 security
 * fixes: the December 9 releases (22.24.0 / 24.24.0 / 26.15.0) close 17
 * vulnerabilities across HTTP/2, TLS and crypto - four High: CVE-2026-143941
 * (HTTP/2 respondWithFD use-after-free), CVE-2026-143942 (TLS renegotiation
 * keeps authorized: true), CVE-2026-143943 (bracketed IPv6 skips IP SAN
 * matching), CVE-2026-143948 (PEM headers make OpenSSL prompt and block the
 * event loop). Node.js 26.15.1 additionally carries the fix for CVE-2026-143945
 * (critical memory corruption in JSON.parse on the 26.x V8; 22.x and 24.x are
 * not affected). These floors also cover the October Brotli decoder
 * out-of-bounds write (CVE-2026-111497). The agent bundles its own runtime and
 * fetches URLs on the user's behalf, so an unpatched one must never be shipped
 * silently.
 */
const NODE_SECURITY_FLOOR = { 22: '22.24.0', 24: '24.24.0', 26: '26.15.1' };

/** Compare dotted versions (optionally v-prefixed), true when actual >= floor. */
function versionAtLeast(actual, floor) {
    const a = String(actual).replace(/^v/, '').split('.').map(Number);
    const b = String(floor).split('.').map(Number);
    for (let i = 0; i < 3; i++) {
        const x = a[i] || 0;
        const y = b[i] || 0;
        if (x !== y) return x > y;
    }
    return true;
}

/** Newest Node release for a major line, from the official index. */
async function resolveNodeVersion(major) {
    const index = await fetchJson('https://nodejs.org/dist/index.json');
    const match = index.find((row) => typeof row.version === 'string' && row.version.startsWith(`v${major}.`));
    if (!match) fail(`No Node v${major}.x release found at nodejs.org/dist.`);
    return match.version;
}

/**
 * True when a directory contains a Linux Chromium in EITHER layout:
 *   - Playwright's install dir: <root>/chromium-<rev>/chrome-linux64/chrome
 *   - the Chrome-for-Testing zip: <root>/chrome-headless-shell-linux64/...
 * So it checks the root itself and one level down, without assuming names.
 */
function hasChromium(dir, platform) {
    try {
        const roots = [dir];
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.isDirectory()) roots.push(path.join(dir, entry.name));
        }
        const win = String(platform || '').startsWith('win32');
        return roots.some((root) => (win
            ? fs.existsSync(path.join(root, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'))
                || fs.existsSync(path.join(root, 'chrome-win64', 'chrome.exe'))
                || fs.existsSync(path.join(root, 'chrome-headless-shell.exe'))
                || fs.existsSync(path.join(root, 'chrome.exe'))
            : fs.existsSync(path.join(root, 'chrome-linux', 'chrome'))
                || fs.existsSync(path.join(root, 'chrome-linux64', 'chrome'))
                || fs.existsSync(path.join(root, 'chrome-headless-shell-linux64', 'chrome-headless-shell'))
                || fs.existsSync(path.join(root, 'chrome-headless-shell-linux-arm64', 'chrome-headless-shell'))
                || fs.existsSync(path.join(root, 'chrome-headless-shell'))
                || fs.existsSync(path.join(root, 'chrome'))));
    } catch {
        return false;
    }
}

/**
 * Download the official OfficeCLI Linux build.
 *
 * The vendor publishes per-platform assets on its mirror and on GitHub
 * (`iOfficeAI/OfficeCLI`), with a SHA256SUMS manifest. Linux is a first-class
 * target there, so the SSH agent can ship the same `office_*` tools the EXE
 * does instead of falling back to the JS one-shots.
 */
const OFFICECLI_MIRROR = 'https://d.officecli.ai';
const OFFICECLI_REPO = 'iOfficeAI/OfficeCLI';

/** Follow redirects and return the FINAL url (for /releases/latest -> /tag/vX). */
function resolveFinalUrl(url, redirects = 0) {
    return new Promise((resolve, reject) => {
        https.get(url, (res) => {
            const location = res.headers.location;
            res.resume();
            if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && location) {
                if (redirects > 5) return reject(new Error('Too many redirects for ' + url));
                return resolveFinalUrl(new URL(location, url).toString(), redirects + 1).then(resolve, reject);
            }
            resolve(url);
        }).on('error', reject);
    });
}

const OFFICECLI_ASSETS = {
    'linux-x64': 'officecli-linux-x64',
    'linux-arm64': 'officecli-linux-arm64',
    'win32-x64': 'officecli-win-x64.exe',
    'win32-arm64': 'officecli-win-arm64.exe',
};

async function fetchOfficeCli(args) {
    const platform = String(args.platform);
    const asset = OFFICECLI_ASSETS[platform];
    if (!asset) {
        warn(`--download has no OfficeCLI asset for ${platform} - skipping OfficeCLI.`);
        return null;
    }
    let tag = '';
    try {
        const finalUrl = await resolveFinalUrl(`${OFFICECLI_MIRROR}/releases/latest`);
        const match = /\/tag\/(v[0-9][^/]*)$/.exec(finalUrl);
        if (match) tag = match[1];
    } catch { /* fall back to the mutable latest path */ }

    const bases = tag
        ? [`${OFFICECLI_MIRROR}/releases/download/${tag}`, `https://github.com/${OFFICECLI_REPO}/releases/download/${tag}`]
        : [`${OFFICECLI_MIRROR}/releases/latest/download`, `https://github.com/${OFFICECLI_REPO}/releases/latest/download`];
    const ext = asset.endsWith('.exe') ? '.exe' : '';
    const stem = ext ? asset.slice(0, -ext.length) : asset;
    const target = path.join(CACHE_DIR, `${stem}${tag ? '-' + tag : ''}${ext}`);

    if (!fs.existsSync(target)) {
        let lastError = null;
        for (const base of bases) {
            try {
                info(`downloading OfficeCLI ${asset} ${tag || '(latest)'} (~35 MB)...`);
                await download(`${base}/${asset}`, target);
                lastError = null;
                break;
            } catch (err) {
                try { fs.rmSync(target, { force: true }); } catch { /* ignore */ }
                lastError = err;
            }
        }
        if (lastError) {
            warn('could not download OfficeCLI: ' + lastError.message + ' - skipping OfficeCLI (office_* tools will fall back to JS one-shots).');
            return null;
        }
        // Verify against the vendor manifest when it is reachable.
        for (const base of bases) {
            const sums = target + '.SHA256SUMS';
            try {
                await download(`${base}/SHA256SUMS`, sums);
                const line = fs.readFileSync(sums, 'utf8').split(/\r?\n/)
                    .find((l) => (l.trim().split(/\s+/)[1] ?? '') === asset);
                const expected = line ? line.trim().split(/\s+/)[0] : '';
                fs.rmSync(sums, { force: true });
                if (expected && expected !== sha256File(target)) {
                    fs.rmSync(target, { force: true });
                    warn('OfficeCLI checksum mismatch - skipping OfficeCLI.');
                    return null;
                }
                if (expected) info('OfficeCLI checksum verified.');
                break;
            } catch {
                try { fs.rmSync(sums, { force: true }); } catch { /* ignore */ }
            }
        }
    }
    return target;
}

/** Upstream ripgrep release used when a Linux bundle is built with --download. */
const RIPGREP_VERSION = '14.1.1';

/**
 * Static musl ripgrep for linux-x64.
 *
 * The SSH agent has to CARRY `rg`: the repo only ships a Windows binary
 * (`tools/ripgrep/rg.exe`), and most servers have neither the distro package
 * nor a PATH entry, so without this every remote grep/glob silently fell back
 * to the JS walker. The musl build is fully static and runs on any distro.
 */
async function fetchRipgrep(args) {
    if (String(args.platform) !== 'linux-x64') {
        warn('--download fetches ripgrep for linux-x64 only. Build the arm64 binary on that machine and pass --rg.');
        return null;
    }
    const version = String(args['rg-version'] || RIPGREP_VERSION);
    const dirName = `ripgrep-${version}-x86_64-unknown-linux-musl`;
    const target = path.join(CACHE_DIR, `ripgrep-${version}-linux-x64`);
    if (fs.existsSync(target)) return target;

    const base = `https://github.com/BurntSushi/ripgrep/releases/download/${version}`;
    const archive = path.join(CACHE_DIR, `${dirName}.tar.gz`);
    try {
        if (!fs.existsSync(archive)) {
            info(`downloading ripgrep ${version} (~2 MB)...`);
            await download(`${base}/${dirName}.tar.gz`, archive);
        }
        // The release publishes a .sha256 next to every asset - verify it before
        // the binary is baked into an agent that runs on other people's servers.
        try {
            const sums = archive + '.sha256';
            await download(`${base}/${dirName}.tar.gz.sha256`, sums);
            const expected = (fs.readFileSync(sums, 'utf8').trim().split(/\s+/)[0] ?? '').toLowerCase();
            if (expected && expected !== sha256File(archive)) fail('ripgrep checksum mismatch - the download is corrupt.');
            if (expected) info('ripgrep checksum verified.');
            fs.rmSync(sums, { force: true });
        } catch (err) {
            // fail() exits; a missing/unreachable manifest is not fatal.
            if (/checksum mismatch/.test(String(err?.message ?? ''))) throw err;
        }
        const tmp = path.join(CACHE_DIR, `.rg-${version}`);
        fs.rmSync(tmp, { recursive: true, force: true });
        fs.mkdirSync(tmp, { recursive: true });
        extractArchive(archive, tmp);
        const bin = path.join(tmp, dirName, 'rg');
        if (!fs.existsSync(bin)) fail(`ripgrep archive did not contain ${dirName}/rg.`);
        fs.copyFileSync(bin, target);
        fs.chmodSync(target, 0o755);
        fs.rmSync(tmp, { recursive: true, force: true });
        return target;
    } catch (err) {
        warn('could not fetch ripgrep: ' + (err?.message ?? err) + ' - that bundle will use the JS walker.');
        return null;
    }
}

/**
 * Download the Chrome-for-Testing build Playwright would install, for linux-x64.
 *
 * We ship headless-only, so the headless shell (~126 MB) is enough; the full
 * browser (~200 MB) is opt-in with --full-chromium. The revision and browser
 * version come from the installed playwright-core, so the bundle always matches
 * the driver.
 */
async function fetchChromium(args) {
    const platform = String(args.platform);
    const isWin = platform === 'win32-x64';
    if (!/^(linux-(x64|arm64)|win32-x64)$/.test(platform) || (platform === 'linux-arm64')) {
        warn('--download supports linux-x64 and win32-x64. Build the arm64 browser on that machine and pass --chromium.');
        return null;
    }
    const browsersJson = path.join(AGENT_SRC, 'node_modules', 'playwright-core', 'browsers.json');
    if (!fs.existsSync(browsersJson)) {
        warn('playwright-core is not installed here, so Chromium cannot be downloaded.');
        return null;
    }
    const browsers = JSON.parse(fs.readFileSync(browsersJson, 'utf8')).browsers ?? [];
    const wantFull = !!args['full-chromium'];
    const name = wantFull ? 'chromium' : 'chromium-headless-shell';
    const entry = browsers.find((b) => b.name === name);
    if (!entry) {
        warn(`browsers.json has no "${name}" entry - cannot download Chromium.`);
        return null;
    }
    const dirName = wantFull ? `chromium-${entry.revision}` : `chromium_headless_shell-${entry.revision}`;
    const target = path.join(CACHE_DIR, dirName);
    if (hasChromium(target, platform)) return target;

    const sub = isWin ? 'win64' : 'linux64';
    const file = wantFull
        ? (isWin ? 'chrome-win64.zip' : 'chrome-linux64.zip')
        : (isWin ? 'chrome-headless-shell-win64.zip' : 'chrome-headless-shell-linux64.zip');
    const url = `https://cdn.playwright.dev/builds/cft/${entry.browserVersion}/${sub}/${file}`;
    const archive = path.join(CACHE_DIR, `${file.replace(/\.zip$/, '')}-${entry.revision}.zip`);
    if (!fs.existsSync(archive)) {
        info(`downloading ${name} ${entry.browserVersion} for ${platform} (${wantFull ? '~200' : '~126'} MB)...`);
        await download(url, archive);
    }
    info('extracting Chromium...');
    extractArchive(archive, target);
    if (!hasChromium(target, platform)) fail(`Chromium did not extract into ${target}.`);
    return target;
}

async function main() {
    const args = parseArgs(process.argv);
    const platform = String(args.platform || 'linux-x64');
    const isWin = platform === 'win32-x64';
    if (!/^(linux-(x64|arm64)|win32-x64)$/.test(platform)) {
        fail(`Unsupported platform "${platform}". Supported: linux-x64, linux-arm64, win32-x64.`);
    }

    let nodeBinary = args.node || process.env.VCORE_NODE_BINARY;
    if (!nodeBinary && args.download) {
        const major = Number(args['node-version'] || 22);
        const floor = NODE_SECURITY_FLOOR[major];
        if (!floor) {
            const supported = Object.entries(NODE_SECURITY_FLOOR).map(([m, v]) => `${m}.x >= ${v}`).join(', ');
            fail(`Node ${major}.x cannot be bundled: the agent runtime must satisfy one of ${supported}.`);
        }
        const version = await resolveNodeVersion(major);
        if (!versionAtLeast(version, floor)) {
            fail(
                `Node ${version} is below the ${floor} security floor for the ${major}.x line. ` +
                'The bundled runtime must carry the December 2026 security fixes ' +
                '(CVE-2026-143941/143942/143943/143948 and, on 26.x, CVE-2026-143945 in JSON.parse) ' +
                '- refresh nodejs.org/dist and rebuild.',
            );
        }
        if (isWin) {
            const dir = path.join(CACHE_DIR, `node-${version}-win-x64`);
            const archive = path.join(CACHE_DIR, `node-${version}-win-x64.zip`);
            if (!fs.existsSync(path.join(dir, 'node.exe'))) {
                if (!fs.existsSync(archive)) {
                    info(`downloading Node ${version} for win-x64 (~30 MB)...`);
                    await download(`https://nodejs.org/dist/${version}/node-${version}-win-x64.zip`, archive);
                }
                info('extracting Node...');
                extractArchive(archive, CACHE_DIR, [`node-${version}-win-x64/node.exe`]);
            }
            nodeBinary = path.join(dir, 'node.exe');
        } else {
            const dir = path.join(CACHE_DIR, `node-${version}-linux-x64`);
            if (!fs.existsSync(path.join(dir, 'bin', 'node'))) {
                const base = `https://nodejs.org/dist/${version}/node-${version}-linux-x64`;
                const xz = `${base}.tar.xz`;
                const gz = `${base}.tar.gz`;
                const xzArchive = path.join(CACHE_DIR, `node-${version}-linux-x64.tar.xz`);
                const gzArchive = path.join(CACHE_DIR, `node-${version}-linux-x64.tar.gz`);
                // Only bin/node: the tarball also contains npm/npx/corepack SYMLINKS,
                // which Windows refuses to create without extra privileges. We do not
                // need them - the agent runs `./node server.js`.
                const member = `node-${version}-linux-x64/bin/node`;
                const ok = () => fs.existsSync(path.join(dir, 'bin', 'node'));

                // .tar.xz first (31 MB); Windows bsdtar has no xz decoder and shells
                // out to a missing xz.exe, so fall back to .tar.gz (57 MB), which it
                // DOES decompress natively.
                if (!ok() && fs.existsSync(xzArchive) && tryExtract(xzArchive, CACHE_DIR, [member]) && ok()) {
                    info('extracted Node from the cached .tar.xz');
                }
                if (!ok()) {
                    if (!fs.existsSync(gzArchive)) {
                        info(`downloading Node ${version} for linux-x64 (~57 MB)...`);
                        await download(gz, gzArchive);
                    }
                    info('extracting Node...');
                    extractArchive(gzArchive, CACHE_DIR, [member]);
                }
            }
            nodeBinary = path.join(dir, 'bin', 'node');
        }
    }
    if (!nodeBinary) {
        fail(
            'Missing --node <path to a target node binary>. The agent must bundle its own runtime:\n' +
            '  a) pass --node <node binary for the target platform>, or\n' +
            '  b) use --download and let this script fetch the right Node + Chromium for the target.',
        );
    }
    if (!fs.existsSync(String(nodeBinary)) || !fs.statSync(String(nodeBinary)).isFile()) {
        fail(`Node binary not found: ${nodeBinary}`);
    }

    const pkg = JSON.parse(fs.readFileSync(path.join(AGENT_SRC, 'package.json'), 'utf8'));
    const version = String(pkg.version || '0.0.0');
    const stagingRoot = path.join(OUT_DIR, `.staging-${platform}`);
    const bundleName = `vcore-agent-${platform}`;
    const bundleDir = path.join(stagingRoot, bundleName);

    info(`version ${version}, platform ${platform}`);
    fs.rmSync(stagingRoot, { recursive: true, force: true });
    fs.mkdirSync(bundleDir, { recursive: true });

    // --- agent sources ---
    for (const file of AGENT_FILES) {
        const src = path.join(AGENT_SRC, file);
        if (!fs.existsSync(src)) fail(`Missing agent source: ${file}`);
        fs.copyFileSync(src, path.join(bundleDir, file));
    }
    copyDir(path.join(AGENT_SRC, 'ui'), path.join(bundleDir, 'ui'));

    // --- conversion worker (file_conversion ON the target machine) ---
    // Built by scripts/build/build-convert-worker.js. A missing folder is a WARNING, not
    // a failure: /api/convert then answers 501 and the tool tells the user to
    // update the app. The native prebuilds must match the TARGET, so a worker built
    // for another platform gets a loud warning instead of a bundle whose sharp
    // cannot load.
    // `--convert <dir>` lets a worker built for ANOTHER platform (e.g. linux-x64 on
    // a Windows build box, with that platform's sharp/canvas prebuilds) travel in
    // the agent instead of the host's copy.
    const convertSrc = args.convert ? path.resolve(String(args.convert)) : path.join(AGENT_SRC, 'convert');
    if (fs.existsSync(path.join(convertSrc, 'convert.js'))) {
        copyDir(convertSrc, path.join(bundleDir, 'convert'));
        // The native packages live in `pkgs/` (electron-builder strips
        // node_modules); accept the old layout too so an older local build still
        // reports its platform instead of "none".
        const imgDir = fs.existsSync(path.join(convertSrc, 'pkgs', '@img'))
            ? path.join(convertSrc, 'pkgs', '@img')
            : path.join(convertSrc, 'node_modules', '@img');
        const shipped = fs.existsSync(imgDir) ? fs.readdirSync(imgDir).join(' ') : 'none';
        info(`conversion worker copied (native prebuilds: ${shipped})`);
        if (shipped !== 'none' && !shipped.includes(`sharp-${platform}`)) {
            warn(`convert/ prebuilds do not match ${platform} (${shipped}). Rebuild with: node scripts/build/build-convert-worker.js --platform ${platform}`);
        }
    } else {
        warn('convert/ is missing - run "node scripts/build/build-convert-worker.js" first; /api/convert will answer 501.');
    }
    fs.writeFileSync(path.join(bundleDir, 'package.json'), JSON.stringify({
        name: 'vcore-agent',
        version,
        private: true,
        main: 'server.js',
        description: 'vcore-workspace agent, installed and run over SSH by VCORE.',
    }, null, 2) + '\n', 'utf8');

    // --- self-check: every local require must exist in the bundle ------------
    // `self-update.js` was forgotten once, then `media.js` + `cli.js` again. Both
    // times the bundle started, threw `Cannot find module './x'` and exited - and
    // the operator only saw "The agent did not report a listening port" plus a
    // log line they had to SSH in to read. A require of a file that is not in
    // AGENT_FILES is a BUILD error: fail here, by name, while we can still fix it.
    for (const file of AGENT_FILES) {
        const body = fs.readFileSync(path.join(bundleDir, file), 'utf8');
        const re = /require\(\s*['"]\.\/([^'"]+)['"]\s*\)/g;
        let m;
        while ((m = re.exec(body)) !== null) {
            const name = m[1].replace(/\.(js|json)$/, '');
            const candidates = [name, `${name}.js`, `${name}.json`];
            if (!candidates.some((c) => fs.existsSync(path.join(bundleDir, c)))) {
                fail(`${file} requires './${m[1]}' but it is not in the bundle - add it to AGENT_FILES.`);
            }
        }
    }

    // --- runtime ---
    const nodeName = isWin ? 'node.exe' : 'node';
    fs.copyFileSync(String(nodeBinary), path.join(bundleDir, nodeName));
    try { fs.chmodSync(path.join(bundleDir, nodeName), 0o755); } catch { /* Windows host */ }

    // --- node-pty (terminal) ---
    const ptySrc = path.join(AGENT_SRC, 'node_modules', 'node-pty');
    if (fs.existsSync(ptySrc)) {
        const ptyDest = path.join(bundleDir, 'node_modules', 'node-pty');
        fs.mkdirSync(ptyDest, { recursive: true });
        copyDir(path.join(ptySrc, 'lib'), path.join(ptyDest, 'lib'));
        copyDir(path.join(ptySrc, 'prebuilds'), path.join(ptyDest, 'prebuilds'));
        for (const f of ['package.json', 'typings', 'LICENSE']) {
            const src = path.join(ptySrc, f);
            if (!fs.existsSync(src)) continue;
            if (fs.statSync(src).isDirectory()) copyDir(src, path.join(ptyDest, f));
            else fs.copyFileSync(src, path.join(ptyDest, f));
        }
        if (args.pty) {
            const target = path.join(ptyDest, 'prebuilds', platform, 'pty.node');
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.copyFileSync(String(args.pty), target);
        }
        const ptyBinary = path.join(ptyDest, 'prebuilds', platform, 'pty.node');
        if (!fs.existsSync(ptyBinary)) {
            warn(
                `no ${platform} pty.node - the AGENT's /api/terminal/ws will be unavailable.\n` +
                '  This does NOT disable VCORE terminals on SSH workspaces: those use the sshd PTY\n' +
                '  channel (ssh2 shell()), not node-pty. --pty only matters for the EXE.',
            );
            fs.rmSync(path.join(ptyDest, 'prebuilds'), { recursive: true, force: true });
        } else {
            info('node-pty: ' + platform + ' prebuild included');
        }
    } else {
        warn('node-pty is not installed here - the TERMINAL will be unavailable.');
    }

    copyDir(path.join(AGENT_SRC, 'node_modules', 'typescript'), path.join(bundleDir, 'node_modules', 'typescript'));

    // --- playwright + Chromium (headless browser) ---
    const pwPkgs = ['playwright', 'playwright-core', 'patchright', 'patchright-core'];
    let anyPw = false;
    for (const name of pwPkgs) {
        const src = path.join(AGENT_SRC, 'node_modules', name);
        if (!fs.existsSync(src)) continue;
        anyPw = true;
        copyDir(src, path.join(bundleDir, 'node_modules', name));
    }
    if (!anyPw) warn('playwright is not installed here - the BROWSER will be unavailable.');

    const chromiumSrc = args.chromium ? String(args.chromium) : path.join(AGENT_SRC, 'vendor', 'ms-playwright');
    let chromiumDir = null;
    if (args.download) {
        // Prefer the repo's own browser tree when it already matches the target
        // (the Windows vendor dir is usually present on a Windows build host).
        if (isWin && fs.existsSync(chromiumSrc) && hasChromium(chromiumSrc, platform)) chromiumDir = chromiumSrc;
        else chromiumDir = await fetchChromium(args);
    } else if (fs.existsSync(chromiumSrc) && hasChromium(chromiumSrc, platform)) {
        chromiumDir = chromiumSrc;
    }
    if (chromiumDir) {
        const destRoot = path.join(bundleDir, 'vendor', 'ms-playwright');
        const base = path.basename(chromiumDir);
        // Playwright looks for `<browsers>/<name>-<revision>/<platform>/...`.
        // `--download` hands us ONE browser dir (chromium_headless_shell-1248);
        // a `--chromium <ms-playwright root>` points at the parent. Preserve the
        // level Playwright expects instead of flattening it.
        if (/^chromium[-_]/.test(base)) {
            copyDir(chromiumDir, path.join(destRoot, base));
        } else {
            // A browsers ROOT also contains the FULL Chromium (~200 MB) and
            // ffmpeg/winldd, none of which the headless-only agent uses. Copy the
            // shell dirs when present, so the artifact does not double in size.
            const names = fs.existsSync(chromiumDir) ? fs.readdirSync(chromiumDir) : [];
            const shells = names.filter((n) => n.startsWith('chromium_headless_shell-'));
            if (shells.length) {
                for (const name of shells) copyDir(path.join(chromiumDir, name), path.join(destRoot, name));
            } else {
                copyDir(chromiumDir, destRoot);
            }
        }
        info('Chromium: bundled from ' + chromiumDir);
    } else if (anyPw) {
        warn(
            `no Chromium for ${platform} found (looked in ${chromiumSrc}). The BROWSER will report unavailable.\n` +
            '  Use --download to fetch the Chrome-for-Testing build Playwright expects, or pass --chromium <ms-playwright dir>.',
        );
    }

    // --- OfficeCLI (optional) ---
    let officecliBin = args.officecli ? String(args.officecli) : null;
    if (!officecliBin && isWin) {
        const local = path.join(ROOT, 'tools', 'officecli', 'officecli.exe');
        if (fs.existsSync(local)) officecliBin = local;
    }
    if (!officecliBin && args.download) officecliBin = await fetchOfficeCli(args);
    if (officecliBin) {
        if (!fs.existsSync(officecliBin)) fail(`OfficeCLI binary not found: ${officecliBin}`);
        fs.mkdirSync(path.join(bundleDir, 'bin'), { recursive: true });
        const officeName = isWin ? 'officecli.exe' : 'officecli';
        fs.copyFileSync(officecliBin, path.join(bundleDir, 'bin', officeName));
        try { fs.chmodSync(path.join(bundleDir, 'bin', officeName), 0o755); } catch { /* Windows host */ }
        info('OfficeCLI: bundled');
    } else {
        warn('no OfficeCLI binary - office_* tools fall back to the JS one-shots on that host.');
    }

    // --- ripgrep (optional, JS fallback exists) ---
    // Windows has a binary in the repo; Linux does NOT (tools/ripgrep only
    // carries rg.exe), so a linux build without --rg used to ship no ripgrep at
    // all and every SSH host silently fell back to the JS walker. With
    // --download the static musl build is fetched instead.
    let rgSrc = args.rg
        ? String(args.rg)
        : (isWin ? path.join(ROOT, 'tools', 'ripgrep', 'rg.exe') : null);
    if (!rgSrc && args.download && !isWin) rgSrc = await fetchRipgrep(args);
    if (rgSrc && fs.existsSync(rgSrc)) {
        fs.mkdirSync(path.join(bundleDir, 'bin'), { recursive: true });
        const rgName = isWin ? 'rg.exe' : 'rg';
        fs.copyFileSync(rgSrc, path.join(bundleDir, 'bin', rgName));
        try { fs.chmodSync(path.join(bundleDir, 'bin', rgName), 0o755); } catch { /* Windows host */ }
        info('ripgrep: bundled');
    } else {
        warn('no ripgrep given - glob/grep use the slower JS walker (still functional).');
    }

    // --- archive ---
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const archiveName = isWin ? `${bundleName}.zip` : `${bundleName}.tar.gz`;
    const archivePath = path.join(OUT_DIR, archiveName);
    fs.rmSync(archivePath, { force: true });
    const tar = isWin
        // `-a` lets bsdtar infer zip from the extension; packing the CONTENTS
        // (not the folder) is what the installer extracts into the version dir.
        ? spawnSync('tar', ['-a', '-c', '-f', archivePath, '-C', bundleDir, '.'], { stdio: 'inherit' })
        : spawnSync('tar', ['-czf', archivePath, '-C', stagingRoot, bundleName], { stdio: 'inherit' });
    if (tar.error || tar.status !== 0) {
        fail(isWin
            ? 'Creating the zip failed. Windows 10+ ships bsdtar as `tar`; otherwise build on a machine that has it.'
            : 'tar failed. Windows 10+ ships bsdtar as `tar`; otherwise run this on Linux/WSL.');
    }

    const stat = fs.statSync(archivePath);
    const sidecar = {
        version,
        platform,
        builtAt: new Date().toISOString(),
        sizeBytes: stat.size,
        sha256: sha256File(archivePath),
        files: AGENT_FILES.length,
    };
    fs.writeFileSync(path.join(OUT_DIR, `${bundleName}.version.json`), JSON.stringify(sidecar, null, 2) + '\n', 'utf8');
    fs.rmSync(stagingRoot, { recursive: true, force: true });

    info(`wrote ${path.relative(ROOT, archivePath)} (${(stat.size / (1024 * 1024)).toFixed(1)} MB)`);
    info(`sha256 ${sidecar.sha256}`);
    info('Install it from AI Cowork > Remote workspaces > SSH row > Install agent.');
}

main().catch((err) => fail(err?.message ?? String(err)));
