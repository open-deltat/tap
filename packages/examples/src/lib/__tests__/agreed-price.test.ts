import { expect, test } from "bun:test";
import { priceToAsk } from "../agreed-price";
import { holdTogether } from "../bookable-service";
import { ANNA, BEN, MIN, T } from "./meeting-fixtures";
import { PRICE, setupPurchases } from "./purchase-fixtures";

async function holding(...seats: string[]) {
  const f = setupPurchases();
  const held = await holdTogether({ ...f, payments: { takesPayment: () => false } }, seats, T, T + 60 * MIN, ANNA);
  if (!held.ok) throw new Error(held.error);
  const costs = (change: { priceCents?: number | null; currency?: string }) => f.registry.updateOwned("cinema", BEN, change);
  return { costs, ask: (amountCents: number, currency = "EUR") => priceToAsk(f, held.value.holdId, { amountCents, currency }) };
}

test("a price raised while somebody types their name is asked about, for everything they hold together", async () => {
  const { costs, ask } = await holding("seat1", "seat2");
  expect(ask(2 * PRICE)).toBeNull();
  costs({ priceCents: PRICE + 300 });
  expect(ask(2 * PRICE)).toEqual({ amountCents: 2 * PRICE + 600, currency: "EUR" });
  // After the yes to the new price it is booked, unless it went up once more.
  expect(ask(2 * PRICE + 600)).toBeNull();
  costs({ priceCents: PRICE + 301 });
  expect(ask(2 * PRICE + 600)).toEqual({ amountCents: 2 * PRICE + 602, currency: "EUR" });
});

test("a lower price, or none any more, needs no second yes, and one table's own price does not move with the others", async () => {
  const { costs, ask } = await holding("seat1", "seat12");
  costs({ priceCents: PRICE - 1 });
  expect(ask(PRICE + 3_000)).toBeNull();
  costs({ priceCents: null });
  expect(ask(PRICE + 3_000)).toBeNull();
  expect(ask(2_999)).toEqual({ amountCents: 3_000, currency: "EUR" });
});

test("the same number in another currency is another price", async () => {
  const { ask } = await holding("seat1");
  expect(ask(PRICE, "JPY")).toEqual({ amountCents: PRICE, currency: "EUR" });
});

test("a hold that is gone is for the booking to refuse", () => {
  const f = setupPurchases();
  expect(priceToAsk(f, "gone", { amountCents: 0, currency: "EUR" })).toBeNull();
});
