/**
 * The conversion graph.
 *
 * `file_conversion` used to be a hand-written if-chain, so every new format was
 * another branch and the advertised list drifted from what actually worked. It
 * is the same lesson as p2r3/convert's handler graph: describe what each ENGINE
 * can do (from[] -> to[]), then find the route at runtime.
 *
 * A route is a shortest path over those edges, so a pair that neither engine
 * handles directly still works when a hub exists:
 *
 *   md -> docx        = md -> html -> pdf -> docx
 *   epub -> pdf       = epub -> html -> pdf
 *   svg -> pdf        = svg -> png -> pdf
 *   csv -> pdf        = csv -> xlsx -> pdf
 *
 * Conventions:
 *   - Format ids are lowercase extensions, ALIASED first (`jpeg` -> `jpg`,
 *     `htm` -> `html`, `markdown` -> `md`, `mmd` -> `mermaid`).
 *   - A `multi` converter may return one buffer PER PAGE (PDF rasterizing), so
 *     it can only ever be the LAST hop - a route never continues past it.
 *   - Resolution prefers the fewest hops, then registration order, so a real
 *     direct edge always beats a hub.
 */
import type { CoworkTool } from '../tool-registry';
import type { EngineRequirement } from './requirements';

/**
 * Per-format options, in ONE bag.
 *
 * Engines do not get their own argument object: every engine reads what it
 * understands and ignores the rest, which is what lets a route carry options
 * across hops (a `quality` given for png -> jpg still applies when the route is
 * pdf -> png -> jpg). `engineTable()` advertises which keys each engine honours,
 * so the model can discover them instead of guessing.
 */
export interface ConvertOptions {
    /** 1-100 for the lossy image and audio targets. */
    quality?: number;
    /** Raster zoom for pdf -> image, 1-4 (2 = ~144 DPI). */
    scale?: number;
    /** Target DPI for pdf -> image (overrides scale when set). */
    dpi?: number;
    /** PDF page spec, e.g. "1-3,5" (1-based). */
    pages?: string;
    /** Resize the output image (aspect kept when only one side is given). */
    width?: number;
    height?: number;
    /** Image background for alpha-flattening targets (jpg/bmp), hex or name. */
    background?: string;
    /** LibreOffice/xlsx sheet name when a workbook has several. */
    sheet?: string;
    /** Delimiter for csv/tsv output (default: , for csv, tab for tsv). */
    delimiter?: string;
    /** Text encoding id for txt-like sources/targets (utf16le, cp1252, ...). */
    encoding?: string;
    /** Frames per second for video -> gif / animated output. */
    fps?: number;
    /** Video/audio bitrate, e.g. "160k" or "2M". */
    bitrate?: string;
    /** Audio sample rate in Hz (PCM wrapping, audio re-encode). */
    sampleRate?: number;
    /** Audio channel count (PCM wrapping). */
    channels?: number;
    /** Start offset in seconds (media trim). */
    start?: number;
    /** Duration in seconds (media trim, gif length). */
    duration?: number;
    /** Loop count for animated targets (0 = forever). */
    loop?: number;
    /** Archive password (read and write when 7za supports it). */
    password?: string;
    /** Archive/zip compression level 0-9. */
    level?: number;
    /** EPUB metadata. */
    title?: string;
    author?: string;
    language?: string;
    /** Allow engines to read extras without a type change. */
    [key: string]: unknown;
}

/**
 * A converter that can process a format INTO ITSELF.
 *
 * Same-format requests normally short-circuit to a copy, but "resize this png"
 * or "re-encode this jpg at quality 40" are real asks: when options are given
 * and an engine declares the format on both sides, the engine runs instead.
 */
export function findSelfConverter(format: string): Converter | null {
    const fmt = canonicalFormat(format);
    return CONVERTERS.find((c) => c.from.includes(fmt) && c.to.includes(fmt)) ?? null;
}

/** One option an engine actually understands, for `listFormats` and docs. */
export interface OptionSpec {
    key: string;
    type: 'number' | 'string' | 'boolean';
    description: string;
    default?: number | string | boolean;
    min?: number;
    max?: number;
}

export interface Converter {
    /** Stable id, also used in the `route` the tool reports back. */
    id: string;
    /** Formats accepted as input. */
    from: readonly string[];
    /** Formats produced. */
    to: readonly string[];
    /** May return several buffers (one per page). Terminal hop only. */
    multi?: boolean;
    /** Options this engine honours (advertised, never required). */
    options?: readonly OptionSpec[];
    /**
     * Runtimes this engine needs on the executing machine. Missing ones are
     * reported (with install instructions) instead of making the format vanish.
     */
    requires?: readonly EngineRequirement[];
    run: (input: Buffer, from: string, to: string, opts: ConvertOptions) => Promise<Buffer | Buffer[]>;
}

export interface Hop {
    from: string;
    to: string;
    converter: Converter;
}

/** Extension aliases, all mapped to one canonical id. */
const ALIASES: Record<string, string> = {
    jpeg: 'jpg',
    jpe: 'jpg',
    jfif: 'jpg',
    htm: 'html',
    xhtml: 'html',
    text: 'txt',
    markdown: 'md',
    mdown: 'md',
    mmd: 'mermaid',
    yml: 'yaml',
    tif: 'tiff',
    opus: 'opus',
    midi: 'mid',
    // p2r3's registry calls MPEG-TS "mpegts"; we register the real extension.
    mpegts: 'ts',
    // Animated webp is the same container; the first frame converts fine and
    // pretending it is a separate format only produced "unsupported" answers.
    webp_anim: 'webp',
    // p2r3 exposes plain UTF-8 as `utf8`; ours is the BOM-less variant, which is
    // what "save this as utf8" means. Without this alias utf16le -> utf8 died.
    utf8: 'utf8nb',
};

/** How far a route may chain. md -> docx already needs 3. */
const MAX_HOPS = 4;

const CONVERTERS: Converter[] = [];

export function canonicalFormat(raw: string | undefined): string {
    const v = String(raw ?? '').trim().toLowerCase().replace(/^\./, '');
    return ALIASES[v] ?? v;
}

/**
 * Register a converter's edges.
 *
 * Order matters only for ties: a 1-hop edge registered earlier wins, which is
 * how the data engine keeps csv <-> xlsx away from LibreOffice.
 */
export function registerConverter(converter: Converter): void {
    if (!converter.from.length || !converter.to.length) {
        throw new Error(`Converter ${converter.id} has an empty from/to set.`);
    }
    CONVERTERS.push(converter);
}

export function registeredConverters(): readonly Converter[] {
    return CONVERTERS;
}

/** Formats this graph is willing to READ (not necessarily convert). */
export function inputFormats(): string[] {
    const out = new Set<string>();
    for (const c of CONVERTERS) for (const f of c.from) out.add(f);
    return [...out].sort();
}

/** Formats this graph can PRODUCE at all. */
export function outputFormats(): string[] {
    const out = new Set<string>();
    for (const c of CONVERTERS) for (const f of c.to) out.add(f);
    return [...out].sort();
}

/**
 * Shortest route from one format to another, or null when there is none.
 *
 * Breadth-first on purpose: hops cost real time (LibreOffice takes seconds), so
 * `pdf -> png` must never route through `pdf -> txt -> html -> png`.
 */
export function resolveRoute(fromRaw: string, toRaw: string): Hop[] | null {
    const from = canonicalFormat(fromRaw);
    const to = canonicalFormat(toRaw);
    if (!from || !to) return null;
    if (from === to) return [];

    const queue: Array<{ fmt: string; route: Hop[] }> = [{ fmt: from, route: [] }];
    const seen = new Set<string>([from]);
    while (queue.length) {
        const node = queue.shift() as { fmt: string; route: Hop[] };
        for (const converter of CONVERTERS) {
            if (!converter.from.includes(node.fmt)) continue;
            for (const target of converter.to) {
                if (target === node.fmt) continue;
                const route = [...node.route, { from: node.fmt, to: target, converter }];
                // A page-producing converter ends the route, so it is checked
                // BEFORE the hop budget and never enqueued.
                if (target === to) return route;
                if (route.length >= MAX_HOPS || converter.multi) continue;
                if (seen.has(target)) continue;
                seen.add(target);
                queue.push({ fmt: target, route });
            }
        }
    }
    return null;
}

/**
 * Every format reachable from `from`.
 *
 * This is what makes a bad request useful: when a pair has no route the tool
 * answers with what that SOURCE can become, instead of a generic "unsupported".
 */
export function targetsFrom(fromRaw: string, maxHops = 3): string[] {
    const from = canonicalFormat(fromRaw);
    if (!from) return [];
    const out = new Set<string>();
    const queue: Array<{ fmt: string; hops: number }> = [{ fmt: from, hops: 0 }];
    const seen = new Set<string>([from]);
    while (queue.length) {
        const node = queue.shift() as { fmt: string; hops: number };
        if (node.hops >= maxHops) continue;
        for (const converter of CONVERTERS) {
            if (!converter.from.includes(node.fmt)) continue;
            for (const target of converter.to) {
                if (target === node.fmt || seen.has(target)) continue;
                seen.add(target);
                out.add(target);
                if (converter.multi) continue;
                queue.push({ fmt: target, hops: node.hops + 1 });
            }
        }
    }
    return [...out].sort();
}

/** Which formats can become `to` (used for a "did you mean" hint). */
export function sourcesFor(toRaw: string): string[] {
    const to = canonicalFormat(toRaw);
    const out = new Set<string>();
    for (const f of inputFormats()) {
        if (f === to) continue;
        if (resolveRoute(f, to)) out.add(f);
    }
    return [...out].sort();
}

/**
 * The capability table, generated from the registered converters.
 *
 * The tool's description and its error text both read this, so the advertised
 * matrix can never disagree with what the code does.
 */
export function describeGraph(): string[] {
    return CONVERTERS.map((c) => `${c.id}: ${c.from.join('/')} -> ${c.to.join('/')}`);
}

/** The capability table WITH the options each engine honours. */
export interface EngineInfo {
    id: string;
    from: readonly string[];
    to: readonly string[];
    options: readonly OptionSpec[];
    /** False when a required runtime is not installed on this machine. */
    available: boolean;
    missing: readonly EngineRequirement[];
}

export function engineTable(): EngineInfo[] {
    return CONVERTERS.map((c) => {
        const missing = (c.requires ?? []).filter((req) => !req.detect());
        return { id: c.id, from: c.from, to: c.to, options: c.options ?? [], available: missing.length === 0, missing };
    });
}

/**
 * Runtimes a route needs that are NOT installed here.
 *
 * Checked BEFORE any engine runs, so the caller gets one clear "install this"
 * answer instead of a failure from the third hop after two slow steps.
 */
export function missingFor(route: Hop[]): EngineRequirement[] {
    const out = new Map<string, EngineRequirement>();
    for (const hop of route) {
        for (const req of hop.converter.requires ?? []) {
            if (out.has(req.id)) continue;
            if (!req.detect()) out.set(req.id, req);
        }
    }
    return [...out.values()];
}

/** Every requirement the registry references (for listFormats / docs). */
export function requirementsUsed(): EngineRequirement[] {
    const out = new Map<string, EngineRequirement>();
    for (const c of CONVERTERS) for (const req of c.requires ?? []) out.set(req.id, req);
    return [...out.values()];
}

/**
 * Formats reachable from `from` WITHOUT the given runtimes.
 *
 * This is what makes a missing-binary failure useful: "xlsx -> pdf needs
 * LibreOffice; without it xlsx can still become csv, json, yaml, ...".
 */
export function targetsFromWithout(fromRaw: string, requirementIds: readonly string[], maxHops = 3): string[] {
    const from = canonicalFormat(fromRaw);
    if (!from) return [];
    const skip = new Set(requirementIds);
    const usable = CONVERTERS.filter((c) => !(c.requires ?? []).some((req) => skip.has(req.id)));
    const out = new Set<string>();
    const queue: Array<{ fmt: string; hops: number }> = [{ fmt: from, hops: 0 }];
    const seen = new Set<string>([from]);
    while (queue.length) {
        const node = queue.shift() as { fmt: string; hops: number };
        if (node.hops >= maxHops) continue;
        for (const converter of usable) {
            if (!converter.from.includes(node.fmt)) continue;
            for (const target of converter.to) {
                if (target === node.fmt || seen.has(target)) continue;
                seen.add(target);
                out.add(target);
                if (converter.multi) continue;
                queue.push({ fmt: target, hops: node.hops + 1 });
            }
        }
    }
    return [...out].sort();
}

/**
 * The options that actually mean something for a given route.
 *
 * Used by `listFormats` so a caller sees "pdf -> png accepts pages/scale/dpi",
 * rather than the union of everything every engine ever takes.
 */
export function optionSpecsFor(route: Hop[]): OptionSpec[] {
    const seen = new Map<string, OptionSpec>();
    for (const hop of route) {
        for (const spec of hop.converter.options ?? []) {
            if (!seen.has(spec.key)) seen.set(spec.key, spec);
        }
    }
    return [...seen.values()];
}

/**
 * Coerce the incoming bag to the declared types.
 *
 * Numbers arrive as strings from JSON tooling often enough that an engine
 * reading `opts.quality` as a string and calling `.toFixed()` is a real crash;
 * unknown keys are passed through untouched so a future engine can use them
 * without touching this function.
 */
export function coerceOptions(raw: ConvertOptions | undefined, specs: readonly OptionSpec[]): ConvertOptions {
    const out: ConvertOptions = { ...(raw ?? {}) };
    for (const spec of specs) {
        const value = out[spec.key];
        if (value === undefined || value === null || value === '') continue;
        if (spec.type === 'number') {
            const n = Number(value);
            if (!Number.isFinite(n)) throw new Error(`Option "${spec.key}" must be a number (got "${String(value)}").`);
            const min = spec.min === undefined ? -Infinity : spec.min;
            const max = spec.max === undefined ? Infinity : spec.max;
            out[spec.key] = Math.min(max, Math.max(min, n));
        } else if (spec.type === 'boolean') {
            out[spec.key] = value === true || value === 'true' || value === 1 || value === '1';
        } else {
            out[spec.key] = String(value);
        }
    }
    return out;
}

/**
 * Guard every converter uses: a defensive copy with a readable failure.
 *
 * Kept here so an engine never silently returns an empty file, which would look
 * like a successful conversion to the model and to the user.
 */
export function assertBytes(buf: Buffer | Buffer[], what: string): Buffer | Buffer[] {
    if (Array.isArray(buf)) {
        if (!buf.length) throw new Error(`${what} produced no output.`);
        return buf;
    }
    if (!buf || buf.length === 0) throw new Error(`${what} produced an empty file.`);
    return buf;
}

/** Tool-facing helper interface, so engines do not import the tool module. */
export type { CoworkTool };
