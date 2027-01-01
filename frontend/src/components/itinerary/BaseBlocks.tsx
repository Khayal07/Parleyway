import { useT } from "../../i18n";
import { assumedTimes, fill, placeLabel } from "../../lib/lodging";
import type { LodgingV2 } from "../../types";

interface Props {
  lodging: LodgingV2;
  currency: string;
  selectedDay: number;
}

// Where the travellers sleep: one block per stay (hotel, nights, estimated price)
export default function BaseBlocks({ lodging, currency, selectedDay }: Props) {
  const t = useT();
  const ui = t.lodgingUi;
  const stays = lodging.stays
    .map((s, idx) => ({ s, idx }))
    .filter(({ s }) => selectedDay === 0 || (s.from_day <= selectedDay && selectedDay <= s.to_day));
  const assumed = assumedTimes(lodging, t);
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
      {assumed && <p className="font-mono text-[10px] text-muted">{assumed}</p>}
    </div>
  );
}
