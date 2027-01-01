import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from . import models  # noqa: F401 — metadata qeydiyyatı üçün
from .config import DEFAULT_JWT_SECRET, settings
from .db import engine, run_migrations
from .llm.client import call_llm
from .routers.auth import router as auth_router
from .routers.rates import router as rates_router
from .routers.trips import router as trips_router

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
logger = logging.getLogger("parleyway")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Prod-da default JWT sirri ilə start-a icazə vermə (token saxtalaşdırma riski)
    if not settings.debug_endpoints and settings.jwt_secret == DEFAULT_JWT_SECRET:
        raise RuntimeError("JWT_SECRET production üçün dəyişdirilməlidir")
    await run_migrations()
    logger.info("Database migrations applied")
    yield


# Interactive docs are a dev convenience; in production they only map the attack surface
_docs = {} if settings.debug_endpoints else {"docs_url": None, "redoc_url": None, "openapi_url": None}
app = FastAPI(title="Parleyway API", lifespan=lifespan, **_docs)

# Validator messages that are already error codes the frontend translates
_VALIDATION_CODES = ("end_before_start", "trip_too_long", "invalid_time", "arrival_after_departure")


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
    """Every error detail is a short code; the frontend shows it in the user's language."""
    code = "invalid_input"
    for err in exc.errors():
        msg, loc = str(err.get("msg", "")), err.get("loc", ())
        known = next((c for c in _VALIDATION_CODES if c in msg), None)
        if known:
            code = known
            break
        if "email" in loc:
            code = "invalid_email"
            break
        if "password" in loc:
            code = "password_too_short" if err.get("type") == "string_too_short" else "invalid_password"
            break
    return JSONResponse(status_code=422, content={"detail": code})

_SECURITY_HEADERS = [
    (b"x-content-type-options", b"nosniff"),
    (b"x-frame-options", b"DENY"),
    (b"referrer-policy", b"no-referrer"),
    (b"strict-transport-security", b"max-age=63072000; includeSubDomains"),
    (b"content-security-policy", b"default-src 'none'; frame-ancestors 'none'"),
    (b"permissions-policy", b"camera=(), microphone=(), geolocation=()"),
]


class SecurityHeaders:
    """Pure ASGI middleware: adds headers without buffering, so SSE streams stay live."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                present = {k.lower() for k, _ in message.get("headers", [])}
                message.setdefault("headers", [])
                message["headers"] = list(message["headers"]) + [
                    (k, v) for k, v in _SECURITY_HEADERS if k not in present
                ]
            await send(message)

        await self.app(scope, receive, send_with_headers)


app.add_middleware(SecurityHeaders)


app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
    max_age=600,
)

app.include_router(auth_router)
app.include_router(rates_router)
app.include_router(trips_router)


@app.get("/api/health")
@app.get("/health")
async def health():
    async with engine.connect() as conn:
        await conn.execute(text("SELECT 1"))
    return {"status": "ok"}


@app.get("/debug/llm")
async def debug_llm():
    """LLM provider zəncirini yoxlamaq üçün minimal çağırış (yalnız debug rejimində)."""
    if not settings.debug_endpoints:
        raise HTTPException(status_code=404, detail="Not Found")
    try:
        result = await call_llm(
            [{"role": "user", "content": 'Cavab yalnız bu JSON olsun: {"ok": true}'}],
            max_tokens=20,
            temperature=0,
        )
    except Exception:
        # Xəta detalı log-a yazılır, provider məlumatı client-ə sızmasın
        logger.exception("debug_llm uğursuz")
        raise HTTPException(status_code=502, detail="llm_unavailable")
    return {
        "content": result.content,
        "provider": result.provider,
        "model": result.model,
        "fallback_reason": result.fallback_reason,
    }
