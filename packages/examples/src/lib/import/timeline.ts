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
  /** Counts the places a day off takes up where several fit at a time. */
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
  /** What is booked there already and stays. */
  readonly taken: readonly Span[];
}

/** Lay the entries out on one thing that can be booked. */
export async function placeEntries(entries: readonly SourceEntry[], { capacity, turnover, taken }: Ground): Promise<Placed> {
  type Put = Span & { readonly planned: { entry: SourceEntry; copy: number; beside: SourceEntry[] } | null };
  // Everything on the timeline carries its turnover. A gap no longer than that cannot be sold here,
  // so where only such a gap is left of an entry, there is nothing to protect.
  const withTurnover = ({ start, end }: Span): Span => ({ start, end: end + turnover });
  const timeline = createTimeline<Put>(capacity);
  taken.forEach((span) => timeline.put({ ...withTurnover(span), planned: null }));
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
    const parts = open();
    put(parts, 1);
    if (entry.wholeDay) {
      // The place is shut, so nothing may be left to sell however many fit at a time.
      for (let copy = 2; copy <= capacity; copy += 1) {
        const more = open();
        if (more.length === 0) break;
        put(more, copy);
      }
      continue;
    }
    const [part] = parts;
    if (parts.length === 1 && part?.start === needs.start && part.end === needs.end) continue;
    crowded.push({ entry, by: inTheWay.some((t) => t.planned === null) ? "booked here" : "old calendar" });
    inTheWay.find((t) => t.planned !== null)?.planned?.beside.push(entry);
  }
  return {
    bookings: bookings.flatMap(({ start, end, planned }) => (planned ? [{ start, end: end - turnover, ...planned }] : [])),
    crowded,
  };
}

/** How many of these share time with another, and the most there are at any one time. */
export function crowding(spans: readonly Span[]): { overlapping: number; most: number } {
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  const shares = new Set<Span>();
  let most = 0;
  let running: Span[] = [];
  for (const span of sorted) {
    running = running.filter((r) => r.end > span.start);
    if (running.length > 0) [...running, span].forEach((s) => shares.add(s));
    running.push(span);
    most = Math.max(most, running.length);
  }
  return { overlapping: shares.size, most };
}
