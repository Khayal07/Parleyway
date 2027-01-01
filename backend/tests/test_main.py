"""App-wide guards: the signing secret, request size, cache headers and logging."""

import logging
import re
from pathlib import Path

import pytest

from app import main
from app.config import DEFAULT_JWT_SECRET, PUBLIC_JWT_SECRETS, Settings
from app.main import MAX_BODY_BYTES, check_jwt_secret

from .conftest import register_user
from .test_api_trips import make_done_trip, owner_id

ENV_EXAMPLE = Path(__file__).resolve().parents[2] / ".env.example"
REMOTE_DB = "postgresql://u:p@ep-x.neon.tech/db"


def make_settings(secret, debug=False, db="postgresql://u:p@db:5432/x"):
    return Settings(
        _env_file=None, jwt_secret=secret, debug_endpoints=debug, database_url=db, database_url_unpooled=""
    )


@pytest.mark.parametrize("secret", PUBLIC_JWT_SECRETS)
def test_public_secret_stops_the_start(secret):
    with pytest.raises(RuntimeError):
        check_jwt_secret(make_settings(secret))


def test_example_file_value_counts_as_public():
    value = re.search(r"^JWT_SECRET=(.*)$", ENV_EXAMPLE.read_text(encoding="utf-8"), re.M).group(1)
    assert value in PUBLIC_JWT_SECRETS


def test_debug_mode_allows_a_public_secret_only_next_to_a_local_database():
    check_jwt_secret(make_settings(DEFAULT_JWT_SECRET, debug=True))
    with pytest.raises(RuntimeError):
        check_jwt_secret(make_settings(DEFAULT_JWT_SECRET, debug=True, db=REMOTE_DB))


def test_short_private_secret_starts_with_a_warning(caplog):
    check_jwt_secret(make_settings("short-but-private", db=REMOTE_DB))
    assert "JWT_SECRET is shorter" in caplog.text
    assert "short-but-private" not in caplog.text
    caplog.clear()
    check_jwt_secret(make_settings("k" * 32, db=REMOTE_DB))
    assert not caplog.records


def test_request_urls_are_not_logged():
    # Geoapify takes its API key as a query parameter
    assert not logging.getLogger("httpx").isEnabledFor(logging.INFO)


async def test_oversized_body_is_refused(client):
    async def chunks():
        for _ in range(3):
            yield b"a" * (MAX_BODY_BYTES // 2)

    for content in (b"a" * (MAX_BODY_BYTES + 1), chunks()):  # with and without Content-Length
        resp = await client.post("/api/auth/login", content=content, headers={"Content-Type": "application/json"})
        assert resp.status_code == 413


async def test_answers_are_not_cached(client, session):
    headers = await register_user(client)
    trip = await make_done_trip(session, user_id=await owner_id(client, headers))
    assert (await client.get(f"/api/trips/{trip.id}", headers=headers)).headers["cache-control"] == "no-store"
    stream = await client.get(f"/api/trips/{trip.id}/stream", headers=headers)
    assert stream.headers.get_list("cache-control") == ["no-cache"]


async def test_docs_pages_may_load_their_scripts_in_debug_mode_only(client, monkeypatch):
    assert "content-security-policy" in (await client.get("/docs")).headers
    monkeypatch.setattr(main, "_DOCS_PATHS", ("/docs",))
    docs = await client.get("/docs")
    assert "content-security-policy" not in docs.headers and docs.headers["x-frame-options"] == "DENY"
    assert "content-security-policy" in (await client.get("/api/trips")).headers
