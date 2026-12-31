import type { DeltaT } from "@open-deltat/client";
import type { WeekHours } from "../../examples/builder/schedule";
import type { Outcome } from "../bookable-service";
import { MAX_CLOSED_TIMES } from "../closed-times";
import { collapseDisplayText } from "../display-text";
import { noteOf, partsOf, placeName, type OwnCalendar, type OwnCalendars } from "../formats/settings-file";
import { MAX_CALENDARS_PER_OWNER } from "../my-calendars";
import { saveAvailability, setOwnedCalendarListing } from "../owned-calendar-service";
import type { BookableRegistry } from "../public-bookables";
import { placesOf } from "./copy-bookings";
import type { OwnReading } from "./read-source";
import { sameName } from "./rooms";
import { MAX_ENTRIES, MAX_ENTRY_MS, TOO_MANY, isZone, sayWhen, type Mention, type Read, type SourceEntry } from "./source";
import { placeEntries } from "./timeline";
import { MAX_BOOKINGS, byTime, entryLine, listed, mentionLine, unsureLines, type OwnSummary, type PlannedCalendar, type Understanding } from "./understand";

// Bringing back what lib/export wrote, into another account or onto another server. Nothing is guessed
// and nothing is asked. What the file says is a stranger's word all the same: every setting goes through
// the check that it goes through when its owner types it.

const broken = (what: string): { ok: false; error: string } => ({ ok: false, error: `This export contradicts itself, so nothing was read: ${what}. Export your calendars again.` });
const DAMAGED_PLACE = "a booking is on something that is not on its calendar";

/** What each calendar and table is called in the reading, each of its own also where two calendars share a name. */
function labelsOf(calendars: readonly OwnCalendar[]): (calendar: OwnCalendar, table: string | null) => string {
  const all = calendars.flatMap((c) => [null, ...partsOf(c).map((i) => i.name)].map((table) => sameName(placeName(c, table))));
  const times = Map.groupBy(all, (label) => label);
  return (calendar, table) => {
    const label = placeName(calendar, table);
    return (times.get(sameName(label))?.length ?? 0) > 1 ? `${label} (${calendar.id})` : label;
  };
}

const isSpan = ({ start, end }: { readonly start: number; readonly end: number }): boolean => end > start && end - start <= MAX_ENTRY_MS;
const spanOf = ({ start, end }: { readonly start: string; readonly end: string }) => ({ start: Date.parse(start), end: Date.parse(end) });
const orNull = (text: string | null): string | null => (text === null ? null : collapseDisplayText(text) || null);

/** Everything in the file as the entries of an old calendar. */
export function readOwn({ calendars }: OwnCalendars, now: number): Read<OwnReading> {
  if (calendars.reduce((n, c) => n + c.bookings.length, 0) > MAX_ENTRIES) return { ok: false, error: TOO_MANY };
  if (new Set(calendars.map((c) => c.id)).size < calendars.length) return broken("a calendar is in it twice");
  const label = labelsOf(calendars);
  const entries: SourceEntry[] = [];
  const over: Mention[] = [];
  for (const calendar of calendars) {
    if (!isZone(calendar.timezone)) return broken("a time zone does not exist");
    const tables = new Set(partsOf(calendar).map((i) => i.name));
    const closed = Map.groupBy(calendar.closed, (c) => c.table ?? null);
    if (calendar.closed.some((c) => !isSpan(spanOf(c)) || (c.table !== undefined && !tables.has(c.table)))) return broken("a time is closed that cannot be");
    if ([...closed.values()].some((times) => times.length > MAX_CLOSED_TIMES)) return broken(`something is closed more than ${MAX_CLOSED_TIMES} times`);
    if (new Set(calendar.bookings.map((b) => b.id)).size < calendar.bookings.length) return broken("a booking is in it twice");
    for (const b of calendar.bookings) {
      const span = spanOf(b);
      if (!isSpan(span)) return broken("a booking ends before it starts, or lasts longer than a year");
      if (b.tables?.some((t) => !tables.has(t))) return broken(DAMAGED_PLACE);
      const wholeDay = b.wholeDay ?? false;
      const name = orNull(b.name) ?? "Booked";
      if (span.end <= now) over.push({ what: name, at: { ...span, wholeDay } });
      else {
        entries.push({
          uid: b.id,
          ...span,
          wholeDay,
          series: false,
          unconfirmed: false,
          title: null,
          name,
          email: orNull(b.email),
          phone: null,
          people: null,
          note: orNull(noteOf(b)),
          answers: b.answers?.map((a) => ({ question: collapseDisplayText(a.question), answer: collapseDisplayText(a.answer) })),
          places: b.places ?? 1,
          labels: { room: (b.tables ?? [null]).map((table) => label(calendar, table)) },
        });
      }
    }
  }
  return {
    ok: true,
    value: { kind: "ours", calendars, entries, free: [], leftOut: { cancelled: [], over }, unsure: [], notUsed: [], unknownZones: [], zone: calendars[0]?.timezone ?? null, name: null },
  };
}

const MINUTE = 60_000;

/** `calendarsLeft` is how many more this account can have. */
export async function understandOwn({ calendars, entries, leftOut, unsure }: OwnReading, about: { readonly now: number; readonly until: string; readonly calendarsLeft: number }): Promise<Read<Understanding>> {
  const [first] = calendars;
  if (!first) return { ok: false, error: "There is no calendar in that export." };
  if (calendars.length > about.calendarsLeft) {
    return { ok: false, error: `That export has ${calendars.length} calendars, and your account has room for ${about.calendarsLeft} more (${MAX_CALENDARS_PER_OWNER} in all). Delete some first, or export the ones you need one at a time.` };
  }
  const label = labelsOf(calendars);
  const on = Map.groupBy(entries.flatMap((entry) => (entry.labels.room ?? []).map((room) => ({ entry, room }))), (e) => e.room);
  const planned = await Promise.all(
    calendars.map(async (calendar) => {
      // A calendar with a plan or a list is booked by what is on it. A booking on all of it is there only where one was made before.
      const places = [null, ...partsOf(calendar).map((i) => i.name)].map((table) => ({ table, label: label(calendar, table) }));
      const parts = places
        .map((p) => ({ label: p.label, name: p.table ?? calendar.name, isTable: p.table !== null, entries: (on.get(p.label) ?? []).map((e) => e.entry) }))
        .filter((p) => p.isTable || partsOf(calendar).length === 0 || p.entries.length > 0);
      const placed = await Promise.all(
        parts.map((p) => placeEntries(p.entries, { capacity: Math.max(1, Math.min(calendar.capacity, MAX_BOOKINGS)), turnover: Math.max(0, calendar.bufferMinutes) * MINUTE, taken: [], placesOf: placesOf("room") }))
      );
      return { calendar, parts, placed };
    })
  );
  const writes = planned.reduce((n, { placed }) => n + placed.reduce((m, p) => m + p.bookings.length, 0), 0);
  if (writes > MAX_BOOKINGS) {
    return { ok: false, error: `That would make ${writes.toLocaleString("en")} bookings, and ${MAX_BOOKINGS.toLocaleString("en")} is the most one account can bring over. Export your calendars one at a time.` };
  }

  const zoneOn = new Map(planned.flatMap(({ calendar, parts }) => parts.map((p) => [p.label, calendar.timezone] as const)));
  const zoneOf = (entry: SourceEntry): string => zoneOn.get(entry.labels.room?.[0] ?? "") ?? first.timezone;
  const inOrder = entries.toSorted((a, b) => a.start - b.start);
  const [soonest, last] = [inOrder[0], inOrder.at(-1)];
  const several = calendars.length > 1 || partsOf(first).length > 0;
  const lines = unsureLines(unsure, first.timezone);
  const summary: OwnSummary = {
    kind: "ours",
    name: calendars.length === 1 ? first.name : `${calendars.length} calendars from Δt`,
    zone: first.timezone,
    calendars: planned.map(({ calendar: c, parts }) => ({
      id: c.id,
      name: c.name,
      zone: c.timezone,
      week: weekOf(c.week),
      slotMinutes: c.slotMinutes,
      capacity: c.capacity,
      bufferMinutes: c.bufferMinutes,
      tables: c.plan?.items.length ?? 0,
      people: c.people?.map((p) => p.name) ?? [],
      bookings: new Set(parts.flatMap((p) => p.entries)).size,
      closed: c.closed.filter((t) => Date.parse(t.end) > about.now).length,
      price: c.price,
      takesMeetingRequests: c.takesMeetingRequests,
      rules: c.rules,
      isInSearch: c.listing !== null,
    })),
    bookings: entries.length,
    first: soonest ? sayWhen(soonest, zoneOf(soonest)) : null,
    last: last ? sayWhen(last, zoneOf(last)) : null,
    overlaps: listed(
      planned
        .flatMap(({ calendar, parts, placed }) => placed.flatMap((p, i) => p.crowded.map(({ entry }) => ({ entry, in: parts[i]?.label ?? null, zone: calendar.timezone }))))
        .sort(byTime)
        .map((x) => entryLine(x.entry, x.zone, { in: several ? x.in : null }))
    ),
    unsure: { count: lines.length, lines },
    over: listed(leftOut.over.map((m) => mentionLine(m, first.timezone))),
    free: [],
    until: null,
    oldRows: null,
  };
  return {
    ok: true,
    value: {
      state: "ready",
      summary,
      layout: {
        name: summary.name,
        zone: first.timezone,
        by: "room",
        calendars: planned.map(({ calendar: c, parts }): PlannedCalendar => ({
          input: {
            name: c.name,
            timezone: c.timezone,
            capacity: c.capacity,
            bufferMinutes: c.bufferMinutes,
            takesMeetingRequests: c.takesMeetingRequests,
            display: c.display,
            ...(c.plan && { floor: c.plan }),
            // Everybody's own hours are checked against how long one booking takes.
            ...(c.people && { people: c.people, slotMinutes: c.slotMinutes }),
          },
          parts,
          own: c,
        })),
        writes,
        until: about.until,
        guessed: [],
      },
    },
  };
}

export interface OwnSettingsDeps {
  readonly dt: DeltaT;
  readonly registry: BookableRegistry;
  readonly now: () => number;
}

const weekOf = (week: OwnCalendar["week"]): WeekHours => Object.fromEntries(Object.entries(week).map(([day, hours]) => [Number(day), hours]));

/**
 * What a calendar has beyond what making one takes. Its hours come here and not with the making, which
 * wants some: an owner can have closed theirs on every day. `idOf` gives a table of its new plan.
 */
export async function applyOwnSettings(deps: OwnSettingsDeps, { id, owner }: { readonly id: string; readonly owner: string }, own: OwnCalendar, idOf: (table: string) => string): Promise<Outcome<null>> {
  const hours = await saveAvailability(deps, { id, owner, week: weekOf(own.week), slotMinutes: own.slotMinutes, priceCents: own.price?.cents ?? null, currency: own.price?.currency });
  if (!hours.ok) return hours;
  const listing = setOwnedCalendarListing(deps, { id, owner, listing: own.listing });
  if (!listing.ok) return listing;
  // The rules as they stood, also where nobody can book by them any more: dates run out by themselves,
  // and its owner is told on the calendar's page. Reading the file has checked every one of them.
  deps.registry.updateOwned(id, owner, { requireLoginToBook: own.requireLoginToBook, rules: own.rules });
  const closed = own.closed.map((c) => ({ resourceId: c.table === undefined ? id : idOf(c.table), ...spanOf(c), blocking: true })).filter((c) => c.end > deps.now());
  if (closed.length > 0) await deps.dt.rules.create(closed);
  return { ok: true, value: null };
}
