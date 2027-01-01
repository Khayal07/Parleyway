import { renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { useLivePoints } from "../hooks/useLivePoints";
import { budgetFromItinerary, budgetFromLive } from "../lib/budget";
import type { AgentMsg } from "../types";
import { item, plan, trip } from "./helpers";

// Same shape as the backend sends: the proposal carries the days, a system note the hotel stays
const messages: AgentMsg[] = [
  { id: 1, agent: "interest", round: 0, role: "proposal", content: "", payload: { days: [{ day: 1, items: [item("Museum")] }] } },
  { id: 2, agent: "system", round: 0, role: "info", content: "", payload: { stays: [{ total: 300 }, { total: 120.5 }], airport: null } },
];

test("the live budget counts the hotels while the agents negotiate", () => {
  const { result } = renderHook(() => useLivePoints(messages, null));
  const budget = budgetFromLive(result.current!, trip("t1", "Rome", { budget: 400 }));
  expect(budget.lodging).toBe(420.5);
  expect(budget.spent).toBe(440.5); // hotels + 10 per person for 2
  expect(budget.over).toBe(true);
});

test("before the hotels are known the live budget has only the stops", () => {
  const { result } = renderHook(() => useLivePoints(messages.slice(0, 1), null));
  expect(budgetFromLive(result.current!, trip("t1", "Rome")).lodging).toBe(0);
});

test.each([
  [500, false, 0],
  [499.99, true, -0.01],
])("with a budget of %d a plan of exactly 500 is over: %s", (budget, over, reserve) => {
  const exact = plan(item("Lunch", { category: "food", est_cost: 100.25 }), item("Museum", { est_cost: 149.75 }));
  const alloc = budgetFromItinerary(exact, trip("t1", "Rome", { budget }));
  expect(alloc).toMatchObject({ food: 200.5, fun: 299.5, spent: 500, over, reserve });
});
