import { dayIn, isOpenAt, type Opening } from "@open-deltat/examples/lib/booking-rules";
import { timesIn, type Timetable } from "@open-deltat/examples/lib/offered-times";
import type { Slot } from "./slots";

/** A day in the calendar's own time zone, as YYYY-MM-DD. Sorts as text in date order. */
export type DayKey = string;

export const dayKeyIn = (ms: number, timeZone: string): DayKey => dayIn(timeZone)(ms);

/** What getPublicOpenTime reads. */
interface Open {
  readonly opening: Opening;
  readonly turnoverMinutes: number;
  readonly spans: readonly Slot[];
}

/** The days a visitor can see on one calendar, from one read. */
export interface OpenDays {
  /**
   * The times to book from now on, by the calendar's day. A day is open exactly when it has one here:
   * the list of times and the month's open days come from this one read, so they cannot disagree and a
   * held or booked time never shows as free.
   */
  readonly byDay: ReadonlyMap<DayKey, readonly Slot[]>;
  /** Days with free time on which the owner takes no more bookings. */
  readonly full: ReadonlySet<DayKey>;
  /** The first moment that can be booked. Not before `until` where the owner's rules leave no time. */
  readonly from: number;
  /** From here on nothing can be booked yet. */
  readonly until: number;
}

export function openDays(calendar: Timetable, { spans, turnoverMinutes, opening }: Open, now: number): OpenDays {
  const isOpen = isOpenAt({ ...opening, full: [] }, calendar.timezone);
  const slots = timesIn(spans, calendar, turnoverMinutes, { start: now, end: opening.until }).filter((slot) => isOpen(slot.start));
  // Each slot's day is worked out once: a round-the-clock calendar has tens of thousands in one read.
  const day = dayIn(calendar.timezone);
  const days = slots.reduce((all, slot) => {
    const key = day(slot.start);
    const there = all.get(key);
    if (there) there.push(slot);
    else all.set(key, [slot]);
    return all;
  }, new Map<DayKey, Slot[]>());
  const isFull = (key: DayKey) => opening.full.includes(key);
  return {
    byDay: new Map([...days].filter(([key]) => !isFull(key))),
    full: new Set([...days.keys()].filter(isFull)),
    from: opening.from,
    until: opening.until,
  };
}

/** The first day from `today` with a free slot, or null when the read has none. */
export function firstOpenDay(byDay: OpenDays["byDay"], today: DayKey): DayKey | null {
  return [...byDay.keys()].sort().find((key) => key >= today) ?? null;
}

/** The day asked for in the link (after signing in) when it still has a slot, else the first open day. */
export function openingDay(byDay: OpenDays["byDay"], today: DayKey, requested: string | null): DayKey | null {
  return requested !== null && requested >= today && byDay.has(requested) ? requested : firstOpenDay(byDay, today);
}

/** Said once, for a calendar that has nothing on any day. */
export function noFreeTimesMessage({ full, from, until }: OpenDays, timeZone: string, locale: string, now: number): string {
  if (until <= Math.max(from, now)) return "Nothing can be booked here at the moment.";
  const last = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", timeZone }).format(until - 1);
  return `${full.size > 0 ? "Everything is full" : "No free times"} until ${last}.`;
}

// The date picker works in the viewer's local dates. A calendar day is shown on the picker cell with
// the same year, month and day, whatever the viewer's zone, so the two map by their parts.
export const keyOfPickerDate = (date: Date): DayKey =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

export function pickerDateOf(key: DayKey): Date {
  const [year = 0, month = 1, day = 1] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}
