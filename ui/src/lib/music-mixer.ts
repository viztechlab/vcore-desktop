import { useEffect, useState } from 'react';
import { applyContextOutput, bindAudioOutput } from './audio-devices';

const defaults = {voice:85, screen:80, duck:true, cinema:true, normalize:true, fade:2, eq:'Flat', bass:0, mid:0, high:0};
export type Mix = typeof defaults;
const storageKey='vcore.music.mix';
let mix = {...defaults};
try {mix={...defaults,...JSON.parse(localStorage.getItem(storageKey) || '{}')};} catch {}
let speakingUntil=0;
let cinemaCount=0;
let context: AudioContext | undefined;
export function enableAudio() {
  if (!window.AudioContext) return;
  context ??= new AudioContext();
  void applyContextOutput(context);
  if (context.state==='suspended') void context.resume().catch(()=>{});
  return context;
}
if (typeof window !== 'undefined') {
  window.addEventListener('vcore-audio-devices', () => {
    if (context) void applyContextOutput(context);
  });
}
export function useMix() {
  const [value,set]=useState(mix);
  useEffect(()=>{
    const update=()=>set(mix);
    window.addEventListener('vcore-mixer',update);
    return ()=>window.removeEventListener('vcore-mixer',update);
  },[]);
  return [value,(change: Partial<Mix>)=>{
    mix={...mix,...change};
    localStorage.setItem(storageKey,JSON.stringify(mix));
    window.dispatchEvent(new Event('vcore-mixer'));
  }] as const;
}
export function useCinemaAudio(active:boolean) {
  useEffect(()=>{
    if (!active) return;
    cinemaCount++;
    return ()=>{cinemaCount--;};
  },[active]);
}

// One audio output per remote transceiver. Preview videos never carry audio.
export function useVoiceLane(track: MediaStreamTrack | undefined, mic:boolean, local=false) {
  useEffect(()=>{
    if (!track) return;
    const stream=new MediaStream([track]);
    const el = new Audio();
    el.srcObject=stream;
    const unbindOutput = bindAudioOutput(el);
    function adjust(){el.volume=(mic?mix.voice:mix.screen)/100;}
    adjust();
    if (!local) void el.play().catch(()=>{});
    window.addEventListener('vcore-mixer',adjust);
    let cleanup=()=>{};
    const ctx=mic && enableAudio();
    if(ctx) {
      const src=ctx.createMediaStreamSource(stream);
      const meter=ctx.createAnalyser();
      meter.fftSize=512;
      src.connect(meter);
      const samples=new Float32Array(512);
      const interval=setInterval(()=>{
        if(!mix.duck || track.muted || !track.enabled) return;
        meter.getFloatTimeDomainData(samples);
        if(samples.reduce((sum,n)=>sum+n*n,0)/samples.length>.0005) speakingUntil=performance.now()+480;
      },90);
      cleanup=()=>{clearInterval(interval);src.disconnect();meter.disconnect();};
    }
    return ()=>{
      cleanup();
      unbindOutput();
      window.removeEventListener('vcore-mixer',adjust);
      el.pause();el.srcObject=null;
    };
  },[track,mic,local]);
}

type Deck = { el:HTMLAudioElement; cancelFade:()=>void; gain?:GainNode; nodes:AudioNode[]; stop:()=>void };
export class MusicOutput {
  active?:Deck;
  tail?:Deck;
  private level=0.8;
  private silent=false;
  private timeout?:number;
  volume(level:number, muted:boolean) {
    this.level=level;
    this.silent=muted;
    for(const deck of [this.active,this.tail]) if(deck) {
      deck.el.volume=level;
      deck.el.muted=muted;
    }
  }
  attach(el:HTMLAudioElement) {
    const ctx=enableAudio();
    const nodes:AudioNode[]=[];
    let timer:number|undefined;
    const deck:Deck={el,nodes,cancelFade:()=>el.removeEventListener('playing', startFade),stop:()=>{
      deck.cancelFade();
      clearInterval(timer);
      nodes.forEach(n=>n.disconnect());
      el.pause();
      el.removeAttribute('src');
      el.load();el.remove();
    }};
    if(ctx && ctx.state==='running') {
      const src=ctx.createMediaElementSource(el);
      const filters=['lowshelf','peaking','highshelf'].map((type,i)=>{
        const filter=ctx.createBiquadFilter();
        filter.type=type as BiquadFilterType;
        filter.frequency.value=[180,1200,5500][i];
        return filter;
      });
      const meter=ctx.createAnalyser();
      meter.fftSize=1024;
      const samples=new Float32Array(meter.fftSize);
      const trim=ctx.createGain();
      const gain=ctx.createGain();
      deck.gain=gain;
      const limiter=ctx.createDynamicsCompressor();
      limiter.threshold.value=-3;
      limiter.ratio.value=16;
      nodes.push(src,...filters,meter,trim,gain,limiter);
      nodes.reduce((prev,n)=>prev.connect(n)).connect(ctx.destination);
      let norm=1;
      const adjust=()=>{
        const now=ctx.currentTime;
        filters.forEach((f,i)=>f.gain.setTargetAtTime([mix.bass,mix.mid,mix.high][i],now,.05));
        meter.getFloatTimeDomainData(samples);
        const rms=Math.sqrt(samples.reduce((sum,x)=>sum+x*x,0)/samples.length);
        if(!mix.normalize) norm=1;
        else if(rms>.015) norm=.94*norm+.06*Math.max(.45,Math.min(2,.14/rms));
        const quiet=(mix.duck && speakingUntil>performance.now()) || (mix.cinema && cinemaCount>0);
        trim.gain.setTargetAtTime(norm*(quiet?.23:1),now,quiet?.06:.32);
      };
      timer=window.setInterval(adjust,120);
      adjust();
    }
    this.active=deck;
    this.volume(this.level,this.silent);
    const startFade = () => {
      if(!this.tail || !ctx || !deck.gain || !this.tail.gain || !mix.fade) return;
      const now=ctx.currentTime;
      deck.gain.gain.setValueAtTime(0,now);
      deck.gain.gain.linearRampToValueAtTime(1,now+mix.fade);
      this.tail.gain.gain.cancelScheduledValues(now);
      this.tail.gain.gain.setValueAtTime(this.tail.gain.gain.value,now);
      this.tail.gain.gain.linearRampToValueAtTime(0,now+mix.fade);
      clearTimeout(this.timeout);
      this.timeout=window.setTimeout(()=>this.clearTail(),mix.fade*1000+30);
      deck.cancelFade();
    };
    el.addEventListener('playing', startFade);
  }
  clearTail() {
    clearTimeout(this.timeout);
    this.tail?.stop();
    this.tail=undefined;
  }
  release(fade:boolean) {
    this.clearTail();
    if (this.active) {
      this.active.cancelFade();
      if(fade && mix.fade && this.active.gain && !this.active.el.paused) {
        this.tail=this.active;
        this.timeout=window.setTimeout(()=>this.clearTail(),3500);
      } else this.active.stop();
    }
    this.active=undefined;
  }
}
