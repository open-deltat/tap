import { expandRecurrence, type DeltaT } from "@open-deltat/client";
import { z } from "zod";
import { dateRangeInZone } from "../examples/builder/schedule";
import type { Outcome } from "./bookable-service";
import { withFullDays, withOpenings } from "./booking-limits";
import { CEILINGS, daysToOpen, isOpenAt, needsApproval, type Opening } from "./booking-rules";
import { KIND_FILTERS, kindMatches, type ListingKind } from "./listings";
import { mostTogetherAt, type FloorItem } from "./floor-plan";
import { tablesFor } from "./party";
import { freeTime, type Shape } from "./free-time";
import { keepsHours } from "./offered-times";
import { isPlace, placeTimes, shapesOf, timesOf, type Place } from "./place-times";
import type { BookableRegistry, ListedNear } from "./public-bookables";
import { slotReadStart, type Slot } from "./slots";

// "What, where, how far, when": the calendars their owners listed for search that are near a point,
// of the asked kind and price, with the times that are free right now. The registry says where things
// are; deltat says what is free, asked on every search, so a time taken a second ago is not offered.
//
// What comes back is a hint. Nothing is held, and the hold on the booking page still decides.
//
// Everything is bounded, because anyone can ask: the range, the days, how many calendars are looked
// at and how many are returned.

export const MAX_RANGE_KM = 100;
export const MAX_SEARCH_DAYS = 7;
export const MAX_RESULTS = 20;
/** Free times named per calendar. The rest are counted; its page shows them all. */
export const SLOTS_PER_RESULT = 6;
/** Tables or seats named per free time. The rest are counted. */
export const SPOTS_PER_SLOT = 3;
/** One read of free time covers this many calendars. */
const READ_TOGETHER = 50;
export const MAX_LOOKED_AT = 200;
/** A restaurant is one calendar but a read for every table, so a search has a budget of reads as well. */
export const MAX_READS = 1_200;
const READS_TOGETHER = 300;

const DAY_MS = 86_400_000;
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

const POSITION = "A position is a latitude and a longitude, as numbers.";
const TimeOfDay = z.iso.time({ precision: -1, error: "A time of day is written HH:MM, for example 14:00." });

export const SearchInput = z
  .strictObject({
    lat: z.number(POSITION).min(-90, "A latitude runs from -90 to 90.").max(90, "A latitude runs from -90 to 90."),
    lon: z.number(POSITION).min(-180, "A longitude runs from -180 to 180.").max(180, "A longitude runs from -180 to 180."),
    km: z.number("The range is a number of kilometres.").min(0.1, "Search at least 0.1 km around.").max(MAX_RANGE_KM, `Search at most ${MAX_RANGE_KM} km around.`),
    /** A kind or a whole group; null for anything. */
    kind: z.enum(KIND_FILTERS, `Pick a kind from the list: ${KIND_FILTERS.join(", ")}.`).nullable(),
    /** The most one slot may cost, in the calendar's own currency. 0 finds only what is free; null, any price. */
    maxPriceCents: z.number("The price is a number.").int("The price is in whole cents.").min(0, "A price is 0 or more.").max(100_000_000, "That price is too high.").nullable(),
    /** How many people there has to be room for (`tablesFor`, floor-plan.ts). Calendars without a plan do not say, so they stay in. */
    people: z.number("The people are a whole number.").int("The people are a whole number.").min(1, "Search for at least one person.").max(1_000, "That is too many people.").nullable().default(null),
    /** The first day. null: today, where the calendar is. */
    day: z.iso.date("A day is written YYYY-MM-DD.").nullable(),
    days: z.number("The days are a whole number.").int("The days are a whole number.").min(1, "Search at least one day.").max(MAX_SEARCH_DAYS, `Search at most ${MAX_SEARCH_DAYS} days at once.`),
    /** Hours of each day, by the clock where the calendar is. A `to` before `from` runs past midnight. */
    from: TimeOfDay,
    to: z.union([TimeOfDay, z.literal("24:00")], "A time of day is written HH:MM, for example 18:00."),
  })
  .refine((q) => q.from !== q.to, "The hours to search are empty: from and to are the same.");

export type SearchQuery = z.infer<typeof SearchInput>;

/** A table or seat, with its own booking page at /b/<id>. */
export type Spot = Pick<FloorItem, "id" | "name" | "people"> & { readonly priceCents: number | null };

/**
 * What is free then for the people asked about: `each` of so many tables or seats is large enough, the
 * smallest named first; or none is, but these `together` are, and one booking takes them all.
 */
export type FreeSpots =
  | { readonly kind: "each"; readonly free: number; readonly first: readonly Spot[] }
  | { readonly kind: "together"; readonly spots: readonly Spot[] };

export interface FreeSlot extends Slot {
  /** On a calendar with a plan. Null where the calendar itself is booked. */
  readonly spots: FreeSpots | null;
  /** The owner has to approve it, so it is asked for and not held. */
  readonly needsApproval: boolean;
}

export interface SearchHit {
  readonly id: string;
  /** Written by the calendar's owner, as is `place`. */
  readonly name: string;
  readonly place: string;
  readonly kind: ListingKind;
  readonly km: number;
  readonly timezone: string;
  readonly slotMinutes: number;
  /** Per slot and per table or seat, the lowest where they cost different amounts; null is free of charge. */
  readonly priceCents: number | null;
  /** Some of its fitting tables or seats cost more than that. */
  readonly pricesDiffer: boolean;
  readonly currency: string;
  /** The owner approves every time here. Where it depends on the time, each slot says so. */
  readonly takesRequests: boolean;
  /** The first free times in the window, soonest first. Never empty. */
  readonly slots: readonly FreeSlot[];
  /** Free times in the window beyond those. */
  readonly moreSlots: number;
  /** All of them, for the search page, which draws the day. */
  readonly times: readonly Slot[];
}

export interface SearchResult {
  /** Nearest first. */
  readonly hits: readonly SearchHit[];
  /** Matching calendars farther away than these, which this search does not speak for. */
  readonly farther: number;
}

export interface SearchDeps {
  readonly dt: DeltaT;
  readonly registry: Pick<BookableRegistry, "listedNear">;
  readonly now: () => number;
}

/** The asked hours on the asked days, in a calendar's own time zone. */
export function windowsIn(timeZone: string, query: SearchQuery, now: number): Slot[] {
  const first = query.day ?? dateRangeInZone(now, timeZone, 0).fromDate;
  const last = new Date(Date.parse(first) + (query.days - 1) * DAY_MS).toISOString().slice(0, 10);
  return expandRecurrence({ daysOfWeek: EVERY_DAY, startTime: query.from, endTime: query.to, fromDate: first, toDate: last, timeZone });
}

function inReach(query: SearchQuery, now: number): Outcome<null> {
  if (query.day === null) return { ok: true, value: null };
  // A day either way, because it is not the same date everywhere.
  const first = Date.parse(query.day);
  if (first + query.days * DAY_MS < now - DAY_MS) return { ok: false, error: "That day is over. Pick a later one." };
  if (first > now + (CEILINGS.daysAhead + 1) * DAY_MS) {
    return { ok: false, error: `Calendars are open up to ${CEILINGS.daysAhead} days ahead. Pick an earlier day.` };
  }
  return { ok: true, value: null };
}

/** False when the calendar is surely not open yet on the asked days, or no more: a day either way, as above. Its times decide the rest. */
function mayBeOpen({ record }: ListedNear, { day, days }: SearchQuery, now: number): boolean {
  const { ahead } = record.rules;
  const first = day === null ? now : Date.parse(day);
  return first <= now + (daysToOpen(record, now) + 2) * DAY_MS && (ahead.kind === "days" || Date.parse(ahead.from) <= first + (days + 1) * DAY_MS);
}

/** A calendar near enough, with the tables or seats on it that fit the price, smallest first. `spots` is null without a plan. */
interface Candidate extends ListedNear {
  readonly spots: readonly Spot[] | null;
}

const idsOf = ({ record, spots }: Candidate): string[] => [record.id, ...(spots ?? []).map((s) => s.id)];

/** The calendar as a candidate, or nothing when it is too dear, or its tables are, or have no room for the people even when all are free. */
function candidate(found: ListedNear, { maxPriceCents, people }: SearchQuery): Candidate[] {
  const { record } = found;
  const affordable = (cents: number | null) => maxPriceCents === null || (cents ?? 0) <= maxPriceCents;
  if (!record.floor) return affordable(record.priceCents) ? [{ ...found, spots: null }] : [];
  const spots = record.floor.items
    .map(({ id, name, people, priceCents }): Spot => ({ id, name, people, priceCents: priceCents ?? record.priceCents }))
    .filter((s) => affordable(s.priceCents))
    // The smallest that fits first, so two people are not offered the table for ten.
    .sort((a, b) => a.people - b.people);
  return isPlace(record) && tablesFor(people ?? 1, spots, mostTogetherAt(record)) ? [{ ...found, spots }] : [];
}

/** Groups to read together, nearest first, within the budget. A calendar that does not fit any more ends it. */
function readsOf(matching: readonly Candidate[]): Candidate[][] {
  const groups: Candidate[][] = [];
  let [reads, together] = [0, 0];
  for (const one of matching.slice(0, MAX_LOOKED_AT)) {
    const cost = idsOf(one).length;
    if (reads + cost > MAX_READS) break;
    const group = groups.at(-1);
    if (group && group.length < READ_TOGETHER && together + cost <= READS_TOGETHER) {
      group.push(one);
      together += cost;
    } else {
      groups.push([one]);
      together = cost;
    }
    reads += cost;
  }
  return groups;
}

/** A calendar with the asked hours of the asked days there, and when it can be booked by somebody who is not its owner. */
interface Asked extends Candidate {
  readonly windows: readonly Slot[];
  readonly opening: Opening;
}

/** `free`, smallest first, for this many people. */
function spotsFor(place: Place, people: number, free: readonly Spot[]): FreeSpots | null {
  const group = tablesFor(people, free, mostTogetherAt(place));
  if (!group) return null;
  if (group.length > 1) return { kind: "together", spots: group };
  const each = free.filter((s) => s.people >= people);
  return { kind: "each", free: each.length, first: each.slice(0, SPOTS_PER_SLOT) };
}

function freeSlots({ record, spots, windows, opening }: Asked, people: number, shapes: readonly Shape[], free: Readonly<Record<string, readonly Slot[]>>, now: number): FreeSlot[] {
  const [first, last] = [windows.at(0), windows.at(-1)];
  if (!first || !last) return [];
  const isOpen = isOpenAt(opening, record.timezone);
  // Once for all the days, because each day alone also works out the one before it and the one after.
  const span = { start: Math.max(now, first.start), end: last.end };
  const isAsked = (t: Slot) => windows.some((w) => t.start >= w.start && t.end <= w.end) && isOpen(t.start);
  if (!isPlace(record) || !spots) {
    return timesOf(record, shapes, free, span).filter(isAsked).map((t) => ({ ...t, spots: null, needsApproval: needsApproval(record, t.start, now) }));
  }
  const byId = new Map(spots.map((s) => [s.id, s]));
  return placeTimes(record, [...byId.keys()], free, span).filter(isAsked).flatMap(({ free: ids, ...time }) => {
    const found = spotsFor(record, people, ids.flatMap((id) => byId.get(id) ?? []));
    return found ? [{ ...time, spots: found, needsApproval: false }] : [];
  });
}

async function hitsAmong(deps: SearchDeps, near: readonly Candidate[], query: SearchQuery, now: number): Promise<SearchHit[]> {
  const asked = await Promise.all(
    withOpenings(near, (found) => found.record, now).map(async ({ one: found, opening }): Promise<Asked> => {
      const windows = windowsIn(found.record.timezone, query, now);
      const within = { start: Math.min(...windows.map((w) => w.start)), end: Math.max(...windows.map((w) => w.end)) };
      return { ...found, windows, opening: await withFullDays(deps.dt, found.record, opening, within) };
    })
  );
  if (asked.length === 0) return [];
  const shapes = (await Promise.all(asked.map(({ record, spots }) => shapesOf(deps.dt, record, (spots ?? []).map((s) => s.id))))).flat();
  const spans = asked.flatMap(({ windows }) => windows);
  // Days that are far ahead are read by themselves. Only a calendar without weekly hours needs all until then.
  const first = near.every(({ record }) => keepsHours(record)) ? Math.max(now, Math.min(...spans.map((w) => w.start))) : now;
  const free = await freeTime(deps.dt, shapes, { start: slotReadStart(first), end: Math.max(now, ...spans.map((w) => w.end)) }, now);
  return asked.flatMap((one) => {
    const { record, listing, km, spots } = one;
    const slots = freeSlots(one, query.people ?? 1, shapes, free, now).sort((a, b) => a.start - b.start);
    if (slots.length === 0) return [];
    // Of the tables these people would sit at: the ones that are large enough, or all where none is.
    const large = spots?.filter((s) => s.people >= (query.people ?? 1)) ?? [];
    const prices = spots ? (large.length > 0 ? large : spots).map((s) => s.priceCents ?? 0) : [record.priceCents ?? 0];
    const lowest = Math.min(...prices);
    return [
      {
        id: record.id,
        name: record.name,
        place: listing.place,
        kind: listing.kind,
        km,
        timezone: record.timezone,
        slotMinutes: record.slotMinutes,
        priceCents: lowest || null,
        pricesDiffer: prices.some((p) => p !== lowest),
        currency: record.currency,
        takesRequests: record.bookingMode === "request",
        slots: slots.slice(0, SLOTS_PER_RESULT),
        moreSlots: Math.max(0, slots.length - SLOTS_PER_RESULT),
        times: slots.map(({ start, end }) => ({ start, end })),
      },
    ];
  });
}

export async function searchCalendars(deps: SearchDeps, input: unknown): Promise<Outcome<SearchResult>> {
  const parsed = SearchInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That search is not readable." };
  const query = parsed.data;
  const now = deps.now();
  const reach = inReach(query, now);
  if (!reach.ok) return reach;

  const { kind } = query;
  const matching = deps.registry
    .listedNear({ lat: query.lat, lon: query.lon }, query.km)
    .filter(({ listing }) => kind === null || kindMatches(listing.kind, kind))
    .filter((found) => mayBeOpen(found, query, now))
    .flatMap((found) => candidate(found, query));

  // Nearest first, a group at a time, until the list is full: most searches need one read.
  const hits: SearchHit[] = [];
  let lookedAt = 0;
  for (const group of readsOf(matching)) {
    const found = await hitsAmong(deps, group, query, now).catch((err: unknown) => {
      console.error("search could not read free time:", err);
      return null;
    });
    if (found === null) return { ok: false, error: "The free times could not be read just now. Try again." };
    hits.push(...found);
    lookedAt += group.length;
    if (hits.length >= MAX_RESULTS) break;
  }
  return done(hits, matching.length - lookedAt);
}

const done = (hits: readonly SearchHit[], beyond: number): Outcome<SearchResult> => ({
  ok: true,
  value: { hits: hits.slice(0, MAX_RESULTS), farther: beyond + Math.max(0, hits.length - MAX_RESULTS) },
});
