"use server";

import { dtPublic } from "../lib/deltat";
import { publicRegistry } from "../lib/public-registry";
import { bookingDetails } from "../lib/booking-details-live";
import { cancelling } from "../lib/cancelling-live";
import { guestMail } from "../lib/guest-mail-live";
import { meetings } from "../lib/meetings";
import { payments } from "../lib/payments-live";
import { ownerNotifier } from "../lib/owner-notifier";
import { getSessionPrincipal } from "../lib/auth-session";
import { readFarId } from "../lib/far-id";
import { farBookings } from "../lib/names-live";
import * as service from "../lib/my-bookings";
import type { MyBooking } from "../lib/my-bookings";
import type { Outcome } from "../lib/bookable-service";

// The signed-in person's own bookings. The account always comes from the verified session, never from
// the caller: an action can be called by anyone who can post to the site.

const deps = { dt: dtPublic, registry: publicRegistry, details: bookingDetails, meetings, payments, cancelling, notify: ownerNotifier, mail: guestMail, now: Date.now };

export async function myBookings(): Promise<Outcome<MyBooking[]>> {
  const person = await getSessionPrincipal();
  if (!person) return { ok: false, error: "Sign in to see your bookings." };
  return service.listMyBookings(deps, person.principalId);
}

export async function cancelMyBooking(bookingId: string): Promise<Outcome<null>> {
  const person = await getSessionPrincipal();
  if (!person) return { ok: false, error: "Sign in to cancel a booking." };
  const far = readFarId(bookingId);
  if (far) return farBookings.cancel(far, person.principalId);
  return service.cancelMyBooking(deps, person.principalId, bookingId);
}
