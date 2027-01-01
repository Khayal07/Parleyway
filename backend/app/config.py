import uuid
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_JWT_SECRET = "dev-secret-change-me-in-production-0000"
# Values anyone can read in this repository (the second one is in .env.example)
PUBLIC_JWT_SECRETS = ("", DEFAULT_JWT_SECRET, "change-me-to-a-long-random-string-please")
MIN_JWT_SECRET_LEN = 32
LOCAL_DB_HOSTS = ("db", "localhost", "127.0.0.1", "::1")

REASONING_EFFORTS = ("none", "minimal", "low", "medium", "high", "xhigh")

# libpq query parameters asyncpg does not understand; SSL is passed via connect_args instead
_LIBPQ_ONLY_PARAMS = {"sslmode", "channel_binding", "sslrootcert", "sslcert", "sslkey", "options"}


def normalize_database_url(raw: str) -> tuple[str, dict]:
    """Turns any Postgres URL (Neon/Vercel style included) into an asyncpg URL + connect_args.

    Accepts postgres://, postgresql:// and postgresql+asyncpg:// URLs. `sslmode=require`
    (what Neon and the Vercel integration hand out) becomes asyncpg's `ssl="require"`.
    Non-Postgres URLs (SQLite in tests) are returned unchanged.
    """
    parts = urlsplit(raw)
    scheme = parts.scheme
    if scheme in ("postgres", "postgresql"):
        scheme = "postgresql+asyncpg"
    if not scheme.startswith("postgresql"):
        return raw, {}

    query = dict(parse_qsl(parts.query))
    connect_args: dict = {}
    sslmode = query.get("sslmode")
    if sslmode and sslmode != "disable":
        connect_args["ssl"] = "require" if sslmode in ("require", "prefer", "allow") else True
    if query.pop("ssl", None) in ("true", "require", "1"):
        connect_args["ssl"] = "require"
    clean = {k: v for k, v in query.items() if k not in _LIBPQ_ONLY_PARAMS}
    if "-pooler" in (parts.hostname or "") or query.get("pgbouncer") == "true":
        # PgBouncer in transaction mode cannot keep asyncpg's prepared statements around
        clean.pop("pgbouncer", None)
        clean["prepared_statement_cache_size"] = "0"
        connect_args["statement_cache_size"] = 0
        connect_args["prepared_statement_name_func"] = lambda: f"__asyncpg_{uuid.uuid4()}__"
    url = urlunsplit((scheme, parts.netloc, parts.path, urlencode(clean), parts.fragment))
    return url, connect_args


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql+asyncpg://parleyway:parleyway@db:5432/parleyway"
    # Vercel's Neon integration also provides a direct (non-pooled) URL; it is preferred when set
    database_url_unpooled: str = ""

    openai_api_key: str = ""
    openrouter_api_key: str = ""
    geoapify_api_key: str = ""
    primary_provider: str = "openai"
    openai_model: str = "gpt-6-luna"
    # One of REASONING_EFFORTS: how long the model may think before it answers. Empty: not sent
    openai_reasoning_effort: str = "none"
    openrouter_model: str = "openrouter/free"

    jwt_secret: str = DEFAULT_JWT_SECRET
    jwt_expire_days: int = 7

    # Comma-separated allowed origins; "*" only for local development
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    debug_endpoints: bool = False

    # Cost guards for the public demo (every trip costs LLM calls)
    trips_per_user_per_day: int = 5
    trips_per_day_total: int = 40
    signups_per_ip_per_day: int = 5
    # Several accounts behind one IP together: stops one person from using up the site-wide cap
    trips_per_ip_per_day: int = 10

    # A planning run must finish inside the hosting time limit (Vercel Hobby: 300 s)
    planning_timeout_s: int = 240

    @field_validator("primary_provider")
    @classmethod
    def known_provider(cls, v: str) -> str:
        """A typo here used to surface only when a plan was made, as a crash."""
        v = v.strip().lower() or "openai"
        if v not in ("openai", "openrouter"):
            raise ValueError("PRIMARY_PROVIDER must be openai or openrouter")
        return v

    @field_validator("openai_reasoning_effort")
    @classmethod
    def known_effort(cls, v: str) -> str:
        """With a typo every call would be refused and go to the backup model."""
        v = v.strip().lower()
        if v and v not in REASONING_EFFORTS:
            raise ValueError(f"OPENAI_REASONING_EFFORT must be empty or one of: {', '.join(REASONING_EFFORTS)}")
        return v

    @field_validator("openai_api_key", "openrouter_api_key", "geoapify_api_key", "jwt_secret", mode="before")
    @classmethod
    def _clean_secret(cls, v):
        # Values pasted into a dashboard often carry stray whitespace or the quotes from a .env line
        if isinstance(v, str):
            v = v.strip()
            if len(v) >= 2 and v[0] == v[-1] and v[0] in "'\"":
                v = v[1:-1].strip()
        return v

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip().rstrip("/") for o in self.cors_origins.split(",") if o.strip()]

    @property
    def _db_url(self) -> str:
        return self.database_url_unpooled or self.database_url

    @property
    def database_is_local(self) -> bool:
        return urlsplit(self._db_url).hostname in LOCAL_DB_HOSTS

    @property
    def async_database_url(self) -> str:
        return normalize_database_url(self._db_url)[0]

    @property
    def db_connect_args(self) -> dict:
        return normalize_database_url(self._db_url)[1]


settings = Settings()
