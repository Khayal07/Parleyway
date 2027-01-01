"""Mərkəzi LLM client: əsas provider OpenAI, xəta olduqda avtomatik OpenRouter fallback."""

import logging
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

# Models that take `temperature` and know nothing about `reasoning_effort`
_CLASSIC_MODELS = ("gpt-4o", "gpt-4.1")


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
    if model.startswith(_CLASSIC_MODELS):
        return {"max_completion_tokens": max_tokens, "temperature": temperature}
    # GPT-6: `max_tokens` is deprecated and `temperature` must stay at its default
    effort = settings.openai_reasoning_effort
    room = 0 if effort == "none" else REASONING_TOKEN_ROOM
    return {"max_completion_tokens": max_tokens + room, "reasoning_effort": effort}


async def _call_provider(
    provider: str, messages: list[dict], max_tokens: int, temperature: float, json_mode: bool
) -> LLMResult:
    cfg = PROVIDERS[provider]
    api_key = cfg["api_key"]()
    if not api_key or api_key.startswith("sk-..."):
        raise LLMError(provider, "no_key")

    model = cfg["model"]()
    payload: dict = {"model": model, "messages": messages, **_limits(provider, model, max_tokens, temperature)}
    if json_mode and cfg["supports_json_mode"]:
        payload["response_format"] = {"type": "json_object"}

    try:
        async with httpx.AsyncClient(timeout=90) as client:
            resp = await client.post(
                f"{cfg['base_url']}/chat/completions",
                headers={"Authorization": f"Bearer {api_key}"},
                json=payload,
            )
    except httpx.TimeoutException as e:
        raise LLMError(provider, "timeout", repr(e)) from e
    except httpx.HTTPError as e:
        raise LLMError(provider, "network", repr(e)) from e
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
) -> LLMResult:
    """Əsas provider ilə çağırır; uğursuz olarsa fallback-ə keçir və səbəbi qeyd edir."""
    primary = settings.primary_provider
    fallback = "openrouter" if primary == "openai" else "openai"

    try:
        result = await _call_provider(primary, messages, max_tokens, temperature, json_mode)
        logger.info("LLM cavabı: provider=%s model=%s", result.provider, result.model)
        return result
    except LLMError as e:
        reason = e.code
        logger.warning("Primary provider '%s' uğursuz oldu: %s — fallback: %s", primary, e, fallback)

    result = await _call_provider(fallback, messages, max_tokens, temperature, json_mode)
    result.fallback_reason = reason
    logger.info("LLM cavabı (fallback): provider=%s model=%s", result.provider, result.model)
    return result
