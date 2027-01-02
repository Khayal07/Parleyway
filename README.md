# Parleyway

Four AI agents argue about the places, the money and the hours until your city trip fits the budget. You watch them do it
live, over a 3D view of the city, and get a timed plan for every day.

*Parley* is a negotiation between two sides, *way* is the route they agree on. Built as the capstone project of the
Div Academy AI Engineering course.

**Live:** [parleyway.vercel.app](https://parleyway.vercel.app). No account is needed for
[a recorded run](https://parleyway.vercel.app/?sample).

![The agents argue about a trip to Istanbul: striped columns on the map are places that cost too much](docs/images/negotiation.jpg)

![The finished plan for Rome in the evening: the route on the 3D map and the timetable of the day](docs/images/plan.jpg)

## How it works

1. You give a city, dates (up to 7 days), a budget, the group size and your interests.
2. The **Interest** agent proposes real places, hotels under a price limit, and something for the evenings.
3. The **Budget** agent adds everything up and objects to a hotel or a place that costs too much.
4. The **Logistics** agent checks that every day fits: the way between the stops, flights, and the way back to the hotel.
5. The Interest agent offers other places, for at most two rounds. If there is still no deal, code leaves stops out and
   says which ones.
6. The **Planner** writes the timetable. You can move or remove stops, try a cheaper version, print it or share a link.

The language model only proposes and talks. Costs, distances, times and your must-visit places are checked in code, and a
plan that is over budget is never called approved. Hotel and taxi prices are estimates.

The interface is in English and Azerbaijani.

## Stack

- **Backend:** FastAPI (Python 3.12), SQLAlchemy, PostgreSQL 16, live updates over SSE
- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS 4
- **Map:** MapLibre GL with OpenFreeMap tiles for the 3D city, Leaflet where 3D is not possible
- **Language model:** OpenAI `gpt-6-luna`, with free OpenRouter models as the fallback
- **Data:** OpenStreetMap (Nominatim), Geoapify, Open-Meteo, ExchangeRate-API, Wikipedia
- **Hosting:** Vercel and Neon Postgres

## Run locally

You need Docker and an OpenAI or OpenRouter API key.

```bash
git clone https://github.com/Khayal07/Parleyway.git
cd Parleyway
cp .env.example .env
# fill in OPENAI_API_KEY, OPENROUTER_API_KEY and a JWT_SECRET of your own in .env
docker compose up --build
```

Then open: **http://localhost:8000**

Backend API docs: http://localhost:8001/docs (only with `DEBUG_ENDPOINTS=true`; port 8001 answers on this machine only)

To run your own copy online, see [Deploy to Vercel](docs/DEPLOY.md).

## More

- [How it works in detail](docs/HOW_IT_WORKS.md): hotels, flights, evenings, the trip screen
- [Configuration and security](docs/CONFIGURATION.md): the `.env` settings, limits and cost guards
- [Development](docs/DEVELOPMENT.md): tests, API, project structure
- [Design](DESIGN.md): the rules of the interface

## Credits

Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, tiles by
[OpenFreeMap](https://openfreemap.org) in the [OpenMapTiles](https://openmaptiles.org) schema. Places powered by
[Geoapify](https://www.geoapify.com/), weather by [Open-Meteo](https://open-meteo.com/)
([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), [rates by ExchangeRate-API](https://www.exchangerate-api.com).
The font is Commissioner, under the [SIL Open Font License 1.1](frontend/src/assets/fonts/Commissioner-OFL.txt).

## License

© 2026 Khayal Ismayilzada. All rights reserved. The code is public for viewing only; please ask before using it.
