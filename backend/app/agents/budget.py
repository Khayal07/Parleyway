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


def check(trip: Trip, days: list[dict], lodging: dict | None = None) -> tuple[bool, float, list[dict]]:
    """(uyğundur?, ümumi xərc, etirazlar). Ən bahalı item-lar aşım qapanana qədər etiraz alır."""
    travelers = trip.travelers
    budget = float(trip.budget)
    activities = sum(i["est_cost"] for d in days for i in d["items"]) * travelers
    total = round(activities + (lodging["total"] if lodging else 0), 2)
    if total <= budget:
        return True, total, []

    overshoot = total - budget
    flat = sorted(
        ((d["day"], i) for d in days for i in d["items"]),
        key=lambda x: -x[1]["est_cost"],
    )
    objections, saved = [], 0.0
    for day_no, item in flat:
        if saved >= overshoot or len(objections) >= 4:
            break
        target = max(round(item["est_cost"] * 0.4), MIN_TARGET_COST)
        objections.append(
            {
                "day": day_no,
                "name": item["name"],
                "reason": prompts.msg(
                    trip.language, "budget_reason",
                    cost=item["est_cost"], cur=trip.currency, target=target,
                ),
            }
        )
        saved += (item["est_cost"] - target) * travelers
    return False, total, objections


def approval_message(trip: Trip, total: float, lodging: dict | None = None) -> str:
    text = prompts.msg(trip.language, "budget_ok", total=total, budget=float(trip.budget), cur=trip.currency)
    if lodging and "stays" in lodging:
        if lodging["total"]:
            text += " " + prompts.msg(
                trip.language, "lodging_part_v2",
                stays=lodging["stays_total"], transfers=lodging["transfers_total"], cur=trip.currency,
            )
    elif lodging:
        text += " " + prompts.msg(trip.language, "lodging_part", total=lodging["total"], cur=trip.currency)
    return text


async def objection_message(trip: Trip, total: float, objections: list[dict]) -> tuple[str, LLMResult | None]:
    facts = (
        f"Budget: {float(trip.budget)} {trip.currency} ({trip.travelers} travelers). Calculated total: {total} {trip.currency}. "
        "Objected items: " + "; ".join(f'Day {o["day"]} — {o["name"]} ({o["reason"]})' for o in objections)
    )
    try:
        return await ask_text(prompts.budget_say_system(trip.language), facts)
    except Exception:
        # LLM əlçatan olmasa danışıq template ilə davam edir
        items = "; ".join(f'Day {o["day"]}: "{o["name"]}" — {o["reason"]}' for o in objections)
        return (
            prompts.msg(
                trip.language, "budget_obj_template",
                total=total, budget=float(trip.budget), cur=trip.currency, items=items,
            ),
            None,
        )
