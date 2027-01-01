/** Places, metres and map tiles. The scene counts in metres from the middle of its city
 * (x to the east, y to the north), so nothing here knows a particular city. */
import type { LatLon } from "./types";

export type Point = [x: number, y: number];
export type Box = [x0: number, y0: number, x1: number, y1: number];

export const EARTH = 40075016.686;
/** The finest tiles that exist. Buildings and streets come from these. */
export const NEAR_ZOOM = 14;
/** Less than this part of the land under houses: a small town, or one that nobody has drawn yet. */
export const SPARSE = 0.05;
/** Tiles for the water far away. */
export const FAR_ZOOM = 10;

const mercX = (lon: number) => (lon + 180) / 360;
function mercY(lat: number) {
  const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
}
/** The short way round the globe: the line at 180 degrees must not tear a city apart. */
const wrap = (d: number) => d - Math.round(d);

/** Middle of the scene in map units (0..1) and how many metres one map unit has there. */
export interface Frame {
  ox: number;
  oy: number;
  k: number;
}

export const frameAt = ([lat, lon]: LatLon): Frame => ({
  ox: mercX(lon),
  oy: mercY(lat),
  k: EARTH * Math.cos((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180),
});

export const toLocal = (f: Frame, [lat, lon]: LatLon): Point => [
  wrap(mercX(lon) - f.ox) * f.k,
  (f.oy - mercY(lat)) * f.k,
];

export function toLatLon(f: Frame, [x, y]: Point): LatLon {
  const lon = (f.ox + x / f.k) * 360 - 180;
  const my = f.oy - y / f.k;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI;
  return [lat, ((((lon + 180) % 360) + 360) % 360) - 180];
}

/** How far the map units of `lon` are shifted against the scene, in whole turns of the globe. */
export const turnsTo = (f: Frame, lon: number) => Math.round(mercX(lon) - f.ox);

export const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/* ---------- tiles ---------- */

export const tileSize = (f: Frame, z: number) => f.k / 2 ** z;
export const tileKey = (z: number, x: number, y: number) => `${z}/${x}/${y}`;

/** The tile with this key in metres. y0 is its southern edge. */
export function tileBox(f: Frame, key: string): Box {
  const [z, x, y] = key.split("/").map(Number);
  const n = 2 ** z;
  const size = f.k / n;
  const x0 = (wrap((x + 0.5) / n - f.ox) - 0.5 / n) * f.k;
  const y1 = (f.oy - y / n) * f.k;
  return [x0, y1 - size, x0 + size, y1];
}

/** Keys of the tiles that touch a box, the whole globe round. */
export function tilesIn(f: Frame, z: number, [x0, y0, x1, y1]: Box): string[] {
  const n = 2 ** z;
  const keys: string[] = [];
  const first = Math.floor((f.ox + x0 / f.k) * n);
  const last = Math.floor((f.ox + x1 / f.k) * n);
  const top = Math.max(0, Math.floor((f.oy - y1 / f.k) * n));
  const bottom = Math.min(n - 1, Math.floor((f.oy - y0 / f.k) * n));
  for (let x = first; x <= last; x++)
    for (let y = top; y <= bottom; y++) keys.push(tileKey(z, ((x % n) + n) % n, y));
  return keys;
}

/** The `cap` tiles nearest to what is shown, the nearest first. The first point counts most. */
export function nearestTiles(f: Frame, z: number, points: Point[], cap: number): string[] {
  const size = tileSize(f, z);
  const reach = size * (points.length > 1 ? 1.2 : 2.6);
  const score = new Map<string, number>();
  points.forEach((p, i) => {
    for (const key of tilesIn(f, z, [p[0] - reach, p[1] - reach, p[0] + reach, p[1] + reach])) {
      const [x0, y0, x1, y1] = tileBox(f, key);
      const d = distance(p, [(x0 + x1) / 2, (y0 + y1) / 2]) + (i ? size * 0.35 : 0);
      score.set(key, Math.min(score.get(key) ?? Infinity, d));
    }
  });
  return [...score]
    .sort((a, b) => a[1] - b[1])
    .slice(0, cap)
    .map(([key]) => key);
}
