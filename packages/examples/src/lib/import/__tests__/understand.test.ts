import { describe, expect, test } from "bun:test";
import { checkFloorPlan } from "../../floor-plan";
import { DEFAULT_WEEK } from "../../my-calendars";
import type { SourceReading } from "../read-source";
import { tellRooms } from "../rooms";
import type { FreeEntry, LabelKind, SourceEntry } from "../source";
import { placeEntries } from "../timeline";
import { publicNames, understand, type Choices, type Layout } from "../understand";
import { grouped, notBlocked, notCopied } from "../unsure";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A Monday, in winter time. */
const MONDAY = Date.parse("2027-01-04T00:00:00Z");
const ABOUT = { now: MONDAY - DAY, until: "2028-01-03", browserZone: null, calendarsLeft: 20 };

const entry = (uid: string, start: number, hours = 1, more: Partial<SourceEntry> = {}): SourceEntry => ({
  uid, start, end: start + hours * HOUR, wholeDay: false, series: false, unconfirmed: false, title: null, name: null, email: null, phone: null, people: null, labels: {}, ...more,
});
/** Four weeks, Monday to Friday, at these hours. */
const weeks = (hours: readonly number[], more: (day: number, hour: number) => Partial<SourceEntry> = () => ({}), name = "e") =>
  Array.from({ length: 28 }, (_, day) => day).filter((day) => day % 7 < 5).flatMap((day) => hours.map((hour) => entry(`${name}-${day}-${hour}`, MONDAY + day * DAY + hour * HOUR, 1, more(day, hour))));
const calendar = (entries: readonly SourceEntry[]): SourceReading => ({ kind: "calendar", entries, free: [], leftOut: { cancelled: [], over: [] }, unsure: [], notUsed: [], unknownZones: [], zone: "UTC", name: "Studio" });
const list = (entries: readonly SourceEntry[]): SourceReading => ({ ...calendar(entries), kind: "table" });
const ready = async (reading: SourceReading, choices: Choices = {}, about = ABOUT) => {
  const u = await understand(reading, choices, about);
  if (!u.ok) throw new Error(u.error);
  if (u.value.state !== "ready") throw new Error("asks");
  return u.value;
};
const partsOf = (layout: Layout) => layout.calendars.flatMap((c) => c.parts);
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

  test.each([["calendar", "Work", "Home"], ["room", "Raum Elbe", "Raum Spree"]] as const)("whether two of a %s that never overlap can be booked by themselves is asked, and either answer is used", async (by, one, other) => {
    const reading = calendar([...weeks([9], () => label(by, one), "w"), ...weeks([18], () => label(by, other), "h")]);
    expect(await understand(reading, {}, ABOUT)).toMatchObject({ ok: true, value: { state: "asks", asks: [{ ask: "split", ways: [{ by, names: [one, other].sort() }] }] } });
    expect((await ready(reading, { splitBy: null })).summary).toMatchObject({ by: null, ways: [{ by, parts: 2, without: 0 }] });
    expect((await ready(reading, { splitBy: by })).summary).toMatchObject({ by, overlaps: { count: 0 } });
  });

  test("a booking that names no room gets one that is free, or the one its owner picks", async () => {
    const reading = calendar([...weeks([9], () => label("room", "Court 1"), "a"), ...weeks([11], () => label("room", "Court 2"), "b"), entry("n", MONDAY + 9 * HOUR), ...[0, 1].map((w) => entry("s", MONDAY + (w * 7 * 24 + 15) * HOUR, 1, { series: true }))]);
    const { summary, layout } = await ready(reading, { splitBy: "room" });
    expect(summary.withoutPart.lines.map((l) => [l.goesTo, l.note])).toEqual([["Court 2", null], ["Court 1", "the first of 2 dates"]]);
    expect(layout.guessed).toHaveLength(3);
    const [, weekly] = summary.withoutPart.lines;
    const picked = await ready(reading, { splitBy: "room", roomFor: { [weekly?.id ?? ""]: "Court 2" } });
    expect(picked.summary.withoutPart.lines.map((l) => l.goesTo)).toEqual(["Court 2", "Court 2"]);
    expect(picked.layout.guessed).toHaveLength(1);
  });

  test("where only two bookings name a room, it is one calendar, and how many name none is said", async () => {
    const { summary } = await ready(calendar([...weeks([9, 9]), entry("a", MONDAY, 1, label("room", "Court 1")), entry("b", MONDAY, 1, label("room", "Court 2"))]));
    expect([summary.by, summary.bookings, summary.ways]).toEqual([null, 42, [{ by: "room", parts: 2, without: 40 }]]);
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
    expect(checkFloorPlan(layout.calendars[0]?.input.floor)).toMatchObject({ ok: true });
  });
});

describe("bookings at the same time", () => {
  const twice = [entry("a", MONDAY + 9 * HOUR, 1, { name: "Anna" }), entry("b", MONDAY + 9 * HOUR, 1, { name: "Ben" })];

  test("are shown with name and time, and more places are never assumed", async () => {
    const { summary } = await ready(calendar(twice));
    expect([summary.capacity, summary.most, summary.overlaps]).toEqual([1, 2, { count: 1, lines: [{ when: "Mon, 4 Jan 2027, 09:00 to 10:00", what: "Ben", in: null, note: null }] }]);
  });

  test("are no longer in question once the owner says how many fit", async () => {
    expect((await ready(calendar(twice), { capacity: 2 })).summary.overlaps.count).toBe(0);
  });
});

describe("one booking of several rooms", () => {
  const courts = (cell: string) => calendar([...weeks([9], () => label("room", "Court 1"), "a"), ...weeks([11], () => label("room", "Court 2"), "b"), entry("both", MONDAY + 15 * HOUR, 1, { name: "Match", ...label("room", cell) })]);
  const has = async (reading: SourceReading, choices?: Choices) => {
    const { layout } = await ready(reading, { splitBy: "room", ...choices });
    return partsOf(layout).filter((p) => p.entries.some((e) => e.uid === "both")).map((p) => p.name);
  };

  test.each(["Court 1, Court 2", "Court 1 + Court 2", "Court 1 & 2", "Courts 1 and 2", "Court 1/Court 2"])("%s takes both", async (cell) => {
    expect(await has(courts(cell))).toEqual(["Court 1", "Court 2"]);
  });

  test("a cell that could also be one room's name is asked about, and either answer is used", async () => {
    const cell = "Court 1, upstairs";
    expect(await understand(courts(cell), { splitBy: "room" }, ABOUT)).toMatchObject({ ok: true, value: { state: "asks", asks: [{ ask: "rooms", cells: [{ cell, offers: [["Court 1", "upstairs"]] }] }] } });
    expect(await has(courts(cell), { together: { [cell]: "one" } })).toEqual([cell]);
    expect(await has(courts(cell), { together: { [cell]: ["Court 1"] } })).toEqual(["Court 1"]);
  });

  const four = (cell: string) => [...["Court 1", "Court 2", "Court 3", "Court 4 (indoor)"].map((c) => entry(c, MONDAY + 9 * HOUR, 1, label("room", c))), entry("x", MONDAY + 15 * HOUR, 1, label("room", cell))];
  const told = (cell: string, together = {}) => tellRooms(four(cell), "room", { together });
  test.each([
    ["Courts 1-3", ["Court 1", "Court 2", "Court 3"]],
    ["Court 1 - Court 3", ["Court 1", "Court 2", "Court 3"]],
    ["Courts 1 to 3", ["Court 1", "Court 2", "Court 3"]],
    ["Courts 1 bis 3", ["Court 1", "Court 2", "Court 3"]],
    ["1-3", ["Court 1", "Court 2", "Court 3"]],
    ["Courts 1-2, 4", ["Court 1", "Court 2", "Court 4 (indoor)"]],
    ["All courts", ["Court 1", "Court 2", "Court 3", "Court 4 (indoor)"]],
    ["Court 1 (members)", ["Court 1"]],
  ])("%s is offered as the courts it names, and is no court of its own", (cell, offer) => {
    expect(told(cell).unclear.map((u) => [u.cell, u.offers[0]])).toEqual([[cell, offer]]);
    expect(told(cell, { [cell]: offer }).entries.at(-1)?.labels.room).toEqual(offer);
  });

  test.each(["1+2", "1, 2", "1/2", "1 & 2", "1 and 2", "1;2", "C1, C2", "Ct 1 + Ct 2"])("%s is offered as Court 1 and Court 2, wherever it stands", (cell) => {
    for (const kind of ["room", "place"] as const) {
      const cells = ["Court 1", "Court 2", "Court 3", cell].map((c) => entry(c, MONDAY, 1, label(kind, c)));
      expect(tellRooms(cells, kind, { together: {} }).unclear).toEqual([{ cell, offers: [["Court 1", "Court 2"]] }]);
    }
  });

  test("a list of things that are named nowhere else is asked about too, and an address is not", () => {
    const asked = (cell: string, kind: "room" | "place" | "staff" | "calendar") => tellRooms(["Studio", cell].map((c) => entry(c, MONDAY, 1, label(kind, c))), kind, { together: {} }).unclear.map((u) => u.offers);
    expect(asked("Meeting room, 2nd floor", "room")).toEqual([[["Meeting room", "2nd floor"]]]);
    expect(asked("Gym + Pool", "place")).toEqual([[["Gym", "Pool"]]]);
    expect(asked("Anna & Ben", "staff")).toEqual([[["Anna", "Ben"]]]);
    for (const [cell, kind] of [["Hauptstr. 12, Berlin", "place"], ["https://meet.example/a/1", "place"], ["Muster, Anna", "staff"], ["Work & family", "calendar"]] as const) expect(asked(cell, kind)).toEqual([]);
    expect(tellRooms([entry("x", MONDAY, 1, label("room", "Gym + Pool"))], "room", { together: {} }).unclear).toEqual([]);
  });

  test.each(["egal", "any", "TBC", "-", "wer frei ist"])("%s names no room, which is asked as well", (cell) => {
    expect(told(cell).unclear).toEqual([{ cell, offers: [] }]);
    expect(told(cell, { [cell]: "any" }).entries.at(-1)?.labels.room).toBeUndefined();
  });

  test("the whole building in a calendar file is every hall, and is asked about", () => {
    const halls = ["Main Hall", "Kitchen", "Whole building"].map((place) => entry(place, MONDAY, 1, label("place", place)));
    expect(tellRooms(halls, "place", { together: {} }).unclear).toEqual([{ cell: "Whole building", offers: [["Kitchen", "Main Hall"]] }]);
  });

  test("all rooms are asked about last, and then have those that are only named beside another", () => {
    const halls = ["Main Hall", "Main Hall, Kitchen", "Whole building"].map((place) => entry(place, MONDAY, 1, label("place", place)));
    const cellsOf = (together: Record<string, string[]>) => tellRooms(halls, "place", { together }).unclear;
    expect(cellsOf({}).map((c) => c.cell)).toEqual(["Main Hall, Kitchen"]);
    expect(cellsOf({ "Main Hall, Kitchen": ["Main Hall", "Kitchen"] })).toEqual([{ cell: "Whole building", offers: [["Kitchen", "Main Hall"]] }]);
  });

  test("Room 1-02 is a room, and nothing is asked about the names of rooms", () => {
    const names = ["Room 1-02", "Room 1-03", "Meeting room", "Pilates 1", "Studio B"];
    expect(tellRooms(names.map((n) => entry(n, MONDAY, 1, label("room", n))), "room", { together: {} }).unclear).toEqual([]);
  });
});

describe("an entry in one calendar that names another one that comes over", () => {
  const on = (court: string, uid: string, day: number, more: SourceEntry["labels"] = {}) => entry(uid, MONDAY + day * DAY + 9 * HOUR, 1, { title: `Entry ${uid}`, labels: { calendar: [court], ...more } });
  const both = (cup: SourceEntry, ...others: SourceEntry[]) => calendar([on("Court 1", "a", 0), on("Court 2", "b", 0), cup, ...others]);
  const placesOf = async (reading: SourceReading, choices: Choices = {}) => partsOf((await ready(reading, { splitBy: "calendar", ...choices })).layout).map((p) => [p.name, p.entries.filter((e) => e.title === "Entry cup").length]);

  test.each([
    ["as its rooms", { room: ["Court 1", "Court 2"] }],
    ["as its place", { place: ["Court 1 + Court 2"] }],
    ["by the other one's name alone", { room: ["court 2"] }],
  ])("%s takes both", async (_, more) => {
    expect(await placesOf(both(on("Court 1", "cup", 3, more)))).toEqual([["Court 1", 1], ["Court 2", 1]]);
  });

  test("and is there as well, under the same UID or another one, is taken once in each", async () => {
    const cup = on("Court 1", "cup", 3, { room: ["Court 1", "Court 2"] });
    const there = { ...cup, labels: { ...cup.labels, calendar: ["Court 2"] } };
    for (const uid of ["cup", "other"]) expect(await placesOf(both(cup, { ...there, uid }))).toEqual([["Court 1", 1], ["Court 2", 1]]);
  });

  test("a name that could mean the other one is asked about, and either answer is used", async () => {
    const cell = "Court 2, club house";
    const reading = both(on("Court 1", "cup", 3, { place: [cell] }));
    expect(await understand(reading, { splitBy: "calendar" }, ABOUT)).toMatchObject({ ok: true, value: { state: "asks", asks: [{ ask: "other_rooms", by: "calendar", cells: [{ cell, offers: [["Court 2"]] }] }] } });
    expect(await placesOf(reading, { together: { [cell]: ["Court 2"] } })).toEqual([["Court 1", 1], ["Court 2", 1]]);
    expect(await placesOf(reading, { together: { [cell]: "any" } })).toEqual([["Court 1", 1], ["Court 2", 0]]);
  });

  test.each(["both", "All courts"])("%s is asked about, with every one of them on offer", async (cell) => {
    const u = await understand(both(on("Court 1", "cup", 3, { place: [cell] })), { splitBy: "calendar" }, ABOUT);
    expect(u).toMatchObject({ value: { asks: [{ ask: "other_rooms", cells: [{ cell, offers: [["Court 1", "Court 2"]] }] }] } });
  });

  test.each(["12 High Street, London", "All Saints Church, 4 High Street", "Court 1", "Projector", "TBC"])("%s is no other calendar, and nothing is asked", async (cell) => {
    expect(await placesOf(both(on("Court 1", "cup", 3, { place: [cell] })))).toEqual([["Court 1", 1], ["Court 2", 0]]);
  });
});

describe("whole days marked as free", () => {
  const day = (id: string, start: number, days: number): FreeEntry => {
    const closed = entry(id, start, days * 24, { wholeDay: true, title: id });
    return { id, what: id, at: closed, room: null, days: [closed] };
  };
  const timed: FreeEntry = { id: "t", what: "Focus time", at: { start: MONDAY + 9 * HOUR, end: MONDAY + 10 * HOUR, wholeDay: false }, room: null, days: [] };
  const reading: SourceReading = { ...calendar(weeks([9])), free: [day("Birthday", MONDAY + 7 * DAY, 1), timed, day("Holiday", MONDAY + 14 * DAY, 4)] };

  test("are asked about by name before anything is made, and none is decided by itself", async () => {
    for (const freeDays of [undefined, { Birthday: "open" as const }]) {
      expect(await understand(reading, { freeDays }, ABOUT)).toMatchObject({
        ok: true,
        value: { state: "asks", asks: [{ ask: "free_days", days: [{ id: "Birthday", when: "Mon 11 Jan 2027, whole day" }, { id: "Holiday", what: "Holiday", when: "Mon 18 Jan to Thu 21 Jan 2027, whole days" }] }] },
      });
    }
  });

  test("close those days where the owner says so, also when other whole days are left out", async () => {
    const { summary, layout } = await ready(reading, { freeDays: { Birthday: "open", Holiday: "close" }, wholeDays: "leave out" });
    expect(partsOf(layout)[0]?.entries.filter((e) => e.wholeDay).map((e) => e.uid)).toEqual(["Holiday"]);
    expect(summary.free.map((f) => [f.what, f.choice])).toEqual([["Focus time", null], ["Birthday", "open"], ["Holiday", "close"]]);
    // The two were decided one by one. The time of day that is free here was not.
    expect(notBlocked(summary.unsure.lines, summary.free)).toBe(1);
  });
});

describe("how far ahead repeating bookings are copied", () => {
  /** One a week for a year, each student at another hour of the year. */
  const students = (n: number) => calendar(Array.from({ length: n * 52 }, (_, i) => entry(`s${i % n}`, MONDAY + Math.floor(i / n) * 7 * DAY + (i % n) * HOUR, 1, { series: true })));

  test("is asked where a year of them is too much, with the last day that fits", async () => {
    const u = await understand(students(100), {}, ABOUT);
    if (!u.ok || u.value.state !== "asks") throw new Error("no question");
    const [ask] = u.value.asks;
    if (ask?.ask !== "until") throw new Error("another question");
    expect(ask).toMatchObject({ bookings: 5_200, most: 5_000 });
    const { summary } = await ready(students(100), { until: ask.latest.date });
    expect([summary.bookings <= 5_000, summary.bookings > 4_900, summary.until]).toEqual([true, true, ask.latest]);
  });

  test("is up to the owner, and leaves single ones alone", async () => {
    const one = entry("single", MONDAY + 300 * DAY);
    const { summary } = await ready({ ...students(2), entries: [...students(2).entries, one] }, { until: "2027-01-31" });
    expect([summary.repeating, summary.bookings, summary.until?.says]).toEqual([8, 9, "Sun, 31 Jan 2027"]);
  });
});

describe("what the owner has to see", () => {
  test("whatever was not surely understood has its name, its time and the reason, and what is not copied comes first", async () => {
    const unsure = [
      { what: "Ben", at: { start: MONDAY + 9 * HOUR, end: MONDAY + 10 * HOUR, wholeDay: false }, problem: "is a request", said: null, copied: true, room: null },
      { what: "Anna", at: { start: MONDAY + 33 * HOUR, end: null, wholeDay: false }, problem: "has an end we cannot read", said: "later", copied: false, room: "Court 1" },
    ];
    const { summary } = await ready({ ...calendar(weeks([9])), unsure });
    expect(summary.unsure).toEqual({
      count: 2,
      lines: [
        { when: "Tue, 5 Jan 2027, 09:00", what: "Anna", in: "Court 1", note: "“later”", reason: "has an end we cannot read", copied: false, day: "Tue, 5 Jan 2027" },
        { when: "Mon, 4 Jan 2027, 09:00 to 10:00", what: "Ben", in: null, note: null, reason: "is a request", copied: true, day: "Mon, 4 Jan 2027" },
      ],
    });
  });

  test("a thousand of them are all there, and grouped by reason, then by room and day", async () => {
    const unsure = Array.from({ length: 1_000 }, (_, i) => ({ what: `Guest ${i}`, at: { start: MONDAY + (i % 10) * DAY, end: null, wholeDay: false }, problem: "has no end", said: null, copied: false, room: `Court ${(i % 2) + 1}` }));
    const { summary } = await ready({ ...calendar(weeks([9])), unsure });
    expect([summary.unsure.lines.length, notCopied(summary.unsure.lines)]).toEqual([1_000, 1_000]);
    expect(grouped(summary.unsure.lines)).toMatchObject([{ reason: "has no end", copied: false, count: 1_000, places: expect.arrayContaining([{ in: "Court 1", day: "Mon, 4 Jan 2027", count: 100 }]) }]);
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
