"use server";

import type { Price } from "../lib/agreed-price";
import { dtPublic } from "../lib/deltat";
import { publicRegistry } from "../lib/public-registry";
import { bookingDetails } from "../lib/booking-details-live";
import { notReached, type NotReached } from "../lib/far-booking";
import { readFarId, readFarIds } from "../lib/far-id";
import { bookPicked, holdPicked, PickedIds, type Confirmation } from "../lib/guest-booking";
import type { MailReach } from "../lib/guest-mail";
import { guestMail } from "../lib/guest-mail-live";
import { meetingRequests } from "../lib/meeting-requests-live";
import { farBookings } from "../lib/names-live";
import { openHolds } from "../lib/open-holds-live";
import { payments } from "../lib/payments-live";
import type { BookingWithWho } from "../lib/booking-details";
import * as service from "../lib/bookable-service";
import type { Outcome } from "../lib/bookable-service";
import { createRateLimiter } from "../lib/rate-limit";
import { callerIp } from "../lib/caller";
import { authEnabled, getSessionPrincipal } from "../lib/auth-session";
import type { Held } from "../lib/anyone-free";
import { CEILINGS, type Filled } from "../lib/booking-rules";
import { holdBudget, type HoldCaller } from "../lib/hold-budget";
import { ReleaseHoldInput } from "../lib/hold-release";
import { NOBODY_FREE, readListTimes, readPlaceDay, type ListOpenTime } from "../lib/place-service";
import type { PlaceTime } from "../lib/place-times";
import { slotReadStart } from "../lib/slots";
import { getPublicBookable } from "./public-bookables";

// The booking edge. Same split as the create side: rate limiting and caller identity here, the
// logic (including the registry gate on every entry point) in `lib/bookable-service`.

const deps = { dt: dtPublic, registry: publicRegistry, details: bookingDetails, openHolds, requests: meetingRequests, payments, mail: guestMail, budget: holdBudget };

const HOUR_MS = 3_600_000;

// An id with a name in front is a calendar on somebody's own server (far-id.ts). It is read, held and
// booked there, and each function below hands it on before anything of this site is touched.

/** The page says that the times could not be loaded, and offers to try again. */
function reached<T>(name: string, found: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly why: NotReached }): T {
  if (!found.ok) throw new Error(notReached(name, found.why));
  return found.value;
}

const accountHere = async (): Promise<string | null> => (await getSessionPrincipal())?.principalId ?? null;
const caller = async (): Promise<HoldCaller> => ({ account: await accountHere(), address: await callerIp() });

// Releasing is bounded here rather than in the beacon route handler because this action is a public
// endpoint in its own right (a Next action id is discoverable in the page bundle), so the two share
// one limiter or neither is really limited. One hold legitimately produces up to three release
// attempts — the in-app cleanup, the teardown beacon, and the next mount's sweep — so the budget is
// five per hold: a visitor who reloads a few times never trips it, while an enumerator runs out of
// window long before it has guessed 80 bits of hold id.
const perCallerReleases = createRateLimiter({ limit: 100, windowMs: HOUR_MS });
const siteWideReleases = createRateLimiter({ limit: 3_000, windowMs: HOUR_MS });

export type BookingResult<T> = Outcome<T>;

/**
 * Free time from now as far ahead as the visitor can book, in one read: the booking page derives both
 * its open days and each day's slots from it. It starts before now so that the slots fall where
 * search finds them (slotReadStart); the page drops the ones that `opening` leaves out.
 */
export async function getPublicOpenTime(id: string): Promise<service.OpenTime> {
  const far = readFarId(id);
  if (far) return reached(far.name, await farBookings.openTime(far, await callerIp()));
  if (!(await getPublicBookable(id))) return service.NOTHING_OPEN;
  const now = Date.now();
  return service.openTime(deps, id, slotReadStart(now), now + (CEILINGS.daysAhead + 1) * 24 * HOUR_MS, await accountHere());
}

/** What is free at a place with a plan on one day, YYYY-MM-DD by the clock there. */
export async function getPlaceDay(id: string, day: string): Promise<PlaceTime[]> {
  const far = readFarId(id);
  if (far) return reached(far.name, await farBookings.day(far, day, await callerIp()));
  return (await getPublicBookable(id)) ? readPlaceDay(deps, id, day, await accountHere()) : [];
}

/** The free time of everybody on a list of people or rooms, as getPublicOpenTime for one calendar. A calendar on another server never comes with a list (guest-desk.ts). */
export async function getListTimes(id: string): Promise<ListOpenTime> {
  return (await getPublicBookable(id)) ? readListTimes(deps, id, await accountHere()) : NOBODY_FREE;
}

/** Hold one time for whoever is signed in, or for a visitor where the owner allows it (guest-booking.ts). */
export async function holdPublicSlot(
  picked: readonly string[],
  start: number,
  end: number
): Promise<Outcome<Held & { mail: MailReach }>> {
  const parsed = PickedIds.safeParse(picked);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Pick again." };
  const guest = await caller();
  const far = readFarIds(parsed.data);
  if (far) return farBookings.hold(far.name, far.ids, start, end, guest);
  return holdPicked({ ...deps, canSignIn: authEnabled() }, guest, parsed.data, start, end);
}

export async function commitPublicHold(id: string, holdId: string, filled: Filled, seen: Price): Promise<Outcome<Confirmation>> {
  const guest = await caller();
  const far = readFarId(id);
  return far ? farBookings.book(far, guest, { holdId, filled, seen }) : bookPicked(deps, guest, id, { holdId, filled, seen });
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
  const far = readFarId(id);
  return far ? farBookings.release(far, holdId) : service.releaseHold(deps, id, holdId);
}

export async function getPublicBookings(
  id: string,
  manageKey: string,
  window: { start: number; end: number }
): Promise<Outcome<BookingWithWho[]>> {
  return service.listBookings(deps, id, manageKey, window);
}
