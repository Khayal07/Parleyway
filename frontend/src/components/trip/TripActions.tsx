import type { Share } from "../../hooks/useShare";
import { useT } from "../../i18n";
import Icon from "../Icon";

interface Props {
  share: Share | null; // null: somebody else's trip
  glass?: boolean; // on a phone the buttons float over the map, elsewhere they are in the panel
}

/** Share and print. */
export default function TripActions({ share, glass }: Props) {
  const t = useT();
  const look = `${glass ? "glass pill round" : "in-glass btn icon-btn"}`;
  return (
    <div className="trip-actions">
      {share && (
        <button type="button" className={look} onClick={share.share} aria-label={t.share} title={t.share}>
          <Icon name={share.copied ? "check" : "share"} />
        </button>
      )}
      <button type="button" className={look} onClick={() => window.print()} aria-label={t.exportPdf} title={t.exportPdf}>
        <Icon name="print" />
      </button>
      <span role="status" className={share?.copied || share?.unshared ? "flash" : "sr-only"}>
        {share?.copied ? t.shareCopied : share?.unshared ? t.unshared : ""}
      </span>
    </div>
  );
}
