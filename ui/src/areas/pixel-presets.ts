import type { CustomShape, FloorZone, Prop, SceneDescriptor } from './pixel-scene';

type AddPropFn = (
    type: Prop['type'],
    x: number,
    y: number,
    width?: number,
    height?: number,
    role?: Prop['role'],
    facing?: Prop['facing'],
    solid?: boolean,
    variant?: number,
    color?: string,
    shapes?: CustomShape[],
) => Prop;

function makePropAdder(props: Prop[], walkableMask: boolean[][]): AddPropFn {
    return (
        type,
        x,
        y,
        width = 1,
        height = 1,
        role = 'decor',
        facing = 'front',
        solid = true,
        variant,
        color,
        shapes,
    ) => {
        const prop: Prop = {
            type, x, y, width, height, role, facing,
            ...(variant !== undefined ? { variant } : {}),
            ...(color ? { color } : {}),
            ...(shapes ? { shapes } : {}),
        };
        props.push(prop);
        if (solid) {
            for (let dy = 0; dy < height; dy++) {
                for (let dx = 0; dx < width; dx++) {
                    if (walkableMask[y + dy]?.[x + dx] !== undefined) walkableMask[y + dy][x + dx] = false;
                }
            }
        }
        return prop;
    };
}

function applyLiquidBlocking(zones: FloorZone[], walkableMask: boolean[][], cols: number, rows: number) {
    const liquid = Array.from({ length: rows }, () => Array<boolean>(cols).fill(false));
    for (const z of zones) {
        const blocks = z.surface === 'pool' || z.surface === 'water' || z.surface === 'sky';
        for (let y = z.y; y < z.y + z.height; y++) {
            for (let x = z.x; x < z.x + z.width; x++) {
                if (liquid[y]?.[x] !== undefined) liquid[y][x] = blocks;
            }
        }
    }
    for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
            if (liquid[y][x]) walkableMask[y][x] = false;
        }
    }
}

/**
 * Rooftop / sky garden preset (1-10 seats).
 * Open-air sky backdrop with drifting clouds, panoramic glass railings,
 * stepped concrete parapets, solar array, glass greenhouse, planter boxes,
 * fountain garden, open-air work deck, and sunset lounge.
 */
export function generateRooftopScene(agentCount: number): SceneDescriptor {
    const count = Math.max(1, Math.min(10, Number.isFinite(agentCount) ? Math.floor(agentCount) : 6));
    const cols = 42;
    const deskRows = Math.ceil(count / 3);
    const workTop = 14;
    const rows = Math.max(29, workTop + deskRows * 6 + 3);

    const tiles: SceneDescriptor['tiles'] = Array.from({ length: rows }, (_, y) =>
        Array.from({ length: cols }, (_cell, x) => {
            if (y < 3 || x === 0 || x === cols - 1) return { type: 'empty' };
            if (x === 1 || x === cols - 2) return { type: 'parapet_v' };
            if (y === 3 || y === rows - 1) return { type: 'parapet_h' };
            return { type: 'floor' };
        }),
    );
    const walkableMask = tiles.map(row => row.map(t => t.type === 'floor'));

    // Panoramic glass railing along the north sky edge.
    for (let x = 8; x < 28; x++) tiles[3][x] = { type: 'railing_h' };

    // Stepped interior parapet dividing upper sky garden from lower work terrace.
    for (let x = 2; x <= 16; x++) { tiles[13][x] = { type: 'parapet_h' }; walkableMask[13][x] = false; }
    for (let x = 25; x <= 39; x++) { tiles[13][x] = { type: 'parapet_h' }; walkableMask[13][x] = false; }

    // Glass greenhouse studio in the north-east corner.
    for (let y = 4; y <= 10; y++) { tiles[y][28] = { type: 'wall_v' }; walkableMask[y][28] = false; }
    for (let x = 29; x <= 39; x++) {
        if (x === 32 || x === 33) {
            tiles[10][x] = { type: 'door' };
        } else {
            tiles[10][x] = { type: 'window' };
            walkableMask[10][x] = false;
            walkableMask[9][x] = false;
        }
    }

    // Wooden rooftop access stairs at south center.
    const entrance = { x: 20, y: rows - 1 };
    tiles[entrance.y][entrance.x] = { type: 'door' };
    tiles[entrance.y][entrance.x + 1] = { type: 'door' };
    walkableMask[entrance.y][entrance.x] = true;
    walkableMask[entrance.y][entrance.x + 1] = true;

    const zones: FloorZone[] = [
        { id: 'rt-deck-nw', surface: 'deck', x: 2, y: 4, width: 12, height: 9 },
        { id: 'rt-stone-c', surface: 'stone', x: 14, y: 4, width: 14, height: rows - 5 },
        { id: 'rt-gh-floor', surface: 'stone', x: 29, y: 4, width: 11, height: 7 },
        { id: 'rt-gh-deck', surface: 'deck', x: 29, y: 11, width: 11, height: 2 },
        { id: 'rt-work-oak', surface: 'oak', x: 2, y: workTop, width: 25, height: rows - workTop - 1 },
        { id: 'rt-lounge-grass', surface: 'grass', x: 28, y: workTop, width: 12, height: rows - workTop - 1 },
        { id: 'rt-cafe-deck', surface: 'deck', x: 28, y: workTop, width: 12, height: 4 },
    ];

    const props: Prop[] = [];
    const agentSlots: SceneDescriptor['agentSlots'] = [];
    const restZones: SceneDescriptor['restZones'] = [];
    const teamWorkZones: NonNullable<SceneDescriptor['teamWorkZones']> = [];
    const add = makePropAdder(props, walkableMask);

    // Upper sky garden: solar array, planter boxes, benches, trees, fountain, greenhouse.
    add('solar_panel', 15, 4, 3, 2);
    add('solar_panel', 19, 4, 3, 2);
    add('solar_panel', 23, 4, 3, 2);
    add('tree', 2, 4, 2, 2, 'decor', 'front', true, 0);
    add('bench', 5, 5, 4, 1, 'lounge', 'front');
    restZones.push({ id: 'rt-bench-1', x: 6, y: 6, type: 'sofa', capacity: 2, facing: 'down', animType: 'sit' });
    add('lamp', 10, 5);
    add('planter_box', 3, 8, 5, 2);
    add('planter_box', 9, 8, 4, 2);
    add('bench', 5, 11, 4, 1, 'lounge', 'back');
    restZones.push({ id: 'rt-bench-2', x: 6, y: 10, type: 'sofa', capacity: 2, facing: 'up', animType: 'sit' });
    add('planter_box', 15, 8, 4, 2);
    add('fountain', 22, 8, 3, 3);
    add('plant', 15, 11);
    add('lamp', 26, 11);

    // Greenhouse interior (keep y=8..9 clear above the raised glass partition at y=10).
    add('planter_box', 30, 4, 4, 2);
    add('planter_box', 35, 4, 4, 2);
    add('plant', 30, 7);
    add('bench', 32, 7, 4, 1, 'lounge', 'back');
    add('lamp', 38, 7);

    // Lower work deck (1-10 desks, 3 per row).
    const variants = [5, 4, 6, 4, 5, 0, 6, 4, 5, 0];
    for (let i = 0; i < count; i++) {
        const col = i % 3;
        const row = Math.floor(i / 3);
        const dx = 3 + col * 8;
        const dy = workTop + 1 + row * 6;
        add('desk', dx, dy, 4, 2, 'work', 'front', true, variants[i % variants.length]);
        add('chair', dx + 1, dy + 2, 2, 2, 'work', 'front', false);
        agentSlots.push({ id: `slot-${i}`, agentId: null, deskX: dx + 1, deskY: dy + 2, standX: dx + 1, standY: dy + 4 });
    }

    // Lower rooftop coffee bar & grass lounge.
    add('desk', 29, workTop + 1, 4, 2, 'pantry', 'back');
    add('coffee_machine', 33, workTop + 1, 2, 1, 'pantry', 'back');
    add('fridge', 35, workTop + 1, 2, 3, 'pantry', 'back');
    add('plant', 38, workTop + 1);
    restZones.push({ id: 'rt-cafe', x: 31, y: workTop + 3, type: 'sofa', capacity: 2, facing: 'up', animType: 'stand' });

    add('sofa', 29, workTop + 6, 4, 2, 'lounge', 'front', true, undefined, '#c86b52');
    restZones.push(
        { id: 'rt-sofa-1', x: 30, y: workTop + 7, type: 'sofa', capacity: 1, facing: 'down', animType: 'sit' },
        { id: 'rt-sofa-2', x: 31, y: workTop + 7, type: 'sofa', capacity: 1, facing: 'down', animType: 'sit' },
    );
    add('coffee_table', 30, workTop + 9, 2, 2, 'lounge', 'front');
    add('chair', 34, workTop + 8, 2, 2, 'lounge', 'left', true, undefined, '#478d91');
    restZones.push({ id: 'rt-chair', x: 34, y: workTop + 8, type: 'sofa', capacity: 1, facing: 'left', animType: 'sit' });
    add('lamp', 34, workTop + 6);
    add('tree', 37, workTop + 6, 2, 2, 'decor', 'front', true, 0);
    add('planter_box', 29, rows - 4, 5, 2);
    add('bush', 36, rows - 3, 2, 1);

    return {
        cols,
        rows,
        environment: 'rooftop',
        designVersion: 'warm-office-v1',
        bgColor: '#252936',
        floorColor: '#c9a678',
        wallColor: '#f3e9d6',
        tiles,
        walkableMask,
        rooms: [],
        zones,
        props,
        agentSlots,
        restZones,
        teamWorkZones,
        entrance,
    };
}

/**
 * Japanese / zen studio preset (1-10 seats).
 * Warm cedar work studio, shoji-partitioned tatami lounge with custom pixel-art
 * kotatsu + zabuton cushions + bonsai, matcha tea bar, and an eastern zen stone
 * courtyard with animated koi pond, wooden bridge, and stone toro lanterns.
 */
export function generateZenScene(agentCount: number): SceneDescriptor {
    const count = Math.max(1, Math.min(10, Number.isFinite(agentCount) ? Math.floor(agentCount) : 6));
    const cols = 44;
    const deskRows = Math.ceil(count / 3);
    const workBottom = 4 + deskRows * 6;
    const tatamiTop = workBottom + 1;
    const rows = tatamiTop + 12;

    const tiles: SceneDescriptor['tiles'] = Array.from({ length: rows }, () =>
        Array.from({ length: cols }, () => ({ type: 'floor' })),
    );
    const walkableMask = Array.from({ length: rows }, () => Array<boolean>(cols).fill(true));
    const wall = (x: number, y: number, vertical = false) => {
        tiles[y][x] = { type: vertical ? 'wall_v' : 'wall_h' };
        walkableMask[y][x] = false;
    };
    for (let x = 0; x < cols; x++) { wall(x, 0); wall(x, 1); wall(x, rows - 1); }
    for (let y = 0; y < rows; y++) { wall(0, y, true); wall(cols - 1, y, true); }

    // Indoor / zen garden wall with two garden doorways.
    const doorNorthY = Math.min(workBottom - 3, 6);
    for (let y = 2; y < rows - 1; y++) {
        if ((y >= doorNorthY && y <= doorNorthY + 2) || (y >= tatamiTop + 4 && y <= tatamiTop + 5)) {
            tiles[y][26] = { type: 'door' };
        } else {
            wall(26, y, true);
        }
    }

    // Shoji sliding screen dividing studio from tatami suite.
    for (let x = 1; x <= 25; x++) {
        if (x >= 11 && x <= 13) {
            tiles[tatamiTop][x] = { type: 'door' };
        } else {
            tiles[tatamiTop][x] = { type: 'shoji' };
            walkableMask[tatamiTop][x] = false;
            walkableMask[tatamiTop - 1][x] = false;
        }
    }

    // South-east zen garden gate entrance onto marble foyer.
    const entrance = { x: 28, y: rows - 1 };
    tiles[entrance.y][entrance.x] = { type: 'door' };
    tiles[entrance.y][entrance.x + 1] = { type: 'door' };
    walkableMask[entrance.y][entrance.x] = true;
    walkableMask[entrance.y][entrance.x + 1] = true;

    const pondTop = 7;
    const pondH = Math.max(6, rows - 14);
    const zones: FloorZone[] = [
        { id: 'zen-oak', surface: 'oak', x: 1, y: 2, width: 25, height: workBottom - 2 },
        { id: 'zen-tatami', surface: 'tatami', x: 1, y: tatamiTop + 1, width: 25, height: rows - tatamiTop - 2 },
        { id: 'zen-stone', surface: 'stone', x: 27, y: 2, width: 16, height: rows - 3 },
        { id: 'zen-grass-n', surface: 'grass', x: 27, y: 2, width: 16, height: 3 },
        { id: 'zen-grass-s', surface: 'grass', x: 27, y: rows - 5, width: 16, height: 4 },
        { id: 'zen-foyer', surface: 'marble', x: 27, y: rows - 4, width: 6, height: 3 },
        { id: 'zen-pond', surface: 'water', x: 30, y: pondTop, width: 10, height: pondH },
        { id: 'zen-bridge', surface: 'deck', x: 34, y: pondTop, width: 2, height: pondH },
    ];
    applyLiquidBlocking(zones, walkableMask, cols, rows);

    const props: Prop[] = [];
    const agentSlots: SceneDescriptor['agentSlots'] = [];
    const restZones: SceneDescriptor['restZones'] = [];
    const teamWorkZones: NonNullable<SceneDescriptor['teamWorkZones']> = [];
    const add = makePropAdder(props, walkableMask);

    // Work studio: warm cedar Japanese desks.
    for (let i = 0; i < count; i++) {
        const col = i % 3;
        const row = Math.floor(i / 3);
        const dx = 2 + col * 8;
        const dy = 3 + row * 6;
        add('desk', dx, dy, 4, 2, 'work', 'front', true, i % 2 === 0 ? 6 : 5, '#8c6239');
        add('chair', dx + 1, dy + 2, 2, 2, 'work', 'front', false);
        agentSlots.push({ id: `slot-${i}`, agentId: null, deskX: dx + 1, deskY: dy + 2, standX: dx + 1, standY: dy + 4 });
    }
    add('plant', 25, 3);

    // Tatami suite: custom pixel-art kotatsu, zabuton cushions, bonsai, and matcha bar.
    const kotatsuShapes: CustomShape[] = [
        { x: 2, y: 2, w: 60, h: 44, color: '#9c3d3d', border: true },
        { x: 6, y: 6, w: 52, h: 36, color: '#b5524c' },
        { x: 10, y: 8, w: 44, h: 30, color: '#c99b63', border: true },
        { x: 14, y: 12, w: 36, h: 22, color: '#deb67e' },
        { x: 24, y: 18, w: 8, h: 8, color: '#3b6b52', border: true },
        { x: 36, y: 19, w: 6, h: 6, color: '#f0e6d2', border: true },
    ];
    add('custom_prop', 8, tatamiTop + 4, 4, 3, 'meeting', 'front', true, undefined, undefined, kotatsuShapes);
    teamWorkZones.push(
        { id: 'kotatsu-n', x: 9, y: tatamiTop + 3, facing: 'down', animType: 'sit' },
        { id: 'kotatsu-s', x: 10, y: tatamiTop + 7, facing: 'up', animType: 'sit' },
        { id: 'kotatsu-w', x: 7, y: tatamiTop + 5, facing: 'right', animType: 'sit' },
        { id: 'kotatsu-e', x: 12, y: tatamiTop + 5, facing: 'left', animType: 'sit' },
    );

    const zabutonShapes: CustomShape[] = [
        { x: 2, y: 3, w: 12, h: 10, color: '#3c5a73', border: true },
        { x: 4, y: 5, w: 8, h: 6, color: '#537794' },
    ];
    for (const [zx, zy] of [[9, tatamiTop + 3], [10, tatamiTop + 7], [7, tatamiTop + 5], [12, tatamiTop + 5]]) {
        add('custom_prop', zx, zy, 1, 1, 'lounge', 'front', false, undefined, undefined, zabutonShapes);
    }

    const bonsaiShapes: CustomShape[] = [
        { x: 6, y: 20, w: 20, h: 9, color: '#5b4636', border: true },
        { x: 13, y: 12, w: 5, h: 10, color: '#6b4c35', border: true },
        { x: 4, y: 4, w: 14, h: 10, color: '#3c7a52', border: true },
        { x: 14, y: 2, w: 14, h: 9, color: '#559668', border: true },
    ];
    add('custom_prop', 2, tatamiTop + 2, 2, 2, 'decor', 'front', true, undefined, undefined, bonsaiShapes);
    add('lamp', 2, rows - 3);
    add('desk', 16, tatamiTop + 2, 4, 2, 'pantry', 'back', true, undefined, '#8b6343');
    add('coffee_machine', 20, tatamiTop + 2, 2, 1, 'pantry', 'back');
    restZones.push({ id: 'matcha-bar', x: 18, y: tatamiTop + 4, type: 'sofa', capacity: 2, facing: 'up', animType: 'stand' });
    add('bookshelf', 22, tatamiTop + 2, 2, 3);
    add('plant', 24, rows - 3);

    // Zen garden: stone toro lanterns, trees, bench, bushes, fountain.
    const lanternShapes: CustomShape[] = [
        { x: 3, y: 2, w: 10, h: 3, color: '#8f969e', border: true },
        { x: 5, y: 5, w: 6, h: 5, color: '#f5d78c', border: true },
        { x: 4, y: 10, w: 8, h: 5, color: '#7b828a', border: true },
    ];
    add('tree', 28, 2, 2, 2, 'decor', 'front', true, 0);
    add('tree', 40, 2, 2, 2, 'decor', 'front', true, 0);
    add('bench', 33, 3, 4, 1, 'lounge', 'front');
    restZones.push({ id: 'zen-bench', x: 34, y: 4, type: 'sofa', capacity: 2, facing: 'down', animType: 'sit' });
    add('bush', 31, 3, 2, 1);
    add('bush', 37, 3, 2, 1);
    add('custom_prop', 28, 5, 1, 1, 'decor', 'front', true, undefined, undefined, lanternShapes);
    add('custom_prop', 41, 5, 1, 1, 'decor', 'front', true, undefined, undefined, lanternShapes);
    add('fountain', 35, rows - 5, 3, 3);
    add('tree', 40, rows - 4, 2, 2, 'decor', 'front', true, 0);
    add('custom_prop', 33, rows - 3, 1, 1, 'decor', 'front', true, undefined, undefined, lanternShapes);

    return {
        cols,
        rows,
        environment: 'indoor',
        designVersion: 'warm-office-v1',
        bgColor: '#252936',
        floorColor: '#c9a678',
        wallColor: '#f3e9d6',
        tiles,
        walkableMask,
        rooms: [],
        zones,
        props,
        agentSlots,
        restZones,
        teamWorkZones,
        entrance,
    };
}

/**
 * Creative / cafe loft preset (1-10 seats).
 * Open industrial loft combining a studio desk wing (colored modern desks),
 * marble espresso bar & bistro, glass-walled conference room, and an arcade
 * & sofa lounge.
 */
export function generateLoftScene(agentCount: number, open = false): SceneDescriptor {
    const count = Math.max(1, Math.min(10, Number.isFinite(agentCount) ? Math.floor(agentCount) : 6));
    const cols = 44;
    const deskRows = Math.ceil(count / 3);
    const workBottom = 4 + deskRows * 6;
    const lowerTop = workBottom + 2;
    const rows = lowerTop + 12;

    const tiles: SceneDescriptor['tiles'] = Array.from({ length: rows }, () =>
        Array.from({ length: cols }, () => ({ type: 'floor' })),
    );
    const walkableMask = Array.from({ length: rows }, () => Array<boolean>(cols).fill(true));
    const wall = (x: number, y: number, vertical = false) => {
        tiles[y][x] = { type: vertical ? 'wall_v' : 'wall_h' };
        walkableMask[y][x] = false;
    };
    for (let x = 0; x < cols; x++) { wall(x, 0); wall(x, 1); wall(x, rows - 1); }
    for (let y = 0; y < rows; y++) { wall(0, y, true); wall(cols - 1, y, true); }

    // South-west glass conference room.
    for (let y = lowerTop; y < rows - 1; y++) wall(19, y, true);
    if (!open) {
        for (let x = 1; x <= 18; x++) {
            if (x === 9 || x === 10) {
                tiles[lowerTop][x] = { type: 'door' };
            } else {
                tiles[lowerTop][x] = { type: 'window' };
                walkableMask[lowerTop][x] = false;
                walkableMask[lowerTop - 1][x] = false;
            }
        }
    }

    // Main south loft entrance onto central promenade.
    const entrance = { x: 21, y: rows - 1 };
    tiles[entrance.y][entrance.x] = { type: 'door' };
    tiles[entrance.y][entrance.x + 1] = { type: 'door' };
    walkableMask[entrance.y][entrance.x] = true;
    walkableMask[entrance.y][entrance.x + 1] = true;

    const zones: FloorZone[] = [
        { id: 'loft-oak', surface: 'oak', x: 1, y: 2, width: 27, height: workBottom - 2 },
        { id: 'loft-cafe', surface: 'marble', x: 28, y: 2, width: 15, height: workBottom - 2 },
        { id: 'loft-meet', surface: 'carpet', x: 1, y: lowerTop + 1, width: 18, height: rows - lowerTop - 2 },
        { id: 'loft-lounge', surface: 'oak', x: 20, y: lowerTop, width: 23, height: rows - lowerTop - 1 },
        { id: 'loft-rug', surface: 'rug', x: 24, y: lowerTop + 2, width: 16, height: 8, color: '#6d4c66' },
    ];

    const props: Prop[] = [];
    const agentSlots: SceneDescriptor['agentSlots'] = [];
    const restZones: SceneDescriptor['restZones'] = [];
    const teamWorkZones: NonNullable<SceneDescriptor['teamWorkZones']> = [];
    const add = makePropAdder(props, walkableMask);

    // Studio desks (modern loft mix with custom accents).
    const variants = [4, 5, 6, 5, 4, 6, 4, 5, 6, 4];
    const tints = ['#2e4a62', '#4a6b5d', '#7c4d3a'];
    for (let i = 0; i < count; i++) {
        const col = i % 3;
        const row = Math.floor(i / 3);
        const dx = 2 + col * 8;
        const dy = 3 + row * 6;
        add('desk', dx, dy, 4, 2, 'work', 'front', true, variants[i % variants.length], tints[col % tints.length]);
        add('chair', dx + 1, dy + 2, 2, 2, 'work', 'front', false);
        agentSlots.push({ id: `slot-${i}`, agentId: null, deskX: dx + 1, deskY: dy + 2, standX: dx + 1, standY: dy + 4 });
    }

    // North-east espresso cafe & bistro.
    add('plant', 29, 3);
    add('desk', 30, 3, 5, 2, 'pantry', 'back', true, undefined, '#6f4e37');
    add('coffee_machine', 35, 3, 2, 1, 'pantry', 'back');
    add('fridge', 37, 3, 2, 3, 'pantry', 'back');
    add('vending_machine', 39, 3, 2, 3, 'pantry', 'back');
    add('bar_stool', 31, 5, 1, 1, 'pantry', 'back', true, 0);
    add('bar_stool', 34, 5, 1, 1, 'pantry', 'back', true, 1);
    restZones.push(
        { id: 'loft-bar-1', x: 31, y: 5, type: 'sofa', capacity: 1, facing: 'up', animType: 'sit' },
        { id: 'loft-bar-2', x: 34, y: 5, type: 'sofa', capacity: 1, facing: 'up', animType: 'sit' },
    );
    add('dining_table', 33, 8, 2, 2, 'pantry', 'front');
    add('bar_stool', 32, 8, 1, 1, 'pantry', 'right', true, 0);
    add('bar_stool', 35, 8, 1, 1, 'pantry', 'left', true, 1);
    restZones.push(
        { id: 'loft-bistro-1', x: 32, y: 8, type: 'sofa', capacity: 1, facing: 'right', animType: 'sit' },
        { id: 'loft-bistro-2', x: 35, y: 8, type: 'sofa', capacity: 1, facing: 'left', animType: 'sit' },
    );
    add('lamp', 41, 7);

    // South-west glass meeting room.
    add('whiteboard', 2, lowerTop + 1, 4, 2, 'meeting', 'front');
    add('monitor', 14, lowerTop + 1, 3, 2, 'meeting', 'front');
    add('desk', 7, lowerTop + 5, 6, 3, 'meeting', 'front');
    for (const [cx, cy, f, zf] of [
        [8, lowerTop + 4, 'front', 'down'],
        [11, lowerTop + 4, 'front', 'down'],
        [8, lowerTop + 8, 'back', 'up'],
        [11, lowerTop + 8, 'back', 'up'],
        [6, lowerTop + 6, 'right', 'right'],
        [13, lowerTop + 6, 'left', 'left'],
    ] as const) {
        add('chair', cx, cy, 1, 1, 'meeting', f, true);
        teamWorkZones.push({ id: `loft-meet-${cx}-${cy}`, x: cx, y: cy, facing: zf, animType: 'sit' });
    }
    add('plant', 1, rows - 3);
    add('lamp', 18, rows - 3);

    // South-east creative lounge & arcade.
    add('lamp', 24, lowerTop + 3);
    add('sofa', 25, lowerTop + 3, 4, 2, 'lounge', 'front', true, undefined, '#c86b52');
    restZones.push(
        { id: 'loft-sofa-1', x: 26, y: lowerTop + 4, type: 'sofa', capacity: 1, facing: 'down', animType: 'sit' },
        { id: 'loft-sofa-2', x: 27, y: lowerTop + 4, type: 'sofa', capacity: 1, facing: 'down', animType: 'sit' },
    );
    add('coffee_table', 26, lowerTop + 6, 2, 2, 'lounge', 'front');
    add('chair', 29, lowerTop + 6, 2, 2, 'lounge', 'left', true, undefined, '#478d91');
    restZones.push({ id: 'loft-chair', x: 29, y: lowerTop + 6, type: 'sofa', capacity: 1, facing: 'left', animType: 'sit' });
    add('game_table', 34, lowerTop + 4, 3, 2, 'lounge', 'front');
    restZones.push({ id: 'loft-game', x: 35, y: lowerTop + 6, type: 'sofa', capacity: 2, facing: 'up', animType: 'stand' });
    add('bookshelf', 39, lowerTop + 2, 2, 3);
    add('plant', 41, rows - 3);

    return {
        cols,
        rows,
        environment: 'indoor',
        designVersion: 'warm-office-v1',
        bgColor: '#252936',
        floorColor: '#c9a678',
        wallColor: '#f3e9d6',
        tiles,
        walkableMask,
        rooms: [],
        zones,
        props,
        agentSlots,
        restZones,
        teamWorkZones,
        entrance,
    };
}
