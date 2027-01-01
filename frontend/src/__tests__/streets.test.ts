import { describe, expect, it } from "vitest";
import { distance, type Point } from "../scene/geo";
import { buildGraph, clipLine, findWay, foot, simplify, walkingCost, type Road } from "../scene/streets";

const road = (line: Point[], cost = 1, level = 0): Road => ({ line, cost, level });
const metres = (way: Point[] | null) => (way ?? []).slice(1).reduce((sum, p, i) => sum + distance((way as Point[])[i], p), 0);
const passes = (way: Point[] | null, p: Point) => !!way?.slice(1).some((b, i) => foot(way[i], b, p).d < 3);

describe("the way along the streets", () => {
  it("turns where two streets cross, also when the map marks no crossing there", () => {
    const streets = [road([[0, 0], [400, 0]]), road([[200, -200], [200, 300]])];
    const way = findWay(streets, [0, 5], [205, 300]);
    expect(passes(way, [200, 0])).toBe(true);
    expect(metres(way)).toBeCloseTo(510, -1);
    expect(way?.[0]).toEqual([0, 5]);
    expect(way?.[way.length - 1]).toEqual([205, 300]);
  });

  it("joins a side street that ends a little beside the long one", () => {
    const streets = [road([[0, 0], [400, 0]]), road([[200, 0.9], [200, 300]])];
    expect(passes(findWay(streets, [0, 0], [200, 300]), [200, 0])).toBe(true);
  });

  it("does not jump down from a bridge", () => {
    // both stops are too far from the other street to begin there
    const ends: [Point, Point] = [[-300, 0], [200, 300]];
    const streets = (level: number) => [road([[-400, 0], [400, 0]]), road([[200, -200], [200, 300]], 1, level)];
    expect(passes(findWay(streets(0), ...ends), [200, 0])).toBe(true);
    expect(findWay(streets(1), ...ends)).toBeNull();
  });

  it("goes on over the edge of a tile", () => {
    const line: Point[] = [[0, 0], [90, 3], [210, 7], [400, 0]];
    const pieces = [...clipLine(line, [-50, -50, 150, 50]), ...clipLine(line, [150, -50, 450, 50])];
    expect(pieces).toHaveLength(2);
    expect(metres(findWay(pieces.map((p) => road(p)), [0, 0], [400, 0]))).toBeCloseTo(metres(line), 0);
  });

  it("prefers a quiet street to a busy one", () => {
    const streets = [
      road([[0, 0], [150, 0], [300, 0]], walkingCost("primary") as number),
      road([[0, 0], [0, 40], [300, 40], [300, 0]], walkingCost("path") as number),
    ];
    expect(passes(findWay(streets, [0, 0], [300, 0]), [150, 40])).toBe(true);
  });

  it("gives up on a silly detour and on places without streets", () => {
    const round = [road([[0, 0], [0, 900], [300, 900], [300, 0]])];
    expect(findWay(round, [0, 0], [300, 0])).toBeNull();
    expect(findWay([], [0, 0], [300, 0])).toBeNull();
    expect(findWay([road([[5000, 0], [6000, 0]])], [0, 0], [300, 0])).toBeNull();
  });

  it("does not start in a courtyard that leads nowhere", () => {
    const streets = [road([[-5, 2], [5, 2]]), road([[0, 30], [300, 30]])];
    expect(passes(findWay(streets, [0, 0], [300, 0]), [150, 30])).toBe(true);
  });

  it("finds its way within one street", () => {
    expect(metres(findWay([road([[0, 0], [400, 0]])], [100, 10], [300, -10]))).toBeCloseTo(220, 0);
  });
});

describe("streets of the map", () => {
  it("are for walking, motorways and rails are not", () => {
    expect(walkingCost("path")).toBe(1);
    expect(walkingCost("trunk")).toBeGreaterThan(walkingCost("minor") as number);
    for (const no of ["motorway", "rail", "ferry", "minor_construction", undefined]) expect(walkingCost(no)).toBeNull();
  });

  it("are cut into pieces when they leave a tile and come back", () => {
    const pieces = clipLine([[10, 10], [150, 10], [150, 50], [10, 50]], [0, 0, 100, 100]);
    expect(pieces).toEqual([[[10, 10], [100, 10]], [[100, 50], [10, 50]]]);
  });

  it("share one crossing where several of them meet", () => {
    const g = buildGraph([road([[0, 0], [10, 0]]), road([[10.4, 0.3], [20, 0]]), road([[10, -0.5], [10, 30]])]);
    expect(g.nodes).toHaveLength(4);
  });

  it("lose the points that say nothing", () => {
    expect(simplify([[0, 0], [5, 0.2], [10, 0], [10, 10]], 1)).toEqual([[0, 0], [10, 0], [10, 10]]);
  });
});
