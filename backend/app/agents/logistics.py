"""Logistics Agent: koordinatlara əsasən günlük marşrutun vaxta sığmasını kodda yoxlayır."""

import math

from ..llm import prompts
from ..llm.client import LLMResult
from .base import ask_text

WALK_KMH = 4.0
TRANSPORT_KMH = 25.0
WALK_MAX_KM = 2.0
TRANSPORT_OVERHEAD_MIN = 15
DAY_LIMIT_MIN = 12 * 60


def haversine_km(a: tuple[float, float], b: tuple[float, float]) -> float:
    lat1, lon1, lat2, lon2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(h))


def travel_minutes(a: tuple[float, float], b: tuple[float, float]) -> int:
    km = haversine_km(a, b)
    if km <= WALK_MAX_KM:
        return round(km / WALK_KMH * 60)
    return round(km / TRANSPORT_KMH * 60) + TRANSPORT_OVERHEAD_MIN


def _coords(item: dict) -> tuple[float, float] | None:
    if item.get("lat") is not None and item.get("lon") is not None:
        return (item["lat"], item["lon"])
    return None


def check(days: list[dict], lang: str = "en", ctx=None) -> tuple[bool, list[dict], list[dict]]:
    """(uyğundur?, günlük statistika, etirazlar). Sığmayan gündə ən uzaq item etiraz alır.

    With a lodging context (bases.Context) a day runs hotel → stops → hotel, including the
    airport / hotel-change legs, and must fit that day's own time window; the stop farthest
    from the hotel gets the objection. Without one (old itineraries) the old 12 h rule applies.
    """
    if ctx is not None:
        return _check_with_hotel(days, lang, ctx)
    objections, stats = [], []
    for d in days:
        located = [(i, _coords(i)) for i in d["items"] if _coords(i)]
        travel_min = 0
        for (a, ca), (b, cb) in zip(located, located[1:]):
            travel_min += travel_minutes(ca, cb)
        active_min = sum(i["duration_min"] for i in d["items"])
        total_min = travel_min + active_min
        stats.append({"day": d["day"], "travel_min": travel_min, "active_min": active_min})

        if total_min > DAY_LIMIT_MIN and len(located) >= 2:
            # digərlərindən orta hesabla ən uzaq yer marşrutu pozan sayılır
            def avg_dist(entry):
                _, c = entry
                return sum(haversine_km(c, other) for _, other in located if other != c) / (len(located) - 1)

            far_item, _ = max(located, key=avg_dist)
            objections.append(
                {
                    "day": d["day"],
                    "name": far_item["name"],
                    "reason": prompts.msg(
                        lang, "logistics_reason", day=d["day"], hours=round(total_min / 60, 1)
                    ),
                }
            )
    return len(objections) == 0, stats, objections


def _check_with_hotel(days: list[dict], lang: str, ctx) -> tuple[bool, list[dict], list[dict]]:
    from .bases import simulate_day  # bases imports this module

    objections, stats = [], []
    for d in days:
        # Same rule as before (travel + activity time, no buffers), now with the hotel legs
        tl = simulate_day(ctx, d["day"], d["items"], gap=0, unknown_travel=0)
        stats.append({"day": d["day"], "travel_min": tl.travel_min, "active_min": tl.active_min})
        if tl.fits:
            continue
        anchor = ctx.anchor(d["day"])
        located = [(i, _coords(i)) for i in d["items"] if _coords(i)]
        if anchor and located:
            far_item = max(located, key=lambda e: haversine_km(e[1], anchor))[0]
        elif len(located) >= 2:
            far_item = max(
                located,
                key=lambda e: sum(haversine_km(e[1], o) for _, o in located if o != e[1]),
            )[0]
        else:
            continue
        objections.append({
            "day": d["day"],
            "name": far_item["name"],
            "reason": prompts.msg(
                lang, "logistics_reason_hotel", day=d["day"],
                hours=round((tl.travel_min + tl.active_min) / 60, 1),
            ),
        })
    return len(objections) == 0, stats, objections


def approval_message(stats: list[dict], lang: str = "en") -> str:
    parts = ", ".join(
        prompts.msg(lang, "logistics_day_part", day=s["day"], hours=round((s["travel_min"] + s["active_min"]) / 60, 1))
        for s in stats
    )
    return prompts.msg(lang, "logistics_ok", parts=parts)


async def objection_message(city: str, objections: list[dict], lang: str = "en") -> tuple[str, LLMResult | None]:
    facts = f"City: {city}. Problems: " + "; ".join(
        f'Day {o["day"]} — {o["name"]}: {o["reason"]}' for o in objections
    )
    try:
        return await ask_text(prompts.logistics_say_system(lang), facts)
    except Exception:
        return "; ".join(f'Day {o["day"]}: "{o["name"]}" — {o["reason"]}' for o in objections), None
