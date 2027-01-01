import type { Point } from "./geo";
import type { Tall } from "./mesh";

/** For evenly spaced camera directions: which part of a column a building in front of it covers (0..1).
 * Roofs close to a stop sink in the picture, so only what stands further away counts. */
export function hiddenFrom(at: Point, height: number, pitch: number, ways: number, tall: Tall[]): number[] {
  const slope = Math.tan(((90 - pitch) * Math.PI) / 180);
  const hidden = new Array<number>(ways).fill(0);
  for (const [x, y, r, h] of tall) {
    const d = Math.hypot(x - at[0], y - at[1]);
    if (d < 40 || d > 700) continue;
    const covers = Math.min(1, (h - (d - r) * slope) / height);
    if (covers <= 0) continue;
    // The camera stands on the other side of the building than where it looks to
    const looks = (Math.atan2(at[0] - x, at[1] - y) * 180) / Math.PI;
    const width = (Math.asin(Math.min(1, (r + 6) / d)) * 180) / Math.PI;
    for (let i = 0; i < ways; i++) {
      const off = Math.abs(((((i * 360) / ways - looks) % 360) + 540) % 360 - 180);
      if (off < width) hidden[i] = Math.max(hidden[i], covers);
    }
  }
  return hidden;
}
