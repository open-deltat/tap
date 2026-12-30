import type { Booking, DeltaT } from "@open-deltat/client";
import { z } from "zod";
import type { BookingDetailsStore } from "./booking-details";
import { cancelForSure } from "./commit-outcome";
import type { StillTaken } from "./import/still-taken";
import { readJsonFile, writeJsonFile } from "./json-file";

/**
 * Cancelling what was booked in one go. deltat cancels one booking at a time, so a server that dies
 * among five tables would leave some of them booked for a guest who cancelled. What has to go is
 * therefore written down first, and finished on the next start.
 */

const Things = z.array(z.object({ id: z.string(), resourceId: z.string() }));
const Group = z.object({
  bookings: Things,
  /** What is remembered of the entry of an old calendar that these stand for. */
  oldEntries: Things.default([]),
  /** When the last of them ends. After that nobody is kept out by one that still stands. */
  until: z.number(),
});
type Group = z.infer<typeof Group>;

export interface Cancelling {
  /**
   * Cancel all of these, with what is remembered of them as an entry of an old calendar. True: they are
   * gone, or written down and will be. False: nothing is certain, and the person should try again.
   */
  cancel(bookings: readonly Standing[], oldEntries?: readonly Standing[]): Promise<boolean>;
  /** Go on with what a restart or an outage left standing. */
  finish(): Promise<void>;
}
type Standing = Pick<Booking, "id" | "resourceId" | "end">;

export interface CancellingDeps {
  readonly dt: Pick<DeltaT, "bookings">;
  readonly details: Pick<BookingDetailsStore, "erase">;
  /** A time that comes free may belong to another entry of an old calendar. */
  readonly stillTaken: Pick<StillTaken, "after">;
  readonly now?: () => number;
}

export function openCancelling(path: string, deps: CancellingDeps): Cancelling {
  const { dt, details, stillTaken } = deps;
  const now = deps.now ?? Date.now;
  let groups = readJsonFile(path, z.array(Group), []);
  const keep = (next: Group[]): void => {
    writeJsonFile(path, next);
    groups = next;
  };

  const finishOne = async (group: Group): Promise<void> => {
    const places = [...new Set([...group.bookings, ...group.oldEntries].map((b) => b.resourceId))];
    const gone = await stillTaken.after(places, async () => {
      // First, or it would get back the time that its bookings leave.
      await details.erase({ bookingId: group.oldEntries.map((e) => e.id) });
      return Promise.all(group.bookings.map((b) => cancelForSure(dt, b)));
    });
    if (gone.every((yes) => yes) || group.until <= now()) keep(groups.filter((g) => g !== group));
  };

  return {
    async cancel(bookings, oldEntries = []) {
      const all = [...bookings, ...oldEntries];
      if (all.length === 0) return true;
      // One alone is cancelled or it is not, and the answer says which.
      const [one] = bookings;
      if (all.length === 1 && one) return stillTaken.after([one.resourceId], () => cancelForSure(dt, one));
      const idsOf = (some: readonly Standing[]) => some.map(({ id, resourceId }) => ({ id, resourceId }));
      const group: Group = { bookings: idsOf(bookings), oldEntries: idsOf(oldEntries), until: Math.max(...all.map((b) => b.end)) };
      try {
        keep([...groups, group]);
      } catch (err) {
        console.error(`A cancel could not be written down, so it was not started: ${String(err)}`);
        return false;
      }
      await finishOne(group).catch((err: unknown) => console.error(`A finished cancel could not be crossed off, and is tried again: ${String(err)}`));
      return true;
    },
    async finish() {
      for (const group of [...groups]) await finishOne(group);
    },
  };
}
