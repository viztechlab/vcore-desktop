/** Native v3 bottoms use articulated trouser guides, not a rectangle around skin. */
import { N, Pixel } from './pixel';
import type { AvatarPalette } from '../pixel-avatar';
import type { BodyView, HumanLayers } from './foundation';

export function bottomLayer(layers: HumanLayers, guide: HumanLayers, kind: AvatarPalette['pants'], view: BodyView): Pixel {
    if (kind === 'default') return layers.bottom;
    const p = new Pixel(layers.body.palette);
    const mask = guide.bottom.cells;
    const cells = mask.flatMap((c, i) => c && c !== 'ink' ? [i] : []);
    if (!cells.length) return p;
    const hip = Math.min(...cells.map(i => Math.floor(i / N)));
    const footCells = guide.footwear.cells.flatMap((c, i) => c === 'shoe' ? [Math.floor(i / N)] : []);
    const ankle = footCells.length ? Math.min(...footCells) : 60;
    const knee = Math.round((hip + ankle) / 2);
    mask.forEach((c, i) => {
        if (!c) return;
        const y = Math.floor(i / N);
        if (kind === 'shorts' && y > knee) return;
        p.cells[i] = c === 'ink' ? 'ink' : 'pants';
    });
    if (kind === 'skirt') {
        // Preserve the approved female skirt when available; otherwise build a
        // compact A-line lap around the articulated hips, without widening feet.
        const skirt = layers.bottom.cells;
        const ys = skirt.flatMap((c, i) => c && c !== 'ink' ? [Math.floor(i / N)] : []);
        const skirtEnd = ys.length ? Math.max(...ys) : 60;
        if (skirtEnd <= 56) {
            p.cells = skirt.slice();
        } else {
            p.cells.fill(null);
            const upper = cells.filter(i => Math.floor(i / N) <= hip + 2);
            const xs = upper.map(i => i % N);
            const x0 = Math.min(...xs), x1 = Math.max(...xs);
            const hem = Math.min(57, knee + 2);
            // Include the waistband contour row, not just the first filled trouser
            // row. Otherwise skirt clipping removes the old waistband and leaves
            // a transparent horizontal strip between the shirt and skirt.
            p.shape([[x0, hip - 1], [x1, hip - 1], [x1 + 2, hem], [x0 - 2, hem]], 'pants');
        }
        // Pleats are clipped to the skirt so no line crosses a seated leg gap.
        p.cells.forEach((c, i) => {
            const x = i % N, y = Math.floor(i / N);
            if (c === 'pants' && y > hip + 2 && x % 4 === 0) p.cells[i] = 'pantsShade';
        });
        return p;
    }
    // Seams and cuffs follow each occupied row/run rather than fixed screen X.
    for (let y = hip + 1; y < N; y++) {
        const runs: [number, number][] = [];
        let start = -1;
        for (let x = 0; x <= N; x++) {
            const inside = x < N && p.cells[y * N + x] === 'pants';
            if (inside && start < 0) start = x;
            if (!inside && start >= 0) { runs.push([start, x - 1]); start = -1; }
        }
        for (const [x0, x1] of runs) {
            const width = x1 - x0 + 1;
            if (kind === 'suit' && width >= 3) p.dot(Math.round((x0 + x1) / 2), y, 'pantsShade');
            if (kind === 'cargo' && y >= knee - 2 && y <= knee && width >= 3) {
                for (let x = x0 + 1; x <= Math.min(x1 - 1, x0 + 3); x++) p.dot(x, y, 'pantsShade');
            }
            if (kind === 'shorts' && y === knee) {
                for (let x = x0; x <= x1; x++) p.dot(x, y, 'pantsShade');
            }
            if (kind === 'slim' && width >= 3) p.dot(view === 'side' ? x0 : x1, y, 'pantsShade');
        }
    }
    return p;
}
