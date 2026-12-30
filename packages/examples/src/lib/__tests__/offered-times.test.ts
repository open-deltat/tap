import { describe, expect, test } from "bun:test";
import type { WeekHours } from "../../examples/builder/schedule";
import { offeredTimes } from "../offered-times";

const BERLIN = "Europe/Berlin";
const everyDay = (...blocks: readonly (readonly [string, string])[]): WeekHours =>
  Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((dow) => [dow, blocks.map(([start, end]) => ({ start, end }))]));

const place = { week: everyDay(["10:00", "14:00"]), timezone: BERLIN, slotMinutes: 60, turnoverMinutes: 0 };
const clock = (ms: number, timeZone = BERLIN) =>
  new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms);
const on = (day: string, changes: Partial<typeof place> = {}) => {
  const asked = { ...place, ...changes };
  return offeredTimes({ ...asked, fromDay: day, toDay: day }).map((t) => clock(t.start, asked.timezone));
};

describe("the times a place offers", () => {
  test("count from when it opens, with the turnover between them", () => {
    expect(on("2027-01-13")).toEqual(["10:00", "11:00", "12:00", "13:00"]);
    expect(on("2027-01-13", { turnoverMinutes: 30 })).toEqual(["10:00", "11:30", "13:00"]);
    expect(on("2027-01-13", { week: {} })).toEqual([]);
  });

  test("two blocks that meet at midnight are one evening, and each time is on the day it begins", () => {
    const night = { week: everyDay(["18:00", "24:00"], ["00:00", "02:00"]), slotMinutes: 90, turnoverMinutes: 15 };
    expect(on("2027-01-13", night)).toEqual(["18:00", "19:45", "21:30", "23:15"]);
    expect(on("2027-01-13", { ...night, turnoverMinutes: 0 })).toEqual(["00:00", "18:00", "19:30", "21:00", "22:30"]);
  });

  test("around the clock they are the same every day, counted from midnight", () => {
    const always = { week: everyDay(["00:00", "24:00"]), slotMinutes: 90, turnoverMinutes: 15 };
    const times = on("2027-01-13", always);
    expect(times.slice(0, 3)).toEqual(["00:00", "01:45", "03:30"]);
    expect(times).toHaveLength(13);
    expect(on("2027-01-14", always)).toEqual(times);
    // Written as two blocks it is the same place.
    expect(on("2027-01-13", { ...always, week: everyDay(["00:00", "12:00"], ["12:00", "24:00"]) })).toEqual(times);
  });

  test("an evening before a day that is open around the clock ends at midnight, and so does that day", () => {
    const week: WeekHours = { 3: [{ start: "22:00", end: "24:00" }], 4: [{ start: "00:00", end: "24:00" }], 5: [{ start: "00:00", end: "02:00" }] };
    expect(on("2027-01-13", { week, slotMinutes: 90 })).toEqual(["22:00"]);
    expect(on("2027-01-14", { week, slotMinutes: 90 })).toHaveLength(16);
    expect(on("2027-01-15", { week, slotMinutes: 90 })).toEqual(["00:00"]);
  });

  test("when the clocks change, a place that never closes is right again at the next midnight", () => {
    const always = { week: everyDay(["00:00", "24:00"]), slotMinutes: 120 };
    expect(on("2027-03-28", always)).toEqual(["00:00", "03:00", "05:00", "07:00", "09:00", "11:00", "13:00", "15:00", "17:00", "19:00", "21:00"]);
    expect(on("2027-03-29", always)).toEqual(["00:00", "02:00", "04:00", "06:00", "08:00", "10:00", "12:00", "14:00", "16:00", "18:00", "20:00", "22:00"]);
    expect(on("2027-10-31", always).slice(0, 4)).toEqual(["00:00", "02:00", "03:00", "05:00"]);
    expect(on("2027-11-01", always).slice(0, 3)).toEqual(["00:00", "02:00", "04:00"]);
  });

  test("are the same whichever days are asked together", () => {
    const weeks: WeekHours[] = [
      everyDay(["00:00", "24:00"]),
      everyDay(["18:00", "24:00"], ["00:00", "04:00"]),
      { ...everyDay(["00:00", "24:00"]), 0: [{ start: "00:00", end: "02:00" }, { start: "03:00", end: "24:00" }] },
      { 5: [{ start: "18:00", end: "24:00" }], 6: [{ start: "00:00", end: "24:00" }], 0: [{ start: "00:00", end: "22:15" }] },
    ];
    const days = Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(2027, 2, 20 + i)).toISOString().slice(0, 10));
    for (const timezone of [BERLIN, "America/New_York", "America/Havana", "Pacific/Auckland"]) {
      for (const week of weeks) {
        const asked = { week, timezone, slotMinutes: 90, turnoverMinutes: 20 };
        const together = offeredTimes({ ...asked, fromDay: "2027-03-20", toDay: "2027-04-02" });
        expect(together.length).toBeGreaterThan(0);
        expect(days.flatMap((day) => offeredTimes({ ...asked, fromDay: day, toDay: day }))).toEqual(together);
      }
    }
  });

  test("nothing is offered from a day to an earlier one", () => {
    expect(offeredTimes({ ...place, fromDay: "2027-01-14", toDay: "2027-01-13" })).toEqual([]);
  });
});
