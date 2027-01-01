import { useMemo, useState } from "react";
import { patchItinerary } from "../api";
import { budgetFromItinerary } from "../lib/budget";
import { optimizeForBudget } from "../lib/optimize";
import type { Itinerary, Trip } from "../types";
import { useFlash } from "./useFlash";

/** The budget simulator: what the plan looks like with a smaller budget (no LLM involved). */
export function useBudgetSim(
  trip: Trip,
  itinerary: Itinerary | null,
  onItineraryChange: (it: Itinerary) => void,
  onError: (e: unknown) => void,
) {
  const [target, setTarget] = useState<number | null>(null); // null: the simulator is closed
  const [comparing, setComparing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applied, flashApplied] = useFlash();

  // Sürgü sərhədləri əsl plana görə sabit qalır (preview-a görə sürüşməsin)
  const range = useMemo(() => {
    if (!itinerary) return null;
    // Rounded up: a few cents below the price of the plan would already take a stop out
    const start = Math.ceil(budgetFromItinerary(itinerary, trip).spent);
    // The cheapest plan there is: hotels, transfers, food and must-visit places always stay
    const cheapest = optimizeForBudget(itinerary, trip, 0).itinerary;
    const min = Math.ceil(budgetFromItinerary(cheapest, trip).spent);
    return { min, max: Math.max(trip.budget, start), start };
  }, [itinerary, trip]);

  const preview = useMemo(
    () => (target != null && itinerary ? optimizeForBudget(itinerary, trip, target) : null),
    [target, itinerary, trip],
  );

  const close = () => {
    setTarget(null);
    setComparing(false);
  };

  const apply = async () => {
    if (!preview?.changed) return;
    setApplying(true);
    try {
      const days = preview.itinerary.days.map((d) => ({ day: d.day, items: d.items.map((i) => i.name) }));
      onItineraryChange(await patchItinerary(trip.id, days));
      close();
      flashApplied();
    } catch (e) {
      onError(e);
    } finally {
      setApplying(false);
    }
  };

  return {
    /** False when no place could be left out. */
    useful: range != null && range.min < range.start,
    target,
    setTarget,
    open: () => range && setTarget(range.start),
    close,
    range,
    preview,
    comparing,
    setComparing,
    apply,
    applying,
    applied,
  };
}
