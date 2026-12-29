/**
 * Build the cached portable `dist/vcore-workspace.exe`.
 *
 * Runs after `electron-builder --win dir` (which produces `dist/win-unpacked`).
 * The old electron-builder `portable` target packed the whole 1.2 GB tree into
 * one NSIS payload, extracted ALL of it into a fresh `%TEMP%\<random>` folder
 * on every launch and deleted it on exit. This packager keeps one self-contained
 * EXE with the same filename/contract, but splits it into pre-compressed 7z
 * payloads and uses scripts/portable-launcher.nsi to unpack them into a stable
 * per-user cache:
 *
 *   core.7z           Electron + app.asar(.unpacked) + small start-up binaries
 *   ms-playwright.7z  Chromium for browser/motion             (lazy)
 *   convert.7z        file conversion worker                  (lazy)
 *   ffmpeg.7z         ffmpeg for motion/audio capture         (lazy)
 *   officecli.7z      OfficeCLI binary                        (lazy)
 *
 * Every archive is embedded uncompressed in the outer NSIS app (`SetCompress
 * off`); NSIS only writes an archive to disk inside `--vcore-ensure`/core-miss
 * branches, so repeat launches extract/copy nothing. The build id in the cache
 * folder comes from the archive hashes, giving every repack a fresh cache.
 *
 * `.portable-cache/` (gitignored) keys archives by a content digest of their
 * inputs. A repack after changing only JS reuses the 256 MB Chromium/ffmpeg/
 * convert/OfficeCLI archives and only recompresses core, keeping repeated
 * local `npm run dist` builds fast.
 *
 * Run via `npm run dist` (or directly after `electron-builder --win dir`).
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const path = require('path');
const { spawnSync } = require('child_process');

const OFFICECLI_MIRROR = 'https://d.officecli.ai';
const OFFICECLI_REPO = 'iOfficeAI/OfficeCLI';
const OFFICECLI_ASSET = 'officecli-win-x64.exe';

const APP_DIR = path.resolve(__dirname, '..');
const DIST = path.join(APP_DIR, 'dist');
const UNPACKED = path.join(DIST, 'win-unpacked');
const OUT_EXE = path.join(DIST, 'vcore-workspace.exe');
const WORK = path.join(DIST, 'portable-build');
const CACHE = path.join(APP_DIR, '.portable-cache');
const CACHE_FORMAT = 'v1';

/** Optional components, split out of core and unpacked on first use. */
const COMPONENTS = [
    {
        id: 'ms-playwright',
        rel: 'resources/ms-playwright',
        archive: 'ms-playwright.7z',
        define: 'MS_PLAYWRIGHT_ARCHIVE',
        level: 5,
        keep: 2,
    },
    {
        id: 'convert',
        rel: 'resources/convert',
        archive: 'convert.7z',
        define: 'CONVERT_ARCHIVE',
        level: 5,
        keep: 2,
    },
    {
        id: 'ffmpeg',
        rel: 'resources/ffmpeg',
        archive: 'ffmpeg.7z',
        define: 'FFMPEG_ARCHIVE',
        level: 5,
        keep: 2,
    },
    {
        id: 'officecli',
        rel: 'resources/officecli',
        archive: 'officecli.7z',
        define: 'OFFICECLI_ARCHIVE',
        level: 5,
        keep: 2,
    },
];

const CORE_LEVEL = 5;
const CORE_KEEP = 3;

function log(msg) {
    process.stdout.write('[build-portable] ' + msg + '\n');
}

function fail(msg) {
    throw new Error(msg);
}

function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
}

function sha256File(file) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(file);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('error', reject);
        stream.on('end', () => resolve(hash.digest('hex')));
    });
}

/**
 * Content digest of a tree (or single file): relative paths + file bytes.
 * Excludes `.vcore-component` (the build-injected sentinel). Independent of
 * timestamps so electron-builder's fresh copies still hit the archive cache.
 */
async function contentDigest(root, skipRels = new Set()) {
    const hash = crypto.createHash('sha256');
    let files = 0;
    let bytes = 0;
    const walk = async (rel) => {
        const norm = rel.split(path.sep).join('/');
        if (skipRels.has(norm)) return;
        const full = path.join(root, rel);
        const st = fs.lstatSync(full);
        if (st.isSymbolicLink()) {
            const targetSt = fs.statSync(full);
            if (targetSt.isDirectory()) {
                hash.update('L:' + norm + '\n');
                for (const name of fs.readdirSync(full).sort()) await walk(path.join(rel, name));
            } else {
                hash.update('l:' + norm + '\n');
                hash.update(fs.readFileSync(full));
                files += 1;
            }
            return;
        }
        if (st.isDirectory()) {
            hash.update('d:' + norm + '\n');
            for (const name of fs.readdirSync(full).sort()) await walk(path.join(rel, name));
            return;
        }
        if (!st.isFile()) return;
        if (path.basename(rel) === '.vcore-component') return;
        hash.update('f:' + norm + ':' + st.size + '\n');
        hash.update(fs.readFileSync(full));
        files += 1;
        bytes += st.size;
    };
    const top = fs.statSync(root);
    if (top.isDirectory()) {
        for (const name of fs.readdirSync(root).sort()) await walk(name);
    } else {
        const base = path.basename(root);
        await walk(base);
    }
    return { digest: hash.digest('hex'), files, bytes };
}

function cachePathFor(id, key) {
    return path.join(CACHE, `${id}-${key}.7z`);
}

function pruneCache(id, keep) {
    try {
        const prefix = id + '-';
        const files = fs.readdirSync(CACHE)
            .filter((n) => n.startsWith(prefix) && n.endsWith('.7z'))
            .map((n) => path.join(CACHE, n))
            .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
        for (const old of files.slice(keep)) {
            try { fs.rmSync(old, { force: true }); } catch { /* best effort */ }
        }
    } catch { /* cache cleanup must never fail a build */ }
}

/** Hardlink (or copy) one file into the staged core mirror. */
function mirrorFile(src, dst) {
    ensureDir(path.dirname(dst));
    try {
        fs.linkSync(src, dst);
    } catch {
        fs.copyFileSync(src, dst);
    }
}

/** Build the core staging tree, skipping the optional resource folders. */
function stageCore(stagedCore, skipRels) {
    const walk = (rel) => {
        const norm = rel.split(path.sep).join('/');
        if (skipRels.has(norm)) return;
        const src = path.join(UNPACKED, rel);
        const st = fs.lstatSync(src);
        if (st.isSymbolicLink()) {
            const targetSt = fs.statSync(src);
            if (targetSt.isDirectory()) {
                for (const name of fs.readdirSync(src)) walk(path.join(rel, name));
            } else {
                mirrorFile(src, path.join(stagedCore, rel));
            }
            return;
        }
        if (st.isDirectory()) {
            ensureDir(path.join(stagedCore, rel));
            for (const name of fs.readdirSync(src)) walk(path.join(rel, name));
            return;
        }
        if (st.isFile()) mirrorFile(src, path.join(stagedCore, rel));
    };
    for (const name of fs.readdirSync(UNPACKED)) walk(name);
}

function make7z(sevenZip, cwd, archive, entries, level) {
    try { fs.rmSync(archive, { force: true }); } catch { /* ignore */ }
    const args = [
        'a', '-t7z', `-mx=${level}`, '-mmt=on', '-bd', '-y',
        archive,
        ...entries,
    ];
    const r = spawnSync(sevenZip, args, { cwd, encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) {
        fail(`7za failed for ${path.basename(archive)} (exit ${r.status}):\n${r.stdout || ''}\n${r.stderr || ''}`);
    }
}

function installArchive(fromWork, intoCache) {
    ensureDir(CACHE);
    try {
        fs.rmSync(intoCache, { force: true });
    } catch { /* ignore */ }
    try {
        fs.renameSync(fromWork, intoCache);
    } catch {
        fs.copyFileSync(fromWork, intoCache);
        fs.rmSync(fromWork, { force: true });
    }
}

async function nsisTools() {
    const windowsToolset = require('app-builder-lib/out/toolsets/windows');
    const make = await windowsToolset.getMakeNsisPath(undefined, undefined);
    const pluginsRoot = await windowsToolset.getNsisPluginsPath(undefined, undefined);
    const pluginDir = path.join(pluginsRoot, 'x86-unicode');
    const includeDir = path.join(
        path.dirname(require.resolve('app-builder-lib/package.json')),
        'templates', 'nsis', 'include',
    );
    if (!fs.existsSync(path.join(pluginDir, 'nsis7z.dll'))) {
        fail('nsis7z.dll not found in ' + pluginDir);
    }
    if (!fs.existsSync(path.join(pluginDir, 'StdUtils.dll'))) {
        fail('StdUtils.dll not found in ' + pluginDir);
    }
    if (!fs.existsSync(path.join(includeDir, 'StdUtils.nsh'))) {
        fail('StdUtils.nsh not found in ' + includeDir);
    }
    return { makensis: make.path, env: make.env || {}, pluginDir, includeDir };
}

function resolveFinalUrl(url, redirects = 0) {
    return new Promise((resolve, reject) => {
        const req = https.get(url, (res) => {
            const location = res.headers.location;
            res.resume();
            if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && location) {
                if (redirects > 5) return reject(new Error('Too many redirects for ' + url));
                return resolveFinalUrl(new URL(location, url).toString(), redirects + 1).then(resolve, reject);
            }
            resolve(url);
        });
        req.setTimeout(15000, () => req.destroy(new Error('Request timed out')));
        req.on('error', reject);
    });
}

function downloadFile(url, dest, redirects = 0) {
    return new Promise((resolve, reject) => {
        const req = https.get(url, (res) => {
            if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                if (redirects > 5) return reject(new Error('Too many redirects for ' + url));
                return downloadFile(new URL(res.headers.location, url).toString(), dest, redirects + 1).then(resolve, reject);
            }
            if (res.statusCode !== 200) {
                res.resume();
                return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
            }
            ensureDir(path.dirname(dest));
            const tmp = dest + '.part';
            const out = fs.createWriteStream(tmp);
            res.pipe(out);
            out.on('finish', () => {
                out.close(() => {
                    try {
                        fs.renameSync(tmp, dest);
                        resolve();
                    } catch (e) {
                        reject(e);
                    }
                });
            });
            out.on('error', (e) => {
                try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
                reject(e);
            });
        });
        req.setTimeout(60000, () => req.destroy(new Error('Download timed out')));
        req.on('error', reject);
    });
}

async function ensureOfficeCli() {
    const destDir = path.join(UNPACKED, 'resources', 'officecli');
    const destBin = path.join(destDir, 'officecli.exe');
    if (fs.existsSync(destBin) && fs.statSync(destBin).size > 0) return;

    const repoLocal = path.resolve(APP_DIR, '..', '..', '..', 'tools', 'officecli', 'officecli.exe');
    if (fs.existsSync(repoLocal) && fs.statSync(repoLocal).size > 0) {
        ensureDir(destDir);
        fs.copyFileSync(repoLocal, destBin);
        log('staged local OfficeCLI from tools/officecli/officecli.exe');
        return;
    }

    let tag = '';
    try {
        const finalUrl = await resolveFinalUrl(`${OFFICECLI_MIRROR}/releases/latest`);
        const match = /\/tag\/(v[0-9][^/]*)$/.exec(finalUrl);
        if (match) tag = match[1];
    } catch { /* fall back to latest */ }

    const bases = tag
        ? [`${OFFICECLI_MIRROR}/releases/download/${tag}`, `https://github.com/${OFFICECLI_REPO}/releases/download/${tag}`]
        : [`${OFFICECLI_MIRROR}/releases/latest/download`, `https://github.com/${OFFICECLI_REPO}/releases/latest/download`];
    const cachedBin = path.join(CACHE, `officecli-win-x64${tag ? '-' + tag : ''}.exe`);

    if (!fs.existsSync(cachedBin) || fs.statSync(cachedBin).size === 0) {
        let lastError = null;
        for (const base of bases) {
            try {
                log(`downloading OfficeCLI ${OFFICECLI_ASSET} ${tag || '(latest)'} (~35 MB)...`);
                await downloadFile(`${base}/${OFFICECLI_ASSET}`, cachedBin);
                lastError = null;
                break;
            } catch (err) {
                try { fs.rmSync(cachedBin, { force: true }); } catch { /* ignore */ }
                lastError = err;
            }
        }
        if (lastError) {
            log(`warning: could not download OfficeCLI (${lastError.message}) - skipping officecli.`);
            return;
        }
        for (const base of bases) {
            const sums = cachedBin + '.SHA256SUMS';
            try {
                await downloadFile(`${base}/SHA256SUMS`, sums);
                const line = fs.readFileSync(sums, 'utf8').split(/\r?\n/)
                    .find((l) => (l.trim().split(/\s+/)[1] ?? '') === OFFICECLI_ASSET);
                const expected = line ? line.trim().split(/\s+/)[0] : '';
                fs.rmSync(sums, { force: true });
                if (expected && expected !== await sha256File(cachedBin)) {
                    fs.rmSync(cachedBin, { force: true });
                    log('warning: OfficeCLI checksum mismatch - skipping officecli.');
                    return;
                }
                if (expected) log('OfficeCLI checksum verified.');
                break;
            } catch {
                try { fs.rmSync(sums, { force: true }); } catch { /* ignore */ }
            }
        }
    }

    ensureDir(destDir);
    fs.copyFileSync(cachedBin, destBin);
    log(`staged OfficeCLI (${path.basename(cachedBin)}) into resources/officecli`);
}

async function main() {
    const started = Date.now();
    if (process.platform !== 'win32') {
        fail('vcore-workspace.exe can only be packaged on Windows.');
    }
    if (!fs.existsSync(path.join(UNPACKED, 'vcore-workspace.exe'))) {
        fail('dist/win-unpacked is missing - run "electron-builder --win dir" first.');
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package.json'), 'utf8'));
    const version = String(pkg.version || '0.0.0');
    const versionWindows = version.split('.')
        .map((n) => parseInt(n, 10) || 0)
        .concat([0, 0, 0, 0])
        .slice(0, 4)
        .join('.');

    fs.rmSync(WORK, { recursive: true, force: true });
    ensureDir(WORK);
    ensureDir(CACHE);

    // 0) Best-effort OfficeCLI staging (local tools/officecli -> cached/downloaded -> skip on failure).
    await ensureOfficeCli();

    // 1) Which optional components exist in this win-unpacked?
    const present = [];
    for (const comp of COMPONENTS) {
        const src = path.join(UNPACKED, comp.rel);
        if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) {
            log(`skipping ${comp.id}: ${comp.rel} is not present in win-unpacked`);
            continue;
        }
        comp.source = src;
        present.push(comp);
    }

    const { makensis, env: nsisEnv, pluginDir, includeDir } = await nsisTools();
    const { getPath7za } = require('app-builder-lib/out/toolsets/7zip');
    const sevenZip = await getPath7za();

    // 2) Optional payload archives: reuse a cached archive when the source
    //    content is byte-identical; otherwise compress once and cache it.
    for (const comp of present) {
        const digest = await contentDigest(comp.source);
        const key = crypto.createHash('sha256')
            .update(`${CACHE_FORMAT}|${comp.id}|${comp.level}|${digest.digest}`)
            .digest('hex')
            .slice(0, 16);
        const cached = cachePathFor(comp.id, key);
        if (fs.existsSync(cached) && fs.statSync(cached).size > 0) {
            comp.archivePath = cached;
            comp.cached = true;
        } else {
            log(`compressing ${comp.archive} (${comp.rel}) ...`);
            const sentinel = path.join(comp.source, '.vcore-component');
            fs.writeFileSync(sentinel, 'vcore-workspace ' + version + '\n', 'utf8');
            const out = path.join(WORK, comp.archive);
            make7z(sevenZip, UNPACKED, out, [comp.rel.split('/').join(path.sep)], comp.level);
            installArchive(out, cached);
            comp.archivePath = cached;
            comp.cached = false;
        }
        comp.bytes = fs.statSync(comp.archivePath).size;
        comp.sha256 = await sha256File(comp.archivePath);
        log(`  ${comp.archive}: ${(comp.bytes / 1048576).toFixed(1)} MB${comp.cached ? ' (cached)' : ''}`);
        pruneCache(comp.id, comp.keep);
    }

    // 3) Core: everything else. Digest/cache it the same way; a cache miss
    //    builds a hardlinked staging mirror so 7za only gets core entries.
    const skipRels = new Set(COMPONENTS.map((c) => c.rel));
    const coreDigest = await contentDigest(UNPACKED, skipRels);
    const coreKey = crypto.createHash('sha256')
        .update(`${CACHE_FORMAT}|core|${CORE_LEVEL}|${coreDigest.digest}`)
        .digest('hex')
        .slice(0, 16);
    const cachedCore = cachePathFor('core', coreKey);
    let coreBytes;
    if (fs.existsSync(cachedCore) && fs.statSync(cachedCore).size > 0) {
        coreBytes = fs.statSync(cachedCore).size;
        log(`  core.7z: ${(coreBytes / 1048576).toFixed(1)} MB (cached)`);
    } else {
        const stagedCore = path.join(WORK, 'core');
        ensureDir(stagedCore);
        stageCore(stagedCore, skipRels);
        const coreEntries = fs.readdirSync(stagedCore);
        if (!coreEntries.length) fail('core staging tree is empty');
        log(`compressing core.7z (${coreEntries.length} top-level entries) ...`);
        const out = path.join(WORK, 'core.7z');
        make7z(sevenZip, stagedCore, out, coreEntries, CORE_LEVEL);
        fs.rmSync(stagedCore, { recursive: true, force: true });
        installArchive(out, cachedCore);
        coreBytes = fs.statSync(cachedCore).size;
        log(`  core.7z: ${(coreBytes / 1048576).toFixed(1)} MB`);
    }
    pruneCache('core', CORE_KEEP);
    const coreSha = await sha256File(cachedCore);

    // 4) Build id: same version + changed bytes (a silent repack) gets a new
    //    cache directory, so an update never leaves stale mixed files around.
    const digest = crypto.createHash('sha256')
        .update(version)
        .update('\ncore:' + coreSha)
        .update(present.map((c) => `\n${c.id}:${c.sha256}`).join(''))
        .digest('hex')
        .slice(0, 12);
    const buildId = `${version}-${digest}`;
    const optionalBytes = present.reduce((n, c) => n + c.bytes, 0);
    log(`build ${buildId}: core=${(coreBytes / 1048576).toFixed(1)} MB, optional=${(optionalBytes / 1048576).toFixed(1)} MB`);

    // 5) Generated wrapper with defines -> compile our launcher template.
    const define = (name, value) => `!define ${name} "${String(value).replace(/"/g, "'")}"\n`;
    let defs = '';
    defs += define('PRODUCT_NAME', 'vcore-workspace');
    defs += define('PRODUCT_DESCRIPTION', pkg.description || 'VCORE Workspace');
    defs += define('APP_VERSION', version);
    defs += define('VERSION_WINDOWS', versionWindows);
    defs += define('APP_EXE_NAME', 'vcore-workspace.exe');
    defs += define('BUILD_ID', buildId);
    defs += define('ICON_PATH', path.join(APP_DIR, 'ui', 'icon.ico'));
    defs += define('OUT_FILE', OUT_EXE);
    defs += define('NSIS_INCLUDE_DIR', includeDir);
    defs += define('NSIS_PLUGIN_DIR', pluginDir);
    defs += define('CORE_ARCHIVE', cachedCore);
    defs += define('BUNDLED_COMPONENTS', present.map((c) => c.id).join(','));
    for (const comp of present) defs += define(comp.define, comp.archivePath);
    defs += `!include "${path.join(__dirname, 'portable-launcher.nsi')}"\n`;

    const generated = path.join(WORK, 'launcher.nsi');
    fs.writeFileSync(generated, defs, 'utf8');
    log(`compiling ${path.basename(OUT_EXE)} with ${makensis} ...`);
    try { fs.rmSync(OUT_EXE, { force: true }); } catch { /* locked */ }
    const compiled = spawnSync(makensis, ['/V2', generated], {
        cwd: WORK,
        env: { ...process.env, ...nsisEnv },
        encoding: 'utf8',
        windowsHide: true,
    });
    if (compiled.status !== 0) {
        fail(`makensis failed (exit ${compiled.status}):\n${compiled.stdout || ''}\n${compiled.stderr || ''}`);
    }
    if (!fs.existsSync(OUT_EXE)) fail('makensis succeeded but did not produce ' + OUT_EXE);
    const outStat = fs.statSync(OUT_EXE);

    const manifest = {
        name: 'vcore-workspace',
        version,
        buildId,
        builtAt: new Date().toISOString(),
        bytes: outStat.size,
        core: { bytes: coreBytes, sha256: coreSha },
        components: present.map((c) => ({ id: c.id, bytes: c.bytes, sha256: c.sha256 })),
    };
    fs.writeFileSync(path.join(WORK, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

    // Payload work files are scratch; archives live in .portable-cache.
    fs.rmSync(WORK, { recursive: true, force: true });

    log(`done: ${path.relative(APP_DIR, OUT_EXE)} (${(outStat.size / 1048576).toFixed(1)} MB) in ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

main().catch((e) => {
    console.error('[build-portable] FAILED: ' + (e && e.stack ? e.stack : e));
    process.exit(1);
});
