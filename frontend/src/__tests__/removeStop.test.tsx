import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import Timetable from "../components/trip/Timetable";
import { translations } from "../i18n";
import { buildDays } from "../lib/daybook";
import type { Itinerary } from "../types";
import { fakeApi, item, plan, reply } from "./helpers";

const onSelect = vi.fn();
const onChange = vi.fn();

function show(itinerary: Itinerary) {
  const pages = buildDays(itinerary, "Rome", translations.en);
  return render(
    <Timetable
      tripId="t1"
      itinerary={itinerary}
      pages={pages}
      currency="USD"
      currentRow={pages[0].rows[0].id} // only the chosen stop can be removed
      editable
      onSelect={onSelect}
      onChange={onChange}
      onError={() => {}}
    />,
  );
}

beforeEach(() => {
  onSelect.mockClear();
  onChange.mockClear();
});

test("removing a stop does not also show it on the map", async () => {
  const calls = fakeApi(() => reply(plan(item("Trevi"))));
  show(plan(item("Colosseo"), item("Trevi")));
  fireEvent.click(screen.getByLabelText("Remove: Colosseo"));
  await waitFor(() => expect(onChange).toHaveBeenCalled());
  expect(calls).toContain("PATCH /api/trips/t1/itinerary");
  expect(onSelect).not.toHaveBeenCalled();
});

test.each(["Enter", "Space"])("%s on the remove button is not taken as the start of a drag", (code) => {
  show(plan(item("Colosseo"), item("Trevi")));
  // fireEvent returns false when the key's default action, the button click, was prevented
  expect(fireEvent.keyDown(screen.getByLabelText("Remove: Colosseo"), { code })).toBe(true);
  expect(document.body.textContent).not.toContain("picked up");
});

test("the last stop of a trip cannot be removed", () => {
  show(plan(item("Colosseo")));
  expect(screen.queryByLabelText("Remove: Colosseo")).toBeNull();
});

test("of two stops with the same name only the chosen one is removed", async () => {
  const bodies: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    if (init?.body) bodies.push(String(init.body));
    return reply(plan(item("Trevi")));
  });
  show(plan(item("Colosseo"), item("Trevi"), item("Colosseo")));
  fireEvent.click(screen.getAllByLabelText("Remove: Colosseo")[0]);
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(JSON.parse(bodies[0]).days[0].items).toEqual(["Trevi", "Colosseo"]);
});
