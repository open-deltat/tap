import type { DeltaT } from "@open-deltat/client";
import { isOpaqueRef, whoBooked, type BookingDetailsStore, type BookingSource, type Who } from "./booking-details";
import type { Outcome } from "./bookable-service";
import { dayAt } from "./own-hours";
import { nameTogether, resourceIdsOf, type BookableRecord, type BookableRegistry } from "./public-bookables";

// The bookings on the calendars an account owns, for its agent: the same ones the dashboard shows,
// over several calendars and days. A cancelled booking is not among them, because cancelling deletes
// it and what the guest typed.

export const MAX_BOOKING_DAYS = 62;
export const MAX_BOOKINGS_A_PAGE = 100;

/** What was booked in one go is one entry, and cancelling it cancels all of it. */
export interface OwnerBooking {
  readonly id: string;
  readonly calendarId: string;
  /** With every table or seat. */
  readonly what: string;
  readonly timezone: string;
  readonly start: number;
  readonly end: number;
  readonly who: Who | null;
  /** Null when who booked is not known, or only from an old label. */
  readonly source: BookingSource | null;
  /** It stood in the old calendar at the same time as something else that is booked here. */
  readonly shares: boolean;
}

export interface OwnerBookingsQuery {
  /** Only this one. Left out: every calendar they own, except examples. */
  readonly calendarId?: string;
  /** YYYY-MM-DD, by the clock of each calendar. An evening past midnight belongs to the day it began. */
  readonly fromDay: string;
  readonly toDay: string;
  readonly limit: number;
  /** Where the page before ended. */
  readonly after?: string;
}

const DAY_MS = 86_400_000;
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/** A place in the list that stays right when bookings before it are cancelled or added. */
const placeOf = (b: Pick<OwnerBooking, "start" | "id">) => `${String(b.start).padStart(15, "0")}.${b.id}`;

export async function listOwnerBookings(
  deps: { readonly dt: Pick<DeltaT, "bookings">; readonly registry: BookableRegistry; readonly details: BookingDetailsStore },
  owner: string,
  { calendarId, fromDay, toDay, limit, after = "" }: OwnerBookingsQuery
): Promise<Outcome<{ bookings: OwnerBooking[]; total: number; next: string | null }>> {
  const days = (Date.parse(toDay) - Date.parse(fromDay)) / DAY_MS + 1;
  if (days < 1) return fail("The last day is before the first.");
  if (days > MAX_BOOKING_DAYS) return fail(`Ask for at most ${MAX_BOOKING_DAYS} days at a time.`);
  const owned = calendarId === undefined ? null : deps.registry.authorizeOwner(calendarId, owner);
  if (calendarId !== undefined && !owned) return fail("You do not own this calendar.");
  // An agent that asks who is coming this week must not hear of people who are made up.
  const records = owned ? [owned] : deps.registry.listOwned(owner).filter((r) => !r.example);

  const inOne = async (record: BookableRecord) => {
    const [first, last] = [dayAt(record, record.id, fromDay), dayAt(record, record.id, toDay)];
    if (!first || !last) return [];
    const ids = resourceIdsOf(record);
    const found = Object.values(await deps.dt.bookings.getMany(ids, { start: first.start, end: last.end })).flat();
    // Once and with its whole time, however many bookings it is.
    const oldEntries = (await deps.details.forCalendars(ids)).flatMap((d) =>
      d.oldEntry ? [{ id: d.bookingId, resourceId: d.calendarId, start: d.oldEntry.start, end: d.oldEntry.end, label: d.oldEntry.label, shares: d.oldEntry.lacks.length > 0 }] : []
    );
    const pieces = new Set(oldEntries.map((e) => e.label));
    const whole = found.filter((b) => b.label === null || !pieces.has(b.label)).map((b) => ({ ...b, shares: false }));
    const begun = [...whole, ...oldEntries].filter((b) => b.start >= first.start && b.start < last.end);
    return [...Map.groupBy(begun, (b) => (b.label !== null && isOpaqueRef(b.label) ? b.label : b.id)).values()].flatMap((together) => {
      const [one] = together.toSorted((a, b) => (a.id < b.id ? -1 : 1));
      return one ? [{ record, together, one, id: one.id, start: one.start }] : [];
    });
  };
  const read = await Promise.all(records.map(inOne)).catch(() => null);
  if (!read) return fail("The bookings could not be read just now. Try again.");

  const all = read.flat().sort((a, b) => (placeOf(a) < placeOf(b) ? -1 : 1));
  const rest = all.filter((b) => placeOf(b) > after);
  const page = rest.slice(0, limit);
  const last = page.at(-1);
  const bookings = await Promise.all(
    page.map(async ({ record, together, one }): Promise<OwnerBooking> => {
      const rows = await Promise.all(together.map((b) => deps.details.get(b.id).catch(() => undefined)));
      const row = rows.find((r) => r !== undefined);
      return {
        id: one.id,
        calendarId: record.id,
        what: nameTogether(deps.registry, together.map((b) => b.resourceId)),
        timezone: record.timezone,
        start: one.start,
        end: one.end,
        who: whoBooked(one, row),
        source: row?.source ?? null,
        shares: one.shares,
      };
    })
  );
  return { ok: true, value: { bookings, total: all.length, next: last && rest.length > page.length ? placeOf(last) : null } };
}
