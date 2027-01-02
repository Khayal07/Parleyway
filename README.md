# Parleyway — AI agents negotiate your trip

*Parley* (a negotiation between two sides) + *way*: the route is what the agents agree on.

**Live demo:** [parleyway.vercel.app](https://parleyway.vercel.app)

A multi-agent AI system that builds an optimal travel itinerary from your budget, dates, interests and group size. Four agents (Interest, Budget, Logistics, Planner) "talk" to each other to resolve conflicts and shape the final route — the whole negotiation is streamed **live** to the user (SSE), and the trip is drawn over a 3D view of the city.

## How it works

1. **Interest Agent** proposes real places/activities matching your interests (LLM). In the same call it gives ideas for the
   evenings, picks three real hotels under a price limit that code works out from the budget, and estimates a taxi fare per km
2. Code picks the **hotel base(s)** and the airport, and keeps the arrival and departure days light (see below)
3. **Budget Agent** calculates the total cost (stops + every hotel stay + transfers) and objects to the hotel when it takes
   too much, and to the stops that break the budget. Must-visit places and stops that cost next to nothing are left alone
4. **Logistics Agent** checks that each day (hotel → stops → hotel, and the evening with its way there and back) fits that
   day's time window, using OpenStreetMap coordinates
5. When there is an objection, the Interest Agent proposes alternatives, also a cheaper real hotel (max 2 negotiation rounds)
6. If the talks end without a deal, code removes stops until the days and the budget fit, and says which ones.
   A plan that still costs too much (the hotel alone can do that) is called over budget, never approved, and the agents
   name the smallest budget that would work
7. **Planner Agent** turns the result into a timed daily schedule

Costs, distances, times and the must-visit / avoid lists are checked in code. The LLM is only called for proposals and
short "talk" messages: 2 calls when everybody agrees at once, 10 when nobody does (plus a retry if a model returns
broken JSON).

## Hotels, arrival and departure

All of this is deterministic code: no extra LLM calls. It adds one Geoapify call for the airport and one for hotels
(one more per hotel base that lies outside the centre), cached like the POI lookups.

- **Flight times.** The trip form has optional *flight lands* / *flight leaves* times (local, `HH:MM`).
  If they are empty a multi-day trip assumes **10:00** and **20:00**, and the agents' stream says so.
  A one-day trip without times is a plain city day. The real (or assumed) times also go into the
  Interest prompt, e.g. "Day 1: arrival at 10:00, light day; Day 5: at the airport by 17:30".
- **Airport.** The main airport within 60 km of the city, not simply the closest field (Geoapify `airport`).
  None found → no airport transfers.
- **Hotel bases.** By default **one** hotel near the centroid of all stops (at most 5 km away, otherwise the area is shown
  without a hotel name). The agent chooses among real hotels, guest houses and hostels from the map.
- **Hotel price.** The limit per night is what the budget leaves after the transfers and a share for places and food. A price
  the agent has named for a hotel stays: the same hotel never gets cheaper, only another one can.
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

## Evenings

Every full day ends with one light stop after dark. Code picks it from the agent's ideas and from free places on the map
(Geoapify, three more cached calls); places that OpenStreetMap does not know are not used.

- **When.** Around the real sunset of that city and date or later: viewpoints just before it, squares and walks after it,
  dinner from 19:00, a bar from 21:00 with the "nightlife" interest. Before it there is a free break at the hotel of at least
  an hour. 45 to 90 minutes; shorter at a relaxed pace, and half an hour outdoors in rain or strong cold.
- **What.** Close to the hotel or the last stop, free places first, dinner if the day has none. No museums, and no parks that
  close at sunset; a park or a small street with unknown hours only when the agent names it.
- **Money.** Only from what the plan leaves of the budget, otherwise a free place. An evening never pushes a plan over.
- **Which days.** Not after a landing at 18:00 or later and not on the day of the flight home. When a town has nothing
  suitable, the agents say so.

## Stack

- **Backend:** FastAPI (Python 3.12), SQLAlchemy async, SSE streaming
- **DB:** PostgreSQL 16
- **LLM:** OpenAI `gpt-6-luna` (primary) + OpenRouter free models (automatic fallback)
- **Frontend:** React 19 + Vite + Tailwind CSS 4, EN/AZ language switch
- **Map:** MapLibre GL + [OpenFreeMap](https://openfreemap.org) vector tiles (free, no API key) for the 3D city; Leaflet +
  OpenStreetMap tiles as the flat map for devices without WebGL 2
- **Geocoding:** Nominatim (OpenStreetMap) — free, no API key
- **Hosting:** Vercel (frontend + FastAPI as a Vercel Function) and Neon Postgres
- **Local:** Docker Compose, 3 services (db, backend, frontend)

## Run locally

```bash
git clone https://github.com/Khayal07/Parleyway.git
cd Parleyway
cp .env.example .env
# fill in OPENAI_API_KEY, OPENROUTER_API_KEY and a JWT_SECRET of your own in .env
docker compose up --build
```

Then open: **http://localhost:8000**

Backend API docs: http://localhost:8001/docs (only with `DEBUG_ENDPOINTS=true`; port 8001 answers on this machine only)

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
- If the browser disconnects mid-run, the response stays open on the server until the plan is finished (at most 240 s),
  so the trip is there when the user comes back. A run whose instance died is detected and marked `failed`.
- Rate limits and cost caps live in Postgres too (see below), so they hold across instances.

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

### .env parameters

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

## Demo

Try it at [parleyway.vercel.app](https://parleyway.vercel.app) (sign-up takes an email and a password), or run it locally:

No account yet? **Watch them argue** on the landing page (or `/?sample`) replays a real run for Istanbul.

1. Pick a city (e.g. "Rome"), a date range (max 7 days), budget, group size and interests
2. Press **Let them argue**
3. Watch the agents negotiate live: every place is a column as high as its price, and a striped column is one that an
   agent refused. Beside it stands the price of the plan against your budget
4. Press **Open the trip**: a timetable on the right, the city behind it, the hours of the day at the bottom
5. Press **Play route**, drag the bar of the day, or open **Spend less** to explore a cheaper plan
   (see [The trip screen](#the-trip-screen))
6. Switch the interface language (EN/AZ) in the header. Agents reply in the language the trip was started in

## The trip screen

Everything below is plain code with **no extra LLM calls**. Saving an edit and sharing go through the API, the rest runs in the browser:

- **The city.** Works for any place the map knows. The route follows the streets of the map where it can, otherwise it is
  a straight dashed line. The light is that of the real sun in that city at that hour.
- **Day filter.** One day or all of them; the other days turn faint.
- **The bar of the day.** Drag it to fly along the route: the clock, the camera and the daylight move with it.
  **Play route** does it by itself.
- **Hotels and airport.** Each day's route runs hotel → stops → hotel, and out again for the evening, with transfers as dashed lines.
- **Money.** What is left of the budget, and how transfers, hotel, food and places share it.
- **Spend less.** A "what-if" slider: as you lower the price, the plan drops its most expensive non-essential stops
  (food, hotel and must-visit places are kept, and every day keeps at least one stop). **Compare** shows both plans side
  by side, **Apply** saves the cheaper one. It never invents new places.
- **Drag & drop editing.** Reorder or remove stops with the mouse, a long press on a touch screen, or the keyboard; times
  recalculate automatically. An edit is never blocked, but if day 1 no longer fits after the landing or the last day runs
  past the time to leave for the airport, that day shows a warning.
- **Read-only share.** The owner makes a link; anyone with `/?share=TOKEN` sees the plan (no account, no editing) until
  the owner turns the link off.
- **Trip address.** An open trip has its own address (`/?trip=ID`), so reload and back work; only its owner can open it.
- **Weather, currency, print.** The forecast per day, prices in other currencies, and a plain black on white page for paper or PDF.

**Slow or old device?** The 3D code loads only on the landing page and on a trip. Without WebGL 2, with the browser's data
saver, or when the device draws the city too slowly, a trip shows a flat map instead. Reduced motion is respected.
The design rules are in [DESIGN.md](DESIGN.md).

## Tests

```bash
# backend (Python 3.12); SQLite is enough, TEST_POSTGRES_URL adds the tests that need a real Postgres
cd backend && pip install -r requirements-dev.txt && pytest -q
# frontend
cd frontend && npm ci && npm test && npm run build
```

The same steps run on every pull request and every push to `main` (GitHub Actions, with a Postgres service). No test calls a paid API.
`backend/tools/compare_models.py` is separate: it runs five real trips through real models and does cost money.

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
├── agents/          # interest, budget, logistics, planner; bases (hotels, arrival/departure days), evening
├── llm/             # call_llm() + fallback, prompts and message templates
├── services/        # geocoding, POI, places (airport, hotels, evenings), weather, sunset, rates (cache + rate limit)
├── routers/         # trips API + SSE, auth, rates
├── orchestrator.py  # negotiation loop
├── ratelimit.py     # database-backed rate limits + daily trip caps
└── auth.py          # JWT auth
backend/tests/       # pytest
backend/tools/       # compare_models.py
frontend/src/
├── components/
│   ├── home/        # landing, form, My trips, sample run, dead share link
│   ├── trip/        # the trip screen: talk, timetable, bar of the day, money
│   ├── map/         # 3D city, flat map or still picture, whichever the device can show
│   └── Glass.tsx    # the floating panels and buttons
├── scene/           # the 3D city: MapLibre plus our own houses, light, columns and route (loaded on demand)
├── hooks/           # playback, budget simulator, phone sheet, sharing
├── lib/             # daybook.ts (the plan as a timetable), optimize.ts (cheaper plans), lodging.ts, daylight.ts, glass.ts
├── sample/          # the recorded Istanbul run of the landing page
├── styles/          # design tokens and styles
├── __tests__/       # Vitest + Testing Library
├── i18n.ts          # EN/AZ translations
└── api.ts           # fetch + EventSource (VITE_API_URL for a separate API origin)
```

## Map data and font

Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, tiles by
[OpenFreeMap](https://openfreemap.org) in the [OpenMapTiles](https://openmaptiles.org) schema.
The font is Commissioner, under the SIL Open Font License 1.1 (`frontend/src/assets/fonts/Commissioner-OFL.txt`).

## License

Educational project (Div Academy AI Engineering capstone).
