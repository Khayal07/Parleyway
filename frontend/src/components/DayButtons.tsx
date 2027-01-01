import { useT } from "../i18n";
import { dayColor } from "../lib/dayColors";
import type { ItineraryDay } from "../types";

interface Props {
  days: ItineraryDay[];
  selectedDay: number; // 0 = all days
  onSelectDay: (day: number) => void;
  className: string;
  buttonClass: string;
}

// Gün filtri: xəritənin üstündə və marşrut siyahısında eynidir
export default function DayButtons({ days, selectedDay, onSelectDay, className, buttonClass }: Props) {
  const t = useT();
  const dayButton = (day: number, label: string, color?: string) => {
    const active = selectedDay === day;
    return (
      <button
        key={day}
        aria-pressed={active}
        onClick={() => onSelectDay(day)}
        className={`rounded-md py-1 font-mono transition-colors ${buttonClass} ${
          active ? "bg-ink text-white" : "text-muted hover:text-ink"
        }`}
        style={active ? { background: color } : undefined}
      >
        {label}
      </button>
    );
  };

  return (
    <div role="group" aria-label={t.days} className={`flex flex-wrap ${className}`}>
      {dayButton(0, t.all)}
      {days.map((d) => dayButton(d.day, `${t.day} ${d.day}`, dayColor(d.day)))}
    </div>
  );
}
