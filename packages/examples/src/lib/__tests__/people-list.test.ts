import { describe, expect, test } from "bun:test";
import { checkOwnWeeks } from "../check-week";
import { mostTogetherAt } from "../floor-plan";
import { dayAt, openWeek, weekOf, withOwnHours, type Hours } from "../own-hours";
import { MAX_LISTED, changeList, isList, readPeopleList, type ListedItem, type PeopleList } from "../people-list";

const item = (name: string, more: Partial<ListedItem> = {}): ListedItem => ({ id: name.toLowerCase(), name, people: 1, priceCents: null, week: null, ...more });
const list = (...items: ListedItem[]): PeopleList => ({ kind: "list", items, turnoverMinutes: 0, revision: 1 });
const block = (start: string, end: string) => [{ start, end }];
const names = (outcome: ReturnType<typeof changeList>) => (outcome.ok ? outcome.value.map((i) => i.name) : outcome.error);

describe("a change of a list", () => {
  const two = [item("Ada", { priceCents: 4_000 }), item("Ben")];

  test("names only what it is about: the rest stays, also of the one that is changed", () => {
    const next = changeList(two, { change: [{ who: " ada ", week: { 1: block("09:00", "12:00") } }] });
    expect(next).toEqual({ ok: true, value: [{ ...item("Ada", { priceCents: 4_000 }), week: { 1: block("09:00", "12:00") } }, item("Ben")] });
  });

  test("an id is meant before a name, so somebody called like another's id is not mixed up", () => {
    expect(names(changeList([item("Ada"), { ...item("Ben"), id: "x" }, { ...item("x"), id: "y" }], { remove: ["x"] }))).toEqual(["Ada", "x"]);
  });

  test("two may swap names, and one that is new may take the name of one that goes", () => {
    expect(names(changeList(two, { change: [{ who: "Ada", name: "Ben" }, { who: "Ben", name: "Ada" }] }))).toEqual(["Ben", "Ada"]);
    expect(names(changeList(two, { remove: ["Ada"], add: [{ name: "Ada" }] }))).toEqual(["Ben", "Ada"]);
  });

  test("what cannot be is refused with what to do", () => {
    expect(names(changeList([], {}))).toBe("Add at least one person or room.");
    expect(names(changeList(two, { add: [{ name: "BEN" }] }))).toBe("Two are called BEN. Give each its own name.");
    expect(names(changeList(two, { change: [{ who: "Cleo" }] }))).toBe("There is no Cleo here, only Ada, Ben.");
    expect(names(changeList(two, { remove: ["Ada", "Ben"] }))).toContain("One has to stay");
    expect(names(changeList([], { add: Array.from({ length: MAX_LISTED + 1 }, (_, i) => ({ name: `Room ${i}` })) }))).toContain(`at most ${MAX_LISTED}`);
  });
});

describe("whose hours count", () => {
  const practice: Hours & { id: string } = {
    id: "practice",
    timezone: "UTC",
    week: { 1: block("09:00", "12:00") },
    floor: list(item("Ada", { week: { 1: block("11:00", "14:00"), 6: block("10:00", "12:00") } }), item("Ben")),
  };

  test("their own, or the calendar's", () => {
    expect(weekOf(practice, "ada")).toEqual({ 1: block("11:00", "14:00"), 6: block("10:00", "12:00") });
    expect(weekOf(practice, "ben")).toEqual(practice.week);
    expect(withOwnHours(practice.floor)).toBe(true);
    expect(withOwnHours(list(item("Ben")))).toBe(false);
  });

  test("the calendar is open when anybody is: what overlaps or touches is one block, a gap stays one", () => {
    expect(openWeek(practice)).toEqual({ 0: [], 1: block("09:00", "14:00"), 2: [], 3: [], 4: [], 5: [], 6: block("10:00", "12:00") });
    const split = { ...practice, floor: list(item("Ada", { week: { 1: [{ start: "07:00", end: "09:00" }, { start: "13:00", end: "14:00" }] } })) };
    expect(openWeek(split)[1]).toEqual([{ start: "07:00", end: "12:00" }, { start: "13:00", end: "14:00" }]);
  });

  test("a whole day is somebody's own day, and for the calendar everybody's: a night shift belongs to the day it began", () => {
    const night = { ...practice, floor: list(item("Nora", { week: { 1: block("22:00", "24:00"), 2: block("00:00", "06:00") } }), item("Ben")) };
    const at = (time: string) => Date.parse(`${time}:00Z`);
    expect(dayAt(night, "ben", "2036-01-07")).toEqual({ start: at("2036-01-07T00:00"), end: at("2036-01-08T00:00") });
    expect(dayAt(night, "nora", "2036-01-07")).toEqual({ start: at("2036-01-07T00:00"), end: at("2036-01-08T06:00") });
    expect(dayAt(night, "practice", "2036-01-07")).toEqual({ start: at("2036-01-07T00:00"), end: at("2036-01-08T06:00") });
  });

  test("wrong hours say whose they are", () => {
    expect(checkOwnWeeks([{ name: "Ada", week: { 1: block("12:00", "09:00") } }], 30)).toMatchObject({ ok: false, error: expect.stringContaining("Ada: ") });
    expect(checkOwnWeeks([{ name: "Ada", week: { 1: block("09:00", "09:15") } }], 30)).toMatchObject({ ok: false });
    // Never open would read as the calendar's hours in deltat, so it is not taken.
    expect(checkOwnWeeks([{ name: "Ben", week: {} }], 30)).toMatchObject({ ok: false, error: expect.stringContaining("Ben: ") });
    expect(checkOwnWeeks([{ name: "Ada", week: null }], 30).ok).toBe(true);
  });
});

test("a list is stored apart from a drawn plan, and one person takes one of them unless the owner says otherwise", () => {
  const stored = list(item("Ada"));
  expect(readPeopleList(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
  expect(readPeopleList({ width: 10, height: 10, items: [], marks: [], turnoverMinutes: 0, revision: 1 })).toBeNull();
  expect(isList(stored)).toBe(true);
  expect(mostTogetherAt({ rules: { mostTogether: null }, floor: stored })).toBe(1);
  expect(mostTogetherAt({ rules: { mostTogether: 2 }, floor: stored })).toBe(2);
});
