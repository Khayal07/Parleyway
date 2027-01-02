import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { getEmail } from "../api";
import App from "../App";
import { fakeApi, fakeStreams, FakeEventSource, inDays, item, later, media, plan, reply, signedIn, trip } from "./helpers";

const EXPIRED = "Your session has expired. Please log in again.";
const expired = () => reply({ detail: "token_invalid" }, 401);
const rome = trip("rome", "Rome");
const paris = trip("paris", "Paris");

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const tripOpen = () => waitFor(() => expect(document.querySelector(".trip-screen")).toBeTruthy());
// The finished plan is in the page twice: on screen and in the hidden print view
const onScreen = () => document.querySelector(".app-screen")!.textContent!;

/** From the start screen through "My trips" to the trip of this city. */
async function openTrip(city: string) {
  click("My trips");
  fireEvent.click(await screen.findByText(city, { selector: "strong" }));
  await tripOpen();
}

function fillForm() {
  const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  set("Where are you going?", "Rome");
  set("Start", inDays(30));
  set("End", inDays(31));
  set("Budget", "500");
}

beforeEach(() => {
  fakeStreams();
});

describe("expired session", () => {
  beforeEach(() => signedIn());

  test("is noticed on the start screen, before the form is filled in", async () => {
    fakeApi(expired);
    render(<App />);
    expect(await screen.findByText(EXPIRED)).toBeTruthy();
    expect(screen.queryByText("Where are you going?")).toBeNull();
    expect(screen.queryByText("a@b.c")).toBeNull();
  });

  test("signs out from My trips", async () => {
    let n = 0;
    fakeApi(() => (++n === 1 ? reply([]) : expired()));
    render(<App />);
    click("My trips");
    expect(await screen.findByText(EXPIRED)).toBeTruthy();
    expect(screen.queryByText("a@b.c")).toBeNull();
  });

  const actions: [string, string, () => void | Promise<void>][] = [
    ["sharing", "POST /api/trips/rome/share", () => click("Share")],
    ["turning the link off", "DELETE /api/trips/rome/share", () => click("Stop sharing")],
    [
      "removing a stop",
      "PATCH /api/trips/rome/itinerary",
      () => void fireEvent.click(screen.getByLabelText("Remove: Rome one")),
    ],
    [
      "applying a cheaper plan",
      "PATCH /api/trips/rome/itinerary",
      () => {
        click("Spend less");
        fireEvent.change(screen.getByLabelText("Drag to explore a tighter budget"), { target: { value: "30" } });
        click("Apply");
      },
    ],
  ];
  test.each(actions)("signs out when %s, and hides the trip from the next user", async (_name, call, act_) => {
    const calls = fakeApi((c) => {
      if (c === call) return expired();
      if (c === "GET /api/trips") return reply([rome]);
      // The address still names the trip, but the backend shows it only to its owner
      if (c === "GET /api/trips/rome" && getEmail() === "a@b.c") return reply({ ...rome, shared: true });
      if (c === "POST /api/auth/login") return reply({ token: "t2", email: "next@user.az" });
    });
    render(<App />);
    await openTrip("Rome");
    await act_();
    expect(await screen.findByText(EXPIRED)).toBeTruthy();
    expect(calls).toContain(call);

    click("Log in");
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "next@user.az" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "12345678" } });
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
    await screen.findByText("next@user.az");
    expect(document.querySelector(".trip-screen")).toBeNull();
    expect(screen.queryByText(EXPIRED)).toBeNull();
    expect(await screen.findByText("This trip was not found.")).toBeTruthy();
  });
});

test("My trips stops loading when the list cannot be read", async () => {
  signedIn();
  fakeApi(() => reply(undefined, 502));
  render(<App />);
  click("My trips");
  expect(await screen.findByText("Something went wrong. Please try again.")).toBeTruthy();
  expect(screen.queryByText("Loading…")).toBeNull();
  expect(screen.getByText("The list did not load")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
});

describe("starting a trip", () => {
  test("a second click while it is being saved does not create a second trip", async () => {
    signedIn();
    const saved = later<ReturnType<typeof reply>>();
    const calls = fakeApi((c) => {
      if (c === "POST /api/trips") return saved.promise;
      if (c.endsWith("/stream-ticket")) return reply({ ticket: "k" });
      if (c === "GET /api/trips") return reply([]);
    });
    render(<App />);
    fillForm();
    const button = screen.getByText<HTMLButtonElement>("Let them argue");
    fireEvent.click(button);
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe("Starting the agents…");
    fireEvent.click(button);
    saved.resolve(reply({ ...rome, status: "pending" }, 201));

    await waitFor(() => expect(FakeEventSource.opened).toHaveLength(1));
    expect(calls.filter((c) => c === "POST /api/trips")).toHaveLength(1);
  });

  test("the form can be sent again after an error", async () => {
    signedIn();
    fakeApi((c) => (c === "POST /api/trips" ? reply({ detail: "trip_quota_user" }, 429) : reply([])));
    render(<App />);
    fillForm();
    click("Let them argue");
    expect(await screen.findByText(/You've reached today's trip limit/)).toBeTruthy();
    expect(screen.getByText<HTMLButtonElement>("Let them argue").disabled).toBe(false);
  });
});

describe("a finished plan for a city that was not found on the map", () => {
  const withoutCity = (extra = {}) => ({
    ...rome,
    messages: [{ ...rome.messages[0], payload: null }],
    ...extra,
  });
  const open = async (detail: typeof rome) => {
    signedIn();
    fakeApi((c) => reply(c === "GET /api/trips" ? [detail] : detail));
    render(<App />);
    await openTrip("Rome");
  };

  test("opens on the map around its stops", async () => {
    await open(withoutCity());
    expect(document.querySelector(".leaflet-container")).toBeTruthy();
    expect(onScreen()).toContain("Rome one");
  });

  test("opens as a list when no stop has coordinates either", async () => {
    await open(withoutCity({ itinerary: plan(item("Rome one", { lat: null, lon: null })) }));
    expect(onScreen()).toContain("Rome one");
  });
});

test("a lost stream can be opened again from the message", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  signedIn();
  const running = { ...rome, status: "planning", itinerary: null };
  fakeApi((c) => {
    if (c === "GET /api/trips") return reply([running]);
    if (c === "GET /api/trips/rome") return reply(running);
    if (c.endsWith("/stream-ticket")) return reply({ ticket: "k" });
  });
  render(<App />);
  FakeEventSource.refuse = true;
  await openTrip("Rome");
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(screen.getByText(/Connection lost/)).toBeTruthy();

  FakeEventSource.refuse = false;
  const before = FakeEventSource.opened.length;
  fireEvent.click(screen.getAllByText("Try again")[0]);
  await waitFor(() => expect(FakeEventSource.opened).toHaveLength(before + 1));
  expect(screen.queryByText(/Connection lost/)).toBeNull();
  act(() => {
    FakeEventSource.opened[before].emit("status", { status: "done" });
    FakeEventSource.opened[before].emit("itinerary", rome.itinerary);
  });
  expect(screen.getByText("Open the trip")).toBeTruthy();
});

test("on a phone everything of the top bar is in the menu", async () => {
  media("narrow");
  signedIn();
  fakeApi(() => reply([]));
  render(<App />);
  expect(screen.queryByText("Log out")).toBeNull();
  click("Menu");
  const menu = screen.getByRole("navigation", { name: "Menu" });
  for (const text of ["New trip", "My trips", "EN", "AZ", "a@b.c", "Log out"]) expect(menu.textContent).toContain(text);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("navigation", { name: "Menu" })).toBeNull();
});

test("a network error is shown in the chosen language", async () => {
  localStorage.setItem("parleyway-lang", "az");
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("Failed to fetch");
  });
  render(<App />);
  click("Daxil ol");
  const dialog = screen.getByRole("dialog");
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@b.c" } });
  fireEvent.change(screen.getByLabelText("Parol"), { target: { value: "12345678" } });
  fireEvent.submit(dialog.querySelector("form")!);
  await waitFor(() => expect(dialog.textContent).toContain("Bağlantı kəsildi"));
  expect(dialog.textContent).not.toContain("Failed to fetch");
});

describe("shared link", () => {
  beforeEach(() => window.history.replaceState({}, "", "/?share=abc"));

  test("is read once, not again on every language change", async () => {
    const calls = fakeApi(() => reply(rome));
    render(<App />);
    await tripOpen();
    fireEvent.click(screen.getByText("AZ"));
    fireEvent.click(screen.getByText("EN"));
    await tripOpen();
    expect(calls.filter((c) => c === "GET /api/trips/shared/abc")).toHaveLength(1);
  });

  test("says what went wrong, in the current language", async () => {
    fakeApi(() => reply({ detail: "rate_limited" }, 429));
    render(<App />);
    expect(await screen.findByText(/Too many requests/)).toBeTruthy();
    fireEvent.click(screen.getByText("AZ"));
    expect(screen.getByText(/Həddindən çox sorğu/)).toBeTruthy();
  });

  test("is called dead only when it is, otherwise it can be loaded again", async () => {
    let answer = () => reply({ detail: "rate_limited" }, 429);
    fakeApi(() => answer());
    render(<App />);
    expect(await screen.findByText("This trip did not load")).toBeTruthy();
    answer = () => reply(rome);
    click("Try again");
    await tripOpen();
    expect(screen.queryByText(/Too many requests/)).toBeNull();
  });

  test("that was turned off says so", async () => {
    fakeApi(() => reply({ detail: "share_link_invalid" }, 404));
    render(<App />);
    expect(await screen.findByText("This trip cannot be shown")).toBeTruthy();
    expect(screen.queryByText("Try again")).toBeNull();
  });
});

describe("answers that arrive late", () => {
  beforeEach(() => signedIn());

  test("the trip clicked last is the one that opens", async () => {
    const slow = later<ReturnType<typeof reply>>();
    fakeApi((c) => {
      if (c === "GET /api/trips") return reply([rome, paris]);
      if (c === "GET /api/trips/rome") return slow.promise;
      if (c === "GET /api/trips/paris") return reply(paris);
    });
    render(<App />);
    click("My trips");
    fireEvent.click(await screen.findByText("Rome", { selector: "strong" }));
    fireEvent.click(screen.getByText("Paris", { selector: "strong" }));
    await tripOpen();
    await act(async () => slow.resolve(reply(rome)));
    expect(onScreen()).toContain("Paris");
    expect(onScreen()).not.toContain("Rome");
  });

  test("a trip that loads after the user went back to the form stays closed", async () => {
    const slow = later<ReturnType<typeof reply>>();
    fakeApi((c) => (c === "GET /api/trips" ? reply([rome]) : slow.promise));
    render(<App />);
    click("My trips");
    fireEvent.click(await screen.findByText("Rome", { selector: "strong" }));
    fireEvent.click(screen.getAllByRole("button", { name: "New trip" })[0]);
    await act(async () => slow.resolve(reply(rome)));
    expect(onScreen()).toContain("Where are you going?");
    // The hidden print view appears as soon as a trip is set, before the screen has changed
    expect(document.body.textContent).not.toContain("Rome one");
  });

  test("an edit of one trip does not change the trip opened after it", async () => {
    const slow = later<ReturnType<typeof reply>>();
    fakeApi((c) => {
      if (c === "GET /api/trips") return reply([rome, paris]);
      if (c === "GET /api/trips/rome") return reply(rome);
      if (c === "GET /api/trips/paris") return reply(paris);
      if (c.startsWith("PATCH")) return slow.promise;
    });
    render(<App />);
    await openTrip("Rome");
    fireEvent.click(screen.getByLabelText("Remove: Rome one"));
    await openTrip("Paris");
    await act(async () => slow.resolve(reply(plan(item("Rome two")))));
    expect(onScreen()).toContain("Paris one");
    expect(onScreen()).not.toContain("Rome two");
  });

  describe("when an edit fails after another trip was opened", () => {
    const failLate = async (answer: ReturnType<typeof reply>) => {
      const slow = later<ReturnType<typeof reply>>();
      fakeApi((c) => {
        if (c === "GET /api/trips") return reply([rome, paris]);
        if (c === "GET /api/trips/rome") return reply(rome);
        if (c === "GET /api/trips/paris") return reply(paris);
        if (c.startsWith("PATCH")) return slow.promise;
      });
      render(<App />);
      await openTrip("Rome");
      fireEvent.click(screen.getByLabelText("Remove: Rome one"));
      await openTrip("Paris");
      await act(async () => slow.resolve(answer));
    };

    test("the error is not shown on that one", async () => {
      await failLate(reply(undefined, 502));
      expect(onScreen()).toContain("Paris one");
      expect(screen.queryByRole("alert")).toBeNull();
    });

    test("an expired session still counts", async () => {
      await failLate(expired());
      expect(await screen.findByText(EXPIRED)).toBeTruthy();
    });
  });

  test.each([
    ["an error is not shown on the next screen", () => reply(undefined, 502), false],
    ["an expired session still counts", expired, true],
  ])("of a closed trip list: %s", async (_name, answer, shown) => {
    const slow = later<ReturnType<typeof reply>>();
    let n = 0;
    fakeApi(() => (++n === 2 ? slow.promise : reply([]))); // the second one is "My trips"
    render(<App />);
    click("My trips");
    click("New trip");
    await screen.findByText("Where are you going?");
    await act(async () => slow.resolve(answer()));
    expect(!!screen.queryByRole("alert")).toBe(shown);
  });
});
