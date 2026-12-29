/** Footwear uses posed shoe pixels, never a bounding rectangle spanning both feet. */
import { N, type Pixel } from './pixel';
import type { AvatarPalette } from '../pixel-avatar';

/** Recolor each foot and extend cuffs only over existing leg material above it. */
export function dressFeet(p: Pixel, kind: AvatarPalette['boots'], pal: AvatarPalette): void {
    if (kind === 'default') return;
    const source = p.cells.slice();
    const visited = new Set<number>();
    const legs = new Set(['pants', 'pantsShade', 'skin', 'metal']);
    for (let seed = 0; seed < source.length; seed++) {
        if (source[seed] !== 'shoe' || visited.has(seed)) continue;
        const queue = [seed], component: number[] = [];
        while (queue.length) {
            const i = queue.pop()!;
            if (visited.has(i) || source[i] !== 'shoe') continue;
            visited.add(i); component.push(i);
            const x = i % N, y = Math.floor(i / N);
            if (x > 0) queue.push(i - 1);
            if (x < 63) queue.push(i + 1);
            if (y > 0) queue.push(i - N);
            if (y < 63) queue.push(i + N);
        }
        const xs = component.map(i => i % N), ys = component.map(i => Math.floor(i / N));
        const x0 = Math.min(...xs), x1 = Math.max(...xs), bottom = Math.max(...ys);
        // A sole follows each column's actual foot profile, even on a raised foot.
        const columns = new Map<number, { top: number; bottom: number }>();
        for (const i of component) {
            const x = i % N, y = Math.floor(i / N), col = columns.get(x);
            columns.set(x, { top: Math.min(y, col?.top ?? y), bottom: Math.max(y, col?.bottom ?? y) });
        }
        for (const i of component) {
            const x = i % N, y = Math.floor(i / N), col = columns.get(x)!;
            if (kind === 'barefoot') p.cells[i] = 'skin';
            else if (kind === 'sandals') p.cells[i] = y === col.bottom || x === Math.round((x0 + x1) / 2) ? 'shoe' : 'skin';
            else if (kind === 'sneakers') p.cells[i] = y === col.bottom ? pal.shirtColor || '#e1e5e9' : 'shoe';
            else if (kind === 'dress_shoes') p.cells[i] = y === col.top && x > x0 && x < x1 ? 'clothShade' : 'shoe';
            else if (kind === 'heels') p.cells[i] = y === bottom && x > x0 + 1 && x < x1 - 1 ? null : 'shoe';
        }
        if (kind !== 'boots' && kind !== 'heavy_boots') continue;
        const height = kind === 'heavy_boots' ? 5 : 3;
        // Find ankle columns independently. Empty space and ink stop propagation:
        // cuffs cannot bridge two legs, fill a stride gap, or float beside a shin.
        for (const [x, col] of columns) {
            let yy = col.top - 1;
            if (source[yy * N + x] === 'ink') yy--;
            for (let step = 0; step < height && yy >= 0; step++, yy--) {
                const i = yy * N + x;
                if (!legs.has(source[i] || '')) break;
                p.cells[i] = step === height - 1 ? 'ink' : 'shoe';
                if (kind === 'heavy_boots' && step === 1 && x % 2 === 0) p.cells[i] = pal.buckleColor || pal.accent;
            }
        }
    }
}
