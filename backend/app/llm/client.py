"""Mərkəzi LLM client: əsas provider OpenAI, xəta olduqda avtomatik OpenRouter fallback."""

import asyncio
import logging
import time
from dataclasses import dataclass

import httpx

from ..config import settings

logger = logging.getLogger("parleyway.llm")

PROVIDERS = {
    "openai": {
        "base_url": "https://api.openai.com/v1",
        "api_key": lambda: settings.openai_api_key,
        "model": lambda: settings.openai_model,
        "supports_json_mode": True,
    },
    "openrouter": {
        "base_url": "https://openrouter.ai/api/v1",
        "api_key": lambda: settings.openrouter_api_key,
        "model": lambda: settings.openrouter_model,
        "supports_json_mode": False,
    },
}

# Reasoning tokens count against the output limit. A limit sized for the visible answer alone
# would be used up by the reasoning, and the answer would come back empty.
REASONING_TOKEN_ROOM = 2000

# After a timeout the next calls go straight to the backup for a while: waiting for the same slow
# provider in every step would use up the time limit of the whole run
PRIMARY_PAUSE_S = 120
_primary_paused_until = 0.0

# Free backup models are often busy for a moment; nobody is left to ask after them
BUSY_CODES = ("http_429", "http_502", "http_503")
BUSY_WAIT_S = 3

# Models that take `temperature` and know nothing about `reasoning_effort`
_CLASSIC_MODELS = ("gpt-4", "gpt-3.5")


class LLMError(Exception):
    """`code` is safe to show; `detail` (the provider's own words) belongs in the log only."""

    def __init__(self, provider: str, code: str, detail: str = ""):
        super().__init__(f"{provider}: {code}" + (f" — {detail}" if detail else ""))
        self.code = code


@dataclass
class LLMResult:
    content: str
    provider: str
    model: str
    fallback_reason: str | None = None  # LLMError.code of the primary provider
    truncated: bool = False  # cut off at the token limit


def _limits(provider: str, model: str, max_tokens: int, temperature: float) -> dict:
    """Token limit, temperature and reasoning fields, named the way each provider expects them."""
    if provider == "openrouter":
        # Free models differ: some reason even when told not to, so the limit leaves room for it
        return {
            "max_tokens": max_tokens + REASONING_TOKEN_ROOM,
            "temperature": temperature,
            "reasoning": {"effort": "none"},
        }
    if model.removeprefix("ft:").startswith(_CLASSIC_MODELS):  # ft: a fine-tune of that model
        return {"max_completion_tokens": max_tokens, "temperature": temperature}
    # GPT-6: `max_tokens` is deprecated and `temperature` must stay at its default
    effort = settings.openai_reasoning_effort
    room = 0 if effort == "none" else REASONING_TOKEN_ROOM
    limits = {"max_completion_tokens": max_tokens + room}
    return {**limits, "reasoning_effort": effort} if effort else limits


def _without_reasoning(provider: str, payload: dict, error: str, max_tokens: int) -> dict | None:
    """The refused request without its reasoning field, or None when that field was not the problem."""
    if provider == "openrouter":
        # Some models always reason and refuse "none"; the error does not always say so
        return {k: v for k, v in payload.items() if k != "reasoning"}
    if "reasoning_effort" not in payload or "reasoning_effort" not in error:
        return None
    rest = {k: v for k, v in payload.items() if k != "reasoning_effort"}
    # Now the model decides how much it reasons, so the limit has to leave room for it
    return {**rest, "max_completion_tokens": max_tokens + REASONING_TOKEN_ROOM}


def _api_key(provider: str) -> str | None:
    key = PROVIDERS[provider]["api_key"]()
    return key if key and not key.startswith("sk-...") else None


async def _post(provider: str, api_key: str, payload: dict, timeout: float) -> httpx.Response:
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            return await client.post(
                f"{PROVIDERS[provider]['base_url']}/chat/completions",
                headers={"Authorization": f"Bearer {api_key}"},
                json=payload,
            )
    except httpx.TimeoutException as e:
        raise LLMError(provider, "timeout", type(e).__name__) from e
    except httpx.HTTPError as e:
        # Only the type: httpx quotes a malformed Authorization header, key included, in its message
        raise LLMError(provider, "network", type(e).__name__) from None


async def _call_provider(
    provider: str, messages: list[dict], max_tokens: int, temperature: float, json_mode: bool, timeout: float
) -> LLMResult:
    cfg = PROVIDERS[provider]
    api_key = _api_key(provider)
    if api_key is None:
        raise LLMError(provider, "no_key")

    model = cfg["model"]()
    payload: dict = {"model": model, "messages": messages, **_limits(provider, model, max_tokens, temperature)}
    if json_mode and cfg["supports_json_mode"]:
        payload["response_format"] = {"type": "json_object"}

    resp = await _post(provider, api_key, payload, timeout)
    if resp.status_code == 400:
        retry = _without_reasoning(provider, payload, resp.text, max_tokens)
        if retry is not None:
            resp = await _post(provider, api_key, retry, timeout)
    if resp.status_code != 200:
        raise LLMError(provider, f"http_{resp.status_code}", resp.text[:200])

    try:
        choice = resp.json()["choices"][0]
        content = choice["message"]["content"]
    except (ValueError, KeyError, IndexError, TypeError) as e:
        raise LLMError(provider, "bad_answer", repr(e)) from e
    if not content:
        raise LLMError(provider, "empty_answer")
    return LLMResult(
        content=content, provider=provider, model=model, truncated=choice.get("finish_reason") == "length"
    )


async def call_llm(
    messages: list[dict],
    max_tokens: int = 800,
    temperature: float = 0.7,
    json_mode: bool = True,
    timeout: float = 60,
) -> LLMResult:
    """Əsas provider ilə çağırır; uğursuz olarsa fallback-ə keçir və səbəbi qeyd edir."""
    global _primary_paused_until
    primary = settings.primary_provider
    fallback = "openrouter" if primary == "openai" else "openai"
    args = (messages, max_tokens, temperature, json_mode, timeout)

    if time.monotonic() < _primary_paused_until:
        reason = "timeout"
    else:
        try:
            result = await _call_provider(primary, *args)
            logger.info("LLM cavabı: provider=%s model=%s", result.provider, result.model)
            return result
        except LLMError as e:
            reason = e.code
            logger.warning("Primary provider '%s' uğursuz oldu: %s — fallback: %s", primary, e, fallback)
            if reason == "timeout" and _api_key(fallback):
                _primary_paused_until = time.monotonic() + PRIMARY_PAUSE_S

    try:
        result = await _call_provider(fallback, *args)
    except LLMError as e:
        if e.code not in BUSY_CODES:
            raise
        await asyncio.sleep(BUSY_WAIT_S)
        result = await _call_provider(fallback, *args)
    result.fallback_reason = reason
    logger.info("LLM cavabı (fallback): provider=%s model=%s", result.provider, result.model)
    return result
