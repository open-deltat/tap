import { expandRecurrence } from "@open-deltat/client/recurrence";
import { dateRangeInZone, weekToRanges, type WeekHours } from "@open-deltat/examples/builder/schedule";
import { dayKeyIn, pickerDateOf, type DayKey } from "@/components/booking/open-days";

// One day of a calendar, as the instants its timeline is drawn on. Positions are real time, never the
// numbers on the clock: when the clocks go back, two bookings an hour apart both read 02:00, and a
// booking from the first 02:00 to the second has no length by the clock.

interface Span {
  readonly start: number;
  readonly end: number;
}

const DAY_MS = 86_400_000;
const HALF_HOUR_MS = 1_800_000;
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const HOURS = Array.from({ length: 24 }, (_, h) => h);

/** The calendar's day that many days from its today. Counted in dates, since a day can last 23 or 25 hours. */
export const dayFromToday = (now: number, timeZone: string, offset: number): DayKey =>
  dateRangeInZone(now, timeZone, offset).toDate;

/** How many days `day` lies from the calendar's today. */
export const offsetFromToday = (now: number, timeZone: string, day: DayKey): number =>
  (Date.parse(day) - Date.parse(dayKeyIn(now, timeZone))) / DAY_MS;

/** The first and the last day of something from midnight to midnight there, or null for anything else. */
export function wholeDaysOf({ start, end }: Span, timeZone: string): { first: DayKey; last: DayKey } | null {
  const [first, last] = [dayKeyIn(start, timeZone), dayKeyIn(end - 1, timeZone)];
  const isMidnight = (at: number, before: DayKey) => dayKeyIn(at, timeZone) !== before;
  return isMidnight(start, dayKeyIn(start - 1, timeZone)) && isMidnight(end, last) ? { first, last } : null;
}

/** When it is, beside the day it is shown on. Whole days are days, and not a time from midnight to midnight. */
export function sayTimes(span: Span, timeZone: string, locale: string): string {
  const [first, last] = [dayKeyIn(span.start, timeZone), dayKeyIn(span.end - 1, timeZone)];
  const date = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short" });
  const day = (key: DayKey) => date.format(pickerDateOf(key));
  if (wholeDaysOf(span, timeZone)) return first === last ? "Whole day" : `${day(first)} to ${day(last)}, whole days`;
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone });
  const [from, to] = [clock.format(span.start), dayKeyIn(span.end, timeZone) === last ? clock.format(span.end) : "midnight"];
  // Midnight is still the evening of the last day, so what runs until then belongs to one day.
  return first === last ? `${from} to ${to}` : `${day(first)}, ${from} to ${day(last)}, ${to}`;
}

/** These spans with the closed ones cut out of them. */
export const without = (spans: readonly Span[], closed: readonly Span[]): Span[] =>
  closed.reduce<Span[]>(
    (left, c) =>
      left.flatMap((s) =>
        c.start >= s.end || c.end <= s.start ? [s] : [{ start: s.start, end: c.start }, { start: c.end, end: s.end }].filter((part) => part.end > part.start)
      ),
    [...spans]
  );

export interface DayView<B extends Span, H extends Span> {
  axisStart: number;
  axisEnd: number;
  open: Span[];
  bookings: B[];
  holds: H[];
  /** The hours the day has. One the clocks skip is left out. */
  ticks: { value: number; label: string }[];
}

export function dayView<B extends Span, H extends Span>(
  day: DayKey,
  timeZone: string,
  week: WeekHours,
  bookings: readonly B[],
  holds: readonly H[]
): DayView<B, H> {
  const from = (startTime: string, endTime: string, daysOfWeek = EVERY_DAY) =>
    expandRecurrence({ daysOfWeek, startTime, endTime, fromDate: day, toDate: day, timeZone });

  const whole = from("00:00", "24:00");
  const dayStart = Math.min(...whole.map((s) => s.start));
  const dayEnd = Math.max(...whole.map((s) => s.end));
  const onDay = (s: Span) => s.start < dayEnd && s.end > dayStart;

  // The same expansion a save writes to deltat, so the grey bar is the time that is really open.
  const open = weekToRanges(week).flatMap((r) => from(r.startTime, r.endTime, [r.dow]));
  const booked = bookings.filter(onDay);

  const empty = open.length + booked.length === 0;
  const margin = empty ? 0 : HALF_HOUR_MS;
  const edges = (empty ? from("08:00", "20:00") : [...open, ...booked]).flatMap((s) => [s.start, s.end]);
  const axisStart = Math.max(dayStart, Math.min(...edges) - margin);
  const axisEnd = Math.min(dayEnd, Math.max(...edges) + margin);

  const clock = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const hours = HOURS.flatMap((h) => {
    const time = `${String(h).padStart(2, "0")}:00`;
    return from(time, "24:00")
      .filter((s) => clock.format(s.start) === time)
      .map((s) => ({ value: s.start, label: `${h}:00` }));
  });
  const onAxis = [...hours, { value: dayEnd, label: "24:00" }].filter((t) => t.value >= axisStart && t.value <= axisEnd);
  const step = onAxis.length > 9 ? 2 : 1;

  return { axisStart, axisEnd, open, bookings: booked, holds: holds.filter(onDay), ticks: onAxis.filter((_, i) => i % step === 0) };
}
