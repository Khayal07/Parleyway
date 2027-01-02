import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { licenseText } from "../../tools/licenses.js";

test("licenses.txt carries the notice of every library and of the font", () => {
  const text = licenseText(".");
  const { dependencies } = JSON.parse(readFileSync("package.json", "utf8"));
  for (const name of Object.keys(dependencies)) expect(text).toContain(`\n${name} `);
  expect(text).toContain("The Commissioner Project Authors");
  // Nothing is listed with an empty text
  for (const part of text.split(/^-{80}$/m).slice(1)) expect(part.trim().split("\n").length).toBeGreaterThan(3);
});
