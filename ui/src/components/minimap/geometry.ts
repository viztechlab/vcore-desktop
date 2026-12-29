/**
 * Anchor rail geometry constants and pure math, ported from VCORE Cowork
 * web (which took it from AionUI's anchorRail/geometry). No dependencies.
 */

/** Rendered height of one tick, in px. Mirrors `.mar-tick` in the stylesheet. */
export const TICK_HEIGHT = 2;

/**
 * Spacing between ticks. Fixed, never derived from the rail's height: the rail
 * is a jump target, not an overview. A long conversation scrolls inside the
 * rail rather than compressing its ticks into an unreadable bar.
 */
export const TICK_GAP = 10;

/** Vertical space the search button occupies at the head of the stack. */
export const SEARCH_BUTTON_BAND = 38;

/** Most ticks the rail will ever show at once before it scrolls. */
export const MAX_VISIBLE_TICKS = 20;

/**
 * Shortest hover zone the rail ever hands the pointer. A short conversation
 * (1-3 turns) would otherwise get a 2-14px strip under the search button,
 * which is far too thin to land on: the magnet needs a column to catch the
 * pointer, not just the tick itself.
 */
export const MIN_VIEWPORT_HEIGHT = 28;

/**
 * Narrowest chat column that still gets the rail. Cowork web gates this at
 * 720px; desktop keeps the right panel open by default (leaving ~430px for
 * chat on a 1100px window), so the gate is only the width needed to hold a
 * left gutter (pl-12) without crowding the bubbles. Below this the rail hides
 * and Ctrl+F / the sidebar search button remain the way into search.
 */
export const MIN_RAIL_WIDTH = 360;

const TICK_STRIDE = TICK_HEIGHT + TICK_GAP;

/** Tallest the tick viewport is ever allowed to get. */
export const MAX_VIEWPORT_HEIGHT =
  MAX_VISIBLE_TICKS * TICK_HEIGHT + (MAX_VISIBLE_TICKS - 1) * TICK_GAP;

/** Total height the tick stack occupies (gaps only BETWEEN ticks). */
export const tickStackHeight = (count: number): number => {
  if (count <= 0) return 0;
  return count * TICK_HEIGHT + Math.max(0, count - 1) * TICK_GAP;
};

/** Offset of a tick's vertical centre, measured from the top of the stack. */
export const tickCenterOffset = (index: number): number =>
  index * TICK_STRIDE + TICK_HEIGHT / 2;

/** Height the rail's scroll viewport gets (bounded by the rail and the cap). */
export const resolveViewportHeight = (railHeight: number, count = MAX_VISIBLE_TICKS): number => {
  const available = Math.max(0, railHeight - SEARCH_BUTTON_BAND);
  return Math.min(
    available,
    MAX_VIEWPORT_HEIGHT,
    Math.max(count > 0 ? MIN_VIEWPORT_HEIGHT : 0, tickStackHeight(count))
  );
};

/** Whether the stack has to scroll to stay at a comfortable gap. */
export const needsScroll = (railHeight: number, count: number): boolean =>
  tickStackHeight(count) > resolveViewportHeight(railHeight, count);

/** Top offset of the search button (the button leads the strip, centred). */
export const resolveSearchButtonTop = (railHeight: number, count: number): number => {
  const group = SEARCH_BUTTON_BAND + resolveViewportHeight(railHeight, count);
  return Math.max(0, (railHeight - group) / 2);
};

/** Top offset of the tick viewport: directly under the search button. */
export const resolveStackTop = (railHeight: number, count: number): number =>
  resolveSearchButtonTop(railHeight, count) + SEARCH_BUTTON_BAND;

/** Map a pointer offset (relative to the tick stack top) onto the nearest tick. */
export const resolveTickIndexAtOffset = (offsetY: number, count: number): number | null => {
  if (count <= 0) return null;
  const raw = Math.round((offsetY - TICK_HEIGHT / 2) / TICK_STRIDE);
  return Math.min(count - 1, Math.max(0, raw));
};

/** Scroll offset that brings `index` into view, clamped to the scroll range. */
export const resolveScrollTopForIndex = (
  index: number,
  count: number,
  viewportHeight: number
): number => {
  const maxScroll = Math.max(0, tickStackHeight(count) - viewportHeight);
  const centred = tickCenterOffset(index) - viewportHeight / 2;
  return Math.min(maxScroll, Math.max(0, centred));
};
