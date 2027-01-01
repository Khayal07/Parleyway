import { beforeEach, describe, expect, test, vi } from "vitest";
import { listTrips, openTripStream } from "../api";
import { fakeApi, fakeStreams, FakeEventSource, reply } from "./helpers";

describe("request errors are always codes the UI can translate", () => {
  test("no network", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(listTrips()).rejects.toThrow("connection_lost");
  });

  test("a page that is not JSON", async () => {
    fakeApi(() => reply(undefined, 200));
    await expect(listTrips()).rejects.toThrow("request_failed");
  });
});

describe("trip stream", () => {
  let tickets: number;
  const handlers = () => ({
    onMessage: vi.fn(),
    onStatus: vi.fn(),
    onItinerary: vi.fn(),
    onDone: vi.fn(),
    onError: vi.fn(),
    onAuthLost: vi.fn(),
  });
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(() => {
    vi.useFakeTimers();
    fakeStreams();
    tickets = 0;
    fakeApi((call) => (call === "POST /api/trips/t1/stream-ticket" ? reply({ ticket: `k${++tickets}` }) : undefined));
  });

  test("a refused connection is reopened with a new ticket", async () => {
    const h = handlers();
    openTripStream("t1", h);
    await wait(0);
    FakeEventSource.opened[0].drop();
    await wait(1000);

    expect(FakeEventSource.opened.map((s) => s.url)).toEqual([
      "/api/trips/t1/stream?ticket=k1",
      "/api/trips/t1/stream?ticket=k2",
    ]);
    FakeEventSource.opened[1].emit("status", { status: "done" });
    expect(h.onStatus).toHaveBeenCalledWith("done");
    expect(h.onError).not.toHaveBeenCalled();
  });

  test("it gives up after a few tries and says so once", async () => {
    const h = handlers();
    FakeEventSource.refuse = true;
    openTripStream("t1", h);
    await wait(10 * 60_000);

    expect(FakeEventSource.opened).toHaveLength(5);
    expect(h.onError.mock.calls).toEqual([["connection_lost"]]);
  });

  test("a failed ticket request is retried too", async () => {
    let n = 0;
    fakeApi(() => {
      if (++n === 1) throw new TypeError("Failed to fetch");
      return reply({ ticket: "k" });
    });
    openTripStream("t1", handlers());
    await wait(1000);
    expect(FakeEventSource.opened).toHaveLength(1);
  });

  test("a trip that does not exist is not retried", async () => {
    const calls = fakeApi(() => undefined);
    const h = handlers();
    openTripStream("t1", h);
    await wait(60_000);
    expect(calls).toHaveLength(1);
    expect(h.onError).toHaveBeenCalledWith("trip_not_found");
  });

  test("closing the stream cancels a planned retry", async () => {
    const close = openTripStream("t1", handlers());
    await wait(0);
    FakeEventSource.opened[0].drop();
    close();
    await wait(60_000);
    expect(FakeEventSource.opened).toHaveLength(1);
  });

  test("a planning error ends the run on screen", async () => {
    const h = handlers();
    openTripStream("t1", h);
    await wait(0);
    FakeEventSource.opened[0].emit("error", { detail: "planning_failed" });
    await wait(60_000);
    expect(h.onStatus).toHaveBeenCalledWith("failed");
    expect(h.onError).toHaveBeenCalledWith("planning_failed");
    expect(FakeEventSource.opened).toHaveLength(1);
  });
});
