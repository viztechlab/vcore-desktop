/**
 * What an engine needs from the OPERATING MACHINE, and how to install it.
 *
 * The RULE this encodes: heavy runtimes live on the server, never inside the
 * client bundle. When a conversion is requested on a machine that lacks one, the
 * answer must be actionable - which component, how big, the exact install
 * command and the URL - so the operator can install it there instead of reading
 * "unsupported conversion".
 *
 * The catalog itself lives in `apps/api/src/common/external-runtimes.ts` so the
 * reporting engine can quote the SAME facts; this module only adds the live
 * `detect()` probe and re-exports the hint builder.
 */
import { EXTERNAL_RUNTIMES, installHint as buildInstallHint, type ExternalRuntime } from '../../../../common/external-runtimes';
import { hasBinary, hasChromium, hasGhostscript, hasMagick, hasPackage, libreOfficePath } from './runtime';

export type EngineRequirement = ExternalRuntime & {
    /** False when the runtime is not installed on THIS machine. */
    detect: () => boolean;
};

/**
 * One probe per runtime, resolved lazily (and cached inside `runtime.ts`): the
 * conversion graph is built at import time, but a `spawnSync` per engine while a
 * request is being served would be absurd.
 */
const DETECT: Record<string, () => boolean> = {
    libreoffice: () => !!libreOfficePath(),
    ffmpeg: () => hasBinary('ffmpeg'),
    sevenzip: () => hasBinary('7zip'),
    chromium: () => hasChromium(),
    wawoff2: () => hasPackage('wawoff2'),
    imagemagick: () => hasMagick(),
    ghostscript: () => hasGhostscript(),
};

export const REQUIREMENTS: Record<string, EngineRequirement> = Object.fromEntries(
    Object.entries(EXTERNAL_RUNTIMES).map(([id, runtime]) => [
        id,
        // A runtime without a probe is treated as missing, never as available:
        // claiming a capability we cannot verify is the worse failure.
        { ...runtime, detect: DETECT[id] ?? (() => false) },
    ]),
);

/** Human-readable "install this" block, used by the error and by listFormats. */
export const installHint = buildInstallHint;
