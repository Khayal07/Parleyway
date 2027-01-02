import { beforeEach, expect, test, vi } from "vitest";
import { frameAt, type Point } from "../scene/geo";
import type { FromWorker, ToWorker } from "../scene/messages";

// Every tile has the same streets: a grid of 16 by 16 that goes on in the next tile
const line = (points: [number, number][]) => ({
  extent: 4096,
  type: 2,
  properties: { class: "minor" },
  loadGeometry: () => [points.map(([x, y]) => ({ x, y }))],
});
const streets = Array.from({ length: 17 }, (_, n) => n * 256).flatMap((at) => [
  line([[0, at], [4096, at]]),
  line([[at, 0], [at, 4096]]),
]);
vi.mock("../scene/tiles", () => ({
  TileLoader: class {
    load = async () => ({ layers: { transportation: { extent: 4096, length: streets.length, feature: (i: number) => streets[i] } } });
  },
}));

const answers: FromWorker[] = [];
const tell = (data: ToWorker) => self.onmessage!({ data } as MessageEvent);
beforeEach(async () => {
  answers.length = 0;
  vi.resetModules();
  vi.stubGlobal("postMessage", (m: FromWorker) => answers.push(m));
  await import("../scene/worker");
});

async function ways(city: [number, number], legs: [Point, Point][]) {
  tell({ type: "start", frame: frameAt(city), mostTrees: 0, roofs: [] });
  legs.forEach(([from, to], n) => tell({ type: "way", id: String(n), from, to }));
  await vi.waitFor(() => expect(answers).toHaveLength(legs.length));
  return answers.map((a) => (a.type === "way" ? !!a.points : null));
}

test("many walks asked for at once all find their streets", async () => {
  // Walks in ten parts of a wide town: together more tiles than the worker keeps
  const legs = Array.from({ length: 10 }, (_, n): [Point, Point] => [[n * 5000, 0], [n * 5000 + 1500, 1500]]);
  expect(await ways([41.9, 12.5], legs)).not.toContain(false);
});

test("a long walk in the far north finds its streets too, where the tiles are small", async () => {
  expect(await ways([69.65, 18.96], [[[0, 0], [2000, 2000]]])).toEqual([true]);
});

