import { cookies } from "next/headers";
import type { Booking } from "@open-deltat/client";
import { trackBookings } from "./session-bookings";
import { VISITOR_COOKIE } from "./visitor";

export async function getSessionId(): Promise<string | null> {
  return (await cookies()).get(VISITOR_COOKIE)?.value ?? null;
}

// Register the bookings the visitor just made so the sidebar can show them and the reaper can
// auto-clear them after the TTL. Without a visitor cookie nobody sees them listed, and they still go.
export async function recordMine(bookings: Booking[]): Promise<void> {
  const sid = await getSessionId().catch(() => null);
  trackBookings(sid ?? "no-cookie", bookings, Date.now());
}
