import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import {
  ChevronDown, ChevronRight, Download, Eye, FileCode2, FilePlus, FileText, Folder, FolderOpen,
  FolderPlus, Image as ImageIcon, Loader2, Pencil, Plus, RefreshCw, Save, Trash2, Upload,
} from 'lucide-react';
import { getApiBase, req, vcoreApi } from '../lib/api';
import { saveUrlDownload } from '../lib/downloads';
import { Markdown } from './ChatMarkdown';
import { ConfirmDialog } from './ConfirmDialog';

interface SkillFileEntry {
  name: string;
  type: 'file' | 'dir';
  size?: number | null;
}

interface SkillFilesSectionProps {
  skillId: string;
  readOnly?: boolean;
  onChanged?: () => void;
}

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif']);

function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

function parentDir(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? '' : path.slice(0, i);
}

function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i === -1 ? '' : name.slice(i + 1).toLowerCase();
}

function isImage(name: string): boolean {
  return IMAGE_EXTS.has(extOf(name));
}

function isMarkdown(name: string): boolean {
  return extOf(name) === 'md';
}

function formatBytes(n?: number | null): string {
  if (n == null) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('error', () => reject(new Error(`Failed to read ${file.name}`)));
    reader.addEventListener('load', () => {
      const s = String(reader.result || '');
      const comma = s.indexOf(',');
      resolve(comma >= 0 ? s.slice(comma + 1) : s);
    });
    reader.readAsDataURL(file);
  });
}

export function SkillFilesSection({ skillId, readOnly, onChanged }: SkillFilesSectionProps) {
  const base = `/api/ai-cowork/skills/${skillId}/files`;
  const [tree, setTree] = useState<Record<string, SkillFileEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['']));
  const [loadingDir, setLoadingDir] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState('');
  const [savedContent, setSavedContent] = useState('');
  const [previewMode, setPreviewMode] = useState<'preview' | 'edit'>('preview');
  const [fileLoading, setFileLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [open, setOpen] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [newItem, setNewItem] = useState<{ kind: 'file' | 'dir'; dir: string; value: string } | null>(null);
  const [renaming, setRenaming] = useState<{ path: string; value: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{ path: string; type: 'file' | 'dir' } | null>(null);
  const [dragPath, setDragPath] = useState<string | null>(null);
  const [dragOverDir, setDragOverDir] = useState<string | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const uploadDirRef = useRef('');

  const loadDir = useCallback(async (dir: string) => {
    setLoadingDir(dir);
    setError(null);
    try {
      const res = await req<{ entries: SkillFileEntry[] }>(`${base}/list?path=${encodeURIComponent(dir)}`);
      setTree((prev) => ({ ...prev, [dir]: res.entries || [] }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load skill folder.');
    } finally {
      setLoadingDir(null);
    }
  }, [base]);

  const [prevSkillId, setPrevSkillId] = useState(skillId);
  if (prevSkillId !== skillId) {
    setPrevSkillId(skillId);
    setTree({});
    setExpanded(new Set(['']));
    setSelectedPath(null);
    setFileContent('');
    setSavedContent('');
    setError(null);
    setStatus(null);
  }

  useEffect(() => {
    const t = window.setTimeout(() => { void loadDir(''); }, 0);
    return () => window.clearTimeout(t);
  }, [skillId, loadDir]);

  async function openFile(path: string) {
    setSelectedPath(path);
    setError(null);
    setStatus(null);
    if (isImage(path)) {
      setFileContent('');
      setSavedContent('');
      setPreviewMode('preview');
      return;
    }
    setFileLoading(true);
    try {
      const res = await req<{ path: string; content: string }>(`${base}/read?path=${encodeURIComponent(path)}`);
      setFileContent(res.content);
      setSavedContent(res.content);
      setPreviewMode(isMarkdown(path) ? 'preview' : 'edit');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read file.');
    } finally {
      setFileLoading(false);
    }
  }

  async function handleSaveFile() {
    if (!selectedPath || readOnly) return;
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      await req(`${base}/write`, {
        method: 'POST',
        body: JSON.stringify({ path: selectedPath, content: fileContent }),
      });
      setSavedContent(fileContent);
      setStatus(`Saved ${selectedPath}`);
      void loadDir(parentDir(selectedPath));
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save file.');
    } finally {
      setSaving(false);
    }
  }

  async function handleUpload(files: File[]) {
    if (!files.length || readOnly) return;
    const dir = uploadDirRef.current;
    setUploading(true);
    setError(null);
    setStatus(null);
    try {
      const encoded = await Promise.all(
        files.map(async (f) => ({ name: f.name, data: await fileToBase64(f) })),
      );
      await vcoreApi.uploadSkillFiles(skillId, dir, encoded);
      await loadDir(dir);
      setStatus(`Uploaded ${files.length} file${files.length === 1 ? '' : 's'}`);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
      uploadDirRef.current = '';
      if (uploadInputRef.current) uploadInputRef.current.value = '';
    }
  }

  async function handleMove(from: string, toDir: string) {
    if (!from || readOnly) return;
    if (from === toDir || toDir.startsWith(`${from}/`)) return;
    const srcParent = parentDir(from);
    if (srcParent === toDir) return;
    setError(null);
    try {
      const res = await vcoreApi.moveSkillFile(skillId, from, toDir);
      await loadDir(srcParent);
      await loadDir(toDir);
      if (selectedPath === from) setSelectedPath(res.path);
      setStatus(`Moved to ${res.path}`);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Move failed.');
    } finally {
      setDragPath(null);
      setDragOverDir(null);
    }
  }

  async function submitNewItem() {
    if (!newItem) return;
    const trimmed = newItem.value.trim().replace(/^\/+|\/+$/g, '');
    if (!trimmed) {
      setNewItem(null);
      return;
    }
    const targetPath = joinPath(newItem.dir, trimmed);
    setError(null);
    try {
      if (newItem.kind === 'dir') {
        await req(`${base}/mkdir`, { method: 'POST', body: JSON.stringify({ path: targetPath }) });
      } else {
        await req(`${base}/write`, { method: 'POST', body: JSON.stringify({ path: targetPath, content: '' }) });
      }
      setExpanded((prev) => new Set([...prev, newItem.dir]));
      await loadDir(newItem.dir);
      if (newItem.kind === 'file') await openFile(targetPath);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create item.');
    } finally {
      setNewItem(null);
    }
  }

  async function submitRename() {
    if (!renaming) return;
    const nextName = renaming.value.trim();
    if (!nextName) {
      setRenaming(null);
      return;
    }
    const dir = parentDir(renaming.path);
    const to = joinPath(dir, nextName);
    setError(null);
    try {
      await req(`${base}/rename`, { method: 'POST', body: JSON.stringify({ path: renaming.path, to }) });
      await loadDir(dir);
      if (selectedPath === renaming.path) setSelectedPath(to);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rename failed.');
    } finally {
      setRenaming(null);
    }
  }

  function toggleDir(dir: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) next.delete(dir);
      else {
        next.add(dir);
        if (!tree[dir]) void loadDir(dir);
      }
      return next;
    });
  }

  function rawUrl(path: string): string {
    return `${getApiBase()}${base}/raw?path=${encodeURIComponent(path)}`;
  }

  function renderEntries(dir: string, depth: number) {
    const entries = tree[dir] || [];
    if (entries.length === 0 && loadingDir !== dir) {
      return (
        <div className="text-[11px] py-1" style={{ paddingLeft: 12 + depth * 14, color: 'var(--text-dim)' }}>
          (empty)
        </div>
      );
    }
    return entries.map((e) => {
      const fullPath = joinPath(dir, e.name);
      const isDir = e.type === 'dir';
      const isOpen = expanded.has(fullPath);
      const isSelected = selectedPath === fullPath;
      const isDropHere = isDir && dragOverDir === fullPath;

      return (
        <div
          key={fullPath}
          onDragOver={(ev: DragEvent<HTMLDivElement>) => {
            if (!isDir || !dragPath || readOnly) return;
            if (dragPath === fullPath || fullPath.startsWith(`${dragPath}/`)) return;
            ev.preventDefault();
            ev.stopPropagation();
            setDragOverDir(fullPath);
          }}
          onDrop={(ev: DragEvent<HTMLDivElement>) => {
            if (!isDir || !dragPath || readOnly) return;
            ev.preventDefault();
            ev.stopPropagation();
            void handleMove(dragPath, fullPath);
          }}
        >
          <div
            draggable={!readOnly}
            onDragStart={() => { if (!readOnly) setDragPath(fullPath); }}
            onDragEnd={() => { setDragPath(null); setDragOverDir(null); }}
            className="group flex items-center gap-1.5 pr-1.5 h-7 rounded-md cursor-pointer hover:bg-[var(--bg-hover)]"
            style={{
              paddingLeft: 8 + depth * 14,
              background: isDropHere ? 'var(--accent-soft)' : isSelected ? 'var(--bg-active)' : undefined,
              outline: isDropHere ? '1px solid var(--accent)' : undefined,
            }}
            onClick={() => (isDir ? toggleDir(fullPath) : void openFile(fullPath))}
          >
            {isDir ? (
              <>
                {isOpen ? <ChevronDown size={12} className="shrink-0 text-[var(--text-dim)]" /> : <ChevronRight size={12} className="shrink-0 text-[var(--text-dim)]" />}
                {isOpen ? <FolderOpen size={13} className="shrink-0 text-[var(--text-muted)]" /> : <Folder size={13} className="shrink-0 text-[var(--text-muted)]" />}
              </>
            ) : (
              <>
                <span className="w-3 shrink-0" />
                {isImage(e.name)
                  ? <ImageIcon size={13} className="shrink-0 text-[var(--text-muted)]" />
                  : e.name.endsWith('.md')
                    ? <FileText size={13} className="shrink-0 text-[var(--text-muted)]" />
                    : <FileCode2 size={13} className="shrink-0 text-[var(--text-muted)]" />}
              </>
            )}

            {renaming?.path === fullPath ? (
              <input
                autoFocus
                className="flex-1 min-w-0 h-5 px-1 rounded border text-[11px] outline-none"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                value={renaming.value}
                onClick={(ev) => ev.stopPropagation()}
                onChange={(ev) => setRenaming({ path: fullPath, value: ev.target.value })}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter') void submitRename();
                  if (ev.key === 'Escape') setRenaming(null);
                }}
                onBlur={() => void submitRename()}
              />
            ) : (
              <span className="flex-1 min-w-0 truncate text-[11px] font-mono">{e.name}</span>
            )}

            {!isDir && e.size != null && renaming?.path !== fullPath && (
              <span className="text-[10px] font-mono shrink-0 group-hover:hidden" style={{ color: 'var(--text-dim)' }}>
                {formatBytes(e.size)}
              </span>
            )}

            {!readOnly && renaming?.path !== fullPath && (
              <div className="hidden group-hover:flex items-center gap-0.5 shrink-0" onClick={(ev) => ev.stopPropagation()}>
                {isDir && (
                  <>
                    <button
                      type="button"
                      title="Upload into folder"
                      className="p-0.5 rounded hover:bg-[var(--bg-active)]"
                      onClick={() => {
                        uploadDirRef.current = fullPath;
                        uploadInputRef.current?.click();
                      }}
                    >
                      <Upload size={11} />
                    </button>
                    <button
                      type="button"
                      title="New folder inside"
                      className="p-0.5 rounded hover:bg-[var(--bg-active)]"
                      onClick={() => {
                        setExpanded((prev) => new Set([...prev, fullPath]));
                        setNewItem({ kind: 'dir', dir: fullPath, value: '' });
                      }}
                    >
                      <FolderPlus size={11} />
                    </button>
                    <button
                      type="button"
                      title="New file inside"
                      className="p-0.5 rounded hover:bg-[var(--bg-active)]"
                      onClick={() => {
                        setExpanded((prev) => new Set([...prev, fullPath]));
                        setNewItem({ kind: 'file', dir: fullPath, value: '' });
                      }}
                    >
                      <FilePlus size={11} />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  title="Rename"
                  className="p-0.5 rounded hover:bg-[var(--bg-active)]"
                  onClick={() => setRenaming({ path: fullPath, value: e.name })}
                >
                  <Pencil size={11} />
                </button>
                <button
                  type="button"
                  title="Delete"
                  className="p-0.5 rounded hover:bg-[var(--bg-active)]"
                  style={{ color: 'var(--error)' }}
                  onClick={() => setConfirmDelete({ path: fullPath, type: e.type })}
                >
                  <Trash2 size={11} />
                </button>
              </div>
            )}
          </div>

          {isDir && isOpen && renderEntries(fullPath, depth + 1)}
        </div>
      );
    });
  }

  const dirty = fileContent !== savedContent;
  const selectedIsImage = selectedPath ? isImage(selectedPath) : false;
  const selectedIsMd = selectedPath ? isMarkdown(selectedPath) : false;

  return (
    <div className="rounded-xl border overflow-hidden text-xs" style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}>
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => void handleUpload(Array.from(e.target.files ?? []))}
      />
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1.5 font-semibold text-[12.5px] bg-transparent border-0 p-0"
        >
          <ChevronDown size={14} className={`transition-transform ${open ? '' : '-rotate-90'}`} />
          <span>Skill files</span>
          {readOnly && (
            <span className="px-1.5 py-px rounded text-[10px] font-normal" style={{ background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }}>
              Read-only
            </span>
          )}
        </button>
        <div className="flex items-center gap-1">
          {!readOnly && (
            <>
              <button
                type="button"
                disabled={uploading}
                className="h-6 px-2 rounded border text-[11px] inline-flex items-center gap-1 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                style={{ borderColor: 'var(--border)' }}
                onClick={() => {
                  uploadDirRef.current = '';
                  uploadInputRef.current?.click();
                }}
              >
                {uploading ? <Loader2 size={11} className="animate-spin" /> : <Upload size={11} />}
                Upload
              </button>
              <button
                type="button"
                className="h-6 px-2 rounded border text-[11px] inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)' }}
                onClick={() => setNewItem({ kind: 'dir', dir: '', value: '' })}
              >
                <Folder size={11} /> Folder
              </button>
              <button
                type="button"
                className="h-6 px-2 rounded border text-[11px] inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)' }}
                onClick={() => setNewItem({ kind: 'file', dir: '', value: '' })}
              >
                <Plus size={11} /> File
              </button>
            </>
          )}
          <button
            type="button"
            className="h-6 w-6 rounded border inline-flex items-center justify-center hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border)' }}
            title="Refresh"
            onClick={() => void loadDir('')}
          >
            <RefreshCw size={11} className={loadingDir !== null ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {newItem && (
        <div className="flex items-center gap-2 px-3 py-2 border-b" style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)' }}>
          <span className="text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>
            New {newItem.kind === 'dir' ? 'folder' : 'file'} in /{newItem.dir || ''}:
          </span>
          <input
            autoFocus
            className="flex-1 h-6 px-2 rounded border text-[11px] font-mono outline-none"
            style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
            placeholder={newItem.kind === 'dir' ? 'references' : 'guide.md'}
            value={newItem.value}
            onChange={(e) => setNewItem({ ...newItem, value: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submitNewItem();
              if (e.key === 'Escape') setNewItem(null);
            }}
          />
          <button
            type="button"
            className="h-6 px-2.5 rounded text-[11px] font-medium"
            style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            onClick={() => void submitNewItem()}
          >
            Create
          </button>
          <button type="button" className="h-6 px-2 rounded border text-[11px]" style={{ borderColor: 'var(--border)' }} onClick={() => setNewItem(null)}>
            Cancel
          </button>
        </div>
      )}

      {error && (
        <div className="px-3 py-1.5 text-[11px] border-b" style={{ borderColor: 'var(--border)', color: 'var(--error)' }}>
          {error}
        </div>
      )}

      {open && (
        <div className="grid grid-cols-1 md:grid-cols-12 min-h-[240px]">
          <div
            className="md:col-span-5 p-2 border-b md:border-b-0 md:border-r max-h-80 overflow-y-auto"
            style={{
              borderColor: 'var(--border)',
              outline: dragOverDir === '' ? '1px solid var(--accent)' : undefined,
            }}
            onDragOver={(ev) => {
              if (!dragPath || readOnly) return;
              ev.preventDefault();
              setDragOverDir('');
            }}
            onDrop={(ev) => {
              if (!dragPath || readOnly) return;
              ev.preventDefault();
              void handleMove(dragPath, '');
            }}
          >
            {renderEntries('', 0)}
          </div>
          <div className="md:col-span-7 flex flex-col min-h-[240px]">
            {fileLoading ? (
              <div className="flex-1 flex items-center justify-center text-[var(--text-muted)]">
                <Loader2 size={15} className="animate-spin" />
              </div>
            ) : selectedPath ? (
              <>
                <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b" style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}>
                  <span className="font-mono text-[11px] truncate">
                    {selectedPath}{dirty ? ' •' : ''}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    {selectedIsMd && !selectedIsImage && (
                      <button
                        type="button"
                        onClick={() => setPreviewMode((m) => (m === 'preview' ? 'edit' : 'preview'))}
                        className="h-6 px-2 rounded border text-[10.5px] inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                        style={{ borderColor: 'var(--border)' }}
                      >
                        {previewMode === 'preview' ? <><Pencil size={10} /> Edit</> : <><Eye size={10} /> Preview</>}
                      </button>
                    )}
                    <button
                      type="button"
                      title="Download file"
                      onClick={() => void saveUrlDownload(rawUrl(selectedPath), selectedPath.split('/').pop() || 'file')}
                      className="h-6 w-6 rounded border inline-flex items-center justify-center hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <Download size={11} />
                    </button>
                    {!readOnly && !selectedIsImage && (
                      <button
                        type="button"
                        disabled={!dirty || saving}
                        onClick={() => void handleSaveFile()}
                        className="h-6 px-2.5 rounded text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-40"
                        style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                      >
                        {saving ? <Loader2 size={11} className="animate-spin" /> : <Save size={11} />}
                        <span>Save</span>
                      </button>
                    )}
                  </div>
                </div>
                {selectedIsImage ? (
                  <div className="flex-1 p-3 flex items-center justify-center overflow-auto max-h-80">
                    <img src={rawUrl(selectedPath)} alt={selectedPath} className="max-w-full max-h-72 rounded border" style={{ borderColor: 'var(--border)' }} />
                  </div>
                ) : selectedIsMd && previewMode === 'preview' ? (
                  <div className="flex-1 p-3 overflow-y-auto max-h-80 text-[12px]">
                    <Markdown content={fileContent} />
                  </div>
                ) : (
                  <textarea
                    readOnly={readOnly}
                    value={fileContent}
                    onChange={(e) => setFileContent(e.target.value)}
                    className="flex-1 w-full p-3 font-mono text-[11px] outline-none resize-none bg-transparent min-h-[200px]"
                    spellCheck={false}
                  />
                )}
                {status && (
                  <div className="px-3 py-1 text-[10px] border-t" style={{ borderColor: 'var(--border-muted)', color: 'var(--success)' }}>
                    {status}
                  </div>
                )}
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center p-4 text-center text-[11px]" style={{ color: 'var(--text-dim)' }}>
                Select a file to preview it.
              </div>
            )}
          </div>
        </div>
      )}

      {confirmDelete && (
        <ConfirmDialog
          variant="danger"
          title={`Delete ${confirmDelete.type === 'dir' ? 'folder' : 'file'}?`}
          message={
            <>
              Are you sure you want to delete <span className="font-mono font-semibold text-[var(--text)]">{confirmDelete.path}</span>?
            </>
          }
          confirmText="Delete"
          onNo={() => setConfirmDelete(null)}
          onYes={async () => {
            await req(`${base}/delete`, { method: 'POST', body: JSON.stringify({ path: confirmDelete.path }) });
            await loadDir(parentDir(confirmDelete.path));
            if (selectedPath === confirmDelete.path || selectedPath?.startsWith(`${confirmDelete.path}/`)) {
              setSelectedPath(null);
              setFileContent('');
              setSavedContent('');
            }
            onChanged?.();
          }}
        />
      )}
    </div>
  );
}
