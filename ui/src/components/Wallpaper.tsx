import { MediaWallpaper } from './MediaWallpaper';
import { useEffect, useRef } from 'react';
import type { CustomTheme } from '../lib/custom-theme';
import type { AppPreferences } from '../lib/preferences';
import { useMediaQuery } from '../lib/use-viewport';

export function ChatWallpaper({ prefs }: { prefs: AppPreferences }) {
  const systemLight = useMediaQuery('(prefers-color-scheme: light)');
  const light = prefs.themeMode === 'light' || (prefs.themeMode === 'system' && systemLight);
  const theme = light ? prefs.lightCustom : prefs.darkCustom;
  return theme?.wallpaper ? <Wallpaper theme={theme} /> : null;
}

const tau = Math.PI * 2;
const wrap = (x: number) => x - Math.floor(x);

export function Wallpaper({ theme, preview = false, file }: { theme: CustomTheme; preview?: boolean; file?: Blob }) {
  if (theme.wallpaper === 'svg' || theme.wallpaper === 'video' || theme.wallpaper === 'image') {
    return <MediaWallpaper theme={theme} preview={preview} file={file} />;
  }
  return <CanvasWallpaper theme={theme} preview={preview} />;
}

function CanvasWallpaper({ theme, preview }: { theme: CustomTheme; preview: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { wallpaper, speed, accent, glow = accent, fg } = theme;
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || !wallpaper) return;
    const root = document.documentElement;
    const rate = speed === 'slow' ? 0.55 : speed === 'fast' ? 1.75 : 1;
    let width = 0, height = 0, frame = 0, last = 0, time = 0;
    let visible = false;
    const particles = Array.from({ length: 180 }, () => ({
      x: Math.random(), y: Math.random(), depth: Math.random(), phase: Math.random() * tau,
    }));

    function draw(c: CanvasRenderingContext2D) {
      c.clearRect(0, 0, width, height);
      if (wallpaper === 'aurora') {
        for (let layer = 0; layer < 3; layer++) {
          const phase = layer * 2.1 + time * 0.42;
          const color = layer === 1 ? accent : glow;
          const gradient = c.createLinearGradient(0, 0, width, 0);
          gradient.addColorStop(0, color + '00');
          gradient.addColorStop(0.35 + 0.22 * Math.sin(phase), color + '66');
          gradient.addColorStop(0.75, color + '24');
          gradient.addColorStop(1, color + '00');
          c.beginPath();
          c.moveTo(0, 0);
          for (let x = 0; x <= width + 2; x += 2) {
            const a = x / width;
            const y = height * (0.25 + 0.13 * layer + 0.15 * Math.sin(phase + a * 6) +
              0.075 * Math.cos(a * 12 - phase) + 0.02 * Math.sin(a * 34 + phase));
            c.lineTo(x, y);
          }
          c.lineTo(width, 0);
          c.closePath();
          c.fillStyle = gradient;
          c.globalAlpha = 0.46;
          c.fill();
          c.lineWidth = 1.4;
          c.strokeStyle = gradient;
          c.globalAlpha = 0.8;
          c.stroke();
        }
        // Feather the top of the curtains, retaining their moving lower edge.
        c.globalCompositeOperation = 'destination-in';
        c.globalAlpha = 1;
        const fade = c.createLinearGradient(0, 0, 0, height);
        fade.addColorStop(0, 'transparent');
        fade.addColorStop(0.45, '#fff');
        c.fillStyle = fade;
        c.fillRect(0, 0, width, height);
        c.globalCompositeOperation = 'source-over';
        return;
      }
      const count = Math.min(particles.length, Math.max(24, Math.round(width * height / 5500)));
      const limit = wallpaper === 'sakura' ? Math.ceil(count / 3) : count;
      for (let i = 0; i < limit; i++) {
        const p = particles[i];
        const d = p.depth;
        const angle = p.phase + time * (0.6 + d);
        const color = d > 0.8 ? fg : d > 0.4 ? glow : accent;
        c.fillStyle = c.strokeStyle = color;
        c.globalAlpha = (0.12 + d * 0.28) * (preview ? 1.6 : 1);
        if (wallpaper === 'stars') {
          c.globalAlpha *= 0.66 + 0.34 * Math.sin(angle * 1.6);
          const x = wrap(p.x + time * (1 + d * 4) / width) * width;
          const y = height * p.y;
          c.beginPath();
          c.arc(x, y, 0.5 + d * 1.15, 0, tau);
          c.fill();
          if (d > 0.92) {
            c.fillRect(x - 4, y - 0.4, 8, 0.8);
            c.fillRect(x - 0.4, y - 4, 0.8, 8);
          }
        } else if (wallpaper === 'rain') {
          const travel = time * (150 + d * 230);
          const x = wrap(p.x - travel * 0.16 / (width + 8)) * (width + 8);
          const y = wrap(p.y + travel / (height + 22)) * (height + 22) - 22;
          const length = 7 + d * 14;
          c.lineWidth = 0.55 + d * 0.65;
          c.beginPath();
          c.moveTo(x, y);
          c.lineTo(x - length * 0.16, y + length);
          c.stroke();
        } else {
          const x = wrap(p.x + (time * (8 + d * 11) + 21 * Math.sin(angle)) / (width + 24)) * (width + 24) - 12;
          const y = wrap(p.y + time * (12 + d * 23) / (height + 26)) * (height + 26) - 13;
          const size = 0.45 + d * 0.72;
          c.save();
          c.translate(x, y);
          c.rotate(angle + Math.sin(angle));
          c.scale(size, size * Math.cos(angle * 1.5));
          c.beginPath();
          c.moveTo(-7, 0);
          c.quadraticCurveTo(-1, -7, 6, -2);
          c.lineTo(4, 0);
          c.lineTo(6, 2);
          c.quadraticCurveTo(0, 7, -7, 0);
          c.fill();
          c.restore();
        }
      }
    }

    const tick = (now: number) => {
      if (now - last >= 1000 / 24) {
        time += Math.min(0.1, (now - last) / 1000) * rate;
        last = now;
        draw(ctx);
      }
      frame = requestAnimationFrame(tick);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      if (!visible || document.hidden || !width || !height) return;
      draw(ctx);
      last = performance.now();
      if (root.dataset.reduceMotion !== 'on') frame = requestAnimationFrame(tick);
    };
    const resize = new ResizeObserver(() => {
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      const scale = Math.min(devicePixelRatio, 1.5, 1440 / Math.max(1, width, height));
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      sync();
    });
    const intersection = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); });
    const motion = new MutationObserver(sync);
    motion.observe(root, { attributes: true, attributeFilter: ['data-reduce-motion'] });
    resize.observe(canvas);
    intersection.observe(canvas);
    document.addEventListener('visibilitychange', sync);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      intersection.disconnect();
      motion.disconnect();
      document.removeEventListener('visibilitychange', sync);
    };
  }, [wallpaper, speed, accent, glow, fg, preview]);
  return <canvas ref={ref} aria-hidden="true" data-wallpaper={wallpaper}
    className="absolute inset-0 -z-10 pointer-events-none w-full h-full"
    style={{ opacity: preview ? 1 : 0.75 }} />;
}
