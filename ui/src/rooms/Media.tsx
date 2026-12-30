import { useCommittedRef } from '../lib/use-committed-ref';
import { useRealtimeWork } from '../lib/performance-mode';
import {activePorts,applyFrame,type InputFrame} from './game-controls';
import {NO_PAD} from '../lib/game-pad';
import {useVoiceLane,useCinemaAudio,enableAudio} from '../lib/music-mixer';
import { createPortal } from 'react-dom';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Headphones, Mic, MicOff, MonitorUp, PhoneOff, MonitorOff } from 'lucide-react';
import { req } from '../lib/api';
import type { Info } from './Rooms';
import { MediaDrawer } from '../components/MediaDrawer';
import { openMicrophone } from '../lib/audio-devices';
export type MediaHandle = {
  broadcast: (stream?: MediaStream) => void;
  input: (frame:InputFrame)=>void;
  watch: ()=>void;
  quality:(fps:number,height:number)=>void;
  endGame:(track:MediaStreamTrack)=>void;
  stats: ()=>Promise<string[]>;
};
type Props = {
  info: Pick<Info, 'online' | 'users' | 'me'> & { state: Pick<Info['state'], 'game' | 'ports' | 'muted' | 'blocked' | 'gameSession' | 'gameCore'> };
  address: string;
  select: string;
  cinema: boolean;
  projector?: HTMLDivElement | null;
  hosts?: string[];
  gaming: boolean;
  gameMuted?:boolean;
  share: (on: boolean) => void;
};
type Peer = { pc: RTCPeerConnection; pad: RTCDataChannel; tracks: RTCRtpTransceiver[]; stream: MediaStream };
type Signal = { from: string; signal: RTCSessionDescriptionInit };
function PeerAudio({peer,silent}:{peer:Peer;silent:boolean}){
  useVoiceLane(peer.tracks[0]?.receiver.track,true);
  useVoiceLane(silent?undefined:peer.tracks[2]?.receiver.track,false);
  return null;
}
function Player({ stream, local, title, game }: { stream: MediaStream; local: boolean; title: string; game?:boolean }) {
  const el = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = el.current!;
    // A muted video with controls can be unmuted. Exclude audio entirely
    // from local previews, including tracks arriving after negotiation.
    const preview = local ? new MediaStream(stream.getVideoTracks()) : stream;
    video.srcObject = preview;
    void video.play().catch(() => {});
    return () => {
      video.srcObject = null;
    };
  }, [stream, local]);
  return <video ref={el} title={title} muted={local} autoPlay playsInline controls={!game} />;
}
export const Media = forwardRef<MediaHandle, Props>(function Media(
  { info, address, select, cinema, gaming, share, projector, hosts, gameMuted },
  ref,
) {
  const [joined, join] = useState(false),
    [error, fail] = useState(''),
    [micTrack, setMicTrack] = useState<MediaStreamTrack>(),
    [audioPeers, setAudioPeers] = useState<[string, Peer][]>([]),
    [screens, set] = useState<Record<string, MediaStream>>({}),
    [local, preview] = useState<MediaStream>(),
    [open, show] = useState(false),
    [watch, choose] = useState<string[]>([]),
    [count, number] = useState(0);
  const muted = !micTrack;
  useRealtimeWork(joined || !!local);
  const mic = useRef<MediaStream | undefined>(undefined),
    screen = useRef<MediaStream | undefined>(undefined),
    map = useRef(new Map<string, Peer>()),
    latest = useCommittedRef(info),
    alive = useRef(true);
  const me = info.me;
  const target=useRef({fps:60,height:720});
  const tuned=useRef(new WeakSet<RTCRtpSender>());
  function configure(sender?:RTCRtpSender){
    const track=sender?.track;
    if(!sender)return;
    if(!track || track.contentHint!=='motion' || latest.current.state.game!==me){
      if(tuned.current.delete(sender)){
        const reset=sender.getParameters();
        for(const encoding of reset.encodings){
          delete encoding.maxFramerate;
          delete encoding.maxBitrate;
          encoding.scaleResolutionDownBy=1;
        }
        reset.degradationPreference='balanced';
        void sender.setParameters(reset).catch(()=>{});
      }
      return;
    }
    tuned.current.add(sender);
    const params=sender.getParameters();
    if(!params.encodings.length)return;
    const {fps,height}=target.current;
    const encoding=params.encodings[0];
    encoding.maxFramerate=fps;
    encoding.maxBitrate=(height===480?2400000:5000000)*(fps===60?1:.65);
    encoding.scaleResolutionDownBy=Math.max(1,(track.getSettings().height||height)/height);
    params.degradationPreference='maintain-framerate';
    void sender.setParameters(params).catch(()=>{
      // Older WebView versions may omit degradationPreference.
      if(sender.track!==track)return;
      const retry=sender.getParameters();
      if(!retry.encodings.length)return;
      retry.encodings[0].maxFramerate=fps;
      void sender.setParameters(retry).catch(()=>{});
    });
  }
  function replace(index: number, track?: MediaStreamTrack) {
    for (const p of map.current.values())
      void p.tracks[index]?.sender.replaceTrack(track ?? null).then(()=>{if(index===1)configure(p.tracks[index]?.sender);}).catch((e) => fail(String(e)));
  }
  function broadcast(stream?: MediaStream) {
    if (stream) join(true);
    const old = screen.current;
    screen.current = stream;
    old?.getTracks().forEach((t) => t.stop());
    preview(stream);
    share(!!stream?.getVideoTracks().length);
    replace(1, stream?.getVideoTracks()[0]);
    replace(2, stream?.getAudioTracks()[0]);
    if (stream)
      (stream.getVideoTracks()[0] ?? stream.getAudioTracks()[0]).addEventListener('ended', () => {
        if (screen.current === stream) broadcast();
      }, { once: true });
  }
  const inputs=useRef(new Map<string,InputFrame & {at:number}>());
  function release(key:string){
    const prev=inputs.current.get(key);
    if(prev)applyFrame(prev.port,prev,NO_PAD);
    inputs.current.delete(key);
  }
  function accepts(key:string,port:number){
    const {state}=latest.current;
    return state.game===me && port>=0 && port<activePorts(state.gameCore) && state.ports[port]===key && !state.muted[key] && !state.blocked?.[port];
  }
  const acceptsRef = useCommittedRef(accepts);
  const receiveRef = useCommittedRef(receive);
  const shareRef = useCommittedRef(share);
  // A lost key-up must not strand a controller when a player leaves or changes seats.
  useEffect(()=>{
    if(info.state.game!==me)return;
    const held=inputs.current;
    function expire(){
      for(const [key,prev] of held)
        if(!acceptsRef.current(key,prev.port)||performance.now()-prev.at>1200)release(key);
    }
    const id=setInterval(expire,200);
    return ()=>{clearInterval(id);for(const key of held.keys())release(key);};
  },[info.state.game,info.state.gameSession,me,acceptsRef]);
  useEffect(()=>{
    for(const [key,prev] of inputs.current)if(!acceptsRef.current(key,prev.port))release(key);
  },[info.state,acceptsRef]);
  function receive(key:string,data:unknown){
    if(!(data instanceof ArrayBuffer) || data.byteLength!==12)return;
    const [port,bits,...axes]=new Int16Array(data);
    if(!accepts(key,port))return;
    const prev=inputs.current.get(key);
    if(prev && prev.port!==port)release(key);
    const next={port,buttons:bits&65535,axes,at:performance.now()};
    applyFrame(port,inputs.current.get(key)??NO_PAD,next);
    inputs.current.set(key,next);
  }
  useImperativeHandle(ref, () => ({
    broadcast,
    watch(){join(true);},
    quality(fps,height){
      target.current={fps,height};
      for(const p of map.current.values())configure(p.tracks[1]?.sender);
    },
    endGame(track){
      if(screen.current?.getVideoTracks()[0]===track)broadcast();
    },
    input({port,buttons,axes}) {
      const ch=map.current.get(latest.current.state.game)?.pad;
      if(ch?.readyState==='open' && ch.bufferedAmount<1200)
        ch.send(new Int16Array([port,buttons,...axes]));
    },
    async stats(){
      const peers=Array.from(map.current).filter(([id])=>latest.current.state.game===me||id===latest.current.state.game);
      return Promise.all(peers.map(async ([id,p])=>{
        const parts=[latest.current.users[id]||id,p.pc.connectionState];
        const report=await p.pc.getStats();
        report.forEach(row=>{
          if(row.type==='candidate-pair' && row.nominated && row.currentRoundTripTime!=null)parts.push(Math.round(row.currentRoundTripTime*1000)+' ms RTT');
          if(row.type===(latest.current.state.game===me?'outbound-rtp':'inbound-rtp') && row.kind==='video'){
            if(row.frameWidth)parts.push(row.frameWidth+'×'+row.frameHeight);
            if(row.framesPerSecond!=null)parts.push(row.framesPerSecond+' fps');
            if(row.framesDropped!=null)parts.push(row.framesDropped+' dropped');
            if(row.qualityLimitationReason && row.qualityLimitationReason!=='none')parts.push(row.qualityLimitationReason);
          }
        });
        return parts.join(' · ');
      }));
    },
  }));
  async function microphone() {
    try {
      fail('');
      join(true);
      if (mic.current) {
        mic.current.getTracks().forEach((t) => t.stop());
        mic.current = undefined;
        replace(0);
        setMicTrack(undefined);
        return;
      }
      const stream = await openMicrophone();
      if (!alive.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      mic.current = stream;
      setMicTrack(stream.getAudioTracks()[0]);
      replace(0, stream.getAudioTracks()[0]);
    } catch (e) {
      fail(String(e));
    }
  }
  async function display(audioOnly = false) {
    try {
      fail('');
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      if (!alive.current) stream.getTracks().forEach((t) => t.stop());
      else if (audioOnly) {
        stream.getVideoTracks().forEach((t) => {
          stream.removeTrack(t);
          t.stop();
        });
        if (!stream.getAudioTracks().length)
          throw Error('Choose a window or tab with audio sharing enabled.');
        broadcast(stream);
      } else broadcast(stream);
    } catch (e) {
      fail(String(e));
    }
  }
  function stop() {
    mic.current?.getTracks().forEach((t) => t.stop());
    mic.current = undefined;
    broadcast();
    join(false);
    setMicTrack(undefined);
    set({});
    choose([]);
    number(0);
  }
  useEffect(() => {
    const micRef = mic;
    const screenRef = screen;
    const onShare = shareRef.current;
    alive.current = true;
    return () => {
      alive.current = false;
      micRef.current?.getTracks().forEach((t) => t.stop());
      screenRef.current?.getTracks().forEach((t) => t.stop());
      onShare(false);
    };
  }, [shareRef]);
  const configureRef = useCommittedRef(configure);
  const stopRef = useCommittedRef(stop);
  useEffect(() => {
    if (!joined) return;
    let ended = false,
      timer: number;
    const peers = map.current;
    function post(args: object = {}) {
      return req<{ signals: Signal[]; peers: string[]; screens?: string[] }>(
        '/api/channels/' + address + '/action',
        {
          method: 'POST',
          body: JSON.stringify({ op: 'voice', sharing: !!screen.current?.getVideoTracks().length, ...args }),
        },
      );
    }
    const disconnected=new Map<string,number>();
    function drop(key: string) {
      disconnected.delete(key);
      peers.get(key)?.pc.close();
      if (peers.delete(key)) setAudioPeers(Array.from(peers));
      release(key);
    }
    async function add(key: string, offer?: RTCSessionDescriptionInit) {
      const pc = new RTCPeerConnection({ iceServers: [] });
      const stream = new MediaStream();
      const padChannel = pc.createDataChannel('controller', { negotiated: true, id: 0 });
      padChannel.binaryType='arraybuffer';
      padChannel.addEventListener('message', e => {if(peers.get(key)?.pc===pc)receiveRef.current(key,e.data);});
      padChannel.addEventListener('close', ()=>{if(peers.get(key)?.pc===pc)release(key);});
      // Allocate both audio lanes before negotiation. Screen and mic can then
      // start and stop independently, including for a listen-only participant.
      pc.ontrack = (e) => stream.addTrack(e.track);
      // An answer MUST reuse the offered m-lines. Adding transceivers first
      // produces extra unassociated lanes and a receive-only answer in Chromium.
      const tracks: RTCRtpTransceiver[] = [];
      peers.set(key, { pc, pad: padChannel, tracks, stream });
      setAudioPeers(Array.from(peers));
      pc.onconnectionstatechange=()=>{
        if(pc.connectionState==='connected')configureRef.current(tracks[1]?.sender);
      };
      if (offer) await pc.setRemoteDescription(offer);
      const offered = pc.getTransceivers();
      const sources = [
        mic.current?.getAudioTracks()[0],
        screen.current?.getVideoTracks()[0],
        screen.current?.getAudioTracks()[0],
      ];
      const pendingTracks: Promise<void>[] = [];
      for (const [i, kind] of ['audio', 'video', 'audio'].entries()) {
        const src = sources[i];
        const lane = offered[i] ?? pc.addTransceiver(kind);
        lane.direction = 'sendrecv';
        tracks.push(lane);
        if (src) pendingTracks.push(lane.sender.replaceTrack(src));
      }
      await Promise.all(pendingTracks);
      return pc;
    }
    async function send(key: string, pc: RTCPeerConnection) {
      await pc.setLocalDescription();
      if (pc.iceGatheringState !== 'complete')
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 2200);
          pc.onicegatheringstatechange = () => {
            if (pc.iceGatheringState === 'complete') {
              clearTimeout(t);
              resolve();
            }
          };
        });
      if (!ended) await post({ to: key, signal: pc.localDescription });
    }
    let failures=0;
    async function tick() {
      try {
        const v = await post();
        if (ended) return;
        number(v.peers.length);
        for (const [key,p] of peers){
          const state=p.pc.connectionState;
          if(state==='connected')disconnected.delete(key);
          else if(!disconnected.has(key))disconnected.set(key,performance.now());
          const stalled=performance.now()-(disconnected.get(key)??performance.now())>10000;
          if(!v.peers.includes(key)||state==='failed'||state==='closed'||stalled)drop(key);
        }
        for (const { from, signal } of v.signals) {
          if (ended || !v.peers.includes(from) || from === me) continue;
          if (signal.type === 'offer' && from < me) {
            drop(from);
            // oxlint-disable-next-line no-await-in-loop -- WebRTC offers/answers must be processed in arrival order.
            const pc = await add(from, signal);
            // oxlint-disable-next-line no-await-in-loop -- Send answer immediately after setting remote offer.
            await send(from, pc);
          } else if (signal.type === 'answer') {
            const pc = peers.get(from)?.pc;
            // oxlint-disable-next-line no-await-in-loop -- Signaling state transitions must run sequentially.
            if (pc?.signalingState === 'have-local-offer') await pc.setRemoteDescription(signal);
          }
        }
        for (const key of v.peers) {
          if (!ended && me < key && !peers.has(key)) {
            // oxlint-disable-next-line no-await-in-loop -- Peer offer creation runs sequentially per peer.
            const pc = await add(key);
            // oxlint-disable-next-line no-await-in-loop -- Send offer after peer connection setup.
            await send(key, pc);
          }
        }
        if (ended) return;
        const active: Record<string, MediaStream> = {};
        for (const [key, p] of peers)
          // addTrack() in pc.ontrack does not dispatch addtrack on our
          // synthetic stream. Wait for its video lane before cloning a preview.
          if (p.stream.getVideoTracks().length && (v.screens?.includes(key) || latest.current.online[key]?.sharing))
            active[key] = p.stream;
        set(active);
        choose(keys => keys.filter(key => key in active || (key === me && screen.current?.getVideoTracks().length)));
        if(failures){failures=0;fail('');}
        const connecting=v.peers.some(id=>id!==me && peers.get(id)?.pc.connectionState!=='connected');
        timer = window.setTimeout(tick, connecting?350:1000);
      } catch (e) {
        if (!ended) {
          if(++failures<4){
            fail('Reconnecting...');
            timer=window.setTimeout(tick,500*failures);
          } else {fail(String(e));stopRef.current();}
        }
      }
    }
    void tick();
    return () => {
      ended = true;
      clearTimeout(timer);
      peers.forEach((p) => p.pc.close());
      for(const key of peers.keys())release(key);
      peers.clear();
      setAudioPeers([]);
      void post({ leave: true }).catch(() => {});
    };
  }, [latest, joined, address, me, receiveRef, configureRef, stopRef]);
  const sources = local?.getVideoTracks().length ? { ...screens, [me]: local } : screens;
  const focus = select ? (sources[select] ? select : undefined)
    : cinema ? hosts?.find(id => sources[id]) : undefined;
  const focusSource = focus ? sources[focus] : undefined;
  useEffect(()=>{
    // Hint for the game only. Restore browser buffering for calls and Cinema.
    if(!gaming || !focus)return;
    const receiver=map.current.get(focus)?.tracks[1]?.receiver as (RTCRtpReceiver & {jitterBufferTarget:number|null})|undefined;
    if(!receiver || !('jitterBufferTarget' in receiver))return;
    try{receiver.jitterBufferTarget=20;}catch{return;}
    return ()=>{try{receiver.jitterBufferTarget=null;}catch{/* peer closed */}};
  },[gaming,focus,focusSource]);
  useVoiceLane(micTrack, true, true);
  useCinemaAudio(!!(cinema && focus));
  const stage = cinema || (gaming && info.state.game !== me && !!info.state.game);
  return (
    <>
      <div className="rs-line rs-call" onClickCapture={()=>enableAudio()}>
        {!joined ? (
          <button
            onClick={() => {
              fail('');
              join(true);
            }}
          >
            <Headphones /> Listen
          </button>
        ) : (
          <button onClick={stop}>
            <PhoneOff /> Leave · {count}
          </button>
        )}
        <button onClick={microphone}>
          {muted ? <MicOff /> : <Mic />}
          {muted ? 'Mic off' : 'Mic on'}
        </button>
        {!local && cinema && (
          <button title="Broadcast audio only" onClick={() => display(true)}>
            Share audio
          </button>
        )}
        <button aria-pressed={open} title={local ? 'Sharing now - open Screens to stop' : 'View shared screens'}
          className={local ? 'chosen' : ''} onClick={() => {
          fail('');
          join(true);
          show(true);
        }}>
          {local ? <MonitorOff/> : <MonitorUp/>} Screens{Object.keys(sources).length ? ' · '+Object.keys(sources).length : ''}
        </button>
        {open && (
          <MediaDrawer title="Shared screens" icon={<MonitorUp size={19}/>} close={()=>show(false)}>
            <button className="vc-primary" onClick={()=>local ? broadcast() : display()}>
              {local ? <MonitorOff size={16}/> : <MonitorUp size={16}/>}
              {local ? 'Stop sharing' : 'Share my screen'}
            </button>
            <small>{joined ? 'Connected to audio. Check screens to keep watching after closing this panel.' : 'Join to watch and listen.'}</small>
            {!joined && <button onClick={()=>join(true)}>Join audio</button>}
            {error && <div role="alert">{error}</div>}
            {!Object.keys(sources).length && <div className="vc-card">Nobody is sharing a screen right now.</div>}
            {Object.entries(sources).map(([key, stream]) => {
              const name = key === me ? 'Your screen' : info.users[key] || key;
              return <section key={key} className="vc-card space-y-2">
                <label className="vc-row cursor-pointer">
                  <input type="checkbox" checked={watch.includes(key)}
                    onChange={e=>choose(e.target.checked ? [...watch,key] : watch.filter(k=>k!==key))}/>
                  <strong className="truncate flex-1">{name}</strong><small>Live</small>
                </label>
                <Player stream={stream} local title={name}/>
              </section>;
            })}
          </MediaDrawer>
        )}
        {error && <small role="alert">{error}</small>}
      </div>
      {/* Keep a single audio sink per peer. Previews and selected screens are silent. */}
      {audioPeers.map(([key,p]) => (
        <PeerAudio key={key} peer={p} silent={!!gameMuted && info.state.game===key}/>
      ))}
      {gaming && stage && projector && createPortal(
        <div className={'rs-screen'+(focus?'':' rs-empty')}>
          {focus ? <Player stream={sources[focus]} local game title={info.users[focus]||'Game stream'}/> :
            joined ? 'Waiting for the picture from the host' : <button onClick={()=>join(true)}>Watch game</button>}
        </div>,projector)}
      {!stage && watch.some(key=>sources[key]) && (
        <div className="rs-float rs-watch">
          {watch.map(key=>sources[key] && (
            <div key={key}>
              <button title="Stop watching" onClick={()=>choose(watch.filter(k=>k!==key))}>
                {key===me?'Your screen':info.users[key] || key} ×
              </button>
              <Player stream={sources[key]} local title={info.users[key] || key}/>
            </div>
          ))}
        </div>
      )}
      {cinema && projector && createPortal(
        focus ? (
          <div className="rs-screen">
            <Player stream={sources[focus]} local title={info.users[focus] || 'Shared screen'}/>
          </div>
        ) : (
          <div className="rs-screen rs-empty">
            <MonitorUp />
            {joined ? (select ? 'Waiting for the shared screen...' : 'No screen on the stage') : 'Join to watch and listen'}
            {!joined && <button onClick={() => join(true)}>Join audio</button>}
          </div>
        ), projector)}

    </>
  );
});
