import asyncio
import json
import logging
import re
import secrets
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ..agents import planner
from ..auth import create_stream_ticket, get_current_user, get_stream_user
from ..config import settings
from ..db import get_session, get_sessionmaker
from ..models import AgentMessage, Itinerary, Trip, User
from ..orchestrator import run_trip_planning
from ..ratelimit import check_run_quota, check_trip_quota, claim_run, client_ip, limit_share
from ..schemas import (
    ItineraryDayUpdate,
    ItineraryOut,
    ItineraryUpdate,
    ShareOut,
    StreamTicketOut,
    TripCreate,
    TripDetail,
    TripListItem,
    TripOut,
    public_content,
)

logger = logging.getLogger("parleyway.trips")

router = APIRouter(prefix="/api/trips", tags=["trips"])

FINAL_STATUSES = ("done", "failed")
POLL_INTERVAL_S = 0.8
KEEPALIVE_S = 15
# A claimed run that has not finished by now was killed by the platform (time limit, crash)
STALE_AFTER = timedelta(seconds=settings.planning_timeout_s + 90)
SHARE_TOKEN_RE = re.compile(r"[A-Za-z0-9_-]{1,32}")


def sse(event_type: str, data: dict) -> str:
    return f"event: {event_type}\ndata: {json.dumps(data, ensure_ascii=False, default=str)}\n\n"


@router.post("", response_model=TripOut, status_code=201)
async def create_trip(
    data: TripCreate,
    request: Request,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(get_current_user),
):
    await check_trip_quota(session, user.id, client_ip(request))
    trip = Trip(**data.model_dump(), user_id=user.id)
    session.add(trip)
    await session.commit()
    await session.refresh(trip)
    # Planning starts when the client opens /stream: on serverless hosting work left running
    # after a response is sent is not guaranteed to finish, a streaming request is
    return trip


@router.get("", response_model=list[TripListItem])
async def list_trips(
    session: AsyncSession = Depends(get_session),
    user: User = Depends(get_current_user),
):
    result = await session.execute(
        select(Trip, Itinerary.total_cost, Itinerary.days)
        .outerjoin(Itinerary, Itinerary.trip_id == Trip.id)
        .where(Trip.user_id == user.id)
        .order_by(Trip.created_at.desc())
    )
    items = []
    for trip, total_cost, days in result.all():
        item = TripListItem.model_validate(trip)
        if total_cost is not None:
            item.total_cost = float(total_cost)
            item.stops = sum(len(d.get("items", [])) for d in days or [])
        items.append(item)
    return items


# QEYD: /{trip_id}-dən ƏVVƏL elan olunmalıdır ("shared" UUID kimi parse olunmasın)
@router.get("/shared/{token}", response_model=TripDetail)
async def get_shared_trip(
    token: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
):
    """Oxu-yalnız public görünüş — auth tələb etmir, yalnız token bilənlər açır."""
    await limit_share(request, session)  # public endpoint — token enumerasiyasına qarşı IP limiti
    if not SHARE_TOKEN_RE.fullmatch(token):
        raise HTTPException(status_code=404, detail="share_link_invalid")
    result = await session.execute(
        select(Trip)
        .options(selectinload(Trip.messages), selectinload(Trip.itinerary))
        .where(Trip.share_token == token)
    )
    trip = result.scalar_one_or_none()
    if trip is None:
        raise HTTPException(status_code=404, detail="share_link_invalid")
    return trip


@router.post("/{trip_id}/share", response_model=ShareOut)
async def share_trip(
    trip_id: uuid.UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(get_current_user),
):
    """Sahib üçün paylaşma tokeni yaradır (idempotent — mövcuddursa eynisini qaytarır)."""
    result = await session.execute(select(Trip).where(Trip.id == trip_id))
    trip = result.scalar_one_or_none()
    if trip is None or trip.user_id != user.id:
        raise HTTPException(status_code=404, detail="trip_not_found")
    if not trip.share_token:
        # Toqquşma astronomik dərəcədə az ehtimallıdır, amma yenə də təkrar cəhd edilir
        for _ in range(3):
            trip.share_token = secrets.token_urlsafe(12)
            try:
                await session.commit()
                break
            except IntegrityError:
                await session.rollback()
                await session.refresh(trip)
        else:
            raise HTTPException(status_code=500, detail="share_failed")
    return ShareOut(token=trip.share_token)


@router.delete("/{trip_id}/share", status_code=204)
async def unshare_trip(
    trip_id: uuid.UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(get_current_user),
):
    """Turns the public link off: the old link stops working, sharing again makes a new one."""
    trip = await session.get(Trip, trip_id)
    if trip is None or trip.user_id != user.id:
        raise HTTPException(status_code=404, detail="trip_not_found")
    if trip.share_token is not None:
        trip.share_token = None
        await session.commit()


@router.get("/{trip_id}", response_model=TripDetail)
async def get_trip(
    trip_id: uuid.UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(get_current_user),
):
    result = await session.execute(
        select(Trip)
        .options(selectinload(Trip.messages), selectinload(Trip.itinerary))
        .where(Trip.id == trip_id)
    )
    trip = result.scalar_one_or_none()
    # özgə trip-də 404 — mövcudluq məlumatı sızmasın
    if trip is None or trip.user_id != user.id:
        raise HTTPException(status_code=404, detail="trip_not_found")
    detail = TripDetail.model_validate(trip)
    detail.shared = trip.share_token is not None
    return detail


def _apply_edit(stored: list[dict], edit: list[ItineraryDayUpdate]) -> list[dict]:
    """The stored stops in the order the user asked for; nothing can be added from outside."""
    if sorted(d.day for d in edit) != sorted(d["day"] for d in stored):
        raise HTTPException(status_code=422, detail="itinerary_days_mismatch")

    # The same place may be planned on several days with different prices or durations
    pool: dict[str, list[tuple[int, dict]]] = {}
    for d in stored:
        for item in d["items"]:
            pool.setdefault(item["name"].casefold(), []).append((d["day"], item))

    slots = [(d.day, name.casefold()) for d in sorted(edit, key=lambda d: d.day) for name in d.items]
    if not slots:
        raise HTTPException(status_code=422, detail="itinerary_empty")
    if any(key not in pool for _, key in slots):
        raise HTTPException(status_code=422, detail="unknown_place")

    # A stop that stays on its day keeps its own entry; only then are moved stops matched up
    picked: list[dict | None] = [_take(pool[key], day) for day, key in slots]
    for idx, (_, key) in enumerate(slots):
        if picked[idx] is None:
            picked[idx] = _take(pool[key])
    if None in picked:
        raise HTTPException(status_code=422, detail="duplicate_place")

    days = {d.day: [] for d in sorted(edit, key=lambda d: d.day)}
    for (day, _), item in zip(slots, picked):
        days[day].append(item)
    return [{"day": day, "items": items} for day, items in days.items()]


def _take(entries: list[tuple[int, dict]], day: int | None = None) -> dict | None:
    """Removes and returns the first entry (of that day), or None when there is none left."""
    for idx, (entry_day, item) in enumerate(entries):
        if day is None or entry_day == day:
            return entries.pop(idx)[1]
    return None


@router.patch("/{trip_id}/itinerary", response_model=ItineraryOut)
async def update_itinerary(
    trip_id: uuid.UUID,
    data: ItineraryUpdate,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(get_current_user),
):
    """Drag&drop redaktəsi: yalnız mövcud item-ların yenidən düzülməsi/silinməsi.

    Cədvəl deterministik yenidən qurulur (planner) — LLM çağırışı yoxdur.
    """
    result = await session.execute(
        select(Trip).options(selectinload(Trip.itinerary)).where(Trip.id == trip_id)
    )
    trip = result.scalar_one_or_none()
    if trip is None or trip.user_id != user.id or trip.itinerary is None:
        raise HTTPException(status_code=404, detail="trip_not_found")
    if trip.status != "done":
        raise HTTPException(status_code=409, detail="plan_not_ready")

    itinerary = trip.itinerary
    new_days = _apply_edit(itinerary.days, data.days)
    stored = sorted(itinerary.days, key=lambda d: d["day"])
    schedule, total_cost = planner.build_schedule(
        trip, new_days, weather=[d.get("weather") for d in stored], lodging=itinerary.lodging,
        sunsets=[d.get("sunset") for d in stored],
    )
    itinerary.days = schedule
    itinerary.total_cost = total_cost
    await session.commit()
    await session.refresh(itinerary)
    return itinerary


@router.post("/{trip_id}/stream-ticket", response_model=StreamTicketOut)
async def stream_ticket(
    trip_id: uuid.UUID,
    request: Request,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(get_current_user),
):
    """EventSource cannot send headers: it opens the stream with this short-lived ticket."""
    trip = await session.get(Trip, trip_id)
    if trip is None or trip.user_id != user.id:
        raise HTTPException(status_code=404, detail="trip_not_found")
    if trip.status == "pending":
        # EventSource cannot read an error body, so a used-up quota is reported here already
        await check_run_quota(session, user.id, client_ip(request))
    return StreamTicketOut(ticket=create_stream_ticket(user.id, trip_id))


@router.get("/{trip_id}/stream")
async def stream_trip(
    trip_id: uuid.UUID,
    request: Request,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(get_stream_user),
    sessionmaker=Depends(get_sessionmaker),
):
    """Live negotiation feed (SSE).

    The first stream request for a pending trip claims it and runs the agents inside this
    request. Every stream (including reconnects on another instance) reads progress from the
    database, so nothing depends on in-process memory.
    """
    trip = await session.get(Trip, trip_id)
    if trip is None or trip.user_id != user.id:
        raise HTTPException(status_code=404, detail="trip_not_found")

    run = None
    if trip.status == "pending" and await claim_run(session, trip_id, user.id, client_ip(request)):
        run = asyncio.create_task(run_trip_planning(trip_id, sessionmaker))
    await _fail_if_stale(session, trip_id)
    return PlanningStream(_progress(trip_id, sessionmaker, run), run)


class PlanningStream(StreamingResponse):
    """SSE response that is not over before the run it started is over.

    When the client leaves, the event generator is cancelled, but a serverless host may freeze
    the instance as soon as the response ends. Waiting here keeps the request open, so the trip
    still completes and is there when the user comes back. The run has its own time limit.
    """

    def __init__(self, events, run: asyncio.Task | None):
        super().__init__(
            events,
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )
        self.run = run

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            if self.run is not None:
                await asyncio.wait({self.run})


async def _progress(trip_id: uuid.UUID, sessionmaker, run: asyncio.Task | None):
    """SSE events of one trip, read from the database until it has a final status."""
    last_id, last_status, idle, ticks = 0, None, 0.0, 0
    while True:
        # Checked before reading: whatever the run wrote before it ended is then in this batch
        run_ended = run is not None and run.done()
        ticks += 1
        async with sessionmaker() as s:
            if run is None and ticks % 12 == 0:
                # Watching a run owned by another instance: notice if that instance died
                await _fail_if_stale(s, trip_id)
            # Status first, messages second: everything written before a final status
            # is then guaranteed to be in this batch
            status = await s.scalar(select(Trip.status).where(Trip.id == trip_id))
            rows = await _messages_after(s, trip_id, last_id)

        if status != last_status:
            last_status = status
            yield sse("status", {"status": status})
        for m in rows:
            last_id = m.id
            yield _message_event(m)
        if status in FINAL_STATUSES or run_ended:
            break
        if not rows:
            idle += POLL_INTERVAL_S
            if idle >= KEEPALIVE_S:
                idle = 0.0
                yield ": keepalive\n\n"
        await asyncio.sleep(POLL_INTERVAL_S)

    if status != "done":
        # Failed, or the run ended without a final status (it logged why)
        yield sse("error", {"detail": "planning_failed"})
        return
    async with sessionmaker() as s:
        it = await s.scalar(select(Itinerary).where(Itinerary.trip_id == trip_id))
    if it is not None:
        yield sse("itinerary", {"days": it.days, "total_cost": float(it.total_cost), "lodging": it.lodging})
    yield sse("done", {})


async def _messages_after(session: AsyncSession, trip_id: uuid.UUID, last_id: int):
    result = await session.execute(
        select(AgentMessage)
        .where(AgentMessage.trip_id == trip_id, AgentMessage.id > last_id)
        .order_by(AgentMessage.id)
    )
    return result.scalars().all()


def _message_event(m: AgentMessage) -> str:
    return sse("agent_message", {
        "id": m.id, "agent": m.agent, "round": m.round, "role": m.role,
        "content": public_content(m.agent, m.content), "payload": m.payload,
    })


async def _fail_if_stale(session: AsyncSession, trip_id: uuid.UUID) -> None:
    """Marks a run as failed when the instance running it died before writing a final status."""
    cutoff = datetime.now(UTC) - STALE_AFTER
    result = await session.execute(
        update(Trip)
        .where(
            Trip.id == trip_id,
            Trip.status.not_in(("pending", *FINAL_STATUSES)),
            Trip.started_at.is_not(None),
            Trip.started_at < cutoff,
        )
        .values(status="failed")
        .execution_options(synchronize_session=False)
    )
    await session.commit()
    if result.rowcount:
        logger.warning("Stale planning run marked failed (trip=%s)", trip_id)
