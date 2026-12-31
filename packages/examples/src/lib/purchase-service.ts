import { createHash } from "node:crypto";
import type { AutoPay } from "./auto-pay";
import { written } from "./book-held";
import { NOT_ONE_SLOT, bookableHold, bookedInTurn, isOneSlot, type HoldDeps, type Outcome } from "./bookable-service";
import { calendarUid, type BookingDetailsStore } from "./booking-details";
import { CEILINGS, type CancelRule } from "./booking-rules";
import { createCalendarWrites } from "./calendar-writes";
import type { CardPayments, CheckoutState } from "./card-payments";
import { commitAndConfirm, isDefiniteRefusal, settleUnclearCommit } from "./commit-outcome";
import { aboutCalendars, tellOwner, type GuestNotes } from "./guest-mail";
import { describeSpan } from "./meeting-request-service";
import { nameTogether } from "./public-bookables";
import type { Purchase, PurchaseStore } from "./purchases";
import type { SellerAccount, SellerAccountStore } from "./seller-accounts";
import { within } from "./time-limit";

// Paying for a held time. In this order, always: the card is reserved, the hold becomes a booking,
// the card is charged (FED-07). So nobody is charged without a booking, and whoever loses the time
// while typing a card number only has a reservation released.
//
// Every step can run again. A purchase is moved on by the person's own page, and by `settleAll` every
// few seconds, which finishes what a closed tab, a lost reply or a restart left behind.

export interface PurchaseDeps extends HoldDeps {
  details: BookingDetailsStore;
  purchases: PurchaseStore;
  sellers: SellerAccountStore;
  autoPay: Pick<AutoPay, "cardFor">;
  /** Null when this server has no card provider set up. */
  cards: CardPayments | null;
  mail: GuestNotes;
  now: () => number;
  /** How long deltat may take to answer before a step counts as unclear and runs again. */
  answerWithinMs?: number;
}

export type PurchaseStatus =
  /** Not paid yet. The time is held until `until`, and `url` is where to pay. */
  | { readonly kind: "unpaid"; readonly url: string; readonly until: number }
  | { readonly kind: "working" }
  | { readonly kind: "paid" }
  | { readonly kind: "not_charged"; readonly why: "unpaid" | "taken" | "refused" }
  /** Cancelled. The money is on its way back. */
  | { readonly kind: "refunded" };

export type PurchaseView = Pick<Purchase, "start" | "end" | "amountCents" | "currency"> & {
  readonly title: string;
  readonly calendarUid: string;
  readonly status: PurchaseStatus;
  /** Until when they can cancel it by themselves and have the money back. */
  readonly cancel: CancelRule;
};

/** "paused": it worked before and Stripe stopped it, so nobody can book a paid time until that is solved. */
export type SellerState = "unavailable" | "none" | "unfinished" | "paused" | "ready";

export interface Purchases {
  /** Whether a time on this calendar is paid by card here, because its owner takes card payments. */
  takesPayment(calendarId: string): boolean;
  start(input: {
    calendarId: string;
    holdId: string;
    bookedBy: string;
    email: string | null;
    /** What they answered to the owner's questions, unchecked. */
    answers?: unknown;
    account: string;
    returnUrl: string;
    /** The price on an auto-pay button. Null when the person was told they pay at Stripe. */
    agreed: { amountCents: number; currency: string } | null;
  }): Promise<Outcome<{ url: string }>>;
  view(account: string, purchaseId: string): Promise<Outcome<PurchaseView>>;
  /** What was paid for a booking and would be refunded, and when it begins. Null if it was not paid for here. */
  paidFor(bookingId: string): { amountCents: number; currency: string; start: number } | null;
  /**
   * The booking is being cancelled. Once this resolves it will be gone and the money given back, even
   * if the server stops right then. So it is awaited before the booking is cancelled, never after.
   * "started" goes to one caller only, however many cancel at once.
   */
  refundBooking(booking: { id: string; label?: string | null }): Promise<"not_paid" | "started" | "under_way">;
  /** The same for everything still ahead on a calendar that is being deleted. */
  refundCalendar(calendarId: string): Promise<void>;
  settleAll(): Promise<void>;
  /** Refund again whatever a bank or an empty balance turned back after Stripe had accepted it. */
  recheckRefunds(): Promise<void>;
  sellerState(owner: string): Promise<SellerState>;
  /** Where the owner sets up card payments with Stripe. */
  connectSeller(owner: string, returnUrl: string): Promise<Outcome<{ url: string }>>;
}

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const NOT_STARTED = "The payment could not be started. Nothing was charged. Try again in a moment.";
/** Someone in a stolen session could book their own calendar. Past this, the card has to be typed at Stripe. */
export const AUTO_PAY_A_DAY_CENTS = 20_000;

/** Stripe takes 250 characters for what is sold. Ten seats with long names have more. */
const MAX_TITLE_LENGTH = 200;

/** As far ahead as anybody books, and Stripe gives up on a refund after 45 days. */
const RECHECK_REFUNDS_MS = (CEILINGS.daysAhead + 60) * 86_400_000;

export function createPurchases(deps: PurchaseDeps): Purchases {
  const { registry, purchases, sellers, autoPay, details, openHolds, now } = deps;
  // Purchases are settled one after the other, so one answer that never comes would stop every refund.
  const answered = <T>(answer: Promise<T>): Promise<T> => within(deps.answerWithinMs ?? 10_000, answer);
  const dt = {
    holds: {
      commit: (...args: Parameters<HoldDeps["dt"]["holds"]["commit"]>) => answered(deps.dt.holds.commit(...args)),
      commitMany: (...args: Parameters<HoldDeps["dt"]["holds"]["commitMany"]>) => answered(deps.dt.holds.commitMany(...args)),
      release: (id: string) => answered(deps.dt.holds.release(id)),
    },
    bookings: {
      get: (...args: Parameters<HoldDeps["dt"]["bookings"]["get"]>) => answered(deps.dt.bookings.get(...args)),
      cancel: (id: string) => answered(deps.dt.bookings.cancel(id)),
    },
  };
  // One step at a time for each purchase: the person's page and the timer often arrive together.
  const inTurn = createCalendarWrites();

  const provider = (): CardPayments => {
    if (!deps.cards) throw new Error("Card payments are not set up on this server.");
    return deps.cards;
  };
  const to = (p: Purchase, state: Purchase["state"], booker = p.booker): Purchase => purchases.save({ ...p, state, booker });

  /** Whoever is paid for times on this calendar, or null where booking is free or paid on the spot. */
  const sellerOf = (calendarId: string): SellerAccount | null => {
    const owner = registry.ownerOf(calendarId);
    const seller = owner === undefined ? undefined : sellers.get(owner);
    const record = registry.get(calendarId);
    return seller && seller.status !== "new" && record && !record.example && (record.priceCents ?? 0) > 0 ? seller : null;
  };

  /** Whether the money goes to whoever has the calendar now. All of a purchase is on one calendar. */
  const isStillSoldBy = ({ calendarId, seller }: Purchase): boolean => {
    const owner = registry.ownerOf(calendarId);
    return owner === undefined || sellers.get(owner)?.accountId === seller;
  };

  /** Ask Stripe whether cards can be charged for this owner now, and remember it. */
  const refreshSeller = async (seller: SellerAccount): Promise<SellerAccount> => {
    const can = deps.cards ? await deps.cards.canCharge(seller.accountId).catch(() => seller.status === "ready") : false;
    const status = can ? "ready" : seller.status === "new" ? "new" : "paused";
    const seen = { ...seller, status } as const;
    if (status !== seller.status) sellers.save(seen);
    return seen;
  };

  /** What this account paid or is paying for in the last 24 hours, whatever the way. */
  const spentToday = (account: string): number =>
    purchases
      .forAccount(account)
      .filter((p) => p.createdAt > now() - 86_400_000 && !["void", "cancelling", "refunded"].includes(p.state.kind))
      .reduce((sum, p) => sum + p.amountCents, 0);

  /** The booking this purchase already made, if an earlier run got that far and then stopped. */
  const alreadyBooked = async (p: Purchase): Promise<string | undefined> => {
    const bookings = await dt.bookings.get(p.calendarId, { start: p.start, end: p.end }).catch((err: unknown) => {
      if (isDefiniteRefusal(err)) return [];
      throw err;
    });
    return bookings.find((b) => b.label === p.label)?.id;
  };

  /** All of what was paid for in one go. A run that stops halfway is run again, and finds the rest. */
  const cancelInDeltat = async (p: Purchase, first: string): Promise<void> => {
    for (const bookingId of [first, ...p.more.map((m) => m.bookingId)]) {
      await dt.bookings.cancel(bookingId).catch((err: unknown) => {
        if (!isDefiniteRefusal(err)) throw err;
      });
      await details.erase({ bookingId });
    }
  };

  /** Run the one step a purchase is at. The same purchase back means it is waiting or finished. */
  async function step(p: Purchase): Promise<Purchase> {
    switch (p.state.kind) {
      case "reserving": {
        // Asked even when the hold has lapsed: an earlier try may have reserved the money, and only the
        // same request again finds out. The step after this one gives it back.
        const reserved = await provider().reserve(p, p.state);
        return to(p, reserved ? { kind: "authorized", paymentId: reserved.paymentId } : { kind: "paying", checkout: null });
      }
      case "paying": {
        const { checkout } = p.state;
        const lapsed = now() >= p.holdExpiresAt;
        if (checkout === null) {
          return lapsed
            ? to(p, { kind: "void", why: "unpaid" }, null)
            : to(p, { kind: "paying", checkout: await provider().openCheckout(p) });
        }
        const seen: CheckoutState = lapsed
          ? await provider().closeCheckout(p.seller, checkout.id)
          : await provider().readCheckout(p.seller, checkout.id);
        if (seen.kind === "authorized") return to(p, { kind: "authorized", paymentId: seen.paymentId });
        return seen.kind === "open" ? p : to(p, { kind: "void", why: "unpaid" }, null);
      }
      case "authorized": {
        const { paymentId } = p.state;
        const earlier = await alreadyBooked(p);
        // Somebody else's calendar by now (handover-service.ts): not sold in the name of the one before, so
        // the time is given back. While a card is reserved it does not change hands, so this stays true.
        const settle = isStillSoldBy(p) ? commitAndConfirm : settleUnclearCommit;
        const outcome = earlier
          ? ({ kind: "booked", bookingId: earlier } as const)
          : await settle(dt, { resourceId: p.calendarId, holdId: p.id, start: p.start, end: p.end, label: p.label, more: p.more });
        if (outcome.kind === "unknown") return p;
        // A refused hold may be one that an earlier, unanswered commit used up only just now.
        const bookingId = outcome.kind === "booked" ? outcome.bookingId : await alreadyBooked(p);
        if (bookingId) return to(p, { kind: "booked", paymentId, bookingId });
        openHolds.close(p.id);
        await provider().giveBack(p.seller, paymentId);
        return to(p, { kind: "void", why: "taken" }, null);
      }
      case "booked": {
        const { paymentId, bookingId } = p.state;
        // After the row that says "booked": a cancel finds its booking through these details, and by
        // then it finds the payment too.
        if (p.booker) {
          const { name, email, answers } = p.booker;
          const who = { account: p.account, name, email, note: null, answers, cancel: p.cancel, source: "web", createdAt: now(), holdId: p.id } as const;
          await details.putPaid(...[{ bookingId, calendarId: p.calendarId }, ...p.more].map((b) => ({ bookingId: b.bookingId, calendarId: b.calendarId, ...who })));
        }
        // Closed once it is written down whose booking it is, so that a limit per person never misses it.
        openHolds.close(p.id);
        if (await provider().charge(p.seller, paymentId)) {
          // Before "paid", which forgets the address. Run again after a crash, it is still one message.
          const { label, start, end } = p;
          const about = aboutCalendars(deps.registry, [p.calendarId, ...p.more.map((m) => m.calendarId)]);
          const { name, email } = p.booker ?? { name: "", email: null };
          deps.mail
            .begin({
              ...{ kind: "booked", label, start, end, ...about, title: p.page.title },
              guest: email === null ? null : { email, account: p.account, refunded: false },
              owner: tellOwner(deps.registry.ownerOf(p.calendarId), { account: p.account, name, email }),
            })
            .done();
          return to(p, { kind: "paid", paymentId, bookingId }, null);
        }
        await cancelInDeltat(p, bookingId);
        return to(p, { kind: "void", why: "refused" }, null);
      }
      case "cancelling": {
        const { paymentId, bookingId } = p.state;
        await cancelInDeltat(p, bookingId);
        await provider().giveBack(p.seller, paymentId);
        return to(p, { kind: "refunded", paymentId, bookingId }, null);
      }
      case "paid":
      case "refunded":
      case "void":
        return p;
    }
  }

  /** Move a purchase on as far as it goes right now. Throws where the next run has to try again. Its hold counts until then. */
  const advance = (id: string): Promise<Purchase | undefined> =>
    inTurn(id, () =>
      openHolds.whileBooking(id, async () => {
        let current = purchases.get(id);
        while (current) {
          const next: Purchase = await step(current);
          if (next === current) return current;
          current = next;
        }
        return undefined;
      })
    );

  /**
   * Only the mark, in turn because a step that is running would save over it. `settleAll` does the
   * rest. True when this call set it.
   */
  const markForRefund = ({ id }: Purchase): Promise<boolean> =>
    inTurn(id, async () => {
      const current = purchases.get(id);
      if (current?.state.kind !== "paid" && current?.state.kind !== "booked") return false;
      const { paymentId, bookingId } = current.state;
      to(current, { kind: "cancelling", paymentId, bookingId }, null);
      return true;
    });

  function statusOf(p: Purchase): PurchaseStatus {
    switch (p.state.kind) {
      case "paying":
        return p.state.checkout && now() < p.holdExpiresAt
          ? { kind: "unpaid", url: p.state.checkout.url, until: p.holdExpiresAt }
          : { kind: "working" };
      case "reserving":
        // Without the hold it can no longer become a booking, so whatever Stripe answers is given back.
        return now() < p.holdExpiresAt ? { kind: "working" } : { kind: "not_charged", why: "unpaid" };
      case "authorized":
      case "booked":
        return { kind: "working" };
      case "paid":
        return { kind: "paid" };
      case "cancelling":
      case "refunded":
        return { kind: "refunded" };
      case "void":
        return { kind: "not_charged", why: p.state.why };
    }
  }

  return {
    takesPayment: (calendarId) => sellerOf(calendarId) !== null,

    async start({ calendarId, holdId, bookedBy, email, answers, account, returnUrl, agreed }) {
      // One of several may cost nothing, so the seller is whoever sells any of them.
      const together = [calendarId, ...(openHolds.get(holdId)?.more ?? []).map((m) => m.calendarId)];
      const known = together.map(sellerOf).find((s) => s !== null) ?? null;
      const paidTo = known?.status === "paused" ? await refreshSeller(known) : known;

      // Pressed again after a lost answer: the hold may be booked and gone by now, so it is not asked.
      if (purchases.get(holdId)?.account !== account) {
        const checked = bookableHold(deps, calendarId, holdId, bookedBy, email, account, answers);
        if (!checked.ok) return checked;
        const { hold, told, records } = checked.value;
        const [record] = records;
        const amountCents = records.reduce((sum, r) => sum + (r.priceCents ?? 0), 0);
        if (paidTo === null || !record || amountCents === 0) return fail("This time is not paid by card here.");
        if (paidTo.status !== "ready") return fail("The owner cannot take card payments right now, so this time cannot be booked. Nothing was charged.");
        if (!isOneSlot(record, hold.start, hold.end)) return fail(NOT_ONE_SLOT);
        const { currency } = record;
        // Nobody sees the price again after an auto-pay click, so it has to be the one they clicked on.
        const seenThisPrice = agreed?.amountCents === amountCents && agreed.currency === currency;
        const begun = await bookedInTurn(deps, hold, async () => {
          // Pressed twice, the other press can have begun it while this one waited for its turn.
          if (purchases.get(holdId)) return { ok: true, value: null };
          const card = seenThisPrice && spentToday(account) + amountCents <= AUTO_PAY_A_DAY_CENTS ? autoPay.cardFor(account) : null;
          const purchase: Purchase = {
            id: holdId,
            calendarId,
            start: hold.start,
            end: hold.end,
            more: [...hold.more],
            holdExpiresAt: hold.expiresAt,
            account,
            seller: paidTo.accountId,
            amountCents,
            currency,
            label: hold.label,
            booker: { ...told, answers: [...told.answers] },
            cancel: hold.cancel,
            page: { title: nameTogether(registry, records.map((r) => r.id)).slice(0, MAX_TITLE_LENGTH), when: describeSpan(hold.start, hold.end, record.timezone), returnUrl },
            createdAt: now(),
            state: card ? { kind: "reserving", customerId: card.customerId, cardId: card.cardId } : { kind: "paying", checkout: null },
          };
          if (written("A payment", () => purchases.save(purchase)) === "not_written") return fail(NOT_STARTED);
          // After it is written down, or a hold that nobody can pay for would keep its place on the day.
          openHolds.markPaying(holdId);
          return { ok: true, value: null };
        });
        if (!begun.ok) return begun;
      }
      await advance(holdId).catch((err: unknown) => {
        console.error("A payment could not move on yet:", err instanceof Error ? err.message : "unknown error");
      });
      const state = purchases.get(holdId)?.state;
      if (state?.kind !== "paying") return { ok: true, value: { url: returnUrl } };
      return state.checkout ? { ok: true, value: { url: state.checkout.url } } : fail(NOT_STARTED);
    },

    async view(account, purchaseId) {
      const mine = purchases.get(purchaseId);
      if (!mine || mine.account !== account) return fail("There is no such payment on your account.");
      const moved = await advance(purchaseId).catch(() => undefined);
      const p = moved ?? purchases.get(purchaseId) ?? mine;
      const { start, end, amountCents, currency, cancel } = p;
      // Stripe did not answer, so they may just have paid: never ask them to pay again on a guess.
      const status: PurchaseStatus = !moved && p.state.kind === "paying" ? { kind: "working" } : statusOf(p);
      return { ok: true, value: { title: p.page.title, calendarUid: calendarUid(p), start, end, amountCents, currency, status, cancel } };
    },

    paidFor(bookingId) {
      const p = purchases.forBooking({ id: bookingId });
      if (p?.state.kind !== "paid" && p?.state.kind !== "booked") return null;
      return { amountCents: p.amountCents, currency: p.currency, start: p.start };
    },

    async refundBooking(booking) {
      const p = purchases.forBooking(booking);
      if (!p) return "not_paid";
      return (await markForRefund(p)) ? "started" : "under_way";
    },

    async refundCalendar(calendarId) {
      await Promise.all(purchases.forCalendar(calendarId).filter((p) => p.start > now()).map(markForRefund));
    },

    async settleAll() {
      for (const { id } of purchases.unfinished()) {
        await advance(id).catch((err: unknown) => {
          console.warn(`Purchase ${id} could not move on yet:`, err instanceof Error ? err.message : "unknown error");
        });
      }
    },

    async recheckRefunds() {
      for (const p of purchases.refundedSince(now() - RECHECK_REFUNDS_MS)) {
        const { state } = p;
        if (state.kind !== "refunded") continue;
        // Does nothing where the refund stands, and starts a new one where it failed.
        await provider()
          .giveBack(p.seller, state.paymentId)
          .catch((err: unknown) => {
            console.warn(`The refund of purchase ${p.id} could not be checked:`, err instanceof Error ? err.message : "unknown error");
          });
      }
    },

    async sellerState(owner) {
      if (!deps.cards) return "unavailable";
      const seller = sellers.get(owner);
      if (!seller) return "none";
      const { status } = await refreshSeller(seller);
      return status === "new" ? "unfinished" : status;
    },

    async connectSeller(owner, returnUrl) {
      if (!deps.cards) return fail("Card payments are not set up on this server.");
      try {
        const known = sellers.get(owner);
        // Stripe sees a reference that names nobody. It is the same each time, so two clicks make one account.
        const accountId = known?.accountId ?? (await deps.cards.createSeller(createHash("sha256").update(owner).digest("hex")));
        if (!known) sellers.save({ owner, accountId, status: "new" });
        return { ok: true, value: { url: await deps.cards.onboardingUrl(accountId, returnUrl) } };
      } catch (err) {
        console.error("Stripe setup for a calendar owner could not be started:", err instanceof Error ? err.message : "unknown error");
        return fail("Stripe could not be reached. Try again in a moment.");
      }
    },
  };
}
