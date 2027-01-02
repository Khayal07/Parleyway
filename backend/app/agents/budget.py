"""Budget Agent: xərc hesablanması kodda aparılır, LLM yalnız qısa etiraz mesajı üçün istifadə olunur."""

from math import ceil, floor

from ..llm import prompts
from ..llm.client import LLMResult
from ..models import Trip
from . import bases
from .base import ask_text

MIN_TARGET_COST = 5.0
MAX_OBJECTIONS = 4  # places in one round
# Part of the budget that the hotel and the transfers should leave for places and food
ACTIVITY_SHARE = 0.25
# Where the taxi fare is not known yet and cannot be estimated, the transfers get this part
TRANSFER_SHARE = 0.15
TYPICAL_TAXI_EUR = 1.5  # per km; only until the Interest Agent has estimated the city's own fare
# A long ride at that fare would leave nothing for a hotel in a country where taxis are cheap
MAX_TRANSFER_GUESS = 0.25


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
    quotes: dict[str, float] | None = None,
) -> dict:
    """Lodging block (v2): every stay (nights × rooms × nightly estimate) plus the transfers.

    `quotes`: what the Interest Agent says single hotels cost, {name in lower case: per night}.

    `total` keeps the old meaning (everything that is not an activity), so the budget check,
    the planner total and the client-side budget simulator use the same formula as before.
    """
    rooms = ceil(trip.travelers / 2)
    limit = nightly_limit(trip, num_days, rough_transfers(trip, num_days, base_list, airport, center, times, taxi_per_km))
    stays = bases.build_stays(base_list, hotels, trip.start_date, num_days, nightly, rooms, quotes, limit)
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


def rough_transfers(
    trip: Trip, num_days: int, base_list: list[dict], airport: dict | None, center: tuple[float, float] | None,
    times: dict, taxi_per_km: float | None,
) -> float:
    """What the transfers come to before the hotels are known: from the middle of each area."""
    places = [{**b, "name": None} for b in base_list] if num_days > 1 else []
    rides = bases.build_transfers(places, airport, center, times, taxi_per_km, trip.travelers, num_days)
    if rides and not taxi_per_km:
        return float(trip.budget) * TRANSFER_SHARE
    return sum(r["cost_est"] or 0 for r in rides)


def nightly_limit(trip: Trip, num_days: int, transfers: float, activities: float | None = None) -> float | None:
    """The most one double room may cost a night, so that the transfers and a fair part for places
    and food (or `activities`, when they need less) still fit. None for a trip without a night."""
    room_nights = (num_days - 1) * ceil(trip.travelers / 2)
    if room_nights <= 0:
        return None
    budget = float(trip.budget)
    keep = budget * ACTIVITY_SHARE
    if activities is not None:
        keep = min(keep, activities)
    return float(max(0, floor((budget - transfers - keep) / room_nights)))


def total_cost(trip: Trip, days: list[dict], lodging: dict | None) -> float:
    activities = sum(i["est_cost"] for d in days for i in d["items"]) * trip.travelers
    return round(activities + (lodging["total"] if lodging else 0), 2)


def _target(item: dict) -> float:
    """What a cheaper place instead of this one may cost."""
    return max(round(item["est_cost"] * 0.4), MIN_TARGET_COST)


def _lodging_alone_is_over(trip: Trip, lodging: dict | None) -> bool:
    return bool(lodging) and lodging["total"] >= float(trip.budget)


def smallest_budget(trip: Trip, days: list[dict], lodging: dict | None) -> float:
    """The least this trip can cost with this hotel: the must-visit places and, on the other days,
    the cheapest stop. Rounded up, because all of it is an estimate."""
    least = lodging["total"] if lodging else 0.0
    for d in days:
        must = [i["est_cost"] for i in d["items"] if i.get("must_visit")]
        rest = [i["est_cost"] for i in d["items"] if not i.get("evening")]  # the evening can be a free walk
        least += (sum(must) if must else min(rest, default=0)) * trip.travelers
    step = 10 if least < 2000 else 50
    return float(ceil(round(least, 2) / step) * step)


def _hotel_objections(trip: Trip, days: list[dict], lodging: dict, total: float) -> list[dict]:
    """Every hotel that costs more a night than this budget can carry."""
    target = nightly_limit(trip, len(days), lodging["transfers_total"], total - lodging["total"])
    return [
        {
            "day": s["from_day"], "name": s["name"] or prompts.msg(trip.language, "hotel_unknown"), "hotel": True,
            "cost": s["nightly_est"], "target": target,
            "reason": prompts.msg(
                trip.language, "hotel_reason", cost=s["nightly_est"], cur=trip.currency, target=target,
                lodging=lodging["total"], budget=float(trip.budget),
            ),
        }
        for s in lodging["stays"] if s["nightly_est"] and s["nightly_est"] > target
    ]


def check(
    trip: Trip, days: list[dict], lodging: dict | None = None, cheaper_hotels: bool = False
) -> tuple[bool, float, list[dict]]:
    """(uyğundur?, ümumi xərc, etirazlar). Ən bahalı item-lar aşım qapanana qədər etiraz alır.

    The hotel is refused when it leaves too little of the budget or when cheaper places alone cannot
    close the gap; `cheaper_hotels` says that there are other hotels to choose from. Over budget
    without objections means that nothing cheaper can help: the hotel alone is over and is the
    cheapest one, or only cheap and must-visit places are left.
    """
    budget = float(trip.budget)
    total = total_cost(trip, days, lodging)
    if total <= budget:
        return True, total, []

    replaceable = sorted(
        (
            (d["day"], i) for d in days for i in d["items"]
            if i["est_cost"] > MIN_TARGET_COST and not i.get("must_visit") and not i.get("evening")
        ),
        key=lambda x: -x[1]["est_cost"],
    )
    over = total - budget
    objections, saved = [], 0.0
    if cheaper_hotels and lodging:
        possible = sum(i["est_cost"] - _target(i) for _, i in replaceable[:MAX_OBJECTIONS]) * trip.travelers
        if lodging["total"] > budget * (1 - ACTIVITY_SHARE) or possible < over:
            objections = _hotel_objections(trip, days, lodging, total)
            nights = {s["from_day"]: s["nights"] for s in lodging["stays"]}
            saved = sum((o["cost"] - o["target"]) * nights[o["day"]] * lodging["rooms"] for o in objections)
    if not objections and _lodging_alone_is_over(trip, lodging):
        return False, total, []

    places = 0
    for day_no, item in replaceable:
        if saved >= over or places >= MAX_OBJECTIONS:
            break
        places += 1
        target = _target(item)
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


def over_budget_message(
    trip: Trip, total: float, days: list[dict], lodging: dict | None, quotes: dict[str, float] | None = None
) -> str:
    """Why the plan stays over budget when nothing cheaper can fix it, and which budget would."""
    lang = trip.language
    facts = {"total": total, "budget": float(trip.budget), "cur": trip.currency}
    parts = []
    if _lodging_alone_is_over(trip, lodging):
        parts.append(prompts.msg(lang, "over_lodging", lodging=lodging["total"], **facts))
        stays = lodging["stays"]
        # Only hotels that were priced one by one: then this one is the cheapest of them
        if len(stays) == 1 and (stays[0]["name"] or "").casefold() in (quotes or {}):
            parts.append(prompts.msg(
                lang, "cheapest_hotel", hotel=stays[0]["name"], nightly=stays[0]["nightly_est"], cur=trip.currency,
            ))
    else:
        parts.append(prompts.msg(lang, "over_activities", **facts))
    need = smallest_budget(trip, days, lodging)
    if need > float(trip.budget):
        parts.append(prompts.msg(lang, "smallest_budget", need=need, cur=trip.currency))
    return " ".join(parts)


def _hotel_lines(trip: Trip, objections: list[dict]) -> str:
    return "; ".join(f'"{o["name"]}" — {o["reason"]}' for o in objections if o.get("hotel"))


def objection_template(trip: Trip, total: float, objections: list[dict]) -> str:
    """The objection without an LLM."""
    return prompts.msg(
        trip.language, "budget_obj_template", total=total, budget=float(trip.budget), cur=trip.currency,
        items="; ".join(filter(None, [
            _hotel_lines(trip, objections),
            prompts.objection_lines(trip.language, [o for o in objections if not o.get("hotel")]),
        ])),
    )


async def objection_message(trip: Trip, total: float, objections: list[dict]) -> tuple[str, LLMResult | None]:
    facts = (
        f"Budget: {float(trip.budget)} {trip.currency} ({trip.travelers} travelers). Calculated total: {total} {trip.currency}. "
        "Objected items: " + "; ".join(
            f'{"Hotel" if o.get("hotel") else "Day " + str(o["day"])} — {o["name"]} ({o["reason"]})' for o in objections
        )
    )
    try:
        return await ask_text(prompts.budget_say_system(trip.language), facts)
    except Exception:
        # LLM əlçatan olmasa danışıq template ilə davam edir
        return objection_template(trip, total, objections), None
