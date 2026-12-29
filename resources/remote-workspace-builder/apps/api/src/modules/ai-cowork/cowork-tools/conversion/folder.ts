/**
 * Folder conversion - the shared arithmetic behind a step runner.
 *
 * WHY THIS MODULE EXISTS
 * The `file_conversion` Cowork tool reads and writes through a Cowork workspace
 * scope (`ctx.workspace`, `ctx.scope/id/folder`). An AI-Agent step has its own
 * storage root and no scope, so it cannot call that tool. It must not grow a
 * SECOND converter either - that is exactly the drift that retired the old
 * `convert_file` (LibreOffice if-chain, five PDF modes) in the first place.
 *
 * So this file owns the folder-level part and nothing else: walk a folder,
 * match a glob, hand every file to the same graph (`convertBuffer`), write the
 * results back. The Cowork tool, the workflow coding profile and the AI-Agent
 * step are therefore entry points over ONE engine table.
 *
 * Contract kept from the retired step, because agents and emails depend on it:
 *   - top level of the input folder only (no recursion),
 *   - multi-page targets write one `-page-N` file per page, named after the
 *     PAGE (so `pages: "3"` lands as `<name>-page-3.png`),
 *   - every returned path is workspace-relative with forward slashes.
 */
import * as fs from 'fs';
import * as path from 'path';
import { convertBuffer, type ConvertOptions } from './index';
import { parsePages } from '../pdf-raster';

export interface FolderConvertArgs {
    /** Absolute workspace root; relative paths below are confined to it. */
    root: string;
    /** Workspace-relative source folder (default: the root itself). */
    inputWorkspace?: string;
    /** File glob inside that folder (default `*.pdf`). */
    filePattern?: string;
    /** Target format id (png, pdf, docx, txt, csv, ...). */
    to: string;
    /** Workspace-relative output folder (default: the input folder). */
    outputWorkspace?: string;
    /** PDF page spec for image targets: "all" | "1" | "1-3" | "1,3,5". */
    pages?: string;
    /** Extra engine options (quality, scale, dpi, sheet, delimiter, ...). */
    options?: ConvertOptions;
}

export interface FolderConvertedFile {
    /** Workspace-relative output path, forward slashes. */
    file: string;
    from: string;
    bytes: number;
    /** Source page number, present only for a multi-page target. */
    page?: number;
    route: string[];
}

const DEFAULT_PATTERN = '*.pdf';

/** Case-insensitive glob for a FILE NAME (same semantics as the step runner's matcher). */
function globToRegExp(pattern: string): RegExp {
    const escaped = pattern
        .toLowerCase()
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.');
    return new RegExp(`^${escaped}$`);
}

function cleanRel(p: string | undefined): string {
    return String(p ?? '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .replace(/\/+$/, '');
}

/** Resolve a workspace-relative folder, refusing anything that escapes the root. */
function insideRoot(root: string, rel: string): string {
    const abs = path.resolve(root, rel || '.');
    if (abs !== root && !abs.startsWith(root + path.sep)) {
        throw new Error(`Path escapes the workspace: ${rel}`);
    }
    return abs;
}

function joinRel(dir: string, name: string): string {
    return dir ? `${dir}/${name}` : name;
}

/**
 * Convert every file in a workspace folder through the graph.
 *
 * Throws (and the step fails, honouring its on_error) when the folder is
 * missing, nothing matches, the pair is unsupported, or a runtime is absent -
 * the last one carries the install command, because "conversion failed" is not
 * an actionable message for an unattended run.
 */
export async function convertFolder(args: FolderConvertArgs): Promise<FolderConvertedFile[]> {
    const root = path.resolve(args.root);
    const relIn = cleanRel(args.inputWorkspace);
    const inputDir = insideRoot(root, relIn);
    if (!fs.existsSync(inputDir) || !fs.statSync(inputDir).isDirectory()) {
        throw new Error(`Input folder not found: ${relIn || '.'}`);
    }

    const pattern = args.filePattern?.trim() || DEFAULT_PATTERN;
    const matcher = globToRegExp(pattern);
    const files = fs
        .readdirSync(inputDir)
        .filter((name) => fs.statSync(path.join(inputDir, name)).isFile() && matcher.test(name.toLowerCase()))
        .sort();
    if (!files.length) {
        throw new Error(`No file in "${relIn || '.'}" matches "${pattern}".`);
    }

    const relOut = cleanRel(args.outputWorkspace ?? args.inputWorkspace);
    const outDir = insideRoot(root, relOut);
    fs.mkdirSync(outDir, { recursive: true });

    const opts: ConvertOptions = { ...(args.options ?? {}) };
    const pages = args.pages === undefined || args.pages === null ? '' : String(args.pages).trim();
    if (pages) opts.pages = pages;

    const written: FolderConvertedFile[] = [];
    for (const name of files) {
        const source = fs.readFileSync(path.join(inputDir, name));
        const from = path.extname(name).slice(1).toLowerCase();
        const stem = path.basename(name, path.extname(name));
        const result = await convertBuffer(source, from, args.to, opts);

        if (result.multi) {
            // Name each file after the PAGE it holds, not its position.
            let pageNumbers = parsePages(opts.pages);
            if (!pageNumbers || pageNumbers.length !== result.buffers.length) {
                pageNumbers = result.buffers.map((_, i) => i + 1);
            }
            for (let i = 0; i < result.buffers.length; i += 1) {
                const outName = `${stem}-page-${pageNumbers[i]}.${result.to}`;
                fs.writeFileSync(path.join(outDir, outName), result.buffers[i]);
                written.push({
                    file: joinRel(relOut, outName),
                    from: result.from,
                    bytes: result.buffers[i].length,
                    page: pageNumbers[i],
                    route: result.route,
                });
            }
            continue;
        }

        const outName = `${stem}.${result.to}`;
        fs.writeFileSync(path.join(outDir, outName), result.buffers[0]);
        written.push({
            file: joinRel(relOut, outName),
            from: result.from,
            bytes: result.buffers[0].length,
            route: result.route,
        });
    }
    return written;
}
