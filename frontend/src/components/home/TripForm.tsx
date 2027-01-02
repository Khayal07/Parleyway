import { useState, type CSSProperties } from "react";
import { INTEREST_KEYS, useT } from "../../i18n";
import { fill } from "../../lib/lodging";
import type { TripInput } from "../../types";
import { useNarrow } from "../../hooks/useNarrow";
import Glass from "../Glass";

// Same limits as the backend (schemas.py)
const MAX_DAYS = 7;
const MAX_PLACES = 5;
const MAX_PLACE_LENGTH = 80;
const MAX_CITY_LENGTH = 100;
const MAX_BUDGET = 10_000_000;
const PACES = ["relaxed", "normal", "intense"] as const;

// Sətir-sətir yer siyahısı → təmizlənmiş massiv
const parsePlaces = (text: string) =>
  text
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

/** Today where the user is, as a date field wants it (toISOString alone would be the day in UTC). */
function today(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

interface Props {
  defaults?: TripInput; // what was typed for a trip that failed
  onSubmit: (input: Omit<TripInput, "language">) => void;
  busy: boolean;
}

export default function TripForm({ defaults, onSubmit, busy }: Props) {
  const t = useT();
  const narrow = useNarrow();
  const [city, setCity] = useState(defaults?.city ?? "");
  const [startDate, setStartDate] = useState(defaults?.start_date ?? "");
  const [endDate, setEndDate] = useState(defaults?.end_date ?? "");
  const [budget, setBudget] = useState(String(defaults?.budget ?? ""));
  const [currency, setCurrency] = useState(defaults?.currency ?? "USD");
  const [travelers, setTravelers] = useState(String(defaults?.travelers ?? 2));
  const [interests, setInterests] = useState<string[]>(defaults?.interests ?? []);
  const [mustVisitText, setMustVisitText] = useState((defaults?.must_visit ?? []).join("\n"));
  const [avoidText, setAvoidText] = useState((defaults?.avoid ?? []).join("\n"));
  const [pace, setPace] = useState(defaults?.pace ?? "normal");
  const [arrivalTime, setArrivalTime] = useState(defaults?.arrival_time ?? "");
  const [departureTime, setDepartureTime] = useState(defaults?.departure_time ?? "");
  const [error, setError] = useState<{ key: "errDates" | "errMaxDays" | "errMaxPlaces" | "errLongPlace"; n?: number }>();

  const toggleInterest = (i: string) =>
    setInterests((prev) => (prev.includes(i) ? prev.filter((x) => x !== i) : [...prev, i]));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(undefined);
    const days = (new Date(endDate).getTime() - new Date(startDate).getTime()) / 86400000 + 1;
    if (isNaN(days) || days < 1) return setError({ key: "errDates" });
    if (days > MAX_DAYS) return setError({ key: "errMaxDays", n: MAX_DAYS });
    const mustVisit = parsePlaces(mustVisitText);
    const avoid = parsePlaces(avoidText);
    if (mustVisit.length > MAX_PLACES || avoid.length > MAX_PLACES)
      return setError({ key: "errMaxPlaces", n: MAX_PLACES });
    if ([...mustVisit, ...avoid].some((name) => name.length > MAX_PLACE_LENGTH))
      return setError({ key: "errLongPlace", n: MAX_PLACE_LENGTH });
    onSubmit({
      city: city.trim(),
      start_date: startDate,
      end_date: endDate,
      budget: Number(budget),
      currency,
      travelers: Number(travelers),
      interests,
      must_visit: mustVisit,
      avoid,
      pace,
      arrival_time: arrivalTime || null,
      departure_time: departureTime || null,
    });
  };

  // Only how it starts: a field that is emptied again must not close the section around it
  const [optional] = useState(!!(mustVisitText || avoidText || arrivalTime || departureTime));

  return (
    <form onSubmit={handleSubmit}>
      <div className="say">
        <label className="l" htmlFor="city">{t.formTitle}</label>
        <div className="city-field" style={{ "--n": Math.max(7, (city || t.cityPlaceholder).length) } as CSSProperties}>
          <input
            id="city"
            className="xl"
            required
            minLength={2}
            maxLength={MAX_CITY_LENGTH}
            autoComplete="off"
            placeholder={t.cityPlaceholder}
            value={city}
            onChange={(e) => setCity(e.target.value)}
          />
        </div>
        <p className="lead">{t.formSubtitle}</p>
      </div>

      <Glass as="section" read plain={narrow} className="plan" aria-label={t.details}>
        <div className="scroll stack">
          <div className="two">
            <label className="field">
              <span>{t.startDate}</span>
              <input type="date" required min={today()} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </label>
            <label className="field">
              <span>{t.endDate}</span>
              <input type="date" required min={startDate || today()} value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            </label>
          </div>
          <div className="two">
            <div className="field">
              <label className="legend" htmlFor="budget">{t.budget}</label>
              <input id="budget" type="number" inputMode="decimal" min={1} max={MAX_BUDGET} required placeholder="500"
                value={budget} onChange={(e) => setBudget(e.target.value)} />
            </div>
            <label className="field">
              <span>{t.currency}</span>
              <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
                {["USD", "EUR", "AZN"].map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
          </div>
          <label className="field">
            <span>{t.travelers}</span>
            <input type="number" min={1} max={20} required value={travelers} onChange={(e) => setTravelers(e.target.value)} />
          </label>
          <div role="group" aria-labelledby="interests-label">
            <span className="legend" id="interests-label">{t.interests}</span>
            <div className="chips">
              {INTEREST_KEYS.map((key) => (
                <button key={key} type="button" onClick={() => toggleInterest(key)} aria-pressed={interests.includes(key)}>
                  {t.interestLabels[key]}
                </button>
              ))}
            </div>
          </div>
          <div>
            <span className="legend" id="pace-label">{t.pace}</span>
            <div className="choice" role="group" aria-labelledby="pace-label">
              {PACES.map((p) => (
                <button key={p} type="button" onClick={() => setPace(p)} aria-pressed={pace === p}>
                  {p === "relaxed" ? t.paceRelaxed : p === "normal" ? t.paceNormal : t.paceIntense}
                </button>
              ))}
            </div>
          </div>
          <details className="more-fields" open={optional || undefined}>
            <summary>{t.moreFields}</summary>
            <div className="stack">
              <div>
                <div className="two">
                  <label className="field">
                    <span>{t.arrivalTime}</span>
                    <input type="time" aria-describedby="flight-hint" value={arrivalTime} onChange={(e) => setArrivalTime(e.target.value)} />
                  </label>
                  <label className="field">
                    <span>{t.departureTime}</span>
                    <input type="time" aria-describedby="flight-hint" value={departureTime} onChange={(e) => setDepartureTime(e.target.value)} />
                  </label>
                </div>
                <p id="flight-hint" className="hint">{t.flightTimesHint}</p>
              </div>
              <label className="field">
                <span>{t.mustVisit}</span>
                <textarea rows={2} placeholder={t.mustVisitHint} value={mustVisitText} onChange={(e) => setMustVisitText(e.target.value)} />
              </label>
              <label className="field">
                <span>{t.avoidPlaces}</span>
                <textarea rows={2} placeholder={t.avoidHint} value={avoidText} onChange={(e) => setAvoidText(e.target.value)} />
              </label>
            </div>
          </details>
        </div>
        <div className="bar stack">
          {error && (
            <p role="alert" className="wrong">
              {fill(t[error.key], { n: error.n ?? "" })}
            </p>
          )}
          <button type="submit" disabled={busy} className="in-glass btn solid wide">
            {busy ? t.submitBusy : t.submit}
          </button>
        </div>
      </Glass>
    </form>
  );
}
