import { useEffect, useRef } from 'react';
import type { CustomTheme } from '../lib/custom-theme';
import { readWallpaper } from '../lib/wallpaper-store';

// Keep SVG in the browser's isolated image mode, including during preview.
// Never attach the SVG tree or any of its styles to the host document.
function svgUrl(svg: string, still: boolean) {
  if (still) {
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    doc.querySelectorAll('animate, animateTransform, animateMotion, animateColor, set').forEach(el => el.remove());
    const style = doc.createElementNS('http://www.w3.org/2000/svg', 'style');
    style.textContent = '* { animation: none !important; transition: none !important; }';
    doc.documentElement.appendChild(style);
    svg = new XMLSerializer().serializeToString(doc.documentElement);
  }
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

export function MediaWallpaper({ theme, file, preview }: {
  theme: CustomTheme; file?: Blob; preview: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const { wallpaper, assetId, svg, speed, opacity = 60 } = theme;
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    let disposed = false;
    let visible = false;
    let objectUrl = '';
    let source = svg;
    let media: HTMLVideoElement | HTMLImageElement | undefined;
    let frozen: boolean | undefined;
    const root = document.documentElement;
    const sync = () => {
      if (!media) return;
      const shown = visible && !document.hidden;
      const still = root.dataset.reduceMotion === 'on';
      if (media instanceof HTMLVideoElement) {
        if (shown && !still) void media.play().catch(() => {});
        else media.pause();
      } else if (source) {
        if (!shown) {
          media.removeAttribute('src');
          frozen = undefined;
        } else if (frozen !== still) {
          frozen = still;
          media.src = svgUrl(source, still);
        }
      }
    };
    const load = async () => {
      const blob = file ?? (assetId ? await readWallpaper(assetId) : undefined);
      if (disposed) return;
      if (blob && wallpaper === 'svg') source = await blob.text();
      if (disposed) return;
      if (!blob && !source) throw Error('Missing wallpaper');
      if (wallpaper === 'video') {
        const video = document.createElement('video');
        video.defaultMuted = video.muted = video.loop = video.playsInline = true;
        video.disablePictureInPicture = true;
        video.preload = 'auto';
        // Loading a new source resets playbackRate to defaultPlaybackRate.
        video.defaultPlaybackRate = video.playbackRate = speed === 'slow' ? 0.6 : speed === 'fast' ? 1.5 : 1;
        media = video;
      } else {
        media = new Image();
        media.alt = '';
        media.draggable = false;
      }
      media.style.cssText = 'display:block;width:100%;height:100%;object-fit:cover';
      if (blob && !source) {
        objectUrl = URL.createObjectURL(blob);
        media.src = objectUrl;
      }
      container.replaceChildren(media);
      sync();
    };
    const intersection = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); });
    intersection.observe(container);
    const motion = new MutationObserver(sync);
    motion.observe(root, { attributes: true, attributeFilter: ['data-reduce-motion'] });
    document.addEventListener('visibilitychange', sync);
    void load().catch(() => {
      if (!disposed && preview) container.textContent = 'Wallpaper unavailable. Import the file again.';
    });
    return () => {
      disposed = true;
      intersection.disconnect();
      motion.disconnect();
      document.removeEventListener('visibilitychange', sync);
      if (media instanceof HTMLVideoElement) media.pause();
      media?.removeAttribute('src');
      container.replaceChildren();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [wallpaper, file, assetId, svg, speed, preview]);

  return <div ref={host} aria-hidden="true" data-wallpaper={wallpaper}
    className="absolute inset-0 -z-10 pointer-events-none overflow-hidden"
    style={{ opacity: opacity / 100, maskImage: preview ? undefined :
      'linear-gradient(90deg, black, #0009 32%, #0009 68%, black)' }} />;
}
