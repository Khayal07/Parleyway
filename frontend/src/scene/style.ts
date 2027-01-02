/** The ground under the model: our own MapLibre style on OpenFreeMap tiles, and its colours by light. */
import type {
  DataDrivenPropertyValueSpecification,
  FilterSpecification,
  LayerSpecification,
  LineLayerSpecification,
  Map as MapLibre,
  StyleSpecification,
} from "maplibre-gl";
import { css, mix, type Colours, type Rgb } from "./light";

const MAIN = ["motorway", "trunk", "primary", "secondary", "tertiary"];
const MINOR = ["minor", "service", "pedestrian", "path", "track", "busway"];

/** Line width at zoom 13, 15 and 17.5. */
const width = (a: number, b: number, c: number): DataDrivenPropertyValueSpecification<number> => [
  "interpolate", ["exponential", 1.7], ["zoom"], 10, a * 0.5, 13, a, 15, b, 17.5, c,
];

const WIDTHS: Record<string, [number, number, number]> = {
  minor: [0.4, 2.6, 13],
  main: [1.4, 7, 30],
  rails: [0.5, 1.6, 5],
  streams: [0.5, 2, 8],
  "lamps-minor": [0.5, 3, 12],
  "lamps-wide": [4, 20, 70],
  lamps: [0.8, 3.4, 13],
};
const BLURS: Record<string, [number, number, number]> = {
  "lamps-minor": [0.4, 2, 7],
  "lamps-wide": [4, 18, 60],
  lamps: [0.3, 1.6, 6],
};

const classes = (names: string[]): FilterSpecification => ["match", ["get", "class"], names, true, false];
const lines = (names: string[]): FilterSpecification => [
  "all", ["match", ["get", "class"], names, true, false], ["!=", ["get", "brunnel"], "tunnel"], ["==", ["geometry-type"], "LineString"],
];

const line = (id: string, sourceLayer: string, filter: FilterSpecification, minzoom: number): LineLayerSpecification => ({
  id,
  type: "line",
  source: "omt",
  "source-layer": sourceLayer,
  minzoom,
  filter,
  layout: { "line-cap": "round", "line-join": "round" },
  paint: { "line-width": width(...WIDTHS[id]), ...(BLURS[id] && { "line-blur": width(...BLURS[id]) }) },
});

const area = (id: string, sourceLayer: string, filter: FilterSpecification | null, opacity = 1): LayerSpecification => ({
  id,
  type: "fill",
  source: "omt",
  "source-layer": sourceLayer,
  ...(filter && { filter }),
  paint: { "fill-opacity": opacity },
});

/** The model of the city is drawn between the two parts of this list: see BELOW_MODEL. */
export function cityStyle(): StyleSpecification {
  return {
    version: 8,
    transition: { duration: 0, delay: 0 },
    sources: { omt: { type: "vector", url: "https://tiles.openfreemap.org/planet" } },
    layers: [
      { id: "land", type: "background" },
      area("fields", "landcover", classes(["farmland"]), 0.45),
      area("bare", "landcover", classes(["sand", "rock"]), 0.5),
      area("built", "landuse", classes(["residential", "commercial", "retail", "industrial"]), 0.5),
      area("woods", "landcover", classes(["wood"])),
      area("green", "landcover", classes(["grass"])),
      area("parks", "park", null, 0.5),
      area("graves", "landuse", classes(["cemetery"]), 0.6),
      area("water", "water", ["!=", ["get", "brunnel"], "tunnel"]),
      line("streams", "waterway", ["!=", ["get", "brunnel"], "tunnel"], 11),
      area("piers", "transportation", ["==", ["geometry-type"], "Polygon"]),
      // Outlines of the houses whose 3D model is not loaded (yet)
      { ...area("plans", "building", null), minzoom: 13 } as LayerSpecification,
      line("rails", "transportation", lines(["rail", "transit"]), 12),
      line("minor", "transportation", lines(MINOR), 12),
      line("main", "transportation", lines(MAIN), 8),
      line("lamps-minor", "transportation", lines(MINOR), 13),
      line("lamps-wide", "transportation", lines(MAIN), 11),
      line("lamps", "transportation", lines(MAIN), 11),
    ],
  };
}

/** The shaded water lies on the flat one. */
export const ABOVE_WATER = "streams";

/** Little towns have little to show: there the streets carry the picture and are drawn wider. */
export function setStreetWidth(map: MapLibre, factor: number) {
  for (const [id, [a, b, c]] of Object.entries(WIDTHS))
    if (map.getLayer(id)) map.setPaintProperty(id, "line-width", width(a * factor, b * factor, c * factor));
}

export function paintGround(map: MapLibre, c: Colours) {
  const set = (id: string, property: "background-color" | "fill-color" | "line-color", value: string) => {
    if (map.getLayer(id)) map.setPaintProperty(id, property, value, { validate: false });
  };
  const shade = (colour: Rgb, k: number): Rgb => [colour[0] * k, colour[1] * k, colour[2] * k];
  set("land", "background-color", css(c.land));
  set("fields", "fill-color", css(mix(c.land, c.park, 0.45)));
  set("bare", "fill-color", css(mix(c.land, c.road, 0.5)));
  set("built", "fill-color", css(shade(c.land, 0.96)));
  for (const id of ["green", "parks", "graves"]) set(id, "fill-color", css(c.park));
  // a forest without trees on it (far away, or not loaded) is as dark as one with trees
  set("woods", "fill-color", css(mix(c.park, shade(c.tree, 1.12), 0.45)));
  set("water", "fill-color", css(c.water));
  set("streams", "line-color", css(c.water));
  set("piers", "fill-color", css(c.land));
  // as bright as the walls in this light, so that the change to the 3D houses is not seen
  const wall: Rgb = [0, 1, 2].map((i) => c.roof[i] * (c.amb[i] * 0.95 + c.sun[i] * c.sunI * 0.45)) as Rgb;
  set("plans", "fill-color", css(mix(c.land, wall, 0.75)));
  // At night the lamps light the streets, and the streets themselves are dark
  const street = mix(c.road, shade(c.land, 1.25), c.lamps * 0.85);
  set("minor", "line-color", css(street));
  set("main", "line-color", css(street));
  set("rails", "line-color", css(shade(c.land, 0.82)));
  const amber: Rgb = [0.96, 0.66, 0.33];
  set("lamps", "line-color", css([1, 0.84, 0.56], 0.95 * c.lamps));
  set("lamps-wide", "line-color", css(amber, 0.34 * c.lamps));
  set("lamps-minor", "line-color", css(amber, 0.5 * c.lamps));
}
