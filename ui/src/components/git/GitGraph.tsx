import { ChevronDown, ChevronRight, Loader2 } from 'lucide-react';
import { useMemo, useState, type MouseEvent as ReactMouseEvent } from 'react';
import type { GitCommit, GitCommitFile } from '../../lib/api';
import { classifyRef, computeGraphNodes } from './git-graph-lanes';
import { baseName, fileTypeIcon } from '../file-type-icon';

interface GitGraphProps {
  commits: GitCommit[];
  expandedHash: string | null;
  commitFiles: Record<string, GitCommitFile[]>;
  loadingHash: string | null;
  onToggleCommit: (hash: string) => void;
  onOpenCommitFile: (hash: string, path: string) => void;
  onContextMenu?: (e: ReactMouseEvent, commit: GitCommit) => void;
}

const LANE_WIDTH = 12;
const ROW_HEIGHT = 28;
const MID_Y = 14;

function laneX(lane: number) {
  return 6 + lane * LANE_WIDTH;
}

function relativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 60) return `${diff}s`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)}d`;
  return new Date(ts).toLocaleDateString();
}

function fileStatusColor(status: string): string {
  const ch = status[0]?.toUpperCase() || '';
  if (ch === 'A') return '#40B0A6';
  if (ch === 'D') return '#f87171';
  if (ch === 'R') return '#B180D7';
  return '#fbbf24';
}

export function GitGraph({
  commits,
  expandedHash,
  commitFiles,
  loadingHash,
  onToggleCommit,
  onOpenCommitFile,
  onContextMenu,
}: GitGraphProps) {
  const nodes = useMemo(() => computeGraphNodes(commits), [commits]);
  const [hovered, setHovered] = useState<string | null>(null);

  if (nodes.length === 0) {
    return (
      <div className="px-3 py-4 text-[11px] text-center" style={{ color: 'var(--text-dim)' }}>
        No commits yet.
      </div>
    );
  }

  return (
    <div className="select-none">
      {nodes.map((node) => {
        const { commit, lane, color, incoming, outgoing, laneCount } = node;
        const svgW = Math.max(14, laneX(Math.min(laneCount, 6) - 1) + 7);
        const cx = laneX(Math.min(lane, 5));
        const isExpanded = expandedHash === commit.hash;
        const files = commitFiles[commit.hash] || [];
        const isLoading = loadingHash === commit.hash;
        const isMerge = commit.parents.length > 1;

        return (
          <div key={commit.hash}>
            <div
              className="flex items-stretch gap-1 px-2 cursor-pointer transition-colors"
              style={{
                minHeight: ROW_HEIGHT,
                background: isExpanded
                  ? 'var(--bg-active)'
                  : hovered === commit.hash
                    ? 'var(--bg-hover)'
                    : 'transparent',
              }}
              onMouseEnter={() => setHovered(commit.hash)}
              onMouseLeave={() => setHovered((h) => (h === commit.hash ? null : h))}
              onClick={() => onToggleCommit(commit.hash)}
              onContextMenu={(e) => onContextMenu?.(e, commit)}
              title={`${commit.shortHash} - ${commit.subject}\n${commit.author} · ${commit.date}`}
            >
              {/* Multi-lane SVG inside a zero-intrinsic-height relative wrapper so it stretches to exact row height */}
              <div className="relative shrink-0" style={{ width: svgW }}>
                <svg className="absolute inset-0 w-full h-full overflow-visible" aria-hidden="true">
                  {incoming.map((e) => {
                    const x1 = laneX(Math.min(e.fromLane, 5));
                    const x2 = laneX(Math.min(e.toLane, 5));
                    const edgeKey = `in-${e.fromLane}-${e.toLane}-${e.color}`;
                    if (x1 === x2) {
                      return (
                        <line
                          key={edgeKey}
                          x1={x1}
                          y1={0}
                          x2={x2}
                          y2={MID_Y}
                          stroke={e.color}
                          strokeWidth={1.6}
                        />
                      );
                    }
                    return (
                      <path
                        key={edgeKey}
                        d={`M ${x1} 0 C ${x1} ${MID_Y * 0.65}, ${x2} ${MID_Y * 0.35}, ${x2} ${MID_Y}`}
                        fill="none"
                        stroke={e.color}
                        strokeWidth={1.6}
                      />
                    );
                  })}
                  {outgoing.map((e) => {
                    const x1 = laneX(Math.min(e.fromLane, 5));
                    const x2 = laneX(Math.min(e.toLane, 5));
                    const edgeKey = `out-${e.fromLane}-${e.toLane}-${e.color}`;
                    if (x1 === x2) {
                      return (
                        <line
                          key={edgeKey}
                          x1={x1}
                          y1={MID_Y}
                          x2={x2}
                          y2="100%"
                          stroke={e.color}
                          strokeWidth={1.6}
                        />
                      );
                    }
                    return (
                      <g key={edgeKey}>
                        <path
                          d={`M ${x1} ${MID_Y} C ${x1} ${MID_Y + (ROW_HEIGHT - MID_Y) * 0.65}, ${x2} ${MID_Y + (ROW_HEIGHT - MID_Y) * 0.35}, ${x2} ${ROW_HEIGHT}`}
                          fill="none"
                          stroke={e.color}
                          strokeWidth={1.6}
                        />
                        <line
                          x1={x2}
                          y1={ROW_HEIGHT}
                          x2={x2}
                          y2="100%"
                          stroke={e.color}
                          strokeWidth={1.6}
                        />
                      </g>
                    );
                  })}
                  {isMerge ? (
                    <circle cx={cx} cy={MID_Y} r={4} fill="var(--bg-subtle)" stroke={color} strokeWidth={2} />
                  ) : (
                    <circle cx={cx} cy={MID_Y} r={3.5} fill={color} />
                  )}
                </svg>
              </div>

              {/* Commit details */}
              <div className="min-w-0 flex-1 flex flex-col justify-center gap-0.5 py-1">
                <span className="truncate text-[11px] leading-[1.35] font-medium" style={{ color: 'var(--text)' }}>
                  {commit.subject}
                </span>
                {commit.refs.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1">
                    {commit.refs.slice(0, 3).map((ref) => {
                      const c = classifyRef(ref);
                      return (
                        <span
                          key={ref}
                          className="shrink-0 px-1.5 py-0 rounded text-[9.5px] leading-[1.4] font-mono font-medium border"
                          style={{
                            borderColor: `${c.color}66`,
                            background: `${c.color}1e`,
                            color: c.color,
                          }}
                        >
                          {c.label}
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="shrink-0 flex items-center gap-1 text-[10px] font-mono" style={{ color: 'var(--text-dim)' }}>
                <span className="hidden sm:inline max-w-[64px] truncate">{commit.author.split(' ')[0]}</span>
                <span>{relativeTime(commit.date)}</span>
                {isExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} className="opacity-40" />}
              </div>
            </div>

            {/* Expanded commit changed files (continuous graph lanes on the left rail) */}
            {isExpanded && (() => {
              const railLanes = new Map<number, string>();
              for (const e of outgoing) {
                const l = Math.min(e.toLane, 5);
                if (!railLanes.has(l)) railLanes.set(l, e.color);
              }
              return (
                <div
                  className="flex items-stretch gap-1 px-2"
                  style={{ background: 'var(--bg-subtle)' }}
                >
                  <div className="relative shrink-0" style={{ width: svgW }}>
                    <svg
                      className="absolute inset-0 w-full h-full overflow-visible"
                      aria-hidden="true"
                    >
                      {Array.from(railLanes.entries()).map(([l, strokeColor]) => {
                        const lx = laneX(l);
                        return (
                          <line
                            key={`cont-${l}`}
                            x1={lx}
                            y1="0%"
                            x2={lx}
                            y2="100%"
                            stroke={strokeColor}
                            strokeWidth={1.6}
                          />
                        );
                      })}
                    </svg>
                  </div>
                  <div
                    className="min-w-0 flex-1 my-1 rounded-lg border px-2 py-1.5 space-y-0.5 text-[11px]"
                    style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
                  >
                    <div
                      className="flex items-center justify-between gap-2 text-[10px] font-mono pb-1 border-b"
                      style={{ color: 'var(--text-dim)', borderColor: 'var(--border-muted)' }}
                    >
                      <span className="truncate">{commit.shortHash} · {commit.author}</span>
                      <span className="shrink-0">{files.length} file{files.length === 1 ? '' : 's'}</span>
                    </div>
                    {isLoading ? (
                      <div className="flex items-center gap-1.5 py-1 text-[11px]" style={{ color: 'var(--text-dim)' }}>
                        <Loader2 size={11} className="animate-spin" /> Loading files…
                      </div>
                    ) : files.length === 0 ? (
                      <div className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>No file changes recorded.</div>
                    ) : (
                      files.map((f) => (
                        <button
                          key={`${commit.hash}-${f.path}`}
                          type="button"
                          onClick={() => onOpenCommitFile(commit.hash, f.path)}
                          className="w-full flex items-center justify-between gap-2 px-1.5 py-1 rounded hover:bg-[var(--bg-hover)] text-left transition-colors"
                          title={`${f.path} - click to view diff in this commit`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="shrink-0">{fileTypeIcon(baseName(f.path))}</span>
                            <span
                              className={`truncate font-mono text-[11px] ${f.status === 'D' ? 'line-through' : ''}`}
                              style={{ color: f.status === 'D' ? 'var(--text-muted)' : 'var(--text)' }}
                            >
                              {f.path}
                            </span>
                          </div>
                          <span
                            className="shrink-0 text-[10px] font-mono font-semibold"
                            style={{ color: fileStatusColor(f.status) }}
                          >
                            {f.status}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              );
            })()}
          </div>
        );
      })}
    </div>
  );
}
