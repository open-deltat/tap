"use server";

import { headers } from "next/headers";
import { getSessionPrincipal } from "../lib/auth-session";
import { SIGN_IN_REQUIRED, type Outcome } from "../lib/bookable-service";
import type { AutoPayState } from "../lib/auto-pay";
import type { Filled } from "../lib/booking-rules";
import { callerIp } from "../lib/caller";
import { holdBudget } from "../lib/hold-budget";
import { autoPay, payments } from "../lib/payments-live";
import { siteOrigin } from "../lib/public-base-url";
import { publicRegistry } from "../lib/public-registry";
import type { PurchaseView, SellerState } from "../lib/purchase-service";
import { createRateLimiter } from "../lib/rate-limit";

// The payment edge. Who pays and who sells always comes from the verified session, never from the
// caller, and so does the address people come back to: it is the site's own.

const perPersonSetups = createRateLimiter({ limit: 20, windowMs: 3_600_000 });

async function origin(): Promise<string> {
  const incoming = await headers();
  const host = incoming.get("host") ?? "localhost:3000";
  return siteOrigin(`${host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https"}://${host}`);
}

/**
 * Start paying for a time this person holds. The answer is where to go next: Stripe's page to type a
 * card, or this payment's own page when auto-pay already took care of it.
 */
export async function startPayment(
  calendarId: string,
  holdId: string,
  { name, email, answers }: Filled,
  agreed: { amountCents: number; currency: string } | null
): Promise<Outcome<{ url: string }>> {
  const person = await getSessionPrincipal();
  if (!person) return SIGN_IN_REQUIRED;
  const blocked = holdBudget.blocked({ account: person.principalId, address: await callerIp() });
  if (blocked !== null) return { ok: false, error: blocked };
  const returnUrl = `${await origin()}/b/${encodeURIComponent(calendarId)}/payment/${encodeURIComponent(holdId)}`;
  return payments.start({ calendarId, holdId, bookedBy: name, email: email ?? null, answers, account: person.principalId, returnUrl, agreed });
}

export async function myAutoPay(): Promise<AutoPayState> {
  const person = await getSessionPrincipal();
  return person ? autoPay.state(person.principalId) : { kind: "unavailable" };
}

/** Stripe's page for saving a card, which comes back to Your bookings. */
export async function setUpAutoPay(): Promise<Outcome<{ url: string }>> {
  const person = await getSessionPrincipal();
  if (!person) return { ok: false, error: "Sign in to save a card." };
  if (!perPersonSetups.check(person.principalId).allowed) return { ok: false, error: "Too many tries just now. Try again later." };
  return autoPay.setUp(person.principalId, `${await origin()}/dashboard/bookings`);
}

export async function turnAutoPay(on: boolean): Promise<Outcome<null>> {
  const person = await getSessionPrincipal();
  if (!person) return { ok: false, error: "Sign in to change auto-pay." };
  return autoPay.turn(person.principalId, on);
}

export async function removeSavedCard(): Promise<Outcome<null>> {
  const person = await getSessionPrincipal();
  if (!person) return { ok: false, error: "Sign in to remove your card." };
  return autoPay.remove(person.principalId);
}

export async function viewPayment(purchaseId: string): Promise<Outcome<PurchaseView>> {
  const person = await getSessionPrincipal();
  if (!person) return SIGN_IN_REQUIRED;
  return payments.view(person.principalId, purchaseId);
}

/** Whether the signed-in person can take card payments on their own calendars. */
export async function mySellerState(): Promise<SellerState> {
  const person = await getSessionPrincipal();
  return person ? payments.sellerState(person.principalId) : "unavailable";
}

/** Stripe's own set-up page for a calendar owner, who comes back to the calendar they came from. */
export async function setUpCardPayments(calendarId: string): Promise<Outcome<{ url: string }>> {
  const person = await getSessionPrincipal();
  if (!person) return { ok: false, error: "Sign in to set up card payments." };
  if (publicRegistry.get(calendarId)?.example) return { ok: false, error: "An example takes no money. Set this up on a calendar of your own." };
  if (!perPersonSetups.check(person.principalId).allowed) return { ok: false, error: "Too many tries just now. Try again later." };
  return payments.connectSeller(person.principalId, `${await origin()}/dashboard/c/${encodeURIComponent(calendarId)}`);
}
