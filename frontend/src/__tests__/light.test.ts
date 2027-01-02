import { describe, expect, it } from "vitest";
import { nowIn } from "../lib/daylight";
import { colours, css, isDark, sunAt, sunGap, zoneOffset } from "../scene/light";
import { zoneAt } from "../scene/zone";
import type { LatLon } from "../scene/types";

const ISTANBUL: LatLon = [41.01, 28.98];
const BAKU: LatLon = [40.3777, 49.892];
const ROME: LatLon = [41.8986, 12.4769];
const SYDNEY: LatLon = [-33.8688, 151.2093];

describe("the sun", () => {
  it("moves a little from minute to minute, also straight overhead and past the north", () => {
    expect(sunGap({ alt: 30, az: 359 }, { alt: 30, az: 1 })).toBeCloseTo(1.73, 1);
    expect(sunGap({ alt: 89, az: 90 }, { alt: 89, az: 270 })).toBeCloseTo(2, 1);
    expect(sunGap({ alt: 20, az: 100 }, { alt: 20, az: 100 })).toBe(0);
    const noon = sunAt(ISTANBUL, "2027-06-21", 13 * 60, zoneAt(ISTANBUL));
    expect(sunGap(noon, sunAt(ISTANBUL, "2027-06-21", 20 * 60, zoneAt(ISTANBUL)))).toBeGreaterThan(50);
  });

  it("does not need a browser that knows every time zone", () => {
    expect(nowIn([50.45, 30.52], "Europe/Nowhere")).toEqual(nowIn([50.45, 30.52]));
  });

  it("is low in the south over Istanbul at noon in January and high in July", () => {
    const winter = sunAt(ISTANBUL, "2027-01-06", 13 * 60 + 10, zoneAt(ISTANBUL));
    expect(winter.alt).toBeCloseTo(26.5, 0);
    expect(Math.abs(winter.az - 180)).toBeLessThan(3);
    expect(sunAt(ISTANBUL, "2027-07-06", 13 * 60 + 10, zoneAt(ISTANBUL)).alt).toBeGreaterThan(70);
  });

  it("sets in the west at the hour people see on their clocks", () => {
    // Rome, 21 June: the sun sets at about 20:49 summer time
    const zone = zoneAt(ROME);
    expect(sunAt(ROME, "2027-06-21", 20 * 60 + 30, zone).alt).toBeGreaterThan(0);
    const after = sunAt(ROME, "2027-06-21", 21 * 60, zone);
    expect(after.alt).toBeLessThan(0);
    expect(after.az).toBeGreaterThan(290);
  });

  it("stands in the north at noon in the southern half of the world", () => {
    const { alt, az } = sunAt(SYDNEY, "2027-06-21", 12 * 60, zoneAt(SYDNEY));
    expect(alt).toBeGreaterThan(25);
    expect(Math.min(az, 360 - az)).toBeLessThan(10);
  });

  it("follows the longitude when the time zone is not known", () => {
    const known = sunAt(BAKU, "2027-03-21", 15 * 60, "Asia/Baku");
    const guessed = sunAt(BAKU, "2027-03-21", 15 * 60);
    expect(Math.abs(known.alt - guessed.alt)).toBeLessThan(12);
    expect(sunAt(BAKU, "2027-03-21", 15 * 60, "No/Such_Zone")).toEqual(guessed);
  });

  it("gives numbers at both edges of the map", () => {
    for (const lon of [179.9, -179.9]) {
      const { alt, az } = sunAt([-17, lon], "2027-01-01", 600, zoneAt([-17, lon]));
      expect(alt).toBeGreaterThan(20);
      expect(az).toBeGreaterThanOrEqual(0);
      expect(az).toBeLessThan(360);
    }
  });
});

describe("time zones", () => {
  it("are found by place", () => {
    expect(zoneAt(BAKU)).toBe("Asia/Baku");
    expect(zoneAt(ROME)).toBe("Europe/Rome");
    expect(zoneAt([200, 500])).toBeUndefined();
  });

  it("know summer time", () => {
    expect(zoneOffset("Europe/Rome", Date.UTC(2027, 0, 1))).toBe(60);
    expect(zoneOffset("Europe/Rome", Date.UTC(2027, 6, 1))).toBe(120);
    expect(zoneOffset("Asia/Kathmandu", Date.UTC(2027, 6, 1))).toBe(345);
  });
});

describe("the colours", () => {
  it("are bright by day, lamps are on at night", () => {
    expect(colours(60)).toBe(colours(22));
    expect(colours(-40)).toBe(colours(-90));
    expect(colours(30).lamps).toBe(0);
    expect(colours(-30).lamps).toBe(1);
    expect(colours(30).land[0]).toBeGreaterThan(colours(-30).land[0]);
  });

  it("change without a jump", () => {
    for (let alt = 25; alt > -12; alt -= 0.1) {
      const a = colours(alt);
      const b = colours(alt - 0.1);
      for (let i = 0; i < 3; i++) expect(Math.abs(a.skyTop[i] - b.skyTop[i])).toBeLessThan(0.05);
    }
  });

  it("become css", () => {
    expect(css([1, 0.5, 0])).toBe("rgba(255,128,0,1)");
    expect(css([0, 0, 0], 0.25)).toBe("rgba(0,0,0,0.25)");
  });

  it("turn dark a little after sunset", () => {
    expect(isDark(0)).toBe(false);
    expect(isDark(-3)).toBe(true);
  });
});
