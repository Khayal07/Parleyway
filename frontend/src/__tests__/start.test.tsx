import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import App from "../App";
import TripForm from "../components/home/TripForm";
import { sampleMessages } from "../sample/sample";
import { fakeApi, inDays, reply, signedIn, trip } from "./helpers";

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const CITY = "Where are you going?";
const field = (label: string | RegExp) => screen.getByLabelText<HTMLInputElement>(label);
const type = (label: string | RegExp, value: string) => fireEvent.change(field(label), { target: { value } });

describe("the trip form", () => {
  const onSubmit = vi.fn();
  const fill = (values: Record<string, string> = {}) => {
    const all = { [CITY]: "Rome", Start: inDays(30), End: inDays(31), Budget: "500", ...values };
    for (const [label, value] of Object.entries(all)) type(label, value);
    click("Let them argue");
  };
  beforeEach(() => {
    onSubmit.mockClear();
    render(<TripForm onSubmit={onSubmit} busy={false} />);
  });

  test("sends a good trip", () => {
    fill();
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ city: "Rome", budget: 500, travelers: 2 }));
  });

  test.each([
    ["a start date that has passed", { Start: inDays(-3), End: inDays(-1) }],
    ["an end before the start", { End: inDays(29) }],
    ["a budget the server refuses", { Budget: "10000001" }],
    ["no number of travelers", { Travelers: "" }],
  ])("does not send %s", (_name, values) => {
    fill(values);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  test("the first day is today where the user is, not in UTC", () => {
    vi.useFakeTimers({ now: new Date(2027, 2, 5, 0, 30) });
    fireEvent.change(field(CITY), { target: { value: "x" } });
    expect(field("Start").min).toBe("2027-03-05");
    vi.setSystemTime(new Date(2027, 2, 5, 23, 30));
    fireEvent.change(field(CITY), { target: { value: "xy" } });
    expect(field("Start").min).toBe("2027-03-05");
  });

  test("the special wishes stay open when a field in them is emptied", () => {
    const more = document.querySelector("details")!;
    more.open = true;
    const field = more.querySelector("textarea")!;
    fireEvent.change(field, { target: { value: "T" } });
    fireEvent.change(field, { target: { value: "" } });
    expect(more.open).toBe(true);
  });

  test("the number of travelers can be cleared to type another one", () => {
    type("Travelers", "");
    expect(field("Travelers").value).toBe("");
  });

  test("takes only as long a city as the server does", () => {
    expect(field(CITY).maxLength).toBe(100);
  });

  test("says when the name of a place is too long instead of cutting it", () => {
    type("Places you must see", "x".repeat(81));
    fill();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("A place name can have up to 80 characters.");
  });
});

test("a form error follows the language switch", () => {
  signedIn();
  fakeApi(() => reply([]));
  render(<App />);
  type(CITY, "Rome");
  type("Start", inDays(30));
  type("End", inDays(40));
  type("Budget", "500");
  click("Let them argue");
  expect(screen.getByRole("alert").textContent).toBe("Trips up to 7 days are supported.");
  fireEvent.click(screen.getByText("AZ"));
  expect(screen.getByRole("alert").textContent).toBe("Maksimum 7 günlük səyahət dəstəklənir.");
});

test("My trips writes Azerbaijani months in a browser that does not know them", async () => {
  vi.spyOn(Date.prototype, "toLocaleDateString").mockReturnValue("M01 09"); // what Chrome does
  signedIn();
  localStorage.setItem("parleyway-lang", "az");
  fakeApi(() => reply([trip("rome", "Rome", { start_date: "2027-01-09", end_date: "2027-08-11" })]));
  render(<App />);
  click("Səyahətlərim");
  expect(await screen.findAllByText(/9 yan – 11 avq/)).toBeTruthy();
});

test("a trip that waits for its agents is not shown as being planned", async () => {
  signedIn();
  fakeApi(() => reply([trip("rome", "Rome", { status: "pending" })]));
  render(<App />);
  click("My trips");
  expect(await screen.findByText("Not started")).toBeTruthy();
});

describe("My trips", () => {
  const open = async (...trips: ReturnType<typeof trip>[]) => {
    signedIn();
    fakeApi(() => reply(trips));
    render(<App />);
    click("My trips");
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
  };
  const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
  const on = (city: string, from: number, to: number, extra = {}) =>
    trip(city, city, { start_date: inDays(from), end_date: inDays(to), ...extra });

  test("puts the next trip first, not the last one made", async () => {
    await open(on("Later", 40, 42), on("Next", 5, 7), on("Past", -9, -7), on("Broken", 1, 2, { status: "failed" }));
    expect(heading()).toBe("Next");
    expect(screen.getByText(/^In [456] days$/)).toBeTruthy();
    expect(screen.getAllByRole("listitem").map((li) => li.querySelector("strong")!.textContent)).toEqual(["Later", "Next", "Past", "Broken"]);
  });

  test("says when the trip is under way", async () => {
    await open(on("Now", -1, 2));
    expect(screen.getByText("You are there now")).toBeTruthy();
  });

  test("leads to the form when there is none yet", async () => {
    await open();
    expect(screen.getByText("No trips yet")).toBeTruthy();
    click("Plan a trip");
    expect(screen.getByLabelText(CITY)).toBeTruthy();
  });
});

test("the last trips are one click away from the form", async () => {
  signedIn();
  fakeApi((c) => (c === "GET /api/trips" ? reply([trip("rome", "Rome")]) : reply(trip("rome", "Rome"))));
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Rome" }));
  await waitFor(() => expect(window.location.search).toBe("?trip=rome"));
});

describe("the sign-in dialog", () => {
  const page = () => document.querySelector(".app-screen")!;
  beforeEach(() => {
    fakeApi(() => reply({ detail: "invalid_credentials" }, 401));
    render(<App />);
    screen.getByText("Log in").focus();
    click("Log in");
  });

  test("keeps the focus inside while it is open and returns it afterwards", async () => {
    expect(page().hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(field("Email"));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(page().hasAttribute("inert")).toBe(false);
    await waitFor(() => expect(document.activeElement!.textContent).toBe("Log in"));
  });

  test("reads errors out, and forgets them when the other form is chosen", async () => {
    type("Email", "a@b.c");
    type("Password", "12345678");
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
    expect((await screen.findByRole("alert")).textContent).toBe("Wrong email or password.");
    click("No account? Sign up");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the sample on the landing page", () => {
  beforeEach(() => {
    fakeApi(() => undefined);
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  const sum = () => document.querySelector(".card .sum")!.textContent;

  test("turns from the first idea into the agreed plan once, unless the visitor chooses", () => {
    render(<App />);
    expect(sum()).toContain("587 EUR");
    expect(sum()).toContain("87 EUR over budget");
    act(() => void vi.advanceTimersByTime(6000));
    expect(sum()).toContain("471 EUR");
    expect(sum()).toContain("29 EUR left of 500");
    click("First idea");
    act(() => void vi.advanceTimersByTime(60_000));
    expect(sum()).toContain("587 EUR");
  });

  test("plays the whole run, can be stopped, and back leads to the landing page", async () => {
    render(<App />);
    click("Watch them argue");
    expect(window.location.search).toBe("?sample");
    const shown = () => screen.getByRole("log").children.length;
    await waitFor(() => expect(shown()).toBe(1));
    await act(async () => {}); // the screen can be seen a moment before its clock runs
    act(() => void vi.advanceTimersByTime(700));
    expect(shown()).toBeGreaterThan(1);
    click("Pause");
    const before = shown();
    act(() => void vi.advanceTimersByTime(60_000));
    expect(shown()).toBe(before);
    click("Skip to the result");
    click("Open the trip");
    expect(screen.getByRole("button", { name: "Ayasofya" })).toBeTruthy();
    expect(screen.queryByText("Spend less")).toBeNull(); // nobody's trip to change
    act(() => window.history.back());
    await waitFor(() => expect(screen.getByText("Plan a trip")).toBeTruthy());
  });

  test("can be printed", async () => {
    window.history.replaceState({}, "", "/?sample");
    render(<App />);
    expect(document.querySelector(".print-only")!.textContent).toContain("Ayasofya");
    await waitFor(() => expect(screen.getByRole("log")).toBeTruthy());
  });

  test("signing in leads from it to the form", async () => {
    window.history.replaceState({}, "", "/?sample");
    fakeApi((c) => (c === "POST /api/auth/login" ? reply({ token: "t", email: "a@b.c" }) : reply([])));
    render(<App />);
    click("Log in");
    type("Email", "a@b.c");
    type("Password", "12345678");
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
    expect(await screen.findByLabelText(CITY)).toBeTruthy();
    expect(window.location.search).toBe("");
  });

  test("speaks Azerbaijani too", () => {
    for (const [n, m] of sampleMessages("az").entries()) {
      const en = sampleMessages("en")[n];
      expect(m.content).not.toBe(en.content);
      // the same numbers in both
      if (m.role === "objection") for (const sum of ["500.00", "87.00"]) expect(m.content).toContain(sum);
      expect(m.payload).toEqual(en.payload);
    }
  });
});
