# Deploy to Vercel

The repo deploys as **two Vercel projects** from the same GitHub repository, plus a Neon database.

## 1. API project (`backend/`)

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

## 2. Web project (`frontend/`)

1. Import the same repo again. **Root Directory:** `frontend` (Vite preset).
2. **Environment Variable:** `VITE_API_URL` = the API URL from step 1, e.g. `https://parleyway-api.vercel.app`.
3. Deploy, then put the final frontend URL into the API's `CORS_ORIGINS` and redeploy the API.

## How it runs on serverless

Vercel functions share no memory and may stop once a response is sent, so the runtime is built for that:

- `POST /api/trips` only stores the request. The first `GET /api/trips/{id}/stream` atomically
  claims the trip and runs the agents **inside that streaming request** (well under the 300 s limit).
- Every agent step is written to Postgres; streams read progress from the database, so a reconnect
  that lands on another instance still sees everything.
- If the browser disconnects mid-run, the response stays open on the server until the plan is finished (at most 240 s),
  so the trip is there when the user comes back. A run whose instance died is detected and marked `failed`.
- Rate limits and cost caps live in Postgres too (see [Security and cost guards](CONFIGURATION.md#security-and-cost-guards)), so they hold across instances.
