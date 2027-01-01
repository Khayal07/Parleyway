import { useSyncExternalStore } from "react";

const QUERY = "(max-width: 840px)"; // the same width as in styles/phone.css

function subscribe(onChange: () => void) {
  const media = window.matchMedia(QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/** True on a phone or a tablet held upright, where the panels come up from below. */
export const useNarrow = () => useSyncExternalStore(subscribe, () => window.matchMedia(QUERY).matches);
