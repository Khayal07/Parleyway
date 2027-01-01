import type { UniqueIdentifier } from "@dnd-kit/core";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useT } from "../../i18n";
import type { ItineraryItem } from "../../types";
import PoiThumb from "../PoiThumb";

// The id of a stop while it is dragged; without a name it stands for the day itself
const SEP = "::";
export const stopId = (day: number, name = "") => `${day}${SEP}${name}`;
export function parseStopId(id: UniqueIdentifier): { day: number; name: string } {
  const text = String(id);
  const at = text.indexOf(SEP);
  return { day: Number(text.slice(0, at)), name: text.slice(at + SEP.length) };
}

interface Props {
  item: ItineraryItem;
  idx: number;
  day: number;
  currency: string;
  editable: boolean;
  saving: boolean;
  canDelete: boolean;
  onDelete: () => void;
  onFocus?: () => void;
}

export default function StopRow({ item, idx, day, currency, editable, saving, canDelete, onDelete, onFocus }: Props) {
  const t = useT();
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: stopId(day, item.name),
    disabled: !editable || saving,
  });
  const number = "w-5 shrink-0 text-right font-mono text-xs text-muted";

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`group -mx-1.5 flex items-center gap-3 rounded-md px-1.5 py-0.5 text-sm transition-colors ${
        isDragging ? "z-10 opacity-70" : ""
      } ${
        editable && !saving
          ? "cursor-grab active:cursor-grabbing [@media(hover:none)]:select-none" // a long press drags
          : onFocus
            ? "cursor-pointer"
            : ""
      } ${onFocus ? "hover:bg-surface" : ""}`}
      // Mouse and finger drag the whole row; the keyboard uses the two buttons in it, the number to
      // move the place and its name to show it on the map (that click bubbles up to here)
      {...listeners}
      onClick={onFocus}
      title={onFocus ? t.showOnMap : undefined}
    >
      {editable ? (
        <button
          ref={setActivatorNodeRef}
          {...attributes}
          aria-label={`${t.moveItem}: ${item.name}`}
          className={`${number} cursor-grab`}
        >
          {idx + 1}.
        </button>
      ) : (
        <span className={number}>{idx + 1}.</span>
      )}
      <span className="w-12 font-mono text-xs text-muted">{item.start_time}</span>
      <PoiThumb wiki={item.wiki} size={40} />
      <span className="min-w-0 flex-1">
        {onFocus ? (
          <button className="cursor-pointer text-left">{item.name}</button>
        ) : (
          item.name
        )}{" "}
        <span className="whitespace-nowrap rounded-sm bg-surface-2 px-1.5 py-px font-mono text-[10px] text-muted">
          {t.categories[item.category as keyof typeof t.categories] ?? item.category}
        </span>
      </span>
      <span className="whitespace-nowrap font-mono text-xs text-muted">
        {item.est_cost} {currency}
      </span>
      {editable && canDelete && (
        <button
          aria-label={`${t.deleteItem}: ${item.name}`}
          title={t.deleteItem}
          disabled={saving}
          // A slow press is still a press on ✕, not the start of a drag
          onMouseDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded font-mono text-xs text-muted opacity-0 transition-opacity hover:text-alert focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
        >
          ✕
        </button>
      )}
    </li>
  );
}
