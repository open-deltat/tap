import { z } from "zod";
import { written } from "./book-held";
import { opaqueRef } from "./booking-details";
import { CEILINGS, StoredCancelRule } from "./booking-rules";
import { listFile, type StoreFile } from "./move-files";
import { sharedRows } from "./shared-rows";

/**
 * Whose hold is whose, for the few minutes a hold lives.
 *
 * deltat holds time and never learns who took it (NOT-02), so ownership is kept here: which account
 * placed a hold, and for what. The booking service writes the row before it asks deltat for the time
 * and removes it once deltat has answered that the hold is gone, so a crash in between leaves an
 * account with too few holds, never too many.
 *
 * On disk, so a deploy does not throw out everyone who is about to confirm.
 */

/**
 * What else is held for the same time and booked in the same step: more seats, more tables. The
 * booking's id is chosen here, before there is one, so that whoever finds one booking of a group knows
 * them all.
 */
export const HeldTogether = z.object({ calendarId: z.string(), holdId: z.string(), bookingId: z.string() });
export type HeldTogether = Readonly<z.infer<typeof HeldTogether>>;

const OpenHold = z.object({
  holdId: z.string(),
  calendarId: z.string(),
  start: z.number(),
  end: z.number(),
  expiresAt: z.number(),
  /** The account (`iss#sub`) that placed it, or null for a visitor without one. */
  account: z.string().nullable(),
  /** Not in rows from before several could be held together. */
  more: z.array(HeldTogether).default([]),
  /** The label its booking gets in deltat, chosen here so that the two are known to be one thing. */
  label: z.string().default(opaqueRef),
  /** Whether the owner has to approve a time that starts soon was decided then. Not in older rows, which nobody had to ask for. */
  heldAt: z.number().default(0),
  /** Until when the booking can be cancelled, as it was shown to who holds it. */
  cancel: StoredCancelRule.catch({ kind: "always" }).default({ kind: "always" }),
  /** Its card payment has begun, so its place on the day is kept (booking-limits.ts). */
  isPaying: z.boolean().default(false),
});
export type OpenHold = Readonly<z.infer<typeof OpenHold>>;

/** How many tables or seats of one plan, `ids`, one account may hold over all its holds. */
export interface PlanLimit {
  readonly ids: readonly string[];
  readonly together: number;
}

export interface OpenHolds {
  /**
   * Record a hold about to be placed. Counting and recording are one step, so any number of requests
   * at once still end at the limit. A group is one hold. `plan` is left out where there is none and for
   * the calendar's owner, who still has no more than the site allows. `freeAt` is when the earliest hold
   * in the way runs out. `not_written`: the disk is full, so who books could not be written down either
   * (book-held.ts), and there is no use in holding a time.
   */
  open(
    hold: OpenHold,
    plan?: PlanLimit
  ):
    | { readonly ok: true }
    | { readonly ok: false; readonly why: "site"; readonly freeAt: number }
    | { readonly ok: false; readonly why: "together"; readonly most: number }
    | { readonly ok: false; readonly why: "not_written" };
  /** Every hold on any of these that is open or just being booked. */
  on(ids: readonly string[]): OpenHold[];
  /** The same for one account, on any calendar. */
  by(account: string): OpenHold[];
  /** The hold, or undefined once it is closed or has run out. */
  get(holdId: string): OpenHold | undefined;
  /**
   * Book a hold with `work`, and count it until that is over. deltat can take it in its last moment and
   * answer after it has run out, and in between it would be neither held nor booked.
   */
  whileBooking<T>(holdId: string, work: () => Promise<T>): Promise<T>;
  /** Its card payment begins now. */
  markPaying(holdId: string): void;
  close(holdId: string): void;
}

export const openHoldsFile: StoreFile = { ...listFile("rows", "holdId"), mayBeLost: true };

export function openOpenHolds(
  path: string,
  opts?: {
    now?: () => number;
    /** Maps a stored account to the one id its person has now (auth-config.ts canonicalPrincipalId). */
    canonicalAccount?: (account: string) => string;
  }
): OpenHolds {
  const now = opts?.now ?? Date.now;
  const canonicalAccount = opts?.canonicalAccount ?? ((account) => account);
  const rows = sharedRows(path, openHoldsFile, (found) => new Map(found.flatMap(([id, row]) => {
    const { success, data } = OpenHold.safeParse(row);
    return success ? [[id, { ...data, account: data.account && canonicalAccount(data.account) }]] : [];
  })));

  const live = (hold: OpenHold): boolean => hold.expiresAt > now();
  const beingBooked = new Set<string>();
  const counts = (hold: OpenHold): boolean => live(hold) || beingBooked.has(hold.holdId);

  const all = () => [...rows.now().values()];
  const by = (account: string) => all().filter((h) => counts(h) && h.account === account);

  return {
    open(hold, plan) {
      const over = all().filter((h) => !counts(h)).map((h) => h.holdId);
      const mine = hold.account === null ? [] : by(hold.account);
      if (mine.length >= CEILINGS.holdsPerAccount) return { ok: false, why: "site", freeAt: Math.min(...mine.map((h) => h.expiresAt)) };
      if (plan) {
        const here = mine.filter((h) => plan.ids.includes(h.calendarId));
        const tables = [hold, ...here].reduce((n, h) => n + 1 + h.more.length, 0);
        if (tables > plan.together) return { ok: false, why: "together", most: plan.together };
      }
      if (written("A hold", () => rows.change([[hold.holdId, hold]], over)) === "not_written") return { ok: false, why: "not_written" };
      return { ok: true };
    },
    on: (ids) => all().filter((h) => counts(h) && ids.includes(h.calendarId)),
    by,
    get(holdId) {
      const hold = rows.now().get(holdId);
      return hold && live(hold) ? hold : undefined;
    },
    async whileBooking(holdId, work) {
      beingBooked.add(holdId);
      try {
        return await work();
      } finally {
        beingBooked.delete(holdId);
      }
    },
    markPaying(holdId) {
      const hold = rows.now().get(holdId);
      if (!hold) return;
      const paying = [[holdId, { ...hold, isPaying: true }]] as const;
      if (written("That a hold is being paid for", () => rows.change(paying)) === "not_written") rows.remember(paying);
    },
    close(holdId) {
      if (!rows.now().has(holdId)) return;
      // Forgotten in memory where the disk is full. Thrown, it would tell somebody whose booking went
      // through that it had not.
      if (written("The end of a hold", () => rows.change([], [holdId])) === "not_written") rows.remember([], [holdId]);
    },
  };
}
