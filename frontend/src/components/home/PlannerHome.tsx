import { useEffect, useState } from "react";
import { listTrips, SessionExpiredError } from "../../api";
import { useT } from "../../i18n";
import { useDaylight, useEvening } from "../../lib/daylight";
import type { Trip, TripInput } from "../../types";
import Glass from "../Glass";
import Still from "../map/Still";
import TripForm from "./TripForm";

interface Props {
  defaults?: TripInput;
  onSubmit: (input: Omit<TripInput, "language">) => void;
  busy: boolean;
  onOpenTrip: (tripId: string) => void;
  onError: (e: unknown) => void;
}

/** The first screen after signing in: the form, and a way back to the last trips. */
export default function PlannerHome({ defaults, onSubmit, busy, onOpenTrip, onError }: Props) {
  const t = useT();
  const { sun, name } = useEvening();
  useDaylight(sun);
  const [recent, setRecent] = useState<Trip[]>([]);

  useEffect(() => {
    let alive = true;
    listTrips()
      .then((trips) => alive && setRecent(trips.slice(0, 3)))
      .catch((e) => {
        // The shortcuts are optional, so only an ended session matters, before the form is filled in
        if (alive && e instanceof SessionExpiredError) onError(e);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="screen page brief">
      <div className="backdrop">
        <Still light={name} />
      </div>
      <div className="veil" />
      <TripForm defaults={defaults} onSubmit={onSubmit} busy={busy} />
      {recent.length > 0 && (
        <Glass className="nav recent">
          <span className="who">{t.lastTrips}</span>
          {recent.map((trip) => (
            <button key={trip.id} type="button" onClick={() => onOpenTrip(trip.id)}>
              {trip.city}
            </button>
          ))}
        </Glass>
      )}
    </div>
  );
}
