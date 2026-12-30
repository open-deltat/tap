import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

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

function load(path: string): OpenHold[] {
  try {
    if (!existsSync(path)) return [];
    const parsed = z.object({ rows: z.array(OpenHold) }).safeParse(JSON.parse(readFileSync(path, "utf-8")));
    return parsed.success ? parsed.data.rows : [];
  } catch {
    return [];
  }
}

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
  const rows = new Map(load(path).map((h) => [h.holdId, { ...h, account: h.account && canonicalAccount(h.account) }]));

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

  return {
    open(hold, place) {
      [...rows.values()].filter((h) => !live(h)).forEach((h) => rows.delete(h.holdId));
      const mine = hold.account === null ? [] : [...rows.values()].filter((h) => h.account === hold.account);
      const freeAt = Math.min(...mine.map((h) => h.expiresAt));
      if (mine.length >= MAX_OPEN_HOLDS) return { ok: false, why: "holds", freeAt };
      const there = place && [hold, ...mine].flatMap((h) => [h, ...h.more]).filter((h) => place.ids.includes(h.calendarId));
      if (place && there && there.length > place.most) return { ok: false, why: "place", freeAt };
      rows.set(hold.holdId, hold);
      flush();
      return { ok: true, mine: [hold, ...mine] };
    },
    get(holdId) {
      const hold = rows.get(holdId);
      return hold && live(hold) ? hold : undefined;
    },
    close(holdId) {
      if (rows.delete(holdId)) flush();
    },
  };
}
