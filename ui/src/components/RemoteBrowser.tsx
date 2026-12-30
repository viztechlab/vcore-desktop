import { useEffect, useRef, useState } from 'react';
import { useCommittedRef } from '../lib/use-committed-ref';
import {
  ArrowLeft,
  ArrowRight,
  RotateCw,
  Laptop,
  Cloud,
  Shield,
  Plus,
  Minus,
  X,
  Maximize,
  Download,
  Camera,
  Power,
  Smartphone,
  Tablet,
  Trash2,
  PenTool,
  Send,
  MousePointer2,
  SquareDashed,
  Copy,
  Scissors,
  ClipboardPaste,
  MessageSquarePlus,
} from 'lucide-react';
import { getWsBase, req } from '../lib/api';
import { Combobox } from './ui/Combobox';

type PickedElement = {
  selector: string;
  tag: string;
  html: string;
  href?: string | null;
  box: { x: number; y: number; width: number; height: number };
};
type ContextMenuState = { x: number; y: number; href?: string | null };
type Tab = { index:number; url:string; title:string; profile:string };
type BrowserState = { visible:boolean; mode?:string; tabs:Tab[]; activeIndex:number; url:string; viewport?:{width:number;height:number} };
type Props = {
  thread:string;
  workspace:string;
  name:string;
  visible:boolean;
  local:()=>void;
  expand?:()=>void;
  close?:()=>void;
  nonce?:number;
  onAttachAnnotation?:(text:string)=>void;
};

const VIEWPORT_PRESETS = [
  { id: 'fit', label: 'Fit panel', width: 0, height: 0 },
  { id: 'desktop', label: 'Desktop (1280×800)', width: 1280, height: 800 },
  { id: 'laptop', label: 'Laptop (1024×768)', width: 1024, height: 768 },
  { id: 'tablet', label: 'Tablet (768×1024)', width: 768, height: 1024 },
  { id: 'mobile', label: 'Mobile (390×844)', width: 390, height: 844 },
  { id: 'custom', label: 'Custom…', width: -1, height: -1 },
] as const;

type ViewportChoice = { fitPanel: boolean; width: number; height: number; presetId: string };

function readSavedViewport(thread: string): ViewportChoice {
  const fallback: ViewportChoice = { fitPanel: true, width: 1280, height: 800, presetId: 'fit' };
  if (!thread || typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(`vcore.remoteBrowser.viewport.${thread}`);
    if (!raw) return fallback;
    const p = JSON.parse(raw) as Partial<ViewportChoice>;
    return {
      fitPanel: p.fitPanel !== false,
      width: typeof p.width === 'number' && p.width >= 320 ? p.width : 1280,
      height: typeof p.height === 'number' && p.height >= 240 ? p.height : 800,
      presetId: typeof p.presetId === 'string' ? p.presetId : p.fitPanel === false ? 'custom' : 'fit',
    };
  } catch {
    return fallback;
  }
}

export function RemoteBrowser({thread,workspace,name,visible,local,expand,close,nonce,onAttachAnnotation}:Props) {
  const surface=useRef<HTMLCanvasElement>(null);
  const stageRef=useRef<HTMLDivElement>(null);
  const ws=useRef<WebSocket|null>(null);
  const [state,setState]=useState<BrowserState>();
  const [url,setUrl]=useState('');
  const focused=useRef(false);
  const [error,setError]=useState('');
  const [connected,setConnected]=useState(false);
  const [paused,pause]=useState(false);
  const [preset,setPreset]=useState('standard');
  const [mode,setMode]=useState<'headless'|'stealth'>('headless');
  const [switchingMode,setSwitchingMode]=useState(false);
  const [viewport,setViewport]=useState<ViewportChoice>(()=>readSavedViewport(thread));
  const [deviceBarOpen,setDeviceBarOpen]=useState(false);
  const [customW,setCustomW]=useState(()=>String(readSavedViewport(thread).width));
  const [customH,setCustomH]=useState(()=>String(readSavedViewport(thread).height));
  const [zoom,setZoom]=useState(1);
  const [annotating,setAnnotating]=useState(false);
  const [annotateMode,setAnnotateMode]=useState<'element'|'region'>('element');
  const [annotateNote,setAnnotateNote]=useState('');
  const [pickedElement,setPickedElement]=useState<PickedElement|null>(null);
  const [pickingElement,setPickingElement]=useState(false);
  const [ctxMenu,setCtxMenu]=useState<ContextMenuState|null>(null);
  const [annotateBox,setAnnotateBox]=useState<{x1:number;y1:number;x2:number;y2:number;px1:number;py1:number;px2:number;py2:number}|null>(null);
  const annotateDragRef=useRef<{x1:number;y1:number;px1:number;py1:number}|null>(null);
  const lastResizedRef=useRef<{w:number;h:number}>({w:0,h:0});
  const [downloads,setDownloads]=useState<string[]>([]);
  const [retry,reconnect]=useState(0);
  const call=(action:string,args:Record<string,unknown>={})=>req<{
    ok?:boolean;
    error?:string;
    state?:BrowserState;
    dataUrl?:string;
    downloads?:{name:string}[];
    text?:string;
    html?:string;
    selector?:string;
    tag?:string;
    href?:string|null;
    box?:{x:number;y:number;width:number;height:number};
  }>(
    '/api/ai-cowork/threads/'+encodeURIComponent(thread)+'/browser/remote',
    {method:'POST',body:JSON.stringify({...args,action,workspace})});
  const refresh=async()=>{
    const result=await call('state');
    if(result.state){
      setState(result.state);
      if(result.state.mode==='stealth'||result.state.mode==='headless')setMode(result.state.mode);
      if(!focused.current)setUrl(result.state.url||'');
    }
    return result.state;
  };
  const toggleStealth=async()=>{
    if(switchingMode||!workspace||!thread)return;
    const nextMode:'headless'|'stealth'=mode==='stealth'?'headless':'stealth';
    setSwitchingMode(true);
    setError('');
    try{
      const currentUrl=state?.url||url||'';
      await call('close').catch(()=>{});
      await call('open',{preset,mode:nextMode,...(currentUrl&&/^https?:\/\//i.test(currentUrl)?{url:currentUrl}:{})});
      setMode(nextMode);
      await refresh();
      reconnect(x=>x+1);
    }catch(e){
      setError(String(e));
    }finally{
      setSwitchingMode(false);
    }
  };
  const act=async(action:string,args:Record<string,unknown>={})=>{
    try{
      setError('');
      const result=await call(action,args);
      if(action==='close'){pause(true);setState(undefined);return;}
      if(action==='downloads'){setDownloads(result.downloads?.map(d=>d.name)??[]);return;}
      if(action==='screenshot' && result.dataUrl){
        const link=document.createElement('a');link.href=result.dataUrl;link.download='remote.jpg';link.click();return;
      }
      await refresh();
    }catch(e){setError(String(e))}
  };
  const saveViewport=(next:ViewportChoice)=>{
    setViewport(next);
    try{window.localStorage.setItem(`vcore.remoteBrowser.viewport.${thread}`,JSON.stringify(next));}catch{}
  };
  const sendResize=async(w:number,h:number)=>{
    const cw=Math.max(320,Math.min(2560,Math.round(w)));
    const ch=Math.max(240,Math.min(1600,Math.round(h)));
    if(lastResizedRef.current.w===cw&&lastResizedRef.current.h===ch)return;
    lastResizedRef.current={w:cw,h:ch};
    try{
      await call('resize',{width:cw,height:ch});
      await refresh();
    }catch(e){
      setError(String(e));
    }
  };
  const applyViewportPreset=(id:string)=>{
    const found=VIEWPORT_PRESETS.find(p=>p.id===id);
    if(!found)return;
    if(found.id==='fit'){
      const next:ViewportChoice={fitPanel:true,width:viewport.width,height:viewport.height,presetId:'fit'};
      saveViewport(next);
      lastResizedRef.current={w:0,h:0};
      const el=stageRef.current;
      if(el&&connected)void sendResize(el.clientWidth,el.clientHeight);
    }else if(found.width>0){
      const next:ViewportChoice={fitPanel:false,width:found.width,height:found.height,presetId:found.id};
      saveViewport(next);
      setCustomW(String(found.width));
      setCustomH(String(found.height));
      if(connected)void sendResize(found.width,found.height);
    }
  };
  const applyCustomDimensions=(e:React.FormEvent)=>{
    e.preventDefault();
    const w=parseInt(customW,10);
    const h=parseInt(customH,10);
    if(!Number.isFinite(w)||!Number.isFinite(h)||w<320||h<240){
      setError('Enter dimensions of at least 320×240.');
      return;
    }
    const cw=Math.min(2560,w);
    const ch=Math.min(1600,h);
    saveViewport({fitPanel:false,width:cw,height:ch,presetId:'custom'});
    if(connected)void sendResize(cw,ch);
  };
  const adjustZoom=(delta:number)=>{
    setZoom(z=>Math.max(0.5,Math.min(2,Math.round((z+delta)*10)/10)));
  };
  const clearSessionAndReload=async()=>{
    if(!workspace||!thread)return;
    setError('');
    try{
      const currentUrl=state?.url||url||'';
      await call('close').catch(()=>{});
      await call('open',{preset,mode,...(currentUrl&&/^https?:\/\//i.test(currentUrl)?{url:currentUrl}:{})});
      await refresh();
      reconnect(x=>x+1);
    }catch(e){
      setError(String(e));
    }
  };
  const mapBoxToStage=(box:{x:number;y:number;width:number;height:number})=>{
    if(!surface.current||!stageRef.current)return null;
    const cRect=surface.current.getBoundingClientRect();
    const sRect=stageRef.current.getBoundingClientRect();
    const vpW=state?.viewport?.width||surface.current.width||1;
    const vpH=state?.viewport?.height||surface.current.height||1;
    const scaleX=cRect.width/vpW;
    const scaleY=cRect.height/vpH;
    const ox=cRect.left-sRect.left;
    const oy=cRect.top-sRect.top;
    return {
      x1:ox+box.x*scaleX,
      y1:oy+box.y*scaleY,
      x2:ox+(box.x+box.width)*scaleX,
      y2:oy+(box.y+box.height)*scaleY,
      px1:Math.round(box.x),
      py1:Math.round(box.y),
      px2:Math.round(box.x+box.width),
      py2:Math.round(box.y+box.height),
    };
  };
  const inspectElementAt=async(p:{x:number;y:number}):Promise<PickedElement|null>=>{
    if(!workspace||!thread)return null;
    setPickingElement(true);
    setError('');
    try{
      const res=await call('element',{x:p.x,y:p.y});
      if(res.ok===false||!res.selector||!res.box){
        setPickedElement(null);
        setAnnotateBox(null);
        if(res.error)setError(res.error);
        return null;
      }
      const el:PickedElement={
        selector:res.selector,
        tag:res.tag||'',
        html:(res.html||'').replace(/\s+/g,' ').slice(0,400),
        href:res.href??null,
        box:res.box,
      };
      setPickedElement(el);
      setAnnotateBox(mapBoxToStage(el.box));
      return el;
    }catch(e){
      setError(String(e));
      return null;
    }finally{
      setPickingElement(false);
    }
  };
  const handleClipboard=async(op:'c'|'x'|'v')=>{
    if(!workspace||!thread)return;
    setError('');
    if(op==='v'){
      let text='';
      try{
        text=await navigator.clipboard.readText();
      }catch(e){
        setError('Clipboard read blocked: '+(e instanceof Error?e.message:String(e)));
        return;
      }
      if(!text)return;
      try{await call('insert',{text});}catch(e){setError(String(e));}
      return;
    }
    try{
      const res=await call('selection');
      const text=String(res.text||'');
      if(!text){setError('Nothing is selected in the remote page.');return;}
      await navigator.clipboard.writeText(text);
      if(op==='x')await call('delete');
    }catch(e){
      setError(String(e));
    }
  };
  const attachElementDirectly=(el:PickedElement|null,noteText='')=>{
    if(!onAttachAnnotation)return;
    const currentUrl=state?.url||url||'about:blank';
    const vp=state?.viewport;
    const vpTag=vp?` (${vp.width}×${vp.height})`:'';
    const lines=[
      `[Browser Annotation - REMOTE BROWSER (via: "remote", workspace: "${name||workspace}") · ${el?'ELEMENT':annotateMode.toUpperCase()}]`,
      `URL: ${currentUrl}${vpTag}`,
    ];
    if(el){
      lines.push(`Element: ${el.selector}`);
      if(el.html)lines.push(`HTML: ${el.html}`);
    }else if(annotateBox){
      const x=Math.min(annotateBox.px1,annotateBox.px2);
      const y=Math.min(annotateBox.py1,annotateBox.py2);
      const w=Math.abs(annotateBox.px2-annotateBox.px1);
      const h=Math.abs(annotateBox.py2-annotateBox.py1);
      lines.push(w>8||h>8?`Region: x=${x}, y=${y}, w=${w}, h=${h}`:`Point: x=${x}, y=${y}`);
    }
    if(noteText.trim())lines.push(`Note: ${noteText.trim()}`);
    onAttachAnnotation(lines.join('\n'));
  };
  const handleAttachAnnotation=()=>{
    const note=annotateNote.trim();
    if((!note&&!pickedElement&&!annotateBox)||!onAttachAnnotation)return;
    attachElementDirectly(pickedElement,note);
    setAnnotateNote('');
    setPickedElement(null);
    setAnnotateBox(null);
    setAnnotating(false);
  };
  const onCanvasContextMenu=(e:React.MouseEvent<HTMLCanvasElement>)=>{
    e.preventDefault();
    const stage=stageRef.current;
    if(!stage)return;
    const rect=stage.getBoundingClientRect();
    const MENU_W=215;
    const MENU_H=210;
    setCtxMenu({
      x:Math.max(4,Math.min(e.clientX-rect.left,rect.width-MENU_W-4)),
      y:Math.max(4,Math.min(e.clientY-rect.top,rect.height-MENU_H-4)),
    });
    const p=pos(e);
    void inspectElementAt(p).then(el=>{
      if(el?.href)setCtxMenu(prev=>prev?{...prev,href:el.href}:null);
    });
  };
  useEffect(()=>{
    if(!ctxMenu)return;
    const closeMenu=()=>{setCtxMenu(null);if(!annotating){setPickedElement(null);setAnnotateBox(null);}};
    const onKey=(e:KeyboardEvent)=>{if(e.key==='Escape')closeMenu();};
    window.addEventListener('keydown',onKey);
    return()=>window.removeEventListener('keydown',onKey);
  },[ctxMenu,annotating]);
  const [prevNonce, setPrevNonce] = useState(nonce);
  if (prevNonce !== nonce) {
    setPrevNonce(nonce);
    if (nonce) pause(false);
  }
  const sendResizeRef = useCommittedRef(sendResize);
  const callRef = useCommittedRef(call);
  const refreshRef = useCommittedRef(refresh);
  const presetRef = useCommittedRef(preset);
  const modeRef = useCommittedRef(mode);
  // Fit-to-panel ResizeObserver (150ms debounced) + preset assertion once connected.
  useEffect(()=>{
    if(!visible||paused||!connected||!workspace||!thread)return;
    if(!viewport.fitPanel){
      void sendResizeRef.current(viewport.width,viewport.height);
      return;
    }
    const el=stageRef.current;
    if(!el)return;
    let timer=0;
    const fit=()=>{
      clearTimeout(timer);
      timer=window.setTimeout(()=>{
        const box=stageRef.current;
        if(box&&box.clientWidth>=320&&box.clientHeight>=240){
          void sendResizeRef.current(box.clientWidth,box.clientHeight);
        }
      },150);
    };
    fit();
    if(typeof ResizeObserver==='undefined')return()=>clearTimeout(timer);
    const ro=new ResizeObserver(fit);
    ro.observe(el);
    return()=>{clearTimeout(timer);ro.disconnect();};
  },[visible,paused,connected,workspace,thread,viewport.fitPanel,viewport.width,viewport.height,sendResizeRef]);
  useEffect(()=>{
    if(!visible||paused||!workspace||!thread)return;
    let stopped=false,timer=0,attempt=0,busy=false;
    const connect=async()=>{
      try{
        const current=await refreshRef.current();
        if(stopped)return;
        if(!current?.visible){await callRef.current('open',{preset:presetRef.current,mode:modeRef.current});await refreshRef.current();}
        if(stopped)return;
        const socket=new WebSocket(getWsBase()+'/ai-cowork/browser/ws?'+new URLSearchParams({ws:workspace,key:thread}));
        ws.current=socket;
        socket.binaryType='blob';
        socket.addEventListener('message', async ev=>{
          if(stopped)return;
          if(typeof ev.data==='string'){
            try{const m=JSON.parse(ev.data);if(m.type==='error')setError(m.message);if(m.cursor&&surface.current)surface.current.style.cursor=m.cursor;}catch{}
            return;
          }
          if(busy)return;
          busy=true;
          const img=await createImageBitmap(ev.data).catch(()=>null);
          busy=false;
          if(!img)return;
          const canvas=surface.current;
          if(!stopped&&canvas){
            if(canvas.width!==img.width)canvas.width=img.width;
            if(canvas.height!==img.height)canvas.height=img.height;
            canvas.getContext('2d')?.drawImage(img,0,0);
            setConnected(true);setError('');attempt=0;
          }
          img.close();
        });
        socket.addEventListener('close', ()=>{if(stopped)return;setConnected(false);if(++attempt<=4)timer=window.setTimeout(connect,1000*attempt);else setError('Remote browser disconnected.')});
      }catch(e){if(!stopped)setError(String(e))}
    };
    void connect();
    return ()=>{stopped=true;clearTimeout(timer);ws.current?.close();ws.current=null;setConnected(false)};
  },[visible,paused,workspace,thread,retry,nonce,callRef,refreshRef,presetRef,modeRef]);
  const send=(op:string,args:Record<string,unknown>)=>{
    const socket=ws.current;
    if(socket?.readyState===WebSocket.OPEN&&socket.bufferedAmount<65536)socket.send(JSON.stringify({type:'input',op,...args}));
  };
  const pos=(e:React.MouseEvent<HTMLCanvasElement>)=>{
    const c=e.currentTarget,r=c.getBoundingClientRect();
    return {x:Math.round((e.clientX-r.left)*(state?.viewport?.width||c.width)/r.width),y:Math.round((e.clientY-r.top)*(state?.viewport?.height||c.height)/r.height)};
  };
  const btn='rounded p-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-40';
  return <section className="flex flex-col h-full min-h-0 flex-1 text-xs text-[var(--text)]">
    <div className="flex items-center gap-1.5 border-b border-[var(--border)] px-2 py-1.5">
      <div
        className="inline-flex items-center rounded-full p-0.5 border text-[11px] shrink-0"
        style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
        role="group"
        aria-label="Browser target"
      >
        <button
          type="button"
          onClick={local}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium transition-colors"
          style={{ color: 'var(--text-muted)' }}
          title="Switch back to Internal Desktop Browser"
        >
          <Laptop size={11}/>
          <span>Local</span>
        </button>
        <button
          type="button"
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium transition-colors"
          style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
          title={`Remote Browser on ${name || 'Remote PC'}`}
        >
          <Cloud size={11}/>
          <span>Remote</span>
          <span className={'size-1.5 rounded-full '+(connected?'bg-emerald-400':'bg-amber-400')}/>
        </button>
      </div>
      <span className="flex-1 truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>{name||'Select a remote workspace'}</span>
      <button
        type="button"
        disabled={switchingMode || !workspace}
        onClick={()=>void toggleStealth()}
        title={mode==='stealth' ? 'Stealth mode active (Patchright + real Chrome). Click to switch to Headless.' : 'Switch Remote Browser to Stealth mode (Patchright + real Chrome)'}
        className="inline-flex items-center gap-1 px-2 py-1 rounded-full border text-[11px] font-medium transition-colors disabled:opacity-40 shrink-0"
        style={
          mode==='stealth'
            ? { borderColor: 'rgba(16, 185, 129, 0.45)', background: 'rgba(16, 185, 129, 0.14)', color: '#10b981' }
            : { borderColor: 'var(--border)', color: 'var(--text-muted)' }
        }
      >
        <Shield size={11}/>
        <span>{switchingMode ? 'Switching…' : mode==='stealth' ? 'Stealth' : 'Headless'}</span>
      </button>
      <Combobox size="sm" value={preset} options={['low','standard','high','ultra'].map(value=>({value,label:value[0].toUpperCase()+value.slice(1)}))}
        onChange={value=>{setPreset(value);void act('quality',{preset:value})}}
        ariaLabel="Stream quality"/>
      <button className={btn} title="Expand" onClick={expand}><Maximize size={14}/></button>
      <button className={btn} title="Hide panel" onClick={close}><X size={14}/></button>
    </div>
    {!workspace||!thread?<p className="p-4">Choose a remote workspace in this chat to connect.</p>:paused?
      <button className="m-auto underline" onClick={()=>pause(false)}>Connect browser</button>:<>
    <div className="flex items-center gap-1 overflow-x-auto p-1">
      {state?.tabs.map(({profile,index,title,url: tabUrl},i)=><div key={profile+index} className={'flex items-center rounded '+(i===state.activeIndex?'bg-[var(--bg-active)]':'')}>
        <button title={tabUrl} className="px-2 py-1 truncate max-w-40" onClick={()=>act('tab',{op:'select',index,profile})}>{title||tabUrl||'New tab'}</button>
        <button className={btn} title="Close tab" onClick={()=>act('tab',{op:'close',index,profile})}><X size={12}/></button>
      </div>)}
      <button className={btn} title="New tab" onClick={()=>act('tab',{op:'new'})}><Plus size={14}/></button>
      <button className={btn} title="Duplicate in an isolated profile" onClick={()=>act('tab',{op:'isolate',index:state?.tabs[state.activeIndex]?.index})}>Isolate</button>
    </div>
    <form className="flex items-center gap-0.5 px-1 pb-1" onSubmit={e=>{e.preventDefault();focused.current=false;void act('goto',{url:/^https?:\/\//i.test(url)?url:'https://'+url});}}>
      {[{ Icon: ArrowLeft, op: 'back' }, { Icon: ArrowRight, op: 'forward' }, { Icon: RotateCw, op: 'reload' }].map(({ Icon, op }) => (
        <button type="button" key={op} aria-label={op} className={btn} onClick={() => act('nav', { op })}>
          <Icon size={14} />
        </button>
      ))}
      <input className="min-w-0 flex-1 rounded-md bg-[var(--bg-subtle)] px-2 py-1.5" placeholder="Remote URL" value={url} onChange={e=>setUrl(e.target.value)} onFocus={()=>focused.current=true} onBlur={()=>focused.current=false}/>
      <button type="button" className={btn} title="Zoom out" onClick={()=>adjustZoom(-0.1)}><Minus size={13}/></button>
      {zoom !== 1 && (
        <button
          type="button"
          className="px-1 py-0.5 rounded text-[10px] font-mono hover:bg-[var(--bg-hover)]"
          style={{ color: 'var(--text-muted)' }}
          title="Reset zoom to 100%"
          onClick={()=>setZoom(1)}
        >
          {Math.round(zoom*100)}%
        </button>
      )}
      <button type="button" className={btn} title="Zoom in" onClick={()=>adjustZoom(0.1)}><Plus size={13}/></button>
      <button type="button" className={btn} title="Clear session & reload" onClick={()=>void clearSessionAndReload()}><Trash2 size={13}/></button>
      <button
        type="button"
        className={btn}
        title="Toggle device viewport"
        style={deviceBarOpen ? { background: 'var(--bg-active)', color: 'var(--text)' } : { color: 'var(--text-muted)' }}
        onClick={()=>setDeviceBarOpen(v=>!v)}
      >
        <Smartphone size={13}/>
      </button>
      {onAttachAnnotation && (
        <button
          type="button"
          className={btn}
          title="Annotate page (pick HTML element or region + attach to chat)"
          style={annotating ? { background: '#f59e0b2a', color: '#f59e0b' } : { color: 'var(--text-muted)' }}
          onClick={()=>{setAnnotating(v=>{if(v){setAnnotateBox(null);setPickedElement(null);}return !v;});}}
        >
          <PenTool size={13}/>
        </button>
      )}
      <button type="button" className={btn} title="Screenshot" onClick={()=>act('screenshot')}><Camera size={13}/></button>
      <button type="button" className={btn} title="Downloads" onClick={()=>downloads.length?setDownloads([]):act('downloads')}><Download size={13}/></button>
      <button type="button" className={btn} title="End remote session" onClick={()=>act('close')}><Power size={13}/></button>
    </form>
    {deviceBarOpen && (
      <div
        className="flex flex-wrap items-center justify-between gap-1.5 px-2 py-1 border-b text-[11px] shrink-0"
        style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
      >
        <div className="flex items-center gap-1 flex-wrap">
          {([
            ['fit', Maximize, 'Fit panel'],
            ['desktop', Laptop, 'Desktop 1280'],
            ['laptop', Laptop, 'Laptop 1024'],
            ['tablet', Tablet, 'Tablet 768'],
            ['mobile', Smartphone, 'Mobile 390'],
          ] as const).map(([id, Icon, label]) => (
            <button
              key={id}
              type="button"
              onClick={()=>applyViewportPreset(id)}
              className="px-2 py-0.5 rounded flex items-center gap-1 hover:bg-[var(--bg-hover)]"
              style={
                viewport.presetId === id
                  ? { background: 'var(--bg-active)', color: 'var(--text)', fontWeight: 500 }
                  : { color: 'var(--text-muted)' }
              }
            >
              <Icon size={11}/>
              <span>{label}</span>
            </button>
          ))}
        </div>
        <form onSubmit={applyCustomDimensions} className="flex items-center gap-1">
          <input
            type="number"
            min={320}
            max={2560}
            value={customW}
            onChange={e=>setCustomW(e.target.value)}
            className="w-14 rounded border px-1 py-0.5 font-mono text-[10.5px]"
            style={{ borderColor: 'var(--input-border)', background: 'var(--input-bg)' }}
            aria-label="Viewport width"
          />
          <span style={{ color: 'var(--text-muted)' }}>×</span>
          <input
            type="number"
            min={240}
            max={1600}
            value={customH}
            onChange={e=>setCustomH(e.target.value)}
            className="w-14 rounded border px-1 py-0.5 font-mono text-[10.5px]"
            style={{ borderColor: 'var(--input-border)', background: 'var(--input-bg)' }}
            aria-label="Viewport height"
          />
          <button
            type="submit"
            className="px-2 py-0.5 rounded font-medium text-[10.5px]"
            style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
          >
            Apply
          </button>
        </form>
      </div>
    )}
    {annotating && onAttachAnnotation && (
      <div
        className="flex flex-col gap-1.5 px-2.5 py-2 border-b text-[11px] shrink-0"
        style={{ borderColor: '#f59e0b55', background: '#f59e0b12' }}
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1">
            {([
              ['element', MousePointer2, 'Element'],
              ['region', SquareDashed, 'Region'],
            ] as const).map(([m, Icon, label]) => (
              <button
                key={m}
                type="button"
                onClick={()=>{setAnnotateMode(m);setAnnotateBox(null);setPickedElement(null);}}
                className="px-2 py-0.5 rounded flex items-center gap-1 border hover:bg-[var(--bg-hover)]"
                style={
                  annotateMode === m
                    ? { background: '#f59e0b22', borderColor: '#f59e0b88', color: '#f59e0b' }
                    : { borderColor: 'var(--border)', color: 'var(--text-muted)' }
                }
              >
                <Icon size={11}/>
                <span>{label}</span>
              </button>
            ))}
            {pickingElement && (
              <span className="text-[10.5px]" style={{ color: '#f59e0b' }}>Inspecting element…</span>
            )}
            {pickedElement && !pickingElement && (
              <span
                className="px-1.5 py-0.5 rounded font-mono text-[10px] max-w-[240px] truncate"
                style={{ background: '#f59e0b28', color: '#f59e0b' }}
                title={pickedElement.html}
              >
                {pickedElement.selector}
              </span>
            )}
            {!pickedElement && annotateBox && (
              <span
                className="px-1.5 py-0.5 rounded font-mono text-[10px]"
                style={{ background: '#f59e0b28', color: '#f59e0b' }}
              >
                {Math.abs(annotateBox.px2-annotateBox.px1)>8||Math.abs(annotateBox.py2-annotateBox.py1)>8
                  ? `${Math.abs(annotateBox.px2-annotateBox.px1)}×${Math.abs(annotateBox.py2-annotateBox.py1)} @ (${Math.min(annotateBox.px1,annotateBox.px2)},${Math.min(annotateBox.py1,annotateBox.py2)})`
                  : `Pin (${annotateBox.px1},${annotateBox.py1})`}
              </span>
            )}
          </div>
          <button
            type="button"
            className="text-[10.5px] px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-muted)' }}
            onClick={()=>{setAnnotateBox(null);setPickedElement(null);setAnnotating(false);}}
          >
            Cancel
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          <input
            autoFocus
            value={annotateNote}
            onChange={e=>setAnnotateNote(e.target.value)}
            onKeyDown={e=>{
              if(e.key==='Enter'){e.preventDefault();handleAttachAnnotation();}
              else if(e.key==='Escape'){setAnnotateBox(null);setPickedElement(null);setAnnotating(false);}
            }}
            placeholder={
              annotateMode === 'element'
                ? 'Click an element on the remote page to inspect its HTML, then describe the change…'
                : 'Drag a region on the remote page, then describe the change…'
            }
            className="flex-1 min-w-[160px] h-7 px-2 rounded-md border outline-none text-[11px]"
            style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
          />
          <button
            type="button"
            onClick={handleAttachAnnotation}
            className="h-7 px-2.5 rounded-md text-[11px] font-medium flex items-center gap-1 shrink-0"
            style={{ background: '#f59e0b', color: '#111' }}
          >
            <Send size={11}/> Attach
          </button>
        </div>
      </div>
    )}
    {downloads.map((d)=><div key={d} className="truncate px-2">{d}</div>)}
    {error&&<div className="p-2 text-[var(--error)]">{error} <button className="underline" onClick={()=>reconnect(x=>x+1)}>Reconnect</button></div>}
    <div ref={stageRef} className={'relative flex-1 min-h-0 flex items-center justify-center bg-[var(--bg-subtle)] ' + (zoom > 1 ? 'overflow-auto' : 'overflow-hidden')}>
      {!connected&&<span className="absolute">Connecting…</span>}
      <canvas
        ref={surface}
        tabIndex={0}
        style={zoom !== 1 ? { transform: `scale(${zoom})`, transformOrigin: 'center center' } : undefined}
        className={
          (viewport.fitPanel ? 'w-full h-full object-contain' : 'max-w-full max-h-full') +
          ' outline-none touch-none' + (annotating ? ' cursor-crosshair' : '')
        }
        onPointerDown={e=>{
          if(ctxMenu){setCtxMenu(null);if(!annotating){setPickedElement(null);setAnnotateBox(null);}}
          if(e.button===2)return;
          if(annotating){
            e.preventDefault();
            const p=pos(e);
            if(annotateMode==='element'){
              void inspectElementAt(p);
              return;
            }
            e.currentTarget.setPointerCapture(e.pointerId);
            const stage=stageRef.current?.getBoundingClientRect();
            const sx=stage?e.clientX-stage.left:0;
            const sy=stage?e.clientY-stage.top:0;
            annotateDragRef.current={x1:sx,y1:sy,px1:p.x,py1:p.y};
            setPickedElement(null);
            setAnnotateBox({x1:sx,y1:sy,x2:sx,y2:sy,px1:p.x,py1:p.y,px2:p.x,py2:p.y});
            return;
          }
          e.currentTarget.focus();e.currentTarget.setPointerCapture(e.pointerId);send('down',{...pos(e),button:'left'});
        }}
        onPointerMove={e=>{
          if(annotating){
            if(!annotateDragRef.current)return;
            const stage=stageRef.current?.getBoundingClientRect();
            const p=pos(e);
            const sx=stage?e.clientX-stage.left:0;
            const sy=stage?e.clientY-stage.top:0;
            setAnnotateBox({...annotateDragRef.current,x2:sx,y2:sy,px2:p.x,py2:p.y});
            return;
          }
          send(e.buttons?'move':'hover',pos(e));
        }}
        onPointerUp={e=>{
          if(e.button===2)return;
          if(annotating){
            annotateDragRef.current=null;
            return;
          }
          send('up',{...pos(e),button:'left'});setTimeout(()=>void refresh().catch(()=>{}),450);
        }}
        onWheel={e=>{if(!annotating)send('wheel',{...pos(e),dx:e.deltaX,dy:e.deltaY});}}
        onContextMenu={onCanvasContextMenu}
        onPaste={e=>{if(annotating)return;e.preventDefault();const txt=e.clipboardData.getData('text');if(txt)void call('insert',{text:txt});}}
        onKeyDown={e=>{
          if(annotating)return;
          const key=e.key;
          if((e.ctrlKey||e.metaKey)&&!e.altKey&&key.length===1){
            const lower=key.toLowerCase();
            if(lower==='c'||lower==='x'||lower==='v'){
              e.preventDefault();
              void handleClipboard(lower);
              return;
            }
            if(lower==='r'){
              e.preventDefault();
              void act('nav',{op:'reload'});
              return;
            }
          }
          if(key==='F5'){
            e.preventDefault();
            void act('nav',{op:'reload'});
            return;
          }
          e.preventDefault();
          if(key.length===1&&!e.ctrlKey&&!e.altKey&&!e.metaKey){
            send('insert',{text:key});
          }else if(!['Shift','Control','Meta','Alt'].includes(key)){
            const mapped=key.length===1?key.toLowerCase():key;
            send('key',{key:[e.ctrlKey&&'Control',e.metaKey&&'Meta',e.altKey&&'Alt',e.shiftKey&&mapped.length>1&&'Shift',mapped].filter(Boolean).join('+')});
          }
        }}/>
      {(annotating || ctxMenu) && annotateBox && (
        <div
          className="pointer-events-none absolute z-20 border-2 rounded"
          style={{
            left: Math.min(annotateBox.x1, annotateBox.x2) - (Math.abs(annotateBox.x2 - annotateBox.x1) < 8 ? 6 : 0),
            top: Math.min(annotateBox.y1, annotateBox.y2) - (Math.abs(annotateBox.y2 - annotateBox.y1) < 8 ? 6 : 0),
            width: Math.max(12, Math.abs(annotateBox.x2 - annotateBox.x1)),
            height: Math.max(12, Math.abs(annotateBox.y2 - annotateBox.y1)),
            borderColor: '#f59e0b',
            background: 'rgba(245, 158, 11, 0.16)',
          }}
        >
          {pickedElement && (
            <span
              className="absolute -top-5 left-0 px-1.5 py-0.5 rounded text-[10px] font-mono whitespace-nowrap"
              style={{ background: '#f59e0b', color: '#111' }}
            >
              {pickedElement.selector}
            </span>
          )}
        </div>
      )}
      {ctxMenu && (
        <>
          <div
            className="fixed inset-0 z-20"
            onMouseDown={()=>{setCtxMenu(null);if(!annotating){setPickedElement(null);setAnnotateBox(null);}}}
            onContextMenu={e=>{e.preventDefault();setCtxMenu(null);if(!annotating){setPickedElement(null);setAnnotateBox(null);}}}
          />
          <div
            className="absolute z-30 rounded-md border shadow-lg py-1 min-w-[215px]"
            style={{ left: ctxMenu.x, top: ctxMenu.y, borderColor: 'var(--border)', background: 'var(--bg-elevated, var(--bg))' }}
            onContextMenu={e=>e.preventDefault()}
          >
            {([
              { label: 'Cut', op: 'x' as const, hint: 'Ctrl+X', icon: <Scissors size={13}/> },
              { label: 'Copy', op: 'c' as const, hint: 'Ctrl+C', icon: <Copy size={13}/> },
              { label: 'Paste', op: 'v' as const, hint: 'Ctrl+V', icon: <ClipboardPaste size={13}/> },
            ]).map(item=>(
              <button
                key={item.op}
                type="button"
                onClick={()=>{setCtxMenu(null);if(!annotating){setPickedElement(null);setAnnotateBox(null);}void handleClipboard(item.op);}}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 text-xs bg-transparent border-0 hover:bg-[var(--bg-hover)] text-[var(--text)]"
              >
                <span className="shrink-0" style={{ color: 'var(--text-muted)' }}>{item.icon}</span>
                <span className="flex-1 text-left">{item.label}</span>
                <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{item.hint}</span>
              </button>
            ))}
            {ctxMenu.href && (
              <button
                type="button"
                onClick={()=>{const href=ctxMenu.href!;setCtxMenu(null);if(!annotating){setPickedElement(null);setAnnotateBox(null);}void act('tab',{op:'new',url:href});}}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 text-xs bg-transparent border-0 hover:bg-[var(--bg-hover)] text-[var(--text)]"
              >
                <span className="shrink-0" style={{ color: 'var(--text-muted)' }}><Plus size={13}/></span>
                <span className="flex-1 text-left">Open link in new tab</span>
              </button>
            )}
            <div className="my-1 h-px" style={{ background: 'var(--border)' }}/>
            <button
              type="button"
              onClick={()=>{setCtxMenu(null);if(!annotating){setPickedElement(null);setAnnotateBox(null);}void act('nav',{op:'reload'});}}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 text-xs bg-transparent border-0 hover:bg-[var(--bg-hover)] text-[var(--text)]"
            >
              <span className="shrink-0" style={{ color: 'var(--text-muted)' }}><RotateCw size={13}/></span>
              <span className="flex-1 text-left">Reload</span>
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Ctrl+R</span>
            </button>
            <div className="my-1 h-px" style={{ background: 'var(--border)' }}/>
            <button
              type="button"
              disabled={!onAttachAnnotation}
              onClick={()=>{
                const el=pickedElement;
                setCtxMenu(null);
                attachElementDirectly(el);
                setPickedElement(null);
                setAnnotateBox(null);
              }}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 text-xs bg-transparent border-0 hover:bg-[var(--bg-hover)] text-[var(--text)] disabled:opacity-40"
            >
              <span className="shrink-0" style={{ color: 'var(--text-muted)' }}><MessageSquarePlus size={13}/></span>
              <span className="flex-1 text-left truncate">
                {pickedElement ? `Add ${pickedElement.selector} to Chat` : 'Add Element to Chat'}
              </span>
            </button>
          </div>
        </>
      )}
    </div></>}
  </section>
}
