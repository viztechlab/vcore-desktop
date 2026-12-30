import { useCallback, useMemo, useSyncExternalStore } from 'react';

export function useMediaQuery(query: string): boolean {
  const media = useMemo(
    () => typeof window === 'undefined' ? undefined : window.matchMedia?.(query),
    [query],
  );
  const subscribe = useCallback((notify: () => void) => {
    if (!media) return () => {};
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', notify);
      return () => media.removeEventListener('change', notify);
    }
    media.addListener(notify);
    return () => media.removeListener(notify);
  }, [media]);
  return useSyncExternalStore(subscribe, () => media?.matches ?? false, () => false);
}

/** Phone / narrow viewport (240px..767px): drawers & overlay sheets replace inline panels.
 *  Ignore < 240px so minimized Windows/WebView2 windows (innerWidth = 0 or ~160px) never flip into mobile mode. */
export function useIsMobile(): boolean {
  return useMediaQuery('(min-width: 240px) and (max-width: 767px)');
}
