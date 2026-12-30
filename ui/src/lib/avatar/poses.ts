import { sortedCopy } from '../array-order';
/**
 * Non-walk poses for the v3 painter.
 *
 * Base bodies and the walk cycle are copied from the approved prototype; this module
 * adds the poses that prototype never defined (sit, working, operate, carry, wave,
 * celebrate, alert, thinking, point, sleeping) plus the face states the old specs
 * carry (blink, mouth, dizzy, desaturated).
 *
 * Connected limbs use `Pixel.attach`; props, hands and joint boundaries use explicit
 * outlines. Pose silhouettes follow .vcore/generated/avatar-poses-reference-sheet.png:
 * horizontal seated thighs, split short shins, supported cartons and distinct gestures.
 */

import { N, Pixel, type SemPalette } from './pixel';
import type { Family } from './motion';

export type PoseId =
    | 'sit'
    | 'working'
    | 'operate'
    | 'carry'
    | 'wave'
    | 'celebrate'
    | 'alert'
    | 'thinking'
    | 'point'
    | 'sleeping';

interface Ink {
    sleeve: string;
    fore: string;
    hand: string;
    cuff: string;
}

/** Face/status only, for animations that keep the neutral body pose. */
export function applyFace(
    p: Pixel,
    f: Family,
    sem: SemPalette,
    opts: FaceOpts,
    view: 'front' | 'side' | 'back',
): void {
    face(p, f, sem, opts, view);
}

function inkFor(f: Family): Ink {
    if (f === 'robot') return { sleeve: 'metal', fore: 'metal', hand: 'dark', cuff: 'dark' };
    return { sleeve: 'white', fore: 'skin', hand: 'skin', cuff: 'clothShade' };
}

/** Mirror a point list around the sprite's vertical axis. */
function mx(points: number[][]): number[][] {
    return points.map(([x, y]) => [63 - x, y]);
}

// --- Seated lower body ------------------------------------------------------

/**
 * Replace the standing legs with a seated construction.
 *
 * Front/back build split short calves; side builds a right-facing horizontal thigh
 * and vertical shin. composeV3 mirrors the entire seated profile for the left view.
 */
function seat(p: Pixel, f: Family, view: 'front' | 'side' | 'back'): void {
    const r = f === 'robot';
    const female = f === 'female';
    if (view === 'back') {
        // Broad seated hips above short split calves, not the standing rear legs.
        p.clearRect(20, 54, 44, 63);
        if (!female) {
            p.clearRect(22, 50, 42, 63);
            p.shape([[26, 50], [38, 50], [41, 52], [40, 56], [24, 56], [23, 52]], r ? 'metal' : 'pants');
        } else {
            // Rebuild a fixed seated hem after the body bob. The standing skirt
            // ends above the cleared row and otherwise leaves the calves floating.
            p.attach([[26, 51], [38, 51], [39, 55], [25, 55]], 'pants');
        }
        for (const x of [25, 34]) {
            p.shape([[x, female ? 54 : 55], [x + 5, female ? 54 : 55], [x + 5, 60], [x, 60]], r ? 'metal' : female ? 'skin' : 'pants');
            p.shape([[x - 1, 60], [x + 5, 60], [x + 5, 62], [x - 1, 62]], r ? 'white' : 'shoe');
        }
        return;
    }
    if (view === 'front') {
        // Erase the standing hands BEFORE building the lap. Clearing them after
        // the seated legs cuts rectangular notches through the outer knees.
        p.clearRect(r ? 13 : 21, 49, r ? 22 : 25, 54);
        p.clearRect(r ? 41 : 39, 49, r ? 50 : 43, 54);
        if (r) {
            p.clearRect(22, 48, 41, 63);
            // Thigh plates, then shin plates with a clear gap, then flat feet.
            p.attach([[25, 48], [38, 48], [40, 51], [39, 55], [25, 55], [24, 51]], 'metal');
            p.attach([[23, 54], [31, 54], [31, 60], [23, 60]], 'metal');
            p.attach([[33, 54], [41, 54], [41, 60], [33, 60]], 'metal');
            p.rect(24, 53, 8, 1, 'dark');
            p.rect(33, 53, 8, 1, 'dark');
            p.attach([[21, 59], [31, 59], [31, 62], [20, 62], [20, 61]], 'white');
            p.attach([[33, 59], [43, 59], [44, 62], [33, 62]], 'white');
        } else if (female) {
            // The skirt is the lap: keep it and hang the bare shins below.
            p.clearRect(23, 55, 41, 63);
            p.attach([[26, 54], [31, 54], [31, 59], [26, 59]], 'skin');
            p.attach([[33, 54], [38, 54], [38, 59], [33, 59]], 'skin');
            p.shape([[26, 60], [31, 60], [31, 62], [26, 62]], 'shoe');
            p.shape([[33, 60], [38, 60], [38, 62], [33, 62]], 'shoe');
        } else {
            p.clearRect(21, 49, 43, 63);
            // Wide hips over a knee line, then two short shins and forward feet.
            p.attach([[25, 49], [39, 49], [42, 52], [42, 55], [40, 57], [24, 57], [22, 55], [22, 52]], 'pants');
            p.attach([[24, 56], [30, 56], [30, 59], [24, 59]], 'pants');
            p.attach([[34, 56], [40, 56], [40, 59], [34, 59]], 'pants');
            p.shape([[24, 59], [30, 59], [30, 62], [24, 62]], 'shoe');
            p.shape([[34, 59], [40, 59], [40, 62], [34, 62]], 'shoe');
        }
        // Bring both hands inward onto the completed lap for every family.
        const ink = inkFor(f);
        if (r) {
            // The wider robot's forearms must actually travel inward from its
            // shoulder pods to the lap; leaving half of each stock glove floats.
            p.clearRect(13, 43, 22, 54);
            p.clearRect(41, 43, 50, 54);
            p.attach([[18, 42], [22, 42], [24, 47], [27, 49], [25, 52], [20, 49], [18, 46]], 'metal');
            p.attach([[45, 42], [41, 42], [39, 47], [36, 49], [38, 52], [43, 49], [45, 46]], 'metal');
        }
        p.attach([[23, 47], [27, 47], [29, 50], [28, 53], [25, 53], [23, 51]], ink.hand);
        p.attach([[40, 47], [36, 47], [34, 50], [35, 53], [38, 53], [40, 51]], ink.hand);
        return;
    }
    // Side view, right-facing. Erase the old straight leg and rebuild an L-shaped
    // folded leg with a horizontal thigh and vertical shin, both four cells thick.
    p.clearRect(23, 47, 49, 63);
    if (r) {
        p.shape([[26, 46], [37, 46], [39, 49], [36, 51], [27, 50]], 'white');
        p.attach([[26, 50], [44, 50], [45, 53], [43, 55], [26, 55]], 'metal');
        p.attach([[40, 53], [45, 53], [45, 60], [40, 60]], 'metal');
        p.rect(39, 53, 4, 1, 'dark');
        p.shape([[36, 60], [44, 60], [46, 62], [36, 62]], 'white');
    } else {
        p.shape([[26, 46], [36, 46], [38, 49], [36, 51], [27, 50]], 'white');
        p.attach([[26, 50], [44, 50], [45, 53], [43, 55], [26, 55]], 'pants');
        p.attach([[40, 53], [45, 53], [45, 60], [40, 60]], female ? 'skin' : 'pants');
        p.rect(39, 53, 4, 1, 'pantsShade');
        p.shape([[36, 60], [44, 60], [46, 62], [36, 62]], 'shoe');
    }
    // Elbow bends forward onto the thigh; the hand lies along the lap.
    const ink = inkFor(f);
    p.attach([[29, 40], [35, 40], [36, 44], [33, 46], [29, 44]], ink.sleeve);
    p.attach([[32, 44], [36, 44], [40, 47], [39, 50], [33, 49], [31, 47]], ink.fore);
    p.attach([[37, 47], [42, 47], [43, 49], [41, 50], [36, 50]], ink.hand);
}

// --- Arms -------------------------------------------------------------------

type ArmKind = 'up' | 'out' | 'v';

/**
 * Limb shapes for the raised-arm poses, drawn for the sprite's LEFT side and mirrored
 * for the right: a short sleeve, a bare forearm, then a hand. Widths stay at 5-7 px so
 * a raised limb never reads as a slab across the face.
 */
const ARM: Record<ArmKind, { sleeve: number[][]; fore: number[][]; hand: number[][] }> = {
    // Hand beside the ear, elbow tucked in: wave.
    up: {
        sleeve: [[24, 40], [27, 41], [27, 44], [24, 45], [21, 43], [20, 41]],
        fore: [[20, 41], [24, 39], [23, 37], [21, 36], [19, 37], [20, 40]],
        hand: [[18, 35], [20, 34], [22, 36], [22, 38], [19, 39], [17, 37]],
    },
    // Arms out at shoulder height, palms forward: alert.
    out: {
        sleeve: [[27, 39], [27, 44], [21, 44], [21, 39]],
        fore: [[21, 40], [21, 43], [13, 43], [13, 40]],
        hand: [[13, 40], [11, 38], [10, 38], [10, 40], [7, 40], [7, 43], [13, 43]],
    },
    // Both arms up in a wide V: celebrate.
    v: {
        sleeve: [[27, 40], [25, 44], [20, 40], [19, 37], [22, 35]],
        fore: [[21, 36], [19, 39], [13, 34], [12, 31], [15, 30]],
        hand: [[15, 31], [12, 29], [10, 29], [10, 32], [12, 34], [15, 34]],
    },
};

/** Remove the standing arm so a new pose is not drawn on top of it. */
function clearArm(p: Pixel, f: Family, side: 'left' | 'right'): void {
    const r = f === 'robot';
    // Clear only the hanging sleeve outside the torso. The earlier wide clear erased
    // the shoulder/chest too, which made the replacement arm look detached.
    if (side === 'left') p.clearRect(r ? 13 : 13, r ? 43 : 38, r ? 21 : 25, r ? 56 : 53);
    else p.clearRect(r ? 42 : 38, r ? 43 : 38, r ? 50 : 50, r ? 56 : 53);
}

/** Two notches along the bottom of a hand so it reads as fingers, not a mitten. */
function fingers(p: Pixel, poly: number[][]): void {
    const x0 = Math.min(...poly.map((q) => q[0])) + 1;
    const x1 = Math.max(...poly.map((q) => q[0])) - 1;
    const y = Math.max(...poly.map((q) => q[1])) - 1;
    p.dot(x0, y, 'ink');
    if (x1 - x0 > 3) p.dot(x1 - 2, y, 'ink');
}

/** Draw one raised arm of `kind` on `side`. */
function armUp(p: Pixel, f: Family, side: 'left' | 'right', kind: ArmKind, lift = 0): void {
    const ink = inkFor(f);
    const r = f === 'robot';
    // Robot shoulders sit further out and lower than the human ones.
    const dx = (r ? -5 : 0) + lift;
    const dy = r ? -1 : 0;
    const g = ARM[kind];
    const left = [g.sleeve, g.fore, g.hand].map((poly) =>
        poly.map(([x, y]) => [x + dx, y + dy]),
    );
    const shapes = side === 'left' ? left : left.map(mx);
    // Attach sleeve and forearm into the shoulder/elbow. A full outline on each
    // segment makes the arm look like a detached stack of boxes.
    p.attach(shapes[0], ink.sleeve);
    p.attach(shapes[1], ink.fore);
    p.shape(shapes[2], ink.hand);
    fingers(p, shapes[2]);
}

/** Arms forward: typing, console, box. */
function armForward(p: Pixel, f: Family, kind: 'type' | 'console' | 'box', view: 'front' | 'back' | 'side'): void {
    const ink = inkFor(f);
    const dy = f === 'robot' ? 1 : 0;
    if (kind === 'box') {
        // Chest-height carton from front/profile; no carton is visible from behind.
        if (view === 'front') {
            // Arms project forward from the shoulders, bent around the parcel. Draw
            // them first so the carton sits in front rather than looking like wings.
            const leftSleeve: number[][] = [[20, 39 + dy], [25, 39 + dy], [28, 42 + dy], [27, 46 + dy], [24, 47 + dy], [22, 44 + dy]];
            const leftFore: number[][] = [[23, 43 + dy], [27, 42 + dy], [30, 44 + dy], [29, 47 + dy], [26, 48 + dy], [24, 46 + dy]];
            const rightSleeve = mx(leftSleeve);
            const rightFore = mx(leftFore);
            p.attach(leftSleeve, ink.sleeve);
            p.attach(leftFore, ink.fore);
            p.attach(rightSleeve, ink.sleeve);
            p.attach(rightFore, ink.fore);
            // One rectangular front face conceals the arms. Only fingertips at
            // the bottom corners remain visible, as in the approved reference.
            p.shape([[21, 38 + dy], [42, 38 + dy], [42, 52 + dy], [21, 52 + dy]], 'cardboard');
            p.rect(30, 39 + dy, 4, 3, 'cardboardDark');
            p.shape([[21, 50 + dy], [24, 50 + dy], [25, 53 + dy], [22, 53 + dy], [21, 52 + dy]], ink.hand);
            p.shape([[39, 50 + dy], [42, 50 + dy], [42, 52 + dy], [41, 53 + dy], [38, 53 + dy]], ink.hand);
        } else if (view === 'side') {
            // Face the parcel away from the body, so the box clearly projects past
            // the chest silhouette. Left view is mirrored by composeV3.
            p.shape([[36, 38 + dy], [54, 38 + dy], [54, 52 + dy], [36, 52 + dy]], 'cardboard');
            p.rect(43, 39 + dy, 3, 3, 'cardboardDark');
            // Shoulder -> lowered elbow -> underside. The palm supports the near
            // half of the carton, rather than reaching across to its far end.
            p.attach([[29, 39 + dy], [35, 39 + dy], [37, 43 + dy], [34, 46 + dy], [30, 44 + dy]], ink.sleeve);
            p.attach([[32, 44 + dy], [36, 44 + dy], [39, 48 + dy], [44, 49 + dy], [44, 52 + dy], [38, 53 + dy], [33, 49 + dy]], ink.fore);
            p.shape([[41, 49 + dy], [45, 49 + dy], [46, 51 + dy], [44, 53 + dy], [40, 53 + dy]], ink.hand);
            // attach only outlines against empty space. Over the carton and shirt
            // we need explicit selective contours to read the sleeve, elbow and
            // supporting forearm without boxing every segment separately.
            p.line([[35, 40 + dy], [37, 43 + dy], [35, 45 + dy]], 'ink');
            p.line([[31, 44 + dy], [33, 49 + dy], [38, 53 + dy], [41, 53 + dy]], 'ink');
            p.line([[36, 45 + dy], [39, 48 + dy], [42, 49 + dy]], 'ink');
            p.line([[42, 51 + dy], [44, 51 + dy]], 'ink');
        } else {
            // Do not draw a parcel on the back view. The rear silhouette and hair
            // are the cue that the agent turned away while carrying the item.
        }
        return;
    }
    // Sleeves at the sides, both hands forward over the waist.
    const sleeve: number[][] = [[21, 39 + dy], [27, 39 + dy], [27, 46 + dy], [21, 46 + dy]];
    const hand: number[][] = [[23, 43 + dy], [29, 43 + dy], [29, 48 + dy], [23, 48 + dy]];
    for (const side of ['left', 'right'] as const) {
        const sl = side === 'left' ? sleeve : mx(sleeve);
        const hd = side === 'left' ? hand : mx(hand);
        p.shape(sl, ink.sleeve);
        p.shape(hd, ink.hand);
        fingers(p, hd);
    }
    if (kind === 'type') {
        // Low keyboard strip under the hands.
        p.shape([[24, 49 + dy], [40, 49 + dy], [40, 51 + dy], [24, 51 + dy]], 'clothShade');
    } else {
        // Wide console panel with one cyan and one red button.
        p.shape([[22, 47 + dy], [42, 47 + dy], [44, 50 + dy], [20, 50 + dy]], 'clothShade');
        p.rect(24, 48 + dy, 2, 2, 'blue');
        p.rect(38, 48 + dy, 2, 2, 'red');
    }
}

/** Hand up to the chin (thinking). */
function armChin(p: Pixel, f: Family): void {
    const ink = inkFor(f);
    const r = f === 'robot';
    const dy = r ? -1 : 0;
    // Left arm: sleeve down the side, forearm up, hand under the chin.
    p.attach([[r ? 19 : 24, 39 + dy], [27, 40 + dy], [27, 46 + dy], [23, 47 + dy], [21, 44 + dy]], ink.sleeve);
    p.attach([[22, 43 + dy], [25, 39 + dy], [27, 36 + dy], [30, 37 + dy], [28, 42 + dy], [25, 46 + dy]], ink.fore);
    const hand: number[][] = [[27, 37 + dy], [30, 36 + dy], [32, 38 + dy], [31, 40 + dy], [28, 41 + dy], [26, 39 + dy]];
    p.shape(hand, ink.hand);
    // Opposite arm bows outward at the elbow and returns to the hip. It must
    // leave negative space beside the waist, not become a second folded arm.
    const dx = r ? 5 : 0;
    const hip = (points: number[][]): number[][] => points.map(([x, y]) => [x + dx, y + dy]);
    p.attach(hip([[37, 39], [40, 40], [43, 43], [41, 46], [37, 43]]), ink.sleeve);
    p.attach(hip([[41, 44], [44, 45], [43, 48], [39, 51], [37, 49], [40, 46]]), ink.fore);
    p.shape(hip([[38, 48], [40, 49], [39, 52], [36, 52], [36, 50]]), ink.hand);
}

/** Arm extended forward in the side view (pointing). Called on the right-facing sprite. */
function armPointSide(p: Pixel, f: Family): void {
    const ink = inkFor(f);
    const y = f === 'robot' ? 42 : 41;
    // Remove the hanging near arm before drawing its shorter extended replacement.
    p.clearRect(28, y, 35, 51);
    // Rebuild the torso behind the removed arm, not transparent background.
    const torso = new Pixel(p.palette);
    torso.shape([[27, 36], [34, 36], [37, 40], [37, 48], [34, 51], [27, 50], [26, 41]], 'white');
    if (f === 'female') torso.shape([[27, 47], [36, 47], [38, 52], [25, 52]], 'pants');
    else if (f !== 'robot') torso.rect(27, 49, 9, 2, 'pants');
    for (let yy = y; yy <= 51; yy++) for (let xx = 28; xx <= 35; xx++) {
        const c = torso.cells[yy * N + xx];
        if (c) p.dot(xx, yy, c);
    }
    p.shape([[29, y], [35, y], [38, y + 2], [36, y + 5], [29, y + 5]], ink.sleeve);
    p.shape([[36, y + 1], [41, y + 1], [42, y + 4], [36, y + 4]], ink.fore);
    p.shape([[41, y + 1], [46, y + 1], [46, y + 2], [44, y + 2], [44, y + 4], [41, y + 4]], ink.hand);
}

// --- Face and status --------------------------------------------------------

/**
 * Eye band of the sprite, found by colour rather than by coordinate, so a blink lands
 * correctly on the front view, the profile view and the mirrored left view alike.
 * Robots have no `eye` cells: their visor stands in for eyes.
 */
function eyeCells(p: Pixel): { cols: number[]; rows: number[]; slot: string } | null {
    for (const slot of ['eye', 'blue']) {
        const cells: number[][] = [];
        for (let y = 0; y <= 40; y++) for (let x = 0; x < N; x++) if (p.cells[y * N + x] === slot) cells.push([x, y]);
        if (cells.length) {
            return { cols: cells.map((c) => c[0]), rows: cells.map((c) => c[1]), slot };
        }
    }
    return null;
}

/** Blink, mouth states, X eyes and desaturation, all inside the approved face band. */
function face(p: Pixel, f: Family, sem: SemPalette, opts: FaceOpts, view: 'front' | 'side' | 'back'): void {
    const eyes = view === 'back' ? null : eyeCells(p);
    if (opts.dizzy && eyes) {
        // An X is drawn per eye by splitting the found eye cells into two clusters.
        const sorted = sortedCopy(new Set(eyes.cols), (a, b) => a - b);
        const gap = sorted.findIndex((x, i) => i > 0 && x - sorted[i - 1] > 2);
        const groups = gap < 0 ? [sorted] : [sorted.slice(0, gap), sorted.slice(gap)];
        for (const group of groups) {
            const x0 = group[0];
            const x1 = group[group.length - 1];
            const y0 = Math.min(...eyes.rows);
            const y1 = Math.max(...eyes.rows);
            p.rect(x0, y0, x1 - x0 + 1, y1 - y0 + 1, f === 'robot' ? 'blue' : 'skin');
            p.line([[x0, y0], [x1, y1]], 'ink');
            p.line([[x0, y1], [x1, y0]], 'ink');
        }
    } else if (opts.eyeOpen === false && eyes) {
        const x0 = Math.min(...eyes.cols);
        const x1 = Math.max(...eyes.cols);
        const y0 = Math.min(...eyes.rows);
        const y1 = Math.max(...eyes.rows);
        if (eyes.slot === 'blue') {
            // Robot: a closed shutter line across the visor, not a wink out.
            p.rect(x0, Math.round((y0 + y1) / 2), x1 - x0 + 1, 1, 'dark');
        } else {
            const sorted = sortedCopy(new Set(eyes.cols), (a, b) => a - b);
            const gap = sorted.findIndex((x, i) => i > 0 && x - sorted[i - 1] > 2);
            const groups = gap < 0 ? [sorted] : [sorted.slice(0, gap), sorted.slice(gap)];
            for (const group of groups) {
                const gx0 = group[0];
                const gx1 = group[group.length - 1];
                p.rect(gx0, y0, gx1 - gx0 + 1, y1 - y0 + 1, 'skin');
                p.rect(gx0, Math.round((y0 + y1) / 2), gx1 - gx0 + 1, 1, 'ink');
            }
        }
    }
    // Mouth states only exist on the front face band; the profile keeps its line.
    if (opts.mouth && opts.mouth !== 'normal' && view === 'front' && f !== 'robot') {
        const cx = 32;
        const y = eyes ? Math.max(...eyes.rows) + 3 : 33;
        p.rect(cx - 3, y, 7, 3, 'skin');
        if (opts.mouth === 'open') {
            p.rect(cx - 1, y, 3, 2, 'mouth');
            p.rect(cx, y + 1, 1, 1, 'ink');
        } else if (opts.mouth === 'happy') {
            p.line([[cx - 2, y], [cx - 1, y + 1], [cx + 1, y + 1], [cx + 2, y]], 'ink');
        } else if (opts.mouth === 'sleeping') {
            p.rect(cx - 1, y + 1, 2, 1, 'mouth');
        }
    }
    if (opts.desat) {
        // Blend every cell towards its own grey so the sprite reads as offline.
        for (let i = 0; i < p.cells.length; i++) {
            const name = p.cells[i];
            if (!name) continue;
            const hex = /^#[0-9a-fA-F]{6}$/.test(name) ? name : p.palette[name];
            if (!hex) continue;
            const n = parseInt(hex.slice(1), 16);
            const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
            const v = Math.round(0.3 * r + 0.59 * g + 0.11 * b);
            const grey = Math.round(v * 0.55 + 40);
            p.cells[i] = '#' + [grey, grey, Math.min(255, grey + 6)].map((c) => c.toString(16).padStart(2, '0')).join('');
        }
    }
}

export interface FaceOpts {
    eyeOpen?: boolean;
    mouth?: 'normal' | 'open' | 'happy' | 'sleeping';
    dizzy?: boolean;
    desat?: boolean;
}

/** Apply a named pose to an already composed sprite. */
export function applyPose(
    p: Pixel,
    f: Family,
    sem: SemPalette,
    pose: PoseId,
    frame: number,
    view: 'front' | 'side' | 'back',
    faceOpts?: FaceOpts,
): void {
    if (pose === 'sit' || pose === 'sleeping') {
        seat(p, f, view);
    }
    if (pose === 'carry') {
        if (view === 'front') {
            clearArm(p, f, 'left');
            clearArm(p, f, 'right');
        } else if (view === 'side') {
            // A profile arm is centred on x=31, unlike the frontal right arm.
            // Restore only that body strip; do not cut the profile head or legs.
            p.clearRect(27, 39, 35, 50);
            p.attach([[27, 39], [34, 39], [37, 42], [37, 49], [27, 49]], 'white');
            // Clearing the swinging hand also removes the waistband. Bridge the
            // rebuilt shirt to the fixed hip row without changing the walk legs.
            if (f === 'female') {
                p.shape([[27, 49], [36, 49], [38, 52], [25, 52]], 'pants');
            } else {
                p.attach([[27, 49], [35, 49], [35, 52], [28, 52]], f === 'robot' ? 'metal' : 'pants');
            }
        }
        armForward(p, f, 'box', view);
    }
    if ((pose === 'working' || pose === 'operate') && view === 'front') {
        clearArm(p, f, 'left');
        clearArm(p, f, 'right');
        armForward(p, f, pose === 'operate' ? 'console' : 'type', view);
    }
    if (pose === 'point' && view === 'side') armPointSide(p, f);
    if (pose === 'thinking') {
        clearArm(p, f, 'left');
        clearArm(p, f, 'right');
        if (f !== 'robot') {
            // The stock front sprite's relaxed right hand is still exposed at the
            // waist after the arm is cleared. It must become shirt pixels, not skin.
            for (let y = 46; y <= 53; y++) {
                for (let x = 36; x <= 44; x++) {
                    const i = y * N + x;
                    if (p.cells[i] === 'skin') p.cells[i] = 'white';
                }
            }
        }
    }
    if (pose === 'wave') {
        clearArm(p, f, 'left');
        armUp(p, f, 'left', 'up', frame % 2 === 1 ? 1 : 0);
    }
    if (pose === 'celebrate') {
        clearArm(p, f, 'left');
        clearArm(p, f, 'right');
        // Both frames keep the wide V; a wave beside the ears is not celebration.
        armUp(p, f, 'left', 'v');
        armUp(p, f, 'right', 'v');
    }
    if (pose === 'alert') {
        clearArm(p, f, 'left');
        clearArm(p, f, 'right');
        armUp(p, f, 'left', 'out');
        armUp(p, f, 'right', 'out');
    }
    if (faceOpts) face(p, f, sem, faceOpts, view);
    // Draw thinking arms last, so the hand is visible against the face and the
    // folded opposite sleeve/hand remains visible at the waist.
    if (pose === 'thinking') armChin(p, f);
}

/** Shift the head band only, so a nod never drags the shoulders down. */
export function nodHead(p: Pixel, dy: number): void {
    if (!dy) return;
    const src = p.cells.slice();
    for (let y = 0; y <= 37; y++) for (let x = 0; x < N; x++) p.cells[y * N + x] = null;
    for (let y = 0; y <= 37; y++) {
        for (let x = 0; x < N; x++) {
            const c = src[y * N + x];
            if (c) p.dot(x, y + dy, c);
        }
    }
}
