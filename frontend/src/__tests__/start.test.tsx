import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import App from "../App";
import TripForm from "../components/TripForm";
import { fakeApi, inDays, reply, signedIn, trip } from "./helpers";

const click = (name: string | RegExp) => fireEvent.click(screen.getByText(name));
const field = (label: string | RegExp) => screen.getByLabelText<HTMLInputElement>(label);
const type = (label: string | RegExp, value: string) => fireEvent.change(field(label), { target: { value } });

describe("the trip form", () => {
  const onSubmit = vi.fn();
  const fill = (values: Record<string, string> = {}) => {
    const all = { City: "Rome", Start: inDays(30), End: inDays(31), Budget: "500", ...values };
    for (const [label, value] of Object.entries(all)) type(label, value);
    click("Launch the agents →");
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
    fireEvent.change(field("City"), { target: { value: "x" } });
    expect(field("Start").min).toBe("2027-03-05");
    vi.setSystemTime(new Date(2027, 2, 5, 23, 30));
    fireEvent.change(field("City"), { target: { value: "xy" } });
    expect(field("Start").min).toBe("2027-03-05");
  });

  test("the number of travelers can be cleared to type another one", () => {
    type("Travelers", "");
    expect(field("Travelers").value).toBe("");
  });

  test("takes only as long a city as the server does", () => {
    expect(field("City").maxLength).toBe(100);
  });

  test("says when the name of a place is too long instead of cutting it", () => {
    type(/Must-see/, "x".repeat(81));
    fill();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("A place name can have up to 80 characters.");
  });
});

test("a form error follows the language switch", () => {
  signedIn();
  fakeApi(() => reply([]));
  render(<App />);
  type("City", "Rome");
  type("Start", inDays(30));
  type("End", inDays(40));
  type("Budget", "500");
  click("Launch the agents →");
  expect(screen.getByRole("alert").textContent).toBe("Trips up to 7 days are supported.");
  click("AZ");
  expect(screen.getByRole("alert").textContent).toBe("Maksimum 7 günlük səyahət dəstəklənir.");
});

test("My trips writes Azerbaijani months in a browser that does not know them", async () => {
  vi.spyOn(Date.prototype, "toLocaleDateString").mockReturnValue("M01 09"); // what Chrome does
  signedIn();
  localStorage.setItem("parleyway-lang", "az");
  fakeApi(() => reply([trip("rome", "Rome", { start_date: "2027-01-09", end_date: "2027-08-11" })]));
  render(<App />);
  click("Səyahətlərim");
  expect(await screen.findByText(/09 yan → 11 avq/)).toBeTruthy();
});

test("a trip that waits for its agents is not shown as being planned", async () => {
  signedIn();
  fakeApi(() => reply([trip("rome", "Rome", { status: "pending" })]));
  render(<App />);
  click("My trips");
  expect(await screen.findByText("NOT STARTED")).toBeTruthy();
});

test("the crew has the initials of its names in both languages", async () => {
  signedIn();
  localStorage.setItem("parleyway-lang", "az");
  fakeApi(() => reply([]));
  render(<App />);
  const crew = screen.getByText("KOMANDA HAZIRDIR").parentElement!;
  expect([...crew.querySelectorAll(".rounded-full")].map((c) => c.textContent)).toEqual(["Ma", "Bü", "Lo", "Pl"]);
});

test("on a phone the header is two rows with buttons big enough for a finger", async () => {
  signedIn();
  window.history.replaceState({}, "", "/?trip=rome");
  fakeApi(() => reply(trip("rome", "Rome")));
  render(<App />);
  const actions = (await screen.findByText("New trip")).parentElement!;
  const buttons = [...actions.querySelectorAll("button")];
  expect(buttons.map((b) => b.textContent)).toEqual(["My trips", "New trip", "Log out"]);
  expect(actions.className).toContain("max-sm:w-full"); // a row of its own; the language switch is above
  for (const b of [...buttons, screen.getByText("AZ")]) expect(b.className).toContain("max-sm:min-h-10");
});

describe("the sign-in dialog", () => {
  const page = () => document.querySelector(".app-screen")!;
  beforeEach(() => {
    fakeApi(() => reply({ detail: "invalid_credentials" }, 401));
    render(<App />);
    screen.getByText("Sign in").focus();
    click("Sign in");
  });

  test("keeps the focus inside while it is open and returns it afterwards", async () => {
    expect(page().hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(field("Email"));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(page().hasAttribute("inert")).toBe(false);
    await waitFor(() => expect(document.activeElement!.textContent).toBe("Sign in"));
  });

  test("reads errors out, and forgets them when the other form is chosen", async () => {
    type("Email", "a@b.c");
    type("Password", "12345678");
    click("Log in");
    expect((await screen.findByRole("alert")).textContent).toBe("Wrong email or password.");
    click("No account? Sign up");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the sample on the landing page", () => {
  let enter: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        on = true;
        constructor(seen: (entries: { isIntersecting: boolean }[]) => void) {
          enter = () => this.on && seen([{ isIntersecting: true }]);
        }
        observe() {}
        disconnect() {
          this.on = false;
        }
      },
    );
    Element.prototype.scrollIntoView = () => {};
    fakeApi(() => undefined);
    render(<App />);
  });
  const count = () => screen.getByText(/\/ 6 messages/).textContent;

  test("does not start over when it scrolls into view after the button", () => {
    click(/Watch a sample negotiation/);
    act(() => void vi.advanceTimersByTime(2000));
    expect(count()).toBe("2 / 6 messages");
    act(() => enter());
    expect(count()).toBe("2 / 6 messages");
  });

  test("a screen reader hears only the messages that are there", () => {
    act(() => enter());
    act(() => void vi.advanceTimersByTime(2000));
    const rows = [...document.querySelectorAll("#negotiation li")];
    expect(rows.map((r) => r.getAttribute("aria-hidden"))).toEqual(["false", "false", "true", "true", "true", "true"]);
  });
});
