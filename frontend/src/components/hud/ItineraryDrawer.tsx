import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useRef, type ReactNode } from "react";
import { useT } from "../../i18n";

export const DRAWER_WIDTH = 420; // px, from `sm` up; on a phone it is as wide as the screen

interface Props {
  open: boolean;
  onToggle: (open: boolean) => void;
  children: ReactNode;
}

// Xəritə üzərində sağdan sürüşən marşrut paneli
export default function ItineraryDrawer({ open, onToggle, children }: Props) {
  const t = useT();
  const reduced = useReducedMotion();

  // The button that was pressed disappears, so the focus moves to the one that took its place
  const openRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const pressedRef = useRef(false);
  const toggle = (next: boolean) => {
    pressedRef.current = true;
    onToggle(next);
  };
  useEffect(() => {
    // preventScroll: the drawer is still outside the screen when it starts to slide in
    if (pressedRef.current) (open ? closeRef : openRef).current?.focus({ preventScroll: true });
    pressedRef.current = false;
  }, [open]);

  return (
    <>
      {!open && (
        <button
          ref={openRef}
          onClick={() => toggle(true)}
          className="hud-panel pointer-events-auto absolute right-3 top-3 z-[1001] px-3 py-2 font-mono text-[11px] uppercase tracking-wider text-primary-deep transition-colors hover:bg-surface"
        >
          ☰ {t.showItinerary}
        </button>
      )}
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={reduced ? { opacity: 0 } : { x: "100%" }}
            animate={reduced ? { opacity: 1 } : { x: 0 }}
            exit={reduced ? { opacity: 0 } : { x: "100%" }}
            transition={
              reduced ? { duration: 0.15 } : { type: "spring", stiffness: 260, damping: 30 }
            }
            className="pointer-events-auto absolute inset-y-0 right-0 z-[1001] flex w-full flex-col sm:w-[420px]"
          >
            <div className="hud-panel m-2 flex min-h-0 flex-1 flex-col !rounded-xl">
              <div className="flex items-center justify-between border-b border-line px-4 py-2">
                <span className="font-mono text-[11px] tracking-[0.18em] text-muted">
                  {t.showItinerary.toUpperCase()}
                </span>
                <button
                  ref={closeRef}
                  onClick={() => toggle(false)}
                  className="rounded-md px-2 py-1 font-mono text-[11px] text-muted transition-colors hover:text-ink"
                >
                  ✕ {t.close}
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
