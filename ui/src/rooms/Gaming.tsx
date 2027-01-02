import { useCommittedRef } from '../lib/use-committed-ref';
import {ArcadeLibrary} from './ArcadeLibrary';
import {
  Battery,
  deleteUserState,
  listUserStates,
  loadUserState,
  recordUserRecent,
  saveUserState,
  type Conflict,
  type RoomAddress,
  type SaveCore,
  type SaveFS,
  type GameFile as Game,
  type UserSaveState,
} from './arcade-api';
import {saveUrlDownload} from '../lib/downloads';
import { useEffect, useRef, useState, type RefObject } from 'react';
import {Gamepad2, Play, Save, Trash2, Upload, Download, RefreshCw, Gauge, Users, Keyboard, Maximize, Volume2, VolumeX, X, Sofa, Smartphone, Settings2, ArrowLeft} from 'lucide-react';
import { MediaDrawer } from '../components/MediaDrawer';
import {paletteFromNameV3,renderAvatarFrame,type AvatarPalette} from '../lib/pixel-avatar';
import {gamePadLabel,listPads,padIsActive} from '../lib/game-pad';
import {padLayoutFor,systemKeyFromCore} from '../lib/virtual-pad';
import {activePorts,useControllers} from './game-controls';
import {consoleLabel,hintConsoles,keyboardHint} from './game-keyboard-hint';
import {RoomVirtualPad} from './RoomVirtualPad';
import './gaming.css';
import type { Info, Act } from './Rooms';
import type { MediaHandle } from './Media';
import { Combobox } from '../components/ui/Combobox';

type Core = SaveCore & {
  getState: () => Uint8Array;
  loadState: (b: Uint8Array) => void;
  simulateInput: (p: number, k: number, n: number) => void;
};
type Runtime = Window & typeof globalThis & { EJS_GameManager?: {prototype:{mountFileSystems:(this:{mkdir:(path:string)=>void;FS:{mount:(type:unknown,opts:object,name:string)=>void;filesystems:{MEMFS:unknown}}})=>Promise<void>}};
  EJS_emulator?: {on:(name:string,cb:(fs:SaveFS)=>void)=>void; gameManager?: Core;gamepad?:{terminate:()=>void} } };
const systems: Record<string, string> = {
  nes: 'fceumm',
  unf: 'fceumm',
  v64: 'mupen64plus_next',
  gen: 'genesis_plus_gx',
  smd: 'genesis_plus_gx',
  '32x': 'picodrive',
  pbp: 'pcsx_rearmed',
  chd: 'pcsx_rearmed',
  lnx: 'handy',
  a52: 'a5200',
  sgx: 'mednafen_pce',
  gb: 'gambatte',
  gbc: 'gambatte',
  gba: 'mgba',
  sfc: 'snes9x',
  smc: 'snes9x',
  md: 'genesis_plus_gx',
  n64: 'mupen64plus_next',
  z64: 'mupen64plus_next',
  nds: 'melonds',
  pce: 'mednafen_pce',
  cue: 'pcsx_rearmed',
  a26: 'stella2014',
  gg: 'smsplus',
  sms: 'smsplus',
  a78: 'prosystem',
  vb: 'beetle_vb',
};
const titles: Record<string, string> = {
  fceumm: 'NES',
  gambatte: 'Game Boy / Color',
  mgba: 'Game Boy Advance',
  snes9x: 'SNES',
  genesis_plus_gx: 'Mega Drive',
  mupen64plus_next: 'Nintendo 64',
  melonds: 'Nintendo DS',
  pcsx_rearmed: 'PlayStation',
  fbneo: 'Arcade',
  mednafen_pce: 'PC Engine',
};
function store<T>(table: 'games' | 'saves', op: (s: IDBObjectStore) => IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    const request = indexedDB.open('vcore-gaming', 1);
    request.addEventListener('upgradeneeded', () => {
      for (const name of ['games', 'saves']) request.result.createObjectStore(name);
    });
    request.addEventListener('error', () => reject(request.error));
    request.addEventListener('success', () => {
      const db = request.result;
      const tx = db.transaction(table, 'readwrite');
      const res = op(tx.objectStore(table));
      tx.addEventListener('complete', () => {
        db.close();
        resolve(res.result);
      });
      tx.addEventListener('abort', () => {
        db.close();
        reject(tx.error);
      });
    });
  });
}
const ports=[[497,545],[725,545],[949,545],[1176,545],[459,731],[715,731],[959,731],[1213,731]];
function Head({name,palette}:{name:string;palette?:AvatarPalette}){
  const ref=useRef<HTMLCanvasElement>(null);
  const colors=palette??paletteFromNameV3(name);
  const colorsRef=useCommittedRef(colors);
  const signature=JSON.stringify(colors);
  useEffect(()=>{
    const ctx=ref.current?.getContext('2d');
    if(ctx){ctx.clearRect(0,0,64,64);renderAvatarFrame(ctx,'sit_up',0,colorsRef.current);}
  },[signature,colorsRef]);
  return <canvas width={64} height={colors.artVersion==='v3'?38:28} ref={ref}/>;
}
type Sheet='Game library'|'Couch'|'Game saves'|'Who is in the room'|'Keyboard controls'|'Input devices'|'Stream quality';
type Props={addr:RoomAddress;address:string;info:Info;act:Act;media:RefObject<MediaHandle|null>;active:boolean;screen:(node:HTMLDivElement|null)=>void;
  muted:boolean;mute:(value:boolean)=>void;bubbles:Record<string,string>;onSelect:(id:string)=>void};
function readDevices():Record<number,string>{
  try{return JSON.parse(localStorage.getItem('vcore.arcade.devices')||'{}')||{};}catch{return {};}
}
export function Gaming({addr,address,info,act,media,active,screen,muted,mute,bubbles,onSelect}:Props) {
  const [sheetState,setSheet]=useState<Sheet|null>(null);
  const sheetHistory=useRef<Sheet[]>([]);
  // Sheet navigation keeps a tiny history stack so sub-sheets (currently
  // Keyboard controls, opened from Input devices) can go Back to where the
  // user came from instead of closing the whole drawer.
  const open=(next:Sheet|null)=>{
    setSheet(prev=>{
      if(next===prev)return prev;
      if(next===null)sheetHistory.current=[];
      else if(prev!==null)sheetHistory.current=[...sheetHistory.current.slice(-9),prev];
      return next;
    });
  };
  const sheet=sheetState;
  const goBack=()=>{
    setSheet(sheetHistory.current.pop() ?? null);
  };
  const [query,search]=useState('');
  const [devices,assign]=useState(readDevices);
  const [pads,scan]=useState(listPads);
  const [activePads,setActivePads]=useState<number[]>([]);
  const [touching,touchPad]=useState(false);
  const [isFullscreen,setIsFullscreen]=useState(false);
  const sceneRef=useRef<HTMLElement>(null);
  const artRef=useRef<HTMLDivElement>(null);
  const [sceneZoom,setSceneZoom]=useState(1);
  const [scenePan,setScenePan]=useState({x:0,y:0});
  const [sceneDragging,setSceneDragging]=useState(false);
  const sceneZoomRef = useCommittedRef(sceneZoom);
  const scenePanRef = useCommittedRef(scenePan);
  const sceneDragRef=useRef<{id:number;sx:number;sy:number;px:number;py:number;moved:boolean}|null>(null);
  const sceneTouchesRef=useRef<Map<number,{x:number;y:number}>>(new Map());
  const scenePinchRef=useRef<{startDist:number;startZoom:number;worldX:number;worldY:number}|null>(null);
  const sceneSuppressClick=useRef(false);
  const MAX_SCENE_ZOOM=2.6;
  function clampScenePan(x:number,y:number,z:number){
    const scene=sceneRef.current,art=artRef.current;
    if(!scene||!art||z<=1)return {x:0,y:0};
    const maxX=Math.max(0,(art.offsetWidth*z-scene.clientWidth)/2);
    const maxY=Math.max(0,(art.offsetHeight*z-scene.clientHeight)/2);
    return {x:Math.max(-maxX,Math.min(maxX,x)),y:Math.max(-maxY,Math.min(maxY,y))};
  }
  function startScenePinch(){
    const pts=[...sceneTouchesRef.current.values()];
    const scene=sceneRef.current;
    if(pts.length<2||!scene)return;
    const [a,b]=pts;
    const rect=scene.getBoundingClientRect();
    const midOx=(a.x+b.x)/2-(rect.left+rect.width/2);
    const midOy=(a.y+b.y)/2-(rect.top+rect.height/2);
    const zoom=sceneZoomRef.current;
    const pan=scenePanRef.current;
    scenePinchRef.current={
      startDist:Math.hypot(a.x-b.x,a.y-b.y)||1,
      startZoom:zoom,
      worldX:(midOx-pan.x)/zoom,
      worldY:(midOy-pan.y)/zoom,
    };
    sceneDragRef.current=null;
    setSceneDragging(true);
  }
  function moveScenePinch(){
    const pinch=scenePinchRef.current;
    const pts=[...sceneTouchesRef.current.values()];
    const scene=sceneRef.current;
    if(!pinch||pts.length<2||!scene)return;
    const [a,b]=pts;
    const dist=Math.hypot(a.x-b.x,a.y-b.y)||1;
    const raw=pinch.startZoom*(dist/pinch.startDist);
    const next=raw<1.01?1:Math.min(MAX_SCENE_ZOOM,Math.max(1,Math.round(raw*100)/100));
    const rect=scene.getBoundingClientRect();
    const midOx=(a.x+b.x)/2-(rect.left+rect.width/2);
    const midOy=(a.y+b.y)/2-(rect.top+rect.height/2);
    const pan=next<=1?{x:0,y:0}:clampScenePan(midOx-pinch.worldX*next,midOy-pinch.worldY*next,next);
    sceneZoomRef.current=next;
    scenePanRef.current=pan;
    setSceneZoom(next);
    setScenePan(pan);
  }
  useEffect(()=>{
    const scene=sceneRef.current;
    if(!scene)return;
    const onWheel=(e:WheelEvent)=>{
      if(!(e.ctrlKey||e.metaKey)||document.fullscreenElement)return;
      e.preventDefault();
      const cur=sceneZoomRef.current;
      const raw=cur*Math.exp(-e.deltaY*0.0022);
      const next=raw<1.01?1:Math.min(MAX_SCENE_ZOOM,Math.max(1,Math.round(raw*100)/100));
      if(next===cur)return;
      const rect=scene.getBoundingClientRect();
      const ox=e.clientX-(rect.left+rect.width/2);
      const oy=e.clientY-(rect.top+rect.height/2);
      const ratio=next/cur;
      const prevPan=scenePanRef.current;
      const nextPan=next===1?{x:0,y:0}:clampScenePan(ox-(ox-prevPan.x)*ratio,oy-(oy-prevPan.y)*ratio,next);
      setSceneZoom(next);
      setScenePan(nextPan);
    };
    scene.addEventListener('wheel',onWheel,{passive:false});
    return ()=>scene.removeEventListener('wheel',onWheel);
  },[sceneZoomRef, scenePanRef]);
  useEffect(()=>{
    if(!active)return;
    const onKey=(e:KeyboardEvent)=>{
      if((e.ctrlKey||e.metaKey)&&e.key==='0'&&sceneZoomRef.current>1){
        e.preventDefault();
        setSceneZoom(1);
        setScenePan({x:0,y:0});
      }
    };
    window.addEventListener('keydown',onKey);
    return ()=>window.removeEventListener('keydown',onKey);
  },[sceneZoomRef, active]);
  useEffect(()=>{
    const scene=sceneRef.current;
    if(!scene)return;
    const ro=new ResizeObserver(()=>{
      if(sceneZoomRef.current>1)setScenePan(p=>clampScenePan(p.x,p.y,sceneZoomRef.current));
    });
    ro.observe(scene);
    return ()=>ro.disconnect();
  },[sceneZoomRef]);
  const [hintProfile,setHintProfile]=useState<'k1'|'k2'>('k1');
  const [hintConsole,setHintConsole]=useState('');
  const [fps,rate]=useState(()=>localStorage.getItem('vcore.arcade.fps')==='30'?30:60);
  const [height,resize]=useState(()=>localStorage.getItem('vcore.arcade.height')==='480'?480:720);
  const [stats,measure]=useState<string[]>([]);
  const [busy,lock]=useState(false);
  const [remove,confirm]=useState('');
  const [autosave,auto]=useState(()=>localStorage.getItem('vcore.arcade.auto')==='true');
  const tv=useRef<HTMLDivElement>(null);
  const soundNode=useRef<GainNode|undefined>(undefined);
  const capture=useRef<MediaStreamTrack|undefined>(undefined);
  const [games, library] = useState<Game[]>([]),
    [current, launch] = useState<Game>(),
    [cores, list] = useState<string[]>([]),
    [core, pick] = useState('fceumm'),
    [bios, firmware] = useState<File>(),
    [error, fail] = useState(''),
    [ready, set] = useState(false),
    [slot, choose] = useState('1');
  const frame = useRef<HTMLIFrameElement>(null),
    manager = useRef<Core | undefined>(undefined);
  const state = info.state,
    me = info.me,
    host = state.game === me;
  useEffect(()=>{
    if(!error||sheet)return;
    const timer=setTimeout(()=>fail(''),4500);
    return ()=>clearTimeout(timer);
  },[error,sheet]);
  const [userStates, setUserStates] = useState<UserSaveState[]>([]);
  const [saveScope, setSaveScope] = useState<'game' | 'all'>('game');
  const [pendingDeleteState, setPendingDeleteState] = useState('');
  const [pendingOverwriteState, setPendingOverwriteState] = useState('');
  const [streaming,broadcasting]=useState(false);
  const [batteryOn,setBatteryOn]=useState(()=>localStorage.getItem('vcore.arcade.battery')!=='off');
  const [batteryStatus,syncStatus]=useState('');
  const [conflict,ask]=useState<Conflict>();
  const autoSync = useCommittedRef(batteryOn);
  const opening=useRef(0);
  const conflictRef=useRef<Conflict|undefined>(undefined);
  const importRef = useRef<HTMLInputElement>(null);
  function cancelStart(){
    opening.current++;
    conflictRef.current?.choose('cancel');
    conflictRef.current=undefined;
    ask(undefined);
  }
  const [prevActiveCancel, setPrevActiveCancel] = useState(active);
  if (prevActiveCancel !== active) {
    setPrevActiveCancel(active);
    if (!active) ask(undefined);
  }
  useEffect(()=>{
    const openRef = opening;
    const confRef = conflictRef;
    if(!active){
      openRef.current++;
      confRef.current?.choose('cancel');
      confRef.current=undefined;
    }
    return ()=>{openRef.current++;confRef.current?.choose('cancel');};
  },[active]);
  const [limit,more]=useState(40);
  const prevSheetRef=useRef<Sheet|null>(null);
  useEffect(()=>{
    const prev=prevSheetRef.current;
    prevSheetRef.current=sheet;
    if(prev!==null&&sheet===null){cancelStart();confirm('');}
  },[sheet]);
  const gameSound=useRef<MediaStreamAudioDestinationNode|undefined>(undefined);
  const [pendingLoad,confirmLoad]=useState('');
  const [label,rename]=useState('');
  const activeGameId = current?.battery?.gameId || current?.key || '';
  const stateKey = (gameKey: string, slotName: string) =>
    'state:user:' + (me || 'me') + ':' + gameKey + '#' + slotName;
  function captureCanvasThumb(): string | null {
    try {
      const src = frame.current?.contentDocument?.querySelector('canvas') as HTMLCanvasElement | null;
      if (!src || !src.width || !src.height) return null;
      const w = 240;
      const h = Math.max(90, Math.min(200, Math.round((src.height / src.width) * w)));
      const out = document.createElement('canvas');
      out.width = w;
      out.height = h;
      const ctx = out.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(src, 0, 0, w, h);
      const url = out.toDataURL('image/jpeg', 0.72);
      return url.length < 75000 ? url : null;
    } catch {
      return null;
    }
  }
  async function listSaves(){
    if(addr.via!=='local')return;
    const res=await listUserStates(addr,saveScope==='game'&&activeGameId?activeGameId:undefined);
    setUserStates(res.states);
  }
  const savesSheetKey = `${sheet ?? ''}|${activeGameId}|${saveScope}|${addr.room}|${addr.via}`;
  const [prevSavesSheetKey, setPrevSavesSheetKey] = useState(savesSheetKey);
  if (prevSavesSheetKey !== savesSheetKey) {
    setPrevSavesSheetKey(savesSheetKey);
    if (sheet === 'Game saves' && !activeGameId && saveScope !== 'all') setSaveScope('all');
    confirmLoad('');
    setPendingDeleteState('');
    setPendingOverwriteState('');
    setUserStates([]);
  }
  const listSavesRef = useCommittedRef(listSaves);
  useEffect(()=>{
    if(sheet==='Game saves' && addr.via==='local')void listSavesRef.current().catch(e=>fail(String(e)));
  },[sheet,activeGameId,saveScope,addr.room,addr.via,listSavesRef]);
  async function userSaveSnapshot(existing?: UserSaveState, mode: 'save' | 'load' | 'overwrite' | 'delete' = 'save'){
    if(addr.via!=='local'||busy)return;
    lock(true);
    const coreInst=manager.current;
    try{
      if(mode==='delete' && existing){
        await deleteUserState(addr,existing.id);
        setPendingDeleteState('');
        await listSaves();
        fail('Deleted save');
        return;
      }
      if(!host||!coreInst||!current)return;
      if(mode==='load' && existing){
        const res=await loadUserState(addr,existing.id);
        if(!res.bytes.length || coreInst!==manager.current)throw Error('Save unavailable or game changed.');
        coreInst.loadState(res.bytes);
        confirmLoad('');fail('Loaded '+ (existing.label || existing.slot || 'save'));
        return;
      }
      const bytes=coreInst.getState().slice();
      if(!bytes.length||bytes.length>32*1024*1024)throw Error('Save state is empty or exceeds 32 MB.');
      const thumb = captureCanvasThumb();
      await saveUserState(addr,{
        id: mode==='overwrite' ? existing?.id : undefined,
        game: activeGameId,
        core: current.core,
        romName: current.rom.name,
        title,
        slot: mode==='overwrite' ? (existing?.slot || 'snapshot') : (label.trim() ? 'snapshot' : slot),
        label: mode==='overwrite' ? (existing?.label || '') : label.trim(),
        bytes,
        thumb,
      });
      if(mode!=='overwrite')rename('');
      setPendingOverwriteState('');
      await listSaves();
      fail(mode==='overwrite'?'Overwrote save state':'Saved to your account');
    }catch(e){fail(String(e));}finally{lock(false);}
  }
  async function importSaveFile(file: File){
    if(!host||busy||!activeGameId||!current)return;
    lock(true);
    try{
      const bytes=new Uint8Array(await file.arrayBuffer());
      if(!bytes.length||bytes.length>32*1024*1024)throw Error('File is empty or exceeds 32 MB.');
      const lower=file.name.toLowerCase();
      if(lower.endsWith('.srm')||lower.endsWith('.sav')){
        if(!manager.current)throw Error('Start the game first to import a battery save.');
        const path=manager.current.getSaveFilePath();
        if(!path?.startsWith('/data/saves/'))throw Error('This core does not support battery saves.');
        manager.current.FS.writeFile(path,bytes);
        manager.current.loadSaveFiles();
        void flushBattery();
        fail('Imported battery save');
      }else{
        await saveUserState(addr,{
          game: activeGameId,
          core: current.core,
          romName: current.rom.name,
          title,
          slot: 'snapshot',
          label: file.name.replace(/\.[^.]+$/,'').slice(0,60),
          bytes,
        });
        await listSaves();
        fail('Imported save state to your account');
      }
    }catch(e){fail(String(e));}finally{lock(false);}
  }
  async function downloadUserState(s: UserSaveState){
    try{
      const res=await loadUserState(addr,s.id);
      const blob=new Blob([res.bytes],{type:'application/octet-stream'});
      const url=URL.createObjectURL(blob);
      const safeName=(s.label||s.romName||'save').replace(/[^a-z0-9._-]+/gi,'_')+'.state';
      await saveUrlDownload(url,safeName);
      window.setTimeout(()=>URL.revokeObjectURL(url),5000);
    }catch(e){fail(String(e));}
  }
  const mine=ports.map((_,i)=>i).filter(i=>state.ports[i]===me);
  const blocked=(i:number)=>!!state.blocked?.[i] || !!state.muted[state.ports[i]];
  const device=(i:number)=>devices[i]??(mine.length===1?'auto':i===mine[0]?'keyboard':'none');
  const playing=!!state.game && (host?ready:!!info.audio);
  const capacity=activePorts(state.gameCore);
  const capacityRef=useCommittedRef(capacity);
  const bindings=active && !sheet && playing?mine.filter(i=>i<capacity&&!blocked(i)&&device(i)!=='none').map(i=>[i,device(i)]):[];
  useControllers(JSON.stringify(bindings),host,media);
  const playerName=(id:string)=>info.users[id]||'Guest';
  const title=current?.title||current?.rom.name||state.gameTitle||'Game';
  const online=Object.keys(info.online);
  const canManage=info.manage||host;
  const fullscreen=()=>{if(document.fullscreenElement)void document.exitFullscreen();else void tv.current?.requestFullscreen().catch(()=>fail('Fullscreen unavailable.'));};
  useEffect(()=>{
    const onFs=()=>setIsFullscreen(document.fullscreenElement===tv.current);
    document.addEventListener('fullscreenchange',onFs);
    return ()=>document.removeEventListener('fullscreenchange',onFs);
  },[]);
  const [prevActiveSheet, setPrevActiveSheet] = useState(active);
  if (prevActiveSheet !== active) {
    setPrevActiveSheet(active);
    if (!active) { open(null); touchPad(false); }
  }
  useEffect(()=>{
    if(!active)return;
    function shortcut(e:KeyboardEvent){
      if(e.defaultPrevented || e.repeat || (e.target as HTMLElement)?.closest?.('input,textarea,[contenteditable=true]'))return;
      if(e.altKey && e.code==='KeyS' && addr.via==='local'){e.preventDefault();open('Game saves');}
      if(e.altKey && e.code==='KeyF' && playing){e.preventDefault();fullscreen();}
    }
    window.addEventListener('keydown',shortcut);
    return ()=>window.removeEventListener('keydown',shortcut);
  },[active,host,ready,playing,addr.via]);
  useEffect(()=>{
    if(sheet!=='Input devices' && sheet!=='Couch')return;
    const reload=()=>scan(listPads());
    const initTimer = window.setTimeout(reload, 0);
    const timer=window.setInterval(()=>{
      const next=listPads();
      scan(next);
      setActivePads(next.filter(p=>padIsActive(p.index)).map(p=>p.index));
    },120);
    window.addEventListener('gamepadconnected',reload);
    window.addEventListener('gamepaddisconnected',reload);
    return ()=>{
      window.clearTimeout(initTimer);
      window.clearInterval(timer);
      setActivePads([]);
      window.removeEventListener('gamepadconnected',reload);
      window.removeEventListener('gamepaddisconnected',reload);
    };
  },[sheet]);
  const hintKey = `${sheet ?? ''}|${current?.system ?? ''}|${current?.core ?? ''}|${state.gameCore ?? ''}`;
  const [prevHintKey, setPrevHintKey] = useState(hintKey);
  if (prevHintKey !== hintKey) {
    setPrevHintKey(hintKey);
    if (sheet === 'Keyboard controls') {
      setHintConsole(systemKeyFromCore(current?.system || current?.core || state.gameCore));
    }
  }
  useEffect(()=>{
    if(sheet!=='Stream quality')return;
    let live=true,handle:number;
    async function poll(){
      const rows=await media.current?.stats().catch(()=>[]);
      if(live){measure(rows||[]);handle=window.setTimeout(poll,1500);}
    }
    void poll();
    return ()=>{live=false;clearTimeout(handle);};
  },[sheet,media]);
  useEffect(()=>{
    if(soundNode.current)soundNode.current.gain.value=muted?0:1;
  },[muted,ready]);
  useEffect(()=>{
    localStorage.setItem('vcore.arcade.fps',String(fps));
    localStorage.setItem('vcore.arcade.height',String(height));
    if(host && ready)media.current?.quality(fps,height);
  },[fps,height,ready,host,streaming,media]);
  const [prevHostFlag, setPrevHostFlag] = useState(host);
  if (prevHostFlag !== host) {
    setPrevHostFlag(host);
    if (!host) { launch(undefined); open(null); }
  }
  const refresh = () =>
    store<Game[]>('games', (s) => s.getAll())
      .then((rows) => {
        rows.sort((a, b) => b.played - a.played);
        library(rows);
      })
      .catch((e) => fail(String(e)));
  useEffect(() => {
    if(sheet!=='Game library'||addr.via!=='local')return;
    void refresh();
    void fetch('/emulatorjs/cores.json')
      .then((r) => r.json())
      .then(list)
      .catch(() => fail('EmulatorJS runtime unavailable'));
  }, [sheet, addr.via]);
  const canStart=addr.via==='local' && (!state.game||host);
  function flushBattery(){
    if(manager.current && current?.battery)return current.battery.flush(manager.current,autoSync.current,syncStatus);
  }
  const flushBatteryRef = useCommittedRef(flushBattery);
  async function start(game:Game){
    if(busy||!canStart)return;
    const seq=++opening.current;
    lock(true);fail('');
    try{
      if(game.rom.size>256*1024*1024)throw Error('This game exceeds the 256 MB player limit.');
      await flushBattery();
      const battery=await Battery.prepare(addr,me,game,op=>store('saves',op),batteryOn,q=>{
        if(seq!==opening.current){q.choose('cancel');return;}
        conflictRef.current=q;
        ask(q);
      });
      if(!battery||seq!==opening.current)return;
      if(!(await act('game',{target:me,title:game.title||game.rom.name,core:game.core})))return;
      const next={...game,played:Date.now()};
      syncStatus('');open(null);launch({...next,battery});set(false);
      if(!game.catalog)await store('games',s=>s.put(next,next.key));
      void recordUserRecent(addr,{
        game: game.catalogId || game.key,
        system: game.system || game.core,
        title: game.title || game.rom.name,
      }).catch(()=>{});
    }catch(e){fail(String(e));}finally{lock(false);ask(undefined);conflictRef.current=undefined;}
  }
  useEffect(() => {
    if (!current || !host || !frame.current) return;
    const win = frame.current.contentWindow as Runtime;
    const doc = win.document;
    doc.open();
    doc.write(
      '<!doctype html><style>body,html,#game{background:black;height:100%;margin:0;overflow:hidden}.ejs_menu_bar,.ejs_virtualGamepad_parent,.ejs_virtualGamepad_open{display:none!important}</style><div id="game"></div>',
    );
    doc.close();
    let live = true;
    const timeout=window.setTimeout(()=>{if(live&&!manager.current)fail('Still starting. Check the console core, game file and BIOS.');},20000);
    let sound: MediaStreamAudioDestinationNode | undefined;
    const context = win.AudioContext;
    // Tap the emulator output in its own frame. Original local playback stays intact.
    if (context) {
      const original = win.AudioNode.prototype.connect;
      const connect = original as unknown as (this: AudioNode, d: AudioNode, ...args: number[]) => AudioNode;
      win.AudioNode.prototype.connect = function (this: AudioNode, d: AudioNode, ...args: number[]) {
        if (d === this.context.destination && this.context instanceof context) {
          sound ??= this.context.createMediaStreamDestination();
          if(live)gameSound.current=sound;
          if(sound.context===this.context)connect.call(this,sound);
          if(!soundNode.current){
            const gain=this.context.createGain();
            connect.call(gain,d);
            soundNode.current=gain;
          }
          if(soundNode.current.context===this.context)return connect.call(this,soundNode.current,...args);
        }
        return connect.call(this, d, ...args);
      } as typeof original;
    }
    // The outer window owns all seats. The vendor must never also drive P1.
    win.addEventListener('keydown',e=>e.stopImmediatePropagation(),true);
    win.addEventListener('keyup',e=>e.stopImmediatePropagation(),true);
    const file = (f: File) => new win.File([f], f.name, { type: f.type });
    Object.assign(win, {
      EJS_player: '#game',
      EJS_core: current.core,
      EJS_gameName: current.rom.name,
      EJS_gameUrl: file(current.rom),
      EJS_biosUrl: current.bios ? file(current.bios) : undefined,
      EJS_externalFiles:Object.fromEntries((current.firmware||[]).map(f=>['/'+f.name,file(f)])),
      EJS_ready:()=>{
        // The bundled IDBFS uses one global filename namespace. A per-boot
        // memory mount keeps identical ROM names in different rooms isolated.
        if(win.EJS_GameManager){
          win.EJS_GameManager.prototype.mountFileSystems=async function(){
            this.mkdir('/data');this.mkdir('/data/saves');
            if(this.FS.filesystems.MEMFS)this.FS.mount(this.FS.filesystems.MEMFS,{},'/data/saves');
          };
        }
        win.EJS_emulator?.on('saveDatabaseLoaded',fs=>{
          try{current.battery?.inject(fs);}catch{fail('Battery could not be restored before boot.');}
        });
      },
      EJS_pathtodata: new URL('/emulatorjs/data/', location.href).href,
      EJS_startOnLoaded: true,
      EJS_disableAutoLang: true,
      EJS_language: 'en-US',
      EJS_Buttons: {fullscreen:false,gamepad:false,volume:false,saveState:false,loadState:false},
      EJS_disableDatabases: true,
      EJS_onGameStart: () => {
        if (!live) return;
        win.EJS_emulator?.gamepad?.terminate();
        manager.current = win.EJS_emulator?.gameManager;
        if(manager.current){
          try{current.battery?.restore(manager.current);}catch{fail('Battery restore failed. Check the game and core.');}
        }
        set(true);
        frame.current?.blur();
        gameSound.current=sound;
      },
    });
    const script = doc.createElement('script');
    script.src = new URL('/emulatorjs/data/loader.js', location.href).href;
    script.addEventListener('error', () => fail('Cannot load the local emulator runtime.'));
    doc.body.appendChild(script);
    const capRef = capture;
    const mediaNow = media.current;
    const flushRef = flushBatteryRef;
    const capLimit = capacityRef;
    function press(e: Event) {
      const [p, k, down] = (e as CustomEvent).detail;
      if (p >= 0 && p < capLimit.current && k >= 0 && k < 24) manager.current?.simulateInput(p, k, Number(down));
    }
    window.addEventListener('room-pad', press);
    return () => {
      void flushRef.current();
      live = false;
      clearTimeout(timeout);
      if(capRef.current)mediaNow?.endGame(capRef.current);
      capRef.current=undefined;
      soundNode.current=undefined;
      gameSound.current=undefined;
      manager.current = undefined;
      set(false);
      window.removeEventListener('room-pad', press);

    };
  }, [current, host, media, flushBatteryRef, capacityRef]);
  useEffect(()=>{
    if(!ready||!host||!current)return;
    const flush=()=>{void flushBatteryRef.current();};
    const timer=window.setInterval(flush,5000);
    const visibility=()=>{if(document.hidden)flush();};
    document.addEventListener('visibilitychange',visibility);
    window.addEventListener('pagehide',flush);
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',visibility);window.removeEventListener('pagehide',flush);};
  },[host,ready,current,flushBatteryRef]);
  function shareGame(){
    try{
      const canvas=frame.current?.contentDocument?.querySelector('canvas');
      if(!canvas||!media.current)return;
      const stream=canvas.captureStream(60);
      const video=stream.getVideoTracks()[0];
      capture.current=video;
      video.contentHint='motion';
      // The original audio tap survives Leave and a later restart of the broadcast.
      for(const track of gameSound.current?.stream.getAudioTracks()||[])stream.addTrack(track.clone());
      media.current.broadcast(stream);
      broadcasting(true);
      const check=()=>{if(capture.current===video && video.readyState==='ended')broadcasting(false);};
      video.addEventListener('ended',check,{once:true});
    }catch{fail('Auto capture unavailable. Open Screens and choose Share my screen.');}
  }
  const shareKey = `${host ? 1 : 0}|${info.audio ? 1 : 0}|${ready ? 1 : 0}`;
  const [prevShareKey, setPrevShareKey] = useState(shareKey);
  if (prevShareKey !== shareKey) {
    setPrevShareKey(shareKey);
    if (!host || !info.audio || !ready) broadcasting(false);
  }
  const shareGameRef = useCommittedRef(shareGame);
  useEffect(()=>{
    if(!host||!info.audio||!ready)return;
    const t = window.setTimeout(()=>shareGameRef.current(), 0);
    return ()=>window.clearTimeout(t);
  },[host,info.audio,ready,shareGameRef]);
  useEffect(()=>{
    if(streaming && !info.online[me]?.sharing && capture.current?.readyState==='ended'){
      const t = window.setTimeout(()=>broadcasting(false), 0);
      return ()=>window.clearTimeout(t);
    }
  },[info.online,streaming,me]);
  const stateKeyRef = useCommittedRef(stateKey);
  const addrRef = useCommittedRef(addr);
  useEffect(()=>{
    if(!current||!ready||!host||!autosave)return;
    const game=current;
    function checkpoint(){
      if(!manager.current)return;
      try{
        const bytes=manager.current.getState().slice();
        const sid=stateKeyRef.current(game.key,'auto');
        void store('saves',s=>s.put(bytes,sid)).catch(e=>fail(String(e)));
        if(bytes.length>0&&bytes.length<=32*1024*1024){
          void saveUserState(addrRef.current,{
            game: game.battery?.gameId || game.key,
            core: game.core,
            romName: game.rom.name,
            title: game.title || game.rom.name,
            slot: 'auto',
            label: 'Auto save',
            bytes,
            thumb: captureCanvasThumb(),
          }).catch(()=>{});
        }
      }catch(e){fail(String(e));}
    }
    const timer=setInterval(checkpoint,90000);
    return ()=>clearInterval(timer);
  },[current,ready,host,autosave,stateKeyRef,addrRef]);
  async function save(load: boolean) {
    if (!current || !manager.current) return;
    const id = stateKey(current.key, slot);
    const legacyId = current.key + '#' + slot;
    try {
      if (load) {
        let savedBytes = await store<Uint8Array>('saves', (s) => s.get(id));
        if (!savedBytes) savedBytes = await store<Uint8Array>('saves', (s) => s.get(legacyId));
        if (!savedBytes) {
          const remote = await listUserStates(addr, activeGameId);
          const hit = remote.states.find((r) => r.slot === slot);
          if (hit) {
            const loaded = await loadUserState(addr, hit.id);
            savedBytes = loaded.bytes;
          }
        }
        if (!savedBytes) throw Error('Empty save slot');
        manager.current.loadState(savedBytes);
        fail('Loaded slot '+slot);
      } else {
        const stateBytes = manager.current.getState().slice();
        await store('saves', (s) => s.put(stateBytes, id));
        if (stateBytes.length > 0 && stateBytes.length <= 32 * 1024 * 1024) {
          await saveUserState(addr, {
            game: activeGameId,
            core: current.core,
            romName: current.rom.name,
            title,
            slot,
            label: 'Slot ' + slot,
            bytes: stateBytes,
            thumb: captureCanvasThumb(),
          });
          await listSaves().catch(() => {});
        }
        fail('Saved slot ' + slot + ' to your account');
      }
    } catch (e) {
      fail(String(e));
    }
  }
  const canLocalMulti = addr.via === 'local' && (host || !state.game);
  function sit(index:number,target:string,extra?:boolean){
    if(target===me && !host && state.game)media.current?.watch();
    void act('ports',{index,target,extra:extra ?? (canLocalMulti && target===me)});
  }
  const roster=Array.from(new Set([me,...online,...Object.values(state.ports)]));
  const canTouch = mine.some(i => {
    if (i >= capacity || blocked(i)) return false;
    const d = device(i);
    return d === 'touch' || d === 'auto';
  });
  const touchPort = mine.find(i => {
    if (i >= capacity || blocked(i)) return false;
    const d = device(i);
    return d === 'touch' || d === 'auto';
  }) ?? mine[0] ?? 0;
  const deviceOptions = [
    {value:'auto',label:'Auto (pad → K1 keys)'},
    {value:'controller',label:'Controller only'},
    {value:'keyboard',label:'Keyboard P1 (Arrows)'},
    {value:'keyboard2',label:'Keyboard P2 (WASD)'},
    {value:'touch',label:'On-screen controller'},
    ...pads.map(p=>({
      value:'pad:'+p.index,
      label:gamePadLabel(p,pads),
      sublabel:p.standard?'Standard':'Generic HID',
    })),
    {value:'none',label:'No device'},
  ];
  const chooseDevice=(port:number,value:string)=>{
    const next={...devices,[port]:value};
    for(const other of mine){
      if(other===port)continue;
      const od=device(other);
      if(value==='none')continue;
      // Allow K1 + K2, controller + K1/K2, and distinct pads simultaneously.
      const clash =
        od===value ||
        value==='auto' ||
        od==='auto' ||
        (value==='controller' && od.startsWith('pad:')) ||
        (value.startsWith('pad:') && od==='controller');
      if(clash)next[other]='none';
    }
    assign(next);
    if(value==='touch')touchPad(true);
    else if(touching && !Object.values(next).some(v=>v==='touch'||v==='auto'))touchPad(false);
    localStorage.setItem('vcore.arcade.devices',JSON.stringify(next));
  };
  const activeHint = keyboardHint(hintConsole || current?.system || current?.core || state.gameCore, hintProfile);
  const padLayout = padLayoutFor(current?.system || current?.core || state.gameCore);
  const liveSysKey = systemKeyFromCore(current?.system || current?.core || state.gameCore);
  const virtualPadNode = touching && canTouch ? (
    <RoomVirtualPad
      layout={padLayout}
      port={touchPort}
      inTv={isFullscreen}
      onHide={()=>touchPad(false)}
      onOpenSaves={addr.via==='local'?()=>open('Game saves'):undefined}
    />
  ) : null;
  const shelf=games;
  const results=sheet==='Game library'?shelf.filter(g=>(g.rom.name+' '+(titles[g.core]||g.core)).toLowerCase().includes(query.toLowerCase())):[];
  const notice=error && <div role="status" className="ga-note">{error}<button aria-label="Dismiss" onClick={()=>fail('')}><X size={13}/></button></div>;
  return <>
    <section
      ref={sceneRef}
      className="ga-scene"
      aria-label="Midnight Arcade"
      style={{ cursor: sceneZoom > 1 ? (sceneDragging ? 'grabbing' : 'grab') : undefined }}
      onPointerDown={(e)=>{
        const el=e.target as HTMLElement;
        if(e.pointerType==='touch'){
          if(el.closest('button,iframe,.ga-dock,.ga-plaque,.ga-note,.ga-request,.vpad-overlay'))return;
          sceneTouchesRef.current.set(e.pointerId,{x:e.clientX,y:e.clientY});
          try{e.currentTarget.setPointerCapture(e.pointerId);}catch{}
          if(sceneTouchesRef.current.size>=2){startScenePinch();return;}
        }
        if(sceneZoom<=1||(e.pointerType!=='touch'&&e.button!==0))return;
        if(el.closest('button,iframe,.ga-dock,.ga-plaque,.ga-note,.ga-request,.vpad-overlay'))return;
        sceneDragRef.current={id:e.pointerId,sx:e.clientX,sy:e.clientY,px:scenePan.x,py:scenePan.y,moved:false};
      }}
      onPointerMove={(e)=>{
        if(e.pointerType==='touch'&&sceneTouchesRef.current.has(e.pointerId)){
          sceneTouchesRef.current.set(e.pointerId,{x:e.clientX,y:e.clientY});
          if(scenePinchRef.current){moveScenePinch();return;}
        }
        const d=sceneDragRef.current;
        if(!d||d.id!==e.pointerId)return;
        const dx=e.clientX-d.sx,dy=e.clientY-d.sy;
        if(!d.moved){
          if(Math.hypot(dx,dy)<4)return;
          d.moved=true;
          setSceneDragging(true);
          try{e.currentTarget.setPointerCapture(e.pointerId);}catch{}
        }
        setScenePan(clampScenePan(d.px+dx,d.py+dy,sceneZoomRef.current));
      }}
      onPointerUp={(e)=>{
        if(e.pointerType==='touch'){
          const wasPinch=Boolean(scenePinchRef.current);
          sceneTouchesRef.current.delete(e.pointerId);
          try{e.currentTarget.releasePointerCapture(e.pointerId);}catch{}
          if(wasPinch){
            if(sceneTouchesRef.current.size<2){
              scenePinchRef.current=null;
              setSceneDragging(false);
              sceneSuppressClick.current=true;
              window.setTimeout(()=>{sceneSuppressClick.current=false;},60);
            }
            const rem=[...sceneTouchesRef.current.entries()];
            if(rem.length===1){
              const [id,p]=rem[0];
              sceneDragRef.current={id,sx:p.x,sy:p.y,px:scenePanRef.current.x,py:scenePanRef.current.y,moved:true};
            }
            return;
          }
        }
        const d=sceneDragRef.current;
        if(!d||d.id!==e.pointerId)return;
        sceneDragRef.current=null;
        setSceneDragging(false);
        try{e.currentTarget.releasePointerCapture(e.pointerId);}catch{}
        if(d.moved){
          sceneSuppressClick.current=true;
          window.setTimeout(()=>{sceneSuppressClick.current=false;},0);
        }
      }}
      onPointerCancel={(e)=>{
        if(e.pointerType==='touch'){
          const wasPinch=Boolean(scenePinchRef.current);
          sceneTouchesRef.current.delete(e.pointerId);
          if(wasPinch){
            if(sceneTouchesRef.current.size<2){scenePinchRef.current=null;setSceneDragging(false);}
            return;
          }
        }
        const d=sceneDragRef.current;
        if(!d||d.id!==e.pointerId)return;
        sceneDragRef.current=null;
        setSceneDragging(false);
      }}
      onClickCapture={(e)=>{
        if(!sceneSuppressClick.current)return;
        sceneSuppressClick.current=false;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div
        ref={artRef}
        className="ga-art"
        style={{
          transform: sceneZoom > 1 ? `translate(${scenePan.x}px, ${scenePan.y}px) scale(${sceneZoom})` : undefined,
          transformOrigin: 'center center',
          transition: sceneDragging ? 'none' : 'transform 120ms ease-out',
          touchAction: 'none',
        }}
      >
        <img src="/sprites/midnight-arcade.webp" alt="Midnight Arcade with two couches facing the TV" draggable={false}/>
        <div className="ga-tv" ref={tv} onDoubleClick={()=>playing && fullscreen()}>
          {/* oxlint-disable-next-line react/iframe-missing-sandbox -- Local EmulatorJS WASM runtime needs direct host bridge access. */}
          {host && current ? <iframe key={current.played} ref={frame} title="Game player" tabIndex={-1} allow="autoplay; fullscreen" /> :
            !state.game || host || !info.audio ? <div className="ga-idle">
              <Gamepad2/><span>{state.game && !host?'Local play only':'No game running'}</span>
            </div> : <div className="ga-stream" ref={screen}/>}
          {host && current && !ready && <div className="ga-idle">Starting {title}</div>}
          {isFullscreen && virtualPadNode}
        </div>
        {state.game && <div className="ga-plaque">
          <b>{info.audio&&(!host||streaming)?'LIVE':'LOCAL'}</b>
          {host && info.audio && ready && !streaming && <button onClick={shareGame} title="Resume game stream"><Play/></button>}
          <span title={title+' · Hosted by '+playerName(state.game)}>{title}</span>
          <button title="Stream quality" onClick={()=>open('Stream quality')}><Gauge/></button>
          <button title={muted?'Turn the game sound on':'Mute the game'} onClick={()=>mute(!muted)}>{muted?<VolumeX/>:<Volume2/>}</button>
          <button title="Fullscreen (Alt+F)" onClick={fullscreen}><Maximize/></button>
          {(canManage||!info.online[state.game]) && <button aria-label="Stop the game" title="Stop the game" onClick={async()=>{
            await flushBattery();
            if(await act('game',{target:''})){launch(undefined);touchPad(false);fail('');}
          }}><X/></button>}
        </div>}
        {ports.map(([x,y],i)=>{
          const id=state.ports[i], name=playerName(id);
          const own=id===me;
          return <div key={`seat-${x}-${y}`} className="ga-seat" style={{left:x/1672*100+'%',top:y/941*100+'%',width:i<4?'10%':'11%'}}>
            {id && <div className="ga-head" data-muted={blocked(i)}>
              {bubbles[id] && <div className="ga-bubble">{bubbles[id]}</div>}
              <button disabled={own} aria-label={'Direct message with '+name} onClick={()=>onSelect(id)}>
                <Head name={name} palette={info.online[id]?.palette??info.palettes?.[id]}/>
              </button>
            </div>}
            <button data-waiting={!!state.game && i>=capacity} className="ga-chip" data-self={own} data-block={blocked(i)}
              title={own?'Choose input device':id?name:'Join player '+(i+1)}
              onClick={()=>own?open('Input devices'):id?open(canManage?'Couch':'Who is in the room'):sit(i,me)}>
              <b>P{i+1}</b> · <span>{id?name:state.game && i>=capacity?'Queue':'Join'}</span>
            </button>
          </div>;
        })}
      </div>
      {!isFullscreen && !sheet && virtualPadNode}
      {!sheet && notice}
      {!sheet && state.gameRequest && !state.game && (canStart||state.gameRequest.by===me) &&
        <div className="ga-request">
          <Gamepad2/><span>{canStart?playerName(state.gameRequest.by)+' requested':'Requested'} · {state.gameRequest.title}</span>
          {canStart&&<button onClick={()=>open('Game library')}>Review</button>}
          <button title="Dismiss request" onClick={()=>act('gameRequest',{target:''})}><X/></button>
        </div>}
      <div className="ga-dock" data-console-bar>
        <button aria-label="Game library" title="Game library" onClick={()=>open('Game library')}><Gamepad2/><span>Library</span></button>
        <button aria-label="Couch" title="Couch" onClick={()=>open('Couch')}><Sofa/><span>Couch</span></button>
        <button aria-label="Who is in the room" title="Who is in the room" onClick={()=>open('Who is in the room')}><Users/>{roster.length}</button>
        <button aria-label="Game saves" title="Game saves (Alt+S)" disabled={addr.via!=='local'} onClick={()=>open('Game saves')}><Save/><span>Saves</span></button>
        <button aria-label="Input devices" title="Input devices" onClick={()=>open('Input devices')}><Settings2/><span>Input</span></button>
        <button aria-label="Keyboard controls" title="Keyboard controls" onClick={()=>open('Keyboard controls')}><Keyboard/></button>
        {canTouch && <button title="On-screen controller" aria-pressed={touching} onClick={()=>touchPad(!touching)}><Smartphone/></button>}
        <button aria-label="Stream settings" title="Stream quality" onClick={()=>open('Stream quality')}><Gauge/>{host && <span>{fps} fps</span>}</button>
        {sceneZoom > 1 && (
          <button
            aria-label="Reset zoom"
            title="Reset zoom to fit (Ctrl+0)"
            onClick={()=>{setSceneZoom(1);setScenePan({x:0,y:0});}}
          >
            <Maximize/><span>{Math.round(sceneZoom*100)}%</span>
          </button>
        )}
      </div>
    </section>
    {active && sheet && <MediaDrawer title={sheet} icon={<Gamepad2 size={20}/>} close={()=>{cancelStart();open(null);confirm('');}}>
      {notice}
      {conflict && <div className="ga-sheet vc-card">
        <strong>Choose which battery save to continue</strong>
        <small>Your unsynced local progress differs from your synced account save.</small>
        <button onClick={()=>conflict.choose('local')}>This PC · {new Date(conflict.local).toLocaleString()}</button>
        <button onClick={()=>conflict.choose('remote')}>Account · {new Date(conflict.remote).toLocaleString()}</button>
        <button onClick={()=>conflict.choose('cancel')}>Cancel</button>
      </div>}
      {sheet==='Game library' && <div className="ga-library-body" hidden={!!conflict}>
        <ArcadeLibrary addr={addr} address={address} start={start} busy={busy} locked={!!state.game&&!host} requested={state.gameRequest?.id}
          request={async id=>{if(await act('gameRequest',{target:id}))open(null);}}>
        <div className="ga-sheet">
        <input type="search" placeholder="Search games or systems" value={query} onChange={e=>search(e.target.value)}/>
        <div className="vc-card ga-sheet">
          <small>Console core</small>
          <Combobox size="sm" searchable value={core} options={cores.map(c=>({value:c,label:titles[c]||c}))} onChange={pick} ariaLabel="Console core"/>
          <div className="vc-row">
            <label className="ga-upload"> <Upload size={15}/> Open game
              <input hidden type="file" aria-label="Open game" disabled={busy||!canStart} onChange={e=>{
                const rom=e.target.files?.[0];
                if(!rom)return;
                const system=systems[rom.name.split('.').pop()!.toLowerCase()]||core;
                void start({key:system+':'+rom.name+':'+rom.size,core:system,rom,bios,played:0});
                e.target.value='';
              }}/>
            </label>
            <label className="cursor-pointer truncate">{bios?.name||'Add BIOS'}<input hidden type="file" onChange={e=>firmware(e.target.files?.[0])}/></label>
            {bios && <button onClick={()=>firmware(undefined)}>Clear</button>}
          </div>
          <small>Use your own files. Games, BIOS and local slots stay on this PC. {info.audio?'Guests receive the live stream.':'Audio is disabled. Local play only.'}</small>
        </div>
        <strong>Recently played · {results.length}</strong>
        {!shelf.length && <small>Open a game to add it to this library.</small>}
        {results.slice(0,limit).map(g=>
          <div key={g.rom.webkitRelativePath||g.key} className="vc-row">
            <button disabled={!canStart||busy} className="flex-1" onClick={()=>start({...g,bios:bios??g.bios})}><Play size={14}/><span className="truncate">{g.rom.name}</span></button>
            <small>{titles[g.core]||g.core}</small>
            {remove===g.key?<><button onClick={()=>confirm('')}>Cancel</button><button onClick={()=>store('games',s=>s.delete(g.key)).then(refresh).catch(e=>fail(String(e)))}>Remove</button></>:
              <button title="Remove from library" onClick={()=>confirm(g.key)}><Trash2 size={14}/></button>}
          </div>)}
        {limit<results.length && <button onClick={()=>more(limit+40)}>Show more</button>}
        </div>
        </ArcadeLibrary>
      </div>}
      {sheet==='Game saves' && <div className="ga-sheet">
        <div className="vc-row">
          <strong className="flex-1">{title}</strong>
          <input ref={importRef} hidden type="file" accept=".srm,.sav,.state,.vcsave" onChange={e=>{
            const f=e.target.files?.[0];e.currentTarget.value='';if(f)void importSaveFile(f);
          }}/>
          <button disabled={busy||!ready} onClick={()=>importRef.current?.click()} title="Import a .state or .srm file"><Upload size={14}/> Import</button>
          <button disabled={busy} onClick={()=>void listSaves().catch(e=>fail(String(e)))} title="Refresh saves"><RefreshCw size={14}/></button>
        </div>
        <div className="vc-card ga-sheet">
          <label><input type="checkbox" checked={batteryOn} onChange={e=>{
            const value=e.target.checked;
            setBatteryOn(value);localStorage.setItem('vcore.arcade.battery',value?'on':'off');
          }}/>Sync in-game battery saves per user</label>
          <small>Your progress follows your account across every room. Changes sync every five seconds and when you stop.</small>
          {batteryStatus&&<small role="status">{batteryStatus}</small>}
        </div>
        <Combobox size="sm" value={slot} options={['1','2','3','4','5','auto'].map(value=>({value,label:value==='auto'?'Auto save':'Slot '+value}))} onChange={choose} ariaLabel="Save slot"/>
        <div className="vc-row"><button className="vc-primary flex-1" disabled={!ready||slot==='auto'} onClick={()=>save(false)}><Save size={14}/> Quick save</button>
          <button className="flex-1" disabled={!ready} onClick={()=>save(true)}>Quick load</button></div>
        <label><input type="checkbox" checked={autosave} onChange={e=>{auto(e.target.checked);localStorage.setItem('vcore.arcade.auto',String(e.target.checked));}}/> Auto save every 90 seconds</label>
        <div className="vc-row">
          <strong className="flex-1">My saved states</strong>
          <button aria-pressed={saveScope==='game'} disabled={!activeGameId} onClick={()=>setSaveScope('game')}>This game</button>
          <button aria-pressed={saveScope==='all'} onClick={()=>setSaveScope('all')}>All games</button>
        </div>
        <small>Saved per user (not per room). Loading replaces the running game state for everyone watching.</small>
        <div className="vc-row"><input type="search" className="flex-1" placeholder="Label (e.g. Before boss fight)" maxLength={60} value={label} onChange={e=>rename(e.target.value)}/>
          <button disabled={busy||!ready} onClick={()=>void userSaveSnapshot(undefined,'save')}>Save snapshot</button></div>
        {!userStates.length && <small>No saved states here yet.</small>}
        {userStates.map(s=>{
          const sameGame=!!activeGameId && s.game===activeGameId;
          return <div key={s.id} className="vc-card vc-row">
            {s.thumb && <img src={s.thumb} alt="" style={{width:56,height:42,borderRadius:6,objectFit:'cover',border:'1px solid var(--border)',flexShrink:0}}/>}
            <div className="flex-1 min-w-0">
              <div className="truncate font-semibold">{s.label || (s.slot==='auto'?'Auto save':s.slot==='snapshot'?'Snapshot':'Slot '+s.slot)}</div>
              <small>{s.title || s.romName} · {(s.size/1024).toFixed(0)} KB · {new Date(s.updated).toLocaleString()}</small>
            </div>
            {pendingLoad===s.id && <button onClick={()=>confirmLoad('')}>Cancel</button>}
            <button disabled={busy||!ready||!sameGame} title={sameGame?'Load this state':'Open '+s.title+' to load this state'}
              onClick={()=>pendingLoad===s.id?void userSaveSnapshot(s,'load'):confirmLoad(s.id)}>{pendingLoad===s.id?'Confirm':'Load'}</button>
            {sameGame && <button disabled={busy||!ready} title={pendingOverwriteState===s.id?'Click again to overwrite':'Overwrite with current state'}
              onClick={()=>pendingOverwriteState===s.id?void userSaveSnapshot(s,'overwrite'):setPendingOverwriteState(s.id)}>
              {pendingOverwriteState===s.id?'Sure?':<Save size={13}/>}</button>}
            <button disabled={busy} title="Download .state file" onClick={()=>void downloadUserState(s)}><Download size={13}/></button>
            <button disabled={busy} title={pendingDeleteState===s.id?'Click again to delete':'Delete save'}
              onClick={()=>pendingDeleteState===s.id?void userSaveSnapshot(s,'delete'):setPendingDeleteState(s.id)}>
              {pendingDeleteState===s.id?'Sure?':<Trash2 size={13}/>}</button>
          </div>;
        })}
      </div>}
      {sheet==='Couch' && <div className="ga-sheet">
        <div className="vc-row">
          <small className="flex-1">
            {state.game ? capacity+' active ports. ' : ''}
            {canLocalMulti ? 'Same-PC multiplayer: sit yourself on P1, P2… and pick a separate controller or keyboard for each.' : 'Choose a seat.'}
          </small>
          {canLocalMulti && mine.length < capacity && (
            <button
              className="vc-primary"
              onClick={() => {
                const free = ports.findIndex((_, i) => i < capacity && !state.ports[i]);
                if (free >= 0) sit(free, me, true);
              }}
            >
              + Add local player
            </button>
          )}
        </div>
        {ports.map(([x,y],i)=>{
          const id=state.ports[i];
          const isMine=id===me;
          return <div key={`couch-${x}-${y}`} className="vc-card" style={{display:'flex',flexDirection:'column',gap:6,padding:8}}>
            <div className="vc-row">
              <b>P{i+1}</b>
              {canManage?<div className="min-w-0 flex-1"><Combobox size="sm" searchable ariaLabel={'Player '+(i+1)} value={id||''}
                options={[{value:'',label:'Empty'},...roster.map(value=>({value,label:playerName(value)+(value===me?' (you)':'')}))]}
                onChange={value=>sit(i,value,canLocalMulti && value===me)}/></div>:<span className="flex-1">{id?playerName(id):'Empty'}</span>}
              {id && canManage && <button aria-pressed={blocked(i)} onClick={()=>act('mute',{index:i,target:id,enabled:!blocked(i)})}>{blocked(i)?'Allow':'Block'}</button>}
              {(!id||isMine) && <button onClick={()=>sit(i,isMine?'':me,canLocalMulti)}>{isMine?'Leave':'Join'}</button>}
            </div>
            {isMine && (
              <div className="vc-row" style={{paddingLeft:24}}>
                <small style={{minWidth:46}}>Input</small>
                <div className="flex-1 min-w-0">
                  <Combobox
                    size="sm"
                    value={device(i)}
                    ariaLabel={'P'+(i+1)+' input device'}
                    options={deviceOptions}
                    onChange={value=>chooseDevice(i,value)}
                  />
                </div>
              </div>
            )}
          </div>;
        })}
        {pads.length>0 && (
          <div className="ga-pad-list">
            <small>Detected controllers</small>
            {pads.map(p=>{
              const live=activePads.includes(p.index);
              return (
                <div key={p.index} className={`ga-pad-chip${live?' active':''}`}>
                  <span className={`ga-pad-dot${live?' live':''}`}/>
                  <span className="truncate">{gamePadLabel(p,pads)}</span>
                  <span className="ga-pad-meta">{live?'ACTIVE':p.standard?'Standard':'HID'}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>}
      {sheet==='Who is in the room' && <div className="ga-sheet">
        {['On the couch','Watching'].map((name,i)=><div key={name} className="ga-sheet"><strong>{name}</strong>
          {roster.filter(id=>Object.values(state.ports).includes(id)===!i).map(id=>
            <button key={id} disabled={id===me} onClick={()=>{open(null);onSelect(id);}}>{playerName(id)} {id===me && '(you)'} {state.game===id && ' · Host'}
              <small>{ports.flatMap((_,n)=>state.ports[n]===id?['P'+(n+1)]:[]).join(', ')}</small></button>)}</div>)}
      </div>}
      {sheet==='Input devices' && <div className="ga-sheet">
        {mine.some(i=>i>=capacity) && <small>Waiting for an active port. Ask the host to move you in Couch.</small>}
        {!mine.length && <button onClick={()=>open('Couch')}>Join a seat</button>}
        {mine.map(i=><div className="vc-row" key={i}><b>P{i+1}</b>
          <div className="flex-1 min-w-0"><Combobox size="sm" value={device(i)} ariaLabel={'P'+(i+1)+' input'} options={deviceOptions}
            onChange={value=>chooseDevice(i,value)}/></div><button onClick={()=>sit(i,'')}>Leave seat</button></div>)}
        <div className="ga-pad-list">
          <small>Detected controllers ({pads.length})</small>
          {!pads.length ? (
            <small>No controller detected yet. Plug one in via USB/Bluetooth and press any button to wake it up.</small>
          ) : pads.map(p=>{
            const live=activePads.includes(p.index);
            return (
              <div key={p.index} className={`ga-pad-chip${live?' active':''}`}>
                <span className={`ga-pad-dot${live?' live':''}`}/>
                <span className="truncate">{gamePadLabel(p,pads)}</span>
                <span className="ga-pad-meta">{live?'ACTIVE':p.standard?'Standard':'HID'}</span>
              </div>
            );
          })}
        </div>
        <small>Tip: For 2P on one keyboard, pick <b>Keyboard P1 (Arrows)</b> and <b>Keyboard P2 (WASD)</b> on separate seats in Couch.</small>
        <div className="vc-row">
          <button onClick={()=>open('Keyboard controls')}><Keyboard size={14}/> Keyboard controls</button>
          {canTouch && <button aria-pressed={touching} onClick={()=>{touchPad(!touching);open(null);}}><Smartphone size={14}/> {touching?'Hide':'Show'} on-screen pad</button>}
        </div>
      </div>}
      {sheet==='Keyboard controls' && <div className="ga-sheet">
        <div className="vc-row" style={{justifyContent:'space-between'}}>
          <div style={{display:'flex',alignItems:'center',gap:'8px',minWidth:0}}>
          <button type="button" className="ga-back-btn" onClick={goBack} aria-label="Back to previous menu" title="Back">
            <ArrowLeft size={14}/> Back
          </button>
          <div className="ga-seg" role="tablist">
            <button type="button" aria-pressed={hintProfile==='k1'} onClick={()=>setHintProfile('k1')}>K1 · Arrows</button>
            <button type="button" aria-pressed={hintProfile==='k2'} onClick={()=>setHintProfile('k2')}>K2 · WASD (P2)</button>
          </div>
          </div>
          <small>{activeHint.pad}</small>
        </div>
        <div className="ga-kpick" aria-label="Console layout">
          {hintConsoles(liveSysKey).map(key=>(
            <button key={key} type="button" className="ga-kchip" aria-pressed={activeHint.systemKey===key} onClick={()=>setHintConsole(key)}>
              {consoleLabel(key)}
              {state.game && liveSysKey===key && <span className="ga-kchip-live">PLAYING</span>}
            </button>
          ))}
        </div>
        {activeHint.groups.map(group=>(
          <div key={group.title} className="ga-kgroup">
            <span className="ga-kgroup-title">{group.title}</span>
            <div className="ga-kgrid">
              {group.rows.map(r=>(
                <div key={r.button} className="ga-krow">
                  <span>{r.button}</span>
                  <span className="ga-krow-line"/>
                  <kbd>{r.key}</kbd>
                </div>
              ))}
            </div>
          </div>
        ))}
        {activeHint.unbound.length>0 && (
          <div className="ga-kwarn">Not bound on keyboard: {activeHint.unbound.join(', ')}. Use a controller or the on-screen pad for these.</div>
        )}
        {activeHint.analog && (
          <div className="ga-kwarn">This console uses an analog stick or C-pad. A controller or the on-screen controller gives full control.</div>
        )}
        <small>Alt+F toggles fullscreen · Alt+S opens saves · Same-PC 2P: pair K1 (Arrows) with K2 (WASD).</small>
      </div>}
      {sheet==='Stream quality' && <div className="ga-sheet">
        {canStart && <>
          <div className="vc-row">Frame rate {[30,60].map(n=><button key={n} aria-pressed={n===fps} onClick={()=>rate(n)}>{n} fps</button>)}</div>
          <div className="vc-row">Capture limit {[480,720].map(n=><button key={n} aria-pressed={n===height} onClick={()=>resize(n)}>{n}p</button>)}</div>
          <small>Use 30 fps and 480p on slower connections. The game keeps its native resolution if smaller.</small>
        </>}
        <strong>Connection</strong>
        {stats.length?stats.map((v)=><div key={v} className="vc-card">{v}</div>):<small>No connected players yet.</small>}
      </div>}
    </MediaDrawer>}
  </>;
}
