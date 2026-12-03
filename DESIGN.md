# Design

Visual system for Parleyway's frontend (Vite 6 + React 19 + Tailwind v4, tokens live in `frontend/src/index.css` `@theme`; there is no tailwind.config). Animation via the `motion` package (`motion/react`) and CSS keyframes.

## Direction — "Atlas Bureau"

Mid-century airline route map: white paper, ochre sun, ink-blue routes, precise mono timetables. Light theme — chosen for projector demos and itinerary legibility. Color strategy: **Committed** — ochre carries identity (markers, gauge, selection, primary actions); ink-blue is the secondary role (route lines, links, stream thread).

## Palette (OKLCH only)

| Token | Value | Role |
|---|---|---|
| `--color-bg` | `oklch(1 0 0)` | body background — pure white, never tinted |
| `--color-surface` | `oklch(0.965 0.006 260)` | panels, cards, sidebars |
| `--color-surface-2` | `oklch(0.93 0.01 260)` | nested/hover surfaces |
| `--color-line` | `oklch(0.88 0.012 260)` | 1px borders |
| `--color-ink` | `oklch(0.22 0.03 260)` | primary text (≥7:1 on bg) |
| `--color-muted` | `oklch(0.47 0.025 260)` | secondary text (≥4.5:1 on bg) |
| `--color-primary` | `oklch(0.55 0.12 75)` | ochre — primary buttons (white text), selection |
| `--color-primary-bright` | `oklch(0.68 0.13 77)` | ochre for graphics: markers, gauge (3:1 floor) |
| `--color-primary-deep` | `oklch(0.46 0.1 70)` | ochre pressed/hover, small ochre text on white |
| `--color-accent` | `oklch(0.38 0.08 260)` | ink-blue — route lines, links, stream thread |
| `--color-ok` | `oklch(0.52 0.14 152)` | success / approved |
| `--color-alert` | `oklch(0.55 0.2 25)` | error / budget conflict / objection |

Day route colors (`DAY_COLORS` in `MapView.tsx`, shared by HUD chips): `#9a6a10`, `#33568f`, `#7b4bab`, `#1f7a4d`, `#b03052` — dark enough for white text and legible on the light map.

Agent identity colors (dark enough for text on white, distinct hues):
interest `oklch(0.5 0.14 300)` violet · budget `oklch(0.5 0.13 155)` green · logistics `oklch(0.52 0.12 60)` amber-brown · planner `oklch(0.45 0.09 250)` blue · system `oklch(0.47 0.025 260)` (= muted).

Text on saturated mid-luminance fills (primary buttons, agent pills) is white per Helmholtz-Kohlrausch; dark text only on pale (`L > 0.85`) or neutral fills.

## Typography

- Display: **Space Grotesk** 500–600 — logo, landing headlines, city names, brand moments (≥20px). Never in labels, buttons or data.
- UI/body: **Inter** 400/500/600 — everything else.
- Data: **IBM Plex Mono** 400/500 — dates, prices, coordinates, timetable rows, log timestamps.
- Fixed rem scale, ratio ~1.2: 12 / 13 / 14 (base) / 17 / 20 / 24 / 34px equivalents. No fluid clamp headings in app UI.

## Surfaces & depth

Solid panels: `bg-surface` + 1px `line` border + small shadow (`0 1px 2px oklch(0.22 0.03 260 / 0.06), 0 4px 12px / 0.04`). No glassmorphism, no glow shadows, no gradient backgrounds. Map HUD panels use near-opaque white (`oklch(1 0 0 / 0.94)`) so the map reads through the gaps, not through the panel.

## Motion

150–250 ms, `ease-out` (quart-like curves). Motion states: agent thinking (soft dot pulse), objection (border emphasis, no flashing loop), marker landing (geo-drop, ~300 ms), route drawing (dash draw-on while streaming only), typewriter caret on live stream. No radar sweeps, no sonar rings, no orchestrated page-load choreography. Every animation has a `prefers-reduced-motion: reduce` fallback (instant/crossfade); `useReducedMotion` guards JS-driven motion.

## Map

OpenStreetMap standard tiles, slightly desaturated in CSS (`.map-tiles`) so route colours lead. Markers are `L.divIcon` HTML (react-leaflet v5 renders children only in popups): ochre pin with white numeral, selected-day pins full-strength, other days faded. Route polyline in accent ink-blue. Hotel bases are square accent (ink-blue) tiles with a white mono "H" ("H1"/"H2" when there are two), faded grey outside their nights; the airport is a round ink badge with ✈. Each day's line runs hotel → stops → hotel; airport and hotel-change transfers are thin dashed ink lines (`4 6`). The airport joins the camera fit only when its own day (first / last) is selected, so the city stays in view. Leaflet chrome (popups, zoom bar, attribution) overridden to the light palette in `index.css`.

## Components

Single control vocabulary everywhere: 8px-radius inputs and buttons, visible focus ring (`2px` accent outline, offset 2), complete hover/focus/active/disabled states. Primary action = ochre filled with white text; secondary = white with `line` border; destructive/objection = alert. Status pills: agent color dot + mono label. Empty states explain the interface; loading uses skeletons or the stream itself, not spinners over content.

## Itinerary: bases and fixed steps

Plans with hotel bases show a **Base** block above the days: the "H" tile, a mono `BASE` label, hotel name, then nights, dates and the nightly estimate in mono muted text, every price followed by "est.". The airport line and any assumed flight times sit under it. Inside a day, fixed steps (landing, bag drop / check-in, hotel change, check-out, bag pickup, departure) are muted rows aligned to the stop rows (icon in the number column, time in the time column) with transfer distance / time / estimated cost on a second mono line; they are not draggable. After a drag & drop edit that overloads day 1 or the last day, a small alert-tinted note (`border-alert/40`, `bg-alert/5`, alert text, `role="status"`) sits under that day's header; it is screen-only, not printed. The footer shows hotels (est.) and transfers (est.); the budget gauge has a separate violet transfers slice. Old plans keep the single lodging line.

## Print

`@media print` keeps the screen tree hidden (`.app-screen`) and shows `PrintableItinerary` (`.print-only`) in plain black-on-white with attribution footer. Base lines go under the title; fixed steps are grey rows in each day's table. Unchanged by theme work.

## Landing

Signed-out visitors see `Landing.tsx`: hero (headline, CTAs, a Rome route poster), a four-agent strip, and a scripted sample negotiation. The poster and the negotiation board share one "paper" look: `--color-paper` cream, 1px ink border, hard offset ink shadow (`6px` phone / `8px` desktop). The board plays once when it scrolls into view (IntersectionObserver), one message per second; the side poster's pins turn alert-red while stops break the budget or schedule and the route draws in on the deal. Reduced motion shows the final state. On phones the board's rows become cards (agent · time, status, message). Sign in / sign up open `AuthForm` in a dialog (Esc or backdrop closes it).

## Signed-in screens

The trip form (`PlannerHome.tsx` + `TripForm.tsx`) uses the same ink border and hard offset shadow as the landing posters, with a "mission brief" eyebrow. On `lg` and up a side column shows the four agents on standby (paper card) and the last trip; below `lg` only the form shows. `MyTrips.tsx` is a card grid: each card has a decorative route doodle (`TripSketch.tsx`, stable per trip id, not the real route), city, dates, travelers, spent / budget, stop count and a status chip. The planning screen (stream, map, itinerary) is unchanged.

## Errors

The API returns short error codes as `detail` (`email_taken`, `trip_quota_user`, `planning_failed`, …; validation errors too, via a `RequestValidationError` handler). The UI translates them with `t.apiErrors`, so every message follows the selected language.
