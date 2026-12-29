// Cowork web room-audio.defaults.ts metadata. The desktop server downloads the
// default CC tracks (`music_defaults.rs`, adapted from scripts/seed/fetch-room-audio.mjs).
export const defaultTracks = [
  {file: 'carefree.mp3', title: 'Carefree', mood: 'upbeat'},
  {file: 'wallpaper.mp3', title: 'Wallpaper', mood: 'calm'},
  {file: 'airport-lounge.mp3', title: 'Airport Lounge', mood: 'lounge'},
  {file: 'gymnopedie-no-1.mp3', title: 'Gymnopedie No 1', mood: 'piano'},
  {file: 'monkeys-spinning-monkeys.mp3', title: 'Monkeys Spinning Monkeys', mood: 'upbeat'},
  {file: 'sneaky-snitch.mp3', title: 'Sneaky Snitch', mood: 'upbeat'},
  {file: 'local-forecast.mp3', title: 'Local Forecast', mood: 'lounge'},
  {file: 'faster-does-it.mp3', title: 'Faster Does It', mood: 'upbeat'},
  {file: 'bossa-antigua.mp3', title: 'Bossa Antigua', mood: 'lounge'},
  {file: 'deliberate-thought.mp3', title: 'Deliberate Thought', mood: 'focus'},
  {file: 'fig-leaf-times-two.mp3', title: 'Fig Leaf Times Two', mood: 'upbeat'},
  {file: 'happy-alley.mp3', title: 'Happy Alley', mood: 'acoustic'},
  {file: 'hard-boiled.mp3', title: 'Hard Boiled', mood: 'focus'},
  {file: 'i-knew-a-guy.mp3', title: 'I Knew a Guy', mood: 'lounge'},
  {file: 'intrepid.mp3', title: 'Intrepid', mood: 'focus'},
  {file: 'meditation-impromptu-01.mp3', title: 'Meditation Impromptu 01', mood: 'calm'},
  {file: 'newer-wave.mp3', title: 'Newer Wave', mood: 'focus'},
  {file: 'opportunity-walks.mp3', title: 'Opportunity Walks', mood: 'acoustic'},
  {file: 'sidewalk-shade.mp3', title: 'Sidewalk Shade', mood: 'calm'},
  {file: 'sweeter-vermouth.mp3', title: 'Sweeter Vermouth', mood: 'acoustic'},
];

export function defaultTrack(name: string) {
  const key = name.toLowerCase();
  return defaultTracks.find(t => t.file === key || t.title.toLowerCase() + '.mp3' === key);
}
