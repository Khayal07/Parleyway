import type { useBudgetSim } from "../../hooks/useBudgetSim";
import { useT } from "../../i18n";
import { budgetFromItinerary } from "../../lib/budget";
import { fill, isV2 } from "../../lib/lodging";
import { money } from "../../lib/money";
import type { Itinerary, Trip } from "../../types";

interface Props {
  trip: Trip;
  itinerary: Itinerary; // the plan on screen: while the simulator is open, the cheaper one
  sim: ReturnType<typeof useBudgetSim>;
  canSimulate: boolean;
  onSimulate: () => void;
  onTalk?: () => void;
}

/** What is left of the budget and where the rest goes, and the simulator for a smaller budget. */
export default function MoneyFoot({ trip, itinerary, sim, canSimulate, onSimulate, onTalk }: Props) {
  const t = useT();
  const { lodging, transfers, food, fun, reserve, over } = budgetFromItinerary(itinerary, trip);
  const parts = [
    [t.parts.transfers, transfers],
    [t.parts.lodging, lodging],
    [t.parts.food, food],
    [t.parts.fun, fun],
  ] as const;
  const spent = parts.filter(([, sum]) => sum > 0);
  const least = over && isV2(itinerary.lodging) ? itinerary.lodging.min_budget : undefined;

  if (canSimulate && sim.target != null && sim.range) {
    const { min, max } = sim.range;
    const removed = sim.preview?.removed ?? [];
    const changed = sim.preview?.changed ?? false;
    return (
      <footer className="money">
        <p className="l num">
          {Math.round(sim.target)} <small>{fill(t.sim.budget, { currency: trip.currency })}</small>
        </p>
        <input
          type="range"
          className="slider"
          min={min}
          max={max}
          step={Math.max(1, Math.round((max - min) / 100))}
          value={sim.target}
          onChange={(e) => sim.setTarget(Number(e.target.value))}
          style={{ "--at": `${((sim.target - min) / Math.max(1, max - min)) * 100}%` } as React.CSSProperties}
          aria-label={t.sim.hint}
        />
        <p className="xs soft" role="status">
          {changed ? fill(t.sim.removed, { names: removed.join(", ") }) : t.sim.same}
        </p>
        <div className="acts-row">
          <button type="button" className="in-glass btn solid" onClick={sim.apply} disabled={!changed || sim.applying}>
            {sim.applying ? t.sim.applying : t.sim.apply}
          </button>
          <button type="button" className="in-glass btn" onClick={() => sim.setComparing(true)} disabled={!changed}>
            {t.sim.compare}
          </button>
          <button type="button" className="in-glass btn" onClick={sim.close}>
            {t.cancel}
          </button>
        </div>
      </footer>
    );
  }

  return (
    <footer className="money">
      <p className="l num">
        {money(Math.round(Math.abs(reserve)))}{" "}
        <small>{fill(over ? t.money.overOf : t.money.leftOf, { currency: trip.currency, budget: money(trip.budget) })}</small>
      </p>
      <div className="split" aria-hidden="true">
        {spent.map(([name, sum]) => (
          <i key={name} style={{ flex: sum }} />
        ))}
        {reserve > 0 && <i className="rest" style={{ flex: reserve }} />}
      </div>
      <p className="xs soft">{spent.map(([name, sum]) => `${name} ${Math.round(sum)}`).join(", ")}</p>
      {least != null && <p className="xs">{fill(t.money.least, { sum: money(least), currency: trip.currency })}</p>}
      <div className="acts-row">
        {canSimulate && (
          <button type="button" className="in-glass btn" onClick={onSimulate}>
            {sim.applied ? t.sim.applied : t.sim.open}
          </button>
        )}
        {onTalk && (
          <button type="button" className="btn link" onClick={onTalk}>
            {t.seeTalk}
          </button>
        )}
      </div>
    </footer>
  );
}
