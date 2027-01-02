# How it works

The rules behind a plan, in the order they are used.

## The negotiation

1. **Interest Agent** proposes real places/activities matching your interests (LLM). In the same call it gives ideas for the
   evenings, picks three real hotels under a price limit that code works out from the budget, and estimates a taxi fare per km
2. Code picks the **hotel base(s)** and the airport, and keeps the arrival and departure days light (see [below](#hotels-arrival-and-departure))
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
  A **second** base is used only when the stops form two clusters more than **10 km** apart *and* each
  stay gets at least **2 nights** (so only on trips of 5+ days); never more than two. Days are then
  grouped per base (the base nearer the airport last) and the move happens on the morning of the first
  day of the second base (check-out, transfer, bag drop / check-in). Every day starts and ends at its hotel.
- **Hotel price.** The limit per night is what the budget leaves after the transfers and a share for places and food. A price
  the agent has named for a hotel stays: the same hotel never gets cheaper, only another one can.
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
The design rules are in [DESIGN.md](../DESIGN.md).

## Try it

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
