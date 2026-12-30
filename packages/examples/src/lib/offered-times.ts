import { expandRecurrence } from "@open-deltat/client/recurrence";
import { dateRangeInZone, weekToRanges, type WeekHours } from "../examples/builder/schedule";
import { sliceIntoSlots, type Slot } from "./slots";

// When a calendar or the tables of a place can be booked: the one answer for the booking page, a
// hold, search and the owner's day. It comes from the weekly hours alone, because deltat cuts its open hours where a
// question begins and where they were last written, and a count from there gives other times.
//
// Pure and without server imports, so the browser can ask too.

const DAY_MS = 86_400_000;
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

const plusDays = (day: string, days: number): string => new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);

/** Spans that touch or overlap as one, given in order of their start. */
const joined = (spans: readonly Slot[]): Slot[] =>
  spans.reduce<Slot[]>((merged, { start, end }) => {
    const last = merged.at(-1);
    return last && start <= last.end ? [...merged.slice(0, -1), { start: last.start, end: Math.max(last.end, end) }] : [...merged, { start, end }];
  }, []);

/** The opening in pieces: each of `days` it covers from midnight to midnight, and what lies between them. */
function cutAtWholeDays(opening: Slot, days: readonly Slot[]): Slot[] {
  const whole = days.filter((d) => d.start >= opening.start && d.end <= opening.end);
  const edges = [...new Set([opening.start, ...whole.flatMap((d) => [d.start, d.end]), opening.end])];
  return edges.slice(1).map((end, i) => ({ start: edges[i] ?? end, end }));
}

/**
 * Every time that begins on the days from `fromDay` to `toDay` (YYYY-MM-DD, by the clock in
 * `timezone`), those already past included. Times are counted from when the place opens, one slot and
 * its turnover after the other, also over midnight.
 *
 * A day that is open around the clock is counted from its own midnight. A place that never closes has
 * no opening to count from, and this way it offers the same times every day. When the clocks change,
 * the times after the change move by that hour, and the next midnight puts them right.
 *
 * Throws when a day is not a date.
 */
export function offeredTimes({ week, timezone, slotMinutes, turnoverMinutes, fromDay, toDay }: {
  readonly week: WeekHours;
  readonly timezone: string;
  readonly slotMinutes: number;
  readonly turnoverMinutes: number;
  readonly fromDay: string;
  readonly toDay: string;
}): Slot[] {
  // An opening without a whole day in it began the day before at the earliest, and ends the day after at the latest.
  const near = { fromDate: plusDays(fromDay, -1), toDate: plusDays(toDay, 1), timeZone: timezone };
  const days = expandRecurrence({ daysOfWeek: EVERY_DAY, startTime: "00:00", endTime: "24:00", ...near });
  const [first, last] = [days.at(1), days.at(-2)];
  if (!first || !last) return [];
  const open = weekToRanges(week)
    .flatMap(({ dow, startTime, endTime }) => expandRecurrence({ daysOfWeek: [dow], startTime, endTime, ...near }))
    .sort((a, b) => a.start - b.start);
  const openings = joined(open).flatMap((opening) => cutAtWholeDays(opening, days));
  return sliceIntoSlots(openings, slotMinutes * 60_000, first.start, turnoverMinutes * 60_000).filter((t) => t.start < last.end);
}

/** What says when a calendar's times begin. Every calendar's record has it. */
export interface Timetable {
  readonly week: WeekHours;
  readonly timezone: string;
  readonly slotMinutes: number;
}

export const covered = (spans: readonly Slot[] | undefined, { start, end }: Slot): boolean =>
  (spans ?? []).some((s) => s.start <= start && s.end >= end);

/**
 * The times that begin from `from` until before `to` and lie in free time (free-time.ts), read from
 * slotReadStart on.
 */
export function timesIn(free: readonly Slot[], timetable: Timetable, turnoverMinutes: number, { start: from, end: to }: Slot): Slot[] {
  // Calendars from before the weekly hours were kept have only what deltat has open.
  if (weekToRanges(timetable.week).length === 0) {
    return sliceIntoSlots(free, timetable.slotMinutes * 60_000, from, turnoverMinutes * 60_000).filter((t) => t.start < to);
  }
  const dayOf = (at: number) => dateRangeInZone(at, timetable.timezone, 0).fromDate;
  return offeredTimes({ ...timetable, turnoverMinutes, fromDay: dayOf(from), toDay: dayOf(to) }).filter(
    (t) => t.start >= from && t.start < to && covered(free, t)
  );
}
