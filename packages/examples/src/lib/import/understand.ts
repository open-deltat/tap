import { z } from "zod";
import type { WeekHours } from "../../examples/builder/schedule";
import { MAX_ITEM_NAME_LENGTH, MAX_ITEM_PEOPLE, type FloorPlanInput } from "../floor-plan";
import { MAX_CALENDARS_PER_OWNER } from "../my-calendars";
import { MAX_BOOKABLE_NAME_LENGTH } from "../public-bookables";
import { placesOf } from "./copy-bookings";
import { MAX_PARTS, NOTHING_KNOWN, guessHours, guessSlotMinutes, guessSplit, shareOut, splitBy, together, type GuessedHours, type Part } from "./guess";
import { CSV_FIELDS, END_DATE_ANSWERS, OTHER_USES, type CsvAsk, type CsvColumns } from "./read-csv";
import type { SourceReading } from "./read-source";
import { PATTERNS } from "./repeats";
import { sameName, tellRooms, type SharedCell } from "./rooms";
import { LABEL_KINDS, Temporal, isPlace, nameOf, sayDay, sayWhen, type LabelKind, type Mention, type NotUsed, type Read, type SourceEntry, type Unsure } from "./source";
import { placeEntries } from "./timeline";
import { notCopied, type UnsureLine } from "./unsure";

// From what the old calendar says to what would be made here, with every guess in the open. The page
// and the assistant show the same Understanding, send back what is wrong as Choices, and get a new one.

/** Enough for eight courts booked solid for two months, and a tenth of what the store takes from all imports together. */
export const MAX_BOOKINGS = 5_000;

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
  /** The last day that repeating bookings are copied for. Single ones are copied however far ahead they are. */
  until: z.iso.date().optional(),
  as: z.enum(["calendars", "tables"]).optional(),
  /** Whether entries over whole days, such as holidays, close the calendar. */
  wholeDays: z.enum(["close", "leave out"]).optional(),
  csv: z
    .strictObject({
      columns: z.partialRecord(z.enum(CSV_FIELDS), z.string().max(200)).optional(),
      startColumn: z.string().max(200).optional(),
      dayFirst: z.boolean().optional(),
      lengthMinutes: z.number().int().min(5).max(24 * 60).optional(),
      lengthUnit: z.enum(["minutes", "hours"]).optional(),
      others: z.record(z.string().max(500), z.enum(["ignore", "leave out", ...OTHER_USES])).optional(),
      words: z.record(z.string().max(2_000), z.enum(["taken", "gone"])).optional(),
      repeats: z.record(z.string().max(2_000), z.enum([...PATTERNS, "once", "leave out"])).optional(),
      endDate: z.enum(END_DATE_ANSWERS).optional(),
    })
    .optional(),
});
export type Choices = z.infer<typeof ChoicesSchema>;

/** What is made when the owner says yes. */
export interface Layout {
  readonly name: string;
  readonly zone: string;
  readonly week: WeekHours;
  readonly slotMinutes: number;
  readonly capacity: number;
  readonly by: LabelKind | null;
  readonly as: "calendars" | "tables";
  /** One calendar or table each. `label` is what the old calendar calls it, `name` what people see here. */
  readonly parts: readonly { readonly label: string | null; readonly name: string; readonly entries: readonly SourceEntry[] }[];
  /** How many bookings that writes: a day off is one for each place. */
  readonly writes: number;
  /** The last day that repeating bookings are in it for. */
  readonly until: string;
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
const mentionLine = ({ what, at }: Mention, zone: string): Line => ({ when: at && sayWhen(at, zone), what, in: null, note: null });
/** Those whose time is free here come first: that is where something can be sold twice. */
export const unsureLines = (unsure: readonly Unsure[], zone: string): UnsureLine[] =>
  [...unsure]
    .map((u) => ({ u, on: u.at?.start ?? u.day ?? null }))
    .sort((a, b) => Number(a.u.copied) - Number(b.u.copied) || (a.on ?? 0) - (b.on ?? 0))
    .map(({ u, on }) => ({ ...mentionLine(u, zone), in: u.room, note: u.said === null ? null : `“${u.said}”`, reason: u.problem, copied: u.copied, day: on === null ? null : sayDay(on, zone) }));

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

export interface Summary {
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
  readonly as: Layout["as"];
  readonly parts: readonly { readonly name: string; readonly bookings: number }[];
  /** Every way to tell rooms apart that this file offers. */
  readonly ways: readonly { readonly by: LabelKind; readonly parts: number }[];
  /** Bookings that don't say which room they are for, and got one that is free. */
  readonly withoutPart: Listed;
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
  readonly markedFree: Listed;
  /** What else is in the file and is not copied. */
  readonly notUsed: readonly NotUsed[];
  /** How many of the bookings are dates of something that repeats, and the last day those are copied for. Null where nothing does. */
  readonly repeating: number;
  readonly until: Until | null;
  readonly table: { readonly headings: readonly string[]; readonly columns: CsvColumns } | null;
}

export type Ask =
  | CsvAsk
  | { readonly ask: "zone" }
  /** Names of time zones in the file that nobody but its owner can place. */
  | { readonly ask: "zones"; readonly names: readonly string[] }
  | { readonly ask: "rooms"; readonly by: LabelKind; readonly cells: readonly SharedCell[] }
  /** With every date of the repeating ones there are too many bookings. `latest` is the last day that fits. */
  | { readonly ask: "until"; readonly bookings: number; readonly most: number; readonly latest: Until };
export type Understanding =
  | { readonly state: "asks"; readonly asks: readonly Ask[]; readonly table: Summary["table"] }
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

/** A table's cells for rooms and people are typed by hand. A place can be an address, commas and all. */
export const isWrittenLoosely = (kind: LabelKind): boolean => kind === "room" || kind === "staff";

export async function understand(reading: SourceReading, choices: Choices, about: About): Promise<Read<Understanding>> {
  const isTable = reading.kind === "table";
  const table = isTable ? { headings: reading.headings, columns: reading.columns } : null;
  const zone = choices.zone ?? reading.zone ?? about.browserZone;
  const asks: Ask[] = [
    ...(isTable ? reading.asks : []),
    ...(zone === null ? [{ ask: "zone" } as const] : []),
    ...(reading.unknownZones.length > 0 ? [{ ask: "zones", names: reading.unknownZones } as const] : []),
  ];
  if (asks.length > 0 || zone === null) return { ok: true, value: { state: "asks", asks, table } };
  const most = MAX_BOOKINGS.toLocaleString("en");
  if (notCopied(unsureLines(reading.unsure, zone)) > MAX_BOOKINGS) {
    return { ok: false, error: `More than ${most} entries in that file cannot be read. ${isTable ? "One of the columns is probably not what we take it for, so say which column holds what." : "Export it again, or export a shorter period."}` };
  }

  const closes = choices.wholeDays !== "leave out";
  const until = choices.until ?? about.until;
  const read: readonly SourceEntry[] = onlyUntil(reading.entries, until, zone).filter((e) => closes || !e.wholeDay);
  const unclear = new Map<LabelKind, readonly SharedCell[]>();
  const entries = LABEL_KINDS.reduce((before, kind) => {
    const told = tellRooms(before, kind, { together: choices.together ?? {}, loose: isTable && isWrittenLoosely(kind) });
    unclear.set(kind, told.unclear);
    return told.entries;
  }, read);
  const next = ahead(entries, about.now);
  /** A repeating booking without an end is one a week for good, so the owner says how far ahead is enough. */
  const askUntil = (bookings: number, error: string): Read<Understanding> => {
    // Each entry makes about as many bookings as the others.
    const latest = latestFor(next, Math.floor((MAX_BOOKINGS * next.length) / bookings), zone, about.now);
    return latest === null ? { ok: false, error } : { ok: true, value: { state: "asks", asks: [{ ask: "until", bookings, most: MAX_BOOKINGS, latest: untilOf(latest, zone) }], table } };
  };
  if (next.length > MAX_BOOKINGS) return askUntil(next.length, `That is ${next.length.toLocaleString("en")} bookings still to come. ${most} is the most one account can bring over.`);

  const { possible, guess } = guessSplit(entries, isTable && reading.hasRooms);
  const by = choices.splitBy === undefined ? (guess?.by ?? null) : choices.splitBy;
  const split = by === null ? null : splitBy(entries, by);
  if (split && split.parts.length === 0) return { ok: false, error: "No booking in that file says that, so it cannot tell your rooms apart." };
  // Several rooms in one calendar only count where it has more than one place.
  const cells = unclear.get(by ?? "room") ?? [];
  if (cells.length > 0 && (split !== null || (choices.capacity ?? 1) > 1)) return { ok: true, value: { state: "asks", asks: [{ ask: "rooms", by: by ?? "room", cells }], table } };
  if (split && split.parts.length > MAX_PARTS) return { ok: false, error: `That would be ${split.parts.length} calendars. ${MAX_PARTS} is the most.` };

  const count = split?.parts.length ?? 1;
  const looksLikeTables = split !== null && split.parts.every((p) => TABLE_WORDS.some((w) => sameName(p.name).includes(w)));
  const as = split === null ? "calendars" : (choices.as ?? (looksLikeTables || count > about.calendarsLeft ? "tables" : "calendars"));
  if (as === "calendars" && count > about.calendarsLeft) {
    return { ok: false, error: `That needs ${count} calendars, and your account has room for ${about.calendarsLeft} more (${MAX_CALENDARS_PER_OWNER} in all). ${split ? "Bring them over as one calendar with a plan instead, or delete some first." : "Delete one first."}` };
  }
  const capacity = as === "tables" ? 1 : (choices.capacity ?? 1);

  const names = split ? publicNames(split.parts.map((p) => p.name), as === "tables" ? MAX_ITEM_NAME_LENGTH : MAX_BOOKABLE_NAME_LENGTH) : [];
  const shared: Part[] = split ? await shareOut(split, capacity, NOTHING_KNOWN) : [{ name: "", entries }];
  const [name = FALLBACK_NAME] = publicNames([choices.name?.trim() || reading.name || FALLBACK_NAME], MAX_BOOKABLE_NAME_LENGTH);
  const parts = shared.map((part, i) => ({ label: split ? part.name : null, name: names[i] ?? name, entries: ahead(part.entries, about.now) }));

  const placed = await Promise.all(parts.map((p) => placeEntries(p.entries, { capacity, turnover: 0, taken: [], ...(split === null && { placesOf }) })));
  const writes = placed.reduce((n, p) => n + p.bookings.length, 0);
  if (writes > MAX_BOOKINGS) {
    return askUntil(writes, `That would make ${writes.toLocaleString("en")} bookings, because one that closes a day or takes several rooms counts for each place. ${most} is the most one account can bring over. Leave the whole days out, or lower how many fit at the same time.`);
  }

  const hours = choices.week ? { week: choices.week, from: "you" as const } : guessHours(entries, zone);
  const slotMinutes = choices.slotMinutes ?? guessSlotMinutes(entries);
  const [first, last] = [next.reduce<SourceEntry | null>((a, b) => (a && a.start <= b.start ? a : b), null), next.reduce<SourceEntry | null>((a, b) => (a && a.start >= b.start ? a : b), null)];
  const unsure = unsureLines(reading.unsure, zone);
  const nameless = new Set(split?.without);
  const layout: Layout = { name, zone, week: hours.week, slotMinutes, capacity, by, as, parts, writes, until };
  const summary: Summary = {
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
    parts: parts.map((p) => ({ name: p.name, bookings: p.entries.length })),
    ways: possible.map((s) => ({ by: s.by, parts: s.parts.length })),
    withoutPart: listed(
      parts
        .flatMap((p) => p.entries.filter((e) => nameless.has(e) && !e.wholeDay).map((entry) => ({ entry, in: p.name })))
        .sort(byTime)
        .map((x) => entryLine(x.entry, zone, { in: x.in }))
    ),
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
    markedFree: listed(reading.leftOut.free.map((m) => mentionLine(m, zone))),
    notUsed: reading.notUsed,
    repeating: next.filter((e) => e.series).length,
    until: repeatsAhead(reading.entries, about.now) ? untilOf(until, zone) : null,
    table,
  };
  return { ok: true, value: { state: "ready", summary, layout } };
}

const TABLE_SIZE = 6;
const GAP = 3;

/** The tables in rows, to be put where they really stand in the plan editor afterwards. */
export function planOf(parts: Layout["parts"]): FloorPlanInput {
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
