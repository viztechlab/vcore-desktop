/** Skin-only anatomy and independently replaceable posed garment layers. */
import { N, Pixel } from './pixel';

export type BodyView = 'front' | 'side' | 'back';

export interface HumanLayers {
    body: Pixel;
    top: Pixel;
    bottom: Pixel;
    footwear: Pixel;
    head: Pixel;
    foreground: Pixel;
}

const HAIR = new Set(['hair', 'hairShade', 'hairLight']);
const TOP = new Set(['white', 'clothShade', 'accent']);
const BOTTOM = new Set(['pants', 'pantsShade']);

/** Compose sparse layers without erasing the anatomy under transparent cells. */
export function overlay(target: Pixel, layer: Pixel): void {
    layer.cells.forEach((c, i) => { if (c) target.cells[i] = c; });
}

/** Closed scalp for custom hairstyles, independent of the approved hair contour. */
export function headBase(palette: Record<string, string>, view: BodyView, bob: number, left: boolean): Pixel {
    const p = new Pixel(palette);
    if (view === 'side') {
        // Draw one rounded right profile, then mirror CELLS, not polygon points.
        // Scanline sampling at x+0.5 otherwise gives the two profiles different edges.
        const points = [[25, 9], [33, 9], [38, 11], [41, 15], [42, 20], [42, 22],
            [42, 24], [43, 26], [44, 27], [43, 28], [43, 30], [42, 32], [41, 34],
            [39, 35], [37, 36], [29, 36], [23, 34], [19, 30], [17, 25], [17, 19], [19, 14], [22, 11]];
        p.shape(points.map(([x, y]) => [x, y + bob]), 'skin');
        if (left) {
            const cells = p.cells.slice();
            for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) p.cells[y * N + x] = cells[y * N + 63 - x];
        }
    } else {
        // Exact bilateral silhouette around x=31.5. Explicit rows avoid the
        // half-cell bias of polygon fill versus its integer outline.
        const widths = [4, 6, 7, 8, 9, 10, 10, 11, 11, 11, 11, 12, 12, 12,
            12, 12, 12, 12, 12, 12, 12, 12, 11, 11, 10, 9, 7, 5];
        widths.forEach((half, row) => {
            const y = 10 + row + bob;
            for (let x = 32 - half; x < 32 + half; x++) {
                const edge = x === 32 - half || x === 31 + half || row === 0 || row === widths.length - 1;
                p.dot(x, y, edge ? 'ink' : 'skin');
            }
        });
    }
    return p;
}

/**
 * Partition the posed source exactly once. Garment contours belong to their layer,
 * not to the anatomy. Skin fills every garment interior, including hidden feet.
 * No fixed head rectangle may restore a shirt, raised sleeve or held object.
 */
export function humanLayers(source: Pixel, view: BodyView, bob: number, left: boolean): HumanLayers {
    const body = new Pixel(source.palette), top = new Pixel(source.palette);
    const bottom = new Pixel(source.palette), footwear = new Pixel(source.palette);
    const head = new Pixel(source.palette), foreground = new Pixel(source.palette);
    const scalp = headBase(source.palette, view, bob, left);
    type Region = 'head' | 'top' | 'bottom' | 'footwear' | 'foreground' | 'body';
    const regions: (Region | null)[] = source.cells.map((c, i) => {
        if (!c || c === 'ink') return null;
        if (HAIR.has(c)) return 'head';
        if (['cardboard', 'cardboardDark', 'screen', 'screenLight', 'blue', 'red'].includes(c)) return 'foreground';
        if (TOP.has(c)) return 'top';
        if (BOTTOM.has(c)) return 'bottom';
        if (c === 'shoe') return 'footwear';
        const y = Math.floor(i / N);
        return scalp.cells[i] && y <= 36 + bob ? 'head' : 'body';
    });
    // Attribute outline pixels to their nearest explicit material. Search only
    // original labels so outline ownership never depends on traversal order.
    const owners = regions.slice();
    source.cells.forEach((c, i) => {
        if (c !== 'ink') return;
        const x = i % N, y = Math.floor(i / N);
        let owner: Region = 'body', found = false;
        for (let radius = 1; radius <= 3 && !found; radius++) {
            for (let dy = -radius; dy <= radius && !found; dy++) {
                for (let dx = -radius; dx <= radius; dx++) {
                    if (Math.abs(dx) + Math.abs(dy) !== radius) continue;
                    const xx = x + dx, yy = y + dy;
                    if (xx < 0 || xx >= N || yy < 0 || yy >= N) continue;
                    const region = regions[yy * N + xx];
                    if (region) { owner = region; found = true; break; }
                }
            }
        }
        // At the frontal shoulder seam, shared ink belongs to the garment,
        // not to adjacent back hair. Otherwise changing hair erases one sleeve.
        if (view === 'front' && y >= 38 + bob && owner === 'head' &&
            [-N, -1, 1, N].some(d => regions[i + d] === 'top')) owner = 'top';
        owners[i] = owner;
    });
    const layers = { body, top, bottom, footwear, head, foreground };
    source.cells.forEach((c, i) => {
        if (!c) return;
        const owner = owners[i] || 'body';
        layers[owner].cells[i] = c;
        if (owner === 'top' || owner === 'bottom' || owner === 'footwear') {
            if (c !== 'ink') body.cells[i] = 'skin';
            else {
                const x = i % N, y = Math.floor(i / N);
                const outside = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]
                    .some(([xx, yy]) => xx < 0 || xx >= N || yy < 0 || yy >= N || !source.cells[yy * N + xx]);
                body.cells[i] = outside ? 'ink' : 'skin';
            }
        }
    });
    // Build a closed scalp under the independent head, then preserve posed anatomy.
    // Props remain separate overlays and are never interpreted as garment pixels.
    const anatomy = body.cells.slice();
    overlay(body, scalp);
    head.cells.forEach((c, i) => {
        if (!c || HAIR.has(c)) return;
        const y = Math.floor(i / N), x = left ? 63 - i % N : i % N;
        const eye = view === 'side' ? x >= 39 && x <= 41 && y >= 22 + bob && y <= 29 + bob
            : ((x >= 23 && x <= 28) || (x >= 35 && x <= 40)) && y >= 25 + bob && y <= 31 + bob;
        const mouth = view === 'side' ? x >= 41 && x <= 44 && y >= 30 + bob && y <= 32 + bob
            : x >= 29 && x <= 35 && y >= 31 + bob && y <= 35 + bob;
        if (view !== 'back' && (eye || mouth || c === 'blush')) body.cells[i] = c;
    });
    // Do not let the scalp bury sleeves/hands crossing the head in gesture poses.
    anatomy.forEach((c, i) => { if (c && !head.cells[i]) body.cells[i] = c; });
    return layers;
}
