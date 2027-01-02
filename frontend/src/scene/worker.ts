/** Works beside the page, so that loading a city does not make it stutter. */
import { NEAR_ZOOM, tileBox, tileSize, tilesIn, type Box, type Frame, type Point } from "./geo";
import { groundOf, tileMeshes, tileRoads, waterMesh, type Roof, type Tall } from "./mesh";
import { FAR_UNIT, type FromWorker, type ToWorker } from "./messages";
import { hiddenFrom } from "./outlook";
import { findWay, type Road } from "./streets";
import { TileLoader } from "./tiles";

const loader = new TileLoader();
let frame: Frame;
let mostTrees = 0;
let roofs: Roof[] = [];
/** Tiles that the page has, or is about to get. */
let wanted = new Set<string>();
const sent = new Set<string>();
const tall = new Map<string, Tall[]>();
const roads = new Map<string, Road[]>();
let good = 0;
let bad = 0;

const say = (message: FromWorker, give: Transferable[] = []) =>
  (self as unknown as { postMessage(m: FromWorker, t: Transferable[]): void }).postMessage(message, give);

/** One piece of work after the other, and ways before houses: between two pieces the worker listens. */
const jobs: { urgent: boolean; run: () => void }[] = [];
let busy = false;
function queue(urgent: boolean): Promise<void> {
  return new Promise((run) => {
    jobs.push({ urgent, run });
    if (!busy) {
      busy = true;
      setTimeout(work);
    }
  });
}
function work() {
  const i = Math.max(0, jobs.findIndex((j) => j.urgent));
  jobs.splice(i, 1)[0]?.run();
  busy = jobs.length > 0;
  if (busy) setTimeout(work);
}

async function near(key: string, urgent = false) {
  const tile = await loader.load(key, urgent);
  await queue(urgent);
  if (!wanted.has(key) || sent.has(key)) return; // the camera has gone somewhere else meanwhile
  sent.add(key);
  const box = tileBox(frame, key);
  const made = tileMeshes(tile, box, { mostTrees, roofs });
  tall.set(key, made.tall);
  say({ type: "near", key, box, ...made }, [made.houses, made.trees, made.water].flatMap((m) => [m.v.buffer, m.i.buffer]));
}

async function far(key: string) {
  const tile = await loader.load(key);
  if (!wanted.has(key) || sent.has(key)) return;
  sent.add(key);
  const box = tileBox(frame, key);
  const water = waterMesh(tile, groundOf(tile, box), FAR_UNIT);
  say({ type: "far", key, box, water }, [water.v.buffer, water.i.buffer]);
}

async function load(nearKeys: string[], farKeys: string[]) {
  const asked = (wanted = new Set([...nearKeys, ...farKeys]));
  // The page drops what is not wanted any more, and may ask for it again
  for (const key of sent) if (!asked.has(key)) {
    sent.delete(key);
    tall.delete(key);
  }
  const all = (keys: string[], make: (key: string) => Promise<void>) =>
    Promise.all(
      keys.filter((key) => !sent.has(key)).map((key) =>
        make(key).then(
          () => void good++,
          () => void bad++,
        ),
      ),
    );
  await all(nearKeys, near);
  if (asked !== wanted) return;
  if (!good && bad) return say({ type: "failed" });
  await all(farKeys, far);
  if (asked === wanted) say({ type: "idle" });
}

/** Enough for the longest walk. The tiles get smaller towards the poles, so there it takes more of them. */
const mostRoadTiles = () => Math.max(12, (3000 / tileSize(frame, NEAR_ZOOM) + 1) ** 2);

async function way(id: string, from: Point, to: Point) {
  let points: Point[] | null = null;
  try {
    const room = 300;
    const area: Box = [
      Math.min(from[0], to[0]) - room, Math.min(from[1], to[1]) - room,
      Math.max(from[0], to[0]) + room, Math.max(from[1], to[1]) + room,
    ];
    const keys = tilesIn(frame, NEAR_ZOOM, area);
    if (keys.length <= mostRoadTiles()) {
      const mine = await Promise.all(
        keys.map(async (key) => {
          const tile = await loader.load(key, true);
          const known = roads.get(key) ?? tileRoads(tile, tileBox(frame, key));
          roads.set(key, known);
          return known;
        }),
      );
      await queue(true);
      points = findWay(mine.flat(), from, to);
      for (const old of roads.keys()) {
        if (roads.size <= 24) break;
        roads.delete(old);
      }
    }
  } catch {
    // a tile is missing: the line stays straight
  }
  say({ type: "way", id, points });
}

self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  switch (data.type) {
    case "start":
      ({ frame, mostTrees, roofs } = data);
      break;
    case "tiles":
      void load(data.near, data.far);
      break;
    case "way":
      void way(data.id, data.from, data.to);
      break;
    case "look": {
      const { id, at, height, pitch, ways } = data;
      // The tile under the stop may still be on its way
      const key = tilesIn(frame, NEAR_ZOOM, [at[0], at[1], at[0], at[1]])[0];
      void (key ? near(key, true).catch(() => undefined) : Promise.resolve()).then(() =>
        say({ type: "look", id, hidden: hiddenFrom(at, height, pitch, ways, [...tall.values()].flat()) }),
      );
      break;
    }
  }
};
