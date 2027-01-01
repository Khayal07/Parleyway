import { useEffect, useState } from "react";
import { listTrips, SessionExpiredError } from "../api";
import { useT } from "../i18n";
import { STATUS_CHIP, tripCost, tripDates } from "../lib/tripSummary";
import type { Trip } from "../types";
import TripSketch from "./TripSketch";

interface Props {
  onOpen: (tripId: string) => void;
  onNew: () => void;
  onError: (e: unknown) => void;
}

export default function MyTrips({ onOpen, onNew, onError }: Props) {
  const t = useT();
  const [trips, setTrips] = useState<Trip[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    listTrips()
      .then(setTrips)
      .catch((e) => {
        setFailed(true);
        // Once the list is closed only an ended session still matters
        if (alive || e instanceof SessionExpiredError) onError(e);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-6 pb-10 sm:gap-7">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2">
          {trips && trips.length > 0 && (
            <span className="font-mono text-[11px] tracking-[0.18em] text-primary-deep sm:text-xs">
              {t.home.archive.replace("{n}", String(trips.length))}
            </span>
          )}
          <h2 className="font-display text-[30px] font-medium leading-tight sm:text-[40px]">{t.myTrips}</h2>
        </div>
        <button
          onClick={onNew}
          className="rounded-lg bg-primary px-5 py-3 text-[15px] font-semibold text-white transition-colors hover:bg-primary-deep active:translate-y-px"
        >
          + {t.newTrip}
        </button>
      </div>

      {failed ? null : trips === null ? (
        <div className="py-10 text-center text-sm text-muted">...</div>
      ) : trips.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line py-10 text-center text-sm text-muted">{t.noTrips}</div>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-6 sm:gap-7">
          {trips.map((trip) => (
            <li key={trip.id} className="mr-1.5 sm:mr-0">
              <button
                onClick={() => onOpen(trip.id)}
                className="flex h-full w-full flex-col overflow-hidden rounded-md border border-ink bg-bg text-left shadow-[6px_6px_0_var(--color-ink)] transition-[transform,box-shadow] duration-150 ease-out hover:-translate-x-0.5 hover:-translate-y-0.5 hover:shadow-[8px_8px_0_var(--color-ink)] active:translate-x-0 active:translate-y-0 motion-reduce:transition-none"
              >
                <TripSketch trip={trip} />
                <span className="flex w-full flex-col gap-2 px-4 pb-4 pt-3.5">
                  <span className="flex items-baseline justify-between gap-3">
                    <strong className="font-display text-[26px] font-medium leading-none">{trip.city}</strong>
                    <span
                      className={`rounded px-2 py-0.5 font-mono text-[11px] tracking-wider ${
                        STATUS_CHIP[trip.status] ?? STATUS_CHIP.planning
                      }`}
                    >
                      {t.home.status[trip.status] ?? trip.status}
                    </span>
                  </span>
                  <span className="font-mono text-xs text-muted">
                    {tripDates(trip, t)} · {trip.travelers} {t.people}
                  </span>
                  <span className="mt-0.5 flex items-baseline justify-between border-t border-paper-line pt-2.5">
                    <span className="font-mono text-[13px]">
                      {tripCost(trip)}
                      {trip.stops != null && <span className="text-muted"> · {trip.stops} {t.home.stops}</span>}
                    </span>
                    <span className="text-sm text-accent">
                      {trip.status === "done" ? t.home.openRoute : t.home.details}
                    </span>
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
