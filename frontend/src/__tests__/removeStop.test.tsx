import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import ItineraryPanel from "../components/ItineraryPanel";
import { fakeApi, item, plan, reply } from "./helpers";

const onFocusItem = vi.fn();
const onChange = vi.fn();
let calls: string[];

beforeEach(() => {
  onFocusItem.mockClear();
  onChange.mockClear();
  calls = fakeApi(() => reply(plan(item("Trevi"))));
  render(
    <ItineraryPanel
      itinerary={plan(item("Colosseo"), item("Trevi"))}
      currency="USD"
      selectedDay={0}
      onSelectDay={() => {}}
      tripId="t1"
      editable
      onChange={onChange}
      onError={() => {}}
      onFocusItem={onFocusItem}
    />,
  );
});

test("removing a stop does not also show it on the map", async () => {
  fireEvent.click(screen.getByLabelText("Remove: Colosseo"));
  await waitFor(() => expect(onChange).toHaveBeenCalled());
  expect(calls).toContain("PATCH /api/trips/t1/itinerary");
  expect(onFocusItem).not.toHaveBeenCalled();
});

test.each(["Enter", "Space"])("%s on the remove button is not taken as the start of a drag", (code) => {
  // fireEvent returns false when the key's default action, the button click, was prevented
  expect(fireEvent.keyDown(screen.getByLabelText("Remove: Colosseo"), { code })).toBe(true);
  expect(document.body.textContent).not.toContain("picked up");
});

test("the remove button can be seen with a keyboard and on a touch screen", () => {
  const { classList } = screen.getByLabelText("Remove: Colosseo");
  expect(classList).toContain("focus-visible:opacity-100");
  expect(classList).toContain("[@media(hover:none)]:opacity-100");
});

test("of two stops with the same name only one is removed", async () => {
  cleanup();
  const bodies: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    if (init?.body) bodies.push(String(init.body));
    return reply(plan(item("Trevi")));
  });
  vi.spyOn(console, "error").mockImplementation(() => {}); // two rows with the same key
  render(
    <ItineraryPanel
      itinerary={plan(item("Colosseo"), item("Trevi"), item("Colosseo"))}
      currency="USD"
      selectedDay={0}
      onSelectDay={() => {}}
      tripId="t1"
      editable
      onChange={onChange}
      onError={() => {}}
    />,
  );
  fireEvent.click(screen.getAllByLabelText("Remove: Colosseo")[0]);
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(JSON.parse(bodies[0]).days[0].items).toEqual(["Trevi", "Colosseo"]);
});
