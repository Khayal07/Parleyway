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


def city_airport(name, km, langs, iata=None, kind=None, military=False, international=True):
    """An airport `km` north of CENTER, shaped like the real Geoapify answers of January 2027."""
    raw = {f"name:{i}": name for i in range(langs)}
    raw |= {k: v for k, v in (("iata", iata), ("aerodrome:type", kind)) if v}
    categories = ["airport"] + ["airport.international"] * international + ["airport.military"] * military
    return feat(name, CENTER[0] + km / 111.32, CENTER[1], categories, raw)


@pytest.mark.parametrize("expected, airports", [
    ("Istanbul Airport", [
        city_airport("Ataturk (closed)", 13.2, 17, "ISL", "public"),
        city_airport("Istanbul Airport", 36.2, 55, "IST", "international"),
        city_airport("Sabiha Gokcen", 30.7, 8, "SAW", "international"),
    ]),
    ("Heydar Aliyev", [
        city_airport("Zabrat", 18.0, 1, "ZXT"), city_airport("Heydar Aliyev", 21.3, 7, "GYD", "public"),
    ]),
    ("JFK", [
        city_airport("Skyports Seaplane Base", 3.7, 1, "NYS"), city_airport("JFK", 20.6, 10, "JFK", "international"),
        city_airport("LaGuardia", 13.2, 5, "LGA", "international"),
    ]),
    ("Charles de Gaulle", [
        city_airport("Villacoublay air base", 13.1, 2, "VIY", military=True, international=False),
        city_airport("Le Bourget", 14.1, 9, "LBG", "civil"), city_airport("Orly", 14.8, 11, "ORY", "public"),
        city_airport("Charles de Gaulle", 24.7, 14, "CDG", "public"),
    ]),
    ("Haneda", [
        city_airport("Narita", 58.0, 17, "NRT", "international"), city_airport("Haneda", 14.6, 14, "HND", "international"),
    ]),
])
async def test_main_airport_of_a_real_city(monkeypatch, expected, airports):
    patch_transport(monkeypatch, airports)
    assert (await places.fetch_airport(CENTER))["name"] == expected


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
    assert (hotels[0]["kind"], hotels[0]["stars"]) == ("hotel", None)
    await places.fetch_hotels(CENTER)
    assert seen["requests"] == 1
    assert seen["params"][0]["categories"] == "accommodation.hotel,accommodation.hostel,accommodation.guest_house"


def test_hotels_carry_what_tells_their_price():
    def place(name, **raw):
        return {"properties": {"name": name, "lat": 41.9, "lon": 12.5, "datasource": {"raw": raw}}}

    hotels = places.pick_hotels([
        place("Grand", tourism="hotel", stars="5S"), place("Bunk", tourism="hostel"),
        place("Pia", tourism="guest_house", stars="2.5"), place("Odd", tourism="motel", stars="yes"),
    ])
    assert [(h["kind"], h["stars"]) for h in hotels] == [
        ("hotel", 5), ("hostel", None), ("guest_house", 2), ("hotel", None),
    ]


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


def test_evening_spots_are_known_places_without_a_ticket():
    square, street = ["tourism.sights.square"], ["highway.pedestrian"]
    spots = places.pick_evening_spots([
        feat("Side Street", 41.91, 12.5, street),
        feat("Piazza Navona", 41.90, 12.5, square, {"wikidata": "Q1", "wikipedia": "it:Piazza Navona"}),
        feat("Next Door", 41.9005, 12.5, square),  # about 55 m from the famous one
        feat("Private", 41.92, 12.5, square, {"access": "private"}),
        feat("Ticket", 41.93, 12.5, ["tourism.attraction.viewpoint"], {"fee": "yes"}),
        feat("Via Sacra", 41.94, 12.5, street, {"historic": "archaeological_site"}),
        feat("Villa", 41.95, 12.5, ["leisure.park"], {"opening_hours": "24/7"}),
        feat("Museum", 41.96, 12.5, ["entertainment.museum"]),
    ])
    assert [(s["name"], s["kind"], s["hours"]) for s in spots] == [
        ("Piazza Navona", "square", None), ("Side Street", "street", None), ("Villa", "park", "24/7"),
    ]


async def test_evening_spots_are_asked_for_once(monkeypatch):
    seen = patch_transport(monkeypatch, [feat("Piazza", 41.9, 12.5, ["tourism.sights.square"])])
    first = await places.fetch_evening_spots(CENTER)
    assert await places.fetch_evening_spots(CENTER) == first and len(first) == 1
    assert seen["requests"] == len(places.EVENING_GROUPS)


async def test_evening_spots_survive_a_part_that_does_not_answer(monkeypatch):
    asked = []

    async def get(params):
        asked.append(params["categories"])
        return None if "park" in params["categories"] else [feat("Piazza", 41.9, 12.5, ["tourism.sights.square"])]

    monkeypatch.setattr(places, "_get", get)
    assert [s["name"] for s in await places.fetch_evening_spots(CENTER)] == ["Piazza"]
    await places.fetch_evening_spots(CENTER)
    assert len(asked) == 2 * len(places.EVENING_GROUPS)  # not remembered


async def test_evening_spots_without_a_key(monkeypatch):
    monkeypatch.setattr(settings, "geoapify_api_key", "")
    assert await places.fetch_evening_spots(CENTER) == []


def test_student_houses_are_not_hotels():
    def place(name):
        return {"properties": {"name": name, "lat": 41.9, "lon": 12.5}}

    hotels = places.pick_hotels([place("Özel Erkek Öğrenci Yurdu"), place("Student Dormitory 4"), place("Student Hotel")])
    assert [h["name"] for h in hotels] == ["Student Hotel"]
