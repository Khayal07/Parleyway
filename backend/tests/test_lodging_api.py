"""Itineraries with hotel bases (v2 lodging) through the API: PATCH, detail and share link."""

from datetime import date

from app.agents import bases, budget, planner
from app.models import Itinerary, Trip

from .conftest import make_item, register_user
from .test_api_trips import owner_id

CENTER = (41.90, 12.49)
AIRPORT = {"name": "Fiumicino", "lat": 41.80, "lon": 12.25, "km_to_center": 22.6}
HOTELS = [{"name": "Hotel Centro", "lat": 41.9005, "lon": 12.4905}]


async def make_v2_trip(session, user_id, arrival="11:00"):
    trip = Trip(
        city="Rome", start_date=date(2026, 7, 20), end_date=date(2026, 7, 22),
        budget=2000.0, currency="USD", travelers=2, interests=[], language="en",
        status="done", user_id=user_id, arrival_time=arrival, departure_time="19:00",
    )
    session.add(trip)
    await session.commit()
    days = [
        {"day": 1, "items": [make_item(name="Pantheon", est_cost=0, lat=41.8986, lon=12.4769)]},
        {"day": 2, "items": [
            make_item(name="Colosseum", est_cost=20, lat=41.8902, lon=12.4922),
            make_item(name="Trevi", est_cost=0, lat=41.9009, lon=12.4833),
        ]},
        {"day": 3, "items": [make_item(name="Spanish Steps", est_cost=0, lat=41.9058, lon=12.4823)]},
    ]
    times = bases.resolve_times(trip.arrival_time, trip.departure_time, 3)
    base_list = [{"lat": CENTER[0], "lon": CENTER[1], "from_day": 1, "to_day": 3}]
    lodging = budget.build_lodging(trip, 3, 100.0, 2.0, base_list, HOTELS, AIRPORT, CENTER, times)
    schedule, total = planner.build_schedule(trip, days, lodging=lodging)
    session.add(Itinerary(trip_id=trip.id, days=schedule, total_cost=total, lodging=lodging))
    await session.commit()
    return trip, lodging, total


async def test_patch_keeps_hotels_and_recomputes_events(client, session):
    headers = await register_user(client)
    trip, lodging, total = await make_v2_trip(session, await owner_id(client, headers))
    body = {"days": [
        {"day": 1, "items": []},
        {"day": 2, "items": ["Trevi", "Colosseum", "Pantheon"]},
        {"day": 3, "items": ["Spanish Steps"]},
    ]}
    resp = await client.patch(f"/api/trips/{trip.id}/itinerary", json=body, headers=headers)
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["lodging"] == lodging  # hotels and transfers are not re-chosen
    assert data["total_cost"] == total
    d1, d2, d3 = data["days"]
    assert [e["kind"] for e in d1["events"]] == ["arrival", "bag_drop"]  # at the hotel before 14:00
    assert d2["events"] == [] and d2["base"] == 0
    assert [i["name"] for i in d2["items"]] == ["Trevi", "Colosseum", "Pantheon"]
    assert [e["kind"] for e in d3["events"]] == ["check_out", "bag_pickup", "departure"]
    assert d3["events"][-1]["airport_by"] == "16:30"


async def test_detail_and_share_link_return_the_new_lodging(client, session):
    headers = await register_user(client)
    trip, lodging, _ = await make_v2_trip(session, await owner_id(client, headers))
    detail = (await client.get(f"/api/trips/{trip.id}", headers=headers)).json()
    assert detail["itinerary"]["lodging"]["stays"][0]["name"] == "Hotel Centro"
    assert (detail["arrival_time"], detail["departure_time"]) == ("11:00", "19:00")

    token = (await client.post(f"/api/trips/{trip.id}/share", headers=headers)).json()["token"]
    shared = (await client.get(f"/api/trips/shared/{token}")).json()
    assert shared["itinerary"]["lodging"] == lodging
    assert shared["itinerary"]["days"][0]["events"][0]["kind"] == "arrival"


async def test_old_trip_without_times_still_reads(client, session):
    headers = await register_user(client)
    trip = Trip(
        city="Rome", start_date=date(2026, 7, 20), end_date=date(2026, 7, 21),
        budget=500.0, currency="USD", travelers=1, interests=[], language="en",
        status="done", user_id=await owner_id(client, headers),
    )
    session.add(trip)
    await session.commit()
    resp = await client.get(f"/api/trips/{trip.id}", headers=headers)
    assert resp.status_code == 200
    assert resp.json()["arrival_time"] is None and resp.json()["departure_time"] is None


async def test_overloaded_last_day_is_saved_with_a_departure_warning(client, session):
    headers = await register_user(client)
    trip, _, _ = await make_v2_trip(session, await owner_id(client, headers))
    body = {"days": [
        {"day": 1, "items": []},
        {"day": 2, "items": []},
        {"day": 3, "items": ["Spanish Steps", "Trevi", "Colosseum", "Pantheon"]},
    ]}
    resp = await client.patch(f"/api/trips/{trip.id}/itinerary", json=body, headers=headers)
    assert resp.status_code == 200  # not blocked
    d1, d2, d3 = resp.json()["days"]
    assert d3["warning"] == "departure"
    assert len(d3["items"]) == 4
    assert "warning" not in d1 and "warning" not in d2


async def test_late_arrival_day_with_a_stop_gets_an_arrival_warning(client, session):
    headers = await register_user(client)
    trip, _, _ = await make_v2_trip(session, await owner_id(client, headers), arrival="19:30")
    body = {"days": [
        {"day": 1, "items": ["Pantheon"]},
        {"day": 2, "items": ["Colosseum", "Trevi"]},
        {"day": 3, "items": ["Spanish Steps"]},
    ]}
    resp = await client.patch(f"/api/trips/{trip.id}/itinerary", json=body, headers=headers)
    assert resp.status_code == 200
    days = resp.json()["days"]
    assert days[0]["warning"] == "arrival"
    assert "warning" not in days[1] and "warning" not in days[2]


async def test_a_plan_that_fits_has_no_warnings(client, session):
    headers = await register_user(client)
    trip, _, _ = await make_v2_trip(session, await owner_id(client, headers))
    detail = (await client.get(f"/api/trips/{trip.id}", headers=headers)).json()
    assert all("warning" not in d for d in detail["itinerary"]["days"])
