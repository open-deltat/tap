import type { Slot } from "@open-deltat/examples/lib/slots";
import { CITIES } from "@open-deltat/examples/lib/places";
import { dayKeyIn } from "@/components/booking/open-days";
import { ANY_TIME, dayAfter, minuteIn, type Hours } from "@/components/search/clock";
import type { SearchForm } from "@/components/search/search-request";

// What the search form holds before anybody typed: a search that finds something, so that the first
// press shows how it works. It is made from what the browser says anyway, its time zone and its
// clock. Where somebody really is, is asked only when they press for it.

const HOUR = 60;
/** Long enough to choose from, short enough to be a plan. */
const LENGTH = 4 * HOUR;
/** Nobody looks for something to do at six in the morning. */
const EARLIEST = 8 * HOUR;
const LATEST_START = 20 * HOUR;
/** A meal has to fit into what is open, with a little to choose. */
const OPEN_FOR_MS = 2 * 3_600_000;

const HOME = "Cologne";

/** The city a time zone is named after, where the search knows it. */
export function cityOf(timeZone: string): string {
  const name = timeZone.split("/").at(-1)?.replaceAll("_", " ");
  return CITIES.find((c) => c.name === name)?.name ?? HOME;
}

export interface ComingHours extends Hours {
  readonly day: "today" | "tomorrow";
}

/**
 * The next four hours of an ordinary day by the clock in `timeZone`, but hours in which something is
 * open: `open` is when the examples are. Without anything open it is simply the next four hours.
 */
export function comingHours(now: number, timeZone: string, open: readonly Slot[]): ComingHours {
  const next = Math.ceil((minuteIn(now, timeZone) + 1) / HOUR) * HOUR;
  const starts = (first: number) => Array.from({ length: Math.max(0, (LATEST_START - first) / HOUR + 1) }, (_, i) => first + i * HOUR);
  const midnight = now - minuteIn(now, timeZone) * 60_000 - (now % 60_000);
  const windows = [
    ...starts(Math.max(EARLIEST, next)).map((from) => ({ day: "today" as const, from, to: from + LENGTH })),
    ...starts(EARLIEST).map((from) => ({ day: "tomorrow" as const, from, to: from + LENGTH })),
  ];
  const isOpen = ({ day, from, to }: ComingHours) => {
    const start = midnight + ((day === "tomorrow" ? 24 * HOUR : 0) + from) * 60_000;
    return open.some((o) => Math.min(o.end, start + (to - from) * 60_000) - Math.max(o.start, start) >= OPEN_FOR_MS);
  };
  return windows.find(isOpen) ?? windows[0] ?? { day: "tomorrow", from: 12 * HOUR, to: 16 * HOUR };
}

/** The form for a visitor whose browser is in `timeZone`. */
export function firstTry(now: number, timeZone: string, open: readonly Slot[]): SearchForm {
  const { day, from, to } = comingHours(now, timeZone, open);
  const when = day === "today" ? { when: "today" as const, day: "" } : { when: "day" as const, day: dayAfter(dayKeyIn(now, timeZone), 1) };
  return { ...ANYWHERE, ...when, near: cityOf(timeZone), from, to, zone: timeZone };
}

/** The same where the browser has not said anything yet, or never will. It finds something as well. */
export const ANYWHERE: SearchForm = { near: HOME, km: 10, kind: null, when: "week", day: "", ...ANY_TIME, price: "", people: "", zone: "" };
