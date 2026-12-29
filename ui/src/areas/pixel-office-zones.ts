/**
 * Hand-tuned zone presets for the generated office, one per capacity.
 *
 * These ARE the benchmark for the auto layout: the ten rooms were painted by
 * hand in Setup > Working Areas (areas AUTO_1..AUTO_10, 2026-11-17) and every
 * value here comes straight from those saved scenes. The structure (tiles,
 * props, seat anchors) matched the generator exactly, so only what was painted
 * is stored: the rest spots and any extra blocked tile on top of the raised
 * wall-face rule in pixel-office.ts.
 *
 * Retuning: paint the zones again on those ten areas, then read the rows back
 * and replace this table. Never hand-patch one capacity in isolation - the
 * capacities share furniture, and a spot that only exists in one variant is
 * how a preset silently drifts from the generator.
 */
export type OfficeRestSpot = {
    x: number;
    y: number;
    facing: 'up' | 'down' | 'left' | 'right';
    animType: 'sit' | 'idle' | 'sleeping';
};

export type OfficeZonePreset = {
    /** One resident per spot, each with the pose and facing it was painted with. */
    rest: OfficeRestSpot[];
    /** Tiles the tuner blocked that the wall-face rule does not cover. */
    blocked: Array<[number, number]>;
};

export const OFFICE_ZONE_PRESETS: Record<number, OfficeZonePreset> = {
    1: {
        rest: [
            { x: 10, y: 15, facing: 'down', animType: 'sit' },
        ],
        blocked: [],
    },
    2: {
        rest: [
            { x: 18, y: 15, facing: 'down', animType: 'sit' },
            { x: 19, y: 15, facing: 'down', animType: 'sit' },
        ],
        blocked: [[18, 16]],
    },
    3: {
        rest: [
            { x: 23, y: 16, facing: 'down', animType: 'sit' },
            { x: 24, y: 16, facing: 'down', animType: 'sit' },
            { x: 23, y: 5, facing: 'right', animType: 'sit' },
            { x: 23, y: 7, facing: 'right', animType: 'sit' },
            { x: 28, y: 5, facing: 'left', animType: 'sit' },
            { x: 28, y: 7, facing: 'left', animType: 'sit' },
        ],
        blocked: [],
    },
    4: {
        rest: [
            { x: 23, y: 16, facing: 'down', animType: 'sit' },
            { x: 24, y: 16, facing: 'down', animType: 'sit' },
            { x: 26, y: 20, facing: 'left', animType: 'sit' },
            { x: 26, y: 21, facing: 'left', animType: 'sit' },
            { x: 28, y: 5, facing: 'left', animType: 'sit' },
            { x: 28, y: 7, facing: 'left', animType: 'sit' },
            { x: 23, y: 5, facing: 'right', animType: 'sit' },
            { x: 23, y: 7, facing: 'right', animType: 'sit' },
        ],
        blocked: [],
    },
    5: {
        rest: [
            { x: 23, y: 16, facing: 'down', animType: 'sit' },
            { x: 24, y: 16, facing: 'down', animType: 'sit' },
            { x: 26, y: 20, facing: 'left', animType: 'sit' },
            { x: 26, y: 21, facing: 'left', animType: 'sit' },
            { x: 28, y: 5, facing: 'left', animType: 'sit' },
            { x: 28, y: 7, facing: 'left', animType: 'sit' },
            { x: 23, y: 5, facing: 'right', animType: 'sit' },
            { x: 23, y: 7, facing: 'right', animType: 'sit' },
        ],
        blocked: [],
    },
    6: {
        rest: [
            { x: 23, y: 16, facing: 'down', animType: 'sit' },
            { x: 24, y: 16, facing: 'down', animType: 'sit' },
            { x: 26, y: 20, facing: 'left', animType: 'sit' },
            { x: 26, y: 21, facing: 'left', animType: 'sit' },
            { x: 28, y: 5, facing: 'left', animType: 'sit' },
            { x: 28, y: 7, facing: 'left', animType: 'sit' },
            { x: 23, y: 5, facing: 'right', animType: 'sit' },
            { x: 23, y: 7, facing: 'right', animType: 'sit' },
        ],
        blocked: [],
    },
    7: {
        rest: [
            { x: 34, y: 17, facing: 'down', animType: 'sit' },
            { x: 35, y: 17, facing: 'down', animType: 'sit' },
            { x: 36, y: 17, facing: 'down', animType: 'sit' },
            { x: 33, y: 17, facing: 'down', animType: 'sit' },
            { x: 2, y: 7, facing: 'right', animType: 'sit' },
            { x: 2, y: 8, facing: 'right', animType: 'sit' },
            { x: 16, y: 7, facing: 'right', animType: 'sit' },
            { x: 16, y: 8, facing: 'right', animType: 'sit' },
            { x: 32, y: 24, facing: 'right', animType: 'sit' },
            { x: 32, y: 25, facing: 'right', animType: 'sit' },
            { x: 40, y: 21, facing: 'left', animType: 'sit' },
            { x: 40, y: 22, facing: 'left', animType: 'sit' },
            { x: 40, y: 23, facing: 'left', animType: 'sit' },
            { x: 40, y: 24, facing: 'left', animType: 'sit' },
            { x: 39, y: 5, facing: 'left', animType: 'sit' },
            { x: 39, y: 7, facing: 'left', animType: 'sit' },
            { x: 39, y: 9, facing: 'left', animType: 'sit' },
            { x: 33, y: 5, facing: 'right', animType: 'sit' },
            { x: 33, y: 7, facing: 'right', animType: 'sit' },
            { x: 33, y: 9, facing: 'right', animType: 'sit' },
        ],
        blocked: [],
    },
    8: {
        rest: [
            { x: 39, y: 5, facing: 'left', animType: 'sit' },
            { x: 39, y: 7, facing: 'left', animType: 'sit' },
            { x: 39, y: 9, facing: 'left', animType: 'sit' },
            { x: 40, y: 22, facing: 'left', animType: 'sit' },
            { x: 40, y: 23, facing: 'left', animType: 'sit' },
            { x: 40, y: 24, facing: 'left', animType: 'sit' },
            { x: 40, y: 25, facing: 'left', animType: 'sit' },
            { x: 33, y: 18, facing: 'down', animType: 'sit' },
            { x: 34, y: 18, facing: 'down', animType: 'sit' },
            { x: 35, y: 18, facing: 'down', animType: 'sit' },
            { x: 36, y: 18, facing: 'down', animType: 'sit' },
            { x: 32, y: 25, facing: 'right', animType: 'sit' },
            { x: 32, y: 26, facing: 'right', animType: 'sit' },
            { x: 2, y: 7, facing: 'right', animType: 'sit' },
            { x: 2, y: 8, facing: 'right', animType: 'sit' },
            { x: 16, y: 7, facing: 'right', animType: 'sit' },
            { x: 16, y: 8, facing: 'right', animType: 'sit' },
            { x: 33, y: 5, facing: 'right', animType: 'sit' },
            { x: 33, y: 7, facing: 'right', animType: 'sit' },
            { x: 33, y: 9, facing: 'right', animType: 'sit' },
        ],
        blocked: [],
    },
    9: {
        rest: [
            { x: 39, y: 5, facing: 'left', animType: 'sit' },
            { x: 39, y: 7, facing: 'left', animType: 'sit' },
            { x: 39, y: 9, facing: 'left', animType: 'sit' },
            { x: 40, y: 23, facing: 'left', animType: 'sit' },
            { x: 40, y: 24, facing: 'left', animType: 'sit' },
            { x: 40, y: 25, facing: 'left', animType: 'sit' },
            { x: 40, y: 26, facing: 'left', animType: 'sit' },
            { x: 2, y: 7, facing: 'right', animType: 'sit' },
            { x: 2, y: 8, facing: 'right', animType: 'sit' },
            { x: 16, y: 7, facing: 'right', animType: 'sit' },
            { x: 16, y: 8, facing: 'right', animType: 'sit' },
            { x: 32, y: 26, facing: 'right', animType: 'sit' },
            { x: 32, y: 27, facing: 'right', animType: 'sit' },
            { x: 33, y: 19, facing: 'down', animType: 'sit' },
            { x: 34, y: 19, facing: 'down', animType: 'sit' },
            { x: 35, y: 19, facing: 'down', animType: 'sit' },
            { x: 36, y: 19, facing: 'down', animType: 'sit' },
            { x: 33, y: 5, facing: 'right', animType: 'sit' },
            { x: 33, y: 7, facing: 'right', animType: 'sit' },
            { x: 33, y: 9, facing: 'right', animType: 'sit' },
        ],
        blocked: [],
    },
    10: {
        rest: [
            { x: 2, y: 7, facing: 'right', animType: 'sit' },
            { x: 2, y: 8, facing: 'right', animType: 'sit' },
            { x: 16, y: 7, facing: 'right', animType: 'sit' },
            { x: 16, y: 8, facing: 'right', animType: 'sit' },
            { x: 33, y: 5, facing: 'right', animType: 'sit' },
            { x: 33, y: 7, facing: 'right', animType: 'sit' },
            { x: 33, y: 9, facing: 'right', animType: 'sit' },
            { x: 32, y: 27, facing: 'right', animType: 'sit' },
            { x: 32, y: 28, facing: 'right', animType: 'sit' },
            { x: 40, y: 24, facing: 'left', animType: 'sit' },
            { x: 40, y: 25, facing: 'left', animType: 'sit' },
            { x: 40, y: 27, facing: 'left', animType: 'sit' },
            { x: 40, y: 26, facing: 'left', animType: 'sit' },
            { x: 33, y: 20, facing: 'down', animType: 'sit' },
            { x: 34, y: 20, facing: 'down', animType: 'sit' },
            { x: 35, y: 20, facing: 'down', animType: 'sit' },
            { x: 36, y: 20, facing: 'down', animType: 'sit' },
            { x: 39, y: 5, facing: 'left', animType: 'sit' },
            { x: 39, y: 7, facing: 'left', animType: 'sit' },
            { x: 39, y: 9, facing: 'left', animType: 'sit' },
        ],
        blocked: [],
    },
};
