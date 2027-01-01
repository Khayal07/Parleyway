/** Finds the walking way between two stops along the streets of the map tiles.
 *
 * The tiles know lines, not crossings: a side street may end in the middle of a longer line, and a
 * street is cut where a tile ends. So first every line is cut where it meets another one, ends that
 * lie together become one crossing, and then A* looks for the shortest way. */
import { distance, type Box, type Point } from "./geo";

export interface Road {
  line: Point[];
  /** What a metre feels like: 1 on a footway, more on a busy road. */
  cost: number;
  /** Bridges and tunnels cross other streets without meeting them. */
  level: number;
}

const COST: Record<string, number> = {
  path: 1,
  pedestrian: 1,
  pier: 1,
  minor: 1,
  track: 1.05,
  service: 1.1,
  tertiary: 1.1,
  secondary: 1.25,
  primary: 1.45,
  trunk: 2,
};

/** The cost of walking on a road class of the map, or null where nobody walks (motorways, rails, ferries). */
export const walkingCost = (roadClass: unknown): number | null =>
  (typeof roadClass === "string" && COST[roadClass]) || null;

/** The part of a segment inside a box, or null. */
function clipSegment(a: Point, b: Point, [x0, y0, x1, y1]: Box): [Point, Point] | null {
  let from = 0;
  let to = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  for (const [p, q] of [[-dx, a[0] - x0], [dx, x1 - a[0]], [-dy, a[1] - y0], [dy, y1 - a[1]]]) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) from = Math.max(from, r);
    else to = Math.min(to, r);
  }
  if (from >= to) return null;
  const at = (t: number): Point => [a[0] + dx * t, a[1] + dy * t];
  return [from === 0 ? a : at(from), to === 1 ? b : at(to)];
}

/** Cuts a line at the edge of its tile, so that it meets the same street of the neighbour exactly there. */
export function clipLine(line: Point[], box: Box): Point[][] {
  const pieces: Point[][] = [];
  let open: Point[] | null = null;
  for (let i = 1; i < line.length; i++) {
    const s = clipSegment(line[i - 1], line[i], box);
    if (!s) {
      open = null;
      continue;
    }
    if (open && s[0] === line[i - 1]) open.push(s[1]);
    else pieces.push((open = [s[0], s[1]]));
    if (s[1] !== line[i]) open = null;
  }
  return pieces;
}

interface Graph {
  nodes: Point[];
  /** For every node: neighbour, metres, metres as they feel. */
  edges: [to: number, metres: number, felt: number][][];
}

const TOGETHER = 1.5; // metres; the tiles round their points to about half a metre
const CELL = 40;

/** One number for a square of a grid: much faster to look up than a text. */
const cellKey = (x: number, y: number) => x * 4_194_304 + y;

class Nodes {
  readonly nodes: Point[] = [];
  private grid = new Map<number, number[]>();

  at(p: Point): number {
    const gx = Math.floor(p[0] / TOGETHER);
    const gy = Math.floor(p[1] / TOGETHER);
    for (let x = gx - 1; x <= gx + 1; x++)
      for (let y = gy - 1; y <= gy + 1; y++)
        for (const n of this.grid.get(cellKey(x, y)) ?? [])
          if (distance(this.nodes[n], p) <= TOGETHER) return n;
    const key = cellKey(gx, gy);
    const cell = this.grid.get(key);
    const n = this.nodes.push(p) - 1;
    if (cell) cell.push(n);
    else this.grid.set(key, [n]);
    return n;
  }
}

interface Segment {
  a: Point;
  b: Point;
  cost: number;
  level: number;
  /** Where it has to be cut, 0..1. */
  cuts: number[];
}

/** Where on a segment the point p lies (0..1) and how far beside it. */
export function foot(a: Point, b: Point, p: Point): { t: number; d: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
  return { t, d: Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]) };
}

function meet(s: Segment, o: Segment) {
  if (s.level !== o.level) return; // they still meet where their ends are
  for (const [one, two] of [[s, o], [o, s]])
    for (const end of [two.a, two.b]) {
      const { t, d } = foot(one.a, one.b, end);
      if (d <= TOGETHER && t > 0 && t < 1) one.cuts.push(t);
    }
  const d1: Point = [s.b[0] - s.a[0], s.b[1] - s.a[1]];
  const d2: Point = [o.b[0] - o.a[0], o.b[1] - o.a[1]];
  const cross = d1[0] * d2[1] - d1[1] * d2[0];
  if (Math.abs(cross) < 1e-6) return;
  const wx = o.a[0] - s.a[0];
  const wy = o.a[1] - s.a[1];
  const t = (wx * d2[1] - wy * d2[0]) / cross;
  const u = (wx * d1[1] - wy * d1[0]) / cross;
  if (t > 0 && t < 1 && u > 0 && u < 1) {
    s.cuts.push(t);
    o.cuts.push(u);
  }
}

export function buildGraph(roads: Road[], area?: Box): Graph {
  const segments: Segment[] = [];
  for (const { line, cost, level } of roads)
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]];
      if (
        area &&
        (Math.max(a[0], b[0]) < area[0] || Math.min(a[0], b[0]) > area[2] ||
          Math.max(a[1], b[1]) < area[1] || Math.min(a[1], b[1]) > area[3])
      )
        continue;
      if (a[0] !== b[0] || a[1] !== b[1]) segments.push({ a, b, cost, level, cuts: [] });
    }

  // Only segments in the same square of 40 m can meet
  const grid = new Map<number, number[]>();
  segments.forEach((s, i) => {
    const x1 = Math.floor((Math.max(s.a[0], s.b[0]) + TOGETHER) / CELL);
    const y1 = Math.floor((Math.max(s.a[1], s.b[1]) + TOGETHER) / CELL);
    for (let x = Math.floor((Math.min(s.a[0], s.b[0]) - TOGETHER) / CELL); x <= x1; x++)
      for (let y = Math.floor((Math.min(s.a[1], s.b[1]) - TOGETHER) / CELL); y <= y1; y++) {
        const cell = grid.get(cellKey(x, y));
        if (cell) cell.push(i);
        else grid.set(cellKey(x, y), [i]);
      }
  });
  for (const cell of grid.values())
    for (let i = 0; i < cell.length; i++)
      for (let j = i + 1; j < cell.length; j++) meet(segments[cell[i]], segments[cell[j]]);

  const places = new Nodes();
  const edges: Graph["edges"] = [];
  for (const s of segments) {
    let before = -1;
    for (const t of [0, ...s.cuts.sort((x, y) => x - y), 1]) {
      const n = places.at([s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t]);
      if (before >= 0 && n !== before) {
        const metres = distance(places.nodes[before], places.nodes[n]);
        (edges[before] ??= []).push([n, metres, metres * s.cost]);
        (edges[n] ??= []).push([before, metres, metres * s.cost]);
      }
      before = n;
    }
  }
  for (let n = 0; n < places.nodes.length; n++) edges[n] ??= [];
  return { nodes: places.nodes, edges };
}

/** Which streets hang together. A courtyard without a gate must not be the start of a way. */
function islands({ edges }: Graph): Int32Array {
  const island = new Int32Array(edges.length).fill(-1);
  let count = 0;
  for (let start = 0; start < edges.length; start++) {
    if (island[start] >= 0) continue;
    const todo = [start];
    island[start] = count;
    for (let n = todo.pop(); n !== undefined; n = todo.pop())
      for (const [to] of edges[n])
        if (island[to] < 0) {
          island[to] = count;
          todo.push(to);
        }
    count++;
  }
  return island;
}

interface Snap {
  a: number;
  b: number;
  cost: number;
  p: Point;
  d: number;
}

/** The nearest street of every island. */
function snaps(g: Graph, island: Int32Array, p: Point, reach: number): Map<number, Snap> {
  const found = new Map<number, Snap>();
  g.edges.forEach((list, a) => {
    for (const [b, metres, felt] of list) {
      if (b < a) continue; // each edge once
      const { t, d } = foot(g.nodes[a], g.nodes[b], p);
      if (d > reach || d >= (found.get(island[a])?.d ?? Infinity)) continue;
      const [na, nb] = [g.nodes[a], g.nodes[b]];
      found.set(island[a], { a, b, cost: felt / metres, d, p: [na[0] + (nb[0] - na[0]) * t, na[1] + (nb[1] - na[1]) * t] });
    }
  });
  return found;
}

/** A queue that gives the smallest value first. */
class Heap {
  private items: [value: number, node: number][] = [];

  push(value: number, node: number) {
    const q = this.items;
    let i = q.push([value, node]) - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (q[up][0] <= q[i][0]) break;
      [q[up], q[i]] = [q[i], q[up]];
      i = up;
    }
  }

  pop(): number | undefined {
    const q = this.items;
    const first = q[0];
    const last = q.pop();
    if (!first || !last) return undefined;
    if (q.length) {
      q[0] = last;
      for (let i = 0; ; ) {
        const left = i * 2 + 1;
        let least = i;
        if (left < q.length && q[left][0] < q[least][0]) least = left;
        if (left + 1 < q.length && q[left + 1][0] < q[least][0]) least = left + 1;
        if (least === i) break;
        [q[least], q[i]] = [q[i], q[least]];
        i = least;
      }
    }
    return first[1];
  }
}

const REACH = 250; // metres from a stop to the nearest street
const MOST_DETOUR = 2.5;

/** The way from one place to another along the streets, both places included, or null when there is no
 * sensible one (then the map draws a straight line). */
export function findWay(roads: Road[], from: Point, to: Point): Point[] | null {
  const straight = distance(from, to);
  if (straight < 5) return null;
  const room = Math.max(400, straight * 0.5);
  const g = buildGraph(roads, [
    Math.min(from[0], to[0]) - room,
    Math.min(from[1], to[1]) - room,
    Math.max(from[0], to[0]) + room,
    Math.max(from[1], to[1]) + room,
  ]);
  const island = islands(g);
  const starts = snaps(g, island, from, REACH);
  const ends = snaps(g, island, to, REACH);
  let start: Snap | undefined;
  let end: Snap | undefined;
  for (const [id, s] of starts) {
    const e = ends.get(id);
    if (e && s.d + e.d < (start && end ? start.d + end.d : Infinity)) [start, end] = [s, e];
  }
  if (!start || !end) return null;

  let way: Point[] | null = null;
  if (start.a === end.a && start.b === end.b) way = [start.p, end.p];
  else {
    const last = { [end.a]: distance(end.p, g.nodes[end.a]) * end.cost, [end.b]: distance(end.p, g.nodes[end.b]) * end.cost };
    const GOAL = g.nodes.length;
    const cost = new Float64Array(GOAL + 1).fill(Infinity);
    const came = new Int32Array(GOAL + 1).fill(-1);
    const done = new Uint8Array(GOAL + 1);
    const queue = new Heap();
    const reach = (n: number, c: number, before: number) => {
      if (c >= cost[n]) return;
      cost[n] = c;
      came[n] = before;
      queue.push(c + (n === GOAL ? 0 : distance(g.nodes[n], end.p)), n);
    };
    for (const n of [start.a, start.b]) reach(n, distance(start.p, g.nodes[n]) * start.cost, -1);
    for (let n = queue.pop(); n !== undefined && n !== GOAL; n = queue.pop()) {
      if (done[n]) continue;
      done[n] = 1;
      if (n in last) reach(GOAL, cost[n] + last[n], n);
      for (const [next, , felt] of g.edges[n]) reach(next, cost[n] + felt, n);
    }
    if (cost[GOAL] === Infinity) return null;
    way = [end.p];
    for (let n = came[GOAL]; n >= 0; n = came[n]) way.unshift(g.nodes[n]);
    way.unshift(start.p);
  }

  const full = [from, ...way, to];
  let metres = 0;
  for (let i = 1; i < full.length; i++) metres += distance(full[i - 1], full[i]);
  // Short hops may go round a block, a long way must not
  if (metres > Math.max(straight * MOST_DETOUR, straight + 200)) return null;
  return simplify(full, 1);
}

/** Leaves out the points that change the line by less than `off` metres (Douglas and Peucker). */
export function simplify(line: Point[], off: number): Point[] {
  const keep = new Uint8Array(line.length);
  keep[0] = keep[line.length - 1] = 1;
  const todo: [number, number][] = [[0, line.length - 1]];
  for (let part = todo.pop(); part; part = todo.pop()) {
    const [first, last] = part;
    let far = -1;
    let most = off;
    for (let i = first + 1; i < last; i++) {
      const { d } = foot(line[first], line[last], line[i]);
      if (d > most) {
        most = d;
        far = i;
      }
    }
    if (far > 0) {
      keep[far] = 1;
      todo.push([first, far], [far, last]);
    }
  }
  return line.filter((_, i) => keep[i]);
}
