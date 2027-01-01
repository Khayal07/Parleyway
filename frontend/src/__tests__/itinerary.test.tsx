import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import App from "../App";
import ItineraryPanel from "../components/ItineraryPanel";
import PrintableItinerary from "../components/PrintableItinerary";
import type { DayEvent, Itinerary, LodgingV2 } from "../types";
import { fakeApi, item, plan, reply, signedIn, trip } from "./helpers";

const onChange = vi.fn();
const onFocusItem = vi.fn();
const twoDays: Itinerary = {
  days: [
    { day: 1, date: "2027-02-01", items: [item("Colosseo"), item("Trevi"), item("Pantheon")] },
    { day: 2, date: "2027-02-02", items: [] },
  ],
  total_cost: 60,
};

let saved: string[];

function show(itinerary: Itinerary, editable = true) {
  saved = [];
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method === "PATCH") saved.push(String(init.body));
    return reply(init?.method === "PATCH" ? itinerary : { rates: {} });
  });
  return render(
    <ItineraryPanel
      itinerary={itinerary}
      currency="USD"
      selectedDay={0}
      onSelectDay={() => {}}
      tripId="t1"
      editable={editable}
      onChange={onChange}
      onError={() => {}}
      onFocusItem={onFocusItem}
    />,
  );
}

const savedDays = () => JSON.parse(saved[0]).days as { day: number; items: string[] }[];

beforeEach(() => {
  onChange.mockClear();
  onFocusItem.mockClear();
});

describe("moving a stop", () => {
  // Rows of 80 px from top to bottom, because jsdom has no layout: first the day, then its stops
  beforeEach(() => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const rows = [...document.querySelectorAll("h3, li")];
      const row = rows.indexOf(this.matches("li") ? this : (this.querySelector(":scope > h3") ?? this));
      return row < 0 ? new DOMRect() : new DOMRect(0, row * 80, 300, 76);
    });
  });
  const pause = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));
  const handle = (nr: number) => document.querySelectorAll<HTMLElement>("[aria-roledescription=sortable]")[nr];
  const press = async (code: string) => {
    fireEvent.keyDown(document.activeElement!, { code });
    await pause(30);
  };
  const row = (name: string) => screen.getByText(name).closest("li")!;
  const dragged = () => document.querySelector("[id^=DndLiveRegion]")!.textContent !== "";

  test("with the keyboard goes one place per key press", async () => {
    show(twoDays);
    handle(0).focus();
    await press("Space");
    await press("ArrowDown");
    await press("Space");
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(savedDays()[0].items).toEqual(["Trevi", "Colosseo", "Pantheon"]);
  });

  test("to a day without stops works", async () => {
    show(twoDays);
    handle(2).focus();
    await press("Space");
    await press("ArrowDown");
    expect(document.body.textContent).toContain("Pantheon: day 2, position 1.");
    await press("Space");
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(savedDays()).toEqual([
      { day: 1, items: ["Colosseo", "Trevi"] },
      { day: 2, items: ["Pantheon"] },
    ]);
  });

  test("to another day leaves the second stop of the same name where it is", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {}); // two rows with the same key
    show({
      days: [
        { day: 1, date: "2027-02-01", items: [item("Trevi"), item("Colosseo"), item("Trevi")] },
        { day: 2, date: "2027-02-02", items: [] },
      ],
      total_cost: 60,
    });
    handle(2).focus();
    await press("Space");
    await press("ArrowDown");
    await press("Space");
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(savedDays()).toEqual([
      { day: 1, items: ["Colosseo", "Trevi"] },
      { day: 2, items: ["Trevi"] },
    ]);
  });

  test("a swipe scrolls the list, resting the finger picks the stop up", async () => {
    show(twoDays);
    const target = row("Trevi");
    const touch = (x: number, y: number) => ({ touches: [{ clientX: x, clientY: y }], clientX: x, clientY: y, isPrimary: true, button: 0 });

    fireEvent.pointerDown(target, touch(50, 100));
    fireEvent.touchStart(target, touch(50, 100));
    fireEvent.pointerMove(target, touch(50, 60));
    fireEvent.touchMove(target, touch(50, 60));
    await pause(300);
    expect(dragged()).toBe(false);
    fireEvent.touchEnd(target);
    fireEvent.pointerUp(target);

    fireEvent.touchStart(target, touch(50, 100));
    await pause(300);
    expect(dragged()).toBe(true);
    fireEvent.touchCancel(target);
    await pause(60); // dnd-kit swallows clicks for a moment after a drag
  });

  test("a mouse drags the row too", async () => {
    show(twoDays);
    fireEvent.mouseDown(row("Trevi"), { clientX: 50, clientY: 100 });
    fireEvent.mouseMove(document, { clientX: 50, clientY: 120 });
    await pause(30);
    expect(dragged()).toBe(true);
    fireEvent.mouseUp(document);
    await pause(60);
  });
});

test("the name of a stop is a button that shows it on the map", () => {
  show(twoDays);
  const name = screen.getByRole("button", { name: "Trevi" });
  expect(fireEvent.keyDown(name, { code: "Enter" })).toBe(true); // not the start of a drag
  fireEvent.click(name);
  expect(onFocusItem).toHaveBeenCalledWith(1, twoDays.days[0].items[1]);
});

test("moving is explained in the language of the page", async () => {
  signedIn();
  localStorage.setItem("parleyway-lang", "az");
  window.history.replaceState({}, "", "/?trip=rome");
  fakeApi(() => reply(trip("rome", "Rome")));
  render(<App />);
  await screen.findByText("KONSENSUS AXINI");
  const handle = document.querySelector<HTMLElement>("[aria-roledescription=sortable]")!;
  expect(document.getElementById(handle.getAttribute("aria-describedby")!)!.textContent).toContain("boşluq");
  fireEvent.keyDown(handle, { code: "Space" });
  await waitFor(() => expect(document.body.textContent).toContain("Rome one götürüldü."));
});

const lodging: LodgingV2 = {
  v: 2,
  rooms: 1,
  stays: [
    { name: "Hotel Roma", lat: 41.9, lon: 12.5, from_day: 1, to_day: 1, nights: 1, check_in: "2027-02-01", check_out: "2027-02-02", nightly_est: 80, total: 80 },
  ],
  airport: null,
  transfers: [],
  center: null,
  arrival: "10:00",
  departure: "00:40",
  assumed: { arrival: true, departure: false },
  stays_total: 80,
  transfers_total: 0,
  total: 80,
};
const departure: DayEvent = { kind: "departure", at: "end", time: "21:25", previous_day: true, flight: "00:40" };
const night: Itinerary = { ...plan(item("Colosseo")), lodging };
night.days = [{ ...night.days[0], events: [departure], weather: { code: 3, t_max: null, t_min: null, precip: null } }];

describe.each([
  ["the itinerary", () => show(night)],
  ["the PDF", () => render(<PrintableItinerary trip={trip("rome", "Rome")} itinerary={night} />)],
])("%s", (_name, draw) => {
  beforeEach(() => {
    fakeApi(() => undefined);
    draw();
  });
  const text = () => document.body.textContent!;

  test("says when a step happens the evening before", () => {
    expect(screen.getByText("day before").parentElement!.textContent).toBe("21:25 day before");
  });

  test("says what the prices count", () => {
    expect(text()).toContain("Place prices are per person");
  });

  test("says which flight time was assumed", () => {
    expect(text()).toContain("Landing time not given — assumed 10:00");
  });

  test("shows no degrees when the forecast has none", () => {
    expect(text()).toContain("⛅");
    expect(text()).not.toContain("°");
  });
});

test("the PDF is in the language of the page", async () => {
  localStorage.setItem("parleyway-lang", "az");
  window.history.replaceState({}, "", "/?share=abc");
  fakeApi(() => reply(trip("rome", "Rome")));
  render(<App />);
  await waitFor(() => expect(document.querySelector(".print-only")).toBeTruthy());
  const pdf = document.querySelector(".print-only")!.textContent!;
  expect(pdf).toContain("Məzənnə: exchangerate-api.com");
  expect(pdf).not.toContain("Weather by");
});
