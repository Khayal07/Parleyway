"""What SQLite cannot show: locks between connections and text Postgres refuses to store.

Runs only when TEST_POSTGRES_URL is set (CI sets it). Everything happens in a schema of its own
that is removed again, so other data in that database is not touched.
"""

import asyncio
import os
import uuid

import pytest
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.config import settings
from app.db import Base, get_session
from app.main import app
from app.models import RateHit, Trip, User
from app.ratelimit import check_trip_quota, claim_run, hit
from app.schemas import TripCreate

from .test_api_trips import VALID_PAYLOAD

URL = os.environ.get("TEST_POSTGRES_URL")
pytestmark = pytest.mark.skipif(not URL, reason="TEST_POSTGRES_URL is not set")
PARALLEL = 20


@pytest.fixture
async def maker():
    schema = f"test_{uuid.uuid4().hex}"
    engine = create_async_engine(
        URL, pool_size=PARALLEL, connect_args={"server_settings": {"search_path": schema}}
    )
    async with engine.begin() as conn:
        await conn.execute(text(f"CREATE SCHEMA {schema}"))
        await conn.run_sync(Base.metadata.create_all)
    # Open every connection now: connecting one by one would line the requests up
    conns = [await engine.connect() for _ in range(PARALLEL)]
    for conn in conns:
        await conn.close()
    yield async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as conn:
        await conn.execute(text(f"DROP SCHEMA {schema} CASCADE"))
    await engine.dispose()


async def allowed(maker, action) -> int:
    """How many of PARALLEL simultaneous calls, each on its own connection, got through."""
    async def attempt(n):
        async with maker() as s:
            try:
                return await action(s, n) is not False
            except HTTPException as e:
                assert e.status_code == 429
                return False

    return sum(await asyncio.gather(*(attempt(n) for n in range(PARALLEL))))


async def add_user(maker) -> uuid.UUID:
    async with maker() as s:
        user = User(email="u@example.com", password_hash="x")
        s.add(user)
        await s.commit()
        return user.id


def new_trip(user_id) -> Trip:
    return Trip(**TripCreate(**VALID_PAYLOAD).model_dump(), user_id=user_id)


async def test_parallel_requests_cannot_pass_a_limit_together(maker):
    assert await allowed(maker, lambda s, n: hit(s, "t", "k", limit=3, window_s=60)) == 3
    async with maker() as s:
        assert await s.scalar(select(func.count()).select_from(RateHit)) == 3


async def test_parallel_requests_cannot_store_too_many_trips(maker):
    user_id = await add_user(maker)

    async def store(s, n):
        await check_trip_quota(s, user_id, "ip")
        s.add(new_trip(user_id))
        await s.commit()

    assert await allowed(maker, store) == settings.trips_per_user_per_day


async def test_parallel_streams_cannot_start_too_many_runs(maker):
    user_id = await add_user(maker)
    async with maker() as s:
        trips = [new_trip(user_id) for _ in range(PARALLEL)]
        s.add_all(trips)
        await s.commit()
    started = await allowed(maker, lambda s, n: claim_run(s, trips[n].id, user_id, "ip"))
    assert started == settings.trips_per_user_per_day


async def test_only_one_stream_claims_a_trip(maker):
    user_id = await add_user(maker)
    async with maker() as s:
        trip = new_trip(user_id)
        s.add(trip)
        await s.commit()
    assert await allowed(maker, lambda s, n: claim_run(s, trip.id, user_id, "ip")) == 1


async def test_share_token_postgres_cannot_store_is_just_unknown(maker):
    async def override_session():
        async with maker() as s:
            yield s

    app.dependency_overrides[get_session] = override_session
    try:
        transport = ASGITransport(app=app, raise_app_exceptions=False)
        async with AsyncClient(transport=transport, base_url="http://test") as c:
            resp = await c.get("/api/trips/shared/%00")
    finally:
        app.dependency_overrides.clear()
    assert resp.status_code == 404
