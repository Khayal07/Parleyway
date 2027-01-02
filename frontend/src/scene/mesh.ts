/** Turns one map tile into the triangles of the city model: houses, domes, trees and water.
 * Lengths in a mesh are tenths of a metre from the middle of its tile, so they fit into 16 bits. */
import { classifyRings, type VectorTile, type VectorTileFeature } from "@mapbox/vector-tile";
import earcut from "earcut";
import { SPARSE, type Box, type Point } from "./geo";
import { clipLine, walkingCost, type Road } from "./streets";

export interface Mesh {
  v: Int16Array;
  i: Uint32Array;
}

/** A building that is high enough to hide a column: middle, half its width, height. */
export type Tall = [x: number, y: number, r: number, h: number];

export interface TileMeshes {
  houses: Mesh;
  trees: Mesh;
  water: Mesh;
  tall: Tall[];
  /** How many buildings, and which part of the land they cover (0..1). */
  buildings: number;
  covered: number;
}

/** A known roof shape: where, 1 dome or 2 pointed, height of the roof, height of all. */
export type Roof = [x: number, y: number, shape: number, rise: number, height: number];

/** The kind of a triangle; the shaders read it from the same number as the seed. */
const KIND = { house: 0, landmark: 256, tree: 512, dome: 768 };
const UNIT = 10;

/** The same place always gives the same number, 0..1. */
const chance = (x: number, y: number) => {
  const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return s - Math.floor(s);
};
const short = (n: number) => Math.max(-32768, Math.min(32767, Math.round(n)));

class Builder {
  private v: number[] = [];
  readonly i: number[] = [];
  constructor(private middle: Point) {}

  /** x, y, z in metres; cx, cy is the middle of the building, which decides how far it sinks. */
  add(x: number, y: number, z: number, meta: number, cx: number, cy: number): number {
    const [mx, my] = this.middle;
    this.v.push(
      short((x - mx) * UNIT), short((y - my) * UNIT), short(z * UNIT), meta,
      short((cx - mx) * UNIT), short((cy - my) * UNIT),
    );
    return this.v.length / 6 - 1;
  }

  pack = (): Mesh => ({ v: new Int16Array(this.v), i: new Uint32Array(this.i) });
}

/** A half ball over a ring of points. */
function dome(m: Builder, ring: Point[], [cx, cy]: Point, z0: number, rise: number, seed: number, steps: number) {
  const meta = seed + KIND.dome;
  let low = ring.map((p) => m.add(p[0], p[1], z0, meta, cx, cy));
  for (let s = 1; s <= steps; s++) {
    const t = ((s / steps) * Math.PI) / 2;
    const k = Math.cos(t);
    const z = z0 + rise * Math.sin(t);
    if (s === steps) {
      const tip = m.add(cx, cy, z, meta, cx, cy);
      low.forEach((a, i) => m.i.push(a, low[(i + 1) % low.length], tip));
      break;
    }
    const up = ring.map((p) => m.add(cx + (p[0] - cx) * k, cy + (p[1] - cy) * k, z, meta, cx, cy));
    low.forEach((a, i) => {
      const j = (i + 1) % low.length;
      m.i.push(a, low[j], up[j], a, up[j], up[i]);
    });
    low = up;
  }
}

interface Outline {
  rings: Point[][];
  middle: Point;
  box: Box;
  area: number;
  /** 1 is a circle. */
  round: number;
  /** As in the map data; 5 m and less stands for "not known". */
  known: number;
  from: number;
}

const unknown = (o: Outline) => o.known <= 5;

interface Ground {
  box: Box;
  /** Position in the tile to metres. */
  at: (p: { x: number; y: number }) => Point;
  extent: number;
}

function features(tile: VectorTile, layer: string): VectorTileFeature[] {
  const l = tile.layers[layer];
  return l ? Array.from({ length: l.length }, (_, i) => l.feature(i)) : [];
}

function outlines(tile: VectorTile, ground: Ground): Outline[] {
  const list: Outline[] = [];
  for (const f of features(tile, "building")) {
    if (f.properties.hide_3d || f.type !== 3) continue;
    for (const poly of classifyRings(f.loadGeometry())) {
      const first = poly[0]?.[0];
      // A building on the edge is in both tiles. The one with its first corner draws it.
      if (!first || first.x < 0 || first.y < 0 || first.x >= ground.extent || first.y >= ground.extent) continue;
      const rings = poly.map((r) => r.slice(0, -1).map(ground.at)).filter((r) => r.length > 2);
      const out = rings[0];
      if (!out) continue;
      const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
      let area = 0;
      let edge = 0;
      let mx = 0;
      let my = 0;
      out.forEach((p, k) => {
        const q = out[(k + 1) % out.length];
        area += p[0] * q[1] - q[0] * p[1];
        edge += Math.hypot(q[0] - p[0], q[1] - p[1]);
        mx += p[0];
        my += p[1];
        box[0] = Math.min(box[0], p[0]);
        box[1] = Math.min(box[1], p[1]);
        box[2] = Math.max(box[2], p[0]);
        box[3] = Math.max(box[3], p[1]);
      });
      area = Math.abs(area / 2);
      const known = Number(f.properties.render_height) || 0;
      if (area < (known > 12 ? 1 : 14)) continue;
      list.push({
        rings, box, area, known,
        middle: [mx / out.length, my / out.length],
        round: out.length >= 8 ? (4 * Math.PI * area) / (edge * edge) : 0,
        from: Number(f.properties.render_min_height) || 0,
      });
    }
  }
  return list;
}

const inside = ([x0, y0, x1, y1]: Box, p: Point) => p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1;

/** Heights are rare in the open data. A village gets low houses, a dense town higher ones. */
function guessHeight(o: Outline, seed: number, dense: number): number {
  if (o.area > 2600) return 8;
  if (o.area < 50) return 3.5 + dense * 2 + seed / 110;
  const low = 4 + dense * 4;
  return low + (seed / 255) * (3 + dense * 4);
}

function building(m: Builder, o: Outline, dense: number, holy: Point[], roofs: Roof[]): number {
  const [x0, y0, x1, y1] = o.box;
  const [cx, cy] = o.middle;
  const seed = Math.floor(chance(cx, cy) * 255);
  const mosque = o.known < 16 && o.area > 60 && o.area < 4000 && holy.some((p) => inside(o.box, p));
  const radius = Math.sqrt(o.area / Math.PI);
  let h = o.known;
  if (unknown(o)) h = mosque ? 7 + Math.min(8, Math.sqrt(o.area) / 5) : guessHeight(o, seed, dense);

  let shape = 0;
  let rise = 0;
  const roof = roofs.find((r) => Math.abs(r[0] - (x0 + x1) / 2) < 2.5 && Math.abs(r[1] - (y0 + y1) / 2) < 2.5 && Math.abs(r[4] - h) < 1.5);
  if (roof) {
    shape = roof[2];
    rise = roof[3] || Math.min(h - o.from, radius);
  } else if (o.round > 0.9 && h >= 16 && radius > 4 && radius < 26) {
    shape = 1;
    rise = Math.min(radius * 0.9, (h - o.from) * 0.6);
  }
  const landmark = shape > 0 || o.from > 0 || mosque;
  const meta = seed + (landmark ? KIND.landmark : KIND.house);
  const wall = h - rise;

  const tops = o.rings.map((ring) => {
    const at = ring.map((p) => [m.add(p[0], p[1], o.from, meta, cx, cy), m.add(p[0], p[1], wall, meta, cx, cy)]);
    at.forEach((a, k) => {
      const b = at[(k + 1) % at.length];
      m.i.push(a[0], b[0], b[1], a[0], b[1], a[1]);
    });
    return at.map((a) => a[1]);
  });

  if (shape === 1) dome(m, o.rings[0], o.middle, wall, rise, seed, 7);
  else if (shape === 2) {
    const tip = m.add(cx, cy, h, seed + KIND.dome, cx, cy);
    tops[0].forEach((a, k) => m.i.push(a, tops[0][(k + 1) % tops[0].length], tip));
  } else {
    const holes: number[] = [];
    let count = 0;
    o.rings.forEach((r, k) => {
      if (k) holes.push(count);
      count += r.length;
    });
    const top = tops.flat();
    for (const k of earcut(o.rings.flat(2), holes)) m.i.push(top[k]);
    if (mosque) {
      const r = Math.min(x1 - x0, y1 - y0) * 0.3;
      const middle: Point = [(x0 + x1) / 2, (y0 + y1) / 2];
      const ring = Array.from({ length: 14 }, (_, k): Point => [
        middle[0] + Math.cos((k / 14) * 2 * Math.PI) * r,
        middle[1] + Math.sin((k / 14) * 2 * Math.PI) * r,
      ]);
      dome(m, ring, middle, h, r * 0.85, seed, 4);
    }
  }
  return h;
}

/** Where trees stand and how many square metres of ground each one has. */
const WOODS: [layer: string, kind: string, every: number][] = [
  ["landcover", "wood", 260],
  ["landcover", "grass", 900],
  ["landuse", "cemetery", 420],
];

/** Where no houses are known, a town would be an empty plain. Like on a wooden model of a town, a few
 * trees stand for the gardens there. They keep away from the streets. */
const GARDENS: (typeof WOODS)[number] = ["landuse", "residential", 1500];
const KEEP_OFF = 5; // metres at least, and at most twice as much

function nearStreets(tile: VectorTile, ground: Ground): (x: number, y: number) => boolean {
  const cells = new Set<number>();
  const cell = (x: number, y: number) => Math.floor(x / KEEP_OFF) * 4_194_304 + Math.floor(y / KEEP_OFF);
  for (const f of features(tile, "transportation"))
    for (const line of f.loadGeometry().map((l) => l.map(ground.at)))
      for (let i = 1; i < line.length; i++) {
        const steps = Math.ceil(Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]) / (KEEP_OFF / 2));
        for (let s = 0; s <= steps; s++) {
          const t = s / Math.max(1, steps);
          const x = line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t;
          const y = line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t;
          // the squares around it too: the street may run along the edge of its own
          for (const dx of [-KEEP_OFF, 0, KEEP_OFF]) for (const dy of [-KEEP_OFF, 0, KEEP_OFF]) cells.add(cell(x + dx, y + dy));
        }
      }
  return (x, y) => cells.has(cell(x, y));
}

function trees(m: Builder, tile: VectorTile, ground: Ground, most: number, gardens: boolean) {
  const blocked = gardens ? nearStreets(tile, ground) : () => false;
  const woods = [...WOODS, ...(gardens ? [GARDENS] : [])].flatMap(([layer, kind, every]) =>
    features(tile, layer)
      .filter((f) => f.type === 3 && f.properties.class === kind)
      .flatMap((f) => classifyRings(f.loadGeometry()).map((rings) => ({ rings, every }))),
  ).map(({ rings, every }) => {
    const r = rings.map((ring) => ring.map(ground.at));
    const b = ground.box;
    const xs = r[0].map((p) => p[0]);
    const ys = r[0].map((p) => p[1]);
    const box: Box = [
      Math.max(b[0], Math.min(...xs)), Math.max(b[1], Math.min(...ys)),
      Math.min(b[2], Math.max(...xs)), Math.min(b[3], Math.max(...ys)),
    ];
    return { rings: r, box, every };
  });
  // A whole mountain of forest would be a million triangles: then the trees stand further apart
  const wanted = woods.reduce((n, w) => n + (Math.max(0, w.box[2] - w.box[0]) * Math.max(0, w.box[3] - w.box[1])) / w.every, 0);
  const thin = Math.max(1, wanted / most);

  for (const { rings, box, every } of woods) {
    const step = Math.sqrt(every * thin);
    for (let px = box[0] + step / 2; px < box[2]; px += step)
      for (let py = box[1] + step / 2; py < box[3]; py += step) {
        const x = px + (chance(px, py) - 0.5) * step;
        const y = py + (chance(py, px) - 0.5) * step;
        let within = false;
        for (const r of rings)
          for (let a = 0, b = r.length - 1; a < r.length; b = a++)
            if (r[a][1] > y !== r[b][1] > y && x < ((r[b][0] - r[a][0]) * (y - r[a][1])) / (r[b][1] - r[a][1]) + r[a][0])
              within = !within;
        if (within && !blocked(x, y)) tree(m, x, y, Math.min(1.5, Math.sqrt(thin)));
      }
  }
}

function tree(m: Builder, x: number, y: number, size: number) {
  const seed = Math.floor(chance(x, y) * 255);
  const meta = seed + KIND.tree;
  const h = (6 + seed / 40) * size;
  const r = (2.4 + seed / 130) * size;
  const low = m.add(x, y, 0.5, meta, x, y);
  const tip = m.add(x, y, h, meta, x, y);
  const ring = [0, 1, 2, 3, 4].map((k) => {
    const a = (k * 2 * Math.PI) / 5 + seed;
    return m.add(x + Math.cos(a) * r, y + Math.sin(a) * r, h * 0.52, meta, x, y);
  });
  ring.forEach((a, k) => {
    const b = ring[(k + 1) % 5];
    m.i.push(low, a, b, a, b, tip);
  });
}

/** The water of a tile. `unit`: how many steps one metre has in the mesh (fewer for the big far tiles). */
export function waterMesh(tile: VectorTile, ground: Ground, unit = UNIT): Mesh {
  const v: number[] = [];
  const index: number[] = [];
  const mx = (ground.box[0] + ground.box[2]) / 2;
  const my = (ground.box[1] + ground.box[3]) / 2;
  for (const f of features(tile, "water")) {
    if (f.type !== 3 || f.properties.brunnel === "tunnel") continue;
    for (const poly of classifyRings(f.loadGeometry())) {
      const flat: number[] = [];
      const holes: number[] = [];
      const base = v.length / 2;
      poly.forEach((ring, k) => {
        if (k) holes.push(flat.length / 2);
        for (const p of ring.slice(0, -1)) {
          const [x, y] = ground.at(p);
          flat.push(x, y);
          v.push(short((x - mx) * unit), short((y - my) * unit));
        }
      });
      for (const k of earcut(flat, holes)) index.push(base + k);
    }
  }
  return { v: new Int16Array(v), i: new Uint32Array(index) };
}

/** From the numbers inside a tile to metres in the scene. */
export function groundOf(tile: VectorTile, box: Box): Ground {
  const extent = Object.values(tile.layers)[0]?.extent ?? 4096;
  const size = (box[2] - box[0]) / extent;
  return { box, extent, at: (p) => [box[0] + p.x * size, box[3] - p.y * size] };
}

export function tileMeshes(tile: VectorTile, box: Box, options: { mostTrees: number; roofs?: Roof[] }): TileMeshes {
  const ground = groundOf(tile, box);
  const middle: Point = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const list = outlines(tile, ground);
  const land = (box[2] - box[0]) * (box[3] - box[1]);
  const covered = list.reduce((sum, o) => sum + o.area, 0) / land;
  const dense = Math.min(1, covered / 0.22);
  const holy = features(tile, "poi")
    .filter((f) => f.properties.class === "place_of_worship" && f.properties.subclass === "muslim")
    .map((f) => ground.at(f.loadGeometry()[0][0]));
  const roofs = options.roofs?.filter((r) => inside(box, [r[0], r[1]])) ?? [];

  const houses = new Builder(middle);
  const tall: Tall[] = [];
  for (const o of list) {
    const h = building(houses, o, dense, holy, roofs);
    if (h > 18) tall.push([(o.box[0] + o.box[2]) / 2, (o.box[1] + o.box[3]) / 2, Math.max(o.box[2] - o.box[0], o.box[3] - o.box[1]) / 2, h]);
  }
  const wood = new Builder(middle);
  trees(wood, tile, ground, options.mostTrees, covered < SPARSE);
  return { houses: houses.pack(), trees: wood.pack(), water: waterMesh(tile, ground), tall, buildings: list.length, covered };
}

/** The streets of a tile on which people can walk, cut at its edge. */
export function tileRoads(tile: VectorTile, box: Box): Road[] {
  const ground = groundOf(tile, box);
  const roads: Road[] = [];
  for (const f of features(tile, "transportation")) {
    const cost = walkingCost(f.properties.class);
    if (cost === null || f.type !== 2) continue;
    const { brunnel, layer } = f.properties;
    const level = Number(layer) || (brunnel === "bridge" ? 1 : brunnel === "tunnel" ? -1 : 0);
    for (const line of f.loadGeometry())
      for (const piece of clipLine(line.map(ground.at), box)) roads.push({ line: piece, cost, level });
  }
  return roads;
}
