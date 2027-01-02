# Design

Visual system for Parleyway's frontend (Vite 6, React 19, Tailwind 4). Tokens live in `frontend/src/styles/tokens.css`, the other styles beside it, all imported by `frontend/src/index.css`.

## Direction: the city is the screen

Every screen stands over a city. The trip is drawn in it as a red thread between columns, in the light of the real sun at that hour, and a few pieces of glass float above it. There is no map in a box and no page background: what is behind the glass is the place the trip goes to.

Six rules hold on every screen:

1. **One thing first.** One very large element per screen: the clock on a day of the plan, the money while the agents talk and in the view of all days, the city on the form and in My trips, the headline on the landing page.
2. **8-point grid.** All spacing in steps of 8; 4 only inside small controls.
3. **Five sizes.** 14, 16, 20, 32 and one very large (128; 96 on small laptops; 64 on phones). Units are smaller and lighter than their number.
4. **Edge to edge.** The city fills the window.
5. **Glass only where something floats.** Never glass inside glass.
6. **Light tells the time.** Day, sunset and night come from the height of the sun.

## Colour

| Token | Day | Night | Role |
|---|---|---|---|
| `--g-ink` | `rgb(11 32 48)` | `rgb(240 244 250)` | all text |
| `--soft` | ink at 82% | same | second line of a row, hints |
| `--line` | ink at 14% | same | thin rules |
| `--red` | `rgb(190 34 24)` | `rgb(200 40 30)` | the main button, the chosen stop (white letters) |
| `--thread` | `rgb(196 38 27)` | `rgb(255 122 102)` | the route in the list |
| `--navy` | `rgb(16 32 48)` | same | an objection, a notice |
| `--stripes` | navy and white | same | an objection: too expensive, over budget |
| `--sky`, `--haze`, `--ground` | from the sun | from the sun | behind the city, and the veil under the big words |

Red is the trip and the one main action. Navy stripes mean "no". Nothing else has a colour of its own: agents are told apart by name and icon, days by what is faint and what is not. State is never shown by colour alone.

`lib/daylight.ts` sets the three sky colours and the class `night` on `<html>` from the height of the sun over that city at that minute.

## Type

**Commissioner** (SIL OFL 1.1, self-hosted, `frontend/src/assets/fonts`), one family for everything, with the letters of Azerbaijani. Numbers in columns use tabular figures. Sentence case everywhere; no small capitals, no labels above headings.

## Glass

`components/Glass.tsx` + `styles/glass.css` + `lib/glass.ts`.

- A **control** (`.glass`) is clear: 62% tint. A **panel with text** (`.glass--read`) is denser: 76% by day, 78% by night, so its text passes WCAG AA over white roofs and over dark water.
- Blur 12px, saturation 1.5, a 1.25px edge that is brightest towards the light.
- In Chromium an SVG filter also bends what is behind the edge. Other browsers, phones with few cores and big panels on phones get the blur only. Without `backdrop-filter`, or with reduced transparency or more contrast asked for, panels are solid.
- Buttons answer to a press: they swell a little, light gathers under the finger, and they stretch after a drag.
- Inside a panel, controls are `.in-glass`: a plain tint, no second blur.

## The city (`frontend/src/scene`)

MapLibre GL with OpenFreeMap vector tiles (no key), and a layer of our own that draws houses, trees, columns and the thread with shadows from the real sun.

- It works for any place. Where the map data has no houses or no heights, the streets, water and parks still carry the picture.
- The thread follows the streets of the map where it can; otherwise it is a straight dashed line. Airport transfers are dashed.
- **Columns** are the stops. While the agents argue, the height is the price per person, and a striped part is what is over the limit. In the plan the chosen stop is tall, the others are low, other days are faint. The hotel is white. The evening stop is a column like the others: choosing it turns the city to night, because the light follows the clock. In the list it has a small moon.
- **Labels** never cover a panel, a big word (`data-avoid`), another label or another column. One that finds no place is left out; the list beside the map has every stop.
- The credit is one line of 11px at the bottom left, always visible.

**Only where needed.** The city code (about 276 kB gzip, plus the map worker) loads only for the landing page and for a trip. The form, My trips and a dead share link use a still picture of the city.

**When there is no 3D.** No WebGL 2, data saver, or a device that draws it too slowly: trips get a flat OpenStreetMap map (Leaflet) with the same route, labels and light; the landing page gets the still picture. Nothing is drawn while nothing moves.

## Screens

- **Landing**: headline, one button, and a card with a real run of the app (`frontend/src/sample`): first idea against agreed plan. "Watch them argue" replays it.
- **Form**: the city is typed in the largest size, the rest is a panel on the right.
- **Negotiation**: the price and its bar against the budget on the left, the talk on the right.
- **Plan**: the clock on the left, the timetable on the right, the day as a bar of light at the bottom. Dragging the bar moves the time, the camera and the sun. In the view of all days the clock gives way to the money that is left.
- **My trips**: the next trip large, all trips in the panel.
- **Shared trip**: the plan without editing. A link that was turned off says so and offers a trip of one's own.
- **Empty and error states** keep the same picture, say what happened and offer the next step.

**In between (841 to 1060px).** The links of the top line fold into one button, so that they never reach the panel.

**Phone (up to 840px).** The panel becomes a sheet with three stops, dragged by its handle; its button opens and closes it without dragging; the menu folds into one button. The sheet and the playing clock avoid styling or drawing the whole page again on each frame.

## Motion

Motion shows a change of place, time or state: the camera flies to the chosen stop, columns grow, numbers count, the landing page turns from first idea to agreed plan once. With `prefers-reduced-motion` the camera jumps, numbers change at once, the landing page does not turn on its own, and the route plays stop by stop.

## Accessibility

AA contrast of text over the real picture behind it, by day, sunset and night, on phone and desktop. Visible focus. Every control works with the keyboard, also the bar of the day, the sheet and moving a stop. The map is never the only source: everything on it is also in the list.

## Print

`@media print` hides the screen (`.app-screen`) and shows `PrintableItinerary` in plain black on white with the map credit.

## Errors

The API returns short codes as `detail` (`email_taken`, `trip_quota_user`, `planning_failed`, …). The UI translates them with `t.apiErrors`, so every message follows the selected language.
