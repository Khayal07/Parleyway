"""One light stop after dark for every full day: which place, when, and what it may cost. No LLM, no HTTP."""

from datetime import date

import pytest
from sqlalchemy import select

from app import orchestrator as orch
from app.agents import bases, budget, evening, interest, logistics, planner
from app.agents.evening import Day, Spot, Wishes
from app.agents.interest import Proposal, Revision
from app.llm import prompts
from app.models import AgentMessage, Itinerary, Trip

from .bases_helpers import CENTER, ctx_for, kinds, lodging_for, near
from .conftest import make_item, register_user
from .test_api_trips import owner_id
from .test_orchestrator import patched  # noqa: F401

START = date(2027, 1, 8)  # a Friday
SUNSET = 16 * 60 + 55


def spot(name, kind="square", k=1, cost=0.0, **kw):
    return Spot(name, kind, CENTER[0] - 0.003 * k, CENTER[1] - 0.002 * k, cost, **{"suggested": True, **kw})


def days(*stops_per_day):
    return [
        {"day": n, "items": [near(f"Stop {n}{k}", k) for k in range(count)]}
        for n, count in enumerate(stops_per_day, 1)
    ]


def add(plan, spots, ctx=None, about=None, wishes=None, money=1000.0):
    ctx = ctx or ctx_for(len(plan) + 1)  # the day of the flight home is not part of the plan here
    about = about or [Day(SUNSET)] * len(plan)
    return evening.add(plan, ctx, spots, about, wishes or Wishes(), money, START)


def evenings(plan):
    return {d["day"]: i["name"] for d in plan for i in d["items"] if i.get("evening")}


# ---------- which day ----------

def test_every_full_day_gets_its_own_place():
    plan, without = add(days(2, 2, 2), [spot("Navona", k=1), spot("Ponte", "bridge", 2), spot("Corso", "street", 3)])
    assert sorted(evenings(plan).values()) == ["Corso", "Navona", "Ponte"]
    assert without == []
    assert all(d["items"][-1].get("evening") for d in plan)


def test_no_evening_after_a_late_landing_or_before_the_flight_home():
    spots = [spot("Navona", k=1), spot("Ponte", "bridge", 2), spot("Corso", "street", 3)]
    plan, without = add(days(0, 2, 1), spots, ctx_for(3, arrival="18:30", departure="20:00"))
    assert list(evenings(plan)) == [2] and without == []
    plan, _ = add(days(1, 2, 1), spots, ctx_for(3, arrival="11:00", departure="20:00"))
    assert list(evenings(plan)) == [1, 2]


def test_a_day_with_a_bar_already_has_its_evening():
    plan = days(1)
    plan[0]["items"].append({**near("Old Bar", 2), "category": "nightlife"})
    assert evenings(add(plan, [spot("Navona")])[0]) == {}


def test_says_which_day_stays_without():
    plan, without = add(days(1, 1), [spot("Navona")])
    assert len(evenings(plan)) == 1 and without == [2]


def test_a_small_town_moves_its_viewpoint_into_the_evening():
    plan = days(2)
    plan[0]["items"][1].update(name="Sunset Point", est_cost=7)
    places = [spot("Sunset Point", "viewpoint", cost=7)]
    after, without = add(plan, places, wishes=Wishes(travelers=2), money=0)  # it was paid for already
    assert [i["name"] for i in after[0]["items"]] == ["Stop 10", "Sunset Point"] and without == []
    assert after[0]["items"][1]["evening"]["kind"] == "viewpoint"
    assert len(plan[0]["items"]) == 2 and "evening" not in plan[0]["items"][1]
    # never the only stop of a day, nor one the user asked for
    assert add([{"day": 1, "items": plan[0]["items"][1:]}], places)[1] == [1]
    plan[0]["items"][1]["must_visit"] = "Sunset Point"
    assert add(plan, places)[1] == [1]


# ---------- which place ----------

@pytest.mark.parametrize("bad", [
    spot("Far", k=30),  # about 10 km away
    spot("Stop 10"),  # already in the plan
    spot("Villa", "park", hours="Mo-Su 07:00-18:00"),
    spot("Giardino", "park", hours="sunrise-sunset"),
    spot("Parco", "park", gated=True, suggested=False),  # nobody knows when it closes
    spot("Hated"),
])
def test_places_that_do_not_work_after_dark_are_left_out(bad):
    plan, without = add(days(1), [bad], wishes=Wishes(avoid=["Hated"]))
    assert evenings(plan) == {} and without == [1]


def test_a_park_with_lights_on_is_fine():
    assert evenings(add(days(1), [spot("Villa", "park", hours="24/7", gated=True)])[0]) == {1: "Villa"}


def test_never_more_than_the_money_that_is_left():
    places = [spot("Trattoria", "dinner", 1, cost=30), spot("Navona", k=6)]
    foodie = Wishes(interests=["food"], travelers=2)
    assert evenings(add(days(1), places, wishes=foodie, money=60)[0]) == {1: "Trattoria"}
    assert evenings(add(days(1), places, wishes=foodie, money=59)[0]) == {1: "Navona"}
    assert evenings(add(days(1), places, wishes=foodie, money=-20)[0]) == {1: "Navona"}


def test_the_money_is_shared_by_all_evenings():
    places = [spot("One", "dinner", 1, cost=30), spot("Two", "dinner", 2, cost=30)]
    plan, without = add(days(1, 1), places, wishes=Wishes(interests=["food"], travelers=1), money=45)
    assert len(evenings(plan)) == 1 and without == [2]


def test_dinner_only_where_the_day_has_none():
    places = [spot("Trattoria", "dinner", 1, cost=10), spot("Navona", k=2)]
    plan = days(1)
    plan[0]["items"][0]["category"] = "food"
    assert evenings(add(plan, places, wishes=Wishes(interests=["food"]))[0]) == {1: "Navona"}


def test_rain_and_cold_go_indoors_or_stay_short():
    places = [spot("Galleria", "arcade", 4), spot("Navona", k=1)]
    wet = [Day(SUNSET, harsh=True)]
    assert evenings(add(days(1), places)[0]) == {1: "Navona"}
    assert evenings(add(days(1), places, about=wet)[0]) == {1: "Galleria"}
    plan, _ = add(days(1), places[1:], about=wet)
    assert plan[0]["items"][-1]["duration_min"] == evening.SHORT_MIN


def test_what_counts_as_cold():
    assert evening.is_cold({"t_max": 2, "t_min": -4})
    assert not evening.is_cold({"t_max": 9, "t_min": 0})
    assert not evening.is_cold(None) and not evening.is_cold({"t_max": None, "t_min": 1})


def test_pace_and_nightlife():
    bar, walk = spot("Pub", "bar", 2, cost=15), spot("Navona", k=1)
    night = Wishes(interests=["nightlife"])
    plan, _ = add(days(1), [walk, bar], wishes=night)
    stop = plan[0]["items"][-1]
    assert (stop["name"], stop["category"], stop["evening"]["from"]) == ("Pub", "nightlife", "21:00")
    calm = Wishes(interests=["nightlife"], pace="relaxed")
    stop = add(days(1), [bar], wishes=calm)[0][0]["items"][-1]
    assert (stop["evening"]["from"], stop["duration_min"]) == ("20:00", 60)
    assert add(days(1), [walk], wishes=calm)[0][0]["items"][-1]["duration_min"] == 45


# ---------- the idea and the map ----------

def test_only_what_the_map_knows():
    idea = {"name": "Navona", "kind": "square", "est_cost": 0}
    at = {"lat": 41.9, "lon": 12.47, "hours": None}
    assert evening.spot_from(idea, None) is None
    assert evening.spot_from(idea, {**at, "type": "museum"}) is None
    assert evening.spot_from(idea, {**at, "type": "square"}).lat == 41.9
    assert not evening.spot_from(idea, {**at, "type": "park"}).gated  # a square with trees
    assert evening.spot_from({**idea, "kind": "park"}, {**at, "type": "park"}).gated


def test_ideas_of_the_agent_are_checked():
    raw = [
        {"name": "Navona", "kind": "square", "est_cost": 0}, {"name": "navona", "kind": "square"},
        {"name": "Trattoria", "kind": "dinner", "est_cost": 0},  # a dinner is not free
        {"name": "Louvre", "kind": "museum", "est_cost": 0}, {"name": "Corso", "kind": "Street", "est_cost": 0},
        "nonsense", {"kind": "square"}, {"name": "Hated", "kind": "square", "est_cost": 0},
    ]
    assert [(i["name"], i["kind"]) for i in interest._parse_evenings(raw, ["Hated"])] == [
        ("Navona", "square"), ("Corso", "street"),
    ]
    assert interest._parse_evenings(None, []) == []


def test_prompt_follows_interests_and_weather():
    text = prompts.evening_block(5, [{"name": "Navona", "kind": "square"}], [2], ["Nightlife", "food"])
    assert "suggest 5 light places" in text and "Navona (square)" in text
    assert "at least 3 of them bars" in text and "dinner place" in text and "day(s) 2" in text
    assert prompts.evening_block(0, [], [], []) == ""


async def test_closing_words_know_every_time(monkeypatch):
    seen = {}

    async def fake(system, user, *args, **kw):
        seen["user"] = user
        return "ok", None

    monkeypatch.setattr(planner, "ask_text", fake)
    trip = Trip(city="Rome", start_date=START, end_date=START, budget=10, currency="EUR", travelers=1, language="en")
    plan, _ = add(days(1, 0), [spot("Navona")], ctx_for(3), [Day(SUNSET), Day(SUNSET)])
    schedule, total = planner.build_schedule(trip, plan)
    await planner.summary_message(trip, schedule, total)
    assert "Day 1: 09:30 Stop 10, 18:00 Navona (evening)" in seen["user"]
    assert "Day 2: only the flight and the hotel" in seen["user"]


def test_streets_of_the_map_need_the_word_of_the_agent():
    place = {"name": "Via Nova", "kind": "street", "lat": CENTER[0], "lon": CENTER[1] + 0.005, "hours": None}
    assert add(days(1), [evening.spot_from_map(place)])[1] == [1]
    assert add(days(1), [evening.spot_from_map({**place, "kind": "square"})])[1] == []


# ---------- the time ----------

def test_a_free_break_at_the_hotel_then_the_way_there_and_back():
    plan, _ = add(days(2), [spot("Navona")])
    line = bases.simulate_day(ctx_for(2), 1, plan[0]["items"])
    rest = next(e for e in line.events if e["kind"] == "free_time")
    last_stop = line.starts[1] + 90
    assert rest["place"] == "Hotel Centro" and rest["at"] == "evening"
    assert bases.to_min(rest["time"]) > last_stop
    assert bases.to_min(rest["until"]) - bases.to_min(rest["time"]) >= bases.BREAK_MIN
    assert line.starts[2] == 18 * 60 > bases.to_min(rest["until"])
    assert line.end > line.starts[2] + 60  # and back to the hotel
    assert all(a + 90 <= b for a, b in zip(line.starts, line.starts[1:]))


@pytest.mark.parametrize("kind, sunset, start", [
    ("viewpoint", 17 * 60 + 2, "16:45"),  # there before the sun goes down
    ("viewpoint", 20 * 60 + 48, "20:30"),
    ("square", 16 * 60 + 55, "18:00"),
    ("square", 19 * 60 + 12, "19:30"),
    ("square", 23 * 60, "20:45"),  # a northern summer does not get dark
    ("square", None, "18:15"),
    ("dinner", 16 * 60, "19:00"),
])
def test_goes_by_the_real_sunset(kind, sunset, start):
    assert bases.fmt(evening._earliest(kind, sunset, Wishes())) == start


def test_after_a_long_day_the_evening_starts_later():
    plan, _ = add(days(4), [spot("Navona")])
    line = bases.simulate_day(ctx_for(2), 1, plan[0]["items"])
    assert line.fits and line.starts[-1] >= line.starts[-2] + 90 + bases.BREAK_MIN


def test_evening_without_stops_before_it_needs_no_break():
    plan, _ = add(days(0), [spot("Navona")], ctx_for(2, arrival="16:30"), [Day(SUNSET)])
    line = bases.simulate_day(ctx_for(2, arrival="16:30"), 1, plan[0]["items"])
    assert "free_time" not in kinds(line) and line.starts[0] >= 18 * 60


def test_works_without_a_hotel():
    item = {**near("Navona"), "evening": {"kind": "square", "from": "18:00"}}
    line = bases.simulate_day(None, 1, [item, near("Forum")])
    assert [i["name"] for i in line.items] == ["Forum", "Navona"] and line.starts[1] == 18 * 60


# ---------- the other agents ----------

def test_logistics_counts_the_evening_and_gives_it_up_first():
    plan, _ = add(days(2), [spot("Navona")])
    ok, stats, _ = logistics.check(plan, "en", ctx_for(2))
    assert ok and stats[0]["back"] > "19:00"
    for lang, words in (("en", "back to the hotel: day 1 back by"), ("az", "gün 1")):
        assert words in logistics.approval_message(stats, lang)
    late = {**plan[0]["items"][-1], "evening": {"kind": "square", "from": "23:00"}}
    days_ = [{"day": 1, "items": [*plan[0]["items"][:-1], late]}]
    ok, _, objections = logistics.check(days_, "en", ctx_for(2))
    assert not ok and objections[0]["name"] == "Navona"


def test_budget_never_asks_for_a_cheaper_evening():
    trip = Trip(city="Rome", start_date=START, end_date=START, budget=10, currency="EUR", travelers=1, language="en")
    plan = [{"day": 1, "items": [near("Forum"), {**near("Pub", 1), "est_cost": 50, "evening": {"kind": "bar", "from": "21:00"}}]}]
    _, _, objections = budget.check(trip, plan)
    assert [o["name"] for o in objections] == ["Forum"]


def test_schedule_carries_the_sunset():
    trip = Trip(city="Rome", start_date=START, end_date=START, budget=10, currency="EUR", travelers=1, language="en")
    plan, _ = add(days(1), [spot("Navona")])
    schedule, _ = planner.build_schedule(trip, plan, sunsets=["16:55"])
    assert schedule[0]["sunset"] == "16:55" and schedule[0]["items"][-1]["evening"]["kind"] == "square"
    assert "sunset" not in planner.build_schedule(trip, days(1))[0][0]


# ---------- the whole run ----------

async def plan_rome(session, patched, offer, *answers, language="en", **fields):  # noqa: F811
    asked = []

    async def propose(trip, num_days, pois=None, **told):
        asked.append(told)
        return offer

    async def revise(trip, days, objections, pois=None, **told):
        asked.append(days)
        return answers[len(asked) - 2]

    async def spots(center):
        return [{"name": "Navona", "kind": "square", "lat": 41.902, "lon": 12.498, "hours": None}]

    async def find(name, center):
        return {"Ponte": {"lat": 41.903, "lon": 12.497, "type": "bridge", "hours": None}}.get(name)

    for name, fake in (("fetch_evening_spots", spots), ("find_place", find)):
        patched.setattr(orch, name, fake)
    patched.setattr(orch.interest, "propose", propose)
    patched.setattr(orch.interest, "revise", revise)
    trip = Trip(**{
        "city": "Rome", "start_date": START, "end_date": date(2027, 1, 10), "budget": 1000.0, "currency": "EUR",
        "travelers": 2, "interests": ["history"], "language": language, **fields,
    })
    session.add(trip)
    await session.commit()
    await orch._run(session, trip)
    plan = await session.scalar(select(Itinerary).where(Itinerary.trip_id == trip.id))
    messages = (await session.scalars(
        select(AgentMessage).where(AgentMessage.trip_id == trip.id).order_by(AgentMessage.id))).all()
    return plan, messages, asked


def stops(cost=10):
    return [{"day": d, "items": [make_item(name=f"Stop {d}", est_cost=cost, lat=41.9, lon=12.5)]} for d in (1, 2, 3)]


IDEAS = [{"name": "Ponte", "kind": "bridge", "est_cost": 0}, {"name": "Made up", "kind": "square", "est_cost": 0}]


@pytest.mark.parametrize("language, says", [("en", "For the evenings: day 1 "), ("az", "Axşamlar üçün: gün 1 ")])
async def test_run_adds_evenings_from_the_map(session, patched, language, says):  # noqa: F811
    plan, messages, asked = await plan_rome(
        session, patched, Proposal("p", stops(), nightly=50, evenings=IDEAS), language=language)
    assert sorted(evenings(plan.days).values()) == ["Navona", "Ponte"]  # the last day ends at the airport
    assert list(evenings(plan.days)) == [1, 2]
    assert plan.days[0]["sunset"] == "16:55"
    assert sum(m.content.startswith(says) for m in messages) == 1  # said once, it did not change
    assert "suggest 4 light places" in asked[0]["evening_text"]


async def test_evenings_come_back_after_a_revision_and_keep_the_budget(session, patched):  # noqa: F811
    dear = [{"name": "Ponte", "kind": "dinner", "est_cost": 40}]
    offer = Proposal("p", stops(200), nightly=50, evenings=dear)
    plan, _, _ = await plan_rome(
        session, patched, offer, Revision("r", stops(30)), budget=400.0, interests=["food"])
    assert float(plan.total_cost) <= 400 and len(evenings(plan.days)) >= 1


async def test_no_money_left_means_a_free_place(session, patched):  # noqa: F811
    dear = [{"name": "Ponte", "kind": "dinner", "est_cost": 40}]
    plan, _, _ = await plan_rome(
        session, patched, Proposal("p", stops(0), nightly=50, evenings=dear), budget=130.0, interests=["food"])
    assert set(evenings(plan.days).values()) == {"Navona"} and float(plan.total_cost) <= 130


# ---------- changing the plan ----------

async def saved_trip(client, session, plan, sunsets=None):
    headers = await register_user(client)
    trip = Trip(
        city="Rome", start_date=START, end_date=date(2027, 1, 9), budget=900.0, currency="EUR", travelers=2,
        interests=[], language="en", status="done", user_id=await owner_id(client, headers),
    )
    session.add(trip)
    await session.commit()
    lodging = {**lodging_for(2), "total": 0, "stays_total": 0, "transfers_total": 0}
    schedule, total = planner.build_schedule(trip, plan, lodging=lodging, sunsets=sunsets)
    session.add(Itinerary(trip_id=trip.id, days=schedule, total_cost=total, lodging=lodging))
    await session.commit()
    return trip, headers


async def edit(client, trip, headers, *names):
    body = {"days": [{"day": n, "items": items} for n, items in enumerate(names, 1)]}
    resp = await client.patch(f"/api/trips/{trip.id}/itinerary", json=body, headers=headers)
    assert resp.status_code == 200, resp.text
    return resp.json()["days"]


async def test_evening_can_be_moved_and_removed(client, session):
    plan = days(2, 1)
    plan[0]["items"].append(add(days(1), [spot("Navona")])[0][0]["items"][-1])
    trip, headers = await saved_trip(client, session, plan, ["16:55", "16:56"])

    one, two = await edit(client, trip, headers, ["Stop 10", "Stop 11"], ["Navona", "Stop 20"])
    assert [i["name"] for i in two["items"]] == ["Stop 20", "Navona"]  # the evening stays last
    assert two["items"][1]["start_time"] >= "18:00" and two["items"][1]["evening"]["kind"] == "square"
    assert any(e["kind"] == "free_time" for e in two["events"])
    assert not any(e["kind"] == "free_time" for e in one["events"])
    assert (one["sunset"], two["sunset"]) == ("16:55", "16:56")

    _, two = await edit(client, trip, headers, ["Stop 10", "Stop 11"], ["Stop 20"])
    assert [i["name"] for i in two["items"]] == ["Stop 20"] and not any(e["kind"] == "free_time" for e in two["events"])


async def test_shared_trip_shows_the_evening(client, session):
    plan = days(1, 1)
    plan[0]["items"].append(add(days(1), [spot("Navona")])[0][0]["items"][-1])
    trip, headers = await saved_trip(client, session, plan, ["16:55", "16:56"])
    token = (await client.post(f"/api/trips/{trip.id}/share", headers=headers)).json()["token"]
    day = (await client.get(f"/api/trips/shared/{token}")).json()["itinerary"]["days"][0]
    assert day["sunset"] == "16:55" and day["items"][-1]["evening"]["kind"] == "square"


async def test_old_trip_is_unchanged(client, session):
    trip, headers = await saved_trip(client, session, days(2, 1))
    one, two = await edit(client, trip, headers, ["Stop 11", "Stop 10"], ["Stop 20"])
    assert "sunset" not in one and [i["name"] for i in one["items"]] == ["Stop 11", "Stop 10"]
    assert not any(i.get("evening") for d in (one, two) for i in d["items"])
