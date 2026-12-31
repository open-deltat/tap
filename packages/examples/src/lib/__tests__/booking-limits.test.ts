import { describe, expect, test } from "bun:test";
import { commitHold, holdSlot, releaseHold } from "../bookable-service";
import { DEFAULT_RULES, type BookingRules } from "../booking-rules";
import { fullDays } from "../booking-limits";
import { searchCalendars } from "../calendar-search";
import { createHoldBudget } from "../hold-budget";
import { createDirectBookings } from "../direct-booking";
import { cancelMyBooking } from "../my-bookings";
import { ANNA, BEN, MIN, NOW, OWNER, T, annaContact, setupMeetings } from "./meeting-fixtures";

// Every rule at its limit, one below and one above, many at once, and calendars with rules of their own
// next to each other. Against a deltat in memory; the live one is in integration/booking-rules.integration.test.ts.

const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ALWAYS_OPEN = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [{ start: "00:00", end: "24:00" }]]));

/** Calendars open around the clock in UTC, an hour each, with these rules. */
function setup(calendars: Record<string, Partial<BookingRules>>) {
  const f = setupMeetings({ mode: "instant" });
  f.state.free = [{ start: NOW - DAY, end: NOW + 400 * DAY }];
  for (const [id, rules] of Object.entries(calendars)) {
    f.registry.register({ id, name: id, slotMinutes: 60, timezone: "UTC", owner: OWNER });
    f.registry.updateOwned(id, OWNER, { week: ALWAYS_OPEN, requireLoginToBook: false, bookingMode: "instant", rules: { ...DEFAULT_RULES, ...rules } });
    f.state.resources.set(id, { id, parentId: null, name: id, capacity: 1, bufferAfter: null });
  }
  const hold = (id: string, start: number, account: string | null) => holdSlot(f, id, start, start + HOUR, account);
  const book = async (id: string, start: number, account: string | null) => {
    const held = await hold(id, start, account);
    return held.ok ? commitHold(f, id, held.value.holdId, "Anna", null, account) : held;
  };
  const booked = async (id: string) => (await f.dt.bookings.get(id)).map((b) => b.start);
  return { ...f, hold, book, booked };
}
const person = (i: number) => `https://issuer.test#person${i}`;
/** Monday 7 January 2036, 00:00 UTC, two days after now. */
const MON = Date.UTC(2036, 0, 7);

describe("each rule at its limit, one below and one above", () => {
  test("how far ahead", async () => {
    const { hold } = setup({ week: { ahead: { kind: "days", days: 7 } }, dates: { ahead: { kind: "dates", from: "2036-01-07", to: "2036-01-08" } } });
    const last = Date.UTC(2036, 0, 12, 23);
    expect((await hold("week", last, person(1))).ok).toBe(true);
    expect(await hold("week", last + HOUR, person(2))).toEqual({ ok: false, error: "This can be booked up to 7 days ahead. Pick a day until Sat 12 Jan." });
    expect((await hold("dates", MON - HOUR, person(3))).ok).toBe(false);
    expect((await hold("dates", MON, person(4))).ok).toBe(true);
    expect((await hold("dates", MON + 2 * DAY - HOUR, person(5))).ok).toBe(true);
    expect((await hold("dates", MON + 2 * DAY, person(6))).ok).toBe(false);
  });

  test("the notice", async () => {
    const { hold, clock } = setup({ a: { noticeMinutes: 120 } });
    expect((await hold("a", NOW + 2 * HOUR, person(1))).ok).toBe(true);
    expect(await hold("a", NOW + HOUR, person(2))).toMatchObject({ ok: false, error: expect.stringContaining("at least 2 hours before") });
    clock.now += MIN;
    expect((await hold("a", NOW + 2 * HOUR, person(3))).ok).toBe(false);
  });

  test("bookings one person has ahead: held ones count, past ones do not, and a cancelled one makes room", async () => {
    const { hold, book, clock, ...f } = setup({ a: { bookingsPerPerson: 2 } });
    const deps = { ...f, meetings: f.service, notify: async () => {} };
    expect((await book("a", MON, ANNA)).ok).toBe(true);
    const second = await hold("a", MON + HOUR, ANNA);
    expect(await hold("a", MON + 2 * HOUR, ANNA)).toMatchObject({ ok: false, error: expect.stringContaining("Book or give up what you hold first") });
    if (!second.ok) throw new Error(second.error);
    await releaseHold(f, "a", second.value.holdId);
    const again = await book("a", MON + 2 * HOUR, ANNA);
    if (!again.ok) throw new Error(again.error);
    expect(await hold("a", MON + 3 * HOUR, ANNA)).toEqual({ ok: false, error: "One person can have 2 bookings ahead here, and you have 2. Cancel one first, or ask the owner." });
    expect((await book("a", MON + 3 * HOUR, BEN)).ok).toBe(true);
    expect((await cancelMyBooking(deps, ANNA, again.value.bookingId)).ok).toBe(true);
    expect((await book("a", MON + 4 * HOUR, ANNA)).ok).toBe(true);
    clock.now = MON + 1;
    expect((await book("a", MON + 5 * HOUR, ANNA)).ok).toBe(true);
  });

  test("bookings on one day and in one week, each by itself", async () => {
    const { book } = setup({ day: { bookingsPerDay: 2 }, week: { bookingsPerWeek: 2 } });
    for (const id of ["day", "week"]) for (const i of [0, 1]) expect((await book(id, MON + i * HOUR, person(i))).ok).toBe(true);
    expect(await book("day", MON + 2 * HOUR, person(2))).toEqual({ ok: false, error: "Mon 7 Jan is full: this calendar takes 2 bookings a day. Pick another day." });
    expect((await book("day", MON + DAY, person(2))).ok).toBe(true);
    expect(await book("week", MON + DAY, person(2))).toMatchObject({ ok: false, error: expect.stringContaining("The week of Tue 8 Jan is full") });
    expect((await book("week", MON - HOUR, person(2))).ok).toBe(true);
    expect((await book("week", MON + 7 * DAY, person(3))).ok).toBe(true);
  });

  test.each([
    ["an account", BEN],
    ["a visitor", null],
  ])("holding the last places of a day keeps nobody from booking: %s books first and has it", async (_, first) => {
    const { hold, book, booked, ...f } = setup({ a: { bookingsPerDay: 2 } });
    const held = [await hold("a", MON, ANNA), await hold("a", MON + HOUR, ANNA)];
    expect(await Promise.all([2, 3].map(async (i) => (await book("a", MON + i * HOUR, first)).ok))).toEqual([true, true]);
    for (const h of held) {
      if (!h.ok) throw new Error(h.error);
      expect(await commitHold(f, "a", h.value.holdId, "Anna", null, ANNA)).toMatchObject({ ok: false, isLost: true, error: expect.stringContaining("Mon 7 Jan is full") });
    }
    expect(await booked("a")).toHaveLength(2);
    expect(f.openHolds.on(["a"])).toEqual([]);
  });

  test("of many who hold the last place at once, one books it", async () => {
    const { hold, booked, state, ...f } = setup({ a: { bookingsPerDay: 1 } });
    const people = [null, ...Array.from({ length: 9 }, (_, i) => person(i))];
    const held = await Promise.all(people.map((who, i) => hold("a", MON + i * HOUR, who)));
    state.latencyMs = 1;
    const outcomes = await Promise.all(held.map((h, i) => (h.ok ? commitHold(f, "a", h.value.holdId, "Anna", null, people[i] ?? null) : h)));
    expect(held.every((h) => h.ok)).toBe(true);
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    expect(await booked("a")).toHaveLength(1);
  });

  test("the owner books past a full day, also what they held before it was full", async () => {
    const { hold, book, ...f } = setup({ a: { bookingsPerDay: 1 } });
    const held = await hold("a", MON, OWNER);
    expect((await book("a", MON + HOUR, ANNA)).ok).toBe(true);
    expect(held.ok && (await commitHold(f, "a", held.value.holdId, "Owner", null, OWNER)).ok).toBe(true);
  });

  test("two open holds on the whole site, on one calendar or on two", async () => {
    const { hold } = setup({ one: {}, two: {} });
    const [bea, tooMany] = [person(1), { ok: false, error: expect.stringContaining("already holding 2 times") }];
    expect((await hold("one", MON, ANNA)).ok && (await hold("one", MON + HOUR, ANNA)).ok).toBe(true);
    expect((await hold("one", MON + 2 * HOUR, bea)).ok && (await hold("two", MON, bea)).ok).toBe(true);
    for (const who of [ANNA, bea]) for (const id of ["one", "two"]) expect(await hold(id, MON + 5 * HOUR, who)).toMatchObject(tooMany);
  });
});

describe("fifty at once", () => {
  const fifty = <T>(run: (i: number) => Promise<T>) => Promise.all(Array.from({ length: 50 }, (_, i) => run(i)));

  test("one person never gets past what one person can have", async () => {
    const { book, booked, state, openHolds } = setup({ a: { bookingsPerPerson: 3 } });
    state.latencyMs = 1;
    // Again and again, because two open holds alone would stop most of them.
    for (let round = 0; round < 4; round += 1) await fifty((i) => book("a", MON + (round * 50 + i) * HOUR, ANNA));
    expect(await booked("a")).toHaveLength(3);
    expect(openHolds.on(["a"])).toEqual([]);
  });

  test("fifty people never get past what a day and a week take", async () => {
    const { book, booked, state } = setup({ day: { bookingsPerDay: 7 }, week: { bookingsPerWeek: 9 } });
    state.latencyMs = 1;
    await Promise.all([fifty((i) => book("day", MON + (i % 24) * HOUR, person(i))), fifty((i) => book("week", MON + i * HOUR, person(i)))]);
    expect(await booked("day")).toHaveLength(7);
    expect(await booked("week")).toHaveLength(9);
  });

  test("people without an account are counted for the day, and nobody is counted as a person", async () => {
    const { book, booked } = setup({ a: { bookingsPerDay: 5 } });
    await fifty((i) => book("a", MON + (i % 24) * HOUR, null));
    expect(await booked("a")).toHaveLength(5);
  });

  test("requests to an owner count together with what is booked", async () => {
    const { registry, service, store, book, state } = setup({ a: { bookingsPerPerson: 3 } });
    expect((await book("a", MON, ANNA)).ok).toBe(true);
    registry.updateOwned("a", OWNER, { bookingMode: "request" });
    state.latencyMs = 1;
    await fifty((i) => service.request({ calendarId: "a", requester: ANNA, contact: annaContact, start: MON + (i + 1) * HOUR, end: MON + (i + 2) * HOUR }));
    expect(store.listForRequester(ANNA)).toHaveLength(2);
  });
});

test("a day is the calendar's own, also when the clock changes", () => {
  const rules = { ...DEFAULT_RULES, bookingsPerDay: 1 };
  const berlin = { rules, timezone: "Europe/Berlin" };
  // 28 March 2027 has 23 hours in Berlin, 31 October 25. The first and the last minute, and one either side.
  for (const [day, from, to] of [
    ["2027-03-28", "2027-03-27T23:00:00Z", "2027-03-28T22:00:00Z"],
    ["2027-10-31", "2027-10-30T22:00:00Z", "2027-10-31T23:00:00Z"],
  ] as const) {
    const [start, end] = [Date.parse(from), Date.parse(to)];
    expect(fullDays(berlin, [start])).toEqual([day]);
    expect(fullDays(berlin, [end - 1])).toEqual([day]);
    expect(fullDays(berlin, [start - 1])).not.toEqual([day]);
    expect(fullDays(berlin, [end])).not.toEqual([day]);
  }
  const weekly = { rules: { ...DEFAULT_RULES, bookingsPerWeek: 1 }, timezone: "Europe/Berlin" };
  expect(fullDays(weekly, [Date.parse("2027-03-28T21:59:00Z")])).toEqual(["22", "23", "24", "25", "26", "27", "28"].map((d) => `2027-03-${d}`));
  expect(fullDays(weekly, [Date.parse("2027-03-28T22:00:00Z")])[0]).toBe("2027-03-29");
});

describe("what lists of times say", () => {
  test("a full day is left out for assistants and search, and the owner still sees it", async () => {
    const f = setup({ a: { bookingsPerDay: 1, noticeMinutes: 60 } });
    f.registry.updateOwned("a", OWNER, { listing: { kind: "sport/tennis-court", place: "Cologne", lat: 50.9, lon: 6.9 } });
    const direct = createDirectBookings({ ...f, payments: { ...f.payments, start: async () => ({ ok: false, error: "no" }) }, meetings: f.service, notify: async () => {}, holdBudget: createHoldBudget({ anybodySignsUp: () => false }), bookingBase: null });
    const times = async (account: string, day: string) => {
      const free = await direct.free(account, "a", day);
      return free.ok ? free.value.times.length : -1;
    };
    // Now is 08:00, and an hour's notice leaves 09:00 to 23:00.
    expect(await times(ANNA, "2036-01-05")).toBe(15);
    expect(await times(OWNER, "2036-01-05")).toBe(16);
    expect((await f.book("a", MON, ANNA)).ok).toBe(true);
    expect(await times(BEN, "2036-01-07")).toBe(0);
    expect(await times(OWNER, "2036-01-07")).toBeGreaterThan(20);
    const hits = async (day: string) => {
      const near = { lat: 50.9, lon: 6.9, km: 5, kind: null, maxPriceCents: null, people: null } as const;
      const found = await searchCalendars({ dt: f.dt, registry: f.registry, now: f.now }, { ...near, day, days: 1, from: "00:00", to: "24:00" });
      return found.ok ? found.value.hits.length : -1;
    };
    expect([await hits("2036-01-07"), await hits("2036-01-08")]).toEqual([0, 1]);
  });
});

/** The same numbers every time, so that a failure can be looked at again. */
function dice(seed: number) {
  let state = seed;
  return (n: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * n);
  };
}

test("calendars with different rules next to each other never affect each other", async () => {
  for (let seed = 1; seed <= 12; seed += 1) {
    const roll = dice(seed);
    const maybe = <T>(value: T) => (roll(2) === 0 ? null : value);
    const randomRules = (): BookingRules => ({
      ...DEFAULT_RULES,
      ahead: roll(3) === 0 ? { kind: "dates", from: "2036-01-06", to: `2036-01-${10 + roll(10)}` } : { kind: "days", days: 1 + roll(14) },
      noticeMinutes: roll(3) * 12 * 60,
      bookingsPerPerson: maybe(roll(4) === 0 ? "none" : 1 + roll(3)),
      bookingsPerDay: maybe(1 + roll(3)),
      bookingsPerWeek: maybe(2 + roll(5)),
    });
    const all = { a: randomRules(), b: randomRules(), c: randomRules() };
    const ids = ["a", "b", "c"] as const;
    const steps = Array.from({ length: 120 }, () => ({ id: ids[roll(3)] ?? "a", start: NOW + roll(16 * 24) * HOUR, who: person(roll(4)) }));

    const together = setup(all);
    const outcomes: { id: string; ok: boolean }[] = [];
    // What each calendar should have taken by its own rules alone, worked out without the code under test.
    const taken = new Map<string, { start: number; who: string }[]>(ids.map((id) => [id, []]));
    for (const { id, start, who } of steps) {
      const rules = all[id];
      const before = taken.get(id) ?? [];
      const day = (ms: number) => Math.floor(ms / DAY);
      const week = (ms: number) => Math.floor((day(ms) + 3) / 7);
      const today = day(NOW) * DAY;
      const [from, until] = rules.ahead.kind === "days" ? [NOW, today + (rules.ahead.days + 1) * DAY] : [Date.parse(rules.ahead.from), Date.parse(rules.ahead.to) + DAY];
      const fits = (most: number | null, count: number) => most === null || count < most;
      const expected =
        start >= Math.max(from, NOW + rules.noticeMinutes * MIN) &&
        start < until &&
        fits(rules.bookingsPerPerson === "none" ? null : (rules.bookingsPerPerson ?? 5), before.filter((b) => b.who === who && b.start > NOW).length) &&
        fits(rules.bookingsPerDay, before.filter((b) => day(b.start) === day(start)).length) &&
        fits(rules.bookingsPerWeek, before.filter((b) => week(b.start) === week(start)).length);
      const { ok } = await together.book(id, start, who);
      expect({ seed, id, rules, start: new Date(start).toISOString(), before, ok }).toEqual({ seed, id, rules, start: new Date(start).toISOString(), before, ok: expected });
      outcomes.push({ id, ok });
      if (ok) before.push({ start, who });
    }

    for (const id of ids) {
      const alone = setup({ [id]: all[id] });
      const theirs: boolean[] = [];
      for (const step of steps.filter((s) => s.id === id)) theirs.push((await alone.book(id, step.start, step.who)).ok);
      expect({ seed, id, ok: theirs }).toEqual({ seed, id, ok: outcomes.filter((o) => o.id === id).map((o) => o.ok) });
    }
  }
}, 30_000);
