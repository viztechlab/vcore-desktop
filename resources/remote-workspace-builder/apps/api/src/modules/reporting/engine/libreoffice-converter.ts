/**
 * LibreOffice-based PDF → DOCX / PPTX converter.
 *
 * DOCX strategy  — LibreOffice Writer (--infilter=writer_pdf_import)
 *   Reconstructs editable text, fonts, and tables from the PDF.
 *   Post-processed to fix VML shape layering in Word.
 *
 * PPTX strategy  — LibreOffice Draw/Impress (--infilter=impress_pdf_import)
 *   Opens the PDF natively as a Draw document, preserving positioned elements.
 *   Each PDF page becomes a PPTX slide with real, selectable text shapes.
 *
 * Requires LibreOffice to be installed on the host machine.
 */

import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import JSZip = require('jszip');
import { EXTERNAL_RUNTIMES, installHint } from '../../../common/external-runtimes';

/**
 * The same sentence everywhere, from the same catalog the conversion engine
 * uses: a report export and a `pdf -> docx` conversion must never disagree about
 * the size or the install command.
 */
function missingLibreOffice(what: string): Error {
    return new Error(`${installHint(EXTERNAL_RUNTIMES.libreoffice)} - required for ${what}.`);
}

// ── MIME types ───────────────────────────────────────────────────────────────

export const MIME_DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const MIME_PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

// ── LibreOffice path detection ───────────────────────────────────────────────

/** Locations offered by a normal per-machine install. */
const LO_SYSTEM_CANDIDATES =
    process.platform === 'win32'
        ? [
              'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
              'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
          ]
        : [
              '/usr/bin/soffice',
              '/usr/bin/libreoffice',
              '/usr/local/bin/soffice',
              '/Applications/LibreOffice.app/Contents/MacOS/soffice',
          ];

/**
 * Persistent LibreOffice user-profile folder, reused across all conversions.
 * A per-conversion empty profile causes LO to skip registering its export
 * filters, resulting in "no export filter found" errors.
 */
const LO_PROFILE_DIR = path.join(__dirname, '.lo_profile');

let _libreOfficePath: string | null | undefined = undefined;

/** `soffice.exe` sits at a different depth in every distribution layout. */
const SOFFICE_NAME = process.platform === 'win32' ? 'soffice.exe' : 'soffice';

/**
 * Find soffice inside a portable / relocatable LibreOffice tree.
 *
 * The nesting depth is not fixed: a PortableApps install lands it at
 * `App/libreoffice/program/soffice.exe`, an MSI administrative install at
 * `program/soffice.exe`, and an extracted archive can be one level deeper
 * again. Rather than encode every layout, walk the tree - but bound the depth
 * so a portable copy that happens to sit at the repo root cannot turn this
 * into a full-disk scan on every cold start.
 */
function findSofficeIn(dir: string, maxDepth = 5): string | null {
    try {
        if (!fs.statSync(dir).isDirectory()) return null;
    } catch {
        return null;
    }
    const queue: Array<{ dir: string; depth: number }> = [{ dir, depth: 0 }];
    while (queue.length > 0) {
        // Depth-first is fine and cheaper on memory than BFS here: the first
        // hit wins and the trees are small.
        const { dir: current, depth } = queue.pop()!;
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(current, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const entry of entries) {
            // 'program' is the directory that holds the binary in every
            // layout, so a cheap name check short-circuits most of the walk.
            if (entry.isFile() && entry.name.toLowerCase() === SOFFICE_NAME) {
                return path.join(current, entry.name);
            }
            if (entry.isDirectory() && depth < maxDepth) {
                // Skip the giant trees that never contain a binary and would
                // otherwise dominate the walk.
                const name = entry.name.toLowerCase();
                if (name === 'share' || name === 'help' || name === 'readmes' || name === 'licenses') continue;
                queue.push({ dir: path.join(current, entry.name), depth: depth + 1 });
            }
        }
    }
    return null;
}

/**
 * Project-local portable LibreOffice, provisioned by
 * `powershell-script/setup-office.ps1` for machines where the system-wide
 * MSI cannot be installed (no admin rights, locked-down image, CI).
 */
function projectLocalLibreOffice(): string | null {
    const cwd = process.cwd();
    const roots = new Set<string>([cwd]);
    const apiIdx = cwd.lastIndexOf(`${path.sep}apps${path.sep}api`);
    if (apiIdx > 0) roots.add(cwd.slice(0, apiIdx));
    for (const root of roots) {
        const found = findSofficeIn(path.join(root, 'tools', 'libreoffice'));
        if (found) return found;
    }
    return null;
}

/** Locate soffice.exe on PATH, including a PATH entry added after boot. */
function sofficeOnPath(): string | null {
    const exts = process.platform === 'win32'
        ? (process.env.PATHEXT ?? '.EXE').split(';').map((e) => e.trim()).filter(Boolean)
        : [''];
    for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
        if (!dir) continue;
        for (const ext of exts) {
            const candidate = path.join(dir, `${SOFFICE_NAME}${process.platform === 'win32' ? ext.toLowerCase() : ''}`);
            try {
                fs.accessSync(candidate, fs.constants.F_OK);
                return candidate;
            } catch {
                // Not in this PATH entry.
            }
        }
    }
    return null;
}

/**
 * Locate the LibreOffice binary, most specific source first:
 *
 *  1. `LIBREOFFICE_PATH` env - an explicit operator decision, so it wins even
 *     over a working install.
 *  2. Project-local `tools/libreoffice/` - a version pinned by the repo, which
 *     makes conversions reproducible across machines instead of depending on
 *     whatever build each developer happened to install. Same precedence the
 *     officecli resolver uses.
 *  3. The standard per-machine install locations.
 *  4. A PATH lookup, which also covers an installation the running process
 *     did not inherit at boot.
 *
 * Cached after the first call: this runs on every export, and probing four
 * sources each time (one of which walks a directory tree) is pure overhead
 * once the answer is known.
 */
export function findLibreOffice(): string | null {
    if (_libreOfficePath !== undefined) return _libreOfficePath;

    const explicit = process.env.LIBREOFFICE_PATH;
    if (explicit) {
        try {
            fs.accessSync(explicit, fs.constants.F_OK);
            _libreOfficePath = explicit;
            return explicit;
        } catch {
            // Configured but not on disk - fall through rather than hard-fail,
            // so a stale env var cannot disable export on a machine that has a
            // perfectly good install somewhere else.
        }
    }

    const portable = projectLocalLibreOffice();
    if (portable) {
        _libreOfficePath = portable;
        return portable;
    }

    for (const candidate of LO_SYSTEM_CANDIDATES) {
        try {
            fs.accessSync(candidate, fs.constants.F_OK);
            _libreOfficePath = candidate;
            return candidate;
        } catch {
            // not found
        }
    }

    _libreOfficePath = sofficeOnPath();
    return _libreOfficePath;
}

function ensureProfileDir(): string {
    fs.mkdirSync(LO_PROFILE_DIR, { recursive: true });
    return LO_PROFILE_DIR;
}

/** Convert profile directory path to a file:/// URI for LibreOffice -env option. */
function profileUri(): string {
    return 'file:///' + ensureProfileDir().replace(/\\/g, '/');
}

// ── Low-level LibreOffice runner ─────────────────────────────────────────────

/** Serialized queue so two conversions never share the LO profile at once. */
let _loQueue: Promise<unknown> = Promise.resolve();

export function runLibreOffice(loPath: string, args: string[]): Promise<void> {
    const attempt = () => new Promise<void>((resolve, reject) => {
        const loDir = path.dirname(loPath);
        execFile(
            loPath,
            args,
            { cwd: loDir, timeout: 180_000, maxBuffer: 32 * 1024 * 1024 },
            (error, stdout, stderr) => {
                if (error) {
                    const detail = (stderr || stdout || '').toString().slice(0, 800);
                    reject(new Error(`LibreOffice failed (exit ${(error as NodeJS.ErrnoException).code ?? '?'}): ${detail}`));
                    return;
                }
                resolve();
            },
        );
    });
    // Serialize: LibreOffice cannot run two instances on the SAME
    // UserInstallation profile at once (the second fails to start / locks the
    // profile). Chaining every call through one in-process queue makes
    // concurrent conversions deterministic instead of intermittently failing.
    const result = _loQueue.then(attempt, attempt);
    _loQueue = result.then(() => undefined, () => undefined);
    return result;
}

// ── DOCX conversion ──────────────────────────────────────────────────────────

/**
 * Convert a PDF buffer to a DOCX buffer using LibreOffice Writer.
 * The output is post-processed to fix VML shape layering in Microsoft Word.
 */
export async function pdfToDocx(pdfBuffer: Buffer): Promise<Buffer> {
    const loPath = findLibreOffice();
    if (!loPath) {
        throw missingLibreOffice('DOCX export');
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcore-docx-'));
    try {
        const pdfPath = path.join(tmpDir, 'input.pdf');
        const docxPath = path.join(tmpDir, 'input.docx');

        fs.writeFileSync(pdfPath, pdfBuffer);

        await runLibreOffice(loPath, [
            '--headless',
            '--norestore',
            '--nofirststartwizard',
            `-env:UserInstallation=${profileUri()}`,
            '--infilter=writer_pdf_import',   // force Writer (not Draw) to open PDF
            '--convert-to', 'docx:MS Word 2007 XML',
            '--outdir', tmpDir,
            pdfPath,
        ]);

        if (!fs.existsSync(docxPath)) {
            throw new Error('LibreOffice conversion succeeded but input.docx was not produced.');
        }

        const docxBuffer = fs.readFileSync(docxPath);
        return await fixDocxVmlLayering(docxBuffer);
    } finally {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
}

// ── PPTX conversion ──────────────────────────────────────────────────────────

/**
 * Convert a PDF buffer to a PPTX buffer using LibreOffice Draw/Impress mode.
 * Each PDF page becomes a PPTX slide with real, selectable text shapes.
 */
export async function pdfToPptx(pdfBuffer: Buffer): Promise<Buffer> {
    const loPath = findLibreOffice();
    if (!loPath) {
        throw missingLibreOffice('PPTX export');
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcore-pptx-'));
    try {
        const pdfPath = path.join(tmpDir, 'input.pdf');
        const pptxPath = path.join(tmpDir, 'input.pptx');

        fs.writeFileSync(pdfPath, pdfBuffer);

        await runLibreOffice(loPath, [
            '--headless',
            '--norestore',
            '--nofirststartwizard',
            `-env:UserInstallation=${profileUri()}`,
            '--infilter=impress_pdf_import',  // Draw/Impress PDF import (not Writer)
            '--convert-to', 'pptx:Impress MS PowerPoint 2007 XML',
            '--outdir', tmpDir,
            pdfPath,
        ]);

        if (!fs.existsSync(pptxPath)) {
            throw new Error('LibreOffice conversion succeeded but input.pptx was not produced.');
        }

        const pptxBuffer = fs.readFileSync(pptxPath);
        if (pptxBuffer.length < 10_000) {
            throw new Error(`LibreOffice produced a suspiciously small PPTX (${pptxBuffer.length} bytes); conversion may have failed.`);
        }

        return pptxBuffer;
    } finally {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
}

// ── PDF → raster image (page 1) ──────────────────────────────────────────────

/**
 * Render the FIRST page of a PDF to a raster image via LibreOffice Draw.
 * LibreOffice's `--convert-to png|jpg` on a PDF exports page 1 (no page-range
 * CLI); `webp` is exported as PNG then re-encoded with sharp.
 */
export async function pdfToImage(pdfBuffer: Buffer, to: string): Promise<Buffer> {
    const loPath = findLibreOffice();
    if (!loPath) {
        throw missingLibreOffice('image export');
    }
    const target = normExt(to) === 'jpeg' ? 'jpg' : normExt(to);
    const loTarget = target === 'webp' ? 'png' : target;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcore-img-'));
    try {
        const pdfPath = path.join(tmpDir, 'input.pdf');
        fs.writeFileSync(pdfPath, pdfBuffer);
        await runLibreOffice(loPath, [
            '--headless',
            '--norestore',
            '--nofirststartwizard',
            `-env:UserInstallation=${profileUri()}`,
            '--convert-to', loTarget,
            '--outdir', tmpDir,
            pdfPath,
        ]);
        const outPath = path.join(tmpDir, `input.${loTarget}`);
        if (!fs.existsSync(outPath)) {
            throw new Error('LibreOffice did not produce an image from the PDF (is it a valid, page-bearing PDF?).');
        }
        let buf = fs.readFileSync(outPath);
        if (target === 'webp') {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const sharp = require('sharp');
            buf = await sharp(buf).webp().toBuffer();
        }
        return buf;
    } finally {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
}

function normExt(v: string | undefined): string {
    if (!v) return '';
    return String(v).trim().toLowerCase().replace(/^\./, '');
}

// ── DOCX post-processing: VML layering fix ───────────────────────────────────
/**
 * LibreOffice Writer PDF import often emits VML background shapes that end up
 * in front of text in Word. This function fixes three issues:
 *
 *  1. Pull all wp:anchor (DrawingML) elements into the foreground (behindDoc="0").
 *  2. Zero out w:pgMar page margins so absolute-positioned background images
 *     are not clipped by Word's default 1 inch margin offset.
 *  3. Reassign VML shape z-index values:
 *       - shapes containing a textbox → very high positive z-index (foreground)
 *       - shapes without a textbox    → very low negative z-index (background)
 */
async function fixDocxVmlLayering(docxBuffer: Buffer): Promise<Buffer> {
    const zip = await JSZip.loadAsync(docxBuffer);

    for (const name of Object.keys(zip.files)) {
        const entry = zip.files[name];
        if (entry.dir || !name.startsWith('word/') || !name.endsWith('.xml')) continue;

        let xml = await entry.async('string');

        // Fix 1: pull DrawingML anchors into foreground layer
        xml = xml.replace(/(<wp:anchor\b[^>]*?)\bbehindDoc="1"/g, '$1behindDoc="0"');

        // Fix 2: zero out page margins.
        // The Python equivalent uses lxml pg_mar.set(attr, "0") which ADDS the attribute
        // even when it is absent. Strip existing top/right/bottom/left attrs, then
        // unconditionally append them as "0" — preserves w:header, w:footer, w:gutter.
        xml = xml.replace(/<w:pgMar\b([^>]*?)\/>/g, (_m, attrs: string) => {
            const cleaned = attrs
                .replace(/\s*\bw:top\s*=\s*"[^"]*"/g, '')
                .replace(/\s*\bw:right\s*=\s*"[^"]*"/g, '')
                .replace(/\s*\bw:bottom\s*=\s*"[^"]*"/g, '')
                .replace(/\s*\bw:left\s*=\s*"[^"]*"/g, '');
            return `<w:pgMar${cleaned} w:top="0" w:right="0" w:bottom="0" w:left="0"/>`;
        });

        // Fix 3: reassign VML shape z-indexes
        xml = reassignVmlZIndexes(xml);

        zip.file(name, xml);
    }

    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

/**
 * Reassign z-index values on all v:shape elements in the XML:
 *   - shapes containing a textbox (v:textbox / txbxContent) → foreground (large positive)
 *   - shapes without a textbox                               → background (large negative)
 *
 * Values are assigned sequentially so relative ordering is preserved.
 */
function reassignVmlZIndexes(xml: string): string {
    let fgCounter = 251760000;
    let bgCounter = -251760000;

    return xml.replace(/<v:shape(\b[^>]*)>([\s\S]*?)<\/v:shape>/g, (fullMatch, attrs: string, body: string) => {
        const hasTextbox = body.includes('v:textbox') || body.includes('txbxContent');
        const newZIndex = hasTextbox ? fgCounter++ : bgCounter++;

        const styleRx = /\bstyle="([^"]*)"/;
        const styleMatch = attrs.match(styleRx);
        if (!styleMatch) return fullMatch; // no style attribute — skip

        const existingStyle = styleMatch[1];
        let newStyle: string;
        if (/z-index\s*:/.test(existingStyle)) {
            newStyle = existingStyle.replace(/z-index\s*:\s*-?\d+/, `z-index:${newZIndex}`);
        } else {
            newStyle = `${existingStyle};z-index:${newZIndex}`;
        }

        const newAttrs = attrs.replace(styleRx, `style="${newStyle}"`);
        return `<v:shape${newAttrs}>${body}</v:shape>`;
    });
}
