/**
 * Spatial blueprint compiler, ASCII minimap diagnostics, and preset-to-blueprint
 * converter for Working Areas Single Canvas AI Assist.
 *
 * The model supplies high-level zones and elements; this module computes all
 * tile grids, walkability masks, seat anchors, rest/team spots, and BFS access
 * checks so the preview and AI feedback always agree.
 */

export type FloorSurface =
    | 'office' | 'oak' | 'carpet' | 'rug' | 'tile'
    | 'stone' | 'deck' | 'grass' | 'sand' | 'water' | 'pool' | 'tatami' | 'marble' | 'sky';

export type BlueprintEnvironment = 'indoor' | 'rooftop' | 'open';

export interface BlueprintZone {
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

export interface BlueprintItem {
    id: string;
    kind: string;
    x: number;
    y: number;
    length?: number;
    width?: number;
    height?: number;
    facing?: 'up' | 'down' | 'left' | 'right';
    variant?: number;
    color?: string;
    role?: 'decor' | 'rest' | 'team';
    shapes?: CustomShape[];
}

export interface Blueprint {
    cols: number;
    rows: number;
    entranceX: number;
    entranceY: number;
    environment?: BlueprintEnvironment;
    zones?: BlueprintZone[];
    elements: BlueprintItem[];
}

export const SURFACES: FloorSurface[] = [
    'office', 'oak', 'carpet', 'rug', 'tile', 'stone', 'deck', 'grass', 'sand', 'water', 'pool', 'tatami', 'marble', 'sky',
];

const BLOCKING_SURFACES = new Set<FloorSurface>(['water', 'pool', 'sky']);
const OUTDOOR_TROPICAL_SURFACES = new Set<FloorSurface>(['sand', 'pool', 'deck']);

interface PropSpec {
    w: number;
    h: number;
    minW?: number;
    maxW?: number;
    minH?: number;
    maxH?: number;
    rotates?: boolean;
    propType: string;
    role: 'work' | 'meeting' | 'lounge' | 'pantry' | 'decor';
}

const PROP_SPECS: Record<string, PropSpec> = {
    desk: { w: 4, h: 5, propType: 'desk', role: 'work' },
    meeting_table: { w: 4, h: 3, minW: 2, maxW: 12, minH: 2, maxH: 8, propType: 'desk', role: 'meeting' },
    meeting_chair: { w: 1, h: 1, propType: 'chair', role: 'meeting' },
    sofa: { w: 4, h: 2, minW: 3, maxW: 8, minH: 2, maxH: 2, rotates: true, propType: 'sofa', role: 'lounge' },
    lounge_chair: { w: 2, h: 2, propType: 'chair', role: 'lounge' },
    bed: { w: 2, h: 3, rotates: true, propType: 'bed', role: 'lounge' },
    sun_lounger: { w: 2, h: 3, rotates: true, propType: 'sun_lounger', role: 'lounge' },
    bar_stool: { w: 1, h: 1, propType: 'bar_stool', role: 'pantry' },
    coffee_table: { w: 2, h: 2, minW: 1, maxW: 6, minH: 1, maxH: 4, propType: 'coffee_table', role: 'lounge' },
    dining_table: { w: 2, h: 2, minW: 2, maxW: 6, minH: 2, maxH: 4, propType: 'dining_table', role: 'pantry' },
    bookshelf: { w: 2, h: 3, minW: 1, maxW: 6, minH: 2, maxH: 4, propType: 'bookshelf', role: 'decor' },
    plant: { w: 1, h: 1, propType: 'plant', role: 'decor' },
    tree: { w: 2, h: 2, propType: 'tree', role: 'decor' },
    bush: { w: 1, h: 1, minW: 1, maxW: 6, minH: 1, maxH: 2, propType: 'bush', role: 'decor' },
    umbrella: { w: 2, h: 2, propType: 'umbrella', role: 'decor' },
    fountain: { w: 3, h: 3, minW: 2, maxW: 5, minH: 2, maxH: 5, propType: 'fountain', role: 'decor' },
    counter: { w: 4, h: 2, minW: 2, maxW: 10, minH: 2, maxH: 2, propType: 'desk', role: 'pantry' },
    coffee_machine: { w: 2, h: 1, propType: 'coffee_machine', role: 'pantry' },
    fridge: { w: 2, h: 3, propType: 'fridge', role: 'pantry' },
    vending_machine: { w: 2, h: 3, propType: 'vending_machine', role: 'pantry' },
    whiteboard: { w: 4, h: 2, minW: 2, maxW: 8, minH: 2, maxH: 2, propType: 'whiteboard', role: 'meeting' },
    monitor: { w: 3, h: 2, minW: 2, maxW: 6, minH: 2, maxH: 2, propType: 'monitor', role: 'meeting' },
    game_table: { w: 3, h: 2, minW: 3, maxW: 4, minH: 2, maxH: 3, propType: 'game_table', role: 'lounge' },
    lamp: { w: 1, h: 1, propType: 'lamp', role: 'decor' },
    reception_desk: { w: 4, h: 2, minW: 3, maxW: 8, minH: 2, maxH: 2, propType: 'reception_desk', role: 'decor' },
    planter_box: { w: 3, h: 1, minW: 2, maxW: 8, minH: 1, maxH: 2, propType: 'planter_box', role: 'decor' },
    bench: { w: 3, h: 1, minW: 2, maxW: 6, minH: 1, maxH: 2, propType: 'bench', role: 'lounge' },
    solar_panel: { w: 2, h: 2, minW: 2, maxW: 4, minH: 2, maxH: 3, propType: 'solar_panel', role: 'decor' },
    custom_prop: { w: 2, h: 2, minW: 1, maxW: 8, minH: 1, maxH: 6, propType: 'custom_prop', role: 'decor' },
};

const ALL_KINDS = [
    'wall_h', 'wall_v', 'door', 'window', 'shoji',
    'parapet_h', 'parapet_v', 'railing_h', 'railing_v',
    ...Object.keys(PROP_SPECS),
];

const MIN_DIM = 12;
const MAX_DIM = 72;
const MAX_ITEMS = 250;
const MAX_ZONES = 80;

const coord = { type: 'integer', minimum: 0, maximum: MAX_DIM - 1 };
const dimension = { type: 'integer', minimum: MIN_DIM, maximum: MAX_DIM };

const zoneSchema = {
    type: 'array',
    maxItems: MAX_ZONES,
    description: 'Floor surface regions painted in order. Water and pool block movement unless covered by a later walkable zone (such as a deck bridge).',
    items: {
        type: 'object',
        required: ['id', 'surface', 'x', 'y', 'width', 'height'],
        additionalProperties: false,
        properties: {
            id: { type: 'string', description: 'Unique stable ID, e.g. zone-pool or zone-patio' },
            surface: { type: 'string', enum: SURFACES },
            x: coord,
            y: coord,
            width: { type: 'integer', minimum: 1, maximum: MAX_DIM - 2 },
            height: { type: 'integer', minimum: 1, maximum: MAX_DIM - 2 },
            label: { type: 'string', maxLength: 32 },
            color: { type: 'string', description: 'Optional #RRGGBB hex tint for rug, carpet, or floor surfaces' },
        },
    },
};

const itemSchema = {
    type: 'array',
    maxItems: MAX_ITEMS,
    items: {
        type: 'object',
        required: ['id', 'kind', 'x', 'y'],
        additionalProperties: false,
        properties: {
            id: { type: 'string', description: 'Unique stable ID, e.g. desk-1 or lounger-1' },
            kind: { type: 'string', enum: ALL_KINDS },
            x: coord,
            y: coord,
            length: { type: 'integer', minimum: 1, maximum: MAX_DIM - 2, description: 'Length in tiles for wall_h, wall_v, door, window, or shoji' },
            width: { type: 'integer', minimum: 1, maximum: 12, description: 'Optional custom width for resizable furniture or custom_prop' },
            height: { type: 'integer', minimum: 1, maximum: 8, description: 'Optional custom height for resizable furniture or custom_prop' },
            facing: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: 'Orientation for seats, sofas, beds, sun_lounger, custom_prop, and appliances' },
            variant: { type: 'integer', minimum: 0, maximum: 9, description: 'Style variant: desk 0-3=oak, 4=dual-monitor, 5=white minimalist, 6=dark walnut; tree 0=leafy, 1=palm; umbrella 0=coral, 1=teal' },
            color: { type: 'string', description: 'Optional #RRGGBB custom color tint for desks, sofas, chairs, beds, loungers, umbrellas, tables, counters, lamps, bookshelves, or custom_prop' },
            role: { type: 'string', enum: ['decor', 'rest', 'team'], description: 'For custom_prop only: decor (default), rest (adds usable rest spot e.g. zabuton/futon), or team (adds meeting seat)' },
            shapes: {
                type: 'array',
                maxItems: 24,
                description: 'Pixel-art rectangles in local 16px-per-tile coords (0..width*16, 0..height*16) for custom_prop or custom work desk desktop redesign (max 16 on desk).',
                items: {
                    type: 'object',
                    required: ['x', 'y', 'w', 'h', 'color'],
                    additionalProperties: false,
                    properties: {
                        x: { type: 'integer', minimum: 0, maximum: 127 },
                        y: { type: 'integer', minimum: -6, maximum: 95 },
                        w: { type: 'integer', minimum: 1, maximum: 128 },
                        h: { type: 'integer', minimum: 1, maximum: 96 },
                        color: { type: 'string' },
                        border: { type: 'boolean' },
                    },
                },
            },
        },
    },
};

export const blueprintTools = {
    area_draw: {
        description: 'Draw a Single Canvas floor plan from coordinates (from scratch or reference image). Supports environment="indoor" (default enclosed walls), "rooftop" (open sky, clouds, low concrete parapet/glass railing, wooden stairs), or "open" (open-air outdoor ground).',
        parameters: {
            type: 'object',
            properties: {
                name: { type: 'string', maxLength: 32, description: 'Optional short English area name' },
                environment: { type: 'string', enum: ['indoor', 'rooftop', 'open'], description: 'indoor (default), rooftop (sky/clouds + low parapet deck), or open (open-air park/plaza)' },
                cols: dimension,
                rows: dimension,
                entranceX: coord,
                entranceY: coord,
                zones: zoneSchema,
                elements: itemSchema,
            },
            required: ['cols', 'rows', 'entranceX', 'entranceY', 'elements'],
            additionalProperties: false,
        },
    },
    area_edit: {
        description: 'Patch a Canvas drawing by ID (elements or zones). Auto-converts a preset to a free drawing if needed. Supply full items/zones for additions or replacements; unmentioned items stay put. Use remove for deleting element or zone IDs.',
        parameters: {
            type: 'object',
            properties: {
                name: { type: 'string', maxLength: 32, description: 'Optional short English area name' },
                environment: { type: 'string', enum: ['indoor', 'rooftop', 'open'], description: 'Optional environment switch (indoor, rooftop, open)' },
                cols: dimension,
                rows: dimension,
                entranceX: coord,
                entranceY: coord,
                zones: zoneSchema,
                elements: itemSchema,
                remove: { type: 'array', items: { type: 'string' }, description: 'Element or zone IDs to remove' },
            },
            additionalProperties: false,
        },
    },
};

export const drawingGuide = `
Grid: 12-72 x 12-72 tiles (origin 0,0 at top-left). Keep proportions compact and warm: 4-8 desks fit well in ~36-46 cols; adding an outdoor pool/courtyard or rooftop garden fits well in ~44-56 x 28-38.
Environments:
- indoor (default): automatic solid outer walls at x=0, x=cols-1, y=0..1 (north raised wall), y=rows-1. Usable interior: x=1..cols-2, y=2..rows-2. Entrance on any outer border (north/south: x in 1..cols-3; west/east: y in 2..rows-3).
- rooftop: open sky & drifting clouds on top (y=0..2) and sides (x=0, x=cols-1), surrounded by a low concrete parapet at y=3, y=rows-1, x=1, x=cols-2. Usable rooftop deck: x=2..cols-3, y=4..rows-2. Entrance (wooden rooftop stairs) can sit on any parapet edge (y=3 or rows-1 with x in 2..cols-4; x=1 or cols-2 with y in 4..rows-3) OR inside the deck. Carve stepped/L-shaped terraces by placing surface:"sky" zones + parapet_h/parapet_v/railing_h/railing_v! Build a rooftop greenhouse or studio room using wall_h/wall_v/window!
- open: open-air ground across the whole grid with no forced outer walls. Place fences/railings/walls freely anywhere.
Walls, screens & railings: wall_h/wall_v (tall plaster), window (north clerestory or interior glass), shoji (Japanese wood-and-washi screen), parapet_h/parapet_v (low rooftop concrete wall, no tall overhang), railing_h/railing_v (glass/steel balcony railing, lets sky show through). door cuts through any continuous wall, window, shoji, parapet, or railing; keep both sides clear.
Raised wall clearance: the row immediately north (y-1) of an interior wall_h, window, or shoji is reserved for its raised 3D face (except at doorways). Parapets and railings are low and do NOT block y-1!
Floor zones (painted in order, non-overlapping IDs): office, oak, carpet, rug, tile, stone, deck, grass, sand, tatami, marble, water (koi pond), pool (swimming pool), sky (open rooftop void, non-walkable).
Guided creative customization:
- Built-in props first when they fit; use custom_prop (1-8 x 1-6 tiles, up to 24 layered pixel rects in 16px-per-tile coords with border:true for crisp ink outlines) for unique theme items (greenhouse arch, kotatsu, zabuton with role:"rest"/"team", bonsai, stone lantern, water tank, compost bin, sushi bar, server rack).
- Work desks (4x5, facing up): variant 0-3=oak, 4=dual-monitor, 5=white minimalist, 6=dark walnut; optionally pass color "#RRGGBB" and/or custom desktop shapes (up to 16 pixel rects in 64x32 px) while preserving avatar seating!
- Always set facing explicitly so chairs/sofas/benches/loungers face their table or view.
Default prop footprints [w, h] (and resizable ranges):
- Work & meeting: desk [4,5] (1-100 desks), meeting_table [4,3] (2-12 x 2-8), meeting_chair [1,1], whiteboard [4,2] (2-8 x 2), monitor [3,2] (2-6 x 2), reception_desk [4,2] (3-8 x 2).
- Lounge & rest: sofa [4,2] (rotates 2x4, len 3-8), bench [3,1] (2-6 x 1-2, rest seat), lounge_chair [2,2], bed [2,3] (rotates 3x2), sun_lounger [2,3] (rotates 3x2), coffee_table [2,2] (1-6 x 1-4), game_table [3,2] (3-4 x 2-3), bookshelf [2,3] (1-6 x 2-4), lamp [1,1].
- Cafe & pantry: counter [4,2] (2-10 x 2), dining_table [2,2] (2-6 x 2-4), bar_stool [1,1], coffee_machine [2,1], fridge [2,3], vending_machine [2,3].
- Outdoor, pool & rooftop: planter_box [3,1] (2-8 x 1-2), solar_panel [2,2] (2-4 x 2-3), tree [2,2] (0=leafy, 1=palm), bush [1,1] (1-6 x 1-2), plant [1,1], umbrella [2,2], fountain [3,3] (2-5 x 2-5).
- Custom: custom_prop [2,2] (1-8 x 1-6, role: decor/rest/team, shapes: [{x,y,w,h,color,border?}]).
Best practices:
- Keep 2-tile walkways between zones/rows and around pools/tables.
- Every tool result returns valid, issues[], summary, and an ASCII minimap. Fix every issue via area_edit until valid=true.
`;

function integer(value: unknown, min: number, max: number, field: string) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
        throw new Error(field + ' must be an integer from ' + min + ' to ' + max);
    }
    return value;
}

function validId(id: unknown): id is string {
    return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(id);
}

export function drawing(input: unknown, previous?: Blueprint): Blueprint {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('Expected a drawing object.');
    }
    const raw = input as Record<string, unknown>;
    const source = { ...previous, ...raw } as Record<string, unknown>;
    const cols = integer(source.cols, MIN_DIM, MAX_DIM, 'cols');
    const rows = integer(source.rows, MIN_DIM, MAX_DIM, 'rows');
    const envRaw = source.environment ?? 'indoor';
    if (envRaw !== 'indoor' && envRaw !== 'rooftop' && envRaw !== 'open') {
        throw new Error('environment must be indoor, rooftop, or open.');
    }
    const environment = envRaw as BlueprintEnvironment;
    const entranceX = integer(source.entranceX, 0, cols - 1, 'entranceX');
    const entranceY = integer(source.entranceY, 0, rows - 1, 'entranceY');
    if (environment === 'indoor') {
        const side = entranceX === 0 || entranceX === cols - 1;
        if (side
            ? entranceY < 2 || entranceY > rows - 3
            : (entranceY !== 0 && entranceY !== rows - 1) || entranceX < 1 || entranceX > cols - 3) {
            throw new Error('Put the entrance on any outer border (north/south: x in 1..cols-3; west/east: y in 2..rows-3).');
        }
    } else if (environment === 'rooftop') {
        if (entranceX < 1 || entranceX > cols - 3 || entranceY < 3 || entranceY > rows - 1) {
            throw new Error('For rooftop, put the entrance on a parapet edge (x in 1..cols-3, y in 3..rows-1) or inside the deck.');
        }
    } else {
        if (entranceX > cols - 2 || entranceY > rows - 1) {
            throw new Error('Put the entrance inside the open area (x in 0..cols-2, y in 0..rows-1).');
        }
    }

    const zonesById = new Map((previous?.zones ?? []).map(z => [z.id, z]));
    const itemsById = new Map((previous?.elements ?? []).map(item => [item.id, item]));

    if (raw.remove !== undefined) {
        if (!previous || !Array.isArray(raw.remove)) throw new Error('Use remove only in area_edit.');
        for (const id of raw.remove) {
            if (typeof id !== 'string') throw new Error('Invalid ID in remove.');
            const deleted = zonesById.delete(id) || itemsById.delete(id);
            if (!deleted) throw new Error('Unknown ID "' + id + '" in remove.');
        }
    }

    if (raw.zones !== undefined) {
        if (!Array.isArray(raw.zones) || raw.zones.length > MAX_ZONES) {
            throw new Error('Provide up to ' + MAX_ZONES + ' floor zones.');
        }
        const seenZones = new Set<string>();
        for (const z of raw.zones) {
            if (!z || typeof z !== 'object' || Array.isArray(z)) throw new Error('Invalid zone entry.');
            const zone = z as Record<string, unknown>;
            if (!validId(zone.id) || seenZones.has(zone.id)) {
                throw new Error('Zone IDs must be unique short strings (letters, digits, hyphens, underscores).');
            }
            if (itemsById.has(zone.id)) throw new Error('Zone ID "' + zone.id + '" collides with an element ID.');
            seenZones.add(zone.id);
            if (typeof zone.surface !== 'string' || !SURFACES.includes(zone.surface as FloorSurface)) {
                throw new Error('Unsupported surface for zone ' + zone.id);
            }
            const nextZone: BlueprintZone = {
                id: zone.id,
                surface: zone.surface as FloorSurface,
                x: integer(zone.x, environment === 'open' ? 0 : 1, cols - 1, zone.id + '.x'),
                y: integer(zone.y, environment === 'open' ? 0 : 2, rows - 1, zone.id + '.y'),
                width: integer(zone.width, 1, cols, zone.id + '.width'),
                height: integer(zone.height, 1, rows, zone.id + '.height'),
            };
            if (zone.label !== undefined) {
                if (typeof zone.label !== 'string' || zone.label.length > 32) {
                    throw new Error(zone.id + '.label must be a string up to 32 chars.');
                }
                if (zone.label.trim()) nextZone.label = zone.label.trim();
            }
            if (zone.color !== undefined) {
                if (typeof zone.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(zone.color)) {
                    throw new Error(zone.id + '.color must be #RRGGBB.');
                }
                nextZone.color = zone.color;
            }
            zonesById.set(zone.id, nextZone);
        }
        if (zonesById.size > MAX_ZONES) throw new Error('Maximum ' + MAX_ZONES + ' zones.');
    } else if (!previous) {
        zonesById.clear();
    }

    const edits = raw.elements ?? (previous ? [] : null);
    if (!Array.isArray(edits) || edits.length > MAX_ITEMS) {
        throw new Error('Provide an array of up to ' + MAX_ITEMS + ' elements.');
    }
    const seenItems = new Set<string>();
    for (const rawItem of edits) {
        if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) throw new Error('Invalid element entry.');
        const item = rawItem as Record<string, unknown>;
        const { id, kind, facing } = item;
        if (!validId(id) || seenItems.has(id)) {
            throw new Error('Element IDs must be unique short strings (letters, digits, hyphens, underscores).');
        }
        if (zonesById.has(id)) throw new Error('Element ID "' + id + '" collides with a zone ID.');
        seenItems.add(id);
        if (typeof kind !== 'string' || !ALL_KINDS.includes(kind)) throw new Error('Unsupported object "' + String(kind) + '" on ' + id);
        const isArch = kind.startsWith('wall_') || kind.startsWith('parapet_') || kind.startsWith('railing_')
            || kind === 'door' || kind === 'window' || kind === 'shoji';
        const minX = environment === 'open' ? 0 : 1;
        const maxX = environment === 'open' ? cols - 1 : cols - 2;
        const minY = kind === 'window' || environment === 'open' ? 0 : environment === 'rooftop' ? 3 : 2;
        const maxY = environment === 'open' || (environment === 'rooftop' && isArch) ? rows - 1 : rows - 2;
        const next: BlueprintItem = {
            id,
            kind,
            x: integer(item.x, minX, maxX, id + '.x'),
            y: integer(item.y, minY, maxY, id + '.y'),
        };
        if (isArch) {
            next.length = integer(item.length ?? 1, 1, MAX_DIM - 1, id + '.length');
        } else {
            const spec = PROP_SPECS[kind];
            if (item.width !== undefined) {
                const minW = spec.minW ?? spec.w;
                const maxW = spec.maxW ?? spec.w;
                next.width = integer(item.width, Math.min(minW, spec.minH ?? spec.h), Math.max(maxW, spec.maxH ?? spec.h), id + '.width');
            }
            if (item.height !== undefined) {
                const minH = spec.minH ?? spec.h;
                const maxH = spec.maxH ?? spec.h;
                next.height = integer(item.height, Math.min(minH, spec.minW ?? spec.w), Math.max(maxH, spec.maxW ?? spec.w), id + '.height');
            }
        }
        if (facing !== undefined) {
            if (typeof facing !== 'string' || !['up', 'down', 'left', 'right'].includes(facing)) {
                throw new Error('Invalid facing for ' + id);
            }
            if (kind === 'desk' && facing !== 'up') throw new Error('Desk ' + id + ' always faces up.');
            if (['counter', 'fridge', 'coffee_machine', 'vending_machine'].includes(kind) && !['up', 'down'].includes(facing)) {
                throw new Error('Appliance ' + id + ' must face up or down.');
            }
            next.facing = facing as BlueprintItem['facing'];
        }
        if (item.variant !== undefined) {
            next.variant = integer(item.variant, 0, 9, id + '.variant');
        }
        if (item.color !== undefined) {
            if (typeof item.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(item.color)) {
                throw new Error(id + '.color must be #RRGGBB.');
            }
            next.color = item.color;
        }
        if (item.role !== undefined) {
            if (kind !== 'custom_prop' || typeof item.role !== 'string' || !['decor', 'rest', 'team'].includes(item.role)) {
                throw new Error(id + '.role is only valid on custom_prop (decor, rest, or team).');
            }
            next.role = item.role as BlueprintItem['role'];
        }
        if (item.shapes !== undefined) {
            if (kind !== 'custom_prop' && kind !== 'desk') {
                throw new Error(id + '.shapes is only supported on custom_prop and desk.');
            }
            const maxShapes = kind === 'desk' ? 16 : 24;
            if (!Array.isArray(item.shapes) || item.shapes.length > maxShapes) {
                throw new Error(id + '.shapes must be an array of up to ' + maxShapes + ' rectangles.');
            }
            next.shapes = item.shapes.map((rawShape, idx) => {
                if (!rawShape || typeof rawShape !== 'object' || Array.isArray(rawShape)) {
                    throw new Error(id + '.shapes[' + idx + '] must be an object.');
                }
                const s = rawShape as Record<string, unknown>;
                if (typeof s.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(s.color)) {
                    throw new Error(id + '.shapes[' + idx + '].color must be #RRGGBB.');
                }
                const rect: { x: number; y: number; w: number; h: number; color: string; border?: true } = {
                    x: integer(s.x, 0, 127, id + '.shapes[' + idx + '].x'),
                    y: integer(s.y, -6, 95, id + '.shapes[' + idx + '].y'),
                    w: integer(s.w, 1, 128, id + '.shapes[' + idx + '].w'),
                    h: integer(s.h, 1, 96, id + '.shapes[' + idx + '].h'),
                    color: s.color,
                };
                if (s.border) rect.border = true;
                return rect;
            });
        }
        itemsById.set(id, next);
    }
    if (itemsById.size > MAX_ITEMS) throw new Error('Maximum ' + MAX_ITEMS + ' elements.');

    const zones = [...zonesById.values()];
    return {
        cols,
        rows,
        entranceX,
        entranceY,
        ...(environment !== 'indoor' ? { environment } : {}),
        ...(zones.length ? { zones } : {}),
        elements: [...itemsById.values()],
    };
}

function resolveFootprint(item: BlueprintItem): [number, number] {
    const spec = PROP_SPECS[item.kind];
    if (!spec) return [1, 1];
    const dir = item.facing ?? 'down';
    const vertical = dir === 'left' || dir === 'right';
    let w = item.width ?? spec.w;
    let h = item.height ?? spec.h;
    if (spec.rotates && vertical && item.width === undefined && item.height === undefined) {
        [w, h] = [h, w];
    }
    if (item.kind === 'sofa') {
        const long = Math.max(3, Math.min(8, vertical ? h : w));
        w = vertical ? 2 : long;
        h = vertical ? long : 2;
    } else if (!spec.rotates) {
        w = Math.max(spec.minW ?? spec.w, Math.min(spec.maxW ?? spec.w, w));
        h = Math.max(spec.minH ?? spec.h, Math.min(spec.maxH ?? spec.h, h));
    }
    return [w, h];
}

export interface CompiledBlueprint {
    issues: string[];
    asciiMap: string;
    summary: {
        cols: number;
        rows: number;
        desks: number;
        restSpots: number;
        teamSpots: number;
        zones: number;
        elements: number;
        reachableTiles: number;
    };
    scene: {
        cols: number;
        rows: number;
        tiles: { type: string }[][];
        props: Record<string, unknown>[];
        walkableMask: boolean[][];
        agentSlots: { id: string; deskX: number; deskY: number; standX: number; standY: number }[];
        restZones: Record<string, unknown>[];
        teamWorkZones: Record<string, unknown>[];
        zones?: BlueprintZone[];
        environment?: BlueprintEnvironment;
        entrance: { x: number; y: number };
        designVersion: 'warm-office-v1';
        bgColor: string;
        floorColor: string;
        wallColor: string;
    };
}

function qyKey(kx: number, ky: number, width: number) { return ky * width + kx; }

const isBlockingTile = (t: string) =>
    t === 'empty' || t.startsWith('wall_') || t.startsWith('parapet_') || t.startsWith('railing_') || t === 'window' || t === 'shoji';

const isVBarrier = (t?: string) => t === 'wall_v' || t === 'parapet_v' || t === 'railing_v';

const isHBarrier = (t?: string) => t === 'wall_h' || t === 'window' || t === 'shoji' || t === 'parapet_h' || t === 'railing_h';

export function compileDrawing(b: Blueprint): CompiledBlueprint {
    const { cols, rows, elements, entranceX: ex, entranceY: ey } = b;
    const env: BlueprintEnvironment = b.environment ?? 'indoor';
    const zones = b.zones ?? [];
    const issues: string[] = [];
    const pushIssue = (msg: string) => {
        if (!issues.includes(msg)) issues.push(msg);
    };

    const tiles: { type: string }[][] = Array.from({ length: rows }, (_, y) =>
        Array.from({ length: cols }, (_cell, x) => {
            if (env === 'open') return { type: 'floor' };
            if (env === 'rooftop') {
                if (y < 3 || x === 0 || x === cols - 1) return { type: 'empty' };
                if (x === 1 || x === cols - 2) return { type: 'parapet_v' };
                if (y === 3 || y === rows - 1) return { type: 'parapet_h' };
                return { type: 'floor' };
            }
            return { type: x === 0 || x === cols - 1 ? 'wall_v' : y <= 1 || y === rows - 1 ? 'wall_h' : 'floor' };
        }),
    );
    const side = env === 'rooftop'
        ? (ex === 1 || ex === cols - 2)
        : (ex === 0 || ex === cols - 1);
    for (let i = 0; i < 2; i++) {
        const dx = ex + (side ? 0 : i);
        const dy = ey + (side ? i : 0);
        if (tiles[dy]?.[dx]) tiles[dy][dx].type = 'door';
        if (env === 'indoor' && ey === 0 && tiles[1]?.[ex + i]) tiles[1][ex + i].type = 'door';
    }

    const inside = (x: number, y: number) => env === 'open'
        ? (x >= 0 && y >= 0 && x < cols && y < rows)
        : env === 'rooftop'
            ? (x >= 2 && y >= 4 && x <= cols - 3 && y <= rows - 2)
            : (x > 0 && y > 1 && x < cols - 1 && y < rows - 1);
    const onArchBounds = (x: number, y: number) => env === 'rooftop'
        ? (x >= 1 && y >= 3 && x <= cols - 2 && y <= rows - 1)
        : inside(x, y);
    const access: { id: string; x: number; y: number }[] = [];
    const accessAny: { id: string; candidates: [number, number][] }[] = [];

    // 1. Place interior walls, parapets, and railings.
    for (const wall of elements.filter(o => o.kind.startsWith('wall_') || o.kind.startsWith('parapet_') || o.kind.startsWith('railing_'))) {
        const horizontal = wall.kind.endsWith('_h');
        const len = wall.length ?? 1;
        const allowEdge = wall.kind.startsWith('parapet_') || wall.kind.startsWith('railing_');
        for (let i = 0; i < len; i++) {
            const x = wall.x + (horizontal ? i : 0);
            const y = wall.y + (horizontal ? 0 : i);
            if (!(allowEdge ? onArchBounds(x, y) : inside(x, y))) {
                pushIssue(wall.id + ' extends past usable area at ' + x + ',' + y);
                break;
            }
            if (horizontal || tiles[y][x].type === 'floor' || (allowEdge && tiles[y][x].type.startsWith('parapet_'))) {
                tiles[y][x].type = wall.kind;
            }
        }
    }

    // 2. Place north clerestory windows (y<=1 in indoor), interior glass partitions (window), and shoji screens.
    for (const win of elements.filter(o => o.kind === 'window' || o.kind === 'shoji')) {
        const len = win.length ?? 1;
        if (win.kind === 'window' && win.y <= 1 && env === 'indoor') {
            for (let i = 0; i < len; i++) {
                const x = win.x + i;
                if (x < 1 || x > cols - 2) {
                    pushIssue(win.id + ' north window must stay in x=1..' + (cols - 2));
                    break;
                }
                if (tiles[0][x].type === 'door' || tiles[1][x].type === 'door') {
                    pushIssue(win.id + ' overlaps north entrance at ' + x + ',0');
                    break;
                }
                tiles[0][x].type = 'window';
                tiles[1][x].type = 'window';
            }
        } else {
            for (let i = 0; i < len; i++) {
                const x = win.x + i;
                const y = win.y;
                if (!inside(x, y)) {
                    pushIssue(win.id + ' extends past interior at ' + x + ',' + y);
                    break;
                }
                const cur = tiles[y][x].type;
                if (cur === 'door' || cur === 'wall_v') {
                    pushIssue(win.id + ' overlaps ' + cur + ' at ' + x + ',' + y);
                    break;
                }
                tiles[y][x].type = win.kind;
            }
        }
    }

    // 3. Cut doors through continuous walls, windows, shoji, parapets, or railings.
    for (const door of elements.filter(o => o.kind === 'door')) {
        const axis = tiles[door.y]?.[door.x]?.type;
        const h = isHBarrier(axis);
        const v = isVBarrier(axis);
        const len = door.length ?? 1;
        if (!h && !v) {
            pushIssue(door.id + ' must start on a wall, window, shoji, parapet, or railing at ' + door.x + ',' + door.y);
            continue;
        }
        for (let i = 0; i < len; i++) {
            const x = door.x + (h ? i : 0);
            const y = door.y + (h ? 0 : i);
            const cur = tiles[y]?.[x]?.type;
            const compatible = h ? isHBarrier(cur) : isVBarrier(cur);
            if (!onArchBounds(x, y) || !compatible) {
                pushIssue(door.id + ' needs a continuous barrier at ' + x + ',' + y);
                break;
            }
            tiles[y][x].type = 'door';
            for (const delta of [-1, 1]) {
                const ax = x + (h ? 0 : delta), ay = y + (h ? delta : 0);
                if (inside(ax, ay)) access.push({ id: door.id, x: ax, y: ay });
            }
        }
    }

    // 4. Build initial walkableMask matching pixel-office.ts blockRaisedWallFaces.
    const isWallTile = (x: number, y: number) => {
        const t = tiles[y]?.[x]?.type;
        return t === 'wall_h' || t === 'wall_v' || t === 'wall_corner';
    };
    const walkableMask: boolean[][] = tiles.map(row =>
        row.map(tile => !isBlockingTile(tile.type)),
    );
    for (let y = 1; y < rows - 1; y++) {
        for (let x = 0; x < cols; x++) {
            const t = tiles[y][x].type;
            if ((t === 'wall_h' || (y >= 2 && (t === 'window' || t === 'shoji'))) && !isWallTile(x, y + 1)) {
                walkableMask[y - 1][x] = false;
            }
        }
    }

    // 5. Apply floor zones in painter's order.
    const surfaceGrid: (FloorSurface | null)[][] = Array.from({ length: rows }, () =>
        Array<FloorSurface | null>(cols).fill(null),
    );
    const zoneOwner: string[][] = Array.from({ length: rows }, () => Array<string>(cols).fill(''));
    const clippedZones: BlueprintZone[] = [];
    const zoneMinX = env === 'open' ? 0 : env === 'rooftop' ? 2 : 1;
    const zoneMinY = env === 'open' ? 0 : env === 'rooftop' ? 4 : 2;
    const zoneMaxX = env === 'open' ? cols : env === 'rooftop' ? cols - 2 : cols - 1;
    const zoneMaxY = env === 'open' ? rows : rows - 1;
    for (const z of zones) {
        if (z.x + z.width > zoneMaxX || z.y + z.height > zoneMaxY) {
            pushIssue('Zone ' + z.id + ' extends past usable area (' + (z.x + z.width) + ',' + (z.y + z.height) + ')');
        }
        const x0 = Math.max(zoneMinX, z.x);
        const y0 = Math.max(zoneMinY, z.y);
        const x1 = Math.min(zoneMaxX, z.x + z.width);
        const y1 = Math.min(zoneMaxY, z.y + z.height);
        if (x1 <= x0 || y1 <= y0) continue;
        clippedZones.push({ ...z, x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
        for (let yy = y0; yy < y1; yy++) {
            for (let xx = x0; xx < x1; xx++) {
                surfaceGrid[yy][xx] = z.surface;
                zoneOwner[yy][xx] = z.id;
            }
        }
    }

    const occupied: string[][] = walkableMask.map((row, y) => row.map((open, x) => {
        const surf = surfaceGrid[y][x];
        if (surf && BLOCKING_SURFACES.has(surf) && tiles[y][x].type === 'floor') {
            walkableMask[y][x] = false;
            return zoneOwner[y][x] || surf;
        }
        if (!open) return 'wall or clearance';
        if (tiles[y][x].type === 'door') return 'door';
        return '';
    }));

    const touchesTropicalSurface = (x: number, y: number, w: number, h: number) => {
        for (let j = y - 1; j <= y + h; j++) {
            for (let i = x - 1; i <= x + w; i++) {
                const surf = surfaceGrid[j]?.[i];
                if (surf && OUTDOOR_TROPICAL_SURFACES.has(surf)) return true;
            }
        }
        return false;
    };

    const props: Record<string, unknown>[] = [];
    const agentSlots: { id: string; deskX: number; deskY: number; standX: number; standY: number }[] = [];
    const restZones: Record<string, unknown>[] = [];
    const teamWorkZones: Record<string, unknown>[] = [];

    const focusTables = elements
        .filter(el => ['meeting_table', 'coffee_table', 'dining_table', 'counter'].includes(el.kind))
        .map(el => {
            const [tw, th] = resolveFootprint(el);
            return { x: el.x, y: el.y, w: tw, h: th, cx: el.x + tw / 2, cy: el.y + th / 2 };
        });

    const smartChairFacing = (cx: number, cy: number): 'up' | 'down' | 'left' | 'right' => {
        let bestDist = Infinity;
        let bestDir: 'up' | 'down' | 'left' | 'right' = 'down';
        for (const t of focusTables) {
            const nx = Math.max(t.x, Math.min(cx, t.x + t.w));
            const ny = Math.max(t.y, Math.min(cy, t.y + t.h));
            const edgeDist = Math.abs(cx - nx) + Math.abs(cy - ny);
            if (edgeDist > 3.5 || edgeDist >= bestDist) continue;
            bestDist = edgeDist;
            const dx = nx === cx && ny === cy ? t.cx - cx : nx - cx;
            const dy = nx === cx && ny === cy ? t.cy - cy : ny - cy;
            bestDir = Math.abs(dx) > Math.abs(dy) ? (dx >= 0 ? 'right' : 'left') : (dy >= 0 ? 'down' : 'up');
        }
        return bestDir;
    };

    const findNearestFree = (ox: number, oy: number, w: number, h: number): [number, number] | null => {
        const fits = (tx: number, ty: number) => {
            for (let j = ty; j < ty + h; j++) {
                for (let i = tx; i < tx + w; i++) {
                    if (!inside(i, j) || occupied[j]?.[i]) return false;
                }
            }
            return true;
        };
        for (let r = 1; r <= 6; r++) {
            for (let dy = -r; dy <= r; dy++) {
                for (let dx = -r; dx <= r; dx++) {
                    if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
                    const tx = ox + dx, ty = oy + dy;
                    if (fits(tx, ty)) return [tx, ty];
                }
            }
        }
        return null;
    };

    // 6. Place furniture & props, reporting collisions softly.
    for (const o of elements) {
        if (o.kind === 'door' || o.kind === 'window' || o.kind === 'shoji'
            || o.kind.startsWith('wall_') || o.kind.startsWith('parapet_') || o.kind.startsWith('railing_')) continue;
        const spec = PROP_SPECS[o.kind];
        if (!spec) continue;
        const { x, y, id, kind } = o;
        const [width, height] = resolveFootprint(o);
        const dir = o.facing ?? (['meeting_chair', 'lounge_chair', 'bar_stool'].includes(kind) || (kind === 'custom_prop' && (o.role === 'rest' || o.role === 'team'))
            ? smartChairFacing(x + width / 2, y + height / 2)
            : 'down');
        const facing = dir === 'up' ? 'back' : dir === 'down' ? 'front' : dir;
        const vertical = dir === 'left' || dir === 'right';

        let itemBlocked = false;
        for (let j = y; j < y + height; j++) {
            for (let i = x; i < x + width; i++) {
                if (!inside(i, j)) {
                    const hint = findNearestFree(x, y, width, height);
                    pushIssue(id + ' exceeds interior at ' + i + ',' + j + (hint ? ' (try ' + hint[0] + ',' + hint[1] + ')' : ''));
                    itemBlocked = true;
                    break;
                }
                if (occupied[j][i]) {
                    const hint = findNearestFree(x, y, width, height);
                    pushIssue(id + ' overlaps ' + occupied[j][i] + ' at ' + i + ',' + j + (hint ? ' (try ' + hint[0] + ',' + hint[1] + ')' : ''));
                    itemBlocked = true;
                    break;
                }
            }
            if (itemBlocked) break;
        }
        if (itemBlocked) continue;

        for (let j = y; j < y + height; j++) {
            for (let i = x; i < x + width; i++) {
                occupied[j][i] = id;
                if (kind !== 'desk' || j < y + 2) walkableMask[j][i] = false;
            }
        }

        if (kind === 'desk') {
            props.push(
                {
                    x,
                    y,
                    type: 'desk',
                    role: 'work',
                    width,
                    height: 2,
                    facing: 'front',
                    variant: o.variant ?? (agentSlots.length % 4),
                    ...(o.color ? { color: o.color } : {}),
                    ...(o.shapes?.length ? { shapes: o.shapes } : {}),
                },
                { x: x + 1, y: y + 2, type: 'chair', role: 'work', width: 2, height: 2, facing: 'front' },
            );
            agentSlots.push({ id, deskX: x + 1, deskY: y + 2, standX: x + 1, standY: y + 4 });
            access.push({ id, x: x + 1, y: y + 2 }, { id, x: x + 1, y: y + 4 });
            continue;
        }

        const propRole = kind === 'custom_prop'
            ? (o.role === 'rest' ? 'lounge' : o.role === 'team' ? 'meeting' : 'decor')
            : spec.role;
        const prop: Record<string, unknown> = {
            x,
            y,
            type: spec.propType,
            width,
            height,
            role: propRole,
            facing,
            ...(o.color ? { color: o.color } : {}),
            ...(o.shapes?.length ? { shapes: o.shapes } : {}),
        };
        if (o.variant !== undefined) {
            prop.variant = o.variant;
        } else if (kind === 'tree' && touchesTropicalSurface(x, y, width, height)) {
            prop.variant = 1;
        } else if (kind === 'sofa' && !vertical && dir === 'up') {
            prop.variant = 2;
        } else if (kind === 'umbrella' || kind === 'sun_lounger' || kind === 'bar_stool') {
            prop.variant = (x + y) % 2;
        }
        props.push(prop);

        if (['counter', 'fridge', 'vending_machine'].includes(kind)) {
            const candidates: [number, number][] = [];
            for (let dx = 0; dx < width; dx++) {
                candidates.push([x + dx, dir === 'up' ? y - 1 : y + height]);
                candidates.push([x + dx, dir === 'up' ? y + height : y - 1]);
            }
            for (let dy = 0; dy < height; dy++) {
                candidates.push([x - 1, y + dy], [x + width, y + dy]);
            }
            accessAny.push({ id, candidates });
        } else if (kind === 'coffee_machine') {
            const candidates: [number, number][] = [
                [x, y - 1], [x + 1, y - 1], [x, y + 1], [x + 1, y + 1], [x - 1, y], [x + 2, y],
            ];
            accessAny.push({ id, candidates });
        } else if (kind === 'meeting_chair') {
            teamWorkZones.push({ id, x, y, facing: dir, animType: 'sit' });
            accessAny.push({ id, candidates: [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] });
        } else if (kind === 'sofa') {
            const len = vertical ? height : width;
            const offsets = len >= 6 ? [1, Math.floor(len / 2), len - 2] : [1, Math.max(1, len - 2)];
            const uniqueOffsets = [...new Set(offsets)];
            for (const offset of uniqueOffsets) {
                const sx = x + (vertical ? Number(dir === 'right') : offset);
                const sy = y + (vertical ? offset : Number(dir === 'down'));
                restZones.push({ id: id + '-' + offset, x: sx, y: sy, capacity: 1, type: 'sofa', animType: 'sit', facing: dir });
                accessAny.push({
                    id,
                    candidates: [
                        [sx + Number(dir === 'right') - Number(dir === 'left'), sy + Number(dir === 'down') - Number(dir === 'up')],
                        [sx + 1, sy], [sx - 1, sy], [sx, sy + 1], [sx, sy - 1],
                    ],
                });
            }
        } else if (kind === 'lounge_chair') {
            const sx = x + (dir === 'right' ? 1 : 0);
            const sy = y + (dir === 'down' ? 1 : 0);
            restZones.push({ id, x: sx, y: sy, capacity: 1, type: 'sofa', animType: 'sit', facing: dir });
            accessAny.push({ id, candidates: [[x - 1, y], [x + 2, y], [x, y - 1], [x + 1, y - 1], [x, y + 2], [x + 1, y + 2]] });
        } else if (kind === 'bed' || kind === 'sun_lounger') {
            const sx = x + (vertical ? 1 : 0);
            const sy = y + (vertical ? 0 : 1);
            restZones.push({ id, x: sx, y: sy, capacity: 1, type: 'bed', animType: 'sleeping', facing: dir });
            const candidates: [number, number][] = [];
            for (let i = 0; i < width; i++) {
                candidates.push([x + i, y - 1], [x + i, y + height]);
            }
            for (let j = 0; j < height; j++) {
                candidates.push([x - 1, y + j], [x + width, y + j]);
            }
            accessAny.push({ id, candidates });
        } else if (kind === 'bar_stool') {
            restZones.push({ id, x, y, capacity: 1, type: 'sofa', animType: 'sit', facing: dir });
            accessAny.push({ id, candidates: [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] });
        } else if (kind === 'bench') {
            const offsets = width >= 4 ? [1, width - 2] : [Math.floor(width / 2)];
            for (const ox of new Set(offsets)) {
                restZones.push({ id: id + '-' + ox, x: x + ox, y, capacity: 1, type: 'sofa', animType: 'sit', facing: dir });
            }
            const candidates: [number, number][] = [];
            for (let i = 0; i < width; i++) candidates.push([x + i, y - 1], [x + i, y + height]);
            for (let j = 0; j < height; j++) candidates.push([x - 1, y + j], [x + width, y + j]);
            accessAny.push({ id, candidates });
        } else if (kind === 'custom_prop' && (o.role === 'rest' || o.role === 'team')) {
            const sx = x + Math.floor(width / 2);
            const sy = y + Math.floor(height / 2);
            if (o.role === 'team') {
                teamWorkZones.push({ id, x: sx, y: sy, facing: dir, animType: 'sit' });
            } else {
                restZones.push({ id, x: sx, y: sy, capacity: 1, type: 'sofa', animType: 'sit', facing: dir });
            }
            const candidates: [number, number][] = [];
            for (let i = 0; i < width; i++) candidates.push([x + i, y - 1], [x + i, y + height]);
            for (let j = 0; j < height; j++) candidates.push([x - 1, y + j], [x + width, y + j]);
            accessAny.push({ id, candidates });
        }
    }

    if (agentSlots.length > 100) pushIssue('Maximum 100 desks allowed (currently ' + agentSlots.length + ').');
    if (!agentSlots.length) pushIssue('Add at least one desk.');

    // 7. BFS reachability using exact residentWalkMask semantics.
    const navMask = walkableMask.map(row => row.slice());
    for (const slot of agentSlots) {
        const t = tiles[slot.deskY]?.[slot.deskX]?.type;
        if (t && !t.startsWith('wall_') && t !== 'window') navMask[slot.deskY][slot.deskX] = true;
    }
    for (const rz of restZones) {
        const rx = Number(rz.x), ry = Number(rz.y);
        if (navMask[ry]?.[rx] !== undefined) navMask[ry][rx] = false;
    }
    for (const tz of teamWorkZones) {
        const tx = Number(tz.x), ty = Number(tz.y);
        if (navMask[ty]?.[tx] !== undefined) navMask[ty][tx] = false;
    }

    const visited = new Set<number>();
    const queue: [number, number][] = [[ex, ey]];
    for (let i = 0; i < queue.length; i++) {
        const [qx, qy] = queue[i];
        const key = qy * cols + qx;
        if (!navMask[qy]?.[qx] || visited.has(key)) continue;
        visited.add(key);
        queue.push([qx - 1, qy], [qx + 1, qy], [qx, qy - 1], [qx, qy + 1]);
    }
    const reachable = (rx: number, ry: number) => !!navMask[ry]?.[rx] && visited.has(qyKey(rx, ry, cols));

    for (const req of access) {
        if (!reachable(req.x, req.y)) pushIssue(req.id + ' is unreachable at ' + req.x + ',' + req.y);
    }
    for (const req of accessAny) {
        if (!req.candidates.some(([cx, cy]) => reachable(cx, cy))) {
            pushIssue(req.id + ' has no reachable adjacent floor tile.');
        }
    }

    const scene: CompiledBlueprint['scene'] = {
        cols,
        rows,
        tiles,
        props,
        walkableMask,
        agentSlots,
        restZones,
        teamWorkZones,
        ...(clippedZones.length ? { zones: clippedZones } : {}),
        ...(env !== 'indoor' ? { environment: env } : {}),
        entrance: { x: ex, y: ey },
        designVersion: 'warm-office-v1',
        bgColor: '#292c3b',
        floorColor: '#657f8c',
        wallColor: '#f5e3c1',
    };

    const asciiMap = formatBlueprintAscii(b, scene, occupied, navMask);
    return {
        issues,
        asciiMap,
        summary: {
            cols,
            rows,
            desks: agentSlots.length,
            restSpots: restZones.length,
            teamSpots: teamWorkZones.length,
            zones: clippedZones.length,
            elements: elements.length,
            reachableTiles: visited.size,
        },
        scene,
    };
}

function formatBlueprintAscii(
    b: Blueprint,
    scene: CompiledBlueprint['scene'],
    occupied: string[][],
    navMask: boolean[][],
): string {
    const { cols, rows, entranceX: ex, entranceY: ey } = b;
    const grid: string[][] = Array.from({ length: rows }, (_, y) =>
        Array.from({ length: cols }, (_cell, x) => {
            const t = scene.tiles[y][x].type;
            if (t === 'empty') return ' ';
            if (t === 'door') return '+';
            if (t === 'window' || t === 'shoji' || t.startsWith('parapet_') || t.startsWith('railing_')) return '=';
            if (t.startsWith('wall_')) return '#';
            const occ = occupied[y][x];
            if (occ === 'wall or clearance') return ',';
            if (!navMask[y][x] && occ) return '~';
            return '.';
        }),
    );

    // Stamp water/pool zones in painter's order so bridges over water show as walkable '.'.
    for (const z of scene.zones ?? []) {
        const isLiquid = z.surface === 'pool' || z.surface === 'water';
        for (let y = z.y; y < z.y + z.height; y++) {
            for (let x = z.x; x < z.x + z.width; x++) {
                const cur = grid[y]?.[x];
                if (isLiquid && cur === '.') grid[y][x] = '~';
                else if (!isLiquid && cur === '~') grid[y][x] = '.';
            }
        }
    }

    // Stamp elements by category so the LLM sees exact furniture footprints.
    for (const el of b.elements) {
        if (el.kind.startsWith('wall_') || el.kind.startsWith('parapet_') || el.kind.startsWith('railing_')
            || el.kind === 'door' || el.kind === 'window' || el.kind === 'shoji') continue;
        const [w, h] = resolveFootprint(el);
        const ch = el.kind === 'desk' ? 'D'
            : el.kind === 'meeting_table' ? 'M'
            : el.kind === 'meeting_chair' ? 't'
            : ['sofa', 'lounge_chair', 'bed', 'sun_lounger', 'bar_stool'].includes(el.kind) ? 'S'
            : ['counter', 'coffee_machine', 'fridge', 'vending_machine', 'dining_table'].includes(el.kind) ? 'K'
            : ['plant', 'tree', 'bush'].includes(el.kind) ? 'P'
            : 'o';
        for (let j = el.y; j < el.y + h; j++) {
            for (let i = el.x; i < el.x + w; i++) {
                if (grid[j]?.[i] === undefined) continue;
                if (el.kind === 'desk' && j >= el.y + 2) {
                    grid[j][i] = j < el.y + 4 ? 'C' : '.';
                } else {
                    grid[j][i] = ch;
                }
            }
        }
    }
    if (grid[ey]?.[ex]) grid[ey][ex] = 'E';

    const tens = '   ' + Array.from({ length: cols }, (_, x) => (x % 10 === 0 || x === cols - 1) ? String(Math.floor(x / 10)) : ' ').join('');
    const ones = '   ' + Array.from({ length: cols }, (_, x) => String(x % 10)).join('');
    const lines = [tens, ones];
    for (let y = 0; y < rows; y++) {
        lines.push(String(y).padStart(2, '0') + ' ' + grid[y].join(''));
    }
    lines.push('Legend: # wall  + door  = window  E entrance  ~ pool/water  , wall-clearance  D/C desk/chair  M/t meeting  S rest  K kitchen  P plant/tree  o other  . floor');
    return lines.join('\n');
}

// --- Preset-to-Blueprint Converter ---

export interface PresetConvertOptions {
    plan?: string;
    seats?: number;
    mirror?: boolean;
    openPlan?: boolean;
    terrace?: boolean;
    expandEast?: number;
    expandSouth?: number;
    expandWest?: number;
    expandNorth?: number;
}

const flipDir = (dir?: BlueprintItem['facing']): BlueprintItem['facing'] | undefined =>
    dir === 'left' ? 'right' : dir === 'right' ? 'left' : dir;

function mirrorBlueprint(bp: Blueprint): Blueprint {
    const flip = (x: number, w = 1) => bp.cols - w - x;
    return {
        ...bp,
        entranceX: (bp.entranceX === 0 || bp.entranceX === bp.cols - 1)
            ? flip(bp.entranceX, 1)
            : flip(bp.entranceX, 2),
        zones: bp.zones?.map(z => ({ ...z, x: flip(z.x, z.width) })),
        elements: bp.elements.map(el => {
            if (el.kind === 'wall_h' || el.kind === 'window' || el.kind === 'shoji' || el.kind === 'parapet_h' || el.kind === 'railing_h') {
                return { ...el, x: flip(el.x, el.length ?? 1) };
            }
            if (el.kind === 'wall_v' || el.kind === 'parapet_v' || el.kind === 'railing_v') {
                return { ...el, x: flip(el.x, 1) };
            }
            if (el.kind === 'door') {
                // Horizontal door flips with its length; vertical door stays 1 tile wide.
                const isH = el.length && el.length > 1 && bp.elements.some(w =>
                    (w.kind === 'wall_h' || w.kind === 'window' || w.kind === 'shoji' || w.kind === 'parapet_h' || w.kind === 'railing_h')
                    && el.y === w.y && el.x >= w.x && el.x < w.x + (w.length ?? 1));
                return { ...el, x: flip(el.x, isH ? el.length : 1) };
            }
            const [w] = resolveFootprint(el);
            return { ...el, x: flip(el.x, w), facing: flipDir(el.facing) };
        }),
    };
}

function expandBlueprint(bp: Blueprint, opts: PresetConvertOptions): Blueprint {
    const west = Math.max(0, Math.min(32, Math.floor(opts.expandWest ?? 0)));
    const north = Math.max(0, Math.min(32, Math.floor(opts.expandNorth ?? 0)));
    const east = Math.max(0, Math.min(32, Math.floor(opts.expandEast ?? 0)));
    const south = Math.max(0, Math.min(32, Math.floor(opts.expandSouth ?? 0)));
    const cols = Math.min(MAX_DIM, bp.cols + west + east);
    const rows = Math.min(MAX_DIM, bp.rows + north + south);
    if (cols === bp.cols && rows === bp.rows) return bp;

    const shiftX = Math.min(west, cols - bp.cols);
    const shiftY = Math.min(north, rows - bp.rows);
    const newZones: BlueprintZone[] = (bp.zones ?? []).map(z => Object.assign({}, z, { x: z.x + shiftX, y: z.y + shiftY }));
    const newElements: BlueprintItem[] = bp.elements.map(el => Object.assign({}, el, { x: el.x + shiftX, y: el.y + shiftY }));

    const isClearTile = (tx: number, ty: number) => {
        for (const el of newElements) {
            if (el.kind === 'wall_h' || el.kind === 'window') {
                const len = el.length ?? 1;
                if (ty === el.y && tx >= el.x && tx < el.x + len) return false;
                if (ty === el.y - 1 && tx >= el.x && tx < el.x + len) return false;
            } else if (el.kind === 'wall_v') {
                const len = el.length ?? 1;
                if (tx === el.x && ty >= el.y && ty < el.y + len) return false;
            } else if (el.kind !== 'door') {
                const [w, h] = resolveFootprint(el);
                if (tx >= el.x && tx < el.x + w && ty >= el.y && ty < el.y + h) return false;
            }
        }
        return true;
    };

    const pickVerticalDoorY = (adjX: number, minY: number, maxY: number, len: number) => {
        const mid = Math.floor((minY + maxY) / 2);
        const candidates: number[] = [];
        for (let y = minY; y <= maxY - len; y++) {
            let ok = true;
            for (let i = 0; i < len; i++) {
                if (!isClearTile(adjX, y + i)) { ok = false; break; }
            }
            if (ok) candidates.push(y);
        }
        if (!candidates.length) return Math.max(minY, Math.min(maxY - len, mid));
        return candidates.reduce((best, pos) => Math.abs(pos - mid) < Math.abs(best - mid) ? pos : best);
    };

    const pickHorizontalDoorX = (adjY: number, minX: number, maxX: number, len: number) => {
        const mid = Math.floor((minX + maxX) / 2);
        const candidates: number[] = [];
        for (let x = minX; x <= maxX - len; x++) {
            let ok = true;
            for (let i = 0; i < len; i++) {
                if (!isClearTile(x + i, adjY) || !isClearTile(x + i, adjY + 2)) { ok = false; break; }
            }
            if (ok) candidates.push(x);
        }
        if (!candidates.length) return Math.max(minX, Math.min(maxX - len, mid));
        return candidates.reduce((best, pos) => Math.abs(pos - mid) < Math.abs(best - mid) ? pos : best);
    };

    // When expanding outward, replace the old outer boundary along the expanded edge
    // with an interior wall + wide doorway so the original layout opens cleanly into the new wing.
    if (east > 0 && cols > bp.cols + shiftX) {
        const wallX = shiftX + bp.cols - 1;
        const doorY = pickVerticalDoorY(wallX - 1, shiftY + 3, shiftY + bp.rows - 2, 3);
        newElements.push(
            { id: 'wall-east-orig', kind: 'wall_v', x: wallX, y: shiftY + 2, length: bp.rows - 3 },
            { id: 'door-east-wing', kind: 'door', x: wallX, y: doorY, length: 3 },
        );
    }
    if (west > 0 && shiftX > 0) {
        const wallX = shiftX;
        const doorY = pickVerticalDoorY(wallX + 1, shiftY + 3, shiftY + bp.rows - 2, 3);
        newElements.push(
            { id: 'wall-west-orig', kind: 'wall_v', x: wallX, y: shiftY + 2, length: bp.rows - 3 },
            { id: 'door-west-wing', kind: 'door', x: wallX, y: doorY, length: 3 },
        );
    }
    if (south > 0 && rows > bp.rows + shiftY) {
        const wallY = rows > bp.rows + shiftY + 1 ? shiftY + bp.rows : shiftY + bp.rows - 1;
        if (bp.entranceY === bp.rows - 1) {
            newElements.push(
                { id: 'wall-south-orig', kind: 'wall_h', x: shiftX + 1, y: wallY, length: bp.cols - 2 },
                { id: 'door-south-wing', kind: 'door', x: shiftX + bp.entranceX, y: wallY, length: 2 },
            );
        } else {
            const doorX = pickHorizontalDoorX(wallY - 1, shiftX + 2, shiftX + bp.cols - 2, 2);
            newElements.push(
                { id: 'wall-south-orig', kind: 'wall_h', x: shiftX + 1, y: wallY, length: bp.cols - 2 },
                { id: 'door-south-wing', kind: 'door', x: doorX, y: wallY, length: 2 },
            );
        }
    }
    if (north > 0 && shiftY > 0) {
        const wallY = shiftY + 1;
        const doorX = pickHorizontalDoorX(wallY + 1, shiftX + 2, shiftX + bp.cols - 2, 2);
        newElements.push(
            { id: 'wall-north-orig', kind: 'wall_h', x: shiftX + 1, y: wallY, length: bp.cols - 2 },
            { id: 'door-north-wing', kind: 'door', x: doorX, y: wallY, length: 2 },
        );
    }

    const entranceX = bp.entranceX === 0 && shiftX > 0 ? 0
        : bp.entranceX === bp.cols - 1 && east > 0 ? cols - 1
        : bp.entranceX + shiftX;
    const entranceY = bp.entranceY === 0 && shiftY > 0 ? 0
        : bp.entranceY === bp.rows - 1 && south > 0 ? rows - 1
        : bp.entranceY + shiftY;

    return {
        cols,
        rows,
        entranceX,
        entranceY,
        ...(newZones.length ? { zones: newZones } : {}),
        elements: newElements,
    };
}

export function presetToBlueprint(options: PresetConvertOptions): Blueprint {
    const count = Math.max(1, Math.min(10, Number.isFinite(options.seats) ? Math.floor(options.seats!) : 6));
    const useAtrium = options.plan === 'atrium' && count >= 3;
    const useResort = options.plan === 'resort';
    const useRooftop = options.plan === 'rooftop';
    const useZen = options.plan === 'zen';
    const useLoft = options.plan === 'loft';
    const open = !!options.openPlan;
    const elements: BlueprintItem[] = [];
    const zones: BlueprintZone[] = [];

    let cols: number;
    let rows: number;
    let entranceX: number;
    let entranceY: number;
    let environment: BlueprintEnvironment = 'indoor';

    if (useResort) {
        cols = 52;
        const deskRows = Math.ceil(count / 3);
        const workBottom = 4 + deskRows * 6;
        const meetTop = workBottom + 2;
        rows = meetTop + 13;
        const pondTop = rows - 7;
        const poolY = 6;
        const poolH = Math.min(14, Math.max(9, pondTop - 13));
        const hasCabana = pondTop - (poolY + poolH) >= 7;
        const doorPatioY = Math.min(rows - 6, 9);
        entranceX = 16;
        entranceY = rows - 1;

        zones.push(
            { id: 'resort-oak', surface: 'oak', x: 1, y: 2, width: 29, height: workBottom - 2 },
            { id: 'resort-meet', surface: 'carpet', x: 1, y: meetTop + 1, width: 14, height: rows - meetTop - 2 },
            { id: 'resort-cafe', surface: 'tile', x: 16, y: meetTop, width: 14, height: 6 },
            { id: 'resort-rug', surface: 'rug', x: 17, y: meetTop + 7, width: 12, height: 5, color: '#3b6b73' },
            { id: 'resort-patio', surface: 'stone', x: 31, y: 2, width: 20, height: rows - 3 },
            { id: 'resort-grass-n', surface: 'grass', x: 31, y: 2, width: 20, height: 3 },
            { id: 'resort-grass-s', surface: 'grass', x: 31, y: pondTop - 1, width: 20, height: rows - pondTop },
            { id: 'resort-deck', surface: 'deck', x: 32, y: 5, width: 18, height: pondTop - 6 },
            { id: 'resort-pool', surface: 'pool', x: 36, y: poolY, width: 10, height: poolH },
            { id: 'resort-pond', surface: 'water', x: 36, y: pondTop, width: 10, height: 5 },
            { id: 'resort-bridge', surface: 'deck', x: 40, y: pondTop, width: 2, height: 5 },
        );

        elements.push(
            { id: 'wall-patio', kind: 'wall_v', x: 30, y: 2, length: rows - 3 },
            { id: 'door-patio', kind: 'door', x: 30, y: doorPatioY, length: 3 },
            { id: 'wall-meet-e', kind: 'wall_v', x: 15, y: meetTop, length: rows - meetTop - 1 },
        );
        if (!open) {
            elements.push(
                { id: 'win-meet', kind: 'window', x: 1, y: meetTop, length: 14 },
                { id: 'door-meet', kind: 'door', x: 7, y: meetTop, length: 2 },
            );
        }

        const deskVariants = [5, 4, 0, 4, 5, 6, 0, 4, 5, 6];
        for (let i = 0; i < count; i++) {
            const col = i % 3;
            const row = Math.floor(i / 3);
            elements.push({ id: 'desk-' + (i + 1), kind: 'desk', x: 2 + col * 8, y: 3 + row * 6, facing: 'up', variant: deskVariants[i % deskVariants.length] });
        }
        elements.push(
            { id: 'recep-1', kind: 'reception_desk', x: 25, y: 3, width: 4, height: 2 },
            { id: 'plant-ne', kind: 'plant', x: 29, y: 3 },
            { id: 'studio-shelf-1', kind: 'bookshelf', x: 27, y: 6, width: 2, height: 3 },
            { id: 'studio-lamp', kind: 'lamp', x: 26, y: 6 },
        );
        if (deskRows >= 2) {
            elements.push(
                { id: 'plant-ne-2', kind: 'plant', x: 29, y: 13 },
                { id: 'studio-shelf-2', kind: 'bookshelf', x: 27, y: 10, width: 2, height: 3 },
            );
        }

        elements.push(
            { id: 'meet-board', kind: 'whiteboard', x: 1, y: meetTop + 1, width: 4, height: 2 },
            { id: 'meet-monitor', kind: 'monitor', x: 11, y: meetTop + 1, width: 3, height: 2 },
            { id: 'meet-table', kind: 'meeting_table', x: 5, y: meetTop + 5, width: 6, height: 3 },
            { id: 'meet-c1', kind: 'meeting_chair', x: 6, y: meetTop + 4, facing: 'down' },
            { id: 'meet-c2', kind: 'meeting_chair', x: 9, y: meetTop + 4, facing: 'down' },
            { id: 'meet-c3', kind: 'meeting_chair', x: 6, y: meetTop + 8, facing: 'up' },
            { id: 'meet-c4', kind: 'meeting_chair', x: 9, y: meetTop + 8, facing: 'up' },
            { id: 'meet-c5', kind: 'meeting_chair', x: 4, y: meetTop + 6, facing: 'right' },
            { id: 'meet-c6', kind: 'meeting_chair', x: 11, y: meetTop + 6, facing: 'left' },
            { id: 'meet-plant', kind: 'plant', x: 1, y: rows - 3 },
            { id: 'meet-lamp', kind: 'lamp', x: 14, y: rows - 3 },
            { id: 'cafe-counter', kind: 'counter', x: 17, y: meetTop + 1, width: 5, height: 2, facing: 'up' },
            { id: 'cafe-coffee', kind: 'coffee_machine', x: 23, y: meetTop + 1, facing: 'up' },
            { id: 'cafe-fridge', kind: 'fridge', x: 25, y: meetTop + 1, facing: 'up' },
            { id: 'cafe-vending', kind: 'vending_machine', x: 27, y: meetTop + 1, facing: 'up' },
            { id: 'cafe-table', kind: 'dining_table', x: 19, y: meetTop + 4, width: 2, height: 2 },
            { id: 'cafe-stool-w', kind: 'bar_stool', x: 18, y: meetTop + 4, facing: 'right', variant: 0 },
            { id: 'cafe-stool-e', kind: 'bar_stool', x: 21, y: meetTop + 4, facing: 'left', variant: 1 },
            { id: 'lounge-sofa', kind: 'sofa', x: 18, y: meetTop + 7, width: 4, facing: 'down' },
            { id: 'lounge-table', kind: 'coffee_table', x: 19, y: meetTop + 10, width: 2, height: 2 },
            { id: 'lounge-chair', kind: 'lounge_chair', x: 22, y: meetTop + 10, facing: 'left', color: '#c86b52' },
            { id: 'lounge-game', kind: 'game_table', x: 25, y: meetTop + 8, width: 3, height: 2 },
            { id: 'lounge-lamp', kind: 'lamp', x: 17, y: meetTop + 7 },
            { id: 'lounge-plant', kind: 'plant', x: 28, y: meetTop + 11 },
            // Outdoor north fountain garden
            { id: 'fountain-n', kind: 'fountain', x: 39, y: 2, width: 3, height: 3 },
            { id: 'palm-nw', kind: 'tree', x: 33, y: 2, variant: 1 },
            { id: 'palm-ne', kind: 'tree', x: 46, y: 2, variant: 1 },
            { id: 'bush-nw', kind: 'bush', x: 36, y: 3, width: 2, height: 1 },
            { id: 'bush-ne', kind: 'bush', x: 43, y: 3, width: 2, height: 1 },
            { id: 'lamp-nw', kind: 'lamp', x: 32, y: 4 },
            { id: 'lamp-ne', kind: 'lamp', x: 49, y: 4 },
            // South koi pond garden & bistro
            { id: 'patio-table', kind: 'dining_table', x: 32, y: pondTop + 1, width: 2, height: 2 },
            { id: 'patio-stool', kind: 'bar_stool', x: 34, y: pondTop + 1, facing: 'left', variant: 0 },
            { id: 'lamp-sw', kind: 'lamp', x: 32, y: pondTop + 3 },
            { id: 'bush-se', kind: 'bush', x: 47, y: pondTop, width: 2, height: 1 },
            { id: 'palm-se', kind: 'tree', x: 47, y: pondTop + 2, variant: 1 },
            { id: 'lamp-se', kind: 'lamp', x: 49, y: pondTop + 1 },
        );

        const loungerRows = [poolY, poolY + 6];
        const umbRows = poolH >= 11 ? [poolY + 3, poolY + 9] : [poolY + 3];
        for (let i = 0; i < loungerRows.length; i++) {
            const ly = loungerRows[i];
            if (ly + 1 >= poolY + poolH) continue;
            elements.push(
                { id: 'lounger-w-' + ly, kind: 'sun_lounger', x: 32, y: ly, facing: 'right', variant: i % 2 },
                { id: 'lounger-e-' + ly, kind: 'sun_lounger', x: 47, y: ly, facing: 'left', variant: (i + 1) % 2 },
            );
        }
        for (let i = 0; i < umbRows.length; i++) {
            const uy = umbRows[i];
            if (uy + 1 >= pondTop - 1) continue;
            elements.push(
                { id: 'umb-w-' + uy, kind: 'umbrella', x: 32, y: uy, variant: i % 2 },
                { id: 'umb-e-' + uy, kind: 'umbrella', x: 48, y: uy, variant: (i + 1) % 2 },
            );
        }
        if (hasCabana) {
            const cabY = poolY + poolH + 1;
            elements.push(
                { id: 'cabana-sofa', kind: 'sofa', x: 39, y: cabY, width: 4, facing: 'down', color: '#c86b52' },
                { id: 'cabana-table', kind: 'coffee_table', x: 40, y: cabY + 3, width: 2, height: 2 },
                { id: 'cabana-chair-w', kind: 'lounge_chair', x: 36, y: cabY + 1, facing: 'right' },
                { id: 'cabana-chair-e', kind: 'lounge_chair', x: 44, y: cabY + 1, facing: 'left' },
                { id: 'cabana-lamp-w', kind: 'lamp', x: 34, y: cabY + 1 },
                { id: 'cabana-lamp-e', kind: 'lamp', x: 47, y: cabY + 1 },
            );
            if (pondTop - cabY >= 10) {
                const barY = cabY + 6;
                elements.push(
                    { id: 'cabana-palm-w', kind: 'tree', x: 33, y: cabY + 4, variant: 1 },
                    { id: 'cabana-palm-e', kind: 'tree', x: 47, y: cabY + 4, variant: 1 },
                    { id: 'tiki-counter', kind: 'counter', x: 39, y: barY, width: 4, height: 2, facing: 'down', color: '#8b5e3c' },
                    { id: 'tiki-stool-1', kind: 'bar_stool', x: 39, y: barY + 2, facing: 'up', variant: 0 },
                    { id: 'tiki-stool-2', kind: 'bar_stool', x: 42, y: barY + 2, facing: 'up', variant: 1 },
                    { id: 'daybed-w', kind: 'bed', x: 33, y: barY + 1, facing: 'right', color: '#c86b52' },
                    { id: 'daybed-e', kind: 'bed', x: 46, y: barY + 1, facing: 'left', color: '#478d91' },
                    { id: 'tiki-lamp-w', kind: 'lamp', x: 37, y: barY },
                    { id: 'tiki-lamp-e', kind: 'lamp', x: 44, y: barY },
                );
            }
        }
    } else if (useRooftop) {
        environment = 'rooftop';
        cols = 42;
        const deskRows = Math.ceil(count / 3);
        const workTop = 14;
        rows = Math.max(29, workTop + deskRows * 6 + 3);
        entranceX = 20;
        entranceY = rows - 1;

        zones.push(
            { id: 'rt-deck-nw', surface: 'deck', x: 2, y: 4, width: 12, height: 9 },
            { id: 'rt-stone-c', surface: 'stone', x: 14, y: 4, width: 14, height: rows - 5 },
            { id: 'rt-gh-floor', surface: 'stone', x: 29, y: 4, width: 11, height: 7 },
            { id: 'rt-gh-deck', surface: 'deck', x: 29, y: 11, width: 11, height: 2 },
            { id: 'rt-work-oak', surface: 'oak', x: 2, y: workTop, width: 25, height: rows - workTop - 1 },
            { id: 'rt-lounge-grass', surface: 'grass', x: 28, y: workTop, width: 12, height: rows - workTop - 1 },
            { id: 'rt-cafe-deck', surface: 'deck', x: 28, y: workTop, width: 12, height: 4 },
        );

        elements.push(
            { id: 'rt-rail-n', kind: 'railing_h', x: 8, y: 3, length: 20 },
            { id: 'rt-para-l', kind: 'parapet_h', x: 2, y: 13, length: 15 },
            { id: 'rt-para-r', kind: 'parapet_h', x: 25, y: 13, length: 15 },
            { id: 'rt-gh-w', kind: 'wall_v', x: 28, y: 4, length: 7 },
            { id: 'rt-gh-s', kind: 'window', x: 29, y: 10, length: 11 },
            { id: 'rt-gh-door', kind: 'door', x: 32, y: 10, length: 2 },
            { id: 'rt-solar-1', kind: 'solar_panel', x: 15, y: 4, width: 3, height: 2 },
            { id: 'rt-solar-2', kind: 'solar_panel', x: 19, y: 4, width: 3, height: 2 },
            { id: 'rt-solar-3', kind: 'solar_panel', x: 23, y: 4, width: 3, height: 2 },
            { id: 'rt-tree-nw', kind: 'tree', x: 2, y: 4, variant: 0 },
            { id: 'rt-bench-1', kind: 'bench', x: 5, y: 5, width: 4, height: 1, facing: 'down' },
            { id: 'rt-lamp-nw', kind: 'lamp', x: 10, y: 5 },
            { id: 'rt-planter-1', kind: 'planter_box', x: 3, y: 8, width: 5, height: 2 },
            { id: 'rt-planter-2', kind: 'planter_box', x: 9, y: 8, width: 4, height: 2 },
            { id: 'rt-bench-2', kind: 'bench', x: 5, y: 11, width: 4, height: 1, facing: 'up' },
            { id: 'rt-planter-3', kind: 'planter_box', x: 15, y: 8, width: 4, height: 2 },
            { id: 'rt-fountain', kind: 'fountain', x: 22, y: 8, width: 3, height: 3 },
            { id: 'rt-plant-c', kind: 'plant', x: 15, y: 11 },
            { id: 'rt-lamp-c', kind: 'lamp', x: 26, y: 11 },
            { id: 'rt-gh-p1', kind: 'planter_box', x: 30, y: 5, width: 4, height: 2 },
            { id: 'rt-gh-p2', kind: 'planter_box', x: 35, y: 5, width: 4, height: 2 },
            { id: 'rt-gh-plant', kind: 'plant', x: 30, y: 8 },
            { id: 'rt-gh-bench', kind: 'bench', x: 32, y: 8, width: 4, height: 1, facing: 'up' },
            { id: 'rt-gh-lamp', kind: 'lamp', x: 38, y: 8 },
            { id: 'rt-counter', kind: 'counter', x: 29, y: workTop + 1, width: 4, height: 2, facing: 'up' },
            { id: 'rt-coffee', kind: 'coffee_machine', x: 34, y: workTop + 1, facing: 'up' },
            { id: 'rt-fridge', kind: 'fridge', x: 36, y: workTop + 1, facing: 'up' },
            { id: 'rt-cafe-plant', kind: 'plant', x: 38, y: workTop + 1 },
            { id: 'rt-sofa', kind: 'sofa', x: 29, y: workTop + 6, width: 4, facing: 'down', color: '#c86b52' },
            { id: 'rt-ctable', kind: 'coffee_table', x: 30, y: workTop + 9, width: 2, height: 2 },
            { id: 'rt-chair', kind: 'lounge_chair', x: 34, y: workTop + 8, facing: 'left', color: '#478d91' },
            { id: 'rt-lounge-lamp', kind: 'lamp', x: 34, y: workTop + 6 },
            { id: 'rt-tree-se', kind: 'tree', x: 37, y: workTop + 6, variant: 0 },
            { id: 'rt-planter-se', kind: 'planter_box', x: 29, y: rows - 4, width: 5, height: 2 },
            { id: 'rt-bush-se', kind: 'bush', x: 36, y: rows - 3, width: 2, height: 1 },
        );

        const variants = [5, 4, 6, 4, 5, 0, 6, 4, 5, 0];
        for (let i = 0; i < count; i++) {
            const col = i % 3;
            const row = Math.floor(i / 3);
            elements.push({ id: 'desk-' + (i + 1), kind: 'desk', x: 3 + col * 8, y: workTop + 1 + row * 6, facing: 'up', variant: variants[i % variants.length] });
        }
    } else if (useZen) {
        cols = 44;
        const deskRows = Math.ceil(count / 3);
        const workBottom = 4 + deskRows * 6;
        const tatamiTop = workBottom + 1;
        rows = tatamiTop + 12;
        const doorNorthY = Math.min(workBottom - 3, 6);
        const pondTop = 7;
        const pondH = Math.max(6, rows - 14);
        entranceX = 28;
        entranceY = rows - 1;

        zones.push(
            { id: 'zen-oak', surface: 'oak', x: 1, y: 2, width: 25, height: workBottom - 2 },
            { id: 'zen-tatami', surface: 'tatami', x: 1, y: tatamiTop + 1, width: 25, height: rows - tatamiTop - 2 },
            { id: 'zen-stone', surface: 'stone', x: 27, y: 2, width: 16, height: rows - 3 },
            { id: 'zen-grass-n', surface: 'grass', x: 27, y: 2, width: 16, height: 3 },
            { id: 'zen-grass-s', surface: 'grass', x: 27, y: rows - 5, width: 16, height: 4 },
            { id: 'zen-foyer', surface: 'marble', x: 27, y: rows - 4, width: 6, height: 3 },
            { id: 'zen-pond', surface: 'water', x: 30, y: pondTop, width: 10, height: pondH },
            { id: 'zen-bridge', surface: 'deck', x: 34, y: pondTop, width: 2, height: pondH },
        );

        elements.push(
            { id: 'zen-wall-garden', kind: 'wall_v', x: 26, y: 2, length: rows - 3 },
            { id: 'zen-door-n', kind: 'door', x: 26, y: doorNorthY, length: 3 },
            { id: 'zen-door-s', kind: 'door', x: 26, y: tatamiTop + 4, length: 2 },
            { id: 'zen-shoji', kind: 'shoji', x: 1, y: tatamiTop, length: 25 },
            { id: 'zen-shoji-door', kind: 'door', x: 11, y: tatamiTop, length: 3 },
            { id: 'zen-plant-ne', kind: 'plant', x: 25, y: 3 },
            {
                id: 'zen-kotatsu', kind: 'custom_prop', x: 8, y: tatamiTop + 4, width: 4, height: 3, role: 'team',
                shapes: [
                    { x: 2, y: 2, w: 60, h: 44, color: '#9c3d3d', border: true },
                    { x: 6, y: 6, w: 52, h: 36, color: '#b5524c' },
                    { x: 10, y: 8, w: 44, h: 30, color: '#c99b63', border: true },
                    { x: 14, y: 12, w: 36, h: 22, color: '#deb67e' },
                    { x: 24, y: 18, w: 8, h: 8, color: '#3b6b52', border: true },
                    { x: 36, y: 19, w: 6, h: 6, color: '#f0e6d2', border: true },
                ],
            },
            {
                id: 'zen-bonsai', kind: 'custom_prop', x: 2, y: tatamiTop + 2, width: 2, height: 2, role: 'decor',
                shapes: [
                    { x: 6, y: 20, w: 20, h: 9, color: '#5b4636', border: true },
                    { x: 13, y: 12, w: 5, h: 10, color: '#6b4c35', border: true },
                    { x: 4, y: 4, w: 14, h: 10, color: '#3c7a52', border: true },
                    { x: 14, y: 2, w: 14, h: 9, color: '#559668', border: true },
                ],
            },
            { id: 'zen-lamp-sw', kind: 'lamp', x: 2, y: rows - 3 },
            { id: 'zen-matcha-counter', kind: 'counter', x: 17, y: tatamiTop + 2, width: 3, height: 2, facing: 'up', color: '#8b6343' },
            { id: 'zen-matcha-brewer', kind: 'coffee_machine', x: 20, y: tatamiTop + 2, facing: 'up' },
            { id: 'zen-bookshelf', kind: 'bookshelf', x: 22, y: tatamiTop + 2, width: 2, height: 3 },
            { id: 'zen-plant-se', kind: 'plant', x: 24, y: rows - 3 },
            { id: 'zen-tree-nw', kind: 'tree', x: 28, y: 2, variant: 0 },
            { id: 'zen-tree-ne', kind: 'tree', x: 40, y: 2, variant: 0 },
            { id: 'zen-bench', kind: 'bench', x: 33, y: 3, width: 4, height: 1, facing: 'down' },
            { id: 'zen-bush-w', kind: 'bush', x: 31, y: 3, width: 2, height: 1 },
            { id: 'zen-bush-e', kind: 'bush', x: 37, y: 3, width: 2, height: 1 },
            {
                id: 'zen-lantern-w', kind: 'custom_prop', x: 28, y: 5, width: 1, height: 1, role: 'decor',
                shapes: [
                    { x: 3, y: 2, w: 10, h: 3, color: '#8f969e', border: true },
                    { x: 5, y: 5, w: 6, h: 5, color: '#f5d78c', border: true },
                    { x: 4, y: 10, w: 8, h: 5, color: '#7b828a', border: true },
                ],
            },
            {
                id: 'zen-lantern-e', kind: 'custom_prop', x: 41, y: 5, width: 1, height: 1, role: 'decor',
                shapes: [
                    { x: 3, y: 2, w: 10, h: 3, color: '#8f969e', border: true },
                    { x: 5, y: 5, w: 6, h: 5, color: '#f5d78c', border: true },
                    { x: 4, y: 10, w: 8, h: 5, color: '#7b828a', border: true },
                ],
            },
            { id: 'zen-fountain', kind: 'fountain', x: 35, y: rows - 5, width: 3, height: 3 },
            { id: 'zen-tree-se', kind: 'tree', x: 40, y: rows - 4, variant: 0 },
            {
                id: 'zen-lantern-s', kind: 'custom_prop', x: 33, y: rows - 3, width: 1, height: 1, role: 'decor',
                shapes: [
                    { x: 3, y: 2, w: 10, h: 3, color: '#8f969e', border: true },
                    { x: 5, y: 5, w: 6, h: 5, color: '#f5d78c', border: true },
                    { x: 4, y: 10, w: 8, h: 5, color: '#7b828a', border: true },
                ],
            },
        );

        for (let i = 0; i < count; i++) {
            const col = i % 3;
            const row = Math.floor(i / 3);
            elements.push({ id: 'desk-' + (i + 1), kind: 'desk', x: 2 + col * 8, y: 3 + row * 6, facing: 'up', variant: i % 2 === 0 ? 6 : 5, color: '#8c6239' });
        }
    } else if (useLoft) {
        cols = 44;
        const deskRows = Math.ceil(count / 3);
        const workBottom = 4 + deskRows * 6;
        const lowerTop = workBottom + 2;
        rows = lowerTop + 12;
        entranceX = 21;
        entranceY = rows - 1;

        zones.push(
            { id: 'loft-oak', surface: 'oak', x: 1, y: 2, width: 27, height: workBottom - 2 },
            { id: 'loft-cafe', surface: 'marble', x: 28, y: 2, width: 15, height: workBottom - 2 },
            { id: 'loft-meet', surface: 'carpet', x: 1, y: lowerTop + 1, width: 18, height: rows - lowerTop - 2 },
            { id: 'loft-lounge', surface: 'oak', x: 20, y: lowerTop, width: 23, height: rows - lowerTop - 1 },
            { id: 'loft-rug', surface: 'rug', x: 24, y: lowerTop + 2, width: 16, height: 8, color: '#6d4c66' },
        );

        elements.push({ id: 'loft-meet-wall', kind: 'wall_v', x: 19, y: lowerTop, length: rows - lowerTop - 1 });
        if (!open) {
            elements.push(
                { id: 'loft-meet-win', kind: 'window', x: 1, y: lowerTop, length: 18 },
                { id: 'loft-meet-door', kind: 'door', x: 9, y: lowerTop, length: 2 },
            );
        }

        const variants = [4, 5, 6, 5, 4, 6, 4, 5, 6, 4];
        const tints = ['#2e4a62', '#4a6b5d', '#7c4d3a'];
        for (let i = 0; i < count; i++) {
            const col = i % 3;
            const row = Math.floor(i / 3);
            elements.push({ id: 'desk-' + (i + 1), kind: 'desk', x: 2 + col * 8, y: 3 + row * 6, facing: 'up', variant: variants[i % variants.length], color: tints[col % tints.length] });
        }

        elements.push(
            { id: 'loft-cafe-plant', kind: 'plant', x: 29, y: 3 },
            { id: 'loft-counter', kind: 'counter', x: 30, y: 3, width: 6, height: 2, facing: 'up', color: '#6f4e37' },
            { id: 'loft-coffee', kind: 'coffee_machine', x: 37, y: 3, facing: 'up' },
            { id: 'loft-fridge', kind: 'fridge', x: 39, y: 3, facing: 'up' },
            { id: 'loft-vending', kind: 'vending_machine', x: 41, y: 3, facing: 'up' },
            { id: 'loft-stool-1', kind: 'bar_stool', x: 31, y: 5, facing: 'up', variant: 0 },
            { id: 'loft-stool-2', kind: 'bar_stool', x: 34, y: 5, facing: 'up', variant: 1 },
            { id: 'loft-bistro', kind: 'dining_table', x: 33, y: 8, width: 2, height: 2 },
            { id: 'loft-stool-3', kind: 'bar_stool', x: 32, y: 8, facing: 'right', variant: 0 },
            { id: 'loft-stool-4', kind: 'bar_stool', x: 35, y: 8, facing: 'left', variant: 1 },
            { id: 'loft-cafe-lamp', kind: 'lamp', x: 41, y: 7 },
            { id: 'loft-board', kind: 'whiteboard', x: 2, y: lowerTop + 1, width: 4, height: 2 },
            { id: 'loft-monitor', kind: 'monitor', x: 14, y: lowerTop + 1, width: 3, height: 2 },
            { id: 'loft-mtable', kind: 'meeting_table', x: 7, y: lowerTop + 5, width: 6, height: 3 },
            { id: 'loft-mc1', kind: 'meeting_chair', x: 8, y: lowerTop + 4, facing: 'down' },
            { id: 'loft-mc2', kind: 'meeting_chair', x: 11, y: lowerTop + 4, facing: 'down' },
            { id: 'loft-mc3', kind: 'meeting_chair', x: 8, y: lowerTop + 8, facing: 'up' },
            { id: 'loft-mc4', kind: 'meeting_chair', x: 11, y: lowerTop + 8, facing: 'up' },
            { id: 'loft-mc5', kind: 'meeting_chair', x: 6, y: lowerTop + 6, facing: 'right' },
            { id: 'loft-mc6', kind: 'meeting_chair', x: 13, y: lowerTop + 6, facing: 'left' },
            { id: 'loft-meet-plant', kind: 'plant', x: 1, y: rows - 3 },
            { id: 'loft-meet-lamp', kind: 'lamp', x: 18, y: rows - 3 },
            { id: 'loft-lounge-lamp', kind: 'lamp', x: 24, y: lowerTop + 3 },
            { id: 'loft-sofa', kind: 'sofa', x: 25, y: lowerTop + 3, width: 4, facing: 'down', color: '#c86b52' },
            { id: 'loft-ctable', kind: 'coffee_table', x: 26, y: lowerTop + 6, width: 2, height: 2 },
            { id: 'loft-lchair', kind: 'lounge_chair', x: 29, y: lowerTop + 6, facing: 'left', color: '#478d91' },
            { id: 'loft-game', kind: 'game_table', x: 34, y: lowerTop + 4, width: 3, height: 2 },
            { id: 'loft-shelf', kind: 'bookshelf', x: 39, y: lowerTop + 2, width: 2, height: 3 },
            { id: 'loft-lounge-plant', kind: 'plant', x: 41, y: rows - 3 },
        );
    } else if (useAtrium) {
        cols = 40;
        const center = cols / 2;
        const banks = Math.ceil(count / 4);
        rows = 18 + banks * 6;
        entranceX = center - 1;
        entranceY = rows - 1;

        zones.push(
            { id: 'zone-cafe', surface: 'oak', x: 1, y: 2, width: 11, height: 10 },
            { id: 'zone-forum', surface: 'oak', x: 13, y: 2, width: 14, height: 10 },
            { id: 'zone-library', surface: 'oak', x: 28, y: 2, width: 11, height: 10 },
            { id: 'zone-atrium-path', surface: 'rug', x: 16, y: 15, width: 8, height: rows - 17 },
        );

        const partLen = open ? 4 : 11;
        elements.push(
            { id: 'wall-cafe-div', kind: 'wall_v', x: 12, y: 2, length: partLen },
            { id: 'wall-lib-div', kind: 'wall_v', x: 27, y: 2, length: partLen },
        );
        if (!open) {
            elements.push(
                { id: 'wall-forum-south', kind: 'wall_h', x: 13, y: 12, length: 14 },
                { id: 'door-forum', kind: 'door', x: 18, y: 12, length: 4 },
            );
        }

        // Cafe (west)
        elements.push(
            { id: 'cafe-counter', kind: 'counter', x: 2, y: 3, width: 6, height: 2, facing: 'up' },
            { id: 'cafe-coffee', kind: 'coffee_machine', x: 3, y: 2, facing: 'up' },
            { id: 'cafe-fridge', kind: 'fridge', x: 9, y: 2, facing: 'up' },
            { id: 'cafe-sofa', kind: 'sofa', x: 3, y: 7, width: 6, facing: 'up' },
            { id: 'cafe-table', kind: 'coffee_table', x: 5, y: 10, width: 2, height: 2 },
            { id: 'cafe-plant', kind: 'plant', x: 2, y: 10 },
        );

        // Forum (center)
        elements.push(
            { id: 'forum-monitor', kind: 'monitor', x: 15, y: 2, width: 4, height: 2 },
            { id: 'forum-board', kind: 'whiteboard', x: 20, y: 2, width: 5, height: 2 },
            { id: 'forum-table', kind: 'meeting_table', x: 18, y: 5, width: 4, height: 5 },
        );
        for (const x of [16, 23]) {
            for (const y of [5, 7, 9]) {
                elements.push({
                    id: 'forum-chair-' + x + '-' + y,
                    kind: 'meeting_chair',
                    x,
                    y,
                    facing: x < center ? 'right' : 'left',
                });
            }
        }

        // Library (east)
        for (const x of [29, 32, 35]) {
            elements.push({ id: 'lib-shelf-' + x, kind: 'bookshelf', x, y: 2, width: 2, height: 3 });
        }
        elements.push(
            { id: 'lib-sofa', kind: 'sofa', x: 30, y: 6, width: 6, facing: 'up' },
            { id: 'lib-table', kind: 'coffee_table', x: 32, y: 9, width: 3, height: 2 },
            { id: 'lib-plant', kind: 'plant', x: 37, y: 10 },
        );

        // Workstations
        for (let i = 0; i < count; i++) {
            const x = [4, 32, 11, 25][i % 4];
            const y = 15 + Math.floor(i / 4) * 6;
            elements.push({ id: 'desk-' + (i + 1), kind: 'desk', x, y, facing: 'up' });
        }

        for (let i = 0; i < banks; i++) {
            for (const x of [2, 37]) {
                elements.push({ id: 'wing-shelf-' + i + '-' + x, kind: 'bookshelf', x, y: 15 + i * 6, width: 1, height: 3 });
                if (i === banks - 1) elements.push({ id: 'wing-plant-' + i + '-' + x, kind: 'plant', x, y: 18 + i * 6 });
            }
            if (i === 0) {
                for (const x of [17, 22]) elements.push({ id: 'atrium-plant-' + x, kind: 'plant', x, y: 16 + i * 6 });
            }
        }
    } else {
        // Classic layout (1-10)
        const small = count <= 2;
        const full = count >= 7;
        const managerWidth = small ? (count === 1 ? 15 : 11) : full ? 14 : 10;
        cols = small ? (count === 1 ? 16 : 24) : full ? 44 : 31;
        rows = small ? 20 + count : full ? 24 + count : 21 + count + (count >= 5 ? 4 : 0);
        const dividerY = full ? 12 : 11;
        const managerCount = Math.min(2, count);
        entranceX = Math.floor(cols / 2);
        entranceY = rows - 1;

        zones.push({ id: 'zone-exec-floor', surface: 'oak', x: 1, y: 2, width: cols - 2, height: dividerY + 2 });

        const topRoomCount = small ? managerCount : 3;
        const rooms: { id: string; x: number; w: number }[] = [];
        for (let i = 0; i < topRoomCount; i++) {
            const left = 1 + i * managerWidth;
            const right = i === topRoomCount - 1 ? cols - 1 : (i + 1) * managerWidth;
            rooms.push({ id: i < managerCount ? 'manager-' + (i + 1) : 'meeting', x: left, w: right - left });
            if (i > 0) elements.push({ id: 'wall-top-div-' + i, kind: 'wall_v', x: left - 1, y: 2, length: dividerY - 1 });
        }

        if (!open || !small) {
            const startX = open ? rooms[managerCount]?.x ?? cols - 1 : 1;
            const len = cols - 1 - startX;
            if (len > 0) {
                elements.push({ id: 'wall-divider', kind: 'wall_h', x: startX, y: dividerY, length: len });
                for (const room of rooms) {
                    if (open && room.id.startsWith('manager')) continue;
                    const center = Math.floor((room.x * 2 + room.w) / 2);
                    elements.push({ id: 'door-' + room.id, kind: 'door', x: center, y: dividerY, length: 2 });
                }
            }
        }

        let deskNum = 1;
        for (let i = 0; i < managerCount; i++) {
            const room = rooms[i];
            const x = room.x + Math.floor((room.w - 4) / 2);
            const y = dividerY - 7;
            const workX = x + (full ? 1 : 0);
            elements.push(
                { id: 'desk-' + deskNum++, kind: 'desk', x: workX, y, facing: 'up' },
                { id: 'mgr-visitor-l-' + (i + 1), kind: 'meeting_chair', x: workX, y: y - 2, facing: 'up' },
                { id: 'mgr-visitor-r-' + (i + 1), kind: 'meeting_chair', x: workX + 3, y: y - 2, facing: 'up' },
                { id: 'mgr-shelf-' + (i + 1), kind: 'bookshelf', x: room.x + room.w - 2, y: 2, width: 2, height: 2 },
                { id: 'mgr-plant-' + (i + 1), kind: 'plant', x: room.x + room.w - 1, y: dividerY - 4 },
            );
            if (full) {
                elements.push(
                    { id: 'mgr-credenza-' + (i + 1), kind: 'coffee_table', x: room.x + 1, y: 2, width: 3, height: 1 },
                    { id: 'mgr-nook-plant-' + (i + 1), kind: 'plant', x: room.x, y: 4 },
                    { id: 'mgr-sofa-' + (i + 1), kind: 'sofa', x: room.x, y: y + 1, facing: 'right' },
                    { id: 'mgr-table-' + (i + 1), kind: 'coffee_table', x: room.x + 3, y: y + 3, width: 1, height: 2 },
                );
            }
        }

        const staffCount = Math.max(0, count - managerCount);
        const staffTop = full ? rows - 16 : 15;
        for (let i = 0; i < staffCount; i++) {
            const group = full ? Math.floor(i / 4) : 0;
            const within = full ? i % 4 : i;
            const sx = 3 + group * 14 + (within % 2) * (full ? 6 : 8);
            const sy = staffTop + Math.floor(within / 2) * 6;
            elements.push({ id: 'desk-' + deskNum++, kind: 'desk', x: sx, y: sy, facing: 'up' });
        }

        if (!small) {
            const meeting = rooms.find(r => r.id === 'meeting')!;
            const mx = meeting.x + (full ? 6 : 4);
            elements.push(
                { id: 'meet-table', kind: 'meeting_table', x: mx, y: 5, width: full ? 3 : 2, height: full ? 5 : 3 },
                { id: 'meet-monitor', kind: 'monitor', x: meeting.x + 1, y: 2, width: 3, height: 2 },
                { id: 'meet-board', kind: 'whiteboard', x: meeting.x + 5, y: 2, width: full ? 5 : 3, height: 2 },
            );
            for (const cy of full ? [5, 7, 9] : [5, 7]) {
                elements.push(
                    { id: 'meet-chair-l-' + cy, kind: 'meeting_chair', x: mx - 2, y: cy, facing: 'right' },
                    { id: 'meet-chair-r-' + cy, kind: 'meeting_chair', x: mx + (full ? 4 : 3), y: cy, facing: 'left' },
                );
            }
        }

        if (full) {
            const top = rows - 17;
            zones.push({ id: 'zone-lounge-rug', surface: 'rug', x: 30, y: top + 4, width: 10, height: 9 });
            elements.push(
                { id: 'lounge-sofa-n', kind: 'sofa', x: 32, y: top + 2, width: 6, facing: 'up' },
                { id: 'lounge-sofa-e', kind: 'sofa', x: 40, y: top + 6, width: 6, facing: 'left' },
                { id: 'lounge-chair', kind: 'lounge_chair', x: 31, y: top + 10, facing: 'right' },
                { id: 'lounge-table', kind: 'coffee_table', x: 35, y: top + 7, width: 3, height: 3 },
                { id: 'lounge-shelf', kind: 'bookshelf', x: 40, y: top, width: 2, height: 4 },
            );
            for (const [px, py] of [[1, 14], [42, 14], [1, staffTop + 1], [30, top + 1], [42, rows - 3], [11, rows - 2]]) {
                elements.push({ id: 'plant-' + px + '-' + py, kind: 'plant', x: px, y: py });
            }
        } else {
            const lx = small ? cols - 8 : 21;
            const ly = small ? dividerY + 3 : 15;
            zones.push({ id: 'zone-lounge-rug', surface: 'rug', x: lx, y: ly + 1, width: Math.max(2, cols - lx - 3), height: Math.max(2, small ? 4 : rows - ly - 5) });
            elements.push(
                { id: 'lounge-sofa-n', kind: 'sofa', x: lx + 1, y: ly, width: 4, facing: 'up' },
                { id: 'lounge-table', kind: 'coffee_table', x: lx + 2, y: ly + 3, width: 2, height: 2 },
                { id: 'lounge-plant', kind: 'plant', x: cols - 2, y: ly },
            );
            if (count >= 4) {
                elements.push({ id: 'lounge-chair', kind: 'lounge_chair', x: lx + 5, y: ly + 5, facing: 'left' });
            }
        }

        const pantryY = rows - 4;
        const pantryWidth = small ? 3 : 5;
        elements.push(
            { id: 'pantry-counter', kind: 'counter', x: 2, y: pantryY + 1, width: pantryWidth, height: 2, facing: 'up' },
            { id: 'pantry-coffee', kind: 'coffee_machine', x: 2, y: pantryY, facing: 'up' },
            { id: 'pantry-fridge', kind: 'fridge', x: small ? 6 : 8, y: pantryY, facing: 'up' },
        );
    }

    let bp: Blueprint = { cols, rows, entranceX, entranceY, ...(environment !== 'indoor' ? { environment } : {}), zones, elements };
    if (options.mirror) bp = mirrorBlueprint(bp);

    if (options.terrace && environment === 'indoor') {
        // Insert a 1-tile aisle before the garden wall so raised-wall clearance
        // never collides with south-wall appliances or bottom-row desks.
        const wallY = bp.rows;
        const deckY = wallY + 1;
        const newRows = Math.min(MAX_DIM, bp.rows + 8);
        if (newRows > bp.rows + 3) {
            const doorX = bp.entranceX;
            bp = {
                ...bp,
                rows: newRows,
                entranceY: newRows - 1,
                zones: [
                    ...(bp.zones ?? []),
                    { id: 'zone-garden-deck', surface: 'deck', x: 1, y: deckY, width: bp.cols - 2, height: newRows - deckY - 1 },
                ],
                elements: [
                    ...bp.elements,
                    { id: 'wall-garden-div', kind: 'wall_h', x: 1, y: wallY, length: bp.cols - 2 },
                    { id: 'door-garden', kind: 'door', x: doorX, y: wallY, length: 2 },
                    { id: 'garden-sofa-w', kind: 'sofa', x: 2, y: deckY + 2, width: 4, facing: 'down' },
                    { id: 'garden-sofa-e', kind: 'sofa', x: bp.cols - 6, y: deckY + 2, width: 4, facing: 'down' },
                ],
            };
            for (let x = 2; x < bp.cols - 1; x += 7) {
                if (Math.abs(x - doorX) < 3) continue;
                bp.elements.push({ id: 'garden-plant-' + x, kind: 'plant', x, y: deckY });
            }
        }
    }

    return expandBlueprint(bp, options);
}

// --- Macro Room Stamps (fast, composable multi-object blocks) ---

export const MODULE_TYPES = [
    'desk_cluster', 'meeting_room', 'cafe', 'lounge',
    'pool_deck', 'koi_garden', 'tatami_room', 'rooftop_garden',
] as const;

export type ModuleType = typeof MODULE_TYPES[number];

export interface StampModuleOptions {
    module: ModuleType;
    x: number;
    y: number;
    prefix?: string;
    count?: number;
    variant?: number;
    color?: string;
}

export function stampModule(bp: Blueprint, opts: StampModuleOptions): {
    blueprint: Blueprint;
    addedElementIds: string[];
    addedZoneIds: string[];
} {
    const usedIds = new Set<string>([
        ...(bp.zones ?? []).map(z => z.id),
        ...bp.elements.map(e => e.id),
    ]);
    const rawPrefix = (opts.prefix && /^[a-zA-Z0-9_-]{1,16}$/.test(opts.prefix))
        ? opts.prefix
        : opts.module.replace('_', '-');
    let pfx = rawPrefix;
    let suffix = 1;
    while ([...usedIds].some(id => id === pfx || id.startsWith(pfx + '-'))) {
        pfx = rawPrefix + '-' + (++suffix);
    }
    const id = (name: string) => pfx + '-' + name;
    const x = Math.floor(opts.x);
    const y = Math.floor(opts.y);
    const zones: BlueprintZone[] = [];
    const elements: BlueprintItem[] = [];
    const color = opts.color && /^#[0-9a-fA-F]{6}$/.test(opts.color) ? opts.color : undefined;

    if (opts.module === 'desk_cluster') {
        const count = Math.max(1, Math.min(8, Math.floor(opts.count ?? 4)));
        const perRow = count <= 2 ? count : count <= 4 ? 2 : count <= 6 ? 3 : 4;
        const rows = Math.ceil(count / perRow);
        zones.push({ id: id('oak'), surface: 'oak', x, y, width: perRow * 6 + 1, height: rows * 6 + 1 });
        for (let i = 0; i < count; i++) {
            const c = i % perRow;
            const r = Math.floor(i / perRow);
            elements.push({
                id: id('desk-' + (i + 1)),
                kind: 'desk',
                x: x + 1 + c * 6,
                y: y + 1 + r * 6,
                facing: 'up',
                ...(opts.variant !== undefined ? { variant: opts.variant } : {}),
                ...(color ? { color } : {}),
            });
        }
    } else if (opts.module === 'meeting_room') {
        // 12 x 10 glass-front meeting room (door on south glass partition).
        zones.push({ id: id('carpet'), surface: 'carpet', x, y, width: 12, height: 10 });
        elements.push(
            { id: id('glass-s'), kind: 'window', x, y: y + 9, length: 12 },
            { id: id('door-s'), kind: 'door', x: x + 5, y: y + 9, length: 2 },
            { id: id('board'), kind: 'whiteboard', x: x + 1, y, width: 4, height: 2 },
            { id: id('monitor'), kind: 'monitor', x: x + 7, y, width: 3, height: 2 },
            { id: id('table'), kind: 'meeting_table', x: x + 3, y: y + 4, width: 6, height: 3 },
            { id: id('c1'), kind: 'meeting_chair', x: x + 4, y: y + 3, facing: 'down' },
            { id: id('c2'), kind: 'meeting_chair', x: x + 7, y: y + 3, facing: 'down' },
            { id: id('c3'), kind: 'meeting_chair', x: x + 4, y: y + 7, facing: 'up' },
            { id: id('c4'), kind: 'meeting_chair', x: x + 7, y: y + 7, facing: 'up' },
            { id: id('c5'), kind: 'meeting_chair', x: x + 2, y: y + 5, facing: 'right' },
            { id: id('c6'), kind: 'meeting_chair', x: x + 9, y: y + 5, facing: 'left' },
        );
    } else if (opts.module === 'cafe') {
        // 12 x 6 tiled cafe + bistro table.
        zones.push({ id: id('tile'), surface: 'tile', x, y, width: 12, height: 6 });
        elements.push(
            { id: id('counter'), kind: 'counter', x: x + 1, y, width: 4, height: 2, facing: 'up', ...(color ? { color } : {}) },
            { id: id('coffee'), kind: 'coffee_machine', x: x + 6, y, facing: 'up' },
            { id: id('fridge'), kind: 'fridge', x: x + 8, y, facing: 'up' },
            { id: id('vending'), kind: 'vending_machine', x: x + 10, y, facing: 'up' },
            { id: id('dining'), kind: 'dining_table', x: x + 3, y: y + 3, width: 2, height: 2 },
            { id: id('stool-w'), kind: 'bar_stool', x: x + 2, y: y + 3, facing: 'right', variant: 0 },
            { id: id('stool-e'), kind: 'bar_stool', x: x + 5, y: y + 3, facing: 'left', variant: 1 },
        );
    } else if (opts.module === 'lounge') {
        // 10 x 7 designer rug lounge.
        zones.push({ id: id('rug'), surface: 'rug', x, y, width: 10, height: 7, ...(color ? { color } : {}) });
        elements.push(
            { id: id('sofa'), kind: 'sofa', x: x + 2, y: y + 1, width: 4, facing: 'down', ...(color ? { color } : {}) },
            { id: id('table'), kind: 'coffee_table', x: x + 3, y: y + 4, width: 2, height: 2 },
            { id: id('chair'), kind: 'lounge_chair', x: x + 7, y: y + 3, facing: 'left' },
            { id: id('lamp'), kind: 'lamp', x: x + 1, y: y + 1 },
            { id: id('plant'), kind: 'plant', x: x + 8, y: y + 1 },
        );
    } else if (opts.module === 'pool_deck') {
        // 16 x 12 teak pool deck + swimming pool + loungers + umbrellas + palms.
        zones.push(
            { id: id('deck'), surface: 'deck', x, y, width: 16, height: 12 },
            { id: id('pool'), surface: 'pool', x: x + 4, y: y + 2, width: 8, height: 8 },
        );
        elements.push(
            { id: id('lounger-w'), kind: 'sun_lounger', x, y: y + 3, facing: 'right', variant: 0 },
            { id: id('umb-w'), kind: 'umbrella', x: x + 1, y: y + 6, variant: 0 },
            { id: id('lounger-e'), kind: 'sun_lounger', x: x + 13, y: y + 3, facing: 'left', variant: 1 },
            { id: id('umb-e'), kind: 'umbrella', x: x + 13, y: y + 6, variant: 1 },
            { id: id('palm-w'), kind: 'tree', x: x + 1, y, variant: 1 },
            { id: id('palm-e'), kind: 'tree', x: x + 13, y, variant: 1 },
        );
    } else if (opts.module === 'koi_garden') {
        // 12 x 7 grass koi pond + walkable wooden bridge.
        zones.push(
            { id: id('grass'), surface: 'grass', x, y, width: 12, height: 7 },
            { id: id('pond'), surface: 'water', x: x + 2, y: y + 1, width: 8, height: 5 },
            { id: id('bridge'), surface: 'deck', x: x + 5, y: y + 1, width: 2, height: 5 },
        );
        elements.push(
            { id: id('tree'), kind: 'tree', x: x + 10, y: y + 1, variant: 0 },
            { id: id('lamp'), kind: 'lamp', x: x + 1, y: y + 1 },
        );
    } else if (opts.module === 'tatami_room') {
        // 12 x 9 Japanese tatami studio with shoji screen, kotatsu, zabuton, and bonsai.
        zones.push({ id: id('tatami'), surface: 'tatami', x, y, width: 12, height: 9 });
        elements.push(
            { id: id('shoji'), kind: 'shoji', x, y: y + 8, length: 12 },
            { id: id('door'), kind: 'door', x: x + 5, y: y + 8, length: 2 },
            {
                id: id('kotatsu'), kind: 'custom_prop', x: x + 4, y: y + 3, width: 3, height: 2, role: 'decor',
                shapes: [
                    { x: 1, y: 1, w: 46, h: 30, color: color ?? '#9c3d3b', border: true },
                    { x: 5, y: 4, w: 38, h: 24, color: '#c89b62', border: true },
                    { x: 18, y: 10, w: 12, h: 10, color: '#3b5c4f', border: true },
                ],
            },
            {
                id: id('zabuton-n'), kind: 'custom_prop', x: x + 5, y: y + 2, width: 1, height: 1, role: 'team',
                shapes: [{ x: 2, y: 2, w: 12, h: 12, color: '#8f3237', border: true }],
            },
            {
                id: id('zabuton-s'), kind: 'custom_prop', x: x + 5, y: y + 5, width: 1, height: 1, role: 'rest',
                shapes: [{ x: 2, y: 2, w: 12, h: 12, color: '#3b6b5c', border: true }],
            },
            {
                id: id('bonsai'), kind: 'custom_prop', x: x + 9, y: y + 1, width: 2, height: 2, role: 'decor',
                shapes: [
                    { x: 4, y: 18, w: 24, h: 10, color: '#5a4437', border: true },
                    { x: 13, y: 10, w: 5, h: 10, color: '#7a5236', border: true },
                    { x: 6, y: 4, w: 20, h: 10, color: '#3b7347', border: true },
                ],
            },
        );
    } else if (opts.module === 'rooftop_garden') {
        // 14 x 8 rooftop garden deck with planters, benches, solar panel, tree, and lamp.
        zones.push({ id: id('deck'), surface: 'deck', x, y, width: 14, height: 8 });
        elements.push(
            { id: id('planter-1'), kind: 'planter_box', x: x + 1, y: y + 3, width: 5, height: 2 },
            { id: id('planter-2'), kind: 'planter_box', x: x + 8, y: y + 3, width: 5, height: 2 },
            { id: id('bench-1'), kind: 'bench', x: x + 2, y: y + 1, width: 4, height: 1, facing: 'down' },
            { id: id('solar'), kind: 'solar_panel', x: x + 8, y, width: 3, height: 2 },
            { id: id('tree'), kind: 'tree', x: x + 12, y, variant: 0 },
            { id: id('lamp'), kind: 'lamp', x: x + 1, y: y + 1 },
        );
    }

    const nextBp = drawing({
        zones: [...(bp.zones ?? []), ...zones],
        elements,
    }, bp);
    return {
        blueprint: nextBp,
        addedElementIds: elements.map(e => e.id),
        addedZoneIds: zones.map(z => z.id),
    };
}
