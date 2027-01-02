"""Negotiation orchestrator: agentləri ardıcıl işə salır və hər addımı DB-yə yazır.

SSE stream bu yazıları DB-dən oxuyur, ona görə proses-daxili event bus lazım deyil
(serverless-də stream və planlaşdırma fərqli instansiyalarda ola bilər).
"""

import asyncio
import logging
import time
import uuid
from dataclasses import dataclass, field
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .agents import bases, budget, evening, interest, logistics, planner
from .agents.base import same_place
from .agents.logistics import haversine_km
from .config import settings
from .db import get_sessionmaker
from .llm import prompts
from .llm.client import LLMError, LLMResult
from .llm.prompts import msg
from .models import AgentMessage, Itinerary, Trip
from .services.geocode import find_place, geocode, geocode_near
from .services.places import fetch_airport, fetch_evening_spots, fetch_hotels
from .services.poi import fetch_pois
from .services.rates import get_rates
from .services.sun import sunset
from .services.weather import get_daily, get_zone

logger = logging.getLogger("parleyway.orchestrator")

MAX_ROUNDS = 2
# Kept free at the end of a run for the timetable and the closing words
FINISH_RESERVE_S = 45
# Hotels are looked up around the city centre; a base farther out than this gets its own lookup
HOTEL_LOOKUP_KM = 3.0
# A must-visit place under another name ("Colosseum" / "Colosseo") is at the same spot. In a dense
# centre the next sight can be under 200 m away, so the same spot has to be much closer than that
SAME_SPOT_KM = 0.06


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


@dataclass
class Run:
    """What one planning run knows; the agents get the parts they need."""

    session: AsyncSession
    trip: Trip
    deadline: float
    center: tuple[float, float] | None = None
    pois: dict[str, list[dict]] | None = None
    lodging: dict | None = None
    ctx: bases.Context | None = None
    booking: dict = field(default_factory=dict)  # what the lodging block is built from, see _book
    quotes: dict[str, float] = field(default_factory=dict)  # a hotel keeps the first price it was given
    hotel_floor: float | None = None
    cheapest_found: bool = False  # the Interest Agent could not name a cheaper hotel
    evening_places: list[dict] = field(default_factory=list)  # from the map
    spots: list[evening.Spot] = field(default_factory=list)  # all places an evening can go to
    about_evenings: list[evening.Day] = field(default_factory=list)
    told_evenings: list = field(default_factory=list)  # what the chat already says about them
    told_over: bool = False  # the Budget Agent has said that nothing cheaper can help

    @property
    def num_days(self) -> int:
        return (self.trip.end_date - self.trip.start_date).days + 1

    def time_left(self) -> float:
        return self.deadline - time.monotonic() - FINISH_RESERVE_S

    async def say(self, agent: str, round_: int, role: str, content: str, payload: dict | None = None) -> None:
        await emit(self.session, self.trip.id, agent, round_, role, content, payload)

    async def note(self, key: str, round_: int = 0, payload: dict | None = None, **kwargs) -> None:
        """System message from the MESSAGES table."""
        await self.say("system", round_, "info", msg(self.trip.language, key, **kwargs), payload)

    async def note_fallback(self, agent: str, round_: int, llm: LLMResult | None) -> None:
        await note_fallback(self.session, self.trip.id, agent, round_, llm, self.trip.language)


async def run_trip_planning(trip_id: uuid.UUID, sessionmaker=None) -> None:
    maker = sessionmaker or get_sessionmaker()
    async with maker() as session:
        trip = await session.get(Trip, trip_id)
        if trip is None:
            logger.error("Trip tapılmadı: %s", trip_id)
            return
        lang = trip.language  # a rollback expires the trip, reading it later would need the database
        try:
            # Hard ceiling below the hosting limit, so a slow provider fails the trip cleanly
            # instead of the platform killing the function mid-write
            await asyncio.wait_for(_run(session, trip), timeout=settings.planning_timeout_s)
        except Exception as e:
            logger.exception("Planlaşdırma xətası (trip=%s)", trip_id)
            reason = "stopped_model" if isinstance(e, LLMError) else "stopped_generic"
            saved = None
            # Xəta bildirişi özü də çökə bilər (bağlantı itib) — son status hər halda qoyulmalıdır
            try:
                await session.rollback()
                # A plan that is already saved is finished, whatever broke after it
                saved = await session.scalar(select(Itinerary).where(Itinerary.trip_id == trip_id))
                if saved is not None:
                    await _close_saved_plan(session, trip, saved)
                else:
                    await emit(session, trip_id, "system", 0, "info", msg(lang, reason))
            except Exception:
                logger.exception("Xəta mesajı yazıla bilmədi (trip=%s)", trip_id)
            status = "failed" if saved is None else "done"
            try:
                await set_status(session, trip, status)
            except Exception:
                logger.exception("Status '%s' yazıla bilmədi (trip=%s)", status, trip_id)


async def _close_saved_plan(session: AsyncSession, trip: Trip, saved: Itinerary) -> None:
    """The closing words of a run that broke after saving its plan, unless they are there already."""
    await session.refresh(trip)  # expired by the rollback
    said = await session.scalar(
        select(AgentMessage.id).where(AgentMessage.trip_id == trip.id, AgentMessage.role == "final").limit(1)
    )
    if said is None:
        total_cost = float(saved.total_cost)
        say = planner.template_message(trip, saved.days, total_cost, saved.lodging)
        await emit(session, trip.id, "planner", 99, "final", say, _final_payload(saved.days, total_cost, saved.lodging))


async def _run(session: AsyncSession, trip: Trip) -> None:
    run = Run(session, trip, deadline=time.monotonic() + settings.planning_timeout_s)
    await set_status(session, trip, "planning")
    airport, hotels, weather = await _look_around(run)
    days = await _first_plan(run, airport, hotels, weather)
    days = await _negotiate(run, days)
    days = await _settle(run, days)
    await _finish(run, days, weather)
    await set_status(session, trip, "done")


async def _look_around(run: Run) -> tuple[dict | None, list[dict], list[dict | None]]:
    """City centre, real places, airport, hotels and weather: (airport, hotels, weather per day)."""
    trip, num_days = run.trip, run.num_days
    run.center = await geocode(trip.city)
    await run.note(
        "start", city=trip.city, days=num_days,
        payload={"lat": run.center[0], "lon": run.center[1]} if run.center else None,
    )
    if run.center is None:
        run.pois = {}
        return None, [], [None] * num_days

    # Açar yoxdursa və ya xəta olsa hər biri boş qalır, plan onsuz davam edir
    async def places() -> tuple[dict, list[dict]]:
        # One after the other: the free Geoapify plan allows 5 requests per second
        found = await fetch_pois(run.center, list(trip.interests or []))
        return found, await fetch_evening_spots(run.center)

    (run.pois, run.evening_places), airport, hotels, weather, zone = await asyncio.gather(
        places(),
        fetch_airport(run.center),
        fetch_hotels(run.center),
        get_daily(*run.center, trip.start_date, trip.end_date),
        get_zone(*run.center),
    )
    run.about_evenings = [
        evening.Day(
            sunset=sunset(*run.center, trip.start_date + timedelta(days=n), zone),
            harsh=is_rainy(w) or evening.is_cold(w),
        )
        for n, w in zip(range(num_days), [*weather, *[None] * num_days])
    ]
    if run.pois:
        await run.note("poi_found", n=sum(len(v) for v in run.pois.values()), city=trip.city)
    parts = ", ".join(
        f"{msg(trip.language, 'day_label')} {i}: {w['t_max']}°/{w['t_min']}°"
        for i, w in enumerate(weather, start=1) if w and None not in (w["t_max"], w["t_min"])
    )
    if parts:
        await run.note("weather", city=trip.city, parts=parts)
    return airport, hotels, weather


async def _first_plan(run: Run, airport: dict | None, hotels: list[dict], weather: list[dict | None]) -> list[dict]:
    """Round 0: the Interest Agent's proposal, put on the map and given a hotel."""
    trip, num_days = run.trip, run.num_days
    rainy = [i for i, w in enumerate(weather, start=1) if is_rainy(w)]
    weather_hint = (
        "Rain likely on day(s) " + ", ".join(map(str, rainy)) + " — prefer indoor activities those days.\n"
        if rainy else ""
    )
    # Uçuş saatları: verilməyibsə default qəbul edilir və bu açıq yazılır
    times = bases.resolve_times(trip.arrival_time, trip.departure_time, num_days)
    for side in ("arrival", "departure"):
        if times["assumed"][side]:
            await run.note(f"assumed_{side}", time=times[side])

    free_evenings = [d for d in range(1, num_days + 1) if evening.wanted(bases.flights(times, num_days), d)]
    harsh = [d for d in free_evenings if run.center and run.about_evenings[d - 1].harsh]

    # Otel və taksi təxmini eyni çağırışdan gəlir — əlavə LLM xərci yoxdur
    limit = await _first_hotel_limit(run, airport, times)
    offer = await interest.propose(
        trip, num_days, run.pois, weather_text=weather_hint,
        arrival_text=prompts.arrival_block(num_days, times["arrival"], times["departure"]),
        allow_empty=not bases.has_free_time(times, num_days),
        hotels=bases.hotel_candidates(hotels, run.center) if run.center and limit is not None else [],
        hotel_limit=limit,
        evening_text=prompts.evening_block(
            len(free_evenings) + 2 if free_evenings and run.center else 0, run.evening_places, harsh,
            list(trip.interests or []),
        ),
    )
    days, run.quotes, run.hotel_floor = offer.days, dict(offer.quotes), offer.floor
    await run.note_fallback("interest", 0, offer.llm)
    await run.say("interest", 0, "proposal", offer.say, {"days": days})

    await run.note("geocoding")
    await _locate(run, days)

    # Otel bazaları bir dəfə seçilir (kod, LLM yox); günlər bazalara görə sıralanır
    days, base_list = bases.plan_bases(days, num_days, run.center, airport)
    run.booking = {
        "nightly": offer.nightly, "taxi_per_km": offer.taxi_per_km, "base_list": base_list,
        "hotels": hotels + await _hotels_near(base_list, run.center), "airport": airport, "center": run.center,
        "times": times,
    }
    _book(run)
    await _emit_lodging(run)
    days = await _fit(run, 0, days)
    if not any(d["items"] for d in days):
        await run.note("no_free_time")
    run.spots = await _evening_spots(run, offer.evenings)
    return await _evenings(run, 0, days)


async def _first_hotel_limit(run: Run, airport: dict | None, times: dict) -> float | None:
    """The most a night may cost, known before the Interest Agent looks for a hotel. The taxi fare is
    still a rule of thumb here; its own estimate replaces it right after."""
    trip, num_days = run.trip, run.num_days
    if trip.currency == "EUR":
        per_eur = 1.0
    else:
        per_eur = ((await get_rates("EUR")) or {}).get(trip.currency)
    middle = [{
        "lat": run.center[0] if run.center else None, "lon": run.center[1] if run.center else None,
        "from_day": 1, "to_day": num_days,
    }]
    transfers = budget.rough_transfers(
        trip, num_days, middle, airport, run.center, times, per_eur and budget.TYPICAL_TAXI_EUR * per_eur
    )
    return budget.nightly_limit(trip, num_days, min(transfers, float(trip.budget) * budget.MAX_TRANSFER_GUESS))


def _book(run: Run) -> None:
    """Chooses the hotels from everything that is known about their prices by now."""
    run.lodging = budget.build_lodging(run.trip, run.num_days, **run.booking, quotes=run.quotes)
    run.ctx = bases.context(run.lodging, run.num_days)


def _cheaper_hotels(run: Run) -> list[dict]:
    """Real hotels nobody has asked about yet, around the ones that are chosen now; [] when the price
    is unknown or the last search found nothing cheaper."""
    if run.cheapest_found:
        return []
    stays = [s for s in run.lodging["stays"] if s["lat"] is not None and s["nightly_est"]]
    offers: dict[str, dict] = {}
    for s in stays:
        skip = {*run.quotes, *offers, *((x["name"] or "").casefold() for x in stays)}
        found = bases.hotel_candidates(
            run.booking["hotels"], (s["lat"], s["lon"]), skip, bases.HOTELS_OFFERED // len(stays), cheap=True
        )
        offers.update({h["name"].casefold(): h for h in found})
    return list(offers.values())


async def _rebook(run: Run, round_no: int, quotes: dict[str, float]) -> None:
    """Moves to a cheaper hotel when the Interest Agent found one, and says what came of it."""
    lang, cur, old = run.trip.language, run.trip.currency, run.lodging
    # A price that was named once stays, also that of the refused hotel; the new offers come first
    known = {s["name"].casefold(): s["nightly_est"] for s in old["stays"] if s["name"] and s["nightly_est"]}
    run.quotes = {**quotes, **known, **run.quotes}
    _book(run)

    def hotel(stay: dict) -> str:
        return stay["name"] or msg(lang, "hotel_unknown")

    if run.lodging["total"] >= old["total"]:
        run.lodging, run.ctx, run.cheapest_found = old, bases.context(old, run.num_days), True
        await run.note("hotel_same", round_no, hotel=", ".join(map(hotel, old["stays"])))
        return
    items = "; ".join(
        msg(
            lang, "hotel_changed_part", hotel=hotel(new), price=new["nightly_est"],
            old=hotel(was), old_price=was["nightly_est"], cur=cur,
        )
        for was, new in zip(old["stays"], run.lodging["stays"]) if was["name"] != new["name"]
    )
    await run.note(
        "hotel_changed", round_no, {"stays": run.lodging["stays"], "airport": run.lodging["airport"]}, items=items,
    )


async def _locate(run: Run, days: list[dict]) -> None:
    _apply_poi_coords(days, run.pois)
    await _geocode_days(days, run.trip.city, run.center)


async def _evening_spots(run: Run, ideas: list[dict]) -> list[evening.Spot]:
    """The Interest Agent's ideas that are on the map, then the free places the map has itself."""
    known = {p["name"].casefold(): {**p, "type": p["kind"]} for p in run.evening_places}
    spots = []
    for order, idea in enumerate(ideas):
        found = known.get(idea["name"].casefold()) or await find_place(idea["name"], run.center)
        spot = evening.spot_from(idea, found, order)
        if spot is not None:
            spots.append(spot)
    return spots + [evening.spot_from_map(p) for p in run.evening_places]


async def _evenings(run: Run, round_no: int, days: list[dict]) -> list[dict]:
    """Gives every full day a light evening stop, and says which when that is news."""
    if not run.about_evenings:  # the city was not found: no map, no sunset
        return days
    trip, lang = run.trip, run.trip.language
    wishes = evening.Wishes(
        interests=[i.lower() for i in trip.interests or []], avoid=list(trip.avoid or []),
        pace=trip.pace or "normal", travelers=trip.travelers,
    )
    money = float(trip.budget) - budget.total_cost(trip, days, run.lodging)
    days, without = evening.add(days, run.ctx, run.spots, run.about_evenings, wishes, money, trip.start_date)
    parts = []
    for d in days:
        line = bases.simulate_day(run.ctx, d["day"], d["items"])
        parts += [
            msg(lang, "evening_part", day=d["day"], name=i["name"], time=bases.fmt(t))
            for i, t in zip(line.items, line.starts) if i.get("evening")
        ]
    if [parts, without] != run.told_evenings:
        run.told_evenings = [parts, without]
        text = " ".join(filter(None, [
            parts and msg(lang, "evenings", items="; ".join(parts)),
            without and msg(lang, "no_evening", days=", ".join(map(str, without))),
        ]))
        if text:
            await run.say("interest", round_no, "info", text, {"days": days})
    return days


async def _hotels_near(base_list: list[dict], center: tuple[float, float] | None) -> list[dict]:
    """Hotels for the bases that lie outside the area already searched around the centre."""
    spots = [(b["lat"], b["lon"]) for b in base_list if b["lat"] is not None]
    far = [s for s in spots if center and haversine_km(s, center) > HOTEL_LOOKUP_KM]
    return [h for found in await asyncio.gather(*map(fetch_hotels, far)) for h in found]


async def _emit_lodging(run: Run) -> None:
    """System note: where the travellers sleep and which airport the transfers use."""
    lang, lodging = run.trip.language, run.lodging
    notes = []
    if lodging["stays"]:
        parts = "; ".join(
            msg(
                lang, "base_part", hotel=s["name"] or msg(lang, "hotel_unknown"),
                nights=s["nights"], check_in=s["check_in"], check_out=s["check_out"],
            )
            for s in lodging["stays"]
        )
        notes.append(msg(lang, "bases", parts=parts))
    airport = lodging["airport"]
    if airport:
        notes.append(msg(lang, "airport_found", name=airport["name"], km=airport["km_to_center"]))
    elif lodging["center"]:
        notes.append(msg(lang, "airport_none"))
    if notes:
        await run.say("system", 0, "info", " ".join(notes), {"stays": lodging["stays"], "airport": airport})


async def _fit(run: Run, round_no: int, days: list[dict]) -> list[dict]:
    """Keeps arrival/departure days light; tells the user what moved or was left out."""
    days, moved, dropped = bases.fit_days(days, run.ctx)
    if moved:
        items = ", ".join(msg(run.trip.language, "moved_part", name=m["name"], day=m["to_day"]) for m in moved)
        await run.note("moved", round_no, items=items)
    if dropped:
        await run.note("dropped", round_no, items=", ".join(dropped))
    return days


async def _negotiate(run: Run, days: list[dict]) -> list[dict]:
    """MAX_ROUNDS danışıq + 1 yekun yoxlama raundu."""
    trip = run.trip
    for round_no in range(1, MAX_ROUNDS + 2):
        hotels = _cheaper_hotels(run) if round_no <= MAX_ROUNDS else []
        budget_ok, total, budget_objs = budget.check(trip, days, lodging=run.lodging, cheaper_hotels=bool(hotels))
        logistics_ok, stats, logistics_objs = logistics.check(days, trip.language, run.ctx)
        objections = budget_objs + logistics_objs
        out_of_time = run.time_left() <= 0  # then templates word the objections
        talk = bool(objections) and round_no <= MAX_ROUNDS and not out_of_time

        # The objections are facts from the code, so their wording and the answer to them can be
        # written at the same time; the chat still shows them in order
        async with asyncio.TaskGroup() as tasks:
            budget_text = (
                tasks.create_task(budget.objection_message(trip, total, budget_objs))
                if budget_objs and not out_of_time else None
            )
            logistics_text = (
                tasks.create_task(logistics.objection_message(trip.city, logistics_objs, trip.language))
                if logistics_objs and not out_of_time else None
            )
            revision = tasks.create_task(_revise(run, days, objections, hotels)) if talk else None

            if budget_ok:
                await run.say(
                    "budget", round_no, "approval", budget.approval_message(trip, total, run.lodging), {"total": total},
                )
            else:
                if budget_text:
                    text, llm = await budget_text
                elif budget_objs:
                    text, llm = budget.objection_template(trip, total, budget_objs), None
                else:
                    text, llm = budget.over_budget_message(trip, total, days, run.lodging, run.quotes), None
                    run.told_over = True
                await run.note_fallback("budget", round_no, llm)
                await run.say("budget", round_no, "objection", text, {"objections": budget_objs, "total": total})
            if logistics_ok:
                await run.say("logistics", round_no, "approval", logistics.approval_message(stats, trip.language))
            else:
                text, llm = (
                    await logistics_text if logistics_text
                    else (logistics.objection_template(logistics_objs, trip.language), None)
                )
                await run.note_fallback("logistics", round_no, llm)
                await run.say("logistics", round_no, "objection", text, {"objections": logistics_objs})

        if not objections:
            return days
        if not talk:
            await run.note("out_of_time" if out_of_time else "max_rounds", round_no)
            return days
        answer = revision.result()
        if answer is None:
            await run.note("revise_failed", round_no)
            return days
        days = evening.strip(answer.days)  # chosen anew below, with the money that is left then
        await run.note_fallback("interest", round_no, answer.llm)
        await run.say("interest", round_no, "revision", answer.say, {"days": answer.days})
        if any(o.get("hotel") for o in objections):
            await _rebook(run, round_no, answer.quotes)
        await _locate(run, days)
        days = await _evenings(run, round_no, await _fit(run, round_no, days))
    return days


async def _revise(
    run: Run, days: list[dict], objections: list[dict], hotels: list[dict]
) -> interest.Revision | None:
    """The Interest Agent's answer, or None when it failed: the plan so far is still a plan."""
    # Yalnız etiraz olunan item-ların kateqoriyalarına aid POI-lər (token qənaəti)
    names = {o["name"].casefold() for o in objections}
    categories = {i["category"] for d in days for i in d["items"] if i["name"].casefold() in names}
    pois = {c: run.pois[c] for c in categories if c in run.pois}
    try:
        return await asyncio.wait_for(
            interest.revise(run.trip, days, objections, pois, hotels=hotels, hotel_floor=run.hotel_floor),
            timeout=run.time_left(),
        )
    except Exception:
        logger.exception("Revision failed (trip=%s)", run.trip.id)
        return None


async def _settle(run: Run, days: list[dict]) -> list[dict]:
    """After the talks the code has the last word: days that are too long and plans over budget
    lose stops, and the user is told which."""
    days, too_long = logistics.trim(evening.strip(days), run.ctx)
    if too_long:
        await run.note("trimmed_time", 99, items=", ".join(too_long))
    days, too_expensive = budget.trim(run.trip, days, run.lodging)
    if too_expensive:
        await run.note("trimmed_budget", 99, items=", ".join(too_expensive))
    total = budget.total_cost(run.trip, days, run.lodging)
    if total > float(run.trip.budget):
        run.lodging["min_budget"] = budget.smallest_budget(run.trip, days, run.lodging)
        if not run.told_over:
            text = budget.over_budget_message(run.trip, total, days, run.lodging, run.quotes)
            await run.say("budget", 99, "objection", text, {"objections": [], "total": total})
    missing = await _missing_must_visits(run, days)
    if missing:
        await run.note("must_missing", 99, items=", ".join(missing))
    return await _evenings(run, 99, days)  # whatever was left out may have made room for one


async def _missing_must_visits(run: Run, days: list[dict]) -> list[str]:
    """Must-visit places that are not in the plan, neither by name nor at the same spot."""
    items = [i for d in days for i in d["items"]]
    missing = []
    for name in run.trip.must_visit or []:
        if any(i.get("must_visit") == name or same_place(i["name"], name) for i in items):
            continue
        spot = await geocode(name, run.trip.city)
        if spot is None or not any(
            i["lat"] is not None and haversine_km(spot, (i["lat"], i["lon"])) <= SAME_SPOT_KM for i in items
        ):
            missing.append(name)
    return missing


async def _finish(run: Run, days: list[dict], weather: list[dict | None]) -> None:
    """Planner: yekun cədvəl. It is saved before the closing words: a slow model must not lose it."""
    trip, lodging = run.trip, run.lodging
    schedule, total_cost = planner.build_schedule(
        trip, days, weather=weather, lodging=lodging,
        sunsets=[bases.fmt(e.sunset) if e.sunset is not None else None for e in run.about_evenings],
    )
    run.session.add(Itinerary(trip_id=trip.id, days=schedule, total_cost=total_cost, lodging=lodging))
    await run.session.commit()
    try:
        say, llm = await asyncio.wait_for(
            planner.summary_message(trip, schedule, total_cost, lodging), timeout=FINISH_RESERVE_S - 10
        )
    except TimeoutError:
        say, llm = planner.template_message(trip, schedule, total_cost, lodging), None
    await run.note_fallback("planner", 99, llm)
    await run.say("planner", 99, "final", say, _final_payload(schedule, total_cost, lodging))


def _final_payload(schedule: list[dict], total_cost: float, lodging: dict | None) -> dict:
    return {"days": schedule, "total_cost": total_cost, "lodging": lodging}
