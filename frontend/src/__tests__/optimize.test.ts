import { expect, test } from "vitest";
import { optimizeForBudget } from "../lib/optimize";
import { item, plan, trip } from "./helpers";

const removed = (must_visit: string[], ...items: Parameters<typeof plan>) =>
  optimizeForBudget(plan(...items), trip("paris", "Paris", { must_visit }), 0).removed;

test("the simulator never takes out a place the user asked for", () => {
  const louvre = item("Musée du Louvre", { est_cost: 30, must_visit: "the big museum" });
  expect(removed([], louvre, item("Park"), item("Tower", { est_cost: 20 }))).toEqual(["Tower", "Park"]);
});

test.each([
  ["Louvre Museum", "louvre museum"],
  ["Tokyo Skytree", "Skytree"],
  ["Skytree", "Tokyo Skytree"],
  ["Çemberlitaş Sütunu", "cemberlitas sutunu"],
  ["Yıldız Parkı", "YILDIZ PARKI"],
])("in an older plan %s is found as %s", (name, wanted) => {
  expect(removed([wanted], item(name, { est_cost: 30 }), item("Park"))).toEqual(["Park"]);
});

test.each(["Art", "", "???"])("%j does not protect everything", (wanted) => {
  expect(removed([wanted], item("Party boat", { est_cost: 30 }), item("Park"))).toEqual(["Party boat"]);
});
