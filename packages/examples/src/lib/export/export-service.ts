import type { Outcome } from "../bookable-service";
import { TooMuchWork, takeTurns } from "../import/turns";
import type { BookableRegistry } from "../public-bookables";
import type { RateLimiter } from "../rate-limit";
import { exportFileName } from "./file-name";
import { filesOf } from "./files";
import { readCalendars, type ReadDeps } from "./read-calendars";
import { zipped } from "./zip";

// Everything an owner has here, as one .zip they can take anywhere: to another calendar program, into a
// spreadsheet, or into another account or server of ours. It only reads, so there is nothing to finish or
// to clean up when it is cut off, and nothing about it is kept.

export interface ExportDeps extends Omit<ReadDeps, "now"> {
  readonly registry: Pick<BookableRegistry, "authorizeOwner" | "listOwned">;
  readonly limiter: RateLimiter;
  readonly now?: () => number;
}

export interface CalendarExport {
  readonly fileName: string;
  readonly bytes: Uint8Array;
  readonly calendars: readonly { readonly name: string; readonly bookings: number }[];
}

export interface ExportService {
  /** One calendar, or with null all of them. Everybody's names are in it, so it goes to nobody but the calendars' owner. */
  take(owner: string, calendarId: string | null): Promise<Outcome<CalendarExport>>;
}

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const NOT_YOURS = "You have no calendar like that.";
const NONE = "You have no calendars yet.";
const EXAMPLE = "This calendar is an example and the people in it are made up, so there is nothing to take along.";
const TOO_OFTEN = "That was a lot of exports in one hour. Try again later.";
const TOO_BUSY = "Your bookings are changing faster than they can be read. Try again in a moment.";
const TOO_LARGE = "That is too much for one file. Export your calendars one at a time.";
const BROKEN = "Your calendars could not be read just now. Try again.";

export function createExportService(deps: ExportDeps): ExportService {
  const now = deps.now ?? Date.now;
  return {
    async take(owner, calendarId) {
      // The one made first comes first, so that they are made in the same order where they go.
      const mine = () => {
        const records = calendarId === null ? deps.registry.listOwned(owner).toReversed() : [deps.registry.authorizeOwner(calendarId, owner)];
        // One whose bookings are still being copied has only some of them. An example is made up, and somewhere else nothing would say so.
        return records.flatMap((r) => (r && r.notOpenYet !== "loading" && !r.example ? [r] : []));
      };
      if (mine().length === 0) {
        if (calendarId === null) return fail(NONE);
        return fail(deps.registry.authorizeOwner(calendarId, owner)?.example ? EXAMPLE : NOT_YOURS);
      }
      // What stands in for a rule that could not be read may let in people whom the owner keeps out.
      const unread = mine().find((r) => r.rulesUnread);
      if (unread) return fail(`Some of the booking rules of “${unread.name}” could not be read. Check them in its settings and save them, then try again.`);
      if (!deps.limiter.check(owner).allowed) return fail(TOO_OFTEN);
      try {
        const calendars = await readCalendars({ ...deps, now }, mine);
        if (calendars === null) return fail(TOO_BUSY);
        if (calendars.length === 0) return fail(calendarId === null ? NONE : NOT_YOURS);
        const at = now();
        const turn = takeTurns();
        const bytes = await zipped(await filesOf({ exportedAt: at, calendars }, turn), { at, turn });
        return {
          ok: true,
          value: { fileName: exportFileName(at), bytes, calendars: calendars.map((c) => ({ name: c.name, bookings: c.bookings.length })) },
        };
      } catch (err) {
        if (err instanceof TooMuchWork) return fail(TOO_LARGE);
        // Never the booking itself: it has somebody's name.
        console.error("export failed:", err instanceof Error ? err.message : "unknown error");
        return fail(BROKEN);
      }
    },
  };
}
