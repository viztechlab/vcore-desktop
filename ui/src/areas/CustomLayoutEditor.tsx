"use client";
import { useCommittedRef } from '../lib/use-committed-ref';
import { forEachSerial } from '../lib/serial';
import { sortedCopy } from '../lib/array-order';

/**
 * CustomLayoutEditor
 * Dynamic layer-based room layout editor.
 *
 * Each layer has:
 *  - id, name, order (1-10 - determines render order, lower = drawn first)
 *  - spriteSrc (which PNG to paint from)
 *  - type: "tile"
 *  - tiles: (LayoutTile|null)[][]
 *
 * The "avatar" marker is NOT a layer - it has an `avatarLayerOrder` number
 * that tells the simulation engine where to slot agent sprites in the stack.
 *
 * Zone tiles (walk/rest/work) overlay above everything.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { User, Eye, Save, Download, Upload, Trash2 } from "lucide-react";
import { Combobox } from "../components/ui/Combobox";
import { useStudio } from "./StudioContext";
import {
  buildLayoutFilename,
  downloadJson,
  parseLayoutFile,
  serializeLayoutFile,
} from "./working-area-io";

// ── Constants ────────────────────────────────────────────────────────────────
const SPRITE_TILE = 32;
const DISPLAY_TILE = 32;
const MAX_LAYERS = 10;

/** Resolve an app theme CSS variable for canvas drawing (canvas has no var()). */
function themeColor(name: string, fallback: string, alpha?: number): string {
  const raw = typeof document !== "undefined"
    ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    : "";
  const value = raw || fallback;
  if (alpha === undefined) return value;
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (!hex) return value;
  const n = parseInt(hex[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

// ── Types ────────────────────────────────────────────────────────────────────
export interface LayoutTile {
  spriteSrc: string;
  spriteCol: number;
  spriteRow: number;
  flipH?: boolean;
  flipV?: boolean;
}

export interface LayoutZoneTile {
  x: number;
  y: number;
  zone: "walk" | "rest" | "work" | "team_work";
  facing?: "up" | "down" | "left" | "right"; // avatar facing direction (rest/work/team_work only)
  animType?: "sit" | "idle" | "sleeping"; // avatar animation for rest/work/team_work zones
}

export interface CustomLayer {
  id: string;
  name: string;
  order: number;      // 1 = bottom, 10 = top
  spriteSrc: string;
  tiles: (LayoutTile | null)[][];
  visible?: boolean;  // default = true; false = hidden in preview
}

export interface CustomLayout {
  sheets?: EmbeddedSheet[];
  cols: number;
  rows: number;
  layers: CustomLayer[];
  zoneTiles: LayoutZoneTile[];
  avatarLayerOrder: number; // render order slot for agent sprites (1-10)
}

type EditorStep = "size" | "layers" | "paint" | "walk" | "rest" | "work" | "team_work" | "done";

const STEPS: { key: EditorStep; label: string; desc: string }[] = [
  { key: "size", label: "1. Canvas Size", desc: "Set room width and height in tiles." },
  { key: "layers", label: "2. Layers", desc: "Manage layer stack. Add, rename, reorder, or delete layers. Set avatar render order." },
  { key: "paint", label: "3. Paint Layers", desc: "Select a layer and paint tiles from its sprite sheet." },
  { key: "walk", label: "4. Walk Area", desc: "Click tiles to mark walkable (blue). Right-click to clear." },
  { key: "rest", label: "5. Rest Area", desc: "Click tiles to mark rest zone (green). Right-click to clear." },
  { key: "work", label: "6. Work Area", desc: "Click tiles to mark work slots (orange). Each tile = 1 agent slot." },
  { key: "team_work", label: "7. Team Work", desc: "Click tiles to mark team work spots (pink). A team's leader and the members it assigned a task to sit here while the task is open. Each tile = 1 body." },
  { key: "done", label: "8. Preview & Save", desc: "Review and save your custom layout." },
];

interface Props {
  onSave: (layout: CustomLayout) => void;
  onQuickSave?: (layout: CustomLayout) => void;
  onCancel: () => void;
  initial?: CustomLayout | null;
}

// ── Sprite info from API ──────────────────────────────────────────────────────
export interface SpriteInfo { name: string; src: string; cols: number; rows: number; }

export type EmbeddedSheet = SpriteInfo & { png: string };

async function readSheet(file: File): Promise<EmbeddedSheet> {
  const image = await createImageBitmap(file);
  try {
    const { width, height } = image;
    if (!width || !height || width % SPRITE_TILE || height % SPRITE_TILE) {
      throw Error(file.name + " must use a 32 x 32 pixel grid. Both dimensions must be multiples of 32.");
    }
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d")!.drawImage(image, 0, 0);
    const png = canvas.toDataURL("image/png");
    if (!png.startsWith("data:image/png;base64,")) throw Error("Unable to convert " + file.name);
    return { name: file.name.replace(/\.[^.]+$/, "") || file.name, src: "/sprites/custom/" + newId() + ".png", png, cols: width / SPRITE_TILE, rows: height / SPRITE_TILE };
  } finally {
    image.close();
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────
const imgCache: Record<string, HTMLImageElement> = {};
function loadImage(src: string): Promise<HTMLImageElement> {
  // Sprites are static assets under apps/web/public/sprites/ - served directly
  // by Next.js at /sprites/*.png (legacy /api/sprites/file/ URLs are migrated).
  const finalSrc = src;

  if (imgCache[finalSrc]) return Promise.resolve(imgCache[finalSrc]);
  return new Promise((res, rej) => {
    const img = new Image();
    img.addEventListener('load', () => { if (!finalSrc.startsWith("data:")) imgCache[finalSrc] = img; res(img); });
    img.addEventListener('error', rej);
    img.src = finalSrc;
  });
}

function makeEmptyTiles(cols: number, rows: number): (LayoutTile | null)[][] {
  return Array.from({ length: rows }, () => Array.from({ length: cols }, () => null));
}

function newId() { return Math.random().toString(36).slice(2, 10); }

function makeDefaultLayers(cols: number, rows: number): CustomLayer[] {
  return [
    { id: newId(), name: "Floor", order: 1, spriteSrc: "/sprites/rooms.png", tiles: makeEmptyTiles(cols, rows) },
    { id: newId(), name: "Props", order: 3, spriteSrc: "/sprites/props.png", tiles: makeEmptyTiles(cols, rows) },
    { id: newId(), name: "Ceiling", order: 5, spriteSrc: "/sprites/borders.png", tiles: makeEmptyTiles(cols, rows) },
  ];
}

// ── SpriteSheetPicker ─────────────────────────────────────────────────────────
interface SheetPickerProps {
  src: string;
  sheetRows: number;
  sheetCols: number;
  selected: { r: number; c: number } | null;
  onSelect: (r: number, c: number) => void;
  multiSelect?: boolean;
  selectedRect?: { r1: number; c1: number; r2: number; c2: number } | null;
  onSelectRect?: (rect: { r1: number; c1: number; r2: number; c2: number }) => void;
  onDragOut?: (rect: { r1: number; c1: number; r2: number; c2: number }) => void;
}
function SpriteSheetPicker({ src, sheetRows, sheetCols, selected, onSelect, multiSelect, selectedRect, onSelectRect, onDragOut }: SheetPickerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const pickerDragRef = useRef<{ r: number; c: number } | null>(null);
  const currentRectRef = useRef<{ r1: number; c1: number; r2: number; c2: number } | null>(null);

  useEffect(() => { loadImage(src).then(setImg).catch(() => { }); }, [src]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !img) return;
    const CELL = 36;
    canvas.width = sheetCols * CELL;
    canvas.height = sheetRows * CELL;
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (let r = 0; r < sheetRows; r++) {
      for (let c = 0; c < sheetCols; c++) {
        ctx.drawImage(img, c * SPRITE_TILE, r * SPRITE_TILE, SPRITE_TILE, SPRITE_TILE, c * CELL, r * CELL, CELL, CELL);
        ctx.strokeStyle = "rgba(0,0,0,0.15)";
        ctx.strokeRect(c * CELL + 0.5, r * CELL + 0.5, CELL, CELL);
        if (!multiSelect && selected?.r === r && selected?.c === c) {
          ctx.strokeStyle = themeColor("--accent", "#e4e4e7");
          ctx.lineWidth = 2;
          ctx.strokeRect(c * CELL + 1, r * CELL + 1, CELL - 2, CELL - 2);
          ctx.lineWidth = 1;
        }
      }
    }
    if (multiSelect && selectedRect) {
      const { r1, c1, r2, c2 } = selectedRect;
      const minR = Math.min(r1, r2), maxR = Math.max(r1, r2);
      const minC = Math.min(c1, c2), maxC = Math.max(c1, c2);
      ctx.fillStyle = themeColor("--accent", "#e4e4e7", 0.25);
      ctx.fillRect(minC * CELL, minR * CELL, (maxC - minC + 1) * CELL, (maxR - minR + 1) * CELL);
      ctx.strokeStyle = themeColor("--accent", "#e4e4e7");
      ctx.lineWidth = 2;
      ctx.strokeRect(minC * CELL + 1, minR * CELL + 1, (maxC - minC + 1) * CELL - 2, (maxR - minR + 1) * CELL - 2);
      ctx.lineWidth = 1;
    }
  }, [img, selected, selectedRect, sheetCols, sheetRows, multiSelect]);

  function getCellFromPicker(e: React.MouseEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const CELL = 36;
    return {
      r: Math.max(0, Math.min(sheetRows - 1, Math.floor((e.clientY - rect.top) / CELL))),
      c: Math.max(0, Math.min(sheetCols - 1, Math.floor((e.clientX - rect.left) / CELL))),
    };
  }

  function handlePickerMouseDown(e: React.MouseEvent<HTMLCanvasElement>) {
    const { r, c } = getCellFromPicker(e);
    if (multiSelect) {
      pickerDragRef.current = { r, c };
      const rect = { r1: r, c1: c, r2: r, c2: c };
      currentRectRef.current = rect;
      onSelectRect?.(rect);
    } else {
      onSelect(r, c);
    }
  }
  function handlePickerMouseMove(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!multiSelect || !pickerDragRef.current) return;
    const { r, c } = getCellFromPicker(e);
    const rect = { r1: pickerDragRef.current.r, c1: pickerDragRef.current.c, r2: r, c2: c };
    currentRectRef.current = rect;
    onSelectRect?.(rect);
  }
  function handlePickerMouseUp() { pickerDragRef.current = null; currentRectRef.current = null; }
  function handlePickerMouseLeave() {
    if (multiSelect && pickerDragRef.current && currentRectRef.current) {
      // Use currentRectRef (not stale selectedRect prop) - accurate rect even through DOM gaps
      onDragOut?.(currentRectRef.current);
    }
    pickerDragRef.current = null;
    currentRectRef.current = null;
  }

  return (
    <canvas
      ref={canvasRef}
      onMouseDown={handlePickerMouseDown}
      onMouseMove={handlePickerMouseMove}
      onMouseUp={handlePickerMouseUp}
      onMouseLeave={handlePickerMouseLeave}
      className="[image-rendering:pixelated] cursor-crosshair border border-[var(--border)] rounded-[6px] block"
    />
  );
}

// ── Main Editor ───────────────────────────────────────────────────────────────

/**
 * Multi-step tile-based room layout editor for AI Agent workspace maps.
 * Guides the user through 7 steps: canvas size → layer stack → paint tiles →
 * walk zone → rest zone → work zone → preview & save.
 *
 * Exports a `CustomLayout` object with layers, zone tiles, and avatar render order.
 *
 * @prop onSave       - Called with the final `CustomLayout` when user clicks Save.
 * @prop onQuickSave  - Optional quick-save handler (called on intermediate saves).
 * @prop onCancel     - Called when user clicks Cancel.
 * @prop initial      - Optional existing layout to edit (skips the Size step).
 *
 * @example
 * <CustomLayoutEditor
 *   onSave={(layout) => saveAgentLayout(agentId, layout)}
 *   onCancel={() => setEditorOpen(false)}
 * />
 *
 * @example
 * // Edit existing layout
 * <CustomLayoutEditor
 *   initial={agent.customLayout}
 *   onSave={(layout) => saveAgentLayout(agentId, layout)}
 *   onQuickSave={(layout) => autoSave(layout)}
 *   onCancel={() => setEditorOpen(false)}
 * />
 */
export default function CustomLayoutEditor({ onSave, onQuickSave, onCancel, initial }: Props) {
  const { toast, confirmAsync } = useStudio();
  const [step, setStep] = useState<EditorStep>(initial ? "paint" : "size");
  const [cols, setCols] = useState(initial?.cols ?? 12);
  const [rows, setRows] = useState(initial?.rows ?? 10);

  const [layers, setLayers] = useState<CustomLayer[]>(initial?.layers ?? makeDefaultLayers(cols, rows));
  const [zoneTiles, setZoneTiles] = useState<LayoutZoneTile[]>(initial?.zoneTiles ?? []);
  const [avatarLayerOrder, setAvatarLayerOrder] = useState<number>(initial?.avatarLayerOrder ?? 2);

  // Facing direction for rest/work tile placement
  const [facingDir, setFacingDir] = useState<"up" | "down" | "left" | "right">("down");
  const facingDirRef = useRef(facingDir);
  useEffect(() => { facingDirRef.current = facingDir; }, [facingDir]);

  // Animation type for rest/work tile placement
  const [animType, setAnimType] = useState<"sit" | "idle" | "sleeping">("sit");
  const animTypeRef = useRef(animType);
  useEffect(() => { animTypeRef.current = animType; }, [animType]);

  // Active painting layer
  const [activeLayerId, setActiveLayerId] = useState<string>(() => initial?.layers?.[0]?.id ?? "");

  // Flip state for painting
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);

  // Selected tile per layer id
  const [selectedTiles, setSelectedTiles] = useState<Record<string, { r: number; c: number }>>({});

  // ── Multi-select ──────────────────────────────────────────────────────────
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  // React state drives redraws; msRef drives event-handler logic (no stale closures)
  const [msVisual, setMsVisual] = useState<{
    selCells: { r: number; c: number }[];
    rubber: { r1: number; c1: number; r2: number; c2: number } | null;
    moveDelta: { dr: number; dc: number } | null;
    stampGhost: { r: number; c: number } | null;
  }>({ selCells: [], rubber: null, moveDelta: null, stampGhost: null });
  const [spriteSelRect, setSpriteSelRect] = useState<{ r1: number; c1: number; r2: number; c2: number } | null>(null);
  // Ref holding sprite-rect being dragged out of picker onto canvas
  const pickerDragRectRef = useRef<{ r1: number; c1: number; r2: number; c2: number } | null>(null);
  const spriteSelRectRef = useRef(spriteSelRect);
  useEffect(() => { spriteSelRectRef.current = spriteSelRect; }, [spriteSelRect]);

  // Refs to keep latest state available inside event-handler closures
  const layersRef = useRef(layers);
  const zoneTilesRef = useRef(zoneTiles);
  const activeLayerIdRef = useRef(activeLayerId);
  const flipHRef = useRef(flipH);
  const flipVRef = useRef(flipV);
  const rowsRef = useRef(rows);
  const colsRef = useRef(cols);
  const stepRef = useRef(step);
  const multiSelectModeRef = useRef(multiSelectMode);
  const selectedTilesRef = useRef(selectedTiles);
  useEffect(() => { layersRef.current = layers; }, [layers]);
  useEffect(() => { zoneTilesRef.current = zoneTiles; }, [zoneTiles]);
  useEffect(() => { activeLayerIdRef.current = activeLayerId; }, [activeLayerId]);
  useEffect(() => { flipHRef.current = flipH; }, [flipH]);
  useEffect(() => { flipVRef.current = flipV; }, [flipV]);
  useEffect(() => { rowsRef.current = rows; }, [rows]);
  useEffect(() => { colsRef.current = cols; }, [cols]);
  useEffect(() => { stepRef.current = step; }, [step]);
  useEffect(() => { multiSelectModeRef.current = multiSelectMode; }, [multiSelectMode]);
  useEffect(() => { selectedTilesRef.current = selectedTiles; }, [selectedTiles]);

  // ── Copy / Paste refs ─────────────────────────────────────────────────────
  type CopiedContent =
    | { kind: 'sprite'; r1: number; c1: number; r2: number; c2: number; spriteSrc: string }
    | { kind: 'canvas'; tiles: { dr: number; dc: number; tile: LayoutTile }[] };
  const copiedSpriteRef = useRef<CopiedContent | null>(null);
  const [hasCopied, setHasCopied] = useState(false);
  const hoverCellRef = useRef<{ r: number; c: number } | null>(null);
  const [pasteGhost, setPasteGhost] = useState<{ r: number; c: number } | null>(null);
  const pasteGhostRef = useRef(pasteGhost);
  useEffect(() => { pasteGhostRef.current = pasteGhost; }, [pasteGhost]);

  // ── Undo / Redo ───────────────────────────────────────────────────────────
  type HistEntry = { layers: CustomLayer[]; zoneTiles: LayoutZoneTile[]; sheets: EmbeddedSheet[]; avatarLayerOrder: number; cols: number; rows: number };
  const [sheets, setSheets] = useState<EmbeddedSheet[]>(initial?.sheets ?? []);
  const historyState = useRef({ sheets, avatarLayerOrder, cols, rows });
  useEffect(() => { historyState.current = { sheets, avatarLayerOrder, cols, rows }; }, [sheets, avatarLayerOrder, cols, rows]);
  const undoStack = useRef<HistEntry[]>([]);
  const redoStack = useRef<HistEntry[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  // ── Canvas zoom / pan ───────────────────────────────────────────
  useState({ zoom: 1, pan: { x: 0, y: 0 } });
  useRef(1);
  useRef({ x: 0, y: 0 });
  useRef<HTMLDivElement>(null);
  useRef<() => void>(() => { });

  // ── Resizable divider (canvas ↔ right panel) ─────────────────────────────
  const [splitWidthPx, setSplitWidthPx] = useState(340);
  /** True while the divider is being dragged - the line stays accent. */
  const [isResizing, setIsResizing] = useState(false);
  const isResizingRef = useRef(false);
  const resizeStartXRef = useRef(0);
  const resizeStartWRef = useRef(0);

  // stable reference - all internals use refs/stable setters
  const pushHistory = useCallback(() => {
    undoStack.current = [...undoStack.current.slice(-49), { ...historyState.current, layers: layersRef.current, zoneTiles: zoneTilesRef.current }];
    redoStack.current = [];
    setCanUndo(true);
    setCanRedo(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function doUndo() {
    if (!undoStack.current.length) return;
    const entry = undoStack.current[undoStack.current.length - 1];
    undoStack.current = undoStack.current.slice(0, -1);
    redoStack.current = [{ ...historyState.current, layers: layersRef.current, zoneTiles: zoneTilesRef.current }, ...redoStack.current.slice(0, 49)];
    setSheets(entry.sheets);
    setCols(entry.cols);
    setRows(entry.rows);
    setAvatarLayerOrder(entry.avatarLayerOrder);
    setNewLayerSrc("/sprites/rooms.png");
    setActiveLayerId(active => entry.layers.some(layer => layer.id === active) ? active : entry.layers[0]?.id ?? "");
    setLayers(entry.layers);
    setZoneTiles(entry.zoneTiles);
    setCanUndo(undoStack.current.length > 0);
    setCanRedo(true);
  }
  function doRedo() {
    if (!redoStack.current.length) return;
    const entry = redoStack.current[0];
    redoStack.current = redoStack.current.slice(1);
    undoStack.current = [...undoStack.current.slice(-49), { ...historyState.current, layers: layersRef.current, zoneTiles: zoneTilesRef.current }];
    setSheets(entry.sheets);
    setCols(entry.cols);
    setRows(entry.rows);
    setAvatarLayerOrder(entry.avatarLayerOrder);
    setNewLayerSrc("/sprites/rooms.png");
    setActiveLayerId(active => entry.layers.some(layer => layer.id === active) ? active : entry.layers[0]?.id ?? "");
    setLayers(entry.layers);
    setZoneTiles(entry.zoneTiles);
    setCanUndo(true);
    setCanRedo(redoStack.current.length > 0);
  }

  // Sprite list from API
  const builtins: SpriteInfo[] = [{'name': 'borders', 'src': '/sprites/borders.png', 'cols': 17, 'rows': 23}, {'name': 'props', 'src': '/sprites/props.png', 'cols': 16, 'rows': 89}, {'name': 'rooms', 'src': '/sprites/rooms.png', 'cols': 17, 'rows': 23}];
  const [reading, setReading] = useState(false);
  const spriteList = [...builtins, ...sheets];
  const spriteFile = useRef<HTMLInputElement>(null);
  const replaceFile = useRef<HTMLInputElement>(null);
  const replaceTargetRef = useRef<string | null>(null);

  function pickReplacement(src: string) {
    replaceTargetRef.current = src;
    if (replaceFile.current) {
      replaceFile.current.value = "";
      replaceFile.current.click();
    }
  }

  async function replaceSheet(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    const target = replaceTargetRef.current;
    replaceTargetRef.current = null;
    if (!file || !target) return;
    if (!["image/png", "image/webp"].includes(file.type)) {
      toast.error("Choose PNG or WebP sprite sheets.");
      return;
    }
    setReading(true);
    try {
      const fresh = await readSheet(file);
      const existing = sheets.find(s => s.src === target);
      if (!existing) return;
      pushHistory();
      delete imgCache[target];
      imgRefs.current[target] = null;
      setSheets(prev => prev.map(s => s.src === target
        ? { ...s, png: fresh.png, cols: fresh.cols, rows: fresh.rows }
        : s));
      // If the replacement has fewer tiles, drop painted tiles that now fall
      // outside the sheet instead of leaving dangling sprite coordinates.
      const isTileOutOfRange = (t: LayoutTile | null) =>
        Boolean(t && t.spriteSrc === target && (t.spriteCol >= fresh.cols || t.spriteRow >= fresh.rows));
      setLayers(prev => prev.map(layer => {
        if (!layer.tiles.some(row => row.some(isTileOutOfRange))) return layer;
        return { ...layer, tiles: layer.tiles.map(row => row.map(t => isTileOutOfRange(t) ? null : t)) };
      }));
      setSelectedTiles({});
      setSpriteSelRect(null);
      toast.success(`Sheet "${existing.name}" replaced (${fresh.cols} x ${fresh.rows} tiles).`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Cannot read sprite sheet.");
    } finally {
      setReading(false);
    }
  }

  function renameSheet(src: string, rawName: string) {
    const name = rawName.trim();
    const existing = sheets.find(s => s.src === src);
    if (!existing || !name || name === existing.name) return;
    pushHistory();
    setSheets(prev => prev.map(s => s.src === src ? { ...s, name } : s));
  }

  async function removeSheet(src: string) {
    const existing = sheets.find(s => s.src === src);
    if (!existing) return;
    const usedLayers = layers.filter(l => l.spriteSrc === src).length;
    const tileCount = layers.reduce(
      (n, layer) => n + layer.tiles.reduce((m, row) => m + row.filter(t => t && t.spriteSrc === src).length, 0),
      0,
    );
    const detail = usedLayers || tileCount
      ? ` ${usedLayers} layer(s) and ${tileCount} painted tile(s) using it will switch back to the rooms sheet and those tiles will be cleared.`
      : "";
    const ok = await confirmAsync({
      title: `Delete sprite "${existing.name}"?`,
      message: `Remove this custom sprite sheet from the layout.${detail} You can Undo this change.`,
      destructive: true,
    });
    if (!ok) return;
    pushHistory();
    delete imgCache[src];
    imgRefs.current[src] = null;
    setSheets(prev => prev.filter(s => s.src !== src));
    setLayers(prev => prev.map(layer => ({
      ...layer,
      spriteSrc: layer.spriteSrc === src ? "/sprites/rooms.png" : layer.spriteSrc,
      tiles: layer.tiles.map(row => row.map(tile => tile && tile.spriteSrc === src ? null : tile)),
    })));
    setNewLayerSrc(prev => prev === src ? "/sprites/rooms.png" : prev);
    setSelectedTiles({});
    setSpriteSelRect(null);
    if (copiedSpriteRef.current?.kind === "sprite" && copiedSpriteRef.current.spriteSrc === src) {
      copiedSpriteRef.current = null;
      setHasCopied(false);
    }
    toast.success(`Sprite "${existing.name}" deleted.`);
  }

  async function addSheets(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!files.length) return;
    setReading(true);
    try {
      const incoming: EmbeddedSheet[] = [];
      await forEachSerial(files, async file => {
        if (!["image/png", "image/webp"].includes(file.type)) throw Error("Choose PNG or WebP sprite sheets.");
        const sheet = await readSheet(file);
        if (![...sheets, ...incoming].some(s => s.png === sheet.png)) incoming.push(sheet);
      });
      if (!incoming.length) throw Error("These sheets are already in this layout.");
      pushHistory();
      setSheets(prev => [...prev, ...incoming]);
      setNewLayerSrc(incoming[0].src);
      setNewLayerName(incoming[0].name);
      toast.success("Sheet added. Choose it on a layer or add a new layer.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Cannot read sprite sheet.");
    } finally { setReading(false); }
  }

  // Add-layer form state
  const [newLayerName, setNewLayerName] = useState("");
  const [newLayerOrder, setNewLayerOrder] = useState(2);
  const [newLayerSrc, setNewLayerSrc] = useState("/sprites/rooms.png");

  const getInfo = (src: string): SpriteInfo =>
    spriteList.find(s => s.src === src) ?? { name: src, src, cols: 16, rows: 16 };

  // ── Image preload refs ────────────────────────────────────────────────────
  const imgRefs = useRef<Record<string, HTMLImageElement | null>>({});
  const imgSrcRef = useRef<Record<string, string>>({});

  // Global mouse listener for canvas/panel divider resize
  useEffect(() => {
    function onMove(e: MouseEvent) {
      if (!isResizingRef.current) return;
      const dx = e.clientX - resizeStartXRef.current;
      // dx > 0 = dragged right → right panel shrinks; dx < 0 = dragged left → right panel grows
      setSplitWidthPx(Math.max(240, Math.min(520, resizeStartWRef.current - dx)));
    }
    function onUp() { isResizingRef.current = false; setIsResizing(false); }
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
  }, []);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Mutable ref for multi-select drag state (avoids stale closures in event handlers)
  const msRef = useRef<{
    phase: "idle" | "selecting" | "moving";
    dragStartCell: { r: number; c: number } | null;
    snapshot: { r: number; c: number; tile: LayoutTile | null }[];
    rubber: { r1: number; c1: number; r2: number; c2: number } | null;
    selCells: { r: number; c: number }[];
    moveDelta: { dr: number; dc: number } | null;
  }>({ phase: "idle", dragStartCell: null, snapshot: [], rubber: null, selCells: [], moveDelta: null });

  // ── Cancel multi-select selection ─────────────────────────────────────────
  function cancelMsSelection() {
    msRef.current.selCells = [];
    msRef.current.phase = "idle";
    msRef.current.rubber = null;
    msRef.current.moveDelta = null;
    pickerDragRectRef.current = null;
    setMsVisual({ selCells: [], rubber: null, moveDelta: null, stampGhost: null });
    setSpriteSelRect(null);
  }

  // ── Cancel paste mode ──────────────────────────────────────────────────────
  function cancelPaste() {
    copiedSpriteRef.current = null;
    setHasCopied(false);
    setPasteGhost(null);
  }

  // ── Execute paste at a canvas cell ────────────────────────────────────────
  function doPaste(hover: { r: number; c: number }, copied: { kind: 'sprite'; r1: number; c1: number; r2: number; c2: number; spriteSrc: string } | { kind: 'canvas'; tiles: { dr: number; dc: number; tile: LayoutTile }[] }) {
    const currentRows = rowsRef.current, currentCols = colsRef.current;
    const currentLayerId = activeLayerIdRef.current;
    pushHistory();
    if (copied.kind === 'canvas') {
      setLayers(prev => prev.map(l => {
        if (l.id !== currentLayerId) return l;
        const newTiles = l.tiles.map(row => [...row]);
        for (const { dr, dc, tile } of copied.tiles) {
          const tr = hover.r + dr, tc = hover.c + dc;
          if (tr >= 0 && tr < currentRows && tc >= 0 && tc < currentCols) newTiles[tr][tc] = { ...tile };
        }
        return { ...l, tiles: newTiles };
      }));
    } else {
      const minSr = Math.min(copied.r1, copied.r2), maxSr = Math.max(copied.r1, copied.r2);
      const minSc = Math.min(copied.c1, copied.c2), maxSc = Math.max(copied.c1, copied.c2);
      setLayers(prev => prev.map(l => {
        if (l.id !== currentLayerId) return l;
        const newTiles = l.tiles.map(row => [...row]);
        for (let dr = 0; dr <= maxSr - minSr; dr++) {
          for (let dc = 0; dc <= maxSc - minSc; dc++) {
            const tr = hover.r + dr, tc = hover.c + dc;
            if (tr >= 0 && tr < currentRows && tc >= 0 && tc < currentCols)
              newTiles[tr][tc] = { spriteSrc: copied.spriteSrc, spriteCol: minSc + dc, spriteRow: minSr + dr, flipH: flipHRef.current, flipV: flipVRef.current };
          }
        }
        return { ...l, tiles: newTiles };
      }));
    }
  }

  // Unified keyboard shortcuts: ESC, Del/Backspace, Ctrl+Z/Y/C/V
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      // Undo: Ctrl+Z
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
        e.preventDefault(); doUndo(); return;
      }
      // Redo: Ctrl+Y or Ctrl+Shift+Z
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))) {
        e.preventDefault(); doRedo(); return;
      }
      // Ctrl+C: copy canvas tiles (multi-select) OR sprite picker rect
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "c") {
        if (stepRef.current !== "paint") return;
        const currentLayerId = activeLayerIdRef.current;
        const layer = layersRef.current.find(l => l.id === currentLayerId);
        if (!layer) return;
        // Priority 1: canvas multi-select tiles
        const canvasSel = msRef.current.selCells;
        if (multiSelectModeRef.current && canvasSel.length > 0) {
          const minR = Math.min(...canvasSel.map(sc => sc.r));
          const minC = Math.min(...canvasSel.map(sc => sc.c));
          const canvasTiles = canvasSel
            .map(cell => ({ dr: cell.r - minR, dc: cell.c - minC, tile: layer.tiles[cell.r]?.[cell.c] }))
            .filter((x): x is { dr: number; dc: number; tile: LayoutTile } => x.tile !== null && x.tile !== undefined);
          if (canvasTiles.length > 0) {
            copiedSpriteRef.current = { kind: 'canvas', tiles: canvasTiles };
            setHasCopied(true);
            e.preventDefault();
          }
          return;
        }
        // Priority 2: sprite picker rect or single selected tile
        const rect = spriteSelRectRef.current;
        if (rect) {
          copiedSpriteRef.current = { kind: 'sprite', ...rect, spriteSrc: layer.spriteSrc };
          setHasCopied(true);
          e.preventDefault();
        } else {
          const sel = selectedTilesRef.current[currentLayerId];
          if (sel) {
            copiedSpriteRef.current = { kind: 'sprite', r1: sel.r, c1: sel.c, r2: sel.r, c2: sel.c, spriteSrc: layer.spriteSrc };
            setHasCopied(true);
            e.preventDefault();
          }
        }
        return;
      }
      // Ctrl+X: cut selected canvas tiles (copy + delete)
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "x") {
        if (stepRef.current !== "paint") return;
        const canvasSel = msRef.current.selCells;
        if (!multiSelectModeRef.current || canvasSel.length === 0) return;
        e.preventDefault();
        const currentLayerId = activeLayerIdRef.current;
        const layer = layersRef.current.find(l => l.id === currentLayerId);
        if (!layer) return;
        const minR = Math.min(...canvasSel.map(s => s.r));
        const minC = Math.min(...canvasSel.map(s => s.c));
        const tiles = canvasSel
          .map(cell => ({ dr: cell.r - minR, dc: cell.c - minC, tile: layer.tiles[cell.r]?.[cell.c] }))
          .filter((x): x is { dr: number; dc: number; tile: LayoutTile } => x.tile !== null && x.tile !== undefined);
        if (tiles.length === 0) return;
        copiedSpriteRef.current = { kind: 'canvas', tiles };
        setHasCopied(true);
        // Delete the source tiles
        pushHistory();
        setLayers(prev => prev.map(l => {
          if (l.id !== currentLayerId) return l;
          const newTiles = l.tiles.map(row => [...row]);
          for (const cell of canvasSel) {
            if (cell.r >= 0 && cell.r < newTiles.length && cell.c >= 0 && cell.c < newTiles[0].length) {
              newTiles[cell.r][cell.c] = null;
            }
          }
          return { ...l, tiles: newTiles };
        }));
        msRef.current.selCells = [];
        msRef.current.phase = "idle";
        setMsVisual({ selCells: [], rubber: null, moveDelta: null, stampGhost: null });
        return;
      }
      // Ctrl+V: paste at hover position
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "v") {
        const hover = hoverCellRef.current;
        const copied = copiedSpriteRef.current;
        if (!hover || !copied || stepRef.current !== "paint") return;
        e.preventDefault();
        doPaste(hover, copied);
        return;
      }
      // ESC: cancel paste mode first, then cancel multi-select
      if (e.key === "Escape") {
        if (copiedSpriteRef.current) { copiedSpriteRef.current = null; setHasCopied(false); setPasteGhost(null); return; }
        if (multiSelectModeRef.current) { cancelMsSelection(); }
        return;
      }
      if (!multiSelectMode) return;
      // Del / Backspace: delete selected tiles
      if ((e.key === "Delete" || e.key === "Backspace") && msRef.current.selCells.length > 0) {
        e.preventDefault();
        pushHistory();
        const sel = [...msRef.current.selCells];
        setLayers(prev => prev.map(l => {
          if (l.id !== activeLayerIdRef.current) return l;
          const newTiles = l.tiles.map(row => [...row]);
          for (const sc of sel) { newTiles[sc.r][sc.c] = null; }
          return { ...l, tiles: newTiles };
        }));
        msRef.current.selCells = [];
        msRef.current.phase = "idle";
        setMsVisual({ selCells: [], rubber: null, moveDelta: null, stampGhost: null });
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [multiSelectMode, hasCopied]);
  // ── Document-level listeners: picker → canvas stamp drag ─────────────────
  // Handles the gap between picker element and canvas element.
  // Attached once on mount; all values accessed via stable refs.
  useEffect(() => {
    function onDocMouseMove(e: MouseEvent) {
      if (!pickerDragRectRef.current) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const T = DISPLAY_TILE;
      const c = Math.floor((e.clientX - rect.left) * (canvas.width / rect.width) / T);
      const r = Math.floor((e.clientY - rect.top) * (canvas.height / rect.height) / T);
      if (r >= 0 && r < rowsRef.current && c >= 0 && c < colsRef.current) {
        setMsVisual(v => ({ ...v, stampGhost: { r, c } }));
      } else {
        setMsVisual(v => ({ ...v, stampGhost: null }));
      }
    }
    function onDocMouseUp(e: MouseEvent) {
      if (!pickerDragRectRef.current) return;
      const sr = pickerDragRectRef.current;
      pickerDragRectRef.current = null;
      setMsVisual(v => ({ ...v, stampGhost: null }));
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const T = DISPLAY_TILE;
      const c = Math.floor((e.clientX - rect.left) * (canvas.width / rect.width) / T);
      const r = Math.floor((e.clientY - rect.top) * (canvas.height / rect.height) / T);
      const R = rowsRef.current, C = colsRef.current;
      if (r < 0 || r >= R || c < 0 || c >= C) return;
      const minSr = Math.min(sr.r1, sr.r2), maxSr = Math.max(sr.r1, sr.r2);
      const minSc = Math.min(sr.c1, sr.c2), maxSc = Math.max(sr.c1, sr.c2);
      pushHistory();
      setLayers(prev => prev.map(l => {
        if (l.id !== activeLayerIdRef.current) return l;
        const newTiles = l.tiles.map(row => [...row]);
        for (let dr = 0; dr <= maxSr - minSr; dr++) {
          for (let dc = 0; dc <= maxSc - minSc; dc++) {
            const tr = r + dr; const tc = c + dc;
            if (tr < R && tc < C) {
              newTiles[tr][tc] = { spriteSrc: l.spriteSrc, spriteCol: minSc + dc, spriteRow: minSr + dr, flipH: flipHRef.current, flipV: flipVRef.current };
            }
          }
        }
        return { ...l, tiles: newTiles };
      }));
    }
    document.addEventListener("mousemove", onDocMouseMove);
    document.addEventListener("mouseup", onDocMouseUp);
    return () => {
      document.removeEventListener("mousemove", onDocMouseMove);
      document.removeEventListener("mouseup", onDocMouseUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pushHistory]);

  // ── Redraw ────────────────────────────────────────────────────────────────
  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const T = DISPLAY_TILE;
    canvas.width = cols * T;
    canvas.height = rows * T;
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = themeColor("--bg-code", "#101113");
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const sorted = sortedCopy(layers, (a, b) => a.order - b.order);
    let avatarDrawn = false;

    for (const layer of sorted) {
      // Draw avatar placeholder BEFORE this layer if avatar order slots here
      if (!avatarDrawn && avatarLayerOrder <= layer.order) {
        avatarDrawn = true;
        // visual hint in edit mode
        if (step === "paint" || step === "layers") {
          ctx.fillStyle = themeColor("--accent", "#e4e4e7", 0.05);
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
      }

      // Skip hidden layers
      if (layer.visible === false) continue;

      const img = imgRefs.current[layer.spriteSrc] ?? null;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const tile = layer.tiles[r]?.[c];
          if (tile && img) {
            if (tile.flipH || tile.flipV) {
              ctx.save();
              ctx.translate(c * T + T / 2, r * T + T / 2);
              ctx.scale(tile.flipH ? -1 : 1, tile.flipV ? -1 : 1);
              ctx.drawImage(img,
                tile.spriteCol * SPRITE_TILE, tile.spriteRow * SPRITE_TILE, SPRITE_TILE, SPRITE_TILE,
                -T / 2, -T / 2, T, T
              );
              ctx.restore();
            } else {
              ctx.drawImage(img,
                tile.spriteCol * SPRITE_TILE, tile.spriteRow * SPRITE_TILE, SPRITE_TILE, SPRITE_TILE,
                c * T, r * T, T, T
              );
            }
          }
        }
      }
    }

    // Zone overlays - only show tiles for the active step; on "done" show all
    const stepZones = step === "done"
      ? zoneTiles
      : (step === "walk" || step === "rest" || step === "work" || step === "team_work") ? zoneTiles.filter(z => z.zone === step)
        : [];
    for (const z of stepZones) {
      const colors: Record<string, string> = {
        walk: "rgba(59,130,246,0.35)",
        rest: "rgba(34,197,94,0.35)",
        work: "rgba(249,115,22,0.45)",
        team_work: "rgba(244,114,182,0.45)",
      };
      ctx.fillStyle = colors[z.zone] ?? "transparent";
      ctx.fillRect(z.x * T, z.y * T, T, T);
      ctx.font = `${T * 0.55}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const labels: Record<string, string> = { walk: "W", rest: "R", work: "J", team_work: "T" };
      ctx.fillText(labels[z.zone] ?? "", z.x * T + T / 2, z.y * T + T / 2);
      // Draw facing arrow + animType badge for rest/work tiles
      if (z.zone === "rest" || z.zone === "work" || z.zone === "team_work") {
        if (z.facing) {
          const arrowMap: Record<string, string> = { up: "▲", down: "▼", left: "◀", right: "▶" };
          ctx.font = `bold ${T * 0.32}px sans-serif`;
          ctx.fillStyle = "rgba(255,255,255,0.9)";
          ctx.fillText(arrowMap[z.facing] ?? "", z.x * T + T / 2, z.y * T + T * 0.85);
        }
        // animType badge in top-right corner
        const aType = z.animType ?? "sit";
        ctx.font = `bold ${T * 0.22}px sans-serif`;
        ctx.fillStyle = aType === "sit" ? "rgba(253,224,71,0.95)" : aType === "sleeping" ? "rgba(167,139,250,0.95)" : "rgba(134,239,172,0.95)";
        ctx.textAlign = "right";
        ctx.fillText(aType === "sit" ? "SIT" : aType === "sleeping" ? "ZZZ" : "IDLE", z.x * T + T - 2, z.y * T + T * 0.26);
      }
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
    }

    // ── Multi-select overlays (paint step only) ───────────────────────────
    if (step === "paint") {
      const { selCells: msCells, rubber: msRubber, moveDelta } = msVisual;
      // Confirmed selected cells
      for (const cell of msCells) {
        ctx.fillStyle = themeColor("--accent", "#e4e4e7", 0.28);
        ctx.fillRect(cell.c * T, cell.r * T, T, T);
        ctx.strokeStyle = themeColor("--accent", "#e4e4e7");
        ctx.lineWidth = 1.5;
        ctx.strokeRect(cell.c * T + 1, cell.r * T + 1, T - 2, T - 2);
        ctx.lineWidth = 1;
      }
      // Move preview ghost at drag offset
      if (moveDelta && msCells.length > 0) {
        for (const cell of msCells) {
          const nr = cell.r + moveDelta.dr; const nc = cell.c + moveDelta.dc;
          if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) {
            ctx.fillStyle = themeColor("--accent", "#e4e4e7", 0.16);
            ctx.fillRect(nc * T, nr * T, T, T);
            ctx.strokeStyle = themeColor("--border-hover", "#525660");
            ctx.setLineDash([3, 3]);
            ctx.strokeRect(nc * T + 1, nr * T + 1, T - 2, T - 2);
            ctx.setLineDash([]);
          }
        }
      }
      // Stamp ghost (dragging sprites from picker onto canvas)
      if (msVisual.stampGhost && pickerDragRectRef.current) {
        const sr = pickerDragRectRef.current;
        const minSr = Math.min(sr.r1, sr.r2), maxSr = Math.max(sr.r1, sr.r2);
        const minSc = Math.min(sr.c1, sr.c2), maxSc = Math.max(sr.c1, sr.c2);
        const al = layers.find(l => l.id === activeLayerId);
        const sImg = al ? (imgRefs.current[al.spriteSrc] ?? null) : null;
        for (let dr2 = 0; dr2 <= maxSr - minSr; dr2++) {
          for (let dc2 = 0; dc2 <= maxSc - minSc; dc2++) {
            const tr = msVisual.stampGhost.r + dr2;
            const tc = msVisual.stampGhost.c + dc2;
            if (tr >= 0 && tr < rows && tc >= 0 && tc < cols) {
              ctx.save();
              ctx.globalAlpha = 0.6;
              if (sImg) ctx.drawImage(sImg, (minSc + dc2) * SPRITE_TILE, (minSr + dr2) * SPRITE_TILE, SPRITE_TILE, SPRITE_TILE, tc * T, tr * T, T, T);
              ctx.restore();
              ctx.strokeStyle = themeColor("--accent", "#e4e4e7");
              ctx.setLineDash([3, 3]);
              ctx.strokeRect(tc * T + 0.5, tr * T + 0.5, T - 1, T - 1);
              ctx.setLineDash([]);
            }
          }
        }
      }
      // Paste ghost (Ctrl+C / Ctrl+V preview)
      if (pasteGhostRef.current && copiedSpriteRef.current) {
        const pg = pasteGhostRef.current;
        const cp = copiedSpriteRef.current;
        if (cp.kind === 'canvas') {
          for (const { dr, dc, tile } of cp.tiles) {
            const tr = pg.r + dr, tc = pg.c + dc;
            if (tr >= 0 && tr < rows && tc >= 0 && tc < cols) {
              const tileImg = imgRefs.current[tile.spriteSrc] ?? null;
              ctx.save();
              ctx.globalAlpha = 0.6;
              if (tileImg) {
                if (tile.flipH || tile.flipV) {
                  ctx.translate(tc * T + T / 2, tr * T + T / 2);
                  ctx.scale(tile.flipH ? -1 : 1, tile.flipV ? -1 : 1);
                  ctx.drawImage(tileImg, tile.spriteCol * SPRITE_TILE, tile.spriteRow * SPRITE_TILE, SPRITE_TILE, SPRITE_TILE, -T / 2, -T / 2, T, T);
                } else {
                  ctx.drawImage(tileImg, tile.spriteCol * SPRITE_TILE, tile.spriteRow * SPRITE_TILE, SPRITE_TILE, SPRITE_TILE, tc * T, tr * T, T, T);
                }
              }
              ctx.restore();
              ctx.strokeStyle = themeColor("--accent", "#e4e4e7");
              ctx.setLineDash([3, 3]);
              ctx.strokeRect(tc * T + 0.5, tr * T + 0.5, T - 1, T - 1);
              ctx.setLineDash([]);
            }
          }
        } else {
          const minSr = Math.min(cp.r1, cp.r2), maxSr = Math.max(cp.r1, cp.r2);
          const minSc = Math.min(cp.c1, cp.c2), maxSc = Math.max(cp.c1, cp.c2);
          const cpImg = imgRefs.current[cp.spriteSrc] ?? null;
          for (let dr2 = 0; dr2 <= maxSr - minSr; dr2++) {
            for (let dc2 = 0; dc2 <= maxSc - minSc; dc2++) {
              const tr = pg.r + dr2, tc = pg.c + dc2;
              if (tr >= 0 && tr < rows && tc >= 0 && tc < cols) {
                ctx.save();
                ctx.globalAlpha = 0.6;
                if (cpImg) ctx.drawImage(cpImg, (minSc + dc2) * SPRITE_TILE, (minSr + dr2) * SPRITE_TILE, SPRITE_TILE, SPRITE_TILE, tc * T, tr * T, T, T);
                ctx.restore();
                ctx.strokeStyle = themeColor("--accent", "#e4e4e7");
                ctx.setLineDash([3, 3]);
                ctx.strokeRect(tc * T + 0.5, tr * T + 0.5, T - 1, T - 1);
                ctx.setLineDash([]);
              }
            }
          }
        }
      }
      // Rubber-band rect
      if (msRubber) {
        const minR = Math.min(msRubber.r1, msRubber.r2); const maxR = Math.max(msRubber.r1, msRubber.r2);
        const minC = Math.min(msRubber.c1, msRubber.c2); const maxC = Math.max(msRubber.c1, msRubber.c2);
        ctx.fillStyle = themeColor("--accent", "#e4e4e7", 0.1);
        ctx.fillRect(minC * T, minR * T, (maxC - minC + 1) * T, (maxR - minR + 1) * T);
        ctx.strokeStyle = themeColor("--accent", "#e4e4e7");
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1.5;
        ctx.strokeRect(minC * T + 0.5, minR * T + 0.5, (maxC - minC + 1) * T - 1, (maxR - minR + 1) * T - 1);
        ctx.setLineDash([]);
        ctx.lineWidth = 1;
      }
    }

    // Grid lines
    ctx.strokeStyle = themeColor("--border", "#26282d", 0.7);
    for (let r = 0; r <= rows; r++) { ctx.beginPath(); ctx.moveTo(0, r * T); ctx.lineTo(cols * T, r * T); ctx.stroke(); }
    for (let c = 0; c <= cols; c++) { ctx.beginPath(); ctx.moveTo(c * T, 0); ctx.lineTo(c * T, rows * T); ctx.stroke(); }

    // Work slot labels (visible only on work or done step)
    (step === "work" || step === "done" ? zoneTiles : []).filter(z => z.zone === "work").forEach((z, i) => {
      ctx.fillStyle = themeColor("--text", "#e4e4e7");
      ctx.font = `bold ${T * 0.32}px sans-serif`;
      ctx.textAlign = "center";
      ctx.fillText(`W${i + 1}`, z.x * T + T / 2, z.y * T + T * 0.82);
      ctx.textAlign = "left";
    });

    // Active layer highlight border
    if (step === "paint" && activeLayerId) {
      ctx.strokeStyle = themeColor("--accent", "#e4e4e7", 0.6);
      ctx.lineWidth = 2;
      ctx.strokeRect(1, 1, canvas.width - 2, canvas.height - 2);
      ctx.lineWidth = 1;
    }
  }, [cols, rows, layers, zoneTiles, avatarLayerOrder, step, activeLayerId, msVisual]);

  useEffect(() => {
    const srcs = new Set<string>();
    layers.forEach(l => { if (l.spriteSrc) srcs.add(l.spriteSrc); });
    srcs.forEach(src => {
      const source = sheets.find(s => s.src === src)?.png ?? src;
      // Reload when a custom sheet is re-uploaded (or restored by Undo) even
      // though its spriteSrc identity stays the same.
      if (!imgRefs.current[src] || imgSrcRef.current[src] !== source) {
        imgSrcRef.current[src] = source;
        loadImage(source)
          .then(img => {
            if (imgSrcRef.current[src] !== source) return;
            imgRefs.current[src] = img;
            redraw();
          })
          .catch(() => { });
      }
    });
  }, [layers, sheets, redraw]);

  useEffect(() => { redraw(); }, [redraw]);

  // ── Apply size ────────────────────────────────────────────────────────────
  function applySize() {
    setLayers(prev => prev.map(l => {
      const newTiles = makeEmptyTiles(cols, rows);
      for (let r = 0; r < Math.min(rows, l.tiles.length); r++)
        for (let c = 0; c < Math.min(cols, (l.tiles[r] ?? []).length); c++)
          newTiles[r][c] = l.tiles[r][c];
      return { ...l, tiles: newTiles };
    }));
    setZoneTiles(prev => prev.filter(z => z.x < cols && z.y < rows));
    setStep("layers");
  }

  // ── Layer CRUD ────────────────────────────────────────────────────────────
  function addLayer() {
    if (layers.length >= MAX_LAYERS) return;
    const name = newLayerName.trim() || `Layer ${layers.length + 1}`;
    const order = Math.max(1, Math.min(10, newLayerOrder));
    pushHistory();
    const id = newId();
    setActiveLayerId(id);
    setLayers(prev => [...prev, {
      id, name, order, spriteSrc: newLayerSrc,
      tiles: makeEmptyTiles(cols, rows),
    }]);
    setNewLayerName("");
  }

  function deleteLayer(id: string) {
    pushHistory();
    setLayers(prev => prev.filter(l => l.id !== id));
    if (activeLayerId === id) setActiveLayerId(layers.find(l => l.id !== id)?.id ?? "");
  }

  function updateLayer(id: string, patch: Partial<Omit<CustomLayer, "id">>) {
    setLayers(prev => prev.map(l => l.id === id ? { ...l, ...patch } : l));
  }

  // ── Canvas paint ──────────────────────────────────────────────────────────
  const paintingRef = useRef(false);
  const activeButtonsRef = useRef(0);

  const getTileFromEvent = useCallback((e: React.MouseEvent<HTMLCanvasElement> | MouseEvent) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      c: Math.floor((e.clientX - rect.left) * (canvas.width / rect.width) / DISPLAY_TILE),
      r: Math.floor((e.clientY - rect.top) * (canvas.height / rect.height) / DISPLAY_TILE),
    };
  }, []);

  const doPasteRef = useCommittedRef(doPaste);
  // Stable ref-based paint handler - no stale closure issues
  const handleCanvasClick = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const { c, r } = getTileFromEvent(e);
    const currentRows = rowsRef.current, currentCols = colsRef.current;
    const currentLayerId = activeLayerIdRef.current;
    if (c < 0 || c >= currentCols || r < 0 || r >= currentRows) return;
    const isRight = e.button === 2;
    const gridStepSize = stepRef.current;

    // Paste mode: left-click anywhere on canvas pastes at that cell
    if (!isRight && gridStepSize === "paint" && copiedSpriteRef.current) {
      const copied = copiedSpriteRef.current;
      doPasteRef.current({ r, c }, copied);
      return;
    }

    if (gridStepSize === "paint") {
      const sel = selectedTilesRef.current[currentLayerId];
      if (isRight) {
        setLayers(prev => prev.map(l => {
          if (l.id !== currentLayerId) return l;
          const newTiles = l.tiles.map(row => [...row]);
          newTiles[r][c] = null;
          return { ...l, tiles: newTiles };
        }));
      } else if (sel) {
        setLayers(prev => prev.map(l => {
          if (l.id !== currentLayerId) return l;
          const newTiles = l.tiles.map(row => [...row]);
          newTiles[r][c] = { spriteSrc: l.spriteSrc, spriteCol: sel.c, spriteRow: sel.r, flipH: flipHRef.current, flipV: flipVRef.current };
          return { ...l, tiles: newTiles };
        }));
      }
      // left click + no sprite selected → no-op
    } else if (gridStepSize === "walk" || gridStepSize === "rest" || gridStepSize === "work" || gridStepSize === "team_work") {
      const zone = gridStepSize as "walk" | "rest" | "work" | "team_work";
      if (isRight) {
        setZoneTiles(prev => prev.filter(z => !(z.x === c && z.y === r)));
      } else {
        const posed = zone === "rest" || zone === "work" || zone === "team_work";
        const facing = posed ? facingDirRef.current : undefined;
        const anim = posed ? animTypeRef.current : undefined;
        setZoneTiles(prev => [...prev.filter(z => !(z.x === c && z.y === r)), { x: c, y: r, zone, ...(facing ? { facing } : {}), ...(anim ? { animType: anim } : {}) }]);
      }
    }
  }, [getTileFromEvent, doPasteRef]);

  const handleMouseDown = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    // If a picker-to-canvas stamp drag is in progress, ignore canvas mousedown
    if (pickerDragRectRef.current) return;
    const { c, r } = getTileFromEvent(e);
    const currentRows = rowsRef.current, currentCols = colsRef.current;
    const currentLayerId = activeLayerIdRef.current;

    // Paste mode priority: if something is copied, click to paste even in multi-select mode
    if (e.button === 0 && stepRef.current === "paint" && copiedSpriteRef.current) {
      handleCanvasClick(e);
      return;
    }

    if (stepRef.current === "paint" && multiSelectModeRef.current) {
      if (c < 0 || c >= currentCols || r < 0 || r >= currentRows) return;
      // Right-click = multi-delete selected tiles
      if (e.button === 2) {
        e.preventDefault();
        const sel = msRef.current.selCells;
        if (sel.some(sc => sc.r === r && sc.c === c)) {
          pushHistory();
          setLayers(prev => prev.map(l => {
            if (l.id !== currentLayerId) return l;
            const newTiles = l.tiles.map(row => [...row]);
            for (const sc of sel) { if (sc.r < currentRows && sc.c < currentCols) newTiles[sc.r][sc.c] = null; }
            return { ...l, tiles: newTiles };
          }));
          msRef.current.selCells = [];
          msRef.current.phase = "idle";
          setMsVisual({ selCells: [], rubber: null, moveDelta: null, stampGhost: null });
        }
        return;
      }
      const isOnSelected = msRef.current.selCells.some(sc => sc.r === r && sc.c === c);
      if (isOnSelected) {
        // Start MOVE drag - snapshot current tiles for this selection using layersRef
        msRef.current.phase = "moving";
        msRef.current.dragStartCell = { r, c };
        const layer = layersRef.current.find(l => l.id === currentLayerId);
        msRef.current.snapshot = msRef.current.selCells.map(sc => ({
          r: sc.r, c: sc.c, tile: layer?.tiles[sc.r]?.[sc.c] ?? null,
        }));
        msRef.current.moveDelta = { dr: 0, dc: 0 };
        setMsVisual(v => ({ ...v, moveDelta: { dr: 0, dc: 0 } }));
      } else {
        // Start rubber-band SELECTION - clear previous selection
        msRef.current.phase = "selecting";
        msRef.current.dragStartCell = { r, c };
        msRef.current.rubber = { r1: r, c1: c, r2: r, c2: c };
        msRef.current.selCells = [];
        msRef.current.moveDelta = null;
        setMsVisual({ selCells: [], rubber: { r1: r, c1: c, r2: r, c2: c }, moveDelta: null, stampGhost: null });
      }
      return;
    }
    paintingRef.current = true;
    activeButtonsRef.current = e.buttons;
    pushHistory();
    handleCanvasClick(e);
  }, [getTileFromEvent, handleCanvasClick, pushHistory]);

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    // Always track hover cell for paste ghost
    if (stepRef.current === "paint") {
      const hp = getTileFromEvent(e);
      hoverCellRef.current = hp;
      if (copiedSpriteRef.current) {
        const currentRows = rowsRef.current, currentCols = colsRef.current;
        setPasteGhost(hp.r >= 0 && hp.r < currentRows && hp.c >= 0 && hp.c < currentCols ? { r: hp.r, c: hp.c } : null);
      }
    }
    if (stepRef.current === "paint" && multiSelectModeRef.current) {
      const { c, r } = getTileFromEvent(e);
      const ms = msRef.current;
      const currentRows = rowsRef.current, currentCols = colsRef.current;
      // Dragging from sprite picker onto canvas (doc-level handlers manage stamp, this just blocks other logic)
      if (pickerDragRectRef.current && e.buttons > 0) {
        if (r >= 0 && r < currentRows && c >= 0 && c < currentCols) {
          setMsVisual(v => ({ ...v, stampGhost: { r, c } }));
        }
        return;
      }
      if (ms.phase === "selecting" && ms.dragStartCell) {
        ms.rubber = { r1: ms.dragStartCell.r, c1: ms.dragStartCell.c, r2: r, c2: c };
        setMsVisual(v => ({ ...v, rubber: { ...ms.rubber! } }));
      } else if (ms.phase === "moving" && ms.dragStartCell) {
        const dr = r - ms.dragStartCell.r;
        const dc = c - ms.dragStartCell.c;
        ms.moveDelta = { dr, dc };
        setMsVisual(v => ({ ...v, moveDelta: { dr, dc } }));
      }
      return;
    }
    if (!paintingRef.current) return;
    activeButtonsRef.current = e.buttons;
    handleCanvasClick({
      ...e,
      preventDefault: () => e.preventDefault(),
      button: (e.buttons & 2) ? 2 : 0,
    } as unknown as React.MouseEvent<HTMLCanvasElement>);
  }, [getTileFromEvent, handleCanvasClick]);

  const handleMouseUp = useCallback((_e: React.MouseEvent<HTMLCanvasElement>) => {
    // Stamp drop is handled by doc-level mouseup - skip canvas handler for it
    if (pickerDragRectRef.current) return;
    if (stepRef.current === "paint" && multiSelectModeRef.current) {
      const ms = msRef.current;
      const currentRows = rowsRef.current, currentCols = colsRef.current;
      const currentLayerId = activeLayerIdRef.current;
      if (ms.phase === "selecting" && ms.rubber) {
        // Finalize rubber-band → select cells using layersRef (always current)
        const { r1, c1, r2, c2 } = ms.rubber;
        const minR = Math.min(r1, r2), maxR = Math.max(r1, r2);
        const minC = Math.min(c1, c2), maxC = Math.max(c1, c2);
        const cells: { r: number; c: number }[] = [];
        const layer = layersRef.current.find(l => l.id === currentLayerId);
        for (let rr = minR; rr <= maxR; rr++) {
          for (let cc = minC; cc <= maxC; cc++) {
            if (layer?.tiles[rr]?.[cc] != null) cells.push({ r: rr, c: cc });
          }
        }
        ms.selCells = cells;
        ms.rubber = null;
        ms.phase = "idle";
        setMsVisual({ selCells: cells, rubber: null, moveDelta: null, stampGhost: null });
      } else if (ms.phase === "moving" && ms.moveDelta) {
        const { dr, dc } = ms.moveDelta;
        if (dr !== 0 || dc !== 0) {
          pushHistory();
          setLayers(prev => prev.map(l => {
            if (l.id !== currentLayerId) return l;
            const newTiles = l.tiles.map(row => [...row]);
            for (const s of ms.snapshot) { newTiles[s.r][s.c] = null; }
            for (const s of ms.snapshot) {
              const nr = s.r + dr; const nc = s.c + dc;
              if (nr >= 0 && nr < currentRows && nc >= 0 && nc < currentCols) newTiles[nr][nc] = s.tile;
            }
            return { ...l, tiles: newTiles };
          }));
        }
        const newSel = ms.selCells
          .map(sc => ({ r: sc.r + dr, c: sc.c + dc }))
          .filter(sc => sc.r >= 0 && sc.r < currentRows && sc.c >= 0 && sc.c < currentCols);
        ms.selCells = newSel;
        ms.moveDelta = null;
        ms.phase = "idle";
        setMsVisual({ selCells: newSel, rubber: null, moveDelta: null, stampGhost: null });
      } else {
        ms.phase = "idle";
      }
      return;
    }
    paintingRef.current = false;
    activeButtonsRef.current = 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pushHistory]);
  const workCount = zoneTiles.filter(z => z.zone === "work").length;
  const restCount = zoneTiles.filter(z => z.zone === "rest").length;
  const walkCount = zoneTiles.filter(z => z.zone === "walk").length;
  const teamWorkCount = zoneTiles.filter(z => z.zone === "team_work").length;

  // ── Export / Import layout ────────────────────────────────────────────────
  const layoutFileRef = useRef<HTMLInputElement>(null);

  function handleExportLayout() {
    try {
      const layout: CustomLayout = { cols, rows, layers, zoneTiles, avatarLayerOrder, sheets };
      downloadJson(buildLayoutFilename(layout), serializeLayoutFile(layout));
      toast.success("Layout exported.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Export failed.");
    }
  }

  async function handleImportLayoutFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-picking the same file
    if (!file) return;
    try {
      const layout = parseLayoutFile(await file.text());
      pushHistory();
      cancelMsSelection();
      cancelPaste();
      setCols(layout.cols);
      setRows(layout.rows);
      setSheets(layout.sheets ?? []);
      setLayers(layout.layers);
      setZoneTiles(layout.zoneTiles);
      setAvatarLayerOrder(layout.avatarLayerOrder);
      setActiveLayerId(layout.layers[0]?.id ?? "");
      setSelectedTiles({});
      setSpriteSelRect(null);
      setStep("paint");
      toast.success(`Imported layout from "${file.name}".`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Import failed.");
    }
  }

  function handleDone() {
    onSave({ cols, rows, layers, zoneTiles, avatarLayerOrder, sheets });
  }

  const stepIndex = STEPS.findIndex(s => s.key === step);
  const currentStep = STEPS[stepIndex];
  const activeLayer = layers.find(l => l.id === activeLayerId) ?? null;
  const activeSel = activeLayerId ? (selectedTiles[activeLayerId] ?? null) : null;
  const sortedLayers = sortedCopy(layers, (a, b) => a.order - b.order);

  return (
    <div className="flex flex-col gap-4">
      {/* Step bar */}
      <div className="flex gap-1 flex-wrap">
        {STEPS.map((s, i) => (
          <button key={s.key}
            onClick={() => setStep(s.key)}
            className="text-[11px] px-[10px] py-1 rounded-[6px] w-[116px] text-center border border-[var(--border)] cursor-pointer"
            style={{
              background: step === s.key ? "var(--brand-soft)" : i <= stepIndex ? "var(--surface-muted)" : "transparent",
              color: step === s.key ? "var(--text)" : "var(--text-muted)",
              borderColor: step === s.key ? "var(--brand-border)" : "var(--border)",
              fontWeight: step === s.key ? 700 : 400,
            }}
          >{s.label}</button>
        ))}
      </div>

      {/* Step description */}
      <div className="text-[13px] text-[var(--text-muted)] bg-[var(--surface-muted)] rounded-[6px] px-3 py-2">
        {currentStep?.desc}
      </div>

      {/* ── Import / Export ── */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-[12px] font-semibold text-[var(--text-muted)]">Layout file</span>
        <button
          onClick={handleExportLayout}
          title="Download this room design as a .json file"
          className="text-[12px] px-3 py-[5px] rounded-[6px] border border-[var(--border)] bg-[var(--surface-muted)] cursor-pointer text-[var(--text)] flex items-center gap-1"
        ><Download size={13} /> Export</button>
        <button
          onClick={() => layoutFileRef.current?.click()}
          title="Load a room design exported earlier"
          className="text-[12px] px-3 py-[5px] rounded-[6px] border border-[var(--border)] bg-[var(--surface-muted)] cursor-pointer text-[var(--text)] flex items-center gap-1"
        ><Upload size={13} /> Import</button>
        <input
          ref={layoutFileRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={handleImportLayoutFile}
        />
        <span className="text-[11px] text-[var(--text-muted)]">
          Saves this room as .json, or loads a layout file you exported earlier.
        </span>
      </div>

      {/* ── Step: Size ── */}
      {step === "size" && (
        <div className="flex flex-col gap-3 max-w-[320px]">
          <div>
            <label className="text-[13px] font-semibold block mb-1">
              Width (tiles): <span className="text-[var(--accent)]">{cols}</span>
            </label>
            <input type="range" min={5} max={30} value={cols} onChange={e => setCols(Number(e.target.value))} className="w-full" />
          </div>
          <div>
            <label className="text-[13px] font-semibold block mb-1">
              Height (tiles): <span className="text-[var(--accent)]">{rows}</span>
            </label>
            <input type="range" min={5} max={24} value={rows} onChange={e => setRows(Number(e.target.value))} className="w-full" />
          </div>
          <div className="text-[12px] text-[var(--text-muted)]">
            Canvas: {cols * DISPLAY_TILE}×{rows * DISPLAY_TILE}px &nbsp;|&nbsp; {cols}×{rows} tiles
          </div>
          <button onClick={applySize} className="wa-action-primary self-start px-4 py-[6px] rounded text-[12px] cursor-pointer font-semibold">Apply Size & Continue →</button>
        </div>
      )}

      {/* ── Step: Layers ── */}
      {step === "layers" && (
        <div className="max-w-[700px]">
          <div className="font-semibold text-[13px] mb-[10px]">
            Layer Stack &nbsp;
            <span className="font-normal text-[var(--text-muted)] text-[11px]">
              ({layers.length}/{MAX_LAYERS}) - lower order = drawn first (background)
            </span>
          </div>

          {/* Avatar marker row */}
          <div className="flex items-center gap-2 px-3 py-2 rounded-[6px] bg-[var(--brand-soft)] border border-[var(--brand-border)] mb-2 text-[12px]">
            <span className="text-[16px]"><User size={16} /></span>
            <span className="flex-1 font-semibold text-[var(--text)]">Avatar (agent sprites)</span>
            <span className="text-[var(--text-muted)] text-[11px]">Render order:</span>
            <input
              type="number" min={1} max={10} value={avatarLayerOrder}
              onChange={e => setAvatarLayerOrder(Math.max(1, Math.min(10, Number(e.target.value))))}
              className="w-[52px] text-[12px] px-[6px] py-[3px] rounded border border-[var(--border)] bg-[var(--surface)] text-center"
            />
            <span className="text-[11px] text-[var(--text-muted)]">(between tile layers)</span>
          </div>

          <div className="mb-3 grid gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <input hidden type="file" multiple accept="image/png,image/webp" ref={spriteFile} onChange={addSheets} />
              <input hidden type="file" accept="image/png,image/webp" ref={replaceFile} onChange={replaceSheet} />
              <button type="button" disabled={reading} onClick={() => spriteFile.current?.click()}
                className="inline-flex items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 font-semibold">
                <Upload size={14} /> {reading ? "Reading..." : "Add sprite sheets"}
              </button>
              <span className="text-[var(--text-muted)]">PNG or WebP, 32 x 32 tiles. Saved with this layout.</span>
            </div>
            {sheets.length > 0 && (
              <div className="grid gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-muted)] p-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--text)]">Custom sprites</span>
                  <span className="text-[11px] text-[var(--text-muted)]">Rename, re-upload the image, or delete.</span>
                </div>
                {sheets.map(sheet => {
                  const usedBy = layers.filter(l => l.spriteSrc === sheet.src).length;
                  const tileCount = layers.reduce(
                    (n, l) => n + l.tiles.reduce((m, row) => m + row.filter(t => t && t.spriteSrc === sheet.src).length, 0),
                    0,
                  );
                  return (
                    <div key={sheet.src} className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5">
                      <img src={sheet.png} alt={sheet.name} title={`${sheet.name} (${sheet.cols} x ${sheet.rows} tiles)`}
                        className="h-9 w-9 shrink-0 rounded border border-[var(--border)] bg-[var(--surface-muted)] object-contain" />
                      <input
                        key={`${sheet.src}|${sheet.name}`}
                        defaultValue={sheet.name}
                        maxLength={64}
                        aria-label={`Sprite name for ${sheet.name}`}
                        title="Rename this sprite"
                        className="min-w-[120px] flex-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[12px] text-[var(--text)]"
                        onBlur={e => {
                          const next = e.currentTarget.value.trim();
                          if (!next) { e.currentTarget.value = sheet.name; return; }
                          renameSheet(sheet.src, next);
                        }}
                        onKeyDown={e => {
                          if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
                          else if (e.key === "Escape") { e.currentTarget.value = sheet.name; e.currentTarget.blur(); }
                        }}
                      />
                      <span className="shrink-0 tabular-nums text-[11px] text-[var(--text-muted)]" title="Tile grid size">
                        {sheet.cols} x {sheet.rows}
                      </span>
                      <span className="shrink-0 rounded-full border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]"
                        title={`${usedBy} layer(s), ${tileCount} painted tile(s)`}>
                        {usedBy ? `in use: ${usedBy} layer${usedBy === 1 ? "" : "s"}` : "unused"}
                      </span>
                      <button type="button" disabled={reading} onClick={() => pickReplacement(sheet.src)}
                        title="Re-upload / replace image (keeps this name and layer references)"
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-1 text-[11px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50">
                        <Upload size={12} /> Re-upload
                      </button>
                      <button type="button" disabled={reading} onClick={() => void removeSheet(sheet.src)}
                        title={`Delete sprite "${sheet.name}"`}
                        className="wa-action-danger inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] disabled:opacity-50">
                        <Trash2 size={12} /> Delete
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          {/* Existing layers */}
          {sortedLayers.map(layer => (
            <div key={layer.id}
              className="flex items-center gap-2 px-[10px] py-2 rounded-[6px] mb-[6px] text-[12px]"
              style={{
                background: activeLayerId === layer.id ? "var(--brand-soft)" : "var(--surface)",
                border: `1px solid ${activeLayerId === layer.id ? "var(--brand-border)" : "var(--border)"}`,
              }}>
              {/* Visibility toggle */}
              <button
                onClick={() => updateLayer(layer.id, { visible: layer.visible === false })}
                title={layer.visible === false ? "Show layer" : "Hide layer"}
                className="w-8 text-[15px] py-[2px] rounded border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text)] cursor-pointer leading-none text-center flex items-center justify-center"
                style={{ opacity: layer.visible === false ? 0.3 : 1 }}
              ><Eye size={14} /></button>
              {/* Order */}
              <input type="number" min={1} max={10} value={layer.order}
                onChange={e => updateLayer(layer.id, { order: Math.max(1, Math.min(10, Number(e.target.value))) })}
                className="w-[44px] text-[12px] px-1 py-[3px] rounded border border-[var(--border)] bg-[var(--surface)] text-center"
                title="Render order (1=bottom, 10=top)"
              />
              {/* Name */}
              <input type="text" value={layer.name}
                onChange={e => updateLayer(layer.id, { name: e.target.value })}
                className="flex-1 text-[12px] px-2 py-[3px] rounded border border-[var(--border)] bg-[var(--surface)] min-w-[80px]"
              />
              {/* Sprite */}
              <Combobox
                size="sm"
                className="w-[140px]"
                searchable
                searchPlaceholder="Search sprites..."
                value={layer.spriteSrc}
                options={spriteList.map(s => ({ value: s.src, label: s.name }))}
                onChange={spriteSrc => {
                  pushHistory();
                  setSelectedTiles({});
                  setSpriteSelRect(null);
                  updateLayer(layer.id, { spriteSrc, tiles: layer.tiles.map(row => row.map(tile => tile && { ...tile, spriteSrc })) });
                }}
              />
              {/* Paint / Delete */}
              <button onClick={() => { setActiveLayerId(layer.id); setStep("paint"); }}
                className="wa-action-primary w-[74px] text-[11px] py-[3px] rounded cursor-pointer"
              >Paint</button>
              <button onClick={() => deleteLayer(layer.id)}
                className="wa-action-danger w-8 text-[11px] py-[3px] rounded cursor-pointer"
              >✕</button>
            </div>
          ))}

          {/* Add layer form */}
          {layers.length < MAX_LAYERS ? (
            <div className="flex gap-[6px] items-center mt-[10px] flex-wrap px-3 py-[10px] bg-[var(--surface-muted)] rounded-[6px] border border-dashed border-[var(--border)]">
              <input type="text" placeholder="Layer name" value={newLayerName}
                onChange={e => setNewLayerName(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") addLayer(); }}
                className="text-[12px] px-2 py-1 rounded border border-[var(--border)] bg-[var(--surface)] flex-[1_1_100px]"
              />
              <input type="number" min={1} max={10} value={newLayerOrder}
                onChange={e => setNewLayerOrder(Number(e.target.value))}
                className="w-[52px] text-[12px] p-1 rounded border border-[var(--border)] bg-[var(--surface)] text-center"
                title="Order"
              />
              <Combobox
                size="sm"
                className="w-[150px]"
                searchable
                searchPlaceholder="Search sprites..."
                value={newLayerSrc}
                options={spriteList.map(s => ({ value: s.src, label: s.name }))}
                onChange={setNewLayerSrc}
              />
              <button onClick={addLayer}
                className="wa-action-primary w-[104px] text-[12px] py-1 rounded cursor-pointer"
              >+ Add Layer</button>
            </div>
          ) : (
            <div className="text-[11px] text-[var(--warning)] mt-[6px]">Maximum {MAX_LAYERS} layers reached.</div>
          )}

          <div className="flex gap-2 mt-[14px]">
            <button onClick={() => setStep("paint")} className="wa-action-primary w-[148px] text-[12px] py-[6px] cursor-pointer rounded font-semibold">→ Start Painting</button>
            <button onClick={onCancel} className="w-[88px] text-[12px] bg-transparent text-[var(--text-muted)] border border-[var(--border)] rounded cursor-pointer">Cancel</button>
          </div>
        </div>
      )}

      {/* ── Canvas + right panel (paint / props / zones / done) ── */}
      {(step === "paint" || step === "walk" || step === "rest" || step === "work" || step === "team_work" || step === "done") && (
        <div className="flex items-start">
          {/* Canvas - flex:1 so it fills all remaining space */}
          <div className="flex-1 overflow-auto min-w-0">
            <canvas
              ref={canvasRef}
              className="[image-rendering:pixelated] block cursor-crosshair select-none w-full h-auto"
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
              onMouseLeave={() => {
                // Keep hoverCellRef so paste button can paste at last canvas position
                setPasteGhost(null);
                // If dragging from picker, keep ghost but don't cancel
                if (!pickerDragRectRef.current) handleMouseUp({ buttons: 0 } as unknown as React.MouseEvent<HTMLCanvasElement>);
              }}
              onContextMenu={e => {
                e.preventDefault();
                if (!(step === "paint" && multiSelectMode)) handleCanvasClick(e);
              }}
            />
            <div className="text-[11px] text-[var(--text-muted)] mt-1">
              {step === "paint" && multiSelectMode
                ? "Drag = rubber select · Drag selection = move · Right-click = delete · Ctrl+C = copy · Ctrl+X = cut · ESC = cancel"
                : hasCopied
                  ? "Click canvas to paste · Ctrl+V = paste · ESC = cancel paste"
                  : "Left click = paint · Right click = erase · Ctrl+C = copy sprite · Ctrl+X = cut tiles"}
            </div>
          </div>

          {/* Resizable divider - the same model as the Cowork panel splitter:
              nothing visible at rest, a 1px line that turns accent and 3px wide
              on hover, over a 10px grab area. Double-click resets the width. */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the tile panel"
            title="Drag to resize, double-click to reset"
            onMouseDown={e => { isResizingRef.current = true; setIsResizing(true); resizeStartXRef.current = e.clientX; resizeStartWRef.current = splitWidthPx; }}
            onDoubleClick={() => setSplitWidthPx(340)}
            className="group mx-1 flex w-[10px] self-stretch shrink-0 min-h-[400px] cursor-col-resize items-center justify-center select-none"
          >
            <span
              className={`pointer-events-none block h-full rounded-full transition-all duration-150 ${
                isResizing
                  ? "w-[1.5px] bg-[var(--splitter-hover)]"
                  : "w-px bg-transparent group-hover:w-[1.5px] group-hover:bg-[var(--splitter-hover)]"
              }`}
            />
          </div>

          {/* Right panel - fixed width, controlled by divider */}
          <div className="shrink-0 flex flex-col gap-3 min-w-[240px] overflow-auto" style={{ width: splitWidthPx }}>
            {/* ── Undo / Redo / Quick Save ── */}
            <div className="flex gap-[6px]">
              <button onClick={doUndo} disabled={!canUndo}
                className={`w-[84px] text-[12px] py-[5px] rounded bg-[var(--surface-muted)] border border-[var(--border)] ${canUndo ? "cursor-pointer text-[var(--text)] opacity-100" : "cursor-not-allowed text-[var(--text-muted)] opacity-[0.45]"}`}
                title="Undo (Ctrl+Z)"
              >↩ Undo</button>
              <button onClick={doRedo} disabled={!canRedo}
                className={`w-[84px] text-[12px] py-[5px] rounded bg-[var(--surface-muted)] border border-[var(--border)] ${canRedo ? "cursor-pointer text-[var(--text)] opacity-100" : "cursor-not-allowed text-[var(--text-muted)] opacity-[0.45]"}`}
                title="Redo (Ctrl+Y)"
              >↪ Redo</button>
              <button onClick={() => onQuickSave?.({ cols, rows, layers, zoneTiles, avatarLayerOrder, sheets })}
                className="wa-action-primary flex-1 text-[12px] py-[5px] rounded cursor-pointer font-semibold"
                title="Save without leaving the editor"
              ><Save size={14} /> Quick Save</button>
            </div>

            {/* Zone summary */}
            <div className="bg-[var(--surface)] border border-[var(--border)] rounded-lg p-[10px] text-[12px]">
              <div className="font-semibold mb-1">Zone Summary</div>
              <div className="flex gap-[14px]">
                <span><span className="text-[#3b82f6]">●</span> Walk: {walkCount}</span>
                <span><span className="text-[#22c55e]">●</span> Rest: {restCount}</span>
                <span><span className="text-[#f97316]">●</span> Work: {workCount}</span>
                <span><span className="text-[#f472b6]">●</span> Team work: {teamWorkCount}</span>
              </div>
            </div>

            {/* ── Paint: layer switcher + sprite picker ── */}
            {step === "paint" && (
              <>
                <div className="bg-[var(--surface)] border border-[var(--border)] rounded-lg p-[10px]">
                  <div className="flex items-center justify-between mb-[6px]">
                    <span className="font-semibold text-[12px]">Active Layer</span>
                    <button onClick={() => setStep("layers")} className="w-[116px] text-[10px] py-1 bg-[var(--surface-muted)] border border-[var(--border)] rounded cursor-pointer text-[var(--accent)]">Manage Layers</button>
                  </div>
                  <div className="flex flex-col gap-1">
                    {sortedLayers.map(l => (
                      <div key={l.id} className="flex items-center gap-1">
                        <button
                          onClick={() => updateLayer(l.id, { visible: l.visible === false })}
                          title={l.visible === false ? "Show layer" : "Hide layer"}
                          className="w-8 text-[13px] py-[3px] rounded border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text)] cursor-pointer shrink-0 leading-none text-center flex items-center justify-center"
                          style={{ opacity: l.visible === false ? 0.3 : 1 }}
                        ><Eye size={14} /></button>
                        <button onClick={() => setActiveLayerId(l.id)}
                          className="flex-1 text-left text-[12px] px-[10px] py-[5px] rounded-[5px] cursor-pointer"
                          style={{
                            background: activeLayerId === l.id ? "var(--brand-soft)" : "var(--surface-muted)",
                            color: l.visible === false ? "var(--text-muted)" : "var(--text)",
                            border: `1px solid ${activeLayerId === l.id ? "var(--brand-border)" : "var(--border)"}`,
                            fontWeight: activeLayerId === l.id ? 700 : 400,
                            opacity: l.visible === false ? 0.55 : 1,
                          }}
                        >
                          <span className="opacity-[0.6] mr-[6px]">#{l.order}</span>
                          {l.name}
                          <span className="opacity-50 text-[10px] ml-2">{getInfo(l.spriteSrc).name}</span>
                        </button>
                      </div>
                    ))}
                    <div className="wa-action-active text-[11px] px-[10px] py-1 rounded-[5px]">
                      Avatar @ order {avatarLayerOrder}
                    </div>
                  </div>
                </div>

                {activeLayer && (
                  <div>
                    <div className="text-[12px] font-semibold mb-[6px]">
                      Painting: <span className="font-semibold text-[var(--text)]">{activeLayer.name}</span>
                      <span className="text-[var(--text-muted)] font-normal"> - {getInfo(activeLayer.spriteSrc).name}</span>
                    </div>
                    <div className="flex gap-[6px] mb-2 flex-wrap">
                      <button
                        onClick={() => setFlipH(v => !v)}
                        className={`w-[100px] text-[12px] py-[5px] rounded cursor-pointer ${flipH ? "wa-action-active font-bold" : "bg-[var(--surface-muted)] text-[var(--text)] border border-[var(--border)] font-normal"}`}
                      >↔ Flip H: {flipH ? "ON" : "OFF"}</button>
                      <button
                        onClick={() => setFlipV(v => !v)}
                        className={`w-[100px] text-[12px] py-[5px] rounded cursor-pointer ${flipV ? "wa-action-active font-bold" : "bg-[var(--surface-muted)] text-[var(--text)] border border-[var(--border)] font-normal"}`}
                      >↕ Flip V: {flipV ? "ON" : "OFF"}</button>
                      <button
                        onClick={() => {
                          const next = !multiSelectMode;
                          setMultiSelectMode(next);
                          if (!next) cancelMsSelection();
                        }}
                        className={`w-[120px] text-[12px] py-[5px] rounded cursor-pointer ${multiSelectMode ? "wa-action-active font-bold" : "bg-[var(--surface-muted)] text-[var(--text)] border border-[var(--border)] font-normal"}`}
                      >⬚ Multi-Select: {multiSelectMode ? "ON" : "OFF"}</button>

                      {/* ── Copy / Paste / Cancel row ── */}
                      <button
                        title="Copy selected canvas tiles (multi-select) or picker sprite (Ctrl+C)"
                        onClick={() => {
                          const layer = layersRef.current.find(l => l.id === activeLayerIdRef.current);
                          if (!layer) return;
                          // canvas multi-select tiles take priority
                          const canvasSel = msRef.current.selCells;
                          if (multiSelectMode && canvasSel.length > 0) {
                            const minR = Math.min(...canvasSel.map(s => s.r));
                            const minC = Math.min(...canvasSel.map(s => s.c));
                            const tiles = canvasSel
                              .map(cell => ({ dr: cell.r - minR, dc: cell.c - minC, tile: layer.tiles[cell.r]?.[cell.c] }))
                              .filter((x): x is { dr: number; dc: number; tile: LayoutTile } => x.tile !== null && x.tile !== undefined);
                            if (tiles.length > 0) { copiedSpriteRef.current = { kind: 'canvas', tiles }; setHasCopied(true); }
                            return;
                          }
                          // picker rect or single tile
                          if (spriteSelRect) {
                            copiedSpriteRef.current = { kind: 'sprite', ...spriteSelRect, spriteSrc: layer.spriteSrc };
                            setHasCopied(true);
                          } else {
                            const sel = activeSel;
                            if (sel) { copiedSpriteRef.current = { kind: 'sprite', r1: sel.r, c1: sel.c, r2: sel.r, c2: sel.c, spriteSrc: layer.spriteSrc }; setHasCopied(true); }
                          }
                        }}
                        className="w-[90px] text-[12px] py-[5px] rounded cursor-pointer bg-[var(--surface-muted)] text-[var(--text)] border border-[var(--border)]"
                      >Copy</button>
                      <button
                        disabled={!multiSelectMode || msVisual.selCells.length === 0}
                        title={multiSelectMode && msVisual.selCells.length > 0 ? "Cut selected tiles (Ctrl+X) - then click canvas to paste" : "Select tiles in multi-select mode first"}
                        onClick={() => {
                          const layer = layersRef.current.find(l => l.id === activeLayerIdRef.current);
                          if (!layer) return;
                          const canvasSel = msRef.current.selCells;
                          if (canvasSel.length === 0) return;
                          const minR = Math.min(...canvasSel.map(s => s.r));
                          const minC = Math.min(...canvasSel.map(s => s.c));
                          const tiles = canvasSel
                            .map(cell => ({ dr: cell.r - minR, dc: cell.c - minC, tile: layer.tiles[cell.r]?.[cell.c] }))
                            .filter((x): x is { dr: number; dc: number; tile: LayoutTile } => x.tile !== null && x.tile !== undefined);
                          if (tiles.length === 0) return;
                          copiedSpriteRef.current = { kind: 'canvas', tiles };
                          setHasCopied(true);
                          pushHistory();
                          setLayers(prev => prev.map(l => {
                            if (l.id !== activeLayerIdRef.current) return l;
                            const newTiles = l.tiles.map(row => [...row]);
                            for (const cell of canvasSel) newTiles[cell.r][cell.c] = null;
                            return { ...l, tiles: newTiles };
                          }));
                          msRef.current.selCells = [];
                          msRef.current.phase = "idle";
                          setMsVisual({ selCells: [], rubber: null, moveDelta: null, stampGhost: null });
                        }}
                        className={`w-[90px] text-[12px] py-[5px] rounded ${(multiSelectMode && msVisual.selCells.length > 0) ? "wa-action-active cursor-pointer opacity-100" : "cursor-not-allowed bg-[var(--surface-muted)] text-[var(--text-muted)] border border-[var(--border)] opacity-[0.45]"}`}
                      >Cut</button>
                      {hasCopied && (
                        <button
                          title="Cancel paste mode (ESC)"
                          onClick={cancelPaste}
                          className="wa-action-danger w-[120px] text-[12px] py-[5px] rounded cursor-pointer"
                        >✕ Cancel Paste</button>
                      )}
                    </div>


                    {multiSelectMode && (
                      <div className="wa-warn-box text-[11px] mb-[6px] px-2 py-[5px] rounded flex items-center gap-2 flex-wrap">
                        <span>Drag canvas = select &nbsp;·&nbsp; Drag selection = move &nbsp;·&nbsp; Right-click selection = delete &nbsp;·&nbsp; Drag sprites here = stamp</span>
                        {msVisual.selCells.length > 0 && <strong>{msVisual.selCells.length} tile(s) selected</strong>}
                        <button
                          onClick={cancelMsSelection}
                          className="wa-action-danger ml-auto text-[11px] px-[10px] py-[2px] rounded-[3px] cursor-pointer"
                        >✕ Cancel Selection</button>
                      </div>
                    )}
                    <div className="overflow-auto max-h-[380px]">
                      <SpriteSheetPicker
                        src={sheets.find(s => s.src === activeLayer.spriteSrc)?.png ?? activeLayer.spriteSrc}
                        sheetCols={getInfo(activeLayer.spriteSrc).cols}
                        sheetRows={getInfo(activeLayer.spriteSrc).rows}
                        selected={multiSelectMode ? null : activeSel}
                        onSelect={(r, c) => { if (!multiSelectMode) setSelectedTiles(prev => ({ ...prev, [activeLayerId]: { r, c } })); }}
                        multiSelect={multiSelectMode}
                        selectedRect={spriteSelRect}
                        onSelectRect={setSpriteSelRect}
                        onDragOut={rect => {
                          pickerDragRectRef.current = rect;
                          setSpriteSelRect(rect);
                        }}
                      />
                    </div>
                    {!multiSelectMode && activeSel && (
                      <div className="text-[11px] text-[var(--text-muted)] mt-1">
                        Selected: row {activeSel.r}, col {activeSel.c}
                      </div>
                    )}
                    {multiSelectMode && spriteSelRect && (
                      <div className="text-[11px] text-[var(--text-muted)] mt-1">
                        Sprite rect: ({spriteSelRect.c1},{spriteSelRect.r1}) → ({spriteSelRect.c2},{spriteSelRect.r2})
                      </div>
                    )}
                    <button
                      onClick={() => {
                        pushHistory();
                        setLayers(prev => prev.map(l =>
                          l.id === activeLayerId ? { ...l, tiles: makeEmptyTiles(cols, rows) } : l
                        ));
                      }}
                      className="wa-action-danger mt-2 w-[140px] text-[11px] py-1 rounded cursor-pointer"
                    >Clear This Layer</button>
                  </div>
                )}
              </>
            )}

            {/* ── Zone steps ── */}
            {(step === "walk" || step === "rest" || step === "work" || step === "team_work") && (
              <div className="bg-[var(--surface)] border border-[var(--border)] rounded-lg p-3 text-[12px]">
                <div className="mb-[6px] font-semibold">Active Mode</div>
                <div className="wa-action-active px-[10px] py-[6px] rounded-[6px] font-bold text-[13px]">
                  {step === "walk" ? "Walk Zone" : step === "rest" ? "Rest Zone" : step === "team_work" ? "Team Work Spot" : "Work Slot"}
                </div>
                <div className="mt-2 text-[11px] text-[var(--text-muted)] leading-[1.5]">
                  {step === "rest" && "Each tile = 1 capacity. Agents share rest tiles."}
                  {step === "work" && "Each tile = 1 agent work slot."}
                  {step === "team_work" && "Each tile = 1 body. A team's leader and the members it assigned a task to sit here while the task is open; nobody rests here."}
                  {step === "walk" && "Agents move only through walkable tiles."}
                </div>
                {/* Facing direction selector for rest/work */}
                {(step === "rest" || step === "work" || step === "team_work") && (
                  <div className="mt-[10px]">
                    <div className="text-[11px] font-semibold mb-[5px] text-[var(--text-muted)]">Avatar Facing Direction</div>
                    <div className="grid grid-cols-2 gap-1">
                      {(["up", "down", "left", "right"] as const).map(dir => {
                        const label = { up: "▲ Up", down: "▼ Down", left: "◀ Left", right: "▶ Right" }[dir];
                        return (
                          <button key={dir} onClick={() => setFacingDir(dir)}
                            className="text-[12px] py-[5px] rounded cursor-pointer"
                            style={{
                              background: facingDir === dir ? "var(--brand-soft)" : "var(--surface-muted)",
                              color: "var(--text)",
                              border: `1px solid ${facingDir === dir ? "var(--brand-border)" : "var(--border)"}`,
                              fontWeight: facingDir === dir ? 700 : 400,
                            }}
                          >{label}</button>
                        );
                      })}
                    </div>
                    <div className="mt-2">
                      <div className="text-[11px] font-semibold mb-1 text-[var(--text-muted)]">Animation Type</div>
                      <div className="flex gap-1">
                        {(step === "rest" || step === "team_work" ? ["sit", "idle", "sleeping"] as const : ["sit", "idle"] as const).map(anim => (
                          <button key={anim} onClick={() => setAnimType(anim as "sit" | "idle" | "sleeping")}
                            className="flex-1 text-[12px] py-[5px] rounded cursor-pointer"
                            style={{
                              background: animType === anim ? "var(--brand-soft)" : "var(--surface-muted)",
                              color: "var(--text)",
                              border: `1px solid ${animType === anim ? "var(--brand-border)" : "var(--border)"}`,
                              fontWeight: animType === anim ? 700 : 400,
                            }}
                          >{anim === "sit" ? "Sit" : anim === "sleeping" ? "Sleep" : "Idle"}</button>
                        ))}
                      </div>
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)] mt-1">Direction + animation apply to newly placed tiles.</div>
                  </div>
                )}
                <button onClick={() => { pushHistory(); setZoneTiles(prev => prev.filter(z => z.zone !== step)); }}
                  className="wa-action-danger mt-2 w-[160px] text-[11px] py-1 rounded cursor-pointer"
                >Clear {step === "walk" ? "Walk" : step === "rest" ? "Rest" : step === "team_work" ? "Team Work" : "Work"} Tiles</button>
              </div>
            )}

            {/* ── Done ── */}
            {step === "done" && (
              <div className="text-[12px] text-[var(--text-muted)] leading-[1.7]">
                <div>Canvas: {cols}×{rows} tiles</div>
                <div>Layers: {layers.length} ({sortedLayers.map(l => `${l.name}(${l.order})`).join(", ")})</div>
                <div>Avatar renders @ order {avatarLayerOrder}</div>
                <div>Work: {workCount} slots &nbsp; Rest: {restCount} tiles &nbsp; Team work: {teamWorkCount} spots &nbsp; Walk: {walkCount} tiles</div>
              </div>
            )}

            {/* Navigation */}
            <div className="flex flex-wrap gap-[6px] mt-auto">
              {stepIndex > 0 && step !== "done" && (
                <button onClick={() => setStep(STEPS[stepIndex - 1].key)}
                  className="w-[88px] text-[12px] py-[6px] bg-[var(--surface-muted)] text-[var(--text)] border border-[var(--border)] rounded cursor-pointer"
                >← Back</button>
              )}
              {step !== "done" && (
                <button onClick={() => setStep(STEPS[Math.min(stepIndex + 1, STEPS.length - 1)].key)}
                  className="wa-action-primary w-[88px] text-[12px] py-[6px] rounded cursor-pointer font-semibold"
                >Next →</button>
              )}
              {step === "done" && (
                <button onClick={handleDone} className="wa-action-primary w-[156px] py-[6px] font-bold rounded cursor-pointer">
                  Use This Layout
                </button>
              )}
              <button onClick={onCancel}
                className="w-[88px] text-[12px] py-[6px] bg-transparent text-[var(--text-muted)] border border-[var(--border)] rounded cursor-pointer"
              >Cancel</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
