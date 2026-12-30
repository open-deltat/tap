import type { Booking, DeltaT, Resource } from "@open-deltat/client";
import { isOpaqueRef, whoBooked, type BookingDetails, type BookingDetailsStore, type OldEntry, type Who } from "../booking-details";
import { closedTimes, type ClosedTime } from "../closed-times";
import type { OwnBooking, OwnCalendar } from "../formats/settings-file";
import { keyIn } from "../import/copy-bookings";
import { takeTurns } from "../import/turns";
import { resourceIdsOf, type BookableRecord, type BookingMode } from "../public-bookables";
import type { Purchases } from "../purchase-service";
import type { Slot } from "../slots";

// An owner's calendars as they are at one moment, with everything that is theirs to take along.

export interface ReadDeps {
  readonly dt: DeltaT;
  readonly details: Pick<BookingDetailsStore, "forCalendars">;
  readonly payments: Pick<Purchases, "paidFor">;
  readonly now: () => number;
}

/** Compiles only where nothing is left over: a new field has to be exported or named as left out. */
const nothingElse = <_Left extends never>(): void => {};

const ASKS_FIRST: Readonly<Record<BookingMode, boolean>> = { instant: false, request: true };
const iso = (at: number): string => new Date(at).toISOString();

interface Read {
  readonly calendars: readonly OwnCalendar[];
  /** A booking is made before its name is written down, so one without a name can be one made just now. */
  readonly mayStillGetNames: boolean;
}

function calendarOf(record: BookableRecord, resource: Resource, closed: readonly ClosedTime[], bookings: readonly OwnBooking[]): OwnCalendar {
  const { id, name, timezone, week, slotMinutes, priceCents, currency, requireLoginToBook, bookingMode, display, listing, floor, ...left } = record;
  // When it was made here, and whether it is open here, say nothing about the next place.
  nothingElse<Exclude<keyof typeof left, "createdAt" | "partOf" | "notOpenYet">>();
  const nameOn = new Map(floor?.items.map((i) => [i.id, i.name]));
  return {
    id,
    name,
    timezone,
    week,
    slotMinutes,
    capacity: resource.capacity,
    bufferMinutes: Math.round((resource.bufferAfter ?? 0) / 60_000),
    takesMeetingRequests: ASKS_FIRST[bookingMode],
    requireLoginToBook,
    price: priceCents === null ? null : { cents: priceCents, currency },
    display,
    listing,
    plan: floor && { width: floor.width, height: floor.height, marks: floor.marks, items: floor.items.map(({ id: _own, ...item }) => item) },
    closed: closed.map((c) => ({ start: iso(c.start), end: iso(c.end), ...(c.resourceId !== id && { table: nameOn.get(c.resourceId) }) })),
    bookings: [...bookings],
  };
}

/** What the store or deltat knows about one place that a booking has. */
interface Part extends Slot {
  readonly id: string;
  /** What the booking is called outside: the same each time, however an old entry was spread out here. */
  readonly exportedId: string;
  readonly on: string;
  /** The same on all that is one booking for its owner. */
  readonly of: string;
  readonly who: Who | null;
  readonly oldEntry: OldEntry | null;
}

/** One for whatever was booked in one go, and one for each entry of an old calendar, however many bookings that is here. */
async function bookingsOf(record: BookableRecord, found: readonly Booking[], rows: readonly BookingDetails[], paidFor: ReadDeps["payments"]["paidFor"], turn: () => Promise<void>): Promise<{ bookings: OwnBooking[]; nameless: boolean }> {
  // Whose account it is was never shown to the owner. How and when it was booked, and whether the guest had a message, is about this site.
  nothingElse<Exclude<keyof BookingDetails, "bookingId" | "calendarId" | "name" | "email" | "note" | "oldEntry" | "account" | "source" | "createdAt" | "guestUntold">>();
  const rowOf = new Map(rows.map((d) => [d.bookingId, d]));
  const parts = [
    ...rows.flatMap(({ bookingId: id, calendarId: on, oldEntry, ...row }): Part[] => (oldEntry ? [{ id, exportedId: keyIn(id), on, of: keyIn(id), start: oldEntry.start, end: oldEntry.end, who: whoBooked({ label: null }, { ...row, bookingId: id, calendarId: on }), oldEntry }] : [])),
    ...found.map((b): Part => {
      const row = rowOf.get(b.id);
      const exportedId = row?.source === "import" ? keyIn(b.id) : b.id;
      const of = exportedId === b.id && b.label !== null && isOpaqueRef(b.label) ? `${b.label} ${b.start} ${b.end}` : exportedId;
      return { id: b.id, exportedId, on: b.resourceId, of, start: b.start, end: b.end, who: whoBooked(b, row), oldEntry: null };
    }),
  ];
  const bookings: OwnBooking[] = [];
  const state = { nameless: false };
  for (const together of Map.groupBy(parts, (p) => p.of).values()) {
    await turn();
    // What is remembered of an old entry has its whole time, and its bookings only what was free.
    const [one] = together.toSorted((a, b) => Number(b.oldEntry !== null) - Number(a.oldEntry !== null) || (a.id < b.id ? -1 : 1));
    if (!one) continue;
    const { oldEntry } = one;
    const who = together.find((p) => p.who !== null)?.who ?? null;
    state.nameless ||= who === null;
    const [paid] = together.flatMap((p) => paidFor(p.id) ?? []);
    const on = new Set(together.map((p) => p.on));
    const tables = record.floor?.items.flatMap((i) => (on.has(i.id) ? [i.name] : [])) ?? [];
    const places = oldEntry?.places ?? together.length / on.size;
    bookings.push({
      id: one.exportedId,
      start: iso(one.start),
      end: iso(one.end),
      ...(tables.length > 0 && { tables }),
      name: who?.name ?? null,
      email: who?.email ?? null,
      note: who?.note ?? null,
      ...(paid && { paid: { cents: paid.amountCents, currency: paid.currency } }),
      ...(oldEntry?.wholeDay ? { wholeDay: true } : places > 1 && { places }),
    });
  }
  // The same calendar always gives the same list. ISO times sort as times.
  const key = (b: OwnBooking) => `${b.start} ${b.end} ${b.id}`;
  bookings.sort((a, b) => (key(a) < key(b) ? -1 : 1));
  return { bookings, nameless: state.nameless };
}

/** Null where one of them went away meanwhile. */
async function readOnce({ dt, details, payments, now }: ReadDeps, records: readonly BookableRecord[]): Promise<Read | null> {
  const ids = records.flatMap(resourceIdsOf);
  const [found, resources, closed] = await Promise.all([
    dt.bookings.getMany(ids),
    Promise.all(records.map((r) => dt.resources.find(r.id))),
    Promise.all(records.map((r) => closedTimes(dt, r, now()))),
  ]);
  // After the bookings, because a name is written after its booking.
  const rows = Map.groupBy(await details.forCalendars(ids), (d) => d.calendarId);
  const turn = takeTurns();
  const read: { calendar: OwnCalendar; nameless: boolean }[] = [];
  for (const [i, record] of records.entries()) {
    const resource = resources[i];
    if (!resource) return null;
    const on = resourceIdsOf(record);
    const { bookings, nameless } = await bookingsOf(record, on.flatMap((id) => found[id] ?? []), on.flatMap((id) => rows.get(id) ?? []), (id) => payments.paidFor(id), turn);
    read.push({ calendar: calendarOf(record, resource, closed[i] ?? [], bookings), nameless });
  }
  return { calendars: read.map((r) => r.calendar), mayStillGetNames: read.some((r) => r.nameless) };
}

const TRIES = 8;
const PAUSE_MS = 200;

/**
 * deltat has no reading that covers bookings, closed times and several calendars at once, and the names
 * are in another store. So everything is read until two readings in a row are the same: then nothing
 * changed between them, and what they say was true at one moment. Null where it never stood still.
 */
export async function readCalendars(deps: ReadDeps, records: () => readonly BookableRecord[]): Promise<readonly OwnCalendar[] | null> {
  let before: readonly string[] = [];
  for (let tries = 0; tries < TRIES; tries += 1) {
    const read = await readOnce(deps, records());
    const said = read?.calendars.map((c) => JSON.stringify(c)) ?? [];
    if (read && tries > 0 && said.length === before.length && said.every((text, i) => text === before[i])) return read.calendars;
    before = said;
    if (!read || read.mayStillGetNames) await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  }
  return null;
}
