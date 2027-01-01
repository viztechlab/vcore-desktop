/**
 * Provider presets for AI Backends & Providers.
 *
 * Mirrors the provider catalogue OpenChamber exposes (models.dev / OpenCode),
 * trimmed to providers that can be reached with the wire protocols this app
 * speaks: OpenAI Chat Completions, OpenAI Responses and Anthropic Messages.
 * `defaultUrl` is the base URL the client appends `/chat/completions` to
 * (unless `useFullUrl` is set on the backend).
 */
export type AuthMode = 'api_key' | 'oauth';

export interface ProviderCatalogEntry {
  value: string;
  label: string;
  defaultUrl: string;
  apiType: 'chat-completions' | 'responses' | 'messages';
  placeholder: string;
  keyOptional: boolean;
  /** Short tag rendered next to the provider in pickers. */
  badge?: string;
  /** Supported authentication modes, most preferred first. Defaults to ['api_key']. */
  authModes?: readonly AuthMode[];
  /** Label of the OAuth sign-in method (OpenChamber parity). */
  oauthLabel?: string;
}

export const PROVIDER_CATALOG: readonly ProviderCatalogEntry[] = [
  // ── Popular first-party providers ────────────────────────────────────────
  { value: 'opencode_local', label: 'OpenCode Free (Local CLI)', defaultUrl: '', apiType: 'chat-completions', placeholder: 'deepseek-v4.1-flash-free', keyOptional: true, badge: 'Free' },
  { value: 'opencode_zen', label: 'OpenCode Zen (Console)', defaultUrl: 'https://opencode.ai/inference/openai/v1', apiType: 'chat-completions', placeholder: 'deepseek-v4.1-flash-free', keyOptional: true, badge: 'Popular', authModes: ['api_key', 'oauth'], oauthLabel: 'OpenCode account' },
  { value: 'opencode_go', label: 'OpenCode Go (Subscription)', defaultUrl: 'https://opencode.ai/zen/go/v1', apiType: 'chat-completions', placeholder: 'deepseek-v4.1-flash', keyOptional: false, badge: 'Popular' },
  { value: 'openai', label: 'OpenAI', defaultUrl: 'https://api.openai.com/v1', apiType: 'chat-completions', placeholder: 'gpt-4o', keyOptional: false, badge: 'Popular' },
  { value: 'anthropic', label: 'Anthropic', defaultUrl: 'https://api.anthropic.com/v1', apiType: 'messages', placeholder: 'claude-sonnet-4-6', keyOptional: false, badge: 'Popular', authModes: ['api_key', 'oauth'], oauthLabel: 'Claude Pro/Max' },
  { value: 'gemini', label: 'Google Gemini', defaultUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', apiType: 'chat-completions', placeholder: 'gemini-2.5-flash', keyOptional: false, badge: 'Popular' },
  { value: 'openrouter', label: 'OpenRouter', defaultUrl: 'https://openrouter.ai/api/v1', apiType: 'chat-completions', placeholder: 'anthropic/claude-sonnet-4', keyOptional: false, badge: 'Popular' },
  { value: 'github_copilot', label: 'GitHub Copilot', defaultUrl: 'https://api.githubcopilot.com', apiType: 'chat-completions', placeholder: 'gpt-4o', keyOptional: true, badge: 'Popular', authModes: ['oauth', 'api_key'], oauthLabel: 'GitHub Copilot' },
  { value: 'xai', label: 'xAI (Grok)', defaultUrl: 'https://api.x.ai/v1', apiType: 'chat-completions', placeholder: 'grok-4', keyOptional: false, badge: 'Popular' },
  { value: 'deepseek', label: 'DeepSeek', defaultUrl: 'https://api.deepseek.com/v1', apiType: 'chat-completions', placeholder: 'deepseek-chat', keyOptional: false, badge: 'Popular' },
  { value: 'groq', label: 'Groq', defaultUrl: 'https://api.groq.com/openai/v1', apiType: 'chat-completions', placeholder: 'llama-3.3-70b-versatile', keyOptional: false, badge: 'Popular' },
  { value: 'mistral', label: 'Mistral AI', defaultUrl: 'https://api.mistral.ai/v1', apiType: 'chat-completions', placeholder: 'mistral-large-latest', keyOptional: false, badge: 'Popular' },
  { value: 'openai_codex', label: 'OpenAI Codex (Responses)', defaultUrl: 'https://chatgpt.com/backend-api/codex', apiType: 'responses', placeholder: 'gpt-5-codex', keyOptional: true, authModes: ['oauth', 'api_key'], oauthLabel: 'ChatGPT Plus/Pro (Codex)' },
  { value: 'gemini_oauth', label: 'Google Gemini (OAuth)', defaultUrl: '', apiType: 'chat-completions', placeholder: 'gemini-2.5-pro', keyOptional: true },
  { value: 'azure_openai', label: 'Azure OpenAI', defaultUrl: '', apiType: 'chat-completions', placeholder: 'gpt-4o', keyOptional: false },
  { value: 'm365_copilot', label: 'Microsoft 365 Copilot', defaultUrl: '', apiType: 'chat-completions', placeholder: 'gpt-4o', keyOptional: true },
  { value: 'antigravity', label: 'Antigravity Built-in (agy CLI)', defaultUrl: '', apiType: 'chat-completions', placeholder: 'gemini-4-hydrogen', keyOptional: true, badge: 'CLI Agent' },
  { value: 'claude_code', label: 'Claude Code Built-in (claude CLI)', defaultUrl: '', apiType: 'messages', placeholder: 'sonnet', keyOptional: true, badge: 'CLI Agent' },
  { value: 'codex_cli', label: 'OpenAI Codex Built-in (codex CLI)', defaultUrl: '', apiType: 'responses', placeholder: 'gpt-5-codex', keyOptional: true, badge: 'CLI Agent' },
  { value: 'copilot_cli', label: 'GitHub Copilot Built-in (copilot CLI)', defaultUrl: '', apiType: 'chat-completions', placeholder: 'default', keyOptional: true, badge: 'CLI Agent' },
  { value: 'gemini_cli', label: 'Gemini CLI Built-in (gemini CLI)', defaultUrl: '', apiType: 'chat-completions', placeholder: 'gemini-2.5-pro', keyOptional: true, badge: 'CLI Agent' },
  { value: 'opencode_acp', label: 'OpenCode ACP Built-in (opencode CLI)', defaultUrl: '', apiType: 'chat-completions', placeholder: 'default', keyOptional: true, badge: 'CLI Agent' },
  { value: 'cursor_cli', label: 'Cursor Agent Built-in (cursor-agent CLI)', defaultUrl: '', apiType: 'chat-completions', placeholder: 'auto', keyOptional: true, badge: 'CLI Agent' },
  { value: 'kiro_cli', label: 'Kiro CLI Built-in (kiro-cli)', defaultUrl: '', apiType: 'chat-completions', placeholder: 'default', keyOptional: true, badge: 'CLI Agent' },
  { value: 'qwen_code', label: 'Qwen Code Built-in (qwen CLI)', defaultUrl: '', apiType: 'chat-completions', placeholder: 'qwen3-coder-plus', keyOptional: true, badge: 'CLI Agent' },
  { value: 'cline_cli', label: 'Cline CLI Built-in (cline CLI)', defaultUrl: '', apiType: 'chat-completions', placeholder: 'default', keyOptional: true, badge: 'CLI Agent' },

  // ── Gateways & cloud inference ───────────────────────────────────────────
  { value: 'vercel_ai_gateway', label: 'Vercel AI Gateway', defaultUrl: 'https://ai-gateway.vercel.sh/v1', apiType: 'chat-completions', placeholder: 'anthropic/claude-sonnet-4', keyOptional: false, badge: 'Gateway' },
  { value: 'togetherai', label: 'Together AI', defaultUrl: 'https://api.together.xyz/v1', apiType: 'chat-completions', placeholder: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', keyOptional: false },
  { value: 'fireworks_ai', label: 'Fireworks AI', defaultUrl: 'https://api.fireworks.ai/inference/v1', apiType: 'chat-completions', placeholder: 'accounts/fireworks/models/llama-v3p3-70b-instruct', keyOptional: false },
  { value: 'perplexity', label: 'Perplexity', defaultUrl: 'https://api.perplexity.ai', apiType: 'chat-completions', placeholder: 'sonar-pro', keyOptional: false },
  { value: 'cerebras', label: 'Cerebras', defaultUrl: 'https://api.cerebras.ai/v1', apiType: 'chat-completions', placeholder: 'llama-3.3-70b', keyOptional: false },
  { value: 'cohere', label: 'Cohere', defaultUrl: 'https://api.cohere.ai/compatibility/v1', apiType: 'chat-completions', placeholder: 'command-a-03-2025', keyOptional: false },
  { value: 'moonshotai', label: 'Moonshot AI (Kimi)', defaultUrl: 'https://api.moonshot.ai/v1', apiType: 'chat-completions', placeholder: 'kimi-k2-0905-preview', keyOptional: false },
  { value: 'zhipuai', label: 'Zhipu AI (GLM)', defaultUrl: 'https://open.bigmodel.cn/api/paas/v4', apiType: 'chat-completions', placeholder: 'glm-4.6', keyOptional: false },
  { value: 'minimax', label: 'MiniMax', defaultUrl: 'https://api.minimax.io/anthropic/v1', apiType: 'messages', placeholder: 'MiniMax-M2', keyOptional: false },
  { value: 'alibaba', label: 'Alibaba Cloud (Qwen / DashScope)', defaultUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', apiType: 'chat-completions', placeholder: 'qwen-max', keyOptional: false },
  { value: 'nvidia', label: 'NVIDIA NIM', defaultUrl: 'https://integrate.api.nvidia.com/v1', apiType: 'chat-completions', placeholder: 'meta/llama-3.3-70b-instruct', keyOptional: false },
  { value: 'sambanova', label: 'SambaNova', defaultUrl: 'https://api.sambanova.ai/v1', apiType: 'chat-completions', placeholder: 'Llama-3.3-70B-Instruct', keyOptional: false },
  { value: 'nebius', label: 'Nebius Token Factory', defaultUrl: 'https://api.tokenfactory.nebius.com/v1', apiType: 'chat-completions', placeholder: 'Qwen/Qwen3-235B-A22B', keyOptional: false },
  { value: 'deepinfra', label: 'DeepInfra', defaultUrl: 'https://api.deepinfra.com/v1/openai', apiType: 'chat-completions', placeholder: 'deepseek-ai/DeepSeek-V3', keyOptional: false },
  { value: 'baseten', label: 'Baseten', defaultUrl: 'https://inference.baseten.co/v1', apiType: 'chat-completions', placeholder: 'deepseek-ai/DeepSeek-V3-0324', keyOptional: false },
  { value: 'huggingface', label: 'Hugging Face', defaultUrl: 'https://router.huggingface.co/v1', apiType: 'chat-completions', placeholder: 'meta-llama/Llama-3.1-8B-Instruct', keyOptional: false },
  { value: 'venice', label: 'Venice AI', defaultUrl: 'https://api.venice.ai/api/v1', apiType: 'chat-completions', placeholder: 'llama-3.3-70b', keyOptional: false },
  { value: 'ollama_cloud', label: 'Ollama Cloud', defaultUrl: 'https://ollama.com/v1', apiType: 'chat-completions', placeholder: 'gpt-oss:120b', keyOptional: false },
  { value: 'nano_gpt', label: 'NanoGPT', defaultUrl: 'https://nano-gpt.com/api/v1', apiType: 'chat-completions', placeholder: 'gpt-4o', keyOptional: false },
  { value: 'evroc', label: 'evroc', defaultUrl: 'https://models.think.evroc.com/v1', apiType: 'chat-completions', placeholder: 'meta-llama/Llama-3.3-70B-Instruct', keyOptional: false },
  { value: 'wafer', label: 'Wafer', defaultUrl: 'https://pass.wafer.ai/v1', apiType: 'chat-completions', placeholder: 'Qwen/Qwen3-235B-A22B', keyOptional: false },

  // ── Coding-plan subscriptions ────────────────────────────────────────────
  { value: 'kimi_for_coding', label: 'Kimi For Coding', defaultUrl: 'https://api.kimi.ai/coding/v1', apiType: 'chat-completions', placeholder: 'kimi-k2-turbo-preview', keyOptional: false, badge: 'Coding plan' },
  { value: 'zai_coding_plan', label: 'Z.AI Coding Plan', defaultUrl: 'https://api.z.ai/api/coding/paas/v4', apiType: 'chat-completions', placeholder: 'glm-4.6', keyOptional: false, badge: 'Coding plan' },
  { value: 'zhipuai_coding_plan', label: 'Zhipu AI Coding Plan', defaultUrl: 'https://open.bigmodel.cn/api/coding/paas/v4', apiType: 'chat-completions', placeholder: 'glm-4.6', keyOptional: false, badge: 'Coding plan' },
  { value: 'minimax_coding_plan', label: 'MiniMax Token Plan', defaultUrl: 'https://api.minimax.io/anthropic/v1', apiType: 'messages', placeholder: 'MiniMax-M2', keyOptional: false, badge: 'Coding plan' },
  { value: 'minimax_cn_coding_plan', label: 'MiniMax Token Plan (CN)', defaultUrl: 'https://api.minimax.cn/anthropic/v1', apiType: 'messages', placeholder: 'MiniMax-M2', keyOptional: false, badge: 'Coding plan' },
  { value: 'alibaba_coding_plan', label: 'Alibaba Coding Plan', defaultUrl: 'https://coding-intl.dashscope.aliyuncs.com/v1', apiType: 'chat-completions', placeholder: 'qwen3-coder-plus', keyOptional: false, badge: 'Coding plan' },
  { value: 'bailian_coding_plan', label: 'Bailian Coding Plan', defaultUrl: 'https://coding.dashscope.aliyuncs.com/v1', apiType: 'chat-completions', placeholder: 'qwen3-coder-plus', keyOptional: false, badge: 'Coding plan' },
  { value: 'cline_pass', label: 'ClinePass', defaultUrl: 'https://api.cline.bot/api/v1', apiType: 'chat-completions', placeholder: 'claude-sonnet-4', keyOptional: false, badge: 'Coding plan' },

  // ── Local runtimes & custom endpoints ────────────────────────────────────
  { value: 'ollama', label: 'Ollama (local)', defaultUrl: 'http://127.0.0.1:11434/v1', apiType: 'chat-completions', placeholder: 'qwen2.5-coder:14b', keyOptional: true, badge: 'Local' },
  { value: 'lmstudio', label: 'LM Studio', defaultUrl: 'http://127.0.0.1:1234/v1', apiType: 'chat-completions', placeholder: 'local-model', keyOptional: true, badge: 'Local' },
  { value: 'llama_cpp', label: 'llama.cpp', defaultUrl: 'http://127.0.0.1:8080/v1', apiType: 'chat-completions', placeholder: 'local-model', keyOptional: true, badge: 'Local' },
  { value: 'custom', label: 'Custom / OpenAI-compatible', defaultUrl: 'http://127.0.0.1:11434/v1', apiType: 'chat-completions', placeholder: 'qwen2.5-coder:14b', keyOptional: true, badge: 'Custom' },

  // ── Meta-provider ────────────────────────────────────────────────────────
  { value: 'orchestrator', label: 'Orchestrator (Multi-Model)', defaultUrl: '', apiType: 'chat-completions', placeholder: 'orchestrator', keyOptional: true },
];

/** "OpenCode Zen (Free / Console)" -> "OpenCode Zen"; unknown types -> "Foo Bar". */
export function providerTypeLabel(providerType: string): string {
  const catalog = PROVIDER_CATALOG.find((p) => p.value === providerType);
  if (catalog) {
    const short = catalog.label.replace(/\s*\([^)]*\)\s*$/, '').trim();
    return short || catalog.label;
  }
  return (
    providerType
      .split(/[_-]+/)
      .filter(Boolean)
      .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
      .join(' ') || providerType
  );
}

/** Name prefilled when creating a new backend for this provider type. */
export function providerDefaultName(providerType: string): string {
  if (providerType === 'orchestrator') return 'Multi-Model Orchestrator';
  if (providerType === 'custom') return 'Custom Backend';
  const catalog = PROVIDER_CATALOG.find((p) => p.value === providerType);
  return catalog ? providerTypeLabel(providerType) : '';
}

/** Authentication modes supported by a provider, most preferred first. */
export function providerAuthModes(providerType: string): AuthMode[] {
  const entry = PROVIDER_CATALOG.find((p) => p.value === providerType);
  if (entry?.authModes && entry.authModes.length) return [...entry.authModes];
  return ['api_key'];
}

export function providerDefaultAuthMode(providerType: string): AuthMode {
  return providerAuthModes(providerType)[0] || 'api_key';
}

export function providerSupportsOAuth(providerType: string): boolean {
  return providerAuthModes(providerType).includes('oauth');
}

export const CLI_AGENT_PROVIDER_TYPES = new Set<string>([
  'antigravity',
  'claude_code',
  'codex_cli',
  'copilot_cli',
  'gemini_cli',
  'opencode_acp',
  'cursor_cli',
  'kiro_cli',
  'qwen_code',
  'cline_cli',
]);

export function isCliAgentProvider(providerType?: string | null): boolean {
  return Boolean(providerType && CLI_AGENT_PROVIDER_TYPES.has(providerType));
}

export function cliAgentShortName(providerType?: string | null): string {
  switch (providerType) {
    case 'antigravity':
      return 'AGY';
    case 'claude_code':
      return 'Claude Code';
    case 'codex_cli':
      return 'Codex';
    case 'copilot_cli':
      return 'Copilot';
    case 'gemini_cli':
      return 'Gemini CLI';
    case 'opencode_acp':
      return 'OpenCode';
    case 'cursor_cli':
      return 'Cursor';
    case 'kiro_cli':
      return 'Kiro';
    case 'qwen_code':
      return 'Qwen Code';
    case 'cline_cli':
      return 'Cline';
    default:
      return providerTypeLabel(providerType || 'CLI Agent');
  }
}

export function providerOAuthLabel(providerType: string): string | null {
  const entry = PROVIDER_CATALOG.find((p) => p.value === providerType);
  return entry?.oauthLabel ?? null;
}
