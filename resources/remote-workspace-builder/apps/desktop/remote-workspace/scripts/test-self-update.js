/**
 * Harness for self-update.js. Exercises the REAL code paths against throwaway
 * files: a local HTTP "VCORE", a fake old build, a fake new build, the staged
 * install and the boot reconcile.
 *
 *   node scripts/test-self-update.js
 *
 * Nothing here touches a real installation: the staging folder, the target
 * "executable" and the download all live in a temp directory, and the module is
 * pointed at them with VCORE_UPDATE_DIR / VCORE_UPDATE_TARGET.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = path.join(os.tmpdir(), 'vcore-update-test-' + process.pid);
const STAGE = path.join(ROOT, 'stage');
const APP = path.join(ROOT, 'app');
const TARGET = path.join(APP, 'target.cmd');
const BOOT_MARKER = path.join(STAGE, 'last-boot.json');

let failures = 0;
function check(name, condition, detail) {
    if (condition) {
        console.log('  ok   ' + name);
        return;
    }
    failures++;
    console.log('  FAIL ' + name + (detail ? ' -> ' + detail : ''));
}

function rmrf(dir) {
    try {
        fs.rmSync(dir, { recursive: true, force: true });
    } catch { /* ignore */ }
}

function sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

// Staged downloads carry the product AND the version: `vcore-workspace-2.0.0.exe`.
const stagedName = (version) => 'vcore-workspace-' + version + '.exe';
const stagedPath = (version) => path.join(STAGE, stagedName(version));

/** A fake build: a .cmd that announces itself through the boot marker. */
function fakeBuild(version, marker) {
    return Buffer.from(
        '@echo off\r\necho {"version":"' + version + '","pid":0} > "' + marker + '"\r\nexit /b 0\r\n',
        'utf8',
    );
}

function startServer(payload) {
    const chunks = [];
    // Four chunks with a gap, so the module emits real progress events instead
    // of one burst (allows a meaningful percent assertion).
    const size = Math.ceil(payload.length / 4);
    for (let i = 0; i < 4; i++) chunks.push(payload.subarray(i * size, (i + 1) * size));
    const server = http.createServer((req, res) => {
        if (req.url !== '/artifact') {
            res.writeHead(404).end('nope');
            return;
        }
        res.writeHead(200, { 'Content-Length': payload.length, 'Content-Type': 'application/octet-stream' });
        let i = 0;
        const push = () => {
            if (i >= chunks.length) {
                res.end();
                return;
            }
            res.write(chunks[i++]);
            setTimeout(push, 150);
        };
        push();
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}

async function main() {
    rmrf(ROOT);
    fs.mkdirSync(STAGE, { recursive: true });
    fs.mkdirSync(APP, { recursive: true });

    // Env BEFORE requiring the module: it resolves its paths from these.
    // PORTABLE_EXECUTABLE_FILE is deleted on purpose - when this harness runs
    // from inside the real portable app it is inherited and points at the LIVE
    // installation, which must never be the target of a test swap.
    delete process.env.PORTABLE_EXECUTABLE_FILE;
    process.env.VCORE_UPDATE_DIR = STAGE;
    process.env.VCORE_UPDATE_TARGET = TARGET;
    process.env.VCORE_UPDATE_FORCE = '1';

    const selfUpdate = require('../self-update');
    check('the harness targets the temp file, not a real installation', selfUpdate.targetExecutable() === TARGET, selfUpdate.targetExecutable());

    const NEW_VERSION = '2.0.0';
    const OLD_VERSION = '1.0.0';
    const oldBuild = fakeBuild(OLD_VERSION, BOOT_MARKER);
    const newBuild = fakeBuild(NEW_VERSION, BOOT_MARKER);
    fs.writeFileSync(TARGET, oldBuild);

    const events = [];
    let quitRequested = false;
    selfUpdate.configure({
        appVersion: OLD_VERSION,
        // Keeps install.json (the remembered real installation) inside the temp
        // folder instead of the user profile.
        configPath: path.join(ROOT, 'config.json'),
        log: (line) => console.log('    ' + line),
        onState: (st) => events.push(st),
        quit: () => { quitRequested = true; },
    });

    const server = await startServer(newBuild);
    const port = server.address().port;
    const url = 'http://127.0.0.1:' + port + '/artifact';
    const goodSha = sha256(newBuild);

    console.log('\n1) checksum mismatch is refused and leaves nothing behind');
    {
        const wrong = 'f'.repeat(64);
        const started = await selfUpdate.stage({ url, sha256: wrong, version: NEW_VERSION, autoApply: false });
        check('stage accepts the request without blocking', started.ok === true, JSON.stringify(started));
        await selfUpdate.whenIdle();
        const st = selfUpdate.status();
        check('phase is error', st.phase === 'error', st.phase);
        check('error explains the checksum', /checksum/i.test(String(st.error)), String(st.error));
        check('no staged build left on disk', !fs.existsSync(stagedPath(NEW_VERSION)));
        check('no pending marker left on disk', !fs.existsSync(path.join(STAGE, 'pending.json')));
        check('no partial file left on disk', fs.readdirSync(STAGE).every((f) => !f.endsWith('.part')));
    }

    console.log('\n2) a good download is staged, verified and reported with progress');
    {
        const started = await selfUpdate.stage({ url, sha256: goodSha, version: NEW_VERSION, autoApply: false });
        check('stage accepts the request', started.ok === true, JSON.stringify(started));
        await selfUpdate.whenIdle();
        const st = selfUpdate.status();
        check('phase is ready', st.phase === 'ready', st.phase);
        check('staged version is reported', st.stagedVersion === NEW_VERSION, String(st.stagedVersion));
        check('progress reached 100%', st.progress.percent === 100, JSON.stringify(st.progress));
        check('progress reported the full size', st.progress.received === newBuild.length, JSON.stringify(st.progress));
        check('progress events were emitted', events.filter((e) => e.phase === 'downloading').length >= 2, 'events=' + events.length);
        const stagedFile = stagedPath(NEW_VERSION);
        check('the staged build is <product>-<version>.exe', fs.existsSync(stagedFile), stagedFile);
        check('staged build matches the artifact', fs.existsSync(stagedFile) && sha256(fs.readFileSync(stagedFile)) === goodSha);
        const pending = JSON.parse(fs.readFileSync(path.join(STAGE, 'pending.json'), 'utf8'));
        check('pending marker records the checksum', pending.sha256 === goodSha, JSON.stringify(pending));
        check('pending marker records the size', pending.size === newBuild.length, JSON.stringify(pending));
        check('pending marker records the old version', pending.fromVersion === OLD_VERSION, JSON.stringify(pending));
    }

    console.log('\n3) apply() refuses to hand over a staged file that cannot start');
    {
        // In the harness the staged "build" is a .cmd, which CreateProcess
        // cannot run. Production stages a real EXE, but the failure path must
        // still be honest: nothing lost, nothing half-applied.
        const res = selfUpdate.apply();
        check('the hand-over failure is reported', res.ok === false, JSON.stringify(res));
        check('the error names the staged build', /staged build/i.test(String(res.error)), String(res.error));
        check('phase stays ready for a retry', selfUpdate.status().phase === 'ready', selfUpdate.status().phase);
        check('the staged download is kept', fs.existsSync(stagedPath(NEW_VERSION)));
        check('the app was NOT told to exit', quitRequested === false);
        const parsed = selfUpdate.parseAdoptArgs(['--vcore-adopt=C:\\x\\vcore-workspace.exe', '--vcore-adopt-pid=4242']);
        check('the hand-over argv round-trips', parsed.target === 'C:\\x\\vcore-workspace.exe' && parsed.pid === 4242, JSON.stringify(parsed));
    }

    console.log('\n4) the new build installs itself over the old EXE');
    {
        // Pretend THIS process is the staged build that just started.
        selfUpdate.configure({ appVersion: NEW_VERSION });
        const logFile = path.join(STAGE, 'apply.log');
        const res = await selfUpdate.adopt({
            target: TARGET,
            pid: 0,
            logFile,
            waitMs: 1000,
            // the pid is gone: nothing to wait for
        });
        check('adopt succeeds', res.ok === true, JSON.stringify(res));
        check('the target now holds the new build', fs.readFileSync(TARGET).equals(newBuild));
        check('the previous build is kept as .bak', fs.existsSync(TARGET + '.bak') && fs.readFileSync(TARGET + '.bak').equals(oldBuild));
        check('the pending marker is consumed', !fs.existsSync(path.join(STAGE, 'pending.json')));
        const lastUpdate = JSON.parse(fs.readFileSync(path.join(STAGE, 'last-update.json'), 'utf8'));
        check('last-update records what was installed', lastUpdate.version === NEW_VERSION && lastUpdate.fromVersion === OLD_VERSION, JSON.stringify(lastUpdate));
        check('last-update records how', lastUpdate.method === 'self-adopt', JSON.stringify(lastUpdate));
        check('the install is logged', fs.readFileSync(logFile, 'utf8').includes('is installed'));
        selfUpdate.configure({ appVersion: OLD_VERSION });
    }

    console.log('\n5) a copy that does not match the expected size is rolled back');
    {
        fs.writeFileSync(TARGET, oldBuild);
        const stagedFile = path.join(STAGE, '3.0.0.exe');
        fs.writeFileSync(stagedFile, newBuild);
        const res = await selfUpdate.installStaged({
            target: TARGET,
            staged: stagedFile,
            backup: TARGET + '.bak',
            logFile: path.join(STAGE, 'apply.log'),
            expectedSize: newBuild.length + 999,
            attempts: 2,
            gapMs: 10,
            version: '3.0.0',
        });
        check('install fails on the size check', res.ok === false && /wrong size/i.test(String(res.error)), JSON.stringify(res));
        check('the previous build is back in place', fs.readFileSync(TARGET).equals(oldBuild));
        check('the staged build is kept for a retry', fs.existsSync(stagedFile));
    }

    console.log('\n6) an update is never installed while the old app is still running');
    {
        fs.writeFileSync(TARGET, oldBuild);
        const stagedFile = path.join(STAGE, '4.0.0.exe');
        fs.writeFileSync(stagedFile, newBuild);
        fs.writeFileSync(path.join(STAGE, 'pending.json'), JSON.stringify({
            version: NEW_VERSION, fromVersion: OLD_VERSION, sha256: goodSha, size: newBuild.length,
            stagedAt: new Date().toISOString(), staged: stagedName(NEW_VERSION),
        }));
        const live = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 8000)'], { stdio: 'ignore' });
        const before = sha256(fs.readFileSync(TARGET));
        const res = await selfUpdate.adopt({ target: TARGET, pid: live.pid, logFile: path.join(STAGE, 'apply.log'), waitMs: 800 });
        live.kill();
        check('adopt refuses while the previous process runs', res.ok === false && /still running/i.test(String(res.error)), JSON.stringify(res));
        check('the executable was not modified', sha256(fs.readFileSync(TARGET)) === before);
        check('the pending marker survives for a retry', fs.existsSync(path.join(STAGE, 'pending.json')));
    }

    console.log('\n7) boot reconcile confirms the applied update and cleans up');
    {
        fs.rmSync(path.join(STAGE, 'pending.json'), { force: true });
        selfUpdate.configure({ appVersion: NEW_VERSION });
        const st = selfUpdate.booted();
        check('phase returns to idle after a healthy start', st.phase === 'idle', st.phase);
        check('last-update records the applied version', st.lastUpdate && st.lastUpdate.version === NEW_VERSION, JSON.stringify(st.lastUpdate));
        check('the rollback copy goes on the first clean start', !fs.existsSync(TARGET + '.bak'));
        const st2 = selfUpdate.booted();
        check('later boots keep counting', st2.lastUpdate.boots === 2 && !fs.existsSync(TARGET + '.bak'), JSON.stringify(st2.lastUpdate));
    }

    console.log('\n8) a staged-but-not-installed update is retryable');
    {
        selfUpdate.configure({ appVersion: OLD_VERSION });
        fs.writeFileSync(path.join(STAGE, 'pending.json'), JSON.stringify({
            version: NEW_VERSION, fromVersion: OLD_VERSION, sha256: goodSha, size: newBuild.length,
            stagedAt: new Date().toISOString(), staged: stagedName(NEW_VERSION),
        }));
        fs.writeFileSync(stagedPath(NEW_VERSION), newBuild);
        const st = selfUpdate.booted();
        check('phase is ready (install still pending)', st.phase === 'ready', st.phase);
        check('staged version survives the restart', st.stagedVersion === NEW_VERSION, String(st.stagedVersion));
        check('canApply is true', st.canApply === true, JSON.stringify(st));
        const cancelled = selfUpdate.cancel();
        check('cancel clears the staged build', cancelled.ok === true && !fs.existsSync(stagedPath(NEW_VERSION)));
    }

    console.log('\n8b) a record written by an older build still finds its bare <version>.exe');
    {
        // Builds up to 1.9.54 staged `<version>.exe` and wrote no `staged`
        // basename. Those installs upgrade themselves, so the record must keep
        // resolving - otherwise the download is orphaned and never cleaned.
        const legacyVersion = '2.1.0';
        const legacyFile = path.join(STAGE, legacyVersion + '.exe');
        fs.writeFileSync(legacyFile, newBuild);
        check('legacy record resolves to the bare name', selfUpdate.stagedPathOf({ version: legacyVersion }) === legacyFile, selfUpdate.stagedPathOf({ version: legacyVersion }));
        check('a recorded basename wins', selfUpdate.stagedPathOf({ version: legacyVersion, staged: stagedName(legacyVersion) }) === stagedPath(legacyVersion));
        fs.rmSync(legacyFile, { force: true });
    }

    console.log('\n9) apply() refuses when nothing verified is waiting');
    {
        fs.writeFileSync(TARGET, oldBuild);
        const res = selfUpdate.apply();
        check('apply without a staged update is refused', res.ok === false, JSON.stringify(res));
        check('the refusal is explicit', /download it first|No verified update/i.test(String(res.error)), String(res.error));
    }

    console.log('\n10) the installed file always lands on the stable name');
    {
        // A version in the installed name orphans every shortcut, pin and Run key
        // entry: they point at a path. The version belongs on the download and in
        // the tooltip, never in the name of the file the operator launches.
        const versioned = path.join(APP, 'vcore-workspace-1.0.0.exe');
        fs.writeFileSync(versioned, oldBuild);
        fs.writeFileSync(versioned + '.bak', oldBuild);
        const renamed = selfUpdate.normalizeInstalledName(versioned);
        check('a versioned name is renamed to vcore-workspace.exe', path.basename(renamed) === 'vcore-workspace.exe', renamed);
        check('the old name is gone', !fs.existsSync(versioned));
        check('the rollback copy moved with it', fs.existsSync(path.join(APP, 'vcore-workspace.exe.bak')));
        check('the old rollback copy is gone', !fs.existsSync(versioned + '.bak'));

        const stable = path.join(APP, 'vcore-workspace.exe');
        check('the stable name is left alone', selfUpdate.normalizeInstalledName(stable) === stable);

        // An existing stable name is never replaced: that file may be the copy the
        // operator actually launches, or one this updater did not create.
        const other = path.join(APP, 'vcore-workspace-9.9.9.exe');
        fs.writeFileSync(other, newBuild);
        check('an occupied stable name is not overwritten', selfUpdate.normalizeInstalledName(other) === other && fs.existsSync(other));
        fs.rmSync(other, { force: true });
        fs.rmSync(stable, { force: true });
        fs.rmSync(stable + '.bak', { force: true });
    }

    console.log('\n11) a staged build that must name its own installation');
    {
        // A staged build is a portable EXE too, so PORTABLE_EXECUTABLE_FILE points
        // INTO the update folder. Installing over it would leave the real file
        // untouched and then get pruned - the update would vanish.
        const root = path.join(ROOT, 'owner');
        const stageDir = path.join(root, '.vcore-update');
        fs.mkdirSync(stageDir, { recursive: true });
        const installed = path.join(root, 'vcore-workspace-1.0.0.exe');
        fs.writeFileSync(installed, oldBuild);
        const stagedInside = path.join(stageDir, 'vcore-workspace-2.0.0.exe');
        fs.writeFileSync(stagedInside, newBuild);
        check('a file inside .vcore-update is recognised as staged', selfUpdate.looksStaged(stagedInside) === true);
        check('an installed file is not', selfUpdate.looksStaged(installed) === false);
        check('the real installation is found next to it', selfUpdate.findInstalledBeside(stagedInside) === installed, String(selfUpdate.findInstalledBeside(stagedInside)));
        check('nothing to find means null', selfUpdate.findInstalledBeside(path.join(ROOT, 'nowhere', '.vcore-update', 'x.exe')) === null);

        // And adopt() must refuse to install over a staged download, even when the
        // build that spawned it passed that path (older client, running from
        // .vcore-update). It has to resolve the real installation instead.
        // The record and the download live in the module's staging dir (STAGE);
        // only the TARGET passed to adopt() is a staged path.
        // No install record on purpose: this is the state of a machine updated by
        // a build that did not write one yet, so the beside-scan must answer.
        fs.rmSync(path.join(ROOT, 'install.json'), { force: true });
        fs.writeFileSync(path.join(STAGE, 'pending.json'), JSON.stringify({
            version: NEW_VERSION, fromVersion: OLD_VERSION, sha256: goodSha, size: newBuild.length,
            stagedAt: new Date().toISOString(), staged: 'vcore-workspace-' + NEW_VERSION + '.exe',
        }));
        const stagedForAdopt = path.join(STAGE, 'vcore-workspace-' + NEW_VERSION + '.exe');
        fs.writeFileSync(stagedForAdopt, newBuild);
        selfUpdate.configure({ appVersion: NEW_VERSION, log: () => { } });
        const guarded = await selfUpdate.adopt({ target: stagedInside, pid: 0, logFile: path.join(stageDir, 'apply.log'), waitMs: 200 });
        // The install also puts the file on the stable name.
        const installedNow = path.join(root, 'vcore-workspace.exe');
        check('adopt installs over the real EXE, not the staged copy', guarded.ok === true && fs.existsSync(installedNow) && fs.readFileSync(installedNow).equals(newBuild) && !fs.existsSync(installed), JSON.stringify(guarded));
        check('the staged download is left for the pruner', fs.existsSync(stagedForAdopt));
        selfUpdate.configure({ appVersion: OLD_VERSION, log: (line) => console.log('    ' + line) });
    }

    console.log('\n12) a REINSTALL offer installs the build that is already running');
    {
        // The case this exists for: the artifact on the server was repacked
        // WITHOUT a version bump. Without `reinstall` the client refuses (same
        // version); with it the download must go through, the marker must record
        // it, and apply() must not refuse the hand-over for the same reason.
        selfUpdate.configure({ appVersion: NEW_VERSION, log: () => { } });
        const refused = await selfUpdate.stage({ url, sha256: goodSha, version: NEW_VERSION, autoApply: false });
        check('a same-version offer without reinstall is refused', refused.ok === false && /already on v/i.test(String(refused.error)), JSON.stringify(refused));
        check('the refusal changes nothing', selfUpdate.status().phase !== 'ready' || selfUpdate.status().stagedVersion !== NEW_VERSION, JSON.stringify(selfUpdate.status()));

        const again = await selfUpdate.stage({ url, sha256: goodSha, version: NEW_VERSION, autoApply: false, reinstall: true });
        check('the same offer WITH reinstall is accepted', again.ok === true, JSON.stringify(again));
        await selfUpdate.whenIdle();
        const st = selfUpdate.status();
        check('the reinstalled build is staged and ready', st.phase === 'ready' && st.stagedVersion === NEW_VERSION, JSON.stringify(st));
        const pending = JSON.parse(fs.readFileSync(path.join(STAGE, 'pending.json'), 'utf8'));
        check('the marker records the reinstall', pending.reinstall === true, JSON.stringify(pending));

        // 12b) The tidy name can be LOCKED, and that is routine rather than
        // exotic: after an update this app runs as the CHILD of the staged EXE
        // still sitting in this folder, so Windows refuses to replace it for the
        // whole session. Measured on a Windows test machine (2026-11-22): a reinstall
        // downloaded and verified 341 MB, then died with
        //   EPERM ... rename 'vcore-workspace-1.9.78.exe.part' -> '...1.9.78.exe'
        // because pid 28328 held that exact file as the app's own parent.
        const tidy = stagedPath(NEW_VERSION);
        const locker = spawn('powershell', ['-NoProfile', '-Command',
            "$f=[IO.File]::Open('" + tidy + "','Open','ReadWrite','None'); Start-Sleep -Seconds 9; $f.Close()"], { stdio: 'ignore', windowsHide: true });
        await new Promise((r) => setTimeout(r, 900));
        try {
            const lockedStage = await selfUpdate.stage({ url, sha256: goodSha, version: NEW_VERSION, autoApply: false, reinstall: true });
            check('a locked staged name does not abort the download', lockedStage.ok === true, JSON.stringify(lockedStage));
            await selfUpdate.whenIdle();
            const st2 = selfUpdate.status();
            check('phase is ready anyway', st2.phase === 'ready', st2.phase);
            const pending2 = JSON.parse(fs.readFileSync(path.join(STAGE, 'pending.json'), 'utf8'));
            check('the marker records a name nothing holds', !!pending2.staged && pending2.staged !== stagedName(NEW_VERSION), JSON.stringify(pending2));
            const placed = path.join(STAGE, String(pending2.staged || ''));
            check('and the verified build is there', fs.existsSync(placed) && sha256(fs.readFileSync(placed)) === goodSha, String(pending2.staged));
            check('apply() will resolve that name', selfUpdate.stagedPathOf(pending2) === placed, selfUpdate.stagedPathOf(pending2));
        } finally {
            try { locker.kill(); } catch { /* gone */ }
        }

        const applied = selfUpdate.apply();
        check('apply() does not refuse a same-version reinstall', !/already runs/i.test(String(applied.error || '')), JSON.stringify(applied));
        selfUpdate.configure({ appVersion: OLD_VERSION, log: (line) => console.log('    ' + line) });
    }

    server.close();
    rmrf(ROOT);
    console.log('\n' + (failures ? failures + ' CHECK(S) FAILED' : 'all checks passed'));
    process.exit(failures ? 1 : 0);
}

main().catch((err) => {
    console.error('harness crashed:', err);
    rmrf(ROOT);
    process.exit(1);
});
