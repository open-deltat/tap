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
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DeltaT } from "@open-deltat/client";
import { NOT_OPEN_YET, commitHold, holdSlot } from "../src/lib/bookable-service";
import { DetailsFull, openBookingDetailsStore } from "../src/lib/booking-details";
import { createImportService, type ImportDeps, type Start } from "../src/lib/import/import-service";
import { openImports } from "../src/lib/import/imports";
import type { Choices } from "../src/lib/import/understand";
import type { Read } from "../src/lib/import/source";
import { createMyCalendars } from "../src/lib/my-calendars";
import { openOpenHolds } from "../src/lib/open-holds";
import { cancelOwnedBooking, getOwnedCalendar, rollOpenHours, saveAvailability, setOwnedCalendarShape } from "../src/lib/owned-calendar-service";
import { openBookableRegistry, resourceIdsOf } from "../src/lib/public-bookables";
import { createRateLimiter } from "../src/lib/rate-limit";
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
        ...(e.wholeDay ? [`DTSTART;VALUE=DATE:${stamp(e.start).slice(0, 8)}`, `DTEND;VALUE=DATE:${stamp(e.end).slice(0, 8)}`] : [`DTSTART:${stamp(e.start)}`, `DTEND:${stamp(e.end)}`]),
        ...(e.title ? [`SUMMARY:${e.title}`] : []),
        ...(e.guest ? [`ATTENDEE;CN=${e.guest}:mailto:${e.guest.toLowerCase()}@example.com`] : []),
        "END:VEVENT",
      ]),
      "END:VCALENDAR",
      "",
    ].join("\r\n")
  );
const csv = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n"));
const wall = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");

const open: { clients: DeltaT[] } = { clients: [] };

function site({ now = Date.now, link = async () => ({ ok: false, error: "no link here" }) as const }: { now?: () => number; link?: (url: string) => Promise<Read<Uint8Array>> } = {}) {
  const dt = new DeltaT({
    host: process.env.DELTAT_INTEGRATION_HOST ?? "127.0.0.1",
    port: Number(PORT_ENV),
    database: `import${randomUUID().replaceAll("-", "")}`,
    password: process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat",
  });
  open.clients.push(dt);
  const file = (name: string) => join(scratchDir, `${name}-${randomUUID()}.json`);
  const files = { registry: file("registry"), details: file("details"), imports: file("imports") };
  const registry = openBookableRegistry(files.registry);
  const details = openBookingDetailsStore(files.details);
  const booking = { dt, registry, openHolds: openOpenHolds(file("holds")), details, payments: noPayments };
  const calendars = createMyCalendars({ dt, registry, payments: noPayments, bookingBase: null, revokePasses: async () => ({ ok: true, value: 0 }), now });
  const deps: ImportDeps = { dt, registry, details, calendars, payments: noPayments, imports: openImports(files.imports), limiter: createRateLimiter({ limit: 1_000, windowMs: HOUR }), fetchLink: link, now };
  const service = createImportService(deps);
  const bring = (events: readonly Old[], choices: Choices = {}, start: Start = { when: "now" }) =>
    service.create(OWNER, { source: { kind: "file", bytes: ics(events) }, choices, browserZone: UTC, start });
  const again = (id: string, events: readonly Old[], gone: "remove" | "keep" = "remove", apply = true) =>
    service.refresh(OWNER, id, { source: { kind: "file", bytes: ics(events) }, gone, apply });
  const hold = (id: string, start: number, end: number, person: string = randomUUID()) => holdSlot(booking, id, start, end, `https://issuer.test#${person}`);
  const book = async (id: string, start: number, end: number) => {
    const person = randomUUID();
    const held = await hold(id, start, end, person);
    return held.ok ? commitHold(booking, id, held.value.holdId, "Walk-in", null, `https://issuer.test#${person}`) : held;
  };
  const booked = async (id: string) => (await dt.bookings.get(id)).sort((a, b) => a.start - b.start || a.end - b.end);
  return { dt, registry, details, deps, service, bring, again, hold, book, booked, booking, files, calendars, mine: { dt, registry, details, payments: noPayments, now } };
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
    expect([made.name, made.state.is, summary.bookings]).toEqual(["Old studio", "open", 10]);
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
    const { import: made, summary } = must(await s.bring([...tenDays(), { uid: "x", start: at(0, 9, 30), end: at(0, 11), guest: "Ben" }, { uid: "y", start: at(1, 9), end: at(1, 10), guest: "Cem" }], { week: EVERY_DAY, capacity: 1 }));
    const id = the(made.calendars[0]).id;
    expect(summary.doubled).toHaveLength(2);
    const { bookings } = must(await getOwnedCalendar(s.mine, { id, owner: OWNER }));
    expect(bookings.filter((b) => b.start < at(1, 0)).map((b) => [b.start, b.end])).toEqual([[at(0, 9), at(0, 10)], [at(0, 10), at(0, 11)]]);
    const said = JSON.stringify(bookings.map((b) => b.who));
    expect(["Ben", "Cem"].every((name) => said.includes(name))).toBe(true);
  });

  test("a day off closes every place of a class, around who is booked already", async () => {
    const s = site();
    const day = { uid: "off", start: at(5, 0), end: at(6, 0), wholeDay: true, title: "Closed" };
    const { import: made } = must(await s.bring([...tenDays(), day], { week: EVERY_DAY, capacity: 3, slotMinutes: 60 }));
    const id = the(made.calendars[0]).id;
    for (const hour of [8, 9, 12, 19]) expect(refusal(await s.hold(id, at(5, hour), at(5, hour + 1)))).not.toBeNull();
    must(await s.hold(id, at(4, 9), at(4, 10)));
  });
});

describe.skipIf(!enabled)("several rooms in one export", () => {
  const rooms = (count: number, word: string) => [
    "Booking ID,Start,End,Name,Resource",
    ...Array.from({ length: count * 4 }, (_, i) => `${i},${wall(at(i % 4, 10))},${wall(at(i % 4, 11))},Guest ${i},${word} ${Math.floor(i / 4) + 1}`),
  ];
  const source = (lines: readonly string[]) => ({ kind: "file", bytes: csv(lines) }) as const;

  test("courts become calendars, each with its own bookings", async () => {
    const s = site();
    const made = must(await s.service.create(OWNER, { source: source(rooms(3, "Court")), choices: { week: EVERY_DAY }, browserZone: UTC, start: { when: "now" } })).import;
    expect(made.calendars.map((c) => c.name)).toEqual(["Court 1", "Court 2", "Court 3"]);
    for (const { id } of made.calendars) expect(await s.booked(id)).toHaveLength(4);
  });

  test("tables become a plan, and one that is taken doesn't take the others", async () => {
    const s = site();
    const lines = rooms(12, "Table").slice(0, -1);
    const made = must(await s.service.create(OWNER, { source: source(lines), choices: { week: EVERY_DAY }, browserZone: UTC, start: { when: "now" } })).import;
    expect([made.calendars.length, made.tables]).toEqual([1, 12]);
    const floor = the(s.registry.get(the(made.calendars[0]).id)?.floor);
    const table = (name: string) => the(floor.items.find((i) => i.name === name)).id;
    expect(refusal(await s.hold(table("Table 12"), at(2, 10), at(2, 11)))).not.toBeNull();
    must(await s.hold(table("Table 12"), at(3, 10), at(3, 11)));

    const newer = [...lines, `99,${wall(at(9, 21))},${wall(at(9, 22))},Late,Table 12`];
    expect(must(await s.service.refresh(OWNER, made.id, { source: source(newer), gone: "keep", apply: true }))).toMatchObject({ add: 1, remove: 0, unchanged: 47 });
    expect(await s.booked(table("Table 12"))).toHaveLength(4);
  });

  test("a booking without a room keeps the one it was given", async () => {
    const s = site();
    const lines = [...rooms(3, "Court"), `90,${wall(at(0, 10))},${wall(at(0, 11))},Nobody,`, `91,${wall(at(0, 14))},${wall(at(0, 15))},Somebody,`];
    const made = must(await s.service.create(OWNER, { source: source(lines), choices: { week: EVERY_DAY }, browserZone: UTC, start: { when: "now" } })).import;
    const newer = [...lines, `92,${wall(at(0, 14))},${wall(at(0, 15))},First come,Court 1`];
    const change = must(await s.service.refresh(OWNER, made.id, { source: source(newer), gone: "remove", apply: true }));
    expect([change.remove, change.unchanged]).toEqual([0, 13]);
  });
});

describe.skipIf(!enabled)("the same calendar again", () => {
  test("changes nothing when nothing changed, and only what changed otherwise", async () => {
    const s = site();
    const made = must(await s.bring(tenDays(), { week: EVERY_DAY })).import;
    const id = the(made.calendars[0]).id;
    expect(must(await s.again(made.id, tenDays()))).toMatchObject({ add: 0, remove: 0, unchanged: 10 });
    const newer = [...tenDays().slice(1), { uid: "new", start: at(0, 15), end: at(0, 16) }];
    expect(must(await s.again(made.id, newer, "remove", false))).toMatchObject({ add: 1, remove: 1 });
    expect(await s.booked(id)).toHaveLength(10);
    must(await s.again(made.id, newer));
    expect((await s.booked(id))[0]?.start).toBe(at(0, 15));
    must(await s.hold(id, at(0, 9), at(0, 10)));
  });

  test("with an export of only some days, the other bookings can stay", async () => {
    const s = site();
    const made = must(await s.bring(tenDays())).import;
    expect(must(await s.again(made.id, tenDays().slice(8), "keep"))).toMatchObject({ add: 0, remove: 0 });
    expect(await s.booked(the(made.calendars[0]).id)).toHaveLength(10);
  });

  test("somebody who booked here keeps the time, and the owner hears that it was sold twice", async () => {
    const s = site();
    const made = must(await s.bring(tenDays(), { week: EVERY_DAY })).import;
    const id = the(made.calendars[0]).id;
    must(await s.book(id, at(0, 14), at(0, 15)));
    const clash = { uid: "clash", start: at(0, 14, 30), end: at(0, 16), title: "Sold over there" };
    expect(must(await s.again(made.id, [...tenDays(), clash])).clashes).toMatchObject([{ title: "Sold over there" }]);
    expect((await s.booked(id)).filter((b) => b.start >= at(0, 14) && b.start < at(1, 0)).map((b) => [b.start, b.end])).toEqual([[at(0, 14), at(0, 15)], [at(0, 15), at(0, 16)]]);
  });

  test("the time kept free after each booking doesn't leave a sold time open", async () => {
    const s = site();
    const made = must(await s.bring([], { week: EVERY_DAY, slotMinutes: 30 })).import;
    const id = the(made.calendars[0]).id;
    must(await setOwnedCalendarShape(s.mine, { id, owner: OWNER, capacity: 1, bufferMinutes: 15 }));
    must(await s.again(made.id, [{ uid: "a", start: at(0, 9), end: at(0, 10) }, { uid: "b", start: at(0, 10), end: at(0, 12) }]));
    for (const minute of [0, 30, 60, 90]) expect(refusal(await s.hold(id, at(0, 10, minute), at(0, 10, minute + 30)))).not.toBeNull();
    must(await s.hold(id, at(0, 12, 30), at(0, 13)));
  });

  test("nobody else can touch or see it", async () => {
    const s = site();
    const made = must(await s.bring(tenDays())).import;
    expect(refusal(await s.service.refresh(OTHER, made.id, { source: { kind: "file", bytes: ics([]) }, gone: "remove", apply: true }))).toContain("no import");
    expect(refusal(await s.service.undo(OTHER, made.id))).toContain("no import");
    expect(s.service.list(OTHER)).toEqual([]);
  });
});

describe.skipIf(!enabled)("until the owner switches", () => {
  const later = { when: "later" } as const;

  test("nobody can book, and neither new hours nor the daily roll open it", async () => {
    const s = site();
    const made = must(await s.bring(tenDays(), { week: EVERY_DAY }, later)).import;
    const id = the(made.calendars[0]).id;
    expect(refusal(await s.hold(id, at(0, 12), at(0, 13)))).toBe(NOT_OPEN_YET);
    must(await saveAvailability(s.mine, { id, owner: OWNER, week: EVERY_DAY, slotMinutes: 60, priceCents: null }));
    await rollOpenHours({ ...s.mine, now: Date.now });
    expect(await s.dt.rules.get(id)).toEqual([]);
    expect(refusal(await s.hold(id, at(0, 12), at(0, 13)))).toBe(NOT_OPEN_YET);
    expect(must(await s.service.setStart(OWNER, made.id, { when: "now" })).state.is).toBe("open");
    must(await s.hold(id, at(0, 12), at(0, 13)));
    expect(refusal(await s.hold(id, at(0, 9), at(0, 10)))).not.toBeNull();
  });

  test("it can be taken back with everything on it, and after opening it cannot", async () => {
    const s = site();
    const waiting = must(await s.bring(tenDays(), {}, later)).import;
    const { id } = the(waiting.calendars[0]);
    expect(await s.details.forCalendar(id)).toHaveLength(10);
    must(await s.service.undo(OWNER, waiting.id));
    expect(await s.details.forCalendar(id)).toEqual([]);
    expect([s.registry.listOwned(OWNER), s.service.list(OWNER)]).toEqual([[], []]);
    const made = must(await s.bring(tenDays())).import;
    expect(refusal(await s.service.undo(OWNER, made.id))).toContain("already");
  });

  test("a file cannot open by itself on a day: it would miss what was sold since", async () => {
    expect(refusal(await site().bring(tenDays(), {}, { when: "on", day: "2030-01-01" }))).toContain("only knows");
  });

  describe("a link", () => {
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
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
      const source = { kind: "link", url: "https://calendar.example.com/secret.ics" } as const;
      const made = must(await s.service.create(OWNER, { source, choices: { week: EVERY_DAY }, browserZone: UTC, start: { when: "on", day: day(clock.now + 2 * DAY) } })).import;
      const id = the(made.calendars[0]).id;
      const view = () => the(s.service.list(OWNER)[0]);
      return { s, clock, old, made, id, view };
    };

    test("is read every hour until the day, then once more, and then it opens and the link is gone", async () => {
      const { s, clock, old, made, id, view } = await setUp();
      expect(made).toMatchObject({ readsFrom: "calendar.example.com", state: { is: "waiting" } });
      await s.service.tick();
      expect(old.reads).toBe(1);
      old.answer = { ok: true, value: ics([...tenDays(), { uid: "sold since", start: at(4, 15), end: at(4, 16) }]) };
      clock.now += HOUR;
      await s.service.tick();
      expect([old.reads > 1, (await s.booked(id)).length, view().state.is]).toEqual([true, 11, "waiting"]);
      old.answer = { ok: true, value: ics([...tenDays(), { uid: "sold since", start: at(4, 15), end: at(4, 16) }, { uid: "last minute", start: at(5, 15), end: at(5, 16) }]) };
      clock.now += 2 * DAY;
      await s.service.tick();
      expect(view()).toMatchObject({ state: { is: "open" }, readsFrom: null });
      expect(readFileSync(s.files.imports, "utf-8")).not.toContain("secret.ics");
      expect(refusal(await s.hold(id, at(5, 15), at(5, 16)))).not.toBeNull();
      const before = old.reads;
      clock.now += 5 * DAY;
      await s.service.tick();
      expect(old.reads).toBe(before);
    });

    test("that no longer answers on the day keeps it closed, says so, and opens only if the owner insists", async () => {
      const { s, clock, old, made, view } = await setUp();
      old.answer = { ok: false, error: "That link does not open." };
      clock.now += 3 * DAY;
      await s.service.tick();
      expect(view()).toMatchObject({ state: { is: "waiting" }, lastRead: { problem: "That link does not open." } });
      expect(refusal(await s.service.setStart(OWNER, made.id, { when: "now" }))).toContain("stays closed");
      expect(must(await s.service.setStart(OWNER, made.id, { when: "now", unread: true })).state.is).toBe("open");
    });

    test("that suddenly is empty removes nothing until the owner has looked", async () => {
      const { s, clock, old, made, id, view } = await setUp();
      old.answer = { ok: true, value: ics([]) };
      clock.now += 3 * DAY;
      await s.service.tick();
      expect([(await s.booked(id)).length, view().state.is]).toEqual([10, "waiting"]);
      // One of the ten is over by now.
      expect(view().lastRead.problem).toContain("9 of 9");
      must(await s.service.refresh(OWNER, made.id, { source: null, gone: "remove", apply: true }));
      expect(must(await s.service.setStart(OWNER, made.id, { when: "now" })).state.is).toBe("open");
      expect(await s.booked(id)).toHaveLength(1);
    });
  });
});

describe.skipIf(!enabled)("many at once, and cut off halfway", () => {
  test("pressing the button five times makes one calendar", async () => {
    const s = site();
    const made = await Promise.all(Array.from({ length: 5 }, () => s.bring(tenDays())));
    expect(new Set(made.map((m) => must(m).import.id)).size).toBe(1);
    expect(s.registry.listOwned(OWNER)).toHaveLength(1);
  });

  test("five thousand bookings", async () => {
    const s = site();
    const many = Array.from({ length: 5_000 }, (_, i) => ({ uid: `m${i}`, start: at(Math.floor(i / 24), i % 24), end: at(Math.floor(i / 24), i % 24, 45), guest: `Guest${i}` }));
    const started = performance.now();
    const made = must(await s.bring(many, { week: EVERY_DAY })).import;
    const first = performance.now();
    expect(must(await s.again(made.id, many))).toMatchObject({ add: 0, remove: 0, unchanged: 5_000 });
    console.log(`5,000 bookings: brought over in ${Math.round(first - started)} ms, compared again in ${Math.round(performance.now() - first)} ms`);
    expect(await s.booked(the(made.calendars[0]).id)).toHaveLength(5_000);
  }, 120_000);

  test("people booking while a newer export comes in never share a time with it", async () => {
    const s = site();
    const made = must(await s.bring(tenDays(), { week: EVERY_DAY, slotMinutes: 60 })).import;
    const id = the(made.calendars[0]).id;
    const newer = [...tenDays(), ...Array.from({ length: 10 }, (_, d) => ({ uid: `n${d}`, start: at(d, 13), end: at(d, 14) }))];
    await Promise.all([s.again(made.id, newer), ...Array.from({ length: 40 }, (_, i) => s.book(id, at(i % 10, 13), at(i % 10, 14)))]);
    must(await s.again(made.id, newer));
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
    expect(JSON.parse(readFileSync(s.files.details, "utf-8")).rows).toEqual([]);
    expect(must(await s.bring(many)).import.state.is).toBe("open");
  });

  test("no room left for so many: the owner hears that, and nothing is left behind", async () => {
    const s = site();
    const full = spyOn(s.details, "putMany").mockRejectedValue(new DetailsFull("full"));
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    expect(refusal(await s.bring(tenDays()))).toContain("no room");
    full.mockRestore();
    quiet.mockRestore();
    expect(s.registry.listOwned(OWNER)).toEqual([]);
  });

  test("the site dies in the middle: the next start removes the half, and only that", async () => {
    const s = site();
    const whole = must(await s.bring(tenDays(), {}, { when: "later" })).import;
    // What such an import has on disk at that moment.
    const half = must(await s.calendars.create(OWNER, { name: "Half", timezone: UTC, notOpenYet: { why: "loading" } }));
    await s.dt.bookings.create([{ resourceId: half.id, start: at(0, 9), end: at(0, 10) }]);
    const registry = openBookableRegistry(s.files.registry);
    expect(refusal(await holdSlot({ ...s.booking, registry }, half.id, at(3, 12), at(3, 13), "https://issuer.test#x"))).toBe(NOT_OPEN_YET);
    await createImportService({ ...s.deps, registry, imports: openImports(s.files.imports) }).cleanUp();
    expect(registry.list().map((r) => [r.id, r.notOpenYet])).toEqual([[the(whole.calendars[0]).id, { why: "old calendar", until: null }]]);
    expect(await s.dt.resources.find(half.id)).toBeNull();
  });
});

describe.skipIf(!enabled)("whatever the old calendar looks like", () => {
  /** The same numbers every run, so that a failure can be looked at. */
  const random = (seed: number) => {
    const state = { n: seed };
    return (below: number) => {
      state.n = (state.n * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((state.n / 2_147_483_648) * below);
    };
  };

  test("no quarter of an hour that was full there can be held here, and no free one is lost", async () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const s = site();
      const next = random(seed);
      const capacity = 1 + (seed % 3);
      const entry = (i: number): Old => {
        const start = at(next(3), 8 + next(10), 15 * next(4));
        return next(12) === 0 ? { uid: `r${i}`, start: at(1, 0), end: at(2, 0), wholeDay: true } : { uid: `r${i}`, start, end: start + 15 * MIN * (1 + next(8)) };
      };
      const first = Array.from({ length: 30 }, (_, i) => entry(i));
      const second = [...first.filter(() => next(4) > 0), ...Array.from({ length: 8 }, (_, i) => entry(100 + i))];
      const made = must(await s.bring(first, { week: EVERY_DAY, capacity, slotMinutes: 15 })).import;
      const id = the(made.calendars[0]).id;
      must(await s.again(made.id, second));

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
