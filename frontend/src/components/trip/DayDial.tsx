import { useLayoutEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { useT } from "../../i18n";
import { useWindowSize } from "../../hooks/useWindowSize";
import { skyAt } from "../../lib/daylight";
import { clock, clockHours, type DayPage, type Moment } from "../../lib/daybook";
import type { LatLon } from "../../scene/types";
import Icon from "../Icon";

interface Props {
  pages: DayPage[]; // one day, or the whole trip in a row
  hours: ReturnType<typeof clockHours>;
  city: LatLon;
  zone?: string;
  moment: Moment | null;
  /** What happens at that minute, for a screen reader. */
  what: string;
  playing: boolean;
  onPlay: () => void;
  onMove: (to: Moment) => void;
}

const NEAR = 5; // minutes: the knob stops at the beginning of a stop, like at a notch

/** The clock under the map: a strip with the sky of that day. Dragging it moves the traveller, the
 * camera and the light. */
export default function DayDial({ pages, hours: [from, to], city, zone, moment, what, playing, onPlay, onMove }: Props) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const day = to - from;
  const length = day * pages.length;
  const single = pages.length === 1;
  const left = (page: number, minute: number) => `${(((page * day + minute - from) / length) * 100).toFixed(2)}%`;

  const sky = useMemo(() => {
    const steps = single ? 28 : 12;
    return pages
      .flatMap((p, n) =>
        Array.from({ length: steps + 1 }, (_, i) => {
          const minute = from + (day * i) / steps;
          return `${skyAt(city, p.date, minute, zone)} ${left(n, minute)}`;
        }),
      )
      .join(",");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages, from, to, city, zone]);

  const stops = pages.flatMap((p, n) => p.rows.filter((r) => r.item).map((r) => ({ ...r, n, day: p.day })));
  const at = pages.findIndex((p) => p.day === moment?.day);
  const value = moment && at >= 0 ? at * day + moment.t - from : 0;

  const move = (v: number) => {
    const n = Math.min(pages.length - 1, Math.floor(v / day));
    const minute = v - n * day + from;
    const near = stops.find((s) => s.n === n && Math.abs(s.start - minute) <= NEAR);
    onMove({ day: pages[n].day, t: near?.start ?? minute });
  };

  // The arrows go from stop to stop, which is what one wants without a mouse; page up and down by half an hour
  const onKeyDown = (e: KeyboardEvent) => {
    const spots = stops.map((s) => s.n * day + s.start - from);
    const jump: Record<string, number | undefined> = {
      ArrowRight: spots.find((s) => s > value),
      ArrowUp: spots.find((s) => s > value),
      ArrowLeft: spots.findLast((s) => s < value),
      ArrowDown: spots.findLast((s) => s < value),
      Home: spots[0],
      End: spots.at(-1),
      PageUp: Math.min(length, value + 30),
      PageDown: Math.max(0, value - 30),
    };
    if (!(e.key in jump)) return;
    e.preventDefault();
    const v = jump[e.key];
    if (v != null) move(v);
  };

  // A name that would touch the one before it is left out: the list beside the map has them all
  const names = single ? stops.map((s) => s.title).join("|") : "";
  const { width } = useWindowSize();
  useLayoutEffect(() => {
    let edge = -12;
    for (const el of box.current?.querySelectorAll<HTMLElement>(".lab") ?? []) {
      el.style.visibility = "";
      const x = el.offsetLeft;
      const fits = x >= edge + 12 && x + el.offsetWidth <= (el.parentElement?.offsetWidth ?? 0);
      if (fits) edge = x + el.offsetWidth;
      else el.style.visibility = "hidden";
    }
  }, [names, pages, width]);

  const ticks = single
    ? [9, 12, 15, 18, 21].filter((h) => h * 60 >= from && h * 60 <= to - 60).map((h) => ({ x: left(0, h * 60), text: `${h}:00` }))
    : pages.map((p, n) => ({ x: left(n, from), text: `${t.day} ${p.day}` }));

  return (
    <div className="dial-row">
      <button type="button" className="in-glass btn icon-btn" aria-pressed={playing} aria-label={playing ? t.stopRoute : t.playRoute} title={playing ? t.stopRoute : t.playRoute} onClick={onPlay}>
        <Icon name={playing ? "stop" : "play"} />
      </button>
      <div className="hours" ref={box}>
        <div className="strip" style={{ background: `linear-gradient(90deg, ${sky})` }} />
        {stops.map((s) => (
          <div key={s.id} className="at" style={{ left: left(s.n, s.start), width: `${((s.end - s.start) / length) * 100}%` }} />
        ))}
        {single &&
          stops.map((s) => (
            <span key={s.id} className="lab" style={{ left: left(s.n, s.start) }} aria-hidden>
              {s.title}
            </span>
          ))}
        {ticks.map((tick, n) => (
          <span key={tick.text} className={`tick ${n === 0 || !single ? "first" : ""}`} style={{ left: tick.x }} aria-hidden>
            {tick.text}
          </span>
        ))}
        <input
          type="range"
          min={0}
          max={length}
          step={1}
          value={value}
          onChange={(e) => move(Number(e.target.value))}
          onKeyDown={onKeyDown}
          aria-label={t.scrubHint}
          aria-valuetext={moment ? `${single ? "" : `${t.day} ${moment.day}, `}${clock(moment.t)}, ${what}` : t.all}
        />
        {moment && <div className="knob" style={{ left: `${(value / length) * 100}%` }} />}
      </div>
    </div>
  );
}
