"""Logistics Agent: koordinatlara əsasən günlük marşrutun vaxta sığmasını kodda yoxlayır."""

import math

from ..llm import prompts
from ..llm.client import LLMResult
from .base import ask_text

WALK_KMH = 4.0
TRANSPORT_KMH = 25.0
WALK_MAX_KM = 2.0
TRANSPORT_OVERHEAD_MIN = 15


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


def _hardest_stop(day: dict, ctx) -> dict | None:
    """The stop to give up when a day is too long: the evening one, which is an extra, then the farthest from
    the hotel (or from the others), the longest one when no place could be located. Must-visit places only when nothing else is left."""
    extra = [i for i in day["items"] if i.get("evening")]
    if extra:
        return extra[-1]
    items = [i for i in day["items"] if not i.get("must_visit")] or day["items"]
    located = [(i, _coords(i)) for i in items if _coords(i)]
    anchor = ctx.anchor(day["day"])
    if located and (anchor or len(located) > 1):
        others = [anchor] if anchor else [c for _, c in located]
        return max(located, key=lambda e: sum(haversine_km(e[1], o) for o in others))[0]
    return max(items, key=lambda i: i["duration_min"], default=None)


def check(days: list[dict], lang: str, ctx) -> tuple[bool, list[dict], list[dict]]:
    """(uyğundur?, günlük statistika, etirazlar).

    A day runs hotel → stops → hotel with the same breaks and travel times as the final schedule,
    plus the airport and hotel-change legs, and must fit that day's own time window. An evening
    stop counts with its way from and back to the hotel; `back` is when that day is over.
    `ctx` is a bases.Context.
    """
    from .bases import fmt, simulate_day  # bases imports this module

    objections, stats = [], []
    for d in days:
        tl = simulate_day(ctx, d["day"], d["items"])
        stats.append({
            "day": d["day"], "travel_min": tl.travel_min, "active_min": tl.active_min,
            "back": fmt(tl.end) if any(i.get("evening") for i in d["items"]) else None,
        })
        stop = None if tl.fits else _hardest_stop(d, ctx)
        if stop is None:
            continue
        objections.append({
            "day": d["day"],
            "name": stop["name"],
            "reason": prompts.msg(
                lang, "logistics_reason", day=d["day"], hours=round((tl.travel_min + tl.active_min) / 60, 1),
            ),
        })
    return len(objections) == 0, stats, objections


def trim(days: list[dict], ctx) -> tuple[list[dict], list[str]]:
    """(days, names left out). When the talks end with a day that is still too long, its hardest
    stops go until it fits; the last one stays."""
    from .bases import simulate_day

    days = [{**d, "items": list(d["items"])} for d in days]
    dropped = []
    for d in days:
        while len(d["items"]) > 1 and not simulate_day(ctx, d["day"], d["items"]).fits:
            stop = _hardest_stop(d, ctx)
            d["items"].remove(stop)
            dropped.append(stop["name"])
    return days, dropped


def approval_message(stats: list[dict], lang: str = "en") -> str:
    parts = ", ".join(
        prompts.msg(lang, "logistics_day_part", day=s["day"], hours=round((s["travel_min"] + s["active_min"]) / 60, 1))
        for s in stats
    )
    text = prompts.msg(lang, "logistics_ok", parts=parts)
    evenings = ", ".join(
        prompts.msg(lang, "logistics_evening_part", day=s["day"], time=s["back"]) for s in stats if s.get("back")
    )
    return f'{text} {prompts.msg(lang, "logistics_evenings", parts=evenings)}' if evenings else text


def objection_template(objections: list[dict], lang: str = "en") -> str:
    """The objection without an LLM."""
    return prompts.objection_lines(lang, objections)


async def objection_message(city: str, objections: list[dict], lang: str = "en") -> tuple[str, LLMResult | None]:
    facts = f"City: {city}. Problems: " + "; ".join(
        f'Day {o["day"]} — {o["name"]}: {o["reason"]}' for o in objections
    )
    try:
        return await ask_text(prompts.logistics_say_system(lang), facts)
    except Exception:
        return objection_template(objections, lang), None
