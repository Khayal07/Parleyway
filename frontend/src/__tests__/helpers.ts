import { vi } from "vitest";
import type { AgentMsg, Itinerary, ItineraryItem, TripDetail } from "../types";

/** A day this many days from now: the form does not take dates that have passed. */
export const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

export function item(name: string, extra: Partial<ItineraryItem> = {}): ItineraryItem {
  return { name, category: "art", est_cost: 10, duration_min: 60, lat: 41.9, lon: 12.5, start_time: "09:30", ...extra };
}

export function plan(...items: ItineraryItem[]): Itinerary {
  return { days: [{ day: 1, date: "2027-02-01", items }], total_cost: 40 };
}

export const message = (id: number, extra: Partial<AgentMsg>): AgentMsg => ({
  id,
  agent: "system",
  round: 0,
  role: "info",
  content: `message ${id}`,
  ...extra,
});

export function trip(id: string, city: string, extra: Partial<TripDetail> = {}): TripDetail {
  return {
    id,
    city,
    start_date: "2027-02-01",
    end_date: "2027-02-02",
    budget: 500,
    currency: "USD",
    travelers: 2,
    interests: [],
    must_visit: [],
    avoid: [],
    pace: "normal",
    language: "en",
    status: "done",
    messages: [
      { id: 1, agent: "system", round: 0, role: "info", content: "start", payload: { lat: 41.9, lon: 12.5 } },
    ],
    itinerary: plan(item(`${city} one`), item(`${city} two`, { lat: 41.95, est_cost: 30, start_time: "11:30" })),
    ...extra,
  };
}

/** A JSON answer; leave `body` out for a page that is not JSON (an HTML error page). */
export function reply(body?: unknown, status = 200) {
  return {
    ok: status < 400,
    status,
    json: async () => {
      if (body === undefined) throw new SyntaxError("Unexpected token '<'");
      return body;
    },
  };
}

type Reply = ReturnType<typeof reply>;

/** Replaces fetch. `handle` gets "GET /api/trips"; anything it does not answer is a 404. */
export function fakeApi(handle: (call: string) => Reply | Promise<Reply> | undefined) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const call = `${init?.method ?? "GET"} ${url}`;
    calls.push(call);
    if (url.startsWith("/api/rates")) return reply({ base: "USD", rates: {} });
    return (await handle(call)) ?? reply({ detail: "trip_not_found" }, 404);
  });
  return calls;
}

export class FakeEventSource extends EventTarget {
  static CLOSED = 2;
  static opened: FakeEventSource[] = [];
  /** true: every new connection is refused, as with an expired ticket or a 502 */
  static refuse = false;
  readyState = 1;

  constructor(public url: string) {
    super();
    FakeEventSource.opened.push(this);
    if (FakeEventSource.refuse) queueMicrotask(() => this.drop());
  }

  emit(type: string, data: unknown) {
    this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
  }

  drop() {
    this.readyState = FakeEventSource.CLOSED;
    this.dispatchEvent(new Event("error"));
  }

  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
}

export function fakeStreams() {
  FakeEventSource.opened = [];
  FakeEventSource.refuse = false;
  vi.stubGlobal("EventSource", FakeEventSource);
  return FakeEventSource;
}

export function signedIn(email = "a@b.c") {
  localStorage.setItem("parleyway-token", "token");
  localStorage.setItem("parleyway-email", email);
}

/** A promise that the test answers when it wants to. */
export function later<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** Gives the map a size; jsdom has no layout. Like in a browser, nothing in a closed tab has one. */
export function mapSize(width: number, height: number) {
  const shown = (el: HTMLElement, px: number) => (el.closest(".hidden") ? 0 : px);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return shown(this, width);
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return shown(this, height);
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const isMap = this.classList.contains("leaflet-container");
    return isMap ? new DOMRect(0, 0, shown(this, width), shown(this, height)) : new DOMRect();
  });
}

/** The screen of a phone (`narrow`) or of somebody who asked for less motion (`reduce`). */
export function media(...wanted: ("narrow" | "reduce")[]) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches:
      (wanted.includes("narrow") && query.includes("max-width")) ||
      (wanted.includes("reduce") && query.includes("reduced-motion")),
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
}
