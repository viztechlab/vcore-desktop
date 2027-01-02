/**
 * Shared helpers for rendering live tool activity the way opencode's timeline
 * does: quiet tool rows, opencode-style activity summaries and compact live
 * status words (Working / Thinking / Waiting for shell / ...).
 *
 * Kept free of React imports so TurnWorkFold, ToolCallsGroup, MessageThinking
 * and ChatStage can all share the exact same classification.
 */

export interface ActivityToolCallLike {
  id?: string;
  name: string;
  args?: unknown;
  arguments?: unknown;
  status?: string;
  result?: unknown;
  resultPreview?: string;
  resultChars?: number;
  durationMs?: number;
}

export function parseToolArgs(tc: ActivityToolCallLike): Record<string, unknown> {
  const raw = tc.args ?? tc.arguments;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // ignore partial JSON
    }
  }
  return {};
}

export function isRunningToolStatus(status?: string): boolean {
  return status === 'running' || status === 'streaming';
}

export function isFailedToolStatus(status?: string): boolean {
  return status === 'error' || status === 'failed';
}

export function clipText(raw: string, max: number): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

export function basenameOf(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/[\\/]+$/, '');
  if (!cleaned) return '';
  const seg = cleaned.split(/[\\/]/).pop() ?? '';
  return clipText(seg, 40);
}

export function hostOf(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  try {
    return new URL(raw.trim()).hostname.replace(/^www\./, '');
  } catch {
    return clipText(raw, 32);
  }
}

const SHELL_COMMAND_TOOLS = new Set(['run_command', 'terminal_run']);
const EDIT_TOOLS = new Set(['write_file', 'edit', 'apply_patch', 'delete_file', 'move_file', 'rename']);
const READ_TOOLS = new Set(['read_file', 'list_files']);
const SEARCH_TOOLS = new Set(['glob', 'grep', 'lsp']);
const RESEARCH_TOOLS = new Set(['websearch', 'web_search', 'webfetch', 'web_fetch', 'http_request']);
const SUBAGENT_TOOLS = new Set(['task', 'subagent']);

export function isEditToolName(name: string): boolean {
  return EDIT_TOOLS.has(name);
}

export function isReadToolName(name: string): boolean {
  return READ_TOOLS.has(name);
}

export function isSearchToolName(name: string): boolean {
  return SEARCH_TOOLS.has(name);
}

/** True for tools that run a foreground shell command (opencode's `shell`). */
export function isShellCommandTool(tc: ActivityToolCallLike): boolean {
  if (SHELL_COMMAND_TOOLS.has(tc.name)) return true;
  if (tc.name === 'terminal') {
    const args = parseToolArgs(tc);
    const action = typeof args.action === 'string' ? args.action : '';
    return action === 'run' && typeof args.command === 'string' && args.command.trim().length > 0;
  }
  return false;
}

export function isRunningShellTool(tc: ActivityToolCallLike): boolean {
  return isShellCommandTool(tc) && isRunningToolStatus(tc.status);
}

export function hasRunningShell(tools: ReadonlyArray<ActivityToolCallLike>): boolean {
  return tools.some(isRunningShellTool);
}

export function shellCommandOf(tc: ActivityToolCallLike): string {
  if (!isShellCommandTool(tc)) return '';
  const args = parseToolArgs(tc);
  return typeof args.command === 'string' ? args.command.trim() : '';
}

export function shellSessionIdOf(tc: ActivityToolCallLike): string | undefined {
  const res =
    tc.result && typeof tc.result === 'object' && !Array.isArray(tc.result)
      ? (tc.result as Record<string, unknown>)
      : null;
  const fromResult = res?.sessionId ?? res?.id;
  if (typeof fromResult === 'string' && fromResult) return fromResult;
  const args = parseToolArgs(tc);
  const fromArgs = args.sessionId;
  return typeof fromArgs === 'string' && fromArgs ? fromArgs : undefined;
}

export function runningShellSessionId(tools: ReadonlyArray<ActivityToolCallLike>): string | undefined {
  for (let i = tools.length - 1; i >= 0; i--) {
    const tc = tools[i];
    if (!isRunningShellTool(tc)) continue;
    const id = shellSessionIdOf(tc);
    if (id) return id;
  }
  return undefined;
}

export function isSubagentTool(tc: ActivityToolCallLike): boolean {
  if (!SUBAGENT_TOOLS.has(tc.name)) return false;
  const args = parseToolArgs(tc);
  return args.background !== true;
}

export function runningSubagentCount(tools: ReadonlyArray<ActivityToolCallLike>): number {
  return tools.filter((tc) => isRunningToolStatus(tc.status) && isSubagentTool(tc)).length;
}

export function hasRunningQuestion(tools: ReadonlyArray<ActivityToolCallLike>): boolean {
  return tools.some((tc) => {
    if (!isRunningToolStatus(tc.status)) return false;
    if (tc.name === 'question') return true;
    if (tc.name === 'vcore_render') {
      return Boolean(parseToolArgs(tc).waitForResponse);
    }
    return false;
  });
}

const TOOL_LABELS: Record<string, string> = {
  read_file: 'Read',
  list_files: 'List',
  edit: 'Edit',
  write_file: 'Write',
  apply_patch: 'Patch',
  delete_file: 'Delete',
  move_file: 'Move',
  rename: 'Rename',
  grep: 'Grep',
  glob: 'Glob',
  lsp: 'LSP',
  websearch: 'Web Search',
  web_search: 'Web Search',
  webfetch: 'Webfetch',
  web_fetch: 'Webfetch',
  http_request: 'Fetch',
  run_command: 'Shell',
  terminal_run: 'Shell',
  terminal_read: 'Shell output',
  terminal: 'Terminal',
  run_task: 'Task',
  process_list: 'Processes',
  process_kill: 'Stop process',
  git_status: 'Git status',
  git_diff: 'Git diff',
  git_log: 'Git log',
  git_inspect: 'Git',
  git_commit: 'Git commit',
  git_push: 'Git push',
  git: 'Git',
  question: 'Question',
  update_focus: 'Focus',
  vcore_render: 'Render',
  generate_image: 'Generate image',
  preview_open: 'Preview',
  vcore_setup_guide: 'Setup guide',
  vcore_settings: 'Settings',
  automation: 'Automation',
  tool_search: 'Tool search',
  plan_create: 'Plan',
  plan_update: 'Plan',
  plan_list: 'Plan',
  note_create: 'Note',
  note_delete: 'Note',
  note_list: 'Note',
  todo_add: 'Todo',
  todo_update: 'Todo',
  todo_delete: 'Todo',
  todo_write: 'Todo',
  todo_list: 'Todo',
  task: 'Task',
  team_send_message: 'Message',
};

export function toolLabel(tc: ActivityToolCallLike): string {
  if (tc.name === 'agy_step') {
    const name = String(parseToolArgs(tc).tool ?? 'Step').replace(/[_-]+/g, ' ');
    return name.charAt(0).toUpperCase() + name.slice(1);
  }
  const known = TOOL_LABELS[tc.name];
  if (known) return known;
  const friendly = tc.name
    .replace(/^mcp_[^_]+_/, '')
    .replace(/[_-]+/g, ' ')
    .trim();
  if (!friendly) return 'Tool';
  return friendly[0].toUpperCase() + friendly.slice(1);
}

function firstString(...values: unknown[]): string {
  for (const v of values) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

export interface ToolSubject {
  text: string;
  mono?: boolean;
  title?: string;
}

/** The secondary text beside a tool's title (file path, command, query...). */
export function toolSubject(tc: ActivityToolCallLike): ToolSubject | null {
  const args = parseToolArgs(tc);
  if (tc.name === 'agy_step') {
    const p = (args.parameters ?? {}) as Record<string, unknown>;
    const text = firstString(p.CommandLine, p.Command, p.TargetFile, p.AbsolutePath, p.DirectoryPath, p.SearchPath,
      p.Query, p.Pattern, p.command, p.path, p.file_path, p.query, p.url);
    return text ? { text, mono: true } : null;
  }
  const path = firstString(args.path, args.file_path, args.file, args.filename, args.dir, args.from);
  switch (tc.name) {
    case 'read_file':
    case 'list_files':
    case 'edit':
    case 'write_file':
    case 'apply_patch':
    case 'delete_file':
    case 'move_file':
    case 'rename':
    case 'preview_open': {
      if (!path) return null;
      return { text: path, title: path };
    }
    case 'grep': {
      const pat = firstString(args.pattern, args.query);
      return pat ? { text: pat, mono: true, title: pat } : null;
    }
    case 'glob': {
      const pat = firstString(args.pattern);
      return pat ? { text: pat, mono: true, title: pat } : null;
    }
    case 'run_command':
    case 'terminal_run':
    case 'terminal': {
      const cmd = firstString(args.command);
      if (cmd) return { text: cmd, mono: true, title: cmd };
      const action = firstString(args.action);
      return action ? { text: action } : null;
    }
    case 'terminal_read':
      return firstString(args.sessionId) ? { text: firstString(args.sessionId), mono: true } : null;
    case 'websearch':
    case 'web_search': {
      const q = firstString(args.query);
      return q ? { text: q, title: q } : null;
    }
    case 'webfetch':
    case 'web_fetch':
    case 'http_request': {
      const url = firstString(args.url);
      const host = hostOf(url);
      return url ? { text: host || url, title: url } : null;
    }
    case 'update_focus': {
      const focus = firstString(args.focus);
      return focus ? { text: focus, title: focus } : null;
    }
    case 'run_task': {
      const lbl = firstString(args.label, args.query);
      return lbl ? { text: lbl, title: lbl } : null;
    }
    case 'task':
    case 'subagent': {
      const lbl = firstString(args.description, args.label, args.prompt, args.role, args.agent);
      return lbl ? { text: lbl, title: lbl } : null;
    }
    case 'question': {
      const q = firstString(args.question, args.title, args.text);
      return q ? { text: q, title: q } : null;
    }
    case 'vcore_render': {
      const title = firstString(args.title);
      return title ? { text: title } : null;
    }
    case 'generate_image': {
      const prompt = firstString(args.prompt);
      return prompt ? { text: prompt, title: prompt } : null;
    }
    case 'git':
    case 'git_status':
    case 'git_diff':
    case 'git_log':
    case 'git_inspect': {
      const sub = firstString(args.action, args.subcommand);
      return sub ? { text: sub, mono: true } : null;
    }
    default: {
      const generic = firstString(args.path, args.query, args.url, args.name, args.title, args.prompt, args.command);
      return generic ? { text: generic, title: generic } : null;
    }
  }
}

function countLabel(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * opencode-style activity summary: self-verbed clauses joined with `·`, e.g.
 * "Edited TurnWorkFold.tsx · Ran 1 command · Explored 2 files, 1 search".
 */
export function summarizeActivityLabel(calls: ReadonlyArray<ActivityToolCallLike>, thinkingCount = 0): string {
  if (calls.length && calls.every(t => t.name === 'agy_step')) {
    const failed = calls.filter(t => isFailedToolStatus(t.status)).length;
    return 'Antigravity · ' + calls.length + (calls.length === 1 ? ' step' : ' steps') +
      (failed ? ' · ' + failed + ' failed' : '') + ' · ' + String(parseToolArgs(calls[0]).location);
  }
  const changedFiles = new Set<string>();
  let changedWithoutPath = 0;
  const readFiles = new Set<string>();
  let readsWithoutPath = 0;
  let searches = 0;
  let commands = 0;
  let researched = 0;
  let subagents = 0;
  let genericTools = 0;
  let realSteps = 0;

  for (const tc of calls) {
    if (tc.name === 'update_focus') continue;
    realSteps++;
    const args = parseToolArgs(tc);
    const path = firstString(args.path, args.file_path, args.file, args.filename, args.dir, args.from, args.to);
    if (EDIT_TOOLS.has(tc.name)) {
      if (path) changedFiles.add(path);
      else changedWithoutPath++;
    } else if (READ_TOOLS.has(tc.name)) {
      if (path) readFiles.add(path);
      else readsWithoutPath++;
    } else if (SEARCH_TOOLS.has(tc.name)) {
      searches++;
    } else if (isShellCommandTool(tc) || tc.name === 'run_task') {
      commands++;
    } else if (RESEARCH_TOOLS.has(tc.name)) {
      researched++;
    } else if (SUBAGENT_TOOLS.has(tc.name) || tc.name === 'team_send_message') {
      subagents++;
    } else {
      genericTools++;
    }
  }

  const cars: string[] = [];
  const edited = changedFiles.size + changedWithoutPath;
  if (edited > 0) {
    if (changedFiles.size > 0) {
      const names = Array.from(changedFiles)
        .map((p) => basenameOf(p))
        .filter(Boolean);
      const shown = names.slice(0, 2);
      if (shown.length > 0) {
        const more = edited - shown.length;
        cars.push(`Edited ${shown.join(', ')}${more > 0 ? ` +${more}` : ''}`);
      } else {
        cars.push(`Edited ${countLabel(edited, 'file', 'files')}`);
      }
    } else {
      cars.push(`Edited ${countLabel(edited, 'file', 'files')}`);
    }
  }
  if (commands > 0) cars.push(`Ran ${countLabel(commands, 'command', 'commands')}`);
  if (genericTools > 0) cars.push(`Used ${countLabel(genericTools, 'tool', 'tools')}`);

  const explored = readFiles.size + readsWithoutPath;
  if (explored > 0 || searches > 0) {
    const clauses: string[] = [];
    if (explored > 0) clauses.push(`${explored} ${explored === 1 ? 'file' : 'files'}`);
    if (searches > 0) clauses.push(`${searches} ${searches === 1 ? 'search' : 'searches'}`);
    const hasLeadingWork = cars.length > 0;
    cars.push(`${hasLeadingWork ? 'Read' : 'Explored'} ${clauses.join(', ')}`);
  }
  if (researched > 0) cars.push(`Researched ${countLabel(researched, 'source', 'sources')}`);
  if (subagents > 0) cars.push(`Delegated ${countLabel(subagents, 'task', 'tasks')}`);

  if (cars.length === 0) {
    if (realSteps > 0) return countLabel(realSteps, 'step', 'steps');
    if (thinkingCount > 0) return 'Thought';
    return '';
  }
  return cars.join(' · ');
}

const GENERIC_THINKING_HEADLINES = new Set([
  'thinking',
  'thought',
  'thoughts',
  'reasoning',
  'analysis',
  'plan',
  'summary',
  'note',
  'notes',
]);

/** Extract the latest bold/heading line from a reasoning stream (opencode thought heading). */
export function extractReasoningHeading(thinking?: string | null): string | null {
  if (!thinking) return null;
  const lines = thinking.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    let candidate = '';
    const boldLine = line.match(/^\*\*([^*\n]{3,85})\*\*[:.\s]*$/);
    if (boldLine) {
      candidate = boldLine[1];
    } else {
      const boldLead = line.match(/^\*\*([^*\n]{3,75})\*\*(?:\s|$)/);
      if (boldLead) {
        candidate = boldLead[1];
      } else {
        const heading = line.match(/^#{1,4}\s+([^\n]{3,85})$/);
        if (heading) candidate = heading[1].replace(/\*\*/g, '');
      }
    }
    const cleaned = candidate.replace(/[:.\s]+$/, '').trim();
    if (!cleaned || cleaned.length < 4) continue;
    if (GENERIC_THINKING_HEADLINES.has(cleaned.toLowerCase())) continue;
    if (/^step\s+\d+$/i.test(cleaned)) continue;
    return clipText(cleaned, 68);
  }
  return null;
}

function lowerLeadingWord(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  const firstWord = trimmed.split(/\s+/)[0] ?? '';
  // Keep acronyms like UI, API, SSH, SQL, Rust/TypeScript unchanged
  if (/^[A-Z0-9]{2,}$/.test(firstWord)) return trimmed;
  if (/^[A-Z][a-z]/.test(firstWord) && !/^(Rust|TypeScript|JavaScript|Python|Git|SQLite|Tauri|Vite|Docker|Playwright)$/.test(firstWord)) {
    return trimmed[0].toLowerCase() + trimmed.slice(1);
  }
  return trimmed;
}

function patchTargetBasename(patch: unknown): string {
  if (typeof patch !== 'string') return '';
  const m = patch.match(/^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/m) || patch.match(/^\+\+\+\s+(?:b\/)?(.+)$/m);
  return m ? basenameOf(m[1]) : '';
}

function formatRunningToolAction(tc: ActivityToolCallLike): { label: string; specific: boolean } {
  const args = parseToolArgs(tc);
  const pathBase =
    basenameOf(args.path) ||
    basenameOf(args.file_path) ||
    basenameOf(args.file) ||
    basenameOf(args.from) ||
    basenameOf(args.dir);

  switch (tc.name) {
    case 'read_file':
      return pathBase ? { label: `Reading ${pathBase}`, specific: true } : { label: 'Reading file', specific: false };
    case 'list_files':
      return pathBase ? { label: `Listing ${pathBase}`, specific: true } : { label: 'Listing workspace files', specific: false };
    case 'edit':
      return pathBase ? { label: `Editing ${pathBase}`, specific: true } : { label: 'Editing file', specific: false };
    case 'write_file':
      return pathBase ? { label: `Writing ${pathBase}`, specific: true } : { label: 'Writing file', specific: false };
    case 'apply_patch': {
      const target = pathBase || patchTargetBasename(args.patch);
      return target ? { label: `Editing ${target}`, specific: true } : { label: 'Applying patch', specific: false };
    }
    case 'delete_file':
      return pathBase ? { label: `Deleting ${pathBase}`, specific: true } : { label: 'Deleting file', specific: false };
    case 'move_file':
      return pathBase ? { label: `Moving ${pathBase}`, specific: true } : { label: 'Moving file', specific: false };
    case 'grep': {
      const pat = typeof args.pattern === 'string' ? args.pattern : typeof args.query === 'string' ? args.query : '';
      return pat.trim() ? { label: `Searching "${clipText(pat, 28)}"`, specific: true } : { label: 'Searching codebase', specific: false };
    }
    case 'glob': {
      const pat = typeof args.pattern === 'string' ? args.pattern : '';
      return pat.trim() ? { label: `Finding ${clipText(pat, 28)}`, specific: true } : { label: 'Finding files', specific: false };
    }
    case 'terminal_run':
    case 'run_command': {
      const summary =
        (typeof args.summary === 'string' && args.summary.trim()) ||
        (typeof args.toolSummary === 'string' && args.toolSummary.trim()) ||
        (typeof args.description === 'string' && args.description.trim()) ||
        '';
      if (summary) {
        return { label: `Running ${clipText(lowerLeadingWord(summary), 48)}`, specific: true };
      }
      const cmd = typeof args.command === 'string' ? args.command.split(/\r?\n/)[0].trim() : '';
      return cmd ? { label: `Running ${clipText(cmd, 42)}`, specific: true } : { label: 'Running command', specific: false };
    }
    case 'run_task': {
      if (args.action === 'list') return { label: 'Listing workspace tasks', specific: true };
      const lbl = typeof args.label === 'string' ? args.label : typeof args.query === 'string' ? args.query : '';
      return lbl.trim() ? { label: `Running task ${clipText(lbl, 32)}`, specific: true } : { label: 'Running workspace task', specific: false };
    }
    case 'terminal': {
      const action = typeof args.action === 'string' ? args.action : '';
      if (action === 'run' && typeof args.command === 'string' && args.command.trim()) {
        return { label: `Running ${clipText(args.command.split(/\r?\n/)[0], 38)}`, specific: true };
      }
      if (action === 'read') return { label: 'Reading terminal output', specific: true };
      if (action === 'create') return { label: 'Opening terminal', specific: true };
      if (action === 'list') return { label: 'Checking terminals', specific: true };
      return { label: 'Using terminal', specific: false };
    }
    case 'terminal_read':
      return { label: 'Reading terminal output', specific: true };
    case 'process_list':
      return { label: 'Checking background jobs', specific: true };
    case 'process_kill':
      return { label: 'Stopping background job', specific: true };
    case 'git_status':
      return { label: 'Checking git status', specific: true };
    case 'git_diff':
      return { label: 'Checking git diff', specific: true };
    case 'git_log':
      return { label: 'Checking git history', specific: true };
    case 'git_inspect':
      return { label: 'Inspecting git commit', specific: true };
    case 'git_commit':
      return { label: 'Committing changes', specific: true };
    case 'git_push':
      return { label: 'Pushing to remote', specific: true };
    case 'git': {
      const sub = typeof args.action === 'string' ? args.action : typeof args.subcommand === 'string' ? args.subcommand : '';
      return sub ? { label: `Running git ${sub}`, specific: true } : { label: 'Running git', specific: false };
    }
    case 'lsp': {
      const action = typeof args.action === 'string' ? args.action.replace(/_/g, ' ') : '';
      return action ? { label: `Inspecting ${action}`, specific: true } : { label: 'Inspecting symbols', specific: false };
    }
    case 'websearch':
    case 'web_search': {
      const q = typeof args.query === 'string' ? args.query : '';
      return q.trim() ? { label: `Searching web for "${clipText(q, 28)}"`, specific: true } : { label: 'Searching the web', specific: false };
    }
    case 'webfetch':
    case 'web_fetch':
    case 'http_request': {
      const h = hostOf(args.url);
      return h ? { label: `Fetching ${h}`, specific: true } : { label: 'Fetching web page', specific: false };
    }
    case 'browser':
    case 'browser_open': {
      const action = typeof args.action === 'string' ? args.action : '';
      if (action === 'screenshot') return { label: 'Capturing page screenshot', specific: true };
      if (action === 'click') return { label: 'Clicking on page', specific: true };
      if (action === 'fill') return { label: 'Filling form field', specific: true };
      if (action === 'snapshot' || action === 'extract') return { label: 'Inspecting web page', specific: true };
      const h = hostOf(args.url);
      return h ? { label: `Browsing ${h}`, specific: true } : { label: 'Using browser', specific: false };
    }
    case 'preview_open':
      return pathBase ? { label: `Opening ${pathBase}`, specific: true } : { label: 'Opening preview', specific: false };
    case 'generate_image':
      return { label: 'Generating image', specific: true };
    case 'vcore_render':
      return { label: 'Rendering interactive view', specific: true };
    case 'question':
      return { label: 'Waiting for your answer', specific: true };
    case 'tool_search': {
      const q = typeof args.query === 'string' ? args.query : '';
      return q.trim() ? { label: `Finding tools for "${clipText(q, 24)}"`, specific: true } : { label: 'Finding tools', specific: false };
    }
    case 'plan_create':
      return { label: 'Creating plan', specific: true };
    case 'plan_update':
      return { label: 'Updating plan', specific: true };
    case 'plan_list':
      return { label: 'Checking plans', specific: true };
    case 'note_create':
    case 'note_delete':
      return { label: 'Updating notes', specific: true };
    case 'note_list':
      return { label: 'Checking notes', specific: true };
    case 'todo_add':
    case 'todo_update':
    case 'todo_delete':
    case 'todo_write':
      return { label: 'Updating tasks', specific: true };
    case 'todo_list':
      return { label: 'Checking tasks', specific: true };
    case 'task':
    case 'team_send_message': {
      const who =
        (typeof args.role === 'string' && args.role.trim()) ||
        (typeof args.to === 'string' && args.to.trim()) ||
        (typeof args.agent === 'string' && args.agent.trim()) ||
        '';
      return who ? { label: `Delegating to ${clipText(who, 28)}`, specific: true } : { label: 'Running subagent', specific: true };
    }
    case 'vcore_setup_guide':
      return { label: 'Reading setup guide', specific: true };
    case 'vcore_settings':
      return { label: 'Checking app settings', specific: true };
    case 'automation':
      return { label: 'Managing automation', specific: true };
    default: {
      const friendly = tc.name
        .replace(/^mcp_[^_]+_/, '')
        .replace(/[_-]+/g, ' ')
        .trim();
      return { label: `Running ${clipText(friendly || tc.name, 34)}`, specific: false };
    }
  }
}

function latestToolFocus(tools: ActivityToolCallLike[]): string | undefined {
  for (let i = tools.length - 1; i >= 0; i--) {
    if (tools[i].name !== 'update_focus') continue;
    const f = parseToolArgs(tools[i]).focus;
    if (typeof f === 'string' && f.trim()) return clipText(f.trim(), 72);
  }
  return undefined;
}

export function activityHeadline(tools: ActivityToolCallLike[], focus?: string, heading?: string | null) {
  const goal = focus?.trim() || latestToolFocus(tools);
  let latest: ActivityToolCallLike | undefined;
  for (let i=tools.length-1;i>=0;i--) {
    const tool=tools[i];
    if(tool.name==='update_focus') continue;
    latest ??= tool;
    if(isRunningToolStatus(tool.status)) { latest=tool; break; }
  }
  const args = latest ? parseToolArgs(latest) : {};
  if (latest?.name === 'agy_step') {
    const subject = toolSubject(latest)?.text;
    return clipText([String(args.location), toolLabel(latest), subject].filter(Boolean).join(' · '), 120);
  }
  const detail = firstString(args.summary,args.toolSummary,args.description);
  if (latest && isRunningToolStatus(latest.status)) {
    if(detail) return clipText(detail,120);
    if(goal) return clipText(goal,120);
    const action = formatRunningToolAction(latest);
    if(action.specific || !heading) return action.label;
  }
  if(goal || heading || detail) return clipText(goal || heading || detail,120);
  return latest ? formatRunningToolAction(latest).label : '';
}
