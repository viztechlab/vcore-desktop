/**
 * Pixel buffer for the v3 avatar painter.
 *
 * This class is the approved prototype buffer (temp/avatar-rework/v3/contour-64.cjs)
 * moved into the app unchanged. Cell colours are SEMANTIC NAMES ("skin", "hair",
 * "shoe"...) that are resolved to hex at the very end, which is what lets one set of
 * geometry serve every palette.
 */

export const N = 64;

export type SemPalette = Record<string, string>;

export class Pixel {
    palette: SemPalette;
    cells: (string | null)[];

    constructor(palette: SemPalette) {
        this.palette = palette;
        this.cells = Array<string | null>(N * N).fill(null);
    }

    dot(x: number, y: number, c: string): void {
        if (x >= 0 && y >= 0 && x < N && y < N) this.cells[y * N + x] = c;
    }

    rect(x: number, y: number, w: number, h: number, c: string): void {
        for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) this.dot(i, j, c);
    }

    poly(points: number[][], c: string): void {
        // Scanline fill. The prototype tested EVERY canvas pixel against EVERY
        // edge (4096 x N tests per polygon) and it was 78% of a v3 frame after
        // profiling. Same even-odd rule, computed once per ROW: crossings are
        // sorted, then one pass right-to-left keeps the "odd count to my right"
        // test exact while touching each x once.
        if (points.length < 3) return;
        const crossings: number[] = [];
        for (let y = 0; y < N; y++) {
            const sy = y + 0.5;
            crossings.length = 0;
            for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
                const [a, b] = points[i];
                const [d, e] = points[j];
                if ((b > sy) !== (e > sy)) {
                    crossings.push(((d - a) * (sy - b)) / (e - b) + a);
                }
            }
            const n = crossings.length;
            if (!n) continue;
            crossings.sort((m, o) => m - o);
            let k = n;
            for (let x = N - 1; x >= 0; x--) {
                const px = x + 0.5;
                while (k > 0 && crossings[k - 1] > px) k -= 1;
                if ((n - k) & 1) this.cells[y * N + x] = c;
            }
        }
    }

    line(points: number[][], c: string): void {
        for (let k = 1; k < points.length; k++) {
            let [x, y] = points[k - 1];
            const [a, b] = points[k];
            const dx = Math.abs(a - x);
            const dy = -Math.abs(b - y);
            const sx = x < a ? 1 : -1;
            const sy = y < b ? 1 : -1;
            let err = dx + dy;
            for (;;) {
                this.dot(x, y, c);
                if (x === a && y === b) break;
                const e = 2 * err;
                if (e >= dy) {
                    err += dy;
                    x += sx;
                }
                if (e <= dx) {
                    err += dx;
                    y += sy;
                }
            }
        }
    }

    /** Filled polygon plus a 1 px outline along the same contour. */
    shape(points: number[][], fill: string): void {
        this.poly(points, fill);
        this.line([...points, points[0]], 'ink');
    }

    /** Erase a rectangle (inclusive bounds). */
    clearRect(x0: number, y0: number, x1: number, y1: number): void {
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                if (x >= 0 && y >= 0 && x < N && y < N) this.cells[y * N + x] = null;
            }
        }
    }

    /**
     * Add a PART onto existing art.
     *
     * Same scanline fill as `poly`, but the 1 px outline is only drawn where the new
     * part meets empty space. Where it touches the body the parts fuse into one
     * silhouette with no double outline, which is what keeps an attached arm or a
     * seated leg looking like one sprite instead of a sticker.
     */
    attach(points: number[][], fill: string): void {
        const before = this.cells.slice();
        this.poly(points, fill);
        const added: number[] = [];
        for (let y = 0; y < N; y++) {
            for (let x = 0; x < N; x++) {
                const i = y * N + x;
                if (!this.cells[i] || before[i]) continue;
                for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
                    const nx = x + dx;
                    const ny = y + dy;
                    if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
                    if (!this.cells[ny * N + nx]) added.push(ny * N + nx);
                }
            }
        }
        for (const j of added) if (!this.cells[j]) this.cells[j] = 'ink';
    }

    /** Translate every filled cell (body sway). */
    shift(dx: number, dy: number): void {
        if (!dx && !dy) return;
        const src = this.cells.slice();
        this.cells.fill(null);
        for (let y = 0; y < N; y++) {
            for (let x = 0; x < N; x++) {
                const c = src[y * N + x];
                if (c) this.dot(x + dx, y + dy, c);
            }
        }
    }

    /** `'y,x'` -> hex, the shape the v2 renderer already consumes. */
    toMap(): Map<string, string> {
        const map = new Map<string, string>();
        for (let i = 0; i < this.cells.length; i++) {
            const name = this.cells[i];
            if (!name) continue;
            // Magenta marks a palette slot that was never supplied - loud on purpose.
            map.set(`${Math.floor(i / N)},${i % N}`, resolve(this.palette, name));
        }
        return map;
    }

    /** RGBA bytes, for the offline PNG harness only. */
    raw(): Uint8Array {
        const b = new Uint8Array(N * N * 4);
        this.cells.forEach((name, i) => {
            if (!name) return;
            const v = resolve(this.palette, name);
            b[i * 4] = parseInt(v.slice(1, 3), 16);
            b[i * 4 + 1] = parseInt(v.slice(3, 5), 16);
            b[i * 4 + 2] = parseInt(v.slice(5, 7), 16);
            b[i * 4 + 3] = 255;
        });
        return b;
    }
}

/** A cell holds either a palette slot name or a literal #rrggbb colour. */
function resolve(palette: SemPalette, name: string): string {
    if (/^#[0-9a-fA-F]{6}$/.test(name)) return name;
    return palette[name] ?? '#ff00ff';
}
