import { capacity } from './office-building';
import type { CustomLayout, CustomLayer, LayoutTile, LayoutZoneTile } from './CustomLayoutEditor';
import type { AgentBehaviorConfig } from './agent-behavior';
import type { AgentSlot, SceneDescriptor } from './pixel-scene';

export const LAYOUT_FILE_TYPE = 'vcore.custom-layout';
export const WORKING_AREA_FILE_TYPE = 'vcore.working-area';
export const IO_FILE_VERSION = 1;

export const MAX_LAYERS = 10;

const MIN_COLS = 4;
const MAX_COLS = 128;
const MIN_ROWS = 4;
const MAX_ROWS = 128;
const MAX_SPRITE_CELL = 4096;

const ZONES = new Set(['walk', 'rest', 'work', 'team_work']);
const FACINGS = new Set(['up', 'down', 'left', 'right']);
const ANIM_TYPES = new Set(['sit', 'idle', 'sleeping']);

export type WorkingAreaScene = SceneDescriptor & {
    customLayout?: CustomLayout;
    behaviorConfigs?: Record<number, Partial<AgentBehaviorConfig>>;
};

export interface WorkingAreaSlotRef {
    slotIndex: number;
    agentId: string | null;
    /** Cowork assistant occupant (mutually exclusive with agentId). Optional so
     *  files exported before assistants could stand in a slot stay valid. */
    assistantId?: string | null;
    /** A person occupying the seat (mutually exclusive with the other two).
     *  Optional for the same reason: older files predate seated users. */
    userId?: string | null;
}

export interface ImportedWorkingArea {
    code?: string;
    name?: string;
    isDefault?: boolean;
    scene?: WorkingAreaScene;
    layout?: CustomLayout;
    slots: WorkingAreaSlotRef[];
}

function fail(message: string): never {
    throw new Error(message);
}

function asInt(value: unknown, field: string, min: number, max: number): number {
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n) || !Number.isInteger(n)) fail(`"${field}" must be an integer.`);
    if (n < min || n > max) fail(`"${field}" must be between ${min} and ${max}.`);
    return n;
}

function parseJson(text: string): Record<string, unknown> {
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch {
        return fail('File is not valid JSON.');
    }
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
        return fail('File does not contain a VCORE layout object.');
    }
    return data as Record<string, unknown>;
}

// Legacy /api/sprites/file/<name> URLs are migrated to the static /sprites/<name>
// assets. Anything with an absolute scheme (http:, data:, //host) is rejected so an
// imported file can never make the editor pull images from a third party.
function normalizeSpriteSrc(raw: unknown, field: string): string {
    if (typeof raw !== 'string' || raw.trim() === '') fail(`"${field}" is missing a sprite sheet path.`);
    let src = raw.trim();
    if (src.startsWith('/api/sprites/file/')) src = `/sprites/${src.split('/').pop()}`;
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) {
        fail(`External sprite sheet URLs are not allowed ("${src}").`);
    }
    if (!src.startsWith('/')) src = `/${src}`;
    return src;
}

function normalizeTile(value: unknown, layerSrc: string, layerName: string): LayoutTile | null {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'object' || Array.isArray(value)) return null;
    const raw = value as Record<string, unknown>;
    if (raw.spriteCol === null || raw.spriteCol === undefined) return null;
    if (raw.spriteRow === null || raw.spriteRow === undefined) return null;
    const tile: LayoutTile = {
        spriteSrc: raw.spriteSrc === null || raw.spriteSrc === undefined
            ? layerSrc
            : normalizeSpriteSrc(raw.spriteSrc, `spriteSrc in layer "${layerName}"`),
        spriteCol: asInt(raw.spriteCol, `spriteCol in layer "${layerName}"`, 0, MAX_SPRITE_CELL),
        spriteRow: asInt(raw.spriteRow, `spriteRow in layer "${layerName}"`, 0, MAX_SPRITE_CELL),
    };
    if (raw.flipH === true) tile.flipH = true;
    if (raw.flipV === true) tile.flipV = true;
    return tile;
}

function makeEmptyTiles(cols: number, rows: number): (LayoutTile | null)[][] {
    return Array.from({ length: rows }, () => Array.from({ length: cols }, () => null));
}

function normalizeLayer(value: unknown, cols: number, rows: number, index: number): CustomLayer {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return fail(`Layer ${index + 1} is not a valid layer object.`);
    }
    const raw = value as Record<string, unknown>;
    const name = typeof raw.name === 'string' && raw.name.trim() !== ''
        ? raw.name.trim().slice(0, 60)
        : `Layer ${index + 1}`;
    const spriteSrc = normalizeSpriteSrc(raw.spriteSrc, `layer "${name}"`);
    const order = raw.order === null || raw.order === undefined ? index + 1 : asInt(raw.order, `layer "${name}" order`, 1, 10);

    // Rebuild the grid at exactly cols x rows so a file with a stale or padded
    // grid still renders instead of silently clipping the room.
    const tiles = makeEmptyTiles(cols, rows);
    const rawTiles: unknown[] = Array.isArray(raw.tiles) ? raw.tiles : [];
    const limitR = Math.min(rows, rawTiles.length);
    for (let r = 0; r < limitR; r++) {
        const sourceRow = rawTiles[r];
        const rowArr: unknown[] = Array.isArray(sourceRow) ? sourceRow : [];
        const limitC = Math.min(cols, rowArr.length);
        for (let c = 0; c < limitC; c++) {
            const tile = normalizeTile(rowArr[c], spriteSrc, name);
            if (tile) tiles[r][c] = tile;
        }
    }

    const layer: CustomLayer = { id: newLayerId(), name, order, spriteSrc, tiles };
    if (raw.visible === false) layer.visible = false;
    return layer;
}

// The editor keeps at most one zone per tile - mirror that on import so a
// hand-edited file cannot create overlapping walk/work markers.
function normalizeZoneTiles(value: unknown, cols: number, rows: number): LayoutZoneTile[] {
    if (!Array.isArray(value)) return [];
    const out: LayoutZoneTile[] = [];
    const seen = new Set<string>();
    for (const entry of value) {
        if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const raw = entry as Record<string, unknown>;
        const zone = typeof raw.zone === 'string' ? raw.zone : '';
        if (!ZONES.has(zone)) continue;
        const x = Number(raw.x);
        const y = Number(raw.y);
        if (!Number.isInteger(x) || !Number.isInteger(y)) continue;
        if (x < 0 || y < 0 || x >= cols || y >= rows) continue;
        const key = `${x},${y}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const tile: LayoutZoneTile = { x, y, zone: zone as LayoutZoneTile['zone'] };
        if (tile.zone === 'rest' || tile.zone === 'work' || tile.zone === 'team_work') {
            if (typeof raw.facing === 'string' && FACINGS.has(raw.facing)) {
                tile.facing = raw.facing as LayoutZoneTile['facing'];
            }
            if (typeof raw.animType === 'string' && ANIM_TYPES.has(raw.animType)) {
                tile.animType = raw.animType as LayoutZoneTile['animType'];
            }
        }
        out.push(tile);
    }
    return out;
}

function normalizeCustomLayoutObject(raw: Record<string, unknown>): CustomLayout {
    const cols = asInt(raw.cols, 'cols', MIN_COLS, MAX_COLS);
    const rows = asInt(raw.rows, 'rows', MIN_ROWS, MAX_ROWS);

    const rawLayers: unknown[] = Array.isArray(raw.layers) ? raw.layers : [];
    if (rawLayers.length === 0) fail('Layout has no layers to import.');
    if (rawLayers.length > MAX_LAYERS) {
        return fail(`Layout has ${rawLayers.length} layers (maximum ${MAX_LAYERS}).`);
    }

    const layers = rawLayers.map((layer, i) => normalizeLayer(layer, cols, rows, i));
    const zoneTiles = normalizeZoneTiles(raw.zoneTiles, cols, rows);

    let avatarLayerOrder = 2;
    if (raw.avatarLayerOrder !== null && raw.avatarLayerOrder !== undefined) {
        avatarLayerOrder = asInt(raw.avatarLayerOrder, 'avatarLayerOrder', 1, 10);
    }

    const sheets = (Array.isArray(raw.sheets) ? raw.sheets : []).map(sheet => {
        if (!sheet || typeof sheet.name !== 'string' || !/^\/sprites\/custom\/[\w-]+\.png$/.test(sheet.src)
            || typeof sheet.png !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(sheet.png)) {
            return fail('Invalid embedded sprite sheet.');
        }
        return { name: String(sheet.name), src: String(sheet.src), png: String(sheet.png),
            cols: asInt(sheet.cols, 'sheet.cols', 1, MAX_SPRITE_CELL), rows: asInt(sheet.rows, 'sheet.rows', 1, MAX_SPRITE_CELL) };
    });
    if (layers.some(layer => layer.spriteSrc.startsWith('/sprites/custom/') && !sheets.some(s => s.src === layer.spriteSrc))) {
        fail('A custom layer is missing its sprite sheet.');
    }
    return { cols, rows, layers, zoneTiles, avatarLayerOrder, sheets };
}

function isLayoutShaped(raw: Record<string, unknown>): boolean {
    return Array.isArray(raw.layers) && Array.isArray(raw.zoneTiles)
        && raw.agentSlots === undefined && raw.walkableMask === undefined;
}

function normalizeSlots(value: unknown): WorkingAreaSlotRef[] {
    if (!Array.isArray(value)) return [];
    const out: WorkingAreaSlotRef[] = [];
    for (const entry of value) {
        if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const raw = entry as Record<string, unknown>;
        const slotIndex = Number(raw.slotIndex);
        if (!Number.isInteger(slotIndex) || slotIndex < 0) continue;
        const agentId = typeof raw.agentId === 'string' && raw.agentId !== '' ? raw.agentId : null;
        const assistantId = typeof raw.assistantId === 'string' && raw.assistantId !== '' ? raw.assistantId : null;
        const userId = typeof raw.userId === 'string' && raw.userId !== '' ? raw.userId : null;
        // One occupant per slot; a hand-edited file that sets several keeps the
        // first in order agent > assistant > user, never two bodies in a seat.
        out.push({
            slotIndex,
            agentId,
            assistantId: agentId ? null : assistantId,
            userId: agentId || assistantId ? null : userId,
        });
    }
    return out;
}

// ── Custom layout: serialize / parse ─────────────────────────────────────────
export function serializeLayoutFile(layout: CustomLayout): string {
    return JSON.stringify(
        { type: LAYOUT_FILE_TYPE, version: IO_FILE_VERSION, layout },
        null,
        2,
    );
}

export function parseLayoutFile(text: string): CustomLayout {
    const raw = parseJson(text);

    if (raw.type === WORKING_AREA_FILE_TYPE) {
        const scene = raw.scene;
        if (scene === null || typeof scene !== 'object' || Array.isArray(scene)) {
            return fail('This working area file has no scene to import.');
        }
        const cl = (scene as Record<string, unknown>).customLayout;
        if (cl === null || cl === undefined || typeof cl !== 'object' || Array.isArray(cl)) {
            return fail('This working area file has no custom layout to import.');
        }
        return normalizeCustomLayoutObject(cl as Record<string, unknown>);
    }

    if (raw.type === LAYOUT_FILE_TYPE) {
        const layout = raw.layout;
        if (layout === null || typeof layout !== 'object' || Array.isArray(layout)) {
            return fail('Layout file is missing its "layout" object.');
        }
        return normalizeCustomLayoutObject(layout as Record<string, unknown>);
    }

    if (isLayoutShaped(raw)) return normalizeCustomLayoutObject(raw);

    const cl = raw.customLayout;
    if (cl !== null && cl !== undefined && typeof cl === 'object' && !Array.isArray(cl)) {
        return normalizeCustomLayoutObject(cl as Record<string, unknown>);
    }

    return fail('Unrecognized file. Expected a VCORE layout (.json) export.');
}

// ── Working area: serialize / parse ──────────────────────────────────────────
export function serializeWorkingAreaFile(input: {
    code: string;
    name: string;
    isDefault: boolean;
    scene: SceneDescriptor;
    behaviorConfigs?: Record<number, Partial<AgentBehaviorConfig>>;
    slots: WorkingAreaSlotRef[];
}): string {
    const scene = {
        ...(input.scene as WorkingAreaScene),
        tiles: input.scene.tiles,
        walkableMask: input.scene.walkableMask,
        // Prefer explicit configs, but never wipe ones already embedded in the scene.
        behaviorConfigs: input.behaviorConfigs
            ?? (input.scene as WorkingAreaScene).behaviorConfigs
            ?? {},
    };
    const payload = {
        type: WORKING_AREA_FILE_TYPE,
        version: IO_FILE_VERSION,
        code: input.code,
        name: input.name,
        isDefault: input.isDefault,
        capacity: capacity(input.scene),
        scene,
        slots: input.slots,
    };
    return JSON.stringify(payload, null, 2);
}

export function parseWorkingAreaFile(text: string): ImportedWorkingArea {
    const raw = parseJson(text);

    // Full working-area envelope.
    if (raw.type === WORKING_AREA_FILE_TYPE) {
        const sceneRaw = raw.scene;
        if (sceneRaw === null || typeof sceneRaw !== 'object' || Array.isArray(sceneRaw)) {
            return fail('Working area file is missing its "scene" object.');
        }
        return {
            code: typeof raw.code === 'string' ? raw.code.trim().slice(0, 64) : undefined,
            name: typeof raw.name === 'string' ? raw.name.trim().slice(0, 120) : undefined,
            isDefault: typeof raw.isDefault === 'boolean' ? raw.isDefault : undefined,
            scene: normalizeScene(sceneRaw as Record<string, unknown>),
            slots: normalizeSlots(raw.slots),
        };
    }

    // Bare layout (same shape parseLayoutFile accepts).
    if (raw.type === LAYOUT_FILE_TYPE || isLayoutShaped(raw)) {
        return { layout: parseLayoutFile(text), slots: [] };
    }

    // Raw sceneJson dumped straight from the database.
    if (raw.agentSlots !== undefined || raw.customLayout !== undefined) {
        return { scene: normalizeScene(raw), slots: normalizeSlots(raw.slots) };
    }

    return fail('Unrecognized file. Expected a VCORE working area or layout (.json) export.');
}

function normalizeScene(raw: Record<string, unknown>): WorkingAreaScene {
    const scene: WorkingAreaScene = { ...raw } as unknown as WorkingAreaScene;
    const cl = raw.customLayout;
    if (cl !== null && cl !== undefined && typeof cl === 'object' && !Array.isArray(cl)) {
        const layout = normalizeCustomLayoutObject(cl as Record<string, unknown>);
        scene.customLayout = layout;
        // The preview canvas is sized from the scene, so keep it in lockstep
        // with the layout it is actually rendering.
        scene.cols = layout.cols;
        scene.rows = layout.rows;
    } else {
        scene.cols = asInt(raw.cols, 'scene.cols', MIN_COLS, MAX_COLS);
        scene.rows = asInt(raw.rows, 'scene.rows', MIN_ROWS, MAX_ROWS);
    }
    if (!Array.isArray(raw.agentSlots)) fail('scene.agentSlots must be an array.');
    scene.agentSlots = raw.agentSlots as AgentSlot[];
    if (raw.upperFloors !== undefined) {
        if (!Array.isArray(raw.upperFloors) || raw.upperFloors.length > 9) fail('Invalid Canvas floor list.');
        scene.upperFloors = raw.upperFloors.map(f => {
            if (!f || typeof f !== 'object' || f.upperFloors !== undefined) fail('Invalid upper floor.');
            return normalizeScene(f);
        });
        if (scene.upperFloors.some(f => !f.agentSlots.length) || !scene.agentSlots.length || capacity(scene) > 100) {
            fail('A building supports up to 100 seats and needs at least one seat per floor.');
        }
    }
    if (!Array.isArray(scene.tiles)) scene.tiles = [];
    if (!Array.isArray(scene.walkableMask)) scene.walkableMask = [];
    if (!Array.isArray(scene.props)) scene.props = [];
    if (!Array.isArray(scene.restZones)) scene.restZones = [];
    return scene;
}

function newLayerId(): string {
    return Math.random().toString(36).slice(2, 10);
}

// ── Layout → scene bridge (used by the working-area page on save + import) ───
// The custom layout carries raw tile/zone data. Work zone tiles become
// agentSlots, rest zone tiles become restZones, walk/work/rest become the
// walkable mask - only zone tiles are walkable in a custom layout.
export function customLayoutToScene(layout: CustomLayout): WorkingAreaScene {
    const { cols, rows } = layout;

    // Layouts loaded straight from a saved sceneJson bypass the import
    // normalizer, so drop out-of-grid markers and collapse the duplicate
    // coordinates the editor itself can never produce.
    const seen = new Set<string>();
    const zoneTiles: LayoutZoneTile[] = [];
    for (const z of layout.zoneTiles) {
        if (!ZONES.has(z.zone)) continue;
        if (!Number.isInteger(z.x) || !Number.isInteger(z.y)) continue;
        if (z.x < 0 || z.y < 0 || z.x >= cols || z.y >= rows) continue;
        const key = `${z.x},${z.y}`;
        if (seen.has(key)) continue;
        seen.add(key);
        zoneTiles.push(z);
    }

    const walkable: boolean[][] = Array.from({ length: rows }, () =>
        Array.from({ length: cols }, () => false),
    );
    for (const z of zoneTiles) walkable[z.y][z.x] = true;

    const workTiles = zoneTiles.filter((z: LayoutZoneTile) => z.zone === 'work');
    const restTiles = zoneTiles.filter((z: LayoutZoneTile) => z.zone === 'rest');
    const teamWorkTiles = zoneTiles.filter((z: LayoutZoneTile) => z.zone === 'team_work');

    const agentSlots: AgentSlot[] = workTiles.map((z: LayoutZoneTile, i: number) => ({
        id: `slot_${i}`,
        agentId: null,
        deskX: z.x,
        deskY: z.y,
        standX: z.x,
        standY: z.y,
    }));

    const restZones = restTiles.map((z: LayoutZoneTile, i: number) => ({
        id: `rest_${i}`,
        type: 'sofa' as const,
        x: z.x,
        y: z.y,
        capacity: 1,
        animType: z.animType,
        facing: z.facing,
    }));

    // A team work spot is a meeting chair claimed for the duration of a task, so
    // it is its own list - never a rest spot (a body must not wander onto it).
    const teamWorkZones = teamWorkTiles.map((z: LayoutZoneTile, i: number) => ({
        id: `team_${i}`,
        x: z.x,
        y: z.y,
        animType: z.animType ?? 'sit',
        facing: z.facing,
    }));

    const tiles = Array.from({ length: rows }, () =>
        Array.from({ length: cols }, () => ({ type: 'floor' as const })),
    );

    return {
        cols,
        rows,
        tiles,
        props: [],
        agentSlots,
        restZones,
        teamWorkZones,
        walkableMask: walkable,
        bgColor: '#1e1e2e',
        floorColor: '#374151',
        wallColor: '#4b5563',
        // Store the sanitized zone list so agentSlots indices always line up
        // with customLayout.zoneTiles when the preview draws each agent.
        customLayout: { ...layout, zoneTiles },
    };
}

// ── Browser download helpers ─────────────────────────────────────────────────
const pad2 = (n: number) => String(n).padStart(2, '0');

function fileStamp(): string {
    const d = new Date();
    return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
}

function slug(value: string): string {
    const cleaned = value.trim().replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
    return cleaned === '' ? 'working-area' : cleaned;
}

export function buildLayoutFilename(layout: Pick<CustomLayout, 'cols' | 'rows'>): string {
    return `layout-${layout.cols}x${layout.rows}-${fileStamp()}.json`;
}

export function buildWorkingAreaFilename(code: string): string {
    return `${slug(code)}-working-area-${fileStamp()}.json`;
}

export function downloadJson(filename: string, text: string): void {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
}
