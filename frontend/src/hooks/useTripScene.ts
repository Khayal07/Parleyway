import { useMemo } from "react";
import type { Translation } from "../i18n";
import { hotelPlace, pointOf, stopPlace, wayId, wayKind, type DayPage, type Moment, type Now } from "../lib/daybook";
import { fill, hotelPoint, isV2, placeLabel, transferLines } from "../lib/lodging";
import { money } from "../lib/money";
import type { LatLon, SceneLeg, ScenePlace, SceneView } from "../scene/types";
import type { Itinerary } from "../types";
import type { Talk } from "./useTalk";

interface Picture {
  places: ScenePlace[];
  legs: SceneLeg[];
  view: SceneView;
}

const viewOf = (points: LatLon[], city: LatLon): SceneView =>
  points.length > 0 ? { kind: "all", points } : { kind: "city", at: city };

/** While they argue: the height of a column is the price of the place for one person. */
export function useTalkScene({ stops, hotel, hotelRefused }: Talk, city: LatLon | null, currency: string, t: Translation): Picture {
  return useMemo(() => {
    const dearest = Math.max(1, ...stops.map((s) => s.cost));
    const places = stops.map(
      (s): ScenePlace => ({
        id: s.id,
        at: s.at,
        name: s.name,
        kind: "stop",
        state: s.refused ? "refused" : "normal",
        height: 0.12 + (0.88 * s.cost) / dearest,
        limit: s.target == null ? undefined : Math.min(1, s.target / Math.max(s.target, s.cost)),
        label:
          s.cost === 0
            ? [t.free]
            : [`${money(s.cost)} ${currency}`, s.target != null ? fill(t.atMost, { n: money(s.target) }) : undefined],
      }),
    );
    if (hotel) places.push({ id: "hotel-0", at: hotel, name: t.lodgingUi.hotelUnknown, kind: "hotel", state: hotelRefused ? "refused" : "normal", height: 0.1 });

    const legs: SceneLeg[] = [];
    for (const day of new Set(stops.map((s) => s.day))) {
      const mine = stops.filter((s) => s.day === day);
      const points = [...(hotel ? [{ at: hotel, refused: false }] : []), ...mine, ...(hotel ? [{ at: hotel, refused: false }] : [])];
      points.slice(1).forEach((to, n) => {
        const from = points[n];
        legs.push({
          id: wayId(day, from.at, to.at),
          from: from.at,
          to: to.at,
          kind: wayKind(from.at, to.at),
          state: from.refused || to.refused ? "refused" : "normal",
        });
      });
    }
    return { places, legs, view: viewOf(stops.map((s) => s.at), city ?? [0, 0]) };
  }, [stops, hotel, hotelRefused, city, currency, t]);
}

interface PlanInput {
  itinerary: Itinerary | null;
  /** The cheaper plan of the simulator: what it leaves out sinks into the ground. */
  shown: Itinerary | null;
  pages: DayPage[];
  day: number; // 0 = the whole trip
  moment: Moment | null;
  now: Now | null;
  city: LatLon | null;
}

/** The finished plan: one day stands out, and the stop of this minute most of all. */
export function usePlanScene({ itinerary, shown, pages, day, moment, now, city }: PlanInput, t: Translation): Picture {
  const chosen = now?.row?.item ? now.row.place : null;
  const at = now?.place ?? null;
  const active = moment?.day ?? day; // the day that the clock stands on, also in the view of the whole trip

  return useMemo(() => {
    const places: ScenePlace[] = [];
    const legs: SceneLeg[] = [];
    const seen = new Set<string>(); // old plans can have the same place twice on one day
    const faint = (d: number) => active !== 0 && active !== d;
    const lodging = itinerary?.lodging;

    for (const d of itinerary?.days ?? []) {
      const left = shown?.days.find((s) => s.day === d.day)?.items ?? [];
      for (const item of d.items) {
        const point = pointOf(item);
        const id = stopPlace(d.day, item.name);
        if (!point || seen.has(id)) continue;
        seen.add(id);
        const gone = !left.some((i) => i.name === item.name);
        const state = gone ? "gone" : id === chosen ? "chosen" : faint(d.day) ? "faint" : "normal";
        const time = item.start_time ?? "";
        places.push({
          id,
          at: point,
          name: item.name,
          kind: "stop",
          state,
          height: state === "chosen" ? 1 : 0.42,
          label: state === "faint" || gone ? undefined : [state === "chosen" || active === 0 || !time ? item.name : time],
        });
      }
      const hotel = hotelPoint(lodging, d.day);
      const id = hotelPlace(lodging, d.day);
      if (hotel && !seen.has(id)) {
        seen.add(id);
        const name = isV2(lodging) ? lodging.stays[Number(id.split("-")[1])]?.name : null;
        places.push({ id, at: hotel, name: placeLabel(name, "hotel", t), kind: "hotel", state: "normal", height: 0.42, label: [t.hotel] });
      }
    }
    for (const page of pages) {
      for (const { id, from, to, kind } of page.ways) {
        legs.push({ id, from, to, kind, state: faint(page.day) ? "faint" : "normal" });
      }
    }
    const airport = isV2(lodging) ? lodging.airport : null;
    if (airport) {
      places.push({ id: "airport", at: [airport.lat, airport.lon], name: airport.name, kind: "airport", state: "normal", height: 0.42, label: [t.lodgingUi.airport] });
    }
    for (const line of transferLines(lodging)) {
      legs.push({
        id: `${line.kind}-${line.day}`,
        from: line.points[0],
        to: line.points[1],
        kind: "ride",
        state: faint(line.day) ? "faint" : "normal",
      });
    }

    const here = at && places.find((p) => p.id === at);
    const mine = places.filter((p) => p.kind !== "airport" && p.state !== "gone" && p.state !== "faint").map((p) => p.at);
    return { places, legs, view: here ? { kind: "place", at: here.at } : viewOf(mine, city ?? [0, 0]) };
  }, [itinerary, shown, pages, active, chosen, at, city, t]);
}
