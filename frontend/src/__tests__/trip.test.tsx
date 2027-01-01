import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import App from "../App";
import type { TripDetail } from "../types";
import { fakeApi, fakeStreams, FakeEventSource, item, media, message, plan, reply, signedIn, trip } from "./helpers";

// The trip screen, opened from its address
const click = (name: string | RegExp) => fireEvent.click(screen.getByText(name));
const onScreen = () => document.querySelector(".app-screen")!.textContent!;

const focused = () => document.activeElement!.textContent;

async function open(detail: TripDetail, handle: Parameters<typeof fakeApi>[0] = () => undefined) {
  signedIn();
  window.history.replaceState({}, "", `/?trip=${detail.id}`);
  const calls = fakeApi((c) => handle(c) ?? (c === `GET /api/trips/${detail.id}` ? reply(detail) : undefined));
  render(<App />);
  await screen.findByText("CONSENSUS STREAM");
  return calls;
}

beforeEach(() => {
  fakeStreams();
});

describe("a trip that failed", () => {
  const failed = trip("rome", "Rome", {
    status: "failed",
    itinerary: null,
    budget: 750,
    currency: "EUR",
    travelers: 3,
    start_date: "2027-05-01",
    end_date: "2027-05-03",
    interests: ["food"],
    must_visit: ["Colosseum", "Trevi"],
    avoid: ["Vatican"],
    pace: "relaxed",
    arrival_time: "14:20",
  });

  test("gives its details back to the form", async () => {
    await open(failed);
    click("New trip");
    await screen.findByText("Where are we going?");
    const value = (label: string | RegExp) => screen.getByLabelText<HTMLInputElement>(label).value;
    expect(value("City")).toBe("Rome");
    expect(value("Start")).toBe("2027-05-01");
    expect(value("End")).toBe("2027-05-03");
    expect(value("Budget")).toBe("750");
    expect(value("Currency")).toBe("EUR");
    expect(value("Travelers")).toBe("3");
    expect(value(/Must-see/)).toBe("Colosseum\nTrevi");
    expect(value(/Places to skip/)).toBe("Vatican");
    expect(value(/Flight lands/)).toBe("14:20");
    expect(screen.getByText("food").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Relaxed").getAttribute("aria-pressed")).toBe("true");
  });

  test("leaves nothing in the form for the next user", async () => {
    await open(failed, (c) => (c === "POST /api/auth/login" ? reply({ token: "t2", email: "next@user.az" }) : undefined));
    click("Log out");
    click("Sign in");
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "next@user.az" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "12345678" } });
    click("Log in");
    await screen.findByText("Where are we going?");
    expect(screen.getByLabelText<HTMLInputElement>("City").value).toBe("");
  });

  test("says so in the chat header, in both languages", async () => {
    await open(failed);
    expect(onScreen()).toContain("CONSENSUS STREAMfailed");
    click("AZ");
    expect(onScreen()).toContain("KONSENSUS AXINIalınmadı");
  });

  test("without messages does not ask to fill in a form that is not there", async () => {
    await open({ ...failed, messages: [] });
    expect(onScreen()).not.toContain("Fill in the form");
    expect(onScreen()).toContain("The agents have not started on this trip.");
  });
});

test("after a good trip the form is empty", async () => {
  await open(trip("rome", "Rome"));
  click("New trip");
  await screen.findByText("Where are we going?");
  expect(screen.getByLabelText<HTMLInputElement>("City").value).toBe("");
});

test("a trip whose stream is refused is waiting, not active, and can be tried again", async () => {
  let quota = true;
  await open(trip("rome", "Rome", { status: "pending", itinerary: null, messages: [] }), (c) => {
    if (!c.endsWith("/stream-ticket")) return undefined;
    return quota ? reply({ detail: "trip_quota_user" }, 429) : reply({ ticket: "k" });
  });
  expect(await screen.findByText(/You've reached today's trip limit/)).toBeTruthy();
  expect(onScreen()).toContain("CONSENSUS STREAMwaiting");
  expect(onScreen()).not.toContain("MISSION COMPLETE");
  expect(onScreen()).not.toContain("Acquiring city coordinates");

  quota = false;
  click("Try again");
  await waitFor(() => expect(FakeEventSource.opened).toHaveLength(1));
  expect(onScreen()).toContain("CONSENSUS STREAMactive");
  expect(screen.queryByText(/You've reached/)).toBeNull();
});

test("a waiting trip can still be tried again after its message is closed", async () => {
  let quota = true;
  await open(trip("rome", "Rome", { status: "pending", itinerary: null, messages: [] }), (c) => {
    if (!c.endsWith("/stream-ticket")) return undefined;
    return quota ? reply({ detail: "trip_quota_user" }, 429) : reply({ ticket: "k" });
  });
  await screen.findByRole("alert");
  fireEvent.click(screen.getByLabelText("Close"));
  expect(screen.queryByRole("alert")).toBeNull();

  quota = false;
  click("Try again");
  await waitFor(() => expect(FakeEventSource.opened).toHaveLength(1));
  expect(onScreen()).toContain("CONSENSUS STREAMactive");
  expect(screen.queryByText("Try again")).toBeNull();
});

describe("the error message", () => {
  const failing = (c: string) => (c.startsWith("POST /api/trips/rome/share") ? reply({ detail: "share_failed" }, 500) : undefined);

  test("can be closed", async () => {
    await open(trip("rome", "Rome"), failing);
    click("Share");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't create a share link");
    fireEvent.click(alert.querySelector("[aria-label='Close']")!);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("goes away when the next try works", async () => {
    vi.stubGlobal("prompt", () => null);
    let broken = true;
    await open(trip("rome", "Rome"), (c) => {
      if (broken) return failing(c);
      return c.startsWith("POST") ? reply({ token: "abc" }) : undefined;
    });
    click("Share");
    await screen.findByRole("alert");
    broken = false;
    click("Share");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});

test("the link counts as copied only when it was", async () => {
  const prompt = vi.fn(() => null);
  vi.stubGlobal("prompt", prompt);
  await open(trip("rome", "Rome"), (c) => (c === "POST /api/trips/rome/share" ? reply({ token: "abc" }) : undefined));
  click("Share");
  await waitFor(() => expect(prompt).toHaveBeenCalled());
  await screen.findByText("Stop sharing");
  expect(onScreen()).not.toContain("Link copied");
});

test("applying a cheaper plan says that it is applied", async () => {
  const rome = trip("rome", "Rome");
  await open(rome, (c) => (c.startsWith("PATCH") ? reply(rome.itinerary) : undefined));
  click(/BUDGET SIMULATOR/);
  fireEvent.change(screen.getByLabelText("Drag to explore a tighter budget"), { target: { value: "30" } });
  click("Apply");
  expect(await screen.findByText("✓ Applied")).toBeTruthy();
});

test("the simulator opens with the whole plan when its price has cents", async () => {
  const itinerary = plan(item("Museum", { est_cost: 300.1 }), item("Tower", { est_cost: 20.1 }));
  await open(trip("rome", "Rome", { itinerary })); // 640.40 for 2, over the budget of 500
  click(/BUDGET SIMULATOR/);
  expect(onScreen()).toContain("No changes —");
  const slider = screen.getByLabelText<HTMLInputElement>("Drag to explore a tighter budget");
  expect([slider.value, slider.max]).toEqual(["641", "641"]);
});

test("the gauge shows whole numbers", async () => {
  const itinerary = plan(item("Lunch", { category: "food", est_cost: 100.25 }), item("Museum", { est_cost: 149.75 }));
  await open(trip("rome", "Rome", { itinerary }));
  const gauge = screen.getByText("BUDGET ALLOCATION").closest(".hud-panel")!.textContent!;
  expect(gauge).toContain("500/ 500 USD");
  expect(gauge).not.toContain(".");
  expect(gauge).not.toContain("OVER");
});

test("the comparison closes with Esc and gives the focus back", async () => {
  await open(trip("rome", "Rome"));
  click(/BUDGET SIMULATOR/);
  fireEvent.change(screen.getByLabelText("Drag to explore a tighter budget"), { target: { value: "30" } });
  const opener = screen.getByText("A/B");
  opener.focus();
  fireEvent.click(opener);
  const dialog = screen.getByRole("dialog", { name: "PLAN COMPARISON" });
  expect(dialog.contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(focused()).toBe("A/B"));
});

describe("the itinerary drawer", () => {
  test("is open when a finished trip is opened", async () => {
    await open(trip("rome", "Rome"));
    expect(screen.getByLabelText("Remove: Rome one")).toBeTruthy();
  });

  test("keeps the keyboard focus when it closes and opens", async () => {
    await open(trip("rome", "Rome"));
    click(/✕ Close/);
    expect(focused()).toBe("☰ Itinerary");
    click(/☰/);
    expect(focused()).toBe("✕ Close");
  });

  const reachable = (el: Element) => !el.closest("[inert]");
  const behind = () => [
    document.querySelector(".leaflet-container")!,
    screen.getByText("▶").closest("button")!,
    screen.getAllByRole("button", { name: "Day 1", hidden: true })[0],
  ];

  test("on a phone nothing behind it can be reached", async () => {
    media("narrow");
    await open(trip("rome", "Rome"));
    expect(behind().map(reachable)).toEqual([false, false, false]);
    click(/✕ Close/);
    expect(behind().map(reachable)).toEqual([true, true, true]);
  });

  test("on a wide screen the map beside it stays usable", async () => {
    await open(trip("rome", "Rome"));
    expect(behind().map(reachable)).toEqual([true, true, true]);
  });
});

describe("a plan that ended over budget", () => {
  const objection = (id: number) =>
    message(id, { agent: "budget", role: "objection", round: 1, payload: { objections: [], total: 900 } });
  const running = trip("rome", "Rome", { status: "planning", itinerary: null });
  const finish = async (total_cost: number) => {
    await open(running, (c) => (c.endsWith("/stream-ticket") ? reply({ ticket: "k" }) : undefined));
    await waitFor(() => expect(FakeEventSource.opened).toHaveLength(1));
    const [stream] = FakeEventSource.opened;
    act(() => stream.emit("agent_message", objection(2)));
    expect(onScreen()).toContain("BUDGET CONFLICT");
    act(() => stream.emit("status", { status: "done" }));
    expect(onScreen()).not.toContain("CONSENSUS REACHED"); // the plan itself comes a moment later
    act(() => stream.emit("itinerary", { ...trip("rome", "Rome").itinerary, total_cost }));
  };

  test("is not called a consensus", async () => {
    await finish(900);
    expect(onScreen()).toContain("BUDGET CONFLICT");
    expect(onScreen()).not.toContain("CONSENSUS REACHED");
    expect(onScreen()).toContain("Budgetobjecting");
  });

  test("one that fits after all is", async () => {
    await finish(450);
    expect(onScreen()).toContain("CONSENSUS REACHED");
    expect(onScreen()).toContain("Budgetapproved");
  });
});

test("a plan without any stop still opens", async () => {
  const empty = { days: [1, 2].map((day) => ({ day, date: `2027-02-0${day}`, items: [] })), total_cost: 300 };
  await open(trip("rome", "Rome", { itinerary: empty }));
  expect(screen.getAllByText("No stops on this day.").length).toBeGreaterThanOrEqual(2);
  expect(screen.queryByRole("slider")).toBeNull();
});
