import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitHold, holdSlot } from "../bookable-service";
import { DetailsFull, openBookingDetailsStore, type BookingDetails } from "../booking-details";
import { DEFAULT_RULES, type BookingRules } from "../booking-rules";
import { sharesOf, withinShares } from "../fair-share";
import { createHandovers } from "../handover-service";
import { openOpenHolds } from "../open-holds";
import { CARLA, setupHandover } from "./handover-fixtures";
import { ANNA, BEN, MIN, NOW, OWNER, annaContact, setupMeetings, tmpPath } from "./meeting-fixtures";

// How much one person and one calendar can take of the site, at the limit and when many ask at once.

const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ALWAYS_OPEN = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [{ start: "00:00", end: "24:00" }]]));

function setup(calendars: Record<string, Partial<BookingRules>>, { signIn = false } = {}) {
  const f = setupMeetings({ mode: "instant" });
  f.state.free = [{ start: NOW - DAY, end: NOW + 400 * DAY }];
  for (const [id, rules] of Object.entries(calendars)) {
    f.registry.register({ id, name: id, slotMinutes: 60, timezone: "UTC", owner: OWNER });
    f.registry.updateOwned(id, OWNER, { week: ALWAYS_OPEN, requireLoginToBook: signIn, bookingMode: "instant", rules: { ...DEFAULT_RULES, ...rules } });
    f.state.resources.set(id, { id, parentId: null, name: id, capacity: 1, bufferAfter: null });
  }
  const hold = (id: string, hours: number, account: string | null) => holdSlot(f, id, NOW + hours * HOUR, NOW + (hours + 1) * HOUR, account);
  const book = async (id: string, hours: number, account: string | null) => {
    const held = await hold(id, hours, account);
    return held.ok ? commitHold(f, id, held.value.holdId, "Anna", null, account) : held;
  };
  /** As many bookings as asked for, there without going through the limits. */
  const seed = async (account: string | null, calendarId: string, count: number, from = 48) => {
    const all = Array.from({ length: count }, (_, i) => ({ id: `${calendarId}-${account}-${i}`, resourceId: calendarId, start: NOW + (from + i) * HOUR, end: NOW + (from + i + 1) * HOUR, label: `ref_${calendarId}_${i}` }));
    f.state.seededBookings.push(...all);
    await f.details.put(...all.map(({ id }) => row(id, { account, calendarId })));
  };
  return { ...f, hold, book, seed };
}
/** Handing over the calendars of `f`, which nobody pays for. */
function setupHandoverOn(f: ReturnType<typeof setup>) {
  const handovers = createHandovers({ ...f, purchases: { forCalendar: () => [], forBooking: () => undefined }, noRoomFor: () => null, isImporting: () => false, revokePasses: async () => ({ ok: true, value: 0 }) });
  const offer = async (calendarId: string, owner: string) => {
    const made = await handovers.offer(owner, calendarId);
    if (!made.ok) throw new Error(made.error);
    return made.value;
  };
  return { handovers, offer };
}
const row = (bookingId: string, over: Partial<BookingDetails> = {}): BookingDetails => ({
  bookingId, calendarId: "a", account: null, name: "Anna", email: null, note: null, source: "web", createdAt: NOW, ...over,
});

describe("one person on one calendar", () => {
  test("five where the owner said nothing, also for a calendar from before there was a limit", async () => {
    const { book } = setup({ a: {} });
    for (let i = 1; i <= 5; i += 1) expect((await book("a", i, ANNA)).ok).toBe(true);
    expect(await book("a", 6, ANNA)).toEqual({ ok: false, error: "One person can have 5 bookings ahead here, and you have 5. Cancel one first, or ask the owner." });
    expect((await book("a", 6, BEN)).ok).toBe(true);
  });

  test("what the owner chose instead: fewer, more, or no limit", async () => {
    const { book } = setup({ one: { bookingsPerPerson: 1 }, seven: { bookingsPerPerson: 7 }, none: { bookingsPerPerson: "none" } });
    const taken = async (id: string) => {
      let n = 0;
      while (n < 12 && (await book(id, n + 1, ANNA)).ok) n += 1;
      return n;
    };
    expect([await taken("one"), await taken("seven"), await taken("none")]).toEqual([1, 7, 12]);
  });

  test("a visitor without an account cannot be counted, so the site's number stops none", async () => {
    const { book } = setup({ a: {} });
    for (let i = 1; i <= 8; i += 1) expect((await book("a", i, null)).ok).toBe(true);
  });

  test("the owner fills their own calendar", async () => {
    const { book } = setup({ a: {} });
    for (let i = 1; i <= 8; i += 1) expect((await book("a", i, OWNER)).ok).toBe(true);
  });

  test("a request that waits counts, and says how to get out of it", async () => {
    const f = setup({ a: { bookingsPerPerson: 2 } });
    expect((await f.book("a", 1, ANNA)).ok).toBe(true);
    f.registry.updateOwned("a", OWNER, { bookingMode: "request" });
    const ask = (hours: number) => f.service.request({ calendarId: "a", requester: ANNA, contact: annaContact, start: NOW + hours * HOUR, end: NOW + (hours + 1) * HOUR });
    expect((await ask(2)).ok).toBe(true);
    expect(await ask(3)).toEqual({ ok: false, error: "One person can have 2 bookings ahead here, counting the requests you are waiting for. Withdraw one first, or wait for the answer." });
  });
});

describe("one account on the whole site", () => {
  const twenty = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`c${i}`, {}]));

  test("a hundred ahead over all calendars, and one that is over makes room", async () => {
    const f = setup(twenty);
    for (let i = 0; i < 20; i += 1) await f.seed(ANNA, `c${i}`, 5);
    expect(await f.book("c20", 1, ANNA)).toEqual({ ok: false, error: "One account can have 100 bookings ahead on this site, and you have 100. Cancel one first, or wait until one is over." });
    expect((await f.book("c20", 1, BEN)).ok).toBe(true);
    f.clock.now = NOW + 48 * HOUR + 1;
    expect((await f.book("c20", 60, ANNA)).ok).toBe(true);
  });

  test("bookings on calendars of one's own are not counted", async () => {
    const f = setup(twenty);
    f.registry.register({ id: "mine", name: "mine", slotMinutes: 60, timezone: "UTC", owner: ANNA });
    await f.seed(ANNA, "mine", 100);
    expect((await f.book("c20", 1, ANNA)).ok).toBe(true);
  });

  test("two at the same moment on two calendars do not get past it together", async () => {
    const f = setup(twenty);
    for (let i = 0; i < 19; i += 1) await f.seed(ANNA, `c${i}`, 5);
    await f.seed(ANNA, "c19", 4);
    f.state.latencyMs = 1;
    const both = await Promise.all([f.book("c19", 1, ANNA), f.book("c20", 1, ANNA)]);
    expect(both.map((b) => b.ok).toSorted()).toEqual([false, true]);
  });

  test("nothing is booked while deltat cannot say what is over", async () => {
    const f = setup({ a: { bookingsPerPerson: 1 } });
    await f.seed(ANNA, "a", 1);
    f.state.readsFail = true;
    expect((await f.hold("a", 1, ANNA)).ok).toBe(false);
    expect(f.openHolds.by(ANNA)).toEqual([]);
  });
});

test("a hold that was taken back with its step is not counted, and the next one works", async () => {
  const f = setup({ a: {} });
  const calendar = f.registry.get("a");
  if (!calendar) throw new Error("no calendar");
  const hold = { holdId: "h", calendarId: "a", start: NOW, end: NOW + HOUR, expiresAt: NOW + HOUR, account: ANNA, more: [], label: "h", heldAt: NOW, cancel: { kind: "always" }, isPaying: false } as const;
  const broken = withinShares(f, calendar, ANNA, NOW, () => {
    f.openHolds.open(hold);
    throw new Error("the disk is full after all");
  });
  await expect(broken).rejects.toThrow("the disk is full");
  expect(f.openHolds.by(ANNA)).toEqual([]);
  expect((await f.book("a", 1, ANNA)).ok).toBe(true);
});

test("two processes on one database, as during a deploy, stop at the limit together", async () => {
  const folder = mkdtempSync(join(tmpdir(), "tap-share-"));
  const site = (calendarId: string) =>
    Bun.spawn(
      [
        process.execPath,
        "-e",
        `const [lib, folder, id] = ${JSON.stringify([join(import.meta.dir, ".."), folder, calendarId])};
        const [{ withinShares }, { openBookingDetailsStore }, { openOpenHolds }, { openMeetingRequestStore }, { DEFAULT_RULES }] =
          await Promise.all(["fair-share", "booking-details", "open-holds", "meeting-requests", "booking-rules"].map((name) => import(lib + "/" + name + ".ts")));
        const at = (name) => folder + "/" + name + ".json";
        const openHolds = openOpenHolds(at("open-holds"));
        const deps = { details: openBookingDetailsStore(at("details")), openHolds, requests: openMeetingRequestStore(at("requests")), registry: { ownerOf: () => "owner" }, dt: { bookings: { getMany: async () => ({}) } } };
        const now = Date.now();
        for (let i = 0; i < 40; i += 1) {
          const hold = { holdId: id + i, calendarId: id, start: now, end: now + 1, expiresAt: now + 600000, account: "anna", more: [], label: id + i, heldAt: now, cancel: { kind: "always" }, isPaying: false };
          await withinShares(deps, { id, rules: { ...DEFAULT_RULES, bookingsPerPerson: "none" }, floor: null }, "anna", now, () => openHolds.open(hold));
        }`,
      ],
      { env: { PATH: process.env.PATH, LIMIT_BOOKINGS_PER_ACCOUNT: "7", LIMIT_OPEN_HOLDS: "none" }, stderr: "pipe" }
    );
  const both = [site("older"), site("newer")];
  expect(await Promise.all(both.map(async (p) => [await p.exited, await new Response(p.stderr).text()]))).toEqual([[0, ""], [0, ""]]);
  expect(openOpenHolds(join(folder, "open-holds.json")).by("anna")).toHaveLength(7);
}, 30_000);

describe("the share of one calendar and one owner", () => {
  test("a calendar with 10,000 bookings takes no more, not even from its owner, and the next one still does", async () => {
    const f = setup({ a: {}, b: {} });
    await f.details.put(...Array.from({ length: 10_000 }, (_, i) => row(`b${i}`)));
    const full = { ok: false, error: "This calendar has 10,000 bookings, the most one calendar can have on this site. Try again in a few days, or ask its owner." } as const;
    for (const who of [ANNA, OWNER, null]) expect(await f.book("a", 1, who)).toEqual(full);
    expect((await f.book("b", 1, ANNA)).ok).toBe(true);
    await f.details.erase({ bookingId: "b1" });
    expect((await f.book("a", 1, ANNA)).ok).toBe(true);
  });

  test("a calendar cannot be taken over by an owner who would have more than the share with it", async () => {
    const f = setupHandover();
    const have = async (calendarId: string, count: number) => f.details.put(...Array.from({ length: count }, (_, i) => row(`${calendarId}-${i}`, { calendarId })));
    for (const [id, count] of [["one", 10_000], ["two", 10_000], ["three", 4_990]] as const) {
      f.registry.register({ id, name: id, slotMinutes: 60, timezone: "UTC", owner: CARLA });
      await have(id, count);
    }
    await have("court", 11);
    const { code } = await f.offer("court", BEN);
    expect(await f.handovers.take(code, CARLA)).toMatchObject({ ok: false, error: expect.stringContaining("25,000 bookings on all their calendars") });
    expect(f.registry.ownerOf("court")).toBe(BEN);
    await f.details.erase({ bookingId: "court-0" });
    expect(await f.handovers.take(code, CARLA)).toMatchObject({ ok: true });
    // It counts for its new owner from now on, and no more for the one before.
    expect([f.details.fullFor("court"), f.details.fullFor("cinema")]).toEqual(["owner", null]);
  });

  test("after a takeover the new owner books there without a limit, and the one before is a guest like any other", async () => {
    const f = setup({ a: {} });
    const { handovers, offer } = setupHandoverOn(f);
    for (let i = 1; i <= 8; i += 1) expect((await f.book("a", i, OWNER)).ok).toBe(true);
    const { code } = await offer("a", OWNER);
    expect(await handovers.take(code, BEN)).toMatchObject({ ok: true });
    for (let i = 11; i <= 18; i += 1) expect((await f.book("a", i, BEN)).ok).toBe(true);
    for (let i = 21; i <= 25; i += 1) expect((await f.book("a", i, OWNER)).ok).toBe(true);
    expect(await f.book("a", 26, OWNER)).toMatchObject({ ok: false, error: expect.stringContaining("you have 5") });
  });

  const small = (calendar: number, owner: number) => {
    const { registry } = setupMeetings();
    const [first, second] = ["cal1", "cal2"];
    registry.register({ id: second, name: "Second", slotMinutes: 60, timezone: "UTC", owner: OWNER });
    const most = { calendar, owner };
    const path = tmpPath(`details_${crypto.randomUUID()}`);
    const store = openBookingDetailsStore(path, { sharesOf: (id) => sharesOf(registry, id).map((share) => ({ ...share, most: most[share.of] })) });
    return { store, first, second };
  };

  test("all calendars of one owner share one number", async () => {
    const { store, first, second } = small(3, 4);
    await store.put(row("1", { calendarId: first }), row("2", { calendarId: first }), row("3", { calendarId: second }));
    expect([store.fullFor(first), store.fullFor("somebody else's")]).toEqual([null, null]);
    await store.put(row("4", { calendarId: second }));
    expect([store.fullFor(first), store.fullFor(second), store.fullFor("somebody else's")]).toEqual(["owner", "owner", null]);
  });

  test("what does not fit is not stored in part, a row that is there can still change, and a paid one always fits", async () => {
    const { store, first } = small(2, 9);
    await store.put(row("1", { calendarId: first }));
    await expect(store.put(row("2", { calendarId: first }), row("3", { calendarId: first }))).rejects.toBeInstanceOf(DetailsFull);
    expect(await store.forCalendar(first)).toHaveLength(1);
    await store.put(row("2", { calendarId: first }));
    await store.put(row("2", { calendarId: first, name: "Berta" }));
    await store.putPaid(row("3", { calendarId: first }));
    expect((await store.forCalendar(first)).map((d) => d.name)).toEqual(["Anna", "Berta", "Anna"]);
  });
});
