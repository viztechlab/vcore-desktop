/**
 * Human base sprite (front-facing, neutral).
 *
 * The default path preserves the approved prototype contour-64.cjs geometry.
 * Parts v1 opts into a centered canonical body before hair, motion and poses.
 */

import { N, Pixel, type SemPalette } from './pixel';
import { HUMAN_BASE } from './palette';
import { headBase } from './foundation';

/** Shared human eyes: identical for male and female apart from the cheek blush. */
function humanEyes(p: Pixel): void {
    for (const x of [23, 35]) {
        p.line([[x, 26], [x, 25], [x + 5, 25], [x + 5, 26]], 'ink');
        p.rect(x + 2, 26, 3, 5, 'eye');
        p.dot(x + 3, 26, 'eyeHighlight');
    }
}

export function human(female: boolean, overrides: SemPalette = {}, symmetricBody = false): Pixel {
    const p = new Pixel({ ...HUMAN_BASE, ...(female ? { hair: '#49383d', accent: '#008b8b' } : {}), ...overrides });
    // Back hair, then independent lower-body parts.
    const backHair = (): Pixel => {
        const hair = new Pixel(p.palette);
        hair.shape([[25, 2], [37, 2], [44, 5], [49, 11], [51, 21], [51, 34], [49, 38], [44, 40], [20, 40], [15, 37], [13, 33], [14, 19], [16, 10], [20, 5]], 'hair');
        return hair;
    };
    if (female && !symmetricBody) p.cells = backHair().cells;
    if (female) {
        p.shape([[27, 51], [31, 51], [31, 61], [28, 61]], 'skin');
        p.shape([[32, 51], [37, 51], [35, 61], [32, 61]], 'skin');
        p.shape([[27, 60], [31, 60], [31, 62], [27, 62]], 'shoe');
        p.shape([[32, 60], [36, 60], [36, 62], [32, 62]], 'shoe');
        p.shape([[26, 44], [37, 44], [39, 48], [37, 53], [26, 53], [24, 48]], 'pants');
    } else {
        p.shape([[26, 49], [38, 49], [38, 57], [36, 60], [32, 60], [32, 54], [31, 54], [31, 60], [26, 60]], 'pants');
        p.line([[32, 54], [32, 60]], 'ink');
        p.shape([[26, 59], [31, 59], [31, 62], [25, 62], [25, 60]], 'shoe');
        p.shape([[33, 59], [37, 59], [38, 62], [33, 62]], 'shoe');
    }
    // Hands, sleeves and torso, with explicit internal boundaries.
    p.shape([[22, 47], [26, 47], [26, 51], [24, 52], [22, 51]], 'skin');
    p.shape([[38, 47], [42, 47], [42, 51], [40, 52], [38, 51]], 'skin');
    const shirtContour = [[26, 38], [29, 37], [35, 37], [38, 38], [40, 40], [42, 46], [42, 48], [38, 48], [37, 43], [37, 48], [27, 48], [27, 43], [26, 48], [22, 48], [22, 44], [24, 40]];
    if (symmetricBody) {
        // poly samples cell centers, whereas line uses integer coordinates.
        // Clip only this isolated garment to its closed ink contour: otherwise
        // scanline fill can escape a sloping shoulder by one cell. Do this before
        // canonical mirroring so both shoulders inherit the same clean edge.
        const shirt = new Pixel(p.palette);
        shirt.shape(shirtContour, 'white');
        const exterior = new Uint8Array(N * N);
        const queue = [0];
        exterior[0] = 1;
        for (let q = 0; q < queue.length; q++) {
            const i = queue[q];
            const x = i % N;
            const y = Math.floor(i / N);
            for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
                const nx = x + dx, ny = y + dy;
                if (nx < 0 || nx >= N || ny < 0 || ny >= N) continue;
                const j = ny * N + nx;
                if (exterior[j] || shirt.cells[j] === 'ink') continue;
                exterior[j] = 1;
                queue.push(j);
            }
        }
        shirt.cells.forEach((c, i) => {
            if (c && (c === 'ink' || !exterior[i])) p.cells[i] = c;
        });
    } else {
        p.shape(shirtContour, 'white');
    }
    p.line([[26, 42], [27, 44], [27, 47]], 'ink');
    p.line([[38, 42], [37, 44], [37, 47]], 'ink');
    p.rect(23, 47, 3, 1, 'clothShade');
    p.rect(38, 47, 3, 1, 'clothShade');
    p.shape([[29, 35], [35, 35], [35, 39], [32, 41], [29, 39]], 'skin');
    p.shape([[28, 37], [31, 40], [28, 40], [27, 39]], 'white');
    p.shape([[36, 37], [33, 40], [36, 40], [37, 39]], 'white');
    p.line([[29, 40], [30, 43], [32, 45], [34, 43], [35, 40]], 'accent');
    p.rect(31, 40, 1, 7, 'clothShade');
    if (!female) {
        p.rect(27, 48, 10, 1, 'ink');
        p.rect(31, 48, 3, 1, 'clothShade');
    }
    p.shape([[30, 45], [34, 45], [34, 48], [30, 48]], 'accent');
    p.rect(31, 46, 2, 1, 'white');
    // Keep the skirt silhouette visible instead of letting the shirt overwrite it.
    if (female) {
        p.shape([[27, 47], [37, 47], [39, 50], [37, 54], [27, 54], [25, 50]], 'pants');
        p.shape([[30, 45], [34, 45], [34, 48], [30, 48]], 'accent');
        p.rect(31, 46, 2, 1, 'white');
    }
    if (symmetricBody) {
        // Author anatomy around the half-cell canvas axis BEFORE any motion.
        // This is the undressed canonical source, never a posed frame or prop.
        for (let y = 35; y < N; y++) for (let x = 0; x < 32; x++) {
            p.cells[y * N + 63 - x] = p.cells[y * N + x];
        }
        if (female) backHair().cells.forEach((c, i) => {
            // The canonical shoulder owns rows 39 onward. The approved back
            // bob's closing ink otherwise lands beside that contour and makes
            // nearest-material partitioning mistake shirt ink for removable hair.
            if (c && Math.floor(i / N) < 39 && !p.cells[i]) p.cells[i] = c;
        });
    }
    // Face and ears, cheek/jaw contour is not a rounded rectangle.
    if (!symmetricBody) {
        p.shape([[18, 26], [21, 26], [21, 32], [19, 32], [18, 30]], 'skin');
        p.shape([[43, 26], [46, 26], [46, 30], [44, 32], [42, 32]], 'skin');
        p.rect(19, 28, 1, 2, 'skinShade');
        p.rect(44, 28, 1, 2, 'skinShade');
        p.shape([[22, 16], [27, 13], [37, 13], [42, 17], [43, 26], [43, 32], [41, 35], [37, 37], [27, 37], [23, 35], [21, 32], [21, 25]], 'skin');
        p.line([[23, 33], [25, 35], [28, 36], [36, 36], [40, 34]], 'skinShade');
        // Shared expression: only cheek blush differs between the human families.
        humanEyes(p);
        p.dot(32, 31, 'skinShade');
        p.line([[30, 33], [31, 34], [33, 34], [34, 33]], 'ink');
        if (female) {
            p.rect(23, 32, 3, 1, 'blush');
            p.rect(39, 32, 3, 1, 'blush');
        }
        p.line([[24, 22], [27, 22], [28, 23]], 'ink');
        p.line([[36, 23], [37, 22], [40, 22]], 'ink');
    }
    if (symmetricBody) {
        // Use the same closed scalp as custom hair, not the asymmetric approved
        // face outline. Expression anchors are paired around x=31.5 as well.
        const scalp = headBase(p.palette, 'front', 0, false);
        const ears = new Pixel(p.palette);
        ears.shape([[18, 26], [21, 26], [21, 32], [19, 32], [18, 30]], 'skin');
        ears.rect(19, 28, 1, 2, 'skinShade');
        for (let y = 0; y < N; y++) for (let x = 0; x < 32; x++) {
            const c = ears.cells[y * N + x];
            if (c) { p.dot(x, y, c); p.dot(63 - x, y, c); }
        }
        scalp.cells.forEach((c, i) => { if (c) p.cells[i] = c; });
        const face = new Pixel(p.palette);
        face.line([[23, 26], [23, 25], [28, 25], [28, 26]], 'ink');
        face.rect(25, 26, 3, 5, 'eye');
        face.dot(26, 26, 'eyeHighlight');
        face.line([[24, 22], [27, 22], [28, 23]], 'ink');
        face.dot(31, 31, 'skinShade');
        face.line([[30, 33], [31, 34]], 'ink');
        if (female) face.rect(23, 32, 3, 1, 'blush');
        for (let y = 0; y < N; y++) for (let x = 0; x < 32; x++) {
            const c = face.cells[y * N + x];
            if (c) { p.dot(x, y, c); p.dot(63 - x, y, c); }
        }
    }
    // Hair cap and swept fringe in one explicit contour, not rectangular locks.
    if (female) {
        p.shape([[24, 2], [37, 2], [43, 5], [47, 9], [49, 15], [49, 26], [47, 31], [47, 36], [44, 39], [42, 38], [44, 34], [43, 29], [43, 25], [40, 22], [37, 20], [34, 16], [34, 23], [32, 23], [29, 20], [27, 16], [26, 12], [24, 16], [22, 20], [21, 26], [21, 32], [23, 36], [24, 39], [21, 39], [18, 36], [17, 30], [17, 21], [18, 12], [21, 6]], 'hair');
        p.line([[28, 8], [26, 11], [26, 15]], 'hairShade');
        p.line([[35, 6], [39, 9], [41, 13], [42, 17]], 'hairShade');
        p.line([[20, 15], [19, 22], [19, 29]], 'hairShade');
        p.line([[46, 21], [46, 30], [45, 35]], 'hairShade');
        p.line([[18, 31], [19, 35], [21, 37]], 'hairLight');
        p.line([[46, 32], [45, 36], [43, 37]], 'hairLight');
    } else {
        p.shape([[26, 3], [31, 3], [31, 4], [38, 4], [38, 5], [42, 5], [42, 6], [45, 8], [48, 11], [49, 12], [49, 14], [51, 14], [50, 16], [49, 16], [50, 19], [51, 21], [51, 24], [52, 25], [50, 25], [50, 29], [48, 30], [47, 32], [45, 32], [44, 30], [43, 32], [42, 30], [42, 25], [39, 23], [37, 20], [37, 17], [35, 19], [34, 23], [32, 26], [31, 27], [30, 24], [28, 21], [27, 20], [27, 15], [25, 17], [24, 20], [22, 23], [21, 27], [21, 32], [19, 30], [19, 28], [17, 29], [16, 27], [15, 27], [15, 23], [13, 22], [14, 20], [15, 18], [15, 16], [13, 15], [14, 13], [17, 10], [19, 8], [23, 6], [27, 6], [27, 4], [26, 4]], 'hair');
        p.line([[20, 19], [20, 23], [19, 26]], 'hairShade');
        p.line([[45, 18], [46, 22], [46, 27]], 'hairShade');
        p.line([[22, 8], [28, 6], [36, 6]], 'hairLight');
        // Close the sub-pixel-looking skin slivers between upper fringe locks.
        for (let y = 15; y <= 21; y++) {
            for (let x = 20; x <= 43; x++) {
                if (p.cells[y * N + x] === 'skin') p.dot(x, y, 'hair');
            }
        }
        // Reopen two broad forehead wedges, continuously connected to the face.
        p.poly([[26, 18], [27, 18], [28, 21], [30, 24], [29, 25], [27, 23], [25, 23], [24, 24], [24, 22], [25, 20]], 'skin');
        p.line([[26, 18], [27, 18], [28, 21], [30, 24]], 'ink');
        p.line([[26, 18], [25, 20], [24, 22]], 'ink');
        p.poly([[37, 18], [38, 19], [39, 21], [41, 23], [41, 25], [38, 24], [36, 24], [34, 25], [35, 22], [36, 20]], 'skin');
        p.line([[37, 18], [38, 19], [39, 21], [41, 23]], 'ink');
        p.line([[37, 18], [36, 20], [35, 22], [34, 25]], 'ink');
        // Remove isolated one-cell skin slivers along the lower fringe too.
        // Read from a snapshot so the cleanup does not depend on scan order.
        const fringe = p.cells.slice();
        for (let y = 22; y <= 26; y++) {
            for (let x = 21; x <= 42; x++) {
                if (fringe[y * N + x] !== 'skin') continue;
                const skinNeighbours = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]
                    .filter(([a, b]) => fringe[b * N + a] === 'skin').length;
                if (skinNeighbours <= 1) p.dot(x, y, 'hair');
            }
        }
    }
    return p;
}
