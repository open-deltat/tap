import { ZONE_AREAS } from "../my-calendars";
import type { Temporal as TemporalTypes } from "temporal-spec";

// What every reader (read-ics.ts, read-csv.ts) turns an old calendar into: one flat list of times
// that were taken, with whatever the file says about each. Nothing here is stored.
//
// The rule for all of them: what is not surely understood is never guessed quietly. It is asked, or it
// is named in `unsure` so that its owner finds it again.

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
  /** Several where one booking takes several: two courts for one match. */
  readonly labels: Readonly<Partial<Record<LabelKind, readonly string[]>>>;
}

/** One entry of the old calendar, for its owner to find it there again. */
export interface Mention {
  /** What it is called there, or its row. */
  readonly what: string;
  /** When it starts, or null where that is not known; then `what` has whatever is written there. */
  readonly at: number | null;
}

export interface Unsure extends Mention {
  /** Goes on after `what`: "has no end". */
  readonly problem: string;
  /** Whether its time is copied all the same. Where it isn't, that time can be sold here. */
  readonly copied: boolean;
}

/** What was understood and is not copied, because its time is not taken. */
export interface LeftOut {
  readonly cancelled: readonly Mention[];
  /** Marked as "free" in the old calendar. */
  readonly free: readonly Mention[];
}

export interface Reading {
  readonly entries: readonly SourceEntry[];
  readonly leftOut: LeftOut;
  readonly unsure: readonly Unsure[];
  /** Names of time zones nobody can place. The entries written in them are in `unsure`. */
  readonly unknownZones: readonly string[];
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

/** What the owner knows an entry by. */
export const nameOf = ({ name, title }: Pick<SourceEntry, "name" | "title">): string => name ?? title ?? "a booking without a name";

/** Making one takes far longer than using it, and a file can have thousands of lines to say. */
const formats = new Map<string, Intl.DateTimeFormat>();

/** "Tue, 5 Jan 2027 at 09:00", or the day alone for an entry over whole days. */
export function sayWhen(at: number, zone: string, wholeDay = false): string {
  const key = `${zone} ${wholeDay}`;
  const format =
    formats.get(key) ?? new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short", year: "numeric", ...(!wholeDay && { hour: "2-digit", minute: "2-digit" }) });
  formats.set(key, format);
  return format.format(at);
}
