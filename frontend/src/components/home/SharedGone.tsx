import { useT } from "../../i18n";
import { useDaylight, useEvening } from "../../lib/daylight";
import Glass from "../Glass";
import Still from "../map/Still";

/** A share link that was turned off or never existed; or, with `onRetry`, a trip that only failed to load. */
export default function SharedGone({ onRetry }: { onRetry?: () => void }) {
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
        <h1 className="l">{onRetry ? t.sharedFailed : t.sharedGone}</h1>
        <p className="lead">{onRetry ? t.sharedFailedHint : t.sharedGoneHint}</p>
        <div className="acts">
          <Glass as="button" className="pill primary" onClick={onRetry ?? (() => window.location.assign("/"))}>
            {onRetry ? t.tryAgain : t.trips.plan}
          </Glass>
        </div>
      </div>
    </div>
  );
}
