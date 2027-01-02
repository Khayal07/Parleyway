"""Lodging bases, arrival/departure days and transfers: plain deterministic code, no LLM.

- plan_bases: one hotel at the centroid of all stops; a second one only when the stops form
  two clusters more than SPLIT_MIN_KM apart and each stay gets at least MIN_NIGHTS nights.
- simulate_day: the timeline of one day (hotel → stops → hotel, plus arrival / hotel change /
  departure events). Logistics, the planner and fit_days all use it, so they agree.
- fit_days: keeps the arrival and departure days light and moves what does not fit.
"""

from dataclasses import dataclass, field
from datetime import date, timedelta
from itertools import zip_longest
from math import ceil

from ..llm.prompts import AIRPORT_BEFORE_MIN, EARLY_AIRPORT, LATE_ARRIVAL
from .base import MAX_ITEMS_PER_DAY
from .logistics import _coords, haversine_km, travel_minutes

SPLIT_MIN_KM = 10.0
HOTEL_MAX_KM = 5.0        # a named hotel farther from the base than this is the wrong area
HOTEL_NEAR_KM = 2.0       # closer than this, the price matters more than the way
HOTELS_OFFERED = 14       # names in a prompt
MIN_NIGHTS = 2
KMEANS_ITERS = 10

DEFAULT_ARRIVAL = "10:00"
DEFAULT_DEPARTURE = "20:00"

DAY_START_MIN = 9 * 60 + 30
DAY_END_MIN = 21 * 60 + 30
NIGHTLIFE_FROM_MIN = 19 * 60
NIGHT_END_MIN = 24 * 60   # a day that ends in a bar or a club
EVENING_END_MIN = 22 * 60 + 30  # back at the hotel after another evening stop
BREAK_MIN = 60            # free time before the evening
ITEM_GAP_MIN = 20
DEFAULT_TRAVEL_MIN = 30
DEPLANE_MIN = 45          # landing → out of the airport
SETTLE_MIN = 30           # check-in or bag drop at the hotel
CHECK_IN_FROM_MIN = 14 * 60
DEFAULT_TRANSFER_MIN = 45  # airport ↔ hotel when the airport is not known
CHECK_OUT_MIN = 20
BAG_PICKUP_MIN = 15
ARRIVAL_RADIUS_KM = 3.0
EDGE_DAY_MAX_ITEMS = 2
PEOPLE_PER_TAXI = 4
# Airport and hotel-change transfers go by car, not at the in-city 25 km/h pace
DRIVE_KMH = 45
DRIVE_OVERHEAD_MIN = 15
TAXI_FLAG_KM = 2          # flag fall, expressed as extra kilometres


def to_min(hhmm: str) -> int:
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def fmt(minutes: int) -> str:
    return f"{(minutes // 60) % 24:02d}:{minutes % 60:02d}"


LATE_ARRIVAL_MIN = to_min(LATE_ARRIVAL)


def resolve_times(arrival: str | None, departure: str | None, num_days: int) -> dict:
    """Flight times to plan with. Multi-day trips fall back to defaults (and say so);
    a one-day trip without times stays a plain city day."""
    if num_days <= 1:
        return {"arrival": arrival, "departure": departure,
                "assumed": {"arrival": False, "departure": False}}
    return {
        "arrival": arrival or DEFAULT_ARRIVAL,
        "departure": departure or DEFAULT_DEPARTURE,
        "assumed": {"arrival": arrival is None, "departure": departure is None},
    }


def has_free_time(times: dict, num_days: int) -> bool:
    """False when the flights leave no day for sightseeing: a late landing, an early flight and
    nothing in between."""
    free = set(range(1, num_days + 1))
    if times["arrival"] and to_min(times["arrival"]) >= LATE_ARRIVAL_MIN:
        free.discard(1)
    if times["departure"] and to_min(times["departure"]) - AIRPORT_BEFORE_MIN <= to_min(EARLY_AIRPORT):
        free.discard(num_days)
    return bool(free)


def centroid(points: list[tuple[float, float]]) -> tuple[float, float] | None:
    if not points:
        return None
    return (sum(p[0] for p in points) / len(points), sum(p[1] for p in points) / len(points))


def _nearer(point: tuple[float, float], centres: list[tuple[float, float]]) -> int:
    return 0 if haversine_km(point, centres[0]) <= haversine_km(point, centres[1]) else 1


def two_means(points: list[tuple[float, float]]) -> tuple[list[tuple[float, float]], list[int]]:
    """Deterministic 2-means: starts from the two points farthest apart."""
    best, seeds = -1.0, (0, 1)
    for i in range(len(points)):
        for j in range(i + 1, len(points)):
            dist = haversine_km(points[i], points[j])
            if dist > best:
                best, seeds = dist, (i, j)
    centres = [points[seeds[0]], points[seeds[1]]]
    labels: list[int] = []
    for _ in range(KMEANS_ITERS):
        new = [_nearer(p, centres) for p in points]
        if new == labels:
            break
        labels = new
        for k in (0, 1):
            members = [p for p, lab in zip(points, labels) if lab == k]
            if members:
                centres[k] = centroid(members)
    return centres, labels


def _day_points(day: dict) -> list[tuple[float, float]]:
    return [c for c in (_coords(i) for i in day["items"]) if c]


def _cluster_of(day: dict, centres: list[tuple[float, float]]) -> int | None:
    """The cluster most of the day's stops belong to; None for a day without located stops."""
    points = _day_points(day)
    if not points:
        return None
    votes = [_nearer(p, centres) for p in points]
    if votes.count(0) == votes.count(1):
        return _nearer(centroid(points), centres)
    return 0 if votes.count(0) > votes.count(1) else 1


def _two_stays(days: list[dict], labels: list[int | None], first: int) -> tuple[list[dict], list[dict]] | None:
    """Days of the `first` cluster, then the others; None when two hotels would not be worth it."""
    groups: tuple[list[dict], list[dict]] = ([], [])
    for d, label in zip(days, labels):
        if label is None:
            # No stops: an empty last day (early flight) stays last, the others join the first hotel
            label = 1 - first if d is days[-1] else first
        groups[0 if label == first else 1].append(d)
    # Two nights somewhere for a single day of sights is not worth packing
    if any(sum(1 for d in group if _day_points(d)) < MIN_NIGHTS for group in groups):
        return None
    # The first hotel covers every night until the second one's first morning
    nights = len(groups[0])
    return groups if nights >= MIN_NIGHTS and len(days) - 1 - nights >= MIN_NIGHTS else None


def plan_bases(
    days: list[dict], num_days: int, center: tuple[float, float] | None, airport: dict | None = None
) -> tuple[list[dict], list[dict]]:
    """(days in visiting order, renumbered 1..N; bases [{lat, lon, from_day, to_day}])."""
    all_points = [p for d in days for p in _day_points(d)]
    single_centre = centroid(all_points) or center
    single = [{
        "lat": single_centre[0] if single_centre else None,
        "lon": single_centre[1] if single_centre else None,
        "from_day": 1, "to_day": num_days,
    }]
    if num_days - 1 < 2 * MIN_NIGHTS or len(all_points) < 2:
        return days, single

    centres, _ = two_means(all_points)
    if haversine_km(centres[0], centres[1]) <= SPLIT_MIN_KM:
        return days, single

    labels = [_cluster_of(d, centres) for d in days]
    if airport is not None:
        # The base nearer the airport preferably goes last: the departure day is easier from there
        preferred = 1 - _nearer((airport["lat"], airport["lon"]), centres)
    else:
        preferred = 0 if labels.count(0) >= labels.count(1) else 1
    stays = _two_stays(days, labels, preferred) or _two_stays(days, labels, 1 - preferred)
    if stays is None:
        return days, single

    first_days, second_days = stays
    k_a = len(first_days)
    ordered = [{**d, "day": n} for n, d in enumerate(first_days + second_days, start=1)]
    bases = []
    for group, start, end in ((first_days, 1, k_a), (second_days, k_a + 1, num_days)):
        c = centroid([p for d in group for p in _day_points(d)])
        bases.append({"lat": c[0], "lon": c[1], "from_day": start, "to_day": end})
    return ordered, bases


def pick_hotel(base: dict, hotels: list[dict]) -> dict:
    """The named hotel closest to the base centre; without one nearby, an unnamed spot at the centre."""
    if base.get("lat") is None:
        return {"name": None, "lat": None, "lon": None}
    centre = (base["lat"], base["lon"])

    def distance(h: dict) -> float:
        return haversine_km(centre, (h["lat"], h["lon"]))

    h = min(hotels, key=distance, default=None)
    if h is not None and distance(h) <= HOTEL_MAX_KM:
        return {"name": h["name"], "lat": h["lat"], "lon": h["lon"]}
    return {"name": None, "lat": round(base["lat"], 6), "lon": round(base["lon"], 6)}


def hotel_candidates(
    hotels: list[dict], centre: tuple[float, float], skip: dict | set = frozenset(), count: int = HOTELS_OFFERED,
    cheap: bool = False,
) -> list[dict]:
    """Real hotels to offer the Interest Agent, [{..., km}]: simple and better places in turns, the
    closest first, so there is a choice of prices. `cheap` starts with the simple ones and leaves out
    four stars and more."""
    near = [{**h, "km": round(haversine_km(centre, (h["lat"], h["lon"])), 1)} for h in hotels]
    near = sorted(
        (h for h in near if h["km"] <= HOTEL_MAX_KM and h["name"].casefold() not in skip
         and not (cheap and (h.get("stars") or 0) >= 4)),
        key=lambda h: h["km"],
    )
    simple = [h for h in near if h.get("kind") in ("hostel", "guest_house") or (h.get("stars") or 9) <= 2]
    better = [h for h in near if h not in simple]
    pairs = zip_longest(simple, better) if cheap else zip_longest(better, simple)
    turns = [h for pair in pairs for h in pair if h is not None]
    return turns[:count]


def choose_hotel(
    base: dict, hotels: list[dict], nightly: float | None, quotes: dict[str, float], limit: float | None
) -> tuple[dict, float | None]:
    """(hotel, its nightly estimate). Among the hotels the Interest Agent named with a price: the
    first one that is close and costs no more than `limit`, otherwise the cheapest. Without one in
    this area: the closest hotel at the city's typical price."""
    if base.get("lat") is not None:
        centre = (base["lat"], base["lon"])
        known = []
        for order, (name, price) in enumerate(quotes.items()):
            h = next((h for h in hotels if h["name"].casefold() == name), None)
            dist = haversine_km(centre, (h["lat"], h["lon"])) if h else HOTEL_MAX_KM + 1
            if dist <= HOTEL_MAX_KM:
                known.append((int(dist / HOTEL_NEAR_KM), order, price, h))
        if known:
            fitting = [k for k in known if limit is None or k[2] <= limit]
            _, _, price, h = min(fitting, key=lambda k: k[:2]) if fitting else min(known, key=lambda k: k[2])
            return {"name": h["name"], "lat": h["lat"], "lon": h["lon"]}, price
    hotel = pick_hotel(base, hotels)
    return hotel, quotes.get((hotel["name"] or "").casefold(), nightly)


def build_stays(
    bases: list[dict], hotels: list[dict], start: date, num_days: int, nightly: float | None, rooms: int,
    quotes: dict[str, float] | None = None, limit: float | None = None,
) -> list[dict]:
    """One stay per base. Base A's nights end the morning base B's first day starts."""
    stays = []
    for idx, b in enumerate(bases):
        last = idx == len(bases) - 1
        check_in = start + timedelta(days=b["from_day"] - 1)
        check_out = start + timedelta(days=(num_days - 1) if last else b["to_day"])
        nights = (check_out - check_in).days
        if nights <= 0:
            continue
        hotel, price = choose_hotel(b, hotels, nightly, quotes or {}, limit)
        total = round((price or 0) * nights * rooms, 2)
        stays.append({
            **hotel,
            "from_day": b["from_day"], "to_day": b["to_day"],
            "nights": nights, "check_in": str(check_in), "check_out": str(check_out),
            "nightly_est": round(price, 2) if price else None, "total": total,
        })
    return stays


def drive_minutes(km: float) -> int:
    """Car ride: 15 min to get going (loading bags, traffic) + the distance at 45 km/h."""
    return round(DRIVE_OVERHEAD_MIN + km / DRIVE_KMH * 60)


def transfer(
    a: tuple[float, float], b: tuple[float, float], per_km: float | None, travelers: int
) -> dict:
    raw_km = haversine_km(a, b)
    km = round(raw_km, 1)
    cars = ceil(travelers / PEOPLE_PER_TAXI)
    cost = round(per_km * (km + TAXI_FLAG_KM) * cars, 2) if per_km else None
    return {"km": km, "minutes": drive_minutes(raw_km), "cost_est": cost}


def _pt(obj: dict | None) -> tuple[float, float] | None:
    if obj and obj.get("lat") is not None and obj.get("lon") is not None:
        return (obj["lat"], obj["lon"])
    return None


def build_transfers(
    stays: list[dict], airport: dict | None, center: tuple[float, float] | None,
    times: dict, per_km: float | None, travelers: int, num_days: int,
) -> list[dict]:
    """Airport → first hotel, hotel → hotel on a change day, last hotel → airport."""
    ap = _pt(airport)
    first = _pt(stays[0]) if stays else (center if num_days == 1 else None)
    last = _pt(stays[-1]) if stays else (center if num_days == 1 else None)
    first_type = "hotel" if stays else "center"
    out = []
    if ap and first and times.get("arrival"):
        out.append({
            "kind": "arrival", "day": 1, "from": airport["name"], "from_type": "airport",
            "to": stays[0]["name"] if stays else None, "to_type": first_type,
            **transfer(ap, first, per_km, travelers),
        })
    for prev, cur in zip(stays, stays[1:]):
        a, b = _pt(prev), _pt(cur)
        if a and b:
            out.append({
                "kind": "hotel_change", "day": cur["from_day"], "from": prev["name"], "from_type": "hotel",
                "to": cur["name"], "to_type": "hotel", **transfer(a, b, per_km, travelers),
            })
    if ap and last and times.get("departure"):
        out.append({
            "kind": "departure", "day": num_days, "from": stays[-1]["name"] if stays else None,
            "from_type": first_type, "to": airport["name"], "to_type": "airport",
            **transfer(last, ap, per_km, travelers),
        })
    return out


# --- Day timeline ---------------------------------------------------------------------------

@dataclass
class Context:
    """Everything a day's timeline needs, read from the v2 lodging block."""

    num_days: int
    arrival: int | None
    departure: int | None
    airport: dict | None
    stays: list[dict]
    transfers: list[dict]
    center: tuple[float, float] | None

    def stay_index(self, day_no: int) -> int | None:
        for idx, s in enumerate(self.stays):
            if s["from_day"] <= day_no <= s["to_day"]:
                return idx
        return None

    def transfer_for(self, kind: str, day_no: int) -> dict | None:
        return next((t for t in self.transfers if t["kind"] == kind and t["day"] == day_no), None)

    def anchor(self, day_no: int) -> tuple[float, float] | None:
        idx = self.stay_index(day_no)
        if idx is not None:
            return _pt(self.stays[idx])
        if self.num_days == 1 and (self.arrival is not None or self.departure is not None):
            return self.center
        return None


def flights(times: dict, num_days: int) -> Context:
    """Only the flight times, for questions that come before the hotels are known."""
    return Context(
        num_days=num_days,
        arrival=to_min(times["arrival"]) if times["arrival"] else None,
        departure=to_min(times["departure"]) if times["departure"] else None,
        airport=None, stays=[], transfers=[], center=None,
    )


def context(lodging: dict | None, num_days: int) -> Context | None:
    """None for old itineraries (no 'stays'): they keep the old 09:30 schedule."""
    if not lodging or "stays" not in lodging:
        return None
    arr, dep = lodging.get("arrival"), lodging.get("departure")
    c = lodging.get("center")
    return Context(
        num_days=num_days,
        arrival=to_min(arr) if arr else None,
        departure=to_min(dep) if dep else None,
        airport=lodging.get("airport"),
        stays=lodging.get("stays") or [],
        transfers=lodging.get("transfers") or [],
        center=_pt(c),
    )


@dataclass
class Timeline:
    items: list[dict]                      # in visiting order
    starts: list[int]                      # start minute of each item
    events: list[dict] = field(default_factory=list)
    end: int = 0                           # when the day's plan is over
    limit: int = DAY_END_MIN               # latest allowed end
    travel_min: int = 0
    active_min: int = 0
    base: int | None = None

    @property
    def fits(self) -> bool:
        return self.end <= self.limit


def _event(kind: str, at: str, minute: int, transfer_: dict | None = None, **extra) -> dict:
    """Timeline entry. A flight soon after midnight means leaving the evening before (minute < 0)."""
    event = {"kind": kind, "at": at, "time": fmt(minute), **extra}
    if minute < 0:
        event["previous_day"] = True
    if transfer_:
        event.update({k: transfer_[k] for k in ("from", "from_type", "to", "to_type", "km", "minutes", "cost_est")})
    return event


def _leave_for_airport(ctx: Context, day_no: int) -> int:
    """When to leave the hotel (or the centre) to be at the airport AIRPORT_BEFORE_MIN early."""
    drive = ctx.transfer_for("departure", day_no)
    return ctx.departure - AIRPORT_BEFORE_MIN - (drive["minutes"] if drive else DEFAULT_TRANSFER_MIN)


def _settle_in(tl: Timeline, t: int, hotel: str | None) -> int:
    """Check-in, or just a bag drop when the room is not ready yet."""
    tl.events.append(_event("bag_drop" if t < CHECK_IN_FROM_MIN else "check_in", "start", t, place=hotel))
    return t + SETTLE_MIN


def _start_of_day(ctx: Context, day_no: int, tl: Timeline, is_last: bool) -> int:
    """Adds the morning events (landing, check-in, hotel change, check-out) and returns the
    minute sightseeing can start."""
    has_hotel = tl.base is not None
    hotel = ctx.stays[tl.base]["name"] if has_hotel else None

    if day_no == 1 and ctx.arrival is not None:
        ride = ctx.transfer_for("arrival", 1)
        tl.events.append(_event("arrival", "start", ctx.arrival, ride))
        t = ctx.arrival + DEPLANE_MIN + (ride["minutes"] if ride else DEFAULT_TRANSFER_MIN)
        tl.travel_min += ride["minutes"] if ride else 0
        if has_hotel:
            t = _settle_in(tl, t, hotel)
        t = max(t, DAY_START_MIN)
        if ctx.arrival >= LATE_ARRIVAL_MIN:
            tl.limit = t  # late arrival: no sightseeing
        return t

    if has_hotel and tl.base > 0 and ctx.stays[tl.base]["from_day"] == day_no:
        t = DAY_START_MIN
        tl.events.append(_event("check_out", "start", t, place=ctx.stays[tl.base - 1]["name"], bags_stored=False))
        t += CHECK_OUT_MIN
        ride = ctx.transfer_for("hotel_change", day_no)
        tl.events.append(_event("hotel_change", "start", t, ride))
        if ride:
            t += ride["minutes"]
            tl.travel_min += ride["minutes"]
        return _settle_in(tl, t, hotel)

    if is_last:
        leave = _leave_for_airport(ctx, day_no)
        if not has_hotel:
            return min(DAY_START_MIN, leave)
        t = min(DAY_START_MIN, leave - BAG_PICKUP_MIN - CHECK_OUT_MIN)  # early flight: early check-out
        tl.events.append(_event("check_out", "start", t, place=hotel, bags_stored=True))
        return t + CHECK_OUT_MIN

    return DAY_START_MIN


def _end_of_last_day(ctx: Context, day_no: int, tl: Timeline) -> None:
    """Adds the bag pickup and the ride to the airport after the last stop."""
    tl.limit = _leave_for_airport(ctx, day_no)
    if tl.base is not None:
        pickup = max(tl.limit - BAG_PICKUP_MIN, tl.end)
        tl.events.append(_event("bag_pickup", "end", pickup, place=ctx.stays[tl.base]["name"]))
        tl.end = pickup + BAG_PICKUP_MIN
    leave = max(tl.limit, tl.end)
    ride = ctx.transfer_for("departure", day_no)
    event = _event("departure", "end", leave, ride, flight=fmt(ctx.departure))
    if ride:
        tl.travel_min += ride["minutes"]
        event["airport_by"] = fmt(leave + ride["minutes"])
    tl.events.append(event)


def _start_evening(
    tl: Timeline, item: dict, t: int, prev: tuple[float, float] | None, anchor: tuple[float, float] | None,
    hotel: str | None, first: bool,
) -> tuple[int, int]:
    """(start of the evening stop, minutes on the way). The travellers go back to the hotel, have a
    break there and leave in time; when nothing comes before it, the day simply starts with it."""
    c, back = _coords(item), 0
    if not first:
        if anchor:
            back = travel_minutes(prev, anchor) if prev else 0
            t += back
            prev = anchor
        rest = t
        t += BREAK_MIN
    leg = travel_minutes(prev, c) if (prev and c) else 0
    start = max(to_min(item["evening"]["from"]), t + leg)
    start += -start % 5  # nobody meets at 18:13
    if not first:
        tl.events.append(_event("free_time", "evening", rest, until=fmt(start - leg), place=hotel))
    return start, back + leg


def simulate_day(ctx: Context | None, day_no: int, items: list[dict]) -> Timeline:
    """Timeline of one day. Without a context: the old 09:30 day, no hotel."""
    ordered = sorted(items, key=lambda i: (bool(i.get("evening")), i["category"] == "nightlife"))
    tl = Timeline(items=ordered, starts=[])
    if ordered and ordered[-1]["category"] == "nightlife":
        tl.limit = NIGHT_END_MIN
    elif ordered and ordered[-1].get("evening"):
        tl.limit = EVENING_END_MIN
    t, anchor = DAY_START_MIN, None
    last_day = ctx is not None and day_no == ctx.num_days and ctx.departure is not None
    if ctx is not None:
        tl.base = ctx.stay_index(day_no)
        anchor = ctx.anchor(day_no)
        t = _start_of_day(ctx, day_no, tl, last_day)

    # Stops: from the hotel (or the city centre) and back again
    prev = anchor
    for idx, item in enumerate(ordered):
        c = _coords(item)
        if item.get("evening") and not (idx and ordered[idx - 1].get("evening")):
            hotel = ctx.stays[tl.base]["name"] if tl.base is not None else None
            start, leg = _start_evening(tl, item, t, prev, anchor, hotel, first=idx == 0)
            t = start - leg
        elif idx == 0:
            leg = travel_minutes(anchor, c) if (anchor and c) else 0
        else:
            leg = travel_minutes(prev, c) if (prev and c) else DEFAULT_TRAVEL_MIN
            t += ITEM_GAP_MIN
        t += leg
        if item["category"] == "nightlife":
            t = max(t, NIGHTLIFE_FROM_MIN)
        tl.travel_min += leg
        tl.starts.append(t)
        t += item["duration_min"]
        tl.active_min += item["duration_min"]
        prev = c if c else prev
    if ordered and anchor and prev:
        back = travel_minutes(prev, anchor)
        t += back
        tl.travel_min += back
    tl.end = t

    if last_day:
        _end_of_last_day(ctx, day_no, tl)
    return tl


def window_warning(ctx: Context | None, day_no: int, tl: Timeline) -> str | None:
    """'departure' when the last day runs past the time to leave for the airport, 'arrival' when
    day 1 no longer fits after landing; None otherwise. Used after manual edits, which are
    never blocked."""
    if ctx is None or tl.fits:
        return None
    if day_no == ctx.num_days and ctx.departure is not None:
        return "departure"
    if day_no == 1 and ctx.arrival is not None:
        return "arrival"
    return None


# --- Arrival / departure day fitting --------------------------------------------------------

def _dist(a, b) -> float:
    return haversine_km(a, b) if (a and b) else float("inf")


def _keep(ctx: Context, day_no: int, candidates: list[dict], cap: int) -> list[dict]:
    kept: list[dict] = []
    for item in candidates:
        if len(kept) >= cap:
            break
        if simulate_day(ctx, day_no, kept + [item]).fits:
            kept.append(item)
    return kept


def _edge_cap(ctx: Context, day_no: int) -> int | None:
    """Most stops an arrival or departure day may keep; None for a normal day."""
    if ctx.num_days == 1:
        return None if ctx.arrival is None and ctx.departure is None else MAX_ITEMS_PER_DAY
    if day_no == 1 and ctx.arrival is not None:
        return 0 if ctx.arrival >= LATE_ARRIVAL_MIN else EDGE_DAY_MAX_ITEMS
    if day_no == ctx.num_days and ctx.departure is not None:
        return EDGE_DAY_MAX_ITEMS
    return None


def _edge_candidates(ctx: Context, day: dict) -> list[dict]:
    """Stops worth keeping on an arrival or departure day, best first: must-visit, then nearest."""
    anchor = ctx.anchor(day["day"])
    ranked = sorted(
        day["items"], key=lambda i: (not i.get("must_visit"), _dist(anchor, _coords(i)) if anchor else 0)
    )
    if day["day"] == 1 and ctx.num_days > 1 and anchor:
        # After landing only the hotel's neighbourhood; an unknown location gets the benefit of the doubt
        ranked = [i for i in ranked if not _coords(i) or _dist(anchor, _coords(i)) <= ARRIVAL_RADIUS_KM]
    return ranked


def fit_days(days: list[dict], ctx: Context) -> tuple[list[dict], list[dict], list[str]]:
    """(days, moved [{name, from_day, to_day}], dropped names).

    Day 1 keeps at most 2 light stops near the hotel (none after a late arrival); the last day
    keeps at most 2 stops close to the hotel. The rest moves to a middle day of the same base,
    stays where it was if there is time after all, or is dropped.
    """
    new_days = [{**d, "items": list(d["items"])} for d in days]
    overflow: list[tuple[dict, dict]] = []
    for day in new_days:
        cap = _edge_cap(ctx, day["day"])
        if cap is None:
            continue
        kept = {id(i) for i in _keep(ctx, day["day"], _edge_candidates(ctx, day), cap)}
        overflow.extend((day, i) for i in day["items"] if id(i) not in kept)
        day["items"] = [i for i in day["items"] if id(i) in kept]

    moved, dropped = [], []
    middle = [day for day in new_days if 1 < day["day"] < ctx.num_days]
    for home, item in sorted(overflow, key=lambda o: not o[1].get("must_visit")):
        c = _coords(item)
        base = ctx.stay_index(home["day"])

        def rank(day: dict):
            same_base = ctx.stay_index(day["day"]) == base
            centre = centroid(_day_points(day))
            # Same base first, then the day whose stops are nearest; days without a known
            # centre come after those, the emptiest first
            known = c is not None and centre is not None
            return (0 if same_base else 1, 0 if known else 1, _dist(c, centre) if known else len(day["items"]))

        for target in [*sorted(middle, key=rank), home]:
            cap = _edge_cap(ctx, target["day"])
            if len(target["items"]) >= (MAX_ITEMS_PER_DAY if cap is None else cap):
                continue
            if simulate_day(ctx, target["day"], target["items"] + [item]).fits:
                target["items"].append(item)
                if target is not home:
                    moved.append({"name": item["name"], "from_day": home["day"], "to_day": target["day"]})
                break
        else:
            dropped.append(item["name"])
    return new_days, moved, dropped
