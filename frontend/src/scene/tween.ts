/** Moves numbers from one value to another over time. */

type Numbers<T> = { [K in keyof T]?: T[K] extends number ? number : never };

interface Options {
  delay?: number;
  ease?: (t: number) => number;
  done?: () => void;
}

interface Running {
  target: Record<string, number>;
  to: Record<string, number>;
  from: Record<string, number> | null;
  at: number;
  ms: number;
  ease: (t: number) => number;
  done?: () => void;
}

export const soft = (t: number) => 1 - (1 - t) ** 3;
export const even = (t: number) => t;
/** A little too far and back, like something heavy that is set down. */
export const spring = (t: number) => (t >= 1 ? 1 : 1 - 2 ** (-9 * t) * Math.cos(t * 9));

export class Tweens {
  private running = new Set<Running>();
  private frame = 0;
  constructor(private changed: () => void) {}

  /** ms = 0 puts the numbers there at once. A new wish for the same number replaces the old one. */
  to<T extends object>(target: T, to: Numbers<T>, ms: number, { delay = 0, ease = soft, done }: Options = {}) {
    const numbers = target as unknown as Record<string, number>;
    for (const r of this.running) {
      if (r.target !== numbers) continue;
      for (const key in to) delete r.to[key];
      if (!Object.keys(r.to).length && !r.done) this.running.delete(r);
    }
    if (!ms) {
      Object.assign(target, to);
      done?.();
      this.changed();
      return;
    }
    this.running.add({ target: numbers, to: { ...to } as Record<string, number>, from: null, at: performance.now() + delay, ms, ease, done });
    this.frame ||= requestAnimationFrame(this.step);
  }

  private step = (now: number) => {
    for (const r of [...this.running]) {
      if (now < r.at) continue;
      r.from ??= Object.fromEntries(Object.keys(r.to).map((k) => [k, r.target[k]]));
      const t = Math.min(1, (now - r.at) / r.ms);
      for (const key in r.to) r.target[key] = r.from[key] + (r.to[key] - r.from[key]) * r.ease(t);
      if (t === 1) {
        this.running.delete(r);
        r.done?.();
      }
    }
    this.changed();
    this.frame = this.running.size ? requestAnimationFrame(this.step) : 0;
  };

  stop() {
    cancelAnimationFrame(this.frame);
    this.running.clear();
  }
}
