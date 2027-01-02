"""Orchestrator negotiation axını — LLM və HTTP tam mock-lanır."""

import asyncio
from datetime import date

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app import orchestrator as orch
from app.agents.interest import Proposal, Revision
from app.llm.client import LLMError
from app.models import AgentMessage, Itinerary, Trip

from .conftest import make_item

CENTER = (41.9, 12.5)


def make_trip(budget=1000.0):
    return Trip(
        city="Rome",
        start_date=date(2026, 7, 20),
        end_date=date(2026, 7, 21),
        budget=budget,
        currency="USD",
        travelers=1,
        interests=["history"],
        language="en",
    )


def cheap_days():
    return [
        {"day": 1, "items": [
            make_item(name="Colosseum", est_cost=20, lat=41.90, lon=12.49),
            make_item(name="Pantheon", est_cost=10, lat=41.899, lon=12.477),
        ]},
        {"day": 2, "items": [make_item(name="Trevi", est_cost=5, lat=41.901, lon=12.483)]},
    ]


@pytest.fixture
def patched(monkeypatch):
    async def fake_geocode(name, city=""):
        return CENTER

    async def fake_geocode_near(name, center):
        return None

    async def fake_fetch_pois(center, interests):
        return {}

    async def fake_fetch_airport(center):
        return None

    async def fake_fetch_hotels(center):
        return []

    async def fake_get_daily(lat, lon, start, end):
        return [{"code": 61, "t_max": 24, "t_min": 15, "precip": 70}, None]

    async def fake_spots(center):
        return []

    async def fake_find_place(name, center):
        return None

    async def fake_zone(lat, lon):
        return "Europe/Rome"

    async def fake_rates(base):
        return {"USD": 1.1, "AZN": 1.9}

    async def fake_summary(trip, schedule, total_cost, lodging=None):
        return "final say", None

    async def fake_budget_obj(trip, total, objections):
        return "budget objection", None

    async def fake_logistics_obj(city, objections, lang="en"):
        return "logistics objection", None

    monkeypatch.setattr(orch, "geocode", fake_geocode)
    monkeypatch.setattr(orch, "geocode_near", fake_geocode_near)
    monkeypatch.setattr(orch, "fetch_pois", fake_fetch_pois)
    monkeypatch.setattr(orch, "fetch_airport", fake_fetch_airport)
    monkeypatch.setattr(orch, "fetch_hotels", fake_fetch_hotels)
    monkeypatch.setattr(orch, "get_daily", fake_get_daily)
    monkeypatch.setattr(orch, "get_rates", fake_rates)
    monkeypatch.setattr(orch, "fetch_evening_spots", fake_spots)
    monkeypatch.setattr(orch, "find_place", fake_find_place)
    monkeypatch.setattr(orch, "get_zone", fake_zone)
    monkeypatch.setattr(orch.planner, "summary_message", fake_summary)
    monkeypatch.setattr(orch.budget, "objection_message", fake_budget_obj)
    monkeypatch.setattr(orch.logistics, "objection_message", fake_logistics_obj)
    return monkeypatch


async def contents(session, trip_id):
    result = await session.execute(
        select(AgentMessage).where(AgentMessage.trip_id == trip_id).order_by(AgentMessage.id)
    )
    return [m.content for m in result.scalars().all()]


async def roles(session, trip_id):
    result = await session.execute(
        select(AgentMessage).where(AgentMessage.trip_id == trip_id).order_by(AgentMessage.id)
    )
    return [(m.agent, m.role) for m in result.scalars().all()]


async def test_happy_path(session, patched):
    captured = {}

    async def fake_propose(trip, num_days, pois=None, **told):
        captured.update(told)
        return Proposal("my proposal", cheap_days(), nightly=80.0)

    patched.setattr(orch.interest, "propose", fake_propose)

    trip = make_trip()
    session.add(trip)
    await session.commit()
    await orch._run(session, trip)

    rs = await roles(session, trip.id)
    assert ("interest", "proposal") in rs
    assert ("budget", "approval") in rs
    assert ("logistics", "approval") in rs
    assert ("planner", "final") in rs
    assert not any(r == "objection" for _, r in rs)

    itin = (await session.execute(select(Itinerary).where(Itinerary.trip_id == trip.id))).scalar_one()
    # aktivliklər 35 + otel (1 gecə × 1 otaq × 80) = 115
    assert itin.total_cost == 115.0
    # The screen shows the price the agent approved, so the message carries it
    approval = await session.scalar(
        select(AgentMessage).where(AgentMessage.trip_id == trip.id, AgentMessage.agent == "budget")
    )
    assert approval.payload == {"total": 115.0}
    (stay,) = itin.lodging["stays"]
    assert (stay["nights"], stay["nightly_est"], stay["total"]) == (1, 80.0, 80.0)
    assert stay["name"] is None  # no hotels found: an unnamed spot at the stops' centroid
    assert itin.lodging["total"] == 80.0 and itin.lodging["transfers"] == []
    assert trip.status == "done"

    # Flight times were not given: the defaults are used, said out loud and given to the LLM
    texts = await contents(session, trip.id)
    assert any("Arrival time not given — assuming 10:00" in t for t in texts)
    assert any("Departure time not given — assuming 20:00" in t for t in texts)
    assert "arrival at 10:00" in captured["arrival_text"]
    assert "at the airport by 17:30" in captured["arrival_text"]
    # Every day starts and ends at the hotel and carries its events
    assert [d["base"] for d in itin.days] == [0, 0]
    assert [e["kind"] for e in itin.days[0]["events"]] == ["arrival", "bag_drop"]
    assert [e["kind"] for e in itin.days[1]["events"]] == ["check_out", "bag_pickup", "departure"]

    # hava: gün 1 proqnozla saxlanılır, gün 2 None; precip 70 → yağış hint-i prompt-a gedir
    assert itin.days[0]["weather"] == {"code": 61, "t_max": 24, "t_min": 15, "precip": 70}
    assert itin.days[1]["weather"] is None
    assert "day(s) 1" in captured["weather_text"]


async def test_over_budget_triggers_revision(session, patched):
    expensive = [{"day": 1, "items": [make_item(name="Expensive", est_cost=500, lat=41.90, lon=12.49)]},
                 {"day": 2, "items": [make_item(name="Trevi", est_cost=5, lat=41.901, lon=12.483)]}]

    async def fake_propose(trip, num_days, pois=None, **told):
        return Proposal("proposal", expensive)

    async def fake_revise(trip, days, objections, pois=None, **told):
        return Revision("revised", cheap_days())

    patched.setattr(orch.interest, "propose", fake_propose)
    patched.setattr(orch.interest, "revise", fake_revise)

    trip = make_trip(budget=100.0)
    session.add(trip)
    await session.commit()
    await orch._run(session, trip)

    rs = await roles(session, trip.id)
    assert ("budget", "objection") in rs
    assert ("interest", "revision") in rs
    assert ("planner", "final") in rs
    assert trip.status == "done"


async def test_geocode_days_rejects_far_and_uses_llm_fallback(monkeypatch):
    far = (45.0, 15.0)  # mərkəzdən >80 km

    async def fake_geocode(name, city=""):
        return far

    async def fake_geocode_near(name, center):
        return None

    monkeypatch.setattr(orch, "geocode", fake_geocode)
    monkeypatch.setattr(orch, "geocode_near", fake_geocode_near)

    days = [{"day": 1, "items": [make_item(llm_lat=41.91, llm_lon=12.51)]}]
    await orch._geocode_days(days, "Rome", CENTER)
    item = days[0]["items"][0]
    # uzaq Nominatim nəticəsi rədd edilir, yaxın LLM koordinatı qəbul olunur
    assert (item["lat"], item["lon"]) == (41.91, 12.51)


async def test_apply_poi_coords_matches_casefold():
    days = [{"day": 1, "items": [make_item(name="Colosseum ")]}]
    orch._apply_poi_coords(days, {"history": [{"name": "colosseum", "lat": 41.89, "lon": 12.49}]})
    assert days[0]["items"][0]["lat"] == 41.89


async def test_apply_poi_coords_attaches_wiki():
    days = [{"day": 1, "items": [make_item(name="Trevi"), make_item(name="Naməlum")]}]
    pois = {"history": [{"name": "trevi", "lat": 41.9, "lon": 12.48, "wiki": "it:Fontana di Trevi"}]}
    orch._apply_poi_coords(days, pois)
    assert days[0]["items"][0]["wiki"] == "it:Fontana di Trevi"
    assert "wiki" not in days[0]["items"][1]


AIRPORT = {"name": "Fiumicino", "lat": 41.80, "lon": 12.25, "km_to_center": 22.6}
HOTELS = [{"name": "Hotel Centro", "lat": 41.9, "lon": 12.485}, {"name": "Hotel Lontano", "lat": 41.99, "lon": 12.7}]


async def test_hotels_airport_and_late_arrival(session, patched):
    async def fake_airport(center):
        return AIRPORT

    async def fake_hotels(center):
        return HOTELS

    async def fake_propose(trip, num_days, pois=None, **told):
        days = cheap_days() + [{"day": 3, "items": []}]
        return Proposal("my proposal", days, nightly=100.0, taxi_per_km=2.0)

    patched.setattr(orch, "fetch_airport", fake_airport)
    patched.setattr(orch, "fetch_hotels", fake_hotels)
    patched.setattr(orch.interest, "propose", fake_propose)

    trip = make_trip(budget=5000.0)
    trip.end_date = date(2026, 7, 22)
    trip.arrival_time, trip.departure_time = "19:30", "21:00"
    session.add(trip)
    await session.commit()
    await orch._run(session, trip)

    itin = (await session.execute(select(Itinerary).where(Itinerary.trip_id == trip.id))).scalar_one()
    lodging = itin.lodging
    assert [s["name"] for s in lodging["stays"]] == ["Hotel Centro"]
    assert lodging["stays"][0]["nights"] == 2
    assert lodging["airport"]["name"] == "Fiumicino"
    assert [t["kind"] for t in lodging["transfers"]] == ["arrival", "departure"]
    assert lodging["assumed"] == {"arrival": False, "departure": False}
    # Late arrival: day 1 has no sightseeing, its stops moved to day 2
    assert itin.days[0]["items"] == []
    assert [e["kind"] for e in itin.days[0]["events"]] == ["arrival", "check_in"]
    assert {"Colosseum", "Pantheon", "Trevi"} <= {i["name"] for i in itin.days[1]["items"]}
    assert itin.days[2]["events"][-1]["airport_by"] == "18:30"
    # Total = activities + hotel nights + estimated transfers
    assert float(itin.total_cost) == round(35 + 200 + lodging["transfers_total"], 2)

    texts = await contents(session, trip.id)
    assert any("Hotel Centro" in t and "Fiumicino" in t for t in texts)
    assert any(t.startswith("Moved to fit arrival/departure") for t in texts)
    assert not any("not given" in t for t in texts)


def proposes(patched, days, nightly=None):
    async def fake_propose(trip, num_days, pois=None, **told):
        return Proposal("proposal", days, nightly=nightly)

    patched.setattr(orch.interest, "propose", fake_propose)


def revises(patched, answer):
    async def fake_revise(trip, days, objections, pois=None, **told):
        if isinstance(answer, Exception):
            raise answer
        return Revision("revised", answer)

    patched.setattr(orch.interest, "revise", fake_revise)


async def plan(session, trip):
    session.add(trip)
    await session.commit()
    await orch._run(session, trip)
    itinerary = (await session.execute(select(Itinerary).where(Itinerary.trip_id == trip.id))).scalar_one()
    names = [[i["name"] for i in d["items"]] for d in itinerary.days]
    return names, float(itinerary.total_cost), await contents(session, trip.id)


def expensive_days():
    return [
        {"day": 1, "items": [
            make_item(name="Opera", est_cost=300, lat=41.90, lon=12.49),
            make_item(name="Pantheon", est_cost=10, lat=41.899, lon=12.477),
        ]},
        {"day": 2, "items": [make_item(name="Trevi", est_cost=5, lat=41.901, lon=12.483)]},
    ]


@pytest.mark.parametrize("failure", [RuntimeError("both providers down"), TimeoutError()])
async def test_failed_revision_keeps_the_plan(session, patched, failure):
    proposes(patched, expensive_days())
    revises(patched, failure)
    trip = make_trip(budget=100.0)
    names, total, texts = await plan(session, trip)
    assert trip.status == "done"
    assert any(t.startswith("No usable alternatives") for t in texts)
    assert names == [["Pantheon"], ["Trevi"]] and total == 15  # the code still keeps the budget


async def test_plan_ends_within_budget_even_if_the_talks_do_not(session, patched):
    proposes(patched, expensive_days())
    revises(patched, expensive_days())
    names, total, texts = await plan(session, make_trip(budget=100.0))
    assert "Left out to stay within the budget: Opera." in texts
    assert names == [["Pantheon"], ["Trevi"]] and total == 15


async def test_hotel_over_budget_is_said_once_without_pointless_rounds(session, patched):
    proposes(patched, cheap_days(), nightly=500.0)
    revises(patched, AssertionError("nothing to revise"))
    names, total, texts = await plan(session, make_trip(budget=100.0))
    assert sum("The hotel and transfers alone" in t for t in texts) == 1
    assert len(names[0]) == 2 and total == 535  # leaving places out would not help


async def test_flights_without_free_time_still_give_a_plan(session, patched):
    proposes(patched, [{"day": 1, "items": []}, {"day": 2, "items": []}], nightly=80.0)
    trip = make_trip()
    trip.arrival_time, trip.departure_time = "19:30", "12:00"
    names, total, texts = await plan(session, trip)
    assert names == [[], []] and total == 80
    assert any(t.startswith("These flight times leave no room") for t in texts)


async def test_missing_must_visit_is_reported(session, patched):
    spots = {"Colosseum": (41.90, 12.49), "Ostia Antica": (41.75, 12.29)}

    async def fake_geocode(name, city=""):
        return spots.get(name, CENTER)

    patched.setattr(orch, "geocode", fake_geocode)
    days = cheap_days()
    days[0]["items"][0]["name"] = "Colosseo"  # another name for the same spot
    proposes(patched, days)
    trip = make_trip()
    trip.must_visit = ["Colosseum", "Ostia Antica"]
    _, _, texts = await plan(session, trip)
    assert "Could not fit from your must-visit list: Ostia Antica." in texts


async def test_the_place_next_door_is_not_the_must_visit_one(session, patched):
    cistern, hagia_sophia = (41.0084, 28.9779), (41.0086, 28.9802)  # 190 m apart

    async def fake_geocode(name, city=""):
        return hagia_sophia if name == "Hagia Sophia" else cistern

    patched.setattr(orch, "geocode", fake_geocode)
    days = [
        {"day": 1, "items": [make_item(name="Basilica Cistern", lat=cistern[0], lon=cistern[1])]},
        {"day": 2, "items": []},
    ]
    proposes(patched, days)
    trip = make_trip()
    trip.must_visit = ["Hagia Sophia"]
    _, _, texts = await plan(session, trip)
    assert "Could not fit from your must-visit list: Hagia Sophia." in texts


async def test_budget_out_of_reach_keeps_the_stops_and_says_so(session, patched):
    async def template(trip, schedule, total_cost, lodging=None):
        return orch.planner.template_message(trip, schedule, total_cost, lodging), None

    patched.setattr(orch.planner, "summary_message", template)
    days = expensive_days()
    days[1]["items"][0]["est_cost"] = 200  # the only stop of its day, so it stays
    proposes(patched, days)
    revises(patched, days)
    names, total, texts = await plan(session, make_trip(budget=100.0))
    assert names == [["Opera", "Pantheon"], ["Trevi"]] and total == 510
    assert not any(t.startswith("Left out to stay within the budget") for t in texts)
    assert "over your budget of 100.0 USD" in texts[-1]
    # Pantheon (10) and Trevi (200) are the least this plan can be cut down to
    assert "smallest budget that would work is about 210.0 USD" in texts[-1]


async def test_run_short_of_time_finishes_with_what_it_has(session, patched):
    patched.setattr(orch.settings, "planning_timeout_s", orch.FINISH_RESERVE_S)
    proposes(patched, expensive_days())
    revises(patched, AssertionError("no time for this"))
    _, total, texts = await plan(session, make_trip(budget=100.0))
    assert any(t.startswith("Planning is taking too long") for t in texts)
    assert total == 15


async def test_run_short_of_time_words_its_objections_without_a_model(session, patched):
    async def no_model(*args, **kwargs):
        raise AssertionError("no time for this")

    patched.setattr(orch.settings, "planning_timeout_s", orch.FINISH_RESERVE_S)
    patched.setattr(orch.budget, "objection_message", no_model)
    patched.setattr(orch.logistics, "objection_message", no_model)
    days = expensive_days() + [{"day": 3, "items": []}]
    days[1]["items"] += [make_item(name=n, est_cost=0, duration_min=600, lat=41.9, lon=12.5) for n in "AB"]
    proposes(patched, days)
    trip = make_trip(budget=100.0)
    trip.end_date = date(2026, 7, 22)
    _, _, texts = await plan(session, trip)
    assert any(t.startswith("Total cost 315 USD exceeds the budget") and "Opera" in t for t in texts)
    assert any(t.startswith("Day 2") and "does not fit the time available" in t for t in texts)


async def test_slow_closing_words_do_not_lose_the_plan(session, patched):
    async def never(trip, schedule, total_cost, lodging=None):
        saved = await session.scalar(select(Itinerary).where(Itinerary.trip_id == trip.id))
        assert saved is not None  # written before the model is asked
        await asyncio.sleep(60)

    patched.setattr(orch, "FINISH_RESERVE_S", 10.05)
    patched.setattr(orch.planner, "summary_message", never)
    proposes(patched, cheap_days())
    trip = make_trip()
    _, _, texts = await plan(session, trip)
    assert trip.status == "done"
    assert texts[-1].startswith("The final route is ready")


async def test_second_area_gets_its_own_hotel_search(session, patched):
    asked = []

    async def fake_hotels(center):
        asked.append(center)
        return [{"name": f"Hotel {len(asked)}", "lat": center[0], "lon": center[1]}]

    far = (42.1, 12.9)
    days = [
        {"day": n, "items": [make_item(name=f"P{n}", est_cost=0, lat=spot[0], lon=spot[1])]}
        for n, spot in enumerate([CENTER, far] * 3, start=1)
    ]
    patched.setattr(orch, "fetch_hotels", fake_hotels)
    proposes(patched, days)
    trip = make_trip()
    trip.end_date = date(2026, 7, 25)
    await plan(session, trip)
    itinerary = (await session.execute(select(Itinerary).where(Itinerary.trip_id == trip.id))).scalar_one()
    assert len(asked) == 2
    assert {s["name"] for s in itinerary.lodging["stays"]} == {"Hotel 1", "Hotel 2"}


async def test_user_hears_that_the_models_are_down(engine, patched):
    maker = async_sessionmaker(engine, expire_on_commit=False)

    async def no_answer(session, trip):
        raise LLMError("openai", "http_500", "the provider's own words")

    patched.setattr(orch, "_run", no_answer)
    async with maker() as s:
        trip = make_trip()
        s.add(trip)
        await s.commit()
    await orch.run_trip_planning(trip.id, maker)
    async with maker() as s:
        last = (await contents(s, trip.id))[-1]
        assert last.startswith("The AI models are not answering") and "own words" not in last
        assert (await s.get(Trip, trip.id)).status == "failed"


async def test_user_hears_about_a_failure_after_a_database_error(engine, patched):
    """A rollback expires the trip, and reading its language then used to hide the message."""
    maker = async_sessionmaker(engine, expire_on_commit=False)

    async def broken(session, trip):
        await session.execute(text("SELECT * FROM no_such_table"))

    patched.setattr(orch, "_run", broken)
    async with maker() as s:
        trip = make_trip()
        trip.language = "az"
        s.add(trip)
        await s.commit()
    await orch.run_trip_planning(trip.id, maker)
    async with maker() as s:
        assert (await contents(s, trip.id))[-1].startswith("Gözlənilməz xəta")
        assert (await s.get(Trip, trip.id)).status == "failed"


async def last_messages(maker, trip_id):
    async with maker() as s:
        rows = await s.scalars(select(AgentMessage).where(AgentMessage.trip_id == trip_id).order_by(AgentMessage.id))
        return rows.all(), (await s.get(Trip, trip_id)).status


async def saved_trip(maker):
    async with maker() as s:
        trip = make_trip()
        s.add(trip)
        await s.commit()
        return trip.id


@pytest.mark.parametrize("failure", ["time limit", "error"])
async def test_a_saved_plan_is_done_even_if_the_run_breaks_after_it(engine, patched, failure):
    """The time limit of the whole run may end it while the closing words are still being written."""
    maker = async_sessionmaker(engine, expire_on_commit=False)

    async def closing_words(trip, schedule, total_cost):
        if failure == "error":
            raise RuntimeError("broken")
        await asyncio.sleep(60)

    patched.setattr(orch.planner, "summary_message", closing_words)
    patched.setattr(orch.settings, "planning_timeout_s", 2)
    proposes(patched, cheap_days(), nightly=80.0)
    trip_id = await saved_trip(maker)
    await orch.run_trip_planning(trip_id, maker)

    messages, status = await last_messages(maker, trip_id)
    async with maker() as s:
        itinerary = await s.scalar(select(Itinerary).where(Itinerary.trip_id == trip_id))
    last = messages[-1]
    assert status == "done"
    assert (last.agent, last.round, last.role) == ("planner", 99, "final")
    assert last.content.startswith("The final route is ready: 2 days, total cost ~115.0 USD")
    assert last.payload == {"days": itinerary.days, "total_cost": 115.0, "lodging": itinerary.lodging}
    assert not any(m.content.startswith(("Unexpected", "The AI models")) for m in messages)


async def test_closing_words_are_not_said_twice(engine, patched):
    maker = async_sessionmaker(engine, expire_on_commit=False)
    set_status = orch.set_status

    async def breaks_at_the_end(session, trip, status):
        if status == "done":
            patched.setattr(orch, "set_status", set_status)
            raise RuntimeError("connection lost")
        await set_status(session, trip, status)

    patched.setattr(orch, "set_status", breaks_at_the_end)
    proposes(patched, cheap_days())
    trip_id = await saved_trip(maker)
    await orch.run_trip_planning(trip_id, maker)
    messages, status = await last_messages(maker, trip_id)
    assert status == "done"
    assert [m.content for m in messages if m.role == "final"] == ["final say"]
