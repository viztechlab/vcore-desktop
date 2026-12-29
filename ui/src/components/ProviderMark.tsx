import type { CSSProperties } from 'react';
import { Cpu, GitMerge } from 'lucide-react';
import { providerLogoSrc } from '../lib/providerLogos';

const PROVIDER_MARK_META: Record<string, { mono: string; from: string; to: string }> = {
  opencode_local: { mono: 'OC', from: '#0ea5e9', to: '#10b981' },
  opencode_zen: { mono: 'Z', from: '#0ea5e9', to: '#4f46e5' },
  opencode_go: { mono: 'G', from: '#10b981', to: '#0f766e' },
  orchestrator: { mono: 'O', from: '#f59e0b', to: '#dc2626' },
  anthropic: { mono: 'A', from: '#e08b6f', to: '#b4532a' },
  openai: { mono: 'AI', from: '#22c55e', to: '#0f766e' },
  openai_codex: { mono: 'CX', from: '#22c55e', to: '#0f766e' },
  gemini: { mono: 'G', from: '#4285f4', to: '#9b72cb' },
  gemini_oauth: { mono: 'G', from: '#4285f4', to: '#9b72cb' },
  openrouter: { mono: 'R', from: '#6366f1', to: '#8b5cf6' },
  vercel_ai_gateway: { mono: 'V', from: '#1f2937', to: '#4b5563' },
  azure_openai: { mono: 'Az', from: '#0284c7', to: '#0369a1' },
  github_copilot: { mono: 'GH', from: '#24292f', to: '#57606a' },
  m365_copilot: { mono: 'M', from: '#ea580c', to: '#b91c1c' },
  antigravity: { mono: 'AG', from: '#a855f7', to: '#ec4899' },
  custom: { mono: 'C', from: '#64748b', to: '#475569' },
  xai: { mono: 'x', from: '#1f2937', to: '#0f172a' },
  deepseek: { mono: 'D', from: '#4d6bfe', to: '#2b45c9' },
  groq: { mono: 'G', from: '#f55036', to: '#c2410c' },
  mistral: { mono: 'M', from: '#fb923c', to: '#ea580c' },
  togetherai: { mono: 'T', from: '#10b981', to: '#047857' },
  fireworks_ai: { mono: 'F', from: '#f43f5e', to: '#be123c' },
  perplexity: { mono: 'P', from: '#14b8a6', to: '#0f766e' },
  cerebras: { mono: 'C', from: '#f97316', to: '#c2410c' },
  cohere: { mono: 'Co', from: '#22d3ee', to: '#2563eb' },
  moonshotai: { mono: 'K', from: '#6366f1', to: '#1d4ed8' },
  zhipuai: { mono: 'Z', from: '#3b82f6', to: '#1e40af' },
  minimax: { mono: 'M', from: '#f43f5e', to: '#be123c' },
  alibaba: { mono: 'Q', from: '#ff6a00', to: '#d83400' },
  nvidia: { mono: 'N', from: '#76b900', to: '#3f6212' },
  sambanova: { mono: 'S', from: '#7c3aed', to: '#4c1d95' },
  nebius: { mono: 'N', from: '#06b6d4', to: '#0e7490' },
  deepinfra: { mono: 'DI', from: '#3b82f6', to: '#0ea5e9' },
  baseten: { mono: 'B', from: '#ec4899', to: '#9d174d' },
  huggingface: { mono: 'HF', from: '#f59e0b', to: '#b45309' },
  venice: { mono: 'V', from: '#ef4444', to: '#991b1b' },
  ollama_cloud: { mono: 'O', from: '#334155', to: '#0f172a' },
  ollama: { mono: 'O', from: '#334155', to: '#0f172a' },
  lmstudio: { mono: 'LM', from: '#38bdf8', to: '#0369a1' },
  nano_gpt: { mono: 'N', from: '#10b981', to: '#065f46' },
  evroc: { mono: 'E', from: '#0ea5e9', to: '#0369a1' },
  wafer: { mono: 'W', from: '#a855f7', to: '#6b21a8' },
  kimi_for_coding: { mono: 'K', from: '#2563eb', to: '#1e3a8a' },
  zai_coding_plan: { mono: 'Z', from: '#3b82f6', to: '#1e40af' },
  zhipuai_coding_plan: { mono: 'Z', from: '#3b82f6', to: '#1e40af' },
  minimax_coding_plan: { mono: 'M', from: '#f43f5e', to: '#be123c' },
  minimax_cn_coding_plan: { mono: 'M', from: '#f43f5e', to: '#be123c' },
  alibaba_coding_plan: { mono: 'Q', from: '#ff6a00', to: '#d83400' },
  bailian_coding_plan: { mono: 'B', from: '#ff6a00', to: '#d83400' },
  cline_pass: { mono: 'C', from: '#6366f1', to: '#4338ca' },
  llama_cpp: { mono: 'L', from: '#64748b', to: '#475569' },
};

function maskStyle(src: string, color: string, size: number): CSSProperties {
  return {
    width: size,
    height: size,
    backgroundColor: color,
    maskImage: `url("${src}")`,
    WebkitMaskImage: `url("${src}")`,
    maskSize: 'contain',
    WebkitMaskSize: 'contain',
    maskRepeat: 'no-repeat',
    WebkitMaskRepeat: 'no-repeat',
    maskPosition: 'center',
    WebkitMaskPosition: 'center',
  };
}

interface ProviderMarkProps {
  providerType: string;
  size?: number;
  muted?: boolean;
  /** `tile` = gradient rounded square (cards), `plain` = bare theme-coloured logo (lists/pickers). */
  variant?: 'tile' | 'plain';
}

/**
 * Provider logo mark. Uses the bundled SVG logo (drawn as a CSS mask so it
 * picks up theme colour) and falls back to a gradient monogram for providers
 * without a bundled logo.
 */
export function ProviderMark({ providerType, size = 40, muted = false, variant = 'tile' }: ProviderMarkProps) {
  const logo = providerLogoSrc(providerType);
  const meta = PROVIDER_MARK_META[providerType] || PROVIDER_MARK_META.custom;
  const iconSize = Math.round(size * 0.46);

  if (variant === 'plain') {
    if (logo) {
      return (
        <span
          aria-hidden
          className="inline-block shrink-0"
          style={{ ...maskStyle(logo, 'currentColor', size), opacity: muted ? 0.5 : 0.9 }}
        />
      );
    }
    return (
      <span
        aria-hidden
        className="inline-flex shrink-0 select-none items-center justify-center font-semibold leading-none"
        style={{ width: size, height: size, fontSize: Math.max(8, Math.round(size * 0.78)), color: 'currentColor', opacity: muted ? 0.5 : 0.85 }}
      >
        {providerType === 'orchestrator' ? (
          <GitMerge size={Math.round(size * 0.9)} />
        ) : providerType === 'custom' ? (
          <Cpu size={Math.round(size * 0.9)} />
        ) : (
          meta.mono
        )}
      </span>
    );
  }

  const glyphSize = Math.round(size * 0.56);
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 select-none items-center justify-center rounded-[10px] font-semibold leading-none tracking-tight text-white"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(10, Math.round(size * (meta.mono.length > 1 ? 0.32 : 0.4))),
        background: `linear-gradient(135deg, ${meta.from}, ${meta.to})`,
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.25), 0 1px 2px rgba(0,0,0,0.28)',
        opacity: muted ? 0.55 : 1,
      }}
    >
      {logo ? (
        <span style={maskStyle(logo, '#ffffff', glyphSize)} />
      ) : providerType === 'orchestrator' ? (
        <GitMerge size={iconSize} />
      ) : providerType === 'custom' ? (
        <Cpu size={iconSize} />
      ) : (
        meta.mono
      )}
    </span>
  );
}
