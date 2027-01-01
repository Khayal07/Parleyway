/** What the map and its worker say to each other. Places are metres in the frame of the scene. */
import type { Box, Frame, Point } from "./geo";
import type { Mesh, Roof, TileMeshes } from "./mesh";

export type ToWorker =
  | { type: "start"; frame: Frame; mostTrees: number; roofs: Roof[] }
  /** The tiles to build now, the nearest first. Older wishes are forgotten. */
  | { type: "tiles"; near: string[]; far: string[] }
  | { type: "way"; id: string; from: Point; to: Point }
  /** What hides a column of this height, seen from `ways` directions under `pitch` degrees? */
  | { type: "look"; id: number; at: Point; height: number; pitch: number; ways: number };

export type FromWorker =
  | ({ type: "near"; key: string; box: Box } & TileMeshes)
  | { type: "far"; key: string; box: Box; water: Mesh }
  | { type: "way"; id: string; points: Point[] | null }
  | { type: "look"; id: number; hidden: number[] }
  /** Nothing can be loaded at all. */
  | { type: "failed" }
  /** Every tile that was asked for has come or will never come. */
  | { type: "idle" };

/** Steps per metre in the mesh of a far tile. Such a tile is up to 40 km wide. */
export const FAR_UNIT = 1;
