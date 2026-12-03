"""Hotel change day and days that start and end at the hotel."""

from app.agents import bases

from .bases_helpers import CENTER, FAR, HOTEL, HOTEL_FAR, ctx_for, item, kinds, near

TWO_BASES = [
    {"lat": CENTER[0], "lon": CENTER[1], "from_day": 1, "to_day": 3},
    {"lat": FAR[0], "lon": FAR[1], "from_day": 4, "to_day": 6},
]


def test_hotel_change_day_events():
    ctx = ctx_for(6, arrival="10:00", departure="20:00", hotels=(HOTEL, HOTEL_FAR), base_list=TWO_BASES)
    assert [s["name"] for s in ctx.stays] == ["Hotel Centro", "Hotel Lontano"]
    tl = bases.simulate_day(ctx, 4, [item("Villa", FAR[0] + 0.003, FAR[1])])
    assert kinds(tl) == ["check_out", "hotel_change", "bag_drop"]
    check_out, move, drop = tl.events
    assert check_out["place"] == "Hotel Centro" and check_out["bags_stored"] is False
    assert move["from"] == "Hotel Centro" and move["to"] == "Hotel Lontano"
    assert 15 < move["km"] < 25 and move["cost_est"] > 0
    assert drop["place"] == "Hotel Lontano"
    assert tl.base == 1
    # Sightseeing starts from the new hotel after the move
    assert tl.starts[0] >= bases.to_min(drop["time"]) + bases.SETTLE_MIN


def test_hotel_change_transfer_is_in_the_lodging_transfers():
    ctx = ctx_for(6, hotels=(HOTEL, HOTEL_FAR), base_list=TWO_BASES)
    assert [(t["kind"], t["day"]) for t in ctx.transfers] == [("arrival", 1), ("hotel_change", 4), ("departure", 6)]
    # The departure leaves from the last hotel
    assert ctx.transfers[-1]["from"] == "Hotel Lontano"


def test_every_day_starts_and_ends_at_its_hotel():
    ctx = ctx_for(6, hotels=(HOTEL, HOTEL_FAR), base_list=TWO_BASES)
    stop_far = item("Villa", FAR[0] + 0.01, FAR[1])
    tl = bases.simulate_day(ctx, 5, [stop_far], gap=0, unknown_travel=0)
    hotel = (ctx.stays[1]["lat"], ctx.stays[1]["lon"])
    leg = bases.travel_minutes(hotel, (stop_far["lat"], stop_far["lon"]))
    assert tl.base == 1 and tl.events == []
    assert tl.starts[0] == bases.DAY_START_MIN + leg
    assert tl.end == tl.starts[0] + 90 + leg


def test_overflow_prefers_a_day_of_the_same_base():
    ctx = ctx_for(6, arrival="19:00", departure="20:00", hotels=(HOTEL, HOTEL_FAR), base_list=TWO_BASES)
    days = [{"day": n, "items": []} for n in range(1, 7)]
    days[0]["items"] = [near("Late A")]
    days[1]["items"] = [near("Mid", 3)]
    days[4]["items"] = [item("Far mid", FAR[0], FAR[1])]
    _, moved, _ = bases.fit_days(days, ctx)
    assert moved == [{"name": "Late A", "from_day": 1, "to_day": 2}]
