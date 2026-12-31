import { ulid } from "ulid";
import { DetailsFull, type BookingDetails, type BookingDetailsStore, type Full } from "./booking-details";
import { commitAndConfirm, type CommitCalls, type CommitOutcome, type CommitTarget } from "./commit-outcome";
import type { HeldTogether } from "./open-holds";
import { LIMITS } from "./site-limits";

/** `not_written`: deltat was not asked, and still has the hold. `refusal` says why. */
export type HeldOutcome = CommitOutcome | { readonly kind: "not_written"; readonly refusal: { readonly ok: false; readonly error: string } };

/** What a person reads while the disk is full, or the store has no room for another booking. */
const CANNOT_SAVE = "This site cannot save bookings right now";
export const NOT_HELD_UNSAVED = { ok: false, error: `${CANNOT_SAVE}, so nothing was held. Try again in a few minutes.` } as const;
export const NOT_BOOKED_UNSAVED = { ok: false, error: `${CANNOT_SAVE}, so nothing was booked. Try again in a few minutes.` } as const;

/** What somebody reads who wants one more booking on a calendar that is as full as it can get, or null for the whole site: that is nobody's calendar. */
export function shareRefusal(full: Full): { readonly ok: false; readonly error: string } | null {
  switch (full) {
    case "calendar":
      return { ok: false, error: `This calendar has ${LIMITS.recordsPerCalendar.toLocaleString("en")} bookings, the most one calendar can have on this site. Try again in a few days, or ask its owner.` };
    case "owner":
      return { ok: false, error: `The owner of this calendar has ${LIMITS.recordsPerOwner.toLocaleString("en")} bookings on all their calendars, the most one owner can have on this site. Try again in a few days, or ask them.` };
    case "site":
      console.error(`The site has ${LIMITS.records} bookings, the most it keeps, so nobody can book. LIMIT_RECORDS raises that.`);
      return null;
  }
}

/** What `save` returned, or "not_written" when the disk did not take it. */
export function written<T>(what: string, save: () => T): T | "not_written" {
  try {
    return save();
  } catch (err) {
    console.error(`${what} could not be written down: ${String(err)}`);
    return "not_written";
  }
}

/**
 * Book what is held, for `who`. Who it is goes on the disk first, under the ids the bookings then get,
 * so neither a full disk nor a crash leaves a booking that belongs to nobody.
 *
 * The ids are new for every try: of two at once, the refused one takes away its own rows and not those
 * of the booking there is. With an unknown outcome the rows stay, since the booking may be there. A row
 * without a booking is never shown, and `BookingDetailsStore.sweep` removes it.
 */
export async function bookHeld(
  { dt, details }: { readonly dt: CommitCalls; readonly details: Pick<BookingDetailsStore, "put" | "erase"> },
  held: Omit<CommitTarget, "bookingId" | "more"> & { readonly more?: readonly Omit<HeldTogether, "bookingId">[] },
  who: Omit<BookingDetails, "bookingId" | "calendarId">
): Promise<HeldOutcome> {
  const bookingId = ulid();
  const more = (held.more ?? []).map(({ calendarId, holdId }) => ({ calendarId, holdId, bookingId: ulid() }));
  const rows = [{ bookingId, calendarId: held.resourceId }, ...more].map((b) => ({ ...who, bookingId: b.bookingId, calendarId: b.calendarId }));
  try {
    await details.put(...rows);
  } catch (err) {
    console.error(`Who books could not be written down, so nothing was booked: ${String(err)}`);
    return { kind: "not_written", refusal: (err instanceof DetailsFull && shareRefusal(err.full)) || NOT_BOOKED_UNSAVED };
  }
  const outcome = await commitAndConfirm(dt, { ...held, bookingId, more });
  if (outcome.kind === "not_booked") await details.erase({ bookingId: rows.map((r) => r.bookingId) }).catch(() => 0);
  return outcome;
}
