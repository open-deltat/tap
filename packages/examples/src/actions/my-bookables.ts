"use server";

import { z } from "zod";
import { dtPublic } from "../lib/deltat";
import { publicRegistry } from "../lib/public-registry";
import { bookingDetails } from "../lib/booking-details-live";
import { cancelling } from "../lib/cancelling-live";
import { OWNER_MAIL, type OwnerMail, type OwnerSetting } from "../lib/guest-mail";
import { guestMail } from "../lib/guest-mail-live";
import { meetings } from "../lib/meetings";
import type { MyName } from "../lib/account-names";
import { accountNames } from "../lib/names-live";
import { payments } from "../lib/payments-live";
import { BOOKING_MODES } from "../lib/booking-rules";
import type { BookableRecord } from "../lib/public-bookables";
import * as owned from "../lib/owned-calendar-service";
import type { AvailabilityInput, CalendarView } from "../lib/owned-calendar-service";
import type { Outcome } from "../lib/bookable-service";
import { CreateCalendarArgs, toCreateInput } from "../lib/calendars-mcp";
import type { CreateCalendarInput } from "../lib/my-calendars";
import { createCalendarOnce, myCalendars } from "../lib/my-calendars-live";
import * as closing from "../lib/closed-times";
import type { ClosedTime, CloseInput } from "../lib/closed-times";
import type { ListChange } from "../lib/people-list";
import * as places from "../lib/place-service";
import { PLACE_NOT_KNOWN, placeFrom } from "../lib/places";
import { createRateLimiter } from "../lib/rate-limit";
import { getSessionPrincipal } from "../lib/auth-session";

// The signed-in calendar surface for calendars a verified principal owns: create, read, set
// availability, rename, cancel a booking, delete. Same public tenant as the old secret-link flow, but
// authorized by the principal, so the dashboard lists your calendars and nothing depends on keeping a
// link. An action is callable by anyone who can post to the site, so each one asks who is signed in.

export type CreateField = keyof CreateCalendarArgs;
export type CreateAnswer =
  | { kind: "made"; id: string }
  /** Nothing is wrong with the calendar, but nobody is signed in to own it. */
  | { kind: "signed-out" }
  /** `field` is the argument of create_calendar it is about; null when it is about none of them. */
  | { kind: "refused"; error: string; field: CreateField | null };

const FIELD: Record<keyof CreateCalendarInput, CreateField | null> = {
  name: "name",
  timezone: "timezone",
  slotMinutes: "slot_minutes",
  week: "weekly_hours",
  takesMeetingRequests: "takes_meeting_requests",
  rules: "booking_rules",
  capacity: "capacity",
  bufferMinutes: "buffer_minutes",
  price: "price",
  floor: "floor_plan",
  people: "people_or_rooms",
  display: "display",
  notOpenYet: null,
  example: null,
};
const isField = (key: PropertyKey | undefined): key is CreateField => Object.values(FIELD).some((f) => f === key);

/**
 * Create a calendar from what create_calendar takes, by the same service and limits. `press` is the
 * form's own id for this one calendar: pressed twice, or sent again after signing in, it is made once.
 */
export async function createCalendar(raw: CreateCalendarArgs, press: string): Promise<CreateAnswer> {
  const args = CreateCalendarArgs.safeParse(raw);
  if (!args.success) {
    const [issue] = args.error.issues;
    const about = issue?.path[0];
    return { kind: "refused", error: issue?.message ?? "That is not a calendar this site can make.", field: isField(about) ? about : null };
  }
  const input = toCreateInput(args.data);
  const refused = ({ error, field }: { error: string; field?: keyof CreateCalendarInput }): CreateAnswer => ({ kind: "refused", error, field: field ? FIELD[field] : null });

  const o = await owner();
  if (!o) {
    const checked = myCalendars.check(input);
    return checked.ok ? { kind: "signed-out" } : refused(checked);
  }
  const gate = perPrincipalSaves.check(o);
  if (!gate.allowed) return refused({ error: `Too many at once. Try again in ${Math.max(1, Math.ceil(gate.retryAfterMs / 60_000))} minutes.` });
  const made = await createCalendarOnce(o, String(press).slice(0, 64), input);
  return made.ok ? { kind: "made", id: made.value.id } : refused(made);
}

// Saving availability expands a week into rules; cap it so a script cannot hammer replaceOpenHours.
const perPrincipalSaves = createRateLimiter({ limit: 120, windowMs: 3_600_000 });

const deps = { dt: dtPublic, registry: publicRegistry, details: bookingDetails, payments, meetings, cancelling, mail: guestMail };

async function owner(): Promise<string | null> {
  return (await getSessionPrincipal())?.principalId ?? null;
}

export async function getCalendar(id: string): Promise<Outcome<CalendarView>> {
  const o = await owner();
  if (!o) return { ok: false, error: "Sign in to manage a calendar." };
  return owned.getOwnedCalendar(deps, { id, owner: o });
}

export async function saveCalendarAvailability(
  id: string,
  input: AvailabilityInput
): Promise<Outcome<BookableRecord>> {
  const o = await owner();
  if (!o) return { ok: false, error: "Sign in to edit availability." };
  const gate = perPrincipalSaves.check(o);
  if (!gate.allowed) {
    const minutes = Math.max(1, Math.ceil(gate.retryAfterMs / 60_000));
    return { ok: false, error: `Too many saves. Try again in ${minutes} minutes.` };
  }
  return owned.saveAvailability(deps, { id, owner: o, ...input });
}

const Rules = z.object({ mode: z.enum(BOOKING_MODES).optional(), requireLoginToBook: z.boolean().optional(), change: z.unknown() });

/**
 * Change how people book: who has to sign in, whether the owner approves it, and the booking rules.
 * What is left out stays as it is. `change` is a BookingRulesInput, checked where it is applied.
 * Reading the schedule stays public.
 */
export async function saveBookingRules(id: string, input: z.input<typeof Rules>): Promise<Outcome<BookableRecord>> {
  const parsed = Rules.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Those rules cannot be read. Load the page again." };
  const o = await owner();
  if (!o) return { ok: false, error: "Sign in to change this." };
  if (!perPrincipalSaves.check(o).allowed) return { ok: false, error: "That was a lot of saving. Try again in a while." };
  return owned.setOwnedBookingRules(deps, { id, owner: o, ...parsed.data });
}

/** Close the calendar or some of its tables for once; bookings already made stay (closed-times.ts). */
export async function closeForOnce(id: string, close: CloseInput): Promise<Outcome<{ closed: ClosedTime[]; stillBooked: number }>> {
  const o = await owner();
  if (!o) return { ok: false, error: "Sign in to close a time." };
  if (!perPrincipalSaves.check(o).allowed) return { ok: false, error: "That was a lot of saving. Try again in a while." };
  return closing.closeForOnce(deps, { id, owner: o, close });
}

export async function openAgain(id: string, closedId: string): Promise<Outcome<null>> {
  const o = await owner();
  if (!o) return { ok: false, error: "Sign in to open it again." };
  return closing.openAgain(deps, { id, owner: o, closedId });
}

/** Take the plan away, so that people book the calendar itself. `revision` is the plan the owner was looking at. */
export async function removeFloorPlan(id: string, revision: number): Promise<Outcome<BookableRecord>> {
  const o = await owner();
  if (!o) return { ok: false, error: "Sign in to change the plan." };
  if (!perPrincipalSaves.check(o).allowed) return { ok: false, error: "That was a lot of saving. Try again in a while." };
  return places.setFloorPlan(deps, { id, owner: o, plan: null, revision });
}

/** Add people or rooms to a calendar, change some, or take some off it: a ListChange (lib/people-list.ts). */
export async function changePeople(id: string, change: ListChange): Promise<Outcome<BookableRecord>> {
  const o = await owner();
  if (!o) return { ok: false, error: "Sign in to change this." };
  if (!perPrincipalSaves.check(o).allowed) return { ok: false, error: "That was a lot of saving. Try again in a while." };
  return places.changePeople(deps, { id, owner: o, change });
}

/** Save the drawing of the tables or seats, a FloorPlanInput (lib/floor-plan.ts). */
export async function saveFloorPlan(id: string, plan: unknown): Promise<Outcome<BookableRecord>> {
  const o = await owner();
  if (!o) return { ok: false, error: "Sign in to change the plan." };
  if (!perPrincipalSaves.check(o).allowed) return { ok: false, error: "That was a lot of saving. Try again in a while." };
  // Null would take the plan away, which removeFloorPlan does with the revision it needs.
  if (plan === null) return { ok: false, error: "That is not a plan." };
  return places.setFloorPlan(deps, { id, owner: o, plan });
}

/** Let search find the calendar: what it is, the words for its place, and where that is (a city or coordinates). */
export async function listCalendarInSearch(
  id: string,
  input: { kind: string; place: string; where: string; website: string }
): Promise<Outcome<BookableRecord>> {
  const o = await owner();
  if (!o) return { ok: false, error: "Sign in to change this." };
  const at = placeFrom(input.where);
  if (!at) return { ok: false, error: PLACE_NOT_KNOWN };
  return owned.setOwnedCalendarListing(deps, { id, owner: o, listing: { kind: input.kind, place: input.place, lat: at.lat, lon: at.lon, website: input.website } });
}

export async function removeCalendarFromSearch(id: string): Promise<Outcome<BookableRecord>> {
  const o = await owner();
  if (!o) return { ok: false, error: "Sign in to change this." };
  return owned.setOwnedCalendarListing(deps, { id, owner: o, listing: null });
}

/** Put the calendar on the page of its owner's short name, or take it off again. */
export async function showUnderName(id: string, shown: boolean): Promise<Outcome<BookableRecord>> {
  const o = await owner();
  if (!o) return { ok: false, error: "Sign in to change this." };
  if (!perPrincipalSaves.check(o).allowed) return { ok: false, error: "That was a lot of saving. Try again in a while." };
  return accountNames.show(o, id, shown);
}

/** Take a short name for the signed-in account, or another one in place of the one it has. */
export async function takeName(name: string): Promise<Outcome<MyName>> {
  const o = await owner();
  if (!o) return { ok: false, error: "Sign in to choose a name." };
  if (!perPrincipalSaves.check(o).allowed) return { ok: false, error: "That was a lot of tries. Try again in a while." };
  return accountNames.take(o, name);
}

export async function renameCalendar(id: string, name: string): Promise<Outcome<BookableRecord>> {
  const o = await owner();
  if (!o) return { ok: false, error: "Sign in to rename a calendar." };
  return owned.renameOwnedCalendar(deps, { id, owner: o, name });
}

export async function cancelCalendarBooking(id: string, bookingId: string): Promise<Outcome<{ guestIsMailed: boolean }>> {
  const o = await owner();
  if (!o) return { ok: false, error: "Sign in to cancel a booking." };
  return owned.cancelOwnedBooking(deps, { id, owner: o, bookingId });
}

export async function deleteCalendar(id: string): Promise<Outcome<null>> {
  const o = await owner();
  if (!o) return { ok: false, error: "Sign in to delete a calendar." };
  return owned.deleteOwnedCalendar(deps, { id, owner: o });
}

/** Every calendar the signed-in user owns, newest first. Empty when signed out. */
export async function myBookables(): Promise<BookableRecord[]> {
  const o = await owner();
  if (!o) return [];
  return publicRegistry.listOwned(o);
}

/** How the signed-in owner hears about bookings, or null when they are signed out or this site sends no mail. */
export async function myOwnerMail(): Promise<OwnerSetting | null> {
  const o = await owner();
  return o && guestMail.on ? guestMail.owners.get(o) : null;
}

export async function chooseOwnerMail(when: OwnerMail): Promise<Outcome<null>> {
  const o = await owner();
  if (!o) return { ok: false, error: "Sign in to change this." };
  // An action takes whatever is posted to it.
  if (!OWNER_MAIL.includes(when)) return { ok: false, error: "That is not one of the choices." };
  if (!perPrincipalSaves.check(o).allowed) return { ok: false, error: "That was a lot of saving. Try again in a while." };
  guestMail.owners.choose(o, when);
  return { ok: true, value: null };
}

/** Who is signed in, for the dashboard header. Null when signed out. */
export async function whoAmI(): Promise<{ sub: string } | null> {
  const principal = await getSessionPrincipal();
  return principal?.sub ? { sub: principal.sub } : null;
}
