"""Trip form input: dates that can really be planned, and text every database accepts."""

from datetime import UTC, datetime, timedelta

import pytest

from .conftest import register_user
from .test_api_trips import VALID_PAYLOAD


def utc_day(n: int) -> str:
    return str(datetime.now(UTC).date() + timedelta(days=n))


@pytest.mark.parametrize("start, end, code", [
    (-1, 0, None),  # still today west of UTC
    (-2, 0, "trip_in_past"),
    (730, 731, None),
    (731, 732, "trip_too_far"),
])
async def test_trip_dates_have_to_be_near(client, start, end, code):
    headers = await register_user(client)
    body = {**VALID_PAYLOAD, "start_date": utc_day(start), "end_date": utc_day(end)}
    resp = await client.post("/api/trips", json=body, headers=headers)
    assert resp.status_code == (422 if code else 201)
    assert resp.json().get("detail") == code


async def test_control_characters_are_removed(client):
    headers = await register_user(client)
    body = {**VALID_PAYLOAD, "city": "\x00Ro\x07me\x00", "must_visit": ["Trevi\x00", "\x00"], "avoid": ["\x1b[31mZoo"]}
    data = (await client.post("/api/trips", json=body, headers=headers)).json()
    assert data["city"] == "Ro me"
    assert data["must_visit"] == ["Trevi"]
    assert data["avoid"] == ["[31mZoo"]
    only_control = await client.post("/api/trips", json={**body, "city": "\x00\x00\x00"}, headers=headers)
    assert only_control.status_code == 422
