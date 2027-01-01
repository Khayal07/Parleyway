import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type Active,
  type Announcements,
  type DragEndEvent,
  type Over,
} from "@dnd-kit/core";
import { arrayMove, sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { useState } from "react";
import { patchItinerary } from "../api";
import { useT } from "../i18n";
import { fill, isV2, lodgingTotal } from "../lib/lodging";
import type { Itinerary, ItineraryItem } from "../types";
import { inOtherCurrencies, useRates } from "../useRates";
import DayButtons from "./DayButtons";
import BaseBlocks from "./itinerary/BaseBlocks";
import DayBlock from "./itinerary/DayBlock";
import { parseStopId } from "./itinerary/StopRow";

/** The names without this one. Older plans can have a place twice on a day: the other one stays. */
function withoutOne(names: string[], name: string): string[] {
  const at = names.indexOf(name);
  return names.filter((_, i) => i !== at);
}

interface Props {
  itinerary: Itinerary;
  currency: string;
  selectedDay: number;
  onSelectDay: (day: number) => void;
  tripId: string;
  editable: boolean;
  onChange: (it: Itinerary) => void;
  onError: (e: unknown) => void;
  onFocusItem?: (day: number, item: ItineraryItem) => void; // missing when there is no map
}

export default function ItineraryPanel({
  itinerary,
  currency,
  selectedDay,
  onSelectDay,
  tripId,
  editable,
  onChange,
  onError,
  onFocusItem,
}: Props) {
  const t = useT();
  const rates = useRates(currency);
  const [saving, setSaving] = useState(false);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    // A finger has to rest on the row first, so that a swipe still scrolls the list
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const { lodging } = itinerary;
  const visibleDays =
    selectedDay === 0 ? itinerary.days : itinerary.days.filter((d) => d.day === selectedDay);
  const totalItems = itinerary.days.reduce((n, d) => n + d.items.length, 0);

  const save = async (names: Map<number, string[]>) => {
    setSaving(true);
    try {
      onChange(await patchItinerary(tripId, [...names].map(([day, items]) => ({ day, items }))));
    } catch (e) {
      onError(e);
    } finally {
      setSaving(false);
    }
  };

  const currentNames = () =>
    new Map(itinerary.days.map((d) => [d.day, d.items.map((i) => i.name)]));

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = parseStopId(active.id);
    const to = parseStopId(over.id);
    const names = currentNames();
    const source = names.get(from.day);
    const target = names.get(to.day);
    if (!source || !target) return;

    if (from.day === to.day) {
      // arrayMove — aşağı sürüşdürəndə hədəfin ARXASINA düşür (dnd-kit semantikası)
      names.set(from.day, arrayMove(source, source.indexOf(from.name), source.indexOf(to.name)));
    } else {
      const at = to.name ? target.indexOf(to.name) : 0; // a day without stops has no stop to drop on
      names.set(from.day, withoutOne(source, from.name));
      names.set(to.day, [...target.slice(0, at), from.name, ...target.slice(at)]);
    }
    void save(names);
  };

  const handleDelete = (day: number, name: string) => {
    const names = currentNames();
    names.set(day, withoutOne(names.get(day) ?? [], name));
    void save(names);
  };

  // What a screen reader says while a place is moved
  const say = (text: string, active: Active, over?: Over | null) => {
    const { day, name } = parseStopId(over?.id ?? active.id);
    const n = Math.max(0, currentNames().get(day)?.indexOf(name) ?? 0) + 1;
    return fill(text, { name: parseStopId(active.id).name, day, n });
  };
  const announcements: Announcements = {
    onDragStart: ({ active }) => say(t.drag.picked, active),
    onDragOver: ({ active, over }) => (over ? say(t.drag.over, active, over) : undefined),
    onDragEnd: ({ active, over }) => say(over ? t.drag.dropped : t.drag.cancelled, active, over),
    onDragCancel: ({ active }) => say(t.drag.cancelled, active),
  };

  const body = (
    <div className={`divide-y divide-line ${saving ? "pointer-events-none opacity-60" : ""}`}>
      {visibleDays.map((d) => (
        <DayBlock
          key={d.day}
          day={d}
          lodging={lodging}
          currency={currency}
          editable={editable}
          saving={saving}
          canDelete={totalItems > 1}
          onDelete={(name) => handleDelete(d.day, name)}
          onFocusItem={onFocusItem}
        />
      ))}
    </div>
  );

  return (
    <div>
      <div className="flex items-start gap-1.5 border-b border-line px-4 py-3">
        <DayButtons
          days={itinerary.days}
          selectedDay={selectedDay}
          onSelectDay={onSelectDay}
          className="min-w-0 flex-1 gap-1.5"
          buttonClass="px-3 text-xs"
        />
        <button
          onClick={() => window.print()}
          className="rounded-md border border-line px-3 py-1 font-mono text-xs text-muted transition-colors hover:bg-surface hover:text-ink"
        >
          ⤓ {t.exportPdf}
        </button>
      </div>

      {isV2(lodging) && <BaseBlocks lodging={lodging} currency={currency} selectedDay={selectedDay} />}

      {editable ? (
        <DndContext
          sensors={sensors}
          onDragEnd={handleDragEnd}
          accessibility={{ announcements, screenReaderInstructions: { draggable: t.drag.help } }}
        >
          {body}
        </DndContext>
      ) : (
        body
      )}

      {editable && (
        <div className="border-t border-line px-4 py-1.5 font-mono text-[10px] text-muted">
          {t.dragHint}
        </div>
      )}

      {lodging && (
        <div className="border-t border-line px-4 py-2 text-right font-mono text-xs text-muted">
          {lodgingTotal(lodging, currency, t)}
        </div>
      )}
      <div className="border-t border-line px-4 py-3 text-right font-mono text-sm">
        {t.totalCost}:{" "}
        <strong>
          {itinerary.total_cost} {currency}
        </strong>
        {rates && <div className="mt-0.5 text-xs text-muted">≈ {inOtherCurrencies(itinerary.total_cost, rates)}</div>}
        <div className="mt-1 text-[10px] text-muted">{t.priceNote}</div>
      </div>
    </div>
  );
}
