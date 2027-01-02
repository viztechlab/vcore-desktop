import { useCommittedRef } from '../lib/use-committed-ref';
import { sortedCopy } from '../lib/array-order';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import {
  ArrowUp,
  ArrowUpRight,
  Check,
  GripVertical,
  Mic,
  MicOff,
  Minimize2,
  Play,
  Power,
  Radio,
  Settings,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { getApiBase, vcoreApi, type ProviderDto, type ThinkingProfileDto } from '../lib/api';
import { effortLabel, profileFor } from '../lib/thinking';
import { matchesShortcut, readShortcuts } from '../lib/shortcuts';
import {
  pilotApi,
  pilotWindows,
  pilotSystem,
  type PilotSettingsDto,
  type PilotStateDto,
  type PilotOverlayCommand,
  type PilotDisplayDto,
  type PilotReviewRequestDto,
} from '../lib/pilot-api';
import { useVoiceIdle } from '../components/VoiceIdle';
import { PilotTasks, usePilotTaskActivity } from './PilotTasks';
import { Switch } from '../components/ui/Switch';
import { ListChecks } from 'lucide-react';
import { QuickVoiceSettings } from './QuickVoiceSettings';
import { PilotLiveAudio } from './live-audio';
import { ContinuousVoice, chooseConversation, browserTranscriptFor, type VoicePhase } from './continuous-voice';
import { getVoicePrefs, importPilotInput, transcribeRecording, WavAudioCapture, type BrowserSpeechSession } from '../lib/voice-engine';

/**
 * VCORE Pilot Floating Command Bar (`pilot-bar` Tauri window, or in-app floating strip in browser).
 * Mirrors OpenSky's `bar.js`: compact always-on-top strip, voice waveform, fixed Stop position,
 * double-Esc hide, Carry on / Reply panel, and quick inline Settings toggle.
 */
export function PilotBar({
  embedded = false,
  onCloseEmbedded,
  onOpenFullSettings,
}: {
  embedded?: boolean;
  onCloseEmbedded?: () => void;
  onOpenFullSettings?: () => void;
}) {
  const [state, setState] = useState<PilotStateDto | null>(null);
  const [settings, setSettings] = useState<PilotSettingsDto | null>(null);
  useEffect(() => {
    const channel = new BroadcastChannel('vcore-pilot-access');
    channel.addEventListener('message', () => void pilotApi.getSettings().then(res => setSettings(res.settings)).catch(() => {}));
    return () => channel.close();
  }, []);
  const [input, setInput] = useState('');
  const [listening, setListening] = useState(false);
  const [level, setLevel] = useState(0);
  const [inlineSettingsOpen, setInlineSettingsOpen] = useState(false);
  const [taskPanel, setTaskPanel] = useState<{ review: number; draft: string } | null>(null);
  const systemEnabled = Boolean(settings?.enabled && settings.allowVcoreSystem && pilotWindows.isNativeAvailable());
  const [prevSystemEnabled, setPrevSystemEnabled] = useState(systemEnabled);
  if (prevSystemEnabled !== systemEnabled) {
    setPrevSystemEnabled(systemEnabled);
    if (!systemEnabled) setTaskPanel(null);
  }
  const [localError, setLocalError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const captureRef = useRef<WavAudioCapture | null>(null);
  const levelRafRef = useRef<number | null>(null);
  const lastEscRef = useRef(0);
  const [phase, setPhase] = useState<VoicePhase | null>(null);
  const [transcript, setTranscript] = useState('');
  const continuous = useRef<ContinuousVoice | null>(null);
  const browserStt = useRef<BrowserSpeechSession | undefined>(undefined);
  const liveAudio = useRef<PilotLiveAudio | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [nativeSpeaking, setNativeSpeaking] = useState(false);
  const [orbExpanded, setOrbExpanded] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [providers, setProviders] = useState<ProviderDto[]>([]);
  const [thinkingProfiles, setThinkingProfiles] = useState<ThinkingProfileDto[]>([]);

  useEffect(() => {
    if (!inlineSettingsOpen || providers.length > 0) return;
    void Promise.all([
      vcoreApi.listProviders().catch(() => [] as ProviderDto[]),
      vcoreApi.listThinkingProfiles().catch(() => [] as ThinkingProfileDto[]),
    ]).then(([provs, tps]) => {
      setProviders(provs);
      setThinkingProfiles(tps);
    });
  }, [inlineSettingsOpen, providers.length]);

  const selectedProviderId = settings?.providerId;
  const activeThinkingLevels = useMemo(() => {
    if (selectedProviderId === '__vcore_pilot_local_vision__') return [];
    const eligible = providers.filter(
      (p) => p.isActive && p.providerType !== 'orchestrator' && (p.isVision || Boolean(p.visionProxyBackendId)),
    );
    const active = selectedProviderId
      ? eligible.find((p) => p.id === selectedProviderId)
      : eligible[0];
    if (!active) return [];
    return profileFor(active, thinkingProfiles)?.levels ?? [];
  }, [providers, thinkingProfiles, selectedProviderId]);
  const speaking = phase === 'speaking' || nativeSpeaking;
  const [session, setSession] = useState<ContinuousVoice | PilotLiveAudio | null>(null);
  const stateRef = useCommittedRef(state);
  const working = Boolean(state && ['working', 'asking', 'recording'].includes(state.status));
  const interruptible = speaking || working || phase === 'thinking' || phase === 'transcribing';
  const interruptWork = useCallback(() => {
    const current = stateRef.current;
    if (!current) return;
    void pilotApi.interrupt(current.epoch, current.round)
      .then(next => setState(prev => prev && prev.epoch > next.epoch ? prev : next))
      .catch(err => setLocalError(err instanceof Error ? err.message : 'Could not interrupt Pilot.'));
  }, [stateRef]);
  useEffect(() => {
    if (liveAudio.current) liveAudio.current.working = working;
  }, [working, state?.round]);
  const closeLive = useCallback(() => {
    setMicMuted(false);
    setSpeakerMuted(false);
    setNativeSpeaking(false);
    setOrbExpanded(false);
    setCtxMenu(null);
    continuous.current?.close();
    continuous.current = null;
    setPhase(null);
    liveAudio.current?.close();
    liveAudio.current = null;
    setSession(null);
  }, []);
  const [showCount, setShowCount] = useState(1);
  const listened = useRef(0);
  const voiceTurn = useRef(0);
  const submittingRef = useRef(false);

  const voiceStatus = phase && ({
    connecting: 'Starting conversation…', listening: 'Listening…', user_speaking: 'Hearing you…',
    transcribing: 'Transcribing…', thinking: state?.status === 'working' || state?.status === 'asking' || state?.status === 'recording'
      ? state.statusText : 'Understanding request…', speaking: 'Speaking…',
  })[phase];

  const isBusy = Boolean(phase) ||
    state?.status === 'working' ||
    state?.status === 'recording' ||
    state?.status === 'asking' ||
    Boolean(state?.liveActive);

  const inConversation = Boolean(session || state?.liveActive);
  const taskActivity = usePilotTaskActivity(systemEnabled, state, text => continuous.current?.announce(text));
  const taskSignal = taskActivity.signal;
  const orbHasTaskPill = Boolean(systemEnabled && (taskActivity.activeCount > 0 || taskActivity.completed));
  const showCompactOrb =
    !embedded &&
    inConversation &&
    !orbExpanded && !taskPanel &&
    !inlineSettingsOpen;

  const orbPaused = state?.status === 'paused';
  const orbError = Boolean(localError) || state?.status === 'error';
  const orbNeedsCard = orbPaused || orbError;

  // Sync window size dynamically when running in dedicated Tauri `pilot-bar` window.
  useEffect(() => {
    if (embedded) return;
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    if (showCompactOrb) {
      if (orbNeedsCard) {
        void pilotWindows.resizeBar(312, ctxMenu ? 248 : 176);
      } else if (ctxMenu) {
        void pilotWindows.resizeBar(216, orbHasTaskPill ? 240 : 214);
      } else if (orbHasTaskPill) {
        void pilotWindows.resizeBar(228, 138);
      } else {
        void pilotWindows.resizeBar(138, 104);
      }
      return;
    }
    const hasReply = state?.status === 'reply' && state.statusText !== 'Review task' && Boolean(state.replyText);
    const hasPause = state?.status === 'paused';
    const hasErr = state?.status === 'error' || Boolean(localError);
    let height = 56;
    if (inlineSettingsOpen || taskPanel) height = 504;
    else if (hasReply) height = 250;
    else if (hasPause || hasErr) height = 112;
    else if (ctxMenu) height = Math.max(height, 184);
    const width = taskPanel ? 500 : input.length > 0 || hasReply || inlineSettingsOpen || hasPause ? 460 : 420;
    void pilotWindows.resizeBar(width, height + (transcript ? 32 : 0));
  }, [embedded, taskPanel, showCompactOrb, orbHasTaskPill, orbNeedsCard, ctxMenu, state?.status, state?.statusText, state?.replyText, inlineSettingsOpen, input.length, localError, transcript]);

  const closeLiveRef = useCommittedRef(closeLive);
  // Initial load + Socket.IO real-time sync.
  useEffect(() => {
    let alive = true;
    void Promise.all([
      pilotApi.getState().catch(() => null),
      pilotApi.getSettings().catch(() => null),
    ]).then(([st, cfg]) => {
      if (!alive) return;
      if (st) setState(st);
      if (cfg) {
        if (cfg.settings.allowVcoreSystem && !embedded && pilotWindows.isNativeAvailable()) {
          void pilotSystem({ op: 'check' }).then(check => {
            if (alive && check) setTaskPanel({ review: Date.now(), draft: '' });
          }).catch(() => {});
        }
        importPilotInput(cfg.settings.voiceMode, cfg.settings.voiceLanguage);
        setSettings(cfg.settings);
      }
    });

    const overlays = new BroadcastChannel('vcore-pilot-overlay');
    let ready = false;
    let waiting: PilotOverlayCommand[] = [];
    overlays.addEventListener('message', ({ data }) => {
      if (data !== 'ready') return;
      ready = true;
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel.postMessage takes 1 argument.
      waiting.forEach(cmd => overlays.postMessage(cmd));
      waiting = [];
    });
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel.postMessage takes 1 argument.
    overlays.postMessage('ping');
    const pairToken = localStorage.getItem('vcore.pairToken');
    const sock = io(`${getApiBase()}/cowork`, {
      transports: ['websocket', 'polling'],
      ...(pairToken ? { query: { token: pairToken } } : {}),
    });

    sock.on('pilot:state', (ev: { payload?: PilotStateDto }) => {
      if (!ev?.payload) return;
      const next = ev.payload;
      continuous.current?.observe(next);
      if (next.status === 'idle' && next.statusText === 'Stopped') {
        voiceTurn.current++;
        captureRef.current?.close();
        captureRef.current = null;
        browserStt.current?.abort();
        setListening(false);
        if (!liveAudio.current && !continuous.current) setPhase(null);
      }
      const epoch = liveAudio.current?.epoch;
      if (epoch !== undefined && next.epoch >= epoch && (!next.liveActive || next.epoch !== epoch)) closeLiveRef.current();
      setState(prev => prev && prev.epoch > next.epoch ? prev : next);
    });
    sock.on('pilot:bar', (ev: { payload?: { action: string; data: { epoch: number; pcm?: string; query?: string; id?: string } } }) => {
      const p = ev.payload;
      if (p?.action === 'task-autosent' && p.data?.id) {
        window.dispatchEvent(new CustomEvent('pilot-job-submitted', { detail: p.data.id }));
        setTaskPanel(null);
      }
      if (p?.action === 'task-cancel') {
        setTaskPanel(null);
      }
      if (p?.action === 'task-list' && pilotWindows.isNativeAvailable()) {
        setInlineSettingsOpen(false);
        setTaskPanel({ review: 0, draft: '' });
        if (!embedded) void pilotWindows.focusBar();
      }
      if (p?.action === 'task-review' && pilotWindows.isNativeAvailable()) {
        setInlineSettingsOpen(false);
        setTaskPanel({ review: Date.now(), draft: '' });
        if (!embedded) void pilotWindows.focusBar();
      }
      if (p?.action === 'task-open' && pilotWindows.isNativeAvailable()) {
        void pilotSystem({ op: 'open', thread: p.data?.query || '' }).catch((err) => {
          setLocalError(err instanceof Error ? err.message : String(err));
        });
      }
      if (p?.action === 'audio-end') liveAudio.current?.endTurn(p.data.epoch);
      if (p?.action === 'audio' && p.data.pcm) liveAudio.current?.play(p.data.epoch, p.data.pcm);
    });
    const stopOnDisconnect = () => {
      if (!liveAudio.current && !continuous.current) return;
      closeLiveRef.current();
      void pilotApi.stop().catch(() => {});
    };
    sock.on('disconnect', stopOnDisconnect);
    window.addEventListener('pagehide', stopOnDisconnect);
    sock.on('pilot:settings', (next: PilotSettingsDto) => {
      if (next) setSettings(next);
    });
    sock.on('pilot:overlay', (ev: { payload?: { display?: PilotDisplayDto; command?: PilotOverlayCommand } }) => {
      const disp = ev?.payload?.display;
      const cmd = ev?.payload?.command;
      if (!disp || !cmd) return;
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel.postMessage takes 1 argument.
      if (ready) overlays.postMessage(cmd);
      else waiting = cmd.kind === 'clear' ? [] : [...waiting.slice(-7), cmd];
      if (cmd.kind === 'clear') {
        void pilotWindows.hideOverlay();
      } else {
        void pilotWindows.ensureOverlay(disp);
      }
    });
    sock.on('pilot:review', (ev: { payload?: PilotReviewRequestDto | null }) => {
      if (ev?.payload) {
        void pilotWindows.openReview();
      } else {
        void pilotWindows.closeReview();
      }
    });

    const onShown = () => {
      setShowCount(v => v + 1);
      if (pilotWindows.isNativeAvailable()) void pilotSystem({ op: 'check' }).then(check => {
        if (check) { setInlineSettingsOpen(false); setTaskPanel({ review: Date.now(), draft: '' }); }
      }).catch(() => {});
      window.setTimeout(() => inputRef.current?.focus(), 40);
    };
    // Clicking back into an already visible bar does not run the shortcut's capture hook.
    let focusTimer: number | undefined;
    const rememberTarget = () => {
      window.clearTimeout(focusTimer);
      focusTimer = window.setTimeout(() => {
        if (!document.hidden && !document.hasFocus()) void pilotApi.captureFocus().catch(() => {});
      }, 150);
    };
    if (!embedded) window.addEventListener('blur', rememberTarget);
    window.addEventListener('vcore:pilot-bar-shown', onShown);

    window.setTimeout(() => inputRef.current?.focus(), 60);

    const turnRef = voiceTurn;
    return () => {
      alive = false;
      window.clearTimeout(focusTimer);
      window.removeEventListener('blur', rememberTarget);
      window.removeEventListener('vcore:pilot-bar-shown', onShown);
      stopOnDisconnect();
      window.removeEventListener('pagehide', stopOnDisconnect);
      overlays.close();
      captureRef.current?.close();
      captureRef.current = null;
      browserStt.current?.abort();
      turnRef.current++;
      sock.disconnect();
    };
  }, [embedded, closeLiveRef]);

  const stopListening = useCallback(() => {
    voiceTurn.current++;
    browserStt.current?.abort();
    browserStt.current = undefined;
    setTranscript('');
    setPhase(null);
    if (levelRafRef.current !== null) {
      window.cancelAnimationFrame(levelRafRef.current);
      levelRafRef.current = null;
    }
    captureRef.current?.close();
    captureRef.current = null;
    setListening(false);
    setLevel(0);
  }, []);

  const hideBar = useCallback(() => {
    stopListening();
    if (liveAudio.current || continuous.current) { closeLive(); void pilotApi.stop().catch(() => {}); }
    if (embedded) onCloseEmbedded?.();
    else void pilotWindows.hideBar();
  }, [embedded, onCloseEmbedded, stopListening, closeLive]);

  const interrupt = useCallback(() => {
    if (continuous.current) continuous.current.interrupt();
    else if (liveAudio.current) liveAudio.current.interrupt();
    else if (phase === 'transcribing') stopListening();
    else interruptWork();
  }, [phase, interruptWork, stopListening]);

  const handleStop = useCallback(async () => {
    closeLive();
    stopListening();
    setLocalError(null);
    await pilotApi.stop().then(setState).catch(() => {});
    await pilotWindows.closeReview();
    await pilotWindows.hideOverlay();
  }, [stopListening, closeLive]);

  const idleNotice = useVoiceIdle(
    !(session instanceof ContinuousVoice) || inlineSettingsOpen || working ? 'reset'
      : phase === 'listening' ? 'idle'
      : phase === 'user_speaking' || phase === 'transcribing' ? 'hold' : 'reset',
    handleStop,
  );

  // Busy status replaces the input. Restore typing only inside an already focused bar.
  useEffect(() => {
    if (!isBusy && !listening && !inlineSettingsOpen && document.hasFocus() && document.activeElement === document.body) {
      inputRef.current?.focus();
    }
  }, [isBusy, listening, inlineSettingsOpen]);

  const submitCommand = useCallback(
    async (text: string, fromVoice = false) => {
      const cleaned = text.trim();
      if (!cleaned || submittingRef.current) return;
      submittingRef.current = true;
      setLocalError(null);
      setInlineSettingsOpen(false);
      if (fromVoice && (settings?.voiceConfirmations ?? true)) {
        window.dispatchEvent(new CustomEvent('pilot-voice-transcript', { detail: cleaned }));
      }
      if (!fromVoice) { setInput(''); setTranscript(''); }
      try {
        const next = await pilotApi.run(cleaned, { fromVoice });
        setState(prev => prev && prev.epoch > next.epoch ? prev : next);
      } catch (e) {
        // BAR-6: keep the request text on error so the user doesn't have to retype it.
        if (!fromVoice) setInput(cleaned);
        setLocalError(e instanceof Error ? e.message : 'Pilot request failed.');
      } finally {
        submittingRef.current = false;
      }
    },
    [settings?.voiceConfirmations],
  );

  const toggleVoice = useCallback(async () => {
    setLocalError(null);
    const turn = ++voiceTurn.current;
    if (listening) {
      // Stop and transcribe immediately
      if (levelRafRef.current !== null) {
        window.cancelAnimationFrame(levelRafRef.current);
        levelRafRef.current = null;
      }
      const engine = captureRef.current;
      captureRef.current = null;
      setListening(false);
      setLevel(0);
      if (!engine || !settings) return;
      const browserText = browserStt.current?.stop();
      browserStt.current = undefined;
      setPhase('transcribing');
      try {
        const clip = await engine.stopAndEncode();
        if (turn !== voiceTurn.current) return;
        if (!clip || clip.durationMs < 200) throw new Error("Didn't catch that. Try again.");
        const { text: recordedText } = await transcribeRecording({ wavBase64: clip.base64, browserTranscript: browserText });
        if (turn !== voiceTurn.current) return;
        if (recordedText.trim()) {
          setTranscript(recordedText.trim());
          setPhase('thinking');
          await submitCommand(recordedText.trim(), true);
        } else {
          setLocalError("Didn't catch that. Try again.");
        }
      } catch (e) {
        if (voiceTurn.current === turn) setLocalError(e instanceof Error ? e.message : 'Voice transcription failed.');
      } finally {
        if (voiceTurn.current === turn) setPhase(null);
      }
      return;
    }

    // Start microphone capture
    try {
      setTranscript('');
      const engine = new WavAudioCapture();
      captureRef.current = engine;
      setListening(true);
      await engine.start({ immediateCapture: true });
      if (turn !== voiceTurn.current) { engine.close(); return; }
      browserStt.current = browserTranscriptFor();
      const tick = () => {
        if (captureRef.current !== engine) return;
        setLevel(engine.getLevel());
        levelRafRef.current = window.requestAnimationFrame(tick);
      };
      levelRafRef.current = window.requestAnimationFrame(tick);
    } catch (e) {
      if (levelRafRef.current !== null) {
        window.cancelAnimationFrame(levelRafRef.current);
        levelRafRef.current = null;
      }
      captureRef.current = null;
      setListening(false);
      setLocalError(e instanceof Error ? e.message : 'Could not access microphone.');
    }
  }, [listening, settings, submitCommand]);

  const stateLiveActive = state?.liveActive;
  const statePinnedWindowTitle = state?.pinnedWindowTitle;
  const toggleLive = useCallback(async () => {
    setLocalError(null);
    if (stateLiveActive) {
      await handleStop();
      return;
    }
    if (liveAudio.current || continuous.current || !settings) return;
    stopListening();
    const turn = voiceTurn.current;
    setPhase('connecting');
    setInlineSettingsOpen(false);
    try {
      const [caps, availableProviders] = await Promise.all([
        vcoreApi.getVoiceCapabilities(),
        settings.providerId || settings.liveProviderId || settings.conversationEngine === 'continuous' ||
          settings.oneWindowOnly || statePinnedWindowTitle ? Promise.resolve([]) : vcoreApi.listProviders(),
      ]);
      if (turn !== voiceTurn.current) return;
      const candidates = availableProviders.filter(p => p.isActive && p.providerType !== 'orchestrator' && (p.isVision || p.visionProxyBackendId));
      const selected = settings.providerId || (candidates.find(p => p.isDefault) ?? sortedCopy(candidates, (a, b) => a.name.localeCompare(b.name))[0])?.id;
      const native = chooseConversation(settings, Boolean(statePinnedWindowTitle), selected, caps.liveBackends);
      if (!native) {
        const voiceSession = new ContinuousVoice(caps, {
          phase: setPhase,
          transcript: text => {
            setTranscript(text);
            setLocalError(null);
            if (settings.voiceConfirmations ?? true) {
              window.dispatchEvent(new CustomEvent('pilot-voice-transcript', { detail: text }));
            }
          },
          state: next => setState(prev => prev && prev.epoch > next.epoch ? prev : next), error: setLocalError, end: closeLive,
        });
        continuous.current = voiceSession;
        setSession(voiceSession);
        await voiceSession.start();
        return;
      }
      if (!settings.liveConversation) {
        const res = await pilotApi.saveSettings({ ...settings, liveConversation: true });
        setSettings(res.settings);
      }
      if (turn !== voiceTurn.current) { setPhase(null); return; }
      const audio = new PilotLiveAudio(setNativeSpeaking, interruptWork);
      liveAudio.current = audio;
      setSession(audio);
      await audio.prepare();
      if (liveAudio.current !== audio) return;
      const prefs = getVoicePrefs();
      const openai = caps.liveBackends.find(b => b.id === native)?.providerType === 'openai';
      const next = await pilotApi.startLive(native, openai ? prefs.openaiLiveVoice : prefs.liveVoice);
      if (liveAudio.current !== audio) { await pilotApi.stop(); return; }
      audio.start(next, () => void handleStop());
      setState(next);
      setPhase(null);
    } catch (e) {
      closeLive();
      setLocalError(e instanceof Error ? e.message : 'Could not start conversation.');
    }
  }, [stateLiveActive, statePinnedWindowTitle, settings, handleStop, closeLive, stopListening, interruptWork]);

  useEffect(() => {
    if (!settings || !state || listened.current === showCount) return;
    listened.current = showCount;
    if (settings.enabled && settings.listenOnOpen && !isBusy && !stateLiveActive &&
        !liveAudio.current && !continuous.current && settings.voiceMode !== 'off') {
      const t = window.setTimeout(() => { void toggleLive(); }, 0);
      return () => window.clearTimeout(t);
    }
  }, [settings, state, showCount, isBusy, stateLiveActive, toggleLive]);

  // Auto-focus the floating Pilot bar when pausing OR when a running task finishes
  // so the user can immediately press Enter (Carry on), Esc (Stop), or type the next
  // command without moving the mouse back to the bar.
  const prevStatusRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const cur = state?.status;
    const prev = prevStatusRef.current;
    const wasWorking = prev === 'working' || prev === 'asking' || prev === 'recording';
    const shouldFocus =
      (cur === 'paused' && prev !== 'paused') ||
      (wasWorking && (cur === 'done' || cur === 'reply' || cur === 'error' || cur === 'idle'));
    if (shouldFocus && !embedded && state?.statusText !== 'VCORE tasks' && state?.statusText !== 'Review task') {
      void pilotWindows.focusBar();
      window.setTimeout(() => inputRef.current?.focus(), 60);
    }
    prevStatusRef.current = cur;
  }, [state?.status, state?.statusText, embedded]);

  // Global keyboard shortcuts inside the bar (same voice shortcuts as Chat Voice Mode:
  // muteVoiceMic / M, muteVoiceSpeaker, Space interrupt, Enter carry-on, Esc stop).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const inBar = !embedded || barRef.current?.contains(e.target as Node);
      const typingInField =
        e.target instanceof HTMLElement && Boolean(e.target.closest('input,textarea,[contenteditable=true]'));
      const activeSession = continuous.current || liveAudio.current;
      const map = readShortcuts();

      if (inBar) {
        // Toggle Conversation Mode (`Alt+V` / custom Start Voice Mode shortcut)
        if (matchesShortcut(e, map.voiceMode)) {
          e.preventDefault();
          void toggleLive();
          return;
        }
        // Toggle single-turn Speak Command (`Alt+M` / custom Toggle Voice Recording shortcut)
        if (matchesShortcut(e, map.recordAudio)) {
          e.preventDefault();
          if (activeSession) {
            setMicMuted((prev) => {
              const next = !prev;
              activeSession.setMicMuted(next);
              return next;
            });
          } else {
            void toggleVoice();
          }
          return;
        }
      }

      if (activeSession && inBar) {
        if (matchesShortcut(e, map.muteVoiceMic)) {
          e.preventDefault();
          setMicMuted((prev) => {
            const next = !prev;
            activeSession.setMicMuted(next);
            return next;
          });
          return;
        }
        if (matchesShortcut(e, map.muteVoiceSpeaker)) {
          e.preventDefault();
          setSpeakerMuted((prev) => {
            const next = !prev;
            activeSession.setSpeakerMuted(next);
            return next;
          });
          return;
        }
        if (!typingInField && (e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          setMicMuted((prev) => {
            const next = !prev;
            activeSession.setMicMuted(next);
            return next;
          });
          return;
        }
      }

      if (e.code === 'Space' && interruptible && !inlineSettingsOpen && inBar && !typingInField) {
        e.preventDefault();
        if (!e.repeat) interrupt();
        return;
      }
      if (
        e.key === 'Enter' &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        state?.status === 'paused' &&
        state.canCarryOn &&
        !input.trim() &&
        !inlineSettingsOpen && !taskPanel &&
        inBar
      ) {
        e.preventDefault();
        void pilotApi.carryOn().then(setState).catch((err) => setLocalError(err instanceof Error ? err.message : String(err)));
        return;
      }
      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        e.preventDefault();
        const now = Date.now();
        if (ctxMenu) {
          setCtxMenu(null);
        } else if (taskPanel) {
          setTaskPanel(null);
        } else if (inlineSettingsOpen) {
          setInlineSettingsOpen(false);
        } else if (state?.status === 'paused' && activeSession) {
          // Dismiss paused task without ending Conversation Mode.
          void pilotApi.stop().then(setState).catch(() => {});
        } else if (activeSession && !embedded) {
          // While in Conversation Mode, Esc minimizes to the Windows taskbar (keeps Conversation alive).
          void pilotWindows.minimizeBar();
        } else if (listening) {
          stopListening();
        } else if (isBusy || state?.status === 'paused' || Boolean(activeSession)) {
          void handleStop();
          lastEscRef.current = now;
        } else if (now - lastEscRef.current < 1000 || !state?.replyText) {
          hideBar();
        } else {
          lastEscRef.current = now;
          setState((prev) => (prev ? { ...prev, status: 'idle', replyText: null } : prev));
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [ctxMenu, taskPanel, isBusy, listening, inlineSettingsOpen, input, state?.status, state?.canCarryOn, state?.replyText, handleStop, hideBar, interruptible, interrupt, embedded, stopListening, toggleLive, toggleVoice]);

  // Listen for OS-level global Win32 `Alt+Shift+*` hotkeys dispatched by Tauri (works without focus!).
  useEffect(() => {
    const onGlobalHotkey = (ev: Event) => {
      const action = (ev as CustomEvent<string>).detail;
      const activeSession = continuous.current || liveAudio.current;
      if (action === 'toggle-conversation') {
        void toggleLive();
      } else if (action === 'toggle-mic') {
        if (activeSession) {
          setMicMuted((prev) => {
            const next = !prev;
            activeSession.setMicMuted(next);
            return next;
          });
        } else {
          void toggleVoice();
        }
      } else if (action === 'toggle-speaker') {
        if (activeSession) {
          setSpeakerMuted((prev) => {
            const next = !prev;
            activeSession.setSpeakerMuted(next);
            return next;
          });
        }
      } else if (action === 'stop') {
        if (interruptible) interrupt();
        else void handleStop();
      } else if (action === 'carry-on') {
        if (state?.status === 'paused' && state.canCarryOn) {
          void pilotApi.carryOn().then(setState).catch((err) => setLocalError(err instanceof Error ? err.message : String(err)));
        }
      } else if (action === 'open-settings') {
        setCtxMenu(null);
        setOrbExpanded(true);
        setInlineSettingsOpen(true);
      }
    };
    window.addEventListener('vcore:pilot-hotkey', onGlobalHotkey);
    return () => window.removeEventListener('vcore:pilot-hotkey', onGlobalHotkey);
  }, [toggleLive, toggleVoice, interruptible, interrupt, handleStop, state?.status, state?.canCarryOn]);

  // Close right-click context menu on outside click, window blur (clicking outside floating window), or Escape
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('pointerdown', close);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  const barRef = useRef<HTMLDivElement>(null);
  const insidePress = useRef<Event | null>(null);
  useEffect(() => {
    if (!inlineSettingsOpen) return;
    // React capture also covers the Combobox menu rendered through a portal.
    const outside = (event: MouseEvent) => {
      if (event !== insidePress.current) setInlineSettingsOpen(false);
    };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [inlineSettingsOpen]);

  const quickUpdateSetting = async (patch: Partial<PilotSettingsDto>) => {
    if (!settings) return;
    const next = { ...settings, ...patch };
    setSettings(next);
    try {
      const res = patch.allowVcoreSystem !== undefined
          ? await pilotApi.saveAccess(next) : await pilotApi.saveSettings(next);
      setSettings(res.settings);
    } catch (e) {
      setSettings(settings);
      setLocalError(e instanceof Error ? e.message : 'Could not save Pilot settings.');
    }
  };

  const isRecording = state?.status === 'recording';

  const openContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!embedded) void pilotWindows.focusBar();
    setCtxMenu({ x: e.clientX, y: e.clientY });
  };

  const contextMenuOverlay = ctxMenu ? (
    <div
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      className="fixed z-[250] min-w-[176px] rounded-xl border p-1 shadow-2xl text-xs pilot-spring-in"
      style={{
        left: Math.min(ctxMenu.x, Math.max(8, window.innerWidth - 196)),
        top: Math.min(ctxMenu.y, Math.max(8, window.innerHeight - 164)),
        background: 'var(--bg-popover)',
        borderColor: 'var(--border-strong)',
        color: 'var(--text)',
      }}
    >
      <button
        type="button"
        onClick={() => {
          setCtxMenu(null);
          setOrbExpanded(true);
          setInlineSettingsOpen(true);
        }}
        className="w-full px-2.5 py-1.5 rounded-lg flex items-center gap-2 text-left hover:bg-[var(--bg-hover)]"
      >
        <Settings size={13} style={{ color: 'var(--text-muted)' }} />
        <span>Settings</span>
      </button>
      {!embedded && (
        <button
          type="button"
          onClick={() => {
            setCtxMenu(null);
            void pilotWindows.minimizeBar();
          }}
          className="w-full px-2.5 py-1.5 rounded-lg flex items-center gap-2 text-left hover:bg-[var(--bg-hover)]"
        >
          <Minimize2 size={13} style={{ color: 'var(--text-muted)' }} />
          <span>Minimize to taskbar</span>
        </button>
      )}
      {inConversation && (
        <button
          type="button"
          onClick={() => {
            setCtxMenu(null);
            void handleStop();
          }}
          className="w-full px-2.5 py-1.5 rounded-lg flex items-center gap-2 text-left hover:bg-[var(--bg-hover)]"
        >
          <Square size={12} style={{ color: '#f87171' }} />
          <span>End Conversation Mode</span>
        </button>
      )}
      <div className="my-1 border-t" style={{ borderColor: 'var(--border)' }} />
      <button
        type="button"
        onClick={() => {
          setCtxMenu(null);
          hideBar();
        }}
        className="w-full px-2.5 py-1.5 rounded-lg flex items-center gap-2 text-left hover:bg-[var(--bg-hover)]"
        style={{ color: '#f87171' }}
      >
        <Power size={13} />
        <span>Quit VCORE Pilot</span>
      </button>
    </div>
  ) : null;

  const compactStatusLabel = speaking
    ? 'Speaking'
    : micMuted && (phase === 'listening' || state?.liveActive)
      ? 'Muted'
      : phase === 'thinking' || state?.status === 'working'
        ? 'Working'
        : phase === 'transcribing'
          ? 'Thinking'
          : phase === 'user_speaking'
            ? 'Hearing…'
            : 'Listening';

  const orbDragRef = useRef<{ startX: number; startY: number; dragged: boolean } | null>(null);

  if (showCompactOrb) {
    return (
      <div
        onContextMenu={openContextMenu}
        onMouseDown={(e) => {
          if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
          void pilotWindows.startDragging();
        }}
        className="w-screen h-screen bg-transparent flex flex-col items-center justify-center gap-1.5 select-none pilot-spring-in"
      >
        {/* Smaller SkyDive-style Floating Orb - drag to move anywhere, click to spring-expand, hover × to minimize to taskbar */}
        <div className="group relative">
          <button
            type="button"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              const drag = { startX: e.screenX, startY: e.screenY, dragged: false };
              orbDragRef.current = drag;
              const onMove = (mv: PointerEvent) => {
                if (drag.dragged) return;
                if ((mv.buttons & 1) === 0) {
                  cleanup();
                  return;
                }
                if (Math.hypot(mv.screenX - drag.startX, mv.screenY - drag.startY) > 3) {
                  drag.dragged = true;
                  cleanup();
                  void pilotWindows.startDragging();
                }
              };
              const onUp = () => {
                cleanup();
                window.setTimeout(() => {
                  if (orbDragRef.current === drag) orbDragRef.current = null;
                }, 0);
              };
              const cleanup = () => {
                window.removeEventListener('pointermove', onMove);
                window.removeEventListener('pointerup', onUp);
                window.removeEventListener('pointercancel', onUp);
              };
              window.addEventListener('pointermove', onMove);
              window.addEventListener('pointerup', onUp);
              window.addEventListener('pointercancel', onUp);
            }}
            onClick={() => {
              if (orbDragRef.current?.dragged) return;
              setOrbExpanded(true);
            }}
            title="Click to expand · Drag to move · Right-click for menu"
            className="relative w-[44px] h-[44px] rounded-full flex items-center justify-center cursor-grab active:cursor-grabbing transition-transform active:scale-95 pilot-orb-breath border-0"
            style={{
              background: orbError
                ? 'radial-gradient(circle at 35% 30%, #fecaca 0%, #f87171 55%, #dc2626 100%)'
                : orbPaused
                  ? 'radial-gradient(circle at 35% 30%, #fef3c7 0%, #fbbf24 55%, #d97706 100%)'
                  : micMuted
                    ? 'radial-gradient(circle at 35% 30%, #a1a1aa 0%, #52525b 75%, #27272a 100%)'
                    : speaking
                      ? 'radial-gradient(circle at 35% 30%, #e0e7ff 0%, #818cf8 55%, #4f46e5 100%)'
                      : 'radial-gradient(circle at 35% 30%, #e0f2fe 0%, #7dd3fc 52%, #3b82f6 100%)',
            }}
          >
            <svg viewBox="0 0 100 100" fill="#18181b" className="w-4 h-4 drop-shadow-sm" aria-hidden="true">
              <polygon points="0,12 21,12 33,48 23,76" />
              <polygon points="52,12 73,12 48,88 27,88" />
              <polygon points="78,12 99,12 92,32 71,32" />
              <polygon points="59,68 87,68 80,88 52,88" />
            </svg>
          </button>

          {/* Task running / completed status badge at bottom-right of the Orb */}
          {systemEnabled && taskActivity.activeCount > 0 ? (
            <span
              className="pointer-events-none absolute -bottom-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full text-[9.5px] font-bold flex items-center justify-center border shadow-md animate-pulse"
              style={{ background: '#10b981', borderColor: '#18181b', color: '#052e16' }}
              title={`${taskActivity.activeCount} VCORE task${taskActivity.activeCount > 1 ? 's' : ''} running`}
            >
              {taskActivity.activeCount}
            </span>
          ) : systemEnabled && taskActivity.completed ? (
            <span
              className="pointer-events-none absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full flex items-center justify-center border shadow-md"
              style={{
                background: taskActivity.completed.status === 'completed' ? '#10b981' : '#f59e0b',
                borderColor: '#18181b',
                color: '#052e16',
              }}
              title={`VCORE task ${taskActivity.completed.status}`}
            >
              <Check size={9} strokeWidth={3} />
            </span>
          ) : null}

          {/* SkyDive-style hover × badge at top-right: minimizes to Windows taskbar (keeps Conversation Mode alive) */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void pilotWindows.minimizeBar();
            }}
            title="Minimize to taskbar (keeps Conversation Mode active)"
            aria-label="Minimize to taskbar"
            className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity absolute -top-1 -right-1 w-4 h-4 rounded-full flex items-center justify-center border shadow-md cursor-pointer"
            style={{
              background: 'rgba(24, 24, 28, 0.92)',
              borderColor: 'rgba(255, 255, 255, 0.22)',
              color: '#f4f4f5',
            }}
          >
            <X size={9} strokeWidth={2.5} />
          </button>
        </div>

        {/* Compact Status Pill OR sleek Pause/Error Card right beneath the Orb */}
        {orbNeedsCard ? (
          <div
            onMouseDown={(e) => {
              if ((e.target as HTMLElement).closest('button')) return;
              void pilotWindows.startDragging();
            }}
            className="w-[292px] rounded-2xl border shadow-2xl px-3 py-2.5 flex flex-col gap-2 cursor-grab active:cursor-grabbing pilot-spring-in"
            style={{
              background: 'rgba(20, 20, 24, 0.94)',
              borderColor: orbError ? 'rgba(248, 113, 113, 0.45)' : 'rgba(251, 191, 36, 0.45)',
              backdropFilter: 'blur(14px)',
              color: '#f4f4f5',
            }}
          >
            <div className="flex items-start gap-2">
              <span
                className="w-2 h-2 rounded-full mt-1 shrink-0"
                style={{ background: orbError ? '#f87171' : '#fbbf24' }}
              />
              <span className="text-[11.5px] leading-snug whitespace-pre-wrap break-words max-h-[110px] overflow-y-auto select-text flex-1" style={{ color: '#e4e4e7' }}>
                {localError || state?.statusText || 'Paused'}
              </span>
            </div>
            <div className="flex items-center justify-end gap-1.5">
              {orbPaused && state?.canCarryOn && (
                <button
                  type="button"
                  onClick={() =>
                    void pilotApi
                      .carryOn()
                      .then(setState)
                      .catch((e) => setLocalError(e instanceof Error ? e.message : String(e)))
                  }
                  className="h-7 px-3 rounded-lg text-[11.5px] font-medium flex items-center gap-1.5 cursor-pointer border-0 hover:brightness-110 transition"
                  style={{ background: '#fbbf24', color: '#18181b' }}
                  title="Continue running (Enter or Alt+Shift+C)"
                >
                  <Play size={10} fill="currentColor" />
                  <span>Carry on</span>
                  <kbd className="text-[9.5px] opacity-75 font-mono">↵</kbd>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setLocalError(null);
                  void pilotApi.stop().then(setState).catch(() => {});
                }}
                className="h-7 px-2.5 rounded-lg text-[11.5px] font-medium flex items-center gap-1 cursor-pointer border hover:bg-white/10 transition"
                style={{
                  background: 'rgba(255,255,255,0.06)',
                  borderColor: 'rgba(255,255,255,0.14)',
                  color: '#e4e4e7',
                }}
                title={orbPaused ? 'Cancel task (Esc)' : 'Dismiss'}
              >
                <span>{orbPaused ? 'Cancel' : 'Dismiss'}</span>
                {orbPaused && <kbd className="text-[9.5px] opacity-60 font-mono">Esc</kbd>}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-1">
            <div
              onMouseDown={(e) => {
                if ((e.target as HTMLElement).closest('button')) return;
                void pilotWindows.startDragging();
              }}
              className="h-6 pl-2.5 pr-1 rounded-full border shadow-xl flex items-center gap-1.5 cursor-grab active:cursor-grabbing"
              style={{
                background: 'rgba(24, 24, 28, 0.88)',
                borderColor: 'rgba(255, 255, 255, 0.14)',
                backdropFilter: 'blur(12px)',
                color: '#f4f4f5',
              }}
            >
              <span className="text-[11px] font-medium tracking-tight">{compactStatusLabel}</span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (interruptible) interrupt();
                  else void handleStop();
                }}
                className="w-4 h-4 rounded-full flex items-center justify-center hover:scale-105 transition-transform cursor-pointer border-0"
                style={{ background: '#f4f4f5', color: '#18181b' }}
                title={interruptible ? 'Interrupt (Space)' : 'End Conversation Mode (Alt+Shift+X)'}
                aria-label={interruptible ? 'Interrupt' : 'Stop'}
              >
                <Square size={7} fill="currentColor" />
              </button>
            </div>

            {/* Compact VCORE Task Activity Pill (stays in Orb Mode!) */}
            {orbHasTaskPill && (
              <div
                className="h-6 px-2 rounded-full border shadow-lg flex items-center gap-1.5 text-[10.5px] max-w-[216px] pilot-spring-in"
                style={{
                  background: 'rgba(20, 20, 24, 0.9)',
                  borderColor:
                    taskActivity.activeCount > 0
                      ? 'rgba(16, 185, 129, 0.42)'
                      : taskActivity.completed?.status === 'completed'
                        ? 'rgba(16, 185, 129, 0.55)'
                        : 'rgba(251, 191, 36, 0.45)',
                  backdropFilter: 'blur(12px)',
                  color: '#e4e4e7',
                }}
              >
                {taskActivity.activeCount > 0 ? (
                  <>
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                    <button
                      type="button"
                      onClick={() => {
                        setOrbExpanded(true);
                        setTaskPanel({ review: 0, draft: '' });
                      }}
                      className="truncate bg-transparent border-0 p-0 text-inherit cursor-pointer hover:underline"
                      title={taskActivity.activeTitle || 'View running VCORE tasks'}
                    >
                      {taskActivity.activeCount === 1
                        ? taskActivity.activeTitle
                          ? `Task: ${taskActivity.activeTitle}`
                          : '1 task running'
                        : `${taskActivity.activeCount} tasks running`}
                    </button>
                    {taskActivity.activeThread && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void pilotSystem({ op: 'open', thread: taskActivity.activeThread }).catch(() => {});
                        }}
                        className="w-4 h-4 rounded-full flex items-center justify-center bg-white/10 hover:bg-white/20 border-0 text-emerald-300 cursor-pointer shrink-0"
                        title="Open task thread in VCORE"
                        aria-label="Open task thread in VCORE"
                      >
                        <ArrowUpRight size={10} />
                      </button>
                    )}
                  </>
                ) : taskActivity.completed ? (
                  <>
                    <Check
                      size={11}
                      strokeWidth={2.5}
                      className="shrink-0"
                      style={{
                        color: taskActivity.completed.status === 'completed' ? '#34d399' : '#fbbf24',
                      }}
                    />
                    <span className="truncate" title={taskActivity.completed.title}>
                      {taskActivity.completed.status === 'completed'
                        ? 'Task done'
                        : `Task ${taskActivity.completed.status}`}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        const tid = taskActivity.completed?.thread;
                        taskActivity.dismissCompleted();
                        if (tid) void pilotSystem({ op: 'open', thread: tid }).catch(() => {});
                      }}
                      className="px-1.5 h-4 rounded-full text-[10px] font-medium flex items-center gap-0.5 bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-300 border-0 cursor-pointer shrink-0"
                      title="Open result in VCORE Cowork Desktop"
                    >
                      <span>Open</span>
                      <ArrowUpRight size={9} />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        taskActivity.dismissCompleted();
                      }}
                      className="w-3.5 h-3.5 rounded-full flex items-center justify-center bg-transparent hover:bg-white/10 text-zinc-400 border-0 cursor-pointer shrink-0"
                      title="Dismiss"
                      aria-label="Dismiss completed task"
                    >
                      <X size={9} />
                    </button>
                  </>
                ) : null}
              </div>
            )}
          </div>
        )}

        {contextMenuOverlay}
      </div>
    );
  }

  return (
    <div
      onContextMenu={openContextMenu}
      className={
        embedded
          ? 'fixed top-4 left-1/2 -translate-x-1/2 z-[160] w-[440px] max-w-[calc(100vw-24px)]'
          : 'w-screen h-screen p-1.5 bg-transparent'
      }
    >
      <div
        ref={barRef}
        onMouseDownCapture={e => { insidePress.current = e.nativeEvent; }}
        className="w-full rounded-2xl border shadow-2xl overflow-hidden flex flex-col pilot-spring-in"
        style={{
          maxHeight: inlineSettingsOpen || taskPanel ? 'calc(100vh - 24px)' : undefined,
          background: 'var(--bg-popover)',
          borderColor: isRecording
            ? 'rgba(239, 68, 68, 0.7)'
            : state?.liveActive
              ? 'rgba(64, 176, 166, 0.65)'
              : 'var(--border-strong)',
          color: 'var(--text)',
        }}
      >
        {/* Main Compact Strip */}
        <div className="h-[44px] px-2.5 flex items-center gap-1.5">
          {/* Drag Handle + Brand Mark */}
          <button
            type="button"
            onMouseDown={() => {
              if (!embedded) void pilotWindows.startDragging();
            }}
            className="h-7 px-1 rounded-lg flex items-center gap-1 cursor-grab active:cursor-grabbing hover:bg-[var(--bg-hover)] shrink-0"
            title="Drag VCORE Pilot bar"
          >
            <GripVertical size={12} style={{ color: 'var(--text-dim)' }} />
            <svg viewBox="0 0 100 100" fill="currentColor" className="w-3.5 h-3.5" aria-hidden="true">
              <polygon points="0,12 21,12 33,48 23,76" />
              <polygon points="52,12 73,12 48,88 27,88" />
              <polygon points="78,12 99,12 92,32 71,32" />
              <polygon points="59,68 87,68 80,88 52,88" />
            </svg>
          </button>

          {systemEnabled && <button type="button" className="p-1 rounded-md hover:bg-[var(--bg-hover)]"
            title="VCORE tasks" aria-label="VCORE tasks" aria-expanded={!!taskPanel}
            onClick={() => { setInlineSettingsOpen(false); setTaskPanel(prev => prev ? null : { review: 0, draft: input }); }}>
            <ListChecks size={16} className={taskSignal ? 'text-emerald-500' : undefined} />
            {taskSignal && <span className="sr-only">{taskSignal}</span>}
          </button>}
          {/* Input or Live Working Status */}
          {listening ? (
            <div className="flex-1 min-w-0 flex items-center gap-2 px-1">
              <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse shrink-0" />
              <span className="text-xs font-medium shrink-0">Listening…</span>
              <div className="flex-1 flex items-center gap-0.5 h-4 overflow-hidden">
                {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((bar) => {
                  const h = Math.max(20, Math.min(100, Math.round(level * 120 * (0.5 + ((bar * 7) % 5) * 0.18))));
                  return (
                    <span
                      key={bar}
                      className="w-1 rounded-full transition-all duration-75"
                      style={{ height: `${h}%`, background: 'var(--text)' }}
                    />
                  );
                })}
              </div>
            </div>
          ) : isBusy ? (
            <div className="flex-1 min-w-0 flex items-center gap-2 px-1">
              <span
                className="w-2 h-2 rounded-full shrink-0 animate-pulse"
                style={{
                  background: isRecording
                    ? '#ef4444'
                    : state?.liveActive
                      ? '#40b0a6'
                      : 'var(--text)',
                }}
              />
              <span className="text-xs truncate vc-shimmer-text font-medium">
                {idleNotice ?? (speaking ? 'Speaking…' : micMuted && (phase === 'listening' || state?.liveActive) ? 'Mic muted' : voiceStatus || state?.statusText || 'Working…')}
              </span>
              {state?.pinnedWindowTitle && (
                <span
                  className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] truncate max-w-[90px]"
                  style={{ color: 'var(--text-muted)' }}
                  title={`One window only: ${state.pinnedWindowTitle}`}
                >
                  {state.pinnedWindowTitle}
                </span>
              )}
            </div>
          ) : (
            <input
              ref={inputRef}
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                if (localError) setLocalError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.repeat && input.trim()) {
                  e.preventDefault();
                  void submitCommand(input, false);
                }
              }}
              placeholder={
                state?.status === 'done'
                  ? `✓ ${state.statusText}`
                  : 'Ask Pilot… or `show numbers`, `open downloads`, `scroll down`'
              }
              className="flex-1 min-w-0 bg-transparent border-0 outline-none text-[12.5px]"
              style={{ color: 'var(--text)' }}
            />
          )}

          {/* Fixed-position Action Controls (BAR-1) */}
          <div className="flex items-center gap-1 shrink-0">
            {listening && (
              <>
                <button
                  type="button"
                  onClick={() => void toggleVoice()}
                  className="h-7 px-2.5 rounded-full inline-flex items-center gap-1 text-[11px] font-semibold hover:opacity-90"
                  style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                  title="Finish recording, transcribe and send command"
                  aria-label="Send voice command"
                >
                  <ArrowUp size={14} aria-hidden="true" />
                  Send
                </button>
                <button
                  type="button"
                  onClick={stopListening}
                  className="w-7 h-7 rounded-lg grid place-items-center hover:bg-[var(--bg-hover)]"
                  title="Discard recording (Esc)"
                  aria-label="Discard recording"
                >
                  <X size={14} />
                </button>
              </>
            )}
            {!isBusy && !listening && (
              <>
                <button
                  type="button"
                  disabled={!settings?.enabled || settings.voiceMode === 'off'}
                  onClick={() => void toggleVoice()}
                  className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--bg-hover)] transition-colors"
                  style={{ color: 'var(--text-muted)' }}
                  title="Speak command (Alt+M · Global: Alt+Shift+M)"
                >
                  <Mic size={14} />
                </button>
                <button
                  type="button"
                  disabled={!settings?.enabled || settings.voiceMode === 'off'}
                  onClick={() => void toggleLive()}
                  className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--bg-hover)] transition-colors"
                  style={{ color: 'var(--text-muted)' }}
                  title="Start Conversation (Alt+V · Global: Alt+Shift+V)"
                  aria-label="Start Conversation"
                >
                  <Radio size={14} />
                </button>
                {input.trim() ? (
                  <button
                    type="button"
                    onClick={() => void submitCommand(input, false)}
                    className="w-7 h-7 rounded-full flex items-center justify-center"
                    style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                    title="Run (Enter)"
                  >
                    <ArrowUp size={14} />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={hideBar}
                    className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--text-dim)' }}
                    title="Hide Pilot (Esc)"
                  >
                    <X size={13} />
                  </button>
                )}
              </>
            )}
            {interruptible && (
              <button type="button" onClick={interrupt} title={speaking ? 'Interrupt reply (Space)' : 'Interrupt work (Space)'}
                className="h-7 px-2 rounded-full text-[11px] font-medium bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]">
                Interrupt
              </button>
            )}
            {session && phase !== 'connecting' && (
              <>
                <button type="button" title={micMuted ? 'Unmute microphone' : 'Mute microphone'} aria-pressed={micMuted}
                  className="w-7 h-7 rounded-lg grid place-items-center hover:bg-[var(--bg-hover)]"
                  onClick={() => { session.setMicMuted(!micMuted); setMicMuted(!micMuted); }}>
                  {micMuted ? <MicOff size={14} color="#f87171" /> : <Mic size={14} />}
                </button>
                <button type="button" title={speakerMuted ? 'Unmute speaker' : 'Mute speaker'} aria-pressed={speakerMuted}
                  className="w-7 h-7 rounded-lg grid place-items-center hover:bg-[var(--bg-hover)]"
                  onClick={() => { session.setSpeakerMuted(!speakerMuted); setSpeakerMuted(!speakerMuted); }}>
                  {speakerMuted ? <VolumeX size={14} color="#f87171" /> : <Volume2 size={14} />}
                </button>
                {!embedded && (
                  <button
                    type="button"
                    onClick={() => {
                      setInlineSettingsOpen(false);
                      setTaskPanel(null);
                      setOrbExpanded(false);
                    }}
                    className="w-7 h-7 rounded-lg grid place-items-center hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--text-muted)' }}
                    title="Collapse to compact orb"
                    aria-label="Collapse to compact orb"
                  >
                    <Minimize2 size={13} />
                  </button>
                )}
              </>
            )}
                <button
                  type="button"
                  onClick={() => { setTaskPanel(null); setInlineSettingsOpen((v) => !v); }}
                  className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--bg-hover)] transition-colors"
                  style={{ color: inlineSettingsOpen ? 'var(--text)' : 'var(--text-muted)' }}
                  aria-expanded={inlineSettingsOpen} title="Quick Pilot settings"
                >
                  <Settings size={13} />
                </button>
            {isBusy && (
              <button
                type="button"
                onClick={() => void handleStop()}
                className="h-7 px-2.5 rounded-full inline-flex items-center gap-1 text-[11px] font-semibold"
                style={{ background: 'rgba(239,68,68,0.18)', color: '#f87171', border: '1px solid rgba(239,68,68,0.4)' }}
                title="Stop immediately (Esc)"
              >
                <Square size={10} fill="currentColor" />
                Stop
              </button>
            )}
          </div>
        </div>

        {systemEnabled && taskPanel && <PilotTasks {...taskPanel} epoch={state?.epoch}

          onClose={() => setTaskPanel(null)}
          onSent={() => {
            if (input === taskPanel.draft) setInput('');
            setState(prev => prev?.statusText === 'Review task' ? { ...prev, status: 'idle', replyText: null } : prev);
            if (inConversation && !embedded) {
              setTaskPanel(null);
              setOrbExpanded(false);
            }
          }} />}
        {transcript && (
          <div className="px-3 py-1.5 border-t truncate text-[11px]" title={transcript}
            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
            You said “{transcript}”
          </div>
        )}

        {/* Paused Banner with Carry on / Stop */}
        {state?.status === 'paused' && (
          <div
            className="px-3 py-2 border-t flex items-center justify-between gap-2 text-xs"
            style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
          >
            <span className="truncate" style={{ color: 'var(--text-muted)' }}>
              {state.pausedReason || 'Paused'}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              {state.canCarryOn && (
                <button
                  type="button"
                  onClick={() => void pilotApi.carryOn().then(setState).catch((e) => setLocalError(e.message))}
                  className="h-6 px-2.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1"
                  style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                  title="Resume task (Enter)"
                >
                  <Play size={10} />
                  <span>Carry on</span>
                  <span className="opacity-70 text-[10px] ml-0.5">↵</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleStop()}
                className="h-6 px-2 rounded-md border text-[11px] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1"
                style={{ borderColor: 'var(--border)' }}
                title="Stop task (Esc)"
              >
                <span>Stop</span>
                <span className="opacity-60 text-[10px]">Esc</span>
              </button>
            </div>
          </div>
        )}

        {/* Error Strip */}
        {(localError || state?.status === 'error') && (
          <div
            className="px-3 py-2 border-t flex items-start justify-between gap-2 text-[11.5px]"
            style={{ borderColor: 'var(--border)', background: 'rgba(239,68,68,0.08)', color: '#f87171' }}
          >
            <span className="whitespace-pre-wrap break-words max-h-[120px] overflow-y-auto select-text flex-1 leading-snug">
              {localError || state?.statusText}
            </span>
            <button
              type="button"
              onClick={() => {
                setLocalError(null);
                setState((p) => (p ? { ...p, status: 'idle' } : p));
              }}
              className="text-[11px] underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Reply Panel */}
        {state?.status === 'reply' && state.replyText && !inlineSettingsOpen && !taskPanel && state.statusText !== 'Review task' && (
          <div
            className="px-3.5 py-2.5 border-t space-y-2 max-h-[195px] overflow-y-auto"
            style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
          >
            <div className="text-xs leading-relaxed whitespace-pre-wrap break-words" style={{ color: 'var(--text)' }}>
              {state.replyText}
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setState((p) => (p ? { ...p, status: 'idle', replyText: null } : p));
                  hideBar();
                }}
                className="h-6 px-2.5 rounded-md border text-[11px] hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
              >
                Close
              </button>
            </div>
          </div>
        )}

        {/* Quick Inline Settings (OpenSky `Settings inside the bar` parity) */}
        {inlineSettingsOpen && settings && (
          <div
            className="px-3.5 py-3 border-t space-y-2.5 text-xs overflow-y-auto min-h-0 overscroll-contain"
            style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold">Quick Pilot Settings</span>
              {onOpenFullSettings && (
                <button
                  type="button"
                  onClick={() => {
                    setInlineSettingsOpen(false);
                    onOpenFullSettings();
                  }}
                  className="text-[11px] hover:underline"
                  style={{ color: 'var(--text-muted)' }}
                >
                  Open full settings ↗
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-2">
              <span>Allow Access to VCORE System</span>
              <Switch checked={settings.allowVcoreSystem} ariaLabel="Allow Access to VCORE System"
                onCheckedChange={allowVcoreSystem => void quickUpdateSetting({ allowVcoreSystem })} />
            </div>
            <QuickVoiceSettings
              settings={settings}
              update={quickUpdateSetting}
              active={isBusy || listening}
              native={Boolean(state?.liveActive) || (!session && settings.conversationEngine === 'native')}
              belowBackend={
                activeThinkingLevels.length > 0 ? (
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Thinking</span>
                    <div className="inline-flex flex-wrap rounded-lg border p-0.5 text-[11px]" style={{ borderColor: 'var(--border)' }}>
                      {(['', ...activeThinkingLevels] as string[]).map((val) => {
                        const cur =
                          settings.thinkingLevel && activeThinkingLevels.includes(settings.thinkingLevel)
                            ? settings.thinkingLevel
                            : '';
                        const active = cur === val;
                        const lbl = val === '' ? 'Auto' : val === 'xhigh' ? 'XHigh' : effortLabel(val);
                        return (
                          <button
                            key={val || 'auto'}
                            type="button"
                            onClick={() => void quickUpdateSetting({ thinkingLevel: val })}
                            className="px-2 py-0.5 rounded-md transition-colors"
                            style={
                              active
                                ? { background: 'var(--bg-active)', color: 'var(--text)', fontWeight: 600 }
                                : { color: 'var(--text-muted)' }
                            }
                          >
                            {lbl}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null
              }
            />

            <div className="flex items-center justify-between gap-2 border-t pt-2" style={{ borderColor: 'var(--border)' }}>
              <span style={{ color: 'var(--text-muted)' }}>Ask before acting</span>
              <div className="inline-flex rounded-lg border p-0.5 text-[11px]" style={{ borderColor: 'var(--border)' }}>
                {(
                  [
                    ['matters', 'When it matters'],
                    ['all', 'Every step'],
                    ['never', 'Never'],
                  ] as const
                ).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => void quickUpdateSetting({ askBefore: val })}
                    className="px-2 py-0.5 rounded-md transition-colors"
                    style={
                      settings.askBefore === val
                        ? { background: 'var(--bg-active)', color: 'var(--text)', fontWeight: 600 }
                        : { color: 'var(--text-muted)' }
                    }
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-0.5">
              <span style={{ color: 'var(--text-muted)' }}>Voice confirmations</span>
              <div className="inline-flex rounded-lg border p-0.5 text-[11px]" style={{ borderColor: 'var(--border)' }}>
                {(
                  [
                    [true, 'On'],
                    [false, 'Off'],
                  ] as const
                ).map(([val, lbl]) => {
                  const active = (settings.voiceConfirmations ?? true) === val;
                  return (
                    <button
                      key={lbl}
                      type="button"
                      onClick={() => void quickUpdateSetting({ voiceConfirmations: val })}
                      className="px-2 py-0.5 rounded-md transition-colors"
                      style={
                        active
                          ? { background: 'var(--bg-active)', color: 'var(--text)', fontWeight: 600 }
                          : { color: 'var(--text-muted)' }
                      }
                    >
                      {lbl}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-0.5">
              <span style={{ color: 'var(--text-muted)' }}>Max steps</span>
              <div className="inline-flex rounded-lg border p-0.5 text-[11px]" style={{ borderColor: 'var(--border)' }}>
                {[20, 50, 100, 0].map((val) => {
                  const active = (settings.maxSteps ?? 50) === val;
                  return (
                    <button
                      key={val}
                      type="button"
                      onClick={() => void quickUpdateSetting({ maxSteps: val })}
                      className="px-2 py-0.5 rounded-md transition-colors"
                      style={
                        active
                          ? { background: 'var(--bg-active)', color: 'var(--text)', fontWeight: 600 }
                          : { color: 'var(--text-muted)' }
                      }
                      title={val === 0 ? 'No step limit (press Esc to stop)' : `${val} steps`}
                    >
                      {val === 0 ? '∞' : val}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => void quickUpdateSetting({ shareButtonNames: !settings.shareButtonNames })}
                className="px-2.5 py-1.5 rounded-lg border flex items-center justify-between text-[11.5px] hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)' }}
              >
                <span>Share button names</span>
                {settings.shareButtonNames && <Check size={12} />}
              </button>
              <button
                type="button"
                onClick={() => void quickUpdateSetting({ slowerMouse: !settings.slowerMouse })}
                className="px-2.5 py-1.5 rounded-lg border flex items-center justify-between text-[11.5px] hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)' }}
              >
                <span>Slower mouse</span>
                {settings.slowerMouse && <Check size={12} />}
              </button>
            </div>

            <div className="text-[10.5px] pt-1" style={{ color: 'var(--text-dim)' }}>
              Global hotkeys (no focus needed): <code>Alt+Shift+V</code> Conversation · <code>Alt+Shift+M</code> Mic · <code>Alt+Shift+S</code> Speaker · <code>Alt+Shift+C</code> Carry on · <code>Alt+Shift+X</code> Stop
            </div>
          </div>
        )}
      </div>
      {contextMenuOverlay}
    </div>
  );
}
