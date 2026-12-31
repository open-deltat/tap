// Outside live-schedule.tsx because both sides call it: the owner's page on the server for the first
// render, the schedule in the browser for every read after it. A function exported from a
// "use client" file cannot be called on the server.

import type { BookingWithWho, OldEntryWithWho } from "@open-deltat/examples/lib/booking-details";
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
  /**
   * An entry of an old calendar can be several bookings, or none. Then the bookings are where its time
   * is drawn (`drawn`), and the entry is what a list has, once and with its whole time (`listed`).
   */
  drawn: boolean;
  listed: boolean;
  /** Something else that stood in the old calendar has some of its time. */
  shares: boolean;
}

/** What is booked as its owner sees it, from the calendar read: time from the kernel, person from booking-details. */
export function liveBookings({ bookings, oldEntries }: { bookings: readonly BookingWithWho[]; oldEntries: readonly OldEntryWithWho[] }): LiveBooking[] {
  const pieces = new Set(oldEntries.flatMap((e) => e.pieces));
  const same = ({ id, resourceId, start, end, who }: Omit<BookingWithWho, "alongWith">) => ({
    ...{ id, resourceId, start, end },
    name: who?.name ?? null,
    email: who?.email ?? null,
    answers: who?.answers ?? [],
    guestUntold: who?.guestUntold ?? false,
  });
  return [
    ...bookings.map((b) => ({ ...same(b), alongWith: b.alongWith, drawn: true, listed: !pieces.has(b.id), shares: false })),
    ...oldEntries.map((e) => ({ ...same(e), alongWith: [], drawn: false, listed: true, shares: e.shares })),
  ];
}

/** What stood in the old calendar at the same time as `one`, on the same calendar or table. It stays when `one` is cancelled. */
export const atTheSameTime = (one: LiveBooking, all: readonly LiveBooking[]): LiveBooking[] =>
  all.filter((b) => b.listed && b.id !== one.id && b.resourceId === one.resourceId && (b.shares || one.shares) && b.start < one.end && b.end > one.start);
