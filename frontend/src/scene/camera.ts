/** Where the camera goes. Plain geometry without a map, so that it can be tested. */
import { type Frame, type Point } from "./geo";

export interface Padding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Window {
  width: number;
  height: number;
  /** Vertical field of view in degrees. */
  fov: number;
  padding: Padding;
}

export interface Shot {
  center: Point;
  zoom: number;
  pitch: number;
  bearing: number;
}

const RAD = Math.PI / 180;

/** Metres in one pixel at the middle of the picture. */
export const metresPerPixel = (f: Frame, zoom: number) => f.k / (512 * 2 ** zoom);
export const zoomFor = (f: Frame, metres: number) => Math.log2(f.k / (512 * metres));
export const turn = (from: number, to: number) => ((((to - from) % 360) + 540) % 360) - 180;

/** The free part of the window. A panel that covers nearly everything still leaves some room. */
export function freeArea({ width, height, padding: p }: Window) {
  return {
    width: Math.max(80, width - p.left - p.right),
    height: Math.max(80, height - p.top - p.bottom),
  };
}

/** Pixels from the middle of the free area (x right, y up), or null behind the camera. */
export function project(f: Frame, shot: Shot, w: Window, p: Point, z = 0): Point | null {
  const mpp = metresPerPixel(f, shot.zoom);
  const b = shot.bearing * RAD;
  const tilt = shot.pitch * RAD;
  const dx = (p[0] - shot.center[0]) / mpp;
  const dy = (p[1] - shot.center[1]) / mpp;
  const up = z / mpp;
  const right = dx * Math.cos(b) - dy * Math.sin(b);
  const ahead = dx * Math.sin(b) + dy * Math.cos(b);
  const eye = w.height / 2 / Math.tan((w.fov / 2) * RAD);
  const depth = eye + ahead * Math.sin(tilt) - up * Math.cos(tilt);
  if (depth < eye * 0.05) return null;
  return [(right * eye) / depth, ((ahead * Math.cos(tilt) + up * Math.sin(tilt)) * eye) / depth];
}

/** The closest shot with this direction that has all points, and the columns on them, in the free area.
 * `tall` is the height of the columns in pixels, `margin` the room for a label beside them. */
export function fit(
  f: Frame,
  points: Point[],
  w: Window,
  look: { pitch: number; bearing: number; minZoom: number; maxZoom: number; tall: number; margin: number },
): Shot {
  const free = freeArea(w);
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const middle: Point = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
  const shot: Shot = { center: middle, zoom: look.minZoom, pitch: look.pitch, bearing: look.bearing };
  const marginX = Math.min(look.margin, free.width / 5);
  const marginY = Math.min(20, free.height / 8);

  /** Moves the centre until the points lie in the middle of the free area. Gives back whether they fit. */
  const settle = (zoom: number): boolean => {
    shot.zoom = zoom;
    const mpp = metresPerPixel(f, zoom);
    const b = look.bearing * RAD;
    for (let pass = 0; pass < 12; pass++) {
      const box = [Infinity, Infinity, -Infinity, -Infinity];
      for (const p of points)
        for (const z of [0, look.tall * mpp]) {
          const q = project(f, shot, w, p, z);
          if (!q) return false;
          box[0] = Math.min(box[0], q[0]);
          box[1] = Math.min(box[1], q[1]);
          box[2] = Math.max(box[2], q[0]);
          box[3] = Math.max(box[3], q[1]);
        }
      // the label stands above the column: it needs 32 more pixels at the top
      const offX = (box[0] + box[2]) / 2;
      const offY = (box[1] + box[3] + 32) / 2;
      const fits = box[2] - box[0] <= free.width - 2 * marginX && box[3] + 32 - box[1] <= free.height - 2 * marginY;
      if (Math.hypot(offX, offY) < 3) return fits;
      const right = offX * mpp * 0.9;
      const ahead = (offY / Math.cos(look.pitch * RAD)) * mpp * 0.6;
      shot.center = [
        shot.center[0] + right * Math.cos(b) + ahead * Math.sin(b),
        shot.center[1] - right * Math.sin(b) + ahead * Math.cos(b),
      ];
    }
    return false;
  };

  let low = look.minZoom;
  let high = look.maxZoom;
  let best: Shot = { ...shot };
  for (let i = 0; i < 12; i++) {
    const zoom = i === 0 ? high : (low + high) / 2;
    shot.center = i === 0 ? middle : best.center;
    if (settle(zoom)) {
      best = { ...shot };
      if (i === 0) break;
      low = zoom;
    } else high = zoom;
  }
  return best;
}

/** Overview of many points: of all directions the one that comes closest to them. */
export function overview(
  f: Frame,
  points: Point[],
  w: Window,
  from: { bearing: number; phone: boolean; sparse: boolean },
): Shot {
  const spread = Math.max(1, ...points.map((p) => Math.hypot(p[0] - points[0][0], p[1] - points[0][1])));
  // From far above a flat view shows nothing but haze
  const wide = Math.min(1, Math.max(0, (spread - 6000) / 14_000));
  const pitch = (from.phone ? 56 : 63) - wide * 14 - (from.sparse ? 4 : 0);
  let best: Shot | null = null;
  let most = -Infinity;
  for (let bearing = -180; bearing < 180; bearing += 15) {
    const shot = fit(f, points, w, {
      pitch, bearing, minZoom: 7, maxZoom: from.phone ? 15 : 15.5, tall: from.phone ? 40 : 70, margin: from.phone ? 26 : 72,
    });
    const worth =
      shot.zoom -
      (Math.abs(turn(from.bearing, bearing)) / 180) * 0.25 - // do not spin round for nothing
      (Math.abs(bearing) / 180) * 0.2; // people know their city with the north at the top
    if (worth > most) {
      most = worth;
      best = shot;
    }
  }
  return best as Shot;
}

/** The best direction to look at one stop from. `next`: where the route goes on. `hidden`: for evenly
 * spaced directions, how much of the column a building in front of it would cover (0..1). */
export function bearingFor(
  at: Point,
  next: Point | null,
  hidden: number[],
  from: { bearing: number },
): number {
  const ways = hidden.length || 24;
  const towards = next && Math.hypot(next[0] - at[0], next[1] - at[1]) > 20
    ? Math.atan2(next[0] - at[0], next[1] - at[1]) / RAD
    : null;
  let best = from.bearing;
  let most = -Infinity;
  for (let i = 0; i < ways; i++) {
    const bearing = (i * 360) / ways;
    let worth = -2.5 * (hidden[i] ?? 0) - (Math.abs(turn(from.bearing, bearing)) / 180) * 0.35;
    // The next leg runs ahead and to one side: straight ahead it would hide behind its own column
    if (towards !== null) worth -= (Math.abs(Math.abs(turn(bearing, towards)) - 40) / 90) ** 2;
    if (worth > most) {
      most = worth;
      best = bearing;
    }
  }
  return best;
}

