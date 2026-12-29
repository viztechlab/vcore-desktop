/**
 * Per-console on-screen controller layouts (Cowork web `lib/virtual-pad.ts` parity).
 * Uses libretro joypad IDs matching `PAD_BUTTONS` and `game-controls.ts`:
 *   0 B, 1 Y, 2 Select, 3 Start, 4 Up, 5 Down, 6 Left, 7 Right,
 *   8 A, 9 X, 10 L, 11 R, 12 L2, 13 R2, 14 L3, 15 R3.
 */
import { NO_PAD, type PadFrame } from './game-pad';

export type PadControl = { id: number; label: string };
export type PadShape = 'row' | 'diamond' | 'grid';
export type PadShoulder = PadControl & { side: 'left' | 'right' };
export type PadAxisDirection = { axis: 2 | 3; dir: 1 | -1; label: string };

export type PadLayout = {
  label: string;
  left: 'dpad' | 'stick';
  shape: PadShape;
  face: PadControl[];
  shoulders: PadShoulder[];
  middle: PadControl[];
  cluster?: { up: PadAxisDirection; down: PadAxisDirection; left: PadAxisDirection; right: PadAxisDirection };
};

const B = 0, Y = 1, SELECT = 2, START = 3, A = 8, X = 9, L = 10, R = 11, L2 = 12, R2 = 13;

const LAYOUTS: Record<string, PadLayout> = {
  nes: {
    label: 'NES pad',
    left: 'dpad',
    shape: 'row',
    face: [{ id: B, label: 'B' }, { id: A, label: 'A' }],
    shoulders: [],
    middle: [{ id: SELECT, label: 'Select' }, { id: START, label: 'Start' }],
  },
  snes: {
    label: 'SNES pad',
    left: 'dpad',
    shape: 'diamond',
    face: [{ id: X, label: 'X' }, { id: Y, label: 'Y' }, { id: B, label: 'B' }, { id: A, label: 'A' }],
    shoulders: [{ id: L, label: 'L', side: 'left' }, { id: R, label: 'R', side: 'right' }],
    middle: [{ id: SELECT, label: 'Select' }, { id: START, label: 'Start' }],
  },
  gb: {
    label: 'Game Boy',
    left: 'dpad',
    shape: 'row',
    face: [{ id: B, label: 'B' }, { id: A, label: 'A' }],
    shoulders: [],
    middle: [{ id: SELECT, label: 'Select' }, { id: START, label: 'Start' }],
  },
  gba: {
    label: 'GBA pad',
    left: 'dpad',
    shape: 'row',
    face: [{ id: B, label: 'B' }, { id: A, label: 'A' }],
    shoulders: [{ id: L, label: 'L', side: 'left' }, { id: R, label: 'R', side: 'right' }],
    middle: [{ id: SELECT, label: 'Select' }, { id: START, label: 'Start' }],
  },
  nds: {
    label: 'DS pad',
    left: 'dpad',
    shape: 'diamond',
    face: [{ id: X, label: 'X' }, { id: Y, label: 'Y' }, { id: B, label: 'B' }, { id: A, label: 'A' }],
    shoulders: [{ id: L, label: 'L', side: 'left' }, { id: R, label: 'R', side: 'right' }],
    middle: [{ id: SELECT, label: 'Select' }, { id: START, label: 'Start' }],
  },
  segaMD: {
    label: '6-button pad',
    left: 'dpad',
    shape: 'grid',
    face: [
      { id: L, label: 'X' }, { id: X, label: 'Y' }, { id: R, label: 'Z' },
      { id: Y, label: 'A' }, { id: B, label: 'B' }, { id: A, label: 'C' },
    ],
    shoulders: [],
    middle: [{ id: SELECT, label: 'Mode' }, { id: START, label: 'Start' }],
  },
  segaMS: {
    label: 'Master System pad',
    left: 'dpad',
    shape: 'row',
    face: [{ id: B, label: '1' }, { id: A, label: '2' }],
    shoulders: [],
    middle: [],
  },
  segaGG: {
    label: 'Game Gear',
    left: 'dpad',
    shape: 'row',
    face: [{ id: B, label: '1' }, { id: A, label: '2' }],
    shoulders: [],
    middle: [{ id: START, label: 'Start' }],
  },
  segaSaturn: {
    label: 'Saturn pad',
    left: 'dpad',
    shape: 'grid',
    face: [
      { id: X, label: 'X' }, { id: L, label: 'Y' }, { id: R, label: 'Z' },
      { id: Y, label: 'A' }, { id: B, label: 'B' }, { id: A, label: 'C' },
    ],
    shoulders: [{ id: L2, label: 'L', side: 'left' }, { id: R2, label: 'R', side: 'right' }],
    middle: [{ id: START, label: 'Start' }],
  },
  psx: {
    label: 'PlayStation pad',
    left: 'dpad',
    shape: 'diamond',
    face: [{ id: X, label: '△' }, { id: Y, label: '□' }, { id: B, label: '✕' }, { id: A, label: '○' }],
    shoulders: [
      { id: L, label: 'L1', side: 'left' },
      { id: L2, label: 'L2', side: 'left' },
      { id: R, label: 'R1', side: 'right' },
      { id: R2, label: 'R2', side: 'right' },
    ],
    middle: [{ id: SELECT, label: 'Select' }, { id: START, label: 'Start' }],
  },
  pce: {
    label: 'PC Engine pad',
    left: 'dpad',
    shape: 'row',
    face: [{ id: B, label: 'II' }, { id: A, label: 'I' }],
    shoulders: [],
    middle: [{ id: SELECT, label: 'Select' }, { id: START, label: 'Run' }],
  },
  arcade: {
    label: 'Arcade panel',
    left: 'dpad',
    shape: 'grid',
    face: [{ id: B, label: 'A' }, { id: A, label: 'B' }, { id: Y, label: 'C' }, { id: X, label: 'D' }],
    shoulders: [],
    middle: [{ id: SELECT, label: 'Coin' }, { id: START, label: 'Start' }],
  },
  n64: {
    label: 'N64 pad',
    left: 'stick',
    shape: 'row',
    face: [{ id: Y, label: 'B' }, { id: B, label: 'A' }],
    shoulders: [
      { id: L, label: 'L', side: 'left' },
      { id: R, label: 'R', side: 'right' },
      { id: L2, label: 'Z', side: 'left' },
    ],
    middle: [{ id: START, label: 'Start' }],
    cluster: {
      up: { axis: 3, dir: -1, label: 'C▲' },
      down: { axis: 3, dir: 1, label: 'C▼' },
      left: { axis: 2, dir: -1, label: 'C◄' },
      right: { axis: 2, dir: 1, label: 'C►' },
    },
  },
  atari2600: {
    label: 'Atari joystick',
    left: 'dpad',
    shape: 'row',
    face: [{ id: B, label: 'Fire' }],
    shoulders: [],
    middle: [{ id: SELECT, label: 'Select' }, { id: START, label: 'Reset' }],
  },
  atari5200: {
    label: 'Atari 5200 stick',
    left: 'dpad',
    shape: 'row',
    face: [{ id: B, label: 'F1' }, { id: A, label: 'F2' }],
    shoulders: [],
    middle: [{ id: SELECT, label: 'Select' }, { id: START, label: 'Start' }],
  },
  atari7800: {
    label: 'Atari 7800 pad',
    left: 'dpad',
    shape: 'row',
    face: [{ id: B, label: '1' }, { id: A, label: '2' }, { id: X, label: 'Rst' }],
    shoulders: [],
    middle: [{ id: SELECT, label: 'Select' }, { id: START, label: 'Pause' }],
  },
  jaguar: {
    label: 'Jaguar pad',
    left: 'dpad',
    shape: 'row',
    face: [{ id: A, label: 'A' }, { id: B, label: 'B' }, { id: Y, label: 'C' }],
    shoulders: [],
    middle: [{ id: SELECT, label: 'Pause' }, { id: START, label: 'Option' }],
  },
  lynx: {
    label: 'Lynx',
    left: 'dpad',
    shape: 'row',
    face: [{ id: B, label: 'B' }, { id: A, label: 'A' }],
    shoulders: [{ id: L, label: 'O1', side: 'right' }, { id: R, label: 'O2', side: 'right' }],
    middle: [{ id: START, label: 'Start' }],
  },
  vb: {
    label: 'Virtual Boy',
    left: 'dpad',
    shape: 'row',
    face: [{ id: B, label: 'B' }, { id: A, label: 'A' }],
    shoulders: [{ id: L, label: 'L', side: 'left' }, { id: R, label: 'R', side: 'right' }],
    middle: [{ id: SELECT, label: 'Select' }, { id: START, label: 'Start' }],
    cluster: {
      up: { axis: 3, dir: -1, label: 'R▲' },
      down: { axis: 3, dir: 1, label: 'R▼' },
      left: { axis: 2, dir: -1, label: 'R◄' },
      right: { axis: 2, dir: 1, label: 'R►' },
    },
  },
  ngp: {
    label: 'Neo Geo Pocket',
    left: 'dpad',
    shape: 'row',
    face: [{ id: B, label: 'A' }, { id: A, label: 'B' }],
    shoulders: [],
    middle: [{ id: START, label: 'Option' }],
  },
  ws: {
    label: 'WonderSwan',
    left: 'dpad',
    shape: 'row',
    face: [{ id: B, label: 'B' }, { id: A, label: 'A' }],
    shoulders: [],
    middle: [{ id: START, label: 'Start' }],
  },
  coleco: {
    label: 'ColecoVision',
    left: 'dpad',
    shape: 'row',
    face: [{ id: A, label: 'L' }, { id: B, label: 'R' }],
    shoulders: [],
    middle: [],
  },
  pcfx: {
    label: 'PC-FX pad',
    left: 'dpad',
    shape: 'grid',
    face: [
      { id: A, label: 'I' }, { id: B, label: 'II' }, { id: X, label: 'III' },
      { id: Y, label: 'IV' }, { id: L, label: 'V' }, { id: R, label: 'VI' },
    ],
    shoulders: [],
    middle: [{ id: SELECT, label: 'Select' }, { id: START, label: 'Run' }],
  },
  '3do': {
    label: '3DO pad',
    left: 'dpad',
    shape: 'row',
    face: [{ id: Y, label: 'A' }, { id: B, label: 'B' }, { id: A, label: 'C' }],
    shoulders: [{ id: L, label: 'L', side: 'left' }, { id: R, label: 'R', side: 'right' }],
    middle: [{ id: SELECT, label: 'X' }, { id: START, label: 'P' }],
  },
  computer: {
    label: 'Computer pad',
    left: 'dpad',
    shape: 'row',
    face: [{ id: B, label: 'F1' }, { id: A, label: 'F2' }],
    shoulders: [],
    middle: [{ id: SELECT, label: 'Select' }, { id: START, label: 'Start' }],
  },
};

const SYSTEM_LAYOUT: Record<string, string> = {
  nes: 'nes',
  snes: 'snes',
  n64: 'n64',
  gb: 'gb',
  gbc: 'gb',
  gba: 'gba',
  nds: 'nds',
  megadrive: 'segaMD',
  segacd: 'segaMD',
  sega32x: 'segaMD',
  mastersystem: 'segaMS',
  gamegear: 'segaGG',
  saturn: 'segaSaturn',
  psx: 'psx',
  pcengine: 'pce',
  pcenginecd: 'pce',
  neogeo: 'arcade',
  fbneo: 'arcade',
  mame: 'arcade',
  atari2600: 'atari2600',
  atari5200: 'atari5200',
  atari7800: 'atari7800',
  atarijaguar: 'jaguar',
  atarilynx: 'lynx',
  virtualboy: 'vb',
  ngp: 'ngp',
  wonderswan: 'ws',
  colecovision: 'coleco',
  sg1000: 'segaMS',
  pcfx: 'pcfx',
  '3do': '3do',
  amiga: 'computer',
  c64: 'computer',
  c128: 'computer',
  pet: 'computer',
  plus4: 'computer',
  vic20: 'computer',
};

const CORE_TO_SYSTEM: Record<string, string> = {
  fceumm: 'nes',
  snes9x: 'snes',
  mupen64plus_next: 'n64',
  gambatte: 'gb',
  mgba: 'gba',
  melonds: 'nds',
  genesis_plus_gx: 'megadrive',
  picodrive: 'sega32x',
  smsplus: 'mastersystem',
  yabause: 'saturn',
  pcsx_rearmed: 'psx',
  mednafen_pce: 'pcengine',
  fbneo: 'fbneo',
  mame2003_plus: 'mame',
  stella2014: 'atari2600',
  a5200: 'atari5200',
  prosystem: 'atari7800',
  virtualjaguar: 'atarijaguar',
  handy: 'atarilynx',
  beetle_vb: 'virtualboy',
  mednafen_ngp: 'ngp',
  mednafen_wswan: 'wonderswan',
  gearcoleco: 'colecovision',
  mednafen_pcfx: 'pcfx',
  opera: '3do',
  puae: 'amiga',
  vice_x64sc: 'c64',
  vice_x128: 'c128',
  vice_xpet: 'pet',
  vice_xplus4: 'plus4',
  vice_xvic: 'vic20',
};

export function systemKeyFromCore(core?: string | null): string {
  if (!core) return 'snes';
  const low = core.toLowerCase();
  if (SYSTEM_LAYOUT[low]) return low;
  return CORE_TO_SYSTEM[low] ?? 'snes';
}

export function padLayoutFor(systemKeyOrCore?: string | null): PadLayout {
  const raw = String(systemKeyOrCore ?? '').toLowerCase();
  const sys = SYSTEM_LAYOUT[raw] ? raw : CORE_TO_SYSTEM[raw];
  const key = sys ? SYSTEM_LAYOUT[sys] : undefined;
  return (key ? LAYOUTS[key] : null) ?? LAYOUTS.snes;
}

export const PAD_SYSTEM_KEYS: readonly string[] = Object.freeze(Object.keys(SYSTEM_LAYOUT));

let frame: PadFrame = NO_PAD;
const listeners = new Set<() => void>();

export function virtualPadFrame(): PadFrame {
  return frame;
}

export function writeVirtualPadFrame(next: PadFrame): void {
  frame = next;
  for (const cb of listeners) cb();
}

export function onVirtualPadChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function resetVirtualPad(): void {
  frame = NO_PAD;
  for (const cb of listeners) cb();
}
