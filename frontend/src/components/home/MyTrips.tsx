import { useEffect, useRef, useState, type CSSProperties } from "react";
import { listTrips, SessionExpiredError } from "../../api";
import { useNarrow } from "../../hooks/useNarrow";
import { useT, type Translation } from "../../i18n";
import { useDaylight, useEvening } from "../../lib/daylight";
import { fill } from "../../lib/lodging";
import { daysUntil, tripDates } from "../../lib/tripSummary";
import type { Trip } from "../../types";
import Glass from "../Glass";
import Still from "../map/Still";

interface Props {
  onOpen: (tripId: string) => void;
  onNew: () => void;
  onError: (e: unknown) => void;
}

/** The trip that matters now: one under way, otherwise the next one. */
function nextTrip(trips: Trip[]): Trip | undefined {
  return trips
    .filter((trip) => trip.status === "done" && daysUntil(trip.end_date) >= 0)
    .sort((a, b) => a.start_date.localeCompare(b.start_date))[0];
}

function when(trip: Trip, t: Translation): string {
  const days = daysUntil(trip.start_date);
  return days <= 0 ? t.trips.now : days === 1 ? t.tomorrow : fill(t.trips.inDays, { n: days });
}

function Row({ trip, onOpen }: { trip: Trip; onOpen: () => void }) {
  const t = useT();
  return (
    <li>
      <button type="button" onClick={onOpen}>
        <strong>{trip.city}</strong>
        <span className="cost num">
          {trip.status === "done" && trip.total_cost != null
            ? `${Math.round(trip.total_cost)} ${trip.currency}`
            : (t.trips.status[trip.status] ?? trip.status)}
        </span>
        <small>
          {tripDates(trip, t)}, {trip.travelers} {t.people}
        </small>
        <small className="cost">{fill(t.money.ofBudget, { budget: Math.round(trip.budget), currency: trip.currency })}</small>
      </button>
    </li>
  );
}

export default function MyTrips({ onOpen, onNew, onError }: Props) {
  const t = useT();
  const narrow = useNarrow();
  const { sun, name } = useEvening();
  useDaylight(sun);
  const [trips, setTrips] = useState<Trip[] | null>(null);
  const [failed, setFailed] = useState(false);
  const errorRef = useRef(onError);
  errorRef.current = onError;

  const load = () => {
    setFailed(false);
    let alive = true;
    listTrips()
      .then((list) => alive && setTrips(list))
      .catch((e) => {
        // The list is closed: its error has no place on the next screen. An ended session always counts
        if (!alive && !(e instanceof SessionExpiredError)) return;
        setFailed(true);
        errorRef.current(e);
      });
    return () => {
      alive = false;
    };
  };
  useEffect(load, []);

  const next = trips && nextTrip(trips);
  const title = next ? next.city : t.myTrips;
  const line = next ? when(next, t) : failed ? t.trips.failed : trips === null ? t.loading : trips.length === 0 ? t.trips.none : "";

  return (
    <div className="screen page">
      <div className="backdrop">
        <Still light={name} />
      </div>
      <div className="veil" />
      <div className="say">
        <h1 className="xl" style={{ "--n": title.length } as CSSProperties}>{title}</h1>
        {line && <p className="l" role="status">{line}</p>}
        {next && (
          <p>
            {tripDates(next, t)}, {next.travelers} {t.people}
          </p>
        )}
        <div className="acts">
          <Glass as="button" className="pill primary" onClick={next ? () => onOpen(next.id) : failed ? load : onNew}>
            {next ? t.openTrip : failed ? t.tryAgain : t.trips.plan}
          </Glass>
        </div>
      </div>
      {trips && trips.length > 0 && (
        <Glass as="section" read plain={narrow} className="plan" aria-label={t.myTrips}>
          <header className="panel-head">
            <h2>{t.trips.all}</h2>
            {next && (
              <button type="button" className="in-glass btn" onClick={onNew}>
                {t.newTrip}
              </button>
            )}
          </header>
          <ul className="scroll trips">
            {trips.map((trip) => (
              <Row key={trip.id} trip={trip} onOpen={() => onOpen(trip.id)} />
            ))}
          </ul>
        </Glass>
      )}
    </div>
  );
}
