/** Draws the city model into the map: three layers that share one set of programs.
 * It only draws what it is given. What stands where, and when it moves, is decided in stage.ts. */
import type { CustomLayerInterface, CustomRenderMethodInput, Map as MapLibre } from "maplibre-gl";
import { NEAR_ZOOM, tileSize, toLocal, turnsTo, type Box, type Frame, type Point } from "./geo";
import { ball, cylinder, drawShape, dropShape, makeProgram, makeShape, smooth, type Program, type Shape } from "./gl";
import type { Colours, Rgb } from "./light";
import { apply, invert, multiply } from "./matrix";
import type { Mesh, TileMeshes } from "./mesh";
import { FAR_UNIT } from "./messages";
import * as S from "./shaders";
import { along, type Thread } from "./thread";
import type { Sun } from "./types";

export interface Column {
  at: Point;
  /** Metres. */
  h: number;
  alpha: number;
  colour: "red" | "white";
  /** Striped above `limit` metres, 0..1. */
  limit: number;
  over: number;
}

interface NearTile {
  box: Box;
  born: number;
  houses: Shape;
  trees: Shape;
  water: Shape;
}

/** What is left out when the device is too slow. */
export interface Savings {
  shadows: boolean;
  trees: boolean;
}

const MASK = 64; // tiles in each direction
const ROOM = 512;
const SHADOW_REACH = 4200;
const RISE = 1100;

const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));
const middle = ([x0, y0, x1, y1]: Box): Point => [(x0 + x1) / 2, (y0 + y1) / 2];

export class City {
  readonly layers: { water: CustomLayerInterface; air: CustomLayerInterface; model: CustomLayerInterface };
  columns: Column[] = [];
  threads: Thread[] = [];
  walker: Point | null = null;
  colours: Colours | null = null;
  sun: Sun = { alt: 20, az: 180 };
  dark = false;
  savings: Savings = { shadows: true, trees: true };
  /** New houses grow out of the ground. */
  rising = true;
  /** Where the roofs make room: middle and width in metres. */
  room: { at: Point; span: number } = { at: [0, 0], span: 6000 };
  /** After every picture. */
  onFrame: (() => void) | null = null;
  size: [number, number] = [1, 1];
  /** Radius of the columns in metres, for the labels and for clicks. */
  radius = 10;

  private gl: WebGL2RenderingContext | null = null;
  private p!: Record<"house" | "houseFlat" | "air" | "water" | "thread" | "column" | "columnFlat", Program>;
  private near = new Map<string, NearTile>();
  private far = new Map<string, { box: Box; water: Shape }>();
  private shapes = new WeakMap<Thread, Shape>();
  private cylinder!: Shape;
  private ball!: Shape;
  private empty!: WebGLVertexArrayObject;
  private shadow!: { texture: WebGLTexture; buffer: WebGLFramebuffer; w: number; h: number };
  private roomTexture!: WebGLTexture;
  private roomCanvas = document.createElement("canvas");
  private roomDirty = true;
  private roomAt = 0;
  private maskTexture!: WebGLTexture;
  private mask = new Uint8Array(MASK * MASK);
  private maskDirty = true;
  /** South west corner of the mask: the tile of the city stands in its middle. */
  private maskAt: Point;

  private matrix: Float64Array | null = null;
  private matrix32 = new Float32Array(16);
  private rays = new Float32Array(12);
  private eye: [number, number, number] = [0, 0, 1];
  private distance = 1;
  private mpp = 1;
  private light: [number, number, number] = [0, 0, 1];
  private glow = 1;

  constructor(
    private map: () => MapLibre,
    private frame: Frame,
    private options: { shadowScale: number; fov: number },
  ) {
    this.roomCanvas.width = this.roomCanvas.height = ROOM;
    const n = 2 ** NEAR_ZOOM;
    const size = tileSize(frame, NEAR_ZOOM);
    this.maskAt = [
      (Math.floor(frame.ox * n) / n - frame.ox) * frame.k - (MASK / 2) * size,
      (frame.oy - (Math.floor(frame.oy * n) + 1) / n) * frame.k - (MASK / 2) * size,
    ];
    type Gl = WebGL2RenderingContext;
    const onAdd: CustomLayerInterface["onAdd"] = (_, gl) => this.setup(gl as Gl);
    this.layers = {
      water: {
        id: "city-water", type: "custom", renderingMode: "2d", onAdd,
        prerender: (gl, input) => this.prepare(gl as Gl, input),
        render: (gl) => this.drawWater(gl as Gl),
      },
      air: { id: "city-air", type: "custom", renderingMode: "2d", onAdd, render: (gl) => this.drawAir(gl as Gl) },
      model: { id: "city-model", type: "custom", renderingMode: "3d", onAdd, render: (gl) => this.drawModel(gl as Gl) },
    };
  }

  private setup(gl: WebGL2RenderingContext) {
    if (this.gl) return;
    this.p = {
      house: makeProgram(gl, S.HOUSE_VERTEX, S.HOUSE_FRAGMENT),
      houseFlat: makeProgram(gl, S.HOUSE_VERTEX, S.WHITE_FRAGMENT),
      air: makeProgram(gl, S.AIR_VERTEX, S.AIR_FRAGMENT),
      water: makeProgram(gl, S.WATER_VERTEX, S.WATER_FRAGMENT),
      thread: makeProgram(gl, S.THREAD_VERTEX, S.THREAD_FRAGMENT),
      column: makeProgram(gl, S.COLUMN_VERTEX, S.COLUMN_FRAGMENT),
      columnFlat: makeProgram(gl, S.COLUMN_VERTEX, S.WHITE_FRAGMENT),
    };
    this.empty = gl.createVertexArray();
    this.shadow = { texture: gl.createTexture(), buffer: gl.createFramebuffer(), w: 0, h: 0 };
    this.roomTexture = gl.createTexture();
    this.maskTexture = gl.createTexture();
    this.cylinder = cylinder(gl);
    this.ball = ball(gl);
    this.gl = gl;
  }

  /* ---------- what it is given ---------- */

  addNear(key: string, box: Box, made: TileMeshes) {
    const { gl } = this;
    if (!gl) return;
    this.dropTile(key);
    const body = (m: Mesh) => makeShape(gl, m.v, m.i, [[0, 4, gl.SHORT, 12, 0], [1, 2, gl.SHORT, 12, 8]]);
    this.near.set(key, {
      box,
      born: this.rising ? performance.now() : -1e9,
      houses: body(made.houses),
      trees: body(made.trees),
      water: makeShape(gl, made.water.v, made.water.i, [[0, 2, gl.SHORT, 4, 0]]),
    });
    this.maskDirty = true;
    this.map().triggerRepaint();
  }

  addFar(key: string, box: Box, water: Mesh) {
    const { gl } = this;
    if (!gl) return;
    this.dropTile(key);
    this.far.set(key, { box, water: makeShape(gl, water.v, water.i, [[0, 2, gl.SHORT, 4, 0]]) });
    this.map().triggerRepaint();
  }

  dropTile(key: string) {
    const { gl } = this;
    if (!gl) return;
    const near = this.near.get(key);
    if (near) for (const shape of [near.houses, near.trees, near.water]) dropShape(gl, shape);
    const far = this.far.get(key);
    if (far) dropShape(gl, far.water);
    this.near.delete(key);
    this.far.delete(key);
    this.maskDirty = true;
  }

  has = (key: string) => this.near.has(key) || this.far.has(key);

  dropThread(t: Thread) {
    const shape = this.shapes.get(t);
    if (shape && this.gl) dropShape(this.gl, shape);
    this.shapes.delete(t);
  }

  /** Something has moved: draw again. */
  touch() {
    this.roomDirty = true;
    this.map().triggerRepaint();
  }

  /** Metres to pixels from the top left corner, or null behind the viewer. */
  screen([x, y]: Point, z = 0): Point | null {
    if (!this.matrix) return null;
    const p = apply(this.matrix, x, y, z);
    if (p[3] <= 0) return null;
    return [((p[0] / p[3]) * 0.5 + 0.5) * this.size[0], (0.5 - (p[1] / p[3]) * 0.5) * this.size[1]];
  }

  /* ---------- one picture ---------- */

  private prepare(gl: WebGL2RenderingContext, input: CustomRenderMethodInput) {
    const { k, ox, oy } = this.frame;
    const map = this.map();
    const center = map.getCenter();
    // Near 180 degrees the map may stand one turn of the globe beside the scene
    const x = ox + turnsTo(this.frame, center.lng);
    this.matrix = multiply(input.defaultProjectionData.mainMatrix as ArrayLike<number>, [
      1 / k, 0, 0, 0, 0, -1 / k, 0, 0, 0, 0, 1 / k, 0, x, oy, 0, 1,
    ]);
    this.matrix32.set(this.matrix);
    const back = invert(this.matrix);
    const e = apply(back, 0, 0, 1, 0);
    this.eye = [e[0] / e[3], e[1] / e[3], e[2] / e[3]];
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sy], i) => {
      const q = apply(back, sx, sy, 1);
      for (let c = 0; c < 3; c++) this.rays[i * 3 + c] = (q[c] / q[3] - this.eye[c]) / 1e4;
    });
    const at = toLocal(this.frame, [center.lat, center.lng]);
    this.distance = Math.hypot(at[0] - this.eye[0], at[1] - this.eye[1], this.eye[2]);
    this.mpp = (this.distance * 2 * Math.tan((this.options.fov * Math.PI) / 360)) / this.size[1];
    this.radius = Math.max(6, this.mpp * 6.5);

    this.turnLight();
    const now = performance.now();
    if (this.roomDirty && now - this.roomAt > 45) {
      this.roomAt = now;
      this.roomDirty = false;
      this.drawRoom(gl);
    } else if (this.roomDirty) map.triggerRepaint();
    if (this.maskDirty) this.drawMask(gl);
    this.drawShadows(gl);
  }

  private turnLight() {
    const { alt, az } = this.sun;
    const rad = Math.PI / 180;
    // After sunset a weak light from the other side keeps the shapes readable
    const night = clamp((-1 - alt) / 4, 0, 1);
    const real = [Math.sin(az * rad) * Math.cos(alt * rad), Math.cos(az * rad) * Math.cos(alt * rad), Math.sin(alt * rad)];
    const moon = [-0.45, 0.35, 0.82];
    const s = real.map((v, i) => v * (1 - night) + moon[i] * night);
    const l = Math.hypot(...s);
    this.light = [s[0] / l, s[1] / l, s[2] / l];
    this.glow = clamp((alt + 5) / 5, 0, 1);
  }

  /** The picture that says where roofs sink: white along the threads and around the columns. */
  private drawRoom(gl: WebGL2RenderingContext) {
    const c = this.roomCanvas.getContext("2d");
    if (!c) return;
    const { at: [cx, cy], span } = this.room;
    const s = ROOM / span;
    const px = (q: Point): Point => [(q[0] - cx + span / 2) * s, (q[1] - cy + span / 2) * s];
    c.fillStyle = "#000";
    c.fillRect(0, 0, ROOM, ROOM);
    c.lineCap = c.lineJoin = "round";
    for (const [width, strength] of [[150, 0.35], [105, 0.5], [70, 1]])
      for (const t of this.threads) {
        const k = t.alpha * t.room * strength;
        if (k < 0.02 || t.to <= t.from) continue;
        c.strokeStyle = `rgba(255,255,255,${k})`;
        c.lineWidth = Math.max(1, width * s);
        c.beginPath();
        c.moveTo(...px(along(t, t.from)));
        t.points.forEach((q, i) => {
          if (t.at[i] > t.from * t.length && t.at[i] < t.to * t.length) c.lineTo(...px(q));
        });
        c.lineTo(...px(along(t, t.to)));
        c.stroke();
      }
    for (const o of this.columns) {
      const k = Math.min(1, o.h / 20) * o.alpha;
      if (k < 0.02) continue;
      c.fillStyle = `rgba(255,255,255,${k})`;
      c.beginPath();
      c.arc(...px(o.at), 48 * s, 0, 7);
      c.fill();
    }
    gl.bindTexture(gl.TEXTURE_2D, this.roomTexture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, this.roomCanvas);
    smooth(gl);
  }

  private drawMask(gl: WebGL2RenderingContext) {
    this.maskDirty = false;
    this.mask.fill(0);
    const size = tileSize(this.frame, NEAR_ZOOM);
    for (const { box } of this.near.values()) {
      const [x, y] = middle(box);
      const col = Math.floor((x - this.maskAt[0]) / size);
      const row = Math.floor((y - this.maskAt[1]) / size);
      if (col >= 0 && row >= 0 && col < MASK && row < MASK) this.mask[row * MASK + col] = 255;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.maskTexture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, MASK, MASK, 0, gl.RED, gl.UNSIGNED_BYTE, this.mask);
    smooth(gl, gl.NEAREST);
  }

  /** The whole city pressed flat along the light, into a picture of its own. */
  private drawShadows(gl: WebGL2RenderingContext) {
    const scale = this.options.shadowScale;
    const w = Math.max(1, Math.round(gl.drawingBufferWidth * scale));
    const h = Math.max(1, Math.round(gl.drawingBufferHeight * scale));
    const shadow = this.shadow;
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadow.buffer);
    if (shadow.w !== w || shadow.h !== h) {
      gl.bindTexture(gl.TEXTURE_2D, shadow.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, null);
      smooth(gl);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, shadow.texture, 0);
      shadow.w = w;
      shadow.h = h;
    }
    gl.viewport(0, 0, w, h);
    for (const off of [gl.SCISSOR_TEST, gl.STENCIL_TEST, gl.DEPTH_TEST, gl.CULL_FACE, gl.BLEND]) gl.disable(off);
    gl.colorMask(true, true, true, true);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const [sx, sy, sz] = this.light;
    if (this.savings.shadows && this.colours && this.colours.shadeA > 0.13 && sz > 0.02) {
      // A low sun would throw shadows over half the city: they end at 5.5 times the height
      const across = Math.hypot(sx, sy) || 1;
      const long = Math.min(5.5, across / sz) / across;
      const flat: [number, number, number] = [-sx * long, -sy * long, 1];
      this.drawHouses(gl, this.p.houseFlat, flat, SHADOW_REACH);
      // The columns are signs and no towers: their shadow stays short
      const near = Math.min(1, 1.4 / (Math.hypot(flat[0], flat[1]) || 1));
      this.drawColumns(gl, this.p.columnFlat, [flat[0] * near, flat[1] * near, 1]);
    }
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Is any part of the box, up to 90 m high, in the picture? */
  private seen([x0, y0, x1, y1]: Box): boolean {
    const m = this.matrix;
    if (!m) return false;
    const corners = [x0, x1].flatMap((x) => [y0, y1].flatMap((y) => [0, 90].map((z) => apply(m, x, y, z))));
    type P = (typeof corners)[number];
    const outside = [(p: P) => p[0] < -p[3], (p: P) => p[0] > p[3], (p: P) => p[1] < -p[3], (p: P) => p[1] > p[3], (p: P) => p[3] < 0];
    return !outside.some((test) => corners.every(test));
  }

  private use(gl: WebGL2RenderingContext, { program, at }: Program) {
    const c = this.colours as Colours;
    gl.useProgram(program);
    gl.uniformMatrix4fv(at.u_m, false, this.matrix32);
    gl.uniform3fv(at.u_eye, this.eye);
    gl.uniform3fv(at.u_S, this.light);
    gl.uniform1f(at.u_D, this.distance);
    gl.uniform1f(at.u_sunI, c.sunI);
    gl.uniform1f(at.u_glow, this.glow);
    gl.uniform3fv(at.u_sunCol, c.sun);
    gl.uniform3fv(at.u_skyTop, c.skyTop);
    gl.uniform3fv(at.u_skyMid, c.skyMid);
    gl.uniform3fv(at.u_horizon, c.horizon);
  }

  private drawHouses(gl: WebGL2RenderingContext, p: Program, flat: [number, number, number], reach = Infinity) {
    const c = this.colours as Colours;
    this.use(gl, p);
    const { at } = p;
    gl.uniform3fv(at.u_amb, c.amb);
    gl.uniform3fv(at.u_low, c.low);
    gl.uniform3fv(at.u_wall, c.wall);
    gl.uniform3fv(at.u_roof, c.roof);
    gl.uniform3fv(at.u_dome, c.dome);
    gl.uniform3fv(at.u_tree, c.tree);
    gl.uniform3f(at.u_lampCol, 1, 0.78, 0.47);
    gl.uniform1f(at.u_win, c.windows);
    gl.uniform3fv(at.u_flat, flat);
    gl.uniform3f(at.u_roomAt, this.room.at[0], this.room.at[1], this.room.span);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.roomTexture);
    gl.uniform1i(at.u_room, 0);
    const now = performance.now();
    for (const t of this.near.values()) {
      const [x0, y0, x1, y1] = t.box;
      const dx = Math.max(x0 - this.eye[0], 0, this.eye[0] - x1);
      const dy = Math.max(y0 - this.eye[1], 0, this.eye[1] - y1);
      if (Math.hypot(dx, dy) > reach || !this.seen(t.box)) continue;
      const rise = Math.min(1, (now - t.born) / RISE);
      if (rise < 1) this.map().triggerRepaint();
      gl.uniform1f(at.u_rise, rise);
      gl.uniform2fv(at.u_off, middle(t.box));
      drawShape(gl, t.houses);
      if (this.savings.trees) drawShape(gl, t.trees);
    }
  }

  private drawColumns(gl: WebGL2RenderingContext, p: Program, flat: [number, number, number], ghost = 1) {
    this.use(gl, p);
    const { at } = p;
    gl.uniform3fv(at.u_flat, flat);
    const red: Rgb = this.dark ? [0.95, 0.3, 0.2] : [0.82, 0.17, 0.11];
    const put = (shape: Shape, [x, y]: Point, z: number, r: number, h: number, colour: Rgb, alpha: number, over = [0, 0]) => {
      gl.uniform4f(at.u_at, x, y, z, r);
      gl.uniform1f(at.u_h, h);
      gl.uniform4f(at.u_col, ...colour, alpha * ghost);
      gl.uniform2f(at.u_over, over[0], over[1]);
      gl.uniform1f(at.u_r, r);
      drawShape(gl, shape);
    };
    for (const o of this.columns) {
      if (o.alpha < 0.01 || o.h < 0.2) continue;
      const away = Math.hypot(o.at[0] - this.eye[0], o.at[1] - this.eye[1], this.eye[2]) / this.distance;
      const r = this.radius * clamp(away, 0.8, 1.5);
      put(this.cylinder, o.at, 0, r, o.h, o.colour === "red" ? red : [1, 1, 1], o.alpha, [o.limit, o.over]);
    }
    if (this.walker) {
      const r = this.radius * 1.1;
      put(this.cylinder, this.walker, 0, r * 1.9, r * 0.22, [1, 1, 1], 0.9);
      put(this.ball, this.walker, r * 1.3, r, r, [0.06, 0.14, 0.21], 1);
    }
  }

  private drawWater(gl: WebGL2RenderingContext) {
    if (!this.colours) return;
    const { at } = this.p.water;
    this.use(gl, this.p.water);
    for (const off of [gl.DEPTH_TEST, gl.STENCIL_TEST, gl.CULL_FACE, gl.BLEND]) gl.disable(off);
    gl.uniform3fv(at.u_water, this.colours.water);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.maskTexture);
    gl.uniform1i(at.u_mask, 0);
    const draw = (box: Box, water: Shape) => {
      if (!water.count || !this.seen(box)) return;
      gl.uniform2fv(at.u_off, middle(box));
      drawShape(gl, water);
    };
    gl.uniform4f(at.u_maskAt, ...this.maskAt, tileSize(this.frame, NEAR_ZOOM), 1);
    gl.uniform1f(at.u_unit, 1 / FAR_UNIT);
    for (const t of this.far.values()) draw(t.box, t.water);
    gl.uniform4f(at.u_maskAt, 0, 0, 1, 0);
    gl.uniform1f(at.u_unit, 0.1);
    for (const t of this.near.values()) draw(t.box, t.water);
    gl.bindVertexArray(null);
  }

  private drawAir(gl: WebGL2RenderingContext) {
    if (!this.colours) return;
    const { at } = this.p.air;
    this.use(gl, this.p.air);
    for (const off of [gl.DEPTH_TEST, gl.STENCIL_TEST, gl.CULL_FACE]) gl.disable(off);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.shadow.texture);
    gl.uniform1i(at.u_sh, 0);
    gl.uniform2f(at.u_px, 1 / this.shadow.w, 1 / this.shadow.h);
    gl.uniform3fv(at.u_shade, this.colours.shade);
    gl.uniform1f(at.u_shadeA, this.colours.shadeA);
    gl.uniform1f(at.u_stars, Math.max(0, (this.colours.windows - 0.9) * 10));
    gl.uniform3fv(at.u_ray, this.rays);
    gl.bindVertexArray(this.empty);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  private drawThreads(gl: WebGL2RenderingContext, strength: number) {
    const { at } = this.p.thread;
    this.use(gl, this.p.thread);
    gl.uniform1f(at.u_w, Math.max(4, this.mpp * 4.8));
    gl.uniform1f(at.u_dashLength, Math.max(24, this.mpp * 26));
    gl.uniform3fv(at.u_case, this.dark ? [1, 0.93, 0.88] : [1, 1, 1]);
    for (const t of this.threads) {
      if (t.alpha < 0.01 || t.to <= t.from) continue;
      let shape = this.shapes.get(t);
      if (!shape) {
        shape = makeShape(gl, t.vertices, t.indices, [[0, 2, gl.FLOAT, 20, 0], [1, 2, gl.FLOAT, 20, 8], [2, 1, gl.FLOAT, 20, 16]]);
        this.shapes.set(t, shape);
      }
      gl.uniform4f(at.u_col, ...((this.dark ? [0.95, 0.3, 0.2] : [0.82, 0.17, 0.11]) as Rgb), t.alpha * strength);
      gl.uniform2f(at.u_cut, t.from * t.length, t.to >= 1 ? 1e9 : t.to * t.length);
      gl.uniform1f(at.u_dash, t.dash);
      drawShape(gl, shape);
    }
  }

  private drawModel(gl: WebGL2RenderingContext) {
    if (!this.colours) return;
    const none: [number, number, number] = [0, 0, 0];
    for (const off of [gl.STENCIL_TEST, gl.CULL_FACE, gl.BLEND]) gl.disable(off);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.depthFunc(gl.LEQUAL);
    this.drawHouses(gl, this.p.house, none);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    this.drawThreads(gl, 1);
    // What is hidden behind a house still shines through a little
    gl.depthFunc(gl.GREATER);
    this.drawThreads(gl, 0.62);
    this.drawColumns(gl, this.p.column, none, 0.4);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    this.drawColumns(gl, this.p.column, none);
    gl.bindVertexArray(null);
    this.onFrame?.();
  }
}
