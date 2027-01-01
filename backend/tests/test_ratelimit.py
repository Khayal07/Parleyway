"""Database-backed rate limits and the daily trip quota."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import HTTPException
from sqlalchemy import update

from app.config import settings
from app.models import Trip
from app.ratelimit import AUTH_LIMIT, claim_run, hit
from tests.conftest import register_user
from tests.test_api_trips import VALID_PAYLOAD as TRIP_BODY, owner_id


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


async def test_rejected_forms_do_not_use_up_the_daily_sign_ups(client, monkeypatch):
    monkeypatch.setattr(settings, "signups_per_ip_per_day", 1)
    for body in ({"email": "typo", "password": "password123"}, {"email": "a@example.com", "password": "short"}):
        assert (await client.post("/api/auth/register", json=body)).status_code == 422
    await register_user(client, email="a@example.com")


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


async def store(client, headers) -> str:
    resp = await client.post("/api/trips", json=TRIP_BODY, headers=headers)
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


async def start(client, headers, trip_id):
    return await client.get(f"/api/trips/{trip_id}/stream", headers=headers)


async def backdate(session, column, trip_id=None):
    """Moves a trip (or all of them) two days into the past."""
    where = [Trip.id == uuid.UUID(trip_id)] if trip_id else []
    await session.execute(update(Trip).where(*where).values({column: datetime.now(UTC) - timedelta(days=2)}))
    await session.commit()


async def test_stored_trips_do_not_use_up_the_site_cap(client, monkeypatch):
    monkeypatch.setattr(settings, "trips_per_day_total", 1)
    hoarder = await register_user(client, email="a@example.com")
    visitor = await register_user(client, email="b@example.com")
    for _ in range(3):
        await store(client, hoarder)
    await store(client, visitor)


async def test_site_wide_cap_counts_started_trips(client, monkeypatch):
    monkeypatch.setattr(settings, "trips_per_day_total", 1)
    first = await register_user(client, email="a@example.com")
    second = await register_user(client, email="b@example.com")
    waiting = await store(client, second)
    assert (await start(client, first, await store(client, first))).status_code == 200

    for resp in (
        await client.post("/api/trips", json=TRIP_BODY, headers=second),
        await client.post(f"/api/trips/{waiting}/stream-ticket", headers=second),
        await start(client, second, waiting),
    ):
        assert resp.status_code == 429
        assert resp.json()["detail"] == "trip_quota_site"


async def test_saved_up_trips_cannot_all_start_on_one_day(client, session, monkeypatch):
    monkeypatch.setattr(settings, "trips_per_user_per_day", 1)
    headers = await register_user(client)
    old = await store(client, headers)
    await backdate(session, Trip.created_at)
    new = await store(client, headers)
    assert (await start(client, headers, new)).status_code == 200

    ticket = await client.post(f"/api/trips/{old}/stream-ticket", headers=headers)
    refused = await start(client, headers, old)
    assert ticket.status_code == refused.status_code == 429
    assert ticket.json()["detail"] == refused.json()["detail"] == "trip_quota_user"

    # It is not lost: still pending, and it starts once the day is over
    assert (await client.get(f"/api/trips/{old}", headers=headers)).json()["status"] == "pending"
    await backdate(session, Trip.started_at, new)
    assert (await start(client, headers, old)).status_code == 200


async def test_used_up_quota_does_not_stop_watching_a_trip(client, session, monkeypatch):
    monkeypatch.setattr(settings, "trips_per_user_per_day", 1)
    headers = await register_user(client)
    trip_id = await store(client, headers)
    await start(client, headers, trip_id)
    assert (await client.post(f"/api/trips/{trip_id}/stream-ticket", headers=headers)).status_code == 200
    # Two streams opened at once: the slower one finds the trip taken, which is not a quota error
    assert await claim_run(session, uuid.UUID(trip_id), await owner_id(client, headers), "ip") is False


async def test_accounts_behind_one_ip_share_a_cap(client, monkeypatch):
    monkeypatch.setattr(settings, "trips_per_ip_per_day", 1)
    first = await register_user(client, email="a@example.com")
    second = await register_user(client, email="b@example.com")
    assert (await start(client, first, await store(client, first))).status_code == 200
    resp = await client.post("/api/trips", json=TRIP_BODY, headers=second)
    assert resp.status_code == 429 and resp.json()["detail"] == "trip_quota_user"
    elsewhere = {**second, "X-Forwarded-For": "203.0.113.9"}
    await store(client, elsewhere)
