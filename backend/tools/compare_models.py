"""Runs the same five trips through the real planning pipeline with different models.

    cd backend
    python tools/compare_models.py openai:gpt-4o-mini openai:gpt-6-luna
    python tools/compare_models.py openrouter:openrouter/free

Needs requirements-dev.txt and the API keys (taken from the environment, otherwise from ../.env).
Every model gets its own temporary SQLite file, so no real database is touched. The OpenRouter
fallback is off here: a model that fails has to show up as failed. Spending stops at --max-usd.
"""

import argparse
import asyncio
import json
import os
import sys
import tempfile
import time
import uuid
from datetime import date, timedelta
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))

KEYS = ("OPENAI_API_KEY", "OPENROUTER_API_KEY", "GEOAPIFY_API_KEY")

# $ per 1M tokens (input, cached input, output), developers.openai.com, 2027-01-02
PRICES = {"gpt-4o-mini": (0.15, 0.075, 0.60), "gpt-6-luna": (0.10, 0.01, 0.50), "openrouter/free": (0, 0, 0)}

START = date.today() + timedelta(days=4)  # close enough for a weather forecast


def trip(city, days, budget, currency, travelers, interests, **extra):
    return {
        "city": city, "start_date": START, "end_date": START + timedelta(days=days - 1), "budget": budget,
        "currency": currency, "travelers": travelers, "interests": interests, **extra,
    }


TRIPS = [
    trip("Rome", 3, 900, "EUR", 2, ["history", "food", "art"], must_visit=["Colosseo"]),
    trip("Istanbul", 5, 1400, "USD", 2, ["history", "food", "shopping"], arrival_time="11:20", departure_time="21:45"),
    trip("Lisbon", 2, 260, "EUR", 1, ["food", "nature"], pace="relaxed", arrival_time="09:10", departure_time="19:30"),
    trip("Bakı", 2, 400, "AZN", 2, ["history", "food"], language="az"),
    trip("Tokyo", 4, 700, "USD", 2, ["art", "nightlife", "food"], pace="intense", avoid=["Tokyo Skytree"]),
]


def load_keys() -> None:
    env_file = BACKEND.parent / ".env"
    if not env_file.exists():
        return
    for line in env_file.read_text(encoding="utf-8").splitlines():
        key, sep, value = line.partition("=")
        if sep and key.strip() in KEYS:
            os.environ.setdefault(key.strip(), value.strip().strip("'\""))


class Meter:
    """Wraps the HTTP call to the model and adds up tokens, money, time and broken JSON."""

    def __init__(self, model: str):
        self.price = PRICES.get(model)
        self.calls = self.json_calls = self.json_ok = self.tokens_in = self.tokens_out = 0
        self.usd = self.llm_seconds = 0.0
        self.served: set[str] = set()

    def add(self, body: dict, usage: dict, seconds: float) -> None:
        self.calls += 1
        self.llm_seconds += seconds
        self.served.add(body.get("model") or "?")
        tokens_in, tokens_out = usage.get("prompt_tokens", 0), usage.get("completion_tokens", 0)
        cached = (usage.get("prompt_tokens_details") or {}).get("cached_tokens") or 0
        self.tokens_in += tokens_in
        self.tokens_out += tokens_out
        if self.price:
            p_in, p_cached, p_out = self.price
            self.usd += ((tokens_in - cached) * p_in + cached * p_cached + tokens_out * p_out) / 1e6


def real_places(days: list[dict]) -> tuple[int, int]:
    """(stops located by Geoapify or OpenStreetMap, all stops). The model's own guess does not count."""
    stops = [i for d in days for i in d["items"]]
    found = [
        i for i in stops
        if i.get("lat") is not None and (i["lat"], i["lon"]) != (i.get("llm_lat"), i.get("llm_lon"))
    ]
    return len(found), len(stops)


async def run_model(spec: str, max_usd: float) -> list[dict]:
    """One process per model (see main), so settings and caches never mix."""
    provider, _, model = spec.partition(":")
    db_file = Path(tempfile.mkdtemp(prefix="parleyway-compare-")) / "trips.db"
    os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{db_file.as_posix()}"
    os.environ["DATABASE_URL_UNPOOLED"] = ""
    os.environ["PRIMARY_PROVIDER"] = provider
    os.environ["OPENAI_MODEL" if provider == "openai" else "OPENROUTER_MODEL"] = model
    # No silent help from the other provider
    os.environ["OPENROUTER_API_KEY" if provider == "openai" else "OPENAI_API_KEY"] = ""

    import httpx
    from sqlalchemy import select

    from app.agents import base
    from app.db import Base, SessionLocal, engine
    from app.models import AgentMessage, Itinerary, Trip
    from app.orchestrator import run_trip_planning

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    meter = Meter(model)
    real_post, real_call = httpx.AsyncClient.post, base.call_llm

    async def metered_post(self, url, **kwargs):
        started = time.monotonic()
        resp = await real_post(self, url, **kwargs)
        if resp.status_code == 200:
            body = resp.json()
            meter.add(body, body.get("usage") or {}, time.monotonic() - started)
        return resp

    async def metered_call(messages, **kwargs):
        result = await real_call(messages, **kwargs)
        if kwargs.get("json_mode"):
            meter.json_calls += 1
            try:
                base._extract_json(result.content)
                meter.json_ok += 1
            except Exception:
                pass
        return result

    httpx.AsyncClient.post, base.call_llm = metered_post, metered_call

    rows = []
    for data in TRIPS:
        if meter.usd >= max_usd:
            print(f"{spec}: stopped, ${meter.usd:.4f} spent", file=sys.stderr)
            break
        before = (meter.usd, meter.llm_seconds, meter.calls, meter.json_ok, meter.json_calls)
        async with SessionLocal() as s:
            row = Trip(id=uuid.uuid4(), **data)
            s.add(row)
            await s.commit()
            trip_id = row.id
        started = time.monotonic()
        await run_trip_planning(trip_id, SessionLocal)
        seconds = time.monotonic() - started
        async with SessionLocal() as s:
            row = await s.get(Trip, trip_id)
            plan = await s.scalar(select(Itinerary).where(Itinerary.trip_id == trip_id))
            messages = (
                await s.scalars(select(AgentMessage).where(AgentMessage.trip_id == trip_id).order_by(AgentMessage.id))
            ).all()
        found, stops = real_places(plan.days) if plan else (0, 0)
        total = float(plan.total_cost) if plan else None
        rows.append({
            "model": spec, "city": data["city"], "status": row.status,
            "json_ok": meter.json_ok - before[3], "json_calls": meter.json_calls - before[4],
            "total": total, "budget": data["budget"], "currency": data["currency"],
            "budget_kept": total is not None and total <= data["budget"],
            "real_places": found, "stops": stops, "seconds": round(seconds, 1),
            "llm_seconds": round(meter.llm_seconds - before[1], 1), "calls": meter.calls - before[2],
            "usd": round(meter.usd - before[0], 6), "price_known": meter.price is not None,
            "served_by": sorted(meter.served),
            "trip": {**data, "start_date": str(data["start_date"]), "end_date": str(data["end_date"])},
            "itinerary": {"days": plan.days, "total_cost": total, "lodging": plan.lodging} if plan else None,
            "messages": [
                {"id": m.id, "agent": m.agent, "round": m.round, "role": m.role, "content": m.content} for m in messages
            ],
        })
        print(f"{spec} {data['city']}: {row.status} in {seconds:.0f} s", file=sys.stderr)
    await engine.dispose()
    return rows


def report(rows: list[dict]) -> str:
    lines = [
        "| Model | Trip | Status | JSON valid first time | Cost / budget | Kept | Real places | Time (model only) | Spend |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    for r in rows:
        total = "-" if r["total"] is None else f"{r['total']:.0f}"
        spend = f"${r['usd']:.5f}" if r["price_known"] else "unknown"
        lines.append(
            f"| {r['model']} | {r['city']} | {r['status']} | {r['json_ok']}/{r['json_calls']} "
            f"| {total} / {r['budget']} {r['currency']} | {'yes' if r['budget_kept'] else 'no'} "
            f"| {r['real_places']}/{r['stops']} | {r['seconds']} s ({r['llm_seconds']} s) | {spend} |"
        )
    return "\n".join(lines)


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("models", nargs="+", help="provider:model, e.g. openai:gpt-6-luna")
    parser.add_argument("--max-usd", type=float, default=0.25, help="stop a model after this much (default 0.25)")
    parser.add_argument("--out", type=Path, help="also write the full plans and messages as JSON")
    parser.add_argument("--only", help="internal: run one model and print JSON", action="store_true")
    args = parser.parse_args()
    load_keys()

    if args.only:
        print(json.dumps(await run_model(args.models[0], args.max_usd), ensure_ascii=False))
        return

    rows: list[dict] = []
    for spec in args.models:
        child = await asyncio.create_subprocess_exec(
            sys.executable, __file__, spec, "--only", "--max-usd", str(args.max_usd),
            stdout=asyncio.subprocess.PIPE, env={**os.environ, "PYTHONIOENCODING": "utf-8"},
        )
        out, _ = await child.communicate()
        if child.returncode != 0:
            sys.exit(f"{spec}: the run failed, see the error above")
        rows += json.loads(out)
    if args.out:
        args.out.write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
    print(report(rows))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    asyncio.run(main())
