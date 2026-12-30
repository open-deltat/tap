import type { SourceEntry } from "./source";
import { takeTurns } from "./turns";

// Old calendars hold things deltat refuses: two bookings on one court, a day off on top of an
// appointment. Whatever was taken there must be taken here, so an entry that no longer fits whole
// keeps the part that does, and the owner hears about it.

export interface Span {
  readonly start: number;
  readonly end: number;
}

export const overlaps = (a: Span, b: Span): boolean => a.start < b.end && a.end > b.start;

const DAY_MS = 86_400_000;
const daysOf = ({ start, end }: Span): number[] => {
  const first = Math.floor(start / DAY_MS);
  return Array.from({ length: Math.floor((end - 1) / DAY_MS) - first + 1 }, (_, i) => first + i);
};

/** What is taken on one thing that takes `capacity` bookings at a time, counted as deltat counts it. */
export function createTimeline<T extends Span>(capacity: number) {
  const byDay = new Map<number, T[]>();
  const at = (span: Span): T[] => [...new Set(daysOf(span).flatMap((day) => byDay.get(day) ?? []))].filter((t) => overlaps(t, span));
  return {
    at,
    put(taken: T): void {
      for (const day of daysOf(taken)) {
        const list = byDay.get(day);
        if (list) list.push(taken);
        else byDay.set(day, [taken]);
      }
    },
    /** The parts of `span` where one more fits. */
    open(span: Span): Span[] {
      const near = at(span);
      const inside = near.flatMap((t) => [t.start, t.end]).filter((edge) => edge > span.start && edge < span.end);
      const edges = [...new Set([span.start, ...inside, span.end])].sort((a, b) => a - b);
      const free = edges.slice(1).flatMap((end, i): Span[] => {
        const start = edges[i] ?? end;
        return near.filter((t) => t.start < end && t.end > start).length < capacity ? [{ start, end }] : [];
      });
      return free.reduce<Span[]>((joined, part) => {
        const last = joined.at(-1);
        return last?.end === part.start ? [...joined.slice(0, -1), { start: last.start, end: part.end }] : [...joined, part];
      }, []);
    },
  };
}

/** One booking to make here. */
export interface PlannedBooking extends Span {
  readonly entry: SourceEntry;
  /** Counts the places that a day off, or a booking of several rooms, takes up where several fit at a time. */
  readonly copy: number;
  /** Entries of the old calendar at the same time that found no room beside it. */
  readonly beside: readonly SourceEntry[];
}

/** An entry that did not fit whole. */
export interface Crowded {
  readonly entry: SourceEntry;
  /** Whether a booking made here is in the way, or another entry of the old calendar. */
  readonly by: "booked here" | "old calendar";
}

export interface Placed {
  readonly bookings: readonly PlannedBooking[];
  readonly crowded: readonly Crowded[];
}

/** Times before days, so that a day off is laid around the appointments on it. Always the same order, so the same file always gives the same bookings. */
const inOrder = (entries: readonly SourceEntry[]): SourceEntry[] =>
  [...entries].sort((a, b) => Number(a.wholeDay) - Number(b.wholeDay) || a.start - b.start || a.end - b.end || (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0));

export interface Ground {
  /** How many bookings fit at the same time. */
  readonly capacity: number;
  /** Time deltat keeps free after each booking, in ms. */
  readonly turnover: number;
  /** What people booked here. It stays. */
  readonly taken: readonly Span[];
  /** What an earlier copy of the old calendar put here and stays as it is. */
  readonly kept?: readonly Span[];
  /** How many places a booking takes: two rooms of one calendar are two. One where left out. */
  readonly placesOf?: (entry: SourceEntry) => number;
}

/** Lay the entries out on one thing that can be booked. */
export async function placeEntries(entries: readonly SourceEntry[], { capacity, turnover, taken, kept = [], placesOf = () => 1 }: Ground): Promise<Placed> {
  type Put = Span & { readonly planned: { entry: SourceEntry; copy: number; beside: SourceEntry[] } | "booked here" | "kept" };
  // Everything on the timeline carries its turnover. A gap no longer than that cannot be sold here,
  // so where only such a gap is left of an entry, there is nothing to protect.
  const withTurnover = ({ start, end }: Span): Span => ({ start, end: end + turnover });
  const timeline = createTimeline<Put>(capacity);
  taken.forEach((span) => timeline.put({ ...withTurnover(span), planned: "booked here" }));
  kept.forEach((span) => timeline.put({ ...withTurnover(span), planned: "kept" }));
  const bookings: Put[] = [];
  const crowded: Crowded[] = [];
  const seen = new Set<string>();
  const turn = takeTurns();
  for (const entry of inOrder(entries)) {
    await turn();
    const same = JSON.stringify([entry.uid, entry.start, entry.end]);
    if (seen.has(same)) continue;
    seen.add(same);

    const needs = withTurnover(entry);
    const open = () => timeline.open(needs).filter((part) => part.end - part.start > turnover);
    const put = (parts: readonly Span[], copy: number) =>
      parts.forEach(({ start, end }) => {
        const booking = { start, end, planned: { entry, copy, beside: [] } };
        timeline.put(booking);
        bookings.push(booking);
      });
    const inTheWay = timeline.at(needs);
    // On a day off the place is shut, so nothing may be left to sell however many fit at a time.
    const places = entry.wholeDay ? capacity : Math.min(capacity, placesOf(entry));
    let fits = true;
    for (let copy = 1; copy <= places; copy += 1) {
      const parts = open();
      const [part] = parts;
      fits &&= parts.length === 1 && part?.start === needs.start && part.end === needs.end;
      if (parts.length === 0) break;
      put(parts, copy);
    }
    if (entry.wholeDay || fits) continue;
    crowded.push({ entry, by: inTheWay.some((t) => t.planned === "booked here") ? "booked here" : "old calendar" });
    const [beside] = inTheWay.flatMap(({ planned }) => (typeof planned === "string" ? [] : [planned]));
    beside?.beside.push(entry);
  }
  return {
    bookings: bookings.flatMap(({ start, end, planned }) => (typeof planned === "string" ? [] : [{ start, end: end - turnover, ...planned }])),
    crowded,
  };
}

/** How many of these share time with another, and the most there are at any one time. */
export function crowding(spans: readonly Span[]): { overlapping: number; most: number } {
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  const ends = sorted.map((s) => s.end).sort((a, b) => a - b);
  let [most, over, latestEnd, overlapping] = [0, 0, -Infinity, 0];
  sorted.forEach((span, i) => {
    while ((ends[over] ?? Infinity) <= span.start) over += 1;
    most = Math.max(most, i + 1 - over);
    const next = sorted[i + 1];
    if (latestEnd > span.start || (next && next.start < span.end)) overlapping += 1;
    latestEnd = Math.max(latestEnd, span.end);
  });
  return { overlapping, most };
}
