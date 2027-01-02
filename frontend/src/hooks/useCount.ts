import { useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";

/** A number that counts to its new value instead of jumping there. */
export function useCount(value: number, ms = 900): number {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(value);
  const at = useRef(value);

  useEffect(() => {
    const from = at.current;
    if (from === value) return;
    if (reduced) {
      at.current = value;
      setShown(value);
      return;
    }
    const start = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const k = Math.min(1, (now - start) / ms);
      at.current = k === 1 ? value : from + (value - from) * (1 - (1 - k) ** 3);
      setShown(at.current);
      if (k < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [value, ms, reduced]);

  return shown;
}
