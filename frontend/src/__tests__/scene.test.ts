import type { VectorTile } from "@mapbox/vector-tile";
import { describe, expect, it, vi } from "vitest";
import { bearingFor, fit, freeArea, overview, project, turn, type Window } from "../scene/camera";
import { Pace } from "../scene/device";
import { frameAt, nearestTiles, tileBox, tileSize, toLatLon, toLocal, turnsTo, type Box, type Point } from "../scene/geo";
import { placeLabels, type LabelWish, type Post, type Rect } from "../scene/labels";
import { LabelView, type Label } from "../scene/labels-view";
import { apply, invert, multiply } from "../scene/matrix";
import { tileMeshes, tileRoads, type Mesh } from "../scene/mesh";
import { hiddenFrom } from "../scene/outlook";
import { along, makeThread } from "../scene/thread";
import type { LatLon } from "../scene/types";

/* ---------- a map tile made by hand ---------- */

const BOX: Box = [0, 0, 2048, 2048]; // two steps in the tile are one metre
type Ring = [number, number][];
interface Thing {
  type: 1 | 2 | 3;
  properties?: Record<string, string | number | boolean>;
  rings: Ring[];
}
const tile = (layers: Record<string, Thing[]>) =>
  ({
    layers: Object.fromEntries(
      Object.entries(layers).map(([name, list]) => [
        name,
        {
          extent: 4096,
          length: list.length,
          feature: (i: number) => ({
            type: list[i].type,
            properties: list[i].properties ?? {},
            loadGeometry: () => list[i].rings.map((r) => r.map(([x, y]) => ({ x, y }))),
          }),
        },
      ]),
    ),
  }) as unknown as VectorTile;

const square = (x: number, y: number, size: number): Ring => [
  [x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y],
];
const house = (x: number, y: number, size: number, height = 5): Thing => ({
  type: 3,
  properties: { render_height: height },
  rings: [square(x, y, size)],
});
const build = (layers: Record<string, Thing[]>, mostTrees = 1000) => tileMeshes(tile(layers), BOX, { mostTrees });
const heights = (m: Mesh) => Array.from({ length: m.v.length / 6 }, (_, i) => m.v[i * 6 + 2] / 10);

describe("the model of a tile", () => {
  it("makes walls and a roof, in the right place and as high as the map says", () => {
    const { houses, buildings } = build({ building: [house(1000, 1000, 60, 22)] });
    expect(buildings).toBe(1);
    expect(houses.i).toHaveLength((4 * 2 + 2) * 3);
    expect(Math.max(...heights(houses))).toBe(22);
    // from the middle of the tile, y to the north, in tenths of a metre
    expect([houses.v[0], houses.v[1]]).toEqual([(500 - 1024) * 10, (1548 - 1024) * 10]);
    expect(Math.max(...houses.i)).toBeLessThan(houses.v.length / 6);
  });

  it("guesses unknown heights: low in a village, higher in a dense town", () => {
    const village = build({ building: [house(1000, 1000, 40)] });
    const many = Array.from({ length: 900 }, (_, i) => house(20 + (i % 30) * 130, 20 + Math.floor(i / 30) * 130, 80));
    const town = build({ building: many });
    const mean = (m: Mesh) => {
      const top = heights(m).filter((h) => h > 0);
      return top.reduce((a, b) => a + b, 0) / top.length;
    };
    expect(mean(village.houses)).toBeLessThan(8);
    expect(mean(town.houses)).toBeGreaterThan(mean(village.houses) + 1);
    expect(town.covered).toBeGreaterThan(village.covered);
  });

  it("leaves a house on the edge to the tile that has its first corner", () => {
    expect(build({ building: [house(-20, 100, 60)] }).buildings).toBe(0);
    expect(build({ building: [house(4060, 100, 60)] }).buildings).toBe(1);
  });

  it("puts a dome on a mosque, and remembers what is tall", () => {
    const poi: Thing = { type: 1, properties: { class: "place_of_worship", subclass: "muslim" }, rings: [[[1030, 1030]]] };
    const plain = build({ building: [house(1000, 1000, 60)] });
    const mosque = build({ building: [house(1000, 1000, 60)], poi: [poi] });
    expect(mosque.houses.i.length).toBeGreaterThan(plain.houses.i.length);
    expect(build({ building: [house(1000, 1000, 60, 80)] }).tall).toHaveLength(1);
    expect(plain.tall).toHaveLength(0);
  });

  it("limits the trees of a big forest", () => {
    const wood: Thing = { type: 3, properties: { class: "wood" }, rings: [square(0, 0, 4096)] };
    const trees = build({ landcover: [wood] }, 500).trees.v.length / 6 / 7;
    expect(trees).toBeGreaterThan(300);
    expect(trees).toBeLessThan(700);
  });

  it("gives an empty town gardens that stay off the streets", () => {
    const home: Thing = { type: 3, properties: { class: "residential" }, rings: [square(0, 0, 4096)] };
    const street: Thing = { type: 2, properties: { class: "minor" }, rings: [[[0, 2048], [4096, 2048]]] };
    const { trees } = build({ landuse: [home], transportation: [street] });
    expect(trees.v.length).toBeGreaterThan(0);
    for (let i = 0; i < trees.v.length; i += 6) expect(Math.abs(trees.v[i + 5])).toBeGreaterThan(45);
  });

  it("makes water, but not from tunnels, and nothing from an empty tile", () => {
    const lake = (brunnel?: string): Thing => ({ type: 3, properties: brunnel ? { brunnel } : {}, rings: [square(0, 0, 400)] });
    expect(build({ water: [lake()] }).water.i).toHaveLength(6);
    expect(build({ water: [lake("tunnel")] }).water.i).toHaveLength(0);
    expect(build({}).houses.i).toHaveLength(0);
  });

  it("knows its streets, in metres", () => {
    const line: Ring = [[0, 4000], [200, 4000]];
    const roads = tileRoads(
      tile({
        transportation: [
          { type: 2, properties: { class: "path", brunnel: "bridge" }, rings: [line] },
          { type: 2, properties: { class: "motorway" }, rings: [line] },
        ],
      }),
      BOX,
    );
    expect(roads).toEqual([{ line: [[0, 48], [100, 48]], cost: 1, level: 1 }]);
  });
});

describe("places on the globe", () => {
  const cities: LatLon[] = [[41.01, 28.97], [-33.87, 151.21], [-16.8, 179.999], [64.1, -21.9]];

  it("keep their distance in metres, also in the south and at 180 degrees", () => {
    for (const city of cities) {
      const f = frameAt(city);
      const north = toLocal(f, [city[0] + 0.01, city[1]]);
      expect(north[1]).toBeGreaterThan(1090);
      expect(north[1]).toBeLessThan(1140);
      const lon = city[1] + 0.01;
      const east: LatLon = [city[0], lon > 180 ? lon - 360 : lon];
      expect(toLocal(f, east)[0]).toBeCloseTo(1113.2 * Math.cos((city[0] * Math.PI) / 180), -1);
      const back = toLatLon(f, toLocal(f, east));
      expect(back[0]).toBeCloseTo(east[0], 6);
      expect(back[1]).toBeCloseTo(east[1], 6);
    }
  });

  it("find the tiles around them, the nearest first, on both sides of 180 degrees", () => {
    for (const city of cities) {
      const f = frameAt(city);
      const keys = nearestTiles(f, 14, [[0, 0]], 9);
      expect(new Set(keys).size).toBe(9);
      const [x0, y0, x1, y1] = tileBox(f, keys[0]);
      expect(x0 <= 0 && x1 >= 0 && y0 <= 0 && y1 >= 0).toBe(true);
      for (const key of keys) expect(Math.abs(tileBox(f, key)[0])).toBeLessThan(tileSize(f, 14) * 3);
    }
  });

  it("know when the map has gone once round the globe", () => {
    expect(turnsTo(frameAt([0, 179.99]), -179.99)).toBe(-1);
    expect(Math.abs(turnsTo(frameAt([0, 29]), 29.3))).toBe(0);
  });
});

describe("the camera", () => {
  const f = frameAt([41, 29]);
  const desk: Window = { width: 1440, height: 900, fov: 44, padding: { top: 270, right: 432, bottom: 150, left: 0 } };
  const phone: Window = { width: 375, height: 812, fov: 48, padding: { top: 232, right: 0, bottom: 400, left: 0 } };
  const stops: Point[] = [[0, 0], [900, 300], [-400, 1200], [300, -800], [2500, 500]];

  it("shows every stop in the free part of the window", () => {
    for (const w of [desk, phone]) {
      const shot = overview(f, stops, w, { bearing: 20, phone: w === phone, sparse: false });
      const free = freeArea(w);
      for (const p of stops) {
        const q = project(f, shot, w, p) as Point;
        expect(Math.abs(q[0])).toBeLessThanOrEqual(free.width / 2);
        expect(Math.abs(q[1])).toBeLessThanOrEqual(free.height / 2);
      }
      expect(shot.zoom).toBeGreaterThan(11);
    }
  });

  it("goes back for stops that lie far apart and is not confused by one place", () => {
    const look = { pitch: 60, bearing: 0, minZoom: 7, maxZoom: 15.5, tall: 70, margin: 60 };
    const far = fit(f, [[0, 0], [20_000, 0]], desk, look);
    expect(far.zoom).toBeLessThan(13);
    expect(project(f, far, desk, [20_000, 0])).not.toBeNull();
    expect(fit(f, [[50, 50], [50, 50]], desk, look).zoom).toBe(15.5);
  });

  it("looks along the next leg and not through a tower", () => {
    const at: Point = [0, 0];
    const east: Point = [1000, 0];
    const free = bearingFor(at, east, [], { bearing: 90 });
    expect(Math.abs(turn(free, 90))).toBeLessThanOrEqual(75);
    // the camera stands behind the stop, and so does this tower
    const a = (free * Math.PI) / 180;
    const hidden = hiddenFrom(at, 90, 70, 24, [[-80 * Math.sin(a), -80 * Math.cos(a), 15, 120]]);
    expect(hidden[free / 15]).toBeGreaterThan(0.5);
    expect(bearingFor(at, east, hidden, { bearing: 90 })).not.toBe(free);
  });
});

describe("labels", () => {
  const wish = (id: string, x: number, y: number, rank = 2): LabelWish => ({ id, x, y, foot: y + 50, width: 60, height: 24, rank });
  const post = (w: LabelWish): Post => ({ id: w.id, important: w.rank === 0, left: w.x - 10, right: w.x + 10, top: w.y, bottom: w.foot });
  const clash = (a: Rect, b: Rect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const crowd = Array.from({ length: 30 }, (_, i) => wish(`s${i}`, 60 + (i % 6) * 47, 200 + Math.floor(i / 6) * 31, i === 17 ? 0 : 2 + (i % 7) / 10));

  it("never lie on each other or on the column of another place", () => {
    const placed = placeLabels(crowd, crowd.map(post), [], 375, 812);
    expect(placed.has("s17")).toBe(true); // the chosen one
    expect(placed.size).toBeGreaterThan(1);
    expect(placed.size).toBeLessThan(30);
    for (const [id, r] of placed) {
      for (const [other, o] of placed) expect(id !== other && clash(r, o)).toBe(false);
      if (id !== "s17") for (const w of crowd) expect(w.id !== id && clash(r, post(w))).toBe(false);
    }
  });

  it("of free places give way to those with a price", () => {
    const paid = wish("paid", 200, 300, 2.2);
    const free = wish("free", 206, 305, 3);
    expect([...placeLabels([free, paid], [], [], 230, 812).keys()][0]).toBe("paid");
  });

  it("stay off the panels and inside the window", () => {
    const panel = { left: 0, top: 100, right: 375, bottom: 180 };
    const placed = placeLabels([wish("under", 200, 170), wish("edge", 3, 400), wish("out", -20, 400)], [], [panel], 375, 812);
    for (const r of placed.values()) {
      expect(r.left).toBeGreaterThanOrEqual(8);
      expect(clash(r, panel)).toBe(false);
    }
    expect(placed.has("edge")).toBe(true);
    expect(placed.has("out")).toBe(false);
  });

  it("make room when a panel slides over them, and come back", () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const root = document.body.appendChild(document.createElement("div"));
    let panels: DOMRect[] = [];
    const avoid = vi.fn(() => panels);
    const view = new LabelView(root, () => undefined, avoid);
    const label: Label = { id: "a", look: "normal", name: "Pantheon", strong: "5", rest: "EUR", x: 200, y: 300, foot: 350, rank: 2 };
    const hidden = () => (root.querySelector("button") as HTMLButtonElement).hidden;
    const draw = () => view.update([label], [], 375, 812);

    now = 1000;
    draw();
    expect(hidden()).toBe(false);
    expect(root.querySelector("button")?.getAttribute("aria-label")).toBe("Pantheon");

    panels = [new DOMRect(0, 200, 375, 612)];
    now += 100;
    expect(view.look()).toBe(false); // not more than twice a second
    now += 500;
    expect(view.look()).toBe(true); // the map draws again
    draw();
    expect(hidden()).toBe(true);
    expect(avoid).toHaveBeenCalledTimes(2);

    now += 500;
    expect(view.look()).toBe(false); // nothing has moved
    panels = [];
    view.forget();
    draw();
    expect(hidden()).toBe(false);
    root.remove();
  });
});

describe("the thread", () => {
  it("keeps its ends and nearly its length", () => {
    const t = makeThread([[0, 0], [200, 0], [200, 200]]);
    expect(t.points[0]).toEqual([0, 0]);
    expect(t.points[t.points.length - 1]).toEqual([200, 200]);
    expect(t.length).toBeGreaterThan(385);
    expect(t.length).toBeLessThan(400);
    expect(along(t, 0)).toEqual([0, 0]);
    expect(along(t, 1)).toEqual([200, 200]);
    expect(t.indices).toHaveLength((t.points.length - 1) * 6);
  });

  it("survives a leg between two stops in the same place", () => {
    const t = makeThread([[5, 5], [5, 5]]);
    expect(t.length).toBeGreaterThan(0);
    expect([...t.vertices].every(Number.isFinite)).toBe(true);
  });
});

describe("numbers", () => {
  it("a matrix and its inverse give one", () => {
    const m = [2, 0, 1, 0, 0, 3, 0, 1, 4, 0, 1, 0, 5, 6, 7, 1];
    const one = multiply(m, invert(m));
    [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1].forEach((v, i) => expect(one[i]).toBeCloseTo(v, 10));
    expect(apply(m, 1, 0, 0)).toEqual([7, 6, 8, 1]);
  });

  it("the pace is the median while the camera moves, and a pause is not slow", () => {
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const run = (pictures: number, ms: (i: number) => number, moving = true) => {
      const pace = new Pace();
      const seen: number[] = [];
      for (let i = 0; i < pictures; i++) {
        now += ms(i);
        const median = pace.picture(moving);
        if (median !== null) seen.push(median);
      }
      return seen;
    };
    expect(run(90, () => 16)).toEqual([16, 16]);
    // now and then the tab is hidden for five seconds
    expect(new Set(run(100, (i) => (i % 10 === 9 ? 5000 : 40)))).toEqual(new Set([40]));
    expect(run(100, () => 900, false)).toEqual([]);
    // a device that needs most of a second for one picture is found out within one flight
    expect(run(6, () => 700)).toEqual([700]);
  });
});
