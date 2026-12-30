import type { DeltaT } from "@open-deltat/client";
import type { SourceEntry } from "./source";
import type { Span } from "./timeline";

// Whether every entry of the old calendar is accounted for. The steps before this each say what they did
// with an entry. This doesn't ask them: it takes the entries as they were read, and what deltat has.

const spotOf = ({ uid, start, end }: SourceEntry): string => JSON.stringify([uid, start, end]);

/** Those of `entries` that are on none of the calendars. Each has to be named to its owner. */
export function notPlaced(entries: readonly SourceEntry[], placed: Iterable<SourceEntry>): SourceEntry[] {
  const there = new Set([...placed].map(spotOf));
  return entries.filter((e) => !there.has(spotOf(e)));
}

/** One calendar or table: what has to be taken on it, and what deltat has there. */
export interface Checked {
  readonly entries: readonly SourceEntry[];
  /** How many places an entry takes where several fit. */
  readonly placesOf: (entry: SourceEntry) => number;
  readonly capacity: number;
  /** Time deltat keeps free after each booking, in ms. */
  readonly turnover: number;
  readonly taken: readonly Span[];
}

/** The entries with a time that somebody could still book. */
export function stillFree({ entries, placesOf, capacity, turnover, taken }: Checked): SourceEntry[] {
  const once = [...new Map(entries.map((e) => [spotOf(e), e])).values()];
  const steps = new Map<number, { needed: number; there: number }>();
  const add = ({ start, end }: Span, needed: number, there: number) => {
    for (const [at, sign] of [[start, 1], [end + turnover, -1]] as const) {
      const step = steps.get(at) ?? { needed: 0, there: 0 };
      steps.set(at, { needed: step.needed + sign * needed, there: step.there + sign * there });
    }
  };
  once.forEach((e) => add(e, e.wholeDay ? capacity : placesOf(e), 0));
  taken.forEach((t) => add(t, 0, 1));

  const free: { start: number; end: number }[] = [];
  const now = { needed: 0, there: 0, from: null as number | null };
  for (const [at, step] of [...steps].sort(([a], [b]) => a - b)) {
    now.needed += step.needed;
    now.there += step.there;
    const isShort = now.there < Math.min(capacity, now.needed);
    if (isShort) now.from ??= at;
    else if (now.from !== null) {
      free.push({ start: now.from, end: at });
      now.from = null;
    }
  }
  // A gap no longer than the turnover cannot be booked (timeline.ts).
  const open = free.filter((f) => f.end - f.start > turnover);
  return open.length === 0 ? [] : once.filter((e) => open.some((f) => f.start < e.end + turnover && f.end > e.start));
}

/** What is taken on each, by booking or by a hold that somebody has right now. Read afresh. */
export async function readTaken(dt: DeltaT, calendarId: string, ids: readonly string[], now: number): Promise<Map<string, Pick<Checked, "capacity" | "turnover" | "taken">>> {
  const [calendar, tables, holds] = await Promise.all([dt.resources.find(calendarId), dt.resources.get({ parentId: calendarId }), dt.holds.getMany([...ids])]);
  const bookings = await dt.bookings.getMany([...ids]);
  return new Map(
    [...(calendar ? [calendar] : []), ...tables]
      .filter((r) => ids.includes(r.id))
      .map((r) => [r.id, { capacity: r.capacity, turnover: r.bufferAfter ?? 0, taken: [...(bookings[r.id] ?? []), ...(holds[r.id] ?? []).filter((h) => h.expiresAt > now)] }])
  );
}
