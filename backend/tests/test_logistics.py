"""Logistics Agent hesablamaları — məsafə/vaxt tam kodda."""

from app.agents import bases, logistics

from .bases_helpers import ctx_for, item, near
from .conftest import make_item


def test_haversine_known_pair():
    # ekvator boyu 1° uzunluq ≈ 111.19 km
    km = logistics.haversine_km((0.0, 0.0), (0.0, 1.0))
    assert abs(km - 111.19) < 0.5


def test_travel_minutes_walk_vs_transport():
    # ~1.1 km → piyada: 1.1/4*60 ≈ 17 dəq
    walk = logistics.travel_minutes((0.0, 0.0), (0.01, 0.0))
    assert 10 <= walk <= 20
    # ~111 km → nəqliyyat: 111/25*60 + 15 ≈ 282 dəq
    transport = logistics.travel_minutes((0.0, 0.0), (1.0, 0.0))
    assert transport > 250


def check(items, **ctx):
    return logistics.check([{"day": 2, "items": items}], "en", ctx_for(3, **ctx))


def test_day_within_limit_approved():
    ok, stats, objs = check([near("A", minutes=120), near("B", 1, minutes=120)])
    assert ok is True and objs == []
    assert stats[0]["active_min"] == 240


def test_day_over_limit_objects_farthest():
    items = [near("A", minutes=250), item("Far", 42.1, 12.7, minutes=250), near("B", 1, minutes=250)]
    ok, _, objs = check(items)
    assert ok is False
    assert (objs[0]["name"], objs[0]["day"]) == ("Far", 2)


def test_breaks_and_unknown_travel_count_like_in_the_schedule():
    """Four times 2.5 h passed the check as 10 h, and the schedule then ended after 23:00."""
    ok, _, objs = check([make_item(name=f"X{k}", duration_min=150) for k in range(4)])
    assert ok is False and objs


def test_day_without_coordinates_objects_to_the_longest_stop():
    items = [make_item(name="X", duration_min=300), make_item(name="Y", duration_min=500)]
    ok, _, objs = check(items)
    assert ok is False
    assert objs[0]["name"] == "Y"


def test_must_visit_place_is_the_last_to_go():
    must = {**item("Far must", 42.1, 12.7, minutes=300), "must_visit": "Far must"}
    _, _, objs = check([near("A", minutes=300), must, near("B", 1, minutes=300)])
    assert objs[0]["name"] in ("A", "B")


def test_trim_shortens_a_day_that_is_still_too_long():
    items = [near(f"S{k}", k, minutes=300) for k in range(4)]
    days, dropped = logistics.trim([{"day": 2, "items": items}], ctx_for(3))
    assert dropped == ["S3", "S2"]
    assert bases.simulate_day(ctx_for(3), 2, days[0]["items"]).fits
