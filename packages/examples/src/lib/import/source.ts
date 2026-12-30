import { ZONE_AREAS } from "../my-calendars";
import type { Temporal as TemporalTypes } from "temporal-spec";

// What every reader (read-ics.ts, read-csv.ts) turns an old calendar into: one flat list of times
// that were taken, with whatever the file says about each. Nothing here is stored.

/** Temporal is built into the runtime this app is served with, but not yet into TypeScript's library. */
export const { Temporal } = globalThis as unknown as { Temporal: typeof TemporalTypes };

/** What a file can say about where a booking belongs, in the order a split is guessed from. */
export const LABEL_KINDS = ["room", "calendar", "staff", "place"] as const;
export type LabelKind = (typeof LABEL_KINDS)[number];

export interface SourceEntry {
  /** The same in every export of the same booking. */
  readonly uid: string;
  readonly start: number;
  readonly end: number;
  /** Entered as whole days, not as a time: a holiday, a day off. */
  readonly wholeDay: boolean;
  /** Tentative in the old calendar. */
  readonly unconfirmed: boolean;
  readonly title: string | null;
  readonly name: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly people: number | null;
  readonly labels: Readonly<Partial<Record<LabelKind, string>>>;
}

/** What was understood and is not copied. */
export interface LeftOut {
  readonly cancelled: number;
  /** Marked as "free" in the old calendar. */
  readonly free: number;
  /** Entries without a length, such as reminders. */
  readonly noLength: number;
}

export interface Reading {
  readonly entries: readonly SourceEntry[];
  readonly leftOut: LeftOut;
  /** Entries that could not be understood, in words for the owner. Their times are not copied, so they always see this. */
  readonly unreadable: readonly string[];
  /** The time zone the file names, or null. */
  readonly zone: string | null;
  readonly name: string | null;
}

export interface Window {
  /** Occurrences before this are not read. A few months of the past show when the place is really open. */
  readonly from: number;
  readonly now: number;
  /** How far repeating entries are written out. Single ones are read however far ahead they are. */
  readonly until: number;
}

export type Read<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

/** A year holds a yearly booking once. Longer is a mistake in the file far more often than a booking. */
export const MAX_ENTRY_MS = 366 * 86_400_000;
export const MAX_ENTRIES = 50_000;

export const TOO_MANY = `That calendar has more than ${MAX_ENTRIES.toLocaleString("en")} entries in this period. Export a shorter one.`;

export const isZone = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

/** A zone a calendar here can have: a place whose clock it follows, never an offset or an old short name. */
export const isPlace = (zone: string): boolean => ZONE_AREAS.some((area) => zone.startsWith(`${area}/`)) && isZone(zone);

/** "Tue 5 Jan 2027, 09:00", for messages about one entry. */
export const sayWhen = (at: number, zone: string): string =>
  new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(at);
