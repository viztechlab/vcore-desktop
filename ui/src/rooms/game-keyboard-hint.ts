import { PAD_SYSTEM_KEYS, padLayoutFor, systemKeyFromCore, type PadControl } from '../lib/virtual-pad';

/** K1 (matches Cowork web `use-game-input.K1`) — Arrows + Z/X/C/V + Q/E + RShift/Enter. */
export const K1_CODES = [
  'KeyX', 'KeyV', 'ShiftRight', 'Enter',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'KeyZ', 'KeyC', 'KeyQ', 'KeyE',
  'Digit1', 'Digit2', 'Digit3', 'Digit4',
] as const;

/** K2 (desktop bonus for 2-player same-keyboard play) — WASD + G/H/T/Y + R/U + Tab/F. */
export const K2_CODES = [
  'KeyG', 'KeyT', 'Tab', 'KeyF',
  'KeyW', 'KeyS', 'KeyA', 'KeyD',
  'KeyH', 'KeyY', 'KeyR', 'KeyU',
  'Digit5', 'Digit6', 'Digit7', 'Digit8',
] as const;

const CONSOLE_LABEL: Record<string, string> = {
  nes: 'NES',
  snes: 'Super Nintendo',
  n64: 'Nintendo 64',
  gb: 'Game Boy',
  gbc: 'Game Boy Color',
  gba: 'Game Boy Advance',
  nds: 'Nintendo DS',
  megadrive: 'Mega Drive',
  segacd: 'Sega CD',
  sega32x: 'Sega 32X',
  mastersystem: 'Master System',
  gamegear: 'Game Gear',
  saturn: 'Saturn',
  psx: 'PlayStation',
  pcengine: 'PC Engine',
  pcenginecd: 'PC Engine CD',
  neogeo: 'Neo Geo',
  fbneo: 'Arcade (FBNeo)',
  mame: 'Arcade (MAME)',
  atari2600: 'Atari 2600',
  atari5200: 'Atari 5200',
  atari7800: 'Atari 7800',
  atarijaguar: 'Atari Jaguar',
  atarilynx: 'Atari Lynx',
  virtualboy: 'Virtual Boy',
  ngp: 'Neo Geo Pocket',
  wonderswan: 'WonderSwan',
  colecovision: 'ColecoVision',
  sg1000: 'SG-1000',
  pcfx: 'PC-FX',
  '3do': '3DO',
  amiga: 'Amiga',
  c64: 'Commodore 64',
  c128: 'Commodore 128',
  pet: 'Commodore PET',
  plus4: 'Commodore Plus/4',
  vic20: 'Commodore VIC-20',
};

const KEY_NAME: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  ShiftRight: 'R-Shift',
  Enter: 'Enter',
  Tab: 'Tab',
};

export function keyLabel(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  return KEY_NAME[code] ?? code;
}

export function consoleLabel(systemKey: string | null | undefined): string {
  const k = String(systemKey ?? '').toLowerCase();
  return CONSOLE_LABEL[k] ?? (k || 'Console');
}

export function hintConsoles(activeCoreOrKey?: string | null): string[] {
  const active = systemKeyFromCore(activeCoreOrKey);
  const rest = PAD_SYSTEM_KEYS.filter((k) => k !== active);
  return active && PAD_SYSTEM_KEYS.includes(active) ? [active, ...rest] : [...PAD_SYSTEM_KEYS];
}

export type KeyboardHintRow = { button: string; key: string };
export type KeyboardHintGroup = { title: string; rows: KeyboardHintRow[] };
export type KeyboardHint = {
  systemKey: string;
  console: string;
  pad: string;
  groups: KeyboardHintGroup[];
  unbound: string[];
  analog: boolean;
};

export function keyboardHint(systemKeyOrCore: string | null | undefined, profile: 'k1' | 'k2' = 'k1'): KeyboardHint {
  const key = systemKeyFromCore(systemKeyOrCore);
  const layout = padLayoutFor(key);
  const codes = profile === 'k2' ? K2_CODES : K1_CODES;
  const unbound: string[] = [];

  const direction: KeyboardHintRow[] = [
    { button: 'Up', key: keyLabel(codes[4]) },
    { button: 'Down', key: keyLabel(codes[5]) },
    { button: 'Left', key: keyLabel(codes[6]) },
    { button: 'Right', key: keyLabel(codes[7]) },
  ];
  const mapRows = (controls: PadControl[]) =>
    controls.flatMap((c) => {
      const code = codes[c.id];
      if (!code) { unbound.push(c.label); return []; }
      return [{ button: c.label, key: keyLabel(code) }];
    });

  const groups: KeyboardHintGroup[] = [{ title: 'Direction', rows: direction }];
  const face = mapRows(layout.face);
  if (face.length) groups.push({ title: 'Action buttons', rows: face });
  const shoulders = mapRows(layout.shoulders);
  if (shoulders.length) groups.push({ title: 'Shoulders', rows: shoulders });
  const middle = mapRows(layout.middle);
  if (middle.length) groups.push({ title: 'Menu', rows: middle });
  if (layout.cluster) unbound.push('C-pad (right stick)');

  return {
    systemKey: key,
    console: consoleLabel(key),
    pad: layout.label,
    groups,
    unbound,
    analog: layout.left === 'stick' || !!layout.cluster,
  };
}
