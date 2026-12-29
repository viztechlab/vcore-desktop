/**
 * Vendor Chromium for the portable EXE.
 *
 * A portable build unpacks to a fresh temp dir on every launch, so Playwright
 * cannot rely on the per-user browser cache (`%LOCALAPPDATA%\ms-playwright`) -
 * a fresh machine would have no browser and the app would try to download one
 * at runtime (slow, and it fails offline). This script downloads Chromium into
 * `vendor/ms-playwright`, which `electron-builder` copies to
 * `resources/ms-playwright` via `extraResources`. `browser.js` then points
 * `PLAYWRIGHT_BROWSERS_PATH` at it before requiring playwright.
 *
 * The vendored browsers MUST match the revision THIS package's own playwright
 * expects, so freshness is decided by comparing revisions - not by "a chromium
 * folder exists". A version bump (playwright 1.64 wants chromium 1248) used to
 * leave an older build behind, and the EXE then failed at launch with
 * "Executable doesn't exist at ...\chromium_headless_shell-<new rev>\...".
 * Both `chromium-<rev>` AND `chromium_headless_shell-<rev>` are required:
 * headless mode launches the shell, stealth launches real Chrome.
 *
 * "Present" has to mean the BINARY is there, not the folder. A 1.9.59 build
 * shipped an empty `chromium_headless_shell-1248` folder (an interrupted
 * install), the old check accepted it because the directory existed, and every
 * EXE built from it failed at `Open browser` with "Executable doesn't exist at
 * ...\chromium_headless_shell-1248\...".
 *
 * Set FORCE_CHROMIUM=1 to always re-download.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const OUT_DIR = path.join(__dirname, '..', 'vendor', 'ms-playwright');

/** The chromium revisions THIS package's playwright expects, or null. */
function expectedRevisions() {
    try {
        const corePkg = require.resolve('playwright-core/package.json');
        const browsers = JSON.parse(fs.readFileSync(path.join(path.dirname(corePkg), 'browsers.json'), 'utf8'));
        const revisionOf = (name) => (browsers.browsers.find((b) => b.name === name) || {}).revision;
        return {
            chromium: revisionOf('chromium'),
            shell: revisionOf('chromium-headless-shell'),
            ffmpeg: revisionOf('ffmpeg'),
        };
    } catch {
        return null;
    }
}

const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';
const SHELL_SUBS = WIN
    ? ['chrome-headless-shell-win64']
    : MAC
        ? ['chrome-headless-shell-mac-x64', 'chrome-headless-shell-mac-arm64']
        : ['chrome-headless-shell-linux64', 'chrome-headless-shell-linux-arm64'];
const CHROME_SUBS = WIN
    ? ['chrome-win64', 'chrome-win']
    : MAC
        ? ['chrome-mac-x64', 'chrome-mac-arm64', 'chrome-mac']
        : ['chrome-linux64', 'chrome-linux'];

/** True when the vendored folder actually contains its executable. */
function hasBinary(dirName, subs, exeName) {
    const file = exeName + (WIN ? '.exe' : '');
    return subs.some((sub) => {
        try {
            return fs.existsSync(path.join(OUT_DIR, dirName, sub, file));
        } catch {
            return false;
        }
    });
}

/** True when the vendored folders satisfy the expected revisions. */
function upToDate() {
    const rev = expectedRevisions();
    if (!rev || !rev.chromium) {
        // Unknown playwright: fall back to "some chromium build is present".
        try {
            return fs.readdirSync(OUT_DIR)
                .some((name) => name.startsWith('chromium-') && hasBinary(name, CHROME_SUBS, 'chrome'));
        } catch {
            return false;
        }
    }
    const chromeOk = hasBinary(`chromium-${rev.chromium}`, CHROME_SUBS, 'chrome');
    const shellOk = !rev.shell || hasBinary(`chromium_headless_shell-${rev.shell}`, SHELL_SUBS, 'chrome-headless-shell');
    return chromeOk && shellOk;
}

/** Drop vendored builds that no longer match, so a playwright bump does not
 *  leave the EXE shipping two full Chromium copies. */
function pruneStale(rev) {
    if (!rev || !rev.chromium) return;
    const keep = new Set([
        `chromium-${rev.chromium}`,
        `chromium_headless_shell-${rev.shell}`,
        `ffmpeg-${rev.ffmpeg}`,
    ]);
    let names = [];
    try {
        names = fs.readdirSync(OUT_DIR);
    } catch {
        return;
    }
    for (const name of names) {
        if (!/^(chromium-|chromium_headless_shell-|ffmpeg-)/.test(name)) continue;
        if (keep.has(name)) continue;
        try {
            fs.rmSync(path.join(OUT_DIR, name), { recursive: true, force: true });
            console.log('[vendor-chromium] pruned stale ' + name);
        } catch { /* best effort */ }
    }
}

function main() {
    const rev = expectedRevisions();
    if (upToDate() && process.env.FORCE_CHROMIUM !== '1') {
        pruneStale(rev);
        console.log('[vendor-chromium] up to date in ' + OUT_DIR + ' - skipping (FORCE_CHROMIUM=1 to re-download)');
        return;
    }
    fs.mkdirSync(OUT_DIR, { recursive: true });
    console.log('[vendor-chromium] downloading Chromium into ' + OUT_DIR + ' ...');
    // A folder with no binary (an interrupted install) makes `playwright install`
    // believe the browser is already there. Remove those first, or the build
    // ships the same broken bundle again.
    const cleanup = [
        rev && rev.chromium ? [`chromium-${rev.chromium}`, CHROME_SUBS, 'chrome'] : null,
        rev && rev.shell ? [`chromium_headless_shell-${rev.shell}`, SHELL_SUBS, 'chrome-headless-shell'] : null,
    ].filter(Boolean);
    for (const [dirName, subs, exeName] of cleanup) {
        const target = path.join(OUT_DIR, dirName);
        if (fs.existsSync(target) && !hasBinary(dirName, subs, exeName)) {
            fs.rmSync(target, { recursive: true, force: true });
            console.log('[vendor-chromium] removed incomplete ' + dirName);
        }
    }
    // `playwright install chromium` honours PLAYWRIGHT_BROWSERS_PATH, so the
    // browser lands in the folder electron-builder will ship. It installs BOTH
    // the full build and the headless shell (both install-by-default).
    //
    // Resolve the CLI from the package's `bin` entry (cli.js) - the package
    // does NOT export `./cli` in its `exports` map, so require.resolve would
    // throw ERR_PACKAGE_PATH_NOT_EXPORTED. `require.resolve('playwright/...')`
    // from THIS file resolves to the package's OWN playwright, which is the one
    // bundled into the EXE - the whole point of matching revisions.
    const pkgPath = require.resolve('playwright/package.json');
    const cliPath = path.join(path.dirname(pkgPath), require(pkgPath).bin.playwright);
    execFileSync(process.execPath, [cliPath, 'install', 'chromium'], {
        stdio: 'inherit',
        env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: OUT_DIR },
    });
    pruneStale(rev);
    console.log('[vendor-chromium] done.');
}

main();
