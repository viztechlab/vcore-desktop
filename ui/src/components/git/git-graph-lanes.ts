import type { GitCommit } from '../../lib/api';

export interface GraphEdge {
  fromLane: number;
  toLane: number;
  color: string;
  isMerge?: boolean;
}

export interface GraphNode {
  commit: GitCommit;
  lane: number;
  color: string;
  row: number;
  /** Edges continuing from row-1 into this row. */
  incoming: GraphEdge[];
  /** Edges leaving this row downward to row+1. */
  outgoing: GraphEdge[];
  /** Total active lane slots to size SVG width. */
  laneCount: number;
}

/** VS Code `scmGraph.foreground1..5` defaults. */
export const GRAPH_COLORS = [
  '#FFB000', // orange
  '#DC267F', // magenta
  '#40B0A6', // teal
  '#B66DFF', // purple
  '#3794FF', // blue
];

export const REF_COLORS = {
  local: '#3794FF',
  remote: '#B180D7',
  head: '#EA5C00',
  tag: '#E2B93D',
} as const;

interface LaneState {
  hash: string | null;
  color: string;
}

export function classifyRef(raw: string): { label: string; kind: 'head' | 'local' | 'remote' | 'tag'; color: string } {
  const trimmed = raw.trim();
  if (trimmed.startsWith('HEAD -> ')) {
    return { label: trimmed.replace('HEAD -> ', ''), kind: 'head', color: REF_COLORS.local };
  }
  if (trimmed === 'HEAD') {
    return { label: 'HEAD', kind: 'head', color: REF_COLORS.head };
  }
  if (trimmed.startsWith('tag: ')) {
    return { label: trimmed.replace('tag: ', ''), kind: 'tag', color: REF_COLORS.tag };
  }
  if (trimmed.includes('/')) {
    return { label: trimmed, kind: 'remote', color: REF_COLORS.remote };
  }
  return { label: trimmed, kind: 'local', color: REF_COLORS.local };
}

/**
 * Computes multi-lane commit graph layout with pass-through, fork, and merge edges.
 */
export function computeGraphNodes(commits: GitCommit[]): GraphNode[] {
  const lanes: LaneState[] = [];
  let colorCursor = 0;

  const nextColor = () => {
    const c = GRAPH_COLORS[colorCursor % GRAPH_COLORS.length];
    colorCursor += 1;
    return c;
  };

  const nodes: GraphNode[] = [];
  let maxLanesSeen = 1;

  for (let row = 0; row < commits.length; row++) {
    const commit = commits[row];
    const incoming: GraphEdge[] = [];

    // Record lanes passing into this row before placing the commit
    const prevLanes = lanes.map((l) => ({ ...l }));

    // Find all lanes currently expecting this commit
    const matching: number[] = [];
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i].hash === commit.hash) matching.push(i);
    }

    let lane: number;
    let color: string;
    if (matching.length > 0) {
      lane = matching[0];
      color = lanes[lane].color;
      // Extra lanes that were pointing to this same commit converge here
      for (let m = 1; m < matching.length; m++) {
        const idx = matching[m];
        incoming.push({ fromLane: idx, toLane: lane, color: lanes[idx].color, isMerge: true });
        lanes[idx].hash = null;
      }
    } else {
      // Open a free slot or append a new lane
      const freeIdx = lanes.findIndex((l) => l.hash === null);
      const refHint = commit.refs[0] ? classifyRef(commit.refs[0]).color : null;
      color = refHint ?? nextColor();
      if (freeIdx >= 0) {
        lane = freeIdx;
        lanes[lane] = { hash: commit.hash, color };
      } else {
        lane = lanes.length;
        lanes.push({ hash: commit.hash, color });
      }
    }

    // Pass-through incoming lines for other active lanes
    for (let i = 0; i < prevLanes.length; i++) {
      if (prevLanes[i].hash && prevLanes[i].hash !== commit.hash) {
        incoming.push({ fromLane: i, toLane: i, color: prevLanes[i].color });
      } else if (i === lane && prevLanes[i].hash === commit.hash) {
        incoming.push({ fromLane: i, toLane: i, color: prevLanes[i].color });
      }
    }

    // Advance lanes to commit parents
    const outgoing: GraphEdge[] = [];
    if (commit.parents.length === 0) {
      lanes[lane].hash = null;
    } else {
      const firstParent = commit.parents[0];
      // If another lane already expects firstParent, merge into it
      const existingFirst = lanes.findIndex((l, idx) => idx !== lane && l.hash === firstParent);
      if (existingFirst >= 0) {
        outgoing.push({ fromLane: lane, toLane: existingFirst, color });
        lanes[lane].hash = null;
      } else {
        lanes[lane].hash = firstParent;
        outgoing.push({ fromLane: lane, toLane: lane, color });
      }

      // Additional parents (merge commits)
      for (let p = 1; p < commit.parents.length; p++) {
        const parentHash = commit.parents[p];
        const existing = lanes.findIndex((l) => l.hash === parentHash);
        if (existing >= 0) {
          outgoing.push({ fromLane: lane, toLane: existing, color: lanes[existing].color, isMerge: true });
        } else {
          const branchColor = nextColor();
          const freeIdx = lanes.findIndex((l) => l.hash === null);
          if (freeIdx >= 0) {
            lanes[freeIdx] = { hash: parentHash, color: branchColor };
            outgoing.push({ fromLane: lane, toLane: freeIdx, color: branchColor, isMerge: true });
          } else {
            const newIdx = lanes.length;
            lanes.push({ hash: parentHash, color: branchColor });
            outgoing.push({ fromLane: lane, toLane: newIdx, color: branchColor, isMerge: true });
          }
        }
      }
    }

    // Pass-through outgoing lines for unrelated active lanes
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i].hash && i !== lane) {
        const alreadyDrawn = outgoing.some((e) => e.fromLane === i && e.toLane === i);
        if (!alreadyDrawn) {
          outgoing.push({ fromLane: i, toLane: i, color: lanes[i].color });
        }
      }
    }

    // Trim trailing empty slots
    while (lanes.length > 0 && lanes[lanes.length - 1].hash === null) {
      lanes.pop();
    }

    const rowWidth = Math.max(lane + 1, lanes.length, prevLanes.length);
    if (rowWidth > maxLanesSeen) maxLanesSeen = rowWidth;

    nodes.push({
      commit,
      lane,
      color,
      row,
      incoming,
      outgoing,
      laneCount: rowWidth,
    });
  }

  for (const n of nodes) {
    n.laneCount = Math.min(Math.max(n.laneCount, maxLanesSeen), 8);
  }
  return nodes;
}
