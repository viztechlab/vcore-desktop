import { useState } from 'react';
import { importWallpaper, persistWallpaper, deleteWallpaper, wallpaperTypes, type WallpaperFile } from '../lib/wallpaper-store';
import { Palette, Trash2, Upload } from 'lucide-react';
import { Wallpaper } from './Wallpaper';
import { Combobox } from './ui/Combobox';
import { wallpapers, speeds, themePatch, type CustomTheme } from '../lib/custom-theme';
import { readPreferences, updatePreferences } from '../lib/preferences';

const fields = [
  ['bg', 'Background'], ['fg', 'Text'], ['accent', 'Accent'], ['sidebar', 'Sidebar'],
  ['bubble', 'Messages'], ['code', 'Code'], ['glow', 'Wallpaper glow'],
] as const;

export function ThemeCard({ theme: original, saved = false, onClose }: {
  theme: CustomTheme;
  saved?: boolean;
  onClose?: () => void;
}) {
  const [draft, setDraft] = useState<CustomTheme | null>(onClose ? original : null);
  const [applied, setApplied] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [file, setFile] = useState<WallpaperFile>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const theme = draft ?? original;
  const media = theme.wallpaper === 'svg' || theme.wallpaper === 'image' || theme.wallpaper === 'video';
  async function save() {
    setBusy(true);
    setError('');
    let savedTheme: CustomTheme | undefined;
    try {
      savedTheme = await persistWallpaper({ ...theme, name: theme.name.trim() }, file);
      updatePreferences(themePatch(savedTheme, readPreferences().savedThemes), true);
      setApplied(true);
      setDraft(null);
      setFile(undefined);
      onClose?.();
    } catch {
      if (savedTheme?.assetId && savedTheme.assetId !== theme.assetId) {
        void deleteWallpaper(savedTheme.assetId).catch(() => {});
      }
      setError('Could not save this theme. Check available device storage and try again.');
    } finally {
      setBusy(false);
    }
  }
  const { name, mode, bg, fg, accent, glow } = theme;
  const colors = [...new Set([bg, fg, accent, theme.sidebar, theme.code, theme.bubble, glow].filter(Boolean))];
  return (
    <div className="my-2 rounded-xl border overflow-hidden text-xs" data-theme-preview={name}>
      <div className="relative isolate px-4 py-4 flex items-center justify-between gap-2" style={{
        minHeight: media ? 154 : undefined, color: fg, backgroundColor: bg,
        backgroundImage: glow ? 'radial-gradient(ellipse at right, ' + glow + '50, transparent 70%)' : undefined,
      }}>
        {theme.wallpaper && <Wallpaper theme={theme} file={file?.blob} preview />}
        <div className="min-w-0">
          <div className="flex items-center gap-2 font-semibold"><Palette size={16} color={accent} /><span className="truncate">{name}</span></div>
          <div className="mt-2 flex gap-1">{colors.map((color) =>
            <span key={color} className="size-4 rounded-full border border-current/25" title={color} style={{ backgroundColor: color }} />)}
          </div>
        </div>
        <span className="px-2 py-1 rounded-md capitalize" style={{ backgroundColor: theme.bubble || theme.sidebar || bg }}>{mode}</span>
      </div>
      {draft && (
        <fieldset disabled={busy} className="space-y-3 p-3 min-w-0">
          <input aria-label="Theme name" className="w-full border rounded-lg px-2 py-1.5" maxLength={60}
            value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} />
          <div className="flex gap-2">
            {(['dark', 'light'] as const).map(value => (
              <button key={value} type="button" aria-pressed={mode === value}
                className="capitalize border rounded-lg px-3 py-1 aria-pressed:bg-[var(--brand-soft)]"
                onClick={() => setDraft({ ...draft, mode: value })}>{value}</button>
            ))}
          </div>
          <div className="grid gap-2 grid-cols-2">
            {fields.map(([key, label]) => (
              <label key={key} className="flex gap-2 items-center">
                <input type="color" aria-label={label} className="w-6 h-6 cursor-pointer"
                  value={draft[key] ?? (key === 'glow' ? accent : bg)}
                  onChange={e => setDraft({ ...draft, [key]: e.target.value })} />
                {label}
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-auto">Wallpaper</span>
            <Combobox ariaLabel="Wallpaper effect" size="sm" value={draft.wallpaper ?? 'static'}
              options={['static', ...wallpapers, ...(media && draft.wallpaper ? [draft.wallpaper] : [])].map(value => ({ value, label: value[0].toUpperCase() + value.slice(1) }))}
              onChange={value => {
                if (value === draft.wallpaper) return;
                setFile(undefined);
                setError('');
                setDraft({ ...draft, svg: undefined, assetId: undefined, wallpaper: wallpapers.find(w => w === value) });
              }} />
            {draft.wallpaper && draft.wallpaper !== 'svg' && draft.wallpaper !== 'image' && <Combobox ariaLabel="Animation speed" size="sm" value={draft.speed ?? 'normal'}
              options={speeds.map(value => ({ value, label: value[0].toUpperCase() + value.slice(1) }))}
              onChange={value => setDraft({ ...draft, speed: speeds.find(s => s === value) })} />}
          </div>
          <label className="flex items-center justify-center gap-2 px-3 py-2 border rounded-lg cursor-pointer hover:bg-[var(--bg-hover)] focus-within:ring-1">
            <Upload size={14} /> Import wallpaper
            <input type="file" className="sr-only" accept={wallpaperTypes} onChange={async event => {
              const selected = event.target.files?.[0];
              event.target.value = '';
              if (!selected) return;
              setBusy(true);
              setError('');
              try {
                const asset = await importWallpaper(selected);
                setFile(asset);
                setDraft({ ...draft, wallpaper: asset.kind, svg: undefined, assetId: undefined });
              } catch (e) {
                setError(e instanceof Error ? e.message : 'Cannot import wallpaper.');
              } finally {
                setBusy(false);
              }
            }} />
          </label>
          <p className="text-[var(--text-muted)]">SVG up to 256 KB. PNG, JPEG, WebP, MP4 or WebM up to 128 MB. Videos loop silently on this device.</p>
          {media && <label className="flex items-center gap-2">
            Opacity
            <input type="range" className="flex-1 min-w-0" min={0} max={100} value={draft.opacity ?? 60}
              onChange={e => setDraft({ ...draft, opacity: e.target.valueAsNumber })} />
            {draft.opacity ?? 60}%
          </label>}
          {draft.wallpaper && <p className="text-[var(--text-muted)]">Reduce motion pauses wallpaper animations.</p>}
          {glow && <button type="button" onClick={() => setDraft({ ...draft, glow: undefined })}>Clear wallpaper glow</button>}
        </fieldset>
      )}
      {error && <p role="alert" className="px-3 py-2 text-[var(--error)]">{error}</p>}
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 bg-[var(--bg-subtle)] text-[var(--text)]">
        <button type="button" className="rounded-md px-3 py-1.5 bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] font-medium"
          disabled={busy || !name.trim() || bg.toLowerCase() === fg.toLowerCase()}
          onClick={save}>
          {draft ? 'Save and apply' : applied && !saved ? 'Saved and applied' : saved ? 'Apply' : 'Save and apply'}
        </button>
        {draft
          ? <button type="button" disabled={busy} onClick={() => { setFile(undefined); setError(''); setDraft(null); onClose?.(); }}>Cancel</button>
          : <button type="button" disabled={busy} onClick={() => setDraft(original)}>Customize</button>}
        {saved && !draft && <button type="button" className="ml-auto flex items-center gap-1 px-2 py-1 rounded-md hover:bg-[var(--bg-hover)]"
          aria-label={'Remove ' + name} onBlur={() => setConfirmDelete(false)}
          onClick={() => {
            if (!confirmDelete) return setConfirmDelete(true);
            const prefs = readPreferences();
            const active = mode === 'dark' ? prefs.darkCustom : prefs.lightCustom;
            updatePreferences({
              savedThemes: prefs.savedThemes.filter(t => t.name !== name || t.mode !== mode),
              ...(active?.name !== name ? {} : mode === 'dark'
                ? { darkCustom: null, darkBg: '', darkFg: '', darkAccent: '' }
                : { lightCustom: null, lightBg: '', lightFg: '', lightAccent: '' }),
            });
          }}>
          <Trash2 size={13} />{confirmDelete ? 'Confirm removal' : 'Remove'}
        </button>}
      </div>
    </div>
  );
}
