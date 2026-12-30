// Outside live-schedule.tsx because both sides call it: the owner's page on the server for the first
// render, the schedule in the browser for every read after it. A function exported from a
// "use client" file cannot be called on the server.

import type { BookingWithWho } from "@open-deltat/examples/lib/booking-details";
import type { Answer } from "@open-deltat/examples/lib/booking-questions";

export interface LiveBooking {
  id: string;
  /** What is booked: the calendar, or a table or seat on its plan. */
  resourceId: string;
  start: number;
  end: number;
  /** Who booked, from booking-details (never the kernel); null when no one is on record. */
  name: string | null;
  email: string | null;
  answers: readonly Answer[];
  /** Nobody hears by email that it is cancelled, although there is an address. */
  guestUntold: boolean;
  /** The other tables or seats booked in one go with it. Cancelling one cancels them all. */
  alongWith: readonly string[];
}

/** The owner's view of a booking from the calendar read: time from the kernel, person from booking-details. */
export const liveBooking = (b: BookingWithWho): LiveBooking => ({
  id: b.id,
  resourceId: b.resourceId,
  start: b.start,
  end: b.end,
  name: b.who?.name ?? null,
  email: b.who?.email ?? null,
  answers: b.who?.answers ?? [],
  guestUntold: b.who?.guestUntold ?? false,
  alongWith: b.alongWith,
});
