import L from "leaflet";
import { useReducedMotion } from "motion/react";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { MapContainer, Marker, Polyline, Popup, TileLayer, Tooltip, useMap } from "react-leaflet";
import { useT } from "../i18n";
import type { LivePoint } from "../hooks/useLivePoints";
import { dayColor } from "../lib/dayColors";
import { fill, hotelPoint, isV2, placeLabel, transferLines } from "../lib/lodging";
import type { MapPadding } from "../lib/mapPadding";
import type { Itinerary } from "../types";
import PoiThumb from "./PoiThumb";

// OpenStreetMap standart plitələri — açar tələb etmir (CARTO basemaps artıq açar istəyir)
const TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const TILE_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

// Leaflet rebuilds a marker when its icon object changes, so the same look keeps the same object
function cached<Look extends unknown[]>(make: (...look: Look) => L.DivIcon) {
  const icons = new Map<string, L.DivIcon>();
  return (...look: Look): L.DivIcon => {
    const key = look.join("|");
    const icon = icons.get(key) ?? make(...look);
    icons.set(key, icon);
    return icon;
  };
}

// The pins show only a number or a letter; a screen reader gets the name of the place
const named = (name: string): L.LeafletEventHandlerFnMap => ({
  add: (e) => (e.target as L.Marker).getElement()?.setAttribute("aria-label", name),
});

// isNew: marker ilk dəfə görünür — yumşaq düşmə (geo-drop)
const numberIcon = cached((color: string, n: number, isNew: boolean) => {
  const pin =
    `<div class="${isNew ? "geo-drop" : ""}" style="background:${color};color:#fff;width:26px;height:26px;border-radius:50% 50% 50% 0;` +
    `transform:rotate(-45deg);display:flex;align-items:center;justify-content:center;` +
    `border:2px solid #fff;box-shadow:0 1px 4px rgb(15 23 42 / .35)">` +
    `<span style="transform:rotate(45deg);font:600 12px 'IBM Plex Mono',monospace">${n}</span></div>`;
  return L.divIcon({
    className: "",
    html: `<div style="position:relative">${pin}</div>`,
    iconSize: [26, 26],
    iconAnchor: [13, 26],
  });
});

// Danışıq zamanı düşən aralıq nöqtələr — oxra, nömrəsiz
const liveIcon = cached((isNew: boolean) => {
  const dot =
    `<div class="${isNew ? "geo-drop" : ""}" style="width:12px;height:12px;border-radius:50%;background:#9a6a10;` +
    `border:2px solid #fff;box-shadow:0 1px 3px rgb(15 23 42 / .35)"></div>`;
  return L.divIcon({
    className: "",
    html: `<div style="position:relative">${dot}</div>`,
    iconSize: [12, 12],
    iconAnchor: [6, 6],
  });
});

// Otel bazası — kvadrat ink-blue pin "H" (iki baza olanda H1/H2); nömrəli dayanacaqlardan fərqlənir
const hotelIcon = cached((label: string, dimmed: boolean) => {
  const html =
    `<div style="background:${dimmed ? "#b3bac7" : "var(--color-accent)"};color:#fff;min-width:24px;height:24px;` +
    `padding:0 4px;border-radius:5px;display:flex;align-items:center;justify-content:center;` +
    `border:2px solid #fff;box-shadow:0 1px 4px rgb(15 23 42 / .35);` +
    `font:600 11px 'IBM Plex Mono',monospace">${label}</div>`;
  return L.divIcon({ className: "", html, iconSize: [24, 24], iconAnchor: [12, 12] });
});

// Aeroport — dairəvi ink nişan, təyyarə simvolu
const AIRPORT_ICON = L.divIcon({
  className: "",
  html:
    `<div style="background:var(--color-ink);color:#fff;width:26px;height:26px;border-radius:50%;` +
    `display:flex;align-items:center;justify-content:center;border:2px solid #fff;` +
    `box-shadow:0 1px 4px rgb(15 23 42 / .35);font:14px/1 sans-serif">✈</div>`,
  iconSize: [26, 26],
  iconAnchor: [13, 13],
});

// Marşrutu "gəzən" canlı marker — nəbz halqalı oxra nöqtə
const TRAVELER_ICON = L.divIcon({
  className: "",
  html:
    `<div class="route-traveler"><span class="route-traveler-ring"></span>` +
    `<span class="route-traveler-dot"></span></div>`,
  iconSize: [22, 22],
  iconAnchor: [11, 11],
});
const SEGMENT_MS = 850; // hər dayanacaqlar arası keçid müddəti

// Marker-i marşrut boyunca ardıcıl dayanacaqlar arasında animasiya edir;
// arxada "keçilən yol" polilaynı böyüyür. reduced-motion-da dərhal sona atır.
function RoutePlayer({
  points,
  color,
  playing,
  onEnd,
}: {
  points: [number, number][];
  color: string;
  playing: boolean;
  onEnd: () => void;
}) {
  const reduced = useReducedMotion();
  const [pos, setPos] = useState<[number, number] | null>(null);
  const [traveled, setTraveled] = useState<[number, number][]>([]);
  const rafRef = useRef(0);

  useEffect(() => {
    if (!playing || points.length < 2) return;
    if (reduced) {
      setTraveled(points);
      setPos(points[points.length - 1]);
      const id = setTimeout(onEnd, 400);
      return () => clearTimeout(id);
    }
    let seg = 0;
    let start = performance.now();
    setTraveled([points[0]]);
    setPos(points[0]);
    const step = (now: number) => {
      const a = points[seg];
      const b = points[seg + 1];
      const frac = Math.min(1, (now - start) / SEGMENT_MS);
      setPos([a[0] + (b[0] - a[0]) * frac, a[1] + (b[1] - a[1]) * frac]);
      if (frac >= 1) {
        seg += 1;
        setTraveled(points.slice(0, seg + 1));
        start = now;
        if (seg >= points.length - 1) {
          onEnd();
          return;
        }
      }
      rafRef.current = requestAnimationFrame(step);
    };
    rafRef.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, points, reduced]);

  if (!playing || !pos) return null;
  return (
    <>
      {traveled.length > 1 && (
        <Polyline
          positions={traveled}
          pathOptions={{ color, weight: 5, opacity: 0.9 }}
        />
      )}
      <Marker position={pos} icon={TRAVELER_ICON} interactive={false} zIndexOffset={1000} />
    </>
  );
}

function FitBounds({
  points,
  enabledRef,
  layout,
  getPadding,
}: {
  points: [number, number][];
  enabledRef: RefObject<boolean>;
  layout: string;
  getPadding: () => MapPadding;
}) {
  const map = useMap();
  const reduced = useReducedMotion();
  const key = JSON.stringify(points);

  // Once the user moves the map it stays where they put it, until another day is chosen
  useEffect(() => {
    const el = map.getContainer();
    const userMoved = () => {
      enabledRef.current = false;
    };
    const onKey = (e: KeyboardEvent) => e.target === el && userMoved(); // not Enter on a marker
    map.on("dragstart", userMoved);
    el.addEventListener("wheel", userMoved, { passive: true });
    el.addEventListener("dblclick", userMoved);
    el.addEventListener("touchmove", userMoved, { passive: true });
    el.addEventListener("keydown", onKey);
    return () => {
      map.off("dragstart", userMoved);
      el.removeEventListener("wheel", userMoved);
      el.removeEventListener("dblclick", userMoved);
      el.removeEventListener("touchmove", userMoved);
      el.removeEventListener("keydown", onKey);
    };
  }, [map, enabledRef]);

  useEffect(() => {
    map.invalidateSize();
    // Without a size (the other tab is open on a phone) every zoom is wrong: `layout` changes later
    if (!enabledRef.current || map.getSize().x === 0) return;
    map.fitBounds(L.latLngBounds(points), { ...getPadding(), maxZoom: 15, ...(reduced && { animate: false }) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, map, layout]);

  // Leaflet ends a zoom with a timer, and that timer fails when the map is gone by then
  useEffect(
    () => () => {
      (map as unknown as { _animatingZoom: boolean })._animatingZoom = false;
    },
    [map],
  );
  return null;
}

interface Props {
  center: [number, number];
  itinerary: Itinerary | null;
  selectedDay: number; // 0 = bütün günlər
  currency: string;
  livePoints?: LivePoint[];
  mapRef: RefObject<L.Map | null>;
  fitEnabledRef: RefObject<boolean>;
  layout: string; // changes when something starts or stops covering the map
  getPadding: () => MapPadding;
  playing: boolean; // marşrut animasiyası oynayır
  onPlayEnd: () => void;
  // Siyahıda kliklənən yer: açarı "gün-ad"; n hər klikdə dəyişir ki, eyni yer təkrar açılsın
  focus: { key: string; n: number } | null;
}

export default function MapView({
  center,
  itinerary,
  selectedDay,
  currency,
  livePoints,
  mapRef,
  fitEnabledRef,
  layout,
  getPadding,
  playing,
  onPlayEnd,
  focus,
}: Props) {
  const t = useT();
  const days = itinerary?.days ?? [];
  const lodging = itinerary?.lodging;
  const stays = isV2(lodging) ? lodging.stays : [];
  const airport = isV2(lodging) ? lodging.airport : null;
  const transfers = useMemo(() => transferLines(lodging), [lodging]);
  const lastDay = days.length > 0 ? days[days.length - 1].day : 0;
  const markerRefs = useRef(new Map<string, L.Marker>());

  // Kamera uçuşu bitəndən sonra həmin yerin popup-ı açılır
  useEffect(() => {
    if (!focus) return;
    const id = setTimeout(() => markerRefs.current.get(focus.key)?.openPopup(), 850);
    return () => clearTimeout(id);
  }, [focus]);

  // Sonar yalnız YENİ adlar üçün: mount anında mövcud olanlar (replay) heç vaxt düşmür,
  // animasiya bitəndən sonra siyahı boşalır ki, filtr re-render-i təkrar düşürməsin.
  const seenRef = useRef<Set<string> | null>(null);
  const [newNames, setNewNames] = useState<Set<string>>(() => new Set());
  const allNames = useMemo(() => {
    const names: string[] = [];
    for (const d of days) for (const i of d.items) names.push(i.name);
    for (const p of livePoints ?? []) names.push(p.name);
    return names;
  }, [days, livePoints]);
  if (seenRef.current === null) seenRef.current = new Set(allNames);
  const namesKey = allNames.join("|");
  useEffect(() => {
    const seen = seenRef.current!;
    const fresh = allNames.filter((n) => !seen.has(n));
    for (const n of fresh) seen.add(n);
    if (fresh.length > 0) {
      setNewNames(new Set(fresh));
      const id = setTimeout(() => setNewNames(new Set()), 1700);
      return () => clearTimeout(id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [namesKey]);

  const focusPoints = useMemo<[number, number][]>(() => {
    if (days.length === 0 && livePoints && livePoints.length > 0) {
      return livePoints.map((p) => [p.lat, p.lon] as [number, number]);
    }
    const source = selectedDay === 0 ? days : days.filter((d) => d.day === selectedDay);
    const path = source.flatMap((d) => {
      // Every day runs hotel → stops → hotel
      const hotel = hotelPoint(lodging, d.day);
      const stops = d.items
        .filter((i) => i.lat != null && i.lon != null)
        .map((i) => [i.lat!, i.lon!] as [number, number]);
      return hotel ? [hotel, ...stops, hotel] : stops;
    });
    // The airport is far from the sights: only in view when its own day is selected
    if (selectedDay !== 0) {
      for (const line of transfers) {
        if (line.day !== selectedDay) continue;
        if (line.kind === "departure") path.push(line.points[1]);
        else path.unshift(line.points[0]);
      }
    }
    return path;
  }, [days, selectedDay, livePoints, lodging, transfers]);

  return (
    <div className="h-full min-h-[300px] overflow-hidden">
      <MapContainer
        ref={mapRef}
        center={center}
        zoom={12}
        className="h-full w-full"
        scrollWheelZoom
        zoomControl={false}
      >
        <TileLayer url={TILE_URL} attribution={TILE_ATTRIBUTION} maxZoom={19} className="map-tiles" />

        {/* Yekundan əvvəl: son təklifin nöqtələri (qızılı) */}
        {days.length === 0 &&
          livePoints?.map((p, idx) => (
            <Marker
              key={`live-${p.day}-${idx}-${p.name}`}
              position={[p.lat, p.lon]}
              icon={liveIcon(newNames.has(p.name))}
              eventHandlers={named(p.name)}
            >
              <Tooltip direction="top" offset={[0, -8]} opacity={0.95}>
                <span style={{ font: "500 12px Inter, sans-serif" }}>{p.name}</span>
              </Tooltip>
            </Marker>
          ))}

        {days.map((d) => {
          const color = dayColor(d.day);
          const dimmed = selectedDay !== 0 && selectedDay !== d.day;
          const stops = d.items
            .filter((i) => i.lat != null && i.lon != null)
            .map((i) => [i.lat!, i.lon!] as [number, number]);
          const hotel = hotelPoint(lodging, d.day);
          const points = hotel && stops.length > 0 ? [hotel, ...stops, hotel] : stops;
          return (
            <div key={d.day}>
              <Polyline
                positions={points}
                pathOptions={{
                  color,
                  weight: 3,
                  opacity: dimmed ? 0.15 : 0.85,
                  className: "route-flow", // axan tirələr — hərəkət istiqaməti nöqtə sırasıdır
                }}
              />
              {d.items
                .filter((i) => i.lat != null && i.lon != null)
                .map((i, idx) => (
                  <Marker
                    key={`${d.day}-${i.name}`}
                    ref={(m) => {
                      if (m) markerRefs.current.set(`${d.day}-${i.name}`, m);
                      else markerRefs.current.delete(`${d.day}-${i.name}`);
                    }}
                    position={[i.lat!, i.lon!]}
                    icon={numberIcon(dimmed ? "#b3bac7" : color, idx + 1, newNames.has(i.name))}
                    eventHandlers={named(i.name)}
                  >
                    <Tooltip direction="top" offset={[0, -26]} opacity={0.95}>
                      <span style={{ font: "500 12px Inter, sans-serif" }}>{i.name}</span>
                    </Tooltip>
                    <Popup>
                      <PoiThumb wiki={i.wiki} size={160} />
                      <strong>{i.name}</strong>
                      <br />
                      {t.day} {d.day} · {t.startsAt} {i.start_time ?? "—"}
                      <br />
                      {i.est_cost} {currency} {t.perPerson} · ~{i.duration_min} {t.minutes}
                    </Popup>
                  </Marker>
                ))}
            </div>
          );
        })}
        {/* Airport and hotel-change transfers: thin dashed lines */}
        {transfers.map((line) => {
          const dimmed = selectedDay !== 0 && selectedDay !== line.day;
          return (
            <Polyline
              key={`transfer-${line.kind}-${line.day}`}
              positions={line.points}
              pathOptions={{ color: "#262c3b", weight: 2, opacity: dimmed ? 0.12 : 0.6, dashArray: "4 6" }}
            />
          );
        })}

        {stays.map((s, idx) => {
          if (s.lat == null || s.lon == null) return null;
          const dimmed = selectedDay !== 0 && (selectedDay < s.from_day || selectedDay > s.to_day);
          const name = placeLabel(s.name, "hotel", t);
          return (
            <Marker
              key={`hotel-${idx}`}
              position={[s.lat, s.lon]}
              icon={hotelIcon(stays.length > 1 ? `H${idx + 1}` : "H", dimmed)}
              eventHandlers={named(name)}
              zIndexOffset={500}
            >
              <Tooltip direction="top" offset={[0, -14]} opacity={0.95}>
                <span style={{ font: "500 12px Inter, sans-serif" }}>{name}</span>
              </Tooltip>
              <Popup>
                <strong>{t.lodgingUi.base} {stays.length > 1 ? idx + 1 : ""} · {name}</strong>
                <br />
                {fill(t.lodgingUi.nightsRange, { n: s.nights, from: s.check_in, to: s.check_out })}
                {s.nightly_est != null && (
                  <>
                    <br />~{s.nightly_est} {currency}/{t.lodgingUi.perNight} · {s.total} {currency} {t.lodgingUi.est}
                  </>
                )}
              </Popup>
            </Marker>
          );
        })}

        {airport && (
          <Marker
            position={[airport.lat, airport.lon]}
            icon={AIRPORT_ICON}
            eventHandlers={named(airport.name)}
            opacity={selectedDay !== 0 && selectedDay !== 1 && selectedDay !== lastDay ? 0.5 : 1}
          >
            <Tooltip direction="top" offset={[0, -14]} opacity={0.95}>
              <span style={{ font: "500 12px Inter, sans-serif" }}>{airport.name}</span>
            </Tooltip>
            <Popup>
              <strong>{airport.name}</strong>
              <br />
              {fill(t.lodgingUi.airportInfo, { km: airport.km_to_center })}
            </Popup>
          </Marker>
        )}

        <RoutePlayer
          points={focusPoints}
          color={dayColor(Math.max(1, selectedDay))}
          playing={playing && focusPoints.length > 1}
          onEnd={onPlayEnd}
        />
        <FitBounds
          points={focusPoints.length > 0 ? focusPoints : [center]}
          enabledRef={fitEnabledRef}
          layout={layout}
          getPadding={getPadding}
        />
      </MapContainer>
    </div>
  );
}
