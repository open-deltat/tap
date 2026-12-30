// Outside live-schedule.tsx because both sides call it: the owner's page on the server for the first
// render, the schedule in the browser for every read after it. A function exported from a
// "use client" file cannot be called on the server.

export interface LiveBooking {
  id: string;
  start: number;
  end: number;
  /** Who booked, from booking-details (never the kernel); null when no one is on record. */
  name: string | null;
  email: string | null;
}

/** The owner's view of a booking from the calendar read: time from the kernel, person from booking-details. */
export const liveBooking = (b: { id: string; start: number; end: number; who: { name: string; email: string | null } | null }): LiveBooking => ({
  id: b.id,
  start: b.start,
  end: b.end,
  name: b.who?.name ?? null,
  email: b.who?.email ?? null,
});
