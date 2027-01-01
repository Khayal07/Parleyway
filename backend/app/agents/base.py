"""Agentlərin ortaq LLM helper-ləri: JSON çıxarma, qısa mətn mesajları, yer adlarının müqayisəsi."""

import json
import re
import unicodedata

from ..llm.client import LLMResult, call_llm


MAX_ITEMS_PER_DAY = 4

# One slow answer must not use up the whole run (planning_timeout_s)
JSON_TIMEOUT_S = 60
TEXT_TIMEOUT_S = 20


class AgentError(Exception):
    pass


def _plain(name: str) -> str:
    """Lower case, no accents or punctuation: "Çemberlitaş Sütunu" → "cemberlitas sutunu"."""
    folded = unicodedata.normalize("NFKD", name.casefold().replace("ı", "i"))
    letters = "".join(c for c in folded if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^\w\s]", " ", letters).split())


def same_place(a: str, b: str) -> bool:
    """True when one name holds the other as whole words ("Skytree" and "Tokyo Skytree")."""
    a, b = _plain(a), _plain(b)
    return bool(a and b) and (f" {a} " in f" {b} " or f" {b} " in f" {a} ")


def _extract_json(text: str) -> dict:
    text = text.strip()
    if text.startswith("```"):
        text = text.split("```")[1]
        if text.startswith("json"):
            text = text[4:]
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end <= start:
        raise AgentError("Cavabda JSON tapılmadı")
    return json.loads(text[start : end + 1])


async def ask_json(system: str, user: str, max_tokens: int, temperature: float = 0.7) -> tuple[dict, LLMResult]:
    """Agent call that expects JSON; one stricter retry when the answer does not parse."""
    messages = [{"role": "system", "content": system}, {"role": "user", "content": user}]
    options = {"json_mode": True, "timeout": JSON_TIMEOUT_S}
    result = await call_llm(messages, max_tokens=max_tokens, temperature=temperature, **options)
    try:
        return _extract_json(result.content), result
    except (AgentError, json.JSONDecodeError):
        if result.truncated:
            # The JSON was cut off, not wrong: ask again with more room instead of a complaint
            retry_messages, max_tokens = messages, max_tokens * 2
        else:
            retry_messages = messages + [
                {"role": "assistant", "content": result.content},
                {"role": "user", "content": "That was not valid JSON. Return ONLY valid JSON, nothing else."},
            ]
        retry = await call_llm(retry_messages, max_tokens=max_tokens, temperature=0.3, **options)
        try:
            return _extract_json(retry.content), retry
        except (AgentError, json.JSONDecodeError) as e:
            raise AgentError(f"LLM düzgün JSON qaytarmadı: {e}")


async def ask_text(system: str, user: str, max_tokens: int = 120, temperature: float = 0.5) -> tuple[str, LLMResult]:
    """Qısa 'danışıq' mesajı üçün çağırış (token limiti kiçik saxlanılır)."""
    result = await call_llm(
        [{"role": "system", "content": system}, {"role": "user", "content": user}],
        max_tokens=max_tokens,
        temperature=temperature,
        json_mode=False,
        timeout=TEXT_TIMEOUT_S,
    )
    return result.content.strip().strip('"'), result
