import { req } from '../lib/api';
import { areaContextSection, AREA_PROMPT, buildAreaTools } from './area-design-tools';
import { compileDrawing, drawing } from './area-blueprint';
import type { FloorPlan } from './office-building';
import type { SceneDescriptor } from './pixel-scene';
type Call = { id: string; name: string; arguments: Record<string, unknown> };
type Message = { role: string; content: string; toolCalls?: Call[]; toolCallId?: string };
export type DesignSession = { settingsJson: string; messages: Message[]; provider?: string };
export function createDraft(plan: FloorPlan): DesignSession {
  return { settingsJson: JSON.stringify({ areaDraft: { plan, revision: 0, history: [] } }), messages: [] };
}
export function preview(thread: DesignSession) {
  const { plan, revision, history } = JSON.parse(thread.settingsJson).areaDraft;
  const free = plan.blueprint ? compileDrawing(drawing(plan.blueprint)) : null;
  return {
    plan: plan as FloorPlan,
    revision,
    canUndo: history.length > 0,
    scene: free?.scene as SceneDescriptor | undefined,
    issues: free?.issues,
  };
}
export function undoDraft(thread: DesignSession) {
  const result = buildAreaTools(thread)
    .find((t) => t.name === 'area_undo')!
    .run({});
  const data = JSON.parse(result);
  if (!data.ok) throw Error(data.error);
  return preview(thread);
}
export async function design(
  thread: DesignSession,
  prompt: string,
  signal: AbortSignal,
  update: (text: string) => void,
) {
  const tools = buildAreaTools(thread);
  const messages: Message[] = [...thread.messages, { role: 'user', content: prompt }];
  for (let round = 0; round < 16; round++) {
    // oxlint-disable-next-line no-await-in-loop -- Multi-turn design loop feeds each round's tool output into the next.
    const response = await req<{ content: string; toolCalls: Call[] }>('/api/agent-visual/design', {
      method: 'POST',
      signal,
      body: JSON.stringify({
        provider: thread.provider || null,
        system: AREA_PROMPT + areaContextSection(thread.settingsJson),
        messages,
        tools: tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
      }),
    });
    if (signal.aborted) return;
    if (!response.toolCalls.length) {
      thread.messages = [
        ...thread.messages,
        { role: 'user', content: prompt },
        { role: 'assistant', content: response.content || 'Review the updated design.' },
      ].slice(-12);
      update('');
      return;
    }
    messages.push({ role: 'assistant', ...response });
    for (const call of response.toolCalls) {
      const tool = tools.find((t) => t.name === call.name);
      if (!tool) throw Error('Unsupported design tool.');
      const result = tool.run(call.arguments);
      messages.push({ role: 'tool', content: result, toolCallId: call.id });
      const feedback = JSON.parse(result);
      update(feedback.ok ? call.name.replace(/^area_/, '').replaceAll('_', ' ') : feedback.error);
    }
  }
  throw Error('Review the current design before continuing.');
}
