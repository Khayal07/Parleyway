"""Negotiation orchestrator: agentləri ardıcıl işə salır və hər addımı DB-yə yazır.

SSE stream bu yazıları DB-dən oxuyur, ona görə proses-daxili event bus lazım deyil
(serverless-də stream və planlaşdırma fərqli instansiyalarda ola bilər).
"""

import asyncio
import logging
import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from .agents import bases, budget, interest, logistics, planner
from .agents.logistics import haversine_km
from .config import settings
from .db import get_sessionmaker
from .llm import prompts
from .llm.client import LLMResult
from .llm.prompts import msg
from .models import AgentMessage, Itinerary, Trip
from .services.geocode import geocode, geocode_near
from .services.places import fetch_airport, fetch_hotels
from .services.poi import fetch_pois
from .services.weather import get_daily

logger = logging.getLogger("parleyway.orchestrator")

MAX_ROUNDS = 2


async def emit(
    session: AsyncSession,
    trip_id: uuid.UUID,
    agent: str,
    round_: int,
    role: str,
    content: str,
    payload: dict | None = None,
) -> None:
    """Agent mesajını DB-yə yazır; canlı stream onu oradan oxuyur."""
    msg = AgentMessage(trip_id=trip_id, agent=agent, round=round_, role=role, content=content, payload=payload)
    session.add(msg)
    await session.commit()


async def note_fallback(
    session: AsyncSession, trip_id: uuid.UUID, agent: str, round_: int, llm: LLMResult | None, lang: str = "en"
) -> None:
    """Provider fallback baş veribsə bunu şəffaf şəkildə istifadəçiyə göstərir."""
    if llm is not None and llm.fallback_reason:
        await emit(
            session, trip_id, "system", round_, "info",
            msg(
                lang, "fallback", agent=agent.capitalize(), model=llm.model,
                reason=prompts.fallback_reason(lang, llm.fallback_reason),
            ),
        )


async def set_status(session: AsyncSession, trip: Trip, status: str) -> None:
    trip.status = status
    await session.commit()


MAX_KM_FROM_CENTER = 80
RAIN_THRESHOLD = 50


def is_rainy(w: dict | None) -> bool:
    """Günün yağışlı sayılması üçün tək mənbə (precip faizi)."""
    return bool(w) and (w.get("precip") or 0) >= RAIN_THRESHOLD


def _apply_poi_coords(days: list[dict], pois: dict[str, list[dict]]) -> None:
    """Geoapify namizədləri ilə ad uyğunluğu olan item-lara real koordinatı (və wiki tagını) yazır."""
    index = {p["name"].casefold().strip(): p for items in pois.values() for p in items}
    if not index:
        return
    for d in days:
        for item in d["items"]:
            if item.get("lat") is None:
                poi = index.get(item["name"].casefold().strip())
                if poi is not None:
                    item["lat"], item["lon"] = poi["lat"], poi["lon"]
                    if poi.get("wiki"):
                        item["wiki"] = poi["wiki"]


async def _geocode_days(days: list[dict], city: str, center: tuple[float, float] | None) -> None:
    """3 qatlı zəncir: 'ad, şəhər' → şəhər ətrafında bounded axtarış → LLM-in təxmini koordinatı.

    Şəhər mərkəzindən çox uzaq nəticələr (eyniadlı başqa yer) rədd edilir.
    """
    def near_center(c: tuple[float, float]) -> bool:
        return center is None or haversine_km(c, center) <= MAX_KM_FROM_CENTER

    for d in days:
        for item in d["items"]:
            if item.get("lat") is not None:
                continue
            coords = await geocode(item["name"], city)
            if coords is not None and not near_center(coords):
                logger.info("Geocode nəticəsi çox uzaqdır, rədd edildi: %s", item["name"])
                coords = None
            if coords is None and center is not None:
                coords = await geocode_near(item["name"], center)
            if coords is None and item.get("llm_lat") is not None:
                llm_coords = (item["llm_lat"], item["llm_lon"])
                if near_center(llm_coords):
                    coords = llm_coords
                    logger.info("LLM koordinatı istifadə olundu: %s", item["name"])
            if coords is not None:
                item["lat"], item["lon"] = coords


async def _emit_lodging(session: AsyncSession, trip_id: uuid.UUID, lang: str, lodging: dict) -> None:
    """System note: where the travellers sleep and which airport the transfers use."""
    parts = [
        msg(
            lang, "base_part", hotel=s["name"] or msg(lang, "hotel_unknown"),
            nights=s["nights"], check_in=s["check_in"], check_out=s["check_out"],
        )
        for s in lodging["stays"]
    ]
    text = msg(lang, "bases", parts="; ".join(parts)) if parts else ""
    airport = lodging.get("airport")
    if airport:
        note = msg(lang, "airport_found", name=airport["name"], km=airport["km_to_center"])
    elif lodging.get("center"):
        note = msg(lang, "airport_none")
    else:
        note = ""
    text = " ".join(p for p in (text, note) if p)
    if text:
        await emit(
            session, trip_id, "system", 0, "info", text,
            {"stays": lodging["stays"], "airport": airport},
        )


async def _fit(
    session: AsyncSession, trip_id: uuid.UUID, round_no: int, lang: str, days: list[dict], ctx
) -> list[dict]:
    """Keeps arrival/departure days light; tells the user what moved or was left out."""
    days, moved, dropped = bases.fit_days(days, ctx)
    if moved:
        items = ", ".join(msg(lang, "moved_part", name=m["name"], day=m["to_day"]) for m in moved)
        await emit(session, trip_id, "system", round_no, "info", msg(lang, "moved", items=items))
    if dropped:
        await emit(session, trip_id, "system", round_no, "info", msg(lang, "dropped", items=", ".join(dropped)))
    return days


async def run_trip_planning(trip_id: uuid.UUID, sessionmaker=None) -> None:
    maker = sessionmaker or get_sessionmaker()
    async with maker() as session:
        trip = await session.get(Trip, trip_id)
        if trip is None:
            logger.error("Trip tapılmadı: %s", trip_id)
            return
        try:
            # Hard ceiling below the hosting limit, so a slow provider fails the trip cleanly
            # instead of the platform killing the function mid-write
            await asyncio.wait_for(_run(session, trip), timeout=settings.planning_timeout_s)
        except Exception:
            logger.exception("Planlaşdırma xətası (trip=%s)", trip_id)
            # Xəta bildirişi özü də çökə bilər (bağlantı itib) — status "failed" hər halda qoyulmalıdır
            try:
                await session.rollback()
                await emit(session, trip_id, "system", 0, "info", msg(trip.language, "stopped_generic"))
            except Exception:
                logger.exception("Xəta mesajı yazıla bilmədi (trip=%s)", trip_id)
            try:
                await set_status(session, trip, "failed")
            except Exception:
                logger.exception("Status 'failed' yazıla bilmədi (trip=%s)", trip_id)


async def _run(session: AsyncSession, trip: Trip) -> None:
    trip_id = trip.id
    lang = trip.language
    num_days = (trip.end_date - trip.start_date).days + 1
    await set_status(session, trip, "planning")
    city_coords = await geocode(trip.city)
    await emit(
        session, trip_id, "system", 0, "info",
        msg(lang, "start", city=trip.city, days=num_days),
        {"lat": city_coords[0], "lon": city_coords[1]} if city_coords else None,
    )

    # Real POI namizədləri, aeroport və otellər (Geoapify) paralel — açar yoxdursa/xəta olsa boş qalır
    if city_coords:
        pois, airport, hotels = await asyncio.gather(
            fetch_pois(city_coords, list(trip.interests or [])),
            fetch_airport(city_coords),
            fetch_hotels(city_coords),
        )
    else:
        pois, airport, hotels = {}, None, []
    if pois:
        n = sum(len(v) for v in pois.values())
        await emit(session, trip_id, "system", 0, "info", msg(lang, "poi_found", n=n, city=trip.city))

    # Hava proqnozu (üfüqdən kənar günlər None) — sistem mesajı + LLM-ə kompakt yağış hint-i
    weather = (
        await get_daily(city_coords[0], city_coords[1], trip.start_date, trip.end_date)
        if city_coords else [None] * num_days
    )
    if any(w for w in weather):
        parts = ", ".join(
            f"{msg(lang, 'day_label')} {i + 1}: {w['t_max']}°/{w['t_min']}°"
            for i, w in enumerate(weather) if w
        )
        await emit(session, trip_id, "system", 0, "info", msg(lang, "weather", city=trip.city, parts=parts))
    rainy = [i + 1 for i, w in enumerate(weather) if is_rainy(w)]
    weather_hint = (
        "Rain likely on day(s) " + ", ".join(map(str, rainy)) + " — prefer indoor activities those days.\n"
        if rainy else ""
    )

    # Uçuş saatları: verilməyibsə default qəbul edilir və bu açıq yazılır
    times = bases.resolve_times(trip.arrival_time, trip.departure_time, num_days)
    for side in ("arrival", "departure"):
        if times["assumed"][side]:
            await emit(session, trip_id, "system", 0, "info", msg(lang, f"assumed_{side}", time=times[side]))

    # Raund 0: Interest Agent ilkin təklif (otel və taksi təxmini eyni çağırışdan — əlavə LLM xərci yoxdur)
    say, days, hotel_nightly, taxi_per_km, llm = await interest.propose(
        trip, num_days, pois, weather_text=weather_hint,
        arrival_text=prompts.arrival_block(num_days, times["arrival"], times["departure"]),
    )
    await note_fallback(session, trip_id, "interest", 0, llm, lang)
    await emit(session, trip_id, "interest", 0, "proposal", say, {"days": days})

    await emit(session, trip_id, "system", 0, "info", msg(lang, "geocoding"))
    _apply_poi_coords(days, pois)
    await _geocode_days(days, trip.city, city_coords)

    # Otel bazaları bir dəfə seçilir (kod, LLM yox); günlər bazalara görə sıralanır
    days, base_list = bases.plan_bases(days, num_days, city_coords, airport)
    lodging = budget.build_lodging(
        trip, num_days, hotel_nightly, taxi_per_km, base_list, hotels, airport, city_coords, times
    )
    ctx = bases.context(lodging, num_days)
    await _emit_lodging(session, trip_id, lang, lodging)
    days = await _fit(session, trip_id, 0, lang, days, ctx)

    # Negotiation dövrəsi: MAX_ROUNDS danışıq + 1 yekun yoxlama raundu
    for round_no in range(1, MAX_ROUNDS + 2):
        budget_ok, total, budget_objs = budget.check(trip, days, lodging=lodging)
        if budget_ok:
            await emit(session, trip_id, "budget", round_no, "approval", budget.approval_message(trip, total, lodging))
        else:
            obj_msg, b_llm = await budget.objection_message(trip, total, budget_objs)
            await note_fallback(session, trip_id, "budget", round_no, b_llm, lang)
            await emit(session, trip_id, "budget", round_no, "objection", obj_msg, {"objections": budget_objs, "total": total})

        logistics_ok, stats, logistics_objs = logistics.check(days, lang, ctx)
        if logistics_ok:
            await emit(session, trip_id, "logistics", round_no, "approval", logistics.approval_message(stats, lang))
        else:
            obj_msg, l_llm = await logistics.objection_message(trip.city, logistics_objs, lang)
            await note_fallback(session, trip_id, "logistics", round_no, l_llm, lang)
            await emit(session, trip_id, "logistics", round_no, "objection", obj_msg, {"objections": logistics_objs})

        objections = budget_objs + logistics_objs
        if not objections:
            break
        if round_no > MAX_ROUNDS:
            await emit(session, trip_id, "system", round_no, "info", msg(lang, "max_rounds"))
            break

        # Yalnız etiraz olunan item-ların kateqoriyalarına aid POI-lər (token qənaəti)
        obj_names = {o["name"].casefold() for o in objections}
        obj_cats = {i["category"] for d in days for i in d["items"] if i["name"].casefold() in obj_names}
        pois_trim = {c: pois[c] for c in obj_cats if c in pois}

        say, days, llm = await interest.revise(trip, days, objections, pois_trim)
        await note_fallback(session, trip_id, "interest", round_no, llm, lang)
        await emit(session, trip_id, "interest", round_no, "revision", say, {"days": days})
        _apply_poi_coords(days, pois)
        await _geocode_days(days, trip.city, city_coords)
        days = await _fit(session, trip_id, round_no, lang, days, ctx)

    # Planner: yekun cədvəl
    schedule, total_cost = planner.build_schedule(trip, days, weather=weather, lodging=lodging)
    say, p_llm = await planner.summary_message(trip, schedule, total_cost)
    await note_fallback(session, trip_id, "planner", 99, p_llm, lang)
    await emit(
        session, trip_id, "planner", 99, "final", say,
        {"days": schedule, "total_cost": total_cost, "lodging": lodging},
    )

    session.add(Itinerary(trip_id=trip_id, days=schedule, total_cost=total_cost, lodging=lodging))
    await session.commit()

    await set_status(session, trip, "done")
