import { useCommittedRef } from '../lib/use-committed-ref';
import { sortedCopy } from '../lib/array-order';
import { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  Bot,
  Shield,
  RotateCcw,
  LayoutGrid,
  ArrowRight,
  ArrowUp,
  Armchair,
  Building2,
  Clapperboard,
  Gamepad2,
  Globe2,
  Headphones,
  LockKeyhole,
  MessageSquare,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Users,
  X,
  Copy,
  Check,
  Archive,
  Trash2,
  UserPlus,
  ChevronDown,
  ChevronUp,
  Volume2,
  Eye,
  EyeOff,
  MoreHorizontal,
  Pencil,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { req, vcoreApi, type ThreadDto } from '../lib/api';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { call, type Launch, type Listing, type RoomActive, type RoomChatBridge, type RoomTarget } from './Entry';
import { RoomPanel } from './RoomPanel';
import { Combobox } from '../components/ui/Combobox';
import { Switch } from '../components/ui/Switch';
import { CollapsibleWidth } from '../components/ui/CollapsibleWidth';
import {
  readRoomPanelWidth,
  ROOM_PANEL_MAX_WIDTH,
  ROOM_PANEL_MIN_WIDTH,
  writeRoomLaunch,
  writeRoomPanelWidth,
} from '../lib/ui-state';
import { TeamMusic, uploadAsset } from '../components/TeamMedia';
import { Office, Resident } from './Office';
import { buildOffice } from '../areas/office-building';
import { Media, type MediaHandle } from './Media';
import { RoomCinema } from './RoomCinema';
import { chatBubble } from '../areas/pixel-chatter';
import { Lightbulb, LightbulbOff, Minus, Maximize } from 'lucide-react';
import { Gaming } from './Gaming';
import './rooms.css';
export type { Launch, RoomActive };
type MapOf = Record<string, string>;
type Area = { id: string; name: string; capacity: number; type: string };
type Index = { rooms: Listing[]; via: string[]; mode: string };
type Tab = 'Working Area' | 'Cinema' | 'Gaming Room';
type Panel = 'Chat' | 'People' | 'Manage' | 'Seats' | null;
export type Info = Omit<Listing, 'online'> & {
  me: string;
  owner: string;
  lastPost: number;
  running: boolean;
  /** Assistant codes with a reply in flight for this room (team speaker loop / room ask). */
  busy?: string[];
  /** Thread id mapped to this room's shared workspace (for previewing room files). */
  workspaceThreadId?: string | null;
  manage: boolean;
  revision: number;
  users: MapOf;
  palettes?: Record<string, import('../lib/pixel-avatar').AvatarPalette>;
  online: Record<
    string,
    {
      palette?: import('../lib/pixel-avatar').AvatarPalette;
      tab: Tab;
      sharing: boolean;
      x?: number;
      y?: number;
      floor?: number;
      /** Which way the body faces (last walked direction) - drives idle_* / walk_*. */
      facing?: 'up' | 'down' | 'left' | 'right';
      emote?: string;
    }
  >;
  layout: string;
  posts: [string, string, string][];
  assistants: { id: string; name: string; code: string; canChat?: boolean }[];
  state: {
    layoutKey: string;
    areas: string[];
    members: MapOf;
    invites: Record<string, boolean>;
    desks: MapOf;
    /** The working area's default seats (the Reset action restores these). */
    defaults?: MapOf | null;
    cinema: MapOf;
    ports: MapOf;
    game: string;
    gameTitle?: string;
    gameRequest?:{id:string;title:string;by:string}|null;
    gameCore?: string;
    gameSession?: string;
    blocked?: Record<string,boolean>;
    stage: string;
    dj: string;
    muted: Record<string, boolean>;
  };
};
export type Act = (cmd: string, params?: object) => Promise<boolean>;
const tabs = [
  ['Working Area', Building2],
  ['Cinema', Clapperboard],
  ['Gaming Room', Gamepad2],
] as const;
const visibility = ['INVITE_ONLY', 'OPEN', 'PASSWORD'];
function label(value: string) {
  return value === 'INVITE_ONLY' ? 'Invite only' : value[0] + value.slice(1).toLowerCase();
}
function LayoutPicker({
  areas,
  ids,
  select,
}: {
  areas: Area[];
  ids: string[];
  select: (s: string[]) => void;
}) {
  function move(index: number, by: number) {
    const next = [...ids];
    next.splice(index + by, 0, ...next.splice(index, 1));
    select(next);
  }
  const seenFloorIds = new Map<string, number>();
  return (
    <div className="rs-stack">
      {ids.map((id, i) => {
        const count = (seenFloorIds.get(id) ?? 0) + 1;
        seenFloorIds.set(id, count);
        return (
          <div className="rs-line" key={`${id}::${count}`}>
            <span className="rs-grow">
              {i + 1} · {areas.find((a) => a.id === id)?.name ?? 'Saved floor'}
            </span>
            <button title="Move floor up" disabled={!i} onClick={() => move(i, -1)}>
              <ChevronUp />
            </button>
            <button title="Move floor down" disabled={i === ids.length - 1} onClick={() => move(i, 1)}>
              <ChevronDown />
            </button>
            <button title="Remove floor" onClick={() => select(ids.filter((_, n) => n !== i))}>
              <X />
            </button>
          </div>
        );
      })}
      <Combobox
        className="w-full"
        size="sm"
        value=""
        disabled={ids.length >= 10}
        placeholder={ids.length ? 'Add another floor' : 'Default office · 10 seats'}
        options={areas.map((a) => ({ value: a.id, label: a.name, sublabel: `${a.capacity} seats` }))}
        onChange={(v) => select([...ids, v])}
        title="Add a floor"
      />
      {!areas.length && <small>Create custom layouts in Settings → Working Areas.</small>}
    </div>
  );
}
function Access({
  value,
  set,
  pass,
  setPass,
}: {
  value: string;
  set: (v: string) => void;
  pass: string;
  setPass: (v: string) => void;
}) {
  return (
    <>
      <Combobox
        className="w-full"
        size="sm"
        value={value}
        options={visibility.map((k) => ({ value: k, label: label(k) }))}
        onChange={set}
        title="Who can join"
      />
      {value === 'PASSWORD' && (
        <input
          type="password"
          placeholder="New password · 4 characters minimum"
          value={pass}
          onChange={(e) => setPass(e.target.value)}
        />
      )}
    </>
  );
}
export function Rooms({
  launch,
  chat,
  onRoomChange,
  onGeneralArchived,
}: {
  launch?: Launch;
  chat?: RoomChatBridge;
  /** The room that just opened (null = back on the list/left the room). */
  onRoomChange?: (room: RoomActive | null) => void;
  /** General archived state (true = hidden/deactivated) so the sidebar can hide it. */
  onGeneralArchived?: (hidden: boolean) => void;
}) {
  const [list, set] = useState<Listing[]>([]),
    [mode, modeSet] = useState(''),
    [links, link] = useState<string[]>([]),
    [active, enter] = useState<Listing>(),
    [modal, show] = useState<'create' | 'join' | 'pair' | 'ticket'>(),
    [pending, pick] = useState<Listing>(),
    [error, fail] = useState(''),
    [busy, busySet] = useState(false),
    [name, title] = useState(launch?.name ?? ''),
    [access, visibilitySet] = useState('INVITE_ONLY'),
    [password, pass] = useState(''),
    [audio, enable] = useState(false),
    [areas, areasSet] = useState<Area[]>([]),
    [ids, select] = useState<string[]>([]),
    [areaMode, setAreaMode] = useState<'single' | 'multi'>('single'),
    [startWithSeats, setStartWithSeats] = useState(true),
    [roomType, setRoomType] = useState<'NORMAL' | 'TEAM'>('NORMAL'),
    [newTeamName, setNewTeamName] = useState(''),
    [teamOwnerMode, setTeamOwnerMode] = useState(false),
    [search, find] = useState(''),
    [ticket, code] = useState(''),
    [via, route] = useState('local'),
    [threads, setThreads] = useState<ThreadDto[]>([]),
    [source, setSource] = useState(''),
    [bound, bind] = useState(false);
  const [menu, setMenu] = useState<{ room: Listing; left: number; top: number } | null>(null);
  const [editing, setEditing] = useState<Listing | null>(null);
  const [editName, setEditName] = useState('');
  const [editAccess, setEditAccess] = useState('INVITE_ONLY');
  const [editPassword, setEditPassword] = useState('');
  const [editAudio, setEditAudio] = useState(true);
  const [editError, setEditError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<Listing | null>(null);
  const launched = useRef(false);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);
  function openRoomMenu(r: Listing, button: HTMLElement) {
    if (menu?.room.id === r.id) {
      setMenu(null);
      return;
    }
    const rect = button.getBoundingClientRect();
    const width = 190;
    const items =
      (r.manage && !r.archived && r.kind !== 'TEAM' ? 1 : 0) +
      (r.admin ? 1 : 0) +
      (r.admin && r.kind !== 'GENERAL' ? 1 : 0);
    const height = 10 + items * 34;
    const left = Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width));
    const top =
      rect.bottom + 6 + height <= window.innerHeight - 8
        ? rect.bottom + 6
        : Math.max(8, rect.top - height - 6);
    setMenu({ room: r, left, top });
  }
  function openRoomContextMenu(e: React.MouseEvent<HTMLDivElement>, r: Listing) {
    if (!(r.manage || r.admin)) return;
    e.preventDefault();
    e.stopPropagation();
    const width = 190;
    const items =
      (r.manage && !r.archived && r.kind !== 'TEAM' ? 1 : 0) +
      (r.admin ? 1 : 0) +
      (r.admin && r.kind !== 'GENERAL' ? 1 : 0);
    const height = 10 + items * 34;
    const left = Math.max(8, Math.min(e.clientX, window.innerWidth - width - 8));
    const top =
      e.clientY + height <= window.innerHeight - 8
        ? e.clientY
        : Math.max(8, e.clientY - height);
    setMenu({ room: r, left, top });
  }
  function startEditRoom(r: Listing) {
    setMenu(null);
    setEditing(r);
    setEditName(r.name);
    setEditAccess(r.access);
    setEditPassword('');
    setEditAudio(Boolean(r.audio));
    setEditError('');
  }
  async function submitEditRoom() {
    const r = editing;
    if (!r) return;
    busySet(true);
    setEditError('');
    try {
      if (r.manage && r.kind !== 'GENERAL' && r.kind !== 'TEAM' && editName.trim() && editName.trim() !== r.name) {
        await call('rename', { via: r.via, room: r.id, name: editName.trim() });
      }
      if (r.admin && r.kind !== 'GENERAL' && r.kind !== 'TEAM' && (editAccess !== r.access || editPassword.trim())) {
        await call('access', { via: r.via, room: r.id, access: editAccess, password: editPassword });
      }
      if (r.manage && r.kind !== 'TEAM' && Boolean(r.audio) !== editAudio) {
        await call('audio', { via: r.via, room: r.id, enabled: editAudio });
      }
      setEditing(null);
      await load();
    } catch (e) {
      setEditError(String(e));
    } finally {
      busySet(false);
    }
  }
  const dialog = useCallback((next?: typeof modal) => {
    show(next);
    pass('');
    code('');
    fail('');
    if (next === 'create') {
      setRoomType(launch?.team ? 'TEAM' : 'NORMAL');
      setNewTeamName('');
      setTeamOwnerMode(false);
      setAreaMode('single');
      setStartWithSeats(true);
      enable(false);
    }
  }, [launch?.team]);
  const closeModal = useCallback(() => {
    if (!busy) dialog();
  }, [busy, dialog]);
  const modalBackdrop = useBackdropDismiss(closeModal);
  useEffect(() => {
    if (!modal) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeModal(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal, closeModal]);
  function open(row: Listing) {
    if (row.joined) enter(row);
    else {
      pick(row);
      dialog('join');
    }
  }
  async function load(start = false) {
    try {
      fail('');
      const data = await call<Index>('index');
      modeSet(data.mode);
      link(data.via);
      const rows = data.rooms.map((r) => ({ ...r, via: 'local' }));
      const remote = await Promise.allSettled(
        data.via.map((v) => call<{ rooms: Listing[] }>('list', { via: v })),
      );
      remote.forEach((result, i) => {
        if (result.status === 'rejected') {
          fail(String(result.reason));
          return;
        }
        for (const r of result.value.rooms) {
          const j = rows.findIndex((current) => current.id === r.id);
          if (j < 0) rows.push({ ...r, via: data.via[i] });
          else if (
            r.kind === 'NORMAL' &&
            ((r.joined && !rows[j].joined) || (r.invited && !rows[j].joined && !rows[j].invited))
          )
            rows[j] = { ...r, via: data.via[i] };
        }
      });
      const all = rows.filter((r) => r.kind !== 'GENERAL' || r.via !== 'local' || data.mode !== 'join');
      onGeneralArchived?.(Boolean(all.find((r) => r.kind === 'GENERAL')?.archived));
      window.dispatchEvent(new Event('vcore-rooms-changed'));
      set(all);
      if (start && !launched.current && launch) {
        launched.current = true;
        if (launch.create) {
          title('');
          visibilitySet('INVITE_ONLY');
          pass('');
          enable(true);
          bind(false);
          setSource('');
          route('local');
          select([]);
          fail('');
          show('create');
          return;
        }
        const row = all.find((r) =>
          launch.general
            ? r.kind === 'GENERAL'
            : launch.id
              ? r.id === launch.id
              : r.source === launch.source && r.via === launch.via,
        );
        if (row && !row.archived) open(row);
        else if (row) fail('Restore this archived room before entering.');
        else if (launch.general && data.mode === 'join') dialog('pair');
        else if (launch.source && launch.via === 'local') {
          bind(true);
          dialog('create');
        }
      }
    } catch (e) {
      fail(String(e));
    }
  }
  const loadRef = useCommittedRef(load);
  useEffect(() => {
    void loadRef.current(true);
    void req<Area[]>('/api/agent-visual/working-areas')
      .then(areasSet)
      .catch((e) => fail(String(e)));
  }, [loadRef]);
  useEffect(() => {
    if (active || modal) return;
    const timer = setInterval(() => void loadRef.current(), 20000);
    return () => clearInterval(timer);
  }, [active, modal, loadRef]);
  useEffect(() => {
    onRoomChange?.(
      active ? { id: active.id, kind: active.kind, source: active.source, name: active.name } : null,
    );
  }, [active, onRoomChange]);
  // Unmounting the rooms view (leaving Studio, opening another room) drops the marker.
  useEffect(() => () => onRoomChange?.(null), [onRoomChange]);
  // Remember the room the user is standing in (restored on the next start:
  // viewMode 'studio' + this launch re-enters the same room).
  useEffect(() => {
    if (!active) return;
    writeRoomLaunch({
      ...(active.kind === 'GENERAL' ? { general: true } : {}),
      ...(active.kind === 'GENERAL' ? {} : { id: active.id, name: active.name, team: active.kind === 'TEAM', via: active.via }),
      ...(active.source || active.kind === 'TEAM'
        ? {
            source: active.source || active.id,
            name: active.name,
            team: active.kind === 'TEAM',
            via: active.via,
          }
        : {}),
    });
  }, [active]);
  const linked = bound ? launch?.source : via === 'local' ? (roomType === 'TEAM' ? source : '') : undefined;
  const team = bound ? !!launch?.team : roomType === 'TEAM';
  const teamThreads = threads.filter((t) => t.threadType === 'team');
  const privateAreas = areas.filter((a) => a.type === 'PRIVATE');
  const listRef = useCommittedRef(list);
  useEffect(() => {
    if (modal === 'create' && !bound)
      void vcoreApi
        .listThreads()
        .then((data) =>
          setThreads(
            data.filter(
              (t) =>
                ['ai', 'team', 'space'].includes(t.threadType) &&
                !t.settingsJson?.liveGuest &&
                !t.settingsJson?.desktopAgent &&
                !listRef.current.some((r) => r.source === t.id),
            ),
          ),
        )
        .catch((e) => fail(String(e)));
  }, [modal, bound, listRef]);
  async function submit() {
    busySet(true);
    fail('');
    try {
      if (modal === 'pair') {
        await req('/api/channels/join', { method: 'POST', body: JSON.stringify({ code: ticket.trim() }) });
        dialog();
        await load();
        return;
      }
      if (modal === 'ticket') {
        code((await call<{ code: string }>('ticket', { name })).code);
        return;
      }
      if (modal === 'join' && pending) {
        await call('join', { room: pending.id, via: pending.via, password });
        dialog();
        enter(pending);
        return;
      }
      let targetSource = linked || '';
      const roomLabel = name.trim();
      if (via === 'local' && team && !targetSource) {
        const teamLabel = newTeamName.trim() || roomLabel;
        if (!teamLabel) throw new Error('Enter a room name or team name.');
        const createdTeam = await req<{ id: string }>('/api/ai-cowork/teams', {
          method: 'POST',
          body: JSON.stringify({
            name: teamLabel,
            ownerMode: teamOwnerMode,
            audioEnabled: audio,
            assistants: [],
          }),
        });
        targetSource = createdTeam.id;
      }
      const { id } = await call<{ id: string }>('create', {
        via,
        source: targetSource || undefined,
        areas: ids.filter(Boolean),
        name: roomLabel || newTeamName.trim(),
        access,
        password,
        audio,
        startWithSeats,
      });
      dialog();
      // Carry the kind/source so the launch can be persisted and restored.
      enter({
        id,
        via,
        kind: team ? 'TEAM' : 'NORMAL',
        name: roomLabel || newTeamName.trim(),
        source: targetSource || undefined,
        joined: true,
        admin: true,
        archived: false,
        access: team ? 'INVITE_ONLY' : access,
        invited: false,
        audio,
        online: 1,
      } as Listing);
      window.dispatchEvent(new Event('vcore-rooms-changed'));
    } catch (e) {
      fail(String(e));
    } finally {
      busySet(false);
    }
  }
  async function update(r: Listing, cmd: string) {
    try {
      await call(cmd, { via: r.via, room: r.id });
      await load();
    } catch (e) {
      fail(String(e));
    }
  }
  if (active)
    return (
      <Room
        key={active.id}
        row={active}
        areas={areas}
        chat={chat}
        close={() => {
          // Leaving the room clears the remembered launch: the next start
          // opens the room list, not a room the user already left.
          writeRoomLaunch(null);
          enter(undefined);
          void load();
        }}
      />
    );
  const filtered = list.filter((r) => r.name.toLowerCase().includes(search.toLowerCase()));
  return (
    <div className="rs rs-list">
      <div className="rs-line">
        <h1 className="rs-grow">Rooms</h1>
        <button title="Refresh" onClick={() => load()}>
          <RefreshCw />
        </button>
        {mode === 'host' && (
          <button
            onClick={() => {
              title('');
              dialog('ticket');
            }}
          >
            <UserPlus /> Invite to General
          </button>
        )}
        {mode === 'join' && !links.length && <button onClick={() => dialog('pair')}>Join General</button>}
        <button
          className="primary"
          onClick={() => {
            title('');
            bind(false);
            setSource('');
            route('local');
            select([]);
            dialog('create');
          }}
        >
          <Plus /> Create Room
        </button>
      </div>
      <label className="rs-line rs-search">
        <Search />
        <input placeholder="Find a room" value={search} onChange={(e) => find(e.target.value)} />
      </label>
      {!modal && error && <p role="alert">{error}</p>}
      {['General', 'Invitations', 'My rooms', 'Discover', 'Archived'].map((group) => {
        const items = filtered.filter(
          (r) =>
            (r.archived
              ? 'Archived'
              : r.invited
                ? 'Invitations'
                : r.kind === 'GENERAL'
                  ? 'General'
                  : r.joined
                    ? 'My rooms'
                    : 'Discover') === group,
        );
        if (!items.length) return null;
        return (
          <section key={group}>
            <h3>
              {group} · {items.length}
            </h3>
            {items.map((r) => (
              <div
                key={r.id}
                className={'rs-line rs-row' + (r.archived ? ' rs-row-archived' : '')}
                onContextMenu={(e) => openRoomContextMenu(e, r)}
              >
                <button className="rs-grow" onClick={() => !r.archived && open(r)} disabled={r.archived}>
                  {r.ownerAvatarUrl ? (
                    <img
                      className="rs-owner-av"
                      src={r.ownerAvatarUrl}
                      alt={r.ownerName ? `${r.ownerName} avatar` : 'Owner avatar'}
                    />
                  ) : r.ownerName ? (
                    <span className="rs-owner-av rs-owner-av-letter" title={`Owner: ${r.ownerName}`}>
                      {r.ownerName.trim().charAt(0).toUpperCase()}
                    </span>
                  ) : (
                    <span className="rs-icon">
                      {r.kind === 'GENERAL' ? (
                        <Headphones />
                      ) : r.kind === 'TEAM' ? (
                        <Users />
                      ) : r.access === 'OPEN' ? (
                        <Globe2 />
                      ) : (
                        <LockKeyhole />
                      )}
                    </span>
                  )}
                  <span className="rs-grow">
                    <strong>{r.name}</strong>
                    <small>
                      {r.via === 'local' ? 'This desktop' : 'Host'} ·{' '}
                      {r.kind === 'TEAM'
                        ? 'Team channel'
                        : r.kind === 'GENERAL'
                          ? 'Everyone'
                          : label(r.access)}
                      {r.audio ? ' · Audio' : ''}
                    </small>
                  </span>
                </button>
                {r.online > 0 && (
                  <small className="rs-line">
                    <i />
                    {r.online} online
                  </small>
                )}
                {r.invited && <button onClick={() => update(r, 'decline')}>Decline</button>}
                {(r.manage || r.admin) && (
                  <button
                    type="button"
                    className="rs-more"
                    title="Room actions"
                    aria-label={`Room actions for ${r.name}`}
                    aria-haspopup="menu"
                    aria-expanded={menu?.room.id === r.id}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => openRoomMenu(r, e.currentTarget)}
                  >
                    <MoreHorizontal />
                  </button>
                )}
                {r.archived ? (
                  <button onClick={() => update(r, 'restore')}>Restore</button>
                ) : !r.joined ? (
                  <button onClick={() => open(r)}>
                    {r.invited ? 'Accept' : 'Join'} <ArrowRight />
                  </button>
                ) : null}
              </div>
            ))}
          </section>
        );
      })}
      {mode && !filtered.length && <div className="rs-empty">No rooms found</div>}
      {modal && (
        <div className="rs-cover" {...modalBackdrop}>
          <section className={`rs-dialog rs-stack${modal === 'create' ? ' rs-dialog-wide' : ''}`} role="dialog" aria-modal="true">
            <div className="rs-line">
              <div className="rs-grow">
                <h2 style={{ margin: 0 }}>
                  {modal === 'create'
                    ? 'Create room'
                    : modal === 'ticket'
                      ? 'Invite to General'
                      : modal === 'pair'
                        ? 'Join General'
                        : pending?.name}
                </h2>
                {modal === 'create' && (
                  <small>A normal room of your own, or a room attached to one of your teams.</small>
                )}
              </div>
              <button type="button" onClick={() => dialog()} aria-label="Close">
                <X />
              </button>
            </div>
            {modal === 'create' ? (
              <>
                <div className="rs-field">
                  <label className="rs-label">Room name</label>
                  <input
                    autoFocus
                    placeholder="e.g. Meeting Room"
                    value={name}
                    onChange={(e) => title(e.target.value)}
                  />
                </div>
                {!bound && links.length > 0 && (
                  <div className="rs-field">
                    <label className="rs-label">Location</label>
                    <Combobox
                      className="w-full"
                      size="sm"
                      value={via}
                      options={[
                        { value: 'local', label: 'This desktop' },
                        { value: links[0], label: 'Connected host' },
                      ]}
                      onChange={route}
                      title="Where the room lives"
                    />
                  </div>
                )}
                {!bound && via === 'local' && (
                  <div className="rs-field">
                    <label className="rs-label">Room type</label>
                    <div className="rs-card-grid rs-cols-2">
                      <button
                        type="button"
                        className={`rs-choice-card${roomType === 'NORMAL' ? ' active' : ''}`}
                        onClick={() => { setRoomType('NORMAL'); setSource(''); }}
                      >
                        <strong>Normal room</strong>
                        <span>Your own members, visibility and private chat.</span>
                      </button>
                      <button
                        type="button"
                        className={`rs-choice-card${roomType === 'TEAM' ? ' active' : ''}`}
                        onClick={() => setRoomType('TEAM')}
                      >
                        <strong>Team room</strong>
                        <span>Follows a team: its members and its channel.</span>
                      </button>
                    </div>
                  </div>
                )}
                {via === 'local' && team && !bound && (
                  <div className="rs-field">
                    <label className="rs-label">Team</label>
                    <Combobox
                      className="w-full"
                      size="sm"
                      searchable
                      searchPlaceholder="Search your teams…"
                      value={source}
                      options={[
                        { value: '', label: 'Create a new team…' },
                        ...teamThreads.map((t) => ({ value: t.id, label: t.title })),
                      ]}
                      onChange={(v) => {
                        setSource(v);
                        const t = teamThreads.find((x) => x.id === v);
                        if (t && !name.trim()) title(t.title);
                      }}
                      title="Pick an existing team or create a new one"
                    />
                    {!source && (
                      <>
                        <input
                          placeholder="New team name (defaults to room name)"
                          value={newTeamName}
                          onChange={(e) => setNewTeamName(e.target.value)}
                        />
                        <div className="rs-card-grid rs-cols-2">
                          <button
                            type="button"
                            className={`rs-choice-card${!teamOwnerMode ? ' active' : ''}`}
                            onClick={() => setTeamOwnerMode(false)}
                          >
                            <strong>Leader mode</strong>
                            <span>Assistants work as a team around a Team Leader and can delegate.</span>
                          </button>
                          <button
                            type="button"
                            className={`rs-choice-card${teamOwnerMode ? ' active' : ''}`}
                            onClick={() => setTeamOwnerMode(true)}
                          >
                            <strong>Owner mode</strong>
                            <span>One assistant works alone without delegating. Members stay in the channel.</span>
                          </button>
                        </div>
                      </>
                    )}
                    <small>
                      Members, audio, conversation and assistants follow this Team. Tools run in the owner’s workspace.
                    </small>
                  </div>
                )}
                {via === 'local' && (
                  <div className="rs-field">
                    <div className="rs-line" style={{ justifyContent: 'space-between' }}>
                      <label className="rs-label">Working area</label>
                    </div>
                    <div className="rs-seg-bar">
                      <button
                        type="button"
                        aria-pressed={areaMode === 'single'}
                        onClick={() => {
                          setAreaMode('single');
                          if (ids.length > 1) select([ids[0]]);
                        }}
                      >
                        Single
                      </button>
                      <button
                        type="button"
                        aria-pressed={areaMode === 'multi'}
                        onClick={() => setAreaMode('multi')}
                      >
                        Multi
                      </button>
                    </div>
                    {areaMode === 'single' ? (
                      <Combobox
                        className="w-full"
                        size="sm"
                        searchable
                        value={ids[0] ?? ''}
                        placeholder="Pick a working area…"
                        options={[
                          { value: '', label: 'Default office · 10 seats' },
                          ...privateAreas.map((a) => ({ value: a.id, label: `${a.name} (${a.capacity} seats)` })),
                        ]}
                        onChange={(v) => select(v ? [v] : [])}
                        title="Working area"
                      />
                    ) : (
                      <LayoutPicker ids={ids} select={select} areas={privateAreas} />
                    )}
                    <small>
                      One area can back many rooms. Its default seats are copied once, then this room owns them.
                    </small>
                  </div>
                )}
                {!team && (
                  <div className="rs-field">
                    <label className="rs-label">Visibility</label>
                    <div className="rs-card-grid rs-cols-3">
                      {([
                        ['INVITE_ONLY', 'Invite only', 'Not listed anywhere. Only people you invite can open it.'],
                        ['OPEN', 'Open to all', 'Listed in Rooms for everyone, and anyone can join.'],
                        ['PASSWORD', 'With password', 'Listed with a lock. The password is required to join.'],
                      ] as const).map(([val, lbl, hint]) => (
                        <button
                          key={val}
                          type="button"
                          className={`rs-choice-card${access === val ? ' active' : ''}`}
                          onClick={() => visibilitySet(val)}
                        >
                          <strong>{lbl}</strong>
                          <span>{hint}</span>
                        </button>
                      ))}
                    </div>
                    {access === 'PASSWORD' && (
                      <input
                        type="password"
                        placeholder="Room password · 4 characters minimum"
                        value={password}
                        onChange={(e) => pass(e.target.value)}
                      />
                    )}
                  </div>
                )}
                {!(team && source) && (
                  <div className="rs-toggle-row">
                    <div className="rs-grow">
                      <strong style={{ display: 'block', fontSize: 12 }}>Audio</strong>
                      <small>
                        The shared music player, its voice chat and shared screens. Off by default: while it is off the whole media feature is hidden and the server refuses to serve it.
                      </small>
                    </div>
                    <Switch checked={audio} onCheckedChange={enable} ariaLabel="Room audio" />
                  </div>
                )}
                {via === 'local' && !(team && source) && (
                  <label className="rs-line" style={{ alignItems: 'flex-start', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      style={{ marginTop: 3 }}
                      checked={startWithSeats}
                      onChange={(e) => setStartWithSeats(e.target.checked)}
                    />
                    <span>
                      <strong style={{ display: 'block', fontSize: 12 }}>Start with the area’s default seats</strong>
                      <small>
                        The room always gets one seat per desk of the area. Checked, the people already seated in that area come along; unchecked, the same seats start unassigned.
                      </small>
                    </span>
                  </label>
                )}
              </>
            ) : modal === 'ticket' ? (
              ticket ? (
                <>
                  <small>
                    Single use · expires in 30 minutes. This gives access to General, without Team files.
                  </small>
                  <textarea readOnly value={ticket} />
                  <button onClick={() => navigator.clipboard.writeText(ticket).catch((e) => fail(String(e)))}>
                    <Copy /> Copy invitation
                  </button>
                </>
              ) : (
                <input
                  autoFocus
                  placeholder="Guest display name"
                  value={name}
                  onChange={(e) => title(e.target.value)}
                />
              )
            ) : modal === 'pair' ? (
              <textarea
                placeholder="Paste a General invitation from the host"
                value={ticket}
                onChange={(e) => code(e.target.value)}
              />
            ) : pending?.access === 'PASSWORD' && !pending.invited ? (
              <input
                type="password"
                autoFocus
                placeholder="Password"
                value={password}
                onChange={(e) => pass(e.target.value)}
              />
            ) : (
              <p>Join this room and its shared conversation?</p>
            )}
            {error && <p role="alert">{error}</p>}
            {!(modal === 'ticket' && ticket) && (
              <div className="rs-dialog-footer">
                <button type="button" className="rs-cancel" disabled={busy} onClick={() => dialog()}>
                  Cancel
                </button>
                <button type="button" className="primary" disabled={busy} onClick={submit}>
                  {modal === 'create' ? 'Create room' : modal === 'ticket' ? 'Generate invitation' : 'Join'}
                </button>
              </div>
            )}
          </section>
        </div>
      )}
      {editing && (
        <div className="rs-cover">
          <section className="rs-dialog rs-stack" role="dialog" aria-label={`Edit ${editing.name}`}>
            <div className="rs-line">
              <h2 className="rs-grow">Edit room</h2>
              <button type="button" onClick={() => setEditing(null)} aria-label="Close">
                <X />
              </button>
            </div>
            {editing.kind === 'GENERAL' ? (
              <p>
                General is the shared office for everyone. It can be hidden or have audio disabled,
                but it cannot be deleted.
              </p>
            ) : (
              <>
                <h3>Room name</h3>
                <input
                  autoFocus
                  placeholder="Room name"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                />
                {editing.admin && (
                  <>
                    <h3>Access</h3>
                    <Access value={editAccess} set={setEditAccess} pass={editPassword} setPass={setEditPassword} />
                  </>
                )}
              </>
            )}
            <label className="rs-line">
              <input type="checkbox" checked={editAudio} onChange={(e) => setEditAudio(e.target.checked)} />
              Enable voice, music and screen sharing
            </label>
            {editError && <p role="alert">{editError}</p>}
            <button className="primary" disabled={busy} onClick={() => void submitEditRoom()}>
              {busy ? 'Saving…' : 'Save changes'}
            </button>
          </section>
        </div>
      )}
      {deleteTarget && (
        <ConfirmDialog
          title={`Delete ${deleteTarget.name}?`}
          message={
            <>
              Permanently delete <strong>{deleteTarget.name}</strong>? Its room chat, memberships and
              shared data will be removed. This cannot be undone.
            </>
          }
          variant="danger"
          confirmText="Delete room"
          onYes={async () => {
            await update(deleteTarget, 'delete');
            setDeleteTarget(null);
          }}
          onNo={() => setDeleteTarget(null)}
        />
      )}
      {menu &&
        // oxlint-disable-next-line react/refs -- menu actions only access refs inside click handlers
        (() => {
          const r = menu.room;
          const itemStyle: import('react').CSSProperties = {
            width: '100%',
            height: 32,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '0 9px',
            border: 0,
            borderRadius: 7,
            background: 'transparent',
            color: 'var(--text)',
            fontSize: 12.5,
            fontWeight: 500,
            textAlign: 'left',
            whiteSpace: 'nowrap',
            cursor: 'pointer',
          };
          const item = (
            actionLabel: string,
            icon: import('react').ReactNode,
            action: () => void,
            danger = false,
          ) => (
            <button
              type="button"
              role="menuitem"
              className="rs-pop-item"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => {
                setMenu(null);
                action();
              }}
              style={{ ...itemStyle, color: danger ? 'var(--error)' : 'var(--text)' }}
            >
              {icon}
              <span>{actionLabel}</span>
            </button>
          );
          return createPortal(
            <div
              role="menu"
              onMouseDown={(e) => e.stopPropagation()}
              style={{
                position: 'fixed',
                top: menu.top,
                left: menu.left,
                zIndex: 10050,
                width: 190,
                padding: 5,
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
                background: 'var(--bg-popover)',
                border: '1px solid var(--border-strong)',
                borderRadius: 10,
                boxShadow: '0 12px 34px rgba(0, 0, 0, 0.38)',
              }}
            >
              {r.manage &&
                !r.archived &&
                r.kind !== 'TEAM' &&
                item('Edit room', <Pencil size={14} />, () => startEditRoom(r))}
              {r.admin &&
                (r.archived
                  ? item('Unhide room', <Eye size={14} />, () => void update(r, 'restore'))
                  : item('Hide room', <EyeOff size={14} />, () => void update(r, 'archive')))}
              {r.admin &&
                r.kind !== 'GENERAL' &&
                item('Delete room', <Trash2 size={14} />, () => setDeleteTarget(r), true)}
            </div>,
            document.body,
          );
        })()}
    </div>
  );
}

function Room({
  row,
  close,
  areas,
  chat,
}: {
  row: Listing;
  close: () => void;
  areas: Area[];
  chat?: RoomChatBridge;
}) {
  const [info, set] = useState<Info>(),
    [tab, switchTab] = useState<Tab>('Working Area'),
    [panel, show] = useState<Panel>(window.innerWidth < 1130 ? null : 'Chat'),
    [resident, setResident] = useState<RoomTarget>({ kind: 'room' }),
    [focusRequest, setFocusRequest] = useState<{ id: string; nonce: number } | null>(null),
    [chatTab, setChatTab] = useState<'chat' | 'about'>('chat'),
    [error, fail] = useState(''),
    [offline, disconnect] = useState(''),
    [draft, write] = useState(''),
    [bot, pick] = useState(''),
    [sharing, share] = useState(false),
    [panelWidth, setPanelWidth] = useState(readRoomPanelWidth),
    [resizing, setResizing] = useState(false);
  const [tv,setTV]=useState<HTMLDivElement|null>(null);
  const [gameMuted,muteGame]=useState(false);
  const [projector, setProjector] = useState<HTMLDivElement | null>(null);
  const [lights, setLights] = useState(true);
  const [fit, setFit] = useState(1);
  const [scale, setScale] = useState<number | null>(null);
  const maxCinemaZoom = Math.min(3, Math.max(fit * 2.5, 2));
  const zoom = Math.min(maxCinemaZoom, Math.max(fit, scale ?? fit));
  const [quote, setQuote] = useState<Record<string,string>>({});
  const last = useRef<string>('');
  const lastPostTimestamp = info?.posts.at(-1)?.[2];
  const infoSnapshotRef = useCommittedRef(info);
  useEffect(() => {
    const currentInfo = infoSnapshotRef.current;
    const post = currentInfo?.posts.at(-1);
    const key = JSON.stringify([currentInfo?.lastPost, post]);
    const fresh = last.current && last.current !== key;
    last.current = key;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const initTimer = window.setTimeout(() => {
      setQuote({});
      if (!fresh || !currentInfo || !post || (tab !== 'Cinema' && tab !== 'Gaming Room')) return;
      const speaker = Object.keys(currentInfo.users).find(id => currentInfo.users[id] === post[0]);
      const bubble = chatBubble(post[1].replace(/\[Team file:[^\]]*\]/g, '').trim());
      if (!speaker || !bubble) return;
      setQuote({ [speaker]: bubble.text });
      timeout = setTimeout(() => setQuote({}), bubble.ms);
    }, 0);
    return () => {
      window.clearTimeout(initTimer);
      if (timeout) clearTimeout(timeout);
    };
  }, [tab, info?.lastPost, lastPostTimestamp, infoSnapshotRef]);
  const resizeRef = useRef<{ startX: number; startW: number } | null>(null),
    panelWidthRef = useCommittedRef(panelWidth);
  // Keep the last opened panel mounted while the spring collapses the pane so
  // its content stays visible during the close animation (instead of blanking).
  const [lastPanel, setLastPanel] = useState<Exclude<Panel, null>>('Chat');
  if (panel && panel !== lastPanel) setLastPanel(panel);
  const shownPanel = panel ?? lastPanel;
  const media = useRef<MediaHandle>(null),
    movement = useRef<object>({}),
    latest = useCommittedRef({ tab, sharing }),
    seq = useRef(0),
    cache = useRef<Info | undefined>(undefined);
  const addr = useMemo(() => ({ via: row.via, room: row.id }), [row]);
  const misses=useRef(0);
  const poll = useCallback(async () => {
    const turn = ++seq.current;
    try {
      const data = await call<Info>('view', {
        ...addr,
        presence: { ...latest.current, ...movement.current },
        layoutKey: cache.current?.state.layoutKey,
        lastPost: cache.current?.lastPost,
      });
      if (turn !== seq.current) return;
      data.layout = data.layout || cache.current?.layout || '[]';
      data.posts = data.posts ?? cache.current?.posts ?? [];
      misses.current=0;
      cache.current = data;
      set(data);
      disconnect('');
    } catch (e) {
      if (turn !== seq.current)return;
      // A single interrupted presence poll must not unmount the running emulator.
      if(cache.current?.state.game && /failed to fetch|networkerror|timed? ?out|connection reset/i.test(String(e)) && ++misses.current<4)return;
      disconnect(String(e));
    }
  }, [latest, addr]);
  useEffect(() => {
    const seqRef = seq;
    let live = true,
      timer: number;
    async function tick() {
      await poll();
      // 500 ms: the working area moves in sub-tile steps, so the room poll is
      // also the presence wire other desktops interpolate between (web sends
      // resident moves every 120 ms over its socket; the local desk server is
      // cheap enough for 2/s view polls).
      if (live) timer = window.setTimeout(tick, 500);
    }
    void tick();
    return () => {
      live = false;
      seqRef.current++;
      clearTimeout(timer);
      void call('exit', addr).catch(() => {});
    };
  }, [poll, addr]);
  useEffect(() => {
    if (cache.current) void poll();
  }, [tab, poll]);
  const act: Act = async (cmd, params = {}) => {
    try {
      fail('');
      await call(cmd, { ...params, ...addr });
      if (['archive', 'leave', 'delete'].includes(cmd)) close();
      else await poll();
      return true;
    } catch (e) {
      fail(String(e));
      return false;
    }
  };
  // Enter puts the cursor in the room chat composer; Esc gives the keyboard
  // back to the character (web room chat parity: "Enter to type, Esc to walk").
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing =
        !!el &&
        (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
      if (e.key === 'Escape' && typing && el.closest('.rs-panel')) {
        el.blur();
        return;
      }
      if (e.defaultPrevented || e.key !== 'Enter' || e.shiftKey || typing) return;
      const input = document.querySelector<HTMLTextAreaElement>(
        '.rs-panel [data-composer-input], .rs-compose textarea',
      );
      if (!input) return;
      e.preventDefault();
      input.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // Detail panel resizer (web scene-studio splitter parity): dragging the 6px
  // handle between the scene and the panel sets the width; releasing saves it
  // so the room opens at the same size next time.
  useEffect(() => {
    const move = (e: MouseEvent) => {
      const d = resizeRef.current;
      if (!d) return;
      setPanelWidth(
        Math.max(
          ROOM_PANEL_MIN_WIDTH,
          Math.min(ROOM_PANEL_MAX_WIDTH, d.startW + (d.startX - e.clientX)),
        ),
      );
    };
    const up = () => {
      if (!resizeRef.current) return;
      resizeRef.current = null;
      setResizing(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      writeRoomPanelWidth(panelWidthRef.current);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
  }, [panelWidthRef]);
  if (!info || offline)
    return (
      <div className="rs rs-stack">
        <button onClick={close}>
          <ArrowLeft /> All rooms
        </button>
        {offline || 'Opening room…'}
      </div>
    );
  const s = info.state,
    team = info.kind === 'TEAM',
    general = info.kind === 'GENERAL',
    online = Object.keys(info.online);
  const selected = tab === 'Cinema' ? s.stage : tab === 'Gaming Room' ? s.game : '';
  const address = team ? row.id : 'studio~' + row.via + '~' + row.id;
  // Rooms without a cowork thread (the general office, a private room created
  // without one) talk through the room's own posts: the app renders them with
  // the SAME compact ChatStage (Cowork web RoomChatPanel parity). Without the
  // bridge (standalone test render) the legacy post list stays as fallback.
  const assistantIds = new Set(info.assistants.map((a) => a.id));
  const roomMentions = [
    ...info.assistants
      .filter((a) => a.canChat !== false)
      .map((a) => {
      const full = chat?.assistants.find(
        (x) => x.code === a.code || x.id === a.id || `a:${x.id}` === a.id,
      );
      return {
        key: `room-bot:${a.id}`,
        name: a.name,
        subtitle: full?.description?.trim() || 'AI Assistant',
        code: a.code,
        avatar: full?.avatar || `/assets/avatars/${a.code}.jpg`,
      };
    }),
    ...Object.entries(info.users)
      .filter(([id]) => !assistantIds.has(id) && !id.startsWith('a:') && !id.startsWith('g:') && id !== info.me)
      .map(([id, userName]) => {
        const key = userName.trim().toLowerCase();
        const usr = chat?.users.find(
          (u) =>
            u.id === id ||
            (u.displayName && u.displayName.trim().toLowerCase() === key) ||
            (u.username && u.username.trim().toLowerCase() === key),
        );
        return {
          key: `room-user:${id}`,
          name: userName,
          subtitle: info.online[id] ? 'Online' : 'Member',
          code: userName,
          avatar: usr?.avatarUrl || null,
        };
      }),
  ];
  const seatedSet = new Set(Object.values(info.state.desks).filter(Boolean));
  const feed = chat?.renderRoomFeed
    // oxlint-disable-next-line react/refs -- onSend only accesses refs when the user submits a message
    ? chat.renderRoomFeed({
        posts: info.posts,
        placeholder: 'Message room…',
        assetTeam: address,
        workspaceThreadId: info.workspaceThreadId ?? null,
        mentions: roomMentions,
        onSend: async (text, opts) => {
          // `/clear`: empty the room's own feed for everyone (the server allows
          // it for the room owner / CO_HOST only and reports the refusal).
          if (text.trim().toLowerCase() === '/clear') {
            await act('clear');
            return;
          }
          // If the user `@mentions` one or more seated assistants in a non-team
          // room, route EVERY mentioned assistant through `ask` so all of them
          // walk to their desks and reply (skipPost prevents duplicating the
          // user's own message in studio_posts).
          if (!team && info.owner === 'owner') {
            const lower = text.toLowerCase();
            const mentionedBots = sortedCopy(
              info.assistants.filter(
                (a) =>
                  a.canChat !== false &&
                  seatedSet.has(a.id) &&
                  (lower.includes(`@${a.name.toLowerCase()}`) ||
                    lower.includes(`@${a.code.toLowerCase()}`)),
              ),
              (a, b) => {
                const ia = Math.min(
                  ...[lower.indexOf(`@${a.name.toLowerCase()}`), lower.indexOf(`@${a.code.toLowerCase()}`)].filter((n) => n >= 0),
                );
                const ib = Math.min(
                  ...[lower.indexOf(`@${b.name.toLowerCase()}`), lower.indexOf(`@${b.code.toLowerCase()}`)].filter((n) => n >= 0),
                );
                return ia - ib;
              },
            );
            if (mentionedBots.length > 0) {
              const results = await Promise.all(
                mentionedBots.map((mentionedBot, idx) =>
                  act('ask', {
                    code: mentionedBot.id,
                    text,
                    mode: opts?.mode,
                    permissionMode: opts?.permissionMode,
                    skipPost: idx > 0,
                  }),
                ),
              );
              const failed = mentionedBots.filter((_, i) => !results[i]);
              if (failed.length > 0) {
                fail(`Could not reach ${failed.map((b) => `@${b.name}`).join(', ')}. Check the host model settings.`);
              }
              return;
            }
          }
          await act('chat', { text });
        },
        // Attachments become room files (host-stored assets, relayed to guests)
        // and the post carries their `[Team file: id|name]` token - the same
        // mechanism a team channel uses (web RoomChatPanel attachments parity).
        upload: (file) => uploadAsset(address, file, false),
        // `/clear` is the owner's alone (the General office's admin runs it) -
        // a CO_HOST may moderate the room but never wipe its history.
        clear: info.admin
          ? async () => {
              await act('clear');
            }
          : undefined,
      })
    : undefined;
  return (
    <div className="rs rs-room">
      <header className="rs-toolbar">
        <div className="rs-line rs-room-title">
          <button title="All rooms" onClick={close}>
            <ArrowLeft />
          </button>
          <strong className="rs-grow" title={info.name}>{info.name}</strong>
          {info.running && (
            <small className="rs-line">
              <i /> Thinking…
            </small>
          )}
        </div>
        <nav className="rs-line rs-tabs" aria-label="Room layouts">
          {tabs.map(([key, Icon]) => (
            <button key={key} aria-pressed={tab === key} onClick={() => switchTab(key)}>
              <Icon />
              {key}
            </button>
          ))}
        </nav>
        <div className="rs-layout-picker">
          <Combobox
            size="sm"
            ariaLabel="Room layouts"
            value={tab}
            options={tabs.map(([key, Icon]) => ({ value: key, label: key, icon: <Icon /> }))}
            onChange={value => switchTab(value as Tab)}
          />
        </div>
        <div className="rs-line rs-room-actions">
          {info.audio && <TeamMusic team={address} member={info.me} owner={info.admin} />}
          <button
            title="People"
            className={panel === 'People' ? 'chosen' : ''}
            onClick={() => show(panel === 'People' ? null : 'People')}
          >
            <Users />
            <span>{online.length}</span>
          </button>
          <button
            title="Chat"
            className={panel === 'Chat' ? 'chosen' : ''}
            onClick={() => show(panel === 'Chat' ? null : 'Chat')}
          >
            <MessageSquare />
            <span>Chat</span>
          </button>
          {(info.manage || (!general && !team)) && (
            <button
              title="Manage room"
              className={panel === 'Manage' ? 'chosen' : ''}
              onClick={() => show(panel === 'Manage' ? null : 'Manage')}
            >
              <Settings2 />
            </button>
          )}
          {(info.kind === 'GENERAL' ? info.admin : info.manage) && (
            <button
              title="Seats - change who sits where"
              className={panel === 'Seats' ? 'chosen' : ''}
              onClick={() => show(panel === 'Seats' ? null : 'Seats')}
            >
              <Armchair />
            </button>
          )}
        </div>
      </header>
      {error && (
        <div className="rs-line" role="alert">
          <span className="rs-grow">{error}</span>
          <button onClick={() => fail('')}>
            <X />
          </button>
        </div>
      )}
      <div className="rs-main">
        <div className="rs-scene">
          {tab === 'Working Area' && (
            <Office address={info.audio ? address : undefined}
              info={info}
              act={act}
              chatOpen={panel === 'Chat'}
              focus={(id) => {
                show('Chat');
                setChatTab('chat');
                if (id === info.me) {
                  setResident({ kind: 'room' });
                  return;
                }
                const selectedBot = info.assistants.find((b) => b.id === id);
                if (selectedBot) {
                  setResident({ kind: 'assistant', id: selectedBot.id, code: selectedBot.code });
                } else {
                  setResident({ kind: 'user', id });
                }
              }}
              onClear={() => {
                if (panel === 'Chat') {
                  setResident({ kind: 'room' });
                  setChatTab('chat');
                }
              }}
              focusRequest={focusRequest}
              move={(pos) => (movement.current = pos)}
            />
          )}
          {info.audio && (
            <Media
              key={address}
              ref={media}
              info={info}
              address={address}
              projector={tab==='Gaming Room'?tv:projector}
              gameMuted={gameMuted}
              hosts={[info.owner, ...Object.keys(s.members).filter(id => s.members[id] === 'CO_HOST')]}
              select={selected}
              share={share}
              cinema={tab === 'Cinema'}
              gaming={tab === 'Gaming Room'}
            />
          )}
          {tab === 'Cinema' && (
            <>
              <div className="rs-line rs-cinema-tools">
                {info.manage && info.audio && (
                  <Combobox size="sm" value={s.stage}
                    options={[
                      { value: '', label: 'Host screen' },
                      ...online.filter(k => info.online[k].sharing || k === s.stage)
                        .map(k => ({ value: k, label: info.users[k] || k })),
                    ]}
                    onChange={v => act('stage', { target: v })}
                    title="Who is on the cinema screen"
                  />
                )}
                <button title="Zoom out (Ctrl+Scroll)" disabled={zoom <= fit + 0.005} onClick={()=>{const next = Math.max(fit, zoom - 0.1); setScale(next <= fit + 0.005 ? null : next);}}><Minus/></button>
                <button title="Fit cinema" onClick={()=>setScale(null)}><Maximize/> {Math.round(100*zoom)}%</button>
                <button title="Zoom in (Ctrl+Scroll)" disabled={zoom >= maxCinemaZoom - 0.005} onClick={()=>setScale(Math.min(maxCinemaZoom, zoom + 0.1))}><Plus/></button>
                <button title={lights ? 'Lights off - darken the hall' : 'Lights on'}
                  aria-pressed={!lights} onClick={()=>setLights(!lights)}>
                  {lights ? <Lightbulb/> : <LightbulbOff/>}
                </button>
              </div>
              <RoomCinema
                snapshot={{threadId:address, selectedShareUserId:s.stage || null, stageUserId:s.stage || null,
                  seats:Object.entries(s.cinema).map(([index,userId])=>({
                    index:Number(index),userId,name:info.users[userId] || 'Guest'
                  }))}}
                selfId={info.me} hostUserId={info.owner}
                onPick={index=>act('cinema',{index,target:info.me})}
                onSelectUser={id=>{show('Chat'); setChatTab('chat'); setResident({kind:'user', id});}}
                selectedUserId={panel==='Chat' && resident.kind==='user' ? resident.id : null}
                lightsOn={lights} zoom={zoom} onFit={setFit} onZoomChange={setScale} bubbles={quote}
                screenRef={setProjector} screenFallback={info.audio?'No screen on the stage':'Enable audio to share a screen here.'}
                paletteFor={id=>info.online[id]?.palette ?? info.palettes?.[id] ?? null}
                error=""
              />
            </>
          )}
          {(tab === 'Gaming Room' || s.game === info.me) && (
            <div hidden={tab !== 'Gaming Room'} className="rs-games">
              <Gaming addr={addr} address={address} info={info} act={act} media={media} active={tab==='Gaming Room'} screen={setTV}
                muted={gameMuted} mute={muteGame} bubbles={quote}
                onSelect={id=>{show('Chat');setChatTab('chat');setResident({kind:'user',id});}} />
            </div>
          )}
        </div>
        {panel && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the detail panel"
            title="Drag to resize the two panels"
            className={'rs-splitter' + (resizing ? ' dragging' : '')}
            onMouseDown={(e) => {
              e.preventDefault();
              resizeRef.current = { startX: e.clientX, startW: panelWidth };
              setResizing(true);
              document.body.style.cursor = 'col-resize';
              document.body.style.userSelect = 'none';
            }}
          >
            <div className="rs-splitter-grip" aria-hidden="true">
              {[0, 1, 2, 3, 4].map((i) => (
                <span key={i} />
              ))}
            </div>
          </div>
        )}
        <CollapsibleWidth
          open={panel !== null}
          width={panelWidth}
          className="rs-panelwrap flex min-h-0 shrink-0"
          style={{ background: 'var(--bg)' }}
          innerClassName="flex h-full shrink-0"
          fade
        >
          <aside style={{ width: panelWidth }}>
            {shownPanel === 'Chat' ? (
              <RoomPanel
                info={info}
                chat={chat}
                team={team}
                general={general}
                target={resident}
                tab={chatTab}
                onTab={setChatTab}
                onClose={() => show(null)}
                address={address}
                roomFeed={feed}
                roomPosts={
                  <Chat
                    text={draft}
                    write={write}
                    code={bot}
                    pick={pick}
                    info={info}
                    act={act}
                    addr={addr}
                    fail={fail}
                  />
                }
              />
            ) : shownPanel === 'People' ? (
              <>
                <div className="rs-line rs-sidehead rs-tools-head">
                  <Users />
                  <strong className="rs-grow">People</strong>
                  <button aria-label="Close People" onClick={() => show(null)}>
                    <X />
                  </button>
                </div>
                <People
                  info={info}
                  act={act}
                  local={row.via === 'local'}
                  onChat={(target) => {
                    setResident(target);
                    setChatTab('chat');
                    show('Chat');
                    if (target.kind === 'assistant' || target.kind === 'user') {
                      setFocusRequest({ id: target.id, nonce: Date.now() });
                    }
                  }}
                />
              </>
            ) : shownPanel === 'Seats' ? (
              <>
                <div className="rs-line rs-sidehead">
                  <strong className="rs-grow">Seats - {info.name}</strong>
                  <button onClick={() => show(null)}>
                    <X />
                  </button>
                </div>
                <Seats info={info} act={act} />
              </>
            ) : (
              <>
                <div className="rs-line rs-sidehead rs-tools-head">
                  <Settings2 />
                  <strong className="rs-grow">Manage room</strong>
                  <button aria-label="Close Manage room" onClick={() => show(null)}>
                    <X />
                  </button>
                </div>
                <Manage info={info} act={act} areas={areas} local={row.via === 'local'} />
              </>
            )}
          </aside>
        </CollapsibleWidth>
      </div>
    </div>
  );
}
function Chat({
  text,
  write,
  code,
  pick,
  info,
  act,
  addr,
  fail,
}: {
  info: Info;
  act: Act;
  text: string;
  write: (text: string) => void;
  code: string;
  pick: (code: string) => void;
  addr: { via: string; room: string };
  fail: (s: string) => void;
}) {
  const [busy, wait] = useState(false);
  useEffect(() => {
    if (code && !info.assistants.some((a) => a.code === code)) pick('');
  }, [code, info.assistants, pick]);
  const end = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  const last = info.posts.at(-1)?.[2];
  useEffect(() => {
    if (end.current) end.current.scrollTop = end.current.scrollHeight;
  }, [last]);
  // Compact composer: grow with the text like the main ChatStage box (max ~6 lines).
  useEffect(() => {
    const ta = boxRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    const next = Math.min(ta.scrollHeight, 120);
    ta.style.height = next + 'px';
    ta.style.overflowY = ta.scrollHeight > 120 ? 'auto' : 'hidden';
  }, [text]);
  async function send() {
    if (!text.trim() || busy) return;
    wait(true);
    try {
      if (code && info.kind === 'TEAM' && addr.via !== 'local') {
        await req('/api/channels/' + addr.room + '/action', {
          method: 'POST',
          body: JSON.stringify({ op: 'owner_turn', code, text }),
        });
        write('');
      } else if (await act(code ? (info.kind === 'TEAM' ? 'run' : 'ask') : 'chat', { text, code })) write('');
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <div className="rs-scroll rs-stack" ref={end}>
        {!info.posts.length && (
          <div className="rs-empty">
            <MessageSquare /> Start the conversation
          </div>
        )}
        {info.posts.map(([author, postText, at]) => (
          <div key={`${at}:${author}:${postText.slice(0, 48)}`} className="rs-post">
            <strong>{author}</strong>{' '}
            <small>{new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small>
            <p>{postText}</p>
          </div>
        ))}
      </div>
      <div className="rs-stack rs-compose">
        {!!info.assistants.length && (
          <Combobox
            className="rs-target-combo"
            size="sm"
            value={code}
            title="Who answers"
            options={[
              { value: '', label: 'Everyone · chat only' },
              ...info.assistants.map((a) => ({ value: a.code, label: `@${a.name} · owner` })),
            ]}
            onChange={(v) => pick(v)}
          />
        )}
        <div className="rs-box">
          <textarea
            ref={boxRef}
            className="rs-box-input"
            rows={1}
            placeholder={
              code
                ? `Message @${info.assistants.find((a) => a.code === code)?.name ?? 'assistant'}…`
                : 'Message room…'
            }
            value={text}
            onChange={(e) => write(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <div className="rs-box-actions">
            <button
              type="button"
              className="rs-box-send"
              title="Send"
              aria-label="Send"
              disabled={!text.trim() || busy}
              onClick={send}
            >
              {busy ? <Loader2 size={14} className="animate-spin" /> : <ArrowUp size={14} />}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
/**
 * Seats dock (Cowork web "Seats" parity): one row per desk, a themed picker per
 * row, duplicate warnings where the same resident was picked twice, then "Save
 * seats" which writes the rows through the room's `desks` action.
 */
function Seats({ info, act }: { info: Info; act: Act }) {
  const capacity = useMemo(() => {
    type SceneLike = { agentSlots?: unknown[]; upperFloors?: SceneLike[] };
    const roots = JSON.parse(info.layout || '[]') as SceneLike[];
    if (!roots.length) return 10;
    const count = (f: SceneLike): number =>
      (f.agentSlots?.length ?? 0) + (f.upperFloors ?? []).reduce((n, x) => n + count(x), 0);
    return roots.reduce((n, f) => n + count(f), 0) || 10;
  }, [info.layout]);
  const total = Math.max(
    capacity,
    ...Object.keys(info.state.desks)
      .map(Number)
      .filter(Number.isFinite)
      .map((n) => n + 1),
    1,
  );
  const [draft, setDraft] = useState<Record<number, string>>({});
  const [saving, setSaving] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [error, fail] = useState('');
  const options = useMemo(
    () => [
      { value: '', label: 'Unassigned' },
      ...Object.entries(info.users)
        .filter(([id]) => info.state.members[id] || id.startsWith('a:') || id.startsWith('g:'))
        .map(([id, n]) => ({
          value: id,
          label: n,
          badge: id.startsWith('a:') ? 'AI' : id.startsWith('g:') ? 'Agent' : undefined,
        })),
    ],
    [info.users, info.state.members],
  );
  const valueOf = (i: number) => draft[i] ?? info.state.desks[i] ?? '';
  const firstDesk = new Map<string, number>();
  const rows = Array.from({ length: total }, (_, i) => {
    const value = valueOf(i);
    const duplicateOf = value ? firstDesk.get(value) : undefined;
    if (value && duplicateOf === undefined) firstDesk.set(value, i + 1);
    return { i, value, duplicateOf };
  });
  const changed = rows.filter((r) => r.value !== (info.state.desks[r.i] ?? ''));
  const hasDefaults = info.state.defaults != null;
  async function save() {
    // A resident holds ONE desk: when the same person was picked twice, the
    // first row keeps them and the duplicate stays empty (its `desk N` badge
    // says so) - saving the duplicate too would move them down the list.
    const writes = changed.filter((r) => r.duplicateOf === undefined);
    if (!writes.length) {
      setDraft({});
      return;
    }
    setSaving(true);
    fail('');
    try {
      for (const row of writes) {
        // oxlint-disable-next-line no-await-in-loop -- Desk assignments must run sequentially to preserve seat ordering.
        const ok = await act('desks', { target: row.value, index: row.i });
        if (!ok) return;
      }
      setDraft({});
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="rs-scroll rs-stack">
      {rows.map(({ i, value, duplicateOf }) => (
        <div className={'rs-line rs-seatrow' + (duplicateOf !== undefined ? ' dup' : '')} key={i}>
          <span className="rs-seatnum" title={`Desk ${i + 1}`}>
            {i + 1}
          </span>
          <Combobox
            className="rs-grow min-w-0"
            size="sm"
            searchable
            searchPlaceholder="Search people and assistants…"
            value={value}
            options={options}
            onChange={(v) => setDraft((prev) => ({ ...prev, [i]: v }))}
            title={`Who sits at desk ${i + 1}`}
          />
          {duplicateOf !== undefined && (
            <span
              className="rs-dup"
              title={`Desk ${duplicateOf} already seats this resident. One resident holds one desk, so this one stays empty.`}
            >
              desk {duplicateOf}
            </span>
          )}
        </div>
      ))}
      <p className="rs-note">
        {info.kind === 'GENERAL'
          ? 'General office: you may seat any agent, assistant or user.'
          : 'Private rooms have their own seats, managed by their owner.'}
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="rs-line">
        <button title="Fill empty desks with whoever is around" disabled={saving} onClick={() => void act('auto')}>
          Auto seat
        </button>
        {hasDefaults && (
          <button
            type="button"
            title="Restore the working area's default seats"
            disabled={saving}
            onClick={() => setConfirmReset(true)}
          >
            Reset
          </button>
        )}
      </div>
      <div className="rs-line">
        <span className="rs-grow" />
        <button disabled={saving || !changed.length} onClick={() => setDraft({})}>
          Cancel
        </button>
        <button className="primary" disabled={saving || !changed.length} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save seats'}
        </button>
      </div>
      {confirmReset && (
        <ConfirmDialog
          title="Reset seats?"
          message="Replace the current seat assignments with this room's default seats?"
          confirmText="Reset seats"
          variant="danger"
          onNo={() => setConfirmReset(false)}
          onYes={async () => {
            setDraft({});
            await act('reset');
          }}
        />
      )}
    </div>
  );
}
function People({
  info,
  act,
  local,
  onChat,
}: {
  info: Info;
  act: Act;
  local: boolean;
  onChat: (target: RoomTarget) => void;
}) {
  const [name, title] = useState(''),
    [code, invite] = useState(''),
    [error, fail] = useState(''),
    [query, setQuery] = useState('');
  const s = info.state;
  const q = query.trim().toLowerCase();

  // Map global desk index -> { floor (1-based), desk (1-based) } from layout JSON.
  const deskInfoById = useMemo(() => {
    type SceneLike = { agentSlots?: unknown[]; upperFloors?: SceneLike[] };
    const slotToLoc = new Map<string, { floor: number; desk: number }>();
    try {
      const parsed = JSON.parse(info.layout) as SceneLike[];
      const roots = Array.isArray(parsed) && parsed.length > 0 ? parsed : [buildOffice(10) as unknown as SceneLike];
      const flat: SceneLike[] = [];
      const walk = (node: SceneLike) => {
        flat.push(node);
        for (const up of node.upperFloors ?? []) walk(up);
      };
      for (const r of roots) walk(r);
      let idx = 0;
      flat.forEach((f, floorIdx) => {
        const len = f.agentSlots?.length ?? 0;
        for (let i = 0; i < len; i++) {
          slotToLoc.set(String(idx), { floor: floorIdx + 1, desk: idx + 1 });
          idx++;
        }
      });
    } catch {
      /* ignore malformed layout */
    }
    const byResident = new Map<string, { floor: number; desk: number }>();
    for (const [deskIdx, residentId] of Object.entries(s.desks)) {
      const loc = slotToLoc.get(deskIdx);
      if (residentId && loc && !byResident.has(residentId)) {
        byResident.set(residentId, loc);
      }
    }
    return byResident;
  }, [info.layout, s.desks]);

  const busySet = useMemo(() => new Set(info.busy ?? []), [info.busy]);

  const memberIds = useMemo(
    () =>
      sortedCopy(
        Object.keys(s.members).filter((id) => {
          const userName = info.users[id];
          if (!userName) return false;
          if (!q) return true;
          return userName.toLowerCase().includes(q) || s.members[id].toLowerCase().includes(q);
        }),
        (a, b) => Number(!!info.online[b]) - Number(!!info.online[a]),
      ),
    [s.members, info.users, info.online, q],
  );

  const assistants = useMemo(
    () =>
      sortedCopy(
        info.assistants.filter((a) => {
          if (!q) return true;
          return a.name.toLowerCase().includes(q) || a.code.toLowerCase().includes(q);
        }),
        (a, b) => {
          const ab = Number(busySet.has(a.code) || busySet.has(a.id));
          const bb = Number(busySet.has(b.code) || busySet.has(b.id));
          if (bb !== ab) return bb - ab;
          const as = Number(deskInfoById.has(a.id));
          const bs = Number(deskInfoById.has(b.id));
          if (bs !== as) return bs - as;
          return a.name.localeCompare(b.name);
        },
      ),
    [info.assistants, busySet, deskInfoById, q],
  );

  const candidates = Object.entries(info.users).filter(([id]) => !id.includes(':') && !s.members[id]);
  async function ticket() {
    try {
      fail('');
      const data = await call<{ code: string }>('ticket', {
        room: info.kind === 'GENERAL' ? undefined : info.id,
        name,
      });
      invite(data.code);
    } catch (e) {
      fail(String(e));
    }
  }
  return (
    <div className="rs-scroll rs-stack rs-tools rs-people">
      <div className="rs-line rs-search">
        <Search />
        <input
          aria-label="Search users or assistants"
          placeholder="Search users or assistants…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && <button type="button" aria-label="Clear search" onClick={() => setQuery('')}><X /></button>}
      </div>

      <h3><Users /> Users <span>{memberIds.length}</span></h3>
      {memberIds.length === 0 && <small>No users match your search.</small>}
      {memberIds.map((id) => {
        const userName = info.users[id];
        if (!userName) return null;
        const presence = info.online[id];
        const liveFloor = typeof presence?.floor === 'number' ? presence.floor + 1 : null;
        const deskLoc = deskInfoById.get(id);
        const floorText = liveFloor
          ? `Floor ${liveFloor}`
          : deskLoc
            ? `Floor ${deskLoc.floor} · Desk ${deskLoc.desk}`
            : null;
        const statusParts = [
          presence?.tab ?? 'Offline',
          ...(floorText ? [floorText] : []),
        ];
        return (
          <div className="rs-stack rs-member" key={id}>
            <div className="rs-line">
              <Resident palette={presence?.palette ?? info.palettes?.[id]} name={userName} />
              <span className="rs-grow">
                <strong>
                  {userName}
                  {id === info.me ? ' (you)' : ''}
                  {id === info.owner || s.members[id] === 'CO_HOST' ? (
                    <span
                      className="rs-role"
                      title={
                        id === info.owner
                          ? 'Room owner'
                          : 'Runs this room with the owner: seats, people, music, voice and the Cinema screen. Deleting the room and its visibility stay with the owner.'
                      }
                    >
                      {id === info.owner ? 'Host' : 'Co-host'}
                    </span>
                  ) : null}
                </strong>
                <small>{statusParts.join(' · ')}</small>
              </span>
              {presence && <i title="Online" />}
              {id !== info.me && (
                <button
                  title={`Chat with ${userName}`}
                  onClick={() => onChat({ kind: 'user', id })}
                >
                  <MessageSquare /> Chat
                </button>
              )}
            </div>
            {info.manage && id !== info.owner && id !== info.me && (
              <div className="rs-line">
                {info.admin && (
                  <button
                    title={
                      s.members[id] === 'CO_HOST'
                        ? 'Take the co-host role back'
                        : 'Let them run this room with you'
                    }
                    onClick={() => {
                      const making = s.members[id] !== 'CO_HOST';
                      const msg = making
                        ? `Make ${userName} a co-host?\n\nThey will run this room with you: seat people, invite and remove members, rename it, control the shared music player, broadcast their PC sound, end the voice call and choose the Cinema screen. Deleting the room, its visibility and password, its layout and appointing other co-hosts stay with you.`
                        : `Remove ${userName} as co-host?\n\nThey stay a member of the room, but lose the manager powers: seating, inviting and removing people, the music player, the voice call and the Cinema screen.`;
                      if (window.confirm(msg)) {
                        void act('role', { target: id, cohost: making });
                      }
                    }}
                  >
                    {s.members[id] === 'CO_HOST' ? 'Remove co-host' : 'Make co-host'}
                  </button>
                )}
                {info.kind === 'NORMAL' && (
                  <button className="rs-danger" onClick={() => act('kick', { target: id })}>Remove</button>
                )}
              </div>
            )}
          </div>
        );
      })}

      <h3><Bot /> Assistants <span>{assistants.length}</span></h3>
      {assistants.length === 0 && <small>{q ? 'No assistants match your search.' : 'No assistants in this room.'}</small>}
      {assistants.map((a) => {
        const isBusy = busySet.has(a.code) || busySet.has(a.id);
        const presence = info.online[a.id];
        const liveFloor = typeof presence?.floor === 'number' ? presence.floor + 1 : null;
        const deskLoc = deskInfoById.get(a.id);
        const floorText = liveFloor
          ? `Floor ${liveFloor}`
          : deskLoc
            ? `Floor ${deskLoc.floor} · Desk ${deskLoc.desk}`
            : null;
        const stateText = isBusy ? 'Busy' : deskLoc ? 'Idle at desk' : 'Available';
        const canChat = a.canChat !== false;
        const statusParts = [
          `@${a.code}`,
          canChat ? stateText : 'View only',
          ...(floorText ? [floorText] : []),
        ];
        return (
          <div className="rs-line rs-member" key={a.id}>
            <Resident palette={presence?.palette ?? info.palettes?.[a.id]} name={a.name} />
            <span className="rs-grow">
              <strong>{a.name}</strong>
              <small>{statusParts.join(' · ')}</small>
            </span>
            <i
              title={isBusy ? 'Busy replying' : deskLoc ? 'Seated in room' : 'Available'}
              style={{
                background: isBusy
                  ? '#f59e0b'
                  : deskLoc || presence
                    ? '#22c55e'
                    : 'var(--text-dim)',
              }}
            />
            {canChat && (
              <button
                title={`Chat with ${a.name}`}
                onClick={() => onChat({ kind: 'assistant', id: a.id, code: a.code })}
              >
                <MessageSquare /> Chat
              </button>
            )}
          </div>
        );
      })}
      {info.manage && info.kind === 'NORMAL' && candidates.length > 0 && (
        <>
          <h3><UserPlus /> Invite people</h3>
          {candidates.map(([k, v]) => (
              <div key={k} className="rs-line">
                <span className="rs-grow">{v}</span>
                <button onClick={() => act(s.invites[k] ? 'cancel' : 'invite', { target: k })}>
                  {s.invites[k] ? 'Cancel' : 'Invite'}
                </button>
              </div>
            ))}
        </>
      )}
      {info.admin && local && info.kind !== 'TEAM' && (
        <section className="rs-stack rs-section">
          <h3><UserPlus /> Invite a new desktop</h3>
          <small>In Host mode, generate a one-time code. The guest has 30 minutes to enter it in General.</small>
          <input
            value={name}
            placeholder="Display name"
            onChange={(e) => {
              title(e.target.value);
              invite('');
            }}
          />
          {code ? (
            <>
              <textarea readOnly value={code} />
              <button className="rs-action" onClick={() => navigator.clipboard.writeText(code).catch((e) => fail(String(e)))}>
                <Copy /> Copy invitation
              </button>
            </>
          ) : (
            <button className="rs-action" disabled={!name.trim()} onClick={ticket}>
              <UserPlus /> Generate invitation
            </button>
          )}
          {error && <small role="alert">{error}</small>}
        </section>
      )}
    </div>
  );
}
function Manage({ info, act, areas, local }: { info: Info; act: Act; areas: Area[]; local: boolean }) {
  const general = info.kind === 'GENERAL',
    team = info.kind === 'TEAM';
  const [name, title] = useState(info.name),
    [access, set] = useState(info.access),
    [password, pass] = useState(''),
    [ids, select] = useState<string[]>(info.state.areas || []),
    [confirm, ask] = useState('');
  return (
    <div className="rs-scroll rs-stack rs-tools rs-manage">
      {info.manage && (
        <>
          {!general && (
            <section className="rs-stack rs-section">
              <h3><Settings2 /> Room name</h3>
              <div className="rs-line">
                <input aria-label="Room name" value={name} onChange={(e) => title(e.target.value)} />
                <button className="rs-action" disabled={!name.trim() || name === info.name} onClick={() => act('rename', { name })}>
                  <Check /> Save
                </button>
              </div>
            </section>
          )}
          {info.admin && !team && !general && (
            <section className="rs-stack rs-section">
              <h3><Shield /> Access</h3>
              <Access value={access} set={set} pass={password} setPass={pass} />
              <button className="rs-action" onClick={() => act('access', { access, password })}><Check /> Save access</button>
            </section>
          )}
          <section className="rs-stack rs-section">
            <div className="rs-line">
              <h3 className="rs-grow"><Volume2 /> Audio &amp; sharing</h3>
              {team ? (
                <small>Managed in Team settings</small>
              ) : (
                <button role="switch" aria-checked={info.audio} aria-label="Audio and screen sharing"
                  onClick={() => act('audio', { enabled: !info.audio })}>
                  {info.audio ? 'On' : 'Off'} <span />
                </button>
              )}
            </div>
            {info.audio ? (
              <div className="rs-stack">
                <small>Music control</small>
                <Combobox
                  size="sm"
                  className="w-full"
                  value={info.state.dj}
                  options={[
                    { value: '', label: 'Everyone' },
                    ...Object.keys(info.state.members).map((k) => ({
                      value: k,
                      label: `DJ · ${info.users[k] ?? k}`,
                    })),
                  ]}
                  onChange={(v) => act('dj', { target: v })}
                  title="Who controls the music"
                />
              </div>
            ) : <small>Enable audio to use voice, music and screen sharing.</small>}
          </section>
          <section className="rs-stack rs-section">
            <h3><Building2 /> Working area</h3>
            {info.admin && local && (
              <>
                <LayoutPicker
                  ids={ids}
                  select={select}
                  areas={areas.filter((a) => a.type === (general ? 'GENERAL' : 'PRIVATE'))}
                />
                <button className="rs-action" onClick={() => ask('layout')}><LayoutGrid /> Replace layout</button>
              </>
            )}
            <small>Use Seats in the room header to assign desks.</small>
            <div className="rs-line">
              <button onClick={() => act('auto')}><Armchair /> Auto-seat</button>
              <button onClick={() => ask('reset')}><RotateCcw /> Reset seats</button>
            </div>
          </section>
        </>
      )}
      {info.admin && !general && (
        <section className="rs-stack rs-section">
          <button onClick={() => act('archive')}>
            <Archive /> Archive room
          </button>
          <button className="rs-danger" onClick={() => ask('delete')}>
            <Trash2 /> Delete room
          </button>
        </section>
      )}
      {info.admin && general && (
        <section className="rs-stack rs-section">
          <button onClick={() => act('archive')}>
            <EyeOff /> Hide room
          </button>
          <small>
            General is the shared office for everyone. It can be hidden or have audio disabled, but it
            cannot be deleted. Restore it anytime from Archived rooms.
          </small>
        </section>
      )}
      {!info.admin && !general && !team && <button className="rs-danger" onClick={() => ask('leave')}>Leave room</button>}
      {confirm && (
        <div className="rs-stack rs-section rs-confirm">
          <p>
            {confirm === 'layout' || confirm === 'reset'
              ? 'Replace current seat assignments?'
              : confirm === 'delete'
                ? 'Permanently delete this room?'
                : 'Leave the room?'}
          </p>
          <div className="rs-line">
            <button onClick={() => ask('')}>Cancel</button>
            <button
              className={confirm === 'delete' || confirm === 'leave' ? 'rs-danger' : 'rs-action'}
              onClick={() => {
                void act(confirm, { areas: ids });
                ask('');
              }}
            >
              Confirm
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
