import type { Translation } from "../i18n";
import type { Trip } from "../types";
import { dayColor } from "./dayColors";

// "01 Dec → 03 Dec" in the interface language. With our own month names: Chrome has none for
// Azerbaijani and would write "M12 01"
export function tripDates(trip: Trip, t: Translation): string {
  const short = (iso: string) => {
    const [, month, day] = iso.split("-");
    return `${day} ${t.months[Number(month) - 1]}`;
  };
  return `${short(trip.start_date)} → ${short(trip.end_date)}`;
}

// "310 / 500 USD", or "— / 500 USD" while there is no finished plan
export function tripCost(trip: Trip): string {
  const spent = trip.total_cost != null ? String(Math.round(trip.total_cost)) : "—";
  return `${spent} / ${Math.round(trip.budget)} ${trip.currency}`;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

// A decorative route squiggle for a trip card, stable per trip id (not the real route)
export function tripSketch(trip: Trip) {
  const h = hash(trip.id);
  const n = (shift: number, min: number, span: number) => min + ((h >>> shift) % span);
  const x1 = n(0, 30, 50);
  const y1 = n(3, 40, 40);
  const x2 = n(6, 250, 40);
  const y2 = n(9, 30, 40);
  const c1 = n(12, 20, 50);
  const c2 = n(16, 50, 40);
  const mid = n(20, 140, 50);
  const path = `M${x1} ${y1} C ${x1 + 50} ${c1}, ${mid - 30} ${c2}, ${mid} ${(y1 + y2) / 2} S ${x2 - 30} ${c1 + 10}, ${x2} ${y2}`;
  const color = trip.status === "done" ? dayColor(h + 1) : "#b3bac7";
  return { path, color, x1, y1, x2, y2 };
}

export const STATUS_CHIP: Record<string, string> = {
  done: "bg-ok/15 text-ok",
  failed: "bg-alert/15 text-alert",
  planning: "bg-primary/15 text-primary-deep",
  pending: "bg-primary/15 text-primary-deep",
};
