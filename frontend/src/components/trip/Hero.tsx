import type { CSSProperties } from "react";
import { useCount } from "../../hooks/useCount";
import { useT } from "../../i18n";
import { budgetFromItinerary } from "../../lib/budget";
import { clock, type DayPage, type Moment, type Now } from "../../lib/daybook";
import { fill } from "../../lib/lodging";
import { money } from "../../lib/money";
import type { Phase } from "../../streamState";
import type { Itinerary, Trip } from "../../types";

/** The size of the biggest words depends on how long they are, see .xl in styles/base.css. */
const long = (letters: number) => ({ "--n": Math.max(5, letters) }) as CSSProperties;

function Amount({ value, unit }: { value: number; unit: string }) {
  const shown = Math.round(useCount(value));
  return (
    <h1 className="xl num" data-avoid="" style={long(String(Math.round(value)).length + 2)}>
      {shown}
      <small>{unit}</small>
    </h1>
  );
}

/** The price against the budget: the part above it is striped. */
function Meter({ total, budget, label }: { total: number; budget: number; label: string }) {
  const end = Math.max(total, budget) * 1.15;
  const at = (n: number) => `${(n / end) * 100}%`;
  return (
    <div className="meter" role="img" aria-label={label} data-avoid="">
      <i style={{ width: at(Math.min(total, budget)) }} />
      {total > budget && <i className="over" style={{ left: at(budget), width: at(total - budget) }} />}
      <b style={{ left: at(budget) }}>{money(budget)}</b>
    </div>
  );
}

interface TalkProps {
  trip: Trip;
  total: number | null;
  phase: Phase;
  started: boolean;
}

/** While they argue: what the plan costs now. */
export function TalkHero({ trip, total, phase, started }: TalkProps) {
  const t = useT();
  const { budget, currency } = trip;
  const left = total == null ? null : Math.round(budget - total);
  const verdict =
    left == null
      ? t.money.yourBudget
      : left === 0
        ? t.money.exact
        : fill(left < 0 ? t.money.over : t.money.under, { sum: Math.abs(left), currency });
  const line = phase === "failed" ? t.failed : phase === "waiting" && !started ? t.waitingForAgents : verdict;
  return (
    <div className="say">
      <Amount value={total ?? budget} unit={currency} />
      <p className="l" data-avoid="" aria-live="polite">{line}</p>
      <Meter total={total ?? 0} budget={budget} label={`${verdict}. ${fill(t.money.ofBudget, { budget: money(budget), currency })}`} />
    </div>
  );
}

interface PlanProps {
  trip: Trip;
  itinerary: Itinerary;
  pages: DayPage[];
  moment: Moment | null;
  now: Now | null;
  /** The budget that the simulator tries out, or null. */
  target: number | null;
  hidden: boolean;
}

/** The finished plan: the clock and what happens then, or the money of the whole trip. */
export function PlanHero({ trip, itinerary, pages, moment, now, target, hidden }: PlanProps) {
  const t = useT();
  const { currency } = trip;

  if (!moment || !now) {
    const { reserve, spent, over } = budgetFromItinerary(itinerary, trip);
    const stops = itinerary.days.reduce((n, d) => n + d.items.length, 0);
    return (
      <div className="say" hidden={hidden}>
        <Amount value={target != null ? spent : Math.abs(reserve)} unit={currency} />
        <p className="l" data-avoid="">
          {target != null
            ? fill(t.money.ofBudget, { budget: Math.round(target), currency })
            : fill(over ? t.money.overOf : t.money.leftOf, { currency: "", budget: money(trip.budget) }).trim()}
        </p>
        <p data-avoid="">{fill(t.stopsInDays, { stops, days: itinerary.days.length })}</p>
      </div>
    );
  }

  const { row, next, way } = now;
  const tomorrow = pages[pages.findIndex((p) => p.day === moment.day) + 1]?.rows[0];
  const title = row
    ? row.title
    : way
      ? way.place.startsWith("hotel")
        ? t.backToHotel
        : fill(way.kind === "ride" ? t.rideTo : t.walkTo, { place: next?.title ?? "" })
      : next
        ? t.freeTime
        : t.nothingPlanned;
  const price = row?.cost ? `${money(row.cost)} ${currency} ${t.perPerson}` : t.freeEntry;
  const detail = row
    ? row.item
      ? fill(t.until, { time: clock(row.end), price })
      : row.note
    : way && next
      ? fill(t.thereAt, { time: clock(next.start) })
      : next
      ? fill(t.nextAt, { place: next.title, time: clock(next.start) })
      : tomorrow
        ? `${t.tomorrow}: ${fill(t.nextAt, { place: tomorrow.title, time: clock(tomorrow.start) })}`
        : "";
  return (
    <div className="say" hidden={hidden}>
      <h1 className="xl num" data-avoid="">{clock(moment.t)}</h1>
      <p className="l" data-avoid="">{title}</p>
      {detail && <p data-avoid="">{detail}</p>}
    </div>
  );
}
