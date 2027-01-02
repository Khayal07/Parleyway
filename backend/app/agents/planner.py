"""Planner Agent: cədvəl kodda deterministik qurulur, LLM yalnız yekun xülasə mesajı yazır."""

from datetime import timedelta

from ..llm import prompts
from ..llm.client import LLMResult
from ..models import Trip
from . import bases, budget
from .base import ask_text


def build_schedule(
    trip: Trip, days: list[dict], weather: list[dict | None] | None = None, lodging: dict | None = None,
    sunsets: list[str | None] | None = None,
) -> tuple[list[dict], float]:
    """Hər günə başlama vaxtları verir; gecə həyatı günün sonuna keçirilir.

    With a v2 lodging block every day starts and ends at its hotel and carries `base` (index
    into lodging.stays) and `events` (arrival, check-in, hotel change, departure...). Old
    itineraries keep the plain 09:30 schedule.
    """
    ctx = bases.context(lodging, len(days))
    result_days = []
    current_date = trip.start_date
    for idx, d in enumerate(days):
        tl = bases.simulate_day(ctx, d["day"], d["items"])
        out = [{**item, "start_time": bases.fmt(t)} for item, t in zip(tl.items, tl.starts)]
        day = {
            "day": d["day"], "date": str(current_date), "items": out,
            "weather": weather[idx] if weather and idx < len(weather) else None,
        }
        if sunsets and idx < len(sunsets) and sunsets[idx]:
            day["sunset"] = sunsets[idx]
        if ctx is not None:
            day["base"] = tl.base
            day["events"] = tl.events
            # Drag & drop can overload day 1 or the last day: flag it, never block it
            warning = bases.window_warning(ctx, d["day"], tl)
            if warning:
                day["warning"] = warning
        result_days.append(day)
        current_date += timedelta(days=1)

    return result_days, budget.total_cost(trip, days, lodging)


def _smallest_budget(lodging: dict | None, total_cost: float) -> float:
    return (lodging or {}).get("min_budget") or total_cost


def template_message(trip: Trip, schedule: list[dict], total_cost: float, lodging: dict | None = None) -> str:
    """The closing words without an LLM; says so when the plan is empty or over budget."""
    if not any(d["items"] for d in schedule):
        key = "planner_empty"
    else:
        key = "planner_template" if total_cost <= float(trip.budget) else "planner_over_budget"
    return prompts.msg(
        trip.language, key, days=len(schedule), total=total_cost, budget=float(trip.budget), cur=trip.currency,
        need=_smallest_budget(lodging, total_cost),
    )


async def summary_message(
    trip: Trip, schedule: list[dict], total_cost: float, lodging: dict | None = None
) -> tuple[str, LLMResult | None]:
    if not any(d["items"] for d in schedule):
        return template_message(trip, schedule, total_cost, lodging), None
    compact = "; ".join(
        f"Day {d['day']}: " + ", ".join(
            f"{i['start_time']} {i['name']}" + (" (evening)" if i.get("evening") else "") for i in d["items"]
        ) + ("" if d["items"] else "only the flight and the hotel, as it should be") for d in schedule
    )
    over = total_cost - float(trip.budget)
    verdict = (
        f"OVER budget by {over:.0f} {trip.currency}, say so plainly and that the smallest budget that would work "
        f"is about {_smallest_budget(lodging, total_cost):.0f} {trip.currency}" if over > 0 else "within budget"
    )
    facts = (
        f"City: {trip.city}, {len(schedule)} days, {trip.travelers} travelers, "
        f"total cost ~{total_cost} {trip.currency} (budget {float(trip.budget)}, {verdict}). Plan: {compact}"
    )
    try:
        return await ask_text(prompts.planner_say_system(trip.language), facts, max_tokens=150)
    except Exception:
        return template_message(trip, schedule, total_cost, lodging), None
