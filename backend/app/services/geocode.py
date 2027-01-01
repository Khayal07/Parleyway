"""Nominatim (OpenStreetMap) geocoding — davamlı cache + 1 sorğu/saniyə rate limit."""

import asyncio
import logging
import time

import httpx

from .cache import MISS, KVCache

logger = logging.getLogger("parleyway.geocode")

NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
USER_AGENT = "Parleyway/1.0 (portfolio project; +https://github.com/Khayal07)"

TIMEOUT_S = 8
# Nominatim down: a plan asks for up to 50 places, so after a few failures stop asking for a while
MAX_FAILURES = 2
PAUSE_S = 60

# "geo2": entries of the old "geo" namespace include outages that were stored as "no such place"
_cache = KVCache("geo2")
_lock = asyncio.Lock()
_last_request = 0.0
_failures = 0
_paused_until = 0.0


def _note_failure(key: str, error: object) -> None:
    global _failures, _paused_until
    logger.warning("Geocode xətası (%s): %s", key, error)
    _failures += 1
    if _failures >= MAX_FAILURES:
        _failures, _paused_until = 0, time.monotonic() + PAUSE_S


async def _search(key: str, params: dict) -> tuple[float, float] | None:
    global _last_request, _failures
    cached = await _cache.get(key)
    if cached is not MISS:
        return (cached[0], cached[1]) if cached else None

    async with _lock:
        if time.monotonic() < _paused_until:
            return None
        # Nominatim istifadə şərtləri: maksimum 1 sorğu/saniyə
        wait = 1.0 - (time.monotonic() - _last_request)
        if wait > 0:
            await asyncio.sleep(wait)
        _last_request = time.monotonic()
        try:
            async with httpx.AsyncClient(timeout=TIMEOUT_S) as client:
                resp = await client.get(NOMINATIM_URL, params=params, headers={"User-Agent": USER_AGENT})
            resp.raise_for_status()
            results = resp.json()
            coords = (float(results[0]["lat"]), float(results[0]["lon"])) if results else None
        except httpx.HTTPStatusError as e:
            return _note_failure(key, f"HTTP {e.response.status_code}")
        except (httpx.HTTPError, ValueError, KeyError, TypeError) as e:
            return _note_failure(key, repr(e))
        _failures = 0

    # Only real answers are cached ("no such place" is one): an outage must not hide a place for good
    if coords is None:
        logger.info("Geocode tapılmadı: %s", key)
    await _cache.set(key, list(coords) if coords else None)
    return coords


async def geocode(name: str, city: str = "") -> tuple[float, float] | None:
    """Yerin (lat, lon) koordinatını qaytarır; tapılmasa None. Nəticələr cache-lənir."""
    q = f"{name}, {city}" if city else name
    return await _search(f"q:{q}".lower().strip(), {"q": q, "format": "json", "limit": 1})


async def geocode_near(name: str, center: tuple[float, float]) -> tuple[float, float] | None:
    """Adı şəhər mərkəzi ətrafındakı (~±0.3°) pəncərədə axtarır — 'ad, şəhər' alınmayanda fallback."""
    lat, lon = center
    key = f"near:{round(lat, 2)},{round(lon, 2)}:{name}".lower().strip()
    params = {
        "q": name,
        "format": "json",
        "limit": 1,
        "viewbox": f"{lon - 0.3},{lat + 0.3},{lon + 0.3},{lat - 0.3}",
        "bounded": 1,
    }
    return await _search(key, params)
