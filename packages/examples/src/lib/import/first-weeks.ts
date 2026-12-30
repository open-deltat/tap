import { Temporal, sayDay, sayTime, sayWhen } from "./source";
import type { Line, Listed } from "./understand";

// What a person can compare with their old calendar in a minute, before the copy and before it opens:
// when each room is busy over two weeks, and in front of it whatever is unlike the rest. Lessons of two
// minutes, or one at three in the morning, are seen at a glance there and nowhere else. It only shows.

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
/** The night the clocks go forward is an hour shorter. */
const SHORTEST_DAY = 23 * 60 * MIN;
const DAYS = 14;
const SHORT_MINUTES = 10;
const TIMES_THE_USUAL = 4;
const NIGHT = { from: 23, until: 6 };

export interface Taken {
  readonly start: number;
  readonly end: number;
  readonly what: string;
}
export interface Room {
  /** Null where there is only one calendar. */
  readonly name: string | null;
  readonly taken: readonly Taken[];
}

export interface DayOfRoom {
  readonly day: string;
  /** "09:00 to 18:30", from the first start to the last end, or null where nothing is booked. */
  readonly hours: string | null;
  readonly bookings: number;
}
export interface FirstWeeks {
  /** Today, or the first day with a booking. Null where nothing is ahead. */
  readonly from: string | null;
  readonly rooms: readonly { readonly name: string | null; readonly days: readonly DayOfRoom[] }[];
  /** "45 minutes", or null where all of them are whole days. */
  readonly usual: string | null;
  /** Under ten minutes. */
  readonly short: Listed;
  /** More than four times the usual length. */
  readonly long: Listed;
  /** Starts between 23:00 and 06:00. */
  readonly night: Listed;
  /** From midnight to midnight. */
  readonly wholeDays: Listed;
  /** Rooms with less than a quarter of what the others have. */
  readonly quiet: readonly { readonly name: string; readonly bookings: number; readonly others: number }[];
}

const median = (numbers: readonly number[]): number | null => [...numbers].sort((a, b) => a - b)[Math.floor(numbers.length / 2)] ?? null;
const minutesOf = ({ start, end }: Taken): number => Math.round((end - start) / MIN);

/** "90 minutes", "7 hours 30 minutes" */
export function sayLength(minutes: number): string {
  if (minutes < 120) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} hours${rest === 0 ? "" : ` ${rest} ${rest === 1 ? "minute" : "minutes"}`}`;
}

/** From the first start of a day to its last end. `from` and `until` are that day's two midnights. */
function dayOf(taken: readonly Taken[], { from, until }: { from: number; until: number }, zone: string): DayOfRoom {
  // One that goes on past midnight belongs to the evening it starts in. One over days is on each of them.
  const isOverDays = (t: Taken) => t.end - t.start >= SHORTEST_DAY;
  const here = taken.filter((t) => t.start < until && (isOverDays(t) ? t.end > from : t.start >= from));
  const day = sayDay(from, zone);
  if (here.length === 0) return { day, hours: null, bookings: 0 };
  const first = Math.max(from, Math.min(...here.map((t) => t.start)));
  const last = Math.max(...here.map((t) => (isOverDays(t) ? Math.min(t.end, until) : t.end)));
  const ends = last === until ? "midnight" : `${sayTime(last, zone)}${last > until ? " the next day" : ""}`;
  return { day, hours: first === from && last === until ? "the whole day" : `${sayTime(first, zone)} to ${ends}`, bookings: here.length };
}

export function firstWeeks(rooms: readonly Room[], zone: string, now: number): FirstWeeks {
  const clock = (at: number) => Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);
  const isMidnight = (at: number) => clock(at).startOfDay().epochMilliseconds === at;
  const isWholeDays = (t: Taken) => t.end - t.start >= SHORTEST_DAY && isMidnight(t.start) && isMidnight(t.end);

  const ahead = rooms.map(({ name, taken }) => ({ name, taken: taken.filter((t) => t.end > now) }));
  const all = ahead.flatMap(({ name, taken }) => taken.map((t) => ({ ...t, in: name }))).sort((a, b) => a.start - b.start);
  const [first] = all;
  const today = clock(Math.max(now, first?.start ?? now)).startOfDay();
  const days = Array.from({ length: DAYS }, (_, i) => ({ from: today.add({ days: i }).epochMilliseconds, until: today.add({ days: i + 1 }).epochMilliseconds }));

  /** The same at the same hour many times over, such as a weekly class, is one line, and so is one that takes several rooms. */
  const lines = (found: typeof all, wholeDay = false): Listed => {
    const same = [...Map.groupBy(found, (t) => JSON.stringify([t.what, minutesOf(t), sayTime(t.start, zone)])).values()].flatMap((group): Line[] => {
      const [t] = group;
      if (!t) return [];
      const [places, times] = [[...new Set(group.flatMap((g) => g.in ?? []))], new Set(group.map((g) => g.start)).size];
      const note = [!wholeDay && sayLength(minutesOf(t)), times > 1 && `${times} times`].filter(Boolean).join(", ");
      return [{ when: sayWhen({ ...t, wholeDay }, zone), what: t.what, in: places.join(", ") || null, note: note || null }];
    });
    return { count: same.length, lines: same };
  };
  const [whole, timed] = [all.filter(isWholeDays), all.filter((t) => !isWholeDays(t))];
  const usual = median(timed.map(minutesOf));
  return {
    from: first ? sayDay(today.epochMilliseconds, zone) : null,
    rooms: first ? ahead.map(({ name, taken }) => ({ name, days: days.map((d) => dayOf(taken, d, zone)) })) : [],
    usual: usual === null ? null : sayLength(usual),
    short: lines(timed.filter((t) => minutesOf(t) < SHORT_MINUTES)),
    long: lines(timed.filter((t) => usual !== null && minutesOf(t) > TIMES_THE_USUAL * usual)),
    night: lines(timed.filter((t) => t.end - t.start < DAY && (clock(t.start).hour >= NIGHT.from || clock(t.start).hour < NIGHT.until))),
    wholeDays: lines(whole, true),
    quiet: ahead.flatMap(({ name, taken }, i) => {
      const others = median(ahead.filter((_, j) => j !== i).map((r) => r.taken.length));
      return name !== null && others !== null && taken.length * 4 < others ? [{ name, bookings: taken.length, others }] : [];
    }),
  };
}
