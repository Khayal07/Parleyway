import { useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import type { DayPage, Moment } from "../lib/daybook";

interface Frame extends Moment {
  ms: number; // how long the clock takes to get here from the frame before
}

const WALK_MS = 1600;
const STAY_MS = 1000;
const LAST_MINUTES = 30;

/** From stop to stop: a walk takes as long as the next one, and the hours at a stop pass quickly. */
export function framesOf(pages: DayPage[]): Frame[] {
  return pages.flatMap(({ day, ways, rows }) => {
    if (ways.length === 0) {
      return rows.filter((r) => r.item).map((r) => ({ day, t: r.start, ms: STAY_MS }));
    }
    return ways.flatMap((way, n) => [
      { day, t: way.start, ms: n === 0 ? 0 : STAY_MS },
      { day, t: way.end, ms: WALK_MS },
      ...(n === ways.length - 1 ? [{ day, t: way.end + LAST_MINUTES, ms: STAY_MS }] : []),
    ]);
  });
}

/** Plays the route: moves the clock through the days. */
export function usePlayback(pages: DayPage[], onMoment: (m: Moment) => void, onEnd: () => void) {
  const reduced = useReducedMotion();
  const [playing, setPlaying] = useState(false);
  const now = useRef({ pages, onMoment, onEnd });
  now.current = { pages, onMoment, onEnd };

  useEffect(() => {
    if (!playing) return;
    const frames = framesOf(now.current.pages);
    let at = 0;
    let since = performance.now();
    let drawn = 0;
    let handle = 0;
    const show = (m: Moment) => now.current.onMoment({ day: m.day, t: m.t });
    const finish = () => {
      setPlaying(false);
      now.current.onEnd();
    };
    if (frames.length < 2) return finish();
    show(frames[0]);

    if (reduced) {
      // No gliding: the clock jumps from stop to stop
      const timer = window.setInterval(() => (++at < frames.length ? show(frames[at]) : finish()), 1200);
      return () => window.clearInterval(timer);
    }
    const step = (time: number) => {
      const from = frames[at];
      const to = frames[at + 1];
      const k = to.ms ? Math.min(1, (time - since) / to.ms) : 1;
      // Thirty pictures a second are enough for a clock, and half the work
      if (k === 1 || time - drawn > 32) {
        drawn = time;
        show({ day: to.day, t: from.day === to.day ? from.t + (to.t - from.t) * k : to.t });
      }
      if (k === 1) {
        since = time;
        at++;
        if (at >= frames.length - 1) return finish();
      }
      handle = requestAnimationFrame(step);
    };
    handle = requestAnimationFrame(step);
    return () => cancelAnimationFrame(handle);
  }, [playing, reduced]);

  return { playing, play: () => setPlaying(true), pause: () => setPlaying(false) };
}
