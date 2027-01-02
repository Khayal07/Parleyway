"""Geocode servisi: MockTransport ilə Nominatim cavabları simulyasiya olunur."""

import httpx
import pytest

from app.services import geocode as geo
from app.services.cache import KVCache


class FakeTime:
    """Hər monotonic çağırışında 10s irəli gedir — rate-limit sleep-i sıfırlanır."""

    def __init__(self):
        self.t = 0.0

    def monotonic(self):
        self.t += 10.0
        return self.t


@pytest.fixture(autouse=True)
def isolate(monkeypatch):
    monkeypatch.setattr(geo, "_cache", KVCache("geo", persist=False))
    monkeypatch.setattr(geo, "_last_request", 0.0)
    monkeypatch.setattr(geo, "_failures", 0)
    monkeypatch.setattr(geo, "_paused_until", 0.0)
    monkeypatch.setattr(geo, "time", FakeTime())


def patch_transport(monkeypatch, handler):
    real_client = httpx.AsyncClient
    counter = {"requests": 0}

    def counting_handler(request):
        counter["requests"] += 1
        return handler(request)

    def factory(**kwargs):
        return real_client(transport=httpx.MockTransport(counting_handler))

    monkeypatch.setattr(geo.httpx, "AsyncClient", factory)
    return counter


async def test_geocode_found(monkeypatch):
    patch_transport(monkeypatch, lambda r: httpx.Response(200, json=[{"lat": "41.9", "lon": "12.5"}]))
    assert await geo.geocode("Colosseum", "Rome") == (41.9, 12.5)


async def test_geocode_not_found_returns_none(monkeypatch):
    patch_transport(monkeypatch, lambda r: httpx.Response(200, json=[]))
    assert await geo.geocode("Nowhere", "Rome") is None


async def test_geocode_http_error_returns_none(monkeypatch):
    def handler(request):
        raise httpx.ConnectError("boom")

    patch_transport(monkeypatch, handler)
    assert await geo.geocode("Colosseum", "Rome") is None


async def test_geocode_cache_hit_no_second_request(monkeypatch):
    counter = patch_transport(monkeypatch, lambda r: httpx.Response(200, json=[{"lat": "1", "lon": "2"}]))
    await geo.geocode("Colosseum", "Rome")
    await geo.geocode("Colosseum", "Rome")
    assert counter["requests"] == 1


async def test_geocode_near_uses_bounded_viewbox(monkeypatch):
    seen = {}

    def handler(request):
        seen["params"] = dict(request.url.params)
        return httpx.Response(200, json=[{"lat": "41.9", "lon": "12.5"}])

    patch_transport(monkeypatch, handler)
    await geo.geocode_near("Pantheon", (41.9, 12.5))
    assert seen["params"]["bounded"] == "1"
    assert "viewbox" in seen["params"]


@pytest.mark.parametrize("outage", [
    httpx.Response(429, text="Too many requests"),
    httpx.Response(200, text="<html>maintenance</html>"),
    httpx.Response(200, json={"error": "Unable to geocode"}),
    httpx.ReadTimeout("slow"),
])
async def test_outage_is_not_remembered_as_not_found(monkeypatch, outage):
    answers = [outage, httpx.Response(200, json=[{"lat": "41.9", "lon": "12.5"}])]

    def handler(request):
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    patch_transport(monkeypatch, handler)
    assert await geo.geocode("Colosseum", "Rome") is None
    assert await geo.geocode("Colosseum", "Rome") == (41.9, 12.5)


async def test_unknown_place_is_remembered(monkeypatch):
    counter = patch_transport(monkeypatch, lambda r: httpx.Response(200, json=[]))
    await geo.geocode("Nowhere", "Rome")
    await geo.geocode("Nowhere", "Rome")
    assert counter["requests"] == 1


async def test_nominatim_down_is_not_asked_for_every_place(monkeypatch):
    """24 stops at 15 s each used to eat the whole time limit of a plan."""
    monkeypatch.setattr(geo, "PAUSE_S", 10_000)
    counter = patch_transport(monkeypatch, lambda r: httpx.Response(503))
    for k in range(10):
        assert await geo.geocode(f"Place {k}", "Rome") is None
    assert counter["requests"] == geo.MAX_FAILURES


async def test_city_name_cannot_fill_the_cache_entry_of_another_search(monkeypatch):
    """A trip to "Trevi Fountain|near|41.9,12.5" used to plant coordinates for everybody."""
    answers = [[{"lat": "1", "lon": "1"}], [{"lat": "41.9", "lon": "12.48"}]]
    patch_transport(monkeypatch, lambda r: httpx.Response(200, json=answers.pop(0)))
    await geo.geocode("near:41.9,12.5:trevi fountain")
    assert await geo.geocode_near("Trevi Fountain", (41.9, 12.5)) == (41.9, 12.48)


async def test_find_place_says_what_it_is_and_when_it_is_open(monkeypatch):
    seen = {}

    def handler(request):
        seen.update(request.url.params)
        return httpx.Response(200, json=[
            {"lat": "41.9", "lon": "12.47", "type": "park", "extratags": {"opening_hours": "24/7"}},
        ])

    counter = patch_transport(monkeypatch, handler)
    place = {"lat": 41.9, "lon": 12.47, "type": "park", "hours": "24/7"}
    assert await geo.find_place("Villa", (41.9, 12.5)) == place
    assert await geo.find_place("Villa", (41.9, 12.5)) == place
    assert counter["requests"] == 1
    assert seen["extratags"] == "1" and seen["bounded"] == "1"


async def test_find_place_unknown(monkeypatch):
    counter = patch_transport(monkeypatch, lambda r: httpx.Response(200, json=[]))
    assert await geo.find_place("Nowhere", (41.9, 12.5)) is None
    assert await geo.find_place("Nowhere", (41.9, 12.5)) is None
    assert counter["requests"] == 1
