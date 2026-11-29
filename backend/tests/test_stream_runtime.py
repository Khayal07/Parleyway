"""Serverless runtime: the first stream claims a pending trip and runs it in-request;
progress is read from the database, and dead runs are detected."""

from datetime import UTC, datetime, timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.db import Base, get_session, get_sessionmaker
from app.main import app
from app.models import AgentMessage, Itinerary, Trip
from app.routers import trips as trips_module

from .conftest import register_user
from .test_api_trips import VALID_PAYLOAD


@pytest.fixture
async def engine(tmp_path):
    """File-backed SQLite with a connection per session, like Postgres in production.

    The shared in-memory connection used elsewhere lets one session's rollback erase another
    session's pending writes, which would make these concurrency tests meaningless.
    """
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'db.sqlite'}", poolclass=NullPool)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield engine
    await engine.dispose()


@pytest.fixture
async def session(engine):
    async with async_sessionmaker(engine, expire_on_commit=False)() as s:
        yield s


@pytest.fixture
async def client(engine):
    maker = async_sessionmaker(engine, expire_on_commit=False)

    async def override_session():
        async with maker() as s:
            yield s

    app.dependency_overrides[get_session] = override_session
    app.dependency_overrides[get_sessionmaker] = lambda: maker
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c
    app.dependency_overrides.clear()


def fake_planner(calls: list):
    async def run(trip_id, sessionmaker=None):
        calls.append(trip_id)
        async with sessionmaker() as s:
            s.add(AgentMessage(trip_id=trip_id, agent="interest", round=1, role="proposal", content="plan"))
            s.add(Itinerary(trip_id=trip_id, days=[{"day": 1, "items": []}], total_cost=120, lodging=None))
            trip = await s.get(Trip, trip_id)
            trip.status = "done"
            await s.commit()

    return run


async def create(client, headers):
    resp = await client.post("/api/trips", json=VALID_PAYLOAD, headers=headers)
    assert resp.status_code == 201
    assert resp.json()["status"] == "pending"
    return resp.json()["id"]


async def test_first_stream_runs_planning_and_streams_result(client, monkeypatch):
    calls: list = []
    monkeypatch.setattr(trips_module, "run_trip_planning", fake_planner(calls))
    headers = await register_user(client)
    trip_id = await create(client, headers)

    resp = await client.get(f"/api/trips/{trip_id}/stream", headers=headers)
    assert resp.status_code == 200
    assert len(calls) == 1
    assert "event: agent_message" in resp.text
    assert "event: itinerary" in resp.text
    assert resp.text.index("event: itinerary") < resp.text.index("event: done")


async def test_second_stream_does_not_start_another_run(client, session, monkeypatch):
    calls: list = []
    monkeypatch.setattr(trips_module, "run_trip_planning", fake_planner(calls))
    headers = await register_user(client)
    trip_id = await create(client, headers)

    await client.get(f"/api/trips/{trip_id}/stream", headers=headers)
    resp = await client.get(f"/api/trips/{trip_id}/stream", headers=headers)
    assert len(calls) == 1
    assert "event: done" in resp.text


async def test_run_without_final_status_reports_error(client, monkeypatch):
    async def crashed(trip_id, sessionmaker=None):
        return None  # ended without writing done/failed

    monkeypatch.setattr(trips_module, "run_trip_planning", crashed)
    headers = await register_user(client)
    trip_id = await create(client, headers)
    resp = await client.get(f"/api/trips/{trip_id}/stream", headers=headers)
    assert "event: error" in resp.text


async def test_stale_run_is_marked_failed(client, session):
    headers = await register_user(client)
    trip_id = await create(client, headers)
    tid = __import__("uuid").UUID(trip_id)
    trip = await session.get(Trip, tid)
    trip.status = "planning"
    trip.started_at = datetime.now(UTC) - timedelta(hours=1)
    await session.commit()

    resp = await client.get(f"/api/trips/{trip_id}/stream", headers=headers)
    assert "event: error" in resp.text
    session.expire_all()
    status = await session.scalar(select(Trip.status).where(Trip.id == tid))
    assert status == "failed"


async def test_api_sends_security_headers(client):
    resp = await client.get("/api/trips")
    assert resp.headers["x-content-type-options"] == "nosniff"
    assert resp.headers["x-frame-options"] == "DENY"
