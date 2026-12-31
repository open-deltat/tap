/**
 * Live-server suite for the way out (lib/export) and back in (lib/import). What it promises an owner:
 * everything they have here comes along, and is the same where it arrives.
 *
 * Gated on DELTAT_INTEGRATION_PORT like the suites beside it. With DELTAT_INTEGRATION_PORT_TO set, what
 * was taken out of the first deltat is brought into the second.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { unzipSync, zipSync } from "fflate";
import { DeltaT } from "@open-deltat/client";
import { commitHold, holdSlot, holdTogether } from "../src/lib/bookable-service";
import { openBookingDetailsStore } from "../src/lib/booking-details";
import type { Answer } from "../src/lib/booking-questions";
import { DEFAULT_RULES } from "../src/lib/booking-rules";
import { openCancelling } from "../src/lib/cancelling";
import { closeForOnce } from "../src/lib/closed-times";
import { createExportService, type ExportDeps } from "../src/lib/export/export-service";
import { handleExportRequest } from "../src/lib/export/export-request";
import { readSettings, type OwnCalendar } from "../src/lib/formats/settings-file";
import { noGuestMail } from "../src/lib/guest-mail";
import { createImportService, type Look } from "../src/lib/import/import-service";
import { openImports } from "../src/lib/import/imports";
import { createStillTaken } from "../src/lib/import/still-taken";
import { openUnderway } from "../src/lib/import/underway";
import { notBlocked } from "../src/lib/import/unsure";
import { createMeetingService } from "../src/lib/meeting-request-service";
import { openMeetingRequestStore } from "../src/lib/meeting-requests";
import { createMyCalendars, type CreateCalendarInput } from "../src/lib/my-calendars";
import { openOpenHolds } from "../src/lib/open-holds";
import { cancelOwnedBooking, deleteOwnedCalendar, getOwnedCalendar, saveAvailability, setOwnedBookingRules } from "../src/lib/owned-calendar-service";
import { openBookableRegistry } from "../src/lib/public-bookables";
import { createRateLimiter } from "../src/lib/rate-limit";
import { changeOnDisk } from "../src/lib/__tests__/database-fixtures";
import { noPayments } from "../src/lib/__tests__/meeting-fixtures";

const PORT_ENV = process.env.DELTAT_INTEGRATION_PORT;
const enabled = PORT_ENV !== undefined && PORT_ENV !== "";
const scratchDir = enabled ? mkdtempSync(join(tmpdir(), "tap-export-it-")) : "";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const OWNER = "https://issuer.test#owner";
const OTHER = "https://issuer.test#other";
const DAY_ZERO = Math.ceil(Date.now() / DAY) * DAY + 2 * DAY;
const at = (day: number, hour: number): number => DAY_ZERO + day * DAY + hour * HOUR;
const EVERY_DAY = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [{ start: "00:00", end: "24:00" }]]));

type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };
function must<T>(outcome: Outcome<T>): T {
  if (!outcome.ok) throw new Error(`expected ok, got: ${outcome.error}`);
  return outcome.value;
}
function the<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
}

const open: { clients: DeltaT[] } = { clients: [] };

function site({ port = Number(PORT_ENV), payments = noPayments, wrap = (dt: DeltaT) => dt }: { port?: number; payments?: typeof noPayments; wrap?: (dt: DeltaT) => DeltaT } = {}) {
  const dt = new DeltaT({ host: "127.0.0.1", port, database: `export${randomUUID().replaceAll("-", "")}`, password: process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat" });
  open.clients.push(dt);
  const file = (name: string) => join(scratchDir, `${name}-${randomUUID()}.json`);
  const registryPath = file("registry");
  const registry = openBookableRegistry(registryPath);
  const details = openBookingDetailsStore(file("details"));
  const mail = { ...noGuestMail, on: false };
  const stillTaken = createStillTaken({ dt, details, registry, now: Date.now });
  const cancelling = openCancelling(file("cancelling"), { dt, details, stillTaken });
  const requests = openMeetingRequestStore(file("requests"), { now: Date.now });
  const meetings = createMeetingService({ dt, registry, store: requests, details, notify: async () => {}, mail, now: Date.now });
  const calendars = createMyCalendars({ dt, registry, payments: noPayments, cancelling, stillTaken, meetings, details, mail, bookingBase: null, revokePasses: async () => ({ ok: true, value: 0 }) });
  const limiter = createRateLimiter({ limit: 1_000, windowMs: HOUR });
  const exportDeps: ExportDeps = { dt: wrap(dt), registry, details, payments, limiter };
  const exports = createExportService(exportDeps);
  const imports = createImportService({ dt, registry, details, stillTaken, calendars, meetings, payments: noPayments, mail, imports: openImports(file("imports")), underway: openUnderway(join(scratchDir, `underway-${randomUUID()}`)), limiter, perDay: limiter, fetchPublic: async () => ({ ok: false, why: "down" }) });
  const booking = { dt, registry, openHolds: openOpenHolds(file("holds")), requests, details, payments: noPayments, mail };

  const make = async (input: Partial<CreateCalendarInput> & { name: string }, owner = OWNER) => must(await calendars.create(owner, { timezone: "Europe/Berlin", week: EVERY_DAY, ...input }));
  const book = async (ids: readonly string[], start: number, end: number, name = "Walk-in") => {
    const person = `https://issuer.test#${randomUUID()}`;
    const [first] = ids;
    if (ids.length === 1 && first) return must(await commitHold(booking, first, must(await holdSlot(booking, first, start, end, person)).holdId, name, null, person));
    throw new Error("use together");
  };
  /** Straight into the stores, as thousands of bookings over the years would have. */
  const put = async (calendarId: string, all: readonly { readonly on?: readonly string[]; readonly start: number; readonly end: number; readonly name: string; readonly email?: string; readonly note?: string; readonly answers?: readonly Answer[] }[]) => {
    const rows = all.flatMap((b) => {
      const label = `ref_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
      return (b.on ?? [calendarId]).map((resourceId) => ({ b, label, resourceId, id: `0${randomUUID().replaceAll("-", "").toUpperCase().slice(0, 25).replaceAll("I", "J")}` }));
    });
    const spans = all.map((b) => [b.start, b.end]);
    // Outside the hours too, as bookings are that were made before their owner changed them.
    const wide = await dt.rules.create([{ resourceId: calendarId, start: Math.min(...spans.map(([s = 0]) => s)), end: Math.max(...spans.map(([, e = 0]) => e)), blocking: false }]);
    for (let from = 0; from < rows.length; from += 500) await dt.bookings.create(rows.slice(from, from + 500).map(({ b, label, resourceId, id }) => ({ id, resourceId, start: b.start, end: b.end, label })));
    await Promise.all(wide.map((r) => dt.rules.delete(r.id)));
    await details.put(...rows.map(({ b, id, resourceId }) => ({ bookingId: id, calendarId: resourceId, account: null, name: b.name, email: b.email ?? null, note: b.note ?? null, answers: b.answers, source: "web" as const, createdAt: Date.now() })));
  };
  const take = async (id: string | null = null, owner = OWNER) => must(await exports.take(owner, id));
  const settingsOf = async (bytes: Uint8Array) => must(await readSettings(textIn(bytes, "settings-for-deltat.json"), async () => {})).calendars;
  const saved = async (id: string | null = null, owner = OWNER) => settingsOf((await take(id, owner)).bytes);
  const copy = (bytes: Uint8Array, owner = OWNER) => imports.create(owner, { source: { kind: "file", bytes }, choices: {}, browserZone: null });
  const bring = async (bytes: Uint8Array, owner = OWNER) => {
    const made = must(await copy(bytes, owner));
    const look: Look = { source: null, nothingChanged: true, gone: "keep", rooms: {}, freeDays: {}, until: null };
    const seen = must(await imports.look(owner, made.import.id, look));
    const done = must(await imports.switchOver(owner, made.import.id, { ...look, seen: seen.seen, notCopied: notBlocked(seen.unsure.lines, seen.free) }));
    if (!done.switched) throw new Error("not switched");
    return { ...made, import: done.import };
  };
  return { dt, registry, registryPath, details, exports, exportDeps, imports, calendars, booking, make, book, put, take, saved, settingsOf, copy, bring, mine: { dt, registry, details, payments: noPayments, cancelling, stillTaken, meetings, mail } };
}
/** Where it goes: another deltat where there is one. */
const elsewhere = () => site({ port: Number(process.env.DELTAT_INTEGRATION_PORT_TO || PORT_ENV) });
const textIn = (bytes: Uint8Array, name: string) => new TextDecoder().decode(the(unzipSync(bytes)[name]));

/** Without the ids, which are new wherever it arrives. */
const same = (calendars: readonly OwnCalendar[]) =>
  calendars.map(({ id: _id, bookings, ...c }) => ({ ...c, bookings: bookings.map(({ id: _own, ...b }) => JSON.stringify(b, Object.keys(b).sort())).sort() }));

const table = (name: string, x: number, more = {}) => ({ name, people: 4, priceCents: null, shape: "round" as const, x, y: 2, width: 5, height: 5, turn: 0, ...more });
const PLAN = { width: 40, height: 20, items: [table("Window 1", 1), table("Window, 2", 10, { priceCents: 1_500, shape: "rect", turn: 45 }), table("Bar", 20, { people: 2 })], marks: [{ label: "Kitchen", shape: "rect" as const, x: 1, y: 14, width: 10, height: 4, turn: 0 }] };
const NAMES = ["=1+1", "+49 201 1234", "@everyone", "-2", 'Zoë, "Z"; \\o/', "👩‍🚀 Ada".replace("\u200d", " "), "O’Brien & Söhne", "日本 太郎", "x".repeat(60), "BEGIN:VEVENT", "<b>bold</b>", "'quoted", "null"];
/** The nights of the next clock change in Berlin, both of them within a year. */
const clockChanges = (): number[] => {
  const offset = (ms: number) => new Intl.DateTimeFormat("en", { timeZone: "Europe/Berlin", timeZoneName: "longOffset" }).formatToParts(ms).find((p) => p.type === "timeZoneName")?.value;
  return Array.from({ length: 24 * 370 }, (_, h) => DAY_ZERO + h * HOUR).filter((ms) => offset(ms) !== offset(ms + HOUR)).map((ms) => ms + HOUR);
};

afterEach(async () => {
  await Promise.all(open.clients.map((c) => c.close()));
  open.clients = [];
});
afterAll(() => {
  if (enabled) rmSync(scratchDir, { recursive: true, force: true });
});

/** Rooms, a plan, a class, hours with gaps, closed times, odd names and odd times. */
async function busyOwner(s: ReturnType<typeof site>) {
  const court = await s.make({ name: "Court 1", slotMinutes: 60, bufferMinutes: 15, price: { cents: 2_000, currency: "CHF" }, week: { 1: [{ start: "09:00", end: "12:30" }, { start: "13:30", end: "24:00" }], 6: [{ start: "00:00", end: "24:00" }] } });
  const twin = await s.make({ name: "Court 1", timezone: "America/New_York" });
  const cafe = await s.make({ name: "Café, “Zum Löwen” 🎾", floor: PLAN, bufferMinutes: 30 });
  const yoga = await s.make({ name: "Yoga", capacity: 12 });
  const talk = await s.make({ name: "Talk to us", takesMeetingRequests: true });
  must(await saveAvailability(s.mine, { id: talk.id, owner: OWNER, week: {}, slotMinutes: 15, priceCents: null }));
  s.registry.updateOwned(yoga.id, OWNER, { requireLoginToBook: true });
  must(await s.calendars.setListing(OWNER, court.id, { kind: "sport/tennis-court", place: "Essen", lat: 51.45, lon: 7.01 }));

  // Odd times first and names after them; a calendar takes a time once, so each has a day of its own.
  await s.put(court.id, NAMES.map((name, i) => ({ start: at(i, 7), end: at(i, 8), name, email: `guest${i}@example.com`, ...(i % 2 === 0 && { note: `Note ${i}; with, all \\ of it` }) })));
  await s.put(court.id, clockChanges().flatMap((ms, i) => [{ start: ms - HOUR, end: ms, name: `Before the change ${i}` }, { start: ms + HOUR, end: ms + 2 * HOUR, name: `After it ${i}` }]));
  await s.put(court.id, [{ start: at(20, 22), end: at(21, 1), name: "Past midnight" }, { start: at(22, 23), end: at(23, 23), name: "A whole day" }, { start: at(400, 9), end: at(400, 10), name: "Next year" }]);
  await s.put(twin.id, [{ start: at(1, 15), end: at(1, 16), name: "In New York" }]);
  const [w1, w2, bar] = the(cafe.floor).items;
  await s.put(cafe.id, [{ on: [the(w1).id, the(w2).id], start: at(3, 18), end: at(3, 20), name: "Party of eight" }, { on: [the(bar).id], start: at(3, 18), end: at(3, 20), name: "At the bar" }]);
  await s.put(yoga.id, Array.from({ length: 12 }, (_, i) => ({ start: at(5, 9), end: at(5, 10), name: `Yogi ${i + 1}` })));
  const day = (d: number) => new Date(at(d, 12)).toISOString().slice(0, 10);
  must(await closeForOnce({ dt: s.dt, registry: s.registry }, { id: court.id, owner: OWNER, close: { items: null, fromDay: day(30), toDay: day(33), hours: null } }));
  must(await closeForOnce({ dt: s.dt, registry: s.registry }, { id: cafe.id, owner: OWNER, close: { items: [the(bar).id], fromDay: day(3), toDay: day(3), hours: { from: "10:00", to: "23:30" } } }));
  return { court, twin, cafe, yoga, talk };
}

describe.skipIf(!enabled)("taking calendars along", () => {
  test("out, into another account on another deltat, and out again: all of it is the same", async () => {
    const [here, there] = [site(), elsewhere()];
    await busyOwner(here);
    const first = await here.take();
    const arrived = await there.bring(first.bytes, OTHER);
    expect(arrived.import.open).toBe(true);
    const [before, after] = [await here.settingsOf(first.bytes), await there.saved(null, OTHER)];
    expect(same(after)).toEqual(same(before));
    expect(before.map((c) => c.bookings.length)).toEqual([NAMES.length + 4 + 3, 1, 2, 12, 0]);
    // And once more, so that nothing wears off.
    const third = elsewhere();
    await third.bring((await there.take(null, OTHER)).bytes);
    expect(await third.saved()).toHaveLength(5);
    expect(same(await third.saved())).toEqual(same(before));
    // Nothing of the first account came along.
    expect(JSON.stringify(before)).not.toContain(OWNER);
    expect(JSON.stringify(after).includes(the(before[0]).id)).toBe(false);
  }, 60_000);

  test("a practice comes along with everybody on it: own hours, prices, days off and whose booking is whose", async () => {
    const [here, there] = [site(), elsewhere()];
    const mornings = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [{ start: "06:00", end: "10:00" }]]));
    const { id, floor } = await here.make({ name: "Practice", timezone: "UTC", week: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [{ start: "09:00", end: "17:00" }]])), people: [{ name: "Ada", week: mornings, priceCents: 4_000 }, { name: "Ben" }, { name: "Room 1", people: 8 }] });
    const [ada, ben] = the(floor).items;
    await here.put(id, [{ on: [the(ada).id], start: at(3, 6), end: at(3, 7), name: "Early" }, { on: [the(ben).id], start: at(3, 9), end: at(3, 10), name: "Nine" }]);
    const day = new Date(at(4, 12)).toISOString().slice(0, 10);
    must(await closeForOnce({ dt: here.dt, registry: here.registry }, { id, owner: OWNER, close: { items: [the(ada).id], fromDay: day, toDay: day, hours: null } }));

    const before = await here.saved();
    expect(before[0]).toMatchObject({ plan: null, people: [{ name: "Ada", week: mornings, priceCents: 4_000 }, { name: "Ben", week: null }, { name: "Room 1", people: 8 }], closed: [{ table: "Ada" }] });
    expect(before[0]?.bookings.map((b) => [b.name, b.tables]).toSorted()).toEqual([["Early", ["Ada"]], ["Nine", ["Ben"]]]);
    const { bytes } = await here.take();
    const made = must(await there.copy(bytes, OTHER));
    expect(made.summary).toMatchObject({ kind: "ours", calendars: [{ tables: 0, people: ["Ada", "Ben", "Room 1"] }] });
    must(await there.imports.undo(OTHER, made.import.id));

    const arrived = the((await there.bring(bytes, OTHER)).import.calendars[0]).id;
    expect(same(await there.saved(null, OTHER))).toEqual(same(before));
    const named = new Map(the(there.registry.get(arrived)?.floor).items.map((i) => [i.name, i.id]));
    const hold = (name: string, d: number, hour: number) => holdSlot(there.booking, the(named.get(name)), at(d, hour), at(d, hour) + HOUR / 2, `https://issuer.test#${randomUUID()}`);
    expect([(await hold("Ada", 5, 6)).ok, (await hold("Ben", 5, 6)).ok, (await hold("Ada", 5, 12)).ok, (await hold("Ben", 5, 12)).ok]).toEqual([true, false, false, true]);
    expect([(await hold("Ada", 3, 6)).ok, (await hold("Ada", 4, 6)).ok]).toEqual([false, false]);
  }, 30_000);

  test("times that were taken cannot be sold where it arrives, before or after opening", async () => {
    const [here, there] = [site(), elsewhere()];
    const { court } = await busyOwner(here);
    const bytes = (await here.take(court.id)).bytes;
    const made = must(await there.copy(bytes));
    const id = the(made.import.calendars[0]).id;
    expect((await holdSlot(there.booking, id, at(40, 9), at(40, 10), OTHER)).ok).toBe(false);
    must(await there.imports.undo(OWNER, made.import.id));
    expect(there.registry.listOwned(OWNER)).toEqual([]);
    const opened = the((await there.bring(bytes)).import.calendars[0]).id;
    expect((await holdSlot(there.booking, opened, at(0, 7), at(0, 8), OTHER)).ok).toBe(false);
  }, 30_000);

  test("a calendar brought over from elsewhere, with bookings on top of each other, comes along whole", async () => {
    const [here, there] = [site(), elsewhere()];
    const wall = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
    const rows = [[at(1, 9), at(1, 11), "First"], [at(1, 10), at(1, 12), "On top"], [at(1, 9), at(1, 12), "Under both"], [at(2, 0), at(3, 0), "Holiday"], [at(2, 9), at(2, 10), "On the holiday"]] as const;
    const made = must(await here.imports.create(OWNER, { source: { kind: "file", bytes: new TextEncoder().encode(["start,end,room,name", ...rows.map(([s, e, n]) => `${wall(s)},${wall(e)},,${n}`)].join("\n")) }, choices: { notInTable: "", zone: "UTC", week: EVERY_DAY }, browserZone: null }));
    expect(made.summary.overlaps.count).toBeGreaterThan(0);
    const before = await here.saved();
    expect(before[0]?.bookings.map((b) => [Date.parse(b.start), Date.parse(b.end), b.name]).sort()).toEqual(rows.map((r) => [...r]).sort());
    await there.bring((await here.take()).bytes);
    expect(same(await there.saved())).toEqual(same(before));
  }, 30_000);

  test("a newer export brings over what changed since, and one of another calendar is refused", async () => {
    const [here, there] = [site(), elsewhere()];
    const { court } = await busyOwner(here);
    const made = must(await there.copy((await here.take(court.id)).bytes));
    await here.put(court.id, [{ start: at(41, 9), end: at(41, 10), name: "Booked meanwhile" }]);
    const look = { source: { kind: "file" as const, bytes: (await here.take(court.id)).bytes }, nothingChanged: false, gone: "remove" as const, rooms: {}, freeDays: {}, until: null };
    const seen = must(await there.imports.look(OWNER, made.import.id, look));
    expect([seen.added.lines.map((l) => l.what), seen.gone.count, seen.changed.count, seen.moved.count, seen.rooms]).toEqual([["Booked meanwhile"], 0, 0, 0, []]);
    expect(must(await there.imports.switchOver(OWNER, made.import.id, { ...look, seen: seen.seen, notCopied: 0 })).switched).toBe(true);
    expect((await there.saved())[0]?.bookings.some((b) => b.name === "Booked meanwhile")).toBe(true);
    const ics = new TextEncoder().encode("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n");
    expect(await there.imports.look(OWNER, made.import.id, { ...look, source: { kind: "file", bytes: ics } })).toMatchObject({ ok: false, error: expect.stringContaining("export from Δt") });
  }, 30_000);

  test("a payment is told to the next owner, and not claimed as one there", async () => {
    const paid = { ...noPayments, paidFor: () => ({ amountCents: 2_000, currency: "EUR", start: 0 }) };
    const [here, there] = [site({ payments: paid }), elsewhere()];
    const { id } = await here.make({ name: "Court" });
    await here.put(id, [{ start: at(1, 9), end: at(1, 10), name: "Ada", note: "By phone" }]);
    await there.bring((await here.take()).bytes);
    expect((await there.saved())[0]?.bookings[0]).toMatchObject({ name: "Ada", note: "paid by card: €20.00, By phone" });
    expect((await there.saved())[0]?.bookings[0]?.paid).toBeUndefined();
  });
});

describe.skipIf(!enabled)("booking rules", () => {
  const ALLERGIES = { kind: "short_text" as const, label: "Any allergies?", required: true };
  const day = (d: number) => new Date(at(d, 12)).toISOString().slice(0, 10);
  const RULES = {
    mostTogether: 3,
    bookingsPerPerson: 2,
    ahead: { kind: "dates" as const, from: day(0), to: day(20) },
    noticeMinutes: 90,
    bookingsPerDay: 9,
    bookingsPerWeek: 40,
    askWithinHours: 72,
    cancel: { kind: "until" as const, hours: 24 },
    email: "required" as const,
    questions: [ALLERGIES, { kind: "choice" as const, label: "Where?", required: false, options: ["Inside", "Outside"] }, { kind: "number" as const, label: "How many?", required: false, min: 1, max: 8 }],
  };

  test("every one of them comes along, with what guests answered, and binds people there", async () => {
    const [here, there] = [site(), elsewhere()];
    const { id } = await here.make({ name: "Chef's table", slotMinutes: 60, takesMeetingRequests: "when_soon", rules: RULES });
    // None of them is what it would be without the file.
    expect(Object.entries(the(here.registry.get(id)).rules).filter(([rule, value]) => Bun.deepEquals(value, Reflect.get(DEFAULT_RULES, rule)))).toEqual([]);
    const answers = [{ question: "Any allergies?", answer: "Nuts" }, { question: "How many?", answer: "4" }];
    await here.put(id, [{ start: at(5, 9), end: at(5, 10), name: "Ada", answers }]);

    const made = (await there.bring((await here.take()).bytes)).import;
    const arrived = the(there.registry.get(the(made.calendars[0]).id));
    expect([arrived.rules, arrived.bookingMode]).toEqual([the(here.registry.get(id)).rules, "soon"]);
    expect(must(await getOwnedCalendar(there.mine, { id: arrived.id, owner: OWNER })).bookings.map((b) => [b.who?.name, b.who?.answers])).toEqual([["Ada", answers]]);
    // Beyond the last day that people can book.
    expect(await holdSlot(there.booking, arrived.id, at(25, 9), at(25, 10), OTHER)).toMatchObject({ ok: false, error: expect.stringContaining("can be booked for the days") });
    const { holdId } = must(await holdSlot(there.booking, arrived.id, at(6, 9), at(6, 10), OTHER));
    expect(await commitHold(there.booking, arrived.id, holdId, "Ben", "ben@example.com", OTHER)).toMatchObject({ ok: false, fields: { [the(arrived.rules.questions[0]).id]: expect.any(String) } });
    must(await commitHold(there.booking, arrived.id, holdId, "Ben", "ben@example.com", OTHER, { [the(arrived.rules.questions[0]).id]: "None" }));
  }, 30_000);

  test("dates that have run out come along too, and their owner is told", async () => {
    const [here, there] = [site(), elsewhere()];
    const { id } = await here.make({ name: "Summer courts" });
    here.registry.updateOwned(id, OWNER, { rules: { ...DEFAULT_RULES, ahead: { kind: "dates", from: "2025-06-01", to: "2025-08-31" } } });
    const made = (await there.bring((await here.take()).bytes)).import;
    const [mine] = must(await there.calendars.list(OWNER));
    expect([the(mine).id, the(mine).rules.ahead]).toEqual([the(made.calendars[0]).id, { kind: "dates", from: "2025-06-01", to: "2025-08-31" }]);
    expect(the(mine).nobodyCanBook).toContain("over");
  }, 30_000);

  test("a calendar whose rules cannot be read is not taken out as if it had none, and can be once they are saved again", async () => {
    const s = site();
    const { id } = await s.make({ name: "Court", rules: RULES });
    changeOnDisk(s.registryPath, (row) => ({ ...row, rules: { ...RULES, noticeMinutes: "soon" } }));
    const again = createExportService({ ...s.exportDeps, registry: openBookableRegistry(s.registryPath) });
    expect(await again.take(OWNER, id)).toMatchObject({ ok: false, error: expect.stringContaining("could not be read") });
    must(await setOwnedBookingRules(s.mine, { id, owner: OWNER, change: RULES }));
    expect((await s.saved(id))[0]?.rules.noticeMinutes).toBe(90);
  });
});

test.skipIf(!enabled)("two tables booked in one go are one booking where they arrive, and cancelling one frees both", async () => {
  const [here, there] = [site(), elsewhere()];
  const cafe = await here.make({ name: "Café", floor: PLAN });
  const [w1, w2, bar] = the(cafe.floor).items.map((i) => i.id);
  await here.put(cafe.id, [{ on: [the(w1), the(w2)], start: at(3, 18), end: at(3, 20), name: "Party of eight" }, { on: [the(bar)], start: at(3, 18), end: at(3, 20), name: "At the bar" }]);
  const made = must(await there.copy((await here.take()).bytes));
  // One more from a newer export, which comes in when switching over.
  await here.put(cafe.id, [{ on: [the(w1), the(bar)], start: at(4, 18), end: at(4, 20), name: "Party of six" }]);
  const look: Look = { source: { kind: "file", bytes: (await here.take()).bytes }, nothingChanged: false, gone: "remove", rooms: {}, freeDays: {}, until: null };
  const seen = must(await there.imports.look(OWNER, made.import.id, look));
  expect(must(await there.imports.switchOver(OWNER, made.import.id, { ...look, seen: seen.seen, notCopied: 0 })).switched).toBe(true);

  const id = the(made.import.calendars[0]).id;
  const bookings = async () => must(await getOwnedCalendar(there.mine, { id, owner: OWNER })).bookings;
  const names = async () => (await bookings()).map((b) => `${b.who?.name} ${b.alongWith.length}`).sort();
  expect(await names()).toEqual(["At the bar 0", "Party of eight 1", "Party of eight 1", "Party of six 1", "Party of six 1"]);
  for (const party of ["Party of eight", "Party of six"]) {
    must(await cancelOwnedBooking(there.mine, { id, owner: OWNER, bookingId: the((await bookings()).find((b) => b.who?.name === party)).id }));
  }
  expect(await names()).toEqual(["At the bar 0"]);
}, 30_000);

test.skipIf(!enabled)("an example stays here: alone, and beside a real calendar", async () => {
  const s = site();
  const { id } = await s.make({ name: "Made up", example: true });
  expect(await s.exports.take(OWNER, null)).toEqual({ ok: false, error: "You have no calendars yet." });
  expect(await s.exports.take(OWNER, id)).toMatchObject({ ok: false, error: expect.stringContaining("example") });
  await s.make({ name: "Real" });
  expect((await s.saved()).map((c) => c.name)).toEqual(["Real"]);
});

describe.skipIf(!enabled)("what a stranger tries", () => {
  test("nobody gets a calendar that is not theirs, and cannot tell whether it is there", async () => {
    const s = site();
    const { court, cafe } = await busyOwner(s);
    const refused = await Promise.all([court.id, cafe.id, the(cafe.floor?.items[0]).id, "no-such", "", "../..", `${court.id} `].map((id) => s.exports.take(OTHER, id)));
    expect(new Set(refused.map((r) => JSON.stringify(r)))).toEqual(new Set([JSON.stringify({ ok: false, error: "You have no calendar like that." })]));
    expect(await s.exports.take(OTHER, null)).toEqual({ ok: false, error: "You have no calendars yet." });
    const signedOut = await handleExportRequest(new Request(`https://delt.at/api/export?calendar=${court.id}`), { owner: null, exports: s.exports });
    expect([signedOut.status, (await signedOut.text()).includes("Court")]).toEqual([401, false]);
    const other = await handleExportRequest(new Request(`https://delt.at/api/export?calendar=${court.id}`), { owner: OTHER, exports: s.exports });
    expect(other.status).toBe(422);
    const mine = await handleExportRequest(new Request(`https://delt.at/api/export?calendar=${court.id}`), { owner: OWNER, exports: s.exports });
    expect([mine.status, mine.headers.get("cache-control"), Number(mine.headers.get("content-length"))]).toEqual([200, "private, no-store", (await mine.arrayBuffer()).byteLength]);
  });

  test("a .zip with other settings in it makes nothing it may not", async () => {
    const [here, there] = [site(), elsewhere()];
    const { id } = await here.make({ name: "Court" });
    await here.put(id, [{ start: at(1, 9), end: at(1, 10), name: "Ada" }]);
    const text = textIn((await here.take()).bytes, "settings-for-deltat.json");
    const withFile = (change: (f: { calendars: Record<string, unknown>[] } & Record<string, unknown>) => void) => {
      const file = JSON.parse(text);
      change(file);
      return zipSync({ "settings-for-deltat.json": new TextEncoder().encode(JSON.stringify(file)) });
    };
    const first = (more: object) => withFile((f) => void Object.assign(the(f.calendars[0]), more));
    const long = { start: new Date(at(1, 0)).toISOString(), end: new Date(at(900, 0)).toISOString() };
    const bad: Record<string, Uint8Array> = {
      "another owner": first({ owner: OTHER }),
      "a newer version": withFile((f) => void Object.assign(f, { version: 99 })),
      "a price beyond the limit": first({ price: { cents: 1e12, currency: "EUR" } }),
      "a currency nobody has": first({ price: { cents: 100, currency: "XXX" } }),
      "too many places": first({ capacity: 1e9 }),
      "a turnover of years": first({ bufferMinutes: 1e9 }),
      "a slot of nothing": first({ slotMinutes: 0 }),
      "no name": first({ name: "" }),
      "a zone that is none": first({ timezone: "Mars/Olympus" }),
      "closed for years": first({ closed: [long] }),
      "closed 10,000 times": first({ closed: Array.from({ length: 10_000 }, (_, i) => ({ start: new Date(at(i, 1)).toISOString(), end: new Date(at(i, 2)).toISOString() })) }),
      "a booking of years": first({ bookings: [{ id: "x", ...long, name: "x", email: null, note: null }] }),
      "a booking backwards": first({ bookings: [{ id: "x", start: long.end, end: long.start, name: "x", email: null, note: null }] }),
      "a table that is not there": first({ bookings: [{ id: "x", start: new Date(at(1, 1)).toISOString(), end: new Date(at(1, 2)).toISOString(), tables: ["T"], name: "x", email: null, note: null }] }),
      "the same calendar 21 times": withFile((f) => { f.calendars = Array.from({ length: 21 }, (_, i) => ({ ...the(f.calendars[0]), id: `c${i}` })); }),
      "6,000 bookings": first({ bookings: Array.from({ length: 6_000 }, (_, i) => ({ id: `b${i}`, start: new Date(at(1, i)).toISOString(), end: new Date(at(1, i + 1)).toISOString(), name: "x", email: null, note: null })) }),
      "a plan with tables on each other": first({ plan: { ...PLAN, items: [table("A", 1), table("B", 1)] } }),
      "a listing of nothing": first({ listing: { kind: "bank/vault", place: "x", lat: 999, lon: 0 } }),
      "a zip bomb": zipSync({ "settings-for-deltat.json": new Uint8Array(60_000_000) }, { level: 9 }),
    };
    for (const [what, bytes] of Object.entries(bad)) {
      const answer = await there.copy(bytes);
      expect([what, answer.ok]).toEqual([what, false]);
      expect(answer.ok ? "" : answer.error).not.toContain("Something broke");
      expect([what, there.registry.list().length]).toEqual([what, 0]);
    }
    // An id of somebody's calendar is only a name in the file: what is made is new, and the other stays.
    const claimed = must(await there.copy(first({ id: "01SOMEBODYELSES" })));
    expect(claimed.import.calendars.map((c) => c.id)).not.toContain("01SOMEBODYELSES");
  }, 60_000);

  test("a zip that lies about its size is refused", async () => {
    const s = site();
    const bytes = zipSync({ "settings-for-deltat.json": new Uint8Array(60_000_000) }, { level: 9 });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // The size in the central directory, which is what is asked before unpacking.
    const directory = Array.from({ length: bytes.length - 4 }, (_, i) => i).find((i) => view.getUint32(i, true) === 0x02014b50);
    view.setUint32(the(directory) + 24, 10, true);
    const started = performance.now();
    expect((await s.copy(bytes)).ok).toBe(false);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe.skipIf(!enabled)("while things change", () => {
  test("a calendar deleted during the export is in it whole or not at all", async () => {
    const box: { onRead: (() => Promise<unknown>) | null } = { onRead: null };
    const s = site({
      wrap: (dt) =>
        new Proxy(dt, {
          get: (target, key) => {
            if (key !== "resources") return Reflect.get(target, key);
            const run = box.onRead;
            box.onRead = null;
            return new Proxy(target.resources, {
              get: (r, k) => (k === "find" && run ? async (id: string) => (await run(), target.resources.find(id)) : Reflect.get(r, k).bind(r)),
            });
          },
        }),
    });
    const [a, b] = [await s.make({ name: "Stays" }), await s.make({ name: "Goes" })];
    await s.put(b.id, [{ start: at(1, 9), end: at(1, 10), name: "Ada" }]);
    box.onRead = () => deleteOwnedCalendar(s.mine, { id: b.id, owner: OWNER });
    expect((await s.saved()).map((c) => c.id)).toEqual([a.id]);
    box.onRead = () => deleteOwnedCalendar(s.mine, { id: a.id, owner: OWNER });
    expect(await s.exports.take(OWNER, a.id)).toEqual({ ok: false, error: "You have no calendar like that." });
  });

  test("an export while people book shows one moment: every booking until then, each with its name", async () => {
    const s = site();
    const { id } = await s.make({ name: "Court", slotMinutes: 60 });
    const done: string[] = [];
    let going = true;
    const people = Promise.all(
      Array.from({ length: 4 }, async (_, person) => {
        for (let i = 0; going && i < 200; i += 1) {
          const name = `Guest ${person}-${i}`;
          await s.book([id], at(1 + person * 10 + Math.floor(i / 24), i % 24), at(1 + person * 10 + Math.floor(i / 24), (i % 24) + 1), name);
          done.push(name);
          await Bun.sleep(150);
        }
      })
    );
    const taken: { names: string[]; surely: number }[] = [];
    const refused: string[] = [];
    const exporting = async () => {
      for (let i = 0; i < 6; i += 1) {
        const surely = done.length;
        const answer = await s.exports.take(OWNER, id);
        if (answer.ok) taken.push({ surely, names: (await s.settingsOf(answer.value.bytes))[0]?.bookings.map((b) => b.name ?? "nobody") ?? [] });
        else refused.push(answer.error);
      }
    };
    await Promise.all([exporting(), exporting()]);
    going = false;
    await people;
    expect(taken.length).toBeGreaterThan(0);
    expect(refused.every((r) => r.startsWith("Your bookings are changing faster"))).toBe(true);
    for (const { names, surely } of taken) {
      // Confirmed before the export began, so it is in it.
      expect(done.slice(0, surely).filter((name) => !names.includes(name))).toEqual([]);
      expect(names).not.toContain("nobody");
    }
  }, 60_000);

  test("one that is still being copied is not in it, and one waiting to open is", async () => {
    const [here, s] = [site(), site()];
    await here.make({ name: "Court" });
    const made = must(await s.copy((await here.take()).bytes));
    expect(await s.saved()).toHaveLength(1);
    s.registry.updateOwned(the(made.import.calendars[0]).id, OWNER, { notOpenYet: "loading" });
    expect(await s.exports.take(OWNER, null)).toEqual({ ok: false, error: "You have no calendars yet." });
  });
});

test.skipIf(!enabled)("5,000 bookings are out within seconds, and others are answered meanwhile", async () => {
  const s = site();
  const { id } = await s.make({ name: "Hall" });
  await s.put(id, Array.from({ length: 5_000 }, (_, i) => ({ start: at(0, i), end: at(0, i + 1), name: `Guest ${i} Müller`, email: `guest${i}@example.com`, note: "Table by the window, please" })));
  const waits: number[] = [];
  const state = { going: true, last: performance.now() };
  const watching = (async () => {
    while (state.going) {
      await new Promise((resolve) => setImmediate(resolve));
      waits.push(performance.now() - state.last);
      state.last = performance.now();
    }
  })();
  const started = performance.now();
  const { bytes, calendars } = await s.take(id);
  const took = performance.now() - started;
  state.going = false;
  await watching;
  console.log(`5,000 bookings: ${Math.round(took)} ms, longest wait for others ${Math.round(Math.max(...waits))} ms, ${Math.round(bytes.length / 1024)} KB`);
  expect(calendars).toEqual([{ name: "Hall", bookings: 5_000 }]);
  expect(took).toBeLessThan(5_000);
  const again = elsewhere();
  const back = performance.now();
  await again.bring(bytes);
  console.log(`and back in: ${Math.round(performance.now() - back)} ms`);
  expect(same(await again.saved())).toEqual(same(await s.saved()));
}, 120_000);
