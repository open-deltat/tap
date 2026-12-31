import { describe, expect, test } from "bun:test";
import { weekProblem, weekToRanges, type WeekHours } from "../../examples/builder/schedule";
import { addRange, canBeAllDay, clockOf, closeAt, closingTimes, copyDay, hoursOf, openAt, openingTimes, openLikeOthers, readWeek, removeRange, writeWeek, type DayHours } from "../day-hours";

const at = (clock: string, nextDay = false) => {
  const [h = 0, m = 0] = clock.split(":").map(Number);
  return h * 60 + m + (nextDay ? 1440 : 0);
};
const CLOSED: WeekHours = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
const week = (days: WeekHours): WeekHours => ({ ...CLOSED, ...days });
const say = (days: DayHours, dow: number) => hoursOf(days, dow).map((h) => `${clockOf(h.from)} to ${clockOf(h.to)}`);
const [SUN, MON, TUE, FRI, SAT] = [0, 1, 2, 5, 6] as const;

describe("a night past midnight", () => {
  const bar = week({ 5: [{ start: "18:00", end: "24:00" }], 6: [{ start: "00:00", end: "02:00" }, { start: "18:00", end: "24:00" }], 0: [{ start: "00:00", end: "03:00" }] });

  test("is one range on the day it begins, and is written as it was read", () => {
    const days = readWeek(bar);
    expect([say(days, FRI), say(days, SAT), say(days, SUN)]).toEqual([["18:00 to 02:00"], ["18:00 to 03:00"], []]);
    expect(writeWeek(days)).toEqual(bar);
    expect(weekProblem(writeWeek(days))).toBeNull();
  });

  test("the week goes round, from Sunday to Monday", () => {
    const days = readWeek(week({ 0: [{ start: "20:00", end: "24:00" }], 1: [{ start: "00:00", end: "01:00" }] }));
    expect([say(days, SUN), say(days, MON)]).toEqual([["20:00 to 01:00"], []]);
  });

  test("a place that is always open stays seven whole days", () => {
    const always = week(Object.fromEntries(Object.keys(CLOSED).map((d) => [d, [{ start: "00:00", end: "24:00" }]])));
    expect(say(readWeek(always), MON)).toEqual(["00:00 to 24:00"]);
    expect(writeWeek(readWeek(always))).toEqual(always);
  });

  test("a day that opens at midnight and goes on into the afternoon is not the night before", () => {
    const days = readWeek(week({ 5: [{ start: "18:00", end: "24:00" }], 6: [{ start: "00:00", end: "15:00" }] }));
    expect([say(days, FRI), say(days, SAT)]).toEqual([["18:00 to 24:00"], ["00:00 to 15:00"]]);
  });

  test("written in one piece, as weeks were before that was refused, it is read as meant and saved as two", () => {
    const days = readWeek(week({ 5: [{ start: "22:00", end: "04:00" }] }));
    expect(say(days, FRI)).toEqual(["22:00 to 04:00"]);
    expect(weekToRanges(writeWeek(days))).toEqual([{ dow: 5, startTime: "22:00", endTime: "24:00" }, { dow: 6, startTime: "00:00", endTime: "04:00" }]);
  });
});

describe("what can be picked", () => {
  const days = readWeek(week({ 1: [{ start: "09:00", end: "12:00" }, { start: "13:00", end: "17:00" }], 2: [{ start: "06:00", end: "10:00" }] }));

  test("a range stays between the ones around it", () => {
    expect([openingTimes(days, MON, 0)[0], openingTimes(days, MON, 0).at(-1)]).toEqual([0, at("12:45")]);
    expect([openingTimes(days, MON, 1)[0], openingTimes(days, MON, 1).at(-1)]).toEqual([at("12:00"), at("23:45")]);
    expect([closingTimes(days, MON, 0)[0], closingTimes(days, MON, 0).at(-1)]).toEqual([at("09:15"), at("13:00")]);
  });

  test("the last one can close after midnight, until the next day opens", () => {
    expect(closingTimes(days, MON, 1).at(-1)).toBe(at("06:00", true));
    expect(closingTimes(days, TUE, 0).at(-1)).toBe(at("05:45", true));
  });

  test("never open for more than a day, and not before last night has closed", () => {
    const early = readWeek(week({ 5: [{ start: "00:00", end: "10:00" }] }));
    expect([closingTimes(early, FRI, 0).at(-1), canBeAllDay(early, FRI)]).toEqual([1440, true]);
    const night = readWeek(week({ 5: [{ start: "18:00", end: "24:00" }], 6: [{ start: "00:00", end: "02:00" }, { start: "12:00", end: "20:00" }] }));
    expect([openingTimes(night, SAT, 0)[0], canBeAllDay(night, SAT)]).toEqual([at("02:00"), false]);
  });

  test("eleven to eleven is not a time to be open", () => {
    const late = readWeek(week({ 1: [{ start: "11:00", end: "20:00" }] }));
    expect(closingTimes(late, MON, 0).at(-1)).toBe(at("10:45", true));
  });

  test("a time an agent set to the minute is offered as well", () => {
    const odd = readWeek(week({ 1: [{ start: "08:10", end: "16:50" }] }));
    expect(openingTimes(odd, MON, 0)).toContain(at("08:10"));
    expect(closingTimes(odd, MON, 0)).toContain(at("16:50"));
    expect(closingTimes(odd, MON, 0)[0]).toBe(at("08:15"));
  });
});

describe("changing a day", () => {
  const office = readWeek(week({ 1: [{ start: "09:00", end: "17:00" }] }));

  test("opening after closing time keeps how long it is open", () => {
    expect(say(openAt(office, MON, 0, at("10:00")), MON)).toEqual(["10:00 to 17:00"]);
    expect(say(openAt(office, MON, 0, at("18:00")), MON)).toEqual(["18:00 to 02:00"]);
  });

  test("but not into the range after it", () => {
    const two = closeAt(readWeek(week({ 1: [{ start: "08:00", end: "12:00" }, { start: "14:00", end: "18:00" }] })), MON, 0, at("11:00"));
    expect(say(openAt(two, MON, 0, at("12:00")), MON)).toEqual(["12:00 to 14:00", "14:00 to 18:00"]);
  });

  test("another range is a break in a long day, and an hour more on a short one", () => {
    const split = addRange(office, MON);
    expect(split && [say(split.days, MON), split.adds]).toEqual([["09:00 to 12:00", "13:00 to 17:00"], "break"]);
    const short = addRange(readWeek(week({ 1: [{ start: "09:00", end: "10:00" }] })), MON);
    expect(short && [say(short.days, MON), short.adds]).toEqual([["09:00 to 10:00", "11:00 to 12:00"], "hours"]);
    expect(addRange(readWeek(week({ 1: [{ start: "22:00", end: "24:00" }] })), MON)).toBeNull();
    expect(split && say(removeRange(split.days, MON, 1), MON)).toEqual(["09:00 to 12:00"]);
  });

  test("a closed day opens like the open day before it", () => {
    expect(openLikeOthers(office, SAT)).toEqual(hoursOf(office, MON));
    expect(openLikeOthers(readWeek(CLOSED), SAT)).toEqual([{ from: at("09:00"), to: at("17:00") }]);
  });

  test("copied hours replace what was there, and what then overlaps is one", () => {
    const days = readWeek(week({ 5: [{ start: "18:00", end: "24:00" }], 6: [{ start: "00:00", end: "04:00" }], 1: [{ start: "02:00", end: "10:00" }] }));
    const copied = copyDay(days, FRI, [SAT, SUN]);
    expect([FRI, SAT, SUN, MON].map((d) => say(copied, d))).toEqual([["18:00 to 04:00"], ["18:00 to 04:00"], ["18:00 to 10:00"], []]);
    expect(weekProblem(writeWeek(copied))).toBeNull();
  });
});
