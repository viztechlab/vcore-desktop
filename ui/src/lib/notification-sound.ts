export type NotificationSoundId =
  | 'none'
  | 'staplebops-01'
  | 'bip-bop-01'
  | 'nope-01'
  | 'alert-01'
  | 'yup-01';

export const NOTIFICATION_SOUND_OPTIONS: Array<{
  value: NotificationSoundId;
  label: string;
  sublabel?: string;
}> = [
  { value: 'staplebops-01', label: 'Staplebops', sublabel: 'Soft completion chime' },
  { value: 'bip-bop-01', label: 'Bip-Bop', sublabel: 'Crisp prompt ping' },
  { value: 'alert-01', label: 'Alert', sublabel: 'Message chime' },
  { value: 'yup-01', label: 'Yup', sublabel: 'Upbeat confirm' },
  { value: 'nope-01', label: 'Nope', sublabel: 'Error tone' },
  { value: 'none', label: 'None (Silent)' },
];

let activeAudio: HTMLAudioElement | null = null;

/** Play an OpenCode-style notification WAV clip, stopping any previous clip. */
export function playNotificationSound(id: NotificationSoundId | string | undefined, volume = 0.65): void {
  if (!id || id === 'none' || typeof Audio === 'undefined') return;
  try {
    if (activeAudio) {
      activeAudio.pause();
      activeAudio.currentTime = 0;
    }
    const audio = new Audio(`/assets/sounds/${id}.wav`);
    audio.volume = Math.max(0, Math.min(1, volume));
    activeAudio = audio;
    void audio.play().catch(() => {});
  } catch {
    // Ignore autoplay / audio context restrictions
  }
}
