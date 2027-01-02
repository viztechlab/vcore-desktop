import { useCommittedRef } from '../lib/use-committed-ref';
import { sortedCopy } from '../lib/array-order';
import {vcoreApi} from '../lib/api';
import {useStudio, useToast, AppDialog, api,sceneUsers} from './StudioContext';

import {Combobox,type ComboboxOption} from '../components/ui/Combobox';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AreaStack, isSingleArea } from './AreaStack';
import { FloorDesigner } from './FloorDesigner';
import { assemble, buildOffice, capacity, createOfficePainter, levels } from './office-building';
import { generateScene, type SceneDescriptor, type AgentSlot, type RestZone, type TeamWorkZone } from './pixel-scene';
import {
    RESIDENT_SCALE, RESIDENT_TILE, blitWorld, drawResidentOverlays, drawResidentSprite, residentsInDepthOrder,
    type ResidentVisualState, type SceneView,
} from './pixel-resident';
import { AvatarAnimator, paletteFromNameV3, EMOTE_GROUPS, type AnimationName } from '../lib/pixel-avatar';
import CustomLayoutEditor, { type CustomLayout, type LayoutZoneTile } from './CustomLayoutEditor';
import { drawZoneDebug } from './pixel-office-debug';
import {
    buildWorkingAreaFilename,
    customLayoutToScene,
    downloadJson,
    parseWorkingAreaFile,
    serializeWorkingAreaFile,
    type ImportedWorkingArea,
    type WorkingAreaScene,
} from './working-area-io';
import { DEFAULT_BEHAVIOR_CONFIG, type AgentBehaviorConfig } from './agent-behavior';
import {
    Zap, Palette, Save, Settings, Shuffle, RotateCcw, FolderOpen, Download, Upload, Copy, Search,
    Minus, Plus, Scan, UserRound, Armchair, Users, DoorOpen, SlidersHorizontal, Paintbrush,
} from 'lucide-react';

function randomBetween(min: number, max: number) {
    return min + Math.random() * (max - min);
}

type AgentRow = { id: string; code: string; name: string; avatarId?: string | null };
type AvatarStoredRow = { id: string; paletteJson: string | null };
/** A Cowork assistant that can occupy a work slot (chat persona, not an agent). */
type AssistantRow = { id: string; code: string; name: string; agentAvatarId?: string | null };
/**
 * A real person who can occupy a work slot. Every active user is listed: a
 * scene avatar is OPTIONAL, and one who never picked it is drawn with the
 * default look derived from the name (`paletteJson` is null for them).
 */
type UserRow = { id: string; username: string; name: string; paletteJson: string | null; isSelf?: boolean };
type WorkingAreaRow = {
    id: string; code: string; name: string; isDefault: boolean; capacity: number;
    sceneJson: string; previewPath: string | null;
    /** GENERAL = Mission Control office (admin). PRIVATE = a scene rooms copy. */
    type?: 'GENERAL' | 'PRIVATE' | string;
    /** How many rooms were built from this area (read-only hint). */
    usedByRooms?: number;
    slots: { id: string; slotIndex: number; agentId: string | null; assistantId: string | null; userId: string | null }[];
    /**
     * Ownership, decided by the API. The DEFAULT room is visible to everyone
     * (it is the office every user lands in) but only its owner or an admin may
     * change it; any other room is built-in or private to its owner.
     */
    isBuiltin?: boolean; isOwner?: boolean; ownerName?: string | null; canManage?: boolean;
};

/**
 * A slot assignment is a single string so the dropdown, the export file and the
 * preview all move one value around: `agent:<id>`, `assistant:<id>` or
 * `user:<id>`. A bare id is read as an agent, which keeps files exported before
 * these features working.
 */
const AGENT_PREFIX = 'agent:';
const ASSISTANT_PREFIX = 'assistant:';
const USER_PREFIX = 'user:';
/** Picker-only value: picking it empties the seat ('' would render the option
 *  as the selected label instead of the workstation placeholder). */
const SLOT_UNASSIGNED = '__unassigned__';
/** Scene Settings width; the divider resets to this on a double-click. */
const SPLIT_DEFAULT_PX = 340;
type SlotOccupant = { kind: 'agent' | 'assistant' | 'user'; id: string };

function parseOccupant(value: string | null | undefined): SlotOccupant | null {
    if (!value) return null;
    const sep = value.indexOf(':');
    if (sep < 0) return { kind: 'agent', id: value };
    const kind = value.slice(0, sep);
    return {
        kind: kind === 'assistant' ? 'assistant' : kind === 'user' ? 'user' : 'agent',
        id: value.slice(sep + 1),
    };
}

/** API slot rows: exactly one occupant per slot, the other side is null. */
function buildSlotPayload(assignments: Record<number, string | null>) {
    return Object.entries(assignments).map(([idx, value]) => {
        const occupant = parseOccupant(value);
        return {
            slotIndex: Number(idx),
            agentId: occupant?.kind === 'agent' ? occupant.id : null,
            assistantId: occupant?.kind === 'assistant' ? occupant.id : null,
            userId: occupant?.kind === 'user' ? occupant.id : null,
        };
    });
}

/** Code as the API stores it, so "main office" and "MAIN_OFFICE" are one value. */
function normalizeAreaCode(code: string) {
    return code.trim().toUpperCase().replace(/\s+/g, '_');
}

/**
 * JSON with sorted keys, so two objects built in a different order compare
 * equal. The unsaved-changes check compares a working area against the copy it
 * was loaded from, and key order differs between a payload this page built and
 * one written by another code path - a plain JSON.stringify would report every
 * area as dirty the moment it opened.
 */
function stableStringify(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).filter((key) => obj[key] !== undefined);
    keys.sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`).join(',')}}`;
}

/**
 * Everything `handleSave` would send, as comparable strings. The scene part is
 * built the same way the payload builds `sceneJson`, so an area that was just
 * loaded and one that was just saved produce the same text.
 */
function sceneSignature(scene: SceneDescriptor | null, behaviorConfigs: Record<number, Partial<AgentBehaviorConfig>>) {
    if (!scene) return 'null';
    return stableStringify({
        ...scene,
        tiles: scene.tiles,
        walkableMask: scene.walkableMask,
        behaviorConfigs: behaviorConfigs ?? {},
    });
}

function slotSignature(assignments: Record<number, string | null>) {
    const rows = Object.entries(assignments).map(([index, value]) => {
        const occupant = parseOccupant(value);
        return { index: Number(index), kind: occupant?.kind ?? null, id: occupant?.id ?? null };
    });
    rows.sort((a, b) => a.index - b.index);
    return stableStringify(rows);
}

function composeSignature(
    code: string, name: string, isDefault: boolean, type: string,
    sceneSig: string, slotSig: string,
) {
    return [normalizeAreaCode(code), name.trim(), isDefault ? '1' : '0', type, sceneSig, slotSig].join('|~|');
}

/**
 * `/setup/working-areas/<id>/edit`
 *
 * The row id, not the code: a code is only unique per owner, so two users may
 * both own a "MAIN_OFFICE" and the admin's list holds every area - a code in the
 * URL would then open whichever one came first.
 */
function areaEditPath(id: string) {
    return `/setup/working-areas/${encodeURIComponent(id)}/edit`;
}

/**
 * Legacy `/api/sprites/file/<name>` sprite URLs (written before the tiles moved
 * to static assets) are rewritten in place. Mutates the layout it is given.
 */
function migrateLegacySpritePaths(layout: CustomLayout) {
    layout.layers?.forEach((layer) => {
        if (layer.spriteSrc.startsWith('/api/sprites/file/')) {
            layer.spriteSrc = `/sprites/${layer.spriteSrc.split('/').pop()}`;
        }
        layer.tiles.flat().forEach((tile) => {
            if (tile?.spriteSrc && tile.spriteSrc.startsWith('/api/sprites/file/')) {
                tile.spriteSrc = `/sprites/${tile.spriteSrc.split('/').pop()}`;
            }
        });
    });
}

function isWallTile(sc: SceneDescriptor, x: number, y: number) {
    const type = sc.tiles[y]?.[x]?.type;
    return type === 'wall_h' || type === 'wall_v' || type === 'wall_corner';
}


/**
 * Setup > Working Areas.
 *
 * `areaId` is the row id taken from `/setup/working-areas/<id>/edit`. The route
 * exists so a refresh (or a shared link) lands back on the area you were editing
 * instead of an empty canvas; the base path stays the "new area" editor. Both
 * routes render this component and it decides from the id alone.
 */
export default function WorkingAreaEditor({ areaId, self,onDirty }: { areaId?: string; self?:string; onDirty:(value:boolean)=>void }) {
    const toast = useToast();
    const { confirmAsync, router, isAdmin } = useStudio();


    const [agents] = useState<AgentRow[]>([]);
    const [assistants, setAssistants] = useState<AssistantRow[]>([]);
    const [users, setUsers] = useState<UserRow[]>([]);
    const [areas, setAreas] = useState<WorkingAreaRow[]>([]);
    const [areasLoaded, setAreasLoaded] = useState(false);
    const [avatarMap, setAvatarMap] = useState<Map<string, AvatarStoredRow>>(new Map());
    const [agentCount, setAgentCount] = useState(10);
    const [areaCode, setAreaCode] = useState('');
    const [areaName, setAreaName] = useState('');
    const [isDefault, setIsDefault] = useState(false);
    /**
     * GENERAL = the office shown in Mission Control Visual (admin managed, and
     * it cannot become a room). PRIVATE = a scene a user builds and turns into
     * one or more rooms in Cowork > Rooms.
     */
    const [areaType, setAreaType] = useState<'GENERAL' | 'PRIVATE'>('PRIVATE');
    const [inspectorTab, setInspectorTab] = useState<'design' | 'seats'>('design');
    const [saving, setSaving] = useState(false);
    const [selectedAreaId, setSelectedAreaId] = useState<string | null>(null);
    const [pickerOpen, setPickerOpen] = useState(false);
    const [slotAssignments, setSlotAssignments] = useState<Record<number, string | null>>({});
    // Per-slot agent behavior config (overrides defaults in mission-control-visual)
    const [behaviorConfigs, setBehaviorConfigs] = useState<Record<number, Partial<AgentBehaviorConfig>>>({});
    // Which slot has expanded behavior panel
    const [expandedBehavior, setExpandedBehavior] = useState<number | null>(null);
    const [building, setBuilding] = useState<SceneDescriptor | null>(null);
    const [floorIndex, setFloorIndex] = useState(0);
    const [stackDraft, setStackDraft] = useState<string[] | null>(null);
    const sources = useMemo(() => areas.filter(a => a.id !== selectedAreaId && a.type === areaType
        && (areaType === 'GENERAL' || a.isOwner) && isSingleArea(a)), [areas, selectedAreaId, areaType]);
    const floors = useMemo(() => building ? levels(building) : [], [building]);
    const active = Math.min(floorIndex, Math.max(0, floors.length - 1));
    const scene = floors[active] ?? null;
    const offset = floors.slice(0, active).reduce((sum, f) => sum + f.agentSlots.length, 0);
    function setScene(root: SceneDescriptor) {
        setStackDraft(null);
        setFloorIndex(0);
        setBuilding(root);
    }
    function paint(next: SceneDescriptor) {
        setBuilding(assemble(floors.map((f, i) => i === active ? next : f)));
    }

    // Seats have building-wide indices. Preserve both assignment and behavior
    // through an insertion, deletion or rebuild anywhere in the stack.
    function remap(indices: number[]) {
        const assignments: typeof slotAssignments = {};
        const configs: typeof behaviorConfigs = {};
        indices.forEach((old, i) => {
            assignments[i] = slotAssignments[old] ?? null;
            if (behaviorConfigs[old]) configs[i] = behaviorConfigs[old];
        });
        setSlotAssignments(assignments);
        setBehaviorConfigs(configs);
    }

    async function replaceFloors(next: SceneDescriptor[], index: number, reset = false) {
        if ((reset || next[index].tiles !== floors[index].tiles) && !await confirmAsync({
            title: 'Replace this design?',
            message: next[index].tiles === floors[index].tiles
                ? 'Apply the new styling while keeping the painted zones and desks?'
                : 'Painted zones will reset. Removed desks lose their assignments. Save to publish the changes.',
        })) return;
        pushZoneUndo();
        if (reset || next[index].agentSlots.length !== floors[index].agentSlots.length) {
            remap(Array.from({ length: capacity(assemble(next)) }, (_, i) => i));
        }
        if (reset && !areaName.trim() && next[0].studio) setAreaName(next[0].studio.name);
        setScene(next.length === 1 ? next[0] : assemble(next));
    }

    async function composeStack() {
        if (!stackDraft) return;
        const next: SceneDescriptor[] = [];
        const configs: typeof behaviorConfigs = {};
        const assignments: typeof slotAssignments = {};
        const seated = new Set<string>();
        let count = 0;
        for (const id of stackDraft) {
            const area = sources.find(a => a.id === id);
            if (!area) return toast.error('Choose an area for each floor.');
            const floor = JSON.parse(area.sceneJson) as WorkingAreaScene;
            if (!floor.agentSlots?.length) return toast.error('Every area needs at least one desk.');
            if (floor.customLayout) migrateLegacySpritePaths(floor.customLayout);
            floor.sourceArea = { id, name: area.name };
            for (let i = 0; i < floor.agentSlots.length; i++) {
                const slot = area.slots.find(s => s.slotIndex === i);
                const value = slot?.agentId ? AGENT_PREFIX + slot.agentId : slot?.assistantId ? ASSISTANT_PREFIX + slot.assistantId
                    : slot?.userId ? USER_PREFIX + slot.userId : null;
                assignments[count] = value && !seated.has(value) ? value : null;
                if (value) seated.add(value);
                if (floor.behaviorConfigs?.[i]) configs[count] = floor.behaviorConfigs[i];
                count++;
            }
            delete floor.behaviorConfigs;
            delete floor.upperFloors;
            next.push(floor);
        }
        if (count > 100) return toast.error('Choose up to 100 seats.');
        if (!await confirmAsync({ title: 'Assemble ' + count + ' desks?',
            message: 'This replaces the draft with copies of the selected areas and their default seats. The original areas stay unchanged.' })) return;
        pushZoneUndo();
        setScene(assemble(next));
        setSlotAssignments(assignments);
        setBehaviorConfigs(configs);
        setLayoutMode('auto');
        setEditingLayout(null);
        setShowEditor(false);
        setZoneEdit(false);
    }

    const [highlightSlot, setHighlightSlot] = useState<string | undefined>(undefined);

    // -- Unsaved-changes tracking ---------------------------------------------
    /** Bumped by "+ New" to regenerate a blank scene at the same capacity. */
    const [sceneToken, setSceneToken] = useState(0);
    /** Signature of the state as it was loaded or last saved; null = not ready. */
    const [baselineSig, setBaselineSig] = useState<string | null>(null);
    /** Whatever the user types in the "Saved Working Areas" picker. */
    const [pickerQuery, setPickerQuery] = useState('');
    /**
     * ADMIN only, OFF by default: the picker lists YOUR areas. Turning it on
     * asks the API for EVERY area (`scope` is dropped) - built-in and the
     * shared default included - which is support work, not the daily view.
     * Never persisted: every visit starts on "mine".
     */


    /** Area id already applied from the URL, so loading it does not navigate again. */
    const appliedAreaIdRef = useRef<string | null>(null);

    // Custom layout mode
    const [layoutMode, setLayoutMode] = useState<'auto' | 'custom'>('auto');
    const [showEditor, setShowEditor] = useState(false);
    const [editingLayout, setEditingLayout] = useState<CustomLayout | null>(null);
    // Incremented each time we load a layout for editing  -  forces CustomLayoutEditor to fully remount
    const [editorKey, setEditorKey] = useState(0);
    // Hidden file input used by the "Import Area" button
    const areaFileInputRef = useRef<HTMLInputElement>(null);

    /**
     * Zone overlay on the live preview: off, everything, or one layer. Drawn in
     * screen space over the projected scene (`drawZoneDebug`), for the generated
     * office AND a custom layout, so the walk area the pathfinder uses, the work
     * seats, the stand points and the rest spots are visible while tuning.
     */
    const [activeZoneTab, setActiveZoneTab] = useState<'none' | 'all' | 'walk' | 'work' | 'rest' | 'team'>('none');
    const activeZoneTabRef = useRef<'none' | 'all' | 'walk' | 'work' | 'rest' | 'team'>('none');
    useEffect(() => { activeZoneTabRef.current = activeZoneTab; }, [activeZoneTab]);

    /**
     * Zone editing on the live preview. The generated office keeps its zones in
     * the SCENE (`agentSlots`, `restZones`, `walkableMask`), so painting here
     * edits the scene itself and Save persists it through `sceneJson`.
     *
     * AUTO ONLY. A custom layout owns its zones in `layout.zoneTiles`, and its
     * save path rebuilds the whole scene from the layout
     * (`customLayoutToScene`), so anything painted into the scene here would be
     * discarded on the next load. Those zones are edited in the layout editor.
     */
    const canEditZones = layoutMode !== 'custom' && !(scene as { customLayout?: unknown } | null)?.customLayout;
    const [zoneEdit, setZoneEdit] = useState(false);
    const zoneEditRef = useRef(false);
    useEffect(() => { zoneEditRef.current = zoneEdit; }, [zoneEdit]);
    const [zoneBrush, setZoneBrush] = useState<'walk' | 'work' | 'rest' | 'team'>('walk');
    const [zoneFacing, setZoneFacing] = useState<'up' | 'down' | 'left' | 'right'>('up');
    const [zoneAnim, setZoneAnim] = useState<'sit' | 'idle' | 'sleeping'>('sit');
    /** One undo entry per STROKE, not per tile: a drag paints many tiles. */
    const zoneUndoRef = useRef<Array<{ scene: SceneDescriptor; assignments: Record<number, string | null>; configs: typeof behaviorConfigs; floor: number }>>([]);
    const zoneRedoRef = useRef<Array<{ scene: SceneDescriptor; assignments: Record<number, string | null>; configs: typeof behaviorConfigs; floor: number }>>([]);
    const zoneStrokeRef = useRef(false);
    /** Latest scene + assignments, so a keyboard shortcut never reads a stale render. */
    const zoneStateRef = useRef<{ scene: SceneDescriptor | null; assignments: Record<number, string | null>; configs: typeof behaviorConfigs; floor: number }>({ scene: null, assignments: {}, configs: {}, floor: 0 });
    const [zoneUndoDepth, setZoneUndoDepth] = useState(0);
    const [zoneRedoDepth, setZoneRedoDepth] = useState(0);
    useEffect(() => {
        zoneStateRef.current = { scene: building, assignments: slotAssignments, configs: behaviorConfigs, floor: active };
    }, [building, slotAssignments, behaviorConfigs, active]);

    // Canvas zoom / pan
    const [viewTransform, setViewTransform] = useState({ zoom: 1, pan: { x: 0, y: 0 } });
    /** True while the scene is being dragged - the cursor shows a closed hand. */
    const [isPanning, setIsPanning] = useState(false);
    /** Pointer position + pan at the moment the drag started. */
    const panDragRef = useRef<{ mx: number; my: number; px: number; py: number } | null>(null);
    const zoomRef = useRef(1);
    const panRef = useRef({ x: 0, y: 0 });
    const viewportRef = useRef<HTMLDivElement>(null);
    const fitToScreenRef = useRef<() => void>(() => { });

    // Resizable left/right split
    const [splitWidthPx, setSplitWidthPx] = useState(SPLIT_DEFAULT_PX);
    /** True while the divider is being dragged - the line stays accent. */
    const [isResizing, setIsResizing] = useState(false);
    const isResizingRef = useRef(false);
    const resizeStartXRef = useRef(0);
    const resizeStartWRef = useRef(SPLIT_DEFAULT_PX);

    const canvasRef = useRef<HTMLCanvasElement>(null);
    /** 1:1 scene, rendered offscreen then projected (same pipeline as the office). */
    const officePainter = React.useMemo(() => createOfficePainter(), []);
    const worldCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const rafRef = useRef<number>(0);
    const frameRef = useRef<number>(0);
    const lastRef = useRef<number>(0);
    const avatarMapRef = useRef<Map<string, AvatarStoredRow>>(new Map());
    // Holds pending scene+assignments when loading an edit, to survive the agentCount effect
    const editLoadRef = useRef<{ sc: SceneDescriptor; assignments: Record<number, string | null> } | null>(null);

    useEffect(() => { avatarMapRef.current = avatarMap; }, [avatarMap]);

    const initLoadersRef = useCommittedRef({ loadAssistants, loadUsers, loadAreas, loadAvatars });
    useEffect(() => {
        const { loadAssistants: la, loadUsers: lu, loadAreas: lar, loadAvatars: lav } = initLoadersRef.current;
        la(); lu(); lar(); lav();
    }, [initLoadersRef]);

    // -- Unsaved changes ------------------------------------------------------
    //
    // Everything Save would send, split in two so typing a name does not
    // re-serialise the whole scene: the scene part only moves when the layout
    // does, the seat part only when a seat does.
    const sceneSig = useMemo(() => sceneSignature(building, behaviorConfigs), [building, behaviorConfigs]);
    const slotSig = useMemo(() => slotSignature(slotAssignments), [slotAssignments]);
    const currentSig = composeSignature(areaCode, areaName, isDefault, areaType, sceneSig, slotSig);
    /** True when the form holds something that was never saved. */
    const dirty = showEditor || (baselineSig !== null && currentSig !== baselineSig);
    useEffect(()=>{onDirty(dirty);return ()=>onDirty(false)},[dirty,onDirty]);
    /** The picker list, narrowed by its search box (name, code, type or owner). */
    const pickerAreas = useMemo(() => {
        const q = pickerQuery.trim().toLowerCase();
        if (!q) return areas;
        return areas.filter(area =>
            area.name.toLowerCase().includes(q)
            || area.code.toLowerCase().includes(q)
            || (area.type ?? '').toLowerCase().includes(q)
            // An administrator sees everybody's areas, so the OWNER is part of
            // how you find one ("show me usernas' rooms").
            || (area.ownerName ?? '').toLowerCase().includes(q));
    }, [areas, pickerQuery]);

    const blankBaselineRef = useCommittedRef({ areaCode, areaName, isDefault, areaType, behaviorConfigs });
    // Re-generate scene whenever agent count changes.
    // If editLoadRef has data (from loadAreaIntoEditor), use that instead of resetting.
    useEffect(() => {
        const pending = editLoadRef.current;
        if (pending) {
            editLoadRef.current = null;
            setScene(pending.sc);
            setSlotAssignments(pending.assignments);
            return;
        }
        const s = buildOffice(agentCount);
        setScene(s);
        const initial: Record<number, string | null> = {};
        for (let i = 0; i < capacity(s); i++) initial[i] = null;
        setSlotAssignments(initial);
        // A freshly generated scene IS the baseline, but ONLY while the form is
        // still blank: regenerating for the capacity slider must not silently
        // bless a half-typed new area. A loaded area sets its own baseline in
        // loadAreaIntoEditor, from the row it came from.
        const meta = blankBaselineRef.current;
        if (!meta.areaCode.trim() && !meta.areaName.trim()) {
            setBaselineSig(composeSignature(
                meta.areaCode, meta.areaName, meta.isDefault, meta.areaType,
                sceneSignature(s, meta.behaviorConfigs), slotSignature(initial),
            ));
        }
    }, [agentCount, sceneToken, blankBaselineRef]);

    // -- Leave guard ----------------------------------------------------------
    //
    // A refresh or a tab close gets the browser's own "Leave site?" dialog - the
    // only thing a page is allowed to ask there. An in-app link is caught in the
    // capture phase, before Next's <Link> handler runs, so Cancel really cancels
    // instead of navigating underneath an open dialog.
    useEffect(() => {
        if (!dirty) return;
        const onBeforeUnload = (event: BeforeUnloadEvent) => {
            event.preventDefault();
            event.returnValue = '';
        };
        const onClick = (event: MouseEvent) => {
            if (event.defaultPrevented || event.button !== 0
                || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            const target = event.target as HTMLElement | null;
            const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
            if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
            const href = anchor.getAttribute('href') ?? '';
            if (!href || href.startsWith('#')) return;
            const url = new URL(anchor.href, window.location.href);
            if (url.origin !== window.location.origin) return;
            if (url.pathname === window.location.pathname && url.search === window.location.search) return;
            event.preventDefault();
            event.stopPropagation();
            void confirmAsync({
                title: 'Unsaved changes',
                message: 'This working area has changes that were never saved. Leave and discard them?',
                destructive: true,
            }).then((ok) => { if (ok) router.push(url.pathname + url.search); });
        };
        window.addEventListener('beforeunload', onBeforeUnload);
        document.addEventListener('click', onClick, true);
        return () => {
            window.removeEventListener('beforeunload', onBeforeUnload);
            document.removeEventListener('click', onClick, true);
        };
    }, [dirty, confirmAsync, router]);

    const loadAreaIntoEditorRef = useCommittedRef(loadAreaIntoEditor);
    const toastRef = useCommittedRef(toast);
    const routerRef = useCommittedRef(router);
    // -- Area id from /setup/working-areas/<id>/edit --------------------------
    //
    // The area list is the authority: an id that is gone (deleted elsewhere, or
    // an older link) sends the user back to the picker instead of leaving an
    // empty canvas under a URL that promises an area.
    useEffect(() => {
        if (!areaId || !areasLoaded) return;
        const wanted = decodeURIComponent(areaId);
        if (appliedAreaIdRef.current === wanted) return;
        appliedAreaIdRef.current = wanted;
        const loadIntoRef = loadAreaIntoEditorRef;
        const match = areas.find((area) => area.id === wanted);
        if (!match) {
            // Not in the current scope is NOT the same as gone: the list opens
            // on your own areas, so a link to somebody else's office (an
            // administrator following a room) has to read that one row before
            // calling it missing. The API is the judge of who may open it.
            void (async () => {
                try {
                    const row = (await api.get(`/agent-visual/working-areas/${wanted}`)) as WorkingAreaRow;
                    if (!row?.sceneJson) throw new Error('not found');
                    void loadIntoRef.current(row, { navigate: false });
                } catch {
                    toastRef.current.error('The working area in this link no longer exists.');
                    routerRef.current.replace('/setup/working-areas');
                }
            })();
            return;
        }
        void loadIntoRef.current(match, { navigate: false });
    }, [areaId, areas, areasLoaded, loadAreaIntoEditorRef, toastRef, routerRef]);

    // image cache refs for sprite sheets (used in custom mode preview)
    const spriteImgCache = useRef<Record<string, HTMLImageElement | null>>({});

    // Global mouse handlers for the resizable panel divider
    useEffect(() => {
        const onMove = (e: MouseEvent) => {
            if (!isResizingRef.current) return;
            const newW = resizeStartWRef.current + (e.clientX - resizeStartXRef.current);
            setSplitWidthPx(Math.max(260, Math.min(520, newW)));
        };
        const onUp = () => {
            if (isResizingRef.current) {
                isResizingRef.current = false;
                setIsResizing(false);
                document.body.style.userSelect = '';
                document.body.style.cursor = '';
                setTimeout(() => fitToScreenRef.current(), 50);
            }
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
        return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
    }, []);

    // -- Scene render loop ----------------------------------------------------
    /**
     * Who sits in a slot, as a name plus the palette to draw: an agent with its
     * assigned avatar, a Cowork assistant with its scene avatar, or a user
     * wearing the avatar they picked on their profile. All three fall back to a
     * palette derived from the name when they have no pixel avatar yet.
     */
    const resolveSlotOccupant = useCallback((value: string | null) => {
        const occupant = parseOccupant(value);
        if (!occupant) return null;
        const assistant = occupant.kind === 'assistant' ? assistants.find(a => a.id === occupant.id) : null;
        const agent = occupant.kind === 'agent' ? agents.find(a => a.id === occupant.id) : null;
        const user = occupant.kind === 'user' ? users.find(u => u.id === occupant.id) : null;
        const name = assistant?.name ?? agent?.name ?? user?.name;
        if (!name) return null;
        // v3 is the default look: a member with no pixel avatar gets a stable
        // v3 preset derived from its NAME, so two unassigned agents never share
        // the same face.
        let palette = paletteFromNameV3(name);
        // A person wears THEIR avatar. The palette travels in the seat list
        // because an avatar row is private to its owner.
        if (user?.paletteJson) {
            try { palette = JSON.parse(user.paletteJson); } catch { /* keep the default */ }
        }
        const avatarId = assistant?.agentAvatarId ?? agent?.avatarId;
        if (avatarId) {
            const stored = avatarMapRef.current.get(avatarId);
            if (stored?.paletteJson) {
                try { palette = JSON.parse(stored.paletteJson); } catch { /* keep the default */ }
            }
        }
        return { kind: occupant.kind, name, palette };
    }, [agents, assistants, users]);

    /**
     * Options for the seat picker: agents, then Cowork assistants, then people,
     * each under its own Combobox group caption. "Unassigned" stays headerless
     * at the top so clearing a seat is always the first row.
     *
     * A PRIVATE area may only seat the signed-in user: other people join a ROOM
     * and are placed by the room (invite or join, then auto-seat), never pasted
     * into a scene default. An ADMIN follows the same rule - being an
     * administrator does not put somebody else in a private room. General areas
     * are the office and may seat anybody.
     *
     * Reads the LIVE type toggle, not the saved row: switching Type to Private
     * has to hide other people immediately, or the save fails the API rule.
     */
    const selectedArea = areas.find(a => a.id === selectedAreaId) ?? null;
    const seatUsers = areaType === 'GENERAL' ? users : users.filter(u => u.isSelf);

    /**
     * Switching an area to PRIVATE makes it a room scene, and a room scene seats
     * only its owner: anybody else already in a slot is cleared here, because the
     * API refuses such a save outright and a silent 400 is a worse teacher.
     * People join through a ROOM instead, which is the whole point of the split.
     */
    function changeAreaType(next: 'GENERAL' | 'PRIVATE') {
        setAreaType(next);
        if (next !== 'PRIVATE') return;
        const nextAssignments: Record<number, string | null> = { ...slotAssignments };
        let freed = 0;
        for (const [index, value] of Object.entries(nextAssignments)) {
            const occupant = parseOccupant(value);
            if (occupant?.kind !== 'user') continue;
            if (users.some(u => u.id === occupant.id && u.isSelf)) continue;
            nextAssignments[Number(index)] = null;
            freed++;
        }
        if (!freed) return;
        setSlotAssignments(nextAssignments);
        toast.info(`${freed} seat(s) cleared: a private area can only seat you. Invite people to a room instead.`);
    }
    const slotOccupantOptions = useMemo<ComboboxOption[]>(() => [
        { value: SLOT_UNASSIGNED, label: 'Unassigned' },
        ...agents.map(a => ({ value: `${AGENT_PREFIX}${a.id}`, label: `${a.name} (${a.code})`, group: 'AI Agents' })),
        ...assistants.map(a => ({ value: `${ASSISTANT_PREFIX}${a.id}`, label: a.name, group: 'Cowork Assistants' })),
        ...seatUsers.map(u => ({ value: `${USER_PREFIX}${u.id}`, label: `${u.name} (${u.username})`, group: 'Users' })),
    ], [agents, assistants, seatUsers]);

    useEffect(() => {
        // In custom mode, don't run the loop until a layout has been saved from the editor
        if (!scene) return;
        if (layoutMode === 'custom' && !editingLayout) return;
        const SCALE = RESIDENT_SCALE;
        const T = RESIDENT_TILE;
        const SPRITE = 32; // sprite sheet tile size
        /** Which painter anchors the sprite: the layout actually on screen. */
        const layoutNow: 'auto' | 'custom' = (scene as any).customLayout ? 'custom' : 'auto';

        /**
         * One seat, as the SHARED painter wants it.
         *
         * The office (Mission Control Visual) and this preview now draw a
         * resident with the same `drawResidentSprite` and `drawResidentOverlay`,
         * fed by this structural state: the preview has no runs, presence or
         * chatter, so those fields are inert - what matters is that the body and
         * the NAMEPLATE come from one implementation. Built per frame because
         * the animator's frame is what moves the sprite.
         */
        const residentAt = (slot: AgentSlot, i: number): ResidentVisualState | null => {
            const occupant = resolveSlotOccupant(slotAssignments[offset + i] ?? null);
            if (!occupant) return null;
            const palette = occupant.palette;
            const animator = new AvatarAnimator(palette);
            animator.frame = frameRef.current % 4;
            if (layoutNow === 'custom') {
                const workTiles = ((scene as any).customLayout as CustomLayout).zoneTiles
                    .filter((z: LayoutZoneTile) => z.zone === 'work');
                const zt: LayoutZoneTile | undefined = workTiles[i];
                const aType = zt?.animType ?? 'sit';
                const fDir = zt?.facing ?? 'down';
                animator.anim = (aType === 'sit' ? `sit_${fDir}` : (fDir === 'down' ? 'idle' : `idle_${fDir}`)) as AnimationName;
            } else {
                animator.anim = 'idle';
            }
            return {
                agentId: `slot-${i}`,
                name: occupant?.name ?? '',
                kind: occupant?.kind,
                palette,
                animator,
                x: slot.standX,
                y: slot.standY,
                isRunning: false,
                showLabel: !!occupant,
                bubble: null,
            };
        };

        const loop = (ts: number) => {
            lastRef.current = ts;
            frameRef.current = Math.floor(ts / 250) % 4;

            const canvas = canvasRef.current;
            const viewport = viewportRef.current;
            if (canvas && viewport) {
                const dpr = Math.min(2, window.devicePixelRatio || 1);
                const worldW = scene.cols * T;
                const worldH = scene.rows * T;
                // One resident per seat, built once and used by BOTH passes so
                // the body and the plate can never disagree about where a seat
                // is or which animation it plays.
                const residents = scene.agentSlots
                    .map((slot, i) => residentAt(slot, i))
                    .filter((r): r is ResidentVisualState => r !== null);

                // -- Pass 1: the scene at 1:1, offscreen ----------------------
                //
                // The same pipeline as Mission Control Visual: build the world
                // first, then project it once. Painting straight into a
                // CSS-scaled canvas is what turned every label into a magnified
                // bitmap - the blurry name this preview used to show.
                const world = worldCanvasRef.current ?? (worldCanvasRef.current = document.createElement('canvas'));
                if (world.width !== worldW || world.height !== worldH) {
                    world.width = worldW;
                    world.height = worldH;
                }
                const ctx = world.getContext('2d')!;
                ctx.setTransform(1, 0, 0, 1, 0, 0);
                ctx.imageSmoothingEnabled = false;
                ctx.clearRect(0, 0, worldW, worldH);

                // -- Custom layout render ----------------------------------
                const anyScene = scene as any;
                if (anyScene.customLayout) {
                    const layout: CustomLayout = anyScene.customLayout;
                    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--bg-code').trim() || '#101113';
                    ctx.fillRect(0, 0, worldW, worldH);

                    // Preload any missing sprite images
                    const getImg = (src: string): HTMLImageElement | null => {
                        // Sprites are static assets under apps/web/public/sprites/ -
                        // served directly by Next.js at /sprites/*.png.
                        const finalSrc = layout.sheets?.find(sheet => sheet.src === src)?.png ?? src;

                        if (!(finalSrc in spriteImgCache.current)) {
                            const img = new Image();
                            img.addEventListener('load', () => { spriteImgCache.current[finalSrc] = img; });
                            img.src = finalSrc;
                            spriteImgCache.current[finalSrc] = null; // placeholder to avoid re-create
                        }
                        return spriteImgCache.current[finalSrc];
                    };

                    // Depth order: the resident nearer the bottom of the room is
                    // painted last, so a body covers the one behind it.
                    const drawSeats = () => residentsInDepthOrder(residents)
                        .forEach((r) => drawResidentSprite(ctx, r, null, 'custom'));

                    // Tile layers (sorted by order)
                    const sortedLayers = sortedCopy((layout.layers ?? []), (a, b) => a.order - b.order);
                    let agentsDrawn = false;

                    for (const layer of sortedLayers) {
                        // Draw agents at the correct layer order
                        if (!agentsDrawn && layer.order >= (layout.avatarLayerOrder ?? 2)) {
                            drawSeats();
                            agentsDrawn = true;
                        }
                        // Respect layer visibility toggle
                        if (layer.visible === false) continue;

                        const img = getImg(layer.spriteSrc);
                        for (let r = 0; r < layout.rows; r++) {
                            for (let c = 0; c < layout.cols; c++) {
                                const tile = layer.tiles[r]?.[c];
                                if (tile && img) {
                                    if (tile.flipH || tile.flipV) {
                                        ctx.save();
                                        ctx.translate(c * T + T / 2, r * T + T / 2);
                                        ctx.scale(tile.flipH ? -1 : 1, tile.flipV ? -1 : 1);
                                        ctx.drawImage(img, tile.spriteCol * SPRITE, tile.spriteRow * SPRITE, SPRITE, SPRITE, -T / 2, -T / 2, T, T);
                                        ctx.restore();
                                    } else {
                                        ctx.drawImage(img, tile.spriteCol * SPRITE, tile.spriteRow * SPRITE, SPRITE, SPRITE, c * T, r * T, T, T);
                                    }
                                }
                            }
                        }
                    }

                    // If not drawn yet (e.g. all layers have low order)
                    if (!agentsDrawn) {
                        drawSeats();
                    }

                } else {
                    // -- Auto layout render --------------------------------
                    officePainter(ctx, scene, SCALE, frameRef.current, highlightSlot);
                    // Same shared painter as the custom layout, with the AUTO
                    // anchor (a sprite stands ABOVE its tile) - mixing the two
                    // anchors is what once put the preview's residents a tile
                    // away from where the office drew them.
                    residentsInDepthOrder(residents)
                        .forEach((r) => drawResidentSprite(ctx, r, null, 'auto'));
                }

                // -- Pass 2: project the world, then draw the nameplates -----
                const vw = viewport.clientWidth;
                const vh = viewport.clientHeight;
                if (vw > 0 && vh > 0) {
                    const devW = Math.round(vw * dpr);
                    const devH = Math.round(vh * dpr);
                    if (canvas.width !== devW || canvas.height !== devH) {
                        canvas.width = devW;
                        canvas.height = devH;
                    }
                    const vctx = canvas.getContext('2d');
                    if (vctx) {
                        const view: SceneView = {
                            zoom: zoomRef.current,
                            panX: panRef.current.x,
                            panY: panRef.current.y,
                            dpr,
                        };
                        vctx.setTransform(1, 0, 0, 1, 0, 0);
                        vctx.clearRect(0, 0, canvas.width, canvas.height);
                        blitWorld(vctx, world, worldW, worldH, view);
                        // Zone overlay: the SAME walkableMask, slot anchors and
                        // rest spots the office runs, projected over the scene.
                        // In screen space, so it stays readable at any zoom and
                        // sits under the nameplates.
                        const zoneTab = activeZoneTabRef.current;
                        if (zoneTab !== 'none') {
                            const restPoints = layoutNow === 'custom' && (scene as any).customLayout
                                ? (((scene as any).customLayout.zoneTiles ?? []) as LayoutZoneTile[])
                                    .filter(t => t.zone === 'rest')
                                    .map(t => ({ x: t.x, y: t.y, facing: (t.facing ?? 'down') as 'up' | 'down' | 'left' | 'right' }))
                                : scene.restZones.map(z => ({ x: z.x, y: z.y, facing: (z.facing ?? 'down') as 'up' | 'down' | 'left' | 'right' }));
                            // Team work spots: the meeting chairs a team task pins
                            // its people to. Same source rule as the rest spots.
                            const teamPoints = layoutNow === 'custom' && (scene as any).customLayout
                                ? (((scene as any).customLayout.zoneTiles ?? []) as LayoutZoneTile[])
                                    .filter(t => t.zone === 'team_work')
                                    .map(t => ({ x: t.x, y: t.y, facing: (t.facing ?? 'down') as 'up' | 'down' | 'left' | 'right' }))
                                : (scene.teamWorkZones ?? []).map(z => ({ x: z.x, y: z.y, facing: (z.facing ?? 'down') as 'up' | 'down' | 'left' | 'right' }));
                            drawZoneDebug(
                                vctx, scene, view,
                                scene.agentSlots.map(a => ({ x: a.deskX, y: a.deskY, facing: a.facing ?? 'up' })),
                                scene.agentSlots.map(a => ({ x: a.standX, y: a.standY })),
                                restPoints,
                                teamPoints,
                                {
                                    walk: zoneTab === 'all' || zoneTab === 'walk',
                                    authoredWalk: zoneEditRef.current,
                                    work: zoneTab === 'all' || zoneTab === 'work',
                                    stand: zoneTab === 'all' || zoneTab === 'work',
                                    rest: zoneTab === 'all' || zoneTab === 'rest',
                                    teamWork: zoneTab === 'all' || zoneTab === 'team',
                                },
                            );
                        }
                        // Real text at 11 CSS px in SCREEN space - the same
                        // `drawResidentOverlays` the office uses, back-to-front
                        // depth order included (empty seats simply have no plate).
                        // A label painted into the 1:1 bitmap and then scaled up
                        // is exactly the blurry name this preview used to show.
                        drawResidentOverlays(
                            vctx, residents, layoutNow, true, view, 0,
                            (r) => r.showLabel,
                        );
                    }
                }
            }

            rafRef.current = requestAnimationFrame(loop);
        };
        rafRef.current = requestAnimationFrame(loop);
        return () => cancelAnimationFrame(rafRef.current);
    }, [scene, offset, slotAssignments, agents, assistants, resolveSlotOccupant, highlightSlot, layoutMode, editingLayout, activeZoneTab, officePainter]);

    // -- Canvas zoom / pan helpers --------------------------------------------
    const getClampedPan = useCallback((pan: { x: number; y: number }, zoom: number) => {
        const vp = viewportRef.current;
        if (!vp || !scene) return pan;
        const T = RESIDENT_TILE;
        const cw = scene.cols * T * zoom;
        const ch = scene.rows * T * zoom;
        const vw = vp.clientWidth;
        const vh = vp.clientHeight;
        let { x, y } = pan;
        if (cw <= vw) x = (vw - cw) / 2; else x = Math.max(vw - cw, Math.min(0, x));
        if (ch <= vh) y = (vh - ch) / 2; else y = Math.max(vh - ch, Math.min(0, y));
        return { x, y };
    }, [scene]);

    const fitToScreen = useCallback(() => {
        const vp = viewportRef.current;
        if (!vp || !scene) return;
        const T = RESIDENT_TILE;
        const vpW = vp.clientWidth;
        const vpH = vp.clientHeight;
        // A stage that has not been laid out yet reports 0 (or a sliver), and a
        // fit computed from that is garbage that then sticks. The ResizeObserver
        // below re-fits the moment the real size exists, so bailing here is
        // always safe - and it is why a refresh no longer lands off-centre.
        if (vpW < 60 || vpH < 60) return;
        const nativeW = scene.cols * T;
        const nativeH = scene.rows * T;
        const fitZoom = Math.min(vpW / nativeW, vpH / nativeH, 2);
        const newPan = {
            x: (vpW - nativeW * fitZoom) / 2,
            y: (vpH - nativeH * fitZoom) / 2,
        };
        zoomRef.current = fitZoom;
        panRef.current = newPan;
        setViewTransform({ zoom: fitZoom, pan: newPan });
    }, [scene]);

    useEffect(() => { fitToScreenRef.current = fitToScreen; }, [fitToScreen]);

    // Auto-fit whenever the scene changes or the edit mode switches.
    useEffect(() => {
        if (!scene) return;
        const id = window.setTimeout(() => fitToScreenRef.current(), 80);
        return () => window.clearTimeout(id);
    }, [scene, layoutMode]);

    // ...and whenever the STAGE changes size. A one-shot timeout on mount raced
    // the layout: on a refresh the left panel, the page scrollbar and the shell
    // settle at different moments, so the fit could be measured against a width
    // the stage no longer had - the scene then looked cropped and a manual fit
    // was the only cure. The observer fits on the first real size, then again
    // (debounced) after any resize, including a splitter drag.
    useEffect(() => {
        const vp = viewportRef.current;
        if (!vp || typeof ResizeObserver === 'undefined') return;
        let timer: number | null = null;
        let first = true;
        const observer = new ResizeObserver(() => {
            if (first) {
                first = false;
                requestAnimationFrame(() => fitToScreenRef.current());
                return;
            }
            if (timer !== null) window.clearTimeout(timer);
            timer = window.setTimeout(() => fitToScreenRef.current(), 120);
        });
        observer.observe(vp);
        return () => {
            observer.disconnect();
            if (timer !== null) window.clearTimeout(timer);
        };
        // Re-attached when the stage is replaced (the custom-mode placeholder
        // swaps it out) or when the scene is regenerated: the observer belongs
        // to ONE element, and a stale one would silently never fire again.
    }, [scene, layoutMode, editingLayout]);

    function handleZoomIn() {
        const newZoom = Math.min(4, zoomRef.current * 1.25);
        const newPan = getClampedPan(panRef.current, newZoom);
        zoomRef.current = newZoom;
        panRef.current = newPan;
        setViewTransform({ zoom: newZoom, pan: newPan });
    }
    function handleZoomOut() {
        const newZoom = Math.max(0.2, zoomRef.current / 1.25);
        const newPan = getClampedPan(panRef.current, newZoom);
        zoomRef.current = newZoom;
        panRef.current = newPan;
        setViewTransform({ zoom: newZoom, pan: newPan });
    }
    function handleResetView() { fitToScreen(); }

    // ── Drag to pan ──────────────────────────────────────────────────────────
    // The same model as Mission Control Visual's scene: press anywhere on the
    // stage and drag. The pan is clamped on every move, so the scene can never
    // be dragged out of the viewport (and a scene that fits is simply centred).
    // -- Zone editing on the live preview -------------------------------------
    //
    // Same gesture as the custom layout editor: left click applies the brush,
    // right click clears it, a drag paints a stroke. The canvas is PROJECTED
    // (pan/zoom inside the bitmap), so the tile comes from the pointer position.

    /** Scene tile under the pointer, or null when it lands outside the scene. */
    function previewTileAt(clientX: number, clientY: number) {
        const vp = viewportRef.current;
        if (!vp || !scene) return null;
        const rect = vp.getBoundingClientRect();
        const zoom = zoomRef.current || 1;
        const tx = Math.floor((clientX - rect.left - panRef.current.x) / zoom / RESIDENT_TILE);
        const ty = Math.floor((clientY - rect.top - panRef.current.y) / zoom / RESIDENT_TILE);
        if (tx < 0 || ty < 0 || tx >= scene.cols || ty >= scene.rows) return null;
        return { x: tx, y: ty };
    }


    function pushZoneUndo() {
        const current = zoneStateRef.current;
        if (!current.scene) return;
        const stack = zoneUndoRef.current;
        stack.push({ ...current, scene: current.scene });
        if (stack.length > 40) stack.shift();
        // A fresh edit is a new branch: the old redo path is gone.
        zoneRedoRef.current = [];
        setZoneRedoDepth(0);
        setZoneUndoDepth(stack.length);
    }

    function undoZoneEdit() {
        const current = zoneStateRef.current;
        const entry = zoneUndoRef.current.pop();
        setZoneUndoDepth(zoneUndoRef.current.length);
        if (!entry) return;
        if (current.scene) {
            zoneRedoRef.current.push({ ...current, scene: current.scene });
            if (zoneRedoRef.current.length > 40) zoneRedoRef.current.shift();
            setZoneRedoDepth(zoneRedoRef.current.length);
        }
        setStackDraft(null);
        setBuilding(entry.scene);
        setFloorIndex(entry.floor);
        setBehaviorConfigs(entry.configs);
        setSlotAssignments(entry.assignments);
    }

    function redoZoneEdit() {
        const current = zoneStateRef.current;
        const entry = zoneRedoRef.current.pop();
        setZoneRedoDepth(zoneRedoRef.current.length);
        if (!entry) return;
        if (current.scene) {
            zoneUndoRef.current.push({ ...current, scene: current.scene });
            if (zoneUndoRef.current.length > 40) zoneUndoRef.current.shift();
            setZoneUndoDepth(zoneUndoRef.current.length);
        }
        setStackDraft(null);
        setBuilding(entry.scene);
        setFloorIndex(entry.floor);
        setBehaviorConfigs(entry.configs);
        setSlotAssignments(entry.assignments);
    }

    /**
     * Ctrl+Z / Ctrl+Y over the zone edits - the same keys as the custom layout
     * editor. A text field keeps its own undo history, so the guard below leaves
     * the keystroke to the name/code inputs instead of rolling back a stroke.
     * The custom layout editor has its own history and its own listener, so this
     * one stands down while it is open (otherwise one press undoes both).
     */
    useEffect(() => {
        function onKeyDown(e: KeyboardEvent) {
            if (!(e.ctrlKey || e.metaKey)) return;
            const target = e.target as HTMLElement | null;
            const tag = target?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
            if (!e.shiftKey && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                undoZoneEdit();
                return;
            }
            if (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z')) {
                e.preventDefault();
                redoZoneEdit();
            }
        }
        // Custom layouts keep their own history in the layout editor, and their
        // zones are not editable here at all.
        if (showEditor || !canEditZones) return;
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [showEditor, canEditZones]); // eslint-disable-line react-hooks/exhaustive-deps

    /** Apply (or clear) the current brush on one tile. */
    function paintZone(x: number, y: number, erase: boolean) {
        if (!scene) return;
        // A custom layout rebuilds the scene from `zoneTiles` on save, so a
        // paint here would silently vanish.
        if (!canEditZones) return;
        if (isWallTile(scene, x, y)) return;

        if (zoneBrush === 'walk') {
            // The eraser here means "do not walk": the brush writes walkable,
            // the eraser writes blocked.
            const wanted = !erase;
            if (scene.walkableMask[y][x] === wanted) return;
            const walkableMask = scene.walkableMask.map((row, ry) =>
                ry === y ? row.map((walkable, cx) => (cx === x ? wanted : walkable)) : row,
            );
            paint({ ...scene, walkableMask });
            return;
        }

        if (zoneBrush === 'work') {
            const index = scene.agentSlots.findIndex(s => s.deskX === x && s.deskY === y);
            if (erase) {
                if (index < 0) return;
                const agentSlots = scene.agentSlots.filter((_, i) => i !== index);
                // Occupants are keyed by seat INDEX, so dropping a seat shifts
                // every later one down instead of leaving a hole.
                if (!agentSlots.length || !building) return;
                remap(Array.from({ length: capacity(building) }, (_, i) => i).filter(i => i !== offset + index));
                paint({ ...scene, agentSlots });
                return;
            }
            if (index >= 0) {
                // Re-applying on the same seat retargets its facing.
                const agentSlots = scene.agentSlots.map((slot, i) => (i === index ? { ...slot, facing: zoneFacing } : slot));
                paint({ ...scene, agentSlots });
                return;
            }
            // The idle spot: two rows down like the generator, but never on a
            // blocked tile (a seat painted onto a desk otherwise stands on it).
            const stand = ([[x, y + 2], [x, y + 1], [x, y - 1], [x, y]] as Array<[number, number]>)
                .find(([sx, sy]) => scene.walkableMask[sy]?.[sx]) ?? [x, y];
            const seat: AgentSlot = {
                id: `slot-${Date.now().toString(36)}-${scene.agentSlots.length}`,
                agentId: null,
                deskX: x,
                deskY: y,
                standX: stand[0],
                standY: stand[1],
                facing: zoneFacing,
            };
            if (!building || capacity(building) >= 100) return;
            const indices = Array.from({ length: capacity(building) }, (_, i) => i);
            indices.splice(offset + scene.agentSlots.length, 0, -1);
            remap(indices);
            paint({ ...scene, agentSlots: [...scene.agentSlots, seat] });
            return;
        }

        if (zoneBrush === 'team') {
            // A team work spot is a meeting chair claimed for the duration of a
            // task: its own list, never a rest spot (a body must not wander onto
            // it on its own).
            const teamWorkZones = scene.teamWorkZones ?? [];
            const teamIndex = teamWorkZones.findIndex(z => z.x === x && z.y === y);
            if (erase) {
                if (teamIndex < 0) return;
                paint({ ...scene, teamWorkZones: teamWorkZones.filter((_, i) => i !== teamIndex) });
                return;
            }
            const spot: TeamWorkZone = {
                id: `team-${Date.now().toString(36)}-${teamWorkZones.length}`,
                x,
                y,
                animType: zoneAnim,
                facing: zoneFacing,
            };
            paint({
                ...scene,
                teamWorkZones: teamIndex >= 0
                    ? teamWorkZones.map((z, i) => (i === teamIndex ? { ...z, animType: zoneAnim, facing: zoneFacing } : z))
                    : [...teamWorkZones, spot],
            });
            return;
        }

        const index = scene.restZones.findIndex(z => z.x === x && z.y === y);
        if (erase) {
            if (index < 0) return;
            paint({ ...scene, restZones: scene.restZones.filter((_, i) => i !== index) });
            return;
        }
        const zone: RestZone = {
            id: `rest-${Date.now().toString(36)}-${scene.restZones.length}`,
            type: 'sofa',
            x,
            y,
            capacity: 1,
            animType: zoneAnim,
            facing: zoneFacing,
        };
        const restZones = index >= 0
            ? scene.restZones.map((z, i) => (i === index ? { ...z, animType: zoneAnim, facing: zoneFacing } : z))
            : [...scene.restZones, zone];
        paint({ ...scene, restZones });
    }

    /** One undo entry per stroke: a drag is many tiles but one action. */
    function paintZoneStroke(x: number, y: number, erase: boolean) {
        if (!zoneStrokeRef.current) {
            pushZoneUndo();
            zoneStrokeRef.current = true;
        }
        paintZone(x, y, erase);
    }

    function handlePanStart(e: React.MouseEvent<HTMLDivElement>) {
        // Editing zones takes the mouse: left paints, right clears, shift pans.
        if (zoneEdit && canEditZones && !e.shiftKey && (e.button === 0 || e.button === 2)) {
            zoneStrokeRef.current = false;
            const tile = previewTileAt(e.clientX, e.clientY);
            if (tile) paintZoneStroke(tile.x, tile.y, e.button === 2);
            return;
        }
        panDragRef.current = { mx: e.clientX, my: e.clientY, px: panRef.current.x, py: panRef.current.y };
        setIsPanning(true);
    }
    function handlePanMove(e: React.MouseEvent<HTMLDivElement>) {
        if (zoneEdit && canEditZones && !panDragRef.current) {
            if ((e.buttons & 1) === 0 && (e.buttons & 2) === 0) return;
            const tile = previewTileAt(e.clientX, e.clientY);
            if (tile) paintZoneStroke(tile.x, tile.y, (e.buttons & 2) === 2 && (e.buttons & 1) === 0);
            return;
        }
        const drag = panDragRef.current;
        if (!drag) return;
        const newPan = getClampedPan({
            x: drag.px + (e.clientX - drag.mx),
            y: drag.py + (e.clientY - drag.my),
        }, zoomRef.current);
        panRef.current = newPan;
        // Deliberately NO setState here: the render loop reads panRef every
        // frame, so the scene follows the pointer without re-rendering this
        // (large) editor on every mousemove. Only the zoom label needs state.
    }
    function handlePanEnd() {
        zoneStrokeRef.current = false;
        panDragRef.current = null;
        setIsPanning(false);
    }

    /** Cowork assistants that can stand in a slot like an agent would. */
    async function loadAssistants() {
        try {
            const res = (await api.get('/ai-cowork/assistants')) as AssistantRow[];
            setAssistants((Array.isArray(res) ? res : []).filter(a => !!a?.id));
        } catch { /* */ }
    }

    /**
     * People who can be seated. The API lists only users who picked a scene
     * avatar, which is the point: without one there is no body to draw.
     */
    async function loadUsers() {
        try {
            const res = (await sceneUsers(self)) as UserRow[];
            setUsers((Array.isArray(res) ? res : []).filter(u => !!u?.id));
        } catch { /* */ }
    }

    async function loadAvatars() {
        try {
            const res = ((await vcoreApi.listAvatars()).map(a => Object.assign({}, a, { paletteJson: JSON.stringify(a.paletteJson) }))) as AvatarStoredRow[];
            const map = new Map<string, AvatarStoredRow>();
            (Array.isArray(res) ? res : []).forEach(av => map.set(av.id, av));
            setAvatarMap(map);
            avatarMapRef.current = map;
        } catch { /* */ }
    }

    async function loadAreas() {
        try {
            // `scope=mine` unless the admin flipped the toggle: the API answers
            // with the narrowed list, so this is not a client-side hide.
            const scope = '';
            const res = (await api.get(`/agent-visual/working-areas${scope}`)) as WorkingAreaRow[];
            // Same rule as the avatar editor: this screen edits rooms, so a room
            // you may not change is left out (the default room belongs to its
            // owner and to the admin). Mission control still shows it - that page
            // is the one that has to see the office everybody shares.
            setAreas((Array.isArray(res) ? res : []).filter(a => a.canManage !== false));
        } catch { /* */ } finally {
            // The id in the URL can only be judged once the list has answered.
            setAreasLoaded(true);
        }
    }

    async function handleSave() {
        if (stackDraft) return toast.error('Apply or cancel the floor selection before saving.');
        if (!areaCode.trim() || !areaName.trim()) { toast.error('Code and Name are required.'); return; }
        if (!scene) return;
        const ok = await confirmAsync({
            title: 'Save Working Area',
            message: selectedAreaId
                ? `Update working area "${areaName}"?`
                : `Save new working area "${areaName}"?`,
        });
        if (!ok) return;
        // The signature of exactly what is being sent, captured before the await
        // so a keystroke during the request cannot mark the result dirty.
        const sigAtSave = currentSig;
        setSaving(true);
        try {
            const slots = buildSlotPayload(slotAssignments);

            const effectiveCapacity = capacity(building!);

            const payload = {
                code: areaCode.toUpperCase().replace(/\s+/g, '_'),
                name: areaName,
                isDefault,
                type: areaType,
                capacity: effectiveCapacity,
                sceneJson: JSON.stringify({ ...building, behaviorConfigs }),
                slots,
            };

            if (selectedAreaId) {
                await api.put(`/agent-visual/working-areas/${selectedAreaId}`, payload);
                toast.success('Working area updated!');
                setBaselineSig(sigAtSave);
                // No navigation here: the URL carries the id, which a rename
                // does not touch.
            } else {
                const res = await api.post('/agent-visual/working-areas', payload) as { id: string };
                toast.success('Working area created!');
                if (res?.id) {
                    appliedAreaIdRef.current = res.id;
                    setSelectedAreaId(res.id);
                    setBaselineSig(sigAtSave);
                    // Land on the new area's own URL, so a refresh keeps it.
                    router.replace(areaEditPath(res.id));
                }
            }

            loadAreas();
        } catch (e: any) {
            toast.error(e?.message ?? 'Save failed.');
        } finally {
            setSaving(false);
        }
    }

    /**
     * Puts a saved area into the editor.
     *
     * `navigate` is off when the URL effect calls it: the URL already names the
     * area, and pushing it again would reload the page for nothing.
     */
    async function loadAreaIntoEditor(area: WorkingAreaRow, options?: { navigate?: boolean }) {
        // Opening a room in the editor IS editing it, so the API's verdict is the
        // gate here too (owner or admin). The cards already hide the button.
        if (area.canManage === false) {
            toast.error('Only the owner or an administrator can edit this room.');
            return;
        }
        // Loading another area REPLACES the canvas, so unsaved work has to be
        // given up on purpose. The URL effect loads on mount, when nothing is
        // unsaved yet, so it is exempt.
        if (options?.navigate !== false && dirty) {
            const discard = await confirmAsync({
                title: 'Unsaved changes',
                message: `Load "${area.name}" and discard the changes in this working area?`,
                destructive: true,
            });
            if (!discard) return;
        }
        setSelectedAreaId(area.id);
        setAreaCode(area.code);
        setAreaName(area.name);
        setIsDefault(area.isDefault);
        const loadedType = area.type === 'GENERAL' ? 'GENERAL' : 'PRIVATE';
        setAreaType(loadedType);

        // Parse the saved scene JSON; fall back to regenerating only if corrupt
        let sc: SceneDescriptor;
        try { sc = JSON.parse(area.sceneJson); } catch { sc = generateScene(area.capacity); }

        // Detect if this was a custom layout
        const anyScene = sc as any;
        if (anyScene.customLayout && !sc.upperFloors?.length) {
            const layout: CustomLayout = anyScene.customLayout;
            migrateLegacySpritePaths(layout);

            // A custom layout is edited in its OWN editor: the zone brushes here
            // would be rebuilt away from `zoneTiles` on the next save.
            setZoneEdit(false);
            setLayoutMode('custom');
            setEditingLayout(layout);
            // Bump key so CustomLayoutEditor remounts with fresh state from new initial prop
            setEditorKey(k => k + 1);
            setShowEditor(false);
        } else {
            setLayoutMode('auto');
            setEditingLayout(null);
            setShowEditor(false);
        }

        const assignments: Record<number, string | null> = {};
        area.slots.forEach(s => {
            assignments[s.slotIndex] = s.agentId
                ? `${AGENT_PREFIX}${s.agentId}`
                : s.assistantId
                    ? `${ASSISTANT_PREFIX}${s.assistantId}`
                    : s.userId
                        ? `${USER_PREFIX}${s.userId}`
                        : null;
        });

        // Load saved behavior configs if any
        const savedBehaviorConfigs: Record<number, Partial<AgentBehaviorConfig>> = (anyScene as any).behaviorConfigs ?? {};
        setBehaviorConfigs(savedBehaviorConfigs);

        // Store in ref so the agentCount effect picks it up instead of resetting
        editLoadRef.current = { sc, assignments };
        // Zone undo belongs to the area that was open; a different area must not
        // be able to restore this one's scene.
        zoneUndoRef.current = [];
        zoneRedoRef.current = [];
        setZoneUndoDepth(0);
        setZoneRedoDepth(0);

        if (agentCount === area.capacity) {
            // agentCount won't change → effect won't fire → apply directly
            editLoadRef.current = null;
            setScene(sc);
            setSlotAssignments(assignments);
        } else {
            setAgentCount(area.capacity); // triggers the effect which reads editLoadRef
        }

        // Everything just loaded is by definition saved. Built from the row, so
        // it does not depend on when the state above settles.
        setBaselineSig(composeSignature(
            area.code, area.name, area.isDefault, loadedType,
            sceneSignature(sc, savedBehaviorConfigs), slotSignature(assignments),
        ));

        if (options?.navigate !== false) {
            router.replace(areaEditPath(area.id));
        }
    }

    async function handleDeleteArea(id: string, name: string) {
        const ok = await confirmAsync({
            title: 'Delete Working Area',
            message: `Delete working area "${name}"? This cannot be undone.`,
            destructive: true,
        });
        if (!ok) return;
        try {
            await api.delete(`/agent-visual/working-areas/${id}`);
            toast.success('Deleted.');
            if (id === selectedAreaId) {
                // The area named in the URL is gone: back to a blank editor.
                appliedAreaIdRef.current = null;
                router.replace('/setup/working-areas');
            }
            loadAreas();
        } catch (e: any) {
            toast.error(e?.message ?? 'Delete failed.');
        }
    }

    /**
     * Copies a saved area into a NEW one - the layout, the seats and the seat
     * behaviour, nothing else. Handy when a new room is "the last office with
     * one desk moved" instead of a fresh 30x20 grid.
     *
     * Two rules the API would otherwise reject, so they are applied here:
     * a copy of a General office is General only for an administrator (the API
     * refuses the rest), and a Private area may only seat its owner (every other
     * person joins a room and is auto-seated).
     */
    async function handleDuplicateArea(area: WorkingAreaRow) {
        const ok = await confirmAsync({
            title: 'Copy Working Area',
            message: `Create a copy of "${area.name}" with the same layout and seats?`,
        });
        if (!ok) return;
        try {
            // Never stack suffixes: copying a copy replaces the old one.
            const baseCode = normalizeAreaCode(area.code).replace(/_COPY(_\d+)?$/, '') || 'AREA';
            const taken = new Set(areas.map(a => normalizeAreaCode(a.code)));
            let code = `${baseCode}_COPY`;
            for (let n = 2; taken.has(code); n += 1) code = `${baseCode}_COPY_${n}`;

            const type = area.type === 'GENERAL' && isAdmin ? 'GENERAL' : 'PRIVATE';
            let parsed: SceneDescriptor & { customLayout?: CustomLayout };
            try { parsed = JSON.parse(area.sceneJson); } catch { parsed = generateScene(area.capacity); }
            if (parsed.customLayout) migrateLegacySpritePaths(parsed.customLayout);

            const slots = area.slots.map((slot) => {
                const keepUser = type === 'GENERAL'
                    || (slot.userId ? users.some(u => u.id === slot.userId && u.isSelf) : false);
                return {
                    slotIndex: slot.slotIndex,
                    agentId: slot.agentId ?? null,
                    assistantId: slot.assistantId ?? null,
                    userId: keepUser ? slot.userId ?? null : null,
                };
            });

            const created = await api.post('/agent-visual/working-areas', {
                code,
                name: `${area.name} (copy)`.slice(0, 120),
                // A copy is never the office everybody lands in.
                isDefault: false,
                type,
                capacity: area.capacity,
                sceneJson: JSON.stringify(parsed),
                slots,
            }) as { id: string; code: string };

            toast.success(`Copied to "${created?.code ?? code}".`);
            await loadAreas();
            setPickerOpen(false);
            if (created?.id) {
                setSelectedAreaId(created.id);
                appliedAreaIdRef.current = null;
                router.replace(areaEditPath(created.id));
            }
        } catch (e: any) {
            toast.error(e?.message ?? 'Copy failed.');
        }
    }

    /** "+ New": back to a blank canvas, on the base path so a refresh agrees. */
    async function handleNewArea() {
        if (dirty) {
            const ok = await confirmAsync({
                title: 'Unsaved changes',
                message: 'Start a new working area and discard the changes in this one?',
                destructive: true,
            });
            if (!ok) return;
        }
        appliedAreaIdRef.current = null;
        setSelectedAreaId(null);
        setAreaCode('');
        setAreaName('');
        setIsDefault(false);
        setAreaType('PRIVATE');
        setLayoutMode('auto');
        setEditingLayout(null);
        setShowEditor(false);
        setBehaviorConfigs({});
        setExpandedBehavior(null);
        setHighlightSlot(undefined);
        setAgentCount(10);
        setSceneToken(t => t + 1);   // regenerates the scene AND the baseline
        setZoneEdit(false);
        zoneUndoRef.current = [];
        zoneRedoRef.current = [];
        setZoneUndoDepth(0);
        setZoneRedoDepth(0);
        router.replace('/setup/working-areas/new');
    }

    // -- Export / Import working area ----------------------------------------
    function handleExportArea() {
        if (!scene) {
            toast.error('Nothing to export yet - design or load a layout first.');
            return;
        }
        try {
            const slots = buildSlotPayload(slotAssignments);
            const text = serializeWorkingAreaFile({
                code: areaCode.toUpperCase().replace(/\s+/g, '_'),
                name: areaName.trim() || 'Working Area',
                isDefault,
                scene: building!,
                behaviorConfigs,
                slots,
            });
            downloadJson(buildWorkingAreaFilename(areaCode || 'working-area'), text);
            toast.success('Working area exported.');
        } catch (e: any) {
            toast.error(e?.message ?? 'Export failed.');
        }
    }

    function applyImportedArea(imported: ImportedWorkingArea) {
        let sc: WorkingAreaScene | null = imported.scene ?? null;
        if (!sc && imported.layout) sc = customLayoutToScene(imported.layout);
        if (!sc) throw new Error('The file does not contain a scene or layout to import.');

        if (imported.code) setAreaCode(imported.code);
        if (imported.name) setAreaName(imported.name);
        if (typeof imported.isDefault === 'boolean') setIsDefault(imported.isDefault);

        const anyScene = sc as WorkingAreaScene;
        if (anyScene.customLayout && !sc.upperFloors?.length) {
            setLayoutMode('custom');
            setEditingLayout(anyScene.customLayout);
            setEditorKey(k => k + 1);
            setShowEditor(true);
        } else {
            setLayoutMode('auto');
            setEditingLayout(null);
            setShowEditor(false);
        }

        // Reset every slot, then re-apply the ones whose agent still exists here.
        // Agent ids are environment-specific, so unknown ones are dropped rather
        // than leaving the dropdown blank.
        const knownAgents = new Set(agents.map(a => a.id));
        const knownAssistants = new Set(assistants.map(a => a.id));
        const knownUsers = new Set(users.map(u => u.id));
        const assignments: Record<number, string | null> = {};
        for (let i = 0; i < capacity(sc); i++) assignments[i] = null;
        let skipped = 0;
        for (const s of imported.slots) {
            if (s.slotIndex >= capacity(sc)) continue;
            if (s.agentId) {
                if (knownAgents.has(s.agentId)) assignments[s.slotIndex] = `${AGENT_PREFIX}${s.agentId}`;
                else skipped += 1;
            } else if (s.assistantId) {
                if (knownAssistants.has(s.assistantId)) assignments[s.slotIndex] = `${ASSISTANT_PREFIX}${s.assistantId}`;
                else skipped += 1;
            } else if (s.userId) {
                // A person missing here either has no avatar in this
                // environment or the account is gone; leave the seat empty.
                if (knownUsers.has(s.userId)) assignments[s.slotIndex] = `${USER_PREFIX}${s.userId}`;
                else skipped += 1;
            }
        }

        setBehaviorConfigs((anyScene.behaviorConfigs ?? {}) as Record<number, Partial<AgentBehaviorConfig>>);
        setExpandedBehavior(null);
        setHighlightSlot(undefined);
        // Imported files always land as a *new* area  -  never overwrite the source.
        setSelectedAreaId(null);

        zoneUndoRef.current = [];
        zoneRedoRef.current = [];
        setZoneUndoDepth(0);
        setZoneRedoDepth(0);
        editLoadRef.current = { sc, assignments };
        const targetCount = Math.max(1, capacity(sc));
        if (agentCount === targetCount) {
            editLoadRef.current = null;
            setScene(sc);
            setSlotAssignments(assignments);
        } else {
            setAgentCount(targetCount);
        }

        if (skipped > 0) {
            toast.success(`Imported with ${skipped} slot assignment(s) skipped (agent, assistant or user not found).`);
        }
    }

    async function handleImportAreaFile(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        if (scene) {
            const ok = await confirmAsync({
                title: 'Import Working Area',
                message: 'Replace the current layout with the imported file? Unsaved changes will be lost.',
            });
            if (!ok) return;
        }
        try {
            const imported = parseWorkingAreaFile(await file.text());
            applyImportedArea(imported);
            toast.success(`Imported "${file.name}".`);
        } catch (err: any) {
            toast.error(err?.message ?? 'Import failed.');
        }
    }



    const floorSeatCount = scene?.agentSlots.length ?? 0;
    const floorAssignedCount = scene ? scene.agentSlots.filter((_, i) => slotAssignments[offset + i]).length : 0;

    return (
        <>
            <div className="flex flex-col gap-3">
                {/* -- Unified Studio Header Bar ---------------------------------- */}
                <div className="flex flex-wrap items-center gap-2.5 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        <div className="mr-1 flex items-center gap-2">
                            <button className="mr-2 rounded-lg border px-3 py-1.5 text-xs font-medium" onClick={async()=>{if(!dirty||await confirmAsync({title:'Unsaved changes',message:'Discard this draft and return to the library?',destructive:true}))router.replace('/setup/working-areas')}}>&larr; Library</button>
                    <h2 className="m-0 text-[15px] font-bold tracking-tight text-[var(--text)]">Working Areas</h2>
                            {dirty && (
                                <span
                                    title="You have unsaved changes"
                                    className="wa-warn-pill inline-flex items-center gap-1 rounded-full px-2 py-[1px] text-[10.5px] font-medium"
                                >
                                    <span className="size-1.5 rounded-full bg-[var(--warning)]" />
                                    Unsaved
                                </span>
                            )}
                        </div>
                        <span aria-hidden="true" className="hidden h-5 w-px bg-[var(--border)] sm:block" />
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                            <input
                                value={areaName}
                                onChange={e => setAreaName(e.target.value)}
                                placeholder="Area name (e.g. Main Office)"
                                aria-label="Area name"
                                className="h-8 min-w-[160px] flex-1 max-w-[260px] rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 text-xs font-medium text-[var(--text)] focus:border-[var(--accent)] focus:bg-[var(--surface)] focus:outline-none"
                            />
                            <input
                                value={areaCode}
                                onChange={e => setAreaCode(e.target.value)}
                                placeholder="CODE"
                                aria-label="Area code"
                                className="h-8 w-[140px] rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 font-mono text-[11.5px] uppercase text-[var(--text)] focus:border-[var(--accent)] focus:bg-[var(--surface)] focus:outline-none"
                            />
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                        <button
                            type="button"
                            onClick={() => setPickerOpen(true)}
                            disabled={areas.length === 0}
                            title={areas.length === 0 ? 'No saved areas yet' : 'Open a saved area'}
                            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-muted)] disabled:cursor-not-allowed disabled:opacity-45"
                        >
                            <FolderOpen size={13} />
                            <span>Open</span>
                            {areas.length > 0 && (
                                <span className="rounded bg-[var(--surface-muted)] px-1.5 py-[1px] font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                                    {areas.length}
                                </span>
                            )}
                        </button>
                        {selectedAreaId && (
                            <button
                                type="button"
                                onClick={handleNewArea}
                                title="Create a new working area"
                                className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-muted)]"
                            >
                                <Plus size={13} /> New
                            </button>
                        )}
                        <div className="inline-flex h-8 items-center overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface)]">
                            {selectedArea && (
                                <button
                                    type="button"
                                    onClick={() => selectedArea && handleDuplicateArea(selectedArea)}
                                    title="Duplicate this area"
                                    aria-label="Duplicate this area"
                                    className="inline-flex h-full w-8 cursor-pointer items-center justify-center border-0 border-r border-[var(--border)] bg-transparent text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
                                >
                                    <Copy size={13} />
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => areaFileInputRef.current?.click()}
                                title="Import area (.json)"
                                aria-label="Import area"
                                className="inline-flex h-full w-8 cursor-pointer items-center justify-center border-0 border-r border-[var(--border)] bg-transparent text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
                            >
                                <Upload size={13} />
                            </button>
                            <button
                                type="button"
                                onClick={handleExportArea}
                                title="Export area (.json)"
                                aria-label="Export area"
                                className="inline-flex h-full w-8 cursor-pointer items-center justify-center border-0 bg-transparent text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
                            >
                                <Download size={13} />
                            </button>
                        </div>
                        <button
                            type="button"
                            onClick={handleSave}
                            title={showEditor ? 'Finish or cancel the custom layout before saving the area' : undefined}
                            disabled={saving || showEditor}
                            className="wa-action-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-3.5 text-xs font-semibold transition-opacity disabled:opacity-50"
                        >
                            <Save size={13} />
                            {showEditor ? 'Finish layout first' : saving ? 'Saving...' : selectedAreaId ? 'Update' : 'Save'}
                        </button>
                        <input
                            ref={areaFileInputRef}
                            type="file"
                            accept=".json,application/json"
                            className="hidden"
                            onChange={handleImportAreaFile}
                        />
                    </div>
                </div>

                {/* -- Custom Layout Editor (full-width workspace panel) ---------- */}
                {showEditor && (
                    <div className="rounded-[10px] border border-[var(--border)] bg-[var(--surface)] p-5">
                        <h3 className="m-0 mb-4 text-[15px] font-semibold">Custom Room Layout Editor</h3>
                        <CustomLayoutEditor
                            key={editorKey}
                            initial={editingLayout}
                            onSave={(layout: CustomLayout) => {
                                setEditingLayout(layout);
                                const sc = customLayoutToScene(layout);
                                setScene(sc);
                                remap(sc.agentSlots.map((_, i) => i));
                                setShowEditor(false);
                            }}
                            onQuickSave={async (layout: CustomLayout) => {
                                // Update client-side state so preview and re-open reflect latest layout
                                setEditingLayout(layout);
                                const sc = customLayoutToScene(layout);
                                setScene(sc);
                                remap(sc.agentSlots.map((_, i) => i));
                                // Preserve existing slot assignments (quick save keeps agents in place)
                                // If editing an existing area AND form fields are filled, persist to API
                                if (selectedAreaId && areaCode.trim() && areaName.trim()) {
                                    try {
                                        const slots = buildSlotPayload(slotAssignments).filter(slot => slot.slotIndex < sc.agentSlots.length);
                                        const payload = {
                                            code: areaCode.toUpperCase().replace(/\s+/g, '_'),
                                            name: areaName,
                                            isDefault,
                                            type: areaType,
                                            capacity: sc.agentSlots.length,
                                            // behaviorConfigs belongs in the payload: a quick
                                            // save used to drop the per-seat behaviour.
                                            sceneJson: JSON.stringify({ ...sc, tiles: sc.tiles, walkableMask: sc.walkableMask, behaviorConfigs }),
                                            slots,
                                        };
                                        await api.put(`/agent-visual/working-areas/${selectedAreaId}`, payload);
                                        toast.success('Layout saved!');
                                        loadAreas();
                                    } catch (e: any) {
                                        toast.error(e?.message ?? 'Save failed.');
                                    }
                                } else {
                                    toast.success('Layout updated (not saved yet - fill Code & Name first).');
                                }
                            }}
                            onCancel={async () => {
                                if (await confirmAsync({ title: 'Close layout editor?', message: 'Discard any changes since you last applied or saved the layout?', destructive: true })) setShowEditor(false);
                            }}
                        />
                    </div>
                )}

                <div className="flex flex-col items-stretch gap-3 lg:flex-row lg:gap-0">

                    {/* -- Left: Tabbed Studio Inspector -------------------------- */}
                    <div className="min-w-[260px] max-w-full shrink-0 max-lg:!w-full" style={{ width: splitWidthPx }}>
                        <div className="flex flex-col overflow-hidden rounded-[10px] border border-[var(--border)] bg-[var(--surface)] lg:sticky lg:top-3">
                            {/* Inspector Tabs */}
                            <div className="grid grid-cols-2 border-b border-[var(--border)] bg-[var(--surface-muted)] p-1">
                                <button
                                    type="button"
                                    aria-pressed={inspectorTab === 'design'}
                                    onClick={() => setInspectorTab('design')}
                                    className={`inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md border-0 text-xs transition-colors ${inspectorTab === 'design'
                                        ? 'bg-[var(--surface)] font-semibold text-[var(--text)] shadow-xs'
                                        : 'bg-transparent font-medium text-[var(--text-muted)] hover:text-[var(--text)]'}`}
                                >
                                    <SlidersHorizontal size={13} /> Design
                                </button>
                                <button
                                    type="button"
                                    aria-pressed={inspectorTab === 'seats'}
                                    onClick={() => setInspectorTab('seats')}
                                    className={`inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md border-0 text-xs transition-colors ${inspectorTab === 'seats'
                                        ? 'bg-[var(--surface)] font-semibold text-[var(--text)] shadow-xs'
                                        : 'bg-transparent font-medium text-[var(--text-muted)] hover:text-[var(--text)]'}`}
                                >
                                    <Armchair size={13} /> Seats
                                    <span className="rounded bg-[var(--surface-muted)] px-1.5 py-[1px] font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                                        {floorAssignedCount}/{floorSeatCount}
                                    </span>
                                </button>
                            </div>

                            {inspectorTab === 'design' ? (
                                <div className="grid gap-4 p-4">
                                    {/* Single vs Multi + Builder */}
                                    <div className="grid gap-2">
                                        <span className="text-[11px] font-medium text-[var(--text-muted)]">Structure</span>
                                        <div className="grid grid-cols-2 rounded-md border border-[var(--border)] bg-[var(--surface-muted)] p-0.5">
                                            <button
                                                type="button"
                                                aria-pressed={!stackDraft && floors.length === 1}
                                                onClick={async () => {
                                                    if (floors.length > 1) {
                                                        if (!await confirmAsync({ title: 'Switch to a single area?', message: 'Keep only the displayed floor and its assignments.' })) return;
                                                        pushZoneUndo();
                                                        const single = assemble([scene]) as WorkingAreaScene;
                                                        delete single.sourceArea;
                                                        remap(scene.agentSlots.map((_, i) => offset + i));
                                                        setScene(single);
                                                        if (single.customLayout) {
                                                            setLayoutMode('custom');
                                                            setEditingLayout(single.customLayout);
                                                            setEditorKey(k => k + 1);
                                                        }
                                                    }
                                                    setStackDraft(null);
                                                }}
                                                className={`h-7 cursor-pointer rounded border-0 text-xs transition-colors ${!stackDraft && floors.length === 1
                                                    ? 'bg-[var(--surface)] font-semibold text-[var(--text)]'
                                                    : 'bg-transparent text-[var(--text-muted)] hover:text-[var(--text)]'}`}
                                            >
                                                Single floor
                                            </button>
                                            <button
                                                type="button"
                                                aria-pressed={!!stackDraft || floors.length > 1}
                                                onClick={() => {
                                                    setShowEditor(false);
                                                    setStackDraft(floors.length > 1 ? floors.map(f => f.sourceArea?.id ?? '') : ['', '']);
                                                }}
                                                className={`h-7 cursor-pointer rounded border-0 text-xs transition-colors ${!!stackDraft || floors.length > 1
                                                    ? 'bg-[var(--surface)] font-semibold text-[var(--text)]'
                                                    : 'bg-transparent text-[var(--text-muted)] hover:text-[var(--text)]'}`}
                                            >
                                                Multi-floor
                                            </button>
                                        </div>

                                        {floors.length === 1 && !stackDraft && (
                                            <div className="grid grid-cols-2 gap-1.5">
                                                <button
                                                    type="button"
                                                    onClick={async () => {
                                                        if ((scene as { customLayout?: unknown })?.customLayout) {
                                                            if (!await confirmAsync({
                                                                title: 'Switch to Canvas Studio?',
                                                                message: 'Start with a generated office. Save to replace the manual layout.',
                                                            })) return;
                                                            setSceneToken(t => t + 1);
                                                            setAgentCount(10);
                                                            setBehaviorConfigs({});
                                                        }
                                                        setLayoutMode('auto');
                                                        setShowEditor(false);
                                                    }}
                                                    className={`inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md border text-xs transition-colors ${layoutMode === 'auto'
                                                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent)]'
                                                        : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]'}`}
                                                >
                                                    <Zap size={13} /> Canvas Studio
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => { setLayoutMode('custom'); setShowEditor(true); }}
                                                    className={`inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md border text-xs transition-colors ${layoutMode === 'custom'
                                                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent)]'
                                                        : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]'}`}
                                                >
                                                    <Palette size={13} /> Custom Layout
                                                </button>
                                            </div>
                                        )}
                                    </div>

                                    <div className="border-t border-[var(--border)] pt-3.5">
                                        {stackDraft ? (
                                            <div className="grid gap-3">
                                                <AreaStack options={sources} value={stackDraft} change={setStackDraft} />
                                                {!sources.length && (
                                                    <p className="m-0 rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                                                        No saved {areaType === 'GENERAL' ? 'General' : 'Private'} single areas yet. Save a single area of this type first, then click New to stack it here.
                                                    </p>
                                                )}
                                                <div className="flex gap-2">
                                                    <button
                                                        type="button"
                                                        className="wa-action-primary h-8 flex-1 cursor-pointer rounded-md px-3 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-45"
                                                        disabled={stackDraft.some(id => !id)}
                                                        onClick={composeStack}
                                                    >
                                                        Apply floors
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="h-8 cursor-pointer rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text)] hover:bg-[var(--surface-muted)]"
                                                        onClick={() => setStackDraft(null)}
                                                    >
                                                        Cancel
                                                    </button>
                                                </div>
                                            </div>
                                        ) : floors.length > 1 ? (
                                            <div className="grid gap-2 text-xs">
                                                <div className="flex items-center justify-between">
                                                    <span className="font-semibold text-[var(--text)]">{floors.length} floors</span>
                                                    <span className="tabular-nums text-[11px] text-[var(--text-muted)]">{capacity(building!)} seats total</span>
                                                </div>
                                                <div className="grid gap-1.5">
                                                    {floors
                                                        .map((f, i) => ({ f, floorNum: i + 1, idx: i }))
                                                        .map(({ f, floorNum, idx }) => (
                                                        <button
                                                            key={`floor-${floorNum}`}
                                                            type="button"
                                                            aria-pressed={active === idx}
                                                            onClick={() => setFloorIndex(idx)}
                                                            className={`flex cursor-pointer items-center justify-between rounded-md border px-2.5 py-2 text-left text-xs transition-colors ${active === idx
                                                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--text)]'
                                                                : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--surface-muted)]'}`}
                                                        >
                                                            <span className="truncate">{floorNum}F · {f.sourceArea?.name ?? f.studio?.name ?? 'Floor'}</span>
                                                            <span className="shrink-0 tabular-nums text-[11px] text-[var(--text-muted)]">{f.agentSlots.length} seats</span>
                                                        </button>
                                                    ))}
                                                </div>
                                                <button
                                                    type="button"
                                                    className="mt-1 h-8 cursor-pointer rounded-md border border-[var(--border)] bg-[var(--surface-muted)] text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
                                                    onClick={() => setStackDraft(floors.map(f => f.sourceArea?.id ?? ''))}
                                                >
                                                    Change floors
                                                </button>
                                            </div>
                                        ) : layoutMode === 'auto' ? (
                                            scene && <FloorDesigner key={selectedAreaId ?? sceneToken} floors={floors} index={active} replace={replaceFloors} />
                                        ) : (
                                            <div className="grid gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-3 text-xs">
                                                <div className="flex items-center justify-between">
                                                    <span className="font-semibold text-[var(--text)]">Custom layout</span>
                                                    <span className="tabular-nums text-[11px] text-[var(--text-muted)]">{scene?.agentSlots.length ?? 0} work slots</span>
                                                </div>
                                                {!showEditor && (
                                                    <button
                                                        type="button"
                                                        onClick={() => setShowEditor(true)}
                                                        className="inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
                                                    >
                                                        <Palette size={13} /> Open Layout Editor
                                                    </button>
                                                )}
                                            </div>
                                        )}
                                    </div>

                                    {/* Visibility & Type */}
                                    <div className="grid gap-2.5 border-t border-[var(--border)] pt-3.5">
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-[11px] font-medium text-[var(--text-muted)]">Area type</span>
                                            {isAdmin ? (
                                                <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--surface-muted)] p-0.5">
                                                    {(['GENERAL', 'PRIVATE'] as const).map(value => (
                                                        <button
                                                            key={value}
                                                            type="button"
                                                            onClick={() => {
                                                                if (value === 'PRIVATE' && selectedArea?.isDefault) {
                                                                    toast.error('This is the default office. Make another area the default before turning it into a Private area.');
                                                                    return;
                                                                }
                                                                changeAreaType(value);
                                                            }}
                                                            className={`h-6 cursor-pointer rounded border-0 px-2.5 text-[11px] transition-colors ${areaType === value
                                                                ? 'bg-[var(--surface)] font-semibold text-[var(--text)]'
                                                                : 'bg-transparent text-[var(--text-muted)] hover:text-[var(--text)]'}`}
                                                        >
                                                            {value === 'GENERAL' ? 'General' : 'Private'}
                                                        </button>
                                                    ))}
                                                </div>
                                            ) : (
                                                <span className="rounded border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] font-medium text-[var(--text)]">
                                                    {areaType === 'GENERAL' ? 'General' : 'Private'}
                                                </span>
                                            )}
                                        </div>
                                        <label
                                            className={`flex items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-2 text-xs ${isAdmin ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}
                                            title={isAdmin
                                                ? 'The default office is the one every user lands in.'
                                                : 'Only an administrator can change the default office.'}
                                        >
                                            <span className="font-medium text-[var(--text)]">Default office</span>
                                            <input
                                                type="checkbox"
                                                checked={isDefault}
                                                disabled={!isAdmin}
                                                onChange={e => {
                                                    setIsDefault(e.target.checked);
                                                    // The default office is General by definition.
                                                    if (e.target.checked) setAreaType('GENERAL');
                                                }}
                                            />
                                        </label>
                                        <p className="m-0 text-[11px] leading-relaxed text-[var(--text-muted)]">
                                            {areaType === 'GENERAL'
                                                ? 'General: admin-managed office for Mission Control Visual. Can seat anyone.'
                                                : 'Private: personal template for Cowork Rooms. Seats agents, assistants, and you.'}
                                            {selectedArea?.usedByRooms ? ` Used by ${selectedArea.usedByRooms} room(s).` : ''}
                                        </p>
                                    </div>
                                </div>
                            ) : (
                                /* -- Seats & Behavior Tab -------------------------------- */
                                <div className="flex flex-col p-3.5">
                                    <p className="m-0 mb-3 text-[11px] leading-relaxed text-[var(--text-muted)]">
                                        {areaType === 'GENERAL'
                                            ? 'Assign any agent, assistant, or user. Hover a row to highlight its workstation.'
                                            : 'Assign agents, assistants, or yourself. Rooms inherit these default seats.'}
                                        {floors.length > 1 ? ` Showing ${active + 1}F seats.` : ''}
                                    </p>
                                    <div className="max-h-[66vh] space-y-2 overflow-y-auto pr-0.5">
                                        {scene?.agentSlots.map((slot: AgentSlot, local: number) => {
                                            const i = offset + local;
                                            const cfg: AgentBehaviorConfig = { ...DEFAULT_BEHAVIOR_CONFIG, ...behaviorConfigs[i] };
                                            const isExpanded = expandedBehavior === i;
                                            const isUserSeat = parseOccupant(slotAssignments[i] ?? null)?.kind === 'user';
                                            const setField = (key: keyof AgentBehaviorConfig, val: number) =>
                                                setBehaviorConfigs(prev => ({ ...prev, [i]: { ...prev[i], [key]: val } }));
                                            const randomize = () => {
                                                const pace = Math.round(Math.random() * 30 + 20) / 100;
                                                const emote = Math.round(Math.random() * 15 + 5) / 100;
                                                const rest = Math.round(Math.random() * 5) / 100;
                                                const think = Math.round(Math.random() * 20 + 10) / 100;
                                                const stand = Math.round((1 - pace - rest - think - emote) * 100) / 100;
                                                setBehaviorConfigs(prev => ({
                                                    ...prev, [i]: {
                                                        walkSpeed: Math.round(randomBetween(0.0015, 0.004) * 10000) / 10000,
                                                        paceChance: pace,
                                                        restChance: rest,
                                                        thinkChance: think,
                                                        emoteChance: emote,
                                                        standChance: Math.max(0, stand),
                                                    },
                                                }));
                                            };
                                            const toggleEmoteAnim = (anim: AnimationName) =>
                                                setBehaviorConfigs(prev => {
                                                    const cur: AnimationName[] = prev[i]?.emoteAnims ?? [...DEFAULT_BEHAVIOR_CONFIG.emoteAnims];
                                                    const next = cur.includes(anim) ? cur.filter(a => a !== anim) : [...cur, anim];
                                                    return { ...prev, [i]: { ...prev[i], emoteAnims: next } };
                                                });
                                            const reset = () => setBehaviorConfigs(prev => { const n = { ...prev }; delete n[i]; return n; });
                                            return (
                                                <div key={slot.id} className="overflow-hidden rounded-[7px] border border-[var(--border)]">
                                                    <div
                                                        className="flex items-center gap-1.5 bg-[var(--surface-muted)] px-2 py-1.5"
                                                        onMouseEnter={() => setHighlightSlot(slot.id)}
                                                        onMouseLeave={() => setHighlightSlot(undefined)}
                                                    >
                                                        <span className="w-6 shrink-0 text-center font-mono text-[10.5px] font-semibold tabular-nums text-[var(--text-muted)]">
                                                            #{i + 1}
                                                        </span>
                                                        <div className="min-w-0 flex-1">
                                                            <Combobox
                                                                value={slotAssignments[i] ?? ''}
                                                                onChange={v => setSlotAssignments(prev => ({ ...prev, [i]: v === SLOT_UNASSIGNED ? null : v }))}
                                                                options={slotOccupantOptions}
                                                                placeholder={`Workstation ${i + 1} - Unassigned`}
                                                                searchPlaceholder="Search agent, assistant or user..."
                                                                searchable
                                                            />
                                                        </div>
                                                        {isUserSeat ? (
                                                            <span
                                                                className="inline-flex h-[34px] shrink-0 items-center rounded-[6px] border border-[var(--border)] px-2 text-[10.5px] text-[var(--text-muted)]"
                                                                title="A person moves by their presence status: online wanders, idle dozes off, Do Not Disturb stands still, offline is drawn in the offline state."
                                                            >
                                                                Presence
                                                            </span>
                                                        ) : (
                                                            <button
                                                                type="button"
                                                                onClick={() => setExpandedBehavior(isExpanded ? null : i)}
                                                                title="Behavior settings"
                                                                className={`inline-flex h-[34px] w-[34px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border transition-colors ${isExpanded
                                                                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                                                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]'}`}
                                                            >
                                                                <Settings size={13} />
                                                            </button>
                                                        )}
                                                    </div>
                                                    {isExpanded && !isUserSeat && (
                                                        <div className="border-t border-[var(--border)] bg-[var(--surface)] px-2.5 py-2.5 text-[12px]">
                                                            <div className="mb-2 flex items-center justify-between">
                                                                <span className="text-[11px] font-semibold text-[var(--text-muted)]">Behavior Settings</span>
                                                                <div className="flex gap-1.5">
                                                                    <button type="button" onClick={randomize} className="inline-flex cursor-pointer items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[11px] text-[var(--text)] hover:bg-[var(--surface-muted)]"><Shuffle size={11} /> Random</button>
                                                                    <button type="button" onClick={reset} className="inline-flex cursor-pointer items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[11px] text-[var(--text)] hover:bg-[var(--surface-muted)]"><RotateCcw size={11} /> Reset</button>
                                                                </div>
                                                            </div>
                                                            {([
                                                                { key: 'walkSpeed', label: 'Walk speed', min: 0.001, max: 0.006, step: 0.0001, fmt: (v: number) => v.toFixed(4) },
                                                                { key: 'paceChance', label: 'Pace chance', min: 0, max: 1, step: 0.01, fmt: (v: number) => `${Math.round(v * 100)}%` },
                                                                { key: 'restChance', label: 'Rest chance', min: 0, max: 1, step: 0.01, fmt: (v: number) => `${Math.round(v * 100)}%` },
                                                                { key: 'thinkChance', label: 'Think chance', min: 0, max: 1, step: 0.01, fmt: (v: number) => `${Math.round(v * 100)}%` },
                                                                { key: 'emoteChance', label: 'Emote chance', min: 0, max: 1, step: 0.01, fmt: (v: number) => `${Math.round(v * 100)}%` },
                                                                { key: 'emoteMs', label: 'Emote length', min: 1000, max: 10000, step: 500, fmt: (v: number) => `${Math.round(v / 1000)}s` },
                                                                { key: 'standChance', label: 'Stand chance', min: 0, max: 1, step: 0.01, fmt: (v: number) => `${Math.round(v * 100)}%` },
                                                            ] as const).map(({ key, label, min, max, step, fmt }) => (
                                                                <div key={key} className="mb-1 flex items-center gap-2 text-[11px]">
                                                                    <span className="w-[82px] shrink-0 text-[var(--text-muted)]">{label}</span>
                                                                    <input type="range" min={min} max={max} step={step}
                                                                        value={cfg[key]}
                                                                        onChange={e => setField(key, Number(e.target.value))}
                                                                        className="flex-1"
                                                                    />
                                                                    <span className="w-10 text-right tabular-nums">{fmt(cfg[key])}</span>
                                                                </div>
                                                            ))}
                                                            <div className="mt-2">
                                                                <div className="mb-1 text-[11px] text-[var(--text-muted)]">Autonomous emotes <span className="font-normal">(empty = wave)</span></div>
                                                                {EMOTE_GROUPS.map(group => (
                                                                    <div key={group.title} className="mb-1">
                                                                        <div className="text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">{group.title}</div>
                                                                        <div className="mt-[2px] flex flex-wrap gap-1">
                                                                            {(group.title === 'Moves' || group.title === 'Seating' ? [] : group.items).map(name => {
                                                                                const on = (cfg.emoteAnims ?? DEFAULT_BEHAVIOR_CONFIG.emoteAnims).includes(name);
                                                                                return (
                                                                                    <button
                                                                                        key={name}
                                                                                        type="button"
                                                                                        onClick={() => toggleEmoteAnim(name)}
                                                                                        className={`cursor-pointer rounded border px-1.5 py-[1px] text-[10.5px] ${on
                                                                                            ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--text)]'
                                                                                            : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)]'}`}
                                                                                    >{name}</button>
                                                                                );
                                                                            })}
                                                                        </div>
                                                                    </div>
                                                                ))}
                                                            </div>
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* -- Resizable Divider --------------------------------------- */}
                    <div
                        role="separator"
                        aria-orientation="vertical"
                        aria-label="Resize inspector"
                        title="Drag to resize, double-click to reset"
                        onMouseDown={e => {
                            isResizingRef.current = true;
                            setIsResizing(true);
                            resizeStartXRef.current = e.clientX;
                            resizeStartWRef.current = splitWidthPx;
                            document.body.style.userSelect = 'none';
                            document.body.style.cursor = 'col-resize';
                        }}
                        onDoubleClick={() => {
                            setSplitWidthPx(SPLIT_DEFAULT_PX);
                            setTimeout(() => fitToScreenRef.current(), 50);
                        }}
                        className="group mx-1 flex w-[10px] shrink-0 cursor-col-resize select-none items-center justify-center self-stretch"
                    >
                        <span
                            className={`pointer-events-none block h-full rounded-full transition-all duration-150 ${
                                isResizing
                                    ? 'w-[1.5px] bg-[var(--splitter-hover)]'
                                    : 'w-px bg-transparent group-hover:w-[1.5px] group-hover:bg-[var(--splitter-hover)]'
                            }`}
                        />
                    </div>

                    {/* -- Right: Clean Live Preview Stage ------------------------- */}
                    <div className="min-w-0 flex-1">
                        <div className="flex flex-col overflow-hidden rounded-[10px] border border-[var(--border)] bg-[var(--surface)] lg:sticky lg:top-3">
                            {/* Unified Stage Header: floors/status + overlay + zones + zoom */}
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2">
                                <div className="flex min-w-0 items-center gap-2">
                                    {layoutMode === 'auto' && floors.length > 1 ? (
                                        <div className="flex flex-wrap items-center gap-1">
                                            {floors
                                                .map((f, i) => ({ f, floorNum: i + 1, idx: i }))
                                                .map(({ f, floorNum, idx }) => (
                                                <button
                                                    key={`floor-${floorNum}`}
                                                    type="button"
                                                    onClick={() => setFloorIndex(idx)}
                                                    aria-pressed={idx === active}
                                                    title={f.sourceArea?.name ?? f.studio?.name}
                                                    className={`h-7 cursor-pointer rounded-md border px-2 text-xs transition-colors ${idx === active
                                                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent)]'
                                                        : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]'}`}
                                                >
                                                    {floorNum}F{idx === active ? ` · ${f.sourceArea?.name ?? f.studio?.name ?? 'Floor'}` : ''}
                                                </button>
                                            ))}
                                        </div>
                                    ) : (
                                        <div className="flex items-center gap-2 text-xs">
                                            <span className="font-semibold text-[var(--text)]">
                                                {layoutMode === 'custom' ? 'Custom Preview' : 'Live Preview'}
                                            </span>
                                            <span className="text-[var(--text-muted)] tabular-nums">
                                                {floorAssignedCount}/{floorSeatCount} seated
                                            </span>
                                        </div>
                                    )}
                                </div>

                                {!(layoutMode === 'custom' && !editingLayout) && (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        {/* Compact Overlay Segmented Control */}
                                        <div className="inline-flex h-7 items-center rounded-md border border-[var(--border)] bg-[var(--surface-muted)] p-0.5">
                                            {(['none', 'all', 'walk', 'work', 'rest', 'team'] as const).map(tab => {
                                                const labels = { none: 'Off', all: 'All', walk: 'Walk', work: 'Work', rest: 'Rest', team: 'Team' };
                                                const dotColor = {
                                                    none: '',
                                                    all: '#94a3b8',
                                                    walk: '#a78bfa',
                                                    work: '#38bdf8',
                                                    rest: '#34d399',
                                                    team: '#f472b6',
                                                }[tab];
                                                const titles = {
                                                    none: 'No overlay',
                                                    all: 'Show every zone',
                                                    walk: 'Walkable tiles',
                                                    work: 'Work seats and stand points',
                                                    rest: 'Rest spots',
                                                    team: 'Team meeting spots',
                                                };
                                                const activeTab = activeZoneTab === tab;
                                                return (
                                                    <button
                                                        key={tab}
                                                        type="button"
                                                        onClick={() => setActiveZoneTab(tab)}
                                                        aria-pressed={activeTab}
                                                        title={titles[tab]}
                                                        className={`inline-flex h-6 cursor-pointer items-center gap-1 rounded border-0 px-2 text-[11px] transition-colors ${activeTab
                                                            ? 'bg-[var(--surface)] font-semibold text-[var(--text)]'
                                                            : 'bg-transparent text-[var(--text-muted)] hover:text-[var(--text)]'}`}
                                                    >
                                                        {dotColor && (
                                                            <span
                                                                className="size-1.5 shrink-0 rounded-full"
                                                                style={{ background: dotColor }}
                                                            />
                                                        )}
                                                        {labels[tab]}
                                                    </button>
                                                );
                                            })}
                                        </div>

                                        {canEditZones && (
                                            <button
                                                type="button"
                                                onClick={() => setZoneEdit(v => !v)}
                                                aria-pressed={zoneEdit}
                                                title="Paint walk / work / rest / team zones onto the preview"
                                                className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-[11.5px] font-medium transition-colors ${zoneEdit
                                                    ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--text)]'
                                                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--surface-muted)]'}`}
                                            >
                                                <Paintbrush size={12} />
                                                {zoneEdit ? 'Done' : 'Edit zones'}
                                            </button>
                                        )}

                                        {/* Zoom Cluster + Fit in Header (never covers canvas) */}
                                        <div className="inline-flex h-7 items-center overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface)]">
                                            <button
                                                type="button"
                                                onClick={handleZoomOut}
                                                title="Zoom out"
                                                aria-label="Zoom out"
                                                className="inline-flex h-full w-6 cursor-pointer items-center justify-center border-0 bg-transparent text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
                                            >
                                                <Minus size={12} />
                                            </button>
                                            <button
                                                type="button"
                                                onClick={handleResetView}
                                                title="Fit to screen"
                                                className="h-full min-w-[44px] cursor-pointer border-0 border-x border-[var(--border)] bg-transparent px-1 text-[11px] font-semibold tabular-nums text-[var(--text)] hover:bg-[var(--surface-muted)]"
                                            >
                                                {Math.round(viewTransform.zoom * 100)}%
                                            </button>
                                            <button
                                                type="button"
                                                onClick={handleZoomIn}
                                                title="Zoom in"
                                                aria-label="Zoom in"
                                                className="inline-flex h-full w-6 cursor-pointer items-center justify-center border-0 bg-transparent text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
                                            >
                                                <Plus size={12} />
                                            </button>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={handleResetView}
                                            title="Fit to screen"
                                            aria-label="Fit to screen"
                                            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
                                        >
                                            <Scan size={13} />
                                        </button>
                                    </div>
                                )}
                            </div>

                            {layoutMode === 'custom' && !editingLayout ? (
                                <div className="flex min-h-[360px] flex-col items-center justify-center gap-3 p-6 text-center text-xs text-[var(--text-muted)]">
                                    <Palette size={34} className="opacity-60" />
                                    <div>
                                        <p className="m-0 font-medium text-[var(--text)]">No custom layout yet</p>
                                        <p className="m-0 mt-1">Open the layout editor to paint tiles and zones, then click Use This Layout.</p>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => setShowEditor(true)}
                                        className="wa-action-primary mt-1 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-4 text-xs font-semibold"
                                    >
                                        Open Layout Editor
                                    </button>
                                </div>
                            ) : (
                                <>
                                    {/* Collapsible Zone Brush Bar */}
                                    {zoneEdit && canEditZones && (
                                        <div className="border-b border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2">
                                            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                                                <div className="inline-flex items-center rounded-md border border-[var(--border)] bg-[var(--surface)] p-0.5">
                                                    {(['walk', 'work', 'rest', 'team'] as const).map(brush => (
                                                        <button
                                                            key={brush}
                                                            type="button"
                                                            onClick={() => setZoneBrush(brush)}
                                                            aria-pressed={zoneBrush === brush}
                                                            className={`h-6 cursor-pointer rounded border-0 px-2.5 text-[11px] transition-colors ${zoneBrush === brush
                                                                ? 'bg-[var(--brand-soft)] font-semibold text-[var(--text)]'
                                                                : 'bg-transparent text-[var(--text-muted)] hover:text-[var(--text)]'}`}
                                                        >
                                                            {{ walk: 'Walk', work: 'Work', rest: 'Rest', team: 'Team' }[brush]}
                                                        </button>
                                                    ))}
                                                </div>
                                                <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                                                    <span>Facing</span>
                                                    <Combobox
                                                        size="sm"
                                                        className="w-[96px]"
                                                        value={zoneFacing}
                                                        ariaLabel="Zone facing direction"
                                                        options={(['up', 'down', 'left', 'right'] as const).map(dir => ({ value: dir, label: dir }))}
                                                        onChange={value => setZoneFacing(value as typeof zoneFacing)}
                                                    />
                                                </label>
                                                {(zoneBrush === 'rest' || zoneBrush === 'team') && (
                                                    <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                                                        <span>Pose</span>
                                                        <Combobox
                                                            size="sm"
                                                            className="w-[104px]"
                                                            value={zoneAnim}
                                                            ariaLabel="Zone pose"
                                                            options={(['sit', 'idle', 'sleeping'] as const).map(anim => ({ value: anim, label: anim }))}
                                                            onChange={value => setZoneAnim(value as typeof zoneAnim)}
                                                        />
                                                    </label>
                                                )}
                                                <div className="ml-auto flex items-center gap-1">
                                                    <button
                                                        type="button"
                                                        onClick={undoZoneEdit}
                                                        disabled={zoneUndoDepth === 0}
                                                        title="Undo (Ctrl+Z)"
                                                        className="h-7 cursor-pointer rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[11px] text-[var(--text)] disabled:opacity-40"
                                                    >Undo</button>
                                                    <button
                                                        type="button"
                                                        onClick={redoZoneEdit}
                                                        disabled={zoneRedoDepth === 0}
                                                        title="Redo (Ctrl+Y)"
                                                        className="h-7 cursor-pointer rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[11px] text-[var(--text)] disabled:opacity-40"
                                                    >Redo</button>
                                                </div>
                                            </div>
                                            <p className="m-0 mt-1.5 text-[11px] text-[var(--text-muted)]">
                                                Left click applies, right click removes, drag paints, shift+drag pans. Press Save to keep zone edits.
                                            </p>
                                        </div>
                                    )}

                                    {/* Clean Unobstructed Canvas Stage */}
                                    <div
                                        ref={viewportRef}
                                        onMouseDown={handlePanStart}
                                        onMouseMove={handlePanMove}
                                        onMouseUp={handlePanEnd}
                                        onMouseLeave={handlePanEnd}
                                        onContextMenu={e => { if (zoneEdit && canEditZones) e.preventDefault(); }}
                                        className="relative h-[76vh] min-h-[540px] max-h-[960px] overflow-hidden bg-[var(--bg-code)]"
                                        style={{ cursor: isPanning ? 'grabbing' : zoneEdit && canEditZones ? 'crosshair' : 'grab' }}
                                    >
                                        <canvas
                                            ref={canvasRef}
                                            onDoubleClick={handleResetView}
                                            className="absolute inset-0 block h-full w-full cursor-[inherit] select-none"
                                        />
                                    </div>

                                    {/* Thin Footer Status Bar */}
                                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--surface-muted)] px-3 py-1.5 text-[11px] text-[var(--text-muted)]">
                                        <span>Drag to pan · Double-click to fit · Switch to Seats tab to assign desks</span>
                                        {layoutMode === 'custom' && editingLayout && (() => {
                                            const wk = editingLayout.zoneTiles.filter(z => z.zone === 'walk').length;
                                            const re = editingLayout.zoneTiles.filter(z => z.zone === 'rest').length;
                                            const wo = editingLayout.zoneTiles.filter(z => z.zone === 'work').length;
                                            const tw = editingLayout.zoneTiles.filter(z => z.zone === 'team_work').length;
                                            return (
                                                <div className="flex items-center gap-3 tabular-nums">
                                                    <span>Walk <strong className="text-[var(--text)]">{wk}</strong></span>
                                                    <span>Rest <strong className="text-[var(--text)]">{re}</strong></span>
                                                    <span>Work <strong className="text-[var(--text)]">{wo}</strong></span>
                                                    <span>Team <strong className="text-[var(--text)]">{tw}</strong></span>
                                                </div>
                                            );
                                        })()}
                                    </div>
                                </>
                            )}
                        </div>
                    </div>
                </div>

                {/* -- Saved areas picker modal ----------------------------------- */}
                {pickerOpen && (
                    <AppDialog
                        variant="custom"
                        title="Saved Working Areas"
                        subtitle={`Pick an area to load into the editor. ${areas.length} saved.`}
                        maxWidth="max-w-[760px]"
                        onClose={() => setPickerOpen(false)}
                    >
                        {/* Search by name, code or type - the list grows with
                            every room a user builds. */}
                        <div className="relative mb-3">
                            <Search
                                size={13}
                                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
                            />
                            <input
                                value={pickerQuery}
                                onChange={e => setPickerQuery(e.target.value)}
                                placeholder="Search by name, code, type or owner..."
                                className="w-full pl-8"
                                autoFocus
                            />
                        </div>
                        {areas.length === 0 ? (
                            <p className="m-0 text-[13px] text-[var(--text-muted)]">No saved areas yet.</p>
                        ) : pickerAreas.length === 0 ? (
                            <p className="m-0 text-[13px] text-[var(--text-muted)]">
                                No area matches &quot;{pickerQuery.trim()}&quot;.
                            </p>
                        ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-[60vh] overflow-y-auto">
                                {pickerAreas.map(area => {
                                    const assigned = area.slots.filter(s => s.agentId || s.assistantId || s.userId).length;
                                    const creator = area.isBuiltin ? 'built-in' : (area.ownerName ?? (area.isOwner ? 'you' : 'unknown user'));
                                    return (
                                    <div
                                        key={area.id}
                                        className={`flex flex-col gap-2 bg-[var(--surface)] border rounded-[10px] p-4 transition-colors hover:border-[var(--accent)]/60 ${area.isDefault ? 'border-[var(--accent)]' : 'border-[var(--border)]'}`}
                                    >
                                        <div className="flex min-w-0 items-center gap-2">
                                            <strong className="truncate text-[14px]" title={area.name}>{area.name}</strong>
                                            {area.isDefault && (
                                                <span className="shrink-0 rounded-[4px] bg-[var(--btn-primary-bg)] px-[6px] py-[1px] text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--btn-primary-fg)]">
                                                    Default
                                                </span>
                                            )}
                                            <span
                                                className={`shrink-0 rounded-[4px] border px-[6px] py-[1px] text-[10px] font-semibold ${area.type === 'GENERAL' ? 'border-[var(--accent)] text-[var(--accent)]' : 'border-[var(--border)] text-[var(--text-muted)]'}`}
                                            >
                                                {area.type === 'GENERAL' ? 'General' : 'Private'}
                                            </span>
                                        </div>

                                        {/* WHO built it, as a pill: the picker can hold
                                            every user's office, so the creator is the
                                            first thing to scan for. Built-in areas keep
                                            the same shape in a quiet tone. */}
                                        <span
                                            className={`inline-flex w-fit max-w-full items-center gap-1.5 rounded-full border px-2 py-[3px] text-[11px] font-medium ${area.isBuiltin
                                                ? 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-muted)]'
                                                : 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]'}`}
                                            title={area.isBuiltin ? 'Built-in area' : `Built by ${creator}`}
                                        >
                                            <UserRound className="h-3 w-3 shrink-0" />
                                            <span className="truncate">{area.isBuiltin ? 'built-in' : `by ${creator}`}</span>
                                        </span>

                                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[var(--text-muted)]">
                                            <span className="rounded-[4px] bg-[var(--surface-muted)] px-1.5 py-[1px] font-mono text-[10px] uppercase tracking-[0.05em] text-[var(--text)]">{area.code}</span>
                                            <span className="inline-flex items-center gap-1"><Armchair className="h-3 w-3" />{area.capacity} seats</span>
                                            <span className="inline-flex items-center gap-1"><Users className="h-3 w-3" />{assigned} assigned</span>
                                            {area.usedByRooms ? (
                                                <span className="inline-flex items-center gap-1"><DoorOpen className="h-3 w-3" />{area.usedByRooms} room(s)</span>
                                            ) : null}
                                        </div>
                                        <div className="mt-auto flex flex-wrap gap-[6px] pt-1">
                                            {area.canManage !== false && (
                                                <>
                                                    <button
                                                        onClick={() => { setPickerOpen(false); void loadAreaIntoEditor(area); }}
                                                        className="text-[12px] px-[14px] py-[5px]"
                                                    >
                                                        Edit
                                                    </button>
                                                    <button onClick={() => handleDeleteArea(area.id, area.name)} className="wa-action-danger text-[12px] px-[14px] py-[5px]">Delete</button>
                                                </>
                                            )}
                                            <button
                                                onClick={() => handleDuplicateArea(area)}
                                                title="Copy this area into a new one, layout and seats included"
                                                className="text-[12px] px-[14px] py-[5px] bg-[var(--surface-muted)] text-[var(--text)] border border-[var(--border)] flex items-center gap-1"
                                            ><Copy size={12} /> Copy</button>
                                            <button
                                                onClick={() => {
                                                    try {
                                                        downloadJson(
                                                            buildWorkingAreaFilename(area.code),
                                                            serializeWorkingAreaFile({
                                                                code: area.code,
                                                                name: area.name,
                                                                isDefault: area.isDefault,
                                                                scene: JSON.parse(area.sceneJson),
                                                                slots: area.slots.map(s => ({
                                                                    slotIndex: s.slotIndex,
                                                                    agentId: s.agentId ?? null,
                                                                    assistantId: s.assistantId ?? null,
                                                                    userId: s.userId ?? null,
                                                                })),
                                                            }),
                                                        );
                                                        toast.success(`Exported "${area.name}".`);
                                                    } catch (err: any) {
                                                        toast.error(err?.message ?? 'Export failed.');
                                                    }
                                                }}
                                                title="Export this saved area as a .json file"
                                                className="text-[12px] px-[14px] py-[5px] bg-[var(--surface-muted)] text-[var(--text)] border border-[var(--border)] flex items-center gap-1"
                                            ><Download size={12} /> Export</button>
                                        </div>
                                    </div>
                                    );
                                })}
                            </div>
                        )}
                    </AppDialog>
                )}
            </div>
        </>
    );
}
