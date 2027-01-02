import { useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { useNarrow } from "../../hooks/useNarrow";
import { useTalk } from "../../hooks/useTalk";
import { useTalkScene } from "../../hooks/useTripScene";
import { useWindowSize } from "../../hooks/useWindowSize";
import { useLang, useT } from "../../i18n";
import { avoidBoxes } from "../../lib/avoid";
import { useDaylight, useEvening } from "../../lib/daylight";
import { fill } from "../../lib/lodging";
import { sampleCity, sampleItinerary, sampleMessages, sampleTrip } from "../../sample/sample";
import type { SceneView } from "../../scene/types";
import Glass from "../Glass";
import Icon from "../Icon";
import Scene from "../map/Scene";
import Still from "../map/Still";

interface Props {
  onStart: () => void;
  onWatch: () => void;
  /** The sign-in dialog lies over the page. */
  covered: boolean;
}

const TURN_MS = 5200; // the first idea turns into the agreed plan once, without a click

/** The old town from the south-west at a low angle: the water in front, the thread across it. */
const VIEW: Record<"wide" | "phone", SceneView> = {
  wide: { kind: "camera", center: [41.0165, 28.9735], zoom: 14.6, pitch: 71, bearing: 190 },
  phone: { kind: "camera", center: [41.0134, 28.9738], zoom: 13.4, pitch: 65, bearing: 190 },
};

export default function Landing({ onStart, onWatch, covered }: Props) {
  const t = useT();
  const lang = useLang();
  const reduced = useReducedMotion();
  const narrow = useNarrow();
  const { height } = useWindowSize();
  const { sun, name } = useEvening();
  useDaylight(sun);

  const [first, setFirst] = useState(true);
  const [chosen, setChosen] = useState(false);
  useEffect(() => {
    if (chosen || reduced) return;
    const timer = setTimeout(() => setFirst(false), TURN_MS);
    return () => clearTimeout(timer);
  }, [chosen, reduced]);

  const messages = useMemo(() => sampleMessages(lang), [lang]);
  const objection = messages.findIndex((m) => m.role === "objection");
  const approval = messages.findLast((m) => m.agent === "budget" && m.role === "approval")!;
  const talk = useTalk(first ? messages.slice(0, objection + 1) : messages, first ? null : sampleItinerary);
  const scene = useTalkScene(talk, sampleCity, sampleTrip.currency, t);

  const { budget, currency, travelers } = sampleTrip;
  const total = talk.total!;
  const quote = first ? messages[objection] : approval;
  const choose = (value: boolean) => {
    setChosen(true);
    setFirst(value);
  };
  const avoid = useCallback(avoidBoxes, []);
  const still = <Still light={name} />;
  const longest = Math.max(...t.landing.title.map((line) => line.length));

  return (
    <div className="screen landing">
      <Scene
        city={sampleCity}
        places={scene.places}
        legs={scene.legs}
        walker={null}
        view={VIEW[narrow ? "phone" : "wide"]}
        sun={sun}
        padding={
          narrow
            ? { top: 264, right: 0, bottom: Math.min(352, height * 0.4), left: 0 }
            : { top: Math.round(height * 0.37), right: 200, bottom: 0, left: 0 }
        }
        avoid={avoid}
        motion={!reduced}
        waiting={still}
        instead={still}
      />
      <div className="veil" />
      <p className="credit owner" data-avoid="">{t.copyright}</p>

      <div className="say">
        <h1 className="xl" style={{ "--n": longest } as CSSProperties} data-avoid="">
          {t.landing.title[0]}
          <br />
          {t.landing.title[1]}
        </h1>
        <p className="m lead" data-avoid="">{t.landing.sub}</p>
        <div className="acts">
          <Glass as="button" className="pill primary" onClick={onStart} data-avoid="">
            {t.landing.plan}
          </Glass>
        </div>
      </div>

      {!covered && (
        <Glass as="section" read plain={narrow} className="card" aria-labelledby="sample-title" data-avoid="">
          <h2 id="sample-title">{fill(t.landing.sample, { days: sampleItinerary.days.length, people: travelers })}</h2>
          <div className="choice" role="group" aria-label={t.plan}>
            <button type="button" aria-pressed={first} onClick={() => choose(true)}>
              {t.landing.firstIdea}
            </button>
            <button type="button" aria-pressed={!first} onClick={() => choose(false)}>
              {t.landing.agreed}
            </button>
          </div>
          <div className="sum">
            <p className="l num">
              {total} <small>{currency}</small>
            </p>
            <p className="soft">
              {total > budget
                ? fill(t.money.over, { sum: total - budget, currency })
                : fill(t.money.leftOf, { currency: `${budget - total} ${currency}`, budget })}
            </p>
          </div>
          <blockquote>
            <b>
              <Icon name="budget" /> {t.agents.budget} {t.says[first ? "objection" : "approval"]}
            </b>
            {quote.content.match(/^[\s\S]*?[.!?](?=\s+[\p{Lu}(])/u)?.[0] ?? quote.content}
          </blockquote>
          <button type="button" className="in-glass btn" onClick={onWatch}>
            {t.landing.watch}
          </button>
        </Glass>
      )}
    </div>
  );
}
