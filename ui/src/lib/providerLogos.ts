/**
 * Provider logo resolution for the AI Backends panel.
 *
 * SVG marks are bundled under `src/assets/provider-logos` (the same marks
 * OpenChamber ships, plus models.dev logos for the remaining providers).
 * They are drawn as CSS masks, so they inherit colour from the theme and work
 * both inside gradient tiles and as plain inline icons.
 */
const logoModules = import.meta.glob<string>('../assets/provider-logos/*.svg', {
  eager: true,
  import: 'default',
});

const LOGO_BY_ID = new Map<string, string>();
for (const [path, url] of Object.entries(logoModules)) {
  const match = path.match(/provider-logos\/([^/]+)\.svg$/i);
  if (match?.[1] && url) LOGO_BY_ID.set(match[1].toLowerCase(), url);
}

/** providerType -> bundled logo id when they differ. */
const PROVIDER_LOGO_ALIAS: Record<string, string> = {
  opencode_local: 'opencode',
  opencode_zen: 'opencode',
  opencode_go: 'opencode-go',
  openai_codex: 'openai',
  gemini: 'google',
  gemini_oauth: 'google',
  agy: 'antigravity',
  github_copilot: 'github-copilot',
  vercel_ai_gateway: 'vercel',
  azure_openai: 'azure',
  fireworks_ai: 'fireworks-ai',
  kimi_for_coding: 'kimi-for-coding',
  zai_coding_plan: 'zai-coding-plan',
  zhipuai_coding_plan: 'zhipuai-coding-plan',
  minimax_coding_plan: 'minimax-coding-plan',
  minimax_cn_coding_plan: 'minimax-cn-coding-plan',
  alibaba_coding_plan: 'alibaba-coding-plan',
  bailian_coding_plan: 'bailian-coding-plan',
  cline_pass: 'cline',
  ollama_cloud: 'ollama-cloud',
  nano_gpt: 'nano-gpt',
  wafer: 'wafer.ai',
  claude: 'anthropic',
  claude_code: 'claude-code',
  codex: 'openai',
  codex_cli: 'openai',
  copilot_cli: 'github-copilot',
  gemini_cli: 'google',
  opencode_acp: 'opencode',
  cursor_cli: 'cursor',
  kiro_cli: 'kiro',
  qwen_code: 'alibaba',
  cline_cli: 'cline',
  chatgpt: 'openai',
  grok: 'xai',
};

export function providerLogoSrc(providerType?: string | null): string | null {
  const raw = (providerType || '').trim().toLowerCase();
  if (!raw) return null;
  const hyphen = raw.replace(/_/g, '-');
  const candidates = [
    raw,
    hyphen,
    PROVIDER_LOGO_ALIAS[raw],
    PROVIDER_LOGO_ALIAS[hyphen],
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const hit = LOGO_BY_ID.get(candidate);
    if (hit) return hit;
  }
  return null;
}
