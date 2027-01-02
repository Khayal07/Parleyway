"""The hotel has to fit the budget: a price limit before the proposal, an objection to a hotel that is
too expensive, a cheaper real one, and plain words when there is none. No LLM, no HTTP."""

from datetime import date

import pytest
from sqlalchemy import select

from app import orchestrator as orch
from app.agents import bases, budget, interest
from app.agents.interest import Proposal, Revision
from app.llm import prompts
from app.models import AgentMessage, Itinerary, Trip

from .conftest import make_item
from .test_orchestrator import patched  # noqa: F401

CENTER = (41.9, 12.5)
AIRPORT = {"name": "Fiumicino", "lat": 41.80, "lon": 12.25, "km_to_center": 23.5}


def hotel(name, k=0, kind="hotel", stars=None):
    return {"name": name, "lat": 41.9 + 0.002 * k, "lon": 12.5, "kind": kind, "stars": stars}


GRAND, MID, PIA, BUNK = (
    hotel("Grand Hotel", 1, stars=4), hotel("Hotel Milo", 2, stars=3),
    hotel("Casa Pia", 3, "guest_house"), hotel("Bunk Hostel", 4, "hostel"),
)
HOTELS = [GRAND, MID, PIA, BUNK]


def rome(**kw):
    """The trip that ended at 665 EUR on the live site."""
    fields = {
        "city": "Rome", "start_date": date(2027, 1, 8), "end_date": date(2027, 1, 10), "budget": 500.0,
        "currency": "EUR", "travelers": 2, "interests": ["history", "food"], "language": "en",
    }
    return Trip(**{**fields, **kw})


def stops(cost=15):
    return [
        {"day": d, "items": [make_item(name=f"Stop {d}{x}", est_cost=cost, lat=41.9, lon=12.5) for x in "ab"[: 1 + (d == 2)]]}
        for d in (1, 2, 3)
    ]


# ---------- the limit ----------

def test_limit_leaves_room_for_transfers_and_activities():
    # (500 - 100 transfers - 125 for places and food) / 2 nights
    assert budget.nightly_limit(rome(), 3, 100) == 137
    assert budget.nightly_limit(rome(), 3, 100, activities=60) == 170  # the plan needs less than a quarter
    assert budget.nightly_limit(rome(travelers=3), 3, 100) == 68  # two rooms
    assert budget.nightly_limit(rome(), 3, 600) == 0
    assert budget.nightly_limit(rome(), 1, 0) is None  # no night


def test_transfers_are_guessed_until_the_fare_is_known():
    times = bases.resolve_times(None, None, 3)
    middle = [{"lat": 41.9, "lon": 12.5, "from_day": 1, "to_day": 3}]
    known = budget.rough_transfers(rome(), 3, middle, AIRPORT, CENTER, times, 1.5)
    assert 70 < known < 80  # two rides of about 23 km
    assert budget.rough_transfers(rome(), 3, middle, AIRPORT, CENTER, times, None) == 75  # 15 % of the budget
    assert budget.rough_transfers(rome(), 3, middle, None, CENTER, times, 1.5) == 0


# ---------- which hotels are offered, and which one is taken ----------

def test_candidates_mix_simple_and_better_hotels():
    far = {**hotel("Far away"), "lat": 42.5}
    names = [h["name"] for h in bases.hotel_candidates([*HOTELS, far], CENTER)]
    assert names == ["Grand Hotel", "Casa Pia", "Hotel Milo", "Bunk Hostel"]
    cheap = bases.hotel_candidates(HOTELS, CENTER, skip={"casa pia"}, cheap=True)
    assert [h["name"] for h in cheap] == ["Bunk Hostel", "Hotel Milo"]


@pytest.mark.parametrize(("limit", "expected"), [
    (250, ("Grand Hotel", 220)),  # the first choice fits
    (130, ("Hotel Milo", 120)),  # the first one that fits
    (40, ("Casa Pia", 70)),  # none fits: the cheapest, at its real price
])
def test_hotel_is_chosen_by_its_own_price(limit, expected):
    quotes = {"grand hotel": 220, "hotel milo": 120, "casa pia": 70}
    found, price = bases.choose_hotel({"lat": 41.9, "lon": 12.5}, HOTELS, 99, quotes, limit)
    assert (found["name"], price) == expected


def test_hotel_without_a_price_of_its_own_gets_the_typical_one():
    base = {"lat": 41.9, "lon": 12.5}
    assert bases.choose_hotel(base, HOTELS, 99, {}, 50)[1] == 99
    assert bases.choose_hotel(base, HOTELS, 99, {"some other town": 20}, 50)[1] == 99
    assert bases.choose_hotel({"lat": None, "lon": None}, [], 99, {"casa pia": 70}, 50)[1] == 99


def test_quotes_only_count_for_real_hotels_from_the_list():
    raw = [
        {"name": "casa pia ", "nightly_est": "70 EUR"}, {"name": "Invented Inn", "nightly_est": 20},
        {"name": "Bunk Hostel Roma", "nightly_est": 12}, {"name": "Casa Pia", "nightly_est": 30},
        {"name": "Hotel Milo"}, "junk", {"name": 5, "nightly_est": 5},
    ]
    # 12 is far below the cheapest room of the city (60), and the first price of a hotel counts
    assert interest._parse_quotes(raw, HOTELS, floor=60) == {"casa pia": 70, "bunk hostel": 45}
    assert interest._parse_quotes(None, HOTELS, None) == {}


# ---------- the objection ----------

def block(nightly, transfers=100.0, name="Grand Hotel"):
    return {
        "rooms": 1, "stays_total": 2 * nightly, "transfers_total": transfers, "total": 2 * nightly + transfers,
        "stays": [{"name": name, "nightly_est": nightly, "nights": 2, "from_day": 1, "to_day": 3, "lat": 41.9, "lon": 12.5}],
    }


def test_budget_refuses_the_hotel_when_it_takes_too_much():
    ok, total, objections = budget.check(rome(), stops(), block(220), cheaper_hotels=True)
    assert not ok and total == 660
    (o,) = objections  # a cheaper hotel is enough, the places can stay
    assert o["hotel"] and o["name"] == "Grand Hotel" and (o["cost"], o["target"]) == (220, 140)
    assert "220 EUR a night" in o["reason"] and "540" in o["reason"]


def test_budget_refuses_places_as_before_when_the_hotel_is_fine():
    ok, _, objections = budget.check(rome(), stops(60), block(60), cheaper_hotels=True)
    assert not ok and objections and not any(o.get("hotel") for o in objections)


def test_expensive_places_and_hotel_are_refused_together():
    _, _, objections = budget.check(rome(budget=400.0), stops(40), block(160), cheaper_hotels=True)
    assert [bool(o.get("hotel")) for o in objections[:2]] == [True, False]


def test_without_other_hotels_nobody_asks_for_one():
    assert budget.check(rome(), stops(), block(220))[2] == []


def test_objection_without_a_model_names_the_hotel():
    _, total, objections = budget.check(rome(language="az"), stops(), block(220), cheaper_hotels=True)
    text = budget.objection_template(rome(language="az"), total, objections)
    assert '"Grand Hotel"' in text and "Gün" not in text and "otel" in text


def test_smallest_budget():
    days = stops(20)
    days[1]["items"][0]["must_visit"] = "Stop 2a"
    # 300 for hotel and transfers, the must-visit place and one stop on the two other days, for two
    assert budget.smallest_budget(rome(), days, block(100)) == 420
    assert budget.smallest_budget(rome(), [], block(103)) == 310  # rounded up
    assert budget.smallest_budget(rome(), [], block(1500)) == 3100


# ---------- the whole talk ----------

async def run(session, patched, trip, offer, *answers):
    asked = []

    async def propose(trip, num_days, pois=None, **told):
        asked.append(told)
        return offer

    async def revise(trip, days, objections, pois=None, **told):
        asked.append({"objections": objections, **told})
        return answers[len(asked) - 2]

    async def hotels(center):
        return HOTELS

    async def airport(center):
        return AIRPORT

    patched.setattr(orch, "fetch_hotels", hotels)
    patched.setattr(orch, "fetch_airport", airport)
    patched.setattr(orch.interest, "propose", propose)
    patched.setattr(orch.interest, "revise", revise)
    session.add(trip)
    await session.commit()
    await orch._run(session, trip)
    plan = await session.scalar(select(Itinerary).where(Itinerary.trip_id == trip.id))
    messages = (
        await session.scalars(select(AgentMessage).where(AgentMessage.trip_id == trip.id).order_by(AgentMessage.id))
    ).all()
    return plan, messages, asked


async def test_rome_moves_to_a_cheaper_real_hotel(session, patched):  # noqa: F811
    offer = Proposal("p", stops(), nightly=150, floor=60, taxi_per_km=2.0, quotes={"grand hotel": 220})
    plan, messages, asked = await run(
        session, patched, rome(), offer, Revision("r", stops(), quotes={"casa pia": 80}),
    )
    # Before the proposal: the limit and the real hotels
    assert 130 <= asked[0]["hotel_limit"] <= 150
    assert [h["name"] for h in asked[0]["hotels"]] == ["Grand Hotel", "Casa Pia", "Hotel Milo", "Bunk Hostel"]
    # The Budget Agent refuses the hotel, and the refused one is not offered again
    assert asked[1]["objections"][0]["name"] == "Grand Hotel"
    assert [h["name"] for h in asked[1]["hotels"]] == ["Casa Pia", "Hotel Milo", "Bunk Hostel"]
    (stay,) = plan.lodging["stays"]
    assert (stay["name"], stay["nightly_est"]) == ("Casa Pia", 80)
    assert float(plan.total_cost) <= 500 and "min_budget" not in plan.lodging
    (note,) = [m for m in messages if m.content.startswith("New hotel: ")]
    assert note.content == "New hotel: Casa Pia, about 80 EUR a night instead of Grand Hotel, about 220 EUR."
    assert note.payload["stays"][0]["name"] == "Casa Pia"  # the map moves the hotel
    assert max(m.round for m in messages if m.role == "objection") == 1


async def test_same_hotel_never_gets_cheaper(session, patched):  # noqa: F811
    offer = Proposal("p", stops(), floor=60, taxi_per_km=2.0, quotes={"grand hotel": 220})
    again = Revision("r", stops(), quotes={"grand hotel": 90})
    plan, messages, _ = await run(session, patched, rome(), offer, again, again)
    assert plan.lodging["stays"][0]["nightly_est"] == 220
    assert sum(m.content == "No cheaper real hotel was found, so Grand Hotel stays." for m in messages) == 1


async def test_no_hotel_fits_and_the_smallest_budget_is_named(session, patched):  # noqa: F811
    offer = Proposal("p", stops(), nightly=150, floor=60, taxi_per_km=2.0, quotes={"grand hotel": 220})
    plan, messages, _ = await run(
        session, patched, rome(budget=200.0), offer,
        Revision("r", stops(), quotes={"hotel milo": 120}), Revision("r", stops(), quotes={"bunk hostel": 60}),
    )
    (stay,) = plan.lodging["stays"]
    assert (stay["name"], stay["nightly_est"]) == ("Bunk Hostel", 60)  # as cheap as it gets
    need = plan.lodging["min_budget"]
    assert need == budget.smallest_budget(rome(), plan.days, plan.lodging) > 200
    (last,) = [m.content for m in messages if m.agent == "budget" and "smallest budget" in m.content]
    assert "Bunk Hostel at about 60 EUR a night is the cheapest real place" in last
    assert f"about {need} EUR" in last
    assert max(m.round for m in messages if m.role == "revision") == 2


async def test_nobody_asks_twice_when_there_is_nothing_cheaper(session, patched):  # noqa: F811
    offer = Proposal("p", stops(0), floor=60, taxi_per_km=2.0, quotes={"bunk hostel": 60})
    plan, messages, asked = await run(session, patched, rome(budget=150.0), offer, Revision("r", stops(0)))
    assert len(asked) == 2 and plan.lodging["min_budget"] > 150
    assert sum("smallest budget" in m.content for m in messages if m.agent == "budget") == 1


async def test_limit_survives_without_exchange_rates(session, patched):  # noqa: F811
    async def no_rates(base):
        return None

    patched.setattr(orch, "get_rates", no_rates)
    _, _, asked = await run(session, patched, rome(currency="AZN", budget=1000.0), Proposal("p", stops()))
    assert asked[0]["hotel_limit"] == 300  # (1000 - 15 % - 25 %) / 2


async def test_long_ride_does_not_eat_the_whole_hotel_limit(session, patched):  # noqa: F811
    trip = rome(currency="AZN", budget=100.0)  # two rides of 23 km at a European fare cost more than that
    _, _, asked = await run(session, patched, trip, Proposal("p", stops(0)))
    assert asked[0]["hotel_limit"] == 25  # (100 - 25 % - 25 %) / 2


# ---------- the prompts ----------

def test_prompt_gives_the_limit_and_the_real_hotels():
    offered = bases.hotel_candidates(HOTELS, CENTER)
    text = prompts.hotel_block(offered, 137.0, "EUR")
    assert "at most 137 EUR per night" in text and "Casa Pia (guest house, 0.7 km)" in text
    assert "Never lower a price to meet the limit" in text
    full = prompts.interest_propose("Rome", 3, [], 2, "EUR", "en", hotel_text=text)
    assert '"hotels": [{"name"' in full and "cheapest_room_est" in full
    assert prompts.hotel_block(offered, None, "EUR") == ""
    assert '"hotels"' not in prompts.interest_propose("Rome", 1, [], 2, "EUR", "en")


def test_revision_prompt_offers_cheaper_hotels_only_when_the_hotel_is_refused():
    refused = {"day": 1, "name": "Grand Hotel", "hotel": True, "reason": "too much"}
    place = {"day": 2, "name": "Opera", "reason": "too much"}
    text = prompts.interest_revise("Rome", "EUR", [refused], "en", hotels=bases.hotel_candidates(HOTELS, CENTER))
    assert '- Hotel: "Grand Hotel"' in text and "Casa Pia" in text and "No place was refused" in text
    both = prompts.interest_revise("Rome", "EUR", [refused, place], "en", hotels=[])
    assert "No place was refused" not in both and '- Day 2: "Opera"' in both
    assert "hotels" not in prompts.interest_revise("Rome", "EUR", [place], "en")
