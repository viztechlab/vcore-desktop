"use client";

import { useCommittedRef } from "../lib/use-committed-ref";
import React, { useEffect } from "react";

// Nested dialogs can each register the hook. Only the topmost one handles
// arrow/Enter keys so a confirmation inside a modal does not move focus in
// the dialog underneath.
const navStack: symbol[] = [];

/**
 * Keyboard navigation for dialog action buttons (Windows parity):
 * - ArrowLeft/ArrowRight move focus between buttons (wraps around)
 * - Enter/Space trigger the focused button; when no button is focused yet,
 *   Arrow keys focus the start button and Enter activates it
 * - The button at `defaultIndex` receives initial focus when `active`
 *   (`-1` = last button, i.e. the primary action).
 *
 * Pass refs for ALL buttons; null refs (conditionally rendered buttons) are
 * skipped automatically. The document-level listener stays active while
 * `active` is true so every dialog caller shares the same behaviour.
 */
export function useDialogKeyboardNav(
    refs: React.RefObject<HTMLButtonElement | null>[],
    opts?: { defaultIndex?: number; active?: boolean; initialFocusDelay?: number }
) {
    const { defaultIndex = -1, active = true, initialFocusDelay = 200 } = opts ?? {};
    const refsRef = useCommittedRef(refs);

    useEffect(() => {
        if (!active) return;
        const token = Symbol("dialog-nav");
        navStack.push(token);
        const isTop = () => navStack[navStack.length - 1] === token;
        const list = () => refsRef.current.filter((r) => r.current && !r.current.disabled);
        const startIndex = () => {
            const n = list().length;
            return defaultIndex === -1 ? n - 1 : Math.max(0, Math.min(defaultIndex, n - 1));
        };
        const focusStart = () => {
            if (!isTop()) return;
            const btns = list();
            btns[startIndex()]?.current?.focus();
        };
        // Delay the initial focus until the dialog entry animation finishes -
        // focusing mid-animation makes the focus ring paint/flash inconsistently.
        const timer = setTimeout(focusStart, initialFocusDelay);
        const onKey = (e: KeyboardEvent) => {
            if (!isTop()) return;
            const focused = document.activeElement;
            // Leave text fields and editable controls to their native keyboard
            // behaviour (typing, Space toggling a checkbox inside the dialog).
            if (
                focused instanceof HTMLElement &&
                (focused.tagName === 'INPUT' ||
                    focused.tagName === 'TEXTAREA' ||
                    focused.tagName === 'SELECT' ||
                    focused.isContentEditable)
            ) {
                return;
            }
            const cur = list();
            if (!cur.length) return;
            const idx = cur.findIndex((r) => r.current === focused);
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                e.preventDefault();
                if (idx === -1) { cur[startIndex()]?.current?.focus(); return; }
                const next = e.key === 'ArrowRight'
                    ? (idx + 1) % cur.length
                    : (idx - 1 + cur.length) % cur.length;
                cur[next]?.current?.focus();
            } else if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
                // Keep Enter working from an unfocused dialog (the previous
                // behaviour) and also when a button has keyboard focus.
                const idle =
                    !focused ||
                    focused === document.body ||
                    focused === document.documentElement;
                if (idx !== -1) {
                    e.preventDefault();
                    cur[idx]?.current?.click();
                } else if (idle) {
                    const target = cur[startIndex()]?.current;
                    if (target) {
                        e.preventDefault();
                        target.click();
                    }
                }
            }
        };
        document.addEventListener('keydown', onKey);
        return () => {
            clearTimeout(timer);
            document.removeEventListener('keydown', onKey);
            const idx = navStack.lastIndexOf(token);
            if (idx !== -1) navStack.splice(idx, 1);
        };
    }, [active, defaultIndex, initialFocusDelay, refsRef]);
}