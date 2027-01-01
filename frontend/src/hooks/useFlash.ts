import { useCallback, useEffect, useRef, useState } from "react";

/** A short "done" note: `on` is true for a moment after every flash(). */
export function useFlash(ms = 2500): [on: boolean, flash: () => void] {
  const [on, setOn] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const flash = useCallback(() => {
    window.clearTimeout(timer.current);
    setOn(true);
    timer.current = window.setTimeout(() => setOn(false), ms);
  }, [ms]);
  return [on, flash];
}
