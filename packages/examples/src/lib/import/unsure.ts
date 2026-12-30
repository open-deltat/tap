import type { Line } from "./understand";

// Thousands of rows can have the same thing wrong with them. Grouped, a person sees in one glance what
// it is and where, before they go through the single ones. The page and the assistant both use this.

export interface UnsureLine extends Line {
  /** Why it is here, in the same words for all it is true of. */
  readonly reason: string;
  /** Whether its time is copied all the same. Where it isn't, that time can be sold here. */
  readonly copied: boolean;
  readonly day: string | null;
}

export interface UnsureGroup {
  readonly reason: string;
  readonly copied: boolean;
  readonly count: number;
  /** By room and day, in the order of the lines. */
  readonly places: readonly { readonly in: string | null; readonly day: string | null; readonly count: number }[];
}

export const notCopied = (lines: readonly UnsureLine[]): number => lines.filter((l) => !l.copied).length;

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
