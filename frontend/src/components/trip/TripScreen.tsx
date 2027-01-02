import { useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useBudgetSim } from "../../hooks/useBudgetSim";
import { useNarrow } from "../../hooks/useNarrow";
import { usePlayback } from "../../hooks/usePlayback";
import { useShare } from "../../hooks/useShare";
import { useSheet } from "../../hooks/useSheet";
import { useTalk } from "../../hooks/useTalk";
import { usePlanScene, useTalkScene } from "../../hooks/useTripScene";
import { useWindowSize } from "../../hooks/useWindowSize";
import { useT } from "../../i18n";
import { buildDays, clockHours, firstMoment, momentOf, openingMoment, type Moment } from "../../lib/daybook";
import { nowIn, sunAt, useDaylight, zoneAt } from "../../lib/daylight";
import { avoidBoxes } from "../../lib/avoid";
import type { LatLon } from "../../scene/types";
import type { Phase } from "../../streamState";
import type { AgentMsg, Itinerary, Trip } from "../../types";
import Glass from "../Glass";
import Scene from "../map/Scene";
import Compare from "./Compare";
import DayDial from "./DayDial";
import MoneyFoot from "./MoneyFoot";
import { PlanHero, TalkHero } from "./Hero";
import PlanPanel from "./PlanPanel";
import TalkPanel from "./TalkPanel";
import Timetable from "./Timetable";
import TripActions from "./TripActions";

interface Props {
  trip: Trip; // keyed by trip id in App: the state below belongs to one trip
  phase: Phase;
  messages: AgentMsg[];
  itinerary: Itinerary | null;
  cityCenter: LatLon | null;
  onItineraryChange: (it: Itinerary) => void;
  onError: (e: unknown) => void;
  onSuccess: () => void;
  /** Opens the stream again after it was lost. */
  onRetry?: () => void;
  /** Back to the form, which still knows the details of this trip. */
  onEdit?: () => void;
  readOnly?: boolean; // somebody else's trip, or the sample
  /** Extra buttons below the chat while it runs. */
  controls?: ReactNode;
}

const NO_CITY: LatLon = [0, 0];
const FEED_HEIGHT = 376; // the chat on a phone, the same as in styles/phone.css

/** One trip over its city: first the negotiation, then the plan. */
export default function TripScreen(props: Props) {
  const { trip, phase, messages, itinerary, cityCenter: city } = props;
  const { onItineraryChange, onError, onSuccess, onRetry, onEdit, readOnly = false, controls } = props;
  const t = useT();
  const reduced = useReducedMotion();
  const narrow = useNarrow();
  const { width, height } = useWindowSize();
  const sheet = useSheet(height);
  const share = useShare(trip, onSuccess, onError);
  const sim = useBudgetSim(trip, itinerary, onItineraryChange, onError);
  const talk = useTalk(messages, itinerary);

  const shown = sim.preview?.itinerary ?? itinerary;
  const pages = useMemo(() => (shown ? buildDays(shown, trip.city, t) : []), [shown, trip.city, t]);
  const hours = useMemo(() => clockHours(pages), [pages]);
  const [opening] = useState(() => openingMoment(pages));
  const [planOpen, setPlanOpen] = useState(phase === "done");
  const [day, setDay] = useState(opening?.day ?? 0); // 0 = the whole trip
  const [moment, setMoment] = useState<Moment | null>(opening); // null: no minute, the trip as a whole

  const inPlan = planOpen && itinerary != null;
  const visible = useMemo(() => (day === 0 ? pages : pages.filter((p) => p.day === day)), [pages, day]);
  const page = pages.find((p) => p.day === moment?.day);
  const now = useMemo(() => (page && moment ? momentOf(page, moment.t) : null), [page, moment]);
  const { playing, play, pause } = usePlayback(visible, setMoment, () => day === 0 && setMoment(null));

  const openPlan = () => {
    const first = openingMoment(pages);
    setDay(first?.day ?? 0);
    setMoment(first);
    setPlanOpen(true);
  };
  // The button that was pressed is gone after the switch: whoever uses the keyboard goes on in the new panel
  const wasInPlan = useRef(inPlan);
  useEffect(() => {
    if (wasInPlan.current === inPlan) return;
    wasInPlan.current = inPlan;
    document.querySelector<HTMLElement>(inPlan ? ".trip-screen .plan" : ".trip-screen .feed .scroll")?.focus({ preventScroll: true });
  }, [inPlan]);

  const goTo = (next: Moment | null) => {
    pause();
    setMoment(next);
  };
  const chooseDay = (next: number) => {
    const chosen = pages.find((p) => p.day === next);
    setDay(next);
    goTo(chosen ? firstMoment(chosen) : null);
  };
  const select = (to: Moment) => {
    goTo(to);
    if (sheet.stop === "full") sheet.setStop("half"); // otherwise the sheet hides the place
  };
  const pick = (id: string) => {
    for (const p of pages) {
      const row = p.rows.find((r) => r.place === id && r.item);
      if (!row) continue;
      if (day !== 0) setDay(p.day);
      select({ day: p.day, t: row.start });
      return;
    }
  };
  const simulate = () => {
    chooseDay(0); // the whole trip, because places can go on any day
    sim.open();
  };

  // While the route plays this screen is drawn thirty times a second, but the list, by far its biggest
  // part, only when another row is the current one
  const latest = useRef({ select, onItineraryChange, onError });
  latest.current = { select, onItineraryChange, onError };
  const editable = !readOnly && phase === "done" && !sim.preview;
  const currentRow = now?.row?.id;
  const timetable = useMemo(
    () =>
      shown && (
        <Timetable
          tripId={trip.id}
          itinerary={shown}
          pages={visible}
          currency={trip.currency}
          currentRow={currentRow}
          editable={editable}
          onSelect={(to) => latest.current.select(to)}
          onChange={(it) => latest.current.onItineraryChange(it)}
          onError={(e) => latest.current.onError(e)}
        />
      ),
    [trip.id, trip.currency, shown, visible, currentRow, editable],
  );

  // ---------- the city behind it ----------
  const talkScene = useTalkScene(talk, city, trip.currency, t);
  const planScene = usePlanScene({ itinerary, shown, pages, day, moment, now, city }, t);
  const scene = inPlan ? planScene : talkScene;
  const zone = useMemo(() => (city ? zoneAt(city) : undefined), [city]);
  const date = page?.date ?? trip.start_date;
  const minute = Math.round(moment?.t ?? 13 * 60);
  const sun = useMemo(() => {
    // While the agents talk, the city is in the light it has right now
    if (inPlan) return sunAt(city ?? NO_CITY, date, minute, zone);
    const here = nowIn(city ?? NO_CITY, zone);
    return sunAt(city ?? NO_CITY, here.date, here.minutes, zone);
  }, [inPlan, city, date, minute, zone]);
  useDaylight(sun);

  const covers = inPlan ? sheet.covers : FEED_HEIGHT + 8;
  const side = width > 1100 ? 432 : 384;
  const padding = narrow
    ? { top: 232, right: 0, bottom: Math.min(covers, Math.round(height * 0.52)), left: 0 }
    : { top: Math.round(height * 0.3), right: side, bottom: inPlan ? 152 : 0, left: 0 };

  // The moment somebody objects can be felt
  const objections = talk.cuts.size;
  const [thud, setThud] = useState(0);
  const [before, setBefore] = useState(objections);
  if (objections !== before) {
    setBefore(objections);
    if (phase === "streaming") setThud(thud + 1);
  }

  // A plan without a single known place has no map, but it is still a plan
  const dialCity = city ?? NO_CITY;
  const dial = inPlan && visible.some((p) => p.rows.length > 0) && (
    <DayDial
      pages={visible}
      hours={hours}
      city={dialCity}
      zone={zone}
      moment={moment}
      what={now?.row?.title ?? now?.next?.title ?? ""}
      playing={playing}
      onPlay={playing ? pause : play}
      onMove={goTo}
    />
  );
  const foot = inPlan && (
    <MoneyFoot
      trip={trip}
      itinerary={shown!}
      sim={sim}
      canSimulate={!readOnly && phase === "done" && sim.useful}
      onSimulate={simulate}
      onTalk={messages.length > 0 ? () => { pause(); setPlanOpen(false); } : undefined}
    />
  );

  // Another city light or sheet height must not leave the credit of the map behind a panel
  useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty("--credit-bottom", narrow ? `${covers + 8}px` : "8px");
    return () => void root.removeProperty("--credit-bottom");
  }, [narrow, covers]);
  const avoid = useCallback(avoidBoxes, []);

  return (
    <div className="screen trip-screen" data-mode={inPlan ? "plan" : "talk"}
      data-sheet={inPlan && narrow ? sheet.stop : undefined}
      style={{ "--covers": `${covers}px` } as CSSProperties}>
      <div className={thud ? `thud-${thud % 2}` : undefined}>
        {city && (
          <Scene
            city={city}
            places={scene.places}
            legs={scene.legs}
            view={scene.view}
            walker={inPlan && now?.way ? { leg: now.way.id, k: now.k, label: t.you } : null}
            sun={sun}
            padding={padding}
            avoid={avoid}
            motion={!reduced}
            onPick={inPlan ? pick : undefined}
          />
        )}
      </div>
      <div className="veil" />

      {inPlan ? (
        <>
          <PlanHero
            trip={trip}
            itinerary={shown!}
            pages={pages}
            moment={moment}
            now={now}
            target={sim.target}
            hidden={narrow && sheet.stop === "full"}
          />
          {narrow && <TripActions share={readOnly ? null : share} glass />}
          {!narrow && dial && (
            <Glass read className="dial" data-avoid="">
              {dial}
            </Glass>
          )}
          <PlanPanel
            trip={trip}
            itinerary={itinerary!}
            day={day}
            onDay={chooseDay}
            share={readOnly ? null : share}
            currentRow={currentRow}
            sheet={narrow ? sheet : null}
            dial={dial}
            foot={foot}
            editable={editable}
          >
            {timetable}
          </PlanPanel>
        </>
      ) : (
        <>
          <TalkHero trip={trip} total={talk.total} phase={phase} started={messages.length > 0} />
          <TalkPanel trip={trip} messages={messages} cuts={talk.cuts} phase={phase} narrow={narrow}>
            {itinerary && phase === "done" ? (
              <button type="button" className="in-glass btn solid" onClick={openPlan}>
                {t.openTrip}
              </button>
            ) : phase === "waiting" && onRetry ? (
              <button type="button" className="in-glass btn solid" onClick={onRetry}>
                {t.tryAgain}
              </button>
            ) : phase === "failed" && onEdit ? (
              <button type="button" className="in-glass btn solid" onClick={onEdit}>
                {t.changeDetails}
              </button>
            ) : (
              controls
            )}
          </TalkPanel>
        </>
      )}

      {itinerary && sim.preview && sim.comparing && (
        <Compare
          base={itinerary}
          cheaper={sim.preview.itinerary}
          removed={sim.preview.removed}
          trip={trip}
          onClose={() => sim.setComparing(false)}
        />
      )}
    </div>
  );
}
