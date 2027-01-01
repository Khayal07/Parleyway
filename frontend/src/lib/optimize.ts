import type { Itinerary, ItineraryItem, Trip } from "../types";
import { budgetFromItinerary } from "./budget";

interface OptimizeResult {
  itinerary: Itinerary;
  removed: string[]; // çıxarılan yerlərin adları (baha → ucuz sırası)
  changed: boolean;
}

// est_cost adambaşınadır → cəmi backend budget agenti ilə eyni düsturla hesablanır
function totalCost(days: Itinerary["days"], travelers: number, lodging: number): number {
  const activities = days.reduce(
    (sum, d) => sum + d.items.reduce((s, i) => s + i.est_cost, 0),
    0,
  );
  return Math.round(activities * travelers + lodging);
}

// "Çemberlitaş Sütunu" → " cemberlitas sutunu " (the spaces keep a match to whole words)
function plainName(name: string): string {
  const letters = name.toLowerCase().replaceAll("ı", "i").normalize("NFKD").replace(/\p{M}/gu, "");
  return ` ${letters.replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
}

/** A place the user asked for. Plans made before stops carried that mark are matched by name,
 * the same way the backend does it. */
function isMustVisit(item: ItineraryItem, trip: Trip): boolean {
  if (item.must_visit) return true;
  const name = plainName(item.name);
  return (trip.must_visit ?? []).some((wanted) => {
    const other = plainName(wanted);
    return !!other.trim() && (name.includes(other) || other.includes(name));
  });
}

// Deterministik "nə olardı" simulyasiyası: hədəf büdcəyə sığmaq üçün ən baha
// qeyri-yemək item-larını (əyləncə/attraksion) bir-bir atır. Hər gündə ən azı
// bir yer saxlanır; yemək, otel və istifadəçinin mütləq istədiyi yerlər toxunulmazdır.
// LLM çağırışı YOXDUR.
export function optimizeForBudget(
  itinerary: Itinerary,
  trip: Trip,
  targetBudget: number,
): OptimizeResult {
  const lodging = itinerary.lodging?.total ?? 0;

  if (budgetFromItinerary(itinerary, trip).spent <= targetBudget) {
    return { itinerary, removed: [], changed: false };
  }

  // İşlək kopya — orijinala toxunmadan item-ları çıxarırıq
  const days = itinerary.days.map((d) => ({ ...d, items: [...d.items] }));
  const working: Itinerary = { ...itinerary, days };
  const removed: string[] = [];

  while (budgetFromItinerary(working, trip).spent > targetBudget) {
    // Ən baha çıxarıla bilən item-i tap (gündə ən azı 1 yer qalmalı)
    let best: { items: ItineraryItem[]; item: ItineraryItem } | null = null;
    for (const d of days) {
      if (d.items.length <= 1) continue;
      for (const it of d.items) {
        // A free place saves nothing
        if (it.est_cost <= 0 || it.category === "food" || isMustVisit(it, trip)) continue;
        if (!best || it.est_cost > best.item.est_cost) best = { items: d.items, item: it };
      }
    }
    if (!best) break; // daha çıxarıla bilən yer qalmadı
    best.items.splice(best.items.indexOf(best.item), 1);
    removed.push(best.item.name);
  }

  working.total_cost = totalCost(days, trip.travelers, lodging);
  return { itinerary: working, removed, changed: removed.length > 0 };
}
