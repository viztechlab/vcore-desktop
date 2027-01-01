import { type VoiceCapabilitiesDto } from '../lib/api';
import { pilotApi, type PilotSettingsDto, type PilotStateDto } from '../lib/pilot-api';
import {
  BrowserSpeechSession, getVoicePrefs, VOICE_PREFS_EVENT, playVoiceCue, StreamingSpeechChunker,
  transcribeRecording, VoiceActivityDetector, VoiceSpeechPlayer, WavAudioCapture,
} from '../lib/voice-engine';

export type VoicePhase = 'connecting' | 'listening' | 'user_speaking' | 'transcribing' | 'thinking' | 'speaking';

export function chooseConversation(settings: PilotSettingsDto, pinned: boolean, backendId: string | undefined,
  live: VoiceCapabilitiesDto['liveBackends']) {
  const mode = settings.conversationEngine ?? 'auto';
  if (mode === 'continuous') return undefined;
  if (settings.oneWindowOnly || pinned) {
    if (mode === 'native') throw new Error('Choose Continuous Voice for One Window Only.');
    return undefined;
  }
  const id = settings.liveProviderId || backendId;
  if (id && live.some(p => p.id === id)) return id;
  if (mode === 'native' || settings.liveProviderId) {
    throw new Error('Select an active OpenAI or Gemini API key in Settings → VCORE Pilot → Live Screen Backend.');
  }
  return undefined;
}

export function browserTranscriptFor() {
  const prefs = getVoicePrefs();
  if (prefs.sttEngine !== 'browser') return;
  const browser = new BrowserSpeechSession();
  browser.start({ language: prefs.language });
  return browser;
}

interface VoiceEvents {
  phase: (phase: VoicePhase) => void;
  transcript: (text: string) => void;
  state: (state: PilotStateDto) => void;
  error: (message: string) => void;
  end: () => void;
}

/** Hands-free Chat voice pipeline. Only complete utterances enter the Pilot engine. */
export class ContinuousVoice {
  private capture = new WavAudioCapture();
  private vad = new VoiceActivityDetector();
  private phase: VoicePhase = 'connecting';
  private closed = false;
  private raf = 0;
  private browser?: BrowserSpeechSession;
  private player: VoiceSpeechPlayer;
  private prefs = getVoicePrefs();
  private pendingEpoch?: number;
  private turn = 0;
  private cancelledEpoch = -1;
  private cancelling?: Promise<void>;
  private started?: Promise<PilotStateDto>;
  private signalStarted?: (state: PilotStateDto) => void;
  private poll?: number;
  private lastState?: PilotStateDto;

  constructor(private caps: VoiceCapabilitiesDto, private events: VoiceEvents) {
    this.player = new VoiceSpeechPlayer({
      onStateChange: speaking => {
        if (this.closed) return;
        if (speaking) this.setPhase('speaking');
        else if (this.phase === 'speaking') this.setPhase('listening');
      },
      onTtsFallback: reason => { if (!this.closed) events.error(reason); },
    });
    this.player.setCapabilities(caps);
  }

  private setPhase(phase: VoicePhase) {
    this.phase = phase;
    this.events.phase(phase);
  }

  private syncPrefs = () => { this.prefs = getVoicePrefs(); };

  interrupt() {
    if (this.closed) return;
    if (this.phase === 'speaking') {
      this.player.interrupt();
      return;
    }
    if (this.phase !== 'thinking' && this.phase !== 'transcribing') return;
    // While waiting for a review approval (`asking`), let the user speak their
    // confirmation ("allow"/"deny") instead of cancelling the pending review.
    if (this.lastState?.status === 'asking') {
      this.setPhase('listening');
      return;
    }
    this.turn++;
    this.pendingEpoch = undefined;
    window.clearTimeout(this.poll);
    // Capture the next utterance immediately, but serialize its submission
    // behind cancellation of the old epoch (which may still be starting).
    const started = this.started;
    this.started = undefined;
    if (started) {
      this.cancelling = started.then(async state => {
        this.cancelledEpoch = Math.max(this.cancelledEpoch, state.epoch);
        if (this.closed || !['working', 'asking', 'recording'].includes(state.status)) return;
        const next = await pilotApi.interrupt(state.epoch, state.round);
        if (!this.closed) this.events.state(next);
      }).catch(err => {
        if (this.closed) return;
        this.events.error(err instanceof Error ? err.message : 'Could not interrupt Pilot.');
        this.events.end();
      });
    }
    this.setPhase('listening');
  }

  setMicMuted(muted: boolean) {
    this.capture.setMuted(muted);
    if (muted && this.phase === 'user_speaking') {
      this.browser?.abort();
      this.browser = undefined;
      this.capture.discardUtterance();
      this.setPhase('listening');
    }
    this.vad.begin();
  }

  setSpeakerMuted(muted: boolean) {
    this.player.setMuted(muted);
  }

  async start() {
    window.addEventListener(VOICE_PREFS_EVENT, this.syncPrefs);
    await this.capture.start({ immediateCapture: false, preRollMs: 550 });
    if (this.closed) { this.capture.close(); return; }
    this.setPhase('listening');
    const tick = (now: number) => {
      if (this.closed) return;
      const event = this.capture.isMuted() ? null : this.vad.sample(this.phase, this.capture.getLevel(), this.player.getOutputLevel(), this.prefs, now);
      if (event === 'interrupt') this.interrupt();
      if (event === 'begin' || event === 'interrupt') {
        this.capture.beginUtterance();
        this.vad.begin(now);
        this.browser = browserTranscriptFor();
        this.setPhase('user_speaking');
      }
      if (event === 'commit') void this.commit();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private async commit() {
    const turn = ++this.turn;
    this.setPhase('transcribing');
    const browserText = this.browser?.stop();
    this.browser = undefined;
    try {
      const clip = await this.capture.finishUtterance();
      if (this.closed || turn !== this.turn) return;
      if (!clip || clip.durationMs < 260 || clip.peakRms < 0.012) { this.setPhase('listening'); return; }
      const { text } = await transcribeRecording({ wavBase64: clip.base64, browserTranscript: browserText, capabilities: this.caps });
      await this.cancelling;
      if (this.closed || turn !== this.turn) return;
      if (!text.trim()) { this.setPhase('listening'); return; }
      this.events.transcript(text);
      void playVoiceCue('send');
      this.player.resetTurnLanguage();
      this.player.setTurnLanguage(text);
      this.setPhase('thinking');
      this.lastState = undefined;
      const request = pilotApi.run(text, { fromVoice: true });
      const announced = new Promise<PilotStateDto>(resolve => { this.signalStarted = resolve; });
      this.started = Promise.race([request, announced]);
      // The HTTP response can arrive after the first Socket.IO status.
      void this.started.catch(() => {});
      const state = await request;
      if (this.closed || turn !== this.turn) return;
      this.pendingEpoch = state.epoch;
      // Socket.IO can deliver the terminal snapshot before the HTTP response.
      const latest = this.lastState as PilotStateDto | undefined;
      this.observe(latest && latest.epoch >= state.epoch && ['done', 'reply', 'error', 'paused', 'idle'].includes(latest.status) ? latest : state);
      if (this.pendingEpoch !== undefined) this.poll = window.setTimeout(this.refresh, 1200);
    } catch (err) {
      if (!this.closed && turn === this.turn) {
        this.events.error(err instanceof Error ? err.message : String(err));
        // Keep Conversation Mode open and listening (Chat Voice Mode parity) instead of exiting on a single turn error
        this.setPhase('listening');
      }
    }
  }

  private refresh = async () => {
    const epoch = this.pendingEpoch;
    if (this.closed || epoch === undefined) return;
    try {
      const state = await pilotApi.getState();
      if (this.closed || this.pendingEpoch !== epoch) return;
      this.observe(state);
      if (this.pendingEpoch !== undefined) this.poll = window.setTimeout(this.refresh, 1200);
    } catch {
      if (!this.closed) this.events.end();
    }
  };

  observe(state: PilotStateDto) {
    if (this.closed || state.epoch <= this.cancelledEpoch) return;
    if (state.status === 'idle' && state.statusText === 'Interrupted') return;
    if (['working', 'asking', 'recording'].includes(state.status)) {
      this.signalStarted?.(state);
      this.signalStarted = undefined;
    }
    this.lastState = state;
    // Only end Continuous Conversation when the user explicitly stopped Pilot or switched to Native Live.
    if ((state.status === 'idle' && state.statusText === 'Stopped') || state.liveActive) {
      this.events.end();
      return;
    }
    if (this.pendingEpoch === undefined || state.epoch < this.pendingEpoch) return;
    if (state.epoch !== this.pendingEpoch) {
      // Another turn started (e.g. Carry on or typed follow-up) - adopt its epoch and stay in Conversation Mode.
      this.pendingEpoch = state.epoch;
    }
    this.events.state(state);
    if (state.status === 'asking') {
      // Keep listening so the user can speak "allow"/"deny" while the review dialog is open.
      if (this.phase === 'thinking') this.setPhase('listening');
      return;
    }
    if (['working', 'recording'].includes(state.status)) return;
    window.clearTimeout(this.poll);
    this.pendingEpoch = undefined;
    this.started = undefined;
    this.signalStarted = undefined;
    // Stay in Conversation Mode after pause/error/idle/done - return cleanly to listening until user clicks Stop or presses Esc.
    if (state.status === 'paused' || state.status === 'error' || state.status === 'idle') {
      this.setPhase('listening');
      return;
    }
    const reply = state.replyText || state.statusText;
    const sentences = new StreamingSpeechChunker().flush(reply);
    if (this.player.isMuted() || !sentences.length) { this.setPhase('listening'); return; }
    for (const sentence of sentences) this.player.enqueue(sentence);
  }

  announce(text: string) {
    if (this.closed || this.phase !== 'listening' || this.player.isMuted()) return;
    this.player.enqueue(text);
  }

  close() {
    this.closed = true;
    window.removeEventListener(VOICE_PREFS_EVENT, this.syncPrefs);
    window.cancelAnimationFrame(this.raf);
    window.clearTimeout(this.poll);
    this.browser?.abort();
    this.capture.close();
    this.player.destroy();
  }
}
