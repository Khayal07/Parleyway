"""Rate limits and cost guards backed by the database.

Serverless instances share no memory, so every counter lives in Postgres:
- auth attempts per IP (brute force),
- sign-ups per IP per day (throwaway accounts used to dodge the per-user trip limit),
- shared-link reads per IP (token enumeration),
- trips per user per day and trips per day in total (LLM spend on the public demo).
"""

from datetime import UTC, datetime, timedelta

from fastapi import Depends, HTTPException, Request
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .config import settings
from .db import get_session
from .models import RateHit, Trip

AUTH_LIMIT, AUTH_WINDOW_S = 10, 300
SHARE_LIMIT, SHARE_WINDOW_S = 30, 60
DAY_S = 86_400


def _too_many(retry_after: int, detail: str = "Həddindən çox sorğu — bir az sonra yenidən cəhd et") -> HTTPException:
    return HTTPException(status_code=429, detail=detail, headers={"Retry-After": str(retry_after)})


def client_ip(request: Request) -> str:
    # Vercel overwrites X-Forwarded-For with the real client IP and the bundled nginx sets it to
    # $remote_addr, so in both deployments the first entry cannot be spoofed by the caller.
    xff = request.headers.get("x-forwarded-for")
    if xff:
        return xff.split(",")[0].strip()[:100]
    return request.client.host if request.client else "unknown"


async def hit(session: AsyncSession, bucket: str, key: str, limit: int, window_s: int) -> None:
    """Counts one request for (bucket, key); raises 429 once `limit` is reached inside the window."""
    now = datetime.now(UTC)
    since = now - timedelta(seconds=window_s)
    count = await session.scalar(
        select(func.count())
        .select_from(RateHit)
        .where(RateHit.bucket == bucket, RateHit.key == key, RateHit.created_at > since)
    )
    if (count or 0) >= limit:
        raise _too_many(window_s)
    # Old rows are useless after a day; trimming here keeps the table small without a cron job
    await session.execute(
        delete(RateHit).where(RateHit.bucket == bucket, RateHit.created_at < now - timedelta(seconds=DAY_S))
    )
    session.add(RateHit(bucket=bucket, key=key, created_at=now))
    await session.commit()


async def limit_auth(request: Request, session: AsyncSession = Depends(get_session)) -> None:
    await hit(session, "auth", client_ip(request), AUTH_LIMIT, AUTH_WINDOW_S)


async def limit_signup(request: Request, session: AsyncSession = Depends(get_session)) -> None:
    await hit(session, "signup", client_ip(request), settings.signups_per_ip_per_day, DAY_S)


async def limit_share(request: Request, session: AsyncSession) -> None:
    await hit(session, "share", client_ip(request), SHARE_LIMIT, SHARE_WINDOW_S)


async def check_trip_quota(session: AsyncSession, user_id) -> None:
    """Per-user and site-wide daily trip caps, counted straight from the trips table."""
    since = datetime.now(UTC) - timedelta(seconds=DAY_S)
    total = await session.scalar(select(func.count()).select_from(Trip).where(Trip.created_at > since))
    if (total or 0) >= settings.trips_per_day_total:
        raise _too_many(3600, "Demo bu gün üçün limitə çatıb — sabah yenidən cəhd et")
    mine = await session.scalar(
        select(func.count()).select_from(Trip).where(Trip.user_id == user_id, Trip.created_at > since)
    )
    if (mine or 0) >= settings.trips_per_user_per_day:
        raise _too_many(3600, "Gündəlik səyahət limitinə çatdın — sabah yenidən cəhd et")
