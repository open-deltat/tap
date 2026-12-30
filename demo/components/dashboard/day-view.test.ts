import { describe, expect, test } from "bun:test";
import type { WeekHours } from "@open-deltat/examples/builder/schedule";
import { dayFromToday, dayView, offsetFromToday, sayTimes, wholeDaysOf, without } from "./day-view";

// The owner's day timeline placed everything by the numbers on the clock. On the night the clocks go
// back that hid a booking from the first 02:00 to the second, and stretched or shrank the others.
// The instants below were worked out with Python's zoneinfo, not with the code under test.

const HOUR = 3_600_000;
const at = (iso: string) => Date.parse(iso);
const daily = (start: string, end: string): WeekHours => Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [{ start, end }]]));
const hours = (view: { ticks: { value: number; label: string }[] }) => view.ticks.map((t) => [t.label, new Date(t.value).toISOString().slice(0, 16)]);

describe("a day when the clocks go back (Berlin, 31 October 2027, 25 hours)", () => {
  const first = { start: at("2027-10-31T00:00Z"), end: at("2027-10-31T01:00Z") }; // 02:00 to 02:00
  const second = { start: at("2027-10-31T01:00Z"), end: at("2027-10-31T02:00Z") }; // 02:00 to 03:00
  const view = dayView("2027-10-31", "Europe/Berlin", daily("00:00", "06:00"), [first, second], []);

  test("both bookings at 02:00 are there, side by side, each an hour long", () => {
    expect(view.bookings).toEqual([first, second]);
  });

  test("the opening is seven hours long, and 3:00 comes two hours after 2:00", () => {
    expect(view.open).toMatchObject([{ start: at("2027-10-30T22:00Z"), end: at("2027-10-31T05:00Z") }]);
    expect(hours(view)).toEqual([
      ["0:00", "2027-10-30T22:00"],
      ["1:00", "2027-10-30T23:00"],
      ["2:00", "2027-10-31T00:00"],
      ["3:00", "2027-10-31T02:00"],
      ["4:00", "2027-10-31T03:00"],
      ["5:00", "2027-10-31T04:00"],
      ["6:00", "2027-10-31T05:00"],
    ]);
  });
});

describe("a day when the clocks go forward", () => {
  test("Berlin, 28 March 2027: no 2:00, and 3:00 one hour after 1:00", () => {
    const view = dayView("2027-03-28", "Europe/Berlin", daily("00:00", "05:00"), [], []);
    expect(hours(view)).toEqual([
      ["0:00", "2027-03-27T23:00"],
      ["1:00", "2027-03-28T00:00"],
      ["3:00", "2027-03-28T01:00"],
      ["4:00", "2027-03-28T02:00"],
      ["5:00", "2027-03-28T03:00"],
    ]);
  });

  test("Santiago, 5 September 2027: the day begins at 1:00", () => {
    const view = dayView("2027-09-05", "America/Santiago", daily("00:00", "03:00"), [], []);
    expect(view.axisStart).toBe(at("2027-09-05T04:00Z"));
    expect(hours(view)[0]).toEqual(["1:00", "2027-09-05T04:00"]);
  });

  test("Lord Howe, 3 October 2027: the clocks move half an hour, so 3:00 is 90 minutes after 1:00", () => {
    const view = dayView("2027-10-03", "Australia/Lord_Howe", daily("00:00", "04:00"), [], []);
    expect(hours(view)).toEqual([
      ["0:00", "2027-10-02T13:30"],
      ["1:00", "2027-10-02T14:30"],
      ["3:00", "2027-10-02T16:00"],
      ["4:00", "2027-10-02T17:00"],
    ]);
  });
});

test("an ordinary day looks as it did: half an hour of margin, every second hour once there are many", () => {
  const view = dayView("2027-06-09", "America/New_York", daily("09:00", "17:00"), [], []);
  expect(view.axisStart).toBe(at("2027-06-09T12:30Z"));
  expect(view.axisEnd).toBe(at("2027-06-09T21:30Z"));
  expect(view.ticks.map((t) => t.label)).toEqual(["9:00", "10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00", "17:00"]);
  const long = dayView("2027-06-09", "America/New_York", daily("00:00", "23:59"), [], []);
  expect(long.ticks.map((t) => t.label)).toEqual(["0:00", "2:00", "4:00", "6:00", "8:00", "10:00", "12:00", "14:00", "16:00", "18:00", "20:00", "22:00", "24:00"]);
});

test("what is closed for once is cut out of the opening", () => {
  const day = { start: 0, end: 100 };
  expect(without([day], [])).toEqual([day]);
  expect(without([day], [{ start: 20, end: 30 }, { start: 90, end: 200 }])).toEqual([{ start: 0, end: 20 }, { start: 30, end: 90 }]);
  expect(without([day], [{ start: 0, end: 100 }])).toEqual([]);
  expect(without([day], [{ start: 100, end: 120 }])).toEqual([day]);
});

test("a booking past midnight is on both days, and a closed day has no opening", () => {
  const late = { start: at("2027-06-09T21:30Z"), end: at("2027-06-09T22:30Z") }; // Wednesday 23:30 to 00:30
  const on = (day: string) => dayView(day, "Europe/Berlin", {}, [late], []);
  expect(on("2027-06-09").bookings).toEqual([late]);
  expect(on("2027-06-10").bookings).toEqual([late]);
  // Nothing to fit the axis to: 8:00 to 20:00.
  expect(on("2027-06-11")).toMatchObject({ bookings: [], open: [], axisStart: at("2027-06-11T06:00Z"), axisEnd: at("2027-06-11T18:00Z") });
});

describe("whole days", () => {
  const holiday = { start: at("2027-01-31T23:00Z"), end: at("2027-02-04T23:00Z") }; // Mon 1 Feb 00:00 to Fri 5 Feb 00:00

  test("are days, and never end on the midnight after", () => {
    expect(wholeDaysOf(holiday, "Europe/Berlin")).toEqual({ first: "2027-02-01", last: "2027-02-04" });
    const said = sayTimes(holiday, "Europe/Berlin", "en-GB");
    expect([said.includes("4 Feb, whole days"), /5 Feb|00:00/.test(said)]).toEqual([true, false]);
    expect(sayTimes({ ...holiday, end: at("2027-02-01T23:00Z") }, "Europe/Berlin", "en-GB")).toBe("Whole day");
  });

  test("are also the one with 25 hours, and nothing that only starts or ends at midnight", () => {
    expect(sayTimes({ start: at("2027-10-30T22:00Z"), end: at("2027-10-31T23:00Z") }, "Europe/Berlin", "en-GB")).toBe("Whole day");
    expect(sayTimes({ start: at("2027-01-31T23:00Z"), end: at("2027-02-01T09:00Z") }, "Europe/Berlin", "en-GB")).toBe("00:00 to 10:00");
    expect(wholeDaysOf(holiday, "Europe/London")).toBeNull();
  });

  test("what is left of them beside a booking says its days, so it can't be read as one evening", () => {
    const rest = { start: at("2027-02-01T18:30Z"), end: holiday.end };
    const said = sayTimes(rest, "Europe/Berlin", "en-GB");
    expect([said.includes("1 Feb, 19:30 to"), said.endsWith("4 Feb, midnight")]).toEqual([true, true]);
    expect(sayTimes({ ...rest, end: at("2027-02-01T23:00Z") }, "Europe/Berlin", "en-GB")).toBe("19:30 to midnight");
  });
});

describe("walking from day to day", () => {
  test("half past midnight on the 25-hour day, the next day is Monday, not Sunday again", () => {
    const now = at("2027-10-30T22:30Z"); // Sunday 31 October, 00:30 in Berlin
    expect([0, 1, 2].map((n) => dayFromToday(now, "Europe/Berlin", n))).toEqual(["2027-10-31", "2027-11-01", "2027-11-02"]);
  });

  test("late on the evening before the 23-hour day, that day is not skipped", () => {
    const now = at("2027-03-27T22:30Z"); // Saturday 27 March, 23:30 in Berlin
    expect([-1, 1, 2].map((n) => dayFromToday(now, "Europe/Berlin", n))).toEqual(["2027-03-26", "2027-03-28", "2027-03-29"]);
  });

  test("a day picked in the month opens as that day", () => {
    const now = at("2027-03-27T22:30Z");
    const offset = offsetFromToday(now, "Europe/Berlin", "2027-11-15");
    expect(dayFromToday(now, "Europe/Berlin", offset)).toBe("2027-11-15");
    expect(offsetFromToday(now, "Europe/Berlin", "2027-03-27") * 24 * HOUR).toBe(0);
  });
});
