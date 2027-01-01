import { useState } from "react";
import { shareTrip, unshareTrip } from "../api";
import { useAgentStatuses } from "../hooks/useAgentStatuses";
import { useFlash } from "../hooks/useFlash";
import { useLivePoints } from "../hooks/useLivePoints";
import { useT } from "../i18n";
import type { Phase } from "../streamState";
import type { AgentMsg, Itinerary, Trip } from "../types";
import MapCanvas from "./MapCanvas";
import AgentNodeBar from "./warroom/AgentNodeBar";
import ConflictBadge from "./warroom/ConflictBadge";
import ConsensusStream from "./warroom/ConsensusStream";

interface Props {
  trip: Trip; // keyed by trip id in App: the state below belongs to one trip
  phase: Phase;
  status: string;
  messages: AgentMsg[];
  itinerary: Itinerary | null;
  cityCenter: [number, number] | null;
  selectedDay: number;
  onSelectDay: (day: number) => void;
  onItineraryChange: (it: Itinerary) => void;
  onError: (e: unknown) => void;
  onSuccess: () => void;
  onRetry?: () => void; // the trip is waiting and can be started again
  readOnly?: boolean;
}

export default function MissionControl({
  trip,
  phase,
  status,
  messages,
  itinerary,
  cityCenter,
  selectedDay,
  onSelectDay,
  onItineraryChange,
  onError,
  onSuccess,
  onRetry,
  readOnly = false,
}: Props) {
  const t = useT();
  const [shared, setShared] = useState(Boolean(trip.shared));
  const [copied, flashCopied] = useFlash();
  const [unshared, flashUnshared] = useFlash();
  // On a phone a finished trip opens with the plan, a running one with the agents
  const [mobileTab, setMobileTab] = useState<"war" | "map">(phase === "done" ? "map" : "war");

  const withinBudget = itinerary != null && itinerary.total_cost <= trip.budget;
  const { statuses, conflicts } = useAgentStatuses(messages, status, withinBudget);
  const live = useLivePoints(messages, itinerary);

  const handleUnshare = async () => {
    try {
      await unshareTrip(trip.id);
      onSuccess();
      setShared(false);
      flashUnshared();
    } catch (e) {
      onError(e);
    }
  };

  const handleShare = async () => {
    try {
      const { token } = await shareTrip(trip.id);
      onSuccess();
      setShared(true);
      const url = `${window.location.origin}/?share=${token}`;
      try {
        await navigator.clipboard.writeText(url);
        flashCopied();
      } catch {
        window.prompt(t.share, url); // clipboard icazəsi olmayanda linki əl ilə köçürmək üçün
      }
    } catch (e) {
      onError(e);
    }
  };

  const tabBtn = (tab: "war" | "map", label: string) => (
    <button
      onClick={() => setMobileTab(tab)}
      aria-pressed={mobileTab === tab}
      className={`flex-1 rounded-lg border px-3 py-2 font-mono text-xs uppercase tracking-wider transition-colors ${
        mobileTab === tab ? "border-ink bg-ink text-white" : "border-line bg-bg text-muted"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Mobil tab keçidi — lg-dən aşağıda split-screen sığmır */}
      <div className="mb-3 flex gap-1.5 lg:hidden">
        {tabBtn("war", t.tabWarRoom)}
        {tabBtn("map", t.tabMap)}
      </div>

      <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(340px,35fr)_65fr]">
        {/* Sol: Agent War Room */}
        <section
          className={`${mobileTab === "war" ? "flex" : "hidden"} min-h-0 flex-col gap-3 lg:flex`}
        >
          <div className="panel flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-3">
            <h2 className="font-display text-xl font-semibold">{trip.city}</h2>
            <span className="font-mono text-xs text-muted">
              {trip.start_date} → {trip.end_date}
            </span>
            <span className="font-mono text-xs text-muted">
              {trip.budget} {trip.currency} · {trip.travelers} {t.people}
            </span>
            {!readOnly && phase === "done" && (
              <span className="ml-auto flex items-center gap-1.5">
                {unshared && <span className="font-mono text-[11px] text-muted">✓ {t.unshared}</span>}
                {shared && !copied && (
                  <button
                    onClick={handleUnshare}
                    title={t.unshareHint}
                    className="rounded-lg border border-line px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider text-muted transition-all hover:border-alert/40 hover:bg-alert/10 hover:text-alert active:translate-y-px"
                  >
                    {t.unshare}
                  </button>
                )}
                <button
                  onClick={handleShare}
                  className={`rounded-lg border border-line px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider transition-all hover:bg-surface active:translate-y-px ${
                    copied ? "text-ok" : "text-primary-deep"
                  }`}
                >
                  {copied ? `✓ ${t.shareCopied}` : t.share}
                </button>
              </span>
            )}
            {readOnly && (
              <span className="ml-auto rounded-md bg-surface-2 px-2 py-0.5 font-mono text-[10px] tracking-widest text-muted">
                {t.viewOnly}
              </span>
            )}
          </div>
          <AgentNodeBar statuses={statuses} />
          <ConflictBadge conflicts={conflicts} />
          <ConsensusStream messages={messages} phase={phase} onRetry={onRetry} />
        </section>

        {/* Sağ: tam-ekran radar xəritə + HUD */}
        <section
          className={`${
            mobileTab === "map" ? "flex" : "hidden"
          } panel relative min-h-0 flex-col overflow-hidden lg:flex`}
        >
          <div className="min-h-0 flex-1">
            <MapCanvas
              trip={trip}
              phase={phase}
              itinerary={itinerary}
              live={live}
              cityCenter={cityCenter}
              selectedDay={selectedDay}
              onSelectDay={onSelectDay}
              onItineraryChange={onItineraryChange}
              onError={onError}
              visible={mobileTab === "map"}
              readOnly={readOnly}
            />
          </div>
        </section>
      </div>
    </div>
  );
}
