import type { ReactNode } from "react";
import { useT } from "../../i18n";
import { tripDates } from "../../lib/tripSummary";
import type { Trip } from "../../types";

export default function PanelHead({ trip, children }: { trip: Trip; children?: ReactNode }) {
  const t = useT();
  return (
    <header className="panel-head">
      <div>
        <h2>{trip.city}</h2>
        <p className="xs soft">
          {tripDates(trip, t)}, {trip.travelers} {t.people}
        </p>
      </div>
      {children}
    </header>
  );
}
