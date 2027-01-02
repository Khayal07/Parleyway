/** Liquid glass, part two (part one is styles/glass.css): bends what is behind a panel along its
 * edge, and lets a button answer to press and drag. Everything here is an extra: without it the
 * panels are plain blurred glass. */

const NS = "http://www.w3.org/2000/svg";
const matches = (query: string) => window.matchMedia(query).matches;

/** Only Chromium applies an SVG filter to what is *behind* an element; other browsers claim to
 * support it and draw nothing. Weak phones keep the plain blur. */
function canRefract(): boolean {
  const chromium = /Chrome\/\d+/.test(navigator.userAgent) && !/Firefox|CriOS/.test(navigator.userAgent);
  const weak = matches("(pointer: coarse)") && (navigator.hardwareConcurrency ?? 8) < 6;
  const plain = matches("(prefers-reduced-transparency: reduce), (prefers-contrast: more)");
  return chromium && !weak && !plain && CSS.supports("backdrop-filter", "url(#x)");
}

let defs: SVGDefsElement | null = null;
let serial = 0;

function svg(name: string, attrs: Record<string, string | number>, parent: Element): SVGElement {
  const node = document.createElementNS(NS, name) as SVGElement;
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  parent.append(node);
  return node;
}

function filterHome(): SVGDefsElement {
  if (!defs) {
    const root = svg("svg", { "aria-hidden": "true", width: 0, height: 0, style: "position:absolute" }, document.body);
    defs = svg("defs", {}, root) as SVGDefsElement;
  }
  return defs;
}

/** How far each pixel looks sideways: the height field of a rounded slab with a curved edge.
 * Red is the shift along x, green along y, the middle value means none. */
function displacementMap(w: number, h: number, radius: number, bezel: number): string {
  const k = Math.min(1, 480 / Math.max(w, h)); // a big panel does with a coarser map, it is smooth
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(2, Math.round(w * k));
  canvas.height = Math.max(2, Math.round(h * k));
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(canvas.width, canvas.height);
  const r = Math.min(radius, w / 2, h / 2);
  for (let j = 0; j < canvas.height; j++) {
    for (let i = 0; i < canvas.width; i++) {
      const x = (i + 0.5) / k - w / 2;
      const y = (j + 0.5) / k - h / 2;
      const qx = Math.abs(x) - (w / 2 - r);
      const qy = Math.abs(y) - (h / 2 - r);
      const ox = Math.max(qx, 0);
      const oy = Math.max(qy, 0);
      const corner = Math.hypot(ox, oy);
      const inside = r - corner - Math.min(Math.max(qx, qy), 0); // distance to the edge
      let nx = 0;
      let ny = 0;
      if (corner > 0) {
        nx = (ox / corner) * Math.sign(x);
        ny = (oy / corner) * Math.sign(y);
      } else if (qx > qy) nx = Math.sign(x);
      else ny = Math.sign(y);
      const bend = Math.pow(1 - Math.min(1, Math.max(0, inside / bezel)), 2.4); // steep at the edge only
      const o = (j * canvas.width + i) * 4;
      img.data[o] = 127.5 - 127.5 * nx * bend;
      img.data[o + 1] = 127.5 - 127.5 * ny * bend;
      img.data[o + 2] = 128;
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL();
}

/** Keeps the bent edge in step with the size of the panel. Returns the clean-up. */
export function refract(node: HTMLElement, bend: number, bezel: number): () => void {
  if (!canRefract()) return () => {};
  let filter: SVGElement | null = null;
  let size = "";
  let timer = 0;

  const draw = () => {
    const { offsetWidth: w, offsetHeight: h } = node;
    if (!w || !h || size === `${w} ${h}`) return;
    size = `${w} ${h}`;
    const style = getComputedStyle(node);
    const radius = parseFloat(style.borderTopLeftRadius) || 0;
    const blur = parseFloat(style.getPropertyValue("--g-blur")) || 0;
    const box = { x: 0, y: 0, width: w, height: h };
    const id = `glass-${++serial}`;
    const next = svg("filter", {
      id, ...box, filterUnits: "userSpaceOnUse", primitiveUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB",
    }, filterHome());
    const map = displacementMap(w, h, radius, Math.min(bezel, Math.min(w, h) / 2));
    svg("feImage", { href: map, ...box, preserveAspectRatio: "none", result: "map" }, next);
    svg("feGaussianBlur", { in: "SourceGraphic", stdDeviation: blur / 2, result: "soft" }, next);
    svg("feDisplacementMap", { in: "soft", in2: "map", scale: bend, xChannelSelector: "R", yChannelSelector: "G" }, next);
    node.style.setProperty("--g-url", `url(#${id})`);
    node.classList.add("is-refracting");
    filter?.remove();
    filter = next;
  };

  const sizes = new ResizeObserver(() => {
    window.clearTimeout(timer);
    timer = window.setTimeout(draw, 60);
  });
  sizes.observe(node);
  return () => {
    sizes.disconnect();
    window.clearTimeout(timer);
    filter?.remove();
    node.classList.remove("is-refracting");
  };
}

/** Press: the glass swells a little and light gathers under the finger. Drag: it stretches after it. */
export function pressable(node: HTMLElement): () => void {
  const gone = new AbortController();
  const on = { signal: gone.signal };
  const now = { x: 0, y: 0, s: 1 };
  const speed = { x: 0, y: 0, s: 0 };
  const goal = { x: 0, y: 0, s: 1 };
  let down: { x: number; y: number } | null = null;
  let frame = 0;

  const light = (e: PointerEvent) => {
    const box = node.getBoundingClientRect();
    node.style.setProperty("--mx", `${e.clientX - box.left}px`);
    node.style.setProperty("--my", `${e.clientY - box.top}px`);
  };
  const step = () => {
    let moving = false;
    for (const k of ["x", "y", "s"] as const) {
      speed[k] = (speed[k] + (goal[k] - now[k]) * 0.16) * 0.74;
      now[k] += speed[k];
      if (Math.abs(goal[k] - now[k]) > 0.0008 || Math.abs(speed[k]) > 0.0008) moving = true;
    }
    const wide = Math.min(0.08, Math.abs(now.x) / 140) - Math.min(0.04, Math.abs(now.y) / 280);
    const tall = Math.min(0.08, Math.abs(now.y) / 140) - Math.min(0.04, Math.abs(now.x) / 280);
    node.style.translate = `${now.x.toFixed(2)}px ${now.y.toFixed(2)}px`;
    node.style.scale = `${(now.s * (1 + wide)).toFixed(4)} ${(now.s * (1 + tall)).toFixed(4)}`;
    frame = moving ? requestAnimationFrame(step) : 0;
    if (!moving && !down) node.style.translate = node.style.scale = "";
  };
  const run = () => {
    if (!frame && !matches("(prefers-reduced-motion: reduce)")) frame = requestAnimationFrame(step);
  };
  const soften = (d: number) => Math.sign(d) * 14 * (1 - Math.exp(-Math.abs(d) / 60)); // like rubber
  const up = () => {
    if (!down) return;
    down = null;
    node.classList.remove("is-pressed");
    Object.assign(goal, { x: 0, y: 0, s: 1 });
    run();
  };

  node.addEventListener("pointermove", (e) => {
    light(e);
    if (!down) return;
    goal.x = soften(e.clientX - down.x);
    goal.y = soften(e.clientY - down.y);
    run();
  }, on);
  node.addEventListener("pointerdown", (e) => {
    down = { x: e.clientX, y: e.clientY };
    light(e);
    node.classList.add("is-pressed");
    goal.s = 1 + Math.min(0.06, 8 / node.offsetWidth);
    run();
  }, on);
  window.addEventListener("pointerup", up, on);
  window.addEventListener("pointercancel", up, on);
  return () => {
    gone.abort();
    cancelAnimationFrame(frame);
  };
}
