import type { Answer } from "../booking-questions";
import { ZONE_AREAS } from "../my-calendars";
import type { Temporal as TemporalTypes } from "temporal-spec";

// What every reader (read-ics.ts, strict-table.ts) turns an old calendar into: one flat list of times
// that were taken, with whatever the file says about each. Nothing here is stored.
//
// The rule for all of them: nothing in the file is passed over without a word. What is not surely
// understood is asked, or named in `unsure` so that its owner finds it again, and what the reading has
// no use for is named in `notUsed`.

/** Temporal is built into the runtime this app is served with, but not yet into TypeScript's library. */
export const { Temporal } = globalThis as unknown as { Temporal: typeof TemporalTypes };

/** What a file can say about where a booking belongs, in the order a split is guessed from. */
export const LABEL_KINDS = ["room", "calendar", "staff", "place"] as const;
export type LabelKind = (typeof LABEL_KINDS)[number];

/** A time as its owner reads it. */
export interface When {
  readonly start: number;
  /** Null where the file doesn't say. */
  readonly end: number | null;
  /** Entered as whole days, not as a time: a holiday, a day off. */
  readonly wholeDay: boolean;
}

export interface SourceEntry extends When {
  /** The same in every export of the same booking. */
  readonly uid: string;
  readonly end: number;
  /** One date of something that repeats. How far ahead those are copied is up to the owner. */
  readonly series: boolean;
  /** Tentative in the old calendar. */
  readonly unconfirmed: boolean;
  readonly title: string | null;
  readonly name: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly people: number | null;
  /** What its owner saw beside it here before. Only in our own export (own-export.ts). */
  readonly note?: string | null;
  /** What the guest had answered there. Only in our own export too. */
  readonly answers?: readonly Answer[];
  /** How many places it takes, where the file says so. */
  readonly places?: number;
  /** Several where one booking takes several: two courts for one match. */
  readonly labels: Readonly<Partial<Record<LabelKind, readonly string[]>>>;
}

/** One entry of the old calendar, for its owner to find it there again. */
export interface Mention {
  /** What it is called there, or its row. */
  readonly what: string;
  /** Null where that is not known; then `what` has whatever is written there. */
  readonly at: When | null;
}

export interface Unsure extends Mention {
  /** Goes on after `what`: "has no end". The same words for the same reason, which is what they are grouped by. */
  readonly problem: string;
  /** What stands there and could not be read. */
  readonly said: string | null;
  /** Whether its time is copied all the same. Where it isn't, that time can be sold here. */
  readonly copied: boolean;
  /** The room it is for, as it stands there. */
  readonly room: string | null;
  /** Where the day is clear and the time is not. */
  readonly day?: number | null;
  /** Which row of the old table it is. */
  readonly row?: number;
}

/** What became of the rows of a table that an assistant read. */
export interface OldRows {
  readonly total: number;
  /** Rows that a booking was read from, and how many bookings those are. */
  readonly copied: number;
  readonly bookings: number;
}

/** Something in the file that a copy goes without: a column, the descriptions, a kind of entry. */
export interface NotUsed {
  readonly what: string;
  readonly example: string | null;
}

/** What was understood and is not copied, because its time is not taken. */
export interface LeftOut {
  readonly cancelled: readonly Mention[];
  /** Rows of a table for a time that is over. A wrong year ends up here. */
  readonly over: readonly Mention[];
}

/**
 * Marked as "free" in the old calendar. Google writes every entry over whole days like that unless its
 * owner changes it, so a holiday looks the same as a birthday, and only they can tell the two apart.
 */
export interface FreeEntry extends Mention {
  /** The same in every export for as long as it says the same. */
  readonly id: string;
  /** The next date of it. */
  readonly at: When;
  readonly room: string | null;
  /** Every date it has, as what would be copied if those days are closed. None where it has a time of day. */
  readonly days: readonly SourceEntry[];
}

export interface Reading {
  readonly entries: readonly SourceEntry[];
  readonly free: readonly FreeEntry[];
  readonly leftOut: LeftOut;
  readonly unsure: readonly Unsure[];
  readonly notUsed: readonly NotUsed[];
  /** Names of time zones nobody can place. The entries written in them are in `unsure`. */
  readonly unknownZones: readonly string[];
  /** The time zone the file names, or null. */
  readonly zone: string | null;
  readonly name: string | null;
  /** Only where an assistant read the table, because then nobody else has counted. */
  readonly oldRows?: OldRows;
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
/** A single entry further off than this is a typing mistake. */
export const FURTHEST_YEARS = 5;
export const FURTHEST_MS = FURTHEST_YEARS * 365 * 86_400_000;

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

/** An entry that is read and understood, and still not copied. */
export const leftOutBecause = (entry: SourceEntry, problem: string, room = entry.labels.room?.join(", ") ?? null): Unsure => ({ what: nameOf(entry), at: entry, problem, said: null, copied: false, room });

/** The night the clocks go forward is an hour shorter. */
export const SHORTEST_DAY_MS = 23 * 3_600_000;

/** From midnight to midnight, however it was entered. */
export function isWholeDays({ start, end }: Pick<SourceEntry, "start" | "end">, zone: string): boolean {
  const isMidnight = (at: number) => Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone).startOfDay().epochMilliseconds === at;
  return end - start >= SHORTEST_DAY_MS && isMidnight(start) && isMidnight(end);
}

const DAY_AND_MONTH = { weekday: "short", day: "numeric", month: "short" } as const;
const FORMATS = { day: { ...DAY_AND_MONTH, year: "numeric" }, "day and month": DAY_AND_MONTH, year: { year: "numeric" }, time: { hour: "2-digit", minute: "2-digit" } } as const;
/** Making one takes far longer than using it, and a file can have thousands of lines to say. */
const formats = new Map<string, Intl.DateTimeFormat>();

const say = (at: number, zone: string, as: keyof typeof FORMATS): string => {
  const key = `${zone} ${as}`;
  const format = formats.get(key) ?? new Intl.DateTimeFormat("en-GB", { timeZone: zone, ...FORMATS[as] });
  formats.set(key, format);
  return format.format(at);
};

/** "Tue, 5 Jan 2027" */
export const sayDay = (at: number, zone: string): string => say(at, zone, "day");
/** "09:00" */
export const sayTime = (at: number, zone: string): string => say(at, zone, "time");

/** "Mon 1 Feb to Thu 4 Feb 2027, whole days". `end` is the midnight after the last of them, which nobody would call a day of it. */
function sayDays(start: number, end: number, zone: string): string {
  const last = end - 1;
  // Without the comma after the weekday: in a span it reads as if something ended there.
  const day = (at: number) => say(at, zone, "day and month").replace(",", "");
  const [from, to] = [day(start), day(last)];
  const [year, lastYear] = [say(start, zone, "year"), say(last, zone, "year")];
  return from === to && year === lastYear ? `${from} ${year}, whole day` : `${from}${year === lastYear ? "" : ` ${year}`} to ${to} ${lastYear}, whole days`;
}

/** "Tue, 5 Jan 2027, 09:00 to 10:00", with the day of the end where that is another, or the days alone for whole days. */
export function sayWhen({ start, end, wholeDay }: When, zone: string): string {
  if (end !== null && (wholeDay || isWholeDays({ start, end }, zone))) return sayDays(start, end, zone);
  const first = sayDay(start, zone);
  if (wholeDay) return first;
  const from = `${first}, ${say(start, zone, "time")}`;
  if (end === null) return from;
  const last = sayDay(end, zone);
  return `${from} to ${last === first ? "" : `${last}, `}${say(end, zone, "time")}`;
}
