import uuid
from datetime import date, datetime

from sqlalchemy import JSON, Date, DateTime, ForeignKey, Index, Integer, Numeric, String, Text, Uuid, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base

# Postgres-də JSONB, testlərdə (SQLite) adi JSON — DDL Postgres üçün dəyişmir
JSONColumn = JSON().with_variant(JSONB(), "postgresql")


class User(Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(100))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    trips: Mapped[list["Trip"]] = relationship(back_populates="user")


class Trip(Base):
    __tablename__ = "trips"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"), index=True, nullable=True)
    city: Mapped[str] = mapped_column(String(100))
    start_date: Mapped[date] = mapped_column(Date)
    end_date: Mapped[date] = mapped_column(Date)
    budget: Mapped[float] = mapped_column(Numeric(10, 2))
    currency: Mapped[str] = mapped_column(String(3), default="USD")
    travelers: Mapped[int] = mapped_column(Integer, default=1)
    interests: Mapped[list] = mapped_column(JSONColumn, default=list)
    must_visit: Mapped[list] = mapped_column(JSONColumn, default=list)
    avoid: Mapped[list] = mapped_column(JSONColumn, default=list)
    pace: Mapped[str] = mapped_column(String(10), default="normal")
    # Optional local flight times "HH:MM"; None = not given (planner assumes a default)
    arrival_time: Mapped[str | None] = mapped_column(String(5), nullable=True)
    departure_time: Mapped[str | None] = mapped_column(String(5), nullable=True)
    share_token: Mapped[str | None] = mapped_column(String(32), unique=True, index=True, nullable=True)
    language: Mapped[str] = mapped_column(String(2), default="en")
    status: Mapped[str] = mapped_column(String(20), default="pending")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), index=True)
    # Set when a stream request claims the trip and starts the agents (stale-run detection)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    user: Mapped["User | None"] = relationship(back_populates="trips")
    messages: Mapped[list["AgentMessage"]] = relationship(back_populates="trip", order_by="AgentMessage.id")
    itinerary: Mapped["Itinerary | None"] = relationship(back_populates="trip")


class AgentMessage(Base):
    __tablename__ = "agent_messages"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    trip_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("trips.id", ondelete="CASCADE"), index=True)
    agent: Mapped[str] = mapped_column(String(20))  # interest|budget|logistics|planner|system
    round: Mapped[int] = mapped_column(Integer, default=0)
    role: Mapped[str] = mapped_column(String(20))  # proposal|objection|revision|approval|final|info
    content: Mapped[str] = mapped_column(Text)
    payload: Mapped[dict | None] = mapped_column(JSONColumn, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    trip: Mapped[Trip] = relationship(back_populates="messages")


class CacheEntry(Base):
    __tablename__ = "kv_cache"

    key: Mapped[str] = mapped_column(String(255), primary_key=True)
    value: Mapped[dict | list | None] = mapped_column(JSONColumn, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Itinerary(Base):
    __tablename__ = "itineraries"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    trip_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("trips.id", ondelete="CASCADE"), unique=True)
    days: Mapped[list] = mapped_column(JSONColumn, default=list)
    total_cost: Mapped[float] = mapped_column(Numeric(10, 2), default=0)
    lodging: Mapped[dict | None] = mapped_column(JSONColumn, nullable=True)

    trip: Mapped[Trip] = relationship(back_populates="itinerary")


class RateHit(Base):
    """One counted request. Shared by every server instance, unlike an in-memory limiter."""

    __tablename__ = "rate_hits"
    __table_args__ = (Index("ix_rate_hits_lookup", "bucket", "key", "created_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    bucket: Mapped[str] = mapped_column(String(20))
    key: Mapped[str] = mapped_column(String(100))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
