/**
 * Live-server suite for places: calendars with a drawn plan, whose tables and seats are deltat
 * resources of their own. What the unit tests cannot reach is many people and the owner acting on the
 * same table at the same moment, and that a time shown as free is one deltat accepts.
 *
 * It drives the functions the booking page, the dashboard and the hosted MCP call. Gated on
 * DELTAT_INTEGRATION_PORT like the suites beside it:
 *   DELTAT_INTEGRATION_PORT=5445 DELTAT_INTEGRATION_PASSWORD=verify \
 *     bun test packages/examples/integration/places.integration.test.ts
 */
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DeltaT, expandRecurrence } from "@open-deltat/client";
import type { WeekHours } from "../src/examples/builder/schedule";
import { PICK_FROM_PLAN, commitHold, holdSlot, holdTogether, openTime, releaseHold } from "../src/lib/bookable-service";
import { offeredTimes, timesIn } from "../src/lib/offered-times";
import { openBookingDetailsStore } from "../src/lib/booking-details";
import { openCancelling } from "../src/lib/cancelling";
import { createStillTaken } from "../src/lib/import/still-taken";
import { createBookingPassService } from "../src/lib/booking-pass-service";
import { openBookingPassStore } from "../src/lib/booking-passes";
import { MAX_READS, searchCalendars, type SearchQuery } from "../src/lib/calendar-search";
import { restaurantPlan, screenPlan } from "../src/lib/example-plans";
import type { FloorPlan, FloorPlanInput } from "../src/lib/floor-plan";
import { describeFloorPlan, toFloorPlanInput } from "../src/lib/floor-plan-mcp";
import { createMeetingService } from "../src/lib/meeting-request-service";
import { noGuestMail } from "../src/lib/guest-mail";
import { openMeetingRequestStore } from "../src/lib/meeting-requests";
import { listMyBookings, cancelMyBooking } from "../src/lib/my-bookings";
import { readDocument } from "../src/lib/network-listing";
import { listingsDocument, openSigningKey } from "../src/lib/network-publish";
import { createMyCalendars, type CreateCalendarInput } from "../src/lib/my-calendars";
import { openOpenHolds } from "../src/lib/open-holds";
import { cancelOwnedBooking, getOwnedCalendar, renameOwnedCalendar, rollOpenHours, saveAvailability } from "../src/lib/owned-calendar-service";
import { MAX_ITEMS_PER_OWNER, readPlaceDay, setFloorPlan } from "../src/lib/place-service";
import { openBookableRegistry } from "../src/lib/public-bookables";
import { createRateLimiter } from "../src/lib/rate-limit";
import { noPayments } from "../src/lib/__tests__/meeting-fixtures";

const PORT_ENV = process.env.DELTAT_INTEGRATION_PORT;
const enabled = PORT_ENV !== undefined && PORT_ENV !== "";
const scratchDir = enabled ? mkdtempSync(join(tmpdir(), "tap-places-it-")) : "";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const OWNER = "https://issuer.test#owner";
const ANNA = "https://issuer.test#anna";
const BERLIN = "Europe/Berlin";
const NEW_YORK = "America/New_York";

const localDate = (ms: number, timeZone: string): string => {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(ms);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
};
const localTime = (ms: number, timeZone: string): string =>
  new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms);
const plusDays = (day: string, days: number): string => new Date(Date.parse(day) + days * DAY).toISOString().slice(0, 10);

/** Asked for once, so that midnight during a run moves nothing. */
const TODAY = localDate(Date.now(), BERLIN);
/** The day most tests book on, and the one after it. */
const SOON = plusDays(TODAY, 3);
const LATER = plusDays(TODAY, 4);

const hoursOn = (days: readonly number[], ...blocks: readonly (readonly [string, string])[]): WeekHours =>
  Object.fromEntries(days.map((dow) => [dow, blocks.map(([start, end]) => ({ start, end }))]));
const everyDay = (...blocks: readonly (readonly [string, string])[]): WeekHours => hoursOn([0, 1, 2, 3, 4, 5, 6], ...blocks);
/** Two weekdays only: an older deltat writes every opening to disk by itself, and hundreds of calendars are made here. */
const TEN_TO_TWO = hoursOn([SOON, LATER].map((day) => new Date(day).getUTCDay()), ["10:00", "14:00"]);
/** The moment a clock in the zone shows this time. */
const at = (day: string, time: string, timeZone: string): number =>
  the(expandRecurrence({ daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startTime: time, endTime: "24:00", fromDate: day, toDate: day, timeZone })[0], "a time that exists").start;

type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };
function must<T>(outcome: Outcome<T>): T {
  if (!outcome.ok) throw new Error(`expected ok, got: ${outcome.error}`);
  return outcome.value;
}
const refusal = (outcome: Outcome<unknown>): string | null => (outcome.ok ? null : outcome.error);
function the<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`expected ${what}`);
  return value;
}

/** Tables next to each other in one row, by name. */
const tables = (...names: readonly string[]): FloorPlanInput => ({
  width: 40,
  height: 10,
  items: names.map((name, i) => ({ name, x: i * 2, y: 0, width: 1, height: 1 })),
});
/** Seats in rows of 30: S1, S2 and so on. */
const seats = (count: number, prefix = "S"): FloorPlanInput => ({
  width: 30,
  height: 40,
  items: Array.from({ length: count }, (_, i) => ({ name: `${prefix}${i + 1}`, x: i % 30, y: Math.floor(i / 30), width: 1, height: 1 })),
});
/** A stored plan as the editor sends it back. */
const asInput = ({ width, height, items, marks, revision }: FloorPlan): FloorPlanInput => ({ width, height, items: [...items], marks: [...marks], revision });

const open: { clients: DeltaT[] } = { clients: [] };

/** A site of its own on a fresh tenant (database = tenant in deltat), so no test sees another's calendars. */
function site({ now = Date.now }: { now?: () => number } = {}) {
  const dt = new DeltaT({
    host: process.env.DELTAT_INTEGRATION_HOST ?? "127.0.0.1",
    port: Number(PORT_ENV),
    database: `places${randomUUID().replaceAll("-", "")}`,
    password: process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat",
  });
  open.clients.push(dt);
  const file = (name: string) => join(scratchDir, `${name}-${randomUUID()}.json`);
  const registry = openBookableRegistry(file("registry"));
  const details = openBookingDetailsStore(file("details"));
  const openHolds = openOpenHolds(file("holds"), { now });
  const passStore = openBookingPassStore(file("passes"), { now });
  const requests = openMeetingRequestStore(file("requests"), { now });
  const cancelFile = file("cancelling");
  /** Everything the site does, over this deltat or one that is interrupted (atStep). */
  const over = (dt: DeltaT) => {
    const stillTaken = createStillTaken({ dt, details, registry, now });
    const cancelling = openCancelling(cancelFile, { dt, details, stillTaken });
    const booking = { dt, registry, openHolds, requests, details, payments: noPayments, cancelling, mail: noGuestMail, now };
    const notify = async () => {};
    const passes = createBookingPassService({ dt, registry, store: passStore, details, lookups: createRateLimiter({ limit: 1_000, windowMs: HOUR, now }), notify, mail: noGuestMail, now });
    const meetings = createMeetingService({ dt, registry, store: requests, details, openHolds, notify, mail: noGuestMail, now });
    const calendars = createMyCalendars({ dt, registry, payments: noPayments, cancelling, stillTaken, details, meetings, mail: noGuestMail, bookingBase: null, revokePasses: passes.revokeAllOn, now });
    const hold = (id: string, time: { start: number; end: number }, account = person()) => holdSlot(booking, id, time.start, time.end, account);
    const book = async (id: string, time: { start: number; end: number }, account = person()) => {
      const held = await hold(id, time, account);
      return held.ok ? commitHold(booking, id, held.value.holdId, "Anna", null, account) : held;
    };
    const holdAll = (ids: readonly string[], time: { start: number; end: number }, account = person()) => holdTogether(booking, ids, time.start, time.end, account);
    const bookTogether = async (ids: readonly string[], time: { start: number; end: number }, account = person()) => {
      const held = await holdAll(ids, time, account);
      return held.ok ? commitHold(booking, ids[0] ?? "", held.value.holdId, "Anna", null, account) : held;
    };
    const places = { dt, registry, now };
    /** Save this plan over the one that is there now, or with null take that one away. */
    const draw = (id: string, plan: FloorPlanInput | null, owner = OWNER) => setFloorPlan(places, { id, owner, plan, revision: registry.get(id)?.floor?.revision });
    return { booking: { ...booking, meetings }, passes, meetings, calendars, places, mine: { dt, registry, details, meetings, payments: noPayments, cancelling, stillTaken, notify, mail: noGuestMail, now }, hold, book, holdAll, bookTogether, draw };
  };
  const services = over(dt);
  const { booking, calendars, places, hold } = services;

  const create = async (input: Partial<CreateCalendarInput> = {}, owner = OWNER) =>
    must(await calendars.create(owner, { name: "Place", timezone: BERLIN, slotMinutes: 60, week: TEN_TO_TWO, ...input }));
  /** A place with this plan, and its tables by name. */
  const place = async (plan: FloorPlanInput, input: Partial<CreateCalendarInput> = {}, owner = OWNER) => {
    const { id } = await create({ ...input, floor: plan }, owner);
    return { id, table: (name: string) => tableOf(id, name) };
  };
  const planOf = (id: string): FloorPlan => the(registry.get(id)?.floor, "a plan");
  const tableOf = (id: string, name: string): string => the(planOf(id).items.find((i) => i.name === name), `a table called ${name}`).id;
  const readDay = (id: string, day = SOON) => readPlaceDay(places, id, day, null);
  /** The first hour a calendar without a plan is open, three days from now. */
  const firstHour = async (id: string) => {
    const from = Date.parse(SOON);
    const { start } = the((await dt.availability.get({ resourceId: id, start: from, end: from + DAY }))[0], "an opening");
    return { start, end: start + HOUR };
  };
  const firstTime = async (id: string, day?: string) => the((await readDay(id, day))[0], "a time on offer");
  /** What deltat has under a calendar. */
  const under = async (id: string) => (await dt.resources.get({ parentId: id })).map((r) => r.id).sort();
  const planned = (id: string) => (registry.get(id)?.floor?.items ?? []).map((i) => i.id).sort();

  /** Everything a day offers is held and let go, one by one, and everything it calls taken is tried. */
  const disagreements = async (id: string, day?: string): Promise<string[]> => {
    const items = planOf(id).items;
    const zone = the(registry.get(id), "a calendar").timezone;
    const tries = (await readDay(id, day)).flatMap((time) => items.map((item) => ({ time, item })));
    return tries.reduce<Promise<string[]>>(async (before, { time, item }) => {
      const found = await before;
      const held = await hold(item.id, time);
      if (held.ok) await releaseHold(booking, item.id, held.value.holdId);
      const shown = time.free.includes(item.id);
      const which = `${item.name} at ${localTime(time.start, zone)}`;
      return held.ok === shown ? found : [...found, held.ok ? `${which} is shown as taken, but can be held` : `${which} is offered, but refused: ${held.error}`];
    }, Promise.resolve([]));
  };
  return { dt, registry, over, ...services, create, place, planOf, tableOf, readDay, firstHour, firstTime, under, planned, disagreements };
}

/** deltat, except that `meanwhile` runs to its end right before call number `step`, if there is one. While `dead`, no call gets through. */
function atStep(dt: DeltaT, step: number, meanwhile: () => Promise<unknown>, dead = () => false): { dt: DeltaT; calls: () => number } {
  const count = { calls: 0 };
  const interrupted = <T extends object>(api: T): T =>
    new Proxy(api, {
      get(target, key) {
        const method: unknown = Reflect.get(target, key);
        if (typeof method !== "function") return method;
        return async (...args: unknown[]) => {
          count.calls += 1;
          if (count.calls === step) await meanwhile();
          if (dead()) throw new Error("the site is gone");
          return Reflect.apply(method, target, args);
        };
      },
    });
  const { resources, rules, bookings, holds, availability } = dt;
  const apis = new Map<string | symbol, object>(Object.entries({ resources, rules, bookings, holds, availability }).map(([name, api]) => [name, interrupted(api)]));
  return { dt: new Proxy(dt, { get: (target, key) => apis.get(key) ?? Reflect.get(target, key) }), calls: () => count.calls };
}

/** Six rounds at once, three times over: the two sides start up to 10 ms apart, then 50, then 250, so a slow deltat is met too. */
const waves = async <T,>(round: (i: number, apart: number) => Promise<T>): Promise<T[]> =>
  [2, 10, 50].reduce<Promise<T[]>>(async (before, apart) => [...(await before), ...(await Promise.all(Array.from({ length: 6 }, (_, i) => round(i, apart))))], Promise.resolve([]));

/** A new account each time, because one account can hold only two times. */
const person = () => `https://issuer.test#${randomUUID()}`;

afterEach(async () => {
  await Promise.all(open.clients.splice(0).map((dt) => dt.close()));
});
afterAll(() => {
  if (enabled) rmSync(scratchDir, { recursive: true, force: true });
});

describe.skipIf(!enabled)("many at once", () => {
  test("of forty people who want the same seat, one gets it", async () => {
    const { dt, place, firstTime, hold } = site();
    const { id, table } = await place(tables("A", "B"));
    const time = await firstTime(id);
    const held = await Promise.all(Array.from({ length: 40 }, () => hold(table("A"), time)));
    expect(held.filter((h) => h.ok)).toHaveLength(1);
    expect(await dt.holds.get(table("A"))).toHaveLength(1);
  });

  test("forty people who want forty seats all get theirs, and can book them", async () => {
    const { registry, place, planOf, readDay, book } = site();
    const { id } = await place(seats(40));
    const time = the((await readDay(id))[0], "a time");
    const booked = await Promise.all(planOf(id).items.map((seat) => book(seat.id, time)));
    expect(booked.flatMap((b) => refusal(b) ?? [])).toEqual([]);
    const [first, second] = await readDay(id);
    expect(first?.free).toEqual([]);
    expect(second?.free).toHaveLength(40);
    expect(registry.get(id)?.floor?.items).toHaveLength(40);
  });

  test("a seat held or booked while its owner removes it: nothing is left on a seat that is gone, and no booking is lost", async () => {
    const s = site();
    const play = async (i: number, apart: number) => {
      const owner = person();
      const { id, table } = await s.place(tables("A", "B"), {}, owner);
      const [a, time, account] = [table("A"), await s.firstTime(id), person()];
      // A third hold only, a third book, a third already hold and confirm now.
      const before = i % 3 === 2 ? must(await s.hold(a, time, account)) : null;
      const visitor = async () => {
        if (before) return commitHold(s.booking, a, before.holdId, "Anna", null, account);
        return i % 3 === 0 ? s.hold(a, time, account) : s.book(a, time, account);
      };
      const remove = () => s.draw(id, tables("B"), owner);
      const later = Bun.sleep(i * apart);
      const [visit, removal] = await Promise.all(i % 2 ? [visitor(), later.then(remove)] : [later.then(visitor), remove()]);
      return { id, a, bookingId: visit.ok && "bookingId" in visit.value ? visit.value.bookingId : null, removed: removal.ok };
    };
    const played = await waves(play);
    for (const { id, a, bookingId, removed } of played) {
      expect(await s.under(id)).toEqual(s.planned(id));
      expect(s.planned(id).includes(a)).toBe(!removed);
      const [holds, bookings] = await Promise.all([s.dt.holds.get(a), s.dt.bookings.get(a)]);
      if (removed) expect([...holds, ...bookings]).toEqual([]);
      if (bookingId) expect(bookings.map((b) => b.id)).toEqual([bookingId]);
    }
    // Both ends have to be seen, or the race was not one.
    expect(new Set(played.map((p) => p.removed))).toEqual(new Set([true, false]));
  }, 20_000);

  test("groups that want overlapping seats, picked in any order: never two on a seat, never half a group", async () => {
    const s = site();
    const { id, table } = await s.place(seats(40));
    const time = await s.firstTime(id);
    // Group i wants S(i) to S(i+4), so each one overlaps its neighbours, and every other one picks backwards.
    const wants = Array.from({ length: 36 }, (_, i) => {
      const names = Array.from({ length: 5 }, (_, k) => table(`S${i + k + 1}`));
      return i % 2 ? names.reverse() : names;
    });
    const groups = await Promise.all(wants.map(async (ids) => ({ ids, booked: await s.bookTogether(ids, time) })));
    const winners = groups.filter((g) => g.booked.ok).flatMap((g) => g.ids);
    expect(winners.length).toBeGreaterThan(0);
    expect(new Set(winners).size).toBe(winners.length);
    const { bookings } = must(await getOwnedCalendar(s.booking, { id, owner: OWNER }));
    expect(bookings.map((b) => b.resourceId).sort()).toEqual(winners.toSorted());
    expect(new Set(bookings.map((b) => b.alongWith.length))).toEqual(new Set([4]));
    // Whoever lost gave everything back: the rest is free, and nothing is held.
    expect((await s.readDay(id))[0]?.free).toHaveLength(40 - winners.length);
  });

  test("two people who want the same two tables, one of them in reverse: exactly one gets both", async () => {
    const s = site();
    const play = async (i: number, apart: number) => {
      const { id, table } = await s.place(tables("A", "B"), {}, person());
      const [a, b, time] = [table("A"), table("B"), await s.firstTime(id)];
      const [one, two] = await Promise.all([s.holdAll([a, b], time), Bun.sleep(i * apart).then(() => s.holdAll([b, a], time))]);
      const left = await Promise.all([a, b].map(async (t) => (await s.dt.holds.get(t)).length));
      return { won: [one, two].filter((h) => h.ok).length, left };
    };
    expect(await waves(play)).toEqual(Array.from({ length: 18 }, () => ({ won: 1, left: [1, 1] })));
  }, 20_000);

  test("two tables booked while the owner removes one of them: both or neither", async () => {
    const s = site();
    const play = async (i: number, apart: number) => {
      const owner = person();
      const { id, table } = await s.place(tables("A", "B", "C"), {}, owner);
      const [a, b, time] = [table("A"), table("B"), await s.firstTime(id)];
      const remove = () => s.draw(id, tables("A", "C"), owner);
      const later = Bun.sleep(i * apart);
      const [visit, removal] = await Promise.all(
        i % 2 ? [s.bookTogether([a, b], time), later.then(remove)] : [later.then(() => s.bookTogether([a, b], time)), remove()]
      );
      const left = (await Promise.all([a, b].map((t) => s.dt.bookings.get(t)))).map((x) => x.length);
      return { visit: visit.ok, removed: removal.ok, left };
    };
    const played = await waves(play);
    for (const p of played) {
      expect(p.left).toEqual(p.visit ? [1, 1] : [0, 0]);
      expect(p.visit && p.removed).toBe(false);
    }
    expect(new Set(played.map((p) => p.removed))).toEqual(new Set([true, false]));
  }, 20_000);

  test("the connection breaks at any step of booking or cancelling a group: never half of it, and what is left can be finished", async () => {
    const s = site();
    const { id, table } = await s.place(tables("A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L"));
    const ids = ["A", "B", "C"].map(table);
    const time = await s.firstTime(id);
    const count = async () => (await Promise.all(ids.map((t) => s.dt.bookings.get(t)))).flat().length;
    const steps = async (run: (dt: ReturnType<typeof atStep>["dt"]) => Promise<unknown>, after: (step: number) => Promise<void>) => {
      for (let step = 1; step < 30; step += 1) {
        const gone = { yet: false };
        const broken = atStep(s.dt, step, async () => { gone.yet = true; }, () => gone.yet);
        await run(broken.dt).catch(() => undefined);
        await after(step);
        if (!gone.yet) return step - 1;
      }
      throw new Error("never got through");
    };
    // Somebody new each time: what the broken site could not give back still counts for the last one.
    const bookSteps = await steps(
      (dt) => s.over(dt).bookTogether(ids, time),
      async () => {
        expect([0, 3]).toContain(await count());
        // Such a hold runs out by itself. Here the seats are cleared at once.
        for (const t of ids) {
          for (const b of await s.dt.bookings.get(t)) await s.dt.bookings.cancel(b.id);
          for (const h of await s.dt.holds.get(t)) await s.dt.holds.release(h.id);
        }
      }
    );
    expect(bookSteps).toBeGreaterThanOrEqual(2);

    const cancelSteps = await steps(
      async (dt) => {
        if ((await count()) === 0) must(await s.bookTogether(ids, time, ANNA));
        const [mine] = must(await listMyBookings(s.mine, ANNA));
        await cancelMyBooking(s.over(dt).mine, ANNA, the(mine, "a booking").id);
      },
      async () => {
        // The next start goes on where it stopped: all of them are gone, or none was touched.
        await s.over(s.dt).booking.cancelling.finish();
        expect([0, 3]).toContain(await count());
        for (const b of must(await listMyBookings(s.mine, ANNA))) must(await cancelMyBooking(s.mine, ANNA, b.id));
        expect(await count()).toBe(0);
      }
    );
    expect(cancelSteps).toBeGreaterThanOrEqual(3);
  }, 20_000);

  test("of two saves drawn from the same revision, one wins and the other is told", async () => {
    const { places, place, planOf, under, planned } = site();
    const { id } = await place(tables("A"));
    for (const round of Array.from({ length: 10 }, (_, i) => i)) {
      const { revision } = planOf(id);
      const saves = await Promise.all(
        ["X", "Y"].map((name) => setFloorPlan(places, { id, owner: OWNER, plan: { ...tables("A", `${name}${round}`), revision } }))
      );
      expect(saves.map((r) => refusal(r)?.includes("changed this plan in the meantime") ?? false).sort()).toEqual([false, true]);
      const won = saves[0]?.ok ? "X" : "Y";
      expect(planOf(id).items.map((i) => i.name)).toEqual(["A", `${won}${round}`]);
      expect(await under(id)).toEqual(planned(id));
    }
  });

  test("a booking from before the first plan stays, and nothing on the plan is offered at its time", async () => {
    const { dt, mine, booking, create, hold, draw, tableOf, readDay, under, firstHour, disagreements } = site();
    const { id } = await create();
    const time = await firstHour(id);

    const held = must(await hold(id, time, ANNA));
    expect(refusal(await draw(id, tables("A", "B")))).toContain("Someone is booking Place right now");
    expect(await under(id)).toEqual([]);
    const { bookingId } = must(await commitHold(booking, id, held.holdId, "Anna", null, ANNA));

    must(await draw(id, tables("A", "B")));
    expect(must(await getOwnedCalendar(mine, { id, owner: OWNER })).bookings.map((b) => [b.id, b.resourceId, b.who?.name])).toEqual([[bookingId, id, "Anna"]]);
    expect((await readDay(id)).map((t) => t.start)).toEqual([1, 2, 3].map((hours) => time.start + hours * HOUR));
    expect(await disagreements(id)).toEqual([]);
    expect((await hold(tableOf(id, "A"), time)).ok).toBe(false);
    expect(refusal(await hold(id, time))).toBe(PICK_FROM_PLAN);

    must(await cancelOwnedBooking(mine, { id, owner: OWNER, bookingId }));
    expect(await dt.bookings.get(id)).toEqual([]);
    must(await hold(tableOf(id, "A"), time));
  });

  test("a class of twelve gets a plan and gives it back: twelve again, and its bookings with it", async () => {
    const s = site();
    const { id } = await s.create({ capacity: 12 });
    const time = await s.firstHour(id);
    for (const _ of [1, 2, 3]) must(await s.book(id, time));

    must(await s.draw(id, tables("A", "B")));
    expect(s.planOf(id).placesBefore).toBe(12);
    expect(await s.readDay(id)).toHaveLength(3);
    // Kept when the plan is saved again.
    must(await s.draw(id, tables("A", "B", "C")));
    expect(s.planOf(id).placesBefore).toBe(12);

    must(await s.draw(id, null));
    expect(await s.dt.resources.find(id)).toMatchObject({ capacity: 12 });
    expect(await s.dt.bookings.get(id)).toHaveLength(3);
    const more = await Promise.all(Array.from({ length: 10 }, () => s.book(id, time)));
    expect(more.filter((b) => b.ok)).toHaveLength(9);
  });

  test("a plan that is refused halfway leaves the calendar with all its places", async () => {
    const s = site();
    const { id } = await s.create({ capacity: 12 });
    // Room for one of the two, and the other one is saved right before this calendar is changed.
    for (const _ of [1, 2, 3]) await s.place(seats(300));
    const other = await s.create();
    const interrupted = atStep(s.dt, 4, async () => must(await s.draw(other.id, seats(60))));
    expect(refusal(await s.over(interrupted.dt).draw(id, seats(60)))).toContain(`One account can have ${MAX_ITEMS_PER_OWNER}`);
    expect(await s.dt.resources.find(id)).toMatchObject({ capacity: 12 });
    expect(await s.under(id)).toEqual([]);
  });

  test("a first plan drawn while people book the calendar itself: whoever got a time has it alone", async () => {
    const s = site();
    const ends = await waves(async (i, apart) => {
      const owner = person();
      const { id } = await s.create({}, owner);
      const time = await s.firstHour(id);
      const later = Bun.sleep(i * apart);
      const draw = () => s.draw(id, tables("A"), owner);
      const [booked] = await Promise.all(i % 2 ? [s.book(id, time), later.then(draw)] : [later.then(() => s.book(id, time)), draw()]);
      const drawn = s.registry.get(id)?.floor != null;
      const table = drawn ? (await s.book(s.tableOf(id, "A"), time)).ok : null;
      return { drawn, table, booked: booked.ok, kept: (await s.dt.bookings.get(id)).length };
    });
    for (const { drawn, table, booked, kept } of ends) {
      expect(kept).toBe(booked ? 1 : 0);
      if (drawn) expect(table).toBe(!booked);
    }
    expect(ends.some((e) => e.drawn)).toBe(true);
  }, 20_000);

  test("a booking pass used while the first plan is drawn does not take the whole place off sale", async () => {
    const { passes, draw, create, readDay, firstHour } = site();
    const { id } = await create();
    const { token } = must(passes.create({ owner: OWNER, calendarId: id, from: Date.now(), to: Date.now() + 5 * DAY }));
    const { start } = await firstHour(id);
    // The name comes from the sign-in service, so there is time for the owner to save in between.
    const name = async () => {
      must(await draw(id, tables("A")));
      return "Anna";
    };
    const held = await passes.hold({ token, caller: ANNA, start, name });
    expect({ held: held.ok, times: (await readDay(id)).length }).toEqual({ held: false, times: 4 });
  });

  test("a meeting approved while the first plan is drawn does not close every table", async () => {
    const s = site();
    const { id } = await s.create({ takesMeetingRequests: true });
    const time = await s.firstHour(id);
    const { id: requestId } = must(await s.meetings.request({ calendarId: id, requester: ANNA, contact: { name: "Anna", email: null, emailVerified: false }, ...time }));
    const draw = async () => {
      must(await s.calendars.update(OWNER, id, { takesMeetingRequests: false }));
      must(await s.draw(id, tables("A")));
    };
    await s.over(atStep(s.dt, 1, draw).dt).meetings.approve({ requestId, owner: OWNER });
    expect(await s.dt.bookings.get(id)).toEqual([]);
    expect(await s.readDay(id)).toHaveLength(4);
  });

  test("a plan and meeting requests switched on at the same moment: one of them is refused", async () => {
    const { calendars, draw, registry, create } = site();
    const { id } = await create();
    await Promise.all([draw(id, seats(100)), calendars.update(OWNER, id, { takesMeetingRequests: true })]);
    const record = the(registry.get(id), "the calendar");
    expect(record.floor !== null && record.bookingMode === "request").toBe(false);
  });

  test("a calendar deleted while its seats are being held and its plan is being saved: all of it goes, or none of it", async () => {
    const s = site();
    const ends = await waves(async (i, apart) => {
      const owner = person();
      const { id, table } = await s.place(tables("A", "B", "C"), {}, owner);
      const [a, b, time] = [table("A"), table("B"), await s.firstTime(id)];
      const later = Bun.sleep(i * apart);
      const [deleted] = await Promise.all([
        i % 2 ? later.then(() => s.calendars.delete(owner, id)) : s.calendars.delete(owner, id),
        s.hold(a, time),
        i % 2 ? s.hold(b, time) : later.then(() => s.hold(b, time)),
        later.then(() => s.draw(id, tables("A", "B", "D", "E", "F"), owner)),
      ]);
      return { id, owner, deleted: deleted.ok };
    });
    const [there, deleted] = [await s.dt.resources.get(), ends.filter((e) => e.deleted)];
    expect(there.filter((r) => deleted.some(({ id }) => r.id === id || r.parentId === id))).toEqual([]);
    for (const { id } of ends) expect(await s.under(id)).toEqual(s.planned(id));
    expect(there.filter((r) => r.parentId === null).map((r) => r.id).sort()).toEqual(s.registry.list().map((r) => r.id).sort());
    // On a busy computer the delete can lose every round to a hold. Once the holds are given back it must work, whatever the race left.
    for (const { id, owner } of ends.filter((e) => !e.deleted)) {
      for (const table of await s.under(id)) for (const h of await s.dt.holds.get(table)) await s.dt.holds.release(h.id);
      must(await s.calendars.delete(owner, id));
    }
    expect((await s.dt.resources.get()).filter((r) => ends.some(({ id }) => r.id === id || r.parentId === id))).toEqual([]);
  }, 20_000);
});

// The races above hit some moments by chance. Here one side is stopped before each of its calls to
// deltat in turn, and the other side does all of its part right there.
describe.skipIf(!enabled)("one after the other, at every step", () => {
  type Services = ReturnType<ReturnType<typeof site>["over"]>;
  interface Room {
    readonly id: string;
    readonly owner: string;
    readonly time: { start: number; end: number };
    readonly held: { readonly on: string; readonly holdId: string; readonly account: string } | null;
  }
  type Booked = readonly { on: string; bookingId: string }[];

  /** `calls` is how many calls to deltat it takes when nobody is in the way. */
  const OWNER_ACTS = {
    "removes A": { before: tables("A", "B"), calls: 6, act: (s: Services, r: Room) => s.draw(r.id, tables("B"), r.owner) },
    "replaces A": { before: tables("A", "B"), calls: 6, act: (s: Services, r: Room) => s.draw(r.id, tables("B", "New"), r.owner) },
    "removes the plan": { before: tables("A", "B"), calls: 7, act: (s: Services, r: Room) => s.draw(r.id, null, r.owner) },
    "draws the first plan": { before: null, calls: 4, act: (s: Services, r: Room) => s.draw(r.id, tables("A", "B"), r.owner) },
    "deletes the calendar": { before: tables("A", "B"), calls: 7, act: (s: Services, r: Room) => s.calendars.delete(r.owner, r.id) },
    "deletes a calendar without a plan": { before: null, calls: 5, act: (s: Services, r: Room) => s.calendars.delete(r.owner, r.id) },
  } as const;

  const VISITOR_ACTS = ["holds A", "books A", "confirms A", "holds A, others book the rest"] as const;

  const play = async (s: ReturnType<typeof site>, ownerAct: keyof typeof OWNER_ACTS, visitorAct: (typeof VISITOR_ACTS)[number], ownerIsStopped: boolean, step: number) => {
    const { before, act } = OWNER_ACTS[ownerAct];
    const owner = person();
    const { id } = await s.create(before ? { floor: before } : {}, owner);
    const time = await s.firstHour(id);
    const first = before ? s.tableOf(id, "A") : id;
    const account = person();
    const held = visitorAct === "confirms A" ? { on: first, holdId: must(await s.hold(first, time, account)).holdId, account } : null;
    const asked = Promise.withResolvers<void>();
    const onItsWay = visitorAct === "holds A, others book the rest" ? s.over(atStep(s.dt, before ? 2 : 1, () => asked.promise).dt).hold(first, time) : null;
    const room: Room = { id, owner, time, held };

    const visit = async (with_: Services): Promise<Booked> => {
      const booked = async (on: string): Promise<Booked> => {
        const done = await with_.book(on, time);
        return done.ok ? [{ on, bookingId: done.value.bookingId }] : [];
      };
      if (held) {
        const done = await commitHold(with_.booking, held.on, held.holdId, "Anna", null, held.account);
        return done.ok ? [{ on: held.on, bookingId: done.value.bookingId }] : [];
      }
      if (visitorAct === "books A") return booked(first);
      if (visitorAct === "holds A") {
        await with_.hold(first, time);
        return [];
      }
      // Asked for before the owner began, and placed only now.
      asked.resolve();
      await onItsWay;
      return (await Promise.all([id, ...s.planned(id)].filter((other) => other !== first).map(booked))).flat();
    };

    const other: { booked: Booked } = { booked: [] };
    const stopped = atStep(s.dt, step, async () => {
      if (ownerIsStopped) other.booked = await visit(s);
      else await act(s, room);
    });
    const mine = ownerIsStopped ? (await act(s.over(stopped.dt), room), []) : await visit(s.over(stopped.dt));

    asked.resolve();
    await onItsWay;

    const booked = [...other.booked, ...mine];
    const [under, onCalendar, held_] = await Promise.all([s.under(id), s.dt.bookings.get(id), s.dt.holds.get(id)]);
    const lost = (await Promise.all(booked.map(async ({ on, bookingId }) => ((await s.dt.bookings.get(on)).some((b) => b.id === bookingId) ? [] : [bookingId])))).flat();
    const wrong = [
      ...(under.join() === s.planned(id).join() ? [] : [`deltat has ${under.length} tables, the plan ${s.planned(id).length}`]),
      ...(lost.length ? ["a confirmed booking is gone"] : []),
      ...(s.registry.get(id)?.floor && onCalendar.length && (await s.readDay(id)).some((t) => t.start === time.start) ? ["the calendar itself is booked, and its tables are offered at the same time"] : []),
      ...(s.registry.get(id)?.floor && held_.length ? ["the calendar itself is held, under its plan"] : []),
      ...(!s.registry.get(id) && (await s.dt.resources.find(id)) ? ["the calendar is gone here but not in deltat"] : []),
    ];
    return { ownerIsStopped, calls: stopped.calls(), wrong: wrong.map((w) => `${ownerAct} / ${visitorAct} / ${ownerIsStopped ? "owner" : "visitor"} stopped before call ${step}: ${w}`) };
  };

  const cases = Object.keys(OWNER_ACTS).filter((name): name is keyof typeof OWNER_ACTS => Object.hasOwn(OWNER_ACTS, name));
  test.each(cases)("the owner %s while somebody holds or books", async (ownerAct) => {
    const s = site();
    const sides = [{ ownerIsStopped: true, steps: OWNER_ACTS[ownerAct].calls }, { ownerIsStopped: false, steps: 3 }];
    const plays = VISITOR_ACTS.flatMap((visitorAct) => sides.flatMap(({ ownerIsStopped, steps }) => Array.from({ length: steps }, (_, i) => play(s, ownerAct, visitorAct, ownerIsStopped, i + 1))));
    const ends = await Promise.all(plays);
    expect(ends.flatMap((e) => e.wrong)).toEqual([]);
    // A call nobody was stopped before would be a moment this test does not know.
    expect(sides.map(({ ownerIsStopped }) => Math.max(...ends.filter((e) => e.ownerIsStopped === ownerIsStopped).map((e) => e.calls)))).toEqual([OWNER_ACTS[ownerAct].calls, 3]);
  }, 60_000);

  const SAVES = { "removes A": tables("B", "C"), "replaces A": tables("B", "New"), "removes the plan": null } as const;
  const saves = Object.keys(SAVES).filter((name): name is keyof typeof SAVES => Object.hasOwn(SAVES, name));
  test.each(saves)("the site dies while the owner %s: the plan is the old one or the new one, a booking made after that stays, and the next save clears up", async (save) => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    const s = site();
    const died = await Promise.all(
      Array.from({ length: 8 }, async (_, i) => {
        const owner = person();
        const { id, table } = await s.place(tables("A", "B"), {}, owner);
        const [a, old, time] = [table("A"), s.planned(id), await s.firstTime(id)];
        // From this call on nothing reaches deltat any more, as when the process is killed.
        const gone = { yet: false };
        const dying = atStep(s.dt, i + 1, async () => { gone.yet = true; }, () => gone.yet);
        await s.over(dying.dt).draw(id, SAVES[save], owner);

        // The site is back, and somebody books what they can see.
        const onOldPlan = s.planned(id).join() === old.join();
        const visitor = await s.book(a, time);
        const next = await s.draw(id, tables("B", "D"), owner);
        const bookings = (await s.dt.bookings.get(a)).map((b) => b.id);
        return {
          died: gone.yet,
          onOldPlan,
          // On the old plan A can be booked, and then it cannot be dropped. On the new one it is gone.
          asExpected: visitor.ok === onOldPlan && next.ok === !onOldPlan && bookings.length === (visitor.ok ? 1 : 0),
          clean: next.ok ? (await s.under(id)).join() === s.planned(id).join() : must(await s.draw(id, tables("A", "B", "E"), owner)) && (await s.under(id)).join() === s.planned(id).join(),
        };
      })
    ).finally(() => logged.mockRestore());
    expect(died.filter((d) => !d.asExpected || !d.clean)).toEqual([]);
    expect(new Set(died.filter((d) => d.died).map((d) => d.onOldPlan))).toEqual(new Set([true, false]));
  }, 20_000);
});

describe.skipIf(!enabled)("another person's place", () => {
  const BEN = "https://issuer.test#ben";

  test("nobody but its owner can read, change or delete it", async () => {
    const s = site();
    const { id, table } = await s.place(tables("A", "B"));
    const a = table("A");
    const { bookingId } = must(await s.book(a, await s.firstTime(id)));
    const before = s.registry.get(id);
    const tries = await Promise.all(
      [id, a].flatMap((target) => [
        s.calendars.readFloor(BEN, target, SOON),
        s.calendars.setFloor(BEN, target, tables("A")),
        s.calendars.setFloor(BEN, target, null),
        s.calendars.update(BEN, target, { name: "Ben's", bufferMinutes: 30, slotMinutes: 30 }),
        s.calendars.setListing(BEN, target, { kind: "food/restaurant-table", place: "Ben's", lat: 1, lon: 1 }),
        s.calendars.setDisplay(BEN, target, "appointments"),
        s.calendars.delete(BEN, target),
        getOwnedCalendar(s.booking, { id: target, owner: BEN }),
        cancelOwnedBooking(s.booking, { id: target, owner: BEN, bookingId }),
        s.passes.list({ owner: BEN, calendarId: target }),
      ])
    );
    expect(new Set(tries.map(refusal))).toEqual(new Set(["You do not own this calendar."]));
    expect(must(await s.calendars.list(BEN))).toEqual([]);
    expect(s.registry.get(id)).toEqual(before);
    expect((await s.dt.bookings.get(a)).map((b) => b.id)).toEqual([bookingId]);
  });

  test("a table of another place cannot be drawn into one's own plan", async () => {
    const s = site();
    const theirs = await s.place(tables("A"));
    const own = await s.place(tables("A"), {}, BEN);
    const steal = { ...tables("A"), items: [{ id: theirs.table("A"), name: "A", x: 0, y: 0, width: 1, height: 1 }] };
    expect(refusal(await s.draw(own.id, steal, BEN))).toContain("not on this plan");
    // Not a calendar's own id either.
    const itself = { ...steal, items: steal.items.map((i) => ({ ...i, id: own.id })) };
    expect(refusal(await s.draw(own.id, itself, BEN))).toContain("not on this plan");
    expect(await s.under(theirs.id)).toEqual([theirs.table("A")]);
    expect(await s.under(own.id)).toEqual([own.table("A")]);
  });

  test("a table is no calendar: its owner cannot delete, rename, list, draw on, open or share it by its id", async () => {
    const s = site();
    const { id, table } = await s.place(tables("A", "B"));
    const a = table("A");
    const window = { from: Date.now(), to: Date.now() + DAY };
    const tries = await Promise.all([
      s.calendars.delete(OWNER, a),
      s.calendars.update(OWNER, a, { name: "Table" }),
      s.calendars.setListing(OWNER, a, { kind: "food/restaurant-table", place: "Here", lat: 1, lon: 1 }),
      s.calendars.setFloor(OWNER, a, tables("X")),
      s.calendars.setFloor(OWNER, a, null),
      s.calendars.readFloor(OWNER, a, null),
      s.passes.create({ owner: OWNER, calendarId: a, ...window }),
      saveAvailability(s.places, { id: a, owner: OWNER, week: TEN_TO_TWO, slotMinutes: 60, priceCents: null }),
      renameOwnedCalendar(s.places, { id: a, owner: OWNER, name: "Table" }),
    ]);
    expect(new Set(tries.map(refusal))).toEqual(new Set(["You do not own this calendar."]));
    expect(refusal(s.passes.create({ owner: OWNER, calendarId: id, ...window }))).toContain("a booking pass cannot do that yet");
    expect((await s.meetings.request({ calendarId: a, requester: ANNA, contact: { name: "Anna", email: null, emailVerified: false }, start: Date.now() + DAY, end: Date.now() + DAY + HOUR })).ok).toBe(false);
    expect(await s.under(id)).toEqual(s.planned(id));
    expect(s.registry.list().map((r) => r.id)).toEqual([id]);
  });

  test("a calendar's id where a table's is expected holds nothing and shows nothing", async () => {
    const s = site();
    const { id, table } = await s.place(tables("A"));
    const time = await s.firstTime(id);
    expect(refusal(await s.hold(id, time))).toBe(PICK_FROM_PLAN);
    const held = must(await s.hold(table("A"), time, ANNA));
    expect(refusal(await commitHold(s.booking, id, held.holdId, "Anna", null, ANNA))).toBe(PICK_FROM_PLAN);
    expect(await s.readDay(table("A"))).toEqual([]);
    expect(await s.dt.bookings.get(id)).toEqual([]);
    must(await commitHold(s.booking, table("A"), held.holdId, "Anna", null, ANNA));
  });

  test("a hold on one table does not book another", async () => {
    const s = site();
    const { id, table } = await s.place(tables("A", "B"));
    const held = must(await s.hold(table("A"), await s.firstTime(id), ANNA));
    expect((await commitHold(s.booking, table("B"), held.holdId, "Anna", null, ANNA)).ok).toBe(false);
    expect((await commitHold(s.booking, table("A"), held.holdId, "Ben", null, BEN)).ok).toBe(false);
    must(await commitHold(s.booking, table("A"), held.holdId, "Anna", null, ANNA));
  });
});

describe.skipIf(!enabled)("times", () => {
  test("a time that is not on offer is refused, whoever asks and however it is shifted", async () => {
    const s = site();
    const { id, table } = await s.place(tables("A"), { bufferMinutes: 30 });
    const times = await s.readDay(id);
    expect(times.map((t) => localTime(t.start, BERLIN))).toEqual(["10:00", "11:30", "13:00"]);
    const { start, end } = the(times[0], "a time");
    const last = the(times.at(-1), "a last time");
    const shifted = (by: number) => ({ start: start + by, end: end + by });
    const wrong = {
      "15 minutes late": shifted(15 * MIN),
      "a moment late": shifted(1),
      "a fraction of a moment late": shifted(0.5),
      "two slots long": { start, end: end + HOUR },
      "slot and turnover long": { start, end: end + 30 * MIN },
      "half a slot": { start, end: end - 30 * MIN },
      "in the turnover": { start: end, end: end + HOUR },
      "across closing": { start: last.start + 30 * MIN, end: last.end + 30 * MIN },
      "before opening": shifted(-HOUR),
      "at night": shifted(-6 * HOUR),
      "last week": shifted(-14 * DAY),
      "in a year": shifted(364 * DAY),
      backwards: { start: end, end: start },
      "no length": { start, end: start },
      "not a time": { start: Number.NaN, end },
      endless: { start, end: Number.POSITIVE_INFINITY },
    };
    const outcomes = await Promise.all(Object.entries(wrong).map(async ([what, time]) => ({ what, held: (await s.hold(table("A"), time)).ok })));
    expect(outcomes.filter((o) => o.held)).toEqual([]);
    expect(await s.dt.holds.get(table("A"))).toEqual([]);
    must(await s.hold(table("A"), { start, end }));
  });

  test("two seatings with turnover between them both work, in either order", async () => {
    const s = site();
    const { id, table } = await s.place(tables("A", "B"), { bufferMinutes: 30 });
    const [first, second] = await s.readDay(id);
    must(await s.book(table("A"), the(first, "a first seating")));
    must(await s.book(table("A"), the(second, "a second seating")));
    must(await s.book(table("B"), the(second, "a second seating")));
    must(await s.book(table("B"), the(first, "a first seating")));
    expect((await s.readDay(id)).map((t) => t.free.length)).toEqual([0, 0, 2]);
    expect(await s.disagreements(id)).toEqual([]);
  });

  test("a time that has begun today is neither shown nor held", async () => {
    const s = site();
    const { id, table } = await s.place(tables("A"), { slotMinutes: 15, week: everyDay(["00:00", "24:00"]) });
    const now = Date.now();
    const today = await s.readDay(id, localDate(now, BERLIN));
    expect(today.filter((t) => t.start < now)).toEqual([]);
    const begun = Math.floor(now / (15 * MIN)) * 15 * MIN;
    expect((await s.hold(table("A"), { start: begun, end: begun + 15 * MIN })).ok).toBe(false);
  });

  test("hours past midnight, entered as two blocks, are one evening", async () => {
    const s = site();
    const { id, table } = await s.place(tables("A", "B"), { slotMinutes: 90, bufferMinutes: 15, week: everyDay(["18:00", "24:00"], ["00:00", "02:00"]) });
    const clock = (times: readonly { start: number }[]) => times.map((t) => localTime(t.start, BERLIN));
    expect(clock(await s.readDay(id, SOON))).toEqual(["18:00", "19:45", "21:30", "23:15"]);
    expect(clock(await s.readDay(id, LATER))).toEqual(["18:00", "19:45", "21:30", "23:15"]);
    const across = the((await s.readDay(id, SOON)).at(-1), "the time over midnight");
    must(await s.book(table("A"), across));
    expect(await s.disagreements(id, SOON)).toEqual([]);
    expect(await s.disagreements(id, LATER)).toEqual([]);
  });

  test("times after midnight stay on offer when the day begins and the hours are rolled forward", async () => {
    const [yesterday, night] = [plusDays(TODAY, 10), plusDays(TODAY, 11)];
    const clock = { now: at(yesterday, "22:00", BERLIN) };
    const s = site({ now: () => clock.now });
    const { id, table } = await s.place(tables("A"), { slotMinutes: 60, bufferMinutes: 15, week: everyDay(["18:00", "24:00"], ["00:00", "04:00"]) });
    const shown = (await s.readDay(id, night)).filter((t) => t.start < at(night, "04:00", BERLIN));
    expect(shown.length).toBeGreaterThan(1);
    // What demo/server.ts does at start-up and every day.
    clock.now = at(night, "00:05", BERLIN);
    expect((await rollOpenHours(s.places)).failed).toEqual([]);
    const held = await Promise.all(shown.filter((t) => t.start > clock.now).map((t) => s.hold(table("A"), t)));
    expect(held.flatMap((h) => refusal(h) ?? [])).toEqual([]);
  });

  test("at a place that never closes, what a day offers can be held", async () => {
    const s = site();
    const { id } = await s.place(tables("A"), { slotMinutes: 90, bufferMinutes: 15, week: everyDay(["00:00", "24:00"]) });
    expect(await s.readDay(id)).toHaveLength(13);
    expect(await s.disagreements(id)).toEqual([]);
  });

  test("a place that opens again before the turnover is over: what is offered beside a booking can be held", async () => {
    const s = site();
    const { id, table } = await s.place(tables("A", "B", "C"), { bufferMinutes: 30, week: everyDay(["10:00", "11:00"], ["11:15", "13:45"]) });
    const [morning, noon] = await s.readDay(id);
    must(await s.book(table("A"), the(noon, "11:15")));
    must(await s.book(table("B"), the(morning, "10:00")));
    expect((await s.readDay(id)).map((t) => [localTime(t.start, BERLIN), t.free.length])).toEqual([["10:00", 1], ["11:15", 1], ["12:45", 3]]);
    expect(await s.disagreements(id)).toEqual([]);
  });

  test("at a place that never closes, what search offers can be held", async () => {
    const s = site();
    const { id } = await s.place(tables("A"), { slotMinutes: 90, bufferMinutes: 15, week: everyDay(["00:00", "24:00"]) });
    must(await s.calendars.setListing(OWNER, id, HERE_LISTED));
    const { hits } = must(await searchCalendars(s.places, { ...HERE, day: SOON, days: 1 }));
    const slots = the(hits[0], "a hit").slots;
    const held = await Promise.all(slots.map((t) => s.hold(the(t.spots?.first[0], "a table").id, t)));
    expect(held.flatMap((h) => refusal(h) ?? [])).toEqual([]);
  });

  // Free for the whole hour of each start, in UTC, worked out by hand. Open 22:00 to 05:00 every night.
  const CLOCK_CHANGES = [
    { what: "Berlin loses an hour", timezone: BERLIN, day: "2027-03-28", hours: ["27T23", "28T00", "28T01", "28T02", "28T20", "28T21"] },
    { what: "Berlin gains an hour", timezone: BERLIN, day: "2027-10-31", hours: ["30T22", "30T23", "31T00", "31T01", "31T02", "31T03", "31T21", "31T22"] },
    { what: "New York loses an hour", timezone: NEW_YORK, day: "2027-03-14", hours: ["14T05", "14T06", "14T07", "14T08", "15T02", "15T03"] },
    { what: "New York gains an hour", timezone: NEW_YORK, day: "2027-11-07", hours: ["07T04", "07T05", "07T06", "07T07", "07T08", "07T09", "08T03", "08T04"] },
  ] as const;
  test.each(CLOCK_CHANGES)("$what: every hour of the night is offered once and can be held", async ({ timezone, day, hours }) => {
    const now = Date.parse(`${day}T12:00:00Z`) - 3 * DAY;
    const s = site({ now: () => now });
    const { id } = await s.place(tables("A"), { timezone, week: everyDay(["22:00", "24:00"], ["00:00", "05:00"]) });
    const times = await s.readDay(id, day);
    expect(times.map((t) => new Date(t.start).toISOString().slice(8, 13))).toEqual([...hours]);
    expect(times.map((t) => localDate(t.start, timezone))).toEqual(hours.map(() => day));
    const around = [-1, 0, 1].map((by) => plusDays(day, by));
    const starts = (await Promise.all(around.map((d) => s.readDay(id, d)))).flat().map((t) => t.start);
    expect(new Set(starts).size).toBe(starts.length);
    expect(await s.disagreements(id, day)).toEqual([]);
  });

  test.each(["", "tomorrow", "2027-13-01", "2027", "Jan 5 2027", "9999-12-31", "0000-00-00"])("a day written as %p is no day", async (day) => {
    const s = site();
    const { id } = await s.place(tables("A"));
    expect(await s.readDay(id, day)).toEqual([]);
  });
});

describe.skipIf(!enabled)("closed for once", () => {
  const evening = { week: everyDay(["18:00", "24:00"], ["00:00", "02:00"]), slotMinutes: 90, bufferMinutes: 15 };
  const day = { fromDay: SOON, toDay: SOON, hours: null };
  const shut = async (s: ReturnType<typeof site>, id: string, tables: string[] | null, more = {}) =>
    must(await s.calendars.close(OWNER, id, { ...day, tables, ...more }));

  test("one table: the others stay on offer, and what is shown is what can be held", async () => {
    const s = site();
    const { id, table } = await s.place(tables("A", "B"), evening);
    await shut(s, id, ["a"], { hours: { from: "19:45", to: "21:15" } });
    const free = (await s.readDay(id)).map((t) => [localTime(t.start, BERLIN), t.free.includes(table("A")), t.free.includes(table("B"))]);
    expect(free).toEqual([["18:00", true, true], ["19:45", false, true], ["21:30", true, true], ["23:15", true, true]]);
    expect(await s.disagreements(id)).toEqual([]);
  });

  test("a whole evening goes to its end after midnight, and the ones around it stay", async () => {
    const s = site();
    const { id } = await s.place(tables("A"), evening);
    await shut(s, id, null);
    expect(await s.readDay(id)).toEqual([]);
    for (const other of [plusDays(SOON, -1), LATER]) {
      expect((await s.readDay(id, other)).map((t) => localTime(t.start, BERLIN))).toEqual(["18:00", "19:45", "21:30", "23:15"]);
      expect(await s.disagreements(id, other)).toEqual([]);
    }
  });

  test("it holds through new hours, a redrawn plan and the daily roll, and opens again", async () => {
    const s = site();
    const { id, table } = await s.place(tables("A", "B"));
    await shut(s, id, ["B"]);
    const { closed: [all] } = await shut(s, id, null, { fromDay: LATER, toDay: LATER });
    must(await s.calendars.update(OWNER, id, { week: everyDay(["08:00", "20:00"]) }));
    must(await s.draw(id, { ...tables("A", "B", "C"), revision: s.planOf(id).revision }));
    expect((await rollOpenHours(s.places)).failed).toEqual([]);
    expect(new Set((await s.readDay(id)).map((t) => t.free.includes(table("B"))))).toEqual(new Set([false]));
    expect(await s.readDay(id, LATER)).toEqual([]);
    must(await s.calendars.openAgain(OWNER, id, the(all, "a closed time").id));
    expect((await s.readDay(id, LATER)).length).toBe(12);
    expect(must(await s.calendars.closedTimes(OWNER, id)).map((c) => c.table)).toEqual(["B"]);
  });

  test("bookings stay, and one closed in the middle of booking is still finished", async () => {
    const s = site();
    const { id, table } = await s.place(tables("A", "B"));
    const time = await s.firstTime(id);
    must(await s.book(table("A"), time));
    const held = must(await s.hold(table("B"), time, ANNA));
    // The one who is just booking gets their table as well, so the owner has to know.
    expect((await shut(s, id, null)).stillBooked).toBe(2);
    must(await commitHold(s.booking, table("B"), held.holdId, "Anna", null, ANNA));
    expect(must(await getOwnedCalendar(s.booking, { id, owner: OWNER })).bookings).toHaveLength(2);
  });

  test("forty people booking while it closes: whoever got in before keeps the booking, nobody gets in after", async () => {
    const s = site();
    const { id } = await s.place(seats(40));
    const { items } = s.planOf(id);
    const time = await s.firstTime(id);
    const [, ...tried] = await Promise.all([shut(s, id, null), ...items.map((i) => s.book(i.id, time))]);
    const after = await Promise.all(items.map((i) => s.book(i.id, time)));
    expect(after.filter((b) => b.ok)).toEqual([]);
    expect(must(await getOwnedCalendar(s.booking, { id, owner: OWNER })).bookings).toHaveLength(tried.filter((b) => b.ok).length);
  });

  test("a calendar without a plan: no page, search or pass offers the closed hours", async () => {
    const s = site();
    const { id } = await s.create({ week: everyDay(["10:00", "14:00"]) });
    must(await s.calendars.setListing(OWNER, id, { kind: "sport/tennis-court", place: "Court", lat: 50.94, lon: 6.96 }));
    await shut(s, id, null, { hours: { from: "11:00", to: "13:00" } });
    const hit = must(await searchCalendars(s.places, { lat: 50.94, lon: 6.96, km: 5, kind: null, maxPriceCents: null, people: null, day: SOON, days: 1, from: "00:00", to: "24:00" })).hits[0];
    expect(hit?.slots.map((t) => localTime(t.start, BERLIN))).toEqual(["10:00", "13:00"]);
    expect((await s.hold(id, { start: at(SOON, "11:00", BERLIN), end: at(SOON, "12:00", BERLIN) })).ok).toBe(false);
  });

  test("nobody else's calendar", async () => {
    const s = site();
    const [mine, other] = [await s.place(tables("A")), await s.place(tables("A"), {}, ANNA)];
    const { closed: [theirs] } = must(await s.calendars.close(ANNA, other.id, { ...day, tables: null }));
    expect(refusal(await s.calendars.close(OWNER, other.id, { ...day, tables: null }))).not.toBeNull();
    expect(refusal(await s.calendars.closedTimes(OWNER, other.id))).not.toBeNull();
    expect(refusal(await s.calendars.openAgain(OWNER, mine.id, the(theirs, "a closed time").id))).not.toBeNull();
    expect(must(await s.calendars.closedTimes(ANNA, other.id))).toHaveLength(1);
  });
});

describe.skipIf(!enabled)("a calendar with turnover and no plan", () => {
  /** A calendar whose hours were changed after people had booked it at times that do not fit the new ones. */
  const changed = async (capacity: number) => {
    const s = site();
    const { id } = await s.create({ week: everyDay(["08:00", "20:00"]), slotMinutes: 30, bufferMinutes: 20, capacity });
    const busy = [["10:10", "10:40"], ["11:30", "12:00"], ["14:05", "14:35"], ["18:00", "19:00"]] as const;
    // Straight into deltat: nobody can book a time that is not on offer.
    await s.dt.bookings.create(busy.flatMap(([from, to]) => Array.from({ length: capacity }, () => ({ resourceId: id, start: at(SOON, from, BERLIN), end: at(SOON, to, BERLIN) }))));
    must(await s.book(id, { start: at(SOON, "08:00", BERLIN), end: at(SOON, "08:30", BERLIN) }));
    must(await saveAvailability(s.places, { id, owner: OWNER, week: everyDay(["08:00", "14:00"], ["16:00", "17:50"]), slotMinutes: 30, priceCents: null }));
    const record = the(s.registry.get(id), "a calendar");
    const day = { start: at(SOON, "00:00", BERLIN), end: at(LATER, "00:00", BERLIN) };
    const offered = async () => {
      const { spans, turnoverMinutes } = await openTime(s.places, id, day.start, day.end, null);
      return timesIn(spans, record, turnoverMinutes, day);
    };
    return { ...s, id, offered, all: offeredTimes({ ...record, turnoverMinutes: 20, fromDay: SOON, toDay: SOON }) };
  };

  for (const capacity of [1, 2]) {
    test(`with room for ${capacity}, exactly the times that are offered can be held, also beside a booking the new hours leave outside`, async () => {
      const s = await changed(capacity);
      const offered = new Set((await s.offered()).map((t) => t.start));
      const held = await Promise.all(s.all.map(async (time) => {
        // One after the other would be the same: each hold is let go, and no two of these times touch.
        const got = await s.hold(s.id, time);
        if (got.ok) await releaseHold(s.booking, s.id, got.value.holdId);
        return got.ok ? [localTime(time.start, BERLIN)] : [];
      }));
      expect(held.flat()).toEqual(s.all.filter((t) => offered.has(t.start)).map((t) => localTime(t.start, BERLIN)));
      expect(held.flat().length).toBeGreaterThan(2);
      expect(offered.size).toBeLessThan(s.all.length);
    });
  }

  test("nothing beside the offered times is held: shifted, longer, closed or over already", async () => {
    const s = site();
    const { id } = await s.create({ week: everyDay(["00:00", "24:00"]), slotMinutes: 60 });
    const { start, end } = { start: at(SOON, "17:00", BERLIN), end: at(SOON, "18:00", BERLIN) };
    const hour = end - start;
    const over = Math.floor(Date.now() / hour) * hour - 3 * hour;
    await s.dt.rules.create([{ resourceId: id, start: end, end: end + hour, blocking: true }]);
    const odd = [[start + 7 * 60_000, end + 7 * 60_000], [start, end + 10 * hour], [start, start + hour / 2], [end, end + hour], [over, over + hour]] as const;
    for (const [from, to] of odd) expect(refusal(await s.hold(id, { start: from, end: to }))).not.toBeNull();
    expect(await s.dt.holds.get(id)).toEqual([]);
    must(await s.hold(id, { start, end }));
  });

  test("every time of the day can be booked, whatever the order", async () => {
    const s = site();
    const { id } = await s.create({ week: everyDay(["09:00", "17:00"]), slotMinutes: 60, bufferMinutes: 15 });
    const record = the(s.registry.get(id), "a calendar");
    const day = { start: at(SOON, "00:00", BERLIN), end: at(LATER, "00:00", BERLIN) };
    const read = await openTime(s.places, id, day.start, day.end, null);
    const times = timesIn(read.spans, record, read.turnoverMinutes, day);
    expect(times.map((t) => localTime(t.start, BERLIN))).toEqual(["09:00", "10:15", "11:30", "12:45", "14:00", "15:15"]);
    const booked = await Promise.all([...times].reverse().map((t) => s.book(id, t)));
    expect(booked.flatMap((b) => refusal(b) ?? [])).toEqual([]);
  });

  test("an assistant with a pass, or one that asks for a meeting, is offered the same room", async () => {
    const s = site();
    const { id } = await s.create({ week: everyDay(["09:00", "17:00"]), slotMinutes: 60, bufferMinutes: 15 });
    await s.dt.bookings.create([{ resourceId: id, start: at(SOON, "11:00", BERLIN), end: at(SOON, "12:00", BERLIN) }]);
    const window = { from: at(SOON, "09:00", BERLIN), to: at(SOON, "17:00", BERLIN) };
    const { token } = must(s.passes.create({ owner: OWNER, calendarId: id, ...window, lengthsMinutes: [60], maxBookings: 1 }));
    const { free } = must(await s.passes.findTimes({ token, caller: ANNA }));
    expect(free.map((f) => [localTime(f.start, BERLIN), localTime(f.end, BERLIN)])).toEqual([["09:00", "10:45"], ["12:15", "17:00"]]);
    expect(refusal(await s.passes.hold({ token, caller: ANNA, start: at(SOON, "10:00", BERLIN) }))).toContain("not free");
    must(await s.passes.hold({ token, caller: ANNA, start: at(SOON, "09:45", BERLIN) }));
  });
});

describe.skipIf(!enabled)("limits", () => {
  const took = async <T>(what: () => Promise<T>): Promise<{ ms: number; value: T }> => {
    const began = performance.now();
    const value = await what();
    return { ms: Math.round((performance.now() - began) * 10) / 10, value };
  };

  test("a plan has 300 seats and not one more, and is quick to save, read, search and change", async () => {
    const s = site();
    const { id } = await s.create();
    const draw = (plan: FloorPlanInput) => s.draw(id, plan);
    expect(refusal(await draw(seats(301)))).toContain("at most 300");
    expect(await s.under(id)).toEqual([]);

    const save = await took(() => draw(seats(300)));
    must(save.value);
    expect(await s.under(id)).toEqual(s.planned(id));
    const again = await took(() => draw(asInput(s.planOf(id))));
    must(again.value);
    const day = await took(() => s.readDay(id));
    expect(day.value.map((t) => t.free.length)).toEqual([300, 300, 300, 300]);
    must(await s.calendars.setListing(OWNER, id, HERE_LISTED));
    const search = await took(() => searchCalendars(s.places, HERE));
    expect(must(search.value).hits.map((h) => h.id)).toEqual([id]);
    const hold = await took(() => s.hold(s.tableOf(id, "S300"), the(day.value[0], "a time")));
    must(hold.value);
    await s.dt.holds.release(must(hold.value).holdId);
    const turnover = await took(() => s.calendars.update(OWNER, id, { bufferMinutes: 15 }));
    must(turnover.value);
    const others = await took(() => draw(seats(300, "T")));
    must(others.value);
    expect(await s.under(id)).toEqual(s.planned(id));
    const erase = await took(() => s.calendars.delete(OWNER, id));
    must(erase.value);
    expect(await s.dt.resources.get()).toEqual([]);

    const all = { save, "save again": again, "read a day": day, search, "hold one": hold, "turnover on all": turnover, "swap all 300": others, "delete it": erase };
    expect(Object.entries(all).flatMap(([what, { ms }]) => (ms > 10_000 ? [`${what} took ${ms} ms`] : []))).toEqual([]);
  }, 40_000);

  test("1,000 seats an account, however many plans are saved at once; a refusal leaves nothing behind, and a search among them reads no more than its budget", async () => {
    const s = site();
    const made = await Promise.all(Array.from({ length: 4 }, () => s.create()));
    const saved = await Promise.all(made.map(({ id }) => s.draw(id, seats(300))));
    expect(saved.filter((r) => r.ok)).toHaveLength(3);
    expect(new Set(saved.flatMap((r) => refusal(r) ?? []))).toEqual(new Set([`One account can have ${MAX_ITEMS_PER_OWNER} tables or seats in all.`]));
    for (const { id } of made) expect(await s.under(id)).toEqual(s.planned(id));

    const empty = the(made.find(({ id }) => s.planned(id).length === 0), "a calendar without a plan").id;
    expect((await s.draw(empty, seats(101))).ok).toBe(false);
    must(await s.draw(empty, seats(100)));
    expect(s.registry.floorItems(OWNER).owned).toBe(MAX_ITEMS_PER_OWNER);
    // Somebody else still has all of theirs, and a refused create takes its calendar back.
    const annas = await s.place(seats(250), {}, ANNA);
    expect((await s.calendars.create(OWNER, { name: "One more", timezone: BERLIN, floor: tables("A") })).ok).toBe(false);
    expect(await s.dt.resources.get({ roots: true })).toHaveLength(made.length + 1);

    for (const [i, { id }] of made.entries()) must(await s.calendars.setListing(OWNER, id, { ...HERE_LISTED, lat: 50.94 + i * 0.001 }));
    must(await s.calendars.setListing(ANNA, annas.id, { ...HERE_LISTED, lat: 50.95 }));
    const reads = spyOn(s.dt.availability, "getMany");
    const found = must(await searchCalendars(s.places, HERE));
    expect(reads.mock.calls.reduce((n, [asked]) => n + asked.resourceIds.length, 0)).toBeLessThanOrEqual(MAX_READS);
    expect(found.hits.map((h) => h.id)).toEqual(made.map(({ id }) => id));
    // Anna's place is the farthest and does not fit any more, so the answer says that there is one.
    expect(found.farther).toBe(1);
  }, 40_000);
});

describe.skipIf(!enabled)("changing a plan that is in use", () => {
  const setup = async (input: Partial<CreateCalendarInput> = {}) => {
    const s = site();
    const { id, table } = await s.place(tables("A", "B", "C"), input);
    const time = await s.firstTime(id);
    const booked = must(await s.book(table("A"), time, ANNA));
    const draw = (plan: FloorPlanInput | null) => s.draw(id, plan);
    const bookedOn = async (itemId: string) => (await s.dt.bookings.get(itemId)).map((b) => b.id);
    return { ...s, id, table, time, bookingId: booked.bookingId, draw, bookedOn };
  };

  test("a table that is moved, renamed, reordered or swapped keeps its id and its booking", async () => {
    const { id, table, bookingId, draw, bookedOn, planOf, dt } = await setup();
    const [a, b, c] = ["A", "B", "C"].map(table);
    const change = async (turn: (items: FloorPlan["items"]) => FloorPlanInput["items"]) => {
      const plan = planOf(id);
      must(await draw({ ...asInput(plan), items: turn(plan.items) }));
      expect(await bookedOn(the(a, "A"))).toEqual([bookingId]);
      return planOf(id).items.map((i) => [i.name, i.id]);
    };
    expect(await change((items) => items.map((i) => ({ ...i, x: i.x + 1, y: 5, turn: 45, people: 4 })))).toEqual([["A", a], ["B", b], ["C", c]]);
    expect(await change((items) => items.map((i) => (i.name === "A" ? { ...i, name: "Window" } : i)))).toEqual([["Window", a], ["B", b], ["C", c]]);
    expect(await change((items) => items.map((i) => ({ ...i, name: i.name === "Window" ? "B" : i.name === "B" ? "Window" : i.name })))).toEqual([["B", a], ["Window", b], ["C", c]]);
    expect(await change((items) => [...items].reverse())).toEqual([["C", c], ["Window", b], ["B", a]]);
    // Without ids, the name says which one it is, whatever its letters look like.
    expect(await change((items) => items.map(({ id: _id, ...i }) => ({ ...i, name: i.name.toLowerCase() })))).toEqual([["c", c], ["window", b], ["b", a]]);
    expect((await dt.resources.find(the(a, "A")))?.name).toBe("b");
  });

  test("a plan an assistant reads and sends back is the same plan, tables and prices included", async () => {
    const s = site();
    for (const drawn of [restaurantPlan(), screenPlan()]) {
      const { id } = await s.create({ floor: toFloorPlanInput(drawn), price: { cents: 1_250 } });
      const before = s.planOf(id);
      must(await s.calendars.setFloor(OWNER, id, toFloorPlanInput(describeFloorPlan(before))));
      expect(s.planOf(id)).toEqual({ ...before, revision: before.revision + 1 });
      expect(await s.under(id)).toEqual(s.planned(id));
      const read = must(await s.calendars.readFloor(OWNER, id, SOON));
      expect(read.times.map((t) => t.free.length)).toEqual([1, 2, 3, 4].map(() => before.items.length));
    }
  });

  test("a table with a booking cannot be dropped, and one that is dropped and drawn again is a new one", async () => {
    const { id, table, time, bookingId, draw, bookedOn, planOf, booking, readDay, under, planned } = await setup();
    const a = table("A");
    const before = planOf(id);
    expect(refusal(await draw(tables("B", "C")))).toContain("A has bookings that are still to come");
    expect(refusal(await draw(null))).toContain("A has bookings that are still to come");
    expect(planOf(id)).toEqual(before);
    expect(await bookedOn(a)).toEqual([bookingId]);

    must(await cancelOwnedBooking(booking, { id, owner: OWNER, bookingId }));
    must(await draw(tables("B", "C")));
    must(await draw(tables("A", "B", "C")));
    expect(table("A")).not.toBe(a);
    expect((await holdSlot(booking, a, time.start, time.end, ANNA)).ok).toBe(false);
    expect((await readDay(id))[0]?.free).toHaveLength(3);
    expect(await under(id)).toEqual(planned(id));
  });

  test("a plan drawn from one that was taken away since is refused", async () => {
    const { id, table, bookingId, draw, planOf, booking } = await setup();
    must(await cancelOwnedBooking(booking, { id, owner: OWNER, bookingId }));
    const { revision } = planOf(id);
    expect(table("A")).toBeString();
    must(await draw(null));
    must(await draw(tables("X", "Y")));
    expect(refusal(await draw({ ...tables("A", "B"), revision }))).toContain("changed this plan in the meantime");
  });

  test("without its plan the calendar itself is booked again, and the tables are gone", async () => {
    const { id, table, time, bookingId, draw, booking, dt, hold, book, readDay, under, registry } = await setup();
    const a = table("A");
    must(await cancelOwnedBooking(booking, { id, owner: OWNER, bookingId }));
    must(await draw(null));
    expect(registry.get(id)?.floor).toBeNull();
    expect(registry.get(a)).toBeUndefined();
    expect(await under(id)).toEqual([]);
    expect((await hold(a, time)).ok).toBe(false);
    must(await book(id, time));
    expect(await dt.bookings.get(id)).toHaveLength(1);
    // Drawn again, that booking stays and keeps its time.
    must(await draw(tables("A")));
    expect(await dt.bookings.get(id)).toHaveLength(1);
    expect((await readDay(id)).some((t) => t.start === time.start)).toBe(false);
  });

  test("turnover: more is refused while there are bookings, less works, and every table has the same", async () => {
    const { id, dt, calendars, planOf, under, disagreements, readDay, booking, bookingId, draw } = await setup({ bufferMinutes: 30 });
    expect(refusal(await calendars.update(OWNER, id, { bufferMinutes: 60 }))).toContain("longer turnover is refused");
    must(await calendars.update(OWNER, id, { bufferMinutes: 0 }));
    expect(planOf(id).turnoverMinutes).toBe(0);
    expect((await readDay(id)).map((t) => t.free.length)).toEqual([2, 3, 3, 3]);
    expect(await disagreements(id)).toEqual([]);

    must(await cancelOwnedBooking(booking, { id, owner: OWNER, bookingId }));
    must(await calendars.update(OWNER, id, { bufferMinutes: 45 }));
    must(await draw(tables("A", "B", "C", "D")));
    const turnovers = await Promise.all((await under(id)).map(async (item) => (await dt.resources.find(item))?.bufferAfter));
    expect(turnovers).toEqual([45, 45, 45, 45].map((m) => m * MIN));
    expect(await disagreements(id)).toEqual([]);
  });

  test("a new slot length without turnover: what is offered beside old bookings can be held", async () => {
    const { id, table, calendars, disagreements, readDay, book } = await setup();
    must(await book(table("B"), the((await readDay(id))[2], "a third time")));
    must(await calendars.update(OWNER, id, { slotMinutes: 90 }));
    expect((await readDay(id)).map((t) => t.free.length)).toEqual([2, 2]);
    expect(await disagreements(id)).toEqual([]);
  });

  test("a new slot length with turnover: what is offered beside old bookings can be held", async () => {
    const { id, table, calendars, disagreements, readDay, book } = await setup({ bufferMinutes: 30 });
    // Booked 11:30 to 12:30. The new first time ends at 11:30, and its turnover does not fit any more.
    must(await book(table("B"), the((await readDay(id))[1], "a second time")));
    must(await calendars.update(OWNER, id, { slotMinutes: 90 }));
    expect(await disagreements(id)).toEqual([]);
  });

  test("new opening hours: what is offered beside old bookings can be held", async () => {
    const { id, table, calendars, disagreements, readDay, book } = await setup({ bufferMinutes: 30 });
    must(await book(table("B"), the((await readDay(id))[1], "a second time")));
    must(await calendars.update(OWNER, id, { week: everyDay(["10:15", "14:15"]) }));
    // 10:15 to 11:15 fits by itself, but its turnover runs into the booking at 11:30.
    expect(await disagreements(id)).toEqual([]);
    // Now that booking is after closing, and still in the way.
    must(await calendars.update(OWNER, id, { week: everyDay(["10:15", "11:15"]) }));
    expect((await readDay(id)).map((t) => t.free.includes(table("B")))).toEqual([false]);
    expect(await disagreements(id)).toEqual([]);
  });

  test("the one who booked sees the seat in their bookings and can cancel, and so can the owner", async () => {
    const { id, table, time, bookingId, mine, book, booking, bookedOn, readDay } = await setup();
    const a = table("A");
    expect(must(await listMyBookings(mine, ANNA))).toEqual([
      {
        ...{ id: bookingId, calendarId: a, calendarName: "Place, A", timezone: BERLIN, start: time.start, end: time.end, started: false, source: "web", paid: null, example: false },
        ...{ cancel: { kind: "always" }, canCancel: true, answers: [] },
      },
    ]);
    const view = must(await getOwnedCalendar(booking, { id, owner: OWNER }));
    expect(view.bookings.map((b) => ({ on: b.resourceId, who: b.who?.name }))).toEqual([{ on: a, who: "Anna" }]);

    must(await cancelMyBooking(mine, ANNA, bookingId));
    expect(await bookedOn(a)).toEqual([]);
    const second = must(await book(a, time, ANNA));
    must(await cancelOwnedBooking(booking, { id, owner: OWNER, bookingId: second.bookingId }));
    expect(must(await listMyBookings(mine, ANNA))).toEqual([]);
    expect((await readDay(id))[0]?.free).toHaveLength(3);
  });

  test("the owner's agent lists a full cinema in pages, and cancels one group of it", async () => {
    const s = site();
    const { id } = await s.place(seats(300));
    const time = await s.firstTime(id);
    const all = s.planOf(id).items.map((i) => i.id);
    const pairs = Array.from({ length: 150 }, (_, i) => all.slice(i * 2, i * 2 + 2));
    const booked = await Promise.all(pairs.map(async (pair) => must(await s.bookTogether(pair, time)).bookingId));
    const pages = async () => {
      const seen: { id: string; what: string }[] = [];
      for (let after: string | null | undefined; after !== null; ) {
        const page = must(await s.calendars.bookings(OWNER, { fromDay: TODAY, toDay: LATER, limit: 60, after }));
        seen.push(...page.bookings);
        after = page.next;
      }
      return seen;
    };
    const seen = await pages();
    expect(seen).toHaveLength(150);
    expect(new Set(seen.map((b) => b.what)).size).toBe(150);
    must(await s.calendars.cancelBooking(OWNER, id, the(booked[0], "a booking")));
    expect(await pages()).toHaveLength(149);
    expect((await s.readDay(id))[0]?.free).toHaveLength(2);
  });

  test("a calendar with a booked table is not deleted, one without is, with all its tables", async () => {
    const { id, dt, calendars, bookingId, booking, registry } = await setup();
    expect(refusal(await calendars.delete(OWNER, id))).toContain("1 future booking");
    must(await cancelOwnedBooking(booking, { id, owner: OWNER, bookingId }));
    must(await calendars.delete(OWNER, id));
    expect(registry.list()).toEqual([]);
    expect(await dt.resources.get()).toEqual([]);
  });
});

const HERE_LISTED = { kind: "food/restaurant-table", place: "Here, Cologne", lat: 50.94, lon: 6.96 };
const HERE: SearchQuery = { lat: 50.94, lon: 6.96, km: 5, kind: null, maxPriceCents: null, people: null, day: null, days: 7, from: "00:00", to: "24:00" };

describe.skipIf(!enabled)("search", () => {
  const restaurant = async () => {
    const s = site();
    const plan: FloorPlanInput = {
      width: 20,
      height: 10,
      items: [
        { name: "Ten", people: 10, priceCents: 5_000, x: 0, y: 0, width: 4, height: 2 },
        { name: "Two", people: 2, x: 6, y: 0, width: 2, height: 2 },
        { name: "Four", people: 4, priceCents: 0, x: 10, y: 0, width: 2, height: 2 },
      ],
    };
    const { id, table } = await s.place(plan, { price: { cents: 1_000 } });
    must(await s.calendars.setListing(OWNER, id, HERE_LISTED));
    const search = async (query: Partial<SearchQuery> = {}) => must(await searchCalendars(s.places, { ...HERE, day: SOON, days: 1, ...query }));
    const spots = async (query: Partial<SearchQuery> = {}) => {
      const free = (await search(query)).hits[0]?.slots[0]?.spots;
      return free ? { [free.kind]: (free.kind === "each" ? free.first : free.spots).map((x) => x.name) } : null;
    };
    return { ...s, id, table, search, spots };
  };

  test("a place is found for the people and the price only while there is room for them", async () => {
    const { id, table, search, spots, readDay, book, firstTime } = await restaurant();
    expect(await spots()).toEqual({ each: ["Two", "Four", "Ten"] });
    expect(await spots({ people: 3 })).toEqual({ each: ["Four", "Ten"] });
    expect(await spots({ people: 3, maxPriceCents: 1_000 })).toEqual({ each: ["Four"] });
    expect(await spots({ people: 5, maxPriceCents: 4_999 })).toEqual({ together: ["Four", "Two"] });
    // One booking takes two of these three tables.
    expect(await spots({ people: 14 })).toEqual({ together: ["Ten", "Four"] });
    expect(await spots({ people: 15 })).toBeNull();
    expect(await spots({ maxPriceCents: 0 })).toEqual({ each: ["Four"] });
    const [hit] = (await search()).hits;
    expect({ lowest: hit?.priceCents, differ: hit?.pricesDiffer }).toEqual({ lowest: null, differ: true });

    const first = await firstTime(id);
    must(await book(table("Ten"), first));
    expect((await search({ people: 7 })).hits[0]?.slots.map((s) => s.start)).toEqual((await readDay(id)).slice(1).map((t) => t.start));
    for (const time of (await readDay(id)).slice(1)) must(await book(table("Ten"), time));
    expect((await search({ people: 7 })).hits).toEqual([]);
    expect(await spots({ people: 6 })).toEqual({ together: ["Four", "Two"] });
    expect(await spots({ people: 4 })).toEqual({ each: ["Four"] });
  });

  test("other servers are told how large a party there is room for at each time, and it can be booked", async () => {
    const { id, table, readDay, book, bookTogether, calendars, dt, registry } = await restaurant();
    must(await calendars.setListing(OWNER, id, { ...HERE_LISTED, website: "here.example" }));
    const key = await openSigningKey(join(scratchDir, `key-${randomUUID()}.json`));
    const address = "https://here.example";
    const times = await readDay(id);
    /** The room at each time that day, as another server reads it. */
    const rooms = async () => {
      const document = await listingsDocument({ dt, registry, key, address, name: "Here", assistants: true, operatorsOnly: true, now: Date.now });
      const listing = the((await readDocument(JSON.stringify(document), address, Date.now()))?.copies[0]?.listing, "the listing");
      return times.map((t) => listing.free.find(([start, end]) => start <= t.start && end >= t.end)?.[2] ?? null);
    };
    expect(await rooms()).toEqual([14, 14, 14, 14]);
    const [first, second] = [the(times[0], "a first time"), the(times[1], "a second time")];
    must(await book(table("Ten"), first));
    for (const name of ["Ten", "Two", "Four"]) must(await book(table(name), second));
    expect(await rooms()).toEqual([6, null, 14, 14]);
    must(await bookTogether([table("Four"), table("Two")], first));
    expect(await rooms()).toEqual([null, null, 14, 14]);
  });

  test("every table a search names can be held right after, and a full place is not found", async () => {
    const { id, search, hold } = await restaurant();
    const named = async () => (await search()).hits.flatMap((h) => h.slots.flatMap((t) => (t.spots?.kind === "each" ? t.spots.first : []).map((x) => ({ id: x.id, start: t.start, end: t.end }))));
    const first = await named();
    expect(first).toHaveLength(12);
    expect((await Promise.all(first.map((t) => hold(t.id, t)))).flatMap((h) => refusal(h) ?? [])).toEqual([]);
    expect((await search()).hits).toEqual([]);
    expect((await search({ day: LATER })).hits.map((h) => h.id)).toEqual([id]);
  });
});
