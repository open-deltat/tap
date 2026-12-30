import { describe, expect, test } from "bun:test";
import { DEFAULT_RULES, openingOf, type BookingRules, type Opening } from "@open-deltat/examples/lib/booking-rules";
import { dayKeyIn, firstOpenDay, keyOfPickerDate, noFreeTimesMessage, openDays, pickerDateOf } from "./open-days";

// A calendar open only Monday and Tuesday 10:00 to 12:00 read as "nothing available": the page
// opened on today (a closed Saturday) and every date in the month looked the same. Which days are
// open comes from the one availability read the slot list uses, grouped by the calendar's own days.

const HOUR = 3_600_000;
const SLOT = 30 * 60_000;
const TZ = "Europe/Berlin";
// Saturday 2036-01-05 09:00 Berlin (08:00 UTC).
const NOW = Date.UTC(2036, 0, 5, 8);
const mon = Date.UTC(2036, 0, 7, 9); // Monday 10:00 Berlin
const tue = Date.UTC(2036, 0, 8, 9); // Tuesday 10:00 Berlin
const spans = [
  { start: mon, end: mon + 2 * HOUR },
  { start: tue, end: tue + 2 * HOUR },
];
const mornings = { week: { 1: [{ start: "10:00", end: "12:00" }], 2: [{ start: "10:00", end: "12:00" }] }, timezone: TZ, slotMinutes: SLOT / 60_000 };
/** What the server says under these rules. */
const opening = (rules: Partial<BookingRules> = {}, full: string[] = []): Opening => ({
  ...openingOf({ rules: { ...DEFAULT_RULES, ...rules }, timezone: TZ }, false, NOW),
  full,
});
const read = { spans, turnoverMinutes: 0, opening: opening() };

describe("days from the availability read", () => {
  test("free spans become slots grouped by the calendar's own day", () => {
    const { byDay } = openDays(mornings, read, NOW);
    expect([...byDay.keys()]).toEqual(["2036-01-07", "2036-01-08"]);
    expect(byDay.get("2036-01-07")?.length).toBe(4);
  });

  test("a calendar whose weekly hours were never kept offers what deltat has open", () => {
    expect(openDays({ ...mornings, week: {} }, read, NOW)).toEqual(openDays(mornings, read, NOW));
  });

  test("the times stand a turnover apart, so that taking one never spoils the next", () => {
    const starts = openDays(mornings, { ...read, turnoverMinutes: 15 }, NOW).byDay.get("2036-01-07")?.map((s) => (s.start - mon) / 60_000);
    expect(starts).toEqual([0, 45, 90]);
  });

  test("a day whose only span is too short for a slot, or already past, is not open", () => {
    const short = [{ start: mon, end: mon + 20 * 60_000 }];
    expect(openDays(mornings, { ...read, spans: short }, NOW).byDay.size).toBe(0);
    expect(openDays(mornings, read, tue + 2 * HOUR).byDay.size).toBe(0);
  });

  test("the day is the calendar's, not the viewer's: 23:30 in Berlin is still that Berlin day", () => {
    const late = Date.UTC(2036, 0, 7, 22, 30); // Monday 23:30 Berlin, already Tuesday in UTC
    expect(dayKeyIn(late, TZ)).toBe("2036-01-07");
  });
});

describe("the calendar's own rules", () => {
  const days = (rules: Partial<BookingRules>, full?: string[]) => openDays(mornings, { ...read, opening: opening(rules, full) }, NOW);
  const mondays = (rules: Partial<BookingRules>) => days(rules).byDay.get("2036-01-07")?.map((s) => (s.start - mon) / 60_000);

  test("a full day is told apart from a closed one", () => {
    const { byDay, full } = days({}, ["2036-01-07", "2036-01-06"]);
    expect([...byDay.keys()]).toEqual(["2036-01-08"]);
    expect([...full]).toEqual(["2036-01-07"]);
  });

  test("the notice takes the first times away and leaves the others where they were", () => {
    const toHalfPastTen = (mon - NOW) / 60_000 + 30;
    expect(mondays({ noticeMinutes: toHalfPastTen })).toEqual([30, 60, 90]);
    expect(mondays({ noticeMinutes: toHalfPastTen + 1 })).toEqual([60, 90]);
  });

  test("a range of dates starts and ends with whole days there", () => {
    const between = (from: string, to: string) => [...days({ ahead: { kind: "dates", from, to } }).byDay.keys()];
    expect(between("2036-01-08", "2036-01-08")).toEqual(["2036-01-08"]);
    expect(between("2036-01-05", "2036-01-07")).toEqual(["2036-01-07"]);
    expect(between("2035-01-08", "2035-01-08")).toEqual([]);
  });
});

describe("a calendar that never closes", () => {
  const daily = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [{ start: "00:00", end: "24:00" }]]));
  const kitchen = { week: daily, timezone: TZ, slotMinutes: 90 };
  const open = (hours: number) => ({ spans: [{ start: NOW, end: NOW + hours * HOUR }], turnoverMinutes: 15, opening: opening({ ahead: { kind: "days", days: 2 } }) });

  test("has the same times on a day whenever the page is opened", () => {
    const [early, later] = [0, 5 * HOUR + 7 * 60_000].map((after) => openDays(kitchen, open(72), NOW + after).byDay.get("2036-01-06"));
    expect(early?.length).toBe(13);
    expect(later).toEqual(early);
  });

  test("offers no time that deltat does not have open, and none that has begun", () => {
    const times = [...openDays(kitchen, open(4), NOW).byDay.values()].flat();
    expect(times.length).toBeGreaterThan(0);
    expect(times.every((t) => t.start >= NOW && t.end <= NOW + 4 * HOUR)).toBe(true);
  });
});

describe("the day the page opens on", () => {
  const { byDay } = openDays(mornings, read, NOW);

  test("today when today has a free slot", () => {
    expect(firstOpenDay(byDay, "2036-01-07")).toBe("2036-01-07");
  });

  test("the first open day after a closed today", () => {
    expect(firstOpenDay(byDay, dayKeyIn(NOW, TZ))).toBe("2036-01-07");
  });

  test("none when nothing is free in the whole horizon", () => {
    expect(firstOpenDay(new Map(), "2036-01-05")).toBeNull();
  });
});

test("a calendar with nothing free says so once, and until when", () => {
  const says = (rules: Partial<BookingRules>, full: string[] = [], free: typeof spans = []) =>
    noFreeTimesMessage(openDays(mornings, { ...read, spans: free, opening: opening(rules, full) }, NOW), TZ, "en", NOW);
  expect(says({ ahead: { kind: "days", days: 7 } })).toBe("No free times until January 12, 2036.");
  expect(says({ ahead: { kind: "days", days: 7 } }, ["2036-01-07", "2036-01-08"], spans)).toBe("Everything is full until January 12, 2036.");
  expect(says({ ahead: { kind: "dates", from: "2035-01-01", to: "2035-02-01" } })).toBe("Nothing can be booked here at the moment.");
  // 14 days' notice for the next 7 days: no time ever follows.
  expect(says({ ahead: { kind: "days", days: 7 }, noticeMinutes: 14 * 1_440 })).toBe("Nothing can be booked here at the moment.");
});

test("a calendar day and the date picker's local date map onto each other", () => {
  expect(keyOfPickerDate(pickerDateOf("2036-01-07"))).toBe("2036-01-07");
  expect(pickerDateOf("2036-12-31").getDate()).toBe(31);
});
