"use server";

import { dt } from "../lib/deltat";
import { DemoSeats, DemoSlots, readDemo, type DemoSlot } from "../lib/demo-limits";
import { spendDemo } from "../lib/spend-demo";
import { releaseHoldsThenBook, type BookHeldSeatsInput } from "../lib/booking-flow";
import { getSessionId, recordMine } from "../lib/session";
import { untrack } from "../lib/session-bookings";
import type { Booking } from "@open-deltat/client";

async function forgetMine(ids: string[]): Promise<void> {
  try {
    const sid = await getSessionId();
    if (sid) for (const id of ids) untrack(sid, id);
  } catch {
    /* ignore */
  }
}

/**
 * Book seats the client currently holds. Releases each seat's hold before booking so the
 * atomic batch does not conflict with the client's own holds (see lib/booking-flow.ts).
 */
export async function bookHeldSeats(input: BookHeldSeatsInput): Promise<Booking[]> {
  const seats = readDemo(DemoSeats, input);
  await spendDemo(seats.seatIds.length);
  const created = await releaseHoldsThenBook(dt, seats);
  await recordMine(created);
  return created;
}

export async function bookSlot(input: DemoSlot): Promise<Booking> {
  const [booking] = await batchBookSlots([input]);
  return booking;
}

export async function batchBookSlots(input: DemoSlot[]): Promise<Booking[]> {
  const slots = readDemo(DemoSlots, input);
  await spendDemo(slots.length);
  const created = await dt.bookings.create(slots);
  await recordMine(created);
  return created;
}

export async function cancelBooking(id: string): Promise<void> {
  await spendDemo(1);
  await dt.bookings.cancel(id);
  await forgetMine([id]);
}

export async function getMultiResourceBookings(
  resourceIds: string[],
  window?: { start: number; end: number }
): Promise<Record<string, Booking[]>> {
  return dt.bookings.getMany(resourceIds, window);
}
