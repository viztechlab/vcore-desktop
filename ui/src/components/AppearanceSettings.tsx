import { ThemeCard } from './ThemeCard';
import { useState } from 'react';
import { ChevronDown, ChevronRight, Monitor, Moon, RotateCcw, Sun, X } from 'lucide-react';
import { Combobox } from './ui/Combobox';
import {
  CODE_FONT_FAMILIES,
  DARK_THEME_PRESETS,
  LIGHT_THEME_PRESETS,
  UI_FONT_FAMILIES,
  findPreset,
  usePreferences,
  type ChatWidthMode,
  type CodeFontId,
  type ContrastMode,
  type ReduceMotionMode,
  type ThemeMode,
  type ThemePresetSpec,
  type TimeFormatMode,
  type UiFontId,
} from '../lib/preferences';

function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (v: T) => void;
  ariaLabel: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className="inline-flex items-center rounded-full border p-0.5 shrink-0"
      style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
    >
      {options.map((opt) => {
        const active = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(opt.value)}
            className="h-7 px-3 rounded-full text-[11.5px] font-medium transition-colors"
            style={{
              background: active ? 'var(--bg-active)' : 'transparent',
              color: active ? 'var(--text)' : 'var(--text-muted)',
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

function ColorSwatchRow({
  label,
  effectiveHex,
  customHex,
  onChange,
  onClear,
}: {
  label: string;
  effectiveHex: string;
  customHex: string;
  onChange: (hex: string) => void;
  onClear: () => void;
}) {
  return (
    <div
      className="px-4 py-3 flex items-center justify-between gap-3"
      style={{ borderColor: 'var(--border-muted)' }}
    >
      <span className="font-medium text-[12.5px]" style={{ color: 'var(--text)' }}>
        {label}
      </span>
      <div className="flex items-center gap-2">
        <label className="inline-flex items-center gap-2 h-7 px-2.5 rounded-full border cursor-pointer hover:bg-[var(--bg-hover)] transition-colors" style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}>
          <span
            className="w-3.5 h-3.5 rounded-full border shrink-0"
            style={{ background: effectiveHex, borderColor: 'var(--border-strong)' }}
          />
          <span className="font-mono text-[11px] uppercase" style={{ color: 'var(--text-muted)' }}>
            {effectiveHex}
          </span>
          <input
            type="color"
            value={effectiveHex}
            onChange={(e) => onChange(e.target.value)}
            aria-label={`${label} color`}
            className="sr-only"
          />
        </label>
        {customHex && (
          <button
            type="button"
            onClick={onClear}
            title={`Reset custom ${label.toLowerCase()} color`}
            aria-label={`Reset custom ${label.toLowerCase()} color`}
            className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-dim)' }}
          >
            <X size={12} />
          </button>
        )}
      </div>
    </div>
  );
}

function ThemeModeCard({
  title,
  mode,
  presets,
  presetId,
  customBg,
  customFg,
  customAccent,
  onSelectPreset,
  onChangeBg,
  onChangeFg,
  onChangeAccent,
  onReset,
}: {
  title: string;
  mode: 'dark' | 'light';
  presets: ThemePresetSpec[];
  presetId: string;
  customBg: string;
  customFg: string;
  customAccent: string;
  onSelectPreset: (id: string) => void;
  onChangeBg: (hex: string) => void;
  onChangeFg: (hex: string) => void;
  onChangeAccent: (hex: string) => void;
  onReset: () => void;
}) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const activePreset = findPreset(mode, presetId);
  const effBg = customBg || activePreset.bg;
  const effFg = customFg || activePreset.fg;
  const effAccent = customAccent || activePreset.accent;
  const hasCustom = Boolean(customBg || customFg || customAccent || presetId !== presets[0].id);

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="text-[13px] font-semibold tracking-tight" style={{ color: 'var(--text)' }}>
          {title}
        </div>
        {hasCustom && (
          <button
            type="button"
            onClick={onReset}
            className="text-[11px] inline-flex items-center gap-1 hover:underline"
            style={{ color: 'var(--text-muted)' }}
          >
            <RotateCcw size={11} /> Reset
          </button>
        )}
      </div>

      <div
        className="rounded-xl border divide-y"
        style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
      >
        <div
          className="px-4 py-3 flex items-center justify-between gap-3"
          style={{ borderColor: 'var(--border-muted)' }}
        >
          <span className="font-medium text-[12.5px]" style={{ color: 'var(--text)' }}>
            Preset
          </span>
          <Combobox
            size="pill"
            align="end"
            className="shrink-0"
            searchable
            searchPlaceholder="Search theme presets…"
            ariaLabel={`${title} preset`}
            value={presetId}
            options={presets.map((p) => ({
              value: p.id,
              label: p.label,
              icon: (
                <span className="inline-flex items-center -space-x-1 shrink-0">
                  <span
                    className="w-3 h-3 rounded-full border"
                    style={{ background: p.bg, borderColor: 'var(--border-strong)' }}
                  />
                  <span
                    className="w-3 h-3 rounded-full border"
                    style={{ background: p.accent, borderColor: 'var(--border-strong)' }}
                  />
                </span>
              ),
            }))}
            onChange={(val) => onSelectPreset(val)}
          />
        </div>

        <ColorSwatchRow
          label="Background"
          effectiveHex={effBg}
          customHex={customBg}
          onChange={onChangeBg}
          onClear={() => onChangeBg('')}
        />
        <ColorSwatchRow
          label="Foreground"
          effectiveHex={effFg}
          customHex={customFg}
          onChange={onChangeFg}
          onClear={() => onChangeFg('')}
        />
        <ColorSwatchRow
          label="Accent"
          effectiveHex={effAccent}
          customHex={customAccent}
          onChange={onChangeAccent}
          onClear={() => onChangeAccent('')}
        />

        <div style={{ borderColor: 'var(--border-muted)' }}>
          <button
            type="button"
            onClick={() => setPreviewOpen((v) => !v)}
            className="w-full px-4 py-2.5 flex items-center gap-1.5 text-[11.5px] font-medium hover:bg-[var(--bg-hover)] transition-colors text-left"
            style={{ color: 'var(--text-muted)' }}
          >
            <span>Code Preview</span>
            {previewOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
          {previewOpen && (
            <div className="px-4 pb-3.5">
              <div
                className="rounded-lg border p-3 font-mono text-[11.5px] leading-relaxed space-y-1.5"
                style={{
                  background: effBg,
                  color: effFg,
                  borderColor: mode === 'dark' ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)',
                }}
              >
                <div className="flex items-center justify-between text-[10px] opacity-70 pb-1 border-b" style={{ borderColor: 'currentColor' }}>
                  <span>{activePreset.label}</span>
                  <span style={{ color: effAccent }}>preview.ts</span>
                </div>
                <div>
                  <span style={{ color: effAccent }}>export async function</span>{' '}
                  <span>runTask</span>(name: <span style={{ color: effAccent }}>string</span>) {'{'}
                </div>
                <div className="pl-4 opacity-85">
                  return <span style={{ color: effAccent }}>`Ready: ${'{name}'}`</span>;
                </div>
                <div>{'}'}</div>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

export function AppearanceSettings() {
  const [prefs, patchPrefs] = usePreferences();
  const [creatingTheme, setCreatingTheme] = useState(false);

  return (
    <div className="space-y-6 text-xs">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold tracking-tight">Appearance</h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            Customize dark and light theme presets, accent colors, fonts, contrast, and chat layout.
          </p>
        </div>
        <button
          type="button"
          onClick={() =>
            patchPrefs({
              themeMode: 'system',
              darkCustom: null,
              lightCustom: null,
              contrast: 'default',
              uiFont: 'inter',
              codeFont: 'jetbrains',
              fontSizePx: 14,
              darkPreset: 'default-dark',
              darkBg: '',
              darkFg: '',
              darkAccent: '',
              lightPreset: 'default-light',
              lightBg: '',
              lightFg: '',
              lightAccent: '',
              chatWidth: 'default',
              reduceMotion: 'system',
              timeFormat: 'system',
            })
          }
          className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1.5 text-[11px] font-medium shrink-0 hover:bg-[var(--bg-hover)] transition-colors"
          style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
        >
          <RotateCcw size={12} /> Reset appearance
        </button>
      </div>

      {/* Main Appearance Card (Antigravity style) */}
      <section className="space-y-2">
        <div
          className="rounded-xl border divide-y"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
        >
          {/* Theme icon segmented pill */}
          <div
            className="p-4 flex flex-wrap items-center justify-between gap-3"
            style={{ borderColor: 'var(--border-muted)' }}
          >
            <div className="min-w-0">
              <div className="font-semibold text-[12.5px]">Theme</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Switch between System, Light, and Dark appearance.
              </div>
            </div>
            <div
              role="radiogroup"
              aria-label="Theme mode"
              className="inline-flex items-center rounded-full border p-0.5 shrink-0"
              style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
            >
              {(
                [
                  { value: 'system', label: 'System', Icon: Monitor },
                  { value: 'light', label: 'Light', Icon: Sun },
                  { value: 'dark', label: 'Dark', Icon: Moon },
                ] as const
              ).map(({ value, label, Icon }) => {
                const active = prefs.themeMode === value;
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={label}
                    title={label}
                    onClick={() => patchPrefs({ themeMode: value as ThemeMode })}
                    className="h-7 w-9 rounded-full flex items-center justify-center transition-colors"
                    style={{
                      background: active ? 'var(--bg-active)' : 'transparent',
                      color: active ? 'var(--text)' : 'var(--text-muted)',
                    }}
                  >
                    <Icon size={14} />
                  </button>
                );
              })}
            </div>
          </div>

          {/* Contrast */}
          <div
            className="p-4 flex flex-wrap items-center justify-between gap-3"
            style={{ borderColor: 'var(--border-muted)' }}
          >
            <div className="min-w-0">
              <div className="font-semibold text-[12.5px]">Contrast</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Increase border and text separation for sharper readability.
              </div>
            </div>
            <Segmented<ContrastMode>
              ariaLabel="Contrast"
              value={prefs.contrast}
              onChange={(contrast) => patchPrefs({ contrast })}
              options={[
                { value: 'default', label: 'Default' },
                { value: 'strong', label: 'Strong' },
              ]}
            />
          </div>

          {/* Interface Font */}
          <div
            className="p-4 flex flex-wrap items-center justify-between gap-3"
            style={{ borderColor: 'var(--border-muted)' }}
          >
            <div className="min-w-0">
              <div className="font-semibold text-[12.5px]">Font</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Primary interface typeface used across chat and menus.
              </div>
            </div>
            <Combobox
              size="pill"
              align="end"
              className="shrink-0"
              ariaLabel="Interface font"
              value={prefs.uiFont}
              options={(Object.keys(UI_FONT_FAMILIES) as UiFontId[]).map((id) => ({
                value: id,
                label: UI_FONT_FAMILIES[id].label,
              }))}
              onChange={(v) => patchPrefs({ uiFont: v as UiFontId })}
            />
          </div>

          {/* Code Font (OpenCode / OpenChamber parity) */}
          <div
            className="p-4 flex flex-wrap items-center justify-between gap-3"
            style={{ borderColor: 'var(--border-muted)' }}
          >
            <div className="min-w-0">
              <div className="font-semibold text-[12.5px]">Code font</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Monospace typeface for code blocks, diffs, and terminal output.
              </div>
            </div>
            <Combobox
              size="pill"
              align="end"
              className="shrink-0"
              ariaLabel="Code font"
              value={prefs.codeFont}
              options={(Object.keys(CODE_FONT_FAMILIES) as CodeFontId[]).map((id) => ({
                value: id,
                label: CODE_FONT_FAMILIES[id].label,
              }))}
              onChange={(v) => patchPrefs({ codeFont: v as CodeFontId })}
            />
          </div>

          {/* Font size */}
          <div
            className="p-4 flex flex-wrap items-center justify-between gap-3"
            style={{ borderColor: 'var(--border-muted)' }}
          >
            <div className="min-w-0">
              <div className="font-semibold text-[12.5px]">Font size</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Reading scale for chat messages and code blocks.
              </div>
            </div>
            <Combobox
              size="pill"
              align="end"
              className="shrink-0"
              ariaLabel="Font size"
              value={String(prefs.fontSizePx)}
              options={[
                { value: '12', label: '12px' },
                { value: '13', label: '13px' },
                { value: '14', label: '14px' },
                { value: '15', label: '15px' },
                { value: '16', label: '16px' },
              ]}
              onChange={(v) => patchPrefs({ fontSizePx: Number(v) || 14 })}
            />
          </div>
        </div>
      </section>

      <section>
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-[13px]">Custom themes</h3>
          <button type="button" className="px-3 py-1.5 border rounded-lg hover:bg-[var(--bg-hover)]"
            onClick={() => setCreatingTheme(true)}>New theme</button>
        </div>
        <p className="text-[var(--text-muted)] mt-1">Describe a theme in chat with /theme, then save the preview here. For example, try /theme animated SVG of glowing jellyfish over a deep ocean. You can also import a local image or video.</p>
        <div className="grid gap-x-3 sm:grid-cols-2">
          {creatingTheme && <ThemeCard theme={{ name: 'My theme', mode: 'dark', bg: '#121522', fg: '#f1f3fc', accent: '#9ab1ff' }}
            onClose={() => setCreatingTheme(false)} />}
          {prefs.savedThemes.map(theme => <ThemeCard key={theme.mode + theme.name} theme={theme} saved />)}
        </div>
      </section>

      {/* Dark Theme Presets & Overrides */}
      <ThemeModeCard
        title="Dark Theme"
        mode="dark"
        presets={DARK_THEME_PRESETS}
        presetId={prefs.darkPreset}
        customBg={prefs.darkBg}
        customFg={prefs.darkFg}
        customAccent={prefs.darkAccent}
        onSelectPreset={(darkPreset) =>
          patchPrefs({
            darkPreset,
            darkCustom: null,
            darkBg: '',
            darkFg: '',
            darkAccent: '',
            ...(prefs.themeMode === 'light' ? { themeMode: 'dark' } : {}),
          })
        }
        onChangeBg={(darkBg) => patchPrefs({ darkBg })}
        onChangeFg={(darkFg) => patchPrefs({ darkFg })}
        onChangeAccent={(darkAccent) => patchPrefs({ darkAccent })}
        onReset={() =>
          patchPrefs({ darkCustom: null, darkPreset: 'default-dark', darkBg: '', darkFg: '', darkAccent: '' })
        }
      />

      {/* Light Theme Presets & Overrides */}
      <ThemeModeCard
        title="Light Theme"
        mode="light"
        presets={LIGHT_THEME_PRESETS}
        presetId={prefs.lightPreset}
        customBg={prefs.lightBg}
        customFg={prefs.lightFg}
        customAccent={prefs.lightAccent}
        onSelectPreset={(lightPreset) =>
          patchPrefs({
            lightPreset,
            lightCustom: null,
            lightBg: '',
            lightFg: '',
            lightAccent: '',
            ...(prefs.themeMode === 'dark' ? { themeMode: 'light' } : {}),
          })
        }
        onChangeBg={(lightBg) => patchPrefs({ lightBg })}
        onChangeFg={(lightFg) => patchPrefs({ lightFg })}
        onChangeAccent={(lightAccent) => patchPrefs({ lightAccent })}
        onReset={() =>
          patchPrefs({ lightCustom: null, lightPreset: 'default-light', lightBg: '', lightFg: '', lightAccent: '' })
        }
      />

      {/* Chat Layout & Motion */}
      <section className="space-y-2">
        <div className="text-[13px] font-semibold tracking-tight px-0.5" style={{ color: 'var(--text)' }}>
          Chat Layout
        </div>
        <div
          className="rounded-xl border divide-y"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
        >
          <div
            className="p-4 flex flex-wrap items-center justify-between gap-3"
            style={{ borderColor: 'var(--border-muted)' }}
          >
            <div className="min-w-0">
              <div className="font-semibold text-[12.5px]">Chat width</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Control the maximum reading width of messages and composer on wide screens.
              </div>
            </div>
            <Segmented<ChatWidthMode>
              ariaLabel="Chat width"
              value={prefs.chatWidth}
              onChange={(chatWidth) => patchPrefs({ chatWidth })}
              options={[
                { value: 'default', label: 'Default' },
                { value: 'wider', label: 'Wider' },
                { value: 'full', label: 'Full' },
              ]}
            />
          </div>

          <div
            className="p-4 flex flex-wrap items-center justify-between gap-3"
            style={{ borderColor: 'var(--border-muted)' }}
          >
            <div className="min-w-0">
              <div className="font-semibold text-[12.5px]">Time format</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Display message timestamps in 12-hour, 24-hour, or system locale format.
              </div>
            </div>
            <Segmented<TimeFormatMode>
              ariaLabel="Time format"
              value={prefs.timeFormat}
              onChange={(timeFormat) => patchPrefs({ timeFormat })}
              options={[
                { value: 'system', label: 'System' },
                { value: '12h', label: '12h' },
                { value: '24h', label: '24h' },
              ]}
            />
          </div>

          <div
            className="p-4 flex flex-wrap items-center justify-between gap-3"
            style={{ borderColor: 'var(--border-muted)' }}
          >
            <div className="min-w-0">
              <div className="font-semibold text-[12.5px]">Reduce motion</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Minimize UI transitions and animated effects across panels and chat.
              </div>
            </div>
            <Segmented<ReduceMotionMode>
              ariaLabel="Reduce motion"
              value={prefs.reduceMotion}
              onChange={(reduceMotion) => patchPrefs({ reduceMotion })}
              options={[
                { value: 'system', label: 'System' },
                { value: 'off', label: 'Off' },
                { value: 'on', label: 'On' },
              ]}
            />
          </div>
        </div>
      </section>
    </div>
  );
}
