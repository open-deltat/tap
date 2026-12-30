import { describe, expect, test } from "bun:test";
import { checkFloorPlan } from "../../floor-plan";
import { DEFAULT_WEEK } from "../../my-calendars";
import type { SourceReading } from "../read-source";
import type { LabelKind, SourceEntry } from "../source";
import { placeEntries } from "../timeline";
import { planOf, publicNames, understand, type Choices } from "../understand";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A Monday, in winter time. */
const MONDAY = Date.parse("2027-01-04T00:00:00Z");
const ABOUT = { now: MONDAY - DAY, until: MONDAY + 365 * DAY, browserZone: null, calendarsLeft: 20 };

const entry = (uid: string, start: number, hours = 1, more: Partial<SourceEntry> = {}): SourceEntry => ({
  uid, start, end: start + hours * HOUR, wholeDay: false, unconfirmed: false, title: null, name: null, email: null, phone: null, people: null, labels: {}, ...more,
});
/** Four weeks, Monday to Friday, at these hours. */
const weeks = (hours: readonly number[], more: (day: number, hour: number) => Partial<SourceEntry> = () => ({}), name = "e") =>
  Array.from({ length: 28 }, (_, day) => day).filter((day) => day % 7 < 5).flatMap((day) => hours.map((hour) => entry(`${name}-${day}-${hour}`, MONDAY + day * DAY + hour * HOUR, 1, more(day, hour))));
const calendar = (entries: readonly SourceEntry[]): SourceReading => ({ kind: "calendar", entries, leftOut: { cancelled: [], free: [] }, unsure: [], unknownZones: [], zone: "UTC", name: "Studio" });
const list = (entries: readonly SourceEntry[]): SourceReading => ({ ...calendar(entries), kind: "table", headings: [], columns: { start: "Start", room: "Room" }, asks: [], readWith: {}, hasRooms: true });
const ready = async (reading: SourceReading, choices: Choices = {}, about = ABOUT) => {
  const u = await understand(reading, choices, about);
  if (!u.ok) throw new Error(u.error);
  if (u.value.state !== "ready") throw new Error("asks");
  return u.value;
};
const label = (by: LabelKind, ...values: string[]) => ({ labels: { [by]: values } });

describe("opening hours", () => {
  test("run from the first to the last usual booking, on the days that have any", async () => {
    const { summary } = await ready(calendar([...weeks([9, 12, 17]), entry("odd", MONDAY + 5 * DAY + 3 * HOUR)]));
    expect([summary.hours, summary.week]).toEqual(["bookings", Object.fromEntries([1, 2, 3, 4, 5].map((d) => [d, [{ start: "09:00", end: "18:00" }]]))]);
  });

  test("are by the clock there", async () => {
    const { summary } = await ready({ ...calendar(weeks([9, 16])), zone: "America/New_York" });
    expect(summary.week[1]).toEqual([{ start: "04:00", end: "12:00" }]);
  });

  test("are office hours, and said to be, when there is too little to go by", async () => {
    const { summary } = await ready(calendar([entry("a", MONDAY + 3 * HOUR)]));
    expect([summary.hours, summary.week]).toEqual(["too few bookings", DEFAULT_WEEK]);
  });
});

describe("one calendar or several", () => {
  test("a column of rooms means several", async () => {
    const { summary } = await ready(list(weeks([9, 10], (_, h) => label("room", `Court ${h - 8}`))));
    expect([summary.by, summary.as, summary.parts.map((p) => p.name)]).toEqual(["room", "calendars", ["Court 1", "Court 2"]]);
  });

  test("somebody's calendars for work and for home stay one, so that each blocks the other", async () => {
    const { summary } = await ready(calendar([...weeks([9], () => label("calendar", "Work"), "w"), ...weeks([18], () => label("calendar", "Home"), "h")]));
    expect([summary.by, summary.ways]).toEqual([null, [{ by: "calendar", parts: 2 }]]);
  });

  test("two people who are busy at the same time are two", async () => {
    const both = [...weeks([9, 10], () => label("staff", "Mia"), "m"), ...weeks([9, 10], () => label("staff", "Tom"), "t")];
    const { summary } = await ready(calendar(both));
    expect([summary.by, summary.capacity]).toEqual(["staff", 1]);
  });

  test("the places somebody's appointments are at are not rooms", async () => {
    expect((await ready(calendar(weeks([9, 11], (d) => label("place", `Address ${d % 3}`))))).summary.by).toBeNull();
  });

  test("tables become a plan that the editor accepts, whatever they are called", async () => {
    const long = "Table by the window with the very good view";
    const rows = Array.from({ length: 37 }, (_, i) => entry(`t${i}`, MONDAY + 9 * HOUR, 2, { people: i === 0 ? 900 : 4, ...label("room", `${long} ${i}`) }));
    const { summary, layout } = await ready(list(rows));
    expect([summary.as, summary.capacity]).toEqual(["tables", 1]);
    expect(checkFloorPlan(planOf(layout.parts))).toMatchObject({ ok: true });
  });
});

describe("bookings at the same time", () => {
  const twice = [entry("a", MONDAY + 9 * HOUR, 1, { name: "Anna" }), entry("b", MONDAY + 9 * HOUR, 1, { name: "Ben" })];

  test("are shown with name and time, and more places are never assumed", async () => {
    const { summary } = await ready(calendar(twice));
    expect([summary.capacity, summary.most, summary.overlaps]).toEqual([1, 2, { count: 1, lines: [{ when: "Mon, 4 Jan 2027 at 09:00", what: "Ben", in: null, note: null }] }]);
  });

  test("are no longer in question once the owner says how many fit", async () => {
    expect((await ready(calendar(twice), { capacity: 2 })).summary.overlaps.count).toBe(0);
  });
});

describe("one booking of several rooms", () => {
  const courts = (cell: string) => list([...weeks([9], () => label("room", "Court 1"), "a"), ...weeks([11], () => label("room", "Court 2"), "b"), entry("both", MONDAY + 15 * HOUR, 1, { name: "Match", ...label("room", cell) })]);
  const has = async (reading: SourceReading, choices?: Choices) => {
    const { layout } = await ready(reading, choices);
    return layout.parts.filter((p) => p.entries.some((e) => e.uid === "both")).map((p) => p.name);
  };

  test.each(["Court 1, Court 2", "Court 1 + Court 2", "Court 1 & 2", "Courts 1 and 2", "Court 1/Court 2"])("%s takes both", async (cell) => {
    expect(await has(courts(cell))).toEqual(["Court 1", "Court 2"]);
  });

  test("a cell that could also be one room's name is asked about, and either answer is used", async () => {
    const cell = "Court 1, upstairs";
    expect(await understand(courts(cell), {}, ABOUT)).toMatchObject({ ok: true, value: { state: "asks", asks: [{ ask: "rooms", cells: [{ cell, parts: ["Court 1", "upstairs"] }] }] } });
    expect(await has(courts(cell), { together: { [cell]: "one" } })).toEqual([cell]);
    expect(await has(courts(cell), { together: { [cell]: "several" } })).toEqual(["Court 1", "upstairs"]);
  });
});

describe("what the owner has to see", () => {
  test("whatever was not surely understood has its name, its time and the reason, and what is not copied comes first", async () => {
    const unsure = [{ what: "Ben", at: MONDAY + 9 * HOUR, problem: "is a request", copied: true }, { what: "Anna", at: MONDAY + 33 * HOUR, problem: "has no end", copied: false }];
    const { summary } = await ready({ ...calendar(weeks([9])), unsure });
    expect(summary.unsure).toEqual({
      count: 2,
      lines: [
        { when: "Tue, 5 Jan 2027 at 09:00", what: "Anna", in: null, note: "has no end. Not copied" },
        { when: "Mon, 4 Jan 2027 at 09:00", what: "Ben", in: null, note: "is a request" },
      ],
    });
  });

  test("a time zone nobody can place is asked about before anything is made", async () => {
    expect(await understand({ ...calendar(weeks([9])), unknownZones: ["IST"] }, {}, ABOUT)).toMatchObject({ ok: true, value: { state: "asks", asks: [{ ask: "zones", names: ["IST"] }] } });
  });

  test("without any time zone, it is asked for", async () => {
    expect(await understand({ ...calendar(weeks([9])), zone: null }, {}, ABOUT)).toMatchObject({ ok: true, value: { state: "asks", asks: [{ ask: "zone" }] } });
  });
});

test("an address never becomes the name of a public page", async () => {
  const { layout } = await ready({ ...calendar(weeks([9])), name: "anna@example.com" });
  expect(layout.name).toBe("Bookings");
  expect(publicNames(["a@x.org", "b@x.org", "Room", "room"], 60)).toEqual(["Bookings", "Bookings 2", "Room", "room 2"]);
});

test("more calendars than the account has room for are refused with a way out", async () => {
  const u = await understand(list(weeks([9, 10, 11], (_, h) => label("room", `Court ${h}`))), { as: "calendars" }, { ...ABOUT, calendarsLeft: 2 });
  expect(u).toMatchObject({ ok: false, error: expect.stringContaining("plan") });
});

test("the same entries in another order give the same bookings", async () => {
  const some = [entry("a", MONDAY, 2), entry("b", MONDAY + HOUR, 2), entry("c", MONDAY, 24, { wholeDay: true })];
  const ground = { capacity: 1, turnover: 0, taken: [] };
  const spans = async (entries: readonly SourceEntry[]) => (await placeEntries(entries, ground)).bookings.map((b) => [b.entry.uid, b.start, b.end]);
  expect(await spans(some)).toEqual(await spans([...some].reverse()));
  expect(await spans(some)).toHaveLength(3);
});
