"""Rows from before the fallback reason became a short phrase hold raw provider errors."""

import pytest

from app.models import AgentMessage

from .conftest import register_user
from .test_api_trips import make_done_trip, owner_id

RAW = 'openai: HTTP 401 — {\n    "error": {\n        "message": "Incorrect API key provided: sk-abc***WXYZ. Reason: x'
OLD = {
    f"Interest Agent switched to the OpenRouter fallback model (openrouter/free). Reason: {RAW}":
        "Interest Agent switched to the OpenRouter fallback model (openrouter/free).",
    f"Budget Agent OpenRouter fallback modelinə keçdi (openrouter/free). Səbəb: {RAW}":
        "Budget Agent OpenRouter fallback modelinə keçdi (openrouter/free).",
}
UNTOUCHED = [
    ("system", "Interest Agent switched to the backup model (openrouter/free). Reason: rate limit."),
    ("system", "Preparing a 2-day plan for Rome. Reason: none."),
    ("planner", "The OpenRouter fallback (yes). Reason: a place name can say anything."),
]


@pytest.fixture
async def served(client, session):
    """The same stored messages, as each public way of reading them returns them."""
    headers = await register_user(client)
    trip = await make_done_trip(session, user_id=await owner_id(client, headers))
    for agent, content in [*(("system", text) for text in OLD), *UNTOUCHED]:
        session.add(AgentMessage(trip_id=trip.id, agent=agent, round=0, role="info", content=content))
    await session.commit()
    token = (await client.post(f"/api/trips/{trip.id}/share", headers=headers)).json()["token"]
    return {
        "detail": (await client.get(f"/api/trips/{trip.id}", headers=headers)).json()["messages"],
        "shared": (await client.get(f"/api/trips/shared/{token}")).json()["messages"],
        "stream": (await client.get(f"/api/trips/{trip.id}/stream", headers=headers)).text,
    }


async def test_old_fallback_notes_lose_the_provider_error(served):
    for view in ("detail", "shared"):
        contents = [m["content"] for m in served[view]]
        assert contents[2:] == [*OLD.values(), *(text for _, text in UNTOUCHED)]
    assert "sk-abc" not in served["stream"] and "HTTP 401" not in served["stream"]
    for text in [*OLD.values(), *(text for _, text in UNTOUCHED)]:
        assert text in served["stream"]
