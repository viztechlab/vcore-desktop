/**
 * audio-capturer - install the DirectShow loopback filter for THIS user.
 *
 * WHY THIS EXISTS
 * ---------------
 * "Browser audio" records a LOOPBACK of what the machine plays. Windows only
 * offers that through a capture device: "Stereo Mix" when the audio driver
 * exposes it, a virtual cable when somebody installed one, or the DirectShow
 * filter shipped with this app (audio_sniffer-x64.dll, the device ffmpeg sees is
 * "virtual-audio-capturer"). A machine with none of the three answers the panel
 * with "No audio capture device on this machine" - measured on a Windows
 * test machine, 2026-11-21.
 *
 * Installing a driver (VB-Cable) needs an administrator, a reboot AND re-routing
 * the default output into the cable. This filter needs NONE of that: it records
 * the DEFAULT render endpoint, and it can be registered PER USER - DirectShow
 * resolves through HKCR, and HKCR merges HKCU. So the whole setup is: copy two
 * files' worth of nothing (one 57 KB DLL) and write five registry values, all in
 * the current user's hive. No UAC, no driver, no restart.
 *
 * This is the same registration as powershell-script/setup-audio-capturer.ps1,
 * shipped with the app so a machine that only has the EXE can do it in one
 * click. The registry shape is reproduced from a WORKING install:
 *
 *   HKCU\Software\Classes\CLSID\{8E146464-DB61-4309-AFA1-3578E927E935}
 *       (default)                      = virtual-audio-capturer
 *       InprocServer32  (default)      = <full path to audio_sniffer-x64.dll>
 *       InprocServer32  ThreadingModel = Both
 *   HKCU\Software\Classes\CLSID\{33D9A762-90C8-11D0-BD43-00A0C911CE86}\Instance\{8E146464-...}
 *       CLSID        = {8E146464-DB61-4309-AFA1-3578E927E935}
 *       FriendlyName = virtual-audio-capturer
 *
 * TRAPS (measured, do not work around them)
 * -----------------------------------------
 * - The CLSID must be the one COMPILED INTO the DLL. The upstream sources define
 *   two, and registering the other one binds to nothing ("Unable to BindToObject").
 * - Per USER: an ELEVATED process writes the ADMINISTRATOR's HKCU and the browser,
 *   running as the logged-in user, still sees nothing. This module never asks for
 *   elevation for that reason.
 * - Per SESSION: capture also needs a default RENDER endpoint in the session the
 *   browser runs in. A disconnected RDP session has none (ffmpeg 0x80070490) -
 *   that is what "Reclaim console" is for, not this.
 * - The DLL must live in a STABLE folder. Registering it from a temp/checkout
 *   path makes the device vanish later with no symptom except "no audio".
 *
 * Windows only: on any other platform every call answers `supported: false`.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const CLSID = '{8E146464-DB61-4309-AFA1-3578E927E935}';
/** DirectShow "Audio Capture Sources" - what makes it a RECORDING device. */
const CATEGORY = '{33D9A762-90C8-11D0-BD43-00A0C911CE86}';
const FRIENDLY = 'virtual-audio-capturer';
const DLL_NAME = 'audio_sniffer-x64.dll';

const CLSID_KEY = 'HKCU\\Software\\Classes\\CLSID\\' + CLSID;
const INPROC_KEY = CLSID_KEY + '\\InprocServer32';
const INSTANCE_KEY = 'HKCU\\Software\\Classes\\CLSID\\' + CATEGORY + '\\Instance\\' + CLSID;

function supported() {
    return process.platform === 'win32';
}

/** Stable install folder: survives a checkout being wiped. */
function targetDir() {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'VCORE', 'audio-capturer');
}

function targetDll() {
    return path.join(targetDir(), DLL_NAME);
}

/**
 * Where the DLL comes from: the packaged app first (extraResources), then the
 * repo checkout for a dev run. The packaged path is deliberately OUTSIDE the
 * asar archive - a DLL cannot be registered from inside one.
 */
function sourceDll() {
    const candidates = [];
    if (process.resourcesPath) {
        candidates.push(path.join(process.resourcesPath, 'audio-capturer', DLL_NAME));
    }
    candidates.push(path.join(__dirname, 'audio-capturer', DLL_NAME));
    candidates.push(path.join(__dirname, 'resources', 'audio-capturer', DLL_NAME));
    candidates.push(path.join(__dirname, '..', '..', '..', 'tools', 'audio-capturer', DLL_NAME));
    for (const candidate of candidates) {
        try {
            if (fs.existsSync(candidate)) return candidate;
        } catch { /* keep looking */ }
    }
    return null;
}

/** Run reg.exe and return its output; `ok` is false when the key is missing. */
function reg(args) {
    try {
        // stderr is dropped on purpose: "The system was unable to find the
        // specified registry key" is the ANSWER for a `query` on a clean machine,
        // and execFileSync would otherwise inherit it into the app's console.
        const out = execFileSync('reg.exe', args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
        return { ok: true, out: String(out || '') };
    } catch (err) {
        return { ok: false, out: String((err && err.stdout) || '') };
    }
}

/** The DLL path currently registered for this user, or null. */
function registeredDll() {
    if (!supported()) return null;
    const r = reg(['query', INPROC_KEY, '/ve']);
    if (!r.ok) return null;
    // "    (Default)    REG_SZ    C:\path\to\audio_sniffer-x64.dll"
    const m = /REG_SZ\s+(.+?)\s*$/m.exec(r.out);
    return m ? m[1] : null;
}

function hasInstance() {
    if (!supported()) return false;
    return reg(['query', INSTANCE_KEY, '/v', 'FriendlyName']).ok;
}

/**
 * What the UI shows.
 *
 * `installed` is the whole story: registered AND pointing at the stable copy AND
 * that file still exists. A registration pointing somewhere else (an old temp
 * path) reads as `migrated: false` so the button offers to fix it instead of
 * claiming everything is fine.
 */
function status() {
    if (!supported()) {
        return { ok: true, supported: false, installed: false, note: 'Audio capture devices are a Windows feature.' };
    }
    const src = sourceDll();
    const wanted = targetDll();
    const current = registeredDll();
    let samePath = false;
    try {
        samePath = !!current && path.resolve(current).toLowerCase() === path.resolve(wanted).toLowerCase();
    } catch { /* unreadable path - treat as different */ }
    const fileThere = fs.existsSync(wanted);
    return {
        ok: true,
        supported: true,
        installed: !!current && samePath && fileThere && hasInstance(),
        registeredPath: current,
        targetPath: wanted,
        sourcePath: src,
        /** The DLL ships with the app: false means a broken build, not a missing download. */
        bundled: !!src,
        note: current && !samePath
            ? 'The current registration points outside the stable folder.'
            : null,
    };
}

/**
 * Install for the CURRENT user. Idempotent: a second call rewrites the same five
 * values and copies the DLL only when its bytes differ.
 */
function install() {
    if (!supported()) return { ok: false, error: 'Audio capture devices are a Windows feature.' };
    const src = sourceDll();
    if (!src) {
        return { ok: false, error: 'The capture DLL is missing from this build (resources/audio-capturer).' };
    }
    const dir = targetDir();
    const dest = targetDll();
    try {
        fs.mkdirSync(dir, { recursive: true });
        let copy = true;
        if (fs.existsSync(dest)) {
            const a = fs.readFileSync(src);
            const b = fs.readFileSync(dest);
            copy = a.length !== b.length || !a.equals(b);
        }
        if (copy) fs.copyFileSync(src, dest);
    } catch (err) {
        return { ok: false, error: 'Could not copy the capture DLL: ' + (err && err.message ? err.message : err) };
    }

    const steps = [
        ['add', CLSID_KEY, '/ve', '/d', FRIENDLY, '/f'],
        ['add', INPROC_KEY, '/ve', '/d', dest, '/f'],
        ['add', INPROC_KEY, '/v', 'ThreadingModel', '/d', 'Both', '/f'],
        ['add', INSTANCE_KEY, '/v', 'CLSID', '/d', CLSID, '/f'],
        ['add', INSTANCE_KEY, '/v', 'FriendlyName', '/d', FRIENDLY, '/f'],
    ];
    for (const args of steps) {
        const r = reg(args);
        if (!r.ok) {
            return { ok: false, error: 'Could not write ' + args[1] + ' for this user.' };
        }
    }

    const after = status();
    if (!after.installed) {
        return { ok: false, error: 'The registration did not stick.', status: after };
    }
    return {
        ok: true,
        note: 'Capture device installed for this user. Toggle "Browser audio" in the VCORE panel.',
        status: after,
    };
}

/**
 * Remove the two keys. The DLL is left in place: it is 57 KB, and a re-install
 * then has nothing to copy.
 */
function remove() {
    if (!supported()) return { ok: false, error: 'Audio capture devices are a Windows feature.' };
    const wasRegistered = !!registeredDll();
    const results = [];
    for (const key of [INSTANCE_KEY, CLSID_KEY]) {
        const r = reg(['delete', key, '/f']);
        results.push({ key, deleted: r.ok });
    }
    return {
        ok: true,
        note: wasRegistered
            ? 'Capture device removed for this user.'
            : 'The capture device was not installed for this user.',
        results,
        status: status(),
    };
}

module.exports = { status, install, remove, supported };
