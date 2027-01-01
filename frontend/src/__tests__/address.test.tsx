import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test } from "vitest";
import App from "../App";
import { withoutTrip } from "../lib/withoutTrip";
import { fakeApi, fakeStreams, FakeEventSource, inDays, later, reply, signedIn, trip } from "./helpers";

// The open trip is in the address: /?trip=<id>
const rome = trip("rome", "Rome");
const paris = trip("paris", "Paris");
const api = (call: string) => {
  if (call === "GET /api/trips") return reply([rome, paris]);
  if (call === "GET /api/trips/rome") return reply(rome);
  if (call === "GET /api/trips/paris") return reply(paris);
  if (call === "POST /api/auth/login") return reply({ token: "t", email: "a@b.c" });
  if (call.endsWith("/stream-ticket")) return reply({ ticket: "k" });
};

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const at = (address: string) => window.history.replaceState({}, "", address);
const here = () => window.location.pathname + window.location.search;
const cityOnScreen = (city: string) => screen.findByText(city, { selector: "h2" });

function signIn() {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@b.c" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "12345678" } });
  fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
}

beforeEach(() => {
  fakeStreams();
});

describe("signed in", () => {
  beforeEach(() => signedIn());

  test("back closes the trip and shows the list again, forward opens the trip", async () => {
    fakeApi(api);
    render(<App />);
    click("My trips");
    fireEvent.click(await screen.findByText("Rome", { selector: "strong" }));
    await cityOnScreen("Rome");
    expect(here()).toBe("/?trip=rome");
    expect(document.title).toBe("Rome — Parleyway");

    act(() => window.history.back());
    await waitFor(() => expect(document.querySelector(".trip-screen")).toBeNull());
    expect(await screen.findByText("Paris", { selector: "strong" })).toBeTruthy();
    expect(here()).toBe("/");

    act(() => window.history.forward());
    await cityOnScreen("Rome");
  });

  test("a reload stays on the trip", async () => {
    at("/?trip=paris");
    fakeApi(api);
    render(<App />);
    expect(screen.getByText("Loading trip…")).toBeTruthy();
    await cityOnScreen("Paris");
  });

  test("somebody else's trip is not found", async () => {
    at("/?trip=secret");
    fakeApi(api);
    render(<App />);
    expect(await screen.findByText("This trip was not found.")).toBeTruthy();
    expect(screen.getByText("Where are you going?")).toBeTruthy();
  });

  test("a running trip continues after a reload", async () => {
    at("/?trip=rome");
    fakeApi((c) => (c === "GET /api/trips/rome" ? reply({ ...rome, status: "planning", itinerary: null }) : api(c)));
    render(<App />);
    await waitFor(() => expect(FakeEventSource.opened).toHaveLength(1));
  });

  test.each(["New trip", "My trips", "Log out"])("%s takes the trip out of the address", async (button) => {
    at("/?trip=rome");
    fakeApi(api);
    render(<App />);
    await cityOnScreen("Rome");
    click(button);
    expect(here()).toBe("/");
    await waitFor(() => expect(document.querySelector(".trip-screen")).toBeNull());
  });

  test("after an expired session, signing in again leads back to the trip", async () => {
    at("/?trip=rome");
    let first = true;
    fakeApi((c) => {
      if (c !== "GET /api/trips/rome" || !first) return api(c);
      first = false;
      return reply({ detail: "token_invalid" }, 401);
    });
    render(<App />);
    await screen.findByText(/Your session has expired/);
    click("Log in");
    signIn();
    await cityOnScreen("Rome");
  });
});

test("a signed-out visitor is asked to sign in and then sees the trip", async () => {
  at("/?trip=rome");
  const calls = fakeApi(api);
  render(<App />);
  expect(calls).toEqual([]);
  signIn();
  await cityOnScreen("Rome");
  expect(here()).toBe("/?trip=rome");
});

test("a share link stays a share link", async () => {
  signedIn();
  at("/?share=abc&trip=rome");
  const calls = fakeApi((c) => (c === "GET /api/trips/shared/abc" ? reply(paris) : api(c)));
  render(<App />);
  await cityOnScreen("Paris");
  expect(calls.filter((c) => c.includes("/trips"))).toEqual(["GET /api/trips/shared/abc"]);
  expect(here()).toBe("/?share=abc&trip=rome");
});

describe("a trip that is saved while the user goes elsewhere", () => {
  const launch = () => {
    signedIn();
    const saved = later<ReturnType<typeof reply>>();
    fakeApi((c) => (c === "POST /api/trips" ? saved.promise : api(c)));
    render(<App />);
    const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    set("Where are you going?", "Rome");
    set("Start", inDays(30));
    set("End", inDays(31));
    set("Budget", "500");
    click("Let them argue");
    return () => act(async () => saved.resolve(reply({ ...rome, status: "pending" }, 201)));
  };

  test("opens, because the agents start only then", async () => {
    const answer = launch();
    click("My trips");
    await answer();
    await cityOnScreen("Rome");
    expect(here()).toBe("/?trip=rome");
    await waitFor(() => expect(FakeEventSource.opened).toHaveLength(1));
  });

  test("does not open after a log out", async () => {
    const answer = launch();
    click("Log out");
    await answer();
    expect(here()).toBe("/");
    expect(FakeEventSource.opened).toHaveLength(0);
    expect(document.querySelector(".trip-screen")).toBeNull();
  });
});

test("the statistics never see a share token or a trip id", () => {
  expect(withoutTrip("https://x.az/?share=secret&utm=1")).toBe("https://x.az/?utm=1");
  expect(withoutTrip("https://x.az/?trip=rome")).toBe("https://x.az/");
});
