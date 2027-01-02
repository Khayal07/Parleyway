import L from "leaflet";
import { useEffect, useMemo, useRef } from "react";
import { MapContainer, Marker, Polyline, TileLayer, useMap } from "react-leaflet";
import type { LatLon, ScenePlace, SceneProps, SceneView } from "../../scene/types";

// The standard OpenStreetMap tiles need no key
const TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ESCAPES[c]);

// Leaflet rebuilds a marker when its icon object changes, so the same look keeps the same object
const icons = new Map<string, L.DivIcon>();
function iconOf({ kind, state, label }: Pick<ScenePlace, "kind" | "state" | "label">): L.DivIcon {
  const key = [kind, state, ...(label ?? [])].join("|");
  const known = icons.get(key);
  if (known) return known;
  const tag = label
    ? `<span class="tag"><b>${escape(label[0])}</b>${label[1] ? ` ${escape(label[1])}` : ""}</span>`
    : "";
  const icon = L.divIcon({ className: `flat-pin is-${kind} is-${state}`, html: `${tag}<i></i>`, iconSize: [16, 16] });
  if (icons.size > 400) icons.clear();
  icons.set(key, icon);
  return icon;
}

const walkerIcon = (label: string) =>
  L.divIcon({ className: "flat-pin is-walker", html: `<span class="tag"><b>${escape(label)}</b></span><i></i>`, iconSize: [16, 16] });

/** Labels that would touch a more important one, or something on the screen, are left out. */
function hideCrowded(map: L.Map, avoid: () => DOMRect[]) {
  const taken = avoid();
  const rank = (el: Element) => (el.closest(".is-chosen, .is-refused, .is-walker") ? 0 : 1);
  const tags = [...map.getContainer().querySelectorAll<HTMLElement>(".tag")].sort((a, b) => rank(a) - rank(b));
  for (const tag of tags) {
    const a = tag.getBoundingClientRect();
    const hit = taken.some(
      (b) => a.left < b.right + 4 && b.left < a.right + 4 && a.top < b.bottom + 4 && b.top < a.bottom + 4,
    );
    tag.style.visibility = hit ? "hidden" : "";
    if (!hit) taken.push(a);
  }
}

function pointsOf(view: SceneView): L.LatLngExpression[] {
  if (view.kind === "all") return view.points;
  return [view.kind === "camera" ? view.center : view.at];
}

/** Moves the map when the screen asks for another view, and leaves it alone after the user moved it. */
function Camera({ view, padding, motion, avoid, places }: Pick<SceneProps, "view" | "padding" | "motion" | "avoid" | "places">) {
  const map = useMap();
  const moved = useRef(false);
  const shown = useRef("");
  const key = JSON.stringify(view);
  const space = JSON.stringify(padding);

  useEffect(() => {
    const el = map.getContainer();
    const gone = new AbortController();
    const mine = () => {
      moved.current = true;
    };
    map.on("dragstart", mine);
    for (const type of ["wheel", "dblclick", "touchmove"]) {
      el.addEventListener(type, mine, { passive: true, signal: gone.signal });
    }
    // Not Enter on a marker
    el.addEventListener("keydown", (e) => e.target === el && mine(), { signal: gone.signal });
    return () => {
      map.off("dragstart", mine);
      gone.abort();
    };
  }, [map]);

  useEffect(() => {
    const size = map.invalidateSize().getSize();
    if (shown.current !== key) moved.current = false;
    shown.current = key;
    if (moved.current || size.x === 0) return;
    const { top, right, bottom, left } = padding;
    // A strip that is too narrow for the route is not worth squeezing it into
    const fits = size.x - left - right > 160 && size.y - top - bottom > 120;
    map.fitBounds(L.latLngBounds(pointsOf(view)), {
      paddingTopLeft: fits ? [left + 40, top + 48] : [40, 48],
      paddingBottomRight: fits ? [right + 40, bottom + 24] : [40, 24],
      maxZoom: view.kind === "city" ? 12 : 16,
      animate: motion,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, key, space]);

  useEffect(() => {
    let frame = 0;
    const tidy = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => hideCrowded(map, avoid));
    };
    tidy();
    map.on("moveend zoomend resize", tidy);
    return () => {
      cancelAnimationFrame(frame);
      map.off("moveend zoomend resize", tidy);
    };
  }, [map, avoid, places]);

  // Leaflet ends a zoom with a timer, and that timer fails when the map is gone by then
  useEffect(
    () => () => {
      (map as unknown as { _animatingZoom: boolean })._animatingZoom = false;
    },
    [map],
  );
  return null;
}

/** Leaflet does not know that the world is round: near 180 degrees everything is moved to the side of the city. */
const beside =
  (city: LatLon) =>
  ([lat, lon]: LatLon): LatLon => [lat, lon - 360 * Math.round((lon - city[1]) / 360)];

/** The same trip on a flat map, for devices that cannot draw the 3D city. */
export default function FlatMap({ city, places: allPlaces, legs: allLegs, walker, view: wish, padding, avoid, motion, onPick }: SceneProps) {
  const { places, legs, view } = useMemo(() => {
    const near = beside(city);
    return {
      places: allPlaces.map((p) => ({ ...p, at: near(p.at) })),
      legs: allLegs.map((l) => ({ ...l, from: near(l.from), to: near(l.to) })),
      view:
        wish.kind === "all" ? { ...wish, points: wish.points.map(near) }
        : wish.kind === "camera" ? { ...wish, center: near(wish.center) }
        : { ...wish, at: near(wish.at) },
    };
  }, [city, allPlaces, allLegs, wish]);
  const leg = walker && legs.find((l) => l.id === walker.leg);
  const along = (i: 0 | 1) => leg!.from[i] + (leg!.to[i] - leg!.from[i]) * walker!.k;
  return (
    <>
      <MapContainer
        key={city.join()}
        center={city}
        zoom={12}
        className="flat-map"
        zoomControl={false}
        attributionControl={false}
      >
        <TileLayer url={TILE_URL} maxZoom={19} className="flat-tiles" />
        {legs.map(
          (l) =>
            l.state !== "gone" && (
              <Polyline
                key={`${l.id}-${l.state}-${l.kind}`}
                positions={[l.from, l.to]}
                interactive={false}
                className={`flat-leg is-${l.state} is-${l.kind}`}
              />
            ),
        )}
        {places.map(
          (p) =>
            p.state !== "gone" && (
              <Marker
                key={p.id}
                position={p.at}
                icon={iconOf(p)}
                zIndexOffset={p.state === "chosen" || p.state === "refused" ? 1000 : 0}
                keyboard={false}
                eventHandlers={{
                  add: (e) => (e.target as L.Marker).getElement()?.setAttribute("aria-label", p.name),
                  click: () => onPick?.(p.id),
                }}
              />
            ),
        )}
        {leg && (
          <Marker position={[along(0), along(1)]} icon={walkerIcon(walker!.label)} interactive={false} zIndexOffset={2000} />
        )}
        <Camera view={view} padding={padding} motion={motion} avoid={avoid} places={places} />
      </MapContainer>
      <p className="credit">
        © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>
      </p>
    </>
  );
}
