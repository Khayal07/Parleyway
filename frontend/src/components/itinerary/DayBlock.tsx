import { useDroppable } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useT } from "../../i18n";
import { dayColor } from "../../lib/dayColors";
import { EVENT_ICONS, eventText, fill, placeLabel, stayForDay, transferText } from "../../lib/lodging";
import type { DayEvent, ItineraryDay, ItineraryItem, Lodging } from "../../types";
import { weatherText } from "../../weather";
import StopRow, { stopId } from "./StopRow";

// The fixed steps of a day (transfer, check-in, ...): not draggable, aligned with the stop rows
function EventRows({ events, currency, className }: { events: DayEvent[]; currency: string; className: string }) {
  const t = useT();
  if (events.length === 0) return null;
  return (
    <ul className={`space-y-1.5 ${className}`}>
      {events.map((event, k) => {
        const detail = transferText(event, t, currency);
        return (
          <li key={k} className="-mx-1.5 flex items-start gap-3 px-1.5 text-xs text-muted">
            <span className="w-5 text-right" aria-hidden="true">{EVENT_ICONS[event.kind]}</span>
            <span className="w-12 font-mono">
              {event.time}
              {event.previous_day && (
                <strong className="block text-[10px] font-semibold leading-tight text-ink"> {t.previousDay}</strong>
              )}
            </span>
            <span className="min-w-0 flex-1">
              {eventText(event, t)}
              {detail && <span className="block font-mono text-[11px]">{detail}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

interface Props {
  day: ItineraryDay;
  lodging: Lodging | null | undefined;
  currency: string;
  editable: boolean;
  saving: boolean;
  canDelete: boolean;
  onDelete: (name: string) => void;
  onFocusItem?: (day: number, item: ItineraryItem) => void;
}

export default function DayBlock({
  day: d,
  lodging,
  currency,
  editable,
  saving,
  canDelete,
  onDelete,
  onFocusItem,
}: Props) {
  const t = useT();
  const empty = d.items.length === 0;
  // A stop is dropped on another stop; a day without stops takes it as a whole
  const { setNodeRef, isOver } = useDroppable({ id: stopId(d.day), disabled: !empty });
  const stay = stayForDay(lodging, d.day);
  const hotel = placeLabel(stay?.name, "hotel", t);
  const events = (at: DayEvent["at"]) => (d.events ?? []).filter((e) => e.at === at);

  return (
    <div ref={setNodeRef} className={`px-4 py-3 ${isOver ? "bg-surface" : ""}`}>
      <h3 className="mb-2 flex items-baseline gap-2 font-semibold">
        <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: dayColor(d.day) }} />
        {t.day} {d.day}
        <span className="font-mono text-xs font-normal text-muted">{d.date}</span>
        {stay && (
          <span
            className="min-w-0 truncate text-xs font-normal text-muted"
            title={fill(t.lodgingUi.stayAt, { hotel })}
          >
            ⌂ {hotel}
          </span>
        )}
        {d.weather && (
          <span className="ml-auto font-mono text-xs font-normal text-muted">{weatherText(d.weather)}</span>
        )}
      </h3>
      {d.warning && (
        <p
          role="status"
          className="mb-2 rounded-md border border-alert/40 bg-alert/5 px-2.5 py-1.5 text-xs text-alert"
        >
          <span aria-hidden="true">⚠ </span>
          {t.lodgingUi.warnings[d.warning]}
        </p>
      )}
      <EventRows events={events("start")} currency={currency} className="mb-2" />
      {empty && <p className="text-xs text-muted">{t.noStops}</p>}
      <SortableContext items={d.items.map((i) => stopId(d.day, i.name))} strategy={verticalListSortingStrategy}>
        <ol className="space-y-2">
          {d.items.map((i, idx) => (
            <StopRow
              key={i.name}
              item={i}
              idx={idx}
              day={d.day}
              currency={currency}
              editable={editable}
              saving={saving}
              canDelete={canDelete}
              onDelete={() => onDelete(i.name)}
              onFocus={onFocusItem && i.lat != null && i.lon != null ? () => onFocusItem(d.day, i) : undefined}
            />
          ))}
        </ol>
      </SortableContext>
      <EventRows events={events("end")} currency={currency} className="mt-2" />
    </div>
  );
}
