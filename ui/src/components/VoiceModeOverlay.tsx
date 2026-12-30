import { findLastMatching } from '../lib/array-order';
import { useCommittedRef } from '../lib/use-committed-ref';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Captions,
  CaptionsOff,
  Check,
  Copy,
  Hand,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { type AssistantDto, type MessageDto, type ProviderDto, type VoiceCapabilitiesDto } from '../lib/api';
import { WhisperModels } from './WhisperModels';
import { type LocalWhisperStatusDto } from '../lib/pilot-api';
import { matchesShortcut, readShortcuts } from '../lib/shortcuts';
import {
  AUDIO_PREFS_EVENT,
  getAudioPrefs,
  listAudioDevices,
  setAudioPrefs,
  type AudioDeviceInfo,
} from '../lib/audio-devices';
import {
  BrowserSpeechSession,
  GEMINI_LIVE_VOICES,
  NativeLiveVoiceClient,
  OPENAI_LIVE_VOICES,
  StreamingSpeechChunker,
  VOICE_PREFS_EVENT,
  VoiceActivityDetector,
  VoiceSpeechPlayer,
  WavAudioCapture,
  getVoicePrefs,
  playVoiceCue,
  sanitizeVoiceTranscript,
  setVoicePrefs,
  transcribeRecording,
  type NativeLiveReadyInfo,
  type VoicePrefs,
} from '../lib/voice-engine';
import { VoiceIOSettings } from './VoiceIOSettings';
import type { LiveToolChip } from './ChatStage';
import { Markdown } from './ChatMarkdown';
import { useVoiceIdle, VoiceIdleSetting } from './VoiceIdle';
import { Combobox } from './ui/Combobox';
import { Switch } from './ui/Switch';

/** Crisp Antigravity-style 5-bar voice waveform icon. */
export function VoiceModeIcon({ size = 14, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 18 18"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect x="1.75" y="7" width="1.9" height="4" rx="0.95" fill="currentColor" />
      <rect x="4.9" y="4.25" width="1.9" height="9.5" rx="0.95" fill="currentColor" />
      <rect x="8.05" y="2.25" width="1.9" height="13.5" rx="0.95" fill="currentColor" />
      <rect x="11.2" y="4.75" width="1.9" height="8.5" rx="0.95" fill="currentColor" />
      <rect x="14.35" y="6.75" width="1.9" height="4.5" rx="0.95" fill="currentColor" />
    </svg>
  );
}

type VoicePhase =
  | 'connecting'
  | 'listening'
  | 'user_speaking'
  | 'transcribing'
  | 'thinking'
  | 'speaking'
  | 'muted'
  | 'error';

interface VoiceTurnPreview {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  streaming?: boolean;
}

export interface VoiceModeOverlayProps {
  threadId?: string | null;
  assistant?: AssistantDto;
  provider?: ProviderDto;
  messages: MessageDto[];
  liveTools: Record<string, LiveToolChip[]>;
  liveFocus?: string;
  isStreaming: boolean;
  statusError?: string | null;
  capabilities: VoiceCapabilitiesDto | null;
  onSend: (text: string) => void;
  onStop: () => void;
  onOpenSettings?: () => void;
  onClose: () => void;
}

export function VoiceModeOverlay({
  threadId,
  assistant,
  provider,
  messages,
  liveTools,
  liveFocus,
  isStreaming,
  statusError,
  capabilities,
  onSend,
  onStop,
  onOpenSettings,
  onClose,
}: VoiceModeOverlayProps) {
  const [prefs, setPrefs] = useState<VoicePrefs>(() => getVoicePrefs());
  const [audioPrefs, setAudioPrefsState] = useState(() => getAudioPrefs());
  const [inputs, setInputs] = useState<AudioDeviceInfo[]>([]);
  const [outputs, setOutputs] = useState<AudioDeviceInfo[]>([]);

  const [phase, setPhase] = useState<VoicePhase>('connecting');
  const [micMuted, setMicMuted] = useState(false);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [showCaptions, setShowCaptions] = useState(true);
  const [docked, setDocked] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [liveUserInterim, setLiveUserInterim] = useState('');
  const [turns, setTurns] = useState<VoiceTurnPreview[]>([]);
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);
  const [pttHolding, setPttHolding] = useState(false);
  const [silenceProgress, setSilenceProgress] = useState(0);
  const [liveReadyInfo, setLiveReadyInfo] = useState<NativeLiveReadyInfo | null>(null);
  const [liveFallbackCascaded, setLiveFallbackCascaded] = useState(false);
  const [localWhisperState, setLocalWhisperState] = useState<LocalWhisperStatusDto | null>(
    () => capabilities?.localWhisper ?? null,
  );

  const capWhisper = capabilities?.localWhisper;
  const [prevCapWhisper, setPrevCapWhisper] = useState(capWhisper);
  if (prevCapWhisper !== capWhisper) {
    setPrevCapWhisper(capWhisper);
    if (capWhisper) setLocalWhisperState(capWhisper);
  }

  const liveTargetBackendId = useMemo(() => {
    if (liveFallbackCascaded || prefs.voiceModeEngine === 'cascaded') return null;
    const liveList = capabilities?.liveBackends ?? [];
    if (liveList.length === 0) return null;
    if (prefs.liveBackendId && liveList.some((b) => b.id === prefs.liveBackendId)) {
      return prefs.liveBackendId;
    }
    if (provider?.id && liveList.some((b) => b.id === provider.id)) {
      return provider.id;
    }
    if (prefs.voiceModeEngine === 'live') {
      return liveList[0]?.id ?? null;
    }
    return null;
  }, [capabilities?.liveBackends, liveFallbackCascaded, prefs.liveBackendId, prefs.voiceModeEngine, provider?.id]);

  const useNativeLive = Boolean(liveTargetBackendId);
  const openaiLive = capabilities?.liveBackends.find(b => b.id === liveTargetBackendId)?.providerType === 'openai';
  const liveVoice = openaiLive ? prefs.openaiLiveVoice : prefs.liveVoice;

  const captureRef = useRef<WavAudioCapture | null>(null);
  const liveClientRef = useRef<NativeLiveVoiceClient | null>(null);
  const browserSttRef = useRef<BrowserSpeechSession | null>(null);
  const playerRef = useRef<VoiceSpeechPlayer | null>(null);
  const chunkerRef = useRef<StreamingSpeechChunker>(new StreamingSpeechChunker());
  const settingsPopRef = useRef<HTMLDivElement | null>(null);
  const orbCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const captionsScrollRef = useRef<HTMLDivElement | null>(null);
  const liveTurnCounterRef = useRef(0);
  const activeLiveAiIdRef = useRef<string | null>(null);

  const phaseRef = useCommittedRef(phase);
  const micMutedRef = useCommittedRef(micMuted);
  const prefsRef = useCommittedRef<VoicePrefs>(prefs);
  const pttHoldingRef = useCommittedRef(pttHolding);
  const isStreamingRef = useCommittedRef(isStreaming);
  const activeTurnStartCountRef = useRef<number | null>(null);
  const activeAssistantMsgIdRef = useRef<string | null>(null);
  const waitingForAssistantRef = useRef(false);
  const closedRef = useRef(false);
  const messagesLenRef = useCommittedRef(messages.length);
  const dockedRef = useCommittedRef(docked);

  // VAD tracking refs
  const vad = useRef(new VoiceActivityDetector());


  // Sync prefs & audio devices
  useEffect(() => {
    const syncVoice = () => setPrefs(getVoicePrefs());
    const syncAudio = () => setAudioPrefsState(getAudioPrefs());
    window.addEventListener(VOICE_PREFS_EVENT, syncVoice);
    window.addEventListener(AUDIO_PREFS_EVENT, syncAudio);
    void listAudioDevices()
      .then((d) => {
        setInputs(d.inputs);
        setOutputs(d.outputs);
      })
      .catch(() => undefined);
    return () => {
      window.removeEventListener(VOICE_PREFS_EVENT, syncVoice);
      window.removeEventListener(AUDIO_PREFS_EVENT, syncAudio);
    };
  }, []);

  // Close settings popover on outside mousedown (ignore clicks inside portaled Combobox menus)
  useEffect(() => {
    if (!settingsOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('[data-combobox-menu="true"]')) return;
      if (settingsPopRef.current && !settingsPopRef.current.contains(target)) {
        setSettingsOpen(false);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    return () => window.removeEventListener('mousedown', onMouseDown);
  }, [settingsOpen]);

  const capabilitiesRef = useCommittedRef(capabilities);
  // Initialize TTS player
  useEffect(() => {
    const player = new VoiceSpeechPlayer({
      onStateChange: (speakingNow) => {
        if (closedRef.current) return;
        if (speakingNow) {
          setPhase('speaking');
        } else if (waitingForAssistantRef.current && isStreamingRef.current) {
          setPhase('thinking');
        } else if (!isStreamingRef.current && !waitingForAssistantRef.current) {
          setPhase(micMutedRef.current ? 'muted' : 'listening');
        }
      },
      onTtsFallback: (reason) => {
        if (!closedRef.current) setErrorMsg(reason);
      },
      onTtsOk: () => {
        if (!closedRef.current) setErrorMsg((cur) => (cur.includes('TTS fallback') ? '' : cur));
      },
    });
    player.setCapabilities(capabilitiesRef.current);
    playerRef.current = player;
    return () => {
      player.destroy();
      playerRef.current = null;
    };
  }, [micMutedRef, isStreamingRef, capabilitiesRef]);

  useEffect(() => {
    playerRef.current?.setCapabilities(capabilities);
  }, [capabilities]);

  const assistantCode = assistant?.code;
  // Boot microphone stream (Native Live WebSocket OR Cascaded pipeline)
  const startMicPipeline = useCallback(async () => {
    liveClientRef.current?.close();
    liveClientRef.current = null;
    captureRef.current?.close();
    captureRef.current = null;
    setLiveReadyInfo(null);
    setErrorMsg('');
    setPhase('connecting');

    if (useNativeLive && liveTargetBackendId) {
      const client = new NativeLiveVoiceClient({
        onReady: (info) => {
          if (closedRef.current) return;
          setLiveReadyInfo(info);
          client.setMicMuted(micMutedRef.current);
          client.setSpeakerMuted(speakerMuted);
          setPhase(micMutedRef.current ? 'muted' : 'listening');
          void playVoiceCue('ready');
        },
        onThinking: () => {
          if (!closedRef.current) setPhase('thinking');
        },
        onUserTranscript: (text, isFinal) => {
          if (closedRef.current) return;
          if (!isFinal) {
            setLiveUserInterim(sanitizeVoiceTranscript(text));
          } else {
            setLiveUserInterim('');
            const clean = sanitizeVoiceTranscript(text);
            if (clean) {
              liveTurnCounterRef.current += 1;
              const id = `live-u-${liveTurnCounterRef.current}`;
              setTurns((prev) => [...prev.slice(-14), { id, role: 'user', text: clean }]);
            }
          }
        },
        onAssistantTranscript: (text, isFinal) => {
          if (closedRef.current) return;
          const clean = text.trim();
          if (!clean) return;
          if (!activeLiveAiIdRef.current) {
            liveTurnCounterRef.current += 1;
            activeLiveAiIdRef.current = `live-a-${liveTurnCounterRef.current}`;
          }
          const aid = activeLiveAiIdRef.current;
          setTurns((prev) => {
            const idx = prev.findIndex((t) => t.id === aid);
            const item: VoiceTurnPreview = { id: aid, role: 'assistant', text: clean, streaming: !isFinal };
            if (idx >= 0) {
              const copy = [...prev];
              copy[idx] = item;
              return copy;
            }
            return [...prev.slice(-14), item];
          });
          if (isFinal) {
            activeLiveAiIdRef.current = null;
          }
        },
        onSpeakingChange: (speakingNow) => {
          if (closedRef.current) return;
          setPhase(speakingNow ? 'speaking' : micMutedRef.current ? 'muted' : 'listening');
        },
        onInterrupted: () => {
          if (closedRef.current) return;
          activeLiveAiIdRef.current = null;
          setPhase(micMutedRef.current ? 'muted' : 'listening');
        },
        onTurnComplete: () => {
          if (closedRef.current) return;
          setLiveUserInterim('');
          setPhase(current => current === 'thinking' ? (micMutedRef.current ? 'muted' : 'listening') : current);
          activeLiveAiIdRef.current = null;
        },
        onError: (message) => {
          if (closedRef.current) return;
          setErrorMsg(message);
          setPhase('error');
        },
        onClose: () => {
          if (closedRef.current) return;
          setLiveReadyInfo(null);
        },
      });
      liveClientRef.current = client;
      try {
        await client.connect({
          threadId,
          providerId: liveTargetBackendId,
          voice: liveVoice,
          language: prefsRef.current.language || undefined,
          assistantCode,
        });
      } catch (err) {
        if (closedRef.current) return;
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMsg(
          /notallowed|permission|denied/i.test(msg)
            ? 'Microphone access was denied. Allow microphone access to use Voice Mode.'
            : msg || 'Could not start Native Live Voice Mode.',
        );
        setPhase('error');
      }
      return;
    }

    try {
      const cap = new WavAudioCapture();
      await cap.start({ immediateCapture: false, preRollMs: 550 });
      if (closedRef.current) {
        cap.close();
        return;
      }
      cap.setMuted(micMutedRef.current);
      captureRef.current = cap;
      vad.current = new VoiceActivityDetector();
      setPhase(micMutedRef.current ? 'muted' : 'listening');
      void playVoiceCue('ready');
    } catch (err) {
      if (closedRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(
        /notallowed|permission|denied/i.test(msg)
          ? 'Microphone access was denied. Allow microphone access to use Voice Mode.'
          : msg || 'Could not open microphone.',
      );
      setPhase('error');
    }
  }, [micMutedRef, prefsRef, assistantCode, liveTargetBackendId, liveVoice, speakerMuted, threadId, useNativeLive]);

  useEffect(() => {
    closedRef.current = false;
    const initTimer = window.setTimeout(() => { void startMicPipeline(); }, 0);
    return () => {
      window.clearTimeout(initTimer);
      closedRef.current = true;
      liveClientRef.current?.close();
      liveClientRef.current = null;
      browserSttRef.current?.abort();
      browserSttRef.current = null;
      captureRef.current?.close();
      captureRef.current = null;
      playerRef.current?.destroy();
    };
  }, [startMicPipeline, audioPrefs.inputId, liveVoice]);

  // Interrupt AI speech / thinking and jump right back to listening
  const stoppingRef = useRef<Promise<void> | null>(null);
  const interruptAssistant = useCallback(() => {
    if (liveClientRef.current) {
      liveClientRef.current.bargeIn();
      activeLiveAiIdRef.current = null;
      setPhase(micMutedRef.current ? 'muted' : 'listening');
      return;
    }
    playerRef.current?.interrupt();
    if ((isStreamingRef.current || waitingForAssistantRef.current) && !stoppingRef.current) {
      stoppingRef.current = Promise.resolve(onStop()).catch(err => {
        setErrorMsg(err instanceof Error ? err.message : 'Could not interrupt this turn.');
      }).finally(() => { stoppingRef.current = null; });
    }
    setTurns(prev => prev.map(turn => turn.streaming ? { ...turn, streaming: false } : turn));
    waitingForAssistantRef.current = false;
    activeTurnStartCountRef.current = null;
    activeAssistantMsgIdRef.current = null;
    chunkerRef.current.reset();
    setPhase(micMutedRef.current ? 'muted' : 'listening');
  }, [micMutedRef, isStreamingRef, onStop]);

  const activeProviderId = provider?.id;
  // Commit the active user utterance -> transcribe -> send to real thread
  const commitUtterance = useCallback(async () => {
    const cap = captureRef.current;
    if (!cap) return;
    if (phaseRef.current !== 'user_speaking') return;

    const browserTranscript = browserSttRef.current?.stop() ?? '';
    browserSttRef.current = null;
    setSilenceProgress(0);
    setPhase('transcribing');

    const clip = await cap.finishUtterance();
    if (closedRef.current) return;

    if (!clip || clip.durationMs < 260 || clip.peakRms < 0.012) {
      setLiveUserInterim('');
      setPhase(micMutedRef.current ? 'muted' : 'listening');
      return;
    }

    try {
      const result = await transcribeRecording({
        wavBase64: clip.base64,
        browserTranscript,
        activeProviderId,
        capabilities,
      });
      await stoppingRef.current;
      if (closedRef.current) return;

      const spoken = result.text.trim();
      setLiveUserInterim('');
      if (!spoken) {
        setPhase(micMutedRef.current ? 'muted' : 'listening');
        return;
      }

      void playVoiceCue('send');
      setErrorMsg('');
      setTurns((prev) => [
        ...prev.slice(-14),
        { id: `u-${Date.now()}`, role: 'user', text: spoken },
      ]);

      // Track where the assistant reply will appear in `messages`
      activeTurnStartCountRef.current = messagesLenRef.current;
      activeAssistantMsgIdRef.current = null;
      waitingForAssistantRef.current = true;
      chunkerRef.current.reset();
      playerRef.current?.resetTurnLanguage();
      playerRef.current?.setTurnLanguage(spoken);
      setPhase('thinking');
      onSend(spoken);
    } catch (err) {
      if (closedRef.current) return;
      setLiveUserInterim('');
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setPhase(micMutedRef.current ? 'muted' : 'listening');
    }
  }, [phaseRef, messagesLenRef, micMutedRef, capabilities, onSend, activeProviderId]);

  // Begin capturing an utterance (triggered by VAD or Push-to-talk)
  const beginUserSpeech = useCallback(() => {
    const cap = captureRef.current;
    if (!cap || micMutedRef.current) return;
    setErrorMsg('');
    cap.beginUtterance();
    vad.current.begin();
    setSilenceProgress(0);
    setPhase('user_speaking');

    if (prefsRef.current.sttEngine === 'browser' || prefsRef.current.sttEngine === 'auto') {
      browserSttRef.current?.abort();
      const stt = new BrowserSpeechSession();
      const ok = stt.start({
        language: prefsRef.current.language || undefined,
        onUpdate: (full) => {
          if (!closedRef.current) setLiveUserInterim(sanitizeVoiceTranscript(full));
        },
      });
      if (ok) browserSttRef.current = stt;
    }
  }, [prefsRef, micMutedRef]);

  // Watch `messages` + `isStreaming` to stream assistant reply into captions & TTS.
  // Handles multi-step tool turns where the assistant emits an opening preface, runs tools
  // (empty tool-call messages), and then emits a new assistant message with the final answer.
  const prevStreamingRef = useRef(isStreaming);
  const lastAssistantTextRef = useRef<string>('');
  useEffect(() => {
    const wasStreaming = prevStreamingRef.current;
    prevStreamingRef.current = isStreaming;

    if (!waitingForAssistantRef.current && activeTurnStartCountRef.current === null) return;

    const startIdx = activeTurnStartCountRef.current ?? 0;
    const recent = messages.slice(startIdx);
    const latestAssistant = findLastMatching(recent, (m) => m.senderType === 'assistant' && (m.content ?? '').trim().length > 0);

    if (latestAssistant) {
      const text = (latestAssistant.content ?? '').trim();
      const prevId = activeAssistantMsgIdRef.current;
      if (prevId && prevId !== latestAssistant.id) {
        // Flush any remaining tail from the previous assistant message before switching to the new one
        if (lastAssistantTextRef.current) {
          const prevTail = chunkerRef.current.flush(lastAssistantTextRef.current);
          for (const s of prevTail) {
            playerRef.current?.enqueue(s);
          }
        }
        chunkerRef.current.reset();
      }
      activeAssistantMsgIdRef.current = latestAssistant.id;
      lastAssistantTextRef.current = text;

      if (text) {
        setTurns((prev) => {
          const idx = prev.findIndex((t) => t.id === latestAssistant.id);
          const nextItem: VoiceTurnPreview = {
            id: latestAssistant.id,
            role: 'assistant',
            text,
            streaming: isStreaming,
          };
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = nextItem;
            return copy;
          }
          return [...prev.slice(-14), nextItem];
        });

        // Lock detected language from the full reply so short headings/bullets stay in the same language
        playerRef.current?.setTurnLanguage(text);
        // Pull newly completed sentences into TTS immediately while streaming
        const sentences = chunkerRef.current.pullReady(text);
        for (const s of sentences) {
          playerRef.current?.enqueue(s);
        }
      }
    }

    // Stream completed: flush remaining tail into TTS
    if (wasStreaming && !isStreaming) {
      waitingForAssistantRef.current = false;
      if (latestAssistant?.content) {
        playerRef.current?.setTurnLanguage(latestAssistant.content);
        const tail = chunkerRef.current.flush(latestAssistant.content);
        for (const s of tail) {
          playerRef.current?.enqueue(s);
        }
      }
      activeTurnStartCountRef.current = null;
      lastAssistantTextRef.current = '';
      if (!playerRef.current?.isSpeaking()) {
        setPhase(micMutedRef.current ? 'muted' : 'listening');
      }
    }
  }, [micMutedRef, isStreaming, messages]);

  // Surface chat/backend errors cleanly instead of getting stuck in Thinking
  useEffect(() => {
    if (!statusError || !waitingForAssistantRef.current) return;
    waitingForAssistantRef.current = false;
    activeTurnStartCountRef.current = null;
    setErrorMsg(statusError);
    setPhase(micMutedRef.current ? 'muted' : 'listening');
  }, [micMutedRef, statusError]);

  // Auto-scroll captions panel
  useEffect(() => {
    const el = captionsScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns, liveUserInterim]);

  // Active running tool summary for the Thinking pill
  const activeToolLabel = useMemo(() => {
    const allLive = Object.values(liveTools).flat();
    const running = findLastMatching(allLive, (t) => t.status === 'running' || t.status === 'streaming');
    if (running) return `Running ${running.name.replace(/_/g, ' ')}…`;
    if (allLive.length > 0 && isStreaming) return `Using ${allLive.length} tool${allLive.length === 1 ? '' : 's'}…`;
    return '';
  }, [isStreaming, liveTools]);

  // Main 60fps loop: VAD detection + Barge-in + Antigravity Voice Orb Canvas
  const beginUserSpeechRef = useCommittedRef(beginUserSpeech);
  const commitUtteranceRef = useCommittedRef(commitUtterance);
  const interruptAssistantRef = useCommittedRef(interruptAssistant);

  useEffect(() => {
    let raf = 0;
    let smoothLevel = 0;
    let time = 0;
    let lastTs = 0;

    const frame = (now: number) => {
      const dt = lastTs > 0 ? Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000)) : 0.016;
      lastTs = now;
      time += dt;
      const liveClient = liveClientRef.current;
      const cap = captureRef.current;
      const curPhase = phaseRef.current;
      const curPrefs = prefsRef.current;
      const isDocked = dockedRef.current;

      const micLevel = liveClient
        ? !micMutedRef.current
          ? liveClient.getInputLevel()
          : 0
        : cap && !micMutedRef.current
          ? cap.getLevel()
          : 0;
      const outLevel = liveClient
        ? liveClient.getOutputLevel()
        : playerRef.current?.getOutputLevel() ?? 0;

      // 1. Hands-free VAD & optional Barge-in (Cascaded mode only; Native Live uses server VAD)
      if (!liveClient && cap && !micMutedRef.current && curPrefs.voiceInputMode === 'hands-free') {
        const event = vad.current.sample(curPhase, micLevel, outLevel, curPrefs, now);
        if (curPhase === 'user_speaking') setSilenceProgress(vad.current.progress);
        if (event === 'interrupt') interruptAssistantRef.current();
        if (event === 'interrupt' || event === 'begin') beginUserSpeechRef.current();
        if (event === 'commit') void commitUtteranceRef.current();
      }

      if (liveClient && curPhase === 'thinking' && !micMutedRef.current &&
          vad.current.sample(curPhase, micLevel, outLevel, curPrefs, now) === 'interrupt') {
        interruptAssistantRef.current();
      }

      // 2. Render Antigravity Voice Orb on HiDPI Canvas
      const targetLevel =
        curPhase === 'speaking'
          ? outLevel
          : curPhase === 'user_speaking' || curPhase === 'listening'
            ? micLevel
            : curPhase === 'thinking' || curPhase === 'transcribing'
              ? 0.28 + 0.12 * Math.sin(time * 3.5)
              : 0.04;
      smoothLevel += (targetLevel - smoothLevel) * 0.18;

      const canvas = orbCanvasRef.current;
      if (canvas) {
        const rect = canvas.getBoundingClientRect();
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const cw = Math.max(1, Math.round(rect.width * dpr));
        const ch = Math.max(1, Math.round(rect.height * dpr));
        if (canvas.width !== cw || canvas.height !== ch) {
          canvas.width = cw;
          canvas.height = ch;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, cw, ch);
          const isLight = document.documentElement.getAttribute('data-theme') === 'light';
          const cx = cw / 2;
          const cy = ch / 2;
          const minDim = Math.min(cw, ch);
          const baseR = minDim * (isDocked ? 0.34 : 0.24);

          // Theme-native palette (no loud neon slop - refined Antigravity monochrome + subtle state tint)
          const coreRgb =
            curPhase === 'error'
              ? isLight ? '220, 38, 38' : '242, 139, 130'
              : curPhase === 'speaking'
                ? isLight ? '24, 24, 27' : '236, 240, 248'
                : curPhase === 'user_speaking'
                  ? isLight ? '15, 23, 42' : '255, 255, 255'
                  : curPhase === 'muted'
                    ? isLight ? '113, 113, 122' : '113, 113, 122'
                    : isLight ? '39, 39, 42' : '228, 228, 231';

          const accentRgb =
            curPhase === 'user_speaking'
              ? isLight ? '37, 99, 235' : '147, 197, 253'
              : curPhase === 'speaking'
                ? isLight ? '79, 70, 229' : '196, 181, 253'
                : curPhase === 'thinking' || curPhase === 'transcribing'
                  ? isLight ? '82, 82, 91' : '161, 161, 170'
                  : coreRgb;

          // Ambient soft outer halo
          const haloR = baseR * (1.75 + smoothLevel * 0.72);
          const halo = ctx.createRadialGradient(cx, cy, baseR * 0.3, cx, cy, haloR);
          halo.addColorStop(0, `rgba(${accentRgb}, ${curPhase === 'muted' ? 0.06 : 0.16 + smoothLevel * 0.18})`);
          halo.addColorStop(0.65, `rgba(${accentRgb}, ${curPhase === 'muted' ? 0.02 : 0.05 + smoothLevel * 0.07})`);
          halo.addColorStop(1, `rgba(${accentRgb}, 0)`);
          ctx.fillStyle = halo;
          ctx.beginPath();
          ctx.arc(cx, cy, haloR, 0, Math.PI * 2);
          ctx.fill();

          // Concentric harmonic acoustic rings
          const ringCount = isDocked ? 2 : 3;
          for (let rIdx = 0; rIdx < ringCount; rIdx++) {
            const wavePhase = time * (curPhase === 'thinking' ? 2.4 : 1.7) + rIdx * 1.45;
            const ringBase = baseR * (1.18 + rIdx * 0.24 + smoothLevel * (0.28 + rIdx * 0.1));
            ctx.beginPath();
            const pts = 72;
            for (let i = 0; i <= pts; i++) {
              const theta = (i / pts) * Math.PI * 2;
              const wobble =
                curPhase === 'muted'
                  ? 0
                  : (Math.sin(theta * (3 + rIdx) + wavePhase) * 0.55 +
                      Math.cos(theta * (5 - rIdx) - wavePhase * 1.25) * 0.45) *
                    baseR *
                    (0.04 + smoothLevel * 0.18);
              const rad = ringBase + wobble;
              const x = cx + Math.cos(theta) * rad;
              const y = cy + Math.sin(theta) * rad;
              if (i === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            ctx.closePath();
            ctx.strokeStyle = `rgba(${accentRgb}, ${Math.max(0.06, (0.36 - rIdx * 0.1) * (curPhase === 'muted' ? 0.4 : 0.7 + smoothLevel * 0.6))})`;
            ctx.lineWidth = (1.4 - rIdx * 0.25) * dpr;
            ctx.stroke();
          }

          // Thinking / Transcribing orbital arc
          if (curPhase === 'thinking' || curPhase === 'transcribing' || curPhase === 'connecting') {
            const arcR = baseR * 1.32;
            const startA = time * (curPhase === 'transcribing' ? 4.2 : 2.6);
            ctx.beginPath();
            ctx.arc(cx, cy, arcR, startA, startA + Math.PI * 0.75);
            ctx.strokeStyle = `rgba(${coreRgb}, 0.78)`;
            ctx.lineWidth = 2.2 * dpr;
            ctx.lineCap = 'round';
            ctx.stroke();
          }

          // Organic breathing core orb
          const coreR = baseR * (0.94 + Math.sin(time * 2.1) * 0.03 + smoothLevel * 0.16);
          const coreGrad = ctx.createRadialGradient(
            cx - coreR * 0.25,
            cy - coreR * 0.25,
            coreR * 0.12,
            cx,
            cy,
            coreR,
          );
          if (isLight) {
            coreGrad.addColorStop(0, `rgba(${coreRgb}, 0.92)`);
            coreGrad.addColorStop(1, `rgba(${coreRgb}, 0.72)`);
          } else {
            coreGrad.addColorStop(0, `rgba(${coreRgb}, 0.98)`);
            coreGrad.addColorStop(0.75, `rgba(${accentRgb}, 0.76)`);
            coreGrad.addColorStop(1, `rgba(${coreRgb}, 0.48)`);
          }
          ctx.fillStyle = coreGrad;
          ctx.beginPath();
          ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
          ctx.fill();

          // Inner dynamic voice bars inside the orb (Antigravity signature motif)
          const bars = isDocked ? 5 : 7;
          const spectrum =
            curPhase === 'user_speaking' || curPhase === 'listening'
              ? cap?.getSpectrum(bars) ?? Array.from({ length: bars }, () => 0)
              : null;
          const barSpacing = (coreR * 1.15) / bars;
          const barW = Math.max(1.8 * dpr, barSpacing * 0.48);
          const startX = cx - ((bars - 1) * barSpacing) / 2;

          for (let i = 0; i < bars; i++) {
            const centerWeight = 1 - Math.abs(i - (bars - 1) / 2) / ((bars - 1) / 2 + 0.6);
            let hNorm = 0.18;
            if (curPhase === 'muted') {
              hNorm = 0.14;
            } else if (curPhase === 'speaking') {
              hNorm =
                0.22 +
                centerWeight *
                  smoothLevel *
                  (0.65 + 0.35 * Math.sin(time * 9.5 + i * 1.15));
            } else if (spectrum) {
              hNorm = 0.18 + centerWeight * Math.max(spectrum[i], smoothLevel * 0.65) * 0.85;
            } else {
              hNorm = 0.2 + centerWeight * (0.25 + 0.2 * Math.sin(time * 4.5 + i * 0.9));
            }
            const bh = Math.max(barW, hNorm * coreR * 1.05);
            const bx = startX + i * barSpacing - barW / 2;
            const by = cy - bh / 2;
            ctx.fillStyle = isLight ? 'rgba(255,255,255,0.92)' : 'rgba(19,19,20,0.88)';
            ctx.beginPath();
            ctx.roundRect(bx, by, barW, bh, barW / 2);
            ctx.fill();
          }
        }
      }

      raf = window.requestAnimationFrame(frame);
    };

    raf = window.requestAnimationFrame(frame);
    return () => window.cancelAnimationFrame(raf);
  }, [phaseRef, interruptAssistantRef, micMutedRef, commitUtteranceRef, beginUserSpeechRef, dockedRef, prefsRef]);

  // Toggle mute
  const toggleMicMute = useCallback(() => {
    setMicMuted((prev) => {
      const next = !prev;
      liveClientRef.current?.setMicMuted(next);
      captureRef.current?.setMuted(next);
      if (next && phaseRef.current === 'user_speaking') {
        browserSttRef.current?.abort();
        browserSttRef.current = null;
        captureRef.current?.discardUtterance();
        setLiveUserInterim('');
      }
      if (next && (phaseRef.current === 'listening' || phaseRef.current === 'user_speaking')) {
        setPhase('muted');
      } else if (!next && phaseRef.current === 'muted') {
        setPhase('listening');
      }
      return next;
    });
  }, [phaseRef]);

  const toggleSpeakerMute = useCallback(() => {
    setSpeakerMuted((prev) => {
      const next = !prev;
      liveClientRef.current?.setSpeakerMuted(next);
      playerRef.current?.setMuted(next);
      return next;
    });
  }, []);

  const handleEndVoiceMode = useCallback(() => {
    closedRef.current = true;
    liveClientRef.current?.close();
    liveClientRef.current = null;
    playerRef.current?.interrupt();
    browserSttRef.current?.abort();
    captureRef.current?.close();
    void playVoiceCue('stop');
    onClose();
  }, [onClose]);

  const idleNotice = useVoiceIdle(
    isStreaming || settingsOpen || (phase !== 'listening' && phase !== 'muted' && phase !== 'user_speaking' && phase !== 'transcribing')
      ? 'reset'
      : phase === 'user_speaking' || phase === 'transcribing' || (useNativeLive && liveUserInterim) ? 'hold' : 'idle',
    handleEndVoiceMode,
  );

  // Keyboard shortcuts: Esc = close settings or exit, M = mute mic, C = captions, Space = PTT / interrupt / send early
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const map = readShortcuts();
      if (matchesShortcut(e, map.muteVoiceMic)) {
        e.preventDefault();
        toggleMicMute();
        return;
      }
      if (matchesShortcut(e, map.muteVoiceSpeaker)) {
        e.preventDefault();
        toggleSpeakerMute();
        return;
      }

      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;

      if (e.key === 'Escape') {
        e.preventDefault();
        if (settingsOpen) setSettingsOpen(false);
        else handleEndVoiceMode();
        return;
      }
      if ((e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        toggleMicMute();
        return;
      }
      if ((e.key === 'c' || e.key === 'C') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setShowCaptions((v) => !v);
        return;
      }
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        if (phaseRef.current === 'speaking' || phaseRef.current === 'thinking') {
          interruptAssistant();
          if (prefsRef.current.voiceInputMode === 'push-to-talk') {
            setPttHolding(true);
            beginUserSpeech();
          }
        } else if (prefsRef.current.voiceInputMode === 'push-to-talk') {
          if (phaseRef.current === 'listening' && !micMutedRef.current) {
            setPttHolding(true);
            beginUserSpeech();
          }
        } else if (phaseRef.current === 'user_speaking') {
          void commitUtterance();
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && pttHoldingRef.current) {
        e.preventDefault();
        setPttHolding(false);
        if (phaseRef.current === 'user_speaking') {
          void commitUtterance();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [phaseRef, pttHoldingRef, micMutedRef, prefsRef, beginUserSpeech, commitUtterance, handleEndVoiceMode, interruptAssistant, settingsOpen, toggleMicMute, toggleSpeakerMute]);

  const statusText = useMemo(() => {
    switch (phase) {
      case 'connecting':
        return 'Starting voice mode…';
      case 'muted':
        return 'Microphone muted';
      case 'listening':
        return prefs.voiceInputMode === 'push-to-talk'
          ? 'Hold Space or press Talk to speak'
          : 'Listening…';
      case 'user_speaking':
        return prefs.voiceInputMode === 'push-to-talk'
          ? 'Listening… release to send'
          : silenceProgress > 0.15
            ? 'Finishing turn…'
            : 'Hearing you…';
      case 'transcribing':
        return 'Transcribing…';
      case 'thinking':
        return liveFocus?.trim() || activeToolLabel || 'Thinking…';
      case 'speaking':
        return 'Speaking… tap or press Space to interrupt';
      case 'error':
        return 'Microphone unavailable';
    }
  }, [activeToolLabel, liveFocus, phase, prefs.voiceInputMode, silenceProgress]);

  const assistantName = assistant?.name || 'VCORE AI';
  const assistantAvatar = assistant?.avatar || (assistant ? `/assets/avatars/${assistant.code}.jpg` : '');

  const micOptions = useMemo(
    () => [
      { value: '', label: 'System default' },
      ...inputs.map((d) => ({ value: d.deviceId, label: d.label })),
    ],
    [inputs],
  );
  const speakerOptions = useMemo(
    () => [
      { value: '', label: 'System default' },
      ...outputs.map((d) => ({ value: d.deviceId, label: d.label })),
    ],
    [outputs],
  );
  // Quick Settings Popover (shared by Stage & Docked views)
  const settingsPopover = settingsOpen && (
    <div
      ref={settingsPopRef}
      className="absolute right-0 bottom-full mb-2 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border p-3.5 shadow-2xl space-y-3 text-xs z-50 oc-surface-floating"
      style={{
        borderColor: 'var(--border-strong)',
        background: 'var(--bg-popover)',
        color: 'var(--text)',
      }}
    >
      <div className="flex items-center justify-between gap-2 pb-1 border-b" style={{ borderColor: 'var(--border)' }}>
        <span className="font-semibold text-[12px]">Voice Mode Settings</span>
        <button
          type="button"
          onClick={() => setSettingsOpen(false)}
          className="p-1 rounded-md hover:bg-[var(--bg-hover)]"
          style={{ color: 'var(--text-muted)' }}
          aria-label="Close voice settings"
        >
          <X size={13} />
        </button>
      </div>

      <div className="space-y-2.5 max-h-[60vh] overflow-y-auto pr-0.5">
        <div className="space-y-1">
          <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Voice engine</div>
          <Combobox
            size="sm"
            className="w-full"
            value={prefs.voiceModeEngine}
            options={[
              { value: 'auto', label: 'Auto (Native Live when supported)', sublabel: 'Gemini/OpenAI Live, else Cascaded' },
              { value: 'live', label: 'Native Live (~300-500ms)', sublabel: 'Gemini Live / OpenAI Realtime' },
              { value: 'cascaded', label: 'Cascaded (Full Tools)', sublabel: 'All models + workspace tools' },
            ]}
            onChange={(v) => {
              setLiveFallbackCascaded(false);
              setVoicePrefs({ voiceModeEngine: v as VoicePrefs['voiceModeEngine'] });
            }}
          />
        </div>

        {useNativeLive && (
          <div className="space-y-1">
            <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Native Live voice</div>
            <Combobox
              size="sm"
              className="w-full"
              value={liveVoice}
              options={openaiLive ? OPENAI_LIVE_VOICES : GEMINI_LIVE_VOICES}
              onChange={v => setVoicePrefs(openaiLive ? { openaiLiveVoice: v } : { liveVoice: v })}
            />
          </div>
        )}

        {!useNativeLive && (
          <div className="space-y-1">
            <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Input mode</div>
            <Combobox
              size="sm"
              className="w-full"
              value={prefs.voiceInputMode}
              options={[
                { value: 'hands-free', label: 'Hands-free (Auto-send)', sublabel: 'Detects pauses automatically' },
                { value: 'push-to-talk', label: 'Push-to-talk (Hold Space)', sublabel: 'Manual start & send' },
              ]}
              onChange={(v) => {
                if (v === 'hands-free') setPttHolding(false);
                setVoicePrefs({ voiceInputMode: v as VoicePrefs['voiceInputMode'] });
              }}
            />
          </div>
        )}

        {!useNativeLive && (
          <VoiceIOSettings prefs={prefs} capabilities={capabilities}>
            {(prefs.sttEngine === 'auto' || prefs.sttEngine === 'local_whisper') && (
              <WhisperModels status={localWhisperState} onChange={setLocalWhisperState} />
            )}
          </VoiceIOSettings>
        )}

        <div className="space-y-1">
          <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Microphone</div>
          <Combobox
            size="sm"
            className="w-full"
            value={audioPrefs.inputId}
            options={micOptions}
            onChange={(v) => setAudioPrefs({ inputId: v })}
          />
        </div>

        {outputs.length > 0 && (
          <div className="space-y-1">
            <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Speaker</div>
            <Combobox
              size="sm"
              className="w-full"
              value={audioPrefs.outputId}
              options={speakerOptions}
              onChange={(v) => setAudioPrefs({ outputId: v })}
            />
          </div>
        )}

        <VoiceIdleSetting minutes={prefs.idleMinutes} />
        <div className="pt-1.5 border-t space-y-2" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-[11.5px] font-medium">Interrupt when speaking</div>
              <div className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                Speak loudly while the assistant works or speaks
              </div>
            </div>
            <Switch
              checked={prefs.bargeIn}
              onCheckedChange={(v) => setVoicePrefs({ bargeIn: v })}
              ariaLabel="Interrupt when speaking"
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="text-[11.5px] font-medium">Sound cues</div>
            <Switch
              checked={prefs.soundCues}
              onCheckedChange={(v) => setVoicePrefs({ soundCues: v })}
              ariaLabel="Sound cues"
            />
          </div>
        </div>
      </div>
    </div>
  );

  // DOCKED MODE: sleek compact live bar above the composer so user can watch diffs/files while talking!
  if (docked) {
    return (
      <div className="absolute inset-x-3 bottom-3 z-40 flex justify-center pointer-events-none">
        <div
          className="pointer-events-auto relative w-full max-w-2xl rounded-2xl border px-3 py-2 flex items-center gap-3 oc-surface-floating"
          style={{
            borderColor: 'var(--border-strong)',
            background: 'var(--bg-popover)',
            color: 'var(--text)',
          }}
        >
          <button
            type="button"
            onClick={() => {
              if (phase === 'speaking' || phase === 'thinking') interruptAssistant();
              else setDocked(false);
            }}
            className="w-10 h-10 shrink-0 rounded-full flex items-center justify-center overflow-hidden"
            title={phase === 'speaking' || phase === 'thinking' ? 'Click to interrupt' : 'Expand Voice Mode'}
            aria-label={phase === 'speaking' || phase === 'thinking' ? 'Interrupt assistant' : 'Expand Voice Mode'}
          >
            <canvas ref={orbCanvasRef} className="w-10 h-10 block" />
          </button>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold truncate">{assistantName}</span>
              <span
                className="text-[10.5px] px-1.5 py-0.5 rounded-full border"
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
              >
                {idleNotice ?? statusText}
              </span>
            </div>
            {(liveUserInterim || errorMsg) && (
              <div
                className="text-[11px] truncate mt-0.5"
                style={{ color: errorMsg ? 'var(--error)' : 'var(--text-muted)' }}
              >
                {errorMsg || liveUserInterim}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0 relative">
            {prefs.voiceInputMode === 'push-to-talk' && (
              <button
                type="button"
                onPointerDown={() => {
                  if (phase === 'speaking' || phase === 'thinking') interruptAssistant();
                  setPttHolding(true);
                  beginUserSpeech();
                }}
                onPointerUp={() => {
                  setPttHolding(false);
                  if (phaseRef.current === 'user_speaking') void commitUtterance();
                }}
                onPointerLeave={() => {
                  if (pttHoldingRef.current) {
                    setPttHolding(false);
                    if (phaseRef.current === 'user_speaking') void commitUtterance();
                  }
                }}
                className="h-8 px-3 rounded-full text-xs font-medium border transition-colors"
                style={{
                  background: pttHolding ? 'var(--btn-primary-bg)' : 'var(--bg-subtle)',
                  color: pttHolding ? 'var(--btn-primary-fg)' : 'var(--text)',
                  borderColor: 'var(--border-strong)',
                }}
              >
                {pttHolding ? 'Release to send' : 'Hold to talk'}
              </button>
            )}

            {phase === 'user_speaking' && prefs.voiceInputMode === 'hands-free' && (
              <button
                type="button"
                onClick={() => void commitUtterance()}
                className="h-8 w-8 rounded-full flex items-center justify-center"
                style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                title="Send now (Space)"
                aria-label="Send now"
              >
                <ArrowUp size={14} />
              </button>
            )}

            {(phase === 'speaking' || phase === 'thinking') && (
              <button
                type="button"
                onClick={interruptAssistant}
                className="h-8 w-8 rounded-full border flex items-center justify-center hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                title="Interrupt (Space)"
                aria-label="Interrupt"
              >
                <Hand size={13} />
              </button>
            )}

            <button
              type="button"
              onClick={toggleMicMute}
              className="h-8 w-8 rounded-full border flex items-center justify-center transition-colors"
              style={{
                borderColor: micMuted ? 'rgba(239,68,68,0.45)' : 'var(--border)',
                background: micMuted ? 'rgba(239,68,68,0.12)' : 'var(--bg)',
                color: micMuted ? '#ef4444' : 'var(--text)',
              }}
              title={micMuted ? 'Unmute microphone (M)' : 'Mute microphone (M)'}
              aria-label={micMuted ? 'Unmute microphone' : 'Mute microphone'}
            >
              {micMuted ? <MicOff size={14} /> : <Mic size={14} />}
            </button>

            <button
              type="button"
              onClick={() => setSettingsOpen((v) => !v)}
              className="h-8 w-8 rounded-full border flex items-center justify-center hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
              title="Voice settings"
              aria-label="Voice settings"
            >
              <SlidersHorizontal size={13} />
            </button>

            <button
              type="button"
              onClick={() => setDocked(false)}
              className="h-8 w-8 rounded-full border flex items-center justify-center hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
              title="Expand Voice Mode"
              aria-label="Expand Voice Mode"
            >
              <Maximize2 size={13} />
            </button>

            <button
              type="button"
              onClick={handleEndVoiceMode}
              className="h-8 w-8 rounded-full flex items-center justify-center transition-colors"
              style={{ background: 'rgba(239, 68, 68, 0.16)', color: '#ef4444' }}
              title="End voice mode (Esc)"
              aria-label="End voice mode"
            >
              <X size={14} />
            </button>

            {settingsPopover}
          </div>
        </div>
      </div>
    );
  }

  // IMMERSIVE STAGE MODE (Antigravity full-pane voice experience)
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Voice Mode"
      className="absolute inset-0 z-50 flex flex-col justify-between p-4 sm:p-6 select-none"
      style={{
        background: 'color-mix(in srgb, var(--bg) 94%, transparent)',
        backdropFilter: 'blur(18px)',
        color: 'var(--text)',
      }}
    >
      {/* Top header */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {assistantAvatar ? (
            <img
              src={assistantAvatar}
              alt={assistantName}
              className="w-7 h-7 rounded-full object-cover border shrink-0"
              style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-elevated)' }}
            />
          ) : (
            <span
              className="w-7 h-7 rounded-full flex items-center justify-center border shrink-0"
              style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-elevated)' }}
            >
              <VoiceModeIcon size={14} />
            </span>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold truncate">{assistantName}</span>
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-medium"
                style={{
                  borderColor: 'var(--border)',
                  background: 'var(--bg-subtle)',
                  color: 'var(--text-muted)',
                }}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{
                    background:
                      phase === 'error'
                        ? 'var(--error)'
                        : micMuted
                          ? 'var(--text-dim)'
                          : '#22c55e',
                  }}
                />
                {useNativeLive ? 'Native Live' : 'Voice Mode'}
              </span>
            </div>
            {(liveReadyInfo || provider) && (
              <div className="text-[10.5px] truncate" style={{ color: 'var(--text-dim)' }}>
                {useNativeLive
                  ? `${liveReadyInfo?.providerName || provider?.name || 'Live AI'} · ${liveReadyInfo?.provider === 'openai' ? 'OpenAI Realtime' : 'Gemini Live'}`
                  : `${provider?.name || 'AI'} · ${(localWhisperState?.installed || capabilities?.localWhisper?.installed) && prefs.sttEngine !== 'backend' && prefs.sttEngine !== 'browser' ? 'Local Whisper' : prefs.voiceInputMode === 'hands-free' ? 'Hands-free' : 'Push-to-talk'}`}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowCaptions((v) => !v)}
            className="h-8 w-8 rounded-full border flex items-center justify-center hover:bg-[var(--bg-hover)] transition-colors"
            style={{
              borderColor: showCaptions ? 'var(--border-strong)' : 'var(--border)',
              background: showCaptions ? 'var(--bg-elevated)' : 'transparent',
              color: showCaptions ? 'var(--text)' : 'var(--text-muted)',
            }}
            title={showCaptions ? 'Hide captions (C)' : 'Show captions (C)'}
            aria-label={showCaptions ? 'Hide captions' : 'Show captions'}
          >
            {showCaptions ? <Captions size={14} /> : <CaptionsOff size={14} />}
          </button>

          <button
            type="button"
            onClick={() => setDocked(true)}
            className="h-8 w-8 rounded-full border flex items-center justify-center hover:bg-[var(--bg-hover)] transition-colors"
            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
            title="Minimize to chat dock (watch code & diffs while talking)"
            aria-label="Minimize voice mode"
          >
            <Minimize2 size={14} />
          </button>

          <button
            type="button"
            onClick={handleEndVoiceMode}
            className="h-8 w-8 rounded-full border flex items-center justify-center hover:bg-[var(--bg-hover)] transition-colors"
            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
            title="Close voice mode (Esc)"
            aria-label="Close voice mode"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {/* Center Orb + Live Status + Transcript */}
      {(() => {
        const hasTranscript = showCaptions && (turns.length > 0 || Boolean(liveUserInterim));
        return (
          <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 my-2 overflow-hidden">
            <div className="flex flex-col items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (phase === 'speaking' || phase === 'thinking') {
                    interruptAssistant();
                  } else if (phase === 'user_speaking') {
                    void commitUtterance();
                  } else if (phase === 'error') {
                    void startMicPipeline();
                  } else if (prefs.voiceInputMode === 'push-to-talk' && phase === 'listening') {
                    beginUserSpeech();
                  }
                }}
                className={`relative rounded-full flex items-center justify-center bg-transparent border-0 transition-all duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-hover)] ${
                  hasTranscript ? 'w-28 h-28 sm:w-32 sm:h-32' : 'w-52 h-52 sm:w-60 sm:h-60'
                }`}
                title={
                  phase === 'speaking' || phase === 'thinking'
                    ? 'Click to interrupt'
                    : phase === 'user_speaking'
                      ? 'Click to send now'
                      : phase === 'error'
                        ? 'Retry microphone'
                        : 'Voice visualizer'
                }
                aria-label={statusText}
              >
                <canvas ref={orbCanvasRef} className="w-full h-full block" />
              </button>

              <div className="text-center space-y-1 max-w-md px-4">
                <div className="text-[13px] font-medium tracking-tight" style={{ color: 'var(--text)' }}>
                  {idleNotice ?? statusText}
                </div>
                {errorMsg && (
                  <div className="text-xs leading-snug" style={{ color: 'var(--error)' }}>
                    {errorMsg}{' '}
                    {useNativeLive && (
                      <button
                        type="button"
                        onClick={() => {
                          setLiveFallbackCascaded(true);
                          setErrorMsg('');
                        }}
                        className="underline font-medium ml-1"
                        style={{ color: 'var(--text)' }}
                      >
                        Use Cascaded Mode
                      </button>
                    )}
                    {onOpenSettings && (
                      <button
                        type="button"
                        onClick={() => {
                          handleEndVoiceMode();
                          onOpenSettings();
                        }}
                        className="underline font-medium ml-1"
                        style={{ color: 'var(--text)' }}
                      >
                        Open Settings
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Live Chat Transcript (full Markdown + bespoke Voice Mode glass card) */}
            {hasTranscript && (
              <div
                className="w-full max-w-2xl flex-1 min-h-[140px] max-h-[54vh] rounded-2xl border overflow-hidden flex flex-col"
                style={{
                  borderColor: 'var(--border)',
                  background: 'color-mix(in srgb, var(--bg-subtle) 78%, transparent)',
                  backdropFilter: 'blur(12px)',
                  boxShadow: 'var(--oc-elevation-raised)',
                }}
              >
                <div
                  ref={captionsScrollRef}
                  className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4 select-text scroll-smooth"
                  style={{
                    maskImage: 'linear-gradient(to bottom, transparent 0%, black 14px, black calc(100% - 14px), transparent 100%)',
                    WebkitMaskImage: 'linear-gradient(to bottom, transparent 0%, black 14px, black calc(100% - 14px), transparent 100%)',
                  }}
                >
                  {turns.map((turn) =>
                    turn.role === 'user' ? (
                      <div key={turn.id} className="flex justify-end">
                        <div
                          className="max-w-[82%] rounded-2xl rounded-br-md border px-3.5 py-2 text-[13px] leading-relaxed whitespace-pre-wrap break-words"
                          style={{
                            background: 'var(--bg-user-msg)',
                            borderColor: 'var(--border-strong)',
                            color: 'var(--text)',
                          }}
                        >
                          {turn.text}
                        </div>
                      </div>
                    ) : (
                      <div key={turn.id} className="group flex items-start gap-2.5 min-w-0">
                        {assistantAvatar ? (
                          <img
                            src={assistantAvatar}
                            alt={assistantName}
                            className="w-6 h-6 rounded-full object-cover border shrink-0 mt-0.5"
                            style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-elevated)' }}
                          />
                        ) : (
                          <span
                            className="w-6 h-6 rounded-full flex items-center justify-center border shrink-0 mt-0.5"
                            style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-elevated)' }}
                          >
                            <VoiceModeIcon size={12} />
                          </span>
                        )}
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                                {assistantName}
                              </span>
                              {turn.streaming && (
                                <span
                                  className="inline-block w-1.5 h-1.5 rounded-full animate-pulse"
                                  style={{ background: 'var(--accent)' }}
                                />
                              )}
                            </div>
                            {!turn.streaming && turn.text.trim() && (
                              <button
                                type="button"
                                onClick={() => {
                                  void navigator.clipboard.writeText(turn.text).catch(() => {});
                                  setCopiedTurnId(turn.id);
                                  window.setTimeout(() => {
                                    setCopiedTurnId((cur) => (cur === turn.id ? null : cur));
                                  }, 1400);
                                }}
                                className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 p-1 rounded-md hover:bg-[var(--bg-hover)] transition-opacity"
                                style={{ color: copiedTurnId === turn.id ? 'var(--success)' : 'var(--text-dim)' }}
                                title={copiedTurnId === turn.id ? 'Copied!' : 'Copy reply'}
                                aria-label="Copy reply"
                              >
                                {copiedTurnId === turn.id ? <Check size={12} /> : <Copy size={12} />}
                              </button>
                            )}
                          </div>
                          <div className="min-w-0 break-words">
                            <Markdown content={turn.text} />
                          </div>
                        </div>
                      </div>
                    ),
                  )}
                  {liveUserInterim && (
                    <div className="flex justify-end">
                      <div
                        className="max-w-[82%] rounded-2xl rounded-br-md border px-3.5 py-2 text-[13px] leading-relaxed italic flex items-center gap-2"
                        style={{
                          background: 'color-mix(in srgb, var(--bg-user-msg) 65%, transparent)',
                          borderColor: 'var(--border-muted)',
                          color: 'var(--text-muted)',
                        }}
                      >
                        <span
                          className="w-1.5 h-1.5 rounded-full animate-pulse shrink-0"
                          style={{ background: '#3b82f6' }}
                        />
                        <span className="whitespace-pre-wrap break-words">{liveUserInterim}</span>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* Bottom Floating Control Dock */}
      <div className="flex flex-col items-center gap-2">
        <div
          className="relative flex items-center gap-2 px-3 py-2 rounded-full border oc-surface-raised"
          style={{
            borderColor: 'var(--border-strong)',
            background: 'var(--bg-elevated)',
          }}
        >
          {/* Mute / Unmute Mic */}
          <button
            type="button"
            onClick={toggleMicMute}
            className="h-10 w-10 rounded-full border flex items-center justify-center transition-colors"
            style={{
              borderColor: micMuted ? 'rgba(239,68,68,0.5)' : 'var(--border)',
              background: micMuted ? 'rgba(239,68,68,0.14)' : 'var(--bg)',
              color: micMuted ? '#ef4444' : 'var(--text)',
            }}
            title={micMuted ? 'Unmute microphone (M)' : 'Mute microphone (M)'}
            aria-label={micMuted ? 'Unmute microphone' : 'Mute microphone'}
          >
            {micMuted ? <MicOff size={17} /> : <Mic size={17} />}
          </button>

          {/* Primary Center Contextual Action */}
          {prefs.voiceInputMode === 'push-to-talk' && phase !== 'thinking' && phase !== 'speaking' ? (
            <button
              type="button"
              disabled={micMuted || phase === 'connecting' || phase === 'transcribing'}
              onPointerDown={() => {
                setPttHolding(true);
                beginUserSpeech();
              }}
              onPointerUp={() => {
                setPttHolding(false);
                if (phaseRef.current === 'user_speaking') void commitUtterance();
              }}
              onPointerLeave={() => {
                if (pttHoldingRef.current) {
                  setPttHolding(false);
                  if (phaseRef.current === 'user_speaking') void commitUtterance();
                }
              }}
              className="h-10 px-5 rounded-full text-xs font-medium inline-flex items-center gap-2 transition-colors disabled:opacity-45"
              style={{
                background: pttHolding ? '#ef4444' : 'var(--btn-primary-bg)',
                color: pttHolding ? '#ffffff' : 'var(--btn-primary-fg)',
              }}
            >
              <Mic size={14} />
              <span>{pttHolding ? 'Release to send' : 'Hold to talk'}</span>
            </button>
          ) : phase === 'user_speaking' ? (
            <button
              type="button"
              onClick={() => void commitUtterance()}
              className="h-10 px-4 rounded-full text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
              title="Send speech now (Space)"
            >
              <ArrowUp size={15} />
              <span>Send now</span>
            </button>
          ) : phase === 'speaking' || phase === 'thinking' ? (
            <button
              type="button"
              onClick={interruptAssistant}
              className="h-10 px-4 rounded-full text-xs font-medium inline-flex items-center gap-1.5 border hover:bg-[var(--bg-hover)] transition-colors"
              style={{ borderColor: 'var(--border-strong)', background: 'var(--bg)', color: 'var(--text)' }}
              title="Interrupt assistant (Space)"
            >
              <Hand size={14} />
              <span>Interrupt</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() =>
                setVoicePrefs({
                  voiceInputMode:
                    prefs.voiceInputMode === 'hands-free' ? 'push-to-talk' : 'hands-free',
                })
              }
              className="h-10 px-4 rounded-full text-xs font-medium border hover:bg-[var(--bg-hover)] transition-colors"
              style={{
                borderColor: 'var(--border)',
                background: 'var(--bg)',
                color: 'var(--text-muted)',
              }}
              title="Switch between Hands-free and Push-to-talk"
            >
              Hands-free
            </button>
          )}

          {/* Mute / Unmute Speaker */}
          <button
            type="button"
            onClick={toggleSpeakerMute}
            className="h-10 w-10 rounded-full border flex items-center justify-center transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              borderColor: 'var(--border)',
              background: speakerMuted ? 'var(--bg-active)' : 'var(--bg)',
              color: speakerMuted ? 'var(--text-dim)' : 'var(--text)',
            }}
            title={speakerMuted ? 'Unmute assistant voice' : 'Mute assistant voice'}
            aria-label={speakerMuted ? 'Unmute assistant voice' : 'Mute assistant voice'}
          >
            {speakerMuted ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </button>

          {/* Voice Settings */}
          <button
            type="button"
            onClick={() => setSettingsOpen((v) => !v)}
            className="h-10 w-10 rounded-full border flex items-center justify-center transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              borderColor: settingsOpen ? 'var(--border-strong)' : 'var(--border)',
              background: settingsOpen ? 'var(--bg-active)' : 'var(--bg)',
              color: 'var(--text-muted)',
            }}
            title="Voice settings"
            aria-label="Voice settings"
          >
            <SlidersHorizontal size={15} />
          </button>

          {/* End Voice Mode */}
          <button
            type="button"
            onClick={handleEndVoiceMode}
            className="h-10 px-4 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
            style={{
              background: '#ef4444',
              color: '#ffffff',
            }}
            title="End voice mode (Esc)"
            aria-label="End voice mode"
          >
            <X size={15} />
            <span>End</span>
          </button>

          {settingsPopover}
        </div>

        <div className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
          <span className="font-mono">M</span> mute ·{' '}
          <span className="font-mono">Space</span>{' '}
          {prefs.voiceInputMode === 'push-to-talk' ? 'hold to talk' : 'send / interrupt'} ·{' '}
          <span className="font-mono">C</span> captions ·{' '}
          <span className="font-mono">Esc</span> end
        </div>
      </div>
    </div>
  );
}
