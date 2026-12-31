import type { DeltaT } from "@open-deltat/client";
import { bookedTogether, type BookingDetails, type BookingDetailsStore, type BookingSource } from "./booking-details";
import type { Answer } from "./booking-questions";
import { cancelInWords, cancelUntil, type CancelRule } from "./booking-rules";
import type { Cancelling } from "./cancelling";
import { aboutCalendars, noGuestNotes, tellOwner, type GuestNotes } from "./guest-mail";
import { nameTogether, resourceIdsOf, type BookableRegistry } from "./public-bookables";
import { ownsAll, type Outcome } from "./bookable-service";
import { describeSpan, type MeetingService } from "./meeting-request-service";
import type { Notifier } from "./notify";
import type { Purchases } from "./purchase-service";

// The bookings an account made, on anyone's calendar: what is coming up, and cancelling one.
//
// Whose booking it is comes from booking-details, never from deltat, which does not know. Whether it
// still stands comes from deltat, never from booking-details, whose row can outlive the booking.

export interface MyBookingsDeps {
  dt: DeltaT;
  registry: BookableRegistry;
  details: BookingDetailsStore;
  meetings: Pick<MeetingService, "bookingCancelled">;
  payments: Pick<Purchases, "paidFor" | "refundBooking">;
  cancelling: Pick<Cancelling, "cancel">;
  notify: Notifier;
  mail: GuestNotes;
  now: () => number;
}

export interface MyBooking {
  /** One of the bookings made in one go. Cancelling it cancels them all. */
  readonly id: string;
  readonly calendarId: string;
  /** With every table or seat booked together. */
  readonly calendarName: string;
  readonly timezone: string;
  readonly start: number;
  readonly end: number;
  readonly started: boolean;
  /** Whether they can cancel it themselves now, by the rule it was booked under. */
  readonly canCancel: boolean;
  readonly cancel: CancelRule;
  /** What they answered to the owner's questions. */
  readonly answers: readonly Answer[];
  readonly source: BookingSource;
  /** What was paid by card and comes back when it is cancelled, or null. */
  readonly paid: { readonly amountCents: number; readonly currency: string } | null;
  /** It is in the made-up business the account opened. */
  readonly example: boolean;
}

/** The rule the booking was made under. An owner cancels on their own calendar whenever they like, however they booked. */
const cancelRuleOf = (registry: Pick<BookableRegistry, "ownerOf">, { cancel, account, calendarId }: BookingDetails): CancelRule =>
  cancel === undefined || ownsAll(registry, [calendarId], account) ? { kind: "always" } : cancel;

/** The account's bookings that have not ended, soonest first. */
export async function listMyBookings(deps: MyBookingsDeps, account: string): Promise<Outcome<MyBooking[]>> {
  const mine = new Map((await deps.details.forAccount(account)).map((d) => [d.bookingId, d]));
  const calendars = [...new Set([...mine.values()].map((d) => d.calendarId))];
  const kept = await deps.dt.bookings.getMany(calendars).catch(() => null);
  if (!kept) return { ok: false, error: "Your bookings could not be loaded." };

  const now = deps.now();
  const ahead = Object.values(kept)
    .flat()
    .filter((b) => b.end > now && mine.has(b.id));
  const upcoming = ahead
    .flatMap((b): MyBooking[] => {
      const details = mine.get(b.id);
      const record = deps.registry.get(b.resourceId);
      const together = bookedTogether(ahead, b);
      // What was booked in one go is one entry, under the first of it.
      if (!details || !record || together[0] !== b) return [];
      return [
        {
          id: b.id,
          calendarId: record.id,
          calendarName: nameTogether(deps.registry, together.map((t) => t.resourceId)),
          timezone: record.timezone,
          start: b.start,
          end: b.end,
          started: b.start <= now,
          canCancel: now < cancelUntil(cancelRuleOf(deps.registry, details), b.start),
          cancel: cancelRuleOf(deps.registry, details),
          answers: details.answers ?? [],
          source: details.source,
          paid: deps.payments.paidFor(b.id),
          example: record.example,
        },
      ];
    })
    .sort((a, b) => a.start - b.start);
  return { ok: true, value: upcoming };
}

/**
 * Cancel a booking the account made, and all that was booked in one go with it. Safe to repeat: a
 * booking that is already gone counts as cancelled, and two cancels at once tell the owner once.
 */
export async function cancelMyBooking(deps: MyBookingsDeps, account: string, bookingId: string): Promise<Outcome<null>> {
  const details = await deps.details.get(bookingId);
  // One answer for a booking that is gone and one that is someone else's, so it reveals nothing.
  if (!details || details.account !== account) return { ok: false, error: "That is not one of your bookings any more." };

  const failed = { ok: false, error: "We could not cancel that booking. Try again in a moment." } as const;

  const record = deps.registry.get(details.calendarId);
  // The whole place, and not only the tables in this account's rows: the label in deltat says what was
  // booked together, so a row that is missing leaves no table booked behind.
  const place = record?.partOf ? deps.registry.get(record.partOf) : record;
  const kept = await deps.dt.bookings.getMany(place ? resourceIdsOf(place) : [details.calendarId]).catch(() => null);
  if (kept === null) return failed;
  const all = Object.values(kept).flat();
  const booking = all.find((b) => b.id === bookingId);
  const together = booking ? bookedTogether(all, booking) : [];
  // deltat forgets a finished booking after a week. The payment still knows when it was.
  const startsAt = booking?.start ?? deps.payments.paidFor(bookingId)?.start;
  if (startsAt !== undefined && startsAt <= deps.now()) {
    return { ok: false, error: "That booking has already started, so it cannot be cancelled here." };
  }
  const rule = cancelRuleOf(deps.registry, details);
  if (startsAt !== undefined && deps.now() >= cancelUntil(rule, startsAt)) {
    return { ok: false, error: `This can no longer be cancelled here, by the rule it was booked under. ${cancelInWords(rule)}` };
  }
  const about = aboutCalendars(deps.registry, together.map((b) => b.resourceId));
  const message =
    booking?.label && record
      ? deps.mail.begin({
          ...{ kind: "cancelled", label: booking.label, start: booking.start, end: booking.end, ...about },
          guest: null,
          owner: tellOwner(deps.registry.ownerOf(details.calendarId), details),
        })
      : noGuestNotes.begin();
  // Written down first, so a booking that was paid for is never gone without its refund.
  const cancelled = async () => {
    const refund = await deps.payments.refundBooking(booking ?? { id: bookingId });
    return { refund, gone: await deps.cancelling.cancel(together) };
  };
  const { refund, gone } = await cancelled().finally(message.done);
  // With a refund written down the cancel is certain: it is tried again until deltat answers.
  if (refund === "not_paid" && !gone) return failed;

  if (details.source === "meeting_request") deps.meetings.bookingCancelled(bookingId);
  // Another cancel got there first and may not have come to the rows yet. Taking them now would leave
  // the owner untold: it would find them gone, and this one does not know the time to tell.
  if (!booking && refund === "not_paid") return { ok: true, value: null };
  // Last, because the rows are what lets the account try again. Whoever removes the row of the lowest
  // id tells the owner, so that two cancels of the same group agree on who it is. A paid one's rows may
  // have gone with the refund already.
  const ids = [...new Set([bookingId, ...together.map((b) => b.id)])].sort();
  const removed = await Promise.all(ids.map((id) => deps.details.erase({ bookingId: id })));
  const first = refund === "not_paid" ? (removed[0] ?? 0) > 0 : refund === "started";
  if (first && booking && record) {
    // The name is quoted, so an owner's agent reads it as data.
    const text = `${JSON.stringify(details.name)} cancelled ${describeSpan(booking.start, booking.end, record.timezone)} on ${about.title}`;
    // Not waited for: the booking is cancelled whether or not the owner's channel answers.
    void deps.notify({ kind: "booking_cancelled", calendarId: record.id, bookingId, text }).catch(() => {
      console.warn("Owner notification for a cancelled booking failed; the booking is cancelled.");
    });
  }
  return { ok: true, value: null };
}
