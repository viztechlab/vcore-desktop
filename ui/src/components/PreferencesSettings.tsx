import { PerformanceSettings } from './PerformanceSettings';
import { useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { Switch } from './ui/Switch';
import { Combobox } from './ui/Combobox';
import { isTauriDesktop, tauriBridge } from '../lib/tauri';
import {
  resetPreferences,
  usePreferences,
  type ConversationStepsMode,
  type DiffLayoutMode,
  type FollowUpBehavior,
  type SendShortcutMode,
} from '../lib/preferences';
import type { ExecMode, PermMode } from '../lib/ui-state';

function ChipGroup<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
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
            className="h-6 px-2.5 rounded-full text-[11px] font-medium transition-colors"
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

export function PreferencesSettings() {
  const [prefs, patchPrefs] = usePreferences();
  const inTauri = isTauriDesktop();

  const [launchAtLogin, setLaunchAtLogin] = useState(false);
  const [closeToTray, setCloseToTray] = useState(false);
  const [keepScreenActive, setKeepScreenActive] = useState(false);
  const [desktopPrefErr, setDesktopPrefErr] = useState<string | null>(null);

  useEffect(() => {
    if (!inTauri) return;
    void tauriBridge.getLaunchAtLogin().then((v) => {
      if (typeof v === 'boolean') setLaunchAtLogin(v);
    }).catch(() => {});
    void tauriBridge.getCloseToTray().then((v) => {
      if (typeof v === 'boolean') setCloseToTray(v);
    }).catch(() => {});
    void tauriBridge.getKeepScreenActive().then((v) => {
      if (typeof v === 'boolean') setKeepScreenActive(v);
    }).catch(() => {});
  }, [inTauri]);

  return (
    <div className="space-y-6 text-xs">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold tracking-tight">General</h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            Configure desktop behavior, conversation steps, chat composer defaults, and workspace preferences.
          </p>
        </div>
        <button
          type="button"
          onClick={() => resetPreferences()}
          className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1.5 text-[11px] font-medium shrink-0 transition-colors hover:bg-[var(--bg-hover)]"
          style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
          title="Reset all general and appearance preferences to defaults"
        >
          <RotateCcw size={12} /> Reset defaults
        </button>
      </div>

      {/* 1. Desktop & System */}
      <section className="space-y-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider px-0.5" style={{ color: 'var(--text-dim)' }}>
          Desktop &amp; System
        </div>
        <div className="rounded-xl border divide-y" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
          <div className="p-4 flex items-center justify-between gap-4" style={{ borderColor: 'var(--border-muted)' }}>
            <div className="min-w-0">
              <div className="font-semibold">Start with Windows</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Launch VCORE Cowork Desktop automatically when you sign in to Windows.
              </div>
            </div>
            <Switch
              checked={launchAtLogin}
              disabled={!inTauri}
              ariaLabel="Start with Windows"
              onCheckedChange={async (checked) => {
                setDesktopPrefErr(null);
                try {
                  const res = await tauriBridge.setLaunchAtLogin(checked);
                  setLaunchAtLogin(Boolean(res));
                } catch (e) {
                  setDesktopPrefErr(String(e));
                }
              }}
            />
          </div>

          <div className="p-4 flex items-center justify-between gap-4" style={{ borderColor: 'var(--border-muted)' }}>
            <div className="min-w-0">
              <div className="font-semibold">Minimize to system tray on close</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Keep VCORE Cowork running in the background when you click Close (click the tray icon to reopen, or right-click &rarr; Quit to exit).
              </div>
            </div>
            <Switch
              checked={closeToTray}
              disabled={!inTauri}
              ariaLabel="Minimize to system tray on close"
              onCheckedChange={async (checked) => {
                setDesktopPrefErr(null);
                try {
                  const res = await tauriBridge.setCloseToTray(checked);
                  setCloseToTray(Boolean(res));
                } catch (e) {
                  setDesktopPrefErr(String(e));
                }
              }}
            />
          </div>

          <div className="p-4 flex items-center justify-between gap-4" style={{ borderColor: 'var(--border-muted)' }}>
            <div className="min-w-0">
              <div className="font-semibold">Keep screen active</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Prevent this computer&apos;s display from sleeping while VCORE Cowork Desktop is running.
              </div>
            </div>
            <Switch
              checked={keepScreenActive}
              disabled={!inTauri}
              ariaLabel="Keep screen active"
              onCheckedChange={async (checked) => {
                setDesktopPrefErr(null);
                try {
                  const res = await tauriBridge.setKeepScreenActive(checked);
                  setKeepScreenActive(Boolean(res));
                } catch (e) {
                  setDesktopPrefErr(String(e));
                }
              }}
            />
          </div>

          {!inTauri && (
            <div className="px-4 py-2 text-[11px]" style={{ color: 'var(--text-dim)', borderColor: 'var(--border-muted)' }}>
              Desktop startup, tray, and screen-awake controls are only available inside the VCORE Cowork Desktop app.
            </div>
          )}
          {desktopPrefErr && (
            <div className="px-4 py-2 text-[11px]" style={{ color: 'var(--error)', borderColor: 'var(--border-muted)' }} role="alert">
              {desktopPrefErr}
            </div>
          )}
        </div>
      </section>

      <PerformanceSettings />
      {/* 2. Chat & Composer */}
      <section className="space-y-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider px-0.5" style={{ color: 'var(--text-dim)' }}>
          Chat &amp; Composer
        </div>
        <div className="rounded-xl border divide-y" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
          <div className="p-4 flex flex-wrap items-center justify-between gap-3" style={{ borderColor: 'var(--border-muted)' }}>
            <div className="min-w-0">
              <div className="font-semibold">Conversation steps</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Default keeps details collapsed. Verbose opens live steps and running commands automatically.
              </div>
            </div>
            <ChipGroup<ConversationStepsMode>
              ariaLabel="Conversation steps"
              value={prefs.conversationSteps}
              onChange={(conversationSteps) =>
                patchPrefs({
                  conversationSteps,
                  expandThinkingWhileStreaming: conversationSteps === 'verbose',
                })
              }
              options={[
                { value: 'default', label: 'Default' },
                { value: 'verbose', label: 'Verbose' },
              ]}
            />
          </div>

          <div className="p-4 flex flex-wrap items-center justify-between gap-3" style={{ borderColor: 'var(--border-muted)' }}>
            <div className="min-w-0">
              <div className="font-semibold">Send message with</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Choose whether Enter sends immediately or Ctrl+Enter sends while Enter inserts a newline.
              </div>
            </div>
            <ChipGroup<SendShortcutMode>
              ariaLabel="Send message with"
              value={prefs.sendShortcut}
              onChange={(sendShortcut) => patchPrefs({ sendShortcut })}
              options={[
                { value: 'enter', label: 'Enter' },
                { value: 'ctrl-enter', label: 'Ctrl+Enter' },
              ]}
            />
          </div>

          <div className="p-4 flex flex-wrap items-center justify-between gap-3" style={{ borderColor: 'var(--border-muted)' }}>
            <div className="min-w-0">
              <div className="font-semibold">Default execution mode</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Mode applied when starting a new conversation.
              </div>
            </div>
            <Combobox
              size="pill"
              align="end"
              className="shrink-0"
              ariaLabel="Default execution mode"
              value={prefs.defaultExecMode}
              onChange={(v) => patchPrefs({ defaultExecMode: v as ExecMode })}
              options={[
                { value: 'agent', label: 'Agent', sublabel: 'Run tools & edit files' },
                { value: 'plan', label: 'Plan', sublabel: 'Plan before acting' },
                { value: 'ask', label: 'Ask', sublabel: 'Chat without edits' },
              ]}
            />
          </div>

          <div className="p-4 flex flex-wrap items-center justify-between gap-3" style={{ borderColor: 'var(--border-muted)' }}>
            <div className="min-w-0">
              <div className="font-semibold">Default permission mode</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Tool approval policy for newly created conversations.
              </div>
            </div>
            <Combobox
              size="pill"
              align="end"
              className="shrink-0"
              ariaLabel="Default permission mode"
              value={prefs.defaultPermMode}
              onChange={(v) => patchPrefs({ defaultPermMode: v as PermMode })}
              options={[
                { value: 'auto', label: 'Auto (Recommended)', sublabel: 'Allow safe edits & commands; ask on destructive actions' },
                { value: 'allow', label: 'Allow all (Turbo)', sublabel: 'Auto-approve all tools & commands without asking' },
                { value: 'ask', label: 'Ask perms', sublabel: 'Confirm before every write or shell command' },
                { value: 'deny-readonly', label: 'Read-only', sublabel: 'Block write & shell tools' },
              ]}
            />
          </div>

          <div className="p-4 flex flex-wrap items-center justify-between gap-3" style={{ borderColor: 'var(--border-muted)' }}>
            <div className="min-w-0">
              <div className="font-semibold">Follow-up while assistant is working</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Queue waits for the current reply to finish; Steer interrupts and sends immediately.
              </div>
            </div>
            <ChipGroup<FollowUpBehavior>
              ariaLabel="Follow-up behavior"
              value={prefs.followUpBehavior}
              onChange={(followUpBehavior) => patchPrefs({ followUpBehavior })}
              options={[
                { value: 'queue', label: 'Queue' },
                { value: 'steer', label: 'Steer' },
              ]}
            />
          </div>

          <div className="p-4 flex items-center justify-between gap-4" style={{ borderColor: 'var(--border-muted)' }}>
            <div className="min-w-0">
              <div className="font-semibold">Show thinking blocks</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Display model reasoning traces above assistant replies when available.
              </div>
            </div>
            <Switch
              checked={prefs.showThinkingBlocks}
              ariaLabel="Show thinking blocks"
              onCheckedChange={(showThinkingBlocks) => patchPrefs({ showThinkingBlocks })}
            />
          </div>

          {prefs.showThinkingBlocks && (
            <div className="p-4 pl-7 flex items-center justify-between gap-4" style={{ borderColor: 'var(--border-muted)' }}>
              <div className="min-w-0">
                <div className="font-semibold">Auto-expand thinking while streaming</div>
                <div style={{ color: 'var(--text-muted)' }}>
                  Automatically open the thinking block while the assistant is actively reasoning.
                </div>
              </div>
              <Switch
                checked={prefs.expandThinkingWhileStreaming}
                ariaLabel="Auto-expand thinking while streaming"
                onCheckedChange={(expandThinkingWhileStreaming) => patchPrefs({ expandThinkingWhileStreaming })}
              />
            </div>
          )}

          <div className="p-4 flex items-center justify-between gap-4" style={{ borderColor: 'var(--border-muted)' }}>
            <div className="min-w-0">
              <div className="font-semibold">Wrap long lines in code blocks</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Soft-wrap code blocks in chat messages instead of horizontal scrolling.
              </div>
            </div>
            <Switch
              checked={prefs.codeBlockWrap}
              ariaLabel="Wrap long lines in code blocks"
              onCheckedChange={(codeBlockWrap) => patchPrefs({ codeBlockWrap })}
            />
          </div>

          <div className="p-4 flex items-center justify-between gap-4" style={{ borderColor: 'var(--border-muted)' }}>
            <div className="min-w-0">
              <div className="font-semibold">Spellcheck in composer</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Underline spelling mistakes while typing in the chat input.
              </div>
            </div>
            <Switch
              checked={prefs.composerSpellcheck}
              ariaLabel="Spellcheck in composer"
              onCheckedChange={(composerSpellcheck) => patchPrefs({ composerSpellcheck })}
            />
          </div>
        </div>
      </section>

      {/* 3. Workspace & Files */}
      <section className="space-y-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider px-0.5" style={{ color: 'var(--text-dim)' }}>
          Workspace &amp; Files
        </div>
        <div className="rounded-xl border divide-y" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
          <div className="p-4 flex items-center justify-between gap-4" style={{ borderColor: 'var(--border-muted)' }}>
            <div className="min-w-0">
              <div className="font-semibold">Show hidden files (dotfiles)</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Display hidden files and folders such as .env and .github by default in the Explorer.
              </div>
            </div>
            <Switch
              checked={prefs.showHiddenFiles}
              ariaLabel="Show hidden files"
              onCheckedChange={(showHiddenFiles) => patchPrefs({ showHiddenFiles })}
            />
          </div>

          <div className="p-4 flex flex-wrap items-center justify-between gap-3" style={{ borderColor: 'var(--border-muted)' }}>
            <div className="min-w-0">
              <div className="font-semibold">Diff view layout</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Choose how file diffs open in change cards and the diff viewer.
              </div>
            </div>
            <ChipGroup<DiffLayoutMode>
              ariaLabel="Diff view layout"
              value={prefs.diffLayout}
              onChange={(diffLayout) => patchPrefs({ diffLayout })}
              options={[
                { value: 'auto', label: 'Auto' },
                { value: 'inline', label: 'Inline' },
                { value: 'side-by-side', label: 'Side-by-side' },
              ]}
            />
          </div>

          <div className="p-4 flex items-center justify-between gap-4" style={{ borderColor: 'var(--border-muted)' }}>
            <div className="min-w-0">
              <div className="font-semibold">Keep right panel state across chats</div>
              <div style={{ color: 'var(--text-muted)' }}>
                Share the right context panel open state and active tab when switching conversations instead of restoring per-chat state.
              </div>
            </div>
            <Switch
              checked={prefs.sharedRightPanel}
              ariaLabel="Keep right panel state across chats"
              onCheckedChange={(sharedRightPanel) => patchPrefs({ sharedRightPanel })}
            />
          </div>
        </div>
      </section>
    </div>
  );
}
