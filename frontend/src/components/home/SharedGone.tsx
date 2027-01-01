import { useT } from "../../i18n";
import { useDaylight, useEvening } from "../../lib/daylight";
import Glass from "../Glass";
import Still from "../map/Still";

/** A share link that was turned off, or that never existed. */
export default function SharedGone() {
  const t = useT();
  const { sun, name } = useEvening();
  useDaylight(sun);
  return (
    <div className="screen page">
      <div className="backdrop">
        <Still light={name} />
      </div>
      <div className="veil" />
      <div className="say">
        <h1 className="l">{t.sharedGone}</h1>
        <p className="lead">{t.sharedGoneHint}</p>
        <div className="acts">
          <Glass as="button" className="pill primary" onClick={() => window.location.assign("/")}>
            {t.trips.plan}
          </Glass>
        </div>
      </div>
    </div>
  );
}
