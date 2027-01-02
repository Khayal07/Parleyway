"""Budget Agent hesablamaları — LLM-siz, tam deterministik."""

from datetime import date

from app.agents import bases, budget
from app.models import Trip

from .conftest import make_item


def make_trip(budget_amount=100.0, travelers=1, currency="USD", language="en", nights=1):
    return Trip(
        budget=budget_amount, travelers=travelers, currency=currency, language=language,
        start_date=date(2026, 7, 20), end_date=date(2026, 7, 20 + nights),
    )


def test_under_budget_approved():
    days = [{"day": 1, "items": [make_item(est_cost=30), make_item(name="Pantheon", est_cost=20)]}]
    ok, total, objs = budget.check(make_trip(100.0), days)
    assert ok is True
    assert total == 50.0
    assert objs == []


def test_over_budget_objects_most_expensive_first():
    days = [
        {"day": 1, "items": [make_item(name="Cheap", est_cost=10), make_item(name="Expensive", est_cost=90)]},
    ]
    ok, total, objs = budget.check(make_trip(50.0), days)
    assert ok is False
    assert total == 100.0
    assert objs[0]["name"] == "Expensive"
    assert objs[0]["day"] == 1


def test_travelers_multiply_total():
    days = [{"day": 1, "items": [make_item(est_cost=30)]}]
    ok, total, _ = budget.check(make_trip(100.0, travelers=3), days)
    assert total == 90.0
    assert ok is True


def test_objections_capped_at_four():
    items = [make_item(name=f"Place{i}", est_cost=100) for i in range(6)]
    days = [{"day": 1, "items": items}]
    ok, _, objs = budget.check(make_trip(10.0), days)
    assert ok is False
    assert len(objs) <= 4


def test_min_target_cost_floor_in_reason():
    # 0.4 * 8 = 3.2 → MIN_TARGET_COST (5.0) döşəməsi işləməlidir
    days = [{"day": 1, "items": [make_item(name="Cheap", est_cost=8)]}]
    ok, _, objs = budget.check(make_trip(1.0), days)
    assert ok is False
    assert "5" in objs[0]["reason"]


def test_approval_message_localized():
    trip = make_trip(100.0, language="az")
    msg = budget.approval_message(trip, 50.0)
    assert "büdcə" in msg.lower() or "Büdcə" in msg


CENTER = (41.90, 12.49)
AIRPORT = {"name": "Fiumicino", "lat": 41.80, "lon": 12.25, "km_to_center": 22.6}


def lodging(trip, num_days, base_list=None, nightly=80.0, taxi=2.0, airport=AIRPORT, hotels=()):
    base_list = base_list or [{"lat": CENTER[0], "lon": CENTER[1], "from_day": 1, "to_day": num_days}]
    times = bases.resolve_times(None, None, num_days)
    return budget.build_lodging(trip, num_days, nightly, taxi, base_list, list(hotels), airport, CENTER, times)


def test_build_lodging_single_stay_math():
    # 2 gecə, 3 nəfər → 2 otaq: 80 × 2 × 2 = 320
    block = lodging(make_trip(travelers=3, nights=2), 3)
    (stay,) = block["stays"]
    assert (stay["nights"], stay["nightly_est"], stay["total"]) == (2, 80.0, 320.0)
    assert block["rooms"] == 2 and block["stays_total"] == 320.0
    assert [t["kind"] for t in block["transfers"]] == ["arrival", "departure"]
    assert block["transfers_total"] == round(sum(t["cost_est"] for t in block["transfers"]), 2)
    assert block["total"] == round(320.0 + block["transfers_total"], 2)
    assert (block["arrival"], block["departure"]) == ("10:00", "20:00")
    assert block["assumed"] == {"arrival": True, "departure": True}


def test_build_lodging_sums_every_stay():
    two = [
        {"lat": CENTER[0], "lon": CENTER[1], "from_day": 1, "to_day": 3},
        {"lat": 41.96, "lon": 12.70, "from_day": 4, "to_day": 6},
    ]
    block = lodging(make_trip(nights=5), 6, base_list=two)
    assert [s["nights"] for s in block["stays"]] == [3, 2]
    assert block["stays_total"] == 400.0
    assert [t["kind"] for t in block["transfers"]] == ["arrival", "hotel_change", "departure"]


def test_build_lodging_without_taxi_estimate_has_no_transfer_cost():
    block = lodging(make_trip(nights=2), 3, taxi=None)
    assert all(t["cost_est"] is None for t in block["transfers"])
    assert block["transfers_total"] == 0 and block["total"] == block["stays_total"]


def test_build_lodging_same_day_trip_has_no_stays():
    block = lodging(make_trip(nights=0), 1)
    assert block["stays"] == [] and block["transfers"] == [] and block["total"] == 0


def test_build_lodging_total_is_used_by_the_budget_check():
    trip = make_trip(1000.0, nights=2)
    block = lodging(trip, 3)
    days = [{"day": 1, "items": [make_item(est_cost=30)]}]
    _, total, _ = budget.check(trip, days, lodging=block)
    assert total == round(30 + block["total"], 2)


def test_approval_message_mentions_hotels_and_transfers():
    trip = make_trip(2000.0, nights=2)
    block = lodging(trip, 3)
    msg = budget.approval_message(trip, 500.0, block)
    assert str(block["stays_total"]) in msg and str(block["transfers_total"]) in msg


def test_lodging_included_in_total():
    days = [{"day": 1, "items": [make_item(est_cost=30)]}]
    lodging = {"nightly": 60.0, "nights": 1, "rooms": 1, "total": 60.0}
    ok, total, _ = budget.check(make_trip(100.0), days, lodging=lodging)
    assert total == 90.0
    assert ok is True


def test_lodging_pushes_over_budget_objections_target_items():
    days = [{"day": 1, "items": [make_item(name="Museum", est_cost=30)]}]
    lodging = {"nightly": 80.0, "nights": 1, "rooms": 1, "total": 80.0}
    ok, total, objs = budget.check(make_trip(100.0), days, lodging=lodging)
    assert ok is False
    assert total == 110.0
    assert objs[0]["name"] == "Museum"  # etirazlar yalnız item-lara yönəlir


def test_cheap_and_must_visit_places_are_not_objected_to():
    days = [{"day": 1, "items": [
        make_item(name="Free church", est_cost=0), make_item(name="Coffee", est_cost=5),
        make_item(name="Opera", est_cost=200, must_visit="Opera"), make_item(name="Dinner", est_cost=60),
    ]}]
    _, _, objs = budget.check(make_trip(50.0), days)
    assert [o["name"] for o in objs] == ["Dinner"]
    assert objs[0]["target"] == 24


def test_hotel_alone_over_budget_is_said_instead_of_blaming_activities():
    trip = make_trip(100.0, nights=2)
    block = lodging(trip, 3)
    days = [{"day": 1, "items": [make_item(est_cost=30), make_item(name="B", est_cost=20)]}]
    ok, total, objs = budget.check(trip, days, lodging=block)
    assert not ok and objs == []
    text = budget.over_budget_message(trip, total, days, block)
    assert str(block["total"]) in text
    assert "smallest budget that would work for this trip is about 280.0 USD" in text  # 259.2 + the 20 stop
    assert "cheapest real place" not in text  # no single hotel was priced, so nothing is claimed
    assert budget.trim(trip, days, block) == (days, [])  # leaving places out would not help


def test_trim_drops_the_most_expensive_until_it_fits():
    days = [
        {"day": 1, "items": [make_item(name="A", est_cost=50), make_item(name="Must", est_cost=90, must_visit="Must")]},
        {"day": 2, "items": [make_item(name="Only one", est_cost=70)]},
        {"day": 3, "items": [make_item(name="C", est_cost=40), make_item(name="Free", est_cost=0)]},
    ]
    kept, dropped = budget.trim(make_trip(200.0), days, None)
    assert dropped == ["A"]
    assert budget.total_cost(make_trip(200.0), kept, None) == 200
    kept, dropped = budget.trim(make_trip(160.0), days, None)
    assert dropped == ["A", "C"]  # must-visit and the last stop of a day stay
    assert all(d["items"] for d in kept)
    assert len(days[0]["items"]) == 2  # the input is not modified


def test_trim_leaves_the_plan_alone_when_the_budget_is_out_of_reach():
    days = [
        {"day": 1, "items": [make_item(name="A", est_cost=50), make_item(name="Must", est_cost=90, must_visit="Must")]},
        {"day": 2, "items": [make_item(name="B", est_cost=40), make_item(name="Cheapest", est_cost=10)]},
    ]
    assert budget.trim(make_trip(100.0), days, None)[1] == ["A", "B"]  # 100 is the least it can cost
    assert budget.trim(make_trip(99.0), days, None) == (days, [])


def test_unknown_hotel_price_is_mentioned():
    trip = make_trip(400.0, nights=2)
    text = budget.approval_message(trip, 100.0, lodging(trip, 3, nightly=None))
    assert "not included" in text
    assert "not included" not in budget.approval_message(trip, 100.0, lodging(trip, 3))


async def test_template_objection_speaks_the_trip_language(monkeypatch):
    async def down(*args, **kwargs):
        raise RuntimeError("no model")

    monkeypatch.setattr(budget, "ask_text", down)
    text, _ = await budget.objection_message(
        make_trip(language="az"), 120.0, [{"day": 1, "name": "Muzey", "reason": "bahalıdır"}]
    )
    assert "Gün 1" in text and "Day" not in text
