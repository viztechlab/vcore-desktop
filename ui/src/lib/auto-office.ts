import { sortedCopy } from './array-order';
import { AnimationName, AvatarAnimator, AvatarPalette } from './pixel-avatar';

export type FloorNumber = 1 | 2 | 3 | 4;

export interface FloorMeta {
  floor: FloorNumber;
  shortLabel: string;
  name: string;
  subtitle: string;
}

export const OFFICE_FLOORS: FloorMeta[] = [
  { floor: 1, shortLabel: 'F1', name: 'Main Studio', subtitle: '24-Seat Pods & War Room' },
  { floor: 2, shortLabel: 'F2', name: 'Executive Atrium', subtitle: 'Skylight Courtyard & Alcoves' },
  { floor: 3, shortLabel: 'F3', name: 'Rooftop Open-Air', subtitle: 'Sky Deck, Lounge & Cinema' },
  { floor: 4, shortLabel: 'F4', name: 'Coastal Resort', subtitle: 'Boardwalk, Pool & Arcade' },
];

export interface OfficeSeat {
  index: number;
  x: number;
  y: number;
  facing: AnimationName;
  podLabel: string;
}

export interface AutoOfficeLayout {
  floor: FloorNumber;
  tier: 1 | 2 | 3;
  width: number;
  height: number;
  podCount: number;
  elevatorPos: { x: number; y: number };
  seats: OfficeSeat[];
  zones: Array<{ id: string; label: string; x: number; y: number; w: number; h: number; kind: 'pods' | 'meeting' | 'lounge' | 'cinema' | 'arcade' | 'pool' }>;
}

export interface OfficeResident {
  id: string;
  displayName: string;
  kind: 'self' | 'member' | 'assistant';
  palette: AvatarPalette;
  floor: FloorNumber;
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  facing: 'front' | 'back' | 'left' | 'right';
  animation: AnimationName;
  emoteUntil?: number;
  chatBubble?: string;
  chatUntil?: number;
  voiceActive?: boolean;
  screenSharing?: boolean;
}

export function computeAutoOfficeLayout(participantCount: number, floor: FloorNumber = 1): AutoOfficeLayout {
  const tier: 1 | 2 | 3 = participantCount <= 8 ? 1 : participantCount <= 16 ? 2 : 3;
  const podCols = tier === 1 ? 1 : tier === 2 ? 2 : 3;
  const podRows = 2;
  const podCount = podCols * podRows; // 2, 4, or 6 pods -> 8, 16, or 24 seats

  const podsAreaW = podCols * 260 + 60;
  const rightWingW = 360;
  const width = Math.max(920, podsAreaW + rightWingW);
  const height = 640;

  const seats: OfficeSeat[] = [];
  let seatIdx = 0;
  for (let col = 0; col < podCols; col++) {
    for (let row = 0; row < podRows; row++) {
      const cx = 165 + col * 255;
      const cy = 170 + row * 245;
      const offsets: Array<[number, number, AnimationName]> = [
        [-48, -42, 'sit_down'],
        [48, -42, 'sit_down'],
        [-48, 42, 'sit_up'],
        [48, 42, 'sit_up'],
      ];
      for (const [dx, dy, facing] of offsets) {
        seats.push({
          index: seatIdx,
          x: cx + dx,
          y: cy + dy,
          facing,
          podLabel: `Pod ${col * podRows + row + 1}`,
        });
        seatIdx += 1;
      }
    }
  }

  const rightX = podsAreaW + 20;
  const elevatorPos = { x: rightX + 44, y: 68 };

  const primaryLabel =
    floor === 1
      ? `Workstation Pods (${podCount * 4} Seats · Auto Tier ${tier})`
      : floor === 2
        ? `Atrium Desks (${podCount * 4} Seats · Tier ${tier})`
        : floor === 3
          ? `Skyline Pergola Pods (${podCount * 4} Seats)`
          : `Boardwalk Cabanas (${podCount * 4} Seats)`;

  const zones: AutoOfficeLayout['zones'] = [
    { id: 'pods', label: primaryLabel, x: 24, y: 24, w: podsAreaW - 24, h: height - 48, kind: 'pods' },
    { id: 'meeting', label: floor === 2 ? 'Glass Courtyard Table' : floor === 3 ? 'Rooftop Bar & Deck' : floor === 4 ? 'Infinity Edge Pool' : 'Team Meeting Hall', x: rightX, y: 24, w: rightWingW - 44, h: 210, kind: floor === 4 ? 'pool' : 'meeting' },
    { id: 'lounge', label: floor === 3 ? 'Open-Air Sofa Pergola' : floor === 4 ? 'Sunset Cabana Lounge' : 'Lounge & Espresso', x: rightX, y: 250, w: rightWingW - 44, h: 170, kind: 'lounge' },
    { id: 'cinema', label: floor === 3 ? 'Starlight Cinema' : 'Cinema / Stage', x: rightX, y: 436, w: (rightWingW - 56) / 2, h: 180, kind: 'cinema' },
    { id: 'arcade', label: 'Retro Arcade', x: rightX + (rightWingW - 56) / 2 + 12, y: 436, w: (rightWingW - 56) / 2, h: 180, kind: 'arcade' },
  ];

  return { floor, tier, width, height, podCount, elevatorPos, seats, zones };
}

export function renderAutoOfficeFrame(
  ctx: CanvasRenderingContext2D,
  layout: AutoOfficeLayout,
  residents: OfficeResident[],
  animators: Map<string, AvatarAnimator>,
  nowMs: number,
  selectedId: string | null,
  lightTheme: boolean,
) {
  const { width, height, zones, podCount, floor, elevatorPos } = layout;

  const themePalette = getFloorTheme(floor, lightTheme);

  ctx.fillStyle = themePalette.floorBg;
  ctx.fillRect(0, 0, width, height);

  // Architectural floor grid / timber planking
  ctx.strokeStyle = themePalette.gridLine;
  ctx.lineWidth = 1;
  for (let gx = 0; gx < width; gx += floor === 3 || floor === 4 ? 48 : 32) {
    ctx.beginPath();
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, height);
    ctx.stroke();
  }
  for (let gy = 0; gy < height; gy += 32) {
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(width, gy);
    ctx.stroke();
  }

  // Rooftop sky parapet shimmer or Resort water edge
  if (floor === 3) {
    ctx.strokeStyle = lightTheme ? 'rgba(15,23,42,0.16)' : 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 4;
    ctx.strokeRect(8, 8, width - 16, height - 16);
  }

  for (const z of zones) {
    ctx.fillStyle = z.kind === 'pool' ? themePalette.poolFill : themePalette.zoneBg;
    ctx.strokeStyle = themePalette.zoneBorder;
    ctx.lineWidth = 1.5;
    roundRect(ctx, z.x, z.y, z.w, z.h, 12);
    ctx.fill();
    ctx.stroke();

    if (z.kind === 'pool') {
      const wave = Math.sin(nowMs / 480) * 6;
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 1.5;
      for (let py = z.y + 48; py < z.y + z.h - 24; py += 26) {
        ctx.beginPath();
        ctx.moveTo(z.x + 22, py + wave);
        ctx.bezierCurveTo(z.x + 90, py - wave, z.x + 170, py + wave, z.x + z.w - 22, py - wave);
        ctx.stroke();
      }
    }

    ctx.fillStyle = themePalette.labelColor;
    ctx.font = '600 11px Inter, system-ui, sans-serif';
    ctx.fillText(z.label.toUpperCase(), z.x + 14, z.y + 22);
  }

  // Elevator Bay Marker
  ctx.fillStyle = themePalette.deskTop;
  roundRect(ctx, elevatorPos.x - 22, elevatorPos.y - 22, 44, 34, 6);
  ctx.fill();
  ctx.strokeStyle = themePalette.accent;
  ctx.lineWidth = 1;
  ctx.strokeRect(elevatorPos.x - 16, elevatorPos.y - 16, 32, 22);
  ctx.fillStyle = themePalette.labelColor;
  ctx.font = '600 9px monospace';
  ctx.fillText('LIFT', elevatorPos.x - 11, elevatorPos.y - 2);

  // Render workstation / cabana pods
  const podCols = layout.tier === 1 ? 1 : layout.tier === 2 ? 2 : 3;
  const podRows = 2;
  for (let col = 0; col < podCols; col++) {
    for (let row = 0; row < podRows; row++) {
      if (col * podRows + row >= podCount) continue;
      const cx = 165 + col * 255;
      const cy = 170 + row * 245;

      ctx.fillStyle = themePalette.deskFill;
      roundRect(ctx, cx - 86, cy - 20, 172, 40, 6);
      ctx.fill();
      ctx.fillStyle = themePalette.deskTop;
      ctx.fillRect(cx - 82, cy - 2, 164, 4);

      for (const mx of [cx - 56, cx + 40]) {
        for (const my of [cy - 14, cy + 6]) {
          ctx.fillStyle = themePalette.monitorColor;
          ctx.fillRect(mx, my, 16, 7);
        }
      }
      ctx.fillStyle = themePalette.plantColor;
      ctx.beginPath();
      ctx.arc(cx + 96, cy, 8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Meeting table / Atrium centerpiece
  const mt = zones.find((z) => z.kind === 'meeting');
  if (mt) {
    ctx.fillStyle = themePalette.deskFill;
    roundRect(ctx, mt.x + 56, mt.y + 72, mt.w - 112, 80, 22);
    ctx.fill();
    if (floor === 2) {
      ctx.fillStyle = themePalette.plantColor;
      ctx.beginPath();
      ctx.arc(mt.x + mt.w / 2, mt.y + 112, 16, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Lounge sofas
  const lg = zones.find((z) => z.kind === 'lounge');
  if (lg) {
    ctx.fillStyle = themePalette.deskTop;
    roundRect(ctx, lg.x + 30, lg.y + 60, 110, 32, 8);
    ctx.fill();
    roundRect(ctx, lg.x + 170, lg.y + 60, 100, 32, 8);
    ctx.fill();
  }

  // Cinema screen
  const cn = zones.find((z) => z.kind === 'cinema');
  if (cn) {
    ctx.fillStyle = '#0d0e11';
    roundRect(ctx, cn.x + 18, cn.y + 42, cn.w - 36, 46, 6);
    ctx.fill();
    ctx.fillStyle = themePalette.accent;
    ctx.fillRect(cn.x + 26, cn.y + 52, cn.w - 52, 4);
  }

  // Arcade cabinets
  const ar = zones.find((z) => z.kind === 'arcade');
  if (ar) {
    ctx.fillStyle = '#24262b';
    roundRect(ctx, ar.x + 20, ar.y + 48, 36, 54, 5);
    ctx.fill();
    roundRect(ctx, ar.x + 68, ar.y + 48, 36, 54, 5);
    ctx.fill();
    ctx.fillStyle = '#fdd663';
    ctx.fillRect(ar.x + 26, ar.y + 58, 24, 16);
    ctx.fillStyle = '#8ab4f8';
    ctx.fillRect(ar.x + 74, ar.y + 58, 24, 16);
  }

  // Depth-sorted residents ONLY on the active floor
  const floorResidents = residents.filter((r) => r.floor === floor);
  const sorted = sortedCopy(floorResidents, (a, b) => a.y - b.y);
  ctx.imageSmoothingEnabled = false;
  const spriteSize = 64;

  for (const res of sorted) {
    let anim = animators.get(res.id);
    if (!anim) {
      anim = new AvatarAnimator(res.palette);
      animators.set(res.id, anim);
    }
    if (anim.palette !== res.palette) {
      anim.palette = res.palette;
    }

    const desiredAnim: AnimationName =
      res.emoteUntil && res.emoteUntil > nowMs
        ? res.animation
        : Math.hypot(res.targetX - res.x, res.targetY - res.y) > 2
          ? walkAnimForDelta(res.targetX - res.x, res.targetY - res.y)
          : res.animation;

    if (anim.anim !== desiredAnim) {
      anim.setAnimation(desiredAnim);
    }
    anim.update(16.6);

    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.beginPath();
    ctx.ellipse(res.x, res.y + 2, 16, 6, 0, 0, Math.PI * 2);
    ctx.fill();

    if (res.id === selectedId) {
      ctx.strokeStyle = lightTheme ? '#1f1f1f' : '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(res.x, res.y + 2, 19, 8, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    anim.draw(ctx, Math.round(res.x - spriteSize / 2), Math.round(res.y - 62), 1);

    ctx.font = '600 10px Inter, system-ui, sans-serif';
    const label = res.voiceActive ? `● ${res.displayName}` : res.displayName;
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = lightTheme ? 'rgba(255,255,255,0.9)' : 'rgba(16,17,19,0.85)';
    roundRect(ctx, res.x - tw / 2 - 6, res.y + 8, tw + 12, 16, 8);
    ctx.fill();
    ctx.fillStyle = res.voiceActive ? '#81c995' : lightTheme ? '#1f1f1f' : '#e3e3e6';
    ctx.fillText(label, res.x - tw / 2, res.y + 19);

    if (res.chatBubble && res.chatUntil && res.chatUntil > nowMs) {
      const msg = res.chatBubble.slice(0, 44);
      const bw = Math.min(180, ctx.measureText(msg).width + 16);
      ctx.fillStyle = lightTheme ? '#1f1f1f' : '#e8eaed';
      roundRect(ctx, res.x - bw / 2, res.y - 84, bw, 20, 8);
      ctx.fill();
      ctx.fillStyle = lightTheme ? '#ffffff' : '#131314';
      ctx.fillText(msg, res.x - bw / 2 + 8, res.y - 70);
    }
  }
}

function getFloorTheme(floor: FloorNumber, light: boolean) {
  if (floor === 2) {
    return {
      floorBg: light ? '#f2f5f7' : '#13171b',
      gridLine: light ? 'rgba(15,23,42,0.05)' : 'rgba(255,255,255,0.04)',
      zoneBg: light ? '#ffffff' : '#191f24',
      zoneBorder: light ? '#d5dce2' : '#2b333b',
      labelColor: light ? '#5f6368' : '#8e9aa6',
      deskFill: light ? '#e2e8ee' : '#262f37',
      deskTop: light ? '#cfd8e0' : '#343f4a',
      monitorColor: '#8ab4f8',
      plantColor: '#4e9a6c',
      accent: '#8ab4f8',
      poolFill: '#1b3a4b',
    };
  }
  if (floor === 3) {
    return {
      floorBg: light ? '#f3efe9' : '#16141a',
      gridLine: light ? 'rgba(100,70,40,0.08)' : 'rgba(255,255,255,0.04)',
      zoneBg: light ? '#faf7f2' : '#1f1c25',
      zoneBorder: light ? '#dfd7cb' : '#332e3d',
      labelColor: light ? '#6b6257' : '#a79fb3',
      deskFill: light ? '#e4dacb' : '#2e2936',
      deskTop: light ? '#d4c6b2' : '#3c3547',
      monitorColor: '#fdd663',
      plantColor: '#5fa36f',
      accent: '#fdd663',
      poolFill: '#1b3a4b',
    };
  }
  if (floor === 4) {
    return {
      floorBg: light ? '#f2ece1' : '#12181c',
      gridLine: light ? 'rgba(120,90,45,0.08)' : 'rgba(255,255,255,0.04)',
      zoneBg: light ? '#fbf8f3' : '#182126',
      zoneBorder: light ? '#dfd6c5' : '#29373f',
      labelColor: light ? '#6d6250' : '#8da2ad',
      deskFill: light ? '#e6dbc9' : '#27333a',
      deskTop: light ? '#d4c4ac' : '#35454e',
      monitorColor: '#81c995',
      plantColor: '#549e6b',
      accent: '#81c995',
      poolFill: light ? '#4aa7c2' : '#154d61',
    };
  }
  return {
    floorBg: light ? '#f5f6f8' : '#121316',
    gridLine: light ? 'rgba(15,23,42,0.045)' : 'rgba(255,255,255,0.035)',
    zoneBg: light ? '#ffffff' : '#181a1f',
    zoneBorder: light ? '#e0e3e7' : '#282a2e',
    labelColor: light ? '#5f6368' : '#8a9099',
    deskFill: light ? '#e7eaef' : '#252830',
    deskTop: light ? '#d8dde5' : '#313540',
    monitorColor: light ? '#1f1f1f' : '#81c995',
    plantColor: light ? '#4e8c64' : '#3d6e52',
    accent: '#81c995',
    poolFill: '#154d61',
  };
}

function walkAnimForDelta(dx: number, dy: number): AnimationName {
  if (Math.abs(dx) > Math.abs(dy)) {
    return dx < 0 ? 'walk_left' : 'walk_right';
  }
  return dy < 0 ? 'walk_up' : 'walk_down';
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
