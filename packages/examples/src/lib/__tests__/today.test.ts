import { describe, expect, test } from "bun:test";
import { aroundDay, firstOf, within } from "../today";

const HOUR = 3_600_000;

/** Midnight to midnight of the day `at` is in, `days` long, on a clock in `zone`. */
function localDays(at: number, zone: string, days: number): { start: number; end: number } {
  const day = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone).startOfDay();
  return { start: day.epochMilliseconds, end: day.add({ days }).epochMilliseconds };
}

describe("the first of the days that can be picked", () => {
  const inDays = (days: number) => Date.now() + days * 24 * HOUR;

  test("stays today while the day a link asks for is among them, so that no earlier day is lost", () => {
    for (const asked of [null, inDays(-3), inDays(0), inDays(12)]) {
      expect(Math.abs(firstOf(14, asked) - Date.now())).toBeLessThan(1_000);
    }
  });

  test("is the day a link asks for when that is later", () => {
    const [far, tomorrow] = [inDays(20), inDays(1)];
    expect(firstOf(14, far)).toBe(far);
    expect(firstOf(1, tomorrow)).toBe(tomorrow);
  });
});

describe("the span the server reads", () => {
  // Honolulu and Kiritimati share a clock face and differ by a whole day.
  const zones = ["Pacific/Honolulu", "Pacific/Kiritimati", "America/Los_Angeles", "Europe/Berlin", "Asia/Kolkata"];
  const moments = {
    "a new year": Date.UTC(2026, 11, 31, 23, 30),
    "the night Berlin's clocks go back": Date.UTC(2026, 9, 25, 0, 30),
    "the night Berlin's clocks go forward": Date.UTC(2027, 2, 28, 0, 30),
    "the night Los Angeles' clocks go back": Date.UTC(2026, 10, 1, 8, 30),
  };

  for (const [name, at] of Object.entries(moments)) {
    test(`holds the visitor's days wherever they are: ${name}`, () => {
      for (const zone of zones) {
        for (const days of [1, 2, 14]) {
          const read = aroundDay(at, days);
          const shown = localDays(at, zone, days);
          expect(read.start).toBeLessThanOrEqual(shown.start);
          expect(read.end).toBeGreaterThanOrEqual(shown.end);
        }
      }
    });
  }
});

describe("the visitor's part of it", () => {
  const day = { start: 24 * HOUR, end: 48 * HOUR };

  test("is cut at both ends, like a read of that day alone", () => {
    const open = [{ start: 20 * HOUR, end: 26 * HOUR }, { start: 30 * HOUR, end: 31 * HOUR }, { start: 47 * HOUR, end: 50 * HOUR }];
    expect(within(open, day)).toEqual([
      { start: 24 * HOUR, end: 26 * HOUR },
      { start: 30 * HOUR, end: 31 * HOUR },
      { start: 47 * HOUR, end: 48 * HOUR },
    ]);
  });

  test("leaves out what only touches it", () => {
    expect(within([{ start: 23 * HOUR, end: 24 * HOUR }, { start: 48 * HOUR, end: 49 * HOUR }], day)).toEqual([]);
  });
});
