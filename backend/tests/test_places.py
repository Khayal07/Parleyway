"""Geoapify airport + hotel lookups (MockTransport, no network)."""

import httpx
import pytest

from app.config import settings
from app.services import places
from app.services.cache import KVCache

CENTER = (41.9, 12.5)


@pytest.fixture(autouse=True)
def isolate(monkeypatch):
    monkeypatch.setattr(places, "_cache", KVCache("places", persist=False))
    monkeypatch.setattr(settings, "geoapify_api_key", "test-key")


def patch_transport(monkeypatch, features):
    real_client = httpx.AsyncClient
    seen = {"requests": 0, "params": []}

    def handler(request):
        seen["requests"] += 1
        seen["params"].append(dict(request.url.params))
        return httpx.Response(200, json={"features": features})

    def factory(**kwargs):
        return real_client(transport=httpx.MockTransport(handler))

    monkeypatch.setattr(places.httpx, "AsyncClient", factory)
    return seen


def feat(name, lat, lon, categories=None, raw=None):
    props = {"name": name, "lat": lat, "lon": lon, "categories": categories or ["airport"]}
    if raw:
        props["datasource"] = {"raw": raw}
    return {"properties": props}


async def test_international_airport_beats_closer_airfield(monkeypatch):
    patch_transport(monkeypatch, [
        feat("Urbe", 41.95, 12.5),  # small airfield, ~5 km
        feat("Fiumicino", 41.80, 12.25, ["airport", "airport.international"]),
    ])
    airport = await places.fetch_airport(CENTER)
    assert airport["name"] == "Fiumicino"
    assert 20 < airport["km_to_center"] < 30


async def test_iata_tag_counts_as_major(monkeypatch):
    patch_transport(monkeypatch, [feat("Small", 41.92, 12.5), feat("Ciampino", 41.80, 12.59, raw={"iata": "CIA"})])
    assert (await places.fetch_airport(CENTER))["name"] == "Ciampino"


async def test_closest_airport_when_none_is_major(monkeypatch):
    patch_transport(monkeypatch, [feat("Far", 42.2, 12.5), feat("Near", 41.95, 12.5)])
    assert (await places.fetch_airport(CENTER))["name"] == "Near"


async def test_airport_beyond_60_km_is_ignored(monkeypatch):
    patch_transport(monkeypatch, [feat("Too far", 42.6, 12.5, ["airport", "airport.international"])])
    assert await places.fetch_airport(CENTER) is None


async def test_airport_is_cached_per_city(monkeypatch):
    seen = patch_transport(monkeypatch, [])
    assert await places.fetch_airport(CENTER) is None
    assert await places.fetch_airport(CENTER) is None  # "no airport" is cached too
    assert seen["requests"] == 1
    assert seen["params"][0]["categories"] == "airport"
    assert seen["params"][0]["filter"] == "circle:12.5,41.9,60000"


async def test_hotels_are_named_unique_and_cached(monkeypatch):
    seen = patch_transport(monkeypatch, [
        feat("Hotel A", 41.90, 12.49), feat("hotel a", 41.91, 12.49), feat("", 41.9, 12.5),
        {"properties": {"name": "No coords"}}, feat("Hotel B", 41.89, 12.47),
    ])
    hotels = await places.fetch_hotels(CENTER)
    assert [h["name"] for h in hotels] == ["Hotel A", "Hotel B"]
    await places.fetch_hotels(CENTER)
    assert seen["requests"] == 1
    assert seen["params"][0]["categories"] == "accommodation.hotel"


async def test_no_api_key_makes_no_requests(monkeypatch):
    monkeypatch.setattr(settings, "geoapify_api_key", "")
    seen = patch_transport(monkeypatch, [feat("X", 41.9, 12.5)])
    assert await places.fetch_airport(CENTER) is None
    assert await places.fetch_hotels(CENTER) == []
    assert seen["requests"] == 0


async def test_http_error_returns_empty_and_is_not_cached(monkeypatch):
    real_client = httpx.AsyncClient
    calls = {"n": 0}

    def handler(request):
        calls["n"] += 1
        return httpx.Response(500)

    def factory(**kwargs):
        return real_client(transport=httpx.MockTransport(handler))

    monkeypatch.setattr(places.httpx, "AsyncClient", factory)
    assert await places.fetch_airport(CENTER) is None
    assert await places.fetch_hotels(CENTER) == []
    # An outage must not be remembered as "this city has no airport"
    await places.fetch_airport(CENTER)
    assert calls["n"] == 3
