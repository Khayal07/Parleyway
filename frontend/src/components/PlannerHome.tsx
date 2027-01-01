import { useEffect, useState } from "react";
import { listTrips, SessionExpiredError } from "../api";
import { useLang, useT } from "../i18n";
import { STATUS_CHIP, tripCost, tripDates } from "../lib/tripSummary";
import type { Trip, TripInput } from "../types";
import TripForm from "./TripForm";

interface Props {
  onSubmit: (input: Omit<TripInput, "language">) => void;
  busy: boolean;
  onOpenTrip: (tripId: string) => void;
  onError: (e: unknown) => void;
}

const CREW = [
  { key: "interest", code: "IN", bg: "bg-agent-interest" },
  { key: "budget", code: "BU", bg: "bg-agent-budget" },
  { key: "logistics", code: "LO", bg: "bg-agent-logistics" },
  { key: "planner", code: "PL", bg: "bg-agent-planner" },
] as const;

// Same caps as the backend defaults (TRIPS_PER_USER_PER_DAY, MAX_TRIP_DAYS)
const MAX_DAYS = 7;
const TRIPS_PER_DAY = 5;

// Signed-in start screen: the trip form, with the crew and the last trip beside it on wide screens
export default function PlannerHome({ onSubmit, busy, onOpenTrip, onError }: Props) {
  const t = useT();
  const { lang } = useLang();
  const [last, setLast] = useState<Trip | null>(null);

  useEffect(() => {
    let alive = true;
    listTrips()
      .then((trips) => alive && setLast(trips[0] ?? null))
      .catch((e) => {
        // The side panel is optional, so only an ended session matters, before the form is filled in
        if (alive && e instanceof SessionExpiredError) onError(e);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="mx-auto flex w-full max-w-[1180px] flex-wrap items-start gap-8 lg:gap-10">
      <div className="mx-auto w-full max-w-xl min-w-0 lg:mx-0 lg:max-w-none lg:flex-[999_1_560px]">
        <TripForm onSubmit={onSubmit} busy={busy} />
      </div>

      <aside className="hidden min-w-0 flex-[1_1_300px] flex-col gap-6 lg:flex">
        <section className="flex flex-col gap-3 rounded-[4px] border border-ink bg-paper p-5 shadow-[6px_6px_0_var(--color-ink)]">
          <span className="font-mono text-[11px] tracking-[0.18em] text-primary-deep">{t.home.crew}</span>
          {CREW.map((a) => (
            <div key={a.key} className="flex items-center gap-2.5 text-sm">
              <span
                className={`flex h-[30px] w-[30px] items-center justify-center rounded-full font-mono text-[11px] font-medium text-white ${a.bg}`}
              >
                {a.code}
              </span>
              <span className="flex-1">{t.agents[a.key]}</span>
              <span className="font-mono text-[11px] text-ok">● {t.home.ready}</span>
            </div>
          ))}
          <span className="border-t border-paper-line pt-2.5 font-mono text-xs text-muted">
            {t.home.limits.replace("{days}", String(MAX_DAYS)).replace("{n}", String(TRIPS_PER_DAY))}
          </span>
        </section>

        {last && (
          <button
            onClick={() => onOpenTrip(last.id)}
            className="flex flex-col gap-2 rounded-xl border border-line bg-bg p-4 text-left transition-all hover:-translate-y-0.5 hover:border-muted hover:shadow-panel active:translate-y-0"
          >
            <span className="font-mono text-[11px] tracking-[0.18em] text-muted">{t.home.lastTrip}</span>
            <span className="flex items-baseline justify-between gap-3">
              <strong className="font-display text-[26px] font-medium leading-none">{last.city}</strong>
              <span className={`rounded px-2 py-0.5 font-mono text-[11px] tracking-wider ${STATUS_CHIP[last.status] ?? STATUS_CHIP.planning}`}>
                {t.home.status[last.status] ?? last.status}
              </span>
            </span>
            <span className="font-mono text-xs text-muted">
              {tripDates(last, lang)} · {tripCost(last)}
              {last.stops != null && ` · ${last.stops} ${t.home.stops}`}
            </span>
            <span className="text-sm text-accent">{last.status === "done" ? t.home.openRoute : t.home.details}</span>
          </button>
        )}
      </aside>
    </div>
  );
}
