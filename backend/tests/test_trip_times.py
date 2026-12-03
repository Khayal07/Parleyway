"""Optional arrival/departure times: validation, storage and old trips without them."""

import pytest

from .conftest import register_user
from .test_api_trips import VALID_PAYLOAD


async def test_create_trip_with_times(client):
    headers = await register_user(client)
    resp = await client.post(
        "/api/trips", json={**VALID_PAYLOAD, "arrival_time": "14:30", "departure_time": "09:05"}, headers=headers
    )
    assert resp.status_code == 201, resp.text
    data = resp.json()
    assert data["arrival_time"] == "14:30"
    assert data["departure_time"] == "09:05"


async def test_create_trip_without_times(client):
    headers = await register_user(client)
    resp = await client.post("/api/trips", json=VALID_PAYLOAD, headers=headers)
    assert resp.status_code == 201
    assert resp.json()["arrival_time"] is None
    assert resp.json()["departure_time"] is None


async def test_empty_time_counts_as_not_given(client):
    headers = await register_user(client)
    resp = await client.post("/api/trips", json={**VALID_PAYLOAD, "arrival_time": ""}, headers=headers)
    assert resp.status_code == 201
    assert resp.json()["arrival_time"] is None


@pytest.mark.parametrize("bad", ["25:00", "9:30", "12:60", "noon", "12:30:00", 1230])
async def test_invalid_time_returns_code(client, bad):
    headers = await register_user(client)
    resp = await client.post("/api/trips", json={**VALID_PAYLOAD, "departure_time": bad}, headers=headers)
    assert resp.status_code == 422
    assert resp.json()["detail"] == "invalid_time"


async def test_same_day_trip_arrival_after_departure(client):
    headers = await register_user(client)
    payload = {
        **VALID_PAYLOAD, "end_date": VALID_PAYLOAD["start_date"],
        "arrival_time": "18:00", "departure_time": "10:00",
    }
    resp = await client.post("/api/trips", json=payload, headers=headers)
    assert resp.status_code == 422
    assert resp.json()["detail"] == "arrival_after_departure"


async def test_multi_day_trip_allows_late_arrival_early_departure(client):
    headers = await register_user(client)
    resp = await client.post(
        "/api/trips", json={**VALID_PAYLOAD, "arrival_time": "22:00", "departure_time": "07:00"}, headers=headers
    )
    assert resp.status_code == 201
