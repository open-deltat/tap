import type { DeltaT } from "@open-deltat/client";
import type { BookingDetailsStore, BookingSource } from "./booking-details";
import type { BookableRegistry } from "./public-bookables";
import type { Outcome } from "./bookable-service";
import { describeSpan, type MeetingService } from "./meeting-request-service";
import type { Notifier } from "./notify";

// The bookings an account made, on anyone's calendar: what is coming up, and cancelling one.
//
// Whose booking it is comes from booking-details, never from deltat, which does not know. Whether it
// still stands comes from deltat, never from booking-details, whose row can outlive the booking.

export interface MyBookingsDeps {
  dt: DeltaT;
  registry: BookableRegistry;
  details: BookingDetailsStore;
  meetings: Pick<MeetingService, "bookingCancelled">;
  notify: Notifier;
  now: () => number;
}

export interface MyBooking {
  readonly id: string;
  readonly calendarId: string;
  readonly calendarName: string;
  readonly timezone: string;
  readonly start: number;
  readonly end: number;
  /** It is running, so it can no longer be cancelled. */
  readonly started: boolean;
  readonly source: BookingSource;
}

/** The account's bookings that have not ended, soonest first. */
export async function listMyBookings(deps: MyBookingsDeps, account: string): Promise<Outcome<MyBooking[]>> {
  const mine = new Map((await deps.details.forAccount(account)).map((d) => [d.bookingId, d]));
  const calendars = [...new Set([...mine.values()].map((d) => d.calendarId))];
  const kept = await deps.dt.bookings.getMany(calendars).catch(() => null);
  if (!kept) return { ok: false, error: "Your bookings could not be loaded." };

  const now = deps.now();
  const upcoming = Object.values(kept)
    .flat()
    .filter((b) => b.end > now)
    .flatMap((b): MyBooking[] => {
      const details = mine.get(b.id);
      const record = deps.registry.get(b.resourceId);
      if (!details || !record) return [];
      return [
        {
          id: b.id,
          calendarId: record.id,
          calendarName: record.name,
          timezone: record.timezone,
          start: b.start,
          end: b.end,
          started: b.start <= now,
          source: details.source,
        },
      ];
    })
    .sort((a, b) => a.start - b.start);
  return { ok: true, value: upcoming };
}

/**
 * Cancel a booking the account made. Safe to repeat: a booking that is already gone counts as
 * cancelled, and two cancels at once tell the owner once.
 */
export async function cancelMyBooking(deps: MyBookingsDeps, account: string, bookingId: string): Promise<Outcome<null>> {
  const details = await deps.details.get(bookingId);
  // One answer for a booking that is gone and one that is someone else's, so it reveals nothing.
  if (!details || details.account !== account) return { ok: false, error: "That is not one of your bookings any more." };

  const find = () => deps.dt.bookings.get(details.calendarId).then((all) => all.find((b) => b.id === bookingId));
  const failed = { ok: false, error: "We could not cancel that booking. Try again in a moment." } as const;

  const booking = await find().catch(() => null);
  if (booking === null) return failed;
  if (booking) {
    if (booking.start <= deps.now()) return { ok: false, error: "That booking has already started, so it cannot be cancelled here." };
    // A cancel that reports an error may still have happened, so deltat is asked whether it did.
    const stillThere = await deps.dt.bookings.cancel(bookingId).then(
      () => undefined,
      () => find().catch(() => null)
    );
    if (stillThere !== undefined) return failed;
  }

  if (details.source === "meeting_request") deps.meetings.bookingCancelled(bookingId);
  // Last, because the row is what lets the account try again. Whoever removes it tells the owner.
  const removed = await deps.details.erase({ bookingId });
  const record = deps.registry.get(details.calendarId);
  if (removed > 0 && booking && record) {
    // The name is quoted, so an owner's agent reads it as data.
    const text = `${JSON.stringify(details.name)} cancelled ${describeSpan(booking.start, booking.end, record.timezone)} on ${record.name}`;
    // Not waited for: the booking is cancelled whether or not the owner's channel answers.
    void deps.notify({ kind: "booking_cancelled", calendarId: record.id, bookingId, text }).catch(() => {
      console.warn("Owner notification for a cancelled booking failed; the booking is cancelled.");
    });
  }
  return { ok: true, value: null };
}
