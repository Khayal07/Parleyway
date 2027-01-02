/** The thread: one piece of the route as a flat ribbon on the ground. */
import { distance, type Point } from "./geo";

export interface Thread {
  points: Point[];
  /** Metres from the start to each point. */
  at: number[];
  length: number;
  /** x, y, side x, side y, metres from the start; two corners for every point. */
  vertices: Float32Array;
  indices: Uint16Array;
  /** What can be animated: the shown part (0..1), strength, dashes, and how much the roofs beside it sink. */
  from: number;
  to: number;
  alpha: number;
  dash: number;
  room: number;
}

/** Cuts the corners twice, so that the thread bends and does not break. The ends stay. */
function round(points: Point[]): Point[] {
  let p = points;
  for (let pass = 0; pass < 2; pass++) {
    const next: Point[] = [p[0]];
    for (let i = 0; i < p.length - 1; i++) {
      const [a, b] = [p[i], p[i + 1]];
      // A long straight street keeps its line: only the last 12 m before a corner are cut
      const cut = Math.min(0.25, 12 / (distance(a, b) || 1));
      const between = (t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      if (i > 0) next.push(between(cut));
      if (i < p.length - 2) next.push(between(1 - cut));
    }
    next.push(p[p.length - 1]);
    p = next;
  }
  return p.filter((a, i) => i === 0 || distance(a, p[i - 1]) > 0.3);
}

const MOST_POINTS = 30_000; // two corners each must fit into a 16 bit index

export function makeThread(way: Point[]): Thread {
  let points = round(way.length > MOST_POINTS / 4 ? [way[0], way[way.length - 1]] : way);
  if (points.length < 2) points = [way[0], [way[0][0] + 0.5, way[0][1]]]; // both ends in one place
  const at = [0];
  for (let i = 1; i < points.length; i++) at.push(at[i - 1] + distance(points[i], points[i - 1]));

  const vertices = new Float32Array(points.length * 10);
  const indices = new Uint16Array((points.length - 1) * 6);
  const direction = (a: Point, b: Point): Point => {
    const l = distance(a, b) || 1;
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  };
  points.forEach((p, i) => {
    const after = i < points.length - 1 ? direction(p, points[i + 1]) : direction(points[i - 1], p);
    const before = i ? direction(points[i - 1], p) : after;
    let nx = -(before[1] + after[1]);
    let ny = before[0] + after[0];
    const l = Math.hypot(nx, ny) || 1;
    nx /= l;
    ny /= l;
    // The outside of a bend is longer, but a hairpin must not grow a spike
    const k = Math.min(1.6, 1 / Math.max(0.3, -before[1] * nx + before[0] * ny));
    nx *= k;
    ny *= k;
    vertices.set([p[0], p[1], -nx, -ny, at[i], p[0], p[1], nx, ny, at[i]], i * 10);
    if (i) {
      const b = i * 2;
      indices.set([b - 2, b - 1, b, b - 1, b + 1, b], (i - 1) * 6);
    }
  });
  return { points, at, length: at[at.length - 1], vertices, indices, from: 0, to: 1, alpha: 1, dash: 0, room: 1 };
}

/** The place at k (0..1) of a thread. */
export function along(t: Pick<Thread, "points" | "at" | "length">, k: number): Point {
  const d = Math.max(0, Math.min(1, k)) * t.length;
  let i = 1;
  while (i < t.at.length - 1 && t.at[i] < d) i++;
  const f = (d - t.at[i - 1]) / (t.at[i] - t.at[i - 1] || 1);
  const [a, b] = [t.points[i - 1], t.points[i]];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}
