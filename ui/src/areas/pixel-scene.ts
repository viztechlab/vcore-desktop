/**
 * pixel-scene.ts
 * Pixel-art working area scene engine.
 * Renders a tile + prop based 2D scene on an HTML Canvas.
 * All sprites are procedurally generated; no external images required.
 *
 * Coordinate system: tile grid, each tile = 16x16 pixels screen pixels.
 * Scene canvas auto-sizes based on agent count.
 */

import { generateOfficeScene, renderOfficeScene } from './pixel-office';

export const TILE_SIZE = 16; // world units

export type TileType =
    | 'floor' | 'wall_h' | 'wall_v' | 'wall_corner'
    | 'window' | 'shoji' | 'parapet_h' | 'parapet_v' | 'railing_h' | 'railing_v'
    | 'door' | 'empty';

export interface Tile {
    type: TileType;
    variant?: number;
}

export type FloorSurface = 'office' | 'oak' | 'carpet' | 'rug' | 'tile' | 'stone' | 'deck' | 'grass' | 'sand' | 'water' | 'pool' | 'tatami' | 'marble' | 'sky';

export interface FloorZone {
    id: string;
    surface: FloorSurface;
    x: number;
    y: number;
    width: number;
    height: number;
    label?: string;
    color?: string;
}

export interface CustomShape {
    x: number;
    y: number;
    w: number;
    h: number;
    color: string;
    border?: boolean;
}

export type PropType =
    | 'desk' | 'monitor' | 'keyboard' | 'chair'
    | 'sofa' | 'bed' | 'plant' | 'clock'
    | 'bookshelf' | 'coffee_machine' | 'whiteboard'
    | 'coffee_table' | 'fridge'
    | 'sun_lounger' | 'umbrella' | 'tree' | 'bush' | 'fountain'
    | 'dining_table' | 'bar_stool' | 'vending_machine' | 'game_table'
    | 'lamp' | 'reception_desk' | 'planter_box' | 'bench' | 'solar_panel' | 'custom_prop';

export interface Prop {
    type: PropType;
    x: number;    // tile col
    y: number;    // tile row
    facing: 'front' | 'back' | 'left' | 'right';
    variant?: number;
    color?: string;
    shapes?: CustomShape[];
    label?: string;
    /** Designed-office footprint in tiles; legacy props omit these. */
    width?: number;
    height?: number;
    role?: 'work' | 'meeting' | 'lounge' | 'pantry' | 'decor';
}

export interface AgentSlot {
    id: string;                   // slot UUID
    agentId?: string | null;
    deskX: number;                // tile col of desk
    deskY: number;                // tile row of desk
    standX: number;               // tile col where agent stands
    standY: number;               // tile row where agent stands
    /**
     * Which way the seated body faces. Only the generated office reads it (the
     * `sit_<dir>` pose at a desk); absent keeps the historical `sit_up`.
     */
    facing?: 'up' | 'down' | 'left' | 'right';
}

export interface RestZone {
    id: string;
    type: 'sofa' | 'bed';
    x: number;
    y: number;
    capacity: number;
    animType?: string;  // 'sit' | 'idle' | 'sleeping' – from custom layout zone tile
    facing?: string;    // 'up' | 'down' | 'left' | 'right' – from custom layout zone tile
}

/**
 * A TEAM WORK spot: where a team's leader and the members it assigned a task to
 * sit while that task is open.
 *
 * Deliberately NOT a rest spot and NOT a work seat. A rest spot is somewhere a
 * body may wander to on its own; a work seat is a permanent assignment stored in
 * the database. A team work spot is neither: it is claimed for the duration of a
 * task and released when the task is done, so the same chair serves whoever the
 * leader delegates to next. One body per spot, like a rest spot.
 */
export interface TeamWorkZone {
    id: string;
    x: number;
    y: number;
    /** Which way the seated body faces (the chair it was painted on). */
    facing?: 'up' | 'down' | 'left' | 'right';
    animType?: string;  // 'sit' | 'idle' | 'sleeping' - default 'sit'
}

export interface SceneDescriptor {
    /** Floor one stays at the root for older area files. Never nest upper floors. */
    upperFloors?: SceneDescriptor[];
    sourceArea?: { id: string; name: string };
    studio?: { name: string; theme: 'harbor' | 'grove' | 'dusk' | 'midnight'; mirror: boolean; terrace: boolean; openPlan?: boolean; plan?: 'atrium' | 'classic' | 'resort' | 'rooftop' | 'zen' | 'loft' | 'free';
        blueprint?: {
            cols: number; rows: number; entranceX: number; entranceY: number;
            environment?: 'indoor' | 'rooftop' | 'open';
            zones?: FloorZone[];
            elements: { id: string; kind: string; x: number; y: number; length?: number; width?: number; height?: number; facing?: string; variant?: number; color?: string; role?: string; shapes?: CustomShape[] }[];
        };
        finish?: 'mixed' | 'oak' | 'carpet'; accent?: 'original' | 'teal' | 'clay' | 'navy';
        greenery?: 'minimal' | 'regular' | 'lush';
    };
    cols: number;
    rows: number;
    tiles: Tile[][];          // [row][col]
    props: Prop[];
    agentSlots: AgentSlot[];
    restZones: RestZone[];
    /**
     * Team work spots. Absent on every scene saved before the feature existed,
     * and on a room that is not a TEAM room - a normal room simply has none.
     */
    teamWorkZones?: TeamWorkZone[];
    zones?: FloorZone[];
    environment?: 'indoor' | 'rooftop' | 'open';
    walkableMask: boolean[][];   // [row][col]
    bgColor: string;
    floorColor: string;
    wallColor: string;
    /** Absent on saved legacy/custom scenes: retain their original renderer. */
    designVersion?: 'warm-office-v1';
    rooms?: { id: string; label: string; x: number; y: number; width: number; height: number }[];
    entrance?: { x: number; y: number };
}

// ─── Scene generator ──────────────────────────────────────────────────────────

export function generateScene(agentCount: number): SceneDescriptor {
    return generateOfficeScene(agentCount);
}

/** Original procedural layout, retained for consumers needing the old design. */
export function generateLegacyScene(agentCount: number): SceneDescriptor {
    const count = Math.max(1, Math.min(12, agentCount));

    // ── Room budget ──────────────────────────────────────────────────────
    // Work desks sit in a neat column grid (no stagger, clean aisles); a
    // lounge band spans the bottom and a utility strip hugs the right wall.
    // The room grows with the headcount - small teams no longer rattle
    // around in a hall sized for twelve.
    const slotW = 6;   // 3-tile desk + aisle space on both sides
    const slotH = 5;   // desk row + chair + stand + aisle
    const desksPerRow = count <= 4 ? count : count <= 6 ? 3 : 4;
    const deskRows = Math.ceil(count / desksPerRow);
    const workW = desksPerRow * slotW;

    // cols: [wall][margin][work …][gap][aisle][utility][wall]
    const cols = workW + 6;
    const utilX = cols - 2;        // furniture column (against the right wall)
    const aisleX = cols - 3;       // utility aisle (kept clear, door opens to it)
    const workX0 = 2;              // first work column

    // rows: [2-tall wall][aisle][desk rows …][aisle][5-row lounge][wall]
    const workTopY = 4;
    const loungeTopY = workTopY + deskRows * slotH + 1;
    const rows = loungeTopY + 5 + 1;

    const tiles: Tile[][] = Array.from({ length: rows }, () =>
        Array.from({ length: cols }, () => ({ type: 'floor' as TileType }))
    );
    const walkable: boolean[][] = Array.from({ length: rows }, () =>
        Array.from({ length: cols }, () => true)
    );
    const block = (c: number, r: number) => {
        if (r >= 0 && r < rows && c >= 0 && c < cols) walkable[r][c] = false;
    };

    // Walls (top wall is 2 tiles high for the 'tall' effect)
    for (let c = 0; c < cols; c++) {
        tiles[0][c] = { type: 'wall_h' };
        tiles[1][c] = { type: 'wall_h' };
        tiles[rows - 1][c] = { type: 'wall_h' };
        block(c, 0); block(c, 1); block(c, rows - 1);
    }
    for (let r = 0; r < rows; r++) {
        tiles[r][0] = { type: 'wall_v' };
        tiles[r][cols - 1] = { type: 'wall_v' };
        block(0, r); block(cols - 1, r);
    }
    tiles[0][0] = { type: 'wall_corner' };
    tiles[0][cols - 1] = { type: 'wall_corner' };
    tiles[1][0] = { type: 'wall_v' };
    tiles[1][cols - 1] = { type: 'wall_v' };

    // Door on the bottom wall, opening onto the utility aisle (approach tiles
    // stay furniture-free by construction).
    tiles[rows - 1][aisleX] = { type: 'door' };

    // Windows on the top wall (2-tall for height), skipping the whiteboard.
    const midCol = Math.floor(cols / 2);
    for (let wc = 3; wc + 1 < cols - 2; wc += 4) {
        if (Math.abs(wc - midCol) < 2 || Math.abs(wc + 1 - midCol) < 2) continue;
        tiles[0][wc] = { type: 'window' };
        tiles[0][wc + 1] = { type: 'window' };
        tiles[1][wc] = { type: 'window' };
        tiles[1][wc + 1] = { type: 'window' };
    }

    const props: Prop[] = [];
    const agentSlots: AgentSlot[] = [];

    // ── Work zone: command desks in straight columns ─────────────────────
    for (let i = 0; i < count; i++) {
        const col = i % desksPerRow;
        const row = Math.floor(i / desksPerRow);
        const baseX = workX0 + col * slotW;
        const baseY = workTopY + row * slotH;

        // Command Center desk (3 tiles wide, monitor built into the prop)
        props.push({ type: 'desk',     x: baseX,     y: baseY,     facing: 'front', variant: 1 });
        props.push({ type: 'keyboard', x: baseX + 1, y: baseY + 1, facing: 'front' });
        props.push({ type: 'chair',    x: baseX + 1, y: baseY + 2, facing: 'front' });

        // Desk surface (full 3-wide row) is not walkable; on the next row the
        // sides stay blocked and the centre stays open (keyboard/chair access).
        for (let dx = 0; dx <= 2; dx++) block(baseX + dx, baseY);
        block(baseX, baseY + 1);
        block(baseX + 2, baseY + 1);

        agentSlots.push({
            id: `slot-${i}`,
            agentId: null,
            deskX: baseX + 1,
            deskY: baseY + 1, // working position = on the chair
            standX: baseX + 1,
            standY: baseY + 3, // idle position = one tile behind the chair
        });
    }

    // ── Lounge band (bottom): sofa + coffee table + plant ────────────────
    const LY = loungeTopY;
    props.push({ type: 'sofa', x: 2, y: LY + 2, facing: 'back', variant: 1 });
    for (let dx = 0; dx < 4; dx++) for (let dy = 0; dy < 2; dy++) block(2 + dx, LY + 2 + dy);
    props.push({ type: 'coffee_table', x: 3, y: LY + 1, facing: 'front' });
    block(3, LY + 1);
    props.push({ type: 'plant', x: 1, y: LY + 3, facing: 'front' });
    block(1, LY + 3);

    const restZones: RestZone[] = [
        // Integer tile in front of the sofa (walkable, faces the couch).
        { id: 'sofa-0', type: 'sofa', x: 4, y: LY + 1, capacity: 2, animType: 'sit', facing: 'down' },
    ];

    // ── Meeting nook (only when the room is wide enough to host one) ─────
    const meetW = Math.min(8, cols - 16);
    if (meetW >= 4) {
        const meetX = 8;
        const meetY = LY + 2;
        for (let dx = 0; dx < meetW; dx++) for (let dy = 0; dy < 2; dy++) {
            props.push({ type: 'desk', x: meetX + dx, y: meetY + dy, facing: 'front', variant: 99 });
            block(meetX + dx, meetY + dy);
        }
        // Chairs above/below every other column (props only, stay walkable).
        for (let cx = meetX; cx < meetX + meetW; cx += 2) {
            props.push({ type: 'chair', x: cx, y: meetY - 1, facing: 'front' });
            props.push({ type: 'chair', x: cx, y: meetY + 2, facing: 'front' });
        }
    }

    // ── Second lounge sofa for large teams ───────────────────────────────
    if (desksPerRow === 4 && deskRows >= 2) {
        const sx = aisleX - 5;
        props.push({ type: 'sofa', x: sx, y: LY + 2, facing: 'back', variant: 1 });
        for (let dx = 0; dx < 4; dx++) for (let dy = 0; dy < 2; dy++) block(sx + dx, LY + 2 + dy);
        restZones.push({ id: 'sofa-1', type: 'sofa', x: sx + 1, y: LY + 1, capacity: 2, animType: 'sit', facing: 'down' });
    }

    // ── Right-wall utility strip (integer coords, aisle stays clear) ─────
    props.push({ type: 'plant', x: 1, y: 2, facing: 'front' });
    block(1, 2);
    props.push({ type: 'bookshelf', x: utilX, y: 2, facing: 'front' });
    block(utilX, 2);
    props.push({ type: 'coffee_machine', x: utilX, y: LY + 1, facing: 'left' });
    block(utilX, LY + 1);
    block(utilX, LY + 2);
    props.push({ type: 'fridge', x: utilX, y: LY + 3, facing: 'left' });
    block(utilX, LY + 3);
    block(utilX, LY + 4);

    props.push({ type: 'clock', x: 2, y: 0, facing: 'front' });
    props.push({ type: 'whiteboard', x: midCol - 1, y: 0, facing: 'front' });

    return {
        cols, rows, tiles, props, agentSlots, restZones,
        walkableMask: walkable,
        entrance: { x: aisleX, y: rows - 1 },
        bgColor: '#f5f5dc', // Beige wall like the picture
        floorColor: '#d1d5db',
        wallColor: '#e5e7eb',
    };
}

// ─── Scene Renderer ───────────────────────────────────────────────────────────

function hexToRgb(hex: string): [number, number, number] {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return [r, g, b];
}

function lighten(hex: string, amount: number): string {
    const [r, g, b] = hexToRgb(hex);
    const nr = Math.min(255, r + amount);
    const ng = Math.min(255, g + amount);
    const nb = Math.min(255, b + amount);
    return `#${nr.toString(16).padStart(2, '0')}${ng.toString(16).padStart(2, '0')}${nb.toString(16).padStart(2, '0')}`;
}

function darken(hex: string, amount: number): string {
    return lighten(hex, -amount);
}

// Scene color palette - Brightened & Cohesive
const SCENE_COLORS = {
    floor: '#e5e7eb',        // Light grey/white floor
    floorLine: '#d1d5db',    // Subtle grid
    wall: '#f3f4f6',         // Near white walls
    wallTop: '#ffffff',      // Bright rim
    window: '#bae6fd',       // Sky blue
    windowFrame: '#64748b',  // Professional slate
    desk: '#94a3b8',         // Slate desk sides
    deskTop: '#f8fafc',      // White desk top
    deskShadow: '#475569',   
    monitor: '#1e293b',      // Dark slate
    monitorScreen: '#22c55e',// Bright terminal green
    monitorFrame: '#334155',
    keyboard: '#cbd5e1',
    chair: '#64748b',        // Professional grey/slate chair
    chairShadow: '#334155',
    sofa: '#8b5cf6',         // Modern purple
    sofaLight: '#a78bfa',
    bed: '#f43f5e',
    bedLight: '#fb7185',
    plant: '#22c55e',
    plantPot: '#78350f',
    clock: '#f1f5f9',
    bookshelf: '#475569',
    coffee: '#1e293b',
    whiteboard: '#ffffff',
};

export function renderScene(
    ctx: CanvasRenderingContext2D,
    scene: SceneDescriptor,
    offsetX = 0,
    offsetY = 0,
    scale = 2,               // screen pixels per tile pixel (tile=16px, so scale=2 -> 32px/tile)
    monitorFrame = 0,        // for monitor animation (0-3)
    highlightSlotId?: string,
) {
    if (scene.designVersion === 'warm-office-v1') {
        renderOfficeScene(ctx, scene, offsetX, offsetY, scale, monitorFrame, highlightSlotId);
        return;
    }
    const T = TILE_SIZE * scale;
    ctx.imageSmoothingEnabled = false;

    // ── Global lighting setup (Light source from Top-Left)
    const shadowColor = 'rgba(0, 0, 0, 0.08)';
    const lightColor = 'rgba(255, 255, 255, 0.15)';

    // ── Background
    ctx.fillStyle = scene.bgColor;
    ctx.fillRect(offsetX, offsetY, scene.cols * T, scene.rows * T);

    // ── Floor tiles with ambient shading
    for (let r = 1; r < scene.rows - 1; r++) {
        for (let c = 1; c < scene.cols - 1; c++) {
            const px = offsetX + c * T;
            const py = offsetY + r * T;
            
            // Base floor with checkered pattern (belang-belang)
            const isAlt = (r + c) % 2 === 0;
            ctx.fillStyle = isAlt ? SCENE_COLORS.floor : darken(SCENE_COLORS.floor, 4);
            ctx.fillRect(px, py, T, T);

            // Subtle gradient for lighting (Brighter at top/left)
            if (r === 1 || c === 1) {
                ctx.fillStyle = lightColor;
                ctx.fillRect(px, py, T, T);
            }

            // Tighter grid pattern (2x2 pixel lines)
            ctx.fillStyle = SCENE_COLORS.floorLine;
            ctx.fillRect(px, py, T, scale);
            ctx.fillRect(px, py, scale, T);
        }
    }

    // ── Walls with depth
    for (let c = 0; c < scene.cols; c++) {
        const px = offsetX + c * T;
        // Two-tile high top wall
        ctx.fillStyle = SCENE_COLORS.wall;
        ctx.fillRect(px, offsetY, T, T * 2);

        // Horizontal accent line (molding)
        ctx.fillStyle = lighten(SCENE_COLORS.wall, 8);
        ctx.fillRect(px, offsetY + T - scale, T, scale);
        
        // Top edge highlight
        ctx.fillStyle = SCENE_COLORS.wallTop;
        ctx.fillRect(px, offsetY, T, 2 * scale);
        
        // Wall trim/baseboard logic
        ctx.fillStyle = darken(SCENE_COLORS.wall, 10);
        ctx.fillRect(px, offsetY + T * 2 - 2 * scale, T, 2 * scale);

        // Bottom wall (darker)
        ctx.fillStyle = darken(SCENE_COLORS.wall, 20);
        ctx.fillRect(px, offsetY + (scene.rows - 1) * T, T, T);

        // Doorway on the bottom wall (tile type 'door')
        if (scene.tiles[scene.rows - 1][c].type === 'door') {
            const dx = px, dy = offsetY + (scene.rows - 1) * T;
            ctx.fillStyle = '#3f3f46';                        // dark opening
            ctx.fillRect(dx, dy, T, T);
            ctx.fillStyle = '#92400e';                        // wooden double door
            ctx.fillRect(dx + scale, dy + scale * 2, T / 2 - scale, T - scale * 2);
            ctx.fillRect(dx + T / 2, dy + scale * 2, T / 2 - scale, T - scale * 2);
            ctx.fillStyle = '#fbbf24';                        // knobs
            ctx.fillRect(dx + T / 2 - scale, dy + T / 2, scale, scale);
            ctx.fillRect(dx + T / 2, dy + T / 2, scale, scale);
            ctx.fillStyle = '#9ca3af';                        // step mat in front
            ctx.fillRect(dx, dy - scale * 2, T, scale * 2);
        }
    }
    for (let r = 2; r < scene.rows - 1; r++) {
        const py = offsetY + r * T;
        // Left wall (lighter)
        ctx.fillStyle = lighten(SCENE_COLORS.wall, 5);
        ctx.fillRect(offsetX, py, T, T);
        // Right wall (shadow side)
        ctx.fillStyle = darken(SCENE_COLORS.wall, 15);
        ctx.fillRect(offsetX + (scene.cols - 1) * T, py, T, T);
    }

    // ── Windows (Double height with light beams)
    const windowLightBeam = 'rgba(186, 230, 253, 0.1)'; 
    for (let c = 0; c < scene.cols; c++) {
        if (scene.tiles[0][c].type === 'window') {
            const px = offsetX + c * T;
            const py = offsetY;
            
            // Large Window Frame
            ctx.fillStyle = SCENE_COLORS.windowFrame;
            ctx.fillRect(px + scale, py + scale * 4, T - 2 * scale, T * 2 - scale * 8);
            
            // Glass area
            ctx.fillStyle = SCENE_COLORS.window;
            ctx.fillRect(px + scale * 3, py + scale * 6, T - scale * 6, T * 2 - scale * 12);
            
            // Light beam on floor (perspective shadow)
            ctx.fillStyle = windowLightBeam;
            ctx.fillRect(px - T, offsetY + T * 2, T * 3, T * 4);
        }
    }

    // ── Props and their Shadows
    scene.props.forEach(prop => {
        // Drop shadow for depth
        ctx.fillStyle = shadowColor;
        ctx.fillRect(offsetX + prop.x * T + scale * 2, offsetY + prop.y * T + scale * 2, T, T);
        
        renderProp(ctx, prop, offsetX, offsetY, T, scale, monitorFrame);
    });

    // ── Slot highlights (for generator UI)
    if (highlightSlotId) {
        const slot = scene.agentSlots.find(s => s.id === highlightSlotId);
        if (slot) {
            ctx.fillStyle = 'rgba(59, 130, 246, 0.15)';
            // Highlight the workstation area (5x5 footprint)
            ctx.fillRect(offsetX + (slot.deskX - 1) * T, offsetY + (slot.deskY) * T, 2 * T, 4 * T);
        }
    }
}

function renderProp(
    ctx: CanvasRenderingContext2D,
    prop: Prop,
    offsetX: number, offsetY: number,
    T: number, scale: number,
    monitorFrame: number,
) {
    const px = offsetX + prop.x * T;
    const py = offsetY + prop.y * T;

    switch (prop.type) {
        case 'coffee_table': {
            // Specialized Glass Coffee Table for Sofa Area
            // Shadow
            ctx.fillStyle = 'rgba(0,0,0,0.15)';
            ctx.fillRect(px + scale, py + scale, T * 1.5, T);
            
            // Legs (Metal)
            ctx.fillStyle = '#94a3b8';
            ctx.fillRect(px + scale * 2, py + scale * 2, scale, T - scale * 2);
            ctx.fillRect(px + T * 1.5 - scale * 3, py + scale * 2, scale, T - scale * 2);

            // Table Top (Glass/Light Blue)
            ctx.fillStyle = 'rgba(186, 230, 253, 0.6)'; // Transparent light blue glass
            ctx.fillRect(px, py + scale * 2, T * 1.5, T - scale * 4);
            
            // Reflections
            ctx.fillStyle = 'rgba(255,255,255,0.4)';
            ctx.fillRect(px + scale, py + scale * 3, T, scale);
            break;
        }
        case 'desk': {
            const isMeetingTable = prop.variant === 99;
            const isRoundTable = prop.variant === 100;

            if (isRoundTable) {
                // ...existing code...
            }

            // Command Center / L-Desk Override
            const isCommandDesk = prop.variant === 1; // Reuse variant for theme
            const deskW = isMeetingTable ? T : T * 3; 
            const deskH = isMeetingTable ? T : T;
            const drawY = py;

            // Desk top (White for Command Center theme)
            ctx.fillStyle = isCommandDesk ? '#f8fafc' : SCENE_COLORS.deskTop;
            ctx.fillRect(px, drawY, deskW, deskH);

            if (isCommandDesk) {
                // L-part for Command Desk - now moved to the right of the 3nd tile
                ctx.fillRect(px + T * 2, drawY + T, T, T);
                
                // --- Curved Monitor (Super Detail) ---
                const mX = px + T + (T - 20 * scale) / 2; // Perfectly centered on the middle tile
                const mY = drawY - 6 * scale; 
                const mW = 20 * scale; 
                const mH = 10 * scale;
                
                // 1. Stand
                ctx.fillStyle = '#1e293b';
                ctx.fillRect(px + T + T/2 - scale, drawY - 2*scale, 2*scale, 2*scale);

                // 2. Back Glow (Cyberpunk feel)
                const aura = ctx.createLinearGradient(mX, mY, mX, mY + mH);
                aura.addColorStop(0, 'rgba(34, 197, 94, 0.1)');
                aura.addColorStop(1, 'rgba(34, 197, 94, 0)');
                ctx.fillStyle = aura;
                ctx.fillRect(mX - 2 * scale, mY - 2 * scale, mW + 4 * scale, mH + 4 * scale);

                // 3. Bezel
                ctx.fillStyle = '#0f172a';
                ctx.fillRect(mX, mY, mW, mH);
                
                // 4. Screen
                ctx.fillStyle = '#1e293b';
                ctx.fillRect(mX + scale, mY + scale, mW - 2 * scale, mH - 3 * scale);
                
                // 5. Data visualization (moving bars)
                const barH = (monitorFrame % 5) * scale;
                ctx.fillStyle = '#22c55e';
                ctx.fillRect(mX + 3*scale, mY + mH - 4*scale - barH, 2*scale, barH + scale);
                ctx.fillStyle = '#3b82f6';
                ctx.fillRect(mX + 8*scale, mY + mH - 6*scale, 2*scale, 3*scale);
                ctx.fillStyle = '#eab308';
                ctx.fillRect(mX + 13*scale, mY + mH - 5*scale, 2*scale, 2*scale);
            }

            if (!isMeetingTable && !isRoundTable) {
                // --- Clutter for Main Work Desks (not Meeting/Round) ---
                // Side PC Tower
                ctx.fillStyle = '#1e293b';
                ctx.fillRect(px + deskW - 4 * scale, drawY + scale * 4, 3 * scale, 6 * scale);
                
                // Varied clutter (books or papers on the left side)
                const deskSeed = (px + py); // Simple seed for variety per desk
                const clutterType = deskSeed % 3; // 0: None/Clean, 1: Papers, 2: Books

                if (clutterType === 1) {
                    // Stack of Papers (Left side)
                    ctx.fillStyle = '#f8fafc';
                    ctx.fillRect(px + 2 * scale, drawY + 2 * scale, 5 * scale, scale);
                    ctx.fillRect(px + 2 * scale, drawY + 3 * scale, 5 * scale, scale);
                    ctx.fillStyle = '#cbd5e1'; // slight shading
                    ctx.fillRect(px + 2 * scale + scale, drawY + 3 * scale, 4 * scale, scale);
                } else if (clutterType === 2) {
                    // Two Books (Different colors)
                    const colors = ['#0891b2', '#4f46e5', '#be185d'];
                    ctx.fillStyle = colors[deskSeed % colors.length];
                    ctx.fillRect(px + 2 * scale, drawY + 2 * scale, 4 * scale, 2 * scale);
                    ctx.fillStyle = colors[(deskSeed + 1) % colors.length];
                    ctx.fillRect(px + 2.5 * scale, drawY + 3.5 * scale, 4 * scale, 2 * scale);
                }
            }
            
            // Front panel
            ctx.fillStyle = SCENE_COLORS.desk;
            ctx.fillRect(px, drawY + deskH, deskW, Math.floor(T / 4));
            
            // Highlights
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(px, drawY, deskW, scale);
            break;
        }
        case 'monitor': {
            // Monitor stand
            ctx.fillStyle = SCENE_COLORS.deskShadow;
            ctx.fillRect(px + T / 2 - scale, py + scale, 2 * scale, 2 * scale);
            // Monitor frame (Moved down relative to STAND)
            ctx.fillStyle = SCENE_COLORS.monitorFrame;
            ctx.fillRect(px + 2 * scale, py - T + 7 * scale, T - 4 * scale, T - 6 * scale);
            // Screen with ambient glow
            const screenColor = (monitorFrame % 4 < 2) ? SCENE_COLORS.monitorScreen : darken(SCENE_COLORS.monitorScreen, 40);
            ctx.fillStyle = screenColor;
            ctx.fillRect(px + 4 * scale, py - T + 9 * scale, T - 8 * scale, T - 10 * scale);
            
            // --- Detailed Monitor Content ---
            if (monitorFrame % 4 < 2) {
                // Code-like lines
                ctx.fillStyle = '#22c55e'; // Green text
                ctx.fillRect(px + 5 * scale, py - T + 10 * scale, 4 * scale, scale);
                ctx.fillStyle = '#eab308'; // Yellow text
                ctx.fillRect(px + 5 * scale, py - T + 12 * scale, 6 * scale, scale);
            }

            // Bevel highlight
            ctx.fillStyle = 'rgba(255,255,255,0.2)';
            ctx.fillRect(px + 4 * scale, py - T + 9 * scale, T - 8 * scale, scale);
            break;
        }
        case 'keyboard': {
            ctx.fillStyle = SCENE_COLORS.keyboard;
            ctx.fillRect(px + 2 * scale, py + 2 * scale, T - 4 * scale, scale * 3);
            // Subtle shading
            ctx.fillStyle = darken(SCENE_COLORS.keyboard, 10);
            ctx.fillRect(px + 2 * scale, py + 4 * scale, T - 4 * scale, scale);
            break;
        }
        case 'chair': {
            const centerX = px + T / 2;
            const stemW = 2 * scale;
            const baseW = T - 4 * scale;
            
            // Shift entire chair UP to be closer to desk
            const chairY = py - 6 * scale; // Moved up even more for better overlap

            // 1. Backrest (BACK LAYER)
            // Backrest main
            ctx.fillStyle = SCENE_COLORS.chairShadow;
            ctx.fillRect(px + 2 * scale, chairY - 4 * scale, T - 4 * scale, T / 2 + 2 * scale);
            
            // Backrest highlight/front face
            ctx.fillStyle = SCENE_COLORS.chair;
            ctx.fillRect(px + 3 * scale, chairY - 3 * scale, T - 6 * scale, T / 2);
            
            // 2. Base/Wheels (Middle layer)
            ctx.fillStyle = '#334155'; // Slate dark
            ctx.fillRect(centerX - stemW / 2, chairY + T - 4 * scale, stemW, 4 * scale); // Stem
            ctx.fillRect(px + 2 * scale, chairY + T - 2 * scale, baseW, scale); // Horizontal base legs

            // 3. Seat Cushion (FRONT LAYER)
            // Side/Depth of seat
            ctx.fillStyle = SCENE_COLORS.chairShadow;
            ctx.fillRect(px + scale, chairY + T / 2, T - 2 * scale, scale * 3);
            
            // Top of seat
            ctx.fillStyle = SCENE_COLORS.chair;
            ctx.fillRect(px + scale, chairY + T / 2 - scale, T - 2 * scale, scale * 3);
            
            // Seat highlight
            ctx.fillStyle = lighten(SCENE_COLORS.chair, 10);
            ctx.fillRect(px + 2 * scale, chairY + T / 2 - scale, T - 4 * scale, scale);
            break;
        }
        case 'sofa': {
            const isU = prop.variant === 1;
            const isBack = prop.facing === 'back';
            const sofaW = isU ? T * 4 : T * 3;

            // Shadow
            ctx.fillStyle = 'rgba(0,0,0,0.12)';
            if (isU) {
                // Wide shadow for U shape
                ctx.fillRect(px - scale, py + T - 2 * scale, T * 4 + 2 * scale, T + scale);
            } else {
                ctx.fillRect(px - scale, py + T - 2 * scale, T * 3 + 2 * scale, 4 * scale);
            }
            
            // Body (Base) - Increased height for bigger sofa look
            ctx.fillStyle = SCENE_COLORS.sofa;
            if (isU) {
                if (isBack) {
                    // Backrest at bottom, wings go UP
                    ctx.fillRect(px, py + T, T * 4, T * 0.75); // Heightened
                    ctx.fillRect(px, py, T, T * 1.5);
                    ctx.fillRect(px + T * 3, py, T, T * 1.5);
                } else {
                    ctx.fillRect(px, py + T / 2, T * 4, T * 0.75);
                    ctx.fillRect(px, py + T, T, T * 1.5);
                    ctx.fillRect(px + T * 3, py + T, T, T * 1.5);
                }
            } else {
                ctx.fillRect(px, py + T / 2, T * 3, T * 0.75);
            }
            
            // Backrest - Thicker backrest
            const backY = isBack ? py + T + T / 2 : py;
            ctx.fillStyle = darken(SCENE_COLORS.sofa, 15);
            ctx.fillRect(px, backY, sofaW, T * 0.75);
            ctx.fillStyle = SCENE_COLORS.sofa;
            ctx.fillRect(px + scale, backY + scale, sofaW - 2 * scale, T * 0.75 - scale);

            // Cushions
            const cushionW = T - 4 * scale;
            const offsets = isU ? [0, T, T * 2, T * 3] : [0, T, T * 2];
            
            offsets.forEach(off => {
                const cY = isBack ? py + T - scale : py + T / 2 - 2 * scale;
                ctx.fillStyle = SCENE_COLORS.sofaLight;
                ctx.fillRect(px + off + 2 * scale, cY, cushionW, T * 0.6); // Slightly deeper cushions
                ctx.fillStyle = lighten(SCENE_COLORS.sofaLight, 10);
                ctx.fillRect(px + off + 2 * scale, cY, cushionW, scale);
                
                if (isU && (off === 0 || off === T * 3)) {
                    // Side cushions for wings
                    const wingCY = isBack ? py + scale : py + T - scale;
                    ctx.fillStyle = SCENE_COLORS.sofaLight;
                    ctx.fillRect(px + off + 2 * scale, wingCY, cushionW, T * 1.2);
                }
            });

            // Armrests/Corners
            ctx.fillStyle = darken(SCENE_COLORS.sofa, 20);
            if (isU) {
                const armY = isBack ? py : py + T + T / 2;
                ctx.fillRect(px, armY, T, scale * 3); // Thicker armrests
                ctx.fillRect(px + T * 3, armY, T, scale * 3);
            } else {
                ctx.fillRect(px, py + T / 4, 3 * scale, T * 0.75);
                ctx.fillRect(px + T * 3 - 3 * scale, py + T / 4, 3 * scale, T * 0.75);
            }
            break;
        }
        case 'plant': {
            // Pot
            ctx.fillStyle = SCENE_COLORS.plantPot;
            ctx.fillRect(px + T / 4, py + T / 2, T / 2, T / 2);
            // Shaded leaves
            ctx.fillStyle = darken(SCENE_COLORS.plant, 15);
            ctx.fillRect(px + 4 * scale, py, T - 8 * scale, T / 2);
            ctx.fillStyle = SCENE_COLORS.plant;
            ctx.fillRect(px + 5 * scale, py - scale, T - 10 * scale, T / 2 - scale);
            break;
        }
        case 'clock': {
            // Modern Round Wall Clock
            const cx = px + T / 2;
            const cy = py + T / 2;
            
            // Outer Ring
            ctx.fillStyle = '#1e293b'; 
            ctx.fillRect(px + 4 * scale, py + 4 * scale, T - 8 * scale, T - 8 * scale);
            
            // Face
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(px + 5 * scale, py + 5 * scale, T - 10 * scale, T - 10 * scale);
            
            // Hands (simulated)
            ctx.fillStyle = '#ef4444'; // Second hand
            ctx.fillRect(cx, cy - 2 * scale, scale, 3 * scale);
            ctx.fillStyle = '#1e293b'; // Hour hand
            ctx.fillRect(cx - 2 * scale, cy, 3 * scale, scale);
            break;
        }
        case 'bookshelf': {
            // Filing Cabinet / Bookshelf Style
            ctx.fillStyle = '#475569'; // Frame color
            ctx.fillRect(px, py, T, T * 2);
            
            // Draw 4 drawer-like compartments
            for (let i = 0; i < 4; i++) {
                const drawY = py + i * (T / 2) + scale;
                // Drawer face
                ctx.fillStyle = lighten('#475569', 5);
                ctx.fillRect(px + scale, drawY, T - 2 * scale, (T / 2) - 2 * scale);
                // Handle
                ctx.fillStyle = '#1e293b';
                ctx.fillRect(px + T / 2 - 2 * scale, drawY + scale * 2, 4 * scale, scale);
            }
            break;
        }
        case 'coffee_machine': {
            const isLeft = prop.facing === 'left';
            // Water Dispenser Design
            // Body (White/Grey base)
            ctx.fillStyle = '#f1f5f9';
            ctx.fillRect(px + 4 * scale, py + T - scale, T - 8 * scale, T);
            // Bottle (Light Blue Transparent)
            ctx.fillStyle = 'rgba(186, 230, 253, 0.8)';
            ctx.fillRect(px + 5 * scale, py + scale, T - 10 * scale, T - 2 * scale);
            // Tap/Drip area (Flip based on facing)
            ctx.fillStyle = '#94a3b8';
            const tapX = isLeft ? px + 4 * scale : px + T - 6 * scale;
            ctx.fillRect(tapX, py + T, 2 * scale, 3 * scale);
            break;
        }
        case 'fridge': {
            const isLeft = prop.facing === 'left';
            // Office Refrigerator (Tall, Metallic)
            ctx.fillStyle = '#94a3b8'; // Stainless Steel
            ctx.fillRect(px, py, T, T * 2);
            
            // Door reflection shadow
            ctx.fillStyle = 'rgba(255,255,255,0.1)';
            ctx.fillRect(px + scale, py + scale, scale * 2, T * 2 - scale * 4);
            
            // Door Handle (Positioned based on facing)
            ctx.fillStyle = '#1e293b';
            if (isLeft) {
                // Handle on the left side of the door
                ctx.fillRect(px + 1 * scale, py + T - 10 * scale, 2 * scale, 8 * scale);
                // Magnets/Stickers
                ctx.fillStyle = '#fbbf24'; // Yellow note
                ctx.fillRect(px + T - 6*scale, py + 4*scale, 3*scale, 4*scale);
            } else {
                ctx.fillRect(px + T - 3 * scale, py + T - 10 * scale, 2 * scale, 8 * scale);
                // Magnets
                ctx.fillStyle = '#3b82f6'; // Blue magnet
                ctx.fillRect(px + 3*scale, py + 5*scale, 2*scale, 2*scale);
            }
            
            // Bottom vent
            ctx.fillStyle = '#1e293b';
            ctx.fillRect(px + 2 * scale, py + T * 2 - 2 * scale, T - 4 * scale, scale);
            break;
        }
        case 'whiteboard': {
            const wX = px;
            const wY = py;
            const wW = T * 4; // Much wider for world map
            const wH = T * 2;

            // Frame
            ctx.fillStyle = '#1e293b'; 
            ctx.fillRect(wX - scale, wY - scale, wW + 2 * scale, wH + 2 * scale);
            
            // Map Background (Darker Slate)
            ctx.fillStyle = '#334155';
            ctx.fillRect(wX, wY, wW, wH);

            // World Map - Procedural abstraction of continents (Greenish)
            ctx.fillStyle = '#4d7c0f'; 
            // Americas
            ctx.fillRect(wX + 2*scale, wY + 4*scale, 4*scale, 4*scale);
            ctx.fillRect(wX + 3*scale, wY + 8*scale, 2*scale, 6*scale);
            // Eurasia/Africa
            ctx.fillRect(wX + 10*scale, wY + 3*scale, 14*scale, 5*scale);
            ctx.fillRect(wX + 12*scale, wY + 8*scale, 6*scale, 5*scale);
            // Oceania
            ctx.fillRect(wX + 25*scale, wY + 10*scale, 3*scale, 2*scale);
            
            // Radar-like scanning line
            ctx.fillStyle = 'rgba(74, 222, 128, 0.2)';
            const scanX = (monitorFrame * 4) % (wW - 4 * scale);
            ctx.fillRect(wX + scanX, wY, scale * 2, wH);
            break;
        }
    }
}

// ─── Walkable path: simple 4-directional BFS ─────────────────────────────────

export interface PathOptions {
    /** Let the route START on a blocked tile: a resident leaving furniture. */
    allowBlockedStart?: boolean;
    /**
     * Let the final step land ON a blocked tile. Rest spots sit on the sofa, and
     * the resident has to walk the last tile onto it instead of stopping on the
     * access tile beside it. Only the GOAL is opened, never the tiles in between.
     */
    allowBlockedTarget?: boolean;
}

export function findPath(
    walkable: boolean[][],
    fromX: number, fromY: number,
    toX: number, toY: number,
    options: PathOptions = {},
): Array<[number, number]> {
    const rows = walkable.length;
    const cols = walkable[0].length;

    // Ensure inputs are integers to avoid index undefined errors
    fromX = Math.round(fromX);
    fromY = Math.round(fromY);
    toX = Math.round(toX);
    toY = Math.round(toY);

    // Bounds check to avoid "Cannot set properties of undefined"
    if (fromY < 0 || fromY >= rows || fromX < 0 || fromX >= cols) return [];

    const startOpen = !!walkable[fromY]?.[fromX];
    // Seated poses can start inside furniture. Without `allowBlockedStart`, leave
    // from the nearest access tile rather than a blocked first node.
    if (!startOpen && !options.allowBlockedStart) {
        let best: [number, number] | null = null;
        let distance = Infinity;
        for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
            const d = Math.abs(x - fromX) + Math.abs(y - fromY);
            if (walkable[y][x] && d < distance) { best = [x, y]; distance = d; }
        }
        return best ? findPath(walkable, best[0], best[1], toX, toY, options) : [];
    }

    const targetBlocked = !walkable[toY]?.[toX];
    /** The goal may be furniture the resident walks the last step onto. */
    const goalOnBlockedTile = targetBlocked && !!options.allowBlockedTarget;
    const requestedX = toX, requestedY = toY;
    if (targetBlocked && !goalOnBlockedTile) {
        // Find nearest walkable to target
        let best: [number, number] | null = null;
        let bestDist = Infinity;
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                if (!walkable[r][c]) continue;
                const d = Math.abs(r - toY) + Math.abs(c - toX);
                if (d < bestDist) { bestDist = d; best = [c, r]; }
            }
        }
        if (!best) return [];
        [toX, toY] = best;
    }

    /** Floor, plus the two ends the caller explicitly allowed. */
    const passable = (x: number, y: number): boolean => {
        if (walkable[y][x]) return true;
        if (goalOnBlockedTile && x === toX && y === toY) return true;
        return !!options.allowBlockedStart && x === fromX && y === fromY;
    };
    /** A substituted target still needs the full BFS to find the nearest reached tile. */
    const exploreAll = targetBlocked && !goalOnBlockedTile;

    const visited = Array.from({ length: rows }, () => new Array(cols).fill(false));
    const prev = Array.from({ length: rows }, () => new Array<[number, number] | null>(cols).fill(null));
    const queue: Array<[number, number]> = [[fromX, fromY]];
    visited[fromY][fromX] = true;

    while (queue.length > 0) {
        const [cx, cy] = queue.shift()!;
        if (!exploreAll && cx === toX && cy === toY) break;
        for (const [dx, dy] of [[0,-1],[0,1],[-1,0],[1,0]]) {
            const nx = cx + dx, ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
            if (!passable(nx, ny) || visited[ny][nx]) continue;
            visited[ny][nx] = true;
            prev[ny][nx] = [cx, cy];
            queue.push([nx, ny]);
        }
    }

    // Furniture access must be in the source's connected floor region, not
    // merely the geometrically nearest tile on the far side of an obstacle.
    if (exploreAll) {
        let distance = Infinity;
        for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
            const d = Math.abs(x - requestedX) + Math.abs(y - requestedY);
            if (visited[y][x] && d < distance) { toX = x; toY = y; distance = d; }
        }
    }
    // An unreachable target is not a one-node route to that target.
    if (!visited[toY]?.[toX]) return [];
    const path: Array<[number, number]> = [];
    let cur: [number, number] | null = [toX, toY];
    while (cur) {
        path.unshift(cur);
        const [cx, cy]: [number, number] = cur;
        if (cx === fromX && cy === fromY) break;
        cur = prev[cy][cx];
    }
    return path.length > 1 ? path : [];
}
