"use server";

import { getSessionId } from "@open-deltat/examples/lib/session";
import { listBookings, clearSession, BOOKING_TTL_MS } from "@open-deltat/examples/lib/session-bookings";

export interface MyBookings {
  /** `leftMs` counts from the answer: the visitor's clock may not agree with this one. */
  bookings: { id: string; label: string | null; start: number; end: number; leftMs: number }[];
  ttlMs: number;
}

export async function getMyBookings(): Promise<MyBookings> {
  const sid = await getSessionId();
  const now = Date.now();
  return {
    bookings: (sid ? listBookings(sid) : []).map(({ booking, expiresAt }) => ({
      id: booking.id,
      label: booking.label,
      start: booking.start,
      end: booking.end,
      leftMs: expiresAt - now,
    })),
    ttlMs: BOOKING_TTL_MS,
  };
}

export async function clearMyBookings(): Promise<void> {
  const sid = await getSessionId();
  if (sid) await clearSession(sid);
}
