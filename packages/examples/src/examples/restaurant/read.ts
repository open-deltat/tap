"use server";

import type { AskedTime } from "../../lib/asked-time";
import { dt } from "../../lib/deltat";
import { asIfReleased, roomForTurnover } from "../../lib/free-time";
import { heldBy } from "../../lib/hold-line";
import type { AvailabilitySlot, BookedResource } from "../../lib/schemas";
import { aroundDay } from "../../lib/today";
import { seatGuests } from "./guests";
import { seedRestaurant } from "./seed";
import { BAR, GUEST_DAYS, SECTIONS, TURNOVER_MINUTES } from "./structure";

const TURNOVER_MS = TURNOVER_MINUTES * 60_000;

export interface Table extends BookedResource {
  name: string;
  section: string;
  maxGuests: number;
}

/** One calendar with several places, not a table. */
export interface Bar extends BookedResource {
  name: string;
}

/** When a table can be booked, with the time to reset it before the next guests. */
export interface TableTimes {
  free: AvailabilitySlot[];
  /** The same if everybody gave up what they only hold. Empty while nobody holds anything. */
  unlessHeld: AvailabilitySlot[];
}

/** So many of the bar's places from `start` to `end`. */
export interface Places extends AvailabilitySlot {
  places: number;
}

/** What the visitor's own page holds is free here: it is free for them. */
export interface Service {
  /** When the restaurant is open. */
  hours: AvailabilitySlot[];
  tables: Record<string, TableTimes>;
  bar: { booked: Places[]; held: Places[] };
}

export interface RestaurantView {
  asked: AskedTime | null;
  /** The first of the days that can be picked, as some moment in it. */
  from: number;
  id: string;
  tables: Table[];
  bar: Bar | null;
  service: Service;
}

/** Guests who come and go together as one entry. A bar has far too many of them for one each. */
function together(slots: readonly AvailabilitySlot[]): Places[] {
  const byTime = Map.groupBy(slots, ({ start, end }) => `${start} ${end}`);
  return [...byTime.values()].map((same) => ({ start: same[0].start, end: same[0].end, places: same.length }));
}

/** All the days that can be picked, so that another day is there at once. `page` is the name useHold gave the visitor's page. */
export async function readService(id: string, tableIds: string[], barId: string | null, from: number, page?: string): Promise<Service> {
  const span = aroundDay(from, GUEST_DAYS);
  const ids = barId ? [...tableIds, barId] : tableIds;
  // One after the other: a hold that is placed or booked in between is then seen twice, not missed.
  const [hours, free] = await Promise.all([dt.availability.get({ resourceId: id, ...span }), dt.availability.getMany({ resourceIds: tableIds, ...span })]);
  const holds = await dt.holds.getMany(ids, span);
  const bookings = await dt.bookings.getMany(ids, span);

  const own = heldBy(page);
  const now = Date.now();
  const holdsOf = (placeId: string) => (holds[placeId] ?? []).filter((h) => h.expiresAt > now);
  const timesOf = (tableId: string): TableTimes => {
    const shape = { id: tableId, capacity: 1, bufferAfter: TURNOVER_MS };
    const booked = bookings[tableId] ?? [];
    const all = holdsOf(tableId);
    const others = all.filter((h) => !own.has(h.id));
    const without = (gone: typeof all) => asIfReleased(free[tableId] ?? [], gone, TURNOVER_MS, hours);
    return {
      free: roomForTurnover(without(all.filter((h) => own.has(h.id))), [...booked, ...others], shape),
      unlessHeld: others.length > 0 ? roomForTurnover(without(all), booked, shape) : [],
    };
  };
  return {
    hours,
    tables: Object.fromEntries(tableIds.map((tableId) => [tableId, timesOf(tableId)])),
    bar: { booked: together((barId && bookings[barId]) || []), held: together(barId ? holdsOf(barId).filter((h) => !own.has(h.id)) : []) },
  };
}

export async function readRestaurant(asked: AskedTime | null): Promise<RestaurantView> {
  const id = await seedRestaurant();
  const all = await dt.resources.get();
  const under = (parentId: string | undefined, name: string) => all.find((r) => r.parentId === parentId && r.name === name);
  // How many guests a table seats is in the structure only: Δt keeps no such number.
  const tables = SECTIONS.flatMap((section) => {
    const room = under(id, section.name);
    return section.tables.flatMap(({ name, maxGuests }): Table[] => {
      const row = room && under(room.id, name);
      return row ? [{ id: row.id, name, section: section.name, maxGuests, capacity: row.capacity, bufferMinutes: TURNOVER_MINUTES }] : [];
    });
  });
  const barRow = under(under(id, BAR.section)?.id, BAR.name);
  const bar = barRow ? { id: barRow.id, name: BAR.name, capacity: barRow.capacity, bufferMinutes: TURNOVER_MINUTES } : null;
  await seatGuests(id, tables, bar);
  const from = Math.max(Date.now(), asked?.at ?? 0);
  return { asked, from, id, tables, bar, service: await readService(id, tables.map((t) => t.id), bar?.id ?? null, from) };
}
