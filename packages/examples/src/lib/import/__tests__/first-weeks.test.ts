import { describe, expect, test } from "bun:test";
import { firstWeeks, sayLength, type Taken } from "../first-weeks";
import { sayWhen } from "../source";

const MIN = 60_000;
const NOW = Date.parse("2027-01-04T08:00:00Z");
const at = (day: number, hour: number, minutes = 60, what = "Lesson"): Taken => {
  const start = Date.parse("2027-01-04T00:00:00Z") + (day * 24 + hour) * 60 * MIN;
  return { start, end: start + minutes * MIN, what };
};
const weeks = (taken: readonly Taken[], zone = "UTC") => firstWeeks([{ name: null, taken }], zone, NOW);
const usual = Array.from({ length: 10 }, (_, day) => at(day, 9));

describe("two weeks, day by day", () => {
  test("have the first start, the last end and the number of bookings, and empty days too", () => {
    const { from, rooms } = weeks([at(0, 10), at(0, 16, 90), at(2, 9)]);
    expect(from).toBe("Mon, 4 Jan 2027");
    expect(rooms[0]?.days).toHaveLength(14);
    expect(rooms[0]?.days.slice(0, 3)).toEqual([
      { day: "Mon, 4 Jan 2027", hours: "10:00 to 17:30", bookings: 2 },
      { day: "Tue, 5 Jan 2027", hours: null, bookings: 0 },
      { day: "Wed, 6 Jan 2027", hours: "09:00 to 10:00", bookings: 1 },
    ]);
  });

  test("start at the first booking where that is later", () => {
    expect(weeks([at(40, 9)]).from).toBe("Sat, 13 Feb 2027");
    expect(weeks([])).toMatchObject({ from: null, rooms: [] });
  });

  test("a night belongs to the evening it starts in, and a holiday is on each of its days", () => {
    const days = weeks([at(1, 22, 150), at(3, 0, 2 * 24 * 60)]).rooms[0]?.days ?? [];
    expect(days.slice(0, 5).map((d) => d.hours)).toEqual(["22:00 to 00:30 the next day", null, "the whole day", "the whole day", null]);
  });

  test("go by the clock there, also over the night it changes", () => {
    const start = Date.parse("2027-03-27T23:00:00Z");
    const [day] = firstWeeks([{ name: null, taken: [{ start, end: start + 23 * 60 * MIN, what: "Closed" }] }], "Europe/Berlin", start).rooms[0]?.days ?? [];
    expect(day).toEqual({ day: "Sun, 28 Mar 2027", hours: "the whole day", bookings: 1 });
  });
});

describe("what stands out", () => {
  test("lessons of two minutes among real ones", () => {
    const { short, ...w } = weeks([...usual, at(1, 11, 2, "Ben"), at(8, 11, 2, "Ben")]);
    expect(w.usual).toBe("60 minutes");
    expect(short).toEqual({ count: 1, lines: [{ when: "Tue, 5 Jan 2027, 11:00 to 11:02", what: "Ben", in: null, note: "2 minutes, 2 times" }] });
  });

  test("a lesson that takes a teacher and a car is one line", () => {
    const short = at(1, 11, 2, "Ben");
    const w = firstWeeks([{ name: "Mia", taken: [...usual, short] }, { name: "Golf 1", taken: [...usual, short] }], "UTC", NOW);
    expect(w.short.lines).toMatchObject([{ what: "Ben", in: "Mia, Golf 1", note: "2 minutes" }]);
  });

  test("nearly all of them two minutes", () => {
    expect(weeks(Array.from({ length: 22 }, (_, i) => at(i % 10, 9 + (i % 3), 2, `Student ${i}`))).short.count).toBe(22);
  });

  test("one at two in the night, one that takes the whole evening, and a day off", () => {
    const w = weeks([...usual, at(1, 2, 60, "Mira"), at(2, 23, 30, "Late"), at(2, 12, 300, "Cup"), at(5, 0, 24 * 60, "Closed")]);
    expect([w.night, w.long, w.wholeDays].map((l) => l.lines.map((x) => x.what))).toEqual([["Mira", "Late"], ["Cup"], ["Closed"]]);
  });

  test("a room with hardly a booking beside full ones, and nothing where all is usual", () => {
    const w = firstWeeks([{ name: "Court 1", taken: usual }, { name: "Court 2", taken: usual }, { name: "Court 3", taken: usual.slice(0, 1) }], "UTC", NOW);
    expect(w.quiet).toEqual([{ name: "Court 3", bookings: 1, others: 10 }]);
    expect([w.short, w.long, w.night, w.wholeDays].map((l) => l.count)).toEqual([0, 0, 0, 0]);
  });
});

test("whole days are said as days, never with the midnight after them", () => {
  const berlin = (day: string) => Date.parse(`${day}T00:00:00+01:00`);
  const say = (from: string, to: string, wholeDay: boolean) => sayWhen({ start: berlin(from), end: berlin(to), wholeDay }, "Europe/Berlin");
  for (const flagged of [true, false]) {
    expect(say("2027-02-01", "2027-02-05", flagged)).toBe("Mon 1 Feb to Thu 4 Feb 2027, whole days");
    expect(say("2027-02-01", "2027-02-02", flagged)).toBe("Mon 1 Feb 2027, whole day");
    expect(say("2026-12-31", "2027-01-02", flagged)).toBe("Thu 31 Dec 2026 to Fri 1 Jan 2027, whole days");
  }
  const start = berlin("2027-02-01") + 9 * 60 * MIN;
  expect(sayWhen({ start, end: start + 24 * 60 * MIN, wholeDay: false }, "Europe/Berlin")).toBe("Mon, 1 Feb 2027, 09:00 to Tue, 2 Feb 2027, 09:00");
});

test("lengths are said the way people say them", () => {
  expect([1, 45, 90, 120, 121, 450].map(sayLength)).toEqual(["1 minute", "45 minutes", "90 minutes", "2 hours", "2 hours 1 minute", "7 hours 30 minutes"]);
});
