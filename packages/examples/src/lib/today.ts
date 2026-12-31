import type { AvailabilitySlot } from "@open-deltat/client";
import { dayBounds } from "@open-deltat/shared/time";

// A demo's first view is read on the server, which does not know where the visitor is: their day can
// have begun almost a day before this moment or end almost a day after it. So the server reads a span
// that holds it wherever they are, and the browser cuts its own day out of that.

const HOUR_MS = 3_600_000;

/** The longest a local day gets, in the night the clocks go back. */
const LONGEST_DAY_MS = 25 * HOUR_MS;

/** Holds the visitor's day that `at` is in, and the `days` - 1 days after it, in every time zone. */
export function aroundDay(at: number = Date.now(), days = 1): AvailabilitySlot {
  return { start: at - LONGEST_DAY_MS, end: at + (days - 1) * 24 * HOUR_MS + LONGEST_DAY_MS };
}

/** The first of the `days` that can be picked: today, or the time a link asks for where that is later than all of them. */
export function firstOf(days: number, asked: number | null): number {
  const now = Date.now();
  // An hour less, for the night the clocks go forward.
  return asked !== null && asked > now + (days - 1) * 24 * HOUR_MS - HOUR_MS ? Math.max(now, asked) : now;
}

/** The visitor's days, `count` of them, the first of them the one `at` is in. */
export function daysFrom(at: number, count: number): { dayStart: number; dayEnd: number }[] {
  return Array.from({ length: count }, (_, i) => {
    const day = new Date(at);
    day.setDate(day.getDate() + i);
    return dayBounds(day);
  });
}

/** The part of `slots` between `start` and `end`, as a read of that span alone would answer it. */
export function within(slots: readonly AvailabilitySlot[], { start, end }: AvailabilitySlot): AvailabilitySlot[] {
  return slots
    .filter((s) => s.start < end && s.end > start)
    .map((s) => ({ start: Math.max(s.start, start), end: Math.min(s.end, end) }));
}
