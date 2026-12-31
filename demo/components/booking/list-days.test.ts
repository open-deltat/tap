import { describe, expect, test } from "bun:test";
import { DEFAULT_RULES, openingOf } from "@open-deltat/examples/lib/booking-rules";
import type { ListedItem } from "@open-deltat/examples/lib/people-list";
import { listDays, type Who } from "./list-days";

const HOUR = 3_600_000;
const TZ = "Europe/Berlin";
// Saturday 2036-01-05 09:00 Berlin (08:00 UTC).
const NOW = Date.UTC(2036, 0, 5, 8);
const MONDAY = "2036-01-07";
const mon = (hour: number) => Date.UTC(2036, 0, 7, hour - 1);
const morning = { 1: [{ start: "09:00", end: "12:00" }] };

const one = (id: string, week: ListedItem["week"]): ListedItem => ({ id, name: id, people: 1, priceCents: null, week });
const place = {
  floor: { kind: "list" as const, items: [one("ann", { 1: [{ start: "11:00", end: "14:00" }] }), one("ben", null)], turnoverMinutes: 0, revision: 1 },
  week: morning,
  timezone: TZ,
  slotMinutes: 60,
};
const opening = { ...openingOf({ rules: DEFAULT_RULES, timezone: TZ }, false, NOW), full: [] };
const days = (free: Record<string, { start: number; end: number }[]>) => listDays(place, { free, turnoverMinutes: 0, opening }, NOW);
const hoursOf = (all: ReturnType<typeof days>, who: Who) => all.get(who)?.byDay.get(MONDAY)?.map((s) => (s.start - mon(0)) / HOUR);

describe("the days of a list of people", () => {
  test("each has the times of their own hours, and who has none those of the calendar", () => {
    const all = days({ ann: [{ start: mon(11), end: mon(14) }], ben: [{ start: mon(9), end: mon(12) }] });
    expect(hoursOf(all, "ann")).toEqual([11, 12, 13]);
    expect(hoursOf(all, "ben")).toEqual([9, 10, 11]);
  });

  test("anybody has everybody's times, each once and in order", () => {
    const all = days({ ann: [{ start: mon(11), end: mon(14) }], ben: [{ start: mon(9), end: mon(12) }] });
    expect(hoursOf(all, null)).toEqual([9, 10, 11, 12, 13]);
  });

  test("a time one of them has lost stays for anybody while another has it", () => {
    const all = days({ ann: [{ start: mon(11), end: mon(14) }], ben: [{ start: mon(9), end: mon(11) }] });
    expect(hoursOf(all, "ben")).toEqual([9, 10]);
    expect(hoursOf(all, null)).toEqual([9, 10, 11, 12, 13]);
  });

  test("with nobody free there is no day", () => {
    const all = days({});
    expect(all.get(null)?.byDay.size).toBe(0);
    expect(all.get("ann")?.byDay.size).toBe(0);
  });
});
