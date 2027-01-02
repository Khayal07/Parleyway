/** Which labels are shown and where. Plain rectangles, so that it can be tested. */

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface LabelWish {
  id: string;
  /** Top and foot of the column in pixels. */
  x: number;
  y: number;
  foot: number;
  width: number;
  height: number;
  /** The lowest number wins. 0 is a chosen or refused place. */
  rank: number;
}

const GAP = 4;

const hits = (a: Rect, b: Rect, gap: number) =>
  a.left < b.right + gap && a.right > b.left - gap && a.top < b.bottom + gap && a.bottom > b.top - gap;

/** A column in the picture, with or without a label. */
export interface Post extends Rect {
  id: string;
  /** Chosen or refused: no label at all may cover it. */
  important: boolean;
}

/** Gives every label a place where it covers no panel, no other label and no other column, or leaves
 * it out. The important ones choose first; only they may lie on an ordinary column, if nothing else helps. */
export function placeLabels(
  wishes: LabelWish[],
  posts: Post[],
  avoid: Rect[],
  width: number,
  height: number,
): Map<string, Rect> {
  const placed = new Map<string, Rect>();
  const taken: Rect[] = [];
  const order = [...wishes].sort((a, b) => a.rank - b.rank || b.foot - a.foot || (a.id < b.id ? -1 : 1));

  for (const w of order) {
    if (w.x < 0 || w.x > width || w.y > height || w.foot < 0) continue; // the column is not in the picture
    const above = w.y - 10 - w.height;
    const middle = Math.max(8, Math.min(width - w.width - 8, w.x - w.width / 2));
    const beside = w.y - 2;
    // Never further away: a price that floats in the air belongs to nobody
    const choices: [left: number, top: number][] = [
      [middle, above],
      [w.x + 14, beside],
      [w.x - 14 - w.width, beside],
    ];
    const free = choices
      .map(([left, top]): Rect => ({ left, top, right: left + w.width, bottom: top + w.height }))
      .filter((r) => r.left >= 8 && r.right <= width - 8 && r.top >= 8 && r.bottom <= height - 8)
      .filter((r) => !avoid.some((a) => hits(r, a, 6)) && !taken.some((t) => hits(r, t, GAP)));
    const covers = (r: Rect, p: Post) => p.id !== w.id && hits(r, p, 2);
    const place =
      free.find((r) => !posts.some((p) => covers(r, p))) ??
      (w.rank === 0 ? free.find((r) => !posts.some((p) => p.important && covers(r, p))) : undefined);
    if (!place) continue;
    placed.set(w.id, place);
    taken.push(place);
  }
  return placed;
}
