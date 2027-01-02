# Configuration and security

## .env parameters

| Variable | Description |
|---|---|
| `OPENAI_API_KEY` | Primary provider key |
| `OPENROUTER_API_KEY` | Fallback provider key |
| `PRIMARY_PROVIDER` | `openai` (default) or `openrouter` |
| `OPENAI_MODEL` | Default: `gpt-6-luna`. OpenAI shuts `gpt-4o-mini` down on 14 January 2027, so replace it if it is still set. |
| `OPENAI_REASONING_EFFORT` | `none` (default, fastest), `minimal`, `low`, `medium`, `high` or `xhigh`; any other value stops the start. Empty: not sent, the model uses its own default. Never sent to `gpt-4*` and `gpt-3.5*` models and their fine-tunes, which do not know it. |
| `OPENROUTER_MODEL` | Default: `openrouter/free` |
| `GEOAPIFY_API_KEY` | Optional. Real POI candidates, the airport, hotels and evening places from [Geoapify Places](https://www.geoapify.com/) (free tier: 3,000 credits/day). If empty, the system falls back to LLM knowledge + Nominatim geocoding, an unnamed hotel spot at the stops' centroid and no airport transfers. |
| `JWT_SECRET` | Secret for signing auth tokens. **Override the default with a long random string.** |
| `CORS_ORIGINS` | Allowed frontend origins, comma-separated |
| `TRIPS_PER_USER_PER_DAY` / `TRIPS_PER_IP_PER_DAY` / `TRIPS_PER_DAY_TOTAL` / `SIGNUPS_PER_IP_PER_DAY` | Cost guards, defaults 5 / 10 / 40 / 5 |
| `DEBUG_ENDPOINTS` | `true` only locally: enables `/docs` and `/debug/llm` |

> **Note (schema changes):** the project uses Alembic migrations, applied automatically on backend startup (`run_migrations()`). Pulling a version with schema changes needs no manual reset — just `docker compose up --build`.

If the OpenAI call fails (rate limit, key error, timeout), the system automatically switches to OpenRouter — the switch is logged transparently both in the backend log and in the agent chat in the UI.

## Security and cost guards

- JWT auth (bcrypt passwords); the API will not start with an empty `JWT_SECRET` or one of the example values from
  this repository. The only exception is `DEBUG_ENDPOINTS=true` together with a local database.
- The session token never travels in a URL: the live stream (EventSource cannot send headers) opens with a
  10-minute ticket that is valid for one trip's stream only. Login takes the same time for unknown emails.
- User text (city, places, interests) is bounded, collapsed to one line and passed to the agents as data.
- CORS whitelist (`CORS_ORIGINS`), security headers on API and frontend (CSP, HSTS, `X-Frame-Options`, `nosniff`).
- Database-backed limits: login/register attempts per IP, sign-ups per IP per day, shared-link reads per IP, and
  planning runs per day: **per user** (`TRIPS_PER_USER_PER_DAY`, default 5), **per IP** (`TRIPS_PER_IP_PER_DAY`,
  default 10) and **site-wide** (`TRIPS_PER_DAY_TOTAL`, default 40), so a public demo cannot drain the LLM budget.
  Counting and adding happen under one Postgres lock, so parallel requests cannot slip past a limit.
- What a model provider says in an error goes to the server log only, never into the chat or a shared link.
- Every planning run has a hard time limit (`planning_timeout_s`, 240 s).
- `/docs` and `/debug/llm` are disabled unless `DEBUG_ENDPOINTS=true`.
- Pinned dependencies; set a monthly spend limit in the OpenAI dashboard as a final safety net.
