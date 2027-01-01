"""Arrival and departure days: light day 1, short last day, airport 2.5 h before the flight."""

from app.agents import bases

from .bases_helpers import AIRPORT, CENTER, ctx_for, item, kinds, near
from .conftest import make_item


def three_days(day1, day2=None, day3=None):
    return [
        {"day": 1, "items": day1},
        {"day": 2, "items": day2 if day2 is not None else [near("Mid A", 5)]},
        {"day": 3, "items": day3 if day3 is not None else []},
    ]


def test_defaults_are_10_and_20_and_marked_as_assumed():
    times = bases.resolve_times(None, None, 3)
    assert (times["arrival"], times["departure"]) == ("10:00", "20:00")
    assert times["assumed"] == {"arrival": True, "departure": True}
    given = bases.resolve_times("08:15", None, 3)
    assert given["arrival"] == "08:15" and given["assumed"] == {"arrival": False, "departure": True}


def test_one_day_trip_without_times_has_no_defaults():
    times = bases.resolve_times(None, None, 1)
    assert times["arrival"] is None and times["departure"] is None


def test_late_arrival_means_no_sightseeing_and_stops_move():
    ctx = ctx_for(3, arrival="19:00", departure="20:00")
    days, moved, dropped = bases.fit_days(three_days([near("A", 0), near("B", 1)]), ctx)
    assert days[0]["items"] == []
    assert {m["name"] for m in moved} == {"A", "B"}
    assert all(m["to_day"] == 2 for m in moved)
    assert dropped == []
    tl = bases.simulate_day(ctx, 1, [])
    assert kinds(tl) == ["arrival", "check_in"]
    assert tl.fits


def test_afternoon_arrival_keeps_two_light_stops_near_the_hotel():
    far = item("Far away", 41.95, 12.49)  # ~5.5 km from the hotel
    ctx = ctx_for(3, arrival="14:00", departure="20:00")
    day1 = [far, near("A", 0), near("B", 1), near("C", 2)]
    days, moved, _ = bases.fit_days(three_days(day1), ctx)
    assert [i["name"] for i in days[0]["items"]] == ["A", "B"]
    assert {m["name"] for m in moved} == {"Far away", "C"}
    tl = bases.simulate_day(ctx, 1, days[0]["items"])
    assert kinds(tl) == ["arrival", "check_in"]
    arrival = tl.events[0]
    assert arrival["time"] == "14:00" and arrival["from"] == "Fiumicino" and arrival["to"] == "Hotel Centro"
    assert 20 < arrival["km"] < 25 and arrival["cost_est"] > 0
    # Sightseeing starts only after landing, the transfer and check-in
    assert tl.starts[0] >= 14 * 60 + bases.DEPLANE_MIN + arrival["minutes"] + bases.SETTLE_MIN
    assert tl.fits


def test_morning_arrival_is_a_bag_drop():
    tl = bases.simulate_day(ctx_for(3, arrival="11:00", departure="20:00"), 1, [near("A")])
    assert kinds(tl) == ["arrival", "bag_drop"]
    # Landed at 13:30, at the hotel after 14:00: the room is ready
    later = bases.simulate_day(ctx_for(3, arrival="13:30", departure="20:00"), 1, [near("A")])
    assert kinds(later) == ["arrival", "check_in"]


def test_last_day_check_out_stops_bag_pickup_then_airport():
    ctx = ctx_for(3, arrival="10:00", departure="20:00")
    last = [near("X", 0), near("Y", 1), near("Z", 2)]
    days, moved, _ = bases.fit_days(three_days([], day3=last), ctx)
    assert [i["name"] for i in days[2]["items"]] == ["X", "Y"]
    assert [m["name"] for m in moved] == ["Z"]
    tl = bases.simulate_day(ctx, 3, days[2]["items"])
    assert kinds(tl) == ["check_out", "bag_pickup", "departure"]
    check_out, pickup, departure = tl.events
    assert check_out["bags_stored"] is True
    assert departure["flight"] == "20:00"
    assert departure["airport_by"] == "17:30"  # 2.5 h before the flight
    assert departure["from"] == "Hotel Centro" and departure["to"] == "Fiumicino"
    # Bags are picked up before leaving for the airport, after the last stop is over
    assert bases.to_min(pickup["time"]) + bases.BAG_PICKUP_MIN <= bases.to_min(departure["time"])
    assert tl.starts[-1] < bases.to_min(pickup["time"])
    assert tl.fits


def test_default_departure_reaches_the_airport_at_17_30():
    ctx = ctx_for(2)  # no times given
    tl = bases.simulate_day(ctx, 2, [])
    assert tl.events[-1]["airport_by"] == "17:30"
    assert bases.simulate_day(ctx, 1, []).events[0]["time"] == "10:00"


def test_early_flight_leaves_the_last_day_empty():
    ctx = ctx_for(3, arrival="10:00", departure="09:00")
    days, moved, dropped = bases.fit_days(three_days([], day3=[near("X")]), ctx)
    assert days[2]["items"] == []
    assert moved and moved[0]["to_day"] == 2


def early_flight_times(flight):
    ctx = ctx_for(3, arrival="10:00", departure=flight)
    check_out, pickup, departure = bases.simulate_day(ctx, 3, []).events
    return check_out, pickup, departure


def test_early_flight_means_an_early_check_out():
    """The timetable used to send people to the airport at 10:50 for a 09:00 flight."""
    for flight, airport_by in (("09:00", "06:30"), ("11:00", "08:30"), ("13:00", "10:30")):
        check_out, pickup, departure = early_flight_times(flight)
        assert departure["airport_by"] == airport_by
        assert check_out["time"] < pickup["time"] < departure["time"] < airport_by < flight


def test_flight_after_midnight_means_leaving_the_evening_before():
    check_out, pickup, departure = early_flight_times("01:00")
    assert departure["airport_by"] == "22:30"
    assert all(e["previous_day"] for e in (check_out, pickup, departure))
    assert "previous_day" not in early_flight_times("09:00")[0]


def test_overflow_without_room_is_dropped():
    ctx = ctx_for(2, arrival="19:00", departure="20:00")
    days = [{"day": 1, "items": [near("A")]}, {"day": 2, "items": []}]
    days, moved, dropped = bases.fit_days(days, ctx)
    assert moved == [] and dropped == ["A"]


def test_weekend_trip_keeps_a_stop_across_town_when_there_is_time():
    ctx = ctx_for(2, arrival="10:00", departure="20:00")
    days = [{"day": 1, "items": [item("Across town", 41.95, 12.49)]}, {"day": 2, "items": []}]  # ~5.5 km
    days, moved, dropped = bases.fit_days(days, ctx)
    assert [i["name"] for i in days[0]["items"]] == ["Across town"]
    assert moved == [] and dropped == []


def test_stop_with_unknown_location_stays_on_day_one():
    ctx = ctx_for(3, arrival="10:00", departure="20:00")
    days, moved, dropped = bases.fit_days(three_days([make_item(name="Somewhere")]), ctx)
    assert [i["name"] for i in days[0]["items"]] == ["Somewhere"]
    assert moved == [] and dropped == []


def test_must_visit_place_is_kept_before_nearer_ones():
    ctx = ctx_for(2, arrival="10:00", departure="20:00")
    must = {**near("Must", 4), "must_visit": "Must"}
    days = [{"day": 1, "items": [near("A", 0), near("B", 1), must]}, {"day": 2, "items": []}]
    days, _, dropped = bases.fit_days(days, ctx)
    assert {i["name"] for i in days[0]["items"]} == {"Must", "A"}
    assert dropped == ["B"]


def test_nightlife_waits_for_the_evening():
    ctx = ctx_for(3, arrival="10:00", departure="20:00")
    tl = bases.simulate_day(ctx, 2, [item("Club", *CENTER, minutes=180, category="nightlife"), near("Museum")])
    assert [i["name"] for i in tl.items] == ["Museum", "Club"]
    assert tl.starts[1] == bases.NIGHTLIFE_FROM_MIN
    assert tl.fits  # 22:00 is fine for a club


def test_no_airport_means_no_transfers():
    ctx = ctx_for(3, arrival="14:00", departure="20:00", airport=None)
    assert ctx.transfers == []
    first = bases.simulate_day(ctx, 1, [near("A")])
    assert first.events[0] == {"kind": "arrival", "at": "start", "time": "14:00"}
    # Leaving the plane and the way into town take time even when the airport is unknown
    assert first.events[1]["time"] == "15:30"
    last = bases.simulate_day(ctx, 3, [])
    assert "airport_by" not in last.events[-1] and "km" not in last.events[-1]


def test_one_day_trip_without_times_is_a_plain_city_day():
    ctx = ctx_for(1)
    assert ctx.stays == [] and ctx.transfers == []
    items = [near("A", 0), near("B", 1)]
    days, moved, dropped = bases.fit_days([{"day": 1, "items": items}], ctx)
    assert days[0]["items"] == items and not moved and not dropped
    tl = bases.simulate_day(ctx, 1, items)
    assert tl.events == [] and tl.starts[0] == bases.DAY_START_MIN


def test_one_day_trip_with_times_uses_the_city_centre():
    ctx = ctx_for(1, arrival="09:00", departure="21:00")
    tl = bases.simulate_day(ctx, 1, [near("A")])
    assert kinds(tl) == ["arrival", "departure"]
    assert tl.events[0]["to_type"] == "center" and tl.events[-1]["from_type"] == "center"
    assert tl.events[-1]["airport_by"] == "18:30"


def test_no_free_time_between_a_late_landing_and_an_early_flight():
    def free(arrival, departure, days):
        return bases.has_free_time(bases.resolve_times(arrival, departure, days), days)

    assert not free("19:00", None, 1)
    assert not free("19:30", "12:00", 2)
    assert free("19:30", "12:00", 3) and free("10:00", "12:00", 2) and free(None, None, 1)


def test_one_day_trip_with_only_a_departure_time():
    ctx = ctx_for(1, departure="16:00")
    tl = bases.simulate_day(ctx, 1, [near("A")])
    assert kinds(tl) == ["departure"]


def test_sightseeing_never_starts_at_the_airport():
    ctx = ctx_for(3, arrival="10:00", departure="20:00")
    tl = bases.simulate_day(ctx, 1, [near("A")])
    hotel = (ctx.stays[0]["lat"], ctx.stays[0]["lon"])
    # The first leg is hotel → stop (a short walk), not airport → stop
    first_leg = tl.starts[0] - (10 * 60 + bases.DEPLANE_MIN + tl.events[0]["minutes"] + bases.SETTLE_MIN)
    assert 0 <= first_leg <= 15
    assert hotel != (AIRPORT["lat"], AIRPORT["lon"])


def test_day_length_counts_hotel_legs_both_ways():
    ctx = ctx_for(3, arrival="10:00", departure="20:00")
    stop = item("Out of town", CENTER[0], CENTER[1] + 0.15)  # ~12 km east
    tl = bases.simulate_day(ctx, 2, [stop])
    one_way = tl.starts[0] - bases.DAY_START_MIN
    assert one_way > 30
    assert tl.travel_min == 2 * one_way
    assert tl.end == bases.DAY_START_MIN + 2 * one_way + 90


def test_old_itineraries_have_no_context():
    assert bases.context(None, 3) is None
    assert bases.context({"nightly": 80, "nights": 2, "rooms": 1, "total": 160}, 3) is None
    tl = bases.simulate_day(None, 1, [near("A")])
    assert tl.events == [] and tl.starts == [bases.DAY_START_MIN]


def test_transfers_are_timed_as_car_rides():
    # 15 min + km at 45 km/h, not the in-city 25 km/h rule
    assert bases.drive_minutes(27) == 51
    assert bases.drive_minutes(49) == 80
    assert bases.drive_minutes(0) == 15


def test_airport_and_hotel_change_transfers_use_the_car_rule():
    from .bases_helpers import CENTER, FAR, HOTEL, HOTEL_FAR

    two = [
        {"lat": CENTER[0], "lon": CENTER[1], "from_day": 1, "to_day": 3},
        {"lat": FAR[0], "lon": FAR[1], "from_day": 4, "to_day": 6},
    ]
    ctx = ctx_for(6, hotels=(HOTEL, HOTEL_FAR), base_list=two)
    for tr in ctx.transfers:
        expected = bases.drive_minutes(bases.haversine_km(*_ends(ctx, tr)))
        assert tr["minutes"] == expected
        # A car ride beats the in-city pace (walk / 25 km/h + 15 min) over these distances
        assert tr["minutes"] < bases.travel_minutes(*_ends(ctx, tr))


def _ends(ctx, tr):
    hotel = lambda s: (s["lat"], s["lon"])  # noqa: E731
    airport = (AIRPORT["lat"], AIRPORT["lon"])
    if tr["kind"] == "arrival":
        return airport, hotel(ctx.stays[0])
    if tr["kind"] == "departure":
        return hotel(ctx.stays[-1]), airport
    return hotel(ctx.stays[0]), hotel(ctx.stays[1])


def test_window_warning_only_for_arrival_and_departure_days():
    ctx = ctx_for(3, arrival="19:00", departure="20:00")
    late = bases.simulate_day(ctx, 1, [near("A")])
    assert bases.window_warning(ctx, 1, late) == "arrival"
    packed = [near(f"S{k}", k, minutes=240) for k in range(3)]
    assert bases.window_warning(ctx, 3, bases.simulate_day(ctx, 3, packed)) == "departure"
    # A long middle day is the Logistics agent's business, not a flight-time warning
    assert bases.window_warning(ctx, 2, bases.simulate_day(ctx, 2, packed)) is None
    assert bases.window_warning(ctx, 3, bases.simulate_day(ctx, 3, [])) is None
    assert bases.window_warning(None, 1, bases.simulate_day(None, 1, packed)) is None
