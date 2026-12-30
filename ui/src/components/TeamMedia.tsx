import { useKeyedState } from '../lib/use-keyed-state';
import { chunkOffsets, forEachSerial } from '../lib/serial';
import { useCommittedRef } from '../lib/use-committed-ref';
import { useRealtimeWork } from '../lib/performance-mode';
import {createContext,useCallback,useContext,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {ListPlus,Heart} from 'lucide-react';
import {inspectMusic,type MusicInfo} from '../lib/music-files';
import {MusicOutput,enableAudio,useMix} from '../lib/music-mixer';
import {Queue, Playlists, Mixer, FocusPanel, useFocusSession, type Social} from './MusicTools';
import type {PresenceSnapshot} from '../lib/api';
import { defaultTrack, defaultTracks } from './room-audio-defaults';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MediaDrawer } from './MediaDrawer';
import { Shuffle, Tag, Trash2, Upload, Info, Volume2, VolumeX, Music2, Download, X, Play, Pause, SkipForward, SkipBack, Repeat, Repeat1, Loader2 } from 'lucide-react';
import { req, getApiBase, vcoreApi } from '../lib/api';
import { interceptDownloadClick, saveUrlDownload } from '../lib/downloads';
import { bindAudioOutput } from '../lib/audio-devices';

function call<T>(team: string, op: 'music' | 'asset', cmd: string, data = {}) {
  return req<T>('/api/channels/' + team + '/action', {
    method: 'POST',
    body: JSON.stringify({ op, cmd, ...data }),
  });
}
export async function uploadAsset(team: string, file: File, music = false, global = false) {
  const name = file.name.replace(/[[\]\\/:]/g, '_');
  const op = music ? 'music' : 'asset';
  const { id } = await call<{ id: string }>(team, op, 'begin', { name, mime: file.type, global, ...(music ? await inspectMusic(file) : {}) });
  try {
    const partSize = 1024 * 1024;
    await forEachSerial(chunkOffsets(file.size, partSize), async offset => {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener('error', () => reject(reader.error));
        reader.addEventListener('load', () => resolve(String(reader.result).split(',')[1]));
        reader.readAsDataURL(file.slice(offset, offset + partSize));
      });
      await call(team, op, 'append', { id, offset, data });
    });
    await call(team, op, 'finish', { id, offset: file.size });
  } catch (e) {
    await call(team, op, 'abort', { id }).catch(() => {});
    throw e;
  }
  return '[Team file: ' + id + '|' + name + ']';
}
async function load(team: string, id: string, music: boolean) {
  const op = music ? 'music' : 'asset';
  const [meta, { token }] = await Promise.all([
    call<{ name: string; mime: string }>(team, op, 'stat', { id }),
    vcoreApi.getPreviewToken(team),
  ]);
  const url =
    getApiBase() +
    '/api/channels/media/' +
    encodeURIComponent(token) +
    '/' +
    op +
    '/' +
    encodeURIComponent(id);
  const type =
    music || /^image\/(png|jpeg|gif|webp)$/.test(meta.mime) ? meta.mime : 'application/octet-stream';
  return { url, type, name: meta.name };
}
export function TeamFile({ team, id, label }: { team: string; id: string; label: string }) {
  const [file, set] = useState<Awaited<ReturnType<typeof load>>>(),
    [error, fail] = useState(''),
    [busy, lock] = useState(false);
  if (file)
    return (
      <a
        className="inline-flex flex-col gap-1 text-blue-500"
        download={file.name}
        href={file.url}
        onClick={(e) => {
          interceptDownloadClick(e, file.url, file.name);
        }}
      >
        {file.type.startsWith('image/') && (
          <img className="max-h-52 rounded-lg" src={file.url} alt={file.name} />
        )}
        Download {file.name}
      </a>
    );
  return (
    <button
      className="inline-flex items-center gap-2 border rounded-lg px-3 py-2"
      disabled={busy}
      onClick={async () => {
        lock(true);
        try {
          const result = await load(team, id, false);
          set(result);
          if (!result.type.startsWith('image/')) {
            void saveUrlDownload(result.url, result.name);
          }
        } catch (e) {
          fail(String(e));
        } finally {
          lock(false);
        }
      }}
    >
      <Download size={14} />
      {busy ? 'Loading…' : label} {error}
    </button>
  );
}
const moods = ['focus', 'calm', 'upbeat', 'acoustic', 'piano', 'lounge'];
const playlists = ['all', 'uploads', ...moods];
const displayMood = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

type DefaultsStatus = {
  running: boolean;
  total: number;
  done: number;
  imported: number;
  skipped: number;
  failed: number;
  current: string | null;
  error: string | null;
  finished: boolean;
};
type Player = {
  social?:Social; metadata?: Record<string,MusicInfo>;
  moods?: Record<string, string>;
  shuffle?: boolean;
  playlist?: string;
  globalIds?: string[];
  canPublish?: boolean;
  control?: boolean;
  repeat?: string;
  id: string | null;
  anchor: number;
  playing: boolean;
  position: number;
  tracks: [string, string, string][];
  defaults?: DefaultsStatus;
};
type MusicProps = {team:string; member:string; owner:boolean; rail?:boolean};
type Host={user?:string; notify?:(p:PresenceSnapshot)=>void};
const MusicContext=createContext<((props:MusicProps)=>void)|null>(null);
export function MusicProvider({children,user,notify}:Host & {children:ReactNode}) {
  const [session,set]=useKeyedState<(MusicProps & {user?:string;nonce:number}) | undefined>(user, undefined);
  const launch = useCallback((props: MusicProps) => {
    set(prev => ({ ...props, user, nonce: (prev?.nonce ?? 0) + 1 }));
  }, [user, set]);
  return <MusicContext.Provider value={launch}>
    {children}
    {session && session.user===user && <MusicPlayer key={JSON.stringify([user,session.team,session.member])} {...session} notify={notify}/>}
  </MusicContext.Provider>;
}
export function TeamMusic(props: MusicProps) {
  const launch=useContext(MusicContext);
  const [nonce,bump]=useState(0);
  const open=()=>{enableAudio(); if(launch) launch(props); else bump(n=>n+1);};
  useEffect(()=>{
    function jukebox(e:Event){if((e as CustomEvent).detail===props.team)open();}
    window.addEventListener('vcore-jukebox',jukebox);
    return ()=>window.removeEventListener('vcore-jukebox',jukebox);
  });
  return <><button onClick={open} aria-label="Music" title="Music"
    className={props.rail?'relative p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)]':undefined}>
    <Music2 size={15}/>{!props.rail && 'Music'}</button>
    {!launch && nonce>0 && <MusicPlayer key={props.team} {...props} nonce={nonce}/>}</>;
}
function saved(key:string):string[]{
  try {const v=JSON.parse(localStorage.getItem(key)||'[]');return Array.isArray(v)?v:[];}catch{return [];}
}

function stamp(value: number) {
  return Math.floor(value / 60) + ':' + String(Math.floor(value % 60)).padStart(2, '0');
}

function MusicPlayer({team, member, owner, nonce,user,notify}: MusicProps & Host & {nonce:number}) {
  const pref = 'vcore.music.' + team + '.' + member;
  const personalKey=pref+'.'+(user||'local');
  const [output]=useState(()=>new MusicOutput());
  const [mix]=useMix();
  const [page,tab]=useState('Library');
  const [view,filterBy]=useState('All tracks');
  const [liked,like]=useState(()=>saved(personalKey+'.liked'));
  const [recent,record]=useState(()=>saved(personalKey+'.recent'));
  const [bulk,select]=useState<string[]|null>(null);
  const [confirm,ask]=useState(false);
  const [cover,art]=useState('');
  const [volume, setVolume] = useState(() => Number(localStorage.getItem(pref+'.volume') ?? 80));
  const [muted, mute] = useState(() => localStorage.getItem(pref+'.mute') === 'true');
  const [global, scope] = useState(false);
  const [query, search] = useState('');
  const [editing, edit] = useState<{id: string; action: 'mood' | 'remove'} | null>(null);
  const [filters, setFilters] = useState(() => ({
    global: localStorage.getItem(pref + '.globalMood') || 'all',
    custom: localStorage.getItem(pref + '.customMood') || 'all',
  }));
  const input = useRef<HTMLInputElement>(null);
  const [progress, report] = useState('');
  const [state, set] = useState<Player>(),
    [open, show] = useState(false),
    [joined, join] = useState(false),
    [error, fail] = useState(''),
    [time, clock] = useState(0),
    [duration, length] = useState(0),
    [busy, lock] = useState(false);
  const [seek, setSeek] = useState<number | null>(null);
  const social=state?.social;
  const timer=useFocusSession(social,user,notify);
  const mount=useRef<HTMLDivElement>(null);
  const advance=useRef((_early:boolean)=>{});
  const audio = useRef<HTMLAudioElement|null>(null),
    seq = useRef(0),
    target = useRef({ pos: 0, at: 0, play: false });
  useEffect(() => {
    output.volume(volume/100,muted);
    localStorage.setItem(pref+'.volume', String(volume));
    localStorage.setItem(pref+'.mute', String(muted));
  }, [volume, muted, pref, output]);
  const [prevNonce, setPrevNonce] = useState(nonce);
  if (prevNonce !== nonce) {
    setPrevNonce(nonce);
    show(true);
  }
  useEffect(()=>{localStorage.setItem(personalKey+'.liked',JSON.stringify(liked));},[liked, personalKey]);
  const recentKey = `${state?.id ?? ''}|${state?.playing ? 1 : 0}|${joined ? 1 : 0}`;
  const [prevRecentKey, setPrevRecentKey] = useState(recentKey);
  if (prevRecentKey !== recentKey) {
    setPrevRecentKey(recentKey);
    const id = state?.id;
    if (joined && id && state?.playing) record(prev => [id, ...prev.filter(k => k !== id)].slice(0, 40));
  }
  useEffect(()=>{localStorage.setItem(personalKey+'.recent',JSON.stringify(recent));},[recent, personalKey]);
  const coverId = state?.id && state.metadata?.[state.id]?.cover ? state.id : null;
  const [prevCoverId, setPrevCoverId] = useState(coverId);
  if (prevCoverId !== coverId) {
    setPrevCoverId(coverId);
    art('');
  }
  useEffect(()=>{
    let active=true;
    const id = coverId;
    if(id) void call<{image:string}>(team,'music','cover',{id}).then(v=>{if(active)art(v.image);}).catch(()=>{});
    return ()=>{active=false;};
  },[coverId, team]);
  const ids = new Set(state?.globalIds);
  const custom = team.startsWith('studio~') ? 'Room' : 'Team';
  const titleOf = (id: string, name: string) => state?.metadata?.[id]?.title || (ids.has(id) && defaultTrack(name)?.title) || name;
  const library = state?.tracks.filter(([id]) => ids.has(id) === global) ?? [];
  const imported = new Set(state?.tracks.flatMap(([id,name])=>{
    const track = ids.has(id) && defaultTrack(name);
    return track ? [track.file] : [];
  }));
  const scopeKey = global ? 'global' : 'custom';
  useRealtimeWork(!!(joined && state?.playing));
  const filter = library.length && playlists.includes(filters[scopeKey]) ? filters[scopeKey] : 'all';
  const canImport = Boolean(state?.canPublish && ids.size === 0);
  function chooseFilter(value: string) {
    setFilters(prev => ({...prev, [scopeKey]: value}));
    localStorage.setItem(pref + '.' + scopeKey + 'Mood', value);
    edit(null);
  }
  function moodOf(id: string, name: string) {
    return state?.moods?.[id] || (ids.has(id) && defaultTrack(name)?.mood) || '';
  }
  function matches([id, name]: Player['tracks'][number], playlist: string) {
    if (playlist === 'all') return true;
    if (playlist === 'uploads') return !ids.has(id) || !defaultTrack(name);
    const mood = moodOf(id, name);
    // Like the web dock, untagged uploads are available in every mood.
    return !mood || mood === playlist;
  }
  const visiblePlaylist = library.filter(track => matches(track, filter));
  const tracks = visiblePlaylist.filter(([id, name]) =>
    (view==='All tracks'||(view==='Liked'?liked:recent).includes(id)) &&
    [name,titleOf(id,name),...Object.values(state?.metadata?.[id]||{})].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  if(view==='Recent')tracks.sort(([a],[b])=>recent.indexOf(a)-recent.indexOf(b));
  const [prevGlobal, setPrevGlobal] = useState(global);
  if (prevGlobal !== global) {
    setPrevGlobal(global);
    select(null);
    ask(false);
    filterBy('All tracks');
  }
  async function applyBulk(cmd:string,mood=''){
    lock(true);
    try { await forEachSerial(bulk ?? [], async id => { await refresh(cmd, { id, mood }); }); }
    finally {select(null);ask(false);lock(false);}
  }
  async function downloadDefaults() {
    if (busy || !canImport || !state?.control || state.defaults?.running) return;
    chooseFilter('all');
    search('');
    lock(true);
    fail('');
    try {
      report('Starting default songs download...');
      await call(team, 'music', 'download_defaults');
      await refresh();
    } catch (e) {
      fail(String(e));
      report('');
    } finally {
      lock(false);
    }
  }
  const defaultsStarted = useRef(false);
  useEffect(() => {
    const d = state?.defaults;
    if (!d) return;
    if (d.running) {
      defaultsStarted.current = true;
      const msg =
        `Downloading default songs ${Math.min(d.done + 1, d.total)}/${d.total}` +
        (d.current ? ` - ${d.current}` : '') +
        '...';
      const t = window.setTimeout(() => report(msg), 0);
      return () => window.clearTimeout(t);
    } else if (defaultsStarted.current) {
      defaultsStarted.current = false;
      const t = window.setTimeout(() => {
        if (d.failed > 0) {
          fail(d.error || 'Some default songs could not be downloaded.');
          report(`Downloaded ${d.imported}, skipped ${d.skipped}, failed ${d.failed}.`);
        } else {
          report(`Downloaded ${d.imported} default songs${d.skipped ? ` (${d.skipped} already present)` : ''}.`);
        }
      }, 0);
      return () => window.clearTimeout(t);
    }
  }, [state?.defaults]);
  const current = state?.tracks.find((t) => t[0] === state.id);
  const [prevTrackId, setPrevTrackId] = useState(state?.id);
  if (prevTrackId !== state?.id) {
    setPrevTrackId(state?.id);
    setSeek(null);
    clock(state?.position || 0);
  }
  const writing=useRef(0);
  const listening = useCommittedRef(joined);
  async function refresh(cmd = 'state', data = {}) {
    if(cmd==='state' && writing.current)return;
    if(cmd!=='state') writing.current++;

    const n = ++seq.current;
    try {
      const nextPlayer = await call<Player>(team, 'music', cmd, {...data,listening:listening.current});
      if (seq.current !== n) return;
      set(nextPlayer);
      target.current = { pos: nextPlayer.position, at: performance.now(), play: nextPlayer.playing };
      if (!listening.current) clock(nextPlayer.position);
    } catch (e) {
      if (seq.current !== n) return;
      if(cmd==='set' && String(e).includes('playback changed'))return;
      fail(String(e));
      if (cmd === 'state') {
        audio.current?.pause();
        join(false);
      }
    } finally {if(cmd!=='state')writing.current--;}
  }
  useEffect(()=>{
    if(!joined)return;
    return ()=>{void call(team,'music','state',{listening:false}).catch(()=>{});};
  },[joined,team]);
  const refreshRef = useCommittedRef(refresh);
  useEffect(() => {
    if (!open && !joined && !timer.opted) return;
    let active = true,
      pollId: number;
    async function poll() {
      await refreshRef.current();
      if (active) pollId = window.setTimeout(poll, 1600);
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(pollId);
    };
  }, [team, open, joined, timer.opted, refreshRef]);
  function sync() {
    const el = audio.current,
      t = target.current;
    if (!el || !el.readyState || !Number.isFinite(el.duration)) return;
    const position = t.pos + (t.play ? (performance.now() - t.at) / 1000 : 0);
    if (Math.abs(position - el.currentTime) > (t.play ? 1 : 0.1))
      el.currentTime = Math.min(position, el.duration);
    if (!t.play) el.pause();
    else if (el.paused && !el.ended) void el.play().catch(() => fail('Click Listen to enable playback.'));
  }
  const currentId = current?.[0];
  const audioTrackKey = `${joined ? 1 : 0}|${currentId ?? ''}`;
  const [prevAudioTrackKey, setPrevAudioTrackKey] = useState(audioTrackKey);
  if (prevAudioTrackKey !== audioTrackKey) {
    setPrevAudioTrackKey(audioTrackKey);
    if (joined && currentId) length(0);
  }
  useEffect(() => {
    if (!joined || !currentId) {output.clearTail();return;}
    const el=new Audio();
    const events = new AbortController();
    el.dataset.music='true';
    el.crossOrigin='anonymous';
    const unbindOutput = bindAudioOutput(el);
    let live=true;
    void load(team,currentId,true).then(f=>{
      if(!live)return;
      audio.current=el;
      mount.current?.append(el);
      output.attach(el);
      el.addEventListener('loadedmetadata', ()=>{length(el.duration);sync();}, { signal: events.signal });
      el.addEventListener('timeupdate', ()=>{clock(el.currentTime);advance.current(true);}, { signal: events.signal });
      el.addEventListener('ended', ()=>advance.current(false), { signal: events.signal });
      el.addEventListener('error', ()=>{fail('Audio format not supported.');join(false);}, { signal: events.signal });
      el.src=f.url;
      el.load();
    }).catch(e=>{if(live){fail(String(e));join(false);}});
    return ()=>{
      live=false;
      unbindOutput();
      audio.current=null;
      events.abort();
      output.release(true);
    };
  }, [joined, currentId, team, output]);
  useEffect(()=>()=>output.release(false),[output]);
  useEffect(() => {
    if(!state?.playing)output.clearTail();
    if (joined) {
      sync();
      if(audio.current?.ended && state?.playing)advance.current(false);
    }
  }, [state, joined, output]);
  function setTrack(id: string, playing: boolean, position = 0, playlist = state?.playlist ?? "all") {
    fail('');
    void refresh('set', { id, playing, position, playlist, anchor: state?.anchor ?? 0 });
  }
  const setTrackRef = useCommittedRef(setTrack);
  const canSeek = state?.control !== false;
  const playing = !!state?.playing;
  useEffect(() => {
    if (seek === null || !currentId || !canSeek) return;
    const loadTimer = setTimeout(() => {
      setTrackRef.current(currentId, playing, seek);
      setSeek(null);
    }, 220);
    return () => clearTimeout(loadTimer);
  }, [seek, currentId, playing, canSeek, setTrackRef]);
  function dequeue(id:string){join(true);void refresh('dequeue',{id,anchor:state?.anchor});}
  function next(delta = 1, ended = false,early=false) {
    if (!state?.control || !current) return;
    const activeGlobal = ids.has(current[0]);
    const first=social?.queue.find(q=>q.approved);
    if(first && delta===1 && !(ended && state.repeat==='one')){
      if(!early || first.id!==current[0])dequeue(first.id);
      return;
    }
    const customList=social?.lists[state.playlist||''];
    const playlist = customList ? state.playlist! : !ended && activeGlobal === global ? filter : state.playlist ?? 'all';
    const list = customList ? customList.tracks.flatMap(id=>state.tracks.filter(t=>t[0]===id)) : state.tracks.filter(track => ids.has(track[0]) === activeGlobal && matches(track, playlist));
    const index = list.indexOf(current);
    let track: Player['tracks'][number] | undefined;
    if (ended && state.repeat === 'one') {
      track = current;
    } else if (delta === 1 && state.shuffle && list.some(t => t !== current)) {
      const pool = list.filter(t => t !== current);
      track = pool[Math.floor(Math.random() * pool.length)];
    } else if (list.length) {
      const base = index !== -1 ? index : delta === 1 ? -1 : 0;
      const at = base + delta;
      track = !ended || state.repeat === 'all' ? list[(at + list.length) % list.length] : list[at];
    }
    if(early && (!track || track===current))return;
    setTrack(track?.[0] ?? current[0], !!track, 0, playlist);
  }
  const advanced=useRef<number|undefined>(undefined);
  useLayoutEffect(() => {
    advance.current=early=>{
      const el=audio.current;
      if(!state?.playing || !state.control || !el || writing.current)return;
      if(early && (!mix.fade || el.paused || el.duration<=mix.fade*2 || el.duration-el.currentTime>mix.fade || advanced.current===state.anchor))return;
      advanced.current=state.anchor;
      next(1,true,early);
    };
  });

  const title=(id:string)=>titleOf(id,state?.tracks.find(t=>t[0]===id)?.[1]||'Unavailable');
  const info=current && state?.metadata?.[current[0]];
  const heading=current?title(current[0]):'Choose a track';
  const badge=<div className="vm-art">{cover?<img src={cover} alt=""/>:<Music2 size={20}/>}</div>;
  const actions=social && {social,send:refresh,title,dequeue,control:!!state?.control,play:(id:string,list:string)=>{join(true);setTrack(id,true,0,list);}};
  const slot=document.getElementById('vc-mini-slot');
  const mini=<div className={'vm-mini'+(slot?'':' vm-float')}>
    <button className="vm-open" title="Open music" onClick={()=>show(true)}>{badge}<span className="min-w-0 flex-1 text-left">
      <strong className="block truncate">{heading}</strong><small className="block truncate">{timer.label||info?.artist||custom+' audio'}</small></span></button>
    <button title="Leave music" onClick={()=>{join(false);timer.opt(false);timer.start(null);}}><X size={14}/></button>
    {joined && <div className="vc-row col-span-2">
      <button title={state?.playing?'Pause for everyone':'Play for everyone'} disabled={!current||!state?.control}
        onClick={()=>current && setTrack(current[0],!state?.playing,time)}>{state?.playing?<Pause size={15}/>:<Play size={15}/>}</button>
      <button title="Next track" disabled={!current||!state?.control} onClick={()=>next()}><SkipForward size={15}/></button>
      <button title="Mute music" onClick={()=>mute(!muted)}>{muted?<VolumeX size={14}/>:<Volume2 size={14}/>}</button>
      <input className="min-w-0 flex-1" type="range" aria-label="Local volume" value={volume} onChange={e=>{setVolume(+e.target.value);mute(false);}}/>
    </div>}
    {!!duration && joined && <progress className="col-span-2" max={duration} value={time}/>}
  </div>;
  return (
    <>
      <div hidden ref={mount}/>
      {!open && (joined || timer.opted) && createPortal(mini,slot||document.body)}
      {open && (
        <MediaDrawer title="Music" icon={<Music2 size={19}/>} close={() => {edit(null); show(false);}}>
          <section className="vc-card space-y-3">
            <div className="vc-row">
              {badge}
              <div className="min-w-0 flex-1">
                <small>{current ? (ids.has(current[0]) ? 'Global' : custom) + (state?.playing ? ' · Playing' : ' · Paused') : 'Now playing'}</small>
                <div className="truncate font-semibold" title={current?.[1]}>{heading}</div>
                <small className="block truncate">{[info?.artist,info?.album,social && social.listeners.length+' listening'].filter(Boolean).join(' · ')}</small>
              </div>
              <button className="vc-primary" onClick={() => { enableAudio(); fail(''); join(!joined); }}>
                {joined ? 'Leave' : 'Listen'}
              </button>
            </div>
            {joined && current && Number.isFinite(duration) && duration > 0 && (
              <div className="vc-row tabular-nums">
                <small>{stamp(seek ?? time)}</small>
                <input aria-label="Seek for everyone" disabled={!state?.control} className="flex-1"
                  type="range" max={duration} value={seek ?? time} onChange={e => setSeek(Number(e.target.value))}/>
                <small>{stamp(duration)}</small>
              </div>
            )}
            <div className="vc-row justify-center">
              <button aria-label="Shuffle" title="Shuffle" disabled={!state?.control || state.shuffle === undefined}
                aria-pressed={!!state?.shuffle} onClick={()=>refresh('shuffle', {enabled: !state?.shuffle})}>
                <Shuffle size={17}/>
              </button>
              <button aria-label="Previous track" disabled={!current || !state?.control} onClick={()=>next(-1)}><SkipBack size={17}/></button>
              <button className="vc-primary" aria-label={state?.playing ? 'Pause for everyone' : 'Play for everyone'}
                disabled={!current || !state?.control} onClick={() => {
                  if (!state?.playing) join(true);
                  if (current) setTrack(current[0], !state?.playing, time);
                }}>
                {state?.playing ? <Pause size={19}/> : <Play size={19}/>}
              </button>
              <button aria-label="Next track" disabled={!current || !state?.control} onClick={()=>next()}><SkipForward size={17}/></button>
              <button title={'Repeat '+(state?.repeat||'off')} disabled={!state?.control}
                aria-pressed={!!state?.repeat&&state.repeat!=='off'}
                onClick={()=>refresh('repeat',{repeat:state?.repeat==='all'?'one':state?.repeat==='one'?'off':'all'})}>
                {state?.repeat==='one'?<Repeat1 size={17}/>:<Repeat size={17}/>}
              </button>
            </div>
            <div className="vc-row">
              <button aria-label={muted?'Unmute music':'Mute music'} onClick={()=>mute(!muted)}>
                {muted ? <VolumeX size={16}/> : <Volume2 size={16}/>}
              </button>
              <input type="range" className="flex-1" aria-label="Local volume" value={volume}
                onChange={e => {setVolume(Number(e.target.value)); mute(false);}}/>
              <small>{volume}%</small>
            </div>
            <small>{state?.control===false ? 'Playback is controlled by the DJ.' : 'Playback is shared. Volume is local.'}</small>
            {social && joined && state?.playing && <button disabled={social.voted} onClick={()=>refresh('vote',{anchor:state.anchor})}>Vote to skip · {social.votes}/{social.threshold}</button>}
          </section>
          {error && <div role="alert" className="vc-row"><span className="flex-1">{error}</span><button title="Dismiss error" onClick={()=>fail('')}><X size={14}/></button></div>}
          {/* oxlint-disable-next-line react/refs -- actions callbacks only touch refs inside user event handlers */}
          {actions && <nav className="vm-tabs">{['Library','Queue','Playlists','Mixer','Focus'].map(t=>
            <button key={t} aria-label={t==="Focus"?"Focus timer":t} aria-pressed={page===t} onClick={()=>tab(t)}>{t}{t==='Queue' && !!social?.queue.length && ' '+social.queue.length}</button>)}</nav>}
          {timer.label && page!=='Focus' && <button onClick={()=>tab('Focus')}>{timer.label}</button>}
          {/* oxlint-disable-next-line react/refs -- actions callbacks only touch refs inside user event handlers */}
          {actions && page==='Queue' && <Queue {...actions}/>}
          {/* oxlint-disable-next-line react/refs -- actions callbacks only touch refs inside user event handlers */}
          {actions && page==='Playlists' && <Playlists {...actions} all={state?.tracks.map(t=>t[0])||[]}/>}
          {page==='Mixer' && <Mixer/>}
          {social && page==='Focus' && <FocusPanel s={social} send={refresh} timer={timer} listen={()=>join(true)}/>}
          {page==='Library' && <>
          <div className="vc-row">
            {[false,true].map(g => <button className="flex-1" key={String(g)} aria-pressed={global===g}
              onClick={()=>{scope(g); search(''); edit(null);}}>{g?'Global':custom} audio</button>)}
          </div>
          {library.length > 0 && (
            <>
              <div className="vc-moods" role="group" aria-label="Playlists">
                {playlists.map(value => (
                  <button key={value} aria-pressed={filter === value} onClick={()=>chooseFilter(value)}>
                    {displayMood(value)}
                  </button>
                ))}
              </div>
              <div className="vc-moods">
                {['All tracks','Liked','Recent'].map(v=><button key={v} aria-pressed={v===view} onClick={()=>filterBy(v)}>{v}</button>)}
                {state?.control && (!global||state.canPublish) && <button onClick={()=>{select(bulk?null:[]);ask(false);}}>{bulk?'Cancel':'Select'}</button>}
                <small>{library.length} tracks · {(library.reduce((sum,[id])=>sum+(state?.metadata?.[id]?.bytes||0),0)/1048576).toFixed(1)} MB</small>
              </div>
              {!!bulk?.length && <div className="vc-moods"><small>{bulk.length} selected</small>
                {!confirm && moods.map(m=><button key={m} disabled={busy} onClick={()=>applyBulk('mood',m)}>{displayMood(m)}</button>)}
                <button disabled={busy} onClick={()=>confirm?applyBulk('remove'):ask(true)}>{confirm?'Confirm removal':'Remove selected'}</button>
              </div>}
              <input type="search" placeholder="Search tracks" aria-label="Search tracks"
                value={query} onChange={e=>{search(e.target.value); edit(null);}}/>
            </>
          )}
          <div className="vc-list">
            {tracks.map(([id,name,u])=>{
              const meta=state?.metadata?.[id];
              const label = titleOf(id, name);
              const mood = moodOf(id, name);
              const canEdit = state?.control && (global ? state.canPublish : owner || u === member);
              return (
                <div key={id}>
                  <div className="vc-row">
                    {bulk && canEdit && <input type="checkbox" aria-label={'Select '+label} checked={bulk.includes(id)} onChange={e=>{ask(false);select(e.target.checked?[...bulk,id]:bulk.filter(k=>k!==id));}}/>}
                    <button className="vm-track" disabled={!state?.control} title={name} aria-pressed={state?.id===id}
                      onClick={()=>{join(true);setTrack(id,true,0,filter);}}>
                      <Play size={14}/><span className="min-w-0 text-left"><span className="block truncate">{label}</span>
                        <small className="block truncate">{[meta?.artist,meta?.genre,meta?.duration&&stamp(meta.duration)].filter(Boolean).join(' · ')}</small></span>
                      {mood && <small className="ml-auto">{displayMood(mood)}</small>}
                    </button>
                    {!bulk && <button title="Like track" aria-pressed={liked.includes(id)} onClick={()=>like(liked.includes(id)?liked.filter(k=>k!==id):[...liked,id])}><Heart size={14}/></button>}
                    {!bulk && social && <button title={social.manager?'Add to queue':'Request track'} disabled={social.queue.some(q=>q.id===id)} onClick={()=>refresh('request',{id})}><ListPlus size={15}/></button>}
                    {!bulk && canEdit && <>
                      {state?.moods && <button title="Set mood" aria-label={'Set mood for '+label}
                        aria-pressed={editing?.id===id && editing.action==='mood'}
                        onClick={()=>edit(editing?.id===id && editing.action==='mood' ? null : {id,action:'mood'})}>
                        <Tag size={14}/>
                      </button>}
                      <button title="Remove track" aria-label={'Remove '+label}
                        onClick={()=>edit({id,action:'remove'})}><Trash2 size={14}/></button>
                    </>}
                  </div>
                  {canEdit && editing?.id===id && (editing.action==='mood' ? (
                    <div className="vc-moods vc-edit" role="group" aria-label="Track mood">
                      {['', ...moods].map(value=>(
                        <button key={value} aria-pressed={(state?.moods?.[id] ?? '') === value}
                          onClick={()=>{edit(null); void refresh('mood',{id, mood:value});}}>
                          {value ? displayMood(value) : 'Default'}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="vc-row vc-edit">
                      <small className="flex-1">{global ? 'Remove from all teams and rooms?' : 'Remove this track?'}</small>
                      <button onClick={()=>edit(null)}>Cancel</button>
                      <button className="vc-primary" onClick={()=>{
                        edit(null);
                        report('');
                        if (library.length === 1) {chooseFilter('all'); search('');}
                        void refresh('remove',{id});
                      }}>Remove</button>
                    </div>
                  ))}
                </div>
              );
            })}
            {state && tracks.length === 0 && (
              <div className="vc-empty">
                <Music2 size={22} />
                <strong>{library.length ? 'No matching tracks' : global ? 'Global library is empty' : 'No tracks yet'}</strong>
                {global && !library.length && (
                  <small>{state.canPublish
                    ? 'Upload audio or download the default songs.'
                    : 'The server host can add tracks for all teams and rooms.'}</small>
                )}
              </div>
            )}
          </div>
          {progress && <small role="status">{progress}</small>}
          {!global && <small>Only members of this {custom.toLowerCase()} can access these tracks.</small>}
          {global && !!ids.size && !imported.size &&
            <small>Shared across all teams and rooms on this host.</small>}
          <div className="vc-library-actions">
            {state?.control && (!global || state.canPublish) && (
              <button className="vc-primary" disabled={busy} onClick={()=>input.current?.click()}>
                <Upload size={15}/>{busy ? 'Uploading...' : global ? 'Upload global audio' : 'Add audio'}
              </button>
            )}
            {global && state && (canImport || imported.size > 0) && (
              <div className="vc-defaults">
                {canImport ? (
                  <button className="vc-defaults-btn"
                    disabled={busy || !state.control || Boolean(state.defaults?.running)}
                    onClick={()=>void downloadDefaults()}
                    title={`Download default songs (${imported.size}/${defaultTracks.length})`}
                    aria-label="Download default songs">
                    {state.defaults?.running
                      ? <Loader2 size={15} className="animate-spin"/>
                      : <Download size={15}/>}
                    <small>{imported.size}/{defaultTracks.length}</small>
                  </button>
                ) : (
                  <button className="vc-defaults-btn vc-credit" aria-label="Default track credits">
                    <Info size={15}/>
                  </button>
                )}
                <div className="vc-credit-hint" role="tooltip">
                  {canImport ? `Download default songs (${imported.size}/${defaultTracks.length}). ` : ''}
                  Default tracks by Kevin MacLeod (incompetech.com) -{' '}
                  <a className="underline" href="https://creativecommons.org/licenses/by/4.0/"
                    target="_blank" rel="noreferrer">CC BY 4.0</a>
                </div>
              </div>
            )}
          </div>
          <input ref={input} className="hidden" type="file" accept="audio/*" multiple
            onChange={async e=>{
              const files = Array.from(e.target.files ?? []);
              e.target.value='';
              if (!files.length || busy || !state?.control || (global && !state.canPublish)) return;
              lock(true);
              fail('');
              report('');
              try {
                chooseFilter('all');
                search('');
                await forEachSerial(files.entries(), async ([index, file]) => {
                  if (files.length > 1) report('Uploading ' + (index+1) + ' of ' + files.length);
                  try {await uploadAsset(team,file,true,global);}catch(err){fail(file.name+': '+String(err));}
                });
              } catch(loadError) {fail(String(loadError));}
              finally {
                report('');
                await refresh();
                lock(false);
              }
            }}/>
          </>}
        </MediaDrawer>
      )}
    </>
  );
}
