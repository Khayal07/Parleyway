import type { ItineraryDay } from "./types";

/** WMO hava kodu → emoji (Open-Meteo weather_code). */
function weatherEmoji(code: number): string {
  if (code <= 1) return "☀️";
  if (code <= 3) return "⛅";
  if (code <= 48) return "🌫️";
  if (code <= 57) return "🌦️";
  if (code <= 67) return "🌧️";
  if (code <= 77) return "🌨️";
  if (code <= 82) return "🌧️";
  if (code <= 86) return "🌨️";
  return "⛈️";
}

/** "⛅ 18°/9°", or only the sign when the forecast has no temperatures. */
export function weatherText({ code, t_max, t_min }: NonNullable<ItineraryDay["weather"]>): string {
  const sign = weatherEmoji(code);
  return t_max == null || t_min == null ? sign : `${sign} ${t_max}°/${t_min}°`;
}
