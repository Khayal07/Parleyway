import { useLayoutEffect, useState } from "react";
import { colours, css, isDark, mix, sunAt, zoneOffset } from "../scene/light";
import type { LatLon, Sun } from "../scene/types";
import { zoneAt } from "../scene/zone";

/** Paints the page in the light of the sun: the sky behind the map, and the glass and its letters. */
export function useDaylight(sun: Sun) {
  // Half a degree cannot be seen, and every new colour makes the browser style the whole page again
  const alt = Math.round(sun.alt * 2) / 2;
  useLayoutEffect(() => {
    const c = colours(alt);
    const root = document.documentElement;
    root.classList.toggle("night", isDark(alt));
    root.style.setProperty("--sky", css(mix(c.skyMid, c.horizon, 0.3)));
    root.style.setProperty("--haze", css(c.horizon));
    root.style.setProperty("--ground", css(c.land));
  }, [alt]);
}

/** The colour of the sky over a city at a minute of a day, for the clock under the map. */
export function skyAt(at: LatLon, date: string, minutes: number, zone?: string): string {
  const c = colours(sunAt(at, date, minutes, zone).alt);
  return css(mix(c.skyMid, c.horizon, 0.5));
}

/** The date and the minute of the day that the clocks of a place show now. */
export function nowIn([, lon]: LatLon, zone?: string): { date: string; minutes: number } {
  let offset = lon * 4;
  try {
    if (zone) offset = zoneOffset(zone, Date.now());
  } catch {
    // a zone name this browser does not know
  }
  const wall = new Date(Date.now() + offset * 60_000);
  return { date: wall.toISOString().slice(0, 10), minutes: wall.getUTCHours() * 60 + wall.getUTCMinutes() };
}

export { sunAt, zoneAt };

const DUSK: Sun = { alt: 3.5, az: 240 };
const NIGHT: Sun = { alt: -12, az: 300 };

/** The light of the screens without a trip: a low sun, and after dark the city at night. */
export function useEvening(): { sun: Sun; name: "dusk" | "night" } {
  const [night] = useState(() => {
    const hour = new Date().getHours();
    return hour >= 20 || hour < 6;
  });
  return night ? { sun: NIGHT, name: "night" } : { sun: DUSK, name: "dusk" };
}
