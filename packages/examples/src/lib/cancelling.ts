import type { Booking, DeltaT } from "@open-deltat/client";
import { z } from "zod";
import { cancelForSure } from "./commit-outcome";
import { readJsonFile, writeJsonFile } from "./json-file";

/**
 * Cancelling what was booked in one go. deltat cancels one booking at a time, so a server that dies
 * among five tables would leave some of them booked for a guest who cancelled. What has to go is
 * therefore written down first, and finished on the next start.
 */

const Group = z.object({
  bookings: z.array(z.object({ id: z.string(), resourceId: z.string() })),
  /** When the last of them ends. After that nobody is kept out by one that still stands. */
  until: z.number(),
});
type Group = z.infer<typeof Group>;

export interface Cancelling {
  /**
   * Cancel all of these. True: they are gone, or written down and will be. False: nothing is certain,
   * and the person should try again.
   */
  cancel(bookings: readonly Pick<Booking, "id" | "resourceId" | "end">[]): Promise<boolean>;
  /** Go on with what a restart or an outage left standing. */
  finish(): Promise<void>;
}

export function openCancelling(path: string, deps: { readonly dt: Pick<DeltaT, "bookings">; readonly now?: () => number }): Cancelling {
  const { dt } = deps;
  const now = deps.now ?? Date.now;
  let groups = readJsonFile(path, z.array(Group), []);
  const keep = (next: Group[]): void => {
    writeJsonFile(path, next);
    groups = next;
  };

  const finishOne = async (group: Group): Promise<void> => {
    const gone = await Promise.all(group.bookings.map((b) => cancelForSure(dt, b)));
    if (gone.every((yes) => yes) || group.until <= now()) keep(groups.filter((g) => g !== group));
  };

  return {
    async cancel(bookings) {
      // One alone is cancelled or it is not, and the answer says which.
      const [one, ...more] = bookings;
      if (!one) return true;
      if (more.length === 0) return cancelForSure(dt, one);
      const group: Group = { bookings: bookings.map(({ id, resourceId }) => ({ id, resourceId })), until: Math.max(...bookings.map((b) => b.end)) };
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
