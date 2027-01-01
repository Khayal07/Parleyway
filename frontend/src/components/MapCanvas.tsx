import type L from "leaflet";
import { useReducedMotion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useBudgetSim } from "../hooks/useBudgetSim";
import type { LiveProposal } from "../hooks/useLivePoints";
import { useNarrow } from "../hooks/useNarrow";
import { useT } from "../i18n";
import { budgetFromItinerary, budgetFromLive } from "../lib/budget";
import { freeCentre, mapPadding } from "../lib/mapPadding";
import type { Phase } from "../streamState";
import type { Itinerary, ItineraryItem, Trip } from "../types";
import DayButtons from "./DayButtons";
import ABCompare from "./hud/ABCompare";
import BudgetGauge from "./hud/BudgetGauge";
import BudgetSlider from "./hud/BudgetSlider";
import ItineraryDrawer, { DRAWER_WIDTH } from "./hud/ItineraryDrawer";
import TimelineScrubber, { type ScrubStop } from "./hud/TimelineScrubber";
import ItineraryPanel from "./ItineraryPanel";
import MapView from "./MapView";

interface Props {
  trip: Trip;
  phase: Phase;
  itinerary: Itinerary | null;
  live: LiveProposal | null;
  cityCenter: [number, number] | null;
  selectedDay: number;
  onSelectDay: (day: number) => void;
  onItineraryChange: (it: Itinerary) => void;
  onError: (e: unknown) => void;
  visible?: boolean; // the map's own tab on a phone
  readOnly?: boolean; // paylaşma görünüşü — drag&drop redaktəsi bağlıdır
}

// Tam-ekran xəritə + üstündə HUD qatı (solid panellər)
export default function MapCanvas({
  trip,
  phase,
  itinerary,
  live,
  cityCenter,
  selectedDay,
  onSelectDay,
  onItineraryChange,
  onError,
  visible = true,
  readOnly = false,
}: Props) {
  const t = useT();
  const reducedMotion = useReducedMotion();
  const narrow = useNarrow();
  const mapRef = useRef<L.Map | null>(null);
  const daysRef = useRef<HTMLDivElement>(null);
  const panelsRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const fitEnabledRef = useRef(true);
  const [drawerOpen, setDrawerOpen] = useState(phase === "done");
  const [playing, setPlaying] = useState(false);
  const [focus, setFocus] = useState<{ key: string; n: number } | null>(null);
  const sim = useBudgetSim(trip, itinerary, onItineraryChange, onError);
  const shown = sim.preview?.itinerary ?? itinerary;
  const canSimulate = phase === "done" && !readOnly && itinerary != null;

  // Panellərin altında qalan hissə: marşrut və seçilən yer görünən hissəyə düşsün
  const getPadding = () => {
    const map = mapRef.current!.getContainer().getBoundingClientRect();
    const rect = (el: HTMLElement | null) => el?.getBoundingClientRect();
    return mapPadding(
      { x: map.width, y: map.height },
      {
        right: drawerOpen ? DRAWER_WIDTH : 0,
        bottom: map.bottom - (rect(timelineRef.current)?.top ?? map.bottom),
        top: (rect(daysRef.current)?.bottom ?? map.top) - map.top,
        panels: {
          width: (rect(panelsRef.current)?.right ?? map.left) - map.left,
          height: (rect(panelsRef.current)?.bottom ?? map.top) - map.top,
        },
      },
    );
  };

  /** Brings a place to the middle of the part of the map that nothing covers. */
  const moveTo = (lat: number, lon: number, zoom: number, smooth = true) => {
    const map = mapRef.current;
    if (!map) return;
    const [dx, dy] = freeCentre(getPadding());
    const centre = map.unproject(map.project([lat, lon], zoom).subtract([dx, dy]), zoom);
    if (smooth && !reducedMotion) map.flyTo(centre, zoom, { duration: 0.8 });
    else map.setView(centre, zoom, { animate: false });
  };

  // Siyahıdakı yerə klik: kamera ora uçur, popup açılır
  const focusItem = (day: number, item: ItineraryItem) => {
    if (item.lat == null || item.lon == null) return;
    fitEnabledRef.current = false;
    setPlaying(false);
    if (narrow) setDrawerOpen(false); // mobildə panel xəritəni tam örtür
    moveTo(item.lat, item.lon, Math.max(mapRef.current?.getZoom() ?? 0, 16));
    setFocus({ key: `${day}-${item.name}`, n: Date.now() });
  };

  // Gün filtri dəyişəndə FitBounds yenidən aktivləşir və animasiya dayanır. Not in an effect:
  // the map's own effects run first and would still see the old value
  const selectDay = (day: number) => {
    fitEnabledRef.current = true;
    setPlaying(false);
    onSelectDay(day);
  };

  // done fazasına keçəndə drawer avtomatik açılır
  useEffect(() => {
    if (phase === "done") setDrawerOpen(true);
  }, [phase]);

  // Scrubber üçün xronoloji dayanacaqlar (yekun/preview və ya canlı təklif)
  const stops = useMemo<ScrubStop[]>(() => {
    if (shown) {
      const days = selectedDay === 0 ? shown.days : shown.days.filter((d) => d.day === selectedDay);
      return days.flatMap((d) =>
        d.items
          .filter((i) => i.lat != null && i.lon != null)
          .map((i) => ({ name: i.name, lat: i.lat!, lon: i.lon!, day: d.day })),
      );
    }
    return (live?.points ?? []).map((p) => ({ name: p.name, lat: p.lat, lon: p.lon, day: p.day }));
  }, [shown, live, selectedDay]);

  const alloc = useMemo(() => {
    if (shown) return budgetFromItinerary(shown, trip);
    if (live && live.points.length > 0) return budgetFromLive(live, trip);
    return null;
  }, [shown, live, trip]);

  const panel = shown && (
    <ItineraryPanel
      itinerary={shown}
      currency={trip.currency}
      selectedDay={selectedDay}
      onSelectDay={selectDay}
      tripId={trip.id}
      editable={canSimulate && !sim.preview}
      onChange={onItineraryChange}
      onError={onError}
      onFocusItem={cityCenter ? focusItem : undefined}
    />
  );

  if (!cityCenter) {
    // A plan without a single coordinate has no map, but it is still a plan
    if (panel) return <div className="h-full overflow-y-auto">{panel}</div>;
    return (
      <div className="flex h-full items-center justify-center bg-surface font-mono text-sm text-muted">
        {phase === "streaming" && <span className="typing-dot mr-2 h-2 w-2 rounded-full bg-primary" />}
        {phase === "streaming" ? t.signalAcquiring : phase === "waiting" ? t.waitingForAgents : t.noRoute}
      </div>
    );
  }

  // On a phone the open drawer covers everything: nothing behind it may be reached by keyboard
  const behindDrawer = narrow && drawerOpen && panel != null;
  const besideDrawer = !narrow && drawerOpen && panel != null;

  return (
    <div className="relative h-full">
      <div className="absolute inset-0" inert={behindDrawer}>
        <MapView
          center={cityCenter}
          itinerary={shown}
          selectedDay={selectedDay}
          currency={trip.currency}
          livePoints={live?.points}
          mapRef={mapRef}
          fitEnabledRef={fitEnabledRef}
          layout={`${visible} ${drawerOpen}`}
          getPadding={getPadding}
          playing={playing}
          onPlayEnd={() => setPlaying(false)}
          focus={focus}
        />
      </div>

      {/* HUD qatı — Leaflet pane-lərinin (max 700) üstündə */}
      <div className="pointer-events-none absolute inset-0 z-[1000]">
        {/* Sol sütun: gün filtri · büdcə · simulyator. On a phone the day buttons share the first
            line with the itinerary button, so they leave room for it */}
        <div
          inert={behindDrawer}
          style={{ maxWidth: besideDrawer ? `calc(100% - ${DRAWER_WIDTH + 12}px)` : undefined }}
          className="absolute inset-x-3 top-3 flex flex-col items-start gap-2 sm:right-auto [&>*]:pointer-events-auto"
        >
          {shown && (
            <div ref={daysRef} className="hud-panel mr-32 px-2 py-1.5 sm:mr-0">
              <DayButtons
                days={shown.days}
                selectedDay={selectedDay}
                onSelectDay={selectDay}
                className="gap-1"
                buttonClass="px-2.5 text-[11px]"
              />
            </div>
          )}
          {alloc && (
            <div ref={panelsRef} className="flex flex-col items-start gap-2">
              <BudgetGauge alloc={alloc} currency={trip.currency} />
              {canSimulate && sim.target != null && sim.range && (
                <BudgetSlider
                  min={sim.range.min}
                  max={sim.range.max}
                  value={sim.target}
                  spent={alloc.spent}
                  currency={trip.currency}
                  removedCount={sim.preview?.removed.length ?? 0}
                  changed={sim.preview?.changed ?? false}
                  applying={sim.applying}
                  onChange={sim.setTarget}
                  onApply={sim.apply}
                  onReset={sim.close}
                  onCompare={() => sim.setComparing(true)}
                />
              )}
              {canSimulate && sim.target == null && (
                <button
                  onClick={() => {
                    setPlaying(false);
                    sim.open();
                  }}
                  className="hud-panel px-3 py-2 text-left font-mono text-[11px] uppercase tracking-wider text-primary-deep transition-colors hover:bg-surface active:translate-y-px"
                >
                  {sim.applied ? `✓ ${t.applied}` : `⚖ ${t.budgetSim}`}
                </button>
              )}
            </div>
          )}
        </div>

        {stops.length > 1 && (
          <div
            ref={timelineRef}
            inert={behindDrawer}
            // Centred in the part of the map that the drawer leaves free
            style={{ right: besideDrawer ? DRAWER_WIDTH : 12 }}
            className="absolute bottom-3 left-3 mx-auto flex max-w-[560px] flex-col gap-2 [&>*]:pointer-events-auto"
          >
            {phase !== "streaming" && (
              <button
                onClick={() => setPlaying((p) => !p)}
                aria-pressed={playing}
                className="hud-panel flex items-center self-start gap-2 px-3 py-2 font-mono text-[11px] uppercase tracking-wider text-primary-deep transition-colors hover:bg-surface active:translate-y-px"
              >
                <span aria-hidden>{playing ? "■" : "▶"}</span>
                {playing ? t.stopRoute : t.playRoute}
              </button>
            )}
            <TimelineScrubber
              stops={stops}
              tracking={phase === "streaming"}
              onEngage={() => {
                fitEnabledRef.current = false;
              }}
              onScrub={(lat, lon) => moveTo(lat, lon, 14.5, false)}
              onSettle={(s) => moveTo(s.lat, s.lon, 15)}
            />
          </div>
        )}

        {panel && (
          <ItineraryDrawer open={drawerOpen} onToggle={setDrawerOpen}>
            {panel}
          </ItineraryDrawer>
        )}

        {itinerary && sim.preview && (
          <ABCompare
            open={sim.comparing}
            base={itinerary}
            sim={sim.preview.itinerary}
            removed={sim.preview.removed}
            trip={trip}
            onClose={() => sim.setComparing(false)}
          />
        )}
      </div>
    </div>
  );
}
