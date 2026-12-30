import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { AUTO_PAY_A_DAY_CENTS } from "../purchase-service";
import { ANNA, BEN, MIN, OWNER, T } from "./meeting-fixtures";
import { MANY_WRITES_MS, PAST_THE_HOLD_MS, PRICE, killer, setupPurchases } from "./purchase-fixtures";

setDefaultTimeout(MANY_WRITES_MS);

// Auto-pay charges only a card its owner saved and left switched on, only the price they clicked on,
// and only up to a day's limit. Everything else goes through Stripe's page.

const NOTHING = { charged: 0, reserved: 0, bookings: 0 };
const ONE_SALE = { charged: 1, reserved: 0, bookings: 1 };
const AGREED = { amountCents: PRICE, currency: "EUR" };

async function ready() {
  const f = setupPurchases();
  const server = f.server();
  await f.withAutoPay(server.autoPay);
  return { f, ...server };
}

describe("booking with auto-pay", () => {
  test("one click books and charges, without a card page", async () => {
    const { f, payments } = await ready();
    const holdId = await f.hold(payments);
    expect(await f.start(payments, holdId, ANNA, AGREED)).toEqual({ ok: true, value: { url: `https://tap.test/b/court/payment/${holdId}` } });
    expect(await payments.status(ANNA, holdId)).toEqual({ ok: true, value: { kind: "paid" } });
    expect(await f.books()).toEqual(ONE_SALE);
    expect(f.cards.checkouts.size).toBe(0);
  });

  test("the answer to the click got lost: clicking again finds the booking, and charges nothing more", async () => {
    const { f, payments } = await ready();
    const holdId = await f.hold(payments);
    const first = await f.start(payments, holdId, ANNA, AGREED);
    expect(await f.start(payments, holdId, ANNA, AGREED)).toEqual(first);
    expect((await f.start(payments, holdId, BEN, AGREED)).ok).toBe(false);
    expect(await f.books()).toEqual(ONE_SALE);
  });

  test("Stripe is down until the hold is over: it says nothing was paid, and cleans up when Stripe is back", async () => {
    const { f, payments } = await ready();
    const holdId = await f.hold(payments);
    f.cards.state.down = true;
    await f.start(payments, holdId, ANNA, AGREED);
    f.clock.now += PAST_THE_HOLD_MS;
    expect(await payments.status(ANNA, holdId)).toEqual({ ok: true, value: { kind: "not_charged", why: "unpaid" } });
    f.cards.state.down = false;
    f.state.commitFails = true;
    await payments.settleAll();
    expect(await f.books()).toEqual(NOTHING);
  });

  test("twenty clicks at once are one booking and one charge", async () => {
    const { f, payments } = await ready();
    const holdId = await f.hold(payments);
    await Promise.all(Array.from({ length: 20 }, () => f.start(payments, holdId, ANNA, AGREED)));
    expect(await f.books()).toEqual(ONE_SALE);
    expect(f.cards.cards.size).toBe(1);
  });

  test("the bank says no or wants a confirmation: they pay on Stripe's page instead", async () => {
    const { f, payments } = await ready();
    f.cards.state.savedCardRefused = true;
    const holdId = await f.hold(payments);
    const started = await f.start(payments, holdId, ANNA, AGREED);
    expect(started.ok && started.value.url).toStartWith("https://pay.test/");
    expect(await f.books()).toEqual(NOTHING);
    if (started.ok) f.cards.pay(started.value.url);
    await payments.settleAll();
    expect(await f.books()).toEqual(ONE_SALE);
  });

  test("Stripe does not answer: the payment's own page waits, and it finishes by itself", async () => {
    const { f, payments } = await ready();
    const holdId = await f.hold(payments);
    f.cards.state.down = true;
    expect(await f.start(payments, holdId, ANNA, AGREED)).toMatchObject({ ok: true, value: { url: `https://tap.test/b/court/payment/${holdId}` } });
    expect(await payments.status(ANNA, holdId)).toEqual({ ok: true, value: { kind: "working" } });
    f.cards.state.down = false;
    await payments.settleAll();
    expect(await f.books()).toEqual(ONE_SALE);
  });

  test("the time was taken meanwhile: nothing is charged and nothing stays reserved", async () => {
    const { f, payments } = await ready();
    const holdId = await f.hold(payments);
    f.state.commitFails = true;
    await f.start(payments, holdId, ANNA, AGREED);
    expect(await payments.status(ANNA, holdId)).toEqual({ ok: true, value: { kind: "not_charged", why: "taken" } });
    expect(await f.books()).toEqual(NOTHING);
  });

  test("the server dies at any step: charged exactly when booked, and nothing left reserved", async () => {
    let booked = 0;
    for (const when of ["before", "after"] as const) {
      for (let at = 1; ; at += 1) {
        const f = setupPurchases();
        await f.withAutoPay(f.server().autoPay);
        const kill = killer(at, when);
        const dying = f.server(kill).payments;
        const holdId = await f.hold(dying);
        await f.start(dying, holdId, ANNA, AGREED).catch(() => undefined);
        const { payments, purchases } = f.server();
        await payments.settleAll();
        f.clock.now += PAST_THE_HOLD_MS;
        await payments.settleAll();
        expect(purchases.unfinished()).toEqual([]);
        const { charged, reserved, bookings } = await f.books();
        expect({ at, when, charged, reserved }).toEqual({ at, when, charged: bookings, reserved: 0 });
        booked += bookings;
        if (!kill.died()) break;
      }
    }
    expect(booked).toBeGreaterThan(8);
  });
});

describe("what auto-pay never charges", () => {
  /** Where the click led: true when the person still has to type a card at Stripe. */
  const asksForCard = (started: Awaited<ReturnType<ReturnType<typeof setupPurchases>["start"]>>) =>
    started.ok && started.value.url.startsWith("https://pay.test/");

  test("a price nobody saw: the owner raised it just before the click", async () => {
    const { f, payments } = await ready();
    const holdId = await f.hold(payments);
    f.registry.updateOwned("court", BEN, { priceCents: 9_900 });
    expect(asksForCard(await f.start(payments, holdId, ANNA, AGREED))).toBe(true);
    expect(await f.books()).toEqual(NOTHING);
  });

  test("a click on a button that said they pay at Stripe", async () => {
    const { f, payments } = await ready();
    expect(asksForCard(await f.start(payments, await f.hold(payments)))).toBe(true);
  });

  test("someone else's saved card, and a card that is switched off or removed", async () => {
    const { f, payments, autoPay } = await ready();
    f.registry.register({ id: "court2", name: "Court 2", slotMinutes: 60, timezone: "UTC", owner: BEN, priceCents: PRICE, currency: "EUR" });
    expect(asksForCard(await f.start(payments, await f.hold(payments, OWNER), OWNER, AGREED))).toBe(true);
    await autoPay.turn(ANNA, false);
    expect(asksForCard(await f.start(payments, await f.hold(payments, ANNA, T + 60 * MIN), ANNA, AGREED))).toBe(true);
    await autoPay.turn(ANNA, true);
    await autoPay.remove(ANNA);
    expect(asksForCard(await f.start(payments, await f.hold(payments, ANNA, T + 120 * MIN), ANNA, AGREED))).toBe(true);
    expect((await f.books()).charged).toBe(0);
  });

  test("more than the day's limit, also when two bookings are paid at the same moment", async () => {
    const { f, payments } = await ready();
    const price = AUTO_PAY_A_DAY_CENTS * 0.6;
    f.registry.updateOwned("court", BEN, { priceCents: price });
    const agreed = { amountCents: price, currency: "EUR" };
    const holds = [await f.hold(payments), await f.hold(payments, ANNA, T + 60 * MIN)];
    const clicks = await Promise.all(holds.map((h) => f.start(payments, h, ANNA, agreed)));
    expect(clicks.filter(asksForCard)).toHaveLength(1);
    expect((await f.books()).charged).toBe(1);
  });
});

describe("the saved card", () => {
  test("saving one switches auto-pay on; off and on again keeps it; removing takes it away at Stripe too", async () => {
    const f = setupPurchases();
    const { autoPay } = f.server();
    expect(await autoPay.state(ANNA)).toEqual({ kind: "none" });
    expect(await f.withAutoPay(autoPay)).toEqual({ kind: "saved", card: "Visa •••• 4242", on: true });
    await autoPay.turn(ANNA, false);
    expect(autoPay.cardFor(ANNA)).toBeNull();
    expect(await f.server().autoPay.state(ANNA)).toEqual({ kind: "saved", card: "Visa •••• 4242", on: false });
    await autoPay.remove(ANNA);
    expect(await autoPay.state(ANNA)).toEqual({ kind: "none" });
    expect(f.cards.savedCards.size).toBe(0);
  });

  test("leaving Stripe's page without a card changes nothing", async () => {
    const f = setupPurchases();
    const { autoPay } = f.server();
    await autoPay.setUp(ANNA, "https://tap.test/dashboard/bookings");
    expect(await autoPay.state(ANNA)).toEqual({ kind: "none" });
    expect(autoPay.cardFor(ANNA)).toBeNull();
  });

  test("a new card replaces the old one, which Stripe forgets", async () => {
    const { f, autoPay } = await ready();
    expect(await f.withAutoPay(autoPay, ANNA, "4444")).toEqual({ kind: "saved", card: "Visa •••• 4444", on: true });
    expect([...f.cards.savedCards.keys()]).toHaveLength(1);
  });

  test("Stripe is down while the card is removed: it is off at once, and removing again works", async () => {
    const { f, autoPay } = await ready();
    f.cards.state.down = true;
    expect((await autoPay.remove(ANNA)).ok).toBe(false);
    expect(autoPay.cardFor(ANNA)).toBeNull();
    f.cards.state.down = false;
    expect((await autoPay.remove(ANNA)).ok).toBe(true);
    expect(f.cards.savedCards.size).toBe(0);
  });
});
