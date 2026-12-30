import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { describe, expect, test } from "bun:test";
import { PAID_HOLD_TTL_MS } from "../bookable-service";
import { cancelMyBooking, listMyBookings } from "../my-bookings";
import { cancelOwnedBooking, deleteOwnedCalendar } from "../owned-calendar-service";
import { openPurchaseStore } from "../purchases";
import { openSellerAccountStore } from "../seller-accounts";
import { ANNA, BEN, MIN, OWNER, T, tmpPath } from "./meeting-fixtures";
import { PRICE, SELLER, killer, setupPurchases } from "./purchase-fixtures";

// Nobody is charged without a booking, nobody books a paid time without paying, and a cancelled
// booking always gives the money back, whoever attacks and wherever the server dies.

const NOTHING = { charged: 0, reserved: 0, bookings: 0 };
const ONE_SALE = { charged: 1, reserved: 0, bookings: 1 };

describe("paying for a held time", () => {
  test("the card is charged once and the booking belongs to whoever paid", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const { holdId, bookingId } = await f.paid(payments);
    expect(await f.books()).toEqual(ONE_SALE);
    expect(await payments.view(ANNA, holdId)).toEqual({
      ok: true,
      value: { start: T, end: T + 60 * MIN, amountCents: PRICE, currency: "EUR", status: { kind: "paid" } },
    });
    expect(await f.details.get(bookingId)).toMatchObject({ account: ANNA, name: "Anna Example", email: "anna@example.com" });
    expect(payments.paidFor(bookingId)).toEqual({ amountCents: PRICE, currency: "EUR" });
    // The person's name is kept in one place, so an erase there is a real erase.
    expect(readFileSync(f.purchasesPath, "utf-8")).not.toContain("Anna Example");
  });

  test("nothing is charged or booked while the person is still at the card page", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const holdId = await f.hold(payments);
    const started = await f.start(payments, holdId);
    await payments.settleAll();
    expect(await payments.status(ANNA, holdId)).toMatchObject({ ok: true, value: { kind: "unpaid", url: started.ok && started.value.url } });
    expect(await f.books()).toEqual(NOTHING);
  });

  test("pressing Pay twenty times opens one card page", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const holdId = await f.hold(payments);
    const urls = await Promise.all(Array.from({ length: 20 }, () => f.start(payments, holdId)));
    expect(new Set(urls.map((u) => u.ok && u.value.url)).size).toBe(1);
    expect(f.cards.checkouts.size).toBe(1);
  });

  test("the price is fixed when the payment starts", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const holdId = await f.hold(payments);
    const started = await f.start(payments, holdId);
    f.registry.updateOwned("court", BEN, { priceCents: 9_900 });
    if (started.ok) f.cards.pay(started.value.url);
    expect(await payments.view(ANNA, holdId)).toMatchObject({ ok: true, value: { amountCents: PRICE, status: { kind: "paid" } } });
    expect([...f.cards.cards.values()].map((c) => c.amountCents)).toEqual([PRICE]);
  });

  test("the time ran out before anyone paid: the card page is closed, so paying late is impossible", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const holdId = await f.hold(payments);
    const started = await f.start(payments, holdId);
    f.clock.now += PAID_HOLD_TTL_MS + 1;
    await payments.settleAll();
    expect(started.ok && f.cards.pay(started.value.url)).toBe(false);
    expect(await payments.status(ANNA, holdId)).toEqual({ ok: true, value: { kind: "not_charged", why: "unpaid" } });
  });

  test("the time was lost while the card was typed: the reservation is released, nothing is charged", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const holdId = await f.hold(payments);
    const started = await f.start(payments, holdId);
    if (started.ok) f.cards.pay(started.value.url);
    f.state.commitFails = true;
    expect(await payments.status(ANNA, holdId)).toEqual({ ok: true, value: { kind: "not_charged", why: "taken" } });
    expect(await f.books()).toEqual(NOTHING);
  });

  test("the bank refuses the charge: the booking goes and the time is free again", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const holdId = await f.hold(payments);
    const started = await f.start(payments, holdId);
    if (started.ok) f.cards.pay(started.value.url);
    f.cards.state.chargeRefused = true;
    expect(await payments.status(ANNA, holdId)).toEqual({ ok: true, value: { kind: "not_charged", why: "refused" } });
    expect(await f.books()).toEqual(NOTHING);
  });

  test("the card provider is down after the card was reserved: it waits, then finishes", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const holdId = await f.hold(payments);
    const started = await f.start(payments, holdId);
    if (started.ok) f.cards.pay(started.value.url);
    f.cards.state.down = true;
    expect(await payments.status(ANNA, holdId)).toEqual({ ok: true, value: { kind: "working" } });
    f.cards.state.down = false;
    await payments.settleAll();
    expect(await f.books()).toEqual(ONE_SALE);
  });

  test("deltat's answer to the booking gets lost: still one booking and one charge", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const holdId = await f.hold(payments);
    const started = await f.start(payments, holdId);
    if (started.ok) f.cards.pay(started.value.url);
    f.state.commitReplyLost = true;
    await payments.settleAll();
    f.state.commitReplyLost = false;
    await payments.settleAll();
    expect(await f.books()).toEqual(ONE_SALE);
  });
});

describe("attacks", () => {
  test("a paid time cannot be booked without paying, before or during the payment", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const holdId = await f.hold(payments);
    const refused = { ok: false, error: "This time is paid by card. Pay for it to book it." };
    expect(await f.bookFree(payments, holdId)).toEqual(refused);
    await f.start(payments, holdId);
    expect(await f.bookFree(payments, holdId)).toEqual(refused);
    expect(await f.books()).toEqual(NOTHING);
  });

  test("someone else's hold cannot be paid for, and someone else's payment cannot be seen", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const holdId = await f.hold(payments);
    expect((await f.start(payments, holdId, OWNER)).ok).toBe(false);
    await f.start(payments, holdId);
    expect(await payments.status(OWNER, holdId)).toEqual(await payments.status(OWNER, "made-up"));
  });

  test("a hold on another calendar cannot be paid at this one's price", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    f.registry.register({ id: "cheap", name: "Cheap", slotMinutes: 60, timezone: "UTC", owner: BEN, priceCents: 1, currency: "EUR" });
    const holdId = await f.hold(payments);
    const tried = await payments.start({ calendarId: "cheap", holdId, bookedBy: "A", email: null, account: ANNA, returnUrl: "https://tap.test", agreed: null });
    expect(tried.ok).toBe(false);
  });

  test("the page and the timer arriving fifty times at once make one booking and one charge", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const holdId = await f.hold(payments);
    const started = await f.start(payments, holdId);
    if (started.ok) f.cards.pay(started.value.url);
    await Promise.all(Array.from({ length: 50 }, (_, i) => (i % 2 ? payments.settleAll() : payments.status(ANNA, holdId))));
    expect(await f.books()).toEqual(ONE_SALE);
    expect(f.state.bookings).toHaveLength(1);
  });

  test("cancelling at the very moment of the charge never keeps the money", async () => {
    for (let delay = 0; delay < 8; delay += 1) {
      const f = setupPurchases();
      const { payments } = f.server();
      const holdId = await f.hold(payments);
      const started = await f.start(payments, holdId);
      if (started.ok) f.cards.pay(started.value.url);
      const charging = payments.settleAll();
      for (let i = 0; i < delay; i += 1) await Bun.sleep(0);
      const booking = (await f.dt.bookings.get("court"))[0];
      if (booking) {
        await cancelOwnedBooking({ dt: f.dt, registry: f.registry, details: f.details, payments }, { id: "court", owner: BEN, bookingId: booking.id });
      }
      await charging;
      await payments.settleAll();
      const { charged, reserved, bookings } = await f.books();
      expect({ delay, charged, reserved }).toEqual({ delay, charged: bookings, reserved: 0 });
    }
  });
});

describe("cancelling", () => {
  const mine = (f: ReturnType<typeof setupPurchases>, payments: ReturnType<ReturnType<typeof setupPurchases>["server"]>["payments"]) => ({
    dt: f.dt,
    registry: f.registry,
    details: f.details,
    meetings: f.service,
    payments,
    notify: async (n: (typeof f.notices)[number]) => {
      f.notices.push(n);
    },
    now: () => f.clock.now,
  });

  test("the person cancels: booking gone, full refund, and the owner is told once", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const { holdId, bookingId } = await f.paid(payments);
    const deps = mine(f, payments);
    expect(await listMyBookings(deps, ANNA)).toMatchObject({ value: [{ id: bookingId, paid: { amountCents: PRICE, currency: "EUR" } }] });
    await Promise.all(Array.from({ length: 10 }, () => cancelMyBooking(deps, ANNA, bookingId)));
    await payments.settleAll();
    expect(await f.books()).toEqual(NOTHING);
    expect(await payments.status(ANNA, holdId)).toEqual({ ok: true, value: { kind: "refunded" } });
    expect(f.notices.filter((n) => n.kind === "booking_cancelled")).toHaveLength(1);
  });

  test("deltat is down while the person cancels: it counts, the owner is told, the money comes back", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const { bookingId } = await f.paid(payments);
    f.state.cancelFails = "not_sent";
    expect(await cancelMyBooking(mine(f, payments), ANNA, bookingId)).toEqual({ ok: true, value: null });
    await payments.settleAll();
    expect((await f.books()).charged).toBe(1);
    f.state.cancelFails = null;
    await payments.settleAll();
    expect(await f.books()).toEqual(NOTHING);
    expect(f.notices.filter((n) => n.kind === "booking_cancelled")).toHaveLength(1);
  });

  test("a stranger's cancel refunds nothing, and neither does one after the time began", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const { bookingId } = await f.paid(payments);
    expect((await cancelMyBooking(mine(f, payments), OWNER, bookingId)).ok).toBe(false);
    f.clock.now = T + MIN;
    expect((await cancelMyBooking(mine(f, payments), ANNA, bookingId)).ok).toBe(false);
    await payments.settleAll();
    expect(await f.books()).toEqual(ONE_SALE);
  });

  test("the owner cancels one booking: only that one is refunded", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const first = await f.paid(payments);
    await f.paid(payments, ANNA, T + 120 * MIN);
    const deps = { dt: f.dt, registry: f.registry, details: f.details, payments };
    expect((await cancelOwnedBooking(deps, { id: "court", owner: OWNER, bookingId: first.bookingId })).ok).toBe(false);
    expect((await cancelOwnedBooking(deps, { id: "court", owner: BEN, bookingId: first.bookingId })).ok).toBe(true);
    await payments.settleAll();
    expect(await f.books()).toEqual(ONE_SALE);
  });

  test("the owner deletes the calendar: everyone still ahead gets the money back, a past visit stays paid", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    await f.paid(payments);
    await f.paid(payments, ANNA, T + 120 * MIN);
    f.clock.now = T + 90 * MIN;
    expect((await deleteOwnedCalendar({ dt: f.dt, registry: f.registry, payments }, { id: "court", owner: OWNER })).ok).toBe(false);
    expect((await deleteOwnedCalendar({ dt: f.dt, registry: f.registry, payments }, { id: "court", owner: BEN })).ok).toBe(true);
    await payments.settleAll();
    expect((await f.books()).charged).toBe(1);
  });
});

describe("the server dies", () => {
  /** Every point where it can die, until a run survives. Then the restarted server settles what is left. */
  async function dieEverywhere(run: (f: ReturnType<typeof setupPurchases>, kill: ReturnType<typeof killer>) => Promise<void>) {
    const ends: { at: number; when: string; books: Awaited<ReturnType<ReturnType<typeof setupPurchases>["books"]>> }[] = [];
    for (const when of ["before", "after"] as const) {
      for (let at = 1; ; at += 1) {
        const f = setupPurchases();
        const kill = killer(at, when);
        await run(f, kill).catch(() => undefined);
        const { payments, purchases } = f.server();
        await payments.settleAll();
        f.clock.now += PAID_HOLD_TTL_MS + 1;
        await payments.settleAll();
        expect(purchases.unfinished()).toEqual([]);
        ends.push({ at, when, books: await f.books() });
        if (!kill.died()) break;
      }
    }
    return ends;
  }

  test("at any step of a payment: charged exactly when booked, and nothing left reserved", async () => {
    const ends = await dieEverywhere(async (f, kill) => {
      const { payments } = f.server(kill);
      const holdId = await f.hold(payments);
      const started = await f.start(payments, holdId);
      if (!started.ok) return;
      f.cards.pay(started.value.url);
      await payments.settleAll();
    });
    expect(ends.length).toBeGreaterThan(15);
    ends.forEach((e) => expect(e).toEqual({ ...e, books: { charged: e.books.bookings, reserved: 0, bookings: e.books.bookings } }));
    // Whoever got as far as paying ends up with the booking.
    expect(ends.filter((e) => e.books.bookings === 1).length).toBeGreaterThan(8);
  });

  test("at any step of a cancel: kept and paid, or gone and refunded", async () => {
    const ends = await dieEverywhere(async (f, kill) => {
      const { bookingId } = await f.paid(f.server().payments);
      const { payments } = f.server(kill);
      await cancelOwnedBooking({ dt: f.dt, registry: f.registry, details: f.details, payments }, { id: "court", owner: BEN, bookingId });
      await payments.settleAll();
    });
    expect(ends.length).toBeGreaterThan(8);
    ends.forEach((e) => expect(e).toEqual({ ...e, books: { charged: e.books.bookings, reserved: 0, bookings: e.books.bookings } }));
  });
});

describe("who takes payment", () => {
  test("nobody until the owner has finished with Stripe, and only where there is a price", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    expect(payments.takesPayment("court")).toBe(true);
    expect(payments.takesPayment("cal1")).toBe(false);
    f.sellers.save({ owner: BEN, accountId: SELLER, ready: false });
    expect(payments.takesPayment("court")).toBe(false);
    f.cards.state.sellersReady.delete(SELLER);
    expect(await payments.sellerState(BEN)).toBe("unfinished");
    f.cards.state.sellersReady.add(SELLER);
    expect(await payments.sellerState(BEN)).toBe("ready");
    expect(payments.takesPayment("court")).toBe(true);
    f.registry.updateOwned("court", BEN, { priceCents: null });
    expect(payments.takesPayment("court")).toBe(false);
  });

  test("Stripe turning an owner off mid-payment does not strand the money", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const { bookingId } = await f.paid(payments);
    f.sellers.save({ owner: BEN, accountId: SELLER, ready: false });
    await payments.refundBooking(bookingId);
    await payments.settleAll();
    expect(await f.books()).toEqual(NOTHING);
  });
});

describe("what is on the disk", () => {
  test("a damaged purchases file is set aside, never overwritten", () => {
    const path = tmpPath(`damaged_${crypto.randomUUID()}`);
    writeFileSync(path, "{ half a file");
    expect(openPurchaseStore(path).unfinished()).toEqual([]);
    expect(readdirSync(dirname(path)).some((name) => name.startsWith(`${basename(path)}.damaged-`))).toBe(true);
  });

  test("a damaged list of owners stops the start, or paid calendars would be free", () => {
    const path = tmpPath(`damaged_sellers_${crypto.randomUUID()}`);
    writeFileSync(path, "{ half a file");
    expect(() => openSellerAccountStore(path)).toThrow();
  });
});
