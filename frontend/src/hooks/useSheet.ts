import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

const TOP = 144; // what stays free above the open sheet
const PEEK = 176; // the clock and the days

export type SheetStop = "full" | "half" | "peek";
const ORDER: SheetStop[] = ["full", "half", "peek"];

/** The sheet of a phone: three heights, dragged with a finger or switched with a button. */
export function useSheet(windowHeight: number) {
  const box = useRef<HTMLElement | null>(null);
  const [stop, setStop] = useState<SheetStop>("half");
  const drag = useRef<{ id: number; y: number; from: number; last: number; at: number; speed: number } | null>(null);

  const height = windowHeight - TOP;
  const offset: Record<SheetStop, number> = {
    full: 0,
    half: Math.max(0, height - Math.round(windowHeight * 0.47)),
    peek: Math.max(0, height - PEEK),
  };
  const place = (y: number, glide: boolean) => {
    box.current?.classList.toggle("glide", glide);
    // Not through a variable: everything in the sheet would be styled again on every move
    if (box.current) box.current.style.translate = `0 ${y}px`;
  };

  // React hands over the same element after every drawing; only a new one has to be put in its place
  const ref = (node: HTMLElement | null) => {
    if (!node || node === box.current) return;
    box.current = node;
    place(offset[stop], false);
  };
  useEffect(() => {
    if (!drag.current) place(offset[stop], true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stop, windowHeight]);

  const onPointerDown = (e: ReactPointerEvent) => {
    if ((e.target as Element).closest("input, button:not(.grip), a")) return;
    drag.current = { id: e.pointerId, y: e.clientY, from: offset[stop], last: e.clientY, at: e.timeStamp, speed: 0 };
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    // Captured only once it moves, otherwise a tap on the grip would lose its click
    if (Math.abs(e.clientY - d.y) > 4) e.currentTarget.setPointerCapture(e.pointerId);
    d.speed = d.speed * 0.6 + ((e.clientY - d.last) / Math.max(1, e.timeStamp - d.at)) * 0.4;
    d.last = e.clientY;
    d.at = e.timeStamp;
    let y = d.from + e.clientY - d.y;
    if (y < 0) y = -Math.sqrt(-y) * 2; // past the ends it follows like rubber
    if (y > offset.peek) y = offset.peek + Math.sqrt(y - offset.peek) * 2;
    place(y, false);
  };
  const onPointerUp = (e: ReactPointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d || Math.abs(e.clientY - d.y) <= 4) return;
    const y = d.from + e.clientY - d.y + d.speed * 180;
    const next = ORDER.reduce((a, b) => (Math.abs(offset[b] - y) < Math.abs(offset[a] - y) ? b : a));
    if (next === stop) place(offset[stop], true);
    setStop(next);
  };

  return {
    ref,
    stop,
    setStop,
    /** How much of the window it covers. */
    covers: height - offset[stop],
    /** For the parts of the sheet that drag it. */
    handle: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp },
  };
}
