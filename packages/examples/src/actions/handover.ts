"use server";

import { cookies } from "next/headers";
import { z } from "zod";
import { cookieSecure, getSessionPrincipal, getSignInContact } from "../lib/auth-session";
import type { Outcome } from "../lib/bookable-service";
import { openingOf, type Opening } from "../lib/booking-rules";
import { callerIp } from "../lib/caller";
import { CLAIM_PAGE } from "../lib/claim-link";
import { dtPublic } from "../lib/deltat";
import type { Offered, OfferView } from "../lib/handover-service";
import { handovers } from "../lib/handovers-live";
import { openOwnedCalendar } from "../lib/owned-calendar-service";
import type { BookableRecord } from "../lib/public-bookables";
import { publicRegistry } from "../lib/public-registry";
import { createRateLimiter } from "../lib/rate-limit";

// Giving a calendar to somebody else, and taking one over. The code of a link comes in as an argument
// or from the cookie that carries it through the sign-in. It is never in an address and never logged.

const HOUR_MS = 3_600_000;
const perOwner = createRateLimiter({ limit: 60, windowMs: HOUR_MS });
/** Nobody guesses a code of 192 bits. This only bounds what one visitor can make the site do. */
const perVisitor = createRateLimiter({ limit: 120, windowMs: HOUR_MS });

const SIGN_IN = { ok: false, error: "Your session ended. Sign in again." } as const;
const tooMany = (retryAfterMs: number) => ({ ok: false, error: `Too many tries. Try again in ${Math.max(1, Math.ceil(retryAfterMs / 60_000))} minutes.` }) as const;

const CARRIED = "dt_claim";
/** Longer than a sign-in with a new account and its email takes. */
const CARRIED_SECONDS = 1_800;

const account = async (): Promise<string | null> => (await getSessionPrincipal())?.principalId ?? null;

/** What a server action is sent is whatever somebody posts. Null means the one carried through the sign-in. */
async function codeOf(raw: unknown): Promise<string> {
  const given = raw === null ? (await cookies()).get(CARRIED)?.value : raw;
  return z.string().max(200).safeParse(given).data ?? "";
}
/** On the same path as it was set, or the browser keeps it. */
const forget = async () => void (await cookies()).set(CARRIED, "", { path: CLAIM_PAGE, maxAge: 0 });

async function asOwner<T>(work: (owner: string) => Outcome<T> | Promise<Outcome<T>>): Promise<Outcome<T>> {
  const owner = await account();
  if (!owner) return SIGN_IN;
  const gate = perOwner.check(owner);
  return gate.allowed ? work(owner) : tooMany(gate.retryAfterMs);
}

export async function makeClaimLink(calendarId: string): Promise<Outcome<{ code: string; until: number; closed: boolean }>> {
  return asOwner((owner) => handovers.offer(owner, calendarId));
}

export async function withdrawClaimLink(calendarId: string): Promise<Outcome<null>> {
  return asOwner((owner) => handovers.withdraw(owner, calendarId));
}

/** Open one that was made for somebody else. One that moves over from an old calendar opens by comparing the two (lib/import). */
export async function openForBookings(calendarId: string): Promise<Outcome<null>> {
  return asOwner(async (owner) => {
    if (publicRegistry.authorizeOwner(calendarId, owner)?.notOpenYet !== "prepared") return { ok: false, error: "This calendar cannot be opened here." };
    const opened = await openOwnedCalendar({ dt: dtPublic, registry: publicRegistry }, { id: calendarId, owner });
    return opened.ok ? { ok: true, value: null } : opened;
  });
}

/** Null when it is not theirs. */
export async function offerOf(calendarId: string): Promise<OfferView | null> {
  const owner = await account();
  const state = owner === null ? null : handovers.stateOf(owner, calendarId);
  return state?.ok ? state.value : null;
}

/** When the signed-in person gave this calendar away, or null. */
export async function gaveAwayOn(calendarId: string): Promise<number | null> {
  const person = await account();
  return person === null ? null : handovers.gaveAway(person, calendarId);
}

/** What a stranger with the link gets to see: what every guest will. */
export type Prepared = Pick<BookableRecord, "name" | "timezone" | "week" | "slotMinutes" | "priceCents" | "currency" | "bookingMode" | "floor">;

export type ClaimView =
  | Exclude<Offered, { kind: "offered" }>
  | { readonly kind: "slow down"; readonly error: string }
  | {
      readonly kind: "offered";
      readonly calendar: Prepared;
      readonly turnoverMinutes: number;
      /** When a guest can book by its rules. */
      readonly opening: Opening;
      readonly until: number;
      /** Guests have booked on it already, so people can go on doing that. */
      readonly isLive: boolean;
      readonly signedInAs: { readonly email: string | null } | null;
      /** They pressed the button, and come back from signing in. */
      readonly carried: boolean;
    };

export async function lookAtClaim(raw: string | null): Promise<ClaimView> {
  const gate = perVisitor.check(await callerIp());
  if (!gate.allowed) return { kind: "slow down", error: tooMany(gate.retryAfterMs).error };
  const person = await account();
  const found = await handovers.look(await codeOf(raw), person);
  if (found.kind !== "offered") return found;
  const { name, timezone, week, slotMinutes, priceCents, currency, bookingMode, floor, notOpenYet } = found.calendar;
  return {
    kind: "offered",
    calendar: { name, timezone, week, slotMinutes, priceCents, currency, bookingMode, floor },
    turnoverMinutes: found.turnoverMinutes,
    opening: openingOf(found.calendar, false, Date.now()),
    until: found.until,
    isLive: notOpenYet === null,
    signedInAs: person === null ? null : { email: (await getSignInContact())?.email ?? null },
    carried: raw === null,
  };
}

/** Keep the code while the person signs in. A cookie no script can read, only for this page. */
export async function carryClaim(raw: string): Promise<void> {
  (await cookies()).set(CARRIED, await codeOf(raw), { httpOnly: true, secure: cookieSecure, sameSite: "lax", path: CLAIM_PAGE, maxAge: CARRIED_SECONDS });
}

export type Taken = Outcome<{ calendarId: string }> | { readonly ok: false; readonly error: "GONE" | "SIGN_IN" };

export async function takeOver(raw: string | null): Promise<Taken> {
  const gate = perVisitor.check(await callerIp());
  if (!gate.allowed) return tooMany(gate.retryAfterMs);
  const person = await account();
  if (person === null) return { ok: false, error: "SIGN_IN" };
  const taken = await handovers.take(await codeOf(raw), person);
  // What it refuses can be put right, so the link is kept for the next press.
  if (taken === null || taken.ok) await forget();
  return taken ?? { ok: false, error: "GONE" };
}

/** "This is not mine." Works without signing in. */
export async function refuseClaim(raw: string | null): Promise<Outcome<null>> {
  const gate = perVisitor.check(await callerIp());
  if (!gate.allowed) return tooMany(gate.retryAfterMs);
  const refused = await handovers.refuse(await codeOf(raw));
  await forget();
  return refused ? { ok: true, value: null } : { ok: false, error: "GONE" };
}
