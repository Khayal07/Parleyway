"""Budget Agent: xərc hesablanması kodda aparılır, LLM yalnız qısa etiraz mesajı üçün istifadə olunur."""

from math import ceil

from ..llm import prompts
from ..llm.client import LLMResult
from ..models import Trip
from . import bases
from .base import ask_text

MIN_TARGET_COST = 5.0


def build_lodging(
    trip: Trip,
    num_days: int,
    nightly: float | None,
    taxi_per_km: float | None,
    base_list: list[dict],
    hotels: list[dict],
    airport: dict | None,
    center: tuple[float, float] | None,
    times: dict,
) -> dict:
    """Lodging block (v2): every stay (nights × rooms × nightly estimate) plus the transfers.

    `total` keeps the old meaning (everything that is not an activity), so the budget check,
    the planner total and the client-side budget simulator use the same formula as before.
    """
    rooms = ceil(trip.travelers / 2)
    stays = bases.build_stays(base_list, hotels, trip.start_date, num_days, nightly, rooms)
    transfers = bases.build_transfers(stays, airport, center, times, taxi_per_km, trip.travelers, num_days)
    stays_total = round(sum(s["total"] for s in stays), 2)
    transfers_total = round(sum(t["cost_est"] or 0 for t in transfers), 2)
    return {
        "v": 2,
        "rooms": rooms,
        "stays": stays,
        "airport": airport,
        "transfers": transfers,
        "center": {"lat": center[0], "lon": center[1]} if center else None,
        "arrival": times["arrival"],
        "departure": times["departure"],
        "assumed": times["assumed"],
        "stays_total": stays_total,
        "transfers_total": transfers_total,
        "total": round(stays_total + transfers_total, 2),
    }


def total_cost(trip: Trip, days: list[dict], lodging: dict | None) -> float:
    activities = sum(i["est_cost"] for d in days for i in d["items"]) * trip.travelers
    return round(activities + (lodging["total"] if lodging else 0), 2)


def _lodging_alone_is_over(trip: Trip, lodging: dict | None) -> bool:
    return bool(lodging) and lodging["total"] >= float(trip.budget)


def check(trip: Trip, days: list[dict], lodging: dict | None = None) -> tuple[bool, float, list[dict]]:
    """(uyğundur?, ümumi xərc, etirazlar). Ən bahalı item-lar aşım qapanana qədər etiraz alır.

    Over budget without objections means cheaper activities cannot help: the hotel alone is over,
    or only cheap and must-visit places are left.
    """
    budget = float(trip.budget)
    total = total_cost(trip, days, lodging)
    if total <= budget:
        return True, total, []
    if _lodging_alone_is_over(trip, lodging):
        return False, total, []

    replaceable = [
        (d["day"], i) for d in days for i in d["items"]
        if i["est_cost"] > MIN_TARGET_COST and not i.get("must_visit")
    ]
    objections, saved = [], 0.0
    for day_no, item in sorted(replaceable, key=lambda x: -x[1]["est_cost"]):
        if saved >= total - budget or len(objections) >= 4:
            break
        target = max(round(item["est_cost"] * 0.4), MIN_TARGET_COST)
        objections.append({
            "day": day_no,
            "name": item["name"],
            "target": target,
            "reason": prompts.msg(
                trip.language, "budget_reason", cost=item["est_cost"], cur=trip.currency, target=target,
            ),
        })
        saved += (item["est_cost"] - target) * trip.travelers
    return False, total, objections


def trim(trip: Trip, days: list[dict], lodging: dict | None) -> tuple[list[dict], list[str]]:
    """(days, names left out). When the talks end over budget, the most expensive stops go until the
    plan fits. Must-visit places and the last stop of a day stay. A budget that is out of reach even
    then costs no stops."""
    kept = [{**d, "items": list(d["items"])} for d in days]
    dropped: list[str] = []
    if _lodging_alone_is_over(trip, lodging):
        return days, dropped
    while total_cost(trip, kept, lodging) > float(trip.budget):
        candidates = [
            (i["est_cost"], d, i) for d in kept if len(d["items"]) > 1
            for i in d["items"] if i["est_cost"] > 0 and not i.get("must_visit")
        ]
        if not candidates:
            return days, []  # this was the lowest total there is
        _, day, item = max(candidates, key=lambda c: c[0])
        day["items"].remove(item)
        dropped.append(item["name"])
    return kept, dropped


def approval_message(trip: Trip, total: float, lodging: dict | None = None) -> str:
    text = prompts.msg(trip.language, "budget_ok", total=total, budget=float(trip.budget), cur=trip.currency)
    if lodging and lodging["total"]:
        text += " " + prompts.msg(
            trip.language, "lodging_part",
            stays=lodging["stays_total"], transfers=lodging["transfers_total"], cur=trip.currency,
        )
    if lodging and lodging["stays"] and not lodging["stays_total"]:
        text += " " + prompts.msg(trip.language, "lodging_unknown")
    return text


def over_budget_message(trip: Trip, total: float, lodging: dict | None) -> str:
    """Why the plan stays over budget when no cheaper activity can fix it."""
    key = "over_lodging" if _lodging_alone_is_over(trip, lodging) else "over_activities"
    return prompts.msg(
        trip.language, key, total=total, budget=float(trip.budget), cur=trip.currency,
        lodging=lodging["total"] if lodging else 0,
    )


def objection_template(trip: Trip, total: float, objections: list[dict]) -> str:
    """The objection without an LLM."""
    return prompts.msg(
        trip.language, "budget_obj_template", total=total, budget=float(trip.budget), cur=trip.currency,
        items=prompts.objection_lines(trip.language, objections),
    )


async def objection_message(trip: Trip, total: float, objections: list[dict]) -> tuple[str, LLMResult | None]:
    facts = (
        f"Budget: {float(trip.budget)} {trip.currency} ({trip.travelers} travelers). Calculated total: {total} {trip.currency}. "
        "Objected items: " + "; ".join(f'Day {o["day"]} — {o["name"]} ({o["reason"]})' for o in objections)
    )
    try:
        return await ask_text(prompts.budget_say_system(trip.language), facts)
    except Exception:
        # LLM əlçatan olmasa danışıq template ilə davam edir
        return objection_template(trip, total, objections), None
