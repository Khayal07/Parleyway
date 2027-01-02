# Development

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

- `POST /api/auth/register`, `POST /api/auth/login` — both answer with a session token
- `GET /api/trips` — the trips of the signed-in user
- `POST /api/trips` — store a new trip request (daily quotas apply)
- `POST /api/trips/{id}/stream-ticket` — a 10-minute ticket that opens the stream of this trip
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
frontend/tools/      # licenses.js: collects the licences of the libraries into dist/licenses.txt
```
