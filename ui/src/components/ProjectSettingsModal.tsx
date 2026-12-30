import {
  Check,
  Folder,
  FolderPlus,
  Loader2,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import { vcoreApi, type AssistantDto, type ProjectDto, type UpsertProjectPayload } from '../lib/api';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { ProjectFolderPicker, projectPath, useWorkspaceMachines } from './ProjectFolderPicker';
import { Combobox, type ComboboxOption } from './ui/Combobox';

const PROJECT_COLORS = [
  '#b4764f',
  '#b69448',
  '#2f8ea8',
  '#3e9b5c',
  '#c4566a',
  '#8c63c9',
  '#4e74d9',
  '#6356b8',
];

const PERMISSION_OPTIONS: ComboboxOption[] = [
  { value: '', label: 'Use default', sublabel: 'Follow global app preference' },
  { value: 'auto', label: 'Auto (Recommended)', sublabel: 'Allow safe edits & commands; ask on destructive actions' },
  { value: 'allow', label: 'Allow all (Turbo)', sublabel: 'Approve all tool requests without asking' },
  { value: 'ask', label: 'Ask before actions', sublabel: 'Prompt for approval on write & shell calls' },
  { value: 'deny-readonly', label: 'Read-only', sublabel: 'Block edits and write commands' },
];

async function readIconAsDataUrl(file: File): Promise<string> {
  if (file.type === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg')) {
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener('error', () => reject(new Error('Failed to read SVG file.')));
      reader.addEventListener('load', () => resolve(String(reader.result || '')));
      reader.readAsDataURL(file);
    });
  }
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('error', () => reject(new Error('Failed to read image file.')));
    reader.addEventListener('load', () => {
      const raw = String(reader.result || '');
      const img = new Image();
      img.addEventListener('error', () => resolve(raw));
      img.addEventListener('load', () => {
        const size = 128;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(raw);
          return;
        }
        const scale = Math.min(size / img.width, size / img.height);
        const w = Math.round(img.width * scale);
        const h = Math.round(img.height * scale);
        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(img, Math.round((size - w) / 2), Math.round((size - h) / 2), w, h);
        resolve(canvas.toDataURL('image/png'));
      });
      img.src = raw;
    });
    reader.readAsDataURL(file);
  });
}

function baseNameOf(p: string): string {
  return p.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || p;
}

export interface ProjectSettingsModalProps {
  open: boolean;
  /** `null` creates a new project; passing a `ProjectDto` edits it. */
  project: ProjectDto | null;
  assistants: AssistantDto[];
  onClose: () => void;
  onSave: (payload: UpsertProjectPayload, existingId?: string) => Promise<void>;
  onDetected?: (updated: ProjectDto) => void;
}

export function ProjectSettingsModal({
  open,
  project,
  assistants,
  onClose,
  onSave,
  onDetected,
}: ProjectSettingsModalProps) {
  const [name, setName] = useState('');
  const [color, setColor] = useState<string | null>(null);
  const [iconUrl, setIconUrl] = useState<string | null>(null);
  const [iconOverride, setIconOverride] = useState<string | null>(null);
  const [permMode, setPermMode] = useState('');
  const [assistantCode, setAssistantCode] = useState('');
  const [folders, setFolders] = useState<string[]>([]);
  const [defaultWs, setDefaultWs] = useState('');
  const projectSources = useWorkspaceMachines(open);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const closeSafe = useCallback(() => {
    if (!saving && !folderPickerOpen) onClose();
  }, [saving, folderPickerOpen, onClose]);
  const backdrop = useBackdropDismiss(closeSafe);

  const modalKey = `${open ? 1 : 0}|${project?.id ?? ''}`;
  const [prevModalKey, setPrevModalKey] = useState('');
  if (prevModalKey !== modalKey) {
    setPrevModalKey(modalKey);
    if (open) {
      if (project) {
        const initialFolders = Array.from(
          new Set(
            [
              ...(project.defaultWorkspaceKey ? [project.defaultWorkspaceKey] : []),
              ...(project.workspaceFolders ?? []),
            ].filter(Boolean),
          ),
        );
        setName(project.name || '');
        setColor(project.color || null);
        setIconUrl(project.iconUrl || null);
        setIconOverride(project.iconUrlOverride || null);
        setPermMode(project.defaultPermissionMode || '');
        setAssistantCode(project.defaultAssistantCode || '');
        setFolders(initialFolders);
        setDefaultWs(project.defaultWorkspaceKey || initialFolders[0] || '');
      } else {
        setName('');
        setColor(null);
        setIconUrl(null);
        setIconOverride(null);
        setPermMode('');
        setAssistantCode('');
        setFolders([]);
        setDefaultWs('');
      }
      setError(null);
      setDragOver(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving && !folderPickerOpen) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, saving, folderPickerOpen, onClose]);

  if (!open) return null;

  const effectiveIcon = iconOverride || iconUrl || null;
  const activeDefault = defaultWs || folders[0] || '';
  const assistantOptions: ComboboxOption[] = [
    { value: '', label: 'Use default', sublabel: 'Follow active/default assistant' },
    ...assistants
      .filter((a) => a.isActive !== false)
      .map((a) => ({
        value: a.code,
        label: a.name,
        sublabel: `@${a.code}`,
        avatar: a.avatar || undefined,
        badge: a.category || undefined,
      })),
  ];

  async function handleIconFile(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith('image/') && !/\.(svg|png|ico|webp|jpg|jpeg)$/i.test(file.name)) {
      setError('Please pick an image file (PNG, SVG, JPG, WebP, or ICO).');
      return;
    }
    try {
      const dataUrl = await readIconAsDataUrl(file);
      setIconOverride(dataUrl);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load icon.');
    }
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragOver(false);
    void handleIconFile(e.dataTransfer.files?.[0]);
  }

  async function handleDetectIcon() {
    if (!project || detecting) return;
    setDetecting(true);
    setError(null);
    try {
      const updated = await vcoreApi.detectProjectIcon(project.id);
      setIconUrl(updated.iconUrl || null);
      if (updated.iconUrl) {
        setIconOverride(null);
      } else {
        setError('No icon file found in this project folder. Keeping folder icon.');
      }
      onDetected?.(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to detect project icon.');
    } finally {
      setDetecting(false);
    }
  }

  async function submit() {
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Project name is required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(
        {
          name: trimmed,
          color: color ?? null,
          iconUrl: iconUrl ?? null,
          iconUrlOverride: iconOverride ?? null,
          defaultPermissionMode: (permMode || null) as UpsertProjectPayload['defaultPermissionMode'],
          defaultAssistantCode: assistantCode || null,
          defaultWorkspaceKey: activeDefault || '',
          workspaceFolders: folders,
        },
        project?.id,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save project.');
    } finally {
      setSaving(false);
    }
  }

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[9992] flex items-center justify-center p-4"
        style={{ background: 'rgba(0,0,0,0.58)', backdropFilter: 'blur(4px)' }}
        {...backdrop}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={project ? 'Project settings' : 'New project'}
          className="w-full max-w-xl max-h-[88vh] rounded-2xl border shadow-2xl overflow-hidden flex flex-col text-xs"
          style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
        >
          {/* Header */}
          <div
            className="px-5 py-4 border-b flex items-center justify-between gap-3 shrink-0"
            style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
          >
            <div className="flex items-center gap-3 min-w-0">
              <div
                className="w-9 h-9 rounded-lg border flex items-center justify-center overflow-hidden shrink-0"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--bg)' }}
              >
                {effectiveIcon ? (
                  <img src={effectiveIcon} alt="" className="w-full h-full object-contain p-0.5" />
                ) : (
                  <Folder size={18} style={{ color: color || 'var(--text-muted)' }} />
                )}
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold truncate">
                  {project ? name.trim() || project.name : 'New project'}
                </h2>
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {project ? 'General project settings & workspace folders' : 'Organize chats, folders, and defaults'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={closeSafe}
              className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] shrink-0"
              style={{ color: 'var(--text-muted)' }}
              aria-label="Close"
            >
              <X size={15} />
            </button>
          </div>

          {/* Body (OpenCode row layout) */}
          <div className="p-5 space-y-0 overflow-y-auto flex-1 min-h-0 divide-y" style={{ borderColor: 'var(--border-muted)' }}>
            {/* Project name */}
            <div className="pb-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="min-w-0">
                <div className="font-medium text-xs">Project name</div>
                <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  The name shown for this project across VCORE Desktop.
                </div>
              </div>
              <input
                autoFocus
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !saving) void submit();
                }}
                placeholder="e.g. VCORE Desktop"
                className="sm:w-60 h-8 px-2.5 rounded-lg border outline-none text-xs shrink-0"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
              />
            </div>

            {/* Icon */}
            <div
              className="py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={onDrop}
            >
              <div className="min-w-0">
                <div className="font-medium text-xs">Icon</div>
                <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  Recommended: 128×128px. Click or drag to upload. Falls back to the folder icon when unset.
                </div>
                <div className="flex flex-wrap items-center gap-1.5 mt-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="h-7 px-2.5 rounded-lg border text-[11px] inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                    style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                  >
                    <Upload size={11} /> Upload
                  </button>
                  {project && (
                    <button
                      type="button"
                      disabled={detecting || !folders.some(folder => !folder.startsWith('remote:'))}
                      onClick={() => void handleDetectIcon()}
                      className="h-7 px-2.5 rounded-lg border text-[11px] inline-flex items-center gap-1 hover:bg-[var(--bg-hover)] disabled:opacity-40"
                      style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                      title="Scan local project folders for an app icon, favicon, or logo"
                    >
                      {detecting ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
                      Auto-detect
                    </button>
                  )}
                  {effectiveIcon && (
                    <button
                      type="button"
                      onClick={() => {
                        setIconOverride(null);
                        setIconUrl(null);
                      }}
                      className="h-7 px-2.5 rounded-lg border text-[11px] inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                    >
                      <RotateCcw size={11} /> Use folder icon
                    </button>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="Click or drag an image to set project icon"
                className="w-12 h-12 rounded-xl border flex items-center justify-center overflow-hidden shrink-0 transition-all cursor-pointer"
                style={{
                  borderColor: dragOver ? 'var(--input-border-focus)' : 'var(--border-strong)',
                  background: dragOver ? 'var(--bg-active)' : 'var(--bg-subtle)',
                }}
              >
                {effectiveIcon ? (
                  <img src={effectiveIcon} alt="" className="w-full h-full object-contain p-1" />
                ) : (
                  <Folder size={22} style={{ color: color || 'var(--text-muted)' }} />
                )}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,.svg,.ico"
                className="hidden"
                onChange={(e) => {
                  void handleIconFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </div>

            {/* Color */}
            <div className="py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="min-w-0">
                <div className="font-medium text-xs">Color</div>
                <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  Used for the folder icon when no custom image is set.
                </div>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                <button
                  type="button"
                  onClick={() => setColor(null)}
                  title="Default neutral folder color"
                  className="w-6 h-6 rounded-md border flex items-center justify-center text-[10px] cursor-pointer"
                  style={{
                    borderColor: color === null ? 'var(--text)' : 'var(--border-strong)',
                    background: 'var(--bg-subtle)',
                    color: 'var(--text-muted)',
                  }}
                >
                  {color === null ? <Check size={12} /> : <Folder size={11} />}
                </button>
                {PROJECT_COLORS.map((c) => {
                  const active = color === c;
                  return (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setColor(c)}
                      title={c}
                      aria-label={`Color ${c}`}
                      className="w-6 h-6 rounded-md flex items-center justify-center cursor-pointer transition-transform"
                      style={{
                        background: c,
                        boxShadow: active ? '0 0 0 2px var(--bg-popover), 0 0 0 3.5px var(--text)' : 'none',
                      }}
                    >
                      {active && <Check size={12} style={{ color: '#fff' }} strokeWidth={3} />}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Default permissions */}
            <div className="py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="min-w-0">
                <div className="font-medium text-xs">Auto-accept permissions</div>
                <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  Default permission mode for new chats started in this project.
                </div>
              </div>
              <Combobox
                className="sm:w-52 shrink-0"
                value={permMode}
                options={PERMISSION_OPTIONS}
                onChange={setPermMode}
                size="md"
                ariaLabel="Default permission mode"
              />
            </div>

            {/* Default assistant */}
            <div className="py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="min-w-0">
                <div className="font-medium text-xs">Default assistant</div>
                <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  Optional assistant pre-selected for new chats in this project.
                </div>
              </div>
              <Combobox
                className="sm:w-52 shrink-0"
                value={assistantCode}
                options={assistantOptions}
                onChange={setAssistantCode}
                searchable
                searchPlaceholder="Search assistants…"
                size="md"
                ariaLabel="Default assistant"
              />
            </div>

            {/* Workspace folders (multi-folder kept!) */}
            <div className="pt-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="font-medium text-xs">Workspace folders ({folders.length})</div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    Add local or remote folders. New chats start in the default folder.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setFolderPickerOpen(true)}
                  className="h-7 px-2.5 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 hover:bg-[var(--bg-hover)] shrink-0"
                  style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                >
                  <FolderPlus size={12} /> Add folder…
                </button>
              </div>

              {folders.length === 0 ? (
                <div
                  className="rounded-xl border border-dashed p-3.5 text-center"
                  style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
                >
                  <div style={{ color: 'var(--text-muted)' }}>No folders added yet</div>
                  <div className="text-[10.5px] mt-0.5" style={{ color: 'var(--text-dim)' }}>
                    Add one or more workspace folders for this project.
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5 max-h-44 overflow-y-auto pr-0.5">
                  {folders.map((folderPath) => {
                    const isDefault = activeDefault === folderPath;
                    return (
                      <div
                        key={folderPath}
                        className="flex items-center gap-2 px-2.5 py-2 rounded-xl border"
                        style={{
                          borderColor: isDefault ? 'var(--accent)' : 'var(--border)',
                          background: isDefault ? 'var(--accent-soft)' : 'var(--bg)',
                        }}
                      >
                        <Folder
                          size={14}
                          className="shrink-0"
                          style={{ color: isDefault ? color || 'var(--accent)' : 'var(--text-muted)' }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium">{baseNameOf(folderPath)}</div>
                          <div className="truncate text-[10px] font-mono" style={{ color: 'var(--text-dim)' }}>
                            {projectPath(folderPath, projectSources.machines)}
                          </div>
                        </div>
                        {isDefault ? (
                          <span
                            className="px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0"
                            style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                          >
                            Default
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="px-2 py-0.5 rounded-md border text-[10px] hover:bg-[var(--bg-hover)] shrink-0"
                            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                            onClick={() => setDefaultWs(folderPath)}
                          >
                            Set default
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const next = folders.filter((f) => f !== folderPath);
                            setFolders(next);
                            if (defaultWs === folderPath) setDefaultWs(next[0] || '');
                          }}
                          className="p-1 rounded hover:bg-[var(--bg-hover)] shrink-0"
                          style={{ color: 'var(--text-dim)' }}
                          title="Remove folder"
                          aria-label="Remove folder"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {error && (
              <div className="pt-3 text-[11px]" style={{ color: 'var(--error)' }}>
                {error}
              </div>
            )}
          </div>

          {/* Footer */}
          <div
            className="px-5 py-3 border-t flex items-center justify-end gap-2 shrink-0"
            style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
          >
            <button
              type="button"
              onClick={closeSafe}
              disabled={saving}
              className="h-8 px-3.5 rounded-lg border text-xs font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"
              style={{ borderColor: 'var(--border)' }}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void submit()}
              disabled={saving}
              className="h-8 px-4 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            >
              {saving && <Loader2 size={12} className="animate-spin" />}
              {project ? 'Save changes' : 'Create project'}
            </button>
          </div>
        </div>
      </div>

      {folderPickerOpen && (
        <ProjectFolderPicker sources={projectSources}
          initialPath={activeDefault || undefined}
          onClose={() => setFolderPickerOpen(false)}
          onSelect={(selected) => {
            setFolderPickerOpen(false);
            if (!selected) return;
            setFolders((prev) => (prev.includes(selected) ? prev : [...prev, selected]));
            setDefaultWs((prev) => prev || selected);
          }}
        />
      )}
    </>,
    document.body,
  );
}
