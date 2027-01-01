import tzlookup from "@photostructure/tz-lookup";
import type { LatLon } from "./types";

/** The time zone of a place ("Europe/Rome"), or undefined when it cannot be told. */
export function zoneAt([lat, lon]: LatLon): string | undefined {
  try {
    return tzlookup(lat, lon);
  } catch {
    return undefined; // not a point on the globe
  }
}
