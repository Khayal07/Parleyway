import { fireEvent, render, screen } from "@testing-library/react";
import L from "leaflet";
import { beforeEach, expect, test, vi, type MockInstance } from "vitest";
import App from "../App";
import { fakeApi, item, mapSize, media, plan, reply, trip } from "./helpers";

// For somebody who asked for less motion the camera jumps instead of flying.
// A file of its own: the animation library reads this setting only once per page
let fly: MockInstance;
let set: MockInstance;

beforeEach(async () => {
  media("reduce");
  mapSize(905, 700);
  fly = vi.spyOn(L.Map.prototype, "flyTo");
  set = vi.spyOn(L.Map.prototype, "setView");
  window.history.replaceState({}, "", "/?share=abc");
  const twoDays = plan(item("A"), item("B", { lat: 41.95 }));
  twoDays.days.push({ day: 2, date: "2027-02-02", items: [item("C", { lat: 41.8 })] });
  fakeApi(() => reply(trip("rome", "Rome", { itinerary: twoDays })));
  render(<App />);
  await screen.findByRole("slider", { name: "Drag to fly the route" });
  set.mockClear();
});

test.each([
  ["the timeline", () => fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowRight" })],
  ["another day", () => fireEvent.click(screen.getAllByText("Day 2")[0])],
])("for %s", (_name, move) => {
  move();
  expect(fly).not.toHaveBeenCalled();
  expect(set).toHaveBeenCalled();
  for (const [, , options] of set.mock.calls) expect(options).toMatchObject({ animate: false });
});
