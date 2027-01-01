import type { MessageDto } from './api';

export interface RunTrace {
  step: number;
  runId?: string;
  usage?: {
    calls: number;
    tokens: number;
    seconds: number;
    cost?: {
      usd: number | null;
      lines: { id: string; model: string; input: number; output: number; cacheRead?: number; cacheWrite?: number; missing: number; usd: number | null }[];
    };
  };
  steps?: number;
  instructions?: string[];
  modified?: boolean;
  verified?: boolean;
  verification?: string;
  automaticCheck?: boolean;
  check?: { attempts: number; limit: number; blocked: boolean; pending: boolean; failed: boolean };
  stop?: string;
}

function traceOf(message: MessageDto) {
  return message.metadataJson?.harness as RunTrace | undefined;
}

export function reviewRun(messages: MessageDto[], selected: MessageDto) {
  const trace = traceOf(selected);
  const files = new Set<string>();
  const failed = new Set<string>();
  const pending = new Set<string>();
  const passed = new Set<string>();
  const models = new Set<string>();
  let request = '';
  for (const message of messages) {
    if (message.senderType === 'user') request = message.content;
    const record = traceOf(message);
    if (!record || (trace?.runId ? record.runId !== trace.runId : message !== selected)) continue;
    if (message.metadataJson?.model) models.add(message.metadataJson.model);
    for (const tool of message.toolCallsJson ?? []) {
      if (tool.status === 'error') failed.add(tool.name);
      else if (tool.status !== 'ok') pending.add(tool.name);
      else {
        passed.add(tool.name);
        if (!['write_file', 'edit', 'apply_patch', 'move_file', 'delete_file'].includes(tool.name)) continue;
        const args = (tool.arguments ?? tool.args) as Record<string, unknown> | undefined;
        for (const key of ['path', 'from', 'to']) {
          const value = args?.[key];
          if (typeof value === 'string') files.add(value);
        }
        if (tool.name === 'apply_patch') {
          const result = tool.result as { files?: unknown } | undefined;
          if (Array.isArray(result?.files)) {
            for (const item of result.files) {
              const path = typeof item === 'string' ? item : item?.path;
              if (typeof path === 'string') files.add(path);
            }
          }
        }
      }
    }
    if (message === selected) break;
  }
  return [
    request && 'Request · ' + request.slice(0, 1200),
    models.size && 'Models · ' + [...models].join(', '),
    passed.size && 'Successful tools · ' + [...passed].join(', '),
    files.size && 'Changed paths · ' + [...files].join(', '),
    failed.size && 'Tools with errors · ' + [...failed].join(', '),
    pending.size && 'Confirm outcomes · ' + [...pending].join(', '),
    trace?.verification && (trace.verified ? 'Passed · ' : 'Unverified · ') + trace.verification,
    trace?.stop && 'Stopped · ' + trace.stop,
    selected.content && 'Last response · ' + selected.content.slice(0, 1200),
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function compareModels(runs: MessageDto[]) {
  const scores = new Map<
    string,
    { runs: number; checked: number; passed: number; tokens: number; seconds: number }
  >();
  for (const run of runs) {
    const trace = traceOf(run);
    const model = (trace?.usage?.cost?.lines.length ?? 0) > 1 ? 'Mixed models' : run.metadataJson?.model;
    if (!trace || !model || run.status === 'streaming') continue;
    const score = scores.get(model) ?? { runs: 0, checked: 0, passed: 0, tokens: 0, seconds: 0 };
    score.runs++;
    score.tokens += trace.usage?.tokens ?? 0;
    score.seconds += trace.usage?.seconds ?? 0;
    if (trace.verification && trace.modified) {
      score.checked++;
      if (trace.verified) score.passed++;
    }
    scores.set(model, score);
  }
  return [...scores.entries()];
}
