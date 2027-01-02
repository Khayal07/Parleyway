import { memo, useEffect, useRef, type ReactNode } from "react";
import type { Share } from "../../hooks/useShare";
import type { useSheet } from "../../hooks/useSheet";
import { useT } from "../../i18n";
import { assumedTimes, fill, isV2, lodgingTotal, placeLabel } from "../../lib/lodging";
import { shortDate } from "../../lib/tripSummary";
import type { Itinerary, Trip } from "../../types";
import { inOtherCurrencies, useRates } from "../../useRates";
import Glass from "../Glass";
import Sources from "../Sources";
import PanelHead from "./PanelHead";
import TripActions from "./TripActions";

interface Props {
  trip: Trip;
  itinerary: Itinerary;
  day: number; // 0 = the whole trip
  onDay: (day: number) => void;
  share: Share | null;
  currentRow: string | undefined;
  /** On a phone the panel is a sheet that carries the clock. */
  sheet: ReturnType<typeof useSheet> | null;
  dial: ReactNode;
  foot: ReactNode;
  editable: boolean;
  children: ReactNode; // the timetable
}

/** Where the travellers sleep, what the numbers mean, and the same sum in other currencies. */
const SmallPrint = memo(function SmallPrint({ itinerary, currency, editable }: { itinerary: Itinerary; currency: string; editable: boolean }) {
  const t = useT();
  const rates = useRates(currency);
  const { lodging } = itinerary;
  const ui = t.lodgingUi;
  const stays = isV2(lodging) ? lodging.stays : [];
  const other = rates && inOtherCurrencies(itinerary.total_cost, rates);
  return (
    <div className="small-print xs">
      {stays.map((s, n) => (
        <p key={n}>
          <b>{placeLabel(s.name, "hotel", t)}</b>
          <br />
          {fill(ui.nightsRange, { n: s.nights, from: shortDate(s.check_in, t), to: shortDate(s.check_out, t) })}
          {s.nightly_est != null && `, ${fill(ui.perNight, { sum: s.nightly_est, currency })}`}
        </p>
      ))}
      {isV2(lodging) && lodging.airport && (
        <p>
          <b>{lodging.airport.name}</b>
          <br />
          {fill(ui.airportInfo, { km: lodging.airport.km_to_center })}
        </p>
      )}
      <p>
        <b>
          {t.totalCost}: {itinerary.total_cost} {currency}
        </b>
        {other && (
          <>
            <br />≈ {other}
          </>
        )}
      </p>
      {lodging && <p>{lodgingTotal(lodging, currency, t)}</p>}
      <p>
        {t.priceNote} {isV2(lodging) && assumedTimes(lodging, t)}
      </p>
      {editable && <p>{t.dragHint}</p>}
      <Sources rates={!!other} />
    </div>
  );
});

/** The finished plan: the days, the timetable and the money. */
export default function PlanPanel(props: Props) {
  const { trip, itinerary, day, onDay, share, currentRow, sheet, dial, foot, editable, children } = props;
  const t = useT();
  const list = useRef<HTMLDivElement>(null);
  const stop = sheet?.stop;

  // Keeps the current row in view while the clock moves
  useEffect(() => {
    const box = list.current;
    const row = box?.querySelector("[aria-current]");
    if (!box || !row) return;
    const a = row.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    if (a.top >= b.top && a.bottom <= b.bottom) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.scrollTo?.({ top: box.scrollTop + a.top - b.top - 16, behavior: calm ? "auto" : "smooth" });
  }, [currentRow, stop]);

  return (
    // A new element when a tablet is turned: the panel must not keep the place of the sheet
    <Glass
      key={sheet ? "sheet" : "panel"}
      as="section"
      read
      plain={!!sheet}
      boxRef={sheet?.ref}
      className="plan"
      aria-label={t.plan}
      tabIndex={-1}
      data-avoid=""
    >
      {sheet && (
        <div className="sheet-top" {...sheet.handle}>
          <button
            type="button"
            className="grip"
            aria-expanded={sheet.stop === "full"}
            aria-label={sheet.stop === "full" ? t.sheetLess : t.sheetMore}
            onClick={() => sheet.setStop(sheet.stop === "full" ? "half" : "full")}
          />
          {dial}
        </div>
      )}
      {!sheet && (
        <PanelHead trip={trip}>
          <TripActions share={share} />
        </PanelHead>
      )}
      <div className="days choice" role="group" aria-label={t.days}>
        <button type="button" aria-pressed={day === 0} onClick={() => onDay(0)}>
          {t.all}
        </button>
        {itinerary.days.map((d) => (
          <button key={d.day} type="button" aria-pressed={day === d.day} onClick={() => onDay(d.day)}>
            {t.day} {d.day}
            <small>{shortDate(d.date, t)}</small>
          </button>
        ))}
      </div>
      <div className="scroll list" ref={list} style={sheet ? { maxHeight: Math.max(0, sheet.covers - 176) } : undefined}>
        {share?.shared && (
          <p className="shared">
            {t.sharedNote}{" "}
            <button type="button" className="link" onClick={share.unshare} title={t.unshareHint}>
              {t.unshare}
            </button>
          </p>
        )}
        {children}
        {sheet && foot}
        <SmallPrint itinerary={itinerary} currency={trip.currency} editable={editable} />
      </div>
      {!sheet && foot}
    </Glass>
  );
}
