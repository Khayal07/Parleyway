import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type Active,
  type Announcements,
  type DragEndEvent,
  type Over,
} from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useEffect, useRef, useState } from "react";
import { patchItinerary } from "../../api";
import { useT } from "../../i18n";
import { stopPlace, type DayPage, type Moment, type Row } from "../../lib/daybook";
import { fill } from "../../lib/lodging";
import { shortDate } from "../../lib/tripSummary";
import type { Itinerary, ItineraryDay } from "../../types";
import { weatherIcon, weatherText } from "../../weather";
import Icon from "../Icon";
import StopRow, { parseStopId, RowText, stopId } from "./StopRow";

interface Props {
  tripId: string;
  itinerary: Itinerary;
  pages: DayPage[]; // the days to show
  currency: string;
  currentRow: string | undefined;
  editable: boolean;
  onSelect: (to: Moment) => void;
  onChange: (it: Itinerary) => void;
  onError: (e: unknown) => void;
}

/** The stops of every day by name, the way the backend takes an edited plan. */
type Names = Map<number, string[]>;

const without = (names: string[], n: number) => names.filter((_, i) => i !== n);

function moved(names: Names, from: ReturnType<typeof parseStopId>, to: ReturnType<typeof parseStopId>): Names | null {
  const source = names.get(from.day);
  const target = names.get(to.day);
  if (!source || !target) return null;
  const next = new Map(names);
  if (from.day === to.day) return next.set(from.day, arrayMove(source, from.n, to.n));
  const at = Math.max(0, to.n); // a day without stops has no stop to drop on
  next.set(from.day, without(source, from.n));
  return next.set(to.day, [...target.slice(0, at), from.name, ...target.slice(at)]);
}

/** The plan as a list that follows the red line from stop to stop. Stops can be dragged and removed. */
export default function Timetable({ tripId, itinerary, pages, currency, currentRow, editable, onSelect, onChange, onError }: Props) {
  const t = useT();
  const [saving, setSaving] = useState(false);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    // A finger has to rest on the row first, so that a swipe still scrolls the list
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const names: Names = new Map(itinerary.days.map((d) => [d.day, d.items.map((i) => i.name)]));
  const canDelete = [...names.values()].flat().length > 1;

  // The server answers with a new plan and the rows are made anew: the focus goes on to the stop that was
  // moved, or to the one after the stop that was removed
  const list = useRef<HTMLDivElement>(null);
  const goOn = useRef<string | null>(null);
  useEffect(() => {
    const id = goOn.current;
    goOn.current = null;
    if (!id || (document.activeElement && document.activeElement !== document.body)) return;
    const row = [...(list.current?.querySelectorAll<HTMLElement>("[data-stop]") ?? [])].find((li) => li.dataset.stop === id);
    row?.querySelector("button")?.focus({ preventScroll: true });
  }, [itinerary]);

  const save = async (next: Names, then: string | null) => {
    setSaving(true);
    goOn.current = then;
    try {
      onChange(await patchItinerary(tripId, [...next].map(([day, items]) => ({ day, items }))));
    } catch (e) {
      goOn.current = null;
      onError(e);
    } finally {
      setSaving(false);
    }
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const next = moved(names, parseStopId(active.id), parseStopId(over.id));
    if (next) void save(next, stopPlace(parseStopId(over.id).day, parseStopId(active.id).name));
  };

  // What a screen reader says while a place is moved
  const say = (text: string, active: Active, over?: Over | null) => {
    const { day, n } = parseStopId(over?.id ?? active.id);
    return fill(text, { name: parseStopId(active.id).name, day, n: Math.max(0, n) + 1 });
  };
  const atHome = useRef(true);
  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      atHome.current = true;
      return say(t.drag.picked, active);
    },
    onDragOver: ({ active, over }) => {
      // A stop that was just picked up is over its own place, which would cut off the words above
      if (!over || (atHome.current && over.id === active.id)) return;
      atHome.current = false;
      return say(t.drag.over, active, over);
    },
    onDragEnd: ({ active, over }) => say(over ? t.drag.dropped : t.drag.cancelled, active, over),
    onDragCancel: ({ active }) => say(t.drag.cancelled, active),
  };

  const remove = (day: number, n: number) => {
    const left = without(names.get(day)!, n);
    const neighbour = left[Math.min(n, left.length - 1)];
    void save(new Map(names).set(day, left), neighbour ? stopPlace(day, neighbour) : null);
  };

  const rows = (
    <div ref={list} className={saving ? "is-saving" : undefined} aria-busy={saving}>
      {pages.map((page) => {
        const info = itinerary.days.find((d) => d.day === page.day)!;
        return (
          <Day key={page.day} page={page} info={info} titled={pages.length > 1}>
            {page.rows.map((row) => {
              const n = row.item ? info.items.indexOf(row.item) : -1;
              const common = {
                row,
                currency,
                current: row.id === currentRow,
                onSelect: () => onSelect({ day: page.day, t: row.start }),
              };
              return row.item ? (
                <StopRow
                  key={`${row.id}-${n}`}
                  {...common}
                  n={n}
                  day={page.day}
                  editable={editable}
                  saving={saving}
                  canDelete={canDelete}
                  onDelete={() => remove(page.day, n)}
                />
              ) : (
                <StepRow key={row.id} {...common} />
              );
            })}
          </Day>
        );
      })}
    </div>
  );
  if (!editable) return rows;
  return (
    <DndContext
      sensors={sensors}
      // The list is short and scrolls: a stop held below the last row still belongs to that row
      collisionDetection={closestCenter}
      autoScroll={{ threshold: { x: 0, y: 0.1 } }}
      onDragEnd={onDragEnd}
      accessibility={{ announcements, screenReaderInstructions: { draggable: t.drag.help } }}
    >
      {rows}
    </DndContext>
  );
}

/** A fixed step: the airport, the hotel, the bags. It cannot be moved. */
function StepRow({ row, currency, current, onSelect }: { row: Row; currency: string; current: boolean; onSelect: () => void }) {
  const ride = row.event === "arrival" || row.event === "departure" || row.event === "hotel_change";
  return (
    <li className={`stop small ${ride ? "ride" : ""}`} aria-current={current || undefined} onClick={row.dayBefore ? undefined : onSelect}>
      <span className="dot"><i /></span>
      <span className="what">
        {row.title}
        <small>{row.note}</small>
      </span>
      <RowText row={row} currency={currency} />
    </li>
  );
}

function Day({ page, info, titled, children }: { page: DayPage; info: ItineraryDay; titled: boolean; children: React.ReactNode }) {
  const t = useT();
  const empty = info.items.length === 0;
  // A stop is dropped on another stop; a day without stops takes it as a whole
  const { setNodeRef, isOver } = useDroppable({ id: stopId(page.day), disabled: !empty });
  const weather = info.weather && weatherText(info.weather, t);
  return (
    <section ref={setNodeRef} className={`day ${isOver ? "is-over" : ""}`}>
      {titled && (
        <h3>
          {t.day} {page.day} <span>{shortDate(page.date, t)}</span>
        </h3>
      )}
      {weather && (
        <p className="sky-note">
          <Icon name={weatherIcon(info.weather!)} /> {weather}
        </p>
      )}
      {info.warning && (
        <p role="status" className="warn">
          {t.lodgingUi.warnings[info.warning]}
        </p>
      )}
      <SortableContext items={info.items.map((i, n) => stopId(page.day, n, i.name))} strategy={verticalListSortingStrategy}>
        <ol>{children}</ol>
      </SortableContext>
      {empty && <p className="soft none">{t.noStops}</p>}
    </section>
  );
}
