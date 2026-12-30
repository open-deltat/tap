import { expect, test } from "bun:test";
import { createDirectBookings } from "../direct-booking";
import { createHoldBudget } from "../hold-budget";
import { ANNA, BEN, T } from "./meeting-fixtures";
import { PRICE, setupPurchases } from "./purchase-fixtures";

// An agent booking for its person where the owner takes cards. The free side is in mcp-endpoint.test.ts.

const anna = { account: ANNA, address: "192.0.2.1" };

function setup(bookingBase: string | null = "https://tap.test") {
  const f = setupPurchases();
  const { payments } = f.server();
  const direct = createDirectBookings({
    dt: f.dt,
    registry: f.registry,
    openHolds: f.openHolds,
    requests: f.requests,
    details: f.details,
    payments,
    meetings: f.service,
    cancelling: f.cancelling,
    notify: async () => {},
    mail: f.mail,
    holdBudget: createHoldBudget({ anybodySignsUp: () => false }),
    bookingBase,
    now: () => f.clock.now,
  });
  const hold = async () => {
    const held = await direct.hold(anna, { calendarId: "cinema", names: ["SEAT1", "seat2"], start: T, agreedCents: 2 * PRICE });
    if (!held.ok) throw new Error(held.error);
    return held.value;
  };
  return { ...f, payments, direct, hold };
}

test("paid by card: one link for the sum, booked when it is paid, and cancelling pays it back", async () => {
  const { cards, direct, hold, payments, books } = setup();
  const held = await hold();
  expect(held).toMatchObject({ totalCents: 2 * PRICE, paidByCard: true });
  const toPay = await direct.book(ANNA, { holdId: held.holdId, name: "Anna", email: null, agreedCents: 2 * PRICE });
  if (!toPay.ok || toPay.value.kind !== "to_pay") throw new Error(JSON.stringify(toPay));
  expect(await books()).toMatchObject({ bookings: 0 });
  expect(await direct.list(ANNA)).toEqual({ ok: true, value: [] });

  cards.pay(toPay.value.url);
  await payments.settleAll();
  const mine = await direct.list(ANNA);
  if (!mine.ok) throw new Error(mine.error);
  expect(mine.value).toMatchObject([{ paid: { amountCents: 2 * PRICE } }]);
  await direct.cancel(ANNA, mine.value[0]?.id ?? "");
  await payments.settleAll();
  expect(await books()).toEqual({ charged: 0, reserved: 0, bookings: 0 });
});

test("somebody else's hold is not paid for or booked, and a server without an address takes no payment", async () => {
  const other = setup();
  const { holdId } = await other.hold();
  expect((await other.direct.book(BEN, { holdId, name: "Ben", email: null, agreedCents: 2 * PRICE })).ok).toBe(false);
  const nowhere = setup(null);
  expect((await nowhere.direct.book(ANNA, { holdId: (await nowhere.hold()).holdId, name: "Anna", email: null, agreedCents: 2 * PRICE })).ok).toBe(false);
  expect(await nowhere.books()).toEqual({ charged: 0, reserved: 0, bookings: 0 });
});

test("a price is agreed for all the seats together: more is refused before the hold and before paying, less is fine", async () => {
  const { direct, hold, registry, state } = setup();
  const seats = { calendarId: "cinema", names: ["seat1", "seat2"], start: T };
  // What one seat costs is not what two cost.
  expect(await direct.hold(anna, { ...seats, agreedCents: PRICE })).toMatchObject({ ok: false, error: expect.stringContaining(`expected_price_cents ${2 * PRICE}`) });
  expect(state.placed).toEqual([]);

  const { holdId } = await hold();
  registry.updateOwned("cinema", BEN, { priceCents: PRICE + 250 });
  const book = (agreedCents: number) => direct.book(ANNA, { holdId, name: "Anna", email: null, agreedCents });
  expect(await book(2 * PRICE)).toMatchObject({ ok: false, error: expect.stringContaining("€45.00") });
  registry.updateOwned("cinema", BEN, { priceCents: PRICE - 250 });
  expect(await book(2 * PRICE)).toMatchObject({ ok: true, value: { kind: "to_pay" } });
});
