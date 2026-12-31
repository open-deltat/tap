/**
 * Live-server suite for bringing an old calendar over (lib/import). The promise it tests is the one an
 * owner cares about: a time that was taken in the old calendar can never be sold here, however the
 * old calendar looks, how often it is brought over and where the import is cut off.
 *
 * Gated on DELTAT_INTEGRATION_PORT like the suites beside it:
 *   DELTAT_INTEGRATION_PORT=5445 DELTAT_INTEGRATION_PASSWORD=verify \
 *     bun test packages/examples/integration/import.integration.test.ts
 */
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DeltaT } from "@open-deltat/client";
import { GONE, NOT_OPEN_YET, commitHold, holdSlot, holdTogether, openTime, releaseHold } from "../src/lib/bookable-service";
import { DetailsFull, openBookingDetailsStore } from "../src/lib/booking-details";
import { createBookingPassService } from "../src/lib/booking-pass-service";
import { openBookingPassStore } from "../src/lib/booking-passes";
import { DEFAULT_RULES, type BookingRulesInput } from "../src/lib/booking-rules";
import { searchCalendars, type SearchQuery } from "../src/lib/calendar-search";
import { openCancelling } from "../src/lib/cancelling";
import { closedTimes, closeForOnce } from "../src/lib/closed-times";
import { createDirectBookings } from "../src/lib/direct-booking";
import { noGuestMail, type GuestMail, type GuestNote } from "../src/lib/guest-mail";
import { createHoldBudget } from "../src/lib/hold-budget";
import { createImportService, type ImportDeps, type Look, type Source } from "../src/lib/import/import-service";
import { openImports } from "../src/lib/import/imports";
import { createStillTaken } from "../src/lib/import/still-taken";
import { openUnderway } from "../src/lib/import/underway";
import { MAX_BOOKINGS, type Choices, type Listed } from "../src/lib/import/understand";
import type { Read } from "../src/lib/import/source";
import { notBlocked } from "../src/lib/import/unsure";
import { createMeetingService } from "../src/lib/meeting-request-service";
import { openMeetingRequestStore } from "../src/lib/meeting-requests";
import { createMyCalendars } from "../src/lib/my-calendars";
import { listMyBookings } from "../src/lib/my-bookings";
import { listingsDocument, openSigningKey } from "../src/lib/network-publish";
import type { PublicFetch } from "../src/lib/public-fetch";
import { openOpenHolds } from "../src/lib/open-holds";
import { cancelOwnedBooking, deleteOwnedCalendar, getOwnedCalendar, rollOpenHours, saveAvailability, setOwnedBookingRules, setOwnedCalendarShape } from "../src/lib/owned-calendar-service";
import { readPlaceDay } from "../src/lib/place-service";
import { openBookableRegistry, resourceIdsOf } from "../src/lib/public-bookables";
import { createRateLimiter } from "../src/lib/rate-limit";
import { rowsOnDisk, textOnDisk } from "../src/lib/__tests__/database-fixtures";
import { noPayments } from "../src/lib/__tests__/meeting-fixtures";

const PORT_ENV = process.env.DELTAT_INTEGRATION_PORT;
const enabled = PORT_ENV !== undefined && PORT_ENV !== "";
const scratchDir = enabled ? mkdtempSync(join(tmpdir(), "tap-import-it-")) : "";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const OWNER = "https://issuer.test#owner";
const OTHER = "https://issuer.test#other";
const UTC = "UTC";

/** Midnight in UTC, a few days ahead, so that nothing here ends while the suite runs. */
const DAY_ZERO = Math.ceil(Date.now() / DAY) * DAY + 2 * DAY;
const at = (day: number, hour: number, minute = 0): number => DAY_ZERO + day * DAY + hour * HOUR + minute * MIN;

type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };
function must<T>(outcome: Outcome<T>): T {
  if (!outcome.ok) throw new Error(`expected ok, got: ${outcome.error}`);
  return outcome.value;
}
const refusal = (outcome: Outcome<unknown>): string | null => (outcome.ok ? null : outcome.error);
function the<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
}

interface Old {
  readonly uid: string;
  readonly start: number;
  readonly end: number;
  readonly title?: string;
  readonly guest?: string;
  readonly wholeDay?: boolean;
  /** Rooms invited to it. */
  readonly rooms?: readonly string[];
  readonly lines?: readonly string[];
}
const stamp = (ms: number) => `${new Date(ms).toISOString().slice(0, 19).replaceAll("-", "").replaceAll(":", "")}Z`;
const ics = (events: readonly Old[]) =>
  new TextEncoder().encode(
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "X-WR-CALNAME:Old studio",
      ...events.flatMap((e) => [
        "BEGIN:VEVENT",
        `UID:${e.uid}`,
        ...(e.wholeDay ? [`DTSTART;VALUE=DATE:${stamp(e.start).slice(0, 8)}`, `DTEND;VALUE=DATE:${stamp(e.end).slice(0, 8)}`] : [`DTSTART:${stamp(e.start)}`, ...(e.end > e.start ? [`DTEND:${stamp(e.end)}`] : [])]),
        ...(e.title ? [`SUMMARY:${e.title}`] : []),
        ...(e.guest ? [`ATTENDEE;CN=${e.guest}:mailto:${e.guest.toLowerCase()}@example.com`] : []),
        ...(e.rooms ?? []).map((r) => `ATTENDEE;CUTYPE=ROOM;CN=${r}:mailto:${r.replaceAll(" ", "").toLowerCase()}@example.com`),
        ...(e.lines ?? []),
        "END:VEVENT",
      ]),
      "END:VCALENDAR",
      "",
    ].join("\r\n")
  );
const wall = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
/** One hour, in the one form a table can have. */
const row = (start: number, name: string, room = "") => `${wall(start)},${wall(start + HOUR)},${room},${name}`;
const fromIcs = (events: readonly Old[]): Source => ({ kind: "file", bytes: ics(events) });
const fromTable = (rows: readonly string[]): Source => ({ kind: "file", bytes: new TextEncoder().encode(["start,end,room,name", ...rows].join("\n")) });
const whatIn = (list: Listed) => list.lines.map((l) => l.what);

const open: { clients: DeltaT[] } = { clients: [] };
const NOTHING_CHANGED: Look = { source: null, nothingChanged: true, gone: "keep", rooms: {}, freeDays: {}, until: null };

function site({ now = Date.now, link = async () => ({ ok: false, error: "no link here" }) as const, importsPerDay = 1_000 }: { now?: () => number; link?: (url: string) => Promise<Read<Uint8Array>>; importsPerDay?: number } = {}) {
  const dt = new DeltaT({
    host: process.env.DELTAT_INTEGRATION_HOST ?? "127.0.0.1",
    port: Number(PORT_ENV),
    database: `import${randomUUID().replaceAll("-", "")}`,
    password: process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat",
  });
  open.clients.push(dt);
  const file = (name: string) => join(scratchDir, `${name}-${randomUUID()}.json`);
  const files = { registry: file("registry"), details: file("details"), imports: file("imports"), underway: join(scratchDir, `underway-${randomUUID()}`) };
  const registry = openBookableRegistry(files.registry);
  const details = openBookingDetailsStore(files.details);
  /** Every message somebody would have got, had there been a mail server. */
  const mailed: GuestNote[] = [];
  const mail: GuestMail = {
    ...noGuestMail,
    on: true,
    begin(note) {
      if (note.guest || note.owner) mailed.push(note);
      return { willSend: note.guest !== null, done: () => {} };
    },
  };
  const notify = async () => {};
  const stillTaken = createStillTaken({ dt, details, registry, now });
  const cancelling = openCancelling(file("cancelling"), { dt, details, stillTaken });
  const requests = openMeetingRequestStore(file("requests"), { now });
  const booking = { dt, registry, openHolds: openOpenHolds(file("holds")), requests, details, payments: noPayments, mail };
  const meetings = createMeetingService({ dt, registry, store: requests, openHolds: booking.openHolds, details, notify, mail, now });
  const calendars = createMyCalendars({ dt, registry, payments: noPayments, cancelling, stillTaken, meetings, details, mail, bookingBase: null, revokePasses: async () => ({ ok: true, value: 0 }), now });
  const fetchPublic: PublicFetch = async (address) => {
    const answer = await link(address);
    return answer.ok ? { ok: true, url: new URL(address), body: answer.value } : { ok: false, why: "down" };
  };
  const deps: ImportDeps = { dt, registry, details, stillTaken, calendars, payments: noPayments, mail, imports: openImports(files.imports), underway: openUnderway(files.underway), limiter: createRateLimiter({ limit: 1_000, windowMs: HOUR }), perDay: createRateLimiter({ limit: importsPerDay, windowMs: 24 * HOUR }), fetchPublic, now };
  const direct = createDirectBookings({ ...booking, payments: { ...noPayments, start: async () => ({ ok: false, error: "nothing is paid here" }) }, meetings, cancelling, notify, holdBudget: createHoldBudget({ anybodySignsUp: () => false }), bookingBase: null, now });
  const service = createImportService(deps);
  /** Look, and say yes to what was seen. */
  const agree = async (id: string, look: Look, owner = OWNER) => {
    const difference = must(await service.look(owner, id, look));
    const done = must(await service.switchOver(owner, id, { ...look, seen: difference.seen, notCopied: notBlocked(difference.unsure.lines, difference.free) }));
    if (!done.switched) throw new Error("the old calendar changed between the two");
    return { difference, import: done.import };
  };
  /** Made, and still closed. A table has everything in it, unless a test says otherwise. */
  const copyOf = async (source: Source, choices: Choices = {}, owner = OWNER) => service.create(owner, { source, choices: { notInTable: "", ...choices }, browserZone: UTC });
  /** Made and switched over. */
  const bringFrom = async (source: Source, choices: Choices = {}) => {
    const made = await copyOf(source, choices);
    if (!made.ok) return made;
    const { import: opened } = await agree(made.value.import.id, NOTHING_CHANGED);
    return { ok: true, value: { import: opened, summary: made.value.summary } } as const;
  };
  const bring = (events: readonly Old[], choices: Choices = {}) => bringFrom(fromIcs(events), choices);
  const again = async (id: string, source: Source, gone: "remove" | "keep" = "remove", rooms: Look["rooms"] = {}) => (await agree(id, { source, nothingChanged: false, gone, rooms, freeDays: {}, until: null })).difference;
  const hold = (id: string, start: number, end: number, person: string = randomUUID()) => holdSlot(booking, id, start, end, `https://issuer.test#${person}`);
  const book = async (id: string, start: number, end: number) => {
    const person = randomUUID();
    const held = await hold(id, start, end, person);
    return held.ok ? commitHold(booking, id, held.value.holdId, "Walk-in", null, `https://issuer.test#${person}`) : held;
  };
  const booked = async (id: string) => (await dt.bookings.get(id)).sort((a, b) => a.start - b.start || a.end - b.end);
  return { dt, registry, details, deps, service, agree, copyOf, bringFrom, bring, again, hold, book, booked, booking, files, calendars, direct, mailed, stillTaken, mine: { dt, registry, details, payments: noPayments, cancelling, stillTaken, meetings, mail, now } };
}

/** Times people booked, enough of them to show the opening hours. */
const tenDays = (hour = 9): Old[] => Array.from({ length: 10 }, (_, day) => ({ uid: `daily-${day}`, start: at(day, hour), end: at(day, hour + 1), title: "Lesson", guest: "Anna" }));
const EVERY_DAY = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [{ start: "08:00", end: "20:00" }]]));

afterEach(async () => {
  await Promise.all(open.clients.map((c) => c.close()));
  open.clients = [];
});
afterAll(() => {
  if (enabled) rmSync(scratchDir, { recursive: true, force: true });
});

describe.skipIf(!enabled)("bringing a calendar over", () => {
  test("its bookings are there, their times cannot be sold again, and free ones can", async () => {
    const s = site();
    const { import: made, summary } = must(await s.bring(tenDays(), { week: EVERY_DAY }));
    const id = the(made.calendars[0]).id;
    expect([made.name, made.open, summary.bookings]).toEqual(["Old studio", true, 10]);
    expect(await s.booked(id)).toHaveLength(10);
    expect(refusal(await s.hold(id, at(0, 9), at(0, 10)))).not.toBeNull();
    must(await s.hold(id, at(0, 10), at(0, 11)));
  });

  test("names stay in the app and never reach deltat", async () => {
    const s = site();
    const { import: made } = must(await s.bring(tenDays()));
    const id = the(made.calendars[0]).id;
    const seen = must(await getOwnedCalendar(s.mine, { id, owner: OWNER }));
    expect(seen.bookings[0]?.who).toMatchObject({ name: "Anna", email: "anna@example.com", note: "Lesson" });
    expect((await s.booked(id)).every((b) => b.label?.startsWith("ref_"))).toBe(true);
    expect(refusal(await getOwnedCalendar(s.mine, { id, owner: OTHER }))).not.toBeNull();
  });

  test("the hours come from the bookings, and bookings outside of them and far ahead are kept", async () => {
    const s = site();
    const { import: made, summary } = must(await s.bring([...tenDays(), { uid: "late", start: at(1, 23), end: at(2, 1) }, { uid: "far", start: at(300, 3), end: at(300, 4) }]));
    const id = the(made.calendars[0]).id;
    expect(summary.hours).toBe("bookings");
    expect(await s.booked(id)).toHaveLength(12);
    expect(refusal(await s.hold(id, at(3, 3), at(3, 4)))).not.toBeNull();
    expect((await s.dt.rules.get(id)).every((r) => r.end - r.start <= DAY)).toBe(true);
  });

  test("two bookings at the same time block all the time either had, and both people are kept", async () => {
    const s = site();
    const { import: made, summary } = must(await s.bring([...tenDays(), { uid: "x", start: at(0, 9, 30), end: at(0, 11), guest: "Ben" }, { uid: "y", start: at(1, 9), end: at(1, 10), guest: "Cem" }], { week: EVERY_DAY }));
    const id = the(made.calendars[0]).id;
    expect([summary.capacity, summary.most, whatIn(summary.overlaps)]).toEqual([1, 2, ["Ben", "Cem"]]);
    const { bookings, oldEntries } = must(await getOwnedCalendar(s.mine, { id, owner: OWNER }));
    expect(bookings.filter((b) => b.start < at(1, 0)).map((b) => [b.start, b.end])).toEqual([[at(0, 9), at(0, 10)], [at(0, 10), at(0, 11)]]);
    expect(oldEntries.map((e) => [e.who.name, e.start, e.end, e.pieces.length])).toEqual([["Ben", at(0, 9, 30), at(0, 11), 1], ["Cem", at(1, 9), at(1, 10), 0]]);
  });

  test("a day off closes every place of a class, around who is booked already", async () => {
    const s = site();
    const day = { uid: "off", start: at(5, 0), end: at(6, 0), wholeDay: true, title: "Closed" };
    const { import: made } = must(await s.bring([...tenDays(), day], { week: EVERY_DAY, capacity: 3, slotMinutes: 60 }));
    const id = the(made.calendars[0]).id;
    for (const hour of [8, 9, 12, 19]) expect(refusal(await s.hold(id, at(5, hour), at(5, hour + 1)))).not.toBeNull();
    must(await s.hold(id, at(4, 9), at(4, 10)));
  });

  test("three places one person took in a class are three places", async () => {
    const s = site();
    const three = [row(at(0, 9), "Anna"), row(at(0, 9), "Anna"), row(at(0, 9), "Anna")];
    const made = must(await s.bringFrom(fromTable(three),{ week: EVERY_DAY, capacity: 4 })).import;
    const id = the(made.calendars[0]).id;
    expect(await s.booked(id)).toHaveLength(3);
    must(await s.book(id, at(0, 9), at(0, 10)));
    expect(refusal(await s.book(id, at(0, 9), at(0, 10)))).not.toBeNull();
  });
});

describe.skipIf(!enabled)("several rooms in one export", () => {
  const rooms = (count: number, word: string) => Array.from({ length: count * 4 }, (_, i) => row(at(i % 4, 10), `Guest ${i}`, `${word} ${Math.floor(i / 4) + 1}`));

  test("courts become calendars, each with its own bookings", async () => {
    const s = site();
    const made = must(await s.bringFrom(fromTable(rooms(3, "Court")), { week: EVERY_DAY })).import;
    expect(made.calendars.map((c) => c.name)).toEqual(["Court 1", "Court 2", "Court 3"]);
    for (const { id } of made.calendars) expect(await s.booked(id)).toHaveLength(4);
  });

  test("tables become a plan, and one that is taken doesn't take the others", async () => {
    const s = site();
    const lines = rooms(12, "Table").slice(0, -1);
    const made = must(await s.bringFrom(fromTable(lines), { week: EVERY_DAY })).import;
    expect([made.calendars.length, made.tables]).toEqual([1, 12]);
    const floor = the(s.registry.get(the(made.calendars[0]).id)?.floor);
    const table = (name: string) => the(floor.items.find((i) => i.name === name)).id;
    expect(refusal(await s.hold(table("Table 12"), at(2, 10), at(2, 11)))).not.toBeNull();
    must(await s.hold(table("Table 12"), at(3, 10), at(3, 11)));

    const change = await s.again(made.id, fromTable([...lines, row(at(9, 21), "Late", "Table 12")]), "keep");
    expect([change.unchanged, change.added.lines]).toMatchObject([47, [{ what: "Late", in: "Table 12" }]]);
    expect(await s.booked(table("Table 12"))).toHaveLength(4);
  });

  test("a booking without a room keeps the one it was given, and is named", async () => {
    const s = site();
    const meeting = (uid: string, day: number, hour: number, title: string, ...invited: string[]): Old => ({ uid, start: at(day, hour), end: at(day, hour + 1), title, rooms: invited });
    const events = [...Array.from({ length: 12 }, (_, i) => meeting(`m${i}`, i % 4, 10, `Meeting ${i}`, `Room ${Math.floor(i / 4) + 1}`)), meeting("n", 0, 10, "Nobody"), meeting("s", 0, 14, "Somebody")];
    const { import: made, summary } = must(await s.bring(events, { week: EVERY_DAY, splitBy: "room" }));
    expect(whatIn(summary.withoutPart).sort()).toEqual(["Nobody", "Somebody"]);
    const change = await s.again(made.id, fromIcs([...events, meeting("f", 0, 14, "First come", "Room 1")]));
    // Also the one that found no room at all.
    expect([change.moved.count, change.gone.count, change.unchanged]).toEqual([0, 0, 14]);
  });

  test("where a booking without a room was put is said again at the switch, and its owner can pick another", async () => {
    const s = site();
    const lines: Old[] = [...[0, 1, 2, 3, 4, 5].map((d): Old => ({ uid: `g${d}`, start: at(d, 10), end: at(d, 11), title: `Game ${d}`, rooms: [`Court ${(d % 2) + 1}`] })), { uid: "n", start: at(6, 10), end: at(6, 11), title: "Nobody" }];
    const made = must(await s.copyOf(fromIcs(lines), { week: EVERY_DAY, slotMinutes: 60, splitBy: "room" })).import;
    const [one, two] = made.calendars.map((c) => c.id);
    const copied = must(await s.service.look(OWNER, made.id, NOTHING_CHANGED)).roomless;
    expect(copied.lines).toMatchObject([{ what: "Nobody", in: "Court 1", goesTo: one }]);
    const look: Look = { source: fromIcs(lines), nothingChanged: false, gone: "keep", rooms: {}, freeDays: {}, until: null };
    const [line] = must(await s.service.look(OWNER, made.id, look)).roomless.lines;
    const pick: Look = { ...look, roomFor: { [the(line).id]: the(two) } };
    expect(refusal(await s.service.look(OWNER, made.id, { ...pick, source: null, nothingChanged: true }))).toContain("as a file");
    expect(refusal(await s.service.look(OWNER, made.id, { ...look, roomFor: { [the(line).id]: "elsewhere" } }))).toContain("Only the calendars");
    const { difference } = await s.agree(made.id, pick);
    expect(difference).toMatchObject({ roomless: { lines: [{ goesTo: two }] }, moved: { count: 1, lines: [{ in: "Court 2" }] } });
    must(await s.hold(the(one), at(6, 10), at(6, 11)));
    expect(refusal(await s.hold(the(two), at(6, 10), at(6, 11)))).not.toBeNull();
    // Seen and answered, it is not said again, and it stays where it was put.
    expect(await s.again(made.id, fromIcs(lines))).toMatchObject({ roomless: { count: 0 }, moved: { count: 0 }, added: { count: 0 } });
  });

  test("one booking of two rooms takes both, from a row for each or from two rooms invited", async () => {
    const s = site();
    const table = must(await s.bringFrom(fromTable([...rooms(2, "Court"), row(at(6, 10), "Match", "Court 1"), row(at(6, 10), "Match", "Court 2")]), { week: EVERY_DAY })).import;
    const invited = must(await s.bring([{ uid: "both", start: at(6, 10), end: at(6, 11), title: "Board", rooms: ["Room A", "Room B"] }], { week: EVERY_DAY, splitBy: "room" })).import;
    for (const made of [table, invited]) {
      expect(made.calendars).toHaveLength(2);
      for (const { id } of made.calendars) expect(refusal(await s.hold(id, at(6, 10), at(6, 11)))).not.toBeNull();
    }
  });

  test("in one calendar with places, it takes as many places as it has rooms", async () => {
    const s = site();
    const made = must(await s.bring([...tenDays(), { uid: "both", start: at(6, 10), end: at(6, 11), title: "Match", rooms: ["Court 1", "Court 2"] }], { week: EVERY_DAY, splitBy: null, capacity: 2 })).import;
    const id = the(made.calendars[0]).id;
    expect(refusal(await s.hold(id, at(6, 10), at(6, 11)))).not.toBeNull();
    must(await s.hold(id, at(6, 11), at(6, 12)));
  });

  test("a room called differently now is shown, and nothing opens until its owner says which it is", async () => {
    const s = site();
    const made = must(await s.copyOf(fromTable(rooms(2, "Court")), { week: EVERY_DAY })).import;
    const [one, two] = made.calendars.map((c) => c.id);
    // The new one is last in the file and first in time.
    const renamed = [...rooms(2, "Court").map((l) => l.replace("Court 1", "Centre Court")), row(at(0, 8), "New", "Centre Court")];
    const look: Look = { source: fromTable(renamed), nothingChanged: false, gone: "keep", rooms: {}, freeDays: {}, until: null };
    const before = must(await s.service.look(OWNER, made.id, look));
    expect(before).toMatchObject({ rooms: [{ name: "Centre Court", bookings: { count: 5 }, goesTo: null }], roomsGone: ["Court 1"] });
    expect(before.rooms[0]?.bookings.lines[0]?.what).toBe("New");
    expect(refusal(await s.service.switchOver(OWNER, made.id, { ...look, seen: before.seen, notCopied: 0 }))).toContain("Centre Court");
    expect(s.service.list(OWNER)[0]?.open).toBe(false);

    const { difference } = await s.agree(made.id, { ...look, rooms: { "Centre Court": [the(one)] } });
    expect([whatIn(difference.added), difference.gone.count, difference.unchanged]).toEqual([["New"], 0, 8]);
    expect(refusal(await s.hold(the(one), at(0, 8), at(0, 9)))).not.toBeNull();
    must(await s.hold(the(two), at(0, 8), at(0, 9)));
    // The answer is remembered.
    expect((await s.again(made.id, fromTable(renamed))).rooms).toEqual([]);
  });

  test("a room can only go to a calendar of the same import", async () => {
    const s = site();
    const other = must(await s.service.create(OTHER, { source: fromIcs(tenDays()), choices: {}, browserZone: UTC })).import;
    const made = must(await s.copyOf(fromTable(rooms(2, "Court")))).import;
    const look = { source: fromTable(rooms(3, "Court")), nothingChanged: false, gone: "keep", rooms: { "Court 3": [the(other.calendars[0]).id] }, freeDays: {}, until: null } as const;
    expect(refusal(await s.service.look(OWNER, made.id, look))).toContain("Only the calendars");
  });
});

describe.skipIf(!enabled)("a table that an assistant has read", () => {
  const time = (start: number, name: string, room: string, fromRows: number[]) => ({ start: wall(start), end: wall(start + HOUR), name, room, fromRows });
  const lessons = [0, 7, 14].map((day) => time(at(day, 9), "Anna", "Mia", [1]));

  test("one weekly row takes every date it stands for, and what was left out holds up the switch", async () => {
    const s = site();
    const source: Source = { kind: "given", table: { rows: [...lessons, time(at(1, 9), "Ben", "Tom", [2])], notCopied: [{ row: 3, text: "Cem, 2", why: "has a length without a unit" }], total: 3 } };
    const made = must(await s.copyOf(source, { week: EVERY_DAY })).import;
    const mia = the(made.calendars.find((c) => c.name === "Mia")).id;
    const { seen } = must(await s.service.look(OWNER, made.id, NOTHING_CHANGED));
    expect(refusal(await s.service.switchOver(OWNER, made.id, { ...NOTHING_CHANGED, seen, notCopied: 0 }))).toContain("not copied");
    expect(must(await s.service.switchOver(OWNER, made.id, { ...NOTHING_CHANGED, seen, notCopied: 1 })).switched).toBe(true);
    for (const day of [0, 7, 14]) expect(refusal(await s.hold(mia, at(day, 9), at(day, 10)))).not.toBeNull();
    must(await s.hold(mia, at(1, 9), at(1, 10)));
  });

  test("the two weeks at the switch have what stays, what is new and what stands out", async () => {
    const s = site();
    const made = must(await s.copyOf(fromTable([row(at(0, 9), "Anna"), row(at(1, 9), "Ben")]), { week: EVERY_DAY })).import;
    const newer = fromTable([row(at(0, 9), "Anna"), `${wall(at(0, 14))},${wall(at(0, 14, 2))},,Cem`]);
    const { firstWeeks } = must(await s.service.look(OWNER, made.id, { source: newer, nothingChanged: false, gone: "keep", rooms: {}, freeDays: {}, until: null }));
    expect(firstWeeks.rooms[0]?.days.slice(0, 3)).toMatchObject([{ hours: "09:00 to 14:02", bookings: 2 }, { hours: "09:00 to 10:00", bookings: 1 }, { hours: null, bookings: 0 }]);
    expect(whatIn(firstWeeks.short)).toEqual(["Cem"]);
    const same = must(await s.service.look(OWNER, made.id, NOTHING_CHANGED)).firstWeeks;
    expect(same.rooms[0]?.days.slice(0, 2)).toMatchObject([{ bookings: 1 }, { bookings: 1 }]);
  });

  test("is no newer version of a calendar file that is told apart by something else, nor one without rooms", async () => {
    const s = site();
    const look = (source: Source): Look => ({ source, nothingChanged: false, gone: "keep", rooms: {}, freeDays: {}, until: null });
    const events = tenDays().map((e, i): Old => ({ ...e, lines: [`LOCATION:Hall ${i % 2}`] }));
    const halls = must(await s.copyOf(fromIcs(events), { splitBy: "place" })).import;
    expect(refusal(await s.service.look(OWNER, halls.id, look(fromTable([row(at(0, 9), "Anna", "Hall 1")]))))).toContain("calendar file");
    const courts = must(await s.copyOf(fromTable([row(at(0, 9), "Anna", "Court 1"), row(at(0, 9), "Ben", "Court 2")]))).import;
    expect(refusal(await s.service.look(OWNER, courts.id, look(fromTable([row(at(0, 9), "Anna")]))))).toContain("which room");
  });
});

describe.skipIf(!enabled)("our own table, filled in by hand", () => {
  const filled = fromTable([row(at(0, 9), "Anna")]);

  test("is not copied before its owner says whether everything is in it", async () => {
    const s = site();
    expect(refusal(await s.copyOf(filled, { notInTable: undefined }))).toContain("everything from your old calendar");
    expect(s.service.list(OWNER)).toEqual([]);
    must(await s.copyOf(fromIcs(tenDays()), { notInTable: undefined }));
  });

  test("what they say is missing holds up the switch, also after a newer table, and is forgotten once it opens", async () => {
    const s = site();
    const made = must(await s.copyOf(filled, { week: EVERY_DAY, notInTable: "Tuesdays 18:00, club\n\n  Ben’s ten lessons " }));
    const missing = ["Tuesdays 18:00, club", "Ben’s ten lessons"];
    expect(made.summary.unsure.lines).toMatchObject(missing.map((what) => ({ what, copied: false })));
    const newer: Look = { source: fromTable([row(at(0, 9), "Anna"), row(at(1, 9), "Cem")]), nothingChanged: false, gone: "keep", rooms: {}, freeDays: {}, until: null };
    for (const look of [NOTHING_CHANGED, newer]) {
      const difference = must(await s.service.look(OWNER, made.import.id, look));
      expect(whatIn(difference.unsure)).toEqual(missing);
      expect(refusal(await s.service.switchOver(OWNER, made.import.id, { ...look, seen: difference.seen, notCopied: 0 }))).toContain("2 entries");
    }
    await s.agree(made.import.id, newer);
    expect(textOnDisk(s.files.imports)).not.toContain("Ben");
  });

  test("a link to a table is refused: nobody would be asked when it is read again", async () => {
    const s = site({ link: async () => ({ ok: true, value: new TextEncoder().encode(`start,end,room,name\n${row(at(0, 9), "Anna")}`) }) });
    expect(refusal(await s.copyOf({ kind: "link", url: "https://example.com/a.csv" }))).toContain("a table and not a calendar");
  });
});

describe.skipIf(!enabled)("the same calendar again", () => {
  test("changes nothing when nothing changed, and only what changed otherwise", async () => {
    const s = site();
    const made = must(await s.bring(tenDays(), { week: EVERY_DAY })).import;
    const id = the(made.calendars[0]).id;
    expect(await s.again(made.id, fromIcs(tenDays()))).toMatchObject({ added: { count: 0 }, moved: { count: 0 }, gone: { count: 0 }, unchanged: 10 });
    const newer = fromIcs([...tenDays().slice(1), { uid: "new", start: at(0, 15), end: at(0, 16), guest: "Ben" }]);
    expect(must(await s.service.look(OWNER, made.id, { source: newer, nothingChanged: false, gone: "remove", rooms: {}, freeDays: {}, until: null }))).toMatchObject({ added: { lines: [{ what: "Ben" }] }, gone: { lines: [{ what: "Anna" }] } });
    expect(await s.booked(id)).toHaveLength(10);
    await s.again(made.id, newer);
    expect((await s.booked(id))[0]?.start).toBe(at(0, 15));
    must(await s.hold(id, at(0, 9), at(0, 10)));
  });

  test("a booking that was moved frees its old time and takes the new one, and is said to have moved", async () => {
    const s = site();
    const made = must(await s.bring(tenDays(), { week: EVERY_DAY })).import;
    const id = the(made.calendars[0]).id;
    const [first, ...rest] = tenDays();
    const change = await s.again(made.id, fromIcs([{ ...the(first), start: at(0, 14), end: at(0, 15) }, ...rest]), "keep");
    expect([change.added.count, change.gone.count, change.moved.lines]).toMatchObject([0, 0, [{ what: "Anna", note: expect.stringContaining("09:00") }]]);
    must(await s.hold(id, at(0, 9), at(0, 10)));
    expect(refusal(await s.hold(id, at(0, 14), at(0, 15)))).not.toBeNull();
  });

  test("one date of a series is cancelled and another added at its end: nobody moved anything", async () => {
    const s = site();
    const trips = (count: number, ...more: string[]): Old => ({ uid: "trip", start: at(0, 9), end: at(0, 11), title: "Trip", lines: [`RRULE:FREQ=WEEKLY;COUNT=${count}`, ...more] });
    const made = must(await s.bring([trips(8)], { week: EVERY_DAY })).import;
    const difference = await s.again(made.id, fromIcs([trips(9, `EXDATE:${stamp(at(14, 9))}`)]), "keep");
    expect(difference).toMatchObject({ unchanged: 7, moved: { count: 0 }, added: { count: 1 }, gone: { count: 1 } });
    // One that was put on another day is, and so is the whole series an hour later.
    const change = trips(9, `EXDATE:${stamp(at(14, 9))}`);
    const one: Old = { uid: "trip", start: at(8, 9), end: at(8, 11), title: "Trip", lines: [`RECURRENCE-ID:${stamp(at(7, 9))}`] };
    expect(await s.again(made.id, fromIcs([change, one]))).toMatchObject({ moved: { count: 1, lines: [{ note: expect.stringContaining("was ") }] }, added: { count: 0 } });
    const later = { ...trips(9, `EXDATE:${stamp(at(14, 10))}`), start: at(0, 10), end: at(0, 12) };
    expect(await s.again(made.id, fromIcs([later]))).toMatchObject({ moved: { count: 8 }, added: { count: 0 }, gone: { count: 0 } });
  });

  test("a table can't say that a booking was moved, so its owner hears where the name is new, and answers for each", async () => {
    const s = site();
    const made = must(await s.bringFrom(fromTable([row(at(0, 9), "Anna"), row(at(0, 10), "Ben"), row(at(1, 9), "Cem"), row(at(2, 9), "Lena"), row(at(3, 9), "Lena")]), { week: EVERY_DAY })).import;
    const id = the(made.calendars[0]).id;
    const look: Look = { source: fromTable([row(at(1, 9), "Cem"), row(at(4, 9), "Anna"), row(at(5, 9), "Lena")]), nothingChanged: false, gone: "keep", rooms: {}, freeDays: {}, until: null };
    const { gone, added, seen } = must(await s.service.look(OWNER, made.id, look));
    expect(gone.lines.map((l) => [l.what, l.choice, l.note !== null])).toEqual([["Anna", "keep", true], ["Ben", "keep", false], ["Lena", "keep", false], ["Lena", "keep", false]]);
    expect(added.lines.map((l) => [l.what, l.note !== null])).toEqual([["Anna", true], ["Lena", false]]);
    const answered: Look = { ...look, goneEach: { [the(gone.lines[0]).id]: "remove" } };
    // The yes to the one answer is no yes to the other.
    expect(must(await s.service.switchOver(OWNER, made.id, { ...answered, seen, notCopied: 0 })).switched).toBe(false);
    await s.agree(made.id, answered);
    must(await s.hold(id, at(0, 9), at(0, 10)));
    expect(refusal(await s.hold(id, at(0, 10), at(0, 11)))).not.toBeNull();
    expect(refusal(await s.hold(id, at(4, 9), at(4, 10)))).not.toBeNull();
  });

  test("a feed that numbers everything anew each time is still the same calendar", async () => {
    const s = site();
    const made = must(await s.bring(tenDays())).import;
    const renumbered = tenDays().map((e) => ({ ...e, uid: `other-${e.uid}` }));
    expect(await s.again(made.id, fromIcs(renumbered), "remove")).toMatchObject({ added: { count: 0 }, gone: { count: 0 }, unchanged: 10 });
    expect(await s.booked(the(made.calendars[0]).id)).toHaveLength(10);
  });

  test("with an export of only some days, the other bookings can stay, and are named", async () => {
    const s = site();
    const made = must(await s.bring(tenDays())).import;
    expect(await s.again(made.id, fromIcs(tenDays().slice(8)), "keep")).toMatchObject({ added: { count: 0 }, gone: { count: 8 } });
    expect(await s.booked(the(made.calendars[0]).id)).toHaveLength(10);
  });

  test("somebody who booked here keeps the time, and the owner hears that it was sold twice", async () => {
    const s = site();
    const made = must(await s.bring(tenDays(), { week: EVERY_DAY })).import;
    const id = the(made.calendars[0]).id;
    must(await s.book(id, at(0, 14), at(0, 15)));
    const clash = { uid: "clash", start: at(0, 14, 30), end: at(0, 16), title: "Sold over there" };
    expect(whatIn((await s.again(made.id, fromIcs([...tenDays(), clash]))).clashes)).toEqual(["Sold over there"]);
    expect((await s.booked(id)).filter((b) => b.start >= at(0, 14) && b.start < at(1, 0)).map((b) => [b.start, b.end])).toEqual([[at(0, 14), at(0, 15)], [at(0, 15), at(0, 16)]]);
  });

  test("the time kept free after each booking doesn't leave a sold time open", async () => {
    const s = site();
    const made = must(await s.bring([], { week: EVERY_DAY, slotMinutes: 30 })).import;
    const id = the(made.calendars[0]).id;
    must(await setOwnedCalendarShape(s.mine, { id, owner: OWNER, capacity: 1, bufferMinutes: 15 }));
    await s.again(made.id, fromIcs([{ uid: "a", start: at(0, 9), end: at(0, 10) }, { uid: "b", start: at(0, 10), end: at(0, 12) }]));
    for (const minute of [0, 30, 60, 90]) expect(refusal(await s.hold(id, at(0, 10, minute), at(0, 10, minute + 30)))).not.toBeNull();
    must(await s.hold(id, at(0, 12, 30), at(0, 13)));
  });

  test("nobody else can touch or see it", async () => {
    const s = site();
    const made = must(await s.bring(tenDays())).import;
    const look: Look = { source: fromIcs([]), nothingChanged: false, gone: "remove", rooms: {}, freeDays: {}, until: null };
    expect(refusal(await s.service.look(OTHER, made.id, look))).toContain("no import");
    expect(refusal(await s.service.switchOver(OTHER, made.id, { ...look, seen: "x", notCopied: 0 }))).toContain("no import");
    expect(refusal(await s.service.undo(OTHER, made.id))).toContain("no import");
    expect(s.service.list(OTHER)).toEqual([]);
  });
});

describe.skipIf(!enabled)("until the owner switches", () => {
  test("nobody can book, and neither new hours nor the daily roll open it", async () => {
    const s = site();
    const made = must(await s.copyOf(fromIcs(tenDays()), { week: EVERY_DAY })).import;
    const id = the(made.calendars[0]).id;
    const asOwner = () => holdSlot(s.booking, id, at(0, 12), at(0, 13), OWNER);
    expect(refusal(await asOwner())).toBe(NOT_OPEN_YET);
    must(await saveAvailability(s.mine, { id, owner: OWNER, week: EVERY_DAY, slotMinutes: 60, priceCents: null }));
    await rollOpenHours({ ...s.mine, now: Date.now });
    expect(await s.dt.rules.get(id)).toEqual([]);
    expect(refusal(await asOwner())).toBe(NOT_OPEN_YET);
    // For everybody else there is nothing by that id.
    expect(refusal(await s.hold(id, at(0, 12), at(0, 13)))).toBe(GONE.error);
    expect((await s.agree(made.id, NOTHING_CHANGED)).import.open).toBe(true);
    must(await s.hold(id, at(0, 12), at(0, 13)));
    expect(refusal(await s.hold(id, at(0, 9), at(0, 10)))).not.toBeNull();
  });

  test("it can be taken back with everything on it, and after opening it cannot", async () => {
    const s = site();
    const waiting = must(await s.copyOf(fromIcs(tenDays()))).import;
    const { id } = the(waiting.calendars[0]);
    expect(await s.details.forCalendar(id)).toHaveLength(10);
    must(await s.service.undo(OWNER, waiting.id));
    expect(await s.details.forCalendar(id)).toEqual([]);
    expect([s.registry.listOwned(OWNER), s.service.list(OWNER)]).toEqual([[], []]);
    const made = must(await s.bring(tenDays())).import;
    expect(refusal(await s.service.undo(OWNER, made.id))).toContain("already");
  });

  test("a file needs a newer one, or the owner's word that nothing changed", async () => {
    const s = site();
    const made = must(await s.copyOf(fromIcs(tenDays()))).import;
    expect(refusal(await s.service.look(OWNER, made.id, { ...NOTHING_CHANGED, nothingChanged: false }))).toContain("newer export");
  });

  test("what could not be read at the copy is shown once more before it opens, and then forgotten", async () => {
    const s = site();
    const made = must(await s.copyOf(fromIcs([...tenDays(), { uid: "endless", start: at(3, 15), end: at(3, 15), title: "Repair visit" }]))).import;
    const { difference } = await s.agree(made.id, NOTHING_CHANGED);
    expect(difference.unsure.lines).toMatchObject([{ what: "Repair visit", when: expect.stringContaining("15:00"), reason: "has no end", copied: false }]);
    expect(textOnDisk(s.files.imports)).not.toContain("Repair visit");
  });

  describe("with a link", () => {
    const setUp = async () => {
      const clock = { now: Date.now() };
      const old: { answer: Read<Uint8Array>; reads: number } = { answer: { ok: true, value: ics(tenDays()) }, reads: 0 };
      const s = site({
        now: () => clock.now,
        link: async () => {
          old.reads += 1;
          return old.answer;
        },
      });
      const made = must(await s.copyOf({ kind: "link", url: "https://calendar.example.com/secret.ics" }, { week: EVERY_DAY })).import;
      const id = the(made.calendars[0]).id;
      return { s, clock, old, made, id, view: () => the(s.service.list(OWNER)[0]) };
    };
    const READ_IT: Look = { source: null, nothingChanged: false, gone: "keep", rooms: {}, freeDays: {}, until: null };
    const sold = (uid: string, day: number): Old => ({ uid, start: at(day, 15), end: at(day, 16), title: `Sold ${uid}` });

    test("the owner sees what was sold since, says yes, it opens, and the link is gone", async () => {
      const { s, old, made, id, view } = await setUp();
      expect(made).toMatchObject({ readsFrom: "calendar.example.com", open: false });
      old.answer = { ok: true, value: ics([...tenDays(), sold("since", 4)]) };
      const { difference } = await s.agree(made.id, READ_IT);
      expect([difference.from, whatIn(difference.added), difference.unchanged]).toEqual(["link", ["Sold since"], 10]);
      expect(view()).toMatchObject({ open: true, readsFrom: null });
      expect(textOnDisk(s.files.imports)).not.toContain("secret.ics");
      expect(refusal(await s.hold(id, at(4, 15), at(4, 16)))).not.toBeNull();
    });

    test("one sold between looking and saying yes: nothing opens, and the new difference is shown", async () => {
      const { s, old, made, id, view } = await setUp();
      const { seen } = must(await s.service.look(OWNER, made.id, READ_IT));
      old.answer = { ok: true, value: ics([...tenDays(), sold("just now", 5)]) };
      const done = must(await s.service.switchOver(OWNER, made.id, { ...READ_IT, seen, notCopied: 0 }));
      if (done.switched) throw new Error("it opened without anybody seeing the difference");
      expect([whatIn(done.difference.added), view().open, (await s.booked(id)).length]).toEqual([["Sold just now"], false, 10]);
      expect(must(await s.service.switchOver(OWNER, made.id, { ...READ_IT, seen: done.difference.seen, notCopied: 0 })).switched).toBe(true);
      expect(await s.booked(id)).toHaveLength(11);
    });

    test("whatever changes between looking and saying yes, a yes is only to what was seen", async () => {
      const { s, old, made, view } = await setUp();
      const [first, ...rest] = tenDays();
      const base = the(first);
      const versions: readonly (readonly [string, Old, Old])[] = [
        ["only its end", sold("x", 4), { ...sold("x", 4), end: at(4, 18) }],
        ["only its name", sold("x", 4), { ...sold("x", 4), title: "Somebody else" }],
        ["only the guest", { ...sold("x", 4), guest: "Ben" }, { ...sold("x", 4), guest: "Cem" }],
      ];
      for (const [what, before, after] of versions) {
        old.answer = { ok: true, value: ics([...tenDays(), before]) };
        const { seen } = must(await s.service.look(OWNER, made.id, READ_IT));
        old.answer = { ok: true, value: ics([...tenDays(), after]) };
        expect([what, must(await s.service.switchOver(OWNER, made.id, { ...READ_IT, seen, notCopied: 0 })).switched]).toEqual([what, false]);
      }
      // One that was copied, with another end or something else said about it.
      old.answer = { ok: true, value: ics(tenDays()) };
      const { seen } = must(await s.service.look(OWNER, made.id, READ_IT));
      for (const now of [{ ...base, end: at(0, 12) }, { ...base, title: "Exam" }]) {
        old.answer = { ok: true, value: ics([now, ...rest]) };
        const done = must(await s.service.switchOver(OWNER, made.id, { ...READ_IT, seen, notCopied: 0 }));
        if (done.switched) throw new Error("it opened without anybody seeing that");
        expect(done.difference.moved.count + done.difference.changed.count).toBe(1);
      }
      expect(view().open).toBe(false);
    });

    test("what is said about a booking changes with it", async () => {
      const { s, old, made, id } = await setUp();
      const [first, ...rest] = tenDays();
      old.answer = { ok: true, value: ics([{ ...the(first), title: "Exam" }, ...rest]) };
      const { difference } = await s.agree(made.id, READ_IT);
      expect(difference.changed.lines).toMatchObject([{ what: "Anna", note: "“Lesson” is now “Exam”" }]);
      expect(must(await getOwnedCalendar(s.mine, { id, owner: OWNER })).bookings[0]?.who).toMatchObject({ name: "Anna", note: "Exam" });
    });

    test("a calendar that numbers its entries afresh every time can still be said yes to", async () => {
      const { s, old, made } = await setUp();
      const fresh = () => ics([...tenDays(), sold("since", 4)].map((e) => ({ ...e, uid: randomUUID() })));
      old.answer = { ok: true, value: fresh() };
      const { seen } = must(await s.service.look(OWNER, made.id, READ_IT));
      old.answer = { ok: true, value: fresh() };
      expect(must(await s.service.switchOver(OWNER, made.id, { ...READ_IT, seen, notCopied: 0 })).switched).toBe(true);
    });

    test("nothing is read or opened without the owner, however much time goes by", async () => {
      const { s, clock, old, view } = await setUp();
      clock.now += 3 * DAY;
      await s.service.finish();
      expect([old.reads, view().open]).toEqual([1, false]);
    });

    test("one that no longer answers keeps it closed and says why, unless the owner says nothing changed", async () => {
      const { s, old, made, view } = await setUp();
      old.answer = { ok: false, error: "That link does not open." };
      expect(refusal(await s.service.look(OWNER, made.id, READ_IT))).toContain("Nothing answered at that link");
      expect(view().open).toBe(false);
      const { difference, import: opened } = await s.agree(made.id, NOTHING_CHANGED);
      expect([difference.from, opened.open]).toEqual(["copy", true]);
    });

    test("the owner's word doesn't count while the link can still be read", async () => {
      const { s, old, made } = await setUp();
      old.answer = { ok: true, value: ics([...tenDays(), sold("since", 4)]) };
      expect(must(await s.service.look(OWNER, made.id, NOTHING_CHANGED))).toMatchObject({ from: "link", added: { count: 1 } });
    });

    test("one that suddenly is empty: every booking that would go is named, and they stay unless told otherwise", async () => {
      const { s, old, made, id } = await setUp();
      old.answer = { ok: true, value: ics([]) };
      const { difference } = await s.agree(made.id, READ_IT);
      expect(difference.gone.count).toBe(10);
      expect(await s.booked(id)).toHaveLength(10);
    });

    test("a repeating booking brings no new dates just because a week went by", async () => {
      const { s, clock, old } = await setUp();
      const weekly = ics([{ uid: "w", start: at(0, 17), end: at(0, 18), title: "Weekly", lines: ["RRULE:FREQ=WEEKLY"] }]);
      old.answer = { ok: true, value: weekly };
      const made = must(await s.copyOf({ kind: "link", url: "https://calendar.example.com/weekly.ics" })).import;
      clock.now += 7 * DAY;
      expect(must(await s.service.look(OWNER, made.id, READ_IT))).toMatchObject({ added: { count: 0 }, moved: { count: 0 }, gone: { count: 0 } });
    });

    test("a repeating booking is copied until the day its owner picks, and later only when they say so", async () => {
      const { s, old } = await setUp();
      const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
      old.answer = { ok: true, value: ics([{ uid: "w", start: at(0, 17), end: at(0, 18), title: "Weekly", lines: ["RRULE:FREQ=WEEKLY"] }]) };
      const { import: made, summary } = must(await s.copyOf({ kind: "link", url: "https://calendar.example.com/term.ics" }, { until: dayOf(at(21, 0)) }));
      expect([summary.repeating, made.until?.date]).toEqual([4, dayOf(at(21, 0))]);
      expect(must(await s.service.look(OWNER, made.id, READ_IT))).toMatchObject({ added: { count: 0 }, until: { date: dayOf(at(21, 0)) } });
      expect(refusal(await s.service.look(OWNER, made.id, { ...READ_IT, until: dayOf(at(14, 0)) }))).toContain("later day");
      const { difference, import: opened } = await s.agree(made.id, { ...READ_IT, until: dayOf(at(35, 0)) });
      expect([difference.added.count, opened.until?.date]).toEqual([2, dayOf(at(35, 0))]);
    });
  });

  test("times that are not copied: it opens only once their number was said", async () => {
    const s = site();
    const endless = Array.from({ length: 700 }, (_, i): Old => ({ uid: `e${i}`, start: at(20 + Math.floor(i / 24), i % 24), end: at(20 + Math.floor(i / 24), i % 24), title: `Repair ${i}` }));
    const made = must(await s.copyOf(fromIcs([...tenDays(), ...endless]))).import;
    const { seen, unsure } = must(await s.service.look(OWNER, made.id, NOTHING_CHANGED));
    expect([unsure.count, unsure.lines.length]).toEqual([700, 700]);
    for (const said of [0, 500]) expect(refusal(await s.service.switchOver(OWNER, made.id, { ...NOTHING_CHANGED, seen, notCopied: said }))).toContain("700 entries");
    expect(must(await s.service.switchOver(OWNER, made.id, { ...NOTHING_CHANGED, seen, notCopied: 700 })).switched).toBe(true);
  });

  describe("entries marked as free", () => {
    const FREE = ["TRANSP:TRANSPARENT"];
    const days = (uid: string, from: number, to: number, title: string): Old => ({ uid, start: at(from, 0), end: at(to, 0), wholeDay: true, title, lines: FREE });
    const before = [...tenDays(), days("h", 20, 23, "Holiday"), days("b", 25, 26, "Birthday")];
    const bringWith = async (s: ReturnType<typeof site>) => {
      const asked = must(await s.service.preview(OWNER, { source: fromIcs(before), choices: {}, browserZone: UTC }));
      if (asked.state !== "asks" || asked.asks[0]?.ask !== "free_days") throw new Error("nothing was asked");
      const ids = new Map(asked.asks[0].days.map((d) => [d.what, d.id]));
      const freeDays = { [the(ids.get("Holiday"))]: "close", [the(ids.get("Birthday"))]: "open" } as const;
      const made = must(await s.copyOf(fromIcs(before), { week: EVERY_DAY, freeDays })).import;
      return { made, id: the(made.calendars[0]).id };
    };
    const look = (...events: Old[]): Look => ({ source: fromIcs(events), nothingChanged: false, gone: "keep", rooms: {}, freeDays: {}, until: null });

    test("over whole days are closed or open as their owner said, and nothing is made before that", async () => {
      const s = site();
      expect(refusal(await s.copyOf(fromIcs(before)))).toContain("answered first");
      const { made, id } = await bringWith(s);
      const { difference } = await s.agree(made.id, NOTHING_CHANGED);
      expect(difference.free.map((f) => [f.what, f.choice])).toEqual([["Holiday", "close"], ["Birthday", "open"]]);
      for (const day of [20, 22]) expect(refusal(await s.hold(id, at(day, 12), at(day, 13)))).not.toBeNull();
      for (const day of [23, 25]) must(await s.hold(id, at(day, 12), at(day, 13)));
      expect(textOnDisk(s.files.imports)).not.toContain("Birthday");
      // A later export only brings up what is not known yet.
      expect((must(await s.service.look(OWNER, made.id, look(...before)))).free.map((f) => [f.what, f.choice, f.isNew])).toEqual([["Holiday", "close", false], ["Birthday", "open", false]]);
    });

    test("and new or changed since the copy are named, and it stays closed until they are decided", async () => {
      const s = site();
      const { made, id } = await bringWith(s);
      const call: Old = { uid: "c", start: at(4, 15), end: at(4, 16), title: "Call", lines: FREE };
      const newer = look(...before.slice(0, -1), days("b", 25, 27, "Birthday"), days("w", 30, 31, "Water damage"), call);
      const first = must(await s.service.look(OWNER, made.id, newer));
      expect(first.free.filter((f) => f.isNew).map((f) => [f.what, f.choice])).toEqual([["Call", null], ["Birthday", null], ["Water damage", null]]);
      expect(refusal(await s.service.switchOver(OWNER, made.id, { ...newer, seen: first.seen, notCopied: 1 }))).toContain("Water damage");

      const freeDays = Object.fromEntries(first.free.filter((f) => f.isNew && f.wholeDay).map((f) => [f.id, f.what === "Birthday" ? ("open" as const) : ("close" as const)]));
      const second = must(await s.service.look(OWNER, made.id, { ...newer, freeDays }));
      expect([second.seen === first.seen, whatIn(second.added), second.unchanged]).toEqual([false, ["Water damage"], 11]);
      // The call's time can be booked here, so its owner says that they have seen it.
      expect(refusal(await s.service.switchOver(OWNER, made.id, { ...newer, freeDays, seen: second.seen, notCopied: 0 }))).toContain("1 entry");
      await s.agree(made.id, { ...newer, freeDays });
      expect(refusal(await s.hold(id, at(30, 12), at(30, 13)))).not.toBeNull();
      must(await s.hold(id, at(26, 12), at(26, 13)));
      must(await s.hold(id, at(4, 15), at(4, 16)));
    });

    test("and new between looking and saying yes: nothing opens", async () => {
      const s = site();
      const { made } = await bringWith(s);
      const { seen } = must(await s.service.look(OWNER, made.id, look(...before)));
      const call: Old = { uid: "c", start: at(4, 15), end: at(4, 16), title: "Call", lines: FREE };
      expect(must(await s.service.switchOver(OWNER, made.id, { ...look(...before, call), seen, notCopied: 1 })).switched).toBe(false);
    });
  });

  test("a time its owner closed by hand stays closed, and a booking the newer export has there is taken", async () => {
    const s = site();
    const made = must(await s.copyOf(fromIcs(tenDays()), { week: EVERY_DAY })).import;
    const id = the(made.calendars[0]).id;
    const dayOf = (day: number) => new Date(at(day, 0)).toISOString().slice(0, 10);
    for (const day of [40, 41]) must(await closeForOnce(s.mine, { id, owner: OWNER, close: { items: null, fromDay: dayOf(day), toDay: dayOf(day), hours: { from: "15:00", to: "16:00" } } }));
    const newer = fromIcs([...tenDays(), { uid: "corrected", start: at(40, 15), end: at(40, 16), title: "Corrected" }]);
    const { difference } = await s.agree(made.id, { source: newer, nothingChanged: false, gone: "keep", rooms: {}, freeDays: {}, until: null });
    expect(whatIn(difference.added)).toEqual(["Corrected"]);
    expect((await s.booked(id)).filter((b) => b.start === at(40, 15))).toHaveLength(1);
    const closed = await closedTimes(s.dt, the(s.registry.get(id)), Date.now());
    expect(closed.map(({ start, end }) => [start, end])).toEqual([[at(40, 15), at(40, 16)], [at(41, 15), at(41, 16)]]);
    for (const day of [40, 41]) expect(refusal(await s.hold(id, at(day, 15), at(day, 16)))).not.toBeNull();
    must(await s.hold(id, at(41, 16), at(41, 17)));
  });

  describe("two courts, each a calendar of its own", () => {
    const calendars = (one: readonly Old[], two: readonly Old[]): Source => {
      const named = (name: string, events: readonly Old[]) => new TextDecoder().decode(ics(events)).replace("Old studio", name);
      return { kind: "file", bytes: new TextEncoder().encode(named("Court 1", one) + named("Court 2", two)) };
    };
    const game = (uid: string, day: number, ...lines: string[]): Old => ({ uid, start: at(day, 10), end: at(day, 11), title: `Game ${uid}`, lines });
    const cup = game("cup", 6, "RESOURCES:Court 1,Court 2");

    test("a tournament in one of them that names both takes both, and is taken once where both have it", async () => {
      for (const there of [[], [cup]]) {
        const s = site();
        const made = must(await s.copyOf(calendars([game("a", 0), cup], [game("b", 1), ...there]), { week: EVERY_DAY, splitBy: "calendar" })).import;
        const newer: Look = { source: calendars([game("a", 0), cup], [game("b", 1), ...there]), nothingChanged: false, gone: "remove", rooms: {}, freeDays: {}, until: null };
        const { difference } = await s.agree(made.id, newer);
        expect([difference.unchanged, difference.added.count, difference.changed.count, difference.gone.count]).toEqual([4, 0, 0, 0]);
        for (const { id } of made.calendars) expect((await s.booked(id)).filter((b) => b.start === at(6, 10))).toHaveLength(1);
      }
    });

    test("one that is new since the copy takes both as well, and an unclear name is shown", async () => {
      const s = site();
      const made = must(await s.copyOf(calendars([game("a", 0)], [game("b", 1)]), { week: EVERY_DAY, splitBy: "calendar" })).import;
      const newer: Look = { source: calendars([game("a", 0), cup, game("c", 7, "LOCATION:Court 2\\, club house")], [game("b", 1)]), nothingChanged: false, gone: "keep", rooms: {}, freeDays: {}, until: null };
      const { difference } = await s.agree(made.id, newer);
      expect(difference.added.lines).toMatchObject([{ what: "Game cup", in: "Court 1, Court 2" }, { what: "Game c", in: "Court 1" }]);
      expect(difference.unsure.lines).toMatchObject([{ what: "Game c", in: "Court 2, club house", copied: true, reason: expect.stringContaining("only takes the one it is in") }]);
    });

    test("the same entry reads the same both times, whatever stands in it as its place", async () => {
      const s = site();
      const events = [...tenDays().map((e, i): Old => ({ ...e, lines: [`LOCATION:Field ${i % 2 === 0 ? "A" : "B"}`] })), game("both", 6, "LOCATION:Field A + Field B")];
      const made = must(await s.copyOf(fromIcs(events), { week: EVERY_DAY, splitBy: null })).import;
      const { difference } = await s.agree(made.id, { source: fromIcs(events), nothingChanged: false, gone: "keep", rooms: {}, freeDays: {}, until: null });
      expect([difference.unchanged, difference.changed.lines]).toEqual([11, []]);
      const { bookings } = must(await getOwnedCalendar(s.mine, { id: the(made.calendars[0]).id, owner: OWNER }));
      expect(bookings.find((b) => b.start === at(6, 10))?.who?.note).toBe("Field A + Field B");
    });
  });

  test("“Courts 1-3” in a newer export is no fourth court: the three it names are offered", async () => {
    const s = site();
    const game = (n: number, court: string): Old => ({ uid: `g${n}`, start: at(n, 10), end: at(n, 11), title: `Game ${n}`, rooms: [court] });
    const games = [game(0, "Court 1"), game(1, "Court 2"), game(2, "Court 3")];
    const made = must(await s.copyOf(fromIcs(games), { week: EVERY_DAY, splitBy: "room" })).import;
    const ids = made.calendars.map((c) => c.id);
    const look: Look = { source: fromIcs([...games, game(5, "Courts 1-3")]), nothingChanged: false, gone: "keep", rooms: {}, freeDays: {}, until: null };
    expect(must(await s.service.look(OWNER, made.id, look)).rooms).toMatchObject([{ name: "Courts 1-3", goesTo: null, maybe: ids }]);
    await s.agree(made.id, { ...look, rooms: { "Courts 1-3": ids } });
    for (const id of ids) expect(refusal(await s.hold(id, at(5, 10), at(5, 11)))).not.toBeNull();
  });
});

describe.skipIf(!enabled)("what one account may take of the store", () => {
  const many = (n: number, word = "m", from = 0) => Array.from({ length: n }, (_, i): Old => ({ uid: `${word}${i}`, start: at(from + Math.floor(i / 24), i % 24), end: at(from + Math.floor(i / 24), i % 24, 45), guest: `Guest${i}` }));
  const stored = async (s: ReturnType<typeof site>) => (await s.details.forCalendars(s.registry.listOwned(OWNER).flatMap(resourceIdsOf))).length;

  test("holds for all its calendars together, and for a newer export", async () => {
    const s = site();
    const made = must(await s.bring(many(3_000))).import;
    expect(refusal(await s.copyOf(fromIcs(many(2_100, "b"))))).toContain("5,000");
    expect(refusal(await s.service.look(OWNER, made.id, { source: fromIcs(many(3_000, "c", 200)), nothingChanged: false, gone: "keep", rooms: {}, freeDays: {}, until: null }))).toContain("5,000");
    expect(await stored(s)).toBe(3_000);
  }, 60_000);

  test("counts a day off once for each place it closes", async () => {
    const s = site();
    const daysOff = Array.from({ length: 11 }, (_, i): Old => ({ uid: `off${i}`, start: at(i * 2, 0), end: at(i * 2 + 1, 0), wholeDay: true }));
    expect(refusal(await s.copyOf(fromIcs(daysOff), { capacity: 500 }))).toContain("5,500");
    expect(await stored(s)).toBe(0);
  });

  test("is free again as soon as a calendar is deleted, and nothing of it is kept", async () => {
    const s = site();
    for (const word of ["a", "b"]) {
      const made = must(await s.bring(many(MAX_BOOKINGS, word))).import;
      must(await deleteOwnedCalendar(s.mine, { id: the(made.calendars[0]).id, owner: OWNER }));
      expect(await stored(s)).toBe(0);
      expect(rowsOnDisk(s.files.details)).toEqual([]);
      expect(s.service.list(OWNER)).toEqual([]);
      expect(rowsOnDisk(s.files.imports)).toEqual([]);
    }
  }, 120_000);

  test("holds when several are brought over in the same moment", async () => {
    const s = site();
    const all = await Promise.all(["a", "b", "c", "d"].map((word) => s.copyOf(fromIcs(many(2_000, word)))));
    expect(all.filter((r) => r.ok)).toHaveLength(2);
    expect(await stored(s)).toBe(4_000);
  }, 60_000);
});

describe.skipIf(!enabled)("many at once, and cut off halfway", () => {
  test("pressing the button five times makes one calendar", async () => {
    const s = site();
    const made = await Promise.all(Array.from({ length: 5 }, () => s.copyOf(fromIcs(tenDays()))));
    expect(new Set(made.map((m) => must(m).import.id)).size).toBe(1);
    expect(s.registry.listOwned(OWNER)).toHaveLength(1);
  });

  test("five thousand bookings", async () => {
    const s = site();
    const many = fromIcs(Array.from({ length: 5_000 }, (_, i) => ({ uid: `m${i}`, start: at(Math.floor(i / 24), i % 24), end: at(Math.floor(i / 24), i % 24, 45), guest: `Guest${i}` })));
    const started = performance.now();
    const made = must(await s.bringFrom(many, { week: EVERY_DAY })).import;
    const first = performance.now();
    expect(await s.again(made.id, many)).toMatchObject({ added: { count: 0 }, gone: { count: 0 }, unchanged: 5_000 });
    console.log(`5,000 bookings: brought over in ${Math.round(first - started)} ms, compared again in ${Math.round(performance.now() - first)} ms`);
    expect(await s.booked(the(made.calendars[0]).id)).toHaveLength(5_000);
  }, 120_000);

  test("people booking while a newer export comes in never share a time with it", async () => {
    const s = site();
    const made = must(await s.bring(tenDays(), { week: EVERY_DAY, slotMinutes: 60 })).import;
    const id = the(made.calendars[0]).id;
    const newer = fromIcs([...tenDays(), ...Array.from({ length: 10 }, (_, d) => ({ uid: `n${d}`, start: at(d, 13), end: at(d, 14) }))]);
    // Whoever books in between changes what is there, and then the first try is refused or shown anew.
    await Promise.all([s.again(made.id, newer).catch(() => null), ...Array.from({ length: 40 }, (_, i) => s.book(id, at(i % 10, 13), at(i % 10, 14)))]);
    await s.again(made.id, newer);
    const all = await s.booked(id);
    expect(all.filter((b) => b.start % DAY === 13 * HOUR)).toHaveLength(10);
    expect(all.every((b, i) => i === 0 || b.start >= the(all[i - 1]).end)).toBe(true);
  });

  test("deltat fails in the middle: nothing is left behind", async () => {
    const s = site();
    const real = s.dt.bookings.create.bind(s.dt.bookings);
    const calls = { n: 0 };
    const create = spyOn(s.dt.bookings, "create").mockImplementation((items) => ((calls.n += 1) === 2 ? Promise.reject(new Error("connection lost")) : real(items)));
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    const many = Array.from({ length: 900 }, (_, i) => ({ uid: `m${i}`, start: at(Math.floor(i / 24), i % 24), end: at(Math.floor(i / 24), i % 24, 45) }));
    expect(refusal(await s.bring(many))).toContain("nothing was created");
    create.mockRestore();
    quiet.mockRestore();
    expect([s.registry.listOwned(OWNER), await s.dt.resources.get()]).toEqual([[], []]);
    expect(rowsOnDisk(s.files.details)).toEqual([]);
    expect(must(await s.bring(many)).import.open).toBe(true);
  });

  test("deltat fails in the middle of switching: it stays closed, and doing it again finishes it", async () => {
    const s = site();
    const made = must(await s.copyOf(fromIcs(tenDays()), { week: EVERY_DAY })).import;
    const newer: Look = { source: fromIcs([...tenDays(), { uid: "since", start: at(0, 15), end: at(0, 16) }]), nothingChanged: false, gone: "keep", rooms: {}, freeDays: {}, until: null };
    const create = spyOn(s.dt.bookings, "create").mockRejectedValue(new Error("connection lost"));
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    const { seen } = must(await s.service.look(OWNER, made.id, newer));
    expect(refusal(await s.service.switchOver(OWNER, made.id, { ...newer, seen, notCopied: 0 }))).toContain("do the same again");
    create.mockRestore();
    quiet.mockRestore();
    expect(s.service.list(OWNER)[0]?.open).toBe(false);
    await s.agree(made.id, newer);
    expect(await s.booked(the(made.calendars[0]).id)).toHaveLength(11);
  });

  test("no room left for so many: the owner hears that, and nothing is left behind", async () => {
    const s = site();
    const full = spyOn(s.details, "put").mockRejectedValue(new DetailsFull("site", "full"));
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    expect(refusal(await s.bring(tenDays()))).toContain("no room");
    full.mockRestore();
    quiet.mockRestore();
    expect(s.registry.listOwned(OWNER)).toEqual([]);
  });

  test("only so many a day for one owner, and looking or asking for the same again costs none", async () => {
    const s = site({ importsPerDay: 1 });
    const source = fromIcs(tenDays());
    must(await s.copyOf(source));
    must(await s.copyOf(source));
    const other = fromIcs([{ uid: "other", start: at(3, 9), end: at(3, 10) }]);
    must(await s.service.preview(OWNER, { source: other, choices: {}, browserZone: UTC }));
    expect(refusal(await s.copyOf(other))).toContain("10 old calendars a day");
    must(await s.copyOf(other, {}, "https://issuer.test#another"));
  });

  test("the site dies in the middle: the next start removes the half, and only that", async () => {
    const s = site();
    const whole = must(await s.copyOf(fromIcs(tenDays()))).import;
    // What such an import has on disk at that moment.
    const half = must(await s.calendars.create(OWNER, { name: "Half", timezone: UTC, notOpenYet: "loading" }));
    await s.dt.bookings.create([{ resourceId: half.id, start: at(0, 9), end: at(0, 10) }]);
    const registry = openBookableRegistry(s.files.registry);
    expect(refusal(await holdSlot({ ...s.booking, registry }, half.id, at(3, 12), at(3, 13), OWNER))).toBe(NOT_OPEN_YET);
    await createImportService({ ...s.deps, registry, imports: openImports(s.files.imports), underway: openUnderway(`${s.files.underway}-after`) }).finish();
    expect(registry.list().map((r) => [r.id, r.notOpenYet])).toEqual([[the(whole.calendars[0]).id, "old calendar"]]);
    expect(await s.dt.resources.find(half.id)).toBeNull();
  });

  test.each(["before", "after"])("the site dies while deltat makes a calendar, %s it is made: the next start finds it and removes it", async (when) => {
    const s = site();
    const real = s.dt.resources.create.bind(s.dt.resources);
    const reached = Promise.withResolvers<void>();
    // The answer never comes: nothing after this line ever runs, as when the process is gone.
    const create = spyOn(s.dt.resources, "create").mockImplementation(async (opts) => {
      if (when === "after") await real(opts);
      reached.resolve();
      return new Promise(() => {});
    });
    // An owner of its own: this one waits for ever, and everything else they do waits behind it.
    void s.copyOf(fromIcs(tenDays()), {}, `https://issuer.test#cut-off-${when}`);
    await reached.promise;
    create.mockRestore();
    expect(await s.dt.resources.get()).toHaveLength(when === "after" ? 1 : 0);

    const registry = openBookableRegistry(s.files.registry);
    expect(registry.list().map((r) => r.notOpenYet)).toEqual(["loading"]);
    await createImportService({ ...s.deps, registry, imports: openImports(s.files.imports), underway: openUnderway(`${s.files.underway}-after`) }).finish();
    expect([registry.list(), await s.dt.resources.get()]).toEqual([[], []]);
  });

  test.each(["never got there", "answered too late"])("deltat %s: no calendar is left behind", async (how) => {
    const s = site();
    const real = s.dt.resources.create.bind(s.dt.resources);
    const create = spyOn(s.dt.resources, "create").mockImplementation(async (opts) => {
      if (how === "answered too late") await real(opts);
      throw new Error("connection lost");
    });
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    expect((await s.copyOf(fromIcs(tenDays()))).ok).toBe(false);
    create.mockRestore();
    quiet.mockRestore();
    expect([s.registry.list(), await s.dt.resources.get()]).toEqual([[], []]);
  });
});

describe.skipIf(!enabled)("cut off in the middle, and gone on with", () => {
  const COURTS = ["Court 1", "Court 2", "Court 3"];
  const games = COURTS.flatMap((court, i) => Array.from({ length: 5 }, (_, day): Old => ({ uid: `${court}-${day}`, start: at(day, 9 + i), end: at(day, 10 + i), title: `Game ${i + 1}`, rooms: [court] })));
  const copyCourts = async (s: ReturnType<typeof site>, events: readonly Old[] = games) => must(await s.copyOf(fromIcs(events), { week: EVERY_DAY, splitBy: "room" })).import;
  /** Another process on the same files: the next start, or one beside the first that is still running. */
  const process = (s: ReturnType<typeof site>, { beside = false } = {}) => {
    const registry = openBookableRegistry(s.files.registry);
    const service = createImportService({ ...s.deps, registry, details: openBookingDetailsStore(s.files.details), imports: openImports(s.files.imports), underway: openUnderway(beside ? s.files.underway : `${s.files.underway}-after`) });
    return { registry, service };
  };
  const states = (registry: ReturnType<typeof site>["registry"]) => registry.listOwned(OWNER).map((r) => r.notOpenYet);
  const quietly = async <T>(work: () => Promise<T>): Promise<T> => {
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    return work().finally(() => quiet.mockRestore());
  };
  const newerFile = (events: readonly Old[], rooms: Look["rooms"] = {}): Look => ({ source: fromIcs(events), nothingChanged: false, gone: "keep", rooms, freeDays: {}, until: null });

  test("right after the import was written down: the next start keeps every room", async () => {
    const s = site();
    const made = await copyCourts(s);
    // What the disk has when the process dies between that and the second room.
    made.calendars.slice(1).forEach(({ id }) => s.registry.updateOwned(id, OWNER, { notOpenYet: "loading" }));
    const next = process(s);
    await next.service.finish();
    expect(states(next.registry)).toEqual(["old calendar", "old calendar", "old calendar"]);
    for (const { id } of made.calendars) expect(await s.booked(id)).toHaveLength(5);
  });

  test("after the yes: the list says what is true, it can't be taken back, and the next start opens the rest", async () => {
    const s = site();
    const made = await copyCourts(s);
    const { seen } = must(await s.service.look(OWNER, made.id, NOTHING_CHANGED));
    const yes = { ...NOTHING_CHANGED, seen, notCopied: 0 };
    const real = s.registry.updateOwned.bind(s.registry);
    const second = the(made.calendars[1]).id;
    const update = spyOn(s.registry, "updateOwned").mockImplementation((id, owner, patch) => {
      if (id === second) throw new Error("the process is gone");
      return real(id, owner, patch);
    });
    expect(refusal(await quietly(() => s.service.switchOver(OWNER, made.id, yes)))).toContain("the rest opens by itself");
    expect(the(s.service.list(OWNER)[0])).toMatchObject({ open: false, opening: true, calendars: [{ open: true }, { open: false }, { open: false }] });
    expect(refusal(await s.service.undo(OWNER, made.id))).toContain("It is opening");
    update.mockRestore();

    const next = process(s);
    await next.service.finish();
    expect(states(next.registry)).toEqual([null, null, null]);
    expect(the(next.service.list(OWNER)[0])).toMatchObject({ open: true, opening: false });
    // The answer to the first yes got lost, so they say it again.
    expect(must(await next.service.switchOver(OWNER, made.id, yes))).toMatchObject({ switched: true, import: { open: true } });
  });

  test.each([["not cut off", false], ["cut off after the yes", true]] as const)("an old yes with a newer file, the switch %s: nobody hears that it is done, and the new differences come back", async (_name, isCut) => {
    const s = site();
    const made = must(await s.copyOf(fromIcs(tenDays()), { week: EVERY_DAY })).import;
    const id = the(made.calendars[0]).id;
    const look: Look = { ...NOTHING_CHANGED, source: fromIcs(tenDays()), nothingChanged: false };
    const yes = { ...look, seen: must(await s.service.look(OWNER, made.id, look)).seen, notCopied: 0 };
    if (isCut) {
      const update = spyOn(s.registry, "updateOwned").mockImplementation(() => {
        throw new Error("the process is gone");
      });
      expect(refusal(await quietly(() => s.service.switchOver(OWNER, made.id, yes)))).toContain("the rest opens by itself");
      update.mockRestore();
    } else expect(must(await s.service.switchOver(OWNER, made.id, yes)).switched).toBe(true);

    const newer = { ...yes, source: fromIcs([...tenDays(), { uid: "since", start: at(3, 15), end: at(3, 16), title: "Since" }]) };
    const answer = must(await s.service.switchOver(OWNER, made.id, newer));
    if (answer.switched) throw new Error("the newer file was not read");
    expect(whatIn(answer.difference.added)).toEqual(["Since"]);
    expect(answer.difference.seen).not.toBe(yes.seen);
    // The same yes as before is still done already.
    expect(must(await s.service.switchOver(OWNER, made.id, yes)).switched).toBe(true);
    expect(must(await s.service.switchOver(OWNER, made.id, { ...newer, seen: answer.difference.seen })).switched).toBe(true);
    expect(refusal(await s.hold(id, at(3, 15), at(3, 16)))).not.toBeNull();
  });

  test.each([["closed", false], ["open", true]] as const)("while it copies into a calendar that is %s: the next start takes the wide opening away again", async (_name, isOpen) => {
    const s = site();
    const made = must(await s.copyOf(fromIcs(tenDays()), { week: EVERY_DAY })).import;
    const id = the(made.calendars[0]).id;
    if (isOpen) await s.agree(made.id, NOTHING_CHANGED);
    const hours = (await s.dt.rules.get(id)).length;
    // Killed, a process takes nothing away any more.
    const keep = spyOn(s.dt.rules, "delete").mockRejectedValue(new Error("the process is gone"));
    const newer = newerFile([...tenDays(), { uid: "night", start: at(3, 2), end: at(3, 3) }]);
    await quietly(async () => s.service.switchOver(OWNER, made.id, { ...newer, seen: must(await s.service.look(OWNER, made.id, newer)).seen, notCopied: 0 }));
    keep.mockRestore();
    expect(await s.dt.rules.get(id)).toHaveLength(hours + 1);
    if (!isOpen) expect((await openTime(s.booking, id, at(0, 0), at(9, 0))).spans).toEqual([]);

    const next = process(s);
    await next.service.finish();
    expect(await s.dt.rules.get(id)).toHaveLength(hours);
    // This one is alive after all, and needs no start.
    await s.service.finish();
    expect(await s.dt.rules.get(id)).toHaveLength(hours);
  });

  test("while it is taken back: it is gone for its owner, and the next start removes the rest", async () => {
    const s = site();
    const made = await copyCourts(s);
    const real = s.dt.resources.delete.bind(s.dt.resources);
    const second = the(made.calendars[1]).id;
    const remove = spyOn(s.dt.resources, "delete").mockImplementation(async (id) => {
      if (id === second) throw new Error("connection lost");
      return real(id);
    });
    must(await quietly(() => s.service.undo(OWNER, made.id)));
    expect([s.service.list(OWNER), s.registry.listOwned(OWNER).length]).toEqual([[], 2]);
    remove.mockRestore();
    const next = process(s);
    await next.service.finish();
    expect([next.registry.list(), await s.dt.resources.get(), openImports(s.files.imports).list()]).toEqual([[], [], []]);
  });

  test("a second process leaves a copy alone that is still running, and sees it once it is there", async () => {
    const s = site();
    const real = s.dt.bookings.create.bind(s.dt.bookings);
    const [reached, goOn] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const create = spyOn(s.dt.bookings, "create").mockImplementation(async (items) => {
      reached.resolve();
      await goOn.promise;
      return real(items);
    });
    const copying = copyCourts(s);
    await reached.promise;
    const second = process(s, { beside: true });
    await second.service.finish();
    expect(states(second.registry)).toEqual(["loading", "loading", "loading"]);
    goOn.resolve();
    const made = await copying;
    create.mockRestore();
    await second.service.finish();
    expect(second.service.list(OWNER)).toMatchObject([{ id: made.id, open: false, calendars: [{ open: false }, { open: false }, { open: false }] }]);
    for (const { id } of made.calendars) expect(await s.booked(id)).toHaveLength(5);
  });

  test("deltat dies during a copy: what is left goes as soon as it is back, without a restart", async () => {
    const s = site();
    const gone = () => Promise.reject(new Error("connection lost"));
    const down = [spyOn(s.dt.bookings, "create").mockImplementation(gone), spyOn(s.dt.resources, "delete").mockImplementation(gone)];
    await quietly(async () => {
      expect((await s.copyOf(fromIcs(games), { splitBy: "room" })).ok).toBe(false);
      await s.service.finish();
    });
    expect(states(s.registry)).toEqual(["loading", "loading", "loading"]);
    down.forEach((d) => d.mockRestore());
    await s.service.finish();
    expect([s.registry.list(), await s.dt.resources.get()]).toEqual([[], []]);
  });

  test("bookings of a room that was deleted here are named and counted, with a newer export and without", async () => {
    const s = site();
    const made = await copyCourts(s);
    must(await deleteOwnedCalendar(s.mine, { id: the(made.calendars[1]).id, owner: OWNER }));
    expect(must(await s.service.look(OWNER, made.id, NOTHING_CHANGED)).unsure.lines).toMatchObject([{ what: "Court 2", copied: false, reason: expect.stringContaining("deleted here") }]);
    const look = newerFile(games);
    const difference = must(await s.service.look(OWNER, made.id, look));
    expect(difference.unsure.lines).toHaveLength(5);
    expect(difference.unsure.lines[0]).toMatchObject({ what: "Game 2", in: "Court 2", copied: false, reason: expect.stringContaining("deleted here") });
    expect(refusal(await s.service.switchOver(OWNER, made.id, { ...look, seen: difference.seen, notCopied: 0 }))).toContain("5 entries");
    expect((await s.agree(made.id, look)).import.open).toBe(true);
  });

  test("a room that was left out once stays named at every later export", async () => {
    const s = site();
    const made = await copyCourts(s);
    const sauna = (day: number): Old => ({ uid: `s${day}`, start: at(day, 18), end: at(day, 19), title: `Sauna ${day}`, rooms: ["Sauna"] });
    const first = await s.agree(made.id, newerFile([...games, sauna(0)], { Sauna: [] }));
    expect(first.difference.unsure.lines).toMatchObject([{ what: "Sauna 0", copied: false }]);
    const { difference } = await s.agree(made.id, newerFile([...games, sauna(0), sauna(1)]));
    expect(difference.unsure.lines).toMatchObject([{ what: "Sauna 0", in: "Sauna", copied: false }, { what: "Sauna 1", copied: false, reason: expect.stringContaining("left out") }]);
  });

  test("whole days that were left out are named at the switch too", async () => {
    const s = site();
    const holiday: Old = { uid: "h", start: at(8, 0), end: at(9, 0), title: "Holiday", wholeDay: true };
    const made = must(await s.copyOf(fromIcs([...tenDays(), holiday]), { wholeDays: "leave out" })).import;
    expect(must(await s.service.look(OWNER, made.id, newerFile([...tenDays(), holiday]))).unsure.lines).toMatchObject([{ what: "Holiday", copied: false, reason: expect.stringContaining("whole days") }]);
  });

  test("nothing opens while deltat has less than the old calendar and nobody was told", async () => {
    const s = site();
    const made = must(await s.copyOf(fromIcs(tenDays()), { week: EVERY_DAY })).import;
    const look = newerFile([...tenDays(), { uid: "new", start: at(4, 15), end: at(4, 16), title: "Sold since" }]);
    // Says it was written, and it wasn't.
    const create = spyOn(s.dt.bookings, "create").mockImplementation(async () => []);
    const { seen } = must(await s.service.look(OWNER, made.id, look));
    const refused = await quietly(() => s.service.switchOver(OWNER, made.id, { ...look, seen, notCopied: 0 }));
    expect(refusal(refused)).toContain("“Sold since”");
    expect(the(s.service.list(OWNER)[0])).toMatchObject({ open: false, opening: false });
    create.mockRestore();
    expect((await s.agree(made.id, look)).import.open).toBe(true);
  });

  test("names of what was not copied go after 30 days, and how many there are stays", async () => {
    const clock = { now: Date.now() };
    const s = site({ now: () => clock.now });
    const noEnd: Old = { uid: "x", start: at(40, 9), end: at(40, 9), title: "Private matter" };
    const made = must(await s.copyOf(fromIcs([...tenDays(), noEnd]))).import;
    expect(made.text).toMatchObject({ deleted: false });
    clock.now += 29 * DAY;
    await s.service.finish();
    expect(textOnDisk(s.files.imports)).toContain("Private matter");
    clock.now += 2 * DAY;
    await s.service.finish();
    expect(textOnDisk(s.files.imports)).not.toContain("Private matter");
    expect(the(s.service.list(OWNER)[0]).text).toMatchObject({ deleted: true });
    const { difference } = await s.agree(made.id, NOTHING_CHANGED);
    expect(difference.unsure).toMatchObject({ count: 1, lines: [{ what: "Text deleted", copied: false }] });
  });
});

describe.skipIf(!enabled)("closed to everybody until it is switched on, and then not", () => {
  const LISTED = { kind: "sport/tennis-court", place: "Cologne", lat: 50.94, lon: 6.96, website: "studio.example" };
  const AROUND: SearchQuery = { lat: 50.94, lon: 6.96, km: 5, kind: null, maxPriceCents: null, people: null, day: new Date(at(0, 0)).toISOString().slice(0, 10), days: 1, from: "00:00", to: "24:00" };
  const anna = { account: "https://issuer.test#anna", address: "192.0.2.1" };

  test.each([
    ["the search", async (s: ReturnType<typeof site>, id: string) => must(await searchCalendars({ dt: s.dt, registry: s.registry, now: Date.now }, AROUND)).hits.some((h) => h.id === id)],
    [
      "what other servers are told",
      async (s: ReturnType<typeof site>) => {
        const key = await openSigningKey(join(scratchDir, `key-${randomUUID()}.json`));
        return (await listingsDocument({ dt: s.dt, registry: s.registry, key, address: "https://here.example", name: "Here", assistants: true, operatorsOnly: true, now: Date.now })).listings.length === 1;
      },
    ],
    ["the times an assistant is given", async (s: ReturnType<typeof site>, id: string) => (await s.direct.free(anna.account, id, new Date(at(0, 0)).toISOString().slice(0, 10))).ok],
    ["an assistant's hold", async (s: ReturnType<typeof site>, id: string) => (await s.direct.hold(anna, { calendarId: id, names: [], start: at(0, 13), agreedCents: null })).ok],
  ])("%s", async (_name, isThere) => {
    const s = site();
    const made = must(await s.copyOf(fromIcs(tenDays()), { week: EVERY_DAY, slotMinutes: 60 })).import;
    const id = the(made.calendars[0]).id;
    must(await s.calendars.setListing(OWNER, id, LISTED));
    expect(await isThere(s, id)).toBe(false);
    await s.agree(made.id, NOTHING_CHANGED);
    expect(await isThere(s, id)).toBe(true);
  });

  test("a hold on several tables in one go, also together with something that is open", async () => {
    const s = site();
    const rooms = fromIcs(["Room 1", "Room 2"].map((r, i): Old => ({ uid: r, start: at(0, 9), end: at(0, 10), title: `Class ${i}`, rooms: [r] })));
    const made = must(await s.copyOf(rooms, { week: EVERY_DAY, slotMinutes: 60, splitBy: "room", as: "tables" })).import;
    const tables = resourceIdsOf(the(s.registry.get(the(made.calendars[0]).id))).slice(1);
    expect(tables).toHaveLength(2);
    const both = () => holdTogether(s.booking, tables, at(0, 13), at(0, 14), anna.account);
    expect(refusal(await both())).toBe(GONE.error);
    // Nor what its tables are called.
    expect(refusal(await s.direct.hold(anna, { calendarId: the(made.calendars[0]).id, names: ["Room 9"], start: at(0, 13), agreedCents: null }))).not.toContain("Room 9");
    expect(Object.values(await s.dt.holds.getMany(tables)).flat()).toEqual([]);
    await s.agree(made.id, NOTHING_CHANGED);
    must(await both());
  });

  test("with rules of its own: they open no way in while it is closed, and hold once it is open", async () => {
    const s = site();
    const lessons = [9, 10].map((hour): Old => ({ uid: `two-${hour}`, start: at(0, hour), end: at(0, hour + 1), title: "Lesson", guest: "Anna" }));
    const made = must(await s.copyOf(fromIcs([...tenDays().slice(1), ...lessons]), { week: EVERY_DAY, slotMinutes: 60 })).import;
    const id = the(made.calendars[0]).id;
    const day = (n: number) => new Date(at(n, 0)).toISOString().slice(0, 10);
    const setRules = (change: BookingRulesInput, mode?: "instant" | "request" | "soon") => setOwnedBookingRules(s.mine, { id, owner: OWNER, change, mode });
    const contact = { name: "Anna", email: "anna@example.org", emailVerified: true };
    must(await s.calendars.setListing(OWNER, id, LISTED));
    expect(s.registry.get(id)?.rules).toEqual(DEFAULT_RULES);
    const ruled = must(await setRules({ ahead: { kind: "dates", from: day(0), to: day(4) }, bookingsPerDay: 3, bookingsPerPerson: 1, questions: [{ kind: "short_text", label: "Club", required: true }] }));
    const club = the(ruled.rules.questions[0]).id;

    const passes = createBookingPassService({ ...s.mine, openHolds: s.booking.openHolds, requests: s.booking.requests, store: openBookingPassStore(join(scratchDir, `passes-${randomUUID()}.json`)), lookups: createRateLimiter({ limit: 1_000, windowMs: HOUR }), notify: async () => {} });
    const waysIn = async (token: string | null) => {
      const key = await openSigningKey(join(scratchDir, `key-${randomUUID()}.json`));
      const listed = await listingsDocument({ dt: s.dt, registry: s.registry, key, address: "https://here.example", name: "Here", assistants: true, operatorsOnly: true, now: Date.now });
      const page = await openTime(s.booking, id, at(1, 0), at(2, 0), null);
      return {
        page: page.spans.length > 0,
        times: (await s.direct.free(anna.account, id, day(1))).ok,
        assistant: (await s.direct.hold(anna, { calendarId: id, names: [], start: at(1, 12), agreedCents: null })).ok,
        held: (await holdSlot(s.booking, id, at(1, 13), at(1, 14), OTHER)).ok,
        together: (await holdTogether(s.booking, [id], at(1, 14), at(1, 15), `https://issuer.test#${randomUUID()}`)).ok,
        meetingTimes: (await s.mine.meetings.freeTimes({ calendarId: id, start: at(1, 0), end: at(2, 0), account: OTHER })).ok,
        asked: (await s.mine.meetings.request({ calendarId: id, requester: OTHER, contact, start: at(1, 15), end: at(1, 16), answers: { [club]: "Go" } })).ok,
        withPass: token !== null && (await passes.hold({ token, caller: OTHER, start: at(1, 16) })).ok,
        search: must(await searchCalendars({ dt: s.dt, registry: s.registry, now: Date.now }, { ...AROUND, day: day(1) })).hits.length > 0,
        listing: listed.listings.length > 0,
      };
    };
    const pass = passes.create({ owner: OWNER, calendarId: id, from: at(1, 0), to: at(2, 0) });
    const token = pass.ok ? pass.value.token : null;
    for (const mode of ["request", "soon", "instant"] as const) {
      must(await setRules({}, mode));
      expect({ mode, in: Object.entries(await waysIn(token)).filter(([, isIn]) => isIn) }).toEqual({ mode, in: [] });
      // Whatever a rule says about the days, no hour is open in deltat either.
      expect(await s.dt.rules.get(id)).toEqual([]);
    }
    expect(await s.dt.holds.get(id)).toEqual([]);

    await s.agree(made.id, NOTHING_CHANGED);
    const book = async (start: number, account: string, answers: Record<string, string> = { [club]: "Go" }) => {
      const held = await holdSlot(s.booking, id, start, start + HOUR, account);
      return held.ok ? commitHold(s.booking, id, held.value.holdId, "Walk-in", null, account, answers) : held;
    };
    expect(await book(at(0, 12), anna.account, {})).toMatchObject({ ok: false, fields: { [club]: "This has to be answered." } });
    for (const { holdId } of s.booking.openHolds.on([id])) await releaseHold(s.booking, id, holdId);
    // The two lessons of the old calendar take up the day: a third fits, a fourth does not.
    must(await book(at(0, 13), anna.account));
    expect(refusal(await book(at(0, 14), OTHER))).toContain("is full");
    // They are nobody's here, so they do not count for whoever books, whose own do.
    must(await book(at(1, 11), OTHER));
    expect(refusal(await book(at(2, 12), OTHER))).toContain("One person can have 1 booking");
    // What was copied from beyond the last day stays, and nobody was asked anything for it.
    expect(refusal(await book(at(5, 12), "https://issuer.test#new"))).toContain("This can be booked for the days");
    expect(await s.booked(id)).toHaveLength(9 + 2 + 2);
    const copied = (await s.details.forCalendars([id])).filter((d) => d.account === null);
    expect(copied.map((d) => d.answers ?? null)).toEqual(Array.from({ length: 11 }, () => null));

    // Each way in that was tried above does lead in, so its refusal was because the calendar was closed.
    must(await setRules({ bookingsPerPerson: null, bookingsPerDay: null }));
    expect(Object.entries(await waysIn(token)).flatMap(([way, isIn]) => (isIn ? [] : [way]))).toEqual(["meetingTimes", "asked"]);
    must(await setRules({}, "request"));
    expect(await waysIn(null)).toMatchObject({ meetingTimes: true, asked: true });
  });

  test("with rules of its own, split into tables: none of them can be held before it opens", async () => {
    const s = site();
    const rooms = fromIcs(["Room 1", "Room 2"].map((r, i): Old => ({ uid: r, start: at(0, 9), end: at(0, 10), title: `Class ${i}`, rooms: [r] })));
    const made = must(await s.copyOf(rooms, { week: EVERY_DAY, slotMinutes: 60, splitBy: "room", as: "tables" })).import;
    const id = the(made.calendars[0]).id;
    must(await setOwnedBookingRules(s.mine, { id, owner: OWNER, change: { mostTogether: 1, bookingsPerDay: 2 } }));
    const [first = "", second = ""] = resourceIdsOf(the(s.registry.get(id))).slice(1);
    const day = new Date(at(0, 0)).toISOString().slice(0, 10);
    expect(await readPlaceDay(s.booking, id, day, OTHER)).toEqual([]);
    expect(refusal(await holdSlot(s.booking, first, at(0, 13), at(0, 14), OTHER))).toBe(GONE.error);

    await s.agree(made.id, NOTHING_CHANGED);
    expect(refusal(await holdTogether(s.booking, [first, second], at(1, 13), at(1, 14), OTHER))).not.toBeNull();
    must(await holdSlot(s.booking, first, at(1, 13), at(1, 14), OTHER));
    // Two classes were copied into that day, and the calendar takes two.
    expect(refusal(await holdSlot(s.booking, second, at(0, 13), at(0, 14), OTHER))).toContain("is full");
  });
});

describe.skipIf(!enabled)("the guests of the old calendar", () => {
  const guests = () => Array.from({ length: 4 }, (_, d): Old => ({ uid: `g${d}`, start: at(d, 9), end: at(d, 10), title: "Lesson", guest: `Guest${d}` }));

  test("hear nothing from this site, whatever is done, and the owner is told that they were not told", async () => {
    const s = site();
    const made = must(await s.copyOf(fromIcs(guests()), { week: EVERY_DAY, slotMinutes: 60 })).import;
    const id = the(made.calendars[0]).id;
    expect((await s.details.forCalendars([id])).map((d) => [d.email, d.guestUntold, d.account])).toEqual(guests().map((g) => [`${the(g.guest).toLowerCase()}@example.com`, true, null]));
    const newer: Look = { source: fromIcs(guests().slice(1).map((g, i) => (i === 0 ? { ...g, start: at(1, 11), end: at(1, 12) } : g))), nothingChanged: false, gone: "remove", rooms: {}, freeDays: {}, until: null };
    await s.agree(made.id, newer);
    const [first] = await s.booked(id);
    expect(must(await cancelOwnedBooking(s.mine, { id, owner: OWNER, bookingId: the(first).id }))).toEqual({ guestIsMailed: false, refunded: false, stillTaken: [] });
    must(await deleteOwnedCalendar(s.mine, { id, owner: OWNER }));

    const other = must(await s.copyOf(fromIcs(guests()), { name: "Again" })).import;
    must(await s.service.undo(OWNER, other.id));
    expect(s.mailed).toEqual([]);
  });

  test("while somebody who booked here hears of it when that is cancelled", async () => {
    const s = site();
    const id = the(must(await s.bring(guests(), { week: EVERY_DAY, slotMinutes: 60 })).import.calendars[0]).id;
    const anna = "https://issuer.test#anna";
    const held = must(await holdSlot(s.booking, id, at(0, 13), at(0, 14), anna));
    must(await commitHold(s.booking, id, held.holdId, "Anna", "anna@example.com", anna));
    const hers = the((await s.booked(id)).find((b) => b.start === at(0, 13)));
    s.mailed.length = 0;
    expect(must(await cancelOwnedBooking(s.mine, { id, owner: OWNER, bookingId: hers.id })).guestIsMailed).toBe(true);
    expect(s.mailed.map((m) => m.guest?.email)).toEqual(["anna@example.com"]);
  });

  test("a copied booking is nobody's own here, not even the owner's, and counts against nobody's holds", async () => {
    const s = site();
    const id = the(must(await s.bring(guests(), { week: EVERY_DAY, slotMinutes: 60 })).import.calendars[0]).id;
    expect(must(await listMyBookings({ ...s.mine, openHolds: s.booking.openHolds }, OWNER))).toEqual([]);
    for (const hour of [13, 14]) must(await s.hold(id, at(0, hour), at(0, hour + 1), "guest0"));
  });
});

/** The same numbers every run, so that a failure can be looked at. */
const random = (seed: number) => {
  const state = { n: seed };
  return (below: number) => {
    state.n = (state.n * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state.n / 2_147_483_648) * below);
  };
};

describe.skipIf(!enabled)("two entries of the old calendar at the same time", () => {
  type Site = ReturnType<typeof site>;
  const fair: Old = { uid: "fair", start: at(3, 9), end: at(3, 17), title: "Fair" };
  const visit: Old = { uid: "visit", start: at(3, 12), end: at(3, 13), title: "Visit" };
  const opened = async (s: Site, events: readonly Old[], choices: Choices = {}) => {
    const made = must(await s.bring([...tenDays(8), ...events], { week: EVERY_DAY, ...choices })).import;
    return { made, id: the(made.calendars[0]).id };
  };
  /** Everything the owner sees on that day, whole and by name. */
  const seen = async (s: Site, id: string, day = 3) => {
    const { bookings, oldEntries } = must(await getOwnedCalendar(s.mine, { id, owner: OWNER }));
    const pieces = new Set(oldEntries.flatMap((e) => e.pieces));
    return [...oldEntries, ...bookings.filter((b) => !pieces.has(b.id))]
      .filter((b) => b.start < at(day + 1, 0) && b.end > at(day, 9))
      .sort((a, b) => a.start - b.start || b.end - a.end)
      .map((b) => ({ id: b.id, what: `${b.who?.name} ${wall(b.start).slice(11)}-${wall(b.end).slice(11)}` }));
  };
  const said = async (s: Site, id: string, day?: number) => (await seen(s, id, day)).map((b) => b.what);
  const cancel = async (s: Site, id: string, name: string) => must(await cancelOwnedBooking(s.mine, { id, owner: OWNER, bookingId: the((await seen(s, id)).find((b) => b.what.startsWith(name))).id }));
  const free = async (s: Site, id: string, day = 3) => {
    const hours: number[] = [];
    for (let hour = 9; hour < 20; hour += 1) {
      const held = await holdSlot(s.booking, id, at(day, hour), at(day, hour + 1), `https://issuer.test#${randomUUID()}`);
      if (!held.ok) continue;
      hours.push(hour);
      await s.dt.holds.release(held.value.holdId);
    }
    return hours;
  };

  test("one inside another stays taken when the owner cancels the outer one, and is shown with its time and name", async () => {
    const s = site();
    const { id } = await opened(s, [fair, visit]);
    expect(await said(s, id)).toEqual(["Fair 09:00-17:00", "Visit 12:00-13:00"]);
    await cancel(s, id, "Fair");
    expect(await said(s, id)).toEqual(["Visit 12:00-13:00"]);
    expect(await free(s, id)).toEqual([9, 10, 11, 13, 14, 15, 16, 17, 18, 19]);
    // And goes when it is cancelled itself.
    await cancel(s, id, "Visit");
    expect([await said(s, id), (await free(s, id)).length]).toEqual([[], 11]);
  });

  test("the inner one can be cancelled first, and then goes with nothing left of it", async () => {
    const s = site();
    const { id } = await opened(s, [fair, visit]);
    await cancel(s, id, "Visit");
    expect([await said(s, id), await free(s, id)]).toEqual([["Fair 09:00-17:00"], [17, 18, 19]]);
    await cancel(s, id, "Fair");
    expect(await free(s, id)).toHaveLength(11);
  });

  test("over MCP too", async () => {
    const s = site();
    const { id } = await opened(s, [fair, visit]);
    const day = wall(at(3, 0)).slice(0, 10);
    const list = async () => must(await s.calendars.bookings(OWNER, { calendarId: id, fromDay: day, toDay: day, limit: 50 })).bookings.filter((b) => b.start >= at(3, 9));
    expect((await list()).map((b) => [b.who?.name, b.start, b.end])).toEqual([["Fair", fair.start, fair.end], ["Visit", visit.start, visit.end]]);
    must(await s.calendars.cancelBooking(OWNER, id, the((await list())[0]).id));
    expect((await list()).map((b) => [b.who?.name, b.start, b.end])).toEqual([["Visit", visit.start, visit.end]]);
    expect(refusal(await s.hold(id, visit.start, visit.end))).not.toBeNull();
  });

  test("partly overlapping, each keeps its whole time when the other goes", async () => {
    for (const [goes, stays, left] of [["Early", "Late 11:00-14:00", [9, 10, 14, 15, 16, 17, 18, 19]], ["Late", "Early 09:00-12:00", [12, 13, 14, 15, 16, 17, 18, 19]]] as const) {
      const s = site();
      const { id } = await opened(s, [{ uid: "e", start: at(3, 9), end: at(3, 12), title: "Early" }, { uid: "l", start: at(3, 11), end: at(3, 14), title: "Late" }]);
      expect(await said(s, id)).toEqual(["Early 09:00-12:00", "Late 11:00-14:00"]);
      await cancel(s, id, goes);
      expect([await said(s, id), await free(s, id)]).toEqual([[stays], [...left]]);
    }
  });

  test("three inside each other, and three at the same time, go one after the other", async () => {
    const s = site();
    const { id } = await opened(s, [fair, { uid: "mid", start: at(3, 10), end: at(3, 14), title: "Middle" }, visit]);
    await cancel(s, id, "Fair");
    expect([await said(s, id), await free(s, id)]).toEqual([["Middle 10:00-14:00", "Visit 12:00-13:00"], [9, 14, 15, 16, 17, 18, 19]]);
    await cancel(s, id, "Middle");
    expect([await said(s, id), (await free(s, id)).includes(12)]).toEqual([["Visit 12:00-13:00"], false]);

    const same = site();
    const { id: other } = await opened(same, ["Ann", "Ben", "Cem"].map((title) => ({ uid: title, start: at(3, 12), end: at(3, 13), title })));
    for (const left of [2, 1]) {
      await cancel(same, other, the((await said(same, other))[0]).slice(0, 3));
      expect([(await said(same, other)).length, (await free(same, other)).includes(12)]).toEqual([left, false]);
    }
    await cancel(same, other, the((await said(same, other))[0]).slice(0, 3));
    expect(await free(same, other)).toContain(12);
  });

  test("in several rooms, on each of them by itself", async () => {
    const s = site();
    const made = must(
      await s.bring(
        [
          { ...fair, rooms: ["Room A"] },
          { uid: "other", start: at(3, 12), end: at(3, 14), title: "Other", rooms: ["Room B"] },
          { ...visit, rooms: ["Room A", "Room B"] },
        ],
        { week: EVERY_DAY, splitBy: "room" }
      )
    ).import;
    const [a, b] = made.calendars.map((c) => c.id);
    await cancel(s, the(a), "Fair");
    await cancel(s, the(b), "Other");
    for (const id of [the(a), the(b)]) expect([await said(s, id), (await free(s, id)).includes(12)]).toEqual([["Visit 12:00-13:00"], false]);
  });

  test("where two fit, the third gets the place of whoever goes, and a place its owner adds", async () => {
    const s = site();
    const three = ["Ann", "Ben", "Cem"].map((title): Old => ({ uid: title, start: at(3, 12), end: at(3, 13), title }));
    const { id } = await opened(s, three, { capacity: 2 });
    await cancel(s, id, "Ann");
    expect([(await said(s, id)).length, (await free(s, id)).includes(12)]).toEqual([2, false]);

    const other = site();
    const { id: more } = await opened(other, three, { capacity: 2 });
    must(await setOwnedCalendarShape(other.mine, { id: more, owner: OWNER, capacity: 3, bufferMinutes: 0 }));
    expect((await free(other, more)).includes(12)).toBe(false);
    expect((await other.booked(more)).filter((b) => b.start === at(3, 12))).toHaveLength(3);
  });

  test("a day off stays closed when the appointment on it is cancelled", async () => {
    const s = site();
    const { id } = await opened(s, [{ uid: "off", start: at(3, 0), end: at(4, 0), wholeDay: true, title: "Closed" }, visit]);
    await cancel(s, id, "Visit");
    expect([await said(s, id), await free(s, id)]).toEqual([["Closed 00:00-00:00"], []]);
  });

  test("the time kept free after each booking changes nothing about it", async () => {
    const s = site();
    const { made, id } = await opened(s, tenDays(8));
    must(await setOwnedCalendarShape(s.mine, { id, owner: OWNER, capacity: 1, bufferMinutes: 30 }));
    await s.again(made.id, fromIcs([...tenDays(8), fair, visit]));
    await cancel(s, id, "Fair");
    // Every hour and a half from eight on. Eleven is too soon before the visit.
    expect([await said(s, id), await free(s, id)]).toEqual([["Visit 12:00-13:00"], [14, 17]]);
    expect(refusal(await s.hold(id, at(3, 12, 30), at(3, 13, 30)))).not.toBeNull();
  });

  test("the same export once more changes nothing, before the outer one goes and after", async () => {
    const s = site();
    const { made, id } = await opened(s, [fair, visit]);
    const both = fromIcs([...tenDays(8), fair, visit]);
    expect(await s.again(made.id, both)).toMatchObject({ unchanged: 12, added: { count: 0 }, moved: { count: 0 }, changed: { count: 0 }, gone: { count: 0 }, overlaps: { count: 0 } });
    await cancel(s, id, "Fair");
    // Cancelled there as well.
    const change = await s.again(made.id, fromIcs([...tenDays(8), visit]));
    expect(change).toMatchObject({ unchanged: 11, added: { count: 0 }, gone: { count: 0 } });
    expect([await said(s, id), (await free(s, id)).includes(12)]).toEqual([["Visit 12:00-13:00"], false]);
    // Not cancelled there, so it is taken here again, and the inner one is still known.
    expect(whatIn((await s.again(made.id, both)).added)).toEqual(["Fair"]);
    await cancel(s, id, "Fair");
    expect(await said(s, id)).toEqual(["Visit 12:00-13:00"]);
  });

  test("a newer export without the outer one, or with the inner one elsewhere", async () => {
    for (const gone of ["remove", "keep"] as const) {
      const s = site();
      const { made, id } = await opened(s, [fair, visit]);
      expect(whatIn((await s.again(made.id, fromIcs([...tenDays(8), visit]), "remove")).gone)).toEqual(["Fair"]);
      expect([await said(s, id), (await free(s, id)).includes(12)]).toEqual([["Visit 12:00-13:00"], false]);
      expect(whatIn((await s.again(made.id, fromIcs(tenDays(8)), gone)).gone)).toEqual(["Visit"]);
      expect((await free(s, id)).includes(12)).toBe(gone === "remove");
    }
    const s = site();
    const { made, id } = await opened(s, [fair, visit]);
    expect(whatIn((await s.again(made.id, fromIcs([...tenDays(8), fair, { ...visit, start: at(3, 15), end: at(3, 16) }]))).moved)).toEqual(["Visit"]);
    await cancel(s, id, "Fair");
    expect((await free(s, id)).filter((h) => h >= 9 && h < 17)).toEqual([9, 10, 11, 12, 13, 14, 16]);
  });

  test("taken back, nothing of either is left", async () => {
    const s = site();
    const made = must(await s.copyOf(fromIcs([...tenDays(8), fair, visit]), { week: EVERY_DAY })).import;
    const id = the(made.calendars[0]).id;
    must(await s.service.undo(OWNER, made.id));
    expect(await s.details.forCalendars([id])).toEqual([]);
  });

  test("somebody who booked here goes: the entry of the old calendar at that time gets it", async () => {
    const s = site();
    const { made, id } = await opened(s, []);
    must(await s.book(id, at(3, 12), at(3, 13)));
    expect(whatIn((await s.again(made.id, fromIcs([...tenDays(8), visit]))).clashes)).toEqual(["Visit"]);
    await cancel(s, id, "Walk-in");
    expect([await said(s, id), (await free(s, id)).includes(12)]).toEqual([["Visit 12:00-13:00"], false]);
  });

  test("somebody who only held the time lets it go: the same", async () => {
    const s = site();
    const { made, id } = await opened(s, []);
    const held = must(await s.hold(id, at(3, 12), at(3, 13)));
    await s.again(made.id, fromIcs([...tenDays(8), visit]));
    await s.dt.holds.release(held.holdId);
    expect((await free(s, id)).includes(12)).toBe(false);
    await s.stillTaken.finish();
    expect(await s.booked(id)).toHaveLength(11);
  });

  test("cancelled past the app, or cut off right after the cancel: nobody can hold it, and the next start books it", async () => {
    const s = site();
    const { id } = await opened(s, [fair, visit]);
    await s.dt.bookings.cancel(the((await s.booked(id)).find((b) => b.start === fair.start)).id);
    expect((await free(s, id)).includes(12)).toBe(false);
    await s.stillTaken.finish();
    expect((await s.booked(id)).filter((b) => b.start === visit.start)).toHaveLength(1);
  });

  test("somebody asks to be forgotten: the time stays taken, and the name is gone", async () => {
    const s = site();
    const { id } = await opened(s, [fair, { ...visit, guest: "Vera" }]);
    expect(await said(s, id)).toContain("Vera 12:00-13:00");
    expect(await s.details.erase({ email: "vera@example.com" })).toBe(1);
    expect(textOnDisk(s.files.details)).not.toContain("era");
    await cancel(s, id, "Fair");
    expect((await free(s, id)).includes(12)).toBe(false);
  });

  test("whoever goes in whichever order, nothing that is left can be sold", async () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const s = site();
      const next = random(seed);
      const capacity = 1 + (seed % 3);
      const events = Array.from({ length: 14 }, (_, i): Old => {
        const start = at(3, 9 + next(8), 30 * next(2));
        return { uid: `r${i}`, title: `T${i}.`, start, end: start + 30 * MIN * (1 + next(8)) };
      });
      const { id } = await opened(s, events, { capacity, slotMinutes: 30 });
      const left = [...events];
      while (left.length > 0) {
        const [goes] = left.splice(next(left.length), 1);
        await cancel(s, id, the(goes?.title));
        const kept = await s.booked(id);
        for (let half = at(3, 9); half < at(4, 0); half += 30 * MIN) {
          const during = <T extends { start: number; end: number }>(list: readonly T[]) => list.filter((e) => e.start <= half && e.end > half).length;
          expect({ seed, half, left: left.length, taken: during(kept) }).toEqual({ seed, half, left: left.length, taken: Math.min(capacity, during(left)) });
        }
      }
    }
  }, 60_000);
});

describe.skipIf(!enabled)("whatever the old calendar looks like", () => {
  test("no quarter of an hour that was full there can be held here, and no free one is lost", async () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const s = site();
      const next = random(seed);
      const capacity = 1 + (seed % 3);
      const entry = (i: number): Old => {
        const start = at(next(3), 8 + next(10), 15 * next(4));
        return next(12) === 0 ? { uid: `r${i}`, title: `T${i}`, start: at(1, 0), end: at(2, 0), wholeDay: true } : { uid: `r${i}`, title: `T${i}`, start, end: start + 15 * MIN * (1 + next(8)) };
      };
      const first = Array.from({ length: 30 }, (_, i) => entry(i));
      // Some gone, some moved, some new.
      const second = [...first.filter(() => next(4) > 0).map((e, i) => (next(5) === 0 ? { ...entry(i), uid: e.uid, title: the(e.title) } : e)), ...Array.from({ length: 8 }, (_, i) => entry(100 + i))];
      const made = must(await s.bring(first, { week: EVERY_DAY, capacity, slotMinutes: 15 })).import;
      const id = the(made.calendars[0]).id;
      await s.again(made.id, fromIcs(second));

      const kept = await s.booked(id);
      for (let quarter = at(0, 8); quarter < at(3, 0); quarter += 15 * MIN) {
        const during = <T extends { start: number; end: number }>(list: readonly T[]) => list.filter((e) => e.start <= quarter && e.end > quarter);
        const old = during(second);
        const sold = old.some((e) => e.wholeDay) ? capacity : Math.min(capacity, old.length);
        expect({ seed, quarter, taken: during(kept).length }).toEqual({ seed, quarter, taken: sold });
      }
    }
  }, 60_000);

  test("an owner's own cancellation of an imported booking frees the time", async () => {
    const s = site();
    const made = must(await s.bring(tenDays(), { week: EVERY_DAY })).import;
    const id = the(made.calendars[0]).id;
    must(await cancelOwnedBooking(s.mine, { id, owner: OWNER, bookingId: the((await s.booked(id))[0]).id }));
    must(await s.hold(id, at(0, 9), at(0, 10)));
    expect(resourceIdsOf(the(s.registry.get(id)))).toEqual([id]);
  });
});
