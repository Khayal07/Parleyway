import { useCallback, useSyncExternalStore } from "react";

function useMedia(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}

/** True on a phone or a tablet held upright, where the panels come up from below (the same width as in styles/phone.css). */
export const useNarrow = () => useMedia("(max-width: 840px)");

/** True where the links of the top line do not fit beside the panel. */
export const useShortHeader = () => useMedia("(max-width: 1060px)");
