import type { Translation } from "../i18n";
import type { DayEvent, Itinerary, Lodging, LodgingV2, PlaceType, Stay } from "../types";

// Plans made before hotel bases keep the old single-estimate shape
export function isV2(lodging: Lodging | null | undefined): lodging is LodgingV2 {
  return !!lodging && "stays" in lodging && Array.isArray(lodging.stays);
}

// Lodging split for the budget gauge: hotel nights vs. airport / hotel-change transfers
export function lodgingParts(lodging: Lodging | null | undefined): { stays: number; transfers: number } {
  if (!lodging) return { stays: 0, transfers: 0 };
  if (isV2(lodging)) return { stays: lodging.stays_total, transfers: lodging.transfers_total };
  return { stays: lodging.total, transfers: 0 };
}

export function stayForDay(lodging: Lodging | null | undefined, day: number): Stay | null {
  if (!isV2(lodging)) return null;
  return lodging.stays.find((s) => s.from_day <= day && day <= s.to_day) ?? null;
}

type LatLon = [number, number];

function stayPoint(s: Stay | undefined): LatLon | null {
  return s && s.lat != null && s.lon != null ? [s.lat, s.lon] : null;
}

export function hotelPoint(lodging: Lodging | null | undefined, day: number): LatLon | null {
  return stayPoint(stayForDay(lodging, day) ?? undefined);
}

/** Where to open the map of a plan whose city was not found: the first place with coordinates. */
export function planCenter({ days, lodging }: Itinerary): LatLon | null {
  for (const d of days) {
    const hotel = hotelPoint(lodging, d.day);
    if (hotel) return hotel;
    const stop = d.items.find((i) => i.lat != null && i.lon != null);
    if (stop) return [stop.lat!, stop.lon!];
  }
  return null;
}

// Straight lines for the airport and hotel-change transfers, tagged with their day
export function transferLines(lodging: Lodging | null | undefined): { day: number; kind: string; points: LatLon[] }[] {
  if (!isV2(lodging)) return [];
  const airport: LatLon | null = lodging.airport ? [lodging.airport.lat, lodging.airport.lon] : null;
  const center: LatLon | null = lodging.center ? [lodging.center.lat, lodging.center.lon] : null;
  const first = stayPoint(lodging.stays[0]) ?? center;
  const last = stayPoint(lodging.stays[lodging.stays.length - 1]) ?? center;
  const lines: { day: number; kind: string; points: LatLon[] }[] = [];
  for (const tr of lodging.transfers) {
    let points: (LatLon | null)[] = [];
    if (tr.kind === "arrival") points = [airport, first];
    else if (tr.kind === "departure") points = [last, airport];
    else {
      const idx = lodging.stays.findIndex((s) => s.from_day === tr.day);
      points = [stayPoint(lodging.stays[idx - 1]), stayPoint(lodging.stays[idx])];
    }
    if (points.every((p) => p != null)) lines.push({ day: tr.day, kind: tr.kind, points: points as LatLon[] });
  }
  return lines;
}

export function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

export function placeLabel(name: string | null | undefined, type: PlaceType | undefined, t: Translation): string {
  if (name) return name;
  if (type === "airport") return t.lodgingUi.airport;
  if (type === "center") return t.lodgingUi.cityCentre;
  return t.lodgingUi.hotelUnknown;
}

// One line of text for a day's fixed step, e.g. "Check-in at Hotel Centro"
export function eventText(e: DayEvent, t: Translation): string {
  const ev = t.lodgingUi.events;
  const place = placeLabel(e.place, "hotel", t);
  switch (e.kind) {
    case "arrival":
      return e.from_type
        ? fill(ev.arrival, { from: placeLabel(e.from, e.from_type, t), to: placeLabel(e.to, e.to_type, t) })
        : ev.arrivalNoAirport;
    case "bag_drop":
      return fill(ev.bag_drop, { place });
    case "check_in":
      return fill(ev.check_in, { place });
    case "check_out":
      return fill(ev.check_out, { place }) + (e.bags_stored ? ` — ${ev.bagsStored}` : "");
    case "hotel_change":
      return fill(ev.hotel_change, {
        from: placeLabel(e.from, "hotel", t),
        to: placeLabel(e.to, "hotel", t),
      });
    case "bag_pickup":
      return fill(ev.bag_pickup, { place });
    case "free_time":
      return fill(ev.free_time, { place, until: e.until ?? "—" });
    case "departure":
      return e.to_type
        ? fill(ev.departure, { to: placeLabel(e.to, e.to_type, t), by: e.airport_by ?? "—", flight: e.flight ?? "—" })
        : fill(ev.departureNoAirport, { flight: e.flight ?? "—" });
  }
}

/** "Hotels (est.): 420 USD, Transfers (est.): 80 USD", or the one line of an older plan. */
export function lodgingTotal(lodging: Lodging, currency: string, t: Translation): string {
  if (!isV2(lodging)) {
    const { nights, rooms, nightly, total } = lodging;
    return `${t.lodging}: ${nights} ${t.nights} × ${rooms} ${t.rooms} × ${nightly} ${currency} = ${total} ${currency}`;
  }
  const hotels = `${t.lodgingUi.hotelsTotal}: ${lodging.stays_total} ${currency}`;
  if (lodging.transfers.length === 0) return hotels;
  return `${hotels}, ${t.lodgingUi.transfersTotal}: ${lodging.transfers_total} ${currency}`;
}

/** Which flight times were not given and had to be assumed, "" when all are known. */
export function assumedTimes(lodging: LodgingV2, t: Translation): string {
  const { assumed, arrival, departure } = lodging;
  return [
    assumed?.arrival && arrival && fill(t.lodgingUi.assumedArrival, { time: arrival }),
    assumed?.departure && departure && fill(t.lodgingUi.assumedDeparture, { time: departure }),
  ]
    .filter(Boolean)
    .join(". ");
}

// "27 km, ~80 min, ~40 USD est." for transfer steps, "" otherwise
export function transferText(e: DayEvent, t: Translation, currency: string): string {
  if (e.km == null || e.minutes == null) return "";
  const parts = [fill(t.lodgingUi.transferInfo, { km: e.km, min: e.minutes })];
  parts.push(e.cost_est != null ? `~${e.cost_est} ${currency} ${t.lodgingUi.est}` : `— ${t.lodgingUi.est}`);
  return parts.join(", ");
}

export const EVENT_ICONS: Record<DayEvent["kind"], string> = {
  arrival: "✈",
  bag_drop: "⌂",
  check_in: "⌂",
  check_out: "⌂",
  hotel_change: "⇄",
  bag_pickup: "⌂",
  free_time: "⌂",
  departure: "✈",
};
