"use server";

import type { AvailabilitySlot } from "@open-deltat/client";
import { dtPublic } from "../lib/deltat";
import { publicRegistry } from "../lib/public-registry";
import { bookingDetails } from "../lib/booking-details-live";
import { openHolds } from "../lib/open-holds-live";
import { payments } from "../lib/payments-live";
import type { BookingWithWho } from "../lib/booking-details";
import * as service from "../lib/bookable-service";
import type { Outcome } from "../lib/bookable-service";
import { createRateLimiter } from "../lib/rate-limit";
import { callerIp } from "../lib/caller";
import { authEnabled, getSessionPrincipal } from "../lib/auth-session";
import { createHoldBudget } from "../lib/hold-budget";
import { ReleaseHoldInput } from "../lib/hold-release";
import { readPlaceDay } from "../lib/place-service";
import type { PlaceTime } from "../lib/place-times";
import { slotReadStart } from "../lib/slots";

// The booking edge. Same split as the create side: rate limiting and caller identity here, the
// logic (including the registry gate on every entry point) in `lib/bookable-service`.

const deps = { dt: dtPublic, registry: publicRegistry, details: bookingDetails, openHolds, payments };

const HOUR_MS = 3_600_000;

const holdBudget = createHoldBudget();

// Releasing is bounded here rather than in the beacon route handler because this action is a public
// endpoint in its own right (a Next action id is discoverable in the page bundle), so the two share
// one limiter or neither is really limited. One hold legitimately produces up to three release
// attempts — the in-app cleanup, the teardown beacon, and the next mount's sweep — so the budget is
// five per hold: a visitor who reloads a few times never trips it, while an enumerator runs out of
// window long before it has guessed 80 bits of hold id.
const perCallerReleases = createRateLimiter({ limit: 100, windowMs: HOUR_MS });
const siteWideReleases = createRateLimiter({ limit: 3_000, windowMs: HOUR_MS });

export type BookingResult<T> = Outcome<T>;

export async function getPublicSlots(
  id: string,
  start: number,
  end: number
): Promise<AvailabilitySlot[]> {
  return service.listSlots(deps, id, start, end);
}

/**
 * Free time from now to the end of the horizon open hours are written for, in one read: the booking
 * page derives both its open days and each day's slots from it. One day past the horizon, because
 * the horizon's last day is a whole day in the calendar's zone. It starts before now so that the
 * slots fall where search finds them (slotReadStart); the page drops the ones already past.
 */
export async function getPublicOpenTime(id: string): Promise<{ horizonDays: number; spans: AvailabilitySlot[] }> {
  const now = Date.now();
  const spans = await service.listSlots(deps, id, slotReadStart(now), now + (service.HORIZON_DAYS + 1) * 24 * HOUR_MS);
  return { horizonDays: service.HORIZON_DAYS, spans };
}

/** What is free at a place with a plan on one day, YYYY-MM-DD by the clock there. */
export async function getPlaceDay(id: string, day: string): Promise<PlaceTime[]> {
  return readPlaceDay(deps, id, day);
}

export async function holdPublicSlot(
  id: string,
  start: number,
  end: number
): Promise<Outcome<{ holdId: string; expiresAt: number }>> {
  const person = await getSessionPrincipal();
  // Enforced here rather than in the UI, so the booker's sign-in prompt is a courtesy and this is
  // the actual gate.
  if (service.holdNeedsSignIn(publicRegistry.get(id), person !== null)) return service.SIGN_IN_REQUIRED;
  const verdict = holdBudget(person ? { principalId: person.principalId } : { address: await callerIp() });
  // Where sign-in is not set up, asking for it would lead nowhere.
  if (verdict === "sign-in" && authEnabled()) return service.SIGN_IN_REQUIRED;
  if (verdict !== "allowed") {
    return { ok: false, error: "Too many holds just now. Try again later." };
  }
  return service.holdSlot(deps, id, start, end, person?.principalId ?? null);
}

export async function commitPublicHold(
  id: string,
  holdId: string,
  bookedBy: string,
  email: string | null = null
): Promise<Outcome<{ bookingId: string }>> {
  return service.commitHold(deps, id, holdId, bookedBy, email, (await getSessionPrincipal())?.principalId ?? null);
}

/**
 * Give a held slot back. The one write on this surface that only ever subtracts, which is why it is
 * also reachable from the unauthenticated beacon route: the worst a caller can do with it is free a
 * slot they already hold the id for.
 *
 * Silent on rejection, deliberately. A release is best-effort by design (the TTL is the real
 * backstop) and its noisiest caller is a `sendBeacon` that is not around to read a reply, so an
 * outcome type here would be a return value nobody could act on.
 */
export async function releasePublicHold(id: string, holdId: string): Promise<void> {
  if (!ReleaseHoldInput.safeParse({ id, holdId }).success) return;
  if (!perCallerReleases.check(await callerIp()).allowed || !siteWideReleases.check("site").allowed) {
    return;
  }
  return service.releaseHold(deps, id, holdId);
}

export async function getPublicBookings(
  id: string,
  manageKey: string,
  window: { start: number; end: number }
): Promise<Outcome<BookingWithWho[]>> {
  return service.listBookings(deps, id, manageKey, window);
}
