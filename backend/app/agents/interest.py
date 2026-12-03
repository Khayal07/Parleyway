"""Interest Agent: maraqlara uyğun aktivlik namizədləri təklif edir və etirazlara cavab verir."""

from ..llm import prompts
from ..llm.client import LLMResult
from ..models import Trip
from .base import AgentError, ask_json

VALID_CATEGORIES = {"history", "nature", "food", "nightlife", "art", "shopping", "other"}
MAX_ITEMS_PER_DAY = 4  # LLM cavabında gün başına qəbul olunan maksimum aktivlik


def _normalize_item(raw: dict) -> dict | None:
    try:
        cat = str(raw.get("category", "other")).lower()
        # LLM-in təxmini koordinatı ayrıca saxlanılır — Nominatim tapa bilməyəndə fallback olur
        try:
            llm_lat, llm_lon = float(raw["lat"]), float(raw["lon"])
        except (KeyError, TypeError, ValueError):
            llm_lat = llm_lon = None
        return {
            "name": str(raw["name"]).strip()[:120],
            "category": cat if cat in VALID_CATEGORIES else "other",
            "est_cost": max(0.0, round(float(raw.get("est_cost", 0)), 2)),
            "duration_min": min(600, max(15, int(raw.get("duration_min", 90)))),
            "lat": None,
            "lon": None,
            "llm_lat": llm_lat,
            "llm_lon": llm_lon,
        }
    except (KeyError, TypeError, ValueError):
        return None


def normalize_days(raw_days: list, num_days: int) -> list[dict]:
    days = []
    for d in range(1, num_days + 1):
        found = next((x for x in raw_days if int(x.get("day", 0) or 0) == d), None)
        raw_items = (found or {}).get("items", [])[:MAX_ITEMS_PER_DAY]
        items = [i for i in (_normalize_item(r) for r in raw_items) if i]
        days.append({"day": d, "items": items})
    if not any(d["items"] for d in days):
        raise AgentError("Interest Agent heç bir aktivlik qaytarmadı")
    return days


def _parse_estimate(raw, ceiling: float) -> float | None:
    try:
        value = round(float(raw), 2)
    except (TypeError, ValueError):
        return None
    return value if 0 < value <= ceiling else None


def _parse_hotel_nightly(raw) -> float | None:
    return _parse_estimate(raw, 10000)


def _parse_taxi_per_km(raw) -> float | None:
    return _parse_estimate(raw, 1000)


async def propose(
    trip: Trip, num_days: int, pois: dict[str, list[dict]] | None = None, weather_text: str = "",
    arrival_text: str = "",
) -> tuple[str, list[dict], float | None, float | None, LLMResult]:
    """(say, days, hotel nightly estimate, taxi fare per km estimate, llm) — one LLM call."""
    data, llm = await ask_json(
        prompts.INTEREST_SYSTEM,
        prompts.interest_propose(
            trip.city, num_days, list(trip.interests or []), trip.travelers, trip.currency, trip.language,
            pois_text=prompts.poi_block(pois or {}), weather_text=weather_text,
            must_visit=list(trip.must_visit or []), avoid=list(trip.avoid or []),
            pace=trip.pace or "normal", arrival_text=arrival_text,
        ),
        # Longer trips need room for every day in one JSON answer
        max_tokens=max(1500, 400 + 320 * num_days),
    )
    say = str(data.get("say", prompts.msg(trip.language, "say_propose_default"))).strip()
    hotel_nightly = _parse_hotel_nightly(data.get("hotel_nightly_est"))
    taxi_per_km = _parse_taxi_per_km(data.get("taxi_per_km_est"))
    return say, normalize_days(data.get("days", []), num_days), hotel_nightly, taxi_per_km, llm


async def revise(
    trip: Trip, days: list[dict], objections: list[dict], pois: dict[str, list[dict]] | None = None
) -> tuple[str, list[dict], LLMResult]:
    """Yalnız etiraz olunan item-ları əvəz edir; days siyahısının yenilənmiş kopyasını qaytarır."""
    data, llm = await ask_json(
        prompts.INTEREST_SYSTEM,
        prompts.interest_revise(
            trip.city, trip.currency, objections, trip.language, pois_text=prompts.poi_block(pois or {}),
            must_visit=list(trip.must_visit or []), avoid=list(trip.avoid or []),
        ),
        max_tokens=800,
    )
    say = str(data.get("say", prompts.msg(trip.language, "say_revise_default"))).strip()

    new_days = [{"day": d["day"], "items": list(d["items"])} for d in days]
    for rep in data.get("replacements", []):
        item = _normalize_item(rep.get("item", {}))
        if item is None:
            continue
        try:
            day_no = int(rep.get("day", 0))
            old_name = str(rep.get("replace", "")).strip().lower()
        except (TypeError, ValueError):
            continue
        for d in new_days:
            if d["day"] != day_no:
                continue
            # eyni gündə dublikat yer yaranmasın
            if any(x["name"].lower() == item["name"].lower() for x in d["items"]):
                break
            for idx, existing in enumerate(d["items"]):
                if existing["name"].lower() == old_name:
                    d["items"][idx] = item
                    break
            else:
                # ad tam uyğun gəlməsə, etiraz olunan item-ı adına görə tapmağa çalışırıq
                obj_names = {o["name"].lower() for o in objections if o["day"] == day_no}
                for idx, existing in enumerate(d["items"]):
                    if existing["name"].lower() in obj_names:
                        d["items"][idx] = item
                        break
    return say, new_days, llm
