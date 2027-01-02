/** The build of MapLibre that loads its worker from a file, because our page allows no blob scripts. */
declare module "maplibre-gl/dist/maplibre-gl-csp.js" {
  const maplibre: typeof import("maplibre-gl");
  export default maplibre;
}
