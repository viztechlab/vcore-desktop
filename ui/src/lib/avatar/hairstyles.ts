/** Native v3 hairstyles: independent back mass and front cap on the closed head. */
import { Pixel } from './pixel';
import type { AvatarPalette } from '../pixel-avatar';
import type { BodyView } from './foundation';

/** Close raster pinholes, but preserve every opening connected to the face. */
function closeHairHoles(p: Pixel): void {
    const outside = new Uint8Array(4096);
    const queue: number[] = [];
    for (let i = 0; i < 4096; i++) {
        const x = i % 64, y = Math.floor(i / 64);
        if (!p.cells[i] && (x === 0 || x === 63 || y === 0 || y === 63)) {
            outside[i] = 1;
            queue.push(i);
        }
    }
    for (let k = 0; k < queue.length; k++) {
        const i = queue[k], x = i % 64, y = Math.floor(i / 64);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const xx = x + dx, yy = y + dy, j = yy * 64 + xx;
            if (xx < 0 || yy < 0 || xx >= 64 || yy >= 64 || outside[j] || p.cells[j]) continue;
            outside[j] = 1;
            queue.push(j);
        }
    }
    for (let i = 0; i < 4096; i++) if (!p.cells[i] && !outside[i]) p.cells[i] = 'hair';
}

/** Mirror a filled half contour around x=31.5 without outlining its internal seam. */
function mirrorHairHalf(layer: Pixel): void {
    for (let y = 0; y < 64; y++) {
        const center = y * 64 + 31;
        if (layer.cells[center] === 'ink' && layer.cells[center - 1]
            && layer.cells[center - 64] && layer.cells[center + 64]) {
            layer.cells[center] = 'hair';
        }
        for (let x = 0; x < 32; x++) layer.cells[y * 64 + 63 - x] = layer.cells[y * 64 + x];
    }
}

export function hairstyleLayers(palette: Record<string, string>, style: AvatarPalette['hairStyle'], view: BodyView, bob: number, left: boolean): { back: Pixel; front: Pixel } {
    const back = new Pixel(palette), front = new Pixel(palette);
    const side = view === 'side';
    const pts = (points: number[][]): number[][] => points.map(([x, y]) => [left ? 63 - x : x, y + bob]);
    const shape = (p: Pixel, points: number[][], color = 'hair'): void => p.shape(pts(points), color);
    const line = (p: Pixel, points: number[][], color = 'hairShade'): void => p.line(pts(points), color);
    if (style === 'bald' || style === 'default') return { back, front };
    if ((style === 'long' || style === 'very_long') && !side && left) {
        return hairstyleLayers(palette, style, view, bob, false);
    }
    if (style === 'medium') {
        // Textured crop: a rounded cap broken up by short, irregular tufts.
        // Keep the three broad fringe locks and the openings above the eyes.
        if (side && left) {
            const right = hairstyleLayers(palette, style, view, bob, false);
            for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
                front.cells[y * 64 + x] = right.front.cells[y * 64 + 63 - x];
            }
            return { back, front };
        }
        // Front and rear are fixed views: the left flag applies to profiles only.
        if (left) return hairstyleLayers(palette, style, view, bob, false);
        // Interior locks follow the crown and cannot overwrite the ink outline.
        const strand = (points: number[][], color = 'hairShade'): void => {
            const layer = new Pixel(palette);
            layer.poly(pts(points), color);
            layer.cells.forEach((cell, i) => {
                if (cell && front.cells[i] && front.cells[i] !== 'ink') front.cells[i] = cell;
            });
        };
        if (side) {
            shape(front, [
                [17, 26], [15, 24], [16, 21], [14, 20], [17, 16], [16, 15],
                [20, 13], [24, 10], [30, 9],
                [29, 7], [27, 5], [30, 5], [33, 7], [34, 9], [39, 11],
                [43, 14], [45, 18], [46, 21], [44, 21], [43, 24], [41, 24],
                [39, 22], [36, 25], [34, 28], [32, 29], [31, 26], [29, 25],
                [27, 26], [27, 30], [25, 32], [21, 33], [19, 32], [18, 29], [16, 29],
            ]);
            strand([[17, 24], [20, 18], [27, 13], [35, 12], [40, 14], [35, 14], [29, 16], [23, 21], [20, 27]]);
            strand([[35, 14], [40, 15], [44, 19], [44, 23], [42, 22], [39, 18]]);
            strand([[20, 15], [25, 11], [31, 10], [33, 11], [27, 12], [23, 15]], 'hairLight');
        } else if (view === 'front') {
            shape(front, [
                [14, 21], [16, 17], [18, 15], [17, 14], [20, 14], [20, 12],
                [24, 10], [27, 9],
                [32, 9], [34, 10], [33, 7], [31, 6], [35, 6], [37, 8],
                [38, 10], [42, 10], [45, 13], [47, 14], [46, 16], [49, 19],
                [51, 21], [50, 23], [49, 24], [50, 26], [48, 28], [48, 30],
                [45, 33], [43, 34], [43, 30], [41, 27],
                [39, 25], [37, 22], [35, 25], [34, 28], [31, 28], [29, 26],
                [28, 22], [26, 24], [24, 27], [22, 29], [22, 34], [19, 32],
                [18, 30], [16, 29], [17, 27], [15, 25], [16, 23], [14, 23],
            ]);
            strand([[20, 30], [17, 25], [19, 21], [24, 16], [28, 15], [26, 17], [22, 21], [20, 26]]);
            strand([[28, 17], [31, 13], [36, 12], [41, 13], [46, 17], [49, 22], [48, 28], [45, 32], [46, 24], [44, 20], [39, 16], [35, 15], [32, 15]]);
            strand([[22, 16], [25, 12], [30, 11], [34, 11], [32, 13], [28, 13], [24, 15]], 'hairLight');
        } else {
            shape(front, [
                [18, 25], [16, 24], [17, 21], [15, 20], [18, 17], [19, 15],
                [18, 14], [21, 13], [24, 11], [26, 10],
                [27, 7], [29, 5], [32, 5], [30, 7], [29, 9], [35, 9],
                [39, 11], [43, 14], [45, 14], [44, 16], [46, 18], [49, 21],
                [47, 22], [48, 25], [45, 27], [42, 31],
                [38, 33], [36, 34], [34, 33], [31, 34], [28, 34], [25, 32],
                [23, 32], [21, 29], [19, 29],
            ]);
            strand([[18, 25], [22, 18], [28, 14], [33, 12], [38, 14], [44, 19],
                [46, 25], [43, 23], [38, 18], [33, 16], [29, 17], [24, 21], [22, 26]]);
            strand([[22, 15], [27, 11], [32, 10], [37, 11], [29, 12], [25, 15]], 'hairLight');
        }
        closeHairHoles(front);
        front.shift(0, -2);
        return { back, front };
    }
    if (style === 'short') {
        if (left) {
            const right = hairstyleLayers(palette, style, view, bob, false);
            if (!side) return right;
            for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
                front.cells[y * 64 + x] = right.front.cells[y * 64 + 63 - x];
            }
            return { back, front };
        }
        if (side) {
            shape(front, [[18, 27], [16, 22], [16, 17], [19, 11], [24, 7], [29, 6], [33, 6], [38, 8], [42, 12], [44, 17], [42, 20], [38, 18], [35, 19], [31, 23], [28, 22], [24, 29], [21, 30]]);
            line(front, [[20, 18], [24, 13], [30, 10], [35, 10], [38, 12]], 'hairLight');
            line(front, [[19, 23], [21, 26], [23, 26]]);
        } else {
            // Author an exact half around x=31.5. Mirror cells so scanline fill
            // and integer outline rounding cannot introduce an offset.
            const crown = [[31, 6], [28, 6], [24, 7], [21, 9], [18, 13], [17, 18]];
            const hem = view === 'back'
                ? [[18, 23], [21, 28], [24, 31], [28, 33], [31, 33]]
                : [[18, 23], [20, 26], [22, 24], [23, 20], [26, 19], [28, 19], [30, 18], [31, 18]];
            shape(front, [...crown, ...hem]);
            line(front, [[21, 16], [24, 12], [28, 10], [30, 10]], 'hairLight');
            line(front, view === 'back'
                ? [[20, 20], [22, 24], [26, 28], [30, 29]]
                : [[19, 20], [20, 23]]);
            if (view === 'front') {
                line(front, [[23, 17], [25, 15], [27, 14]]);
                line(front, [[29, 16], [30, 15]]);
            }
            mirrorHairHalf(front);
        }
        closeHairHoles(front);
        return { back, front };
    }
    if (style === 'undercut') {
        // Disconnected swept top. Clipped sides are sparse stubble on the scalp,
        // not the generic cap with a second hairstyle painted over it.
        const stubble = side
            ? [[20, 19], [23, 22], [26, 20], [21, 26], [24, 29], [28, 26], [25, 32]]
            : view === 'back'
                ? [[23, 22], [27, 24], [31, 22], [35, 24], [39, 22], [25, 28], [29, 30], [34, 28], [38, 30], [28, 33], [35, 33]]
                : [[22, 20], [23, 23], [22, 26], [41, 20], [40, 23], [41, 26]];
        for (const [x, y] of stubble) front.dot(left ? 63 - x : x, y + bob, 'hairShade');
        shape(front, side
            ? [[19, 16], [18, 12], [22, 7], [29, 4], [37, 5], [43, 9], [46, 14], [44, 18], [40, 19], [37, 16], [32, 17], [27, 18], [22, 18]]
            : view === 'back'
                ? [[23, 7], [29, 5], [36, 5], [42, 8], [44, 13], [43, 18], [39, 20], [24, 20], [20, 17], [20, 12]]
                : [[20, 16], [19, 12], [23, 7], [30, 4], [38, 5], [43, 8], [46, 13], [44, 18], [40, 20], [37, 17], [33, 15], [29, 18], [25, 19], [22, 18]]);
        line(front, side ? [[23, 12], [29, 8], [36, 8], [41, 11]]
            : [[24, 12], [29, 8], [36, 8], [40, 10]], 'hairLight');
        closeHairHoles(front);
        return { back, front };
    }
    const short = style === 'buzz';
    const crown = short ? 10 : 4;
    // Complete skull-following cap: all styles share the same attachment anchors,
    // not the same inherited silhouette. Profile cap leaves the eye/nose band open.
    const cap = side
        ? [[17, 30], [14, 24], [14, 17], [17, 10], [23, crown], [34, crown], [41, 7], [46, 13], [47, 18], [44, 22], [41, 21], [38, 17], [35, 22], [33, 27], [30, 29], [29, 33], [23, 35], [20, 32]]
        : [[18, 27], [16, 21], [17, 14], [20, 8], [26, crown], [37, crown], [43, 7], [47, 13], [48, 20], [45, 26], [42, 24], [39, 20], [36, 17], [33, 23], [30, 25], [27, 20], [25, 16], [22, 23], [21, 28]];
    if (style === 'long' || style === 'very_long' || style === 'bob') {
        const bottom = style === 'bob' ? 37 : style === 'long' ? 44 : 52;
        shape(back, side
            ? [[23, 5], [34, 6], [39, 14], [35, 26], [34, bottom - 5], [37, bottom - 2], [31, bottom], [23, bottom - 1], [17, bottom - 5], [13, 28], [13, 19], [16, 10]]
            : [[20, 12], [42, 12], [47, 21], [47, bottom - 3], [43, bottom], [20, bottom], [15, bottom - 4], [15, 22]]);
        line(back, [[19, 24], [18, bottom - 6], [21, bottom - 2]]);
        if (!side) line(back, [[44, 23], [44, bottom - 4]]);
    }
    if (style === 'ponytail' || style === 'twin_tails') {
        const tail = [[18, 20], [13, 23], [11, 30], [13, 40], [17, 43], [19, 36], [18, 29], [22, 24]];
        shape(back, tail);
        line(back, [[16, 25], [14, 31], [16, 38]]);
        if (style === 'twin_tails' && !side) shape(back, tail.map(([x, y]) => [63 - x, y]));
    }
    if (style === 'buns') {
        // Buns overlap the cap, never sit on a detached top pixel.
        shape(back, [[16, 13], [12, 14], [10, 18], [12, 23], [17, 25], [21, 22], [21, 17]]);
        if (!side) shape(back, [[47, 13], [51, 14], [53, 18], [51, 23], [46, 25], [42, 22], [42, 17]]);
    }
    if (style === 'mohawk') {
        shape(front, side
            ? [[19, 17], [20, 10], [25, 5], [34, 5], [39, 10], [39, 16], [34, 15], [29, 12], [24, 15]]
            : [[28, 17], [28, 10], [30, 5], [34, 5], [36, 10], [36, 17], [33, 19]]);
        line(front, side ? [[24, 10], [29, 8], [34, 10]] : [[31, 8], [31, 18]], 'hairLight');
        if (view === 'back') shape(front, [[29, 17], [35, 17], [35, 29], [32, 33], [29, 29]]);
        closeHairHoles(front);
        return { back, front };
    }
    if (style === 'afro') {
        shape(front, side
            ? [[17, 29], [12, 24], [11, 17], [14, 10], [21, 5], [30, 3], [39, 5], [45, 10], [47, 16], [44, 20], [39, 20], [35, 23], [31, 29], [24, 31]]
            : [[16, 26], [12, 22], [13, 16], [16, 10], [22, 6], [28, 4], [37, 4], [44, 7], [49, 12], [51, 19], [49, 25], [44, 27], [41, 23], [37, 21], [32, 24], [26, 21], [22, 24]]);
        line(front, [[19, 13], [24, 9], [30, 8]], 'hairLight');
        line(front, [[44, 13], [47, 19], [45, 23]]);
        if (view === 'back') {
            front.cells.fill(null);
            shape(front, [[24, 4], [38, 4], [46, 8], [51, 17], [49, 27], [43, 34], [34, 37], [24, 35], [17, 30], [12, 22], [13, 13], [18, 7]]);
            line(front, [[22, 30], [28, 33], [37, 33], [43, 29]]);
        }
        closeHairHoles(front);
        return { back, front };
    }
    if (short) {
        shape(front, side
            ? [[17, 22], [16, 17], [19, 12], [23, 10], [34, 10], [39, 13], [41, 17], [38, 18], [33, 16], [26, 17], [21, 21]]
            : [[20, 21], [18, 17], [21, 12], [26, 10], [37, 10], [42, 13], [44, 18], [42, 21], [38, 18], [26, 18], [23, 20]]);
    } else {
        shape(front, cap);
        // Cut the face opening once, then author the fringe for each style.
        // The former generic diagonal wedge hid almost the entire forehead and
        // made short, medium, tied and bob profiles indistinguishable.
        const fringe = side
            ? style === 'bob'
                ? [[27, 11], [37, 11], [43, 16], [44, 21], [41, 23], [39, 20], [37, 18], [36, 24], [34, 28], [31, 29], [31, 22], [28, 24]]
                : style === 'ponytail' || style === 'buns'
                    ? [[25, 12], [35, 10], [42, 14], [44, 19], [42, 21], [39, 18], [36, 16], [33, 21], [30, 24], [29, 22], [31, 16]]
                    : style === 'twin_tails'
                        ? [[26, 12], [36, 11], [43, 16], [44, 21], [41, 21], [38, 18], [37, 23], [34, 24], [34, 19], [31, 25], [28, 26], [29, 18]]
                        : [[26, 11], [36, 10], [43, 15], [45, 20], [42, 22], [39, 18], [37, 16], [36, 23], [33, 28], [30, 30], [30, 24], [28, 26], [29, 18]]
            : style === 'bob'
                ? [[22, 14], [28, 10], [37, 12], [43, 18], [43, 24], [39, 22], [35, 17], [34, 23], [31, 23], [28, 19], [26, 14], [24, 21], [21, 26]]
                : style === 'ponytail' || style === 'buns'
                    ? [[22, 14], [29, 10], [38, 12], [44, 18], [43, 23], [39, 21], [35, 16], [33, 18], [29, 23], [27, 24], [28, 17], [24, 21], [21, 24]]
                    : style === 'twin_tails'
                        ? [[21, 15], [27, 10], [37, 10], [44, 16], [44, 23], [40, 21], [38, 17], [36, 23], [33, 23], [32, 18], [29, 25], [27, 22], [25, 17], [22, 24]]
                        : [[22, 14], [28, 10], [37, 11], [44, 17], [43, 24], [39, 22], [35, 16], [34, 23], [32, 25], [29, 21], [26, 15], [24, 22], [21, 27]];
        // Rasterize crown and fringe as ONE closed silhouette. Cutting a fixed
        // rectangle out of the cap and patching it with a separate fringe leaves
        // skin/transparent slits where the two polygons do not overlap.
        front.cells.fill(null);
        const outer = side
            ? [[17, 30], [14, 24], [14, 17], [17, 10], [23, crown], [34, crown], [41, 7], [46, 13], [47, 18]]
            : [[18, 27], [16, 21], [17, 14], [20, 8], [26, crown], [37, crown], [43, 7], [47, 13], [48, 20]];
        const edge = fringe.slice(4);
        shape(front, [...outer, ...edge, ...(side ? [[29, 33], [23, 35], [20, 32]] : [[21, 28]])]);
    }
    if (short) {
        // Close-cropped band with a low hairline rather than a flat floating slab.
        line(front, side ? [[19, 18], [22, 13], [32, 12], [38, 16]] : [[21, 16], [26, 12], [37, 12], [42, 16]], 'hairLight');
    } else {
        line(front, side ? [[22, 10], [28, 7], [35, 8], [40, 11]] : [[25, 10], [30, 7], [37, 9]], 'hairLight');
        line(front, side ? [[18, 16], [18, 23], [22, 29]] : [[20, 16], [20, 22], [21, 25]]);
    }
    if (view === 'back') {
        // One closed rear contour, not a front fringe plus a second outlined cap.
        // Reusing both shapes produces a horizontal helmet seam across the head.
        front.cells.fill(null);
        const nape = short ? 31 : style === 'bob' ? 38 : 35;
        shape(front, [[25, crown], [38, crown], [43, crown + 4], [46, 17], [45, 26], [41, nape - 2], [35, nape], [26, nape - 1], [20, nape - 5], [18, 23], [18, 16], [21, crown + 4]]);
        // Fuse a long rear mass into the crown without outlining an oval cap
        // inside it. Only the outside silhouette receives ink.
        front.cells.forEach((c, i) => {
            if (c === 'ink' && back.cells[i]) front.cells[i] = 'hair';
        });
        line(front, [[23, 18], [22, 25], [26, nape - 3]]);
        line(front, [[40, 16], [42, 23], [39, nape - 4]]);
        line(front, [[25, crown + 4], [31, crown + 2], [37, crown + 4]], 'hairLight');
    }
    if ((style === 'long' || style === 'very_long') && !side) {
        // Keep the original long silhouette and V fringe. Correct only its
        // bilateral balance, using the authored left half as the reference.
        // Raster mirroring preserves the old length, locks and contour steps.
        for (const layer of [front, back]) {
            for (let y = 0; y < 64; y++) for (let x = 0; x < 32; x++) {
                layer.cells[y * 64 + 63 - x] = layer.cells[y * 64 + x];
            }
        }
    }
    closeHairHoles(front);
    closeHairHoles(back);
    return { back, front };
}
