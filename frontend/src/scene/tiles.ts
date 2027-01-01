/** Loads map tiles: a few at a time, each one once, and keeps the last ones. */
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";

const PLANET = "https://tiles.openfreemap.org/planet";
const AT_ONCE = 4;
const KEEP = 40;

/** Throws when the list of tiles itself cannot be read. */
async function address(): Promise<string> {
  const res = await fetch(PLANET);
  if (!res.ok) throw new Error(`tiles: ${res.status}`);
  const { tiles } = (await res.json()) as { tiles: string[] };
  return tiles[0];
}

export class TileLoader {
  private url: Promise<string> | null = null;
  private kept = new Map<string, Promise<VectorTile>>();
  private running = 0;
  private waiting: { key: string; go: () => void }[] = [];

  /** An empty tile (open sea) is a tile without layers. `urgent` tiles do not stand in the queue. */
  load(key: string, urgent = false): Promise<VectorTile> {
    const known = this.kept.get(key);
    if (known) {
      if (urgent) this.hurry(key);
      this.kept.delete(key); // to the end of the list: used last
      this.kept.set(key, known);
      return known;
    }
    const tile = this.fetchTile(key, urgent);
    this.kept.set(key, tile);
    tile.catch(() => this.kept.delete(key)); // may be tried again later
    for (const old of this.kept.keys()) {
      if (this.kept.size <= KEEP) break;
      this.kept.delete(old);
    }
    return tile;
  }

  private hurry(key: string) {
    const i = this.waiting.findIndex((w) => w.key === key);
    if (i > 0) this.waiting.unshift(...this.waiting.splice(i, 1));
  }

  private async fetchTile(key: string, urgent: boolean): Promise<VectorTile> {
    while (this.running >= AT_ONCE)
      await new Promise<void>((go) => (urgent ? this.waiting.unshift({ key, go }) : this.waiting.push({ key, go })));
    this.running++;
    try {
      this.url ??= address();
      this.url.catch(() => (this.url = null));
      const [z, x, y] = key.split("/");
      const url = (await this.url).replace("{z}", z).replace("{x}", x).replace("{y}", y);
      let res = await fetch(url);
      if (res.status >= 500) res = await fetch(url);
      if (!res.ok && res.status !== 404) throw new Error(`tile ${key}: ${res.status}`);
      return new VectorTile(new PbfReader(res.ok ? new Uint8Array(await res.arrayBuffer()) : new Uint8Array()));
    } finally {
      this.running--;
      this.waiting.shift()?.go();
    }
  }
}
