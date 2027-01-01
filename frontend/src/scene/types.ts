/** What the screens tell the map behind them. The 3D city (CityScene) and the flat map (FlatMap)
 * take the same props, so a screen does not know which of the two it is drawn on. */

export type LatLon = [number, number];

/** A column on the map: a stop, a hotel or the airport. */
export interface ScenePlace {
  id: string;
  at: LatLon;
  name: string; // for a screen reader, always
  kind: "stop" | "hotel" | "airport";
  /** chosen: high, with a red label. refused: striped above `limit`, with a dark label.
   * faint: another day, no label. gone: sinks into the ground. */
  state: "normal" | "chosen" | "refused" | "faint" | "gone";
  /** 0..1, how high the column is among the others (the price, while they argue). */
  height: number;
  /** 0..1, refused only: the part of the column that would have been allowed. */
  limit?: number;
  /** The first part is set in bold. Without it the column has no label. */
  label?: [strong: string, rest?: string];
}

/** A piece of the route between two places. */
export interface SceneLeg {
  id: string;
  from: LatLon;
  to: LatLon;
  /** walk: along the streets where the map knows them. ride: a straight dashed line. */
  kind: "walk" | "ride";
  state: "normal" | "refused" | "faint" | "gone";
}

export type SceneView =
  /** One place from close by. */
  | { kind: "place"; at: LatLon }
  /** All of these points in the free part of the screen. */
  | { kind: "all"; points: LatLon[] }
  /** The city before anybody has suggested a place. */
  | { kind: "city"; at: LatLon }
  | { kind: "camera"; center: LatLon; zoom: number; pitch: number; bearing: number };

/** Height of the sun over the horizon and its direction from north, both in degrees. */
export interface Sun {
  alt: number;
  az: number;
}

export interface SceneProps {
  /** Another city starts the map again. */
  city: LatLon;
  places: ScenePlace[];
  legs: SceneLeg[];
  /** The traveller: how far along a leg (0..1). */
  walker: { leg: string; k: number; label: string } | null;
  view: SceneView;
  sun: Sun;
  /** What the panels cover, in pixels from the edges of the window. */
  padding: { top: number; right: number; bottom: number; left: number };
  /** Boxes that no label may cover (the headline, the panels). Called at most twice a second. */
  avoid: () => DOMRect[];
  /** false: everything jumps, nothing glides (the user asked for less motion, or is dragging the clock). */
  motion: boolean;
  onPick?: (id: string) => void;
}

export interface CitySceneProps extends SceneProps {
  /** The first complete picture is on screen. */
  onReady: () => void;
  /** No WebGL 2, no tiles, a lost context, or too slow even with every saving: show the flat map. */
  onFail: (why: "webgl" | "tiles" | "slow") => void;
}
