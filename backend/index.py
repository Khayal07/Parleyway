"""Vercel entrypoint: exposes the FastAPI app so `app` is imported as a package."""

from app.main import app

__all__ = ["app"]
