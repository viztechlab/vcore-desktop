import { pilotApi, type PilotStateDto } from '../lib/pilot-api';
import { applyContextOutput, openMicrophone } from '../lib/audio-devices';
import { getVoicePrefs, VoiceActivityDetector, base64ToPcm16Float, pcm16ToBase64, resampleLinear } from '../lib/voice-engine';

// Only the bar that received a user gesture owns the microphone and speaker.
export class PilotLiveAudio {
  private ctx = new AudioContext();
  private stream?: MediaStream;
  private processor?: ScriptProcessorNode;
  private playing = new Set<AudioBufferSourceNode>();
  private time = 0;
  private closed = false;
  private micMuted = false;
  private speakerMuted = false;
  private receiving = false;
  working = false;
  private skipTurn = false;
  private raf = 0;
  private output = this.ctx.createAnalyser();

  constructor(private onSpeaking: (value: boolean) => void, private interruptWork: () => void) {
    this.output.connect(this.ctx.destination);
  }

  private queue = Promise.resolve();
  private pending = 0;
  epoch?: number;

  async prepare() {
    await this.ctx.resume();
    await applyContextOutput(this.ctx);
    const stream = await openMicrophone();
    if (this.closed) {
      stream.getTracks().forEach(t => t.stop());
      throw new Error('Live start cancelled.');
    }
    this.stream = stream;
  }

  start(state: PilotStateDto, failed: () => void) {
    if (!state.liveActive || !this.stream || this.closed) throw new Error('Live session ended.');
    const { epoch, liveInputRate } = state;
    this.epoch = epoch;
    const mic = this.ctx.createMediaStreamSource(this.stream);
    const input = this.ctx.createAnalyser();
    mic.connect(input);
    const data = new Uint8Array(512);
    const level = (node: AnalyserNode) => {
      node.getByteTimeDomainData(data);
      let sum = 0;
      for (const sample of data) sum += ((sample - 128) / 128) ** 2;
      return Math.min(1, 3.2 * Math.sqrt(sum / data.length));
    };
    const vad = new VoiceActivityDetector();
    const tick = (now: number) => {
      if (this.closed) return;
      const speaking = this.playing.size > 0;
      if (vad.sample(speaking ? 'speaking' : this.working ? 'thinking' : 'listening', this.micMuted ? 0 : level(input),
        speaking ? level(this.output) : 0, getVoicePrefs(), now) === 'interrupt') this.interrupt();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
    const processor = this.ctx.createScriptProcessor(4096, 1, 1);
    this.processor = processor;
    processor.onaudioprocess = ({ inputBuffer }) => {
      if (this.closed || this.pending >= 6) return;
      // Preserve stream timing, but keep the provider VAD from cutting off a reply when disabled.
      const silent = this.micMuted || (this.playing.size > 0 && !getVoicePrefs().bargeIn);
      const samples = silent ? new Float32Array(inputBuffer.length) : inputBuffer.getChannelData(0);
      const chunk = pcm16ToBase64(resampleLinear(samples, inputBuffer.sampleRate, liveInputRate));
      this.pending++;
      this.queue = this.queue.then(async () => {
        if (!this.closed && !this.micMuted) await pilotApi.sendLiveAudio(chunk, epoch);
      }).catch(() => { if (!this.closed) failed(); }).finally(() => { this.pending--; });
    };
    this.stream.getAudioTracks()[0].addEventListener('ended', () => { if (!this.closed) failed(); }, { once: true });
    mic.connect(processor);
    processor.connect(this.ctx.destination);
  }

  setMicMuted(muted: boolean) {
    this.micMuted = muted;
    this.stream?.getAudioTracks().forEach(track => { track.enabled = !muted; });
  }

  setSpeakerMuted(muted: boolean) {
    this.speakerMuted = muted;
    if (muted) this.clearPlayback();
  }

  private clearPlayback() {
    this.playing.forEach(node => node.stop());
    this.playing.clear();
    this.time = 0;
    this.onSpeaking(false);
  }

  interrupt() {
    // Stop local playback immediately, including late packets from this turn.
    // The live provider handles generation interruption when it hears speech.
    if (this.working) {
      this.working = false;
      this.interruptWork();
    }
    this.skipTurn = this.receiving;
    this.clearPlayback();
  }

  endTurn(epoch: number) {
    if (epoch !== this.epoch) return;
    this.receiving = this.skipTurn = false;
  }

  play(epoch: number, pcm: string) {
    if (this.closed || epoch !== this.epoch) return;
    if (!pcm) {
      this.endTurn(epoch);
      this.clearPlayback();
      return;
    }
    this.receiving = true;
    if (this.skipTurn || this.speakerMuted) return;
    const samples = base64ToPcm16Float(pcm);
    const buffer = this.ctx.createBuffer(1, samples.length, 24000);
    buffer.getChannelData(0).set(samples);
    const node = this.ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(this.output);
    if (!this.playing.size) this.onSpeaking(true);
    this.playing.add(node);
    node.addEventListener('ended', () => {
      if (this.playing.delete(node) && !this.closed && !this.playing.size) this.onSpeaking(false);
    }, { once: true });
    this.time = Math.max(this.time, this.ctx.currentTime);
    node.start(this.time);
    this.time += buffer.duration;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    cancelAnimationFrame(this.raf);
    this.processor?.disconnect();
    this.stream?.getTracks().forEach(t => t.stop());
    void this.ctx.close();
  }
}
