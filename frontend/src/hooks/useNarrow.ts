import { useSyncExternalStore } from "react";

const QUERY = "(max-width: 639px)"; // below Tailwind's `sm`

function subscribe(onChange: () => void) {
  const media = window.matchMedia(QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/** True on a phone, where the itinerary drawer covers the whole map. */
export const useNarrow = () => useSyncExternalStore(subscribe, () => window.matchMedia(QUERY).matches);
