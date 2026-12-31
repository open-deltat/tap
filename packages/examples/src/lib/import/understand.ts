import { z } from "zod";
import type { WeekHours } from "../../examples/builder/schedule";
import { MAX_ITEM_NAME_LENGTH, MAX_ITEM_PEOPLE, type FloorPlanInput } from "../floor-plan";
import type { OwnCalendar } from "../formats/settings-file";
import { MAX_CALENDARS_PER_OWNER, type CreateCalendarInput } from "../my-calendars";
import { MAX_BOOKABLE_NAME_LENGTH } from "../public-bookables";
import { LIMITS } from "../site-limits";
import { notPlaced } from "./audit";
import { entryIdOf, keyOf, placesOf } from "./copy-bookings";
import { firstWeeks, type FirstWeeks, type Taken } from "./first-weeks";
import { MAX_PARTS, guessHours, guessSlotMinutes, guessSplit, shareOut, splitBy, together, type GuessedHours, type Part } from "./guess";
import type { GuessedReading } from "./read-source";
import { alsoTaken, sameName, tellRooms, type SharedCell } from "./rooms";
import { LABEL_KINDS, Temporal, isPlace, leftOutBecause, nameOf, sayDay, sayWhen, type FreeEntry, type LabelKind, type Mention, type NotUsed, type OldRows, type Read, type SourceEntry, type Unsure } from "./source";
import { placeEntries, type Span } from "./timeline";
import type { FreeLine, UnsureLine } from "./unsure";

// From what the old calendar says to what would be made here, with every guess in the open. The page
// and the assistant show the same Understanding, send back what is wrong as Choices, and get a new one.

/** Enough for eight courts booked solid for two months, and a tenth of what the store takes from all imports together. */
export const MAX_BOOKINGS = LIMITS.importedBookings;

const Zone = z.string().max(64);
/** A zone an owner can choose. */
export const isClock = (zone: string): boolean => zone === "UTC" || isPlace(zone);

/** What the owner can put right. Everything left out is guessed. */
export const ChoicesSchema = z.strictObject({
  name: z.string().max(200).optional(),
  zone: Zone.optional(),
  /** What the calendar's own names of time zones mean. */
  zones: z.record(z.string().max(200), Zone).optional(),
  /** Opening hours by weekday, 0 = Sunday. */
  week: z.record(z.string(), z.array(z.object({ start: z.string().max(5), end: z.string().max(5) })).max(12)).optional(),
  slotMinutes: z.number().int().optional(),
  capacity: z.number().int().optional(),
  /** What the rooms are told apart by; null puts everything in one calendar. */
  splitBy: z.enum(LABEL_KINDS).nullable().optional(),
  /** Whether a cell such as "Courts 1-3" is one room of that name, no particular one, or which rooms it is. */
  together: z.record(z.string().max(500), z.union([z.enum(["one", "any"]), z.array(z.string().min(1).max(200)).min(1).max(MAX_PARTS)])).optional(),
  /** The room for an entry that names none, by the entry's id. Without it, it gets one that is free. */
  roomFor: z.record(z.string().max(64), z.string().max(200)).optional(),
  /** The last day that repeating bookings are copied for. Single ones are copied however far ahead they are. */
  until: z.iso.date().optional(),
  as: z.enum(["calendars", "tables"]).optional(),
  /** Whether entries over whole days, such as holidays, close the calendar. */
  wholeDays: z.enum(["close", "leave out"]).optional(),
  /** For each entry over whole days that is marked as free, by its id: whether those days are closed all the same. Never guessed. */
  freeDays: z.record(z.string().max(64), z.enum(["close", "open"])).optional(),
  /** What the owner knows is not in the table they filled in, one to a line, or nothing where all of it is. Nobody but them can know. */
  notInTable: z.string().max(20_000).optional(),
});
export type Choices = z.infer<typeof ChoicesSchema>;

/** A calendar, or a table on its plan. `label` is what the old calendar calls it, `name` what people see here. */
export interface PlannedPart {
  readonly label: string | null;
  readonly name: string;
  readonly isTable: boolean;
  readonly entries: readonly SourceEntry[];
}
export interface PlannedCalendar {
  readonly input: Omit<CreateCalendarInput, "notOpenYet" | "floor"> & { readonly floor?: FloorPlanInput };
  readonly parts: readonly PlannedPart[];
  /** Where our own export says all about it. */
  readonly own: OwnCalendar | null;
}

/** What is made when the owner says yes. */
export interface Layout {
  readonly name: string;
  readonly zone: string;
  readonly by: LabelKind | null;
  readonly calendars: readonly PlannedCalendar[];
  /** How many bookings that writes: a day off is one for each place. */
  readonly writes: number;
  /** The last day that repeating bookings are in it for. */
  readonly until: string;
  /** Bookings that name no room and whose owner picked none (`keyOf`). */
  readonly guessed: readonly string[];
}

/** One entry of the old calendar, for its owner's eyes. */
export interface Line {
  /** Null where the time is what is not known. */
  readonly when: string | null;
  readonly what: string;
  /** The calendar or table it is on here. */
  readonly in: string | null;
  readonly note: string | null;
}
/** All of them. How many are put on a screen at once is up to whoever shows them. */
export interface Listed<L extends Line = Line> {
  readonly count: number;
  readonly lines: readonly L[];
}
const MAX_PLACES_SAID = 3;

/** An entry that is in several calendars, such as a day off for all, is one line. */
export function listed(lines: readonly Line[]): Listed {
  const same = [...Map.groupBy(lines, (l) => JSON.stringify([l.when, l.what, l.note])).values()].flatMap((group): Line[] => {
    const [line] = group;
    const places = [...new Set(group.map((l) => l.in))];
    // The same line in the same place twice is two bookings.
    if (!line || places.length < group.length) return group;
    const more = places.length - MAX_PLACES_SAID;
    return [{ ...line, in: line.in === null ? null : `${places.slice(0, MAX_PLACES_SAID).join(", ")}${more > 0 ? ` and ${more} more` : ""}` }];
  });
  return { count: same.length, lines: same };
}

/** An entry that names no room, and where it was put. A repeating one is one line, because it has one answer. */
export interface RoomlessLine extends Line {
  readonly id: string;
  /** The room it is in here. Null where its dates are in several. */
  readonly goesTo: string | null;
}
export interface Roomless extends Span {
  readonly id: string;
  readonly what: string;
  readonly goesTo: string;
  /** What that room is called here. */
  readonly in: string;
}
export const roomlessLines = (all: readonly Roomless[], zone: string): RoomlessLine[] =>
  [...Map.groupBy([...all].sort((a, b) => a.start - b.start), (r) => r.id)].flatMap(([id, dates]): RoomlessLine[] => {
    const [first] = dates;
    const rooms = new Map(dates.map((d) => [d.goesTo, d.in]));
    return first ? [{ id, when: sayWhen({ ...first, wholeDay: false }, zone), what: first.what, in: [...rooms.values()].join(", "), note: dates.length > 1 ? `the first of ${dates.length} dates` : null, goesTo: rooms.size === 1 ? first.goesTo : null }] : [];
  });

interface Placed {
  readonly entry: SourceEntry;
}
/** The order lines are read in, whichever room each is in. */
export const byTime = (a: Placed, b: Placed): number => a.entry.start - b.entry.start;

export const entryLine = (entry: SourceEntry, zone: string, more: Partial<Pick<Line, "in" | "note">> = {}): Line => ({
  when: sayWhen(entry, zone),
  what: nameOf(entry),
  in: null,
  note: null,
  ...more,
});
export const takenBy = (entry: SourceEntry): Taken => ({ start: entry.start, end: entry.end, what: nameOf(entry) });
export const mentionLine = ({ what, at }: Mention, zone: string): Line => ({ when: at && sayWhen(at, zone), what, in: null, note: null });
/** Those whose time is free here come first: that is where something can be sold twice. */
export const unsureLines = (unsure: readonly Unsure[], zone: string): UnsureLine[] =>
  [...unsure]
    .map((u) => ({ u, on: u.at?.start ?? u.day ?? null }))
    .sort((a, b) => Number(a.u.copied) - Number(b.u.copied) || (a.on ?? 0) - (b.on ?? 0))
    .map(({ u, on }) => ({ ...mentionLine(u, zone), in: u.room, note: u.said === null ? null : `“${u.said}”`, reason: u.problem, copied: u.copied, day: on === null ? null : sayDay(on, zone), ...(u.row !== undefined && { row: u.row }) }));

/** Why an entry is on none of the calendars, where no other reason is known. */
export const whyNotPlaced = (entry: SourceEntry, wholeDays: Choices["wholeDays"]): string => (entry.wholeDay && wholeDays === "leave out" ? "is over whole days, and you left those out" : "found no calendar here");

type FreeChoices = NonNullable<Choices["freeDays"]>;
/** `known` are the ids from the copy; null at the copy itself, where nothing is new. */
export const freeLines = (free: readonly FreeEntry[], choices: FreeChoices, zone: string, known: ReadonlySet<string> | null): FreeLine[] =>
  [...free]
    .sort((a, b) => a.at.start - b.at.start)
    .map((f) => {
      const wholeDay = f.days.length > 0;
      const dates = f.days.length;
      return {
        ...mentionLine({ what: f.what, at: { ...f.at, wholeDay } }, zone),
        in: f.room,
        note: dates > 1 ? `${dates} times` : null,
        id: f.id,
        wholeDay,
        choice: wholeDay ? (choices[f.id] ?? null) : null,
        isNew: known !== null && !known.has(f.id),
      };
    });
/** Their days, where the owner said they stay closed. */
export const closedDays = (free: readonly FreeEntry[], choices: FreeChoices): SourceEntry[] => free.flatMap((f) => (choices[f.id] === "close" ? f.days : []));

/** A day as 2027-06-30 and as its owner reads it. */
export interface Until {
  readonly date: string;
  readonly says: string;
}
const startOf = (date: string, zone: string): number => Temporal.PlainDate.from(date).toZonedDateTime(zone).epochMilliseconds;
export const untilOf = (date: string, zone: string): Until => ({ date, says: sayDay(startOf(date, zone), zone) });

/** Before any of them are left out for being too far ahead: the owner may want those. */
export const repeatsAhead = (entries: readonly SourceEntry[], now: number): boolean => entries.some((e) => e.series && e.end > now);

/** Without the dates of repeating entries after that day. */
export function onlyUntil(entries: readonly SourceEntry[], date: string, zone: string): SourceEntry[] {
  const over = startOf(Temporal.PlainDate.from(date).add({ days: 1 }).toString(), zone);
  return entries.filter((e) => !e.series || e.start < over);
}

/** The last day until which no more than `most` are left, or null where there are too many without the repeating ones. */
export function latestFor(entries: readonly SourceEntry[], most: number, zone: string, now: number): string | null {
  const starts = entries.filter((e) => e.series).map((e) => e.start).sort((a, b) => a - b);
  const tooMany = starts[most - (entries.length - starts.length)];
  if (tooMany === undefined || tooMany < now) return null;
  const last = Temporal.Instant.fromEpochMilliseconds(tooMany).toZonedDateTimeISO(zone).toPlainDate().subtract({ days: 1 });
  const today = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone).toPlainDate();
  return Temporal.PlainDate.compare(last, today) < 0 ? null : last.toString();
}

/** Of our own export: nothing in it is a guess, so there is nothing to put right. */
export interface OwnSummary extends Pick<GuessedSummary, "name" | "zone" | "bookings" | "first" | "last" | "overlaps" | "unsure" | "over" | "free" | "until" | "oldRows"> {
  readonly kind: "ours";
  readonly calendars: readonly (Pick<OwnCalendar, "id" | "name" | "slotMinutes" | "capacity" | "bufferMinutes" | "price" | "takesMeetingRequests" | "rules"> & {
    readonly zone: string;
    readonly week: WeekHours;
    /** On its plan, or 0 where it has none. */
    readonly tables: number;
    /** The names on its list, or none. */
    readonly people: readonly string[];
    readonly bookings: number;
    /** How many times it is closed for once. */
    readonly closed: number;
    readonly isInSearch: boolean;
  })[];
}
export type Summary = GuessedSummary | OwnSummary;

export interface GuessedSummary {
  readonly kind: GuessedReading["kind"];
  readonly name: string;
  readonly zone: string;
  readonly zoneFrom: "you" | "file" | "this browser";
  readonly hours: GuessedHours["from"] | "you";
  readonly week: WeekHours;
  readonly slotMinutes: number;
  readonly capacity: number;
  /** The most bookings there ever are at the same time in one calendar. */
  readonly most: number;
  readonly by: LabelKind | null;
  readonly as: "calendars" | "tables";
  /** `label` is what the old calendar calls it. */
  readonly parts: readonly { readonly label: string | null; readonly name: string; readonly bookings: number }[];
  /** Every way to tell rooms apart that this file offers, and how many bookings don't say which one they are for. */
  readonly ways: readonly { readonly by: LabelKind; readonly parts: number; readonly without: number }[];
  /** Bookings that don't say which room they are for, and got one that is free or that their owner picked. */
  readonly withoutPart: Listed<RoomlessLine>;
  readonly bookings: number;
  readonly first: string | null;
  readonly last: string | null;
  readonly unconfirmed: number;
  readonly wholeDays: number;
  readonly wholeDaysClose: boolean;
  /** Bookings at a time when fewer fit than there are. */
  readonly overlaps: Listed;
  /** What was not surely understood. */
  readonly unsure: Listed<UnsureLine>;
  readonly cancelled: Listed;
  readonly free: readonly FreeLine[];
  /** Rows of a table that are over already. */
  readonly over: Listed;
  readonly firstWeeks: FirstWeeks;
  /** What else is in the file and is not copied. */
  readonly notUsed: readonly NotUsed[];
  /** How many of the bookings are dates of something that repeats, and the last day those are copied for. Null where nothing does. */
  readonly repeating: number;
  readonly until: Until | null;
  /** Null where nobody had to count: every row of a file is read or stops it. */
  readonly oldRows: OldRows | null;
}

export type Ask =
  | { readonly ask: "zone" }
  /** Names of time zones in the file that nobody but its owner can place. */
  | { readonly ask: "zones"; readonly names: readonly string[] }
  /** People could book on these days, and only their owner knows whether that is right. */
  | { readonly ask: "free_days"; readonly days: readonly FreeLine[] }
  /** Rooms or calendars that nothing in the file shows to be booked at the same time. As one, each blocks the others; apart, somebody's own time can be sold twice. */
  | { readonly ask: "split"; readonly ways: readonly { readonly by: LabelKind; readonly names: readonly string[] }[] }
  | { readonly ask: "rooms"; readonly by: LabelKind; readonly cells: readonly SharedCell[] }
  /** What entries say beside the calendar they are in, and could be other calendars that come over as well. */
  | { readonly ask: "other_rooms"; readonly by: LabelKind; readonly cells: readonly SharedCell[] }
  /** With every date of the repeating ones there are too many bookings. `latest` is the last day that fits. */
  | { readonly ask: "until"; readonly bookings: number; readonly most: number; readonly latest: Until };
export type Understanding =
  | { readonly state: "asks"; readonly asks: readonly Ask[] }
  | { readonly state: "ready"; readonly summary: Summary; readonly layout: Layout };

const FALLBACK_NAME = "Bookings";

/** Names people will see, each of its own. Google names a calendar after its owner's address, which must not end up on a public page. */
export function publicNames(labels: readonly string[], maxLength: number): string[] {
  const used = new Set<string>();
  return labels.map((label) => {
    const base = label.includes("@") ? FALLBACK_NAME : label;
    const numbered = Array.from({ length: labels.length + 1 }, (_, i) => {
      const ending = i === 0 ? "" : ` ${i + 1}`;
      return `${base.slice(0, maxLength - ending.length).trim()}${ending}`;
    });
    const name = numbered.find((n) => !used.has(sameName(n))) ?? base.slice(0, maxLength);
    used.add(sameName(name));
    return name;
  });
}

const TABLE_WORDS = ["table", "tisch", "mesa", "tavolo", "tafel", "seat", "platz", "sitz"];

export interface About {
  readonly now: number;
  /** The last day repeating bookings are copied for, where the owner didn't choose one. */
  readonly until: string;
  /** The zone of the browser the owner sits at, where there is one. */
  readonly browserZone: string | null;
  /** How many more calendars this account can have. */
  readonly calendarsLeft: number;
}

const ahead = (entries: readonly SourceEntry[], now: number) => entries.filter((e) => e.end > now);

export async function understand(reading: GuessedReading, choices: Choices, about: About): Promise<Read<Understanding>> {
  const isTable = reading.kind === "table";
  const zone = choices.zone ?? reading.zone ?? about.browserZone;
  const asks: Ask[] = [
    ...(zone === null ? [{ ask: "zone" } as const] : []),
    ...(reading.unknownZones.length > 0 ? [{ ask: "zones", names: reading.unknownZones } as const] : []),
  ];
  if (asks.length > 0 || zone === null) return { ok: true, value: { state: "asks", asks } };
  const most = MAX_BOOKINGS.toLocaleString("en");
  if (reading.unsure.filter((u) => !u.copied).length > MAX_BOOKINGS) {
    return { ok: false, error: `More than ${most} entries in that file cannot be read. Export it again, or export a shorter period.` };
  }
  const chosen = choices.freeDays ?? {};
  const free = freeLines(reading.free, chosen, zone, null);
  if (free.length > MAX_BOOKINGS) return { ok: false, error: `More than ${most} entries in that file are marked as free. Export a shorter period, or without the calendar they are in.` };
  if (free.some((f) => f.wholeDay && f.choice === null)) return { ok: true, value: { state: "asks", asks: [{ ask: "free_days", days: free.filter((f) => f.wholeDay) }] } };

  const closes = choices.wholeDays !== "leave out";
  const until = choices.until ?? about.until;
  const read = onlyUntil([...reading.entries.filter((e) => closes || !e.wholeDay), ...closedDays(reading.free, chosen)], until, zone);
  // In a table every room is one room by its form.
  const tell = (kind: LabelKind) => (isTable ? { entries: read, unclear: [] } : tellRooms(read, kind, { together: choices.together ?? {} }));
  const next = ahead(read, about.now);
  /** A repeating booking without an end is one a week for good, so the owner says how far ahead is enough. */
  const askUntil = (bookings: number, error: string): Read<Understanding> => {
    // Each entry makes about as many bookings as the others.
    const latest = latestFor(next, Math.floor((MAX_BOOKINGS * next.length) / bookings), zone, about.now);
    return latest === null ? { ok: false, error } : { ok: true, value: { state: "asks", asks: [{ ask: "until", bookings, most: MAX_BOOKINGS, latest: untilOf(latest, zone) }] } };
  };
  if (next.length > MAX_BOOKINGS) return askUntil(next.length, `That is ${next.length.toLocaleString("en")} bookings still to come. ${most} is the most one account can bring over.`);

  const { possible, guess, unsure: ways } = guessSplit(read, (kind) => tell(kind).entries, isTable);
  if (choices.splitBy === undefined && ways.length > 0) return { ok: true, value: { state: "asks", asks: [{ ask: "split", ways: ways.map((w) => ({ by: w.by, names: w.parts.map((p) => p.name) })) }] } };
  const by = choices.splitBy === undefined ? (guess?.by ?? null) : choices.splitBy;
  // Without rooms told apart, one that takes two of them still takes two places where several fit.
  const told = tell(by ?? "room");
  if (told.unclear.length > 0 && (by !== null || (choices.capacity ?? 1) > 1)) return { ok: true, value: { state: "asks", asks: [{ ask: "rooms", by: by ?? "room", cells: told.unclear }] } };
  const { entries, unclear } = by === null || isTable ? { ...told, unclear: [] } : alsoTaken(told.entries, by, { together: choices.together ?? {}, rooms: splitBy(told.entries, by).parts.map((p) => p.name) });
  if (by !== null && unclear.length > 0) return { ok: true, value: { state: "asks", asks: [{ ask: "other_rooms", by, cells: unclear }] } };
  const split = by === null ? null : splitBy(entries, by);
  if (split && split.parts.length === 0) return { ok: false, error: "No booking in that file says that, so it cannot tell your rooms apart." };
  if (split && split.parts.length > MAX_PARTS) return { ok: false, error: `That would be ${split.parts.length} calendars. ${MAX_PARTS} is the most.` };

  const count = split?.parts.length ?? 1;
  const looksLikeTables = split !== null && split.parts.every((p) => TABLE_WORDS.some((w) => sameName(p.name).includes(w)));
  const as = split === null ? "calendars" : (choices.as ?? (looksLikeTables || count > about.calendarsLeft ? "tables" : "calendars"));
  if (as === "calendars" && count > about.calendarsLeft) {
    return { ok: false, error: `That needs ${count} calendars, and your account has room for ${about.calendarsLeft} more (${MAX_CALENDARS_PER_OWNER} in all). ${split ? "Bring them over as one calendar with a plan instead, or delete some first." : "Delete one first."}` };
  }
  const capacity = as === "tables" ? 1 : (choices.capacity ?? 1);

  const names = split ? publicNames(split.parts.map((p) => p.name), as === "tables" ? MAX_ITEM_NAME_LENGTH : MAX_BOOKABLE_NAME_LENGTH) : [];
  const picked = (entry: SourceEntry): string | undefined => choices.roomFor?.[entryIdOf(entry)];
  const shared: Part[] = split ? await shareOut(split, capacity, { takenOn: () => [], givenBefore: picked }) : [{ name: "", entries }];
  const [name = FALLBACK_NAME] = publicNames([choices.name?.trim() || reading.name || FALLBACK_NAME], MAX_BOOKABLE_NAME_LENGTH);
  const parts = shared.map((part, i): PlannedPart => ({ label: split ? part.name : null, name: names[i] ?? name, isTable: as === "tables", entries: ahead(part.entries, about.now) }));

  const placed = await Promise.all(parts.map((p) => placeEntries(p.entries, { capacity, turnover: 0, taken: [], placesOf: placesOf(by) })));
  const writes = placed.reduce((n, p) => n + p.bookings.length, 0);
  if (writes > MAX_BOOKINGS) {
    return askUntil(writes, `That would make ${writes.toLocaleString("en")} bookings, because one that closes a day or takes several rooms counts for each place. ${most} is the most one account can bring over. Leave the whole days out, or lower how many fit at the same time.`);
  }

  const apart = notPlaced(ahead(onlyUntil(reading.entries, until, zone), about.now), parts.flatMap((p) => p.entries));
  const unsure = unsureLines([...reading.unsure, ...apart.map((e) => leftOutBecause(e, whyNotPlaced(e, choices.wholeDays)))], zone);

  const hours = choices.week ? { week: choices.week, from: "you" as const } : guessHours(entries, zone);
  const slotMinutes = choices.slotMinutes ?? guessSlotMinutes(entries);
  const [first, last] = [next.reduce<SourceEntry | null>((a, b) => (a && a.start <= b.start ? a : b), null), next.reduce<SourceEntry | null>((a, b) => (a && a.start >= b.start ? a : b), null)];
  const nameless = new Set(split?.without.filter((e) => !e.wholeDay));
  const roomless = parts.flatMap((p) => p.entries.filter((e) => nameless.has(e)).map((entry) => ({ entry, name: p.name, label: p.label ?? p.name })));
  const guessed = roomless.filter(({ entry, label }) => picked(entry) !== label).map(({ entry }) => keyOf(entry));
  const withoutPart = roomlessLines(roomless.map(({ entry, name: room, label }) => ({ ...takenBy(entry), id: entryIdOf(entry), goesTo: label, in: room })), zone);
  const shape = { timezone: zone, week: hours.week, slotMinutes, capacity };
  const calendars: PlannedCalendar[] =
    as === "tables" ? [{ input: { ...shape, name, floor: planOf(parts) }, parts, own: null }] : parts.map((part) => ({ input: { ...shape, name: part.name }, parts: [part], own: null }));
  const layout: Layout = { name, zone, by, calendars, writes, until, guessed };
  const summary: GuessedSummary = {
    kind: reading.kind,
    name,
    zone,
    zoneFrom: choices.zone ? "you" : reading.zone ? "file" : "this browser",
    hours: hours.from,
    week: hours.week,
    slotMinutes,
    capacity,
    most: Math.max(...(split?.parts ?? [{ entries }]).map((p) => together(p.entries).most)),
    by,
    as,
    parts: parts.map((p) => ({ label: p.label, name: p.name, bookings: p.entries.length })),
    ways: possible.map((s) => ({ by: s.by, parts: s.parts.length, without: ahead(s.without, about.now).length })),
    withoutPart: { count: withoutPart.length, lines: withoutPart },
    bookings: next.length,
    first: first && sayWhen(first, zone),
    last: last && sayWhen(last, zone),
    unconfirmed: next.filter((e) => e.unconfirmed).length,
    wholeDays: ahead(reading.entries, about.now).filter((e) => e.wholeDay).length,
    wholeDaysClose: closes,
    overlaps: listed(
      placed
        .flatMap((p, i) => p.crowded.map(({ entry }) => ({ entry, in: split ? (parts[i]?.name ?? null) : null })))
        .sort(byTime)
        .map((x) => entryLine(x.entry, zone, { in: x.in }))
    ),
    unsure: { count: unsure.length, lines: unsure },
    cancelled: listed(reading.leftOut.cancelled.map((m) => mentionLine(m, zone))),
    free,
    over: listed(reading.leftOut.over.map((m) => mentionLine(m, zone))),
    firstWeeks: firstWeeks(parts.map((p) => ({ name: split ? p.name : null, taken: p.entries.map(takenBy) })), zone, about.now),
    notUsed: reading.notUsed,
    repeating: next.filter((e) => e.series).length,
    until: repeatsAhead(reading.entries, about.now) ? untilOf(until, zone) : null,
    oldRows: reading.oldRows ?? null,
  };
  return { ok: true, value: { state: "ready", summary, layout } };
}

const TABLE_SIZE = 6;
const GAP = 3;

/** The tables in rows, to be put where they really stand in the plan editor afterwards. */
export function planOf(parts: readonly PlannedPart[]): FloorPlanInput {
  const perRow = Math.ceil(Math.sqrt(parts.length));
  const rows = Math.ceil(parts.length / perRow);
  const side = (n: number) => n * (TABLE_SIZE + GAP) + GAP;
  return {
    width: side(perRow),
    height: side(rows),
    items: parts.map((part, i) => ({
      name: part.name,
      people: Math.min(MAX_ITEM_PEOPLE, Math.max(1, ...part.entries.map((e) => e.people ?? 1))),
      width: TABLE_SIZE,
      height: TABLE_SIZE,
      x: GAP + (i % perRow) * (TABLE_SIZE + GAP),
      y: GAP + Math.floor(i / perRow) * (TABLE_SIZE + GAP),
    })),
  };
}
