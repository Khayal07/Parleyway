const EDGE = 40; // air around the route
// A smaller strip of map is not worth squeezing the route into
const MIN_WIDTH = 200;
const MIN_HEIGHT = 160;

/** What lies over the map, in pixels from its edges. */
interface Covered {
  right: number; // the open itinerary drawer
  bottom: number; // the timeline
  top: number; // the day buttons
  panels: { width: number; height: number }; // budget panels in the top left corner
}

/** Padding that keeps the route out from under the panels. A panel that would leave no usable map
 * next to it, such as the drawer on a phone, is ignored. */
export function mapPadding(map: { x: number; y: number }, covered: Covered) {
  const { panels } = covered;
  const right = map.x - covered.right >= MIN_WIDTH ? covered.right : 0;
  const bottom = map.y - covered.bottom >= MIN_HEIGHT ? covered.bottom : 0;
  // The corner panels are avoided sideways if there is room, otherwise from below
  const left = map.x - right - panels.width >= MIN_WIDTH ? panels.width : 0;
  const below = left ? covered.top : Math.max(covered.top, panels.height);
  const top = [below, covered.top].find((height) => map.y - bottom - height >= MIN_HEIGHT) ?? 0;

  return {
    paddingTopLeft: [left + EDGE, top + EDGE] as [number, number],
    paddingBottomRight: [right + EDGE, bottom + EDGE] as [number, number],
  };
}

export type MapPadding = ReturnType<typeof mapPadding>;

/** How far the middle of the free part of the map is from the middle of the whole map. */
export function freeCentre({ paddingTopLeft, paddingBottomRight }: MapPadding): [number, number] {
  return [(paddingTopLeft[0] - paddingBottomRight[0]) / 2, (paddingTopLeft[1] - paddingBottomRight[1]) / 2];
}
