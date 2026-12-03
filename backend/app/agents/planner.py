"""Planner Agent: cədvəl kodda deterministik qurulur, LLM yalnız yekun xülasə mesajı yazır."""

from datetime import timedelta

from ..llm import prompts
from ..llm.client import LLMResult
from ..models import Trip
from . import bases
from .base import ask_text


def build_schedule(
    trip: Trip, days: list[dict], weather: list[dict | None] | None = None, lodging: dict | None = None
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
        if ctx is not None:
            day["base"] = tl.base
            day["events"] = tl.events
            # Drag & drop can overload day 1 or the last day: flag it, never block it
            warning = bases.window_warning(ctx, d["day"], tl)
            if warning:
                day["warning"] = warning
        result_days.append(day)
        current_date += timedelta(days=1)

    activities = sum(i["est_cost"] for d in days for i in d["items"]) * trip.travelers
    total_cost = round(activities + (lodging["total"] if lodging else 0), 2)
    return result_days, total_cost


async def summary_message(trip: Trip, schedule: list[dict], total_cost: float) -> tuple[str, LLMResult | None]:
    compact = "; ".join(
        f"Day {d['day']}: " + ", ".join(i["name"] for i in d["items"]) for d in schedule
    )
    facts = (
        f"City: {trip.city}, {len(schedule)} days, {trip.travelers} travelers, "
        f"total cost ~{total_cost} {trip.currency} (budget {float(trip.budget)}). Plan: {compact}"
    )
    try:
        return await ask_text(prompts.planner_say_system(trip.language), facts, max_tokens=150)
    except Exception:
        return (
            prompts.msg(trip.language, "planner_template", days=len(schedule), total=total_cost, cur=trip.currency),
            None,
        )
