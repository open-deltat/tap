import type { OldRows } from "./source";
import type { Line } from "./understand";

// Thousands of rows can have the same thing wrong with them. Grouped, a person sees in one glance what
// it is and where, before they go through the single ones. The page and the assistant both use this.

export interface UnsureLine extends Line {
  /** Why it is here, in the same words for all it is true of. */
  readonly reason: string;
  /** Whether its time is copied all the same. Where it isn't, that time can be sold here. */
  readonly copied: boolean;
  readonly day: string | null;
  /** Which row of the old table it is, where it was one. */
  readonly row?: number;
}

/** "300 rows in your old table: 298 of them became 298 bookings, 2 were left out." Only the owner knows whether the first number is right. */
export function sayOldRows({ total, copied, bookings }: OldRows): string {
  const n = (count: number, one: string, more: string) => `${count.toLocaleString("en")} ${count === 1 ? one : more}`;
  const left = total - copied;
  return `${n(total, "row", "rows")} in your old table: ${copied.toLocaleString("en")} of them became ${n(bookings, "booking", "bookings")}, ${n(left, "was", "were")} left out.`;
}

export interface UnsureGroup {
  readonly reason: string;
  readonly copied: boolean;
  readonly count: number;
  /** By room and day, in the order of the lines. */
  readonly places: readonly { readonly in: string | null; readonly day: string | null; readonly count: number }[];
}

export const notCopied = (lines: readonly UnsureLine[]): number => lines.filter((l) => !l.copied).length;

/** An entry marked as free in the old calendar. */
export interface FreeLine extends Line {
  readonly id: string;
  /** Over whole days. For those the owner says one by one whether they stay closed; the others are left out. */
  readonly wholeDay: boolean;
  readonly choice: "close" | "open" | null;
  /** Not there like this at the copy. */
  readonly isNew: boolean;
}

/** How many entries of the old calendar have a time that can be booked here although nobody decided that for each. The owner says this number before anything opens. */
export const notBlocked = (unsure: readonly UnsureLine[], free: readonly FreeLine[]): number => notCopied(unsure) + free.filter((f) => !f.wholeDay).length;

/** Those that are not copied first: there something can be sold twice. */
export function grouped(lines: readonly UnsureLine[]): UnsureGroup[] {
  return [...Map.groupBy(lines, (l) => `${l.copied} ${l.reason}`).values()]
    .flatMap((group): UnsureGroup[] => {
      const [first] = group;
      const places = [...Map.groupBy(group, (l) => JSON.stringify([l.in, l.day])).values()].flatMap((same) => (same[0] ? [{ in: same[0].in, day: same[0].day, count: same.length }] : []));
      return first ? [{ reason: first.reason, copied: first.copied, count: group.length, places }] : [];
    })
    .sort((a, b) => Number(a.copied) - Number(b.copied) || b.count - a.count);
}
