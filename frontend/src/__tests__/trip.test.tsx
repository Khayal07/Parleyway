import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import App from "../App";
import type { LodgingV2, TripDetail } from "../types";
import { fakeApi, fakeStreams, FakeEventSource, item, media, message, plan, reply, signedIn, trip } from "./helpers";

// The trip screen, opened from its address
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const onScreen = () => document.querySelector(".app-screen")!.textContent!;

const focused = () => document.activeElement!.textContent;

async function open(detail: TripDetail, handle: Parameters<typeof fakeApi>[0] = () => undefined) {
  signedIn();
  window.history.replaceState({}, "", `/?trip=${detail.id}`);
  const calls = fakeApi((c) => handle(c) ?? (c === `GET /api/trips/${detail.id}` ? reply(detail) : undefined));
  render(<App />);
  await waitFor(() => expect(document.querySelector(".trip-screen")).toBeTruthy());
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
    click("Change the details");
    await screen.findByText("Where are you going?");
    const value = (label: string | RegExp) => screen.getByLabelText<HTMLInputElement>(label).value;
    expect(value("Where are you going?")).toBe("Rome");
    expect(value("Start")).toBe("2027-05-01");
    expect(value("End")).toBe("2027-05-03");
    expect(value("Budget")).toBe("750");
    expect(value("Currency")).toBe("EUR");
    expect(value("Travelers")).toBe("3");
    expect(value("Places you must see")).toBe("Colosseum\nTrevi");
    expect(value("Places to leave out")).toBe("Vatican");
    expect(value("Flight lands")).toBe("14:20");
    expect(screen.getByText("food").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Relaxed").getAttribute("aria-pressed")).toBe("true");
  });

  test("leaves nothing in the form for the next user", async () => {
    await open(failed, (c) => (c === "POST /api/auth/login" ? reply({ token: "t2", email: "next@user.az" }) : undefined));
    click("Log out");
    click("Log in");
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "next@user.az" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "12345678" } });
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
    await screen.findByText("Where are you going?");
    expect(screen.getByLabelText<HTMLInputElement>("Where are you going?").value).toBe("");
  });

  test("says so in big letters, in both languages", async () => {
    await open(failed);
    expect(screen.getByText("No plan this time")).toBeTruthy();
    fireEvent.click(screen.getByText("AZ"));
    expect(screen.getByText("Plan alınmadı")).toBeTruthy();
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
  await screen.findByText("Where are you going?");
  expect(screen.getByLabelText<HTMLInputElement>("Where are you going?").value).toBe("");
});

test("a trip whose stream is refused is waiting, not active, and can be tried again", async () => {
  let quota = true;
  await open(trip("rome", "Rome", { status: "pending", itinerary: null, messages: [] }), (c) => {
    if (!c.endsWith("/stream-ticket")) return undefined;
    return quota ? reply({ detail: "trip_quota_user" }, 429) : reply({ ticket: "k" });
  });
  expect(await screen.findByText(/You've reached today's trip limit/)).toBeTruthy();
  expect(screen.getByText("Waiting for the agents")).toBeTruthy();
  expect(onScreen()).not.toContain("The agents are thinking");
  expect(screen.queryByText("Open the trip")).toBeNull();

  quota = false;
  fireEvent.click(screen.getAllByText("Try again")[0]);
  await waitFor(() => expect(FakeEventSource.opened).toHaveLength(1));
  expect(onScreen()).toContain("The agents are thinking");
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
  expect(onScreen()).toContain("The agents are thinking");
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
  click("Spend less");
  fireEvent.change(screen.getByLabelText("Drag to explore a tighter budget"), { target: { value: "30" } });
  click("Apply");
  expect(await screen.findByText("Saved")).toBeTruthy();
});

test("the simulator opens with the whole plan when its price has cents", async () => {
  const itinerary = plan(item("Museum", { est_cost: 300.1 }), item("Tower", { est_cost: 20.1 }));
  await open(trip("rome", "Rome", { itinerary })); // 640.40 for 2, over the budget of 500
  click("Spend less");
  expect(onScreen()).toContain("Nothing changes yet.");
  const slider = screen.getByLabelText<HTMLInputElement>("Drag to explore a tighter budget");
  expect([slider.value, slider.max]).toEqual(["641", "641"]);
});

test("the simulator is not offered when no place could be left out", async () => {
  const itinerary = plan(item("Lunch", { category: "food" }), item("Park", { est_cost: 0 }));
  await open(trip("rome", "Rome", { itinerary }));
  expect(screen.queryByText("Spend less")).toBeNull();
});

test("a plan that costs exactly the budget is not called over it", async () => {
  const itinerary = plan(item("Lunch", { category: "food", est_cost: 100.25 }), item("Museum", { est_cost: 149.75 }));
  await open(trip("rome", "Rome", { itinerary }));
  const money = document.querySelector(".money")!.textContent!;
  expect(money).toContain("0 USD left of 500");
  expect(money).not.toContain(".");
});

test.each([
  ["en", 400, "This trip needs at least about 560 EUR."],
  ["az", 400, "Bu səfərə ən azı təxminən 560 EUR lazımdır."],
  ["en", 900, null], // places were taken out since, and the plan fits
])("a plan over budget names the smallest one that works (%s, %d)", async (language, budget, text) => {
  localStorage.setItem("parleyway-lang", language);
  const lodging = { v: 2, stays: [], transfers: [], stays_total: 400, transfers_total: 100, total: 500, min_budget: 560 } as unknown as LodgingV2;
  await open(trip("rome", "Rome", { budget, currency: "EUR", itinerary: { ...plan(item("Forum")), lodging } }));
  const money = document.querySelector(".money")!.textContent!;
  if (text) expect(money).toContain(text);
  else expect(money).not.toContain("560");
});

test("the comparison closes with Esc and gives the focus back", async () => {
  await open(trip("rome", "Rome"));
  click("Spend less");
  fireEvent.change(screen.getByLabelText("Drag to explore a tighter budget"), { target: { value: "30" } });
  const opener = screen.getByText("Compare");
  opener.focus();
  fireEvent.click(opener);
  const dialog = screen.getByRole("dialog", { name: "The two plans side by side" });
  expect(dialog.contains(document.activeElement)).toBe(true);
  const page = document.querySelector(".app-screen")!;
  expect(page.hasAttribute("inert") && !page.contains(dialog)).toBe(true); // nothing behind it can be reached
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(focused()).toBe("Compare"));
  expect(page.hasAttribute("inert")).toBe(false);
});

describe("the finished plan", () => {
  const twoDays = plan(item("Forum", { start_time: "10:00" }), item("Pantheon", { start_time: "14:00", lat: 41.95 }));
  twoDays.days.push({ day: 2, date: "2027-02-02", items: [item("Trastevere", { start_time: "11:30", lat: 41.8 })] });
  const rome = trip("rome", "Rome", { itinerary: twoDays });
  const clock = () => document.querySelector(".say h1")!.textContent;
  const rows = () => [...document.querySelectorAll(".stop .what button")].map((b) => b.textContent);
  const dial = () => screen.getByRole("slider", { name: "Drag to fly the route" });

  test("opens at its first stop, with the time in the biggest letters", async () => {
    await open(rome);
    expect(clock()).toBe("10:00");
    expect(rows()).toEqual(["Forum", "Pantheon"]);
    expect(document.querySelector("[aria-current] .what button")!.textContent).toBe("Forum");
  });

  test("the keyboard moves the clock from stop to stop", async () => {
    await open(rome);
    fireEvent.keyDown(dial(), { key: "ArrowRight" });
    expect(clock()).toBe("14:00");
    expect(dial().getAttribute("aria-valuetext")).toBe("14:00, Pantheon");
    fireEvent.keyDown(dial(), { key: "ArrowRight" }); // there is no next one
    expect(clock()).toBe("14:00");
    fireEvent.keyDown(dial(), { key: "Home" });
    expect(clock()).toBe("10:00");
  });

  test("a click on a stop goes to its time", async () => {
    await open(rome);
    click("Pantheon");
    expect(clock()).toBe("14:00");
  });

  test("a day shows only its stops, and the whole trip what is left of the money", async () => {
    await open(rome);
    click(/^Day 2/);
    expect(clock()).toBe("11:30");
    expect(rows()).toEqual(["Trastevere"]);
    click("All");
    expect(rows()).toEqual(["Forum", "Pantheon", "Trastevere"]);
    expect(document.querySelector(".say")!.textContent).toMatch(/440\s*USD/); // 500 minus 3 places for 2 people
    expect(onScreen()).toContain("3 places in 2 days");
  });

  test("the route can be played and stopped", async () => {
    await open(rome);
    click("Play route");
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    expect(screen.getByRole("button", { name: "Play route" })).toBeTruthy();
  });

  test("the talk can be read again, and the plan opens from there", async () => {
    await open(rome);
    click("See how they agreed");
    expect(screen.getByRole("log").textContent).toContain("start");
    expect(document.activeElement!.contains(screen.getByRole("log"))).toBe(true); // the button is gone, the focus is not
    click("Open the trip");
    expect(clock()).toBe("10:00");
    expect(document.activeElement).toBe(document.querySelector(".plan"));
  });

  test("on the way back it says when one arrives, not when the next step begins", async () => {
    const lodging = { v: 2, rooms: 1, stays: [{ name: "Hotel Roma", lat: 41.91, lon: 12.5, from_day: 1, to_day: 1, nights: 1, check_in: "2027-02-01", check_out: "2027-02-02", nightly_est: 80, total: 80 }], airport: null, transfers: [], center: null, arrival: null, departure: null, assumed: { arrival: false, departure: false }, stays_total: 80, transfers_total: 0, total: 80 } as unknown as LodgingV2;
    const back = plan(item("Forum", { start_time: "10:00", duration_min: 60, lat: 41.9, lon: 12.5 }));
    back.lodging = lodging;
    back.days[0].events = [{ kind: "bag_pickup", at: "end", time: "17:57" }];
    await open(trip("rome", "Rome", { itinerary: back }));
    fireEvent.change(dial(), { target: { value: String(11 * 60 + 8 - 9 * 60) } });
    expect(document.querySelector(".say")!.textContent).toContain("Back to the hotel");
    expect(document.querySelector(".say")!.textContent).toMatch(/11:2\d/);
    expect(document.querySelector(".say")!.textContent).not.toContain("17:57");
  });

  test("the light goes with the clock", async () => {
    await open(rome);
    const night = () => document.documentElement.classList.contains("night");
    expect(night()).toBe(false);
    fireEvent.change(dial(), { target: { value: (dial() as HTMLInputElement).max } });
    expect(night()).toBe(true);
  });

  test("on a phone it is a sheet that carries the clock and opens with a button", async () => {
    media("narrow");
    await open(rome);
    const sheet = document.querySelector(".plan")!;
    expect(sheet.contains(dial())).toBe(true);
    const grip = screen.getByRole("button", { name: "Show more of the plan" });
    fireEvent.click(grip);
    expect(grip.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Pantheon" })); // the sheet makes room for the place
    expect(grip.getAttribute("aria-expanded")).toBe("false");
  });

  test("the sheet stays under the finger while the route plays", async () => {
    media("narrow");
    await open(rome);
    const sheet = document.querySelector<HTMLElement>(".plan")!;
    const top = sheet.querySelector(".sheet-top")!;
    (top as HTMLElement).setPointerCapture = () => {};
    const finger = (type: string, clientY: number) =>
      fireEvent(top, Object.assign(new MouseEvent(type, { bubbles: true, clientY }), { pointerId: 1 }));
    const start = parseFloat(sheet.style.translate.split(" ")[1]);
    finger("pointerdown", 500);
    finger("pointermove", 400);
    const held = sheet.style.translate;
    expect(parseFloat(held.split(" ")[1])).toBe(start - 100);
    fireEvent.keyDown(dial(), { key: "ArrowRight" }); // the clock moves on, the screen is drawn again
    expect(sheet.style.translate).toBe(held);
    finger("pointerup", 100);
    expect(parseFloat(sheet.style.translate.split(" ").at(-1)!)).toBe(0);
  });

  test("a turned tablet shows the panel in its place, not where the sheet was", async () => {
    media("narrow");
    await open(rome);
    expect(document.querySelector<HTMLElement>(".plan")!.style.translate).not.toBe("");
    media();
    fireEvent(window, new Event("resize"));
    fireEvent.keyDown(dial(), { key: "ArrowRight" });
    expect(document.querySelector(".sheet-top")).toBeNull();
    expect(document.querySelector<HTMLElement>(".plan")!.style.translate).toBe("");
  });
});

describe("while the agents argue", () => {
  const places = [item("Museum", { est_cost: 200 }), item("Forum", { est_cost: 150 })];
  const objection = message(3, {
    agent: "budget",
    role: "objection",
    round: 1,
    content: "The plan is over budget. Please replace: Museum.",
    payload: { objections: [{ day: 1, name: "Museum", target: 80 }], total: 700 },
  });
  const talk = async () => {
    const running = trip("rome", "Rome", { status: "planning", itinerary: null });
    await open(running, (c) => (c.endsWith("/stream-ticket") ? reply({ ticket: "k" }) : undefined));
    await waitFor(() => expect(FakeEventSource.opened).toHaveLength(1));
    const [stream] = FakeEventSource.opened;
    const say = (type: string, data: unknown) => act(() => stream.emit(type, data));
    say("agent_message", message(2, { agent: "interest", role: "proposal", payload: { days: [{ day: 1, items: places }] } }));
    return say;
  };
  const hero = () => document.querySelector(".say")!.textContent;

  test("the price and what has to go are in big letters and in the chat", async () => {
    const say = await talk();
    expect(hero()).toContain("Your budget");
    say("agent_message", objection);
    expect(hero()).toContain("200 USD over budget");
    const last = screen.getByRole("log").lastElementChild!;
    expect(last.textContent).toContain("Budget objects");
    expect(last.textContent).not.toContain("Please replace"); // the list says it better
    expect(last.querySelector(".cuts")!.textContent).toBe("Museum200 USDmax 80");
    expect(document.querySelector(".flat-pin.is-refused")!.textContent).toContain("200 USD max 80");
  });

  test.each([
    [900, "400 USD over budget"],
    [450, "50 USD under budget"],
    [500, "Exactly your budget"],
  ])("a plan of %d ends with: %s", async (total_cost, verdict) => {
    const say = await talk();
    say("agent_message", objection);
    say("status", { status: "done" });
    say("itinerary", { ...trip("rome", "Rome").itinerary, total_cost });
    expect(hero()).toContain(verdict);
    expect(screen.getByText("Open the trip")).toBeTruthy();
  });
});

test("a plan without any stop still opens", async () => {
  const empty = { days: [1, 2].map((day) => ({ day, date: `2027-02-0${day}`, items: [] })), total_cost: 300 };
  await open(trip("rome", "Rome", { itinerary: empty }));
  expect(screen.getAllByText("No stops on this day.").length).toBeGreaterThanOrEqual(2);
  expect(screen.queryByRole("slider")).toBeNull();
});
