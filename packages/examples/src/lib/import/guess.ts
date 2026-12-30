import type { WeekHours } from "../../examples/builder/schedule";
import { ALLOWED_SLOT_MINUTES } from "../bookable-service";
import { DEFAULT_WEEK } from "../my-calendars";
import { sameName } from "./rooms";
import { LABEL_KINDS, Temporal, type LabelKind, type SourceEntry } from "./source";
import { createTimeline, crowding, type Span } from "./timeline";
import { takeTurns } from "./turns";

// What an export doesn't say and the bookings in it show: when the place is open, how long a booking
// is, and whether it is one calendar or several rooms. Every guess is shown before anything is made,
// and the owner can put it right.

const MIN = 60_000;
const HALF_HOUR = 30;
const DAY_MINUTES = 24 * 60;
/** Below this, a few odd bookings would pass for opening hours. */
const ENOUGH_TO_GUESS = 8;
/** A rental over night says nothing about a counter's hours. */
const LONGEST_TO_GUESS_FROM = 12 * 60 * MIN;

const hhmm = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const at = <T>(sorted: readonly T[], share: number): T | undefined => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];

export interface GuessedHours {
  readonly week: WeekHours;
  /** Whether the bookings showed them, or there were too few and these are the usual office hours. */
  readonly from: "bookings" | "too few bookings";
}

/** Open from the earliest to the latest booking of each weekday, without the rare ones at odd hours. */
export function guessHours(entries: readonly SourceEntry[], zone: string): GuessedHours {
  const timed = entries.filter((e) => !e.wholeDay && e.end - e.start <= LONGEST_TO_GUESS_FROM);
  if (timed.length < ENOUGH_TO_GUESS) return { week: DEFAULT_WEEK, from: "too few bookings" };
  const local = timed.map(({ start, end }) => {
    const from = Temporal.Instant.fromEpochMilliseconds(start).toZonedDateTimeISO(zone);
    const opens = from.hour * 60 + from.minute;
    // Past midnight counts to midnight: the owner adds the hours of the next day, which only they know.
    return { dow: from.dayOfWeek % 7, opens, closes: Math.min(DAY_MINUTES, opens + Math.round((end - start) / MIN)) };
  });
  const days = Map.groupBy(local, (l) => l.dow);
  const busiest = Math.max(...[...days.values()].map((d) => d.length));
  const week = Object.fromEntries(
    [...days].flatMap(([dow, bookings]) => {
      if (bookings.length < Math.max(2, busiest * 0.05)) return [];
      const opens = at(bookings.map((b) => b.opens).sort((a, b) => a - b), 0.02) ?? 0;
      const closes = at(bookings.map((b) => b.closes).sort((a, b) => a - b), 0.98) ?? DAY_MINUTES;
      const [from, to] = [Math.floor(opens / HALF_HOUR) * HALF_HOUR, Math.min(DAY_MINUTES, Math.ceil(closes / HALF_HOUR) * HALF_HOUR)];
      return [[dow, [{ start: hhmm(from), end: hhmm(to) }]]];
    })
  );
  return Object.keys(week).length > 0 ? { week, from: "bookings" } : { week: DEFAULT_WEEK, from: "too few bookings" };
}

/** The usual length of a booking, as the nearest one a calendar here can have. */
export function guessSlotMinutes(entries: readonly SourceEntry[]): number {
  const lengths = Map.groupBy(entries.filter((e) => !e.wholeDay), (e) => Math.round((e.end - e.start) / MIN));
  const [usual] = [...lengths].sort(([a, x], [b, y]) => y.length - x.length || a - b);
  const minutes = usual?.[0] ?? 30;
  return [...ALLOWED_SLOT_MINUTES].sort((a, b) => Math.abs(a - minutes) - Math.abs(b - minutes) || a - b)[0] ?? 30;
}

/** From here on, bookings at the same time are how the place works and no mistake in the old calendar. */
const OFTEN = 0.2;

/** Bookings at the same time: how many, and whether that is usual. It never decides how many fit, because a double booking looks the same. */
export function together(entries: readonly SourceEntry[]): { most: number; overlapping: number; usual: boolean } {
  const timed = entries.filter((e) => !e.wholeDay);
  const { overlapping, most } = crowding(timed);
  return { most, overlapping, usual: timed.length > 0 && overlapping / timed.length >= OFTEN };
}

export interface Part {
  readonly name: string;
  readonly entries: readonly SourceEntry[];
}

export interface Split {
  readonly by: LabelKind;
  readonly parts: readonly Part[];
  /** Entries that don't say which one they are for. */
  readonly without: readonly SourceEntry[];
  /** Bookings that still share time with another once they are apart. */
  readonly overlapping: number;
}

export const MAX_PARTS = 300;

export function splitBy(entries: readonly SourceEntry[], by: LabelKind): Split {
  const labelled = entries.flatMap((entry) => (entry.labels[by] ?? []).map((name) => ({ name, entry })));
  const parts = [...Map.groupBy(labelled, (l) => sameName(l.name)).values()]
    .map((group): Part => ({ name: group[0]?.name ?? "", entries: group.map((l) => l.entry) }))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  return {
    by,
    parts,
    without: entries.filter((e) => e.labels[by] === undefined),
    overlapping: parts.reduce((n, p) => n + crowding(p.entries.filter((e) => !e.wholeDay)).overlapping, 0),
  };
}

export interface Splits {
  /** Every way that gives at least two. */
  readonly possible: readonly Split[];
  readonly guess: Split | null;
  /** Ways that only the owner can say yes or no to. None where one is guessed. */
  readonly unsure: readonly Split[];
}

/** Most entries that name a place are somebody's appointments there, so places are not asked about. They can still be chosen. */
const ASKED_ABOUT: readonly LabelKind[] = ["room", "calendar"];

/**
 * One calendar or several. A table (`isTable`) with several rooms means several, and so does what
 * explains why so many bookings are at the same time. Otherwise two calendars can be two treatment
 * rooms, or one person's work and home: apart, each would sell the times the other has taken. So
 * rooms and calendars that most bookings name are `unsure`. `toldBy` gives the entries with the rooms
 * of that kind taken apart.
 */
export function guessSplit(entries: readonly SourceEntry[], toldBy: (by: LabelKind) => readonly SourceEntry[], isTable: boolean): Splits {
  const possible = LABEL_KINDS.map((by) => splitBy(toldBy(by), by)).filter(({ parts }) => parts.length >= 2 && parts.length <= MAX_PARTS);
  const all = together(entries);
  const mostlyNamed = possible.filter((split) => split.without.length <= entries.length * 0.3);
  const guess = isTable ? possible[0] : mostlyNamed.find((split) => all.usual && split.overlapping < all.overlapping / 2);
  return { possible, guess: guess ?? null, unsure: guess ? [] : mostlyNamed.filter((split) => ASKED_ABOUT.includes(split.by)) };
}

export interface Known {
  /** What is booked on a part already, besides these entries. */
  readonly takenOn: (part: string) => readonly Span[];
  /** The part an entry was given the last time, which it keeps, or that its owner picked for it. */
  readonly givenBefore: (entry: SourceEntry) => string | undefined;
}

/**
 * Give the entries that name no room one that is free then. Where they really go, only the owner
 * knows; but as many places are taken as were sold. A day off without a room is a day off for all.
 */
export async function shareOut({ parts, without }: Pick<Split, "parts" | "without">, capacity: number, known: Known): Promise<Part[]> {
  const lines = parts.map((part) => {
    const timeline = createTimeline<Span>(capacity);
    [...known.takenOn(part.name), ...part.entries].forEach((e) => timeline.put(e));
    return { part, timeline, extra: [] as SourceEntry[] };
  });
  const turn = takeTurns();
  const timed = without.filter((e) => !e.wholeDay).sort((a, b) => a.start - b.start || (a.uid < b.uid ? -1 : 1));
  const given = timed.map((entry) => ({ entry, before: known.givenBefore(entry) }));
  // Those that have a place first, so that a new one never takes it.
  for (const { entry, before } of [...given.filter((g) => g.before !== undefined), ...given.filter((g) => g.before === undefined)]) {
    await turn();
    const isFree = ({ timeline }: (typeof lines)[number]) => {
      const [open] = timeline.open(entry);
      return open?.start === entry.start && open.end === entry.end;
    };
    const line = lines.find((l) => l.part.name === before) ?? lines.find(isFree) ?? lines[0];
    line?.timeline.put(entry);
    line?.extra.push(entry);
  }
  const closed = without.filter((e) => e.wholeDay);
  return lines.map(({ part, extra }) => ({ name: part.name, entries: [...part.entries, ...extra, ...closed] }));
}
