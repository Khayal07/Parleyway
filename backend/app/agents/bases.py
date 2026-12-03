"""Lodging bases, arrival/departure days and transfers: plain deterministic code, no LLM.

- plan_bases: one hotel at the centroid of all stops; a second one only when the stops form
  two clusters more than SPLIT_MIN_KM apart and each stay gets at least MIN_NIGHTS nights.
- simulate_day: the timeline of one day (hotel → stops → hotel, plus arrival / hotel change /
  departure events). Logistics, the planner and fit_days all use it, so they agree.
- fit_days: keeps the arrival and departure days light and moves what does not fit.
"""

from datetime import date, timedelta

from .logistics import _coords, haversine_km

SPLIT_MIN_KM = 10.0
MIN_NIGHTS = 2
KMEANS_ITERS = 10

DEFAULT_ARRIVAL = "10:00"
DEFAULT_DEPARTURE = "20:00"

DAY_START_MIN = 9 * 60 + 30
DAY_END_MIN = 21 * 60 + 30
ITEM_GAP_MIN = 20
DEFAULT_TRAVEL_MIN = 30
DEPLANE_MIN = 45          # landing → out of the airport
SETTLE_MIN = 30           # check-in or bag drop at the hotel
CHECK_IN_FROM_MIN = 14 * 60
LATE_ARRIVAL_MIN = 18 * 60
AIRPORT_BEFORE_MIN = 150  # be at the airport 2.5 h before the flight
CHECK_OUT_MIN = 20
BAG_PICKUP_MIN = 15
ARRIVAL_RADIUS_KM = 3.0
EDGE_DAY_MAX_ITEMS = 2
MAX_ITEMS_PER_DAY = 4
PEOPLE_PER_TAXI = 4
TAXI_FLAG_KM = 2          # flag fall, expressed as extra kilometres


def to_min(hhmm: str) -> int:
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def fmt(minutes: int) -> str:
    return f"{(minutes // 60) % 24:02d}:{minutes % 60:02d}"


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


def centroid(points: list[tuple[float, float]]) -> tuple[float, float] | None:
    if not points:
        return None
    return (sum(p[0] for p in points) / len(points), sum(p[1] for p in points) / len(points))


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
        new = [0 if haversine_km(p, centres[0]) <= haversine_km(p, centres[1]) else 1 for p in points]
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

    # Each day joins the cluster most of its stops belong to
    labels: list[int | None] = []
    for d in days:
        pts = _day_points(d)
        if not pts:
            labels.append(None)
            continue
        votes = [0, 0]
        for p in pts:
            votes[0 if haversine_km(p, centres[0]) <= haversine_km(p, centres[1]) else 1] += 1
        if votes[0] != votes[1]:
            labels.append(0 if votes[0] > votes[1] else 1)
        else:
            c = centroid(pts)
            labels.append(0 if haversine_km(c, centres[0]) <= haversine_km(c, centres[1]) else 1)

    counts = [labels.count(0), labels.count(1)]
    if airport is not None:
        # The base nearer the airport preferably goes last: the departure day is easier from there
        ap = (airport["lat"], airport["lon"])
        preferred = 1 if haversine_km(centres[0], ap) < haversine_km(centres[1], ap) else 0
    else:
        preferred = 0 if counts[0] >= counts[1] else 1

    for first in (preferred, 1 - preferred):
        first_days = [d for d, lab in zip(days, labels) if lab != 1 - first]  # days without stops join A
        second_days = [d for d, lab in zip(days, labels) if lab == 1 - first]
        k_a = len(first_days)
        # A sleeps every night until B's first morning; B gets the rest
        if second_days and k_a >= MIN_NIGHTS and num_days - 1 - k_a >= MIN_NIGHTS:
            break
    else:
        return days, single

    ordered = [{**d, "day": n} for n, d in enumerate(first_days + second_days, start=1)]
    bases = []
    for group, start, end in ((first_days, 1, k_a), (second_days, k_a + 1, num_days)):
        c = centroid([p for d in group for p in _day_points(d)])
        bases.append({"lat": c[0], "lon": c[1], "from_day": start, "to_day": end})
    return ordered, bases


def pick_hotel(base: dict, hotels: list[dict]) -> dict:
    """The named hotel closest to the base centre; without hotels, an unnamed spot at the centre."""
    if base.get("lat") is None:
        return {"name": None, "lat": None, "lon": None}
    centre = (base["lat"], base["lon"])
    if hotels:
        h = min(hotels, key=lambda h: haversine_km(centre, (h["lat"], h["lon"])))
        return {"name": h["name"], "lat": h["lat"], "lon": h["lon"]}
    return {"name": None, "lat": round(base["lat"], 6), "lon": round(base["lon"], 6)}


def build_stays(
    bases: list[dict], hotels: list[dict], start: date, num_days: int, nightly: float | None, rooms: int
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
        total = round((nightly or 0) * nights * rooms, 2)
        stays.append({
            **pick_hotel(b, hotels),
            "from_day": b["from_day"], "to_day": b["to_day"],
            "nights": nights, "check_in": str(check_in), "check_out": str(check_out),
            "nightly_est": round(nightly, 2) if nightly else None, "total": total,
        })
    return stays
