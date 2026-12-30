import {useEffect, useState} from 'react';
import { useCommittedRef } from '../lib/use-committed-ref';
import {Check, ChevronUp, ChevronDown, GripVertical, Play, Trash2, X, Pencil, Timer, ListPlus} from 'lucide-react';
import {Combobox} from './ui/Combobox';
import {useMix} from '../lib/music-mixer';
import {vcoreApi, type PresenceSnapshot} from '../lib/api';

type Entry={id:string;name:string;approved:boolean;by:string};
type Playlist={name:string;tracks:string[]};
type Focus={start:number;work:number;rest:number;resting:boolean;main:string;pause:string};
export type Social={
  queue:Entry[];lists:Record<string,Playlist>;auto:boolean;manager:boolean;
  listeners:string[];votes:number;voted:boolean;threshold:number;focus:Focus|null;now:number;
};
type Actions={
  social:Social;
  send:(cmd:string,data?:object)=>Promise<void>;
  title:(id:string)=>string;
  play:(id:string,playlist:string)=>void;
  dequeue:(id:string)=>void;
  control:boolean;
};
export function Queue({social:s,send,title,dequeue,control}:Actions){
  const queue=s.queue.filter(e=>e.approved);
  const requests=s.queue.filter(e=>!e.approved);
  function move(id:string,to:string) {
    if(id!==to && queue.some(e=>e.id===id)) void send('reorder',{id,to});
  }
  return <div className="vm-tools">
    {s.manager && <label><input type="checkbox" checked={s.auto} onChange={e=>send('autoApprove',{enabled:e.target.checked})}/>Auto-approve new requests</label>}
    <strong>Up next · {queue.length}</strong>
    {!queue.length && <small>Use the queue button beside a track in Library.</small>}
    {queue.map(({id,name},i)=><div key={id} className="vc-row vm-entry" draggable={s.manager}
      onDragStart={e=>e.dataTransfer.setData('text/plain',id)}
      onDragOver={e=>{if(s.manager)e.preventDefault();}}
      onDrop={e=>{e.preventDefault(); if(s.manager)move(e.dataTransfer.getData('text/plain'),id);}}>
      {s.manager && <GripVertical size={14}/>}
      <div className="min-w-0 flex-1"><div className="truncate">{title(id)}</div><small>Requested by {name}</small></div>
      {control && <button title="Play now" onClick={()=>dequeue(id)}><Play size={14}/></button>}
      {s.manager && <>
        <button title="Move up" disabled={!i} onClick={()=>move(id,queue[i-1].id)}><ChevronUp size={14}/></button>
        <button title="Move down" disabled={i===queue.length-1} onClick={()=>move(id,queue[i+1].id)}><ChevronDown size={14}/></button>
        <button title="Remove from queue" onClick={()=>send('dismiss',{id})}><X size={14}/></button>
      </>}
    </div>)}
    <strong>Requests · {requests.length}</strong>
    {!requests.length && <small>No pending requests.</small>}
    {requests.map(({id,name})=><div key={id} className="vc-row vm-entry">
      <div className="min-w-0 flex-1"><div className="truncate">{title(id)}</div><small>{name}</small></div>
      {s.manager && <><button title="Approve" onClick={()=>send('approve',{id})}><Check size={16}/> Approve</button>
      <button title="Reject" onClick={()=>send('dismiss',{id})}><X size={16}/></button></>}
    </div>)}
  </div>;
}

export function Playlists({social:s,send,title,play,control,all}: Actions & {all:string[]}) {
  const [name,setName]=useState('');
  const [rename,setRename]=useState('');
  const [opened,open]=useState('');
  const [remove,confirm]=useState('');
  const [adding,add]=useState(false);
  const [ids,select]=useState<string[]>([]);
  const [query,search]=useState('');
  return <div className="vm-tools">
    {s.manager && <form className="vc-row" onSubmit={e=>{
      e.preventDefault();
      if(!name.trim())return;
      void send(rename?'renameList':'createList',{list:rename,name:name.trim()});
      setName('');setRename('');
    }}>
      <input className="flex-1" type="search" placeholder={rename?'Rename playlist':'New playlist'} maxLength={60} value={name} onChange={e=>setName(e.target.value)}/>
      <button className="vc-primary" disabled={!name.trim()}>{rename?'Save':'Create'}</button>
      {rename && <button type="button" title="Cancel rename" onClick={()=>{setRename('');setName('');}}><X size={14}/></button>}
    </form>}
    {!Object.keys(s.lists).length && <small>No playlists yet. Playlists can include global and channel tracks without copying the files.</small>}
    {Object.entries(s.lists).map(([list,p])=><section key={list} className="vm-entry">
      <div className="vc-row">
        <button className="flex-1" aria-expanded={opened===list} onClick={()=>{open(opened===list?'':list);add(false);select([]);search('');}}>
          <strong className="flex-1 text-left truncate">{p.name}</strong><small>{p.tracks.length}</small><ChevronDown size={14}/>
        </button>
        {control && <button title="Play playlist" disabled={!p.tracks.length} onClick={()=>play(p.tracks[0],list)}><Play size={15}/></button>}
        {s.manager && <><button title="Rename playlist" onClick={()=>{setRename(list);setName(p.name);}}><Pencil size={14}/></button>
        <button title="Delete playlist" onClick={()=>confirm(list)}><Trash2 size={14}/></button></>}
      </div>
      {remove===list && <div className="vc-row"><small>Delete playlist and keep files?</small><button onClick={()=>confirm('')}>Cancel</button><button onClick={()=>send('deleteList',{list})}>Delete</button></div>}
      {opened===list && <>
        {p.tracks.map(id=><div key={id} className="vc-row">
          <button className="flex-1" disabled={!control} onClick={()=>play(id,list)}><Play size={12}/><span className="truncate flex-1 text-left">{title(id)}</span></button>
          {s.manager && <button title="Remove from playlist" onClick={()=>send('listTracks',{list,ids:[id],remove:true})}><X size={14}/></button>}
        </div>)}
        {s.manager && <button onClick={()=>add(!adding)}><ListPlus size={16}/>{adding?'Cancel':'Add tracks'}</button>}
        {adding && <div className="vm-tools">
          <input type="search" placeholder="Search library" value={query} onChange={e=>search(e.target.value)}/>
          <button className="vc-primary" disabled={!ids.length} onClick={()=>{void send('listTracks',{list,ids});add(false);select([]);}}>Add selected ({ids.length})</button>
          {all.filter(id=>!p.tracks.includes(id) && title(id).toLowerCase().includes(query.toLowerCase())).map(id=>
            <label key={id}><input type="checkbox" checked={ids.includes(id)} onChange={e=>select(e.target.checked?[...ids,id]:ids.filter(k=>k!==id))}/>{title(id)}</label>)}
        </div>}
      </>}
    </section>)}
  </div>;
}

export function Mixer(){
  const [mix,set]=useMix();
  return <div className="vm-tools">
    <strong>Personal audio</strong>
    {(['voice','screen','fade'] as const).map((key,i)=>
      <label key={key}>{['Voice','Screen audio','Crossfade'][i]}
        <input className="flex-1" type="range" min={0} max={i===2?6:100} value={mix[key]} onChange={e=>set({[key]:Number(e.target.value)})}/>
        {mix[key]}{i===2?'s':'%'}
      </label>)}
    {(['duck','normalize','cinema'] as const).map((key,i)=>
      <label key={key}><input type="checkbox" checked={mix[key]} onChange={e=>set({[key]:e.target.checked})}/>
        {['Lower music while people speak','Balance track levels','Lower music during Cinema screenings'][i]}
      </label>)}
    <strong>Equalizer</strong>
    <div className="vc-moods">
      {Object.entries({Flat:[0,0,0],Bass:[6,0,-1],Vocal:[-2,5,2]}).map(([eq,[bass,mid,high]])=>
        <button key={eq} aria-pressed={mix.eq===eq} onClick={()=>set({eq,bass,mid,high})}>{eq}</button>)}
    </div>
    {(['bass','mid','high'] as const).map((k,i)=><label key={k}>{['Low','Mid','High'][i]}
      <input type="range" className="flex-1" min={-10} max={10} value={mix[k]} onChange={e=>set({eq:'Custom',[k]:Number(e.target.value)})}/>{mix[k]} dB
    </label>)}
  </div>;
}

export function useFocusSession(s:Social|undefined,user?:string,notify?:(p:PresenceSnapshot)=>void) {
  const [personal,start]=useState<Focus|null>(null);
  const [opted,opt]=useState(false);
  const [time,tick]=useState(Date.now);
  const [offset, setOffset] = useState(0);
  const serverTime = s?.now;
  useEffect(() => {
    if (serverTime === undefined) return;
    const t = window.setTimeout(() => setOffset(serverTime - Date.now()), 0);
    return () => window.clearTimeout(t);
  }, [serverTime]);
  const session=personal || s?.focus;
  const sessionStart = session?.start;
  useEffect(()=>{
    if(sessionStart === undefined) return;
    const initTimer = window.setTimeout(()=>tick(Date.now()), 0);
    const timer=setInterval(()=>tick(Date.now()),1000);
    return ()=>{window.clearTimeout(initTimer);clearInterval(timer);};
  }, [sessionStart]);
  const hasSocial = !!s;
  const [prevSocialSession, setPrevSocialSession] = useState(`${sessionStart ?? ''}|${hasSocial ? 1 : 0}`);
  const socialSessionKey = `${sessionStart ?? ''}|${hasSocial ? 1 : 0}`;
  if (prevSocialSession !== socialSessionKey) {
    setPrevSocialSession(socialSessionKey);
    if (sessionStart === undefined && hasSocial) opt(false);
  }
  const elapsed=session ? time+(personal?0:offset)-session.start : 0;
  const resting=!!session && elapsed>=session.work*60000;
  const seconds=session ? Math.max(0,Math.ceil(((session.work+(resting?session.rest:0))*60000-elapsed)/1000)) : 0;
  const label=seconds ? (resting?'Break ':'Focus ')+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'):'';
  if (!seconds && resting) {
    if (personal) start(null);
    if (opted) opt(false);
  }
  // Write presence once on entry. Countdown ticks must not renew it or undo a manual change.
  const secondsRef = useCommittedRef(seconds);
  const notifyRef = useCommittedRef(notify);
  useEffect(()=>{
    const remaining = secondsRef.current;
    if(!user || !opted || sessionStart === undefined || resting || !remaining) return;
    let ended=false;
    const old=vcoreApi.getPresence(user);
    const write=old.then(async prev=>{
      if(ended || prev.manualStatus==='invisible')return;
      const saved=await vcoreApi.setPresence(user,{message:'Focusing',expiresInMinutes:Math.ceil(remaining/60)});
      if(!ended)notifyRef.current?.(saved);
      return saved;
    }).catch(()=>undefined);
    const currentNotify = notifyRef.current;
    return ()=>{
      ended=true;
      void write.then(async saved=>{
        if(!saved)return;
        const current=await vcoreApi.getPresence(user);
        if(current.message!=='Focusing' || current.messageExpiresAt!==saved.messageExpiresAt)return;
        const prev=await old;
        const mins=prev.messageExpiresAt?Math.ceil((Date.parse(prev.messageExpiresAt)-Date.now())/60000):0;
        const restored=await vcoreApi.setPresence(user,{message:prev.messageExpiresAt && !(mins>0)?null:prev.message??null,expiresInMinutes:Math.max(0,mins||0)});
        currentNotify?.(restored);
      }).catch(()=>{});
    };
  },[user, opted, sessionStart, resting, secondsRef, notifyRef]);
  return {personal,start,opted,opt,label,resting};
}
export function FocusPanel({s,send,timer,listen}: {s:Social;send:Actions['send'];timer:ReturnType<typeof useFocusSession>;listen:()=>void}) {
  const [work,setWork]=useState(25),[rest,setRest]=useState(5);
  const [main,setMain]=useState(''),[pause,setPause]=useState('');
  const options=[{value:'',label:'Keep current music'},...Object.entries(s.lists).filter(([,p])=>p.tracks.length).map(([value,p])=>({value,label:p.name}))];
  return <div className="vm-tools">
    <strong><Timer size={16}/> Focus session</strong>
    {timer.label ? <>
      <h2 className="text-2xl tabular-nums">{timer.label}</h2>
      <small>{timer.personal?'Personal timer':'Shared timer'}</small>
      {!timer.personal && !timer.opted && <button className="vc-primary" onClick={()=>{timer.opt(true);listen();}}>Join session</button>}
      {timer.opted && <button onClick={()=>{timer.opt(false);timer.start(null);}}>Leave session</button>}
      {!timer.personal && s.manager && <button onClick={()=>send('stopFocus')}>End for everyone</button>}
    </> : <>
      <div className="vc-row">Focus {[25,50].map(n=><button key={n} aria-pressed={work===n} onClick={()=>setWork(n)}>{n} min</button>)}</div>
      <div className="vc-row">Break {[5,10].map(n=><button key={n} aria-pressed={rest===n} onClick={()=>setRest(n)}>{n} min</button>)}</div>
      <small>Starting or joining sets your status message to Focusing during work.</small>
      <button className="vm-entry" onClick={()=>{timer.start({work,rest,start:Date.now(),main:'',pause:'',resting:false});timer.opt(true);}}>Start personal timer</button>
      {s.manager && <>
        <strong>Room music</strong>
        <small>Focus playlist</small><Combobox ariaLabel="Focus playlist" options={options} value={main} onChange={setMain}/>
        <small>Break playlist</small><Combobox ariaLabel="Break playlist" options={options} value={pause} onChange={setPause}/>
        <button className="vc-primary" onClick={()=>{listen();timer.opt(true);void send('focus',{work,rest,main,pause});}}>Start room session</button>
      </>}
    </>}
  </div>;
}
