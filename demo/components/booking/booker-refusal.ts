import { readFarId } from "@open-deltat/examples/lib/far-id";
import type { DayKey } from "./open-days";

/** What the booker shows in place of the slots when a hold needs an account. */
export const SIGN_IN_TO_BOOK = "Sign in to book this time.";

export type Refusal = { kind: "sign-in" } | { kind: "message"; text: string };

// A code is for programs: capitals and underscores, no spaces. The server's sentences for people
// always have a space in them.
const isCode = (error: string) => !error.includes(" ") && error === error.toUpperCase();

/** A refused hold or booking, as the person reads it. Never the raw code. */
export function refusalOf(error: string): Refusal {
  if (error === "SIGN_IN_REQUIRED") return { kind: "sign-in" };
  if (isCode(error)) return { kind: "message", text: "That did not work. Pick the time again." };
  return { kind: "message", text: error };
}

/** The booking page of a calendar, or of one on somebody's own server (far-id.ts). `under`: on the page of this short name of its owner. */
export function pageHref(id: string, under?: string): string {
  const far = readFarId(id);
  if (far) return `/at/${far.name}/b/${far.id}`;
  return under ? `/at/${under}/b/${id}` : `/b/${id}`;
}

/** Where the bookings made on that page are listed. */
export function bookingsHref(id: string): string {
  const far = readFarId(id);
  return far ? `/at/${far.name}/bookings` : "/dashboard/bookings";
}

/** A booking page opened on a day, or on one exact time, there also with more tables or seats picked. */
export function bookingHref(id: string, on: { day: DayKey } | { at: number; more?: readonly string[] }, under?: string): string {
  if ("day" in on) return `${pageHref(id, under)}?day=${on.day}`;
  return `${pageHref(id, under)}?at=${on.at}${on.more?.length ? `&more=${on.more.join(",")}` : ""}`;
}

/** Sign in, then come back to the same calendar or table, on the same day or time. */
export const signInHref = (...page: Parameters<typeof bookingHref>): string =>
  `/auth/login?returnTo=${encodeURIComponent(bookingHref(...page))}`;
