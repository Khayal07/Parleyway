"""Rate limits and cost guards backed by the database.

Serverless instances share no memory, so every counter lives in Postgres:
- auth attempts per IP (brute force),
- sign-ups per IP per day (throwaway accounts used to dodge the per-user trip limit),
- shared-link reads per IP (token enumeration),
- planning runs per user, per IP and in total per day (LLM spend on the public demo).

Counting and adding happen in one transaction under a lock, so parallel requests cannot all see
the same old count.
"""

from datetime import UTC, datetime, timedelta

from fastapi import Depends, HTTPException, Request
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from .config import settings
from .db import get_session
from .models import RateHit, Trip

AUTH_LIMIT, AUTH_WINDOW_S = 10, 300
SHARE_LIMIT, SHARE_WINDOW_S = 30, 60
DAY_S = 86_400
TRIP_BUCKET = "trip"
# First half of the advisory lock key; keeps these locks apart from the migration lock in db.py
_LOCK_SPACE = 1


# Details are short codes; the frontend shows them in the user's language
def _too_many(retry_after: int, detail: str = "rate_limited") -> HTTPException:
    return HTTPException(status_code=429, detail=detail, headers={"Retry-After": str(retry_after)})


def client_ip(request: Request) -> str:
    # Vercel overwrites X-Forwarded-For with the real client IP and the bundled nginx sets it to
    # $remote_addr, so in both deployments the first entry cannot be spoofed by the caller.
    xff = request.headers.get("x-forwarded-for")
    if xff:
        return xff.split(",")[0].strip()[:100]
    return request.client.host if request.client else "unknown"


async def lock(session: AsyncSession, name: str) -> None:
    """One holder per name until the transaction ends (Postgres only; SQLite is for tests)."""
    if session.get_bind().dialect.name == "postgresql":
        await session.execute(
            text("SELECT pg_advisory_xact_lock(:space, hashtext(:name))"), {"space": _LOCK_SPACE, "name": name}
        )


async def _hits(session: AsyncSession, bucket: str, key: str, window_s: int) -> int:
    since = datetime.now(UTC) - timedelta(seconds=window_s)
    return await session.scalar(
        select(func.count())
        .select_from(RateHit)
        .where(RateHit.bucket == bucket, RateHit.key == key, RateHit.created_at > since)
    )


async def _add_hit(session: AsyncSession, bucket: str, key: str) -> None:
    now = datetime.now(UTC)
    # Old rows are useless after a day; trimming here keeps the table small without a cron job
    await session.execute(
        delete(RateHit).where(RateHit.bucket == bucket, RateHit.created_at < now - timedelta(seconds=DAY_S))
    )
    session.add(RateHit(bucket=bucket, key=key, created_at=now))


async def hit(session: AsyncSession, bucket: str, key: str, limit: int, window_s: int) -> None:
    """Counts one request for (bucket, key); raises 429 once `limit` is reached inside the window."""
    await lock(session, f"{bucket}:{key}")
    if await _hits(session, bucket, key, window_s) >= limit:
        raise _too_many(window_s)
    await _add_hit(session, bucket, key)
    await session.commit()


async def limit_auth(request: Request, session: AsyncSession = Depends(get_session)) -> None:
    await hit(session, "auth", client_ip(request), AUTH_LIMIT, AUTH_WINDOW_S)


async def limit_signup(request: Request, session: AsyncSession) -> None:
    await hit(session, "signup", client_ip(request), settings.signups_per_ip_per_day, DAY_S)


async def limit_share(request: Request, session: AsyncSession) -> None:
    await hit(session, "share", client_ip(request), SHARE_LIMIT, SHARE_WINDOW_S)


async def _trips(session: AsyncSession, *where) -> int:
    return await session.scalar(select(func.count()).select_from(Trip).where(*where))


async def check_run_quota(session: AsyncSession, user_id, ip: str) -> None:
    """Daily caps on planning runs, the part that costs money. A trip that is only stored is free."""
    since = datetime.now(UTC) - timedelta(seconds=DAY_S)
    if await _trips(session, Trip.started_at > since) >= settings.trips_per_day_total:
        raise _too_many(3600, "trip_quota_site")
    if (
        await _trips(session, Trip.user_id == user_id, Trip.started_at > since) >= settings.trips_per_user_per_day
        or await _hits(session, TRIP_BUCKET, ip, DAY_S) >= settings.trips_per_ip_per_day
    ):
        raise _too_many(3600, "trip_quota_user")


async def check_trip_quota(session: AsyncSession, user_id, ip: str) -> None:
    """Before storing a trip: could it run today, and has the user not stored too many already?"""
    await lock(session, TRIP_BUCKET)
    await check_run_quota(session, user_id, ip)
    since = datetime.now(UTC) - timedelta(seconds=DAY_S)
    if await _trips(session, Trip.user_id == user_id, Trip.created_at > since) >= settings.trips_per_user_per_day:
        raise _too_many(3600, "trip_quota_user")


async def claim_run(session: AsyncSession, trip_id, user_id, ip: str) -> bool:
    """Atomically moves a pending trip to `planning`; only one request ever wins.

    Raises 429 when a daily cap is reached: the trip stays pending and can be started later.
    """
    await lock(session, TRIP_BUCKET)
    if await session.scalar(select(Trip.status).where(Trip.id == trip_id)) != "pending":
        return False
    await check_run_quota(session, user_id, ip)
    result = await session.execute(
        update(Trip)
        .where(Trip.id == trip_id, Trip.status == "pending")
        .values(status="planning", started_at=datetime.now(UTC))
        .execution_options(synchronize_session=False)
    )
    if result.rowcount == 1:
        await _add_hit(session, TRIP_BUCKET, ip)
    await session.commit()
    return result.rowcount == 1
