/**
 * Generate the vcore-workspace UI brand assets from the VCORE logo.
 *
 * Source: apps/web/public/icon-512.png (the VC mark used by the web app).
 * Output: apps/desktop/remote-workspace/ui/icon.png  (256x256, in-app + tray)
 *         apps/desktop/remote-workspace/ui/icon.ico  (multi-size, EXE + taskbar)
 *
 * The 1x1 blue dot that shipped before carried no brand at all, so the tray
 * icon, the taskbar icon, the window icon and the splash screen were all a
 * plain blue circle. Running this script is what makes them the real logo.
 *
 * REMOTE-WORKSPACE BLUE BACKGROUND: the raw VC mark is white on near-black
 * (#14171e) - the exact same asset VCORE Cowork Desktop (Rust) ships, so in
 * the taskbar and the tray the two apps were indistinguishable. The remote
 * workspace icon therefore keeps the monogram but repaints the background to
 * the VCORE brand blue (the diagonal gradient of design/assets/brand:
 * #367bfa -> #1b61f0). Do not "fix" this back to the dark mark.
 *
 * Usage:  node apps/desktop/remote-workspace/scripts/make-icons.js
 *
 * `sharp` downscales the source; `pngjs` decodes the result so the ICO can be
 * assembled by hand (the ICO container is 22 bytes of header + one PNG per
 * size - no encoder library needed, Windows Vista+ reads PNG-in-ICO).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { PNG } = require('pngjs');

const APP_DIR = path.join(__dirname, '..');
const REPO_ROOT = path.join(APP_DIR, '..', '..', '..');
const UI_DIR = path.join(APP_DIR, 'ui');

// Prefer the web app's VC mark; the Rust desktop repo bundles a copy of this
// builder without the web app, so also look for its brand asset; fall back to
// the existing UI icon so the script still runs if both are moved.
const CANDIDATES = [
    path.join(REPO_ROOT, 'apps', 'web', 'public', 'icon-512.png'),
    // VCORE Cowork Desktop bundles a copy of this builder under
    // resources/remote-workspace-builder; its repo root holds the same mark.
    path.join(REPO_ROOT, '..', '..', 'ui', 'public', 'assets', 'brand', 'icon-512.png'),
    path.join(UI_DIR, 'icon.png'),
];

const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const PNG_SIZE = 256;

// Remote-workspace background: brand blue gradient (top-left -> bottom-right).
const BLUE_TOP = [0x36, 0x7b, 0xfa];
const BLUE_BOTTOM = [0x1b, 0x61, 0xf0];
const MARK_WHITE = [0xff, 0xff, 0xff];

/**
 * Repaint the dark VC mark's background to the brand blue gradient.
 *
 * Every pixel of the source sits between the background colour and white (the
 * mark and its anti-aliasing), so the whiteness `t` is the projection of the
 * pixel onto the background->white axis, and the new colour is the same blend
 * against blue instead. Alpha (rounded-square corners) is kept untouched.
 * A source that already has the blue background is returned as-is, which makes
 * a re-run idempotent when the fallback source is the generated icon itself.
 */
async function paintRemoteBackground(buffer) {
    const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const { width, height, channels } = info;
    const bgAt = (x, y) => {
        const o = (y * width + x) * channels;
        return [data[o], data[o + 1], data[o + 2]];
    };
    const bg = bgAt(width >> 1, Math.max(1, Math.round(height * 0.02)));
    if (bg[2] > 180 && bg[2] - bg[0] > 90) return buffer; // already blue

    const axis = [MARK_WHITE[0] - bg[0], MARK_WHITE[1] - bg[1], MARK_WHITE[2] - bg[2]];
    const len2 = axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2];
    const out = Buffer.from(data);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const o = (y * width + x) * channels;
            const r = data[o], g = data[o + 1], b = data[o + 2];
            let t = ((r - bg[0]) * axis[0] + (g - bg[1]) * axis[1] + (b - bg[2]) * axis[2]) / len2;
            t = Math.max(0, Math.min(1, t));
            const f = (x + y) / (2 * (width - 1));
            for (let c = 0; c < 3; c++) {
                const blue = BLUE_TOP[c] + (BLUE_BOTTOM[c] - BLUE_TOP[c]) * f;
                out[o + c] = Math.round(blue + (MARK_WHITE[c] - blue) * t);
            }
        }
    }
    return sharp(out, { raw: { width, height, channels } }).png().toBuffer();
}

function findSource() {
    for (const p of CANDIDATES) {
        if (fs.existsSync(p)) return p;
    }
    throw new Error('No source logo found. Looked at:\n  ' + CANDIDATES.join('\n  '));
}

/**
 * Build an ICO from a list of { size, png: Buffer } entries.
 *
 * Layout: ICONDIR (6 bytes) then ICONDIRENTRY (16 bytes) per image, followed
 * by the image payloads. A PNG entry stores its full file, so the byte count
 * in the directory entry is the PNG length. Width/height are 1 byte each and
 * 0 means 256 - the one place ICO is not self-describing.
 */
function buildIco(entries) {
    const header = Buffer.alloc(6);
    header.writeUInt16LE(0, 0);               // reserved
    header.writeUInt16LE(1, 2);               // type: 1 = icon
    header.writeUInt16LE(entries.length, 4);  // image count

    const dir = Buffer.alloc(16 * entries.length);
    let offset = header.length + dir.length;

    entries.forEach((entry, i) => {
        const o = i * 16;
        dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, o + 0);      // width
        dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, o + 1);      // height
        dir.writeUInt8(0, o + 2);                                        // palette count
        dir.writeUInt8(0, o + 3);                                        // reserved
        dir.writeUInt16LE(1, o + 4);                                     // colour planes
        dir.writeUInt16LE(32, o + 6);                                    // bits per pixel
        dir.writeUInt32LE(entry.png.length, o + 8);                      // payload size
        dir.writeUInt32LE(offset, o + 12);                               // payload offset
        offset += entry.png.length;
    });

    return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

(async () => {
    const src = findSource();
    console.log('source: ' + src);

    const pngPath = path.join(UI_DIR, 'icon.png');
    const icoPath = path.join(UI_DIR, 'icon.ico');

    // Distinct remote-workspace mark: VC monogram on brand blue.
    const logo = await paintRemoteBackground(await fs.promises.readFile(src));

    // Window / tray / web UI icon.
    await sharp(logo).resize(PNG_SIZE, PNG_SIZE, { fit: 'contain' }).png().toFile(pngPath);
    console.log('wrote ' + pngPath + ' (' + PNG_SIZE + 'x' + PNG_SIZE + ')');

    // EXE / taskbar icon: one PNG per size, packed into an ICO.
    const entries = [];
    for (const size of ICO_SIZES) {
        const buf = await sharp(logo).resize(size, size, { fit: 'contain' }).png().toBuffer();
        // Decode once so a corrupt resize fails here, not inside Windows.
        PNG.sync.read(buf);
        entries.push({ size, png: buf });
    }
    fs.writeFileSync(icoPath, buildIco(entries));
    console.log('wrote ' + icoPath + ' (' + ICO_SIZES.join(', ') + ')');
})().catch((e) => {
    console.error('FAILED: ' + e.message);
    process.exit(1);
});
