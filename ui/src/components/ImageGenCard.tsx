import { useEffect, useRef, useState } from 'react';
import type { UiToolCall } from './ToolCallsGroup';

/**
 * "Creating image" placeholder for a running `generate_image` call - port of
 * the Cowork web `ImageGeneratingCard` (chat-view.tsx + chat-view.css).
 *
 * ChatGPT/Cowork parity: a dot grid that lights up as the picture is drawn, the
 * latest PREVIEW FRAME fading in on top of it, and a percentage pill. The number
 * comes from the backend's milestone ramp (`message:tool` -> `args.progress`),
 * eased here so it keeps creeping between milestones instead of jumping; `--pct`
 * on the frame drives the reveal mask in theme.css.
 *
 * It MOVES: the base grid drifts one way and the lit grid the other, a highlight
 * sweeps across the dots, and the previews get a sheen. All of that is CSS
 * (background-only, no layout) and switches itself off under
 * `prefers-reduced-motion` - see the `.imagegen-*` block in theme.css.
 */
export function isImageGenRunning(tc: UiToolCall): boolean {
  return (
    tc.name === 'generate_image' &&
    (tc.status === 'running' || tc.status === 'streaming')
  );
}

type ImageGenProgress = {
  stage?: string;
  percent?: number;
  preview?: string;
  index?: number;
};

function argsOf(tc: UiToolCall): Record<string, unknown> {
  const raw = tc.args ?? tc.arguments;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // fall through
    }
  }
  return {};
}

export function ImageGenCard({ tool }: { tool: UiToolCall }) {
  const running = isImageGenRunning(tool);
  const args = argsOf(tool);
  const progress = (args.progress ?? {}) as ImageGenProgress;
  // Preview frames are ~1 MB of base64 each; the LATEST one is the only one
  // worth painting, and `key` restarts the blur-in for each new frame.
  const preview =
    typeof progress.preview === 'string' && progress.preview.length > 0 ? progress.preview : null;
  const target = Number(progress.percent ?? 0) || 0;
  // The server stamps `startedAt` (epoch ms) on every progress frame; the app
  // also stores it on the live tool entry. When the user switches threads and
  // comes back the card remounts - using the real start time keeps the
  // percentage where it was instead of restarting at 0%.
  const argsStartedAt =
    typeof args.startedAt === 'number' && Number.isFinite(args.startedAt) ? args.startedAt : null;
  const startedAt =
    typeof tool.startedAt === 'number' && Number.isFinite(tool.startedAt) && tool.startedAt > 0
      ? tool.startedAt
      : argsStartedAt;

  const [mountedAt] = useState(Date.now);
  const startedRef = useRef(startedAt ?? mountedAt);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [shown, setShown] = useState(() => {
    const elapsed = startedAt ? Math.max(0, (Date.now() - startedAt) / 1000) : 0;
    return Math.max(target, 88 * (1 - Math.exp(-elapsed / 18)));
  });

  useEffect(() => {
    if (startedAt) startedRef.current = startedAt;
  }, [startedAt, tool.id]);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      setShown((prev) => {
        // Time-based fallback so the number keeps moving between milestones.
        // Cowork web caps this pre-milestone creep at 26% because its Codex
        // host streams partial preview frames (25 -> 53 -> 80 -> 90). Our
        // Codex models emit the milestones but no partial frames, so a 26%
        // cap left the badge frozen at 26% for the rest of a 30-40s draw.
        // Ease asymptotically toward 88% (never claiming completion) while
        // real milestones (`target`) always win when higher.
        const elapsed = (Date.now() - startedRef.current) / 1000;
        const creep = 88 * (1 - Math.exp(-elapsed / 18));
        const goal = Math.max(target, creep);
        if (prev >= goal) return prev;
        return Math.min(goal, prev + Math.max(0.4, (goal - prev) * 0.16));
      });
    }, 90);
    return () => window.clearInterval(timer);
  }, [target, running]);

  // A CSS var, not a Tailwind class: the reveal mask needs the live number.
  useEffect(() => {
    frameRef.current?.style.setProperty('--pct', shown.toFixed(1));
  }, [shown, preview]);

  if (!running) return null;

  const size = String(args.size ?? '1024x1024');
  const aspect = size === '1536x1024' ? '3 / 2' : size === '1024x1536' ? '2 / 3' : '1 / 1';
  const prompt = String(args.prompt ?? '').trim();

  return (
    <div className="flex flex-col gap-1">
      <div ref={frameRef} className="imagegen-card" style={{ aspectRatio: aspect }}>
        <div className="imagegen-dots" />
        <div className="imagegen-dots-fill" />
        <div className="imagegen-shine" />
        {preview && (
          <img
            key={`imagegen-preview-${progress.index ?? 0}`}
            src={`data:image/png;base64,${preview}`}
            alt=""
            className="imagegen-preview"
          />
        )}
        {preview && <div className="imagegen-sheen" />}
        <span className="imagegen-badge">{Math.round(shown)}%</span>
      </div>
      {prompt && (
        <p className="m-0 max-w-[300px] line-clamp-2 text-[11px] leading-snug text-[var(--text-muted)]">
          {prompt}
        </p>
      )}
    </div>
  );
}
