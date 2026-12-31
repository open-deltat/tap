import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { calendarWrites } from "../calendar-writes";
import { cancelMyBooking, listMyBookings } from "../my-bookings";
import { cancelOwnedBooking, deleteOwnedCalendar, getOwnedCalendar, renameOwnedCalendar, saveAvailability, setOwnedBookingRules, setOwnedCalendarListing } from "../owned-calendar-service";
import { createAccountNames } from "../account-names";
import { DEFAULT_RULES } from "../booking-rules";
import { closeForOnce } from "../closed-times";
import { createExportService } from "../export/export-service";
import { setFloorPlan } from "../place-service";
import { openBookableRegistry } from "../public-bookables";
import { createRateLimiter } from "../rate-limit";
import { CARLA, CARLAS_SELLER, setupHandover } from "./handover-fixtures";
import { ANNA, BEN, MIN, NOW, T, annaContact, tmpPath } from "./meeting-fixtures";
import { MANY_WRITES_MS, SELLER } from "./purchase-fixtures";

// The owner before has nothing left from the moment the calendar is somebody else's, and no money goes
// to the wrong one of the two.

setDefaultTimeout(MANY_WRITES_MS);
const WEEK = { 1: [{ start: "09:00", end: "17:00" }] };

/** "court" with a paid booking of Anna's on it, so it stays open while it goes over. */
async function inUse() {
  const f = setupHandover();
  const anna = await f.paid(f.payments, ANNA);
  const { code } = await f.offer("court", BEN);
  const take = async () => {
    const taken = await f.handovers.take(code, CARLA);
    if (!taken?.ok) throw new Error(taken ? taken.error : "the link does not work");
  };
  const carlaTakesCards = () => {
    f.sellers.save({ owner: CARLA, accountId: CARLAS_SELLER, status: "ready" });
    f.cards.state.sellersReady.add(CARLAS_SELLER);
  };
  const chargedFor = (seller: string) => [...f.cards.cards.values()].filter((c) => c.seller === seller && c.status === "charged" && !c.refunded).length;
  return { ...f, code, take, anna, carlaTakesCards, chargedFor };
}

describe("the old owner", () => {
  test("can do nothing more with the calendar", async () => {
    const f = await inUse();
    await f.take();
    const id = { id: "court", owner: BEN };
    const answers = await Promise.all([
      getOwnedCalendar(f, id),
      saveAvailability(f, { ...id, week: WEEK, slotMinutes: 60, priceCents: null }),
      renameOwnedCalendar(f, { ...id, name: "Mine again" }),
      setOwnedCalendarListing(f, { ...id, listing: null }),
      cancelOwnedBooking({ ...f, meetings: f.service }, { ...id, bookingId: f.anna.bookingId }),
      deleteOwnedCalendar(f, id),
      f.calendars.update(BEN, "court", { name: "Mine again" }),
      f.passes.list({ owner: BEN, calendarId: "court" }),
      f.passes.create({ owner: BEN, calendarId: "court", from: T, to: T + 60 * MIN }),
      f.service.forOwner({ calendarId: "court", owner: BEN }),
      f.handovers.offer(BEN, "court"),
      f.handovers.withdraw(BEN, "court"),
      setOwnedBookingRules(f, { ...id, change: DEFAULT_RULES }),
      closeForOnce(f, { ...id, close: { items: null, fromDay: "2036-01-07", toDay: "2036-01-07", hours: null } }),
      setFloorPlan(f, { ...id, plan: null }),
      createExportService({ ...f, limiter: createRateLimiter({ limit: 10, windowMs: 60_000 }) }).take(BEN, "court"),
      createAccountNames({ given: () => null, hasName: () => true, registry: f.registry }).show(BEN, "court", true),
    ]);
    expect(answers.filter((a) => a.ok)).toEqual([]);
    expect(f.registry.get("court")?.name).toBe("Court 1");
    expect(await f.books()).toMatchObject({ bookings: 1 });
  });

  test("cannot get hours in that were waiting to be written when it went over", async () => {
    const f = await inUse();
    const last = Promise.withResolvers<void>();
    const writing = calendarWrites("court", () => last.promise);
    const taking = f.take();
    const saving = saveAvailability(f, { id: "court", owner: BEN, week: WEEK, slotMinutes: 60, priceCents: null });
    last.resolve();
    await Promise.all([writing, taking]);
    expect(await saving).toMatchObject({ ok: false });
    expect(f.state.openHours.get("court")).toBeUndefined();
  });

  test("cannot undo it by saving something in another process at that moment", async () => {
    const path = tmpPath(`both_${crypto.randomUUID()}`);
    const registry = openBookableRegistry(path);
    const ids = Array.from({ length: 60 }, (_, i) => `cal${i}`);
    ids.forEach((id) => registry.register({ id, name: "Tables", slotMinutes: 60, timezone: "UTC", owner: BEN }));
    const file = JSON.stringify(join(import.meta.dir, "../public-bookables.ts"));
    // Goes on renaming each one until it is told that it is no longer Ben's.
    const saving = Bun.spawn(
      [process.execPath, "-e", `const { openBookableRegistry } = await import(${file}); const r = openBookableRegistry(${JSON.stringify(path)}); console.log("ready"); for (let i = 0; i < ${ids.length}; i += 1) while (r.updateOwned("cal" + i, ${JSON.stringify(BEN)}, { name: "Still mine" }));`],
      { stdout: "pipe", stderr: "pipe" }
    );
    await saving.stdout.getReader().read();
    for (const id of ids) {
      await Bun.sleep(1);
      registry.handOver(id, () => ({ handover: null, owner: CARLA }));
    }
    expect(await saving.exited).toBe(0);
    expect(ids.filter((id) => registry.ownerOf(id) !== CARLA)).toEqual([]);
  });

  test("has no secret link that still opens it", async () => {
    const f = setupHandover();
    const { manageKey } = f.registry.register({ id: "old", name: "Old", slotMinutes: 60, timezone: "UTC", owner: BEN });
    expect(f.registry.authorize("old", manageKey)).toBeDefined();
    await f.give("old", BEN, CARLA);
    expect(f.registry.authorize("old", manageKey)).toBeUndefined();
  });

  test("has given out passes that book nothing any more, also when marking them failed", async () => {
    const f = setupHandover({ revokePasses: async () => ({ ok: false, error: "the disk is full" }) });
    f.clock.now = NOW;
    const made = f.passes.create({ owner: BEN, calendarId: "court", from: T, to: T + 240 * MIN, uses: 3 });
    if (!made.ok) throw new Error(made.error);
    const { token } = made.value;
    const held = await f.passes.hold({ token, caller: ANNA, start: T, lengthMinutes: 60 });
    if (!held.ok) throw new Error(held.error);
    f.registry.handOver("court", ({ handover }) => ({ handover, owner: CARLA }));

    expect(await f.passes.book({ token, caller: ANNA, holdId: held.value.holdId, bookedBy: "Anna" })).toMatchObject({ ok: false });
    expect(await f.passes.findTimes({ token, caller: ANNA })).toMatchObject({ ok: false });
    expect(await f.passes.hold({ token, caller: ANNA, start: T, lengthMinutes: 60 })).toMatchObject({ ok: false });
    const listed = await f.passes.list({ owner: CARLA, calendarId: "court" });
    expect(listed.ok && listed.value.map((p) => p.status)).toEqual(["revoked"]);
  });

  test("hears nothing more about it, not even what was waiting to be sent", async () => {
    const f = await inUse();
    f.mail.signedIn(BEN, "ben@example.com");
    f.mail.signedIn(CARLA, "carla@example.com");
    f.mail.owners.choose(BEN, "daily");
    await f.paid(f.payments, ANNA, T + 120 * MIN);
    await f.mail.run();
    f.mailed.length = 0;
    f.carlaTakesCards();
    await f.take();
    await f.paid(f.payments, ANNA, T + 240 * MIN);
    await f.mail.run();
    // From now on it is the new owner who hears of it.
    expect(f.mailed.map((m) => m.to)).toContain("carla@example.com");
    // By now the daily message would have gone out.
    f.clock.now += 26 * 60 * MIN;
    await f.mail.run();
    expect(f.mailed.map((m) => m.to)).not.toContain("ben@example.com");
  });

  test("no longer sees or cancels what they entered for guests, and keeps what they paid for themselves", async () => {
    const f = setupHandover();
    const own = await f.paid(f.payments, BEN);
    f.registry.updateOwned("court", BEN, { priceCents: 0 });
    const holdId = await f.hold(f.payments, BEN, T + 120 * MIN);
    const entered = await f.bookFree(f.payments, holdId, BEN);
    if (!entered.ok) throw new Error(entered.error);
    const { bookingId } = entered.value;
    const mine = { ...f, meetings: f.service, notify: async () => {}, now: () => f.clock.now };
    await f.give("court", BEN, CARLA);

    const left = await listMyBookings(mine, BEN);
    expect(left.ok && left.value.map((b) => b.id)).toEqual([own.bookingId]);
    expect(await cancelMyBooking(mine, BEN, bookingId)).toMatchObject({ ok: false });
    expect(await f.books()).toMatchObject({ bookings: 2 });
    const kept = await getOwnedCalendar(f, { id: "court", owner: CARLA });
    expect(kept.ok && kept.value.bookings.find((b) => b.id === bookingId)?.who?.name).toBe("Anna Example");
  });

  test("leaves the requests that are waiting to the new owner", async () => {
    const f = setupHandover();
    f.clock.now = NOW;
    f.registry.updateOwned("court", BEN, { bookingMode: "request", priceCents: null });
    const asked = await f.service.request({ calendarId: "court", requester: ANNA, contact: annaContact, start: T, end: T + 60 * MIN });
    if (!asked.ok) throw new Error(asked.error);
    f.registry.handOver("court", ({ handover }) => ({ handover, owner: CARLA }));
    expect(await f.service.approve({ requestId: asked.value.id, owner: BEN })).toMatchObject({ ok: false });
    expect(await f.service.approve({ requestId: asked.value.id, owner: CARLA })).toMatchObject({ ok: true });
  });
});

describe("money", () => {
  test("of a booking made before stays with the old owner, and goes back from there", async () => {
    const f = await inUse();
    f.carlaTakesCards();
    await f.take();
    expect([f.chargedFor(SELLER), f.chargedFor(CARLAS_SELLER)]).toEqual([1, 0]);
    expect(await cancelOwnedBooking({ ...f, meetings: f.service }, { id: "court", owner: CARLA, bookingId: f.anna.bookingId })).toMatchObject({ ok: true, value: { refunded: true } });
    await f.payments.settleAll();
    expect(await f.books()).toEqual({ charged: 0, reserved: 0, bookings: 0 });
  });

  test("of a booking made after goes to the new owner", async () => {
    const f = await inUse();
    f.carlaTakesCards();
    await f.take();
    await f.paid(f.payments, ANNA, T + 120 * MIN);
    expect([f.chargedFor(SELLER), f.chargedFor(CARLAS_SELLER)]).toEqual([1, 1]);
  });

  test("that somebody was about to pay the old owner is not taken, and the time is free again", async () => {
    const f = await inUse();
    f.carlaTakesCards();
    const holdId = await f.hold(f.payments, ANNA, T + 120 * MIN);
    const started = await f.start(f.payments, holdId);
    if (!started.ok) throw new Error(started.error);
    await f.take();
    f.cards.pay(started.value.url);
    await f.payments.settleAll();
    expect(await f.books()).toEqual({ charged: 1, reserved: 0, bookings: 1 });
    expect(await f.payments.status(ANNA, holdId)).toEqual({ ok: true, value: { kind: "not_charged", why: "taken" } });
    expect(f.state.released).toContain(holdId);
  });

  test("that is reserved for the old owner is settled first", async () => {
    const f = await inUse();
    const holdId = await f.hold(f.payments, ANNA, T + 120 * MIN);
    const started = await f.start(f.payments, holdId);
    if (!started.ok) throw new Error(started.error);
    f.cards.pay(started.value.url);
    f.state.latencyMs = 20;
    const settling = f.payments.settleAll();
    await Bun.sleep(5);
    expect(await f.handovers.take(f.code, CARLA)).toMatchObject({ ok: false });
    await settling;
    f.state.latencyMs = 0;
    await f.take();
    expect(await f.books()).toEqual({ charged: 2, reserved: 0, bookings: 2 });
  });
});
