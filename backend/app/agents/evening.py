"""Evenings: one light stop after dark for every full day. Plain code, no LLM.

The Interest Agent offers a few ideas in its first answer and the map offers free places nearby. Here
each day gets the one that is close, open, affordable and right for the weather. The evening stop is
an ordinary stop with an `evening` block {kind, from}: `from` is the earliest time it makes sense.
bases.simulate_day puts it behind a free break, after the travellers have been back at the hotel.
"""

from dataclasses import dataclass, field
from datetime import date, timedelta

from ..services.hours import open_during
from . import bases
from .base import same_place
from .logistics import _coords, haversine_km


@dataclass(frozen=True)
class Kind:
    category: str
    minutes: int
    earliest: int | None = None  # None: goes by the sunset
    indoor: bool = False


KINDS = {
    "square": Kind("history", 60),
    "street": Kind("history", 60),
    "bridge": Kind("history", 45),
    "fountain": Kind("history", 45),
    "riverside": Kind("nature", 60),
    "viewpoint": Kind("nature", 45),
    "park": Kind("nature", 60),
    "arcade": Kind("shopping", 60, 18 * 60, indoor=True),
    "cafe": Kind("food", 60, 19 * 60, indoor=True),
    "dinner": Kind("food", 90, 19 * 60, indoor=True),
    "music": Kind("nightlife", 90, 20 * 60, indoor=True),
    "bar": Kind("nightlife", 90, 20 * 60, indoor=True),
}
LATE_KINDS = ("bar", "music")
OPEN_KINDS = ("square", "street", "riverside")
# What OpenStreetMap calls places that are shut, or not for strolling, after dark
CLOSED_TYPES = {
    "museum", "gallery", "zoo", "aquarium", "theme_park", "archaeological_site", "ruins", "cemetery", "castle",
    "palace", "place_of_worship", "church", "cathedral", "chapel", "mosque", "temple", "monastery", "library",
    "nature_reserve", "station",
}
GATED_TYPES = {"park", "garden"}  # may close at sunset: needs known hours or the agent's word for it

MAX_KM = 4.0
DEFAULT_SUNSET = 18 * 60  # where the real one is not known
LATEST_START = 20 * 60 + 45  # in a northern summer the sun sets too late to wait for
SHORT_MIN = 30
FULL_UNTIL = 19 * 60 + 30
COLD_C = 1  # mean of the day's high and low


@dataclass
class Spot:
    """A real place for the evening."""

    name: str
    kind: str
    lat: float
    lon: float
    cost: float = 0.0          # per person
    hours: str | None = None
    order: int = 0             # the agent's order
    suggested: bool = False    # by the agent; the others come from the map
    gated: bool = False        # may be locked after dark: fine with known hours or the agent's word


@dataclass
class Day:
    """What one evening depends on besides the plan."""

    sunset: int | None = None
    harsh: bool = False        # rain or strong cold


@dataclass
class Wishes:
    interests: list[str] = field(default_factory=list)
    avoid: list[str] = field(default_factory=list)
    pace: str = "normal"
    travelers: int = 1


def is_cold(weather: dict | None) -> bool:
    if not weather or weather.get("t_max") is None or weather.get("t_min") is None:
        return False
    return (weather["t_max"] + weather["t_min"]) / 2 <= COLD_C


def spot_from(idea: dict, found: dict | None, order: int = 0) -> Spot | None:
    """An idea of the Interest Agent as a place on the map; None when the map does not know it or
    knows it as something that is shut after dark."""
    if found is None or found.get("type") in CLOSED_TYPES:
        return None
    return Spot(
        name=idea["name"], kind=idea["kind"], lat=found["lat"], lon=found["lon"], cost=idea["est_cost"],
        hours=found.get("hours"), order=order, suggested=True,
        # A square with trees is often drawn as a park
        gated=idea["kind"] == "park" or (found.get("type") in GATED_TYPES and idea["kind"] not in OPEN_KINDS),
    )


def spot_from_map(place: dict) -> Spot:
    return Spot(
        name=place["name"], kind=place["kind"], lat=place["lat"], lon=place["lon"], hours=place.get("hours"),
        # A "pedestrian street" of the map can also lie inside an excavation
        gated=place["kind"] in ("park", "street"),
    )


def strip(days: list[dict]) -> list[dict]:
    """The plan without its evening stops."""
    return [{**d, "items": [i for i in d["items"] if not i.get("evening")]} for d in days]


def wanted(ctx: bases.Context, day_no: int) -> bool:
    """Not on a day that ends at the airport, nor after a late landing."""
    if day_no == ctx.num_days and ctx.departure is not None:
        return False
    return not (day_no == 1 and ctx.arrival is not None and ctx.arrival >= bases.LATE_ARRIVAL_MIN)


def _earliest(kind: str, sunset: int | None, wishes: Wishes) -> int:
    dusk = DEFAULT_SUNSET if sunset is None else sunset
    if kind == "viewpoint":
        start = max(16 * 60, dusk - 20)  # to see the sun go down
    elif KINDS[kind].earliest is None:
        start = max(18 * 60, dusk + 15)
    else:
        start = KINDS[kind].earliest
        if kind in LATE_KINDS and wishes.pace != "relaxed" and "nightlife" in wishes.interests:
            start += 60
    start += -start % 5
    return min(LATEST_START if kind not in LATE_KINDS else 22 * 60, start)


def _minutes(kind: str, harsh: bool, pace: str) -> int:
    if harsh and not KINDS[kind].indoor:
        return SHORT_MIN
    minutes = KINDS[kind].minutes
    if pace == "relaxed":
        return 45 if minutes <= 60 else 60
    return minutes


def _stop(spot: Spot, day: Day, wishes: Wishes) -> dict:
    return {
        "name": spot.name, "category": KINDS[spot.kind].category, "est_cost": round(spot.cost, 2),
        "duration_min": _minutes(spot.kind, day.harsh, wishes.pace), "lat": spot.lat, "lon": spot.lon,
        "evening": {"kind": spot.kind, "from": bases.fmt(_earliest(spot.kind, day.sunset, wishes))},
    }


def _score(spot: Spot, km: float, day: Day, has_food: bool, before: str | None, wishes: Wishes) -> float:
    """Lower is better; one point is a kilometre."""
    score = km + 0.1 * spot.order
    if day.harsh:
        score += -3 if KINDS[spot.kind].indoor else 1
    if spot.kind in LATE_KINDS:
        score += -2 if "nightlife" in wishes.interests else 1.5
    if spot.kind in ("dinner", "cafe"):
        score += 2 if has_food else -1.5 if "food" in wishes.interests else 0
    if spot.cost > 0:
        score += 0.5  # free places first, when nothing else speaks for the other one
    if spot.kind == before and not (spot.kind in LATE_KINDS and "nightlife" in wishes.interests):
        score += 1.5
    if spot.gated and spot.hours is None:
        score += 2
    if not spot.suggested:
        score += 1.5 + (1 if spot.kind == "street" else 0)
    return score


def add(
    days: list[dict], ctx: bases.Context, spots: list[Spot], about: list[Day], wishes: Wishes, money: float,
    start: date,
) -> tuple[list[dict], list[int]]:
    """(the plan with an evening stop on every day that wants one, the days left without). A day whose
    stops already reach into the evening counts as full, not as left without.

    `money` is what the plan leaves of the budget; only stops that fit into it are taken, so an
    evening never pushes a plan over. A day with a bar or a club in it already has its evening.
    """
    out, without = [], []
    used = [i["name"] for d in days for i in d["items"]] + wishes.avoid
    taken = [c for d in days for c in map(_coords, d["items"]) if c]
    before = None

    def pick(d: dict, info: Day, free: list[Spot], money: float) -> tuple[Spot, dict] | None:
        corners = [c for c in (ctx.anchor(d["day"]), *map(_coords, d["items"][-1:])) if c]
        has_food = any(i["category"] == "food" for i in d["items"])
        best = None
        for spot in free:
            here = (spot.lat, spot.lon)
            km = min((haversine_km(here, c) for c in corners), default=0.0)
            if (
                km > MAX_KM or spot.cost * wishes.travelers > max(0.0, money)
                or (spot.gated and spot.hours is None and not spot.suggested)
            ):
                continue
            score = _score(spot, km, info, has_food, before, wishes)
            if best is not None and score >= best[0]:
                continue
            stop = _stop(spot, info, wishes)
            line = bases.simulate_day(ctx, d["day"], d["items"] + [stop])
            at = line.starts[-1]
            weekday = (start + timedelta(days=d["day"] - 1)).weekday()
            if line.fits and open_during(spot.hours, weekday, at, at + stop["duration_min"]) is not False:
                best = (score, spot, stop)
        return best and best[1:]

    def later(d: dict, info: Day) -> tuple[dict, Spot, dict] | None:
        """One of the day's own stops that is as good after dark, as in a small town where the
        daytime already has all the viewpoints: (the day without it, the place, the evening stop)."""
        for item in reversed(d["items"]):
            rest = {**d, "items": [i for i in d["items"] if i is not item]}
            same = [s for s in spots if same_place(s.name, item["name"])]
            if item.get("must_visit") or not rest["items"] or not same:
                continue
            found = pick(rest, info, same, money + item["est_cost"] * wishes.travelers)
            if found:
                return rest, *found
        return None

    for d, info in zip(days, about):
        out.append(d)
        if not wanted(ctx, d["day"]) or any(i["category"] == "nightlife" for i in d["items"]):
            continue
        free = [
            s for s in spots
            if not any(same_place(s.name, name) for name in used)
            and not any(haversine_km((s.lat, s.lon), c) < 0.1 for c in taken)
        ]
        found = pick(d, info, free, money)
        moved = None if found else later(d, info)
        if moved:
            d, *found = moved
            money += sum(i["est_cost"] for i in out[-1]["items"]) * wishes.travelers
            money -= sum(i["est_cost"] for i in d["items"]) * wishes.travelers
        if not found:
            if bases.simulate_day(ctx, d["day"], d["items"]).end < FULL_UNTIL:
                without.append(d["day"])
            continue
        spot, stop = found
        out[-1] = {**d, "items": d["items"] + [stop]}
        money -= spot.cost * wishes.travelers
        used.append(spot.name)
        taken.append((spot.lat, spot.lon))
        before = spot.kind
    return out, without
