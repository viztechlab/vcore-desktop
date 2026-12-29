/**
 * The conversion registry, assembled.
 *
 * Import order IS the priority for ties (same hop count), so the engines that
 * are fastest or most faithful go first:
 *
 *   text      - markdown/html/plain, in-process, milliseconds
 *   textcodec - utf16/cp1252/... -> utf8, in-process
 *   data      - value tree, in-process (and the reason csv <-> xlsx never
 *               shells out to LibreOffice)
 *   source    - text <-> source files, in-process
 *   image     - sharp, in-process
 *   raster    - bmp/ico/cur/qoi/kra, hand-written codecs
 *   pdf       - pdfjs/pdf-lib/LibreOffice import
 *   pcm       - raw samples <-> wav
 *   office    - LibreOffice, seconds per call
 *   media     - ffmpeg, potentially minutes
 *   comic     - image archive -> pdf/png
 *   ebook     - zip + XML
 *   archive   - 7za
 *   sqlite    - node:sqlite
 *   font      - sfnt <-> woff/woff2
 *   diagram   - mermaid in Chromium (heaviest, reachable only from mermaid)
 */
import { canonicalFormat, coerceOptions, describeGraph, findSelfConverter, missingFor, optionSpecsFor, resolveRoute, sourcesFor, targetsFrom, targetsFromWithout, type ConvertOptions } from './graph';
import type { EngineRequirement } from './requirements';

import './engines/text';
import './engines/textcodec';
import './engines/data';
import './engines/source';
import './engines/image';
import './engines/raster-extra';
import './engines/netpbm';
import './engines/containers';
import './engines/mesh';
import './engines/pdf';
import './engines/pcm';
import './engines/office';
import './engines/media';
import './engines/comic';
import './engines/ebook';
import './engines/archive';
import './engines/sqlite';
import './engines/font';
import './engines/midi';
// Heavy runtimes last: they are the slowest engines AND their formats should not
// win a tie against an in-process implementation (psd prefers ag-psd over
// ImageMagick because raster-extra registers first).
import './engines/imagemagick';
import './engines/ghostscript';
import './engines/diagram';

export type { ConvertOptions } from './graph';
export { canonicalFormat, coerceOptions, describeGraph, engineTable, findSelfConverter, inputFormats, missingFor, optionSpecsFor, outputFormats, requirementsUsed, resolveRoute, sourcesFor, targetsFrom, targetsFromWithout } from './graph';
export { REQUIREMENTS, installHint } from './requirements';

/** Raised when the graph has no route; carries what the source CAN become. */
export class ConversionError extends Error {
    readonly code = 'NO_ROUTE';
    constructor(
        message: string,
        readonly from: string,
        readonly to: string,
        readonly possible: string[],
    ) {
        super(message);
        this.name = 'ConversionError';
    }
}

/**
 * The route exists, but a runtime it needs is not installed on THIS machine.
 *
 * Separate from `ConversionError` on purpose: the answer is not "this pair is
 * unsupported", it is "install LibreOffice here", and it carries the size, the
 * install command and what still works without it.
 */
export class MissingRequirementError extends Error {
    readonly code = 'MISSING_RUNTIME';
    constructor(
        message: string,
        readonly from: string,
        readonly to: string,
        readonly requirements: EngineRequirement[],
        readonly possible: string[],
    ) {
        super(message);
        this.name = 'MissingRequirementError';
    }
}

export interface ConversionResult {
    /** One buffer, or one per page for a multi-output route (pdf -> images). */
    buffers: Buffer[];
    /** Human-readable hops, e.g. ["md->html (text)", "html->pdf (office:writer)"]. */
    route: string[];
    /** Final format id (may differ from the request only by alias). */
    to: string;
    from: string;
    multi: boolean;
}

/**
 * Run a conversion through the graph.
 *
 * Every hop receives the bytes the previous hop produced, so an engine never
 * needs to know how its input was made - the whole point of the registry.
 */
export async function convertBuffer(
    input: Buffer,
    fromRaw: string,
    toRaw: string,
    opts: ConvertOptions = {},
): Promise<ConversionResult> {
    const from = canonicalFormat(fromRaw);
    const to = canonicalFormat(toRaw);
    if (!from) throw new Error('Unknown source format.');
    if (!to) throw new Error('Unknown target format.');
    if (from === to) {
        // Options turn a copy into a real pass (resize, re-encode, recompress).
        const self = Object.keys(opts).length ? findSelfConverter(from) : null;
        if (self) {
            const out = await self.run(input, from, to, coerceOptions(opts, self.options ?? []));
            if (Array.isArray(out)) return { buffers: out, route: [`${from}->${to} (${self.id})`], to, from, multi: true };
            return { buffers: [out], route: [`${from}->${to} (${self.id})`], to, from, multi: false };
        }
        return { buffers: [input], route: [], to, from, multi: false };
    }
    const route = resolveRoute(from, to);
    if (!route) {
        const possible = targetsFrom(from);
        const hint = possible.length
            ? `${from} can become: ${possible.join(', ')}.`
            : `Nothing in this registry reads ${from}.`;
        const sources = sourcesFor(to);
        throw new ConversionError(
            `Unsupported conversion ${from} -> ${to}. ${hint}${sources.length ? ` Formats that can become ${to}: ${sources.join(', ')}.` : ''}`,
            from,
            to,
            possible,
        );
    }

    // Checked before the first hop: a missing binary must not be discovered
    // halfway through a three-engine chain.
    const missing = missingFor(route);
    if (missing.length) {
        const possible = targetsFromWithout(from, missing.map((m) => m.id));
        const detail = missing
            .map((req) => {
                const how = req.install.winget || req.install.npm || req.install.choco || req.install.url;
                return `${req.label} (${req.sizeMb} MB installed) - ${how}`;
            })
            .join(' ; ');
        throw new MissingRequirementError(
            `${from} -> ${to} needs ${missing.map((m) => m.label).join(' + ')}, which is not installed on the machine running this conversion. ` +
            `Install it there: ${detail}.` +
            (possible.length ? ` Without it, ${from} can still become: ${possible.join(', ')}.` : ''),
            from,
            to,
            missing,
            possible,
        );
    }

    // Coerce ONCE against every spec on the route, so each hop sees numbers as
    // numbers even when the caller sent strings.
    const specs = optionSpecsFor(route);
    const normalized = specs.length ? coerceOptions(opts, specs) : opts;

    let buf = input;
    const steps: string[] = [];
    for (const hop of route) {
        const out = await hop.converter.run(buf, hop.from, hop.to, normalized);
        steps.push(`${hop.from}->${hop.to} (${hop.converter.id})`);
        if (Array.isArray(out)) {
            if (!out.length) throw new Error(`${hop.converter.id} produced no output.`);
            return { buffers: out, route: steps, to: hop.to, from, multi: true };
        }
        if (!out || out.length === 0) throw new Error(`${hop.converter.id} produced an empty file.`);
        buf = out;
    }
    return { buffers: [buf], route: steps, to, from, multi: false };
}

/**
 * The advertised matrix, one line per engine.
 *
 * Used verbatim by the tool description, so the model is told what this build
 * can do rather than what the docs claimed.
 */
export function supportedSummary(): string[] {
    return describeGraph();
}
