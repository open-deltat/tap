"use server";

import type { AvailabilitySlot, Booking, Hold } from "@open-deltat/client";
import { getMultiResourceAvailability } from "./availability";
import { getMultiResourceBookings } from "./bookings";
import { getMultiResourceHolds } from "./holds";

export interface SeatStateMaps {
  availability: Record<string, AvailabilitySlot[]>;
  bookings: Record<string, Booking[]>;
  holds: Record<string, Hold[]>;
}

/** Most seats have no booking and no hold, and a list of nothing for each of them is most of the answer. */
const withoutEmpty = <T>(byId: Record<string, T[]>): Record<string, T[]> =>
  Object.fromEntries(Object.entries(byId).filter(([, rows]) => rows.length > 0));

/**
 * Everything a seat map needs in ONE round-trip. The three reads run concurrently server-side, so
 * the client pays a single browser→server hop instead of three. (Next serializes separate server
 * actions, so the previous Promise.all of three actions cost three sequential round-trips, that
 * was the real latency, not the queries, which the engine answers in single-digit ms.) A seat that is
 * missing from one of the lists has nothing there.
 */
export async function getSeatState(
  seatIds: string[],
  start: number,
  end: number
): Promise<SeatStateMaps> {
  const [availability, bookings, holds] = await Promise.all([
    getMultiResourceAvailability(seatIds, start, end),
    getMultiResourceBookings(seatIds, { start, end }),
    getMultiResourceHolds(seatIds),
  ]);
  return { availability, bookings: withoutEmpty(bookings), holds: withoutEmpty(holds) };
}
