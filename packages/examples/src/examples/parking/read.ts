"use server";

import { getMultiResourceAvailability } from "../../actions/availability";
import { getMultiResourceBookings } from "../../actions/bookings";
import { dt } from "../../lib/deltat";
import type { AvailabilitySlot, Booking } from "../../lib/schemas";
import { aroundDay } from "../../lib/today";
import { seedParking } from "./seed";
import { FLOORS } from "./structure";

export interface Zone {
  id: string;
  name: string;
  capacity: number;
  price: number;
}

export interface Spots {
  /** By zone. */
  open: Record<string, AvailabilitySlot[]>;
  bookings: Record<string, Booking[]>;
}

export interface ParkingView extends Spots {
  floors: { name: string; zones: Zone[] }[];
}

/** Two days, because somebody can park all day from tonight. */
export async function readSpots(zoneIds: string[]): Promise<Spots> {
  const { start, end } = aroundDay(Date.now(), 2);
  const [open, bookings] = await Promise.all([
    getMultiResourceAvailability(zoneIds, start, end),
    getMultiResourceBookings(zoneIds, { start, end }),
  ]);
  return { open, bookings };
}

export async function readParking(): Promise<ParkingView> {
  const [garageId] = await seedParking();
  const all = await dt.resources.get();
  const floors = FLOORS.map((floor) => {
    const row = all.find((r) => r.parentId === garageId && r.name === floor.name);
    const zones = floor.zones.flatMap(({ name, price }): Zone[] => {
      const zone = row && all.find((r) => r.parentId === row.id && r.name === name);
      return zone ? [{ id: zone.id, name, price, capacity: zone.capacity }] : [];
    });
    return { name: floor.name, zones };
  });
  return { floors, ...(await readSpots(floors.flatMap((f) => f.zones.map((z) => z.id)))) };
}
