"use server";

import { getAvailability, getMultiResourceAvailability } from "../../actions/availability";
import { getMultiResourceBookings } from "../../actions/bookings";
import type { AskedTime } from "../../lib/asked-time";
import { dt } from "../../lib/deltat";
import { roomForTurnover } from "../../lib/free-time";
import type { AvailabilitySlot, BookedResource, Booking } from "../../lib/schemas";
import { aroundDay } from "../../lib/today";
import { seatGuests } from "./guests";
import { seedRestaurant } from "./seed";
import { BAR, SECTIONS, TURNOVER_MINUTES } from "./structure";

export interface Table extends BookedResource {
  name: string;
  section: string;
  maxGuests: number;
}

/** One calendar with several places, not a table. */
export interface Bar extends BookedResource {
  name: string;
}

export interface Service {
  /** When the restaurant is open. */
  hours: AvailabilitySlot[];
  /** When each table can be booked, with the time to reset it before the next guests. */
  tables: Record<string, AvailabilitySlot[]>;
  barBookings: Booking[];
}

export interface RestaurantView {
  asked: AskedTime | null;
  id: string;
  tables: Table[];
  bar: Bar | null;
  service: Service;
}

/** One day's service, or whatever else lies between `start` and `end`. */
export async function readService(id: string, tableIds: string[], barId: string | null, { start, end }: AvailabilitySlot): Promise<Service> {
  const [hours, free, bookings] = await Promise.all([
    getAvailability(id, start, end),
    getMultiResourceAvailability(tableIds, start, end),
    getMultiResourceBookings(barId ? [...tableIds, barId] : tableIds, { start, end }),
  ]);
  const roomAt = (tableId: string) => roomForTurnover(free[tableId] ?? [], bookings[tableId] ?? [], { id: tableId, capacity: 1, bufferAfter: TURNOVER_MINUTES * 60_000 });
  return { hours, tables: Object.fromEntries(tableIds.map((tableId) => [tableId, roomAt(tableId)])), barBookings: (barId && bookings[barId]) || [] };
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
  // Two days, because late in the evening the page opens on tomorrow.
  return { asked, id, tables, bar, service: await readService(id, tables.map((t) => t.id), bar?.id ?? null, aroundDay(asked?.at, 2)) };
}
