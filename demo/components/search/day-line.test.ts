import { describe, expect, test } from "bun:test";
import { dragged, gripAt } from "./day-drag";
import { clockOffsetHours, daylight, skyAt, sunAltitude, whiteOn } from "./sun";

const FOUR = { from: 840, to: 1_080 };

describe("dragging hours across the day", () => {
  test("a finger takes the nearer end, the middle, or an empty hour", () => {
    expect([800, 850, 960, 1_075, 300].map((m) => gripAt(FOUR, m, 40))).toEqual(["from", "from", "whole", "to", "new"]);
  });

  test("an end moves in half hours and never past the other", () => {
    expect(dragged(FOUR, "from", 840, 917)).toEqual({ from: 930, to: 1_080 });
    expect(dragged(FOUR, "from", 840, 5_000)).toEqual({ from: 1_050, to: 1_080 });
    expect(dragged(FOUR, "to", 1_080, -5_000)).toEqual({ from: 840, to: 870 });
    expect(dragged(FOUR, "to", 1_080, 5_000)).toEqual({ from: 840, to: 1_440 });
  });

  test("the whole stretch keeps its length at both ends of the day", () => {
    expect(dragged(FOUR, "whole", 900, 5_000)).toEqual({ from: 1_200, to: 1_440 });
    expect(dragged(FOUR, "whole", 900, -5_000)).toEqual({ from: 0, to: 240 });
  });

  test("an empty hour begins a new stretch, or takes the old one there when only tapped", () => {
    expect(dragged(FOUR, "new", 365, 545)).toEqual({ from: 360, to: 540 });
    expect(dragged(FOUR, "new", 545, 365)).toEqual({ from: 360, to: 540 });
    expect(dragged(FOUR, "new", 480, 481)).toEqual({ from: 360, to: 600 });
  });
});

describe("the light of a day", () => {
  // Noon altitudes are 90 minus the latitude, plus or minus the tilt of the axis.
  test("the sun is as high as it is there", () => {
    expect(sunAltitude(50.94, 6.96, Date.UTC(2026, 5, 21, 11, 34))).toBeCloseTo(62.5, 0);
    expect(sunAltitude(50.94, 6.96, Date.UTC(2026, 11, 21, 11, 30))).toBeCloseTo(15.6, 0);
    expect(sunAltitude(-33.87, 151.21, Date.UTC(2026, 11, 21, 1, 53))).toBeCloseTo(79.6, 0);
  });

  // The almanac has 8:35 and 16:33. The air lifts the sun by the last few minutes, which is left out here.
  test("Cologne at the end of December: up after half past eight, down by half past four", () => {
    const day = daylight("Cologne", "2026-12-30", 1);
    if (!day) throw new Error("no light");
    const up = Array.from({ length: 48 }, (_, i) => i * 30).filter((m) => day.altitudeAt(m) > 0);
    expect([up.at(0), up.at(-1)]).toEqual([540, 960]);
  });

  test("the clock is the visitor's near them, and the longitude's far away", () => {
    expect(clockOffsetHours(6.96, 1)).toBe(1);
    expect(clockOffsetHours(-3.7, 2)).toBe(2);
    expect(clockOffsetHours(-74, 1)).toBe(-5);
  });

  test("white light stands out on every sky, and white words can be read on what is overhead", () => {
    for (let altitude = -90; altitude <= 90; altitude += 0.25) {
      const { high, low } = skyAt(altitude);
      expect(whiteOn(low)).toBeGreaterThanOrEqual(3.5);
      expect(whiteOn(high)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("a place nobody knows has no light, and every altitude has a colour", () => {
    expect(daylight("Atlantis", "2026-12-30", 1)).toBeNull();
    expect(daylight("Cologne", "", 1)).toBeNull();
    for (let altitude = -90; altitude <= 90; altitude += 0.5) {
      const { high, low } = skyAt(altitude);
      expect([...high, ...low].every((c) => c >= 0 && c <= 255)).toBe(true);
    }
  });
});
