import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import App from "../App";
import { fakeApi, reply, signedIn, trip } from "./helpers";

// After a new release the old file with the trip screen is gone from the server
vi.mock("../components/trip/TripScreen", () => {
  throw new Error("Failed to fetch dynamically imported module");
});

test("a part of the page that cannot be loaded leaves the rest usable", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  signedIn();
  fakeApi((c) => reply(c === "GET /api/trips" ? [] : trip("rome", "Rome")));
  window.history.replaceState({}, "", "/?trip=rome");
  render(<App />);
  expect(await screen.findByText("Reload the page")).toBeTruthy();
  fireEvent.click(screen.getByText("New trip"));
  expect(await screen.findByText("Where are you going?")).toBeTruthy();
});
