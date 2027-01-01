import { vi } from "vitest";
import type { Itinerary, ItineraryItem, TripDetail } from "../types";

export function item(name: string, extra: Partial<ItineraryItem> = {}): ItineraryItem {
  return { name, category: "art", est_cost: 10, duration_min: 60, lat: 41.9, lon: 12.5, start_time: "09:30", ...extra };
}

export function plan(...items: ItineraryItem[]): Itinerary {
  return { days: [{ day: 1, date: "2027-02-01", items }], total_cost: 40 };
}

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
    itinerary: plan(item(`${city} one`), item(`${city} two`, { lat: 41.95, est_cost: 30 })),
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
