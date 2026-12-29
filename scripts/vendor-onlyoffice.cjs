// Vendors ONLYOFFICE Document Server assets into apps/web/public/office/ so
// the AI Cowork preview panel can run the ONLYOFFICE editors fully client-side
// (ZIZIYI office-website pattern).
//
// Layout produced:
//   apps/web/public/office/
//     9.3.1-1/                        <- versioned asset root (git-ignored,
//                                        NO "v" prefix - see VER_DIR note)
//       web-apps/ sdkjs/ sdkjs-plugins/ dictionaries/
//       fonts/                        <- 218 XOR-encrypted font files + AllFonts.js
//       document_editor_service_worker.js
//     x2t/                            <- x2t WASM converter (committed to git)
//
// Asset sources (priority order):
//   1. ONLYOFFICE_ASSETS_SRC env  -> directory containing an extracted
//      DocumentServer tree (web-apps/, sdkjs/, ... - e.g. the Docker image's
//      /var/www/onlyoffice/documentserver or an extracted .deb's
//      var/www/onlyoffice/documentserver).
//   2. Local onlyoffice-documentserver_amd64.deb (any version) next to this
//      script, or downloaded automatically from GitHub releases if missing.
//      The .deb is a plain ar archive: Windows' built-in tar.exe (libarchive)
//      extracts data.tar.xz directly.
//   3. Docker (if available): onlyoffice/documentserver:9.3.1 image.
//
// Fonts: the AllFonts.js manifest + 218 XOR-encrypted font binaries are
// generated at container startup by a Linux-only binary (allfontsgen), so
// they are NOT present in the .deb. This script downloads the generated
// fonts + manifest from the ZIZIYI CDN (same assets the office-website repo
// serves; font file format + XOR key are stable across 9.3.x builds).
//
// x2t: WASM converter from cryptpad/onlyoffice-x2t-wasm release (compiles
// ONLYOFFICE/core 9.3.0.140). Unlike the older baotlake/ZIZIYI build it
// PRESERVES PivotTables on the xlsx -> Editor.bin round-trip. Assets are
// brotli-compressed inside the release zip; this script decompresses them to
// plain files on disk (served as-is - see apps/web/next.config.ts).
//
// Usage:
//   npm run vendor:office
//   node scripts/vendor-onlyoffice.js [--with-dictionaries] [--deb <path>]
//   env: ONLYOFFICE_ASSETS_SRC, ZIZIYI_SRC, ONLYOFFICE_DEB_URL, CRYPTPAD_X2T_RELEASE
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const { execFileSync, spawnSync, spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OFFICE_PUBLIC = path.join(ROOT, 'apps', 'web', 'public', 'office');
// Single source of truth lives in apps/web/components/ai-cowork/office/assets.ts
// (OFFICE_VERSION / OFFICE_HASH). The vendor script reads it so a version bump
// only needs one manual edit. Env OFFICE_VERSION / OFFICE_HASH override both.
function readOfficeVersion() {
    const fallback = { version: '9.4.0', hash: '1' };
    try {
        const src = fs.readFileSync(
            path.join(ROOT, 'apps', 'web', 'components', 'ai-cowork', 'office', 'assets.ts'),
            'utf8',
        );
        const v = src.match(/OFFICE_VERSION\s*=\s*'([^']+)'/);
        const h = src.match(/OFFICE_HASH\s*=\s*'([^']+)'/);
        return {
            version: process.env.OFFICE_VERSION || (v && v[1]) || fallback.version,
            hash: process.env.OFFICE_HASH || (h && h[1]) || fallback.hash,
        };
    } catch {
        return {
            version: process.env.OFFICE_VERSION || fallback.version,
            hash: process.env.OFFICE_HASH || fallback.hash,
        };
    }
}
const { version: VERSION, hash: HASH } = readOfficeVersion();
// No "v" prefix on purpose: api.js's extendAppPath injects "/<version>-<hash>"
// into editor asset URLs and only skips the injection when that exact segment
// is already part of the path (see components/ai-cowork/office/assets.ts).
const VER_DIR = `${VERSION}-${HASH}`;
const VER_DEST = path.join(OFFICE_PUBLIC, VER_DIR);

const ONLYOFFICE_DEB_URL =
    process.env.ONLYOFFICE_DEB_URL ||
    `https://github.com/ONLYOFFICE/DocumentServer/releases/download/v${VERSION}/onlyoffice-documentserver_amd64.deb`;
const ZIZIYI_FONTS_BASE =
    process.env.ZIZIYI_FONTS_BASE || 'https://office-editor.ziziyi.com/v9.3.0.24-1';
// x2t (WASM converter) source: cryptpad/onlyoffice-x2t-wasm release. The
// cryptpad fork compiles ONLYOFFICE/core (latest WASM-able tag 9.3.0.140) and
// - unlike the baotlake/ZIZIYI build - PRESERVES PivotTables on the
// xlsx -> Editor.bin round-trip. Release asset ships .br-compressed.
const CRYPTPAD_X2T_RELEASE =
    process.env.CRYPTPAD_X2T_RELEASE || 'v9.3.0+0';
const CRYPTPAD_X2T_URL =
    process.env.CRYPTPAD_X2T_URL ||
    `https://github.com/cryptpad/onlyoffice-x2t-wasm/releases/download/${encodeURIComponent(CRYPTPAD_X2T_RELEASE)}/x2t.zip`;

const SUBDIRS = ['web-apps', 'sdkjs', 'sdkjs-plugins', 'dictionaries'];

function log(msg) {
    console.log(`[vendor:office] ${msg}`);
}

function fail(msg) {
    console.error(`[vendor:office] FAIL: ${msg}`);
    process.exit(1);
}

function mkdirp(dir) {
    fs.mkdirSync(dir, { recursive: true });
}

function copyDirRecursive(src, dest) {
    mkdirp(dest);
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, entry.name);
        const d = path.join(dest, entry.name);
        if (entry.isDirectory()) {
            copyDirRecursive(s, d);
        } else if (entry.isSymbolicLink()) {
            const target = fs.readlinkSync(s);
            try {
                fs.symlinkSync(target, d);
            } catch {
                const real = path.resolve(src, target);
                if (fs.existsSync(real) && fs.statSync(real).isDirectory()) {
                    copyDirRecursive(real, d);
                } else {
                    fs.copyFileSync(real, d);
                }
            }
        } else {
            fs.copyFileSync(s, d);
        }
    }
}

function dirSize(dir) {
    let total = 0;
    const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p);
            else {
                try {
                    total += fs.statSync(p).size;
                } catch {}
            }
        }
    };
    if (fs.existsSync(dir)) walk(dir);
    return total;
}

function download(url, dest, opts = {}) {
    const quiet = opts.quiet === true;
    if (!quiet) log(`downloading ${url}`);
    mkdirp(path.dirname(dest));
    const args = quiet
        ? ['-fsSL', '--retry', '3', '-o', dest, url]
        : ['-fL', '--progress-bar', '--retry', '3', '-o', dest, url];
    const res = spawnSync('curl', args, {
        stdio: 'inherit',
    });
    if (res.status !== 0) fail(`download failed: ${url}`);
    if (!quiet) {
        try {
            const st = fs.statSync(dest);
            log(`downloaded ${(st.size / 1048576).toFixed(1)} MB -> ${path.basename(dest)}`);
        } catch {}
    }
}

function downloadText(url) {
    const res = spawnSync('curl', ['-fsSL', url], { encoding: 'utf8' });
    if (res.status !== 0) fail(`download failed: ${url}`);
    return res.stdout;
}

function formatMB(bytes) {
    return (bytes / 1048576).toFixed(1) + ' MB';
}

// Spawn a child with live size polling so long extractions don't look stuck.
// Polls pollDir every 700ms and prints \r size. Works for both bsdtar and python (via dirSize).
// For bsdtar+xz (slow, may hang at 0 MB for >20s), auto-kill and fallback to 7-Zip.
function spawnWithPolling(cmd, args, opts, pollDir, label) {
    return new Promise((resolve) => {
        const child = spawn(cmd, args, { ...opts, stdio: 'inherit' });
        let last = -1;
        let ticks = 0;
        const start = Date.now();
        const isBsdtar = label.includes('bsdtar');
        const iv = setInterval(() => {
            ticks++;
            try {
                if (pollDir && fs.existsSync(pollDir)) {
                    const cur = dirSize(pollDir);
                    if (cur !== last) {
                        process.stdout.write(`\r[vendor:office] ${label} ${formatMB(cur)}${ticks % 4 === 0 ? ' .' : '   '}`);
                        last = cur;
                    } else {
                        process.stdout.write(`\r[vendor:office] ${label} ${formatMB(cur)} ${'.'.repeat(ticks % 4)} `);
                    }
                    // bsdtar hang detection: if 0 MB for 25s, kill and fallback to 7-Zip (much faster)
                    if (isBsdtar && Date.now() - start > 25000 && cur === 0) {
                        process.stdout.write(`\n[vendor:office] bsdtar no progress for 25s - killing and will try 7-Zip\n`);
                        try { child.kill(); } catch {}
                        try { spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'pipe' }); } catch {}
                    }
                } else {
                    process.stdout.write(`\r[vendor:office] ${label} ${'.'.repeat(ticks % 4)} `);
                }
            } catch {}
        }, 700);
        child.on('close', (code) => {
            clearInterval(iv);
            process.stdout.write('\n');
            resolve(code === null ? 1 : code);
        });
        child.on('error', () => {
            clearInterval(iv);
            process.stdout.write('\n');
            resolve(1);
        });
    });
}

const XZ_PERSIST_DIR = process.env.XZ_CACHE_DIR || path.join(os.tmpdir(), 'xz-portable-cache');

function initXzPath() {
    // Make persistent xz visible to bsdtar even after terminate & rerun.
    // Previously ensureXz extracted to tmpRoot/xz-portable which is unique per run
    // (onlyoffice-ds-XXXXXX) and lost on next run, so hasXz() always false.
    try {
        const cands = [
            path.join(XZ_PERSIST_DIR, 'bin_x86-64', 'xz.exe'),
            path.join(XZ_PERSIST_DIR, 'bin', 'xz.exe'),
        ];
        for (const p of cands) {
            if (fs.existsSync(p)) {
                const binDir = path.dirname(p);
                if (!process.env.PATH.split(path.delimiter).includes(binDir)) {
                    process.env.PATH = binDir + path.delimiter + process.env.PATH;
                }
                break;
            }
        }
        // Also handle case where persist dir contains extracted subfolder
        if (fs.existsSync(XZ_PERSIST_DIR)) {
            const found = findFileRecursive(XZ_PERSIST_DIR, 'xz.exe');
            if (found) {
                const binDir = path.dirname(found);
                if (!process.env.PATH.split(path.delimiter).includes(binDir)) {
                    process.env.PATH = binDir + path.delimiter + process.env.PATH;
                }
            }
        }
    } catch {}
}
initXzPath();

function has7z() {
    try {
        if (spawnSync('7z', ['--help'], { stdio: 'pipe' }).status === 0) return '7z';
    } catch {}
    try {
        const prog = 'C:\\Program Files\\7-Zip\\7z.exe';
        if (fs.existsSync(prog) && spawnSync(prog, ['--help'], { stdio: 'pipe' }).status === 0) return prog;
    } catch {}
    try {
        if (spawnSync('7za', ['--help'], { stdio: 'pipe' }).status === 0) return '7za';
    } catch {}
    return null;
}

function hasXz() {
    try {
        if (spawnSync('xz', ['--version'], { stdio: 'pipe' }).status === 0) return true;
    } catch {}
    try {
        // Windows where.exe returns 0 if found
        if (spawnSync('where', ['xz'], { stdio: 'pipe' }).status === 0) return true;
        if (spawnSync('where.exe', ['xz'], { stdio: 'pipe' }).status === 0) return true;
    } catch {}
    // Check persistent cache directly (PATH may be stale in new shell before init)
    try {
        if (fs.existsSync(path.join(XZ_PERSIST_DIR, 'bin_x86-64', 'xz.exe'))) return true;
        if (fs.existsSync(path.join(XZ_PERSIST_DIR, 'bin', 'xz.exe'))) return true;
        const found = findFileRecursive(XZ_PERSIST_DIR, 'xz.exe');
        if (found && fs.existsSync(found)) {
            // Ensure PATH is set for next bsdtar call even if where failed
            const binDir = path.dirname(found);
            if (!process.env.PATH.includes(binDir)) process.env.PATH = binDir + path.delimiter + process.env.PATH;
            if (spawnSync(path.join(binDir, 'xz.exe'), ['--version'], { stdio: 'pipe' }).status === 0) return true;
        }
    } catch {}
    return false;
}

function findFileRecursive(root, fileName) {
    try {
        const entries = fs.readdirSync(root, { withFileTypes: true });
        for (const e of entries) {
            const p = path.join(root, e.name);
            if (e.isFile() && e.name.toLowerCase() === fileName.toLowerCase()) return p;
            if (e.isDirectory()) {
                const found = findFileRecursive(p, fileName);
                if (found) return found;
            }
        }
    } catch {}
    return null;
}

function ensureXz(tmpRoot, tarExe) {
    if (hasXz()) return true;
    log('xz not found - attempting to auto-install for bsdtar');

    // 1) Try winget (present on Win10 1709+ / Win11). No admin prompt for portable xz,
    //    but winget may still require elevation - if it fails we fall through to portable download.
    try {
        if (spawnSync('winget', ['--version'], { stdio: 'pipe' }).status === 0) {
            const ids = ['Tukaani.XZ', '7zip.7zip'];
            for (const id of ids) {
                log(`trying winget install ${id} ...`);
                const r = spawnSync('winget', ['install', '-e', '--id', id, '--silent', '--accept-package-agreements', '--accept-source-agreements'], { stdio: 'inherit' });
                if (r.status === 0 && hasXz()) {
                    log(`xz now available via winget (${id})`);
                    return true;
                }
                if (hasXz()) return true;
            }
        }
    } catch {}

    // 2) Portable fallback: download xz.exe directly (no admin) and prepend to PATH
    //    so bsdtar's "unable to run program xz" is resolved.
    //    Use XZ_PERSIST_DIR so rerun after terminate still finds xz (previously used tmpRoot which is deleted per run).
    try {
        const xzZipUrl = process.env.XZ_PORTABLE_URL || 'https://github.com/tukaani-project/xz/releases/download/v5.8.1/xz-5.8.1-windows.zip';
        const zipPath = path.join(XZ_PERSIST_DIR, 'xz-portable.zip');
        const xzDir = XZ_PERSIST_DIR;
        mkdirp(xzDir);
        log(`downloading portable xz from ${xzZipUrl}`);
        const dl = spawnSync('curl', ['-fL', '--progress-bar', '--retry', '3', '-o', zipPath, xzZipUrl], { stdio: 'inherit' });
        if (dl.status !== 0 || !fs.existsSync(zipPath)) {
            log('portable xz download failed');
            return false;
        }
        // Extract zip with PowerShell Expand-Archive (always available) or tar
        let extracted = false;
        const ps = spawnSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${xzDir}' -Force`], { stdio: 'inherit' });
        if (ps.status === 0) extracted = true;
        if (!extracted) {
            const tarRes = spawnSync(tarExe, ['-xf', zipPath, '-C', xzDir], { stdio: 'inherit' });
            if (tarRes.status === 0) extracted = true;
        }
        if (!extracted) {
            log('failed to extract portable xz zip');
            return false;
        }
        // Prefer 64-bit binary (matches System32\tar.exe) - the zip contains
        // bin_x86-64/, bin_i686/, bin_i686-sse2/ etc. Picking i686 first caused
        // hangs on x64 Windows (DLL load / WOW64 pipe stall) seen in bsdtar.
        let xzExe = path.join(xzDir, 'bin_x86-64', 'xz.exe');
        if (!fs.existsSync(xzExe)) xzExe = path.join(xzDir, 'bin', 'xz.exe');
        if (!fs.existsSync(xzExe)) xzExe = findFileRecursive(xzDir, 'xz.exe');
        if (!xzExe || !fs.existsSync(xzExe)) {
            log('xz.exe not found inside portable zip');
            return false;
        }
        const binDir = path.dirname(xzExe);
        process.env.PATH = binDir + path.delimiter + process.env.PATH;
        log(`portable xz.exe added to PATH: ${binDir}`);
        if (hasXz()) return true;
        // Also try invoking directly to verify
        if (spawnSync(xzExe, ['--version'], { stdio: 'pipe' }).status === 0) {
            // Ensure tar can find it via PATH even if 'where' is stale
            process.env.PATH = binDir + path.delimiter + process.env.PATH;
            return true;
        }
    } catch (e) {
        log(`portable xz install failed: ${e?.message ?? e}`);
    }
    return hasXz();
}

// ---- 1. Resolve the ONLYOFFICE asset source --------------------------------

async function resolveAssetsSrc(withDictionaries) {
    const envSrc = process.env.ONLYOFFICE_ASSETS_SRC;
    if (envSrc) {
        if (!fs.existsSync(path.join(envSrc, 'web-apps'))) {
            fail(`ONLYOFFICE_ASSETS_SRC=${envSrc} has no web-apps/ directory`);
        }
        return envSrc;
    }

    // Docker: fastest when available (no .deb download/extract needed).
    try {
        execFileSync('docker', ['--version'], { stdio: 'pipe' });
        log('docker detected - trying onlyoffice/documentserver image');
        const debArg = withDictionaries ? [] : [];
        try {
            execFileSync('docker', ['pull', `onlyoffice/documentserver:${VERSION}`], {
                stdio: 'inherit',
            });
        } catch {
            log('docker pull failed - falling back to .deb');
            return null;
        }
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'onlyoffice-ds-'));
        const dst = path.join(tmpRoot, 'documentserver');
        mkdirp(dst);
        const create = execFileSync('docker', ['create', `onlyoffice/documentserver:${VERSION}`], {
            encoding: 'utf8',
        }).trim();
        try {
            const targets = SUBDIRS.map((d) => `/var/www/onlyoffice/documentserver/${d}`);
            execFileSync('docker', ['cp', `${create}:${targets[0]}`, dst], { stdio: 'inherit' });
            // docker cp with multiple sources isn't supported - copy one by one
            for (let i = 1; i < targets.length; i++) {
                const sub = path.join(dst, path.basename(targets[i]));
                execFileSync('docker', ['cp', `${create}:${targets[i]}`, sub], { stdio: 'inherit' });
            }
            log(`docker image assets copied to ${dst}`);
            return dst;
        } finally {
            try {
                execFileSync('docker', ['rm', create], { stdio: 'pipe' });
            } catch {}
        }
    } catch {
        log('docker not available');
    }

    // .deb: download (or reuse local) + extract data.tar.xz with bsdtar.
    // The DocumentServer .deb is ~620 MB; a truncated/corrupted download is
    // typically < 100 MB (the error you hit: "Truncated ar archive"). Detect
    // and auto-recover so `npm run vendor:office` can be re-run without
    // manually deleting the temp file.
    const DEB_MIN_SIZE = 500 * 1024 * 1024; // ~500 MB guard - real deb is ~622 MB
    const debName = `onlyoffice-documentserver_amd64.deb`;
    let debPath = process.env.ONLYOFFICE_DEB_PATH || path.join(__dirname, debName);
    if (!fs.existsSync(debPath)) {
        debPath = path.join(os.tmpdir(), debName);
        if (fs.existsSync(debPath)) {
            try {
                const st = fs.statSync(debPath);
                if (st.size < DEB_MIN_SIZE) {
                    log(`cached .deb is truncated (${(st.size / 1048576).toFixed(1)} MB < ${(DEB_MIN_SIZE / 1048576).toFixed(0)} MB) - deleting and re-downloading`);
                    fs.unlinkSync(debPath);
                }
            } catch { /* ignore */ }
        }
        if (!fs.existsSync(debPath)) {
            download(ONLYOFFICE_DEB_URL, debPath);
            try {
                const st = fs.statSync(debPath);
                if (st.size < DEB_MIN_SIZE) {
                    try { fs.unlinkSync(debPath); } catch { /* ignore */ }
                    fail(`downloaded .deb is still truncated (${(st.size / 1048576).toFixed(1)} MB). Check network/disk and re-run: npm run vendor:office (or use Docker / ONLYOFFICE_ASSETS_SRC)`);
                }
            } catch (e) {
                fail(`downloaded .deb not found after curl: ${e?.message ?? e}`);
            }
        }
    }
    log(`using .deb: ${debPath}`);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'onlyoffice-ds-'));
    const deb = path.join(tmpRoot, 'pkg.deb');
    fs.copyFileSync(debPath, deb);

    const tarExe = process.env.TAR_EXE || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    const dataTar = path.join(tmpRoot, 'data.tar.xz');
    log('extracting data.tar.xz from .deb (bsdtar)');
    let res = spawnSync(tarExe, ['-xf', deb, 'data.tar.xz'], { cwd: tmpRoot, stdio: 'inherit' });
    if (res.status !== 0 || !fs.existsSync(dataTar)) {
        // Truncated .deb is the common Windows failure - nudge the user to
        // re-download rather than suggesting Docker (which most devs don't run).
        try {
            if (fs.existsSync(debPath)) {
                const st = fs.statSync(debPath);
                if (st.size < DEB_MIN_SIZE) {
                    try { fs.unlinkSync(debPath); } catch { /* ignore */ }
                    fail(`cached .deb is truncated (${(st.size / 1048576).toFixed(1)} MB). Deleted - re-run: npm run vendor:office`);
                }
            }
        } catch { /* ignore */ }
        fail('failed to extract data.tar.xz from .deb - install Docker or set ONLYOFFICE_ASSETS_SRC');
    }

    const dst = path.join(tmpRoot, 'documentserver');
    mkdirp(dst);
    log('extracting documentserver tree from data.tar.xz (this takes a while)');
    // Extraction strategy (Windows) - 7-Zip first (proven 5 sec vs bsdtar 25s+ hang):
    //   1) 7-Zip (winget 7zip.7zip) - native xz decode, 10x faster than bsdtar+xz
    //   2) bsdtar with xz filter (needs external xz.exe, now persisted to xz-portable-cache)
    //   3) Python tarfile/lzma fallback (always available)
    const prefix = './var/www/onlyoffice/documentserver/';
    let extracted = false;

    const try7z = async () => {
        const seven = has7z();
        if (!seven) return false;
        log(`trying 7-Zip extract via ${seven} (fast path)`);
        const dataTarDecompressed = path.join(tmpRoot, 'data.tar');
        // 7z x data.tar.xz -o tmpRoot -y -> creates data.tar (1912 MB, fast)
        const code1 = await spawnWithPolling(seven, ['x', dataTar, `-o${tmpRoot}`, '-y'], {}, tmpRoot, '7z decompress xz');
        if (code1 !== 0 || !fs.existsSync(dataTarDecompressed)) {
            log('7z decompress failed');
            return false;
        }
        log(`7z decompressed to ${formatMB(fs.statSync(dataTarDecompressed).size)} tar, now extracting subtree via bsdtar`);
        const attempts = [
            ['-xf', dataTarDecompressed, '-C', dst, '--strip-components=4', 'var/www/onlyoffice/documentserver'],
            ['-xf', dataTarDecompressed, '-C', dst, '--strip-components=5', './var/www/onlyoffice/documentserver'],
        ];
        for (const args of attempts) {
            const code = await spawnWithPolling(tarExe, args, {}, dst, `7z+bsdtar ${args[args.length - 1]}`);
            if (code === 0 && fs.existsSync(path.join(dst, 'web-apps'))) return true;
            if (code === 0 && fs.existsSync(path.join(dst, 'sdkjs'))) return true;
        }
        return false;
    };

    const tryBsdtar = async () => {
        // bsdtar can extract with --strip-components to avoid unpacking the full ~1.5GB tree
        // Archive entries are like ./var/www/onlyoffice/documentserver/web-apps/...
        // --strip-components=4 => var/www/onlyoffice/documentserver (4 parts) stripped, leaving web-apps/...
        const attempts = [
            ['-xf', dataTar, '-C', dst, '--strip-components=4', 'var/www/onlyoffice/documentserver'],
            ['-xf', dataTar, '-C', dst, '--strip-components=5', './var/www/onlyoffice/documentserver'],
            ['-xf', dataTar, '-C', dst, '--strip-components=4', './var/www/onlyoffice/documentserver'],
        ];
        for (const args of attempts) {
            const code = await spawnWithPolling(tarExe, args, {}, dst, `bsdtar extract ${args[args.length - 1]}`);
            if (code === 0 && fs.existsSync(path.join(dst, 'web-apps'))) return true;
            if (code === 0 && fs.existsSync(path.join(dst, 'sdkjs'))) return true;
            if (code === 0) {
                // bsdtar succeeded but files landed under dst/documentserver (strip=3 case) - handle via return-path normalization
                if (fs.existsSync(path.join(dst, 'documentserver', 'web-apps'))) return true;
            }
            if (code === 0) return true; // fallback: any success counts
        }
        return false;
    };

    // Default: 7-Zip first (fastest, ~5 sec for 622 MB xz on this machine)
    if (await try7z()) {
        log('7-Zip extract succeeded');
        extracted = true;
    } else if (await tryBsdtar()) {
        log('bsdtar extract succeeded');
        extracted = true;
    } else {
        // bsdtar failed - try to ensure xz then retry bsdtar, otherwise keep 7z as fallback
        if (!hasXz()) {
            log('bsdtar failed - xz filter missing ("unable to run program xz")');
            if (ensureXz(tmpRoot, tarExe)) {
                log('retrying bsdtar after xz auto-install');
                if (await tryBsdtar()) {
                    log('bsdtar extract succeeded after xz install');
                    extracted = true;
                } else {
                    log('bsdtar still failed after xz install - will fall back to python');
                }
            } else {
                log('xz auto-install failed - will fall back to python');
            }
        } else {
            log('bsdtar failed even though xz is present - will fall back to python');
        }
        // If 7z wasn't tried yet (e.g. has7z() was null at start but 7z got installed via xz path), try again
        if (!extracted && has7z()) {
            log('retrying 7-Zip after xz attempt');
            if (await try7z()) {
                log('7-Zip extract succeeded');
                extracted = true;
            }
        }
    }

    if (!extracted) {
        log('extracting via python tarfile/lzma fallback (with progress)');
        const pyExe =
            process.env.PYTHON ||
            (spawnSync('python', ['--version'], { stdio: 'pipe' }).status === 0 ? 'python' : 'py');
        const pyScript = [
            'import tarfile,sys,os',
            'tar=tarfile.open(sys.argv[1],"r:xz")',
            'dst=sys.argv[2]',
            'prefix=sys.argv[3].lstrip("./")',
            'try:',
            '    filt=tarfile.data_filter',
            'except AttributeError:',
            '    filt=None',
            '# Pre-filter to get total count for progress',
            'members=[m for m in tar if m.name.lstrip("./").startswith(prefix)]',
            'total=len(members)',
            'print(f"[vendor:office] python extract: {total} files", flush=True)',
            'for i,m in enumerate(members,1):',
            '    if filt: tar.extract(m,dst,filter=filt)',
            '    else: tar.extract(m,dst)',
            '    if i%200==0 or i==total:',
            '        pct=(i/total*100) if total else 100',
            '        print(f"\\r[vendor:office] python extract {i}/{total} ({pct:.1f}%) {m.name[:55]}"+" "*10, end="", flush=True)',
            'print(flush=True)',
        ].join('\n');
        // Poll dst/var for live MB progress in parallel with python's own per-file progress
        const pollDir = path.join(dst, 'var');
        const code = await spawnWithPolling(pyExe, ['-c', pyScript, dataTar, dst, prefix], { stdio: 'inherit' }, pollDir, 'python extract (poll)');
        if (code !== 0) {
            fail('failed to extract documentserver tree from data.tar.xz (both bsdtar+xz and python fallback failed)');
        }
    }
    // Normalize return path: bsdtar with --strip-components=4 lands directly at dst/web-apps,
    // bsdtar with --strip-components=3 lands at dst/documentserver/web-apps,
    // python fallback lands at dst/var/www/onlyoffice/documentserver
    const bsdtarPath = path.join(dst, 'web-apps');
    const bsdtarPathAlt = path.join(dst, 'documentserver', 'web-apps');
    const pythonPath = path.join(dst, 'var', 'www', 'onlyoffice', 'documentserver');
    if (fs.existsSync(bsdtarPath)) return dst;
    if (fs.existsSync(bsdtarPathAlt)) return path.join(dst, 'documentserver');
    if (fs.existsSync(pythonPath)) return pythonPath;
    // Fallback: if dst itself contains documentserver files, return dst
    return fs.existsSync(path.join(dst, 'sdkjs')) ? dst : pythonPath;
}

// ---- 2. Copy the versioned asset tree --------------------------------------

// Neutralise the stock ONLYOFFICE service worker (document_editor_service_worker.js):
// its fetch handler calls event.respondWith(cacheFirst(event)) whose internal
// fetch() rejects in some browsers (Edge: "The FetchEvent ... resulted in a
// network error response"), failing Analytics.js and the whole editor boot.
// This embed serves every asset same-origin, so the SW's offline/FIFO caching
// is unnecessary. Replace the trailing install/activate/fetch listeners with:
//   install  -> skipWaiting() (take over ASAP so the old broken SW is replaced)
//   activate -> purge all ONLYOFFICE caches + clients.claim()
//   fetch    -> no-op pass-through (never respondWith -> network as usual)
// The rest of the file (helper functions) is dead code but harmless.
function patchServiceWorker(swPath) {
    if (!fs.existsSync(swPath)) return;
    let sw = fs.readFileSync(swPath, 'utf8');

    const stockBlock = sw.match(
        /self\.addEventListener\('install'[\s\S]*?event\.respondWith\(cacheFirst\(event\)\);\s*\n\}\);/
    );
    if (!stockBlock) {
        log('document_editor_service_worker.js: stock listener block not found - already patched?');
        return;
    }

    const patched = `self.addEventListener('install', (event) => {
    event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
    // Drop any cached editor assets so a previously-corrupted SW cache can
    // never serve stale/broken files again.
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
            .catch(() => {})
    );
    event.waitUntil(self.clients.claim());
});

// Pass-through: never call event.respondWith(), so all requests go straight
// to the network exactly as if this service worker did not exist.
self.addEventListener('fetch', () => {});`;

    sw = sw.replace(stockBlock[0], patched);
    fs.writeFileSync(swPath, sw, 'utf8');
    log('document_editor_service_worker.js neutralised (pass-through, cache purge)');
}

function vendorAssets(src, withDictionaries) {
    mkdirp(VER_DEST);
    for (const sub of SUBDIRS) {
        if (!withDictionaries && sub === 'dictionaries') continue;
        const from = path.join(src, sub);
        if (!fs.existsSync(from)) {
            if (sub === 'dictionaries') {
                log('skipping dictionaries (use --with-dictionaries)');
                continue;
            }
            fail(`missing ${sub}/ in asset source: ${src}`);
        }
        log(`copying ${sub}/ ...`);
        copyDirRecursive(from, path.join(VER_DEST, sub));
    }

    // document_editor_service_worker.js is registered relative to the version
    // root (see preload.html: '../../../../' + name). Ship it at both paths.
    const swSrc = path.join(VER_DEST, 'sdkjs', 'common', 'serviceworker', 'document_editor_service_worker.js');
    if (fs.existsSync(swSrc)) {
        fs.copyFileSync(swSrc, path.join(VER_DEST, 'document_editor_service_worker.js'));
    }

    // Neutralise the ONLYOFFICE service worker: replace the stock fetch/
    // activate handlers (bottom of the file) with pass-through + cache purge.
    // The stock SW intercepts asset fetches via event.respondWith(); its
    // internal fetch() rejects on some browsers (Edge), which breaks the
    // whole editor (Analytics.js net::ERR_FAILED). This embed serves assets
    // same-origin, so no SW caching is needed. See patchServiceWorker().
    patchServiceWorker(path.join(VER_DEST, 'document_editor_service_worker.js'));

    // api.js is generated from the api.js.tpl template (the full DocumentServer
    // does this at container startup). Substitute the HASH_POSTFIX placeholder.
    // NOTE: the .deb's api.js.tpl hardcodes the version segment in
    // extendAppPath (const ver = '/9.3.1-1') - patch it to VER_DIR so the
    // editor iframe URL is not double-prefixed
    // (/office/9.4.0-1/9.3.1-1/... -> 404). Do NOT touch DocEditor.version()
    // or ?_dc=: the 9.4.0 .deb still ships 9.3.1 web-apps/sdkjs, and
    // onServerVersion compares our auth/license buildVersion against the
    // app.js-baked version - onlyoffice-editor.tsx sends the DocsAPI version
    // so they match and no "Editor updated" modal appears.
    const tplPath = path.join(VER_DEST, 'web-apps', 'apps', 'api', 'documents', 'api.js.tpl');
    const apiPath = path.join(VER_DEST, 'web-apps', 'apps', 'api', 'documents', 'api.js');
    if (!fs.existsSync(tplPath)) fail('api.js.tpl missing after copy');
    let tpl = fs.readFileSync(tplPath, 'utf8');
    tpl = tpl.split('{{HASH_POSTFIX}}').join(HASH);
    fs.writeFileSync(apiPath, tpl, 'utf8');
    fs.rmSync(tplPath, { force: true });
    log(`api.js generated (HASH_POSTFIX=${HASH})`);
    patchApiJsVer();
}

// Patch the extendAppPath version segment in the generated api.js to VER_DIR.
// Extracted so cached vendor runs (no .deb re-extract) can re-apply it too.
function patchApiJsVer() {
    const apiPath = path.join(VER_DEST, 'web-apps', 'apps', 'api', 'documents', 'api.js');
    if (!fs.existsSync(apiPath)) {
        log('api.js missing - skipping ver patch');
        return;
    }
    let content = fs.readFileSync(apiPath, 'utf8');
    const verDir = `/${VER_DIR}`;
    const before = content;
    content = content.split("const ver = '/9.3.1-1'").join(`const ver = '${verDir}'`);
    // Generic fallback: patch whatever hardcoded ver segment remains.
    content = content.replace(/const ver = '\/[\d.]+-\d+'/g, `const ver = '${verDir}'`);
    if (content !== before) {
        fs.writeFileSync(apiPath, content, 'utf8');
        log(`api.js ver patched to ${verDir}`);
    } else {
        log(`api.js ver already ${verDir}`);
    }
}

// ---- 2b. Themes (generated at DocumentServer startup, not in the .deb) -----
//
// The presentation engine loads two files that a real DocumentServer generates
// at container startup (they are NOT in the .deb/web-apps/sdkjs tree):
//   1. sdkjs/slide/themes/themes.js   -> AscCommon.g_defaultThemes manifest
//   2. <version-root>/themes.json     -> UI theme config used by the web-apps
// Without them the PPTX editor fails to boot on a cold cache:
//   404 on sdkjs/slide/themes/themes.js -> "failed to load/parse themes.json"
//   -> TypeError: child.setAttribute is not a function (in index.html)
//
// The default-theme names are derived from the numbered source files in
// sdkjs/slide/themes/src/ (01_blank.pptx -> "Blank", etc.) - matching how the
// DocumentServer builds the manifest. themes.json is an empty config (same as
// the ZIZIYI office-website deployment); the editor only needs it to exist.
function vendorThemes() {
    const themesDir = path.join(VER_DEST, 'sdkjs', 'slide', 'themes');
    const srcDir = path.join(themesDir, 'src');
    const manifestPath = path.join(themesDir, 'themes.js');
    const configPath = path.join(VER_DEST, 'themes.json');

    if (!fs.existsSync(srcDir)) {
        log('sdkjs/slide/themes/src missing - skipping themes generation');
        return;
    }

    // Default themes = numbered source files 01..11 (matches g_defaultThemes
    // in a real DocumentServer). Build name from the display part of the
    // filename, title-cased: "01_blank.pptx" -> "Blank". The 11th is a
    // special case: src file is "11_tort.pptx" but DocumentServer names it
    // "Turtle" (g_defaultThemes in a real 9.4 build).
    const defaults = [];
    const re = /^\d+_(.+)\.pptx$/i;
    const files = fs.readdirSync(srcDir).sort();
    for (const f of files) {
        const m = re.exec(f);
        if (!m) continue;
        const n = Number.parseInt(f, 10);
        if (Number.isNaN(n) || n < 1 || n > 11) continue;
        const display = m[1];
        defaults.push(display.charAt(0).toUpperCase() + display.slice(1));
    }
    const defaultIndex = defaults.findIndex((d) => d === 'Tort');
    if (defaultIndex !== -1) defaults[defaultIndex] = 'Turtle';
    if (defaults.length === 0) {
        log('no default theme sources found (01_..11_*.pptx) - skipping themes.js');
    } else {
        const manifest = `AscCommon.g_defaultThemes = ${JSON.stringify(defaults)};`;
        fs.writeFileSync(manifestPath, manifest, 'utf8');
        log(`themes.js written (${defaults.length} default themes): ${defaults.join(', ')}`);
    }

    // Empty UI config - only needs to exist so the editor does not 404.
    if (!fs.existsSync(configPath)) {
        fs.writeFileSync(configPath, '{ "themes": [{ "themes": [] }] }', 'utf8');
        log('themes.json written (empty config)');
    }
}

// ---- 3. Fonts (generated assets, not in the .deb) --------------------------

function vendorFonts() {
    const fontsDest = path.join(VER_DEST, 'fonts');
    const sdkCommonDest = path.join(VER_DEST, 'sdkjs', 'common');
    mkdirp(fontsDest);
    mkdirp(sdkCommonDest);

    const envSrc = process.env.ONLYOFFICE_FONTS_SRC;
    if (envSrc) {
        log(`copying fonts from ONLYOFFICE_FONTS_SRC=${envSrc}`);
        copyDirRecursive(path.join(envSrc, 'fonts'), fontsDest);
        const af = path.join(envSrc, 'sdkjs', 'common', 'AllFonts.js');
        if (fs.existsSync(af)) fs.copyFileSync(af, path.join(sdkCommonDest, 'AllFonts.js'));
        return;
    }

    log('downloading AllFonts.js manifest from ZIZIYI CDN');
    const manifest = downloadText(`${ZIZIYI_FONTS_BASE}/sdkjs/common/AllFonts.js`);
    const m = manifest.match(/window\["__fonts_files"\]\s*=\s*\[([\s\S]*?)\];/);
    if (!m) fail('could not parse __fonts_files from downloaded AllFonts.js');
    const files = m[1]
        .split(',')
        .map((s) => s.trim().replace(/"/g, ''))
        .filter(Boolean);
    log(`font manifest lists ${files.length} files`);

    fs.writeFileSync(path.join(sdkCommonDest, 'AllFonts.js'), manifest, 'utf8');
    log('AllFonts.js written to sdkjs/common/');

    for (let i = 0; i < files.length; i++) {
        const name = files[i];
        const dest = path.join(fontsDest, name);
        if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
            process.stdout.write(`\r[vendor:office] fonts ${i + 1}/${files.length} (cached)`);
            continue;
        }
        download(`${ZIZIYI_FONTS_BASE}/fonts/${name}`, dest, { quiet: true });
        process.stdout.write(`\r[vendor:office] fonts ${i + 1}/${files.length} ${name}`);
    }
    process.stdout.write('\n');
    log(`fonts done (${(dirSize(fontsDest) / 1048576).toFixed(1)} MB)`);
}

// ---- 4. x2t converter (cryptpad/onlyoffice-x2t-wasm WASM build) -----------
// Preserves PivotTables on bin round-trip (the baotlake/ZIZIYI x2t dropped
// them); ships as x2t.zip with x2t.js.br + x2t.wasm.br -> decompressed to
// plain on disk and served as-is (see apps/web/next.config.ts).
function vendorX2t() {
    const sub = 'x2t';
    const envSrc = process.env.ZIZIYI_SRC;
    if (envSrc) {
        const from = path.join(envSrc, 'public', sub);
        if (!fs.existsSync(from)) fail(`ZIZIYI_SRC has no public/${sub}`);
        copyDirRecursive(from, path.join(OFFICE_PUBLIC, sub));
        log('x2t copied from ZIZIYI_SRC');
        return;
    }

    const dest = path.join(OFFICE_PUBLIC, sub);
    mkdirp(dest);
    for (const f of ['x2t.js', 'x2t.wasm']) {
        const out = path.join(dest, f);
        if (fs.existsSync(out) && fs.statSync(out).size > 0) continue;
        // Download the release zip once, then extract/decompress per file.
        const zipPath = path.join(os.tmpdir(), 'cryptpad-x2t.zip');
        if (!fs.existsSync(zipPath) || fs.statSync(zipPath).size < 1000000) {
            download(CRYPTPAD_X2T_URL, zipPath, { quiet: true });
        }
        // x2t.zip is flat: x2t.js, x2t.js.br, x2t.wasm, x2t.wasm.br
        const brName = `${f}.br`;
        const tmp = path.join(os.tmpdir(), `cryptpad-${f}.br`);
        extractZipEntry(zipPath, brName, tmp);
        const plain = zlib.brotliDecompressSync(fs.readFileSync(tmp));
        fs.writeFileSync(out, plain);
        fs.unlinkSync(tmp);
        log(`x2t ${sub}/${f} done (${formatMB(plain.length)})`);
    }
    log('x2t downloaded from cryptpad/onlyoffice-x2t-wasm');
}

// Extract a single entry from a zip into dest using PowerShell Expand-Archive
// (tar.exe on Windows also handles zip; use whatever spawnSync finds).
function extractZipEntry(zipPath, entryName, dest) {
    const tmpDir = path.join(os.tmpdir(), 'cryptpad-x2t-x');
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.mkdirSync(tmpDir, { recursive: true });
    const res = spawnSync('tar', ['-xf', zipPath, '-C', tmpDir]);
    if (res.status !== 0) fail(`failed to extract ${zipPath}`);
    const src = path.join(tmpDir, entryName);
    if (!fs.existsSync(src)) fail(`zip missing entry ${entryName}`);
    fs.copyFileSync(src, dest);
    fs.rmSync(tmpDir, { recursive: true, force: true });
}

// ---- main -------------------------------------------------------------------

async function main() {
    const args = process.argv.slice(2);
    const withDictionaries = args.includes('--with-dictionaries');
    if (args.includes('--help') || args.includes('-h')) {
        console.log(`
Usage: node scripts/vendor-onlyoffice.js [--with-dictionaries] [--help]

Sources (priority):
  ONLYOFFICE_ASSETS_SRC  extracted DocumentServer tree (web-apps/, sdkjs/, ...)
  Docker                 onlyoffice/documentserver:${VERSION} image
  .deb file              onlyoffice-documentserver_amd64.deb (auto-downloaded)

Other env:
  ONLYOFFICE_DEB_PATH    path to a local .deb (skip download)
  ONLYOFFICE_FONTS_SRC   dir with generated fonts/ + sdkjs/common/AllFonts.js
  ZIZIYI_SRC             local checkout of baotlake/office-website (for x2t)
`);
        return;
    }

    log(`target: ${VER_DEST}`);
    // Fast-path: the versioned assets are already vendored on disk (917 MB).
    // Re-running the 620 MB .deb download + ar extraction is wasteful and
    // fragile on Windows. When the target already looks healthy, skip the
    // .deb entirely and only refresh the tiny ZIZIYI font/x2t layers.
    let cachedAssets = false;
    try {
        const st = fs.statSync(path.join(VER_DEST, 'web-apps', 'apps', 'api', 'documents', 'api.js'));
        const gf = fs.statSync(path.join(VER_DEST, 'sdkjs', 'common', 'AllFonts.js'));
        if (st.size > 1000 && gf.size > 1000) cachedAssets = true;
    } catch { /* no usable cache */ }
    if (cachedAssets) {
        log(`versioned assets already present at ${path.relative(ROOT, VER_DEST)} - skipping .deb extraction`);
        log(`asset source: ${VER_DEST} (cached)`);
        // Re-apply the api.js ver patch on cached runs too: the on-disk api.js
        // may predate the patch (double-prefix 404 + "Editor updated" modal).
        patchApiJsVer();
    } else {
        log(`source resolution...`);
        const src = await resolveAssetsSrc(withDictionaries);
        if (!src) fail('no asset source resolved');
        log(`asset source: ${src}`);
        vendorAssets(src, withDictionaries);
    }
    vendorThemes();
    vendorFonts();
    vendorX2t();

    const mb = (dirSize(VER_DEST) / 1048576).toFixed(1);
    log(`done. versioned assets: ${mb} MB at ${path.relative(ROOT, VER_DEST)}`);
    log('remember: apps/web/public/office/[0-9]*/ is git-ignored; only x2t/ is committed');
}

main().catch((e) => {
    console.error(`[vendor:office] FAIL: ${e?.message ?? e}`);
    process.exit(1);
});
