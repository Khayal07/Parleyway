"""Shared builders for the base / arrival / departure tests."""

from datetime import date

from app.agents import bases

from .conftest import make_item

CENTER = (41.90, 12.49)
FAR = (41.96, 12.70)
HOTEL = {"name": "Hotel Centro", "lat": 41.9005, "lon": 12.4905}
HOTEL_FAR = {"name": "Hotel Lontano", "lat": 41.9605, "lon": 12.7005}
AIRPORT = {"name": "Fiumicino", "lat": 41.80, "lon": 12.25, "km_to_center": 22.6}
START = date(2026, 7, 20)


def item(name, lat, lon, minutes=90, category="history"):
    return make_item(name=name, lat=lat, lon=lon, duration_min=minutes, category=category)


def near(name, k=0, minutes=90):
    """A stop a few hundred metres from the central hotel."""
    return item(name, CENTER[0] + 0.003 * (k + 1), CENTER[1] + 0.002 * (k + 1), minutes)


def lodging_for(
    num_days, arrival=None, departure=None, airport=AIRPORT, hotels=(HOTEL,), base_list=None,
    per_km=2.0, travelers=2, nightly=100.0,
):
    times = bases.resolve_times(arrival, departure, num_days)
    base_list = base_list or [{"lat": CENTER[0], "lon": CENTER[1], "from_day": 1, "to_day": num_days}]
    stays = bases.build_stays(base_list, list(hotels), START, num_days, nightly, 1)
    transfers = bases.build_transfers(stays, airport, CENTER, times, per_km, travelers, num_days)
    return {
        "v": 2, "rooms": 1, "stays": stays, "airport": airport, "transfers": transfers,
        "center": {"lat": CENTER[0], "lon": CENTER[1]},
        "arrival": times["arrival"], "departure": times["departure"], "assumed": times["assumed"],
    }


def ctx_for(num_days, **kw):
    return bases.context(lodging_for(num_days, **kw), num_days)


def kinds(timeline):
    return [e["kind"] for e in timeline.events]
