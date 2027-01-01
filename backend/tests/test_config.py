"""Database URL handling for Neon / Vercel style connection strings."""

import pytest

from app.config import Settings, normalize_database_url


def test_neon_url_becomes_asyncpg_with_ssl():
    url, args = normalize_database_url(
        "postgresql://u:p@ep-x.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require"
    )
    assert url == "postgresql+asyncpg://u:p@ep-x.eu-central-1.aws.neon.tech/neondb"
    assert args == {"ssl": "require"}


def test_pooler_url_disables_prepared_statement_cache():
    url, args = normalize_database_url("postgres://u:p@ep-x-pooler.neon.tech/db?sslmode=require")
    assert "prepared_statement_cache_size=0" in url
    assert args["statement_cache_size"] == 0
    assert callable(args["prepared_statement_name_func"])


def test_local_and_sqlite_urls_untouched():
    assert normalize_database_url("postgresql+asyncpg://a:b@db:5432/x") == ("postgresql+asyncpg://a:b@db:5432/x", {})
    assert normalize_database_url("sqlite+aiosqlite://") == ("sqlite+aiosqlite://", {})


def test_unpooled_url_preferred():
    s = Settings(database_url="postgres://u:p@pooler-host/db", database_url_unpooled="postgres://u:p@direct/db")
    assert s.async_database_url == "postgresql+asyncpg://u:p@direct/db"


def test_api_keys_are_cleaned_of_quotes_and_whitespace():
    s = Settings(_env_file=None, openai_api_key='  "sk-abc"\n', openrouter_api_key="'sk-or-x' ", geoapify_api_key=" g ")
    assert s.openai_api_key == "sk-abc"
    assert s.openrouter_api_key == "sk-or-x"
    assert s.geoapify_api_key == "g"


@pytest.mark.parametrize("raw, used", [("", "openai"), (" OpenRouter ", "openrouter"), ("openai", "openai")])
def test_primary_provider_is_tidied(raw, used):
    assert Settings(_env_file=None, primary_provider=raw).primary_provider == used


def test_unknown_primary_provider_stops_the_start():
    with pytest.raises(ValueError, match="PRIMARY_PROVIDER"):
        Settings(_env_file=None, primary_provider="opnai")


@pytest.mark.parametrize("raw, used", [("", ""), (" \n", ""), (" Low ", "low"), ("minimal", "minimal"), ("xhigh", "xhigh")])
def test_reasoning_effort_is_tidied(raw, used):
    assert Settings(_env_file=None, openai_reasoning_effort=raw).openai_reasoning_effort == used


def test_unknown_reasoning_effort_stops_the_start():
    with pytest.raises(ValueError, match="OPENAI_REASONING_EFFORT"):
        Settings(_env_file=None, openai_reasoning_effort="lots")
