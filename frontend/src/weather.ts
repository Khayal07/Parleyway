import type { IconName } from "./components/Icon";
import type { Translation } from "./i18n";
import { fill } from "./lib/lodging";
import type { ItineraryDay } from "./types";

type Weather = NonNullable<ItineraryDay["weather"]>;

/** The WMO weather code of Open-Meteo as one of our icons. */
export function weatherIcon({ code }: Weather): IconName {
  if (code <= 1) return "sun";
  if (code <= 3) return "cloud";
  if (code <= 48) return "fog";
  if (code <= 67 || (code >= 80 && code <= 82)) return "rain";
  if (code <= 86) return "snow";
  return "storm";
}

/** "9° to 18°, 40% chance of rain"; a part that the forecast does not have is left out. */
export function weatherText({ t_max, t_min, precip }: Weather, t: Translation): string {
  return [
    t_max != null && t_min != null && fill(t.weather.degrees, { min: t_min, max: t_max }),
    precip != null && fill(t.weather.rain, { n: precip }),
  ]
    .filter(Boolean)
    .join(", ");
}

/** The weather of a day and when its sun sets, whichever of the two the plan has. */
export function skyText({ weather, sunset }: Pick<ItineraryDay, "weather" | "sunset">, t: Translation): string {
  return [weather && weatherText(weather, t), sunset && fill(t.sunset, { time: sunset })].filter(Boolean).join(", ");
}
