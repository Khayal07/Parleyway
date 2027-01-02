import { renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { useTalk } from "../hooks/useTalk";
import { budgetFromItinerary } from "../lib/budget";
import type { AgentMsg } from "../types";
import { item, message, plan, trip } from "./helpers";

test.each([
  [500, false, 0],
  [499.99, true, -0.01],
])("with a budget of %d a plan of exactly 500 is over: %s", (budget, over, reserve) => {
  const exact = plan(item("Lunch", { category: "food", est_cost: 100.25 }), item("Museum", { est_cost: 149.75 }));
  const alloc = budgetFromItinerary(exact, trip("t1", "Rome", { budget }));
  expect(alloc).toMatchObject({ food: 200.5, fun: 299.5, spent: 500, over, reserve });
});

// The same shapes as the backend sends
const days = (...names: string[]) => [{ day: 1, items: names.map((n) => item(n)) }];
const talk: AgentMsg[] = [
  message(1, { agent: "interest", role: "proposal", payload: { days: days("Museum", "Forum") } }),
  message(2, { payload: { stays: [{ total: 300, lat: 41.9, lon: 12.5 }], airport: null } }),
  message(3, { agent: "budget", role: "objection", payload: { objections: [{ day: 1, name: "Museum", target: 4 }], total: 440 } }),
  message(4, { agent: "interest", role: "revision", payload: { days: days("Park", "Forum") } }),
  message(5, { agent: "budget", role: "approval", payload: { total: 410.4 } }),
];
const after = (n: number) => renderHook(() => useTalk(talk.slice(0, n), null)).result.current;

test("the price on screen is the one the Budget agent counted, never a guess", () => {
  expect(after(2)).toMatchObject({ total: null, hotel: [41.9, 12.5] });
  expect(after(3).total).toBe(440);
  expect(after(5).total).toBe(410.4);
});

test("an objection marks its place until a new plan answers it", () => {
  expect(after(3).stops.map((s) => [s.name, s.refused, s.target])).toEqual([["Museum", true, 4], ["Forum", false, undefined]]);
  expect(after(3).cuts.get(3)).toEqual([{ name: "Museum", cost: 10, target: 4 }]);
  expect(after(4).stops.map((s) => [s.name, s.refused])).toEqual([["Park", false], ["Forum", false]]);
});

test("a refused hotel is marked on the map and listed with the price of a night", () => {
  const objection = { day: 1, name: "Grand Hotel", hotel: true, cost: 220, target: 130 };
  const refused = [...talk.slice(0, 2), message(3, { agent: "budget", role: "objection", payload: { objections: [objection], total: 665 } })];
  const now = renderHook(() => useTalk(refused, null)).result.current;
  expect(now.hotelRefused).toBe(true);
  expect(now.cuts.get(3)).toEqual([{ name: "Grand Hotel", cost: 220, target: 130 }]);
  expect(now.stops.some((s) => s.refused)).toBe(false);
  expect(after(4).hotelRefused).toBe(false);
});

test("a broken payload is not an error", () => {
  const odd = [message(1, { agent: "interest", role: "proposal", payload: { days: "soon", objections: 3, stays: {} } as never })];
  expect(renderHook(() => useTalk(odd, null)).result.current.stops).toEqual([]);
});
