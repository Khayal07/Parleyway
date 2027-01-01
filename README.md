# Parleyway — AI agents negotiate your trip

*Parley* (a negotiation between two sides) + *way*: the route is what the agents agree on.

**Live demo:** [parleyway.vercel.app](https://parleyway.vercel.app)

A multi-agent AI system that builds an optimal travel itinerary from your budget, dates, interests and group size. Four agents (Interest, Budget, Logistics, Planner) "talk" to each other to resolve conflicts and shape the final route — the whole negotiation is streamed **live** to the user (SSE), and the route is visualised on a map.

## How it works

1. **Interest Agent** proposes real places/activities matching your interests (LLM), plus a nightly hotel price and a taxi fare per km for the city (same call)
2. Code picks the **hotel base(s)** and the airport, and keeps the arrival and departure days light (see below)
3. **Budget Agent** calculates the total cost (stops + every hotel stay + transfers); objects to items that break the budget
4. **Logistics Agent** checks that each day (hotel → stops → hotel) fits that day's time window, using OpenStreetMap coordinates
5. When there is an objection, the Interest Agent proposes alternatives (max 2 negotiation rounds)
6. **Planner Agent** turns the approved plan into a timed daily schedule

Cost and distance checks run in code — the LLM is only called for generating proposals and short "talk" messages (token cost is kept to a minimum).

## Hotels, arrival and departure

All of this is deterministic code: no extra LLM calls, and at most two extra Geoapify calls per city
(airport + hotels), cached like the POI lookups.

- **Flight times.** The trip form has optional *flight lands* / *flight leaves* times (local, `HH:MM`).
  If they are empty a multi-day trip assumes **10:00** and **20:00**, and the agents' stream says so.
  A one-day trip without times is a plain city day. The real (or assumed) times also go into the
  Interest prompt, e.g. "Day 1: arrival at 10:00, light day; Day 5: at the airport by 17:30".
- **Airport.** The main airport within 60 km of the city (Geoapify `airport`, international / IATA first).
  None found → no airport transfers.
- **Hotel bases.** By default **one** hotel: the named `accommodation.hotel` closest to the centroid of all stops.
  A **second** base is used only when the stops form two clusters more than **10 km** apart *and* each
  stay gets at least **2 nights** (so only on trips of 5+ days); never more than two. Days are then
  grouped per base (the base nearer the airport last) and the move happens on the morning of the first
  day of the second base (check-out, transfer, bag drop / check-in). Every day starts and ends at its hotel.
- **Day 1.** Landing + 45 min + transfer + 30 min at the hotel ("bag drop" before 14:00, "check-in" after).
  Then at most 2 light stops within 3 km of the hotel; landing at 18:00 or later means no sightseeing.
- **Last day.** Check-out (bags stay at the hotel), at most 2 stops close to the hotel, back for the bags,
  then the transfer so you are at the airport **2.5 h** before the flight.
- Airport and hotel-change transfers are timed as car rides: 15 min + the distance at 45 km/h
  (27 km ≈ 51 min). Moving between stops in the city keeps the walk / 25 km/h rule.
- Stops that do not fit day 1 or the last day move to a middle day of the same base (or are left out,
  with a note in the stream). Hotel prices and taxi fares are LLM estimates and are labelled **est.**
- Plans made before this feature keep their old single hotel estimate and 09:30 days.

## Stack

- **Backend:** FastAPI (Python 3.12), SQLAlchemy async, SSE streaming
- **DB:** PostgreSQL 16
- **LLM:** OpenAI `gpt-6-luna` (primary) + OpenRouter free models (automatic fallback)
- **Frontend:** React 19 + Vite + Tailwind CSS 4, Leaflet (OpenStreetMap tiles), EN/AZ language switch
- **Geocoding:** Nominatim (OpenStreetMap) — free, no API key
- **Hosting:** Vercel (frontend + FastAPI as a Vercel Function) and Neon Postgres
- **Local:** Docker Compose, 3 services (db, backend, frontend)

## Run locally

```bash
git clone https://github.com/Khayal07/Parleyway.git
cd Parleyway
cp .env.example .env
# fill in OPENAI_API_KEY and OPENROUTER_API_KEY in .env
docker compose up --build
```

Then open: **http://localhost:8000**

Backend API docs: http://localhost:8001/docs (only with `DEBUG_ENDPOINTS=true`)

## Deploy to Vercel

The repo deploys as **two Vercel projects** from the same GitHub repository, plus a Neon database.

### 1. API project (`backend/`)

1. Vercel → **Add New → Project** → import this repo.
2. **Root Directory:** `backend`. Framework is detected as **FastAPI** (entrypoint `app/main.py`).
3. **Storage → Create Database → Neon (Postgres)** and connect it to this project. This adds
   `DATABASE_URL` and `DATABASE_URL_UNPOOLED`; the API prefers the direct (unpooled) one.
4. **Settings → Environment Variables:**

   | Variable | Value |
   |---|---|
   | `OPENAI_API_KEY`, `OPENROUTER_API_KEY` | your keys |
   | `GEOAPIFY_API_KEY` | optional |
   | `JWT_SECRET` | long random string (`python -c "import secrets; print(secrets.token_urlsafe(48))"`) |
   | `CORS_ORIGINS` | the frontend URL, e.g. `https://parleyway.vercel.app` |

5. Deploy. Migrations run automatically on cold start. Check `https://<api>.vercel.app/api/health`.

### 2. Web project (`frontend/`)

1. Import the same repo again. **Root Directory:** `frontend` (Vite preset).
2. **Environment Variable:** `VITE_API_URL` = the API URL from step 1, e.g. `https://parleyway-api.vercel.app`.
3. Deploy, then put the final frontend URL into the API's `CORS_ORIGINS` and redeploy the API.

### How it runs on serverless

Vercel functions share no memory and may stop once a response is sent, so the runtime is built for that:

- `POST /api/trips` only stores the request. The first `GET /api/trips/{id}/stream` atomically
  claims the trip and runs the agents **inside that streaming request** (well under the 300 s limit).
- Every agent step is written to Postgres; streams read progress from the database, so a reconnect
  that lands on another instance still sees everything.
- If the browser disconnects mid-run, the request keeps going until the plan is finished.
  A run whose instance died is detected and marked `failed`.
- Rate limits and cost caps live in Postgres too (see below), so they hold across instances.

## Security and cost guards

- JWT auth (bcrypt passwords); the API will not start with the default `JWT_SECRET` in production.
- The session token never travels in a URL: the live stream (EventSource cannot send headers) opens with a
  10-minute ticket that is valid for one trip's stream only. Login takes the same time for unknown emails.
- User text (city, places, interests) is bounded, collapsed to one line and passed to the agents as data.
- CORS whitelist (`CORS_ORIGINS`), security headers on API and frontend (CSP, HSTS, `X-Frame-Options`, `nosniff`).
- Database-backed limits: login/register attempts per IP, sign-ups per IP per day, shared-link reads per IP,
  **trips per user per day** (`TRIPS_PER_USER_PER_DAY`, default 5) and a **site-wide daily cap**
  (`TRIPS_PER_DAY_TOTAL`, default 40) so a public demo cannot drain the LLM budget.
- Every planning run has a hard time limit (`planning_timeout_s`, 240 s).
- `/docs` and `/debug/llm` are disabled unless `DEBUG_ENDPOINTS=true`.
- Pinned dependencies; set a monthly spend limit in the OpenAI dashboard as a final safety net.

### .env parameters

| Variable | Description |
|---|---|
| `OPENAI_API_KEY` | Primary provider key |
| `OPENROUTER_API_KEY` | Fallback provider key |
| `PRIMARY_PROVIDER` | `openai` (default) or `openrouter` |
| `OPENAI_MODEL` | Default: `gpt-6-luna`. OpenAI shuts `gpt-4o-mini` down on 14 January 2027, so replace it if it is still set. |
| `OPENAI_REASONING_EFFORT` | `none` (default, fastest), `low`, `medium` or `high`. Ignored by older models such as `gpt-4o-mini`. |
| `OPENROUTER_MODEL` | Default: `openrouter/free` |
| `GEOAPIFY_API_KEY` | Optional. Real POI candidates, the airport and hotels from [Geoapify Places](https://www.geoapify.com/) (free tier: 3,000 credits/day). If empty, the system falls back to LLM knowledge + Nominatim geocoding, an unnamed hotel spot at the stops' centroid and no airport transfers. |
| `JWT_SECRET` | Secret for signing auth tokens. **Override the default with a long random string.** |
| `CORS_ORIGINS` | Allowed frontend origins, comma-separated |
| `TRIPS_PER_USER_PER_DAY` / `TRIPS_PER_DAY_TOTAL` / `SIGNUPS_PER_IP_PER_DAY` | Cost guards, defaults 5 / 40 / 5 |
| `DEBUG_ENDPOINTS` | `true` only locally: enables `/docs` and `/debug/llm` |

> **Note (schema changes):** the project uses Alembic migrations, applied automatically on backend startup (`run_migrations()`). Pulling a version with schema changes needs no manual reset — just `docker compose up --build`.

If the OpenAI call fails (rate limit, key error, timeout), the system automatically switches to OpenRouter — the switch is logged transparently both in the backend log and in the agent chat in the UI.

## Demo

Try it at [parleyway.vercel.app](https://parleyway.vercel.app) (sign-up takes an email and a password), or run it locally:

1. Pick a city (e.g. "Rome"), a date range (max 7 days), budget, group size and interests
2. Press **"Plan my route"**
3. Watch the agents negotiate live in the right panel — proposals, objections (`OBJECTION`), approvals (`APPROVED`) and the final decision
4. Each day's route is drawn on the map in its own colour; click the day tabs to focus
5. Play the route animation, drag the timeline, or open the **budget simulator** to explore cheaper variants (see [Interactive map & itinerary](#interactive-map--itinerary))
6. Switch the interface language (EN/AZ) in the header — agents reply in the selected language

## Interactive map & itinerary

Once the negotiation finishes, the map turns into a small mission-control HUD. Everything below is deterministic and runs client-side — **no extra LLM calls**:

- **Day filter** — colour-coded chips focus a single day or show all.
- **Hotels and airport** — a square "H" marker per hotel base (H1/H2 with two), an ✈ airport marker, and dashed transfer lines; each day's route runs hotel → stops → hotel. The airport only comes into view when day 1 or the last day is selected.
- **Budget allocation gauge** — a radial breakdown of lodging / transfers / food / fun vs. reserve; turns red when over budget.
- **Mission timeline** — drag the scrubber to fly the camera along the route stop by stop.
- **Live route animation** — press **Play route** and a marker travels the selected day's path while the trail draws behind it.
- **Budget simulator** — a "what-if" slider. As you tighten the budget, the plan live-drops its most expensive non-essential stops (food and lodging are kept, and every day keeps at least one stop). **Apply** persists the trimmed plan via the validated itinerary endpoint; **A/B** opens a side-by-side comparison of the current vs. simulated plan (cost delta + removed places).
- **Drag & drop editing** — reorder or remove stops in the itinerary drawer; times recalculate automatically. An edit is never blocked, but if day 1 no longer fits after the landing or the last day runs past the time to leave for the airport, that day shows a warning.
- **Read-only share** — the owner mints a token; anyone with `/?share=TOKEN` gets a view-only replay (no auth, no editing).

The budget simulator and A/B comparison never invent new places — they only trim from the already-approved itinerary, so applying a variant reuses the same server-side validation as manual drag & drop.

## API

- `POST /api/trips` — store a new trip request (daily quotas apply)
- `GET /api/trips/{id}/stream` — SSE: the first stream starts the agents; all streams receive messages in real time
- `GET /api/trips/{id}` — trip + all messages + final itinerary
- `PATCH /api/trips/{id}/itinerary` — reorder/remove existing stops (deterministic reschedule, no LLM); used by drag & drop and the budget simulator's **Apply**
- `POST /api/trips/{id}/share` — mint (or return) a read-only share token for the owner
- `DELETE /api/trips/{id}/share` — turn the share link off; sharing again makes a new link
- `GET /api/trips/shared/{token}` — public read-only trip view (no auth, IP rate-limited)
- `GET /api/rates?base=...` — public currency rates for the share view
- `GET /api/health` (also `/health`), `GET /debug/llm` (debug only) — service checks

## Project structure

```
backend/app/
├── agents/          # interest, budget, logistics, planner; bases (hotels, arrival/departure days)
├── llm/             # call_llm() + fallback, prompts and message templates
├── services/        # geocoding, POI, places (airport, hotels), weather, rates (cache + rate limit)
├── routers/         # trips API + SSE, auth, rates
├── orchestrator.py  # negotiation loop
├── ratelimit.py     # database-backed rate limits + daily trip caps
└── auth.py          # JWT auth
frontend/src/
├── components/
│   ├── hud/         # DayFilterHud, BudgetGauge, BudgetSlider, ABCompare,
│   │                #   TimelineScrubber, ItineraryDrawer
│   ├── warroom/     # live agent negotiation panels
│   ├── MapView.tsx  # Leaflet map + route animation (RoutePlayer)
│   └── MapCanvas.tsx# map + HUD orchestration
├── lib/             # budget.ts (allocation), optimize.ts (budget simulator), lodging.ts (hotel bases)
├── i18n.ts          # EN/AZ translations
└── api.ts           # fetch + EventSource (VITE_API_URL for a separate API origin)
```

## License

Educational project (Div Academy AI Engineering capstone).
