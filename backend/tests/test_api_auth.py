"""Auth API: register/login axını."""

import asyncio
import threading

from app import auth
from app.routers import auth as auth_router

from .conftest import register_user


async def test_register_returns_token(client):
    resp = await client.post("/api/auth/register", json={"email": "new@example.com", "password": "password123"})
    assert resp.status_code == 201
    data = resp.json()
    assert data["email"] == "new@example.com"
    assert data["token"]


async def test_register_duplicate_email_409(client):
    await register_user(client, email="dup@example.com")
    resp = await client.post("/api/auth/register", json={"email": "dup@example.com", "password": "password123"})
    assert resp.status_code == 409


async def test_register_short_password_422(client):
    resp = await client.post("/api/auth/register", json={"email": "x@example.com", "password": "short"})
    assert resp.status_code == 422


async def test_login_success(client):
    await register_user(client, email="log@example.com", password="password123")
    resp = await client.post("/api/auth/login", json={"email": "log@example.com", "password": "password123"})
    assert resp.status_code == 200
    assert resp.json()["token"]


async def test_login_email_case_insensitive(client):
    await register_user(client, email="case@example.com", password="password123")
    resp = await client.post("/api/auth/login", json={"email": "CASE@example.com", "password": "password123"})
    assert resp.status_code == 200


async def test_login_wrong_password_401(client):
    await register_user(client, email="wp@example.com", password="password123")
    resp = await client.post("/api/auth/login", json={"email": "wp@example.com", "password": "wrongpass1"})
    assert resp.status_code == 401


async def test_login_unknown_email_401(client):
    resp = await client.post("/api/auth/login", json={"email": "ghost@example.com", "password": "password123"})
    assert resp.status_code == 401


async def test_registered_token_opens_the_api(client):
    headers = await register_user(client, email="me@example.com")
    assert (await client.get("/api/trips", headers=headers)).status_code == 200


async def test_invalid_token_401(client):
    resp = await client.get("/api/trips", headers={"Authorization": "Bearer not-a-token"})
    assert resp.status_code == 401


async def test_password_beyond_the_bcrypt_limit_is_refused(client):
    async def register(email, password):
        return await client.post("/api/auth/register", json={"email": email, "password": password})

    assert (await register("fits@example.com", "ə" * 36)).status_code == 201  # exactly 72 bytes
    too_long = await register("long@example.com", "ə" * 37)
    assert too_long.status_code == 422
    assert too_long.json()["detail"] == "invalid_password"


async def test_same_email_signed_up_at_the_same_moment_409(client, monkeypatch):
    body = {"email": "twin@example.com", "password": "password123"}
    real, other = asyncio.to_thread, []

    async def while_hashing(fn, *args):
        monkeypatch.setattr(asyncio, "to_thread", real)
        other.append(await client.post("/api/auth/register", json=body))
        return await real(fn, *args)

    monkeypatch.setattr(asyncio, "to_thread", while_hashing)
    resp = await client.post("/api/auth/register", json=body)
    assert other[0].status_code == 201
    assert resp.status_code == 409
    assert resp.json()["detail"] == "email_taken"


async def test_bcrypt_runs_outside_the_event_loop(client, monkeypatch):
    threads = {}
    for name in ("hash_password", "verify_password", "burn_password_check"):
        def spy(*args, _name=name, _real=getattr(auth_router, name)):
            threads[_name] = threading.get_ident()
            return _real(*args)

        monkeypatch.setattr(auth_router, name, spy)
    await register_user(client, email="thread@example.com")
    for email in ("thread@example.com", "nobody@example.com"):
        await client.post("/api/auth/login", json={"email": email, "password": "password123"})
    assert len(threads) == 3
    assert threading.get_ident() not in threads.values()


def test_unknown_email_costs_as_much_as_a_wrong_password():
    def cost(password_hash):
        return password_hash.split("$")[2]

    assert cost(auth._DUMMY_HASH) == cost(auth.hash_password("password123"))
