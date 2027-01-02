import { useMediaQuery } from '../lib/use-viewport';
import { RailFade, useDragScrollX } from './use-drag-scroll-x';
import { useCommittedRef } from '../lib/use-committed-ref';
import { sortedCopy } from '../lib/array-order';
import {DisplayCache} from '../lib/performance-mode';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Box,
  ChevronRight,
  Disc3,
  Film,
  FolderOpen,
  FolderPlus,
  Gamepad2,
  History,
  MonitorPlay,
  Pause,
  Play,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Trash2,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { isTauriDesktop } from '../lib/tauri';
import { getApiBase, vcoreApi } from '../lib/api';
import { Combobox } from '../components/ui/Combobox';
import {
  arcade,
  clearUserRecent,
  decode,
  fetchArcadeMediaDataUrl,
  fetchArcadeVideoBlobUrl,
  toggleFavorite,
  type GameFile,
  type RoomAddress,
} from './arcade-api';
import './arcade-library.css';

type SystemRow = {
  spec: {
    key: string;
    label: string;
    bios: string[];
    optional: boolean;
    core: string;
    extensions: string[];
    ports: number;
  };
  count: number;
  missing: boolean;
  found: string[];
};
type Entry = {
  id: string;
  title: string;
  system: string;
  file?: string;
  romName?: string;
  format: string;
  genre?: string | null;
  players?: number | string | null;
  playersMin?: number | null;
  playersRaw?: string | null;
  year?: number | null;
  desc?: string | null;
  developer?: string | null;
  publisher?: string | null;
  rating?: number | null;
  region?: string | null;
  cheevosId?: number | null;
  size: number;
  art: boolean;
  hasImage?: boolean;
  hasThumb?: boolean;
  hasMarquee?: boolean;
  hasVideo?: boolean;
  hasManual?: boolean;
  reason: string;
};
type RecentEntry = { id: string; system: string; title: string; played: number };
type SavedIndicators = { keys: string[]; romNames: string[]; titles: string[] };
type Roots = { roms: string; bios: string };
type Catalog = {
  version: string;
  editor: boolean;
  systems: SystemRow[];
  games: Entry[];
  recent?: RecentEntry[];
  favorites?: string[];
  savedGames?: SavedIndicators;
  roots?: Roots;
  warnings?: string[];
  scannedAt?: number;
  cached?: boolean;
  scope: 'local' | 'host';
  unchanged?: boolean;
};
type ScanProgress = {
  running: boolean;
  phase: string;
  currentSystem: string;
  currentKey: string;
  systemsDone: number;
  systemsTotal: number;
  gamesFound: number;
  percent: number;
  error?: string | null;
  version: string;
};

const catalogCache = new Map<string, Catalog>();
const PAGE_SIZE = 60;

function fmtScanTime(ts?: number): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}
type Props = {
  addr: RoomAddress;
  address: string;
  start: (game: GameFile) => Promise<void>;
  request: (id: string) => void;
  requested?: string;
  locked: boolean;
  busy: boolean;
  children: ReactNode;
};

const PLAYER_CHIPS: { value: string; label: string; title: string }[] = [
  { value: 'all', label: 'ALL', title: 'Any number of players' },
  { value: '1', label: '1P', title: 'Single player only' },
  { value: '2', label: '2P', title: 'Supports two players' },
  { value: '3', label: '3P', title: 'Supports three players' },
  { value: '4plus', label: '4P+', title: 'Four players or more' },
  { value: 'unknown', label: '?', title: 'Player count was never scraped' },
];

const SORT_OPTIONS = [
  { value: 'title', label: 'Title A-Z' },
  { value: 'year_desc', label: 'Newest first' },
  { value: 'rating_desc', label: 'Highest rated' },
  { value: 'size_desc', label: 'Largest size' },
];

const SYSTEM_TINT: Record<string, string> = {
  nes: '#e0695f',
  snes: '#a78fc9',
  n64: '#5aa877',
  megadrive: '#4f8fd0',
  mastersystem: '#c0665f',
  gamegear: '#8a9b4a',
  gb: '#93a06a',
  gbc: '#b072a8',
  gba: '#7a6fc0',
  nds: '#93a0ae',
  psx: '#9aa6bd',
  saturn: '#6f7f9a',
  segacd: '#4f8fd0',
  sega32x: '#c08a4a',
  dreamcast: '#e0844a',
  pcengine: '#c98a4b',
  pcenginecd: '#b07a5a',
  neogeo: '#d9a441',
  fbneo: '#d1a24a',
  mame: '#c07a4a',
  atari2600: '#c96f4a',
  atari5200: '#b8764a',
  atari7800: '#a87d52',
  atarijaguar: '#d9534f',
  atarilynx: '#7a9ab8',
  virtualboy: '#d44c4c',
  ngp: '#6c9ab8',
  wonderswan: '#7a9a8a',
  colecovision: '#b8944a',
  sg1000: '#5a8fb8',
  pcfx: '#9a7cb8',
  '3do': '#c9944a',
  amiga: '#5a7fb8',
  c64: '#6f7ea8',
};

const CONSOLE_ART = new Set([
  '3do', 'amiga', 'atari2600', 'atari5200', 'atari7800', 'atarijaguar', 'atarilynx',
  'c128', 'c64', 'colecovision', 'dreamcast', 'fbneo', 'gamegear', 'gb', 'gba', 'gbc',
  'mame', 'mastersystem', 'megadrive', 'n64', 'nds', 'neogeo', 'nes', 'ngp',
  'pcengine', 'pcenginecd', 'pcfx', 'pet', 'plus4', 'psx', 'saturn', 'sega32x',
  'segacd', 'sg1000', 'snes', 'vic20', 'virtualboy', 'wonderswan',
]);

function tintOf(key: string): string {
  const known = SYSTEM_TINT[key];
  if (known) return known;
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) % 360;
  return `hsl(${hash} 28% 62%)`;
}
const tintMix = (tint: string, percent: number) => `color-mix(in srgb, ${tint} ${percent}%, transparent)`;

function systemIcon(key: string, size = 18): ReactNode {
  if (['psx', 'saturn', 'segacd', 'dreamcast', 'pcenginecd', '3do', 'pcfx'].includes(key))
    return <Disc3 size={size} />;
  if (['gb', 'gbc', 'gba', 'nds', 'gamegear', 'ngp', 'wonderswan', 'atarilynx'].includes(key))
    return <MonitorPlay size={size} />;
  if (['fbneo', 'mame', 'neogeo'].includes(key)) return <Box size={size} />;
  return <Gamepad2 size={size} />;
}

function ConsoleArt({ systemKey }: { systemKey: string }) {
  const [failed, setFailed] = useState(false);
  if (!CONSOLE_ART.has(systemKey) || failed) return systemIcon(systemKey, 22);
  return (
    <img
      src={`/sprites/consoles/${systemKey}.png`}
      alt=""
      aria-hidden="true"
      loading="lazy"
      draggable={false}
      onError={() => setFailed(true)}
      className="al-console-img"
    />
  );
}

const formatSize = (n: number) =>
  n < 1048576 ? Math.ceil(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB';

function fold(value: string): string {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

function maxPlayersOf(entry: Entry): number | null {
  if (typeof entry.players === 'number' && entry.players > 0) return entry.players;
  if (typeof entry.players === 'string') {
    const nums = entry.players.match(/\d+/g)?.map(Number).filter((n) => n > 0) ?? [];
    if (nums.length) return Math.max(...nums);
  }
  return null;
}

function playerBucketOf(entry: Entry): string {
  const p = maxPlayersOf(entry);
  if (p === null) return 'unknown';
  return p >= 4 ? '4plus' : String(p);
}

function playersLabel(entry: Entry): string | null {
  const max = maxPlayersOf(entry);
  if (max === null) return null;
  const min = typeof entry.playersMin === 'number' && entry.playersMin > 0 ? entry.playersMin : max;
  return min < max ? `${min}-${max}` : String(max);
}

function playersText(entry: Entry): string | null {
  const range = playersLabel(entry);
  if (!range) return null;
  const max = maxPlayersOf(entry);
  return `${range} ${max === 1 ? 'player' : 'players'}`;
}

function splitGenres(raw?: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(/[/,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function decadeOf(year?: number | null): string | null {
  if (!year || year < 1950) return null;
  return `${Math.floor(year / 10) * 10}s`;
}

function biosLabel(row: SystemRow) {
  if (row.missing) return 'BIOS missing';
  if (!row.spec.bios.length) return 'No BIOS needed';
  return row.found.length ? 'BIOS ready' : 'BIOS optional';
}

function stopMedia(element: HTMLVideoElement) {
  try {
    element.pause();
    if (!element.isConnected) {
      element.removeAttribute('src');
      element.load();
    }
  } catch {
    /* disposed */
  }
}

function isAutoplayRefusal(error: unknown): boolean {
  return typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'NotAllowedError';
}

function hasEntrySave(entry: Entry, saved: SavedIndicators | undefined): boolean {
  if (!saved) return false;
  if (saved.keys.includes(entry.id)) return true;
  const romLow = (entry.romName || entry.file?.split('/').pop() || '').toLowerCase();
  const stemLow = romLow.replace(/\.[^.]+$/, '');
  if (romLow && saved.romNames.includes(romLow)) return true;
  if (stemLow && saved.romNames.includes(stemLow)) return true;
  if (entry.title && saved.titles.includes(entry.title.toLowerCase())) return true;
  return false;
}

const thumbCache = new DisplayCache<string>(240, 12*1024*1024, image=>image.length*2);

function GameThumb({
  entry,
  directUrl,
  addr,
  version,
  useRpc,
  tint,
}: {
  entry: Entry;
  directUrl: string | null;
  addr: RoomAddress;
  version: string;
  useRpc: boolean;
  tint: string;
}) {
  const hasArt = Boolean(entry.hasThumb || entry.hasImage || entry.art);
  const cacheKey = `${version}:${entry.id}:thumb`;
  const [src, setSrc] = useState<string>(() => (useRpc ? thumbCache.get(cacheKey) ?? '' : directUrl ?? ''));
  const [failed, setFailed] = useState(false);

  const thumbResetKey = `${cacheKey}|${hasArt ? 1 : 0}|${useRpc ? 1 : 0}|${directUrl ?? ''}`;
  const [prevThumbResetKey, setPrevThumbResetKey] = useState(thumbResetKey);
  if (prevThumbResetKey !== thumbResetKey) {
    setPrevThumbResetKey(thumbResetKey);
    setFailed(false);
    if (!hasArt) setSrc('');
    else if (!useRpc && directUrl) setSrc(directUrl);
    else {
      const cached = thumbCache.get(cacheKey);
      if (cached) setSrc(cached);
    }
  }

  useEffect(() => {
    if (!hasArt) return;
    if (!useRpc && directUrl) return;
    if (thumbCache.get(cacheKey)) return;
    let live = true;
    void fetchArcadeMediaDataUrl(addr, entry.id, version, 'thumb')
      .then((res) => {
        if (live && res?.image) {
          thumbCache.set(cacheKey, res.image);
          setSrc(res.image);
        }
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [hasArt, useRpc, directUrl, cacheKey, addr, entry.id, version]);

  if (!src || failed) {
    return (
      <span className="al-thumb-empty">
        <span className="al-thumb-dot" style={{ background: tint }} />
      </span>
    );
  }
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => {
        if (!useRpc && hasArt) {
          void fetchArcadeMediaDataUrl(addr, entry.id, version, 'thumb')
            .then((res) => {
              if (res?.image) {
                thumbCache.set(cacheKey, res.image);
                setSrc(res.image);
              } else setFailed(true);
            })
            .catch(() => setFailed(true));
        } else {
          setFailed(true);
        }
      }}
      className="al-thumb"
    />
  );
}

const LibraryRow = memo(function LibraryRow({
  entry,
  tint,
  thumbUrl,
  addr,
  version,
  useRpc,
  active,
  fav,
  saved,
  warn,
  onPick,
}: {
  entry: Entry;
  tint: string;
  thumbUrl: string | null;
  addr: RoomAddress;
  version: string;
  useRpc: boolean;
  active: boolean;
  fav: boolean;
  saved: boolean;
  warn: boolean;
  onPick: (id: string) => void;
}) {
  const range = playersLabel(entry);
  const sub =
    [entry.year, entry.genre, range ? `${range}P` : null].filter(Boolean).join(' · ') ||
    `${entry.system.toUpperCase()} · ${formatSize(entry.size)}`;
  return (
    <button
      type="button"
      className="al-row"
      aria-pressed={active}
      style={active ? { boxShadow: `inset 2px 0 ${tint}` } : undefined}
      onClick={() => onPick(entry.id)}
    >
      <GameThumb entry={entry} directUrl={thumbUrl} addr={addr} version={version} useRpc={useRpc} tint={tint} />
      <span className="al-row-text">
        <strong>{entry.title}</strong>
        <small>{sub}</small>
      </span>
      {saved && <Save size={11} className="al-row-saved" aria-label="Has saved progress" />}
      {fav && <Star size={11} className="al-row-fav" fill="currentColor" aria-label="Favorite" />}
      {entry.hasVideo && (
        <span className="al-vid-badge" style={{ borderColor: tintMix(tint, 40), color: tint }}>
          VID
        </span>
      )}
      {warn ? <AlertTriangle size={12} className="al-row-warn" /> : <ChevronRight size={12} className="al-row-chev" />}
    </button>
  );
});

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

export function ArcadeLibrary({ addr, address, start, request, requested, busy, locked, children }: Props) {
  const cacheKey = `${addr.via}:${addr.room}`;
  const [catalog, show] = useState<Catalog | undefined>(() => catalogCache.get(cacheKey));
  const [token, setToken] = useState('');
  const [paths, edit] = useState<Roots>(() => catalogCache.get(cacheKey)?.roots ?? { roms: '', bios: '' });
  const [page, tab] = useState<'games' | 'folders' | 'quick'>('games');
  const [query, search] = useState('');
  const [system, filter] = useState('');
  const [genre, setGenre] = useState('');
  const [region, setRegion] = useState('');
  const [decade, setDecade] = useState('');
  const [players, setPlayers] = useState('all');
  const [sortBy, setSortBy] = useState('title');
  const [onlyVideo, setOnlyVideo] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [chosen, pick] = useState(requested || '');
  const [hint, explain] = useState('nes');
  const [progress, work] = useState('');
  const [scanProg, setScanProg] = useState<ScanProgress | null>(null);
  const [error, fail] = useState('');
  const [message, note] = useState('');
  const [limit, more] = useState(PAGE_SIZE);
  const [clearArm, setClearArm] = useState(false);

  const [heroSrc, setHeroSrc] = useState('');
  const [marqueeSrc, setMarqueeSrc] = useState('');
  const [videoSrc, setVideoSrc] = useState('');
  const [videoFailed, setVideoFailed] = useState(false);
  const [videoPlaying, setVideoPlaying] = useState(false);
  const [previewSound, setPreviewSound] = useState(true);
  const reduceMotion = useMediaQuery('(prefers-reduced-motion: reduce)');

  const alive = useRef(true);
  const latest = useRef(0);
  const version = useRef(catalogCache.get(cacheKey)?.version ?? '');
  const scanTimerRef = useRef<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const listEnd = useRef<HTMLDivElement>(null);
  const deckScroll = useDragScrollX();
  const playerScroll = useDragScrollX();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoSrcRef = useRef<string | null>(null);
  const reduceMotionRef = useRef(false);
  const previewSoundRef = useRef(true);
  const soundChoiceRef = useRef(false);
  const pausedByUserRef = useRef(false);
  const previewRetryRef = useRef<number | null>(null);
  const blobUrlRef = useRef<string | null>(null);

  const editor = !!catalog?.editor;
  const scanning = Boolean(scanProg?.running);
  const pending = busy || !!progress || scanning;
  const useRpc = !editor || !token;

  useEffect(() => {
    if (!address) return;
    let live = true;
    void vcoreApi
      .getPreviewToken(address)
      .then((res) => {
        if (live && res?.token) setToken(res.token);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [address, catalog?.version]);

  function stopScanPoll() {
    if (scanTimerRef.current !== null) {
      window.clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
  }

  function pollScanStatus(announceDone = true) {
    stopScanPoll();
    const tick = async () => {
      if (!alive.current) return;
      try {
        const st = await arcade<ScanProgress>(addr, 'scanStatus');
        if (!alive.current) return;
        setScanProg(st);
        if (st.running) {
          scanTimerRef.current = window.setTimeout(() => { void tick(); }, 250);
          return;
        }
        if (st.phase === 'error') {
          fail(st.error || 'Library scan failed.');
          setScanProg(null);
          return;
        }
        if (st.phase === 'done') {
          await load('list', false, true, true);
          if (alive.current && announceDone) {
            note(`Indexed ${st.gamesFound.toLocaleString()} games.`);
          }
          window.setTimeout(() => {
            if (alive.current) setScanProg((cur) => (cur?.running ? cur : null));
          }, 1200);
        } else {
          setScanProg(null);
        }
      } catch (e) {
        if (alive.current) {
          fail(String(e));
          setScanProg(null);
        }
      }
    };
    void tick();
  }

  async function startRescan() {
    if (pending) return;
    note('');
    fail('');
    try {
      const res = await arcade<{ started: boolean; progress: ScanProgress }>(addr, 'scanStart');
      if (!alive.current) return;
      if (res?.progress) setScanProg(res.progress);
      pollScanStatus(true);
    } catch (e) {
      if (alive.current) fail(String(e));
    }
  }

  async function load(op = 'list', create = false, background = false, forceFull = false) {
    const seq = ++latest.current;
    if (!background) {
      work(op === 'configure' ? 'Saving folders & scanning…' : 'Loading cached library…');
      note('');
      fail('');
    }
    try {
      const data = await arcade<Catalog>(
        addr,
        op,
        op === 'configure'
          ? { ...paths, create }
          : background && !forceFull && version.current
            ? { since: version.current }
            : {},
      );
      if (!alive.current || seq !== latest.current) return;
      if (data.unchanged) return;
      const versionChanged = version.current !== data.version;
      version.current = data.version;
      if (versionChanged) thumbCache.clear();
      catalogCache.set(cacheKey, data);
      show(data);
      if (data.roots) edit(data.roots);
      fail('');
      if (op === 'configure' || op === 'scan') {
        note((create ? 'Folders ready. ' : '') + data.games.length.toLocaleString() + ' games indexed.');
        if (data.games.length) {
          tab('games');
          filter('');
          setGenre('');
          setRegion('');
          setDecade('');
          setPlayers('all');
          search('');
        }
      }
    } catch (e) {
      if (alive.current && seq === latest.current) fail(String(e));
    } finally {
      if (!background && alive.current) work('');
    }
  }
  const loadRef = useCommittedRef(load);
  const pollScanStatusRef = useCommittedRef(pollScanStatus);
  const addrRef = useCommittedRef(addr);
  const [prevCacheKey, setPrevCacheKey] = useState('');
  if (prevCacheKey !== cacheKey) {
    setPrevCacheKey(cacheKey);
    const warm = catalogCache.get(cacheKey);
    if (warm) {
      show(warm);
      if (warm.roots) edit(warm.roots);
    }
  }
  useEffect(() => {
    const aliveRef = alive;
    const latestRef = latest;
    const retryRef = previewRetryRef;
    const blobRef = blobUrlRef;
    aliveRef.current = true;
    const warm = catalogCache.get(cacheKey);
    if (warm) {
      version.current = warm.version;
    }
    const initTimer = window.setTimeout(() => {
      void loadRef.current('list', false, Boolean(warm), !warm);
    }, 0);
    // Resume progress bar if a background rescan is already running on the server.
    void arcade<ScanProgress>(addrRef.current, 'scanStatus')
      .then((st) => {
        if (aliveRef.current && st?.running) {
          setScanProg(st);
          pollScanStatusRef.current(true);
        }
      })
      .catch(() => {});
    return () => {
      window.clearTimeout(initTimer);
      aliveRef.current = false;
      latestRef.current++;
      stopScanPoll();
      if (retryRef.current !== null) window.clearTimeout(retryRef.current);
      if (blobRef.current) {
        URL.revokeObjectURL(blobRef.current);
        blobRef.current = null;
      }
    };
  }, [addr.room, addr.via, cacheKey, addrRef, loadRef, pollScanStatusRef]);
  const hasCatalog = Boolean(catalog);
  useEffect(() => {
    if (!hasCatalog || editor || pending) return;
    const timer = setInterval(() => {
      if (!document.hidden) void loadRef.current('list', false, true);
    }, 4500);
    return () => clearInterval(timer);
  }, [hasCatalog, editor, pending, loadRef]);
  const filterResetKey = `${query}|${system}|${genre}|${region}|${decade}|${players}|${sortBy}|${onlyVideo ? 1 : 0}|${page}`;
  const [prevFilterResetKey, setPrevFilterResetKey] = useState(filterResetKey);
  if (prevFilterResetKey !== filterResetKey) {
    setPrevFilterResetKey(filterResetKey);
    more(PAGE_SIZE);
  }
  useEffect(() => {
    list.current?.scrollTo(0, 0);
  }, [query, system, genre, region, decade, players, sortBy, onlyVideo, page]);

  const directMediaUrl = useCallback(
    (entry: Entry, kind: 'image' | 'thumb' | 'marquee' | 'video' | 'manual'): string | null => {
      if (!token || !catalog?.version || !editor) return null;
      const has =
        kind === 'image'
          ? entry.hasImage ?? entry.art
          : kind === 'thumb'
            ? entry.hasThumb ?? entry.art
            : kind === 'marquee'
              ? entry.hasMarquee
              : kind === 'video'
                ? entry.hasVideo
                : entry.hasManual;
      if (!has) return null;
      return `${getApiBase()}/api/channels/media/${encodeURIComponent(token)}/arcade/${encodeURIComponent(entry.id)}?kind=${kind}&v=${encodeURIComponent(catalog.version)}`;
    },
    [token, catalog?.version, editor],
  );

  const systems = useMemo(() => new Map(catalog?.systems.map((v) => [v.spec.key, v])), [catalog]);
  const populated = useMemo(() => catalog?.systems.filter((r) => r.count > 0) || [], [catalog]);
  const favoriteSet = useMemo(() => new Set(catalog?.favorites ?? []), [catalog?.favorites]);

  const recentGames = useMemo(() => {
    if (!catalog?.recent?.length) return [];
    const byId = new Map(catalog.games.map((g) => [g.id, g]));
    return catalog.recent.map((r) => byId.get(r.id)).filter((g): g is Entry => Boolean(g));
  }, [catalog]);

  const favoriteGames = useMemo(() => {
    if (!catalog?.favorites?.length) return [];
    const byId = new Map(catalog.games.map((g) => [g.id, g]));
    return catalog.favorites.map((id) => byId.get(id)).filter((g): g is Entry => Boolean(g));
  }, [catalog]);

  const baseGames = useMemo(() => {
    if (!catalog) return [];
    if (system === 'recent') return recentGames;
    if (system === 'favorites') return favoriteGames;
    if (system) return catalog.games.filter((g) => g.system === system);
    return catalog.games;
  }, [catalog, system, recentGames, favoriteGames]);

  const genreOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const g of baseGames) {
      for (const item of splitGenres(g.genre)) counts.set(item, (counts.get(item) ?? 0) + 1);
    }
    const sorted = sortedCopy(counts.entries(), (a, b) => a[0].localeCompare(b[0]));
    return [
      { value: '', label: 'All genres', sublabel: `${baseGames.length}` },
      ...sorted.map(([g, n]) => ({ value: g, label: g, sublabel: `${n}` })),
    ];
  }, [baseGames]);

  const regionOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const g of baseGames) {
      if (g.region) {
        const k = g.region.toLowerCase();
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }
    }
    const sorted = sortedCopy(counts.entries(), (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return [
      { value: '', label: 'All regions', sublabel: `${baseGames.length}` },
      ...sorted.map(([r, n]) => ({ value: r, label: r.toUpperCase(), sublabel: `${n}` })),
    ];
  }, [baseGames]);

  const decadeOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const g of baseGames) {
      const d = decadeOf(g.year);
      if (d) counts.set(d, (counts.get(d) ?? 0) + 1);
    }
    const sorted = sortedCopy(counts.entries(), (a, b) => a[0].localeCompare(b[0]));
    return [
      { value: '', label: 'All years', sublabel: `${baseGames.length}` },
      ...sorted.map(([d, n]) => ({ value: d, label: d, sublabel: `${n}` })),
    ];
  }, [baseGames]);

  const queryMatched = useMemo(() => {
    const q = fold(query.trim());
    return baseGames.filter((g) => {
      if (genre && !splitGenres(g.genre).includes(genre)) return false;
      if (region && (g.region || '').toLowerCase() !== region) return false;
      if (decade && decadeOf(g.year) !== decade) return false;
      if (onlyVideo && !g.hasVideo) return false;
      if (!q) return true;
      const hay = fold(
        [g.title, g.genre, g.year, g.developer, g.publisher, g.region, g.system, systems.get(g.system)?.spec.label]
          .filter(Boolean)
          .join(' '),
      );
      return hay.includes(q);
    });
  }, [baseGames, genre, region, decade, onlyVideo, query, systems]);

  const playerFacets = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const g of queryMatched) {
      const b = playerBucketOf(g);
      counts[b] = (counts[b] ?? 0) + 1;
    }
    return counts;
  }, [queryMatched]);

  const visible = useMemo(() => {
    const filtered =
      players === 'all' ? queryMatched : queryMatched.filter((g) => playerBucketOf(g) === players);
    if ((system === 'recent' || system === 'favorites') && sortBy === 'title') return filtered;
    const copy = [...filtered];
    if (sortBy === 'year_desc') {
      copy.sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || a.title.localeCompare(b.title));
    } else if (sortBy === 'rating_desc') {
      copy.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || a.title.localeCompare(b.title));
    } else if (sortBy === 'size_desc') {
      copy.sort((a, b) => b.size - a.size || a.title.localeCompare(b.title));
    } else {
      copy.sort((a, b) => a.title.localeCompare(b.title));
    }
    return copy;
  }, [queryMatched, players, system, sortBy]);

  // Infinite scroll: the catalog is already fully client-side, so this only
  // grows the rendered window (60 -> +60) as the list end approaches. The
  // sentinel sits at the bottom of the scroll box; rootMargin starts the
  // next batch ~1.5 viewports early so growth never catches the eye.
  // Appending rows below the viewport can't shift scrollTop, so there's no
  // jump. The observer is re-created whenever more games become available
  // (filter/catalog change), and torn down once everything is rendered.
  const hasMore = limit < visible.length;
  useEffect(() => {
    const end = listEnd.current;
    if (!end || !hasMore) return;
    const root = list.current;
    const loadNext = () => more((n) => n + PAGE_SIZE);
    if (!root || typeof IntersectionObserver !== 'function') {
      end.addEventListener('click', loadNext);
      return () => end.removeEventListener('click', loadNext);
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadNext();
      },
      { root, rootMargin: '0px 0px 150% 0px', threshold: 0 },
    );
    io.observe(end);
    return () => io.disconnect();
  }, [hasMore, visible.length]);

  const selected = visible.find((g) => g.id === chosen) ?? visible[0];
  const row = selected && systems.get(selected.system);
  const selectedHasSave = selected ? hasEntrySave(selected, catalog?.savedGames) : false;
  const selectedIsFav = selected ? favoriteSet.has(selected.id) : false;
  const activeFilterCount =
    Number(Boolean(genre)) +
    Number(Boolean(region)) +
    Number(Boolean(decade)) +
    Number(onlyVideo) +
    Number(sortBy !== 'title');

  const shelf = useMemo(() => {
    if (!selected || !catalog) return [];
    const siblings = catalog.games.filter((g) => g.system === selected.system && g.id !== selected.id);
    const withArt = siblings.filter((g) => g.hasThumb || g.hasImage || g.art);
    return (withArt.length >= 6 ? withArt : siblings).slice(0, 6);
  }, [selected, catalog]);

  const mediaResetKey = `${selected?.id ?? ''}|${catalog?.version ?? ''}|${editor ? 1 : 0}|${token ?? ''}`;
  const [prevMediaResetKey, setPrevMediaResetKey] = useState(mediaResetKey);
  if (prevMediaResetKey !== mediaResetKey) {
    setPrevMediaResetKey(mediaResetKey);
    setVideoFailed(false);
    setVideoPlaying(false);
    if (!selected || !catalog?.version) {
      setHeroSrc('');
      setMarqueeSrc('');
      setVideoSrc('');
    } else {
      const hasImg = Boolean(selected.hasImage || selected.hasThumb || selected.art);
      setHeroSrc(!hasImg ? '' : editor && token ? (directMediaUrl(selected, 'image') || '') : '');
      setMarqueeSrc(!selected.hasMarquee ? '' : editor && token ? (directMediaUrl(selected, 'marquee') || '') : '');
      setVideoSrc(!selected.hasVideo ? '' : editor && token ? (directMediaUrl(selected, 'video') || '') : '');
    }
  }

  useEffect(() => {
    pausedByUserRef.current = false;
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
    if (!selected || !catalog?.version) return;
    let live = true;
    const cancel = { aborted: false };
    const v = catalog.version;

    const hasImg = Boolean(selected.hasImage || selected.hasThumb || selected.art);
    if (hasImg && !(editor && token)) {
      void fetchArcadeMediaDataUrl(addr, selected.id, v, 'image')
        .then((res) => { if (live && res?.image) setHeroSrc(res.image); })
        .catch(() => { if (live) setHeroSrc(''); });
    }

    if (selected.hasMarquee && !(editor && token)) {
      void fetchArcadeMediaDataUrl(addr, selected.id, v, 'marquee')
        .then((res) => { if (live && res?.image) setMarqueeSrc(res.image); })
        .catch(() => { if (live) setMarqueeSrc(''); });
    }

    if (selected.hasVideo && !(editor && token)) {
      void fetchArcadeVideoBlobUrl(addr, selected.id, v, cancel)
        .then((url) => {
          if (!live || !url) {
            if (url) URL.revokeObjectURL(url);
            return;
          }
          blobUrlRef.current = url;
          setVideoSrc(url);
        })
        .catch(() => { if (live) setVideoFailed(true); });
    }

    return () => {
      live = false;
      cancel.aborted = true;
    };
  }, [selected, catalog?.version, editor, token, directMediaUrl, addr]);

  const manualUrl = selected ? directMediaUrl(selected, 'manual') : null;
  videoSrcRef.current = videoSrc || null;
  reduceMotionRef.current = reduceMotion;
  previewSoundRef.current = previewSound;

  const startPreview = useCallback((node: HTMLVideoElement) => {
    const attempt = (retried: boolean) => {
      void node.play().catch((err: unknown) => {
        if (videoRef.current !== node) return;
        if (isAutoplayRefusal(err)) {
          if (document.visibilityState !== 'visible' || soundChoiceRef.current) return;
          node.muted = true;
          setPreviewSound(false);
          void node.play().catch(() => {});
          return;
        }
        if (retried) return;
        if (previewRetryRef.current !== null) window.clearTimeout(previewRetryRef.current);
        previewRetryRef.current = window.setTimeout(() => {
          previewRetryRef.current = null;
          attempt(true);
        }, 150);
      });
    };
    attempt(false);
  }, []);

  const attachVideo = useCallback(
    (node: HTMLVideoElement | null) => {
      if (node) {
        videoRef.current = node;
        const wanted = videoSrcRef.current;
        const current = node.getAttribute('src') ?? (node.src || null);
        if (wanted && current !== wanted) node.setAttribute('src', wanted);
        if (wanted && !reduceMotionRef.current) startPreview(node);
        return;
      }
      const prev = videoRef.current;
      videoRef.current = null;
      if (prev) stopMedia(prev);
    },
    [startPreview],
  );

  const togglePreview = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (!video.paused) {
      pausedByUserRef.current = true;
      video.pause();
      return;
    }
    pausedByUserRef.current = false;
    void video.play().catch((err: unknown) => {
      if (videoRef.current !== video) return;
      if (!isAutoplayRefusal(err) || soundChoiceRef.current) return;
      video.muted = true;
      setPreviewSound(false);
      void video.play().catch(() => {});
    });
  }, []);

  const togglePreviewSound = useCallback(() => {
    const next = !previewSoundRef.current;
    soundChoiceRef.current = true;
    previewSoundRef.current = next;
    setPreviewSound(next);
    const video = videoRef.current;
    if (!video) return;
    video.muted = !next;
    if (next && video.paused) {
      pausedByUserRef.current = false;
      void video.play().catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (videoRef.current) videoRef.current.muted = !previewSound;
  }, [previewSound, selected?.id]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || pausedByUserRef.current || videoFailed) return;
      const v = videoRef.current;
      if (v && v.paused) startPreview(v);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [videoFailed, startPreview]);

  async function browse(key: 'root' | keyof Roots) {
    try {
      const dir = await window.__TAURI_INTERNALS__?.invoke<string | null>('pick_directory_dialog', {
        initialDir: key === 'root' ? undefined : paths[key],
      });
      if (!dir) return;
      const sep = dir.includes('\\') ? '\\' : '/';
      const root = dir.replace(/[\\/]+$/, '');
      if (key === 'root') {
        const parent = root.replace(/[\\/](roms|bios)$/i, '');
        edit({ roms: parent + sep + 'roms', bios: parent + sep + 'bios' });
      } else edit((old) => ({ ...old, [key]: dir }));
      note('Review the folders, then save or create the layout.');
    } catch (e) {
      fail(String(e));
    }
  }

  async function play(game: Entry, sysRow: SystemRow) {
    if (pending || locked) return;
    if (!editor) {
      request(game.id);
      return;
    }
    const v = version.current;
    async function read(kind: 'rom' | 'bios', number = 0) {
      const pieces: Uint8Array<ArrayBuffer>[] = [];
      let offset = 0;
      while (alive.current) {
        // oxlint-disable-next-line no-await-in-loop -- Chunked ROM/BIOS download advances offset sequentially.
        const r = await arcade<{ name: string; size: number; data: string }>(addr, kind, {
          id: game.id,
          version: v,
          offset,
          number,
        });
        const bytes = decode(r.data);
        if (!bytes.length) throw Error('Unexpected end of file');
        pieces.push(bytes);
        offset += bytes.length;
        work((kind === 'rom' ? 'Game' : 'BIOS') + ' · ' + Math.round((offset / r.size) * 100) + '%');
        if (offset >= r.size) return new File(pieces, r.name, { type: 'application/octet-stream' });
      }
      throw Error('Launch cancelled');
    }
    try {
      fail('');
      work('Opening game…');
      const rom = await read('rom');
      const firmware: File[] = [];
      for (let i = 0; i < sysRow.found.length; i++) {
        // oxlint-disable-next-line no-await-in-loop -- Download BIOS files sequentially for clear progress reporting.
        const source = await read('bios', i);
        const name = sysRow.spec.bios.find((n) => n.toLowerCase() === source.name.toLowerCase());
        firmware.push(name && name !== source.name ? new File([source], name) : source);
      }
      if (!alive.current) return;
      await start({
        key: sysRow.spec.core + ':' + rom.name + ':' + rom.size,
        rom,
        core: sysRow.spec.core,
        firmware,
        played: 0,
        catalog: true,
        catalogId: game.id,
        system: game.system,
        title: game.title,
      });
    } catch (e) {
      if (alive.current) fail(String(e));
    } finally {
      if (alive.current) work('');
    }
  }

  async function handleToggleFavorite(gameId: string) {
    try {
      const res = await toggleFavorite(addr, gameId);
      show((prev) => (prev ? { ...prev, favorites: res.favorites } : prev));
    } catch (e) {
      fail(String(e));
    }
  }

  async function handleClearRecent() {
    try {
      await clearUserRecent(addr);
      show((prev) => (prev ? { ...prev, recent: [] } : prev));
      setClearArm(false);
    } catch (e) {
      fail(String(e));
    }
  }

  const help = systems.get(hint);
  const remote = catalog?.scope === 'host';
  const size = catalog?.games.length || 0;
  const warning = selected?.reason || (row?.missing ? 'Add the required BIOS and rescan.' : '');
  const native = isTauriDesktop();
  const dirty = paths.roms !== catalog?.roots?.roms || paths.bios !== catalog?.roots?.bios;
  const selectedTint = selected ? tintOf(selected.system) : 'var(--text-muted)';

  return (
    <div className="al">
      {/* Single unified top bar - clean segmented switcher + search + filters + rescan */}
      <div className="al-bar">
        <div className="al-bar-left">
          {editor ? (
            <div className="al-seg" role="tablist">
              {(
                [
                  ['games', 'Library'],
                  ['quick', 'This PC'],
                  ['folders', 'Folders'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={page === id}
                  onClick={() => tab(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : (
            <span className="al-eyebrow">{remote ? 'HOST COLLECTION' : 'COLLECTION'}</span>
          )}
          {catalog && (
            <span className="al-bar-meta">
              {populated.length} systems / {size.toLocaleString()} games
              {catalog.scannedAt ? ` · ${catalog.cached ? 'cached' : 'indexed'} ${fmtScanTime(catalog.scannedAt)}` : ''}
            </span>
          )}
        </div>

        <div className="al-bar-right">
          {page === 'games' && size > 0 && (
            <>
              <label className="al-search">
                <Search size={13} />
                <input
                  type="search"
                  aria-label="Search the library"
                  placeholder="Find a game…"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
                {query && (
                  <button
                    type="button"
                    className="al-search-clear"
                    aria-label="Clear search"
                    onClick={() => search('')}
                  >
                    <X size={12} />
                  </button>
                )}
              </label>
              <button
                type="button"
                className="al-tool-btn"
                aria-pressed={filtersOpen || activeFilterCount > 0}
                title="Genre, region, decade, sort & video filters"
                onClick={() => setFiltersOpen((v) => !v)}
              >
                <SlidersHorizontal size={13} />
                <span>Filters</span>
                {activeFilterCount > 0 && <em className="al-filter-badge">{activeFilterCount}</em>}
              </button>
            </>
          )}
          <button
            type="button"
            className="al-tool-btn"
            title={editor ? 'Rescan RetroBat folders in the background' : 'Refresh host library'}
            disabled={pending || (editor && dirty)}
            onClick={() => (editor ? void startRescan() : void load('list', false, false, true))}
          >
            <RefreshCw size={13} className={pending ? 'al-spin' : undefined} />
            <span>{scanning ? `${scanProg?.percent ?? 0}%` : editor ? 'Rescan' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {scanProg && (
        <div className="al-scan-strip" role="status" aria-live="polite">
          <div className="al-scan-meta">
            <span className="al-scan-label">
              {scanProg.phase === 'done'
                ? 'Library cache updated'
                : scanProg.phase === 'saving'
                  ? 'Saving cache…'
                  : scanProg.phase === 'bios'
                    ? 'Scanning BIOS files…'
                    : scanProg.currentSystem || 'Scanning…'}
              {scanProg.running && scanProg.currentKey ? ` (${scanProg.currentKey.toUpperCase()})` : ''}
            </span>
            <span className="al-scan-stats">
              {scanProg.systemsTotal > 0 ? `${scanProg.systemsDone}/${scanProg.systemsTotal} systems · ` : ''}
              {scanProg.gamesFound.toLocaleString()} games · {scanProg.percent}%
            </span>
          </div>
          <div className="al-scan-track">
            <div className="al-scan-fill" style={{ width: `${Math.max(2, Math.min(100, scanProg.percent))}%` }} />
          </div>
        </div>
      )}

      {(error || message || progress) && (
        <div className="al-notice" role={error ? 'alert' : 'status'}>
          {error || progress || message}
        </div>
      )}

      {!catalog && !pending && (
        <div className="al-empty">
          <button type="button" className="al-cta" onClick={() => load()}>
            Try again
          </button>
        </div>
      )}

      {page === 'quick' && editor && <div className="al-quick">{children}</div>}

      {page === 'folders' && editor && (
        <div className="al-settings">
          <div className="al-form">
            <h3>Global library folders</h3>
            <small>
              {remote
                ? 'These folders supply all rooms on this host. Guests see game details only.'
                : 'These folders apply to all local rooms on this computer.'}
            </small>
            {native && (
              <button type="button" className="al-outline" onClick={() => browse('root')}>
                <FolderOpen size={14} /> Choose RetroBat folder
              </button>
            )}
            {(['roms', 'bios'] as const).map((k) => (
              <div key={k}>
                <label htmlFor={'arc-path-' + k}>{k === 'roms' ? 'ROMs folder' : 'BIOS folder'}</label>
                <div className="vc-row">
                  <input
                    type="text"
                    id={'arc-path-' + k}
                    value={paths[k]}
                    onChange={(e) => edit({ ...paths, [k]: e.target.value })}
                  />
                  {native && (
                    <button type="button" title={'Browse ' + k} onClick={() => browse(k)}>
                      <FolderOpen size={15} />
                    </button>
                  )}
                </div>
                <small>
                  {k === 'roms'
                    ? 'Parent of the system folders (e.g. X:\\Retrobat\\roms).'
                    : 'BIOS folder (e.g. X:\\Retrobat\\bios).'}
                </small>
              </div>
            ))}
            {!!catalog?.warnings?.length && !dirty && (
              <small className="al-warn">{catalog.warnings.join('. ')}</small>
            )}
            <div className="vc-row">
              <button
                type="button"
                className="al-cta"
                disabled={pending || !paths.roms || !paths.bios}
                onClick={() => load('configure')}
              >
                Save & rescan
              </button>
              <button
                type="button"
                className="al-outline"
                disabled={pending || !paths.roms || !paths.bios}
                onClick={() => load('configure', true)}
              >
                <FolderPlus size={14} /> Create folders
              </button>
            </div>
          </div>
          <div className="al-guide">
            <h3>Folder structure</h3>
            <Combobox
              searchable
              size="sm"
              ariaLabel="System guide"
              value={hint}
              onChange={explain}
              options={catalog!.systems.map((r) => ({
                value: r.spec.key,
                label: r.spec.label,
                sublabel: r.spec.key,
              }))}
            />
            {help && (
              <>
                <div className="al-tree">
                  <b>roms/</b>
                  <div>└─ {help.spec.key}/</div>
                  <div>　 ├─ My Game{help.spec.extensions[0]}</div>
                  <div>　 ├─ gamelist.xml</div>
                  <div>　 ├─ images/</div>
                  <div>　 ├─ videos/</div>
                  <div>　 └─ manuals/</div>
                  <b>bios/</b>
                  {help.spec.bios.length ? (
                    help.spec.bios.map((name) => <div key={name}>　 {name}</div>)
                  ) : (
                    <div>　 (none required)</div>
                  )}
                </div>
                <small>
                  {help.spec.extensions.join('  ')} · Up to 256 MB per file. {biosLabel(help)}.
                </small>
              </>
            )}
          </div>
        </div>
      )}

      {page === 'games' &&
        catalog &&
        (size === 0 ? (
          <div className="al-empty">
            <Gamepad2 size={32} strokeWidth={1.5} className="al-muted" />
            <h3>{editor ? 'Set up your library' : 'Waiting for the host'}</h3>
            <small>
              {editor
                ? 'Point to your RetroBat folder (roms/ + bios/) and rescan.'
                : 'The host has not added games yet. This list refreshes automatically.'}
            </small>
            {editor && (
              <button type="button" className="al-cta" onClick={() => tab('folders')}>
                <FolderOpen size={14} /> Set up folders
              </button>
            )}
          </div>
        ) : (
          <>
              {/* Flush full-bleed Console Hardware Rail */}
              <div className="al-deck-wrap">
              <div ref={deckScroll.ref} className="al-deck" {...deckScroll.handlers}>
                <button
                  type="button"
                  className="al-deck-card"
                  aria-pressed={system === 'favorites'}
                  title="Pinned favorite games"
                  style={
                    system === 'favorites'
                      ? { borderColor: '#d9a441', background: tintMix('#d9a441', 12), boxShadow: 'inset 0 -2px #d9a441' }
                      : undefined
                  }
                  onClick={() => {
                    filter('favorites');
                    setGenre('');
                    setRegion('');
                    setDecade('');
                    pick('');
                  }}
                >
                  <span className="al-deck-count">{favoriteGames.length}</span>
                  <span className="al-deck-art" style={{ color: '#d9a441' }}>
                    <Star size={20} fill={favoriteGames.length ? 'currentColor' : 'none'} />
                  </span>
                  <span className="al-deck-key">FAVS</span>
                </button>
                <button
                  type="button"
                  className="al-deck-card"
                  aria-pressed={system === 'recent'}
                  title="Recently played games"
                  onClick={() => {
                    filter('recent');
                    setGenre('');
                    setRegion('');
                    setDecade('');
                    pick('');
                  }}
                >
                  <span className="al-deck-count">{recentGames.length}</span>
                  <span className="al-deck-art">
                    <History size={20} />
                  </span>
                  <span className="al-deck-key">RECENT</span>
                </button>
                <button
                  type="button"
                  className="al-deck-card"
                  aria-pressed={!system}
                  title="All systems"
                  onClick={() => {
                    filter('');
                    setGenre('');
                    setRegion('');
                    setDecade('');
                    pick('');
                  }}
                >
                  <span className="al-deck-count">{size}</span>
                  <span className="al-deck-art">
                    <Gamepad2 size={20} />
                  </span>
                  <span className="al-deck-key">ALL</span>
                </button>
                {populated.map((r) => {
                  const tint = tintOf(r.spec.key);
                  const active = system === r.spec.key;
                  return (
                    <button
                      key={r.spec.key}
                      type="button"
                      className="al-deck-card"
                      aria-pressed={active}
                      title={`${r.spec.label} · roms/${r.spec.key}/`}
                      style={
                        active
                          ? {
                              borderColor: tint,
                              background: tintMix(tint, 13),
                              boxShadow: `inset 0 -2px ${tint}`,
                            }
                          : undefined
                      }
                      onClick={() => {
                        filter(r.spec.key);
                        setGenre('');
                        setRegion('');
                        setDecade('');
                        pick('');
                      }}
                    >
                      <span className="al-deck-count">
                        {r.missing && <AlertTriangle size={9} style={{ color: '#e69533' }} />}
                        {r.count}
                      </span>
                      <span className="al-deck-art" style={{ color: tint }}>
                        <ConsoleArt systemKey={r.spec.key} />
                      </span>
                      <span className="al-deck-key">{r.spec.key.toUpperCase()}</span>
                    </button>
                  );
                })}
              </div>
              <RailFade side="left" show={deckScroll.fadeLeft} />
              <RailFade side="right" show={deckScroll.fadeRight} />
              </div>

            {/* Clean 2-column split with single hairline divider */}
            <div className="al-split">
              <div className="al-list-pane">
                <div className="al-list-head">
                  <span className="al-eyebrow">
                    {system === 'favorites' ? 'FAVORITES' : system === 'recent' ? 'RECENT' : 'GAMES'}
                  </span>
                  <div className="al-list-head-right">
                    {system === 'recent' && recentGames.length > 0 && (
                      clearArm ? (
                        <>
                          <button type="button" className="al-mini-btn" onClick={() => setClearArm(false)}>
                            Cancel
                          </button>
                          <button type="button" className="al-mini-btn al-mini-danger" onClick={() => void handleClearRecent()}>
                            <Trash2 size={10} /> Delete
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="al-mini-btn"
                          title="Clear your recent history"
                          onClick={() => setClearArm(true)}
                        >
                          <Trash2 size={10} /> Clear
                        </button>
                      )
                    )}
                    <span className="al-count-label">{visible.length}</span>
                  </div>
                </div>

                <div className="al-chips-wrap">
                <div ref={playerScroll.ref} className="al-player-chips" {...playerScroll.handlers}>
                  <Users size={11} />
                  {PLAYER_CHIPS.map((chip) => {
                    const active = players === chip.value;
                    const count = chip.value === 'all' ? null : (playerFacets[chip.value] ?? 0);
                    return (
                      <button
                        key={chip.value}
                        type="button"
                        className="al-pchip"
                        aria-pressed={active}
                        disabled={typeof count === 'number' && count === 0}
                        title={
                          typeof count === 'number'
                            ? `${chip.title} - ${count} game${count === 1 ? '' : 's'}`
                            : chip.title
                        }
                        onClick={() => setPlayers(chip.value)}
                      >
                        {chip.label}
                      </button>
                    );
                  })}
                </div>
                <RailFade side="left" show={playerScroll.fadeLeft} />
                <RailFade side="right" show={playerScroll.fadeRight} />
                </div>

                <div ref={list} className="al-list">
                  {!visible.length && (
                    <small className="al-list-empty">
                      {system === 'favorites'
                        ? 'No favorites yet. Star any game to pin it here.'
                        : system === 'recent'
                          ? 'Nothing played yet.'
                          : 'No games match your filter.'}
                    </small>
                  )}
                  {visible.slice(0, limit).map((g) => (
                    <LibraryRow
                      key={g.id}
                      entry={g}
                      tint={tintOf(g.system)}
                      thumbUrl={directMediaUrl(g, 'thumb')}
                      addr={addr}
                      version={catalog.version}
                      useRpc={useRpc}
                      active={g.id === selected?.id}
                      fav={favoriteSet.has(g.id)}
                      saved={hasEntrySave(g, catalog.savedGames)}
                      warn={Boolean(g.reason || systems.get(g.system)?.missing)}
                      onPick={pick}
                    />
                  ))}
                  {limit < visible.length ? (
                    <div ref={listEnd} className="al-list-end" aria-live="polite">
                      <span className="al-list-end-label">
                        {visible.length - limit} games left
                      </span>
                    </div>
                  ) : (
                    visible.length > 0 && (
                      <div className="al-list-end al-list-end-done">
                        All {visible.length.toLocaleString()} games
                      </div>
                    )
                  )}
                </div>
              </div>

              <div className="al-main">

                {/* Optional collapsible filter drawer - keeps main workspace uncluttered */}
                {filtersOpen && (
                  <div className="al-filter-bar">
                    <div className="al-filter-pick">
                      <Combobox
                        size="sm"
                        searchable
                        ariaLabel="Filter by genre"
                        value={genre}
                        options={genreOptions}
                        onChange={setGenre}
                      />
                    </div>
                    <div className="al-filter-pick al-filter-sm">
                      <Combobox
                        size="sm"
                        searchable
                        ariaLabel="Filter by region"
                        value={region}
                        options={regionOptions}
                        onChange={setRegion}
                      />
                    </div>
                    <div className="al-filter-pick al-filter-sm">
                      <Combobox
                        size="sm"
                        ariaLabel="Filter by decade"
                        value={decade}
                        options={decadeOptions}
                        onChange={setDecade}
                      />
                    </div>
                    <div className="al-filter-pick al-filter-sort">
                      <Combobox
                        size="sm"
                        ariaLabel="Sort games"
                        value={sortBy}
                        options={SORT_OPTIONS}
                        onChange={setSortBy}
                      />
                    </div>
                    <button
                      type="button"
                      className="al-tool-btn"
                      aria-pressed={onlyVideo}
                      onClick={() => setOnlyVideo((v) => !v)}
                    >
                      <Film size={12} /> Video only
                    </button>
                    {activeFilterCount > 0 && (
                      <button
                        type="button"
                        className="al-reset-link"
                        onClick={() => {
                          setGenre('');
                          setRegion('');
                          setDecade('');
                          setOnlyVideo(false);
                          setSortBy('title');
                        }}
                      >
                        Reset
                      </button>
                    )}
                  </div>
                )}

                {!filtersOpen && activeFilterCount > 0 && (
                  <div className="al-active-filters" aria-label="Active filters">
                    {genre && (
                      <button type="button" className="al-active-chip" onClick={() => setGenre('')}>
                        Genre: {genre} <X size={10} />
                      </button>
                    )}
                    {region && (
                      <button type="button" className="al-active-chip" onClick={() => setRegion('')}>
                        Region: {region.toUpperCase()} <X size={10} />
                      </button>
                    )}
                    {decade && (
                      <button type="button" className="al-active-chip" onClick={() => setDecade('')}>
                        Era: {decade} <X size={10} />
                      </button>
                    )}
                    {onlyVideo && (
                      <button type="button" className="al-active-chip" onClick={() => setOnlyVideo(false)}>
                        Video only <X size={10} />
                      </button>
                    )}
                    {sortBy !== 'title' && (
                      <button type="button" className="al-active-chip" onClick={() => setSortBy('title')}>
                        Sort: {SORT_OPTIONS.find((o) => o.value === sortBy)?.label} <X size={10} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="al-reset-link"
                      onClick={() => {
                        setGenre('');
                        setRegion('');
                        setDecade('');
                        setOnlyVideo(false);
                        setSortBy('title');
                      }}
                    >
                      Clear all
                    </button>
                  </div>
                )}

              {selected && row ? (
                <div className="al-detail">
                  <div className="al-hero">
                    <div className="al-hero-grid" aria-hidden="true" />
                    {heroSrc && (
                      <img
                        src={heroSrc}
                        alt=""
                        onError={() => {
                          if (editor && token && selected.art) {
                            void fetchArcadeMediaDataUrl(addr, selected.id, catalog.version, 'image')
                              .then((res) => { if (res?.image) setHeroSrc(res.image); else setHeroSrc(''); })
                              .catch(() => setHeroSrc(''));
                          } else {
                            setHeroSrc('');
                          }
                        }}
                        className={`al-hero-img${videoPlaying && !videoFailed ? ' hidden-by-vid' : ''}`}
                      />
                    )}
                    {videoSrc && !videoFailed && (
                      <video
                        key={selected.id + ':' + videoSrc}
                        ref={attachVideo}
                        src={videoSrc}
                        poster={heroSrc || undefined}
                        autoPlay={!reduceMotion}
                        muted={!previewSound}
                        loop
                        playsInline
                        preload="metadata"
                        onPlaying={() => setVideoPlaying(true)}
                        onPause={() => setVideoPlaying(false)}
                        onError={() => {
                          setVideoFailed(true);
                          setVideoPlaying(false);
                        }}
                        className="al-hero-vid"
                      />
                    )}
                    {!heroSrc && !videoSrc && (
                      <div className="al-hero-fallback" style={{ color: selectedTint }}>
                        <ConsoleArt systemKey={selected.system} />
                        <b>{selected.system.toUpperCase()}</b>
                      </div>
                    )}
                    <div className="al-hero-vignette" aria-hidden="true" />
                    <span className="al-hero-badge">
                      {videoSrc && !videoFailed ? 'PREVIEW' : heroSrc ? 'BOX ART' : 'NO MEDIA'}
                    </span>
                    {videoSrc && !videoFailed && (
                      <div className="al-hero-controls">
                        <button
                          type="button"
                          onClick={togglePreview}
                          title={videoPlaying ? 'Pause preview' : 'Play preview'}
                        >
                          {videoPlaying ? <Pause size={11} /> : <Play size={11} />}
                          {videoPlaying ? 'Pause' : 'Play'}
                        </button>
                        <button
                          type="button"
                          onClick={togglePreviewSound}
                          aria-pressed={previewSound}
                          title={previewSound ? 'Mute preview' : 'Unmute preview'}
                        >
                          {previewSound ? <Volume2 size={12} /> : <VolumeX size={12} />}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="al-detail-body">
                    <div className="al-detail-eyebrow" style={{ color: selectedTint }}>
                      {selected.system.toUpperCase()}
                      <span className="al-muted"> / {(selected.genre || row.spec.label).toUpperCase()}</span>
                    </div>

                    {marqueeSrc && (
                      <img
                        src={marqueeSrc}
                        alt=""
                        className="al-marquee"
                        onError={() => setMarqueeSrc('')}
                      />
                    )}

                    <h2 className="al-title">{selected.title}</h2>
                    {(selected.developer || selected.publisher) && (
                      <div className="al-dev">
                        {[selected.developer, selected.publisher].filter(Boolean).join(' · ')}
                      </div>
                    )}

                    {/* Clean typographic metadata strip instead of pill soup */}
                    <div className="al-facts">
                      <span>{playersText(selected) || `Up to ${row.spec.ports}P`}</span>
                      {selected.year && <span>{selected.year}</span>}
                      {selected.rating && (
                        <span>
                          <Star size={10} /> {(selected.rating * 10).toFixed(1)}
                        </span>
                      )}
                      {selected.region && <span>{selected.region.toUpperCase()}</span>}
                      <span>{formatSize(selected.size)}</span>
                      <span className={row.missing ? 'al-fact-warn' : 'al-fact-ok'}>
                        {row.missing ? <AlertTriangle size={10} /> : <ShieldCheck size={10} />}
                        {biosLabel(row)}
                      </span>
                      {selectedHasSave && (
                        <span className="al-fact-ok">
                          <Save size={10} /> Saved
                        </span>
                      )}
                    </div>

                    {/* Primary Action Row */}
                    <div className="al-cta-row">
                      <button
                        type="button"
                        className="al-cta"
                        disabled={pending || locked || !!warning || (!editor && requested === selected.id)}
                        onClick={() => play(selected, row)}
                      >
                        <Play size={14} fill="currentColor" />
                        {editor
                          ? selectedHasSave
                            ? 'Continue'
                            : 'Play on this screen'
                          : requested === selected.id
                            ? 'Requested'
                            : 'Request game'}
                      </button>
                      <button
                        type="button"
                        className="al-fav-btn"
                        aria-pressed={selectedIsFav}
                        title={selectedIsFav ? 'Remove from favorites' : 'Pin to favorites'}
                        onClick={() => void handleToggleFavorite(selected.id)}
                      >
                        <Star size={14} fill={selectedIsFav ? 'currentColor' : 'none'} />
                      </button>
                      {manualUrl && (
                        <a
                          href={manualUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="al-manual-link"
                          title="Open PDF manual"
                        >
                          <BookOpen size={13} /> Manual
                        </a>
                      )}
                      {editor && row.missing && (
                        <button
                          type="button"
                          className="al-outline"
                          onClick={() => {
                            explain(row.spec.key);
                            tab('folders');
                          }}
                        >
                          BIOS guide
                        </button>
                      )}
                    </div>

                    {warning && (
                      <small className={row.missing ? 'al-warn' : 'al-muted'}>
                        {warning}
                        {row.missing ? ` (${row.spec.bios.join(row.spec.key === 'nds' ? ', ' : ' or ')})` : ''}
                      </small>
                    )}

                    <div className="al-about">
                      <span className="al-eyebrow">ABOUT</span>
                      <p className={selected.desc ? undefined : 'al-muted'}>
                        {selected.desc || 'No description for this title.'}
                      </p>
                    </div>

                    <div className="al-meta-block">
                      <span className="al-eyebrow">DETAILS</span>
                      <dl className="al-dl">
                        <DetailRow label="System">
                          {row.spec.label} <span className="al-mono">/ {selected.system}</span>
                        </DetailRow>
                        <DetailRow label="Core">
                          <span className="al-mono">{row.spec.core}</span>
                        </DetailRow>
                        <DetailRow label="Released">{selected.year ?? 'Unknown'}</DetailRow>
                        <DetailRow label="Region">{selected.region?.toUpperCase() ?? 'Unknown'}</DetailRow>
                        <DetailRow label="Players">
                          {playersText(selected) ?? `Up to ${row.spec.ports} (system)`}
                        </DetailRow>
                        <DetailRow label="Rating">
                          {selected.rating ? `${(selected.rating * 10).toFixed(1)} / 10` : 'Not rated'}
                        </DetailRow>
                        {selected.genre ? <DetailRow label="Genre">{selected.genre}</DetailRow> : null}
                        {selected.developer ? <DetailRow label="Developer">{selected.developer}</DetailRow> : null}
                        {selected.publisher ? <DetailRow label="Publisher">{selected.publisher}</DetailRow> : null}
                        {selected.file ? (
                          <DetailRow label="File">
                            <span className="al-mono">roms/{selected.system}/{selected.file}</span>
                          </DetailRow>
                        ) : null}
                      </dl>
                    </div>

                    {shelf.length > 0 && (
                      <div className="al-meta-block">
                        <div className="al-shelf-head">
                          <span className="al-eyebrow">MORE ON {row.spec.label.toUpperCase()}</span>
                          <span className="al-count-label">{row.count} games</span>
                        </div>
                        <div className="al-shelf">
                          {shelf.map((g) => (
                            <button
                              key={g.id}
                              type="button"
                              className="al-shelf-card"
                              title={g.title}
                              onClick={() => pick(g.id)}
                            >
                              <GameThumb
                                entry={g}
                                directUrl={directMediaUrl(g, 'thumb')}
                                addr={addr}
                                version={catalog.version}
                                useRpc={useRpc}
                                tint={tintOf(g.system)}
                              />
                              <b>{g.title}</b>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="al-detail al-detail-empty">
                  <ShieldAlert size={22} />
                  <small>Pick a game to preview its artwork, trailer and details.</small>
                </div>
              )}
              </div>
            </div>
          </>
        ))}
    </div>
  );
}
