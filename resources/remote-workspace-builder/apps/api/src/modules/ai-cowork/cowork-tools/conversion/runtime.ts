/**
 * Where the external runtime a converter needs actually lives.
 *
 * Every probe here is a "can this machine do it" check, never a hard failure:
 * the graph is allowed to contain engines whose runtime is missing, because the
 * tool must be able to SAY what is missing and how to fix it instead of
 * pretending the format does not exist.
 *
 * Kept in one module so an engine and its requirement descriptor cannot drift:
 * `media.ts` runs ffmpeg through `ffmpegBinary()` and the requirement below it
 * detects availability through the SAME function.
 */
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { findLibreOffice } from '../../../reporting/engine/libreoffice-converter';

/** A repo-local binary (tools/ffmpeg, tools/7zip) or a node_modules one. */
function fromRepo(...segments: string[]): string | null {
    // conversion -> cowork-tools -> ai-cowork -> modules -> dist -> api -> apps
    // -> repo root is seven levels up; apps/api is five.
    for (const base of [path.join(__dirname, '..', '..', '..', '..', '..', '..', '..'), path.join(__dirname, '..', '..', '..', '..', '..')]) {
        const candidate = path.join(base, ...segments);
        if (fs.existsSync(candidate)) return candidate;
    }
    return null;
}

/**
 * The CLIENT layout, where this module also runs: the conversion worker is
 * bundled into the remote-workspace artifact and the binaries it may use sit in
 * the app's resources folder, not in a repo checkout.
 *
 *   Electron (EXE + ELECTRON_RUN_AS_NODE child): process.resourcesPath
 *   SSH agent (plain node): the parent passes VCORE_RESOURCES
 *
 * Absent on the API server, which is why the repo lookups above still win there.
 */
function fromPackaged(...segments: string[]): string | null {
    const roots = [process.env.VCORE_RESOURCES, (process as unknown as { resourcesPath?: string }).resourcesPath];
    for (const root of roots) {
        if (!root) continue;
        const candidate = path.join(root, ...segments);
        if (fs.existsSync(candidate)) return candidate;
    }
    return null;
}

export function libreOfficePath(): string | null {
    try {
        return findLibreOffice();
    } catch {
        return null;
    }
}

export function ffmpegBinary(): string {
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const installed = require('@ffmpeg-installer/ffmpeg');
        if (installed?.path && fs.existsSync(installed.path)) return installed.path;
    } catch { /* fall through */ }
    return fromRepo('tools', 'ffmpeg', 'ffmpeg.exe')
        ?? fromRepo('tools', 'ffmpeg', 'ffmpeg')
        // The EXE ships ffmpeg as an extraResource (resources/ffmpeg/ffmpeg.exe).
        ?? fromPackaged('ffmpeg', 'ffmpeg.exe')
        ?? fromPackaged('ffmpeg', 'ffmpeg')
        ?? 'ffmpeg';
}

export function sevenZipBinary(): string {
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const bin = require('7zip-bin-win');
        if (bin?.path7za && fs.existsSync(bin.path7za)) return bin.path7za;
    } catch { /* fall through */ }
    return fromRepo('tools', '7zip', '7za.exe')
        ?? fromRepo('tools', '7zip', '7za')
        ?? fromPackaged('7zip', '7za.exe')
        ?? fromPackaged('7zip', '7za')
        ?? '';
}

/** ffmpeg/7za are bundled as npm packages, so "present" means the file exists. */
export function hasBinary(which: 'ffmpeg' | '7zip'): boolean {
    const bin = which === 'ffmpeg' ? ffmpegBinary() : sevenZipBinary();
    return !!bin && fs.existsSync(bin);
}

/** Playwright must have a BROWSER, not just the package. */
export function hasChromium(): boolean {
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const playwright: any = require('playwright');
        const executable = playwright?.chromium?.executablePath?.();
        return !!executable && fs.existsSync(executable);
    } catch {
        return false;
    }
}

export function hasPackage(name: string): boolean {
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require(name);
        return true;
    } catch {
        return false;
    }
}

// --- ImageMagick / Ghostscript ---------------------------------------------
//
// Both are external binaries that only the SERVER is expected to have. The probe
// runs the actual executable once and caches the answer: `engineTable()` asks
// every converter, and spawning a process per question would be silly.

export function magickBinary(): string {
    const local = fromRepo('tools', 'imagemagick', 'magick.exe');
    if (local) return local;
    // winget installs into a VERSIONED folder and does not refresh the PATH of
    // an already-running process, so look where the installer actually puts it.
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    try {
        for (const name of fs.readdirSync(programFiles)) {
            if (!/^ImageMagick/i.test(name)) continue;
            const exe = path.join(programFiles, name, 'magick.exe');
            if (fs.existsSync(exe)) return exe;
        }
    } catch { /* not installed */ }
    return 'magick';
}

export function ghostscriptBinary(): string {
    const local = fromRepo('tools', 'ghostscript', 'gswin64c.exe') ?? fromRepo('tools', 'ghostscript', 'gs');
    if (local) return local;
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    try {
        const root = path.join(programFiles, 'gs');
        if (fs.existsSync(root)) {
            for (const version of fs.readdirSync(root).sort().reverse()) {
                const exe = path.join(root, version, 'bin', 'gswin64c.exe');
                if (fs.existsSync(exe)) return exe;
            }
        }
    } catch { /* not installed */ }
    return 'gswin64c';
}

function probeBinary(command: string, args: string[]): boolean {
    try {
        const result = spawnSync(command, args, { timeout: 20_000, windowsHide: true });
        return result.status === 0;
    } catch {
        return false;
    }
}

let _magick: boolean | null = null;
export function hasMagick(): boolean {
    if (_magick === null) _magick = probeBinary(magickBinary(), ['-version']);
    return _magick;
}

let _ghostscript: boolean | null = null;
export function hasGhostscript(): boolean {
    if (_ghostscript === null) _ghostscript = probeBinary(ghostscriptBinary(), ['--version']);
    return _ghostscript;
}
