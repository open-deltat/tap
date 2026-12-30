import { expandRecurrence, type Booking, type DeltaT } from "@open-deltat/client";
import { bookedTogether, withWho, type BookingDetailsStore, type BookingWithWho } from "./booking-details";
import type { Cancelling } from "./cancelling";
import { changeRules, daysToOpen, type BookingMode, type BookingRules, type Refusal, type Ruled } from "./booking-rules";
import type { BookableRecord, BookableRegistry } from "./public-bookables";
import type { Display } from "./calendar-displays";
import type { HeldSpan } from "./schedule-diff";
import { MAX_PUBLIC_BOOKABLES, nameTogether, normalizeBookableName, resourceIdsOf } from "./public-bookables";
import { dateRangeInZone, weekProblem, type WeekHours } from "../examples/builder/schedule";
import { calendarWrites } from "./calendar-writes";
import { closedTimes, type ClosedTime } from "./closed-times";
import { inUse, whileClosing } from "./closing";
import { aboutCalendars, noGuestNotes, type GuestNotes } from "./guest-mail";
import { checkListing, type ListingInput } from "./listings";
import type { MeetingService } from "./meeting-request-service";
import type { Purchases } from "./purchase-service";
import {
  ALLOWED_SLOT_MINUTES,
  isKnownTimeZone,
  validateWeek,
  type Outcome,
} from "./bookable-service";

// A small allow-list keeps currency the one stranger-supplied string that would otherwise bypass
// display-text sanitization. Extend as real demand appears.
const ALLOWED_CURRENCIES = ["EUR", "USD", "GBP", "CHF", "SEK", "NOK", "DKK", "PLN", "CAD", "AUD"] as const;

// The full round-trip for a calendar a signed-in user owns: create it, set and re-set its
// availability (hours + slot length + price), read it back, cancel bookings on it, delete it.
// Every write is authorized by the principal owning the registry record, never by a secret link.
// deltat holds the timeline and the expanded open-hours rules; the registry holds the compact week,
// the slot length, and the price (NOT-02: deltat never sees any of that).

export interface OwnedDeps {
  dt: DeltaT;
  registry: BookableRegistry;
  /** The wall clock, injected so tests can stand on any day. */
  now?: () => number;
}

type WeekRanges = readonly { dow: number; startTime: string; endTime: string }[];

const hasHours = (week: WeekHours): boolean => Object.values(week).some((r) => r && r.length > 0);

/**
 * The open-hour rules a weekly pattern means, from the calendar's today as far ahead as it is booked.
 * The one expansion a save, a change of the booking rules and the daily roll-forward use, so they
 * cannot disagree on what a pattern means. Throws if the recurrence cannot be expanded.
 */
function openHourSegments(ranges: WeekRanges, calendar: Ruled, now: number): { start: number; end: number }[] {
  const timeZone = calendar.timezone;
  const { fromDate, toDate } = dateRangeInZone(now, timeZone, daysToOpen(calendar, now));
  return ranges
    .flatMap((range) =>
      expandRecurrence({
        daysOfWeek: [range.dow],
        startTime: range.startTime,
        endTime: range.endTime,
        fromDate,
        toDate,
        timeZone,
        blocking: false,
      })
    )
    .map((s) => ({ start: s.start, end: s.end }));
}

export interface CalendarView {
  record: BookableRecord;
  /** Each booking's time and who booked it (booking-details; a legacy label for old bookings). */
  bookings: BookingWithWho[];
  /** `resourceId` says which table or seat, on a calendar with a plan. */
  holds: (HeldSpan & { resourceId: string })[];
  /** What is closed for once, on the calendar or on one table. */
  closed: ClosedTime[];
}

const MAX_PRICE_CENTS = 1_000_000; // €10,000 a slot: a sanity ceiling, not a business rule

function validateName(raw: string): Outcome<string> {
  try {
    return { ok: true, value: normalizeBookableName(raw) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "That name will not work." };
  }
}

/**
 * Create an empty calendar (a deltat resource with no open hours yet), owned by the principal.
 * `capacity` (bookings at the same time) and `bufferMinutes` (turnover after each booking) live in
 * the kernel, the only place they are kept; callers validate their ranges. `bookingMode`, `rules` and
 * `display` are written with the record, so it is right from its first write: a calendar meant to
 * take requests never reads as instant while its hours are still being written.
 */
export async function createOwnedCalendar(
  deps: OwnedDeps,
  input: {
    name: string;
    timezone: string;
    owner: string;
    capacity?: number;
    bufferMinutes?: number;
    bookingMode?: BookingMode;
    rules?: BookingRules;
    display?: Display;
  }
): Promise<Outcome<{ id: string }>> {
  const name = validateName(input.name);
  if (!name.ok) return name;
  if (!isKnownTimeZone(input.timezone || "UTC")) {
    return { ok: false, error: "That time zone is not one this server recognises." };
  }

  const resource = await deps.dt.resources.create({
    name: name.value,
    capacity: input.capacity ?? 1,
    bufferAfter: input.bufferMinutes ? input.bufferMinutes * 60_000 : null,
  });
  try {
    deps.registry.register({
      id: resource.id,
      name: name.value,
      slotMinutes: 30,
      timezone: input.timezone || "UTC",
      owner: input.owner,
      priceCents: null,
      week: {},
      bookingMode: input.bookingMode,
      rules: input.rules,
      display: input.display,
    });
    return { ok: true, value: { id: resource.id } };
  } catch (err) {
    // A resource the registry never learned about is unownable; roll it back.
    await deps.dt.resources.delete(resource.id).catch(() => {});
    console.error("createOwnedCalendar failed after the resource was created:", err);
    return { ok: false, error: "Something broke while setting that up. Nothing was created." };
  }
}

export interface AvailabilityInput {
  week: WeekHours;
  slotMinutes: number;
  priceCents: number | null;
  currency?: string;
}

/** Replace the calendar's open hours (expanded into rules) and update its slot length and price. */
export async function saveAvailability(
  deps: OwnedDeps,
  input: { id: string; owner: string } & AvailabilityInput
): Promise<Outcome<BookableRecord>> {
  if (!deps.registry.authorizeOwner(input.id, input.owner)) return { ok: false, error: "You do not own this calendar." };

  if (!ALLOWED_SLOT_MINUTES.includes(input.slotMinutes)) {
    return { ok: false, error: `Pick a slot length of ${ALLOWED_SLOT_MINUTES.join(", ")} minutes.` };
  }
  if (input.priceCents !== null && (!Number.isInteger(input.priceCents) || input.priceCents < 0 || input.priceCents > MAX_PRICE_CENTS)) {
    return { ok: false, error: "That price is out of range." };
  }
  const currency = (input.currency ?? "EUR").toUpperCase();
  if (!ALLOWED_CURRENCIES.includes(currency as (typeof ALLOWED_CURRENCIES)[number])) {
    return { ok: false, error: `Currency must be one of ${ALLOWED_CURRENCIES.join(", ")}.` };
  }

  const problem = weekProblem(input.week);
  if (problem !== null) return { ok: false, error: problem };

  // Same guarded gate the create path uses: bounded range count, HH:MM times. Empty hours is legal
  // (it means "no availability yet"): an empty week skips validation and clears the rules.
  const ranges = hasHours(input.week) ? validateWeek(input.week) : ({ ok: true, value: [] } as const);
  if (!ranges.ok) return ranges;

  return calendarWrites(input.id, async (): Promise<Outcome<BookableRecord>> => {
    // Read in the queue, so that how far ahead people book is what the rules say by now.
    const record = deps.registry.authorizeOwner(input.id, input.owner);
    if (!record) return { ok: false, error: "You do not own this calendar." };
    const segments = expandOrFail(ranges.value, record, (deps.now ?? Date.now)());
    if (!segments.ok) return segments;

    await deps.dt.rules.replaceOpenHours(input.id, segments.value);

    const updated = deps.registry.updateOwned(input.id, input.owner, {
      slotMinutes: input.slotMinutes,
      priceCents: input.priceCents,
      currency,
      week: input.week,
    });
    if (!updated) return { ok: false, error: "You do not own this calendar." };
    return { ok: true, value: updated };
  });
}

function expandOrFail(ranges: WeekRanges, calendar: Ruled, now: number): Outcome<{ start: number; end: number }[]> {
  try {
    return { ok: true, value: openHourSegments(ranges, calendar, now) };
  } catch (err) {
    console.error("open hours expansion failed:", err);
    return { ok: false, error: "Those hours could not be turned into a schedule. Check the times." };
  }
}

export interface RollReport {
  /** Calendars whose rules now run as far ahead from today as people book there. */
  rolled: string[];
  /** Calendars left as they were, with why. Their existing rules still stand. */
  failed: { id: string; error: string }[];
}

/**
 * Write every calendar's open hours forward as far as it is booked ahead, from its stored weekly
 * pattern. A save writes them only that far from its own day, so without this a calendar nobody
 * re-saves runs out of open hours and stops taking bookings.
 *
 * The stored pattern is the only input, so the result is what a save of the same pattern would
 * write today: running it twice, or a hundred times, changes nothing more. It never adds hours the
 * pattern does not have. replaceOpenHours writes the new rules before deleting the old, so a crash
 * mid-roll leaves the old rules, or old and new together (the same pattern twice, which merge),
 * never fewer hours than the pattern gives a day already covered. A calendar with no hours in its
 * pattern is skipped: there is nothing to roll, and clearing rules it may have from elsewhere would
 * be a guess. One calendar failing does not stop the rest.
 */
export async function rollOpenHours(deps: OwnedDeps & { now: () => number }): Promise<RollReport> {
  const outcomes: ({ ok: true; id: string } | { ok: false; id: string; error: string })[] = [];
  // One calendar at a time: this runs beside live traffic and is not in a hurry.
  for (const { id } of deps.registry.list()) {
    const outcome = await calendarWrites(id, () => rollOne(deps, id)).catch((err: unknown) => ({
      ok: false as const,
      error: err instanceof Error ? err.message : String(err),
    }));
    if (outcome !== null) outcomes.push({ id, ...outcome });
  }
  return {
    rolled: outcomes.flatMap((o) => (o.ok ? [o.id] : [])),
    failed: outcomes.flatMap((o) => (o.ok ? [] : [{ id: o.id, error: o.error }])),
  };
}

/** Null when there is nothing to roll. Reads the record inside the queue, so a save just before wins. */
async function rollOne(
  deps: OwnedDeps & { now: () => number },
  id: string
): Promise<{ ok: true } | { ok: false; error: string } | null> {
  const record = deps.registry.get(id);
  return record ? writeOpenHours(deps.dt, record, deps.now()) : null;
}

/** The record's hours as open-hour rules in deltat, instead of those there. Null when it has none. */
async function writeOpenHours(dt: DeltaT, record: BookableRecord, now: number): Promise<{ ok: true } | { ok: false; error: string } | null> {
  if (!hasHours(record.week)) return null;
  const ranges = validateWeek(record.week);
  if (!ranges.ok) return ranges;
  const segments = expandOrFail(ranges.value, record, now);
  if (!segments.ok) return segments;
  await dt.rules.replaceOpenHours(record.id, segments.value);
  return { ok: true };
}

/** The calendar plus its current bookings and holds, for the management page. */
export async function getOwnedCalendar(
  deps: OwnedDeps & { details: BookingDetailsStore },
  input: { id: string; owner: string }
): Promise<Outcome<CalendarView>> {
  const record = deps.registry.authorizeOwner(input.id, input.owner);
  if (!record) return { ok: false, error: "You do not own this calendar." };
  const ids = resourceIdsOf(record);
  const [booked, held, closed] = await Promise.all([
    deps.dt.bookings.getMany(ids),
    deps.dt.holds.getMany(ids),
    closedTimes(deps.dt, record, (deps.now ?? Date.now)()),
  ]);
  const kernelBookings = Object.values(booked).flat();
  // The id is left behind on purpose: it is what release and commit accept as authority.
  const holds = Object.values(held)
    .flat()
    .map(({ resourceId, start, end, expiresAt }) => ({ resourceId, start, end, expiresAt }));
  return { ok: true, value: { record, bookings: await withWho(deps.details, kernelBookings), holds, closed } };
}

export async function renameOwnedCalendar(
  deps: OwnedDeps,
  input: { id: string; owner: string; name: string }
): Promise<Outcome<BookableRecord>> {
  if (!deps.registry.authorizeOwner(input.id, input.owner)) {
    return { ok: false, error: "You do not own this calendar." };
  }
  const name = validateName(input.name);
  if (!name.ok) return name;
  const updated = deps.registry.updateOwned(input.id, input.owner, { name: name.value });
  if (!updated) return { ok: false, error: "You do not own this calendar." };
  await deps.dt.resources.update(input.id, { name: updated.name });
  return { ok: true, value: updated };
}

/**
 * Change how many bookings may overlap and the turnover after each, both kept only in the kernel.
 * The caller checks the ranges, and refuses changes existing bookings might no longer fit (fewer
 * places, more turnover): the kernel takes the new values without looking at what is booked.
 */
export async function setOwnedCalendarShape(
  deps: OwnedDeps,
  input: { id: string; owner: string; capacity: number; bufferMinutes: number }
): Promise<Outcome<null>> {
  // In the queue a plan is saved in, so neither writes over the other's copy of the turnover.
  return calendarWrites(input.id, async (): Promise<Outcome<null>> => {
    const record = deps.registry.authorizeOwner(input.id, input.owner);
    if (!record) return { ok: false, error: "You do not own this calendar." };
    const { floor } = record;
    if (floor && input.capacity !== 1) {
      return { ok: false, error: "On a plan every table or seat is booked by itself. Draw another one instead of raising the capacity." };
    }
    const bufferAfter = input.bufferMinutes ? input.bufferMinutes * 60_000 : null;
    await Promise.all((floor?.items ?? []).map((i) => deps.dt.resources.update(i.id, { bufferAfter })));
    await deps.dt.resources.update(input.id, { capacity: input.capacity, bufferAfter });
    if (floor) deps.registry.updateOwned(input.id, input.owner, { floor: { ...floor, turnoverMinutes: input.bufferMinutes } });
    return { ok: true, value: null };
  });
}

/**
 * Change how people book: whether they sign in, whether the owner approves it, and any of the booking
 * rules, of which those left out stay. Bookings already made stay whatever the new rules say.
 */
export async function setOwnedBookingRules(
  deps: OwnedDeps,
  input: { id: string; owner: string; mode?: BookingMode; requireLoginToBook?: boolean; change?: unknown }
): Promise<{ ok: true; value: BookableRecord } | Refusal> {
  // In the queue the hours are written in, so that they never reach less far than the rules say.
  return calendarWrites(input.id, async (): Promise<{ ok: true; value: BookableRecord } | Refusal> => {
    const record = deps.registry.authorizeOwner(input.id, input.owner);
    if (!record) return { ok: false, error: "You do not own this calendar." };
    const mode = input.mode ?? record.bookingMode;
    if (record.floor && mode !== "instant") {
      return { ok: false, error: "People book tables and seats directly. A calendar with a plan cannot take meeting requests." };
    }
    const changed = changeRules(record.rules, input.change ?? {});
    if (!changed.ok) return changed;
    const now = (deps.now ?? Date.now)();
    const next = { ...record, rules: changed.value };
    if (daysToOpen(next, now) !== daysToOpen(record, now)) {
      // Before the record, as a save does it: if this fails, people keep booking by the old rules.
      const written = await writeOpenHours(deps.dt, next, now).catch((err: unknown) => {
        console.error(`the open hours of ${input.id} could not be written:`, err instanceof Error ? err.message : "unknown error");
        return { ok: false, error: "The opening hours could not be written that far just now, so no rule was changed. Try again." } as const;
      });
      if (written?.ok === false) return written;
    }
    const updated = deps.registry.updateOwned(input.id, input.owner, {
      bookingMode: mode,
      rules: changed.value,
      ...(input.requireLoginToBook !== undefined && { requireLoginToBook: input.requireLoginToBook }),
    });
    return updated ? { ok: true, value: updated } : { ok: false, error: "You do not own this calendar." };
  });
}

/**
 * Let search find the calendar, or take it out again with null. Only this calendar and only its
 * owner: nothing else the owner has becomes findable with it (VIS-14).
 */
export function setOwnedCalendarListing(
  deps: Pick<OwnedDeps, "registry">,
  input: { id: string; owner: string; listing: ListingInput | null }
): Outcome<BookableRecord> {
  if (!deps.registry.authorizeOwner(input.id, input.owner)) {
    return { ok: false, error: "You do not own this calendar." };
  }
  const listing = input.listing === null ? ({ ok: true, value: null } as const) : checkListing(input.listing);
  if (!listing.ok) return listing;
  const updated = deps.registry.updateOwned(input.id, input.owner, { listing: listing.value });
  return updated ? { ok: true, value: updated } : { ok: false, error: "You do not own this calendar." };
}

/** Cancel one booking on a calendar the caller owns. */
export async function cancelOwnedBooking(
  deps: OwnedDeps & {
    details: BookingDetailsStore;
    payments: Pick<Purchases, "refundBooking" | "paidFor">;
    meetings: Pick<MeetingService, "bookingCancelled">;
    cancelling: Pick<Cancelling, "cancel">;
    mail: GuestNotes;
  },
  input: { id: string; owner: string; bookingId: string }
): Promise<Outcome<{ guestIsMailed: boolean; refunded: boolean }>> {
  const record = deps.registry.authorizeOwner(input.id, input.owner);
  if (!record) return { ok: false, error: "You do not own this calendar." };
  // Owning the calendar is not enough: deltat cancels a booking by bare id with no resource scope,
  // so we must confirm this booking is actually on this calendar, or an owner could cancel a
  // booking on someone else's calendar by guessing its id (ownership verification on entity access).
  const here = Object.values(await deps.dt.bookings.getMany(resourceIdsOf(record))).flat();
  const booking = here.find((b) => b.id === input.bookingId);
  if (!booking) return { ok: false, error: "That booking is not on this calendar." };
  // What was booked and paid in one go goes in one go.
  const together = bookedTogether(here, booking);
  const message = await tellCancelled(deps, record, together);
  try {
    // Written down first, so a booking that was paid for is never gone without its refund.
    const refund = await deps.payments.refundBooking(booking);
    const gone = await deps.cancelling.cancel(together);
    // With a refund written down the cancel is certain: it is tried again until deltat answers.
    if (refund === "not_paid" && !gone) {
      return { ok: false, error: "That booking could not be cancelled. Try again in a moment." };
    }
    deps.meetings.bookingCancelled(input.bookingId);
    // A cancelled booking's person has no reason to be kept; the sweep would get there, this is sooner.
    await Promise.all(together.map((b) => deps.details.erase({ bookingId: b.id }).catch(() => 0)));
    return { ok: true, value: { guestIsMailed: message.willSend, refunded: refund !== "not_paid" } };
  } finally {
    message.done();
  }
}

/** Write the message to the guest down, before what was booked together is cancelled. */
async function tellCancelled(
  deps: { registry: BookableRegistry; details: BookingDetailsStore; mail: GuestNotes; payments: Pick<Purchases, "paidFor"> },
  record: BookableRecord,
  together: readonly Pick<Booking, "id" | "resourceId" | "label" | "start" | "end">[]
): Promise<ReturnType<GuestNotes["begin"]>> {
  const [first] = together;
  const who = first && (await deps.details.get(first.id).catch(() => undefined));
  if (!first?.label || !who) return noGuestNotes.begin();
  return deps.mail.begin({
    kind: "cancelled",
    label: first.label,
    start: first.start,
    end: first.end,
    ...aboutCalendars(deps.registry, together.map((b) => b.resourceId)),
    guest: who.email === null || who.guestUntold ? null : { email: who.email, account: who.account, refunded: deps.payments.paidFor(first.id) !== null },
    owner: null,
  });
}

/**
 * Delete the calendar: the deltat resource (and everything on it) and the registry record. Whoever
 * paid for a time still ahead gets the money back, and whoever left an address hears about it. With
 * `onlyIfFree` it is refused instead while somebody holds or has booked a time that is not over.
 */
export async function deleteOwnedCalendar(
  deps: OwnedDeps & { payments: Pick<Purchases, "refundCalendar" | "paidFor">; details: BookingDetailsStore; mail: GuestNotes },
  input: { id: string; owner: string; onlyIfFree?: boolean }
): Promise<Outcome<null>> {
  // In the queue a plan is saved in, so no table is added while its calendar goes.
  return calendarWrites(input.id, async (): Promise<Outcome<null>> => {
    const record = deps.registry.authorizeOwner(input.id, input.owner);
    if (!record) return { ok: false, error: "You do not own this calendar." };
    const ids = resourceIdsOf(record);
    return whileClosing(ids, async (): Promise<Outcome<null>> => {
      const now = (deps.now ?? Date.now)();
      const busy = input.onlyIfFree ? await inUse(deps.dt, ids, now) : null;
      if (busy) {
        return { ok: false, error: busy.why === "held" ? "Someone is booking a time on it right now." : "Someone has just booked a time on it." };
      }
      const ahead = input.onlyIfFree ? [] : Object.values(await deps.dt.bookings.getMany(ids)).flat().filter((b) => b.end > now);
      const groups = ahead.filter((b) => bookedTogether(ahead, b)[0] === b).map((b) => bookedTogether(ahead, b));
      const messages = await Promise.all(groups.map((group) => tellCancelled(deps, record, group)));
      try {
        const refundAll = () => Promise.all(ids.map((id) => deps.payments.refundCalendar(id)));
        await refundAll();
        // What deltat has under it, not what the plan says: a delete that stopped halfway can go on.
        for (const { id } of await deps.dt.resources.get({ parentId: input.id })) await deps.dt.resources.delete(id);
        await deps.dt.resources.delete(input.id);
        // Again, for someone whose card went through while the calendar was being deleted.
        await refundAll();
        deps.registry.unregisterOwned(input.id, input.owner);
        return { ok: true, value: null };
      } finally {
        messages.forEach((m) => m.done());
      }
    });
  });
}

export { MAX_PUBLIC_BOOKABLES };
