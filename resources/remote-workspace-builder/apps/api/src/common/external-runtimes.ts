/**
 * External runtimes: the things an engine needs from the OPERATING MACHINE that
 * are NOT an npm package.
 *
 * One catalog, no imports, so both sides of the app read the same facts:
 *
 *   - cowork-tools/conversion/requirements.ts adds a live `detect()` probe and
 *     hands it to the conversion graph (pre-flight + MISSING_RUNTIME).
 *   - reporting/engine/libreoffice-converter.ts uses the same entry when it has
 *     to say "LibreOffice is not installed", so a report export and a file
 *     conversion never disagree about the size or the install command.
 *
 * Sizes are the INSTALLED footprint (not the download), because that is the
 * number that decides whether a machine can take it. Two are measured on the dev
 * server (LibreOffice, ffmpeg); the rest are the vendor's published size.
 */

export type RuntimeKind = 'binary' | 'package';

export interface InstallHint {
    /** Ready to paste on Windows. */
    winget?: string;
    choco?: string;
    npm?: string;
    /** Official download page, always present. */
    url: string;
}

export interface ExternalRuntime {
    id: string;
    label: string;
    kind: RuntimeKind;
    /** Installed size, MB. */
    sizeMb: number;
    /** What stops working without it. */
    unlocks: string;
    install: InstallHint;
}

export const EXTERNAL_RUNTIMES: Record<string, ExternalRuntime> = {
    libreoffice: {
        id: 'libreoffice',
        label: 'LibreOffice',
        kind: 'binary',
        sizeMb: 691, // measured
        unlocks: 'office documents (docx/doc/odt/rtf/txt/html, xlsx/xls/ods, pptx/ppt/odp) and pdf -> docx/pptx',
        install: {
            winget: 'winget install --id TheDocumentFoundation.LibreOffice -e',
            choco: 'choco install libreoffice-fresh -y',
            url: 'https://www.libreoffice.org/download/',
        },
    },
    ffmpeg: {
        id: 'ffmpeg',
        label: 'FFmpeg',
        kind: 'binary',
        sizeMb: 61, // measured (the static exe this repo ships)
        unlocks: 'audio and video (mp3/wav/ogg/flac/m4a, mp4/webm/mkv/mov/avi, video -> gif)',
        install: {
            winget: 'winget install --id Gyan.FFmpeg -e',
            npm: 'npm install -w apps/api @ffmpeg-installer/ffmpeg',
            url: 'https://ffmpeg.org/download.html',
        },
    },
    sevenzip: {
        id: 'sevenzip',
        label: '7-Zip',
        kind: 'binary',
        sizeMb: 3,
        unlocks: 'archives (zip/7z/tar/rar/lzh/cbz/cbt/cb7) and comic archives',
        install: {
            winget: 'winget install --id 7zip.7zip -e',
            npm: 'npm install -w apps/api 7zip-bin-win',
            url: 'https://www.7-zip.org/download.html',
        },
    },
    chromium: {
        id: 'chromium',
        label: 'Chromium (Playwright)',
        kind: 'binary',
        sizeMb: 150,
        unlocks: 'mermaid diagrams (svg/png) and motion renders',
        install: {
            npm: 'npx playwright install chromium',
            url: 'https://playwright.dev/docs/browsers',
        },
    },
    wawoff2: {
        id: 'wawoff2',
        label: 'wawoff2',
        kind: 'package',
        sizeMb: 1,
        unlocks: 'woff2 fonts (woff2 -> ttf/woff, ttf/woff -> woff2)',
        install: {
            npm: 'npm install -w apps/api wawoff2',
            url: 'https://www.npmjs.com/package/wawoff2',
        },
    },
    imagemagick: {
        id: 'imagemagick',
        label: 'ImageMagick',
        kind: 'binary',
        sizeMb: 45,
        unlocks: 'xcf/jxr/jbig2 input, and jxl/jp2/psd output',
        install: {
            winget: 'winget install --id ImageMagick.ImageMagick -e',
            choco: 'choco install imagemagick -y',
            url: 'https://imagemagick.org/script/download.php',
        },
    },
    ghostscript: {
        id: 'ghostscript',
        label: 'Ghostscript',
        kind: 'binary',
        sizeMb: 110,
        unlocks: 'PostScript and EPS (read, and write from pdf)',
        install: {
            winget: 'winget install --id ArtifexSoftware.GhostScript -e',
            choco: 'choco install ghostscript -y',
            url: 'https://ghostscript.com/releases/gsdnld.html',
        },
    },
};

/**
 * Human-readable "install this" block: label, size, every command, URL.
 *
 * One shape everywhere, so a model reading an error does not have to guess which
 * of seven different phrasings means "apt-get install this".
 */
export function installHint(runtime: ExternalRuntime): string {
    const parts: string[] = [];
    if (runtime.install.winget) parts.push(runtime.install.winget);
    else if (runtime.install.choco) parts.push(runtime.install.choco);
    if (runtime.install.npm) parts.push(runtime.install.npm);
    parts.push(runtime.install.url);
    return `${runtime.label} (${runtime.sizeMb} MB installed): ${parts.join('  |  ')}`;
}
