import { timesIn, type Timetable } from "@open-deltat/examples/lib/offered-times";
import type { Slot } from "./slots";

/** A day in the calendar's own time zone, as YYYY-MM-DD. Sorts as text in date order. */
export type DayKey = string;

export function dayKeyIn(ms: number, timeZone: string): DayKey {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(ms);
  const part = (type: "year" | "month" | "day") => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** What getPublicOpenTime reads. */
interface Open {
  readonly horizonDays: number;
  readonly turnoverMinutes: number;
  readonly spans: readonly Slot[];
}

/**
 * The times to book from now on, by the calendar's day. A day is open exactly when it has one here:
 * the list of times and the month's open days come from this one read, so they cannot disagree and a
 * held or booked time never shows as free.
 */
export const slotsByDay = (calendar: Timetable, { spans, turnoverMinutes, horizonDays }: Open, now: number): ReadonlyMap<DayKey, Slot[]> =>
  byDayIn(timesIn(spans, calendar, turnoverMinutes, { start: now, end: now + (horizonDays + 1) * 86_400_000 }), calendar.timezone);

function byDayIn(slots: readonly Slot[], timeZone: string): ReadonlyMap<DayKey, Slot[]> {
  // Each slot's day is worked out once: a round-the-clock calendar has thousands of slots in one read.
  const keyed = slots.map((slot) => ({ slot, key: dayKeyIn(slot.start, timeZone) }));
  const keys = [...new Set(keyed.map(({ key }) => key))].sort();
  return new Map(keys.map((day) => [day, keyed.filter(({ key }) => key === day).map(({ slot }) => slot)]));
}

/** The first day from `today` with a free slot, or null when the read has none. */
export function firstOpenDay(byDay: ReadonlyMap<DayKey, Slot[]>, today: DayKey): DayKey | null {
  return [...byDay.keys()].sort().find((key) => key >= today) ?? null;
}

/** The day asked for in the link (after signing in) when it still has a slot, else the first open day. */
export function openingDay(byDay: ReadonlyMap<DayKey, Slot[]>, today: DayKey, requested: string | null): DayKey | null {
  return requested !== null && requested >= today && byDay.has(requested) ? requested : firstOpenDay(byDay, today);
}

export const noFreeTimesMessage = (horizonDays: number): string =>
  `No free times in the next ${Math.floor(horizonDays / 7)} weeks.`;

// The date picker works in the viewer's local dates. A calendar day is shown on the picker cell with
// the same year, month and day, whatever the viewer's zone, so the two map by their parts.
export const keyOfPickerDate = (date: Date): DayKey =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

export function pickerDateOf(key: DayKey): Date {
  const [year = 0, month = 1, day = 1] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}
