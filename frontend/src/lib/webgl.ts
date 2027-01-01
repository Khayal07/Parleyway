import type { CitySceneProps } from "../scene/types";

// Per browser tab: a phone that was too slow for the 3D city is not tried again on every screen.
// For tests and for support, localStorage "parleyway-3d" can say "off" or "force".
const KEY = "parleyway-3d";

let answer: boolean | undefined;

function hasWebgl(): boolean {
  const force = localStorage.getItem(KEY) === "force";
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: !force });
  gl?.getExtension("WEBGL_lose_context")?.loseContext(); // browsers allow only a few at a time
  return !!gl;
}

/** Whether the 3D city is worth loading at all. */
export function canDraw3d(): boolean {
  if (localStorage.getItem(KEY) === "off" || sessionStorage.getItem(KEY) === "off") return false;
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } };
  if (connection?.saveData) return false;
  return (answer ??= hasWebgl());
}

export function remember3dFailed(why: Parameters<CitySceneProps["onFail"]>[0]) {
  // Tiles that did not load say nothing about this device
  if (why !== "tiles") sessionStorage.setItem(KEY, "off");
}
