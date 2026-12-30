"use server";

import { z } from "zod";
import { Price, priceToAsk } from "../lib/agreed-price";
import { dtPublic } from "../lib/deltat";
import { publicRegistry } from "../lib/public-registry";
import { bookingDetails } from "../lib/booking-details-live";
import { aboutCalendars, type MailReach } from "../lib/guest-mail";
import { guestMail } from "../lib/guest-mail-live";
import { openHolds } from "../lib/open-holds-live";
import { payments } from "../lib/payments-live";
import type { BookingWithWho } from "../lib/booking-details";
import * as service from "../lib/bookable-service";
import type { Outcome } from "../lib/bookable-service";
import { createRateLimiter } from "../lib/rate-limit";
import { callerIp } from "../lib/caller";
import { authEnabled, getSessionPrincipal } from "../lib/auth-session";
import { MAX_TOGETHER } from "../lib/floor-plan";
import { holdBudget } from "../lib/hold-budget";
import { ReleaseHoldInput } from "../lib/hold-release";
import { readPlaceDay } from "../lib/place-service";
import type { PlaceTime } from "../lib/place-times";
import { slotReadStart, type Slot } from "../lib/slots";
import { getPublicBookable } from "./public-bookables";

// The booking edge. Same split as the create side: rate limiting and caller identity here, the
// logic (including the registry gate on every entry point) in `lib/bookable-service`.

const deps = { dt: dtPublic, registry: publicRegistry, details: bookingDetails, openHolds, payments, mail: guestMail };

const HOUR_MS = 3_600_000;

const PickedIds = z.array(z.string()).min(1).max(MAX_TOGETHER);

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
 * Free time from now to the end of the horizon open hours are written for, in one read: the booking
 * page derives both its open days and each day's slots from it. One day past the horizon, because
 * the horizon's last day is a whole day in the calendar's zone. It starts before now so that the
 * slots fall where search finds them (slotReadStart); the page drops the ones already past.
 */
export async function getPublicOpenTime(id: string): Promise<{ horizonDays: number; turnoverMinutes: number; spans: Slot[] }> {
  if (!(await getPublicBookable(id))) return { horizonDays: service.HORIZON_DAYS, turnoverMinutes: 0, spans: [] };
  const now = Date.now();
  const open = await service.openTime(deps, id, slotReadStart(now), now + (service.HORIZON_DAYS + 1) * 24 * HOUR_MS);
  return { horizonDays: service.HORIZON_DAYS, ...open };
}

/** What is free at a place with a plan on one day, YYYY-MM-DD by the clock there. */
export async function getPlaceDay(id: string, day: string): Promise<PlaceTime[]> {
  return (await getPublicBookable(id)) ? readPlaceDay(deps, id, day) : [];
}

/**
 * Hold one time on a calendar, or on several tables or seats of one plan: all of them or none. `mail` is
 * who a confirmation can still go to, so that the form can say before booking when none will come.
 */
export async function holdPublicSlot(
  picked: readonly string[],
  start: number,
  end: number
): Promise<Outcome<{ holdId: string; expiresAt: number; mail: MailReach }>> {
  const parsed = PickedIds.safeParse(picked);
  if (!parsed.success) return { ok: false, error: `Pick between one and ${MAX_TOGETHER}.` };
  const ids = parsed.data;
  const person = await getSessionPrincipal();
  // Enforced here rather than in the UI, so the booker's sign-in prompt is a courtesy and this is
  // the actual gate.
  if (ids.some((id) => service.holdNeedsSignIn(publicRegistry.get(id), person !== null))) return service.SIGN_IN_REQUIRED;
  const account = person?.principalId ?? null;
  const counted = service.ownsAll(publicRegistry, ids, account) ? null : { account, address: await callerIp() };
  const verdict = counted ? holdBudget.ask(counted, ids.length) : "allowed";
  // Where sign-in is not set up, asking for it would lead nowhere.
  if (verdict === "sign-in" && authEnabled()) return service.SIGN_IN_REQUIRED;
  if (verdict !== "allowed") {
    return { ok: false, error: "Too many holds just now. Try again later." };
  }
  const held = await service.holdTogether(deps, ids, start, end, account);
  if (!held.ok) {
    if (counted) holdBudget.refused(counted, ids.length);
    return held;
  }
  return { ok: true, value: { ...held.value, mail: guestMail.reach(aboutCalendars(publicRegistry, ids), account) } };
}

export type Confirmation = ({ readonly kind: "booked" } & service.Booked) | { readonly kind: "costs_more"; readonly price: Price };

/** Book what is held at the price the visitor saw, or say what it costs now, with nothing booked, when that is more. */
export async function commitPublicHold(id: string, holdId: string, bookedBy: string, email: string | null, seen: Price): Promise<Outcome<Confirmation>> {
  const agreed = Price.safeParse(seen);
  if (!agreed.success) return { ok: false, error: "Load this page again to see the price." };
  const price = priceToAsk(deps, holdId, agreed.data);
  if (price) return { ok: true, value: { kind: "costs_more", price } };
  const booked = await service.commitHold(deps, id, holdId, bookedBy, email, (await getSessionPrincipal())?.principalId ?? null);
  return booked.ok ? { ok: true, value: { kind: "booked", ...booked.value } } : booked;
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
