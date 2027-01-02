/** What this device can do. */

const KEY = "parleyway-3d";

/** Tests draw without a graphics card: localStorage["parleyway-3d"] = "force". */
export function forced(): boolean {
  try {
    return localStorage.getItem(KEY) === "force";
  } catch {
    return false; // the browser keeps no data for this page
  }
}

/** WebGL 2 on a real graphics card. Software would show one picture in a second. */
export function canDraw(): boolean {
  const gl = document.createElement("canvas").getContext("webgl2", { failIfMajorPerformanceCaveat: !forced() });
  if (!gl) return false;
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  gl.getExtension("WEBGL_lose_context")?.loseContext(); // browsers allow only a few at a time
  return forced() || !/swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
}

export const isPhone = () => window.matchMedia("(max-width: 700px)").matches;

const ENOUGH = 40; // pictures for one answer
const LONG_ENOUGH = 1500; // or milliseconds: a very slow device would need half a minute for 40 pictures
const WARM_UP = 5;

/** Watches the time between pictures while the camera moves. */
export class Pace {
  private last = 0;
  private wasMoving = false;
  private times: number[] = [];
  private sum = 0;
  private skip = WARM_UP;

  /** Gives the median after 40 pictures or a second and a half of movement, otherwise null. */
  picture(moving: boolean): number | null {
    const now = performance.now();
    const time = now - this.last;
    // Only time between two pictures of one movement counts: at rest nothing is drawn, and that is not slow
    const counts = moving && this.wasMoving;
    this.last = now;
    this.wasMoving = moving;
    if (!counts) return null;
    if (this.skip > 0) {
      this.skip = time > 100 ? 0 : this.skip - 1;
      return null;
    }
    this.times.push(time);
    // One very long gap (the tab was hidden) must not fill the time alone
    this.sum += Math.min(time, 500);
    const n = this.times.length;
    if (n < ENOUGH && (n < 4 || this.sum < LONG_ENOUGH)) return null;
    const median = this.times.sort((a, b) => a - b)[(n - 1) >> 1];
    this.times = [];
    this.sum = 0;
    return median;
  }

  /** After a change the first pictures are always slow. */
  again() {
    this.times = [];
    this.sum = 0;
    this.skip = WARM_UP;
  }
}
