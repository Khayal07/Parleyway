import { useState } from "react";
import { INTEREST_KEYS, useT } from "../i18n";
import { fill } from "../lib/lodging";
import type { TripInput } from "../types";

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

  const field =
    "w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink outline-none transition-colors placeholder:text-muted focus:border-accent focus:ring-2 focus:ring-accent/20";
  const label = "mb-1 block font-mono text-[11px] tracking-wider text-muted uppercase";

  return (
    <form
      onSubmit={handleSubmit}
      className="mr-1.5 rounded-md border border-ink bg-bg p-5 shadow-[6px_6px_0_var(--color-ink)] sm:mr-0 sm:p-8 sm:shadow-[8px_8px_0_var(--color-ink)]"
    >
      <span className="font-mono text-[11px] tracking-[0.18em] text-primary-deep sm:text-xs">{t.home.eyebrow}</span>
      <h2 className="mt-2 font-display text-[30px] font-medium leading-tight tracking-tight sm:text-[38px]">{t.formTitle}</h2>
      <p className="mb-6 mt-1.5 text-sm text-muted sm:text-[15px]">{t.formSubtitle}</p>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className={label} htmlFor="city">{t.city}</label>
          <input id="city" className={field} required minLength={2} maxLength={MAX_CITY_LENGTH} placeholder={t.cityPlaceholder}
            value={city} onChange={(e) => setCity(e.target.value)} />
        </div>
        <div>
          <label className={label} htmlFor="start">{t.startDate}</label>
          <input id="start" type="date" className={field} required min={today()}
            value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </div>
        <div>
          <label className={label} htmlFor="end">{t.endDate}</label>
          <input id="end" type="date" className={field} required min={startDate || today()}
            value={endDate} onChange={(e) => setEndDate(e.target.value)} />
        </div>
        <div>
          <label className={label} htmlFor="arrival">{t.arrivalTime}</label>
          <input id="arrival" type="time" className={field} aria-describedby="flight-hint"
            value={arrivalTime} onChange={(e) => setArrivalTime(e.target.value)} />
        </div>
        <div>
          <label className={label} htmlFor="departure">{t.departureTime}</label>
          <input id="departure" type="time" className={field} aria-describedby="flight-hint"
            value={departureTime} onChange={(e) => setDepartureTime(e.target.value)} />
        </div>
        <p id="flight-hint" className="-mt-2 text-xs text-muted sm:col-span-2">{t.flightTimesHint}</p>
        <div>
          <label className={label} htmlFor="budget">{t.budget}</label>
          <div className="flex gap-2">
            <input id="budget" type="number" min={1} max={MAX_BUDGET} className={field} required placeholder="500"
              value={budget} onChange={(e) => setBudget(e.target.value)} />
            <select
              aria-label={t.currency}
              className="rounded-lg border border-line bg-bg px-2 text-sm text-ink outline-none transition-colors focus:border-accent focus:ring-2 focus:ring-accent/20"
              value={currency} onChange={(e) => setCurrency(e.target.value)}
            >
              {["USD", "EUR", "AZN"].map((c) => <option key={c}>{c}</option>)}
            </select>
          </div>
        </div>
        <div>
          <label className={label} htmlFor="travelers">{t.travelers}</label>
          <input id="travelers" type="number" min={1} max={20} className={field} required
            value={travelers} onChange={(e) => setTravelers(e.target.value)} />
        </div>
        <div className="sm:col-span-2">
          <span className={label}>{t.interests}</span>
          <div className="flex flex-wrap gap-2">
            {INTEREST_KEYS.map((key) => {
              const active = interests.includes(key);
              return (
                <button
                  key={key} type="button" onClick={() => toggleInterest(key)} aria-pressed={active}
                  className={`rounded-full border px-3.5 py-2 text-sm transition-all active:translate-y-px ${
                    active
                      ? "border-primary bg-primary text-white shadow-panel"
                      : "border-line bg-bg text-ink hover:-translate-y-px hover:border-muted hover:shadow-panel"
                  }`}
                >
                  {t.interestLabels[key]}
                </button>
              );
            })}
          </div>
        </div>
        <div className="sm:col-span-2">
          <span className={label} id="pace-label">{t.pace}</span>
          <div
            className="inline-flex overflow-hidden rounded-lg border border-line font-mono text-xs"
            role="group"
            aria-labelledby="pace-label"
          >
            {PACES.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPace(p)}
                aria-pressed={pace === p}
                className={`px-3.5 py-2 transition-colors ${
                  pace === p ? "bg-ink text-white" : "text-muted hover:text-ink"
                }`}
              >
                {p === "relaxed" ? t.paceRelaxed : p === "normal" ? t.paceNormal : t.paceIntense}
              </button>
            ))}
          </div>
        </div>
        <div>
          <label className={label} htmlFor="must-visit">{t.mustVisit}</label>
          <textarea
            id="must-visit"
            rows={2}
            className={`${field} resize-y`}
            placeholder={t.mustVisitHint}
            value={mustVisitText}
            onChange={(e) => setMustVisitText(e.target.value)}
          />
        </div>
        <div>
          <label className={label} htmlFor="avoid">{t.avoidPlaces}</label>
          <textarea
            id="avoid"
            rows={2}
            className={`${field} resize-y`}
            placeholder={t.avoidHint}
            value={avoidText}
            onChange={(e) => setAvoidText(e.target.value)}
          />
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-4 text-sm text-alert">
          {fill(t[error.key], { n: error.n ?? "" })}
        </p>
      )}

      <button
        type="submit" disabled={busy}
        className="mt-6 w-full rounded-lg bg-primary px-4 py-3 text-base font-semibold text-white shadow-panel transition-all hover:bg-primary-deep active:translate-y-px disabled:opacity-50"
      >
        {busy ? t.submitBusy : t.submit}
      </button>
    </form>
  );
}
