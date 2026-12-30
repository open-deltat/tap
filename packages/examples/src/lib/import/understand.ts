import { z } from "zod";
import type { WeekHours } from "../../examples/builder/schedule";
import { MAX_ITEM_NAME_LENGTH, MAX_ITEM_PEOPLE, type FloorPlanInput } from "../floor-plan";
import { MAX_CALENDARS_PER_OWNER } from "../my-calendars";
import { MAX_BOOKABLE_NAME_LENGTH } from "../public-bookables";
import { MAX_PARTS, NOTHING_KNOWN, guessCapacity, guessHours, guessSlotMinutes, guessSplit, sameName, shareOut, splitBy, type GuessedHours, type Part } from "./guess";
import { CSV_FIELDS, type CsvAsk, type CsvColumns, type CsvReading } from "./read-csv";
import type { SourceReading } from "./read-source";
import { LABEL_KINDS, sayWhen, type LabelKind, type LeftOut, type Read, type SourceEntry } from "./source";
import { placeEntries } from "./timeline";

// From what the old calendar says to what would be made here, with every guess in the open. The page
// and the assistant show the same Understanding, send back what is wrong as Choices, and get a new one.

/** Enough for eight courts booked solid for two months, and one account's share of the store. */
export const MAX_BOOKINGS = 10_000;

/** What the owner can put right. Everything left out is guessed. */
export const ChoicesSchema = z.strictObject({
  name: z.string().max(200).optional(),
  zone: z.string().max(64).optional(),
  /** Opening hours by weekday, 0 = Sunday. */
  week: z.record(z.string(), z.array(z.object({ start: z.string().max(5), end: z.string().max(5) })).max(12)).optional(),
  slotMinutes: z.number().int().optional(),
  capacity: z.number().int().optional(),
  /** What the rooms are told apart by; null puts everything in one calendar. */
  splitBy: z.enum(LABEL_KINDS).nullable().optional(),
  as: z.enum(["calendars", "tables"]).optional(),
  /** Whether entries over whole days, such as holidays, close the calendar. */
  wholeDays: z.enum(["close", "leave out"]).optional(),
  csv: z
    .strictObject({
      columns: z.partialRecord(z.enum(CSV_FIELDS), z.string().max(200)).optional(),
      dayFirst: z.boolean().optional(),
      lengthMinutes: z.number().int().min(5).max(24 * 60).optional(),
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
}

/** Two bookings at the same time where only one fits. */
export interface Doubled {
  readonly when: string;
  readonly part: string;
  /** For the owner's own eyes. */
  readonly title: string | null;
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
  readonly withoutPart: number;
  readonly bookings: number;
  readonly first: string | null;
  readonly last: string | null;
  readonly unconfirmed: number;
  readonly wholeDays: number;
  readonly wholeDaysClose: boolean;
  readonly doubled: readonly Doubled[];
  readonly leftOut: LeftOut;
  readonly unreadable: readonly string[];
  /** Repeating bookings are written out until here. */
  readonly until: string;
  readonly table: { readonly headings: readonly string[]; readonly columns: CsvColumns } | null;
}

export type Ask = CsvAsk | { readonly ask: "zone" };
export type Understanding =
  | { readonly state: "asks"; readonly asks: readonly Ask[]; readonly table: { readonly headings: readonly string[]; readonly columns: CsvColumns } | null }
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
  readonly until: number;
  /** The zone of the browser the owner sits at, where there is one. */
  readonly browserZone: string | null;
  /** How many more calendars this account can have. */
  readonly calendarsLeft: number;
}

const ahead = (entries: readonly SourceEntry[], now: number) => entries.filter((e) => e.end > now);

export async function understand(reading: SourceReading, choices: Choices, about: About): Promise<Read<Understanding>> {
  const table = reading.kind === "table" ? { headings: reading.headings, columns: reading.columns } : null;
  const zone = choices.zone ?? reading.zone ?? about.browserZone;
  const asks: Ask[] = [...(reading.kind === "table" ? reading.asks : []), ...(zone === null ? [{ ask: "zone" } as const] : [])];
  if (asks.length > 0 || zone === null) return { ok: true, value: { state: "asks", asks, table } };

  const closes = choices.wholeDays !== "leave out";
  const entries = closes ? reading.entries : reading.entries.filter((e) => !e.wholeDay);
  const next = ahead(entries, about.now);
  if (next.length > MAX_BOOKINGS) return { ok: false, error: `That is ${next.length.toLocaleString("en")} bookings still to come. ${MAX_BOOKINGS.toLocaleString("en")} is the most one account can bring over.` };

  const { possible, guess } = guessSplit(entries, hasRooms(reading));
  const by = choices.splitBy === undefined ? (guess?.by ?? null) : choices.splitBy;
  const split = by === null ? null : splitBy(entries, by);
  if (split && split.parts.length === 0) return { ok: false, error: "No booking in that file says that, so it cannot tell your rooms apart." };
  if (split && split.parts.length > MAX_PARTS) return { ok: false, error: `That would be ${split.parts.length} calendars. ${MAX_PARTS} is the most.` };

  const count = split?.parts.length ?? 1;
  const looksLikeTables = split !== null && split.parts.every((p) => TABLE_WORDS.some((w) => sameName(p.name).includes(w)));
  const as = split === null ? "calendars" : (choices.as ?? (looksLikeTables || count > about.calendarsLeft ? "tables" : "calendars"));
  if (as === "calendars" && count > about.calendarsLeft) {
    return { ok: false, error: `That needs ${count} calendars, and your account has room for ${about.calendarsLeft} more (${MAX_CALENDARS_PER_OWNER} in all). ${split ? "Bring them over as one calendar with a plan instead, or delete some first." : "Delete one first."}` };
  }
  const crowds = (split?.parts ?? [{ name: "", entries }]).map((p) => guessCapacity(p.entries));
  const capacity = as === "tables" ? 1 : (choices.capacity ?? Math.max(...crowds.map((c) => c.capacity)));

  const names = split ? publicNames(split.parts.map((p) => p.name), as === "tables" ? MAX_ITEM_NAME_LENGTH : MAX_BOOKABLE_NAME_LENGTH) : [];
  const shared: Part[] = split ? await shareOut(split, capacity, NOTHING_KNOWN) : [{ name: "", entries }];
  const [name = FALLBACK_NAME] = publicNames([choices.name?.trim() || reading.name || FALLBACK_NAME], MAX_BOOKABLE_NAME_LENGTH);
  const parts = shared.map((part, i) => ({ label: split ? part.name : null, name: names[i] ?? name, entries: ahead(part.entries, about.now) }));

  const placed = await Promise.all(parts.map((p) => placeEntries(p.entries, { capacity, turnover: 0, taken: [] })));
  const made = placed.reduce((n, p) => n + p.bookings.length, 0);
  if (made > MAX_BOOKINGS) return { ok: false, error: `That would make ${made.toLocaleString("en")} bookings, mostly days off that close every place. ${MAX_BOOKINGS.toLocaleString("en")} is the most. Leave the whole days out, or lower how many fit at the same time.` };

  const hours = choices.week ? { week: choices.week, from: "you" as const } : guessHours(entries, zone);
  const slotMinutes = choices.slotMinutes ?? guessSlotMinutes(entries);
  const starts = next.map((e) => e.start);
  const layout: Layout = { name, zone, week: hours.week, slotMinutes, capacity, by, as, parts };
  const summary: Summary = {
    name,
    zone,
    zoneFrom: choices.zone ? "you" : reading.zone ? "file" : "this browser",
    hours: hours.from,
    week: hours.week,
    slotMinutes,
    capacity,
    most: Math.max(...crowds.map((c) => c.most)),
    by,
    as,
    parts: parts.map((p) => ({ name: p.name, bookings: p.entries.length })),
    ways: possible.map((s) => ({ by: s.by, parts: s.parts.length })),
    withoutPart: split ? ahead(split.without, about.now).filter((e) => !e.wholeDay).length : 0,
    bookings: next.length,
    first: starts.length > 0 ? sayWhen(starts.reduce((a, b) => Math.min(a, b)), zone) : null,
    last: starts.length > 0 ? sayWhen(starts.reduce((a, b) => Math.max(a, b)), zone) : null,
    unconfirmed: next.filter((e) => e.unconfirmed).length,
    wholeDays: ahead(reading.entries, about.now).filter((e) => e.wholeDay).length,
    wholeDaysClose: closes,
    doubled: placed.flatMap((p, i) => p.crowded.map(({ entry }) => ({ when: sayWhen(entry.start, zone), part: parts[i]?.name ?? name, title: entry.name ?? entry.title }))),
    leftOut: reading.leftOut,
    unreadable: reading.unreadable,
    until: sayWhen(about.until, zone),
    table,
  };
  return { ok: true, value: { state: "ready", summary, layout } };
}

/** Whether the file has a column for rooms, instead of a guest list that happens to include one. */
const hasRooms = (reading: SourceReading): boolean => reading.kind === "table" && (reading satisfies CsvReading).columns.room !== undefined;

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
