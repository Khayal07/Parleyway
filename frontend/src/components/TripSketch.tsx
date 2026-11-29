import { tripSketch } from "../lib/tripSummary";
import type { Trip } from "../types";

// Small poster-style route doodle used on trip cards
export default function TripSketch({ trip }: { trip: Trip }) {
  const s = tripSketch(trip);
  return (
    <svg viewBox="0 0 320 110" className="block h-auto w-full border-b border-ink bg-paper-2" aria-hidden>
      <path d="M0 86 C 70 70, 120 98, 190 82 S 280 64, 320 76 L320 110 L0 110 Z" fill="#cfdbe6" />
      <path d={s.path} fill="none" stroke={s.color} strokeWidth="3" strokeDasharray="7 5" strokeLinecap="round" />
      <circle cx={s.x1} cy={s.y1} r="7" fill={s.color} />
      <circle cx={s.x2} cy={s.y2} r="7" fill={s.color} />
    </svg>
  );
}
