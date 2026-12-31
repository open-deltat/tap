import { z } from "zod";
import { StoredAnswers } from "./booking-questions";
import { StoredCancelRule } from "./booking-rules";
import { listFile } from "./move-files";
import { HeldTogether } from "./open-holds";
import { readStrictly, sharedRows } from "./shared-rows";

/**
 * Every paid booking and how far it got. deltat never learns about money (PAY-05), so this is the only
 * record that connects a payment with a booking. purchase-service.ts writes a row before each step, so
 * after a crash the same purchase runs on from where it stopped.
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
 * One row this version does not know is enough to stop. Without it, somebody could cancel and not get
 * their money back.
 */
export const purchasesFile = listFile("rows", "id", { strict: Purchase });

export function openPurchaseStore(
  path: string,
  opts?: {
    now?: () => number;
    /** Maps a stored account to the one id its person has now (auth-config.ts canonicalPrincipalId). */
    canonicalAccount?: (account: string) => string;
  }
): PurchaseStore {
  const now = opts?.now ?? Date.now;
  const canonicalAccount = opts?.canonicalAccount ?? ((account) => account);
  const read = (row: unknown): Purchase => {
    const purchase = readStrictly(path, Purchase, row);
    return { ...purchase, account: canonicalAccount(purchase.account) };
  };
  const kept = sharedRows(path, purchasesFile, (rows) => new Map(rows.map(([id, row]) => [id, read(row)])));
  const where = (matches: (p: Purchase) => boolean): Purchase[] => [...kept.now().values()].filter(matches);
  kept.now();

  return {
    get: (id) => kept.now().get(id),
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
      kept.change([[purchase.id, purchase]], where((p) => p.state.kind === "void" && p.createdAt < now() - KEEP_VOID_MS).map((p) => p.id));
      return purchase;
    },
  };
}
