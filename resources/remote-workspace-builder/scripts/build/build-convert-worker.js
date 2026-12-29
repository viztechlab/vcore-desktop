#!/usr/bin/env node
/**
 * Build the CLIENT conversion worker.
 *
 * The remote workspace runs `file_conversion` on the USER'S machine (see
 * docs/contributing/file-conversion.md, "Client lane"). This script produces that
 * worker: one bundled `convert.js` plus the native modules it needs, laid out so
 * the packaged app can spawn it as a plain Node process.
 *
 *   node scripts/build/build-convert-worker.js                 # host platform
 *   node scripts/build/build-convert-worker.js --platform linux-x64
 *   node scripts/build/build-convert-worker.js --check          # bundle only, copy nothing
 *
 * A cross-platform build needs the TARGET's prebuilds, which npm only installs for
 * the running platform. Fetch them separately and point at them:
 *
 *   node scripts/build/build-convert-worker.js --platform linux-x64 \
 *       --modules temp/convert-linux/node_modules --out temp/convert-linux/out
 *
 * Output: apps/desktop/remote-workspace/convert/
 *   convert.js              the bundle (entry + the whole conversion graph)
 *   pkgs/sharp, @img/sharp-<platform>(, @img/sharp-libvips-<platform>)  image codec
 *   pkgs/@napi-rs/canvas, @napi-rs/canvas-<platform>                   canvas for pdfjs
 *
 * `pkgs`, not `node_modules`: electron-builder strips ANY node_modules tree from
 * extraResources without a word, which shipped a worker whose first image died on
 * `Cannot find module 'sharp'`. The entry sets NODE_PATH to this folder.
 *
 * electron-builder ships that folder as an extraResource (`resources/convert`), and
 * `server.js` spawns it with ELECTRON_RUN_AS_NODE. The SSH agent bundle
 * (scripts/build/build-agent.js) copies the same folder; a target whose prebuilds are
 * missing gets a WARNING and still works for every non-native format.
 *
 * sharp and @napi-rs/canvas are kept EXTERNAL on purpose: they are N-API modules
 * with prebuilt binaries, and inlining them into the bundle is impossible. They are
 * resolved from `convert/node_modules` at runtime.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const ENTRY = path.join(__dirname, '..', 'convert-worker', 'entry.js');
const OUT_DIR = path.join(ROOT, 'apps', 'desktop', 'remote-workspace', 'convert');
const NM = path.join(ROOT, 'node_modules');

/** Modules that must stay outside the bundle. */
const EXTERNAL = [
    'sharp',
    '@napi-rs/canvas',
    // Present in the agent/EXE for other features; not copied into this folder, so
    // a require from here fails and the engine reports the runtime as missing.
    'playwright',
    'mermaid',
    '7zip-bin-win',
    '@ffmpeg-installer/ffmpeg',
];

// The platform -> package map lives in scripts/build/convert-prebuilds.js, together with
// the fetcher for a target we are not running on (Windows libvips is inside
// sharp-win32-*, Linux/macOS need the separate @img/sharp-libvips-* package).
const { PREBUILDS } = require('./convert-prebuilds');

function parseArgs(argv) {
    const out = {
        platform: `${process.platform}-${process.arch}`,
        check: false,
        modules: path.join(ROOT, 'node_modules'),
        out: null,
    };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--check') out.check = true;
        else if (arg === '--modules') out.modules = path.resolve(argv[++i]);
        else if (arg.startsWith('--modules=')) out.modules = path.resolve(arg.slice('--modules='.length));
        else if (arg === '--out') out.out = path.resolve(argv[++i]);
        else if (arg.startsWith('--out=')) out.out = path.resolve(arg.slice('--out='.length));
        else if (arg === '--platform') out.platform = argv[++i];
        else if (arg.startsWith('--platform=')) out.platform = arg.slice('--platform='.length);
        else throw new Error(`Unknown argument: ${arg}`);
    }
    if (!out.out) out.out = OUT_DIR;
    return out;
}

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

function bundle(outDir) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const esbuild = require('esbuild');
    const externalArgs = EXTERNAL.map((m) => '--external:' + m);
    const started = Date.now();
    esbuild.buildSync({
        entryPoints: [ENTRY],
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node20',
        outfile: path.join(outDir, 'convert.js'),
        external: EXTERNAL,
        minify: true,
        legalComments: 'eof',
        logLevel: 'warning',
        absWorkingDir: ROOT,
        banner: {
            js: '/* VCORE client conversion worker - generated by scripts/build/build-convert-worker.js. Do not edit. */',
        },
    });
    // esbuild accepts `external` in the API; the CLI-style args above are kept in
    // the comment for readability of --check output. (No-op if unused.)
    void externalArgs;
    const size = fs.statSync(path.join(outDir, 'convert.js')).size;
    console.log(`  convert.js  ${mb(size)}  (${Date.now() - started} ms)`);
}

function copyPrebuilds(platform, modulesDir, outDir) {
    const target = PREBUILDS[platform];
    if (!target) {
        console.log(`  WARNING: no prebuild map for ${platform}. Native formats will report MISSING_RUNTIME.`);
        return;
    }
    const destModules = path.join(outDir, 'pkgs');
    const wanted = [
        { from: 'sharp', to: 'sharp', label: 'sharp' },
        { from: target.sharp, to: target.sharp, label: target.sharp },
        ...(target.libvips ? [{ from: target.libvips, to: target.libvips, label: target.libvips }] : []),
        { from: '@napi-rs/canvas', to: '@napi-rs/canvas', label: '@napi-rs/canvas' },
        { from: target.canvas, to: target.canvas, label: target.canvas },
    ];
    for (const item of wanted) {
        const src = path.join(modulesDir, item.from);
        const dest = path.join(destModules, item.to);
        if (!fs.existsSync(src)) {
            console.log(`  WARNING: ${item.label} is not in ${path.relative(ROOT, modulesDir)} - skipping.`);
            continue;
        }
        copyDir(src, dest);
        console.log(`  ${item.label.padEnd(34)} ${mb(dirSize(dest))}`);
    }
}

function main() {
    const args = parseArgs(process.argv.slice(2));
    const outDir = args.out;
    console.log(`convert worker -> ${path.relative(ROOT, outDir)}  (${args.platform})`);
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });
    bundle(outDir);
    if (!args.check) copyPrebuilds(args.platform, args.modules, outDir);
    const total = dirSize(outDir);
    console.log(`  total       ${mb(total)}`);
    if (total > 60 * 1024 * 1024) {
        console.log('  NOTE: over 60 MB. Trim pdfjs-dist or drop a platform prebuild before shipping.');
    }
}

try {
    main();
} catch (e) {
    console.error('build-convert-worker failed: ' + (e && e.message ? e.message : e));
    process.exit(1);
}
