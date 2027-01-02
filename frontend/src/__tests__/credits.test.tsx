import { render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import App from "../App";
import PoiThumb from "../components/PoiThumb";
import Sources from "../components/Sources";
import { fakeApi } from "./helpers";

test.each([
  ["en", "© 2026 Khayal Ismayilzada. All rights reserved."],
  ["az", "© 2026 Khayal Ismayilzada. Bütün hüquqlar qorunur."],
])("the landing page names its author (%s)", async (language, text) => {
  localStorage.setItem("parleyway-lang", language);
  fakeApi(() => undefined);
  render(<App />);
  expect(await screen.findByText(text)).toBeTruthy();
});

test("a plan links to the services its data comes from", () => {
  const { container, rerender } = render(<Sources rates />);
  const links = () => [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
  expect(links()).toEqual([
    "https://open-meteo.com/",
    "https://creativecommons.org/licenses/by/4.0/",
    "https://www.geoapify.com/",
    "https://www.exchangerate-api.com",
    "/licenses.txt",
  ]);
  rerender(<Sources rates={false} />);
  expect(links()).not.toContain("https://www.exchangerate-api.com");
});

test("a photo leads to its article, where its author and licence are", async () => {
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ thumbnail: { source: "https://upload.wikimedia.org/x.jpg" } }) }));
  render(<PoiThumb wiki="it:Fontana di Trevi" size={96} />);
  const link = await screen.findByRole("link", { name: "Photo from Wikipedia" });
  expect(link.getAttribute("href")).toBe("https://it.wikipedia.org/wiki/Fontana_di_Trevi");
});
