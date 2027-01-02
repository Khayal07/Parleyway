"""Interest Agent: normalizasiya və revise əvəzetmə məntiqi (ask_json mock-lanır)."""

import pytest

from app.agents import interest
from app.agents.base import AgentError
from app.llm import prompts
from app.models import Trip

from .conftest import make_item


def test_normalize_item_clamps_values():
    item = interest._normalize_item(
        {"name": "  X  ", "category": "FOOD", "est_cost": -5, "duration_min": 5000, "lat": 41.9, "lon": 12.5}
    )
    assert item["name"] == "X"
    assert item["category"] == "food"
    assert item["est_cost"] == 0.0
    assert item["duration_min"] == 600
    # LLM koordinatı ayrıca saxlanılır, lat/lon boş başlayır
    assert item["lat"] is None and item["llm_lat"] == 41.9


def test_normalize_item_invalid_category_and_missing_name():
    assert interest._normalize_item({"name": "X", "category": "spa"})["category"] == "other"
    assert interest._normalize_item({"category": "food"}) is None


def test_normalize_days_fills_missing_days():
    days = interest.normalize_days([{"day": 2, "items": [{"name": "X"}]}], 3)
    assert [d["day"] for d in days] == [1, 2, 3]
    assert days[0]["items"] == [] and len(days[1]["items"]) == 1


def test_normalize_days_all_empty_raises():
    with pytest.raises(AgentError):
        interest.normalize_days([], 2)


@pytest.mark.parametrize("raw, cost, minutes", [
    ({"est_cost": None, "duration_min": None}, 0, 90),
    ({"est_cost": "free", "duration_min": "90 min"}, 0, 90),
    ({"est_cost": "€15", "duration_min": "1.5"}, 15, 15),
    ({"est_cost": "15-20", "duration_min": "120"}, 15, 120),
    ({"est_cost": "1,500 JPY"}, 1500, 90),
    ({"est_cost": "12,50"}, 12.5, 90),
    ({"est_cost": float("inf"), "duration_min": float("inf")}, 0, 90),
    ({"est_cost": 6_000_000}, interest.MAX_COST, 90),
    ({"est_cost": ["?"], "duration_min": {}}, 0, 90),
])
def test_sloppy_numbers_do_not_lose_the_place(raw, cost, minutes):
    item = interest._normalize_item({"name": "X", **raw})
    assert (item["est_cost"], item["duration_min"]) == (cost, minutes)


@pytest.mark.parametrize("lat, lon", [(float("nan"), 12.5), ("x", 12.5), (91, 12.5), (41.9, None)])
def test_impossible_coordinates_are_ignored(lat, lon):
    item = interest._normalize_item({"name": "X", "lat": lat, "lon": lon})
    assert item["llm_lat"] is None and item["llm_lon"] is None


@pytest.mark.parametrize("raw", [None, "Colosseum", {"name": None}, {"name": ""}, {"name": " \x00 "}, {"name": 5}])
def test_item_without_a_usable_name_is_skipped(raw):
    assert interest._normalize_item(raw) is None


def test_control_characters_are_removed_from_names():
    assert interest._normalize_item({"name": "Trevi\x00\n Fountain"})["name"] == "Trevi Fountain"


def names_per_day(raw_days, num_days=2, **kwargs):
    return [[i["name"] for i in d["items"]] for d in interest.normalize_days(raw_days, num_days, **kwargs)]


@pytest.mark.parametrize("first, second", [
    (1, 2), ("1", "2"), ("Day 1", "Day 2"), ("1.0", "2.0"), (0, 1), (None, None), (1, 1),
    (12, 13), (1, 13),
])
def test_day_numbers_the_model_may_send(first, second):
    raw = [{"day": first, "items": [{"name": "A"}]}, {"day": second, "items": [{"name": "B"}]}]
    assert names_per_day(raw) == [["A"], ["B"]]


def test_broken_parts_of_a_plan_do_not_cost_the_rest():
    raw = ["text", None, {"day": 1, "items": None}, {"day": 2, "items": ["text", None, {"name": "B"}]}]
    assert names_per_day(raw) == [[], ["B"]]


@pytest.mark.parametrize("raw_days", [None, {"1": []}, "text"])
def test_days_that_are_not_a_list(raw_days):
    with pytest.raises(AgentError):
        interest.normalize_days(raw_days, 2)
    assert names_per_day(raw_days, allow_empty=True) == [[], []]


def test_a_place_appears_once_in_the_trip():
    raw = [{"day": 1, "items": [{"name": "A"}, {"name": "a"}]}, {"day": 2, "items": [{"name": "A"}, {"name": "B"}]}]
    assert names_per_day(raw) == [["A"], ["B"]]


def test_excluded_places_are_removed_even_if_the_model_adds_them():
    raw = [{"day": 1, "items": [{"name": "Tokyo Skytree Town"}, {"name": "Çemberlitaş Sütunu"}, {"name": "Ueno"}]}]
    assert names_per_day(raw, 1, avoid=["tokyo skytree", "cemberlitas sutunu"]) == [["Ueno"]]


def test_must_visit_is_recognised_by_name_or_by_the_users_wording():
    raw = [{"day": 1, "items": [
        {"name": "Colosseo", "for": "Colosseum"}, {"name": "Trevi Fountain"}, {"name": "Pantheon", "for": "Louvre"},
    ]}]
    (day,) = interest.normalize_days(raw, 1, must_visit=["Colosseum", "Trevi"])
    assert [i.get("must_visit") for i in day["items"]] == ["Colosseum", "Trevi", None]


def make_trip(**fields):
    return Trip(city="Rome", budget=100.0, travelers=1, currency="USD", language="en", interests=[], **fields)


@pytest.mark.parametrize("say", [None, "", 5])
async def test_missing_say_gets_the_default_text(monkeypatch, say):
    async def fake_ask_json(system, user, max_tokens, temperature=0.7):
        return {"say": say, "days": [{"day": 1, "items": [{"name": "Colosseum"}]}]}, None

    monkeypatch.setattr(interest, "ask_json", fake_ask_json)
    text = (await interest.propose(make_trip(), 1)).say
    assert text == prompts.msg("en", "say_propose_default")


async def revise_with(monkeypatch, replacements, items, objections, **trip_fields):
    async def fake_ask_json(system, user, max_tokens, temperature=0.7):
        return {"say": "ok", "replacements": replacements}, None

    monkeypatch.setattr(interest, "ask_json", fake_ask_json)
    days = [{"day": n, "items": day} for n, day in enumerate(items, start=1)]
    new_days = (await interest.revise(make_trip(**trip_fields), days, objections)).days
    return [[i["name"] for i in d["items"]] for d in new_days]


DINNER = [[make_item(name="Dinner", est_cost=50), make_item(name="Park", est_cost=0)], [make_item(name="Museum")]]
TOO_EXPENSIVE = [{"day": 1, "name": "Dinner", "reason": "too expensive", "target": 20}]


@pytest.mark.parametrize("replacements", [
    None, "text", [None, "x"], [{"day": 1}],
    [{"day": 1, "replace": "Dinner", "item": {"name": "Caviar", "est_cost": 80}}],  # costs more
    [{"day": 1, "replace": "Dinner", "item": {"name": "museum", "est_cost": 5}}],  # already on day 2
    [{"day": 1, "replace": "Dinner", "item": {"name": "Hard Rock Cafe", "est_cost": 5}}],  # excluded by the user
    [{"day": 2, "replace": "Museum", "item": {"name": "Other", "est_cost": 5}}],  # nobody objected to it
])
async def test_useless_replacements_change_nothing(monkeypatch, replacements):
    names = await revise_with(monkeypatch, replacements, DINNER, TOO_EXPENSIVE, avoid=["Hard Rock Cafe"])
    assert names == [["Dinner", "Park"], ["Museum"]]


async def test_replacement_finds_its_stop_when_the_day_is_wrong(monkeypatch):
    replacements = [{"day": "two", "replace": "dinner", "item": {"name": "Street food", "est_cost": "8"}}]
    names = await revise_with(monkeypatch, replacements, DINNER, TOO_EXPENSIVE)
    assert names == [["Street food", "Park"], ["Museum"]]


async def test_revision_is_told_what_is_already_in_the_plan(monkeypatch):
    seen = {}

    async def fake_ask_json(system, user, max_tokens, temperature=0.7):
        seen["user"] = user
        return {"say": "ok", "replacements": []}, None

    monkeypatch.setattr(interest, "ask_json", fake_ask_json)
    days = [{"day": 1, "items": [make_item(name="Opera", est_cost=90), make_item(name="Pantheon")]}]
    pois = {"history": [{"name": "Pantheon", "lat": 1, "lon": 1}, {"name": "Forum", "lat": 1, "lon": 1}]}
    await interest.revise(make_trip(), days, [{"day": 1, "name": "Opera", "reason": "too expensive"}], pois)
    assert "do NOT suggest these: Opera; Pantheon." in seen["user"]
    assert "history: Forum\n" in seen["user"]


def test_parse_hotel_nightly():
    assert interest._parse_hotel_nightly(85.5) == 85.5
    assert interest._parse_hotel_nightly("120") == 120.0
    assert interest._parse_hotel_nightly(None) is None
    assert interest._parse_hotel_nightly("bahalı") is None
    assert interest._parse_hotel_nightly(0) is None
    assert interest._parse_hotel_nightly(99999) is None


async def test_propose_returns_hotel_estimate(monkeypatch):
    async def fake_ask_json(system, user, max_tokens, temperature=0.7):
        return {
            "say": "ok",
            "days": [{"day": 1, "items": [{"name": "Colosseum"}]}],
            "hotel_nightly_est": 95,
            "taxi_per_km_est": "1.8",
        }, None

    monkeypatch.setattr(interest, "ask_json", fake_ask_json)
    offer = await interest.propose(make_trip(), 1)
    assert offer.nightly == 95.0
    assert offer.taxi_per_km == 1.8
    assert offer.days[0]["items"][0]["name"] == "Colosseum"


async def test_propose_passes_flight_times_to_the_prompt(monkeypatch):
    seen = {}

    async def fake_ask_json(system, user, max_tokens, temperature=0.7):
        seen["user"] = user
        return {"say": "ok", "days": [{"day": 1, "items": [{"name": "Colosseum"}]}]}, None

    monkeypatch.setattr(interest, "ask_json", fake_ask_json)
    text = prompts.arrival_block(2, "10:00", "20:00")
    offer = await interest.propose(make_trip(), 1, arrival_text=text)
    assert text in seen["user"]
    assert "taxi_per_km_est" in seen["user"]
    assert offer.taxi_per_km is None


def test_parse_taxi_per_km():
    assert interest._parse_taxi_per_km(2) == 2.0
    assert interest._parse_taxi_per_km(-1) is None
    assert interest._parse_taxi_per_km("x") is None
    assert interest._parse_taxi_per_km(5000) is None


async def test_revise_replaces_objected_item(monkeypatch):
    days = [{"day": 1, "items": [make_item(name="Expensive", est_cost=90)]}]
    objections = [{"day": 1, "name": "Expensive", "reason": "too expensive"}]

    async def fake_ask_json(system, user, max_tokens, temperature=0.7):
        return {
            "say": "ok",
            "replacements": [{"day": 1, "replace": "Expensive", "item": {"name": "Cheap", "est_cost": 5}}],
        }, None

    monkeypatch.setattr(interest, "ask_json", fake_ask_json)
    new_days = (await interest.revise(make_trip(), days, objections)).days
    assert new_days[0]["items"][0]["name"] == "Cheap"
    # orijinal siyahı dəyişməz qalır
    assert days[0]["items"][0]["name"] == "Expensive"


async def test_revise_fallback_match_by_objection_name(monkeypatch):
    # LLM "replace" adını səhv yazsa, etiraz adına görə tapılır
    days = [{"day": 1, "items": [make_item(name="Expensive", est_cost=90)]}]
    objections = [{"day": 1, "name": "Expensive", "reason": "too expensive"}]

    async def fake_ask_json(system, user, max_tokens, temperature=0.7):
        return {
            "say": "ok",
            "replacements": [{"day": 1, "replace": "WRONG NAME", "item": {"name": "Cheap", "est_cost": 5}}],
        }, None

    monkeypatch.setattr(interest, "ask_json", fake_ask_json)
    new_days = (await interest.revise(make_trip(), days, objections)).days
    assert new_days[0]["items"][0]["name"] == "Cheap"


async def test_revise_prevents_same_day_duplicate(monkeypatch):
    days = [{"day": 1, "items": [make_item(name="Pantheon", est_cost=5), make_item(name="Expensive", est_cost=90)]}]
    objections = [{"day": 1, "name": "Expensive", "reason": "too expensive"}]

    async def fake_ask_json(system, user, max_tokens, temperature=0.7):
        return {
            "say": "ok",
            "replacements": [{"day": 1, "replace": "Expensive", "item": {"name": "Pantheon", "est_cost": 5}}],
        }, None

    monkeypatch.setattr(interest, "ask_json", fake_ask_json)
    new_days = (await interest.revise(make_trip(), days, objections)).days
    # dublikat yaranmır — "Expensive" yerində qalır
    names = [i["name"] for i in new_days[0]["items"]]
    assert names.count("Pantheon") == 1
    assert "Expensive" in names
