import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import L from "leaflet";
import { beforeEach, describe, expect, test, vi, type MockInstance } from "vitest";
import FlatMap from "../components/map/FlatMap";
import Scene from "../components/map/Scene";
import type { CitySceneProps, ScenePlace, SceneProps } from "../scene/types";
import { mapSize } from "./helpers";

// A route about 10 km wide
const at: [number, number][] = [[41.9, 12.45], [41.88, 12.5], [41.86, 12.55]];
const place = (id: string, n: number, extra: Partial<ScenePlace> = {}): ScenePlace => ({
  id, at: at[n], name: id, kind: "stop", state: "normal", height: 0.5, label: [id], ...extra,
});
const props: SceneProps = {
  city: [41.9, 12.5],
  places: [place("West", 0), place("Middle", 1), place("East", 2)],
  legs: [{ id: "a", from: at[0], to: at[1], kind: "walk", state: "normal" }],
  walker: null,
  view: { kind: "all", points: at },
  sun: { alt: 40, az: 180 },
  padding: { top: 200, right: 400, bottom: 100, left: 0 },
  avoid: () => [],
  motion: true,
};

describe("the flat map", () => {
  let fit: MockInstance<L.Map["fitBounds"]>;
  beforeEach(() => {
    mapSize(1200, 800);
    fit = vi.spyOn(L.Map.prototype, "fitBounds");
  });
  const map = () => fit.mock.contexts.at(-1) as L.Map;

  test("shows the whole route beside the panels", () => {
    render(<FlatMap {...props} />);
    expect(map().getBounds().contains(L.latLngBounds(at))).toBe(true);
    expect(fit.mock.lastCall![1]).toMatchObject({ paddingTopLeft: [40, 248], paddingBottomRight: [440, 124] });
  });

  test("uses the whole screen when the panels leave too little", () => {
    render(<FlatMap {...props} padding={{ top: 400, right: 0, bottom: 380, left: 0 }} />);
    expect(fit.mock.lastCall![1]).toMatchObject({ paddingTopLeft: [40, 48], paddingBottomRight: [40, 24] });
  });

  test.each(["wheel", "dblClick", "touchMove"] as const)("stays where the user put it (%s), until another view is asked for", (gesture) => {
    const { rerender } = render(<FlatMap {...props} />);
    fireEvent[gesture](document.querySelector(".leaflet-container")!);
    fit.mockClear();
    rerender(<FlatMap {...props} padding={{ ...props.padding, right: 0 }} />);
    expect(fit).not.toHaveBeenCalled();
    rerender(<FlatMap {...props} view={{ kind: "place", at: at[1] }} />);
    expect(fit).toHaveBeenCalledTimes(1);
  });

  test("leaving it in the middle of a zoom is not an error", async () => {
    const { rerender, unmount } = render(<FlatMap {...props} />);
    rerender(<FlatMap {...props} view={{ kind: "place", at: at[1] }} />);
    const zooming = map() as unknown as { _animatingZoom: boolean; _onZoomTransitionEnd: () => void };
    await waitFor(() => expect(zooming._animatingZoom).toBe(true));
    unmount();
    expect(() => zooming._onZoomTransitionEnd()).not.toThrow(); // what Leaflet's timer does a moment later
  });

  test("names every pin, keeps it while nothing about it changes, and answers a click", () => {
    const icons = vi.spyOn(L.Marker.prototype, "setIcon");
    const onPick = vi.fn();
    const { rerender } = render(<FlatMap {...props} onPick={onPick} />);
    const pins = [...document.querySelectorAll<HTMLElement>(".leaflet-marker-icon")];
    expect(pins.map((m) => m.getAttribute("aria-label"))).toEqual(["West", "Middle", "East"]);
    rerender(<FlatMap {...props} places={props.places.map((p) => ({ ...p }))} onPick={onPick} />);
    expect(icons).not.toHaveBeenCalled();
    fireEvent.click(pins[1]);
    expect(onPick).toHaveBeenCalledWith("Middle");
  });

  test("writes the name of a place as text, never as HTML", () => {
    render(<FlatMap {...props} places={[place("x", 0, { label: ["<img src=x onerror=alert(1)>"] })]} />);
    expect(document.querySelector(".flat-pin img")).toBeNull();
    expect(document.querySelector(".flat-pin")!.textContent).toContain("<img");
  });

  test("a trip across 180 degrees stays together", () => {
    const fiji: [number, number][] = [[-16.8, 179.95], [-16.85, -179.95]];
    render(
      <FlatMap
        {...props}
        city={[-16.8, 179.97]}
        places={[{ ...place("a", 0), at: fiji[0] }, { ...place("b", 0), at: fiji[1] }]}
        legs={[{ id: "a", from: fiji[0], to: fiji[1], kind: "walk", state: "normal" }]}
        view={{ kind: "all", points: fiji }}
      />,
    );
    const shown = map().getBounds();
    expect(shown.getEast() - shown.getWest()).toBeLessThan(1);
  });

  test("names OpenStreetMap", () => {
    render(<FlatMap {...props} />);
    expect(screen.getByText("OpenStreetMap").getAttribute("href")).toContain("openstreetmap.org/copyright");
  });
});

// The 3D city itself needs a graphics card; here only what happens around it
let city: CitySceneProps | null = null;
vi.mock("../scene/CityScene", () => ({
  default: (p: CitySceneProps) => {
    city = p;
    return <div>3D city</div>;
  },
}));

describe("the choice of the map", () => {
  beforeEach(() => {
    city = null;
    sessionStorage.clear();
    vi.resetModules();
  });
  const webgl = (there: boolean) =>
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue((there ? { getExtension: () => null } : null) as never);
  const fresh = async () => (await import("../components/map/Scene")).default;

  test("without WebGL it is the flat one", async () => {
    webgl(false);
    const Fresh = await fresh();
    render(<Fresh {...props} />);
    await waitFor(() => expect(document.querySelector(".flat-map")).toBeTruthy());
    expect(city).toBeNull();
  });

  test("with a data saver too", async () => {
    webgl(true);
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { connection: { saveData: true } }));
    const Fresh = await fresh();
    render(<Fresh {...props} />);
    await waitFor(() => expect(document.querySelector(".flat-map")).toBeTruthy());
  });

  test("a device that is too slow changes to the flat one and is not tried again", async () => {
    webgl(true);
    const Fresh = await fresh();
    const { unmount } = render(<Fresh {...props} />);
    await screen.findByText("3D city");
    city!.onFail("slow");
    await waitFor(() => expect(document.querySelector(".flat-map")).toBeTruthy());
    unmount();
    city = null;
    render(<Fresh {...props} />);
    await waitFor(() => expect(document.querySelector(".flat-map")).toBeTruthy());
    expect(city).toBeNull();
  });

  test("tiles that do not load say nothing about the device", async () => {
    webgl(true);
    const Fresh = await fresh();
    const { unmount } = render(<Fresh {...props} />);
    await screen.findByText("3D city");
    city!.onFail("tiles");
    await waitFor(() => expect(document.querySelector(".flat-map")).toBeTruthy());
    unmount();
    render(<Fresh {...props} />);
    await screen.findByText("3D city");
  });
});

test("the landing page shows a picture instead of a flat map", async () => {
  render(<Scene {...props} instead={<p>picture</p>} />);
  expect(await screen.findByText("picture")).toBeTruthy();
});
