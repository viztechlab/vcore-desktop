"use client";

import React, { useEffect, useRef } from "react";

/**
 * Keyboard navigation for dialog action buttons (Windows parity):
 * - ArrowLeft/ArrowRight move focus between buttons (wraps around)
 * - Enter/Space trigger the focused button
 * - The button at `defaultIndex` receives initial focus when `active`
 *   (`-1` = last button, i.e. the primary action).
 *
 * Pass refs for ALL buttons; null refs (conditionally rendered buttons) are
 * skipped automatically.
 */
export function useDialogKeyboardNav(
    refs: React.RefObject<HTMLButtonElement | null>[],
    opts?: { defaultIndex?: number; active?: boolean; initialFocusDelay?: number }
) {
    const { defaultIndex = -1, active = true, initialFocusDelay = 200 } = opts ?? {};
    const refsRef = useRef(refs);
    refsRef.current = refs;
    const optsRef = useRef({ defaultIndex, initialFocusDelay });
    optsRef.current = { defaultIndex, initialFocusDelay };

    useEffect(() => {
        if (!active) return;
        const list = () => refsRef.current.filter((r) => r.current);
        const startIndex = () => {
            const n = list().length;
            return defaultIndex === -1 ? n - 1 : Math.min(defaultIndex, n - 1);
        };
        const focusStart = () => {
            const btns = list();
            btns[startIndex()]?.current?.focus();
        };
        // Delay the initial focus until the dialog entry animation finishes -
        // focusing mid-animation makes the focus ring paint/flash inconsistently.
        const timer = setTimeout(focusStart, optsRef.current.initialFocusDelay);
        const onKey = (e: KeyboardEvent) => {
            const cur = list();
            if (!cur.length) return;
            const idx = cur.findIndex((r) => r.current === document.activeElement);
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                e.preventDefault();
                if (idx === -1) { cur[startIndex()]?.current?.focus(); return; }
                const next = e.key === 'ArrowRight'
                    ? (idx + 1) % cur.length
                    : (idx - 1 + cur.length) % cur.length;
                cur[next]?.current?.focus();
            } else if (e.key === 'Enter' || e.key === ' ') {
                if (idx !== -1) { e.preventDefault(); cur[idx]?.current?.click(); }
            }
        };
        document.addEventListener('keydown', onKey);
        return () => {
            clearTimeout(timer);
            document.removeEventListener('keydown', onKey);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [active, defaultIndex]);
}