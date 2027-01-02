/** A finished plan as a book of days: what happens when, where the traveller is at any minute, and
 * which ways they take. The timetable, the clock, the route playback and the map all read from it. */
import type { Translation } from "../i18n";
import type { LatLon, SceneLeg } from "../scene/types";
import type { DayEvent, Itinerary, ItineraryItem } from "../types";
import { fill, hotelPoint, isV2, placeLabel, stayForDay } from "./lodging";

export interface Row {
  id: string;
  start: number; // minutes after midnight
  end: number;
  title: string;
  note: string;
  cost: number | null;
  /** The price is for one person; the other prices are for the whole group. */
  each: boolean;
  /** A stop, with its place on the map when it has one. Everything else is a fixed step. */
  item?: ItineraryItem;
  event?: DayEvent["kind"];
  /** This step happens the evening before. */
  dayBefore?: boolean;
  place: string | null; // id of the column on the map
}

/** A way between two places and the time it takes. */
export interface Way extends Pick<SceneLeg, "id" | "from" | "to" | "kind"> {
  start: number;
  end: number;
  place: string; // where it leads
}

export interface DayPage {
  day: number;
  date: string;
  rows: Row[];
  ways: Way[];
}

export interface Moment {
  day: number;
  t: number;
}

export interface Now {
  row?: Row;
  next?: Row;
  way?: Way;
  k: number; // how far along the way, 0..1
  place: string | null;
}

const DAY = 24 * 60;
const RIDE_KM = 3; // nobody walks further than this between two stops

export const minutes = (time: string): number => {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
};

/** 825 -> "13:45". */
export const clock = (t: number): string => {
  const m = Math.round(t) % DAY;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

export const stopPlace = (day: number, name: string) => `${day}::${name}`;

/** One column per hotel, however many days it is used. */
export function hotelPlace(lodging: Itinerary["lodging"], day: number): string {
  const stay = stayForDay(lodging, day);
  return `hotel-${stay && isV2(lodging) ? lodging.stays.indexOf(stay) : 0}`;
}

export function pointOf(item: Pick<ItineraryItem, "lat" | "lon">): LatLon | null {
  return item.lat != null && item.lon != null ? [item.lat, item.lon] : null;
}

export function km([lat1, lon1]: LatLon, [lat2, lon2]: LatLon): number {
  const rad = Math.PI / 180;
  const a =
    Math.sin(((lat2 - lat1) * rad) / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

/** About 4 km/h through streets that are not straight; further than RIDE_KM somebody drives. */
function travelMinutes(distance: number): number {
  return Math.max(3, distance > RIDE_KM ? 10 + distance * 3 : distance * 1.3 * 15);
}

export const wayKind = (from: LatLon, to: LatLon): Way["kind"] => (km(from, to) > RIDE_KM ? "ride" : "walk");

/** The same way keeps its id while the plan around it changes, so the map does not draw it again. */
export const wayId = (day: number, from: LatLon, to: LatLon) => `${day}:${from.join()}>${to.join()}`;

/** "45 min", "2 h", "2 h 30 min". */
export function duration(min: number, t: Translation): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return [h && `${h} ${t.hours}`, (m || !h) && `${m} ${t.minutes}`].filter(Boolean).join(" ");
}

function eventRow(e: DayEvent, id: string, hotel: string, city: string, t: Translation): Row[] {
  const start = minutes(e.time);
  const row = (title: string, note: string, length: number, extra: Partial<Row> = {}): Row => ({
    id,
    start,
    end: start + length,
    title,
    note,
    cost: e.cost_est ?? null,
    each: false,
    event: e.kind,
    dayBefore: e.previous_day,
    place: hotel,
    ...extra,
  });
  const s = t.steps;
  const place = placeLabel(e.place, "hotel", t);
  const from = placeLabel(e.from, e.from_type, t);
  const to = placeLabel(e.to, e.to_type, t);
  const ride = e.minutes ?? 15;
  switch (e.kind) {
    case "arrival":
      return [
        e.from_type
          ? row(fill(s.arrival, { city }), fill(s.arrivalNote, { from, to, min: ride }), ride)
          : row(fill(s.arrivalNoAirport, { city }), "", ride),
      ];
    case "bag_drop":
      return [row(s.bagDrop, place, 15)];
    case "check_in":
      return [row(s.checkIn, place, 15)];
    case "check_out":
      return [row(s.checkOut, e.bags_stored ? `${place}. ${s.bagsStored}` : place, 15)];
    case "bag_pickup":
      return [row(s.bagPickup, place, 15)];
    case "hotel_change":
      return [row(s.hotelChange, fill(s.hotelChangeNote, { to, min: ride }), ride)];
    case "free_time": {
      const until = e.until ?? e.time;
      return [row(t.freeTime, fill(s.freeTimeNote, { place, until }), Math.max(1, minutes(until) - start))];
    }
    case "departure": {
      if (!e.to_type) return [row(s.departureNoAirport, "", ride)];
      const leave = row(s.departure, fill(s.departureNote, { min: ride, by: e.airport_by ?? "—" }), ride);
      if (!e.flight) return [leave];
      const at = minutes(e.flight);
      // After midnight the flight is a step of the next day, but of this page
      const flight = at < start && !e.previous_day ? at + DAY : at;
      return [
        leave,
        { ...leave, id: `${leave.id}-flight`, start: flight, end: flight + 1, title: s.flight, note: to, cost: null },
      ];
    }
  }
}

/** From one place to the next, back to the hotel for a break before the evening, and at the end of the day. */
function waysOf(stops: Row[], hotel: LatLon | null, hotelId: string, day: number, backBy: number | undefined): Way[] {
  const ways: Way[] = [];
  const leg = (from: LatLon, to: LatLon, place: string, end: number, earliest: number) => {
    const start = Math.min(end - 1, Math.max(earliest, end - travelMinutes(km(from, to))));
    ways.push({ id: wayId(day, from, to), from, to, kind: wayKind(from, to), start, end, place });
  };
  let at = hotel;
  let free = 0;
  let evening = false;
  for (const row of stops) {
    const point = pointOf(row.item!);
    if (!point) continue;
    if (row.item!.evening && !evening && hotel && at && at !== hotel) {
      const back = free + travelMinutes(km(at, hotel));
      leg(at, hotel, hotelId, back, free);
      at = hotel;
      free = back;
    }
    evening = !!row.item!.evening;
    if (at) leg(at, point, row.place!, row.start, free);
    at = point;
    free = row.end;
  }
  if (hotel && at && at !== hotel) {
    const home = free + travelMinutes(km(at, hotel));
    leg(at, hotel, hotelId, Math.max(free + 2, backBy ? Math.min(home, backBy) : home), free);
  }
  return ways;
}

export function buildDays(itinerary: Itinerary, city: string, t: Translation): DayPage[] {
  return itinerary.days.map((d) => {
    const hotel = hotelPoint(itinerary.lodging, d.day);
    const hotelId = hotelPlace(itinerary.lodging, d.day);
    let last = 0;
    const stops = d.items.map((item): Row => {
      let start = item.start_time ? minutes(item.start_time) : 0;
      if (item.start_time && start < last) start += DAY; // a long day goes on after midnight
      last = start;
      return {
        id: stopPlace(d.day, item.name),
        start,
        end: start + item.duration_min,
        title: item.name,
        note: duration(item.duration_min, t),
        cost: item.est_cost,
        each: true,
        item,
        place: pointOf(item) ? stopPlace(d.day, item.name) : null,
      };
    });
    const events = (d.events ?? []).map((e, k) => ({ e, rows: eventRow(e, `${d.day}-${k}-${e.kind}`, hotelId, city, t) }));
    const at = (part: DayEvent["at"]) => events.filter(({ e }) => e.at === part).flatMap(({ rows }) => rows);
    const [before, rest, after] = [at("start"), at("evening"), at("end")];
    const daytime = stops.filter((r) => !r.item!.evening);
    const backBy = after.find((r) => !r.dayBefore)?.start;
    return {
      day: d.day,
      date: d.date,
      rows: [...before, ...daytime, ...rest, ...stops.filter((r) => r.item!.evening), ...after],
      ways: waysOf(stops, hotel, hotelId, d.day, backBy),
    };
  });
}

/** What happens at minute t of a day. */
export function momentOf({ rows, ways }: DayPage, t: number): Now {
  const today = rows.filter((r) => !r.dayBefore);
  const row = today.findLast((r) => r.start <= t && t < r.end);
  const next = today.find((r) => r.start > t);
  const way = ways.find((w) => w.start <= t && t < w.end);
  const done = ways.findLast((w) => w.end <= t);
  return {
    row,
    next,
    way: row ? undefined : way,
    k: way ? (t - way.start) / (way.end - way.start) : 0,
    place: row?.place ?? way?.place ?? done?.place ?? today.find((r) => r.place)?.place ?? null,
  };
}

/** The hours on the clock: 9 to 23, and more when the plan needs it. */
export function clockHours(pages: DayPage[]): [from: number, to: number] {
  const rows = pages.flatMap((p) => p.rows.filter((r) => !r.dayBefore));
  const from = Math.min(9 * 60, ...rows.map((r) => r.start));
  const to = Math.max(23 * 60, ...rows.map((r) => Math.min(DAY - 1, r.end)));
  const late = Math.max(0, ...rows.filter((r) => r.item && r.start >= DAY).map((r) => r.end));
  return [Math.floor(from / 60) * 60, late ? Math.ceil(late / 60) * 60 : Math.min(DAY - 1, Math.ceil(to / 60) * 60)];
}

/** Where a day opens: its first stop, or its first step when there is none. */
export function firstMoment(page: DayPage): Moment {
  const today = page.rows.filter((r) => !r.dayBefore);
  return { day: page.day, t: (today.find((r) => r.item) ?? today[0])?.start ?? 12 * 60 };
}

/** During the trip it opens at this minute of this day, otherwise at the beginning. */
export function openingMoment(pages: DayPage[], now = new Date()): Moment | null {
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
  const today = pages.find((p) => p.date === date);
  if (!today) return pages.length > 0 ? firstMoment(pages[0]) : null;
  const [from, to] = clockHours(pages);
  const t = now.getHours() * 60 + now.getMinutes();
  return { day: today.day, t: Math.min(to, Math.max(from, t)) };
}
