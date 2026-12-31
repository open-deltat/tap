import { perZone } from "@open-deltat/examples/lib/per-zone";

// A time of day as the search page handles it: minutes since midnight, in half hours, up to the
// midnight that ends the day.

export const STEP = 30;
export const DAY = 24 * 60;

const pad = (n: number) => String(n).padStart(2, "0");

/** "14:30", and "24:00" for the end of the day. */
export const clockOf = (minute: number): string => `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;

const byClock = new Map(Array.from({ length: DAY / STEP + 1 }, (_, i) => [clockOf(i * STEP), i * STEP]));

/** The minute a whole or half hour is at, or null for anything else. */
export const minuteOf = (clock: string): number | null => byClock.get(clock) ?? null;

/** Some hours of a day, `from` before `to`. */
export interface Hours {
  readonly from: number;
  readonly to: number;
}

export const ANY_TIME: Hours = { from: 0, to: DAY };
export const isAnyTime = ({ from, to }: Hours): boolean => from === 0 && to === DAY;
/** "09:00 to 13:00" */
export const hoursIn = (hours: Hours): string => (isAnyTime(hours) ? "Any time" : `${clockOf(hours.from)} to ${clockOf(hours.to)}`);

const clockFormat = perZone("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** The minute of the day at this moment, by the clock in `timeZone`. */
export function minuteIn(ms: number, timeZone: string): number {
  const parts = clockFormat(timeZone).formatToParts(ms);
  const part = (type: "hour" | "minute") => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return part("hour") * 60 + part("minute");
}

/** YYYY-MM-DD, `days` later. */
export const dayAfter = (day: string, days: number): string => new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);

/** Whether it is a day of the calendar, written YYYY-MM-DD: an address can say anything. */
export function isDay(day: string): boolean {
  const ms = Date.parse(day);
  return Number.isFinite(ms) && dayAfter(day, 0) === day;
}

export function isTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: name });
    return name !== "";
  } catch {
    return false;
  }
}
