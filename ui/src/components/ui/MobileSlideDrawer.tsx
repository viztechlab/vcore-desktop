import { useState, type CSSProperties, type HTMLAttributes, type ReactNode, type RefObject } from 'react';
import { CollapsibleWidth } from './CollapsibleWidth';

interface MobileSlideDrawerProps {
  open: boolean;
  side: 'left' | 'right';
  zIndex?: number;
  backdropProps?: HTMLAttributes<HTMLDivElement>;
  withBackdrop?: boolean;
  dataAttr?: string;
  children: ReactNode;
}

const SLIDE_EASE = '260ms cubic-bezier(0.22, 1, 0.36, 1)';

/**
 * GPU-composited slide-over drawer for mobile viewports.
 * - `side="left"` slides in from the left edge (-100% -> 0%) with a backdrop scrim.
 * - `side="right"` slides in from the right edge (+100% -> 0%) full-screen.
 * The shell stays mounted so even the very first open animates smoothly, while
 * children mount lazily on first open.
 */
export function MobileSlideDrawer({
  open,
  side,
  zIndex = 900,
  backdropProps,
  withBackdrop = false,
  dataAttr,
  children,
}: MobileSlideDrawerProps) {
  const [everOpened, setEverOpened] = useState(open);
  if (open && !everOpened) {
    setEverOpened(true);
  }

  const closedTransform = side === 'left' ? 'translate3d(-100%, 0, 0)' : 'translate3d(100%, 0, 0)';
  const visibilityTransition = open
    ? 'visibility 0s linear 0s'
    : 'visibility 0s linear 260ms';

  if (withBackdrop) {
    return (
      <div
        {...(dataAttr ? { [dataAttr]: '' } : {})}
        className="fixed inset-0 flex"
        style={{
          zIndex,
          background: 'rgba(0,0,0,0.58)',
          backdropFilter: 'blur(2px)',
          opacity: open ? 1 : 0,
          pointerEvents: open ? 'auto' : 'none',
          visibility: open ? 'visible' : 'hidden',
          transition: `opacity 220ms ease, ${visibilityTransition}`,
        }}
        aria-hidden={!open || undefined}
        inert={!open || undefined}
        {...backdropProps}
      >
        <div
          className="h-full max-w-[86vw] shadow-2xl flex will-change-transform"
          style={{
            background: 'var(--bg-sidebar)',
            transform: open ? 'translate3d(0, 0, 0)' : closedTransform,
            transition: `transform ${SLIDE_EASE}`,
          }}
        >
          {everOpened ? children : null}
        </div>
      </div>
    );
  }

  return (
    <div
      {...(dataAttr ? { [dataAttr]: '' } : {})}
      className="fixed inset-0 flex flex-col will-change-transform"
      style={{
        zIndex,
        background: 'var(--bg)',
        transform: open ? 'translate3d(0, 0, 0)' : closedTransform,
        pointerEvents: open ? 'auto' : 'none',
        visibility: open ? 'visible' : 'hidden',
        transition: `transform ${SLIDE_EASE}, ${visibilityTransition}`,
      }}
      aria-hidden={!open || undefined}
      inert={!open || undefined}
    >
      {everOpened ? children : null}
    </div>
  );
}

interface ResponsiveRightPanelProps {
  isMobile: boolean;
  open: boolean;
  width: number;
  className?: string;
  style?: CSSProperties;
  innerClassName?: string;
  fade?: boolean;
  wrapRef?: RefObject<HTMLDivElement | null>;
  innerRef?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}

export function ResponsiveRightPanel({
  isMobile,
  open,
  width,
  className,
  style,
  innerClassName,
  fade,
  wrapRef,
  innerRef,
  children,
}: ResponsiveRightPanelProps) {
  if (isMobile) {
    return (
      <MobileSlideDrawer open={open} side="right" zIndex={880}>
        {children}
      </MobileSlideDrawer>
    );
  }
  return (
    <CollapsibleWidth
      open={open}
      width={width}
      className={className}
      style={style}
      innerClassName={innerClassName}
      fade={fade}
      wrapRef={wrapRef}
      innerRef={innerRef}
    >
      {children}
    </CollapsibleWidth>
  );
}
