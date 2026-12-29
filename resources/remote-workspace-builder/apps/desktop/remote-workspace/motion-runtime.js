/**
 * In-page seek bridge for the motion renderer (VCORE dialect).
 *
 * This is the CLIENT half of the capture contract. It is injected AFTER the
 * composition has loaded, so the authored GSAP timeline (or custom seek
 * function, or CSS animations) already exists. It exposes exactly one surface
 * to the renderer:
 *
 *   window.__vcoreMotion = { status, error, driver, seek(t) }
 *
 * The renderer waits for `status !== 'pending'` and then calls `seek(t)` once
 * per frame. `seek` resolves only after the browser has painted the new frame,
 * which is what makes the screenshot deterministic.
 *
 * SOURCE OF TRUTH: apps/api/src/modules/ai-cowork/motion/motion-runtime.ts
 * (`MOTION_RUNTIME_SCRIPT`). The copy exists because the EXE is a separate
 * package bundled with bun and cannot import a TypeScript module from the API.
 * Change BOTH in the same commit - a divergence shows up as a render that
 * silently freezes on the client while it works on the server.
 *
 * Kept as a plain string (not a function) so it can be handed to
 * `page.addScriptTag({ content })` without transpilation surprises.
 */
const MOTION_RUNTIME_SCRIPT = String.raw`
(() => {
  const state = {
    status: 'pending',
    error: null,
    driver: null,
    duration: 0,
    fps: 30,
  };
  window.__vcoreMotion = state;

  const nextPaint = () => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });

  const waitForImages = async () => {
    const pending = [];
    for (const img of Array.from(document.images || [])) {
      if (img.complete) continue;
      pending.push(new Promise((resolve) => {
        img.addEventListener('load', resolve, { once: true });
        img.addEventListener('error', resolve, { once: true });
      }));
    }
    if (pending.length) await Promise.all(pending);
  };

  const fail = (error) => {
    state.status = 'error';
    state.error = String((error && error.message) || error);
  };

  (async () => {
    try {
      const root = document.querySelector('[data-composition-id]');
      if (!root) throw new Error('composition has no [data-composition-id] root');

      const id = root.getAttribute('data-composition-id') || '';
      const duration = Number(root.getAttribute('data-duration'));
      const declaredFps = Number(root.getAttribute('data-fps'));
      if (!(duration > 0)) throw new Error('data-duration must be > 0');

      if (document.fonts && document.fonts.ready) {
        try { await document.fonts.ready; } catch (_) { /* fonts are best effort */ }
      }
      await waitForImages();

      const timeline = window.__timelines && id ? window.__timelines[id] : null;
      let seek = null;

      if (timeline && typeof timeline.duration === 'function') {
        const timelineDuration = Number(timeline.duration());
        if (!Number.isFinite(timelineDuration) || timelineDuration <= 0) {
          throw new Error('GSAP timeline reports no duration');
        }
        if (Math.abs(timelineDuration - duration) > 0.05) {
          throw new Error(
            'GSAP timeline duration ' + timelineDuration + 's does not match data-duration ' + duration + 's'
          );
        }
        if (typeof timeline.timeScale === 'function' && Number(timeline.timeScale()) !== 1) {
          throw new Error('GSAP timeline timeScale must be 1 (no speed ramps on the root timeline)');
        }
        if (typeof timeline.repeat === 'function' && Number(timeline.repeat()) !== 0) {
          throw new Error('GSAP timeline must not repeat; author one pass and set data-duration');
        }
        if (typeof timeline.pause === 'function') timeline.pause();
        seek = (t) => { timeline.seek(t, false); };
        state.driver = 'gsap';
      } else if (window.__motion && typeof window.__motion.seek === 'function') {
        seek = (t) => window.__motion.seek(t);
        state.driver = 'custom';
      } else {
        const animations = typeof document.getAnimations === 'function'
          ? document.getAnimations()
          : [];
        if (animations.length > 0) {
          for (const animation of animations) {
            try { animation.pause(); } catch (_) { /* already idle */ }
          }
          seek = (t) => {
            for (const animation of animations) {
              try { animation.currentTime = t * 1000; } catch (_) { /* not seekable */ }
            }
          };
          state.driver = 'web-animations';
        } else if (duration <= 1 / (declaredFps > 0 ? declaredFps : 30) + 1e-6) {
          seek = () => {};
          state.driver = 'static';
        } else {
          throw new Error(
            'composition has no seekable timeline: expose window.__timelines[id] (paused GSAP), '
            + 'window.__motion.seek(t), or CSS/Web Animations with a non-zero duration'
          );
        }
      }

      state.duration = duration;
      state.fps = declaredFps > 0 ? declaredFps : 30;
      state.seek = async (t) => {
        const clamped = Math.max(0, Math.min(duration, Number(t) || 0));
        await seek(clamped);
        await nextPaint();
      };
      state.status = 'ready';
    } catch (error) {
      fail(error);
    }
  })();
})();
`;

module.exports = { MOTION_RUNTIME_SCRIPT };
