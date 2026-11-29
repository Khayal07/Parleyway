import asyncio
from pathlib import Path

from sqlalchemy import inspect, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from .config import settings

# Small pool: serverless instances are many and short-lived, Postgres connections are scarce.
# pre_ping drops connections that died while the instance was frozen.
engine = create_async_engine(
    settings.async_database_url,
    echo=False,
    connect_args=settings.db_connect_args,
    pool_size=3,
    max_overflow=2,
    pool_pre_ping=True,
    pool_recycle=300,
)
SessionLocal = async_sessionmaker(engine, expire_on_commit=False)

# Arbitrary constant: one migration runner at a time across all instances
_MIGRATION_LOCK_ID = 7_302_119


class Base(DeclarativeBase):
    pass


async def get_session():
    async with SessionLocal() as session:
        yield session


def get_sessionmaker() -> async_sessionmaker:
    """Factory for code that outlives a request-scoped session (SSE polling, planning runs)."""
    return SessionLocal


def _alembic_config():
    from alembic.config import Config

    return Config(str(Path(__file__).resolve().parent.parent / "alembic.ini"))


async def run_migrations() -> None:
    """Alembic upgrade head; a DB left over from the create_all era is stamped as 0001 first.

    Several serverless instances can cold-start at once, so a Postgres advisory lock makes
    sure only one of them migrates; the others wait and then find the schema at head.
    """
    from alembic import command

    def _tables(conn):
        insp = inspect(conn)
        return insp.has_table("trips"), insp.has_table("alembic_version")

    cfg = _alembic_config()
    async with engine.connect() as conn:
        is_pg = conn.dialect.name == "postgresql"
        if is_pg:
            await conn.execute(text("SELECT pg_advisory_lock(:id)"), {"id": _MIGRATION_LOCK_ID})
        try:
            has_schema, has_version = await conn.run_sync(_tables)
            if has_schema and not has_version:
                await asyncio.to_thread(command.stamp, cfg, "0001")
            await asyncio.to_thread(command.upgrade, cfg, "head")
        finally:
            if is_pg:
                await conn.execute(text("SELECT pg_advisory_unlock(:id)"), {"id": _MIGRATION_LOCK_ID})
                await conn.commit()
