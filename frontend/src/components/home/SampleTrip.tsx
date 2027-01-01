import { useEffect, useMemo, useState } from "react";
import { useLang, useT } from "../../i18n";
import { SAMPLE_TIMES, sampleCity, sampleItinerary, sampleMessages, sampleTrip } from "../../sample/sample";
import TripScreen from "../trip/TripScreen";

const END = SAMPLE_TIMES.length;
const nothing = () => {};

/** The sample run on the real trip screen: its messages arrive as if the agents were talking now. */
export default function SampleTrip() {
  const t = useT();
  const lang = useLang();
  const messages = useMemo(() => sampleMessages(lang), [lang]);
  const [count, setCount] = useState(1);
  const [paused, setPaused] = useState(false);
  const done = count >= END;

  useEffect(() => {
    if (done || paused) return;
    const timer = setTimeout(() => setCount(count + 1), SAMPLE_TIMES[count] - SAMPLE_TIMES[count - 1]);
    return () => clearTimeout(timer);
  }, [count, done, paused]);

  return (
    <TripScreen
      trip={sampleTrip}
      phase={done ? "done" : "streaming"}
      messages={messages.slice(0, count)}
      itinerary={done ? sampleItinerary : null}
      cityCenter={sampleCity}
      onItineraryChange={nothing}
      onError={nothing}
      onSuccess={nothing}
      readOnly
      controls={
        <>
          <button type="button" className="in-glass btn" onClick={() => setPaused(!paused)}>
            {paused ? t.sample.resume : t.sample.pause}
          </button>
          <button type="button" className="in-glass btn" onClick={() => setCount(END)}>
            {t.sample.skip}
          </button>
        </>
      }
    />
  );
}
