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

/** The booking page of a calendar, or of one on somebody's own server (far-id.ts). */
export function pageHref(id: string): string {
  const far = readFarId(id);
  return far ? `/at/${far.name}/b/${far.id}` : `/b/${id}`;
}

/** Where the bookings made on that page are listed. */
export function bookingsHref(id: string): string {
  const far = readFarId(id);
  return far ? `/at/${far.name}/bookings` : "/dashboard/bookings";
}

/** A booking page opened on a day, or on one exact time, there also with more tables or seats picked. */
export function bookingHref(id: string, on: { day: DayKey } | { at: number; more?: readonly string[] }): string {
  if ("day" in on) return `${pageHref(id)}?day=${on.day}`;
  const more = on.more?.map((one) => readFarId(one)?.id ?? one);
  return `${pageHref(id)}?at=${on.at}${more?.length ? `&more=${more.join(",")}` : ""}`;
}

/** Sign in, then come back to the same calendar or table, on the same day or time. */
export const signInHref = (...page: Parameters<typeof bookingHref>): string =>
  `/auth/login?returnTo=${encodeURIComponent(bookingHref(...page))}`;
