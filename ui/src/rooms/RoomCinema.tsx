// Adapted from Cowork web room-cinema.tsx. Keep the hall geometry in sync.

import { useCommittedRef } from '../lib/use-committed-ref';
import { Fragment, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Crown, Film, LockKeyhole, Mountain, Sparkles } from 'lucide-react';
import { paletteFromNameV3, renderAvatarFrame, type AvatarPalette } from '../lib/pixel-avatar';
import { PAPER_BUBBLE_STYLE } from '../areas/pixel-chatter';

export type CinemaSnapshot = {
    threadId: string;
    selectedShareUserId: string | null;
    stageUserId: string | null;
    seats: { userId: string; index: number; name: string }[];
};

/**
 * The hall's fixed stage width in CSS px. It is a LAYOUT constant, not a
 * preference: the seats must keep the same size in every room and at every
 * panel width, so only the zoom scales them.
 */
const HALL_WIDTH = 1184;
const ROW_LABELS = ['A', 'B', 'C', 'D'] as const;
const TIER_ROWS = [
    { position: 'row-start-1', carpet: 'from-[#3b303e] to-[#302734]' },
    { position: 'row-start-2', carpet: 'from-[#483646] to-[#352a39]' },
    { position: 'row-start-3', carpet: 'from-[#503b4b] to-[#3a2d3c]' },
    { position: 'row-start-4', carpet: 'from-[#584050] to-[#3e303f]' },
] as const;
const CURTAIN = 'w-10 shrink-0 border-x-2 border-[#210e1c] [background:linear-gradient(180deg,#160d1970,transparent_22%,#160d1960),repeating-linear-gradient(90deg,#301425_0_3px,#522239_3px_7px,#79334f_7px_10px,#4a1d33_10px_15px,#291222_15px_18px)] shadow-[inset_0_4px_#1e1020,inset_0_-4px_#382030]';
const SIDE_RUNNER = 'pointer-events-none absolute inset-y-0 -z-10 w-24 border-x border-[#4c3544] [background:repeating-conic-gradient(#ffffff06_0%_25%,transparent_0%_50%)_0_0/6px_6px,linear-gradient(90deg,#251c29,#372633_50%,#251c29)]';

function StageWing({ night = false }: { night?: boolean }) {
    const PosterIcon = night ? Sparkles : Mountain;
    return (
        <div aria-hidden="true" className={`pointer-events-none flex gap-1 ${night ? 'flex-row-reverse' : ''}`}>
            <div className="relative min-w-0 flex-1 border-x border-[#24202a] bg-linear-to-b from-[#443b47] to-[#2a2531] shadow-[inset_0_2px_#74616a,inset_0_-3px_#211b27]">
                <div className="absolute top-3 left-1/2 grid h-12 w-7 -translate-x-1/2 place-items-center gap-0.5 rounded-[2px] border-2 border-[#141019] bg-[#26232e] py-1 shadow-[2px_3px_0_#170f19,inset_0_1px_#615566]">
                    <span className="size-2 rounded-full border border-[#57505e] bg-[#131019]" />
                    <span className="size-4 rounded-full border-2 border-[#4b4351] bg-[#17131d] shadow-[inset_0_0_0_3px_#2c2733]" />
                </div>
                <div className="absolute top-1/2 left-1/2 w-[46px] -translate-1/2 border-2 border-[#a07860] bg-[#17131e] p-0.5 shadow-[2px_3px_0_#190e18]">
                    <div className={`flex h-[66px] flex-col items-center justify-center gap-1 ${night ? 'bg-linear-to-b from-[#182130] to-[#55506a] text-[#dbcae4]' : 'bg-linear-to-b from-[#573239] to-[#8a5b48] text-[#f0d2a2]'}`}>
                        <PosterIcon className="size-6" strokeWidth={1.5} />
                        <span className="text-center font-mono text-[7px] leading-tight font-bold">{night ? 'NIGHT SKY' : 'HIGH PEAKS'}</span>
                        <span className="h-px w-4 bg-current opacity-60" />
                    </div>
                </div>
                <span className="absolute inset-x-0 bottom-7 h-1 border-y border-[#593748] bg-[#9f7159] shadow-[0_2px_0_#20111b]" />
            </div>
            <div className={CURTAIN} />
        </div>
    );
}

function WallSconce() {
    return (
        <span className="absolute top-2 left-1/2 h-10 w-12 -translate-x-1/2 [background:radial-gradient(ellipse_at_50%_24%,#e7a35a38,transparent_70%)]">
            <span className="absolute top-1 left-1/2 h-3 w-4 -translate-x-1/2 rounded-t-[2px] border border-[#623b34] bg-[#e3b474] shadow-[inset_0_-3px_#aa7250,0_2px_0_#201721]" />
        </span>
    );
}

function ExitDoor() {
    return (
        <span className="absolute top-1 left-1/2 flex w-11 -translate-x-1/2 flex-col items-center">
            <span className="border border-[#214536] bg-[#19352e] px-1 font-mono text-[8px] leading-3 font-bold tracking-wider text-[#a0d9b5] shadow-[0_0_8px_#6ac29330]">EXIT</span>
            <span className="relative h-10 w-full border-2 border-[#19141e] bg-[#39303d] shadow-[inset_0_0_0_2px_#524454,2px_2px_0_#1f1925]">
                <span className="absolute inset-x-1 top-5 h-[3px] bg-[#917d80] shadow-[0_1px_0_#1d1821]" />
            </span>
        </span>
    );
}

function AisleLight() {
    return <span aria-hidden="true" className="pointer-events-none absolute bottom-3 left-1/2 h-[4px] w-3 -translate-x-1/2 rounded-[1px] bg-[#efbe79] shadow-[0_0_0_2px_#4c3637,0_0_10px_#efbe7940]" />;
}

function SeatedAvatar({ name, palette }: { name: string; palette?: AvatarPalette | null }) {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const ctx = ref.current?.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, 64, 64);
        renderAvatarFrame(ctx, 'sit_up', 0, palette ?? paletteFromNameV3(name));
    }, [name, palette]);
    // Keep the head visible just above the tall backrest.
    return <canvas ref={ref} width={64} height={64} aria-hidden="true" className="pointer-events-none absolute bottom-[25px] left-1/2 h-16 w-16 -translate-x-1/2 drop-shadow-[0_1px_0_#1c182480] [image-rendering:pixelated]" />;
}

const EMPTY_BUBBLES: Record<string, string> = {};

export function RoomCinema({ snapshot, selfId, hostUserId, bubbles = EMPTY_BUBBLES, error, onPick, onSelectUser, selectedUserId = null, lightsOn = true, screenRef, screenFallback, paletteFor, zoom = 1, onFit, onZoomChange }: {
    snapshot: CinemaSnapshot | null;
    selfId: string;
    /** The room owner, marked on their plate like a `kind` in the office. */
    hostUserId?: string | null;
    error: string;
    /** Takes a seat: your own, or a free one to move to. */
    onPick: (index: number) => void;
    /**
     * Somebody else's seat is a PERSON, not a target: it opens their direct
     * message, exactly like clicking their sprite does in the office. Without
     * this the seats stay move-only and a person cannot be reached from here.
     */
    onSelectUser?: (userId: string, name: string) => void;
    /** The person whose direct message is open, so their chair stays marked. */
    selectedUserId?: string | null;
    /**
     * House lights. Off dims everything but the stage, the way a hall looks
     * once the feature starts: the screen is the only bright thing left.
     */
    lightsOn?: boolean;
    screenRef: (node: HTMLDivElement | null) => void;
    screenFallback: ReactNode;
    paletteFor: (userId: string) => AvatarPalette | null;
    /** The hall's own zoom (CSS zoom), independent of the office camera. */
    zoom?: number;
    /** Reports the scale at which the WHOLE hall fits the panel. */
    onFit?: (fit: number) => void;
    /** Called on Ctrl+Scroll zoom (null resets to auto-fit). */
    onZoomChange?: (next: number | null) => void;
    /** What each seated person just said in the room chat, keyed by user id. */
    bubbles?: Record<string, string>;
}) {
    const seats = snapshot?.seats ?? [];
    const byIndex = new Map(seats.map(seat => [seat.index, seat]));
    /** One seat cell. Column = index % 6, row = floor(index / 6) -> A1..D6. */
    const seatCell = (index: number) => {
        const seat = byIndex.get(index);
        const own = !!seat && seat.userId === selfId;
        const host = !!seat && !!hostUserId && seat.userId === hostUserId;
        const code = `${ROW_LABELS[Math.floor(index / 6)]}${index % 6 + 1}`;
        const bubble = seat ? bubbles[seat.userId] : undefined;
        /** Somebody else's seat, when the page knows how to open their chat. */
        const reachable = !!seat && !own && !!onSelectUser;
        const viewing = reachable && selectedUserId === seat.userId;
        return (
            <button key={code} type="button"
                onClick={() => {
                    // The seat is the person: clicking them opens the direct
                    // message, never a seat move. Your seat and a free one still
                    // move you, so picking a seat keeps working.
                    if (reachable && seat) onSelectUser?.(seat.userId, seat.name);
                    else onPick(index);
                }}
                disabled={!snapshot}
                aria-label={`${code}: ${seat ? own ? 'your seat' : reachable ? `direct message with ${seat.name}` : seat.name : 'choose this seat'}`}
                aria-pressed={own || viewing}
                className="group/cinema-seat relative flex h-[106px] min-w-0 flex-col items-center rounded-none! border-0 bg-transparent p-0! text-[#e2edf2] enabled:cursor-pointer enabled:hover:bg-transparent">
                <RoomChatBubble variant="cinema" text={bubble} zoom={zoom} />
                {/* Reserve a row above the sprite and undo the hall's zoom on the nameplate. */}
                <span
                    className={`relative z-10 flex h-4 max-w-full shrink-0 items-center gap-1 overflow-hidden border border-[#10212e] border-l-[3px] bg-[#26394a] px-1.5 text-[10px] ${!seat
                        ? 'invisible'
                        : own
                            ? 'border-l-[#34d399] font-semibold text-white'
                            : host
                                ? 'border-l-[#f5b544] text-[#ffe1a8]'
                                : 'border-l-[#5b748e] text-[#cfdfe8]'}`}
                    style={{ transform: `scale(${1 / (zoom || 1)})`, transformOrigin: 'bottom center' }}
                    title={seat ? `${seat.name}${own ? ' - you' : ''}${host ? ' - host' : ''}` : `${code} - free`}
                >
                    <span className="min-w-0 truncate">{seat?.name}</span>
                    {host && <Crown aria-hidden="true" className="h-2.5 w-2.5 shrink-0 text-[#f5b544]" />}
                </span>
                {/* Inset the chair art from the platform edge without moving the hitbox. */}
                <span className="relative isolate mt-0.5 mb-1.5 w-full max-w-[128px] flex-1">
                    <span aria-hidden="true" className="pointer-events-none absolute inset-x-[6%] -bottom-1 h-3 [background:radial-gradient(ellipse_at_center,#17111de0_30%,transparent_74%)]" />
                    <span aria-hidden="true" className="absolute inset-x-[15%] bottom-0 flex justify-between">
                        <span className="h-2 w-3 rounded-b-[2px] border-b-2 border-[#17111d] bg-[#362634]" />
                        <span className="h-2 w-3 rounded-b-[2px] border-b-2 border-[#17111d] bg-[#362634]" />
                    </span>
                    <span aria-hidden="true" className="absolute inset-x-[2%] bottom-0.5 flex h-[50px] justify-between">
                        <span className="h-full w-3.5 rounded-t-[4px] border-2 border-[#15131d] border-t-[#9c7564] [background:linear-gradient(180deg,#354956,#18212d)] shadow-[inset_1px_0_#56616c70]" />
                        <span className="h-full w-3.5 rounded-t-[4px] border-2 border-[#15131d] border-t-[#9c7564] [background:linear-gradient(180deg,#354956,#18212d)] shadow-[inset_-1px_0_#56616c70]" />
                    </span>
                    {seat && <SeatedAvatar name={seat.name} palette={paletteFor(seat.userId)} />}
                    {/* Rear view: the full-height back hides the seat pan and avatar's body. */}
                    <span aria-hidden="true" className={`absolute inset-x-[9%] bottom-1 h-16 rounded-t-[10px] rounded-b-[2px] border-2 border-[#170e18] [background-image:repeating-conic-gradient(#cf727411_0%_25%,transparent_0%_50%),linear-gradient(180deg,#934b5233,transparent_30%,#140e1a99)] [background-size:4px_4px,100%_100%] shadow-[inset_1px_0_#783b4c,inset_-1px_0_#582b3c,inset_0_-3px_#201623] group-hover/cinema-seat:group-enabled/cinema-seat:border-[#ba8977] group-focus-visible/cinema-seat:border-[#efcca1] ${seat ? 'bg-[#4b2539]' : 'bg-[#3d1e30]'}`}>
                        <span className="absolute inset-x-0 -top-px h-[9px] [clip-path:polygon(7%_0,93%_0,98%_40%,100%_75%,100%_100%,0_100%,0_75%,2%_40%)] [background:linear-gradient(180deg,#dc8871_0_1px,#b05c52_1px_4px,#783845_4px_8px,#452332_8px)]" />
                        <span className="absolute right-2 bottom-0.5 font-mono text-[9px] leading-none tracking-wide text-[#dfbfb9]">{code}</span>
                    </span>
                    {/* Whose chat is open: a 1px rim ON the chair, not a box
                        around the seat cell - the cell also holds the plate and
                        the quote, and framing all of it shouted over the hall. */}
                    {viewing && (
                        <span aria-hidden="true" className="pointer-events-none absolute inset-x-[9%] bottom-1 h-16 rounded-t-[10px] rounded-b-[2px] border border-[#9aceee]/80" />
                    )}
                </span>
            </button>
        );
    };
    const viewportRef = useRef<HTMLDivElement | null>(null);
    const hallRef = useRef<HTMLDivElement | null>(null);
    /** Inner size of the scroll box, only used to compute the fit ratio. */
    const [viewport, setViewport] = useState({ width: 0, height: 0 });
    /** Natural (100%) height of the hall, for the vertical centring below. */
    const [hallHeight, setHallHeight] = useState(0);
    /**
     * DRAG TO PAN, exactly like the office stage.
     *
     * The hall lives in a scroll box, so panning is just moving that box. A
     * 4px threshold keeps a plain click on a seat a CLICK, and a drag swallows
     * the click that follows it so releasing over another seat never changes
     * seats by accident.
     */
    const [panning, setPanning] = useState(false);
    const panRef = useRef<{ pointerId: number; startX: number; startY: number; startLeft: number; startTop: number; moved: boolean } | null>(null);
    const suppressClickRef = useRef(false);
    const pinchRef = useRef<{ startDist: number; startZoom: number; anchorX: number; anchorY: number } | null>(null);

    function panStart(e: ReactPointerEvent<HTMLDivElement>) {
        // A finger keeps the browser's own scrolling (and its momentum).
        if (e.pointerType === 'touch' || e.button !== 0) return;
        // The host's picker owns its pointer: a drag there must not pan.
        if ((e.target as HTMLElement).closest('video,.rs-projector,[role="menu"]')) return;
        panRef.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            startLeft: e.currentTarget.scrollLeft,
            startTop: e.currentTarget.scrollTop,
            moved: false,
        };
        // NO capture yet: capturing here retargets `pointerup` to this box, so the
        // browser computes the click against the box and the seat button never
        // receives it - which is exactly why picking another seat stopped working.
    }

    function panMove(e: ReactPointerEvent<HTMLDivElement>) {
        const state = panRef.current;
        if (!state || state.pointerId !== e.pointerId) return;
        const dx = e.clientX - state.startX;
        const dy = e.clientY - state.startY;
        if (!state.moved) {
            if (Math.hypot(dx, dy) < 4) return;
            state.moved = true;
            setPanning(true);
            // A real drag may leave this box, so NOW the pointer is captured.
            // From here the click that follows is the tail of the gesture and
            // gets swallowed by `swallowDragClick`.
            try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* already gone */ }
        }
        e.currentTarget.scrollLeft = state.startLeft - dx;
        e.currentTarget.scrollTop = state.startTop - dy;
    }

    function panEnd(e: ReactPointerEvent<HTMLDivElement>) {
        const state = panRef.current;
        if (!state || state.pointerId !== e.pointerId) return;
        panRef.current = null;
        setPanning(false);
        try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* already gone */ }
        if (!state.moved) return;
        // The click that follows a drag is the tail of the gesture, not a pick.
        suppressClickRef.current = true;
        window.setTimeout(() => { suppressClickRef.current = false; }, 0);
    }

    function swallowDragClick(e: ReactMouseEvent<HTMLDivElement>) {
        if (!suppressClickRef.current) return;
        suppressClickRef.current = false;
        e.preventDefault();
        e.stopPropagation();
    }

    /**
     * The hall is a FIXED layout, exactly like the office stage: its blocks are
     * laid out at HALL_WIDTH and never reflow with the panel, so a narrower
     * column shows less of it instead of squeezing the seats. The CSS `zoom`
     * property does the scaling - unlike `transform` it shrinks the LAYOUT too,
     * so a fitted hall leaves no phantom scroll area behind.
     */
    useEffect(() => {
        const vp = viewportRef.current;
        if (!vp) return;
        const measure = () => {
            const style = getComputedStyle(vp);
            setViewport({
                width: Math.max(1, vp.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)),
                height: Math.max(1, vp.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)),
            });
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(vp);
        return () => observer.disconnect();
    }, []);

    /**
     * What "fit" means here: the smaller of the width and height ratios. The
     * box is read from the RENDERED rect and divided by the current zoom, so the
     * answer is always the natural (100%) size of the fixed layout.
     */
    const [fitVal, setFitVal] = useState(1);
    const fitRef = useRef(1);
    const zoomRef = useCommittedRef(zoom || 1);
    const onZoomChangeRef = useCommittedRef(onZoomChange);

    useEffect(() => {
        const hall = hallRef.current;
        if (!viewport.width || !viewport.height || !hall) return;
        // offsetWidth/offsetHeight are unscaled layout px, immune to CSS zoom rounding.
        const naturalWidth = hall.offsetWidth || HALL_WIDTH;
        const naturalHeight = hall.offsetHeight;
        if (!naturalHeight) return;
        setHallHeight((prev) => (prev === naturalHeight ? prev : naturalHeight));
        // Floor with a 2px safety margin so the fitted hall never overflows and triggers a scrollbar flicker loop.
        const rawFit = Math.min((viewport.width - 2) / naturalWidth, (viewport.height - 2) / naturalHeight);
        const fit = Math.floor(Math.min(2, Math.max(0.25, rawFit)) * 100) / 100;
        if (fit !== fitRef.current) {
            fitRef.current = fit;
            setFitVal(fit);
            onFit?.(fit);
        }
    }, [viewport, onFit]);

    // Ctrl+Scroll zooms the hall smoothly between fit (exact container fit) and maxZoom.
    useEffect(() => {
        const vp = viewportRef.current;
        if (!vp) return;
        const onWheel = (e: WheelEvent) => {
            if (!(e.ctrlKey || e.metaKey) || !onZoomChangeRef.current) return;
            e.preventDefault();
            const minZoom = fitRef.current;
            const maxZoom = Math.min(3, Math.max(minZoom * 2.5, 2));
            const cur = zoomRef.current;
            const raw = cur * Math.exp(-e.deltaY * 0.0022);
            const next = Math.min(maxZoom, Math.max(minZoom, raw));
            if (Math.abs(next - cur) < 0.004) return;
            const rect = vp.getBoundingClientRect();
            const mx = e.clientX - rect.left;
            const my = e.clientY - rect.top;
            const contentX = (vp.scrollLeft + mx) / cur;
            const contentY = (vp.scrollTop + my) / cur;
            const snapped = next <= minZoom + 0.008 ? minZoom : Math.round(next * 100) / 100;
            onZoomChangeRef.current(snapped <= minZoom + 0.008 ? null : snapped);
            requestAnimationFrame(() => {
                vp.scrollLeft = Math.max(0, contentX * snapped - mx);
                vp.scrollTop = Math.max(0, contentY * snapped - my);
            });
        };
        vp.addEventListener('wheel', onWheel, { passive: false });
        return () => vp.removeEventListener('wheel', onWheel);
    }, [zoomRef, onZoomChangeRef]);

    // Two-finger pinch zooms the hall around the midpoint (phone gesture).
    useEffect(() => {
        const vp = viewportRef.current;
        if (!vp) return;
        const dist = (touches: TouchList) =>
            Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY) || 1;
        const mid = (touches: TouchList) => {
            const rect = vp.getBoundingClientRect();
            return {
                x: (touches[0].clientX + touches[1].clientX) / 2 - rect.left,
                y: (touches[0].clientY + touches[1].clientY) / 2 - rect.top,
            };
        };
        const onTouchStart = (e: TouchEvent) => {
            if (e.touches.length !== 2 || !onZoomChangeRef.current) return;
            const d = dist(e.touches);
            if (d < 2) return;
            const m = mid(e.touches);
            const cur = zoomRef.current;
            pinchRef.current = {
                startDist: d,
                startZoom: cur,
                anchorX: (vp.scrollLeft + m.x) / cur,
                anchorY: (vp.scrollTop + m.y) / cur,
            };
        };
        const onTouchMove = (e: TouchEvent) => {
            const pinch = pinchRef.current;
            if (!pinch || e.touches.length < 2) return;
            if (e.cancelable) e.preventDefault();
            const minZoom = fitRef.current;
            const maxZoom = Math.min(3, Math.max(minZoom * 2.5, 2));
            const raw = pinch.startZoom * (dist(e.touches) / pinch.startDist);
            const next = Math.min(maxZoom, Math.max(minZoom, raw));
            const snapped = next <= minZoom + 0.008 ? minZoom : Math.round(next * 100) / 100;
            const m = mid(e.touches);
            onZoomChangeRef.current?.(snapped <= minZoom + 0.008 ? null : snapped);
            requestAnimationFrame(() => {
                vp.scrollLeft = Math.max(0, pinch.anchorX * snapped - m.x);
                vp.scrollTop = Math.max(0, pinch.anchorY * snapped - m.y);
            });
        };
        const onTouchEnd = (e: TouchEvent) => {
            if (!pinchRef.current || e.touches.length >= 2) return;
            pinchRef.current = null;
            suppressClickRef.current = true;
            window.setTimeout(() => {
                suppressClickRef.current = false;
            }, 60);
        };
        const preventGesture = (e: Event) => e.preventDefault();
        vp.addEventListener('touchstart', onTouchStart, { passive: true });
        vp.addEventListener('touchmove', onTouchMove, { passive: false });
        vp.addEventListener('touchend', onTouchEnd);
        vp.addEventListener('touchcancel', onTouchEnd);
        vp.addEventListener('gesturestart', preventGesture, { passive: false });
        vp.addEventListener('gesturechange', preventGesture, { passive: false });
        return () => {
            vp.removeEventListener('touchstart', onTouchStart);
            vp.removeEventListener('touchmove', onTouchMove);
            vp.removeEventListener('touchend', onTouchEnd);
            vp.removeEventListener('touchcancel', onTouchEnd);
            vp.removeEventListener('gesturestart', preventGesture);
            vp.removeEventListener('gesturechange', preventGesture);
        };
    }, [zoomRef, onZoomChangeRef]);

    /**
     * Centre the hall in its box, the same way the office's fit centres the
     * room: smaller than the panel means middle, larger means the offsets
     * collapse to 0 so scrolling still reaches every edge. The offsets are
     * divided by the zoom because a margin on a zoomed node is scaled with it.
     */
    const scale = zoom || 1;
    const isFitted = scale <= fitVal + 0.005;
    const offsetX = viewport.width > HALL_WIDTH * scale ? (viewport.width - HALL_WIDTH * scale) / 2 : 0;
    const offsetY = hallHeight && viewport.height > hallHeight * scale ? (viewport.height - hallHeight * scale) / 2 : 0;
    return (
        <section aria-label="Cinema" className="rs-cinema flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-subtle)] text-[var(--text)]">
            <div
                ref={viewportRef}
                onPointerDown={panStart}
                onPointerMove={panMove}
                onPointerUp={panEnd}
                onPointerCancel={panEnd}
                onClickCapture={swallowDragClick}
                onDragStart={e => e.preventDefault()}
                className={`min-h-0 flex-1 p-2 sm:p-4 ${isFitted ? 'overflow-hidden' : 'overflow-auto'}`}
                style={{ cursor: isFitted ? 'default' : panning ? 'grabbing' : 'grab', touchAction: 'pan-x pan-y' }}
            >
                <div
                    ref={hallRef}
                    style={{
                        zoom,
                        width: HALL_WIDTH,
                        marginLeft: offsetX / scale,
                        marginRight: offsetX / scale,
                        marginTop: offsetY / scale,
                        marginBottom: offsetY / scale,
                    }}
                    className="relative border-[3px] border-[#16121c] bg-[#2a2431] shadow-[0_6px_0_#100e17,0_12px_26px_#080e1799]"
                >
                    <div className="relative grid grid-cols-[106px_minmax(0,1fr)_106px] gap-4 border-t-[6px] border-b-4 border-[#17131d] border-t-[#8f6b5d] px-7 pt-5 pb-8 [background:linear-gradient(180deg,#19152080,transparent_35%,#16121c90),repeating-linear-gradient(90deg,#1c1924_0_2px,#34303e_2px_4px,#292532_4px_12.5%)] shadow-[inset_0_4px_#17131d,inset_0_-8px_#36303d]">
                        <StageWing />
                        {/* Lifted above the darkness, and it GLOWS once the house
                            lights are out: the projector is the only light source
                            left, which is what makes the hall read as dark rather
                            than as a dimmed picture. */}
                        <div className={`relative z-[9] aspect-[2.4] min-w-0 border-[10px] border-[#443e50] border-t-[#777080] bg-[#0e1018] focus-within:outline-2 focus-within:outline-offset-4 focus-within:outline-[#9aceee] ${lightsOn ? 'shadow-[0_0_0_3px_#14121a,5px_6px_0_#191520]' : 'shadow-[0_0_0_3px_#14121a,0_0_70px_#9aceee4d]'}`}>
                            <div ref={screenRef} className="rs-projector peer absolute inset-0"
                                style={{ '--projector-scale': Math.max(0.8, Math.min(3, 1 / scale)) } as React.CSSProperties} />
                            <div className="pointer-events-none absolute inset-0 hidden place-items-center px-2 text-center text-xs font-medium text-[#a7a0af] peer-empty:grid">{screenFallback}</div>
                        </div>
                        <StageWing night />
                        <div aria-hidden="true" className="pointer-events-none absolute inset-x-[10%] bottom-1 flex h-[22px] items-center gap-4">
                            <span className="h-px flex-1 [background:linear-gradient(90deg,transparent,#95745f)]" />
                            <span className="flex items-center gap-2 rounded-[2px] border border-[#7e5c4e] bg-[#201823] px-3 py-0.5 font-mono text-[9px] leading-tight font-bold tracking-[0.28em] text-[#ebc899] shadow-[0_2px_0_#15101a]">
                                <Film className="size-3" /> CINEMA
                            </span>
                            <span className="h-px flex-1 [background:linear-gradient(270deg,transparent,#95745f)]" />
                        </div>
                    </div>
                    <div className="relative isolate grid grid-cols-[96px_repeat(3,minmax(0,1fr))_88px_repeat(3,minmax(0,1fr))_96px] gap-x-3 gap-y-3 px-4 pt-5 pb-7 [background:repeating-conic-gradient(#ffffff05_0%_25%,transparent_0%_50%)_0_0/6px_6px,linear-gradient(180deg,#342d3b,#25212d)]">
                        <div aria-hidden="true" className={`${SIDE_RUNNER} left-4`} />
                        <div aria-hidden="true" className={`${SIDE_RUNNER} right-4`} />
                        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 col-start-5 col-end-6 border-x border-[#59424d] [background:repeating-conic-gradient(#ffffff06_0%_25%,transparent_0%_50%)_0_0/6px_6px,linear-gradient(90deg,#34232e,#46303d_50%,#34232e)] shadow-[inset_3px_0_#241c28,inset_-3px_0_#241c28]" />
                        {ROW_LABELS.map((label, row) => (
                            <Fragment key={label}>
                                <div aria-hidden="true" className={`pointer-events-none absolute inset-0 -z-20 col-span-full row-span-1 bg-linear-to-b ${TIER_ROWS[row].position} ${TIER_ROWS[row].carpet}`}>
                                    <div className="absolute inset-0 [background:repeating-conic-gradient(#ffffff07_0%_25%,transparent_0%_50%)_0_0/6px_6px]" />
                                </div>
                                {row > 0 && (
                                    <div aria-hidden="true" className={`pointer-events-none absolute inset-x-0 -top-1 -z-[5] col-span-full row-span-1 h-px bg-[#765a65] ${TIER_ROWS[row].position}`} />
                                )}
                                <div aria-hidden="true" className="pointer-events-none relative">
                                    {row === ROW_LABELS.length - 1 ? <ExitDoor /> : <WallSconce />}
                                    <AisleLight />
                                    <span className="absolute right-0 bottom-2 font-mono text-[11px] text-[#a5b7c2]">{label}</span>
                                </div>
                                {[0, 1, 2].map(col => seatCell(row * 6 + col))}
                                <div aria-hidden="true" className="relative"><AisleLight /></div>
                                {[3, 4, 5].map(col => seatCell(row * 6 + col))}
                                <div aria-hidden="true" className="pointer-events-none relative">
                                    {row === ROW_LABELS.length - 1 ? <ExitDoor /> : <WallSconce />}
                                    <AisleLight />
                                </div>
                            </Fragment>
                        ))}
                    </div>
                    {/* The darkness itself. Above the seats and the wall art,
                        below the screen (z-9), so only the stage stays lit. It
                        stays MOUNTED and fades, because a lights-off that snaps
                        on reads as a glitch rather than as a light switch. */}
                    <div
                        aria-hidden="true"
                        className={`pointer-events-none absolute inset-0 z-[6] bg-[#05070d] transition-opacity duration-500 ease-out ${lightsOn ? 'opacity-0' : 'opacity-[0.72]'}`}
                    />
                </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-[var(--border)] px-3 py-2 text-xs">
                <LockKeyhole className="h-3.5 w-3.5 text-[#e8be80]" />
                <span role="status">{error || (!snapshot ? 'Connecting to Cinema...' : seats.length >= 24 && !seats.some(seat => seat.userId === selfId) ? 'Cinema is full. You can still watch and chat.' : 'Movement locked. Select an available seat to change seats.')}</span>
                <span className="ml-auto text-[var(--text-muted)]">{seats.length} / 24 seats</span>
            </div>
        </section>
    );
}
type RoomChatBubbleProps = { text?: string } & (
    | { variant: 'gaming' }
    | { variant: 'cinema'; zoom: number }
);

/**
 * DOM bubble for a seated resident.
 *
 * One paper quote for every scene - the Cinema, the Gaming couch and the
 * Working Area canvas all read the same palette - so a line of room chat looks
 * the same wherever the person is sitting. Only the ANCHOR and the SIZE UNIT
 * differ: the hall is scaled with CSS zoom and the quote is scaled back to
 * screen space, while the arcade sizes everything from the artwork's width.
 * Padding, radius, tail and the offset shadow are in `em`, so the bubble keeps
 * its proportions at any size.
 */
function RoomChatBubble(props: RoomChatBubbleProps) {
    if (!props.text) return null;

    const cinema = props.variant === 'cinema';
    return (
        <span
            aria-hidden="true"
            className={`pointer-events-none absolute left-1/2 -translate-x-1/2 ${cinema
                ? 'bottom-[calc(100%-2px)] z-20'
                : 'bottom-full z-10'}`}
        >
            <span
                className={`relative block origin-bottom whitespace-pre-line break-words rounded-[0.4em] border border-(--bubble-ink) bg-(--bubble-paper) px-[0.6em] py-[0.2em] text-left font-medium leading-tight text-(--bubble-ink) ${cinema
                    ? 'text-[10px]'
                    : 'text-[clamp(6px,0.95cqw,11px)]'}`}
                style={{
                    '--bubble-paper': PAPER_BUBBLE_STYLE.paper,
                    '--bubble-ink': PAPER_BUBBLE_STYLE.ink,
                    maxWidth: cinema ? PAPER_BUBBLE_STYLE.maxWidth : '18cqw',
                    boxShadow: `0.2em 0.2em 0 ${PAPER_BUBBLE_STYLE.ink}`,
                    // Undo the hall zoom so the quote stays in screen space.
                    transform: cinema ? `scale(${1 / (props.zoom || 1)})` : undefined,
                } as React.CSSProperties}
            >
                {props.text}
                <span className="absolute -bottom-[0.35em] left-1/2 h-[0.7em] w-[0.7em] -translate-x-1/2 rotate-45 border-r border-b border-(--bubble-ink) bg-(--bubble-paper)" />
            </span>
        </span>
    );
}
