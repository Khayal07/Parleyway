"""Sadə JWT auth: bcrypt hash + HS256 token.

API sorğuları yalnız `Authorization: Bearer` header-i ilə gəlir. EventSource header qoya bilmədiyi
üçün SSE axını qısaömürlü, tək trip-ə bağlı "stream ticket" ilə açılır: əsas token URL-ə (və
beləliklə server/proxy loglarına, brauzer tarixçəsinə) heç vaxt düşmür."""

import uuid
from datetime import datetime, timedelta, timezone

import bcrypt
import jwt
from fastapi import Depends, HTTPException, Query, Request
from sqlalchemy.ext.asyncio import AsyncSession

from .config import settings
from .db import get_session
from .models import User


def hash_password(password: str) -> str:
    # bcrypt yalnız ilk 72 baytı nəzərə alır — sükutla kəsilməsin deyə açıq kəsirik
    return bcrypt.hashpw(password.encode()[:72], bcrypt.gensalt()).decode()


def verify_password(password: str, password_hash: str) -> bool:
    return bcrypt.checkpw(password.encode()[:72], password_hash.encode())


# Login with an unknown email still pays for one bcrypt check, so response time does not reveal
# which emails are registered. A constant (no real password behind it) keeps cold starts fast;
# its cost has to match bcrypt.gensalt().
_DUMMY_HASH = "$2b$12$D4Hr3h39PIOJCys4YWAv..tjHrXYMzeR.TGPcKn6VbyFn85qiiA.2"


def burn_password_check(password: str) -> None:
    bcrypt.checkpw(password.encode()[:72], _DUMMY_HASH.encode())


STREAM_TICKET_TTL = timedelta(minutes=10)


def create_token(user_id: uuid.UUID) -> str:
    payload = {
        "sub": str(user_id),
        "typ": "access",
        "exp": datetime.now(timezone.utc) + timedelta(days=settings.jwt_expire_days),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def create_stream_ticket(user_id: uuid.UUID, trip_id: uuid.UUID) -> str:
    """Short-lived token that only opens the live stream of one trip."""
    payload = {
        "sub": str(user_id),
        "typ": "stream",
        "trip": str(trip_id),
        "exp": datetime.now(timezone.utc) + STREAM_TICKET_TTL,
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def _decode(raw: str) -> dict:
    try:
        payload = jwt.decode(raw, settings.jwt_secret, algorithms=["HS256"])
        uuid.UUID(payload["sub"])
    except (jwt.InvalidTokenError, KeyError, ValueError, TypeError):
        raise HTTPException(status_code=401, detail="token_invalid")
    return payload


async def _load_user(session: AsyncSession, payload: dict) -> User:
    user = await session.get(User, uuid.UUID(payload["sub"]))
    if user is None:
        raise HTTPException(status_code=401, detail="user_not_found")
    return user


def _bearer(request: Request) -> str | None:
    header = request.headers.get("Authorization", "")
    return header.removeprefix("Bearer ").strip() or None if header.startswith("Bearer ") else None


async def get_current_user(request: Request, session: AsyncSession = Depends(get_session)) -> User:
    raw = _bearer(request)
    if not raw:
        raise HTTPException(status_code=401, detail="token_required")
    payload = _decode(raw)
    # A stream ticket opens one stream, nothing else (tokens issued before "typ" count as access)
    if payload.get("typ", "access") != "access":
        raise HTTPException(status_code=401, detail="token_invalid")
    return await _load_user(session, payload)


async def get_stream_user(
    trip_id: uuid.UUID,
    request: Request,
    ticket: str | None = Query(default=None),
    session: AsyncSession = Depends(get_session),
) -> User:
    """The stream accepts the normal Bearer header (API clients) or a ticket for this trip."""
    if _bearer(request):
        return await get_current_user(request, session)
    if not ticket:
        raise HTTPException(status_code=401, detail="token_required")
    payload = _decode(ticket)
    if payload.get("typ") != "stream" or payload.get("trip") != str(trip_id):
        raise HTTPException(status_code=401, detail="token_invalid")
    return await _load_user(session, payload)
