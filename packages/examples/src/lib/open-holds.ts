import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { opaqueRef } from "./booking-details";
import { CEILINGS, StoredCancelRule } from "./booking-rules";

/**
 * Whose hold is whose, for the few minutes a hold lives.
 *
 * deltat holds time and never learns who took it (NOT-02), so ownership is kept here: which account
 * placed a hold, and for what. The booking service writes the row before it asks deltat for the time
 * and removes it once deltat has answered that the hold is gone, so a crash in between leaves an
 * account with too few holds, never too many.
 *
 * On disk, so a deploy does not throw out everyone who is about to confirm. One file, one process,
 * like the registry beside it.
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

/** What one account may hold on one calendar with its tables, `ids`. */
export interface HoldLimits {
  readonly ids: readonly string[];
  readonly holds: number;
  /** Tables or seats over all its holds, or null where there is no plan. */
  readonly together: number | null;
}

export interface OpenHolds {
  /**
   * Record a hold about to be placed. Counting and recording are one step, so any number of requests
   * at once still end at the limit. A group is one hold. `limits` is left out for the calendar's owner,
   * who still has no more than the site allows. `freeAt` is when the earliest hold in the way runs out.
   */
  open(
    hold: OpenHold,
    limits?: HoldLimits
  ): { readonly ok: true } | { readonly ok: false; readonly why: "site" | "calendar" | "together"; readonly freeAt: number };
  /** Every hold on any of these that is open or just being booked. */
  on(ids: readonly string[]): OpenHold[];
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

function load(path: string): OpenHold[] {
  try {
    if (!existsSync(path)) return [];
    const parsed = z.object({ rows: z.array(OpenHold) }).safeParse(JSON.parse(readFileSync(path, "utf-8")));
    return parsed.success ? parsed.data.rows : [];
  } catch {
    return [];
  }
}

export function openOpenHolds(path: string, opts?: { now?: () => number }): OpenHolds {
  const now = opts?.now ?? Date.now;
  const rows = new Map(load(path).map((h) => [h.holdId, h]));

  // Sibling then rename, so a crash mid-write cannot truncate the file. A write that fails (a full disk)
  // is not the caller's problem: what counts is in memory, and the file only spares people a restart.
  // Thrown from `close`, it would tell somebody whose booking went through that it had not.
  const flush = (): void => {
    try {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, JSON.stringify({ rows: [...rows.values()] }));
      renameSync(tmp, path);
    } catch (err) {
      console.error("open holds could not be written:", err);
    }
  };
  const live = (hold: OpenHold): boolean => hold.expiresAt > now();
  const beingBooked = new Set<string>();
  const counts = (hold: OpenHold): boolean => live(hold) || beingBooked.has(hold.holdId);

  return {
    open(hold, limits) {
      [...rows.values()].filter((h) => !counts(h)).forEach((h) => rows.delete(h.holdId));
      const mine = hold.account === null ? [] : [...rows.values()].filter((h) => h.account === hold.account);
      const soonest = (of: readonly OpenHold[]) => Math.min(...of.map((h) => h.expiresAt));
      if (mine.length >= CEILINGS.holdsPerAccount) return { ok: false, why: "site", freeAt: soonest(mine) };
      const here = limits && hold.account !== null ? mine.filter((h) => limits.ids.includes(h.calendarId)) : [];
      if (limits && hold.account !== null && here.length >= limits.holds) return { ok: false, why: "calendar", freeAt: soonest(here) };
      const tables = [hold, ...here].reduce((n, h) => n + 1 + h.more.length, 0);
      if (limits && limits.together !== null && tables > limits.together) {
        return { ok: false, why: "together", freeAt: soonest(here) };
      }
      rows.set(hold.holdId, hold);
      flush();
      return { ok: true };
    },
    on: (ids) => [...rows.values()].filter((h) => counts(h) && ids.includes(h.calendarId)),
    get(holdId) {
      const hold = rows.get(holdId);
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
      const hold = rows.get(holdId);
      if (!hold) return;
      rows.set(holdId, { ...hold, isPaying: true });
      flush();
    },
    close(holdId) {
      if (rows.delete(holdId)) flush();
    },
  };
}
