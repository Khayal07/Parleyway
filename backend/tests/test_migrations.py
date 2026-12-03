"""Alembic konfiqurasiyasının bütövlüyü və 0007 migration-ı (SQLite üzərində)."""

import importlib.util
from pathlib import Path

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory

from app.db import _alembic_config

VERSIONS = Path(__file__).resolve().parents[1] / "alembic" / "versions"


def test_migration_chain_resolves_to_head():
    script = ScriptDirectory.from_config(_alembic_config())
    head = script.get_current_head()
    assert head == "0007"
    # zəncir qırıq deyil — base-dən head-ə yol var
    revisions = list(script.walk_revisions())
    assert revisions[-1].down_revision is None


def _load(name: str):
    spec = importlib.util.spec_from_file_location(name, VERSIONS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _columns(conn) -> set[str]:
    return {c["name"] for c in sa.inspect(conn).get_columns("trips")}


def test_0007_adds_nullable_time_columns_and_keeps_old_rows():
    mig = _load("0007_trip_arrival_departure")
    assert mig.down_revision == "0006"
    engine = sa.create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(sa.text("CREATE TABLE trips (id INTEGER PRIMARY KEY, city VARCHAR(100))"))
        conn.execute(sa.text("INSERT INTO trips (id, city) VALUES (1, 'Rome')"))
        with Operations.context(MigrationContext.configure(conn)):
            mig.upgrade()
        assert {"arrival_time", "departure_time"} <= _columns(conn)
        # An existing trip keeps working: its times are simply empty
        row = conn.execute(sa.text("SELECT city, arrival_time, departure_time FROM trips")).one()
        assert tuple(row) == ("Rome", None, None)

        with Operations.context(MigrationContext.configure(conn)):
            mig.downgrade()
        assert not {"arrival_time", "departure_time"} & _columns(conn)
        assert conn.execute(sa.text("SELECT city FROM trips")).scalar() == "Rome"
