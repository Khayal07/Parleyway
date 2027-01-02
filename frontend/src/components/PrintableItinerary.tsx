import { Fragment } from "react";
import { useT } from "../i18n";
import { assumedTimes, EVENT_ICONS, eventText, fill, isV2, lodgingTotal, placeLabel, transferText } from "../lib/lodging";
import { shortDate, tripDates } from "../lib/tripSummary";
import type { DayEvent, Itinerary, Trip } from "../types";
import { inOtherCurrencies, useRates } from "../useRates";
import { skyText } from "../weather";

interface Props {
  trip: Trip;
  itinerary: Itinerary;
}

/** Yalnız çap üçün görünən səhifə — window.print() ilə PDF-ə çevrilir. */
export default function PrintableItinerary({ trip, itinerary }: Props) {
  const t = useT();
  const rates = useRates(trip.currency);
  const lodging = isV2(itinerary.lodging) ? itinerary.lodging : null;
  const assumed = lodging && assumedTimes(lodging, t);
  const ui = t.lodgingUi;

  const eventRow = (e: DayEvent, k: string) => {
    const detail = transferText(e, t, trip.currency);
    return (
      <tr key={k} className="border-b border-gray-300 text-gray-700">
        <td className="w-6 py-1 text-xs">{EVENT_ICONS[e.kind]}</td>
        <td className="w-14 py-1 text-xs">
          {e.time}
          {e.previous_day && <strong className="block text-[10px] leading-tight text-black"> {t.previousDay}</strong>}
        </td>
        <td className="py-1 text-xs" colSpan={3}>
          {eventText(e, t)}
          {detail && <span className="ml-2">({detail})</span>}
        </td>
      </tr>
    );
  };

  return (
    <div className="print-only px-2 font-sans text-[13px] text-black">
      <h1 className="text-2xl font-extrabold">
        {trip.city}
      </h1>
      <p className="mb-4 text-xs">
        {tripDates(trip, t)}, {trip.travelers} {t.people}. {t.budget}: {trip.budget} {trip.currency}
      </p>

      {lodging && lodging.stays.length > 0 && (
        <div className="mb-3" style={{ breakInside: "avoid" }}>
          {lodging.stays.map((s, idx) => (
            <p key={idx} className="text-xs">
              <strong>{placeLabel(s.name, "hotel", t)}</strong>,{" "}
              {fill(ui.nightsRange, { n: s.nights, from: shortDate(s.check_in, t), to: shortDate(s.check_out, t) })}
              {s.nightly_est != null && `, ${fill(ui.perNight, { sum: s.nightly_est, currency: trip.currency })}`}
            </p>
          ))}
          {lodging.airport && (
            <p className="text-xs tabular-nums">
              {lodging.airport.name}, {fill(ui.airportInfo, { km: lodging.airport.km_to_center })}
            </p>
          )}
          {assumed && <p className="text-[10px]">{assumed}</p>}
        </div>
      )}

      {itinerary.days.map((d) => (
        <div key={d.day} className="mb-3" style={{ breakInside: "avoid" }}>
          <h2 className="border-b border-black pb-1 text-base font-bold">
            {t.day} {d.day}, {shortDate(d.date, t)}
            {(d.weather || d.sunset) && (
              <span className="ml-2 text-xs font-normal">
                {skyText(d, t)}
              </span>
            )}
          </h2>
          <table className="w-full border-collapse">
            <tbody>
              {(d.events ?? []).filter((e) => e.at === "start").map((e, k) => eventRow(e, `s${k}`))}
              {d.items.length === 0 && (
                <tr>
                  <td className="py-1 text-xs text-gray-700" colSpan={5}>{t.noStops}</td>
                </tr>
              )}
              {d.items.map((i, idx) => (
                <Fragment key={i.name}>
                {i.evening && !d.items[idx - 1]?.evening && (d.events ?? []).filter((e) => e.at === "evening").map((e, k) => eventRow(e, `v${k}`))}
                <tr className="border-b border-gray-300">
                  <td className="w-6 py-1 text-xs">{idx + 1}.</td>
                  <td className="w-14 py-1 text-xs">{i.start_time}</td>
                  <td className="py-1">{i.name}</td>
                  <td className="w-20 py-1 text-xs">
                    {i.evening && `${t.evening}, `}
                    {t.categories[i.category as keyof typeof t.categories] ?? i.category}
                  </td>
                  <td className="w-20 py-1 text-right text-xs">
                    {i.est_cost} {trip.currency}
                  </td>
                </tr>
                </Fragment>
              ))}
              {(d.events ?? []).filter((e) => e.at === "end").map((e, k) => eventRow(e, `e${k}`))}
            </tbody>
          </table>
        </div>
      ))}

      {itinerary.lodging && (
        <p className="text-right text-xs">{lodgingTotal(itinerary.lodging, trip.currency, t)}</p>
      )}
      <p className="mt-1 text-right text-sm font-bold">
        {t.totalCost}: {itinerary.total_cost} {trip.currency}
        {rates && (
          <span className="ml-2 font-normal">(≈ {inOtherCurrencies(itinerary.total_cost, rates)})</span>
        )}
      </p>
      <p className="text-right text-[10px]">{t.priceNote}</p>

      <p className="mt-6 flex items-baseline justify-between gap-4 border-t border-gray-400 pt-2 text-[10px] text-gray-600">
        <span className="text-xs font-bold text-black">Parleyway</span>
        <span className="text-right">{t.credits}</span>
      </p>
    </div>
  );
}
