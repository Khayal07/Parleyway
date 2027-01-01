import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useState } from "react";
import { patchItinerary } from "../api";
import { useT } from "../i18n";
import { EVENT_ICONS, eventText, fill, isV2, placeLabel, stayForDay, transferText } from "../lib/lodging";
import type { DayEvent, Itinerary, ItineraryItem, LodgingV2 } from "../types";
import { useRates } from "../useRates";
import { weatherEmoji } from "../weather";
import { DAY_COLORS } from "./MapView";
import PoiThumb from "./PoiThumb";

interface Props {
  itinerary: Itinerary;
  currency: string;
  selectedDay: number;
  onSelectDay: (day: number) => void;
  tripId?: string | null;
  editable?: boolean;
  onChange?: (it: Itinerary) => void;
  onError?: (e: unknown) => void;
  onFocusItem?: (day: number, item: ItineraryItem) => void;
}

const SEP = "::";

function SortableItem({
  item,
  idx,
  day,
  currency,
  editable,
  saving,
  canDelete,
  onDelete,
  onFocus,
}: {
  item: ItineraryItem;
  idx: number;
  day: number;
  currency: string;
  editable: boolean;
  saving: boolean;
  canDelete: boolean;
  onDelete: () => void;
  onFocus?: () => void;
}) {
  const t = useT();
  const id = `${day}${SEP}${item.name}`;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: !editable || saving,
  });

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`group -mx-1.5 flex items-center gap-3 rounded-md px-1.5 py-0.5 text-sm transition-colors ${
        isDragging ? "z-10 opacity-70" : ""
      } ${editable && !saving ? "cursor-grab active:cursor-grabbing" : onFocus ? "cursor-pointer" : ""} ${
        onFocus ? "hover:bg-surface" : ""
      }`}
      {...attributes}
      {...listeners}
      // Drag starts only after a 6px move, so a plain click still reaches here
      onClick={onFocus}
      title={onFocus ? t.showOnMap : undefined}
    >
      <span className="w-5 text-right font-mono text-xs text-muted">{idx + 1}.</span>
      <span className="w-12 font-mono text-xs text-muted">{item.start_time}</span>
      <PoiThumb wiki={item.wiki} name={item.name} />
      <span className="min-w-0 flex-1">
        {item.name}{" "}
        <span className="whitespace-nowrap rounded-sm bg-surface-2 px-1.5 py-px font-mono text-[10px] text-muted">
          {t.categories[item.category as keyof typeof t.categories] ?? item.category}
        </span>
      </span>
      <span className="whitespace-nowrap font-mono text-xs text-muted">
        {item.est_cost} {currency}
      </span>
      {editable && canDelete && (
        <button
          aria-label={`${t.deleteItem}: ${item.name}`}
          title={t.deleteItem}
          disabled={saving}
          // The row around it drags on Enter / Space and shows the place on the map on click
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded font-mono text-xs text-muted opacity-0 transition-opacity hover:text-alert focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
        >
          ✕
        </button>
      )}
    </li>
  );
}

// A fixed step of the day (transfer, check-in, ...): not draggable, aligned with the stop rows
function EventRow({ event, currency }: { event: DayEvent; currency: string }) {
  const t = useT();
  const detail = transferText(event, t, currency);
  return (
    <li className="-mx-1.5 flex items-start gap-3 px-1.5 text-xs text-muted">
      <span className="w-5 text-right" aria-hidden="true">{EVENT_ICONS[event.kind]}</span>
      <span className="w-12 font-mono">{event.time}</span>
      <span className="min-w-0 flex-1">
        {eventText(event, t)}
        {detail && <span className="block font-mono text-[11px]">{detail}</span>}
      </span>
    </li>
  );
}

// Where the travellers sleep: one block per stay (hotel, nights, estimated price)
function BaseBlocks({ lodging, currency, selectedDay }: { lodging: LodgingV2; currency: string; selectedDay: number }) {
  const t = useT();
  const ui = t.lodgingUi;
  const stays = lodging.stays
    .map((s, idx) => ({ s, idx }))
    .filter(({ s }) => selectedDay === 0 || (s.from_day <= selectedDay && selectedDay <= s.to_day));
  const assumed = [
    lodging.assumed?.arrival && lodging.arrival ? fill(ui.assumedArrival, { time: lodging.arrival }) : null,
    lodging.assumed?.departure && lodging.departure ? fill(ui.assumedDeparture, { time: lodging.departure }) : null,
  ].filter(Boolean);
  if (stays.length === 0 && !lodging.airport) return null;
  return (
    <div className="space-y-2 border-b border-line px-4 py-3">
      {stays.map(({ s, idx }) => (
        <div key={idx} className="flex items-start gap-2.5 text-sm">
          <span
            className="mt-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-[4px] bg-accent px-1 font-mono text-[10px] font-semibold text-white"
            aria-hidden="true"
          >
            {lodging.stays.length > 1 ? `H${idx + 1}` : "H"}
          </span>
          <div className="min-w-0 flex-1">
            <div className="font-medium">
              <span className="mr-1.5 font-mono text-[10px] tracking-wider text-muted uppercase">
                {ui.base}{lodging.stays.length > 1 ? ` ${idx + 1}` : ""}
              </span>
              {placeLabel(s.name, "hotel", t)}
            </div>
            <div className="font-mono text-xs text-muted">
              {fill(ui.nightsRange, { n: s.nights, from: s.check_in, to: s.check_out })}
              {s.nightly_est != null && (
                <>
                  {" · "}~{s.nightly_est} {currency}/{ui.perNight} × {lodging.rooms} {t.rooms} = {s.total} {currency}{" "}
                  {ui.est}
                </>
              )}
            </div>
          </div>
        </div>
      ))}
      {lodging.airport && (selectedDay === 0 || lodging.transfers.some((tr) => tr.day === selectedDay)) && (
        <div className="flex items-center gap-2.5 font-mono text-xs text-muted">
          <span className="inline-flex h-5 min-w-5 items-center justify-center" aria-hidden="true">✈</span>
          {lodging.airport.name} · {fill(ui.airportInfo, { km: lodging.airport.km_to_center })}
        </div>
      )}
      {assumed.length > 0 && <p className="font-mono text-[10px] text-muted">{assumed.join(" · ")}</p>}
    </div>
  );
}

export default function ItineraryPanel({
  itinerary,
  currency,
  selectedDay,
  onSelectDay,
  tripId,
  editable = false,
  onChange,
  onError,
  onFocusItem,
}: Props) {
  const t = useT();
  const rates = useRates(currency);
  const [saving, setSaving] = useState(false);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );

  const visibleDays =
    selectedDay === 0 ? itinerary.days : itinerary.days.filter((d) => d.day === selectedDay);
  const totalItems = itinerary.days.reduce((n, d) => n + d.items.length, 0);
  const canEdit = editable && !!tripId && !!onChange;

  const save = async (names: Map<number, string[]>) => {
    if (!tripId || !onChange) return;
    setSaving(true);
    try {
      const updated = await patchItinerary(
        tripId,
        itinerary.days.map((d) => ({ day: d.day, items: names.get(d.day) ?? d.items.map((i) => i.name) })),
      );
      onChange(updated);
    } catch (e) {
      onError?.(e);
    } finally {
      setSaving(false);
    }
  };

  const currentNames = () =>
    new Map(itinerary.days.map((d) => [d.day, d.items.map((i) => i.name)]));

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const [fromDayS, fromName] = String(active.id).split(SEP);
    const [toDayS, toName] = String(over.id).split(SEP);
    const fromDay = Number(fromDayS);
    const toDay = Number(toDayS);

    const names = currentNames();
    const src = [...(names.get(fromDay) ?? [])];
    const fromIdx = src.indexOf(fromName);
    if (fromIdx < 0) return;

    if (fromDay === toDay) {
      // arrayMove — aşağı sürüşdürəndə hədəfin ARXASINA düşür (dnd-kit semantikası)
      const toIdx = toName ? src.indexOf(toName) : src.length - 1;
      if (toIdx < 0 || toIdx === fromIdx) return;
      names.set(fromDay, arrayMove(src, fromIdx, toIdx));
    } else {
      src.splice(fromIdx, 1);
      const dst = [...(names.get(toDay) ?? [])];
      const toIdx = toName ? dst.indexOf(toName) : dst.length;
      dst.splice(toIdx < 0 ? dst.length : toIdx, 0, fromName);
      names.set(fromDay, src);
      names.set(toDay, dst);
    }
    void save(names);
  };

  const handleDelete = (day: number, name: string) => {
    const names = currentNames();
    names.set(day, (names.get(day) ?? []).filter((n) => n !== name));
    void save(names);
  };

  const body = (
    <div className={`divide-y divide-line ${saving ? "pointer-events-none opacity-60" : ""}`}>
      {visibleDays.map((d) => (
        <div key={d.day} className="px-4 py-3">
          <h3 className="mb-2 flex items-baseline gap-2 font-semibold">
            <span
              className="inline-block h-2.5 w-2.5 rounded-full"
              style={{ background: DAY_COLORS[(d.day - 1) % DAY_COLORS.length] }}
            />
            {t.day} {d.day}
            <span className="font-mono text-xs font-normal text-muted">{d.date}</span>
            {stayForDay(itinerary.lodging, d.day) && (
              <span
                className="min-w-0 truncate text-xs font-normal text-muted"
                title={fill(t.lodgingUi.stayAt, {
                  hotel: placeLabel(stayForDay(itinerary.lodging, d.day)?.name, "hotel", t),
                })}
              >
                ⌂ {placeLabel(stayForDay(itinerary.lodging, d.day)?.name, "hotel", t)}
              </span>
            )}
            {d.weather && (
              <span className="ml-auto font-mono text-xs font-normal text-muted">
                {weatherEmoji(d.weather.code)} {d.weather.t_max}°/{d.weather.t_min}°
              </span>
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
          {(d.events ?? []).some((e) => e.at === "start") && (
            <ul className="mb-2 space-y-1.5">
              {(d.events ?? []).filter((e) => e.at === "start").map((e, k) => (
                <EventRow key={k} event={e} currency={currency} />
              ))}
            </ul>
          )}
          <SortableContext
            items={d.items.map((i) => `${d.day}${SEP}${i.name}`)}
            strategy={verticalListSortingStrategy}
          >
            <ol className="space-y-2">
              {d.items.map((i, idx) => (
                <SortableItem
                  key={i.name}
                  item={i}
                  idx={idx}
                  day={d.day}
                  currency={currency}
                  editable={canEdit}
                  saving={saving}
                  canDelete={totalItems > 1}
                  onDelete={() => handleDelete(d.day, i.name)}
                  onFocus={
                    onFocusItem && i.lat != null && i.lon != null ? () => onFocusItem(d.day, i) : undefined
                  }
                />
              ))}
            </ol>
          </SortableContext>
          {(d.events ?? []).some((e) => e.at === "end") && (
            <ul className="mt-2 space-y-1.5">
              {(d.events ?? []).filter((e) => e.at === "end").map((e, k) => (
                <EventRow key={k} event={e} currency={currency} />
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );

  return (
    <div>
      <div className="flex flex-wrap gap-1.5 border-b border-line px-4 py-3" role="tablist">
        <button
          role="tab"
          aria-selected={selectedDay === 0}
          onClick={() => onSelectDay(0)}
          className={`rounded-md px-3 py-1 font-mono text-xs transition-colors ${
            selectedDay === 0 ? "bg-ink text-white" : "text-muted hover:text-ink"
          }`}
        >
          {t.all}
        </button>
        {itinerary.days.map((d) => (
          <button
            key={d.day}
            role="tab"
            aria-selected={selectedDay === d.day}
            onClick={() => onSelectDay(d.day)}
            className={`rounded-md px-3 py-1 font-mono text-xs transition-colors ${
              selectedDay === d.day ? "text-white" : "text-muted hover:text-ink"
            }`}
            style={
              selectedDay === d.day
                ? { background: DAY_COLORS[(d.day - 1) % DAY_COLORS.length] }
                : undefined
            }
          >
            {t.day} {d.day}
          </button>
        ))}
        <button
          onClick={() => window.print()}
          className="ml-auto rounded-md border border-line px-3 py-1 font-mono text-xs text-muted transition-colors hover:bg-surface hover:text-ink"
        >
          ⤓ {t.exportPdf}
        </button>
      </div>

      {isV2(itinerary.lodging) && (
        <BaseBlocks lodging={itinerary.lodging} currency={currency} selectedDay={selectedDay} />
      )}

      {canEdit ? (
        <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
          {body}
        </DndContext>
      ) : (
        body
      )}

      {canEdit && (
        <div className="border-t border-line px-4 py-1.5 font-mono text-[10px] text-muted">
          {t.dragHint}
        </div>
      )}

      {isV2(itinerary.lodging) ? (
        <div className="border-t border-line px-4 py-2 text-right font-mono text-xs text-muted">
          {t.lodgingUi.hotelsTotal}: {itinerary.lodging.stays_total} {currency}
          {itinerary.lodging.transfers.length > 0 && (
            <>
              {" · "}
              {t.lodgingUi.transfersTotal}: {itinerary.lodging.transfers_total} {currency}
            </>
          )}
        </div>
      ) : (
        itinerary.lodging && (
          <div className="border-t border-line px-4 py-2 text-right font-mono text-xs text-muted">
            {t.lodging}: {itinerary.lodging.nights} {t.nights} × {itinerary.lodging.rooms} {t.rooms} ×{" "}
            {itinerary.lodging.nightly} {currency} = {itinerary.lodging.total} {currency}
          </div>
        )
      )}
      <div className="border-t border-line px-4 py-3 text-right font-mono text-sm">
        {t.totalCost}:{" "}
        <strong>
          {itinerary.total_cost} {currency}
        </strong>
        {rates && (
          <div className="mt-0.5 text-xs text-muted">
            ≈{" "}
            {Object.entries(rates)
              .map(([cur, rate]) => `${(itinerary.total_cost * rate).toFixed(2)} ${cur}`)
              .join(" · ")}
          </div>
        )}
      </div>
    </div>
  );
}
