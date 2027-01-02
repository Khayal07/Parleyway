"""Geoapify Places: the city's main airport and hotels for the lodging bases.

One airport call per city and one hotel call per area, cached like the POI lookups (L1 memory +
Postgres).
Without an API key or on any error they return None / [] and planning goes on without them.
"""

import asyncio
import logging
import re

import httpx

from ..config import settings
from .cache import MISS, KVCache
from .poi import GEOAPIFY_URL, MAX_NAME_LEN, _dist_m, _fame

logger = logging.getLogger("parleyway.places")

AIRPORT_RADIUS_M = 60_000
AIRPORT_LIMIT = 30
HOTEL_RADIUS_M = 7000
HOTEL_LIMIT = 100
HOTEL_KINDS = ("hotel", "hostel", "guest_house")
STUDENTS_ONLY = re.compile(r"öğrenci yurdu|dormitory", re.IGNORECASE)  # mapped as hostels
TIMEOUT_S = 10

# Free places that are nice after dark: Geoapify category → what it is, the best ones first.
# Bridges are left to the Interest Agent: asking for them takes Geoapify 10 to 18 seconds
EVENING_KINDS = {
    "tourism.sights.square": "square",
    "tourism.attraction.fountain": "fountain",
    "highway.pedestrian": "street",
    "tourism.attraction.viewpoint": "viewpoint",
    "leisure.park": "park",
}
# Asked for apart: small streets and fountains are everywhere in an old town, and together with them
# the famous squares a little further away would not be in the answer
EVENING_GROUPS = (
    "tourism.sights.square",
    "tourism.attraction.viewpoint,tourism.attraction.fountain",
    "highway.pedestrian,leisure.park",
)
EVENING_RADIUS_M = 3000
EVENING_LIMIT = 150
EVENING_SPOTS = 24
EVENING_PER_KIND = 8
EVENING_SPACING_M = 150

# Airport choice, see _prominence
MAX_FAME = 20
INTERNATIONAL_BONUS = 3
MILITARY_PENALTY = 5

_cache = KVCache("places")


async def _get(params: dict) -> list[dict] | None:
    """Features from Geoapify, or None on any error (errors are never cached)."""
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_S) as client:
            resp = await client.get(GEOAPIFY_URL, params={**params, "apiKey": settings.geoapify_api_key})
        if resp.status_code != 200:
            logger.warning("Geoapify places error: HTTP %s", resp.status_code)
            return None
        return resp.json().get("features", [])
    except (httpx.HTTPError, ValueError) as e:
        logger.warning("Geoapify places error: %r", e)
        return None


def _point(props: dict) -> tuple[str, float, float] | None:
    name = str(props.get("name") or "").strip()[:MAX_NAME_LEN]
    if not name or props.get("lat") is None or props.get("lon") is None:
        return None
    return name, float(props["lat"]), float(props["lon"])


def _prominence(props: dict, dist_km: float) -> float:
    """How likely this is the airport a traveller flies to.

    Distance alone is wrong: the closest field with an IATA code is a closed airport in Istanbul,
    a seaplane dock in New York and an air base in Paris. The number of languages the name is
    translated into on OpenStreetMap tells the main airport apart; 10 km cost one language.
    """
    raw = (props.get("datasource") or {}).get("raw") or {}
    kind = str(raw.get("aerodrome:type") or raw.get("aerodrome") or "")
    score = min(MAX_FAME, sum(1 for k in raw if k.startswith("name:"))) - dist_km / 10
    if kind == "international":
        score += INTERNATIONAL_BONUS
    if "airport.military" in (props.get("categories") or []) or raw.get("military"):
        score -= MILITARY_PENALTY
    return score


def pick_airport(features: list[dict], center: tuple[float, float]) -> dict | None:
    """The best known international (or IATA-coded) airport, otherwise the closest field."""
    best, best_key = None, None
    for f in features:
        props = f.get("properties", {})
        p = _point(props)
        if p is None:
            continue
        name, lat, lon = p
        dist = _dist_m(center, (lat, lon))
        if dist > AIRPORT_RADIUS_M:
            continue
        raw = (props.get("datasource") or {}).get("raw") or {}
        major = "airport.international" in (props.get("categories") or []) or bool(raw.get("iata"))
        key = (0, -_prominence(props, dist / 1000)) if major else (1, dist)
        if best_key is None or key < best_key:
            best_key = key
            best = {"name": name, "lat": lat, "lon": lon, "km_to_center": round(dist / 1000, 1)}
    return best


def _stars(raw: dict) -> int | None:
    """OpenStreetMap's star rating; "3S" and "3.5" count as 3."""
    stars = str(raw.get("stars") or "")[:1]
    return int(stars) if stars in "12345" and stars else None


def pick_hotels(features: list[dict]) -> list[dict]:
    """Named places to sleep with their kind and stars, which say most about the price."""
    hotels, seen = [], set()
    for f in features:
        props = f.get("properties", {})
        p = _point(props)
        if p is None or p[0].casefold() in seen or STUDENTS_ONLY.search(p[0]):
            continue
        seen.add(p[0].casefold())
        raw = (props.get("datasource") or {}).get("raw") or {}
        kind = raw.get("tourism") if raw.get("tourism") in HOTEL_KINDS else "hotel"
        hotels.append({"name": p[0], "lat": p[1], "lon": p[2], "kind": kind, "stars": _stars(raw)})
    return hotels


def pick_evening_spots(features: list[dict]) -> list[dict]:
    """[{name, lat, lon, kind, hours}], the best known first. Nothing with a ticket or a locked gate."""
    spots, count = [], dict.fromkeys(EVENING_KINDS.values(), 0)
    for f in sorted(features, key=lambda f: _fame(f.get("properties", {})), reverse=True):
        props = f.get("properties", {})
        p = _point(props)
        categories = props.get("categories") or []
        kind = next((k for c, k in EVENING_KINDS.items() if c in categories), None)
        raw = (props.get("datasource") or {}).get("raw") or {}
        # A street inside an excavation is a "pedestrian street" too
        shut = raw.get("fee") == "yes" or raw.get("access") in ("no", "private", "customers") or raw.get("historic") in (
            "archaeological_site", "ruins", "roman_road",
        )
        if p is None or kind is None or shut or count[kind] >= EVENING_PER_KIND or len(spots) >= EVENING_SPOTS:
            continue
        name, lat, lon = p
        if any(s["name"].casefold() == name.casefold() or _dist_m((lat, lon), (s["lat"], s["lon"])) < EVENING_SPACING_M
               for s in spots):
            continue
        count[kind] += 1
        spots.append({"name": name, "lat": lat, "lon": lon, "kind": kind, "hours": raw.get("opening_hours")})
    return spots


async def fetch_evening_spots(center: tuple[float, float]) -> list[dict]:
    """Free places around a point that make sense after dark ([] without a key or on error)."""
    if not settings.geoapify_api_key:
        return []
    lat, lon = center
    key = f"evening:{round(lat, 2)}:{round(lon, 2)}:v1"
    cached = await _cache.get(key)
    if cached is not MISS:
        return cached
    parts = await asyncio.gather(*(
        _get({
            "categories": categories,
            "filter": f"circle:{lon},{lat},{EVENING_RADIUS_M}",
            "bias": f"proximity:{lon},{lat}",
            "limit": EVENING_LIMIT,
        })
        for categories in EVENING_GROUPS
    ))
    spots = pick_evening_spots([f for part in parts for f in part or []])
    if None not in parts:  # a part that did not answer is asked for again next time
        await _cache.set(key, spots)
    return spots


async def fetch_airport(center: tuple[float, float]) -> dict | None:
    """The city's main airport within ~60 km, or None (no key, nothing found, error)."""
    if not settings.geoapify_api_key:
        return None
    lat, lon = center
    key = f"airport:{round(lat, 2)}:{round(lon, 2)}:v2"  # v1 held the closest airport, not the main one
    cached = await _cache.get(key)
    if cached is not MISS:
        return cached
    features = await _get({
        "categories": "airport",
        # Geoapify filter/bias order is lon,lat
        "filter": f"circle:{lon},{lat},{AIRPORT_RADIUS_M}",
        "bias": f"proximity:{lon},{lat}",
        "limit": AIRPORT_LIMIT,
    })
    if features is None:
        return None
    airport = pick_airport(features, center)
    # "No airport within 60 km" is a real answer and is cached too
    await _cache.set(key, airport)
    return airport


async def fetch_hotels(center: tuple[float, float]) -> list[dict]:
    """Named hotels, guest houses and hostels around a point ([] without a key or on error)."""
    if not settings.geoapify_api_key:
        return []
    lat, lon = center
    key = f"hotels:{round(lat, 2)}:{round(lon, 2)}:v2"  # v1 had only hotels, without kind and stars
    cached = await _cache.get(key)
    if cached is not MISS:
        return cached
    features = await _get({
        "categories": ",".join(f"accommodation.{kind}" for kind in HOTEL_KINDS),
        "filter": f"circle:{lon},{lat},{HOTEL_RADIUS_M}",
        "bias": f"proximity:{lon},{lat}",
        "limit": HOTEL_LIMIT,
    })
    hotels = pick_hotels(features or [])
    # An empty answer is not cached: it is more likely an outage than a city without hotels
    if hotels:
        await _cache.set(key, hotels)
    return hotels
