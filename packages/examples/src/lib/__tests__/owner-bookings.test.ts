import { describe, expect, test } from "bun:test";
import type { BookingDetails } from "../booking-details";
import type { OwnerBookingsQuery } from "../owner-bookings";
import { ANNA, BEN, MIN, OWNER, T } from "./meeting-fixtures";
import { STRANGER, setupPasses } from "./pass-fixtures";

// What the owner's agent sees and cancels: the bookings on that owner's calendars and no others.

const HOUR = 60 * MIN;
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
const DAY = dayOf(T);

function setup() {
  const f = setupPasses();
  /** A booking in deltat with its details row, as every way of booking leaves one. */
  const book = async (calendarId: string, at: number, label: string, who: Partial<BookingDetails> = {}) => {
    const holdId = crypto.randomUUID();
    await f.dt.holds.place({ id: holdId, resourceId: calendarId, start: at, end: at + HOUR, expiresAt: at });
    const { bookingId } = await f.dt.holds.commit(holdId, { label });
    await f.details.put({ bookingId, calendarId, account: ANNA, name: "Anna", email: "anna@example.com", note: null, source: "web", createdAt: 0, ...who });
    return bookingId;
  };
  const list = async (owner: string, q: Partial<OwnerBookingsQuery> = {}) => {
    const listed = await f.calendars.bookings(owner, { fromDay: DAY, toDay: DAY, limit: 50, ...q });
    if (!listed.ok) throw new Error(listed.error);
    return listed.value;
  };
  return { ...f, book, list };
}

/** A restaurant of OWNER with these tables. */
async function restaurant(f: ReturnType<typeof setup>, tables: number) {
  const made = await f.calendars.create(OWNER, {
    name: "Trattoria",
    timezone: "UTC",
    slotMinutes: 60,
    week: { 0: [{ start: "10:00", end: "22:00" }] },
    floor: { width: 100, height: 10, marks: [], items: Array.from({ length: tables }, (_, i) => ({ name: `T${i + 1}`, x: i * 2, y: 0, width: 1, height: 1 })) },
  });
  if (!made.ok) throw new Error(made.error);
  return { id: made.value.id, tables: made.value.floor?.items.map((i) => i.id) ?? [] };
}

describe("who booked on my calendars", () => {
  test("a group is one entry with all its tables, and the guest's words come with it", async () => {
    const f = setup();
    const place = await restaurant(f, 3);
    const ids = await Promise.all(place.tables.map((t) => f.book(t, T, "ref_group", { note: "By the window" })));
    expect(await f.list(OWNER)).toEqual({
      bookings: [
        {
          id: ids.toSorted()[0] ?? "",
          calendarId: place.id,
          what: "Trattoria, T1, T2, T3",
          timezone: "UTC",
          start: T,
          end: T + HOUR,
          who: { name: "Anna", email: "anna@example.com", note: "By the window", answers: [], legacy: false, guestUntold: false },
          source: "web",
          shares: false,
        },
      ],
      total: 1,
      next: null,
    });
  });

  test("only their own calendars: not a stranger's, and not by naming one", async () => {
    const f = setup();
    await f.book("cal1", T, "ref_1");
    await f.book("cal2", T, "ref_2");
    expect((await f.list(OWNER)).bookings.map((b) => b.calendarId)).toEqual(["cal1"]);
    expect((await f.list(BEN)).bookings.map((b) => b.calendarId)).toEqual(["cal2"]);
    expect((await f.list(STRANGER)).bookings).toEqual([]);
    expect(await f.calendars.bookings(BEN, { calendarId: "cal1", fromDay: DAY, toDay: DAY, limit: 50 })).toMatchObject({ ok: false });
  });

  test("a busy week comes in pages, each booking once, also when some are cancelled in between", async () => {
    const f = setup();
    const place = await restaurant(f, 20);
    for (let i = 0; i < 200; i += 1) await f.book(place.tables[i % 20] ?? "", T + Math.floor(i / 20) * HOUR, `ref_${i}`);
    const seen: string[] = [];
    const first = await f.list(OWNER, { limit: 60 });
    expect(first.total).toBe(200);
    seen.push(...first.bookings.map((b) => b.id));
    // The one the page ended on and one before it.
    for (const id of [seen.at(-1) ?? "", seen[3] ?? ""]) await f.calendars.cancelBooking(OWNER, place.id, id);
    for (let after = first.next; after !== null; ) {
      const page = await f.list(OWNER, { limit: 60, after });
      seen.push(...page.bookings.map((b) => b.id));
      after = page.next;
    }
    expect(seen).toHaveLength(200);
    expect(new Set(seen).size).toBe(200);
  });

  test("a day is the calendar's day, and an evening past midnight belongs to the day it began", async () => {
    const f = setup();
    // cal1 is in Berlin, one hour ahead of UTC.
    const midnight = Date.parse(DAY);
    f.registry.updateOwned("cal1", OWNER, { week: { 0: [{ start: "20:00", end: "24:00" }], 1: [{ start: "00:00", end: "02:00" }] } });
    const before = await f.book("cal1", midnight - 90 * MIN, "ref_before");
    const late = await f.book("cal1", midnight + 23.5 * HOUR, "ref_late");
    const days = async (at: number) => (await f.list(OWNER, { fromDay: dayOf(at), toDay: dayOf(at) })).bookings.map((b) => b.id);
    expect(await days(midnight)).toEqual([late]);
    expect(await days(midnight - 24 * HOUR)).toEqual([before]);
    expect(await days(midnight + 24 * HOUR)).toEqual([]);
  });

  test("backwards, too long, or while deltat is away: refused", async () => {
    const f = setup();
    const ask = (q: Partial<OwnerBookingsQuery>) => f.calendars.bookings(OWNER, { fromDay: DAY, toDay: DAY, limit: 50, ...q });
    expect((await ask({ toDay: dayOf(T - 48 * HOUR) })).ok).toBe(false);
    expect((await ask({ toDay: dayOf(T + 90 * 24 * HOUR) })).ok).toBe(false);
    f.state.readsFail = true;
    expect(await ask({})).toMatchObject({ ok: false, error: expect.stringContaining("Try again") });
  });
});

describe("cancelling one of them", () => {
  test("cancels the whole group, forgets the guest, and says whether they get an email", async () => {
    const f = setup();
    const place = await restaurant(f, 3);
    const group = await Promise.all(place.tables.map((t) => f.book(t, T, "ref_group")));
    const quiet = await f.book("cal1", T, "ref_quiet", { email: null });
    expect(await f.calendars.cancelBooking(OWNER, place.id, group[1] ?? "")).toEqual({ ok: true, value: { guestIsMailed: true, refunded: false, stillTaken: [] } });
    expect(await f.calendars.cancelBooking(OWNER, "cal1", quiet)).toEqual({ ok: true, value: { guestIsMailed: false, refunded: false, stillTaken: [] } });
    expect((await f.list(OWNER)).total).toBe(0);
    expect(await f.details.forAccount(ANNA)).toEqual([]);
    await f.mail.run();
    expect(f.mailed.map((m) => m.to)).toEqual(["anna@example.com"]);
  });

  test("nobody cancels on a calendar that is not theirs, also not through one that is", async () => {
    const f = setup();
    const id = await f.book("cal1", T, "ref_1");
    expect((await f.calendars.cancelBooking(BEN, "cal1", id)).ok).toBe(false);
    expect((await f.calendars.cancelBooking(BEN, "cal2", id)).ok).toBe(false);
    expect(f.state.cancelled).toEqual([]);
  });
});
