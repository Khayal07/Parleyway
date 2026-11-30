import asyncio
import json
import logging
import secrets
import uuid
from collections import Counter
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
from ..ratelimit import check_trip_quota, limit_share
from ..schemas import ItineraryOut, ItineraryUpdate, ShareOut, StreamTicketOut, TripCreate, TripDetail, TripListItem, TripOut

logger = logging.getLogger("parleyway.trips")

router = APIRouter(prefix="/api/trips", tags=["trips"])

FINAL_STATUSES = ("done", "failed")
POLL_INTERVAL_S = 0.8
KEEPALIVE_S = 15
# A claimed run that has not finished by now was killed by the platform (time limit, crash)
STALE_AFTER = timedelta(seconds=settings.planning_timeout_s + 90)


def sse(event_type: str, data: dict) -> str:
    return f"event: {event_type}\ndata: {json.dumps(data, ensure_ascii=False, default=str)}\n\n"


@router.post("", response_model=TripOut, status_code=201)
async def create_trip(
    data: TripCreate,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(get_current_user),
):
    # LLM spend guard: per-user and site-wide daily caps
    await check_trip_quota(session, user.id)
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
    stored_days = {d["day"]: d for d in itinerary.days}

    if {d.day for d in data.days} != set(stored_days):
        raise HTTPException(status_code=422, detail="itinerary_days_mismatch")

    # Yalnız planda artıq olan item-lar qəbul edilir — kənardan item inject etmək mümkün deyil.
    # Eyni yer birdən çox gündə ola bilər, ona görə ad başına icazəli say (Counter) izlənir;
    # bu, günlər arası daşımağa da imkan verir, saxta təkrarı isə bloklayır.
    pool: dict[str, dict] = {}
    available: Counter = Counter()
    for d in itinerary.days:
        for i in d["items"]:
            key = i["name"].casefold()
            pool[key] = i
            available[key] += 1

    used: Counter = Counter()
    new_days, weather = [], []
    for d in sorted(data.days, key=lambda x: x.day):
        items = []
        for name in d.items:
            key = name.casefold()
            if key not in pool:
                raise HTTPException(status_code=422, detail="unknown_place")
            used[key] += 1
            if used[key] > available[key]:
                raise HTTPException(status_code=422, detail="duplicate_place")
            items.append(pool[key])
        new_days.append({"day": d.day, "items": items})
        weather.append(stored_days[d.day].get("weather"))
    if not used:
        raise HTTPException(status_code=422, detail="itinerary_empty")

    schedule, total_cost = planner.build_schedule(trip, new_days, weather=weather, lodging=itinerary.lodging)
    itinerary.days = schedule
    itinerary.total_cost = total_cost
    await session.commit()
    await session.refresh(itinerary)
    return itinerary


@router.post("/{trip_id}/stream-ticket", response_model=StreamTicketOut)
async def stream_ticket(
    trip_id: uuid.UUID,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(get_current_user),
):
    """EventSource cannot send headers: it opens the stream with this short-lived ticket."""
    trip = await session.get(Trip, trip_id)
    if trip is None or trip.user_id != user.id:
        raise HTTPException(status_code=404, detail="trip_not_found")
    return StreamTicketOut(ticket=create_stream_ticket(user.id, trip_id))


@router.get("/{trip_id}/stream")
async def stream_trip(
    trip_id: uuid.UUID,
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

    claimed = await _claim(session, trip_id)
    await _fail_if_stale(session, trip_id)

    async def generator():
        task = asyncio.create_task(run_trip_planning(trip_id, sessionmaker)) if claimed else None
        last_id, last_status, idle, run_ended, ticks = 0, None, 0.0, False, 0
        try:
            while True:
                ticks += 1
                if task is None and ticks % 12 == 0:
                    # Watching a run owned by another instance: notice if that instance died
                    async with sessionmaker() as s:
                        await _fail_if_stale(s, trip_id)
                async with sessionmaker() as s:
                    # Status first, messages second: everything written before a final status
                    # is then guaranteed to be in this batch
                    status = await s.scalar(select(Trip.status).where(Trip.id == trip_id))
                    rows = (
                        await s.execute(
                            select(AgentMessage)
                            .where(AgentMessage.trip_id == trip_id, AgentMessage.id > last_id)
                            .order_by(AgentMessage.id)
                        )
                    ).scalars().all()

                if status != last_status:
                    last_status = status
                    yield sse("status", {"status": status})
                for m in rows:
                    last_id = m.id
                    yield sse(
                        "agent_message",
                        {"id": m.id, "agent": m.agent, "round": m.round, "role": m.role,
                         "content": m.content, "payload": m.payload},
                    )
                if status == "done":
                    async with sessionmaker() as s:
                        it = await s.scalar(select(Itinerary).where(Itinerary.trip_id == trip_id))
                    if it is not None:
                        yield sse(
                            "itinerary",
                            {"days": it.days, "total_cost": float(it.total_cost), "lodging": it.lodging},
                        )
                    yield sse("done", {})
                    return
                if status == "failed":
                    yield sse("error", {"detail": "planning_failed"})
                    return
                if run_ended:
                    # The run is over but left no final status (it logged why): report failure
                    yield sse("error", {"detail": "planning_failed"})
                    return
                if task is not None and task.done():
                    # One more pass picks up anything the run wrote just before it ended
                    run_ended, task = True, None
                    continue
                if not rows:
                    idle += POLL_INTERVAL_S
                    if idle >= KEEPALIVE_S:
                        idle = 0.0
                        yield ": keepalive\n\n"
                await asyncio.sleep(POLL_INTERVAL_S)
        finally:
            if task is not None and not task.done():
                # Client went away mid-run: keep this invocation alive until the agents finish,
                # so the trip still completes and is there when the user comes back
                try:
                    await asyncio.wait_for(asyncio.shield(task), timeout=settings.planning_timeout_s)
                except BaseException:
                    logger.warning("Planning run did not finish after disconnect (trip=%s)", trip_id)

    return StreamingResponse(
        generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


async def _claim(session: AsyncSession, trip_id: uuid.UUID) -> bool:
    """Atomically moves a pending trip to `planning`; only one request ever wins."""
    result = await session.execute(
        update(Trip)
        .where(Trip.id == trip_id, Trip.status == "pending")
        .values(status="planning", started_at=datetime.now(UTC))
        .execution_options(synchronize_session=False)
    )
    await session.commit()
    return result.rowcount == 1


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
