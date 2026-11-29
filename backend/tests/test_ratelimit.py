"""Database-backed rate limits and the daily trip quota."""

import pytest
from fastapi import HTTPException

from app.config import settings
from app.ratelimit import AUTH_LIMIT, hit
from tests.conftest import register_user

TRIP_BODY = {
    "city": "Rome",
    "start_date": "2026-08-10",
    "end_date": "2026-08-11",
    "budget": 500,
    "currency": "USD",
    "travelers": 2,
    "interests": ["history"],
    "language": "en",
}


async def test_hit_blocks_after_limit(session):
    for _ in range(3):
        await hit(session, "t", "k", limit=3, window_s=60)
    with pytest.raises(HTTPException) as exc:
        await hit(session, "t", "k", limit=3, window_s=60)
    assert exc.value.status_code == 429
    assert "Retry-After" in exc.value.headers


async def test_hit_keys_and_buckets_are_independent(session):
    await hit(session, "t", "a", limit=1, window_s=60)
    await hit(session, "t", "b", limit=1, window_s=60)  # another key
    await hit(session, "u", "a", limit=1, window_s=60)  # another bucket


async def test_hit_window_expires(session, monkeypatch):
    import app.ratelimit as rl
    from datetime import UTC, datetime, timedelta

    start = datetime(2026, 1, 1, tzinfo=UTC)
    clock = {"now": start}

    class FakeDatetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return clock["now"]

    monkeypatch.setattr(rl, "datetime", FakeDatetime)
    await hit(session, "t", "k", limit=1, window_s=60)
    clock["now"] = start + timedelta(seconds=61)
    await hit(session, "t", "k", limit=1, window_s=60)  # window passed — allowed


async def test_login_returns_429_after_limit(client):
    await register_user(client, email="rl@example.com")
    body = {"email": "rl@example.com", "password": "wrong-pass"}
    # register used one auth hit
    for _ in range(AUTH_LIMIT - 1):
        resp = await client.post("/api/auth/login", json=body)
        assert resp.status_code == 401
    resp = await client.post("/api/auth/login", json=body)
    assert resp.status_code == 429


async def test_signups_per_ip_are_capped(client, monkeypatch):
    monkeypatch.setattr(settings, "signups_per_ip_per_day", 2)
    await register_user(client, email="s1@example.com")
    await register_user(client, email="s2@example.com")
    resp = await client.post("/api/auth/register", json={"email": "s3@example.com", "password": "password123"})
    assert resp.status_code == 429


async def test_trip_creation_429_after_user_quota(client):
    headers = await register_user(client, email="tripper@example.com")
    for _ in range(settings.trips_per_user_per_day):
        resp = await client.post("/api/trips", json=TRIP_BODY, headers=headers)
        assert resp.status_code == 201
    resp = await client.post("/api/trips", json=TRIP_BODY, headers=headers)
    assert resp.status_code == 429


async def test_trip_quota_is_per_user(client):
    h1 = await register_user(client, email="u1@example.com")
    for _ in range(settings.trips_per_user_per_day):
        await client.post("/api/trips", json=TRIP_BODY, headers=h1)
    h2 = await register_user(client, email="u2@example.com")
    resp = await client.post("/api/trips", json=TRIP_BODY, headers=h2)
    assert resp.status_code == 201


async def test_site_wide_daily_cap(client, monkeypatch):
    monkeypatch.setattr(settings, "trips_per_day_total", 2)
    h1 = await register_user(client, email="a@example.com")
    h2 = await register_user(client, email="b@example.com")
    assert (await client.post("/api/trips", json=TRIP_BODY, headers=h1)).status_code == 201
    assert (await client.post("/api/trips", json=TRIP_BODY, headers=h2)).status_code == 201
    resp = await client.post("/api/trips", json=TRIP_BODY, headers=h1)
    assert resp.status_code == 429
