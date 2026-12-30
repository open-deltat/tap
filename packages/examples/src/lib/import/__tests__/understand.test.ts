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
const calendar = (entries: readonly SourceEntry[]): SourceReading => ({ kind: "calendar", entries, leftOut: { cancelled: 0, free: 0, noLength: 0 }, unreadable: [], zone: "UTC", name: "Studio" });
const list = (entries: readonly SourceEntry[]): SourceReading => ({ ...calendar(entries), kind: "table", headings: [], columns: { start: "Start", room: "Room" }, asks: [] });
const ready = async (reading: SourceReading, choices: Choices = {}, about = ABOUT) => {
  const u = await understand(reading, choices, about);
  if (!u.ok) throw new Error(u.error);
  if (u.value.state !== "ready") throw new Error("asks");
  return u.value;
};
const label = (by: LabelKind, value: string) => ({ labels: { [by]: value } });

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
    const rows = Array.from({ length: 37 }, (_, i) => entry(`t${i}`, MONDAY + 9 * HOUR, 2, { people: i === 0 ? 900 : 4, labels: { room: `${long} ${i}` } }));
    const { summary, layout } = await ready(list(rows));
    expect([summary.as, summary.capacity]).toEqual(["tables", 1]);
    expect(checkFloorPlan(planOf(layout.parts))).toMatchObject({ ok: true });
  });

  test("a full class is one calendar with places", async () => {
    const { summary } = await ready(calendar([1, 2, 3, 4].flatMap((n) => weeks([18], () => ({}), `p${n}`))));
    expect([summary.capacity, summary.doubled]).toEqual([4, []]);
  });
});

test("an address never becomes the name of a public page", async () => {
  const { layout } = await ready({ ...calendar(weeks([9])), name: "anna@example.com" });
  expect(layout.name).toBe("Bookings");
  expect(publicNames(["a@x.org", "b@x.org", "Room", "room"], 60)).toEqual(["Bookings", "Bookings 2", "Room", "room 2"]);
});

test("without any time zone, it is asked for", async () => {
  expect(await understand({ ...calendar(weeks([9])), zone: null }, {}, ABOUT)).toMatchObject({ ok: true, value: { state: "asks", asks: [{ ask: "zone" }] } });
});

test("more calendars than the account has room for are refused with a way out", async () => {
  const u = await understand(list(weeks([9, 10, 11], (_, h) => label("room", `Court ${h}`))), { as: "calendars" }, { ...ABOUT, calendarsLeft: 2 });
  expect(u).toMatchObject({ ok: false, error: expect.stringContaining("plan") });
});

test("the same entries in another order give the same bookings", async () => {
  const some = [entry("a", MONDAY, 2), entry("b", MONDAY + HOUR, 2), entry("c", MONDAY, 24, { wholeDay: true }), entry("a", MONDAY, 2)];
  const ground = { capacity: 1, turnover: 0, taken: [] };
  const spans = async (entries: readonly SourceEntry[]) => (await placeEntries(entries, ground)).bookings.map((b) => [b.entry.uid, b.start, b.end]);
  expect(await spans(some)).toEqual(await spans([...some].reverse()));
  expect(await spans(some)).toHaveLength(3);
});
