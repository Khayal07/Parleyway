import type { Itinerary, Trip } from "../types";
import type { LiveProposal } from "../hooks/useLivePoints";
import { lodgingParts } from "./lodging";

export interface BudgetAllocation {
  lodging: number;
  transfers: number; // airport / hotel-change taxis (estimates)
  food: number;
  fun: number;
  reserve: number; // büdcə − xərclənən (mənfi = aşılıb)
  spent: number;
  budget: number;
  over: boolean;
}

// est_cost adambaşınadır: cəm = Σ(items)×nəfər + otel + transferlər (backend budget agenti ilə eyni düstur)
function allocate(
  items: { category: string; est_cost: number }[],
  travelers: number,
  lodging: number,
  budget: number,
  transfers = 0,
): BudgetAllocation {
  let food = 0;
  let fun = 0;
  for (const it of items) {
    if (it.category === "food") food += it.est_cost;
    else fun += it.est_cost;
  }
  food = Math.round(food * travelers);
  fun = Math.round(fun * travelers);
  const spent = lodging + transfers + food + fun;
  return {
    lodging,
    transfers,
    food,
    fun,
    reserve: budget - spent,
    spent,
    budget,
    over: spent > budget,
  };
}

export function budgetFromItinerary(itinerary: Itinerary, trip: Trip): BudgetAllocation {
  const parts = lodgingParts(itinerary.lodging);
  return allocate(
    itinerary.days.flatMap((d) => d.items),
    trip.travelers,
    parts.stays,
    trip.budget,
    parts.transfers,
  );
}

// Live estimate from the last proposal while the agents negotiate
export function budgetFromLive(live: LiveProposal, trip: Trip): BudgetAllocation {
  return allocate(live.points, trip.travelers, live.lodging, trip.budget);
}
