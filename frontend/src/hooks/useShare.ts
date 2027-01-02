import { useState } from "react";
import { shareTrip, unshareTrip } from "../api";
import { useT } from "../i18n";
import type { Trip } from "../types";
import { useFlash } from "./useFlash";

/** The public link of a trip: on, copied, and off again. */
export function useShare(trip: Trip, onSuccess: () => void, onError: (e: unknown) => void) {
  const t = useT();
  const [shared, setShared] = useState(Boolean(trip.shared));
  const [copied, flashCopied] = useFlash();
  const [unshared, flashUnshared] = useFlash();

  const share = async () => {
    try {
      const { token } = await shareTrip(trip.id);
      onSuccess();
      setShared(true);
      const url = `${window.location.origin}/?share=${token}`;
      try {
        await navigator.clipboard.writeText(url);
        flashCopied();
      } catch {
        window.prompt(t.share, url); // the browser does not allow copying: the user can do it by hand
      }
    } catch (e) {
      onError(e);
    }
  };

  const unshare = async () => {
    try {
      await unshareTrip(trip.id);
      onSuccess();
      setShared(false);
      flashUnshared();
    } catch (e) {
      onError(e);
    }
  };

  return { shared, copied, unshared, share, unshare };
}

export type Share = ReturnType<typeof useShare>;
