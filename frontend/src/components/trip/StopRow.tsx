import type { UniqueIdentifier } from "@dnd-kit/core";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useT } from "../../i18n";
import { clock, type Row } from "../../lib/daybook";
import { money } from "../../lib/money";
import Icon from "../Icon";
import PoiThumb from "../PoiThumb";

// The id of a stop while it is dragged; without a name it stands for the day itself. The number tells
// two visits to the same place on one day apart, which old plans can have
const SEP = "::";
export const stopId = (day: number, n = -1, name = "") => [day, n, name].join(SEP);
export function parseStopId(id: UniqueIdentifier): { day: number; n: number; name: string } {
  const [day, n, ...name] = String(id).split(SEP);
  return { day: Number(day), n: Number(n), name: name.join(SEP) };
}

/** What every row has: the minute, what happens, what it costs. */
export function RowText({ row, currency }: { row: Row; currency: string }) {
  const t = useT();
  return (
    <>
      <time className="num">
        {clock(row.start)}
        {row.dayBefore && <small> {t.previousDay}</small>}
      </time>
      <span className="cost">
        {row.cost ? (
          <>
            {money(row.cost)} <em>{currency}</em>
            <small>{row.each ? t.each : t.forAll}</small>
          </>
        ) : (
          row.item && t.free
        )}
      </span>
    </>
  );
}

interface Props {
  row: Row;
  n: number; // its place among the stops of the day
  day: number;
  currency: string;
  current: boolean;
  editable: boolean;
  saving: boolean;
  canDelete: boolean;
  onDelete: () => void;
  onSelect: () => void;
}

export default function StopRow({ row, n, day, currency, current, editable, saving, canDelete, onDelete, onSelect }: Props) {
  const t = useT();
  const item = row.item!;
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: stopId(day, n, item.name),
    disabled: !editable || saving,
  });

  return (
    <li
      ref={setNodeRef}
      data-stop={row.id}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`stop ${editable ? "is-loose" : ""} ${isDragging ? "is-dragged" : ""}`}
      aria-current={current || undefined}
      // Mouse and finger drag the whole row; the keyboard uses the two buttons in it, the dot to move
      // the place and its name to show it on the map (that click bubbles up to here)
      {...listeners}
      onClick={onSelect}
    >
      {editable ? (
        <button ref={setActivatorNodeRef} {...attributes} className="dot" aria-label={`${t.moveItem}: ${item.name}`} onClick={(e) => e.stopPropagation()}>
          <i />
        </button>
      ) : (
        <span className="dot"><i /></span>
      )}
      <span className="what">
        <button type="button" title={t.showOnMap}>{item.name}</button>
        <small>
          {item.evening && (
            <>
              <Icon name="moon" size={16} /> {t.evening},{" "}
            </>
          )}
          {row.note}
        </small>
      </span>
      <RowText row={row} currency={currency} />
      {current && (
        <div className="more">
          <PoiThumb wiki={item.wiki} size={96} />
          <span className="soft xs">{t.categories[item.category as keyof typeof t.categories] ?? item.category}</span>
          {editable && canDelete && (
            <button
              type="button"
              className="in-glass btn"
              aria-label={`${t.deleteItem}: ${item.name}`}
              disabled={saving}
              // A slow press is still a press on the button, not the start of a drag
              onMouseDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
              }}
            >
              {t.deleteItem}
            </button>
          )}
        </div>
      )}
    </li>
  );
}
