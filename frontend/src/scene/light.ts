/** The light of the city: where the real sun stands over a place at a minute of its day, and the
 * colours that belong to that height. Everything on the page that has a colour of the sky reads
 * from here, so this file stays small and knows nothing about the map. */
import type { LatLon, Sun } from "./types";

const RAD = Math.PI / 180;

/** Red, green, blue, each 0..1. */
export type Rgb = [number, number, number];

export interface Colours {
  skyTop: Rgb;
  skyMid: Rgb;
  horizon: Rgb;
  /** Colour and strength of the direct light. */
  sun: Rgb;
  sunI: number;
  /** Light from the sky above and from the ground below. */
  amb: Rgb;
  low: Rgb;
  /** Colour and strength of the shadows on the ground. */
  shade: Rgb;
  shadeA: number;
  land: Rgb;
  park: Rgb;
  water: Rgb;
  road: Rgb;
  wall: Rgb;
  roof: Rgb;
  dome: Rgb;
  tree: Rgb;
  /** 0..1: how many street lamps and windows are lit. */
  lamps: number;
  windows: number;
}

/** Minutes that the clock of `zone` is ahead of UTC at that moment. */
export function zoneOffset(zone: string, utc: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(utc);
  const at = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const shown = Date.UTC(at("year"), at("month") - 1, at("day"), at("hour"), at("minute"), at("second"));
  return Math.round((shown - Math.floor(utc / 1000) * 1000) / 60_000);
}

function offsetOf(zone: string | undefined, lon: number, wall: number): number {
  const guess = (lon / 15) * 60;
  if (!zone) return guess;
  try {
    // The offset depends on the moment and the moment on the offset: the second pass settles it
    const first = zoneOffset(zone, wall - guess * 60_000);
    return zoneOffset(zone, wall - first * 60_000);
  } catch {
    return guess; // a zone name this browser does not know
  }
}

/** How far apart two places of the sun in the sky are, in degrees. */
export function sunGap(a: Sun, b: Sun): number {
  const cos =
    Math.sin(a.alt * RAD) * Math.sin(b.alt * RAD) +
    Math.cos(a.alt * RAD) * Math.cos(b.alt * RAD) * Math.cos((a.az - b.az) * RAD);
  return Math.acos(Math.min(1, Math.max(-1, cos))) / RAD;
}

/** The sun over `at` when the local clock shows `minutes` after midnight of `date` (YYYY-MM-DD).
 * Without a time zone the longitude decides, which is right to about an hour or two. */
export function sunAt(at: LatLon, date: string, minutes: number, zone?: string): Sun {
  const [lat, lon] = at;
  const [year, month, day] = date.split("-").map(Number);
  const wall = Date.UTC(year, month - 1, day, 0, minutes);
  const utc = wall - offsetOf(zone, lon, wall) * 60_000;

  // Low precision solar position (about 0.05 degrees), days counted from noon of 1 January 2000
  const t = utc / 864e5 - 10957.5;
  const anomaly = (357.5291 + 0.98560028 * t) * RAD;
  const ecliptic =
    anomaly + (1.9148 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly) + 102.9372 + 180) * RAD;
  const tilt = 23.4397 * RAD;
  const declination = Math.asin(Math.sin(tilt) * Math.sin(ecliptic));
  const ascension = Math.atan2(Math.sin(ecliptic) * Math.cos(tilt), Math.cos(ecliptic));
  const hour = (280.16 + 360.9856235 * t + lon) * RAD - ascension;
  const phi = lat * RAD;
  const alt = Math.asin(
    Math.sin(phi) * Math.sin(declination) + Math.cos(phi) * Math.cos(declination) * Math.cos(hour),
  );
  const az = Math.atan2(
    Math.sin(hour),
    Math.cos(hour) * Math.sin(phi) - Math.tan(declination) * Math.cos(phi),
  );
  return { alt: alt / RAD, az: (((az / RAD + 180) % 360) + 360) % 360 };
}

const hex = (s: string): Rgb => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16) / 255) as Rgb;

const row = (
  at: number,
  sky: [top: string, mid: string, horizon: string],
  light: [sun: string, sunI: number, amb: string, low: string],
  shade: [colour: string, strength: number],
  ground: [land: string, park: string, water: string, road: string],
  built: [wall: string, roof: string, dome: string, tree: string],
  lit: [lamps: number, windows: number],
): { at: number; c: Colours } => ({
  at,
  c: {
    skyTop: hex(sky[0]),
    skyMid: hex(sky[1]),
    horizon: hex(sky[2]),
    sun: hex(light[0]),
    sunI: light[1],
    amb: hex(light[2]),
    low: hex(light[3]),
    shade: hex(shade[0]),
    shadeA: shade[1],
    land: hex(ground[0]),
    park: hex(ground[1]),
    water: hex(ground[2]),
    road: hex(ground[3]),
    wall: hex(built[0]),
    roof: hex(built[1]),
    dome: hex(built[2]),
    tree: hex(built[3]),
    lamps: lit[0],
    windows: lit[1],
  },
});

/** One row per height of the sun. Between two rows every value is mixed. The step from -1.6 to -2.9
 * is steep on purpose: there the letters turn from dark to light and must not stay in between. */
const ROWS = [
  row(22, ["#8dbcd6", "#bcd9e4", "#e9f0ee"], ["#fff3dc", 0.56, "#a9bdc9", "#7d93a0"], ["#3d6076", 0.52],
    ["#d9e2de", "#a5c698", "#1f7f99", "#f8faf8"], ["#f3f3ee", "#fdfdfa", "#8aa5b1", "#7fa878"], [0, 0]),
  row(10, ["#93b9cc", "#c9dadb", "#fbe3c4"], ["#ffd39a", 0.74, "#b9bfc1", "#949da5"], ["#4a6377", 0.5],
    ["#dcd8c9", "#a9b98a", "#2c7e92", "#faf5ea"], ["#f5f0e9", "#fdf8f0", "#8ea0a9", "#87a06c"], [0, 0.04]),
  row(3.5, ["#86a5bd", "#cdd5d8", "#fdba86"], ["#ffa45e", 0.98, "#bcc0c9", "#9aa1b1"], ["#3f5266", 0.5],
    ["#cfc4b8", "#99a07c", "#3b7486", "#f3dcc2"], ["#f2e9e2", "#f8ede2", "#8b919a", "#7d8459"], [0.18, 0.3]),
  row(-1.6, ["#8ca1b8", "#c3c2c8", "#fba274"], ["#ff8f52", 0.55, "#949cb0", "#6a7389"], ["#35465b", 0.3],
    ["#a3978f", "#767c60", "#3a6478", "#e8c39c"], ["#cbb9ae", "#cfbdb0", "#747f8c", "#626b4e"], [0.5, 0.6]),
  row(-2.9, ["#1d3352", "#375170", "#b97c62"], ["#9fb6dc", 0.16, "#566e8d", "#3a4d68"], ["#16263a", 0.1],
    ["#3a4a5c", "#33483f", "#1b3a50", "#d79c5c"], ["#8390a0", "#76869a", "#5b6e84", "#33493f"], [0.85, 0.9]),
  row(-10, ["#0d1c33", "#16294a", "#31486a"], ["#a9c0e8", 0.2, "#556781", "#34445c"], ["#0b1626", 0.12],
    ["#24344a", "#1d3437", "#0d2136", "#dd9c52"], ["#7d889a", "#6b788c", "#56708c", "#213b3a"], [1, 1]),
];

const mixNumber = (a: number, b: number, t: number) => a + (b - a) * t;

/** A colour between two others (t = 0 gives a, t = 1 gives b). */
export const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  mixNumber(a[0], b[0], t),
  mixNumber(a[1], b[1], t),
  mixNumber(a[2], b[2], t),
];

function mixRows(a: Colours, b: Colours, t: number): Colours {
  const colour = (k: { [K in keyof Colours]: Colours[K] extends Rgb ? K : never }[keyof Colours]) =>
    mix(a[k], b[k], t);
  return {
    skyTop: colour("skyTop"),
    skyMid: colour("skyMid"),
    horizon: colour("horizon"),
    sun: colour("sun"),
    sunI: mixNumber(a.sunI, b.sunI, t),
    amb: colour("amb"),
    low: colour("low"),
    shade: colour("shade"),
    shadeA: mixNumber(a.shadeA, b.shadeA, t),
    land: colour("land"),
    park: colour("park"),
    water: colour("water"),
    road: colour("road"),
    wall: colour("wall"),
    roof: colour("roof"),
    dome: colour("dome"),
    tree: colour("tree"),
    lamps: mixNumber(a.lamps, b.lamps, t),
    windows: mixNumber(a.windows, b.windows, t),
  };
}

/** Every colour of the scene for a height of the sun in degrees. */
export function colours(alt: number): Colours {
  if (alt >= ROWS[0].at) return ROWS[0].c;
  for (let i = 1; i < ROWS.length; i++) {
    const high = ROWS[i - 1];
    const low = ROWS[i];
    if (alt >= low.at) return mixRows(high.c, low.c, (high.at - alt) / (high.at - low.at));
  }
  return ROWS[ROWS.length - 1].c;
}

/** A colour for a stylesheet or a map style. */
export const css = (c: Rgb, alpha = 1) =>
  `rgba(${c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255)).join(",")},${+alpha.toFixed(3)})`;

/** From here on the letters on the map are light. */
export const isDark = (alt: number) => alt < -2.2;
