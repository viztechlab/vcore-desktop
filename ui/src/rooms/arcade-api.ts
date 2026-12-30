import { call } from './Entry';

export type RoomAddress = { via: string; room: string };
export const arcade = <T>(addr: RoomAddress, op: string, args: object = {}) =>
  call<T>('arcade', { ...addr, op, ...args });

export type GameFile = {
  key: string;
  core: string;
  rom: File;
  bios?: File;
  firmware?: File[];
  played: number;
  catalog?: boolean;
  catalogId?: string;
  system?: string;
  title?: string;
  battery?: Battery;
};
export type UserSaveState = {
  id: string;
  game: string;
  core: string;
  romName: string;
  title: string;
  slot: string;
  label: string;
  size: number;
  updated: number;
  thumb?: string | null;
};
type BatteryRecord = { revision: number; name?: string; data?: string; at?: number };
export type SaveFS = {
  writeFile: (path: string, bytes: Uint8Array) => void;
};
export type SaveCore = {
  getSaveFilePath: () => string;
  getSaveFile: () => Uint8Array | null;
  loadSaveFiles: () => void;
  FS: SaveFS;
};
type Copy = { name: string; data: string; at: number; dirty: boolean };
type Store = <T>(op: (s: IDBObjectStore) => IDBRequest<T>) => Promise<T>;

export function decode(data: string) {
  const raw = atob(data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
export function encode(bytes: Uint8Array) {
  let raw = '';
  for (let i = 0; i < bytes.length; i += 16384)
    raw += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(raw);
}

const hex = async (bytes: BufferSource) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

export async function fingerprint(file: File, core: string) {
  const data = await file.arrayBuffer();
  return hex(new TextEncoder().encode(core + ':' + (await hex(data))));
}
export type Conflict = {
  local: number;
  remote: number;
  choose: (which: 'local' | 'remote' | 'cancel') => void;
};

// The emulator owns /data/saves. Keep the durable mirror keyed by USER and
// content, so a player's progress follows them across rooms instead of staying
// trapped inside one room.
export class Battery {
  private copy?: Copy;
  private lastSync?: string;
  private version = 0;
  private pending = Promise.resolve();
  private constructor(
    private addr: RoomAddress,
    private id: string,
    private key: string,
    private store: Store,
  ) {}
  get gameId() {
    return this.id;
  }
  static async prepare(
    addr: RoomAddress,
    ownerId: string,
    game: GameFile,
    store: Store,
    sync: boolean,
    ask: (q: Conflict) => void,
  ) {
    const id = await fingerprint(game.rom, game.core);
    const userKey = 'battery:user:' + (ownerId || 'me') + ':' + id;
    const b = new Battery(addr, id, userKey, store);
    let local: Copy | undefined = await store((s) => s.get(b.key));
    if (!local) {
      // Fallback: pick up a legacy room-scoped local mirror once.
      const legacy: Copy | undefined = await store((s) =>
        s.get('battery:' + addr.room + ':' + id),
      );
      if (legacy) {
        local = legacy;
        await store((s) => s.put(legacy, b.key));
      }
    }
    b.copy = local;
    if (!sync) return b;
    const remote = await arcade<BatteryRecord>(addr, 'batteryRead', { game: id });
    b.version = remote.revision;
    b.lastSync = remote.data;
    if (remote.data && remote.name) {
      if (local?.dirty && local.data !== remote.data) {
        const choice = await new Promise<'local' | 'remote' | 'cancel'>((choose) =>
          ask({ choose, local: local.at, remote: remote.at || 0 }),
        );
        if (choice === 'cancel') return;
        if (choice === 'local') return b;
      }
      b.copy = {
        data: remote.data,
        name: remote.name,
        at: remote.at || Date.now(),
        dirty: false,
      };
      await store((s) => s.put(b.copy, b.key));
    }
    return b;
  }
  inject(fs: SaveFS) {
    if (
      this.copy &&
      /^[^/\\:]+$/.test(this.copy.name) &&
      !['.', '..'].includes(this.copy.name)
    )
      fs.writeFile('/data/saves/' + this.copy.name, decode(this.copy.data));
  }
  restore(core: SaveCore) {
    if (!this.copy) return;
    const path = core.getSaveFilePath();
    if (!path?.startsWith('/data/saves/')) return;
    core.FS.writeFile(path, decode(this.copy.data));
    core.loadSaveFiles();
  }
  flush(core: SaveCore, sync: boolean, status: (message: string) => void) {
    let bytes: Uint8Array | null;
    let name: string;
    try {
      name = core.getSaveFilePath()?.split('/').pop() || '';
      if (!name) return this.pending;
      bytes = core.getSaveFile();
    } catch {
      return this.pending;
    }
    if (
      !bytes?.length ||
      ((bytes[0] === 0 || bytes[0] === 255) && bytes.every((b) => b === bytes![0]))
    )
      return this.pending;
    if (bytes.length > 1024 * 1024) {
      status('Battery file exceeds the 1 MB sync limit.');
      return this.pending;
    }
    const data = encode(bytes);
    this.pending = this.pending
      .then(async () => {
        if (this.copy?.data !== data) {
          const copy = { data, name, at: Date.now(), dirty: true };
          await this.store((s) => s.put(copy, this.key));
          this.copy = copy;
          if (!sync) status('Battery saved on this PC (your account)');
        }
        if (!sync || data === this.lastSync) return;
        const res = await arcade<BatteryRecord>(this.addr, 'batteryWrite', {
          game: this.id,
          name,
          data,
          revision: this.version,
        });
        this.version = res.revision;
        this.lastSync = data;
        this.copy.dirty = false;
        await this.store((s) => s.put(this.copy, this.key));
        status('Saved to your account · ' + new Date().toLocaleTimeString());
      })
      .catch((e) => status('Save sync: ' + String(e)));
    return this.pending;
  }
}

export const listUserStates = (addr: RoomAddress, game?: string) =>
  arcade<{ states: UserSaveState[] }>(addr, 'stateList', game ? { game } : {});

export const saveUserState = (
  addr: RoomAddress,
  payload: {
    id?: string;
    game: string;
    core: string;
    romName: string;
    title: string;
    slot: string;
    label: string;
    bytes: Uint8Array;
    thumb?: string | null;
  },
) =>
  arcade<{ id: string; size: number; updated: number }>(addr, 'stateWrite', {
    id: payload.id,
    game: payload.game,
    core: payload.core,
    romName: payload.romName,
    title: payload.title,
    slot: payload.slot,
    label: payload.label,
    thumb: payload.thumb ?? undefined,
    data: encode(payload.bytes),
  });

export const loadUserState = async (addr: RoomAddress, id: string) => {
  const res = await arcade<UserSaveState & { data: string }>(addr, 'stateRead', { id });
  return { ...res, bytes: decode(res.data) };
};

export const deleteUserState = (addr: RoomAddress, id: string) =>
  arcade<{ ok: boolean }>(addr, 'stateDelete', { id });

export const toggleFavorite = (addr: RoomAddress, game: string) =>
  arcade<{ favorites: string[] }>(addr, 'favoriteToggle', { game });

export const fetchArcadeMediaDataUrl = (
  addr: RoomAddress,
  id: string,
  version: string,
  kind: 'image' | 'thumb' | 'marquee',
) => arcade<{ image: string }>(addr, 'media', { id, version, kind });

export const fetchArcadeVideoBlobUrl = async (
  addr: RoomAddress,
  id: string,
  version: string,
  signal?: { aborted: boolean },
): Promise<string | null> => {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  let mime = 'video/mp4';
  for (;;) {
    if (signal?.aborted) return null;
    // oxlint-disable-next-line no-await-in-loop -- Chunked video download advances offset sequentially.
    const r = await arcade<{ size: number; mime?: string; data: string }>(addr, 'videoPart', {
      id,
      version,
      offset,
    });
    if (signal?.aborted) return null;
    const bytes = decode(r.data);
    if (!bytes.length) break;
    if (r.mime) mime = r.mime;
    parts.push(bytes);
    offset += bytes.length;
    if (offset >= r.size) return URL.createObjectURL(new Blob(parts, { type: mime }));
  }
  return null;
};

export const recordUserRecent = (
  addr: RoomAddress,
  entry: { game: string; system: string; title: string },
) => arcade<{ ok: boolean }>(addr, 'recentRecord', entry);

export const clearUserRecent = (addr: RoomAddress) =>
  arcade<{ ok: boolean }>(addr, 'recentClear');
