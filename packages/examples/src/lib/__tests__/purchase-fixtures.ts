import { setDefaultTimeout } from "bun:test";
import { createAutoPay, type AutoPay } from "../auto-pay";
import type { CardPayments, CardSetupState } from "../card-payments";
import { PAID_HOLD_TTL_MS, commitHold, holdSlot, holdTogether } from "../bookable-service";
import { createPurchases, type PurchaseDeps, type Purchases } from "../purchase-service";
import { openPurchaseStore } from "../purchases";
import { openSavedCardStore } from "../saved-cards";
import { openSellerAccountStore } from "../seller-accounts";
import { ANNA, BEN, MIN, T, setupMeetings, tmpPath } from "./meeting-fixtures";

// Shared by the payment tests: a calendar that costs 20 euros and whose owner takes cards, a card
// provider in memory that behaves like Stripe, and a server that can be killed at any step.

// Killed at every step means hundreds of writes that each wait for the disk, and a disk can be busy.
setDefaultTimeout(20_000);

export const PRICE = 2_000;
export const SELLER = "acct_owner";
/** The seats of "cinema", twelve, so one account may hold three at a time. */
export const SEATS: readonly string[] = Array.from({ length: 12 }, (_, i) => `seat${i + 1}`);
/** Holds are timed by the wall clock, which runs on while a test's own clock stands still. A slow computer gets a minute of that. */
export const PAST_THE_HOLD_MS = PAID_HOLD_TTL_MS + MIN;

type Card = { seller: string; amountCents: number; status: "reserved" | "charged" | "released"; refunded: boolean };

/** Stripe, as far as a purchase sees it. `pay` is the person typing a card on Stripe's page. */
export function fakeCards() {
  const checkouts = new Map<string, { seller: string; amountCents: number; status: "open" | "paid" | "closed"; paymentId: string }>();
  const cards = new Map<string, Card>();
  const setups = new Map<string, { customerId: string; seen: CardSetupState }>();
  /** Card id to the customer it belongs to. */
  const savedCards = new Map<string, string>();
  const state = {
    /** The bank declines a saved card, or wants the person to confirm. */
    savedCardRefused: false,
    /** The bank refuses the charge although it reserved the amount. */
    chargeRefused: false,
    /** Nothing at the provider answers. */
    down: false,
    sellersReady: new Set([SELLER]),
  };
  const reach = async () => {
    await Bun.sleep(0);
    if (state.down) throw new Error("the card provider did not answer");
  };
  const owned = <T extends { seller: string }>(found: T | undefined, seller: string): T => {
    if (!found || found.seller !== seller) throw new Error("no such object on this account");
    return found;
  };
  const read: CardPayments["readCheckout"] = async (seller, id) => {
    await reach();
    const c = owned(checkouts.get(id), seller);
    if (c.status === "open") return { kind: "open" };
    return c.status === "paid" ? { kind: "authorized", paymentId: c.paymentId } : { kind: "closed" };
  };
  const api: CardPayments = {
    async openCheckout(p) {
      await reach();
      // The same purchase gets the same page again, as Stripe's idempotency key does it.
      const id = `cs_${p.id}`;
      if (!checkouts.has(id)) checkouts.set(id, { seller: p.seller, amountCents: p.amountCents, status: "open", paymentId: `pi_${p.id}` });
      return { id, url: `https://pay.test/${id}` };
    },
    async createPayer(ref) {
      await reach();
      return `cus_${ref}`;
    },
    async openCardSetup(customerId) {
      await reach();
      const setupId = `seti_${setups.size}`;
      setups.set(setupId, { customerId, seen: { kind: "open" } });
      return { setupId, url: `https://save.test/${setupId}` };
    },
    async readCardSetup(setupId) {
      await reach();
      return setups.get(setupId)?.seen ?? { kind: "closed" };
    },
    async forgetCard(cardId) {
      await reach();
      savedCards.delete(cardId);
    },
    async reserve(p, { customerId, cardId }) {
      await reach();
      // The same purchase gets the same answer again, as Stripe's idempotency key does it.
      const id = `pi_auto_${p.id}`;
      if (cards.has(id)) return { paymentId: id };
      if (state.savedCardRefused || savedCards.get(cardId) !== customerId) return null;
      cards.set(id, { seller: p.seller, amountCents: p.amountCents, status: "reserved", refunded: false });
      return { paymentId: id };
    },
    readCheckout: read,
    async closeCheckout(seller, id) {
      await reach();
      const c = owned(checkouts.get(id), seller);
      if (c.status === "open") c.status = "closed";
      return read(seller, id);
    },
    async charge(seller, id) {
      await reach();
      const card = owned(cards.get(id), seller);
      if (card.status === "reserved") card.status = state.chargeRefused ? "released" : "charged";
      return card.status === "charged";
    },
    async giveBack(seller, id) {
      await reach();
      const card = owned(cards.get(id), seller);
      if (card.status === "charged") card.refunded = true;
      else card.status = "released";
    },
    async createSeller() {
      await reach();
      return SELLER;
    },
    async onboardingUrl(seller) {
      await reach();
      return `https://connect.test/${seller}`;
    },
    async canCharge(seller) {
      await reach();
      return state.sellersReady.has(seller);
    },
  };
  /** False when the page is no longer open. */
  const pay = (url: string): boolean => {
    const c = checkouts.get(url.replace("https://pay.test/", ""));
    if (c?.status !== "open") return false;
    c.status = "paid";
    cards.set(c.paymentId, { seller: c.seller, amountCents: c.amountCents, status: "reserved", refunded: false });
    return true;
  };
  /** The person types a card on the page for saving one. */
  const saveCard = (url: string, last4 = "4242"): void => {
    const setup = setups.get(url.replace("https://save.test/", ""));
    if (setup?.seen.kind !== "open") throw new Error("that page is closed");
    const id = `pm_${savedCards.size}_${last4}`;
    savedCards.set(id, setup.customerId);
    setup.seen = { kind: "saved", card: { id, label: `Visa •••• ${last4}` } };
  };
  return { api, cards, checkouts, savedCards, state, pay, saveCard };
}

/** Kills the server at one step: nothing it does afterwards reaches the disk, deltat or the provider. */
export function killer(at: number, when: "before" | "after") {
  let steps = 0;
  let dead = false;
  const died = () => new Error("the server is gone");
  const guard = <A extends unknown[], R>(run: (...args: A) => R) =>
    (...args: A): R => {
      if (dead) throw died();
      steps += 1;
      if (steps !== at) return run(...args);
      dead = true;
      if (when === "before") throw died();
      const result = run(...args);
      if (result instanceof Promise) {
        return result.then(() => {
          throw died();
        }) as R;
      }
      throw died();
    };
  return { guard, died: () => dead };
}

/** Every point where the server can die, until a run survives. Then the restarted server settles what is left. */
export async function dieEverywhere(run: (f: ReturnType<typeof setupPurchases>, kill: ReturnType<typeof killer>) => Promise<void>) {
  const ends: { at: number; when: string; books: Awaited<ReturnType<ReturnType<typeof setupPurchases>["books"]>> }[] = [];
  for (const when of ["before", "after"] as const) {
    for (let at = 1; ; at += 1) {
      const f = setupPurchases();
      const kill = killer(at, when);
      await run(f, kill).catch(() => undefined);
      const { payments, purchases } = f.server();
      await payments.settleAll();
      f.clock.now += PAST_THE_HOLD_MS;
      await payments.settleAll();
      if (purchases.unfinished().length > 0) throw new Error(`killed ${when} step ${at}: a purchase never finished`);
      ends.push({ at, when, books: await f.books() });
      if (!kill.died()) break;
    }
  }
  return ends;
}

export function setupPurchases() {
  const fixture = setupMeetings({ mode: "instant" });
  const { registry, clock, dt, details, openHolds, mail, state } = fixture;
  registry.register({ id: "court", name: "Court 1", slotMinutes: 60, timezone: "UTC", owner: BEN, priceCents: PRICE, currency: "EUR" });
  state.resources.set("court", { id: "court", parentId: null, name: "Court 1", capacity: 1, bufferAfter: null });
  registry.register({ id: "cinema", name: "Screen 1", slotMinutes: 60, timezone: "UTC", owner: BEN, priceCents: PRICE, currency: "EUR" });
  registry.updateOwned("cinema", BEN, {
    week: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((dow) => [dow, [{ start: "10:00", end: "22:00" }]])),
    floor: {
      width: 20,
      height: 4,
      marks: [],
      turnoverMinutes: 0,
      revision: 1,
      // The last one is dearer than the calendar, the one before it costs nothing.
      items: SEATS.map((id, i) => ({ id, name: id.toUpperCase(), people: 1, shape: "rect", x: i, y: 0, width: 1, height: 1, turn: 0, priceCents: i === 11 ? 3_000 : i === 10 ? 0 : null })),
    },
  });
  // Holds are timed by the wall clock and the fixtures by their own, so the clock starts at the wall's.
  clock.now = Date.now();
  const cards = fakeCards();
  const purchasesPath = tmpPath(`purchases_${crypto.randomUUID()}`);
  const savedCardsPath = tmpPath(`saved_cards_${crypto.randomUUID()}`);
  const sellers = openSellerAccountStore(tmpPath(`sellers_${crypto.randomUUID()}`));
  sellers.save({ owner: BEN, accountId: SELLER, status: "ready" });

  /** A server over what is on the disk now. Starting another one is a restart. */
  const server = (kill?: ReturnType<typeof killer>, odd?: Pick<PurchaseDeps, "dt" | "answerWithinMs">) => {
    const purchases = openPurchaseStore(purchasesPath, { now: () => clock.now });
    const guard = kill?.guard ?? (<A extends unknown[], R>(run: (...args: A) => R) => run);
    const autoPay = createAutoPay({ saved: openSavedCardStore(savedCardsPath), cards: cards.api });
    const deps: PurchaseDeps = {
      autoPay,
      dt: {
        ...dt,
        holds: { ...dt.holds, commit: guard(dt.holds.commit), commitMany: guard(dt.holds.commitMany) },
        bookings: { ...dt.bookings, cancel: guard(dt.bookings.cancel) },
      } as PurchaseDeps["dt"],
      registry,
      openHolds: { ...openHolds, close: guard(openHolds.close) },
      details: { ...details, put: guard(details.put), erase: guard(details.erase) },
      purchases: { ...purchases, save: guard(purchases.save) },
      sellers,
      mail: { ...mail, begin: guard(mail.begin) },
      cards: {
        ...cards.api,
        reserve: guard(cards.api.reserve),
        openCheckout: guard(cards.api.openCheckout),
        closeCheckout: guard(cards.api.closeCheckout),
        charge: guard(cards.api.charge),
        giveBack: guard(cards.api.giveBack),
      },
      now: () => clock.now,
      ...odd,
    };
    const payments = createPurchases(deps);
    /** How far a payment got, which is what most tests ask. */
    const status = async (account: string, id: string) => {
      const seen = await payments.view(account, id);
      return seen.ok ? { ok: true as const, value: seen.value.status } : seen;
    };
    return { payments: { ...payments, status }, purchases, autoPay };
  };
  /** Anna, or whoever, saved a card, which switches auto-pay on. */
  const withAutoPay = async (autoPay: AutoPay, account = ANNA, last4?: string) => {
    const setup = await autoPay.setUp(account, "https://tap.test/dashboard/bookings");
    if (!setup.ok) throw new Error(setup.error);
    cards.saveCard(setup.value.url, last4);
    return autoPay.state(account);
  };

  const hold = async (payments: Pick<Purchases, "takesPayment">, account = ANNA, start = T) => {
    const held = await holdSlot({ dt, registry, openHolds, details, payments }, "court", start, start + 60 * MIN, account);
    if (!held.ok) throw new Error(held.error);
    return held.value.holdId;
  };
  const start = (payments: Purchases, holdId: string, account = ANNA, agreed: Parameters<Purchases["start"]>[0]["agreed"] = null) =>
    payments.start({
      agreed,
      calendarId: "court",
      holdId,
      bookedBy: "Anna Example",
      email: "anna@example.com",
      account,
      returnUrl: `https://tap.test/b/court/payment/${holdId}`,
    });
  const bookFree = (payments: Purchases, holdId: string, account = ANNA) =>
    commitHold({ dt, registry, openHolds, details, payments, mail }, "court", holdId, "Anna Example", null, account);
  /** A paid booking, all the way through. */
  const paid = async (payments: ReturnType<typeof server>["payments"], account = ANNA, at = T) => {
    const holdId = await hold(payments, account, at);
    const started = await start(payments, holdId, account);
    if (!started.ok) throw new Error(started.error);
    cards.pay(started.value.url);
    const status = await payments.status(account, holdId);
    if (!status.ok || status.value.kind !== "paid") throw new Error(`not paid: ${JSON.stringify(status)}`);
    const booking = (await dt.bookings.get("court")).find((b) => b.start === at);
    if (!booking) throw new Error("paid without a booking");
    return { holdId, bookingId: booking.id };
  };

  /** Who is out of pocket right now, against what is booked. The two must agree once all is settled. */
  const books = async () => ({
    charged: [...cards.cards.values()].filter((c) => c.status === "charged" && !c.refunded).length,
    reserved: [...cards.cards.values()].filter((c) => c.status === "reserved").length,
    bookings: (await Promise.all(["court", ...SEATS].map((id) => dt.bookings.get(id)))).flat().length,
  });

  /** Seats of the cinema, held together. */
  const holdSeats = (payments: Pick<Purchases, "takesPayment">, ids: readonly string[], account: string | null = ANNA, at = T) =>
    holdTogether({ dt, registry, openHolds, details, payments }, ids, at, at + 60 * MIN, account);
  /** Paid for in one go, all the way through. */
  const paidSeats = async (payments: ReturnType<typeof server>["payments"], ids: readonly string[], account = ANNA) => {
    const held = await holdSeats(payments, ids, account);
    if (!held.ok) throw new Error(held.error);
    const { holdId } = held.value;
    const started = await payments.start({ agreed: null, calendarId: ids[0] ?? "", holdId, bookedBy: "Anna Example", email: null, account, returnUrl: "https://tap.test/pay" });
    if (!started.ok) throw new Error(started.error);
    cards.pay(started.value.url);
    return holdId;
  };

  return { ...fixture, holdSeats, paidSeats, cards, sellers, purchasesPath, server, withAutoPay, hold, start, bookFree, paid, books };
}
