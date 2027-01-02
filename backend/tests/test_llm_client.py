"""What is sent to each LLM provider, and when the fallback takes over. No real calls."""

import httpx
import pytest

from app.config import settings
from app.llm import client
from app.llm.client import LLMError, call_llm

MESSAGES = [{"role": "user", "content": "Reply with JSON"}]


def ok(content='{"ok": true}', finish="stop"):
    return httpx.Response(200, json={"choices": [{"message": {"content": content}, "finish_reason": finish}]})


@pytest.fixture
def provider(monkeypatch):
    """Records every request; `answers` maps a host to the response it gives."""
    sent: list[tuple[str, dict]] = []
    answers = {"api.openai.com": ok(), "openrouter.ai": ok('{"from": "fallback"}')}

    async def post(self, url, *, headers, json):
        host = httpx.URL(url).host
        sent.append((host, json))
        answer = answers[host].pop(0) if isinstance(answers[host], list) else answers[host]
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    monkeypatch.setattr(settings, "openai_api_key", "test-openai")
    monkeypatch.setattr(settings, "openrouter_api_key", "test-openrouter")
    monkeypatch.setattr(settings, "primary_provider", "openai")
    monkeypatch.setattr(settings, "openai_model", "gpt-6-luna")
    monkeypatch.setattr(settings, "openai_reasoning_effort", "none")
    monkeypatch.setattr(client, "_primary_paused_until", 0.0)
    monkeypatch.setattr(client, "BUSY_WAIT_S", 0)
    return sent, answers


def test_default_model_is_not_the_one_openai_shuts_down():
    assert type(settings).model_fields["openai_model"].default == "gpt-6-luna"


async def test_gpt6_request_uses_only_parameters_the_model_accepts(provider):
    sent, _ = provider
    result = await call_llm(MESSAGES, max_tokens=800, temperature=0.7, json_mode=True)
    _, body = sent[0]
    assert result.provider == "openai" and result.model == "gpt-6-luna"
    assert body["max_completion_tokens"] == 800
    assert body["reasoning_effort"] == "none"
    assert body["response_format"] == {"type": "json_object"}
    assert "max_tokens" not in body and "temperature" not in body


async def test_reasoning_gets_its_own_token_room(provider, monkeypatch):
    """Reasoning tokens count against the limit: without extra room the answer comes back empty."""
    sent, _ = provider
    monkeypatch.setattr(settings, "openai_reasoning_effort", "low")
    await call_llm(MESSAGES, max_tokens=120, json_mode=False)
    _, body = sent[0]
    assert body["reasoning_effort"] == "low"
    assert body["max_completion_tokens"] == 120 + client.REASONING_TOKEN_ROOM


async def test_empty_effort_is_not_sent(provider, monkeypatch):
    """The model then reasons as much as it likes, so the room for that stays."""
    sent, _ = provider
    monkeypatch.setattr(settings, "openai_reasoning_effort", "")
    await call_llm(MESSAGES, max_tokens=120, json_mode=False)
    _, body = sent[0]
    assert "reasoning_effort" not in body
    assert body["max_completion_tokens"] == 120 + client.REASONING_TOKEN_ROOM


REFUSED_EFFORT = httpx.Response(400, json={"error": {"message": "Unsupported parameter: 'reasoning_effort'"}})


async def test_model_that_refuses_the_effort_is_asked_without_it(provider):
    sent, answers = provider
    answers["api.openai.com"] = [REFUSED_EFFORT, ok()]
    result = await call_llm(MESSAGES, max_tokens=800)
    assert result.provider == "openai" and result.fallback_reason is None
    first, second = (body for _, body in sent)
    assert first["reasoning_effort"] == "none" and "reasoning_effort" not in second
    assert second["max_completion_tokens"] == 800 + client.REASONING_TOKEN_ROOM


@pytest.mark.parametrize("refusals, calls", [
    ([REFUSED_EFFORT, REFUSED_EFFORT], 2),  # once more, not for ever
    ([httpx.Response(400, json={"error": {"message": "context too long"}})], 1),
])
async def test_other_bad_requests_go_to_the_backup(provider, refusals, calls):
    sent, answers = provider
    answers["api.openai.com"] = list(refusals)
    assert (await call_llm(MESSAGES)).provider == "openrouter"
    assert [host for host, _ in sent].count("api.openai.com") == calls


async def test_backup_model_that_must_reason_is_asked_without_the_switch(provider):
    sent, answers = provider
    answers["api.openai.com"] = httpx.Response(500, text="down")
    answers["openrouter.ai"] = [httpx.Response(400, text="Reasoning is mandatory for this endpoint"), ok()]
    assert (await call_llm(MESSAGES, max_tokens=800)).provider == "openrouter"
    _, first, second = (body for _, body in sent)
    assert first["reasoning"] == {"effort": "none"} and "reasoning" not in second
    assert second["max_tokens"] == 800 + client.REASONING_TOKEN_ROOM


@pytest.mark.parametrize("model", [
    "gpt-4o-mini", "gpt-4-turbo", "gpt-3.5-turbo", "ft:gpt-4o-mini:org::id", "ft:gpt-3.5-turbo-0125:org::id",
])
async def test_older_model_keeps_temperature_and_no_reasoning(provider, monkeypatch, model):
    sent, _ = provider
    monkeypatch.setattr(settings, "openai_model", model)
    await call_llm(MESSAGES, max_tokens=800, temperature=0.7)
    _, body = sent[0]
    assert body["temperature"] == 0.7 and body["max_completion_tokens"] == 800
    assert "reasoning_effort" not in body


@pytest.mark.parametrize("failure", [
    httpx.Response(401, json={"error": {"code": "expired_secret_key"}}),
    httpx.Response(429, text="slow down"),
    httpx.ReadTimeout("too slow"),
    ok(content=""),
    ok(content=None),
    httpx.Response(200, text="<html>not json</html>"),
])
async def test_fallback_takes_over(provider, failure):
    sent, answers = provider
    answers["api.openai.com"] = failure
    result = await call_llm(MESSAGES, max_tokens=800, temperature=0.7)
    assert [host for host, _ in sent] == ["api.openai.com", "openrouter.ai"]
    assert result.provider == "openrouter" and result.content == '{"from": "fallback"}'
    assert result.fallback_reason
    _, body = sent[1]
    assert body["model"] == settings.openrouter_model
    # Free models may spend tokens on reasoning first: a limit of 120 came back empty in practice
    assert body["max_tokens"] == 800 + client.REASONING_TOKEN_ROOM and body["temperature"] == 0.7
    assert body["reasoning"] == {"effort": "none"}
    assert "max_completion_tokens" not in body and "reasoning_effort" not in body


async def test_both_providers_down_is_an_error(provider):
    _, answers = provider
    answers["api.openai.com"] = httpx.Response(500, text="down")
    answers["openrouter.ai"] = httpx.Response(503, text="down")
    with pytest.raises(LLMError):
        await call_llm(MESSAGES)


async def test_cut_off_answer_is_flagged(provider):
    _, answers = provider
    answers["api.openai.com"] = ok('{"days": [', finish="length")
    assert (await call_llm(MESSAGES)).truncated is True


@pytest.mark.parametrize("lang", ["en", "az"])
async def test_provider_error_text_never_reaches_the_chat(provider, session, lang):
    """The agent chat is public through a share link; provider errors can quote part of the API key."""
    from sqlalchemy import select

    from app.models import AgentMessage
    from app.orchestrator import note_fallback

    from .test_orchestrator import make_trip

    _, answers = provider
    answers["api.openai.com"] = httpx.Response(
        401, json={"error": {"message": "Incorrect API key provided: sk-proj-abc***wxyz. org-12345"}}
    )
    trip = make_trip()
    session.add(trip)
    await session.commit()
    await note_fallback(session, trip.id, "budget", 1, await call_llm(MESSAGES), lang)
    shown = (await session.scalars(select(AgentMessage.content))).one()
    assert "401" in shown
    assert not any(part in shown for part in ("sk-", "org-", "Incorrect", "{"))


async def test_after_a_timeout_the_slow_provider_is_left_alone_for_a_while(provider, monkeypatch):
    sent, answers = provider
    answers["api.openai.com"] = httpx.ReadTimeout("slow")
    for _ in range(3):
        assert (await call_llm(MESSAGES)).fallback_reason == "timeout"
    assert [host for host, _ in sent].count("api.openai.com") == 1

    monkeypatch.setattr(client, "_primary_paused_until", 0.0)  # the pause is over
    answers["api.openai.com"] = ok()
    assert (await call_llm(MESSAGES)).provider == "openai"


async def test_without_a_backup_the_slow_provider_is_tried_again(provider, monkeypatch):
    sent, answers = provider
    monkeypatch.setattr(settings, "openrouter_api_key", "")
    answers["api.openai.com"] = httpx.ReadTimeout("slow")
    for _ in range(2):
        with pytest.raises(LLMError):
            await call_llm(MESSAGES)
    assert len(sent) == 2


async def test_api_key_is_not_written_to_the_log(provider, caplog):
    _, answers = provider
    answers["api.openai.com"] = httpx.LocalProtocolError("Illegal header value b'Bearer sk-proj-secret'")
    await call_llm(MESSAGES)
    assert "sk-proj" not in caplog.text


@pytest.mark.parametrize("status, calls", [(429, 2), (503, 2), (401, 1)])
async def test_busy_backup_gets_a_second_chance(provider, status, calls):
    sent, answers = provider
    answers["api.openai.com"] = httpx.Response(401, text="expired")
    answers["openrouter.ai"] = [httpx.Response(status, text="no"), ok()]
    if calls == 2:
        assert (await call_llm(MESSAGES)).provider == "openrouter"
    else:
        with pytest.raises(LLMError):
            await call_llm(MESSAGES)
    assert [host for host, _ in sent].count("openrouter.ai") == calls
