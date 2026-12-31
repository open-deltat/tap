/**
 * Live-server suite for giving a calendar to somebody else: what the unit tests cannot reach is guests
 * who book, the owner and several takers acting on a real deltat at the same moment. Gated on
 * DELTAT_INTEGRATION_PORT like the suites beside it.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeltaT } from "@open-deltat/client";
import { commitHold, holdSlot, type Outcome } from "../src/lib/bookable-service";
import { openBookingDetailsStore } from "../src/lib/booking-details";
import { createBookingPassService } from "../src/lib/booking-pass-service";
import { openBookingPassStore } from "../src/lib/booking-passes";
import { openCancelling } from "../src/lib/cancelling";
import { restaurantPlan } from "../src/lib/example-plans";
import { toFloorPlanInput } from "../src/lib/floor-plan-mcp";
import { noGuestMail } from "../src/lib/guest-mail";
import { createHandovers } from "../src/lib/handover-service";
import { createStillTaken } from "../src/lib/import/still-taken";
import { createMeetingService } from "../src/lib/meeting-request-service";
import { openMeetingRequestStore } from "../src/lib/meeting-requests";
import { cancelMyBooking, listMyBookings } from "../src/lib/my-bookings";
import { createMyCalendars, type CreateCalendarInput } from "../src/lib/my-calendars";
import { openOpenHolds } from "../src/lib/open-holds";
import { cancelOwnedBooking, getOwnedCalendar, openOwnedCalendar } from "../src/lib/owned-calendar-service";
import { readPlaceDay } from "../src/lib/place-service";
import { openBookableRegistry } from "../src/lib/public-bookables";
import { createRateLimiter } from "../src/lib/rate-limit";
import { noPayments } from "../src/lib/__tests__/meeting-fixtures";

const PORT = process.env.DELTAT_INTEGRATION_PORT;
const enabled = PORT !== undefined && PORT !== "";
const scratchDir = enabled ? mkdtempSync(join(tmpdir(), "tap-handover-it-")) : "";
afterAll(() => {
  if (enabled) rmSync(scratchDir, { recursive: true, force: true });
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const [GIVER, TAKER, ANNA] = ["giver", "taker", "anna"].map((name) => `https://issuer.test#${name}`) as [string, string, string];
const SOON = new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10);
const ALL_DAY = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((dow) => [dow, [{ start: "10:00", end: "22:00" }]]));

const must = <T>(outcome: Outcome<T> | null): T => {
  if (!outcome?.ok) throw new Error(outcome?.error ?? "the link does not work");
  return outcome.value;
};

const open: { clients: DeltaT[] } = { clients: [] };
afterEach(async () => {
  await Promise.all(open.clients.splice(0).map((dt) => dt.close()));
});

function site() {
  const dt = new DeltaT({ host: "127.0.0.1", port: Number(PORT), database: `handover${randomUUID().replaceAll("-", "")}`, password: process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat" });
  open.clients.push(dt);
  const file = (name: string) => join(scratchDir, `${name}-${randomUUID()}.json`);
  const registry = openBookableRegistry(file("registry"));
  const details = openBookingDetailsStore(file("details"));
  const stillTaken = createStillTaken({ dt, details, registry });
  const cancelling = openCancelling(file("cancelling"), { dt, details, stillTaken });
  const notify = async () => {};
  const requests = openMeetingRequestStore(file("requests"));
  const booking = { dt, registry, openHolds: openOpenHolds(file("holds")), requests, details, payments: noPayments, cancelling, mail: noGuestMail };
  const passes = createBookingPassService({ dt, registry, details, notify, mail: noGuestMail, store: openBookingPassStore(file("passes")), lookups: createRateLimiter({ limit: 1_000, windowMs: HOUR }) });
  const meetings = createMeetingService({ dt, registry, details, notify, mail: noGuestMail, store: requests, openHolds: booking.openHolds });
  const calendars = createMyCalendars({ dt, registry, details, cancelling, stillTaken, meetings, payments: noPayments, mail: noGuestMail, bookingBase: null, revokePasses: passes.revokeAllOn });
  const handovers = createHandovers({
    dt,
    registry,
    details,
    purchases: { forCalendar: () => [], forBooking: () => undefined },
    noRoomFor: calendars.noRoomFor,
    isImporting: () => false,
    revokePasses: passes.revokeAllOn,
  });
  const create = async (input: Partial<CreateCalendarInput> = {}) => must(await calendars.create(GIVER, { name: "Prepared", timezone: "UTC", slotMinutes: 60, week: ALL_DAY, ...input })).id;
  const at = (hour: number) => ({ start: Date.parse(SOON) + hour * HOUR, end: Date.parse(SOON) + (hour + 1) * HOUR });
  const book = async (id: string, hour: number, account = ANNA) => {
    const held = await holdSlot(booking, id, at(hour).start, at(hour).end, account);
    return held.ok ? commitHold(booking, id, held.value.holdId, "Anna", null, account) : held;
  };
  const mine = { dt, registry, details, meetings, payments: noPayments, cancelling, stillTaken, notify, mail: noGuestMail, now: Date.now };
  return { dt, registry, details, calendars, handovers, create, book, at, mine, places: { dt, registry } };
}

describe.skipIf(!enabled)("giving a calendar away on a live deltat", () => {
  test("a prepared restaurant can't be booked until its new owner opens it, table by table", async () => {
    const s = site();
    const id = await s.create({ slotMinutes: 120, floor: toFloorPlanInput(restaurantPlan()) });
    const { code, closed } = must(await s.handovers.offer(GIVER, id));
    const table = s.registry.get(id)?.floor?.items[0]?.id ?? "";
    expect(closed).toBe(true);
    expect(await s.dt.availability.get({ resourceId: id, start: s.at(0).start, end: s.at(0).start + DAY })).toEqual([]);
    expect(await readPlaceDay(s.places, id, SOON)).toEqual([]);
    expect(await s.book(table, 10)).toMatchObject({ ok: false });

    must(await s.handovers.take(code, TAKER));
    expect(await openOwnedCalendar(s, { id, owner: GIVER })).toMatchObject({ ok: false });
    must(await openOwnedCalendar(s, { id, owner: TAKER }));
    const [time] = await readPlaceDay(s.places, id, SOON);
    expect(time?.free).toContain(table);
  });

  test("a prepared practice is closed for everybody on it, also with own hours, and opens for its new owner as it was", async () => {
    const s = site();
    const early = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((dow) => [dow, [{ start: "07:00", end: "09:00" }]]));
    const id = await s.create({ people: [{ name: "Ada", week: early }, { name: "Ben" }] });
    const [ada, ben] = (s.registry.get(id)?.floor?.items ?? []).map((i) => i.id) as [string, string];
    const { code, closed } = must(await s.handovers.offer(GIVER, id));
    expect(closed).toBe(true);
    for (const one of [id, ada, ben]) expect(await s.dt.availability.get({ resourceId: one, start: s.at(0).start, end: s.at(0).start + DAY })).toEqual([]);
    expect([(await s.book(ada, 7)).ok, (await s.book(ben, 10)).ok]).toEqual([false, false]);

    must(await s.handovers.take(code, TAKER));
    must(await openOwnedCalendar(s, { id, owner: TAKER }));
    expect([(await s.book(ada, 7)).ok, (await s.book(ben, 7)).ok, (await s.book(ada, 10)).ok, (await s.book(ben, 10)).ok]).toEqual([true, false, false, true]);
    expect(must(await getOwnedCalendar(s, { id, owner: TAKER })).bookings).toHaveLength(2);
  });

  test("a guest keeps the booking, and only the new owner can cancel it", async () => {
    const s = site();
    const id = await s.create();
    const { bookingId } = must(await s.book(id, 12));
    const { code, closed } = must(await s.handovers.offer(GIVER, id));
    expect(closed).toBe(false);
    must(await s.book(id, 13));
    must(await s.handovers.take(code, TAKER));

    expect(await getOwnedCalendar(s, { id, owner: GIVER })).toMatchObject({ ok: false });
    expect(await cancelOwnedBooking(s.mine, { id, owner: GIVER, bookingId })).toMatchObject({ ok: false });
    expect(must(await listMyBookings(s.mine, ANNA))).toHaveLength(2);
    must(await cancelMyBooking(s.mine, ANNA, bookingId));
    expect(must(await getOwnedCalendar(s, { id, owner: TAKER })).bookings).toHaveLength(1);
  });

  test("of twenty who press at once one gets it, and the others change nothing", async () => {
    const s = site();
    const id = await s.create();
    const { code } = must(await s.handovers.offer(GIVER, id));
    const people = Array.from({ length: 20 }, (_, i) => `https://issuer.test#taker-${i}`);
    const answers = await Promise.all(people.map((account) => s.handovers.take(code, account)));
    const winners = people.filter((_, i) => answers[i]?.ok);
    expect(winners).toHaveLength(1);
    expect(answers.filter((a) => a === null)).toHaveLength(19);
    expect(s.registry.ownerOf(id)).toBe(winners[0]);
  });

  test("a guest who books while the link is made has the time, or the calendar is closed, never both", async () => {
    const s = site();
    for (const _ of Array(15)) {
      const id = await s.create();
      const [booked, offered] = await Promise.all([s.book(id, 12), s.handovers.offer(GIVER, id)]);
      const isClosed = s.registry.get(id)?.notOpenYet === "prepared";
      expect({ booked: booked.ok, isClosed }).not.toEqual({ booked: true, isClosed: true });
      expect((await s.dt.bookings.get(id)).length).toBe(booked.ok ? 1 : 0);
      if (offered.ok) expect(offered.value.closed).toBe(isClosed);
      must(await s.calendars.delete(GIVER, id));
    }
  }, 60_000);
});
