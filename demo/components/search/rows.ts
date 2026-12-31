import type { Hours } from "@/components/search/clock";

// What the search page draws: one row per place, with its free times by day. Made on the server
// (answer.ts) by the clock of each place, so the browser only compares numbers.

export interface RowTime {
  readonly at: number;
  /** Of its day, by the clock there. */
  readonly minute: number;
  /** The room or screen, at an example that has several. */
  readonly on?: string;
}

export interface RowDay {
  /** YYYY-MM-DD */
  readonly key: string;
  /** "Sat 3 Jan" */
  readonly label: string;
  /** Soonest first. Never empty. */
  readonly times: readonly RowTime[];
}

/** Whose place it is, which decides what has to be said about it. */
export type RowSource =
  | { readonly kind: "here" }
  /** On somebody else's server, as it was `asOf`. */
  | { readonly kind: "elsewhere"; readonly website: string; readonly server: string; readonly asOf: string }
  /** One of this site's own examples: nobody's business. */
  | { readonly kind: "example" };

export interface Row {
  readonly key: string;
  /** Written by the owner, as is `place`. */
  readonly name: string;
  readonly place: string | null;
  readonly km: number | null;
  readonly kind: string;
  readonly price: string;
  readonly minutes: number;
  /** Which times the owner confirms before they are booked. */
  readonly asks: "every" | "soon" | "none";
  readonly source: RowSource;
  /** Its page, opened at a time or on a day. */
  readonly page: { readonly href: string; readonly opens: "time" | "day" };
  readonly days: readonly RowDay[];
}

export interface Free {
  readonly day: RowDay;
  readonly time: RowTime;
}

const fits = (row: Row, { from, to }: Hours) => (time: RowTime) => time.minute >= from && time.minute + row.minutes <= to;

/** The first free time in these hours of any day. */
export function firstFree(row: Row, hours: Hours): Free | null {
  const day = row.days.find((d) => d.times.some(fits(row, hours)));
  const time = day?.times.find(fits(row, hours));
  return day && time ? { day, time } : null;
}

export const freeIn = (row: Row, day: RowDay, hours: Hours): readonly RowTime[] => day.times.filter(fits(row, hours));

/** The day a row shows: the first with a time in these hours, else its first. */
export const dayOf = (row: Row, hours: Hours): RowDay | null => firstFree(row, hours)?.day ?? row.days[0] ?? null;

export function hrefOf({ page }: Row, { day, time }: Free): string {
  const [path, asked] = page.href.split("?");
  const params = new URLSearchParams(asked);
  if (page.opens === "day") params.set("day", day.key);
  else params.set("at", String(time.at));
  if (time.on !== undefined) params.set("on", time.on);
  return `${path}?${params.toString()}`;
}

/** Times that touch, as stretches of the day in minutes: a lane is drawn from few pieces. */
export function stretches(times: readonly RowTime[], minutes: number): Hours[] {
  return times.reduce<Hours[]>((done, { minute }) => {
    const last = done.at(-1);
    return last && minute <= last.to ? [...done.slice(0, -1), { from: last.from, to: Math.max(last.to, minute + minutes) }] : [...done, { from: minute, to: minute + minutes }];
  }, []);
}

export const distanceOf = (km: number): string => `${km < 1 ? "under 1" : km.toFixed(km < 10 ? 1 : 0)} km away`;

/** "2 h 14 min", "2 days 17 h". */
export function waitOf(ms: number): string {
  const minutes = Math.max(0, Math.ceil(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  if (hours < 48) return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
  const [days, over] = [Math.floor(hours / 24), hours % 24];
  return over === 0 ? `${days} days` : `${days} days ${over} h`;
}
