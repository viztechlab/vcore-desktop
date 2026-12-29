import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Copy,
  ImagePlus,
  Loader2,
  Lock,
  Pause,
  Pencil,
  Play,
  Plus,
  Save,
  Search,
  Shuffle,
  Sparkles,
  Square,
  StepForward,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { ConfirmDialog } from './ConfirmDialog';
import { AvatarDto, ProviderDto, vcoreApi } from '../lib/api';
import {
  ANIMATION_CATALOGUE,
  AvatarAnimator,
  DEFAULT_PALETTES_V3,
  JUMP_ANIMATIONS,
  JUMP_DURATION_MS,
  JUMP_HEADROOM,
  isJumpAnimation,
  lightenHex,
  shadeHex,
  type AnimationName,
  type AvatarPalette,
  renderAvatarFrame,
} from '../lib/pixel-avatar';
import { Combobox } from './ui/Combobox';

interface AvatarStudioProps {
  serverOnline: boolean;
}

type LibraryTab = 'mine' | 'presets' | 'all';

/**
 * Part pickers, byte-for-byte the option set and labels of Cowork web's
 * AvatarEditor (v3): every v3 list opens with `Default` (the classic look of
 * that part) and the labels match the web's ("Suit (formal)", "Vest", "Pony",
 * "Twins", "Combat", "Shades"...).
 */
type Opt<T extends string> = { value: T; label: string };
const HAIR_STYLES: Opt<AvatarPalette['hairStyle']>[] = [
  { value: 'default', label: 'Default' },
  { value: 'bald', label: 'Bald' }, { value: 'buzz', label: 'Buzz' }, { value: 'short', label: 'Short' },
  { value: 'medium', label: 'Medium' }, { value: 'long', label: 'Long' }, { value: 'very_long', label: 'Very long' },
  { value: 'bob', label: 'Bob' }, { value: 'ponytail', label: 'Pony' }, { value: 'twin_tails', label: 'Twins' },
  { value: 'buns', label: 'Buns' }, { value: 'mohawk', label: 'Mohawk' }, { value: 'afro', label: 'Afro' },
  { value: 'undercut', label: 'Undercut' },
];
const TOPS: Opt<AvatarPalette['outfitTop']>[] = [
  { value: 'default', label: 'Default' },
  { value: 'shirt', label: 'Shirt' }, { value: 'polo', label: 'Polo' }, { value: 'sweater', label: 'Sweater' },
  { value: 'jacket', label: 'Jacket' }, { value: 'suit', label: 'Suit (formal)' },
  { value: 'utility_vest', label: 'Vest' }, { value: 'hoodie', label: 'Hoodie' }, { value: 'tank_top', label: 'Tank' },
  { value: 'trench_coat', label: 'Trench' }, { value: 'lab_coat', label: 'Lab coat' }, { value: 'apron', label: 'Apron' },
];
const BOTTOMS: Opt<AvatarPalette['pants']>[] = [
  { value: 'default', label: 'Default' },
  { value: 'slim', label: 'Slim' }, { value: 'cargo', label: 'Cargo' }, { value: 'suit', label: 'Suit (formal)' },
  { value: 'shorts', label: 'Shorts' }, { value: 'skirt', label: 'Skirt' },
];
const BOOTS: Opt<AvatarPalette['boots']>[] = [
  { value: 'default', label: 'Default' },
  { value: 'sneakers', label: 'Sneaker' }, { value: 'boots', label: 'Boots' }, { value: 'heavy_boots', label: 'Combat' },
  { value: 'heels', label: 'Heels' }, { value: 'dress_shoes', label: 'Dress' }, { value: 'sandals', label: 'Sandals' },
  { value: 'barefoot', label: 'Barefoot' },
];
const BELT: Opt<AvatarPalette['belt']>[] = [{ value: 'belt', label: 'Belt' }, { value: 'none', label: 'None' }];
const HAIR_ACC: Opt<AvatarPalette['hairAccessory']>[] = [
  { value: 'none', label: 'None' }, { value: 'ribbon', label: 'Ribbon' }, { value: 'headband', label: 'Band' },
];
const HEADWEAR: Opt<NonNullable<AvatarPalette['headwear']>>[] = [
  { value: 'none', label: 'None' }, { value: 'cap', label: 'Cap' }, { value: 'beanie', label: 'Beanie' },
  { value: 'hard_hat', label: 'Hard hat' }, { value: 'cowboy_hat', label: 'Cowboy' }, { value: 'party_hat', label: 'Party' },
  { value: 'headphones', label: 'Headphones' }, { value: 'bandana', label: 'Bandana' },
];
const FACE_ACC: Opt<AvatarPalette['faceAccessory']>[] = [
  { value: 'none', label: 'None' }, { value: 'glasses', label: 'Glasses' }, { value: 'sunglasses', label: 'Shades' },
  { value: 'eyepatch', label: 'Eyepatch' }, { value: 'monocle', label: 'Monocle' }, { value: 'goggles', label: 'Goggles' },
];
const FACIAL_HAIR: Opt<NonNullable<AvatarPalette['facialHair']>>[] = [
  { value: 'none', label: 'None' }, { value: 'mustache', label: 'Mustache' }, { value: 'beard', label: 'Beard' },
  { value: 'goatee', label: 'Goatee' },
];
const GLOVES: Opt<NonNullable<AvatarPalette['gloves']>>[] = [{ value: 'none', label: 'None' }, { value: 'gloves', label: 'Gloves' }];
const SCARF: Opt<NonNullable<AvatarPalette['scarf']>>[] = [{ value: 'none', label: 'None' }, { value: 'scarf', label: 'Scarf' }];
const BADGE: Opt<NonNullable<AvatarPalette['badge']>>[] = [{ value: 'none', label: 'None' }, { value: 'badge', label: 'Badge' }];
const partValues = <T extends string>(opts: Opt<T>[]): T[] => opts.map((o) => o.value);

/** Colour swatches, grouped adaptively like the web editor: only the colours
 *  that actually paint the current build are offered (no dead knobs). */
type ColorKey =
  | 'skin' | 'shadow' | 'hair' | 'eyeColor' | 'eyeHighlightColor'
  | 'outfit' | 'pantsColor' | 'bootsColor' | 'accent' | 'outline';
const ROBOT_COLORS: [ColorKey, string][] = [
  ['outfit', 'Shell'], ['accent', 'Controls'], ['eyeColor', 'Eyes'], ['outline', 'Line (edges)'],
];
const HUMAN_COLOR_GROUPS: { title: string; items: [ColorKey, string][] }[] = [
  { title: 'Body', items: [['skin', 'Skin'], ['shadow', 'Skin shade'], ['hair', 'Hair']] },
  { title: 'Eyes', items: [['eyeColor', 'Eye color'], ['eyeHighlightColor', 'Eye highlight']] },
  {
    title: 'Outfit',
    items: [['outfit', 'Top'], ['pantsColor', 'Pants'], ['bootsColor', 'Boots'], ['accent', 'Accent'], ['outline', 'Line (edges)']],
  },
];

/** Effective swatch value: an absent optional colour falls back to what the
 *  renderer derives (web `colorValue`). */
function colorValue(p: AvatarPalette, key: ColorKey): string {
  const v = p[key];
  if (typeof v === 'string' && v) return v;
  if (key === 'eyeColor') return '#30201b';
  if (key === 'eyeHighlightColor') return '#faf9fc';
  return '#000000';
}

/** Animations that keep playing after the movement keys are released (web parity). */
const PERSISTENT_ANIMS: AnimationName[] = [
  'working', 'sleeping', 'thinking', 'alert', 'error', 'offline',
  'rushing_down', 'rushing_up', 'rushing_left', 'rushing_right',
  'wave', 'talk', 'celebrate', 'point', 'carry', 'carry_down', 'carry_up', 'carry_left', 'carry_right', 'operate',
];
/** The playground chip groups, exactly as Cowork web's AvatarEditor lists them. */
const ANIM_GROUPS: { title: string; items: AnimationName[] }[] = [
  { title: 'Movement', items: ['idle', 'idle_up', 'idle_left', 'idle_right', 'walk_down', 'walk_up', 'walk_left', 'walk_right'] },
  { title: 'Rushing', items: ['rushing_down', 'rushing_up', 'rushing_left', 'rushing_right'] },
  { title: 'Jump', items: [...JUMP_ANIMATIONS] },
  { title: 'Seating', items: ['sit_down', 'sit_up', 'sit_left', 'sit_right'] },
  { title: 'States', items: ['working', 'sleeping', 'thinking', 'alert', 'error', 'offline'] },
  { title: 'Actions', items: ['wave', 'point', 'carry', 'carry_down', 'carry_up', 'carry_left', 'carry_right', 'operate', 'talk', 'celebrate'] },
];
type PlaygroundFacing = 'up' | 'down' | 'left' | 'right';
function idleAnimFor(facing: PlaygroundFacing): AnimationName {
  return facing === 'down' ? 'idle' : (`idle_${facing}` as AnimationName);
}

function createStarterV3(): AvatarPalette {
  return {
    ...DEFAULT_PALETTES_V3[0],
    artVersion: 'v3',
    v3Parts: { version: 1 },
  };
}

/**
 * Apply an AI-generated palette onto the current authoring metadata (web
 * `retainAuthoringMetadata` parity): the editor's body family survives, an
 * omitted optional colour stays absent so the renderer derives it.
 */
function applyGeneratedPalette(result: Record<string, string>, current: AvatarPalette): AvatarPalette {
  const d = DEFAULT_PALETTES_V3[0];
  const next: AvatarPalette = {
    ...current,
    skin: result.skin ?? d.skin,
    eyeColor: result.eyeColor ?? '#30201b',
    eyeHighlightColor: result.eyeHighlightColor ?? d.eyeHighlightColor ?? '#faf9fc',
    hair: result.hair ?? d.hair,
    outfit: result.outfit ?? d.outfit,
    outline: result.outline ?? d.outline,
    bg: 'transparent',
    shadow: result.shadow ?? d.shadow,
    highlight: result.highlight ?? d.highlight,
    accent: result.accent ?? d.accent,
    pantsColor: result.pantsColor ?? d.pantsColor,
    bootsColor: result.bootsColor ?? d.bootsColor,
    gender: (result.gender as AvatarPalette['gender']) ?? 'male',
    build: (result.build as AvatarPalette['build']) ?? 'normal',
    hairStyle: (result.hairStyle as AvatarPalette['hairStyle']) ?? 'medium',
    outfitTop: (result.outfitTop as AvatarPalette['outfitTop']) ?? 'jacket',
    pants: (result.pants as AvatarPalette['pants']) ?? 'slim',
    boots: (result.boots as AvatarPalette['boots']) ?? 'boots',
    belt: (result.belt as AvatarPalette['belt']) ?? 'belt',
    hairAccessory: (result.hairAccessory as AvatarPalette['hairAccessory']) ?? 'none',
    faceAccessory: (result.faceAccessory as AvatarPalette['faceAccessory']) ?? 'none',
    headwear: (result.headwear as AvatarPalette['headwear']) ?? 'none',
    facialHair: (result.facialHair as AvatarPalette['facialHair']) ?? 'none',
    gloves: (result.gloves as AvatarPalette['gloves']) ?? 'none',
    scarf: (result.scarf as AvatarPalette['scarf']) ?? 'none',
    badge: (result.badge as AvatarPalette['badge']) ?? 'none',
    hairAccColor: result.hairAccColor ?? d.hairAccColor,
    faceAccColor: result.faceAccColor ?? d.faceAccColor,
  };
  // Optional colours: only set when the AI returned one, otherwise the engine
  // derives them (shirt = tint of suit, tie/buckle/scarf = accent, ...).
  const optional = ['shirtColor', 'tieColor', 'buckleColor', 'headwearColor', 'scarfColor', 'gloveColor'] as const;
  for (const key of optional) {
    if (result[key]) next[key] = result[key];
    else delete next[key];
  }
  const family = current.bodyFamily ?? current.gender;
  return {
    ...next,
    artVersion: 'v3',
    bodyFamily: family,
    gender: family === 'robot' ? current.gender : family,
    v3Parts: { version: 1 },
  };
}

/** Downscale an attached reference image to a small JPEG data URL. */
async function downscaleRefImage(file: File, maxDim = 1024): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', 0.85);
  } finally {
    bitmap.close();
  }
}

export function AvatarThumb({ palette }: { palette: AvatarPalette }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, c.width, c.height);
    renderAvatarFrame(ctx, 'idle', 0, { ...palette, artVersion: 'v3', v3Parts: { version: 1 } }, 0, 0, 1);
  }, [palette]);
  return <canvas ref={ref} width={64} height={64} className="w-12 h-12 rounded-md border" style={{ borderColor: 'var(--border)', imageRendering: 'pixelated' }} />;
}

export function AvatarStudio({ serverOnline }: AvatarStudioProps) {
  const [avatars, setAvatars] = useState<AvatarDto[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editingBuiltin, setEditingBuiltin] = useState(false);
  const [search, setSearch] = useState('');
  /** Library tabs: My Avatars (custom, default) | Presets (locked) | All. */
  const [libraryTab, setLibraryTab] = useState<LibraryTab>('mine');
  const [name, setName] = useState('My Avatar');
  const [palette, setPalette] = useState<AvatarPalette>(createStarterV3);
  // Playground state (web AvatarEditor parity): Shift and the direction keys
  // are LIVE; carrying and sitting are toggles switched on and off.
  const [currentAnim, setCurrentAnim] = useState<AnimationName>('idle');
  const [playing, setPlaying] = useState(true);
  const [carryOn, setCarryOn] = useState(false);
  const [sitting, setSitting] = useState<PlaygroundFacing | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [confirmDeleteAvatar, setConfirmDeleteAvatar] = useState<{ id: string; name: string } | null>(null);
  // "Describe it, let AI fill the style" (web AvatarEditor parity): backend,
  // prompt and one optional reference image. `aiError` is a role=alert line.
  const [backends, setBackends] = useState<ProviderDto[]>([]);
  const [aiBackendId, setAiBackendId] = useState('');
  const [aiPrompt, setAiPrompt] = useState('');
  const [refImage, setRefImage] = useState<string | null>(null);
  const [refName, setRefName] = useState('');
  const [generating, setGenerating] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const refFileRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const stoppedRef = useRef(false);

  // The AI backend picker lists the configured, active backends. The choice
  // is remembered so a second generation does not re-pick the same row.
  useEffect(() => {
    if (!serverOnline) return;
    let cancelled = false;
    vcoreApi
      .listProviders()
      .then((list) => {
        if (cancelled) return;
        const active = list.filter((p) => p.isActive);
        setBackends(active);
        setAiBackendId((cur) => {
          if (cur && active.some((p) => p.id === cur)) return cur;
          const stored = localStorage.getItem('vcore.avatarAiBackend');
          if (stored && active.some((p) => p.id === stored)) return stored;
          return (active.find((p) => p.isDefault) ?? active[0])?.id ?? '';
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [serverOnline]);

  function pickBackend(id: string) {
    setAiBackendId(id);
    try {
      localStorage.setItem('vcore.avatarAiBackend', id);
    } catch {
      /* storage blocked */
    }
  }

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const animRef = useRef<AvatarAnimator | null>(null);
  const rafRef = useRef(0);
  const lastTimeRef = useRef(0);
  const keysRef = useRef<Set<string>>(new Set());
  const currentAnimRef = useRef<AnimationName>('idle');
  const playingRef = useRef(true);
  const paletteRef = useRef(palette);
  paletteRef.current = palette;
  playingRef.current = playing;
  const carryRef = useRef(false);
  const sitRef = useRef<PlaygroundFacing | null>(null);
  const lastFacingRef = useRef<PlaygroundFacing>('down');
  const jumpRef = useRef(0);
  const jumpFaceRef = useRef<PlaygroundFacing>('down');
  const shortcutsRef = useRef({ jump: () => {}, sit: () => {}, carry: () => {} });

  async function loadAvatars() {
    if (!serverOnline) return;
    const list = await vcoreApi.listAvatars();
    setAvatars(list);
    if (list.length > 0 && !selectedId) {
      const first = list[0];
      setSelectedId(first.id);
      setName(first.name);
      setPalette({ ...createStarterV3(), ...(first.paletteJson as unknown as AvatarPalette), artVersion: 'v3', v3Parts: { version: 1 } });
    }
  }

  useEffect(() => {
    loadAvatars().catch(() => undefined);
  }, [serverOnline]);

  // The animator is created ONCE; palette swaps go in place so the pose
  // (frame/elapsed) survives a colour edit, exactly like the web editor.
  useEffect(() => {
    if (!animRef.current) animRef.current = new AvatarAnimator(palette);
  }, []);
  useEffect(() => {
    if (animRef.current) animRef.current.palette = palette;
    else animRef.current = new AvatarAnimator(palette);
  }, [palette]);

  // Keyboard: WASD / arrows walk, Shift rushes, Space jumps, Insert sits (the
  // keys then only turn the pose), C toggles carry. Never while typing.
  useEffect(() => {
    const isTypingTarget = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      if (!el?.tagName) return false;
      return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
    };
    // WASD aliases arrows (e.code = physical position, layout-independent,
    // with e.key fallback for keyboards/remote inputs that report no code).
    const normKey = (e: KeyboardEvent): string | null => {
      switch (e.code) {
        case 'KeyW': return 'ArrowUp';
        case 'KeyA': return 'ArrowLeft';
        case 'KeyS': return 'ArrowDown';
        case 'KeyD': return 'ArrowRight';
        case 'KeyC': return 'c';
        default: break;
      }
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (k === 'w') return 'ArrowUp';
      if (k === 'a') return 'ArrowLeft';
      if (k === 's') return 'ArrowDown';
      if (k === 'd') return 'ArrowRight';
      return e.key;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || e.ctrlKey || e.altKey || e.metaKey) return;
      const k = normKey(e);
      if (!k) return;
      // Space is a JUMP here, never a page scroll or a focused button press.
      if (k === ' ' || e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat) shortcutsRef.current.jump();
        return;
      }
      if (k === 'Insert') {
        if (e.repeat) return;
        e.preventDefault();
        shortcutsRef.current.sit();
        return;
      }
      if (k === 'c') {
        if (e.repeat) return;
        e.preventDefault();
        shortcutsRef.current.carry();
        return;
      }
      if (k === 'Shift' || ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(k)) {
        e.preventDefault();
        keysRef.current.add(k);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      const k = normKey(e);
      if (!k) return;
      keysRef.current.delete(k);
    };
    // Losing focus mid-press would otherwise leave a key stuck down.
    const onBlur = () => keysRef.current.clear();
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  /** Point the mount-only listener at THIS render's handlers. */
  useEffect(() => {
    shortcutsRef.current = { jump: beginJump, sit: toggleSitting, carry: toggleCarry };
  });

  // Animation loop (mount-only: palette changes must not restart it).
  useEffect(() => {
    const loop = (timestamp: number) => {
      // Clamped like the office: a hidden tab must not hand the animator a 5 s frame.
      const dt = lastTimeRef.current ? Math.min(timestamp - lastTimeRef.current, 50) : 16;
      lastTimeRef.current = timestamp;

      const keys = keysRef.current;
      const anim = animRef.current;
      if (!anim) {
        rafRef.current = requestAnimationFrame(loop);
        return;
      }

      /**
       * One gait decision, the vocabulary of the rooms: direction keys WALK,
       * Shift rushes, C carries, Insert sits and Space jumps. A chip picked
       * from the list keeps playing until a key says otherwise.
       */
      const dir: PlaygroundFacing | null = keys.has('ArrowUp')
        ? 'up'
        : keys.has('ArrowDown')
          ? 'down'
          : keys.has('ArrowLeft')
            ? 'left'
            : keys.has('ArrowRight')
              ? 'right'
              : null;
      if (dir) lastFacingRef.current = dir;
      if (jumpRef.current > 0) {
        jumpRef.current = Math.max(0, jumpRef.current - dt);
        anim.setAnimation(`jump_${jumpFaceRef.current}` as AnimationName);
      } else if (sitRef.current) {
        // Insert is the sit toggle: a direction key only TURNS the seated body.
        if (dir && dir !== sitRef.current) {
          sitRef.current = dir;
          setSitting(dir);
        }
        anim.setAnimation(`sit_${sitRef.current}` as AnimationName);
      } else if (dir) {
        anim.setAnimation(
          (carryRef.current ? `carry_${dir}` : keys.has('Shift') ? `rushing_${dir}` : `walk_${dir}`) as AnimationName,
        );
      } else if (carryRef.current) {
        anim.setAnimation(`carry_${lastFacingRef.current}` as AnimationName);
      } else if (!PERSISTENT_ANIMS.includes(anim.anim)) {
        // Nothing held and no pose chosen: settle to the matching idle.
        anim.setAnimation(idleAnimFor(lastFacingRef.current));
      }

      if (playingRef.current) anim.update(dt);
      // Keep the label in sync with keyboard/behaviour-driven changes.
      if (anim.anim !== currentAnimRef.current) {
        currentAnimRef.current = anim.anim;
        setCurrentAnim(anim.anim);
      }

      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d')!;
        ctx.imageSmoothingEnabled = false;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        // Transparent checker background
        for (let r = 0; r * 8 < canvas.height; r++)
          for (let c = 0; c * 8 < canvas.width; c++) {
            ctx.fillStyle = (r + c) % 2 === 0 ? '#cccccc' : '#ffffff';
            ctx.fillRect(c * 8, r * 8, 8, 8);
          }
        anim.draw(ctx, 0, JUMP_HEADROOM, 1);
      }

      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafRef.current);
  }, []);

  /** Back to a clean playground: no keys held, no carry, no seat, no jump. */
  function resetPlayground() {
    keysRef.current.clear();
    jumpRef.current = 0;
    sitRef.current = null;
    setSitting(null);
    carryRef.current = false;
    setCarryOn(false);
    lastFacingRef.current = 'down';
  }

  /** Space (or a Jump chip): one arc, then back to whatever the body was doing. */
  function beginJump(facing?: PlaygroundFacing) {
    // A seated body has to stand up first - same rule as the rooms.
    if (sitRef.current) return;
    const face = facing ?? lastFacingRef.current;
    jumpFaceRef.current = face;
    lastFacingRef.current = face;
    jumpRef.current = JUMP_DURATION_MS;
    // A paused playground still owes the caller a visible jump.
    playingRef.current = true;
    setPlaying(true);
    animRef.current?.setAnimation(`jump_${face}`, { restart: true });
  }

  /** Insert: sit on the floor facing the way the body was going, or stand up. */
  function toggleSitting() {
    if (sitRef.current) {
      sitRef.current = null;
      setSitting(null);
      animRef.current?.setAnimation(idleAnimFor(lastFacingRef.current));
      return;
    }
    jumpRef.current = 0;
    sitRef.current = lastFacingRef.current;
    setSitting(sitRef.current);
  }

  /** C: carry gait on/off (a mode, so it stays until pressed again). */
  function toggleCarry() {
    carryRef.current = !carryRef.current;
    setCarryOn(carryRef.current);
  }

  function setAnim(name: AnimationName) {
    if (isJumpAnimation(name)) {
      beginJump(name.slice('jump_'.length) as PlaygroundFacing);
      return;
    }
    // A chip is a POSE, so it releases the toggles it would fight with.
    sitRef.current = null;
    setSitting(null);
    carryRef.current = false;
    setCarryOn(false);
    currentAnimRef.current = name;
    setCurrentAnim(name);
    animRef.current?.setAnimation(name, { restart: true });
  }

  const animDef = ANIMATION_CATALOGUE.find((d) => d.name === currentAnim);

  /**
   * "Random" (web `handleRandomize` parity): keeps the body family, repaints the
   * colours and picks a random part per slot; a robot only gets its shell,
   * controls, eyes and outline re-rolled.
   */
  function randomizeV3() {
    const pick = <T,>(arr: T[]): T => arr[Math.floor(Math.random() * arr.length)];
    const colors = ['#2d6ed6', '#27ae60', '#8e44ad', '#c0392b', '#1abc9c', '#e67e22', '#e84393', '#00bcd4', '#ff5722', '#f39c12'];
    setPalette((prev) => {
      if (prev.bodyFamily === 'robot') {
        const shell = pick(['#52606d', '#8b9aa8', '#b0bec5', '#d5dce2', '#6d7d91', '#c8b99a', ...colors]);
        return {
          ...prev,
          artVersion: 'v3',
          v3Parts: { version: 1 },
          outfit: shell,
          accent: pick(['#00bdf0', '#ff242e', '#ffa000', '#4caf50', '#e84393', '#faf9fc', '#1a1a1a', ...colors]),
          eyeColor: pick(['#17171f', '#00bdf0', '#ff242e', '#ffa000', '#faf9fc', '#27ae60', '#e84393']),
          eyeHighlightColor: pick(['#faf9fc', '#ffffff', '#bdeeff', '#ffe7a3']),
          outline: shadeHex(shell, 0.78),
        };
      }
      const skins = ['#f5c5a3', '#dda882', '#c8835a', '#f0d5b0', '#8d5524', '#f8dcc5', '#e8b89a', '#ffd1a4', '#6b3a2a'];
      const hairs = ['#1a1a1a', '#3d2b1f', '#7c3f00', '#d4a050', '#ffcc00', '#cc2200', '#aa00cc', '#888888', '#ffffff'];
      const accColors = ['#ff6b9d', '#16a085', '#e84393', '#2980b9', '#e03c3c', '#f39c12', '#8e44ad', '#27ae60', '#e67e22', '#1abc9c'];
      const skin = pick(skins);
      // Values below mirror the web's randomizer: `default` is never rolled
      // (a random look picks a real part), and accessories mostly stay off.
      const hairStyle = pick(partValues(HAIR_STYLES).filter((v) => v !== 'default'));
      const outfitTop = pick(partValues(TOPS).filter((v) => v !== 'default'));
      const pants = pick(partValues(BOTTOMS).filter((v) => v !== 'default'));
      const boots = pick(partValues(BOOTS).filter((v) => v !== 'default'));
      const fam = pick(['male', 'female'] as const);
      return {
        ...prev,
        artVersion: 'v3',
        v3Parts: { version: 1 },
        bodyFamily: fam,
        gender: fam,
        skin,
        hair: pick(hairs),
        outfit: pick(colors),
        pantsColor: pick([...colors, '#1a1a2e', '#2c3e50', '#4a2c0a']),
        bootsColor: pick(['#3d2b1f', '#2c2c2c', '#1a1a2e', '#5d4037', '#4a3728']),
        accent: pick(colors),
        eyeColor: pick(['#30201b', '#2456a6', '#2b7a43', '#6b3a91', '#72501e', '#174f5c', '#4b2638']),
        eyeHighlightColor: pick(['#faf9fc', '#ffffff', '#d8f2ff', '#fff0c2']),
        shadow: shadeHex(skin, 0.35),
        highlight: lightenHex(skin, 0.3),
        hairAccColor: pick(accColors),
        faceAccColor: pick(['#2c2c2c', '#1a1a1a', '#3d2b1f', '#000080', '#4a4a4a']),
        hairStyle,
        outfitTop,
        pants,
        boots,
        belt: pick(['belt', 'belt', 'belt', 'none'] as AvatarPalette['belt'][]),
        hairAccessory: pick(['none', 'none', 'none', 'ribbon', 'headband'] as AvatarPalette['hairAccessory'][]),
        faceAccessory: pick(['none', 'none', 'none', 'glasses', 'sunglasses', 'eyepatch', 'monocle', 'goggles'] as AvatarPalette['faceAccessory'][]),
        headwear: pick(['none', 'none', 'none', 'cap', 'beanie', 'hard_hat', 'cowboy_hat', 'party_hat', 'headphones', 'bandana'] as NonNullable<AvatarPalette['headwear']>[]),
        facialHair: pick(['none', 'none', 'none', 'mustache', 'beard', 'goatee'] as NonNullable<AvatarPalette['facialHair']>[]),
        gloves: pick(['none', 'none', 'none', 'gloves'] as NonNullable<AvatarPalette['gloves']>[]),
        scarf: pick(['none', 'none', 'none', 'scarf'] as NonNullable<AvatarPalette['scarf']>[]),
        badge: pick(['none', 'none', 'none', 'badge'] as NonNullable<AvatarPalette['badge']>[]),
      };
    });
  }

  /** A part pick writes the v3 part schema marker along with the value, so the
   *  renderer never mistakes a v3 choice for an ignored legacy value. */
  function setPart<K extends keyof AvatarPalette>(key: K, value: AvatarPalette[K]) {
    setPalette((p) => ({ ...p, [key]: value, artVersion: 'v3', v3Parts: { version: 1 } }));
  }

  /** Body family switch (web `updateModel('bodyFamily')` parity): parts go back
   *  to `default`/`none`, so a robot never inherits a stale human wardrobe. */
  function switchFamily(fam: 'male' | 'female' | 'robot') {
    setPalette((p) => ({
      ...p,
      bodyFamily: fam,
      gender: fam === 'robot' ? 'male' : fam,
      artVersion: 'v3',
      v3Parts: { version: 1 },
      hairStyle: 'default',
      outfitTop: 'default',
      pants: 'default',
      boots: 'default',
      belt: 'none',
      hairAccessory: 'none',
      faceAccessory: 'none',
      headwear: 'none',
      facialHair: 'none',
      gloves: 'none',
      scarf: 'none',
      badge: 'none',
      ...(fam !== 'robot' ? { eyeHighlightColor: p.eyeHighlightColor || '#faf9fc' } : {}),
    }));
  }

  /** Recompute the colours the renderer derives from the main ones (web
   *  `handleAutoDerive`): skin shade from skin, edge line from the top colour. */
  function autoDeriveShading() {
    setPalette((p) => ({
      ...p,
      ...(p.bodyFamily === 'robot' ? {} : { shadow: shadeHex(p.skin, 0.35) }),
      outline: shadeHex(p.outfit, 0.62),
    }));
  }

  const selBackend = backends.find((b) => b.id === aiBackendId);
  const visionOk = !!(selBackend?.isVision || selBackend?.visionProxyBackendId);

  async function handleAttachRef(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = ''; // allow re-attaching the same file
    if (!f) return;
    if (!f.type.startsWith('image/')) {
      setAiError('Only image files can be attached.');
      return;
    }
    if (f.size > 10 * 1024 * 1024) {
      setAiError('Image is too large (max 10 MB).');
      return;
    }
    try {
      const url = await downscaleRefImage(f);
      if (url.length > 9 * 1024 * 1024) {
        setAiError('Downscaled image is still too large.');
        return;
      }
      setRefImage(url);
      setRefName(f.name);
      setAiError(null);
    } catch {
      setAiError('Could not read that image.');
    }
  }

  async function handleGenerate() {
    if (isRobot) {
      setAiError('AI generation is for human avatars. Robot colors can be edited or randomized below.');
      return;
    }
    if (!aiPrompt.trim()) {
      setAiError('Enter a prompt first.');
      return;
    }
    if (!aiBackendId) {
      setAiError('Select an AI backend first.');
      return;
    }
    if (refImage && !visionOk) {
      setAiError('The selected backend has no vision support - attach works only with a vision backend (or one with a vision proxy).');
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    stoppedRef.current = false;
    setGenerating(true);
    setAiError(null);
    try {
      const result = await vcoreApi.generateAvatarPalette(
        {
          backendId: aiBackendId,
          prompt: aiPrompt.trim(),
          ...(refImage ? { referenceImage: refImage } : {}),
        },
        controller.signal,
      );
      if (stoppedRef.current) return;
      setPalette((prev) => applyGeneratedPalette(result, prev));
      setAnim('idle');
      setStatus('Avatar generated! Fine-tune the style below.');
    } catch (err) {
      if (stoppedRef.current) return;
      const message = err instanceof Error ? err.message : String(err);
      setAiError(message || 'AI generation failed.');
    } finally {
      abortRef.current = null;
      setGenerating(false);
    }
  }

  function stopGenerate() {
    stoppedRef.current = true;
    abortRef.current?.abort();
    setGenerating(false);
  }

  async function handleSave() {
    if (!serverOnline) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setSaveError('Give the avatar a name first.');
      return;
    }
    const editingId = selectedId && !editingBuiltin ? selectedId : null;
    // Instant feedback; the API enforces the unique name as the source of truth.
    const dupe = avatars.some(
      (a) => a.name.toLowerCase() === trimmedName.toLowerCase() && a.id !== editingId,
    );
    if (dupe) {
      setSaveError(`An avatar named "${trimmedName}" already exists.`);
      return;
    }
    setSaveError(null);
    const payload = {
      name: trimmedName,
      paletteJson: { ...palette, artVersion: 'v3', v3Parts: { version: 1 } } as unknown as Record<string, unknown>,
    };
    try {
      if (editingId) {
        const updated = await vcoreApi.updateAvatar(editingId, payload);
        setAvatars((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
        setStatus('Updated avatar');
      } else {
        const created = await vcoreApi.createAvatar(payload);
        setAvatars((prev) => [...prev, created]);
        setSelectedId(created.id);
        setEditingBuiltin(false);
        // The new avatar lives in My Avatars - show it there when we return.
        setLibraryTab('mine');
        setStatus('Saved new avatar');
      }
      setEditing(false);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    }
  }

  function startNewAvatar() {
    setSelectedId(null);
    setEditingBuiltin(false);
    setName('My Avatar');
    setPalette(createStarterV3());
    setStatus(null);
    setSaveError(null);
    setAiError(null);
    setLibraryTab('mine');
    setEditing(true);
  }

  function startEditAvatar(a: AvatarDto) {
    const pal = { ...createStarterV3(), ...(a.paletteJson as unknown as AvatarPalette), artVersion: 'v3' as const };
    setSelectedId(a.id);
    setEditingBuiltin(Boolean(a.isBuiltin));
    setName(a.isBuiltin ? `${a.name} (Copy)` : a.name);
    setPalette(pal);
    setStatus(null);
    setSaveError(null);
    setAiError(null);
    setEditing(true);
  }

  async function handleDelete(id: string) {
    if (!serverOnline) return;
    await vcoreApi.deleteAvatar(id);
    setAvatars((prev) => prev.filter((a) => a.id !== id));
    if (selectedId === id) setSelectedId(null);
  }

  const isRobot = palette.bodyFamily === 'robot';
  /** The swatch groups of the current build (web `colorGroups`). */
  const colorGroups: { title: string; items: [ColorKey, string][] }[] = isRobot
    ? [{ title: 'Robot', items: ROBOT_COLORS }]
    : HUMAN_COLOR_GROUPS;
  const myCount = avatars.filter((a) => !a.isBuiltin).length;
  const presetCount = avatars.length - myCount;
  const libraryTabs: { key: LibraryTab; label: string; count: number }[] = [
    { key: 'mine', label: 'My Avatars', count: myCount },
    { key: 'presets', label: 'Presets', count: presetCount },
    { key: 'all', label: 'All', count: avatars.length },
  ];
  const scopedAvatars = avatars.filter((a) =>
    libraryTab === 'mine' ? !a.isBuiltin : libraryTab === 'presets' ? a.isBuiltin : true,
  );
  const filteredAvatars = scopedAvatars.filter((a) =>
    a.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const emptyText =
    libraryTab === 'mine'
      ? avatars.some((a) => !a.isBuiltin)
        ? 'No avatars match that filter.'
        : 'You have no custom avatars yet. Click "New Avatar" to create one, or duplicate a preset.'
      : libraryTab === 'presets'
        ? 'No presets match that filter.'
        : 'No avatars found. Click "New Avatar" to create one.';

  if (!editing) {
    return (
      <div className="space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold tracking-tight flex items-center gap-2">
              <Sparkles size={15} /> Avatars
            </h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              Browse your pixel avatars or create and customize your own character.
            </p>
          </div>
          <button
            type="button"
            className="h-8 px-3.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
            style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            onClick={startNewAvatar}
          >
            <Plus size={13} /> New Avatar
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div
            role="tablist"
            aria-label="Avatar library"
            className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-0.5 text-xs"
          >
            {libraryTabs.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={libraryTab === t.key}
                className="rounded-md px-3 py-1.5 font-medium transition-colors inline-flex items-center gap-1.5"
                style={
                  libraryTab === t.key
                    ? { background: 'var(--accent-soft)', color: 'var(--accent)' }
                    : { color: 'var(--text-muted)' }
                }
                onClick={() => setLibraryTab(t.key)}
              >
                {t.key === 'presets' && <Lock size={11} />}
                {t.label}
                <span className="text-[10px] opacity-70">{t.count}</span>
              </button>
            ))}
          </div>
          <div className="relative flex-1 min-w-[12rem] max-w-[20rem] ml-auto">
            <Search
              size={13}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
              style={{ color: 'var(--text-dim)' }}
            />
            <input
              className="w-full h-8 pl-7 pr-2.5 rounded-lg border text-xs outline-none"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
              placeholder="Filter avatars…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        {libraryTab === 'presets' && (
          <p className="m-0 flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
            <Lock size={11} /> Presets are locked reference looks - duplicate one into My Avatars to customize it.
          </p>
        )}

        {status && (
          <div className="px-3 py-1.5 rounded-lg border text-[11px]" style={{ borderColor: 'var(--border)', color: 'var(--success)' }}>
            {status}
          </div>
        )}

        {filteredAvatars.length === 0 ? (
          <p className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            {emptyText}
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {filteredAvatars.map((a) => {
              const pal = { ...createStarterV3(), ...(a.paletteJson as unknown as AvatarPalette), artVersion: 'v3' as const };
              return (
                <div
                  key={a.id}
                  className="p-3 rounded-xl border flex flex-col gap-3 transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    borderColor: 'var(--border)',
                    background: 'var(--bg-subtle)',
                  }}
                >
                  <div className="flex items-center gap-3">
                    <AvatarThumb palette={pal} />
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-[13px] truncate">{a.name}</div>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        {a.isBuiltin ? (
                          <span
                            className="inline-flex items-center gap-1 px-1.5 py-px rounded-full text-[10px]"
                            style={{ background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }}
                            title="Built-in preset - locked. Duplicate it to customize a copy."
                          >
                            <Lock size={9} /> Preset · locked
                          </span>
                        ) : (
                          <span
                            className="px-1.5 py-px rounded-full text-[10px]"
                            style={{ background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }}
                          >
                            Custom
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 pt-1 border-t" style={{ borderColor: 'var(--border-muted)' }}>
                    {a.isBuiltin ? (
                      <button
                        type="button"
                        className="flex-1 h-7 rounded-md border text-[11px] font-medium inline-flex items-center justify-center gap-1 hover:bg-[var(--bg-hover)]"
                        style={{ borderColor: 'var(--border)' }}
                        title="Locked preset - copy it into My Avatars and edit the copy"
                        onClick={() => startEditAvatar(a)}
                      >
                        <Copy size={11} /> Duplicate
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="flex-1 h-7 rounded-md border text-[11px] font-medium inline-flex items-center justify-center gap-1 hover:bg-[var(--bg-hover)]"
                          style={{ borderColor: 'var(--border)' }}
                          title="Edit avatar"
                          onClick={() => startEditAvatar(a)}
                        >
                          <Pencil size={11} /> Edit
                        </button>
                        <button
                          type="button"
                          className="h-7 w-7 rounded-md border inline-flex items-center justify-center hover:bg-[var(--bg-hover)]"
                          style={{ borderColor: 'var(--border)', color: 'var(--error)' }}
                          title="Delete avatar"
                          onClick={() => setConfirmDeleteAvatar({ id: a.id, name: a.name })}
                        >
                          <Trash2 size={11} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {confirmDeleteAvatar && (
          <ConfirmDialog
            variant="danger"
            title="Delete avatar?"
            message={
              <>
                Are you sure you want to delete <span className="font-semibold text-[var(--text)]">{confirmDeleteAvatar.name}</span>?
              </>
            }
            confirmText="Delete"
            onNo={() => setConfirmDeleteAvatar(null)}
            onYes={() => handleDelete(confirmDeleteAvatar.id)}
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="h-7 px-2.5 rounded-lg border text-xs inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)]"
          style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
          onClick={() => setEditing(false)}
        >
          <ArrowLeft size={13} /> Back to Avatars
        </button>
        <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
          {selectedId && !editingBuiltin ? 'Editing Avatar' : 'New Custom Avatar'}
        </span>
      </div>

      {/* Describe it, let AI fill the style (web AvatarEditor parity) */}
      <section
        className="p-4 rounded-2xl border space-y-3 text-xs"
        style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
      >
        <h3 className="m-0 text-[13px] font-semibold flex items-center gap-2">
          <Sparkles size={14} style={{ color: 'var(--accent)' }} /> Describe it, let AI fill the style
        </h3>
        <div className="grid gap-3 md:grid-cols-[minmax(0,220px)_minmax(0,1fr)_auto] md:items-end">
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-muted)' }}>
              AI Backend
              {visionOk && (
                <span
                  className="rounded px-1 py-px text-[10px] font-bold"
                  style={{ background: 'rgba(111,154,232,0.18)', color: 'var(--accent)' }}
                >
                  vision
                </span>
              )}
            </div>
            <Combobox
              className="w-full"
              value={aiBackendId}
              placeholder="Select an AI backend…"
              ariaLabel="AI backend"
              options={backends.map((b) => ({
                value: b.id,
                label: b.name,
                sublabel: b.modelId,
                badge: b.isVision || b.visionProxyBackendId ? 'vision' : undefined,
              }))}
              onChange={pickBackend}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="avatar-ai-prompt" className="block font-medium" style={{ color: 'var(--text-muted)' }}>
              Prompt
            </label>
            <input
              id="avatar-ai-prompt"
              value={aiPrompt}
              onChange={(e) => setAiPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !generating && !e.shiftKey) {
                  e.preventDefault();
                  void handleGenerate();
                }
              }}
              maxLength={2000}
              placeholder="e.g. cheerful blue-haired engineer, yellow vest, energetic"
              className="w-full h-[38px] px-3 rounded-lg border outline-none text-xs"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
            />
          </div>
          <div className="flex gap-2">
            <input
              ref={refFileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => void handleAttachRef(e)}
            />
            <button
              type="button"
              onClick={() => refFileRef.current?.click()}
              title={refImage ? 'Replace the reference image' : 'Attach one reference image (vision backends only)'}
              aria-label={refImage ? 'Replace the reference image' : 'Attach reference image'}
              className="h-[38px] px-3 rounded-lg border inline-flex items-center hover:bg-[var(--bg-hover)]"
              style={{
                borderColor: refImage ? 'var(--accent)' : 'var(--border)',
                color: refImage ? 'var(--accent)' : 'var(--text)',
                background: 'var(--bg)',
              }}
            >
              <ImagePlus size={13} />
            </button>
            <button
              type="button"
              onClick={() => void handleGenerate()}
              disabled={generating || isRobot}
              title={
                isRobot
                  ? 'AI generation is for human avatars. Robot colors can be edited or randomized below.'
                  : 'Let the selected backend describe the character as an avatar palette'
              }
              className="h-[38px] px-4 rounded-lg font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            >
              {generating ? (
                <>
                  <Loader2 size={13} className="animate-spin" /> Generating...
                </>
              ) : (
                <>
                  <Sparkles size={13} /> Generate
                </>
              )}
            </button>
            {generating && (
              <button
                type="button"
                onClick={stopGenerate}
                title="Stop waiting for the AI"
                className="h-[38px] px-3 rounded-lg border inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text)' }}
              >
                <Square size={12} /> Stop
              </button>
            )}
          </div>
        </div>
        {refImage && (
          <div
            className="flex items-center gap-2 rounded-lg border p-2"
            style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
          >
            <img
              src={refImage}
              alt="Reference"
              className="h-12 w-12 shrink-0 rounded border object-cover"
              style={{ borderColor: 'var(--border)' }}
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12px] font-semibold" title={refName}>
                {refName || 'Reference image'}
              </div>
              <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                Used as visual reference by vision-capable backends.
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setRefImage(null);
                setRefName('');
              }}
              title="Remove reference image"
              aria-label="Remove reference image"
              className="shrink-0 px-2 py-1 rounded-lg border hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
            >
              <X size={13} />
            </button>
          </div>
        )}
        {refImage && !visionOk && (
          <p className="m-0 text-[11px]" style={{ color: '#b45309' }}>
            The selected backend has no vision support - attach works only with a vision backend (or one with a vision
            proxy).
          </p>
        )}
        {aiError && (
          <p role="alert" className="m-0 text-[11px]" style={{ color: 'var(--error)' }}>
            {aiError}
          </p>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: playground (web AvatarEditor parity) */}
        <div className="lg:col-span-5 space-y-4">
          <div className="p-4 rounded-2xl border space-y-3" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-2 font-semibold">
                <Sparkles size={14} /> Playground
              </div>
              <button className="px-2.5 h-7 rounded-full border flex items-center gap-1 hover:bg-[var(--bg-hover)]" style={{ borderColor: 'var(--border)' }} onClick={randomizeV3}>
                <Shuffle size={12} /> Random
              </button>
            </div>

            <div className="flex justify-center">
              <canvas
                ref={canvasRef}
                width={64}
                height={64 + JUMP_HEADROOM}
                onClick={() => canvasRef.current?.focus()}
                className="h-[320px] w-auto rounded-lg border-2 cursor-pointer"
                style={{ borderColor: 'var(--border)', imageRendering: 'pixelated', background: '#eee' }}
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                <strong data-playground-anim style={{ color: 'var(--text)', fontSize: 13 }}>
                  {currentAnim}
                </strong>
                {animDef ? (
                  <span>
                    {' '}
                    · {animDef.frames}f @ {animDef.fps}fps{animDef.loop ? '' : ' · once'}
                  </span>
                ) : null}
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setPlaying((p) => !p)}
                  className="h-7 w-7 rounded-lg border inline-flex items-center justify-center hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border)' }}
                  title={playing ? 'Pause' : 'Play'}
                >
                  {playing ? <Pause size={13} /> : <Play size={13} />}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const a = animRef.current;
                    const def = ANIMATION_CATALOGUE.find((d) => d.name === a?.anim);
                    if (!a || !def) return;
                    setPlaying(false);
                    playingRef.current = false;
                    a.frame = (a.frame + 1) % def.frames;
                    a.elapsed = 0;
                  }}
                  className="h-7 w-7 rounded-lg border inline-flex items-center justify-center hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border)' }}
                  title="Next frame"
                >
                  <StepForward size={13} />
                </button>
              </div>
            </div>

            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wide mb-1" style={{ color: 'var(--text-muted)' }}>
                Shortcuts
              </div>
              <div className="flex flex-wrap gap-1" role="group" aria-label="Playground shortcuts">
                <button
                  type="button"
                  onClick={() => beginJump()}
                  className="rounded border px-3 py-1 text-[11px]"
                  style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text)' }}
                >
                  Jump (Space)
                </button>
                <button
                  type="button"
                  aria-pressed={carryOn}
                  onClick={toggleCarry}
                  className="rounded border px-3 py-1 text-[11px]"
                  style={
                    carryOn
                      ? { borderColor: 'var(--text)', background: 'var(--text)', color: 'var(--bg)' }
                      : { borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text)' }
                  }
                >
                  Carry (C)
                </button>
                <button
                  type="button"
                  aria-pressed={!!sitting}
                  onClick={toggleSitting}
                  className="rounded border px-3 py-1 text-[11px]"
                  style={
                    sitting
                      ? { borderColor: 'var(--text)', background: 'var(--text)', color: 'var(--bg)' }
                      : { borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text)' }
                  }
                >
                  Sit (Insert)
                </button>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <div className="grid grid-cols-3 gap-1 w-[132px] select-none shrink-0">
                <span />
                <PadBtn
                  label="Up"
                  icon={ArrowUp}
                  onDown={() => keysRef.current.add('ArrowUp')}
                  onUp={() => keysRef.current.delete('ArrowUp')}
                />
                <span />
                <PadBtn
                  label="Left"
                  icon={ArrowLeft}
                  onDown={() => keysRef.current.add('ArrowLeft')}
                  onUp={() => keysRef.current.delete('ArrowLeft')}
                />
                <PadBtn
                  label="Down"
                  icon={ArrowDown}
                  onDown={() => keysRef.current.add('ArrowDown')}
                  onUp={() => keysRef.current.delete('ArrowDown')}
                />
                <PadBtn
                  label="Right"
                  icon={ArrowRight}
                  onDown={() => keysRef.current.add('ArrowRight')}
                  onUp={() => keysRef.current.delete('ArrowRight')}
                />
              </div>
              <p className="m-0 text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                <strong>WASD / Arrow keys</strong> (or the D-pad) walk, hold <strong>Shift</strong> to rush, press{' '}
                <strong>Space</strong> to jump, <strong>Insert</strong> to sit (the keys then only turn the pose) and{' '}
                <strong>C</strong> to toggle carry. The keys work anywhere on this page, and never while you are typing
                in a field.
              </p>
            </div>

            <div
              className="max-h-[188px] overflow-y-auto rounded-lg border p-2"
              style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
            >
              {ANIM_GROUPS.map((group) => (
                <div key={group.title} className="mb-2 last:mb-0">
                  <div
                    className="text-[10px] font-bold uppercase tracking-wide mb-1"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {group.title}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {group.items.map((nameStr) => (
                      <button
                        key={nameStr}
                        type="button"
                        onClick={() => setAnim(nameStr)}
                        className="text-[11px] px-2 py-[3px] rounded border cursor-pointer"
                        style={
                          currentAnim === nameStr
                            ? { borderColor: 'var(--text)', background: 'var(--text)', color: 'var(--bg)', fontWeight: 600 }
                            : { borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text)' }
                        }
                      >
                        {nameStr}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right: Parts & Colors Studio */}
        <div className="lg:col-span-7 p-5 rounded-2xl border space-y-4 text-xs" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
          <div className="flex items-center justify-between gap-2">
            <input
              className="flex-1 h-8 px-3 rounded-lg border outline-none text-xs font-medium"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Avatar Name…"
            />
            <button
              className="px-3.5 h-8 rounded-full font-medium flex items-center gap-1.5"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
              onClick={handleSave}
            >
              <Save size={12} /> {selectedId && !editingBuiltin ? 'Save Changes' : 'Save Avatar'}
            </button>
          </div>

          {status && (
            <div className="px-3 py-1.5 rounded-lg border text-[11px]" style={{ borderColor: 'var(--border)', color: 'var(--success)' }}>
              {status}
            </div>
          )}
          {saveError && (
            <p role="alert" className="m-0 px-3 py-1.5 rounded-lg border text-[11px]" style={{ borderColor: 'var(--border)', color: 'var(--error)' }}>
              {saveError}
            </p>
          )}

          {/* Body Family */}
          <div className="space-y-1.5">
            <div className="font-medium" style={{ color: 'var(--text-muted)' }}>Body Family</div>
            <div className="grid grid-cols-3 p-0.5 rounded-full border" style={{ background: 'var(--bg)', borderColor: 'var(--border)' }}>
              {(['male', 'female', 'robot'] as const).map((fam) => (
                <button
                  key={fam}
                  className="py-1.5 rounded-full capitalize font-medium"
                  style={(palette.bodyFamily ?? palette.gender) === fam ? { background: 'var(--bg-elevated)' } : undefined}
                  onClick={() => switchFamily(fam)}
                >
                  {fam}
                </button>
              ))}
            </div>
          </div>

          {!isRobot && (
            <div className="space-y-2">
              <div className="font-medium" style={{ color: 'var(--text-muted)' }}>Character Style</div>
              <div className="grid grid-cols-2 gap-3">
                <SelectField label="Hair Style" value={palette.hairStyle} options={HAIR_STYLES} onChange={(v) => setPart('hairStyle', v as AvatarPalette['hairStyle'])} />
                <SelectField label="Top / Jacket" value={palette.outfitTop} options={TOPS} onChange={(v) => setPart('outfitTop', v as AvatarPalette['outfitTop'])} />
                <SelectField label="Pants / Bottom" value={palette.pants} options={BOTTOMS} onChange={(v) => setPart('pants', v as AvatarPalette['pants'])} />
                <SelectField label="Footwear" value={palette.boots} options={BOOTS} onChange={(v) => setPart('boots', v as AvatarPalette['boots'])} />
                <SelectField label="Belt" value={palette.belt} options={BELT} onChange={(v) => setPart('belt', v as AvatarPalette['belt'])} />
                <SelectField label="Hair Accessory" value={palette.hairAccessory} options={HAIR_ACC} onChange={(v) => setPart('hairAccessory', v as AvatarPalette['hairAccessory'])} />
                <SelectField label="Face Accessory" value={palette.faceAccessory} options={FACE_ACC} onChange={(v) => setPart('faceAccessory', v as AvatarPalette['faceAccessory'])} />
                <SelectField label="Headwear" value={palette.headwear || 'none'} options={HEADWEAR} onChange={(v) => setPart('headwear', v as AvatarPalette['headwear'])} />
                <SelectField label="Facial Hair" value={palette.facialHair || 'none'} options={FACIAL_HAIR} onChange={(v) => setPart('facialHair', v as AvatarPalette['facialHair'])} />
                <SelectField label="Gloves" value={palette.gloves || 'none'} options={GLOVES} onChange={(v) => setPart('gloves', v as AvatarPalette['gloves'])} />
                <SelectField label="Scarf" value={palette.scarf || 'none'} options={SCARF} onChange={(v) => setPart('scarf', v as AvatarPalette['scarf'])} />
                <SelectField label="Badge" value={palette.badge || 'none'} options={BADGE} onChange={(v) => setPart('badge', v as AvatarPalette['badge'])} />
              </div>
            </div>
          )}

          {/* Colors: only the swatches that paint the current build (web
              `colorGroups`) plus "Auto shading" which re-derives the shades. */}
          <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--border-muted)' }}>
            <div className="flex items-center justify-between gap-3">
              <div className="font-medium" style={{ color: 'var(--text-muted)' }}>Colors</div>
              <button
                type="button"
                onClick={autoDeriveShading}
                title={isRobot ? 'Derive robot shell shading and outline from the selected shell color' : 'Recompute renderer-supported shading from the current body and outfit colors'}
                className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
              >
                <Wand2 size={12} /> Auto shading
              </button>
            </div>
            {isRobot && (
              <p className="m-0 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Robot customization is limited to shell, controls, eyes and edge colors for now.
              </p>
            )}
            {colorGroups.map((group) => (
              <div key={group.title}>
                <div className="text-[10px] font-bold uppercase tracking-wide mb-1.5" style={{ color: 'var(--text-muted)' }}>
                  {group.title}
                </div>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {group.items.map(([key, label]) => (
                    <ColorPick
                      key={key}
                      label={label}
                      value={colorValue(palette, key)}
                      onChange={(c) => setPart(key, c as AvatarPalette[typeof key])}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {confirmDeleteAvatar && (
        <ConfirmDialog
          variant="danger"
          title="Delete avatar?"
          message={
            <>
              Are you sure you want to delete <span className="font-semibold text-[var(--text)]">{confirmDeleteAvatar.name}</span>?
            </>
          }
          confirmText="Delete"
          onNo={() => setConfirmDeleteAvatar(null)}
          onYes={() => handleDelete(confirmDeleteAvatar.id)}
        />
      )}
    </div>
  );
}

function SelectField({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Opt<string>[];
  onChange: (v: string) => void;
}) {
  return (
    <div className="space-y-1">
      <div style={{ color: 'var(--text-muted)' }}>{label}</div>
      <Combobox
        className="w-full"
        size="sm"
        value={value}
        options={options}
        onChange={onChange}
      />
    </div>
  );
}

function ColorPick({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex items-center gap-2 p-1.5 rounded-lg border cursor-pointer" style={{ background: 'var(--bg)', borderColor: 'var(--border)' }}>
      <input type="color" className="h-7 w-8 shrink-0 rounded border-0 bg-transparent p-0 cursor-pointer" value={value.startsWith('#') ? value : '#888888'} onChange={(e) => onChange(e.target.value)} />
      <span className="min-w-0 flex-1">
        <span className="block text-[11px] font-semibold truncate" style={{ color: 'var(--text)' }}>
          {label}
        </span>
        <span className="block text-[10px] font-mono uppercase truncate" style={{ color: 'var(--text-muted)' }}>
          {value}
        </span>
      </span>
    </label>
  );
}

/**
 * One D-pad key: pointer-captured so a press that slides off still releases
 * (web `PadBtn` parity). Writes into the same key set the keyboard uses.
 */
function PadBtn({
  label,
  icon: Icon,
  onDown,
  onUp,
}: {
  label: string;
  icon: typeof ArrowUp;
  onDown: () => void;
  onUp: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      className="h-10 rounded-lg border text-base cursor-pointer touch-none active:opacity-70"
      style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text)' }}
      onPointerDown={(e) => {
        e.preventDefault();
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
        onDown();
      }}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onPointerLeave={onUp}
      onContextMenu={(e) => e.preventDefault()}
    >
      <Icon size={16} className="mx-auto" />
    </button>
  );
}
