/**
 * Robot base sprite (front-facing, neutral).
 *
 * Copied from the approved prototype temp/avatar-rework/v3/contour-64.cjs without
 * geometry changes, including the final bilateral mirror that makes the mechanical
 * shell symmetric while the chest controls and ID badge stay deliberately asymmetric.
 */

import { N, Pixel, type SemPalette } from './pixel';
import { ROBOT_BASE } from './palette';

export function robot(overrides: SemPalette = {}): Pixel {
    const p = new Pixel({ ...ROBOT_BASE, ...overrides });
    for (const x of [23, 34]) {
        p.shape([[x, 48], [x + 6, 48], [x + 6, 55], [x + 7, 56], [x - 1, 56], [x, 54]], 'metal');
        p.shape([[x - 1, 55], [x + 6, 55], [x + 8, 58], [x + 8, 61], [x - 2, 61], [x - 2, 58]], 'white');
        p.rect(x - 1, 59, 8, 2, 'shade');
        p.rect(x - 1, 58, 8, 1, 'dark');
    }
    // Arms and separate gloves.
    for (const x of [17, 42]) {
        p.shape([[x, 41], [x + 4, 41], [x + 4, 45], [x + 5, 47], [x, 47]], 'metal');
        p.shape([[x - 1, 45], [x + 4, 45], [x + 4, 49], [x - 1, 49]], 'white');
        p.shape([[x - 2, 48], [x + 4, 48], [x + 5, 50], [x + 5, 53], [x + 3, 54], [x, 54], [x - 2, 52]], 'dark');
        p.line([[x + 2, 51], [x + 2, 54]], 'ink');
    }
    p.shape([[24, 36], [40, 36], [42, 41], [41, 50], [38, 52], [26, 52], [23, 50], [22, 41]], 'white');
    p.poly([[23, 46], [25, 48], [27, 51], [26, 52], [23, 50]], 'shade');
    p.poly([[41, 46], [39, 48], [37, 51], [39, 52], [42, 49]], 'shade');
    p.shape([[28, 50], [36, 50], [36, 53], [34, 54], [30, 54], [28, 53]], 'shade');
    p.shape([[18, 36], [24, 36], [24, 40], [23, 42], [16, 42], [16, 39]], 'shade');
    p.shape([[40, 36], [46, 36], [48, 39], [48, 42], [41, 42], [40, 40]], 'shade');
    p.shape([[28, 35], [36, 35], [36, 37], [28, 37]], 'metal');
    p.shape([[26, 40], [31, 40], [31, 48], [26, 48]], 'metal');
    p.shape([[27, 41], [29, 41], [29, 43], [27, 43]], 'blue');
    p.shape([[27, 45], [29, 45], [29, 47], [27, 47]], 'red');
    p.shape([[35, 37], [37, 37], [37, 41], [35, 41]], 'white');
    p.shape([[34, 41], [39, 41], [39, 46], [34, 46]], 'orange');
    p.rect(35, 42, 3, 3, 'white');
    // Ear pods behind the independently outlined shell.
    p.shape([[16, 21], [19, 21], [19, 30], [16, 30], [15, 28], [15, 23]], 'shade');
    p.shape([[45, 21], [48, 21], [49, 23], [49, 28], [48, 30], [45, 30]], 'shade');
    p.shape([[24, 12], [40, 12], [44, 15], [46, 19], [46, 30], [43, 34], [39, 36], [25, 36], [21, 34], [18, 30], [18, 20], [20, 16]], 'white');
    p.poly([[18, 21], [21, 21], [21, 30], [24, 33], [25, 35], [22, 34], [19, 31]], 'shade');
    p.poly([[43, 21], [46, 21], [46, 30], [42, 34], [39, 35], [40, 33], [43, 30]], 'shade');
    p.shape([[25, 12], [39, 12], [39, 16], [37, 17], [27, 17], [25, 16]], 'shade');
    p.shape([[21, 23], [43, 23], [44, 24], [44, 28], [43, 29], [21, 29], [20, 28], [20, 24]], 'blue');
    p.shape([[28, 10], [36, 10], [36, 13], [28, 13]], 'shade');
    p.shape([[31, 5], [33, 5], [33, 10], [31, 10]], 'metal');
    p.shape([[30, 2], [34, 2], [34, 5], [30, 5]], 'orange');
    // Bilateral mechanical geometry about x=31.5. Chest controls and ID badge
    // are deliberately asymmetric functional details, not body geometry.
    const original = p.cells.slice();
    for (let y = 0; y < N; y++) {
        for (let x = 0; x < N / 2; x++) p.cells[y * N + (N - 1 - x)] = original[y * N + x];
    }
    for (let y = 37; y <= 48; y++) {
        for (let x = 26; x <= 39; x++) p.cells[y * N + x] = original[y * N + x];
    }
    return p;
}
