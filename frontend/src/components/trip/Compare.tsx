import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useDialog } from "../../hooks/useDialog";
import { useT } from "../../i18n";
import { budgetFromItinerary } from "../../lib/budget";
import { fill } from "../../lib/lodging";
import type { Itinerary, Trip } from "../../types";
import Glass from "../Glass";
import Icon from "../Icon";

interface Props {
  base: Itinerary;
  cheaper: Itinerary;
  removed: string[];
  trip: Trip;
  onClose: () => void;
}

/** The plan as it is and the plan for a smaller budget, side by side. */
export default function Compare({ base, cheaper, removed, trip, onClose }: Props) {
  const t = useT();
  useEffect(() => {
    // Nothing behind the dialog can be reached; before useDialog, which gives the focus back to the page
    const page = document.querySelector(".app-screen");
    page?.setAttribute("inert", "");
    return () => page?.removeAttribute("inert");
  }, []);
  useDialog(onClose);
  const cost = (it: Itinerary) => Math.round(budgetFromItinerary(it, trip).spent);
  const count = (it: Itinerary) => it.days.reduce((n, d) => n + d.items.length, 0);

  return createPortal(
    <div className="scrim print:hidden" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <Glass as="section" read role="dialog" aria-modal="true" aria-label={t.sim.compareTitle} className="dialog">
        <button type="button" autoFocus className="in-glass btn icon-btn shut" onClick={onClose} aria-label={t.close}>
          <Icon name="close" />
        </button>
        <h2 className="l">{fill(t.sim.saves, { sum: cost(base) - cost(cheaper), currency: trip.currency })}</h2>
        <table className="compare num">
          <thead>
            <tr>
              <td />
              <th scope="col">{t.sim.now}</th>
              <th scope="col">{t.sim.cheaper}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">{t.totalCost}</th>
              <td>{cost(base)}</td>
              <td>{cost(cheaper)}</td>
            </tr>
            <tr>
              <th scope="row">{t.stops}</th>
              <td>{count(base)}</td>
              <td>{count(cheaper)}</td>
            </tr>
            {base.days.map((d, n) => (
              <tr key={d.day}>
                <th scope="row">
                  {t.day} {d.day}
                </th>
                <td>{d.items.length}</td>
                <td>{cheaper.days[n].items.length}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {removed.length > 0 && <p>{fill(t.sim.removed, { names: removed.join(", ") })}</p>}
      </Glass>
    </div>,
    document.body,
  );
}
