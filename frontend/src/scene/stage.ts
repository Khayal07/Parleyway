/** Runs the 3D city: turns what the screens wish for (SceneProps) into tiles, camera flights, columns
 * and threads, and lets them move there. One stage belongs to one city. */
import type { Map as MapLibre, PaddingOptions } from "maplibre-gl";
import maplibre from "maplibre-gl/dist/maplibre-gl-csp.js";
import mapWorkerUrl from "maplibre-gl/dist/maplibre-gl-csp-worker.js?url";
import {
  bearingFor, metresPerPixel, overview, turn, zoomFor, type Shot, type Window as View,
} from "./camera";
import { City, type Column } from "./city";
import { Pace, forced, isPhone } from "./device";
import {
  FAR_ZOOM, NEAR_ZOOM, SPARSE, distance, frameAt, nearestTiles, tileSize, toLatLon, toLocal, type Frame, type Point,
} from "./geo";
import type { Post } from "./labels";
import { LabelView, type Label } from "./labels-view";
import { colours, isDark, css, sunGap } from "./light";
import type { Roof } from "./mesh";
import type { FromWorker, ToWorker } from "./messages";
import { ABOVE_WATER, cityStyle, paintGround, setStreetWidth } from "./style";
import { along, makeThread, type Thread } from "./thread";
import { Tweens, even, spring } from "./tween";
import type { CitySceneProps, SceneLeg, ScenePlace, Sun } from "./types";

interface ColumnState extends Column {
  place: ScenePlace;
}

interface LegState {
  leg: SceneLeg;
  from: Point;
  to: Point;
  /** undefined: nobody knows yet. null: there is no way along the streets. */
  way: Point[] | null | undefined;
  thread: Thread | null;
  /** The thread is only a straight line, because the way is not known. */
  straight: boolean;
  timer: number;
}

const WAYS = 24; // directions from which a stop can be looked at
const PHONE = { fov: 48, tiles: 10, trees: 1600, shadow: 0.5, column: 0.7 };
const DESKTOP = { fov: 44, tiles: 20, trees: 4000, shadow: 0.75, column: 1 };
const FAR_TILES = 4;
const NO_TILES_AFTER = 15_000;
const ISTANBUL: [number, number] = [41.0095, 28.9745];

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const rides = (leg: SceneLeg) => leg.kind === "ride";

export class Stage {
  private props: CitySceneProps;
  private frame: Frame;
  private phone = isPhone();
  private size = this.phone ? PHONE : DESKTOP;
  private city: City;
  private map: MapLibre;
  private worker: Worker;
  private labels: LabelView;
  private tweens: Tweens;
  private sun: Sun;
  private sunMove = { k: 1 };

  private columns = new Map<string, ColumnState>();
  private legs = new Map<string, LegState>();
  private ways = new Map<string, Point[] | null>();
  private walker: { leg: string; k: number; label: string } | null = null;

  private shot: Shot;
  /** The user has moved the camera: it is theirs until the view changes. */
  private owned = false;
  private aims = 0;
  private lookCount = 0;
  private looks = new Map<number, (hidden: number[]) => void>();
  private tiles: string[] = [];
  private arrived = new Map<string, number>(); // tile and how much of it is built up
  private firstTile: Promise<void>;
  private tileCame = () => {};
  private sparse = false;

  private started = false;
  private styled = false;
  private aimed = false;
  private ready = false;
  private gone = false;
  private savings = 0;
  private pace = new Pace();
  private patience = 0;
  private watch: number;

  constructor(
    private root: HTMLElement,
    container: HTMLElement,
    labels: HTMLElement,
    private credit: HTMLElement,
    props: CitySceneProps,
  ) {
    this.props = props;
    this.sun = { ...props.sun };
    this.frame = frameAt(props.city);
    this.firstTile = new Promise((done) => (this.tileCame = done));
    this.shot = { center: [0, 0], zoom: 14, pitch: this.phone ? 58 : 64, bearing: 20 };

    this.city = new City(() => this.map, this.frame, { shadowScale: this.size.shadow, fov: this.size.fov });
    this.city.rising = props.motion;
    this.tweens = new Tweens(() => this.changed());
    this.labels = new LabelView(labels, (id) => this.pick(id), () => [
      ...this.props.avoid(),
      this.credit.getBoundingClientRect(),
    ]);

    maplibre.setWorkerUrl(mapWorkerUrl);
    const [lat, lon] = props.city;
    this.map = new maplibre.Map({
      container,
      style: cityStyle(),
      center: [lon, lat],
      zoom: this.shot.zoom,
      pitch: this.shot.pitch,
      bearing: this.shot.bearing,
      minZoom: 6,
      maxZoom: 17.6,
      maxPitch: 78,
      attributionControl: false,
      fadeDuration: 0,
      keyboard: false,
      pixelRatio: Math.min(window.devicePixelRatio, 1.5),
      canvasContextAttributes: { antialias: true, powerPreference: "high-performance" },
    });
    this.map.setVerticalFieldOfView(this.size.fov);
    // After the map: where there is no WebGL its constructor throws, and nobody would stop the worker
    this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = ({ data }: MessageEvent<FromWorker>) => this.hear(data);
    this.worker.onerror = () => this.fail("tiles");

    const canvas = this.map.getCanvas();
    canvas.tabIndex = -1;
    canvas.removeAttribute("aria-label");
    canvas.removeAttribute("role");

    this.city.onFrame = () => this.drawn();
    this.listen(canvas);
    this.waitForTiles();
    // While nothing moves nothing is drawn, but a panel may slide over a label
    this.watch = window.setInterval(() => {
      if (this.ready && !document.hidden && this.labels.look()) this.map.triggerRepaint();
    }, 500);
    void this.start();
  }

  private waitForTiles() {
    this.patience = window.setTimeout(() => {
      if (this.gone || this.ready || this.arrived.size) return;
      if (!document.hidden) return this.fail("tiles");
      // A page in a background tab draws nothing, so the map has not even begun
      document.addEventListener("visibilitychange", () => this.gone || this.waitForTiles(), { once: true });
    }, NO_TILES_AFTER);
  }

  private async start() {
    const near = Math.hypot(...toLocal(frameAt(ISTANBUL), this.props.city)) < 10_000;
    let roofs: Roof[] = [];
    if (near) {
      const data = await import("./istanbul").catch(() => null);
      roofs = (data?.ROOFS ?? []).map(([lon, lat, ...rest]) => [...toLocal(this.frame, [lat, lon]), ...rest]);
    }
    if (this.gone) return;
    this.started = true;
    this.ask({ type: "start", frame: this.frame, mostTrees: this.size.trees, roofs });
    for (const leg of this.props.legs) this.askWay(leg); // the streets come before the houses
    this.update(this.props, true);
  }

  private listen(canvas: HTMLCanvasElement) {
    const { map } = this;
    map.on("style.load", () => {
      const { water, air, model } = this.city.layers;
      try {
        map.addLayer(water, ABOVE_WATER);
        map.addLayer(air);
        map.addLayer(model);
      } catch {
        return this.fail("webgl"); // a graphics card that cannot run our programs
      }
      this.styled = true;
      this.paint();
    });
    canvas.addEventListener("webglcontextlost", () => this.fail("webgl"));
    // A single missing tile is no failure, and the worker tells when nothing comes at all
    map.on("error", () => undefined);
    map.on("resize", () => {
      if (!this.measure()) return; // only the sharpness has changed, see keepPace
      this.labels.forget();
      if (this.aimed && !this.owned) void this.aim(0);
    });
    this.measure();
    map.on("movestart", (e) => {
      if (e.originalEvent) this.owned = true;
    });
    map.on("moveend", () => {
      if (this.aimed) this.wantTiles();
    });
    map.on("click", ({ point }) => this.click([point.x, point.y]));
  }

  /** True when the size is another one than before. */
  private measure(): boolean {
    const { clientWidth, clientHeight } = this.map.getContainer();
    const [w, h] = this.city.size;
    this.city.size = [Math.max(1, clientWidth), Math.max(1, clientHeight)];
    return w !== this.city.size[0] || h !== this.city.size[1];
  }

  private ask(message: ToWorker) {
    this.worker.postMessage(message);
  }

  private fail(why: "webgl" | "tiles" | "slow") {
    if (!this.gone) this.props.onFail(why);
  }

  destroy() {
    this.gone = true;
    clearTimeout(this.patience);
    clearInterval(this.watch);
    for (const l of this.legs.values()) clearTimeout(l.timer);
    this.tweens.stop();
    this.worker.terminate();
    this.city.onFrame = null;
    this.map.remove(); // gives the WebGL context and everything in it back
  }

  /* ---------- wishes ---------- */

  update(next: CitySceneProps, first = false) {
    const before = this.props;
    this.props = next;
    this.city.rising = next.motion;
    if (next.sun.alt !== before.sun.alt || next.sun.az !== before.sun.az) this.moveSun(next.sun);
    if (!this.started) return; // the worker does not know yet where the city is; start() comes back here

    const seen = (p: CitySceneProps) => JSON.stringify(p.view);
    const room = (p: CitySceneProps) => JSON.stringify(p.padding);
    if (first || seen(next) !== seen(before)) {
      this.owned = false;
      void this.aim(2200);
    } else if (room(next) !== room(before)) {
      this.labels.forget();
      if (!this.owned) void this.aim(600);
    }
    if (this.ready) this.arrange();
  }

  private ms(ms: number) {
    return this.props.motion && this.ready ? ms : 0;
  }

  private moveSun(to: Sun) {
    const from = { ...this.sun };
    const turned = turn(from.az, to.az);
    this.sunMove = { k: 0 };
    const move = this.sunMove;
    const step = () => {
      if (move !== this.sunMove) return; // the clock has moved on
      this.sun = { alt: from.alt + (to.alt - from.alt) * move.k, az: (from.az + turned * move.k + 360) % 360 };
      this.paint();
    };
    this.sunStep = step;
    // A moving clock sends a new sun many times a second. A glide that begins anew each time would never arrive.
    this.tweens.to(move, { k: 1 }, sunGap(from, to) < 4 ? 0 : this.ms(900));
  }
  private sunStep: (() => void) | null = null;

  private paint() {
    this.city.sun = this.sun;
    this.city.colours = colours(this.sun.alt);
    this.city.dark = isDark(this.sun.alt);
    // Every colour of the map style costs a little, so while the light moves the ground follows in steps
    const now = performance.now();
    if (!this.styled || (this.sunMove.k < 1 && now - this.paintedAt < 40)) return;
    this.paintedAt = now;
    paintGround(this.map, this.city.colours);
    // The map ends a little before the upper edge of a high window: behind it lies the same land
    this.map.getContainer().style.backgroundColor = css(this.city.colours.land);
  }
  private paintedAt = 0;

  /** A tween has moved something. */
  private changed() {
    this.sunStep?.();
    if (this.sunMove.k === 1) this.sunStep = null;
    this.placeWalker();
    if (this.styled) this.city.touch();
  }

  /* ---------- camera and tiles ---------- */

  private window(): View {
    return { width: this.city.size[0], height: this.city.size[1], fov: this.size.fov, padding: this.props.padding };
  }

  private viewPoints(): Point[] {
    const { view } = this.props;
    const local = (at: [number, number]) => toLocal(this.frame, at);
    if (view.kind === "all") return view.points.map(local);
    return [local(view.kind === "camera" ? view.center : view.at)];
  }

  /** Where the camera should be for the wished view. */
  private async shotFor(first: boolean): Promise<Shot> {
    const { view } = this.props;
    const points = this.viewPoints();
    const { bearing } = this.shot;
    const { phone, sparse } = this;
    if (view.kind === "camera") return { center: points[0], zoom: view.zoom, pitch: view.pitch, bearing: view.bearing };
    if (view.kind === "all" && points.length > 1)
      return overview(this.frame, points, this.window(), { bearing: first ? 20 : bearing, phone, sparse });
    if (view.kind !== "place")
      return { center: points[0] ?? [0, 0], zoom: phone ? 13.6 : 14.5, pitch: phone ? 58 : 64, bearing };

    // The same number of metres in the picture everywhere: a zoom level shows less near the poles
    const zoom = zoomFor(this.frame, phone ? 1.28 : 0.85) + (sparse ? 0.15 : 0);
    const pitch = (phone ? 66 : 70) - (sparse ? 5 : 0);
    const [at] = points;
    const mpp = metresPerPixel(this.frame, zoom);
    const hidden = await this.look(at, 110 * this.size.column * mpp, pitch, first ? 3000 : 700);
    return { center: at, zoom, pitch, bearing: bearingFor(at, this.nextStop(at), hidden, { bearing: first ? 20 : bearing }) };
  }

  /** The end of the leg that starts here. */
  private nextStop(at: Point): Point | null {
    for (const leg of this.props.legs) {
      if (leg.state === "gone" || leg.state === "faint" || rides(leg)) continue;
      if (distance(toLocal(this.frame, leg.from), at) < 60) return toLocal(this.frame, leg.to);
    }
    return null;
  }

  private look(at: Point, height: number, pitch: number, patience: number): Promise<number[]> {
    const id = ++this.lookCount;
    return new Promise((done) => {
      const answer = (hidden: number[]) => {
        this.looks.delete(id);
        done(hidden);
      };
      this.looks.set(id, answer);
      this.ask({ type: "look", id, at, height, pitch, ways: WAYS });
      setTimeout(answer, patience, []);
    });
  }

  private async aim(ms: number) {
    const ticket = ++this.aims;
    const first = !this.aimed;
    this.wantTiles(this.viewPoints());
    if (first) await Promise.race([this.firstTile, wait(4000)]); // it tells whether the town is a small one
    const shot = await this.shotFor(first);
    if (this.gone || this.aims !== ticket) return; // the wish has changed meanwhile
    this.shot = shot;
    this.fly(shot, first ? 0 : this.ms(ms));
    this.aimed = true;
    if (!this.ms(ms)) this.wantTiles();
    this.makeRoom();
    if (this.ready) this.arrange();
  }

  private fly({ center, zoom, pitch, bearing }: Shot, ms: number) {
    const [lat, lng] = toLatLon(this.frame, center);
    const padding: PaddingOptions = { ...this.props.padding };
    const to = { center: [lng, lat] as [number, number], zoom, pitch, bearing, padding };
    if (!ms) return void this.map.jumpTo(to);
    const from = this.map.getCenter();
    const away = distance(toLocal(this.frame, [from.lat, from.lng]), center);
    const options = { ...to, essential: true, duration: ms, easing: (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2) };
    // A far stop: up, over and down again, and not at street height through half the town
    if (away > 2500) this.map.flyTo({ ...options, duration: ms * 1.3 });
    else this.map.easeTo(options);
  }

  /** Asks for the tiles around the camera and what it looks at. Loaded ones stay until there are too many. */
  private wantTiles(points?: Point[]) {
    const { lat, lng } = this.map.getCenter();
    const center = points?.[0] ?? toLocal(this.frame, [lat, lng]);
    const b = ((points ? this.shot.bearing : this.map.getBearing()) * Math.PI) / 180;
    const ahead = tileSize(this.frame, NEAR_ZOOM) * 0.9;
    const look: Point[] = [center, [center[0] + Math.sin(b) * ahead, center[1] + Math.cos(b) * ahead], ...this.viewPoints()];
    const cap = this.size.tiles;
    // From high above the houses are smaller than a pixel. But the first picture waits for some of them.
    const near = this.map.getZoom() < 10.5 && !points && this.ready ? [] : nearestTiles(this.frame, NEAR_ZOOM, look, cap);
    const all = [...near, ...nearestTiles(this.frame, NEAR_ZOOM, [center], cap * 3).filter((key) => this.arrived.has(key) && !near.includes(key))].slice(0, Math.round(cap * 1.4));
    const far = nearestTiles(this.frame, FAR_ZOOM, [center], FAR_TILES);
    const keys = [...all, ...far];
    if (keys.length === this.tiles.length && keys.every((key) => this.tiles.includes(key))) return;
    for (const key of this.tiles)
      if (!keys.includes(key)) {
        this.city.dropTile(key);
        this.arrived.delete(key);
      }
    this.tiles = keys;
    this.ask({ type: "tiles", near: all, far });
  }

  private hear(data: FromWorker) {
    if (this.gone) return;
    switch (data.type) {
      case "near":
        if (!this.tiles.includes(data.key)) return;
        void this.whenStyled().then(() => {
          if (this.gone || !this.tiles.includes(data.key)) return;
          this.city.addNear(data.key, data.box, data);
          this.arrived.set(data.key, data.covered);
          if (this.arrived.size === 1) this.judgeTown(data.covered);
          this.tileCame();
        });
        break;
      case "far":
        void this.whenStyled().then(() => {
          if (!this.gone && this.tiles.includes(data.key)) this.city.addFar(data.key, data.box, data.water);
        });
        break;
      case "way":
        this.wayFound(data.id, data.points);
        break;
      case "look":
        this.looks.get(data.id)?.(data.hidden);
        break;
      case "failed":
        this.fail("tiles");
        break;
      case "idle":
        this.allCame = true;
        this.map.triggerRepaint();
        break;
    }
  }
  private allCame = false;

  private whenStyled(): Promise<void> {
    return this.styled ? Promise.resolve() : new Promise((done) => this.map.once("style.load", () => done()));
  }

  /** Few houses: the camera looks down more and comes closer, and the streets are drawn wider. */
  private judgeTown(covered: number) {
    this.sparse = covered < SPARSE;
    if (this.sparse) setStreetWidth(this.map, 1.5);
  }

  /** Puts the map of the sinking roofs over the stops of this view. */
  private makeRoom() {
    const at = this.shot.center;
    const reach = Math.max(1300, ...this.viewPoints().map((p) => distance(p, at)));
    this.city.room = { at, span: Math.min(12_400, 2 * reach + 400) };
    this.city.touch();
  }

  /* ---------- after every picture ---------- */

  private drawn() {
    if (!this.ready) {
      const first = this.tiles.slice(0, 4);
      const near = this.arrived.size > 0 && (this.allCame || first.every((key) => this.arrived.has(key)));
      if (!this.aimed || !near || !this.map.areTilesLoaded()) return;
      this.ready = true;
      this.root.dataset.ready = "";
      // not from inside a picture: this starts new ones
      setTimeout(() => {
        if (this.gone) return;
        this.arrange();
        this.props.onReady();
      });
    }
    this.drawLabels();
    const median = this.pace.picture(this.map.isMoving());
    if (median !== null && !forced()) this.keepPace(median);
  }

  /** Too slow: leave something out, the least visible first. */
  private keepPace(median: number) {
    if (median < 34) return;
    if (this.savings === 3) {
      if (median > 50) this.fail("slow");
      return;
    }
    // Far too slow: one step alone would not help, so take all of them at once
    this.savings = median > 100 ? 3 : this.savings + 1;
    if (this.savings >= 1) setTimeout(() => this.gone || this.map.setPixelRatio(1)); // not from inside a picture
    if (this.savings >= 2) this.city.savings.shadows = false;
    if (this.savings >= 3) this.city.savings.trees = false;
    this.pace.again();
  }

  /* ---------- columns, threads, traveller ---------- */

  private arrange() {
    this.arrangePlaces();
    this.arrangeLegs();
    this.arrangeWalker();
    this.makeRoom();
  }

  /** How high a column is, in metres: counted in pixels of the wished view, so it looks the same in every one. */
  private heightOf(p: ScenePlace): number {
    const mpp = metresPerPixel(this.frame, this.shot.zoom) * this.size.column;
    if (p.state === "gone") return 0;
    if (p.state === "faint") return 9 * mpp;
    if (this.props.view.kind === "place") {
      if (p.state === "chosen") return 112 * mpp;
      return (p.kind === "stop" ? 38 + 30 * p.height : 50) * mpp;
    }
    if (p.kind !== "stop") return (p.state === "chosen" ? 60 : 16) * mpp;
    return (10 + 74 * p.height + (p.state === "chosen" ? 20 : 0)) * mpp;
  }

  private arrangePlaces() {
    const wished = new Map(this.props.places.map((p) => [p.id, p]));
    let fresh = 0;
    for (const place of wished.values()) {
      let c = this.columns.get(place.id);
      const isNew = !c;
      if (!c) {
        c = { place, at: [0, 0], h: 0, alpha: 1, colour: "red", limit: 0, over: 0 };
        this.columns.set(place.id, c);
      }
      c.place = place;
      c.at = toLocal(this.frame, place.at);
      c.colour = place.kind === "stop" ? "red" : "white";
      const h = this.heightOf(place);
      const grows = h > c.h;
      c.limit = place.state === "refused" ? h * (place.limit ?? 0) : c.limit;
      this.tweens.to(c, { h }, this.ms(grows ? 900 : 450), { delay: isNew && h ? this.ms(fresh++ * 110) : 0, ease: grows ? spring : undefined });
      this.tweens.to(c, { over: place.state === "refused" ? 1 : 0, alpha: place.state === "faint" ? 0.35 : 1 }, this.ms(300));
    }
    for (const [id, c] of this.columns) {
      if (wished.has(id)) continue;
      this.tweens.to(c, { h: 0 }, this.ms(450), {
        done: () => {
          if (this.columns.get(id) !== c || this.props.places.some((p) => p.id === id)) return;
          this.columns.delete(id);
          this.city.columns = [...this.columns.values()];
        },
      });
    }
    this.city.columns = [...this.columns.values()];
  }

  private wayKey = (from: Point, to: Point) => [...from, ...to].map(Math.round).join();

  /** Asks the worker once for every pair of places. */
  private askWay(leg: SceneLeg) {
    if (rides(leg)) return;
    const from = toLocal(this.frame, leg.from);
    const to = toLocal(this.frame, leg.to);
    const key = this.wayKey(from, to);
    if (this.ways.has(key) || this.asked.has(key)) return;
    this.asked.add(key);
    this.ask({ type: "way", id: key, from, to });
  }
  private asked = new Set<string>();

  private arrangeLegs() {
    const wished = new Map(this.props.legs.map((l) => [l.id, l]));
    let fresh = 0;
    for (const leg of wished.values()) {
      const from = toLocal(this.frame, leg.from);
      const to = toLocal(this.frame, leg.to);
      let l = this.legs.get(leg.id);
      if (l && (distance(l.from, from) > 1 || distance(l.to, to) > 1 || l.leg.kind !== leg.kind)) {
        this.dropLeg(leg.id, l);
        l = undefined;
      }
      if (l) {
        l.leg = leg;
        this.tone(l, 350);
        continue;
      }
      if (leg.state === "gone") continue;
      l = { leg, from, to, way: undefined, thread: null, straight: false, timer: 0 };
      this.legs.set(leg.id, l);
      const delay = this.ms(250 + fresh++ * 140);
      if (rides(leg)) l.way = null;
      else l.way = this.ways.get(this.wayKey(from, to));
      if (l.way !== undefined) this.show(l, delay);
      else {
        this.askWay(leg);
        // The streets are usually there at once. Only when not, a straight line stands in for them.
        const waiting = l;
        l.timer = window.setTimeout(() => this.show(waiting, 0), 700 + delay);
      }
    }
    for (const [id, l] of this.legs) if (!wished.has(id)) this.dropLeg(id, l);
    this.listThreads();
  }

  private wayFound(key: string, points: Point[] | null) {
    this.ways.set(key, points);
    for (const l of this.legs.values()) {
      if (l.way !== undefined || this.wayKey(l.from, l.to) !== key) continue;
      l.way = points;
      clearTimeout(l.timer);
      if (points || !l.thread) this.show(l, 0);
    }
  }

  /** Draws a leg from its start to its end. A straight line that was there before fades away. */
  private show(l: LegState, delay: number) {
    if (l.thread) this.fade(l.thread);
    const points = l.way ?? [l.from, l.to];
    l.straight = !l.way;
    l.thread = Object.assign(makeThread(points), { to: this.ms(1) ? 0 : 1, room: 0 });
    this.extra.delete(l.thread);
    this.listThreads();
    this.tone(l, 350);
    this.tweens.to(l.thread, { to: 1 }, this.ms(800), { delay, ease: even });
  }

  /** Strength, dashes and the room in the roofs, as the state wants them. */
  private tone(l: LegState, ms: number) {
    if (!l.thread) return;
    const ride = rides(l.leg);
    const { state } = l.leg;
    const alpha = state === "gone" ? 0 : state === "faint" ? 0.18 : state === "refused" ? 0.55 : ride ? 0.8 : l.straight ? 0.6 : 1;
    const beside = state === "normal" || state === "refused";
    this.tweens.to(l.thread, { alpha, dash: ride || state === "refused" ? 1 : 0, room: beside && !ride ? 1 : 0 }, this.ms(ms));
  }

  private extra = new Set<Thread>(); // threads on their way out
  private fade(t: Thread) {
    this.extra.add(t);
    this.tweens.to(t, { alpha: 0, room: 0 }, this.ms(450), {
      done: () => {
        this.extra.delete(t);
        this.city.dropThread(t);
        this.listThreads();
      },
    });
  }

  private dropLeg(id: string, l: LegState) {
    clearTimeout(l.timer);
    this.legs.delete(id);
    if (l.thread) this.fade(l.thread);
  }

  private listThreads() {
    const list = [...this.extra];
    // The strong ones are drawn last, over the faint ones
    const own = [...this.legs.values()].sort((a, b) => Number(b.leg.state === "faint") - Number(a.leg.state === "faint"));
    for (const l of own) if (l.thread) list.push(l.thread);
    this.city.threads = list;
  }

  private arrangeWalker() {
    const { walker } = this.props;
    if (walker && this.walker?.leg === walker.leg) {
      this.walker.label = walker.label;
      this.tweens.to(this.walker, { k: walker.k }, this.ms(300));
    } else this.walker = walker && { ...walker };
    this.changed();
  }

  private placeWalker() {
    const l = this.walker && this.legs.get(this.walker.leg);
    if (!this.walker || !l) {
      this.city.walker = null;
      return;
    }
    const straight = { points: [l.from, l.to], at: [0, distance(l.from, l.to)], length: distance(l.from, l.to) };
    this.city.walker = along(l.thread ?? straight, this.walker.k);
  }

  /* ---------- labels and clicks ---------- */

  private drawLabels() {
    const labels: Label[] = [];
    const posts: Post[] = [];
    for (const c of this.columns.values()) {
      const { place } = c;
      const { state } = place;
      if (state === "gone" || c.h < 1) continue;
      const top = this.city.screen(c.at, c.h);
      const foot = this.city.screen(c.at);
      if (!top || !foot) continue;
      const important = state === "chosen" || state === "refused";
      posts.push({ id: place.id, important, left: top[0] - 10, right: top[0] + 10, top: top[1] - 3, bottom: foot[1] + 3 });
      if (!place.label || state === "faint") continue;
      labels.push({
        id: place.id,
        look: important ? state : "normal",
        name: place.name,
        strong: place.label[0],
        rest: place.label[1] ?? "",
        x: top[0], y: top[1], foot: foot[1],
        rank: important ? 0 : place.kind === "stop" ? 3 - place.height : 4, // free places give way first
      });
    }
    const w = this.city.walker;
    if (w && this.walker?.label) {
      const top = this.city.screen(w, this.city.radius * 2.5);
      if (top) labels.push({ id: " walker", look: "refused", name: this.walker.label, strong: this.walker.label, rest: "", x: top[0], y: top[1], foot: top[1], rank: 1 });
    }
    this.labels.update(labels, posts, ...this.city.size);
  }

  private pick(id: string) {
    if (this.columns.has(id)) this.props.onPick?.(id);
  }

  private click([x, y]: Point) {
    let best: string | null = null;
    let nearest = 24; // pixels beside a column that still count, for fingers
    for (const [id, c] of this.columns) {
      if (c.h < 1 || c.place.state === "gone") continue;
      const top = this.city.screen(c.at, c.h);
      const foot = this.city.screen(c.at);
      if (!top || !foot) continue;
      const d = Math.hypot(x - top[0], Math.max(0, top[1] - y, y - foot[1]));
      if (d < nearest) [nearest, best] = [d, id];
    }
    if (best) this.pick(best);
  }
}

