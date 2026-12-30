import { sortedCopy } from '../array-order';
/** Close pixel-sized raster gaps without bridging limbs or smoothing silhouettes. */
import { N, type Pixel } from './pixel';

function pixelNeighbors(i: number): number[] {
    const x = i % N, y = Math.floor(i / N);
    return [x > 0 ? i - 1 : -1, x < N - 1 ? i + 1 : -1, y > 0 ? i - N : -1, y < N - 1 ? i + N : -1].filter(j => j >= 0);
}

export function closeRasterGaps(p: Pixel, minY = 0): void {
    const before = p.cells.slice();
    const seen = new Set<number>();
    const color = (border: number[]): string => {
        const counts = new Map<string, number>();
        for (const i of border) {
            const c = before[i];
            if (c && c !== 'ink') counts.set(c, (counts.get(c) || 0) + 1);
        }
        return sortedCopy(counts, (a, b) => b[1] - a[1])[0]?.[0] || 'ink';
    };
    for (let seed = 0; seed < before.length; seed++) {
        if (before[seed] || seen.has(seed)) continue;
        const queue = [seed], region: number[] = [], border = new Set<number>();
        let outside = false;
        while (queue.length) {
            const i = queue.pop()!;
            if (seen.has(i)) continue;
            seen.add(i); region.push(i);
            const x = i % N, y = Math.floor(i / N);
            if (x === 0 || x === N - 1 || y === 0 || y === N - 1) outside = true;
            for (const j of pixelNeighbors(i)) {
                if (before[j]) border.add(j);
                else if (!seen.has(j)) queue.push(j);
            }
        }
        // Only enclosed pinholes. Large negative spaces and open calf gaps stay.
        if (!outside && region.length <= 4 && region.every(i => Math.floor(i / N) >= minY)) {
            const fill = color([...border]);
            for (const i of region) p.cells[i] = fill;
        }
    }
    // One-cell notches from rasterized polygon joins have three occupied sides.
    // Keep the leg separator untouched, even when the feet nearly meet.
    for (let i = N; i < before.length - N; i++) {
        if (before[i]) continue;
        const x = i % N, y = Math.floor(i / N);
        if (x === 0 || x === N - 1 || y < minY || y >= 53 && x >= 29 && x <= 34) continue;
        const border = pixelNeighbors(i).filter(j => before[j]);
        if (border.length === 3) p.cells[i] = 'ink';
    }
}
