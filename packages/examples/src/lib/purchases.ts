import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { StoredAnswers } from "./booking-questions";
import { StoredCancelRule } from "./booking-rules";
import { HeldTogether } from "./open-holds";

/**
 * Every paid booking and how far it got. deltat never learns about money (PAY-05), so this is the only
 * record that connects a payment with a booking. purchase-service.ts writes a row before each step, so
 * after a crash the same purchase runs on from where it stopped.
 *
 * One file, one process, like the registry beside it.
 */

const Purchase = z.object({
  /** The id of the hold it pays for: one hold is one purchase, however often someone presses Pay. */
  id: z.string(),
  calendarId: z.string(),
  start: z.number(),
  end: z.number(),
  /** What is paid for and booked along with it. Not in rows from before several could be booked together. */
  more: z.array(HeldTogether).default([]),
  holdExpiresAt: z.number(),
  /** The account (`iss#sub`) that pays and will own the booking. */
  account: z.string(),
  /** The Stripe account of the calendar's owner. The money goes there directly, never through us (PAY-04). */
  seller: z.string(),
  /** Fixed when the purchase starts, so a price change cannot reach someone who is already paying. */
  amountCents: z.number().int().positive(),
  currency: z.string(),
  /** The booking's label in deltat, chosen up front: it is how a booking is found again after a crash. */
  label: z.string(),
  /** Who books, until booking-details has it. Null from then on, so an erase there is a real erase. */
  booker: z.object({ name: z.string(), email: z.string().nullable(), answers: StoredAnswers.default([]) }).nullable(),
  /** Until when the booking can be cancelled, as it was shown when the time was held. */
  cancel: StoredCancelRule.catch({ kind: "always" }).default({ kind: "always" }),
  /** What Stripe shows, and where it sends the person back to. Kept, because a repeated request must be word for word the same. */
  page: z.object({ title: z.string(), when: z.string(), returnUrl: z.string() }),
  createdAt: z.number(),
  state: z.discriminatedUnion("kind", [
    /** Auto-pay: the amount is being reserved on the saved card. If that is refused, they pay at Stripe. */
    z.object({ kind: z.literal("reserving"), customerId: z.string(), cardId: z.string() }),
    /** Waiting for the person at Stripe, once there is a page for it. */
    z.object({ kind: z.literal("paying"), checkout: z.object({ id: z.string(), url: z.string() }).nullable() }),
    /** The card is good for the amount and nothing is charged. */
    z.object({ kind: z.literal("authorized"), paymentId: z.string() }),
    /** deltat has the booking; the charge is next. */
    z.object({ kind: z.literal("booked"), paymentId: z.string(), bookingId: z.string() }),
    z.object({ kind: z.literal("paid"), paymentId: z.string(), bookingId: z.string() }),
    /** Someone cancelled: the booking goes first, then the money goes back. */
    z.object({ kind: z.literal("cancelling"), paymentId: z.string(), bookingId: z.string() }),
    z.object({ kind: z.literal("refunded"), paymentId: z.string(), bookingId: z.string() }),
    /** It ended without a charge: nobody paid in time, the time was gone, or the bank refused the charge. */
    z.object({ kind: z.literal("void"), why: z.enum(["unpaid", "taken", "refused"]) }),
  ]),
});
export type Purchase = Readonly<z.infer<typeof Purchase>>;

export interface PurchaseStore {
  get(id: string): Purchase | undefined;
  /** By its label too: deltat shows a new booking a moment before the purchase knows the booking's id. */
  forBooking(booking: { id: string; label?: string | null }): Purchase | undefined;
  forCalendar(calendarId: string): Purchase[];
  forAccount(account: string): Purchase[];
  /** Everything that still has a step to run. */
  unfinished(): Purchase[];
  refundedSince(createdAt: number): Purchase[];
  save(purchase: Purchase): Purchase;
}

/** A purchase that ended without a charge is of no use to anyone after a day. */
const KEEP_VOID_MS = 86_400_000;

const FINISHED: readonly Purchase["state"]["kind"][] = ["paid", "refunded", "void"];

/**
 * A file that cannot be read throws, and one row this version does not know is enough. Read as empty, it
 * would let people cancel without getting their money back.
 */
function load(path: string): Purchase[] {
  if (!existsSync(path)) return [];
  return z.object({ rows: z.array(Purchase) }).parse(JSON.parse(readFileSync(path, "utf-8"))).rows;
}

export function openPurchaseStore(path: string, opts?: { now?: () => number }): PurchaseStore {
  const now = opts?.now ?? Date.now;
  const kept = { rows: new Map(load(path).map((p) => [p.id, p])) };
  const where = (matches: (p: Purchase) => boolean): Purchase[] => [...kept.rows.values()].filter(matches);

  // On the disk before the next step runs, and by rename, so a crash leaves the old file or the new one.
  const write = (rows: Purchase[]): void => {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    const file = openSync(tmp, "w");
    try {
      writeFileSync(file, JSON.stringify({ rows }));
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(tmp, path);
  };

  return {
    get: (id) => kept.rows.get(id),
    forBooking: ({ id, label }) =>
      where(
        (p) =>
          ("bookingId" in p.state && (p.state.bookingId === id || p.more.some((m) => m.bookingId === id))) ||
          (typeof label === "string" && p.label === label)
      )[0],
    forCalendar: (calendarId) => where((p) => p.calendarId === calendarId || p.more.some((m) => m.calendarId === calendarId)),
    forAccount: (account) => where((p) => p.account === account),
    unfinished: () => where((p) => !FINISHED.includes(p.state.kind)),
    refundedSince: (since) => where((p) => p.state.kind === "refunded" && p.createdAt >= since),
    save(purchase) {
      const next = new Map(
        where((p) => p.state.kind !== "void" || p.createdAt >= now() - KEEP_VOID_MS).map((p) => [p.id, p])
      ).set(purchase.id, purchase);
      // The disk first: a purchase that only memory knows would be charged, and forgotten by a restart.
      write([...next.values()]);
      kept.rows = next;
      return purchase;
    },
  };
}
