import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { holdSlot } from "../bookable-service";
import { DEFAULT_RULES } from "../booking-rules";
import { cancelMyBooking, listMyBookings } from "../my-bookings";
import { cancelOwnedBooking, deleteOwnedCalendar } from "../owned-calendar-service";
import type { PurchaseDeps } from "../purchase-service";
import { openPurchaseStore } from "../purchases";
import { openSellerAccountStore } from "../seller-accounts";
import { putOnDisk, rowsOnDisk, textOnDisk, withFullDisk } from "./database-fixtures";
import { ANNA, BEN, MIN, OWNER, T, tmpPath } from "./meeting-fixtures";
import { MANY_WRITES_MS, PAST_THE_HOLD_MS, PRICE, SELLER, dieEverywhere, setupPurchases } from "./purchase-fixtures";

setDefaultTimeout(MANY_WRITES_MS);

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
      value: { title: "Court 1", calendarUid: expect.stringMatching(/^ref_\w+@deltat$/), start: T, end: T + 60 * MIN, amountCents: PRICE, currency: "EUR", cancel: { kind: "always" }, status: { kind: "paid" } },
    });
    expect(await f.details.get(bookingId)).toMatchObject({ account: ANNA, name: "Anna Example", email: "anna@example.com" });
    expect(payments.paidFor(bookingId)).toEqual({ amountCents: PRICE, currency: "EUR", start: T });
    // The person's name is kept in one place, so an erase there is a real erase.
    expect(textOnDisk(f.purchasesPath)).toContain(bookingId);
    expect(textOnDisk(f.purchasesPath)).not.toContain("Anna Example");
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

  test("the last place of a day belongs to whoever begins to pay first, and only holding it keeps nobody out", async () => {
    const f = setupPurchases();
    f.registry.updateOwned("court", BEN, { rules: { ...DEFAULT_RULES, bookingsPerDay: 1 } });
    const { payments } = f.server();
    const anna = await f.hold(payments);
    const later = await f.hold(payments, OWNER, T + 60 * MIN);
    const started = await f.start(payments, later, OWNER);
    expect(await f.start(payments, anna)).toMatchObject({ ok: false, isLost: true, error: expect.stringContaining("paying for the last place") });
    expect(f.openHolds.on(["court"]).map((h) => h.holdId)).toEqual([later]);
    await expect(f.hold(payments)).rejects.toThrow("paying for the last place");

    if (started.ok) f.cards.pay(started.value.url);
    expect(await payments.status(OWNER, later)).toMatchObject({ ok: true, value: { kind: "paid" } });
    expect(await f.books()).toEqual(ONE_SALE);
    await expect(f.hold(payments)).rejects.toThrow("is full");
  });

  test("whoever leaves the card page without paying keeps the last place no longer than the hold", async () => {
    const f = setupPurchases();
    f.registry.updateOwned("court", BEN, { rules: { ...DEFAULT_RULES, bookingsPerDay: 1 } });
    const { payments } = f.server();
    await f.start(payments, await f.hold(payments));
    f.clock.now += PAST_THE_HOLD_MS;
    expect(await f.hold(payments, OWNER)).toBeString();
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
    f.clock.now += PAST_THE_HOLD_MS;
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

  test("ten hours cannot be bought at the price of one slot, not even if the slot got shorter meanwhile", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const deps = { dt: f.dt, registry: f.registry, openHolds: f.openHolds, requests: f.requests, details: f.details, payments, now: f.now };
    expect((await holdSlot(deps, "court", T, T + 600 * MIN, ANNA)).ok).toBe(false);
    expect((await holdSlot(deps, "court", T, T + 30 * MIN, ANNA)).ok).toBe(false);
    const holdId = await f.hold(payments);
    f.registry.updateOwned("court", BEN, { slotMinutes: 30 });
    expect((await f.start(payments, holdId)).ok).toBe(false);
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
        await cancelOwnedBooking({ dt: f.dt, registry: f.registry, details: f.details, payments, cancelling: f.cancelling, meetings: f.service, mail: f.mail }, { id: "court", owner: BEN, bookingId: booking.id });
      }
      await charging;
      await payments.settleAll();
      const { charged, reserved, bookings } = await f.books();
      expect({ delay, charged, reserved }).toEqual({ delay, charged: bookings, reserved: 0 });
    }
  });
});

describe("deltat answers late, twice or never", () => {
  /** A deltat whose commit misbehaves, and a payment for one held time that the person has just made. */
  async function payOver(commit: (f: ReturnType<typeof setupPurchases>) => PurchaseDeps["dt"]["holds"]["commit"], release?: () => Promise<void>) {
    const f = setupPurchases();
    const dt = { ...f.dt, holds: { ...f.dt.holds, commit: commit(f), ...(release && { release }) } } as PurchaseDeps["dt"];
    const { payments } = f.server(undefined, { dt, answerWithinMs: 30 });
    const holdId = await f.hold(payments);
    const started = await f.start(payments, holdId);
    if (started.ok) f.cards.pay(started.value.url);
    return { f, payments, holdId };
  }

  test("one commit that never answers does not stop another person's refund", async () => {
    const silent = { fromNow: false };
    const { f, payments, holdId } = await payOver((g) => (...args) => (silent.fromNow ? new Promise(() => {}) : g.dt.holds.commit(...args)));
    await payments.settleAll();
    const [{ id }] = await f.dt.bookings.get("court");
    silent.fromNow = true;
    const stuck = await f.hold(payments, BEN, T + 300 * MIN);
    const started = await f.start(payments, stuck, BEN);
    if (started.ok) f.cards.pay(started.value.url);
    await payments.refundBooking({ id });
    await payments.settleAll();
    expect(await payments.status(ANNA, holdId)).toEqual({ ok: true, value: { kind: "refunded" } });
    expect(await f.books()).toEqual(NOTHING);
  });

  test("the owner cancels while the answer to the booking is still on its way: the money goes back", async () => {
    const gate = Promise.withResolvers<void>();
    const { f, payments } = await payOver((g) => async (...args) => {
      const booked = await g.dt.holds.commit(...args);
      await gate.promise;
      return booked;
    });
    const charging = payments.settleAll();
    await Bun.sleep(5);
    const [booking] = await f.dt.bookings.get("court");
    const cancel = cancelOwnedBooking({ dt: f.dt, registry: f.registry, details: f.details, payments, cancelling: f.cancelling, meetings: f.service, mail: f.mail }, { id: "court", owner: BEN, bookingId: booking.id });
    gate.resolve();
    expect((await cancel).ok).toBe(true);
    await charging;
    await payments.settleAll();
    expect(await f.books()).toEqual(NOTHING);
  });

  test("a first commit that lands during the second one is still found and charged", async () => {
    const lost = () => new Error("read ECONNRESET");
    const first: { label: { label?: string } | undefined } = { label: undefined };
    const { f, payments } = await payOver(
      (g) => async (id, opts) => {
        if (first.label === undefined) {
          first.label = opts;
          throw lost();
        }
        await g.dt.holds.commit(id, first.label);
        return g.dt.holds.commit(id, opts);
      },
      async () => {
        throw lost();
      }
    );
    await payments.settleAll();
    await payments.settleAll();
    expect(await f.books()).toEqual(ONE_SALE);
  });
});

describe("cancelling", () => {
  const mine = (f: ReturnType<typeof setupPurchases>, payments: ReturnType<ReturnType<typeof setupPurchases>["server"]>["payments"]) => ({
    dt: f.dt,
    registry: f.registry,
    details: f.details,
    meetings: f.service,
    payments,
    cancelling: f.cancelling,
    notify: async (n: (typeof f.notices)[number]) => {
      f.notices.push(n);
    },
    mail: f.mail,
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

  test("a visit from last week cannot be refunded, although deltat has forgotten it", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const { bookingId } = await f.paid(payments);
    f.clock.now = T + 7 * 24 * 60 * MIN;
    f.state.cancelled.push(bookingId);
    expect((await cancelMyBooking(mine(f, payments), ANNA, bookingId)).ok).toBe(false);
    await payments.settleAll();
    expect((await f.books()).charged).toBe(1);
  });

  test("a refund the bank turned back is started again", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const { bookingId } = await f.paid(payments);
    await cancelMyBooking(mine(f, payments), ANNA, bookingId);
    await payments.settleAll();
    f.cards.cards.forEach((card) => (card.refunded = false));
    await payments.recheckRefunds();
    expect(await f.books()).toEqual(NOTHING);
  });

  test("the owner cancels one booking: only that one is refunded", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const first = await f.paid(payments);
    await f.paid(payments, ANNA, T + 120 * MIN);
    const deps = { dt: f.dt, registry: f.registry, details: f.details, payments, cancelling: f.cancelling, meetings: f.service, mail: f.mail };
    expect((await cancelOwnedBooking(deps, { id: "court", owner: OWNER, bookingId: first.bookingId })).ok).toBe(false);
    expect((await cancelOwnedBooking(deps, { id: "court", owner: BEN, bookingId: first.bookingId })).ok).toBe(true);
    await payments.settleAll();
    expect(await f.books()).toEqual(ONE_SALE);
  });

  test("the owner deletes the calendar: everyone still ahead gets the money back, a past visit stays paid", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    f.mail.signedIn(ANNA, "anna@example.com");
    await f.paid(payments);
    await f.paid(payments, ANNA, T + 120 * MIN);
    f.clock.now = T + 90 * MIN;
    const deps = { dt: f.dt, registry: f.registry, payments, details: f.details, mail: f.mail, now: () => f.clock.now };
    expect((await deleteOwnedCalendar(deps, { id: "court", owner: OWNER })).ok).toBe(false);
    expect((await deleteOwnedCalendar(deps, { id: "court", owner: BEN })).ok).toBe(true);
    await payments.settleAll();
    expect((await f.books()).charged).toBe(1);
    // In the fake deltat the booking outlives its calendar. Here it goes, as it does in the real one.
    const [ahead] = (await f.dt.bookings.get("court")).filter((b) => b.start > f.clock.now);
    if (ahead) await f.dt.bookings.cancel(ahead.id);
    await f.mail.run();
    expect(f.mailed.filter((m) => m.calendarFile.method === "CANCEL").map((m) => [m.to, m.text.includes("goes back to your card")])).toEqual([["anna@example.com", true]]);
  });
});

describe("the server dies", () => {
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
      await cancelOwnedBooking({ dt: f.dt, registry: f.registry, details: f.details, payments, cancelling: f.cancelling, meetings: f.service, mail: f.mail }, { id: "court", owner: BEN, bookingId });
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
    f.sellers.save({ owner: BEN, accountId: SELLER, status: "new" });
    expect(payments.takesPayment("court")).toBe(false);
    f.cards.state.sellersReady.delete(SELLER);
    expect(await payments.sellerState(BEN)).toBe("unfinished");
    f.cards.state.sellersReady.add(SELLER);
    expect(await payments.sellerState(BEN)).toBe("ready");
    expect(payments.takesPayment("court")).toBe(true);
    f.registry.updateOwned("court", BEN, { priceCents: null });
    expect(payments.takesPayment("court")).toBe(false);
  });

  test("while Stripe has paused the owner a paid time is not given away, and it sells again by itself", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const holdId = await f.hold(payments);
    f.cards.state.sellersReady.delete(SELLER);
    expect(await payments.sellerState(BEN)).toBe("paused");
    expect((await f.bookFree(payments, holdId)).ok).toBe(false);
    expect((await f.start(payments, holdId)).ok).toBe(false);
    expect(await f.books()).toEqual(NOTHING);
    f.cards.state.sellersReady.add(SELLER);
    expect((await f.start(payments, holdId)).ok).toBe(true);
  });

  test("Stripe turning an owner off mid-payment does not strand the money", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const { bookingId } = await f.paid(payments);
    f.sellers.save({ owner: BEN, accountId: SELLER, status: "paused" });
    await payments.refundBooking({ id: bookingId });
    await payments.settleAll();
    expect(await f.books()).toEqual(NOTHING);
  });
});

describe("what is on the disk", () => {
  test("one purchase this version cannot read stops the start, or a cancel would keep the money", async () => {
    const f = setupPurchases();
    await f.paid(f.server().payments);
    const [good] = rowsOnDisk(f.purchasesPath);
    const newer = { ...(good as object), id: "x", state: { kind: "from_a_newer_version" } };
    // In the file of an older version, which is left as it is, and in the database.
    const path = tmpPath(`purchases_${crypto.randomUUID()}`);
    writeFileSync(path, JSON.stringify({ rows: [good, newer] }));
    expect(() => openPurchaseStore(path)).toThrow("cannot be read");
    expect(readFileSync(path, "utf-8")).toContain("from_a_newer_version");
    putOnDisk(f.purchasesPath, "x", newer);
    expect(() => openPurchaseStore(f.purchasesPath)).toThrow("cannot be read");
  });

  test("while the disk refuses writes nothing can be paid, so a restart forgets no charge", async () => {
    const f = setupPurchases();
    const { payments, purchases } = f.server();
    const holdId = await f.hold(payments);
    await withFullDisk(f.purchasesPath, async () => {
      for (const _ of [1, 2]) expect(await f.start(payments, holdId)).toEqual({ ok: false, error: expect.stringContaining("Nothing was charged") });
      expect(purchases.get(holdId)).toBeUndefined();
      expect(f.cards.checkouts.size).toBe(0);
    });
    expect((await f.start(payments, holdId)).ok).toBe(true);
  });

  test("a damaged list of owners stops the start, or paid calendars would be free", () => {
    const path = tmpPath(`damaged_sellers_${crypto.randomUUID()}`);
    writeFileSync(path, "{ half a file");
    expect(() => openSellerAccountStore(path)).toThrow();
  });
});
