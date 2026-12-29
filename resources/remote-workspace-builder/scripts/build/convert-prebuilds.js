/**
 * Prebuild map + fetcher for the CLIENT conversion worker.
 *
 * A cross-platform worker needs the TARGET's native packages, and npm only installs
 * the running platform's. This module knows, per platform, which packages a worker
 * needs, and can fetch them with `npm pack` into a node_modules the worker build
 * reads.
 *
 *   node scripts/build/convert-prebuilds.js --platform linux-x64
 *
 * Used by:
 *   scripts/build/build-convert-worker.js  (the map, and the "is it installed" check)
 *   scripts/fetch-convert-prebuilds.js (this file's CLI)
 *   npm run agent:build -> fetch + worker + agent, one command
 *
 * Windows note: `@img/sharp-win32-x64` carries the libvips DLLs INSIDE it. On Linux
 * and macOS libvips is a SECOND package (`@img/sharp-libvips-*`), pinned in sharp's
 * optionalDependencies; without it the worker starts, lists formats, and dies on the
 * first image.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');

const PREBUILDS = {
    'win32-x64': { sharp: '@img/sharp-win32-x64', libvips: null, canvas: '@napi-rs/canvas-win32-x64-msvc' },
    'win32-arm64': { sharp: '@img/sharp-win32-arm64', libvips: null, canvas: '@napi-rs/canvas-win32-arm64-msvc' },
    'linux-x64': { sharp: '@img/sharp-linux-x64', libvips: '@img/sharp-libvips-linux-x64', canvas: '@napi-rs/canvas-linux-x64-gnu' },
    'linux-arm64': { sharp: '@img/sharp-linux-arm64', libvips: '@img/sharp-libvips-linux-arm64', canvas: '@napi-rs/canvas-linux-arm64-gnu' },
    'darwin-x64': { sharp: '@img/sharp-darwin-x64', libvips: '@img/sharp-libvips-darwin-x64', canvas: '@napi-rs/canvas-darwin-x64' },
    'darwin-arm64': { sharp: '@img/sharp-darwin-arm64', libvips: '@img/sharp-libvips-darwin-arm64', canvas: '@napi-rs/canvas-darwin-arm64' },
};

/** Platform-independent packages the worker needs (identical on every platform). */
const JS_PACKAGES = ['sharp', path.join('@napi-rs', 'canvas')];

function dirSize(dir) {
    let total = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        total += entry.isDirectory() ? dirSize(full) : fs.statSync(full).size;
    }
    return total;
}

const mb = (bytes) => (bytes / (1024 * 1024)).toFixed(1) + ' MB';

function copyDir(from, to) {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
        const src = path.join(from, entry.name);
        const dest = path.join(to, entry.name);
        if (entry.isDirectory()) copyDir(src, dest);
        else fs.copyFileSync(src, dest);
    }
}

/** Read a version out of an installed package. */
function installedVersion(pkgDir) {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', pkgDir, 'package.json'), 'utf8')).version;
}

/** `npm pack` one package and unpack it to `<nodeModules>/<destName>`. */
function packInto(spec, versionTag, destName, nodeModules, packs) {
    fs.mkdirSync(packs, { recursive: true });
    const before = new Set(fs.readdirSync(packs));
    // Node 24 refuses to spawn a .cmd without a shell (EINVAL).
    execFileSync('npm.cmd', ['pack', `${spec}@${versionTag}`, '--pack-destination', packs], { stdio: 'pipe', cwd: ROOT, shell: true });
    const tgz = fs.readdirSync(packs).find((f) => f.endsWith('.tgz') && !before.has(f));
    if (!tgz) throw new Error(`npm pack produced no tarball for ${spec}`);
    const dest = path.join(nodeModules, destName);
    fs.mkdirSync(dest, { recursive: true });
    // bsdtar (Windows 10+, Linux, macOS) understands --strip-components.
    execFileSync('tar', ['-xzf', path.join(packs, tgz), '-C', dest, '--strip-components=1'], { stdio: 'pipe' });
    return dirSize(dest);
}

/**
 * Make sure `<outDir>` holds a node_modules the worker build can read for `platform`.
 *
 * `outDir` is the worker OUTPUT dir; the packages land in `<outDir>/node_modules`.
 * Returns the node_modules path. Idempotent unless `force`.
 */
function fetchPrebuilds({ platform = `${process.platform}-${process.arch}`, outDir, force = false, quiet = false } = {}) {
    const target = PREBUILDS[platform];
    if (!target) throw new Error(`No prebuild map for ${platform}. Known: ${Object.keys(PREBUILDS).join(', ')}`);
    const root = outDir ? path.resolve(outDir) : path.join(ROOT, 'temp', 'convert-prebuilds', platform);
    const nodeModules = path.join(root, 'node_modules');
    const packs = path.join(root, 'packs');
    const log = (line) => { if (!quiet) console.log(line); };

    const wanted = [target.sharp, target.libvips, target.canvas].filter(Boolean);
    const present = wanted.every((name) => fs.existsSync(path.join(nodeModules, name, 'package.json')))
        && JS_PACKAGES.every((name) => fs.existsSync(path.join(nodeModules, name, 'package.json')));
    if (present && !force) {
        log(`  prebuilds for ${platform} already fetched (${mb(dirSize(nodeModules))}) - temp/${path.relative(path.join(ROOT, 'temp'), root) || ''}`);
        return nodeModules;
    }

    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(nodeModules, { recursive: true });

    for (const pkg of JS_PACKAGES) {
        copyDir(path.join(ROOT, 'node_modules', pkg), path.join(nodeModules, pkg));
    }
    log(`  copied sharp + @napi-rs/canvas (js)`);

    const sharpVersion = installedVersion('sharp');
    const canvasVersion = installedVersion(path.join('@napi-rs', 'canvas'));
    const libvipsVersion = target.libvips
        ? JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', 'sharp', 'package.json'), 'utf8'))
            .optionalDependencies[target.libvips]
        : null;

    const rows = [
        [target.sharp, sharpVersion, target.sharp],
        ...(target.libvips ? [[target.libvips, libvipsVersion, target.libvips]] : []),
        [target.canvas, canvasVersion, target.canvas],
    ];
    for (const [spec, version, dest] of rows) {
        const size = packInto(spec, version, dest, nodeModules, packs);
        log(`  ${spec}@${version}  ${mb(size)}`);
    }

    fs.rmSync(packs, { recursive: true, force: true });
    log(`  total ${mb(dirSize(nodeModules))} -> ${path.relative(ROOT, nodeModules)}`);
    return nodeModules;
}

module.exports = { PREBUILDS, JS_PACKAGES, fetchPrebuilds, dirSize };

// --- CLI ---------------------------------------------------------------------
if (require.main === module) {
    const argv = process.argv.slice(2);
    let platform = `${process.platform}-${process.arch}`;
    let outDir = null;
    let force = false;
    for (let i = 0; i < argv.length; i += 1) {
        if (argv[i] === '--platform') platform = argv[++i];
        else if (argv[i].startsWith('--platform=')) platform = argv[i].slice('--platform='.length);
        else if (argv[i] === '--out') outDir = argv[++i];
        else if (argv[i].startsWith('--out=')) outDir = argv[i].slice('--out='.length);
        else if (argv[i] === '--force') force = true;
        else if (argv[i] !== '--') throw new Error(`Unknown argument: ${argv[i]}`);
    }
    try {
        console.log(`convert prebuilds (${platform})`);
        fetchPrebuilds({ platform, outDir, force });
    } catch (e) {
        console.error('fetch-convert-prebuilds failed: ' + (e && e.message ? e.message : e));
        process.exit(1);
    }
}
