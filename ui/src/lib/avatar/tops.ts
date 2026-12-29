/** Native v3 garments painted on posed masks over skin-only anatomy. */
import { N, Pixel } from './pixel';
import type { AvatarPalette } from '../pixel-avatar';
import type { BodyView, HumanLayers } from './foundation';

/** Every top owns its base fill; no constructor depends on an inherited shirt. */
export function topLayer(layers: HumanLayers, pal: AvatarPalette, view: BodyView): Pixel {
    const p = new Pixel(layers.body.palette);
    const kind = pal.outfitTop;
    if (kind === 'default') return layers.top;
    const mask = layers.top.cells;
    const torsoCells = mask.flatMap((c, i) => c && c !== 'ink' && i % N >= 26 && i % N <= 37 ? [i] : []);
    if (!torsoCells.length) return p;
    const ys = torsoCells.map(i => Math.floor(i / N));
    const y0 = Math.min(...ys), hem = Math.max(...ys);
    const xs = torsoCells.filter(i => Math.floor(i / N) >= y0 + 3).map(i => i % N);
    const anchors = xs.length ? xs : torsoCells.map(i => i % N);
    const x0 = Math.min(...anchors), x1 = Math.max(...anchors);
    const cx = Math.round((x0 + x1) / 2);
    const long = ['jacket', 'suit', 'sweater', 'hoodie', 'trench_coat', 'lab_coat'].includes(kind);
    // Keep the original articulated sleeve silhouette, including raised and bent arms.
    mask.forEach((c, i) => {
        if (!c) return;
        const x = i % N;
        if (kind === 'tank_top' && (x < x0 + 1 || x > x1 - 1)) return;
        const internal = c === 'ink' && [-N, -1, 1, N].every(d => mask[i + d]);
        p.cells[i] = c === 'ink' && !internal ? 'ink' : c === 'clothShade' ? 'clothShade' : 'white';
    });
    if (long) {
        layers.body.cells.forEach((c, i) => {
            const x = i % N, y = Math.floor(i / N);
            if (c !== 'skin' || layers.head.cells[i] || y < y0 || y > hem + 1 || x >= x0 && x <= x1) return;
            // Extend sleeves onto the actual forearm, never into empty scene space.
            const near = [-2 * N, -N, -2, -1, 1, 2, N, 2 * N].some(d => mask[i + d] && mask[i + d] !== 'ink');
            if (near) p.cells[i] = 'white';
        });
    }
    // Lab coats have their own white fabric, independent of the outfit swatch.
    if (kind === 'lab_coat') {
        p.cells = p.cells.map(c => c === 'white' ? '#faf9fc' : c === 'clothShade' ? '#c4c3cb' : c);
    }
    // All detail primitives are clipped to garment pixels, not drawn across hands.
    const detail = new Pixel(p.palette);
    const line = (points: number[][], color = 'clothShade'): void => detail.line(points, color);
    const rect = (x: number, y: number, w: number, h: number, color = 'clothShade'): void => detail.rect(x, y, w, h, color);
    const front = view === 'front';
    // Profile garments show one shoulder, one side seam and a narrow chest edge.
    // Never stamp two frontal lapels/pockets onto a sideways torso.
    if (view === 'side') {
        const edge = x1;
        if (['shirt', 'polo', 'jacket', 'suit', 'trench_coat', 'lab_coat'].includes(kind)) {
            line([[edge - 2, y0 + 1], [edge, y0 + 4]]);
            line([[edge, y0 + 4], [edge, hem - 1]]);
            if (kind === 'suit') rect(edge, y0 + 5, 1, 3, pal.tieColor || pal.accent);
        }
        if (kind === 'hoodie') line([[x0 + 1, y0 + 1], [x0 + 2, y0 + 5], [edge - 1, y0 + 3]]);
        if (kind === 'sweater') line([[x0 + 1, y0 + 2], [edge - 1, y0 + 2]]);
        if (kind === 'utility_vest') rect(edge - 2, hem - 4, 2, 2, 'accent');
        if (kind === 'apron') rect(edge - 1, y0 + 4, 2, hem - y0 - 3, 'accent');
        line([[x0 + 1, hem - 1], [edge - 1, hem - 1]]);
    } else switch (kind) {
        case 'shirt':
            if (front) {
                line([[cx - 3, y0 + 1], [cx, y0 + 4], [cx + 3, y0 + 1]]);
                line([[cx, y0 + 4], [cx, hem - 1]]);
                for (let y = y0 + 6; y < hem; y += 3) rect(cx + 1, y, 1, 1, 'accent');
            }
            break;
        case 'polo':
            if (front) {
                line([[cx - 3, y0 + 1], [cx - 1, y0 + 4], [cx, y0 + 2], [cx + 2, y0 + 4], [cx + 3, y0 + 1]], 'accent');
                line([[cx, y0 + 3], [cx, y0 + 7]]);
            }
            break;
        case 'tank_top':
            line([[x0 + 2, y0 + 1], [cx, y0 + 5], [x1 - 2, y0 + 1]]);
            break;
        case 'sweater':
            line([[x0 + 2, y0 + 2], [x1 - 2, y0 + 2]]);
            line([[x0, hem - 1], [x1, hem - 1]]);
            for (let x = x0 + 1; x < x1; x += 2) rect(x, hem - 2, 1, 2);
            break;
        case 'hoodie':
            line([[x0 + 1, y0 + 1], [cx, y0 + 5], [x1 - 1, y0 + 1]]);
            if (front) {
                line([[cx - 2, y0 + 3], [cx - 2, y0 + 7]], 'accent');
                line([[cx + 2, y0 + 3], [cx + 2, y0 + 7]], 'accent');
                line([[cx - 4, hem - 4], [cx - 3, hem - 1], [cx + 3, hem - 1], [cx + 4, hem - 4], [cx - 4, hem - 4]]);
            } else line([[x0 + 2, y0 + 2], [cx, y0 + 7], [x1 - 2, y0 + 2]]);
            break;
        case 'jacket':
        case 'suit':
        case 'trench_coat':
        case 'lab_coat':
            if (front) {
                rect(cx - 1, y0 + 2, 3, hem - y0 - 1, pal.shirtColor || '#faf9fc');
                line([[cx - 4, y0 + 1], [cx - 2, y0 + 6], [cx, y0 + 8]]);
                line([[cx + 4, y0 + 1], [cx + 2, y0 + 6], [cx, y0 + 8]]);
                if (kind === 'suit') line([[cx, y0 + 4], [cx, hem - 2]], pal.tieColor || pal.accent);
                else line([[cx, y0 + 8], [cx, hem]], 'ink');
                rect(x0 + 1, hem - 4, 3, 1);
                rect(x1 - 3, hem - 4, 3, 1);
                if (kind === 'lab_coat') rect(x1 - 3, y0 + 6, 3, 2, 'accent');
            } else line([[cx, y0 + 5], [cx, hem - 1]]);
            break;
        case 'utility_vest':
            if (front) {
                line([[cx, y0 + 2], [cx, hem]], 'ink');
                for (const x of [x0 + 1, x1 - 3]) {
                    rect(x, y0 + 5, 3, 3, 'accent');
                    rect(x, hem - 4, 3, 3, 'clothShade');
                }
            } else rect(x0 + 1, y0 + 6, x1 - x0 - 1, 2, 'accent');
            break;
        case 'apron':
            if (front) {
                rect(x0 + 2, y0 + 3, Math.max(1, x1 - x0 - 3), hem - y0 - 2, 'accent');
                rect(cx - 2, hem - 4, 4, 2, pal.shirtColor || '#faf9fc');
            } else {
                line([[x0, y0 + 3], [x1, hem - 2]], 'accent');
                line([[x1, y0 + 3], [x0, hem - 2]], 'accent');
            }
            break;
    }
    detail.cells.forEach((c, i) => { if (c && p.cells[i] && p.cells[i] !== 'ink') p.cells[i] = c; });
    if (kind === 'trench_coat' || kind === 'lab_coat' || kind === 'apron' && view !== 'back') {
        const end = Math.min(58, hem + (kind === 'apron' ? 4 : 7));
        const coat = new Pixel(p.palette);
        coat.shape([[x0, hem - 1], [x1, hem - 1], [x1 + 2, end], [x0 - 2, end]], kind === 'apron' ? 'accent' : kind === 'lab_coat' ? '#faf9fc' : 'white');
        if (view === 'front') coat.line([[cx, hem], [cx, end - 1]], 'clothShade');
        else coat.line([[x0, end - 1], [x1, end - 1]], 'clothShade');
        coat.cells.forEach((c, i) => {
            if (c && !layers.head.cells[i] && !layers.foreground.cells[i]) p.cells[i] = c;
        });
    }
    return p;
}
