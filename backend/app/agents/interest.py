"""Interest Agent: maraqlara uyğun aktivlik namizədləri təklif edir və etirazlara cavab verir."""

import math
import re
from dataclasses import dataclass, field

from ..llm import prompts
from ..llm.client import LLMResult
from ..models import Trip
from . import evening
from .base import MAX_ITEMS_PER_DAY, AgentError, ask_json, same_place

VALID_CATEGORIES = {"history", "nature", "food", "nightlife", "art", "shopping", "other"}
DEFAULT_DURATION_MIN = 90
# The cheapest room of a city is an estimate too: a single hotel may be this much cheaper
FLOOR_TRUST = 0.75
MAX_COST = 100_000  # per person; anything above is a mistake, and it has to fit the total_cost column

_THOUSANDS = re.compile(r"(?<=\d)[, ](?=\d{3}(?!\d))")
_NUMBER = re.compile(r"-?\d+(?:\.\d+)?")


def _number(raw, default: float) -> float:
    """First number in what the model sent: 15, "15", "€15", "15-20", "90 min"; else the default."""
    if isinstance(raw, str):
        found = _NUMBER.search(_THOUSANDS.sub("", raw).replace(",", "."))
        raw = float(found[0]) if found else None
    if isinstance(raw, bool) or not isinstance(raw, (int, float)) or not math.isfinite(raw):
        return default
    return float(raw)


def _coordinate(raw, limit: float) -> float | None:
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return None
    return value if abs(value) <= limit else None  # also rejects NaN


def _dicts(raw) -> list[dict]:
    return [x for x in raw if isinstance(x, dict)] if isinstance(raw, list) else []


def _say(data: dict, lang: str, default: str) -> str:
    say = data.get("say")
    return say.strip() if isinstance(say, str) and say.strip() else prompts.msg(lang, default)


def _normalize_item(raw, must_visit: list[str] = ()) -> dict | None:
    """One clean activity, or None without a usable name. Everything else gets a default."""
    if not isinstance(raw, dict) or not isinstance(raw.get("name"), str):
        return None
    name = "".join(c for c in " ".join(raw["name"].split()) if c.isprintable())[:120].strip()
    if not name:
        return None
    cat = str(raw.get("category") or "other").lower()
    # LLM-in təxmini koordinatı ayrıca saxlanılır — Nominatim tapa bilməyəndə fallback olur
    lat, lon = _coordinate(raw.get("lat"), 90), _coordinate(raw.get("lon"), 180)
    known = lat is not None and lon is not None
    item = {
        "name": name,
        "category": cat if cat in VALID_CATEGORIES else "other",
        "est_cost": round(min(MAX_COST, max(0.0, _number(raw.get("est_cost"), 0))), 2),
        "duration_min": int(min(600, max(15, _number(raw.get("duration_min"), DEFAULT_DURATION_MIN)))),
        "lat": None,
        "lon": None,
        "llm_lat": lat if known else None,
        "llm_lon": lon if known else None,
    }
    # "for" carries the user's own wording, so "Colosseo" still counts as their "Colosseum"
    label = raw.get("for") if isinstance(raw.get("for"), str) else ""
    wanted = next((m for m in must_visit if same_place(m, name) or same_place(m, label)), None)
    if wanted:
        item["must_visit"] = wanted
    return item


def _day_numbers(raw_days: list[dict], num_days: int) -> list[int]:
    """The model's day numbers, or the list order when they make no sense (missing, repeated, from 0,
    or days of the month)."""
    numbers = [int(_number(d.get("day"), 0)) for d in raw_days]
    if min(numbers, default=1) < 1 or max(numbers, default=1) > num_days or len(set(numbers)) < len(numbers):
        return list(range(1, len(raw_days) + 1))
    return numbers


def normalize_days(
    raw_days, num_days: int, must_visit: list[str] = (), avoid: list[str] = (), allow_empty: bool = False
) -> list[dict]:
    """Days 1..N with clean activities: no excluded place, no place twice in the trip."""
    raw = _dicts(raw_days)
    by_day = dict(zip(_day_numbers(raw, num_days), raw))
    seen: set[str] = set()
    days = []
    for d in range(1, num_days + 1):
        items = []
        for raw_item in _dicts(by_day.get(d, {}).get("items")):
            item = _normalize_item(raw_item, must_visit)
            if item is None or item["name"].casefold() in seen or _excluded(item, avoid):
                continue
            if len(items) < MAX_ITEMS_PER_DAY:
                seen.add(item["name"].casefold())
                items.append(item)
        days.append({"day": d, "items": items})
    if not allow_empty and not any(d["items"] for d in days):
        raise AgentError("Interest Agent heç bir aktivlik qaytarmadı")
    return days


def _excluded(item: dict, avoid: list[str]) -> bool:
    return any(same_place(item["name"], a) for a in avoid)


def _parse_estimate(raw, ceiling: float) -> float | None:
    value = round(_number(raw, 0), 2)
    return value if 0 < value <= ceiling else None


def _parse_hotel_nightly(raw) -> float | None:
    return _parse_estimate(raw, 10000)


def _parse_taxi_per_km(raw) -> float | None:
    return _parse_estimate(raw, 1000)


def _parse_quotes(raw, hotels: list[dict], floor: float | None) -> dict[str, float]:
    """{hotel in lower case: price of a night}, in the agent's order. Only hotels from the list it was
    given count, and a price far below the cheapest room of the city is not believed."""
    quotes: dict[str, float] = {}
    for entry in _dicts(raw):
        name, price = entry.get("name"), _parse_hotel_nightly(entry.get("nightly_est"))
        if not isinstance(name, str) or price is None:
            continue
        exact = [h for h in hotels if h["name"].casefold() == name.strip().casefold()]
        found = exact or [h for h in hotels if same_place(h["name"], name)]
        if len(found) == 1:
            quotes.setdefault(found[0]["name"].casefold(), max(price, round((floor or 0) * FLOOR_TRUST, 2)))
    return quotes


def _parse_evenings(raw, avoid: list[str]) -> list[dict]:
    """[{name, kind, est_cost}]. A dinner or a bar without a price is left out: its cost would be
    missing in the plan."""
    ideas, seen = [], set()
    for entry in _dicts(raw):
        item = _normalize_item(entry)
        kind = str(entry.get("kind") or "").strip().lower()
        if item is None or kind not in evening.KINDS or item["name"].casefold() in seen or _excluded(item, avoid):
            continue
        if item["est_cost"] <= 0 and evening.KINDS[kind].category in ("food", "nightlife"):
            continue
        seen.add(item["name"].casefold())
        ideas.append({"name": item["name"], "kind": kind, "est_cost": item["est_cost"]})
    return ideas


@dataclass
class Proposal:
    say: str
    days: list[dict]
    llm: LLMResult | None = None
    nightly: float | None = None      # a typical double room of the city
    floor: float | None = None        # the cheapest one
    taxi_per_km: float | None = None
    quotes: dict[str, float] = field(default_factory=dict)  # single hotels, see _parse_quotes
    evenings: list[dict] = field(default_factory=list)  # ideas, see _parse_evenings


@dataclass
class Revision:
    say: str
    days: list[dict]
    llm: LLMResult | None = None
    quotes: dict[str, float] = field(default_factory=dict)


async def propose(
    trip: Trip, num_days: int, pois: dict[str, list[dict]] | None = None, weather_text: str = "",
    arrival_text: str = "", allow_empty: bool = False, hotels: list[dict] = (), hotel_limit: float | None = None,
    evening_text: str = "",
) -> Proposal:
    """The first plan, hotels with their prices and the taxi fare — one LLM call.

    `allow_empty`: the flight times leave no room for sightseeing, so no activities is a valid answer.
    """
    must_visit, avoid = list(trip.must_visit or []), list(trip.avoid or [])
    data, llm = await ask_json(
        prompts.INTEREST_SYSTEM,
        prompts.interest_propose(
            trip.city, num_days, list(trip.interests or []), trip.travelers, trip.currency, trip.language,
            pois_text=prompts.poi_block(pois or {}), weather_text=weather_text,
            must_visit=must_visit, avoid=avoid, pace=trip.pace or "normal", arrival_text=arrival_text,
            hotel_text=prompts.hotel_block(list(hotels), hotel_limit, trip.currency), evening_text=evening_text,
        ),
        # Longer trips need room for every day in one JSON answer
        max_tokens=max(1500, 600 + 370 * num_days),
    )
    nightly, floor = _parse_hotel_nightly(data.get("hotel_nightly_est")), _parse_hotel_nightly(data.get("cheapest_room_est"))
    if nightly and floor:
        floor = min(nightly, floor)
    return Proposal(
        say=_say(data, trip.language, "say_propose_default"),
        days=normalize_days(data.get("days"), num_days, must_visit, avoid, allow_empty),
        llm=llm,
        nightly=nightly,
        floor=floor,
        taxi_per_km=_parse_taxi_per_km(data.get("taxi_per_km_est")),
        quotes=_parse_quotes(data.get("hotels"), list(hotels), floor),
        evenings=_parse_evenings(data.get("evenings"), avoid) if evening_text else [],
    )


def _find_objected(days: list[dict], objections: list[dict], name, day_no: int) -> tuple[dict, int, dict] | None:
    """(day, index, objection) of the objected stop the model wants to replace: by name, else by day."""
    spots = [
        (d, idx, o)
        for o in objections for d in days if d["day"] == o["day"]
        for idx, i in enumerate(d["items"]) if i["name"].casefold() == o["name"].casefold()
    ]
    wanted = name.strip().casefold() if isinstance(name, str) else ""
    by_name = (s for s in spots if s[2]["name"].casefold() == wanted)
    by_day = (s for s in spots if s[0]["day"] == day_no)
    return next(by_name, None) or next(by_day, None)


async def revise(
    trip: Trip, days: list[dict], objections: list[dict], pois: dict[str, list[dict]] | None = None,
    hotels: list[dict] = (), hotel_floor: float | None = None,
) -> Revision:
    """Yalnız etiraz olunan item-ları əvəz edir; days siyahısının yenilənmiş kopyasını qaytarır.

    `hotels`: the real ones to choose from when the hotel was refused.
    """
    avoid = list(trip.avoid or [])
    planned = [i["name"] for d in days for i in d["items"]]
    taken = {name.casefold() for name in planned}
    fresh = {cat: [p for p in found if p["name"].casefold() not in taken] for cat, found in (pois or {}).items()}
    data, llm = await ask_json(
        prompts.INTEREST_SYSTEM,
        prompts.interest_revise(
            trip.city, trip.currency, objections, trip.language, pois_text=prompts.poi_block(fresh), planned=planned,
            must_visit=list(trip.must_visit or []), avoid=avoid, hotels=list(hotels),
        ),
        max_tokens=900,
    )

    new_days = [{"day": d["day"], "items": list(d["items"])} for d in days]
    objections = [o for o in objections if not o.get("hotel")]
    for rep in _dicts(data.get("replacements")):
        item = _normalize_item(rep.get("item"))
        spot = _find_objected(new_days, objections, rep.get("replace"), int(_number(rep.get("day"), 0)))
        if item is None or spot is None or _excluded(item, avoid):
            continue
        day, idx, objection = spot
        if any(i["name"].casefold() == item["name"].casefold() for d in new_days for i in d["items"]):
            continue  # already in the trip
        if "target" in objection and item["est_cost"] >= day["items"][idx]["est_cost"]:
            continue  # asked for something cheaper
        day["items"][idx] = item
    return Revision(
        say=_say(data, trip.language, "say_revise_default"), days=new_days, llm=llm,
        quotes=_parse_quotes(data.get("hotels"), list(hotels), hotel_floor),
    )
