"""Hotel bases: one by default, a second only for far-apart clusters with >= 2 nights each."""

from datetime import date

from app.agents import bases
from app.agents.logistics import haversine_km

from .conftest import make_item

CENTER = (41.90, 12.49)
NEAR = (41.92, 12.54)    # ~5 km from CENTER
FAR = (41.96, 12.70)     # ~19 km from CENTER


def day(n, where, count=2, prefix=None):
    lat, lon = where
    return {"day": n, "items": [
        make_item(name=f"{prefix or n}-{k}", lat=lat + k * 0.002, lon=lon + k * 0.002) for k in range(count)
    ]}


def layout(*wheres):
    return [day(n, w) for n, w in enumerate(wheres, start=1)]


def test_one_base_by_default_at_the_centroid():
    days = layout(CENTER, CENTER, CENTER)
    ordered, result = bases.plan_bases(days, 3, CENTER)
    assert ordered == days
    assert len(result) == 1
    assert result[0]["from_day"] == 1 and result[0]["to_day"] == 3
    assert haversine_km((result[0]["lat"], result[0]["lon"]), CENTER) < 0.5


def test_no_stops_uses_the_city_centre():
    days = [{"day": 1, "items": [make_item()]}, {"day": 2, "items": []}]
    _, result = bases.plan_bases(days, 2, CENTER)
    assert (result[0]["lat"], result[0]["lon"]) == CENTER


def test_far_clusters_on_a_long_trip_split_into_two_bases():
    days = layout(CENTER, FAR, CENTER, FAR, CENTER, FAR)
    ordered, result = bases.plan_bases(days, 6, CENTER)
    assert len(result) == 2
    a, b = result
    assert (a["from_day"], a["to_day"], b["from_day"], b["to_day"]) == (1, 3, 4, 6)
    # Days are grouped per base and renumbered 1..N
    assert [d["day"] for d in ordered] == [1, 2, 3, 4, 5, 6]
    first_group = {d["items"][0]["name"].split("-")[0] for d in ordered[:3]}
    assert first_group in ({"1", "3", "5"}, {"2", "4", "6"})
    # Every day's stops are near its own base
    for d in ordered:
        base = a if d["day"] <= 3 else b
        assert haversine_km((d["items"][0]["lat"], d["items"][0]["lon"]), (base["lat"], base["lon"])) < 2


def test_stable_order_inside_each_base():
    days = layout(CENTER, FAR, CENTER, FAR, CENTER, FAR)
    ordered, _ = bases.plan_bases(days, 6, CENTER)
    names = [d["items"][0]["name"] for d in ordered]
    assert names in (["1-0", "3-0", "5-0", "2-0", "4-0", "6-0"], ["2-0", "4-0", "6-0", "1-0", "3-0", "5-0"])


def test_base_nearer_the_airport_goes_last():
    days = layout(CENTER, FAR, CENTER, FAR, CENTER, FAR)
    airport = {"name": "Airport", "lat": 41.98, "lon": 12.75}  # next to FAR
    ordered, result = bases.plan_bases(days, 6, CENTER, airport)
    assert haversine_km((result[1]["lat"], result[1]["lon"]), FAR) < 2
    assert ordered[-1]["items"][0]["name"] in ("2-0", "4-0", "6-0")


def test_order_flips_when_the_preferred_one_leaves_a_single_night():
    # 4 days near CENTER, 2 near FAR: FAR last would sleep there only 1 night
    days = layout(CENTER, CENTER, FAR, CENTER, FAR, CENTER)
    airport = {"name": "Airport", "lat": 41.98, "lon": 12.75}
    ordered, result = bases.plan_bases(days, 6, CENTER, airport)
    assert len(result) == 2
    assert (result[0]["from_day"], result[0]["to_day"]) == (1, 2)
    assert haversine_km((result[0]["lat"], result[0]["lon"]), FAR) < 2


def test_short_trip_never_splits():
    days = layout(CENTER, FAR, CENTER, FAR)
    ordered, result = bases.plan_bases(days, 4, CENTER)
    assert len(result) == 1 and ordered == days


def test_close_clusters_never_split():
    days = layout(CENTER, NEAR, CENTER, NEAR, CENTER, NEAR)
    _, result = bases.plan_bases(days, 6, CENTER)
    assert len(result) == 1


def test_uneven_split_with_one_night_stays_single():
    days = layout(CENTER, CENTER, CENTER, CENTER, FAR)
    _, result = bases.plan_bases(days, 5, CENTER)
    assert len(result) == 1


def test_never_more_than_two_bases():
    third = (41.80, 12.30)
    days = layout(CENTER, FAR, third, CENTER, FAR, third, CENTER)
    _, result = bases.plan_bases(days, 7, CENTER)
    assert len(result) <= 2


def test_days_without_stops_never_form_a_base():
    """Late landing, early flight and one stop far out used to crash the whole plan."""
    days = [day(1, CENTER, 0), day(2, CENTER), day(3, FAR, 1), day(4, CENTER), day(5, CENTER), day(6, CENTER, 0)]
    for airport in (None, {"name": "Airport", "lat": CENTER[0], "lon": CENTER[1]}):
        ordered, result = bases.plan_bases(days, 6, CENTER, airport)
        assert ordered == days and len(result) == 1


def test_empty_first_and_last_day_keep_their_place():
    days = [day(1, CENTER, 0), day(2, FAR), day(3, CENTER), day(4, FAR), day(5, CENTER), day(6, CENTER, 0)]
    ordered, result = bases.plan_bases(days, 6, CENTER)
    assert len(result) == 2
    assert ordered[0]["items"] == [] and ordered[-1]["items"] == []


def test_same_input_same_answer():
    days = layout(CENTER, FAR, CENTER, FAR, CENTER, FAR)
    assert bases.plan_bases(days, 6, CENTER) == bases.plan_bases(days, 6, CENTER)


def test_pick_hotel_is_the_closest_one():
    hotels = [
        {"name": "Far Hotel", "lat": 41.95, "lon": 12.60},
        {"name": "Near Hotel", "lat": 41.901, "lon": 12.491},
    ]
    hotel = bases.pick_hotel({"lat": CENTER[0], "lon": CENTER[1]}, hotels)
    assert hotel["name"] == "Near Hotel"


def test_pick_hotel_without_hotels_is_an_unnamed_spot_at_the_centre():
    hotel = bases.pick_hotel({"lat": CENTER[0], "lon": CENTER[1]}, [])
    assert hotel == {"name": None, "lat": CENTER[0], "lon": CENTER[1]}


def test_hotel_in_another_part_of_town_is_not_used():
    hotels = [{"name": "Central Hotel", "lat": CENTER[0], "lon": CENTER[1]}]
    assert bases.pick_hotel({"lat": FAR[0], "lon": FAR[1]}, hotels)["name"] is None


def test_stays_split_nights_and_dates():
    result = [
        {"lat": CENTER[0], "lon": CENTER[1], "from_day": 1, "to_day": 3},
        {"lat": FAR[0], "lon": FAR[1], "from_day": 4, "to_day": 6},
    ]
    stays = bases.build_stays(result, [], date(2026, 7, 20), 6, 100.0, rooms=2)
    a, b = stays
    assert (a["nights"], a["check_in"], a["check_out"]) == (3, "2026-07-20", "2026-07-23")
    assert (b["nights"], b["check_in"], b["check_out"]) == (2, "2026-07-23", "2026-07-25")
    assert a["total"] == 600 and b["total"] == 400
    assert a["nightly_est"] == 100


def test_single_stay_covers_every_night():
    result = [{"lat": CENTER[0], "lon": CENTER[1], "from_day": 1, "to_day": 3}]
    (stay,) = bases.build_stays(result, [], date(2026, 7, 20), 3, None, rooms=1)
    assert stay["nights"] == 2 and stay["check_out"] == "2026-07-22"
    assert stay["nightly_est"] is None and stay["total"] == 0
