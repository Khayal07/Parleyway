import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import L from "leaflet";
import { useState } from "react";
import { beforeEach, describe, expect, test, vi, type MockInstance } from "vitest";
import MissionControl from "../components/MissionControl";
import { mapPadding } from "../lib/mapPadding";
import type { Phase } from "../streamState";
import type { Itinerary } from "../types";
import { fakeApi, item, mapSize, message, plan, reply, trip } from "./helpers";

// A route about 10 km wide
const stops = [
  item("West", { lat: 41.9, lon: 12.45 }),
  item("Middle", { lat: 41.88, lon: 12.5 }),
  item("East", { lat: 41.86, lon: 12.55 }),
];
const rome: Itinerary = { ...plan(...stops), days: [...plan(...stops).days, { day: 2, date: "2027-02-02", items: [item("Day two A"), item("Day two B", { lat: 41.91 })] }] };

function Screen({ phase = "done", readOnly = false }: { phase?: Phase; readOnly?: boolean }) {
  const [day, setDay] = useState(0);
  return (
    <MissionControl
      trip={trip("rome", "Rome")}
      phase={phase}
      status={phase}
      messages={phase === "done" ? [] : [message(1, { agent: "interest", role: "proposal", payload: { days: rome.days } })]}
      itinerary={phase === "done" ? rome : null}
      cityCenter={[41.9, 12.5]}
      selectedDay={day}
      onSelectDay={setDay}
      onItineraryChange={() => {}}
      onError={() => {}}
      onSuccess={() => {}}
      readOnly={readOnly}
    />
  );
}

let fit: MockInstance<L.Map["fitBounds"]>;
const map = () => fit.mock.contexts.at(-1) as L.Map;
const click = (name: string) => fireEvent.click(screen.getAllByText(name)[0]);
const slider = () => screen.getByRole("slider", { name: "Drag to fly the route" });

beforeEach(() => {
  fakeApi(() => reply(rome));
  fit = vi.spyOn(L.Map.prototype, "fitBounds");
});

test("the route fits the screen when the map tab is opened on a phone", () => {
  mapSize(343, 520);
  render(<Screen phase="streaming" />);
  click("Map");
  const route = L.latLngBounds(stops.map((s) => [s.lat!, s.lon!]));
  expect(map().getSize().x).toBe(343);
  expect(map().getBounds().contains(route)).toBe(true);
  expect(map().getZoom()).toBeLessThan(13);
});

describe("the camera", () => {
  const right = () => (fit.mock.lastCall![1]!.paddingBottomRight as [number, number])[0];

  test("keeps the route beside the open drawer and uses the whole map without it", () => {
    mapSize(905, 700);
    render(<Screen />);
    expect(right()).toBeGreaterThan(420);
    const before = fit.mock.calls.length;
    click("✕ Close");
    expect(fit.mock.calls.length).toBe(before + 1);
    expect(right()).toBeLessThan(100);
  });

  test.each(["wheel", "dblClick", "touchMove"] as const)("stays where the user put it (%s)", (gesture) => {
    mapSize(905, 700);
    render(<Screen />);
    fireEvent[gesture](document.querySelector(".leaflet-container")!);
    fit.mockClear();
    click("✕ Close");
    expect(fit).not.toHaveBeenCalled();
    click("Day 2");
    expect(fit).toHaveBeenCalledTimes(1);
  });

  test("goes to a day that is chosen after a stop was shown on the map", () => {
    mapSize(905, 700);
    render(<Screen />);
    fireEvent.click(screen.getByText("West").closest("li")!);
    fit.mockClear();
    click("Day 2");
    expect(fit).toHaveBeenCalledTimes(1);
  });
});

test("leaving the trip in the middle of a zoom is not an error", async () => {
  mapSize(905, 700);
  const { unmount } = render(<Screen />);
  click("Day 2");
  const zooming = map() as unknown as { _animatingZoom: boolean; _onZoomTransitionEnd: () => void };
  await waitFor(() => expect(zooming._animatingZoom).toBe(true));
  unmount();
  expect(() => zooming._onZoomTransitionEnd()).not.toThrow(); // what Leaflet's timer does a moment later
});

describe("the padding around what covers the map", () => {
  const none = { right: 0, bottom: 0, top: 0, panels: { width: 0, height: 0 } };
  const panels = { width: 220, height: 230 };

  test("is only some air when nothing does", () => {
    expect(mapPadding({ x: 900, y: 700 }, none)).toEqual({ paddingTopLeft: [40, 40], paddingBottomRight: [40, 40] });
  });

  test("leaves out the drawer, the budget panels and the timeline on a wide screen", () => {
    expect(mapPadding({ x: 905, y: 740 }, { right: 420, bottom: 130, top: 46, panels })).toEqual({
      paddingTopLeft: [260, 86],
      paddingBottomRight: [460, 170],
    });
  });

  test("goes under the budget panels when there is no room beside them", () => {
    expect(mapPadding({ x: 800, y: 740 }, { right: 420, bottom: 130, top: 46, panels })).toEqual({
      paddingTopLeft: [40, 270],
      paddingBottomRight: [460, 170],
    });
  });

  test("still goes beside the drawer on a small laptop", () => {
    const { paddingTopLeft, paddingBottomRight } = mapPadding({ x: 632, y: 633 }, { right: 420, bottom: 130, top: 80, panels });
    expect([paddingTopLeft, paddingBottomRight]).toEqual([[40, 270], [460, 170]]);
  });

  test("ignores the drawer on a phone, where it covers everything, but not the panels", () => {
    const phone = { right: 420, bottom: 117, top: 80, panels: { width: 220, height: 250 } };
    expect(mapPadding({ x: 341, y: 585 }, phone)).toEqual({ paddingTopLeft: [40, 290], paddingBottomRight: [40, 157] });
  });

  test("only keeps clear of the day buttons on a phone too low for more", () => {
    const phone = { right: 0, bottom: 117, top: 80, panels: { width: 220, height: 250 } };
    expect(mapPadding({ x: 341, y: 440 }, phone).paddingTopLeft).toEqual([40, 120]);
  });

  test("never leaves less than nothing", () => {
    expect(mapPadding({ x: 200, y: 200 }, { right: 420, bottom: 130, top: 46, panels })).toEqual(
      mapPadding({ x: 200, y: 200 }, none),
    );
  });
});

describe("the timeline", () => {
  const value = () => slider().getAttribute("aria-valuetext");
  const press = (key: string) => fireEvent.keyDown(slider(), { key });

  test("moves with the keyboard", () => {
    mapSize(905, 700);
    render(<Screen />);
    expect(slider().tabIndex).toBe(0);
    press("ArrowRight");
    expect(value()).toBe("Middle");
    press("End");
    expect(value()).toBe("Day two B");
    press("ArrowRight");
    expect(value()).toBe("Day two B");
    press("ArrowLeft");
    press("Home");
    expect(value()).toBe("West");
  });

  test("follows the last place when its tab is opened on a phone", async () => {
    const resized: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: () => void) {}
        observe(el: Element) {
          if (el.contains(slider())) resized.push(this.callback);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    mapSize(343, 520);
    render(<Screen phase="streaming" />);
    click("Map");
    act(() => resized.forEach((callback) => callback()));
    await waitFor(() => expect(slider().style.transform).toContain("translateX(325px)"));
  });

  test("the play button stands above it in one column, so they cannot overlap", () => {
    render(<Screen />);
    const play = screen.getByText("Play route").closest("button")!;
    const column = play.parentElement!;
    expect(column.contains(slider())).toBe(true);
    expect(column.className).toContain("flex-col");
  });
});

test("every pin is named for a screen reader and keeps its element when the map is drawn again", () => {
  const icons = vi.spyOn(L.Marker.prototype, "setIcon");
  render(<Screen />);
  const names = [...document.querySelectorAll(".leaflet-marker-icon")].map((m) => m.getAttribute("aria-label"));
  expect(names).toEqual(["West", "Middle", "East", "Day two A", "Day two B"]);
  click("Play route");
  expect(icons).not.toHaveBeenCalled();
});
