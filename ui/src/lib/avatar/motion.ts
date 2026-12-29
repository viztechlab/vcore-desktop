/**
 * Four-direction motion for the v3 painter.
 *
 * Copied from the approved prototype temp/avatar-rework/motion/walk-64.cjs without
 * geometry or timing changes. The only additions are parameters: the semantic palette
 * (so the same art serves any colour scheme) and a head-bob hint (so non-walk states
 * can keep the v2 bob without altering the walk frames).
 *
 * `frontalV2` moves the whole approved front sprite by displacement maps instead of
 * re-drawing limbs, which is why the torso, hair and neck never tear apart; `side`
 * draws articulated limbs and then rebuilds a true profile head.
 */

import { N, Pixel, type SemPalette } from './pixel';
import { human } from './human';
import { robot } from './robot';

export type Family = 'male' | 'female' | 'robot';
/** Prototype direction naming: down = front, up = back. */
export type WalkDirection = 'down' | 'left' | 'right' | 'up';

const PHASES = [
    { stride: 2, lift: 0 },
    { stride: 0, lift: 1 },
    { stride: -2, lift: 0 },
    { stride: 0, lift: -1 },
    // Index 4 is the standing-still pose used by every non-stride animation.
    { stride: 0, lift: 0 },
];

/** Phase index for animations that do not walk (idle, sit, working...). */
export const NEUTRAL_PHASE = 4;

/** Base sprite for a family, drawn fresh so callers cannot mutate a shared one. */
export function base(f: Family, sem: SemPalette, symmetricBody = false): Pixel {
    return f === 'robot' ? robot(sem) : human(f === 'female', sem, symmetricBody);
}

export function mirror(p: Pixel): Pixel {
    const q = new Pixel(p.palette);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) q.cells[y * N + 63 - x] = p.cells[y * N + x];
    return q;
}

function frontal(f: Family, d: WalkDirection, frame: number, sem: SemPalette, bob: number, symmetricBody: boolean): Pixel {
    const src = base(f, sem, symmetricBody);
    const r = f === 'robot';
    const female = f === 'female';
    const a = PHASES[frame];
    // Build rear details in local coordinates BEFORE applying any motion.
    if (d === 'up') {
        if (r) {
            src.rect(20, 22, 24, 8, 'white');
            src.line([[23, 32], [26, 34], [37, 34], [40, 32]], 'shade');
        } else {
            const mask = src.cells.slice();
            for (let y = 0; y <= 40; y++) {
                for (let x = 0; x < 64; x++) {
                    if (!mask[y * N + x]) continue;
                    if (y <= 35) {
                        const interior =
                            x > 0 && x < 63 && y > 0 && y < 63 &&
                            mask[y * N + x - 1] && mask[y * N + x + 1] && mask[(y - 1) * N + x] && mask[(y + 1) * N + x];
                        if (interior || !['ink', 'hair', 'hairShade', 'hairLight'].includes(mask[y * N + x] as string)) src.dot(x, y, 'hair');
                    }
                }
            }
            src.line([[26, 32], [29, 34], [35, 34], [38, 32]], 'hairShade');
        }
        src.shape(
            r
                ? [[25, 36], [38, 36], [40, 42], [39, 49], [25, 49], [24, 42]]
                : [[28, 37], [36, 37], [38, 41], [37, 47], [27, 47], [26, 41]],
            'white',
        );
        if (r) src.shape([[29, 44], [35, 44], [35, 48], [29, 48]], 'shade');
        else src.line([[29, 38], [35, 38]], 'clothShade');
        // Restore the long bob over the back shirt; it is part of the head.
        if (female) {
            const approved = base(f, sem);
            for (let y = 36; y <= 40; y++) {
                for (let x = 0; x < 64; x++) {
                    const c = approved.cells[y * N + x];
                    if (c && (['hair', 'hairShade', 'hairLight'].includes(c) || (c === 'ink' && (x <= 24 || x >= 42)))) src.dot(x, y, c);
                }
            }
        }
        // The front shirt's tie/lanyard and robot control panel are not visible from
        // behind. Remove their semantic accent cells while preserving the outer body,
        // belt, skirt and rear hair silhouette.
        for (let y = 36; y <= 50; y++) {
            for (let x = 24; x <= 40; x++) {
                const i = y * N + x;
                const c = src.cells[i];
                if (!c) continue;
                if (r ? ['blue', 'red', 'orange'].includes(c) : c === 'accent') src.cells[i] = 'white';
            }
        }
    }
    const p = new Pixel(src.palette);
    const legTop = r ? 54 : female ? 55 : 51;
    // Fill the mapped interval between adjacent source cells. Forward mapping
    // alone leaves transparent rows whenever the rounded displacement increases.
    const previous: ({ y: number; target: number } | null)[] = Array(64).fill(null);
    // Continuous torso: no rectangular slices through hair, neck or shoulders.
    for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
            const c = src.cells[y * N + x];
            if (!c) continue;
            let dy = bob;
            if (y >= legTop) {
                const sign = x < 32 ? 1 : -1;
                const raise = a.lift * sign > 0 ? 2 : a.stride * sign < 0 ? 1 : 0;
                // Keep hip pixels anchored to torso; distribute the lift down the leg.
                const t = Math.min(1, (y - legTop) / Math.max(1, 61 - legTop));
                dy = Math.round(bob * (1 - t) - raise * t);
            } else if (y >= 43 && y <= 53 && (x < (r ? 23 : 27) || x > (r ? 40 : 37))) {
                // The shoulder and elbow remain attached; only the hand reaches full swing.
                const sign = x < 32 ? 1 : -1;
                const t = Math.min(1, (y - 43) / 7);
                dy = bob - Math.round(sign * Math.sign(a.stride || a.lift) * t);
            }
            const target = y + dy;
            const last = previous[x];
            if (last && last.y === y - 1 && target > last.target + 1) {
                for (let yy = last.target + 1; yy < target; yy++) p.dot(x, yy, c);
            }
            p.dot(x, target, c);
            previous[x] = { y, target };
        }
    }
    return p;
}

/** Outlined articulated limb made from a polygon around hip/knee/ankle. */
export function limb(p: Pixel, points: number[][], width: number, color: string, topWidth = width): void {
    const [h, k, a] = points;
    p.shape([
        [h[0] - topWidth, h[1]], [h[0] + topWidth, h[1]],
        [k[0] + width, k[1]],
        [a[0] + width, a[1]], [a[0] - width, a[1]],
        [k[0] - width, k[1]],
    ], color);
}

function side(f: Family, d: WalkDirection, frame: number, sem: SemPalette, bob: number): Pixel {
    const palette = base(f, sem).palette;
    const r = f === 'robot';
    const female = f === 'female';
    let p = new Pixel(palette);
    const a = PHASES[frame];
    const swing = a.stride === 0 ? (a.lift > 0 ? 1 : -1) : a.stride * 2;
    const hip = 51;
    // Right-facing geometry: far leg, far arm, torso, near leg/arm, then head.
    function leg(sign: number, far: boolean): void {
        const step = swing * sign;
        const raised = a.lift * sign > 0 ? 3 : 0;
        const ankle = [32 + step, 60 - raised];
        limb(p, [[31, hip], [31 + Math.round(step / 2), 55 - raised], [ankle[0], ankle[1] - 1]], 2, r ? 'metal' : female ? 'skin' : 'pants');
        p.shape([
            [ankle[0] - 3, ankle[1] - 2], [ankle[0] + 3, ankle[1] - 2], [ankle[0] + 5, ankle[1]],
            [ankle[0] + 5, ankle[1] + 1], [ankle[0] - 3, ankle[1] + 1],
        ], r ? 'white' : 'shoe');
        if (r) p.line([[ankle[0] - 2, ankle[1]], [ankle[0] + 4, ankle[1]]], far ? 'dark' : 'shade');
    }
    function arm(sign: number, far: boolean): void {
        const dx = -sign * Math.round(swing * 0.65);
        const y = 46 + bob;
        limb(p, [[31, 40 + bob], [31 + Math.round(dx / 2), 44 + bob], [31 + dx, y + 2]], 2, r ? 'metal' : far ? 'clothShade' : 'white');
        p.shape([
            [29 + dx, y], [33 + dx, y], [34 + dx, y + 2],
            [33 + dx, y + 4], [29 + dx, y + 4], [28 + dx, y + 2],
        ], r ? 'dark' : 'skin');
    }
    leg(-1, true);
    arm(-1, true);
    p.shape([[27, 36 + bob], [34, 36 + bob], [37, 40 + bob], [37, 48 + bob], [34, 51 + bob], [27, 50 + bob], [26, 41 + bob]], 'white');
    if (female) p.shape([[27, 47 + bob], [36, 47 + bob], [38, 52 + bob], [25, 52 + bob]], 'pants');
    else if (!r) p.rect(27, 49 + bob, 9, 2, 'pants');
    leg(1, false);
    arm(1, false);
    if (r) {
        p.shape([[27, 35 + bob], [34, 35 + bob], [34, 38 + bob], [27, 38 + bob]], 'metal');
        p.shape([[26, 12 + bob], [35, 12 + bob], [40, 16 + bob], [42, 21 + bob], [42, 30 + bob], [38, 35 + bob], [27, 36 + bob], [22, 32 + bob], [20, 25 + bob], [21, 18 + bob]], 'white');
        p.shape([[39, 22 + bob], [44, 22 + bob], [44, 27 + bob], [39, 27 + bob]], 'blue');
        p.shape([[26, 21 + bob], [31, 20 + bob], [34, 23 + bob], [34, 28 + bob], [31, 31 + bob], [26, 30 + bob], [24, 27 + bob], [24, 24 + bob]], 'shade');
        p.shape([[29, 10 + bob], [34, 10 + bob], [34, 13 + bob], [29, 13 + bob]], 'shade');
        p.shape([[31, 5 + bob], [32, 5 + bob], [32, 10 + bob], [31, 10 + bob]], 'metal');
        p.shape([[30, 2 + bob], [33, 2 + bob], [33, 5 + bob], [30, 5 + bob]], 'orange');
        // Only one anatomical side carries the orange badge; never mirror it.
        if (d === 'right') p.shape([[35, 39 + bob], [38, 39 + bob], [38, 44 + bob], [35, 44 + bob]], 'orange');
        else {
            p.rect(35, 40 + bob, 2, 2, 'blue');
            p.rect(35, 43 + bob, 2, 2, 'red');
        }
    } else {
        p.shape([[27, 32 + bob], [34, 32 + bob], [34, 38 + bob], [28, 39 + bob]], 'skin');
        p.shape([[22, 12 + bob], [34, 11 + bob], [40, 17 + bob], [40, 24 + bob], [43, 27 + bob], [40, 28 + bob], [40, 33 + bob], [36, 36 + bob], [27, 36 + bob], [22, 31 + bob]], 'skin');
        p.rect(37, 25 + bob, 2, 5, 'eye');
        p.dot(38, 25 + bob, 'eyeHighlight');
        p.line([[36, 23 + bob], [39, 23 + bob]], 'ink');
        p.line([[38, 32 + bob], [40, 32 + bob]], 'ink');
        if (female) p.rect(36, 31 + bob, 2, 1, 'blush');
        const contour = female
            ? [[25, 2], [34, 2], [40, 5], [44, 10], [45, 17], [43, 23], [40, 23], [36, 19], [34, 15], [32, 22], [29, 24], [29, 30], [31, 34], [32, 39], [28, 41], [22, 38], [19, 32], [17, 23], [18, 13], [20, 6]]
            : [[25, 3], [30, 3], [30, 4], [36, 4], [41, 7], [45, 13], [44, 17], [46, 19], [44, 22], [40, 23], [37, 21], [35, 16], [33, 20], [31, 23], [30, 29], [27, 31], [27, 34], [23, 35], [20, 32], [18, 33], [17, 29], [16, 27], [17, 24], [15, 22], [17, 19], [16, 16], [18, 12], [17, 10], [21, 7], [25, 6]];
        p.shape(contour.map(([x, y]) => [x, y + bob]), 'hair');
        p.shape([[29, 27 + bob], [32, 27 + bob], [33, 29 + bob], [32, 32 + bob], [29, 32 + bob]], 'skin');
        p.line([[22, 13 + bob], [25, 10 + bob], [29, 9 + bob]], 'hairShade');
        p.line([[36, 39 + bob], [37, 43 + bob]], 'accent');
        p.shape([[36, 43 + bob], [38, 43 + bob], [38, 47 + bob], [36, 47 + bob]], 'accent');
    }
    // Side depth stays close to front head width, as in the approved motion sheets.
    // Expand the entire head layer, including face/ear/visor, around the neck pivot.
    const out = new Pixel(p.palette);
    const headEnd = female ? 41 : 36;
    for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
            const c = p.cells[y * N + x];
            if (!c) continue;
            if (y <= headEnd + bob) {
                const left = Math.round(32 + (x - 32) * 1.28);
                const right = Math.round(32 + (x + 1 - 32) * 1.28);
                for (let xx = left; xx < right; xx++) out.dot(xx, y, c);
            } else out.dot(x, y, c);
        }
    }
    p = out;
    if (!r) {
        // Redraw a true side head with a rounded cranium and a small exposed face.
        for (let y = 0; y <= 36 + bob; y++) for (let x = 0; x < 64; x++) p.cells[y * N + x] = null;
        if (female) {
            for (let y = 37 + bob; y <= 41 + bob; y++) {
                for (let x = 0; x < 64; x++) {
                    if (['hair', 'hairShade', 'hairLight'].includes(p.cells[y * N + x] as string)) p.cells[y * N + x] = null;
                }
            }
        }
        const pts = (list: number[][]): number[][] => list.map(([x, y]) => [x, y + bob]);
        p.shape(pts([[27, 32], [35, 32], [35, 38], [28, 39]]), 'skin');
        // Soft chibi profile: a two-cell nose, shallow underside and a continuous
        // cheek-to-chin contour. The mouth is a mark, not another projecting lip.
        p.shape(pts([[30, 12], [38, 12], [42, 17], [42, 22], [42, 24], [43, 26], [44, 27], [43, 28], [43, 30], [42, 32], [41, 34], [39, 35], [37, 36], [32, 36], [27, 33], [25, 28]]), 'skin');
        if (female) {
            p.shape(pts([[23, 2], [34, 2], [41, 5], [45, 9], [47, 15], [46, 20], [44, 23], [41, 22], [39, 18], [37, 15], [36, 22], [34, 26], [33, 30], [35, 35], [37, 38], [35, 41], [29, 42], [22, 40], [17, 36], [14, 29], [13, 20], [15, 12], [18, 6]]), 'hair');
            p.line(pts([[20, 10], [18, 16], [18, 25], [20, 32], [24, 37]]), 'hairShade');
            p.line(pts([[33, 6], [38, 9], [41, 14], [42, 18]]), 'hairShade');
            p.line(pts([[18, 32], [21, 37], [26, 39]]), 'hairLight');
        } else {
            p.shape(pts([[23, 3], [30, 3], [30, 4], [37, 4], [42, 7], [46, 11], [47, 15], [48, 18], [46, 21], [43, 23], [41, 21], [39, 17], [37, 20], [35, 25], [33, 27], [32, 31], [29, 32], [28, 35], [24, 35], [22, 33], [19, 34], [18, 31], [15, 31], [16, 28], [13, 27], [14, 24], [12, 23], [14, 20], [13, 17], [15, 14], [14, 12], [18, 9], [21, 7], [25, 6]]), 'hair');
            p.line(pts([[19, 14], [18, 20], [20, 26], [23, 29]]), 'hairShade');
            p.line(pts([[24, 7], [29, 6], [36, 7]]), 'hairLight');
        }
        // A broad cheek opening and compact ear match the reference profile.
        // Restore the whole face OVER the hair, so the forehead stays open and
        // the nose/lips read as steps on a face band instead of a downward wedge.
        p.poly(pts([[33, 13], [40, 13], [42, 17], [42, 22], [42, 24], [43, 26], [44, 27], [43, 28], [43, 30], [42, 32], [41, 34], [39, 35], [37, 36], [34, 36], [33, 33], [34, 28], [34, 22], [34, 17]]), 'skin');
        // Fringe: one solid diagonal sweep over the forehead. No thin locks, so
        // no skin slivers can poke up into the hair. The hair/face edge is a hard
        // colour boundary, exactly like the reference.
        p.poly(pts([[30, 8], [45, 8], [45, 13], [44, 15], [43, 16], [42, 17], [41, 18], [39, 19], [37, 20], [35, 21], [33, 21], [31, 18]]), 'hair');
        // Brow, eye and mouth sit inside the visible face band.
        // Compact neutral brow aligned with the two-cell profile eye. Keep one
        // skin row between brow and eye, rather than extending into the forehead edge.
        p.line(pts([[39, 22], [40, 22]]), 'ink');
        p.rect(39, 24 + bob, 2, 5, 'eye');
        p.dot(40, 24 + bob, 'eyeHighlight');
        if (female) p.rect(36, 31 + bob, 2, 1, 'blush');
        p.dot(42, 28 + bob, 'skinShade');
        p.dot(41, 31 + bob, 'ink');
    }
    return d === 'left' ? mirror(p) : p;
}

/** One frame of a family walking in one direction. `frame` is the 0..3 cycle phase. */
export function walk(f: Family, d: WalkDirection, frame: number, sem: SemPalette, bob = 0, symmetricBody = false): Pixel {
    return d === 'down' || d === 'up' ? frontal(f, d, frame, sem, bob, symmetricBody) : side(f, d, frame, sem, bob);
}

/** Body outline of one frame without any walking displacement. */
export function still(f: Family, sem: SemPalette, d: WalkDirection = 'down'): Pixel {
    return walk(f, d, NEUTRAL_PHASE, sem, 0);
}
