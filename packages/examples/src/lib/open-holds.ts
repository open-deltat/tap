import { z } from "zod";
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

/** Two, so someone can keep one time while looking at another. Every further one is squatting. */
export const MAX_OPEN_HOLDS = 2;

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
});
export type OpenHold = Readonly<z.infer<typeof OpenHold>>;

export interface OpenHolds {
  /**
   * Record a hold about to be placed. Counting and recording are one step, so any number of requests
   * at once still end at the limit. A group is one hold, and `place` bounds how much of one place an
   * account has in all its holds. `mine` is all the account holds now, this one included, and `freeAt`
   * when its earliest hold runs out.
   */
  open(
    hold: OpenHold,
    place?: { readonly ids: readonly string[]; readonly most: number }
  ): { readonly ok: true; readonly mine: readonly OpenHold[] } | { readonly ok: false; readonly why: "holds" | "place"; readonly freeAt: number };
  /** The hold, or undefined once it is closed or has run out. */
  get(holdId: string): OpenHold | undefined;
  close(holdId: string): void;
}

export const openHoldsFile: StoreFile = { ...listFile("rows", "holdId"), mayBeLost: true };

export function openOpenHolds(path: string, opts?: { now?: () => number }): OpenHolds {
  const now = opts?.now ?? Date.now;
  const rows = sharedRows(path, openHoldsFile, (found) => new Map(found.flatMap(([id, row]) => {
    const { success, data } = OpenHold.safeParse(row);
    return success ? [[id, data]] : [];
  })));

  // A write that fails (a full disk) is not the caller's problem: what counts is in memory, and the disk
  // only spares people a restart. Thrown from `close`, it would tell somebody whose booking went through
  // that it had not.
  const change: typeof rows.change = (put, remove) => {
    try {
      rows.change(put, remove);
    } catch (err) {
      console.error("open holds could not be written:", err);
      rows.remember(put, remove);
    }
  };
  const live = (hold: OpenHold): boolean => hold.expiresAt > now();

  return {
    open(hold, place) {
      const over = [...rows.now().values()].filter((h) => !live(h)).map((h) => h.holdId);
      const mine = hold.account === null ? [] : [...rows.now().values()].filter((h) => live(h) && h.account === hold.account);
      const freeAt = Math.min(...mine.map((h) => h.expiresAt));
      if (mine.length >= MAX_OPEN_HOLDS) return { ok: false, why: "holds", freeAt };
      const there = place && [hold, ...mine].flatMap((h) => [h, ...h.more]).filter((h) => place.ids.includes(h.calendarId));
      if (place && there && there.length > place.most) return { ok: false, why: "place", freeAt };
      change([[hold.holdId, hold]], over);
      return { ok: true, mine: [hold, ...mine] };
    },
    get(holdId) {
      const hold = rows.now().get(holdId);
      return hold && live(hold) ? hold : undefined;
    },
    close(holdId) {
      if (rows.now().has(holdId)) change([], [holdId]);
    },
  };
}
