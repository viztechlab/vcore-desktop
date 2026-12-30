import { sortedCopy } from '../lib/array-order';
import {
  ArrowLeft, Clock, Copy, Download, FlaskConical, LayoutGrid, Maximize2, Minus,
  Pencil, Play, PlayCircle, Plus, Save, Search, Share2, Trash2, Upload, Workflow as WorkflowIcon,
} from 'lucide-react';
import { ChangeEvent, useMemo, useRef, useState } from 'react';
import { ShareGrantDto, vcoreApi, WorkflowDto, WorkflowEdge, WorkflowNode, WorkflowRunResponse } from '../lib/api';
import { saveBlobDownload } from '../lib/downloads';
import { ShareResourceType, summarizeResourceShares } from './ShareDialog';
import { ConfirmDialog } from './ConfirmDialog';
import { Combobox } from './ui/Combobox';
import { Switch } from './ui/Switch';

interface WorkflowStudioProps {
  workflows: WorkflowDto[];
  shares: ShareGrantDto[];
  onRefresh: () => Promise<void>;
  onShare: (target: { type: ShareResourceType; id: string; name: string }) => void;
  onNotice: (msg: string) => void;
}

const TILE_COLORS = ['#165dff', '#00b42a', '#722ed1', '#f5319d', '#f77234', '#14c9c9'];

const NODE_W = 196;
const NODE_H = 58;
const GRID = 16;

interface ToolMeta {
  kind: string;
  label: string;
  group: 'Trigger' | 'AI & Agents' | 'Logic & Data' | 'Tools & Output';
  desc: string;
  defaultConfig: Record<string, unknown>;
}

const NODE_CATALOG: ToolMeta[] = [
  { kind: 'start', label: 'Manual Trigger', group: 'Trigger', desc: 'Entry point for workflow run', defaultConfig: {} },
  { kind: 'webhook', label: 'Webhook Trigger', group: 'Trigger', desc: 'Inbound HTTP webhook payload', defaultConfig: { path: '/hook' } },
  { kind: 'llm', label: 'LLM Prompt', group: 'AI & Agents', desc: 'Single-shot LLM completion', defaultConfig: { prompt: 'Summarize: {{input}}' } },
  { kind: 'agent', label: 'Cowork Agent', group: 'AI & Agents', desc: 'Autonomous tool-using subagent', defaultConfig: { assistant: 'coder', prompt: '' } },
  { kind: 'extract', label: 'JSON Extract', group: 'AI & Agents', desc: 'Structured extraction via schema', defaultConfig: { fields: ['summary'] } },
  { kind: 'template', label: 'Template', group: 'Logic & Data', desc: 'Format strings with variables', defaultConfig: { text: 'Processed {{input}}' } },
  { kind: 'if', label: 'Branch / If', group: 'Logic & Data', desc: 'Conditional path router', defaultConfig: { condition: 'true' } },
  { kind: 'kv_set', label: 'KV Set', group: 'Logic & Data', desc: 'Store key-value in run state', defaultConfig: { key: 'status', value: 'ok' } },
  { kind: 'kv_get', label: 'KV Get', group: 'Logic & Data', desc: 'Read key from run state', defaultConfig: { key: 'status' } },
  { kind: 'delay', label: 'Delay', group: 'Logic & Data', desc: 'Pause execution for ms', defaultConfig: { ms: 500 } },
  { kind: 'http', label: 'HTTP Request', group: 'Tools & Output', desc: 'Call external REST API', defaultConfig: { method: 'GET', url: 'https://api.github.com' } },
  { kind: 'shell', label: 'Shell Command', group: 'Tools & Output', desc: 'Execute command in workspace', defaultConfig: { cmd: 'echo ok' } },
  { kind: 'output', label: 'Output', group: 'Tools & Output', desc: 'Emit final workflow result', defaultConfig: {} },
];

function tileColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return TILE_COLORS[h % TILE_COLORS.length];
}

function WorkflowTile({ name }: { name: string }) {
  return (
    <span
      className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] font-bold uppercase shadow-sm select-none"
      style={{ backgroundColor: tileColor(name), color: '#fff', fontSize: 15 }}
    >
      {(name[0] || 'W').toUpperCase()}
    </span>
  );
}

function snap(v: number): number {
  return Math.round(v / GRID) * GRID;
}

function computeDepths(nodes: WorkflowNode[], edges: WorkflowEdge[]): Map<string, number> {
  const inbound = new Map<string, string[]>();
  nodes.forEach((n) => inbound.set(n.id, []));
  edges.forEach((e) => inbound.get(e.target)?.push(e.source));
  const depth = new Map<string, number>();
  const visiting = new Set<string>();

  const walk = (id: string): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const parents = inbound.get(id) || [];
    const d = parents.length === 0 ? 0 : Math.max(...parents.map((p) => walk(p) + 1));
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };
  nodes.forEach((n) => walk(n.id));
  return depth;
}

function createTimestampId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}`;
}

function exportWorkflowJson(wf: { name: string; description?: string | null; definitionJson: { nodes: WorkflowNode[]; edges: WorkflowEdge[] } }) {
  const blob = new Blob([JSON.stringify(wf, null, 2)], { type: 'application/json' });
  const name = `${wf.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'workflow'}.vcore-workflow.json`;
  void saveBlobDownload(blob, name);
}

function edgePath(sx: number, sy: number, tx: number, ty: number) {
  const dx = Math.max(48, Math.abs(tx - sx) * 0.55);
  return `M ${sx} ${sy} C ${sx + dx} ${sy}, ${tx - dx} ${ty}, ${tx} ${ty}`;
}

export function WorkflowStudio({ workflows, shares, onRefresh, onShare, onNotice }: WorkflowStudioProps) {
  const [subFilter, setSubFilter] = useState<'all' | 'mine' | 'shared'>('all');
  const [search, setSearch] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; name: string } | null>(null);
  const [editingWf, setEditingWf] = useState<WorkflowDto | null>(null);

  // Designer state
  const [wfName, setWfName] = useState('');
  const [wfDesc, setWfDesc] = useState('');
  const [wfCron, setWfCron] = useState('');
  const [wfActive, setWfActive] = useState(true);
  const [nodes, setNodes] = useState<WorkflowNode[]>([]);
  const [edges, setEdges] = useState<WorkflowEdge[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<'params' | 'trace' | 'settings'>('params');
  const [paletteQuery, setPaletteQuery] = useState('');
  const [viewport, setViewport] = useState({ x: 32, y: 32, zoom: 1 });
  const [runResult, setRunResult] = useState<WorkflowRunResponse | null>(null);
  const [configText, setConfigText] = useState('{}');
  const [configErr, setConfigErr] = useState<string | null>(null);
  const [connectingFrom, setConnectingFrom] = useState<{ nodeId: string; x: number; y: number } | null>(null);
  const [busy, setBusy] = useState(false);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    kind: 'node' | 'pan' | 'wire';
    nodeId?: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const filteredList = useMemo(() => {
    let list = workflows;
    if (subFilter === 'shared') {
      list = list.filter((w) => shares.some((s) => s.resourceType === 'workflow' && s.resourceId === w.id));
    }
    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter((w) => `${w.name} ${w.description || ''}`.toLowerCase().includes(q));
    }
    return list;
  }, [workflows, subFilter, search, shares]);

  const filteredCatalog = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    if (!q) return NODE_CATALOG;
    return NODE_CATALOG.filter((n) => `${n.label} ${n.kind} ${n.desc}`.toLowerCase().includes(q));
  }, [paletteQuery]);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedId) || null,
    [nodes, selectedId]
  );

  function selectNode(node: WorkflowNode | null) {
    setSelectedId(node?.id || null);
    setConfigErr(null);
    setConfigText(JSON.stringify(node?.config ?? {}, null, 2));
  }

  function openDesigner(wf: WorkflowDto) {
    setEditingWf(wf);
    setWfName(wf.name);
    setWfDesc(wf.description || '');
    setWfCron(wf.cronExpression || '');
    setWfActive(wf.isActive);
    setNodes(wf.definitionJson.nodes || []);
    setEdges(wf.definitionJson.edges || []);
    setRunResult(null);
    setViewport({ x: 32, y: 32, zoom: 1 });
    selectNode(wf.definitionJson.nodes?.[0] || null);
  }

  async function createNewWorkflow() {
    setBusy(true);
    try {
      const created = await vcoreApi.createWorkflow({
        name: `Workflow ${workflows.length + 1}`,
        description: 'Visual Cowork DAG automation',
        definitionJson: {
          nodes: [
            { id: 'n1', kind: 'start', label: 'Manual Trigger', config: {}, x: 32, y: 80 },
            { id: 'n2', kind: 'template', label: 'Transform Step', config: { text: 'Processed {{input}}' }, x: 272, y: 80 },
            { id: 'n3', kind: 'output', label: 'Output', config: {}, x: 512, y: 80 },
          ],
          edges: [
            { id: 'e1', source: 'n1', target: 'n2' },
            { id: 'e2', source: 'n2', target: 'n3' },
          ],
        },
      });
      await onRefresh();
      openDesigner(created);
    } finally {
      setBusy(false);
    }
  }

  async function duplicateWorkflow(wf: WorkflowDto) {
    await vcoreApi.createWorkflow({
      name: `${wf.name} (Copy)`,
      description: wf.description || undefined,
      cronExpression: wf.cronExpression || undefined,
      definitionJson: wf.definitionJson,
    });
    await onRefresh();
    onNotice(`Duplicated "${wf.name}"`);
  }

  async function handleImportJson(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const def = parsed.definitionJson || parsed.definition || parsed;
      if (!Array.isArray(def.nodes)) throw new Error('Invalid workflow JSON: missing nodes[]');
      const created = await vcoreApi.createWorkflow({
        name: parsed.name || file.name.replace(/\.json$/i, ''),
        description: parsed.description || 'Imported workflow',
        definitionJson: { nodes: def.nodes, edges: def.edges || [] },
      });
      await onRefresh();
      openDesigner(created);
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Failed to import workflow JSON');
    } finally {
      e.target.value = '';
    }
  }

  async function saveDesigner(): Promise<WorkflowDto | null> {
    if (!editingWf) return null;
    setBusy(true);
    try {
      const updated = await vcoreApi.updateWorkflow(editingWf.id, {
        name: wfName.trim() || editingWf.name,
        description: wfDesc.trim(),
        cronExpression: wfCron.trim(),
        isActive: wfActive,
        definitionJson: { nodes, edges },
      });
      setEditingWf(updated);
      await onRefresh();
      onNotice(`Saved "${updated.name}" (v${updated.currentVersion})`);
      return updated;
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Save failed');
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function executeDesigner(dryRun: boolean) {
    const saved = await saveDesigner();
    if (!saved) return;
    setBusy(true);
    try {
      const res = await vcoreApi.runWorkflow(saved.id, dryRun);
      setRunResult(res);
      setInspectorTab('trace');
    } finally {
      setBusy(false);
    }
  }

  function addCatalogNode(meta: ToolMeta) {
    const id = createTimestampId('n');
    const anchor = selectedNode || nodes[nodes.length - 1];
    const nextNode: WorkflowNode = {
      id,
      kind: meta.kind,
      label: meta.label,
      config: { ...meta.defaultConfig },
      x: snap(anchor ? anchor.x + NODE_W + 48 : 48),
      y: snap(anchor ? anchor.y : 80),
    };
    const nextNodes = [...nodes, nextNode];
    const nextEdges = anchor
      ? [...edges, { id: createTimestampId('e'), source: anchor.id, target: id }]
      : edges;
    setNodes(nextNodes);
    setEdges(nextEdges);
    selectNode(nextNode);
  }

  function tidyLayout() {
    const depths = computeDepths(nodes, edges);
    const lanes = new Map<number, WorkflowNode[]>();
    nodes.forEach((n) => {
      const d = depths.get(n.id) ?? 0;
      const arr = lanes.get(d) || [];
      arr.push(n);
      lanes.set(d, arr);
    });
    const laidOut: WorkflowNode[] = [];
    sortedCopy(lanes.keys(), (a, b) => a - b).forEach((d) => {
      const col = lanes.get(d)!;
      col.forEach((n, rowIdx) => {
        laidOut.push({
          ...n,
          x: 40 + d * (NODE_W + 64),
          y: 48 + rowIdx * (NODE_H + 36),
        });
      });
    });
    setNodes(laidOut);
  }

  function fitViewport() {
    if (nodes.length === 0) {
      setViewport({ x: 32, y: 32, zoom: 1 });
      return;
    }
    const minX = Math.min(...nodes.map((n) => n.x));
    const minY = Math.min(...nodes.map((n) => n.y));
    setViewport({ x: Math.round(32 - minX * 0.9), y: Math.round(32 - minY * 0.9), zoom: 0.9 });
  }

  function toGraphCoords(clientX: number, clientY: number) {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (clientX - rect.left - viewport.x) / viewport.zoom,
      y: (clientY - rect.top - viewport.y) / viewport.zoom,
    };
  }

  function updateSelectedNode(patch: Partial<WorkflowNode>) {
    if (!selectedNode) return;
    setNodes((prev) => prev.map((n) => (n.id === selectedNode.id ? { ...n, ...patch } : n)));
  }

  function deleteNodeById(id: string) {
    setNodes((prev) => prev.filter((n) => n.id !== id));
    setEdges((prev) => prev.filter((e) => e.source !== id && e.target !== id));
    if (selectedId === id) selectNode(null);
  }

  // LIST VIEW (Matching VCORE workflows/page.tsx)
  if (!editingWf) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1 p-0.5 rounded-lg border" style={{ background: 'var(--bg-subtle)', borderColor: 'var(--border)' }}>
            {([
              ['all', `All (${workflows.length})`],
              ['mine', `My Workflows (${workflows.length})`],
              ['shared', `Shared (${workflows.filter((w) => shares.some((s) => s.resourceType === 'workflow' && s.resourceId === w.id)).length})`],
            ] as const).map(([k, lbl]) => (
              <button
                key={k}
                className="px-2.5 py-1 rounded-md transition-colors"
                style={subFilter === k ? { background: 'var(--bg-elevated)', color: 'var(--text)' } : { color: 'var(--text-muted)' }}
                onClick={() => setSubFilter(k)}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 flex-1 sm:flex-initial">
            <div className="relative flex-1 sm:w-52">
              <Search size={12} className="absolute left-2.5 top-2.5" style={{ color: 'var(--text-dim)' }} />
              <input
                className="w-full h-8 pl-7 pr-2.5 rounded-lg border outline-none"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                placeholder="Search workflows…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <input ref={importInputRef} type="file" accept=".json" className="hidden" onChange={handleImportJson} />
            <button
              className="h-8 px-3 rounded-lg border hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
              style={{ borderColor: 'var(--border)' }}
              onClick={() => importInputRef.current?.click()}
            >
              <Upload size={12} /> Import
            </button>
            <button
              className="h-8 px-3.5 rounded-lg font-medium flex items-center gap-1.5 shrink-0"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
              onClick={createNewWorkflow}
              disabled={busy}
            >
              <Plus size={13} /> New Workflow
            </button>
          </div>
        </div>

        {filteredList.length === 0 ? (
          <div className="p-10 rounded-xl border text-center space-y-2" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
            <WorkflowIcon size={24} className="mx-auto opacity-50" />
            <div className="font-medium">No workflows yet</div>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Create a multi-step DAG workflow with triggers, AI prompts, branching, shell/HTTP tools, and cron schedules.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {filteredList.map((w) => {
              const shareLabel = summarizeResourceShares(shares, 'workflow', w.id);
              return (
                <div
                  key={w.id}
                  onClick={() => openDesigner(w)}
                  className="group p-3.5 rounded-xl border cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors hover:border-[var(--border-hover)]"
                  style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
                >
                  <div className="flex items-center gap-3.5 min-w-0 flex-1">
                    <WorkflowTile name={w.name} />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-[13px] truncate">{w.name}</span>
                        <span className="px-2 py-0.5 rounded-full text-[10px]" style={{ background: 'var(--bg)', color: 'var(--text-muted)' }}>
                          Custom
                        </span>
                        {w.isActive && (
                          <span className="px-2 py-0.5 rounded-full text-[10px]" style={{ background: 'var(--btn-sec-bg)', color: 'var(--success)' }}>
                            active
                          </span>
                        )}
                        {shareLabel !== 'Private' && (
                          <span className="px-2 py-0.5 rounded-full text-[10px]" style={{ background: 'var(--btn-sec-bg)', color: 'var(--success)' }}>
                            {shareLabel}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[12px]" style={{ color: 'var(--text-muted)' }}>
                        {w.description || 'Visual DAG automation workflow'}
                      </p>
                      <div className="mt-1 flex items-center gap-3 text-[11px]" style={{ color: 'var(--text-dim)' }}>
                        <span>{w.definitionJson.nodes.length} nodes</span>
                        <span>v{w.currentVersion}</span>
                        {w.cronExpression && (
                          <span className="flex items-center gap-1 font-mono">
                            <Clock size={10} /> {w.cronExpression}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                    <button
                      className="h-7 px-2.5 rounded-lg border hover:bg-[var(--bg-hover)] flex items-center gap-1"
                      style={{ borderColor: 'var(--border)' }}
                      title="Run now"
                      onClick={async () => {
                        const res = await vcoreApi.runWorkflow(w.id, false);
                        onNotice(`${w.name}: ${res.run.summary || res.run.status}`);
                      }}
                    >
                      <PlayCircle size={12} /> Run
                    </button>
                    <Switch
                      checked={w.isActive}
                      ariaLabel={`Enable ${w.name}`}
                      onCheckedChange={async (checked) => {
                        await vcoreApi.updateWorkflow(w.id, { isActive: checked });
                        await onRefresh();
                      }}
                    />
                    <button className="h-7 px-2 rounded-lg border hover:bg-[var(--bg-hover)]" style={{ borderColor: 'var(--border)' }} title="Open Visual Designer" onClick={() => openDesigner(w)}>
                      <Pencil size={11} />
                    </button>
                    <button className="h-7 px-2 rounded-lg border hover:bg-[var(--bg-hover)]" style={{ borderColor: 'var(--border)' }} title="Share Workflow" onClick={() => onShare({ type: 'workflow', id: w.id, name: w.name })}>
                      <Share2 size={11} />
                    </button>
                    <button className="h-7 px-2 rounded-lg border hover:bg-[var(--bg-hover)]" style={{ borderColor: 'var(--border)' }} title="Duplicate" onClick={() => duplicateWorkflow(w)}>
                      <Copy size={11} />
                    </button>
                    <button className="h-7 px-2 rounded-lg border hover:bg-[var(--bg-hover)]" style={{ borderColor: 'var(--border)' }} title="Export JSON" onClick={() => exportWorkflowJson(w)}>
                      <Download size={11} />
                    </button>
                    <button
                      className="h-7 px-2 rounded-lg border hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)', color: 'var(--error)' }}
                      title="Delete"
                      onClick={() => setConfirmDelete({ id: w.id, name: w.name })}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {confirmDelete && (
          <ConfirmDialog
            variant="danger"
            title="Delete workflow?"
            message={
              <>
                Are you sure you want to delete <span className="font-semibold text-[var(--text)]">{confirmDelete.name}</span>?
              </>
            }
            confirmText="Delete"
            onNo={() => setConfirmDelete(null)}
            onYes={async () => {
              await vcoreApi.deleteWorkflow(confirmDelete.id);
              await onRefresh();
            }}
          />
        )}
      </div>
    );
  }

  // VISUAL DAG DESIGNER MODE (Matching VCORE workflow-editor.tsx + workflow-canvas.tsx + workflow-node-panel.tsx)
  const groupedCatalog = (['Trigger', 'AI & Agents', 'Logic & Data', 'Tools & Output'] as const).map((g) => ({
    group: g,
    items: filteredCatalog.filter((c) => c.group === g),
  })).filter((g) => g.items.length > 0);

  return (
    <div className="rounded-xl border overflow-hidden flex flex-col h-[calc(100vh-14.5rem)] min-h-[540px] oc-surface-raised" style={{ borderColor: 'var(--border)' }}>
      {/* Designer Topbar */}
      <div className="px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2" style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}>
        <div className="flex items-center gap-2 min-w-0">
          <button
            className="h-7 px-2.5 rounded-lg border hover:bg-[var(--bg-hover)] flex items-center gap-1"
            style={{ borderColor: 'var(--border)' }}
            onClick={() => setEditingWf(null)}
          >
            <ArrowLeft size={12} /> Workflows
          </button>
          <input
            className="h-7 px-2.5 rounded-lg border font-semibold outline-none w-52"
            style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
            value={wfName}
            onChange={(e) => setWfName(e.target.value)}
          />
          <span className="text-[11px] font-mono" style={{ color: 'var(--text-dim)' }}>v{editingWf.currentVersion}</span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center rounded-lg border p-0.5" style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}>
            <button className="p-1 rounded hover:bg-[var(--bg-hover)]" onClick={() => setViewport((v) => ({ ...v, zoom: Math.max(0.4, v.zoom - 0.1) }))} title="Zoom Out"><Minus size={12} /></button>
            <span className="px-1.5 font-mono text-[11px]">{Math.round(viewport.zoom * 100)}%</span>
            <button className="p-1 rounded hover:bg-[var(--bg-hover)]" onClick={() => setViewport((v) => ({ ...v, zoom: Math.min(1.8, v.zoom + 0.1) }))} title="Zoom In"><Plus size={12} /></button>
            <button className="p-1 rounded hover:bg-[var(--bg-hover)]" onClick={fitViewport} title="Fit View"><Maximize2 size={11} /></button>
          </div>
          <button className="h-7 px-2.5 rounded-lg border hover:bg-[var(--bg-hover)] flex items-center gap-1" style={{ borderColor: 'var(--border)' }} onClick={tidyLayout}>
            <LayoutGrid size={12} /> Tidy
          </button>
          <button className="h-7 px-2.5 rounded-lg border hover:bg-[var(--bg-hover)] flex items-center gap-1" style={{ borderColor: 'var(--border)' }} onClick={() => exportWorkflowJson({ name: wfName, description: wfDesc, definitionJson: { nodes, edges } })}>
            <Download size={12} /> Export
          </button>
          <button className="h-7 px-2.5 rounded-lg border hover:bg-[var(--bg-hover)] flex items-center gap-1" style={{ borderColor: 'var(--border)' }} onClick={() => executeDesigner(true)} disabled={busy}>
            <FlaskConical size={12} /> Dry Run
          </button>
          <button className="h-7 px-2.5 rounded-lg border hover:bg-[var(--bg-hover)] flex items-center gap-1" style={{ borderColor: 'var(--border)' }} onClick={() => executeDesigner(false)} disabled={busy}>
            <Play size={12} /> Run
          </button>
          <button
            className="h-7 px-3 rounded-lg font-medium flex items-center gap-1"
            style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            onClick={saveDesigner}
            disabled={busy}
          >
            <Save size={12} /> Save
          </button>
        </div>
      </div>

      {/* 3-Column Visual Studio Stage */}
      <div className="flex-1 flex min-h-0">
        {/* Left Node Palette */}
        <aside className="w-52 min-w-52 border-r flex flex-col p-2.5 space-y-2.5 overflow-y-auto" style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-sidebar)' }}>
          <input
            className="h-7 px-2.5 rounded-lg border outline-none text-[11px]"
            style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
            placeholder="Add node step…"
            value={paletteQuery}
            onChange={(e) => setPaletteQuery(e.target.value)}
          />
          {groupedCatalog.map((grp) => (
            <div key={grp.group} className="space-y-1">
              <div className="px-1 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>{grp.group}</div>
              {grp.items.map((item) => (
                <button
                  key={item.kind}
                  className="w-full px-2 py-1.5 rounded-lg border text-left hover:bg-[var(--bg-hover)] transition-colors"
                  style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
                  onClick={() => addCatalogNode(item)}
                >
                  <div className="font-medium text-[11px]">{item.label}</div>
                  <div className="text-[10px] truncate" style={{ color: 'var(--text-dim)' }}>{item.desc}</div>
                </button>
              ))}
            </div>
          ))}
        </aside>

        {/* Interactive Pan/Zoom/Connect Canvas */}
        <div
          ref={canvasRef}
          className="flex-1 relative overflow-hidden select-none"
          style={{
            backgroundColor: 'var(--bg-code)',
            backgroundImage: 'radial-gradient(var(--border-strong) 1px, transparent 1px)',
            backgroundSize: `${Math.round(16 * viewport.zoom)}px ${Math.round(16 * viewport.zoom)}px`,
            backgroundPosition: `${viewport.x}px ${viewport.y}px`,
          }}
          onWheel={(e) => {
            e.preventDefault();
            const delta = e.deltaY < 0 ? 0.08 : -0.08;
            setViewport((v) => ({ ...v, zoom: Math.max(0.4, Math.min(1.8, Number((v.zoom + delta).toFixed(2)))) }));
          }}
          onPointerDown={(e) => {
            if (e.target !== canvasRef.current) return;
            dragRef.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, origX: viewport.x, origY: viewport.y };
            selectNode(null);
          }}
          onPointerMove={(e) => {
            if (connectingFrom) {
              const gp = toGraphCoords(e.clientX, e.clientY);
              setConnectingFrom((prev) => prev ? { ...prev, x: gp.x, y: gp.y } : null);
              return;
            }
            const d = dragRef.current;
            if (!d) return;
            if (d.kind === 'pan') {
              setViewport((v) => ({ ...v, x: d.origX + (e.clientX - d.startX), y: d.origY + (e.clientY - d.startY) }));
            } else if (d.kind === 'node' && d.nodeId) {
              const nx = snap(d.origX + (e.clientX - d.startX) / viewport.zoom);
              const ny = snap(d.origY + (e.clientY - d.startY) / viewport.zoom);
              setNodes((prev) => prev.map((n) => (n.id === d.nodeId ? { ...n, x: nx, y: ny } : n)));
            }
          }}
          onPointerUp={() => {
            dragRef.current = null;
            setConnectingFrom(null);
          }}
        >
          <div
            style={{
              transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
              transformOrigin: '0 0',
              position: 'absolute',
              inset: 0,
              pointerEvents: 'none',
            }}
          >
            {/* SVG Wire Layer */}
            <svg className="overflow-visible" style={{ position: 'absolute', top: 0, left: 0, width: 1, height: 1, pointerEvents: 'auto' }}>
              {edges.map((ed) => {
                const s = nodes.find((n) => n.id === ed.source);
                const t = nodes.find((n) => n.id === ed.target);
                if (!s || !t) return null;
                const d = edgePath(s.x + NODE_W, s.y + NODE_H / 2, t.x, t.y + NODE_H / 2);
                return (
                  <g key={ed.id} className="cursor-pointer group" onClick={() => setEdges((prev) => prev.filter((x) => x.id !== ed.id))}>
                    <path d={d} stroke="transparent" strokeWidth={12} fill="none" />
                    <path d={d} stroke="var(--border-hover)" strokeWidth={2} fill="none" className="group-hover:stroke-[var(--error)]" />
                  </g>
                );
              })}
              {connectingFrom && (() => {
                const s = nodes.find((n) => n.id === connectingFrom.nodeId);
                if (!s) return null;
                return (
                  <path
                    d={edgePath(s.x + NODE_W, s.y + NODE_H / 2, connectingFrom.x, connectingFrom.y)}
                    stroke="var(--text)"
                    strokeWidth={2}
                    strokeDasharray="4 4"
                    fill="none"
                  />
                );
              })()}
            </svg>

            {/* Draggable Nodes */}
            {nodes.map((n) => {
              const selected = n.id === selectedId;
              const logHit = runResult?.logs.find((l) => l.nodeId === n.id);
              return (
                <div
                  key={n.id}
                  style={{
                    position: 'absolute',
                    left: n.x,
                    top: n.y,
                    width: NODE_W,
                    height: NODE_H,
                    pointerEvents: 'auto',
                    background: 'var(--bg-elevated)',
                    borderColor: selected
                      ? 'var(--text)'
                      : logHit
                        ? logHit.level === 'error'
                          ? 'var(--error)'
                          : 'var(--success)'
                        : 'var(--border-strong)',
                    boxShadow: 'var(--oc-elevation-raised)',
                  }}
                  className="rounded-xl border px-3 py-2 flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    selectNode(n);
                    dragRef.current = { kind: 'node', nodeId: n.id, startX: e.clientX, startY: e.clientY, origX: n.x, origY: n.y };
                  }}
                >
                  {/* Input Port */}
                  <div
                    className="w-3 h-3 rounded-full border-2 -ml-4.5 shrink-0 cursor-crosshair"
                    style={{ background: 'var(--bg)', borderColor: 'var(--border-hover)' }}
                    title="Drop wire here to connect"
                    onPointerUp={(e) => {
                      e.stopPropagation();
                      if (connectingFrom && connectingFrom.nodeId !== n.id) {
                        const exists = edges.some((ed) => ed.source === connectingFrom.nodeId && ed.target === n.id);
                        if (!exists) {
                          setEdges((prev) => [...prev, { id: `e-${Date.now().toString(36)}`, source: connectingFrom.nodeId, target: n.id }]);
                        }
                      }
                      setConnectingFrom(null);
                    }}
                  />

                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-[11px] truncate">{n.label}</div>
                    <div className="text-[10px] font-mono truncate" style={{ color: 'var(--text-dim)' }}>{n.kind}</div>
                  </div>

                  {/* Output Port */}
                  <div
                    className="w-3 h-3 rounded-full border-2 -mr-4.5 shrink-0 cursor-crosshair"
                    style={{ background: 'var(--btn-primary-bg)', borderColor: 'var(--bg)' }}
                    title="Drag wire to another node's input port"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      const gp = toGraphCoords(e.clientX, e.clientY);
                      setConnectingFrom({ nodeId: n.id, x: gp.x, y: gp.y });
                    }}
                  />
                </div>
              );
            })}
          </div>

          <div className="absolute bottom-2.5 left-3 px-2.5 py-1 rounded-md border text-[10px]" style={{ background: 'var(--bg-popover)', borderColor: 'var(--border)', color: 'var(--text-dim)' }}>
            Drag nodes · Drag white port dot to connect · Click wire to remove · Wheel to zoom
          </div>
        </div>

        {/* Right Node Detail Panel (VCORE WorkflowNodePanel) */}
        <aside className="w-80 min-w-80 border-l flex flex-col min-h-0" style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}>
          <div className="px-2.5 pt-2 border-b flex gap-1" style={{ borderColor: 'var(--border-muted)' }}>
            {(['params', 'trace', 'settings'] as const).map((t) => (
              <button
                key={t}
                className="px-2.5 py-1.5 rounded-t-lg text-xs capitalize border-b-2"
                style={{
                  borderBottomColor: inspectorTab === t ? 'var(--accent)' : 'transparent',
                  color: inspectorTab === t ? 'var(--text)' : 'var(--text-muted)',
                  background: inspectorTab === t ? 'var(--bg)' : 'transparent',
                }}
                onClick={() => setInspectorTab(t)}
              >
                {t === 'params' ? 'Parameters' : t === 'trace' ? 'Run Trace' : 'Settings'}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            {inspectorTab === 'params' && (
              selectedNode ? (
                <>
                  <div className="flex items-center justify-between">
                    <span className="font-semibold font-mono">{selectedNode.id}</span>
                    <div className="flex items-center gap-1">
                      <button
                        className="p-1 rounded hover:bg-[var(--bg-hover)]"
                        title="Duplicate node"
                        onClick={() => {
                          const copy: WorkflowNode = {
                            ...selectedNode,
                            id: `n-${Date.now().toString(36)}`,
                            label: `${selectedNode.label} Copy`,
                            x: selectedNode.x + 32,
                            y: selectedNode.y + 48,
                          };
                          setNodes((prev) => [...prev, copy]);
                          selectNode(copy);
                        }}
                      >
                        <Copy size={12} />
                      </button>
                      <button
                        className="p-1 rounded hover:bg-[var(--bg-hover)]"
                        style={{ color: 'var(--error)' }}
                        title="Delete node"
                        onClick={() => deleteNodeById(selectedNode.id)}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>

                  <label className="space-y-1 block">
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Label</span>
                    <input
                      className="w-full h-8 px-2.5 rounded-lg border outline-none"
                      style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                      value={selectedNode.label}
                      onChange={(e) => updateSelectedNode({ label: e.target.value })}
                    />
                  </label>

                  <div className="space-y-1">
                    <span className="text-[11px] block" style={{ color: 'var(--text-muted)' }}>Node Kind</span>
                    <Combobox
                      className="w-full"
                      searchable
                      value={selectedNode.kind}
                      options={NODE_CATALOG.map((c) => ({ value: c.kind, label: c.label, sublabel: c.kind }))}
                      onChange={(kind) => updateSelectedNode({ kind })}
                    />
                  </div>

                  <label className="space-y-1 block">
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Config (JSON)</span>
                    <textarea
                      rows={8}
                      className="w-full p-2.5 rounded-lg border font-mono text-[11px] outline-none"
                      style={{ background: 'var(--input-bg)', borderColor: configErr ? 'var(--error)' : 'var(--input-border)' }}
                      value={configText}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setConfigText(raw);
                        try {
                          const parsed = JSON.parse(raw);
                          setConfigErr(null);
                          updateSelectedNode({ config: parsed });
                        } catch {
                          setConfigErr('Invalid JSON');
                        }
                      }}
                    />
                    {configErr && <span className="text-[11px]" style={{ color: 'var(--error)' }}>{configErr}</span>}
                  </label>
                </>
              ) : (
                <div className="py-8 text-center" style={{ color: 'var(--text-muted)' }}>
                  Click a node on the canvas to edit its parameters, or add a step from the left palette.
                </div>
              )
            )}

            {inspectorTab === 'trace' && (
              runResult ? (
                <div className="space-y-2.5">
                  <div className="p-2.5 rounded-lg border font-mono text-[11px]" style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}>
                    <div style={{ color: 'var(--success)' }}>{runResult.run.summary || runResult.run.status}</div>
                  </div>
                  <div className="space-y-1.5">
                    {runResult.logs.map((l) => (
                      <div key={l.id} className="p-2 rounded-lg border font-mono text-[11px]" style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}>
                        <div className="font-semibold">{l.nodeId}</div>
                        <div style={{ color: 'var(--text-muted)' }}>{l.message}</div>
                      </div>
                    ))}
                  </div>
                  <pre className="p-2.5 rounded-lg border font-mono text-[11px] overflow-x-auto" style={{ borderColor: 'var(--border)', background: 'var(--bg-code)' }}>
                    {JSON.stringify(runResult.output, null, 2)}
                  </pre>
                </div>
              ) : (
                <div className="py-8 text-center" style={{ color: 'var(--text-muted)' }}>
                  Click Dry Run or Run to inspect live execution trace and output.
                </div>
              )
            )}

            {inspectorTab === 'settings' && (
              <div className="space-y-3">
                <label className="space-y-1 block">
                  <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Description</span>
                  <textarea rows={3} className="w-full p-2.5 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} value={wfDesc} onChange={(e) => setWfDesc(e.target.value)} />
                </label>
                <label className="space-y-1 block">
                  <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Cron Schedule (optional)</span>
                  <input className="w-full h-8 px-2.5 rounded-lg border font-mono outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="0 9 * * *" value={wfCron} onChange={(e) => setWfCron(e.target.value)} />
                </label>
                <div className="p-2.5 rounded-xl border flex items-center justify-between" style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}>
                  <span>Workflow Active</span>
                  <Switch checked={wfActive} onCheckedChange={setWfActive} />
                </div>
                <button
                  className="w-full h-8 rounded-lg border hover:bg-[var(--bg-hover)] flex items-center justify-center gap-1.5"
                  style={{ borderColor: 'var(--border)' }}
                  onClick={() => onShare({ type: 'workflow', id: editingWf.id, name: wfName })}
                >
                  <Share2 size={12} /> Share Workflow…
                </button>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
